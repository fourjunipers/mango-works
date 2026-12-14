/**
 * Issue 133: the order edits check the status they were priced under.
 *
 * repriceBooking() (lib/order-changes.ts) reads the order's status once and
 * prices a draft one way (the whole order, the discount decided again) and
 * any other status another (the changed charges, the booked flag carried).
 * The request names which (`priced_as`: "draft" | "booked"), and
 * change_rental_dates(), cancel_rental() and swap_order_coupon() answer
 * status_changed, with nothing written, when the order is no longer priced
 * that way: checked once before any lock, and again under the order's row.
 * cancel_rental() on a hold that runs out inside the call answers
 * hold_expired with the settlement kept, as swap_order_coupon() does.
 *
 * Every case has a vehicle of its own and a week of its own from 2 April
 * 2029 (no random days, #214); a returned rental that makes the customer a
 * returning one is on a vehicle of its own too, around now. ฿300 a day,
 * 10% off for a returning customer. Amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { changeContext, repriceBooking, type ChangeContext, type Repriced } from "@/lib/order-changes";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  seenWaitingForLock,
  sql,
  sqlBackground,
  sqlValue,
  stillHolding,
  type TestTenant,
} from "./helpers";
import { customer, minutes, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

let shop: TestTenant;
const DAY = 86_400_000;
const thb = (baht: number) => baht * 100;

beforeAll(async () => {
  shop = await createTenant("status-price", {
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
/** A week of its own for each case, handed out as the cases are declared. */
const week = () => weeks++;
/** Day `d` of week `n`, 10:00 Bangkok. */
const day = (n: number, d: number) => new Date(W0 + (7 * n + d) * DAY);
/** Each money example, and its twin one day earlier (the same baht). */
const twins = [
  { label: "", d: 1 },
  { label: " (its twin a day earlier)", d: 0 },
];

// ------------------------------------------------------------------ calls

const staff = () => shop.members.staff.db;

type Answer = { ok: boolean; reason?: string } & Record<string, unknown>;

async function call(fn: string, args: Record<string, unknown>): Promise<Answer> {
  const { data, error } = await staff().rpc(fn as never, {
    p_tenant_id: shop.id,
    ...args,
  } as never);
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as unknown as Answer;
}

/** The call's error code (a raised exception), or "" when it answered. */
async function raised(fn: string, args: Record<string, unknown>): Promise<string> {
  const { error } = await staff().rpc(fn as never, { p_tenant_id: shop.id, ...args } as never);
  return error ? `${error.code} ${error.message}` : "";
}

async function step(fn: string, orderId: string) {
  const answer = await call(fn, { p_order_id: orderId });
  expect(answer, `${fn} ${JSON.stringify(answer)}`).toMatchObject({ ok: true });
}
const reserve = (orderId: string) => step("reserve_order", orderId);
const unreserve = (orderId: string) => step("unreserve_order", orderId);
const hold = (orderId: string) => step("hold_order", orderId);
const confirm = (orderId: string) => step("confirm_order", orderId);

async function pay(orderId: string, amount: number) {
  const done = await call("record_payment", {
    p_payment: {
      order_id: orderId,
      amount,
      method: "cash",
      kind: "payment",
      idempotency_key: randomUUID(),
    },
  });
  expect(done, "payment").toMatchObject({ ok: true });
}

async function ctxOf(orderId: string): Promise<ChangeContext> {
  const ctx = await changeContext(staff() as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}

// ------------------------------------------------------------------ orders

/** A one-bike vehicle (or `units` bikes) of its own at ฿300 a day. */
async function ownBike(units = 1) {
  const own = await vehicle(shop, units);
  const { error } = await shop.members.owner.db.rpc("save_product_pricing", {
    p_product_id: own.id,
    p_settings: { pricing_method: "per_period", price_amount: thb(300), price_period: "day" } as never,
  });
  if (error) throw new Error(error.message);
  return own.id;
}

/** A fixed coupon for staff bookings that can't be combined with the returning discount. */
async function fixedOff(amount: number) {
  const code = `S133${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
  const saved = await shop.members.owner.db.rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: {
      code,
      kind: "fixed",
      amount: String(amount),
      channels: ["staff"],
      with_returning_discount: false,
    },
  } as never);
  if (saved.error) throw new Error(saved.error.message);
  return code;
}

/** `who` picked up and returned a rental (on a vehicle of its own): a returning customer now. */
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
  const picked = await call("pick_up", { p_order_id: past.booking_id });
  expect(picked, `pick up ${JSON.stringify(picked)}`).toMatchObject({ ok: true });
  sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${past.booking_id}';`);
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
};

