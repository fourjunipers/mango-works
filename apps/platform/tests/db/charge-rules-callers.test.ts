/**
 * Charge rules, stage CR3: the callers (docs/platform/charge-rules-plan.md
 * §2.2, §4.1, §4.3, §4.5, §7.4, §9 row CR3). End to end on the local stack:
 * each builder in lib/order-changes.ts and lib/staff-booking.ts makes its
 * request from real rows, the order function stores it, and the stored
 * money is what the plan's tables say.
 *
 *   - new bookings priced with the shop's rules, every later pricing with
 *     the order's (fixed when it was made, whatever the shop changes later);
 *   - the late charge: the grace at each boundary, the hourly part-day, the
 *     extras following their vehicle (decision I), the booking's discount
 *     carried exactly as Extend carries it (decision B), a free booking
 *     staying free (decision H), every ฿0 a waiver with a reason (decision
 *     E), the override as a price change;
 *   - the two interim problems CR2's gate is for (PROGRESS, CR2 note 8):
 *     staff without the change-price permission returning a price-changed
 *     rental late, and an owner's late line dropping the discount.
 *
 * Shop: Bangkok (UTC+7, no daylight saving). Amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  changeContext,
  earlyReturnFor,
  editReturnFor,
  extensionFor,
  lateChargeFor,
  repriceBooking,
  returnFor,
  swapFor,
  type ChangeContext,
} from "@/lib/order-changes";
import { nowSent } from "@/lib/order-change-rules";
import {
  bookAsStaff,
  planStaffBooking,
  reserveAsStaff,
  type StaffBooking,
  type StaffDb,
} from "@/lib/staff-booking";
import { createTenant, deleteTenant, randomDayAhead, sql, type TestTenant } from "./helpers";
import { customer, name, vehicle } from "./order-status";

vi.setConfig({ testTimeout: 90_000 });

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const BANGKOK = 7 * HOUR;
const thb = (baht: number) => baht * 100;

let shop: TestTenant;
/** ฿300 a day (฿300 × days, 1 to 30), ฿50 an hour. */
let bike: { id: string; units: string[] };
/** ฿20 a day, no hourly price. */
let helmet: string;

type Member = "owner" | "staff";
const db = (who: Member) => shop.members[who].db;

beforeAll(async () => {
  shop = await createTenant("cr3callers", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  bike = await vehicle(shop, 60);
  const priced = await db("owner").rpc("save_product_pricing", {
    p_product_id: bike.id,
    p_settings: {
      pricing_method: "tiered",
      own_list: {
        hourly: thb(50),
        days: Array.from({ length: 30 }, (_, i) => ({
          day: i + 1,
          value: thb(300) * (i + 1),
          source: "manual",
        })),
      },
    } as never,
  });
  if (priced.error) throw new Error(priced.error.message);
  const made = await db("owner").rpc("create_general_product", {
    p_tenant_id: shop.id,
    p_type: "gear",
    p_name: name("Helmet"),
    p_track_units: false,
    p_quantities: [{ location_id: shop.locationId, quantity: 200 }],
  } as never);
  if (made.error) throw new Error(made.error.message);
  helmet = made.data as unknown as string;
  const helmetPriced = await db("owner").rpc("save_product_pricing", {
    p_product_id: helmet,
    p_settings: { pricing_method: "per_period", price_amount: thb(20), price_period: "day" } as never,
  });
  if (helmetPriced.error) throw new Error(helmetPriced.error.message);
}, 120_000);
afterAll(async () => deleteTenant(shop));

function run(statement: string) {
  const done = sql(statement);
  if (done.failed) throw new Error(done.failed);
  return done.out;
}

/** The shop's settings, written straight (save_order_settings() has its own tests in CR2). */
function setShop(values: {
  grace?: number;
  dayCounting?: "periods_24h" | "calendar_days";
  lateHourly?: boolean;
  changePrice?: boolean;
  waive?: boolean;
}) {
  const tenant: string[] = [];
  if (values.grace !== undefined) tenant.push(`late_return_grace_minutes = ${values.grace}`);
  if (values.changePrice !== undefined) tenant.push(`staff_can_change_price = ${values.changePrice}`);
  if (values.waive !== undefined) tenant.push(`staff_can_waive_late_charge = ${values.waive}`);
  if (tenant.length > 0)
    run(`update platform.tenants set ${tenant.join(", ")} where id = '${shop.id}';`);
  if (values.dayCounting !== undefined || values.lateHourly !== undefined) {
    run(`
      insert into platform.pricing_settings (tenant_id, currency, day_counting, late_hourly)
      values ('${shop.id}', 'THB', '${values.dayCounting ?? "periods_24h"}', ${values.lateHourly ?? false})
      on conflict (tenant_id) do update
      set day_counting = coalesce(${values.dayCounting === undefined ? "null" : `'${values.dayCounting}'`}, platform.pricing_settings.day_counting),
          late_hourly = coalesce(${values.lateHourly === undefined ? "null" : values.lateHourly}, platform.pricing_settings.late_hourly);`);
  }
}

beforeEach(() => {
  setShop({
    grace: 0,
    dayCounting: "periods_24h",
    lateHourly: false,
    changePrice: true,
    waive: true,
  });
  run(`
    insert into platform.pricing_settings (tenant_id, currency, deposit_mode)
    values ('${shop.id}', 'THB', 'none')
    on conflict (tenant_id) do update set deposit_mode = 'none';`);
  run(`update platform.tenants set staff_can_edit_return_time = true where id = '${shop.id}';`);
});

type Line = { product: string; start: Date; end: Date; quantity?: number; parent?: number };

/** An order at the counter, priced and stored as New order does. */
async function book(
  lines: Line[],
  more: {
    by?: Member;
    discountBp?: number;
    discountAmount?: number;
    priceChange?: number;
  } = {},
) {
  const booking: StaffBooking = {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    lines: lines.map((l) => ({
      productId: l.product,
      start: l.start,
      end: l.end,
      quantity: l.quantity ?? 1,
      ...(l.parent === undefined ? {} : { parent: l.parent }),
    })),
    ...(more.discountBp || more.discountAmount
      ? {
          discounts: [
            {
              id: "staff",
              source: "staff" as const,
              lines: ["0"],
              ...(more.discountBp
                ? { percentBp: more.discountBp }
                : { amount: BigInt(more.discountAmount!) }),
            },
          ],
        }
      : {}),
    ...(more.priceChange !== undefined
      ? { priceChanges: [{ line: 0, amount: BigInt(more.priceChange), reason: "Regular" }] }
      : {}),
    idempotencyKey: randomUUID(),
  };
  const answer = await bookAsStaff(db(more.by ?? "owner") as unknown as StaffDb, shop.id, booking);
  if (!answer.ok) throw new Error(`book: ${JSON.stringify(answer)}`);
  return {
    orderId: answer.booking_id,
    rentalIds: answer.lines.flatMap((l) => l.rental_ids),
  };
}

async function ctxOf(orderId: string, who: Member = "staff"): Promise<ChangeContext> {
  const ctx = await changeContext(db(who) as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}

async function call(fn: string, args: Record<string, unknown>, who: Member = "staff") {
  const { data, error } = await db(who).rpc(fn as never, { p_tenant_id: shop.id, ...args } as never);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as unknown as { ok: boolean; reason?: string } & Record<string, unknown>;
}

async function pay(orderId: string, amount: number) {
  const done = await call(
    "record_payment",
    {
      p_payment: {
        order_id: orderId,
        amount,
        method: "cash",
        kind: "payment",
        idempotency_key: randomUUID(),
      },
    },
    "owner",
  );
  expect(done, "payment").toMatchObject({ ok: true });
}

/** Picked up, as if at the booked start. */
async function pickUp(orderId: string) {
  const picked = await call("pick_up", { p_order_id: orderId }, "owner");
  expect(picked, `pick up ${JSON.stringify(picked)}`).toMatchObject({ ok: true });
  run(`update platform.rentals set picked_up_at = starts_at where order_id = '${orderId}';`);
}

type ChargeRow = { id: string; kind: string; status: string; total: number; snapshot: Record<string, unknown> };
function charges(orderId: string): ChargeRow[] {
  return JSON.parse(
    run(
      `select coalesce(json_agg(json_build_object('id', id, 'kind', kind, 'status', status, 'total', total, 'snapshot', snapshot) order by seq), '[]') from platform.order_charges where order_id = '${orderId}';`,
    ),
  ) as ChargeRow[];
}
const live = (orderId: string) => charges(orderId).filter((c) => c.status !== "void");
const lateTotal = (orderId: string) =>
  live(orderId)
    .filter((c) => c.kind === "late_return" || c.kind === "difference")
    .reduce((sum, c) => sum + Number(c.total), 0);
const lateCharge = (orderId: string) => live(orderId).find((c) => c.kind === "late_return");

/** The return's audit event (the latest of `action`). */
function lastEvent(orderId: string, action: "return" | "edit_return_time") {
  return JSON.parse(
    run(
      `select after::text from platform.audit_events where entity_id = '${orderId}' and action = '${action}' order by at desc, id desc limit 1;`,
    ),
  ) as Record<string, unknown>;
}

/**
 * A booking of `days` days whose end was `late` ms before a return a minute
 * ago: the pickup, the booked end and the return, from one reading of the
 * clock.
 */
function lateTimes(late: number, days = 2) {
  const back = Date.now() - MIN;
  const end = back - late;
  return { start: new Date(end - days * DAY), end: new Date(end), back: new Date(back) };
}

/** 00:00 in Bangkok at or before `t`. */
const bangkokMidnight = (t: number) => Math.floor((t + BANGKOK) / DAY) * DAY - BANGKOK;

/** 00:00 on 31 January 2029 in Bangkok: the fixed-date case's pickup day. */
const FROM_31_JANUARY = Date.UTC(2029, 0, 31) - BANGKOK;
/**
 * The fixed-date case holds its unit for 39 days and 10 hours from
 * FROM_31_JANUARY; no random booking here runs longer than 40 days. A random
 * day within 45 days of it either way is moved 90 days on (outside the
 * window), never drawn again, so TEST_START_DAY still repeats a run. So a
 * random booking can never take the fixed case's unit: CI once failed with
 * unit_taken when one did (docs/PROGRESS.md, Neon step 5.1).
 */
const FIXED_CLEAR = 45 * DAY;

/** A day well ahead at 00:00 Bangkok (a random one, so tests never clash for bikes). */
function aheadMidnight() {
  const midnight = bangkokMidnight(randomDayAhead());
  return Math.abs(midnight - FROM_31_JANUARY) < FIXED_CLEAR ? midnight + 2 * FIXED_CLEAR : midnight;
}

/** Return at `back` through the Return dialog's builder, as `who`; the answer and what was sent. */
async function returnAt(
  orderId: string,
  rentalId: string,
  back: Date,
  who: Member = "staff",
  more: { waive?: string; override?: { amount: number; reason: string } } = {},
) {
  const built = await returnFor(
    await ctxOf(orderId, who),
    rentalId,
    back,
    more.waive ?? null,
    // A return dated earlier than two minutes ago needs a reason.
    "Back earlier",
    new Date(),
    more.override ?? null,
  );
  if (!built.ok) return { built, answer: null };
  const answer = await call(
    "return_rental",
    { p_order_id: orderId, p_rental_id: rentalId, p_request: built.request },
    who,
  );
  return { built, answer };
}

async function editReturnAt(
  orderId: string,
  rentalId: string,
  back: Date,
  who: Member = "staff",
  more: { waive?: string; override?: { amount: number; reason: string } } = {},
) {
  const built = await editReturnFor(
    await ctxOf(orderId, who),
    rentalId,
    back,
    "Corrected",
    more.waive ?? null,
    more.override ?? null,
  );
  if (!built.ok) return { built, answer: null };
  const answer = await call(
    "edit_return_time",
    { p_order_id: orderId, p_rental_id: rentalId, p_request: built.request },
    who,
  );
  return { built, answer };
}

// ---------------------------------------------------------------------------

describe("new bookings are priced with the shop's rules (§2.2, §7.3)", () => {
  it("calendar days: Mon 18:00 → Tue 09:00 is 2 days, ฿600, and the order keeps the shop's rules", async () => {
    setShop({ dayCounting: "calendar_days", grace: 30, lateHourly: true });
    const midnight = aheadMidnight();
    const start = new Date(midnight + 18 * HOUR);
    const end = new Date(midnight + DAY + 9 * HOUR);
    const o = await book([{ product: bike.id, start, end }]);
    expect(charges(o.orderId).map((c) => [c.kind, c.total])).toEqual([["booking", thb(600)]]);
    expect(
      JSON.parse(run(`select charge_rules::text from platform.orders where id = '${o.orderId}';`)),
    ).toEqual({ version: 1, day_counting: "calendar_days", grace_minutes: 30, late_hourly: true });
  });

  it("a settings change between the price and the save: charge_rules_changed, and the booking priced again goes through", async () => {
    const midnight = aheadMidnight();
    const booking: StaffBooking = {
      channel: "walk_in",
      locationId: shop.locationId,
      customerId: await customer(shop),
      lines: [
        { productId: bike.id, start: new Date(midnight + 18 * HOUR), end: new Date(midnight + DAY + 9 * HOUR), quantity: 1 },
      ],
    };
    const plan = await planStaffBooking(db("staff") as unknown as StaffDb, shop.id, booking);
    if (!plan.ok) throw new Error(JSON.stringify(plan));
    expect(plan.quote.totals.total).toBe(BigInt(thb(300)));
    setShop({ dayCounting: "calendar_days" });
    const stale = await reserveAsStaff(db("staff") as unknown as StaffDb, shop.id, {
      ...booking,
      lines: [{ ...booking.lines[0], locationId: shop.locationId }],
      charges: plan.charges,
      idempotencyKey: randomUUID(),
    });
    expect(stale).toMatchObject({ ok: false, reason: "charge_rules_changed" });
    const again = await bookAsStaff(db("staff") as unknown as StaffDb, shop.id, {
      ...booking,
      idempotencyKey: randomUUID(),
    });
    if (!again.ok) throw new Error(JSON.stringify(again));
    expect(charges(again.booking_id).map((c) => c.total)).toEqual([thb(600)]);
  });
});

describe("every later pricing uses the order's rules, whatever the shop's are now (§7.1)", () => {
  it("made on calendar days, extended after the shop went back to 24-hour periods: priced by calendar days", async () => {
    setShop({ dayCounting: "calendar_days" });
    const midnight = aheadMidnight();
    const start = new Date(midnight + 18 * HOUR);
    const end = new Date(midnight + DAY + 9 * HOUR);
    const o = await book([{ product: bike.id, start, end }]);
    setShop({ dayCounting: "periods_24h" });
    // Mon 18:00 → Wed 09:00 is 3 calendar days (฿900): ฿300 more. On 24-hour
    // periods it would be 2 days, nothing more.
    const built = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(midnight + 2 * DAY + 9 * HOUR));
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview.total).toBe(thb(300));
    const answer = await call("extend_rental", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: built.request,
    });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  });

  it("made with no grace, returned after the shop set a 60-minute grace: late by the order's grace", async () => {
    const t = lateTimes(30 * MIN);
    const o = await book([{ product: bike.id, start: t.start, end: t.end }]);
    await pickUp(o.orderId);
    setShop({ grace: 60 });
    const { built, answer } = await returnAt(o.orderId, o.rentalIds[0], t.back);
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview.late).toBe(true);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)?.total).toBe(thb(300));
  });

  // The month after a start date the next month lacks ends on that month's
  // last day (addWallMonths(), owner decision, 15 Nov 2026): from 31 Jan it
  // is 28 Feb, not 3 Mar. The random case below once expected the overflow
  // (Date.UTC(year, month + 1, 31)), so it failed on the 56 start days in
  // 3,000 whose next month is shorter; the fixed case holds that date.
  const laterMonths = (
    title: string,
    startMidnight: () => number,
    expected?: string,
  ) =>
    it(title, async () => {
      setShop({ dayCounting: "calendar_days" });
      // 25 calendar days from 10:00 on a day ahead, extended to 40 days: the
      // months run from 00:00 on the pickup date (decision D, §5.3).
      const midnight = startMidnight();
      const start = new Date(midnight + 10 * HOUR);
      const end = new Date(midnight + 24 * DAY + 10 * HOUR);
      const o = await book([{ product: bike.id, start, end }]);
      const built = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(midnight + 39 * DAY + 10 * HOUR));
      if (!built.ok) throw new Error(JSON.stringify(built));
      const wall = new Date(midnight + BANGKOK);
      // The same date next month, or that month's last day when it is shorter.
      const lastDay = new Date(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth() + 2, 0)).getUTCDate();
      const monthOn =
        Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth() + 1, Math.min(wall.getUTCDate(), lastDay)) - BANGKOK;
      if (expected) expect(new Date(monthOn).toISOString()).toBe(expected);
      expect(built.request.charges.map((c) => c.due_at)).toEqual([
        end.toISOString(),
        new Date(monthOn).toISOString(),
      ]);
      const answer = await call("extend_rental", {
        p_order_id: o.orderId,
        p_rental_id: o.rentalIds[0],
        p_request: built.request,
      });
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    });
  laterMonths(
    "a long rental's later months on calendar days: cut at 00:00 on the date a month after the pickup date",
    aheadMidnight,
  );
  laterMonths(
    "the same from 31 January: the month ends at 00:00 on 28 February, the month's last day (never 3 March)",
    () => FROM_31_JANUARY,
    // 28 Feb 2029 00:00 in Bangkok.
    "2029-02-27T17:00:00.000Z",
  );
});

describe("late returns by the order's rules: the grace, the hourly part-day, the extras (§4.3, decisions F, G, I)", () => {
  it("24-hour periods, grace 60, back one day and 30 minutes late (Thu 10:30): one day, ฿300", async () => {
    setShop({ grace: 60 });
    const t = lateTimes(DAY + 30 * MIN);
    const o = await book([{ product: bike.id, start: t.start, end: t.end }]);
    await pickUp(o.orderId);
    const { built, answer } = await returnAt(o.orderId, o.rentalIds[0], t.back);
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview.amount).toBe(thb(300));
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)?.total).toBe(thb(300));
  });

  it("hourly late on, three hours late (D4): ฿150, not a day", async () => {
    setShop({ lateHourly: true });
    const t = lateTimes(3 * HOUR);
    const o = await book([{ product: bike.id, start: t.start, end: t.end }]);
    await pickUp(o.orderId);
    const { answer } = await returnAt(o.orderId, o.rentalIds[0], t.back);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)?.total).toBe(thb(150));
  });

  it("grace 60 and hourly late on, back a day and two hours late (Thu 12:00): ฿300 + 2 hours = ฿400", async () => {
    setShop({ grace: 60, lateHourly: true });
    const t = lateTimes(DAY + 2 * HOUR);
    const o = await book([{ product: bike.id, start: t.start, end: t.end }]);
    await pickUp(o.orderId);
    const { answer } = await returnAt(o.orderId, o.rentalIds[0], t.back);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)?.total).toBe(thb(400));
  });

  it("grace 60, back 20 minutes after the booked end: not late, no charge", async () => {
    setShop({ grace: 60 });
    const t = lateTimes(20 * MIN);
    const o = await book([{ product: bike.id, start: t.start, end: t.end }]);
    await pickUp(o.orderId);
    const { built, answer } = await returnAt(o.orderId, o.rentalIds[0], t.back);
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview.late).toBe(false);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)).toBeUndefined();
  });

  it("24-hour periods, booked to mid-period (decision G): due Tue 16:00, paid to Wed 10:00, back Wed 09:00 is late with nothing to pay", async () => {
    // Picked up 31 hours before the booked end (2 days, paid to 48 hours),
    // back 16 hours after it: still inside the second day.
    const back = Date.now() - MIN;
    const end = back - 16 * HOUR;
    const o = await book([{ product: bike.id, start: new Date(end - 31 * HOUR), end: new Date(end) }]);
    expect(charges(o.orderId)[0].total).toBe(thb(600));
    await pickUp(o.orderId);
    const { built, answer } = await returnAt(o.orderId, o.rentalIds[0], new Date(back));
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.request).toMatchObject({ no_late_charge: true });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)).toBeUndefined();
  });

  it("decision I: a helmet from Tue 15:00 snaps with its bike to Thu 10:00 (grace 60, back Thu 10:30): ฿300 + ฿20", async () => {
    setShop({ grace: 60 });
    const t = lateTimes(DAY + 30 * MIN);
    const o = await book([
      { product: bike.id, start: t.start, end: t.end },
      { product: helmet, start: new Date(t.start.getTime() + DAY + 5 * HOUR), end: t.end, parent: 0 },
    ]);
    await pickUp(o.orderId);
    const { built, answer } = await returnAt(o.orderId, o.rentalIds[0], t.back);
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)?.total).toBe(thb(320));
  });

  it("calendar days, grace 60: due Wed 10:00 (฿900), back Thu 00:30 is within the grace after midnight: nothing to pay", async () => {
    setShop({ dayCounting: "calendar_days", grace: 60 });
    const midnight = bangkokMidnight(Date.now() - 31 * MIN);
    const back = new Date(midnight + 30 * MIN);
    const end = new Date(midnight - 14 * HOUR);
    const start = new Date(end.getTime() - 2 * DAY);
    const o = await book([{ product: bike.id, start, end }]);
    expect(charges(o.orderId)[0].total).toBe(thb(900));
    await pickUp(o.orderId);
    const { built, answer } = await returnAt(o.orderId, o.rentalIds[0], back);
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview).toMatchObject({ late: true, amount: 0 });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)).toBeUndefined();
    expect(lastEvent(o.orderId, "return")).toMatchObject({ late: true, with_money: false });
  });
});

