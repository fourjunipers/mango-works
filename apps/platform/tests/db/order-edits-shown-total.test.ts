/**
 * Issue 230: Confirm compares the figures the dialog showed.
 *
 * Change dates and the coupon show a preview (lib/order-changes.ts
 * repriceBooking(), as previewChangeDates() and previewCoupon() call it),
 * then Confirm prices the edit again from what the database holds now
 * (lib/order-edit-confirm.ts, the code the actions run). When a price, a
 * season rule, a coupon or a setting changed in between, the status is
 * the same (issue 133 does not see it) and the edit used to commit a total
 * other than the one shown. Confirm now refuses total_changed, with
 * nothing sent, when the figures differ to the satang: the total and what
 * the charges it replaces came to (was), and for the coupon whether it
 * applied. The dialog previews again; the next Confirm is staff's.
 *
 * The database prices nothing: it stores what the app sends
 * (store_charges() checks only that a charge adds up), so a price changed
 * after Confirm's own re-price can't make the stored total differ from the
 * one shown either; the edit is then priced on rows read a moment before,
 * as every booking is.
 *
 * Every case has a vehicle of its own and a week of its own from 2 April
 * 2029 (no random days), and a twin one day earlier. ฿300 a day, 10% off
 * for a returning customer. Amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  changeContext,
  repriceBooking,
  type ChangeContext,
  type PriceChoice,
  type Repriced,
} from "@/lib/order-changes";
import {
  confirmCoupon,
  confirmDates,
  type ConfirmSend,
} from "@/lib/order-edit-confirm";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import {
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { customer, minutes, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

let shop: TestTenant;
const DAY = 86_400_000;
const BANGKOK = 7 * 3_600_000;
const thb = (baht: number) => baht * 100;

beforeAll(async () => {
  shop = await createTenant("shown-total", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  const { error } = await shop.members.owner.db.rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: {
      deposit_mode: "none",
      returning_enabled: true,
      returning_percent_bp: 1000,
      returning_rentals_needed: 1,
      coupons_enabled: true,
    } as never,
  });
  if (error) throw new Error(error.message);
}, 120_000);
afterAll(async () => deleteTenant(shop));

// ------------------------------------------------------------------ days

/** 10:00 Bangkok on Monday 2 April 2029. */
const W0 = Date.parse("2029-04-02T03:00:00Z");
let weeks = 0;
/** A week of its own for each case (a monthly case takes ten). */
const week = (n = 1) => {
  const first = weeks;
  weeks += n;
  return first;
};
/** Day `d` of week `n`, 10:00 Bangkok. */
const day = (n: number, d: number) => new Date(W0 + (7 * n + d) * DAY);
/** Bangkok's calendar date of a time. */
const dateOf = (t: Date) =>
  new Date(t.getTime() + BANGKOK).toISOString().slice(0, 10);
/** The same wall time `months` calendar months on (Bangkok has no daylight saving). */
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

async function call(
  fn: string,
  args: Record<string, unknown>,
  db = staff(),
): Promise<Answer> {
  const { data, error } = await db.rpc(
    fn as never,
    { p_tenant_id: shop.id, ...args } as never,
  );
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as unknown as Answer;
}

/** Confirm's call to the order function, as the member (the action's orderCall()). */
const send =
  (db = staff()): ConfirmSend =>
  async (fn, args) => {
    const { data, error } = await db.rpc(fn as never, args as never);
    if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
    return data as unknown as Answer as never;
  };

async function ctxOf(orderId: string, db = staff()): Promise<ChangeContext> {
  const ctx = await changeContext(db as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}

// ------------------------------------------------------------------ prices

async function priced(productId: string, settings: Record<string, unknown>) {
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: productId,
    p_settings: settings as never,
  });
  if (error) throw new Error(error.message);
}
const perDay = (productId: string, baht: number) =>
  priced(productId, {
    pricing_method: "per_period",
    price_amount: thb(baht),
    price_period: "day",
  });
const perMonth = (productId: string, baht: number) =>
  priced(productId, {
    pricing_method: "per_period",
    price_amount: thb(baht),
    price_period: "month",
  });

/** A one-bike vehicle (or `units` bikes) of its own at ฿300 a day. */
async function ownBike(units = 1) {
  const own = await vehicle(shop, units);
  await perDay(own.id, 300);
  return own.id;
}

/** A season of `bp` on one product over Bangkok dates `from` to `to`. */
async function seasonOn(
  productId: string,
  bp: number,
  from: string,
  to: string,
) {
  const { error } = await owner().rpc("save_price_rule", {
    p_tenant_id: shop.id,
    p_rule: {
      name: `Season ${randomUUID().slice(0, 8)}`,
      starts_on: from,
      ends_on: to,
      repeats_yearly: false,
      adjust_bp: bp,
      product_ids: [productId],
    } as never,
  });
  if (error) throw new Error(error.message);
}