/**
 * An order saved at the counter as a draft for a new customer (`bikes`
 * bikes for two days on a vehicle of its own: ฿600 each, no returning
 * discount), paid when asked, then reserved or held when asked, and only
 * then the customer returns a rental elsewhere: a returning customer whose
 * booking took no returning discount.
 */
async function made(
  n: number,
  d: number,
  options: {
    status: "draft" | "booked" | "held";
    bikes?: number;
    paid?: number;
    couponCode?: string;
  },
): Promise<Made> {
  const bikes = options.bikes ?? 1;
  const [product, who] = await Promise.all([ownBike(bikes), customer(shop)]);
  const start = day(n, d);
  const end = new Date(start.getTime() + 2 * DAY);
  const saved = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: who,
    draft: true,
    ...(options.couponCode ? { couponCode: options.couponCode } : {}),
    lines: Array.from({ length: bikes }, () => ({ productId: product, quantity: 1, start, end })),
    idempotencyKey: randomUUID(),
  });
  if (!saved.ok) throw new Error(`draft: ${JSON.stringify(saved)}`);
  const orderId = saved.booking_id;
  if (options.paid) await pay(orderId, options.paid);
  if (options.status === "booked") await reserve(orderId);
  if (options.status === "held") await hold(orderId);
  await returnedOnce(who);
  const rentalIds = sqlValue(
    `select string_agg(id::text, ',' order by position) from platform.rentals where order_id = '${orderId}';`,
  ).split(",");
  return { orderId, rentalIds, start, end, who };
}

const statusOf = (orderId: string) =>
  sqlValue(`select status from platform.orders where id = '${orderId}';`);

/** What the order's open charges come to. */
const orderTotal = (orderId: string) =>
  Number(
    sqlValue(
      `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status = 'open';`,
    ),
  );

/** returning_discount_at_booking as the two readers read it (SQL's). */
const took = (orderId: string) =>
  sqlValue(`select platform_private.took_returning_discount('${shop.id}', '${orderId}');`);

/**
 * Everything an edit could have written: the charges, rentals,
 * reservations and blocks, the coupon's uses and the order's coupon and
 * status, the History rows, and what the returning-discount reader says.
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
    'audit', (select count(*) from platform.audit_events a where a.entity = 'bookings' and a.entity_id = '${orderId}'),
    'took', platform_private.took_returning_discount('${shop.id}', '${orderId}')
  )::text;`);
}

/** The order's History as the order page reads it. */
async function history(orderId: string) {
  const { data, error } = await staff().rpc("order_history", {
    p_tenant_id: shop.id,
    p_order_id: orderId,
  } as never);
  if (error) throw new Error(error.message);
  return JSON.stringify(data);
}

/** A refused edit wrote nothing, and a later reader sees what was there. */
async function unchanged(orderId: string, before: { rows: string; history: string; total: number }) {
  expect(written(orderId)).toBe(before.rows);
  expect(await history(orderId)).toBe(before.history);
  expect(orderTotal(orderId)).toBe(before.total);
}
async function seen(orderId: string) {
  return { rows: written(orderId), history: await history(orderId), total: orderTotal(orderId) };
}

// ------------------------------------------------------------------ the three edits

/** The edit's built answer (the app's own re-price). */
async function built(orderId: string, change: Parameters<typeof repriceBooking>[1]): Promise<Repriced> {
  const b = await repriceBooking(await ctxOf(orderId), change);
  if (!b.ok) throw new Error(JSON.stringify(b));
  return b.repriced;
}

/** The first rental moved to three days. */
const threeDays = (o: Made) =>
  built(o.orderId, {
    dates: new Map([[o.rentalIds[0], { start: o.start, end: new Date(o.start.getTime() + 3 * DAY) }]]),
  });

/** change_rental_dates() as changeDates() sends it, priced as `pricedAs` (the built one by default). */
function sendDates(o: Made, r: Repriced, pricedAs: string | undefined = r.pricedAs) {
  return call("change_rental_dates", {
    p_order_id: o.orderId,
    p_request: {
      rentals: [
        {
          rental_id: o.rentalIds[0],
          starts_at: o.start.toISOString(),
          ends_at: new Date(o.start.getTime() + 3 * DAY).toISOString(),
        },
      ],
      replace: r.replace,
      charges: r.charges,
      ...(r.couponAmount !== undefined ? { coupon_amount: r.couponAmount } : {}),
      ...(pricedAs !== undefined ? { priced_as: pricedAs } : {}),
    },
  });
}