describe("decision B: the late charge carries the booking's discount as Extend does (§4.1 step 4, §4.5)", () => {
  it("20% off the booking (฿600 → ฿480): one day late is ฿240", async () => {
    const t = lateTimes(30 * MIN);
    const o = await book([{ product: bike.id, start: t.start, end: t.end }], { discountBp: 2000 });
    expect(charges(o.orderId)[0].total).toBe(thb(480));
    await pickUp(o.orderId);
    const { answer } = await returnAt(o.orderId, o.rentalIds[0], t.back);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)?.total).toBe(thb(240));
  });

  it("the same with hourly late on, three hours late: ฿150 × 80% = ฿120", async () => {
    setShop({ lateHourly: true });
    const t = lateTimes(3 * HOUR);
    const o = await book([{ product: bike.id, start: t.start, end: t.end }], { discountBp: 2000 });
    await pickUp(o.orderId);
    const { answer } = await returnAt(o.orderId, o.rentalIds[0], t.back);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)?.total).toBe(thb(120));
  });

  it("the ratio is the vehicle line's only: the helmet's late day stays ฿20 (bike ฿240 + ฿20)", async () => {
    const t = lateTimes(30 * MIN);
    const o = await book(
      [
        { product: bike.id, start: t.start, end: t.end },
        { product: helmet, start: t.start, end: t.end, parent: 0 },
      ],
      { discountBp: 2000 },
    );
    await pickUp(o.orderId);
    const { answer } = await returnAt(o.orderId, o.rentalIds[0], t.back);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)?.total).toBe(thb(260));
  });

  it("no discount: the late day is ฿300, as before", async () => {
    const t = lateTimes(30 * MIN);
    const o = await book([{ product: bike.id, start: t.start, end: t.end }]);
    await pickUp(o.orderId);
    const { answer } = await returnAt(o.orderId, o.rentalIds[0], t.back);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)?.total).toBe(thb(300));
  });

  it("a booking that charged ฿0 (100% off) carries nothing: the late day is full price, ฿300", async () => {
    const t = lateTimes(30 * MIN);
    const o = await book([{ product: bike.id, start: t.start, end: t.end }], { discountBp: 10000 });
    expect(charges(o.orderId)[0].total).toBe(0);
    await pickUp(o.orderId);
    const { answer } = await returnAt(o.orderId, o.rentalIds[0], t.back);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)?.total).toBe(thb(300));
  });

  it("a ratio that rounds the late charge to ฿0 sends no_late_charge (฿6,000 taken to 1 satang: a day is 0.05 satang)", async () => {
    const t = lateTimes(30 * MIN, 20);
    const o = await book([{ product: bike.id, start: t.start, end: t.end }], {
      discountAmount: thb(6000) - 1,
    });
    expect(charges(o.orderId)[0].total).toBe(1);
    await pickUp(o.orderId);
    const { built, answer } = await returnAt(o.orderId, o.rentalIds[0], t.back);
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.request).toMatchObject({ no_late_charge: true });
    expect(built.request).not.toHaveProperty("free_booking");
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)).toBeUndefined();
  });

  describe("a staff price change in force (CR2's gate: ฿600 changed to ฿450 by the owner)", () => {
    async function changed(late = 30 * MIN) {
      const t = lateTimes(late);
      const o = await book([{ product: bike.id, start: t.start, end: t.end }], { priceChange: thb(450) });
      expect(charges(o.orderId)[0].total).toBe(thb(450));
      await pickUp(o.orderId);
      return { o, t };
    }

    it("the owner's late day carries the change: ฿225, not ฿300 (and not ฿168.75 with the ratio on top)", async () => {
      const { o, t } = await changed();
      const { answer } = await returnAt(o.orderId, o.rentalIds[0], t.back, "owner");
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(lateCharge(o.orderId)?.total).toBe(thb(225));
    });

    it("staff without the change-price permission return it late: taken, ฿225", async () => {
      setShop({ changePrice: false });
      const { o, t } = await changed();
      const { answer } = await returnAt(o.orderId, o.rentalIds[0], t.back, "staff");
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(lateCharge(o.orderId)?.total).toBe(thb(225));
    });

    it("and through Edit return time, by staff without the permission: a day later is ฿450 in all", async () => {
      setShop({ changePrice: false });
      const { o, t } = await changed(DAY + 30 * MIN);
      // Returned 30 minutes late (one day, ฿225), then corrected to a day
      // and 30 minutes late (two days, ฿450; no money on it: replaced).
      const first = await returnAt(o.orderId, o.rentalIds[0], new Date(t.end.getTime() + 30 * MIN), "staff");
      expect(first.answer, JSON.stringify(first.answer)).toMatchObject({ ok: true });
      expect(lateCharge(o.orderId)?.total).toBe(thb(225));
      const edited = await editReturnAt(o.orderId, o.rentalIds[0], t.back, "staff");
      expect(edited.answer, JSON.stringify(edited.answer ?? edited.built)).toMatchObject({ ok: true });
      expect(lateTotal(o.orderId)).toBe(thb(450));
    });
  });

  it("Edit return time takes the ratio from the last booked period, never from the late charge: 20% off, one day then two (paid)", async () => {
    const t = lateTimes(DAY + 30 * MIN);
    const o = await book([{ product: bike.id, start: t.start, end: t.end }], { discountBp: 2000 });
    await pickUp(o.orderId);
    const first = await returnAt(o.orderId, o.rentalIds[0], new Date(t.end.getTime() + 30 * MIN));
    expect(first.answer, JSON.stringify(first.answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)?.total).toBe(thb(240));
    await pay(o.orderId, thb(480 + 240));
    const edited = await editReturnAt(o.orderId, o.rentalIds[0], t.back);
    expect(edited.answer, JSON.stringify(edited.answer ?? edited.built)).toMatchObject({ ok: true });
    expect(live(o.orderId).map((c) => [c.kind, c.total])).toEqual([
      ["booking", thb(480)],
      ["late_return", thb(240)],
      ["difference", thb(240)],
    ]);
  });
});

describe("decision H: a booking comped by a 100% price change stays free when late", () => {
  async function comped() {
    // Staff with neither the waive nor the change-price permission return it.
    setShop({ changePrice: false, waive: false });
    const t = lateTimes(DAY + 30 * MIN);
    const o = await book([{ product: bike.id, start: t.start, end: t.end }], { priceChange: 0 });
    expect(charges(o.orderId)[0].total).toBe(0);
    await pickUp(o.orderId);
    return { o, t };
  }

  it("through Return: recorded late, no charge, the free-booking note, no reason and no permission", async () => {
    const { o, t } = await comped();
    const { built, answer } = await returnAt(o.orderId, o.rentalIds[0], t.back, "staff");
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.request).toMatchObject({ no_late_charge: true, free_booking: true });
    expect(built.preview).toMatchObject({ late: true, amount: 0, freeBooking: true });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)).toBeUndefined();
    expect(lastEvent(o.orderId, "return")).toMatchObject({ late: true, free_booking: true, waived: false });
  });

  it("through Edit return time: the same", async () => {
    const { o, t } = await comped();
    const first = await returnAt(o.orderId, o.rentalIds[0], new Date(t.end.getTime() + 30 * MIN), "staff");
    expect(first.answer, JSON.stringify(first.answer)).toMatchObject({ ok: true });
    const edited = await editReturnAt(o.orderId, o.rentalIds[0], t.back, "staff");
    if (!edited.built.ok) throw new Error(JSON.stringify(edited.built));
    expect(edited.built.request).toMatchObject({ no_late_charge: true, free_booking: true });
    expect(edited.answer, JSON.stringify(edited.answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)).toBeUndefined();
    expect(lastEvent(o.orderId, "edit_return_time")).toMatchObject({ free_booking: true });
  });
});

describe("decision E and the override: the late charge changed by staff, ฿0 always a waiver with a reason", () => {
  async function late() {
    const t = lateTimes(DAY + 30 * MIN);
    const o = await book([{ product: bike.id, start: t.start, end: t.end }]);
    await pickUp(o.orderId);
    return { o, t };
  }

  it("Return: ฿0 by staff with only the change-price permission is a waiver with the reason", async () => {
    setShop({ waive: false, changePrice: true });
    const { o, t } = await late();
    const { built, answer } = await returnAt(o.orderId, o.rentalIds[0], t.back, "staff", {
      override: { amount: 0, reason: "Flat tyre was ours" },
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.request).toMatchObject({ waive_reason: "Flat tyre was ours" });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)).toMatchObject({
      total: 0,
      snapshot: { waived: true, reason: "Flat tyre was ours" },
    });
  });

  it("Return: ฿0 by staff with only the waive permission is a waiver too", async () => {
    setShop({ waive: true, changePrice: false });
    const { o, t } = await late();
    const { answer } = await returnAt(o.orderId, o.rentalIds[0], t.back, "staff", {
      override: { amount: 0, reason: "Rain" },
    });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)).toMatchObject({ total: 0, snapshot: { waived: true, reason: "Rain" } });
  });

  it("Return: ฿0 by staff with neither permission is refused; with no reason it is refused before anything is sent", async () => {
    setShop({ waive: false, changePrice: false });
    const { o, t } = await late();
    const refused = await returnAt(o.orderId, o.rentalIds[0], t.back, "staff", {
      override: { amount: 0, reason: "Rain" },
    });
    expect(refused.answer).toMatchObject({ ok: false, reason: "not_allowed" });
    const blank = await returnAt(o.orderId, o.rentalIds[0], t.back, "owner", {
      override: { amount: 0, reason: "  " },
    });
    expect(blank.built).toMatchObject({ ok: false, reason: "waive_reason_needed" });
    expect(blank.answer).toBeNull();
  });

  it("Return: a lower amount is a price change on the late lines (owner: taken, with the reason)", async () => {
    const { o, t } = await late();
    const { answer } = await returnAt(o.orderId, o.rentalIds[0], t.back, "owner", {
      override: { amount: thb(450), reason: "Half a day" },
    });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    const charge = lateCharge(o.orderId)!;
    expect(charge.total).toBe(thb(450));
    expect(
      run(
        `select price_change_num || '/' || price_change_den || '|' || override_reason from platform.order_lines where charge_id = '${charge.id}';`,
      ),
    ).toBe(`${thb(150)}/${thb(600)}|Half a day`);
  });

  it("Return: the price change needs the change-price permission (staff without it: refused)", async () => {
    setShop({ changePrice: false });
    const { o, t } = await late();
    const refused = await returnAt(o.orderId, o.rentalIds[0], t.back, "staff", {
      override: { amount: thb(450), reason: "Half a day" },
    });
    expect(refused.answer).toMatchObject({ ok: false, reason: "price_change_not_allowed" });
    setShop({ changePrice: true });
    const taken = await returnAt(o.orderId, o.rentalIds[0], t.back, "staff", {
      override: { amount: thb(450), reason: "Half a day" },
    });
    expect(taken.answer, JSON.stringify(taken.answer)).toMatchObject({ ok: true });
  });

  it("Return: an amount above the late charge is refused (price_too_high)", async () => {
    const { o, t } = await late();
    const { built } = await returnAt(o.orderId, o.rentalIds[0], t.back, "owner", {
      override: { amount: thb(601), reason: "More" },
    });
    expect(built).toMatchObject({ ok: false, reason: "price_too_high" });
  });

  it("Edit return time: ฿0 on a late charge with money leaves a difference carrying waived and the reason; without the keys it is refused", async () => {
    const { o, t } = await late();
    const first = await returnAt(o.orderId, o.rentalIds[0], new Date(t.end.getTime() + 30 * MIN));
    expect(first.answer, JSON.stringify(first.answer)).toMatchObject({ ok: true });
    await pay(o.orderId, thb(600 + 300));
    const built = await editReturnFor(await ctxOf(o.orderId), o.rentalIds[0], t.back, "Corrected", null, {
      amount: 0,
      reason: "Our mistake",
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const difference = built.request.difference as Record<string, unknown>;
    expect(difference).toMatchObject({ total: String(-thb(300)), snapshot: { waived: true, reason: "Our mistake" } });
    // The same difference without the waiver's keys: refused.
    const bare = {
      ...built.request,
      difference: {
        ...difference,
        snapshot: Object.fromEntries(
          Object.entries(difference.snapshot as Record<string, unknown>).filter(
            ([k]) => k !== "waived" && k !== "reason",
          ),
        ),
      },
    };
    delete (bare as Record<string, unknown>).waive_reason;
    const refused = await call("edit_return_time", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: bare,
    });
    expect(refused).toMatchObject({ ok: false });
    const answer = await call("edit_return_time", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: built.request,
    });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateTotal(o.orderId)).toBe(0);
    const diff = live(o.orderId).find((c) => c.kind === "difference")!;
    expect(diff.snapshot).toMatchObject({ waived: true, reason: "Our mistake" });
  });

  it("N6: after a price change on the late charge and an edit, the late charges add up to rentals.late_charged", async () => {
    const { o, t } = await late();
    const first = await returnAt(o.orderId, o.rentalIds[0], new Date(t.end.getTime() + 30 * MIN), "owner", {
      override: { amount: thb(200), reason: "Deal" },
    });
    expect(first.answer, JSON.stringify(first.answer)).toMatchObject({ ok: true });
    await pay(o.orderId, thb(600 + 200));
    const edited = await editReturnAt(o.orderId, o.rentalIds[0], t.back, "owner");
    expect(edited.answer, JSON.stringify(edited.answer ?? edited.built)).toMatchObject({ ok: true });
    const charged = Number(
      run(`select late_charged from platform.rentals where id = '${o.rentalIds[0]}';`),
    );
    expect(lateTotal(o.orderId)).toBe(charged);
    // Two late days, the deal carried (฿200 of ฿300 is 1/3 off): ฿400.
    expect(charged).toBe(thb(400));
  });
});

describe("the app's day counts take the order's rules (§2.2)", () => {
  it("change dates on calendar days: 25 h to 23 h is not fewer days (2 calendar days each), so staff without the change-price permission keep the special price", async () => {
    setShop({ dayCounting: "calendar_days" });
    const midnight = aheadMidnight();
    const start = new Date(midnight + 10 * HOUR);
    const o = await book([{ product: bike.id, start, end: new Date(start.getTime() + 25 * HOUR) }], {
      priceChange: thb(500),
    });
    setShop({ changePrice: false });
    const newEnd = new Date(start.getTime() + 23 * HOUR);
    const built = await repriceBooking(await ctxOf(o.orderId), {
      dates: new Map([[o.rentalIds[0], { start, end: newEnd }]]),
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.repriced.special ?? []).toEqual([]);
    const answer = await call("change_rental_dates", {
      p_order_id: o.orderId,
      p_request: {
        rentals: [{ rental_id: o.rentalIds[0], starts_at: start.toISOString(), ends_at: newEnd.toISOString() }],
        replace: built.repriced.replace,
        charges: built.repriced.charges,
      },
    });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(live(o.orderId).map((c) => c.total)).toEqual([thb(500)]);
  });
});

// ---------------------------------------------------------------------------
// Fable's review of PR 150 (FIX FIRST): B1, S1, N1.

describe("B1: VAT added on top: staff's own late amount is before VAT, as on New order", () => {
  let profile: string;
  beforeAll(async () => {
    const made = await db("owner").rpc("save_tax_profile", {
      p_tenant_id: shop.id,
      p_profile: { name: "VAT 7%", rate_bp: 700 },
    } as never);
    if (made.error) throw new Error(made.error.message);
    profile = made.data as unknown as string;
  });
  async function vatOnTop(on: boolean) {
    const { error } = await db("owner").rpc("save_pricing_settings", {
      p_tenant_id: shop.id,
      p_settings: (on
        ? { tax_inclusive: false, default_tax_profile_id: profile }
        : { tax_inclusive: true, default_tax_profile_id: null }) as never,
    });
    if (error) throw new Error(error.message);
  }
  /** One day late (30 minutes past the booked end): ฿300 before VAT, ฿321 with it. */
  async function lateWithVat(late = 30 * MIN) {
    const t = lateTimes(late);
    const o = await book([{ product: bike.id, start: t.start, end: t.end }]);
    await pickUp(o.orderId);
    return { o, t };
  }
  const changedLines = (chargeId: string) =>
    Number(
      run(`select count(*) from platform.order_lines where charge_id = '${chargeId}' and price_change_num is not null;`),
    );

  it("Return: the dialog's late charge is ฿321 with VAT, ฿300 before it; ฿200 typed stores ฿214, and the preview said so", async () => {
    await vatOnTop(true);
    try {
      const { o, t } = await lateWithVat();
      // Nothing typed: ฿321 stored (฿300 and 7% on top).
      const plain = await returnAt(o.orderId, o.rentalIds[0], t.back, "owner");
      expect(plain.answer, JSON.stringify(plain.answer ?? plain.built)).toMatchObject({ ok: true });
      expect(lateCharge(o.orderId)?.total).toBe(thb(321));
      // ฿200 typed on another order like it.
      const second = await lateWithVat();
      const { built, answer } = await returnAt(second.o.orderId, second.o.rentalIds[0], second.t.back, "owner", {
        override: { amount: thb(200), reason: "Agreed" },
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.preview).toMatchObject({ amount: thb(214), beforeTax: thb(300), taxAdded: true });
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(lateCharge(second.o.orderId)?.total).toBe(thb(214));
    } finally {
      await vatOnTop(false);
    }
  });

  it("Return: ฿300 typed (the late charge before VAT) is no change: ฿321 stored, no line marked changed", async () => {
    await vatOnTop(true);
    try {
      const { o, t } = await lateWithVat();
      const { built, answer } = await returnAt(o.orderId, o.rentalIds[0], t.back, "staff", {
        override: { amount: thb(300), reason: "Same" },
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.preview).toMatchObject({ amount: thb(321), beforeTax: thb(300), taxAdded: true });
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      const charge = lateCharge(o.orderId)!;
      expect(charge.total).toBe(thb(321));
      expect(changedLines(charge.id)).toBe(0);
    } finally {
      await vatOnTop(false);
    }
  });

  it("Return: ฿310 typed is above the late charge before VAT: price_too_high", async () => {
    await vatOnTop(true);
    try {
      const { o, t } = await lateWithVat();
      const { built } = await returnAt(o.orderId, o.rentalIds[0], t.back, "owner", {
        override: { amount: thb(310), reason: "More" },
      });
      expect(built).toMatchObject({ ok: false, reason: "price_too_high" });
      // Back in, so the bike is not left out for the tests after.
      expect((await returnAt(o.orderId, o.rentalIds[0], t.back, "owner")).answer).toMatchObject({ ok: true });
    } finally {
      await vatOnTop(false);
    }
  });

  it("Edit return time: two days late is ฿600 before VAT; ฿200 typed stores ฿214, and the preview said so", async () => {
    await vatOnTop(true);
    try {
      const { o, t } = await lateWithVat(DAY + 30 * MIN);
      const first = await returnAt(o.orderId, o.rentalIds[0], new Date(t.end.getTime() + 30 * MIN), "owner");
      expect(first.answer, JSON.stringify(first.answer)).toMatchObject({ ok: true });
      expect(lateCharge(o.orderId)?.total).toBe(thb(321));
      const edited = await editReturnAt(o.orderId, o.rentalIds[0], t.back, "owner", {
        override: { amount: thb(200), reason: "Agreed" },
      });
      if (!edited.built.ok) throw new Error(JSON.stringify(edited.built));
      expect(edited.built.preview).toMatchObject({ amount: thb(214), beforeTax: thb(600), taxAdded: true });
      expect(edited.answer, JSON.stringify(edited.answer)).toMatchObject({ ok: true });
      expect(lateTotal(o.orderId)).toBe(thb(214));
    } finally {
      await vatOnTop(false);
    }
  });

  it("VAT included (as before): no taxAdded and no separate before-VAT figure", async () => {
    const { o, t } = await lateWithVat();
    const built = await lateChargeFor(await ctxOf(o.orderId), o.rentalIds[0], t.back);
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview.amount).toBe(thb(300));
    expect(built.preview.taxAdded ?? false).toBe(false);
    expect(built.preview.beforeTax ?? null).toBeNull();
    expect((await returnAt(o.orderId, o.rentalIds[0], t.back, "owner")).answer).toMatchObject({ ok: true });
  });
});

describe("S1: after a swap to another product, the swap's line is the last period (Extend and the late charge)", () => {
  let dearer: string;
  beforeAll(async () => {
    dearer = (await vehicle(shop, 6)).id;
    const priced = await db("owner").rpc("save_product_pricing", {
      p_product_id: dearer,
      p_settings: { pricing_method: "per_period", price_amount: thb(500), price_period: "day" } as never,
    });
    if (priced.error) throw new Error(priced.error.message);
  });
  async function swapSettings(keepDiscount: boolean) {
    const { data, error } = await db("owner").rpc("save_order_settings", {
      p_tenant_id: shop.id,
      p_settings: { swap_options: ["remainder"], swap_default: "remainder", swap_keep_discount: keepDiscount } as never,
    });
    if (error || !(data as { ok?: boolean } | null)?.ok) throw new Error(error?.message ?? JSON.stringify(data));
  }

  /**
   * ฿600 for two days at 20% off (฿480), picked up an hour ago, swapped to
   * the ฿500 bike (the discount not kept: the swap's line at list), at `at`
   * (default now).
   */
  async function swapped(at?: (start: Date) => Date) {
    await swapSettings(false);
    const start = new Date(Date.now() - HOUR);
    const end = new Date(start.getTime() + 2 * DAY);
    const o = await book([{ product: bike.id, start, end }], { discountBp: 2000 });
    await pickUp(o.orderId);
    const when = at ? at(start) : nowSent();
    const ctx = await ctxOf(o.orderId, "owner");
    // A free unit of the dearer bike, read straight (swapUnitsFor() sends
    // every unit of the place in one address, too long with the helmet's
    // 200: a separate finding).
    const unitId = run(
      `select u.id from platform.units u where u.product_id = '${dearer}' and u.status = 'active' and not exists (select 1 from platform.unit_blocks b where b.unit_id = u.id and b.period && tstzrange('${when.toISOString()}', '${end.toISOString()}')) order by u.id limit 1;`,
    );
    const built = await swapFor(ctx, o.rentalIds[0], when, {
      unitId,
      option: "remainder",
      leftover: "credit",
      repair: false,
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call("swap_rental_unit", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: built.request,
    }, "owner");
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    return { o, start, end };
  }
  afterAll(async () => swapSettings(true));

  /** The rental's period lines as the database returns them: the closed booked one and the swap's. */
  const periodLines = (rentalId: string) =>
    JSON.parse(
      run(
        `select coalesce(json_agg(json_build_object('amount', amount, 'list', list_price, 'closed', closed_at is not null, 'start', period_start) order by period_start), '[]') from platform.order_lines where rental_id = '${rentalId}' and kind = 'period';`,
      ),
    ) as { amount: number; list: number | null; closed: boolean; start: string }[];

  // Issue 152 (Mark, 8 Dec 2026): a charged swap prices later days by the
  // new bike, ฿500 (it was ฿300, the booked bike's, before).
  it("mid-period: an added day carries the swap's line (at list), not the closed booked line's 20%, on the new bike: ฿500", async () => {
    const { o, end } = await swapped();
    const lines = periodLines(o.rentalIds[0]);
    expect(lines.filter((l) => l.closed)).toHaveLength(1);
    const built = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(end.getTime() + DAY));
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview.total).toBe(thb(500));
  });

  it("mid-period: a late day carries the swap's line too, on the new bike: ฿500", async () => {
    const { o, end } = await swapped();
    const built = await lateChargeFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(end.getTime() + 30 * MIN));
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview.amount).toBe(thb(500));
  });

  // A swap exactly at a period's start is refused (swap_at_period_start,
  // issue 152 below). The comparator's unit test covers that tie in both
  // orders; here the swap is one second into a long rental's second month,
  // the closest the app allows.
  it("a swap one second into a long rental's second month: the month line and the swap's line share their end; the swap's wins", async () => {
    await swapSettings(false);
    // Picked up a month before a moment two hours ago (Bangkok: the same
    // wall-clock time a month earlier), 40 days: the second month starts two
    // hours ago, and the swap is made exactly then.
    const boundary = new Date(Date.now() - 2 * HOUR);
    const wall = new Date(boundary.getTime() + BANGKOK);
    const day = Math.min(wall.getUTCDate(), 28);
    const startWall = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth() - 1, day, wall.getUTCHours(), wall.getUTCMinutes(), wall.getUTCSeconds(), wall.getUTCMilliseconds());
    const start = new Date(startWall - BANGKOK);
    const monthOn = new Date(Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), day, wall.getUTCHours(), wall.getUTCMinutes(), wall.getUTCSeconds(), wall.getUTCMilliseconds()) - BANGKOK);
    const end = new Date(start.getTime() + 40 * DAY);
    // The same booking on the new bike with no discount: what the added day
    // and the late day come to on it with nothing carried (issue 152: a
    // charged swap prices later days by the new bike).
    const twin = await book([{ product: dearer, start, end }]);
    const listExt = await extensionFor(await ctxOf(twin.orderId), twin.rentalIds[0], new Date(end.getTime() + DAY));
    if (!listExt.ok) throw new Error(JSON.stringify(listExt));
    const listLate = await lateChargeFor(await ctxOf(twin.orderId), twin.rentalIds[0], new Date(end.getTime() + 30 * MIN));
    if (!listLate.ok) throw new Error(JSON.stringify(listLate));

    const o = await book([{ product: bike.id, start, end }], { discountBp: 2000 });
    await pickUp(o.orderId);
    const ctx = await ctxOf(o.orderId, "owner");
    const unitId = run(
      `select u.id from platform.units u where u.product_id = '${dearer}' and u.status = 'active' and not exists (select 1 from platform.unit_blocks b where b.unit_id = u.id and b.period && tstzrange('${new Date(monthOn.getTime() + 1000).toISOString()}', '${end.toISOString()}')) order by u.id limit 1;`,
    );
    const swapAt = new Date(monthOn.getTime() + 1000);
    const built = await swapFor(ctx, o.rentalIds[0], swapAt, {
      unitId,
      option: "remainder",
      leftover: "credit",
      repair: false,
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call("swap_rental_unit", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: built.request,
    }, "owner");
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    // The closed month line and the swap's line end together.
    const lines = periodLines(o.rentalIds[0]);
    expect(lines.filter((l) => Date.parse(l.start) === monthOn.getTime() && l.closed)).toHaveLength(1);
    expect(lines.filter((l) => Date.parse(l.start) === swapAt.getTime())).toHaveLength(1);
    const ext = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(end.getTime() + DAY));
    if (!ext.ok) throw new Error(JSON.stringify(ext));
    expect(ext.preview.total).toBe(listExt.preview.total);
    const late = await lateChargeFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(end.getTime() + 30 * MIN));
    if (!late.ok) throw new Error(JSON.stringify(late));
    expect(late.preview.amount).toBe(listLate.preview.amount);
  });
});

