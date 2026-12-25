/**
 * Issue 320, item 1 (Mark, 19 Dec 2026): Change coupon on a HELD order that
 * has an added rental prices the BOOKED PART alone with the new coupon. The
 * added part never gets the booking's coupon: it is not re-priced and not
 * sent, and its charge keeps its id, kind, price and payments. The split is
 * PR 319's (repricedParts(): repricedSet()'s closure, never by kind), so an
 * order whose charges a both-billing charge joins is one part and is priced
 * whole, as before. A draft is decided whole (issue 122). A booked order's
 * coupon can't be changed (not_editable). A held order with no booked part
 * left to price (A cancelled) is priced whole too: the coupon goes on what
 * is left and its charge becomes the booking charge, with the order's
 * deposit.
 *
 * The base order: A held 3 days × ฿300 with a 10% coupon (฿810), and B
 * added for the same 3 days at ฿900: ฿1,710. Swapped to a 20% coupon:
 * A ฿720 + B ฿900 = ฿1,620, the coupon ฿180 (before the fix the swap priced
 * the whole order: ฿1,440, the coupon ฿360). Each block has its own
 * vehicles and days. Twins sit on a rule's boundary (the coupon's first
 * pickup day, its minimum days), never a day earlier on a flat price.
 * Amounts are THB minor units.
 *
 * The request's own rule (20270101000900): swap_order_coupon() refuses a
 * coupon discount on a charge of kind "addition", and on a "period" charge
 * billing a rental that an addition sent beside it bills, as
 * change_rental_dates() does since 20270101000800.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { storedRules } from "@mango/booking/charge-rules";
import { editCharges, type SentCharge } from "@mango/booking/order-edits";
import {
  additionFor,
  changeContext,
  extensionFor,
  rentalIndexOf,
  repriceBooking,
  returnFor,
  type ChangeContext,
  type Repriced,
} from "@/lib/order-changes";
import { confirmCoupon, confirmDates, confirmReserve, type ConfirmSend } from "@/lib/order-edit-confirm";
import { readStoredCharges } from "@/lib/order-data";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sql, sqlValue, type TestTenant } from "./helpers";
import { customer, minutes, runOut, vehicle, withoutPriceCopy } from "./order-status";
import { gear } from "./rental-changes";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 180_000 });

let shop: TestTenant;
const thb = (baht: number) => baht * 100;

beforeAll(async () => {
  shop = await createTenant("coupon-swap", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  await settings({});
}, 120_000);
afterAll(async () => deleteTenant(shop));

/** The shop's pricing settings: returning off unless `returning` (a percentage); no deposit unless `deposit` (baht per order). */
async function settings(o: { returning?: number; deposit?: number }) {
  const { error } = await shop.members.owner.db.rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: {
      ...(o.deposit !== undefined
        ? { deposit_mode: "fixed_per_order", deposit_amount: String(thb(o.deposit)) }
        : { deposit_mode: "none" }),
      returning_enabled: o.returning !== undefined,
      returning_percent_bp: (o.returning ?? 10) * 100,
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
/** The shop's calendar day of a time (Bangkok has no clock change; 10:00 there is the same day in UTC). */
const dayString = (t: Date) => t.toISOString().slice(0, 10);
const monthsOn = (t: Date, months: number) => {
  const x = new Date(t.getTime());
  x.setUTCMonth(x.getUTCMonth() + months);
  return x;
};
let nextSlot = 2;
/** Days of their own for one block (a month case asks for more). */
const slot = (days = 9) => {
  const s = nextSlot;
  nextSlot += days;
  return s;
};

// ------------------------------------------------------------------ calls

const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;
type Answer = { ok: boolean; reason?: string } & Record<string, unknown>;

async function call(fn: string, args: Record<string, unknown>, db = staff()): Promise<Answer> {
  const { data, error } = await db.rpc(fn as never, { p_tenant_id: shop.id, ...args } as never);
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

async function priceOf(productId: string, baht: number, period: "day" | "month" = "day") {
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: productId,
    p_settings: { pricing_method: "per_period", price_amount: thb(baht), price_period: period } as never,
  });
  if (error) throw new Error(error.message);
}
async function ownBike(o: { amount?: number; period?: "day" | "month" } = {}) {
  const own = await vehicle(shop, 2);
  await priceOf(own.id, o.amount ?? 300, o.period ?? "day");
  return own.id;
}

type Coupon = { id: string; code: string };
type Rules = {
  baht?: number;
  percent?: number;
  minDays?: number;
  /** The least the order must come to before discounts (baht). */
  minSpend?: number;
  combinable?: boolean;
  /** The first pickup day it is for (the shop's calendar day). */
  pickupFrom?: string;
  /** Only these products (default: every product). */
  products?: string[];
};

/** A coupon for staff bookings with these rules. */
async function coupon(r: Rules): Promise<Coupon> {
  const code = `T320${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
  const { data, error } = await owner().rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: {
      code,
      ...(r.percent !== undefined
        ? { kind: "percent", percent_bp: r.percent * 100 }
        : { kind: "fixed", amount: String(thb(r.baht ?? 90)) }),
      channels: ["staff"],
      with_returning_discount: r.combinable ?? false,
      ...(r.minDays ? { min_days: r.minDays } : {}),
      ...(r.minSpend ? { min_spend: String(thb(r.minSpend)) } : {}),
      ...(r.pickupFrom ? { pickup_from: r.pickupFrom } : {}),
      ...(r.products ? { all_products: false, product_ids: r.products } : {}),
    },
  } as never);
  if (error) throw new Error(error.message);
  return { code, id: (data as unknown as { id: string }).id };
}
const ten = () => coupon({ percent: 10 });
const twenty = (r: Rules = {}) => coupon({ percent: 20, ...r });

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

async function pay(orderId: string, amount: number) {
  expect(
    await call("record_payment", {
      p_payment: { order_id: orderId, amount, method: "cash", kind: "payment", idempotency_key: randomUUID() },
    }),
    "payment",
  ).toMatchObject({ ok: true });
}

type Status = "draft" | "held" | "booked";
type Made = { orderId: string; a: string; b: string; who: string };

/**
 * A made for `start`–`end` (with `coupon`), then B added: `bProduct`
 * (default a ฿300-a-day bike of its own) for `bStart`–`bEnd` (default A's
 * dates). `paidFirst`: paid on A's charge before B is added.
 */
async function withAddition(o: {
  start: Date;
  end: Date;
  status?: Status;
  coupon?: Coupon;
  aProduct?: string;
  bProduct?: string;
  bStart?: Date;
  bEnd?: Date;
  who?: string;
  paidFirst?: number;
}): Promise<Made> {
  const status = o.status ?? "held";
  const who = o.who ?? (await customer(shop));
  const aProduct = o.aProduct ?? (await ownBike());
  const saved = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: who,
    ...(o.coupon ? { couponCode: o.coupon.code } : {}),
    ...(status === "draft" ? { draft: true } : {}),
    ...(status === "held" ? { hold: true } : {}),
    lines: [{ productId: aProduct, quantity: 1, start: o.start, end: o.end }],
    idempotencyKey: randomUUID(),
  });
  if (!saved.ok) throw new Error(`book: ${JSON.stringify(saved)}`);
  const orderId = saved.booking_id;
  const a = sqlValue(`select id from platform.rentals where order_id = '${orderId}';`);
  if (o.paidFirst !== undefined) await pay(orderId, o.paidFirst);
  const bProduct = o.bProduct ?? (await ownBike());
  const b = (await add(orderId, status, [{ productId: bProduct, quantity: 1, start: o.bStart ?? o.start, end: o.bEnd ?? o.end }]))[0];
  return { orderId, a, b, who };
}

/** Add products as confirmAdd() sends them: add_to_order on a booked order, save_order on a held order or a draft. The new rentals, by position. */
async function add(orderId: string, status: Status, lines: { productId: string; quantity: number; start: Date; end: Date }[]) {
  const had = sqlValue(`select coalesce(string_agg(id::text, ','), '') from platform.rentals where order_id = '${orderId}';`).split(",");
  const built = await additionFor(await ctxOf(orderId), shop.locationId, lines);
  if (!built.ok) throw new Error(`addition: ${JSON.stringify(built)}`);
  const fn = status === "booked" ? "add_to_order" : "save_order";
  const added = await call(fn, { p_order_id: orderId, p_request: { lines: built.lines, charges: [built.charge] } });
  expect(added, `${fn} ${JSON.stringify(added)}`).toMatchObject({ ok: true });
  return sqlValue(
    `select string_agg(id::text, ',' order by position) from platform.rentals where order_id = '${orderId}';`,
  )
    .split(",")
    .filter((id) => !had.includes(id));
}

/** The base order: A held 3 days with a 10% coupon (฿810), B added (฿900): ฿1,710. */
async function base(s: number, o: { status?: Status; paidFirst?: number } = {}) {
  const c = await ten();
  const made = await withAddition({ start: day(s), end: day(s + 3), coupon: c, ...o });
  if ((o.status ?? "held") !== "draft") expect(orderTotal(made.orderId), "the base order").toBe(thb(1710));
  return { c, ...made };
}

// ------------------------------------------------------------------ reads

const statusOf = (orderId: string) => sqlValue(`select status from platform.orders where id = '${orderId}';`);
const orderTotal = (orderId: string) =>
  Number(
    sqlValue(`select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status = 'open';`),
  );
/** The open charges billing `rentalId`, differences apart: their kinds and totals added up per kind ("addition 90000"). */
const chargesOn = (orderId: string, rentalId: string) =>
  sqlValue(
    `select coalesce(string_agg(kind || ' ' || total, ',' order by kind, total), '') from (
       select c.kind, sum(c.total) as total from platform.order_charges c
       where c.order_id = '${orderId}' and c.status = 'open' and c.kind <> 'difference'
         and exists (select 1 from platform.order_lines l where l.charge_id = c.id and l.rental_id = '${rentalId}')
       group by c.kind) k;`,
  );
/**
 * Every charge billing `rentalId`, open or void, differences apart, as a
 * row each: its id, kind, status, total and its snapshot's md5. The same
 * before and after: the charges were not touched (not voided, not issued
 * again, not re-priced).
 */
const rowsOn = (orderId: string, rentalId: string) =>
  sqlValue(
    `select coalesce(string_agg(c.id || ' ' || c.kind || ' ' || c.status || ' ' || c.total || ' ' || md5(c.snapshot::text), ',' order by c.id), '')
     from platform.order_charges c
     where c.order_id = '${orderId}' and c.kind <> 'difference'
       and exists (select 1 from platform.order_lines l where l.charge_id = c.id and l.rental_id = '${rentalId}');`,
  );
/** "coupon id amount", or "none". */
const couponOn = (orderId: string) =>
  sqlValue(`select coalesce(coupon_id::text || ' ' || coupon_amount, 'none') from platform.orders where id = '${orderId}';`);
const kept = (c: Coupon, baht: number) => `${c.id} ${thb(baht)}`;
/** What is allocated to the open charges billing `rentalId`, differences apart. */
const paidOn = (orderId: string, rentalId: string) =>
  Number(
    sqlValue(
      `select coalesce(sum(p.amount), 0) from platform.payment_allocations p join platform.order_charges c on c.id = p.charge_id
       where c.order_id = '${orderId}' and c.status = 'open' and c.kind <> 'difference'
         and exists (select 1 from platform.order_lines l where l.charge_id = c.id and l.rental_id = '${rentalId}');`,
    ),
  );
/** The order's live uses: "coupon id amount" each. */
const liveUses = (orderId: string) =>
  sqlValue(
    `select coalesce(string_agg(coupon_id::text || ' ' || amount, ','), '') from platform.coupon_redemptions where booking_id = '${orderId}' and released_at is null;`,
  );
const deposits = (orderId: string) =>
  Number(sqlValue(`select coalesce(sum(deposit), 0) from platform.order_charges where order_id = '${orderId}' and status = 'open';`));
/** The open charges' kinds, sorted ("addition,booking"). */
const openKinds = (orderId: string) =>
  sqlValue(`select string_agg(kind, ',' order by kind) from platform.order_charges where order_id = '${orderId}' and status = 'open';`);
async function money(orderId: string) {
  const answer = await staff().rpc("order_view", { p_tenant_id: shop.id, p_order_id: orderId });
  if (answer.error) throw new Error(answer.error.message);
  const m = (answer.data as unknown as { money: { balance: number; credit: number } }).money;
  return { balance: m.balance, credit: m.credit };
}
const due = (baht: number) => ({ balance: thb(baht), credit: 0 });
const credit = (baht: number) => ({ balance: -thb(baht), credit: thb(baht) });
/** The open differences, oldest first: each one's total and whether it bills A, and B ("-9000 A", "-27000 A+B"). */
const differences = (o: Made) =>
  sqlValue(
    `select coalesce(string_agg(c.total || ' ' || concat_ws('+',
        case when exists (select 1 from platform.order_lines l where l.charge_id = c.id and l.rental_id = '${o.a}') then 'A' end,
        case when exists (select 1 from platform.order_lines l where l.charge_id = c.id and l.rental_id = '${o.b}') then 'B' end),
      ',' order by c.created_at, c.id), '')
     from platform.order_charges c where c.order_id = '${o.orderId}' and c.kind = 'difference' and c.status = 'open';`,
  );
/** The newest swap_coupon audit row of the order: "to amount". */
const swapAudit = (orderId: string) =>
  sqlValue(
    `select coalesce((select (a.after ->> 'to') || ' ' || coalesce(a.after ->> 'amount', 'none') from platform.audit_events a
       where a.tenant_id = '${shop.id}' and a.action = 'swap_coupon' and a.entity_id = '${orderId}' order by a.id desc limit 1), 'no row');`,
  );

/** Every row an edit of the order can write, as an md5 per table, and the audit rows after `mark`. */
const auditMark = () => sqlValue(`select coalesce(max(id), 0) from platform.audit_events;`);
const written = (orderId: string, mark: string) =>
  sqlValue(`select json_build_object(
    'orders', (select md5(coalesce(string_agg(o::text, '|' order by o.id), '')) from platform.orders o where o.id = '${orderId}'),
    'rentals', (select md5(coalesce(string_agg(n::text, '|' order by n.id), '')) from platform.rentals n where n.order_id = '${orderId}'),
    'reservations', (select md5(coalesce(string_agg(r::text, '|' order by r.id), '')) from platform.reservations r where r.booking_id = '${orderId}'),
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

// ------------------------------------------------------------------ Change coupon

type Ch = Record<string, unknown>;
const shownOf = (r: Repriced) => ({ pricedAs: r.pricedAs, total: r.total, was: r.was, applied: Boolean(r.coupon) });
/** "booking 72000" for each charge sent, sorted. */
const sentCharges = (request: Record<string, unknown> | null) =>
  ((request?.charges ?? []) as { kind: string; total: string }[]).map((ch) => `${ch.kind} ${ch.total}`).sort();
const replaced = (request: Record<string, unknown> | null) =>
  ((request?.replace ?? []) as { charge_id: string }[]).map((r) => r.charge_id).sort();
const chargeIds = (orderId: string, rentalId: string) =>
  sqlValue(
    `select coalesce(string_agg(c.id::text, ',' order by c.id), '') from platform.order_charges c
     where c.order_id = '${orderId}' and c.status = 'open' and c.kind <> 'difference'
       and exists (select 1 from platform.order_lines l where l.charge_id = c.id and l.rental_id = '${rentalId}');`,
  )
    .split(",")
    .filter(Boolean);

/**
 * Change coupon as the dialog drives it: the preview, then Confirm with
 * what the preview showed. `code` empty: the coupon removed.
 */
async function swap(orderId: string, code: string) {
  const preview = await repriceBooking(await ctxOf(orderId), { couponCode: code });
  if (!preview.ok)
    return { answer: `preview ${preview.reason}`, was: null, shown: null, applied: null, total: orderTotal(orderId), coupon: couponOn(orderId), request: null };
  const r = preview.repriced;
  sentLog = [];
  const confirmed = await confirmCoupon(await ctxOf(orderId), code, shownOf(r), send);
  const request = sentLog[0]?.request ?? null;
  const answer = confirmed.sent && confirmed.answer.ok ? "saved" : JSON.stringify(confirmed);
  // Every successful swap sends the coupon, an object or null (never left out).
  if (answer === "saved") {
    expect(request && "coupon" in request, "the coupon key is sent").toBe(true);
    expect(request?.coupon, "the coupon sent is the preview's").toEqual(r.coupon ?? null);
  }
  return { answer, was: r.was, shown: r.total, applied: Boolean(r.coupon), total: orderTotal(orderId), coupon: couponOn(orderId), request };
}
/** The dialog showed Was `was` and Now `now` for the whole order, and the order was saved at `now` with `coupon`. */
const swapped = (was: number, now: number, coupon: string) =>
  expect.objectContaining({ answer: "saved", was: thb(was), shown: thb(now), total: thb(now), coupon });
const sent = (c: Coupon, baht: number) => ({ coupon_id: c.id, amount: String(thb(baht)) });

async function previewSwap(orderId: string, code: string): Promise<Repriced> {
  const b = await repriceBooking(await ctxOf(orderId), { couponCode: code });
  if (!b.ok) throw new Error(`preview: ${JSON.stringify(b)}`);
  return b.repriced;
}
const requestOf = (r: Repriced): Record<string, unknown> => ({
  coupon: r.coupon ?? null,
  replace: r.replace,
  charges: r.charges,
  priced_as: r.pricedAs,
});

type Dates = Map<string, { start: Date; end: Date }>;
const dates = (...moved: [string, Date, Date][]): Dates => new Map(moved.map(([id, start, end]) => [id, { start, end }]));
/** Change dates as the dialog drives it. */
async function move(orderId: string, moved: Dates) {
  const preview = await repriceBooking(await ctxOf(orderId), { dates: moved, priceChoice: new Map() });
  if (!preview.ok) return { answer: `preview ${preview.reason}`, total: orderTotal(orderId), coupon: couponOn(orderId), keys: [] as string[] };
  const r = preview.repriced;
  sentLog = [];
  const confirmed = await confirmDates(
    await ctxOf(orderId),
    moved,
    new Map(),
    { pricedAs: r.pricedAs, total: r.total, was: r.was, couponOff: r.couponOff ?? false, couponDropped: r.couponDropped ?? false },
    send,
  );
  return {
    answer: confirmed.sent && confirmed.answer.ok ? "saved" : JSON.stringify(confirmed),
    total: orderTotal(orderId),
    coupon: couponOn(orderId),
    keys: Object.keys(sentLog[0]?.request ?? {}).filter((k) => k.startsWith("coupon")).sort(),
  };
}
/** cancel_rental() as the action sends it. */
async function cancelAt(orderId: string, rentalId: string) {
  const b = await repriceBooking(await ctxOf(orderId), { cancel: [rentalId] });
  if (!b.ok) return JSON.stringify(b);
  const { replace, charges, couponAmount, pricedAs } = b.repriced;
  const answer = await call("cancel_rental", {
    p_order_id: orderId,
    p_rental_id: rentalId,
    p_request: { replace, charges, ...(couponAmount !== undefined ? { coupon_amount: couponAmount } : {}), priced_as: pricedAs },
  });
  return answer.ok ? "saved" : JSON.stringify(answer);
}

// ================================================================== the booked part alone

describe("a held order with an added rental: the new coupon prices the booked part alone", () => {
  {
    const s = slot();
    it("H1 a 10% coupon swapped for 20%: Was ฿1,710, Now ฿1,620: A ฿720, the coupon ฿180 (its use and the audit ฿180, not ฿360); B not sent, its charge the same row (not ฿1,440)", async () => {
      const o = await base(s);
      const n = await twenty();
      const [aCharge, bRows] = [chargeIds(o.orderId, o.a), rowsOn(o.orderId, o.b)];
      const done = await swap(o.orderId, n.code);
      expect(done).toEqual(swapped(1710, 1620, kept(n, 180)));
      expect(done.applied).toBe(true);
      // The request: A's charge alone replaced, one booking charge, the coupon on it.
      expect([done.request?.coupon, replaced(done.request), sentCharges(done.request)]).toEqual([sent(n, 180), aCharge, [`booking ${thb(720)}`]]);
      expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b), openKinds(o.orderId)]).toEqual([
        `booking ${thb(720)}`,
        `addition ${thb(900)}`,
        "addition,booking",
      ]);
      expect(rowsOn(o.orderId, o.b), "B's charge is the same row").toBe(bRows);
      expect([liveUses(o.orderId), swapAudit(o.orderId)]).toEqual([kept(n, 180), kept(n, 180)]);
      expect(await money(o.orderId)).toEqual(due(1620));
    });
  }
  {
    const s = slot();
    it("H2 A paid ฿810: A's charge kept beside a −฿90 difference billing A alone, the ฿90 credit set against B: ฿810 due (not ฿630)", async () => {
      const o = await base(s, { paidFirst: thb(810) });
      const n = await twenty();
      const bRows = rowsOn(o.orderId, o.b);
      const done = await swap(o.orderId, n.code);
      expect(done).toEqual(swapped(1710, 1620, kept(n, 180)));
      expect([replaced(done.request), sentCharges(done.request)]).toEqual([chargeIds(o.orderId, o.a), [`difference ${-thb(90)}`]]);
      expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b), differences(o)]).toEqual([
        `booking ${thb(810)}`,
        `addition ${thb(900)}`,
        `${-thb(90)} A`,
      ]);
      expect(rowsOn(o.orderId, o.b), "B's charge is the same row").toBe(bRows);
      expect(await money(o.orderId)).toEqual(due(810));
      expect(liveUses(o.orderId)).toBe(kept(n, 180));
    });
  }
  {
    const s = slot();
    it("H3 B paid ฿900, A unpaid: A's charge issued again at ฿720, B's charge and its payment as they were: ฿720 due (not ฿540)", async () => {
      const o = await base(s);
      // A's charge issued again by a change of its own, so that B's is the
      // older open charge and takes the payment.
      expect((await move(o.orderId, dates([o.a, day(s + 1), day(s + 4)]))).answer).toBe("saved");
      await pay(o.orderId, thb(900));
      const n = await twenty();
      const bRows = rowsOn(o.orderId, o.b);
      const done = await swap(o.orderId, n.code);
      expect(done).toEqual(swapped(1710, 1620, kept(n, 180)));
      expect(sentCharges(done.request)).toEqual([`booking ${thb(720)}`]);
      expect([chargesOn(o.orderId, o.a), differences(o), rowsOn(o.orderId, o.b)]).toEqual([`booking ${thb(720)}`, "", bRows]);
      expect(await money(o.orderId)).toEqual(due(720));
    });
  }
  {
    const s = slot();
    it("H4 paid ฿1,710: one −฿90 difference billing A alone, ฿90 credit (not −฿270 billing A and B)", async () => {
      const o = await base(s);
      await pay(o.orderId, thb(1710));
      const n = await twenty();
      const done = await swap(o.orderId, n.code);
      expect(done).toEqual(swapped(1710, 1620, kept(n, 180)));
      expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b), differences(o)]).toEqual([
        `booking ${thb(810)}`,
        `addition ${thb(900)}`,
        `${-thb(90)} A`,
      ]);
      expect(await money(o.orderId)).toEqual(credit(90));
    });
  }
  {
    const s = slot();
    it("H5 the order's own 10% code entered again: ฿1,710 as it was, the coupon ฿90 (not ฿1,620 with ฿180)", async () => {
      const o = await base(s);
      const bRows = rowsOn(o.orderId, o.b);
      const done = await swap(o.orderId, o.c.code);
      expect(done).toEqual(swapped(1710, 1710, kept(o.c, 90)));
      expect([done.request?.coupon, sentCharges(done.request), rowsOn(o.orderId, o.b)]).toEqual([sent(o.c, 90), [`booking ${thb(810)}`], bRows]);
      expect(liveUses(o.orderId)).toBe(kept(o.c, 90));
    });
  }
  {
    const s = slot();
    it("H6 swapped for a fixed ฿1,000 coupon, larger than A's own ฿900: A's booking charge ฿0, the coupon ฿900, B ฿900: ฿900 (not ฿800)", async () => {
      const o = await base(s);
      const n = await coupon({ baht: 1000 });
      const done = await swap(o.orderId, n.code);
      expect(done).toEqual(swapped(1710, 900, kept(n, 900)));
      expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b), liveUses(o.orderId)]).toEqual([
        "booking 0",
        `addition ${thb(900)}`,
        kept(n, 900),
      ]);
    });
  }
  {
    const s = slot();
    it("H7 the coupon removed: Was ฿1,710, Now ฿1,800: A ฿900, the coupon sent as null, B's charge the same row (not issued again inside one booking charge)", async () => {
      const o = await base(s);
      const bRows = rowsOn(o.orderId, o.b);
      const done = await swap(o.orderId, "");
      expect(done).toEqual(swapped(1710, 1800, "none"));
      expect([done.applied, done.request?.coupon, sentCharges(done.request)]).toEqual([false, null, [`booking ${thb(900)}`]]);
      expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b), rowsOn(o.orderId, o.b), liveUses(o.orderId)]).toEqual([
        `booking ${thb(900)}`,
        `addition ${thb(900)}`,
        bRows,
        "",
      ]);
    });
  }
  {
    const s = slot();
    it("H8 paid ฿1,710, the coupon removed: one +฿90 difference billing A alone, ฿90 due (not one billing A and B)", async () => {
      const o = await base(s);
      await pay(o.orderId, thb(1710));
      const done = await swap(o.orderId, "");
      expect(done).toEqual(swapped(1710, 1800, "none"));
      expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b), differences(o)]).toEqual([
        `booking ${thb(810)}`,
        `addition ${thb(900)}`,
        `${thb(90)} A`,
      ]);
      expect(await money(o.orderId)).toEqual(due(90));
    });
  }
  {
    const s = slot();
    it("H9 a booked part that comes to ฿0 (a returning customer's 100% off A; B added at ฿900 while that discount was off), a 20% code that combines: it takes nothing: saved with no coupon, shown as not applied, ฿900 (not B re-priced to ฿0 with it)", async () => {
      const who = await customer(shop);
      await returnedOnce(who);
      await settings({ returning: 100 });
      try {
        const held = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
          channel: "walk_in",
          locationId: shop.locationId,
          customerId: who,
          hold: true,
          lines: [{ productId: await ownBike(), quantity: 1, start: day(s), end: day(s + 3) }],
          idempotencyKey: randomUUID(),
        });
        if (!held.ok) throw new Error(JSON.stringify(held));
        const orderId = held.booking_id;
        const a = sqlValue(`select id from platform.rentals where order_id = '${orderId}';`);
        expect(chargesOn(orderId, a)).toBe("booking 0");
        await settings({});
        const [b] = await add(orderId, "held", [{ productId: await ownBike(), quantity: 1, start: day(s), end: day(s + 3) }]);
        await settings({ returning: 100 });
        expect([orderTotal(orderId), chargesOn(orderId, b)]).toEqual([thb(900), `addition ${thb(900)}`]);
        const n = await twenty({ combinable: true });
        const bRows = rowsOn(orderId, b);
        const done = await swap(orderId, n.code);
        expect(done).toEqual(swapped(900, 900, "none"));
        expect([done.applied, done.request?.coupon, chargesOn(orderId, a), rowsOn(orderId, b), liveUses(orderId)]).toEqual([
          false,
          null,
          "booking 0",
          bRows,
          "",
        ]);
      } finally {
        await settings({});
      }
    });
  }
  {
    const s = slot();
    it("H10 a ฿50-a-day helmet added to the order later is an added part too: A ฿720, the helmet ฿150 with no coupon: ฿870, the coupon ฿180 (not ฿840 with ฿210)", async () => {
      const c = await ten();
      const helmet = await gear(shop);
      await priceOf(helmet, 50);
      const who = await customer(shop);
      const held = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
        channel: "walk_in",
        locationId: shop.locationId,
        customerId: who,
        couponCode: c.code,
        hold: true,
        lines: [{ productId: await ownBike(), quantity: 1, start: day(s), end: day(s + 3) }],
        idempotencyKey: randomUUID(),
      });
      if (!held.ok) throw new Error(JSON.stringify(held));
      const orderId = held.booking_id;
      const a = sqlValue(`select id from platform.rentals where order_id = '${orderId}';`);
      const [h] = await add(orderId, "held", [{ productId: helmet, quantity: 1, start: day(s), end: day(s + 3) }]);
      expect(orderTotal(orderId)).toBe(thb(960));
      const n = await twenty();
      const hRows = rowsOn(orderId, h);
      const done = await swap(orderId, n.code);
      expect(done).toEqual(swapped(960, 870, kept(n, 180)));
      expect([chargesOn(orderId, a), chargesOn(orderId, h), rowsOn(orderId, h)]).toEqual([`booking ${thb(720)}`, `addition ${thb(150)}`, hRows]);
    });
  }
  {
    const s = slot();
    it("H11 a returning customer (10% off), a 20% coupon that combines: A ฿900 − ฿90 − 20% of ฿810 = ฿648, B ฿810 as added: ฿1,458, the coupon ฿162 (not ฿1,296)", async () => {
      await settings({ returning: 10 });
      try {
        const who = await customer(shop);
        await returnedOnce(who);
        const o = await withAddition({ start: day(s), end: day(s + 3), who });
        expect([orderTotal(o.orderId), chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b)]).toEqual([
          thb(1620),
          `booking ${thb(810)}`,
          `addition ${thb(810)}`,
        ]);
        const n = await twenty({ combinable: true });
        const bRows = rowsOn(o.orderId, o.b);
        const done = await swap(o.orderId, n.code);
        expect(chargesOn(o.orderId, o.a), "A with both discounts").toBe(`booking ${thb(648)}`);
        expect(done).toEqual(swapped(1620, 1458, kept(n, 162)));
        expect([chargesOn(o.orderId, o.b), rowsOn(o.orderId, o.b)]).toEqual([`addition ${thb(810)}`, bRows]);
      } finally {
        await settings({});
      }
    });
  }
  {
    const s = slot(70);
    it("H12 a monthly A (2 months at ฿6,000, 10%: ฿10,800) billed in a booking charge and a later month, B added 3 days ฿900: swapped for 20%: A ฿9,600 in two charges, each with the coupon, B as it was: ฿10,500, the coupon ฿2,400 (not ฿10,320)", async () => {
      const c = await ten();
      const monthly = await ownBike({ amount: 6000, period: "month" });
      const o = await withAddition({ start: day(s), end: monthsOn(day(s), 2), coupon: c, aProduct: monthly, bEnd: day(s + 3) });
      expect(orderTotal(o.orderId)).toBe(thb(11_700));
      const n = await twenty();
      const bRows = rowsOn(o.orderId, o.b);
      const done = await swap(o.orderId, n.code);
      expect(done).toEqual(swapped(11_700, 10_500, kept(n, 2400)));
      expect(sentCharges(done.request)).toEqual([`booking ${thb(4800)}`, `period ${thb(4800)}`]);
      expect([chargesOn(o.orderId, o.a), rowsOn(o.orderId, o.b)]).toEqual([`booking ${thb(4800)},period ${thb(4800)}`, bRows]);
    });
  }
});