/** The last rental cancelled. */
const cancelLast = (o: Made) => built(o.orderId, { cancel: [o.rentalIds[o.rentalIds.length - 1]] });

function sendCancel(o: Made, r: Repriced, pricedAs: string | undefined = r.pricedAs) {
  return call("cancel_rental", {
    p_order_id: o.orderId,
    p_rental_id: o.rentalIds[o.rentalIds.length - 1],
    p_request: {
      replace: r.replace,
      charges: r.charges,
      ...(r.couponAmount !== undefined ? { coupon_amount: r.couponAmount } : {}),
      ...(pricedAs !== undefined ? { priced_as: pricedAs } : {}),
    },
  });
}

const couponPut = (o: Made, code: string) => built(o.orderId, { couponCode: code });

function sendSwap(o: Made, r: Repriced, pricedAs: string | undefined = r.pricedAs) {
  return call("swap_order_coupon", {
    p_order_id: o.orderId,
    p_request: {
      coupon: r.coupon ?? null,
      replace: r.replace,
      charges: r.charges,
      ...(pricedAs !== undefined ? { priced_as: pricedAs } : {}),
    },
  });
}

/** The edit landed to the satang: the charges replaced (`was`) gave way to `total`. */
function landed(orderId: string, before: number, r: Repriced) {
  expect(orderTotal(orderId)).toBe(before - r.was + r.total);
}

// ------------------------------------------------------------------ change_rental_dates

