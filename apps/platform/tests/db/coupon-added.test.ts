/**
 * Issue 303 (Mark, 18 Dec 2026): an added rental never touches the order's
 * coupon. On a held or booked order, a change that re-prices an added
 * rental's charges and not the booking charge ("additionOnly") prices the
 * addition with no coupon (plan §3.3: an addition never takes one), the
 * returning-customer discount as the booking took it, and leaves the
 * order's coupon as it is: its amount and its use untouched, whatever the
 * shop has switched since and whatever the coupon's own terms say of the
 * addition alone (Q1, option A). change_rental_dates() is sent
 * "coupon_untouched": true in place of a coupon amount (migration
 * 20270101000700); cancel_rental() is sent no coupon key.
 *
 * Also here: the addition re-priced alone keeps its kind, "addition", and
 * so asks no deposit again on a later re-price (Q2); confirmReserve() reads
 * the status the dialog was shown (item 4); the key's rules, the reverse
 * mix, and the race of an addition's change against a change of the booked
 * rental that takes the coupon off.
 *
 * The base order: A booked 3 days × ฿300 with a ฿90 coupon on every product
 * (฿810), and B added for the same 3 days at ฿900: ฿1,710. Drafts are
 * decided whole, as before (issue 122), and are pinned as they are. Each
 * block has its own vehicles and days, and every money example a twin one
 * day earlier. Amounts are THB minor units.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { additionFor, changeContext, repriceBooking, type ChangeContext, type Repriced } from "@/lib/order-changes";
import { confirmDates, confirmReserve, type ConfirmSend } from "@/lib/order-edit-confirm";
import { orderViewFrom } from "@/lib/order-view-read";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import {
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  sql,
  sqlBackground,
  sqlValue,
  type TestTenant,
  until,
} from "./helpers";
import { customer, minutes, vehicle } from "./order-status";
import { gear } from "./rental-changes";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 180_000 });

let shop: TestTenant;
const thb = (baht: number) => baht * 100;

beforeAll(async () => {
  shop = await createTenant("coupon-added", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  await settings({});
}, 120_000);
afterAll(async () => deleteTenant(shop));

/** The shop's pricing settings: returning off unless `returning` (a percentage); no deposit unless `deposit` (baht per order). */
async function settings(o: { returning?: number; coupons?: boolean; deposit?: number }) {
  const { error } = await shop.members.owner.db.rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: {
      ...(o.deposit !== undefined
        ? { deposit_mode: "fixed_per_order", deposit_amount: String(thb(o.deposit)) }
        : { deposit_mode: "none" }),
      returning_enabled: o.returning !== undefined,
      returning_percent_bp: (o.returning ?? 10) * 100,
      returning_rentals_needed: 1,
      coupons_enabled: o.coupons ?? true,
    } as never,
  });
  if (error) throw new Error(error.message);
}

// ------------------------------------------------------------------ days

/** 10:00 Bangkok on Monday 2 February 2032. */
const W0 = Date.parse("2032-02-02T03:00:00Z");
const DAY = 86_400_000;
const day = (d: number) => new Date(W0 + d * DAY);
const monthsOn = (t: Date, months: number) => {
  const x = new Date(t.getTime());
  x.setUTCMonth(x.getUTCMonth() + months);
  return x;
};
let nextSlot = 0;
/** Days of their own for one block (a month case asks for more). */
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
/** "saved", "refused <reason>", or "error <message>". */
async function callRaw(fn: string, args: Record<string, unknown>): Promise<string> {
  const { data, error } = await staff().rpc(fn as never, { p_tenant_id: shop.id, ...args } as never);
  if (error) return `error ${error.message}`;
  const a = data as unknown as Answer;
  return a.ok ? "saved" : `refused ${a.reason}`;
}
/** Every request the Confirm sends, kept. */
let sentLog: { fn: string; request: Record<string, unknown> }[] = [];
const send: ConfirmSend = async (fn, args) => {
  sentLog.push({ fn, request: (args as { p_request: Record<string, unknown> }).p_request });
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

async function ownBike(o: { units?: number; amount?: number; period?: "day" | "month" } = {}) {
  const own = await vehicle(shop, o.units ?? 2);
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: own.id,
    p_settings: { pricing_method: "per_period", price_amount: thb(o.amount ?? 300), price_period: o.period ?? "day" } as never,
  });
  if (error) throw new Error(error.message);
  return own.id;
}

type Coupon = { id: string; code: string };
type Rules = { baht?: number; percent?: number; minDays?: number; combinable?: boolean; products?: string[] };

/** A coupon for staff bookings, with these rules. */
async function coupon(r: Rules): Promise<Coupon> {
  const code = `A303${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
  const { data, error } = await owner().rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: {
      code,
      ...(r.percent !== undefined
        ? { kind: "percent", percent_bp: r.percent * 100 }
        : { kind: "fixed", amount: String(thb(r.baht ?? 90)) }),
      channels: ["staff"],
      with_returning_discount: r.combinable ?? false,
      ...(r.products ? { all_products: false, product_ids: r.products } : {}),
      ...(r.minDays ? { min_days: r.minDays } : {}),
    },
  } as never);
  if (error) throw new Error(error.message);
  return { code, id: (data as unknown as { id: string }).id };
}

async function couponNow(c: Coupon, change: Record<string, unknown>) {
  const { error } = await owner().rpc("save_coupon", { p_tenant_id: shop.id, p_coupon: { id: c.id, ...change } } as never);
  if (error) throw new Error(error.message);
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
type Made = { orderId: string; a: string; b: string[]; who: string };

/**
 * A booked for `start`–`end` (with `coupon`), then B added: `bProduct`
 * (default a ฿300-a-day bike of its own) for `bStart`–`bEnd` (default A's
 * dates), `bikes` of it (default 1).
 */
async function withAddition(o: {
  start: Date;
  end: Date;
  status: Status;
  coupon?: Coupon;
  aProduct?: string;
  bProduct?: string;
  bikes?: number;
  bStart?: Date;
  bEnd?: Date;
  who?: string;
}): Promise<Made> {
  const who = o.who ?? (await customer(shop));
  const aProduct = o.aProduct ?? (await ownBike());
  const saved = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: who,
    ...(o.coupon ? { couponCode: o.coupon.code } : {}),
    ...(o.status === "draft" ? { draft: true } : {}),
    ...(o.status === "held" ? { hold: true } : {}),
    lines: [{ productId: aProduct, quantity: 1, start: o.start, end: o.end }],
    idempotencyKey: randomUUID(),
  });
  if (!saved.ok) throw new Error(`book: ${JSON.stringify(saved)}`);
  const orderId = saved.booking_id;
  const a = sqlValue(`select id from platform.rentals where order_id = '${orderId}';`);
  const bProduct = o.bProduct ?? (await ownBike());
  const built = await additionFor(await ctxOf(orderId), shop.locationId, [
    { productId: bProduct, quantity: o.bikes ?? 1, start: o.bStart ?? o.start, end: o.bEnd ?? o.end },
  ]);
  if (!built.ok) throw new Error(`addition: ${JSON.stringify(built)}`);
  // As confirmAdd() sends it: add_to_order on a booked order, save_order on a held order or a draft.
  const fn = o.status === "booked" ? "add_to_order" : "save_order";
  const added = await call(fn, { p_order_id: orderId, p_request: { lines: built.lines, charges: [built.charge] } });
  expect(added, `${fn} ${JSON.stringify(added)}`).toMatchObject({ ok: true });
  const b = sqlValue(
    `select string_agg(id::text, ',' order by position) from platform.rentals where order_id = '${orderId}' and id <> '${a}';`,
  ).split(",");
  return { orderId, a, b, who };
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
/** The open charges billing `rentalId`: their kinds and totals added up per kind ("addition 90000"). */
const chargesOn = (orderId: string, rentalId: string) =>
  sqlValue(
    `select coalesce(string_agg(kind || ' ' || total, ',' order by kind, total), '') from (
       select c.kind, sum(c.total) as total from platform.order_charges c
       where c.order_id = '${orderId}' and c.status = 'open' and c.kind <> 'difference'
         and exists (select 1 from platform.order_lines l where l.charge_id = c.id and l.rental_id = '${rentalId}')
       group by c.kind) k;`,
  );
/** "coupon id amount", or "none". */
const couponOn = (orderId: string) =>
  sqlValue(`select coalesce(coupon_id::text || ' ' || coupon_amount, 'none') from platform.orders where id = '${orderId}';`);
const kept = (c: Coupon, baht: number) => `${c.id} ${thb(baht)}`;
const liveUses = (orderId: string) =>
  sqlValue(
    `select coalesce(string_agg(amount::text, ','), '') from platform.coupon_redemptions where booking_id = '${orderId}' and released_at is null;`,
  );
const deposits = (orderId: string) =>
  Number(sqlValue(`select coalesce(sum(deposit), 0) from platform.order_charges where order_id = '${orderId}' and status = 'open';`));
const openKinds = (orderId: string) =>
  sqlValue(
    `select string_agg(kind, ',' order by created_at, id) from platform.order_charges where order_id = '${orderId}' and status = 'open';`,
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
/** The names the order page gives the open charges, in order (order-view-read.ts). */
async function pageNames(orderId: string) {
  const answer = await staff().rpc("order_view", { p_tenant_id: shop.id, p_order_id: orderId });
  if (answer.error) throw new Error(answer.error.message);
  return orderViewFrom(answer.data as never, new Date())
    .charges.filter((c) => c.status.kind !== "void")
    .map((c) => c.name.kind)
    .sort();
}
/** Whether every open difference carries the order's charge rules at the top of its snapshot (PR 307). */
const differencesCarryRules = (orderId: string) =>
  sqlValue(
    `select coalesce(bool_and(c.snapshot -> 'charge_rules' is not null
        and c.snapshot -> 'charge_rules' = coalesce(o.charge_rules, platform_private.default_charge_rules())), true)::text
     from platform.order_charges c join platform.orders o on o.id = c.order_id
     where c.order_id = '${orderId}' and c.kind = 'difference' and c.status = 'open';`,
  );
const openDifferences = (orderId: string) =>
  Number(
    sqlValue(`select count(*) from platform.order_charges where order_id = '${orderId}' and kind = 'difference' and status = 'open';`),
  );

/** Every row an edit of the order can write, as an md5 per table, and the audit rows after `mark`. */
const auditMark = () => sqlValue(`select coalesce(max(id), 0) from platform.audit_events;`);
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
    'audit', (select count(*) from platform.audit_events a where a.tenant_id = '${shop.id}' and a.id > ${mark})
  )::text;`);
