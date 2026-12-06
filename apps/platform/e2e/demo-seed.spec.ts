/**
 * Phase 3 stage 12 (docs/phase-3-plan.md §8 row 12): "demo seed in every
 * status". CI runs the demo seed (scripts/seed.mts) before the browser
 * tests, so this reads what it left on BSR's Honda Wave 125i
 * (seedBsrOrderStatuses()) as the shop's owner, through order_view(), the
 * read the order page uses, and checks every order and rental status is
 * there, with the coupon and the returning-customer discount.
 *
 * It reads only, and only the seed's own orders: no other test uses the
 * Wave (e2e/fleet-claims.ts). The hold is checked as held or, once the
 * shop's hold time has run out since the seed ran, as settled back to a
 * draft by the next order function (it is held again on the next run).
 */
import { expect, test } from "@playwright/test";
import { demo } from "./helpers";
import { BSR } from "./orders";
import { ownerClient } from "./shop-settings";

type View = {
  ok: true;
  order: { id: string; status: string; state: string; coupon_amount: number | null };
  customer: { name: string; completed_rentals: number } | null;
  rentals: { status: string; stage: string; overdue: boolean; product_name: string }[];
  lines: { kind: string; void: boolean }[];
  charges: { kind: string; status: string; total: number }[];
};

test("Stage 12 accept: demo seed in every status", async ({}, info) => {
  test.skip(info.project.name === "phone", "it reads the database: once is enough");
  const { db, tenantId } = await ownerClient(demo.bsrOwner, BSR);
  const orders = await db
    .from("orders")
    .select("id, created_at, customers!inner(full_name), rentals!inner(products!inner(name))")
    .eq("tenant_id", tenantId)
    .eq("rentals.products.name", "Honda Wave 125i")
    .like("customers.full_name", "% Demo")
    .order("created_at");
  if (orders.error) throw orders.error;
  const views: View[] = [];
  for (const o of orders.data) {
    const read = await db.rpc("order_view", { p_tenant_id: tenantId, p_order_id: o.id } as never);
    if (read.error) throw read.error;
    views.push(read.data as unknown as View);
  }
  const of = (name: string) => views.filter((v) => v.customer?.name === name);
  const one = (name: string) => {
    const found = of(name);
    expect(found, name).toHaveLength(1);
    return found[0];
  };

  // Stored status · shown state, one order each.
  expect(one("Anna Demo").order).toMatchObject({ status: "booked", state: "reserved" });
  expect(one("Ben Demo").order).toMatchObject({ status: "draft" });
  const chai = one("Chai Demo").order;
  expect(["new", "draft"], "held, or settled to a draft once its hold ran out").toContain(chai.status);
  expect(one("Dao Demo").order).toMatchObject({ status: "booked", state: "picked_up" });
  const eve = one("Eve Demo");
  expect(eve.order).toMatchObject({ status: "booked", state: "picked_up" });
  expect(eve.rentals[0]).toMatchObject({ stage: "out", overdue: true });
  expect(one("Gus Demo").order).toMatchObject({ status: "archived" });
  expect(one("Hana Demo").order).toMatchObject({ status: "canceled" });
  expect(one("Ivan Demo").order).toMatchObject({ status: "booked", state: "mixed" });

  // Rental stages and intents: held, reserved, out, returned; draft, canceled.
  const stages = new Set(views.flatMap((v) => v.rentals.map((r) => r.stage)));
  for (const stage of ["reserved", "out", "returned"]) expect(stages).toContain(stage);
  if (chai.status === "new") expect(stages).toContain("held");
  const intents = new Set(views.flatMap((v) => v.rentals.map((r) => r.status)));
  for (const status of ["draft", "booked", "canceled"]) expect(intents).toContain(status);
  const jon = one("Jon Demo");
  expect(jon.order).toMatchObject({ status: "booked", state: "reserved" });
  expect(jon.rentals.map((r) => r.status).sort()).toEqual(["booked", "canceled"]);

  // Fern: returned once, then a second order with the returning-customer
  // discount; Anna's has the counter's coupon (WELCOME10, 10%).
  const fern = of("Fern Demo");
  expect(fern.map((v) => v.order.state).sort()).toEqual(["reserved", "returned"]);
  expect(fern[0].customer?.completed_rentals).toBe(1);
  const anna = one("Anna Demo");
  expect(anna.order.coupon_amount ?? 0).toBeGreaterThan(0);
  const bookingTotal = (v: View) =>
    v.charges.filter((c) => c.kind === "booking" && c.status === "open").reduce((s, c) => s + c.total, 0);
  const second = fern.find((v) => v.order.state === "reserved")!;
  // Two days at ฿200, 10% off either way: ฿360.
  expect(bookingTotal(second)).toBe(36_000);
  expect(bookingTotal(anna)).toBe(36_000);
});
