/**
 * Issue 243 (Mark, 16 Dec 2026): on a change of dates the customer gets the
 * better of the two prices. The coupon already on a draft and the
 * returning-customer discount (which can't be combined with it) are
 * compared: strictly bigger, the returning discount applies and the coupon
 * comes off ("coupon_off": true); on a tie, or when the coupon is bigger,
 * the coupon stays. A held or booked order is as it was (Mark, 5 Dec 2026),
 * and one booked with both discounts keeps both.
 *
 * The preview and Confirm are driven as the action drives them
 * (repriceBooking(), confirmDates()). Every money example has a twin one
 * day earlier. ฿300 a day; amounts are THB minor units.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { changeContext, repriceBooking, type ChangeContext, type PriceChoice, type Repriced } from "@/lib/order-changes";
import { confirmCoupon, confirmDates, type ConfirmSend } from "@/lib/order-edit-confirm";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sql, sqlValue, type TestTenant } from "./helpers";
import { customer, minutes, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

let shop: TestTenant;
const thb = (baht: number) => baht * 100;

beforeAll(async () => {
  shop = await createTenant("coupon-dates", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  await returningAt(10);
}, 120_000);
afterAll(async () => deleteTenant(shop));

/** The shop's returning-customer discount at `percent`. */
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

// ------------------------------------------------------------------ calls

const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;
type Answer = { ok: boolean; reason?: string } & Record<string, unknown>;

async function call(fn: string, args: Record<string, unknown>): Promise<Answer> {
  const { data, error } = await staff().rpc(fn as never, { p_tenant_id: shop.id, ...args } as never);
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as unknown as Answer;
}
/** The error a call raises ("" when it answers). */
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

async function ownBike(units = 1, price: { amount: number; period: "day" | "month" } = { amount: 300, period: "day" }) {
  const own = await vehicle(shop, units);
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: own.id,
    p_settings: { pricing_method: "per_period", price_amount: thb(price.amount), price_period: price.period } as never,
  });
  if (error) throw new Error(error.message);
  return own.id;
}

type Coupon = { id: string; code: string };

