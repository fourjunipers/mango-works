/**
 * The pencil on a saved order (one-order-page plan, 14.3 to 14.6; migration
 * 20270101004020): every row of 14.3, typed through the code the order page
 * runs (confirmLinePrice()) and stored by change_line_price().
 *
 * The plan's bikes: a Click at ฿250 a day, a CB500X at ฿1,100, an ADV at
 * ฿6,000 a month. VAT is inside the price. Rows with a price above the list
 * need the other half of typed prices.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  changeContext,
  earlyReturnFor,
  extensionFor,
  lateChargeFor,
  repriceBooking,
  swapFor,
  type ChangeContext,
  type PriceChoice,
} from "@/lib/order-changes";
import { nowSent } from "@/lib/order-change-rules";
import type { PriceScope } from "@/lib/line-price-change";
import { confirmLinePrice, linePriceFor, withLinePencils } from "@/lib/line-price-saved";
import type { ShownPrice } from "@/lib/line-price-words";
import { readOrderHistory } from "@/lib/order-data";
import { backFromLink, closeStalePages, readLink } from "@/lib/payments/link";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { closedGate, createTenant, deleteTenant, seenWaitingForLock, sql, sqlBackground, sqlValue, type Db, type TestTenant } from "./helpers";
import { customer, minutes, name, vehicle } from "./order-status";
import { brokenChecks, papers, switchOn, vatOf } from "./papers";
import { openAccount, withPaymentsSecret } from "./payment-books";
import { engineOn, newWorld, pagesOf, refOf } from "./payment-engine";
import { link, payable, press, visitor } from "./payment-link";

vi.setConfig({ testTimeout: 90_000 });
const as = vi.hoisted(() => ({ db: null as unknown }));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => as.db }));

const DAY = 86_400_000;
const thb = (baht: number) => Math.round(baht * 100);

withPaymentsSecret();
let shop: TestTenant;
const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;
let coupon: string;

const settings = async (values: Record<string, unknown>) => {
  const { error } = await owner().rpc("save_pricing_settings", { p_tenant_id: shop.id, p_settings: values as never });
  if (error) throw new Error(error.message);
};
/** Prices with 7% VAT in them, as the plan's figures are. */
const withVat = async (values: Record<string, unknown>) => {
  const { data, error } = await owner().rpc("save_tax_profile", {
    p_tenant_id: shop.id,
    p_profile: { name: name("VAT 700"), rate_bp: 700 },
  } as never);
  if (error) throw new Error(error.message);
  await settings({ ...values, tax_inclusive: true, default_tax_profile_id: data });
};
beforeAll(async () => {
  shop = await createTenant("savedprice", { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" });
  as.db = staff();
  await withVat({ deposit_mode: "none", coupons_enabled: true });
  coupon = `S${Math.random().toString(36).slice(2, 9)}`.toUpperCase();
  const made = await owner().rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: { code: coupon, kind: "percent", percent_bp: 1000, channels: ["staff"], all_products: true },
  } as never);
  if (made.error) throw new Error(made.error.message);
}, 120_000);
afterAll(async () => deleteTenant(shop));

async function bikeAt(baht: number, units = 1, period: "day" | "month" = "day") {
  const own = await vehicle(shop, units);
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: own.id,
    p_settings: { pricing_method: "per_period", price_amount: thb(baht), price_period: period } as never,
  });
  if (error) throw new Error(error.message);
  return own;
}

/** A season of `bp` over the next two weeks, on one bike. */
async function seasonOn(productId: string, bp: number) {
  const date = (days: number) => new Date(Date.now() + 7 * 3_600_000 + days * DAY).toISOString().slice(0, 10);
  const { error } = await owner().rpc("save_price_rule", {
    p_tenant_id: shop.id,
    p_rule: { name: name("Season"), starts_on: date(-1), ends_on: date(14), repeats_yearly: false, adjust_bp: bp, product_ids: [productId] } as never,
  });
  if (error) throw new Error(error.message);
}

