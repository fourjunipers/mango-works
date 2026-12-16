/**
 * Issue 247 (Mark, 16 Dec 2026): PR 242's follow-ups on a swap's later
 * months, and issue 253 (f).
 *
 *  1. Dates shortened or moved earlier before pickup, then swapped: a later
 *     month whose lines are all taken back already is dead. It is left as
 *     it is (it comes to ฿0); only live months (a period line of the rental
 *     still billed) are re-issued. Dead lines that do not come to ฿0 are
 *     refused charges_changed, in the app and in the database.
 *  2. A special price, a re-price, then a swap: the dry run and the write
 *     read the same price-change rules, the rental's and its extras'.
 *  3. Mixed later months (one priced the same): later_periods_needed,
 *     nothing written (the fix that lets it through is issue 265).
 *  4. The rental's extras: the set and the end check cover them.
 *  5. The picker: a unit on this order at a touching time is not offered
 *     (unit_twice); a unit whose only block is a hold that has run out is.
 *  (f) The swap's clock checks read clock_timestamp() with every lock held.
 *
 * Each case books vehicles of its own, as staff, priced by the day unless it
 * says otherwise, with no buffers. `daysAgo` is how long ago the rental was
 * picked up (10: the swap falls on day 11; 9: its day-earlier twin). Amounts
 * are THB minor units. A rental's "total" is the sum of its lines on charges
 * that are not void: what the customer is charged for it.
 *
 * The figures follow the swap charge as it is (R-B, unchanged here): the day
 * the swap falls on stays at the old bike's rate, the whole days after it go
 * at the new one (a swap on day 11 of 20 days at ฿300 to ฿500: ฿6,000 plus 9
 * days at ฿200, ฿7,800). Billing months are calendar months from the start
 * (monthsOf()), so a month's own figure is counted in its days
 * (daysBetween()); a rental's total does not depend on them.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  changeContext,
  earlyReturnFor,
  extensionFor,
  repriceBooking,
  swapFor,
  swapUnitsFor,
  additionFor,
  type ChangeContext,
  type SwapChoice,
} from "@/lib/order-changes";
import { nowSent } from "@/lib/order-change-rules";
import { refusalOfError } from "@/lib/order-calls";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  seenWaitingForLock,
  serviceClient,
  sql,
  sqlBackground,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { customer, minutes, name, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

const DAY = 86_400_000;
const SEC = 1_000;
const MIN = 60 * SEC;
const thb = (baht: number) => baht * 100;

let shop: TestTenant;
const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;

beforeAll(async () => {
  shop = await createTenant("swap247", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  const { error } = await owner().rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: { deposit_mode: "none", coupons_enabled: false } as never,
  });
  if (error) throw new Error(error.message);
}, 120_000);
afterAll(async () => deleteTenant(shop));

// ------------------------------------------------------------------ set-up

type PriceSettings = Record<string, unknown>;
const perDay = (baht: number): PriceSettings => ({
  pricing_method: "per_period",
  price_amount: thb(baht),
  price_period: "day",
});
const perMonth = (baht: number): PriceSettings => ({
  pricing_method: "per_period",
  price_amount: thb(baht),
  price_period: "month",
});
/** ฿300 a day, ฿6,000 for 20 days and more (30 days ฿6,000), as clock-confirm's. */
const TIERED: PriceSettings = {
  pricing_method: "tiered",
  own_list: {
    days: Array.from({ length: 30 }, (_, i) => ({
      day: i + 1,
      value: Math.min(thb(300) * (i + 1), thb(6000)),
      source: "manual",
    })),
  },
};

async function price(productId: string, settings: PriceSettings) {
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: productId,
    p_settings: settings as never,
  });
  if (error) throw new Error(error.message);
}

async function bikeAt(settings: PriceSettings | number, units = 1) {
  const own = await vehicle(shop, units);
  await price(own.id, typeof settings === "number" ? perDay(settings) : settings);
  return own;
}

async function helmetAt(baht: number) {
  const made = await owner().rpc("create_general_product", {
    p_tenant_id: shop.id,
    p_type: "gear",
    p_name: name("Helmet"),
    p_track_units: false,
    p_quantities: [{ location_id: shop.locationId, quantity: 10 }],
  } as never);
  if (made.error) throw new Error(made.error.message);
  const id = made.data as unknown as string;
  await price(id, perDay(baht));
  return id;
}

type Line = { product: string; start: Date; end: Date; parent?: number };

async function book(
  lines: Line[],
  opts: { priceChanges?: { line: number; amount: number }[]; hold?: boolean } = {},
) {
  const answer = await bookAsStaff((opts.priceChanges ? owner() : staff()) as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    lines: lines.map((l) => ({
      productId: l.product,
      start: l.start,
      end: l.end,
      quantity: 1,
      ...(l.parent === undefined ? {} : { parent: l.parent }),
    })),
    ...(opts.priceChanges
      ? { priceChanges: opts.priceChanges.map((c) => ({ line: c.line, amount: BigInt(c.amount), reason: "Regular" })) }
      : {}),
    ...(opts.hold ? { hold: true } : {}),
    idempotencyKey: randomUUID(),
  });
  if (!answer.ok) throw new Error(`book: ${JSON.stringify(answer)}`);
  return { orderId: answer.booking_id, rentalIds: answer.lines.flatMap((l) => l.rental_ids) };
}