/** A fixed coupon of ฿`baht` for staff bookings. */
async function saveCoupon(baht: number, combinable = false, existing?: Coupon): Promise<Coupon> {
  const code = existing?.code ?? `C243${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
  const { data, error } = await owner().rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: {
      ...(existing ? { id: existing.id } : {}),
      code,
      kind: "fixed",
      amount: String(thb(baht)),
      channels: ["staff"],
      with_returning_discount: combinable,
    },
  } as never);
  if (error) throw new Error(error.message);
  return existing ?? { code, id: (data as unknown as { id: string }).id };
}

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
type Made = { orderId: string; rentalIds: string[]; start: Date; end: Date; who: string; coupon: Coupon };

/** An order with a coupon, saved for a customer with no completed rental unless `returning`. */
async function made(o: {
  start: Date;
  end: Date;
  status: Status;
  coupon: Coupon;
  bikes?: number;
  product?: string;
  who?: string;
}): Promise<Made> {
  const bikes = o.bikes ?? 1;
  const [product, who] = await Promise.all([o.product ?? ownBike(bikes), o.who ?? customer(shop)]);
  const saved = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: who,
    couponCode: o.coupon.code,
    ...(o.status === "draft" ? { draft: true } : {}),
    ...(o.status === "held" ? { hold: true } : {}),
    lines: Array.from({ length: bikes }, () => ({ productId: product, quantity: 1, start: o.start, end: o.end })),
    idempotencyKey: randomUUID(),
  });
  if (!saved.ok) throw new Error(`book: ${JSON.stringify(saved)}`);
  const rentalIds = sqlValue(
    `select string_agg(id::text, ',' order by position) from platform.rentals where order_id = '${saved.booking_id}';`,
  ).split(",");
  return { orderId: saved.booking_id, rentalIds, start: o.start, end: o.end, who, coupon: o.coupon };
}

async function pay(orderId: string, amount: number) {
  expect(
    await call("record_payment", {
      p_payment: { order_id: orderId, amount, method: "cash", kind: "payment", idempotency_key: randomUUID() },
    }),
    "payment",
  ).toMatchObject({ ok: true });
}

/**
 * An order made for a new customer who has then returned a rental: a paid
 * draft is one booked, paid, and unreserved.
 */
async function thenReturning(o: {
  status: Status;
  paid: boolean;
  start: Date;
  end: Date;
  coupon: Coupon;
  total: number;
}): Promise<Made> {
  const paidDraft = o.status === "draft" && o.paid;
  const order = await made({ ...o, status: paidDraft ? "booked" : o.status });
  expect(orderTotal(order.orderId)).toBe(o.total);
  if (o.paid) await pay(order.orderId, o.total);
  await returnedOnce(order.who);
  if (paidDraft) expect(await call("unreserve_order", { p_order_id: order.orderId })).toMatchObject({ ok: true });
  return order;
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
const written = (orderId: string) =>
  sqlValue(`select json_build_object(
    'charges', (select coalesce(json_agg(json_build_object('id', c.id, 'status', c.status, 'total', c.total) order by c.id), '[]')
      from platform.order_charges c where c.order_id = '${orderId}'),
    'rentals', (select coalesce(json_agg(json_build_object('id', n.id, 'status', n.status, 'starts_at', n.starts_at, 'ends_at', n.ends_at) order by n.id), '[]')
      from platform.rentals n where n.order_id = '${orderId}'),
    'uses', (select coalesce(json_agg(json_build_object('id', x.id, 'released', x.released_at) order by x.id), '[]')
      from platform.coupon_redemptions x where x.booking_id = '${orderId}'),
    'order', (select json_build_object('status', o.status, 'coupon_id', o.coupon_id, 'coupon_amount', o.coupon_amount)
      from platform.orders o where o.id = '${orderId}'),
    'audit', (select count(*) from platform.audit_events a where a.entity = 'bookings' and a.entity_id = '${orderId}')
  )::text;`);

// ------------------------------------------------------------------ Change dates

type Dates = Map<string, { start: Date; end: Date }>;
/** Every rental of the order moved to `start`–`end`. */
const datesOf = (o: Made, start: Date, end: Date): Dates => new Map(o.rentalIds.map((id) => [id, { start, end }]));

async function preview(o: Made, dates: Dates): Promise<Repriced> {
  const b = await repriceBooking(await ctxOf(o.orderId), { dates, priceChoice: new Map() });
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
const confirm = async (o: Made, dates: Dates, shown: Repriced) =>
  confirmDates(await ctxOf(o.orderId), dates, new Map(), shownOf(shown), send);

/** Preview and Confirm; what was shown, answered and stored. */
async function move(o: Made, start: Date, end: Date) {
  const dates = datesOf(o, start, end);
  const shown = await preview(o, dates);
  const confirmed = await confirm(o, dates, shown);
  return {
    answer: confirmed.sent && confirmed.answer.ok ? "saved" : JSON.stringify(confirmed),
    shown: shown.total,
    couponOff: shown.couponOff ?? false,
    total: orderTotal(o.orderId),
    coupon: couponOn(o.orderId),
  };
}
const saved = (total: number, coupon: string, couponOff: boolean) => ({
  answer: "saved",
  shown: total,
  couponOff,
  total,
  coupon,
});

// ------------------------------------------------------------------ the grid

// ฿900 (3 days) with a ฿90 coupon: ฿810. Returning at 5% is ฿45 (the coupon
// is bigger), 10% is ฿90 (a tie), 15% is ฿135 (returning bigger).
describe("the grid: 3 days with a ฿90 coupon, moved a day later by a customer now returning", () => {
  for (const status of ["draft", "held", "booked"] as const)
    for (const paid of [false, true])
      for (const percent of [5, 10, 15])
        for (const t of twins) {
          // Only a draft compares; held and booked stay (decision 1).
          const off = status === "draft" && percent === 15;
          const total = thb(off ? 765 : 810);
          it(`${status}, ${paid ? "paid" : "unpaid"}, returning ${percent}%: ${off ? "฿765, the coupon off" : "฿810, the coupon stays"}${t.label}`, async () => {
            await returningAt(percent);
            const coupon = await saveCoupon(90);
            const o = await thenReturning({ status, paid, start: day(t.d), end: day(t.d + 3), coupon, total: thb(810) });
            expect(await move(o, day(t.d + 1), day(t.d + 4))).toEqual(
              saved(total, off ? "none" : kept(coupon, 90), off),
            );
            // A paid ฿810 against ฿765 leaves ฿45 credit (a balance of
            // -฿45); unpaid, the total is due.
            const money = (await view(o.orderId)).money;
            expect([money.balance, money.credit]).toEqual(paid ? [total - thb(810), thb(810) - total] : [total, 0]);
          });
        }
});

describe("a monthly rate: ฿6,000 a month with a ฿600 coupon, returning 10%", () => {
  for (const t of twins)
    it(`one month is a tie (฿5,400, the coupon stays); made two months, returning is ฿1,200: ฿10,800, the coupon off${t.label}`, async () => {
      await returningAt(10);
      const coupon = await saveCoupon(600);
      const product = await ownBike(1, { amount: 6000, period: "month" });
      const who = await customer(shop);
      const o = await made({ start: day(t.d), end: monthsOn(day(t.d), 1), status: "draft", coupon, product, who });
      expect(orderTotal(o.orderId)).toBe(thb(5400));
      await returnedOnce(who);
      const next = day(t.d + 1);
      expect(await move(o, next, monthsOn(next, 1))).toEqual(saved(thb(5400), kept(coupon, 600), false));
      expect(await move(o, next, monthsOn(next, 2))).toEqual(saved(thb(10800), "none", true));
    });
});

describe("฿0: 3 days with returning at 100%", () => {
  for (const t of twins) {
    it(`a ฿900 coupon ties: ฿0, the coupon stays${t.label}`, async () => {
      await returningAt(100);
      const coupon = await saveCoupon(900);
      const o = await thenReturning({ status: "draft", paid: false, start: day(t.d), end: day(t.d + 3), coupon, total: 0 });
      expect(await move(o, day(t.d + 1), day(t.d + 4))).toEqual(saved(0, kept(coupon, 900), false));
    });
    it(`a ฿90 coupon is beaten: ฿0, the coupon off${t.label}`, async () => {
      await returningAt(100);
      const coupon = await saveCoupon(90);
      const o = await thenReturning({ status: "draft", paid: false, start: day(t.d), end: day(t.d + 3), coupon, total: thb(810) });
      expect(await move(o, day(t.d + 1), day(t.d + 4))).toEqual(saved(0, "none", true));
    });
  }
});

describe("a coupon that came off stays off (accepted, Mark 16 Dec 2026)", () => {
  for (const t of twins)
    it(`4 days: ฿1,080 without the coupon; made 2 days: ฿540 (returning), not ฿510${t.label}`, async () => {
      await returningAt(10);
      const coupon = await saveCoupon(90);
      const o = await thenReturning({ status: "draft", paid: false, start: day(t.d), end: day(t.d + 4), coupon, total: thb(1110) });
      expect(await move(o, day(t.d + 1), day(t.d + 5))).toEqual(saved(thb(1080), "none", true));
      expect(await move(o, day(t.d + 1), day(t.d + 3))).toEqual(saved(thb(540), "none", false));
    });
});

describe("issue 121: a ฿600 draft with a ฿50 coupon (฿550), the customer now returning at 10% (฿60)", () => {
  for (const t of twins)
    it(`moved a day later: ฿540, the coupon off${t.label}`, async () => {
      await returningAt(10);
      const coupon = await saveCoupon(50);
      const o = await thenReturning({ status: "draft", paid: false, start: day(t.d), end: day(t.d + 2), coupon, total: thb(550) });
      expect(await move(o, day(t.d + 1), day(t.d + 3))).toEqual(saved(thb(540), "none", true));
    });
});

describe("cancelling a rental on an unpaid draft follows the same rule", () => {
  /** cancel_rental as the order page sends it. */
  async function cancel(o: Made, rentalId: string) {
    const b = await repriceBooking(await ctxOf(o.orderId), { cancel: [rentalId] });
    if (!b.ok) throw new Error(JSON.stringify(b));
    const r = b.repriced;
    return call("cancel_rental", {
      p_order_id: o.orderId,
      p_rental_id: rentalId,
      p_request: {
        replace: r.replace,
        charges: r.charges,
        ...(r.couponAmount !== undefined ? { coupon_amount: r.couponAmount } : {}),
        priced_as: r.pricedAs,
      },
    });
  }
  for (const t of twins)
    for (const percent of [10, 15]) {
      const off = percent === 15;
      it(`two bikes (฿1,710 with a ฿90 coupon), one cancelled, returning ${percent}%: ${off ? "฿765, the coupon off" : "a tie, ฿810 with the coupon"}${t.label}`, async () => {
        await returningAt(percent);
        const coupon = await saveCoupon(90);
        const product = await ownBike(2);
        const who = await customer(shop);
        const o = await made({ start: day(t.d), end: day(t.d + 3), status: "draft", coupon, bikes: 2, product, who });
        expect(orderTotal(o.orderId)).toBe(thb(1710));
        await returnedOnce(who);
        expect(await cancel(o, o.rentalIds[1])).toMatchObject({ ok: true });
        expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual(
          off ? [thb(765), "none"] : [thb(810), kept(coupon, 90)],
        );
      });
    }
});

// Decision 2: booked with both, the coupon since set to "can't be combined":
// the booking's decision stands.
describe("an order booked with both discounts keeps both after the coupon stops combining", () => {
  async function bookedWithBoth(t: { d: number }, percent: number, total: number) {
    await returningAt(percent);
    const coupon = await saveCoupon(90, true);
    const who = await customer(shop);
    await returnedOnce(who);
    const o = await made({ start: day(t.d), end: day(t.d + 3), status: "booked", coupon, who });
    expect(orderTotal(o.orderId)).toBe(total);
    await saveCoupon(90, false, coupon);
    return { o, coupon };
  }
  for (const t of twins)
    for (const [percent, total] of [
      [5, thb(765)],
      [10, thb(720)],
      [15, thb(675)],
    ])
      it(`returning ${percent}%: ฿${total / 100} as booked, moved a day later${t.label}`, async () => {
        const { o, coupon } = await bookedWithBoth(t, percent, total);
        expect(await move(o, day(t.d + 1), day(t.d + 4))).toEqual(saved(total, kept(coupon, 90), false));
        expect(liveUses(o.orderId)).toBe(String(thb(90)));
      });
  for (const t of twins)
    it(`paid ฿720, moved a day later: ฿720, nothing due and no credit${t.label}`, async () => {
      const { o, coupon } = await bookedWithBoth(t, 10, thb(720));
      await pay(o.orderId, thb(720));
      expect(await move(o, day(t.d + 1), day(t.d + 4))).toEqual(saved(thb(720), kept(coupon, 90), false));
      const money = (await view(o.orderId)).money;
      expect([money.balance, money.credit]).toEqual([0, 0]);
    });
});

describe("Confirm compares whether the coupon comes off", () => {
  for (const t of twins) {
    it(`shown ฿765 with the coupon coming off; the coupon made ฿135 (a tie, so it would stay): total_changed, nothing written${t.label}`, async () => {
      await returningAt(15);
      const coupon = await saveCoupon(90);
      const o = await thenReturning({ status: "draft", paid: false, start: day(t.d), end: day(t.d + 3), coupon, total: thb(810) });
      const dates = datesOf(o, day(t.d + 1), day(t.d + 4));
      const shown = await preview(o, dates);
      expect([shown.total, shown.couponOff ?? false]).toEqual([thb(765), true]);
      await saveCoupon(135, false, coupon);
      const before = written(o.orderId);
      expect(await confirm(o, dates, shown)).toEqual({ sent: false, answer: { ok: false, reason: "total_changed" } });
      expect(written(o.orderId)).toBe(before);
    });
    it(`shown ฿765 with the coupon staying (฿135, a tie); the coupon made ฿90 (beaten, so it would come off): total_changed, nothing written${t.label}`, async () => {
      await returningAt(15);
      const coupon = await saveCoupon(135);
      const o = await thenReturning({ status: "draft", paid: false, start: day(t.d), end: day(t.d + 3), coupon, total: thb(765) });
      const dates = datesOf(o, day(t.d + 1), day(t.d + 4));
      const shown = await preview(o, dates);
      expect([shown.total, shown.couponOff ?? false]).toEqual([thb(765), false]);
      await saveCoupon(90, false, coupon);
      const before = written(o.orderId);
      expect(await confirm(o, dates, shown)).toEqual({ sent: false, answer: { ok: false, reason: "total_changed" } });
      expect(written(o.orderId)).toBe(before);
    });
  }
});

describe("later readers", () => {
  /** Reserved after the date change, as the order page reserves a draft. */
  async function movedThenReserved(percent: number) {
    await returningAt(percent);
    const coupon = await saveCoupon(90);
    const o = await thenReturning({ status: "draft", paid: false, start: day(1), end: day(4), coupon, total: thb(810) });
    expect((await move(o, day(2), day(5))).answer).toBe("saved");
    expect(await call("reserve_order", { p_order_id: o.orderId })).toMatchObject({ ok: true });
    return { o, coupon };
  }
  it("coupon off, then reserved: no use, no coupon on the order or order_view; the audit says coupon_off", async () => {
    const { o } = await movedThenReserved(15);
    expect([couponOn(o.orderId), liveUses(o.orderId), (await view(o.orderId)).order.coupon_amount]).toEqual([
      "none",
      "",
      null,
    ]);
    expect(
      sqlValue(
        `select coalesce(after ->> 'coupon_off', 'absent') || ' ' || coalesce(after ->> 'coupon_amount', 'no amount')
           from platform.audit_events where entity = 'bookings' and entity_id = '${o.orderId}' and action = 'change_dates';`,
      ),
    ).toBe("true no amount");
  });
  it("tie, then reserved: one use of ฿90, on the order and order_view", async () => {
    const { o, coupon } = await movedThenReserved(10);
    expect([couponOn(o.orderId), liveUses(o.orderId), (await view(o.orderId)).order.coupon_amount]).toEqual([
      kept(coupon, 90),
      String(thb(90)),
      thb(90),
    ]);
  });
});

// ------------------------------------------------------------------ the request

/** A change_rental_dates request for a draft or booked ฿810 order moved a day, without its coupon keys. */
async function requestFor(o: Made) {
  const dates = datesOf(o, day(2), day(5));
  const r = await preview(o, dates);
  return {
    rentals: o.rentalIds.map((rental_id) => ({
      rental_id,
      starts_at: day(2).toISOString(),
      ends_at: day(5).toISOString(),
    })),
    replace: r.replace,
    charges: r.charges,
    priced_as: r.pricedAs,
  };
}
const changeDates = (o: Made, request: unknown) => raised("change_rental_dates", { p_order_id: o.orderId, p_request: request });

async function orderOf(status: Status) {
  await returningAt(15);
  const coupon = await saveCoupon(90);
  return thenReturning({ status, paid: false, start: day(1), end: day(4), coupon, total: thb(810) });
}

describe('"coupon_off": only true, beside a null coupon_amount, on a draft with a coupon', () => {
  const malformed: [string, Record<string, unknown>][] = [
    ["false", { coupon_off: false, coupon_amount: null }],
    ['the string "true"', { coupon_off: "true", coupon_amount: null }],
    ["null", { coupon_off: null, coupon_amount: null }],
    ["a number", { coupon_off: 1, coupon_amount: null }],
    ["beside an amount", { coupon_off: true, coupon_amount: thb(90) }],
    ["with no coupon_amount", { coupon_off: true }],
  ];
  for (const [label, keys] of malformed)
    it(`${label}: invalid_request, nothing written`, async () => {
      const o = await orderOf("draft");
      const request = { ...(await requestFor(o)), ...keys };
      const before = written(o.orderId);
      expect(await changeDates(o, request)).toBe("invalid_request");
      expect(written(o.orderId)).toBe(before);
    });

  // An amount sent (here null, beside coupon_off) to an order with no coupon
  // is try_again from 20270101000800 on (issue 315, Mark, 18 Dec 2026): the
  // order's coupon came off between the app's read and the call. Before, a
  // raised invalid_request. With no coupon_amount key the request is
  // malformed whatever the order holds: invalid_request.
  for (const [label, keys, answer] of [
    ["with a null amount", { coupon_off: true, coupon_amount: null }, "try_again"],
    ["with no amount", { coupon_off: true }, "invalid_request"],
  ] as const)
    it(`on an order with no coupon, ${label}: ${answer}, nothing written`, async () => {
      const o = await orderOf("draft");
      const request = { ...(await requestFor(o)), ...keys };
      sql(`update platform.orders set coupon_id = null, coupon_amount = null where id = '${o.orderId}';`);
      const before = written(o.orderId);
      expect(await changeDates(o, request)).toBe(
        answer === "try_again" ? 'answered {"ok":false,"reason":"try_again"}' : answer,
      );
      expect(written(o.orderId)).toBe(before);
    });

  for (const status of ["held", "booked"] as const)
    it(`on a ${status} order: invalid_request, nothing written`, async () => {
      const o = await orderOf(status);
      const request = { ...(await requestFor(o)), coupon_off: true, coupon_amount: null };
      expect(request.priced_as).toBe("booked");
      const before = written(o.orderId);
      expect(await changeDates(o, request)).toBe("invalid_request");
      expect(written(o.orderId)).toBe(before);
    });

  it("well formed: the coupon comes off, and a live use (none is normal on a draft) is released", async () => {
    const o = await orderOf("draft");
    sql(`insert into platform.coupon_redemptions (tenant_id, coupon_id, booking_id, customer_id, amount)
         values ('${shop.id}', '${o.coupon.id}', '${o.orderId}', '${o.who}', ${thb(90)});`);
    const request = { ...(await requestFor(o)), coupon_off: true, coupon_amount: null };
    expect(await call("change_rental_dates", { p_order_id: o.orderId, p_request: request })).toMatchObject({ ok: true });
    expect([couponOn(o.orderId), liveUses(o.orderId)]).toEqual(["none", ""]);
  });

  it("an app that sends no coupon_off (the one before this): a null amount is refused coupon_not_valid, nothing written", async () => {
    const o = await orderOf("draft");
    const request = { ...(await requestFor(o)), coupon_amount: null };
    const before = written(o.orderId);
    expect(await call("change_rental_dates", { p_order_id: o.orderId, p_request: request })).toEqual({
      ok: false,
      reason: "coupon_not_valid",
    });
    expect(written(o.orderId)).toBe(before);
  });
});

// ------------------------------------------------------------------ the reverse mix

const MAIN = {
  file: "20261227000100_platform_order_edits_priced_as.sql",
  md5: "417e95568e6f29485ea9910087b49ffc",
};

/**
 * Main's change_rental_dates(), made change_rental_dates_before_243 for one
 * transaction (as clock-confirm.test.ts does), comments left out.
 */
function mainDefinition(): string {
  const text = readFileSync(
    join(__dirname, "..", "..", "..", "..", "supabase", "migrations", MAIN.file),
    "utf8",
  ).replace(/\r\n/g, "\n");
  const head = "create or replace function platform.change_rental_dates(";
  const start = text.indexOf(head);
  const statement = text.slice(start, text.indexOf("\n$function$;", start) + "\n$function$;".length);
  const body = statement.slice(
    statement.indexOf("as $function$") + "as $function$".length,
    statement.lastIndexOf("$function$"),
  );
  expect(createHash("md5").update(body).digest("hex"), "main's body").toBe(MAIN.md5);
  return statement
    .replace(/--[^\n]*/g, "")
    .replace(head, "create function platform.change_rental_dates_before_243(");
}

describe("the reverse mix: this app against main's function", () => {
  it("coupon_off sent to main's definition: invalid_request raised, nothing written", async () => {
    const o = await orderOf("draft");
    const request = { ...(await requestFor(o)), coupon_off: true, coupon_amount: null };
    const before = written(o.orderId);
    const claims = JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" });
    const done = sql(
      [
        "begin;",
        mainDefinition(),
        `select set_config('request.jwt.claims', '${claims}', true);`,
        `select platform.change_rental_dates_before_243('${shop.id}', '${o.orderId}', $req$${JSON.stringify(request)}$req$::jsonb);`,
        "rollback;",
      ].join("\n"),
    );
    expect(done.failed).toMatch(/ERROR:\s+invalid_request/);
    expect(written(o.orderId)).toBe(before);
    // The function in force is no longer main's: this PR's migration replaced it.
    expect(
      sqlValue(
        `select md5(prosrc) <> '${MAIN.md5}' from pg_proc where oid = 'platform.change_rental_dates(uuid,uuid,jsonb)'::regprocedure;`,
      ),
    ).toBe("t");
  });
});

// ------------------------------------------------------------------ issue 278

/**
 * Issue 278, item 1 (Mark, 16 Dec 2026): the coupon already on a draft and
 * the returning-customer discount are compared on the prices as they would
 * be stored, after a staff price change, never on list prices. On a change
 * of dates and a cancel: strictly bigger, the returning discount takes the
 * coupon off; a tie, the coupon stays. On a coupon swap the tie goes to the
 * returning discount, as at any booking, unless the code is already on the
 * order. New order compares the same way (its tie: returning).
 *
 * Bikes A and B at ฿300 a day (3 days: ฿900 each), the coupon on one
 * product only, returning 10%. Each draft is saved for a customer not yet
 * returning, so its coupon applied and A's price change is a ratio of ½
 * (A's line came to twice the price typed); the customer then returns a
 * rental. A staff price change is carried as the same ratio off A's line
 * after every other discount (lib/price-change-carry.ts).
 */
describe("issue 278: the coupon and the returning discount compared on the prices as stored", () => {
  /** A coupon that can't be combined with the returning discount, on `products` only. */
  async function couponOn278(
    products: string[],
    off: { baht: number } | { percent: number } | { minor: number },
    combinable = false,
  ): Promise<Coupon> {
    const code = `C278${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
    const { data, error } = await owner().rpc("save_coupon", {
      p_tenant_id: shop.id,
      p_coupon: {
        code,
        ...("baht" in off
          ? { kind: "fixed", amount: String(thb(off.baht)) }
          : "minor" in off
            ? { kind: "fixed", amount: String(off.minor) }
            : { kind: "percent", percent_bp: off.percent * 100 }),
        channels: ["staff"],
        with_returning_discount: combinable,
        all_products: false,
        product_ids: products,
      },
    } as never);
    if (error) throw new Error(error.message);
    return { code, id: (data as unknown as { id: string }).id };
  }

  /** An order of one rental per product, saved by the owner, the price of line `typed.line` changed. */
  async function staffOrder(o: {
    start: Date;
    end: Date;
    status: Status;
    products: string[];
    coupon?: Coupon;
    typed?: { line: number; baht: number } | { line: number; minor: number };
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
      lines: o.products.map((productId) => ({ productId, quantity: 1, start: o.start, end: o.end })),
      ...(o.typed
        ? {
            priceChanges: [
              {
                line: o.typed.line,
                amount: BigInt("minor" in o.typed ? o.typed.minor : thb(o.typed.baht)),
                reason: "",
              },
            ],
          }
        : {}),
      idempotencyKey: randomUUID(),
    });
    if (!saved.ok) throw new Error(`book: ${JSON.stringify(saved)}`);
    const rentalIds = sqlValue(
      `select string_agg(id::text, ',' order by position) from platform.rentals where order_id = '${saved.booking_id}';`,
    ).split(",");
    return { orderId: saved.booking_id, rentalIds, start: o.start, end: o.end, who, coupon: o.coupon ?? { id: "", code: "" } };
  }

  /** A draft of A and B, saved at `total`, its customer then returning at 10%. */
  async function draftAB(t: { d: number }, o: { on: "A" | "B"; off: { baht: number } | { percent: number }; typed: { line: number; baht: number }; total: number }) {
    await returningAt(10);
    const [a, b] = await Promise.all([ownBike(), ownBike()]);
    const coupon = await couponOn278([o.on === "A" ? a : b], o.off);
    const order = await staffOrder({ start: day(t.d), end: day(t.d + 3), status: "draft", products: [a, b], coupon, typed: o.typed });
    expect(orderTotal(order.orderId), "saved").toBe(thb(o.total));
    await returnedOnce(order.who);
    return { order, coupon, a, b };
  }

  // [label, coupon on, off, A's (or B's) typed price, saved, after the move, coupon kept (its amount) or null]
  const moves: [string, "A" | "B", { baht: number } | { percent: number }, { line: number; baht: number }, number, number, number | null][] = [
    ["฿170 on B: ฿1,180 with the coupon (1,180 vs 1,215), not ฿1,215", "B", { baht: 170 }, { line: 0, baht: 450 }, 1180, 1180, 170],
    ["฿135 on B: a tie (1,215 vs 1,215), the coupon stays at ฿1,215", "B", { baht: 135 }, { line: 0, baht: 450 }, 1215, 1215, 135],
    ["฿100 on B: the coupon off (1,250 vs 1,215), ฿1,215 (a pin that can't be red)", "B", { baht: 100 }, { line: 0, baht: 450 }, 1250, 1215, null],
    ["16% on B: ฿1,206 with the coupon (1,206 vs 1,215), not ฿1,215", "B", { percent: 16 }, { line: 0, baht: 450 }, 1206, 1206, 144],
    ["฿200 on A itself: the coupon off (1,250 vs 1,215), ฿1,215, not ฿1,250 with it", "A", { baht: 200 }, { line: 0, baht: 350 }, 1250, 1215, null],
    ["20% on A itself: the coupon off (1,260 vs 1,215), ฿1,215, not ฿1,260 with it", "A", { percent: 20 }, { line: 0, baht: 360 }, 1260, 1215, null],
    ["฿170 on A itself: the coupon off (1,265 vs 1,215), ฿1,215 (a pin that can't be red)", "A", { baht: 170 }, { line: 0, baht: 365 }, 1265, 1215, null],
    ["A at ฿0, ฿170 on B: ฿730 with the coupon (730 vs 810), not ฿810", "B", { baht: 170 }, { line: 0, baht: 0 }, 730, 730, 170],
    ["B at ฿0, ฿170 on B: the coupon off (900 vs 810), ฿810 (a pin that can't be red)", "B", { baht: 170 }, { line: 1, baht: 0 }, 900, 810, null],
  ];
  for (const [label, on, off, typed, total, after, keptAt] of moves)
    for (const t of twins)
      it(`Change dates, ${label}${t.label}`, async () => {
        const { order, coupon } = await draftAB(t, { on, off, typed, total });
        expect(await move(order, day(t.d + 1), day(t.d + 4))).toEqual(
          saved(thb(after), keptAt === null ? "none" : kept(coupon, keptAt), keptAt === null),
        );
      });

  for (const t of twins)
    it(`Change dates, a monthly rate: 2 months at ฿6,000 each, A's ฿12,000 at ฿6,000, ฿2,000 on B: ฿16,000 with the coupon (16,000 vs 16,200), not ฿16,200${t.label}`, async () => {
      await returningAt(10);
      const [a, b] = await Promise.all([
        ownBike(1, { amount: 6000, period: "month" }),
        ownBike(1, { amount: 6000, period: "month" }),
      ]);
      const coupon = await couponOn278([b], { baht: 2000 });
      const order = await staffOrder({
        start: day(t.d),
        end: monthsOn(day(t.d), 2),
        status: "draft",
        products: [a, b],
        coupon,
        typed: { line: 0, baht: 6000 },
      });
      expect(orderTotal(order.orderId)).toBe(thb(16000));
      await returnedOnce(order.who);
      const next = day(t.d + 1);
      expect(await move(order, next, monthsOn(next, 2))).toEqual(saved(thb(16000), kept(coupon, 2000), false));
    });

  for (const t of twins)
    for (const [baht, savedAt] of [
      [170, 2080],
      [135, 2115],
    ] as const)
      it(`Cancel rental: A (฿450), B and C, ฿${baht} on B, C cancelled: ฿${baht === 170 ? "1,180" : "1,215"} with the coupon, not ฿1,215 without${t.label}`, async () => {
        await returningAt(10);
        const [a, b, c] = await Promise.all([ownBike(), ownBike(), ownBike()]);
        const coupon = await couponOn278([b], { baht });
        const order = await staffOrder({ start: day(t.d), end: day(t.d + 3), status: "draft", products: [a, b, c], coupon, typed: { line: 0, baht: 450 } });
        expect(orderTotal(order.orderId)).toBe(thb(savedAt));
        await returnedOnce(order.who);
        const built = await repriceBooking(await ctxOf(order.orderId), { cancel: [order.rentalIds[2]] });
        if (!built.ok) throw new Error(JSON.stringify(built));
        const r = built.repriced;
        expect(
          await call("cancel_rental", {
            p_order_id: order.orderId,
            p_rental_id: order.rentalIds[2],
            p_request: {
              replace: r.replace,
              charges: r.charges,
              ...(r.couponAmount !== undefined ? { coupon_amount: r.couponAmount } : {}),
              priced_as: r.pricedAs,
            },
          }),
        ).toMatchObject({ ok: true });
        expect([orderTotal(order.orderId), couponOn(order.orderId)]).toEqual([
          thb(baht === 170 ? 1180 : 1215),
          kept(coupon, baht),
        ]);
      });

  describe("made shorter, 3 days to 2 (A ฿600, B ฿600), ฿100 on B", () => {
    /** Preview and Confirm as the owner (a new price needs staff_can_change_price). */
    async function shorten(o: Made, start: Date, end: Date, choice: PriceChoice) {
      const ctx = await changeContext(owner() as never, shop.id, o.orderId);
      if (!("db" in ctx)) throw new Error("context");
      const dates = datesOf(o, start, end);
      const choices = new Map([[o.rentalIds[0], choice]]);
      const b = await repriceBooking(ctx, { dates, priceChoice: choices });
      if (!b.ok) throw new Error(JSON.stringify(b));
      const confirmed = await confirmDates(ctx, dates, choices, shownOf(b.repriced), async (fn, args) => {
        const { data, error } = await owner().rpc(fn as never, args as never);
        if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
        return data as never;
      });
      return {
        answer: confirmed.sent && confirmed.answer.ok ? "saved" : JSON.stringify(confirmed),
        shown: b.repriced.total,
        couponOff: b.repriced.couponOff ?? false,
        total: orderTotal(o.orderId),
        coupon: couponOn(o.orderId),
      };
    }
    const cases: [string, PriceChoice, number, boolean][] = [
      ["keep the special price: ฿800 with the coupon (300 + 500 vs 270 + 540), not ฿810", "keep", 800, true],
      ["a new price of ฿200 for A: ฿700 with the coupon (200 + 500 vs 200 + 540), not ฿740", { amount: thb(200), reason: "" }, 700, true],
      ["recalculate: ฿1,080, the coupon off (1,100 vs 1,080; a pin that can't be red)", "recalculate", 1080, false],
    ];
    for (const [label, choice, after, keeps] of cases)
      for (const t of twins)
        it(`${label}${t.label}`, async () => {
          const { order, coupon } = await draftAB(t, { on: "B", off: { baht: 100 }, typed: { line: 0, baht: 450 }, total: 1250 });
          expect(await shorten(order, day(t.d + 1), day(t.d + 3), choice)).toEqual(
            saved(thb(after), keeps ? kept(coupon, 100) : "none", !keeps),
          );
        });
  });

  for (const t of twins)
    it(`a paid draft (paid ฿1,180, unreserved), ฿170 on B, moved a day later: ฿1,180 with the coupon, nothing due, not ฿1,215${t.label}`, async () => {
      await returningAt(10);
      const [a, b] = await Promise.all([ownBike(), ownBike()]);
      const coupon = await couponOn278([b], { baht: 170 });
      const order = await staffOrder({ start: day(t.d), end: day(t.d + 3), status: "booked", products: [a, b], coupon, typed: { line: 0, baht: 450 } });
      expect(orderTotal(order.orderId)).toBe(thb(1180));
      await pay(order.orderId, thb(1180));
      await returnedOnce(order.who);
      expect(await call("unreserve_order", { p_order_id: order.orderId })).toMatchObject({ ok: true });
      const moved = await move(order, day(t.d + 1), day(t.d + 4));
      expect([moved.answer, moved.total, moved.coupon, (await view(order.orderId)).money.balance]).toEqual([
        "saved",
        thb(1180),
        kept(coupon, 170),
        0,
      ]);
    });

  for (const t of twins)
    it(`a booked order, ฿170 on B, moved a day later: as booked, ฿1,180 with the coupon (a pin that can't be red)${t.label}`, async () => {
      await returningAt(10);
      const [a, b] = await Promise.all([ownBike(), ownBike()]);
      const coupon = await couponOn278([b], { baht: 170 });
      const order = await staffOrder({ start: day(t.d), end: day(t.d + 3), status: "booked", products: [a, b], coupon, typed: { line: 0, baht: 450 } });
      await returnedOnce(order.who);
      expect(await move(order, day(t.d + 1), day(t.d + 4))).toEqual(saved(thb(1180), kept(coupon, 170), false));
    });

  for (const t of twins)
    it(`a later reader: ฿170 on B moved twice, ฿1,180 with the coupon both times${t.label}`, async () => {
      const { order, coupon } = await draftAB(t, { on: "B", off: { baht: 170 }, typed: { line: 0, baht: 450 }, total: 1180 });
      expect(await move(order, day(t.d + 1), day(t.d + 4))).toEqual(saved(thb(1180), kept(coupon, 170), false));
      expect(await move(order, day(t.d + 2), day(t.d + 5))).toEqual(saved(thb(1180), kept(coupon, 170), false));
    });

  for (const t of twins)
    it(`Confirm compares it: shown ฿1,180 with the coupon; returning made 20% (stored 1,080 vs 1,180): total_changed, nothing written${t.label}`, async () => {
      const { order } = await draftAB(t, { on: "B", off: { baht: 170 }, typed: { line: 0, baht: 450 }, total: 1180 });
      const dates = datesOf(order, day(t.d + 1), day(t.d + 4));
      const shown = await preview(order, dates);
      expect([shown.total, shown.couponOff ?? false]).toEqual([thb(1180), false]);
      await returningAt(20);
      const before = written(order.orderId);
      expect(await confirm(order, dates, shown)).toEqual({ sent: false, answer: { ok: false, reason: "total_changed" } });
      expect(written(order.orderId)).toBe(before);
    });

  describe("a coupon swap on an unpaid draft", () => {
    const shownCoupon = (r: Repriced) => ({ pricedAs: r.pricedAs, total: r.total, was: r.was, applied: Boolean(r.coupon) });
    /** Preview and Confirm of `code`; what was shown and stored. */
    async function swap(o: Made, code: string) {
      const b = await repriceBooking(await ctxOf(o.orderId), { couponCode: code });
      if (!b.ok) throw new Error(JSON.stringify(b));
      const confirmed = await confirmCoupon(await ctxOf(o.orderId), code, shownCoupon(b.repriced), send);
      return {
        answer: confirmed.sent && confirmed.answer.ok ? "saved" : JSON.stringify(confirmed),
        shown: b.repriced.total,
        applied: Boolean(b.repriced.coupon),
        total: orderTotal(o.orderId),
        coupon: couponOn(o.orderId),
      };
    }
    /** A draft of A (฿450, ratio ½) and B with no coupon, ฿1,350, its customer then returning. */
    async function plainDraft(t: { d: number }) {
      await returningAt(10);
      const [a, b] = await Promise.all([ownBike(), ownBike()]);
      const order = await staffOrder({ start: day(t.d), end: day(t.d + 3), status: "draft", products: [a, b], typed: { line: 0, baht: 450 } });
      expect(orderTotal(order.orderId)).toBe(thb(1350));
      await returnedOnce(order.who);
      return { order, b };
    }
    for (const t of twins) {
      it(`a ฿170 code on B: it applies, ฿1,180 (1,180 vs 1,215), not ฿1,215 without it${t.label}`, async () => {
        const { order, b } = await plainDraft(t);
        const coupon = await couponOn278([b], { baht: 170 });
        expect(await swap(order, coupon.code)).toEqual({
          answer: "saved",
          shown: thb(1180),
          applied: true,
          total: thb(1180),
          coupon: kept(coupon, 170),
        });
      });
      it(`a ฿135 code on B: a tie (1,215 vs 1,215), the returning discount wins, the code not applied, ฿1,215 (a pin that can't be red)${t.label}`, async () => {
        const { order, b } = await plainDraft(t);
        const coupon = await couponOn278([b], { baht: 135 });
        expect(await swap(order, coupon.code)).toEqual({
          answer: "saved",
          shown: thb(1215),
          applied: false,
          total: thb(1215),
          coupon: "none",
        });
      });
      it(`the ฿135 code already on the draft, entered again: a tie, the coupon stays, ฿1,215 with it${t.label}`, async () => {
        const { order, coupon } = await draftAB(t, { on: "B", off: { baht: 135 }, typed: { line: 0, baht: 450 }, total: 1215 });
        expect(await swap(order, coupon.code)).toEqual({
          answer: "saved",
          shown: thb(1215),
          applied: true,
          total: thb(1215),
          coupon: kept(coupon, 135),
        });
      });
    }
  });

  for (const t of twins)
    it(`New order for a returning customer, A typed ฿450, ฿170 on B: ฿1,180 with the coupon (1,180 vs 1,260), not ฿1,260; moved a day later: ฿1,180 still${t.label}`, async () => {
      await returningAt(10);
      const [a, b, who] = await Promise.all([ownBike(), ownBike(), customer(shop)]);
      await returnedOnce(who);
      const coupon = await couponOn278([b], { baht: 170 });
      const order = await staffOrder({ start: day(t.d), end: day(t.d + 3), status: "draft", products: [a, b], coupon, typed: { line: 0, baht: 450 }, who });
      expect([orderTotal(order.orderId), couponOn(order.orderId)]).toEqual([thb(1180), kept(coupon, 170)]);
      expect(await move(order, day(t.d + 1), day(t.d + 4))).toEqual(saved(thb(1180), kept(coupon, 170), false));
    });

  // ---------------------------------------------------------------- Fable's review of PR 286

  /**
   * With no staff price change, the decision is main's exactly (Mark, 16
   * Dec 2026, Fable's review of PR 286, items 1 and 2): a booking billed in
   * more than one charge rounds a percentage and VAT per charge, so the
   * stored totals can tie or cross where the whole quote does not.
   */
  describe("no staff price change: the decision is main's", () => {
    let profile = "";
    /** VAT 7% added on top, for the duration of `run`. */
    async function withVatAdded(run: () => Promise<void>) {
      if (!profile) {
        const made = await owner().rpc("save_tax_profile", {
          p_tenant_id: shop.id,
          p_profile: { name: "VAT 7% (issue 278)", rate_bp: 700 },
        } as never);
        if (made.error) throw new Error(made.error.message);
        profile = made.data as unknown as string;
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
    /** A bike at `minor` a month (minor units, exactly). */
    async function monthlyBike(minor: number) {
      const id = await ownBike(1, { amount: 1, period: "month" });
      const { error } = await owner().rpc("save_product_pricing", {
        p_product_id: id,
        p_settings: { pricing_method: "per_period", price_amount: minor, price_period: "month" } as never,
      });
      if (error) throw new Error(error.message);
      return id;
    }
    const shownCoupon = (r: Repriced) => ({ pricedAs: r.pricedAs, total: r.total, was: r.was, applied: Boolean(r.coupon) });
    async function swap(o: Made, code: string) {
      const b = await repriceBooking(await ctxOf(o.orderId), { couponCode: code });
      if (!b.ok) throw new Error(JSON.stringify(b));
      const confirmed = await confirmCoupon(await ctxOf(o.orderId), code, shownCoupon(b.repriced), send);
      return {
        answer: confirmed.sent && confirmed.answer.ok ? "saved" : JSON.stringify(confirmed),
        shown: b.repriced.total,
        applied: Boolean(b.repriced.coupon),
        total: orderTotal(o.orderId),
        coupon: couponOn(o.orderId),
      };
    }

    for (const t of twins)
      it(`a swap, 2 months at ฿3,005 with VAT added, returning 10%, a new ฿601 code: whole quote ฿5,787.63 both ways (a tie, returning), stored ฿5,787.63 against ฿5,787.64: not applied, ฿5,787.64${t.label}`, async () => {
        await returningAt(10);
        await withVatAdded(async () => {
          const bike = await monthlyBike(300500);
          const order = await staffOrder({ start: day(t.d), end: monthsOn(day(t.d), 2), status: "draft", products: [bike] });
          expect(orderTotal(order.orderId)).toBe(643070);
          await returnedOnce(order.who);
          const coupon = await couponOn278([bike], { baht: 601 });
          expect(await swap(order, coupon.code)).toEqual({
            answer: "saved",
            shown: 578764,
            applied: false,
            total: 578764,
            coupon: "none",
          });
        });
      });

    for (const t of twins)
      it(`Change dates, 2 months at ฿3,000.36 with VAT added, the draft's own ฿600.08 coupon, returning 10%: whole quote ฿5,778.68 against ฿5,778.70 (the coupon), stored ฿5,778.69 against ฿5,778.68: the coupon stays, ฿5,778.69${t.label}`, async () => {
        await returningAt(10);
        await withVatAdded(async () => {
          const bike = await monthlyBike(300036);
          const coupon = await couponOn278([bike], { minor: 60008 });
          const order = await staffOrder({ start: day(t.d), end: monthsOn(day(t.d), 2), status: "draft", products: [bike], coupon });
          expect(orderTotal(order.orderId)).toBe(577869);
          await returnedOnce(order.who);
          const next = day(t.d + 1);
          expect(await move(order, next, monthsOn(next, 2))).toEqual(saved(577869, `${coupon.id} 60008`, false));
        });
      });

    for (const t of twins)
      it(`a swap entering the draft's own ฿180 code again, two bikes at ฿900, returning 10%: a tie (1,620 vs 1,620), as on main the coupon comes off, ฿1,620${t.label}`, async () => {
        await returningAt(10);
        const bike = await ownBike(2);
        const coupon = await couponOn278([bike], { baht: 180 });
        const order = await staffOrder({ start: day(t.d), end: day(t.d + 3), status: "draft", products: [bike, bike], coupon });
        expect([orderTotal(order.orderId), couponOn(order.orderId)]).toEqual([thb(1620), kept(coupon, 180)]);
        await returnedOnce(order.who);
        expect(await swap(order, coupon.code)).toEqual({
          answer: "saved",
          shown: thb(1620),
          applied: false,
          total: thb(1620),
          coupon: "none",
        });
      });
    // A price typed equal to the line's own price is no staff price change
    // (Mark, 16 Dec 2026, the coordinator's read of d75ca9a): the decision
    // is main's, as above. A line's own price is what it comes to in that
    // way, after the coupon or the returning discount; in these two shapes
    // the two ways come to the same (฿601 is 10% of ฿6,010; ฿600.08 is 10%
    // of ฿6,000.72, month by month), so the price is the line's in both.
    for (const t of twins)
      it(`New order, 2 months at ฿3,005 with VAT added, returning 10%, a new ฿601 code, the bike's price typed as its own ฿5,409 (either way): as without it, not applied, ฿5,787.64${t.label}`, async () => {
        await returningAt(10);
        await withVatAdded(async () => {
          const bike = await monthlyBike(300500);
          const coupon = await couponOn278([bike], { baht: 601 });
          const who = await customer(shop);
          await returnedOnce(who);
          const booked = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
            channel: "walk_in",
            locationId: shop.locationId,
            customerId: who,
            couponCode: coupon.code,
            draft: true,
            lines: [{ productId: bike, quantity: 1, start: day(t.d), end: monthsOn(day(t.d), 2) }],
            priceChanges: [{ line: 0, amount: BigInt(540900), reason: "" }],
            idempotencyKey: randomUUID(),
          });
          if (!booked.ok) throw new Error(`book: ${JSON.stringify(booked)}`);
          expect([orderTotal(booked.booking_id), couponOn(booked.booking_id)]).toEqual([578764, "none"]);
        });
      });

    for (const t of twins)
      it(`Change dates, 3 months to 2 at ฿3,000.36 with VAT added, a staff price change, the draft's own ฿600.08 coupon, returning 10%, a new price of ฿5,400.64 (the line's own, either way): as main, the coupon stays, ฿5,778.69${t.label}`, async () => {
        await returningAt(10);
        await withVatAdded(async () => {
          const bike = await monthlyBike(300036);
          const coupon = await couponOn278([bike], { minor: 60008 });
          const start = day(t.d);
          const order = await staffOrder({
            start,
            end: monthsOn(start, 3),
            status: "draft",
            products: [bike],
            coupon,
            typed: { line: 0, minor: 800000 },
          });
          expect(orderTotal(order.orderId)).toBe(856000);
          await returnedOnce(order.who);
          const ctx = await changeContext(owner() as never, shop.id, order.orderId);
          if (!("db" in ctx)) throw new Error("context");
          const dates = datesOf(order, start, monthsOn(start, 2));
          const choices = new Map<string, PriceChoice>([[order.rentalIds[0], { amount: 540064, reason: "" }]]);
          const b = await repriceBooking(ctx, { dates, priceChoice: choices });
          if (!b.ok) throw new Error(JSON.stringify(b));
          const confirmed = await confirmDates(ctx, dates, choices, shownOf(b.repriced), async (fn, args) => {
            const { data, error } = await owner().rpc(fn as never, args as never);
            if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
            return data as never;
          });
          expect({
            answer: confirmed.sent && confirmed.answer.ok ? "saved" : JSON.stringify(confirmed),
            shown: b.repriced.total,
            couponOff: b.repriced.couponOff ?? false,
            total: orderTotal(order.orderId),
            coupon: couponOn(order.orderId),
          }).toEqual(saved(577869, `${coupon.id} 60008`, false));
        });
      });
  });

  /**
   * A combinable coupon that takes nothing, because the returning discount
   * took its lines whole (Fable's re-check of PR 286 at 57c5cc4): the
   * draft's own coupon then stays on a tie, as on main, whether a change
   * was asked for or carried. Tax included; bike ฿300 a day for 3 days, a
   * ฿100 helmet (fixed: the returning discount takes no fixed line) changed
   * to ฿50, the draft's own ฿900 combinable coupon on the bike; the
   * customer then returning at 100%; made 2 days. Main: the returning
   * discount takes the bike's ฿600 whole, so the coupon takes nothing; with
   * the coupon alone it takes the ฿600: ฿100 both ways (the helmet), a tie,
   * so the coupon stays at ฿600.
   */
  describe("a combinable own coupon the returning discount leaves nothing to (returning 100%)", () => {
    async function helmetDraft(t: { d: number }) {
      await returningAt(10);
      const bike = await ownBike();
      const made = await owner().rpc("create_general_product", {
        p_tenant_id: shop.id,
        p_type: "gear",
        p_name: `Helmet ${randomUUID().slice(0, 8)}`,
        p_track_units: false,
        p_quantities: [{ location_id: shop.locationId, quantity: 5 }],
      } as never);
      if (made.error) throw new Error(made.error.message);
      const helmet = made.data as unknown as string;
      const priced = await owner().rpc("save_product_pricing", {
        p_product_id: helmet,
        p_settings: { pricing_method: "fixed", price_amount: thb(100) } as never,
      });
      if (priced.error) throw new Error(priced.error.message);
      const coupon = await couponOn278([bike], { baht: 900 }, true);
      const start = day(t.d);
      const order = await staffOrder({
        start,
        end: day(t.d + 3),
        status: "draft",
        products: [bike, helmet],
        coupon,
        typed: { line: 1, baht: 50 },
      });
      expect([orderTotal(order.orderId), couponOn(order.orderId)]).toEqual([thb(50), kept(coupon, 900)]);
      await returnedOnce(order.who);
      return { order, coupon, start };
    }
    async function madeShorter(order: Made, start: Date, end: Date, choice: PriceChoice) {
      const ctx = await changeContext(owner() as never, shop.id, order.orderId);
      if (!("db" in ctx)) throw new Error("context");
      const dates = datesOf(order, start, end);
      const choices = new Map<string, PriceChoice>([[order.rentalIds[1], choice]]);
      const b = await repriceBooking(ctx, { dates, priceChoice: choices });
      if (!b.ok) throw new Error(JSON.stringify(b));
      const confirmed = await confirmDates(ctx, dates, choices, shownOf(b.repriced), async (fn, args) => {
        const { data, error } = await owner().rpc(fn as never, args as never);
        if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
        return data as never;
      });
      return {
        answer: confirmed.sent && confirmed.answer.ok ? "saved" : JSON.stringify(confirmed),
        shown: b.repriced.total,
        couponOff: b.repriced.couponOff ?? false,
        total: orderTotal(order.orderId),
        coupon: couponOn(order.orderId),
      };
    }
    const cases: [string, PriceChoice, number][] = [
      ["a new price of ฿100 for the helmet (its own): the coupon stays, ฿100", { amount: thb(100), reason: "" }, 100],
      ["keep the helmet's ฿50: the coupon stays, ฿50", "keep", 50],
    ];
    for (const [label, choice, after] of cases)
      for (const t of twins)
        it(`${label}${t.label}`, async () => {
          const { order, coupon, start } = await helmetDraft(t);
          await returningAt(100);
          try {
            expect(await madeShorter(order, start, day(t.d + 2), choice)).toEqual(saved(thb(after), kept(coupon, 600), false));
          } finally {
            await returningAt(10);
          }
        });
  });

  // The same code entered again WITH a staff price change keeps the coupon
  // on a tie: "a coupon swap on an unpaid draft" > "the ฿135 code already on
  // the draft, entered again" above.

  describe("a new price above what the line comes to in one way, or in both (3 days to 2, A ฿600, B ฿600, ฿100 on B)", () => {
    async function shortened(t: { d: number }, amount: number) {
      const { order, coupon } = await draftAB(t, { on: "B", off: { baht: 100 }, typed: { line: 0, baht: 450 }, total: 1250 });
      const ctx = await changeContext(owner() as never, shop.id, order.orderId);
      if (!("db" in ctx)) throw new Error("context");
      const dates = datesOf(order, day(t.d + 1), day(t.d + 3));
      const choices = new Map<string, PriceChoice>([[order.rentalIds[0], { amount: thb(amount), reason: "" }]]);
      return { order, coupon, ctx, dates, choices };
    }
    for (const t of twins) {
      it(`฿560 for A: above A with the returning discount (฿540): ฿1,060 with the coupon (1,060 vs 1,100)${t.label}`, async () => {
        const { order, coupon, ctx, dates, choices } = await shortened(t, 560);
        const b = await repriceBooking(ctx, { dates, priceChoice: choices });
        if (!b.ok) throw new Error(JSON.stringify(b));
        expect([b.repriced.total, b.repriced.couponOff ?? false]).toEqual([thb(1060), false]);
        const confirmed = await confirmDates(ctx, dates, choices, shownOf(b.repriced), async (fn, args) => {
          const { data, error } = await owner().rpc(fn as never, args as never);
          if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
          return data as never;
        });
        expect(confirmed.sent && confirmed.answer.ok).toBe(true);
        expect([orderTotal(order.orderId), couponOn(order.orderId)]).toEqual([thb(1060), kept(coupon, 100)]);
      });
      it(`฿650 for A: above A both ways (฿600 and ฿540), on offer since one-order-page 14.5: ฿1,150 with the coupon; more than eleven times: price_over_limit, nothing written${t.label}`, async () => {
        const { order, ctx, dates, choices } = await shortened(t, 650);
        const before = written(order.orderId);
        const b = await repriceBooking(ctx, { dates, priceChoice: choices });
        if (!b.ok) throw new Error(JSON.stringify(b));
        expect([b.repriced.total, b.repriced.couponOff ?? false]).toEqual([thb(1150), false]);
        const tooMuch = new Map<string, PriceChoice>([[order.rentalIds[0], { amount: thb(6_601), reason: "" }]]);
        expect(await repriceBooking(ctx, { dates, priceChoice: tooMuch })).toEqual({ ok: false, reason: "price_over_limit" });
        expect(written(order.orderId)).toBe(before);
      });
    }
  });

  for (const t of twins)
  it(`the reverse mix: a case this PR keeps the coupon on (฿170 on B, A at ฿450), sent to main's function without coupon_off: ฿1,180 with coupon_amount ฿170${t.label}`, async () => {
    const { order, coupon } = await draftAB(t, { on: "B", off: { baht: 170 }, typed: { line: 0, baht: 450 }, total: 1180 });
    const r = await preview(order, datesOf(order, day(t.d + 1), day(t.d + 4)));
    expect([r.couponAmount, r.couponOff ?? false]).toEqual([String(thb(170)), false]);
    const request = {
      rentals: order.rentalIds.map((rental_id) => ({
        rental_id,
        starts_at: day(t.d + 1).toISOString(),
        ends_at: day(t.d + 4).toISOString(),
      })),
      replace: r.replace,
      charges: r.charges,
      coupon_amount: r.couponAmount,
      priced_as: r.pricedAs,
    };
    const claims = JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" });
    const done = sql(
      [
        "begin;",
        mainDefinition(),
        `select set_config('request.jwt.claims', '${claims}', true);`,
        `select (platform.change_rental_dates_before_243('${shop.id}', '${order.orderId}', $req$${JSON.stringify(request)}$req$::jsonb)) ->> 'ok';`,
        `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${order.orderId}' and status = 'open';`,
        `select coalesce(coupon_id::text || ' ' || coupon_amount, 'none') from platform.orders where id = '${order.orderId}';`,
        "rollback;",
      ].join("\n"),
    );
    expect(done.failed).toBe("");
    const rows = done.out.split("\n").filter((l) => l === "true" || /^\d+$/.test(l) || l.startsWith(coupon.id) || l === "none");
    expect(rows).toEqual(["true", String(thb(1180)), kept(coupon, 170)]);
  });
});