// ================================================================== the coupon's rules

describe("the new coupon's rules are judged on the booked part alone: B never makes a coupon valid", () => {
  {
    const s = slot();
    it("J1 a 20% coupon for pickups from A's first day: A ฿720, ฿1,620", async () => {
      const o = await base(s + 1);
      const n = await twenty({ pickupFrom: dayString(day(s + 1)) });
      expect(await swap(o.orderId, n.code)).toEqual(swapped(1710, 1620, kept(n, 180)));
    });
    it("J1 its twin on the boundary: A picked up the day before the coupon's first day, B added from that first day: coupon_not_valid, nothing written (not ฿1,620 with the coupon on B)", async () => {
      const c = await ten();
      const o = await withAddition({ start: day(s + 5), end: day(s + 8), coupon: c, bStart: day(s + 6), bEnd: day(s + 9) });
      const n = await twenty({ pickupFrom: dayString(day(s + 6)) });
      const w = before(o.orderId);
      expect(await swap(o.orderId, n.code)).toMatchObject({ answer: "preview coupon_not_valid", total: thb(1710), coupon: kept(c, 90) });
      w.same();
    });
  }
  {
    const s = slot(12);
    it("J2 a 20% coupon for 4 days or more, A 4 days (฿1,080 with the 10%), B added 3 days: A ฿960, ฿1,860, the coupon ฿240", async () => {
      const c = await ten();
      const o = await withAddition({ start: day(s), end: day(s + 4), coupon: c, bEnd: day(s + 3) });
      expect(orderTotal(o.orderId)).toBe(thb(1980));
      const n = await twenty({ minDays: 4 });
      const done = await swap(o.orderId, n.code);
      expect(done).toEqual(swapped(1980, 1860, kept(n, 240)));
      expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b)]).toEqual([`booking ${thb(960)}`, `addition ${thb(900)}`]);
    });
    it("J2 its twin on the boundary: A 3 days, B added 4 days: coupon_not_valid, nothing written (not the coupon on B's 4 days)", async () => {
      const c = await ten();
      const o = await withAddition({ start: day(s + 6), end: day(s + 9), coupon: c, bEnd: day(s + 10) });
      expect(orderTotal(o.orderId)).toBe(thb(2010));
      const n = await twenty({ minDays: 4 });
      const w = before(o.orderId);
      expect(await swap(o.orderId, n.code)).toMatchObject({ answer: "preview coupon_not_valid", total: thb(2010), coupon: kept(c, 90) });
      w.same();
    });
  }
  {
    const s = slot();
    it("J3 a 20% coupon for B's product only: coupon_not_valid, nothing written (not ฿1,620 with the coupon on B)", async () => {
      const c = await ten();
      const bBike = await ownBike();
      const o = await withAddition({ start: day(s), end: day(s + 3), coupon: c, bProduct: bBike });
      const n = await twenty({ products: [bBike] });
      const w = before(o.orderId);
      expect(await swap(o.orderId, n.code)).toMatchObject({ answer: "preview coupon_not_valid", total: thb(1710), coupon: kept(c, 90) });
      w.same();
    });
  }
  {
    const s = slot();
    it("J4 a 20% coupon with a ฿1,000 minimum spend: A's ฿900 is what counts, never A and B's ฿1,800: coupon_not_valid at the preview and at Confirm, nothing written, ฿1,710 (not ฿1,440, nor ฿1,620)", async () => {
      const o = await base(s);
      const [n, plain] = [await twenty({ minSpend: 1000 }), await twenty()];
      const w = before(o.orderId);
      expect(await swap(o.orderId, n.code)).toMatchObject({ answer: "preview coupon_not_valid", total: thb(1710), coupon: kept(o.c, 90) });
      // Confirm, with what a dialog showed for a 20% coupon with no minimum.
      const shown = shownOf(await previewSwap(o.orderId, plain.code));
      expect([shown.was, shown.total]).toEqual([thb(1710), thb(1620)]);
      sentLog = [];
      const confirmed = await confirmCoupon(await ctxOf(o.orderId), n.code, shown, send);
      expect([confirmed.sent, confirmed.answer, sentLog.length]).toEqual([false, { ok: false, reason: "coupon_not_valid" }, 0]);
      w.same();
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(1710), kept(o.c, 90)]);
    });
    it("J4 its twin on the boundary: a ฿900 minimum spend, A's ฿900 meets it: A ฿720, ฿1,620, the coupon ฿180", async () => {
      const o = await base(s + 4);
      const n = await twenty({ minSpend: 900 });
      expect(await swap(o.orderId, n.code)).toEqual(swapped(1710, 1620, kept(n, 180)));
    });
  }
});