type CouponShape = { amount: number; validTo?: string };

/** A fixed coupon for staff bookings that can't be combined with the returning discount. */
async function fixedOff(shape: CouponShape) {
  const code = `S230${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
  const { data, error } = await owner().rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: {
      code,
      kind: "fixed",
      amount: String(shape.amount),
      channels: ["staff"],
      with_returning_discount: false,
      ...(shape.validTo ? { valid_to: shape.validTo } : {}),
    },
  } as never);
  if (error) throw new Error(error.message);
  return { code, id: (data as unknown as { id: string }).id };
}

/** The coupon's amount changed by the owner (Settings › Coupons). */
async function couponNowOff(
  coupon: { code: string; id: string },
  amount: number,
) {
  const { error } = await owner().rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: {
      id: coupon.id,
      code: coupon.code,
      kind: "fixed",
      amount: String(amount),
      channels: ["staff"],
      with_returning_discount: false,
    },
  } as never);
  if (error) throw new Error(error.message);
}

// ------------------------------------------------------------------ orders

/** `who` picked up and returned a rental (on a vehicle of its own): a returning customer now. */
async function returnedOnce(who: string) {
  const own = await ownBike();
  const past = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: who,
    lines: [
      {
        productId: own,
        quantity: 1,
        start: minutes(-24 * 60),
        end: minutes(120),
      },
    ],
    idempotencyKey: randomUUID(),
  });
  if (!past.ok) throw new Error(`past: ${JSON.stringify(past)}`);
  const picked = await call("pick_up", { p_order_id: past.booking_id });
  expect(picked, `pick up ${JSON.stringify(picked)}`).toMatchObject({
    ok: true,
  });
  sql(
    `update platform.rentals set picked_up_at = starts_at where order_id = '${past.booking_id}';`,
  );
  const back = await call("return_rental", {
    p_order_id: past.booking_id,
    p_rental_id: past.lines[0].rental_ids[0],
    p_request: {},
  });
  expect(back, `return ${JSON.stringify(back)}`).toMatchObject({ ok: true });
}

type Made = {
  orderId: string;
  rentalIds: string[];
  start: Date;
  end: Date;
  who: string;
  product: string;
};

/**
 * An order for a new customer (no completed rental): `bikes` bikes from
 * `start` to `end` on a vehicle of its own, saved as a draft, then
 * reserved unless it stays a draft. `priceChange`: the owner's staff price
 * change on the first line (booked straight away, as Proof 1 books one).
 */
async function made(options: {
  start: Date;
  end: Date;
  status: "draft" | "booked";
  bikes?: number;
  product?: string;
  priceChange?: number;
  /** A coupon on the order from the start (booked: reserved at once, with its use). */
  couponCode?: string;
}): Promise<Made> {
  const bikes = options.bikes ?? 1;
  const [product, who] = await Promise.all([
    options.product ?? ownBike(bikes),
    customer(shop),
  ]);
  const lines = Array.from({ length: bikes }, () => ({
    productId: product,
    quantity: 1,
    start: options.start,
    end: options.end,
  }));
  const saved =
    options.couponCode !== undefined
      ? await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
          channel: "walk_in",
          locationId: shop.locationId,
          customerId: who,
          couponCode: options.couponCode,
          ...(options.status === "draft" ? { draft: true } : {}),
          lines,
          idempotencyKey: randomUUID(),
        })
      : options.priceChange !== undefined
        ? await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
            channel: "walk_in",
            locationId: shop.locationId,
            customerId: who,
            lines,
            priceChanges: [
              {
                line: 0,
                amount: BigInt(options.priceChange),
                reason: "Regular",
              },
            ],
            idempotencyKey: randomUUID(),
          })
        : await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
            channel: "walk_in",
            locationId: shop.locationId,
            customerId: who,
            draft: true,
            lines,
            idempotencyKey: randomUUID(),
          });
  if (!saved.ok) throw new Error(`book: ${JSON.stringify(saved)}`);
  const orderId = saved.booking_id;
  if (
    options.status === "booked" &&
    options.priceChange === undefined &&
    options.couponCode === undefined
  ) {
    const reserved = await call("reserve_order", { p_order_id: orderId });
    expect(reserved, `reserve ${JSON.stringify(reserved)}`).toMatchObject({
      ok: true,
    });
  }
  const rentalIds = sqlValue(
    `select string_agg(id::text, ',' order by position) from platform.rentals where order_id = '${orderId}';`,
  ).split(",");
  return {
    orderId,
    rentalIds,
    start: options.start,
    end: options.end,
    who,
    product,
  };
}

/** Two days from day `d` of week `n`. */
const twoDays = (n: number, d: number) => ({
  start: day(n, d),
  end: day(n, d + 2),
});

/** What the order's open charges come to. */
const orderTotal = (orderId: string) =>
  Number(
    sqlValue(
      `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status = 'open';`,
    ),
  );

/**
 * Everything an edit could have written: the charges, rentals,
 * reservations and blocks, the coupon's uses and the order's coupon and
 * status, and the History rows.
 */
function written(orderId: string): string {
  return sqlValue(`select json_build_object(
    'charges', (select coalesce(json_agg(json_build_object('id', c.id, 'status', c.status, 'total', c.total, 'batch', c.batch) order by c.id), '[]')
      from platform.order_charges c where c.order_id = '${orderId}'),
    'rentals', (select coalesce(json_agg(json_build_object('id', n.id, 'status', n.status, 'starts_at', n.starts_at, 'ends_at', n.ends_at) order by n.id), '[]')
      from platform.rentals n where n.order_id = '${orderId}'),
    'reservations', (select coalesce(json_agg(json_build_object('id', r.id, 'state', r.state, 'block', r.block_period) order by r.id), '[]')
      from platform.reservations r where r.booking_id = '${orderId}'),
    'blocks', (select coalesce(json_agg(json_build_object('id', b.id, 'unit', b.unit_id, 'period', b.period) order by b.id), '[]')
      from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id where r.booking_id = '${orderId}'),
    'uses', (select coalesce(json_agg(json_build_object('id', x.id, 'amount', x.amount, 'released', x.released_at) order by x.id), '[]')
      from platform.coupon_redemptions x where x.booking_id = '${orderId}'),
    'order', (select json_build_object('status', o.status, 'coupon_id', o.coupon_id, 'coupon_amount', o.coupon_amount)
      from platform.orders o where o.id = '${orderId}'),
    'audit', (select count(*) from platform.audit_events a where a.entity = 'bookings' and a.entity_id = '${orderId}')
  )::text;`);
}

// ------------------------------------------------------------------ the two edits

type Dates = Map<string, { start: Date; end: Date }>;

/** The first rental's new dates. */
const datesOf = (o: Made, start: Date, end: Date): Dates =>
  new Map([[o.rentalIds[0], { start, end }]]);
const choiceOf = (o: Made, choice?: PriceChoice) =>
  new Map<string, PriceChoice>(choice ? [[o.rentalIds[0], choice]] : []);

/** What the Change dates dialog shows: previewChangeDates()'s re-price. */
async function previewDates(
  o: Made,
  dates: Dates,
  choice?: PriceChoice,
  db = staff(),
) {
  const b = await repriceBooking(await ctxOf(o.orderId, db), {
    dates,
    priceChoice: choiceOf(o, choice),
  });
  if (!b.ok) throw new Error(JSON.stringify(b));
  return b.repriced;
}
/** The figures the dates dialog shows and sends back on Confirm. */
const shownDates = (r: Repriced) => ({
  pricedAs: r.pricedAs,
  total: r.total,
  was: r.was,
});

/** Confirm on the Change dates dialog: changeDates() after its checks of what was sent. */
async function confirmShownDates(
  o: Made,
  dates: Dates,
  shown: Repriced,
  choice?: PriceChoice,
  db = staff(),
) {
  return confirmDates(
    await ctxOf(o.orderId, db),
    dates,
    choiceOf(o, choice),
    shownDates(shown),
    send(db),
  );
}

/** What the coupon dialog shows: previewCoupon()'s re-price. */
async function previewCoupon(o: Made, code: string, at?: Date) {
  const ctx = await ctxOf(o.orderId);
  if (at) ctx.now = at;
  const b = await repriceBooking(ctx, { couponCode: code });
  if (!b.ok) throw new Error(JSON.stringify(b));
  return b.repriced;
}
const shownCoupon = (r: Repriced) => ({
  pricedAs: r.pricedAs,
  total: r.total,
  was: r.was,
  applied: Boolean(r.coupon),
});

async function confirmShownCoupon(
  o: Made,
  code: string,
  shown: Repriced,
  at?: Date,
) {
  const ctx = await ctxOf(o.orderId);
  if (at) ctx.now = at;
  return confirmCoupon(ctx, code, shownCoupon(shown), send());
}

/**
 * Refused before anything was sent, nothing written: what was there
 * before, and the total stored, are unchanged.
 */
async function refusedUnwritten(
  o: Made,
  confirm: () => Promise<Awaited<ReturnType<typeof confirmDates>>>,
  reason = "total_changed",
) {
  const before = seen(o);
  const confirmed = await confirm();
  expect({ confirmed, total: orderTotal(o.orderId) }).toEqual({
    confirmed: { sent: false, answer: { ok: false, reason } },
    total: before.total,
  });
  expect(written(o.orderId)).toBe(before.rows);
}
const seen = (o: Made) => ({
  rows: written(o.orderId),
  total: orderTotal(o.orderId),
});

function landed(
  o: Made,
  confirmed: Awaited<ReturnType<typeof confirmDates>>,
  total: number,
) {
  expect({ confirmed, total: orderTotal(o.orderId) }).toEqual({
    confirmed: { sent: true, answer: expect.objectContaining({ ok: true }) },
    total,
  });
}

// ------------------------------------------------------------------ Change dates

describe("Change dates: Confirm commits only the total it showed", () => {
  // E1 (the issue's example): a draft, priced as a whole order with the
  // returning discount decided again. Shown 3 days at ฿900 (a new
  // customer); the customer's other rental is returned before Confirm, so
  // Confirm prices ฿810. Refused; the new preview shows ฿810, and the next
  // Confirm commits it.
  for (const t of twins) {
    const n = week();
    it(`E1: a draft shown ฿900 for 3 days; the customer becomes returning before Confirm (฿810): total_changed, nothing written; previewed again ฿810, the next Confirm commits ฿810${t.label}`, async () => {
      const o = await made({ ...twoDays(n, t.d), status: "draft" });
      const dates = datesOf(o, o.start, day(n, t.d + 3));
      const shown = await previewDates(o, dates);
      expect([shown.was, shown.total, shown.pricedAs]).toEqual([
        thb(600),
        thb(900),
        "draft",
      ]);
      await returnedOnce(o.who);
      await refusedUnwritten(o, () => confirmShownDates(o, dates, shown));

      const again = await previewDates(o, dates);
      expect([again.was, again.total]).toEqual([thb(600), thb(810)]);
      landed(o, await confirmShownDates(o, dates, again), thb(810));
    });
  }

  // E1c: a second change between the new preview and the second Confirm:
  // refused again; each round needs staff's Confirm.
  for (const t of twins) {
    const n = week();
    it(`E1c: after the refusal, the new preview (฿810) is overtaken by a list price of ฿350 (฿945): total_changed again, nothing written; the third preview's ฿945 commits${t.label}`, async () => {
      const o = await made({ ...twoDays(n, t.d), status: "draft" });
      const dates = datesOf(o, o.start, day(n, t.d + 3));
      const shown = await previewDates(o, dates);
      await returnedOnce(o.who);
      await refusedUnwritten(o, () => confirmShownDates(o, dates, shown));
      const second = await previewDates(o, dates);
      expect(second.total).toBe(thb(810));
      await perDay(o.product, 350);
      await refusedUnwritten(o, () => confirmShownDates(o, dates, second));
      const third = await previewDates(o, dates);
      expect(third.total).toBe(thb(945));
      landed(o, await confirmShownDates(o, dates, third), thb(945));
    });
  }

  // E2: a booked order, the list price raised before Confirm.
  for (const t of twins) {
    const n = week();
    it(`E2: booked, shown ฿900 for 3 days; the list price goes to ฿350 (฿1,050): total_changed, nothing written; previewed again, ฿1,050 commits${t.label}`, async () => {
      const o = await made({ ...twoDays(n, t.d), status: "booked" });
      const dates = datesOf(o, o.start, day(n, t.d + 3));
      const shown = await previewDates(o, dates);
      expect([shown.was, shown.total, shown.pricedAs]).toEqual([
        thb(600),
        thb(900),
        "booked",
      ]);
      await perDay(o.product, 350);
      await refusedUnwritten(o, () => confirmShownDates(o, dates, shown));
      const again = await previewDates(o, dates);
      expect(again.total).toBe(thb(1050));
      landed(o, await confirmShownDates(o, dates, again), thb(1050));
    });
  }

  // E3: a +20% season rule added on day 3 of the week before Confirm. The
  // rental from day 1 has day 3 as its third day (฿360): refused. Its twin
  // from day 0 ends before day 3: the rule moves nothing, and it commits.
  for (const t of twins) {
    const n = week();
    const touched = t.d === 1;
    it(`E3: booked, shown ฿900 for 3 days; a +20% season on day 3 of the week is added: ${touched ? "its third day ฿360 (฿960): total_changed, nothing written" : "none of its days (฿900): it commits ฿900"}${t.label}`, async () => {
      const o = await made({ ...twoDays(n, t.d), status: "booked" });
      const dates = datesOf(o, o.start, day(n, t.d + 3));
      const shown = await previewDates(o, dates);
      expect(shown.total).toBe(thb(900));
      await seasonOn(o.product, 2000, dateOf(day(n, 3)), dateOf(day(n, 3)));
      if (!touched) {
        landed(o, await confirmShownDates(o, dates, shown), thb(900));
        return;
      }
      await refusedUnwritten(o, () => confirmShownDates(o, dates, shown));
      expect((await previewDates(o, dates)).total).toBe(thb(960));
    });
  }

  // E4: changes that don't move the total commit: another product's price,
  // and a season on this bike outside the rental's days.
  for (const t of twins) {
    const n = week();
    it(`E4: booked, shown ฿900; another bike's price goes up and this bike gets a season on day 6: nothing it prices moves, ฿900 commits${t.label}`, async () => {
      const o = await made({ ...twoDays(n, t.d), status: "booked" });
      const dates = datesOf(o, o.start, day(n, t.d + 3));
      const shown = await previewDates(o, dates);
      expect(shown.total).toBe(thb(900));
      const other = await ownBike();
      await perDay(other, 500);
      await seasonOn(o.product, 2000, dateOf(day(n, 6)), dateOf(day(n, 6)));
      landed(o, await confirmShownDates(o, dates, shown), thb(900));
    });
  }

  // E5: a monthly rate. One month at ฿6,000 made two months (two month
  // charges, ฿12,000 shown); the monthly rate goes to ฿6,600 (฿13,200).
  for (const t of twins) {
    const n = week(10);
    it(`E5: monthly, booked one month at ฿6,000, shown two months at ฿12,000; the rate goes to ฿6,600 (฿13,200): total_changed, nothing written; previewed again, ฿13,200 commits${t.label}`, async () => {
      const bike = (await vehicle(shop, 1)).id;
      await perMonth(bike, 6000);
      const start = day(n, t.d);
      const o = await made({
        start,
        end: monthsOn(start, 1),
        status: "booked",
        product: bike,
      });
      expect(orderTotal(o.orderId)).toBe(thb(6000));
      const dates = datesOf(o, start, monthsOn(start, 2));
      const shown = await previewDates(o, dates);
      expect([shown.was, shown.total]).toEqual([thb(6000), thb(12000)]);
      await perMonth(bike, 6600);
      await refusedUnwritten(o, () => confirmShownDates(o, dates, shown));
      const again = await previewDates(o, dates);
      expect(again.total).toBe(thb(13200));
      landed(o, await confirmShownDates(o, dates, again), thb(13200));
      expect(
        Number(
          sqlValue(
            `select count(*) from platform.order_charges where order_id = '${o.orderId}' and status = 'open' and total > 0;`,
          ),
        ),
      ).toBe(2);
    });
  }

  // Addition a: the special price's choice is part of what was shown. A
  // booked 3 days changed by the owner to ฿675 (25% off), made 2 days:
  // "keep" shows ฿450 (the same 25% off ฿600), "recalculate" ฿600. Each
  // commits when nothing else changed; each is refused when the list price
  // moves to ฿350 (keep ฿525, recalculate ฿700).
  for (const choice of ["keep", "recalculate"] as const) {
    const figures =
      choice === "keep"
        ? { shown: 450, moved: 525 }
        : { shown: 600, moved: 700 };
    for (const t of twins) {
      const n = week();
      it(`special price, ${choice}: 3 days at ฿675 (the owner's 25% off) made 2 days, shown ฿${figures.shown} with "${choice}"; Confirm with that choice commits ฿${figures.shown}${t.label}`, async () => {
        const o = await made({
          start: day(n, t.d),
          end: day(n, t.d + 3),
          status: "booked",
          priceChange: thb(675),
        });
        expect(orderTotal(o.orderId)).toBe(thb(675));
        const dates = datesOf(o, o.start, day(n, t.d + 2));
        const shown = await previewDates(o, dates, choice);
        expect(
          shown.special?.map((s) => [
            s.rentalId,
            s.amount,
            s.days,
            s.percentBp,
          ]),
        ).toEqual([[o.rentalIds[0], thb(675), 3, 2500]]);
        expect([shown.was, shown.total]).toEqual([
          thb(675),
          thb(figures.shown),
        ]);
        landed(
          o,
          await confirmShownDates(o, dates, shown, choice),
          thb(figures.shown),
        );
      });
    }
    for (const t of twins) {
      const n = week();
      it(`special price, ${choice}: shown ฿${figures.shown}; the list price goes to ฿350 (฿${figures.moved}): total_changed, nothing written${t.label}`, async () => {
        const o = await made({
          start: day(n, t.d),
          end: day(n, t.d + 3),
          status: "booked",
          priceChange: thb(675),
        });
        const dates = datesOf(o, o.start, day(n, t.d + 2));
        const shown = await previewDates(o, dates, choice);
        expect(shown.total).toBe(thb(figures.shown));
        await perDay(o.product, 350);
        await refusedUnwritten(o, () =>
          confirmShownDates(o, dates, shown, choice),
        );
        expect((await previewDates(o, dates, choice)).total).toBe(
          thb(figures.moved),
        );
      });
    }
  }

  // Addition b: ฿0 is a figure. A booking the owner made free (100% off),
  // made a day longer: the change is carried, shown ฿0, and ฿0 commits.
  for (const t of twins) {
    const n = week();
    it(`a 100%-off booking (฿600 made ฿0) made 3 days: shown ฿0 (was ฿0), ฿0 commits${t.label}`, async () => {
      const o = await made({
        ...twoDays(n, t.d),
        status: "booked",
        priceChange: 0,
      });
      expect(orderTotal(o.orderId)).toBe(0);
      const dates = datesOf(o, o.start, day(n, t.d + 3));
      const shown = await previewDates(o, dates);
      expect([shown.was, shown.total]).toEqual([0, 0]);
      landed(o, await confirmShownDates(o, dates, shown), 0);
      expect(
        sqlValue(
          `select ends_at = '${day(n, t.d + 3).toISOString()}'::timestamptz from platform.rentals where id = '${o.rentalIds[0]}';`,
        ),
      ).toBe("t");
    });
  }
});