describe("change_rental_dates() checks the status it was priced under", () => {
  for (const t of twins) {
    const n = week();
    it(`priced as a draft (฿810: 3 days, the returning discount decided again), Reserve lands before the call: status_changed, nothing written; priced again as booked: ฿900${t.label}`, async () => {
      const o = await made(n, t.d, { status: "draft" });
      const r = await threeDays(o);
      expect(r.total).toBe(thb(810));
      await reserve(o.orderId);
      const before = await seen(o.orderId);
      expect(await sendDates(o, r)).toMatchObject({ ok: false, reason: "status_changed" });
      await unchanged(o.orderId, before);
      expect(r.pricedAs).toBe("draft");

      const again = await threeDays(o);
      expect(again.pricedAs).toBe("booked");
      expect(again.total).toBe(thb(900));
      expect(await sendDates(o, again)).toMatchObject({ ok: true });
      expect(orderTotal(o.orderId)).toBe(thb(900));
      expect(took(o.orderId)).toBe("f");
    });
  }

  for (const t of twins) {
    const n = week();
    it(`priced as booked (฿900, the flag carried), Unreserve lands before the call: status_changed, nothing written; priced again as a draft: ฿810${t.label}`, async () => {
      const o = await made(n, t.d, { status: "booked" });
      const r = await threeDays(o);
      expect(r.total).toBe(thb(900));
      await unreserve(o.orderId);
      const before = await seen(o.orderId);
      expect(await sendDates(o, r)).toMatchObject({ ok: false, reason: "status_changed" });
      await unchanged(o.orderId, before);
      expect(r.pricedAs).toBe("booked");

      const again = await threeDays(o);
      expect(again.pricedAs).toBe("draft");
      expect(again.total).toBe(thb(810));
      expect(await sendDates(o, again)).toMatchObject({ ok: true });
      expect(orderTotal(o.orderId)).toBe(thb(810));
      expect(took(o.orderId)).toBe("t");
    });
  }

  {
    const n = week();
    it("priced as a draft, Hold lands before the call: status_changed, nothing written", async () => {
      const o = await made(n, 1, { status: "draft" });
      const r = await threeDays(o);
      await hold(o.orderId);
      const before = await seen(o.orderId);
      expect(await sendDates(o, r)).toMatchObject({ ok: false, reason: "status_changed" });
      await unchanged(o.orderId, before);
    });
  }

  {
    const n = week();
    it("priced as held, Confirm lands before the call (held and booked price alike): ok, ฿900 to the satang", async () => {
      const o = await made(n, 1, { status: "held" });
      const r = await threeDays(o);
      expect(r.total).toBe(thb(900));
      await confirm(o.orderId);
      const before = orderTotal(o.orderId);
      expect(await sendDates(o, r)).toMatchObject({ ok: true });
      landed(o.orderId, before, r);
      expect(orderTotal(o.orderId)).toBe(thb(900));
    });
  }

  {
    const n = week();
    it("priced as booked, another rental of the order picked up before the call (the order stays booked): ok, the same price", async () => {
      // The rental picked up starts now, on a vehicle of its own; the one
      // moved is in this case's week.
      const [now, later, who] = await Promise.all([ownBike(), ownBike(), customer(shop)]);
      const start = day(n, 1);
      const end = new Date(start.getTime() + 2 * DAY);
      const booked = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
        channel: "walk_in",
        locationId: shop.locationId,
        customerId: who,
        lines: [
          { productId: later, quantity: 1, start, end },
          { productId: now, quantity: 1, start: minutes(-30), end: minutes(24 * 60) },
        ],
        idempotencyKey: randomUUID(),
      });
      if (!booked.ok) throw new Error(JSON.stringify(booked));
      const o: Made = {
        orderId: booked.booking_id,
        rentalIds: booked.lines.flatMap((l) => l.rental_ids),
        start,
        end,
        who,
      };
      const r = await threeDays(o);
      expect(r.pricedAs).toBe("booked");
      const picked = await call("pick_up", {
        p_order_id: o.orderId,
        p_request: { rental_ids: [o.rentalIds[1]] },
      });
      expect(picked, JSON.stringify(picked)).toMatchObject({ ok: true });
      expect(statusOf(o.orderId)).toBe("booked");
      const before = orderTotal(o.orderId);
      expect(await sendDates(o, r)).toMatchObject({ ok: true });
      landed(o.orderId, before, r);
    });
  }

  for (const t of twins) {
    const n = week();
    it(`the status unchanged, a draft (the branch that moves no block): ok, ฿810 to the satang${t.label}`, async () => {
      const o = await made(n, t.d, { status: "draft" });
      const r = await threeDays(o);
      const before = orderTotal(o.orderId);
      expect(await sendDates(o, r)).toMatchObject({ ok: true });
      landed(o.orderId, before, r);
      expect(orderTotal(o.orderId)).toBe(thb(810));
      expect(took(o.orderId)).toBe("t");
    });
  }

  for (const t of twins) {
    const n = week();
    it(`the status unchanged, booked (the branch that moves the blocks): ok, ฿900 to the satang${t.label}`, async () => {
      const o = await made(n, t.d, { status: "booked" });
      const r = await threeDays(o);
      const before = orderTotal(o.orderId);
      expect(await sendDates(o, r)).toMatchObject({ ok: true });
      landed(o.orderId, before, r);
      expect(orderTotal(o.orderId)).toBe(thb(900));
      expect(took(o.orderId)).toBe("f");
    });
  }

  for (const t of twins) {
    const n = week();
    it(`paid ฿600 as a draft (a ฿210 difference priced), Reserve before the call: status_changed, nothing written; as booked: a ฿300 difference${t.label}`, async () => {
      const o = await made(n, t.d, { status: "draft", paid: thb(600) });
      const r = await threeDays(o);
      expect(r.total - r.was).toBe(thb(210));
      await reserve(o.orderId);
      const before = await seen(o.orderId);
      expect(await sendDates(o, r)).toMatchObject({ ok: false, reason: "status_changed" });
      await unchanged(o.orderId, before);

      const again = await threeDays(o);
      expect(again.total - again.was).toBe(thb(300));
      expect(await sendDates(o, again)).toMatchObject({ ok: true });
      expect(orderTotal(o.orderId)).toBe(thb(900));
    });
  }

  for (const t of twins) {
    const n = week();
    it(`paid ฿600 and booked (a ฿300 difference priced), Unreserve before the call: status_changed, nothing written${t.label}`, async () => {
      const o = await made(n, t.d, { status: "booked", paid: thb(600) });
      const r = await threeDays(o);
      expect(r.total - r.was).toBe(thb(300));
      await unreserve(o.orderId);
      const before = await seen(o.orderId);
      expect(await sendDates(o, r)).toMatchObject({ ok: false, reason: "status_changed" });
      await unchanged(o.orderId, before);
    });
  }

  {
    const n = week();
    it("A → B → A: priced as a draft, Reserve then Unreserve before the call (a draft again): ok, to the satang what a fresh draft re-price gives", async () => {
      const o = await made(n, 1, { status: "draft" });
      const r = await threeDays(o);
      await reserve(o.orderId);
      await unreserve(o.orderId);
      const fresh = await threeDays(o);
      expect(fresh.pricedAs).toBe("draft");
      expect(r.total).toBe(fresh.total);
      const before = orderTotal(o.orderId);
      expect(await sendDates(o, r)).toMatchObject({ ok: true });
      landed(o.orderId, before, fresh);
      expect(orderTotal(o.orderId)).toBe(thb(810));
    });
  }

  {
    const n = week();
    it("priced_as is required: left out, or neither draft nor booked, invalid_request with nothing written", async () => {
      const o = await made(n, 1, { status: "draft" });
      const r = await threeDays(o);
      const before = await seen(o.orderId);
      const without = {
        rentals: [
          {
            rental_id: o.rentalIds[0],
            starts_at: o.start.toISOString(),
            ends_at: new Date(o.start.getTime() + 3 * DAY).toISOString(),
          },
        ],
        replace: r.replace,
        charges: r.charges,
      };
      expect(await raised("change_rental_dates", { p_order_id: o.orderId, p_request: without })).toMatch(/^22023 /);
      for (const odd of ["held", "Draft", "", 1, null])
        expect(
          await raised("change_rental_dates", { p_order_id: o.orderId, p_request: { ...without, priced_as: odd } }),
          String(odd),
        ).toMatch(/^22023 /);
      await unchanged(o.orderId, before);
    });
  }
});