// ================================================================== no booked part left

describe("Q4: a held order with no booked part left to price is priced whole: the coupon goes on what is left", () => {
  {
    const s = slot();
    it("Q1 A cancelled (unpaid), only B left (฿900), 20% entered: B ฿720, the coupon ฿180, B's charge the booking charge (a pin that can't be red)", async () => {
      const o = await base(s);
      expect(await cancelAt(o.orderId, o.a)).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId), openKinds(o.orderId)]).toEqual([thb(900), "none", "addition"]);
      const n = await twenty();
      const done = await swap(o.orderId, n.code);
      expect(done).toEqual(swapped(900, 720, kept(n, 180)));
      expect([chargesOn(o.orderId, o.b), openKinds(o.orderId), liveUses(o.orderId)]).toEqual([`booking ${thb(720)}`, "booking", kept(n, 180)]);
    });
  }
  {
    const s = slot();
    it("Q2 the same with a fixed ฿3,000 deposit per order: B's new booking charge carries the order's deposit at the swap: ฿3,000 (not ฿0 until its next change of dates)", async () => {
      await settings({ deposit: 3000 });
      try {
        const o = await base(s);
        expect(deposits(o.orderId)).toBe(thb(3000));
        expect(await cancelAt(o.orderId, o.a)).toBe("saved");
        expect([orderTotal(o.orderId), deposits(o.orderId), openKinds(o.orderId)]).toEqual([thb(900), 0, "addition"]);
        const n = await twenty();
        const done = await swap(o.orderId, n.code);
        expect(done).toEqual(swapped(900, 720, kept(n, 180)));
        expect([chargesOn(o.orderId, o.b), deposits(o.orderId)]).toEqual([`booking ${thb(720)}`, thb(3000)]);
        // Its next change of dates asks no second deposit.
        expect((await move(o.orderId, dates([o.b, day(s + 1), day(s + 4)]))).answer).toBe("saved");
        expect([chargesOn(o.orderId, o.b), deposits(o.orderId)]).toEqual([`booking ${thb(720)}`, thb(3000)]);
      } finally {
        await settings({});
      }
    });
  }
  {
    const s = slot();
    it("Q3 A paid ฿810 then cancelled, B ฿900, 20% entered: the booked part has no rental left to price, so the order is priced whole: ฿720, the coupon ฿180 sent (not coupon: null) (a pin that can't be red)", async () => {
      const o = await base(s, { paidFirst: thb(810) });
      expect(await cancelAt(o.orderId, o.a)).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(900), "none"]);
      expect(await money(o.orderId)).toEqual(due(90));
      const n = await twenty();
      const done = await swap(o.orderId, n.code);
      expect(done).toEqual(swapped(900, 720, kept(n, 180)));
      expect([done.applied, done.request?.coupon, liveUses(o.orderId)]).toEqual([true, sent(n, 180), kept(n, 180)]);
      expect(await money(o.orderId)).toEqual(credit(90));
    });
  }
  {
    const s = slot();
    it("Q4 paid ฿1,710, A cancelled, the ฿810 credit refunded, then 20% entered: the booked part (A's paid charge and its −฿810 difference) has no rental left to price, so the order is priced whole: ฿720, the coupon ฿180 sent, ฿180 credit (a pin that can't be red)", async () => {
      const o = await base(s);
      await pay(o.orderId, thb(1710));
      expect(await cancelAt(o.orderId, o.a)).toBe("saved");
      expect(await money(o.orderId)).toEqual(credit(810));
      expect(
        await call(
          "record_refund",
          { p_refund: { order_id: o.orderId, amount: thb(810), method: "cash", received_at: new Date().toISOString(), idempotency_key: randomUUID() } },
          owner(),
        ),
        "record_refund",
      ).toMatchObject({ ok: true });
      expect([orderTotal(o.orderId), couponOn(o.orderId), differences(o)]).toEqual([thb(900), "none", `${-thb(810)} A`]);
      expect(await money(o.orderId)).toEqual(due(0));
      const n = await twenty();
      const done = await swap(o.orderId, n.code);
      expect(done).toEqual(swapped(900, 720, kept(n, 180)));
      expect([done.applied, done.request?.coupon, liveUses(o.orderId)]).toEqual([true, sent(n, 180), kept(n, 180)]);
      expect(await money(o.orderId)).toEqual(credit(180));
    });
  }
  {
    const s = slot();
    it("Q5 paid Q4 b, as it behaves today (follow-up, Mark's ruling needed): A cancelled unpaid, B paid ฿900, 20% entered, a fixed ฿3,000 deposit per order: no deposit asked; B stays an addition at ฿900 with one −฿180 difference beside it; Was ฿900, Now ฿720, the coupon ฿180, ฿180 credit (a pin)", async () => {
      await settings({ deposit: 3000 });
      try {
        const o = await base(s);
        expect(await cancelAt(o.orderId, o.a)).toBe("saved");
        await pay(o.orderId, thb(900));
        expect([orderTotal(o.orderId), deposits(o.orderId), openKinds(o.orderId), paidOn(o.orderId, o.b)]).toEqual([
          thb(900),
          0,
          "addition",
          thb(900),
        ]);
        expect(await money(o.orderId)).toEqual(due(0));
        const n = await twenty();
        const [bCharge, bRows] = [chargeIds(o.orderId, o.b), rowsOn(o.orderId, o.b)];
        const done = await swap(o.orderId, n.code);
        expect(done).toEqual(swapped(900, 720, kept(n, 180)));
        expect(done.request?.replace).toEqual([{ charge_id: bCharge[0], allocated: String(thb(900)) }]);
        expect((done.request?.charges as { kind: string; total: string; deposit?: string }[]).map((ch) => [ch.kind, ch.total, ch.deposit ?? "0"])).toEqual([
          ["difference", String(-thb(180)), "0"],
        ]);
        expect([rowsOn(o.orderId, o.b), chargesOn(o.orderId, o.b), differences(o), openKinds(o.orderId)]).toEqual([
          bRows,
          `addition ${thb(900)}`,
          `${-thb(180)} B`,
          "addition,difference",
        ]);
        expect([deposits(o.orderId), liveUses(o.orderId), swapAudit(o.orderId)]).toEqual([0, kept(n, 180), `${n.id} ${thb(180)}`]);
        expect(await money(o.orderId)).toEqual(credit(180));
      } finally {
        await settings({});
      }
    });
  }
});

