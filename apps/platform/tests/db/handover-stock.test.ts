/**
 * What a customer has is not in the shop (20270101003860): an order isn't
 * canceled while its items for sale are handed over (sold_items_out), and a
 * helmet that is out, its booked time over or not, is neither put into repair
 * nor counted away.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, type Db, deleteTenant, sqlValue, type TestTenant } from "./helpers";
import {
  answer,
  between,
  cancel,
  order,
  pickUp,
  pickUpEnded,
  returnRental,
  revertPickup,
  saleItem,
  stateOf,
  stockOf,
  vehicle,
} from "./order-status";
import { cancelRental } from "./order-edits";
import { gear } from "./rental-changes";

let shop: TestTenant;
const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;

beforeAll(async () => {
  shop = await createTenant("handover-stock");
}, 60_000);
afterAll(() => deleteTenant(shop));

const ok = async (called: ReturnType<typeof pickUp>) =>
  expect(await answer(called)).toMatchObject({ ok: true });

describe("cancel order with items for sale", () => {
  /** A rental and two helmets for sale, 750.00 each. */
  const withSale = async () => {
    const [bike, helmet] = [await vehicle(shop), await saleItem(shop, 5)];
    const at = between(-10, 600);
    const o = await order(
      shop,
      [{ product: bike.id, unit: bike.units[0], from: at.start, to: at.end }],
      { sale: { product: helmet, quantity: 2, amount: 150_000 } },
    );
    return { o, helmet };
  };

  it("not handed over yet: canceled", async () => {
    const { o, helmet } = await withSale();
    await ok(cancel(staff(), shop, o.orderId));
    expect(stockOf(helmet)).toBe(5);
  });

  it("handed over by a press for a bike a colleague had just taken off: refused, the charges stay; the pickup of the other bike undone: back in stock, and canceled", async () => {
    const [bike, helmet] = [await vehicle(shop, 2), await saleItem(shop, 5)];
    const at = between(-10, 600);
    const o = await order(
      shop,
      bike.units.map((unit) => ({ product: bike.id, unit, from: at.start, to: at.end })),
      { sale: { product: helmet, quantity: 2, amount: 150_000 } },
    );
    await ok(cancelRental(staff(), shop, o.orderId, o.rentalIds[1], { priced_as: "booked" }));
    await ok(pickUp(staff(), shop, o.orderId, { rental_ids: [o.rentalIds[1]] }));
    expect(stockOf(helmet)).toBe(3);
    const charges = () =>
      sqlValue(`select string_agg(status || ' ' || total, ',') from platform.order_charges where order_id = '${o.orderId}';`);
    const before = charges();
    expect(await answer(cancel(staff(), shop, o.orderId))).toEqual({ ok: false, reason: "sold_items_out" });
    expect(charges()).toBe(before);
    expect(stateOf(shop, o.orderId)).toBe("mixed");
    await ok(pickUp(staff(), shop, o.orderId));
    await ok(revertPickup(owner(), shop, o.orderId));
    expect(stockOf(helmet)).toBe(5);
    await ok(cancel(staff(), shop, o.orderId));
  });
});

describe("a helmet that is out after its booked time", () => {
  const change = async (db: Db, fn: string, args: Record<string, unknown>) =>
    (await db.rpc(fn as never, args as never)) as unknown as {
      data: Record<string, unknown> | null;
      error: { message: string; details: string } | null;
    };
  const inRepair = (helmet: string, quantity: number, db = staff(), kind = "repair") =>
    change(db, "report_gear_problem", {
      p_product_id: helmet, p_location_id: shop.locationId, p_kind: kind, p_quantity: quantity,
    });
  const count = (helmet: string, quantity: number) =>
    change(owner(), "set_stock_quantity", {
      p_product_id: helmet, p_location_id: shop.locationId, p_quantity: quantity,
    });
  /** `stock` helmets, one of them overdue with a customer. */
  const overdue = async (stock: number) => {
    const [bike, helmet] = [await vehicle(shop), await gear(shop, stock)];
    const at = between(-300, -60);
    const o = await order(shop, [
      { product: bike.id, unit: bike.units[0], from: at.start, to: at.end },
      { product: helmet, from: at.start, to: at.end, parent: 0, type: "gear" },
    ]);
    await ok(pickUpEnded(staff(), shop, o.orderId));
    return { o, helmet, out: o.unitIds[1][0] };
  };
  const statusOf = (unit: string) =>
    sqlValue(`select u.status || '|' || (select count(*) from platform.unit_blocks b where b.unit_id = u.id and b.kind = 'downtime') from platform.units u where u.id = '${unit}';`);

  it("one of three out: two can go into repair, by staff and by a mechanic, never the third", async () => {
    const { helmet, out } = await overdue(3);
    expect((await inRepair(helmet, 3)).error).toMatchObject({ message: "not_enough_free", details: "2" });
    expect((await inRepair(helmet, 1)).error).toBeNull();
    expect((await inRepair(helmet, 1, shop.members.mechanic.db)).error).toBeNull();
    expect(statusOf(out)).toBe("active|0");
    for (const kind of ["repair", "lost", "damaged"])
      expect((await inRepair(helmet, 1, owner(), kind)).error).toMatchObject({ message: "not_enough_free", details: "0" });
  });

  it("the count goes down to what is out and no further; back again, it goes to none", async () => {
    const { o, helmet, out } = await overdue(3);
    expect((await count(helmet, 0)).error).toMatchObject({ message: "units_blocked", details: "1" });
    expect((await count(helmet, 1)).error).toBeNull();
    expect(statusOf(out)).toBe("active|0");
    await ok(
      returnRental(owner(), shop, o.orderId, o.rentalIds[0], {
        waive_reason: "Friend of the shop",
      }),
    );
    expect((await count(helmet, 0)).error).toBeNull();
  });
});
