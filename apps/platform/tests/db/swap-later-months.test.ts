/**
 * Issue 143 (Mark, 15 Dec 2026, approach C): a swap re-issues a long
 * rental's later months for the new bike by line, not by charge, and the app
 * (swapFor(), laterMonthsOf()) and the database (swap_rental_unit(),
 * 20261231000200) pick the same charges. Each later month then bills the new
 * bike's price exactly once, whatever came before it: a re-price beside a
 * paid month (its difference holds the current month's line too), an
 * earlier swap, another vehicle on the same difference.
 *
 * Every case here books its own vehicles, as staff, priced by the day (one
 * case by the month). "Billed" for a month is the sum of the rental's lines
 * of that month on charges that are not void: what the customer is charged
 * for it, whatever charge carries the lines.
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
  type ChangeContext,
} from "@/lib/order-changes";
import { nowSent } from "@/lib/order-change-rules";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { customer, minutes, name, vehicle, withoutPriceCopy } from "./order-status";

vi.setConfig({ testTimeout: 90_000 });

const DAY = 86_400_000;
const thb = (baht: number) => baht * 100;

let shop: TestTenant;
const staff = () => shop.members.staff.db;

beforeAll(async () => {
  shop = await createTenant("swapmonths", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  await settings({ deposit_mode: "none", coupons_enabled: false });
}, 120_000);
afterAll(async () => deleteTenant(shop));

async function settings(values: Record<string, unknown>) {
  const { error } = await shop.members.owner.db.rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: values as never,
  });
  if (error) throw new Error(error.message);
}

async function price(productId: string, amount: number, period: "day" | "month" = "day") {
  const { error } = await shop.members.owner.db.rpc("save_product_pricing", {
    p_product_id: productId,
    p_settings: { pricing_method: "per_period", price_amount: amount, price_period: period } as never,
  });
  if (error) throw new Error(error.message);
}

/** A vehicle of its own (nothing else books it), priced by the day. */
async function bikeAt(baht: number, units = 1) {
  const own = await vehicle(shop, units);
  await price(own.id, thb(baht));
  return own;
}

/** A gear product of its own (an extra), priced by the day. */
async function helmetAt(baht: number) {
  const made = await shop.members.owner.db.rpc("create_general_product", {
    p_tenant_id: shop.id,
    p_type: "gear",
    p_name: name("Helmet"),
    p_track_units: false,
    p_quantities: [{ location_id: shop.locationId, quantity: 10 }],
  } as never);
  if (made.error) throw new Error(made.error.message);
  const id = made.data as unknown as string;
  await price(id, thb(baht));
  return id;
}

type Line = { product: string; start: Date; end: Date; parent?: number };

async function book(lines: Line[]) {
  const answer = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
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

/** Everything the order owes now, paid. */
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
  await pay(orderId, owed - paid);
}

async function pay(orderId: string, amount: number) {
  const done = await call("record_payment", {
    p_payment: { order_id: orderId, amount, method: "cash", kind: "payment", idempotency_key: randomUUID() },
  });
  expect(done, "payment").toMatchObject({ ok: true });
}

async function pickUp(orderId: string) {
  expect(await call("pick_up", { p_order_id: orderId })).toMatchObject({ ok: true });
  sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${orderId}';`);
}

/** The order re-priced as it stands (its own dates) on today's list, as Change dates sends it. */
async function reprice(orderId: string) {
  withoutPriceCopy(orderId);
  const ctx = await ctxOf(orderId);
  const dates = new Map(
    ctx.rentals.map((r) => [r.id, { start: new Date(r.starts_at), end: new Date(r.ends_at) }]),
  );
  const built = await repriceBooking(ctx, { dates });
  if (!built.ok) throw new Error(JSON.stringify(built));
  const answer = await call("change_rental_dates", {
    p_order_id: orderId,
    p_request: {
      rentals: ctx.rentals.map((r) => ({ rental_id: r.id, starts_at: r.starts_at, ends_at: r.ends_at })),
      replace: built.repriced.replace,
      priced_as: built.repriced.pricedAs,
      charges: built.repriced.charges,
    },
  });
  expect(answer, `change_rental_dates ${JSON.stringify(answer)}`).toMatchObject({ ok: true });
}

/** The Swap dialog's request for the rental to `unitId` now, and the answer. */
async function swap(orderId: string, rentalId: string, unitId: string) {
  const built = await swapFor(await ctxOf(orderId), rentalId, nowSent(), {
    unitId,
    option: "remainder",
    leftover: "credit",
    repair: false,
  });
  if (!built.ok) throw new Error(`swapFor: ${JSON.stringify(built)}`);
  const answer = await call("swap_rental_unit", {
    p_order_id: orderId,
    p_rental_id: rentalId,
    p_request: built.request,
  });
  return { built, answer };
}