// ================================================================== whole, as before

describe("priced whole, as before: pins that can't be red", () => {
  {
    const s = slot();
    it("W1 a draft is decided whole (issue 122): A with the 10% code and B added (฿1,710), swapped for 20%: one booking charge, ฿1,440, the coupon ฿360", async () => {
      const o = await base(s, { status: "draft" });
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(1710), kept(o.c, 90)]);
      const n = await twenty();
      const done = await swap(o.orderId, n.code);
      expect(done).toEqual(swapped(1710, 1440, kept(n, 360)));
      expect(openKinds(o.orderId)).toBe("booking");
      expect(done.request?.priced_as).toBe("draft");
    });
  }
  {
    const s = slot();
    it("W2 a draft with A and B, then held: one booking charge bills both, so the order is one part: swapped for 20%: ฿1,440, the coupon ฿360 (#320 items 2 and 6)", async () => {
      const o = await base(s, { status: "draft" });
      const shown = await repriceBooking(await ctxOf(o.orderId), { reserve: true });
      if (!shown.ok) throw new Error(JSON.stringify(shown));
      const r = shown.repriced;
      const held = await confirmReserve(
        await ctxOf(o.orderId),
        "hold",
        { pricedAs: r.pricedAs, total: r.total, was: r.was, couponOff: r.couponOff ?? false },
        send,
      );
      expect(held.sent && held.answer.ok, JSON.stringify(held)).toBe(true);
      expect([statusOf(o.orderId), orderTotal(o.orderId), openKinds(o.orderId)]).toEqual(["new", thb(1620), "booking"]);
      const n = await twenty();
      expect(await swap(o.orderId, n.code)).toEqual(swapped(1620, 1440, kept(n, 360)));
    });
  }
  for (const how of ["hold", "reserve"] as const) {
    const s = slot();
    it(`W6 a draft with A and added B, swapped for 20% (whole: ฿1,440, the coupon ฿360), then ${how === "hold" ? "Hold" : "its twin, Reserve"}: ${how === "hold" ? "held" : "booked"} at ฿1,440, the coupon ฿360, one booking charge (a pin that can't be red)`, async () => {
      const o = await base(s, { status: "draft" });
      const n = await twenty();
      expect(await swap(o.orderId, n.code)).toEqual(swapped(1710, 1440, kept(n, 360)));
      const shown = await repriceBooking(await ctxOf(o.orderId), { reserve: true });
      if (!shown.ok) throw new Error(JSON.stringify(shown));
      const r = shown.repriced;
      expect([r.was, r.total]).toEqual([thb(1440), thb(1440)]);
      const saved = await confirmReserve(
        await ctxOf(o.orderId),
        how,
        { pricedAs: r.pricedAs, total: r.total, was: r.was, couponOff: r.couponOff ?? false },
        send,
      );
      expect(saved.sent && saved.answer.ok, JSON.stringify(saved)).toBe(true);
      expect([statusOf(o.orderId), orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId), openKinds(o.orderId)]).toEqual([
        how === "hold" ? "new" : "booked",
        thb(1440),
        kept(n, 360),
        kept(n, 360),
        "booking",
      ]);
    });
  }
  {
    const s = slot();
    it("W4 a booked order: its coupon can't be changed: not_editable, nothing written", async () => {
      const o = await base(s, { status: "booked" });
      const n = await twenty();
      const w = before(o.orderId);
      const done = await swap(o.orderId, n.code);
      expect(done.answer).toContain("not_editable");
      w.same();
    });
  }
  {
    const s = slot();
    it("W5 the hold ran out before Confirm: hold_expired, the coupon as it was", async () => {
      const o = await base(s);
      const n = await twenty();
      const r = await previewSwap(o.orderId, n.code);
      runOut(o.orderId);
      expect(await callRaw("swap_order_coupon", { p_order_id: o.orderId, p_request: requestOf(r) })).toBe("refused hold_expired");
      expect([statusOf(o.orderId), couponOn(o.orderId), swapAudit(o.orderId)]).toEqual(["draft", kept(o.c, 90), "no row"]);
    });
  }
});