function before(orderId: string) {
  const mark = auditMark();
  const was = written(orderId, mark);
  return { same: () => expect(written(orderId, mark), "nothing written").toBe(was) };
}
/** The order's coupon use and its amount on the order, as rows (untouched by an addition's change). */
const couponRows = (orderId: string) =>
  sqlValue(`select json_build_object(
    'uses', (select md5(coalesce(string_agg(x::text, '|' order by x.id), '')) from platform.coupon_redemptions x where x.booking_id = '${orderId}'),
    'order', (select coalesce(coupon_id::text, '') || ' ' || coalesce(coupon_amount::text, '') from platform.orders where id = '${orderId}')
  )::text;`);

// ------------------------------------------------------------------ Change dates

type Dates = Map<string, { start: Date; end: Date }>;

/** The extra field the fix adds to Repriced, read without depending on it. */
const untouchedOf = (r: Repriced) => Boolean((r as { couponUntouched?: boolean }).couponUntouched);

const shownOf = (r: Repriced) => ({
  pricedAs: r.pricedAs,
  total: r.total,
  was: r.was,
  couponOff: r.couponOff ?? false,
  couponDropped: r.couponDropped ?? false,
});

/** Preview and Confirm of new dates for the rentals in `dates`, as the dialog drives them. */
async function move(orderId: string, dates: Dates) {
  const preview = await repriceBooking(await ctxOf(orderId), { dates, priceChoice: new Map() });
  if (!preview.ok) return { answer: `preview ${preview.reason}`, shown: null, total: orderTotal(orderId), coupon: couponOn(orderId), keys: [] as string[] };
  sentLog = [];
  const confirmed = await confirmDates(await ctxOf(orderId), dates, new Map(), shownOf(preview.repriced), send);
  const keys = Object.keys(sentLog[0]?.request ?? {}).filter((k) => k.startsWith("coupon")).sort();
  return {
    answer: confirmed.sent && confirmed.answer.ok ? "saved" : JSON.stringify(confirmed),
    shown: preview.repriced.total,
    total: orderTotal(orderId),
    coupon: couponOn(orderId),
    keys,
  };
}
const one = (rentalId: string, start: Date, end: Date): Dates => new Map([[rentalId, { start, end }]]);
/** Saved at `total`, with the coupon as `coupon` and B's change shown at `shown`. */
const saved = (shown: number, total: number, coupon: string) =>
  expect.objectContaining({ answer: "saved", shown, total, coupon });

/** What confirmDates() sends, built from a preview (for the SQL sessions and the key rules). */
function requestOf(r: Repriced, dates: Dates): Record<string, unknown> {
  return {
    rentals: [...dates].map(([rental_id, d]) => ({
      rental_id,
      starts_at: d.start.toISOString(),
      ends_at: d.end.toISOString(),
    })),
    replace: r.replace,
    charges: r.charges,
    ...(r.couponAmount !== undefined ? { coupon_amount: r.couponAmount } : {}),
    ...(r.couponOff ? { coupon_off: true } : {}),
    ...(r.couponKeptAsBooked ? { coupon_kept_as_booked: true } : {}),
    ...(r.couponDropped ? { coupon_dropped: true } : {}),
    ...(untouchedOf(r) ? { coupon_untouched: true } : {}),
    priced_as: r.pricedAs,
  };
}
async function previewOf(orderId: string, dates: Dates): Promise<Repriced> {
  const b = await repriceBooking(await ctxOf(orderId), { dates, priceChoice: new Map() });
  if (!b.ok) throw new Error(`preview: ${JSON.stringify(b)}`);
  return b.repriced;
}

// ------------------------------------------------------------------ cancel

/** cancel_rental() as the action sends it; what the re-price said of the coupon. */
async function cancelAt(orderId: string, rentalId: string) {
  const b = await repriceBooking(await ctxOf(orderId), { cancel: [rentalId] });
  if (!b.ok) return { answer: JSON.stringify(b), couponKey: "n/a" };
  const { replace, charges, couponAmount, pricedAs } = b.repriced;
  const answer = await call("cancel_rental", {
    p_order_id: orderId,
    p_rental_id: rentalId,
    p_request: { replace, charges, ...(couponAmount !== undefined ? { coupon_amount: couponAmount } : {}), priced_as: pricedAs },
  });
  return {
    answer: answer.ok ? "saved" : JSON.stringify(answer),
    couponKey: couponAmount === undefined ? "none sent" : `coupon_amount ${couponAmount}`,
  };
}

// ================================================================== item 1: an addition's dates

describe("item 1: an added rental's dates re-priced alone never take the order's coupon", () => {
  for (const status of ["booked", "held"] as const)
    for (const t of twins) {
      const s = slot();
      it(`A1 ${status}: A ฿810 (a ฿90 coupon on every product), B added ฿900, B moved a day: B ฿900, ฿1,710, the coupon ฿90 and its use untouched, coupon_untouched sent${t.label}`, async () => {
        const c = await coupon({ baht: 90 });
        const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status, coupon: c });
        expect(orderTotal(o.orderId)).toBe(thb(1710));
        const rows = couponRows(o.orderId);
        const moved = await move(o.orderId, one(o.b[0], day(s + t.d + 1), day(s + t.d + 4)));
        expect(moved).toEqual(saved(thb(900), thb(1710), kept(c, 90)));
        expect(moved.keys).toEqual(["coupon_untouched"]);
        expect(chargesOn(o.orderId, o.b[0])).toBe(`addition ${thb(900)}`);
        expect([couponRows(o.orderId), liveUses(o.orderId)]).toEqual([rows, String(thb(90))]);
      });
    }
  for (const t of twins) {
    const s = slot();
    it(`A2 booked and paid ฿1,710, B moved a day: ฿1,710, nothing due and no credit, the coupon kept${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await pay(o.orderId, thb(1710));
      expect(await move(o.orderId, one(o.b[0], day(s + t.d + 1), day(s + t.d + 4)))).toEqual(
        saved(thb(900), thb(1710), kept(c, 90)),
      );
      expect(await money(o.orderId)).toEqual(due(0));
      expect(liveUses(o.orderId)).toBe(String(thb(90)));
    });
  }
  for (const status of ["booked", "held"] as const)
    for (const t of twins) {
      const s = slot();
      it(`A3 ${status} and paid ฿1,710, B made 2 days (inside A's dates): B ฿600, ฿1,410, ฿300 credit, the difference carrying the order's charge rules, the coupon kept${t.label}`, async () => {
        const c = await coupon({ baht: 90 });
        const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status, coupon: c });
        await pay(o.orderId, thb(1710));
        expect(await move(o.orderId, one(o.b[0], day(s + t.d), day(s + t.d + 2)))).toEqual(
          saved(thb(600), thb(1410), kept(c, 90)),
        );
        expect(await money(o.orderId)).toEqual(credit(300));
        expect(openDifferences(o.orderId)).toBeGreaterThan(0);
        expect(differencesCarryRules(o.orderId)).toBe("true");
        expect(liveUses(o.orderId)).toBe(String(thb(90)));
      });
    }
  for (const t of twins) {
    const s = slot();
    it(`A4 booked, B made 4 days (past A's dates): B ฿1,200, ฿2,010, the coupon kept${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(await move(o.orderId, one(o.b[0], day(s + t.d), day(s + t.d + 4)))).toEqual(
        saved(thb(1200), thb(2010), kept(c, 90)),
      );
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`A5 held and paid ฿1,710, B made 4 days (past A's dates): ฿2,010, ฿300 due, the coupon kept${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status: "held", coupon: c });
      await pay(o.orderId, thb(1710));
      expect(await move(o.orderId, one(o.b[0], day(s + t.d), day(s + t.d + 4)))).toEqual(
        saved(thb(1200), thb(2010), kept(c, 90)),
      );
      expect(await money(o.orderId)).toEqual(due(300));
      expect(differencesCarryRules(o.orderId)).toBe("true");
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`A6 a 10% coupon (A ฿810), B made 4 days: B ฿1,200, ฿2,010; order_view's coupon stays ฿90 with one live use of ฿90 (not ฿120)${t.label}`, async () => {
      const c = await coupon({ percent: 10 });
      const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(orderTotal(o.orderId)).toBe(thb(1710));
      expect(await move(o.orderId, one(o.b[0], day(s + t.d), day(s + t.d + 4)))).toEqual(
        saved(thb(1200), thb(2010), kept(c, 90)),
      );
      expect((await view(o.orderId)).order.coupon_amount).toBe(thb(90));
      expect(liveUses(o.orderId)).toBe(String(thb(90)));
    });
  }
  for (const t of twins) {
    const s = slot(70);
    it(`A7 a monthly rate: A ฿6,000 a month with a ฿600 coupon (฿5,400), B a month at ฿6,000, B moved a day: B ฿6,000, ฿11,400, the coupon ฿600 kept${t.label}`, async () => {
      const [a, b] = await Promise.all([ownBike({ amount: 6000, period: "month" }), ownBike({ amount: 6000, period: "month" })]);
      const c = await coupon({ baht: 600 });
      const start = day(s + t.d);
      const o = await withAddition({ start, end: monthsOn(start, 1), status: "booked", coupon: c, aProduct: a, bProduct: b });
      expect(orderTotal(o.orderId)).toBe(thb(11400));
      const next = day(s + t.d + 1);
      expect(await move(o.orderId, one(o.b[0], next, monthsOn(next, 1)))).toEqual(saved(thb(6000), thb(11400), kept(c, 600)));
      expect(liveUses(o.orderId)).toBe(String(thb(600)));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`A8 the returning-customer branch: a returning customer, a combinable ฿90 coupon, A ฿720 (both), B added ฿810 (10% only), B moved a day: B ฿810, ฿1,530, the coupon kept${t.label}`, async () => {
      await settings({ returning: 10 });
      try {
        const who = await customer(shop);
        await returnedOnce(who);
        const c = await coupon({ baht: 90, combinable: true });
        const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c, who });
        expect(orderTotal(o.orderId)).toBe(thb(1530));
        expect(await move(o.orderId, one(o.b[0], day(s + t.d + 1), day(s + t.d + 4)))).toEqual(
          saved(thb(810), thb(1530), kept(c, 90)),
        );
      } finally {
        await settings({});
      }
    });
  }
  for (const status of ["booked", "held"] as const)
    for (const t of twins) {
      const s = slot();
      it(`A9 ${status}, an order with no coupon: B moved a day: ฿1,800, neither coupon_amount nor coupon_untouched sent (a pin that can't be red)${t.label}`, async () => {
        const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status });
        const moved = await move(o.orderId, one(o.b[0], day(s + t.d + 1), day(s + t.d + 4)));
        expect(moved).toEqual(saved(thb(900), thb(1800), "none"));
        expect(moved.keys).toEqual([]);
      });
    }
});

