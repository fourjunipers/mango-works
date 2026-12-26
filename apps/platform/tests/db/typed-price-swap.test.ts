/**
 * A price typed by staff belongs to one line and never moves to another model
 * (one-order-page plan, 14.9; Mark, 25 Dec 2026; migration 20270101004000).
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
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { additionFor, repriceBooking } from "@/lib/order-changes";
import { createTenant, deleteTenant, PRICE_WRITER_MEMBER, sql, sqlValue, type TestTenant } from "./helpers";
import { DAY, thb, typedPrices } from "./typed-prices";

vi.setConfig({ testTimeout: 60_000 });

let shop: TestTenant;
const owner = () => shop.members.owner.db;
const {
  bikeAt,
  helmetAt,
  book,
  ctxOf,
  call,
  pickUp,
  out3,
  click,
  builtSwap,
  swap,
  extend,
  lateDay,
  linesOf,
  written,
  events,
  atList,
} = typedPrices(() => shop);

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

describe("a swap after another change", () => {
  it("to another model and back: the typed price has ended, the Click is at its list price", async () => {
    const o = await click(220, { units: 2 });
    const big = await bikeAt(1_100);
    await swap(o.orderId, o.rental, big.units[0]);
    const { preview } = await swap(o.orderId, o.rental, o.bike.units[0]);
    expect(preview.typedPriceDropped).toBeUndefined();
    expect(preview).toMatchObject({ unusedCredit: thb(2_200), newCharged: thb(500) });
    expect(linesOf(o.rental, "swap").at(-1)).toEqual(atList(500));
    expect(await lateDay(o.orderId, o.rental, o.end)).toBe(thb(250));
    expect(await extend(o.orderId, o.rental, o.end, 1)).toBe(thb(250));
  });

  it("2 days added at ฿220, then another model: every day left is ฿1,100, and so is a day after them", async () => {
    const o = await click(220);
    expect(await extend(o.orderId, o.rental, o.end, 2)).toBe(thb(440));
    const big = await bikeAt(1_100);
    const { preview } = await swap(o.orderId, o.rental, big.units[0]);
    expect(preview.typedPriceDropped).toMatchObject({ to: { price: { each: thb(1_100), per: "day" } } });
    // Days 2 to 5: ฿880 back, ฿4,400 for the new bike.
    expect(preview.total + (preview.laterTotal ?? 0)).toBe(thb(3_520));
    const end = new Date(o.end.getTime() + 2 * DAY);
    expect(await extend(o.orderId, o.rental, end, 1)).toBe(thb(1_100));
  });
});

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
      new URL("../../../../supabase/migrations/20270101004000_platform_typed_price_swap.sql", import.meta.url),
    ),
    "utf8",
  ).replace(/\r\n/g, "\n");

  it("in force is the migration's body, its guard names the one before, and the rights are as before", () => {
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
    ).toEqual(["f", PRICE_WRITER_MEMBER[0], "t"]);
  });
});