/** The rental's month starts (its booking and period charges' period lines), then its end. */
function monthsOf(rentalId: string): string[] {
  const starts = JSON.parse(
    sqlValue(
      `select coalesce(json_agg(distinct l.period_start), '[]') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.rental_id = '${rentalId}' and l.kind = 'period' and c.kind in ('booking', 'period');`,
    ),
  ) as string[];
  const end = sqlValue(`select to_json(ends_at) #>> '{}' from platform.rentals where id = '${rentalId}';`);
  return [...starts.map((s) => new Date(s).toISOString()).sort(), new Date(end).toISOString()];
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / DAY);

/** What the rental's lines of [from, to) on charges that are not void come to. */
function billed(rentalId: string, from: string, to: string): number {
  return Number(
    sqlValue(
      `select coalesce(sum(l.amount), 0) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.rental_id = '${rentalId}' and c.status <> 'void' and l.period_start >= '${from}' and l.period_start < '${to}';`,
    ),
  );
}

/** The live swap charges' total (the swap's own money, in its current month). */
function swapTotal(orderId: string): number {
  return Number(
    sqlValue(
      `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and kind = 'swap' and status <> 'void';`,
    ),
  );
}

/** The order's charges that are not void, kind and total, in the order written. */
function live(orderId: string): { kind: string; total: number; allocated: number }[] {
  return JSON.parse(
    sqlValue(
      `select coalesce(json_agg(json_build_object('kind', c.kind, 'total', c.total, 'allocated', coalesce((select sum(a.amount) from platform.payment_allocations a where a.charge_id = c.id), 0)) order by c.seq), '[]') from platform.order_charges c where c.order_id = '${orderId}' and c.status <> 'void';`,
    ),
  );
}

/** Period lines of the rental billed now (open, not taken back, on a live charge) from `from`. */
function billedPeriodLines(rentalId: string, from: string): { product_id: string; amount: number }[] {
  return JSON.parse(
    sqlValue(
      `select coalesce(json_agg(json_build_object('product_id', l.product_id, 'amount', l.amount)), '[]') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.rental_id = '${rentalId}' and l.kind = 'period' and l.closed_at is null and c.status <> 'void' and l.period_start >= '${from}' and not platform_private.line_taken_back(l.id);`,
    ),
  );
}

/**
 * The plan's example (Mark, 15 Dec 2026): ฿300 a day for 45 days, paid in
 * full, re-priced at ฿270 (a difference holding both months: −฿9,000 and
 * −฿4,500 taken back, ฿8,100 and ฿4,050 billed, its credit unplaced, so no
 * money on it), then swapped to a ฿500 bike. `daysAgo`: how long ago it was
 * picked up (10: the swap falls on day 11; 9: its day-earlier twin).
 */
async function repricedBesidePaidMonth(daysAgo: number, opts: { raise?: boolean } = {}) {
  const old = await bikeAt(300);
  const dear = await bikeAt(500);
  const start = minutes(-60 - daysAgo * 24 * 60);
  const o = await book([{ product: old.id, start, end: new Date(start.getTime() + 45 * DAY) }]);
  await payAll(o.orderId);
  await price(old.id, thb(opts.raise ? 330 : 270));
  await reprice(o.orderId);
  // With a raise the difference is owed; paid, it holds money.
  if (opts.raise) await payAll(o.orderId);
  await pickUp(o.orderId);
  const months = monthsOf(o.rentalIds[0]);
  expect(months).toHaveLength(3);
  return { o, old, dear, months };
}

