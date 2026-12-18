/**
 * Issue 299 (Mark, 17 Dec 2026, Q5: B + C, split by who changed things).
 * On a held or booked order:
 *
 * - The SHOP's on/off changes since booking are set aside and the order's
 *   own coupon is kept as booked: switched off, archived, the shop's
 *   "Accept coupons" off, and its channels edited (answer 2). Example: booked
 *   3 days × ฿300 − ฿90 = ฿810, paid, the promo switched off, a 4th day
 *   added: ฿1,200 − ฿90 = ฿1,110, ฿300 due. change_rental_dates() is sent
 *   "coupon_kept_as_booked": true, only when such a change was set aside
 *   (answer 6).
 * - A coupon whose own rules the CUSTOMER's new dates break (minimum days,
 *   minimum spend, pickup window, nothing left for it to cover) comes off,
 *   shown in the preview, its use given back: 3 days shortened to 2 under a
 *   3-day minimum: Was ฿810, Now ฿600, the coupon off, ฿210 credit. Sent as
 *   "coupon_dropped": true. The coupon's terms are judged as they stand now
 *   (answer 1); both at once comes off (answer 3). The returning-customer
 *   discount is not added back (5 Dec 2026).
 * - Cancel follows the same split (cancel_rental()'s null amount already
 *   gives the use back on every status).
 * - Item 2: status_changed first in confirmDates(), confirmReserve() and
 *   confirmCoupon() (answer 4). Item 3: Cancel on a draft whose coupon's
 *   code was given to a new coupon drops the coupon.
 *
 * Drafts are unchanged (issue 267, coupon-spent.test.ts). The app's clock is
 * set on the context (ctx.now); the database's clock is real. Each block has
 * its own vehicles and days, and every money example a twin one day
 * earlier. ฿300 a day; amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { additionFor, changeContext, repriceBooking, type ChangeContext, type Repriced } from "@/lib/order-changes";
import { confirmCoupon, confirmDates, confirmReserve, type ConfirmSend } from "@/lib/order-edit-confirm";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sql, sqlValue, type TestTenant } from "./helpers";
import { customer, minutes, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

let shop: TestTenant;
const thb = (baht: number) => baht * 100;

beforeAll(async () => {
  shop = await createTenant("coupon-booked", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  await settings({});
}, 120_000);
afterAll(async () => deleteTenant(shop));

/** The shop's pricing settings: the returning discount off unless `returning` (a percentage). */
async function settings(o: { returning?: number; coupons?: boolean }) {
  const { error } = await shop.members.owner.db.rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: {
      deposit_mode: "none",
      returning_enabled: o.returning !== undefined,
      returning_percent_bp: (o.returning ?? 10) * 100,
      returning_rentals_needed: 1,
      coupons_enabled: o.coupons ?? true,
    } as never,
  });
  if (error) throw new Error(error.message);
}

// ------------------------------------------------------------------ days

/** 10:00 Bangkok on Monday 6 August 2029 (after coupon-spent's days). */
const W0 = Date.parse("2029-08-06T03:00:00Z");
const DAY = 86_400_000;
const day = (d: number) => new Date(W0 + d * DAY);
const monthsOn = (t: Date, months: number) => {
  const x = new Date(t.getTime());
  x.setUTCMonth(x.getUTCMonth() + months);
  return x;
};
/** The Bangkok day of `t` (10:00 Bangkok is the same day in UTC). */
const dayString = (t: Date) => t.toISOString().slice(0, 10);
let nextSlot = 0;
const slot = (days = 8) => {
  const s = nextSlot;
  nextSlot += days;
  return s;
};
/** Each money example, and its twin one day earlier. */
const twins = [
  { label: "", d: 1 },
  { label: " (its twin a day earlier)", d: 0 },
];

// ------------------------------------------------------------------ calls

const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;
type Answer = { ok: boolean; reason?: string } & Record<string, unknown>;

async function call(fn: string, args: Record<string, unknown>): Promise<Answer> {
  const { data, error } = await staff().rpc(fn as never, { p_tenant_id: shop.id, ...args } as never);
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as unknown as Answer;
}
/** A call answered, or its error as `error <code> <message>`. */
async function callRaw(fn: string, args: Record<string, unknown>): Promise<string> {
  const { data, error } = await staff().rpc(fn as never, { p_tenant_id: shop.id, ...args } as never);
  if (error) return `error ${error.code} ${error.message}`;
  const a = data as unknown as Answer;
  return a.ok ? "saved" : `refused ${a.reason}`;
}
const send: ConfirmSend = async (fn, args) => {
  const { data, error } = await staff().rpc(fn as never, args as never);
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as unknown as Answer as never;
};
async function ctxOf(orderId: string, at?: Date): Promise<ChangeContext> {
  const ctx = await changeContext(staff() as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  if (at) ctx.now = at;
  return ctx;
}

// ------------------------------------------------------------------ set-up

async function ownBike(price: { amount: number; period: "day" | "month" } = { amount: 300, period: "day" }) {
  const own = await vehicle(shop, 2);
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: own.id,
    p_settings: { pricing_method: "per_period", price_amount: thb(price.amount), price_period: price.period } as never,
  });
  if (error) throw new Error(error.message);
  return own.id;
}

type Coupon = { id: string; code: string };
type Rules = {
  baht?: number;
  percent?: number;
  code?: string;
  withSeason?: boolean;
  minDays?: number;
  minSpend?: number;
  pickupTo?: string;
  combinable?: boolean;
  products?: string[];
};

/** A coupon for staff bookings, with these rules. */
async function coupon(r: Rules): Promise<Coupon> {
  const code = r.code ?? `B299${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
  const { data, error } = await owner().rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: {
      code,
      ...(r.percent !== undefined
        ? { kind: "percent", percent_bp: r.percent * 100 }
        : { kind: "fixed", amount: String(thb(r.baht ?? 0)) }),
      ...(r.withSeason === false ? { with_season_discount: false } : {}),
      channels: ["staff"],
      with_returning_discount: r.combinable ?? false,
      ...(r.products ? { all_products: false, product_ids: r.products } : {}),
      ...(r.minDays ? { min_days: r.minDays } : {}),
      ...(r.minSpend ? { min_spend: String(thb(r.minSpend)) } : {}),
      ...(r.pickupTo ? { pickup_to: r.pickupTo } : {}),
    },
  } as never);
  if (error) throw new Error(error.message);
  return { code, id: (data as unknown as { id: string }).id };
}

/** The coupon changed by the owner (Settings › Coupons). */
async function couponNow(c: Coupon, change: Record<string, unknown>) {
  const { error } = await owner().rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: { id: c.id, ...change },
  } as never);
  if (error) throw new Error(error.message);
}

/** The shop's on/off changes (the set-aside group). */
type ShopChange = "switched off" | "archived" | "channels edited";
const shopChange = (c: Coupon, how: ShopChange) =>
  couponNow(
    c,
    how === "switched off" ? { active: false } : how === "archived" ? { archived: true } : { channels: ["booking_page"] },
  );

/** A season of `bp` (below 0: cheaper) on one product, on the Bangkok day `on`. */
async function seasonOn(productId: string, bp: number, on: string) {
  const { error } = await owner().rpc("save_price_rule", {
    p_tenant_id: shop.id,
    p_rule: {
      name: `Season ${randomUUID().slice(0, 8)}`,
      starts_on: on,
      ends_on: on,
      repeats_yearly: false,
      adjust_bp: bp,
      product_ids: [productId],
    } as never,
  });
  if (error) throw new Error(error.message);
}

const productOf = (o: Made) =>
  sqlValue(`select product_id::text from platform.rentals where order_id = '${o.orderId}' limit 1;`);

/** `who` picked up and returned a rental: a returning customer now. */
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
  expect(await call("pick_up", { p_order_id: past.booking_id })).toMatchObject({ ok: true });
  sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${past.booking_id}';`);
  expect(
    await call("return_rental", { p_order_id: past.booking_id, p_rental_id: past.lines[0].rental_ids[0], p_request: {} }),
  ).toMatchObject({ ok: true });
}

