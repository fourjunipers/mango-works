/**
 * Issue 278, items 2 to 5 (Mark, 18 Dec 2026). Item 6 is closed under the
 * #243 rule: its pins are in coupon-dates.test.ts ("฿0: 3 days with
 * returning at 100%").
 *
 * - Item 2 (Q4): closed under PR 286's ruling. With no staff price change
 *   surviving, the coupon and the returning-customer discount are decided
 *   on the whole quote, so a coupon that wins outright there stays even
 *   where the charges as stored would come out a satang the other way. The
 *   figures were found by a pure pricing script (planBookedCharges()).
 * - Item 3 (Q3): a booked order's cancel keeps both discounts as booked
 *   when the coupon has since become one that can't be combined with the
 *   returning-customer discount, as a date change does (issue 243,
 *   decision 2): two bikes booked at ฿1,530 (10%), one cancelled: ฿720, the
 *   coupon ฿90 with its use live.
 * - Item 4 (Q5): a pin. Booked with both and paid ฿720, the coupon made
 *   non-combinable, unreserved (a draft is decided again), moved a day at
 *   10%: a tie keeps the order's own coupon, ฿810, ฿90 due. Reserve and
 *   Hold give the same.
 * - Item 5: a pin. A paid draft (฿810 with a ฿90 coupon) lengthened to 4
 *   days for a customer now returning at 10%: ฿1,080, the coupon off, ฿270
 *   due; then Reserve keeps ฿1,080.
 *
 * Each block has its own vehicles and days, and every money example a twin
 * one day earlier. Amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { changeContext, repriceBooking, type ChangeContext, type Repriced } from "@/lib/order-changes";
import { confirmCoupon, confirmDates, confirmReserve, type ConfirmSend } from "@/lib/order-edit-confirm";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sql, sqlValue, type TestTenant } from "./helpers";
import { customer, minutes, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 180_000 });

let shop: TestTenant;
const thb = (baht: number) => baht * 100;

beforeAll(async () => {
  shop = await createTenant("coupon-278", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  await returningAt(10);
}, 120_000);
afterAll(async () => deleteTenant(shop));

/** The shop's returning-customer discount at `percent`, coupons accepted, no deposit. */
async function returningAt(percent: number) {
  const { error } = await shop.members.owner.db.rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: {
      deposit_mode: "none",
      returning_enabled: true,
      returning_percent_bp: percent * 100,
      returning_rentals_needed: 1,
      coupons_enabled: true,
    } as never,
  });
  if (error) throw new Error(error.message);
}

// ------------------------------------------------------------------ days

/** 10:00 Bangkok on Monday 2 August 2032. */
const W0 = Date.parse("2032-08-02T03:00:00Z");
const DAY = 86_400_000;
const day = (d: number) => new Date(W0 + d * DAY);
const monthsOn = (t: Date, months: number) => {
  const x = new Date(t.getTime());
  x.setUTCMonth(x.getUTCMonth() + months);
  return x;
};
let nextSlot = 0;
const slot = (days = 8) => {
  const s = nextSlot;
  nextSlot += days;
  return s;
};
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

async function ownBike(units = 2) {
  const own = await vehicle(shop, units);
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: own.id,
    p_settings: { pricing_method: "per_period", price_amount: thb(300), price_period: "day" } as never,
  });
  if (error) throw new Error(error.message);
  return own.id;
}
/** A bike at `minor` a month (minor units, exactly). */
async function monthlyBike(minor: number) {
  const own = await vehicle(shop, 1);
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: own.id,
    p_settings: { pricing_method: "per_period", price_amount: minor, price_period: "month" } as never,
  });
  if (error) throw new Error(error.message);
  return own.id;
}

type Coupon = { id: string; code: string };