type Line = { product: string; start: Date; end: Date };
async function book(lines: Line[], couponCode?: string, customerId?: string) {
  const answer = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: customerId ?? (await customer(shop)),
    lines: lines.map((l) => ({ productId: l.product, start: l.start, end: l.end, quantity: 1 })),
    ...(couponCode ? { couponCode } : {}),
    idempotencyKey: randomUUID(),
  });
  if (!answer.ok) throw new Error(`book: ${JSON.stringify(answer)}`);
  return { orderId: answer.booking_id, rentals: answer.lines.flatMap((l) => l.rental_ids) };
}
async function call(fn: string, args: Record<string, unknown>, db: Db = staff()) {
  const { data, error } = await db.rpc(fn as never, { p_tenant_id: shop.id, ...args } as never);
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as unknown as { ok: boolean; reason?: string } & Record<string, unknown>;
}
async function ctxOf(orderId: string, db: Db = staff()): Promise<ChangeContext> {
  const ctx = await changeContext(db as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}
async function pay(orderId: string, baht: number) {
  expect(
    await call("record_payment", {
      p_payment: { order_id: orderId, amount: thb(baht), method: "cash", kind: "payment", idempotency_key: randomUUID() },
    }),
  ).toMatchObject({ ok: true });
}
async function pickUp(orderId: string) {
  expect(await call("pick_up", { p_order_id: orderId })).toMatchObject({ ok: true });
  sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${orderId}';`);
}

const later = (days = 3) => {
  const start = new Date(Date.now() + 5 * DAY);
  return { start, end: new Date(start.getTime() + days * DAY) };
};
const outNow = (days = 3) => {
  const start = minutes(-60);
  return { start, end: new Date(start.getTime() + days * DAY) };
};

const pencilsOf = async (orderId: string, rental: string) => {
  const ctx = await ctxOf(orderId);
  const read = await withLinePencils(shop.id, ctx.read, ctx.now);
  return (read.pencils ?? []).filter((p) => p.rentalId === rental);
};
/** Types a price as the page does: its pencil, the figures it shows, then Enter. */
async function type(orderId: string, rental: string, baht: number, scope?: PriceScope, db: Db = staff()): Promise<ShownPrice> {
  const pencil = (await pencilsOf(orderId, rental)).at(-1);
  if (!pencil) throw new Error("no pencil");
  const sent = { rentalId: rental, lineId: pencil.lineId, scope: scope ?? pencil.scopes[0], each: thb(baht) };
  const seen = await linePriceFor(await ctxOf(orderId, db), sent);
  if (!seen.ok) throw new Error(seen.reason);
  const before = money(orderId);
  const { answer } = await confirmLinePrice(await ctxOf(orderId, db), sent, seen.shown, (fn, args) =>
    call(fn, Object.fromEntries(Object.entries(args).filter(([k]) => k !== "p_tenant_id")), db) as never,
  );
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  const after = money(orderId);
  // The sentence is the number that is stored.
  expect({ difference: after.total - before.total, balance: after.balance }).toEqual(seen.shown);
  return seen.shown;
}

const money = (orderId: string) =>
  JSON.parse(
    sqlValue(`
      select json_build_object('total', coalesce(sum(c.total), 0), 'balance',
        coalesce(sum(c.total), 0) - coalesce((select sum(case when p.kind = 'refund' then -p.amount else p.amount end)
          from platform.payments p where p.order_id = '${orderId}' and p.kind in ('payment', 'refund')), 0))
      from platform.order_charges c where c.order_id = '${orderId}' and c.status <> 'void';`),
  ) as { total: number; balance: number };
type Stored = { kind: string; amount: number; num: number | null; den: number | null; carried: boolean; once: boolean };
/** The rental's price lines on charges that count, by period. */
const linesOf = (rental: string, chargeKind?: string): Stored[] =>
  JSON.parse(
    sqlValue(`
      select coalesce(json_agg(json_build_object('kind', c.kind, 'amount', l.amount, 'num', l.price_change_num,
        'den', l.price_change_den, 'carried', l.price_change_carried, 'once', l.price_change_once)
        order by l.period_start, l.created_at), '[]')
      from platform.order_lines l join platform.order_charges c on c.id = l.charge_id
      where l.rental_id = '${rental}' and l.kind = 'period' and c.status <> 'void'
        ${chargeKind ? `and c.kind = '${chargeKind}'` : ""};`),
  );
/** What each period of the rental comes to, credits and differences in. */
const months = (rental: string): number[] =>
  JSON.parse(
    sqlValue(`
      select json_agg(x.a order by x.s) from (
        select l.period_start s, sum(l.amount) / 100 a from platform.order_lines l
        join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
        where l.rental_id = '${rental}' group by 1) x;`),
  );
const live = (orderId: string) =>
  JSON.parse(
    sqlValue(`select json_agg(c.kind || ' ' || c.total / 100 order by c.created_at, c.due_at) from platform.order_charges c where c.order_id = '${orderId}' and c.status <> 'void';`),
  ) as string[];

const refund = async (orderId: string, baht: number) => {
  const paid = sqlValue(`select id from platform.payments where order_id = '${orderId}' and kind = 'payment' order by created_at limit 1;`);
  const answer = await call("record_refund", {
    p_refund: { order_id: orderId, amount: thb(baht), method: "cash", payment_id: paid, idempotency_key: randomUUID() },
  }, owner());
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
};
/** A Click of 3 days, booked for later. */
async function click(opts: { paid?: number; units?: number; out?: boolean; couponCode?: string } = {}) {
  const bike = await bikeAt(250, opts.units ?? 1);
  const span = opts.out ? outNow() : later();
  const o = await book([{ product: bike.id, ...span }], opts.couponCode);
  if (opts.paid) await pay(o.orderId, opts.paid);
  if (opts.out) await pickUp(o.orderId);
  return { ...o, ...span, bike, rental: o.rentals[0] };
}
const addMonths = (d: Date, n: number) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes()));
/** An ADV rented for `n` months, `ago` of them over; the first `paid` paid. `ahead`: done before it is picked up. */
async function adv(n: number, ago: number, paid: number, ahead?: (orderId: string, rental: string) => Promise<unknown>) {
  const bike = await bikeAt(6_000, 1, "month");
  const base = new Date();
  // The 5th, so that every month has the day.
  const start = new Date(Date.UTC(base.getUTCFullYear(), base.getUTCMonth() - ago, Math.min(base.getUTCDate(), 5), 2));
  if (start.getTime() > base.getTime() - 3_600_000) start.setUTCMonth(start.getUTCMonth() - 1);
  const end = addMonths(start, n);
  // Booked ahead, then moved back as if it had been picked up on its day.
  const o = await book([{ product: bike.id, start, end }]);
  // Money goes to the oldest charge first; the first month's was made on its day.
  sql(`update platform.order_charges set created_at = '${start.toISOString()}' where order_id = '${o.orderId}' and due_at is null;`);
  if (paid) await pay(o.orderId, paid * 6_000);
  await ahead?.(o.orderId, o.rentals[0]);
  await pickUp(o.orderId);
  return { ...o, start, end, rental: o.rentals[0] };
}
async function extendTo(orderId: string, rental: string, end: Date) {
  const built = await extensionFor(await ctxOf(orderId), rental, end);
  if (!built.ok) throw new Error(`extensionFor: ${JSON.stringify(built)}`);
  const answer = await call("extend_rental", { p_order_id: orderId, p_rental_id: rental, p_request: built.request });
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  return linesOf(rental, "extension").reduce((s, l) => s + l.amount, 0) / 100;
}
async function datesTo(o: { orderId: string; rental: string; start: Date }, days: number, choice?: PriceChoice, db: Db = staff()) {
  const end = new Date(o.start.getTime() + days * DAY);
  const built = await repriceBooking(await ctxOf(o.orderId, db), {
    dates: new Map([[o.rental, { start: o.start, end }]]),
    ...(choice ? { priceChoice: new Map([[o.rental, choice]]) } : {}),
  });
  if (!built.ok) throw new Error(JSON.stringify(built));
  const answer = await call("change_rental_dates", {
    p_order_id: o.orderId,
    p_request: {
      rentals: [{ rental_id: o.rental, starts_at: o.start.toISOString(), ends_at: end.toISOString() }],
      replace: built.repriced.replace,
      priced_as: built.repriced.pricedAs,
      charges: built.repriced.charges,
    },
  }, db);
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  return money(o.orderId).total / 100;
}

describe("the bill as it is (14.3, rows 1 to 7)", () => {
  it.each([
    [1, 220, 660],
    [2, 300, 900],
  ])("row %i: not paid, ฿%i a day: charged again at ฿%i", async (_row, each, total) => {
    const o = await click();
    expect(await type(o.orderId, o.rental, each)).toEqual({ difference: thb(total - 750), balance: thb(total) });
    expect(live(o.orderId)).toEqual([`booking ${total}`]);
  });
  it.each([
    [3, 220, -90],
    [4, 300, 150],
  ])("row %i: paid ฿750, ฿%i a day: ฿%i beside it; the paid charge stays", async (_row, each, moved) => {
    const o = await click({ paid: 750 });
    expect(await type(o.orderId, o.rental, each)).toEqual({ difference: thb(moved), balance: thb(moved) });
    expect(live(o.orderId)).toEqual(["booking 750", `difference ${moved}`]);
  });
  it("row 5: ฿300 of ฿750 paid, ฿220 a day: ฿90 less, ฿360 to pay", async () => {
    const o = await click({ paid: 300 });
    expect(await type(o.orderId, o.rental, 220)).toEqual({ difference: thb(-90), balance: thb(360) });
  });
  it("rows 1 and 3 on a running order", async () => {
    const open = await click({ out: true });
    expect((await type(open.orderId, open.rental, 220)).balance).toBe(thb(660));
    const paid = await click({ out: true, paid: 750 });
    expect((await type(paid.orderId, paid.rental, 220)).balance).toBe(thb(-90));
  });
});