async function ctxOf(orderId: string): Promise<ChangeContext> {
  const ctx = await changeContext(staff() as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}

async function call(fn: string, args: Record<string, unknown>) {
  const { data, error } = await staff().rpc(fn as never, { p_tenant_id: shop.id, ...args } as never);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as unknown as { ok: boolean; reason?: string } & Record<string, unknown>;
}

async function payAll(orderId: string) {
  const owed = Number(
    sqlValue(
      `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status <> 'void';`,
    ),
  );
  const paid = Number(
    sqlValue(
      `select coalesce(sum(a.amount), 0) from platform.payment_allocations a join platform.order_charges c on c.id = a.charge_id where c.order_id = '${orderId}' and c.status <> 'void';`,
    ),
  );
  if (owed - paid <= 0) return;
  const done = await call("record_payment", {
    p_payment: { order_id: orderId, amount: owed - paid, method: "cash", kind: "payment", idempotency_key: randomUUID() },
  });
  expect(done, "payment").toMatchObject({ ok: true });
}

async function pickUp(orderId: string, rentalIds?: string[]) {
  expect(
    await call("pick_up", { p_order_id: orderId, ...(rentalIds ? { p_request: { rental_ids: rentalIds } } : {}) }),
  ).toMatchObject({ ok: true });
  sql(
    `update platform.rentals set picked_up_at = starts_at where order_id = '${orderId}'${
      rentalIds ? ` and id in (${rentalIds.map((r) => `'${r}'`).join(", ")})` : ""
    };`,
  );
}

/** Change dates as the dialog sends it: the rental moved to [start, end), re-priced. */
async function changeDates(orderId: string, rentalId: string, start: Date, end: Date) {
  const ctx = await ctxOf(orderId);
  const dates = new Map(
    ctx.rentals.map((r) =>
      r.id === rentalId || r.parent_rental_id === rentalId
        ? [r.id, { start, end }]
        : [r.id, { start: new Date(r.starts_at), end: new Date(r.ends_at) }],
    ),
  );
  const built = await repriceBooking(ctx, { dates });
  if (!built.ok) throw new Error(JSON.stringify(built));
  const answer = await call("change_rental_dates", {
    p_order_id: orderId,
    p_request: {
      rentals: [...dates].map(([id, d]) => ({ rental_id: id, starts_at: d.start.toISOString(), ends_at: d.end.toISOString() })),
      replace: built.repriced.replace,
      priced_as: built.repriced.pricedAs,
      charges: built.repriced.charges,
    },
  });
  expect(answer, `change_rental_dates ${JSON.stringify(answer)}`).toMatchObject({ ok: true });
}

/** The order re-priced as it stands. */
async function reprice(orderId: string) {
  const ctx = await ctxOf(orderId);
  const main = ctx.rentals[0];
  await changeDates(orderId, main.id, new Date(main.starts_at), new Date(main.ends_at));
}

const choiceOf = (unitId: string, option: SwapChoice["option"] = "remainder"): SwapChoice => ({
  unitId,
  option,
  leftover: "credit",
  repair: false,
});

/** The Swap dialog's request now. */
async function swapRequest(orderId: string, rentalId: string, unitId: string, option?: SwapChoice["option"]) {
  const built = await swapFor(await ctxOf(orderId), rentalId, nowSent(), choiceOf(unitId, option));
  return built;
}

async function swap(orderId: string, rentalId: string, unitId: string, option?: SwapChoice["option"]) {
  const built = await swapRequest(orderId, rentalId, unitId, option);
  if (!built.ok) throw new Error(`swapFor: ${JSON.stringify(built)}`);
  const answer = await call("swap_rental_unit", {
    p_order_id: orderId,
    p_rental_id: rentalId,
    p_request: built.request,
  });
  return { built, answer };
}

/** What the rental's lines from `from` to `to` on charges that are not void come to. */
function billed(rentalId: string, from: string | Date = "-infinity", to: string | Date = "infinity"): number {
  const at = (d: string | Date) => (typeof d === "string" ? d : d.toISOString());
  return Number(
    sqlValue(
      `select coalesce(sum(l.amount), 0) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.rental_id = '${rentalId}' and c.status <> 'void' and l.period_start >= '${at(from)}' and l.period_start < '${at(to)}';`,
    ),
  );
}

/** What the rental's lines on charges that are not void come to, whatever their time. */
const total = (rentalId: string) =>
  Number(
    sqlValue(
      `select coalesce(sum(l.amount), 0) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.rental_id = '${rentalId}' and c.status <> 'void';`,
    ),
  );

const swapTotal = (orderId: string) =>
  Number(
    sqlValue(
      `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and kind = 'swap' and status <> 'void';`,
    ),
  );

/** Every charge of the order, its status and the money on it, in the order written. */
function charges(orderId: string): { id: string; kind: string; status: string; allocated: number }[] {
  return JSON.parse(
    sqlValue(
      `select coalesce(json_agg(json_build_object('id', c.id, 'kind', c.kind, 'status', c.status, 'allocated', coalesce((select sum(a.amount) from platform.payment_allocations a where a.charge_id = c.id), 0)) order by c.seq), '[]') from platform.order_charges c where c.order_id = '${orderId}';`,
    ),
  );
}

/** Pin: no charge that held money before the call is void after it. */
function noMoneyVoided(before: ReturnType<typeof charges>, orderId: string) {
  const after = new Map(charges(orderId).map((c) => [c.id, c]));
  for (const c of before.filter((x) => x.status !== "void" && x.allocated !== 0))
    expect(after.get(c.id)?.status, `charge ${c.kind} ${c.id} held money`).not.toBe("void");
}

/** Period lines of the rental still billed (open, not taken back, on a live charge) from `from`. */
function billedPeriodLines(rentalId: string, from: string | Date): { product_id: string; amount: number }[] {
  const at = typeof from === "string" ? from : from.toISOString();
  return JSON.parse(
    sqlValue(
      `select coalesce(json_agg(json_build_object('product_id', l.product_id, 'amount', l.amount)), '[]') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.rental_id = '${rentalId}' and l.kind = 'period' and l.closed_at is null and c.status <> 'void' and l.period_start >= '${at}' and not platform_private.line_taken_back(l.id);`,
    ),
  );
}

/** The rental's billing months as booked: each month's start, then the rental's end. */
function monthsOf(rentalId: string): string[] {
  const starts = JSON.parse(
    sqlValue(
      `select coalesce(json_agg(distinct l.period_start), '[]') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.rental_id = '${rentalId}' and l.kind = 'period' and c.kind in ('booking', 'period');`,
    ),
  ) as string[];
  const end = sqlValue(`select to_json(ends_at) #>> '{}' from platform.rentals where id = '${rentalId}';`);
  return [...starts.map((x) => new Date(x).toISOString()).sort(), new Date(end).toISOString()];
}

const daysBetween = (a: string | Date, b: string | Date) =>
  Math.round((new Date(b).getTime() - new Date(a).getTime()) / DAY);

const written = (orderId: string) =>
  Number(sqlValue(`select count(*) from platform.order_charges where order_id = '${orderId}';`));

/** A pickup `daysAgo` days and an hour ago, as swap-later-months.test.ts places it. */
const pickedUp = (daysAgo: number) => minutes(-60 - daysAgo * 24 * 60);

// ================================================================== item 1

/**
 * 45 days at ฿300 from `start`, paid (booking ฿9,000 for month 1, a period
 * charge of ฿4,500 for month 2), its dates changed before pickup, then
 * picked up.
 */
async function changedBeforePickup(start: Date, to: { start: Date; end: Date }, opts: { paid?: boolean; days?: number } = {}) {
  const old = await bikeAt(300);
  const dear = await bikeAt(500);
  const o = await book([{ product: old.id, start, end: new Date(start.getTime() + (opts.days ?? 45) * DAY) }]);
  if (opts.paid !== false) await payAll(o.orderId);
  await changeDates(o.orderId, o.rentalIds[0], to.start, to.end);
  await pickUp(o.orderId);
  return { o, old, dear, rental: o.rentalIds[0], oldEnd: new Date(start.getTime() + (opts.days ?? 45) * DAY) };
}

describe("item 1: dates shortened or moved earlier before pickup, then swapped", () => {
  for (const [daysAgo, right, swapCharge] of [
    [10, 7_800, 1_800],
    [9, 8_000, 2_000],
  ] as const)
    it(`1a/1b shortened 45 to 20 days, ฿13,500 paid, swapped on day ${daysAgo + 1} to ฿500: ฿${right} (swap charge ฿${swapCharge}); the dead month 2 comes to ฿0, no money voided`, async () => {
      const start = pickedUp(daysAgo);
      const end20 = new Date(start.getTime() + 20 * DAY);
      const { o, dear, rental, oldEnd } = await changedBeforePickup(start, { start, end: end20 });
      const before = charges(o.orderId);
      const { answer } = await swap(o.orderId, rental, dear.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(total(rental)).toBe(thb(right));
      expect(swapTotal(o.orderId)).toBe(thb(swapCharge));
      expect(billed(rental, end20, oldEnd)).toBe(0);
      expect(billedPeriodLines(rental, end20)).toEqual([]);
      noMoneyVoided(before, o.orderId);
    });

  for (const daysAgo of [10, 9])
    it(`1c the ฿0 case: the same, swapped with No charge on day ${daysAgo + 1}: ฿6,000, a swap charge of ฿0`, async () => {
      const start = pickedUp(daysAgo);
      const end20 = new Date(start.getTime() + 20 * DAY);
      const { o, dear, rental } = await changedBeforePickup(start, { start, end: end20 });
      const { answer } = await swap(o.orderId, rental, dear.units[0], "no_charge");
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(total(rental)).toBe(thb(6_000));
      expect(swapTotal(o.orderId)).toBe(0);
    });

  for (const [daysAgo, right] of [
    [10, 12_800],
    [9, 13_000],
  ] as const)
    it(`1d moved 15 days earlier and 30 days long, paid, swapped on day ${daysAgo + 1}: ฿${right}`, async () => {
      const start = pickedUp(daysAgo);
      const booked = new Date(start.getTime() + 15 * DAY);
      const { o, dear, rental, oldEnd } = await changedBeforePickup(booked, {
        start,
        end: new Date(start.getTime() + 30 * DAY),
      });
      const before = charges(o.orderId);
      const { answer } = await swap(o.orderId, rental, dear.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(total(rental)).toBe(thb(right));
      expect(billed(rental, new Date(start.getTime() + 30 * DAY), oldEnd)).toBe(0);
      noMoneyVoided(before, o.orderId);
    });

  for (const [daysAgo, right] of [
    [10, 17_800],
    [9, 18_000],
  ] as const)
    it(`1e shortened 45 to 40 days (a live month 2 left: the other branch), paid, swapped on day ${daysAgo + 1}: ฿${right}, month 2 the new bike's once`, async () => {
      const start = pickedUp(daysAgo);
      const end40 = new Date(start.getTime() + 40 * DAY);
      const { o, dear, rental } = await changedBeforePickup(start, { start, end: end40 });
      const { answer } = await swap(o.orderId, rental, dear.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(total(rental)).toBe(thb(right));
      const m2 = monthsOf(rental)[1];
      expect(billed(rental, m2, end40)).toBe(thb(500) * daysBetween(m2, end40));
      expect(billedPeriodLines(rental, m2)).toEqual([{ product_id: dear.id, amount: thb(500) * daysBetween(m2, end40) }]);
    });

  for (const daysAgo of [10, 9])
    it(`1f by the month (฿9,000 a month), paid, shortened to 20 days, swapped to ฿15,000 a month on day ${daysAgo + 1}: the shortened month and the swap charge, nothing after day 20`, async () => {
      const old = await bikeAt(perMonth(9_000));
      const dear = await bikeAt(perMonth(15_000));
      const start = pickedUp(daysAgo);
      const oldEnd = new Date(start.getTime() + 45 * DAY);
      const end20 = new Date(start.getTime() + 20 * DAY);
      const o = await book([{ product: old.id, start, end: oldEnd }]);
      const rental = o.rentalIds[0];
      await payAll(o.orderId);
      await changeDates(o.orderId, rental, start, end20);
      await pickUp(o.orderId);
      const shortened = total(rental);
      expect(shortened).toBeGreaterThan(0);
      const { answer } = await swap(o.orderId, rental, dear.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      // Whatever the swap charge comes to at a monthly rate (R-B, unchanged),
      // the rental is the shortened month and that charge, nothing more.
      expect(total(rental)).toBe(shortened + swapTotal(o.orderId));
      expect(billed(rental, end20, oldEnd)).toBe(0);
    });

  for (const [daysAgo, right] of [
    [10, 7_800],
    [9, 8_000],
  ] as const)
    it(`1g shortened 45 to 20 days unpaid (the re-price voided month 2), swapped on day ${daysAgo + 1}: ฿${right} (a pin)`, async () => {
      const start = pickedUp(daysAgo);
      const { o, dear, rental } = await changedBeforePickup(
        start,
        { start, end: new Date(start.getTime() + 20 * DAY) },
        { paid: false },
      );
      const { answer } = await swap(o.orderId, rental, dear.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(total(rental)).toBe(thb(right));
    });

  it("1h later readers after 1a: Extend a day past the end costs the new bike's ฿500; Return early credits only the new bike's days, nothing after day 20", async () => {
    const start = pickedUp(10);
    const end20 = new Date(start.getTime() + 20 * DAY);
    const { o, dear, rental, oldEnd } = await changedBeforePickup(start, { start, end: end20 });
    const { answer } = await swap(o.orderId, rental, dear.units[0]);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    const extend = await extensionFor(await ctxOf(o.orderId), rental, new Date(end20.getTime() + DAY));
    if (!extend.ok) throw new Error(JSON.stringify(extend));
    expect(extend.preview.total).toBe(thb(500));
    const early = await earlyReturnFor(await ctxOf(o.orderId), rental, nowSent(), "credit");
    if (!early.ok) throw new Error(JSON.stringify(early));
    const returned = await call("return_early", { p_order_id: o.orderId, p_rental_id: rental, p_request: early.request });
    expect(returned, JSON.stringify(returned)).toMatchObject({ ok: true });
    const credited = JSON.parse(
      sqlValue(
        `select coalesce(json_agg(distinct l.product_id), '[]') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${o.orderId}' and c.kind = 'early_return' and c.status <> 'void';`,
      ),
    ) as string[];
    expect(credited).toEqual([dear.id]);
    expect(billed(rental, end20, oldEnd)).toBe(0);
  });

  for (const [daysAgo, right] of [
    [10, 17_800],
    [9, 18_000],
  ] as const)
    it(`1i 75 days paid, shortened to 40 (month 3 dead, its take-back on the difference), swapped on day ${daysAgo + 1}: ฿${right}, month 3 ฿0, no money voided`, async () => {
      const start = pickedUp(daysAgo);
      const end40 = new Date(start.getTime() + 40 * DAY);
      const { o, dear, rental, oldEnd } = await changedBeforePickup(start, { start, end: end40 }, { days: 75 });
      const m3 = monthsOf(rental)[2];
      const before = charges(o.orderId);
      const { answer } = await swap(o.orderId, rental, dear.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(total(rental)).toBe(thb(right));
      expect(billed(rental, m3, oldEnd)).toBe(0);
      noMoneyVoided(before, o.orderId);
    });

  it("dead lines that do not come to ฿0: the app refuses charges_changed in the preview (a named reason, never a throw); the database refuses charges_changed, nothing written", async () => {
    const start = pickedUp(10);
    const end20 = new Date(start.getTime() + 20 * DAY);
    const { o, dear, rental } = await changedBeforePickup(start, { start, end: end20 });
    // The request while the dead month 2 comes to ฿0.
    const fine = await swapRequest(o.orderId, rental, dear.units[0]);
    if (!fine.ok) throw new Error(JSON.stringify(fine));
    // Month 2's take-back written twice, by hand: month 2 is still dead (its
    // period line is taken back), and its lines no longer come to ฿0. (A
    // take-back that is a baht short would leave the period line billed: a
    // live month, re-issued and taken back in full.)
    const credit = sqlValue(
      `select l.id from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${o.orderId}' and c.kind = 'difference' and l.kind = 'credit' and l.period_start >= '${end20.toISOString()}' limit 1;`,
    );
    const tamper = sql(
      `alter table platform.order_lines disable trigger user; insert into platform.order_lines select (jsonb_populate_record(null::platform.order_lines, to_jsonb(l) || jsonb_build_object('id', gen_random_uuid(), 'position', l.position + 100))).* from platform.order_lines l where l.id = '${credit}'; alter table platform.order_lines enable trigger user;`,
    );
    expect(tamper.failed).toBe("");
    expect(await swapRequest(o.orderId, rental, dear.units[0])).toEqual({ ok: false, reason: "charges_changed" });
    const before = written(o.orderId);
    const answer = await call("swap_rental_unit", { p_order_id: o.orderId, p_rental_id: rental, p_request: fine.request });
    expect(answer).toEqual({ ok: false, reason: "charges_changed" });
    expect(written(o.orderId)).toBe(before);
  });
});

// ================================================================== item 2

/**
 * 45 days at ฿300 with a 10% special price (฿12,150 for the booking, by the
 * owner), paid, the list price moved to `list` and re-priced by staff (the
 * 10% kept), `paidAgain`: what the re-price owes paid; then picked up.
 */
async function specialRepriced(daysAgo: number, list: number, paidAgain = false) {
  const old = await bikeAt(300);
  const dear = await bikeAt(500);
  const start = pickedUp(daysAgo);
  const o = await book([{ product: old.id, start, end: new Date(start.getTime() + 45 * DAY) }], {
    priceChanges: [{ line: 0, amount: thb(12_150) }],
  });
  await payAll(o.orderId);
  await price(old.id, perDay(list));
  await reprice(o.orderId);
  if (paidAgain) await payAll(o.orderId);
  await pickUp(o.orderId);
  return { o, dear, rental: o.rentalIds[0] };
}

/** The rental's later period lines on charges this order did not have before (the swap's), with their carried change. */
const carriedLines = (rentalId: string, from: Date) =>
  JSON.parse(
    sqlValue(
      `select coalesce(json_agg(json_build_object('num', l.price_change_num, 'den', l.price_change_den, 'carried', l.price_change_carried) order by l.period_start), '[]') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.rental_id = '${rentalId}' and l.kind in ('period', 'extra') and c.status <> 'void' and c.kind in ('period', 'difference') and l.period_start >= '${from.toISOString()}' and l.product_id <> (select product_id from platform.rentals where id = '${rentalId}') and l.amount > 0;`,
    ),
  ) as { num: number | null; den: number | null; carried: boolean }[];

describe("item 2: a special price, re-priced beside paid months, then swapped", () => {
  for (const [daysAgo, right] of [
    [10, 18_072],
    [9, 18_270],
  ] as const)
    it(`2a 10% off, list down to ฿280 (฿252, a difference with no money), swapped on day ${daysAgo + 1} to ฿500 (฿450 kept 10% off): ฿${right}; the 10% carried onto month 2`, async () => {
      const { o, dear, rental } = await specialRepriced(daysAgo, 280);
      const [, m2, end] = monthsOf(rental);
      const before = charges(o.orderId);
      const { answer } = await swap(o.orderId, rental, dear.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(billed(rental, m2)).toBe(thb(450) * daysBetween(m2, end));
      expect(total(rental)).toBe(thb(right));
      // The dry run and the write took the same rule: the 10% kept on month 2.
      const carried = carriedLines(rental, new Date(m2));
      expect(carried.length).toBeGreaterThan(0);
      for (const l of carried) expect(l.carried).toBe(true);
      noMoneyVoided(before, o.orderId);
    });

  for (const [daysAgo, right] of [
    [10, 18_468],
    [9, 18_630],
  ] as const)
    it(`2b the same with the list up to ฿320 (฿288), paid again (money on the difference), swapped on day ${daysAgo + 1}: ฿${right}`, async () => {
      const { o, dear, rental } = await specialRepriced(daysAgo, 320, true);
      const { answer } = await swap(o.orderId, rental, dear.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(total(rental)).toBe(thb(right));
    });

  for (const daysAgo of [10, 9])
    it(`2c a helmet with its own 10% special price (฿45 a day), paid, the bike swapped on day ${daysAgo + 1}: the helmet's month 2 at ฿45 a day, its 10% carried`, async () => {
      const old = await bikeAt(300);
      const dear = await bikeAt(500);
      const helmet = await helmetAt(50);
      const start = pickedUp(daysAgo);
      const end = new Date(start.getTime() + 45 * DAY);
      const o = await book(
        [
          { product: old.id, start, end },
          { product: helmet, start, end, parent: 0 },
        ],
        { priceChanges: [{ line: 1, amount: thb(45) * 45 }] },
      );
      await payAll(o.orderId);
      await pickUp(o.orderId);
      const ctx = await ctxOf(o.orderId);
      const bike = ctx.rentals.find((r) => r.product_id === old.id)!.id;
      const hr = ctx.rentals.find((r) => r.product_id === helmet)!.id;
      const [, m2] = monthsOf(bike);
      const { answer } = await swap(o.orderId, bike, dear.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(billed(hr, m2)).toBe(thb(45) * daysBetween(m2, end));
      expect(billed(bike, m2)).toBe(thb(500) * daysBetween(m2, end));
    });

  it("the function body: the rules are set once, for the rental and its extras, before any charge is checked (no edit_charges())", () => {
    const body = sqlValue(
      `select prosrc from pg_proc where oid = 'platform.swap_rental_unit(uuid,uuid,uuid,jsonb)'::regprocedure;`,
    );
    expect(body).not.toContain("edit_charges(");
    expect(body.split("set_price_change_rules(")).toHaveLength(2);
    expect(body.indexOf("set_price_change_rules(")).toBeLessThan(body.indexOf("store_charges("));
    expect(body).toMatch(/set_price_change_rules\(\s*p_tenant_id, p_order_id, v_own, null/);
    expect(body).toMatch(/price_change_rules_moved\(\s*p_tenant_id, p_order_id, v_own, null/);
  });
});

// ================================================================== item 3

describe("item 3: later months where one prices the same (issue 265 lets it through)", () => {
  it("3a 75 days at ฿200 a day; the new bike tiered (฿6,000 a month): month 2 differs, month 3 prices the same (฿200 a day): later_periods_needed, nothing written", async () => {
    const old = await bikeAt(200);
    const tiered = await bikeAt(TIERED);
    const start = pickedUp(10);
    const o = await book([{ product: old.id, start, end: new Date(start.getTime() + 75 * DAY) }]);
    await payAll(o.orderId);
    await pickUp(o.orderId);
    const before = written(o.orderId);
    const built = await swapRequest(o.orderId, o.rentalIds[0], tiered.units[0]);
    if (!built.ok) throw new Error(JSON.stringify(built));
    // The mixed case: one later month differs and is sent, the other is not.
    expect(monthsOf(o.rentalIds[0])).toHaveLength(4);
    expect((built.request as { charges: unknown[] }).charges).toHaveLength(1);
    const answer = await call("swap_rental_unit", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: built.request,
    });
    expect(answer).toEqual({ ok: false, reason: "later_periods_needed" });
    expect(written(o.orderId)).toBe(before);
  });
});

// ================================================================== item 4

/** A 45-day bike with a ฿50 helmet, paid, picked up `daysAgo` days ago. */
async function bikeWithHelmet(daysAgo: number) {
  const old = await bikeAt(300);
  const dear = await bikeAt(500);
  const helmet = await helmetAt(50);
  const start = pickedUp(daysAgo);
  const end = new Date(start.getTime() + 45 * DAY);
  const o = await book([
    { product: old.id, start, end },
    { product: helmet, start, end, parent: 0 },
  ]);
  await payAll(o.orderId);
  await pickUp(o.orderId);
  const ctx = await ctxOf(o.orderId);
  return {
    o,
    dear,
    start,
    end,
    bike: ctx.rentals.find((r) => r.product_id === old.id)!.id,
    hr: ctx.rentals.find((r) => r.product_id === helmet)!.id,
  };
}

/** return_early on the helmet's own rental, as a direct call sends it (the page does not offer it). */
async function helmetReturnedEarly(orderId: string, helmetRental: string) {
  const early = await earlyReturnFor(await ctxOf(orderId), helmetRental, nowSent(), "credit");
  if (!early.ok) throw new Error(JSON.stringify(early));
  const answer = await call("return_early", { p_order_id: orderId, p_rental_id: helmetRental, p_request: early.request });
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
}

describe("item 4: the rental's extras", () => {
  for (const daysAgo of [10, 9])
    it(`4a the helmet returned early by a direct call, then the bike swapped on day ${daysAgo + 1}: the helmet's month 2 ฿0 (was −฿750), the bike's at ฿500 a day, no money voided`, async () => {
      const { o, dear, end, bike, hr } = await bikeWithHelmet(daysAgo);
      await helmetReturnedEarly(o.orderId, hr);
      const [, m2] = monthsOf(bike);
      expect(billed(hr, m2)).toBe(0);
      const before = charges(o.orderId);
      const { answer } = await swap(o.orderId, bike, dear.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(billed(hr, m2)).toBe(0);
      expect(billed(bike, m2)).toBe(thb(500) * daysBetween(m2, end));
      noMoneyVoided(before, o.orderId);
    });

  for (const daysAgo of [10, 9])
    // Traced for the plan as a possible double bill; Add products names no
    // parent (NewLine), so an added helmet is a rental of its own, never the
    // bike's extra, and the swap leaves it alone. A pin.
    it(`4b a helmet added after booking (a rental of its own), paid, then the bike swapped on day ${daysAgo + 1}: the helmet billed once, ฿2,250 (a pin)`, async () => {
      const old = await bikeAt(300);
      const dear = await bikeAt(500);
      const helmet = await helmetAt(50);
      const start = pickedUp(daysAgo);
      const end = new Date(start.getTime() + 45 * DAY);
      const o = await book([{ product: old.id, start, end }]);
      const added = await additionFor(await ctxOf(o.orderId), shop.locationId, [
        { productId: helmet, quantity: 1, start, end },
      ]);
      if (!added.ok) throw new Error(JSON.stringify(added));
      expect(
        await call("add_to_order", { p_order_id: o.orderId, p_request: { lines: added.lines, charges: [added.charge] } }),
      ).toMatchObject({ ok: true });
      await payAll(o.orderId);
      await pickUp(o.orderId);
      const ctx = await ctxOf(o.orderId);
      const bike = ctx.rentals.find((r) => r.product_id === old.id)!.id;
      const hr = ctx.rentals.find((r) => r.product_id === helmet)!;
      expect(hr.parent_rental_id, "an added helmet is no vehicle's extra").toBeNull();
      const [, m2] = monthsOf(bike);
      expect(total(hr.id)).toBe(thb(50) * 45);
      const { answer } = await swap(o.orderId, bike, dear.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(total(hr.id)).toBe(thb(50) * 45);
      expect(billed(bike, m2)).toBe(thb(500) * daysBetween(m2, end));
    });

  it("4d the helmet's early-return credit refunded (money on a charge that holds only the helmet's lines), then the bike swapped: that charge is in the set, kept, and the helmet's month 2 stays ฿0", async () => {
    const { o, dear, end, bike, hr } = await bikeWithHelmet(10);
    await helmetReturnedEarly(o.orderId, hr);
    const early = JSON.parse(
      sqlValue(
        `select json_build_object('id', id, 'total', total) from platform.order_charges where order_id = '${o.orderId}' and kind = 'early_return' and status <> 'void';`,
      ),
    ) as { id: string; total: number };
    expect(early.total).toBeLessThan(0);
    const payment = sqlValue(
      `select id from platform.payments where order_id = '${o.orderId}' and kind = 'payment' order by created_at limit 1;`,
    );
    const refund = await serviceClient().rpc("record_refund", {
      p_tenant_id: shop.id,
      p_refund: {
        order_id: o.orderId,
        amount: -early.total,
        method: "transfer",
        source: "system",
        payment_id: payment,
        charge_id: early.id,
        received_at: new Date().toISOString(),
      },
    } as never);
    expect(refund.error).toBeNull();
    expect(refund.data as unknown).toMatchObject({ ok: true });
    const [, m2] = monthsOf(bike);
    const before = charges(o.orderId);
    expect(before.find((c) => c.id === early.id)?.allocated).not.toBe(0);
    const { answer } = await swap(o.orderId, bike, dear.units[0]);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect((answer as { later_charge_ids?: string[] }).later_charge_ids).toContain(early.id);
    expect(billed(hr, m2)).toBe(0);
    expect(billed(bike, m2)).toBe(thb(500) * daysBetween(m2, end));
    noMoneyVoided(before, o.orderId);
  });

  it("4c the end check covers the extras: 4a's request without the take-back of the helmet's early-return credit (what PR 242's app sent) is refused charges_changed, nothing written", async () => {
    const { o, dear, bike, hr } = await bikeWithHelmet(10);
    await helmetReturnedEarly(o.orderId, hr);
    const early = sqlValue(
      `select id from platform.order_charges where order_id = '${o.orderId}' and kind = 'early_return' and status <> 'void';`,
    );
    const built = await swapRequest(o.orderId, bike, dear.units[0]);
    if (!built.ok) throw new Error(JSON.stringify(built));
    const request = withoutTakeBackOf(built.request, early);
    const before = written(o.orderId);
    const answer = await call("swap_rental_unit", { p_order_id: o.orderId, p_rental_id: bike, p_request: request });
    expect(answer).toEqual({ ok: false, reason: "charges_changed" });
    expect(written(o.orderId)).toBe(before);
  });
});

/**
 * The request with the lines that take back `chargeId`'s lines left out of
 * its later charges, their totals moved to match (no VAT on this shop).
 */
function withoutTakeBackOf(request: Record<string, unknown>, chargeId: string): Record<string, unknown> {
  type Sent = { total: string; snapshot: { totals: { total: string }; non_taxable: string }; lines: { note?: string; amount: string }[] };
  const sent = structuredClone(request.charges) as Sent[];
  let dropped = 0;
  for (const c of sent) {
    const gone = c.lines.filter((l) => l.note === `Taken back from charge ${chargeId}`);
    dropped += gone.length;
    const less = gone.reduce((s, l) => s + Number(l.amount), 0);
    c.lines = c.lines.filter((l) => !gone.includes(l));
    c.total = String(Number(c.total) - less);
    c.snapshot.totals.total = c.total;
    c.snapshot.non_taxable = String(Number(c.snapshot.non_taxable) - less);
  }
  expect(dropped, "the request takes back the early return's credit").toBeGreaterThan(0);
  return { ...request, charges: sent };
}

// ================================================================== item 5

describe("item 5: the picker as the database judges", () => {
  it("5a bike X on this order from exactly this rental's end (touching, no buffer): not offered; the database answers unit_twice", async () => {
    const own = await bikeAt(300, 2);
    const start = pickedUp(2);
    const end = new Date(start.getTime() + 5 * DAY);
    const o = await book([
      { product: own.id, start, end },
      { product: own.id, start: end, end: new Date(end.getTime() + 2 * DAY) },
    ]);
    const [first, second] = o.rentalIds;
    await pickUp(o.orderId, [first]);
    const x = sqlValue(
      `select b.unit_id from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id where r.rental_id = '${second}' and r.state = 'reserved';`,
    );
    const at = nowSent();
    const ctx = await ctxOf(o.orderId);
    expect((await swapUnitsFor(ctx, first, at)).map((u) => u.unitId)).not.toContain(x);
    const built = await swapFor(ctx, first, at, choiceOf(x));
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(
      await call("swap_rental_unit", { p_order_id: o.orderId, p_rental_id: first, p_request: built.request }),
    ).toEqual({ ok: false, reason: "unit_twice" });
  });

  it("5b bike X whose only block is another order's hold that has run out: offered, and the swap goes through", async () => {
    const own = await bikeAt(300);
    const other = await bikeAt(300);
    const start = pickedUp(2);
    const end = new Date(start.getTime() + 5 * DAY);
    const o = await book([{ product: own.id, start, end }]);
    await pickUp(o.orderId);
    const hold = await book([{ product: other.id, start: minutes(60), end: new Date(end.getTime() - DAY) }], { hold: true });
    expect(
      sql(`
        update platform.orders set hold_expires_at = clock_timestamp() - interval '1 second' where id = '${hold.orderId}';
        update platform.reservations set hold_expires_at = (select o.hold_expires_at from platform.orders o where o.id = '${hold.orderId}') where booking_id = '${hold.orderId}';
      `).failed,
    ).toBe("");
    const at = nowSent();
    const ctx = await ctxOf(o.orderId);
    expect((await swapUnitsFor(ctx, o.rentalIds[0], at)).map((u) => u.unitId)).toContain(other.units[0]);
    const built = await swapFor(ctx, o.rentalIds[0], at, choiceOf(other.units[0]));
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(
      await call("swap_rental_unit", { p_order_id: o.orderId, p_rental_id: o.rentalIds[0], p_request: built.request }),
    ).toMatchObject({ ok: true });
  });
});

// ================================================================== issue 253 (f)

const dbNow = () =>
  new Date(Number(sqlValue("select floor(extract(epoch from clock_timestamp()) * 1000)::bigint;")));
const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("issue 253 (f): the swap's clock checks read clock_timestamp() with every lock held", () => {
  it("P 29:57 old when sent, the order's row held for 4 more seconds: stale_price once the locks are in hand, nothing written", async () => {
    const old = await bikeAt(300);
    const dear = await bikeAt(500);
    const start = pickedUp(2);
    const o = await book([{ product: old.id, start, end: new Date(start.getTime() + 5 * DAY) }]);
    await pickUp(o.orderId);
    // T read after the set-up (as PR 249's tests read it): P lies 29:45 behind it.
    const P = new Date(dbNow().getTime() - 29 * MIN - 45 * SEC);
    const built = await swapFor({ ...(await ctxOf(o.orderId)), now: P }, o.rentalIds[0], P, choiceOf(dear.units[0]));
    if (!built.ok) throw new Error(JSON.stringify(built));
    const request = { ...built.request, priced_at: P.toISOString() };
    const gate = await closedGate();
    const marker = `swap-253f-${randomUUID().slice(0, 8)}`;
    const holder = sqlBackground(`
      begin;
      select 1 from platform.orders where id = '${o.orderId}' for no key update;
      ${gate.wait(marker)}
      commit;`);
    await holding(marker, holder);
    // Sent at 29:57: under the window before any lock.
    while (dbNow().getTime() - P.getTime() < 29 * MIN + 57 * SEC) await pause(50);
    const before = written(o.orderId);
    const sent = call("swap_rental_unit", { p_order_id: o.orderId, p_rental_id: o.rentalIds[0], p_request: request });
    await seenWaitingForLock("swap_rental_unit");
    // Let it in once P is past 30:01 by the database's clock (still inside the 6-second lock timeout).
    while (dbNow().getTime() - P.getTime() < 30 * MIN + 1_500) await pause(50);
    await gate.open();
    await holder;
    expect(await sent).toEqual({ ok: false, reason: "stale_price" });
    expect(written(o.orderId)).toBe(before);
  });

  it("the function body: the 30-minute check and the overdue check by the clock come after the reservations' rows are locked", () => {
    const body = sqlValue(
      `select prosrc from pg_proc where oid = 'platform.swap_rental_unit(uuid,uuid,uuid,jsonb)'::regprocedure;`,
    );
    const lockedAll = body.indexOf("order by r.id\n    for update;");
    expect(lockedAll).toBeGreaterThan(0);
    const after = body.slice(lockedAll);
    expect(after).toMatch(/v_now := clock_timestamp\(\);[\s\S]*v_now - v_priced > interval '30 minutes'[\s\S]*v_rental\.ends_at <= v_now/);
  });
});

// ================================================================== the moved dry run

/**
 * Every row a swap writes, table by table, for the order, its two bikes and
 * the shop's audit: one md5 per table, worked out in SQL over that table's
 * rows (every column, ordered by id), with their count, so each table is
 * compared in full and the answer stays small. The audit is the shop's
 * events with an id after `since` (by default the last one now): `mark` is
 * that last id, read in the same statement, so the rows after a call are
 * read as rowsOf(order, units, before.mark).
 */
function rowsOf(orderId: string, unitIds: string[], since?: string): { mark: string; tables: Record<string, string> } {
  const units = unitIds.map((u) => `'${u}'`).join(", ");
  const table = (from: string, where: string) =>
    `(select md5(coalesce(string_agg(to_jsonb(x)::text, E'\\n' order by x.id), '')) || ' ' || count(*) from ${from} x where ${where})`;
  const audit = `(select coalesce(max(a.id), 0) from platform.audit_events a where a.tenant_id = '${shop.id}')`;
  const out = JSON.parse(
    sqlValue(
      `with m as (select ${audit} as mark)
      select jsonb_build_object(
        'mark', (select mark from m)::text,
        'tables', jsonb_build_object(
          'order', ${table("platform.orders", `x.id = '${orderId}'`)},
          'rentals', ${table("platform.rentals", `x.order_id = '${orderId}'`)},
          'charges', ${table("platform.order_charges", `x.order_id = '${orderId}'`)},
          'lines', ${table("platform.order_lines", `x.order_id = '${orderId}'`)},
          'allocations', ${table("platform.payment_allocations", `x.order_id = '${orderId}'`)},
          'reservations', ${table("platform.reservations", `x.booking_id = '${orderId}'`)},
          'units', ${table("platform.units", `x.id in (${units})`)},
          'blocks', ${table("platform.unit_blocks", `x.unit_id in (${units}) or x.reservation_id in (select r.id from platform.reservations r where r.booking_id = '${orderId}')`)},
          'audit', ${table("platform.audit_events", `x.tenant_id = '${shop.id}' and x.id > ${since === undefined ? "(select mark from m)" : Number(since)}`)}
        )
      )::text;`,
    ),
  ) as { mark: string; tables: Record<string, string> };
  return out;
}

/**
 * A swap as the app sends it and reads it: swap_rental_unit() goes through
 * the price writer, and both of orderCall()'s paths answer a raised error
 * with refusalOfError() and anything else with the data as it came.
 */
async function sendAsTheApp(orderId: string, rentalId: string, request: unknown) {
  const { data, error } = await staff().rpc("swap_rental_unit" as never, {
    p_tenant_id: shop.id,
    p_order_id: orderId,
    p_rental_id: rentalId,
    p_request: request,
  } as never);
  return { error, answer: error ? refusalOfError(error) : data };
}

describe("the later months' dry run, with every lock held: each refusal it can give writes nothing", () => {
  /**
   * 45 days at ฿300, picked up 10 days ago, by staff: a booked order with no
   * hold (so settle_order_hold(), straight after the order's row, has
   * nothing to settle). Swapping to ฿500 re-issues month 2.
   */
  async function laterSwap() {
    const old = await bikeAt(300);
    const dear = await bikeAt(500);
    const start = pickedUp(10);
    const o = await book([{ product: old.id, start, end: new Date(start.getTime() + 45 * DAY) }]);
    await pickUp(o.orderId);
    expect(
      sqlValue(
        `select o.status || ' ' || (select count(*) from platform.reservations r where r.booking_id = o.id and r.state = 'held') from platform.orders o where o.id = '${o.orderId}';`,
      ),
    ).toBe("booked 0");
    const built = await swapRequest(o.orderId, o.rentalIds[0], dear.units[0]);
    if (!built.ok) throw new Error(JSON.stringify(built));
    const request = structuredClone(built.request) as { charges: Record<string, unknown>[] } & Record<string, unknown>;
    const later = request.charges.find((c) => c.kind === "period");
    if (!later) throw new Error(`no later period charge: ${JSON.stringify(request.charges)}`);
    return { o, rental: o.rentalIds[0], units: [old.units[0], dear.units[0]], request, later };
  }

  it("invalid_charge (a later charge whose total is not its lines'): raised as 22023, the app reads invalid_charge, every row as before", async () => {
    const { o, rental, units, request, later } = await laterSwap();
    later.total = Number(later.total) + 1;
    const before = rowsOf(o.orderId, units);
    const { error, answer } = await sendAsTheApp(o.orderId, rental, request);
    expect({ code: error?.code, message: error?.message }).toEqual({ code: "22023", message: "invalid_charge" });
    expect(answer).toEqual({ ok: false, reason: "invalid_charge" });
    expect(rowsOf(o.orderId, units, before.mark).tables).toEqual(before.tables);
  });

  it("invalid_charge for \"charges\" that is not an array, before anything reads into it: raised as 22023 (never Postgres's own message), every row as before", async () => {
    const { o, rental, units, request, later } = await laterSwap();
    const sent = { ...request, charges: later };
    const before = rowsOf(o.orderId, units);
    const { error, answer } = await sendAsTheApp(o.orderId, rental, sent);
    expect({ code: error?.code, message: error?.message }).toEqual({ code: "22023", message: "invalid_charge" });
    expect(answer).toEqual({ ok: false, reason: "invalid_charge" });
    expect(rowsOf(o.orderId, units, before.mark).tables).toEqual(before.tables);
  });

  it("invalid_charge for a later line whose period_start is not a time: raised as 22023 (never 22007), every row as before", async () => {
    const { o, rental, units, request, later } = await laterSwap();
    const line = (later.lines as Record<string, unknown>[])[0];
    if (!line) throw new Error("no later line");
    line.period_start = "the first of next month";
    const before = rowsOf(o.orderId, units);
    const { error, answer } = await sendAsTheApp(o.orderId, rental, request);
    expect({ code: error?.code, message: error?.message }).toEqual({ code: "22023", message: "invalid_charge" });
    expect(answer).toEqual({ ok: false, reason: "invalid_charge" });
    expect(rowsOf(o.orderId, units, before.mark).tables).toEqual(before.tables);
  });

  it("charge_rules_changed (a later charge priced with other charge rules): answered by the handler, as the app reads a raised P0001, every row as before", async () => {
    const { o, rental, units, request, later } = await laterSwap();
    const snapshot = later.snapshot as { charge_rules?: { grace_minutes?: number } & Record<string, unknown> };
    expect(snapshot.charge_rules, "the later charge carries the order's charge rules").toBeDefined();
    snapshot.charge_rules = { ...snapshot.charge_rules, grace_minutes: Number(snapshot.charge_rules?.grace_minutes ?? 0) + 15 };
    const before = rowsOf(o.orderId, units);
    const { error, answer } = await sendAsTheApp(o.orderId, rental, request);
    expect(error).toBeNull();
    expect(answer).toEqual({ ok: false, reason: "charge_rules_changed" });
    expect(answer).toEqual(refusalOfError({ code: "P0001", message: "charge_rules_changed" }));
    expect(rowsOf(o.orderId, units, before.mark).tables).toEqual(before.tables);
  });

  it("price_change_not_allowed (a new price change on month 2, staff without staff_can_change_price): answered by the handler, as the app reads a raised P0001, every row as before", async () => {
    const { o, rental, units, request, later } = await laterSwap();
    const line = (later.lines as Record<string, unknown>[]).find((l) => l.kind === "period");
    if (!line) throw new Error("no period line");
    Object.assign(line, { price_changed: true, price_change_num: 1, price_change_den: 10 });
    const switched = (on: boolean) =>
      expect(sql(`update platform.tenants set staff_can_change_price = ${on} where id = '${shop.id}';`).failed).toBe("");
    switched(false);
    try {
      const before = rowsOf(o.orderId, units);
      const { error, answer } = await sendAsTheApp(o.orderId, rental, request);
      expect(error).toBeNull();
      expect(answer).toEqual({ ok: false, reason: "price_change_not_allowed" });
      expect(answer).toEqual(refusalOfError({ code: "P0001", message: "price_change_not_allowed" }));
      expect(rowsOf(o.orderId, units, before.mark).tables).toEqual(before.tables);
    } finally {
      switched(true);
    }
  });

  it("the function body: the later months' store_charges() dry run comes after the reservations' rows are locked, and after the clock", () => {
    const body = sqlValue(
      `select prosrc from pg_proc where oid = 'platform.swap_rental_unit(uuid,uuid,uuid,jsonb)'::regprocedure;`,
    );
    const dryRun = /platform_private\.store_charges\(\s*p_tenant_id, p_order_id, v_currency, p_request -> 'charges',\s*platform_private\.order_rental_ids\(p_tenant_id, p_order_id\), 200, false,/g;
    const at = [...body.matchAll(dryRun)].map((m) => m.index ?? -1);
    expect(at).toHaveLength(1);
    expect(at[0]).toBeGreaterThan(body.indexOf("order by r.id\n    for update;"));
    expect(at[0]).toBeGreaterThan(body.lastIndexOf("'reason', 'rental_overdue'"));
    expect(at[0]).toBeLessThan(body.indexOf("perform platform_private.expire_holds("));
  });
});

// ================================================================== the reverse mix

// Until the next push to staging, main's deploys run this app against
// staging's swap_rental_unit() of 20261231000300. Each case sends the new
// app's request to that body, loaded under a test-only name in a rolled-back
// transaction: it must bill right or be refused with nothing written.

const PRIOR = fileURLToPath(
  new URL("../../../../supabase/migrations/20261231000300_platform_clock_confirm.sql", import.meta.url),
);

function priorFunction(): string {
  const text = readFileSync(PRIOR, "utf8").replace(/\r\n/g, "\n");
  const from = text.indexOf("create or replace function platform.swap_rental_unit(");
  const to = text.indexOf("$function$;", from) + "$function$;".length;
  const fn = text.slice(from, to);
  const body = fn.slice(fn.indexOf("$function$") + "$function$".length, fn.lastIndexOf("$function$"));
  expect(createHash("md5").update(body).digest("hex")).toBe("a8cb1d9e863db665496097aebe8228df");
  // The tests' SQL caller refuses a body that reads as a call of a price
  // writer (packages/db/testing/sql-caller.mts): one comment's word changed.
  const comment = "    -- As return_early() answers it:";
  expect(fn.split(comment)).toHaveLength(2);
  return fn
    .replace(comment, "    -- As Return early answers it:")
    .replace("create or replace function platform.swap_rental_unit(", "create function platform.swap_rental_unit_before_247(");
}

type Window = { rental: string; from: string; to: string };

function againstPrior(orderId: string, rentalId: string, request: unknown, windows: Record<string, Window> = {}) {
  const billedIn = (w: Window) =>
    `(select coalesce(sum(l.amount), 0) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.rental_id = '${w.rental}' and c.status <> 'void' and l.period_start >= '${w.from}' and l.period_start < '${w.to}')`;
  const counted = `(select count(*) from platform.order_charges where order_id = '${orderId}')`;
  const claims = JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" });
  const run = sql(
    [
      "begin;",
      priorFunction(),
      `create temporary table before_247 on commit drop as select ${counted} as n;`,
      `select set_config('request.jwt.claims', '${claims}', true);`,
      `create temporary table answer_247 on commit drop as select platform.swap_rental_unit_before_247('${shop.id}', '${orderId}', '${rentalId}', $req$${JSON.stringify(request)}$req$::jsonb) as a;`,
      `select 'R:' || json_build_object('answer', (select a from answer_247), 'written', ${counted} - (select n from before_247), 'billed', json_build_object(${
        Object.entries(windows).length
          ? Object.entries(windows)
              .map(([k, w]) => `'${k}', ${billedIn(w)}`)
              .join(", ")
          : "'none', 0"
      }))::text;`,
      "rollback;",
    ].join("\n"),
  );
  const last = run.out.split("\n").filter((l) => l.startsWith("R:")).at(-1)?.slice(2);
  return {
    failed: run.failed,
    result: last
      ? (JSON.parse(last) as { answer: { ok: boolean; reason?: string }; written: number; billed: Record<string, number> })
      : null,
  };
}

const iso = (d: Date) => d.toISOString();

describe("the reverse mix: the new app's request against 20261231000300's swap_rental_unit()", () => {
  for (const daysAgo of [10, 9])
    it(`1a shortened to 20 days (day ${daysAgo + 1}): refused, nothing written`, async () => {
      const start = pickedUp(daysAgo);
      const { o, dear, rental } = await changedBeforePickup(start, { start, end: new Date(start.getTime() + 20 * DAY) });
      const built = await swapRequest(o.orderId, rental, dear.units[0]);
      if (!built.ok) throw new Error(JSON.stringify(built));
      const { failed, result } = againstPrior(o.orderId, rental, built.request);
      expect(failed).toBe("");
      expect(result?.answer.ok).toBe(false);
      expect(["charges_changed", "later_periods_needed"]).toContain(result?.answer.reason);
      expect(result?.written).toBe(0);
    });

  it("1d moved earlier: refused, nothing written", async () => {
    const start = pickedUp(10);
    const { o, dear, rental } = await changedBeforePickup(new Date(start.getTime() + 15 * DAY), {
      start,
      end: new Date(start.getTime() + 30 * DAY),
    });
    const built = await swapRequest(o.orderId, rental, dear.units[0]);
    if (!built.ok) throw new Error(JSON.stringify(built));
    const { failed, result } = againstPrior(o.orderId, rental, built.request);
    expect(failed).toBe("");
    expect(result?.answer.ok).toBe(false);
    expect(result?.written).toBe(0);
  });

  it("1i 75 days shortened to 40: refused, nothing written", async () => {
    const start = pickedUp(10);
    const { o, dear, rental } = await changedBeforePickup(start, { start, end: new Date(start.getTime() + 40 * DAY) }, { days: 75 });
    const built = await swapRequest(o.orderId, rental, dear.units[0]);
    if (!built.ok) throw new Error(JSON.stringify(built));
    const { failed, result } = againstPrior(o.orderId, rental, built.request);
    expect(failed).toBe("");
    expect(result?.answer.ok).toBe(false);
    expect(result?.written).toBe(0);
  });

  it("1e shortened to 40 days (a live month left): bills right, month 2 the new bike's", async () => {
    const start = pickedUp(10);
    const end40 = new Date(start.getTime() + 40 * DAY);
    const { o, dear, rental } = await changedBeforePickup(start, { start, end: end40 });
    const built = await swapRequest(o.orderId, rental, dear.units[0]);
    if (!built.ok) throw new Error(JSON.stringify(built));
    const m2 = monthsOf(rental)[1];
    const { failed, result } = againstPrior(o.orderId, rental, built.request, { m2: { rental, from: m2, to: iso(end40) } });
    expect(failed).toBe("");
    if (result?.answer.ok) expect(result.billed.m2).toBe(thb(500) * daysBetween(m2, end40));
    else expect(result?.written).toBe(0);
  });

  it("2a special price, re-priced, swapped: refused (invalid_charge, raised), nothing written", async () => {
    const { o, dear, rental } = await specialRepriced(10, 280);
    const built = await swapRequest(o.orderId, rental, dear.units[0]);
    if (!built.ok) throw new Error(JSON.stringify(built));
    const before = written(o.orderId);
    const { failed, result } = againstPrior(o.orderId, rental, built.request);
    expect(failed).toMatch(/invalid_charge/);
    expect(result).toBeNull();
    expect(written(o.orderId)).toBe(before);
  });

  it("4a the helmet returned early: refused or billed right (the helmet's month 2 ฿0), never written wrong", async () => {
    const { o, dear, end, bike, hr } = await bikeWithHelmet(10);
    await helmetReturnedEarly(o.orderId, hr);
    const built = await swapRequest(o.orderId, bike, dear.units[0]);
    if (!built.ok) throw new Error(JSON.stringify(built));
    const m2 = monthsOf(bike)[1];
    const { failed, result } = againstPrior(o.orderId, bike, built.request, {
      helmet: { rental: hr, from: m2, to: iso(end) },
      bike: { rental: bike, from: m2, to: iso(end) },
    });
    expect(failed).toBe("");
    if (result?.answer.ok) {
      expect(result.billed.helmet).toBe(0);
      expect(result.billed.bike).toBe(thb(500) * daysBetween(m2, end));
    } else expect(result?.written).toBe(0);
  });

  for (const paid of [false, true])
    it(`an ordinary 45-day swap (month 2 ${paid ? "paid" : "unpaid"}): bills right, month 2 the new bike's once`, async () => {
      const old = await bikeAt(300);
      const dear = await bikeAt(500);
      const start = pickedUp(10);
      const end = new Date(start.getTime() + 45 * DAY);
      const o = await book([{ product: old.id, start, end }]);
      if (paid) await payAll(o.orderId);
      await pickUp(o.orderId);
      const rental = o.rentalIds[0];
      const built = await swapRequest(o.orderId, rental, dear.units[0]);
      if (!built.ok) throw new Error(JSON.stringify(built));
      const m2 = monthsOf(rental)[1];
      const { failed, result } = againstPrior(o.orderId, rental, built.request, { m2: { rental, from: m2, to: iso(end) } });
      expect(failed).toBe("");
      expect(result?.answer, JSON.stringify(result)).toMatchObject({ ok: true });
      expect(result?.billed.m2).toBe(thb(500) * daysBetween(m2, end));
    });
});