// ================================================================== later readers

describe("later readers after an addition's change", () => {
  for (const t of twins) {
    const s = slot();
    it(`L1: B moved a day, then A moved a day: A ฿810, ฿1,710, the coupon ฿90 with one live use; B's charge an addition, and the page names it so, never "Booking"${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect((await move(o.orderId, one(o.b[0], day(s + t.d + 1), day(s + t.d + 4)))).answer).toBe("saved");
      expect((await view(o.orderId)).order.coupon_amount).toBe(thb(90));
      expect(liveUses(o.orderId)).toBe(String(thb(90)));
      expect(await move(o.orderId, one(o.a, day(s + t.d + 1), day(s + t.d + 4)))).toEqual(
        saved(thb(810), thb(1710), kept(c, 90)),
      );
      expect(chargesOn(o.orderId, o.b[0])).toBe(`addition ${thb(900)}`);
      expect(await pageNames(o.orderId)).toEqual(["addition", "booking"]);
    });
  }
});

// ================================================================== Q2: the addition keeps its kind

describe("Q2: an addition re-priced alone stays an addition, and asks no deposit again", () => {
  for (const t of twins) {
    const s = slot();
    it(`K1: a fixed ฿3,000 deposit per order, no coupon, B's dates moved twice: ฿3,000 of deposit, not ฿6,000${t.label}`, async () => {
      await settings({ deposit: 3000 });
      try {
        const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked" });
        expect(deposits(o.orderId)).toBe(thb(3000));
        expect((await move(o.orderId, one(o.b[0], day(s + t.d + 1), day(s + t.d + 4)))).answer).toBe("saved");
        expect(deposits(o.orderId)).toBe(thb(3000));
        expect((await move(o.orderId, one(o.b[0], day(s + t.d + 2), day(s + t.d + 5)))).answer).toBe("saved");
        expect(deposits(o.orderId)).toBe(thb(3000));
      } finally {
        await settings({});
      }
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`K2: B's charge after a re-price is an addition, not a second booking charge${t.label}`, async () => {
      const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked" });
      expect((await move(o.orderId, one(o.b[0], day(s + t.d + 1), day(s + t.d + 4)))).answer).toBe("saved");
      expect(openKinds(o.orderId).split(",").sort()).toEqual(["addition", "booking"]);
      expect(chargesOn(o.orderId, o.b[0])).toBe(`addition ${thb(900)}`);
    });
  }
});

// ================================================================== item 2: Cancel

describe("item 2: cancelling an added rental alone leaves the order's coupon as it is", () => {
  for (const status of ["booked", "held"] as const)
    for (const t of twins) {
      const s = slot();
      it(`C1 ${status}: B cancelled: ฿810, the coupon ฿90 kept, its use live, no coupon key sent${t.label}`, async () => {
        const c = await coupon({ baht: 90 });
        const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status, coupon: c });
        expect(await cancelAt(o.orderId, o.b[0])).toEqual({ answer: "saved", couponKey: "none sent" });
        expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([thb(810), kept(c, 90), String(thb(90))]);
      });
    }
  for (const t of twins) {
    const s = slot();
    it(`C2 a later reader: B cancelled, then A moved a day: ฿810 with the coupon, not ฿900${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect((await cancelAt(o.orderId, o.b[0])).answer).toBe("saved");
      expect(await move(o.orderId, one(o.a, day(s + t.d + 1), day(s + t.d + 4)))).toEqual(
        saved(thb(810), thb(810), kept(c, 90)),
      );
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`C3 held and paid ฿1,710, B cancelled: ฿810, ฿900 credit, the coupon kept${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status: "held", coupon: c });
      await pay(o.orderId, thb(1710));
      expect((await cancelAt(o.orderId, o.b[0])).answer).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(810), kept(c, 90)]);
      expect(await money(o.orderId)).toEqual(credit(900));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`C4 a 10% coupon (A ฿810), B two bikes for 4 days (฿2,400), one cancelled: the other ฿1,200, ฿2,010, the coupon ฿90 (not ฿120)${t.label}`, async () => {
      const c = await coupon({ percent: 10 });
      const o = await withAddition({
        start: day(s + t.d),
        end: day(s + t.d + 3),
        status: "booked",
        coupon: c,
        bikes: 2,
        bEnd: day(s + t.d + 4),
      });
      expect(o.b).toHaveLength(2);
      expect(orderTotal(o.orderId)).toBe(thb(3210));
      expect((await cancelAt(o.orderId, o.b[0])).answer).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([thb(2010), kept(c, 90), String(thb(90))]);
    });
  }
  for (const t of twins) {
    const s = slot(70);
    it(`C5 a monthly rate: A ฿5,400 with a ฿600 coupon, B a month at ฿6,000, B cancelled: ฿5,400, the coupon kept${t.label}`, async () => {
      const [a, b] = await Promise.all([ownBike({ amount: 6000, period: "month" }), ownBike({ amount: 6000, period: "month" })]);
      const c = await coupon({ baht: 600 });
      const start = day(s + t.d);
      const o = await withAddition({ start, end: monthsOn(start, 1), status: "booked", coupon: c, aProduct: a, bProduct: b });
      expect((await cancelAt(o.orderId, o.b[0])).answer).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(5400), kept(c, 600)]);
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`C6 A itself cancelled: the coupon comes off, its use given back, B ฿900 (a pin that can't be red)${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect(await cancelAt(o.orderId, o.a)).toEqual({ answer: "saved", couponKey: "coupon_amount null" });
      expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([thb(900), "none", ""]);
    });
  }
});

// ================================================================== item 3 (Q1, option A)

describe("item 3 (Q1 A): a coupon that would refuse the addition alone is never asked", () => {
  for (const t of twins) {
    const s = slot();
    it(`D1 a coupon for 3 days or more, paid ฿1,710, B made 2 days: ฿1,410, ฿300 credit, the coupon ฿90 kept, its use live${t.label}`, async () => {
      const c = await coupon({ baht: 90, minDays: 3 });
      const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      await pay(o.orderId, thb(1710));
      expect(await move(o.orderId, one(o.b[0], day(s + t.d), day(s + t.d + 2)))).toEqual(
        saved(thb(600), thb(1410), kept(c, 90)),
      );
      expect(await money(o.orderId)).toEqual(credit(300));
      expect(liveUses(o.orderId)).toBe(String(thb(90)));
    });
  }
  const shopChanges: [string, (c: Coupon) => Promise<void>, () => Promise<void>][] = [
    ["archived", (c) => couponNow(c, { archived: true }), async () => {}],
    ['"Accept coupons" off', () => settings({ coupons: false }), () => settings({})],
  ];
  for (const [label, change, undo] of shopChanges)
    for (const t of twins) {
      const s = slot();
      it(`D2 the coupon ${label}, B moved a day: ฿1,710, the coupon ฿90 kept, its use live${t.label}`, async () => {
        const c = await coupon({ baht: 90 });
        const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
        await change(c);
        try {
          expect(await move(o.orderId, one(o.b[0], day(s + t.d + 1), day(s + t.d + 4)))).toEqual(
            saved(thb(900), thb(1710), kept(c, 90)),
          );
        } finally {
          await undo();
        }
        expect(liveUses(o.orderId)).toBe(String(thb(90)));
      });
    }
  for (const t of twins) {
    const s = slot();
    it(`D3 held and paid ฿1,710, the coupon switched off, B made 4 days: ฿2,010, ฿300 due, the coupon kept${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status: "held", coupon: c });
      await pay(o.orderId, thb(1710));
      await couponNow(c, { active: false });
      expect(await move(o.orderId, one(o.b[0], day(s + t.d), day(s + t.d + 4)))).toEqual(
        saved(thb(1200), thb(2010), kept(c, 90)),
      );
      expect(await money(o.orderId)).toEqual(due(300));
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`D4 the audit of B's change says coupon_untouched, and gives no coupon amount${t.label}`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s + t.d), end: day(s + t.d + 3), status: "booked", coupon: c });
      expect((await move(o.orderId, one(o.b[0], day(s + t.d + 1), day(s + t.d + 4)))).answer).toBe("saved");
      expect(
        sqlValue(
          `select coalesce(a.after ->> 'coupon_untouched', 'missing') || ' ' || coalesce(a.after ->> 'coupon_amount', 'none')
           from platform.audit_events a where a.tenant_id = '${shop.id}' and a.entity_id = '${o.orderId}'
             and a.action = 'change_dates' order by a.id desc limit 1;`,
        ),
      ).toBe("true none");
    });
  }
});

// ================================================================== drafts, as they are

