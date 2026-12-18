/**
 * Issue 315 (a) (Mark, 18 Dec 2026): an added rental never gets the
 * booking's coupon, also when it is changed in ONE request with the booked
 * rental. On a held or booked order, Change dates (and Cancel) split the
 * charges they re-price by repricedSet()'s closure: every group of charges
 * that holds a booking charge is the booked part, whole; the groups with no
 * booking charge are the added part. Each part is priced the way it is
 * priced when changed alone (the booked part decides the coupon; the added
 * part takes none and stays an "addition"), and the two are sent as one
 * request: "moved together" is "A alone" plus "B alone".
 *
 * The base order: A booked 3 days × ฿300 with a coupon (10%: ฿810; ฿90:
 * ฿810), and B added for the same 3 days at ฿900: ฿1,710. Before the fix a
 * together move merged B into the booking charge and gave it the coupon
 * (10%: ฿1,620). Each block has its own vehicles and days, and every money
 * example a twin one day earlier. Amounts are THB minor units.
 *
 * The request's own rules (the coupon entries a charge may carry) are in
 * coupon-added.test.ts.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { additionFor, changeContext, repriceBooking, type ChangeContext, type Repriced } from "@/lib/order-changes";
import { confirmDates, confirmReserve, type ConfirmSend } from "@/lib/order-edit-confirm";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sql, sqlValue, type TestTenant } from "./helpers";
import { customer, minutes, vehicle } from "./order-status";
import { gear } from "./rental-changes";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 180_000 });

let shop: TestTenant;
const thb = (baht: number) => baht * 100;

beforeAll(async () => {
  shop = await createTenant("coupon-together", {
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

/** 10:00 Bangkok on Monday 3 May 2032. */
const W0 = Date.parse("2032-05-03T03:00:00Z");
const DAY = 86_400_000;
const day = (d: number) => new Date(W0 + d * DAY);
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
/** Each money example, and its twin one day earlier. */
const twins = [
  { label: "", d: 1 },
  { label: " (its twin a day earlier)", d: 0 },
];
const statuses = ["booked", "held"] as const;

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
type Rules = { baht?: number; percent?: number; minDays?: number; combinable?: boolean };

