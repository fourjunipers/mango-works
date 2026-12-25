/**
 * Issue 119 (Mark, 16-17 Dec 2026): on Reserve or Hold of a draft, the
 * draft's discounts are decided again, at today's prices. The better price
 * is shown in the dialog; Confirm saves what was shown, and refuses
 * status_changed (first) or total_changed, with nothing written, when the
 * price has moved since. The rules are a draft's re-price
 * (repriceBooking()): the returning-customer discount strictly bigger takes
 * the draft's own coupon off; a tie, or a bigger coupon, keeps it (issue
 * 243); with a staff price change that survives, the two are compared on
 * the prices as stored (issue 278, item 1). Prices can rise as well as
 * fall (Q3). Held and booked orders are not touched (the 5 Dec rule).
 *
 * The preview and Confirm are driven as the action drives them
 * (repriceBooking() with `reserve`, confirmReserve()), for Reserve and for
 * Hold. Every money example has a twin one day earlier. Amounts are THB
 * minor units.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { changeContext, repriceBooking, type ChangeContext, type Repriced } from "@/lib/order-changes";
import { confirmReserve, type ConfirmSend } from "@/lib/order-edit-confirm";
import type { OrderViewRead } from "@/lib/order-view-read";
import { sameSeen, seenAfter, seenChanges, seenOf } from "@/lib/reserve-seen";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sql, sqlValue, type TestTenant } from "./helpers";
import { customer, minutes, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

let shop: TestTenant;
const thb = (baht: number) => baht * 100;

beforeAll(async () => {
  shop = await createTenant("reserve-discounts", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  await returningAt(10);
}, 120_000);
afterAll(async () => deleteTenant(shop));

/** The shop's returning-customer discount at `percent` (off: `enabled` false). */
async function returningAt(percent: number, enabled = true) {
  const { error } = await shop.members.owner.db.rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: {
      deposit_mode: "none",
      returning_enabled: enabled,
      returning_percent_bp: percent * 100,
      returning_rentals_needed: 1,
      coupons_enabled: true,
    } as never,
  });
  if (error) throw new Error(error.message);
}

// ------------------------------------------------------------------ days

/** 10:00 Bangkok on Monday 2 April 2029. */
const W0 = Date.parse("2029-04-02T03:00:00Z");
const DAY = 86_400_000;
const day = (d: number) => new Date(W0 + d * DAY);
const monthsOn = (t: Date, months: number) => {
  const x = new Date(t.getTime());
  x.setUTCMonth(x.getUTCMonth() + months);
  return x;
};
/** Each money example, and its twin one day earlier. */
const twins = [
  { label: "", d: 1 },
  { label: " (its twin a day earlier)", d: 0 },
];
const hows = ["reserve", "hold"] as const;
type How = (typeof hows)[number];
/** The order's status once reserved or held. */
const statusAfter = (how: How) => (how === "hold" ? "new" : "booked");

// ------------------------------------------------------------------ calls

const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;
type Answer = { ok: boolean; reason?: string } & Record<string, unknown>;

async function call(fn: string, args: Record<string, unknown>, db = staff()): Promise<Answer> {
  const { data, error } = await db.rpc(fn as never, { p_tenant_id: shop.id, ...args } as never);
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as unknown as Answer;
}
/** The error a call raises, or what it answers. */
async function raised(fn: string, args: Record<string, unknown>): Promise<string> {
  const { data, error } = await staff().rpc(fn as never, { p_tenant_id: shop.id, ...args } as never);
  return error ? error.message : `answered ${JSON.stringify(data)}`;
}
const send: ConfirmSend = async (fn, args) => {
  const { data, error } = await staff().rpc(fn as never, args as never);
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as unknown as Answer as never;
};
async function ctxOf(orderId: string): Promise<ChangeContext> {
  const ctx = await changeContext(staff() as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}

// ------------------------------------------------------------------ set-up

async function ownBike(price: { amount: number; period: "day" | "month" } = { amount: 300, period: "day" }) {
  const own = await vehicle(shop, 1);
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: own.id,
    p_settings: { pricing_method: "per_period", price_amount: thb(price.amount), price_period: price.period } as never,
  });
  if (error) throw new Error(error.message);
  return own.id;
}

type Coupon = { id: string; code: string };

/** A fixed coupon of ฿`baht` for staff bookings, on `products` only when given. */
async function saveCoupon(
  baht: number,
  o: { combinable?: boolean; products?: string[]; existing?: Coupon } = {},
): Promise<Coupon> {
  const code = o.existing?.code ?? `C119${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
  const { data, error } = await owner().rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: {
      ...(o.existing ? { id: o.existing.id } : {}),
      code,
      kind: "fixed",
      amount: String(thb(baht)),
      channels: ["staff"],
      with_returning_discount: o.combinable ?? false,
      ...(o.products ? { all_products: false, product_ids: o.products } : {}),
    },
  } as never);
  if (error) throw new Error(error.message);
  return o.existing ?? { code, id: (data as unknown as { id: string }).id };
}

/** `who` picked up and returned a rental: a returning customer now. Its order and rental. */
async function returnedOnce(who: string) {
  const own = await ownBike();
  const past = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: who,
    lines: [{ productId: own, quantity: 1, start: minutes(-24 * 60), end: minutes(120) }],
    idempotencyKey: randomUUID(),
  });
  if (!past.ok) throw new Error(`past: ${JSON.stringify(past)}`);
  const rentalId = past.lines[0].rental_ids[0];
  expect(await call("pick_up", { p_order_id: past.booking_id })).toMatchObject({ ok: true });
  sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${past.booking_id}';`);
  expect(
    await call("return_rental", { p_order_id: past.booking_id, p_rental_id: rentalId, p_request: {} }),
  ).toMatchObject({ ok: true });
  return { orderId: past.booking_id, rentalId };
}