/** A fixed coupon of `minor` for staff bookings; `products` limits it. */
async function coupon(minor: number, o: { combinable?: boolean; products?: string[] } = {}): Promise<Coupon> {
  const code = `C278${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
  const { data, error } = await owner().rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: {
      code,
      kind: "fixed",
      amount: String(minor),
      channels: ["staff"],
      with_returning_discount: o.combinable ?? false,
      ...(o.products ? { all_products: false, product_ids: o.products } : {}),
    },
  } as never);
  if (error) throw new Error(error.message);
  return { code, id: (data as unknown as { id: string }).id };
}
async function notCombinable(c: Coupon) {
  const { error } = await owner().rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: { id: c.id, with_returning_discount: false },
  } as never);
  if (error) throw new Error(error.message);
}

async function returnedOnce(who: string) {
  const own = await ownBike(1);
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

type Made = { orderId: string; rentalIds: string[]; who: string };

async function made(o: {
  start: Date;
  end: Date;
  status: "draft" | "held" | "booked";
  products: string[];
  coupon?: Coupon;
  who?: string;
}): Promise<Made> {
  const who = o.who ?? (await customer(shop));
  const saved = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: who,
    ...(o.coupon ? { couponCode: o.coupon.code } : {}),
    ...(o.status === "draft" ? { draft: true } : {}),
    ...(o.status === "held" ? { hold: true } : {}),
    lines: o.products.map((p) => ({ productId: p, quantity: 1, start: o.start, end: o.end })),
    idempotencyKey: randomUUID(),
  });
  if (!saved.ok) throw new Error(`book: ${JSON.stringify(saved)}`);
  const rentalIds = sqlValue(
    `select string_agg(id::text, ',' order by position) from platform.rentals where order_id = '${saved.booking_id}';`,
  ).split(",");
  return { orderId: saved.booking_id, rentalIds, who };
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
    sqlValue(`select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status = 'open';`),
  );
const couponOn = (orderId: string) =>
  sqlValue(`select coalesce(coupon_id::text || ' ' || coupon_amount, 'none') from platform.orders where id = '${orderId}';`);
const kept = (c: Coupon, minor: number) => `${c.id} ${minor}`;
const liveUses = (orderId: string) =>
  sqlValue(
    `select coalesce(string_agg(amount::text, ','), '') from platform.coupon_redemptions where booking_id = '${orderId}' and released_at is null;`,
  );
async function money(orderId: string) {
  const answer = await staff().rpc("order_view", { p_tenant_id: shop.id, p_order_id: orderId });
  if (answer.error) throw new Error(answer.error.message);
  const m = (answer.data as unknown as { money: { balance: number; credit: number } }).money;
  return { balance: m.balance, credit: m.credit };
}
const due = (baht: number) => ({ balance: thb(baht), credit: 0 });
const credit = (baht: number) => ({ balance: -thb(baht), credit: thb(baht) });

// ------------------------------------------------------------------ edits

type Dates = Map<string, { start: Date; end: Date }>;
const datesOf = (o: Made, start: Date, end: Date): Dates => new Map(o.rentalIds.map((id) => [id, { start, end }]));
const shownOf = (r: Repriced) => ({
  pricedAs: r.pricedAs,
  total: r.total,
  was: r.was,
  couponOff: r.couponOff ?? false,
  couponDropped: r.couponDropped ?? false,
});

/** Change dates as the dialog drives it. */
async function move(o: Made, start: Date, end: Date) {
  const dates = datesOf(o, start, end);
  const b = await repriceBooking(await ctxOf(o.orderId), { dates, priceChoice: new Map() });
  if (!b.ok) return { answer: `preview ${b.reason}`, total: orderTotal(o.orderId), coupon: couponOn(o.orderId) };
  const confirmed = await confirmDates(await ctxOf(o.orderId), dates, new Map(), shownOf(b.repriced), send);
  return {
    answer: confirmed.sent && confirmed.answer.ok ? "saved" : JSON.stringify(confirmed),
    total: orderTotal(o.orderId),
    coupon: couponOn(o.orderId),
  };
}
/** Reserve or Hold of a draft as the dialog drives it. */
async function reserve(o: Made, how: "reserve" | "hold") {
  const b = await repriceBooking(await ctxOf(o.orderId), { reserve: true });
  if (!b.ok) return { answer: `preview ${b.reason}`, total: orderTotal(o.orderId), coupon: couponOn(o.orderId) };
  const r = b.repriced;
  const confirmed = await confirmReserve(
    await ctxOf(o.orderId),
    how,
    { pricedAs: r.pricedAs, total: r.total, was: r.was, couponOff: r.couponOff ?? false },
    send,
  );
  return {
    answer: confirmed.sent && confirmed.answer.ok ? "saved" : JSON.stringify(confirmed),
    total: orderTotal(o.orderId),
    coupon: couponOn(o.orderId),
  };
}
/** cancel_rental() as the action sends it. */
async function cancelAt(o: Made, rentalId: string) {
  const b = await repriceBooking(await ctxOf(o.orderId), { cancel: [rentalId] });
  if (!b.ok) return JSON.stringify(b);
  const { replace, charges, couponAmount, pricedAs } = b.repriced;
  const answer = await call("cancel_rental", {
    p_order_id: o.orderId,
    p_rental_id: rentalId,
    p_request: { replace, charges, ...(couponAmount !== undefined ? { coupon_amount: couponAmount } : {}), priced_as: pricedAs },
  });
  return answer.ok ? "saved" : JSON.stringify(answer);
}

// ================================================================== item 2 (Q4)

describe("item 2 (Q4): with no staff price change, a coupon that wins outright on the whole quote stays (PR 286's ruling)", () => {
  let profile = "";
  async function withVatAdded(run: () => Promise<void>) {
    if (!profile) {
      const created = await owner().rpc("save_tax_profile", {
        p_tenant_id: shop.id,
        p_profile: { name: "VAT 7% (issue 278 item 2)", rate_bp: 700 },
      } as never);
      if (created.error) throw new Error(created.error.message);
      profile = created.data as unknown as string;
    }
    const set = async (on: boolean) => {
      const { error } = await owner().rpc("save_pricing_settings", {
        p_tenant_id: shop.id,
        p_settings: (on
          ? { tax_inclusive: false, default_tax_profile_id: profile }
          : { tax_inclusive: true, default_tax_profile_id: null }) as never,
      });
      if (error) throw new Error(error.message);
    };
    await set(true);
    try {
      await run();
    } finally {
      await set(false);
    }
  }
  for (const t of twins) {
    const s = slot(70);
    it(`a swap on an unpaid draft, 2 months at ฿3,000.37 with VAT added, returning 10%, a new ฿600.08 code: whole quote ฿5,778.71 (the coupon) against ฿5,778.72, stored ฿5,778.71 against ฿5,778.70 (returning): applied, ฿5,778.71 (a pin that can't be red)${t.label}`, async () => {
      await withVatAdded(async () => {
        const bike = await monthlyBike(300037);
        const start = day(s + t.d);
        const o = await made({ start, end: monthsOn(start, 2), status: "draft", products: [bike] });
        await returnedOnce(o.who);
        const c = await coupon(60008, { products: [bike] });
        const b = await repriceBooking(await ctxOf(o.orderId), { couponCode: c.code });
        if (!b.ok) throw new Error(JSON.stringify(b));
        expect([b.repriced.total, Boolean(b.repriced.coupon)]).toEqual([577871, true]);
        const confirmed = await confirmCoupon(
          await ctxOf(o.orderId),
          c.code,
          { pricedAs: b.repriced.pricedAs, total: b.repriced.total, was: b.repriced.was, applied: true },
          send,
        );
        expect(confirmed).toMatchObject({ sent: true, answer: { ok: true } });
        expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([577871, kept(c, 60008)]);
      });
    });
  }
});