// ------------------------------------------------------------------ cancel_rental

describe("cancel_rental() checks the status it was priced under", () => {
  for (const t of twins) {
    const n = week();
    it(`two bikes on a draft, one cancelled, priced as a draft (฿540), Reserve before the call: status_changed, nothing written; as booked: ฿600${t.label}`, async () => {
      const o = await made(n, t.d, { status: "draft", bikes: 2 });
      expect(orderTotal(o.orderId)).toBe(thb(1200));
      const r = await cancelLast(o);
      expect(r.total).toBe(thb(540));
      await reserve(o.orderId);
      const before = await seen(o.orderId);
      expect(await sendCancel(o, r)).toMatchObject({ ok: false, reason: "status_changed" });
      await unchanged(o.orderId, before);
      expect(r.pricedAs).toBe("draft");

      const again = await cancelLast(o);
      expect(again.total).toBe(thb(600));
      expect(await sendCancel(o, again)).toMatchObject({ ok: true });
      expect(orderTotal(o.orderId)).toBe(thb(600));
      expect(took(o.orderId)).toBe("f");
    });
  }

  for (const t of twins) {
    const n = week();
    it(`two bikes booked, one cancelled, priced as booked (฿600), Unreserve before the call: status_changed, nothing written; as a draft: ฿540${t.label}`, async () => {
      const o = await made(n, t.d, { status: "booked", bikes: 2 });
      const r = await cancelLast(o);
      expect(r.total).toBe(thb(600));
      await unreserve(o.orderId);
      const before = await seen(o.orderId);
      expect(await sendCancel(o, r)).toMatchObject({ ok: false, reason: "status_changed" });
      await unchanged(o.orderId, before);

      const again = await cancelLast(o);
      expect(again.total).toBe(thb(540));
      expect(await sendCancel(o, again)).toMatchObject({ ok: true });
      expect(orderTotal(o.orderId)).toBe(thb(540));
    });
  }

  for (const t of twins) {
    const n = week();
    it(`two bikes held, one cancelled, priced as held (฿600), the hold runs out before the call: hold_expired, the settlement kept and nothing else written; then as a draft: ฿540${t.label}`, async () => {
      const o = await made(n, t.d, { status: "held", bikes: 2 });
      const r = await cancelLast(o);
      expect(r.total).toBe(thb(600));
      const charges = sqlValue(
        `select coalesce(json_agg(json_build_object('id', id, 'status', status, 'total', total) order by id), '[]')::text from platform.order_charges where order_id = '${o.orderId}';`,
      );
      sql(`
        update platform.orders set hold_expires_at = now() - interval '1 minute' where id = '${o.orderId}';
        update platform.reservations set hold_expires_at = now() - interval '1 minute'
          where booking_id = '${o.orderId}' and state = 'held';`);
      expect(await sendCancel(o, r)).toMatchObject({ ok: false, reason: "hold_expired" });
      // Settled: a staff order's hold ran out, so it is a draft; both rentals still on it.
      expect(statusOf(o.orderId)).toBe("draft");
      expect(
        sqlValue(`select string_agg(status, ',' order by position) from platform.rentals where order_id = '${o.orderId}';`),
      ).toBe("draft,draft");
      expect(
        sqlValue(`select count(*) from platform.audit_events where entity = 'bookings' and entity_id = '${o.orderId}' and action = 'hold_expired';`),
      ).toBe("1");
      expect(
        sqlValue(`select count(*) from platform.audit_events where entity = 'bookings' and entity_id = '${o.orderId}' and action = 'cancel_rental';`),
      ).toBe("0");
      expect(
        sqlValue(
          `select coalesce(json_agg(json_build_object('id', id, 'status', status, 'total', total) order by id), '[]')::text from platform.order_charges where order_id = '${o.orderId}';`,
        ),
      ).toBe(charges);

      const again = await cancelLast(o);
      expect(again.pricedAs).toBe("draft");
      expect(again.total).toBe(thb(540));
      expect(await sendCancel(o, again)).toMatchObject({ ok: true });
      expect(orderTotal(o.orderId)).toBe(thb(540));
    });
  }

  for (const t of twins) {
    const n = week();
    it(`the status unchanged: a draft, ฿540, and booked, ฿600, to the satang${t.label}`, async () => {
      const draft = await made(n, t.d, { status: "draft", bikes: 2 });
      const r = await cancelLast(draft);
      let before = orderTotal(draft.orderId);
      expect(await sendCancel(draft, r)).toMatchObject({ ok: true });
      landed(draft.orderId, before, r);
      expect(orderTotal(draft.orderId)).toBe(thb(540));

      const booked = await made(n, t.d, { status: "booked", bikes: 2 });
      const b = await cancelLast(booked);
      before = orderTotal(booked.orderId);
      expect(await sendCancel(booked, b)).toMatchObject({ ok: true });
      landed(booked.orderId, before, b);
      expect(orderTotal(booked.orderId)).toBe(thb(600));
    });
  }

  for (const t of twins) {
    const n = week();
    it(`with a ฿100 coupon (the branch that re-decides the coupon): priced as a draft (฿500), Reserve before the call: status_changed, the coupon's use unchanged${t.label}`, async () => {
      const code = await fixedOff(thb(100));
      const o = await made(n, t.d, { status: "draft", bikes: 2, couponCode: code });
      expect(orderTotal(o.orderId)).toBe(thb(1100));
      const r = await cancelLast(o);
      expect(r.couponAmount).toBe(String(thb(100)));
      expect(r.total).toBe(thb(500));
      await reserve(o.orderId);
      const before = await seen(o.orderId);
      expect(await sendCancel(o, r)).toMatchObject({ ok: false, reason: "status_changed" });
      await unchanged(o.orderId, before);

      // Unchanged status, the same coupon: lands.
      const again = await cancelLast(o);
      const total = orderTotal(o.orderId);
      expect(await sendCancel(o, again)).toMatchObject({ ok: true });
      landed(o.orderId, total, again);
      expect(orderTotal(o.orderId)).toBe(thb(500));
    });
  }

  {
    const n = week();
    it("paid ฿1,200 as a draft, one bike cancelled (a −฿660 credit priced), Reserve before the call: status_changed, nothing written", async () => {
      const o = await made(n, 1, { status: "draft", bikes: 2, paid: thb(1200) });
      const r = await cancelLast(o);
      expect(r.total - r.was).toBe(-thb(660));
      await reserve(o.orderId);
      const before = await seen(o.orderId);
      expect(await sendCancel(o, r)).toMatchObject({ ok: false, reason: "status_changed" });
      await unchanged(o.orderId, before);
    });
  }

  {
    const n = week();
    it("priced_as is required: a null request, one without it, or neither draft nor booked, invalid_request", async () => {
      const o = await made(n, 1, { status: "draft", bikes: 2 });
      const r = await cancelLast(o);
      const before = await seen(o.orderId);
      const rental = o.rentalIds[1];
      expect(await raised("cancel_rental", { p_order_id: o.orderId, p_rental_id: rental, p_request: null })).toMatch(/^22023 /);
      expect(await raised("cancel_rental", { p_order_id: o.orderId, p_rental_id: rental })).toMatch(/^22023 /);
      const without = { replace: r.replace, charges: r.charges };
      expect(await raised("cancel_rental", { p_order_id: o.orderId, p_rental_id: rental, p_request: without })).toMatch(/^22023 /);
      for (const odd of ["new", "BOOKED", 0])
        expect(
          await raised("cancel_rental", { p_order_id: o.orderId, p_rental_id: rental, p_request: { ...without, priced_as: odd } }),
          String(odd),
        ).toMatch(/^22023 /);
      await unchanged(o.orderId, before);
    });
  }
});

