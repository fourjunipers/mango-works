/**
 * Shared by the restore tests (20270101004030): a booking of the shop's own
 * page, made and confirmed by the server as the page does it.
 */
import type { TestTenant } from "./helpers";
import { plainCharge } from "./order-edits";
import { customer, service } from "./order-status";

export type OnlineLine = {
  product: string;
  from: Date;
  to: Date;
  type?: "gear" | "service";
  parent?: number;
  quantity?: number;
};

export type Online = {
  orderId: string;
  customerId: string;
  rentalIds: string[];
  reservationIds: string[];
  unitIds: string[][];
};

/** Reserved at once, or held: then `confirm` says whether it was confirmed. */
export async function online(
  shop: TestTenant,
  lines: OnlineLine[],
  options: {
    charge?: number;
    action?: "hold" | "reserve";
    confirm?: boolean;
    coupon?: { coupon_id: string; amount: number };
  } = {},
): Promise<Online> {
  const { charge, action = "hold", confirm = true, coupon } = options;
  const customerId = await customer(shop);
  const made = await service.rpc("create_order", {
    p_tenant_id: shop.id,
    p_order: {
      channel: "booking_page",
      mode: "instant",
      action,
      customer_id: customerId,
      ...(coupon ? { coupon } : {}),
      lines: lines.map((l) => ({
        product_id: l.product,
        location_id: shop.locationId,
        starts_at: l.from.toISOString(),
        ends_at: l.to.toISOString(),
        quantity: l.quantity ?? 1,
        ...(l.parent !== undefined ? { parent: l.parent } : {}),
      })),
      ...(charge !== undefined
        ? {
            charges: [
              plainCharge(
                "booking",
                lines.map((l, rental) => ({
                  rental,
                  kind: l.parent !== undefined ? "extra" : "period",
                  product_id: l.product,
                  product_type: l.type ?? "vehicle",
                  period_start: l.from.toISOString(),
                  period_end: l.to.toISOString(),
                  amount: charge,
                })),
              ),
            ],
          }
        : {}),
    } as never,
  });
  if (made.error) throw new Error(made.error.message);
  const answer = made.data as unknown as {
    ok: boolean;
    order_id: string;
    lines: { rental_id: string; reservation_id: string; unit_ids: string[] }[];
  };
  if (!answer.ok) throw new Error(`create_order: ${JSON.stringify(answer)}`);
  if (action === "hold" && confirm) {
    const confirmed = await service.rpc("confirm_order", {
      p_tenant_id: shop.id,
      p_order_id: answer.order_id,
    });
    if (confirmed.error) throw new Error(confirmed.error.message);
    if (!(confirmed.data as unknown as { ok: boolean }).ok)
      throw new Error(`confirm_order: ${JSON.stringify(confirmed.data)}`);
  }
  return {
    orderId: answer.order_id,
    customerId,
    rentalIds: answer.lines.map((l) => l.rental_id),
    reservationIds: answer.lines.map((l) => l.reservation_id),
    unitIds: answer.lines.map((l) => l.unit_ids),
  };
}
