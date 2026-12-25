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
 *     read the same price-change rules, the rental's and its extras'. Since
 *     20270101003770 (one-order-page plan, 14.9) the rental's own ends with a
 *     swap to another model: 2a, 2b and 288h have the new bike's list price.
 *  3. Mixed later months (one priced the same): later_periods_needed,
 *     nothing written, until issue 265 let it through (its own block).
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
import { orderViewFrom } from "@/lib/order-view-read";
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
import { between, customer, minutes, name, vehicle, withoutPriceCopy } from "./order-status";
import { orderView } from "./order-reads";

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
  opts: {
    priceChanges?: { line: number; amount: number }[];
    hold?: boolean;
    /** A staff discount on line 0 at booking (issue 288). */
    discountBp?: number;
    /** A coupon's code (issue 288; coupons on for the shop). */
    couponCode?: string;
  } = {},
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
    ...(opts.discountBp
      ? { discounts: [{ id: "staff", source: "staff" as const, lines: ["0"], percentBp: opts.discountBp }] }
      : {}),
    ...(opts.couponCode ? { couponCode: opts.couponCode } : {}),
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

/** The order re-priced as it stands, on today's list. */
async function reprice(orderId: string) {
  withoutPriceCopy(orderId);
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
    [10, 19_772],
    [9, 20_020],
  ] as const)
    it(`2a 10% off, list down to ฿280 (฿252, a difference with no money), swapped on day ${daysAgo + 1} to another model at ฿500: ฿${right}; the 10% ends with the old bike, month 2 at ฿500`, async () => {
      const { o, dear, rental } = await specialRepriced(daysAgo, 280);
      const [, m2, end] = monthsOf(rental);
      const before = charges(o.orderId);
      const { answer } = await swap(o.orderId, rental, dear.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(billed(rental, m2)).toBe(thb(500) * daysBetween(m2, end));
      expect(total(rental)).toBe(thb(right));
      // The dry run and the write took the same rule: none on month 2.
      const later = carriedLines(rental, new Date(m2));
      expect(later.length).toBeGreaterThan(0);
      for (const l of later) expect(l).toEqual({ num: null, den: null, carried: false });
      noMoneyVoided(before, o.orderId);
    });

  for (const [daysAgo, right] of [
    [10, 20_168],
    [9, 20_380],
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

  it("the function body: the rules are set once, for the extras and, within the model, the rental, before any charge is checked (no edit_charges())", () => {
    const body = sqlValue(
      `select prosrc from pg_proc where oid = 'platform.swap_rental_unit(uuid,uuid,uuid,jsonb)'::regprocedure;`,
    );
    expect(body).not.toContain("edit_charges(");
    expect(body.split("set_price_change_rules(")).toHaveLength(2);
    expect(body.indexOf("set_price_change_rules(")).toBeLessThan(body.indexOf("store_charges("));
    expect(body).toMatch(/set_price_change_rules\(\s*p_tenant_id, p_order_id, v_carrying, null/);
    expect(body).toMatch(/price_change_rules_moved\(\s*p_tenant_id, p_order_id, v_carrying, null/);
    expect(body).toContain("v_carrying := case when v_other_model then array_remove(v_own, p_rental_id) else v_own end;");
  });
});

// ================================================================== item 3

describe("item 3: later months where one prices the same (issue 265 lets it through)", () => {
  it("3a 75 days at ฿200 a day; the new bike tiered (฿6,000 a month): month 2 ฿6,000, month 3 prices the same (฿200 a day): through (issue 265), month 3 the tiered bike's", async () => {
    const old = await bikeAt(200);
    const tiered = await bikeAt(TIERED);
    const start = pickedUp(10);
    const o = await book([{ product: old.id, start, end: new Date(start.getTime() + 75 * DAY) }]);
    await payAll(o.orderId);
    await pickUp(o.orderId);
    const before = charges(o.orderId);
    const rental = o.rentalIds[0];
    const months = monthsOf(rental);
    expect(months).toHaveLength(4);
    const [, m2, m3, end] = months;
    // Month 2 prices the same too when it has 30 days (฿6,000 = 30 × ฿200),
    // so the count comes from the booked months, never from today's date:
    // a month that differs sends its difference; one that prices the same,
    // its period charge and its take-back.
    const sameM2 = thb(200) * daysBetween(m2, m3) === thb(6_000);
    const built = await swapRequest(o.orderId, rental, tiered.units[0]);
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect((built.request as { charges: unknown[] }).charges).toHaveLength(sameM2 ? 4 : 3);
    const answer = await call("swap_rental_unit", {
      p_order_id: o.orderId,
      p_rental_id: rental,
      p_request: built.request,
    });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(billed(rental, m2, m3)).toBe(thb(6_000));
    expect(billedPeriodLines(rental, m3)).toEqual([{ product_id: tiered.id, amount: thb(200) * daysBetween(m3, end) }]);
    noMoneyVoided(before, o.orderId);
  });
});

// ================================================================== issue 265

/**
 * Issue 265 (Mark, 16 Dec 2026, option iii): a later month that prices the
 * same on the new bike is sent as the new bike's month (a period charge due
 * at its start) and a difference taking back the old lines, each such pair
 * first, so the ledger's credit (applied after each charge, oldest due
 * first) pays its own month and a money difference of an earlier month
 * stays owed at once, as today.
 *
 * The bikes: the old ฿300 a day; the new one's list price is another
 * (฿375), so the swap is priced (since issue 288 swapKindOf() compares each
 * billed period left after seasons, so a bike of the same list price with a
 * season is priced too: 265k and the issue 288 block), and
 * a season on the new bike's own product brings a month to ฿300 (−20%) or
 * below it (−40%: ฿225), on the Bangkok dates of the booked months
 * (monthsOf()). A month's figure is counted in its days, so nothing here
 * depends on today's date: the months are read from the booking, and each
 * case's pickup is a fixed number of days back (10: the swap falls on day
 * 11; 9: its day-earlier twin), each case with vehicles of its own.
 */

const BANGKOK = 7 * 3_600_000;
/** The Bangkok calendar date of `at`, `days` on. */
const dateIn = (at: string | Date, days = 0) =>
  new Date(new Date(at).getTime() + BANGKOK + days * DAY).toISOString().slice(0, 10);

async function seasonOn(productId: string, bp: number, from: string, to: string) {
  const { error } = await owner().rpc("save_price_rule", {
    p_tenant_id: shop.id,
    p_rule: {
      name: name("Season"),
      starts_on: from,
      ends_on: to,
      repeats_yearly: false,
      adjust_bp: bp,
      product_ids: [productId],
    } as never,
  });
  if (error) throw new Error(error.message);
}

/** Pay everything owed less `unpaid` (oldest due first, as record_payment places it). */
async function payAllBut(orderId: string, unpaid: number) {
  const owed = Number(
    sqlValue(`select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status <> 'void';`),
  );
  // Nothing to pay (a booking comped to ฿0, issue 288): no payment.
  if (owed - unpaid <= 0) return;
  const done = await call("record_payment", {
    p_payment: { order_id: orderId, amount: owed - unpaid, method: "cash", kind: "payment", idempotency_key: randomUUID() },
  });
  expect(done, "payment").toMatchObject({ ok: true });
}

type Money = { id: string; kind: string; status: string; total: number; open: number; due: string };

/** The order's charges written after `seq`, in the order written, with what is open on each and when it is due. */
function writtenAfter(orderId: string, seq: number): Money[] {
  return JSON.parse(
    sqlValue(
      `select coalesce(json_agg(json_build_object('id', m.charge_id, 'kind', m.kind, 'status', m.status, 'total', m.total, 'open', m.open, 'due', m.due) order by c.seq), '[]') from platform_private.order_charge_money('${shop.id}', '${orderId}') m join platform.order_charges c on c.id = m.charge_id where c.seq > ${seq};`,
    ),
  );
}

const lastSeq = (orderId: string) =>
  Number(sqlValue(`select coalesce(max(seq), 0) from platform.order_charges where order_id = '${orderId}';`));

const figures = (rows: Money[]) => rows.map((c) => [c.kind, c.total, c.open]);

/**
 * A season over the booked months `from` to `to` (1: month 2), their
 * Bangkok dates; with `days`, only month `from`'s days `days[0]` to
 * `days[1]` (0: its first day).
 */
type Season = { bp: number; from: number; to: number; days?: [number, number] };

const seasonDates = (months: string[], s: Season): [string, string] =>
  s.days
    ? [dateIn(months[s.from], s.days[0]), dateIn(months[s.from], s.days[1])]
    : [dateIn(months[s.from]), dateIn(months[s.to + 1], -1)];

/**
 * A rental of `days` (75) on the old bike (`old`, ฿300 a day), paid but
 * `unpaid`, picked up `daysAgo` days ago; the new bike at `fresh` (฿375 a
 * day), with each season over the booked months `from` to `to` (1: month
 * 2), their Bangkok dates.
 */
async function mixed(
  daysAgo: number,
  o: {
    seasons: Season[];
    days?: number;
    unpaid?: number | ((months: string[]) => number);
    old?: PriceSettings;
    fresh?: PriceSettings;
    /** Seasons on the old bike, saved before it is booked (issue 288): its booked lines carry them. */
    oldSeasons?: Season[];
    /** How it is booked (issue 288): a staff discount, a staff price change, a coupon. */
    bookWith?: Parameters<typeof book>[1];
  },
) {
  const old = await bikeAt(o.old ?? perDay(300));
  const fresh = await bikeAt(o.fresh ?? perDay(375));
  const start = pickedUp(daysAgo);
  const end = new Date(start.getTime() + (o.days ?? 75) * DAY);
  if (o.oldSeasons?.length) {
    // The booked months, read off a booking of a bike of its own with the
    // same times, so the old bike's seasons are saved before it is booked.
    const probe = await bikeAt(o.old ?? perDay(300));
    const probeMonths = monthsOf((await book([{ product: probe.id, start, end }])).rentalIds[0]);
    for (const s of o.oldSeasons) await seasonOn(old.id, s.bp, ...seasonDates(probeMonths, s));
  }
  const booked = await book([{ product: old.id, start, end }], o.bookWith);
  const rental = booked.rentalIds[0];
  const months = monthsOf(rental);
  for (const s of o.seasons) await seasonOn(fresh.id, s.bp, ...seasonDates(months, s));
  await payAllBut(booked.orderId, typeof o.unpaid === "function" ? o.unpaid(months) : (o.unpaid ?? 0));
  await pickUp(booked.orderId);
  return { orderId: booked.orderId, rental, old, fresh, months };
}

const sorted = (lines: { product_id: string; amount: number }[]) =>
  [...lines].sort((a, b) => a.amount - b.amount || a.product_id.localeCompare(b.product_id));

const viewOf = async (orderId: string) =>
  orderViewFrom((await orderView(staff() as never, shop, orderId)) as never, new Date());

describe("issue 265: a later month that prices the same", () => {
  // The store order (20270101000400, round 2): the same-priced months' pairs
  // ("pairs_first" of them, first in "charges"), then the swap charge, then
  // every other later-month charge, as 20270101000300 stored them.
  for (const daysAgo of [10, 9])
    it(`265a 75 days at ฿300, paid; the new bike ฿375, −20% over month 3 (day ${daysAgo + 1}): month 3 its period and its take-back; month 2's ฿75 a day owed now, on its own difference`, async () => {
      const s = await mixed(daysAgo, { seasons: [{ bp: -2000, from: 2, to: 2 }] });
      const [, m2, m3, end] = s.months;
      const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
      const booked = total(s.rental);
      const before = charges(s.orderId);
      const seq = lastSeq(s.orderId);
      const { answer } = await swap(s.orderId, s.rental, s.fresh.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      const swapped = swapTotal(s.orderId);
      expect(swapped).toBeGreaterThan(0);
      expect(total(s.rental)).toBe(booked + swapped + thb(75) * d2);
      expect(billed(s.rental, m2, m3)).toBe(thb(375) * d2);
      expect(billed(s.rental, m3, end)).toBe(thb(300) * d3);
      expect(sorted(billedPeriodLines(s.rental, m2))).toEqual(
        sorted([
          { product_id: s.fresh.id, amount: thb(375) * d2 },
          { product_id: s.fresh.id, amount: thb(300) * d3 },
        ]),
      );
      noMoneyVoided(before, s.orderId);
      // The money: month 3's pair stored first, its credit paid its own
      // period charge; the swap charge and month 2's difference, stored
      // after it, are owed and due at once (as today).
      const added = writtenAfter(s.orderId, seq);
      expect(figures(added)).toEqual([
        ["period", thb(300) * d3, 0],
        ["difference", -thb(300) * d3, 0],
        ["swap", swapped, swapped],
        ["difference", thb(75) * d2, thb(75) * d2],
      ]);
      expect(Date.parse(added[0].due)).toBe(Date.parse(m3));
      expect(Date.parse(added[2].due)).toBeLessThanOrEqual(Date.now());
      expect(Date.parse(added[3].due)).toBeLessThanOrEqual(Date.now());
      const view = await viewOf(s.orderId);
      expect(view.payments.dueNow).toBe(swapped + thb(75) * d2);
      expect(view.payments.dueLater).toBe(0);
      // Both of month 3's charges are on the page (neither is a ฿0 difference).
      const shown = new Map(view.charges.map((c) => [c.id, c.total]));
      expect(added.slice(0, 2).map((c) => shown.get(c.id))).toEqual([thb(300) * d3, -thb(300) * d3]);
    });

  for (const daysAgo of [10, 9])
    it(`265b 60 days, the new bike ฿375, −20% over month 2 (day ${daysAgo + 1}): month 2 the same, its period and its take-back; only the swap charge owed`, async () => {
      const s = await mixed(daysAgo, { days: 60, seasons: [{ bp: -2000, from: 1, to: 1 }] });
      const [, m2, end] = s.months;
      const d2 = daysBetween(m2, end);
      const booked = total(s.rental);
      const seq = lastSeq(s.orderId);
      const { answer } = await swap(s.orderId, s.rental, s.fresh.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      const swapped = swapTotal(s.orderId);
      expect(total(s.rental)).toBe(booked + swapped);
      expect(billedPeriodLines(s.rental, m2)).toEqual([{ product_id: s.fresh.id, amount: thb(300) * d2 }]);
      expect(figures(writtenAfter(s.orderId, seq))).toEqual([
        ["period", thb(300) * d2, 0],
        ["difference", -thb(300) * d2, 0],
        ["swap", swapped, swapped],
      ]);
      expect((await viewOf(s.orderId)).payments.dueNow).toBe(swapped);
    });

  for (const daysAgo of [10, 9])
    it(`265c 75 days, the new bike ฿375, −20% over months 2 and 3 (day ${daysAgo + 1}): every later month the same, a pair for each in month order, then the swap charge`, async () => {
      const s = await mixed(daysAgo, { seasons: [{ bp: -2000, from: 1, to: 2 }] });
      const [, m2, m3, end] = s.months;
      const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
      const seq = lastSeq(s.orderId);
      const { answer } = await swap(s.orderId, s.rental, s.fresh.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      const swapped = swapTotal(s.orderId);
      expect(figures(writtenAfter(s.orderId, seq))).toEqual([
        ["period", thb(300) * d2, 0],
        ["difference", -thb(300) * d2, 0],
        ["period", thb(300) * d3, 0],
        ["difference", -thb(300) * d3, 0],
        ["swap", swapped, swapped],
      ]);
      expect((await viewOf(s.orderId)).payments.dueNow).toBe(swapped);
      expect(sorted(billedPeriodLines(s.rental, m2))).toEqual(
        sorted([
          { product_id: s.fresh.id, amount: thb(300) * d2 },
          { product_id: s.fresh.id, amount: thb(300) * d3 },
        ]),
      );
    });

  for (const daysAgo of [10, 9])
    it(`265d a cheaper month 2 (−40%: ฿225 a day) beside a same-priced month 3 (−20%) (day ${daysAgo + 1}): the pair, the swap charge, then month 2's credit, paying the swap charge`, async () => {
      const s = await mixed(daysAgo, { seasons: [{ bp: -4000, from: 1, to: 1 }, { bp: -2000, from: 2, to: 2 }] });
      const [, m2, m3, end] = s.months;
      const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
      const booked = total(s.rental);
      const seq = lastSeq(s.orderId);
      const { answer } = await swap(s.orderId, s.rental, s.fresh.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      const swapped = swapTotal(s.orderId);
      expect(total(s.rental)).toBe(booked + swapped - thb(75) * d2);
      const left = swapped - thb(75) * d2;
      expect(figures(writtenAfter(s.orderId, seq))).toEqual([
        ["period", thb(300) * d3, 0],
        ["difference", -thb(300) * d3, 0],
        ["swap", swapped, Math.max(left, 0)],
        ["difference", -thb(75) * d2, Math.min(left, 0)],
      ]);
    });

  for (const daysAgo of [10, 9])
    it(`265e month 3 part paid (฿2,500 left) (day ${daysAgo + 1}): the swap charge and month 2's ฿75 a day owed now, month 3's ฿2,500 owed at its start`, async () => {
      const s = await mixed(daysAgo, { seasons: [{ bp: -2000, from: 2, to: 2 }], unpaid: thb(2_500) });
      const [, m2, m3, end] = s.months;
      const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
      const seq = lastSeq(s.orderId);
      const { answer } = await swap(s.orderId, s.rental, s.fresh.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      const swapped = swapTotal(s.orderId);
      const added = writtenAfter(s.orderId, seq);
      expect(figures(added)).toEqual([
        ["period", thb(300) * d3, thb(2_500)],
        ["difference", -thb(300) * d3, 0],
        ["swap", swapped, swapped],
        ["difference", thb(75) * d2, thb(75) * d2],
      ]);
      expect(Date.parse(added[0].due)).toBe(Date.parse(m3));
      const view = await viewOf(s.orderId);
      expect(view.payments.dueNow).toBe(swapped + thb(75) * d2);
      expect(view.payments.dueLater).toBe(thb(2_500));
    });

  for (const daysAgo of [10, 9])
    it(`265f month 3 not paid at all (voided and re-issued, as before; no pair) (day ${daysAgo + 1}): the swap charge first, as in 20270101000300; month 2's difference owed now, month 3 at its start`, async () => {
      // All paid but month 3's own ฿300 a day (oldest due first: month 3 is last).
      const s = await mixed(daysAgo, {
        seasons: [{ bp: -2000, from: 2, to: 2 }],
        unpaid: (m) => thb(300) * daysBetween(m[2], m[3]),
      });
      const [, m2, m3, end] = s.months;
      const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
      const seq = lastSeq(s.orderId);
      const { answer } = await swap(s.orderId, s.rental, s.fresh.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      const swapped = swapTotal(s.orderId);
      const added = writtenAfter(s.orderId, seq);
      expect(figures(added)).toEqual([
        ["swap", swapped, swapped],
        ["difference", thb(75) * d2, thb(75) * d2],
        ["period", thb(300) * d3, thb(300) * d3],
      ]);
      expect(Date.parse(added[2].due)).toBe(Date.parse(m3));
    });

  for (const daysAgo of [10, 9])
    it(`265g by the month (฿9,000 a month; the new bike ฿11,250, −20% over month 3) (day ${daysAgo + 1}): month 3 the same, its period and its take-back, then the swap charge`, async () => {
      const s = await mixed(daysAgo, {
        seasons: [{ bp: -2000, from: 2, to: 2 }],
        old: perMonth(9_000),
        fresh: perMonth(11_250),
      });
      const [, m2, m3, end] = s.months;
      const oldM2 = billed(s.rental, m2, m3);
      const oldM3 = billed(s.rental, m3, end);
      const booked = total(s.rental);
      const seq = lastSeq(s.orderId);
      const { answer } = await swap(s.orderId, s.rental, s.fresh.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      const added = writtenAfter(s.orderId, seq);
      const newM2 = billed(s.rental, m2, m3);
      const swapped = swapTotal(s.orderId);
      expect(newM2).toBeGreaterThan(oldM2);
      expect(billed(s.rental, m3, end)).toBe(oldM3);
      expect(billedPeriodLines(s.rental, m3)).toEqual([{ product_id: s.fresh.id, amount: oldM3 }]);
      expect(total(s.rental)).toBe(booked + swapped + newM2 - oldM2);
      expect(figures(added)).toEqual([
        ["period", oldM3, 0],
        ["difference", -oldM3, 0],
        ["swap", swapped, swapped],
        ["difference", newM2 - oldM2, newM2 - oldM2],
      ]);
    });

  it("265h Extend after the swap prices the new bike (฿375 the day after, out of season), from month 3's new line", async () => {
    const s = await mixed(10, { seasons: [{ bp: -2000, from: 2, to: 2 }] });
    const end = s.months[3];
    const { answer } = await swap(s.orderId, s.rental, s.fresh.units[0]);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    const extend = await extensionFor(await ctxOf(s.orderId), s.rental, new Date(Date.parse(end) + DAY));
    if (!extend.ok) throw new Error(JSON.stringify(extend));
    expect(extend.preview.total).toBe(thb(375));
    expect(extend.request.charges.flatMap((c) => c.lines).map((l) => (l as { product_id?: string }).product_id)).toEqual([
      s.fresh.id,
    ]);
  });

  it("265i every later month dearer (no pair): the swap charge, then one difference per month in month order, as in 20270101000300", async () => {
    const s = await mixed(10, { seasons: [] });
    const seq = lastSeq(s.orderId);
    const { built, answer } = await swap(s.orderId, s.rental, s.fresh.units[0]);
    // Always sent: 0 on a swap with no pair, never left out.
    expect(built.ok && built.request.pairs_first).toBe(0);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(writtenAfter(s.orderId, seq).map((c) => c.kind)).toEqual(["swap", "difference", "difference"]);
  });

  it("265j a pin (as before): a bike of the same price is a same-price swap, no charge written", async () => {
    const s = await mixed(10, { seasons: [], fresh: perDay(300) });
    const seq = lastSeq(s.orderId);
    const { built, answer } = await swap(s.orderId, s.rental, s.fresh.units[0]);
    expect(built.ok && built.request.same_price).toBe(true);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(writtenAfter(s.orderId, seq)).toEqual([]);
  });

  it("265k (issue 288, Mark, 17 Dec 2026): the issue's example, the new bike ฿300 with +20% over month 2, is priced: month 2 billed the season (+฿60 a day, owed now), month 3 a pair, the swap charge ฿0", async () => {
    const s = await mixed(10, { seasons: [{ bp: 2000, from: 1, to: 1 }], fresh: perDay(300) });
    const [, m2, m3, end] = s.months;
    const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
    const booked = total(s.rental);
    const seq = lastSeq(s.orderId);
    const { built, answer } = await swap(s.orderId, s.rental, s.fresh.units[0]);
    expect(built.ok && built.request.same_price).toBeUndefined();
    expect(built.ok && built.request.pairs_first).toBe(2);
    expect(built.ok && built.preview.laterMonths).toBe(2);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(figures(writtenAfter(s.orderId, seq))).toEqual([
      ["period", thb(300) * d3, 0],
      ["difference", -thb(300) * d3, 0],
      ["swap", 0, 0],
      ["difference", thb(60) * d2, thb(60) * d2],
    ]);
    expect(total(s.rental)).toBe(booked + thb(60) * d2);
    expect(billed(s.rental, m2, m3)).toBe(thb(360) * d2);
    expect((await viewOf(s.orderId)).payments.dueNow).toBe(thb(60) * d2);
  });
});

// ================================================================== issue 288

/**
 * Issue 288 (Mark, 17 Dec 2026): a swap between bikes of the same list price
 * bills the new bike's season over the days left, both ways, per #201 (B).
 * A swap is the same price only when each billed period left (the rest of
 * this one and each later month the swap re-prices) costs the same on both
 * bikes after seasons, at today's prices; otherwise it is priced as any swap
 * (Q1 a). A discounted booking whose swap becomes priced is priced as any
 * swap (Q2 a: the later months at the new bike's list, #198 B); the later
 * months are re-priced whatever the option (Q3).
 *
 * The old bike ฿300 a day, 75 days (mixed()), paid; the new bike's list
 * price ฿300 too, with a season of its own. `daysAgo` 10: the swap on day
 * 11; 9: its day-earlier twin. A month's figure is counted in its days.
 */
describe("issue 288: a swap between bikes of the same list price bills the seasons", () => {
  /** Each billed month's own figure on the rental, as booked: [month 1, month 2, month 3]. */
  const bookedMonths = (s: { rental: string; months: string[] }) => [
    billed(s.rental, s.months[0], s.months[1]),
    billed(s.rental, s.months[1], s.months[2]),
    billed(s.rental, s.months[2], s.months[3]),
  ];
  /** The days of month 1 left after a swap on day `daysAgo` + 1. */
  const leftInMonth1 = (s: { months: string[] }, daysAgo: number) => daysBetween(s.months[0], s.months[1]) - daysAgo - 1;
  const keepDiscount = (on: boolean) => {
    const done = sql(`update platform.pricing_settings set swap_keep_discount = ${on} where tenant_id = '${shop.id}';`);
    if (done.failed) throw new Error(done.failed);
  };

  /** The swap now to the new bike, as the dialog sends it: priced (never same_price), the answer ok. */
  async function priced(s: { orderId: string; rental: string; fresh: { units: string[] } }, pairs: number, option?: SwapChoice["option"]) {
    const seq = lastSeq(s.orderId);
    const { built, answer } = await swap(s.orderId, s.rental, s.fresh.units[0], option);
    expect(built.ok && built.request.same_price).toBeUndefined();
    expect(built.ok && built.request.pairs_first).toBe(pairs);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    return writtenAfter(s.orderId, seq);
  }

  it("288a 265k's day-earlier twin (day 10): the same, month 2 +฿60 a day, month 3 a pair, the swap charge ฿0", async () => {
    const s = await mixed(9, { seasons: [{ bp: 2000, from: 1, to: 1 }], fresh: perDay(300) });
    const [, m2, m3, end] = s.months;
    const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
    const booked = total(s.rental);
    expect(figures(await priced(s, 2))).toEqual([
      ["period", thb(300) * d3, 0],
      ["difference", -thb(300) * d3, 0],
      ["swap", 0, 0],
      ["difference", thb(60) * d2, thb(60) * d2],
    ]);
    expect(total(s.rental)).toBe(booked + thb(60) * d2);
  });

  for (const daysAgo of [10, 9])
    it(`288b a cheaper season, the new bike −20% over month 2 (day ${daysAgo + 1}): month 2 a credit of ฿60 a day, month 3 a pair, the swap charge ฿0`, async () => {
      const s = await mixed(daysAgo, { seasons: [{ bp: -2000, from: 1, to: 1 }], fresh: perDay(300) });
      const [, m2, m3, end] = s.months;
      const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
      const booked = total(s.rental);
      expect(figures(await priced(s, 2))).toEqual([
        ["period", thb(300) * d3, 0],
        ["difference", -thb(300) * d3, 0],
        ["swap", 0, 0],
        ["difference", -thb(60) * d2, -thb(60) * d2],
      ]);
      expect(total(s.rental)).toBe(booked - thb(60) * d2);
      expect(billed(s.rental, m2, m3)).toBe(thb(240) * d2);
    });

  for (const daysAgo of [10, 9])
    it(`288c a pin: both bikes +20% over month 2, the old one's on its booked lines (day ${daysAgo + 1}): still the same price, nothing written`, async () => {
      const season = [{ bp: 2000, from: 1, to: 1 }];
      const s = await mixed(daysAgo, { seasons: season, oldSeasons: season, fresh: perDay(300) });
      const [, m2, m3] = s.months;
      expect(billed(s.rental, m2, m3)).toBe(thb(360) * daysBetween(m2, m3));
      const booked = total(s.rental);
      const seq = lastSeq(s.orderId);
      const { built, answer } = await swap(s.orderId, s.rental, s.fresh.units[0]);
      expect(built.ok && built.request.same_price).toBe(true);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(writtenAfter(s.orderId, seq)).toEqual([]);
      expect(total(s.rental)).toBe(booked);
    });

  for (const daysAgo of [10, 9])
    it(`288d the season in this month, the new bike +20% over month 1 (day ${daysAgo + 1}): the swap charge ฿60 a day left; months 2 and 3 pairs`, async () => {
      const s = await mixed(daysAgo, { seasons: [{ bp: 2000, from: 0, to: 0 }], fresh: perDay(300) });
      const [, m2, m3, end] = s.months;
      const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
      const left = leftInMonth1(s, daysAgo);
      const booked = total(s.rental);
      expect(figures(await priced(s, 4))).toEqual([
        ["period", thb(300) * d2, 0],
        ["difference", -thb(300) * d2, 0],
        ["period", thb(300) * d3, 0],
        ["difference", -thb(300) * d3, 0],
        ["swap", thb(60) * left, thb(60) * left],
      ]);
      expect(total(s.rental)).toBe(booked + thb(60) * left);
    });

  for (const daysAgo of [10, 9])
    it(`288e the old bike's season, +20% over month 2 on its booked lines, the new bike none (day ${daysAgo + 1}): month 2 a credit of ฿60 a day`, async () => {
      const s = await mixed(daysAgo, { seasons: [], oldSeasons: [{ bp: 2000, from: 1, to: 1 }], fresh: perDay(300) });
      const [, m2, m3, end] = s.months;
      const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
      expect(billed(s.rental, m2, m3)).toBe(thb(360) * d2);
      const booked = total(s.rental);
      expect(figures(await priced(s, 2))).toEqual([
        ["period", thb(300) * d3, 0],
        ["difference", -thb(300) * d3, 0],
        ["swap", 0, 0],
        ["difference", -thb(60) * d2, -thb(60) * d2],
      ]);
      expect(total(s.rental)).toBe(booked - thb(60) * d2);
      expect(billed(s.rental, m2, m3)).toBe(thb(300) * d2);
    });

  // Q2 (a): a discounted booking whose swap becomes priced is priced as any
  // swap. 10% off at booking (฿270 a day): this month at the discount kept
  // (or not), the later months at the new bike's list.
  for (const keep of [true, false])
    for (const daysAgo of [10, 9])
      it(`288${keep ? "f" : "g"} 10% off at booking, "keep the customer's discount" ${keep ? "on" : "off"}, the new bike +20% over month 2 (day ${daysAgo + 1}): ${keep ? "the swap charge ฿0" : "the swap charge ฿30 a day left"}; month 2 ฿360 and month 3 ฿300 a day at list`, async () => {
        keepDiscount(keep);
        try {
          const s = await mixed(daysAgo, {
            seasons: [{ bp: 2000, from: 1, to: 1 }],
            fresh: perDay(300),
            bookWith: { discountBp: 1000 },
          });
          const [m1, m2, m3, end] = s.months;
          const [d1, d2, d3] = [daysBetween(m1, m2), daysBetween(m2, m3), daysBetween(m3, end)];
          expect(bookedMonths(s)).toEqual([thb(270) * d1, thb(270) * d2, thb(270) * d3]);
          const left = leftInMonth1(s, daysAgo);
          const now = keep ? 0 : thb(30) * left;
          const booked = total(s.rental);
          expect(figures(await priced(s, 0))).toEqual([
            ["swap", now, now],
            ["difference", thb(90) * d2, thb(90) * d2],
            ["difference", thb(30) * d3, thb(30) * d3],
          ]);
          expect(total(s.rental)).toBe(booked + now + thb(90) * d2 + thb(30) * d3);
          expect(billed(s.rental, m2, m3)).toBe(thb(360) * d2);
          expect(billed(s.rental, m3, end)).toBe(thb(300) * d3);
        } finally {
          keepDiscount(true);
        }
      });

  for (const daysAgo of [10, 9])
    it(`288h a 10% staff price change (not carried to another model), the new bike +20% over month 2 (day ${daysAgo + 1}): the swap charge ฿30 a day left, month 2 ฿360 and month 3 ฿300 a day at list`, async () => {
      const s = await mixed(daysAgo, {
        seasons: [{ bp: 2000, from: 1, to: 1 }],
        fresh: perDay(300),
        bookWith: { priceChanges: [{ line: 0, amount: thb(20_250) }] },
      });
      const [m1, m2, m3, end] = s.months;
      const [d1, d2, d3] = [daysBetween(m1, m2), daysBetween(m2, m3), daysBetween(m3, end)];
      expect(bookedMonths(s)).toEqual([thb(270) * d1, thb(270) * d2, thb(270) * d3]);
      const booked = total(s.rental);
      const now = thb(30) * leftInMonth1(s, daysAgo);
      expect(figures(await priced(s, 0))).toEqual([
        ["swap", now, now],
        ["difference", thb(90) * d2, thb(90) * d2],
        ["difference", thb(30) * d3, thb(30) * d3],
      ]);
      expect(total(s.rental)).toBe(booked + now + thb(90) * d2 + thb(30) * d3);
    });

  for (const daysAgo of [10, 9])
    it(`288i by the month (฿9,000 a month both), the new bike +20% over month 2 (day ${daysAgo + 1}): month 2 +20%, month 3 a pair, the swap charge ฿0`, async () => {
      const s = await mixed(daysAgo, {
        seasons: [{ bp: 2000, from: 1, to: 1 }],
        old: perMonth(9_000),
        fresh: perMonth(9_000),
      });
      const [, m2, m3, end] = s.months;
      const [, oldM2, oldM3] = bookedMonths(s);
      const booked = total(s.rental);
      expect(figures(await priced(s, 2))).toEqual([
        ["period", oldM3, 0],
        ["difference", -oldM3, 0],
        ["swap", 0, 0],
        ["difference", oldM2 / 5, oldM2 / 5],
      ]);
      expect(billed(s.rental, m2, m3)).toBe((oldM2 * 6) / 5);
      expect(billed(s.rental, m3, end)).toBe(oldM3);
      expect(total(s.rental)).toBe(booked + oldM2 / 5);
    });

  for (const daysAgo of [10, 9])
    it(`288j No charge (Q3: the later months re-priced whatever the option) (day ${daysAgo + 1}): the swap charge ฿0, month 2 still +฿60 a day`, async () => {
      const s = await mixed(daysAgo, { seasons: [{ bp: 2000, from: 1, to: 1 }], fresh: perDay(300) });
      const [, m2, m3, end] = s.months;
      const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
      const booked = total(s.rental);
      expect(figures(await priced(s, 2, "no_charge"))).toEqual([
        ["period", thb(300) * d3, 0],
        ["difference", -thb(300) * d3, 0],
        ["swap", 0, 0],
        ["difference", thb(60) * d2, thb(60) * d2],
      ]);
      expect(total(s.rental)).toBe(booked + thb(60) * d2);
    });

  for (const daysAgo of [10, 9])
    it(`288k the ฿0 case: a booking comped by a 100% price change, which ends on a swap to another model (one-order-page plan, 14.9); the new bike +20% over month 2 (day ${daysAgo + 1}): ฿300 a day from now on, month 2 ฿360`, async () => {
      const s = await mixed(daysAgo, {
        seasons: [{ bp: 2000, from: 1, to: 1 }],
        fresh: perDay(300),
        bookWith: { priceChanges: [{ line: 0, amount: 0 }] },
      });
      const [, m2, m3, end] = s.months;
      const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
      expect(total(s.rental)).toBe(0);
      const now = thb(300) * leftInMonth1(s, daysAgo);
      const added = await priced(s, 0);
      expect(added.map((c) => [c.kind, c.total])).toEqual([
        ["swap", now],
        ["period", thb(360) * d2],
        ["period", thb(300) * d3],
      ]);
      expect(total(s.rental)).toBe(now + thb(360) * d2 + thb(300) * d3);
      expect(billedPeriodLines(s.rental, m2).map((l) => l.product_id)).toEqual([s.fresh.id, s.fresh.id]);
      expect((await viewOf(s.orderId)).payments.dueNow).toBe(now);
    });

  for (const daysAgo of [10, 9])
    it(`288m the same total over the rest, the seasons in different months (Q1 a): the old bike +20% on 10 days of month 2, the new bike on 10 days of month 3 (day ${daysAgo + 1}): month 2 −฿600, month 3 +฿600`, async () => {
      const s = await mixed(daysAgo, {
        seasons: [{ bp: 2000, from: 2, to: 2, days: [2, 11] }],
        oldSeasons: [{ bp: 2000, from: 1, to: 1, days: [2, 11] }],
        fresh: perDay(300),
      });
      const [, m2, m3, end] = s.months;
      const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
      expect(billed(s.rental, m2, m3)).toBe(thb(300) * d2 + thb(600));
      const booked = total(s.rental);
      const added = await priced(s, 0);
      expect(added.map((c) => [c.kind, c.total])).toEqual([
        ["swap", 0],
        ["difference", -thb(600)],
        ["difference", thb(600)],
      ]);
      expect(total(s.rental)).toBe(booked);
      expect(billed(s.rental, m2, m3)).toBe(thb(300) * d2);
      expect(billed(s.rental, m3, end)).toBe(thb(300) * d3 + thb(600));
      expect((await viewOf(s.orderId)).payments.dueNow).toBe(0);
    });

  for (const daysAgo of [10, 9])
    it(`288n a later reader: the new bike +20% over month 3 and past the end (day ${daysAgo + 1}): month 3 +฿60 a day; Extend a day ฿360, the new bike's season (was ฿300)`, async () => {
      const s = await mixed(daysAgo, { seasons: [], fresh: perDay(300) });
      const [, m2, m3, end] = s.months;
      const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
      await seasonOn(s.fresh.id, 2000, dateIn(m3), dateIn(end, 5));
      expect(figures(await priced(s, 2))).toEqual([
        ["period", thb(300) * d2, 0],
        ["difference", -thb(300) * d2, 0],
        ["swap", 0, 0],
        ["difference", thb(60) * d3, thb(60) * d3],
      ]);
      const extend = await extensionFor(await ctxOf(s.orderId), s.rental, new Date(Date.parse(end) + DAY));
      if (!extend.ok) throw new Error(JSON.stringify(extend));
      expect(extend.preview.total).toBe(thb(360));
    });

  for (const daysAgo of [10, 9])
    it(`288p a pin: the old bike can't be priced after the pickup (its pricing removed), the new bike ฿300 (day ${daysAgo + 1}): priced, as before, never read as the same price`, async () => {
      const s = await mixed(daysAgo, { seasons: [], fresh: perDay(300) });
      const { data, error } = await owner().rpc("save_product_pricing", {
        p_product_id: s.old.id,
        p_settings: { pricing_method: null } as never,
      });
      if (error) throw new Error(error.message);
      expect(data, JSON.stringify(data)).not.toMatchObject({ ok: false });
      const built = await swapRequest(s.orderId, s.rental, s.fresh.units[0]);
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.preview.samePrice).toBeUndefined();
      expect(built.request.same_price).toBeUndefined();
      expect(built.request).toHaveProperty("charge");
    });

  // Mark's change 2 to the plan: a coupon, priced as any swap (Q2 a).
  describe("with a coupon (10% off the order)", () => {
    let code: string;
    beforeAll(async () => {
      const on = await owner().rpc("save_pricing_settings", {
        p_tenant_id: shop.id,
        p_settings: { deposit_mode: "none", coupons_enabled: true } as never,
      });
      if (on.error) throw new Error(on.error.message);
      code = `C288${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
      const { error } = await owner().rpc("save_coupon", {
        p_tenant_id: shop.id,
        p_coupon: { code, kind: "percent", percent_bp: 1000, channels: ["staff"], all_products: true },
      } as never);
      if (error) throw new Error(error.message);
    });
    afterAll(async () => {
      const { error } = await owner().rpc("save_pricing_settings", {
        p_tenant_id: shop.id,
        p_settings: { deposit_mode: "none", coupons_enabled: false } as never,
      });
      if (error) throw new Error(error.message);
    });

    for (const daysAgo of [10, 9])
      it(`288o booked with the coupon (฿270 a day), the discount kept, the new bike +20% over month 2 (day ${daysAgo + 1}): the swap charge ฿0; month 2 ฿360 and month 3 ฿300 a day at list`, async () => {
        const s = await mixed(daysAgo, {
          seasons: [{ bp: 2000, from: 1, to: 1 }],
          fresh: perDay(300),
          bookWith: { couponCode: code },
        });
        const [m1, m2, m3, end] = s.months;
        const [d1, d2, d3] = [daysBetween(m1, m2), daysBetween(m2, m3), daysBetween(m3, end)];
        expect(bookedMonths(s)).toEqual([thb(270) * d1, thb(270) * d2, thb(270) * d3]);
        const booked = total(s.rental);
        expect(figures(await priced(s, 0))).toEqual([
          ["swap", 0, 0],
          ["difference", thb(90) * d2, thb(90) * d2],
          ["difference", thb(30) * d3, thb(30) * d3],
        ]);
        expect(total(s.rental)).toBe(booked + thb(90) * d2 + thb(30) * d3);
      });
  });
});

// ================================================================== issue 301

/**
 * Issue 301 (Mark, 17 Dec 2026): the follow-ups of issue 288 (PR 300).
 * The same price means every billed period left (the rest of this one and
 * each later month the swap re-prices, days added by Extend included) costs
 * the same on both bikes after seasons, at today's prices (#288 Q1 a), also
 * when the list prices differ (Mark's point-1 ruling). Nothing left to
 * charge (#174, the last charged day) means no billed day left, judged on
 * list prices (Q1 a): two bikes at ฿0 after seasons over every day left are
 * the same price. The Swap dialog shows the later months' figure, signed
 * (Q2), and Confirm checks it (Q3).
 *
 * Long rentals as the issue 288 block's (mixed(): 75 days at ฿300, paid;
 * `daysAgo` 10, the swap on day 11, and 9, its day-earlier twin; 40 and 39
 * for a swap in month 2). Short ones (short(): 3 days at ฿300, paid;
 * `daysAgo` 1, the swap on day 2, and 0, its twin on day 1), their seasons
 * by day of the rental. Each case books bikes of its own.
 */
describe("issue 301: swap follow-ups", () => {
  /** A season over days `from` to `to` of a short rental (1: the pickup's day). */
  type DaySeason = { bp: number; from: number; to: number };
  /** ฿0 after seasons over days `from` to `to`: two seasons of −50% (one season can't go below −99.99%). */
  const free = (from: number, to: number): DaySeason[] => [
    { bp: -5000, from, to },
    { bp: -5000, from, to },
  ];

  /**
   * A rental of 3 days on the old bike (฿300 a day), paid, picked up
   * `daysAgo` days and an hour ago; the new bike at `fresh` a day. Seasons on
   * the old bike are saved before it is booked (its booked lines carry them),
   * on the new one after.
   */
  async function short(daysAgo: number, o: { fresh: number; seasons?: DaySeason[]; oldSeasons?: DaySeason[] }) {
    const old = await bikeAt(300);
    const fresh = await bikeAt(o.fresh);
    const start = pickedUp(daysAgo);
    const end = new Date(start.getTime() + 3 * DAY);
    const on = (day: number) => dateIn(start, day - 1);
    for (const s of o.oldSeasons ?? []) await seasonOn(old.id, s.bp, on(s.from), on(s.to));
    const booked = await book([{ product: old.id, start, end }]);
    for (const s of o.seasons ?? []) await seasonOn(fresh.id, s.bp, on(s.from), on(s.to));
    await payAllBut(booked.orderId, 0);
    await pickUp(booked.orderId);
    return { orderId: booked.orderId, rental: booked.rentalIds[0], fresh, end };
  }

  /** What Extend shows for `days` more days from `end`. */
  async function extendBy(s: { orderId: string; rental: string }, end: Date, days = 1) {
    const built = await extensionFor(await ctxOf(s.orderId), s.rental, new Date(end.getTime() + days * DAY));
    if (!built.ok) throw new Error(JSON.stringify(built));
    return built;
  }

  /** The swap now to the new bike, as the dialog sends it: the same price, nothing written. */
  async function samePrice(s: { orderId: string; rental: string; fresh: { units: string[] } }) {
    const booked = total(s.rental);
    const seq = lastSeq(s.orderId);
    const { built, answer } = await swap(s.orderId, s.rental, s.fresh.units[0]);
    expect(built.ok && built.preview.lastChargedDay).toBeUndefined();
    expect(built.ok && built.request.same_price).toBe(true);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(writtenAfter(s.orderId, seq)).toEqual([]);
    expect(total(s.rental)).toBe(booked);
  }

  /** The swap now to the new bike with `option`: priced (never same_price), the answer ok. */
  async function pricedSwap(
    s: { orderId: string; rental: string; fresh: { units: string[] } },
    option: SwapChoice["option"] = "remainder",
  ) {
    const seq = lastSeq(s.orderId);
    const { built, answer } = await swap(s.orderId, s.rental, s.fresh.units[0], option);
    expect(built.ok && built.request.same_price).toBeUndefined();
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    return { built, added: writtenAfter(s.orderId, seq) };
  }

  // 301a/301b: a season that only touched month 1 is no period left once the
  // swap falls in month 2.
  for (const daysAgo of [40, 39])
    it(`301a a pin: by the day, the new bike ฿300 with +20% over month 1 only, swapped in month 2 (day ${daysAgo + 1}): the same price, nothing written`, async () => {
      const s = await mixed(daysAgo, { seasons: [{ bp: 2000, from: 0, to: 0 }], fresh: perDay(300) });
      const [, m2, m3] = s.months;
      expect(Date.now()).toBeGreaterThan(Date.parse(m2));
      expect(Date.now()).toBeLessThan(Date.parse(m3));
      await samePrice(s);
    });

  for (const daysAgo of [40, 39])
    it(`301b a pin: by the month (฿9,000 a month both), the new bike +20% over month 1 only, swapped in month 2 (day ${daysAgo + 1}): the same price, nothing written`, async () => {
      const s = await mixed(daysAgo, {
        seasons: [{ bp: 2000, from: 0, to: 0 }],
        old: perMonth(9_000),
        fresh: perMonth(9_000),
      });
      const [, m2, m3] = s.months;
      expect(Date.now()).toBeGreaterThan(Date.parse(m2));
      expect(Date.now()).toBeLessThan(Date.parse(m3));
      await samePrice(s);
    });

  // 301c (Q5, the first reading): days added by Extend before the swap are a
  // billed period left. 3 days extended by 2 (days 4 and 5, ฿600, paid), the
  // new bike ฿300 with +20% on days 4 to 6: priced, the added days +฿60 each;
  // a later Extend (day 6) prices the new bike's season.
  for (const daysAgo of [1, 0])
    it(`301c a pin: 3 days extended by 2, then swapped (day ${daysAgo + 1}) to a ฿300 bike with +20% on days 4 to 6 only: priced, the swap charge ฿0, the added days +฿120; Extend a day more ฿360`, async () => {
      const s = await short(daysAgo, { fresh: 300, seasons: [{ bp: 2000, from: 4, to: 6 }] });
      const extended = await extendBy(s, s.end, 2);
      expect(extended.preview.total).toBe(thb(600));
      const answer = await call("extend_rental", { p_order_id: s.orderId, p_rental_id: s.rental, p_request: extended.request });
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      await payAll(s.orderId);
      const booked = total(s.rental);
      const { added } = await pricedSwap(s);
      expect(added.map((c) => [c.kind, c.total])).toEqual([
        ["swap", 0],
        ["difference", thb(120)],
      ]);
      expect(total(s.rental)).toBe(booked + thb(120));
      const newEnd = new Date(s.end.getTime() + 2 * DAY);
      expect((await extendBy(s, newEnd)).preview.total).toBe(thb(360));
    });

  // 301d (Q5, the second reading): a season only after the booked end, no
  // Extend before the swap: no billed period left differs, so the same price;
  // Extend afterwards prices the old bike (฿300), as Mark's point-1 ruling.
  for (const daysAgo of [1, 0])
    it(`301d a pin: 3 days, swapped (day ${daysAgo + 1}) to a ฿300 bike with +20% on days 4 to 6 only (after the booked end): the same price, nothing written; Extend a day ฿300`, async () => {
      const s = await short(daysAgo, { fresh: 300, seasons: [{ bp: 2000, from: 4, to: 6 }] });
      await samePrice(s);
      expect((await extendBy(s, s.end)).preview.total).toBe(thb(300));
    });

  // 301e/301f: Prorated on issue 288's cases (#206: the list difference and
  // both seasons; Q3: the later months re-priced whatever the option).
  for (const daysAgo of [10, 9])
    it(`301e a pin: Prorated, the new bike ฿300 with +20% over month 1 (288d) (day ${daysAgo + 1}): the swap charge ฿60 a day left; months 2 and 3 pairs`, async () => {
      const s = await mixed(daysAgo, { seasons: [{ bp: 2000, from: 0, to: 0 }], fresh: perDay(300) });
      const [m1, m2, m3, end] = s.months;
      const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
      const left = daysBetween(m1, m2) - daysAgo - 1;
      const booked = total(s.rental);
      const { built, added } = await pricedSwap(s, "prorated");
      expect(built.ok && built.request.pairs_first).toBe(4);
      expect(figures(added)).toEqual([
        ["period", thb(300) * d2, 0],
        ["difference", -thb(300) * d2, 0],
        ["period", thb(300) * d3, 0],
        ["difference", -thb(300) * d3, 0],
        ["swap", thb(60) * left, thb(60) * left],
      ]);
      expect(total(s.rental)).toBe(booked + thb(60) * left);
    });

  for (const daysAgo of [10, 9])
    it(`301f a pin: Prorated, the new bike ฿300 with +20% over month 2 (265k) (day ${daysAgo + 1}): the swap charge ฿0, month 2 +฿60 a day, month 3 a pair`, async () => {
      const s = await mixed(daysAgo, { seasons: [{ bp: 2000, from: 1, to: 1 }], fresh: perDay(300) });
      const [, m2, m3, end] = s.months;
      const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
      const booked = total(s.rental);
      const { built, added } = await pricedSwap(s, "prorated");
      expect(built.ok && built.request.pairs_first).toBe(2);
      expect(figures(added)).toEqual([
        ["period", thb(300) * d3, 0],
        ["difference", -thb(300) * d3, 0],
        ["swap", 0, 0],
        ["difference", thb(60) * d2, thb(60) * d2],
      ]);
      expect(total(s.rental)).toBe(booked + thb(60) * d2);
    });

  // 301g: Mark's point-1 ruling (17 Dec 2026): bikes with different list
  // prices that a season makes equal in every period are the same price.
  it("301g a pin: Mark's point-1 example, 3 days at ฿300, swapped on day 2 to a ฿250 bike with +20% on day 3 (฿300): the same price, nothing written; Extend a day ฿300", async () => {
    const s = await short(1, { fresh: 250, seasons: [{ bp: 2000, from: 3, to: 3 }] });
    await samePrice(s);
    expect((await extendBy(s, s.end)).preview.total).toBe(thb(300));
  });

  it("301g a pin, its day-earlier twin (day 1): days 2 and 3 left, ฿600 on the old bike, ฿550 on the new (฿250 + ฿300): priced, a credit of ฿50; Extend a day ฿250, the new bike's", async () => {
    const s = await short(0, { fresh: 250, seasons: [{ bp: 2000, from: 3, to: 3 }] });
    const booked = total(s.rental);
    const { added } = await pricedSwap(s);
    expect(added.map((c) => [c.kind, c.total])).toEqual([["swap", -thb(50)]]);
    expect(total(s.rental)).toBe(booked - thb(50));
    expect((await extendBy(s, s.end)).preview.total).toBe(thb(250));
  });

  // 301h (Q1 a): ฿300 -> ฿500, both bikes ฿0 after seasons over every day
  // left (two −50% seasons each, the old bike's on its booked lines): the same
  // price, never the last charged day. Was: the last charged day, a ฿0 swap
  // charge written and Extend ฿500.
  for (const daysAgo of [1, 0])
    it(`301h ฿300 -> ฿500, both bikes ฿0 after seasons on every day left (day ${daysAgo + 1}): the same price (not the last charged day), nothing written; Extend a day ฿300`, async () => {
      const s = await short(daysAgo, { fresh: 500, oldSeasons: free(2, 3), seasons: free(2, 3) });
      expect(total(s.rental)).toBe(thb(300));
      await samePrice(s);
      expect((await extendBy(s, s.end)).preview.total).toBe(thb(300));
    });

  // 301i/301j (Q2): the dialog's later-months figure, signed: what the later
  // months add or take off, as written.
  for (const daysAgo of [10, 9])
    it(`301i the preview's later months: the new bike ฿300 with +20% over month 2 (265k) (day ${daysAgo + 1}): +฿60 a day of month 2, as written; the swap charge ฿0`, async () => {
      const s = await mixed(daysAgo, { seasons: [{ bp: 2000, from: 1, to: 1 }], fresh: perDay(300) });
      const [, m2, m3] = s.months;
      const d2 = daysBetween(m2, m3);
      const { built, added } = await pricedSwap(s);
      expect(built.ok && built.preview.total).toBe(0);
      expect(built.ok && built.preview.laterMonths).toBe(2);
      expect(built.ok && built.preview.laterTotal).toBe(thb(60) * d2);
      expect(added.filter((c) => c.kind !== "swap").reduce((sum, c) => sum + c.total, 0)).toBe(thb(60) * d2);
    });

  for (const daysAgo of [10, 9])
    it(`301j the preview's later months: a cheaper season, the new bike ฿300 with −20% over month 2 (288b) (day ${daysAgo + 1}): −฿60 a day of month 2, as written`, async () => {
      const s = await mixed(daysAgo, { seasons: [{ bp: -2000, from: 1, to: 1 }], fresh: perDay(300) });
      const [, m2, m3] = s.months;
      const d2 = daysBetween(m2, m3);
      const { built, added } = await pricedSwap(s);
      expect(built.ok && built.preview.total).toBe(0);
      expect(built.ok && built.preview.laterTotal).toBe(-thb(60) * d2);
      expect(added.filter((c) => c.kind !== "swap").reduce((sum, c) => sum + c.total, 0)).toBe(-thb(60) * d2);
    });

  // 301k (a pin of Q2/Q3): with month 2 unpaid its charge is voided and issued
  // again, not kept with a difference; the preview's figure is still what the
  // later months change. Payments go to the oldest charge due first, so month
  // 2 unpaid leaves month 3 unpaid too.
  const orderTotal = (orderId: string) =>
    Number(
      sqlValue(
        `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status <> 'void';`,
      ),
    );
  for (const daysAgo of [10, 9])
    it(`301k a pin: 265k with month 2 unpaid (voided and issued again) (day ${daysAgo + 1}): laterTotal is the change in the later months' billing, +฿60 a day of month 2; the order's total moves by the swap charge plus laterTotal`, async () => {
      const s = await mixed(daysAgo, {
        seasons: [{ bp: 2000, from: 1, to: 1 }],
        fresh: perDay(300),
        unpaid: (m) => thb(300) * daysBetween(m[1], m[3]),
      });
      const [, m2, m3] = s.months;
      const d2 = daysBetween(m2, m3);
      const later = billed(s.rental, m2);
      const order = orderTotal(s.orderId);
      const voidedBefore = charges(s.orderId).filter((c) => c.status === "void").length;
      const { built } = await pricedSwap(s);
      if (!built.ok) throw new Error("not built");
      expect(built.preview.total).toBe(0);
      expect(built.preview.laterMonths).toBe(2);
      expect(built.preview.laterTotal).toBe(thb(60) * d2);
      // Month 2's unpaid charge went (voided), and was issued again for the new bike.
      expect(charges(s.orderId).filter((c) => c.status === "void").length).toBeGreaterThan(voidedBefore);
      expect(billed(s.rental, m2) - later).toBe(built.preview.laterTotal);
      expect(billed(s.rental, m2, m3)).toBe(thb(360) * d2);
      expect(orderTotal(s.orderId) - order).toBe(swapTotal(s.orderId) + built.preview.laterTotal);
    });
});

/** What the order holds, by table (an md5 of its rows), and the shop's audit rows: read before and after a refused call. */
function heldBy(orderId: string) {
  const rows = (table: string, where: string) =>
    `(select md5(coalesce(string_agg(t::text, '|' order by t.id), '')) from ${table} t where ${where})`;
  const reservations = `(select id from platform.reservations where booking_id = '${orderId}')`;
  const charged = `(select id from platform.order_charges where order_id = '${orderId}')`;
  return JSON.parse(
    sqlValue(
      `select json_build_object('orders', ${rows("platform.orders", `t.id = '${orderId}'`)}, 'rentals', ${rows("platform.rentals", `t.order_id = '${orderId}'`)}, 'reservations', ${rows("platform.reservations", `t.booking_id = '${orderId}'`)}, 'unit_blocks', ${rows("platform.unit_blocks", `t.reservation_id in ${reservations}`)}, 'order_charges', ${rows("platform.order_charges", `t.order_id = '${orderId}'`)}, 'order_lines', ${rows("platform.order_lines", `t.charge_id in ${charged}`)}, 'payment_allocations', ${rows("platform.payment_allocations", `t.charge_id in ${charged}`)}, 'audit', (select count(*) from platform.audit_events a where a.tenant_id = '${shop.id}'));`,
    ),
  ) as Record<string, string | number>;
}

const withoutPairs = (request: Record<string, unknown>) => {
  const rest = { ...request };
  delete rest.pairs_first;
  return rest;
};

describe("issue 265, round 2 (Fable's review of PR 287): only the pairs before the swap charge", () => {
  // Fable's input: month 2 cheaper (−40%: ฿225 a day), month 3 not paid and
  // dearer (฿375). No pair, so the swap charge is stored first, as on main,
  // and month 2's credit pays it; what is left goes to month 3.
  for (const daysAgo of [10, 9])
    it(`265l month 2 cheaper, month 3 not paid (day ${daysAgo + 1}): month 2's credit pays the swap charge first, as on main: nothing owed now, month 3 owes the rest at its start`, async () => {
      const s = await mixed(daysAgo, {
        seasons: [{ bp: -4000, from: 1, to: 1 }],
        unpaid: (m) => thb(300) * daysBetween(m[2], m[3]),
      });
      const [, m2, m3, end] = s.months;
      const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
      const seq = lastSeq(s.orderId);
      const { built, answer } = await swap(s.orderId, s.rental, s.fresh.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      const swapped = swapTotal(s.orderId);
      const left = thb(75) * d2 - swapped;
      expect(left).toBeGreaterThanOrEqual(0);
      expect(billed(s.rental, m2, m3)).toBe(thb(225) * d2);
      expect(billed(s.rental, m3, end)).toBe(thb(375) * d3);
      expect(built.ok).toBe(true);
      if (built.ok) expect((built.request as { pairs_first?: number }).pairs_first).toBe(0);
      expect(figures(writtenAfter(s.orderId, seq))).toEqual([
        ["swap", swapped, 0],
        ["difference", -thb(75) * d2, 0],
        ["period", thb(375) * d3, thb(375) * d3 - left],
      ]);
      const view = await viewOf(s.orderId);
      expect([view.payments.dueNow, view.payments.dueLater]).toEqual([0, thb(375) * d3 - left]);
    });

  // 265e's part-paid setup with a cheaper month 2 (−40%) and month 3 dearer
  // (฿375): no pair; month 2's credit pays the swap charge, as on main, and
  // what is left goes to month 3's part-paid charge; month 3's difference is
  // owed at once.
  for (const daysAgo of [10, 9])
    it(`265m month 3 part paid (฿2,500 left), month 2 cheaper (day ${daysAgo + 1}): month 2's credit pays the swap charge first, as on main`, async () => {
      const s = await mixed(daysAgo, { seasons: [{ bp: -4000, from: 1, to: 1 }], unpaid: thb(2_500) });
      const [, m2, m3, end] = s.months;
      const [d2, d3] = [daysBetween(m2, m3), daysBetween(m3, end)];
      const seq = lastSeq(s.orderId);
      const { answer } = await swap(s.orderId, s.rental, s.fresh.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      const swapped = swapTotal(s.orderId);
      const left = thb(75) * d2 - swapped;
      expect(left).toBeGreaterThanOrEqual(0);
      expect(figures(writtenAfter(s.orderId, seq))).toEqual([
        ["swap", swapped, 0],
        ["difference", -thb(75) * d2, 0],
        ["difference", thb(75) * d3, thb(75) * d3],
      ]);
      const view = await viewOf(s.orderId);
      expect([view.payments.dueNow, view.payments.dueLater]).toEqual([thb(75) * d3, thb(2_500) - left]);
    });

  // Fable 3(b), the ledger's rule (a pin; it can't be red): credit goes to
  // the oldest open charge first, whatever its due date. 265a with a ฿500
  // helmet day added after payment, from an hour ago (due at its start):
  // month 3's take-back pays the helmet first, so ฿500 less is owed now and
  // month 3's period charge owes ฿500 at its start.
  for (const daysAgo of [10, 9])
    it(`265n 265a with an older open ฿500 charge (day ${daysAgo + 1}): the take-back pays it first; ฿500 less owed now, month 3 owes ฿500 at its start (a pin)`, async () => {
      const old = await bikeAt(300);
      const fresh = await bikeAt(375);
      const helmet = await helmetAt(500);
      const start = pickedUp(daysAgo);
      const end = new Date(start.getTime() + 75 * DAY);
      const o = await book([{ product: old.id, start, end }]);
      const rental = o.rentalIds[0];
      const months = monthsOf(rental);
      const [, m2, m3, mEnd] = months;
      await seasonOn(fresh.id, -2000, dateIn(m3), dateIn(mEnd, -1));
      await payAll(o.orderId);
      const added = await additionFor(await ctxOf(o.orderId), shop.locationId, [
        // A day from an hour ago: due at its start, before the swap, and not over.
        { productId: helmet, quantity: 1, ...between(-60, -60 + 24 * 60) },
      ]);
      if (!added.ok) throw new Error(JSON.stringify(added));
      expect(
        await call("add_to_order", { p_order_id: o.orderId, p_request: { lines: added.lines, charges: [added.charge] } }),
      ).toMatchObject({ ok: true });
      await pickUp(o.orderId);
      expect((await viewOf(o.orderId)).payments.dueNow).toBe(thb(500));
      const seq = lastSeq(o.orderId);
      const { answer } = await swap(o.orderId, rental, fresh.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      const swapped = swapTotal(o.orderId);
      const d2 = daysBetween(m2, m3);
      const d3 = daysBetween(m3, mEnd);
      const byKind = Object.fromEntries(
        writtenAfter(o.orderId, seq).map((c) => [`${c.kind}${c.total < 0 ? "-" : ""}${c.kind === "difference" && c.total > 0 ? "+" : ""}`, c]),
      );
      expect([byKind.period.total, byKind.period.open]).toEqual([thb(300) * d3, thb(500)]);
      expect(Date.parse(byKind.period.due)).toBe(Date.parse(m3));
      expect(byKind["difference-"].open).toBe(0);
      expect([byKind.swap.total, byKind.swap.open]).toEqual([swapped, swapped]);
      expect(byKind["difference+"].open).toBe(thb(75) * d2);
      const view = await viewOf(o.orderId);
      expect([view.payments.dueNow, view.payments.dueLater]).toEqual([swapped + thb(75) * d2, thb(500)]);
    });

  // "pairs_first" refused by its shape, before any write: invalid_request,
  // nothing written (each table's rows and the audit read before and after).
  const shapes: [string, (n: number) => unknown][] = [
    ["a negative number", () => -1],
    ["a fraction", () => 1.5],
    ["a string", () => "1"],
    ["above the length of charges", (n) => n + 1],
  ];
  for (const [title, value] of shapes)
    it(`265o "pairs_first" ${title}: refused invalid_request, nothing written`, async () => {
      const s = await mixed(10, { seasons: [{ bp: -2000, from: 2, to: 2 }] });
      const built = await swapRequest(s.orderId, s.rental, s.fresh.units[0]);
      if (!built.ok) throw new Error(JSON.stringify(built));
      const request = built.request as Record<string, unknown> & { charges: unknown[] };
      const before = heldBy(s.orderId);
      await expect(
        call("swap_rental_unit", {
          p_order_id: s.orderId,
          p_rental_id: s.rental,
          p_request: { ...request, pairs_first: value(request.charges.length) },
        }),
      ).rejects.toThrow(/invalid_request/);
      expect(heldBy(s.orderId)).toEqual(before);
    });

  // The fifth shape: "charges" is no array (a string, an object, a number) and
  // "pairs_first" is above 0: nothing for it to count, so it is refused.
  for (const [title, charges] of [
    ["a string", "x"],
    ["an object", { a: 1 }],
    ["a number", 3],
  ] as [string, unknown][])
    it(`265o "pairs_first" 1 with "charges" as ${title}: refused invalid_request, nothing written`, async () => {
      const s = await mixed(10, { seasons: [{ bp: -2000, from: 2, to: 2 }] });
      const built = await swapRequest(s.orderId, s.rental, s.fresh.units[0]);
      if (!built.ok) throw new Error(JSON.stringify(built));
      const request = built.request as Record<string, unknown>;
      const before = heldBy(s.orderId);
      await expect(
        call("swap_rental_unit", {
          p_order_id: s.orderId,
          p_rental_id: s.rental,
          p_request: { ...request, charges, pairs_first: 1 },
        }),
      ).rejects.toThrow(/invalid_request/);
      expect(heldBy(s.orderId)).toEqual(before);
    });

  it("265p no \"pairs_first\" (release's app sends none): exactly 20270101000300's result, the swap charge stored first, on 265a's request", async () => {
    const s = await mixed(10, { seasons: [{ bp: -2000, from: 2, to: 2 }] });
    const [, m2, m3, end] = s.months;
    const built = await swapRequest(s.orderId, s.rental, s.fresh.units[0]);
    if (!built.ok) throw new Error(JSON.stringify(built));
    const request = withoutPairs(built.request as Record<string, unknown>);
    const windows = { m2: { rental: s.rental, from: m2, to: m3 }, m3: { rental: s.rental, from: m3, to: end } };
    const prior = againstPrior(s.orderId, s.rental, request, windows, "20270101000300");
    expect(prior.failed).toBe("");
    expect(prior.result?.answer, JSON.stringify(prior.result)).toMatchObject({ ok: true });
    const seq = lastSeq(s.orderId);
    const answer = await call("swap_rental_unit", { p_order_id: s.orderId, p_rental_id: s.rental, p_request: request });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(figures(writtenAfter(s.orderId, seq))).toEqual(prior.result?.money);
    expect(prior.result?.money.map(([kind]) => kind)).toEqual(["swap", "period", "difference", "difference"]);
    expect({ m2: billed(s.rental, m2, m3), m3: billed(s.rental, m3, end) }).toEqual(prior.result?.billed);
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

// The new app against an older swap_rental_unit(), loaded under a test-only
// name in a rolled-back transaction: it must bill right or be refused with
// nothing written. Two harnesses, by the body each runs:
// - "20261231000300": swap_rental_unit() before PR 275 (local only);
// - "20270101000300": swap_rental_unit() before issue 265's
//   20270101000400 (PR 275's; main's live once staging is pushed).
// Neither is staging's today: staging has none of the twelve local
// migrations from 20261221000100 on, so its swap_rental_unit() is
// 20261213000100's, run by swap-later-months.test.ts's reverse mix.

type Prior = "20261231000300" | "20270101000300";
const PRIORS: Record<Prior, { file: string; md5: string }> = {
  "20261231000300": { file: "20261231000300_platform_clock_confirm.sql", md5: "a8cb1d9e863db665496097aebe8228df" },
  "20270101000300": { file: "20270101000300_platform_swap_follow_ups.sql", md5: "06162fb8d1d2004a7ca1fab404c0a3a8" },
};

function priorFunction(prior: Prior): string {
  const path = fileURLToPath(new URL(`../../../../supabase/migrations/${PRIORS[prior].file}`, import.meta.url));
  const text = readFileSync(path, "utf8").replace(/\r\n/g, "\n");
  const from = text.indexOf("create or replace function platform.swap_rental_unit(");
  const to = text.indexOf("$function$;", from) + "$function$;".length;
  const fn = text.slice(from, to);
  const body = fn.slice(fn.indexOf("$function$") + "$function$".length, fn.lastIndexOf("$function$"));
  expect(createHash("md5").update(body).digest("hex")).toBe(PRIORS[prior].md5);
  // The tests' SQL caller refuses a body that reads as a call of a price
  // writer (packages/db/testing/sql-caller.mts): one comment's word changed.
  const comment = "    -- As return_early() answers it:";
  expect(fn.split(comment)).toHaveLength(2);
  return fn
    .replace(comment, "    -- As Return early answers it:")
    .replace("create or replace function platform.swap_rental_unit(", "create function platform.swap_rental_unit_before_247(");
}

type Window = { rental: string; from: string; to: string };

function againstPrior(
  orderId: string,
  rentalId: string,
  request: unknown,
  windows: Record<string, Window> = {},
  prior: Prior = "20261231000300",
  /**
   * Send the request as the app built it. Without it, "pairs_first" is left
   * out: neither older body knows the key, and refuses it (invalid_request,
   * raised) as it refuses any key it does not list; the rest of the request
   * is what these cases test.
   */
  asSent = false,
) {
  const sent = asSent ? request : withoutPairs(request as Record<string, unknown>);
  const billedIn = (w: Window) =>
    `(select coalesce(sum(l.amount), 0) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.rental_id = '${w.rental}' and c.status <> 'void' and l.period_start >= '${w.from}' and l.period_start < '${w.to}')`;
  const counted = `(select count(*) from platform.order_charges where order_id = '${orderId}')`;
  // The charges this call wrote, in the order written, with what is open on each (issue 265).
  const money = `(select coalesce(json_agg(json_build_array(m.kind, m.total, m.open) order by c.seq), '[]') from platform_private.order_charge_money('${shop.id}', '${orderId}') m join platform.order_charges c on c.id = m.charge_id where c.seq > (select s from before_247))`;
  // What the order owes after the call, in all and from a later due date.
  const owed = `(select coalesce(sum(m.open), 0) from platform_private.order_charge_money('${shop.id}', '${orderId}') m where m.status <> 'void')`;
  const later = `(select coalesce(sum(m.open), 0) from platform_private.order_charge_money('${shop.id}', '${orderId}') m where m.status <> 'void' and m.due > clock_timestamp())`;
  const claims = JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" });
  const run = sql(
    [
      "begin;",
      priorFunction(prior),
      `create temporary table before_247 on commit drop as select ${counted} as n, (select coalesce(max(seq), 0) from platform.order_charges where order_id = '${orderId}') as s;`,
      `select set_config('request.jwt.claims', '${claims}', true);`,
      `create temporary table answer_247 on commit drop as select platform.swap_rental_unit_before_247('${shop.id}', '${orderId}', '${rentalId}', $req$${JSON.stringify(sent)}$req$::jsonb) as a;`,
      `select 'R:' || json_build_object('answer', (select a from answer_247), 'written', ${counted} - (select n from before_247), 'money', ${money}, 'owed', ${owed}, 'later', ${later}, 'billed', json_build_object(${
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
      ? (JSON.parse(last) as {
          answer: { ok: boolean; reason?: string };
          written: number;
          money: [string, number, number][];
          owed: number;
          later: number;
          billed: Record<string, number>;
        })
      : null,
  };
}

const iso = (d: Date) => d.toISOString();

describe("the reverse mix, issue 265: the new app's request against 20270101000300's swap_rental_unit() (the swap charge stored first)", () => {
  // Each case, the request less "pairs_first" (the key 20270101000300 does
  // not know): the right total billed and owed; `later` is what the order
  // owes from a later due date. With 20270101000400 it is month 3's unpaid
  // money alone; the old order moves the swap charge's money there too in a,
  // b, c and e (the take-back's credit pays the swap charge first). As the
  // app sends it, with "pairs_first", the old body refuses it: 265 as sent.
  const cases: [string, Parameters<typeof mixed>[1], (x: { swapped: number; d2: number; d3: number }) => [number, number]][] = [
    ["a month 3 the same", { seasons: [{ bp: -2000, from: 2, to: 2 }] }, (x) => [x.swapped + thb(75) * x.d2, x.swapped]],
    ["b 60 days, month 2 the same", { days: 60, seasons: [{ bp: -2000, from: 1, to: 1 }] }, (x) => [x.swapped, x.swapped]],
    ["c months 2 and 3 the same", { seasons: [{ bp: -2000, from: 1, to: 2 }] }, (x) => [x.swapped, x.swapped]],
    [
      "d month 2 cheaper, month 3 the same",
      { seasons: [{ bp: -4000, from: 1, to: 1 }, { bp: -2000, from: 2, to: 2 }] },
      (x) => [x.swapped - thb(75) * x.d2, 0],
    ],
    [
      "e month 3 part paid (฿2,500 left)",
      { seasons: [{ bp: -2000, from: 2, to: 2 }], unpaid: thb(2_500) },
      (x) => [x.swapped + thb(75) * x.d2 + thb(2_500), x.swapped + thb(2_500)],
    ],
    [
      "f month 3 not paid",
      { seasons: [{ bp: -2000, from: 2, to: 2 }], unpaid: (m) => thb(300) * daysBetween(m[2], m[3]) },
      (x) => [x.swapped + thb(75) * x.d2 + thb(300) * x.d3, thb(300) * x.d3],
    ],
    ["i every later month dearer", { seasons: [] }, (x) => [x.swapped + thb(75) * (x.d2 + x.d3), 0]],
  ];
  for (const [title, setup, expected] of cases)
    it(`265${title}: bills right; owes the right total`, async () => {
      const s = await mixed(10, setup);
      const [, m2, m3, end] = s.months;
      const built = await swapRequest(s.orderId, s.rental, s.fresh.units[0]);
      if (!built.ok) throw new Error(JSON.stringify(built));
      const windows: Record<string, Window> = end
        ? { m2: { rental: s.rental, from: m2, to: m3 }, m3: { rental: s.rental, from: m3, to: end } }
        : { m2: { rental: s.rental, from: m2, to: m3 } };
      const { failed, result } = againstPrior(s.orderId, s.rental, built.request, windows, "20270101000300");
      expect(failed).toBe("");
      expect(result?.answer, JSON.stringify(result)).toMatchObject({ ok: true });
      const swapped = result?.money.find(([kind]) => kind === "swap")?.[1] ?? NaN;
      const d2 = daysBetween(m2, m3);
      const d3 = end ? daysBetween(m3, end) : 0;
      expect(result?.billed.m2).toBe(
        /^[bc] /.test(title) ? thb(300) * d2 : title.startsWith("d") ? thb(225) * d2 : thb(375) * d2,
      );
      if (end) expect(result?.billed.m3).toBe(title.startsWith("i") ? thb(375) * d3 : thb(300) * d3);
      expect([result?.owed, result?.later], JSON.stringify(result?.money)).toEqual(expected({ swapped, d2, d3 }));
    });

  for (const [title, setup] of [
    ["a month 3 the same (a pair)", { seasons: [{ bp: -2000, from: 2, to: 2 }] }],
    ["i every later month dearer (no pair)", { seasons: [] }],
  ] as [string, Parameters<typeof mixed>[1]][])
    it(`265 as sent, ${title}: refused invalid_request ("pairs_first" is always sent), nothing written`, async () => {
      const s = await mixed(10, setup);
      const built = await swapRequest(s.orderId, s.rental, s.fresh.units[0]);
      if (!built.ok) throw new Error(JSON.stringify(built));
      const sent = built.request as Record<string, unknown>;
      const before = heldBy(s.orderId);
      const { failed } = againstPrior(s.orderId, s.rental, sent, {}, "20270101000300", true);
      // Always sent (0 when no pair), so the old body always refuses it.
      expect("pairs_first" in sent).toBe(true);
      expect(failed).toMatch(/invalid_request/);
      expect(heldBy(s.orderId)).toEqual(before);
    });

  it("265a in full: the swap charge stored first, paid by month 3's take-back; month 3's period charge owes it, at month 3's start", async () => {
    const s = await mixed(10, { seasons: [{ bp: -2000, from: 2, to: 2 }] });
    const [, m2, m3, end] = s.months;
    const built = await swapRequest(s.orderId, s.rental, s.fresh.units[0]);
    if (!built.ok) throw new Error(JSON.stringify(built));
    const { failed, result } = againstPrior(s.orderId, s.rental, built.request, {}, "20270101000300");
    expect(failed).toBe("");
    expect(result?.answer, JSON.stringify(result)).toMatchObject({ ok: true });
    const swapped = result?.money[0][1] ?? NaN;
    expect(swapped).toBeGreaterThan(0);
    expect(result?.money).toEqual([
      ["swap", swapped, 0],
      ["period", thb(300) * daysBetween(m3, end), swapped],
      ["difference", -thb(300) * daysBetween(m3, end), 0],
      ["difference", thb(75) * daysBetween(m2, m3), thb(75) * daysBetween(m2, m3)],
    ]);
  });
});

describe("the reverse mix: the new app's request against 20261231000300's swap_rental_unit()", () => {
  it("265 month 2 dearer, month 3 the same (issue 265's pair): bills right, month 3 the new bike's", async () => {
    const s = await mixed(10, { seasons: [{ bp: -2000, from: 2, to: 2 }] });
    const [, m2, m3, end] = s.months;
    const built = await swapRequest(s.orderId, s.rental, s.fresh.units[0]);
    if (!built.ok) throw new Error(JSON.stringify(built));
    const { failed, result } = againstPrior(s.orderId, s.rental, built.request, {
      m2: { rental: s.rental, from: m2, to: m3 },
      m3: { rental: s.rental, from: m3, to: end },
    });
    expect(failed).toBe("");
    expect(result?.answer, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(result?.billed).toEqual({ m2: thb(375) * daysBetween(m2, m3), m3: thb(300) * daysBetween(m3, end) });
  });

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

  // Since a typed price ends with its vehicle (one-order-page plan, 14.9) the
  // app sends no kept change to another model. The older body still refuses,
  // now by its answer (charges_changed) and no longer raised (invalid_charge).
  it("2a special price, re-priced, swapped to another model: refused (charges_changed), nothing written", async () => {
    const { o, dear, rental } = await specialRepriced(10, 280);
    const built = await swapRequest(o.orderId, rental, dear.units[0]);
    if (!built.ok) throw new Error(JSON.stringify(built));
    const before = written(o.orderId);
    const { failed, result } = againstPrior(o.orderId, rental, built.request);
    expect(failed).toBe("");
    expect(result?.answer).toMatchObject({ ok: false, reason: "charges_changed" });
    expect(result?.written).toBe(0);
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
