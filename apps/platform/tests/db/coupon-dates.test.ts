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
import { changeContext, repriceBooking, type ChangeContext, type Repriced } from "@/lib/order-changes";
import { confirmDates, type ConfirmSend } from "@/lib/order-edit-confirm";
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

  for (const [label, keys] of [
    ["with a null amount", { coupon_off: true, coupon_amount: null }],
    ["with no amount", { coupon_off: true }],
  ] as const)
    it(`on an order with no coupon, ${label}: invalid_request, nothing written`, async () => {
      const o = await orderOf("draft");
      const request = { ...(await requestFor(o)), ...keys };
      sql(`update platform.orders set coupon_id = null, coupon_amount = null where id = '${o.orderId}';`);
      const before = written(o.orderId);
      expect(await changeDates(o, request)).toBe("invalid_request");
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