// ================================================================== preview against Confirm

describe("the preview against Confirm: the whole order's Was and Now are compared", () => {
  {
    const s = slot();
    it("C1 B cancelled between the preview and Confirm: total_changed, nothing sent", async () => {
      const o = await base(s);
      const n = await twenty();
      const r = await previewSwap(o.orderId, n.code);
      expect([r.was, r.total]).toEqual([thb(1710), thb(1620)]);
      expect(await cancelAt(o.orderId, o.b)).toBe("saved");
      sentLog = [];
      const confirmed = await confirmCoupon(await ctxOf(o.orderId), n.code, shownOf(r), send);
      expect([confirmed.sent, confirmed.answer, sentLog.length]).toEqual([false, { ok: false, reason: "total_changed" }, 0]);
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(810), kept(o.c, 90)]);
    });
  }
  {
    const s = slot();
    it("C2 ฿900 paid between the preview and Confirm (it lands on B's charge, which the swap does not send): saved, ฿1,620, ฿720 due", async () => {
      const o = await base(s);
      expect((await move(o.orderId, dates([o.a, day(s + 1), day(s + 4)]))).answer).toBe("saved");
      const n = await twenty();
      const r = await previewSwap(o.orderId, n.code);
      await pay(o.orderId, thb(900));
      sentLog = [];
      const confirmed = await confirmCoupon(await ctxOf(o.orderId), n.code, shownOf(r), send);
      expect(confirmed.sent && confirmed.answer.ok, JSON.stringify(confirmed)).toBe(true);
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(1620), kept(n, 180)]);
      expect(await money(o.orderId)).toEqual(due(720));
    });
  }
});