describe("discounts, seasons and other bikes (rows 8 to 12)", () => {
  it("row 8: a coupon of 10%, ฿200 a day: ฿600; the coupon's ฿75 stays and the own price takes ฿75 more", async () => {
    const o = await click({ couponCode: coupon });
    expect(money(o.orderId).total).toBe(thb(675));
    await type(o.orderId, o.rental, 200);
    expect(linesOf(o.rental)).toMatchObject([{ amount: thb(600), num: 7500, den: 67500 }]);
    expect(sqlValue(`select count(*) from platform.coupon_redemptions where booking_id = '${o.orderId}' and released_at is null;`)).toBe("1");
  });
  it("row 9: a returning customer's 10%: the same as row 8", async () => {
    await settings({ returning_enabled: true, returning_percent_bp: 1000, returning_rentals_needed: 1 });
    try {
      const who = await customer(shop);
      const past = await bikeAt(100);
      const first = await book([{ product: past.id, ...outNow(1) }], undefined, who);
      await pickUp(first.orderId);
      expect(await call("return_rental", { p_order_id: first.orderId, p_rental_id: first.rentals[0], p_request: {} })).toMatchObject({ ok: true });
      const bike = await bikeAt(250);
      const o = await book([{ product: bike.id, ...later() }], undefined, who);
      expect(money(o.orderId).total).toBe(thb(675));
      await type(o.orderId, o.rentals[0], 200);
      expect(linesOf(o.rentals[0])).toMatchObject([{ amount: thb(600), num: 7500, den: 67500 }]);
    } finally {
      await settings({ returning_enabled: false });
    }
  });
  it("row 10: high season ฿300 a day (฿900), ฿250 typed: ฿750, against the season's price", async () => {
    const bike = await bikeAt(250);
    await seasonOn(bike.id, 2000);
    const o = await book([{ product: bike.id, ...later() }]);
    expect(money(o.orderId).total).toBe(thb(900));
    await type(o.orderId, o.rentals[0], 250);
    expect(linesOf(o.rentals[0])).toMatchObject([{ amount: thb(750), num: 15000, den: 90000 }]);
    const said = (await readOrderHistory(shop.id, o.orderId)).find((e) => e.event === "change_line_price");
    expect(said?.detail.percent_bp).toBe(-1667);
  });
  it("row 11: Click and CB500X on one open charge: ฿3,960, the CB500X as booked", async () => {
    const [a, b] = [await bikeAt(250), await bikeAt(1_100)];
    const span = later();
    const o = await book([{ product: a.id, ...span }, { product: b.id, ...span }]);
    await type(o.orderId, o.rentals[0], 220);
    expect(live(o.orderId)).toEqual(["booking 3960"]);
    expect(linesOf(o.rentals[1])).toMatchObject([{ amount: thb(3_300), num: null }]);
  });
  it("row 12: the same, paid: ฿90 that names the Click alone", async () => {
    const [a, b] = [await bikeAt(250), await bikeAt(1_100)];
    const span = later();
    const o = await book([{ product: a.id, ...span }, { product: b.id, ...span }]);
    await pay(o.orderId, 4_050);
    expect(await type(o.orderId, o.rentals[0], 220)).toEqual({ difference: thb(-90), balance: thb(-90) });
    expect(
      sqlValue(`select string_agg(distinct l.rental_id::text, ',') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${o.orderId}' and c.kind = 'difference';`),
    ).toBe(o.rentals[0]);
  });
});

describe("a rental billed by the month (rows 13, 14, 15, 25, 26)", () => {
  it("row 13: months 1 and 2 paid, 3 open, This month ฿5,500: month 3 alone", async () => {
    const o = await adv(5, 2, 2);
    const before = months(o.rental);
    expect(before).toEqual([6000, 6000, 6000, 6000, 6000]);
    // The two paid months that are over have no pencil; the running one has both.
    expect((await pencilsOf(o.orderId, o.rental)).map((p) => p.scopes)).toEqual([["from", "month"]]);
    expect((await type(o.orderId, o.rental, 5_500, "month")).difference).toBe(thb(-500));
    expect(months(o.rental)).toEqual([6000, 6000, 5500, 6000, 6000]);
    expect(linesOf(o.rental).filter((l) => l.num !== null)).toMatchObject([{ once: true, amount: thb(5_500) }]);
  });
  it("row 14: From now on: month 3 and every later one", async () => {
    const o = await adv(5, 2, 2);
    expect((await type(o.orderId, o.rental, 5_500, "from")).difference).toBe(thb(-1_500));
    expect(months(o.rental)).toEqual([6000, 6000, 5500, 5500, 5500]);
    expect(linesOf(o.rental).every((l) => !l.once)).toBe(true);
  });
  it("row 15: month 3 paid too: ฿500 on month 3", async () => {
    const o = await adv(4, 2, 3);
    await type(o.orderId, o.rental, 5_500, "month");
    expect(months(o.rental)).toEqual([6000, 6000, 5500, 6000]);
    expect(live(o.orderId).filter((c) => c.startsWith("difference"))).toEqual(["difference -500"]);
  });
  it("row 25: This month, then a month more: ฿6,000", async () => {
    const o = await adv(3, 2, 2);
    await type(o.orderId, o.rental, 5_500, "month");
    expect(await extendTo(o.orderId, o.rental, addMonths(o.start, 4))).toBe(6_000);
  });
  it("row 26: From now on, then a month more: ฿5,500", async () => {
    const o = await adv(4, 2, 2);
    await type(o.orderId, o.rental, 5_500, "from");
    expect(await extendTo(o.orderId, o.rental, addMonths(o.start, 5))).toBe(5_500);
  });
  it("From now on after This month: the month is the rental's price again", async () => {
    const o = await adv(4, 2, 2);
    await type(o.orderId, o.rental, 5_500, "month");
    await type(o.orderId, o.rental, 5_000, "from");
    expect(months(o.rental)).toEqual([6000, 6000, 5000, 5000]);
    expect(await extendTo(o.orderId, o.rental, addMonths(o.start, 5))).toBe(5_000);
  });
  it("another bike's change writes the charge again and leaves a one-month price as it is", async () => {
    const [a, c] = [await bikeAt(6_000, 1, "month"), await bikeAt(250)];
    const start = minutes(-60);
    const o = await book([
      { product: a.id, start, end: addMonths(start, 3) },
      { product: c.id, start, end: new Date(start.getTime() + 3 * DAY) },
    ]);
    await pickUp(o.orderId);
    await type(o.orderId, o.rentals[0], 5_500, "month");
    await type(o.orderId, o.rentals[1], 220);
    expect(months(o.rentals[0])).toEqual([5500, 6000, 6000]);
    expect(linesOf(o.rentals[0])[0]).toMatchObject({ once: true });
    expect(await extendTo(o.orderId, o.rentals[0], addMonths(start, 4))).toBe(6_000);
  });
});