type Status = "draft" | "booked";
type Made = { orderId: string; who: string };

/**
 * An order of one rental per product, saved by the owner (a typed price
 * needs staff_can_change_price), for a customer with no completed rental
 * unless `who` is given.
 */
async function made(o: {
  start: Date;
  end: Date;
  status: Status;
  products: string[];
  coupon?: Coupon;
  typed?: { line: number; baht: number };
  who?: string;
}): Promise<Made> {
  const who = o.who ?? (await customer(shop));
  const saved = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: who,
    ...(o.coupon ? { couponCode: o.coupon.code } : {}),
    ...(o.status === "draft" ? { draft: true } : {}),
    lines: o.products.map((productId) => ({ productId, quantity: 1, start: o.start, end: o.end })),
    ...(o.typed
      ? { priceChanges: [{ line: o.typed.line, amount: BigInt(thb(o.typed.baht)), reason: "" }] }
      : {}),
    idempotencyKey: randomUUID(),
  });
  if (!saved.ok) throw new Error(`book: ${JSON.stringify(saved)}`);
  return { orderId: saved.booking_id, who };
}

async function pay(orderId: string, amount: number) {
  expect(
    await call("record_payment", {
      p_payment: { order_id: orderId, amount, method: "cash", kind: "payment", idempotency_key: randomUUID() },
    }),
    "payment",
  ).toMatchObject({ ok: true });
}

// ------------------------------------------------------------------ reads

const orderTotal = (orderId: string) =>
  Number(
    sqlValue(
      `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status = 'open';`,
    ),
  );
/** "coupon id amount", or "none". */
const couponOn = (orderId: string) =>
  sqlValue(
    `select coalesce(coupon_id::text || ' ' || coupon_amount, 'none') from platform.orders where id = '${orderId}';`,
  );
const kept = (c: Coupon, baht: number) => `${c.id} ${thb(baht)}`;
const liveUses = (orderId: string) =>
  sqlValue(
    `select coalesce(string_agg(amount::text, ','), '') from platform.coupon_redemptions where booking_id = '${orderId}' and released_at is null;`,
  );
const statusOf = (orderId: string) => sqlValue(`select status from platform.orders where id = '${orderId}';`);
/** returning_discount_at_booking as the database reads it for the order. */
const flagOf = (orderId: string) =>
  sqlValue(`select platform_private.took_returning_discount('${shop.id}', '${orderId}')::text;`);
async function money(orderId: string) {
  const answer = await staff().rpc("order_view", { p_tenant_id: shop.id, p_order_id: orderId });
  if (answer.error) throw new Error(answer.error.message);
  const m = (answer.data as unknown as { money: { balance: number; credit: number } }).money;
  return [m.balance, m.credit];
}
const written = (orderId: string) =>
  sqlValue(`select json_build_object(
    'charges', (select coalesce(json_agg(json_build_object('id', c.id, 'status', c.status, 'total', c.total) order by c.id), '[]')
      from platform.order_charges c where c.order_id = '${orderId}'),
    'rentals', (select coalesce(json_agg(json_build_object('id', n.id, 'status', n.status) order by n.id), '[]')
      from platform.rentals n where n.order_id = '${orderId}'),
    'reservations', (select count(*) from platform.reservations r where r.booking_id = '${orderId}'),
    'uses', (select coalesce(json_agg(json_build_object('id', x.id, 'released', x.released_at) order by x.id), '[]')
      from platform.coupon_redemptions x where x.booking_id = '${orderId}'),
    'order', (select json_build_object('status', o.status, 'coupon_id', o.coupon_id, 'coupon_amount', o.coupon_amount)
      from platform.orders o where o.id = '${orderId}'),
    'audit', (select count(*) from platform.audit_events a where a.entity = 'bookings' and a.entity_id = '${orderId}')
  )::text;`);

// ------------------------------------------------------------------ Reserve and Hold

async function preview(orderId: string): Promise<Repriced> {
  const b = await repriceBooking(await ctxOf(orderId), { reserve: true });
  if (!b.ok) throw new Error(JSON.stringify(b));
  return b.repriced;
}
/** What the dialog sends back with Confirm. */
const shownOf = (r: Repriced) => ({
  pricedAs: r.pricedAs,
  total: r.total,
  was: r.was,
  couponOff: r.couponOff ?? false,
});
const confirm = async (orderId: string, how: How, shown: Repriced) =>
  confirmReserve(await ctxOf(orderId), how, shownOf(shown), send);

/** The dialog opened (preview), then Confirm: what was shown, answered and stored. */
async function booked(orderId: string, how: How) {
  const shown = await preview(orderId);
  const confirmed = await confirm(orderId, how, shown);
  return {
    answer: confirmed.sent && confirmed.answer.ok ? "saved" : JSON.stringify(confirmed),
    status: statusOf(orderId),
    shown: shown.total,
    couponOff: shown.couponOff ?? false,
    total: orderTotal(orderId),
    coupon: couponOn(orderId),
  };
}
const saved = (how: How, total: number, coupon: string, couponOff: boolean) => ({
  answer: "saved",
  status: statusAfter(how),
  shown: total,
  couponOff,
  total,
  coupon,
});

/** A draft of `products` for `days` days, saved for a new customer, who then returns a rental. */
async function draftThenReturning(o: {
  d: number;
  days?: number;
  products: string[];
  coupon?: Coupon;
  typed?: { line: number; baht: number };
  total: number;
}) {
  const order = await made({
    start: day(o.d),
    end: day(o.d + (o.days ?? 2)),
    status: "draft",
    products: o.products,
    coupon: o.coupon,
    typed: o.typed,
  });
  expect(orderTotal(order.orderId), "saved").toBe(thb(o.total));
  await returnedOnce(order.who);
  return order;
}

// ------------------------------------------------------------------ the money examples

