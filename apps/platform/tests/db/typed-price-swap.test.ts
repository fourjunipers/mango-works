/**
 * A price typed by staff belongs to one line and never moves to another model
 * (one-order-page plan, 14.9; Mark, 25 Dec 2026; migration 20270101003770).
 *
 * A swap to another model takes the new bike's list price, with the coupon
 * and the returning-customer discount as before; a swap within the model
 * keeps the typed price, and so does every other line of the order. "Keep the
 * customer's discount" takes its ratio from what the line came to BEFORE the
 * typed price, or the typed price would come back as a discount of the new
 * bike.
 *
 * The plan's bikes: a Click at ฿250 a day, typed down to ฿220, and a CB500X
 * at ฿1,100. Rentals of 3 days, by the day, picked up an hour ago (a swap now
 * leaves days 2 and 3). Amounts are THB minor units.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  additionFor,
  changeContext,
  extensionFor,
  lateChargeFor,
  repriceBooking,
  swapFor,
  type ChangeContext,
  type SwapChoice,
} from "@/lib/order-changes";
import { nowSent } from "@/lib/order-change-rules";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { customer, minutes, name, vehicle } from "./order-status";

vi.setConfig({ testTimeout: 60_000 });

const DAY = 86_400_000;
const thb = (baht: number) => baht * 100;

let shop: TestTenant;
const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;

let coupon: string;

beforeAll(async () => {
  shop = await createTenant("typedswap", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  const saved = await owner().rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: { deposit_mode: "none", coupons_enabled: true } as never,
  });
  if (saved.error) throw new Error(saved.error.message);
  coupon = `T${Math.random().toString(36).slice(2, 9)}`.toUpperCase();
  const made = await owner().rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: { code: coupon, kind: "percent", percent_bp: 1000, channels: ["staff"], all_products: true },
  } as never);
  if (made.error) throw new Error(made.error.message);
}, 120_000);
afterAll(async () => deleteTenant(shop));

// ------------------------------------------------------------------ set-up

async function price(productId: string, baht: number) {
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: productId,
    p_settings: { pricing_method: "per_period", price_amount: thb(baht), price_period: "day" } as never,
  });
  if (error) throw new Error(error.message);
}
async function bikeAt(baht: number, units = 1) {
  const own = await vehicle(shop, units);
  await price(own.id, baht);
  return own;
}
async function helmetAt(baht: number) {
  const made = await owner().rpc("create_general_product", {
    p_tenant_id: shop.id,
    p_type: "gear",
    p_name: name("Helmet"),
    p_track_units: false,
    p_quantities: [{ location_id: shop.locationId, quantity: 10 }],
  } as never);
  if (made.error) throw new Error(made.error.message);
  const id = made.data as unknown as string;
  await price(id, baht);
  return id;
}

type Line = { product: string; start: Date; end: Date; parent?: number };

/** Booked at the counter; `typed`: a line's whole price, typed by the owner. */
async function book(
  lines: Line[],
  opts: { typed?: { line: number; baht: number }[]; couponCode?: string } = {},
) {
  const answer = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    lines: lines.map((l) => ({
      productId: l.product,
      start: l.start,
      end: l.end,
      quantity: 1,
      ...(l.parent === undefined ? {} : { parent: l.parent }),
    })),
    ...(opts.typed
      ? { priceChanges: opts.typed.map((c) => ({ line: c.line, amount: BigInt(thb(c.baht)), reason: "Regular" })) }
      : {}),
    ...(opts.couponCode ? { couponCode: opts.couponCode } : {}),
    idempotencyKey: randomUUID(),
  });
  if (!answer.ok) throw new Error(`book: ${JSON.stringify(answer)}`);
  return { orderId: answer.booking_id, rentalIds: answer.lines.flatMap((l) => l.rental_ids) };
}