/** A coupon for staff bookings on every product, with these rules. */
async function coupon(r: Rules): Promise<Coupon> {
  const code = `T315${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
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
    },
  } as never);
  if (error) throw new Error(error.message);
  return { code, id: (data as unknown as { id: string }).id };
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
 * A booked for `start`–`end` (with `coupon`), then B added: `bProduct`
 * (default a ฿300-a-day bike of its own) for `bStart`–`bEnd` (default A's
 * dates). `paidFirst`: paid on A's charge before B is added.
 */
async function withAddition(o: {
  start: Date;
  end: Date;
  status: Status;
  coupon?: Coupon;
  aProduct?: string;
  bProduct?: string;
  bStart?: Date;
  bEnd?: Date;
  who?: string;
  paidFirst?: number;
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
  if (o.paidFirst !== undefined) await pay(orderId, o.paidFirst);
  const bProduct = o.bProduct ?? (await ownBike());
  const b = (await add(orderId, o.status, [{ productId: bProduct, quantity: 1, start: o.bStart ?? o.start, end: o.bEnd ?? o.end }]))[0];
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

// ------------------------------------------------------------------ reads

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
/** The open charges' kinds, sorted ("addition,booking"). */
const openKinds = (orderId: string) =>
  sqlValue(`select string_agg(kind, ',' order by kind) from platform.order_charges where order_id = '${orderId}' and status = 'open';`);
/** Every charge of a kind, open or void: "open 1, void 1". */
const chargesOfKind = (orderId: string, kind: string) =>
  sqlValue(
    `select coalesce(string_agg(status || ' ' || n, ', ' order by status), 'none') from (
       select status, count(*) as n from platform.order_charges where order_id = '${orderId}' and kind = '${kind}' group by status) k;`,
  );
/** What is allocated to the open charges, per kind ("addition 0,booking 81000"). */
const paidOn = (orderId: string) =>
  sqlValue(
    `select string_agg(kind || ' ' || paid, ',' order by kind) from (
       select c.kind, sum(coalesce((select sum(a.amount) from platform.payment_allocations a where a.charge_id = c.id), 0)) as paid
       from platform.order_charges c where c.order_id = '${orderId}' and c.status = 'open' and c.kind <> 'difference' group by c.kind) k;`,
  );
async function money(orderId: string) {
  const answer = await staff().rpc("order_view", { p_tenant_id: shop.id, p_order_id: orderId });
  if (answer.error) throw new Error(answer.error.message);
  const m = (answer.data as unknown as { money: { balance: number; credit: number } }).money;
  return { balance: m.balance, credit: m.credit };
}
const due = (baht: number) => ({ balance: thb(baht), credit: 0 });
const credit = (baht: number) => ({ balance: -thb(baht), credit: thb(baht) });
/** The difference charges of the order, any status: how many, and how many of ฿0 (the flag-only kind). */
const differences = (orderId: string) =>
  sqlValue(
    `select count(*) || ' (' || count(*) filter (where total = 0) || ' of 0)' from platform.order_charges where order_id = '${orderId}' and kind = 'difference';`,
  );
/** Whether every open difference carries the order's charge rules at the top of its snapshot (PR 307). */
const differencesCarryRules = (orderId: string) =>
  sqlValue(
    `select coalesce(bool_and(c.snapshot -> 'charge_rules' is not null
        and c.snapshot -> 'charge_rules' = coalesce(o.charge_rules, platform_private.default_charge_rules())), true)::text
     from platform.order_charges c join platform.orders o on o.id = c.order_id
     where c.order_id = '${orderId}' and c.kind = 'difference' and c.status = 'open';`,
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

// ------------------------------------------------------------------ Change dates

type Dates = Map<string, { start: Date; end: Date }>;
const dates = (...moved: [string, Date, Date][]): Dates => new Map(moved.map(([id, start, end]) => [id, { start, end }]));

const shownOf = (r: Repriced) => ({
  pricedAs: r.pricedAs,
  total: r.total,
  was: r.was,
  couponOff: r.couponOff ?? false,
  couponDropped: r.couponDropped ?? false,
});

/** Preview and Confirm of new dates for the rentals in `moved`, as the dialog drives them. */
async function move(orderId: string, moved: Dates) {
  const preview = await repriceBooking(await ctxOf(orderId), { dates: moved, priceChoice: new Map() });
  if (!preview.ok) return { answer: `preview ${preview.reason}`, shown: null, total: orderTotal(orderId), coupon: couponOn(orderId), keys: [] as string[] };
  sentLog = [];
  const confirmed = await confirmDates(await ctxOf(orderId), moved, new Map(), shownOf(preview.repriced), send);
  const keys = Object.keys(sentLog[0]?.request ?? {}).filter((k) => k.startsWith("coupon")).sort();
  return {
    answer: confirmed.sent && confirmed.answer.ok ? "saved" : JSON.stringify(confirmed),
    shown: preview.repriced.total,
    total: orderTotal(orderId),
    coupon: couponOn(orderId),
    keys,
  };
}
/** Saved: the preview showed `total` for what it re-priced, the order comes to `total`, the coupon as `coupon`. */
const saved = (total: number, coupon: string) => expect.objectContaining({ answer: "saved", shown: total, total, coupon });

/** What confirmDates() sends, built from a preview. */
function requestOf(r: Repriced, moved: Dates): Record<string, unknown> {
  return {
    rentals: [...moved].map(([rental_id, d]) => ({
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
    ...(r.couponUntouched ? { coupon_untouched: true } : {}),
    priced_as: r.pricedAs,
  };
}
async function previewOf(orderId: string, moved: Dates): Promise<Repriced> {
  const b = await repriceBooking(await ctxOf(orderId), { dates: moved, priceChoice: new Map() });
  if (!b.ok) throw new Error(`preview: ${JSON.stringify(b)}`);
  return b.repriced;
}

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

// ================================================================== the grid

/** What a row comes to with one coupon: the order, the coupon's amount, A and B, and paid ฿1,710 before. */
type Figures = {
  total: number;
  coupon: number;
  a: number;
  b: number;
  paid: { balance: number; credit: number };
  /** Paid ฿1,710: the differences written, one beside each part that changed. */
  differences: number;
  /** Paid ฿1,710, before the fix: the same money and the same differences. */
  paidSameAsBefore?: true;
};
type Row = {
  name: string;
  /** A's and B's new days, from the day A and B start. */
  a: [number, number];
  b: [number, number];
  percent: Figures;
  fixed: Figures;
};
const grid: Row[] = [
  {
    name: "both moved a day",
    a: [1, 4],
    b: [1, 4],
    percent: { total: 1710, coupon: 90, a: 810, b: 900, paid: due(0), differences: 0 },
    fixed: { total: 1710, coupon: 90, a: 810, b: 900, paid: due(0), differences: 0, paidSameAsBefore: true },
  },
  {
    name: "both made 4 days",
    a: [0, 4],
    b: [0, 4],
    percent: { total: 2280, coupon: 120, a: 1080, b: 1200, paid: due(570), differences: 2 },
    fixed: { total: 2310, coupon: 90, a: 1110, b: 1200, paid: due(600), differences: 2 },
  },
  {
    name: "A a day later, B a day earlier",
    a: [1, 4],
    b: [-1, 2],
    percent: { total: 1710, coupon: 90, a: 810, b: 900, paid: due(0), differences: 0 },
    fixed: { total: 1710, coupon: 90, a: 810, b: 900, paid: due(0), differences: 0, paidSameAsBefore: true },
  },
  {
    name: "A made 2 days, B moved a day",
    a: [0, 2],
    b: [1, 4],
    percent: { total: 1440, coupon: 60, a: 540, b: 900, paid: credit(270), differences: 1 },
    fixed: { total: 1410, coupon: 90, a: 510, b: 900, paid: credit(300), differences: 1, paidSameAsBefore: true },
  },
];
const baht = (n: number) => `฿${n.toLocaleString("en-US")}`;
const moneyWords = (m: { balance: number; credit: number }) =>
  m.credit > 0 ? `${baht(m.credit / 100)} credit` : m.balance > 0 ? `${baht(m.balance / 100)} due` : "nothing due";

describe("A and B changed in one request: B never gets the booking's coupon", () => {
  for (const row of grid)
    for (const kind of ["percent", "fixed"] as const)
      for (const status of statuses)
        for (const t of twins) {
          const f = row[kind];
          const words = kind === "percent" ? "a 10% coupon" : "a ฿90 coupon";
          const s = slot();
          const made = async () => {
            const c = await coupon(kind === "percent" ? { percent: 10 } : { baht: 90 });
            const from = s + t.d + 1;
            const o = await withAddition({ start: day(from), end: day(from + 3), status, coupon: c });
            expect(orderTotal(o.orderId)).toBe(thb(1710));
            const moved = dates(
              [o.a, day(from + row.a[0]), day(from + row.a[1])],
              [o.b, day(from + row.b[0]), day(from + row.b[1])],
            );
            return { c, o, moved };
          };
          it(`G ${status}, ${words}, ${row.name}: A ${baht(f.a)} + B ${baht(f.b)} = ${baht(f.total)}, the coupon ${baht(f.coupon)}, B an addition${t.label}`, async () => {
            const { c, o, moved } = await made();
            const done = await move(o.orderId, moved);
            expect(done).toEqual(saved(thb(f.total), kept(c, f.coupon)));
            expect(done.keys).toEqual(["coupon_amount"]);
            expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b)]).toEqual([`booking ${thb(f.a)}`, `addition ${thb(f.b)}`]);
            expect([openKinds(o.orderId), liveUses(o.orderId)]).toEqual(["addition,booking", String(thb(f.coupon))]);
          });
          it(`G ${status}, ${words}, paid ฿1,710, ${row.name}: ${baht(f.total)}, ${moneyWords(f.paid)}, ${f.differences === 0 ? "no difference written, not one of ฿0 either" : `${f.differences === 1 ? "one difference" : "a difference beside each part"}`}${f.paidSameAsBefore ? " (a pin that can't be red)" : ""}${t.label}`, async () => {
            const { c, o, moved } = await made();
            await pay(o.orderId, thb(1710));
            const done = await move(o.orderId, moved);
            expect(done).toMatchObject({ answer: "saved", total: thb(f.total), coupon: kept(c, f.coupon) });
            expect(await money(o.orderId)).toEqual(f.paid);
            expect(differences(o.orderId)).toBe(`${f.differences} (0 of 0)`);
            expect(differencesCarryRules(o.orderId)).toBe("true");
            // The paid charges stay as they were, each of its own kind.
            expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b)]).toEqual([`booking ${thb(810)}`, `addition ${thb(900)}`]);
            expect(liveUses(o.orderId)).toBe(String(thb(f.coupon)));
          });
        }
});

// ================================================================== beside the grid

describe("beside the grid", () => {
  for (const t of twins) {
    const s = slot();
    it(`S1 a 10% coupon, A moved a day, B made 2 days inside A's dates: A ฿810 + B ฿600 = ฿1,410, the coupon ฿90${t.label}`, async () => {
      const c = await coupon({ percent: 10 });
      const from = s + t.d;
      const o = await withAddition({ start: day(from), end: day(from + 3), status: "booked", coupon: c });
      const done = await move(o.orderId, dates([o.a, day(from + 1), day(from + 4)], [o.b, day(from + 1), day(from + 3)]));
      expect(done).toEqual(saved(thb(1410), kept(c, 90)));
      expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b)]).toEqual([`booking ${thb(810)}`, `addition ${thb(600)}`]);
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`S2 a 10% coupon, A moved a day, B made 4 days past A's dates: A ฿810 + B ฿1,200 = ฿2,010, the coupon ฿90${t.label}`, async () => {
      const c = await coupon({ percent: 10 });
      const from = s + t.d;
      const o = await withAddition({ start: day(from), end: day(from + 3), status: "booked", coupon: c });
      const done = await move(o.orderId, dates([o.a, day(from + 1), day(from + 4)], [o.b, day(from + 1), day(from + 5)]));
      expect(done).toEqual(saved(thb(2010), kept(c, 90)));
      expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b)]).toEqual([`booking ${thb(810)}`, `addition ${thb(1200)}`]);
    });
  }
  for (const t of twins) {
    const s = slot(70);
    it(`S3 a monthly rate: A ฿6,000 a month with a 10% coupon (฿5,400), B a month at ฿6,000, both moved a day: ฿11,400, the coupon ฿600${t.label}`, async () => {
      const [a, b] = await Promise.all([ownBike({ amount: 6000, period: "month" }), ownBike({ amount: 6000, period: "month" })]);
      const c = await coupon({ percent: 10 });
      const start = day(s + t.d);
      const o = await withAddition({ start, end: monthsOn(start, 1), status: "booked", coupon: c, aProduct: a, bProduct: b });
      expect(orderTotal(o.orderId)).toBe(thb(11400));
      const next = day(s + t.d + 1);
      const done = await move(o.orderId, dates([o.a, next, monthsOn(next, 1)], [o.b, next, monthsOn(next, 1)]));
      expect(done).toEqual(saved(thb(11400), kept(c, 600)));
      expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b)]).toEqual([`booking ${thb(5400)}`, `addition ${thb(6000)}`]);
    });
  }

  /** The base order (10%), A and B moved a day together. */
  async function movedTogether(from: number) {
    const c = await coupon({ percent: 10 });
    const o = await withAddition({ start: day(from), end: day(from + 3), status: "booked", coupon: c });
    expect((await move(o.orderId, dates([o.a, day(from + 1), day(from + 4)], [o.b, day(from + 1), day(from + 4)]))).answer).toBe("saved");
    return { c, o };
  }
  for (const t of twins) {
    const s = slot();
    it(`S4 moved together, then B cancelled: ฿810, the coupon ฿90 kept, no coupon key sent (B is an addition)${t.label}`, async () => {
      const { c, o } = await movedTogether(s + t.d);
      expect(await cancelAt(o.orderId, o.b)).toEqual({ answer: "saved", couponKey: "none sent" });
      expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([thb(810), kept(c, 90), String(thb(90))]);
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`S5 moved together, then A cancelled: the coupon comes off, its use given back, B ฿900 (not ฿810 with the coupon kept)${t.label}`, async () => {
      const { o } = await movedTogether(s + t.d);
      expect(await cancelAt(o.orderId, o.a)).toEqual({ answer: "saved", couponKey: "coupon_amount null" });
      expect([orderTotal(o.orderId), couponOn(o.orderId), liveUses(o.orderId)]).toEqual([thb(900), "none", ""]);
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`S6 moved together, then A moved alone: A ฿810, ฿1,710 (not ฿1,620)${t.label}`, async () => {
      const { c, o } = await movedTogether(s + t.d);
      const from = s + t.d;
      const done = await move(o.orderId, dates([o.a, day(from + 2), day(from + 5)]));
      expect(done).toMatchObject({ answer: "saved", shown: thb(810), total: thb(1710), coupon: kept(c, 90) });
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`S7 moved together, then B moved alone: coupon_untouched sent (not coupon_amount), ฿1,710${t.label}`, async () => {
      const { c, o } = await movedTogether(s + t.d);
      const from = s + t.d;
      const done = await move(o.orderId, dates([o.b, day(from + 2), day(from + 5)]));
      expect(done).toMatchObject({ answer: "saved", shown: thb(900), total: thb(1710), coupon: kept(c, 90) });
      expect(done.keys).toEqual(["coupon_untouched"]);
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`S8 a ฿50-a-day helmet on each (A's booked with A as its extra, B's added with B), a 10% coupon; A, B and B's helmet NAMED, A's helmet FOLLOWS A: A and its helmet ฿945, B and its helmet ฿1,050: ฿1,995, the coupon ฿105${t.label}`, async () => {
      const c = await coupon({ percent: 10 });
      const helmet = await gear(shop);
      await priceOf(helmet, 50);
      const [aBike, bBike] = await Promise.all([ownBike(), ownBike()]);
      const from = s + t.d;
      const booked = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
        channel: "walk_in",
        locationId: shop.locationId,
        customerId: await customer(shop),
        couponCode: c.code,
        lines: [
          { productId: aBike, quantity: 1, start: day(from), end: day(from + 3) },
          { productId: helmet, quantity: 1, start: day(from), end: day(from + 3), parent: 0 },
        ],
        idempotencyKey: randomUUID(),
      });
      if (!booked.ok) throw new Error(JSON.stringify(booked));
      const orderId = booked.booking_id;
      const a = sqlValue(`select id from platform.rentals where order_id = '${orderId}' and parent_rental_id is null;`);
      const aHelmet = sqlValue(`select id from platform.rentals where order_id = '${orderId}' and parent_rental_id = '${a}';`);
      const [b, bHelmet] = await add(orderId, "booked", [
        { productId: bBike, quantity: 1, start: day(from), end: day(from + 3) },
        { productId: helmet, quantity: 1, start: day(from), end: day(from + 3) },
      ]);
      expect(orderTotal(orderId)).toBe(thb(1995));
      expect(sqlValue(`select coalesce(parent_rental_id::text, 'none') from platform.rentals where id = '${bHelmet}';`), "B's helmet is no extra: it must be named").toBe("none");
      const to: [Date, Date] = [day(from + 1), day(from + 4)];
      const done = await move(orderId, dates([a, ...to], [b, ...to], [bHelmet, ...to]));
      expect(done).toEqual(saved(thb(1995), kept(c, 105)));
      expect([chargesOn(orderId, a), chargesOn(orderId, aHelmet), chargesOn(orderId, b), chargesOn(orderId, bHelmet)]).toEqual([
        `booking ${thb(945)}`,
        `booking ${thb(945)}`,
        `addition ${thb(1050)}`,
        `addition ${thb(1050)}`,
      ]);
      expect(
        sqlValue(`select starts_at = '${to[0].toISOString()}'::timestamptz from platform.rentals where id = '${aHelmet}';`),
        "A's helmet followed A",
      ).toBe("t");
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`S9 a fixed ฿3,000 deposit per order, no coupon, both moved a day: ฿3,000 of deposit, B an addition${t.label}`, async () => {
      await settings({ deposit: 3000 });
      try {
        const from = s + t.d;
        const o = await withAddition({ start: day(from), end: day(from + 3), status: "booked" });
        expect(deposits(o.orderId)).toBe(thb(3000));
        expect((await move(o.orderId, dates([o.a, day(from + 1), day(from + 4)], [o.b, day(from + 1), day(from + 4)]))).answer).toBe("saved");
        expect([deposits(o.orderId), chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b)]).toEqual([
          thb(3000),
          `booking ${thb(900)}`,
          `addition ${thb(900)}`,
        ]);
      } finally {
        await settings({});
      }
    });
  }
  for (const status of statuses)
    for (const t of twins) {
      const s = slot();
      it(`S10 ${status}, an order with no coupon, both moved a day: ฿1,800, no coupon key sent, B an addition${t.label}`, async () => {
        const from = s + t.d;
        const o = await withAddition({ start: day(from), end: day(from + 3), status });
        const done = await move(o.orderId, dates([o.a, day(from + 1), day(from + 4)], [o.b, day(from + 1), day(from + 4)]));
        expect(done).toEqual(saved(thb(1800), "none"));
        expect(done.keys).toEqual([]);
        expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b)]).toEqual([`booking ${thb(900)}`, `addition ${thb(900)}`]);
      });
    }
  for (const t of twins) {
    const s = slot();
    it(`S11 (Q4) a ฿90 coupon for 3 days or more, A made 2 days, B moved a day: the coupon comes off (B's 3 days never keep it): A ฿600 + B ฿900 = ฿1,500${t.label}`, async () => {
      const c = await coupon({ baht: 90, minDays: 3 });
      const from = s + t.d;
      const o = await withAddition({ start: day(from), end: day(from + 3), status: "booked", coupon: c });
      const done = await move(o.orderId, dates([o.a, day(from), day(from + 2)], [o.b, day(from + 1), day(from + 4)]));
      expect(done).toEqual(saved(thb(1500), "none"));
      expect(done.keys).toEqual(["coupon_amount", "coupon_dropped"]);
      expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b), liveUses(o.orderId)]).toEqual([
        `booking ${thb(600)}`,
        `addition ${thb(900)}`,
        "",
      ]);
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`S12 a fixed ฿1,000 coupon, larger than A's own ฿900: it stays on A only: A's booking charge ฿0 (the coupon ฿900 used), B ฿900: ฿900 (not ฿800)${t.label}`, async () => {
      const c = await coupon({ baht: 1000 });
      const from = s + t.d;
      const o = await withAddition({ start: day(from), end: day(from + 3), status: "booked", coupon: c });
      expect([orderTotal(o.orderId), couponOn(o.orderId)]).toEqual([thb(900), kept(c, 900)]);
      const done = await move(o.orderId, dates([o.a, day(from + 1), day(from + 4)], [o.b, day(from + 1), day(from + 4)]));
      expect(done).toEqual(saved(thb(900), kept(c, 900)));
      expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b), liveUses(o.orderId)]).toEqual([
        "booking 0",
        `addition ${thb(900)}`,
        String(thb(900)),
      ]);
    });
  }
  for (const t of twins) {
    const s = slot();
    it(`S13 a returning customer, a combinable ฿90 coupon: A ฿720 (both), B added ฿810 (10% only), both moved a day: ฿1,530, B's addition saved with its returning-customer discount${t.label}`, async () => {
      await settings({ returning: 10 });
      try {
        const who = await customer(shop);
        await returnedOnce(who);
        const c = await coupon({ baht: 90, combinable: true });
        const from = s + t.d;
        const o = await withAddition({ start: day(from), end: day(from + 3), status: "booked", coupon: c, who });
        expect(orderTotal(o.orderId)).toBe(thb(1530));
        const done = await move(o.orderId, dates([o.a, day(from + 1), day(from + 4)], [o.b, day(from + 1), day(from + 4)]));
        expect(done).toEqual(saved(thb(1530), kept(c, 90)));
        expect([chargesOn(o.orderId, o.a), chargesOn(o.orderId, o.b)]).toEqual([`booking ${thb(720)}`, `addition ${thb(810)}`]);
        expect(
          sqlValue(
            `select string_agg(distinct d.value ->> 'source', ',') from platform.order_charges c, jsonb_array_elements(c.snapshot -> 'discounts') d
             where c.order_id = '${o.orderId}' and c.status = 'open' and c.kind = 'addition';`,
          ),
          "the discounts on B's addition",
        ).toBe("returning_customer");
      } finally {
        await settings({});
      }
    });
  }
});

