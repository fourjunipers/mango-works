/**
 * Issue 267 (Mark, 17 Dec 2026): a coupon that no longer applies on Change
 * dates. Before this, the preview priced the order without the coupon and
 * said nothing, Confirm priced the same, sent `coupon_amount: null`, and
 * change_rental_dates() refused it (coupon_not_valid) on every Confirm.
 *
 * - Q1 (a), a draft: its own coupon refused by its own rules, or taking
 *   nothing, answers coupon_not_valid at the preview (no figure, no
 *   Confirm); Confirm answers the same with nothing sent. Staff take the
 *   coupon off (Change coupon), then change the dates.
 * - Q2 (b), a held or booked order: its OWN coupon is kept as booked. Its
 *   date and use rules (valid from, valid to, uses in total, uses per
 *   customer) are not judged again; everything else is (switched off,
 *   archived, coupons off, its products, its pickup dates, minimum days and
 *   minimum spend on the new dates: coupon_not_valid at the preview). A
 *   code being put on by Change coupon is still judged in full.
 *   Issue 299 (Mark, 17 Dec 2026, Q5 B + C) changed this for held and
 *   booked orders: the shop's on/off changes (switched off, archived, coupons
 *   off, its channels) are set aside, and a coupon its own rules refuse on
 *   the new dates comes off (B8, B9 and the "d" pins; coupon-booked.test.ts).
 * - Q3 (a), Cancel: a draft as before (the coupon is dropped, as taking it
 *   off first would); held and booked follow Q2.
 *
 * Reserve and Hold of a draft are unchanged (issue 119: coupon_not_valid):
 * pinned here beside it.
 *
 * The app's clock is set on the context (ctx.now), as the M1 tests of
 * order-edits-shown-total do: a coupon valid to 31 May 2029 is judged on
 * 1 June 2029. The database's own clock is real; change_rental_dates() and
 * cancel_rental() check neither a coupon's dates nor its uses.
 *
 * Each block has its own vehicles and its own days, and every money example
 * a twin one day earlier. ฿300 a day; amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { changeContext, repriceBooking, type ChangeContext, type Repriced } from "@/lib/order-changes";
import { confirmCoupon, confirmDates, confirmReserve, type ConfirmSend } from "@/lib/order-edit-confirm";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sql, sqlValue, type TestTenant } from "./helpers";
import { customer, minutes, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

let shop: TestTenant;
const thb = (baht: number) => baht * 100;

beforeAll(async () => {
  shop = await createTenant("coupon-spent", {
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

// ------------------------------------------------------------------ days and clocks

/** 10:00 Bangkok on Monday 4 June 2029. */
const W0 = Date.parse("2029-06-04T03:00:00Z");
const DAY = 86_400_000;
const day = (d: number) => new Date(W0 + d * DAY);
const monthsOn = (t: Date, months: number) => {
  const x = new Date(t.getTime());
  x.setUTCMonth(x.getUTCMonth() + months);
  return x;
};
/** The Bangkok day of `t` (10:00 Bangkok is the same day in UTC). */
const dayString = (t: Date) => t.toISOString().slice(0, 10);
/** Each test block's own days, fixed when the file is collected, never overlapping. */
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

/** The coupons' last valid day. */
const VALID_TO = "2029-05-31";
/** 10:00 Bangkok on its last valid day. */
const VALID = new Date("2029-05-31T03:00:00Z");
/** 23:59 Bangkok on its last valid day. */
const LAST_MINUTE = new Date("2029-05-31T16:59:00Z");
/** 10:00 Bangkok the day after: expired. */
const EXPIRED = new Date("2029-06-01T03:00:00Z");

// ------------------------------------------------------------------ calls

const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;
type Answer = { ok: boolean; reason?: string } & Record<string, unknown>;

async function call(fn: string, args: Record<string, unknown>): Promise<Answer> {
  const { data, error } = await staff().rpc(fn as never, { p_tenant_id: shop.id, ...args } as never);
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as unknown as Answer;
}
const send: ConfirmSend = async (fn, args) => {
  const { data, error } = await staff().rpc(fn as never, args as never);
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as unknown as Answer as never;
};
/** The order's context, its clock at `at` (left out: now). */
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
  /** A fixed amount, or `percent` off. */
  baht?: number;
  percent?: number;
  /** The code (left out: a new one). */
  code?: string;
  /** May be used on lines a season discount made cheaper (left out: yes). */
  withSeason?: boolean;
  validTo?: string;
  maxUses?: number;
  perCustomer?: number;
  minDays?: number;
  minSpend?: number;
  pickupTo?: string;
  combinable?: boolean;
  products?: string[];
};