describe("a draft decided again at Reserve and Hold: one bike at ฿300 a day, 2 days (฿600), returning 10%", () => {
  // [label, coupon, bike's price a day, saved, after, the coupon kept (its amount) or null]
  const cases: [string, number, number, number, number, number | null][] = [
    ["฿50 coupon: the returning discount is bigger (฿60): ฿540, the coupon off, not ฿550", 50, 300, 550, 540, null],
    ["a tie, ฿500 with a ฿50 coupon (returning ฿50): ฿450, the coupon stays (a pin that can't be red)", 50, 250, 450, 450, 50],
    ["the coupon bigger, ฿100: ฿500, the coupon stays (a pin that can't be red)", 100, 300, 500, 500, 100],
  ];
  for (const [label, baht, price, total, after, keptAt] of cases)
    for (const how of hows)
      for (const t of twins)
        it(`${how}: ${label}${t.label}`, async () => {
          await returningAt(10);
          const [bike, coupon] = await Promise.all([ownBike({ amount: price, period: "day" }), saveCoupon(baht)]);
          const o = await draftThenReturning({ d: t.d, products: [bike], coupon, total });
          expect(await booked(o.orderId, how)).toEqual(
            saved(how, thb(after), keptAt === null ? "none" : kept(coupon, keptAt), keptAt === null),
          );
          // A coupon that comes off holds no use; one that stays holds one.
          expect(liveUses(o.orderId)).toBe(keptAt === null ? "" : String(thb(keptAt)));
          expect(flagOf(o.orderId)).toBe(keptAt === null ? "true" : "false");
        });

  for (const how of hows)
    for (const t of twins)
      it(`${how}: nothing changed (a new customer, no coupon): ฿600 shown and saved, the dialog all the same (a pin that can't be red)${t.label}`, async () => {
        await returningAt(10);
        const bike = await ownBike();
        const o = await made({ start: day(t.d), end: day(t.d + 2), status: "draft", products: [bike] });
        const shown = await preview(o.orderId);
        expect([shown.was, shown.total]).toEqual([thb(600), thb(600)]);
        expect(await booked(o.orderId, how)).toEqual(saved(how, thb(600), "none", false));
      });
});

describe("issue 278 item 1 at Reserve and Hold: bikes A and B at ฿300 a day, 3 days, A's price changed by staff, returning 10%", () => {
  // [label, coupon on, coupon, the typed line and price, saved, after, kept or null]
  const cases: [string, "A" | "B", number, { line: number; baht: number }, number, number, number | null][] = [
    ["A ฿900 at ฿450, ฿170 on B: ฿1,180 with the coupon (1,180 vs 1,215), not ฿1,215 (a pin that can't be red)", "B", 170, { line: 0, baht: 450 }, 1180, 1180, 170],
    ["฿200 on A itself, A at ฿350: the coupon off (1,250 vs 1,215), ฿1,215, not ฿1,250", "A", 200, { line: 0, baht: 350 }, 1250, 1215, null],
    ["฿0: B at ฿0, ฿170 on B: the coupon off (900 vs 810), ฿810, not ฿900", "B", 170, { line: 1, baht: 0 }, 900, 810, null],
    ["฿0: A at ฿0, ฿170 on B: ฿730 with the coupon (730 vs 810) (a pin that can't be red)", "B", 170, { line: 0, baht: 0 }, 730, 730, 170],
  ];
  for (const [label, on, baht, typed, total, after, keptAt] of cases)
    for (const how of hows)
      for (const t of twins)
        it(`${how}: ${label}${t.label}`, async () => {
          await returningAt(10);
          const [a, b] = await Promise.all([ownBike(), ownBike()]);
          const coupon = await saveCoupon(baht, { products: [on === "A" ? a : b] });
          const o = await draftThenReturning({ d: t.d, days: 3, products: [a, b], coupon, typed, total });
          expect(await booked(o.orderId, how)).toEqual(
            saved(how, thb(after), keptAt === null ? "none" : kept(coupon, keptAt), keptAt === null),
          );
        });
});

describe("a monthly rate: ฿6,000 a month, 2 months (฿12,000), returning 10% (฿1,200)", () => {
  const cases: [string, number, number, number | null][] = [
    ["a ฿1,000 coupon: ฿10,800, the coupon off, not ฿11,000", 1000, 10800, null],
    ["a ฿1,200 coupon, a tie: ฿10,800 with the coupon (a pin that can't be red)", 1200, 10800, 1200],
  ];
  for (const [label, baht, after, keptAt] of cases)
    for (const how of hows)
      for (const t of twins)
        it(`${how}: ${label}${t.label}`, async () => {
          await returningAt(10);
          const [bike, coupon] = await Promise.all([ownBike({ amount: 6000, period: "month" }), saveCoupon(baht)]);
          const o = await made({ start: day(t.d), end: monthsOn(day(t.d), 2), status: "draft", products: [bike], coupon });
          expect(orderTotal(o.orderId), "saved").toBe(thb(12000 - baht));
          await returnedOnce(o.who);
          expect(await booked(o.orderId, how)).toEqual(
            saved(how, thb(after), keptAt === null ? "none" : kept(coupon, keptAt), keptAt === null),
          );
          // Two charges: the first month's and the second's.
          expect(
            sqlValue(`select count(*) from platform.order_charges where order_id = '${o.orderId}' and status = 'open';`),
          ).toBe("2");
        });
});

describe("prices that rise (Q3)", () => {
  for (const how of hows)
    for (const t of twins) {
      it(`${how}: a returning customer's draft (฿540); the returning discount then switched off: ฿600, not ฿540${t.label}`, async () => {
        await returningAt(10);
        const bike = await ownBike();
        const who = await customer(shop);
        await returnedOnce(who);
        const o = await made({ start: day(t.d), end: day(t.d + 2), status: "draft", products: [bike], who });
        expect(orderTotal(o.orderId)).toBe(thb(540));
        await returningAt(10, false);
        try {
          expect(await booked(o.orderId, how)).toEqual(saved(how, thb(600), "none", false));
          expect(flagOf(o.orderId)).toBe("false");
        } finally {
          await returningAt(10);
        }
      });
    }
});

