/**
 * Phase 3's accept line, the clauses a real database proves
 * (docs/platform/SPEC.md › Build order, phases 1 and 3):
 *
 *   Phase 1: selling a unit with future bookings is refused (tested
 *   there with a future block on the unit, "and again with real bookings
 *   in Phase 3");
 *   Phase 3: an overlap is refused with a clear message (here: the
 *   database refuses it and names the booking in the way; the words on
 *   screen are e2e/orders.spec.ts's and e2e/calendar.spec.ts's).
 *
 * One block per clause, named as the line names it, so the list can be read
 * off the test names (tests/phase-3-accept-suites.test.ts checks them). The
 * browser clauses (the lifecycle, drag-extend re-prices, the overlap in
 * words) are named in the Playwright specs. Bookings are real orders made
 * through create_order() as a signed-in member, never blocks written by
 * hand.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createOrder,
  createTenant,
  deleteTenant,
  serviceClient,
  type TestTenant,
} from "./helpers";
import { exactlyOne } from "@mango/db/rows";
import { overlapOf, type OverlapCandidate } from "@/lib/order-refusals";
import en from "@/messages/en.json";

let shop: TestTenant;
const service = serviceClient();
const tag = Math.random().toString(36).slice(2, 8);
let counter = 0;
const DAY = 86_400_000;

/** A vehicle product with `count` units at the shop's location. */
async function vehicle(count: number) {
  const product = await exactlyOne(
    service
      .from("products")
      .insert({ tenant_id: shop.id, name: `P3 accept ${tag} ${++counter}`, vehicle_type: "motorbike" })
      .select("id")
      .throwOnError(),
  );
  const units = await service
    .from("units")
    .insert(
      Array.from({ length: count }, () => ({
        tenant_id: shop.id,
        product_id: product.data!.id,
        location_id: shop.locationId,
        plate: `P3-${tag}-${++counter}`,
      })),
    )
    .select("id")
    .throwOnError();
  return { id: product.data!.id, units: units.data!.map((u) => u.id) };
}

/** A reserved order at the counter for one named bike, as staff. */
const book = (productId: string, unitId: string, start: Date, end: Date) =>
  createOrder(shop.members.staff.db, shop.id, {
    channel: "walk_in",
    mode: "staff",
    lines: [
      {
        product_id: productId,
        location_id: shop.locationId,
        starts_at: start.toISOString(),
        ends_at: end.toISOString(),
        quantity: 1,
        unit_ids: [unitId],
      },
    ],
  });

const status = async (unitId: string) =>
  (await exactlyOne(service.from("units").select("status").eq("id", unitId).throwOnError())).data!
    .status as string;

beforeAll(async () => {
  shop = await createTenant("p3accept", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
}, 60_000);

afterAll(async () => {
  await deleteTenant(shop);
});

describe("Phase 1 accept, again with real bookings in Phase 3: selling a unit with future bookings is refused", () => {
  it("selling a unit with future bookings is refused: sold and retired, by the owner, with a reserved order ahead; nothing changes", async () => {
    for (const next of ["sold", "retired"] as const) {
      const bike = await vehicle(1);
      const [unit] = bike.units;
      const ahead = await book(bike.id, unit, new Date(Date.now() + 3 * DAY), new Date(Date.now() + 5 * DAY));
      expect(ahead.data, JSON.stringify(ahead)).toMatchObject({ ok: true });
      const refused = await shop.members.owner.db.from("units").update({ status: next }).eq("id", unit);
      expect(refused.error?.message, next).toBe("unit_has_future_blocks");
      expect(await status(unit)).toBe("active");
    }
  });

  it("a unit whose booking lies only in the past can be sold", async () => {
    const bike = await vehicle(1);
    const [unit] = bike.units;
    const past = await book(bike.id, unit, new Date(Date.now() - 5 * DAY), new Date(Date.now() - 3 * DAY));
    expect(past.data, JSON.stringify(past)).toMatchObject({ ok: true });
    const sold = await shop.members.owner.db.from("units").update({ status: "sold" }).eq("id", unit);
    expect(sold.error).toBeNull();
    expect(await status(unit)).toBe("sold");
  });
});

describe("Phase 3 accept: an overlap is refused with a clear message", () => {
  it("an overlap is refused with a clear message: unit_taken, nothing written, and the words name the order in the way and its dates", async () => {
    const bike = await vehicle(1);
    const [unit] = bike.units;
    const start = new Date(Date.now() + 10 * DAY);
    const end = new Date(start.getTime() + 3 * DAY);
    const first = await book(bike.id, unit, start, end);
    expect(first.data, JSON.stringify(first)).toMatchObject({ ok: true });
    const firstOrder = first.data as { order_id: string; number: number };
    const before = await service.from("orders").select("id").eq("tenant_id", shop.id).throwOnError();

    const from = new Date(start.getTime() + 2 * DAY);
    const to = new Date(start.getTime() + 4 * DAY);
    const second = await book(bike.id, unit, from, to);
    expect(second.data).toMatchObject({ ok: false, reason: "unit_taken" });
    const after = await service.from("orders").select("id").eq("tenant_id", shop.id).throwOnError();
    expect(after.data!.length).toBe(before.data!.length);

    // The words: New order and the timeline read product_orders() over the
    // dates refused and pick the booking in the way (overlapOf()), which
    // fills en.json's "This vehicle is booked from {from} to {to} (order
    // #{number})." The browser half, in words on screen, is orders.spec's.
    const read = await shop.members.staff.db.rpc("product_orders", {
      p_tenant_id: shop.id,
      p_product_id: bike.id,
      p_from: from.toISOString(),
      p_to: to.toISOString(),
    } as never);
    expect(read.error).toBeNull();
    const candidates = (read.data as unknown as { ok: true; orders: OverlapCandidate[] }).orders;
    const overlap = overlapOf(candidates, unit);
    expect(overlap).toMatchObject({ orderId: firstOrder.order_id, number: firstOrder.number });
    expect(Date.parse(overlap!.startsAt)).toBe(start.getTime());
    expect(Date.parse(overlap!.endsAt)).toBe(end.getTime());
    expect(en.OrderActions.refusal.overlap).toBe("This vehicle is booked from {from} to {to} (order #{number}).");
  });
});