/** A fixed coupon of ฿`baht` for staff bookings, with these rules. */
async function coupon(r: Rules): Promise<Coupon> {
  const code = r.code ?? `S267${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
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
      ...(r.validTo ? { valid_to: r.validTo } : {}),
      ...(r.maxUses ? { max_uses: r.maxUses } : {}),
      ...(r.perCustomer ? { max_uses_per_customer: r.perCustomer } : {}),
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

/** The order's one product (the bike `made` gave it). */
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

/** An order of one rental per product (one bike of its own unless given), saved by the owner. */
async function made(o: {
  start: Date;
  end: Date;
  status: Status;
  coupon?: Coupon;
  products?: string[];
  bikes?: number;
  typed?: { line: number; baht: number };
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
    ...(o.typed ? { priceChanges: [{ line: o.typed.line, amount: BigInt(thb(o.typed.baht)), reason: "" }] } : {}),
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
/** Everything an edit writes, to see that nothing was. */
const written = (orderId: string) =>
  sqlValue(`select json_build_object(
    'charges', (select coalesce(json_agg(json_build_object('id', c.id, 'status', c.status, 'total', c.total) order by c.id), '[]')
      from platform.order_charges c where c.order_id = '${orderId}'),
    'rentals', (select coalesce(json_agg(json_build_object('id', n.id, 'status', n.status, 'starts_at', n.starts_at, 'ends_at', n.ends_at) order by n.id), '[]')
      from platform.rentals n where n.order_id = '${orderId}'),
    'uses', (select coalesce(json_agg(json_build_object('id', x.id, 'amount', x.amount, 'released', x.released_at) order by x.id), '[]')
      from platform.coupon_redemptions x where x.booking_id = '${orderId}'),
    'order', (select json_build_object('status', o.status, 'coupon_id', o.coupon_id, 'coupon_amount', o.coupon_amount)
      from platform.orders o where o.id = '${orderId}'),
    'audit', (select count(*) from platform.audit_events a where a.entity = 'bookings' and a.entity_id = '${orderId}')
  )::text;`);

// ------------------------------------------------------------------ Change dates

type Dates = Map<string, { start: Date; end: Date }>;
/** Every rental of the order moved to `start`–`end`. */
const datesOf = (o: Made, start: Date, end: Date): Dates => new Map(o.rentalIds.map((id) => [id, { start, end }]));

/** The Change dates preview as the action prices it, at `at`. */
async function previewAt(o: Made, dates: Dates, at?: Date) {
  return repriceBooking(await ctxOf(o.orderId, at), { dates, priceChoice: new Map() });
}
async function shownAt(o: Made, dates: Dates, at?: Date): Promise<Repriced> {
  const b = await previewAt(o, dates, at);
  if (!b.ok) throw new Error(JSON.stringify(b));
  return b.repriced;
}
type Shown = { total: number; was: number };
/** What the dialog sends back with Confirm. */
const shownOf = (r: Repriced | Shown) => ({
  pricedAs: "pricedAs" in r ? r.pricedAs : ("draft" as const),
  total: r.total,
  was: r.was,
  couponOff: "couponOff" in r ? (r.couponOff ?? false) : false,
  // Issue 299: the preview said a held or booked order's coupon comes off.
  couponDropped: "couponDropped" in r ? Boolean((r as { couponDropped?: boolean }).couponDropped) : false,
});

/** Preview and Confirm at `at`; what was shown, answered and stored. */
async function move(o: Made, start: Date, end: Date, at?: Date) {
  const dates = datesOf(o, start, end);
  const shown = await shownAt(o, dates, at);
  const confirmed = await confirmDates(await ctxOf(o.orderId, at), dates, new Map(), shownOf(shown), send);
  return {
    answer: confirmed.sent && confirmed.answer.ok ? "saved" : JSON.stringify(confirmed),
    shown: shown.total,
    total: orderTotal(o.orderId),
    coupon: couponOn(o.orderId),
  };
}
const saved = (total: number, coupon: string) => ({ answer: "saved", shown: total, total, coupon });

/**
 * The move refused at the preview (coupon_not_valid, no figure), and a
 * Confirm sent with the figures the preview showed before this change
 * (`before`: priced without the coupon) refused the same with nothing sent
 * or written.
 */
async function refusedAtPreview(
  o: Made,
  start: Date,
  end: Date,
  before: Shown & { pricedAs?: "draft" | "booked" },
  at?: Date,
) {
  const dates = datesOf(o, start, end);
  const was = written(o.orderId);
  expect(await previewAt(o, dates, at), "the preview").toEqual({ ok: false, reason: "coupon_not_valid" });
  const confirmed = await confirmDates(
    await ctxOf(o.orderId, at),
    dates,
    new Map(),
    { ...shownOf(before), pricedAs: before.pricedAs ?? "draft" },
    send,
  );
  expect(confirmed, "Confirm").toEqual({ sent: false, answer: { ok: false, reason: "coupon_not_valid" } });
  expect(written(o.orderId), "nothing written").toBe(was);
}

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

// ================================================================== drafts (Q1 a)

describe("a draft's own coupon that no longer applies on Change dates: coupon_not_valid at the preview, nothing sent", () => {
  // D1: the issue's example. ฿900 (3 days) less a ฿90 coupon valid to 31
  // May, moved a day later (after the booked period) on 1 June. Before:
  // previewed ฿900 (Was ฿810), and every Confirm refused by the database.
  for (const t of twins) {
    const s = slot();
    it(`D1: ฿810 with a ฿90 coupon that has expired, moved a day later: coupon_not_valid, nothing sent${t.label}`, async () => {
      const c = await coupon({ baht: 90, validTo: VALID_TO });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: c });
      expect(orderTotal(o.orderId)).toBe(thb(810));
      await refusedAtPreview(o, day(s + t.d + 1), day(s + t.d + 4), { total: thb(900), was: thb(810) }, EXPIRED);
      expect(couponOn(o.orderId)).toBe(kept(c, 90));
    });
  }

  // D2: the staff-price-change branch (issue 278). Bike A changed from ฿900
  // to ฿450, bike B ฿900 with a ฿170 coupon on B only: ฿1,180. Expired,
  // moved a day later (the change carried): before, ฿1,350 shown.
  for (const t of twins) {
    const s = slot();
    it(`D2: A typed ฿450, B with an expired ฿170 coupon (฿1,180), moved a day later: coupon_not_valid, nothing sent${t.label}`, async () => {
      const [a, b] = await Promise.all([ownBike(), ownBike()]);
      const c = await coupon({ baht: 170, validTo: VALID_TO, products: [b] });
      const o = await made({
        start: day(s + t.d),
        end: day(s + t.d + 3),
        status: "draft",
        coupon: c,
        products: [a, b],
        typed: { line: 0, baht: 450 },
      });
      expect(orderTotal(o.orderId)).toBe(thb(1180));
      await refusedAtPreview(o, day(s + t.d + 1), day(s + t.d + 4), { total: thb(1350), was: thb(1180) }, EXPIRED);
    });
  }

  // D3: used up in total. A draft holds no use; another booking takes the
  // coupon's one use.
  for (const t of twins) {
    const s = slot();
    it(`D3: ฿810 with a ฿90 coupon whose one use another booking has taken, moved a day later: coupon_not_valid, nothing sent${t.label}`, async () => {
      const c = await coupon({ baht: 90, maxUses: 1 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: c });
      expect(orderTotal(o.orderId)).toBe(thb(810));
      const other = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(liveUses(other.orderId)).toBe(String(thb(90)));
      await refusedAtPreview(o, day(s + t.d + 1), day(s + t.d + 4), { total: thb(900), was: thb(810) });
    });
  }

  // D4: used up by this customer, on another booking of theirs.
  for (const t of twins) {
    const s = slot();
    it(`D4: ฿810 with a ฿90 coupon of one use per customer, the customer's use taken by another booking, moved a day later: coupon_not_valid, nothing sent${t.label}`, async () => {
      const c = await coupon({ baht: 90, perCustomer: 1 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: c });
      await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c, who: o.who });
      await refusedAtPreview(o, day(s + t.d + 1), day(s + t.d + 4), { total: thb(900), was: thb(810) });
    });
  }

  // D5: the coupon's own switch, its archive, and the shop's "Accept coupons".
  const offs: [string, (c: Coupon) => Promise<void>][] = [
    ["switched off", (c) => couponNow(c, { active: false })],
    ["archived", (c) => couponNow(c, { archived: true })],
    ['the shop\'s "Accept coupons" off', () => settings({ coupons: false })],
  ];
  for (const [label, off] of offs)
    for (const t of twins) {
      const s = slot();
      it(`D5: ฿810 with a ฿90 coupon, then ${label}, moved a day later: coupon_not_valid, nothing sent${t.label}`, async () => {
        const c = await coupon({ baht: 90 });
        const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: c });
        await off(c);
        try {
          await refusedAtPreview(o, day(s + t.d + 1), day(s + t.d + 4), { total: thb(900), was: thb(810) });
        } finally {
          await settings({});
        }
      });
    }

  // D6: the coupon's last pickup day. Moved onto it, the coupon stays (a
  // pin that can't be red); moved past it, coupon_not_valid.
  for (const t of twins) {
    const s = slot();
    it(`D6: a ฿90 coupon for pickups up to a day later, moved onto that day: ฿810, the coupon stays (a pin that can't be red)${t.label}`, async () => {
      const c = await coupon({ baht: 90, pickupTo: dayString(day(s + t.d + 1)) });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: c });
      expect(await move(o, day(s + t.d + 1), day(s + t.d + 4))).toEqual(saved(thb(810), kept(c, 90)));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`D6: the same coupon, moved two days later, past its last pickup day: coupon_not_valid, nothing sent${t.label}`, async () => {
      const c = await coupon({ baht: 90, pickupTo: dayString(day(s + t.d + 1)) });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: c });
      await refusedAtPreview(o, day(s + t.d + 2), day(s + t.d + 5), { total: thb(900), was: thb(810) });
    });
  }

  // D7 and D8: made shorter inside the booked period, 3 days to 2 (฿600).
  for (const t of twins) {
    const s = slot();
    it(`D7: a ฿90 coupon for 3 days or more, made 2 days: coupon_not_valid, nothing sent${t.label}`, async () => {
      const c = await coupon({ baht: 90, minDays: 3 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: c });
      expect(orderTotal(o.orderId)).toBe(thb(810));
      await refusedAtPreview(o, day(s + t.d), day(s + t.d + 2), { total: thb(600), was: thb(810) });
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`D8: a ฿90 coupon on a spend of ฿800 or more, made 2 days (฿600): coupon_not_valid, nothing sent${t.label}`, async () => {
      const c = await coupon({ baht: 90, minSpend: 800 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: c });
      expect(orderTotal(o.orderId)).toBe(thb(810));
      await refusedAtPreview(o, day(s + t.d), day(s + t.d + 2), { total: thb(600), was: thb(810) });
    });
  }

  // D9, ฿0: a coupon that can be combined with the returning discount, the
  // customer now returning at 100%: the bike comes to ฿0 and the coupon
  // takes nothing. (A coupon that can't be combined is beaten instead and
  // comes off, issue 278 item 6: coupon-dates.test.ts, "฿0".)
  for (const t of twins) {
    const s = slot();
    it(`D9: ฿800 with a combinable ฿100 coupon, the customer now returning at 100%, moved a day later: the coupon takes nothing, coupon_not_valid, nothing sent${t.label}`, async () => {
      const c = await coupon({ baht: 100, combinable: true });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: c });
      expect(orderTotal(o.orderId)).toBe(thb(800));
      await returnedOnce(o.who);
      await settings({ returning: 100 });
      try {
        await refusedAtPreview(o, day(s + t.d + 1), day(s + t.d + 4), { total: 0, was: thb(800) });
      } finally {
        await settings({});
      }
    });
  }

  // D10: a monthly rate. ฿6,000 a month less an expired ฿600 coupon.
  for (const t of twins) {
    const s = slot(40);
    it(`D10: one month at ฿6,000 with an expired ฿600 coupon (฿5,400), moved a day later: coupon_not_valid, nothing sent${t.label}`, async () => {
      const bike = await ownBike({ amount: 6000, period: "month" });
      const c = await coupon({ baht: 600, validTo: VALID_TO });
      const start = day(s + t.d);
      const o = await made({ start, end: monthsOn(start, 1), status: "draft", coupon: c, products: [bike] });
      expect(orderTotal(o.orderId)).toBe(thb(5400));
      const next = day(s + t.d + 1);
      await refusedAtPreview(o, next, monthsOn(next, 1), { total: thb(6000), was: thb(5400) }, EXPIRED);
    });
  }

  // D11: shown at 23:59 Bangkok on the coupon's last day (฿810 with it),
  // confirmed at 00:01 the next. Before: total_changed, then a preview of
  // ฿900 that the database refused.
  for (const t of twins) {
    const s = slot();
    it(`D11: shown ฿810 at 23:59 on the coupon's last day, confirmed at 00:01: coupon_not_valid, nothing sent${t.label}`, async () => {
      const c = await coupon({ baht: 90, validTo: VALID_TO });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: c });
      const dates = datesOf(o, day(s + t.d + 1), day(s + t.d + 4));
      const shown = await shownAt(o, dates, LAST_MINUTE);
      expect([shown.was, shown.total, shown.couponAmount]).toEqual([thb(810), thb(810), String(thb(90))]);
      const was = written(o.orderId);
      const confirmed = await confirmDates(
        await ctxOf(o.orderId, new Date(LAST_MINUTE.getTime() + 2 * 60_000)),
        dates,
        new Map(),
        shownOf(shown),
        send,
      );
      expect(confirmed).toEqual({ sent: false, answer: { ok: false, reason: "coupon_not_valid" } });
      expect(written(o.orderId)).toBe(was);
    });
  }

  // D12: what staff do next. The coupon taken off (Change coupon), then
  // the move: ฿900 saves. A pin that can't be red.
  for (const t of twins) {
    const s = slot();
    it(`D12: the expired coupon taken off (Change coupon), then moved a day later: ฿900 saves (a pin that can't be red)${t.label}`, async () => {
      const c = await coupon({ baht: 90, validTo: VALID_TO });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: c });
      const off = await repriceBooking(await ctxOf(o.orderId, EXPIRED), { couponCode: "" });
      if (!off.ok) throw new Error(JSON.stringify(off));
      expect(off.repriced.total).toBe(thb(900));
      const swapped = await confirmCoupon(
        await ctxOf(o.orderId, EXPIRED),
        "",
        { pricedAs: off.repriced.pricedAs, total: off.repriced.total, was: off.repriced.was, applied: false },
        send,
      );
      expect(swapped).toMatchObject({ sent: true, answer: { ok: true } });
      expect(await move(o, day(s + t.d + 1), day(s + t.d + 4), EXPIRED)).toEqual(saved(thb(900), "none"));
    });
  }
});