describe("issue 143: a swap after a re-price beside a paid later month", () => {
  for (const daysAgo of [10, 9])
    it(`the difference holds no money (฿270 a day): month 2 is the new bike's (฿500 a day) once, month 1 is the re-priced ฿270 less the swap's credit (swap on day ${daysAgo + 1})`, async () => {
      const { o, dear, months } = await repricedBesidePaidMonth(daysAgo);
      const [m1, m2, end] = months;
      const rental = o.rentalIds[0];
      // The difference: no money on it (its credit has nowhere to go).
      expect(live(o.orderId).map((c) => [c.kind, c.allocated])).toEqual([
        ["booking", thb(300) * daysBetween(m1, m2)],
        ["period", thb(300) * daysBetween(m2, end)],
        ["difference", 0],
      ]);
      const { answer } = await swap(o.orderId, rental, dear.units[0]);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(billed(rental, m2, end)).toBe(thb(500) * daysBetween(m2, end));
      expect(billed(rental, m1, m2)).toBe(thb(270) * daysBetween(m1, m2) + swapTotal(o.orderId));
      expect(billedPeriodLines(rental, m2)).toEqual([
        { product_id: dear.id, amount: thb(500) * daysBetween(m2, end) },
      ]);
      // The difference stays (it bills month 1 at ฿270).
      expect(live(o.orderId).map((c) => c.kind)).toContain("difference");
    });

  it("the difference holds money (re-priced up to ฿330, paid again): month 2 is the new bike's once, month 1 the ฿330 less the swap's credit", async () => {
    const { o, dear, months } = await repricedBesidePaidMonth(10, { raise: true });
    const [m1, m2, end] = months;
    const rental = o.rentalIds[0];
    expect(live(o.orderId).find((c) => c.kind === "difference")?.allocated).toBeGreaterThan(0);
    const { answer } = await swap(o.orderId, rental, dear.units[0]);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(billed(rental, m2, end)).toBe(thb(500) * daysBetween(m2, end));
    expect(billed(rental, m1, m2)).toBe(thb(330) * daysBetween(m1, m2) + swapTotal(o.orderId));
  });

  it("75 days, only the booking charge paid, re-priced at ฿270 (one difference with no money, every month on it): months 2 and 3 are the new bike's once, month 1 stays at ฿270", async () => {
    const old = await bikeAt(300);
    const dear = await bikeAt(500);
    const start = minutes(-60 - 10 * 24 * 60);
    const o = await book([{ product: old.id, start, end: new Date(start.getTime() + 75 * DAY) }]);
    const rental = o.rentalIds[0];
    await pay(o.orderId, live(o.orderId)[0].total);
    await price(old.id, thb(270));
    await reprice(o.orderId);
    // The unpaid months were voided and re-issued on the one difference.
    expect(live(o.orderId).map((c) => [c.kind, c.allocated > 0])).toEqual([
      ["booking", true],
      ["difference", false],
    ]);
    await pickUp(o.orderId);
    const [m1, m2, m3, end] = monthsOf(rental);
    const { answer } = await swap(o.orderId, rental, dear.units[0]);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(billed(rental, m2, m3)).toBe(thb(500) * daysBetween(m2, m3));
    expect(billed(rental, m3, end)).toBe(thb(500) * daysBetween(m3, end));
    expect(billed(rental, m1, m2)).toBe(thb(270) * daysBetween(m1, m2) + swapTotal(o.orderId));
  });

  it("a vehicle priced by the month (฿9,000, re-priced at ฿8,100), swapped to one at ฿15,000 a month: month 2 is billed once, at the new bike's quote", async () => {
    const old = await vehicle(shop, 1);
    const dear = await vehicle(shop, 1);
    await price(old.id, thb(9_000), "month");
    await price(dear.id, thb(15_000), "month");
    const start = minutes(-60 - 10 * 24 * 60);
    const o = await book([{ product: old.id, start, end: new Date(start.getTime() + 45 * DAY) }]);
    const rental = o.rentalIds[0];
    await payAll(o.orderId);
    await price(old.id, thb(8_100), "month");
    await reprice(o.orderId);
    await pickUp(o.orderId);
    const [, m2, end] = monthsOf(rental);
    const { built, answer } = await swap(o.orderId, rental, dear.units[0]);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    // The new bike's quote of month 2, as the request sent it.
    const quoted = ((built.request.charges ?? []) as { lines: { kind: string; product_id: string; amount: string; period_start: string }[] }[])
      .flatMap((c) => c.lines)
      .filter((l) => l.kind === "period" && l.product_id === dear.id && Date.parse(l.period_start) >= Date.parse(m2))
      .reduce((s, l) => s + Number(l.amount), 0);
    expect(quoted).toBeGreaterThan(0);
    expect(billed(rental, m2, end)).toBe(quoted);
    expect(billedPeriodLines(rental, m2)).toEqual([{ product_id: dear.id, amount: quoted }]);
  });
});

describe("issue 143's readers: after the swap", () => {
  it("a second swap after a paid month 2 (the first kept it and closed its line): month 2 is billed once, at the third bike's ฿400", async () => {
    const old = await bikeAt(300);
    const dear = await bikeAt(500);
    const mid = await bikeAt(400);
    const start = minutes(-60 - 10 * 24 * 60);
    const o = await book([{ product: old.id, start, end: new Date(start.getTime() + 45 * DAY) }]);
    const rental = o.rentalIds[0];
    await payAll(o.orderId);
    await pickUp(o.orderId);
    const [, m2, end] = monthsOf(rental);
    const first = await swap(o.orderId, rental, dear.units[0]);
    expect(first.answer, JSON.stringify(first.answer)).toMatchObject({ ok: true });
    expect(billed(rental, m2, end)).toBe(thb(500) * daysBetween(m2, end));
    const second = await swap(o.orderId, rental, mid.units[0]);
    expect(second.answer, JSON.stringify(second.answer)).toMatchObject({ ok: true });
    expect(billed(rental, m2, end)).toBe(thb(400) * daysBetween(m2, end));
    expect(billedPeriodLines(rental, m2)).toEqual([{ product_id: mid.id, amount: thb(400) * daysBetween(m2, end) }]);
  });

  it("Extend after the swap: one more day at the new bike's ฿500, month 2 still billed once", async () => {
    const { o, dear, months } = await repricedBesidePaidMonth(10);
    const [, m2, end] = months;
    const rental = o.rentalIds[0];
    const { answer } = await swap(o.orderId, rental, dear.units[0]);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    const built = await extensionFor(await ctxOf(o.orderId), rental, new Date(Date.parse(end) + DAY));
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview.total).toBe(thb(500));
    const extended = await call("extend_rental", { p_order_id: o.orderId, p_rental_id: rental, p_request: built.request });
    expect(extended, JSON.stringify(extended)).toMatchObject({ ok: true });
    expect(billed(rental, m2, end)).toBe(thb(500) * daysBetween(m2, end));
  });

  it("Return early after the swap: month 2, not started, is credited whole (nothing billed for it), once", async () => {
    const { o, dear, months } = await repricedBesidePaidMonth(10);
    const [, m2, end] = months;
    const rental = o.rentalIds[0];
    const { answer } = await swap(o.orderId, rental, dear.units[0]);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    const built = await earlyReturnFor(await ctxOf(o.orderId), rental, nowSent(), "credit");
    if (!built.ok) throw new Error(JSON.stringify(built));
    const returned = await call("return_early", { p_order_id: o.orderId, p_rental_id: rental, p_request: built.request });
    expect(returned, JSON.stringify(returned)).toMatchObject({ ok: true });
    expect(billed(rental, m2, end)).toBe(0);
  });
});