describe("a paid draft (booked, paid, then unreserved)", () => {
  for (const how of hows)
    for (const t of twins) {
      it(`${how}: paid ฿550 (a ฿50 coupon); the customer now returning: ฿540, the coupon off, ฿10 credit, not ฿550${t.label}`, async () => {
        await returningAt(10);
        const [bike, coupon] = await Promise.all([ownBike(), saveCoupon(50)]);
        const o = await made({ start: day(t.d), end: day(t.d + 2), status: "booked", products: [bike], coupon });
        expect(orderTotal(o.orderId)).toBe(thb(550));
        await pay(o.orderId, thb(550));
        await returnedOnce(o.who);
        expect(await call("unreserve_order", { p_order_id: o.orderId })).toMatchObject({ ok: true });
        expect(await booked(o.orderId, how)).toEqual(saved(how, thb(540), "none", true));
        expect(await money(o.orderId)).toEqual([-thb(10), thb(10)]);
        expect([liveUses(o.orderId), flagOf(o.orderId)]).toEqual(["", "true"]);
      });

      it(`${how}: a returning customer paid ฿540 (no coupon); the return that made them returning reverted: ฿600, ฿60 due, not ฿540${t.label}`, async () => {
        await returningAt(10);
        const bike = await ownBike();
        const who = await customer(shop);
        const past = await returnedOnce(who);
        const o = await made({ start: day(t.d), end: day(t.d + 2), status: "booked", products: [bike], who });
        expect(orderTotal(o.orderId)).toBe(thb(540));
        await pay(o.orderId, thb(540));
        expect(
          // Reverting a return is an owner's or a manager's.
          await call("revert_return", { p_order_id: past.orderId, p_rental_id: past.rentalId }, owner()),
        ).toMatchObject({ ok: true });
        expect(await call("unreserve_order", { p_order_id: o.orderId })).toMatchObject({ ok: true });
        expect(await booked(o.orderId, how)).toEqual(saved(how, thb(600), "none", false));
        expect(await money(o.orderId)).toEqual([thb(60), 0]);
        expect(flagOf(o.orderId)).toBe("false");
      });

      // Issue 278 item 4's order, reached through Reserve (Q3): booked with
      // both discounts, paid, the coupon then made non-combinable,
      // unreserved: the two compared at 10%, a tie, the coupon stays.
      it(`${how}: booked with both discounts (฿900 less ฿90 and 10%: ฿720), paid ฿720, the coupon made non-combinable, unreserved: a tie, ฿810 with the coupon, ฿90 due, not ฿720${t.label}`, async () => {
        await returningAt(10);
        const [bike, coupon] = await Promise.all([ownBike(), saveCoupon(90, { combinable: true })]);
        const who = await customer(shop);
        await returnedOnce(who);
        const o = await made({ start: day(t.d), end: day(t.d + 3), status: "booked", products: [bike], coupon, who });
        expect(orderTotal(o.orderId)).toBe(thb(720));
        await pay(o.orderId, thb(720));
        await saveCoupon(90, { existing: coupon });
        expect(await call("unreserve_order", { p_order_id: o.orderId })).toMatchObject({ ok: true });
        expect(await booked(o.orderId, how)).toEqual(saved(how, thb(810), kept(coupon, 90), false));
        expect(await money(o.orderId)).toEqual([thb(90), 0]);
      });
    }
});

describe("a combinable own coupon the returning discount leaves nothing to (returning 100%, Q7: as repriceBooking() decides)", () => {
  for (const how of hows)
    for (const t of twins)
      it(`${how}: a bike (฿900, 3 days) and a ฿100 helmet at ฿50, the draft's own combinable ฿900 coupon on the bike: ฿50, the coupon stays at ฿900${t.label}`, async () => {
        await returningAt(10);
        const bike = await ownBike();
        const helmetMade = await owner().rpc("create_general_product", {
          p_tenant_id: shop.id,
          p_type: "gear",
          p_name: `Helmet ${randomUUID().slice(0, 8)}`,
          p_track_units: false,
          p_quantities: [{ location_id: shop.locationId, quantity: 5 }],
        } as never);
        if (helmetMade.error) throw new Error(helmetMade.error.message);
        const helmet = helmetMade.data as unknown as string;
        const priced = await owner().rpc("save_product_pricing", {
          p_product_id: helmet,
          p_settings: { pricing_method: "fixed", price_amount: thb(100) } as never,
        });
        if (priced.error) throw new Error(priced.error.message);
        const coupon = await saveCoupon(900, { combinable: true, products: [bike] });
        const o = await draftThenReturning({ d: t.d, days: 3, products: [bike, helmet], coupon, typed: { line: 1, baht: 50 }, total: 50 });
        expect(couponOn(o.orderId)).toBe(kept(coupon, 900));
        await returningAt(100);
        try {
          expect(await booked(o.orderId, how)).toEqual(saved(how, thb(50), kept(coupon, 900), false));
        } finally {
          await returningAt(10);
        }
      });
});

// ------------------------------------------------------------------ Confirm compares