// ================================================================== one part paid

describe("one part paid: each part is changed as it is when changed alone", () => {
  for (const status of statuses)
    for (const t of twins) {
      const s = slot();
      it(`P1 ${status}, a 10% coupon, A paid ฿810, B unpaid, both moved a day: no difference for A, B's charge issued again, ฿900 due (not one −฿90 difference and ฿810 due)${t.label}`, async () => {
        const c = await coupon({ percent: 10 });
        const from = s + t.d;
        const o = await withAddition({ start: day(from), end: day(from + 3), status, coupon: c, paidFirst: thb(810) });
        expect(paidOn(o.orderId)).toBe(`addition 0,booking ${thb(810)}`);
        const done = await move(o.orderId, dates([o.a, day(from + 1), day(from + 4)], [o.b, day(from + 1), day(from + 4)]));
        expect(done).toMatchObject({ answer: "saved", total: thb(1710), coupon: kept(c, 90) });
        expect(await money(o.orderId)).toEqual(due(900));
        expect(differences(o.orderId)).toBe("0 (0 of 0)");
        expect([chargesOfKind(o.orderId, "booking"), chargesOfKind(o.orderId, "addition")]).toEqual(["open 1", "open 1, void 1"]);
        expect(paidOn(o.orderId)).toBe(`addition 0,booking ${thb(810)}`);
      });
    }
  for (const status of statuses)
    for (const t of twins) {
      const s = slot();
      it(`P2 ${status}, a 10% coupon, B paid ฿900, A unpaid, both moved a day: A's charge issued again at ฿810, nothing for B, ฿810 due (not ฿720)${t.label}`, async () => {
        const c = await coupon({ percent: 10 });
        const from = s + t.d;
        const o = await withAddition({ start: day(from), end: day(from + 3), status, coupon: c });
        // A's charge issued again by a change of its own, so that B's is the
        // older open charge and takes the payment.
        expect((await move(o.orderId, dates([o.a, day(from + 1), day(from + 4)]))).answer).toBe("saved");
        await pay(o.orderId, thb(900));
        expect(paidOn(o.orderId)).toBe(`addition ${thb(900)},booking 0`);
        const done = await move(o.orderId, dates([o.a, day(from + 2), day(from + 5)], [o.b, day(from + 1), day(from + 4)]));
        expect(done).toMatchObject({ answer: "saved", total: thb(1710), coupon: kept(c, 90) });
        expect(await money(o.orderId)).toEqual(due(810));
        expect(differences(o.orderId)).toBe("0 (0 of 0)");
        expect([chargesOfKind(o.orderId, "booking"), chargesOfKind(o.orderId, "addition")]).toEqual(["open 1, void 2", "open 1"]);
        expect(paidOn(o.orderId)).toBe(`addition ${thb(900)},booking 0`);
      });
    }
});