describe("issue 143: other rentals on the re-price's difference", () => {
  it("two vehicles with a helmet each, paid, re-priced 10% down together, then the first swapped: the second vehicle and its helmet keep every line; the first's helmet is billed once", async () => {
    const a = await bikeAt(300);
    const b = await bikeAt(600);
    const helmetA = await helmetAt(50);
    const helmetB = await helmetAt(40);
    const dear = await bikeAt(500);
    const start = minutes(-60 - 10 * 24 * 60);
    const end = new Date(start.getTime() + 45 * DAY);
    const o = await book([
      { product: a.id, start, end },
      { product: helmetA, start, end, parent: 0 },
      { product: b.id, start, end },
      { product: helmetB, start, end, parent: 2 },
    ]);
    await payAll(o.orderId);
    await price(a.id, thb(270));
    await price(b.id, thb(540));
    await price(helmetA, thb(45));
    await price(helmetB, thb(36));
    await reprice(o.orderId);
    await pickUp(o.orderId);
    const ctx = await ctxOf(o.orderId);
    const rentalOf = (productId: string) => ctx.rentals.find((r) => r.product_id === productId)!.id;
    const [rA, rHA, rB, rHB] = [rentalOf(a.id), rentalOf(helmetA), rentalOf(b.id), rentalOf(helmetB)];
    const [m1, m2, last] = monthsOf(rA);
    const before = { b: billed(rB, m1, last), hb: billed(rHB, m1, last) };
    const { answer } = await swap(o.orderId, rA, dear.units[0]);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(billed(rB, m1, last)).toBe(before.b);
    expect(billed(rHB, m1, last)).toBe(before.hb);
    expect(billed(rB, m1, last)).toBe(thb(540) * 45);
    expect(billed(rA, m2, last)).toBe(thb(500) * daysBetween(m2, last));
    expect(billed(rHA, m2, last)).toBe(thb(45) * daysBetween(m2, last));
  });
});