// ================================================================== later readers

describe("after the swap: the later readers", () => {
  {
    const s = slot();
    it("L1 then A moved a day alone: A ฿720, ฿1,620, the coupon ฿180; then B moved alone: coupon_untouched, ฿1,620", async () => {
      const o = await base(s);
      const n = await twenty();
      expect((await swap(o.orderId, n.code)).answer).toBe("saved");
      const a = await move(o.orderId, dates([o.a, day(s + 1), day(s + 4)]));
      expect(a).toMatchObject({ answer: "saved", total: thb(1620), coupon: kept(n, 180), keys: ["coupon_amount"] });
      const b = await move(o.orderId, dates([o.b, day(s + 1), day(s + 4)]));
      expect(b).toMatchObject({ answer: "saved", total: thb(1620), coupon: kept(n, 180), keys: ["coupon_untouched"] });
      expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b), liveUses(o.orderId)]).toEqual([
        `booking ${thb(720)}`,
        `addition ${thb(900)}`,
        kept(n, 180),
      ]);
    });
  }
  {
    const s = slot();
    it("L2 then A cancelled: the coupon comes off, its use given back, B ฿900", async () => {
      const o = await base(s);
      const n = await twenty();
      expect((await swap(o.orderId, n.code)).answer).toBe("saved");
      expect(await cancelAt(o.orderId, o.a)).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId), chargesOn(o.orderId, o.b)]).toEqual([
        thb(900),
        "none",
        "",
        `addition ${thb(900)}`,
      ]);
    });
  }
  for (const booked of [false, true]) {
    const then = booked ? "then the order confirmed (booked)" : "still held";
    const s = slot(12);
    it(`L4 ${then}: A and B moved a day together in one request: ฿1,620, the coupon ฿180 on A alone (A ฿720, B ฿900)`, async () => {
      const o = await base(s);
      const n = await twenty();
      expect((await swap(o.orderId, n.code)).answer).toBe("saved");
      if (booked) expect(await call("confirm_order", { p_order_id: o.orderId })).toMatchObject({ ok: true });
      const both = await move(o.orderId, dates([o.a, day(s + 1), day(s + 4)], [o.b, day(s + 1), day(s + 4)]));
      expect(both).toMatchObject({ answer: "saved", total: thb(1620), coupon: kept(n, 180) });
      expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b), liveUses(o.orderId), differences(o)]).toEqual([
        `booking ${thb(720)}`,
        `addition ${thb(900)}`,
        kept(n, 180),
        "",
      ]);
    });
    it(`L5 ${then}: B cancelled: ฿720 left, the coupon ฿180 kept with its use, A's booking charge the same row`, async () => {
      const o = await base(s + 6);
      const n = await twenty();
      expect((await swap(o.orderId, n.code)).answer).toBe("saved");
      if (booked) expect(await call("confirm_order", { p_order_id: o.orderId })).toMatchObject({ ok: true });
      const aRows = rowsOn(o.orderId, o.a);
      expect(await cancelAt(o.orderId, o.b)).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId), chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b)]).toEqual([
        thb(720),
        kept(n, 180),
        kept(n, 180),
        `booking ${thb(720)}`,
        "",
      ]);
      expect(rowsOn(o.orderId, o.a)).toBe(aRows);
    });
  }
  it("L3 then confirmed and picked up: A extended a day (฿300 less the coupon's 20%: ฿240), B returned: ฿1,860, the coupon ฿180 as swapped, A's booking charge ฿720 and B's addition ฿900 as the swap left them (not ฿1,680)", async () => {
    const c = await ten();
    // One reading of the clock: an exact number of days stays exact.
    const now = Date.now();
    const [start, end, later] = [minutes(-60, now), minutes(3 * 24 * 60 - 60, now), minutes(4 * 24 * 60 - 60, now)];
    const o = await withAddition({ start, end, coupon: c });
    expect(orderTotal(o.orderId)).toBe(thb(1710));
    const n = await twenty();
    expect((await swap(o.orderId, n.code)).answer).toBe("saved");
    expect(await call("confirm_order", { p_order_id: o.orderId })).toMatchObject({ ok: true });
    expect(await call("pick_up", { p_order_id: o.orderId })).toMatchObject({ ok: true });
    const longer = await extensionFor(await ctxOf(o.orderId), o.a, later);
    if (!longer.ok) throw new Error(JSON.stringify(longer));
    expect(longer.preview.total).toBe(thb(240));
    expect(await call("extend_rental", { p_order_id: o.orderId, p_rental_id: o.a, p_request: longer.request })).toMatchObject({ ok: true });
    const back = await returnFor(await ctxOf(o.orderId), o.b, "now", null, null);
    if (!back.ok) throw new Error(JSON.stringify(back));
    expect(await call("return_rental", { p_order_id: o.orderId, p_rental_id: o.b, p_request: back.request })).toMatchObject({ ok: true });
    expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId), chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b)]).toEqual([
      thb(1860),
      kept(n, 180),
      kept(n, 180),
      `booking ${thb(720)},extension ${thb(240)}`,
      `addition ${thb(900)}`,
    ]);
  });
});