describe("a month's own price, and Restore", () => {
  /** An ADV for three months from now on, the first month's price typed. */
  const typed = async () => {
    const bike = await bikeAt(6_000, 1, "month");
    const start = minutes(10);
    const o = await book([{ product: bike.id, start, end: addMonths(start, 3) }]);
    const rental = o.rentals[0];
    await type(o.orderId, rental, 5_500, "month");
    expect(months(rental)).toEqual([5500, 6000, 6000]);
    return { ...o, start, rental };
  };
  const cancels = (orderId: string) => call("cancel_order", { p_order_id: orderId });
  /** Its lines and charges, every number and mark. */
  const whole = (o: { orderId: string; rental: string }) => ({
    lines: linesOf(o.rental), months: months(o.rental), charges: live(o.orderId), money: money(o.orderId),
  });

  it.each(["booking_page", "walk_in"])("This month on a booking that comes back by Restore (%s): the same prices, the same months", async (channel) => {
    const o = await typed();
    sql(`update platform.orders set channel = '${channel}' where id = '${o.orderId}';`);
    const before = whole(o);
    expect(await cancels(o.orderId)).toMatchObject({ ok: true });
    expect(await call("restore_order", { p_order_id: o.orderId })).toMatchObject({
      ok: true, status: channel === "booking_page" ? "booked" : "draft",
    });
    expect(whole(o)).toEqual(before);
    if (channel === "walk_in") return;
    // And the month after the last one is at the list price still.
    await pickUp(o.orderId);
    expect(await extendTo(o.orderId, o.rental, addMonths(o.start, 4))).toBe(6_000);
  });
});

describe("a payment link whose page is open while the price of a paid line changes", () => {
  beforeAll(() => void openAccount(shop));
  /** ฿750, ฿250 of it paid at the counter; the link's page asks for the other ฿500. */
  const pageOpen = async () => {
    const engine = engineOn(newWorld());
    const o = await click({ paid: 250 });
    const { secret } = await link(shop, o.orderId);
    await press(engine, secret);
    expect(payable(o.orderId)).toEqual([thb(500)]);
    return { ...o, engine, secret, stale: () => closeStalePages(engine, { tenantId: shop.id, orderId: o.orderId }) };
  };

  it("down: closed, it could take too much; the link then asks for less", async () => {
    const o = await pageOpen();
    expect((await type(o.orderId, o.rental, 200)).difference).toBe(thb(-150));
    expect(await o.stale()).toBe(1);
    expect(payable(o.orderId)).toEqual([]);
    expect(await readLink(o.engine, o.secret, visitor())).toMatchObject({ state: "pay", amount: thb(350) });
    await press(o.engine, o.secret);
    expect(payable(o.orderId)).toEqual([thb(350)]);
  });

  it("up: it stays, and once it is paid the link asks for the rest", async () => {
    const world = newWorld();
    const engine = engineOn(world);
    const o = await click({ paid: 250 });
    const { secret } = await link(shop, o.orderId);
    await press(engine, secret);
    expect((await type(o.orderId, o.rental, 300)).difference).toBe(thb(150));
    expect(await closeStalePages(engine, { tenantId: shop.id, orderId: o.orderId })).toBe(0);
    expect(payable(o.orderId)).toEqual([thb(500)]);
    world.customer.pays(refOf(pagesOf(o.orderId)[0].id), { method: "promptpay" });
    expect(await backFromLink(engine, secret, visitor())).toMatchObject({ state: "pay", amount: thb(150) });
    expect(money(o.orderId).balance).toBe(thb(150));
  });
});