describe("Confirm saves what was shown", () => {
  /** E1's draft: ฿600 with a ฿50 coupon saved at ฿550, the customer then returning. */
  async function e1(t: { d: number }) {
    await returningAt(10);
    const [bike, coupon] = await Promise.all([ownBike(), saveCoupon(50)]);
    return draftThenReturning({ d: t.d, products: [bike], coupon, total: 550 });
  }
  for (const how of hows)
    for (const t of twins) {
      it(`${how}: shown ฿540 with the coupon coming off; returning then made 20%: total_changed, nothing written${t.label}`, async () => {
        const o = await e1(t);
        const shown = await preview(o.orderId);
        expect([shown.total, shown.couponOff ?? false]).toEqual([thb(540), true]);
        await returningAt(20);
        try {
          const before = written(o.orderId);
          expect(await confirm(o.orderId, how, shown)).toEqual({
            sent: false,
            answer: { ok: false, reason: "total_changed" },
          });
          expect(written(o.orderId)).toBe(before);
        } finally {
          await returningAt(10);
        }
      });

      it(`${how}: shown as a draft; reserved meanwhile (another tab): status_changed, nothing sent${t.label}`, async () => {
        const o = await e1(t);
        const shown = await preview(o.orderId);
        expect(await call("reserve_order", { p_order_id: o.orderId })).toMatchObject({ ok: true });
        const before = written(o.orderId);
        expect(await confirm(o.orderId, how, shown)).toEqual({
          sent: false,
          answer: { ok: false, reason: "status_changed" },
        });
        expect(written(o.orderId)).toBe(before);
      });

      it(`${how}: the draft's own coupon switched off since the save: coupon_not_valid, nothing sent (Q4)${t.label}`, async () => {
        await returningAt(10);
        const [bike, coupon] = await Promise.all([ownBike(), saveCoupon(50)]);
        const o = await made({ start: day(t.d), end: day(t.d + 2), status: "draft", products: [bike], coupon });
        sql(`update platform.coupons set active = false where id = '${coupon.id}';`);
        const ctx = await ctxOf(o.orderId);
        expect(await repriceBooking(ctx, { reserve: true })).toEqual({ ok: false, reason: "coupon_not_valid" });
        const before = written(o.orderId);
        expect(
          await confirmReserve(ctx, how, { pricedAs: "draft", total: thb(550), was: thb(550), couponOff: false }, send),
        ).toEqual({ sent: false, answer: { ok: false, reason: "coupon_not_valid" } });
        expect(written(o.orderId)).toBe(before);
      });
    }
});

// ------------------------------------------------------------------ the draft's own coupon

/** The bike's price changed since the draft was saved (list prices, Q1). */
async function priceBike(bike: string, baht: number) {
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: bike,
    p_settings: { pricing_method: "per_period", price_amount: thb(baht), price_period: "day" } as never,
  });
  if (error) throw new Error(error.message);
}

/** A service at ฿`baht` a booking (a service, unlike a vehicle, may later be "free"). */
async function ownService(baht: number) {
  const madeIt = await owner().rpc("create_general_product", {
    p_tenant_id: shop.id,
    p_type: "service",
    p_name: `Delivery ${randomUUID().slice(0, 8)}`,
    p_track_units: false,
    p_quantities: [],
  } as never);
  if (madeIt.error) throw new Error(madeIt.error.message);
  const id = madeIt.data as unknown as string;
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: id,
    p_settings: { pricing_method: "fixed", price_amount: thb(baht) } as never,
  });
  if (error) throw new Error(error.message);
  return id;
}

/** A percent coupon for staff bookings. */
async function percentCoupon(percent: number): Promise<Coupon> {
  const code = `P119${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
  const { data, error } = await owner().rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: {
      code,
      kind: "percent",
      percent_bp: percent * 100,
      channels: ["staff"],
    },
  } as never);
  if (error) throw new Error(error.message);
  return { code, id: (data as unknown as { id: string }).id };
}

/** Every row this shop has, table by table (each table with a tenant_id), one md5 each. */
function shopTables(): string {
  const tables =
    sqlValue(`select string_agg(c.table_name, ',' order by c.table_name)
    from information_schema.columns c
    join information_schema.tables t on t.table_schema = c.table_schema and t.table_name = c.table_name
    where c.table_schema = 'platform' and c.column_name = 'tenant_id' and t.table_type = 'BASE TABLE';`).split(
      ",",
    );
  return sqlValue(
    `select ${tables
      .map(
        (t) =>
          `'${t}=' || (select md5(coalesce(string_agg(x::text, '|' order by x::text), '')) from platform.${t} x where x.tenant_id = '${shop.id}')`,
      )
      .join(" || ',' || ")};`,
  );
}

// Fable's review of PR 292 (Mark, 17 Dec 2026): the draft's own coupon not
// applied at Reserve or Hold for any reason but a bigger returning-customer
// discount (it takes nothing today, or its own rules refuse it) is
// coupon_not_valid, with nothing sent, as on Change dates and Q4. Staff take
// the coupon off the draft, then reserve.
describe("the draft's own coupon that takes nothing today: coupon_not_valid, nothing sent", () => {
  async function notValid(
    orderId: string,
    how: How,
    shown: { total: number; was: number },
  ) {
    const ctx = await ctxOf(orderId);
    expect(await repriceBooking(ctx, { reserve: true })).toEqual({
      ok: false,
      reason: "coupon_not_valid",
    });
    const before = shopTables();
    expect(
      await confirmReserve(
        ctx,
        how,
        { pricedAs: "draft", ...shown, couponOff: false },
        send,
      ),
    ).toEqual({
      sent: false,
      answer: { ok: false, reason: "coupon_not_valid" },
    });
    expect(shopTables()).toBe(before);
    expect([statusOf(orderId), liveUses(orderId)]).toEqual(["draft", ""]);
  }

  for (const how of hows)
    for (const t of twins) {
      // A vehicle's list price can't be ฿0 (product_pricing_price_amount_check;
      // a vehicle can't be "free"), a service's can: the coupon is the
      // service's alone, and the service is then free. (A bike typed at ฿0 by
      // staff is not this case: the coupon is decided on the list price
      // first, ฿50 off ฿600, and the staff price takes the rest.)
      it(`${how}: one bike at ฿300 a day, 2 days, and a ฿100 service, a ฿50 coupon on the service only, saved at ฿650; the service then free: coupon_not_valid, nothing sent${t.label}`, async () => {
        await returningAt(10);
        const [bike, delivery] = await Promise.all([ownBike(), ownService(100)]);
        const coupon = await saveCoupon(50, { products: [delivery] });
        const o = await made({
          start: day(t.d),
          end: day(t.d + 2),
          status: "draft",
          products: [bike, delivery],
          coupon,
        });
        expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(650), kept(coupon, 50)]);
        const { error } = await owner().rpc("save_product_pricing", {
          p_product_id: delivery,
          p_settings: { pricing_method: "free" } as never,
        });
        if (error) throw new Error(error.message);
        await notValid(o.orderId, how, { total: thb(600), was: thb(650) });
      });

      it(`${how}: returning 100%, one bike at ฿900 (3 days), the draft's own combinable ฿100 coupon: coupon_not_valid, nothing sent${t.label}`, async () => {
        await returningAt(10);
        const [bike, coupon] = await Promise.all([
          ownBike(),
          saveCoupon(100, { combinable: true }),
        ]);
        const o = await draftThenReturning({
          d: t.d,
          days: 3,
          products: [bike],
          coupon,
          total: 800,
        });
        await returningAt(100);
        try {
          await notValid(o.orderId, how, { total: 0, was: thb(800) });
        } finally {
          await returningAt(10);
        }
      });
    }
});