// ================================================================== the request's rule

/** A request built by hand: the swap's own (A's booking charge) and B's charge sent beside it as an addition. */
describe("swap_order_coupon(): no coupon discount on an added rental's charge (20270101000900)", () => {
  const swapRaw = (orderId: string, request: Record<string, unknown>) => callRaw("swap_order_coupon", { p_order_id: orderId, p_request: request });
  const couponDiscount = { id: "coupon_320", source: "coupon", lines: "all", amount: String(thb(90)) };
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
    const sum = (rows: unknown, of: (row: Ch) => unknown) => list(rows).reduce((t: number, r) => t + n(of(obj(r))), 0);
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
      expect(couponEntries(ch), `the ${kind} charge carries no coupon entry before`).toEqual(none);
      return put(ch, place);
    });
    expect(at, `a ${kind} charge is sent`).toBeGreaterThanOrEqual(0);
    expect(couponEntries(charges[at]), `the entry is in ${place} only`).toEqual(only(place));
    return { ...request, charges };
  }
  /**
   * The swap's own request for the 20% code (the booked part alone), with
   * B's charges sent beside it as its own change of dates sends them (to
   * the dates B has): an addition, and a later month as a period charge.
   */
  async function withB(o: Made & { c: Coupon }, n: Coupon) {
    const a = requestOf(await previewSwap(o.orderId, n.code));
    const b = await sqlRental(o.b);
    // B's months as charges of their own: on today's list, not as booked.
    withoutPriceCopy(o.orderId);
    const own = await repriceBooking(await ctxOf(o.orderId), { dates: dates([o.b, b.start, b.end]), priceChoice: new Map() });
    if (!own.ok) throw new Error(JSON.stringify(own));
    expect(own.repriced.couponUntouched, "B's own change leaves the coupon").toBe(true);
    return {
      ...a,
      replace: [...(a.replace as unknown[]), ...own.repriced.replace],
      charges: [...(a.charges as unknown[]), ...own.repriced.charges],
    } as Record<string, unknown>;
  }
  const sqlRental = async (id: string) => {
    const [start, end] = sqlValue(
      `select to_char(starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') || ',' || to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') from platform.rentals where id = '${id}';`,
    ).split(",");
    return { start: new Date(start), end: new Date(end) };
  };
  const kinds = (request: Record<string, unknown>) => (request.charges as Ch[]).map((ch) => ch.kind).sort();
  /** A monthly B (2 months at ฿6,000) added beside a daily A. */
  async function monthlyB(s: number) {
    const c = await ten();
    const bike = await ownBike({ amount: 6000, period: "month" });
    const made = await withAddition({ start: day(s), end: day(s + 3), coupon: c, bProduct: bike, bEnd: monthsOn(day(s), 2) });
    return { c, ...made };
  }

  {
    const s = slot();
    it("D0 B's addition sent beside the swap's booking charge, with a returning-customer entry on it: saved, ฿1,620 (the swap takes an addition; the rule is for coupon entries only) (a pin that can't be red)", async () => {
      const o = await base(s);
      const n = await twenty();
      const request = await withB(o, n);
      expect(kinds(request)).toEqual(["addition", "booking"]);
      const charges = (request.charges as Ch[]).map((ch) =>
        ch.kind === "addition" ? put(ch, "snapshot.discounts", { ...couponDiscount, id: "returning", source: "returning_customer" }) : ch,
      );
      expect(await swapRaw(o.orderId, { ...request, charges })).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId), chargesOn(o.orderId, o.b)]).toEqual([thb(1620), kept(n, 180), `addition ${thb(900)}`]);
    });
  }
  for (const place of PLACES) {
    const s = slot();
    it(`D1 B's addition with a coupon discount in ${place} only: invalid_request, nothing written`, async () => {
      const o = await base(s);
      const request = await withB(o, await twenty());
      const w = before(o.orderId);
      expect(await swapRaw(o.orderId, tampered(request, "addition", place))).toBe("error invalid_request");
      w.same();
    });
  }
  {
    const s = slot(70);
    it("D2 a monthly B: its later-month period charge with a coupon discount in snapshot.discounts only, its addition clean beside it: invalid_request, nothing written", async () => {
      const o = await monthlyB(s);
      const request = await withB(o, await twenty());
      // B's later months are period charges (one or two, by the months' lengths).
      expect([...new Set(kinds(request))]).toEqual(["addition", "booking", "period"]);
      const w = before(o.orderId);
      expect(await swapRaw(o.orderId, tampered(request, "period", "snapshot.discounts"))).toBe("error invalid_request");
      w.same();
    });
  }
  {
    const s = slot(70);
    it("D3 no false refusal: a monthly A (2 months, 20%) whose own later-month period charge keeps its coupon discount, B's addition clean beside it: saved, ฿10,500 (a pin that can't be red)", async () => {
      const c = await ten();
      const monthly = await ownBike({ amount: 6000, period: "month" });
      const o = { c, ...(await withAddition({ start: day(s), end: monthsOn(day(s), 2), coupon: c, aProduct: monthly, bEnd: day(s + 3) })) };
      const n = await twenty();
      const request = await withB(o, n);
      expect(kinds(request)).toEqual(["addition", "booking", "period"]);
      const period = (request.charges as Ch[]).find((ch) => ch.kind === "period") as Ch;
      expect(Object.values(couponEntries(period)).reduce((t, x) => t + x, 0), "A's later month carries the coupon").toBeGreaterThan(0);
      expect(await swapRaw(o.orderId, request)).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(10_500), kept(n, 2400)]);
    });
  }
  {
    const s = slot(70);
    it("D4 no bypass by spelling: a monthly B whose addition lines name it as the string \"1\" and whose later-month period lines as the number 1, the period charge with a coupon discount: invalid_request, nothing written", async () => {
      const o = await monthlyB(s);
      const request = await withB(o, await twenty());
      const respelt = {
        ...request,
        charges: (request.charges as Ch[]).map((ch) =>
          ch.kind === "addition" ? { ...ch, lines: list(ch.lines).map((l) => ({ ...obj(l), rental: String(obj(l).rental) })) } : ch,
        ),
      };
      const rentalsOf = (kind: string) =>
        (respelt.charges as Ch[]).filter((ch) => ch.kind === kind).flatMap((ch) => list(ch.lines).map((l) => obj(l).rental));
      expect([[...new Set(rentalsOf("addition"))], [...new Set(rentalsOf("period"))]]).toEqual([["1"], [1]]);
      const w = before(o.orderId);
      expect(await swapRaw(o.orderId, tampered(respelt, "period", "a sent line's snapshot.discounts"))).toBe("error invalid_request");
      w.same();
    });
  }
});

// ================================================================== the reverse mix

/** 20261227000100's swap_order_coupon() (the body before 20270101000900), made swap_order_coupon_prior for one transaction. */
const PRIOR = { file: "20261227000100_platform_order_edits_priced_as.sql", md5: "70096561604cc4f648d2f607f3dd6a3d" };
function priorDefinition(): string {
  const text = readFileSync(join(__dirname, "..", "..", "..", "..", "supabase", "migrations", PRIOR.file), "utf8").replace(
    /\r\n/g,
    "\n",
  );
  const head = "create or replace function platform.swap_order_coupon(";
  const start = text.indexOf(head);
  const statement = text.slice(start, text.indexOf("\n$function$;", start) + "\n$function$;".length);
  const body = statement.slice(statement.indexOf("as $function$") + "as $function$".length, statement.lastIndexOf("$function$"));
  expect(createHash("md5").update(body).digest("hex"), "the prior body").toBe(PRIOR.md5);
  return statement.replace(/--[^\n]*/g, "").replace(head, "create function platform.swap_order_coupon_prior(");
}
const claims = () => JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" });
const jsonOf = (v: unknown) => `$req$${JSON.stringify(v)}$req$::jsonb`;