// ================================================================== the closure

describe("the split is repricedSet()'s closure: a difference that bills both joins B to the booked part, whole", () => {
  for (const t of twins) {
    const s = slot();
    it(`W1 an order as main left it (paid ฿1,710, one −฿90 difference naming A and B): the next together move stays as it was: ฿1,620, the coupon ฿180, ฿90 credit, nothing counted twice (a pin that can't be red)${t.label}`, async () => {
      // Made through a draft, which is decided whole before and after the
      // fix (issue 122): the coupon on A and B, ฿1,620, the paid charges
      // kept beside one −฿90 difference; then reserved.
      const c = await coupon({ percent: 10 });
      const from = s + t.d;
      const o = await withAddition({ start: day(from), end: day(from + 3), status: "draft", coupon: c });
      await pay(o.orderId, thb(1710));
      const together = (n: number) => dates([o.a, day(from + n), day(from + n + 3)], [o.b, day(from + n), day(from + n + 3)]);
      expect(await move(o.orderId, together(1))).toMatchObject({ answer: "saved", total: thb(1620) });
      const shown = await repriceBooking(await ctxOf(o.orderId), { reserve: true });
      if (!shown.ok) throw new Error(JSON.stringify(shown));
      const r = shown.repriced;
      const reserved = await confirmReserve(
        await ctxOf(o.orderId),
        "reserve",
        { pricedAs: r.pricedAs, total: r.total, was: r.was, couponOff: r.couponOff ?? false },
        send,
      );
      expect(reserved.sent && reserved.answer.ok, JSON.stringify(reserved)).toBe(true);
      const state = () => [
        sqlValue(`select status from platform.orders where id = '${o.orderId}';`),
        orderTotal(o.orderId),
        couponOn(o.orderId),
        chargesOn(o.orderId, o.a),
        chargesOn(o.orderId, o.b),
        // The open differences that bill both A and B.
        sqlValue(
          `select count(*) from platform.order_charges c where c.order_id = '${o.orderId}' and c.kind = 'difference' and c.status = 'open'
             and exists (select 1 from platform.order_lines l where l.charge_id = c.id and l.rental_id = '${o.a}')
             and exists (select 1 from platform.order_lines l where l.charge_id = c.id and l.rental_id = '${o.b}');`,
        ),
      ];
      const was = ["booked", thb(1620), kept(c, 180), `booking ${thb(810)}`, `addition ${thb(900)}`, "1"];
      expect(state()).toEqual(was);
      expect(await money(o.orderId)).toEqual(credit(90));
      const done = await move(o.orderId, together(2));
      expect(done).toEqual(saved(thb(1620), kept(c, 180)));
      expect(done.keys).toEqual(["coupon_amount"]);
      expect(state()).toEqual(was);
      expect(await money(o.orderId)).toEqual(credit(90));
      expect(liveUses(o.orderId)).toBe(String(thb(180)));
    });
  }
});