// ================================================================== item 3 (Q3)

describe("item 3 (Q3): a booked cancel keeps both discounts as booked after the coupon stops combining", () => {
  /** Two bikes booked 3 days for a returning customer with a combinable ฿90 coupon; then made non-combinable. */
  async function bookedWithBoth(s: number, percent: number, total: number) {
    await returningAt(percent);
    const c = await coupon(thb(90), { combinable: true });
    const who = await customer(shop);
    await returnedOnce(who);
    const bike = await ownBike(2);
    const o = await made({ start: day(s), end: day(s + 3), status: "booked", products: [bike, bike], coupon: c, who });
    expect(orderTotal(o.orderId)).toBe(total);
    await notCombinable(c);
    return { o, c };
  }
  const grid: [number, number, number][] = [
    [5, 1620, 765],
    [10, 1530, 720],
    [15, 1440, 675],
  ];
  for (const [percent, booked, after] of grid)
    for (const t of twins) {
      const s = slot();
      it(`returning ${percent}%: booked ฿${booked.toLocaleString("en")}, one cancelled: ฿${after} with the coupon ฿90 and its use live${t.label}`, async () => {
        try {
          const { o, c } = await bookedWithBoth(s + t.d, percent, thb(booked));
          expect(await cancelAt(o, o.rentalIds[1])).toBe("saved");
          expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([
            thb(after),
            kept(c, thb(90)),
            String(thb(90)),
          ]);
        } finally {
          await returningAt(10);
        }
      });
    }
  for (const t of twins) {
    const s = slot();
    it(`returning 10%, paid ฿1,530, one cancelled: ฿720, ฿810 credit, the coupon kept${t.label}`, async () => {
      const { o, c } = await bookedWithBoth(s + t.d, 10, thb(1530));
      await pay(o.orderId, thb(1530));
      expect(await cancelAt(o, o.rentalIds[1])).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(720), kept(c, thb(90))]);
      expect(await money(o.orderId)).toEqual(credit(810));
    });
  }
});