/** One request sent to the prior function and to today's, each in a transaction rolled back: ok, the order's total, its coupon amount. */
function bothFunctions(orderId: string, request: Record<string, unknown>) {
  const answers = (fn: string, define: string[]) => {
    const done = sql(
      [
        "begin;",
        ...define,
        `select set_config('request.jwt.claims', '${claims()}', true);`,
        `select (platform.${fn}('${shop.id}', '${orderId}', ${jsonOf(request)})) ->> 'ok';`,
        `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status = 'open';`,
        `select coalesce(coupon_amount::text, 'none') from platform.orders where id = '${orderId}';`,
        "rollback;",
      ].join("\n"),
    );
    expect(done.failed).toBe("");
    return done.out.split("\n").filter((l) => /^(true|false|\d+|none)$/.test(l));
  };
  return { prior: answers("swap_order_coupon_prior", [priorDefinition()]), now: answers("swap_order_coupon", []) };
}

/**
 * The request the app before this fix sent for the 20% code: the whole
 * order in one booking charge (฿1,440) billing A and B, both charges
 * replaced, the coupon ฿360. Built from an order where the same two bikes
 * were held together (one part, priced whole before and after the fix).
 */
async function wholeRequest(o: Made, bikes: [string, string], s: number, first: Coupon, n: Coupon) {
  const whole = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    couponCode: first.code,
    hold: true,
    lines: bikes.map((productId) => ({ productId, quantity: 1, start: day(s), end: day(s + 3) })),
    idempotencyKey: randomUUID(),
  });
  if (!whole.ok) throw new Error(JSON.stringify(whole));
  const merged = await previewSwap(whole.booking_id, n.code);
  expect([sentCharges(requestOf(merged)), merged.coupon]).toEqual([[`booking ${thb(1440)}`], sent(n, 360)]);
  const mine = sqlValue(
    `select string_agg(id::text, ',' order by created_at, id) from platform.order_charges where order_id = '${o.orderId}' and status = 'open';`,
  ).split(",");
  return { ...requestOf(merged), replace: mine.map((charge_id) => ({ charge_id, allocated: "0" })) };
}
async function twoBikes(s: number) {
  const first = await ten();
  const bikes = (await Promise.all([ownBike(), ownBike()])) as [string, string];
  const o = await withAddition({ start: day(s), end: day(s + 3), coupon: first, aProduct: bikes[0], bProduct: bikes[1] });
  return { first, bikes, o };
}

describe("the reverse mix", () => {
  {
    const s = slot();
    it("RM1 this app's request (A's charge alone replaced, one booking charge ฿720, the coupon ฿180) is saved alike by the prior function and today's: ฿1,620", async () => {
      const o = await base(s);
      const n = await twenty();
      const request = requestOf(await previewSwap(o.orderId, n.code));
      expect([sentCharges(request), request.coupon, replaced(request)]).toEqual([[`booking ${thb(720)}`], sent(n, 180), chargeIds(o.orderId, o.a)]);
      const answered = bothFunctions(o.orderId, request);
      expect(answered.prior).toEqual(["true", String(thb(1620)), String(thb(180))]);
      expect(answered.now).toEqual(answered.prior);
    });
  }
  {
    const s = slot();
    it("RM2 the app before this fix's request (one booking charge ฿1,440 billing A and B, the coupon ฿360) is saved alike by the prior function and today's: ฿1,440 (a pin that can't be red)", async () => {
      const { first, bikes, o } = await twoBikes(s);
      const n = await twenty();
      const answered = bothFunctions(o.orderId, await wholeRequest(o, bikes, s, first, n));
      expect(answered.prior).toEqual(["true", String(thb(1440)), String(thb(360))]);
      expect(answered.now).toEqual(answered.prior);
    });
  }
  {
    const s = slot();
    it("W3 an order saved by the app before this fix (one booking charge billing A and B): this app's next swap prices it whole, as one part: the same 20% code again: ฿1,440, the coupon ฿360 (a pin that can't be red)", async () => {
      const { first, bikes, o } = await twoBikes(s);
      const n = await twenty();
      expect(await callRaw("swap_order_coupon", { p_order_id: o.orderId, p_request: await wholeRequest(o, bikes, s, first, n) })).toBe("saved");
      expect([orderTotal(o.orderId), couponOn(o.orderId), openKinds(o.orderId)]).toEqual([thb(1440), kept(n, 360), "booking"]);
      const done = await swap(o.orderId, n.code);
      expect(done).toEqual(swapped(1440, 1440, kept(n, 360)));
      expect([orderTotal(o.orderId), openKinds(o.orderId), liveUses(o.orderId)]).toEqual([thb(1440), "booking", kept(n, 360)]);
    });
  }
});

// ================================================================== a difference that joins A and B

/**
 * The shape a swap by the app before this fix left on a held order with
 * money on B: built by that app's own path (repricePart()'s "with money"
 * branch: editCharges() given the order's open charges and the whole
 * order's quote), sent to swap_order_coupon(). A's unpaid booking charge is
 * voided, B's paid addition stays, and one +฿540 difference bills A and B:
 * ฿1,440, the coupon ฿360. (The returning-discount flag that app also put
 * on the difference is left out: no customer here is a returning one.)
 */
async function joinedByDifference(s: number) {
  const first = await ten();
  const bikes = (await Promise.all([ownBike(), ownBike()])) as [string, string];
  // A made a day later and moved back, so B's charge is the older one and the ฿900 lands on it.
  const o = await withAddition({
    start: day(s + 1),
    end: day(s + 4),
    coupon: first,
    aProduct: bikes[0],
    bProduct: bikes[1],
    bStart: day(s),
    bEnd: day(s + 3),
  });
  expect((await move(o.orderId, dates([o.a, day(s), day(s + 3)]))).answer).toBe("saved");
  await pay(o.orderId, thb(900));
  expect([orderTotal(o.orderId), paidOn(o.orderId, o.a), paidOn(o.orderId, o.b)]).toEqual([thb(1710), 0, thb(900)]);
  const n = await twenty();
  const whole: Record<string, unknown> = await wholeRequest(o, bikes, s, first, n);
  const ctx = await ctxOf(o.orderId);
  const edit = editCharges(
    await readStoredCharges(shop.id, o.orderId, ctx.db),
    (whole.charges as SentCharge[])[0],
    (id) => rentalIndexOf(ctx, id),
    ctx.now.toISOString(),
    storedRules(ctx.rules),
  );
  expect(await callRaw("swap_order_coupon", { p_order_id: o.orderId, p_request: { ...whole, replace: edit.replace, charges: edit.charges } })).toBe("saved");
  expect([orderTotal(o.orderId), couponOn(o.orderId), openKinds(o.orderId), differences(o), chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b)]).toEqual([
    thb(1440),
    kept(n, 360),
    "addition,difference",
    `${thb(540)} A+B`,
    "",
    `addition ${thb(900)}`,
  ]);
  expect(await money(o.orderId)).toEqual(due(540));
  return o;
}

describe("a held order one difference joins (A's booking charge voided, B's addition paid, one difference billing A and B): one part, priced whole: pins that can't be red", () => {
  {
    const s = slot();
    it("W7 the difference unpaid, swapped for another 20% code: one quote of A and B, ฿1,440, the coupon ฿360: the old difference voided and a new +฿540 one sent, B's addition the same row, ฿540 due", async () => {
      const o = await joinedByDifference(s);
      const m = await twenty();
      const bRows = rowsOn(o.orderId, o.b);
      const done = await swap(o.orderId, m.code);
      expect(done).toEqual(swapped(1440, 1440, kept(m, 360)));
      expect([sentCharges(done.request), done.request?.coupon, (done.request?.replace as unknown[]).length]).toEqual([
        [`difference ${thb(540)}`],
        sent(m, 360),
        2,
      ]);
      expect([rowsOn(o.orderId, o.b), differences(o), openKinds(o.orderId), liveUses(o.orderId)]).toEqual([
        bRows,
        `${thb(540)} A+B`,
        "addition,difference",
        kept(m, 360),
      ]);
      expect(await money(o.orderId)).toEqual(due(540));
    });
  }
  {
    const s = slot();
    it("W8 the difference paid too (฿1,440 paid), swapped for another 20% code: ฿1,440, the coupon ฿360: both paid charges stay and nothing new is owed", async () => {
      const o = await joinedByDifference(s);
      await pay(o.orderId, thb(540));
      const m = await twenty();
      const [bRows, was] = [rowsOn(o.orderId, o.b), differences(o)];
      const done = await swap(o.orderId, m.code);
      expect(done).toEqual(swapped(1440, 1440, kept(m, 360)));
      expect([rowsOn(o.orderId, o.b), differences(o).startsWith(was), liveUses(o.orderId)]).toEqual([bRows, true, kept(m, 360)]);
      expect(await money(o.orderId)).toEqual(due(0));
    });
  }
});
