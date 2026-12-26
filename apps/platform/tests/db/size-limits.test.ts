/**
 * Limits of size (20270101003860): a check on the table for what an order, a
 * product and a unit store, and a longest list for one call. All far over
 * what a screen sends: the last test books, changes and prices again the
 * largest order there is, with every limit in place, and says how large it was.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { changeContext, repriceBooking } from "@/lib/order-changes";
import { confirmDates } from "@/lib/order-edit-confirm";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sql, sqlValue, type TestTenant } from "./helpers";
import { addCharge, defaultTaxRate, makeOrder } from "./ledger";
import { customer, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });
let shop: TestTenant;
const owner = () => shop.members.owner.db;

beforeAll(async () => {
  shop = await createTenant("size-limits");
}, 60_000);
afterAll(() => deleteTenant(shop));

/** The check a statement fails, or "" when it is taken; nothing of it is kept. */
const refusedBy = (statement: string) => {
  const done = sql(`begin; ${statement} rollback;`);
  return done.failed ? (/constraint "([a-z_]+)"/.exec(done.failed)?.[1] ?? done.failed) : "";
};

describe("each limit: at it, taken; one over, refused", () => {
  it("an order's line and its charge", async () => {
    const bike = await vehicle(shop);
    const orderId = await makeOrder(shop);
    const charge = await addCharge(shop, orderId, { total: 100 });
    const line = (more: string, value: string) => `
      insert into platform.order_lines (tenant_id, order_id, charge_id, kind, quantity, amount, currency, position, ${more})
      values ('${shop.id}', '${orderId}', '${charge}', 'manual', 1, 100, '${shop.currency}', 0, ${value});`;
    // {"a": "…"} as text is 9 characters more than what it holds.
    const json = (n: number) => `jsonb_build_object('a', repeat('x', ${n - 9}))`;
    expect(bike.id).toBeTruthy();
    expect(refusedBy(line("note", "repeat('x', 2000)"))).toBe("");
    expect(refusedBy(line("note", "repeat('x', 2001)"))).toBe("order_lines_note_size");
    expect(refusedBy(line("snapshot", json(65_536)))).toBe("");
    expect(refusedBy(line("snapshot", json(65_537)))).toBe("order_lines_snapshot_size");
    const added = (more: string, value: string) => `
      insert into platform.order_charges (tenant_id, order_id, kind, currency, priced_at, total, tax_total, deposit, ${more})
      values ('${shop.id}', '${orderId}', 'booking', '${shop.currency}', now(), 0, 0, 0, ${value});`;
    expect(refusedBy(added("rate_groups, snapshot", `'[]', ${json(1_000_000)}`))).toBe("");
    expect(refusedBy(added("rate_groups, snapshot", `'[]', ${json(1_000_001)}`))).toBe("order_charges_snapshot_size");
    // ["…"] is 4 more.
    const list = (n: number) => `jsonb_build_array(repeat('x', ${n - 4}))`;
    expect(refusedBy(added("snapshot, rate_groups", `'{}', ${list(16_385)}`))).toBe("order_charges_rate_groups_size");
  });

  it("a product's photos and a unit's code", async () => {
    const bike = await vehicle(shop);
    const photos = (n: number) =>
      `update platform.products set photos = array[repeat('x', 1800), repeat('y', ${n - 1800})] where id = '${bike.id}';`;
    expect(refusedBy(photos(3600))).toBe("");
    expect(refusedBy(photos(3601))).toBe("products_photos_size");
    const code = (n: number) => `update platform.units set qr_token = repeat('x', ${n}) where id = '${bike.units[0]}';`;
    expect(refusedBy(code(64))).toBe("");
    expect(refusedBy(code(65))).toBe("units_qr_token_size");
  });

  it("one call: 1,000 models, 1,000 vehicles, 5,000 products of a season", async () => {
    const many = (n: number) => Array.from({ length: n }, () => ({}));
    const load = async (models: number, units: number) =>
      (await owner().rpc("import_fleet", { p_tenant_id: shop.id, p_models: many(models), p_units: many(units) })).error
        ?.message;
    expect(await load(1001, 0)).toBe("invalid_request");
    expect(await load(0, 1001)).toBe("invalid_request");
    // Empty rows are refused by the table, not by the count.
    expect(await load(1000, 0)).not.toBe("invalid_request");
    expect(await load(0, 1000)).not.toBe("invalid_request");
    const season = async (n: number) =>
      (
        await owner().rpc("save_price_rule", {
          p_tenant_id: shop.id,
          p_rule: {
            name: "High season", starts_on: "2027-12-01", ends_on: "2027-12-31", adjust_bp: 1000,
            product_ids: Array.from({ length: n }, () => randomUUID()),
          },
        })
      ).error?.message;
    expect(await season(5001)).toBe("invalid_season");
    expect(await season(5000)).not.toBe("invalid_season");
  });
});