type Status = "draft" | "held" | "booked";
type Made = { orderId: string; rentalIds: string[]; start: Date; end: Date; who: string };

async function made(o: {
  start: Date;
  end: Date;
  status: Status;
  coupon?: Coupon;
  products?: string[];
  bikes?: number;
  who?: string;
}): Promise<Made> {
  const who = o.who ?? (await customer(shop));
  const products = o.products ?? Array.from({ length: o.bikes ?? 1 }, () => "");
  const own = products.includes("") ? await ownBike() : "";
  const saved = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: who,
    ...(o.coupon ? { couponCode: o.coupon.code } : {}),
    ...(o.status === "draft" ? { draft: true } : {}),
    ...(o.status === "held" ? { hold: true } : {}),
    lines: products.map((p) => ({ productId: p || own, quantity: 1, start: o.start, end: o.end })),
    idempotencyKey: randomUUID(),
  });
  if (!saved.ok) throw new Error(`book: ${JSON.stringify(saved)}`);
  const rentalIds = sqlValue(
    `select string_agg(id::text, ',' order by position) from platform.rentals where order_id = '${saved.booking_id}';`,
  ).split(",");
  return { orderId: saved.booking_id, rentalIds, start: o.start, end: o.end, who };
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
async function view(orderId: string) {
  const answer = await staff().rpc("order_view", { p_tenant_id: shop.id, p_order_id: orderId });
  if (answer.error) throw new Error(answer.error.message);
  return answer.data as unknown as {
    order: { coupon_amount: number | null };
    money: { balance: number; credit: number };
  };
}
const money = async (orderId: string) => {
  const m = (await view(orderId)).money;
  return { balance: m.balance, credit: m.credit };
};
const due = (baht: number) => ({ balance: thb(baht), credit: 0 });
const credit = (baht: number) => ({ balance: -thb(baht), credit: thb(baht) });

/** The last audit row's id: "nothing written" counts the rows after it. */
const auditMark = () => sqlValue(`select coalesce(max(id), 0) from platform.audit_events;`);

/**
 * Every row an edit of the order can write, as an md5 per table worked out
 * in SQL, and the audit rows after `mark` (read before the call).
 */
const written = (orderId: string, mark: string) =>
  sqlValue(`select json_build_object(
    'orders', (select md5(coalesce(string_agg(o::text, '|' order by o.id), '')) from platform.orders o where o.id = '${orderId}'),
    'rentals', (select md5(coalesce(string_agg(n::text, '|' order by n.id), '')) from platform.rentals n where n.order_id = '${orderId}'),
    'reservations', (select md5(coalesce(string_agg(r::text, '|' order by r.id), '')) from platform.reservations r where r.booking_id = '${orderId}'),
    'unit_blocks', (select md5(coalesce(string_agg(b::text, '|' order by b.id), '')) from platform.unit_blocks b
      where b.reservation_id in (select r.id from platform.reservations r where r.booking_id = '${orderId}')),
    'order_charges', (select md5(coalesce(string_agg(c::text, '|' order by c.id), '')) from platform.order_charges c where c.order_id = '${orderId}'),
    'order_lines', (select md5(coalesce(string_agg(l::text, '|' order by l.id), '')) from platform.order_lines l where l.order_id = '${orderId}'),
    'coupon_redemptions', (select md5(coalesce(string_agg(x::text, '|' order by x.id), '')) from platform.coupon_redemptions x where x.booking_id = '${orderId}'),
    'coupons', (select md5(coalesce(string_agg(c::text, '|' order by c.id), '')) from platform.coupons c where c.tenant_id = '${shop.id}'),
    'audit', (select count(*) from platform.audit_events a where a.tenant_id = '${shop.id}' and a.id > ${mark})
  )::text;`);
/** Records what the order holds before a call; `same()` then expects nothing written. */
function before(orderId: string) {
  const mark = auditMark();
  const was = written(orderId, mark);
  return { same: () => expect(written(orderId, mark), "nothing written").toBe(was) };
}

// ------------------------------------------------------------------ Change dates

type Dates = Map<string, { start: Date; end: Date }>;
const datesOf = (o: Made, start: Date, end: Date): Dates => new Map(o.rentalIds.map((id) => [id, { start, end }]));

async function shownAt(o: Made, dates: Dates, at?: Date): Promise<Repriced> {
  const b = await repriceBooking(await ctxOf(o.orderId, at), { dates, priceChoice: new Map() });
  if (!b.ok) throw new Error(`the preview: ${JSON.stringify(b)}`);
  return b.repriced;
}
/** What the dialog sends back with Confirm. */
const shownOf = (r: Repriced) => ({
  pricedAs: r.pricedAs,
  total: r.total,
  was: r.was,
  couponOff: r.couponOff ?? false,
  couponDropped: (r as { couponDropped?: boolean }).couponDropped ?? false,
});

/**
 * Preview and Confirm at `at`: what was shown (its total, and whether it
 * said the coupon comes off), answered and stored.
 */
async function move(o: Made, start: Date, end: Date, at?: Date) {
  const dates = datesOf(o, start, end);
  const shown = await shownAt(o, dates, at);
  const confirmed = await confirmDates(await ctxOf(o.orderId, at), dates, new Map(), shownOf(shown), send);
  return {
    answer: confirmed.sent && confirmed.answer.ok ? "saved" : JSON.stringify(confirmed),
    shown: shown.total,
    off: shownOf(shown).couponDropped,
    total: orderTotal(o.orderId),
    coupon: couponOn(o.orderId),
  };
}
/** Saved with the coupon kept (`coupon` "id amount"), or dropped (`coupon` "none", shown coming off). */
const saved = (total: number, coupon: string) => ({ answer: "saved", shown: total, off: coupon === "none", total, coupon });

// ------------------------------------------------------------------ cancel

/** cancel_rental() as the action sends it (no preview), priced at `at`. */
async function cancelAt(o: Made, rentalId: string, at?: Date) {
  const b = await repriceBooking(await ctxOf(o.orderId, at), { cancel: [rentalId] });
  if (!b.ok) return JSON.stringify(b);
  const { replace, charges, couponAmount, pricedAs } = b.repriced;
  const answer = await call("cancel_rental", {
    p_order_id: o.orderId,
    p_rental_id: rentalId,
    p_request: {
      replace,
      charges,
      ...(couponAmount !== undefined ? { coupon_amount: couponAmount } : {}),
      priced_as: pricedAs,
    },
  });
  return answer.ok ? "saved" : JSON.stringify(answer);
}