describe("today's prices at Reserve and Hold (Q1)", () => {
  for (const how of hows)
    for (const t of twins) {
      it(`${how}: one bike at ฿300 a day, 2 days, no coupon, saved at ฿600; the bike then ฿350 a day: ฿700 shown and saved${t.label}`, async () => {
        await returningAt(10);
        const bike = await ownBike();
        const o = await made({
          start: day(t.d),
          end: day(t.d + 2),
          status: "draft",
          products: [bike],
        });
        expect(orderTotal(o.orderId)).toBe(thb(600));
        await priceBike(bike, 350);
        expect(await booked(o.orderId, how)).toEqual(
          saved(how, thb(700), "none", false),
        );
      });

      it(`${how}: a 10% coupon, saved at ฿540; the bike then ฿350 a day: the coupon ฿70, ฿630 shown and saved, its use and coupon_amount ฿70${t.label}`, async () => {
        await returningAt(10);
        const [bike, coupon] = await Promise.all([
          ownBike(),
          percentCoupon(10),
        ]);
        const o = await made({
          start: day(t.d),
          end: day(t.d + 2),
          status: "draft",
          products: [bike],
          coupon,
        });
        expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([
          thb(540),
          kept(coupon, 60),
        ]);
        await priceBike(bike, 350);
        expect(await booked(o.orderId, how)).toEqual(
          saved(how, thb(630), kept(coupon, 70), false),
        );
        expect(liveUses(o.orderId)).toBe(String(thb(70)));
      });
    }
});

// ------------------------------------------------------------------ nothing stored that nobody has seen

// Mark, 25 Dec 2026: the total alone does not say that the deposit, or two
// bikes against each other, moved. The page's Reserve is held to them too.
describe("Reserve and Hold: the same total, another deposit or other lines", () => {
  async function depositOf(baht: number | null) {
    const { error } = await owner().rpc("save_pricing_settings", {
      p_tenant_id: shop.id,
      p_settings: {
        ...(baht === null ? { deposit_mode: "none" } : { deposit_mode: "fixed_per_order", deposit_amount: thb(baht) }),
        returning_enabled: true,
        returning_percent_bp: 1000,
        returning_rentals_needed: 1,
        coupons_enabled: true,
      } as never,
    });
    if (error) throw new Error(error.message);
  }
  /** What the page shows, and what Reserve would store now. */
  async function both(orderId: string) {
    const ctx = await ctxOf(orderId);
    const r = await preview(orderId);
    const read = ctx.read as Extract<OrderViewRead, { ok: true }>;
    return { r, page: seenOf(read), now: seenAfter(read, r.replace, r.charges, ctx.rentals) };
  }
  const draft = (products: string[], coupon?: Coupon) =>
    made({ start: day(1), end: day(3), status: "draft", products, coupon });

  for (const how of hows) {
    it(`${how}: nothing changed: the very same figures, a coupon and a deposit on it, and they are what is stored`, async () => {
      await depositOf(2000);
      try {
        const [a, b, coupon] = await Promise.all([ownBike(), ownBike(), percentCoupon(7)]);
        const o = await draft([a, b], coupon);
        const { r, page, now } = await both(o.orderId);
        expect(page.deposit).toBe(thb(2000));
        expect(page.lines).toHaveLength(2);
        expect(sameSeen(page, now)).toBe(true);
        const confirmed = await confirmReserve(await ctxOf(o.orderId), how, { ...shownOf(r), seen: page }, send);
        expect(confirmed).toMatchObject({ sent: true, answer: { ok: true } });
        expect(sameSeen(seenOf((await ctxOf(o.orderId)).read), page)).toBe(true);
      } finally {
        await depositOf(null);
      }
    });

    it(`${how}: the deposit went from ฿2,000 to ฿3,000 at the same ฿600: named, and refused total_changed with what the page showed`, async () => {
      await depositOf(2000);
      try {
        const o = await draft([await ownBike()]);
        await depositOf(3000);
        const { r, page, now } = await both(o.orderId);
        expect([r.total, r.was]).toEqual([thb(600), thb(600)]);
        expect(seenChanges(page, now)).toEqual({ deposit: { was: thb(2000), now: thb(3000) }, lines: [], vat: false });
        const before = written(o.orderId);
        expect(await confirmReserve(await ctxOf(o.orderId), how, { ...shownOf(r), seen: page }, send)).toEqual({
          sent: false,
          answer: { ok: false, reason: "total_changed" },
        });
        expect(written(o.orderId)).toBe(before);
      } finally {
        await depositOf(null);
      }
    });

    it(`${how}: one bike ฿50 a day up and another ฿50 down: both named, refused, then stored once shown`, async () => {
      const [a, b] = await Promise.all([ownBike(), ownBike()]);
      const o = await draft([a, b]);
      await Promise.all([priceBike(a, 350), priceBike(b, 250)]);
      const { r, page, now } = await both(o.orderId);
      expect([r.total, r.was]).toEqual([thb(1200), thb(1200)]);
      expect(seenChanges(page, now).lines.map((l) => [l.was, l.now]).sort()).toEqual([
        [thb(600), thb(500)],
        [thb(600), thb(700)],
      ]);
      expect(await confirmReserve(await ctxOf(o.orderId), how, { ...shownOf(r), seen: page }, send)).toMatchObject({
        sent: false,
        answer: { reason: "total_changed" },
      });
      expect(await confirmReserve(await ctxOf(o.orderId), how, { ...shownOf(r), seen: now }, send)).toMatchObject({
        sent: true,
        answer: { ok: true },
      });
    });
  }

  it("a paid draft: its deposit stays as it was asked, so a raised one is no change", async () => {
    await depositOf(2000);
    try {
      const o = await made({ start: day(1), end: day(3), status: "booked", products: [await ownBike()] });
      await pay(o.orderId, thb(600));
      expect(await call("unreserve_order", { p_order_id: o.orderId })).toMatchObject({ ok: true });
      const { page, now } = await both(o.orderId);
      expect(sameSeen(page, now)).toBe(true);
    } finally {
      await depositOf(null);
    }
  });
});