// Later months are a charge for each bike, and an order takes 60 charges: the
// largest one is the first, with every bike of the order on it.
it("200 bikes for a month, with a coupon and tax: booked, and its dates changed and priced again", async () => {
  await defaultTaxRate(shop, 700);
  const bike = await vehicle(shop, 200);
  const priced = await owner().rpc("save_product_pricing", {
    p_product_id: bike.id,
    p_settings: { pricing_method: "per_period", price_amount: 20_000, price_period: "day" } as never,
  });
  if (priced.error) throw new Error(priced.error.message);
  const on = sql(`update platform.pricing_settings set coupons_enabled = true where tenant_id = '${shop.id}';`);
  if (on.failed) throw new Error(on.failed);
  const coupon = await owner().rpc("save_coupon" as never, {
    p_tenant_id: shop.id,
    p_coupon: { code: "ALLBIKES", kind: "percent", percent_bp: 1000, channels: ["staff"] },
  } as never);
  if (coupon.error) throw new Error((coupon.error as { message: string }).message);
  const start = new Date(Date.now() + 5 * 86_400_000);
  const end = (days: number) => new Date(start.getTime() + days * 86_400_000);
  const booked = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    lines: Array.from({ length: 200 }, () => ({ productId: bike.id, start, end: end(25), quantity: 1 })),
    couponCode: "ALLBIKES",
    idempotencyKey: randomUUID(),
  });
  if (!booked.ok) throw new Error(JSON.stringify(booked));
  const rentals = booked.lines.flatMap((l) => l.rental_ids);
  expect(rentals).toHaveLength(200);
  const ctx = async () => {
    const read = await changeContext(owner() as never, shop.id, booked.booking_id);
    if (!("db" in read)) throw new Error(JSON.stringify(read));
    return read;
  };
  const dates = new Map(rentals.map((id) => [id, { start, end: end(30) }]));
  const built = await repriceBooking(await ctx(), { dates });
  if (!built.ok) throw new Error(JSON.stringify(built).slice(0, 500));
  const { pricedAs, total, was } = built.repriced;
  const done = await confirmDates(
    await ctx(), dates, new Map(), { pricedAs, total, was, couponOff: false },
    async (fn, args) => {
      const { data, error } = await owner().rpc(fn as never, args as never);
      if (error) throw new Error(error.message);
      return data as never;
    },
  );
  expect(done.answer, JSON.stringify(done.answer).slice(0, 500)).toMatchObject({ ok: true });
  const largest = sqlValue(
    `select (select max(length(snapshot::text)) from platform.order_charges where order_id = '${booked.booking_id}') || ' ' ||
      (select max(length(rate_groups::text)) from platform.order_charges where order_id = '${booked.booking_id}') || ' ' ||
      (select max(length(snapshot::text)) from platform.order_lines where order_id = '${booked.booking_id}');`,
  );
  console.info(`largest: charge snapshot, rate groups, line snapshot: ${largest}`);
  const [snapshot, groups, line] = largest.split(" ").map(Number);
  expect(snapshot).toBeLessThan(500_000);
  expect(groups).toBeLessThan(8_192);
  expect(line).toBeLessThan(32_768);
});