// ================================================================== held and booked (Q2 b)

describe("a held or booked order keeps its own coupon as booked; its other rules are judged on the new dates", () => {
  // B1: the issue's example on a booked order: ฿810, the coupon kept.
  for (const t of twins) {
    const s = slot();
    it(`B1: booked ฿810 with a ฿90 coupon that has expired, moved a day later: ฿810, the coupon kept, its use live${t.label}`, async () => {
      const c = await coupon({ baht: 90, validTo: VALID_TO });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(await move(o, day(s + t.d + 1), day(s + t.d + 4), EXPIRED)).toEqual(saved(thb(810), kept(c, 90)));
      expect(liveUses(o.orderId)).toBe(String(thb(90)));
    });
  }

  // B2: paid ฿810: nothing due after the move.
  for (const t of twins) {
    const s = slot();
    it(`B2: booked and paid ฿810, the coupon expired, moved a day later: ฿810 with the coupon, nothing due${t.label}`, async () => {
      const c = await coupon({ baht: 90, validTo: VALID_TO });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await pay(o.orderId, thb(810));
      expect(await move(o, day(s + t.d + 1), day(s + t.d + 4), EXPIRED)).toEqual(saved(thb(810), kept(c, 90)));
      expect((await view(o.orderId)).money).toMatchObject({ balance: 0, credit: 0 });
    });
  }

  // B3: held, the same.
  for (const t of twins) {
    const s = slot();
    it(`B3: held ฿810 with a ฿90 coupon that has expired, moved a day later: ฿810, the coupon kept${t.label}`, async () => {
      const c = await coupon({ baht: 90, validTo: VALID_TO });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "held", coupon: c });
      expect(await move(o, day(s + t.d + 1), day(s + t.d + 4), EXPIRED)).toEqual(saved(thb(810), kept(c, 90)));
      expect(liveUses(o.orderId)).toBe(String(thb(90)));
    });
  }

  // B4: its uses lowered below the count by the owner after booking.
  for (const t of twins) {
    const s = slot();
    it(`B4: booked ฿810 with a ฿90 coupon of two uses, both taken, the uses then lowered to one, moved a day later: ฿810, the coupon kept${t.label}`, async () => {
      const c = await coupon({ baht: 90, maxUses: 2 });
      await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await couponNow(c, { max_uses: 1 });
      expect(await move(o, day(s + t.d + 1), day(s + t.d + 4))).toEqual(saved(thb(810), kept(c, 90)));
    });
  }

  // B5: a monthly rate.
  for (const t of twins) {
    const s = slot(40);
    it(`B5: booked one month at ฿6,000 with a ฿600 coupon that has expired (฿5,400), moved a day later: ฿5,400, the coupon kept${t.label}`, async () => {
      const bike = await ownBike({ amount: 6000, period: "month" });
      const c = await coupon({ baht: 600, validTo: VALID_TO });
      const start = day(s + t.d);
      const o = await made({ start, end: monthsOn(start, 1), status: "booked", coupon: c, products: [bike] });
      expect(orderTotal(o.orderId)).toBe(thb(5400));
      const next = day(s + t.d + 1);
      expect(await move(o, next, monthsOn(next, 1), EXPIRED)).toEqual(saved(thb(5400), kept(c, 600)));
    });
  }

  // B6, ฿0: a ฿900 coupon on ฿900.
  for (const t of twins) {
    const s = slot();
    it(`B6: booked ฿0 (3 days at ฿300 less a ฿900 coupon) that has expired, moved a day later: ฿0, the coupon kept at ฿900${t.label}`, async () => {
      const c = await coupon({ baht: 900, validTo: VALID_TO });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(orderTotal(o.orderId)).toBe(0);
      expect(await move(o, day(s + t.d + 1), day(s + t.d + 4), EXPIRED)).toEqual(saved(0, kept(c, 900)));
    });
  }

  // B7: the staff-price-change branch on a booked order.
  for (const t of twins) {
    const s = slot();
    it(`B7: booked, A typed ฿450, B with a ฿170 coupon that has expired (฿1,180), moved a day later: ฿1,180, the coupon kept${t.label}`, async () => {
      const [a, b] = await Promise.all([ownBike(), ownBike()]);
      const c = await coupon({ baht: 170, validTo: VALID_TO, products: [b] });
      const o = await made({
        start: day(s + t.d),
        end: day(s + t.d + 3),
        status: "booked",
        coupon: c,
        products: [a, b],
        typed: { line: 0, baht: 450 },
      });
      expect(orderTotal(o.orderId)).toBe(thb(1180));
      expect(await move(o, day(s + t.d + 1), day(s + t.d + 4), EXPIRED)).toEqual(saved(thb(1180), kept(c, 170)));
    });
  }

  // B8: switched off by the shop after booking: set aside, kept as booked
  // (issue 299, Mark, 17 Dec 2026, Q5 B + C).
  for (const t of twins) {
    const s = slot();
    it(`B8: booked ฿810, the coupon switched off, moved a day later: ฿810, the coupon kept, its use live (issue 299)${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await couponNow(c, { active: false });
      expect(await move(o, day(s + t.d + 1), day(s + t.d + 4))).toEqual(saved(thb(810), kept(c, 90)));
      expect(liveUses(o.orderId)).toBe(String(thb(90)));
    });
  }

  // B9: its minimum days on the new dates, judged again: the coupon comes
  // off, its use given back (issue 299).
  for (const t of twins) {
    const s = slot();
    it(`B9: booked ฿810 with a coupon for 3 days or more, made 2 days: ฿600, the coupon off, its use given back (issue 299)${t.label}`, async () => {
      const c = await coupon({ baht: 90, minDays: 3 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(await move(o, day(s + t.d), day(s + t.d + 2))).toEqual(saved(thb(600), "none"));
      expect(liveUses(o.orderId)).toBe("");
    });
  }

  // B10: a later reader.
  {
    const s = slot();
    it("B10: a later reader: booked ฿810 with an expired ฿90 coupon, moved twice: ฿810 both times, order_view's coupon ฿90 and one live use", async () => {
      const c = await coupon({ baht: 90, validTo: VALID_TO });
      const o = await made({ start: day(s + 1), end: day(s + 4), status: "booked", coupon: c });
      expect(await move(o, day(s + 2), day(s + 5), EXPIRED)).toEqual(saved(thb(810), kept(c, 90)));
      expect(await move(o, day(s + 3), day(s + 6), EXPIRED)).toEqual(saved(thb(810), kept(c, 90)));
      expect((await view(o.orderId)).order.coupon_amount).toBe(thb(90));
      expect(liveUses(o.orderId)).toBe(String(thb(90)));
    });
  }

  // Addition 1: the relaxation is for the order's OWN coupon only. A held
  // order's Change coupon to a new code that has expired is judged in
  // full. A pin that can't be red.
  for (const t of twins) {
    const s = slot();
    it(`a held order's Change coupon to a NEW code that has expired: coupon_not_valid, nothing sent (a pin that can't be red)${t.label}`, async () => {
      const own = await coupon({ baht: 90, validTo: VALID_TO });
      const other = await coupon({ baht: 100, validTo: VALID_TO });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "held", coupon: own });
      const before = await repriceBooking(await ctxOf(o.orderId, VALID), { couponCode: other.code });
      if (!before.ok) throw new Error(JSON.stringify(before));
      expect([before.repriced.total, Boolean(before.repriced.coupon)]).toEqual([thb(800), true]);
      const was = written(o.orderId);
      expect(await repriceBooking(await ctxOf(o.orderId, EXPIRED), { couponCode: other.code })).toEqual({
        ok: false,
        reason: "coupon_not_valid",
      });
      expect(
        await confirmCoupon(
          await ctxOf(o.orderId, EXPIRED),
          other.code,
          { pricedAs: before.repriced.pricedAs, total: before.repriced.total, was: before.repriced.was, applied: true },
          send,
        ),
      ).toEqual({ sent: false, answer: { ok: false, reason: "coupon_not_valid" } });
      expect(written(o.orderId)).toBe(was);
    });
  }
});

// ================================================================== Reserve and Hold (unchanged)

describe("Reserve and Hold of a draft whose coupon no longer applies: coupon_not_valid, nothing sent, as before (pins that can't be red)", () => {
  const spent: [string, (c: Coupon) => Rules, (o: Made, c: Coupon, s: number, d: number) => Promise<void>, Date | undefined, Date | undefined][] = [
    [
      "expired",
      () => ({ baht: 90, validTo: VALID_TO }),
      async () => {},
      VALID,
      EXPIRED,
    ],
    [
      "used up by another booking",
      () => ({ baht: 90, maxUses: 1 }),
      async (_o, c, s, d) => {
        await made({ start: day(s + d), end: day(s + d + 3), status: "booked", coupon: c });
      },
      undefined,
      undefined,
    ],
  ];
  for (const how of ["reserve", "hold"] as const)
    for (const [label, rules, spend, shownAtTime, confirmAt] of spent)
      for (const t of twins) {
        const s = slot();
        it(`${how}: ฿810 with a ฿90 coupon, shown, then ${label}: coupon_not_valid, nothing sent (a pin that can't be red)${t.label}`, async () => {
          const c = await coupon(rules({ id: "", code: "" }));
          const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: c });
          const shown = await repriceBooking(await ctxOf(o.orderId, shownAtTime), { reserve: true });
          if (!shown.ok) throw new Error(JSON.stringify(shown));
          expect(shown.repriced.total).toBe(thb(810));
          await spend(o, c, s, t.d);
          const was = written(o.orderId);
          expect(await repriceBooking(await ctxOf(o.orderId, confirmAt), { reserve: true })).toEqual({
            ok: false,
            reason: "coupon_not_valid",
          });
          expect(
            await confirmReserve(
              await ctxOf(o.orderId, confirmAt),
              how,
              {
                pricedAs: shown.repriced.pricedAs,
                total: shown.repriced.total,
                was: shown.repriced.was,
                couponOff: shown.repriced.couponOff ?? false,
              },
              send,
            ),
          ).toEqual({ sent: false, answer: { ok: false, reason: "coupon_not_valid" } });
          expect(written(o.orderId)).toBe(was);
        });
      }
});