describe("a draft is decided whole, as before (issue 122): pins that can't be red", () => {
  /** A draft A with `c`, B added, B moved a day; then Reserve or Hold. */
  async function draftThen(s: number, c: Coupon, how: "reserve" | "hold") {
    const o = await withAddition({ start: day(s), end: day(s + 3), status: "draft", coupon: c });
    const moved = await move(o.orderId, one(o.b[0], day(s + 1), day(s + 4)));
    const kinds = openKinds(o.orderId);
    const ctx = await ctxOf(o.orderId);
    const shown = await repriceBooking(ctx, { reserve: true });
    if (!shown.ok) throw new Error(JSON.stringify(shown));
    const r = shown.repriced;
    const confirmed = await confirmReserve(
      await ctxOf(o.orderId),
      how,
      { pricedAs: r.pricedAs, total: r.total, was: r.was, couponOff: r.couponOff ?? false },
      send,
    );
    return {
      moved: [moved.answer, moved.total],
      kinds,
      reserved: [confirmed.sent && confirmed.answer.ok ? "saved" : JSON.stringify(confirmed), orderTotal(o.orderId), couponOn(o.orderId)],
    };
  }
  for (const how of ["reserve", "hold"] as const)
    for (const t of twins) {
      const s = slot();
      it(`DR1 ${how}: a draft A with a ฿90 coupon, B added, B moved a day: one booking charge, ฿1,710; then ${how}: ฿1,710 with the coupon${t.label}`, async () => {
        const c = await coupon({ baht: 90 });
        expect(await draftThen(s + t.d, c, how)).toEqual({
          moved: ["saved", thb(1710)],
          kinds: "booking",
          reserved: ["saved", thb(1710), kept(c, 90)],
        });
      });
    }
  for (const how of ["reserve", "hold"] as const)
    for (const t of twins) {
      const s = slot();
      it(`DR2 ${how}: the same with a 10% coupon: the draft decided whole, ฿1,620; then ${how}: ฿1,620 with the coupon at ฿180${t.label}`, async () => {
        const c = await coupon({ percent: 10 });
        expect(await draftThen(s + t.d, c, how)).toEqual({
          moved: ["saved", thb(1620)],
          kinds: "booking",
          reserved: ["saved", thb(1620), kept(c, 180)],
        });
      });
    }
});

// ================================================================== item 4: confirmReserve

describe("item 4: confirmReserve() answers status_changed from the status the dialog was shown", () => {
  for (const how of ["reserve", "hold"] as const) {
    const s = slot();
    it(`R${how === "reserve" ? 1 : 2} ${how}: a draft whose coupon is switched off, Confirm sent as shown on a booked order: status_changed, nothing sent`, async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s), end: day(s + 3), status: "draft", coupon: c });
      await couponNow(c, { active: false });
      sentLog = [];
      const confirmed = await confirmReserve(
        await ctxOf(o.orderId),
        how,
        { pricedAs: "booked", total: thb(1710), was: thb(1710), couponOff: false },
        send,
      );
      expect(confirmed).toEqual({ sent: false, answer: { ok: false, reason: "status_changed" } });
      expect(sentLog).toEqual([]);
    });
  }
});

// ================================================================== the key's rules

describe('change_rental_dates(): "coupon_untouched"', () => {
  /** A booked order with a coupon and B added; B's preview a day later, its request with no coupon key. */
  async function bRequest(s: number, c?: Coupon) {
    const o = await withAddition({ start: day(s), end: day(s + 3), status: "booked", coupon: c ?? (await coupon({ baht: 90 })) });
    const dates = one(o.b[0], day(s + 1), day(s + 4));
    const r = await previewOf(o.orderId, dates);
    const request = requestOf(r, dates);
    delete request.coupon_amount;
    delete request.coupon_untouched;
    return { o, request };
  }
  const changed = async (orderId: string, request: Record<string, unknown>) =>
    callRaw("change_rental_dates", { p_order_id: orderId, p_request: request });

  const malformed: [string, Record<string, unknown>][] = [
    ["not true (false)", { coupon_untouched: false }],
    ['not true ("true")', { coupon_untouched: "true" }],
    ["not true (1)", { coupon_untouched: 1 }],
    ["beside coupon_amount", { coupon_untouched: true, coupon_amount: String(thb(90)) }],
    ["beside a null coupon_amount and coupon_off", { coupon_untouched: true, coupon_amount: null, coupon_off: true }],
    ["beside coupon_kept_as_booked", { coupon_untouched: true, coupon_kept_as_booked: true }],
    ["beside coupon_dropped", { coupon_untouched: true, coupon_dropped: true }],
  ];
  for (const [label, keys] of malformed) {
    const s = slot();
    it(`K-${label}: invalid_request, nothing written (a pin that can't be red)`, async () => {
      const { o, request } = await bRequest(s);
      const w = before(o.orderId);
      expect(await changed(o.orderId, { ...request, ...keys })).toBe("error invalid_request");
      w.same();
    });
  }
  {
    const s = slot();
    it("K-neither key on an order with a coupon: invalid_request, nothing written (a pin that can't be red)", async () => {
      const { o, request } = await bRequest(s);
      const w = before(o.orderId);
      expect(await changed(o.orderId, request)).toBe("error invalid_request");
      w.same();
    });
  }
  {
    const s = slot();
    it('K-with priced_as "draft": invalid_request, nothing written, before the status check would answer status_changed (a pin that can\'t be red)', async () => {
      // B's own request on a booked order (no booking charge in it), sent as
      // priced as a draft: only the key's own rule refuses it.
      const { o, request } = await bRequest(s);
      const w = before(o.orderId);
      expect(await changed(o.orderId, { ...request, priced_as: "draft", coupon_untouched: true })).toBe(
        "error invalid_request",
      );
      w.same();
    });
  }
  {
    const s = slot();
    it("K-the booking charge replaced (A's own change sent with the key, its new charge sent as an addition): invalid_request, nothing written (a pin that can't be red)", async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s), end: day(s + 3), status: "booked", coupon: c });
      const dates = one(o.a, day(s + 1), day(s + 4));
      const request = requestOf(await previewOf(o.orderId, dates), dates);
      delete request.coupon_amount;
      // No booking charge sent, so only the replaced one can refuse it.
      const charges = (request.charges as Record<string, unknown>[]).map((ch) =>
        ch.kind === "booking" ? { ...ch, kind: "addition" } : ch,
      );
      expect(charges.some((ch) => ch.kind === "addition")).toBe(true);
      const w = before(o.orderId);
      expect(await changed(o.orderId, { ...request, charges, coupon_untouched: true })).toBe("error invalid_request");
      w.same();
    });
  }
  {
    const s = slot();
    it("K-a booking charge sent (B's charge sent as kind booking): invalid_request, nothing written (a pin that can't be red)", async () => {
      const { o, request } = await bRequest(s);
      const charges = (request.charges as Record<string, unknown>[]).map((ch, i) => (i === 0 ? { ...ch, kind: "booking" } : ch));
      const w = before(o.orderId);
      expect(await changed(o.orderId, { ...request, charges, coupon_untouched: true })).toBe("error invalid_request");
      w.same();
    });
  }
  {
    const s = slot();
    it("K-on an order with no coupon: try_again, nothing written (the race's answer, never a raised invalid_request)", async () => {
      const o = await withAddition({ start: day(s), end: day(s + 3), status: "booked" });
      const dates = one(o.b[0], day(s + 1), day(s + 4));
      const request = requestOf(await previewOf(o.orderId, dates), dates);
      const w = before(o.orderId);
      expect(await changed(o.orderId, { ...request, coupon_untouched: true })).toBe("refused try_again");
      w.same();
    });
  }
  {
    const s = slot();
    it("K-saved: the coupon's use and the order's coupon amount untouched (no write), a switched-off coupon not checked", async () => {
      const c = await coupon({ baht: 90 });
      const { o, request } = await bRequest(s, c);
      await couponNow(c, { active: false });
      const rows = couponRows(o.orderId);
      const x = sqlValue(`select xmin::text from platform.coupon_redemptions where booking_id = '${o.orderId}';`);
      expect(await changed(o.orderId, { ...request, coupon_untouched: true })).toBe("saved");
      expect(couponRows(o.orderId)).toBe(rows);
      expect(sqlValue(`select xmin::text from platform.coupon_redemptions where booking_id = '${o.orderId}';`), "the use row not rewritten").toBe(x);
    });
  }
});

// ================================================================== the reverse mix

/** 20270101000600's change_rental_dates(), made change_rental_dates_0600 for one transaction. */
const PRIOR = { file: "20270101000600_platform_booked_coupon_kept_or_dropped.sql", md5: "297a8f6d74f1265b78a2d0381dd46272" };
function priorDefinition(): string {
  const text = readFileSync(join(__dirname, "..", "..", "..", "..", "supabase", "migrations", PRIOR.file), "utf8").replace(
    /\r\n/g,
    "\n",
  );
  const head = "create or replace function platform.change_rental_dates(";
  const start = text.indexOf(head);
  const statement = text.slice(start, text.indexOf("\n$function$;", start) + "\n$function$;".length);
  const body = statement.slice(statement.indexOf("as $function$") + "as $function$".length, statement.lastIndexOf("$function$"));
  expect(createHash("md5").update(body).digest("hex"), "0600's body").toBe(PRIOR.md5);
  return statement.replace(/--[^\n]*/g, "").replace(head, "create function platform.change_rental_dates_0600(");
}
const claims = () => JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" });
const jsonOf = (v: unknown) => `$req$${JSON.stringify(v)}$req$::jsonb`;