describe("a later month that prices the same: what store_charges() does with a ฿0 difference (a pin)", () => {
  // Found on the stack, 15 Dec 2026: store_charges() takes a difference of 0
  // only as a flag-only or waiver record (no lines), so a swap's later month
  // that prices the same sends no ฿0 difference: since issue 265 it sends
  // the new bike's month and a difference taking back the old lines.
  it("store_charges() refuses a ฿0 difference that takes back a line and bills one of the same amount (invalid_charge, raised: nothing kept)", async () => {
    const old = await bikeAt(300);
    const start = minutes(-60);
    const o = await book([{ product: old.id, start, end: new Date(start.getTime() + 45 * DAY) }]);
    const [, m2, end] = monthsOf(o.rentalIds[0]);
    const line = (kind: string, amount: number) => ({
      rental: 0,
      kind,
      product_id: old.id,
      product_type: "vehicle",
      period_start: m2,
      period_end: end,
      quantity: 1,
      amount: String(amount),
      tax_rate_bp: null,
      tax_inclusive: true,
      tax_amount: "0",
      deposit: "0",
    });
    const amount = thb(300) * daysBetween(m2, end);
    const zero = {
      kind: "difference",
      priced_at: new Date().toISOString(),
      total: "0",
      tax_total: "0",
      deposit: "0",
      rate_groups: [],
      snapshot: { non_taxable: "0", totals: { total: "0", vat: "0" }, difference_of: [], quote: null },
      lines: [line("period", amount), line("credit", -amount)],
    };
    const run = sql(
      [
        "begin;",
        `select platform_private.store_charges('${shop.id}', '${o.orderId}', 'THB', '${JSON.stringify([zero])}'::jsonb, platform_private.order_rental_ids('${shop.id}', '${o.orderId}'), 1, true, array['period', 'difference']);`,
        `select count(*) from platform.order_charges where order_id = '${o.orderId}' and kind = 'difference' and total = 0;`,
        "rollback;",
      ].join("\n"),
    );
    expect(run.failed).toMatch(/invalid_charge/);
    expect(Number(sqlValue(`select count(*) from platform.order_charges where order_id = '${o.orderId}' and kind = 'difference';`))).toBe(0);
  });

  it("store_charges() takes a ฿0 period charge with a ฿0 period line, due at its start (issue 265's ฿0 month; rolled back)", async () => {
    const old = await bikeAt(300);
    const start = minutes(-60);
    const o = await book([{ product: old.id, start, end: new Date(start.getTime() + 45 * DAY) }]);
    const [, m2, end] = monthsOf(o.rentalIds[0]);
    const zero = {
      kind: "period",
      priced_at: new Date().toISOString(),
      due_at: m2,
      total: "0",
      tax_total: "0",
      deposit: "0",
      rate_groups: [],
      snapshot: { non_taxable: "0", totals: { total: "0", vat: "0" }, deposit: { amount: "0" } },
      lines: [
        {
          rental: 0,
          kind: "period",
          product_id: old.id,
          product_type: "vehicle",
          period_start: m2,
          period_end: end,
          quantity: 1,
          amount: "0",
          tax_rate_bp: null,
          tax_inclusive: true,
          tax_amount: "0",
          deposit: "0",
        },
      ],
    };
    const run = sql(
      [
        "begin;",
        `select platform_private.store_charges('${shop.id}', '${o.orderId}', 'THB', '${JSON.stringify([zero])}'::jsonb, platform_private.order_rental_ids('${shop.id}', '${o.orderId}'), 1, true, array['period', 'difference']);`,
        `select 'N:' || count(*) from platform.order_charges where order_id = '${o.orderId}' and kind = 'period' and total = 0;`,
        "rollback;",
      ].join("\n"),
    );
    expect(run.failed).toBe("");
    expect(run.out).toContain("N:1");
  });
});

// ---------------------------------------------------------------------------
// The reverse mix (Mark, 15 Dec 2026): until the next push to staging, main's
// deploys run this app against staging's swap_rental_unit() of
// 20261213000100. Each case sends the new app's request to that function's
// body, loaded under a test-only name in a transaction that is rolled back:
// it must bill right or be refused with nothing written, never be written
// wrong.

const PRIOR = fileURLToPath(
  new URL("../../../../supabase/migrations/20261213000100_platform_billed_period_batch.sql", import.meta.url),
);

/**
 * 20261213000100's swap_rental_unit(), as platform.swap_rental_unit_before_143.
 * Its body is checked to be the one this PR's migration replaces (its md5).
 * One word of one comment is changed (return_early() → "Return early"): the
 * tests' SQL caller refuses a dollar-quoted body that reads as a call of one
 * of the 14 price writers (packages/db/testing/sql-caller.mts).
 */
function priorFunction(): string {
  const text = readFileSync(PRIOR, "utf8").replace(/\r\n/g, "\n");
  const from = text.indexOf("create or replace function platform.swap_rental_unit(");
  const to = text.indexOf("$function$;", from) + "$function$;".length;
  const fn = text.slice(from, to);
  const body = fn.slice(fn.indexOf("$function$") + "$function$".length, fn.lastIndexOf("$function$"));
  expect(createHash("md5").update(body).digest("hex")).toBe("ee779bc21702d5631a7afe29bc92f6bd");
  const comment = "    -- As return_early() answers it:";
  expect(fn.split(comment)).toHaveLength(2);
  return fn
    .replace(comment, "    -- As Return early answers it:")
    .replace("create or replace function platform.swap_rental_unit(", "create function platform.swap_rental_unit_before_143(");
}

type Window = { rental: string; from: string; to: string };

/**
 * The new app's request sent to the prior function as the staff member, in
 * a transaction rolled back: its answer, how many charges it wrote, and what
 * each window bills just before the rollback.
 */