// ------------------------------------------------------------------ the coupon

describe("the coupon: Confirm commits only the total, and the coupon, it showed", () => {
  // C1: the coupon's amount edited before Confirm (฿100 off to ฿150 off,
  // which swap_order_coupon() takes: the amount is within the coupon's).
  // A draft: the coupon is changed on a draft or held order only (a booked
  // one answers not_editable).
  for (const t of twins) {
    const n = week();
    it(`C1: a draft of ฿900, shown ฿800 with ฿100 off; the coupon is changed to ฿150 off (฿750): total_changed, nothing written; previewed again, ฿750 commits${t.label}`, async () => {
      const o = await made({
        start: day(n, t.d),
        end: day(n, t.d + 3),
        status: "draft",
      });
      const coupon = await fixedOff({ amount: thb(100) });
      const shown = await previewCoupon(o, coupon.code);
      expect([shown.was, shown.total, Boolean(shown.coupon)]).toEqual([
        thb(900),
        thb(800),
        true,
      ]);
      await couponNowOff(coupon, thb(150));
      await refusedUnwritten(o, () =>
        confirmShownCoupon(o, coupon.code, shown),
      );
      const again = await previewCoupon(o, coupon.code);
      expect(again.total).toBe(thb(750));
      landed(o, await confirmShownCoupon(o, coupon.code, again), thb(750));
      expect(
        sqlValue(
          `select coupon_amount from platform.orders where id = '${o.orderId}';`,
        ),
      ).toBe(String(thb(150)));
    });
  }

  // C2: the same total, another coupon decision. A draft of ฿900 shown at
  // ฿810 with a ฿90 coupon; the customer becomes returning before Confirm,
  // and the returning discount (10%, also ฿90) wins the tie: ฿810 without
  // the coupon. Refused on `applied`; previewed again (not applied), the
  // next Confirm commits ฿810 with no coupon on the order.
  for (const t of twins) {
    const n = week();
    it(`C2: a draft shown ฿810 with a ฿90 coupon applied; the customer becomes returning (10%, ฿90, wins the tie): ฿810 without it: total_changed, nothing written; previewed again (not applied), ฿810 commits with no coupon${t.label}`, async () => {
      const o = await made({
        start: day(n, t.d),
        end: day(n, t.d + 3),
        status: "draft",
      });
      const coupon = await fixedOff({ amount: thb(90) });
      const shown = await previewCoupon(o, coupon.code);
      expect([shown.total, Boolean(shown.coupon)]).toEqual([thb(810), true]);
      await returnedOnce(o.who);
      await refusedUnwritten(o, () =>
        confirmShownCoupon(o, coupon.code, shown),
      );
      const again = await previewCoupon(o, coupon.code);
      expect([again.total, Boolean(again.coupon)]).toEqual([thb(810), false]);
      landed(o, await confirmShownCoupon(o, coupon.code, again), thb(810));
      expect(
        sqlValue(
          `select coalesce(coupon_id::text, 'none') from platform.orders where id = '${o.orderId}';`,
        ),
      ).toBe("none");
    });
  }

  // C3: the clock. A coupon valid to a day, shown at 23:59 Bangkok that
  // day, confirmed at 00:01 the next: Confirm's own re-price refuses it
  // (coupon_not_valid), before the compare, as before this change.
  for (const t of twins) {
    const n = week();
    const validTo = t.d === 1 ? "2027-01-10" : "2027-01-09";
    it(`C3: a draft, a coupon valid to ${validTo}, shown at 23:59 Bangkok; Confirm at 00:01 the next day: coupon_not_valid, nothing sent${t.label}`, async () => {
      const o = await made({
        start: day(n, t.d),
        end: day(n, t.d + 3),
        status: "draft",
      });
      const coupon = await fixedOff({ amount: thb(100), validTo });
      const lastMinute = new Date(`${validTo}T16:59:00Z`);
      const shown = await previewCoupon(o, coupon.code, lastMinute);
      expect([shown.total, Boolean(shown.coupon)]).toEqual([thb(800), true]);
      const before = seen(o);
      const confirmed = await confirmShownCoupon(
        o,
        coupon.code,
        shown,
        new Date(lastMinute.getTime() + 2 * 60_000),
      );
      expect(confirmed).toMatchObject({
        sent: false,
        answer: { ok: false, reason: "coupon_not_valid" },
      });
      expect(written(o.orderId)).toBe(before.rows);
    });
  }
});