async function ctxOf(orderId: string): Promise<ChangeContext> {
  const ctx = await changeContext(staff() as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}

async function call(fn: string, args: Record<string, unknown>) {
  const { data, error } = await staff().rpc(fn as never, { p_tenant_id: shop.id, ...args } as never);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as unknown as { ok: boolean; reason?: string } & Record<string, unknown>;
}

async function pickUp(orderId: string) {
  expect(await call("pick_up", { p_order_id: orderId })).toMatchObject({ ok: true });
  sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${orderId}';`);
}

/** 3 days from an hour ago. */
const out3 = () => {
  const start = minutes(-60);
  return { start, end: new Date(start.getTime() + 3 * DAY) };
};

/** A Click (฿250) out for 3 days at ฿`each` a day, typed. */
async function click(each: number, opts: { units?: number; couponCode?: string } = {}) {
  const bike = await bikeAt(250, opts.units ?? 1);
  const span = out3();
  const o = await book([{ product: bike.id, ...span }], {
    typed: [{ line: 0, baht: each * 3 }],
    couponCode: opts.couponCode,
  });
  await pickUp(o.orderId);
  return { ...o, ...span, bike, rental: o.rentalIds[0] };
}

const choiceOf = (unitId: string, option: SwapChoice["option"], more: Partial<SwapChoice> = {}): SwapChoice => ({
  unitId,
  option,
  leftover: "credit",
  repair: false,
  ...more,
});

async function builtSwap(orderId: string, rental: string, unitId: string, option: SwapChoice["option"] = "remainder", more: Partial<SwapChoice> = {}) {
  const built = await swapFor(await ctxOf(orderId), rental, nowSent(), choiceOf(unitId, option, more));
  if (!built.ok) throw new Error(`swapFor: ${JSON.stringify(built)}`);
  return built;
}

async function swap(orderId: string, rental: string, unitId: string, option?: SwapChoice["option"], more?: Partial<SwapChoice>) {
  const built = await builtSwap(orderId, rental, unitId, option, more);
  const answer = await call("swap_rental_unit", { p_order_id: orderId, p_rental_id: rental, p_request: built.request });
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  return built;
}

/** What each rental's added days come to, as stored by Extend. */
async function extend(orderId: string, rental: string, end: Date, days: number) {
  const built = await extensionFor(await ctxOf(orderId), rental, new Date(end.getTime() + days * DAY));
  if (!built.ok) throw new Error(`extensionFor: ${JSON.stringify(built)}`);
  const answer = await call("extend_rental", { p_order_id: orderId, p_rental_id: rental, p_request: built.request });
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  return Number(
    sqlValue(
      `select coalesce(sum(l.amount), 0) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.rental_id = '${rental}' and c.kind = 'extension' and c.status <> 'void' and l.period_start >= '${end.toISOString()}';`,
    ),
  );
}

/** What a day late costs. */
async function lateDay(orderId: string, rental: string, end: Date) {
  const built = await lateChargeFor(await ctxOf(orderId), rental, new Date(end.getTime() + DAY - 60_000));
  if (!built.ok) throw new Error(`lateChargeFor: ${JSON.stringify(built)}`);
  return built.preview.amount;
}

type Stored = { amount: number; list: number; num: number | null; by: string | null; carried: boolean };
const linesOf = (rental: string, kind: string): Stored[] =>
  JSON.parse(
    sqlValue(
      `select coalesce(json_agg(json_build_object('amount', l.amount, 'list', l.list_price, 'num', l.price_change_num, 'by', l.override_by, 'carried', l.price_change_carried) order by l.period_start), '[]') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.rental_id = '${rental}' and l.kind in ('period', 'extra') and c.kind = '${kind}' and c.status <> 'void';`,
    ),
  );
const written = (orderId: string) =>
  Number(sqlValue(`select count(*) from platform.order_charges where order_id = '${orderId}';`));
const events = (orderId: string, action: string) =>
  Number(
    sqlValue(`select count(*) from platform.audit_events where entity_id = '${orderId}' and action = '${action}';`),
  );

/** At the new bike's list price, with nothing typed on it. */
const atList = (baht: number): Stored => ({ amount: thb(baht), list: thb(baht), num: null, by: null, carried: false });

// ============================================================ the seven of 14.9

describe("the seven of the plan (14.9)", () => {
  it("1. two Clicks at ฿250 for 3 days, one typed at ฿220: ฿660 and ฿750; dates to 4 days ฿880 and ฿1,000; Extend both by 2 days ฿440 and ฿500", async () => {
    const bike = await bikeAt(250, 4);
    // Dates before pickup.
    const start = new Date(Date.now() + 5 * DAY);
    const end = new Date(start.getTime() + 3 * DAY);
    const two = [
      { product: bike.id, start, end },
      { product: bike.id, start, end },
    ];
    const o = await book(two, { typed: [{ line: 0, baht: 660 }] });
    const amounts = (ids: string[]) => ids.map((id) => linesOf(id, "booking").map((l) => l.amount));
    expect(amounts(o.rentalIds)).toEqual([[thb(660)], [thb(750)]]);
    const longer = new Date(start.getTime() + 4 * DAY);
    const built = await repriceBooking(await ctxOf(o.orderId), {
      dates: new Map(o.rentalIds.map((id) => [id, { start, end: longer }])),
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(
      await call("change_rental_dates", {
        p_order_id: o.orderId,
        p_request: {
          rentals: o.rentalIds.map((id) => ({
            rental_id: id,
            starts_at: start.toISOString(),
            ends_at: longer.toISOString(),
          })),
          replace: built.repriced.replace,
          priced_as: built.repriced.pricedAs,
          charges: built.repriced.charges,
        },
      }),
    ).toMatchObject({ ok: true });
    expect(amounts(o.rentalIds)).toEqual([[thb(880)], [thb(1_000)]]);
    // Extend, both out.
    const span = out3();
    const out = await book([{ product: bike.id, ...span }, { product: bike.id, ...span }], {
      typed: [{ line: 0, baht: 660 }],
    });
    await pickUp(out.orderId);
    expect(await extend(out.orderId, out.rentalIds[0], span.end, 2)).toBe(thb(440));
    expect(await extend(out.orderId, out.rentalIds[1], span.end, 2)).toBe(thb(500));
  });

  it("2. a Click at ฿220 swapped to a CB500X: ฿1,100 a day, and Extend after it ฿1,100; the window says what is not carried; History says it once", async () => {
    const o = await click(220);
    const big = await bikeAt(1_100);
    const built = await swap(o.orderId, o.rental, big.units[0]);
    expect(built.preview).toMatchObject({
      unusedCredit: thb(440),
      newCharged: thb(2_200),
      total: thb(1_760),
      typedPriceDropped: {
        from: { price: { each: thb(220), per: "day" } },
        to: { price: { each: thb(1_100), per: "day" } },
      },
    });
    expect(linesOf(o.rental, "swap")).toEqual([atList(2_200)]);
    expect(events(o.orderId, "price_change_dropped")).toBe(1);
    expect(events(o.orderId, "price_change_kept")).toBe(0);
    expect(await lateDay(o.orderId, o.rental, o.end)).toBe(thb(1_100));
    expect(await extend(o.orderId, o.rental, o.end, 1)).toBe(thb(1_100));
  });

  it("3. a coupon of 10% and a typed price on the Click, then another model: only the coupon's 10%, now and on an added day", async () => {
    // ฿750 less the coupon's ฿75 is ฿675, typed down to ฿600.
    const o = await click(200, { couponCode: coupon });
    expect(linesOf(o.rental, "booking")).toMatchObject([{ amount: thb(600), num: thb(75) }]);
    const big = await bikeAt(1_100);
    await swap(o.orderId, o.rental, big.units[0]);
    expect(linesOf(o.rental, "swap")).toMatchObject([{ amount: thb(1_980), num: null, by: null }]);
    expect(await extend(o.orderId, o.rental, o.end, 1)).toBe(thb(990));
  });

  it("4. a Click at ฿220 swapped to another Click keeps ฿220: nothing is charged, a day late is ฿220 and so is an added day", async () => {
    const o = await click(220, { units: 2 });
    const before = written(o.orderId);
    const other = sqlValue(
      `select u.id from platform.units u where u.product_id = '${o.bike.id}' and not exists (select 1 from platform.unit_blocks b where b.unit_id = u.id);`,
    );
    const built = await swap(o.orderId, o.rental, other);
    expect(built.preview.samePrice).toBe(true);
    expect(built.preview.typedPriceDropped).toBeUndefined();
    expect(written(o.orderId)).toBe(before);
    expect(events(o.orderId, "price_change_dropped")).toBe(0);
    expect(await lateDay(o.orderId, o.rental, o.end)).toBe(thb(220));
    expect(await extend(o.orderId, o.rental, o.end, 1)).toBe(thb(220));
  });

  it("5. a Click added later is at ฿250; the typed price stays with its own bike", async () => {
    const o = await click(220, { units: 2 });
    const built = await additionFor(await ctxOf(o.orderId), shop.locationId, [
      { productId: o.bike.id, quantity: 1, start: o.start, end: o.end },
    ]);
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.total).toBe(thb(750));
  });

  it("6. staff who may not change a price swap a typed-price Click to a CB500X: it goes through, stored at ฿1,100 a day", async () => {
    const o = await click(220);
    const big = await bikeAt(1_100);
    sql(`update platform.tenants set staff_can_change_price = false where id = '${shop.id}';`);
    try {
      await swap(o.orderId, o.rental, big.units[0]);
    } finally {
      sql(`update platform.tenants set staff_can_change_price = true where id = '${shop.id}';`);
    }
    expect(linesOf(o.rental, "swap")).toEqual([atList(2_200)]);
  });

  it("7. a helmet with a typed price of its own keeps it when the bike goes to another model", async () => {
    const bike = await bikeAt(250);
    const big = await bikeAt(1_100);
    const helmet = await helmetAt(50);
    const span = out3();
    const o = await book([{ product: bike.id, ...span }, { product: helmet, ...span, parent: 0 }], {
      typed: [
        { line: 0, baht: 660 },
        { line: 1, baht: 120 },
      ],
    });
    await pickUp(o.orderId);
    const ctx = await ctxOf(o.orderId);
    const main = ctx.rentals.find((r) => r.product_id === bike.id)!.id;
    const own = ctx.rentals.find((r) => r.product_id === helmet)!.id;
    await swap(o.orderId, main, big.units[0]);
    expect(linesOf(own, "booking")).toMatchObject([{ amount: thb(120), num: thb(30) }]);
    expect(await extend(o.orderId, main, span.end, 1)).toBe(thb(1_100));
    expect(linesOf(own, "extension")).toMatchObject([{ amount: thb(40), carried: true }]);
  });
});

// ================================================================= around them

describe("the other ways to charge the swap", () => {
  it("Prorated: the unused part before the typed price and the difference of the lists (฿250 + ฿850): ฿1,100 a day; the credit is what was charged", async () => {
    const o = await click(220);
    const big = await bikeAt(1_100);
    const { preview } = await swap(o.orderId, o.rental, big.units[0], "prorated");
    expect(preview).toMatchObject({ unusedCredit: thb(440), newCharged: thb(2_200) });
    expect(await extend(o.orderId, o.rental, o.end, 1)).toBe(thb(1_100));
  });

  it("No charge: the customer pays nothing more; an added day is the Click's list price, ฿250", async () => {
    const o = await click(220);
    const big = await bikeAt(1_100);
    const { preview } = await swap(o.orderId, o.rental, big.units[0], "no_charge");
    expect(preview).toMatchObject({ unusedCredit: thb(440), newCharged: thb(440), total: 0 });
    expect(await extend(o.orderId, o.rental, o.end, 1)).toBe(thb(250));
  });

  it("another model at the same list price: the swap is priced, ฿250 a day from now on", async () => {
    const o = await click(220);
    const twin = await bikeAt(250);
    const { preview } = await swap(o.orderId, o.rental, twin.units[0]);
    expect(preview.samePrice).toBeUndefined();
    expect(preview).toMatchObject({ unusedCredit: thb(440), newCharged: thb(500), total: thb(60) });
    expect(linesOf(o.rental, "swap")).toEqual([atList(500)]);
    expect(await extend(o.orderId, o.rental, o.end, 1)).toBe(thb(250));
  });

  it("no typed price: another model at the same list price only changes the vehicle, as before", async () => {
    const bike = await bikeAt(250);
    const twin = await bikeAt(250);
    const span = out3();
    const o = await book([{ product: bike.id, ...span }]);
    await pickUp(o.orderId);
    const before = written(o.orderId);
    const { preview } = await swap(o.orderId, o.rentalIds[0], twin.units[0]);
    expect(preview.samePrice).toBe(true);
    expect(written(o.orderId)).toBe(before);
    expect(events(o.orderId, "price_change_dropped")).toBe(0);
  });
});

describe("what the database refuses", () => {
  it("\"same_price\" to another model while a typed price is in force: try_again, nothing written", async () => {
    const o = await click(220);
    const twin = await bikeAt(250);
    const { charge: _charge, pairs_first: _pairs, ...rest } = (await builtSwap(o.orderId, o.rental, twin.units[0]))
      .request as Record<string, unknown>;
    void _charge;
    void _pairs;
    const before = written(o.orderId);
    expect(
      await call("swap_rental_unit", {
        p_order_id: o.orderId,
        p_rental_id: o.rental,
        p_request: { ...rest, same_price: true },
      }),
    ).toEqual({ ok: false, reason: "try_again" });
    expect(written(o.orderId)).toBe(before);
    expect(events(o.orderId, "swap")).toBe(0);
  });

  it("the old bike's percentage sent on the new model's line: invalid_charge, nothing written", async () => {
    const o = await click(220);
    const big = await bikeAt(1_100);
    const { request } = await builtSwap(o.orderId, o.rental, big.units[0]);
    const line = (request.charge as { lines: Record<string, unknown>[] }).lines.find((l) => l.kind === "period")!;
    line.price_change_carried = true;
    line.price_change_off = "0";
    const before = written(o.orderId);
    await expect(
      call("swap_rental_unit", { p_order_id: o.orderId, p_rental_id: o.rental, p_request: request }),
    ).rejects.toThrow("invalid_charge");
    expect(written(o.orderId)).toBe(before);
  });
});

describe("the function", () => {
  const file = readFileSync(
    fileURLToPath(
      new URL("../../../../supabase/migrations/20270101003770_platform_typed_price_swap.sql", import.meta.url),
    ),
    "utf8",
  ).replace(/\r\n/g, "\n");

  it("in force is the migration's body, its guard names the one before, and the members alone may call it", () => {
    const at = file.indexOf("as $function$") + "as $function$".length;
    const body = file.slice(at, file.indexOf("$function$;", at));
    const fn = "platform.swap_rental_unit(uuid,uuid,uuid,jsonb)";
    expect(sqlValue(`select md5(prosrc) from pg_proc where oid = '${fn}'::regprocedure;`)).toBe(
      createHash("md5").update(body).digest("hex"),
    );
    expect(file).toContain("f99a93ec99c649ae6995b9b3f1a1abd9");
    expect(
      ["anon", "authenticated", "service_role"].map((role) =>
        sqlValue(`select has_function_privilege('${role}', '${fn}', 'execute');`),
      ),
    ).toEqual(["f", "t", "t"].map((x) => (x === "t" ? expect.stringMatching(/^t/) : expect.stringMatching(/^f/))));
  });
});