// ================================================================== Cancel (Q3 a)

describe("Cancel: a booked order keeps its own coupon as booked; a draft as before", () => {
  for (const t of twins) {
    const s = slot();
    it(`C1: booked, two bikes ฿1,710 with a ฿90 coupon that has expired, one cancelled: ฿810 with the coupon, its use kept${t.label}`, async () => {
      const c = await coupon({ baht: 90, validTo: VALID_TO });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c, bikes: 2 });
      expect(orderTotal(o.orderId)).toBe(thb(1710));
      expect(await cancelAt(o, o.rentalIds[1], EXPIRED)).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([
        thb(810),
        kept(c, 90),
        String(thb(90)),
      ]);
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`C2: a draft, two bikes ฿1,710 with a ฿90 coupon that has expired, one cancelled: ฿900, the coupon dropped, as before (a pin that can't be red)${t.label}`, async () => {
      const c = await coupon({ baht: 90, validTo: VALID_TO });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: c, bikes: 2 });
      expect(orderTotal(o.orderId)).toBe(thb(1710));
      expect(await cancelAt(o, o.rentalIds[1], EXPIRED)).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([thb(900), "none", ""]);
    });
  }
});

// ================================================================== Fable's review of PR 297

describe("a draft whose coupon was archived and its code given to a new coupon (Fable's review of PR 297, point 2)", () => {
  // A draft holds no use, so the code finds the NEW coupon: before, the
  // preview priced with it (฿810), and the database refused the date change
  // (the order's own coupon is archived). Now the order's own coupon is
  // gone: coupon_not_valid at the preview, nothing sent (Q1 a).
  for (const t of twins) {
    const s = slot();
    it(`a draft ฿810 with coupon X (฿90); X archived and Y saved with the same code (฿90); moved a day later: coupon_not_valid, nothing written${t.label}`, async () => {
      const x = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: x });
      expect(orderTotal(o.orderId)).toBe(thb(810));
      await couponNow(x, { archived: true });
      await coupon({ baht: 90, code: x.code });
      await refusedAtPreview(o, day(s + t.d + 1), day(s + t.d + 4), { total: thb(810), was: thb(810) });
      expect(couponOn(o.orderId)).toBe(kept(x, 90));
    });
  }
  // Reserve of the same draft: before, it was priced with Y and sent as
  // "coupon": Y. Now coupon_not_valid, nothing sent.
  for (const t of twins) {
    const s = slot();
    it(`Reserve of the same draft: coupon_not_valid, nothing sent${t.label}`, async () => {
      const x = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "draft", coupon: x });
      const shown = await repriceBooking(await ctxOf(o.orderId), { reserve: true });
      if (!shown.ok) throw new Error(JSON.stringify(shown));
      expect(shown.repriced.total).toBe(thb(810));
      await couponNow(x, { archived: true });
      await coupon({ baht: 90, code: x.code });
      const was = written(o.orderId);
      expect(await repriceBooking(await ctxOf(o.orderId), { reserve: true }), "the preview").toEqual({
        ok: false,
        reason: "coupon_not_valid",
      });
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
        "Confirm",
      ).toEqual({ sent: false, answer: { ok: false, reason: "coupon_not_valid" } });
      expect(written(o.orderId), "nothing written").toBe(was);
    });
  }
});