// ================================================================== the race

// Issue 315 (Mark, 18 Dec 2026): a coupon amount sent to an order whose
// coupon came off between the app's read and the call is a race on a value
// read before the locks: try_again, nothing written, never a raised
// invalid_request. The coupon is taken off by SQL after the preview.
describe("the race: the order's coupon taken off after the app's read", () => {
  for (const what of ["A moved alone", "A and B moved together"] as const)
    for (const status of statuses)
      for (const t of twins) {
        const s = slot();
        it(`RC ${status}, ${what}, a coupon amount sent, the order's coupon gone at the call: try_again, nothing written${t.label}`, async () => {
          const c = await coupon({ percent: 10 });
          const from = s + t.d;
          const o = await withAddition({ start: day(from), end: day(from + 3), status, coupon: c });
          const to: [Date, Date] = [day(from + 1), day(from + 4)];
          const moved = what === "A moved alone" ? dates([o.a, ...to]) : dates([o.a, ...to], [o.b, ...to]);
          const request = requestOf(await previewOf(o.orderId, moved), moved);
          expect(request.coupon_amount, "a coupon amount is sent").toBe(String(thb(90)));
          sql(`update platform.coupon_redemptions set released_at = now() where booking_id = '${o.orderId}' and released_at is null;
               update platform.orders set coupon_id = null, coupon_amount = null where id = '${o.orderId}';`);
          expect(couponOn(o.orderId)).toBe("none");
          const w = before(o.orderId);
          expect(await callRaw("change_rental_dates", { p_order_id: o.orderId, p_request: request })).toBe("refused try_again");
          w.same();
        });
      }
});