// ================================================================== item 4 (Q5)

describe("item 4 (Q5): booked with both and paid ฿720, the coupon made non-combinable, unreserved: a tie keeps the coupon (pins)", () => {
  async function unreservedDraft(s: number) {
    const c = await coupon(thb(90), { combinable: true });
    const who = await customer(shop);
    await returnedOnce(who);
    const bike = await ownBike(1);
    const o = await made({ start: day(s), end: day(s + 3), status: "booked", products: [bike], coupon: c, who });
    expect(orderTotal(o.orderId)).toBe(thb(720));
    await pay(o.orderId, thb(720));
    await notCombinable(c);
    expect(await call("unreserve_order", { p_order_id: o.orderId })).toMatchObject({ ok: true });
    return { o, c };
  }
  for (const t of twins) {
    const s = slot();
    it(`moved a day at 10%: ฿810 with the coupon, ฿90 due (a pin that can't be red)${t.label}`, async () => {
      const { o, c } = await unreservedDraft(s + t.d);
      expect(await move(o, day(s + t.d + 1), day(s + t.d + 4))).toEqual({ answer: "saved", total: thb(810), coupon: kept(c, thb(90)) });
      expect(await money(o.orderId)).toEqual(due(90));
    });
  }
  for (const how of ["reserve", "hold"] as const)
    for (const t of twins) {
      const s = slot();
      it(`${how} at 10%: ฿810 with the coupon, ฿90 due (a pin that can't be red)${t.label}`, async () => {
        const { o, c } = await unreservedDraft(s + t.d);
        expect(await reserve(o, how)).toEqual({ answer: "saved", total: thb(810), coupon: kept(c, thb(90)) });
        expect(await money(o.orderId)).toEqual(due(90));
      });
    }
});

// ================================================================== item 5

describe("item 5: a paid draft lengthened to 4 days (a pin)", () => {
  for (const t of twins) {
    const s = slot();
    it(`paid ฿810 (a ฿90 coupon), unreserved, the customer now returning at 10%, made 4 days: ฿1,080, the coupon off, ฿270 due; then Reserve: ฿1,080 still (a pin that can't be red)${t.label}`, async () => {
      const c = await coupon(thb(90));
      const bike = await ownBike(1);
      const o = await made({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", products: [bike], coupon: c });
      expect(orderTotal(o.orderId)).toBe(thb(810));
      await pay(o.orderId, thb(810));
      await returnedOnce(o.who);
      expect(await call("unreserve_order", { p_order_id: o.orderId })).toMatchObject({ ok: true });
      expect(await move(o, day(s + t.d), day(s + t.d + 4))).toEqual({ answer: "saved", total: thb(1080), coupon: "none" });
      expect(await money(o.orderId)).toEqual(due(270));
      expect(await reserve(o, "reserve")).toEqual({ answer: "saved", total: thb(1080), coupon: "none" });
      expect(await money(o.orderId)).toEqual(due(270));
    });
  }
});