describe("the reverse mix", () => {
  {
    const s = slot();
    it("RM1: this app's coupon_untouched sent to 0600's function: invalid_request raised, nothing written", async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s), end: day(s + 3), status: "booked", coupon: c });
      const dates = one(o.b[0], day(s + 1), day(s + 4));
      const request = { ...requestOf(await previewOf(o.orderId, dates), dates), coupon_untouched: true };
      delete (request as Record<string, unknown>).coupon_amount;
      const w = before(o.orderId);
      const done = sql(
        [
          "begin;",
          priorDefinition(),
          `select set_config('request.jwt.claims', '${claims()}', true);`,
          `select platform.change_rental_dates_0600('${shop.id}', '${o.orderId}', ${jsonOf(request)});`,
          "rollback;",
        ].join("\n"),
      );
      expect(done.failed).toMatch(/ERROR:\s+invalid_request/);
      w.same();
    });
  }
  {
    const s = slot();
    it("RM2: release's request shape for B's change (its charge sent as a booking charge, a coupon amount, no key) answers alike from both functions: saved, the same total and coupon amount (a pin that can't be red)", async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s), end: day(s + 3), status: "booked", coupon: c });
      // Release's app sends B's re-priced charge as kind booking and the coupon's amount.
      const dates = one(o.b[0], day(s + 1), day(s + 4));
      const r = await previewOf(o.orderId, dates);
      const charges = (r.charges as unknown as Record<string, unknown>[]).map((ch, i) => (i === 0 ? { ...ch, kind: "booking" } : ch));
      const release: Record<string, unknown> = { ...requestOf(r, dates), charges, coupon_amount: String(thb(90)) };
      delete release.coupon_untouched;
      const prior = sql(
        [
          "begin;",
          priorDefinition(),
          `select set_config('request.jwt.claims', '${claims()}', true);`,
          `select (platform.change_rental_dates_0600('${shop.id}', '${o.orderId}', ${jsonOf(release)})) ->> 'ok';`,
          `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${o.orderId}' and status = 'open';`,
          `select coalesce(coupon_amount::text, 'none') from platform.orders where id = '${o.orderId}';`,
          "rollback;",
        ].join("\n"),
      );
      expect(prior.failed).toBe("");
      const now = sql(
        [
          "begin;",
          `select set_config('request.jwt.claims', '${claims()}', true);`,
          `select (platform.change_rental_dates('${shop.id}', '${o.orderId}', ${jsonOf(release)})) ->> 'ok';`,
          `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${o.orderId}' and status = 'open';`,
          `select coalesce(coupon_amount::text, 'none') from platform.orders where id = '${o.orderId}';`,
          "rollback;",
        ].join("\n"),
      );
      expect(now.failed).toBe("");
      const lines = (out: string) => out.split("\n").filter((l) => /^(true|false|\d+|none)$/.test(l));
      expect(lines(now.out)).toEqual(lines(prior.out));
      expect(lines(now.out)[0]).toBe("true");
    });
  }
});

// ================================================================== the race

/**
 * B's change (coupon_untouched) against A's change that takes the coupon
 * off (A made 2 days under a 3-day minimum). Each order is forced by
 * holding one call's transaction open after it has the order's row, until
 * the other is seen waiting for a lock: so both winners' branches are
 * reached on every run (#293).
 */
describe("the race: an addition's change against A's change that takes the coupon off", () => {
  async function both(s: number) {
    const c = await coupon({ baht: 90, minDays: 3 });
    const o = await withAddition({ start: day(s), end: day(s + 3), status: "booked", coupon: c });
    const aDates = one(o.a, day(s), day(s + 2));
    const bDates = one(o.b[0], day(s + 1), day(s + 4));
    const aReq = requestOf(await previewOf(o.orderId, aDates), aDates);
    const bReq = requestOf(await previewOf(o.orderId, bDates), bDates);
    expect(aReq.coupon_dropped, "A's change takes the coupon off").toBe(true);
    return { c, o, aReq, bReq };
  }
  /** `first` holds the order's row (sleeping before its commit) until `second` waits for a lock. */
  async function forced(orderId: string, first: Record<string, unknown>, second: Record<string, unknown>) {
    // Seen by what they run (a comment may not reach the server): the holder
    // sleeping a time no other session uses, the waiter calling the function
    // for this order and waiting for a lock.
    const holder = sqlBackground(`
      begin;
      select set_config('request.jwt.claims', '${claims()}', true);
      select platform.change_rental_dates('${shop.id}', '${orderId}', ${jsonOf(first)})::text;
      select pg_sleep(4.0303);
      commit;`);
    await until(
      `select 'holding' from pg_stat_activity where query like '%pg_sleep(4.0303)%' and wait_event = 'PgSleep' and pid <> pg_backend_pid();`,
      60_000,
    );
    const waiter = sqlBackground(`
      begin;
      select set_config('request.jwt.claims', '${claims()}', true);
      select platform.change_rental_dates('${shop.id}', '${orderId}', ${jsonOf(second)})::text;
      commit;`);
    const waited = await until(
      `select 'waiting' from pg_stat_activity
       where query like '%change_rental_dates%${orderId}%' and wait_event_type = 'Lock' and pid <> pg_backend_pid();`,
      60_000,
    );
    const [h, w] = await Promise.all([holder, waiter]);
    const answerOf = (out: string) => {
      const line = out.split("\n").reverse().find((l) => l.startsWith("{"));
      return line ? (JSON.parse(line) as Answer) : null;
    };
    return { waited, first: answerOf(h.out), firstFailed: h.failed, second: answerOf(w.out), secondFailed: w.failed };
  }
  {
    const s = slot();
    it("RC1 A wins: A holds the order's row; B, waiting, then finds the coupon gone: try_again, nothing of B's written; A ฿600 + B ฿900, the coupon off", async () => {
      const { o, aReq, bReq } = await both(s);
      const bWas = sqlValue(`select starts_at::text from platform.rentals where id = '${o.b[0]}';`);
      const r = await forced(o.orderId, aReq, bReq);
      expect(r.waited).toBe("waiting");
      expect([r.firstFailed, r.secondFailed]).toEqual(["", ""]);
      expect(r.first).toMatchObject({ ok: true });
      expect(r.second).toEqual({ ok: false, reason: "try_again" });
      expect(sqlValue(`select starts_at::text from platform.rentals where id = '${o.b[0]}';`)).toBe(bWas);
      expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([thb(1500), "none", ""]);
      // Sent again (re-priced: no coupon now, so no key), B's change saves.
      expect((await move(o.orderId, one(o.b[0], day(s + 1), day(s + 4)))).answer).toBe("saved");
      expect(orderTotal(o.orderId)).toBe(thb(1500));
    });
  }
  {
    const s = slot();
    it("RC2 B wins: B holds the order's row; A, waiting, then saves: B ฿900 moved, A ฿600, ฿1,500, the coupon off and its use given back", async () => {
      const { o, aReq, bReq } = await both(s);
      const r = await forced(o.orderId, bReq, aReq);
      expect(r.waited).toBe("waiting");
      expect([r.firstFailed, r.secondFailed]).toEqual(["", ""]);
      expect([r.first, r.second]).toEqual([expect.objectContaining({ ok: true }), expect.objectContaining({ ok: true })]);
      expect(sqlValue(`select starts_at = '${day(s + 1).toISOString()}'::timestamptz from platform.rentals where id = '${o.b[0]}';`)).toBe("t");
      expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([thb(1500), "none", ""]);
    });
  }
  {
    const s = slot();
    it("RC3 A landed before B's call began: B's request (coupon_untouched) answers try_again, nothing written", async () => {
      const { o, aReq, bReq } = await both(s);
      expect(await callRaw("change_rental_dates", { p_order_id: o.orderId, p_request: aReq })).toBe("saved");
      const w = before(o.orderId);
      expect(await callRaw("change_rental_dates", { p_order_id: o.orderId, p_request: bReq })).toBe("refused try_again");
      w.same();
    });
  }
});

// ================================================================== Fable round 1

