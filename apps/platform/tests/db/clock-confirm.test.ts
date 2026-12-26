/**
 * Issue 234 part 2, rule R-B (Mark, 15 Dec 2026): Swap, Return and Return
 * early are priced at the clock. The preview prices at a time P; Confirm
 * sends P with the figures shown and saves exactly those figures, priced as
 * of P, with the return or the swap recorded at P. It refuses, with nothing
 * written, when anything other than the clock moved a figure
 * (total_changed, status first) or when P is more than 30 minutes old by
 * the clock of whatever checks it (the app's server, then the database:
 * stale_price); a P in the database's future is in_the_future, as any
 * future time is. Whether the new bike of a swap is free is judged when
 * Confirm reaches the database, over [P, end): a bike busy at any moment
 * between P and Confirm is unit_taken.
 *
 * The Confirm is lib/order-edit-confirm.ts' (confirmReturn(),
 * confirmEarly(), confirmSwap(): the code the actions run), sent straight
 * to the function as the signed-in member.
 *
 * On the real clock (Mark, 15 Dec 2026): P has to be within 30 minutes of
 * the database's clock while the rental is out, so these cases can't use
 * fixed days. Each reads the database's clock (T, clock_timestamp()) first
 * and places its pickup and end from it, so every boundary falls where the
 * case says whatever the time of day: the shop counts 24-hour periods (a
 * day boundary is the pickup's time of day, never midnight, and Bangkok has
 * no clock change), a boundary the case crosses lies at T − 1 minute, P at
 * T − 3 minutes (before it) and Confirm after T (past it). The window's
 * edges leave room for the call's travel time: 29:30 accepted, 30:02
 * refused (the exact edges are the app's unit tests, on a faked clock).
 * Each case books vehicles of its own, with no buffers, so no case's
 * blocks meet another's. Calendar days, whose boundary is midnight, are
 * pinned by the pricing's own tests (packages/core
 * rental-period-clock.test.ts) and the actions' (change-actions.test.ts).
 * Amounts are THB minor units.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from "vitest";
import type { LeftoverChoice } from "@mango/core/rental-period";
import {
  changeContext,
  earlyReturnFor,
  extensionFor,
  lateChargeFor,
  swapFor,
  type ChangeContext,
  type SwapChoice,
} from "@/lib/order-changes";
import {
  confirmEarly,
  confirmReturn,
  confirmSwap,
  type ConfirmSend,
  type Confirmed,
  type ShownEarly,
  type ShownReturn,
  type ShownSwap,
} from "@/lib/order-edit-confirm";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import {
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { answer, customer, pickUpEnded, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

const SEC = 1_000;
const MIN = 60_000;
const DAY = 86_400_000;
const thb = (baht: number) => baht * 100;

let shop: TestTenant;
/**
 * A second shop, charging late hours by the hour, for R2 only: its rules
 * are not the default, and on main a Return early or a Swap on such an
 * order is refused charge_rules_changed (their snapshots carry no
 * charge_rules), so the first shop keeps the default rules.
 */
let hourlyShop: TestTenant;
type Member = "owner" | "staff";
let current: () => TestTenant = () => shop;
const db = (who: Member) => current().members[who].db;

function run(statement: string) {
  const done = sql(statement);
  if (done.failed) throw new Error(done.failed);
  return done.out;
}