function againstPrior(
  orderId: string,
  rentalId: string,
  request: unknown,
  windows: Record<string, Window>,
  /** With it: the rental's period lines still billed from then (issue 265), as billedPeriodLines() reads them. */
  linesFrom?: string,
  /**
   * Send the request as the app built it. Without it, "pairs_first" (issue
   * 265) is left out: 20261213000100 does not list the key and refuses it
   * (invalid_request, raised) as it refuses any key it does not list; the
   * rest of the request is what these cases test.
   */
  asSent = false,
) {
  const sent = asSent ? request : { ...(request as Record<string, unknown>), pairs_first: undefined };
  const billedIn = (w: Window) =>
    `(select coalesce(sum(l.amount), 0) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.rental_id = '${w.rental}' and c.status <> 'void' and l.period_start >= '${w.from}' and l.period_start < '${w.to}')`;
  const counted = `(select count(*) from platform.order_charges where order_id = '${orderId}')`;
  const claims = JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" });
  const run = sql(
    [
      "begin;",
      priorFunction(),
      `create temporary table before_143 on commit drop as select ${counted} as n;`,
      `select set_config('request.jwt.claims', '${claims}', true);`,
      `create temporary table answer_143 on commit drop as select platform.swap_rental_unit_before_143('${shop.id}', '${orderId}', '${rentalId}', $req$${JSON.stringify(sent)}$req$::jsonb) as a;`,
      `select json_build_object('answer', (select a from answer_143), 'written', ${counted} - (select n from before_143), 'swap', (select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and kind = 'swap' and status <> 'void'), 'billed', json_build_object(${Object.entries(
        windows,
      )
        .map(([k, w]) => `'${k}', ${billedIn(w)}`)
        .join(", ")}), 'lines', ${
        linesFrom
          ? `(select coalesce(json_agg(json_build_object('product_id', l.product_id, 'amount', l.amount) order by l.period_start), '[]') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.rental_id = '${rentalId}' and l.kind = 'period' and l.closed_at is null and c.status <> 'void' and l.period_start >= '${linesFrom}' and not platform_private.line_taken_back(l.id))`
          : "'[]'::json"
      });`,
      "rollback;",
    ].join("\n"),
  );
  const last = run.out.split("\n").filter((l) => l.startsWith("{")).at(-1);
  return {
    failed: run.failed,
    result: last
      ? (JSON.parse(last) as {
          answer: { ok: boolean; reason?: string };
          written: number;
          swap: number;
          billed: Record<string, number>;
          lines: { product_id: string; amount: number }[];
        })
      : null,
  };
}

/** The new app's swap request, built as the dialog builds it. */
async function newRequest(orderId: string, rentalId: string, unitId: string) {
  const built = await swapFor(await ctxOf(orderId), rentalId, nowSent(), {
    unitId,
    option: "remainder",
    leftover: "credit",
    repair: false,
  });
  if (!built.ok) throw new Error(`swapFor: ${JSON.stringify(built)}`);
  return built.request;
}

/** Nothing of the call is left after the rollback. */
function untouched(orderId: string, before: ReturnType<typeof live>) {
  expect(live(orderId)).toEqual(before);
}