describe("a booked order's own coupon as booked: more pins (Fable's review of PR 297, point 3)", () => {
  // a. Mark's percentage example: worked out on the new dates, not capped
  // at the booked amount.
  for (const t of twins) {
    const s = slot(14);
    it(`a: booked 3 days at ฿300 with a 10% coupon that has expired (฿810), made 10 days: ฿3,000 − ฿300 = ฿2,700, the coupon ฿300, its use live${t.label}`, async () => {
      const c = await coupon({ percent: 10, validTo: VALID_TO });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(orderTotal(o.orderId)).toBe(thb(810));
      expect(await move(o, day(s + t.d), day(s + t.d + 10), EXPIRED)).toEqual(saved(thb(2700), kept(c, 300)));
      expect(liveUses(o.orderId)).toBe(String(thb(300)));
    });
  }

  // b. valid_from moved by the owner past the new dates (and so past
  // today, the day a coupon's validity is judged on): kept as booked.
  for (const t of twins) {
    const s = slot();
    it(`b: booked ฿810, the coupon's first valid day then moved past the new dates, moved a day later: ฿810, the coupon kept${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await couponNow(c, { valid_from: dayString(day(s + t.d + 5)) });
      expect(await move(o, day(s + t.d + 1), day(s + t.d + 4))).toEqual(saved(thb(810), kept(c, 90)));
    });
  }

  // c. Uses per customer: two of the customer's bookings take it, then the
  // limit is lowered to one: kept as booked.
  for (const t of twins) {
    const s = slot();
    it(`c: booked ฿810 with a coupon of two uses per customer, the customer's other booking takes the second, the limit then one, moved a day later: ฿810, the coupon kept${t.label}`, async () => {
      const c = await coupon({ baht: 90, perCustomer: 2 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c, who: o.who });
      await couponNow(c, { max_uses_per_customer: 1 });
      expect(await move(o, day(s + t.d + 1), day(s + t.d + 4))).toEqual(saved(thb(810), kept(c, 90)));
    });
  }

  // d. Issue 299 (Mark, 17 Dec 2026, Q5 B + C): the shop's on/off changes
  // are set aside (kept as booked); the coupon's own rules on the new dates
  // are judged again, and a coupon they break comes off.
  for (const t of twins) {
    const s = slot();
    it(`d: booked ฿810, the coupon archived, moved a day later: ฿810, the coupon kept (issue 299)${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await couponNow(c, { archived: true });
      expect(await move(o, day(s + t.d + 1), day(s + t.d + 4))).toEqual(saved(thb(810), kept(c, 90)));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`d: booked ฿810, the shop's "Accept coupons" off, moved a day later: ฿810, the coupon kept (issue 299)${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await settings({ coupons: false });
      try {
        expect(await move(o, day(s + t.d + 1), day(s + t.d + 4))).toEqual(saved(thb(810), kept(c, 90)));
      } finally {
        await settings({});
      }
    });
  }
  // Change dates moves dates and never a product, so the one way it can
  // leave the coupon no product to cover is a season: a coupon that can't
  // be used on season discounts, and a −10% season on the bike's new last
  // day.
  for (const t of twins) {
    const s = slot();
    it(`d: booked ฿810 with a coupon not for season discounts; a −10% season on the bike's new last day; moved a day later: no product left to it, ฿870, the coupon off (issue 299)${t.label}`, async () => {
      const c = await coupon({ baht: 90, withSeason: false });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(orderTotal(o.orderId)).toBe(thb(810));
      await seasonOn(productOf(o), -1000, dayString(day(s + t.d + 3)));
      expect(await move(o, day(s + t.d + 1), day(s + t.d + 4))).toEqual(saved(thb(870), "none"));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`d: booked ฿810, a coupon for pickups up to a day later, moved two days later: ฿900, the coupon off (issue 299)${t.label}`, async () => {
      const c = await coupon({ baht: 90, pickupTo: dayString(day(s + t.d + 1)) });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(await move(o, day(s + t.d + 2), day(s + t.d + 5))).toEqual(saved(thb(900), "none"));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`d: booked ฿810, a coupon on a spend of ฿800 or more, made 2 days (฿600): the coupon off (issue 299)${t.label}`, async () => {
      const c = await coupon({ baht: 90, minSpend: 800 });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(await move(o, day(s + t.d), day(s + t.d + 2))).toEqual(saved(thb(600), "none"));
    });
  }

  // e. Cancel on a held order (Q3 a): kept as booked.
  for (const t of twins) {
    const s = slot();
    it(`e: held, two bikes ฿1,710 with a ฿90 coupon that has expired, one cancelled: ฿810 with the coupon, its use kept${t.label}`, async () => {
      const c = await coupon({ baht: 90, validTo: VALID_TO });
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "held", coupon: c, bikes: 2 });
      expect(orderTotal(o.orderId)).toBe(thb(1710));
      expect(await cancelAt(o, o.rentalIds[1], EXPIRED)).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([
        thb(810),
        kept(c, 90),
        String(thb(90)),
      ]);
    });
  }
});