// ------------------------------------------------------------------ swap_order_coupon

describe("swap_order_coupon() checks the status it was priced under", () => {
  for (const t of twins) {
    const n = week();
    it(`a ฿50 coupon priced on a draft (the returning discount wins: ฿540, no coupon), Hold before the call: status_changed, nothing written; as held: ฿550 with the coupon${t.label}`, async () => {
      const code = await fixedOff(thb(50));
      const o = await made(n, t.d, { status: "draft" });
      const r = await couponPut(o, code);
      expect(r.total).toBe(thb(540));
      expect(r.coupon ?? null).toBeNull();
      await hold(o.orderId);
      const before = await seen(o.orderId);
      expect(await sendSwap(o, r)).toMatchObject({ ok: false, reason: "status_changed" });
      await unchanged(o.orderId, before);
      expect(r.pricedAs).toBe("draft");

      const again = await couponPut(o, code);
      expect(again.pricedAs).toBe("booked");
      expect(again.total).toBe(thb(550));
      expect(await sendSwap(o, again)).toMatchObject({ ok: true });
      expect(orderTotal(o.orderId)).toBe(thb(550));
      expect(took(o.orderId)).toBe("f");
      expect(sqlValue(`select count(*) from platform.coupon_redemptions where booking_id = '${o.orderId}' and released_at is null;`)).toBe("1");
    });
  }

  {
    const n = week();
    it("priced on a draft, Reserve before the call: not_editable as before (a booked order's coupon doesn't change), nothing written", async () => {
      const code = await fixedOff(thb(50));
      const o = await made(n, 1, { status: "draft" });
      const r = await couponPut(o, code);
      await reserve(o.orderId);
      const before = await seen(o.orderId);
      expect(await sendSwap(o, r)).toMatchObject({ ok: false, reason: "not_editable" });
      await unchanged(o.orderId, before);
    });
  }

  for (const t of twins) {
    const n = week();
    it(`the status unchanged: on a draft ฿540 (the coupon loses), on a held order ฿550 (put on), then taken off the held order: ฿600${t.label}`, async () => {
      const code = await fixedOff(thb(50));
      const draft = await made(n, t.d, { status: "draft" });
      const r = await couponPut(draft, code);
      let before = orderTotal(draft.orderId);
      expect(await sendSwap(draft, r)).toMatchObject({ ok: true });
      landed(draft.orderId, before, r);
      expect(orderTotal(draft.orderId)).toBe(thb(540));

      const held = await made(n, t.d, { status: "held" });
      const put = await couponPut(held, code);
      before = orderTotal(held.orderId);
      expect(await sendSwap(held, put)).toMatchObject({ ok: true });
      landed(held.orderId, before, put);
      expect(orderTotal(held.orderId)).toBe(thb(550));

      const off = await couponPut(held, "");
      expect(off.pricedAs).toBe("booked");
      before = orderTotal(held.orderId);
      expect(await sendSwap(held, off)).toMatchObject({ ok: true });
      landed(held.orderId, before, off);
      expect(orderTotal(held.orderId)).toBe(thb(600));
    });
  }

  {
    const n = week();
    it("paid ฿600 on a draft, a ฿50 coupon priced (the returning discount wins: a −฿60 credit), Hold before the call: status_changed, nothing written", async () => {
      const code = await fixedOff(thb(50));
      const o = await made(n, 1, { status: "draft", paid: thb(600) });
      const r = await couponPut(o, code);
      expect(r.total - r.was).toBe(-thb(60));
      await hold(o.orderId);
      const before = await seen(o.orderId);
      expect(await sendSwap(o, r)).toMatchObject({ ok: false, reason: "status_changed" });
      await unchanged(o.orderId, before);
    });
  }

  {
    const n = week();
    it("priced_as is required: left out, or neither draft nor booked, invalid_request", async () => {
      const code = await fixedOff(thb(50));
      const o = await made(n, 1, { status: "draft" });
      const r = await couponPut(o, code);
      const before = await seen(o.orderId);
      const without = { coupon: r.coupon ?? null, replace: r.replace, charges: r.charges };
      expect(await raised("swap_order_coupon", { p_order_id: o.orderId, p_request: without })).toMatch(/^22023 /);
      for (const odd of ["held", true])
        expect(
          await raised("swap_order_coupon", { p_order_id: o.orderId, p_request: { ...without, priced_as: odd } }),
          String(odd),
        ).toMatch(/^22023 /);
      await unchanged(o.orderId, before);
    });
  }
});

