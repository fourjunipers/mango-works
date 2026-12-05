/**
 * Phase 3 stage 12 part A, review of PR 116 (Fable, 5 Dec 2026): a retired
 * service can't be booked. Retire is what Products offers when a service on
 * orders can't be deleted, so the database must refuse it everywhere a line
 * is added: create_order(), add_to_order() and save_order() each answer
 * `product_not_found`, with nothing written.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import { addToOrder, saveOrder } from "./order-edits";
import { minutes, name, order, service, vehicle } from "./order-status";

/** Set to false to see the test fail: the service then stays bookable. */
const RETIRE = process.env.RETIRED_SERVICE_RED !== "1";

let shop: TestTenant;
let bike: { id: string; units: string[] };
let wash: string;

beforeAll(async () => {
  shop = await createTenant("retired-service");
  bike = await vehicle(shop, 3);
  const made = await shop.members.owner.db.rpc("create_general_product", {
    p_tenant_id: shop.id,
    p_type: "service",
    p_name: name("Wash"),
    p_track_units: false,
    p_quantities: [],
  } as never);
  if (made.error) throw new Error(made.error.message);
  wash = made.data as unknown as string;
  if (RETIRE)
    await service
      .from("products")
      .update({ retired_at: new Date().toISOString() })
      .eq("id", wash)
      .throwOnError();
}, 120_000);

afterAll(async () => {
  await deleteTenant(shop);
}, 120_000);

const washLine = (from: Date, to: Date) => ({
  product_id: wash,
  location_id: shop.locationId,
  starts_at: from.toISOString(),
  ends_at: to.toISOString(),
  quantity: 1,
});

/** Rentals of the shop's orders, to see that a refusal wrote nothing. */
const rentalCount = () =>
  Number(sql(`select count(*) from platform.rentals where tenant_id = '${shop.id}';`).out);

describe("a retired service", () => {
  it("create_order() refuses it: product_not_found, no order written", async () => {
    const before = rentalCount();
    const { data, error } = await shop.members.staff.db.rpc("create_order", {
      p_tenant_id: shop.id,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "reserve",
        lines: [washLine(minutes(60 * 24), minutes(60 * 26))],
      },
    } as never);
    expect(error?.message ?? (data as { reason?: string } | null)?.reason).toBe(
      "product_not_found",
    );
    expect(rentalCount()).toBe(before);
  });

  it("add_to_order() refuses it on a reserved order", async () => {
    const booked = await order(shop, [
      { product: bike.id, from: minutes(60 * 48), to: minutes(60 * 50) },
    ]);
    const before = rentalCount();
    const { data, error } = await addToOrder(shop.members.staff.db, shop, booked.orderId, {
      lines: [washLine(minutes(60 * 48), minutes(60 * 50))],
    });
    expect(error?.message ?? data?.reason).toBe("product_not_found");
    expect(rentalCount()).toBe(before);
  });

  it("save_order() refuses it on a draft", async () => {
    const draft = await order(
      shop,
      [{ product: bike.id, from: minutes(60 * 72), to: minutes(60 * 74) }],
      { action: "draft" },
    );
    const before = rentalCount();
    const { data, error } = await saveOrder(shop.members.staff.db, shop, draft.orderId, {
      lines: [washLine(minutes(60 * 72), minutes(60 * 74))],
    });
    expect(error?.message ?? data?.reason).toBe("product_not_found");
    expect(rentalCount()).toBe(before);
  });
});