// Fable's review of PR 314 (Mark, 18 Dec 2026): "coupon_untouched" is for an
// added rental's charges alone. Refused (invalid_request, nothing written):
// (1) a request whose rentals, with the extras that follow them, have a
// line on a live booking charge of the order, whatever it sends or
// replaces; (2) a charge sent with a coupon discount in its snapshot.
describe('Fable round 1: "coupon_untouched" only for an added rental\'s charges', () => {
  const changed = async (orderId: string, request: Record<string, unknown>) =>
    callRaw("change_rental_dates", { p_order_id: orderId, p_request: request });
  const rentalsOf = (dates: Dates) =>
    [...dates].map(([rental_id, d]) => ({ rental_id, starts_at: d.start.toISOString(), ends_at: d.end.toISOString() }));
  const kindOf = (chargeId: string) => sqlValue(`select kind from platform.order_charges where id = '${chargeId}';`);
  const couponDiscount = { id: "coupon_fable", source: "coupon", lines: "all", amount: String(thb(90)) };

  {
    const s = slot();
    it("F1 unpaid: A named, no charges, nothing replaced, with the key: invalid_request, nothing written", async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s), end: day(s + 3), status: "booked", coupon: c });
      const w = before(o.orderId);
      expect(
        await changed(o.orderId, {
          rentals: rentalsOf(one(o.a, day(s + 1), day(s + 4))),
          priced_as: "booked",
          coupon_untouched: true,
        }),
      ).toBe("error invalid_request");
      w.same();
    });
  }
  {
    const s = slot();
    it("F2 paid ฿1,710: A named (made 4 days), nothing replaced, one difference sent, with the key: invalid_request, nothing written", async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s), end: day(s + 3), status: "booked", coupon: c });
      await pay(o.orderId, thb(1710));
      const dates = one(o.a, day(s), day(s + 4));
      const r = await previewOf(o.orderId, dates);
      const difference = (r.charges as Record<string, unknown>[]).filter((ch) => ch.kind === "difference");
      expect(difference.length, "the preview's differences").toBeGreaterThan(0);
      const request = requestOf(r, dates);
      delete request.coupon_amount;
      const w = before(o.orderId);
      expect(
        await changed(o.orderId, { ...request, replace: [], charges: [difference[0]], coupon_untouched: true }),
      ).toBe("error invalid_request");
      w.same();
    });
  }
  {
    const s = slot(70);
    it("F3 a monthly A (2 months), B added, A moved a day: its period charge alone replaced and sent, with the key: invalid_request, nothing written", async () => {
      const c = await coupon({ baht: 600 });
      const bike = await ownBike({ amount: 6000, period: "month" });
      const start = day(s);
      const o = await withAddition({ start, end: monthsOn(start, 2), status: "booked", coupon: c, aProduct: bike, bEnd: day(s + 3) });
      const dates = one(o.a, day(s + 1), monthsOn(day(s + 1), 2));
      const r = await previewOf(o.orderId, dates);
      const replace = r.replace.filter((x) => kindOf(x.charge_id) === "period");
      const charges = (r.charges as Record<string, unknown>[]).filter((ch) => ch.kind === "period");
      expect([replace.length, charges.length], "a period charge replaced and sent").toEqual([1, 1]);
      const request = requestOf(r, dates);
      delete request.coupon_amount;
      const w = before(o.orderId);
      expect(await changed(o.orderId, { ...request, replace, charges, coupon_untouched: true })).toBe(
        "error invalid_request",
      );
      w.same();
    });
  }
  {
    const s = slot();
    it("F4 an extra that follows A (on the booking charge) named alone, with the key: invalid_request, nothing written", async () => {
      const c = await coupon({ baht: 90 });
      const helmet = await gear(shop);
      const { error } = await owner().rpc("save_product_pricing", {
        p_product_id: helmet,
        p_settings: { pricing_method: "per_period", price_amount: thb(50), price_period: "day" } as never,
      });
      if (error) throw new Error(error.message);
      const who = await customer(shop);
      const bike = await ownBike();
      const booked = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
        channel: "walk_in",
        locationId: shop.locationId,
        customerId: who,
        couponCode: c.code,
        lines: [
          { productId: bike, quantity: 1, start: day(s), end: day(s + 3) },
          { productId: helmet, quantity: 1, start: day(s), end: day(s + 3), parent: 0 },
        ],
        idempotencyKey: randomUUID(),
      });
      if (!booked.ok) throw new Error(JSON.stringify(booked));
      const extra = sqlValue(
        `select id from platform.rentals where order_id = '${booked.booking_id}' and parent_rental_id is not null;`,
      );
      expect(
        sqlValue(
          `select string_agg(c.kind, ',') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id
           where l.rental_id = '${extra}' and c.status = 'open';`,
        ),
        "the extra is on the booking charge",
      ).toBe("booking");
      const w = before(booked.booking_id);
      expect(
        await changed(booked.booking_id, {
          rentals: rentalsOf(one(extra, day(s + 1), day(s + 3))),
          priced_as: "booked",
          coupon_untouched: true,
        }),
      ).toBe("error invalid_request");
      w.same();
    });
  }
  {
    const s = slot();
    it("F5 B's charge sent with a coupon discount in its snapshot, with the key: invalid_request, nothing written", async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s), end: day(s + 3), status: "booked", coupon: c });
      const dates = one(o.b[0], day(s + 1), day(s + 4));
      const request = requestOf(await previewOf(o.orderId, dates), dates);
      expect(request.coupon_untouched).toBe(true);
      const charges = (request.charges as Record<string, unknown>[]).map((ch, i) => {
        if (i > 0) return ch;
        const snapshot = ch.snapshot as Record<string, unknown>;
        const discounts = Array.isArray(snapshot.discounts) ? snapshot.discounts : [];
        return { ...ch, snapshot: { ...snapshot, discounts: [...discounts, couponDiscount] } };
      });
      const w = before(o.orderId);
      expect(await changed(o.orderId, { ...request, charges })).toBe("error invalid_request");
      w.same();
    });
  }
  {
    const s = slot();
    it("F6 paid: B's difference sent with a coupon discount in snapshot.quote.discounts, with the key: invalid_request, nothing written", async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s), end: day(s + 3), status: "booked", coupon: c });
      await pay(o.orderId, thb(1710));
      const dates = one(o.b[0], day(s), day(s + 4));
      const request = requestOf(await previewOf(o.orderId, dates), dates);
      expect(request.coupon_untouched).toBe(true);
      let marked = 0;
      const charges = (request.charges as Record<string, unknown>[]).map((ch) => {
        const snapshot = ch.snapshot as Record<string, unknown> | undefined;
        const quote = snapshot?.quote as Record<string, unknown> | undefined;
        if (ch.kind !== "difference" || !snapshot || !quote || marked) return ch;
        marked++;
        const discounts = Array.isArray(quote.discounts) ? quote.discounts : [];
        return { ...ch, snapshot: { ...snapshot, quote: { ...quote, discounts: [...discounts, couponDiscount] } } };
      });
      expect(marked, "a difference with snapshot.quote").toBe(1);
      const w = before(o.orderId);
      expect(await changed(o.orderId, { ...request, charges })).toBe("error invalid_request");
      w.same();
    });
  }
});

// ================================================================== issue 315: one rule, five places