// Issue 152 (Mark, 8 and 10 Dec 2026): after a swap, what an added day (Extend)
// and a late day cost. A charged swap (remainder, prorated, manual) and a swap
// to a bike of the same price use the new bike; a no-charge swap keeps the old
// bike's price. After a manual swap the swap's line ratio is carried, never
// below the lower of the no-swap price and the new bike's price. A swap
// exactly at a period's start is refused.
describe("issue 152: added and late days after a swap", () => {
  /** ฿300 a day, ฿500 a day, ฿200 a day: per day, no hourly price. */
  let old: { id: string; units: string[] };
  let dear: { id: string; units: string[] };
  let cheap: { id: string; units: string[] };
  /** Two days ฿600 as the old bike, a third day ฿400 where the old one's is ฿300. */
  let samePrice: { id: string; units: string[] };

  async function perDay(baht: number, units: number) {
    const made = await vehicle(shop, units);
    const priced = await db("owner").rpc("save_product_pricing", {
      p_product_id: made.id,
      p_settings: { pricing_method: "per_period", price_amount: thb(baht), price_period: "day" } as never,
    });
    if (priced.error) throw new Error(priced.error.message);
    return made;
  }

  beforeAll(async () => {
    // Enough units for every booking below at once (they all run now).
    old = await perDay(300, 140);
    dear = await perDay(500, 80);
    cheap = await perDay(200, 56);
    samePrice = await vehicle(shop, 4);
    const tiered = await db("owner").rpc("save_product_pricing", {
      p_product_id: samePrice.id,
      p_settings: {
        pricing_method: "tiered",
        own_list: {
          days: Array.from({ length: 30 }, (_, i) => ({
            day: i + 1,
            value: i < 2 ? thb(300) * (i + 1) : thb(600) + thb(400) * (i - 1),
            source: "manual",
          })),
        },
      } as never,
    });
    if (tiered.error) throw new Error(tiered.error.message);
    const { data, error } = await db("owner").rpc("save_order_settings", {
      p_tenant_id: shop.id,
      p_settings: {
        swap_options: ["remainder", "prorated", "no_charge", "manual"],
        swap_default: "remainder",
        swap_keep_discount: false,
      } as never,
    });
    if (error || !(data as { ok?: boolean } | null)?.ok) throw new Error(error?.message ?? JSON.stringify(data));
  });
  afterAll(async () => {
    const { error } = await db("owner").rpc("save_order_settings", {
      p_tenant_id: shop.id,
      p_settings: { swap_options: ["remainder"], swap_default: "remainder", swap_keep_discount: true } as never,
    });
    if (error) throw new Error(error.message);
  });

  /** A free unit of `product` from `from` to `to`, read straight (swapUnitsFor()'s long address: a separate finding). */
  const freeUnit = (product: string, from: Date, to: Date) =>
    run(
      `select u.id from platform.units u where u.product_id = '${product}' and u.status = 'active' and not exists (select 1 from platform.unit_blocks b where b.unit_id = u.id and b.period && tstzrange('${from.toISOString()}', '${to.toISOString()}')) order by u.id limit 1;`,
    );

  /**
   * The old ฿300 bike for two days (฿600; `discountBp` off), picked up an hour
   * ago, swapped now to `to`: one day used, ฿300 unused (฿270 at 10% off).
   */
  async function swappedTo(
    to: string,
    option: "remainder" | "prorated" | "no_charge" | "manual",
    more: {
      manualExtra?: number;
      discountBp?: number;
      priceChange?: number;
      /** Days booked (2 by default). */
      days?: number;
      /** When it was picked up (an hour ago by default) and when the swap is. */
      start?: Date;
      at?: Date;
      /** The booked product (the ฿300 bike by default). */
      product?: string;
    } = {},
  ) {
    const start = more.start ?? new Date(Date.now() - HOUR);
    const end = new Date(start.getTime() + (more.days ?? 2) * DAY);
    const o = await book([{ product: more.product ?? old.id, start, end }], {
      discountBp: more.discountBp,
      priceChange: more.priceChange,
    });
    await pickUp(o.orderId);
    const when = more.at ?? nowSent();
    const built = await swapFor(await ctxOf(o.orderId, "owner"), o.rentalIds[0], when, {
      unitId: freeUnit(to, when, end),
      option,
      ...(option === "manual" ? { manualExtra: more.manualExtra ?? 0, manualReason: "Agreed" } : {}),
      leftover: "credit",
      repair: false,
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call(
      "swap_rental_unit",
      { p_order_id: o.orderId, p_rental_id: o.rentalIds[0], p_request: built.request },
      "owner",
    );
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    return { o, start, end, preview: built.preview };
  }

  const swapCharges = (orderId: string) => charges(orderId).filter((c) => c.kind === "swap").length;

  async function addedDay(o: { orderId: string; rentalIds: string[] }, end: Date) {
    const built = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(end.getTime() + DAY));
    if (!built.ok) throw new Error(JSON.stringify(built));
    return built.preview.total;
  }

  async function lateDay(o: { orderId: string; rentalIds: string[] }, end: Date) {
    const built = await lateChargeFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(end.getTime() + 30 * MIN));
    if (!built.ok) throw new Error(JSON.stringify(built));
    return built.preview.amount;
  }

  describe("which bike's price", () => {
    it("a charged swap (remainder), ฿300 → ฿500, then a 1-day extend: ฿500", async () => {
      const { o, end } = await swappedTo(dear.id, "remainder");
      expect(await addedDay(o, end)).toBe(thb(500));
    });

    it("a charged swap (remainder), ฿300 → ฿500, then a day late: ฿500", async () => {
      const { o, end } = await swappedTo(dear.id, "remainder");
      expect(await lateDay(o, end)).toBe(thb(500));
    });

    it("a charged swap (prorated), ฿300 → ฿500, then a 1-day extend: ฿500", async () => {
      const { o, end } = await swappedTo(dear.id, "prorated");
      expect(await addedDay(o, end)).toBe(thb(500));
    });

    it("a no-charge swap, ฿300 → ฿500, then a 1-day extend: ฿300 (the old bike, the booked line's ratio)", async () => {
      const { o, end } = await swappedTo(dear.id, "no_charge");
      expect(await addedDay(o, end)).toBe(thb(300));
    });

    it("a no-charge swap, ฿300 → ฿500, then a day late: ฿300", async () => {
      const { o, end } = await swappedTo(dear.id, "no_charge");
      expect(await lateDay(o, end)).toBe(thb(300));
    });

    it("a no-charge swap of a ฿300 booking at 10% off (฿270): the extend keeps ฿270", async () => {
      const { o, end } = await swappedTo(dear.id, "no_charge", { discountBp: 1000 });
      expect(await addedDay(o, end)).toBe(thb(270));
    });

    // Mark, after Fable's review of PR 173: a swap that wrote no charge never
    // changes the price of later days.
    it("a swap to a bike of the same price (no charge written), then a 1-day extend: the old bike's ฿300, not the new one's ฿400", async () => {
      const { o, end, preview } = await swappedTo(samePrice.id, "remainder");
      expect(preview.samePrice).toBe(true);
      expect(await addedDay(o, end)).toBe(thb(300));
    });

    /** A no-charge swap ฿300 → ฿500 ten minutes ago, then the ฿500 bike for another ฿500 unit now (no charge written). */
    async function likeForLike() {
      const first = await swappedTo(dear.id, "no_charge", { at: new Date(Date.now() - 10 * MIN) });
      const when = nowSent();
      const built = await swapFor(await ctxOf(first.o.orderId, "owner"), first.o.rentalIds[0], when, {
        unitId: freeUnit(dear.id, when, first.end),
        option: "remainder",
        leftover: "credit",
        repair: false,
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.preview.samePrice).toBe(true);
      const answer = await call(
        "swap_rental_unit",
        { p_order_id: first.o.orderId, p_rental_id: first.o.rentalIds[0], p_request: built.request },
        "owner",
      );
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      return first;
    }

    it("a no-charge swap ฿300 → ฿500, then a like-for-like swap (no charge), then a 1-day extend: ฿300", async () => {
      const { o, end } = await likeForLike();
      expect(await addedDay(o, end)).toBe(thb(300));
    });

    it("a no-charge swap ฿300 → ฿500, then a like-for-like swap (no charge), then a day late: ฿300", async () => {
      const { o, end } = await likeForLike();
      expect(await lateDay(o, end)).toBe(thb(300));
    });

    // Issue 174 (Mark, 11 Dec 2026, decision B): no longer "same price". A ฿0
    // swap charge records the option; Remainder moves later days to the new bike.
    it("a swap on the last charged day (a 1-day rental, ฿300 → ฿500, nothing left to charge), Remainder, then a day late: ฿500", async () => {
      const { o, end, preview } = await swappedTo(dear.id, "remainder", { days: 1 });
      expect(preview.samePrice).toBeUndefined();
      expect(preview.lastChargedDay).toBe(true);
      expect(await lateDay(o, end)).toBe(thb(500));
    });

    it("a swap on the last charged day (a 1-day rental, ฿300 → ฿500), No charge, then a day late: ฿300", async () => {
      const { o, end } = await swappedTo(dear.id, "no_charge", { days: 1 });
      expect(await lateDay(o, end)).toBe(thb(300));
    });

    // Proof the database takes lines naming the new bike (it checks no
    // line's product): sent through extend_rental() and return_rental().
    it("proof: after a charged swap to the ฿500 bike, a 1-day extend sent and stored names the ฿500 bike at ฿500", async () => {
      const { o, end } = await swappedTo(dear.id, "remainder");
      const built = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(end.getTime() + DAY));
      if (!built.ok) throw new Error(JSON.stringify(built));
      const answer = await call("extend_rental", {
        p_order_id: o.orderId,
        p_rental_id: o.rentalIds[0],
        p_request: built.request,
      });
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      const stored = JSON.parse(
        run(
          `select json_agg(json_build_object('product', l.product_id, 'amount', l.amount)) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${o.orderId}' and c.kind = 'extension' and l.kind = 'period';`,
        ),
      );
      expect(stored).toEqual([{ product: dear.id, amount: thb(500) }]);
    });

    it("proof: after a charged swap to the ฿500 bike, a late return sent and stored names the ฿500 bike at ฿500", async () => {
      // Two days ending 20 seconds from now, swapped a day and 23 hours ago
      // (in the first day: ฿300 unused, a charge written), returned just
      // after the end: one late day.
      const end = new Date(Date.now() + 20_000);
      const start = new Date(end.getTime() - 2 * DAY);
      const { o } = await swappedTo(dear.id, "remainder", { start, at: new Date(start.getTime() + HOUR) });
      expect(swapCharges(o.orderId)).toBe(1);
      await new Promise((r) => setTimeout(r, Math.max(0, end.getTime() + 2_000 - Date.now())));
      const { built, answer } = await returnAt(o.orderId, o.rentalIds[0], new Date(Date.now() - 1_000), "owner");
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      const stored = JSON.parse(
        run(
          `select json_agg(json_build_object('product', l.product_id, 'amount', l.amount)) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${o.orderId}' and c.kind = 'late_return' and l.kind = 'period';`,
        ),
      );
      expect(stored).toEqual([{ product: dear.id, amount: thb(500) }]);
    });
  });

  describe("a manual swap: the swap's ratio, with the floor (Mark, 10 Dec 2026)", () => {
    it("฿0 typed, ฿300 → ฿500, then a 1-day extend: ฿300", async () => {
      const { o, end } = await swappedTo(dear.id, "manual", { manualExtra: 0 });
      expect(await addedDay(o, end)).toBe(thb(300));
    });

    it("+฿100 typed, ฿300 → ฿500, then a 1-day extend: ฿400", async () => {
      const { o, end } = await swappedTo(dear.id, "manual", { manualExtra: thb(100) });
      expect(await addedDay(o, end)).toBe(thb(400));
    });

    it("+฿200 typed, ฿300 → ฿500, then a 1-day extend: ฿500", async () => {
      const { o, end } = await swappedTo(dear.id, "manual", { manualExtra: thb(200) });
      expect(await addedDay(o, end)).toBe(thb(500));
    });

    it("a downgrade to ฿200 with −฿250 typed, then a 1-day extend: ฿200, not ฿50", async () => {
      const { o, end } = await swappedTo(cheap.id, "manual", { manualExtra: -thb(250) });
      expect(await addedDay(o, end)).toBe(thb(200));
    });

    it("a downgrade to ฿200 with −฿250 typed, then a day late: ฿200", async () => {
      const { o, end } = await swappedTo(cheap.id, "manual", { manualExtra: -thb(250) });
      expect(await lateDay(o, end)).toBe(thb(200));
    });

    it("the swap's line at ฿0 (−฿300 typed, ฿300 → ฿500), then a 1-day extend: the floor, ฿300", async () => {
      const { o, end } = await swappedTo(dear.id, "manual", { manualExtra: -thb(300) });
      expect(Number(run(`select amount from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${o.orderId}' and c.kind = 'swap' and l.kind = 'period';`))).toBe(0);
      expect(await addedDay(o, end)).toBe(thb(300));
    });

    // The rule followed literally for a free booking: a ฿0 booked line carries
    // nothing (as today, anywhere but a manual swap's own line), so the
    // no-swap day is the old bike's full ฿300, and the floor lifts the swap's
    // 0% ratio to it.
    it("a free booking (100% staff discount), ฿0 typed to ฿500 (the swap's line ฿0), then a 1-day extend: ฿300", async () => {
      const { o, end } = await swappedTo(dear.id, "manual", { manualExtra: 0, discountBp: 10_000 });
      expect(await addedDay(o, end)).toBe(thb(300));
    });

    // A staff price change on the rental wins over the floor (as decided
    // before): the free booking's 100% change is carried, ฿0.
    it("a free booking (a ฿0 price change), ฿0 typed to ฿500, then a 1-day extend: ฿0, the change carried", async () => {
      const { o, end } = await swappedTo(dear.id, "manual", { manualExtra: 0, priceChange: 0 });
      expect(await addedDay(o, end)).toBe(0);
    });

    it("a ฿300 booking at 10% off (฿270), ฿0 typed to ฿500, then a 1-day extend: ฿270", async () => {
      const { o, end } = await swappedTo(dear.id, "manual", { manualExtra: 0, discountBp: 1000 });
      expect(await addedDay(o, end)).toBe(thb(270));
    });
  });

  // Issue 174 (Mark, 11 and 13 Dec 2026, decision B): a swap on the last
  // charged day offers Remainder, Prorated and No charge (Manual left out),
  // charges ฿0 now, and its ฿0 swap charge records the option, so Extend and
  // late days are priced by it.
  type SwapOptionName = "remainder" | "prorated" | "no_charge" | "manual";
  /** This block's swap settings (all four options, Remainder, the discount not kept), `more` changed. */
  async function swapSettings(
    more: { swap_options?: SwapOptionName[]; swap_default?: SwapOptionName; swap_keep_discount?: boolean } = {},
  ) {
    const { data, error } = await db("owner").rpc("save_order_settings", {
      p_tenant_id: shop.id,
      p_settings: {
        swap_options: ["remainder", "prorated", "no_charge", "manual"],
        swap_default: "remainder",
        swap_keep_discount: false,
        ...more,
      } as never,
    });
    if (error || !(data as { ok?: boolean } | null)?.ok) throw new Error(error?.message ?? JSON.stringify(data));
  }

  describe("issue 174: a swap on the last charged day", () => {
    /** A 3-day ฿300 rental picked up 2 days and an hour ago, swapped now (day 3) to the ฿500 bike. */
    const onDayThree = (option: "remainder" | "prorated" | "no_charge") =>
      swappedTo(dear.id, option, { days: 3, start: new Date(Date.now() - 2 * DAY - HOUR) });

    const swapOption = (orderId: string) =>
      run(
        `select c.snapshot -> 'rental_change' ->> 'option' from platform.order_charges c where c.order_id = '${orderId}' and c.kind = 'swap';`,
      );
    const swapTotal = (orderId: string) =>
      Number(run(`select c.total from platform.order_charges c where c.order_id = '${orderId}' and c.kind = 'swap';`));

    for (const [option, extend, late] of [
      ["remainder", 1000, 500],
      ["prorated", 1000, 500],
      ["no_charge", 600, 300],
    ] as const) {
      it(`${option}: ฿0 now, the option recorded on a ฿0 swap charge; Extend 2 days ฿${extend}, a day late ฿${late}`, async () => {
        const { o, end, preview } = await onDayThree(option);
        expect(preview.lastChargedDay).toBe(true);
        expect(preview.options).toEqual(["remainder", "prorated", "no_charge"]);
        expect(preview.option).toBe(option);
        expect(preview.total).toBe(0);
        expect(preview.newCharged).toBe(0);
        // What later days cost under each option, for the dialog (the vehicle's day).
        expect(preview.laterDays).toEqual([
          { option: "remainder", day: thb(500) },
          { option: "prorated", day: thb(500) },
          { option: "no_charge", day: thb(300) },
        ]);
        expect(swapCharges(o.orderId)).toBe(1);
        expect(swapTotal(o.orderId)).toBe(0);
        expect(swapOption(o.orderId)).toBe(option);
        const built = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(end.getTime() + 2 * DAY));
        if (!built.ok) throw new Error(JSON.stringify(built));
        expect(built.preview.total).toBe(thb(extend));
        expect(await lateDay(o, end)).toBe(thb(late));
      });
    }

    it("a shop whose default is Manual: Remainder pre-selected, Manual not offered, and a Manual choice sent is taken as Remainder", async () => {
      const set = (swap_default: SwapOptionName) => swapSettings({ swap_default });
      await set("manual");
      try {
        const start = new Date(Date.now() - 2 * DAY - HOUR);
        const end = new Date(start.getTime() + 3 * DAY);
        const o = await book([{ product: old.id, start, end }]);
        await pickUp(o.orderId);
        const when = nowSent();
        const built = await swapFor(await ctxOf(o.orderId, "owner"), o.rentalIds[0], when, {
          unitId: freeUnit(dear.id, when, end),
          option: "manual",
          manualExtra: thb(200),
          manualReason: "Agreed",
          leftover: "credit",
          repair: false,
        });
        if (!built.ok) throw new Error(JSON.stringify(built));
        expect(built.preview.lastChargedDay).toBe(true);
        expect(built.preview.options).toEqual(["remainder", "prorated", "no_charge"]);
        expect(built.preview.option).toBe("remainder");
        expect(built.preview.total).toBe(0);
        const answer = await call(
          "swap_rental_unit",
          { p_order_id: o.orderId, p_rental_id: o.rentalIds[0], p_request: built.request },
          "owner",
        );
        expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
        expect(swapOption(o.orderId)).toBe("remainder");
        expect(swapTotal(o.orderId)).toBe(0);
      } finally {
        await set("remainder");
      }
    });

    it("any other day is unchanged: a swap with a day left still offers Manual and charges it", async () => {
      const { preview } = await swappedTo(dear.id, "manual", { manualExtra: thb(100) });
      expect(preview.lastChargedDay).toBeUndefined();
      expect(preview.laterDays).toBeUndefined();
      expect(preview.options).toContain("manual");
      expect(preview.option).toBe("manual");
    });

    // The coordinator's read of PR 195: a shop offering only Manual (or a
    // member offered only Manual) has nothing left to choose on the last
    // charged day, so the swap is the same-price swap it was before issue 174.
    it("a shop offering only Manual: the swap goes through as a same-price swap, as before (nothing charged, no option recorded, later days ฿300)", async () => {
      await swapSettings({ swap_options: ["manual"], swap_default: "manual" });
      try {
        const { o, end, preview } = await swappedTo(dear.id, "manual", {
          manualExtra: thb(100),
          days: 3,
          start: new Date(Date.now() - 2 * DAY - HOUR),
        });
        expect(preview.samePrice).toBe(true);
        expect(preview.lastChargedDay).toBeUndefined();
        expect(preview.total).toBe(0);
        expect(swapCharges(o.orderId)).toBe(0);
        expect(await addedDay(o, end)).toBe(thb(300));
        expect(await lateDay(o, end)).toBe(thb(300));
      } finally {
        await swapSettings();
      }
    });
  });

  // Mark, 13 Dec 2026: a last-day swap carries the customer's discount
  // exactly as a swap one day earlier with the same option would. A 3-day
  // ฿300 booking at 10% off (฿270 a day) swapped to the ฿500 bike on day 3,
  // and its twin swapped on day 2: a 1-day Extend and a day late cost the same
  // on both, and the dialog's later-days list shows that amount.
  describe("issue 174: the customer's discount on a last-day swap", () => {
    const onDay = (day: 2 | 3, option: "remainder" | "prorated" | "no_charge") =>
      swappedTo(dear.id, option, {
        days: 3,
        start: new Date(Date.now() - (day - 1) * DAY - HOUR),
        discountBp: 1000,
      });

    for (const [option, keep, amount] of [
      ["remainder", true, 450],
      ["remainder", false, 500],
      ["prorated", true, 470],
      ["prorated", false, 470],
    ] as const) {
      it(`${option}, the shop ${keep ? "keeps" : "does not keep"} the discount: Extend 1 day and a day late ฿${amount}, as the day-2 twin; the dialog shows ฿${amount}`, async () => {
        await swapSettings({ swap_keep_discount: keep });
        try {
          const last = await onDay(3, option);
          expect(last.preview.lastChargedDay).toBe(true);
          expect(last.preview.total).toBe(0);
          expect(last.preview.laterDays?.find((d) => d.option === option)?.day).toBe(thb(amount));
          expect(await addedDay(last.o, last.end)).toBe(thb(amount));
          expect(await lateDay(last.o, last.end)).toBe(thb(amount));
          const twin = await onDay(2, option);
          expect(twin.preview.lastChargedDay).toBeUndefined();
          expect(await addedDay(twin.o, twin.end)).toBe(thb(amount));
          expect(await lateDay(twin.o, twin.end)).toBe(thb(amount));
        } finally {
          await swapSettings();
        }
      });
    }

    // Since PR 106 swapFor() read the old period's price before discount as
    // the larger of season_total and the amount. season_total is the season
    // adjustment, so a discounted line read as 0% off and Remainder charged
    // the full price at a shop that keeps the discount (Mark, 13 Dec 2026).
    for (const [keep, amount] of [
      [true, 450],
      [false, 500],
    ] as const) {
      it(`a day-2 swap by Remainder, the shop ${keep ? "keeps" : "does not keep"} the discount: the swapped day ฿${amount}`, async () => {
        await swapSettings({ swap_keep_discount: keep });
        try {
          const twin = await onDay(2, "remainder");
          const now = new Date().toISOString();
          expect(
            Number(
              run(
                `select l.amount from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${twin.o.orderId}' and c.kind = 'swap' and l.kind = 'period' and l.period_start <= '${now}' and l.period_end > '${now}';`,
              ),
            ),
          ).toBe(thb(amount));
        } finally {
          await swapSettings();
        }
      });
    }

    it("No charge: ฿270, unchanged (the old bike at the booking's discount), in the dialog too", async () => {
      await swapSettings({ swap_keep_discount: true });
      try {
        const last = await onDay(3, "no_charge");
        expect(last.preview.laterDays).toEqual([
          { option: "remainder", day: thb(450) },
          { option: "prorated", day: thb(470) },
          { option: "no_charge", day: thb(270) },
        ]);
        expect(await addedDay(last.o, last.end)).toBe(thb(270));
        expect(await lateDay(last.o, last.end)).toBe(thb(270));
      } finally {
        await swapSettings();
      }
    });

    // Review of PR 195 at 7b160f8, Low: the 1-day branch (a day earlier is
    // the period's start), with a discount.
    for (const [option, amount] of [
      ["remainder", 450],
      ["prorated", 470],
    ] as const) {
      it(`a 1-day ฿270 booking (10% off) swapped to ฿500 on its only day by ${option}, discount kept: Extend 1 day and a day late ฿${amount}, the dialog too`, async () => {
        await swapSettings({ swap_keep_discount: true });
        try {
          const one = await swappedTo(dear.id, option, { days: 1, discountBp: 1000 });
          expect(one.preview.lastChargedDay).toBe(true);
          expect(one.preview.total).toBe(0);
          expect(one.preview.laterDays?.find((d) => d.option === option)?.day).toBe(thb(amount));
          expect(await addedDay(one.o, one.end)).toBe(thb(amount));
          expect(await lateDay(one.o, one.end)).toBe(thb(amount));
        } finally {
          await swapSettings();
        }
      });
    }
  });

  // Review of PR 195 at 7b160f8, Medium 2: a last-day swap whose option
  // comes to ฿0 a day earlier carries no ratio (a ฿0 line carries nothing),
  // as its day-earlier twin's ฿0 line carries nothing: later days at full.
  describe("issue 174: a last-day swap whose figure is ฿0", () => {
    const freeOnDay = (day: 2 | 3, to: string, option: "remainder" | "prorated") =>
      swappedTo(to, option, {
        days: 3,
        start: new Date(Date.now() - (day - 1) * DAY - HOUR),
        discountBp: 10000,
      });

    for (const [option, to, amount] of [
      ["remainder", "dear", 500],
      ["prorated", "cheap", 200],
    ] as const) {
      it(`a 100%-off booking swapped by ${option} to the ฿${amount} bike, discount kept: Extend 1 day ฿${amount} on the last day, as on the day-2 twin`, async () => {
        await swapSettings({ swap_keep_discount: true });
        try {
          const id = to === "dear" ? dear.id : cheap.id;
          const last = await freeOnDay(3, id, option);
          expect(last.preview.lastChargedDay).toBe(true);
          expect(last.preview.laterDays?.find((d) => d.option === option)?.day).toBe(thb(amount));
          expect(await addedDay(last.o, last.end)).toBe(thb(amount));
          const twin = await freeOnDay(2, id, option);
          expect(twin.preview.lastChargedDay).toBeUndefined();
          expect(await addedDay(twin.o, twin.end)).toBe(thb(amount));
        } finally {
          await swapSettings();
        }
      });
    }
  });

  // Review of PR 195 at 7b160f8, Medium 1: a second swap's "keep the
  // discount" reads the ratio as lastPeriodOf() does (issue 152): a
  // no-charge swap's line skipped (it holds the old bike's unused part, not
  // a discount), a manual one floored. swap_keep_discount is true by default.
  describe("issue 174: a Remainder swap after a first swap, the discount kept", () => {
    async function thenRemainderToCheap(first: Awaited<ReturnType<typeof swappedTo>>) {
      const when = nowSent();
      const built = await swapFor(await ctxOf(first.o.orderId, "owner"), first.o.rentalIds[0], when, {
        unitId: freeUnit(cheap.id, when, first.end),
        option: "remainder",
        leftover: "credit",
        repair: false,
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      const answer = await call(
        "swap_rental_unit",
        { p_order_id: first.o.orderId, p_rental_id: first.o.rentalIds[0], p_request: built.request },
        "owner",
      );
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      return Number(
        run(
          `select l.amount from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${first.o.orderId}' and c.kind = 'swap' and l.kind = 'period' and l.period_start = '${when.toISOString()}';`,
        ),
      );
    }

    it("฿300 for 3 days, a no-charge swap to ฿500 on day 1 (line ฿600 of ฿1,000), then Remainder to ฿200: ฿400, the ฿200 bike at the booking's 0% off, not 60%", async () => {
      await swapSettings({ swap_keep_discount: true });
      try {
        const first = await swappedTo(dear.id, "no_charge", { days: 3, at: new Date(Date.now() - 10 * MIN) });
        expect(
          run(
            `select string_agg(l.amount::text || '/' || (l.list_price + coalesce(l.season_total, 0))::text, ',') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${first.o.orderId}' and c.kind = 'swap' and l.kind = 'period';`,
          ),
        ).toBe(`${thb(600)}/${thb(1000)}`);
        expect(await thenRemainderToCheap(first)).toBe(thb(400));
      } finally {
        await swapSettings();
      }
    });

    it("฿300 for 3 days, a manual swap to ฿500 on day 1 with −฿600 typed (line ฿0), then Remainder to ฿200: ฿400 (the floor), not ฿0", async () => {
      await swapSettings({ swap_keep_discount: true });
      try {
        const first = await swappedTo(dear.id, "manual", {
          days: 3,
          manualExtra: -thb(600),
          at: new Date(Date.now() - 10 * MIN),
        });
        expect(
          run(
            `select string_agg(l.amount::text, ',') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${first.o.orderId}' and c.kind = 'swap' and l.kind = 'period';`,
          ),
        ).toBe("0");
        expect(await thenRemainderToCheap(first)).toBe(thb(400));
      } finally {
        await swapSettings();
      }
    });
  });

  // Issue 196 (follow-up to #174): two swaps to different products on the
  // last charged day. Mark's rule (13 Dec 2026): a last-day swap carries the
  // customer's discount exactly as a swap one day earlier with the same
  // option would, so the day-3 chain costs what the same two swaps on day 2
  // cost. A 3-day ฿300 booking at 10% off (฿270 a day), the discount kept:
  // the first swap to the ฿500 bike, the second to the ฿200 bike.
  describe("issue 196: two swaps on the last charged day", () => {
    const firstOnDay = (day: 2 | 3, option: "remainder" | "prorated" | "no_charge") =>
      swappedTo(dear.id, option, {
        days: 3,
        start: new Date(Date.now() - (day - 1) * DAY - HOUR),
        discountBp: 1000,
      });

    async function thenTo(
      first: Awaited<ReturnType<typeof swappedTo>>,
      option: "remainder" | "prorated" | "no_charge",
      to: string = cheap.id,
    ) {
      const when = nowSent();
      const built = await swapFor(await ctxOf(first.o.orderId, "owner"), first.o.rentalIds[0], when, {
        unitId: freeUnit(to, when, first.end),
        option,
        leftover: "credit",
        repair: false,
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      const answer = await call(
        "swap_rental_unit",
        { p_order_id: first.o.orderId, p_rental_id: first.o.rentalIds[0], p_request: built.request },
        "owner",
      );
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      return built.preview;
    }

    for (const [first, second, amount] of [
      ["remainder", "remainder", 180],
      ["remainder", "prorated", 150],
      ["no_charge", "remainder", 180],
      ["remainder", "no_charge", 450],
      // The rest of the grid (pins; each amount is its day-2 twin's): the
      // Prorated line is ฿270 + ฿200 = ฿470 of ฿500 (94%), the No-charge
      // line is skipped (the line before it gives the ratio).
      ["prorated", "remainder", 188],
      ["prorated", "prorated", 170],
      ["prorated", "no_charge", 470],
      ["no_charge", "prorated", 200],
      ["no_charge", "no_charge", 270],
    ] as const) {
      it(`day 3: ${first} to ฿500, then ${second} to ฿200: Extend 1 day and a day late ฿${amount}, the dialog too, as on the day-2 twin`, async () => {
        await swapSettings({ swap_keep_discount: true });
        try {
          const last = await firstOnDay(3, first);
          expect(last.preview.lastChargedDay).toBe(true);
          const lastSecond = await thenTo(last, second);
          expect(lastSecond.lastChargedDay).toBe(true);
          expect(lastSecond.total).toBe(0);
          expect(lastSecond.laterDays?.find((d) => d.option === second)?.day).toBe(thb(amount));
          expect(await addedDay(last.o, last.end)).toBe(thb(amount));
          expect(await lateDay(last.o, last.end)).toBe(thb(amount));
          // The day-2 twin (a pin: the same two swaps one day earlier).
          const twin = await firstOnDay(2, first);
          expect(twin.preview.lastChargedDay).toBeUndefined();
          const twinSecond = await thenTo(twin, second);
          expect(twinSecond.lastChargedDay).toBeUndefined();
          expect(await addedDay(twin.o, twin.end)).toBe(thb(amount));
          expect(await lateDay(twin.o, twin.end)).toBe(thb(amount));
        } finally {
          await swapSettings();
        }
      });
    }

    // Fable's review of PR 199 (b), a pin: the same chain with "keep the
    // customer's discount" off. Both lines are at list, so the ฿200 bike's
    // day is ฿200 on day 3 and on its day-2 twin.
    it("keep the discount off, day 3: Remainder to ฿500, then Remainder to ฿200: Extend 1 day ฿200, as on the day-2 twin", async () => {
      await swapSettings({ swap_keep_discount: false });
      try {
        const last = await firstOnDay(3, "remainder");
        expect(last.preview.lastChargedDay).toBe(true);
        const lastSecond = await thenTo(last, "remainder");
        expect(lastSecond.lastChargedDay).toBe(true);
        expect(lastSecond.total).toBe(0);
        expect(lastSecond.laterDays?.find((d) => d.option === "remainder")?.day).toBe(thb(200));
        expect(await addedDay(last.o, last.end)).toBe(thb(200));
        const twin = await firstOnDay(2, "remainder");
        const twinSecond = await thenTo(twin, "remainder");
        expect(twinSecond.lastChargedDay).toBeUndefined();
        expect(await addedDay(twin.o, twin.end)).toBe(thb(200));
      } finally {
        await swapSettings();
      }
    });

    // swapFor()'s other branch: on a 1-day rental a day earlier is before
    // the period's start, so the day-earlier swap is one at the start. That
    // twin can't be run (a swap at the pickup is refused, before_pickup, and
    // any later time is the last charged day again), so the amount alone:
    // ฿200 at the booking's 10% off.
    it("a 1-day ฿270 booking (10% off): Remainder to ฿500, then Remainder to ฿200: a day late ฿180, the dialog too", async () => {
      await swapSettings({ swap_keep_discount: true });
      try {
        const one = await swappedTo(dear.id, "remainder", { days: 1, discountBp: 1000 });
        expect(one.preview.lastChargedDay).toBe(true);
        const second = await thenTo(one, "remainder");
        expect(second.lastChargedDay).toBe(true);
        expect(second.total).toBe(0);
        expect(second.laterDays?.find((d) => d.option === "remainder")?.day).toBe(thb(180));
        expect(await lateDay(one.o, one.end)).toBe(thb(180));
      } finally {
        await swapSettings();
      }
    });

    it("day 3: Remainder to ฿500, Remainder to ฿200, Remainder back to ฿500: Extend 1 day and a day late ฿450, the dialog too, as on the day-2 twin", async () => {
      await swapSettings({ swap_keep_discount: true });
      try {
        const last = await firstOnDay(3, "remainder");
        await thenTo(last, "remainder");
        const third = await thenTo(last, "remainder", dear.id);
        expect(third.lastChargedDay).toBe(true);
        expect(third.total).toBe(0);
        expect(third.laterDays?.find((d) => d.option === "remainder")?.day).toBe(thb(450));
        expect(await addedDay(last.o, last.end)).toBe(thb(450));
        expect(await lateDay(last.o, last.end)).toBe(thb(450));
        const twin = await firstOnDay(2, "remainder");
        await thenTo(twin, "remainder");
        const twinThird = await thenTo(twin, "remainder", dear.id);
        expect(twinThird.lastChargedDay).toBeUndefined();
        expect(await addedDay(twin.o, twin.end)).toBe(thb(450));
        expect(await lateDay(twin.o, twin.end)).toBe(thb(450));
      } finally {
        await swapSettings();
      }
    });
  });

  // Issue 175: two manual swaps in a row, the first one's line at ฿0. The
  // second swap's floor never reads the first swap's ฿0 line as a 0% ratio.
  describe("issue 175: chained manual swaps", () => {
    it("฿300 for 2 days, manual to ฿500 with −฿300 typed (line ฿0), then manual to ฿200 with ฿0 typed, then a 1-day extend: ฿200", async () => {
      const first = await swappedTo(dear.id, "manual", {
        manualExtra: -thb(300),
        at: new Date(Date.now() - 10 * MIN),
      });
      const when = nowSent();
      const built = await swapFor(await ctxOf(first.o.orderId, "owner"), first.o.rentalIds[0], when, {
        unitId: freeUnit(cheap.id, when, first.end),
        option: "manual",
        manualExtra: 0,
        manualReason: "Agreed",
        leftover: "credit",
        repair: false,
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      const answer = await call(
        "swap_rental_unit",
        { p_order_id: first.o.orderId, p_rental_id: first.o.rentalIds[0], p_request: built.request },
        "owner",
      );
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(
        run(
          `select string_agg(l.amount::text, ',' order by l.period_start) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${first.o.orderId}' and c.kind = 'swap' and l.kind = 'period';`,
        ),
      ).toBe("0,0");
      expect(await addedDay(first.o, first.end)).toBe(thb(200));
    });
  });

  /** A swap of the rental now (or at `at`) to a free unit of `to`; the preview and the new line's amount. */
  async function swapNow(
    first: { o: { orderId: string; rentalIds: string[] }; end: Date },
    to: string,
    option: "remainder" | "prorated" | "no_charge" | "manual",
    more: { manualExtra?: number; at?: Date } = {},
  ) {
    const when = more.at ?? nowSent();
    const built = await swapFor(await ctxOf(first.o.orderId, "owner"), first.o.rentalIds[0], when, {
      unitId: freeUnit(to, when, first.end),
      option,
      ...(option === "manual" ? { manualExtra: more.manualExtra ?? 0, manualReason: "Agreed" } : {}),
      leftover: "credit",
      repair: false,
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call(
      "swap_rental_unit",
      { p_order_id: first.o.orderId, p_rental_id: first.o.rentalIds[0], p_request: built.request },
      "owner",
    );
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    const line = Number(
      run(
        `select l.amount from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${first.o.orderId}' and c.kind = 'swap' and l.kind = 'period' and l.period_start = '${when.toISOString()}';`,
      ),
    );
    return { preview: built.preview, line };
  }

  /** The rental's booked period lines, each "amount/list+season". */
  const bookedLines = (orderId: string) =>
    run(
      `select string_agg(l.amount::text || '/' || (l.list_price + coalesce(l.season_total, 0))::text, ',' order by l.period_start) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${orderId}' and c.kind = 'booking' and l.kind = 'period';`,
    );

  // Issue 197 (follow-up to #174, Mark 13 Dec 2026): inside a season, the
  // floor of a "keep the customer's discount" swap after a manual swap is
  // priced as Extend's (laterDayOff()): the ratio off the floor product's list
  // price, the season adjustment kept whole. A +20% season on the ฿300 bike
  // only (the ฿500 and ฿200 bikes have none), 3 days at 10% off: ฿900 + ฿180
  // season = ฿1,080, charged ฿972 (฿324 a day). The floor's day is ฿300 × 90%
  // + ฿60 = ฿330, not ฿360 × 90% = ฿324.
  describe("issue 197: a season inside the floor of a swap after a manual swap", () => {
    let seasoned: { id: string; units: string[] };
    let dearer: { id: string; units: string[] };
    let cheaper: { id: string; units: string[] };
    /** Bangkok's calendar date of `t`, n days on. */
    const dateOf = (t: number, n: number) => new Date(t + BANGKOK + n * DAY).toISOString().slice(0, 10);

    beforeAll(async () => {
      seasoned = await perDay(300, 6);
      dearer = await perDay(500, 6);
      cheaper = await perDay(200, 6);
      const { error } = await db("owner").rpc("save_price_rule", {
        p_tenant_id: shop.id,
        p_rule: {
          name: name("High season"),
          starts_on: dateOf(Date.now(), -5),
          ends_on: dateOf(Date.now(), 10),
          repeats_yearly: false,
          adjust_bp: 2000,
          product_ids: [seasoned.id],
        } as never,
      });
      if (error) throw new Error(error.message);
    });

    /** The seasoned bike for 3 days at 10% off, picked up `day` - 1 days and an hour ago. */
    const bookedOnDay = async (day: 1 | 2, first: { to: string; manualExtra: number }) =>
      swappedTo(first.to, "manual", {
        product: seasoned.id,
        days: 3,
        discountBp: 1000,
        start: new Date(Date.now() - (day - 1) * DAY - HOUR),
        at: new Date(Date.now() - 10 * MIN),
        manualExtra: first.manualExtra,
      });

    it("the booking: ฿972 of ฿1,080 (the season on its line, 10% off)", async () => {
      const first = await bookedOnDay(2, { to: dearer.id, manualExtra: -thb(324) });
      expect(bookedLines(first.o.orderId)).toBe(`${thb(972)}/${thb(1080)}`);
    });

    // A pin: Extend's own floor, the comparison the issue names.
    it("a pin: day 2, manual to ฿500 with −฿324 typed (line ฿0), then Extend 1 day: ฿330 (laterDayOff()'s floor)", async () => {
      await swapSettings({ swap_keep_discount: true });
      try {
        const first = await bookedOnDay(2, { to: dearer.id, manualExtra: -thb(324) });
        expect(
          run(
            `select string_agg(l.amount::text, ',') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${first.o.orderId}' and c.kind = 'swap' and l.kind = 'period';`,
          ),
        ).toBe("0");
        expect(await addedDay(first.o, first.end)).toBe(thb(330));
      } finally {
        await swapSettings();
      }
    });

    it("day 2: manual to ฿200 with −฿324 typed (line ฿0), then Remainder to ฿500, the discount kept: ฿330 (the floor as Extend's), not ฿324; Extend 1 day ฿330", async () => {
      await swapSettings({ swap_keep_discount: true });
      try {
        const first = await bookedOnDay(2, { to: cheaper.id, manualExtra: -thb(324) });
        const second = await swapNow(first, dearer.id, "remainder");
        expect(second.line).toBe(thb(330));
        expect(await addedDay(first.o, first.end)).toBe(thb(330));
      } finally {
        await swapSettings();
      }
    });

    it("the day-1 twin: manual to ฿200 with −฿648 typed (line ฿0), then Remainder to ฿500, the discount kept: ฿660 for 2 days, not ฿648; Extend 1 day ฿330", async () => {
      await swapSettings({ swap_keep_discount: true });
      try {
        const first = await bookedOnDay(1, { to: cheaper.id, manualExtra: -thb(648) });
        const second = await swapNow(first, dearer.id, "remainder");
        expect(second.line).toBe(thb(660));
        expect(await addedDay(first.o, first.end)).toBe(thb(330));
      } finally {
        await swapSettings();
      }
    });

    // Issue 197's comment: floorOver() prices quantity 1 where
    // vehicleDayAfter() uses the rental's quantity. A vehicle rental is always
    // quantity 1 (rentals_vehicle_quantity_check), so the two can't differ:
    // the database refuses anything else, pinned here.
    it("a vehicle rental of quantity 2 is refused by the database (23514, rentals_vehicle_quantity_check)", async () => {
      const start = new Date(Date.now() - HOUR);
      const o = await book([{ product: seasoned.id, start, end: new Date(start.getTime() + DAY) }]);
      const done = sql(
        `\\set VERBOSITY verbose\nupdate platform.rentals set quantity = 2 where id = '${o.rentalIds[0]}';`,
      );
      expect(done.failed).toMatch(/23514/);
      expect(done.failed).toContain("rentals_vehicle_quantity_check");
    });
  });

  // Issue 198 (Mark, 13 Dec 2026): "keep the customer's discount" keeps the
  // booking's discount for the rest of the booked month. A swap in month 1
  // reads its ratio from month 1's lines (a no-charge swap's line skipped to
  // the one before it), never from a later month re-issued at list (the
  // later months stay re-issued at the new bike's list price, Mark 1 Dec
  // 2026, so Extend after them is at list). 40 days of the ฿300 bike at 10%
  // off (฿270 a day); a no-charge swap to the ฿500 bike, then Remainder to
  // the ฿200 bike: ฿180 a day for the rest of month 1; Extend 1 day ฿200.
  describe("issue 198: a long rental's second swap in month 1, after a no-charge swap", () => {
    let booked: { id: string; units: string[] };
    let dearer: { id: string; units: string[] };
    let cheaper: { id: string; units: string[] };
    beforeAll(async () => {
      booked = await perDay(300, 6);
      dearer = await perDay(500, 6);
      cheaper = await perDay(200, 6);
    });

    /** Picked up `day` - 1 days and an hour ago, `days` long, a no-charge swap to the ฿500 bike 10 minutes ago. */
    const freeSwapOnDay = (day: 1 | 2, days: number) =>
      swappedTo(dearer.id, "no_charge", {
        product: booked.id,
        days,
        discountBp: 1000,
        start: new Date(Date.now() - (day - 1) * DAY - HOUR),
        at: new Date(Date.now() - 10 * MIN),
      });

    /** Month 1's length in days: the booking charge's period line, from the pickup. */
    const monthOneDays = (orderId: string, start: Date) =>
      Math.round(
        (Date.parse(
          run(
            `select to_json(l.period_end)#>>'{}' from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${orderId}' and c.kind = 'booking' and l.kind = 'period';`,
          ),
        ) -
          start.getTime()) /
          DAY,
      );

    for (const day of [2, 1] as const) {
      it(`day ${day}${day === 1 ? " (the day-1 twin)" : ""}: 40 days at 10% off, no charge to ฿500, then Remainder to ฿200, the discount kept: the rest of month 1 at ฿180 a day; Extend 1 day ฿200 (month 2 re-issued at list)`, async () => {
        await swapSettings({ swap_keep_discount: true });
        try {
          const first = await freeSwapOnDay(day, 40);
          const month = monthOneDays(first.o.orderId, first.start);
          expect(month).toBeGreaterThan(27);
          const second = await swapNow(first, cheaper.id, "remainder");
          // Days left in month 1: the days used (day 1, and day 2 when it has begun) taken off.
          expect(second.line).toBe((month - day) * thb(180));
          expect(await addedDay(first.o, first.end)).toBe(thb(200));
        } finally {
          await swapSettings();
        }
      });
    }

    // The same two swaps on a 3-day rental (a pin): the booked line is the
    // line before the no-charge one, so ฿180 for the one day left.
    it("a pin: 3 days at 10% off, day 2, no charge to ฿500, then Remainder to ฿200, the discount kept: ฿180", async () => {
      await swapSettings({ swap_keep_discount: true });
      try {
        const first = await freeSwapOnDay(2, 3);
        const second = await swapNow(first, cheaper.id, "remainder");
        expect(second.line).toBe(thb(180));
      } finally {
        await swapSettings();
      }
    });
  });

  // Issue 201 (Mark, 13 Dec 2026, decision B): a Remainder swap charges the
  // new bike's days at what a booking of that bike for those days costs, its
  // season included. With "keep the customer's discount" the ratio comes off
  // the new bike's list price and the season stays whole, as laterDayOff()
  // (decision 1: ฿500 × 90% + ฿100 = ฿550), on every branch of swapFor(), the
  // 1-day one included (the PR 202 review's comment on #201). Until this PR
  // the figure was the list remainder alone, so inside a +20% season the line
  // was ฿500 of ฿600 and Extend read it as a discount (฿516.67).
  //
  // Not pinned here, on purpose (Mark, 13 Dec 2026): any "Extend after the
  // swap" where a discount and a season fall on the same line (a separate
  // issue: lastPeriodOf() reads charged ÷ (list + season), laterDayOff()
  // takes the ratio off the list only), and any Prorated in a season
  // (issue 206's own block, below: Prorated counts the season).
  describe("issue 201: a Remainder swap in a season", () => {
    let newUp: { id: string; units: string[] };
    let newDown: { id: string; units: string[] };
    let oldUp: { id: string; units: string[] };
    /** Bangkok's calendar date of `t`, n days on. */
    const dateOf = (t: number, n: number) => new Date(t + BANGKOK + n * DAY).toISOString().slice(0, 10);

    /** A new ฿`baht`-a-day bike with a one-year-only season of `bp` from `from` to `to` (Bangkok dates). */
    async function seasoned(baht: number, units: number, bp: number, from: string, to: string) {
      const made = await perDay(baht, units);
      const { error } = await db("owner").rpc("save_price_rule", {
        p_tenant_id: shop.id,
        p_rule: {
          name: name("Season"),
          starts_on: from,
          ends_on: to,
          repeats_yearly: false,
          adjust_bp: bp,
          product_ids: [made.id],
        } as never,
      });
      if (error) throw new Error(error.message);
      return made;
    }

    beforeAll(async () => {
      // Each season covers every rental below and the day after it.
      const from = dateOf(Date.now(), -5);
      const to = dateOf(Date.now(), 10);
      newUp = await seasoned(500, 50, 2000, from, to);
      newDown = await seasoned(500, 12, -2000, from, to);
      oldUp = await seasoned(300, 12, 2000, from, to);
    });

    /** The one swap charge's period line (an order with one swap). */
    const swapLine = (orderId: string) =>
      Number(
        run(
          `select l.amount from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${orderId}' and c.kind = 'swap' and l.kind = 'period';`,
        ),
      );

    /** A 3-day booking picked up `day` - 1 days and an hour ago, swapped now. */
    const onDay = (
      day: 1 | 2 | 3,
      to: string,
      option: "remainder" | "no_charge",
      more: { product?: string; discountBp?: number } = {},
    ) =>
      swappedTo(to, option, {
        days: 3,
        start: new Date(Date.now() - (day - 1) * DAY - HOUR),
        product: more.product,
        discountBp: more.discountBp,
      });

    // Issue 201's own example and its day-earlier twin.
    it("issue 201: 2 days of the ฿300 bike, no discount, Remainder to the +20% ฿500 bike on day 1: ฿600 (not ฿500); Extend 1 day ฿600 (not ฿516.67)", async () => {
      const { o, end } = await swappedTo(newUp.id, "remainder");
      expect(swapLine(o.orderId)).toBe(thb(600));
      expect(await addedDay(o, end)).toBe(thb(600));
    });

    it("issue 201's day-earlier twin: 3 days, Remainder on day 1: ฿1,200 for the two days (not ฿1,000); Extend 1 day ฿600", async () => {
      const { o, end } = await onDay(1, newUp.id, "remainder");
      expect(swapLine(o.orderId)).toBe(thb(1200));
      expect(await addedDay(o, end)).toBe(thb(600));
    });

    // The grid on a 3-day rental: a swap on day 2 (one day left) and its
    // day-earlier twin on day 1 (two days left, the line twice the day), by
    // Remainder. `extend` is Extend 1 day afterwards, the same on both. Where
    // a discount and a season fall on the same line it is issue 205's: the
    // line records the ratio it carried, so Extend takes the same ratio off
    // the list again (฿550, not ฿558.33). Decision 1 of 14 Dec 2026: 100% off
    // (a recorded 0%) carries nothing, so Extend is at full price.
    // Rows marked "pin" are what they were before PR 202.
    const n = (x: () => { id: string }) => () => x().id;
    for (const [what, to, product, discountBp, keep, day, extend] of [
      ["+20% on the new bike, no discount, keep off", n(() => newUp), null, 0, false, 600, 600],
      ["+20% on the new bike, no discount, keep on", n(() => newUp), null, 0, true, 600, 600],
      ["+20% on the new bike, 10% off, keep off", n(() => newUp), null, 1000, false, 600, 600],
      ["+20% on the new bike, 10% off, keep on (฿500 × 90% + ฿100)", n(() => newUp), null, 1000, true, 550, 550],
      ["−20% on the new bike, no discount, keep off (a pin)", n(() => newDown), null, 0, false, 400, 400],
      ["−20% on the new bike, 10% off, keep off (a pin)", n(() => newDown), null, 1000, false, 400, 400],
      ["−20% on the new bike, 10% off, keep on (฿500 × 90% − ฿100)", n(() => newDown), null, 1000, true, 350, 350],
      ["−20% on the new bike, 100% off, keep on: clamped at ฿0 (a pin; Extend at full price)", n(() => newDown), null, 10_000, true, 0, 400],
      ["+20% on the old bike only, no discount, keep on (a pin)", n(() => dear), n(() => oldUp), 0, true, 500, 500],
      ["+20% on the old bike only, 10% off, keep on (a pin)", n(() => dear), n(() => oldUp), 1000, true, 450, 450],
      ["+20% on both bikes, no discount, keep on", n(() => newUp), n(() => oldUp), 0, true, 600, 600],
      ["+20% on both bikes, 10% off, keep on", n(() => newUp), n(() => oldUp), 1000, true, 550, 550],
    ] as const) {
      it(`${what}: day 2 ฿${day}, the day-1 twin ฿${day * 2}; Extend 1 day ฿${extend} on both`, async () => {
        await swapSettings({ swap_keep_discount: keep });
        try {
          const more = { product: product?.(), discountBp: discountBp || undefined };
          const two = await onDay(2, to(), "remainder", more);
          expect(two.preview.lastChargedDay).toBeUndefined();
          expect(swapLine(two.o.orderId)).toBe(thb(day));
          const one = await onDay(1, to(), "remainder", more);
          expect(swapLine(one.o.orderId)).toBe(thb(day * 2));
          expect(await addedDay(two.o, two.end)).toBe(thb(extend));
          expect(await addedDay(one.o, one.end)).toBe(thb(extend));
        } finally {
          await swapSettings();
        }
      });
    }

    it("a pin: No charge to the +20% bike, keep on: the line holds the old bike's unused ฿300 (day 2) and ฿600 (day 1); Extend 1 day ฿300 on both", async () => {
      await swapSettings({ swap_keep_discount: true });
      try {
        const two = await onDay(2, newUp.id, "no_charge");
        expect(swapLine(two.o.orderId)).toBe(thb(300));
        expect(await addedDay(two.o, two.end)).toBe(thb(300));
        const one = await onDay(1, newUp.id, "no_charge");
        expect(swapLine(one.o.orderId)).toBe(thb(600));
        expect(await addedDay(one.o, one.end)).toBe(thb(300));
      } finally {
        await swapSettings();
      }
    });

    // A span only partly in season (the PR 202 review's untested case): a
    // +20% season on the rental's third day alone (its calendar date: each
    // charged day belongs to the day it starts on). A swap on day 1 has two
    // days left, one in season: ฿500 + ฿600. Its twin the other way, a swap on
    // day 2, has only day 3 left, wholly in season. Extend's day 4 is out of
    // season on both: ฿500.
    for (const day of [1, 2] as const) {
      it(`partly in season: a +20% season on day 3 alone, no discount, Remainder on day ${day}: ฿${day === 1 ? "1,100" : "600"}; Extend 1 day ฿500 (out of season)`, async () => {
        const start = new Date(Date.now() - (day - 1) * DAY - HOUR);
        const dayThree = dateOf(start.getTime(), 2);
        const partly = await seasoned(500, 2, 2000, dayThree, dayThree);
        const { o, end } = await swappedTo(partly.id, "remainder", { days: 3, start });
        expect(swapLine(o.orderId)).toBe(thb(day === 1 ? 1100 : 600));
        expect(await addedDay(o, end)).toBe(thb(500));
      });
    }

    // The last charged day (issue 174's branch): a 3-day rental swapped on
    // day 3 carries the ratio of its day-2 twin, whose line is now ฿600 of
    // ฿600, so later days are ฿600 (not ฿516.67) in the dialog, on Extend and
    // late, as on the twin.
    for (const keep of [false, true]) {
      it(`the last charged day: 3 days, no discount, Remainder to the +20% bike on day 3, keep ${keep ? "on" : "off"}: the dialog, Extend 1 day and a day late ฿600, as the day-2 twin`, async () => {
        await swapSettings({ swap_keep_discount: keep });
        try {
          const last = await onDay(3, newUp.id, "remainder");
          expect(last.preview.lastChargedDay).toBe(true);
          expect(last.preview.total).toBe(0);
          expect(last.preview.laterDays?.find((d) => d.option === "remainder")?.day).toBe(thb(600));
          expect(await addedDay(last.o, last.end)).toBe(thb(600));
          expect(await lateDay(last.o, last.end)).toBe(thb(600));
          const twin = await onDay(2, newUp.id, "remainder");
          expect(twin.preview.lastChargedDay).toBeUndefined();
          expect(await addedDay(twin.o, twin.end)).toBe(thb(600));
          expect(await lateDay(twin.o, twin.end)).toBe(thb(600));
        } finally {
          await swapSettings();
        }
      });

      // swapFor()'s other branch: on a 1-day rental a day earlier is before
      // the period's start (the twin can't be run: a swap at the pickup is
      // before_pickup). With no discount it already charged the season.
      it(`a pin: a 1-day rental, no discount, Remainder to the +20% bike on its only day, keep ${keep ? "on" : "off"}: the dialog, Extend 1 day and a day late ฿600`, async () => {
        await swapSettings({ swap_keep_discount: keep });
        try {
          const one = await swappedTo(newUp.id, "remainder", { days: 1 });
          expect(one.preview.lastChargedDay).toBe(true);
          expect(one.preview.laterDays?.find((d) => d.option === "remainder")?.day).toBe(thb(600));
          expect(await addedDay(one.o, one.end)).toBe(thb(600));
          expect(await lateDay(one.o, one.end)).toBe(thb(600));
        } finally {
          await swapSettings();
        }
      });
    }

    // With 10% off and the discount kept, the ratio a last-day swap's ฿0 line
    // carries (last_day_ratio) is the day-earlier twin's line: ฿550 of ฿600
    // on both branches (the 1-day branch took 90% of the price after seasons,
    // ฿540; the other the list alone, ฿450). Extend after it: issue 205's
    // block below.
    const lastDayRatio = (orderId: string) =>
      run(
        `select (l.snapshot -> 'last_day_ratio' ->> 'charged') || '/' || (l.snapshot -> 'last_day_ratio' ->> 'price_before_discount') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${orderId}' and c.kind = 'swap' and l.kind = 'period';`,
      );
    for (const days of [3, 1] as const) {
      it(`the last charged day, ${days === 3 ? "3 days (day 3)" : "a 1-day rental"}, 10% off, keep on, Remainder to the +20% bike: the line carries ฿550 of ฿600, as the day-2 twin's ฿550`, async () => {
        await swapSettings({ swap_keep_discount: true });
        try {
          const last =
            days === 3
              ? await onDay(3, newUp.id, "remainder", { discountBp: 1000 })
              : await swappedTo(newUp.id, "remainder", { days: 1, discountBp: 1000 });
          expect(last.preview.lastChargedDay).toBe(true);
          expect(lastDayRatio(last.o.orderId)).toBe(`${thb(550)}/${thb(600)}`);
        } finally {
          await swapSettings();
        }
      });
    }

    // PR 199's chain on the last charged day with the season on the first
    // swap's bike: 3 days of the ฿300 bike, no discount, the first swap to the
    // +20% ฿500 bike, the second to the ฿200 bike (no season). Prorated cells
    // are left out here (issue 206's block below pins Prorated in a season,
    // a second swap after one included). The amount is
    // Extend 1 day and a day late, the same on day 3, its day-2 twin and in
    // the dialog.
    async function thenTo(first: Awaited<ReturnType<typeof swappedTo>>, option: "remainder" | "no_charge") {
      const when = nowSent();
      const built = await swapFor(await ctxOf(first.o.orderId, "owner"), first.o.rentalIds[0], when, {
        unitId: freeUnit(cheap.id, when, first.end),
        option,
        leftover: "credit",
        repair: false,
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      const answer = await call(
        "swap_rental_unit",
        { p_order_id: first.o.orderId, p_rental_id: first.o.rentalIds[0], p_request: built.request },
        "owner",
      );
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      return built.preview;
    }
    for (const [keep, first, second, amount] of [
      [true, "remainder", "remainder", 200],
      [true, "remainder", "no_charge", 600],
      [true, "no_charge", "remainder", 200],
      [true, "no_charge", "no_charge", 300],
      [false, "remainder", "remainder", 200],
      [false, "remainder", "no_charge", 600],
    ] as const) {
      it(`chain, keep ${keep ? "on" : "off"}: ${first} to the +20% ฿500 bike, then ${second} to ฿200 on day 3: ฿${amount}, as on the day-2 twin`, async () => {
        await swapSettings({ swap_keep_discount: keep });
        try {
          const last = await onDay(3, newUp.id, first);
          const lastSecond = await thenTo(last, second);
          expect(lastSecond.lastChargedDay).toBe(true);
          expect(lastSecond.laterDays?.find((d) => d.option === second)?.day).toBe(thb(amount));
          expect(await addedDay(last.o, last.end)).toBe(thb(amount));
          expect(await lateDay(last.o, last.end)).toBe(thb(amount));
          const twin = await onDay(2, newUp.id, first);
          const twinSecond = await thenTo(twin, second);
          expect(twinSecond.lastChargedDay).toBeUndefined();
          expect(await addedDay(twin.o, twin.end)).toBe(thb(amount));
          expect(await lateDay(twin.o, twin.end)).toBe(thb(amount));
        } finally {
          await swapSettings();
        }
      });
    }
  });

  // Issue 205 (Mark, 13 and 14 Dec 2026): a line priced through
  // laterDayOff() (an Extend, a Remainder swap with the customer's discount
  // kept) records the ratio it carried, and its floor after a manual swap
  // (`later_day_ratio`), and every later read takes that ratio again: the
  // ratio off the list price, the season kept whole (#197, decision 1 of PR
  // 208), never charged ÷ (list + season), which drifts once a season and a
  // discount meet on the line. Decision 1 of 14 Dec: a recorded 0% (100% off)
  // carries nothing, as a ฿0 booking line does. The late charge records
  // nothing (decision 2): nothing reads its ratio. Each bike here is this
  // block's own, with units for every booking below at once.
  describe("issue 205: a later day takes the same ratio again, never a drifted one", () => {
    let p300: { id: string; units: string[] };
    let p500: { id: string; units: string[] };
    let p500x: { id: string; units: string[] };
    let p400: { id: string; units: string[] };
    let cheap205: { id: string; units: string[] };
    let cheapUp205: { id: string; units: string[] };
    let oldUp205: { id: string; units: string[] };
    let oldDown205: { id: string; units: string[] };
    let newUp205: { id: string; units: string[] };
    let newDown205: { id: string; units: string[] };
    /** Bangkok's calendar date of `t`, n days on. */
    const dateOf = (t: number, n: number) => new Date(t + BANGKOK + n * DAY).toISOString().slice(0, 10);

    /** A new ฿`baht`-a-day bike with a one-year-only season of `bp` from `from` to `to` (Bangkok dates). */
    async function seasoned(baht: number, units: number, bp: number, from = dateOf(Date.now(), -5), to = dateOf(Date.now(), 12)) {
      const made = await perDay(baht, units);
      const { error } = await db("owner").rpc("save_price_rule", {
        p_tenant_id: shop.id,
        p_rule: {
          name: name("Season"),
          starts_on: from,
          ends_on: to,
          repeats_yearly: false,
          adjust_bp: bp,
          product_ids: [made.id],
        } as never,
      });
      if (error) throw new Error(error.message);
      return made;
    }

    beforeAll(async () => {
      // Each season covers every rental below, its Extends and a day late.
      p300 = await perDay(300, 32);
      p500 = await perDay(500, 10);
      p500x = await perDay(500, 4);
      p400 = await perDay(400, 4);
      cheap205 = await perDay(200, 12);
      cheapUp205 = await seasoned(200, 4, 2000);
      oldUp205 = await seasoned(300, 10, 2000);
      oldDown205 = await seasoned(300, 8, -2000);
      newUp205 = await seasoned(500, 18, 2000);
      newDown205 = await seasoned(500, 8, -2000);
    });

    type Booked = { o: { orderId: string; rentalIds: string[] }; end: Date };

    /** `days` of `product`, `discountBp` off (or a staff price change), picked up `back` days and an hour ago. */
    async function booked(product: string, days: number, discountBp?: number, more: { priceChange?: number; back?: number } = {}) {
      const start = new Date(Date.now() - (more.back ?? 0) * DAY - HOUR);
      const end = new Date(start.getTime() + days * DAY);
      const o = await book([{ product, start, end }], { discountBp, priceChange: more.priceChange });
      await pickUp(o.orderId);
      return { o, start, end };
    }

    /** One Extend of `days` days, sent through extend_rental(): its total and the new end. */
    async function extend(b: Booked, days = 1) {
      const to = new Date(b.end.getTime() + days * DAY);
      const built = await extensionFor(await ctxOf(b.o.orderId), b.o.rentalIds[0], to);
      if (!built.ok) throw new Error(JSON.stringify(built));
      const answer = await call(
        "extend_rental",
        { p_order_id: b.o.orderId, p_rental_id: b.o.rentalIds[0], p_request: built.request },
        "owner",
      );
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      return { o: b.o, end: to, total: built.preview.total };
    }

    /** `n` Extends of a day each, every one sent: their totals, and the rental as it ends. */
    async function extendTimes(b: Booked, n: number) {
      const totals: number[] = [];
      let at: Booked = b;
      for (let i = 0; i < n; i++) {
        const next = await extend(at);
        totals.push(next.total);
        at = next;
      }
      return { totals, last: at };
    }

    /** One Extend of `days` days, priced, not sent. */
    async function addedDays(b: Booked, days: number) {
      const built = await extensionFor(await ctxOf(b.o.orderId), b.o.rentalIds[0], new Date(b.end.getTime() + days * DAY));
      if (!built.ok) throw new Error(JSON.stringify(built));
      return built.preview.total;
    }

    /** A swap now of a 3-day booking of the ฿300 bike, picked up `day` - 1 days and an hour ago. */
    const swapOnDay = (
      day: 1 | 2 | 3,
      to: string,
      option: "remainder" | "manual",
      more: { discountBp?: number; manualExtra?: number; at?: Date } = {},
    ) =>
      swappedTo(to, option, {
        days: 3,
        product: p300.id,
        start: new Date(Date.now() - (day - 1) * DAY - HOUR),
        discountBp: more.discountBp,
        manualExtra: more.manualExtra,
        at: more.at,
      });

    /** The order's period lines of `kind` not void, by start: "amount". */
    const amounts = (orderId: string, kind: string) =>
      run(
        `select coalesce(string_agg(l.amount::text, ',' order by l.period_start), '') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${orderId}' and c.kind = '${kind}' and c.status <> 'void' and l.kind = 'period';`,
      );

    /** What those lines record, by start: "charged/price" and "@floor product/charged/price", or "-". */
    const recorded = (orderId: string, kind: string) =>
      run(
        `select coalesce(string_agg(coalesce((r ->> 'charged') || '/' || (r ->> 'price_before_discount') || coalesce('@' || (r -> 'floor' ->> 'product_id') || '/' || coalesce(r -> 'floor' ->> 'charged', '-') || '/' || coalesce(r -> 'floor' ->> 'price_before_discount', '-'), ''), '-'), ',' order by l.period_start), '') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id, lateral (select l.snapshot -> 'later_day_ratio' as r) x where c.order_id = '${orderId}' and c.kind = '${kind}' and c.status <> 'void' and l.kind = 'period';`,
      );

    // Extend once, twice and three times after a booking at 10% off, each
    // sent; the twin is one Extend of the two days at once.
    for (const [what, product, day, two] of [
      ["+20% season, booked at ฿324 a day: ฿330, ฿330, ฿330 (not ฿330, ฿335, ฿339.17)", () => oldUp205, 330, 660],
      ["no season, booked at ฿270 a day: ฿270, ฿270, ฿270 (a pin)", () => p300, 270, 540],
      ["−20% season, booked at ฿216 a day: ฿210, ฿210, ฿210 (not ฿210, ฿202.50, ฿193.13)", () => oldDown205, 210, 420],
    ] as const) {
      it(`Extend ×3 after 3 days at 10% off, ${what}; the twin, 2 days in one Extend, ฿${two}`, async () => {
        const b = await booked(product().id, 3, 1000);
        expect(await addedDays(b, 2)).toBe(thb(two));
        const { totals } = await extendTimes(b, 3);
        expect(totals).toEqual([thb(day), thb(day), thb(day)]);
      });
    }

    it("the Extend's line records the booking's ratio: ฿972 of ฿1,080, each time", async () => {
      const b = await booked(oldUp205.id, 3, 1000);
      await extendTimes(b, 2);
      expect(amounts(b.o.orderId, "extension")).toBe(`${thb(330)},${thb(330)}`);
      expect(recorded(b.o.orderId, "extension")).toBe(`${thb(972)}/${thb(1080)},${thb(972)}/${thb(1080)}`);
    });

    // A day late, before and after an Extend; the twin is the same day late
    // after a 4-day booking.
    for (const [what, product, day] of [
      ["+20% season: ฿330 (not ฿335 after the Extend)", () => oldUp205, 330],
      ["−20% season: ฿210 (not ฿202.50 after the Extend)", () => oldDown205, 210],
    ] as const) {
      it(`a day late after 3 days at 10% off, and after an Extend, ${what}; the twin, 4 days booked, the same`, async () => {
        const b = await booked(product().id, 3, 1000);
        expect(await lateDay(b.o, b.end)).toBe(thb(day));
        const extended = await extend(b);
        expect(extended.total).toBe(thb(day));
        expect(await lateDay(b.o, extended.end)).toBe(thb(day));
        const twin = await booked(product().id, 4, 1000);
        expect(await lateDay(twin.o, twin.end)).toBe(thb(day));
      });
    }

    // A Remainder swap with the discount kept (the booking's 90% off the new
    // bike's list, its season whole), then Extend twice; its day-1 twin.
    for (const [what, to, day] of [
      ["the +20% ฿500 bike: ฿550, then Extend ฿550, ฿550 (not ฿558.33)", () => newUp205, 550],
      ["the −20% ฿500 bike: ฿350, then Extend ฿350, ฿350 (not ฿337.50)", () => newDown205, 350],
    ] as const) {
      it(`3 days at 10% off, Remainder kept on day 2 to ${what}; the day-1 twin ฿${day * 2}, then the same`, async () => {
        await swapSettings({ swap_keep_discount: true });
        try {
          const two = await swapOnDay(2, to().id, "remainder", { discountBp: 1000 });
          expect(amounts(two.o.orderId, "swap")).toBe(`${thb(day)}`);
          expect(recorded(two.o.orderId, "swap")).toBe(`${thb(810)}/${thb(900)}`);
          expect((await extendTimes(two, 2)).totals).toEqual([thb(day), thb(day)]);
          const one = await swapOnDay(1, to().id, "remainder", { discountBp: 1000 });
          expect(amounts(one.o.orderId, "swap")).toBe(`${thb(day * 2)}`);
          expect((await extendTimes(one, 2)).totals).toEqual([thb(day), thb(day)]);
        } finally {
          await swapSettings();
        }
      });
    }

    it("a second kept Remainder, from the +20% ฿500 bike (฿550) to the ฿200 bike on day 2: ฿180, not ฿183.33; Extend ฿180; the twin, one swap to the ฿200 bike, ฿180 and ฿180", async () => {
      await swapSettings({ swap_keep_discount: true });
      try {
        const first = await swapOnDay(2, newUp205.id, "remainder", { discountBp: 1000, at: new Date(Date.now() - 10 * MIN) });
        const second = await swapNow(first, cheap205.id, "remainder");
        expect(second.line).toBe(thb(180));
        expect((await extend(first)).total).toBe(thb(180));
        const twin = await swapOnDay(2, cheap205.id, "remainder", { discountBp: 1000 });
        expect(amounts(twin.o.orderId, "swap")).toBe(`${thb(180)}`);
        expect((await extend(twin)).total).toBe(thb(180));
      } finally {
        await swapSettings();
      }
    });

    // Partly in season: a +20% season on the ฿500 bike's day 3 alone (the
    // issue's twins). Extend's day 4 is out of season: ฿450 on both.
    for (const [day, line, drift] of [
      [1, 1000, "454.55"],
      [2, 550, "458.33"],
    ] as const) {
      it(`partly in season, 10% off kept, Remainder on day ${day}: ฿${line}; Extend 1 day ฿450 (not ฿${drift})`, async () => {
        await swapSettings({ swap_keep_discount: true });
        try {
          const start = new Date(Date.now() - (day - 1) * DAY - HOUR);
          const dayThree = dateOf(start.getTime(), 2);
          const partly = await seasoned(500, 2, 2000, dayThree, dayThree);
          const s = await swappedTo(partly.id, "remainder", { days: 3, start, product: p300.id, discountBp: 1000 });
          expect(amounts(s.o.orderId, "swap")).toBe(`${thb(line)}`);
          expect(await addedDay(s.o, s.end)).toBe(thb(450));
        } finally {
          await swapSettings();
        }
      });
    }

    // The last charged day, 10% off kept, Remainder to the +20% ฿500 bike:
    // the ฿0 line records the day-2 twin's ratio (the booking's 90%), so the
    // dialog, Extend and a day late are ฿550 (not ฿558.33), as on the twin.
    // Its last_day_ratio stays ฿550 of ฿600 (pinned above).
    for (const days of [3, 1] as const) {
      it(`the last charged day, ${days === 3 ? "3 days (day 3)" : "a 1-day rental"}, 10% off kept, Remainder to the +20% bike: the dialog, Extend and a day late ฿550, as the day-2 twin`, async () => {
        await swapSettings({ swap_keep_discount: true });
        try {
          const last =
            days === 3
              ? await swapOnDay(3, newUp205.id, "remainder", { discountBp: 1000 })
              : await swappedTo(newUp205.id, "remainder", { days: 1, product: p300.id, discountBp: 1000 });
          expect(last.preview.lastChargedDay).toBe(true);
          expect(last.preview.laterDays?.find((d) => d.option === "remainder")?.day).toBe(thb(550));
          // The booking's 90%: ฿810 of ฿900 for 3 days, ฿270 of ฿300 for one.
          expect(recorded(last.o.orderId, "swap")).toBe(days === 3 ? `${thb(810)}/${thb(900)}` : `${thb(270)}/${thb(300)}`);
          expect(await addedDay(last.o, last.end)).toBe(thb(550));
          expect(await lateDay(last.o, last.end)).toBe(thb(550));
          if (days === 3) {
            const twin = await swapOnDay(2, newUp205.id, "remainder", { discountBp: 1000 });
            expect(twin.preview.lastChargedDay).toBeUndefined();
            expect(await addedDay(twin.o, twin.end)).toBe(thb(550));
            expect(await lateDay(twin.o, twin.end)).toBe(thb(550));
          }
        } finally {
          await swapSettings();
        }
      });
    }

    // Mark's pin 6a: a manual swap with −฿300 typed to the +20% ฿500 bike
    // (line ฿0, a 0% ratio), whose floor is the ฿300 bike at 90%: Extend
    // ฿270 (the floor, not ฿100), then ฿270 again (not ฿325), and a day late
    // ฿270. The twin: the two days in one Extend, ฿540.
    it("manual swap (−฿300 typed to the +20% ฿500 bike) → Extend → Extend: ฿270, ฿270 (not ฿325); a day late ฿270; the twin, 2 days at once, ฿540", async () => {
      const first = await swapOnDay(2, newUp205.id, "manual", {
        discountBp: 1000,
        manualExtra: -thb(300),
        at: new Date(Date.now() - 10 * MIN),
      });
      expect(amounts(first.o.orderId, "swap")).toBe("0");
      expect(await addedDays(first, 2)).toBe(thb(540));
      const { totals, last } = await extendTimes(first, 2);
      expect(totals).toEqual([thb(270), thb(270)]);
      expect(recorded(first.o.orderId, "extension")).toBe(
        [1, 2].map(() => `0/${thb(600)}@${p300.id}/${thb(810)}/${thb(900)}`).join(","),
      );
      expect(await lateDay(first.o, last.end)).toBe(thb(270));
    });

    // Mark's pin 6b: the same manual swap, Extend, then a kept Remainder swap
    // to the ฿200 bike. The swap falls in the booked period, whose line is
    // the manual swap's (0% with the ฿300 bike's floor at 90%): ฿200 a day,
    // the floor's lower of ฿270 and the ฿200 bike's own price. The Extend's
    // day after the period is re-issued for the ฿200 bike at its list price
    // (as a long rental's later months are), so a further Extend is ฿200.
    // The twin, both swaps on day 1, two days left: ฿400 (฿200 a day).
    for (const [day, typed, line] of [
      [2, 300, 200],
      [1, 600, 400],
    ] as const) {
      it(`manual swap (−฿${typed} typed to the +20% ฿500 bike) on day ${day} → Extend ฿270 → kept Remainder to the ฿200 bike: ฿${line}; a further Extend ฿200`, async () => {
        await swapSettings({ swap_keep_discount: true });
        try {
          const first = await swapOnDay(day, newUp205.id, "manual", {
            discountBp: 1000,
            manualExtra: -thb(typed),
            at: new Date(Date.now() - 10 * MIN),
          });
          expect(amounts(first.o.orderId, "swap")).toBe("0");
          const extended = await extend(first);
          expect(extended.total).toBe(thb(270));
          const second = await swapNow(extended, cheap205.id, "remainder");
          expect(second.line).toBe(thb(line));
          expect(await addedDay(first.o, extended.end)).toBe(thb(200));
        } finally {
          await swapSettings();
        }
      });
    }

    // Decision 1 (Mark, 14 Dec 2026): after a 100%-off booking a kept
    // Remainder charges only the season it keeps whole (฿100 on the +20%
    // bike, ฿0 at −20%), but its recorded 0% carries nothing: Extend is at
    // full price, as a 100%-off booking of that bike extended with no swap.
    for (const [what, to, line, full] of [
      ["the +20% ฿500 bike: ฿100, then Extend ฿600 (not ฿183.33)", () => newUp205, 100, 600],
      ["the −20% ฿500 bike: ฿0, then Extend ฿400 (a pin)", () => newDown205, 0, 400],
    ] as const) {
      it(`100% off, Remainder kept on day 2 to ${what}; with no swap, ฿${full} (a pin)`, async () => {
        await swapSettings({ swap_keep_discount: true });
        try {
          const s = await swapOnDay(2, to().id, "remainder", { discountBp: 10_000 });
          expect(amounts(s.o.orderId, "swap")).toBe(`${thb(line)}`);
          expect(await addedDay(s.o, s.end)).toBe(thb(full));
          const noSwap = await booked(to().id, 3, 10_000);
          expect(await addedDay(noSwap.o, noSwap.end)).toBe(thb(full));
        } finally {
          await swapSettings();
        }
      });
    }

    it("a pin: 10% off, Remainder on day 2 to the +20% ฿500 bike with the discount not kept: ฿600, then Extend ฿600, ฿600; nothing recorded", async () => {
      await swapSettings({ swap_keep_discount: false });
      try {
        const s = await swapOnDay(2, newUp205.id, "remainder", { discountBp: 1000 });
        expect(amounts(s.o.orderId, "swap")).toBe(`${thb(600)}`);
        expect(recorded(s.o.orderId, "swap")).toBe("-");
        expect((await extendTimes(s, 2)).totals).toEqual([thb(600), thb(600)]);
      } finally {
        await swapSettings();
      }
    });

    it("a pin: a staff price change on the rental (฿1,080 changed to ฿810, 25% off) is carried, ฿270 and ฿270, and records nothing", async () => {
      const b = await booked(oldUp205.id, 3, undefined, { priceChange: thb(810) });
      expect((await extendTimes(b, 2)).totals).toEqual([thb(270), thb(270)]);
      expect(recorded(b.o.orderId, "extension")).toBe("-,-");
    });

    // Fable's fault 1 (review of PR 213, Mark, 14 Dec 2026): a second manual
    // swap after a floored Extend keeps the first floor. The ฿300 bike, no
    // discount, manual to the ฿500 bike with −฿300 typed (line ฿0), Extend
    // (฿300 a day, the floor: the line records 0% with the ฿300 bike's
    // floor), then on the first added day manual to the ฿200 bike with the
    // unused part typed off (line ฿0). The second swap's floor is the ฿500
    // bike at the Extend line's ratio read as before (฿300 of ฿500), so a
    // later day is the lower of ฿300 and the ฿200 bike's own: ฿200, never ฿0
    // (its bare recorded 0%). One day left after the second swap (an Extend
    // of 2 days) and its day-earlier twin, two days left (an Extend of 3).
    // The booked end is 40 seconds ahead, so the second swap waits for it
    // (and for the margin "now" is sent back by).
    describe("Fable's fault 1: a second manual swap after a floored Extend keeps the first floor", () => {
      const state = new Map<"one" | "two", Booked>();

      beforeAll(async () => {
        const end = Date.now() + 40_000;
        const firsts = new Map<"one" | "two", Booked>();
        for (const [key, days] of [
          ["one", 2],
          ["two", 3],
        ] as const) {
          const start = new Date(end - 2 * DAY);
          const first = await swappedTo(p500.id, "manual", {
            days: 2,
            start,
            at: new Date(start.getTime() + HOUR),
            product: p300.id,
            manualExtra: -thb(300),
          });
          expect(amounts(first.o.orderId, "swap")).toBe("0");
          const extended = await extend(first, days);
          expect(extended.total).toBe(thb(300 * days));
          firsts.set(key, extended);
        }
        // Past the booked end by more than the 30 seconds "now" is sent back
        // (nowSent()), so the second swap falls in the added days.
        await new Promise((r) => setTimeout(r, Math.max(0, end + 40_000 - Date.now())));
        for (const [key, left] of [
          ["one", 1],
          ["two", 2],
        ] as const) {
          const extended = firsts.get(key)!;
          const second = await swapNow(extended, cheap205.id, "manual", { manualExtra: -thb(300 * left) });
          expect(second.line).toBe(0);
          state.set(key, extended);
        }
      }, 180_000);

      it("Extend 1 day after the second manual swap: ฿200 (not ฿0); the day-earlier twin ฿200", async () => {
        expect(await addedDay(state.get("one")!.o, state.get("one")!.end)).toBe(thb(200));
        expect(await addedDay(state.get("two")!.o, state.get("two")!.end)).toBe(thb(200));
      });

      it("a day late in the same state: ฿200 (not ฿0); the day-earlier twin ฿200", async () => {
        expect(await lateDay(state.get("one")!.o, state.get("one")!.end)).toBe(thb(200));
        expect(await lateDay(state.get("two")!.o, state.get("two")!.end)).toBe(thb(200));
      });

      it("a kept Remainder off the second manual line to another ฿500 bike: ฿300 for the day left (not ฿0); the day-earlier twin ฿600 for two", async () => {
        await swapSettings({ swap_keep_discount: true });
        try {
          expect((await swapNow(state.get("one")!, p500x.id, "remainder")).line).toBe(thb(300));
          expect((await swapNow(state.get("two")!, p500x.id, "remainder")).line).toBe(thb(600));
        } finally {
          await swapSettings();
        }
      });
    });

    // Fable's fault 2 (Mark's rule, 14 Dec 2026): decision 1 (a recorded 0%
    // carries nothing) is for the days after the booked period only, Extend
    // and the late charge. Inside the booked period "keep the customer's
    // discount" keeps the same ratio again, 0% included, as #198 keeps the
    // booking's discount for the rest of the booked period. The ฿300 bike, 3
    // days, 100% off; a kept Remainder to the ฿500 bike, then in the same
    // period a kept Remainder to the ฿200 bike: with no season ฿0 and ฿0
    // (not ฿200); with a +20% season on both new bikes the seasons only, ฿100
    // and ฿40 a day (not ฿240). Extend after either at full price (a pin).
    for (const [what, first, second, one, two, full] of [
      ["no season", () => p500, () => cheap205, 0, 0, 200],
      ["+20% on both new bikes", () => newUp205, () => cheapUp205, 100, 40, 240],
    ] as const) {
      for (const day of [2, 1] as const) {
        const left = 3 - day;
        it(`fault 2, 100% off, ${what}, day ${day}${day === 1 ? " (the day-earlier twin)" : ""}: kept Remainder to ฿500 ฿${one * left}, then to ฿200 ฿${two * left}; Extend at full price ฿${full}`, async () => {
          await swapSettings({ swap_keep_discount: true });
          try {
            const s = await swapOnDay(day, first().id, "remainder", { discountBp: 10_000, at: new Date(Date.now() - 10 * MIN) });
            expect(amounts(s.o.orderId, "swap")).toBe(`${thb(one * left)}`);
            expect((await swapNow(s, second().id, "remainder")).line).toBe(thb(two * left));
            expect(await addedDay(s.o, s.end)).toBe(thb(full));
          } finally {
            await swapSettings();
          }
        });
      }
    }

    // Fable's fault 3 (re-check of PR 213, Mark's decision 1, 14 Dec 2026):
    // after the booked period a recorded 0% carries nothing, the floor's
    // included. The ฿300 bike, 3 days, 100% off: a kept Remainder to the ฿500
    // bike (฿0), a manual swap to the ฿200 bike with ฿0 typed (line ฿0), then
    // a kept Remainder to the ฿400 bike in the same period: ฿0 inside the
    // period (its floor, the ฿500 bike, read at the recorded 0%), but a day
    // after it is the lower of the ฿500 bike at full price and the ฿400
    // bike's own: ฿400, never ฿0. Day 2 (one day left) and its day-earlier
    // twin, day 1 (two days left).
    describe("Fable's fault 3: after the booked period a floor recorded at 0% carries nothing", () => {
      const state = new Map<1 | 2, Booked>();

      beforeAll(async () => {
        await swapSettings({ swap_keep_discount: true });
        try {
          for (const day of [2, 1] as const) {
            const left = 3 - day;
            const s = await swapOnDay(day, p500.id, "remainder", { discountBp: 10_000, at: new Date(Date.now() - 10 * MIN) });
            expect(amounts(s.o.orderId, "swap")).toBe("0");
            expect((await swapNow(s, cheap205.id, "manual", { manualExtra: 0, at: new Date(Date.now() - 5 * MIN) })).line).toBe(0);
            expect((await swapNow(s, p400.id, "remainder")).line, `day ${day}, ${left} left`).toBe(0);
            state.set(day, s);
          }
        } finally {
          await swapSettings();
        }
      }, 180_000);

      it("the kept Remainder to the ฿400 bike inside the period: ฿0 (a pin); the day-earlier twin ฿0", () => {
        for (const day of [2, 1] as const)
          expect(amounts(state.get(day)!.o.orderId, "swap"), `day ${day}`).toBe("0,0,0");
      });

      it("Extend 1 day: ฿400 (not ฿0); the day-earlier twin ฿400", async () => {
        for (const day of [2, 1] as const) expect(await addedDay(state.get(day)!.o, state.get(day)!.end), `day ${day}`).toBe(thb(400));
      });

      it("a day late in the same state: ฿400 (not ฿0); the day-earlier twin ฿400", async () => {
        for (const day of [2, 1] as const) expect(await lateDay(state.get(day)!.o, state.get(day)!.end), `day ${day}`).toBe(thb(400));
      });

      // The dialog prices later days on the last charged day only: the first
      // two swaps on day 2, the third on day 3 (its ฿0 line records the
      // ratio a swap a day earlier would carry, the same floor).
      it("the dialog's later day for Remainder on the last charged day, in that state: ฿400 (not ฿0); then Extend ฿400", async () => {
        await swapSettings({ swap_keep_discount: true });
        try {
          const start = new Date(Date.now() - 2 * DAY - HOUR);
          const s = await swappedTo(p500.id, "remainder", {
            days: 3,
            product: p300.id,
            start,
            discountBp: 10_000,
            at: new Date(start.getTime() + DAY + HOUR),
          });
          expect(amounts(s.o.orderId, "swap")).toBe("0");
          expect((await swapNow(s, cheap205.id, "manual", { manualExtra: 0, at: new Date(start.getTime() + DAY + 2 * HOUR) })).line).toBe(0);
          const when = nowSent();
          const built = await swapFor(await ctxOf(s.o.orderId, "owner"), s.o.rentalIds[0], when, {
            unitId: freeUnit(p400.id, when, s.end),
            option: "remainder",
            leftover: "credit",
            repair: false,
          });
          if (!built.ok) throw new Error(JSON.stringify(built));
          expect(built.preview.lastChargedDay).toBe(true);
          expect(built.preview.laterDays?.find((d) => d.option === "remainder")?.day).toBe(thb(400));
          expect((await swapNow(s, p400.id, "remainder")).line).toBe(0);
          expect(await addedDay(s.o, s.end)).toBe(thb(400));
        } finally {
          await swapSettings();
        }
      });
    });

    // Fable's non-blocking note: when the old bike can't be priced, swapFor()
    // has no period and the swap targets ฿0; it must record no ratio, though
    // the period's line recorded one. Reached through the real path: a kept
    // Remainder to a bike of its own, which is then made unpriceable through
    // save_product_pricing (its pricing method set to none), then a second
    // kept Remainder off it.
    it("the old bike unpriceable (no period): a second kept Remainder records no later_day_ratio", async () => {
      await swapSettings({ swap_keep_discount: true });
      try {
        const own = await perDay(500, 2);
        const s = await swapOnDay(2, own.id, "remainder", { discountBp: 1000, at: new Date(Date.now() - 10 * MIN) });
        expect(recorded(s.o.orderId, "swap")).toBe(`${thb(810)}/${thb(900)}`);
        const { data, error } = await db("owner").rpc("save_product_pricing", {
          p_product_id: own.id,
          p_settings: { pricing_method: null } as never,
        });
        if (error) throw new Error(error.message);
        expect(data, JSON.stringify(data)).not.toMatchObject({ ok: false });
        await swapNow(s, cheap205.id, "remainder");
        expect(recorded(s.o.orderId, "swap")).toBe(`${thb(810)}/${thb(900)},-`);
      } finally {
        await swapSettings();
      }
    });
  });

  // Issue 206 (Mark, 14 Dec 2026): Prorated counts the season on every path.
  // Prorated = the unused part + the two bikes' list difference for the
  // period × the remaining share of its days (one rounding, as before) + each
  // bike's season adjustment on the days left, taken whole and never scaled
  // (decision 1: a period partly in season counts only the days left). The
  // 1-day branch already did (฿300 + (฿600 − ฿300) = ฿600); a 3-day rental's
  // last charged day and the real day-2 swap took the list alone (฿500, then
  // Extend ฿516.67). The swap's own unused part is unchanged on every path;
  // a reader after the swap that takes the Prorated line as its charged
  // amount (an early return, a second swap) moves with the line (decision 2).
  // This block's bikes and seasons are its own, with units for every booking
  // below at once; each booking is at a fixed offset from now, no random day.
  describe("issue 206: Prorated counts the season on every path", () => {
    let p300: { id: string; units: string[] };
    let p500: { id: string; units: string[] };
    let cheap: { id: string; units: string[] };
    let oldUp: { id: string; units: string[] };
    let oldDown: { id: string; units: string[] };
    let newUp: { id: string; units: string[] };
    let newDown: { id: string; units: string[] };
    let cheapUp: { id: string; units: string[] };
    /** Minor units of an amount in baht with satang (thb() of a decimal can carry float noise). */
    const sat = (baht: number) => Math.round(baht * 100);
    /** Bangkok's calendar date of `t`, n days on. */
    const dateOf = (t: number, n: number) => new Date(t + BANGKOK + n * DAY).toISOString().slice(0, 10);

    async function seasonOn(productId: string, bp: number, from: string, to: string) {
      const { error } = await db("owner").rpc("save_price_rule", {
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

    /** A new ฿`baht`-a-day bike with a one-year-only season of `bp` from `from` to `to` (Bangkok dates). */
    async function seasoned(baht: number, units: number, bp: number, from = dateOf(Date.now(), -5), to = dateOf(Date.now(), 12)) {
      const made = await perDay(baht, units);
      await seasonOn(made.id, bp, from, to);
      return made;
    }

    beforeAll(async () => {
      // Each season covers every rental below, its Extends and a day late.
      p300 = await perDay(300, 64);
      p500 = await perDay(500, 34);
      cheap = await perDay(200, 4);
      oldUp = await seasoned(300, 28, 2000);
      oldDown = await seasoned(300, 10, -2000);
      newUp = await seasoned(500, 36, 2000);
      newDown = await seasoned(500, 16, -2000);
      cheapUp = await seasoned(200, 8, 2000);
    });

    /** The one swap charge's period line (an order with one swap). */
    const swapLine = (orderId: string) =>
      Number(
        run(
          `select l.amount from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${orderId}' and c.kind = 'swap' and l.kind = 'period';`,
        ),
      );

    /** A 3-day booking of `from`, `discountBp` off, picked up `day` - 1 days and an hour ago, swapped now to `to`. */
    const onDay = (day: 1 | 2 | 3, from: string, to: string, discountBp?: number, option: "prorated" | "remainder" = "prorated") =>
      swappedTo(to, option, {
        days: 3,
        product: from,
        start: new Date(Date.now() - (day - 1) * DAY - HOUR),
        discountBp,
      });

    // The grid: a 3-day booking swapped by Prorated on day 2 (one day left),
    // its day-1 twin (two days left) and the last charged day (day 3, whose
    // later days carry the day-2 twin's figure). `u2`/`u1` are the swap's own
    // unused part on day 2 and day 1, the same as before #206 on every row.
    // `later` is Extend 1 day and a day late after day 2, day 1 and day 3, and
    // the dialog's later day on day 3. Each row runs with the shop keeping the
    // customer's discount and not: Prorated is never discounted, so both are
    // the same. "pin" rows are what they were before #206.
    const n = (x: () => { id: string }) => () => x().id;
    for (const [what, from, to, discountBp, d2, d1, later, u2, u1] of [
      ["+20% on the new bike, no discount (not ฿500, ฿1,000; ฿516.67)", n(() => p300), n(() => newUp), 0, 600, 1200, 600, 300, 600],
      ["+20% on the new bike, 10% off (not ฿470, ฿940; ฿491.67)", n(() => p300), n(() => newUp), 1000, 570, 1140, 575, 270, 540],
      ["−20% on the new bike, no discount (a pin: capped at the line's price)", n(() => p300), n(() => newDown), 0, 400, 800, 400, 300, 600],
      ["−20% on the new bike, 10% off (not ฿400, ฿800; ฿400)", n(() => p300), n(() => newDown), 1000, 370, 740, 362.5, 270, 540],
      ["+20% on the old bike, no discount (a pin: capped at the line's price)", n(() => oldUp), n(() => p500), 0, 500, 1000, 500, 360, 720],
      ["+20% on the old bike, 10% off (not ฿500, ฿1,000; ฿500)", n(() => oldUp), n(() => p500), 1000, 464, 928, 464, 324, 648],
      ["−20% on the old bike, no discount (not ฿440, ฿880; ฿440)", n(() => oldDown), n(() => p500), 0, 500, 1000, 500, 240, 480],
      ["+20% on both bikes, no discount (not ฿560, ฿1,120; ฿566.67)", n(() => oldUp), n(() => newUp), 0, 600, 1200, 600, 360, 720],
      ["+20% on both bikes, 10% off (not ฿524, ฿1,048; ฿536.67)", n(() => oldUp), n(() => newUp), 1000, 564, 1128, 570, 324, 648],
      ["no season, no discount (a pin)", n(() => p300), n(() => p500), 0, 500, 1000, 500, 300, 600],
      ["no season, 10% off (a pin)", n(() => p300), n(() => p500), 1000, 470, 940, 470, 270, 540],
    ] as const) {
      for (const keep of [false, true]) {
        it(`Prorated, ${what}, keep ${keep ? "on" : "off"}: day 2 ฿${d2}, the day-1 twin ฿${d1}, unused ฿${u2} and ฿${u1} (unchanged); Extend, a day late and day 3's later day ฿${later}`, async () => {
          await swapSettings({ swap_keep_discount: keep });
          try {
            const two = await onDay(2, from(), to(), discountBp || undefined);
            expect(two.preview.lastChargedDay).toBeUndefined();
            expect(two.preview.unusedCredit).toBe(sat(u2));
            expect(swapLine(two.o.orderId)).toBe(sat(d2));
            expect(await addedDay(two.o, two.end)).toBe(sat(later));
            expect(await lateDay(two.o, two.end)).toBe(sat(later));
            const one = await onDay(1, from(), to(), discountBp || undefined);
            expect(one.preview.unusedCredit).toBe(sat(u1));
            expect(swapLine(one.o.orderId)).toBe(sat(d1));
            expect(await addedDay(one.o, one.end)).toBe(sat(later));
            const last = await onDay(3, from(), to(), discountBp || undefined);
            expect(last.preview.lastChargedDay).toBe(true);
            expect(last.preview.total).toBe(0);
            expect(last.preview.unusedCredit).toBe(0);
            expect(last.preview.laterDays?.find((d) => d.option === "prorated")?.day).toBe(sat(later));
            expect(await addedDay(last.o, last.end)).toBe(sat(later));
            expect(await lateDay(last.o, last.end)).toBe(sat(later));
          } finally {
            await swapSettings();
          }
        });
      }
    }

    // A cheaper bike in a season: the ฿200 bike at +20% (฿240). What the old
    // bike's unused part leaves over is kept as credit (the swap charge's
    // total, below 0): ฿60 on day 2 (not ฿100), ฿120 on day 1 (not ฿200).
    it("Prorated to the +20% ฿200 bike, no discount: day 2 ฿240 (not ฿200), ฿60 kept as credit (not ฿100); the day-1 twin ฿480 (not ฿400), ฿120 kept (not ฿200); unused ฿300 and ฿600 (unchanged); Extend and day 3's later day ฿240 (not ฿206.67)", async () => {
      const two = await onDay(2, p300.id, cheapUp.id);
      expect(two.preview.unusedCredit).toBe(sat(300));
      expect(swapLine(two.o.orderId)).toBe(sat(240));
      expect(two.preview.total).toBe(-sat(60));
      expect(await addedDay(two.o, two.end)).toBe(sat(240));
      const one = await onDay(1, p300.id, cheapUp.id);
      expect(one.preview.unusedCredit).toBe(sat(600));
      expect(swapLine(one.o.orderId)).toBe(sat(480));
      expect(one.preview.total).toBe(-sat(120));
      expect(await addedDay(one.o, one.end)).toBe(sat(240));
      const last = await onDay(3, p300.id, cheapUp.id);
      expect(last.preview.laterDays?.find((d) => d.option === "prorated")?.day).toBe(sat(240));
      expect(await addedDay(last.o, last.end)).toBe(sat(240));
    });

    // Decision 1: a period only partly in season counts the season on the
    // days left alone. A +20% season on the new bike's day 3 alone (its
    // calendar date; each charged day belongs to the day it starts on):
    // day 2 has day 3 left, wholly in season (฿600); day 1 has days 2 and 3
    // left, one in season (฿500 + ฿600); day 3's later days carry the day-2
    // twin's. Extend's day 4 is out of season: ฿500 on all three.
    for (const [day, line, before, beforeLater] of [
      [2, 600, 500, 416.67],
      [1, 1100, 1000, 454.55],
      [3, 0, 0, 416.67],
    ] as const) {
      it(`partly in season: +20% on the new bike's day 3 alone, no discount, Prorated on day ${day}: ${day === 3 ? "the last charged day, its later day" : `the line ฿${line} (not ฿${before})`}; Extend 1 day ฿500 (not ฿${beforeLater})`, async () => {
        const start = new Date(Date.now() - (day - 1) * DAY - HOUR);
        const partly = await perDay(500, 2);
        await seasonOn(partly.id, 2000, dateOf(start.getTime(), 2), dateOf(start.getTime(), 2));
        const s = await swappedTo(partly.id, "prorated", { days: 3, start, product: p300.id });
        expect(s.preview.unusedCredit).toBe(day === 3 ? 0 : sat(day === 2 ? 300 : 600));
        if (day === 3) {
          expect(s.preview.lastChargedDay).toBe(true);
          expect(s.preview.laterDays?.find((d) => d.option === "prorated")?.day).toBe(sat(500));
        } else expect(swapLine(s.o.orderId)).toBe(sat(line));
        expect(await addedDay(s.o, s.end)).toBe(sat(500));
      });
    }

    // A pin for (C): a season on a day already used counts nothing. A +20%
    // season on the new bike's day 1 alone: day 2 has day 3 left, day 1 has
    // days 2 and 3 left, none in season.
    for (const [day, line] of [
      [2, 500],
      [1, 1000],
    ] as const) {
      it(`a pin: +20% on the new bike's day 1 alone (a day used), Prorated on day ${day}: the line ฿${line}; Extend 1 day ฿500`, async () => {
        const start = new Date(Date.now() - (day - 1) * DAY - HOUR);
        const used = await perDay(500, 2);
        await seasonOn(used.id, 2000, dateOf(start.getTime(), 0), dateOf(start.getTime(), 0));
        const s = await swappedTo(used.id, "prorated", { days: 3, start, product: p300.id });
        expect(swapLine(s.o.orderId)).toBe(sat(line));
        expect(await addedDay(s.o, s.end)).toBe(sat(500));
      });
    }

    // The 1-day branch (a 1-day rental swapped on its only day, the last
    // charged day): it already counted the season. Pins, the same as the
    // 3-day rows above once those count it too: the paths agree.
    for (const [what, from, to, discountBp, later] of [
      ["+20% on the new bike, no discount", n(() => p300), n(() => newUp), 0, 600],
      ["+20% on the new bike, 10% off", n(() => p300), n(() => newUp), 1000, 575],
      ["−20% on the new bike, 10% off", n(() => p300), n(() => newDown), 1000, 362.5],
      ["−20% on the old bike, no discount", n(() => oldDown), n(() => p500), 0, 500],
      ["+20% on both bikes, 10% off", n(() => oldUp), n(() => newUp), 1000, 570],
    ] as const) {
      for (const keep of [false, true]) {
        it(`a pin: a 1-day rental, ${what}, keep ${keep ? "on" : "off"}, Prorated on its only day: the dialog, Extend 1 day and a day late ฿${later}`, async () => {
          await swapSettings({ swap_keep_discount: keep });
          try {
            const one = await swappedTo(to(), "prorated", { days: 1, product: from(), discountBp: discountBp || undefined });
            expect(one.preview.lastChargedDay).toBe(true);
            expect(one.preview.total).toBe(0);
            expect(one.preview.laterDays?.find((d) => d.option === "prorated")?.day).toBe(sat(later));
            expect(await addedDay(one.o, one.end)).toBe(sat(later));
            expect(await lateDay(one.o, one.end)).toBe(sat(later));
          } finally {
            await swapSettings();
          }
        });
      }
    }

    // Inside and after the booked period: Extend twice after a day-2 swap,
    // each sent. A Prorated line records no ratio, so the first Extend reads
    // the line (฿570 of ฿600) and records it; the second takes it again.
    it("+20% on the new bike, 10% off, Prorated on day 2 (฿570), then Extend twice, each sent: ฿575, ฿575 (not ฿491.67, ฿491.67)", async () => {
      const two = await onDay(2, p300.id, newUp.id, 1000);
      expect(swapLine(two.o.orderId)).toBe(sat(570));
      const totals: number[] = [];
      let at = { o: two.o, end: two.end };
      for (let i = 0; i < 2; i++) {
        const to = new Date(at.end.getTime() + DAY);
        const built = await extensionFor(await ctxOf(at.o.orderId), at.o.rentalIds[0], to);
        if (!built.ok) throw new Error(JSON.stringify(built));
        const answer = await call(
          "extend_rental",
          { p_order_id: at.o.orderId, p_rental_id: at.o.rentalIds[0], p_request: built.request },
          "owner",
        );
        expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
        totals.push(built.preview.total);
        at = { o: at.o, end: to };
      }
      expect(totals).toEqual([sat(575), sat(575)]);
    });

    /** A 3-day booking of the ฿300 bike, picked up a day and an hour ago, swapped by Prorated to the +20% ฿500 bike an hour after the pickup (day 1). */
    async function proratedOnDayOne(discountBp?: number) {
      const start = new Date(Date.now() - DAY - HOUR);
      const first = await swappedTo(newUp.id, "prorated", { days: 3, start, product: p300.id, discountBp, at: new Date(start.getTime() + HOUR) });
      expect(first.preview.unusedCredit).toBe(sat(discountBp ? 540 : 600));
      return first;
    }

    // Decision 2: the swap's own unused part stays; a reader after the swap
    // that takes the Prorated line as its charged amount moves with the line.
    it("decision 2: Prorated on day 1 to the +20% bike (the line ฿1,200, not ฿1,000), then an early return on day 2: a credit of ฿600 (not ฿500)", async () => {
      const first = await proratedOnDayOne();
      expect(swapLine(first.o.orderId)).toBe(sat(1200));
      const built = await earlyReturnFor(await ctxOf(first.o.orderId, "owner"), first.o.rentalIds[0], nowSent(), "credit");
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.preview.credit).toBe(sat(600));
    });

    // A second swap, by Remainder, after a day-1 Prorated swap (10% off: the
    // line ฿1,140 of ฿1,200, not ฿940): its unused part is the line × the
    // unused half, ฿570 (not ฿470); with the discount kept the ฿200 bike's
    // day is ฿200 × 95% = ฿190 (not ฿156.67); not kept, ฿200 either way.
    for (const [keep, line, before] of [
      [true, 190, 156.67],
      [false, 200, 200],
    ] as const) {
      it(`Prorated on day 1 to the +20% bike at 10% off (฿1,140), then Remainder to the ฿200 bike on day 2, keep ${keep ? "on" : "off"}: unused ฿570 (not ฿470), the line ฿${line}${line === before ? " (a pin)" : ` (not ฿${before})`}`, async () => {
        await swapSettings({ swap_keep_discount: keep });
        try {
          const first = await proratedOnDayOne(1000);
          expect(swapLine(first.o.orderId)).toBe(sat(1140));
          const second = await swapNow(first, cheap.id, "remainder");
          expect(second.preview.unusedCredit).toBe(sat(570));
          expect(second.line).toBe(sat(line));
        } finally {
          await swapSettings();
        }
      });
    }

    // A month-long booking at a monthly rate (the owner's swap example's
    // lists: A ฿3,000 a month, B ฿3,500), 30 days priced by the list (its day
    // 30 is the monthly price), swapped on day 16 by Prorated to B, whose +20%
    // season covers days 25 to 30 (6 of the 14 days left). The figure:
    // unused 3,000 × (3,000 − 1,690) ÷ 3,000 = ฿1,310; the list difference
    // (3,500 − 3,000) × 14 ÷ 30 = ฿233.33; B's season on the days left, its
    // continuation 3,500 − 1,930 = ฿1,570 × 20% × 6 ÷ 14 = ฿134.57: ฿1,677.90
    // (not ฿1,543.33). Extend to two months from the pickup (B's month,
    // ฿3,500, out of season) at the line's ratio of ฿1,704.57: ฿3,445.24 (not
    // ฿3,168.93). The day-15 twin: unused ฿1,410, ฿250, season 1,690 × 20% ×
    // 6 ÷ 15 = ฿135.20: ฿1,795.20 (not ฿1,660); Extend ฿3,442.47 (not ฿3,183.21).
    const LIST_A = [300, 400, 500, 600, 700, 800, 900, 990, 1070, 1160, 1240, 1330, 1410, 1500, 1590, 1690, 1780, 1880, 1970, 2060, 2160, 2250, 2340, 2440, 2530, 2630, 2720, 2810, 2910, 3000];
    const LIST_B = [350, 460, 570, 680, 780, 890, 1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700, 1810, 1930, 2040, 2150, 2260, 2380, 2490, 2600, 2710, 2830, 2940, 3050, 3160, 3280, 3390, 3500];
    async function listBike(days: readonly number[], units: number) {
      const made = await vehicle(shop, units);
      const priced = await db("owner").rpc("save_product_pricing", {
        p_product_id: made.id,
        p_settings: {
          pricing_method: "tiered",
          own_list: { days: days.map((v, i) => ({ day: i + 1, value: thb(v), source: "manual" })) },
        } as never,
      });
      if (priced.error) throw new Error(priced.error.message);
      return made;
    }
    for (const [day, unused, line, before, extend, extendBefore] of [
      [16, 1310, 1677.9, 1543.33, 3445.24, 3168.93],
      [15, 1410, 1795.2, 1660, 3442.47, 3183.21],
    ] as const) {
      it(`a month at a monthly rate, Prorated on day ${day}${day === 15 ? " (the day-earlier twin)" : ""} to B with +20% on days 25 to 30: unused ฿${unused} (unchanged), the line ฿${line} (not ฿${before}); Extend to the second month ฿${extend} (not ฿${extendBefore})`, async () => {
        const start = new Date(Date.now() - 15 * DAY - HOUR);
        const a = await listBike(LIST_A, 1);
        const b = await listBike(LIST_B, 1);
        await seasonOn(b.id, 2000, dateOf(start.getTime(), 24), dateOf(start.getTime(), 29));
        const s = await swappedTo(b.id, "prorated", {
          days: 30,
          start,
          product: a.id,
          at: day === 15 ? new Date(Date.now() - DAY) : undefined,
        });
        expect(s.preview.unusedCredit).toBe(sat(unused));
        expect(swapLine(s.o.orderId)).toBe(sat(line));
        const wall = new Date(start.getTime() + BANGKOK);
        const twoMonths = new Date(
          Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth() + 2, wall.getUTCDate(), wall.getUTCHours(), wall.getUTCMinutes(), wall.getUTCSeconds(), wall.getUTCMilliseconds()) - BANGKOK,
        );
        // Only where the date exists two months on (a 29th to 31st may not).
        if (new Date(twoMonths.getTime() + BANGKOK).getUTCDate() === wall.getUTCDate()) {
          const built = await extensionFor(await ctxOf(s.o.orderId), s.o.rentalIds[0], twoMonths);
          if (!built.ok) throw new Error(JSON.stringify(built));
          expect(built.preview.total).toBe(sat(extend));
        }
      });
    }

    // The shop doesn't offer Prorated: a pin, nothing changes. The last
    // charged day's dialog has no Prorated row, and a Prorated swap sent is
    // refused by the database (not_allowed), nothing written.
    it("a pin: a shop offering Remainder and No charge only: day 3's dialog shows no Prorated row; a Prorated swap on day 2 is refused not_allowed", async () => {
      await swapSettings({ swap_options: ["remainder", "no_charge"], swap_default: "remainder" });
      try {
        const last = await onDay(3, p300.id, newUp.id, undefined, "remainder");
        expect(last.preview.laterDays?.map((d) => d.option)).toEqual(["remainder", "no_charge"]);
        const start = new Date(Date.now() - DAY - HOUR);
        const end = new Date(start.getTime() + 3 * DAY);
        const o = await book([{ product: p300.id, start, end }]);
        await pickUp(o.orderId);
        const when = nowSent();
        const built = await swapFor(await ctxOf(o.orderId, "owner"), o.rentalIds[0], when, {
          unitId: freeUnit(newUp.id, when, end),
          option: "prorated",
          leftover: "credit",
          repair: false,
        });
        if (!built.ok) throw new Error(JSON.stringify(built));
        const answer = await call(
          "swap_rental_unit",
          { p_order_id: o.orderId, p_rental_id: o.rentalIds[0], p_request: built.request },
          "owner",
        );
        expect(answer).toMatchObject({ ok: false, reason: "not_allowed" });
        expect(swapCharges(o.orderId)).toBe(0);
      } finally {
        await swapSettings();
      }
    });

    // Addition f: the old bike's season is read from its quote over the days
    // left. That quote is made only where the old bike has prices (the
    // period exists), from the same price rows, so it cannot fail with real
    // rows; swapFor() refuses (cant_be_priced) if it ever does, as the 1-day
    // branch's oldPlain. The reachable neighbour, a pin: the old bike made
    // unpriceable after the pickup, Prorated on day 2 is priced as before #206.
    it("a pin: the old bike unpriceable after the pickup, Prorated on day 2 to the +20% bike: as before (nothing carried, ฿0)", async () => {
      const own = await perDay(300, 1);
      const start = new Date(Date.now() - DAY - HOUR);
      const end = new Date(start.getTime() + 3 * DAY);
      const o = await book([{ product: own.id, start, end }]);
      await pickUp(o.orderId);
      const { data, error } = await db("owner").rpc("save_product_pricing", {
        p_product_id: own.id,
        p_settings: { pricing_method: null } as never,
      });
      if (error) throw new Error(error.message);
      expect(data, JSON.stringify(data)).not.toMatchObject({ ok: false });
      const when = nowSent();
      const built = await swapFor(await ctxOf(o.orderId, "owner"), o.rentalIds[0], when, {
        unitId: freeUnit(newUp.id, when, end),
        option: "prorated",
        leftover: "credit",
        repair: false,
      });
      expect(built).toMatchObject({ ok: true, preview: { unusedCredit: 0, newCharged: 0 } });
    });
  });

  // Issue 203 (Mark, 13 Dec 2026, decision A): when "keep the customer's
  // discount" needs a floor (after a manual swap) and the floor's bike can't
  // be priced, the swap is refused with cant_be_priced, as Extend is, never
  // priced at the carried ratio. 3 days of a ฿300 bike (฿900), a manual swap
  // to the ฿200 bike with the unused part typed off (line ฿0); the ฿300 bike
  // is then made unpriceable through save_product_pricing (its pricing method
  // set to none, the real path), and the swap is Remainder to the ฿500 bike.
  describe("issue 203: a floor that can't be priced", () => {
    const refused = { ok: false, reason: "cant_be_priced", line: 0 };

    /** A ฿300 bike of its own, 3 days, picked up `day` - 1 days and an hour ago, manual to the ฿200 bike at `at` with the unused part typed off. */
    async function manualToCheap(day: 1 | 2 | 3, at: Date, typed: number) {
      const booked = await perDay(300, 2);
      const first = await swappedTo(cheap.id, "manual", {
        product: booked.id,
        days: 3,
        start: new Date(Date.now() - (day - 1) * DAY - HOUR),
        at,
        manualExtra: -thb(typed),
      });
      expect(swapLine(first.o.orderId)).toBe(0);
      return { ...first, booked };
    }
    const swapLine = (orderId: string) =>
      Number(
        run(
          `select string_agg(l.amount::text, ',') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${orderId}' and c.kind = 'swap' and l.kind = 'period';`,
        ),
      );
    async function unprice(productId: string) {
      const { data, error } = await db("owner").rpc("save_product_pricing", {
        p_product_id: productId,
        p_settings: { pricing_method: null } as never,
      });
      if (error) throw new Error(error.message);
      expect(data, JSON.stringify(data)).not.toMatchObject({ ok: false });
    }
    async function tryTo(
      first: { o: { orderId: string; rentalIds: string[] }; end: Date },
      option: "remainder" | "prorated",
    ) {
      const when = nowSent();
      return swapFor(await ctxOf(first.o.orderId, "owner"), first.o.rentalIds[0], when, {
        unitId: freeUnit(dear.id, when, first.end),
        option,
        leftover: "credit",
        repair: false,
      });
    }

    for (const [day, typed, amount] of [
      [2, 300, 300],
      [1, 600, 600],
    ] as const) {
      it(`day ${day}${day === 1 ? " (the day-earlier twin)" : ""}, keep on: the ฿300 bike unpriceable, Remainder to ฿500: refused cant_be_priced (was ฿0), as Extend is; priced, ฿${amount}`, async () => {
        await swapSettings({ swap_keep_discount: true });
        try {
          const gone = await manualToCheap(day, new Date(Date.now() - 10 * MIN), typed);
          await unprice(gone.booked.id);
          expect(await tryTo(gone, "remainder")).toEqual(refused);
          // The comparison (a pin): Extend refuses the same way.
          expect(await extensionFor(await ctxOf(gone.o.orderId), gone.o.rentalIds[0], new Date(gone.end.getTime() + DAY))).toEqual(refused);
          // A pin: the same state with the ฿300 bike priced is the floor.
          const kept = await manualToCheap(day, new Date(Date.now() - 10 * MIN), typed);
          const priced = await swapNow(kept, dear.id, "remainder");
          expect(priced.line).toBe(thb(amount));
        } finally {
          await swapSettings();
        }
      });
    }

    it("a pin: keep off, the ฿300 bike unpriceable: no floor needed, Remainder to ฿500 is ฿500", async () => {
      await swapSettings({ swap_keep_discount: false });
      try {
        const gone = await manualToCheap(2, new Date(Date.now() - 10 * MIN), 300);
        await unprice(gone.booked.id);
        const built = await tryTo(gone, "remainder");
        if (!built.ok) throw new Error(JSON.stringify(built));
        expect(built.preview.newCharged).toBe(thb(500));
      } finally {
        await swapSettings();
      }
    });

    it("a pin: keep on, the ฿300 bike unpriceable, Prorated (the floored figure is not used): not refused", async () => {
      await swapSettings({ swap_keep_discount: true });
      try {
        const gone = await manualToCheap(2, new Date(Date.now() - 10 * MIN), 300);
        await unprice(gone.booked.id);
        expect(await tryTo(gone, "prorated")).toMatchObject({ ok: true });
      } finally {
        await swapSettings();
      }
    });

    // The last charged day: the dialog prices every option's later day, so
    // it refuses as a whole there (fail closed), a Prorated choice too. It
    // already did, through the No-charge row (Extend's own floor), keep on
    // or off: pins.
    for (const keep of [true, false]) {
      it(`a pin: the last charged day after a day-2 manual swap, keep ${keep ? "on" : "off"}, the ฿300 bike unpriceable, Prorated to ฿500: refused cant_be_priced`, async () => {
        await swapSettings({ swap_keep_discount: keep });
        try {
          const gone = await manualToCheap(3, new Date(Date.now() - DAY), 300);
          await unprice(gone.booked.id);
          expect(await tryTo(gone, "prorated")).toEqual(refused);
        } finally {
          await swapSettings();
        }
      });
    }
  });

  describe("the swap time at a boundary: refused, never a RangeError, nothing written", () => {
    async function swapAt(o: { orderId: string; rentalIds: string[] }, at: Date, end: Date) {
      return swapFor(await ctxOf(o.orderId, "owner"), o.rentalIds[0], at, {
        unitId: freeUnit(dear.id, at, end),
        option: "remainder",
        leftover: "credit",
        repair: false,
      });
    }

    it("exactly at a long rental's second month: swap_at_period_start", async () => {
      // A 40-day rental whose second month started two hours ago (Bangkok:
      // the same wall-clock time a month earlier).
      const boundary = new Date(Date.now() - 2 * HOUR);
      const wall = new Date(boundary.getTime() + BANGKOK);
      const day = Math.min(wall.getUTCDate(), 28);
      const at = (months: number) =>
        new Date(
          Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth() + months, day, wall.getUTCHours(), wall.getUTCMinutes(), wall.getUTCSeconds(), wall.getUTCMilliseconds()) - BANGKOK,
        );
      const start = at(-1);
      const monthOn = at(0);
      const end = new Date(start.getTime() + 40 * DAY);
      const o = await book([{ product: old.id, start, end }]);
      await pickUp(o.orderId);
      // The month's line starts exactly there.
      expect(
        Number(run(`select count(*) from platform.order_lines where rental_id = '${o.rentalIds[0]}' and kind = 'period' and period_start = '${monthOn.toISOString()}';`)),
      ).toBe(1);
      expect(await swapAt(o, monthOn, end)).toEqual({ ok: false, reason: "swap_at_period_start" });
      expect(swapCharges(o.orderId)).toBe(0);
    });

    it("at the pickup time (the first period's start): before_pickup, as the database answers", async () => {
      const start = new Date(Date.now() - HOUR);
      const end = new Date(start.getTime() + 2 * DAY);
      const o = await book([{ product: old.id, start, end }]);
      await pickUp(o.orderId);
      expect(await swapAt(o, start, end)).toEqual({ ok: false, reason: "before_pickup" });
      expect(swapCharges(o.orderId)).toBe(0);
    });

    it("before the pickup: before_pickup", async () => {
      const start = new Date(Date.now() - HOUR);
      const end = new Date(start.getTime() + 2 * DAY);
      const o = await book([{ product: old.id, start, end }]);
      await pickUp(o.orderId);
      expect(await swapAt(o, new Date(start.getTime() - HOUR), end)).toEqual({ ok: false, reason: "before_pickup" });
      expect(swapCharges(o.orderId)).toBe(0);
    });

    it("at the rental's end: rental_overdue (already refused before the swap is priced)", async () => {
      const start = new Date(Date.now() - HOUR);
      const end = new Date(start.getTime() + 2 * DAY);
      const o = await book([{ product: old.id, start, end }]);
      await pickUp(o.orderId);
      expect(await swapAt(o, end, end)).toEqual({ ok: false, reason: "rental_overdue" });
      expect(swapCharges(o.orderId)).toBe(0);
    });
  });
});

describe("N1: ฿0 typed when the late time already prices at ฿0 is no late charge, never a waiver", () => {
  it("mid-period (decision G): no_late_charge, no waive_reason", async () => {
    const back = Date.now() - MIN;
    const end = back - 16 * HOUR;
    const o = await book([{ product: bike.id, start: new Date(end - 31 * HOUR), end: new Date(end) }]);
    await pickUp(o.orderId);
    const { built, answer } = await returnAt(o.orderId, o.rentalIds[0], new Date(back), "owner", {
      override: { amount: 0, reason: "Nothing owed" },
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.request).toMatchObject({ no_late_charge: true });
    expect(built.request).not.toHaveProperty("waive_reason");
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)).toBeUndefined();
    expect(lastEvent(o.orderId, "return")).toMatchObject({ late: true, waived: false });
  });

  it("a free booking (decision H): no_late_charge with free_booking, even from staff with neither permission", async () => {
    setShop({ changePrice: false, waive: false });
    const t = lateTimes(DAY + 30 * MIN);
    const o = await book([{ product: bike.id, start: t.start, end: t.end }], { priceChange: 0 });
    await pickUp(o.orderId);
    const { built, answer } = await returnAt(o.orderId, o.rentalIds[0], t.back, "staff", {
      override: { amount: 0, reason: "Free" },
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.request).toMatchObject({ no_late_charge: true, free_booking: true });
    expect(built.request).not.toHaveProperty("waive_reason");
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  });
});