// ================================================================== the reverse mix

/** 20270101000700's change_rental_dates(), made change_rental_dates_0700 for one transaction. */
const PRIOR = { file: "20270101000700_platform_added_rental_coupon_untouched.sql", md5: "39d51342e31a4171420fe12602f43dc8" };
function priorDefinition(): string {
  const text = readFileSync(join(__dirname, "..", "..", "..", "..", "supabase", "migrations", PRIOR.file), "utf8").replace(
    /\r\n/g,
    "\n",
  );
  const head = "create or replace function platform.change_rental_dates(";
  const start = text.indexOf(head);
  const statement = text.slice(start, text.indexOf("\n$function$;", start) + "\n$function$;".length);
  const body = statement.slice(statement.indexOf("as $function$") + "as $function$".length, statement.lastIndexOf("$function$"));
  expect(createHash("md5").update(body).digest("hex"), "0700's body").toBe(PRIOR.md5);
  return statement.replace(/--[^\n]*/g, "").replace(head, "create function platform.change_rental_dates_0700(");
}
const claims = () => JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" });
const jsonOf = (v: unknown) => `$req$${JSON.stringify(v)}$req$::jsonb`;

/** One request sent to 0700's function and to today's, each in a transaction rolled back: ok, the order's total, its coupon amount. */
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
  return { prior: answers("change_rental_dates_0700", [priorDefinition()]), now: answers("change_rental_dates", []) };
}