describe("what comes after a price changed (rows 16 to 24)", () => {
  it("row 16: two days more: ฿440", async () => {
    const o = await click({ out: true });
    await type(o.orderId, o.rental, 220);
    expect(await extendTo(o.orderId, o.rental, new Date(o.end.getTime() + 2 * DAY))).toBe(440);
  });
  it("row 17: one day more before pickup: ฿220 a day without a question", async () => {
    const o = await click();
    await type(o.orderId, o.rental, 220);
    expect(await datesTo(o, 4)).toBe(880);
  });
  it("row 18: one day less: the list, or kept", async () => {
    const o = await click();
    await type(o.orderId, o.rental, 220);
    expect(await datesTo(o, 2, "keep")).toBe(440);
    const p = await click();
    await type(p.orderId, p.rental, 220);
    expect(await datesTo(p, 2, "recalculate")).toBe(500);
  });
  it("row 19: another model is at its list price; row 19a: another Click keeps ฿220", async () => {
    const o = await click({ out: true, units: 2 });
    await type(o.orderId, o.rental, 220);
    const cb = await bikeAt(1_100);
    const to = (unitId: string) =>
      ctxOf(o.orderId).then((ctx) => swapFor(ctx, o.rental, nowSent(), { unitId, option: "remainder", leftover: "credit", repair: false }));
    const other = await to(cb.units[0]);
    if (!other.ok) throw new Error(JSON.stringify(other));
    expect(other.preview.newCharged).toBe(thb(2_200));
    const twin = sqlValue(
      `select u.id from platform.units u where u.product_id = '${o.bike.id}' and not exists (select 1 from platform.unit_blocks b where b.unit_id = u.id);`,
    );
    const same = await to(twin);
    if (!same.ok) throw new Error(JSON.stringify(same));
    expect(same.preview.samePrice).toBe(true);
  });
  it("row 20: back early, 5 days paid, 3 used: the list ฿750, or kept ฿660", async () => {
    const bike = await bikeAt(250);
    const start = new Date(Date.now() - 3 * DAY + 3_600_000);
    const o = await book([{ product: bike.id, start, end: new Date(start.getTime() + 5 * DAY) }]);
    await pickUp(o.orderId);
    await type(o.orderId, o.rentals[0], 220);
    await pay(o.orderId, 1_100);
    const credit = async (choice: PriceChoice) => {
      const built = await earlyReturnFor(await ctxOf(o.orderId), o.rentals[0], new Date(), "credit", choice);
      if (!built.ok) throw new Error(JSON.stringify(built));
      const sum = (c?: { total: unknown }[]) => (c ?? []).reduce((s, x) => s + Number(x.total), 0);
      return (sum([built.request.charge as never]) + sum(built.request.charges as never)) / 100;
    };
    expect(await credit("recalculate")).toBe(-350);
    expect(await credit("keep")).toBe(-440);
  });
  it("row 21: one day late: ฿220", async () => {
    const o = await click({ out: true });
    await type(o.orderId, o.rental, 220);
    const built = await lateChargeFor(await ctxOf(o.orderId), o.rental, new Date(o.end.getTime() + DAY - 60_000));
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview.amount).toBe(thb(220));
  });
  it("row 22: the paid order canceled: ฿660 too much", async () => {
    const o = await click();
    await type(o.orderId, o.rental, 220);
    await pay(o.orderId, 660);
    expect(await call("cancel_order", { p_order_id: o.orderId, p_cancel_reason: "customer_request" })).toMatchObject({ ok: true });
    expect(money(o.orderId).balance).toBe(thb(-660));
  });
  it("row 23: ฿220, then ฿240: ฿720 to pay; paid ฿660, ฿60 more", async () => {
    const open = await click();
    await type(open.orderId, open.rental, 220);
    expect((await type(open.orderId, open.rental, 240)).balance).toBe(thb(720));
    const paid = await click();
    await type(paid.orderId, paid.rental, 220);
    await pay(paid.orderId, 660);
    expect(await type(paid.orderId, paid.rental, 240)).toEqual({ difference: thb(60), balance: thb(60) });
    expect(live(paid.orderId)).toEqual(["booking 660", "difference 60"]);
  });
  it("row 24: back to the list: ฿750 to pay; paid ฿660, ฿90 more; and an added day is at the list again", async () => {
    const open = await click();
    await type(open.orderId, open.rental, 220);
    expect((await type(open.orderId, open.rental, 250)).balance).toBe(thb(750));
    expect(await datesTo(open, 4)).toBe(1_000);
    const paid = await click({ out: true });
    await type(paid.orderId, paid.rental, 220);
    await pay(paid.orderId, 660);
    expect((await type(paid.orderId, paid.rental, 250)).difference).toBe(thb(90));
    expect(await extendTo(paid.orderId, paid.rental, new Date(paid.end.getTime() + DAY))).toBe(250);
  });
});

describe("a raised price afterwards (rows 16 to 24)", () => {
  it("rows 16 and 21: two days more ฿600, a day late ฿300", async () => {
    const o = await click({ out: true });
    await type(o.orderId, o.rental, 300);
    const late = await lateChargeFor(await ctxOf(o.orderId), o.rental, new Date(o.end.getTime() + DAY - 60_000));
    if (!late.ok) throw new Error(JSON.stringify(late));
    expect(late.preview.amount).toBe(thb(300));
    expect(await extendTo(o.orderId, o.rental, new Date(o.end.getTime() + 2 * DAY))).toBe(600);
  });
  it("row 17: one day more before pickup: ฿1,200", async () => {
    const o = await click();
    await type(o.orderId, o.rental, 300);
    expect(await datesTo(o, 4)).toBe(1_200);
  });
  it("row 18: one day less: kept ฿600, or the list ฿500", async () => {
    for (const [choice, total] of [["keep", 600], ["recalculate", 500]] as const) {
      const o = await click();
      await type(o.orderId, o.rental, 300);
      expect(await datesTo(o, 2, choice)).toBe(total);
    }
  });
  it("row 20: back early, 5 days paid ฿1,500, 3 used: kept ฿600 back, the list ฿750 back", async () => {
    const bike = await bikeAt(250);
    const start = new Date(Date.now() - 3 * DAY + 3_600_000);
    const o = await book([{ product: bike.id, start, end: new Date(start.getTime() + 5 * DAY) }]);
    await pickUp(o.orderId);
    await type(o.orderId, o.rentals[0], 300);
    await pay(o.orderId, 1_500);
    const credit = async (choice: PriceChoice) => {
      const built = await earlyReturnFor(await ctxOf(o.orderId), o.rentals[0], new Date(), "credit", choice);
      if (!built.ok) throw new Error(JSON.stringify(built));
      const sum = (c?: { total: unknown }[]) => (c ?? []).reduce((all, x) => all + Number(x.total), 0);
      return (sum([built.request.charge as never]) + sum(built.request.charges as never)) / 100;
    };
    expect(await credit("keep")).toBe(-600);
    expect(await credit("recalculate")).toBe(-750);
  });
  it("row 23: ฿300, then ฿240, not paid: ฿720", async () => {
    const o = await click();
    await type(o.orderId, o.rental, 300);
    expect((await type(o.orderId, o.rental, 240)).balance).toBe(thb(720));
  });
  it("row 22: the paid order canceled: ฿900 too much", async () => {
    const o = await click();
    await type(o.orderId, o.rental, 300);
    await pay(o.orderId, 900);
    expect(await call("cancel_order", { p_order_id: o.orderId, p_cancel_reason: "customer_request" })).toMatchObject({ ok: true });
    expect(money(o.orderId).balance).toBe(thb(-900));
  });
  it("row 24: paid ฿900, back to the list: ฿150 too much", async () => {
    const o = await click();
    await type(o.orderId, o.rental, 300);
    await pay(o.orderId, 900);
    expect(await type(o.orderId, o.rental, 250)).toEqual({ difference: thb(-150), balance: thb(-150) });
  });
});