// ------------------------------------------------------------------ the request

/**
 * A draft (E1) and the request the app sends for it, as confirmReserve()
 * builds it: the draft priced again, the coupon off (the returning
 * discount, ฿60, beats the ฿50 coupon).
 */
async function requestFor(t: { d: number } = { d: 1 }) {
  await returningAt(10);
  const [bike, coupon] = await Promise.all([ownBike(), saveCoupon(50)]);
  const o = await draftThenReturning({ d: t.d, products: [bike], coupon, total: 550 });
  const r = await preview(o.orderId);
  expect(r.total).toBe(thb(540));
  return {
    o,
    coupon,
    request: { replace: r.replace, charges: r.charges, priced_as: "draft", coupon_off: true } as Record<string, unknown>,
  };
}

describe("hold_order() and reserve_order(): the new keys, each only as the app sends them", () => {
  const malformed: [string, (r: Record<string, unknown>, c: Coupon) => Record<string, unknown>][] = [
    ['"priced_as" "booked"', (r) => ({ ...r, priced_as: "booked" })],
    ['"priced_as" a number', (r) => ({ ...r, priced_as: 1 })],
    ['"priced_as" null', (r) => ({ ...r, priced_as: null })],
    ['"priced_as" with no "charges"', (r) => ({ ...r, charges: undefined })],
    ['"priced_as" with no "replace"', (r) => ({ ...r, replace: undefined })],
    ['"charges" with no "priced_as"', (r) => ({ ...r, priced_as: undefined, coupon_off: undefined })],
    ['"replace" alone', (r) => ({ replace: r.replace })],
    // Refused before 119 too (a pin that can't be red); with "replace" sent
    // beside it, the "replace" check answers first.
    ['"charges" alone', (r) => ({ charges: r.charges })],
    ['"coupon_off" false', (r) => ({ ...r, coupon_off: false })],
    ['"coupon_off" the string "true"', (r) => ({ ...r, coupon_off: "true" })],
    ['"coupon_off" null', (r) => ({ ...r, coupon_off: null })],
    ['"coupon_off" with no "priced_as"', () => ({ coupon_off: true })],
    ['"coupon_off" beside a coupon', (r, c) => ({ ...r, coupon: { coupon_id: c.id, amount: thb(50) } })],
    ["a key it does not know", (r) => ({ ...r, total: 1 })],
  ];
  for (const how of hows)
    for (const [label, shape] of malformed)
      it(`${how}: ${label}: invalid_request, nothing written`, async () => {
        const { o, coupon, request } = await requestFor();
        const sent = JSON.parse(JSON.stringify(shape(request, coupon)));
        const before = written(o.orderId);
        expect(await raised(`${how}_order`, { p_order_id: o.orderId, p_request: sent })).toBe("invalid_request");
        expect(written(o.orderId)).toBe(before);
      });

  for (const how of hows)
    it(`${how}: "coupon_off" on an order with no coupon: invalid_request, nothing written`, async () => {
      const { o, request } = await requestFor();
      sql(`update platform.orders set coupon_id = null, coupon_amount = null where id = '${o.orderId}';`);
      const before = written(o.orderId);
      expect(await raised(`${how}_order`, { p_order_id: o.orderId, p_request: request })).toBe("invalid_request");
      expect(written(o.orderId)).toBe(before);
    });

  for (const how of hows)
    it(`${how}: priced as a draft, neither "coupon" nor "coupon_off", on an order with a coupon: invalid_request, nothing written`, async () => {
      await returningAt(10);
      const [bike, coupon] = await Promise.all([ownBike(), saveCoupon(100)]);
      const o = await made({
        start: day(1),
        end: day(3),
        status: "draft",
        products: [bike],
        coupon,
      });
      const r = await preview(o.orderId);
      // The app sends the coupon it keeps; this request leaves it out.
      expect(r.coupon).toEqual({
        coupon_id: coupon.id,
        amount: String(thb(100)),
      });
      const before = shopTables();
      const uses = sqlValue(
        `select count(*) from platform.coupon_redemptions where coupon_id = '${coupon.id}';`,
      );
      expect(
        await raised(`${how}_order`, {
          p_order_id: o.orderId,
          p_request: {
            replace: r.replace,
            charges: r.charges,
            priced_as: "draft",
          },
        }),
      ).toBe("invalid_request");
      expect(shopTables()).toBe(before);
      expect(
        sqlValue(
          `select count(*) from platform.coupon_redemptions where coupon_id = '${coupon.id}';`,
        ),
      ).toBe(uses);
      expect([statusOf(o.orderId), couponOn(o.orderId)]).toEqual([
        "draft",
        kept(coupon, 100),
      ]);
    });

  for (const how of hows)
    it(`${how}: priced as a draft, the order a hold that has run out: status_changed, nothing written`, async () => {
      const { o, request } = await requestFor();
      expect(await call("hold_order", { p_order_id: o.orderId })).toMatchObject({ ok: true });
      sql(`update platform.orders set hold_expires_at = now() - interval '1 minute' where id = '${o.orderId}';`);
      const before = written(o.orderId);
      expect(await call(`${how}_order`, { p_order_id: o.orderId, p_request: request })).toEqual({
        ok: false,
        reason: "status_changed",
        line: null,
      });
      // Answered before any lock: the run-out hold is left for the next
      // order function to settle; the charges and the coupon as they were.
      expect(written(o.orderId)).toBe(before);
      expect([statusOf(o.orderId), orderTotal(o.orderId)]).toEqual(["new", thb(550)]);
    });

  for (const how of hows)
    it(`${how}: priced as a draft, the order held meanwhile (another tab): status_changed, nothing written`, async () => {
      const { o, request } = await requestFor();
      expect(await call("hold_order", { p_order_id: o.orderId })).toMatchObject({ ok: true });
      const before = written(o.orderId);
      expect(await call(`${how}_order`, { p_order_id: o.orderId, p_request: request })).toEqual({
        ok: false,
        reason: "status_changed",
        line: null,
      });
      expect(written(o.orderId)).toBe(before);
      expect([statusOf(o.orderId), orderTotal(o.orderId)]).toEqual(["new", thb(550)]);
    });

  for (const how of hows)
    it(`${how}: the charges it replaces changed since (a payment landed): charges_changed, nothing written`, async () => {
      const { o, request } = await requestFor();
      await pay(o.orderId, thb(100));
      const before = written(o.orderId);
      expect(await call(`${how}_order`, { p_order_id: o.orderId, p_request: request })).toEqual({
        ok: false,
        reason: "charges_changed",
        line: null,
      });
      expect(written(o.orderId)).toBe(before);
    });

  for (const how of hows)
    it(`${how}: well formed: the coupon comes off, the charges are the ones sent, the audit says coupon_off`, async () => {
      const { o, request } = await requestFor();
      expect(await call(`${how}_order`, { p_order_id: o.orderId, p_request: request })).toMatchObject({ ok: true });
      expect([statusOf(o.orderId), orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([
        statusAfter(how),
        thb(540),
        "none",
        "",
      ]);
      expect(
        sqlValue(
          `select coalesce(after ->> 'coupon_off', 'absent') from platform.audit_events where entity = 'bookings' and entity_id = '${o.orderId}' and action = 'reserve';`,
        ),
      ).toBe("true");
    });

  for (const how of hows)
    it(`${how}: release's app (no new key): the draft's saved decision stands, ฿550 with the coupon (a pin that can't be red)`, async () => {
      const { o, coupon } = await requestFor();
      expect(await call(`${how}_order`, { p_order_id: o.orderId })).toMatchObject({ ok: true });
      expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([
        thb(550),
        kept(coupon, 50),
        String(thb(50)),
      ]);
    });
});

// ------------------------------------------------------------------ the reverse mix

const MAIN = {
  file: "20261125000100_platform_order_core.sql",
  md5: "66e6b5c6b8f76b5ca9498e6dafa33dba",
};

/** Main's reserve_existing(), made reserve_existing_before_119 for one transaction, comments left out. */
function mainDefinition(): string {
  const text = readFileSync(
    join(__dirname, "..", "..", "..", "..", "supabase", "migrations", MAIN.file),
    "utf8",
  ).replace(/\r\n/g, "\n");
  const head = "create function platform_private.reserve_existing(";
  const start = text.indexOf(head);
  const statement = text.slice(start, text.indexOf("\n$function$;", start) + "\n$function$;".length);
  const body = statement.slice(
    statement.indexOf("as $function$") + "as $function$".length,
    statement.lastIndexOf("$function$"),
  );
  expect(createHash("md5").update(body).digest("hex"), "main's body").toBe(MAIN.md5);
  return statement
    .replace(/--[^\n]*/g, "")
    .replace(head, "create function platform_private.reserve_existing_before_119(");
}

describe("the reverse mix: this app against main's function", () => {
  for (const how of hows)
    it(`${how}: the new keys sent to main's definition: invalid_request raised, nothing written`, async () => {
      const { o, request } = await requestFor();
      const before = written(o.orderId);
      const claims = JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" });
      const done = sql(
        [
          "begin;",
          mainDefinition(),
          `select set_config('request.jwt.claims', '${claims}', true);`,
          `select platform_private.reserve_existing_before_119('${shop.id}', '${o.orderId}', '${how}', $req$${JSON.stringify(request)}$req$::jsonb);`,
          "rollback;",
        ].join("\n"),
      );
      expect(done.failed).toMatch(/ERROR:\s+invalid_request/);
      expect(written(o.orderId)).toBe(before);
      // The function in force is no longer main's: this PR's migration replaced it.
      expect(
        sqlValue(
          `select md5(prosrc) <> '${MAIN.md5}' from pg_proc where oid = 'platform_private.reserve_existing(uuid,uuid,text,jsonb)'::regprocedure;`,
        ),
      ).toBe("t");
    });
});