// ================================================================== the shop's changes: kept

describe("kept as booked: a coupon the shop switched off, archived, took off its channels, or stopped accepting", () => {
  // K1-K3: Mark's example, switched off, a 4th day added.
  for (const t of twins) {
    const s = slot();
    it(`K1: booked ฿810, the coupon switched off, a 4th day added: ฿1,200 − ฿90 = ฿1,110, the coupon kept, its use live, ฿1,110 due${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await shopChange(c, "switched off");
      expect(await move(o, day(s + t.d), day(s + t.d + 4))).toEqual(saved(thb(1110), kept(c, 90)));
      expect(liveUses(o.orderId)).toBe(String(thb(90)));
      expect(await money(o.orderId)).toEqual(due(1110));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`K2: booked and paid ฿810, the coupon switched off, a 4th day added: ฿1,110, ฿300 due${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await pay(o.orderId, thb(810));
      await shopChange(c, "switched off");
      expect(await move(o, day(s + t.d), day(s + t.d + 4))).toEqual(saved(thb(1110), kept(c, 90)));
      expect(await money(o.orderId)).toEqual(due(300));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`K3: held ฿810, the coupon switched off, a 4th day added: ฿1,110, the coupon kept, its use live${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "held", coupon: c });
      await shopChange(c, "switched off");
      expect(await move(o, day(s + t.d), day(s + t.d + 4))).toEqual(saved(thb(1110), kept(c, 90)));
      expect(liveUses(o.orderId)).toBe(String(thb(90)));
    });
  }
  // K4: archived.
  for (const t of twins) {
    const s = slot();
    it(`K4: booked and paid ฿810, the coupon archived, a 4th day added: ฿1,110, ฿300 due${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await pay(o.orderId, thb(810));
      await shopChange(c, "archived");
      expect(await move(o, day(s + t.d), day(s + t.d + 4))).toEqual(saved(thb(1110), kept(c, 90)));
      expect(await money(o.orderId)).toEqual(due(300));
    });
  }
  // K5: the shop's "Accept coupons" off.
  for (const t of twins) {
    const s = slot();
    it(`K5: booked and paid ฿810, the shop's "Accept coupons" off, a 4th day added: ฿1,110, ฿300 due${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await pay(o.orderId, thb(810));
      await settings({ coupons: false });
      try {
        expect(await move(o, day(s + t.d), day(s + t.d + 4))).toEqual(saved(thb(1110), kept(c, 90)));
      } finally {
        await settings({});
      }
      expect(await money(o.orderId)).toEqual(due(300));
    });
  }
  // K6: a percentage coupon, worked out on the new dates.
  for (const t of twins) {
    const s = slot();
    it(`K6: booked and paid ฿810 with a 10% coupon, switched off, a 4th day added: ฿1,200 − ฿120 = ฿1,080, ฿270 due${t.label}`, async () => {
      const c = await coupon({ percent: 10 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(orderTotal(o.orderId)).toBe(thb(810));
      await pay(o.orderId, thb(810));
      await shopChange(c, "switched off");
      expect(await move(o, day(s + t.d), day(s + t.d + 4))).toEqual(saved(thb(1080), kept(c, 120)));
      expect(await money(o.orderId)).toEqual(due(270));
    });
  }
  // K7: a monthly rate.
  for (const t of twins) {
    const s = slot(40);
    it(`K7: booked one month at ฿6,000 with a ฿600 coupon (฿5,400), switched off, moved a day later: ฿5,400, the coupon kept${t.label}`, async () => {
      const bike = await ownBike({ amount: 6000, period: "month" });
      const c = await coupon({ baht: 600 });
      const start = day(s + t.d);
      const o = await made({ start, end: monthsOn(start, 1), status: "booked", coupon: c, products: [bike] });
      expect(orderTotal(o.orderId)).toBe(thb(5400));
      await shopChange(c, "switched off");
      const next = day(s + t.d + 1);
      expect(await move(o, next, monthsOn(next, 1))).toEqual(saved(thb(5400), kept(c, 600)));
    });
  }
  // K8: ฿0.
  for (const t of twins) {
    const s = slot();
    it(`K8: booked ฿0 (3 days less a ฿900 coupon), switched off, a 4th day added: ฿1,200 − ฿900 = ฿300 due, the coupon kept at ฿900${t.label}`, async () => {
      const c = await coupon({ baht: 900 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(orderTotal(o.orderId)).toBe(0);
      await shopChange(c, "switched off");
      expect(await move(o, day(s + t.d), day(s + t.d + 4))).toEqual(saved(thb(300), kept(c, 900)));
      expect(await money(o.orderId)).toEqual(due(300));
    });
  }
  // K9: its channels edited (answer 2).
  for (const t of twins) {
    const s = slot();
    it(`K9: booked ฿810, the coupon's channels edited (no longer for staff bookings), moved a day later: ฿810, the coupon kept${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await shopChange(c, "channels edited");
      expect(await move(o, day(s + t.d + 1), day(s + t.d + 4))).toEqual(saved(thb(810), kept(c, 90)));
    });
  }
  // K10, K11: edited inside the booked period (not picked up) and after it.
  for (const t of twins) {
    const s = slot(10);
    it(`K10: booked ฿810, switched off, edited inside the booked period, moved to the next days: ฿810, the coupon kept${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await shopChange(c, "switched off");
      expect(await move(o, day(s + t.d + 2), day(s + t.d + 5), day(s + t.d + 1))).toEqual(saved(thb(810), kept(c, 90)));
    });
  }
  for (const t of twins) {
    const s = slot(10);
    it(`K11: booked ฿810, switched off, edited after the booked period, moved later: ฿810, the coupon kept${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await shopChange(c, "switched off");
      expect(await move(o, day(s + t.d + 5), day(s + t.d + 8), day(s + t.d + 4))).toEqual(saved(thb(810), kept(c, 90)));
    });
  }
});

// ================================================================== the customer's dates: comes off