// Issue 315 (c), (d), (e) and Mark's Q1 (18 Dec 2026). change_rental_dates()
// refuses a charge sent with a coupon discount (an entry whose "source" is
// "coupon") in any of five places of the charge:
//   snapshot.discounts, snapshot.quote.discounts, snapshot.lines[].discounts,
//   snapshot.quote.lines[].discounts, and each sent line's snapshot.discounts
// when the request carries "coupon_untouched" (whatever the charge's kind:
// addition, period or difference), or the charge is an "addition" (key or
// not), or it is a "period" charge billing a rental that an addition sent
// beside it bills (an added rental's later month in a together request).
// invalid_request, nothing written, before any lock.
describe("issue 315: no coupon discount on an added rental's charge, in any of the five places", () => {
  const changed = async (orderId: string, request: Record<string, unknown>) =>
    callRaw("change_rental_dates", { p_order_id: orderId, p_request: request });
  const couponDiscount = { id: "coupon_315", source: "coupon", lines: "all", amount: String(thb(90)) };
  type Ch = Record<string, unknown>;
  const obj = (v: unknown): Ch => (v && typeof v === "object" && !Array.isArray(v) ? (v as Ch) : {});
  const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
  /** `put` applied to the first row (a row made when there is none). */
  const first = (rows: unknown[], put: (row: Ch) => Ch) => (rows.length ? rows.map((r, i) => (i === 0 ? put(obj(r)) : r)) : [put({})]);
  const withEntry = (holder: Ch, entry: unknown) => ({ ...holder, discounts: [...list(holder.discounts), entry] });
  const PLACES = [
    "snapshot.discounts",
    "snapshot.quote.discounts",
    "snapshot.lines[].discounts",
    "snapshot.quote.lines[].discounts",
    "a sent line's snapshot.discounts",
  ] as const;
  type Place = (typeof PLACES)[number];
  /** The charge with `entry` in one place only. */
  function put(ch: Ch, place: Place, entry: unknown = couponDiscount): Ch {
    const snapshot = obj(ch.snapshot);
    const quote = obj(snapshot.quote);
    switch (place) {
      case "snapshot.discounts":
        return { ...ch, snapshot: withEntry(snapshot, entry) };
      case "snapshot.quote.discounts":
        return { ...ch, snapshot: { ...snapshot, quote: withEntry(quote, entry) } };
      case "snapshot.lines[].discounts":
        return { ...ch, snapshot: { ...snapshot, lines: first(list(snapshot.lines), (l) => withEntry(l, entry)) } };
      case "snapshot.quote.lines[].discounts":
        return { ...ch, snapshot: { ...snapshot, quote: { ...quote, lines: first(list(quote.lines), (l) => withEntry(l, entry)) } } };
      case "a sent line's snapshot.discounts":
        return { ...ch, lines: first(list(ch.lines), (l) => ({ ...l, snapshot: withEntry(obj(l.snapshot), entry) })) };
    }
  }
  /** How many coupon entries the charge carries, by place. */
  function couponEntries(ch: Ch): Record<Place, number> {
    const n = (holder: unknown) => list(obj(holder).discounts).filter((d) => obj(d).source === "coupon").length;
    const sum = (rows: unknown, of: (row: Ch) => unknown) => list(rows).reduce((s: number, r) => s + n(of(obj(r))), 0);
    const snapshot = obj(ch.snapshot);
    const quote = obj(snapshot.quote);
    return {
      "snapshot.discounts": n(snapshot),
      "snapshot.quote.discounts": n(quote),
      "snapshot.lines[].discounts": sum(snapshot.lines, (l) => l),
      "snapshot.quote.lines[].discounts": sum(quote.lines, (l) => l),
      "a sent line's snapshot.discounts": sum(ch.lines, (l) => l.snapshot),
    };
  }
  const only = (place: Place) => Object.fromEntries(PLACES.map((p) => [p, p === place ? 1 : 0]));
  const none = Object.fromEntries(PLACES.map((p) => [p, 0]));
  /** The request with `place`'s entry put on its first charge of `kind`; that charge then carries exactly that one coupon entry. */
  function tampered(request: Record<string, unknown>, kind: string, place: Place) {
    let at = -1;
    const charges = (request.charges as Ch[]).map((ch, i) => {
      if (at >= 0 || ch.kind !== kind) return ch;
      at = i;
      return put(ch, place);
    });
    expect(at, `a ${kind} charge is sent`).toBeGreaterThanOrEqual(0);
    expect(couponEntries(charges[at]), `the entry is in ${place} only`).toEqual(only(place));
    return { ...request, charges };
  }
  /** B's own request (coupon_untouched), B moved a day; `paid` and made 4 days: a difference. */
  async function bAlone(s: number, o: { paid?: boolean } = {}) {
    const c = await coupon({ baht: 90 });
    const made = await withAddition({ start: day(s), end: day(s + 3), status: "booked", coupon: c });
    if (o.paid) await pay(made.orderId, thb(1710));
    const dates = o.paid ? one(made.b[0], day(s), day(s + 4)) : one(made.b[0], day(s + 1), day(s + 4));
    const request = requestOf(await previewOf(made.orderId, dates), dates);
    expect(request.coupon_untouched).toBe(true);
    return { made, request };
  }
  /** A monthly B (2 months) beside a daily A: B's change sends an addition and a later-month period charge. */
  async function monthlyB(s: number, percent?: number) {
    const c = await coupon(percent ? { percent } : { baht: 90 });
    const bike = await ownBike({ amount: 6000, period: "month" });
    const start = day(s);
    const made = await withAddition({ start, end: day(s + 3), status: "booked", coupon: c, bProduct: bike, bEnd: monthsOn(start, 2) });
    const bDates = one(made.b[0], day(s + 1), monthsOn(day(s + 1), 2));
    return { made, bDates };
  }
  /**
   * A together request, as the app sends one from issue 315 on: A's own
   * request (its booking charge, the coupon's amount) and B's own (its
   * addition), joined; no key.
   */
  async function joined(orderId: string, aDates: Dates, bDates: Dates): Promise<Record<string, unknown>> {
    const a = requestOf(await previewOf(orderId, aDates), aDates);
    const b = requestOf(await previewOf(orderId, bDates), bDates);
    expect([a.coupon_untouched, b.coupon_untouched], "A's request decides the coupon, B's leaves it").toEqual([undefined, true]);
    return {
      rentals: [...(a.rentals as unknown[]), ...(b.rentals as unknown[])],
      replace: [...(a.replace as unknown[]), ...(b.replace as unknown[])],
      charges: [...(a.charges as unknown[]), ...(b.charges as unknown[])],
      coupon_amount: a.coupon_amount,
      priced_as: "booked",
    };
  }
  async function together(s: number) {
    const c = await coupon({ baht: 90 });
    const made = await withAddition({ start: day(s), end: day(s + 3), status: "booked", coupon: c });
    const request = await joined(made.orderId, one(made.a, day(s + 1), day(s + 4)), one(made.b[0], day(s + 1), day(s + 4)));
    return { c, made, request };
  }

  // ---- with the key: every kind it takes (addition, period, difference)
  for (const place of ["snapshot.lines[].discounts", "a sent line's snapshot.discounts"] as const) {
    const s = slot();
    it(`(c) with the key, B's addition with a coupon discount in ${place} only: invalid_request, nothing written`, async () => {
      const { made, request } = await bAlone(s);
      const w = before(made.orderId);
      expect(await changed(made.orderId, tampered(request, "addition", place))).toBe("error invalid_request");
      w.same();
    });
  }
  {
    const s = slot();
    it("(c) with the key, paid: B's difference with a coupon discount in snapshot.quote.lines[].discounts only: invalid_request, nothing written", async () => {
      const { made, request } = await bAlone(s, { paid: true });
      const w = before(made.orderId);
      expect(await changed(made.orderId, tampered(request, "difference", "snapshot.quote.lines[].discounts"))).toBe(
        "error invalid_request",
      );
      w.same();
    });
  }
  {
    const s = slot(70);
    it("(c) with the key, a monthly B: its later-month period charge with a coupon discount on a sent line's snapshot only: invalid_request, nothing written", async () => {
      const { made, bDates } = await monthlyB(s);
      const request = requestOf(await previewOf(made.orderId, bDates), bDates);
      expect((request.charges as Ch[]).map((ch) => ch.kind), "an addition and a later month").toEqual(["addition", "period"]);
      expect(request.coupon_untouched).toBe(true);
      const w = before(made.orderId);
      expect(await changed(made.orderId, tampered(request, "period", "a sent line's snapshot.discounts"))).toBe("error invalid_request");
      w.same();
    });
  }
  {
    const s = slot();
    it("(c) the issue's smallest input, with the key: B's addition sent at ฿810, snapshot.discounts empty, a coupon discount only on the line's snapshot: invalid_request, nothing written", async () => {
      const { made, request } = await bAlone(s);
      // Every figure of ฿900 made ฿810 (the totals, the rate groups, the
      // snapshot's own totals), then the line's list price put back with a
      // ฿90 discount beside it: a charge store_charges() takes.
      const less = (v: unknown) =>
        JSON.parse(JSON.stringify(v).replaceAll(`"${thb(900)}"`, `"${thb(810)}"`).replaceAll(`:${thb(900)}`, `:${thb(810)}`)) as Ch;
      const charges = (request.charges as Ch[]).map((ch) => {
        const all = less(ch);
        const line = obj(list(all.lines)[0]);
        const cheaper = { ...all, lines: [{ ...line, list_price: String(thb(900)), discount_total: String(thb(90)) }] };
        return put(cheaper, "a sent line's snapshot.discounts");
      });
      expect(charges.map((ch) => [ch.kind, ch.total, couponEntries(ch)])).toEqual([
        ["addition", String(thb(810)), only("a sent line's snapshot.discounts")],
      ]);
      const w = before(made.orderId);
      expect(await changed(made.orderId, { ...request, charges })).toBe("error invalid_request");
      w.same();
    });
  }

  // ---- without the key: an addition in a together request
  {
    const s = slot();
    it("together, no key: the joined request is saved, ฿1,710, also with a returning-customer discount entry on B's addition (the rule is for coupon entries only) (a pin that can't be red)", async () => {
      const { c, made, request } = await together(s);
      const charges = (request.charges as Ch[]).map((ch) =>
        ch.kind === "addition" ? put(ch, "snapshot.discounts", { ...couponDiscount, id: "returning", source: "returning_customer" }) : ch,
      );
      expect((request.charges as Ch[]).map((ch) => ch.kind).sort()).toEqual(["addition", "booking"]);
      expect(await changed(made.orderId, { ...request, charges })).toBe("saved");
      expect([orderTotal(made.orderId), couponOn(made.orderId), chargesOn(made.orderId, made.b[0])]).toEqual([
        thb(1710),
        kept(c, 90),
        `addition ${thb(900)}`,
      ]);
    });
  }
  for (const place of PLACES) {
    const s = slot();
    it(`together, no key: B's addition with a coupon discount in ${place} only: invalid_request, nothing written`, async () => {
      const { made, request } = await together(s);
      const w = before(made.orderId);
      expect(await changed(made.orderId, tampered(request, "addition", place))).toBe("error invalid_request");
      w.same();
    });
  }
  {
    const s = slot(70);
    it("together, no key, a monthly B: its later-month period charge with a coupon discount in snapshot.discounts only: invalid_request, nothing written", async () => {
      const { made, bDates } = await monthlyB(s);
      const request = await joined(made.orderId, one(made.a, day(s + 1), day(s + 4)), bDates);
      expect((request.charges as Ch[]).map((ch) => ch.kind).sort()).toEqual(["addition", "booking", "period"]);
      const w = before(made.orderId);
      expect(await changed(made.orderId, tampered(request, "period", "snapshot.discounts"))).toBe("error invalid_request");
      w.same();
    });
  }
  {
    const s = slot(70);
    it("together, no key, a monthly A (2 months, a 10% coupon): A's own later-month period charge keeps its coupon discount beside B's addition: saved (a pin that can't be red)", async () => {
      const c = await coupon({ percent: 10 });
      const bike = await ownBike({ amount: 6000, period: "month" });
      const start = day(s);
      const made = await withAddition({ start, end: monthsOn(start, 2), status: "booked", coupon: c, aProduct: bike, bEnd: day(s + 3) });
      const request = await joined(
        made.orderId,
        one(made.a, day(s + 1), monthsOn(day(s + 1), 2)),
        one(made.b[0], day(s + 1), day(s + 4)),
      );
      const period = (request.charges as Ch[]).filter((ch) => ch.kind === "period");
      expect(period.length, "A's later month").toBe(1);
      expect(Object.values(couponEntries(period[0])).reduce((a, b) => a + b, 0), "it carries the coupon").toBeGreaterThan(0);
      expect(await changed(made.orderId, request)).toBe("saved");
      expect([orderTotal(made.orderId), couponOn(made.orderId)]).toEqual([thb(11700), kept(c, 1200)]);
    });
  }

  // ---- Fable's review of PR 319: the period clause compares rental indexes
  // as whole numbers, as json_whole() reads them (a JSON number, or a string
  // of digits), never as raw JSON; and place 5 on the key side.
  {
    const s = slot(70);
    it("review of PR 319, no false refusal: a monthly A (2 months at ฿6,000, a 10% coupon) whose later-month period charge has a line with \"rental\": null, beside B's addition (2 days at ฿300) with a fee line with \"rental\": null, both moved a day: saved, ฿11,400", async () => {
      const c = await coupon({ percent: 10 });
      const bike = await ownBike({ amount: 6000, period: "month" });
      const start = day(s);
      const made = await withAddition({ start, end: monthsOn(start, 2), status: "booked", coupon: c, aProduct: bike, bEnd: day(s + 2) });
      expect(orderTotal(made.orderId)).toBe(thb(11400));
      const request = await joined(
        made.orderId,
        one(made.a, day(s + 1), monthsOn(day(s + 1), 2)),
        one(made.b[0], day(s + 1), day(s + 3)),
      );
      // A ฿0 fee line on no rental: one on A's later month, one on B's addition.
      const fee = { rental: null, kind: "fee", quantity: 1, amount: "0", tax_amount: "0", deposit: "0" };
      const charges = (request.charges as Ch[]).map((ch) =>
        ch.kind === "period" || ch.kind === "addition" ? { ...ch, lines: [...list(ch.lines), fee] } : ch,
      );
      const period = charges.filter((ch) => ch.kind === "period");
      expect(period.length, "A's later month").toBe(1);
      expect(Object.values(couponEntries(period[0])).reduce((a, b) => a + b, 0), "it carries the coupon").toBeGreaterThan(0);
      const rentalsOf = (kind: string) => charges.filter((ch) => ch.kind === kind).flatMap((ch) => list(ch.lines).map((l) => obj(l).rental));
      expect([rentalsOf("period"), rentalsOf("addition")], "the two charges share no rental, only a null").toEqual([
        [0, null],
        [1, null],
      ]);
      expect(await changed(made.orderId, { ...request, charges })).toBe("saved");
      expect([orderTotal(made.orderId), couponOn(made.orderId)]).toEqual([thb(11400), kept(c, 1200)]);
    });
  }
  {
    const s = slot(70);
    it("review of PR 319, no bypass: together, no key, a monthly B whose addition lines name it as the string \"1\" and whose later-month period charge lines as the number 1, the period charge with a coupon discount: invalid_request, nothing written", async () => {
      const { made, bDates } = await monthlyB(s);
      const request = await joined(made.orderId, one(made.a, day(s + 1), day(s + 4)), bDates);
      const charges = (tampered(request, "period", "snapshot.discounts").charges as Ch[]).map((ch) =>
        ch.kind === "addition" ? { ...ch, lines: list(ch.lines).map((l) => ({ ...obj(l), rental: String(obj(l).rental) })) } : ch,
      );
      const rentalsOf = (kind: string) => charges.filter((ch) => ch.kind === kind).flatMap((ch) => list(ch.lines).map((l) => obj(l).rental));
      expect([rentalsOf("addition"), rentalsOf("period")], "one index, two spellings").toEqual([["1"], [1]]);
      const w = before(made.orderId);
      expect(await changed(made.orderId, { ...request, charges })).toBe("error invalid_request");
      w.same();
    });
  }
  {
    const s = slot(70);
    it("review of PR 319: together, no key, a monthly B named by the string \"1\" on its addition and no coupon discount anywhere on its charges: saved (the string form is one change_rental_dates() takes) (a pin that can't be red)", async () => {
      const { made, bDates } = await monthlyB(s);
      const request = await joined(made.orderId, one(made.a, day(s + 1), day(s + 4)), bDates);
      const charges = (request.charges as Ch[]).map((ch) =>
        ch.kind === "addition" ? { ...ch, lines: list(ch.lines).map((l) => ({ ...obj(l), rental: String(obj(l).rental) })) } : ch,
      );
      expect(await changed(made.orderId, { ...request, charges })).toBe("saved");
    });
  }
  {
    const s = slot();
    it("review of PR 319: with the key, paid: B's difference with a coupon discount in a sent line's snapshot.discounts only: invalid_request, nothing written", async () => {
      const { made, request } = await bAlone(s, { paid: true });
      const difference = (request.charges as Ch[]).filter((ch) => ch.kind === "difference");
      expect(difference.length, "one difference").toBe(1);
      expect(list(difference[0].lines).length, "it sends lines of its own").toBeGreaterThan(0);
      const w = before(made.orderId);
      expect(await changed(made.orderId, tampered(request, "difference", "a sent line's snapshot.discounts"))).toBe(
        "error invalid_request",
      );
      w.same();
    });
  }

  // ---- (d): rule 1 alone for the paid form
  {
    const s = slot();
    it("(d) F2's paid form with every coupon discount stripped from the difference's five places: still invalid_request, by the booking-line rule alone, nothing written (a pin that can't be red)", async () => {
      const c = await coupon({ baht: 90 });
      const o = await withAddition({ start: day(s), end: day(s + 3), status: "booked", coupon: c });
      await pay(o.orderId, thb(1710));
      const dates = one(o.a, day(s), day(s + 4));
      const r = await previewOf(o.orderId, dates);
      const difference = (r.charges as Ch[]).filter((ch) => ch.kind === "difference");
      expect(difference.length, "the preview's differences").toBeGreaterThan(0);
      expect(Object.values(couponEntries(difference[0])).reduce((a, b) => a + b, 0), "A's difference carries the coupon").toBeGreaterThan(0);
      const bare = (holder: unknown) => {
        const h = obj(holder);
        return Array.isArray(h.discounts) ? { ...h, discounts: h.discounts.filter((d) => obj(d).source !== "coupon") } : h;
      };
      const snapshot = obj(difference[0].snapshot);
      const quote = obj(snapshot.quote);
      const stripped: Ch = {
        ...difference[0],
        lines: list(difference[0].lines).map((l) => (obj(l).snapshot === undefined ? l : { ...obj(l), snapshot: bare(obj(l).snapshot) })),
        snapshot: {
          ...bare(snapshot),
          ...(Array.isArray(snapshot.lines) ? { lines: snapshot.lines.map(bare) } : {}),
          ...(snapshot.quote === undefined || snapshot.quote === null
            ? {}
            : { quote: { ...bare(quote), ...(Array.isArray(quote.lines) ? { lines: quote.lines.map(bare) } : {}) } }),
        },
      };
      expect(couponEntries(stripped), "no coupon discount left").toEqual(none);
      const request = requestOf(r, dates);
      delete request.coupon_amount;
      const w = before(o.orderId);
      expect(await changed(o.orderId, { ...request, replace: [], charges: [stripped], coupon_untouched: true })).toBe(
        "error invalid_request",
      );
      w.same();
    });
  }

  // ---- (e): an extra that follows an added rental
  /**
   * A and a helmet (A's extra, on the booking charge) booked with a ฿90
   * coupon, B added for `bFrom`..`bFrom + 3`, then the helmet made B's extra
   * by SQL: the app cannot build an extra that follows an added rental.
   */
  async function helmetUnderB(s: number, bFrom: number) {
    const c = await coupon({ baht: 90 });
    const helmet = await gear(shop);
    const { error } = await owner().rpc("save_product_pricing", {
      p_product_id: helmet,
      p_settings: { pricing_method: "per_period", price_amount: thb(50), price_period: "day" } as never,
    });
    if (error) throw new Error(error.message);
    const [aBike, bBike] = await Promise.all([ownBike(), ownBike()]);
    const booked = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
      channel: "walk_in",
      locationId: shop.locationId,
      customerId: await customer(shop),
      couponCode: c.code,
      lines: [
        { productId: aBike, quantity: 1, start: day(s), end: day(s + 3) },
        { productId: helmet, quantity: 1, start: day(s), end: day(s + 3), parent: 0 },
      ],
      idempotencyKey: randomUUID(),
    });
    if (!booked.ok) throw new Error(JSON.stringify(booked));
    const orderId = booked.booking_id;
    const extra = sqlValue(`select id from platform.rentals where order_id = '${orderId}' and parent_rental_id is not null;`);
    const built = await additionFor(await ctxOf(orderId), shop.locationId, [
      { productId: bBike, quantity: 1, start: day(bFrom), end: day(bFrom + 3) },
    ]);
    if (!built.ok) throw new Error(`addition: ${JSON.stringify(built)}`);
    expect(await call("add_to_order", { p_order_id: orderId, p_request: { lines: built.lines, charges: [built.charge] } })).toMatchObject({ ok: true });
    const b = sqlValue(`select id from platform.rentals where order_id = '${orderId}' order by position desc limit 1;`);
    sql(`update platform.rentals set parent_rental_id = '${b}' where id = '${extra}';`);
    expect(
      sqlValue(
        `select n.parent_rental_id::text || ' ' || (select string_agg(c.kind, ',') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id
           where l.rental_id = n.id and c.status = 'open') from platform.rentals n where n.id = '${extra}';`,
      ),
      "the helmet is B's extra, and on the booking charge",
    ).toBe(`${b} booking`);
    const dates = one(b, day(bFrom + 1), day(bFrom + 4));
    const request = requestOf(await previewOf(orderId, dates), dates);
    expect(request.coupon_untouched, "B's own request").toBe(true);
    return { orderId, extra, request };
  }
  {
    const s = slot();
    it("(e) an extra that FOLLOWS B (the same dates) and is on the booking charge, B named alone with the key: invalid_request, nothing written (a pin that can't be red)", async () => {
      const { orderId, request } = await helmetUnderB(s, s);
      const w = before(orderId);
      expect(await changed(orderId, request)).toBe("error invalid_request");
      w.same();
    });
  }
  {
    const s = slot();
    it("(e) the same extra with other dates than B's does not follow: B named alone with the key is saved, the extra where it was (a pin that can't be red)", async () => {
      const { orderId, extra, request } = await helmetUnderB(s, s + 1);
      const was = sqlValue(`select starts_at::text from platform.rentals where id = '${extra}';`);
      expect(await changed(orderId, request)).toBe("saved");
      expect(sqlValue(`select starts_at::text from platform.rentals where id = '${extra}';`)).toBe(was);
    });
  }
});

