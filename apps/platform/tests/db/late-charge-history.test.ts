/**
 * Issue 163 (a): the History card's line for a late return with no late
 * charge because the booking was free (decision H,
 * OrderActions.history.returnedLateFreeBooking). return_rental() records
 * `free_booking` on its audit row; order_history() must pass it through
 * (migration 20261230000100_platform_order_history_free_booking).
 *
 * Fixed days, a vehicle of its own: 10 to 11 March 2025, both in the past,
 * so the return is late and dated before now (with its reason).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import { orderHistory } from "./order-reads";
import { answer, customer, returnRental, vehicle, pickUpEnded } from "./order-status";

let shop: TestTenant;
beforeAll(async () => {
  shop = await createTenant("latehistory", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
}, 120_000);
afterAll(async () => deleteTenant(shop));

function run(statement: string) {
  const done = sql(statement);
  if (done.failed) throw new Error(done.failed);
  return done.out;
}

describe("order_history(): a late return of a free booking", () => {
  it("carries free_booking on the return event, as the audit row records it", async () => {
    const staff = shop.members.staff.db;
    const bike = await vehicle(shop, 1);
    const from = "2025-03-10T03:00:00.000Z";
    const to = "2025-03-11T03:00:00.000Z";
    const { data, error } = await staff.rpc("create_order" as never, {
      p_tenant_id: shop.id,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "reserve",
        customer_id: await customer(shop),
        lines: [
          {
            product_id: bike.id,
            location_id: shop.locationId,
            quantity: 1,
            starts_at: from,
            ends_at: to,
            unit_ids: [bike.units[0]],
          },
        ],
        charges: [
          {
            kind: "booking",
            priced_at: new Date().toISOString(),
            total: 0,
            tax_total: 0,
            rate_groups: [],
            snapshot: { non_taxable: 0 },
            lines: [
              {
                rental: 0,
                kind: "period",
                product_id: bike.id,
                product_type: "vehicle",
                period_start: from,
                period_end: to,
                list_price: 1000,
                discount_total: 1000,
                amount: 0,
                price_changed: true,
                price_change_num: 1,
                price_change_den: 1,
                override_reason: "Friend of the shop",
              },
            ],
          },
        ],
      },
    } as never);
    expect(error).toBeNull();
    const made = data as unknown as { ok: boolean; order_id: string; lines: { rental_id: string }[] };
    expect(made.ok, JSON.stringify(made)).toBe(true);
    expect((await answer(pickUpEnded(staff, shop, made.order_id))).ok).toBe(true);
    run(`update platform.rentals set picked_up_at = starts_at where order_id = '${made.order_id}';`);

    const done = await answer(
      returnRental(staff, shop, made.order_id, made.lines[0].rental_id, {
        returned_at: "2025-03-11T06:00:00.000Z",
        reason: "Entered late",
        no_late_charge: true,
        free_booking: true,
      }),
    );
    expect(done).toMatchObject({ ok: true, late: true, charge_id: null });

    const history = await orderHistory(staff, shop, made.order_id);
    expect(history.ok, JSON.stringify(history)).toBe(true);
    const back = history.events.find((e) => e.event === "return");
    // What the History card's line reads (components/order/history-card.tsx).
    expect(back?.detail).toMatchObject({
      late: true,
      waived: false,
      with_money: false,
      free_booking: true,
    });
  });
});