describe("the reverse mix: the new app's request against 20261213000100's swap_rental_unit()", () => {
  for (const daysAgo of [10, 9])
    it(`re-priced beside a paid month 2, the difference with no money (swap on day ${daysAgo + 1}): refused, charges_changed, nothing written`, async () => {
      const { o, dear } = await repricedBesidePaidMonth(daysAgo);
      const before = live(o.orderId);
      const { failed, result } = againstPrior(o.orderId, o.rentalIds[0], await newRequest(o.orderId, o.rentalIds[0], dear.units[0]), {});
      expect(failed).toBe("");
      expect(result?.answer).toEqual({ ok: false, reason: "charges_changed" });
      expect(result?.written).toBe(0);
      untouched(o.orderId, before);
    });

  it("the difference with money (re-priced up, paid again): bills right, month 2 the new bike's once and month 1 the ฿330 less the swap's credit", async () => {
    const { o, dear, months } = await repricedBesidePaidMonth(10, { raise: true });
    const [m1, m2, end] = months;
    const rental = o.rentalIds[0];
    const before = live(o.orderId);
    const { failed, result } = againstPrior(o.orderId, rental, await newRequest(o.orderId, rental, dear.units[0]), {
      m1: { rental, from: m1, to: m2 },
      m2: { rental, from: m2, to: end },
    });
    expect(failed).toBe("");
    expect(result?.answer, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(result?.billed.m2).toBe(thb(500) * daysBetween(m2, end));
    expect(result?.billed.m1).toBe(thb(330) * daysBetween(m1, m2) + (result?.swap ?? NaN));
    untouched(o.orderId, before);
  });

  it("75 days, only the booking charge paid, re-priced (one difference with no money): refused, charges_changed, nothing written", async () => {
    const old = await bikeAt(300);
    const dear = await bikeAt(500);
    const start = minutes(-60 - 10 * 24 * 60);
    const o = await book([{ product: old.id, start, end: new Date(start.getTime() + 75 * DAY) }]);
    await pay(o.orderId, live(o.orderId)[0].total);
    await price(old.id, thb(270));
    await reprice(o.orderId);
    await pickUp(o.orderId);
    const before = live(o.orderId);
    const { failed, result } = againstPrior(o.orderId, o.rentalIds[0], await newRequest(o.orderId, o.rentalIds[0], dear.units[0]), {});
    expect(failed).toBe("");
    expect(result?.answer).toEqual({ ok: false, reason: "charges_changed" });
    expect(result?.written).toBe(0);
    untouched(o.orderId, before);
  });

  it("a second swap after a paid month 2: refused, charges_changed, nothing written", async () => {
    const old = await bikeAt(300);
    const dear = await bikeAt(500);
    const mid = await bikeAt(400);
    const start = minutes(-60 - 10 * 24 * 60);
    const o = await book([{ product: old.id, start, end: new Date(start.getTime() + 45 * DAY) }]);
    const rental = o.rentalIds[0];
    await payAll(o.orderId);
    await pickUp(o.orderId);
    const first = await swap(o.orderId, rental, dear.units[0]);
    expect(first.answer, JSON.stringify(first.answer)).toMatchObject({ ok: true });
    const before = live(o.orderId);
    const { failed, result } = againstPrior(o.orderId, rental, await newRequest(o.orderId, rental, mid.units[0]), {});
    expect(failed).toBe("");
    expect(result?.answer).toEqual({ ok: false, reason: "charges_changed" });
    expect(result?.written).toBe(0);
    untouched(o.orderId, before);
  });

  for (const withMoney of [false, true])
    it(`two vehicles with a helmet each, re-priced together, the difference ${withMoney ? "with money (re-priced up, paid again): bills right, the second vehicle and its helmet untouched" : "with no money: refused, charges_changed, nothing written"}`, async () => {
      const a = await bikeAt(300);
      const b = await bikeAt(600);
      const helmetA = await helmetAt(50);
      const helmetB = await helmetAt(40);
      const dear = await bikeAt(500);
      const start = minutes(-60 - 10 * 24 * 60);
      const end = new Date(start.getTime() + 45 * DAY);
      const o = await book([
        { product: a.id, start, end },
        { product: helmetA, start, end, parent: 0 },
        { product: b.id, start, end },
        { product: helmetB, start, end, parent: 2 },
      ]);
      await payAll(o.orderId);
      // 10% up (then paid again: money on the difference) or 10% down.
      const [pa, pb, pha, phb] = withMoney ? [330, 660, 55, 44] : [270, 540, 45, 36];
      await price(a.id, thb(pa));
      await price(b.id, thb(pb));
      await price(helmetA, thb(pha));
      await price(helmetB, thb(phb));
      await reprice(o.orderId);
      if (withMoney) await payAll(o.orderId);
      await pickUp(o.orderId);
      const ctx = await ctxOf(o.orderId);
      const rentalOf = (productId: string) => ctx.rentals.find((r) => r.product_id === productId)!.id;
      const [rA, rHA, rB, rHB] = [rentalOf(a.id), rentalOf(helmetA), rentalOf(b.id), rentalOf(helmetB)];
      const [m1, m2, last] = monthsOf(rA);
      const before = live(o.orderId);
      const { failed, result } = againstPrior(o.orderId, rA, await newRequest(o.orderId, rA, dear.units[0]), {
        a2: { rental: rA, from: m2, to: last },
        ha2: { rental: rHA, from: m2, to: last },
        b: { rental: rB, from: m1, to: last },
        hb: { rental: rHB, from: m1, to: last },
      });
      expect(failed).toBe("");
      if (!withMoney) {
        expect(result?.answer).toEqual({ ok: false, reason: "charges_changed" });
        expect(result?.written).toBe(0);
      } else {
        expect(result?.answer, JSON.stringify(result)).toMatchObject({ ok: true });
        expect(result?.billed.a2).toBe(thb(500) * daysBetween(m2, last));
        expect(result?.billed.ha2).toBe(thb(55) * daysBetween(m2, last));
        expect(result?.billed.b).toBe(thb(660) * 45);
        expect(result?.billed.hb).toBe(thb(44) * 45);
      }
      untouched(o.orderId, before);
    });

  for (const paid of [false, true])
    it(`an ordinary swap of a 45-day rental (month 2 ${paid ? "paid" : "unpaid"}): bills right, month 2 the new bike's once`, async () => {
      const old = await bikeAt(300);
      const dear = await bikeAt(500);
      const start = minutes(-60 - 10 * 24 * 60);
      const o = await book([{ product: old.id, start, end: new Date(start.getTime() + 45 * DAY) }]);
      const rental = o.rentalIds[0];
      if (paid) await payAll(o.orderId);
      await pickUp(o.orderId);
      const [m1, m2, end] = monthsOf(rental);
      const before = live(o.orderId);
      const { failed, result } = againstPrior(o.orderId, rental, await newRequest(o.orderId, rental, dear.units[0]), {
        m1: { rental, from: m1, to: m2 },
        m2: { rental, from: m2, to: end },
      });
      expect(failed).toBe("");
      expect(result?.answer, JSON.stringify(result)).toMatchObject({ ok: true });
      expect(result?.billed.m2).toBe(thb(500) * daysBetween(m2, end));
      expect(result?.billed.m1).toBe(thb(300) * daysBetween(m1, m2) + (result?.swap ?? NaN));
      untouched(o.orderId, before);
    });

  it("a vehicle priced by the month, re-priced beside a paid month 2 (the difference with no money): refused, charges_changed, nothing written", async () => {
    const old = await vehicle(shop, 1);
    const dear = await vehicle(shop, 1);
    await price(old.id, thb(9_000), "month");
    await price(dear.id, thb(15_000), "month");
    const start = minutes(-60 - 10 * 24 * 60);
    const o = await book([{ product: old.id, start, end: new Date(start.getTime() + 45 * DAY) }]);
    await payAll(o.orderId);
    await price(old.id, thb(8_100), "month");
    await reprice(o.orderId);
    await pickUp(o.orderId);
    const before = live(o.orderId);
    const { failed, result } = againstPrior(o.orderId, o.rentalIds[0], await newRequest(o.orderId, o.rentalIds[0], dear.units[0]), {});
    expect(failed).toBe("");
    expect(result?.answer).toEqual({ ok: false, reason: "charges_changed" });
    expect(result?.written).toBe(0);
    untouched(o.orderId, before);
  });
});

// Issue 265: the new app's mixed request (a later month that prices the
// same, sent as its period charge and a take-back) against staging's
// function. Confirm always sends priced_at, which 20261213000100 does not
// know: refused, nothing written. Without it (the shape alone), it bills
// right, with a line of the new bike in the month that prices the same.

const BANGKOK = 7 * 3_600_000;
const dateIn = (at: string | Date, days = 0) =>
  new Date(new Date(at).getTime() + BANGKOK + days * DAY).toISOString().slice(0, 10);

async function seasonOn(productId: string, bp: number, from: string, to: string) {
  const { error } = await shop.members.owner.db.rpc("save_price_rule", {
    p_tenant_id: shop.id,
    p_rule: { name: name("Season"), starts_on: from, ends_on: to, repeats_yearly: false, adjust_bp: bp, product_ids: [productId] } as never,
  });
  if (error) throw new Error(error.message);
}

/** 75 days at ฿300, paid, picked up 10 days ago; the new bike ฿375, −20% over month 3 (฿300: the same). */
async function sameMonth3() {
  const old = await bikeAt(300);
  const fresh = await bikeAt(375);
  const start = minutes(-60 - 10 * 24 * 60);
  const o = await book([{ product: old.id, start, end: new Date(start.getTime() + 75 * DAY) }]);
  const rental = o.rentalIds[0];
  const months = monthsOf(rental);
  await seasonOn(fresh.id, -2000, dateIn(months[2]), dateIn(months[3], -1));
  await payAll(o.orderId);
  await pickUp(o.orderId);
  return { o, rental, fresh, months };
}

describe("the reverse mix, issue 265: month 2 dearer, month 3 the same, against 20261213000100's swap_rental_unit()", () => {
  it("without priced_at and \"pairs_first\" (the shape alone): bills right, month 3 the new bike's own line", async () => {
    const { o, rental, fresh, months } = await sameMonth3();
    const [, m2, m3, end] = months;
    const before = live(o.orderId);
    const shape = { ...((await newRequest(o.orderId, rental, fresh.units[0])) as Record<string, unknown>) };
    delete shape.pairs_first;
    const { failed, result } = againstPrior(
      o.orderId,
      rental,
      shape,
      { m2: { rental, from: m2, to: m3 }, m3: { rental, from: m3, to: end } },
      m3,
    );
    expect(failed).toBe("");
    expect(result?.answer, JSON.stringify(result)).toMatchObject({ ok: true });
    expect(result?.billed).toEqual({ m2: thb(375) * daysBetween(m2, m3), m3: thb(300) * daysBetween(m3, end) });
    expect(result?.lines).toEqual([{ product_id: fresh.id, amount: thb(300) * daysBetween(m3, end) }]);
    untouched(o.orderId, before);
  });

  it("as the app builds it, with \"pairs_first\" (a key 20261213000100 does not know): refused (invalid_request, raised), nothing written", async () => {
    const { o, rental, fresh } = await sameMonth3();
    const before = live(o.orderId);
    const request = (await newRequest(o.orderId, rental, fresh.units[0])) as Record<string, unknown>;
    const { failed } = againstPrior(o.orderId, rental, request, {}, undefined, true);
    expect("pairs_first" in request).toBe(true);
    expect(failed).toMatch(/invalid_request/);
    untouched(o.orderId, before);
  });

  it("with priced_at, as Confirm sends it: refused (invalid_request, raised), nothing written", async () => {
    const { o, rental, fresh } = await sameMonth3();
    const before = live(o.orderId);
    const request = { ...(await newRequest(o.orderId, rental, fresh.units[0])), priced_at: new Date().toISOString() };
    const { failed } = againstPrior(o.orderId, rental, request, {});
    expect(failed).toMatch(/invalid_request/);
    untouched(o.orderId, before);
  });
});