describe("the papers (rows 6 and 7)", () => {
  let first: TestTenant;
  beforeAll(async () => {
    // A shop of its own, with papers on: the others' payments make none.
    first = shop;
    shop = await createTenant("savedpapers", { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" });
    as.db = staff();
    await withVat({ deposit_mode: "none", coupons_enabled: false });
    await switchOn(shop);
  }, 120_000);
  afterAll(async () => {
    const broken = brokenChecks(shop);
    await deleteTenant(shop);
    shop = first;
    as.db = staff();
    expect(broken).toEqual([]);
  });
  it("row 6: the invoice stays; the refund's credit note is ฿90, for a price changed", async () => {
    const o = await click({ paid: 750 });
    const invoice = (await papers(o.orderId))[0];
    await type(o.orderId, o.rental, 220);
    expect(await papers(o.orderId)).toEqual([invoice]);
    await refund(o.orderId, 90);
    const all = await papers(o.orderId);
    expect(all.map((p) => [p.kind, p.total])).toEqual([[invoice.kind, thb(750)], ["CN", thb(90)]]);
    expect(JSON.stringify(all[1])).toContain("price_changed");
  });
  it("row 6, kept: no paper", async () => {
    const o = await click({ paid: 750 });
    await type(o.orderId, o.rental, 220);
    const kept = await call("write_off_credit", { p_order_id: o.orderId, p_note: "Kept" }, owner());
    expect(kept, JSON.stringify(kept)).toMatchObject({ ok: true });
    expect(await papers(o.orderId)).toHaveLength(1);
  });
  it("row 7: ฿300: a second invoice of ฿150 when it is paid", async () => {
    const o = await click({ paid: 750 });
    await type(o.orderId, o.rental, 300);
    expect(await papers(o.orderId)).toHaveLength(1);
    await pay(o.orderId, 150);
    const all = await papers(o.orderId);
    expect(all.map((p) => p.total)).toEqual([thb(750), thb(150)]);
    expect(vatOf(all[1])).toBe(981);
  });
});

describe("the deposit, History and the pencil's place (14.4, 14.8)", () => {
  it("the deposit asked is not moved by a price", async () => {
    await settings({ deposit_mode: "fixed_per_order", deposit_amount: thb(5_000) });
    try {
      const o = await click({ paid: 750 });
      const asked = () => sqlValue(`select (platform_private.order_money_core('${shop.id}', '${o.orderId}'))::text;`);
      const due = () => /"deposit_due": ?(\d+)/.exec(asked())?.[1];
      expect(due()).toBe(String(thb(5_000)));
      await type(o.orderId, o.rental, 220);
      expect(due()).toBe(String(thb(5_000)));
    } finally {
      await settings({ deposit_mode: "none" });
    }
  });
  it("History says each change once, by whom, and nothing beside it", async () => {
    const o = await click({ paid: 750 });
    await type(o.orderId, o.rental, 220);
    await type(o.orderId, o.rental, 250);
    const events = (await readOrderHistory(shop.id, o.orderId)).filter((e) => e.event.includes("price"));
    expect(events.map((e) => e.event)).toEqual(["change_line_price", "change_line_price"]);
    expect(events[0].detail).toMatchObject({ each: thb(220), per: "day", scope: "line", back_to_list: false, percent_bp: -1200 });
    expect(events[1].detail).toMatchObject({ back_to_list: true });
    expect(events[0].by).not.toBeNull();
  });
  it("no pencil without the permission, on a canceled order, or once it is back", async () => {
    const o = await click();
    expect(await pencilsOf(o.orderId, o.rental)).toMatchObject([{ each: thb(250), list: thb(250), scopes: ["line"], typed: false }]);
    sql(`update platform.tenants set staff_can_change_price = false where id = '${shop.id}';`);
    try {
      expect(await pencilsOf(o.orderId, o.rental)).toEqual([]);
    } finally {
      sql(`update platform.tenants set staff_can_change_price = true where id = '${shop.id}';`);
    }
    await call("cancel_order", { p_order_id: o.orderId, p_cancel_reason: "customer_request" });
    expect(await pencilsOf(o.orderId, o.rental)).toEqual([]);
  });
});

describe("what change_line_price() refuses, with nothing written", () => {
  /** The request the page would send for ฿220, and a send of it with something changed. */
  async function ready(opts: Parameters<typeof click>[0] = {}) {
    const o = await click(opts);
    const [pencil] = await pencilsOf(o.orderId, o.rental);
    const sent = { rentalId: o.rental, lineId: pencil.lineId, scope: "line" as const, each: thb(220) };
    const seen = await linePriceFor(await ctxOf(o.orderId), sent);
    if (!seen.ok) throw new Error(seen.reason);
    let request: Record<string, unknown> = {};
    await confirmLinePrice(await ctxOf(o.orderId), sent, seen.shown, async (_fn, args) => {
      request = args.p_request as Record<string, unknown>;
      return { ok: true };
    });
    const send = (over: Record<string, unknown> = {}, db?: Db) =>
      call("change_line_price", { p_order_id: o.orderId, p_request: { ...request, ...over } }, db);
    return { ...o, sent, shown: seen.shown, request, send };
  }
  const written = (orderId: string) =>
    sqlValue(`select count(*) || '/' || count(*) filter (where status = 'void') || '/' || (select count(*) from platform.audit_events where entity_id = '${orderId}') from platform.order_charges where order_id = '${orderId}';`);

  it("money came in, or the charge changed, since it was read: charges_changed", async () => {
    const o = await ready();
    await pay(o.orderId, 100);
    const before = written(o.orderId);
    expect(await o.send()).toEqual({ ok: false, reason: "charges_changed" });
    expect(await o.send({ seen: [] })).toEqual({ ok: false, reason: "charges_changed" });
    expect(written(o.orderId)).toBe(before);
  });
  it("sent twice: once stored, then charges_changed", async () => {
    const o = await ready({ paid: 750 });
    expect(await o.send()).toMatchObject({ ok: true });
    const before = written(o.orderId);
    expect(await o.send()).toEqual({ ok: false, reason: "charges_changed" });
    expect(written(o.orderId)).toBe(before);
  });
  it("figures other than the ones shown: total_changed, and nothing is sent", async () => {
    const o = await ready({ paid: 750 });
    const done = await confirmLinePrice(await ctxOf(o.orderId), o.sent, { ...o.shown, balance: 0 }, () => {
      throw new Error("sent");
    });
    expect(done).toEqual({ sent: false, answer: { ok: false, reason: "total_changed" } });
  });
  it("no permission, another shop, and a member who takes no money", async () => {
    const o = await ready();
    const before = written(o.orderId);
    sql(`update platform.tenants set staff_can_change_price = false where id = '${shop.id}';`);
    try {
      expect(await o.send()).toEqual({ ok: false, reason: "price_change_not_allowed" });
    } finally {
      sql(`update platform.tenants set staff_can_change_price = true where id = '${shop.id}';`);
    }
    expect(await o.send({}, shop.members.mechanic.db)).toEqual({ ok: false, reason: "not_allowed" });
    expect(written(o.orderId)).toBe(before);
  });
  it("another rental's price, a charge left out, or an unknown key can't ride along", async () => {
    const o = await ready({ paid: 750 });
    const before = written(o.orderId);
    await expect(o.send({ notes: "x" })).rejects.toThrow("22023");
    await expect(o.send({ scope: "all" })).rejects.toThrow("22023");
    await expect(o.send({ charges: [], replace: [] })).rejects.toThrow("22023");
    expect(await o.send({ rental_id: randomUUID() })).toEqual({ ok: false, reason: "rental_not_open" });
    expect(written(o.orderId)).toBe(before);
  });
  it("a charge whose lines are another bike's: refused", async () => {
    const [a, b] = [await bikeAt(250), await bikeAt(250)];
    const span = later();
    const o = await book([{ product: a.id, ...span }, { product: b.id, ...span }]);
    const [pencil] = await pencilsOf(o.orderId, o.rentals[0]);
    const sent = { rentalId: o.rentals[0], lineId: pencil.lineId, scope: "line" as const, each: thb(220) };
    const seen = await linePriceFor(await ctxOf(o.orderId), sent);
    if (!seen.ok) throw new Error(seen.reason);
    const before = written(o.orderId);
    await expect(
      confirmLinePrice(await ctxOf(o.orderId), sent, seen.shown, (fn, args) =>
        call(fn, {
          p_order_id: o.orderId,
          p_request: { ...(args.p_request as object), rental_id: o.rentals[1] },
        }) as never,
      ),
    ).rejects.toThrow("22023");
    expect(written(o.orderId)).toBe(before);
  });
  it("back or canceled: not open any more", async () => {
    const o = await ready();
    await call("cancel_order", { p_order_id: o.orderId, p_cancel_reason: "customer_request" });
    expect((await o.send()).ok).toBe(false);
  });
});

/** An ADV for 3 months and a Click for 3 days on one charge, booked for later. */
async function advAndClick(paid?: number) {
  const [a, c] = [await bikeAt(6_000, 1, "month"), await bikeAt(250)];
  let { start } = later();
  // A day that every month has.
  while (start.getUTCDate() > 27) start = new Date(start.getTime() + DAY);
  const o = await book([
    { product: a.id, start, end: addMonths(start, 3) },
    { product: c.id, start, end: new Date(start.getTime() + 3 * DAY) },
  ]);
  if (paid) await pay(o.orderId, paid);
  return { orderId: o.orderId, start, adv: o.rentals[0], click: { orderId: o.orderId, rental: o.rentals[1], start } };
}
/** Who typed each price in force of a rental, by period. */
const typedBy = (rental: string) =>
  JSON.parse(
    sqlValue(`
      select json_agg(l.override_by order by l.period_start) from platform.order_lines l
      join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
      where l.rental_id = '${rental}' and l.kind = 'period' and not platform_private.line_taken_back(l.id);`),
  ) as (string | null)[];
const withoutPriceRight = async (run: () => Promise<unknown>) => {
  sql(`update platform.tenants set staff_can_change_price = false where id = '${shop.id}';`);
  try {
    await run();
  } finally {
    sql(`update platform.tenants set staff_can_change_price = true where id = '${shop.id}';`);
  }
};

/**
 * Not so yet: store_charges() knows one typed price for a whole rental and asks
 * for the permission on a month with another one. When it can, these four go
 * red: take ".fails" off.
 */
describe("a member who may not change prices moves another bike's return", () => {
  const moved = async (o: Awaited<ReturnType<typeof advAndClick>>, advMonths: number[]) => {
    expect(months(o.adv)).toEqual(advMonths);
    await withoutPriceRight(() => datesTo(o.click, 4));
    expect(months(o.adv)).toEqual(advMonths);
    expect(months(o.click.rental).reduce((sum, x) => sum + x, 0)).toBe(1_000);
  };
  it.fails("a This month price on the same open charge", async () => {
    const o = await advAndClick();
    await type(o.orderId, o.adv, 5_500, "month");
    await moved(o, [5500, 6000, 6000]);
    expect(linesOf(o.adv)[0]).toMatchObject({ once: true });
  });
  it.fails("a This month price on the same paid charge", async () => {
    const o = await advAndClick();
    await type(o.orderId, o.adv, 5_500, "month");
    await pay(o.orderId, 6_250);
    await moved(o, [5500, 6000, 6000]);
  });
  it.fails("a This month price typed beside a charge that was paid", async () => {
    const o = await advAndClick(6_750);
    await type(o.orderId, o.adv, 5_500, "month");
    await moved(o, [5500, 6000, 6000]);
  });
  it.fails("a month at the list before From now on", async () => {
    const o = await advAndClick();
    await type(o.orderId, o.adv, 5_500, "from");
    await type(o.orderId, o.adv, 6_000, "month");
    await moved(o, [6000, 5500, 5500]);
  });
});

describe("This month back at the list, on the last month", () => {
  const extended = (o: { orderId: string; rental: string; start: Date }) => extendTo(o.orderId, o.rental, addMonths(o.start, 4));
  it("From now on ฿5,500, the last month ฿6,000: a month more is ฿5,500", async () => {
    const o = await adv(3, 2, 0, (id, rental) => type(id, rental, 5_500, "from"));
    await type(o.orderId, o.rental, 6_000, "month");
    expect(months(o.rental)).toEqual([5500, 5500, 6000]);
    expect(await extended(o)).toBe(5_500);
  });
  it("the same, the last month paid at ฿5,500", async () => {
    const o = await adv(3, 2, 0, async (id, rental) => {
      await type(id, rental, 5_500, "from");
      await pay(id, 16_500);
    });
    expect((await type(o.orderId, o.rental, 6_000, "month")).difference).toBe(thb(500));
    expect(await extended(o)).toBe(5_500);
  });
  it("the same, paid at ฿6,000 before: nothing new is charged, and a month more is ฿5,500", async () => {
    const o = await adv(3, 2, 3, (id, rental) => type(id, rental, 5_500, "from"));
    await type(o.orderId, o.rental, 6_000, "month");
    expect(months(o.rental)).toEqual([5500, 5500, 6000]);
    expect(await extended(o)).toBe(5_500);
  });
  it("This month ฿5,500 and back to ฿6,000, nothing typed for later: a month more is ฿6,000", async () => {
    const o = await adv(3, 2, 2);
    await type(o.orderId, o.rental, 5_500, "month");
    await type(o.orderId, o.rental, 6_000, "month");
    expect(await extended(o)).toBe(6_000);
  });
  it("another model after it: a month more is that model's list price", async () => {
    const o = await adv(3, 2, 0, (id, rental) => type(id, rental, 5_500, "from"));
    await type(o.orderId, o.rental, 6_000, "month");
    const other = await bikeAt(9_000, 1, "month");
    const built = await swapFor(await ctxOf(o.orderId), o.rental, nowSent(), {
      unitId: other.units[0], option: "remainder", leftover: "credit", repair: false,
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call("swap_rental_unit", { p_order_id: o.orderId, p_rental_id: o.rental, p_request: built.request });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(await extended(o)).toBe(9_000);
  });
});

describe("a line that is only written again", () => {
  const [ploy, nok] = [() => shop.members.staff.id, () => shop.members.owner.id];
  it("keeps the name of who typed its price, and History says nothing new of it", async () => {
    const [a, b] = [await bikeAt(1_100), await bikeAt(250)];
    const span = later();
    const o = await book([{ product: a.id, ...span }, { product: b.id, ...span }]);
    await type(o.orderId, o.rentals[0], 1_000);
    await type(o.orderId, o.rentals[1], 220, undefined, owner());
    expect(typedBy(o.rentals[0])).toEqual([ploy()]);
    expect(typedBy(o.rentals[1])).toEqual([nok()]);
    // A price typed by somebody else is theirs, also one it had before.
    await type(o.orderId, o.rentals[0], 900, undefined, owner());
    expect(typedBy(o.rentals[0])).toEqual([nok()]);
    await type(o.orderId, o.rentals[0], 1_000, undefined, owner());
    expect(typedBy(o.rentals[0])).toEqual([nok()]);
    const events = (await readOrderHistory(shop.id, o.orderId)).filter((e) => e.event.includes("price"));
    expect(events.map((e) => e.event)).toEqual(Array(4).fill("change_line_price"));
  });
  it("also when a manager moves another bike's return", async () => {
    const o = await advAndClick();
    await type(o.orderId, o.adv, 5_500, "month");
    await datesTo(o.click, 4, undefined, owner());
    expect(typedBy(o.adv)).toEqual([ploy(), null, null]);
    expect(linesOf(o.adv)[0]).toMatchObject({ once: true });
  });
});

describe("one change after another", () => {
  it("a paid line lower, then back to the list: the charge as it was, and an added day at the list", async () => {
    const o = await click({ paid: 750, out: true });
    await type(o.orderId, o.rental, 220);
    expect(await type(o.orderId, o.rental, 250)).toEqual({ difference: thb(90), balance: 0 });
    expect(live(o.orderId)).toEqual(["booking 750"]);
    expect(await extendTo(o.orderId, o.rental, new Date(o.end.getTime() + DAY))).toBe(250);
  });
  it("฿90 given back, then ฿240 a day, then ฿200: each against what the line is now", async () => {
    const o = await click({ paid: 750 });
    await type(o.orderId, o.rental, 220);
    await refund(o.orderId, 90);
    expect(money(o.orderId).balance).toBe(0);
    expect(await type(o.orderId, o.rental, 240)).toEqual({ difference: thb(60), balance: thb(60) });
    expect(await type(o.orderId, o.rental, 200)).toEqual({ difference: thb(-120), balance: thb(-60) });
    expect(months(o.rental)).toEqual([600]);
  });
  it("a line paid by the credit of a lower price", async () => {
    const o = await click({ paid: 750, out: true });
    await type(o.orderId, o.rental, 220);
    // ฿90 too much goes to the added day: ฿130 of its ฿220 is left.
    await extendTo(o.orderId, o.rental, new Date(o.end.getTime() + DAY));
    expect(money(o.orderId).balance).toBe(thb(130));
    expect(await type(o.orderId, o.rental, 200)).toEqual({ difference: thb(-20), balance: thb(110) });
    expect(months(o.rental)).toEqual([660, 200]);
    // And the first line once more, whose credit the added day used.
    const [first] = await pencilsOf(o.orderId, o.rental);
    const sent = { rentalId: o.rental, lineId: first.lineId, scope: "line" as const, each: thb(250) };
    const seen = await linePriceFor(await ctxOf(o.orderId), sent);
    if (!seen.ok) throw new Error(seen.reason);
    expect(seen.shown).toEqual({ difference: thb(90), balance: thb(200) });
    const { answer } = await confirmLinePrice(await ctxOf(o.orderId), sent, seen.shown, (fn, args) =>
      call(fn, { p_order_id: o.orderId, p_request: args.p_request }) as never,
    );
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(money(o.orderId)).toEqual({ total: thb(950), balance: thb(200) });
    expect(months(o.rental)).toEqual([750, 200]);
  });
});

describe("requests made by hand, and two people at once", () => {
  const requestOf = async (orderId: string, rental: string, baht: number, scope: PriceScope, db: Db = staff()) => {
    const pencil = (await pencilsOf(orderId, rental)).at(-1)!;
    const sent = { rentalId: rental, lineId: pencil.lineId, scope, each: thb(baht) };
    const seen = await linePriceFor(await ctxOf(orderId, db), sent);
    if (!seen.ok) throw new Error(seen.reason);
    let request: Record<string, unknown> = {};
    await confirmLinePrice(await ctxOf(orderId, db), sent, seen.shown, async (_fn, args) => {
      request = args.p_request as Record<string, unknown>;
      return { ok: true };
    });
    return request;
  };
  it("This month with another month changed too: refused, nothing written", async () => {
    const o = await adv(4, 2, 2);
    const request = await requestOf(o.orderId, o.rental, 5_500, "from");
    const before = live(o.orderId);
    await expect(call("change_line_price", { p_order_id: o.orderId, p_request: { ...request, scope: "month" } })).rejects.toThrow("22023");
    expect(live(o.orderId)).toEqual(before);
    expect(months(o.rental)).toEqual([6000, 6000, 6000, 6000]);
  });
  it.each(["the same bike", "two bikes of one charge"])("two people at once, %s: one is stored, the other is told", async (which) => {
    const [a, b] = [await bikeAt(250), await bikeAt(250)];
    const span = later();
    const o = await book([{ product: a.id, ...span }, { product: b.id, ...span }]);
    const second = which === "the same bike" ? o.rentals[0] : o.rentals[1];
    const requests = [
      { db: staff(), request: await requestOf(o.orderId, o.rentals[0], 220, "line") },
      { db: owner(), request: await requestOf(o.orderId, second, 240, "line", owner()) },
    ];
    // Both wait for the order's row, held here, and go on when it is let go.
    const gate = await closedGate();
    const marker = `pencil-${randomUUID().slice(0, 8)}`;
    const held = sqlBackground(`begin; select 1 from platform.orders where id = '${o.orderId}' for update; ${gate.wait(marker)} commit;`);
    await vi.waitFor(() => expect(sqlValue(`select count(*) from pg_stat_activity where query like '%${marker}%' and pid <> pg_backend_pid();`)).not.toBe("0"), 10_000);
    const answers = requests.map(({ db, request }) => call("change_line_price", { p_order_id: o.orderId, p_request: request }, db));
    await seenWaitingForLock("change_line_price");
    await gate.open();
    expect((await held).failed).toBe("");
    const done = await Promise.all(answers);
    expect(done.filter((x) => x.ok)).toHaveLength(1);
    expect(["charges_changed", "try_again"]).toContain(done.find((x) => !x.ok)?.reason);
    expect(money(o.orderId).total).toBe(done[0].ok ? thb(1_410) : thb(1_470));
    expect(live(o.orderId)).toHaveLength(1);
  });
});