describe("comes off: a coupon whose own rules the new dates break, shown in the preview, its use given back", () => {
  for (const t of twins) {
    const s = slot();
    it(`O1: booked ฿810 with a coupon for 3 days or more, made 2 days: ฿600, the coupon off, its use given back, ฿600 due${t.label}`, async () => {
      const c = await coupon({ baht: 90, minDays: 3 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(await move(o, day(s + t.d), day(s + t.d + 2))).toEqual(saved(thb(600), "none"));
      expect(liveUses(o.orderId)).toBe("");
      expect(await money(o.orderId)).toEqual(due(600));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`O2: Mark's example: booked and paid ฿810, 3-day minimum, made 2 days: Was ฿810, Now ฿600, the coupon off, ฿210 credit${t.label}`, async () => {
      const c = await coupon({ baht: 90, minDays: 3 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await pay(o.orderId, thb(810));
      const shown = await shownAt(o, datesOf(o, day(s + t.d), day(s + t.d + 2)));
      expect([shown.was, shown.total, shownOf(shown).couponDropped]).toEqual([thb(810), thb(600), true]);
      expect(await move(o, day(s + t.d), day(s + t.d + 2))).toEqual(saved(thb(600), "none"));
      expect(await money(o.orderId)).toEqual(credit(210));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`O3: held ฿810 with a 3-day minimum, made 2 days: ฿600, the coupon off, its use given back${t.label}`, async () => {
      const c = await coupon({ baht: 90, minDays: 3 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "held", coupon: c });
      expect(await move(o, day(s + t.d), day(s + t.d + 2))).toEqual(saved(thb(600), "none"));
      expect(liveUses(o.orderId)).toBe("");
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`O4: booked and paid ฿810, a coupon on a spend of ฿800 or more, made 2 days: ฿600, the coupon off, ฿210 credit${t.label}`, async () => {
      const c = await coupon({ baht: 90, minSpend: 800 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await pay(o.orderId, thb(810));
      expect(await move(o, day(s + t.d), day(s + t.d + 2))).toEqual(saved(thb(600), "none"));
      expect(await money(o.orderId)).toEqual(credit(210));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`O5: booked and paid ฿810, a coupon for pickups up to a day later, moved two days later: ฿900, the coupon off, ฿90 due${t.label}`, async () => {
      const c = await coupon({ baht: 90, pickupTo: dayString(day(s + t.d + 1)) });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await pay(o.orderId, thb(810));
      expect(await move(o, day(s + t.d + 2), day(s + t.d + 5))).toEqual(saved(thb(900), "none"));
      expect(await money(o.orderId)).toEqual(due(90));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`O6: booked and paid ฿810, a coupon not for season discounts, a −10% season on the new last day, moved a day later: ฿300 + ฿300 + ฿270 = ฿870, the coupon off, ฿60 due${t.label}`, async () => {
      const c = await coupon({ baht: 90, withSeason: false });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await pay(o.orderId, thb(810));
      await seasonOn(productOf(o), -1000, dayString(day(s + t.d + 3)));
      expect(await move(o, day(s + t.d + 1), day(s + t.d + 4))).toEqual(saved(thb(870), "none"));
      expect(await money(o.orderId)).toEqual(due(60));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`O7: booked and paid ฿810 with a 10% coupon for 3 days or more, made 2 days: ฿600, the coupon off, ฿210 credit${t.label}`, async () => {
      const c = await coupon({ percent: 10, minDays: 3 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(orderTotal(o.orderId)).toBe(thb(810));
      await pay(o.orderId, thb(810));
      expect(await move(o, day(s + t.d), day(s + t.d + 2))).toEqual(saved(thb(600), "none"));
      expect(await money(o.orderId)).toEqual(credit(210));
    });
  }
  for (const t of twins) {
    const s = slot(40);
    it(`O8: booked and paid one month ฿5,400 (฿600 coupon for pickups up to its first day), moved a day later: ฿6,000, the coupon off, ฿600 due${t.label}`, async () => {
      const bike = await ownBike({ amount: 6000, period: "month" });
      const start = day(s + t.d);
      const c = await coupon({ baht: 600, pickupTo: dayString(start) });
      const o = await made({ start, end: monthsOn(start, 1), status: "booked", coupon: c, products: [bike] });
      expect(orderTotal(o.orderId)).toBe(thb(5400));
      await pay(o.orderId, thb(5400));
      const next = day(s + t.d + 1);
      expect(await move(o, next, monthsOn(next, 1))).toEqual(saved(thb(6000), "none"));
      expect(await money(o.orderId)).toEqual(due(600));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`O9: booked ฿0 (a ฿900 coupon for 3 days or more), made 2 days: ฿600 due, the coupon off${t.label}`, async () => {
      const c = await coupon({ baht: 900, minDays: 3 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(orderTotal(o.orderId)).toBe(0);
      expect(await move(o, day(s + t.d), day(s + t.d + 2))).toEqual(saved(thb(600), "none"));
      expect(await money(o.orderId)).toEqual(due(600));
    });
  }
  // O10: the returning-customer discount is not added back (5 Dec 2026).
  for (const t of twins) {
    const s = slot();
    it(`O10: a returning customer (5%) booked ฿810 with a ฿90 coupon that beat it, 3-day minimum, made 2 days: ฿600, not ฿570${t.label}`, async () => {
      await settings({ returning: 5 });
      try {
        const who = await customer(shop);
        await returnedOnce(who);
        const c = await coupon({ baht: 90, minDays: 3 });
        const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c, who });
        expect(orderTotal(o.orderId)).toBe(thb(810));
        expect(await move(o, day(s + t.d), day(s + t.d + 2))).toEqual(saved(thb(600), "none"));
      } finally {
        await settings({});
      }
    });
  }
  // O11: both at once (answer 3).
  for (const t of twins) {
    const s = slot();
    it(`O11: booked and paid ฿810, the coupon switched off AND made 2 days under its 3-day minimum: ฿600, the coupon off, ฿210 credit${t.label}`, async () => {
      const c = await coupon({ baht: 90, minDays: 3 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await pay(o.orderId, thb(810));
      await shopChange(c, "switched off");
      expect(await move(o, day(s + t.d), day(s + t.d + 2))).toEqual(saved(thb(600), "none"));
      expect(await money(o.orderId)).toEqual(credit(210));
    });
  }
  // O12: terms the shop edits are judged as they stand now (answer 1).
  for (const t of twins) {
    const s = slot();
    it(`O12: booked and paid ฿810 with a 3-day minimum, the shop raises it to 5, a 4th day added: ฿1,200, the coupon off, ฿390 due${t.label}`, async () => {
      const c = await coupon({ baht: 90, minDays: 3 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await pay(o.orderId, thb(810));
      await couponNow(c, { min_days: 5 });
      expect(await move(o, day(s + t.d), day(s + t.d + 4))).toEqual(saved(thb(1200), "none"));
      expect(await money(o.orderId)).toEqual(due(390));
    });
  }
  // O13, O14: inside the booked period and after it.
  for (const t of twins) {
    const s = slot(10);
    it(`O13: booked ฿810, 3-day minimum, edited inside the booked period, moved to 2 days from the next day: ฿600, the coupon off${t.label}`, async () => {
      const c = await coupon({ baht: 90, minDays: 3 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(await move(o, day(s + t.d + 2), day(s + t.d + 4), day(s + t.d + 1))).toEqual(saved(thb(600), "none"));
    });
  }
  for (const t of twins) {
    const s = slot(10);
    it(`O14: booked ฿810, 3-day minimum, edited after the booked period, moved to 2 days later on: ฿600, the coupon off${t.label}`, async () => {
      const c = await coupon({ baht: 90, minDays: 3 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(await move(o, day(s + t.d + 5), day(s + t.d + 7), day(s + t.d + 4))).toEqual(saved(thb(600), "none"));
    });
  }
});

// ================================================================== Cancel

describe("Cancel follows the same split; a draft's reused code drops the coupon (item 3)", () => {
  for (const t of twins) {
    const s = slot();
    it(`C1: booked, two bikes ฿1,710, the coupon switched off, one cancelled: ฿810 with the coupon, its use kept${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c, bikes: 2 });
      expect(orderTotal(o.orderId)).toBe(thb(1710));
      await shopChange(c, "switched off");
      expect(await cancelAt(o, o.rentalIds[1])).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([
        thb(810),
        kept(c, 90),
        String(thb(90)),
      ]);
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`C2: booked and paid ฿1,710, the coupon switched off, one cancelled: ฿810, ฿900 credit${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c, bikes: 2 });
      await pay(o.orderId, thb(1710));
      await shopChange(c, "switched off");
      expect(await cancelAt(o, o.rentalIds[1])).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(810), kept(c, 90)]);
      expect(await money(o.orderId)).toEqual(credit(900));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`C3: held, two bikes ฿1,710, the coupon archived, one cancelled: ฿810 with the coupon${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "held", coupon: c, bikes: 2 });
      await shopChange(c, "archived");
      expect(await cancelAt(o, o.rentalIds[1])).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(810), kept(c, 90)]);
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`C4: booked, two bikes ฿1,710, "Accept coupons" off, one cancelled: ฿810 with the coupon${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c, bikes: 2 });
      await settings({ coupons: false });
      try {
        expect(await cancelAt(o, o.rentalIds[1])).toBe("saved");
      } finally {
        await settings({});
      }
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(810), kept(c, 90)]);
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`C5: booked and paid ฿1,620 with a 10% coupon, switched off, one cancelled: ฿900 − ฿90 = ฿810, ฿810 credit${t.label}`, async () => {
      const c = await coupon({ percent: 10 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c, bikes: 2 });
      expect(orderTotal(o.orderId)).toBe(thb(1620));
      await pay(o.orderId, thb(1620));
      await shopChange(c, "switched off");
      expect(await cancelAt(o, o.rentalIds[1])).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(810), kept(c, 90)]);
      expect(await money(o.orderId)).toEqual(credit(810));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`C6: booked and paid ฿1,710, a coupon on a spend of ฿1,500 or more, one cancelled: ฿900, the coupon off, ฿810 credit (a pin that can't be red)${t.label}`, async () => {
      const c = await coupon({ baht: 90, minSpend: 1500 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c, bikes: 2 });
      await pay(o.orderId, thb(1710));
      expect(await cancelAt(o, o.rentalIds[1])).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([thb(900), "none", ""]);
      expect(await money(o.orderId)).toEqual(credit(810));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`C7: booked bikes A and B (฿1,710), the coupon for A only, A cancelled: ฿900, the coupon off (a pin that can't be red)${t.label}`, async () => {
      const [a, b] = await Promise.all([ownBike(), ownBike()]);
      const c = await coupon({ baht: 90, products: [a] });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c, products: [a, b] });
      expect(orderTotal(o.orderId)).toBe(thb(1710));
      expect(await cancelAt(o, o.rentalIds[0])).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([thb(900), "none", ""]);
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`C8: item 3: a draft ฿1,710 with coupon X (฿90); X archived, Y saved with the same code for ฿50; one cancelled: ฿900, the coupon dropped (not ฿850 under X)${t.label}`, async () => {
      const x = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: x, bikes: 2 });
      expect(orderTotal(o.orderId)).toBe(thb(1710));
      await couponNow(x, { archived: true });
      await coupon({ baht: 50, code: x.code });
      expect(await cancelAt(o, o.rentalIds[1])).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(900), "none"]);
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`C9: item 3: the same with Y also ฿90: ฿900, the coupon dropped (not ฿810 under X)${t.label}`, async () => {
      const x = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: x, bikes: 2 });
      await couponNow(x, { archived: true });
      await coupon({ baht: 90, code: x.code });
      expect(await cancelAt(o, o.rentalIds[1])).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(900), "none"]);
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`C10: a draft ฿1,710, the coupon switched off, one cancelled: ฿900, the coupon dropped, as before (a pin that can't be red)${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: c, bikes: 2 });
      await shopChange(c, "switched off");
      expect(await cancelAt(o, o.rentalIds[1])).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(900), "none"]);
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`C11: booked ฿1,710, the coupon's channels edited, one cancelled: ฿810 with the coupon${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c, bikes: 2 });
      await shopChange(c, "channels edited");
      expect(await cancelAt(o, o.rentalIds[1])).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(810), kept(c, 90)]);
    });
  }
});

// ================================================================== item 2: status_changed first

describe("a held or booked order's own coupon is the order's, never the code's new match (coordinator's fault 1 on PR 302)", () => {
  // coupon_inputs() finds first the coupon the order holds a live use of,
  // and a held or booked order holds its coupon's use: the code finds X,
  // never Y. Without that ranking all six fail (cut-out on PR 302).
  for (const t of twins) {
    const s = slot();
    it(`RU1: booked and paid ฿810 with X (฿90); X archived, Y saved with X's code for ฿50; a 4th day added: ฿1,110, ฿300 due, X kept at ฿90 (a pin that can't be red)${t.label}`, async () => {
      const x = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: x });
      await pay(o.orderId, thb(810));
      await couponNow(x, { archived: true });
      await coupon({ baht: 50, code: x.code });
      expect(await move(o, day(s + t.d), day(s + t.d + 4))).toEqual(saved(thb(1110), kept(x, 90)));
      expect(liveUses(o.orderId)).toBe(String(thb(90)));
      expect(await money(o.orderId)).toEqual(due(300));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`RU2: held, two bikes ฿1,710 with X; X archived, Y saved with X's code for ฿50; one cancelled: ฿810 with X (a pin that can't be red)${t.label}`, async () => {
      const x = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "held", coupon: x, bikes: 2 });
      expect(orderTotal(o.orderId)).toBe(thb(1710));
      await couponNow(x, { archived: true });
      await coupon({ baht: 50, code: x.code });
      expect(await cancelAt(o, o.rentalIds[1])).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([
        thb(810),
        kept(x, 90),
        String(thb(90)),
      ]);
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`RU3: booked and paid ฿810 with X (3-day minimum); X archived, Y saved with X's code; made 2 days: X comes off on its own terms, ฿600, ฿210 credit, Y untouched (a pin that can't be red)${t.label}`, async () => {
      const x = await coupon({ baht: 90, minDays: 3 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: x });
      await pay(o.orderId, thb(810));
      await couponNow(x, { archived: true });
      const y = await coupon({ baht: 50, code: x.code });
      const shown = await shownAt(o, datesOf(o, day(s + t.d), day(s + t.d + 2)));
      expect([shown.was, shown.total, shownOf(shown).couponDropped]).toEqual([thb(810), thb(600), true]);
      expect(await move(o, day(s + t.d), day(s + t.d + 2))).toEqual(saved(thb(600), "none"));
      expect(liveUses(o.orderId)).toBe("");
      expect(
        sqlValue(
          `select count(*) from platform.coupon_redemptions where booking_id = '${o.orderId}' and coupon_id = '${x.id}' and released_at is not null;`,
        ),
      ).toBe("1");
      expect(sqlValue(`select count(*) from platform.coupon_redemptions where coupon_id = '${y.id}';`)).toBe("0");
      expect(await money(o.orderId)).toEqual(credit(210));
    });
  }
});

describe("a change of dates on an added rental judges the coupon only with the booking charge (Fable's review of PR 302)", () => {
  /** Booked A for 3 days with coupon `c`, then B (a bike of its own) added for the same 3 days. */
  async function withAddition(s: number, c: Coupon) {
    const o = await made({ start: day(s), end: day(s + 3), status: "booked", coupon: c });
    const b = await ownBike();
    const ctx = await ctxOf(o.orderId);
    const built = await additionFor(ctx, shop.locationId, [{ productId: b, quantity: 1, start: day(s), end: day(s + 3) }]);
    if (!built.ok) throw new Error(`addition: ${JSON.stringify(built)}`);
    expect(built.total, "B's addition").toBe(thb(900));
    expect(
      await call("add_to_order", { p_order_id: o.orderId, p_request: { lines: built.lines, charges: [built.charge] } }),
    ).toMatchObject({ ok: true });
    const rentalIds = sqlValue(
      `select string_agg(id::text, ',' order by position) from platform.rentals where order_id = '${o.orderId}';`,
    ).split(",");
    expect(rentalIds).toHaveLength(2);
    expect(orderTotal(o.orderId)).toBe(thb(1710));
    return { o: { ...o, rentalIds }, a: rentalIds[0], b: rentalIds[1] };
  }
  /**
   * Preview, then a Confirm of what it showed (issue 303, Mark, 18 Dec 2026,
   * Q1 A: an added rental never touches the order's coupon): what B's
   * change was shown at, the answer, the order's total and coupon, its live
   * uses, and the coupon keys sent.
   */
  async function addedDates(o: Made, rentalId: string, start: Date, end: Date) {
    const dates: Dates = new Map([[rentalId, { start, end }]]);
    const preview = await repriceBooking(await ctxOf(o.orderId), { dates, priceChoice: new Map() });
    if (!preview.ok) return { answer: `preview ${preview.reason}` };
    const sent: Record<string, unknown>[] = [];
    const spy: ConfirmSend = async (fn, args) => {
      sent.push((args as { p_request: Record<string, unknown> }).p_request);
      return send(fn, args);
    };
    const confirmed = await confirmDates(await ctxOf(o.orderId), dates, new Map(), shownOf(preview.repriced), spy);
    return {
      answer: confirmed.sent && confirmed.answer.ok ? "saved" : JSON.stringify(confirmed),
      shown: preview.repriced.total,
      total: orderTotal(o.orderId),
      coupon: couponOn(o.orderId),
      uses: liveUses(o.orderId),
      keys: Object.keys(sent[0] ?? {}).filter((k) => k.startsWith("coupon")).sort(),
    };
  }
  /** Saved with B's change shown at `shown`, the order at `total`, the coupon ฿90 kept with its use live. */
  const keptUntouched = (c: Coupon, shown: number, total: number) => ({
    answer: "saved",
    shown,
    total,
    coupon: kept(c, 90),
    uses: String(thb(90)),
    keys: ["coupon_untouched"],
  });

  for (const t of twins) {
    const s = slot();
    it(`AD1: booked A ฿810 (a ฿90 coupon for A only), B added ฿900; B moved a day: saved, B ฿900, ฿1,710, the coupon ฿90 kept, its use live, coupon_untouched sent${t.label}`, async () => {
      const a = await ownBike();
      const c = await coupon({ baht: 90, products: [a] });
      const o0 = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c, products: [a] });
      const bike = await ownBike();
      const built = await additionFor(await ctxOf(o0.orderId), shop.locationId, [
        { productId: bike, quantity: 1, start: day(s + t.d), end: day(s + t.d + 3) },
      ]);
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.total).toBe(thb(900));
      expect(
        await call("add_to_order", { p_order_id: o0.orderId, p_request: { lines: built.lines, charges: [built.charge] } }),
      ).toMatchObject({ ok: true });
      const b = sqlValue(`select id from platform.rentals where order_id = '${o0.orderId}' and product_id = '${bike}';`);
      expect(orderTotal(o0.orderId)).toBe(thb(1710));
      expect(await addedDates(o0, b, day(s + t.d + 1), day(s + t.d + 4))).toEqual(keptUntouched(c, thb(900), thb(1710)));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`AD2: booked A ฿810 (a ฿90 coupon for 3 days or more), B added ฿900; B made 2 days: saved, B ฿600, ฿1,410, the coupon ฿90 kept, its use live${t.label}`, async () => {
      const c = await coupon({ baht: 90, minDays: 3 });
      const { o, b } = await withAddition(s + t.d, c);
      expect(await addedDates(o, b, day(s + t.d), day(s + t.d + 2))).toEqual(keptUntouched(c, thb(600), thb(1410)));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`AD3: the AD2 order paid ฿1,710, A made 2 days: the coupon comes off judged on A: A ฿600, B ฿900, ฿1,500, ฿210 credit, the use given back (a pin: green on this PR before the fix)${t.label}`, async () => {
      const c = await coupon({ baht: 90, minDays: 3 });
      const { o, a } = await withAddition(s + t.d, c);
      await pay(o.orderId, thb(1710));
      const dates: Dates = new Map([[a, { start: day(s + t.d), end: day(s + t.d + 2) }]]);
      const shown = await shownAt(o, dates);
      expect([shown.was, shown.total, shownOf(shown).couponDropped]).toEqual([thb(810), thb(600), true]);
      const confirmed = await confirmDates(await ctxOf(o.orderId), dates, new Map(), shownOf(shown), send);
      expect(confirmed).toMatchObject({ sent: true, answer: { ok: true } });
      expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([thb(1500), "none", ""]);
      expect(
        sqlValue(
          `select string_agg(total::text, ',' order by kind) from platform.order_charges where order_id = '${o.orderId}' and status = 'open' and kind = 'addition';`,
        ),
      ).toBe(String(thb(900)));
      expect(await money(o.orderId)).toEqual(credit(210));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`AD4: the AD1 order with the coupon switched off by the shop, B moved a day: saved, ฿1,710, the coupon kept, coupon_untouched sent (no coupon_kept_as_booked)${t.label}`, async () => {
      const a = await ownBike();
      const c = await coupon({ baht: 90, products: [a] });
      const o0 = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c, products: [a] });
      const bike = await ownBike();
      const built = await additionFor(await ctxOf(o0.orderId), shop.locationId, [
        { productId: bike, quantity: 1, start: day(s + t.d), end: day(s + t.d + 3) },
      ]);
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(
        await call("add_to_order", { p_order_id: o0.orderId, p_request: { lines: built.lines, charges: [built.charge] } }),
      ).toMatchObject({ ok: true });
      const b = sqlValue(`select id from platform.rentals where order_id = '${o0.orderId}' and product_id = '${bike}';`);
      await shopChange(c, "switched off");
      expect(await addedDates(o0, b, day(s + t.d + 1), day(s + t.d + 4))).toEqual(keptUntouched(c, thb(900), thb(1710)));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`AD5: booked A ฿810 (a ฿90 coupon on every product), B added ฿900; the coupon switched off; B moved a day: saved, B ฿900 (not ฿810), ฿1,710, the coupon kept${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const { o, b } = await withAddition(s + t.d, c);
      await shopChange(c, "switched off");
      expect(await addedDates(o, b, day(s + t.d + 1), day(s + t.d + 4))).toEqual(keptUntouched(c, thb(900), thb(1710)));
    });
  }
});

describe("status_changed is answered before the re-price's own refusal (item 2, answer 4)", () => {
  for (const t of twins) {
    const s = slot();
    it(`S1: Change dates shown on a booked order (฿1,110 with a switched-off coupon kept); unreserved to a draft before Confirm: status_changed, nothing sent${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await shopChange(c, "switched off");
      expect(await call("unreserve_order", { p_order_id: o.orderId })).toMatchObject({ ok: true });
      const b = before(o.orderId);
      const dates = datesOf(o, day(s + t.d), day(s + t.d + 4));
      const shown = { pricedAs: "booked" as const, total: thb(1110), was: thb(810), couponOff: false };
      expect(await confirmDates(await ctxOf(o.orderId), dates, new Map(), shown, send)).toEqual({
        sent: false,
        answer: { ok: false, reason: "status_changed" },
      });
      b.same();
    });
  }
  // S2 is a pin that can't be red: Reserve re-prices a draft only, so on an
  // order reserved meanwhile the re-price has nothing to price and never
  // refuses; Confirm reaches its status check either way. It pins that the
  // one check (refusedAfterStatus) leaves the answer status_changed.
  for (const t of twins) {
    const s = slot();
    it(`S2: Reserve shown on a draft (฿810); reserved meanwhile, then its coupon's minimum spend raised to ฿1,000: status_changed, nothing sent (a pin that can't be red)${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: c });
      const shown = await repriceBooking(await ctxOf(o.orderId), { reserve: true });
      if (!shown.ok) throw new Error(JSON.stringify(shown));
      expect(shown.repriced.total).toBe(thb(810));
      expect(await call("reserve_order", { p_order_id: o.orderId })).toMatchObject({ ok: true });
      await couponNow(c, { min_spend: String(thb(1000)) });
      const b = before(o.orderId);
      expect(
        await confirmReserve(
          await ctxOf(o.orderId),
          "reserve",
          {
            pricedAs: shown.repriced.pricedAs,
            total: shown.repriced.total,
            was: shown.repriced.was,
            couponOff: shown.repriced.couponOff ?? false,
          },
          send,
        ),
      ).toEqual({ sent: false, answer: { ok: false, reason: "status_changed" } });
      b.same();
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`S3: Change coupon shown on a draft with a new code Z; the draft reserved meanwhile, then Z switched off: status_changed, nothing sent${t.label}`, async () => {
      const own = await coupon({ baht: 90 });
      const z = await coupon({ baht: 100 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: own });
      const shown = await repriceBooking(await ctxOf(o.orderId), { couponCode: z.code });
      if (!shown.ok) throw new Error(JSON.stringify(shown));
      expect(shown.repriced.total).toBe(thb(800));
      expect(await call("reserve_order", { p_order_id: o.orderId })).toMatchObject({ ok: true });
      await shopChange(z, "switched off");
      const b = before(o.orderId);
      expect(
        await confirmCoupon(
          await ctxOf(o.orderId),
          z.code,
          { pricedAs: shown.repriced.pricedAs, total: shown.repriced.total, was: shown.repriced.was, applied: true },
          send,
        ),
      ).toEqual({ sent: false, answer: { ok: false, reason: "status_changed" } });
      b.same();
    });
  }
});

// ================================================================== the database's rules for the two keys

describe("change_rental_dates(): coupon_kept_as_booked and coupon_dropped", () => {
  /** A booked ฿810 order with a ฿90 coupon (`rules`), and a move priced while it applies. */
  async function priced(s: number, status: Status = "booked", rules: Rules = { baht: 90 }) {
    const c = await coupon(rules);
    const o = await made({ start: day(s), end: day(s + 3), status, coupon: c });
    const shown = await shownAt(o, datesOf(o, day(s + 1), day(s + 4)));
    const request = (extra: Record<string, unknown>) => ({
      p_order_id: o.orderId,
      p_request: {
        rentals: o.rentalIds.map((id) => ({
          rental_id: id,
          starts_at: day(s + 1).toISOString(),
          ends_at: day(s + 4).toISOString(),
        })),
        replace: shown.replace,
        charges: shown.charges,
        coupon_amount: shown.couponAmount ?? null,
        priced_as: shown.pricedAs,
        ...extra,
      },
    });
    return { c, o, shown, request };
  }
  const INVALID = "error 22023 invalid_request";

  {
    const s = slot();
    it("R1: coupon_kept_as_booked on a draft (priced_as draft): invalid_request, nothing written (a pin that can't be red)", async () => {
      const { o, request } = await priced(s, "draft");
      const b = before(o.orderId);
      expect(await callRaw("change_rental_dates", request({ coupon_kept_as_booked: true }))).toBe(INVALID);
      b.same();
    });
  }
  {
    const s = slot();
    it("R2: coupon_dropped with an amount: invalid_request, nothing written (a pin that can't be red)", async () => {
      const { o, request } = await priced(s);
      const b = before(o.orderId);
      expect(await callRaw("change_rental_dates", request({ coupon_dropped: true }))).toBe(INVALID);
      b.same();
    });
  }
  {
    const s = slot();
    it("R3: both keys at once: invalid_request, nothing written (a pin that can't be red)", async () => {
      const { o, request } = await priced(s);
      const b = before(o.orderId);
      expect(
        await callRaw("change_rental_dates", request({ coupon_kept_as_booked: true, coupon_dropped: true })),
      ).toBe(INVALID);
      expect(
        await callRaw(
          "change_rental_dates",
          request({ coupon_amount: null, coupon_kept_as_booked: true, coupon_dropped: true }),
        ),
      ).toBe(INVALID);
      b.same();
    });
  }
  {
    const s = slot();
    it("R4: coupon_dropped beside coupon_off, either key not true, kept without an amount: invalid_request, nothing written (a pin that can't be red)", async () => {
      const { o, request } = await priced(s);
      const b = before(o.orderId);
      expect(
        await callRaw("change_rental_dates", request({ coupon_amount: null, coupon_dropped: true, coupon_off: true })),
      ).toBe(INVALID);
      expect(await callRaw("change_rental_dates", request({ coupon_amount: null, coupon_dropped: "yes" }))).toBe(INVALID);
      expect(await callRaw("change_rental_dates", request({ coupon_kept_as_booked: false }))).toBe(INVALID);
      // Kept goes with an amount: a null one is invalid_request, not a refusal.
      expect(await callRaw("change_rental_dates", request({ coupon_amount: null, coupon_kept_as_booked: true }))).toBe(
        INVALID,
      );
      b.same();
    });
  }
  {
    const s = slot();
    it("R5: coupon_kept_as_booked still checks a fixed coupon's cap: ฿100 sent for a switched-off ฿90 coupon: coupon_not_valid, nothing written", async () => {
      const { c, o, request } = await priced(s);
      await shopChange(c, "switched off");
      const b = before(o.orderId);
      expect(
        await callRaw("change_rental_dates", request({ coupon_amount: thb(100), coupon_kept_as_booked: true })),
      ).toBe("refused coupon_not_valid");
      b.same();
    });
  }
  {
    const s = slot();
    it("R6: coupon_kept_as_booked keeps a switched-off coupon: saved, the use kept, the audit says so", async () => {
      const { c, o, request } = await priced(s);
      await shopChange(c, "switched off");
      expect(await callRaw("change_rental_dates", request({ coupon_kept_as_booked: true }))).toBe("saved");
      expect([couponOn(o.orderId), liveUses(o.orderId)]).toEqual([kept(c, 90), String(thb(90))]);
      expect(
        sqlValue(
          `select (after ->> 'coupon_kept_as_booked') from platform.audit_events where entity = 'bookings' and entity_id = '${o.orderId}' and action = 'change_dates' order by id desc limit 1;`,
        ),
      ).toBe("true");
    });
  }
  {
    const s = slot();
    it("R7: coupon_dropped gives the use back as coupon_off does: the one redemption released (its amount as it was), the order's coupon cleared, the audit says so", async () => {
      const { o, request } = await priced(s, "booked", { baht: 90, minDays: 3 });
      const use = sqlValue(
        `select id || ' ' || amount from platform.coupon_redemptions where booking_id = '${o.orderId}' and released_at is null;`,
      );
      expect(await callRaw("change_rental_dates", request({ coupon_amount: null, coupon_dropped: true }))).toBe("saved");
      expect(
        sqlValue(
          `select string_agg(id || ' ' || amount || ' ' || (released_at is not null), ',') from platform.coupon_redemptions where booking_id = '${o.orderId}';`,
        ),
      ).toBe(`${use} true`);
      expect(couponOn(o.orderId)).toBe("none");
      expect(
        sqlValue(
          `select (after ->> 'coupon_dropped') from platform.audit_events where entity = 'bookings' and entity_id = '${o.orderId}' and action = 'change_dates' order by id desc limit 1;`,
        ),
      ).toBe("true");
    });
  }
  {
    const s = slot();
    it("R8: release's app (an amount, no key) on a booked order whose coupon is switched off: coupon_not_valid, nothing written (a pin that can't be red)", async () => {
      const { c, o, request } = await priced(s);
      await shopChange(c, "switched off");
      const b = before(o.orderId);
      expect(await callRaw("change_rental_dates", request({}))).toBe("refused coupon_not_valid");
      expect(await callRaw("change_rental_dates", request({ coupon_amount: null }))).toBe("refused coupon_not_valid");
      b.same();
    });
  }
  {
    const s = slot();
    it("R9: a later reader after a kept change: booked and paid ฿810, switched off, a 4th day added, then moved a day: order_view's coupon ฿90, one live use, ฿300 due", async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + 1), end: day(s + 4), status: "booked", coupon: c });
      await pay(o.orderId, thb(810));
      await shopChange(c, "switched off");
      expect(await move(o, day(s + 1), day(s + 5))).toEqual(saved(thb(1110), kept(c, 90)));
      expect(await move(o, day(s + 2), day(s + 6))).toEqual(saved(thb(1110), kept(c, 90)));
      expect((await view(o.orderId)).order.coupon_amount).toBe(thb(90));
      expect(liveUses(o.orderId)).toBe(String(thb(90)));
      expect(await money(o.orderId)).toEqual(due(300));
    });
  }
  {
    const s = slot();
    it("R10: a later reader after the coupon came off: paid ฿810, made 2 days (฿600), then 3 days again: ฿900, the coupon stays off, order_view's coupon none, no live use, ฿90 due", async () => {
      const c = await coupon({ baht: 90, minDays: 3 });
      const o = await made({ start: day(s + 1), end: day(s + 4), status: "booked", coupon: c });
      await pay(o.orderId, thb(810));
      expect(await move(o, day(s + 1), day(s + 3))).toEqual(saved(thb(600), "none"));
      expect(await money(o.orderId)).toEqual(credit(210));
      const back = await move(o, day(s + 1), day(s + 4));
      expect([back.answer, back.total, back.coupon, back.off]).toEqual(["saved", thb(900), "none", false]);
      expect((await view(o.orderId)).order.coupon_amount).toBeNull();
      expect(liveUses(o.orderId)).toBe("");
      expect(await money(o.orderId)).toEqual(due(90));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`R12: a booked order with no coupon, coupon_kept_as_booked or coupon_dropped sent: without a coupon_amount invalid_request; with one (an amount, or null beside coupon_dropped) try_again, the answer for a coupon that came off after the app's read (issue 315); nothing written${t.label}`, async () => {
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked" });
      const shown = await shownAt(o, datesOf(o, day(s + t.d + 1), day(s + t.d + 4)));
      expect(shown.couponAmount).toBeUndefined();
      const request = (extra: Record<string, unknown>) => ({
        p_order_id: o.orderId,
        p_request: {
          rentals: o.rentalIds.map((id) => ({
            rental_id: id,
            starts_at: day(s + t.d + 1).toISOString(),
            ends_at: day(s + t.d + 4).toISOString(),
          })),
          replace: shown.replace,
          charges: shown.charges,
          priced_as: shown.pricedAs,
          ...extra,
        },
      });
      // An order with no coupon takes no "coupon_amount" key at all, and
      // each key needs one (kept: an amount; dropped: null). Without it the
      // key's own shape refuses the request: invalid_request. With it, the
      // check "an amount is sent, the order has no coupon" answers
      // try_again from 20270101000800 on (issue 315, Mark, 18 Dec 2026: the
      // order's coupon came off between the app's read and the call; before,
      // invalid_request). Without that check the third saves (cut-out on
      // PR 302). The request is valid without the keys (checked last, so it
      // saves).
      const b = before(o.orderId);
      for (const extra of [{ coupon_kept_as_booked: true }, { coupon_dropped: true }])
        expect(await callRaw("change_rental_dates", request(extra)), JSON.stringify(extra)).toBe(INVALID);
      for (const extra of [
        { coupon_kept_as_booked: true, coupon_amount: String(thb(90)) },
        { coupon_dropped: true, coupon_amount: null },
      ])
        expect(await callRaw("change_rental_dates", request(extra)), JSON.stringify(extra)).toBe("refused try_again");
      b.same();
      expect(await callRaw("change_rental_dates", request({}))).toBe("saved");
    });
  }
  {
    it("R11: a picked-up order: change_rental_dates not_editable, cancel_rental not_cancellable, nothing written (a pin that can't be red)", async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: minutes(-60), end: minutes(3 * 24 * 60), status: "booked", coupon: c, bikes: 2 });
      expect(await call("pick_up", { p_order_id: o.orderId })).toMatchObject({ ok: true });
      await shopChange(c, "switched off");
      const b = before(o.orderId);
      expect(
        await callRaw("change_rental_dates", {
          p_order_id: o.orderId,
          p_request: {
            rentals: [{ rental_id: o.rentalIds[0], starts_at: minutes(-60).toISOString(), ends_at: minutes(4 * 24 * 60).toISOString() }],
            replace: [],
            charges: [],
            coupon_amount: String(thb(90)),
            coupon_kept_as_booked: true,
            priced_as: "booked",
          },
        }),
      ).toMatch(/^(refused not_editable|error 22023 invalid_request)$/);
      expect(
        await callRaw("cancel_rental", {
          p_order_id: o.orderId,
          p_rental_id: o.rentalIds[1],
          p_request: { replace: [], charges: [], coupon_amount: String(thb(90)), priced_as: "booked" },
        }),
      ).toBe("refused not_cancellable");
      b.same();
    });
  }
});