// ------------------------------------------------------------------ the two checks, each on its own

/**
 * A session holding `statement`'s locks at a gate (its transaction open),
 * as staff. `statement` runs first; the session then waits at the gate.
 */
async function holder(statement: string) {
  const gate = await closedGate();
  const marker = `s133-${randomUUID().slice(0, 8)}`;
  const claims = JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" });
  const session = sqlBackground(`
    begin;
    select set_config('request.jwt.claims', '${claims}', true);
    ${statement}
    ${gate.wait(marker)}
    commit;`);
  await holding(marker, session);
  return { gate, marker, session };
}

describe("the check before the locks and the check under the order's row each refuse on their own", () => {
  // Before the locks: the status changed before the call, and the order's
  // row is held by another session. The call answers status_changed while
  // that session still holds the row: it took no lock to find out. Without
  // the early check it would wait for the row (and give up after 6 s).
  const edits: [string, "dates" | "cancel" | "swap"][] = [
    ["change_rental_dates", "dates"],
    ["cancel_rental", "cancel"],
    ["swap_order_coupon", "swap"],
  ];
  for (const [fn, kind] of edits) {
    const n = week();
    it(`${fn}: before any lock (the order's row held elsewhere): status_changed at once`, async () => {
      const code = kind === "swap" ? await fixedOff(thb(50)) : "";
      const o = await made(n, 1, { status: "draft", bikes: kind === "cancel" ? 2 : 1 });
      const r =
        kind === "dates" ? await threeDays(o) : kind === "cancel" ? await cancelLast(o) : await couponPut(o, code);
      if (kind === "swap") await hold(o.orderId);
      else await reserve(o.orderId);
      const before = await seen(o.orderId);
      const h = await holder(`select 1 from platform.orders where id = '${o.orderId}' for update;`);
      const send = kind === "dates" ? sendDates : kind === "cancel" ? sendCancel : sendSwap;
      const answer = await send(o, r);
      await stillHolding(h.marker);
      await h.gate.open();
      expect((await h.session).failed).toBe("");
      expect(answer).toMatchObject({ ok: false, reason: "status_changed" });
      await unchanged(o.orderId, before);
    });
  }

  // Under the order's row: the status changes while the call waits for the
  // row, after its first read. Reserve (or Hold) runs in a session that
  // holds the order's row at a gate; the call reads "draft", waits, and
  // reads the new status under the row. Without the check under the row
  // change_rental_dates and swap_order_coupon would answer try_again (their
  // own read before the locks differs) and cancel_rental would read on.
  /** What Reserve or Hold leaves alone and the edit would write: charges, rentals' dates and status, coupon uses, the edit's audit. */
  const editRows = (orderId: string, fn: string) =>
    sqlValue(`select json_build_object(
      'charges', (select coalesce(json_agg(json_build_object('id', c.id, 'status', c.status, 'total', c.total) order by c.id), '[]')
        from platform.order_charges c where c.order_id = '${orderId}'),
      'rentals', (select json_agg(json_build_object('id', n.id, 'starts_at', n.starts_at, 'ends_at', n.ends_at, 'canceled', n.status = 'canceled') order by n.id)
        from platform.rentals n where n.order_id = '${orderId}'),
      'uses', (select coalesce(json_agg(json_build_object('id', x.id, 'amount', x.amount, 'released', x.released_at) order by x.id), '[]')
        from platform.coupon_redemptions x where x.booking_id = '${orderId}'),
      'edits', (select count(*) from platform.audit_events a where a.entity = 'bookings' and a.entity_id = '${orderId}'
        and a.action = '${fn === "change_rental_dates" ? "change_dates" : fn === "cancel_rental" ? "cancel_rental" : "swap_coupon"}')
    )::text;`);

  for (const [fn, kind] of edits) {
    const n = week();
    it(`${fn}: under the order's row (Reserve or Hold commits while the call waits): status_changed, nothing written`, async () => {
      const code = kind === "swap" ? await fixedOff(thb(50)) : "";
      const o = await made(n, 1, { status: "draft", bikes: kind === "cancel" ? 2 : 1 });
      const r =
        kind === "dates" ? await threeDays(o) : kind === "cancel" ? await cancelLast(o) : await couponPut(o, code);
      const before = editRows(o.orderId, fn);
      const change = kind === "swap" ? "hold_order" : "reserve_order";
      const h = await holder(`select platform.${change}('${shop.id}', '${o.orderId}')::text;`);
      const send = kind === "dates" ? sendDates : kind === "cancel" ? sendCancel : sendSwap;
      const pending = send(o, r);
      await seenWaitingForLock(fn);
      await h.gate.open();
      expect((await h.session).failed).toBe("");
      expect(await pending).toMatchObject({ ok: false, reason: "status_changed" });
      expect(statusOf(o.orderId)).toBe(kind === "swap" ? "new" : "booked");
      expect(editRows(o.orderId, fn)).toBe(before);
    });
  }
});