// ------------------------------------------------------------------ cancel

describe("cancel a rental shows nothing first, so nothing is compared", () => {
  // X: priced at Confirm and sent as cancelRental() sends it.
  for (const t of twins) {
    const n = week();
    it(`X: two bikes booked for 2 days (฿1,200); the list price goes to ฿350; one cancelled: ฿700 commits, as before${t.label}`, async () => {
      const o = await made({ ...twoDays(n, t.d), status: "booked", bikes: 2 });
      expect(orderTotal(o.orderId)).toBe(thb(1200));
      await perDay(o.product, 350);
      const last = o.rentalIds[o.rentalIds.length - 1];
      const b = await repriceBooking(await ctxOf(o.orderId), {
        cancel: [last],
      });
      if (!b.ok) throw new Error(JSON.stringify(b));
      const answer = await call("cancel_rental", {
        p_order_id: o.orderId,
        p_rental_id: last,
        p_request: {
          replace: b.repriced.replace,
          charges: b.repriced.charges,
          ...(b.repriced.couponAmount !== undefined
            ? { coupon_amount: b.repriced.couponAmount }
            : {}),
          priced_as: b.repriced.pricedAs,
        },
      });
      expect(answer).toMatchObject({ ok: true });
      expect(orderTotal(o.orderId)).toBe(thb(700));
    });
  }
});