describe("the reverse mix", () => {
  {
    const s = slot();
    it("RM1: this app's together request (a booking charge ฿810, an addition ฿900, coupon_amount 9000, no key) is saved alike by 0700's function and today's: ฿1,710, the coupon ฿90", async () => {
      const c = await coupon({ percent: 10 });
      const o = await withAddition({ start: day(s), end: day(s + 3), status: "booked", coupon: c });
      const moved = dates([o.a, day(s + 1), day(s + 4)], [o.b, day(s + 1), day(s + 4)]);
      const request = requestOf(await previewOf(o.orderId, moved), moved);
      expect((request.charges as { kind: string; total: string }[]).map((ch) => `${ch.kind} ${ch.total}`).sort()).toEqual([
        `addition ${thb(900)}`,
        `booking ${thb(810)}`,
      ]);
      expect([request.coupon_amount, request.coupon_untouched]).toEqual([String(thb(90)), undefined]);
      const answered = bothFunctions(o.orderId, request);
      expect(answered.prior).toEqual(["true", String(thb(1710)), String(thb(90))]);
      expect(answered.now).toEqual(answered.prior);
    });
  }
  {
    const s = slot();
    it("RM2: 0700's app's together request (one booking charge ฿1,620 billing A and B, coupon_amount 18000) is saved alike by 0700's function and today's: ฿1,620, as main today (a pin that can't be red)", async () => {
      // 0700's app merged B into the booking charge. Its request is built
      // from an order where the same two bikes were booked together: one
      // booking charge billing rentals 0 and 1, the coupon on both.
      const c = await coupon({ percent: 10 });
      const [aBike, bBike] = await Promise.all([ownBike(), ownBike()]);
      const o = await withAddition({ start: day(s), end: day(s + 3), status: "booked", coupon: c, aProduct: aBike, bProduct: bBike });
      const whole = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
        channel: "walk_in",
        locationId: shop.locationId,
        customerId: await customer(shop),
        couponCode: c.code,
        lines: [
          { productId: aBike, quantity: 1, start: day(s), end: day(s + 3) },
          { productId: bBike, quantity: 1, start: day(s), end: day(s + 3) },
        ],
        idempotencyKey: randomUUID(),
      });
      if (!whole.ok) throw new Error(JSON.stringify(whole));
      const [wa, wb] = sqlValue(
        `select string_agg(id::text, ',' order by position) from platform.rentals where order_id = '${whole.booking_id}';`,
      ).split(",");
      const to: [Date, Date] = [day(s + 1), day(s + 4)];
      const merged = await previewOf(whole.booking_id, dates([wa, ...to], [wb, ...to]));
      expect((merged.charges as { kind: string; total: string }[]).map((ch) => `${ch.kind} ${ch.total}`)).toEqual([`booking ${thb(1620)}`]);
      expect(merged.couponAmount).toBe(String(thb(180)));
      const mine = sqlValue(
        `select string_agg(id::text, ',' order by created_at, id) from platform.order_charges where order_id = '${o.orderId}' and status = 'open';`,
      ).split(",");
      const request = {
        ...requestOf(merged, dates([o.a, ...to], [o.b, ...to])),
        replace: mine.map((charge_id) => ({ charge_id, allocated: "0" })),
      };
      const answered = bothFunctions(o.orderId, request);
      expect(answered.prior).toEqual(["true", String(thb(1620)), String(thb(180))]);
      expect(answered.now).toEqual(answered.prior);
    });
  }
});