// ================================================================== issue 315: the reverse mix

/** 20270101000700's change_rental_dates(), made change_rental_dates_0700 for one transaction. */
const PRIOR_0700 = { file: "20270101000700_platform_added_rental_coupon_untouched.sql", md5: "39d51342e31a4171420fe12602f43dc8" };
function definition0700(): string {
  const text = readFileSync(join(__dirname, "..", "..", "..", "..", "supabase", "migrations", PRIOR_0700.file), "utf8").replace(
    /\r\n/g,
    "\n",
  );
  const head = "create or replace function platform.change_rental_dates(";
  const start = text.indexOf(head);
  const statement = text.slice(start, text.indexOf("\n$function$;", start) + "\n$function$;".length);
  const body = statement.slice(statement.indexOf("as $function$") + "as $function$".length, statement.lastIndexOf("$function$"));
  expect(createHash("md5").update(body).digest("hex"), "0700's body").toBe(PRIOR_0700.md5);
  return statement.replace(/--[^\n]*/g, "").replace(head, "create function platform.change_rental_dates_0700(");
}

describe("issue 315: the reverse mix", () => {
  const s = slot();
  it("RM3: this app's request for B with a coupon discount only on a line's snapshot, with the key, sent to 0700's function: saved (the gap 0800 closes) (a pin that can't be red)", async () => {
    const c = await coupon({ baht: 90 });
    const o = await withAddition({ start: day(s), end: day(s + 3), status: "booked", coupon: c });
    const dates = one(o.b[0], day(s + 1), day(s + 4));
    const request = requestOf(await previewOf(o.orderId, dates), dates);
    expect(request.coupon_untouched).toBe(true);
    const charges = (request.charges as Record<string, unknown>[]).map((ch, i) => {
      if (i > 0) return ch;
      const lines = (ch.lines as Record<string, unknown>[]).map((l, n) =>
        n > 0 ? l : { ...l, snapshot: { ...(l.snapshot as Record<string, unknown>), discounts: [{ id: "coupon_315", source: "coupon", lines: "all", amount: String(thb(90)) }] } },
      );
      return { ...ch, lines };
    });
    const done = sql(
      [
        "begin;",
        definition0700(),
        `select set_config('request.jwt.claims', '${claims()}', true);`,
        `select (platform.change_rental_dates_0700('${shop.id}', '${o.orderId}', ${jsonOf({ ...request, charges })})) ->> 'ok';`,
        "rollback;",
      ].join("\n"),
    );
    expect(done.failed).toBe("");
    expect(done.out.split("\n").filter((l) => /^(true|false)$/.test(l))).toEqual(["true"]);
  });
});