beforeAll(async () => {
  shop = await createTenant("clock-confirm", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  hourlyShop = await createTenant("clock-confirm-hourly", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  for (const [tenant, hourly] of [
    [shop, false],
    [hourlyShop, true],
  ] as const) {
    // No grace; staff may NOT edit a return time, so a return recorded at a
    // P minutes back is shown to need no permission (the back-dating rule
    // stays for a time staff pick). The first shop's rules are the default.
    run(`update platform.tenants set late_return_grace_minutes = 0, staff_can_edit_return_time = false,
         staff_can_waive_late_charge = false where id = '${tenant.id}';`);
    run(`
      insert into platform.pricing_settings (tenant_id, currency, deposit_mode, day_counting, late_hourly)
      values ('${tenant.id}', 'THB', 'none', 'periods_24h', ${hourly})
      on conflict (tenant_id) do update set deposit_mode = 'none', day_counting = 'periods_24h', late_hourly = ${hourly};`);
  }
}, 180_000);
afterAll(async () => {
  await deleteTenant(shop);
  await deleteTenant(hourlyShop);
});

// ------------------------------------------------------------------ the clock

/** The database's clock, to the millisecond. */
const dbNow = () =>
  new Date(Number(sqlValue("select floor(extract(epoch from clock_timestamp()) * 1000)::bigint;")));

// ------------------------------------------------------------------ vehicles and orders

type PriceSettings = Record<string, unknown>;
const perDay = (baht: number): PriceSettings => ({
  pricing_method: "per_period",
  price_amount: thb(baht),
  price_period: "day",
});
/** ฿300 a day, ฿6,000 for 20 days and more: a monthly rate (30 days ฿6,000). */
const MONTHLY: PriceSettings = {
  pricing_method: "tiered",
  own_list: {
    days: Array.from({ length: 30 }, (_, i) => ({
      day: i + 1,
      value: Math.min(thb(300) * (i + 1), thb(6000)),
      source: "manual",
    })),
  },
};
/** ฿300 a day and ฿50 an hour for a late part-day. */
const HOURLY: PriceSettings = {
  pricing_method: "tiered",
  own_list: {
    hourly: thb(50),
    days: Array.from({ length: 30 }, (_, i) => ({ day: i + 1, value: thb(300) * (i + 1), source: "manual" })),
  },
};

/** A vehicle of its own (one unit, no buffers), priced as asked. */
async function bike(settings: PriceSettings) {
  const own = await vehicle(current(), 1, { before: 0, after: 0 });
  const priced = await db("owner").rpc("save_product_pricing", {
    p_product_id: own.id,
    p_settings: settings as never,
  });
  if (priced.error) throw new Error(priced.error.message);
  return own;
}

async function book(productId: string, start: Date, end: Date) {
  const saved = await bookAsStaff(db("owner") as unknown as StaffDb, current().id, {
    channel: "walk_in",
    locationId: current().locationId,
    customerId: await customer(current()),
    lines: [{ productId, quantity: 1, start, end }],
    idempotencyKey: randomUUID(),
  });
  if (!saved.ok) throw new Error(`book: ${JSON.stringify(saved)}`);
  return { orderId: saved.booking_id, rentalId: saved.lines[0].rental_ids[0] };
}

type Out = { orderId: string; rentalId: string; start: Date; end: Date };

/** Booked from `start` to `end` and out since `start` (its pickup set to the start). */
async function out(productId: string, start: Date, end: Date): Promise<Out> {
  const o = await book(productId, start, end);
  // Through pickUpEnded(): its booked time may be over.
  const picked = await answer(pickUpEnded(db("owner"), current(), o.orderId));
  expect(picked, `pick up ${JSON.stringify(picked)}`).toMatchObject({ ok: true });
  run(`update platform.rentals set picked_up_at = starts_at where order_id = '${o.orderId}';`);
  return { ...o, start, end };
}

// ------------------------------------------------------------------ calls

type Answer = { ok: boolean; reason?: string } & Record<string, unknown>;

async function call(fn: string, args: Record<string, unknown>, who: Member = "staff"): Promise<Answer> {
  const { data, error } = await db(who).rpc(fn as never, { p_tenant_id: current().id, ...args } as never);
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as unknown as Answer;
}

/** The same call, answering a raised error by its code and message. */
async function callRaw(fn: string, args: Record<string, unknown>, who: Member = "staff") {
  const { data, error } = await db(who).rpc(fn as never, { p_tenant_id: current().id, ...args } as never);
  return error ? { error: `${error.code} ${error.message}` } : { data: data as unknown as Answer };
}

const send =
  (who: Member = "staff"): ConfirmSend =>
  async (fn, args) => {
    const { data, error } = await db(who).rpc(fn as never, args as never);
    if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
    return data as unknown as Answer as never;
  };

async function ctxOf(orderId: string, who: Member = "staff"): Promise<ChangeContext> {
  const ctx = await changeContext(db(who) as never, current().id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}

// ------------------------------------------------------------------ what was written

/** Everything a Return, Return early or Swap could have written. */
function written(orderId: string): string {
  return sqlValue(`select json_build_object(
    'charges', (select coalesce(json_agg(json_build_object('id', c.id, 'kind', c.kind, 'status', c.status, 'total', c.total) order by c.id), '[]')
      from platform.order_charges c where c.order_id = '${orderId}'),
    'rentals', (select coalesce(json_agg(json_build_object('id', n.id, 'returned_at', n.returned_at, 'return_charge_id', n.return_charge_id) order by n.id), '[]')
      from platform.rentals n where n.order_id = '${orderId}'),
    'reservations', (select coalesce(json_agg(json_build_object('id', r.id, 'state', r.state, 'swapped_at', r.swapped_at) order by r.id), '[]')
      from platform.reservations r where r.booking_id = '${orderId}'),
    'blocks', (select coalesce(json_agg(json_build_object('id', b.id, 'unit', b.unit_id, 'period', b.period) order by b.id), '[]')
      from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id where r.booking_id = '${orderId}'),
    'audit', (select count(*) from platform.audit_events a where a.entity_id = '${orderId}')
  )::text;`);
}

/** The order's charges that are not void, added up. */
const liveTotal = (orderId: string) =>
  Number(sqlValue(`select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status <> 'void';`));
const kindTotal = (orderId: string, kind: string) =>
  Number(
    sqlValue(
      `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status <> 'void' and kind = '${kind}';`,
    ),
  );
const returnedAt = (rentalId: string) =>
  new Date(sqlValue(`select to_json(returned_at) #>> '{}' from platform.rentals where id = '${rentalId}';`));
const swappedAt = (orderId: string) =>
  new Date(
    sqlValue(
      `select to_json(swapped_at) #>> '{}' from platform.reservations where booking_id = '${orderId}' and swapped_at is not null;`,
    ),
  );

async function refusedUnwritten(o: Out, reason: string, confirm: () => Promise<Confirmed>) {
  const before = written(o.orderId);
  const confirmed = await confirm();
  expect(confirmed, JSON.stringify(confirmed)).toMatchObject({ answer: { ok: false, reason } });
  expect(written(o.orderId)).toBe(before);
  return confirmed;
}

function landed(confirmed: Confirmed) {
  expect(confirmed, JSON.stringify(confirmed)).toMatchObject({ sent: true, answer: { ok: true } });
}

// ------------------------------------------------------------------ previews (what the dialogs show)

async function shownEarly(o: Out, P: Date, leftover: LeftoverChoice = "credit"): Promise<ShownEarly> {
  const built = await earlyReturnFor({ ...(await ctxOf(o.orderId)), now: P }, o.rentalId, P, leftover);
  if (!built.ok) throw new Error(`preview: ${JSON.stringify(built)}`);
  return { pricedAs: "booked", credit: built.preview.credit, difference: built.preview.difference ?? null };
}
const confirmEarlyAt = async (o: Out, P: Date, shown: ShownEarly) =>
  confirmEarly(await ctxOf(o.orderId), o.rentalId, "now", P, "credit", "recalculate", shown, send());

async function shownReturn(o: Out, P: Date): Promise<ShownReturn> {
  const built = await lateChargeFor({ ...(await ctxOf(o.orderId)), now: P }, o.rentalId, P);
  if (!built.ok) throw new Error(`preview: ${JSON.stringify(built)}`);
  const p = built.preview;
  return { pricedAs: "booked", late: p.late, amount: p.amount, freeBooking: p.freeBooking === true };
}
const confirmReturnAt = async (o: Out, P: Date, shown: ShownReturn) =>
  confirmReturn(await ctxOf(o.orderId), o.rentalId, "now", P, null, null, null, shown, send());

const swapChoice = (unitId: string): SwapChoice => ({
  unitId,
  option: "remainder",
  leftover: "credit",
  repair: false,
});
async function shownSwap(o: Out, P: Date, unitId: string): Promise<ShownSwap> {
  const built = await swapFor({ ...(await ctxOf(o.orderId)), now: P }, o.rentalId, P, swapChoice(unitId));
  if (!built.ok) throw new Error(`preview: ${JSON.stringify(built)}`);
  const p = built.preview;
  return {
    pricedAs: "booked",
    newCharged: p.newCharged,
    unusedCredit: p.unusedCredit,
    total: p.total,
    laterMonths: p.laterMonths,
    laterTotal: p.laterTotal,
  };
}
const confirmSwapAt = async (o: Out, P: Date, unitId: string, shown: ShownSwap) =>
  confirmSwap(await ctxOf(o.orderId), o.rentalId, P, swapChoice(unitId), shown, send());

// ================================================================== Return early

describe("Return early: Confirm saves the credit shown at P and records the return at P", () => {
  it("E1: ten days at ฿300, a day boundary (day 4 to 5) between P and Confirm: shown ฿1,800 at P, ฿1,800 saved, returned at P (Confirm's own time would give ฿1,500)", async () => {
    const T = dbNow();
    // Picked up 4 days and 1 minute before T: day 5 starts at T − 1 minute.
    const start = new Date(T.getTime() - MIN - 4 * DAY);
    const o = await out((await bike(perDay(300))).id, start, new Date(start.getTime() + 10 * DAY));
    const P = new Date(T.getTime() - 3 * MIN);
    const shown = await shownEarly(o, P);
    expect(shown.credit).toBe(thb(1800));
    landed(await confirmEarlyAt(o, P, shown));
    expect(kindTotal(o.orderId, "early_return")).toBe(-thb(1800));
    expect(returnedAt(o.rentalId)).toEqual(P);
    // History keeps the moment Confirm reached the database beside it.
    const history = await call("order_history", { p_order_id: o.orderId });
    const event = (history.events as { at: string; event: string; detail: Record<string, unknown> }[]).find(
      (e) => e.event === "return_early",
    )!;
    expect(new Date(event.detail.returned_at as string)).toEqual(P);
    expect(Date.parse(event.at)).toBeGreaterThan(T.getTime() - MIN);
  });

  it("E1, a day earlier: day 3 to 4 between P and Confirm: shown ฿2,100, ฿2,100 saved (Confirm's own time would give ฿1,800)", async () => {
    const T = dbNow();
    const start = new Date(T.getTime() - MIN - 3 * DAY);
    const o = await out((await bike(perDay(300))).id, start, new Date(start.getTime() + 10 * DAY));
    const P = new Date(T.getTime() - 3 * MIN);
    const shown = await shownEarly(o, P);
    expect(shown.credit).toBe(thb(2100));
    landed(await confirmEarlyAt(o, P, shown));
    expect(kindTotal(o.orderId, "early_return")).toBe(-thb(2100));
    expect(returnedAt(o.rentalId)).toEqual(P);
  });

  it("E2: P inside the booked period, Confirm after its end (T − 1 minute): the ฿0 credit shown is saved, returned at P (Confirm's own time: not_early)", async () => {
    const T = dbNow();
    const end = new Date(T.getTime() - MIN);
    const o = await out((await bike(perDay(300))).id, new Date(end.getTime() - 2 * DAY), end);
    const P = new Date(T.getTime() - 3 * MIN);
    const shown = await shownEarly(o, P);
    expect(shown.credit).toBe(0);
    landed(await confirmEarlyAt(o, P, shown));
    expect(kindTotal(o.orderId, "early_return")).toBe(0);
    expect(returnedAt(o.rentalId)).toEqual(P);
  });

  it("E3: a monthly rate (30 days ฿6,000), day 10 to 11 between P and Confirm: shown ฿3,000, ฿3,000 saved (Confirm's own time would give ฿2,700)", async () => {
    const T = dbNow();
    const start = new Date(T.getTime() - MIN - 10 * DAY);
    const o = await out((await bike(MONTHLY)).id, start, new Date(start.getTime() + 30 * DAY));
    expect(liveTotal(o.orderId)).toBe(thb(6000));
    const P = new Date(T.getTime() - 3 * MIN);
    const shown = await shownEarly(o, P);
    expect(shown.credit).toBe(thb(3000));
    landed(await confirmEarlyAt(o, P, shown));
    expect(kindTotal(o.orderId, "early_return")).toBe(-thb(3000));
    expect(returnedAt(o.rentalId)).toEqual(P);
  });

  it("E4: the rental extended by a day between the preview and Confirm (another edit): total_changed, nothing written", async () => {
    const T = dbNow();
    const start = new Date(T.getTime() - 2 * 60 * MIN - 2 * DAY);
    const o = await out((await bike(perDay(300))).id, start, new Date(start.getTime() + 5 * DAY));
    const P = new Date(T.getTime() - 3 * MIN);
    const shown = await shownEarly(o, P);
    expect(shown.credit).toBe(thb(600));
    const ext = await extensionFor(await ctxOf(o.orderId, "owner"), o.rentalId, new Date(o.end.getTime() + DAY));
    if (!ext.ok) throw new Error(JSON.stringify(ext));
    expect(
      await call("extend_rental", { p_order_id: o.orderId, p_rental_id: o.rentalId, p_request: ext.request }, "owner"),
    ).toMatchObject({ ok: true });
    await refusedUnwritten(o, "total_changed", () => confirmEarlyAt(o, P, shown));
  });

  it("E5: P 30:02 old by the app's server: stale_price, nothing written", async () => {
    const T = dbNow();
    const start = new Date(T.getTime() - 2 * 60 * MIN - 2 * DAY);
    const o = await out((await bike(perDay(300))).id, start, new Date(start.getTime() + 5 * DAY));
    const P = new Date(T.getTime() - 30 * MIN - 2 * SEC);
    const shown = await shownEarly(o, P);
    await refusedUnwritten(o, "stale_price", () => confirmEarlyAt(o, P, shown));
  });
});

// ================================================================== Return

describe("Return: Confirm saves the late charge shown at P and records the return at P", () => {
  it("R1: two days at ฿300, the booked end (T − 1 minute) between P and Confirm: on time at P, nothing charged, returned at P (Confirm's own time: a late day, ฿300)", async () => {
    const T = dbNow();
    const end = new Date(T.getTime() - MIN);
    const o = await out((await bike(perDay(300))).id, new Date(end.getTime() - 2 * DAY), end);
    const P = new Date(T.getTime() - 3 * MIN);
    const shown = await shownReturn(o, P);
    expect(shown).toEqual({ pricedAs: "booked", late: false, amount: null, freeBooking: false });
    landed(await confirmReturnAt(o, P, shown));
    expect(kindTotal(o.orderId, "late_return")).toBe(0);
    expect(returnedAt(o.rentalId)).toEqual(P);
  });

  it("R2: ฿50 an hour late (a shop charging late hours by the hour), an hour boundary (60 minutes late, at T − 1 minute) between P and Confirm: shown ฿50, ฿50 saved, returned at P (Confirm's own time: ฿100)", async () => {
    current = () => hourlyShop;
    onTestFinished(() => {
      current = () => shop;
    });
    const T = dbNow();
    const end = new Date(T.getTime() - 61 * MIN);
    const o = await out((await bike(HOURLY)).id, new Date(end.getTime() - 2 * DAY), end);
    const P = new Date(T.getTime() - 3 * MIN);
    const shown = await shownReturn(o, P);
    expect(shown).toEqual({ pricedAs: "booked", late: true, amount: thb(50), freeBooking: false });
    landed(await confirmReturnAt(o, P, shown));
    expect(kindTotal(o.orderId, "late_return")).toBe(thb(50));
    expect(returnedAt(o.rentalId)).toEqual(P);
  });

  it("R3: P 30:02 old by the app's server: stale_price, nothing written", async () => {
    const T = dbNow();
    const end = new Date(T.getTime() + 60 * MIN);
    const o = await out((await bike(perDay(300))).id, new Date(end.getTime() - 2 * DAY), end);
    const P = new Date(T.getTime() - 30 * MIN - 2 * SEC);
    const shown = await shownReturn(o, P);
    await refusedUnwritten(o, "stale_price", () => confirmReturnAt(o, P, shown));
  });

  // Review of PR 249: "Change the late charge" sends the computed late
  // charge shown (the "was") and the amount typed, each compared again at P.
  it("R4: staff's own late charge, 58 minutes late at P (the end at T − 61 minutes, one late day either side of Confirm): ฿300 computed, ฿30 typed with a reason, ฿30 saved, returned at P", async () => {
    const T = dbNow();
    const end = new Date(T.getTime() - 61 * MIN);
    const o = await out((await bike(perDay(300))).id, new Date(end.getTime() - 2 * DAY), end);
    const P = new Date(T.getTime() - 3 * MIN);
    const shown: ShownReturn = { ...(await shownReturn(o, P)), typed: thb(30) };
    expect(shown).toEqual({ pricedAs: "booked", late: true, amount: thb(300), freeBooking: false, typed: thb(30) });
    const own = { amount: thb(30), reason: "Regular" };
    landed(await confirmReturn(await ctxOf(o.orderId, "owner"), o.rentalId, "now", P, null, null, own, shown, send("owner")));
    expect(kindTotal(o.orderId, "late_return")).toBe(thb(30));
    expect(returnedAt(o.rentalId)).toEqual(P);
  });
});

// ================================================================== Swap

describe("Swap: Confirm saves the swap charge shown at P and records the swap at P", () => {
  it("S1: three days at ฿300 swapped to a ฿500 bike, day 1 to 2 between P and Confirm: ฿400 extra shown and saved (order ฿1,300), swapped at P (Confirm's own time: ฿200, ฿1,100)", async () => {
    const T = dbNow();
    const start = new Date(T.getTime() - MIN - DAY);
    const o = await out((await bike(perDay(300))).id, start, new Date(start.getTime() + 3 * DAY));
    const to = await bike(perDay(500));
    const P = new Date(T.getTime() - 3 * MIN);
    const shown = await shownSwap(o, P, to.units[0]);
    expect(shown).toMatchObject({ unusedCredit: thb(600), newCharged: thb(1000), total: thb(400) });
    landed(await confirmSwapAt(o, P, to.units[0], shown));
    expect(liveTotal(o.orderId)).toBe(thb(1300));
    expect(swappedAt(o.orderId)).toEqual(P);
  });

  it("S1, a day earlier: four days, day 2 to 3 between P and Confirm: ฿400 extra (order ฿1,600) (Confirm's own time: ฿200, ฿1,400)", async () => {
    const T = dbNow();
    const start = new Date(T.getTime() - MIN - 2 * DAY);
    const o = await out((await bike(perDay(300))).id, start, new Date(start.getTime() + 4 * DAY));
    const to = await bike(perDay(500));
    const P = new Date(T.getTime() - 3 * MIN);
    const shown = await shownSwap(o, P, to.units[0]);
    expect(shown).toMatchObject({ unusedCredit: thb(600), newCharged: thb(1000), total: thb(400) });
    landed(await confirmSwapAt(o, P, to.units[0], shown));
    expect(liveTotal(o.orderId)).toBe(thb(1600));
    expect(swappedAt(o.orderId)).toEqual(P);
  });

  it("S2: the new bike was out with another booking until T − 2 minutes (busy between P and Confirm, free at Confirm): unit_taken, nothing written", async () => {
    const T = dbNow();
    const start = new Date(T.getTime() - 2 * 60 * MIN - DAY);
    const o = await out((await bike(perDay(300))).id, start, new Date(start.getTime() + 3 * DAY));
    const to = await bike(perDay(500));
    // Another order holds the new bike until two minutes before T.
    await book(to.id, new Date(T.getTime() - DAY), new Date(T.getTime() - 2 * MIN));
    const P = new Date(T.getTime() - 3 * MIN);
    const shown = await shownSwap(o, P, to.units[0]);
    await refusedUnwritten(o, "unit_taken", () => confirmSwapAt(o, P, to.units[0], shown));
  });

  it("S3 (a pin): the new bike booked from an hour after T: unit_taken, nothing written", async () => {
    const T = dbNow();
    const start = new Date(T.getTime() - 2 * 60 * MIN - DAY);
    const o = await out((await bike(perDay(300))).id, start, new Date(start.getTime() + 3 * DAY));
    const to = await bike(perDay(500));
    await book(to.id, new Date(T.getTime() + 60 * MIN), new Date(T.getTime() + 120 * MIN));
    const P = new Date(T.getTime() - 3 * MIN);
    const shown = await shownSwap(o, P, to.units[0]);
    await refusedUnwritten(o, "unit_taken", () => confirmSwapAt(o, P, to.units[0], shown));
  });

  it("S4: the new bike's price changed to ฿600 between the preview and Confirm (a price rule): total_changed, nothing written", async () => {
    const T = dbNow();
    const start = new Date(T.getTime() - 2 * 60 * MIN - DAY);
    const o = await out((await bike(perDay(300))).id, start, new Date(start.getTime() + 3 * DAY));
    const to = await bike(perDay(500));
    const P = new Date(T.getTime() - 3 * MIN);
    const shown = await shownSwap(o, P, to.units[0]);
    const priced = await db("owner").rpc("save_product_pricing", {
      p_product_id: to.id,
      p_settings: perDay(600) as never,
    });
    if (priced.error) throw new Error(priced.error.message);
    await refusedUnwritten(o, "total_changed", () => confirmSwapAt(o, P, to.units[0], shown));
  });

  it("S5: P 30:02 old by the app's server: stale_price, nothing written", async () => {
    const T = dbNow();
    const start = new Date(T.getTime() - 2 * 60 * MIN - DAY);
    const o = await out((await bike(perDay(300))).id, start, new Date(start.getTime() + 3 * DAY));
    const to = await bike(perDay(500));
    const P = new Date(T.getTime() - 30 * MIN - 2 * SEC);
    const shown = await shownSwap(o, P, to.units[0]);
    await refusedUnwritten(o, "stale_price", () => confirmSwapAt(o, P, to.units[0], shown));
  });
});

// ================================================================== the database's own check

/**
 * The request each function is sent, priced at P with priced_at = P (what
 * confirmReturn(), confirmEarly() and confirmSwap() send), for a rental out
 * since two hours and a day before T, to end three days after its start.
 */
/** P itself, or how to read it once the rental is out (D1: after the setup, so a slow runner can't make it stale). */
type PAt = Date | (() => Date);
async function requests(T: Date) {
  const start = new Date(T.getTime() - 2 * 60 * MIN - DAY);
  const make = async (at: PAt) => {
    const o = await out((await bike(perDay(300))).id, start, new Date(start.getTime() + 3 * DAY));
    return { o, P: typeof at === "function" ? at() : at };
  };
  return {
    early: async (at: PAt) => {
      const { o, P } = await make(at);
      const built = await earlyReturnFor({ ...(await ctxOf(o.orderId)), now: P }, o.rentalId, P, "credit");
      if (!built.ok) throw new Error(JSON.stringify(built));
      return { o, P, fn: "return_early", request: { ...built.request, priced_at: P.toISOString() } as Record<string, unknown> };
    },
    back: async (at: PAt) => {
      const { o, P } = await make(at);
      return {
        o,
        P,
        fn: "return_rental",
        request: { returned_at: P.toISOString(), priced_at: P.toISOString() } as Record<string, unknown>,
      };
    },
    swap: async (at: PAt) => {
      const { o, P } = await make(at);
      const to = await bike(perDay(500));
      const built = await swapFor({ ...(await ctxOf(o.orderId)), now: P }, o.rentalId, P, swapChoice(to.units[0]));
      if (!built.ok) throw new Error(JSON.stringify(built));
      return { o, P, fn: "swap_rental_unit", request: { ...built.request, priced_at: P.toISOString() } as Record<string, unknown> };
    },
  };
}
type Made = { o: Out; P: Date; fn: string; request: Record<string, unknown> };
const sendDirect = (m: Made) =>
  callRaw(m.fn, { p_order_id: m.o.orderId, p_rental_id: m.o.rentalId, p_request: m.request });

describe("the database checks P itself (it records the time): 30 minutes back, never ahead", () => {
  it("D1: priced_at 29:30 old (30 seconds left for building and travel): taken by each function, recorded at P; return_rental needs no permission or reason for it", async () => {
    for (const kind of ["early", "back", "swap"] as const) {
      // T is read once the rental is out (review of PR 249): only the
      // pricing lies between it and the send.
      const m = await (await requests(dbNow()))[kind](() => new Date(dbNow().getTime() - 29 * MIN - 30 * SEC));
      const answer = await sendDirect(m);
      expect(answer, `${m.fn} ${JSON.stringify(answer)}`).toMatchObject({ data: { ok: true } });
      if (kind === "swap") expect(swappedAt(m.o.orderId)).toEqual(m.P);
      else expect(returnedAt(m.o.rentalId)).toEqual(m.P);
    }
  });

  it("D2: priced_at 30:02 old: stale_price from each function, nothing written", async () => {
    for (const kind of ["early", "back", "swap"] as const) {
      const T = dbNow();
      const m = await (await requests(T))[kind](new Date(T.getTime() - 30 * MIN - 2 * SEC));
      const before = written(m.o.orderId);
      expect(await sendDirect(m), m.fn).toEqual({ data: { ok: false, reason: "stale_price" } });
      expect(written(m.o.orderId), m.fn).toBe(before);
    }
  });

  it("D3: priced_at two minutes ahead of the database's clock: in_the_future from each function (any future time is), nothing written", async () => {
    for (const kind of ["early", "back", "swap"] as const) {
      const T = dbNow();
      const m = await (await requests(T))[kind](new Date(T.getTime() + 2 * MIN));
      const before = written(m.o.orderId);
      expect(await sendDirect(m), m.fn).toEqual({ data: { ok: false, reason: "in_the_future" } });
      expect(written(m.o.orderId), m.fn).toBe(before);
    }
  });

  it("D4: priced_at not the time recorded, not a time, or beside a reason (a return staff dated): invalid_request, nothing written", async () => {
    const T = dbNow();
    const made = await requests(T);
    const P = new Date(T.getTime() - MIN);
    const other = new Date(T.getTime() - 2 * MIN).toISOString();
    for (const [m, change] of [
      [await made.early(P), { returned_at: other }],
      [await made.back(P), { returned_at: other }],
      [await made.back(P), { reason: "Came back then" }],
      [await made.back(P), { priced_at: "yesterday" }],
      [await made.swap(P), { at: other }],
      [await made.swap(P), { priced_at: 5 }],
    ] as const) {
      const before = written(m.o.orderId);
      const answer = await sendDirect({ ...m, request: { ...m.request, ...change } });
      expect(answer, `${m.fn} ${JSON.stringify(change)}`).toEqual({ error: "22023 invalid_request" });
      expect(written(m.o.orderId)).toBe(before);
    }
  });

  it("D5 (a pin): a return dated 29:30 back by staff without priced_at is still a correction: back_dated_not_allowed for staff who may not edit a return time", async () => {
    const T = dbNow();
    const m = await (await requests(T)).back(new Date(T.getTime() - 29 * MIN - 30 * SEC));
    const before = written(m.o.orderId);
    const picked = { ...m.request };
    delete picked.priced_at;
    expect(await sendDirect({ ...m, request: picked })).toEqual({ data: { ok: false, reason: "back_dated_not_allowed" } });
    expect(written(m.o.orderId)).toBe(before);
  });
});

// ================================================================== the reverse mix

/**
 * Mark, 15 Dec 2026 (decision 1): until "push to staging", main's Netlify
 * deploys run this app against main's functions, which know no priced_at:
 * every "now" Return, Return early and Swap is refused invalid_request with
 * nothing written. Proven here against main's own definitions (the bodies
 * migration 20261231000300 md5-checks before it replaces them), swapped in
 * for one transaction that is then rolled back, and called as the member.
 */
const MIGRATIONS = join(__dirname, "..", "..", "..", "..", "supabase", "migrations");
const MAIN: Record<string, { file: string; md5: string }> = {
  return_rental: { file: "20261214000100_platform_charge_rules.sql", md5: "5ac6bbfbfc56a593cae00e87ebf7d3bf" },
  return_early: { file: "20261208000100_platform_order_follow_ups.sql", md5: "1c211def7dda1432e6231b8c85e689f0" },
  swap_rental_unit: { file: "20261231000200_platform_swap_later_months.sql", md5: "d19f0db4c7d4686085b0c2671637008f" },
};

/**
 * Main's `create or replace function platform.<fn>(…)`, made
 * `create function platform.<fn>_before_234(…)` (a test-only name, as
 * swap-later-months.test.ts loads its prior function), its comments left
 * out: the tests' SQL caller refuses a dollar-quoted body that reads as a
 * call of one of the 14 price writers (packages/db/testing/sql-caller.mts),
 * and two of these name one in a comment. Its body is checked to be the one
 * this PR's migration replaces (its md5).
 */
function mainDefinition(fn: string): string {
  const text = readFileSync(join(MIGRATIONS, MAIN[fn].file), "utf8").replace(/\r\n/g, "\n");
  const start = text.indexOf(`create or replace function platform.${fn}(`);
  const end = text.indexOf("\n$function$;", start) + "\n$function$;".length;
  const statement = text.slice(start, end);
  const body = statement.slice(
    statement.indexOf("as $function$") + "as $function$".length,
    statement.lastIndexOf("$function$"),
  );
  expect(createHash("md5").update(body).digest("hex"), `${fn}: main's body`).toBe(MAIN[fn].md5);
  return statement
    .replace(/--[^\n]*/g, "")
    .replace(`create or replace function platform.${fn}(`, `create function platform.${fn}_before_234(`);
}

describe("the reverse mix: this app against main's functions", () => {
  it("M1: each of the three, main's definition, the request this app sends (priced_at): invalid_request raised, nothing written", async () => {
    const T = dbNow();
    const made = await requests(T);
    const P = new Date(T.getTime() - MIN);
    for (const m of [await made.back(P), await made.early(P), await made.swap(P)]) {
      const before = written(m.o.orderId);
      const claims = JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" });
      const done = sql(
        [
          "begin;",
          mainDefinition(m.fn),
          `select set_config('request.jwt.claims', '${claims}', true);`,
          `select platform.${m.fn}_before_234('${shop.id}', '${m.o.orderId}', '${m.o.rentalId}', $req$${JSON.stringify(m.request)}$req$::jsonb);`,
          "rollback;",
        ].join("\n"),
      );
      expect(done.failed, m.fn).toMatch(/ERROR:\s+invalid_request/);
      expect(written(m.o.orderId), m.fn).toBe(before);
      // The function in force is no longer main's: this PR's migration replaced it.
      expect(
        sqlValue(
          `select md5(prosrc) <> '${MAIN[m.fn].md5}' from pg_proc where oid = 'platform.${m.fn}(uuid,uuid,uuid,jsonb)'::regprocedure;`,
        ),
      ).toBe("t");
    }
  });
});