// ------------------------------------------------------------------ issue 234's carried notes

// Carried from PR 237's Fable review (issue 234), Mark, 15 Dec 2026.
describe("issue 234: the carried notes of PR 237's review", () => {
  // Note 1. C0: the coupon's Confirm straight after its first preview, with
  // nothing changed: the figures equal, sent and stored (C1 and C2 prove it
  // only after a second preview).
  for (const t of twins) {
    const n = week();
    it(`C0: a draft of ฿900; a ฿100 coupon previewed once (฿800, applied) and confirmed with nothing changed: ฿800 and the coupon stored${t.label}`, async () => {
      const o = await made({
        start: day(n, t.d),
        end: day(n, t.d + 3),
        status: "draft",
      });
      const coupon = await fixedOff({ amount: thb(100) });
      const shown = await previewCoupon(o, coupon.code);
      expect([shown.was, shown.total, Boolean(shown.coupon)]).toEqual([
        thb(900),
        thb(800),
        true,
      ]);
      landed(o, await confirmShownCoupon(o, coupon.code, shown), thb(800));
      expect(
        sqlValue(
          `select coupon_id::text || ' ' || coupon_amount from platform.orders where id = '${o.orderId}';`,
        ),
      ).toBe(`${coupon.id} ${thb(100)}`);
    });
  }

  // Note 2. M1: Change dates across the coupon's last valid day. A booked
  // order, 2 days at ฿300 with a ฿100 coupon valid to "today" (฿500). The
  // app's clock is faked (ctx.now, as C3 does); the database's own clock
  // is real (December 2026), so to it the coupon is valid either way.
  // Previewed at 23:59 Bangkok on its last day, 2 days made 3: Was ฿500,
  // Now ฿800. Confirmed at 00:01 the next day, Confirm prices ฿900 (the
  // coupon no longer applies): total_changed, nothing written. Confirmed
  // at 23:59:30 the same day: ฿800 commits, the coupon kept.
  const validTo = "2027-01-10";
  const lastMinute = new Date(`${validTo}T16:59:00Z`);
  const datesAt = async (o: Made, dates: Dates, at: Date) => {
    const ctx = await ctxOf(o.orderId);
    ctx.now = at;
    const b = await repriceBooking(ctx, { dates, priceChoice: new Map() });
    if (!b.ok) throw new Error(JSON.stringify(b));
    return b.repriced;
  };
  const confirmAt = async (
    o: Made,
    dates: Dates,
    shown: Repriced,
    at: Date,
  ) => {
    const ctx = await ctxOf(o.orderId);
    ctx.now = at;
    return confirmDates(ctx, dates, new Map(), shownDates(shown), send());
  };
  for (const t of twins) {
    for (const after of [true, false]) {
      const n = week();
      const at = new Date(lastMinute.getTime() + (after ? 2 * 60_000 : 30_000));
      it(
        after
          ? `M1: booked ฿500 (฿100 coupon valid to ${validTo}), 2 days made 3 shown at 23:59 Bangkok as Was ฿500 Now ฿800; Confirm at 00:01 the next day prices ฿900: total_changed, nothing written${t.label}`
          : `M1: the same, Confirmed at 23:59:30 on the coupon's last day: ฿800 commits with the coupon${t.label}`,
        async () => {
          const coupon = await fixedOff({ amount: thb(100), validTo });
          const o = await made({
            ...twoDays(n, t.d),
            status: "booked",
            couponCode: coupon.code,
          });
          expect(orderTotal(o.orderId)).toBe(thb(500));
          const dates = datesOf(o, o.start, day(n, t.d + 3));
          const shown = await datesAt(o, dates, lastMinute);
          expect([shown.was, shown.total, shown.pricedAs]).toEqual([
            thb(500),
            thb(800),
            "booked",
          ]);
          if (after) {
            expect((await datesAt(o, dates, at)).total).toBe(thb(900));
            await refusedUnwritten(o, () => confirmAt(o, dates, shown, at));
          } else {
            landed(o, await confirmAt(o, dates, shown, at), thb(800));
            expect(
              sqlValue(
                `select coupon_amount from platform.orders where id = '${o.orderId}';`,
              ),
            ).toBe(String(thb(100)));
          }
        },
      );
    }
  }

  // Note 3 (Mark, 15 Dec 2026): pinned as it is today, no code change
  // here. An unpaid draft of 3 days with a ฿90 coupon (฿810) moved a day
  // later, previewed ฿810 with the coupon; the customer becomes returning
  // before Confirm and 10% (฿90) wins the tie. Confirm prices ฿810 without
  // the coupon: equal to what was shown, so it is sent, and
  // change_rental_dates() answers coupon_not_valid. Nothing is written:
  // the draft is still ฿810 with its coupon, and staff can't change the
  // dates (a separate issue; it existed before issue 234).
  for (const t of twins) {
    const n = week();
    it(`P3: a draft of ฿810 with a ฿90 coupon moved a day later, shown ฿810; the customer becomes returning (a tie the returning discount wins): sent, coupon_not_valid, nothing written; still ฿810 with its coupon${t.label}`, async () => {
      const coupon = await fixedOff({ amount: thb(90) });
      const o = await made({
        start: day(n, t.d),
        end: day(n, t.d + 3),
        status: "draft",
        couponCode: coupon.code,
      });
      expect(orderTotal(o.orderId)).toBe(thb(810));
      const dates = datesOf(o, day(n, t.d + 1), day(n, t.d + 4));
      const shown = await previewDates(o, dates);
      expect([shown.was, shown.total, shown.couponAmount]).toEqual([
        thb(810),
        thb(810),
        String(thb(90)),
      ]);
      await returnedOnce(o.who);
      const atConfirm = await previewDates(o, dates);
      expect([atConfirm.total, atConfirm.couponAmount]).toEqual([
        thb(810),
        null,
      ]);
      const before = seen(o);
      const confirmed = await confirmShownDates(o, dates, shown);
      expect(confirmed).toEqual({
        sent: true,
        answer: { ok: false, reason: "coupon_not_valid" },
      });
      expect({
        rows: written(o.orderId),
        total: orderTotal(o.orderId),
      }).toEqual(before);
      expect(
        sqlValue(
          `select coupon_id::text from platform.orders where id = '${o.orderId}';`,
        ),
      ).toBe(coupon.id);
    });
  }
});
