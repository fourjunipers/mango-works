"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@mango/db/platform-server";
import { canBooking } from "@/lib/booking-permissions";
import { pickedCustomerProblem } from "@/lib/customer-problem";
import { orderCall, refused, refusalOfError, type ActionResult } from "@/lib/order-calls";
import { requireMembership } from "@/lib/session";

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The stored statuses save_order() takes a customer on: draft, held, booked. */
const TAKES_A_CUSTOMER: readonly string[] = ["draft", "new", "booked"];

/**
 * "Add customer" on the order page: a customer for an order that has none.
 * One who is there is never changed or taken off (Mark, 24 Dec 2026): the
 * order is read first, and refused `customer_there` when it has another.
 * The same one is there already after a second press or a lost answer:
 * done, and nothing is sent.
 *
 * save_order() is called straight, with the customer alone: it takes its own
 * locks in their order, moves a coupon's use to the customer and counts it,
 * and prices nothing (no charges are sent). It does not itself ask whether a
 * customer is there, so two members adding two customers in the same moment
 * both pass the read above, and the later one stays.
 */
export async function addOrderCustomer(
  slug: string,
  orderId: string,
  customerId: string,
): Promise<ActionResult> {
  if (typeof orderId !== "string" || !UUID.test(orderId))
    return refused({ ok: false, reason: "not_found" });
  if (typeof customerId !== "string" || !UUID.test(customerId))
    return refused({ ok: false, reason: "invalid_request" });
  const { membership } = await requireMembership(slug);
  // Who may make an order may add its customer; the database checks again.
  if (!canBooking(membership.role, "orders"))
    return refused({ ok: false, reason: "not_allowed" });
  const tenantId = membership.tenant.id;
  const db = await createClient();
  const read = await db
    .from("orders")
    .select("customer_id, status")
    .eq("tenant_id", tenantId)
    .eq("id", orderId);
  if (read.error) return refused(refusalOfError(read.error, "read orders"));
  const order = read.data[0];
  if (!order) return refused({ ok: false, reason: "not_found" });
  // Whatever comes next, the page is shown as the order is now.
  revalidatePath(`/${slug}/orders/${orderId}`);
  if (order.customer_id === customerId) return { ok: true };
  if (order.customer_id !== null) return refused({ ok: false, reason: "customer_there" });
  if (!TAKES_A_CUSTOMER.includes(order.status))
    return refused({ ok: false, reason: "order_closed" });

  const problem = await pickedCustomerProblem(db, tenantId, customerId);
  if (problem) return refused({ ok: false, ...problem });
  const answer = await orderCall(db, "save_order", {
    p_tenant_id: tenantId,
    p_order_id: orderId,
    p_request: { customer_id: customerId },
  });
  if (answer.ok) return { ok: true };
  // Merged or deleted since the check above: the database says only that
  // they are gone, so it is asked once more, as New order does.
  if (answer.reason === "customer_not_found" || answer.reason === "customer_merged") {
    const since = await pickedCustomerProblem(db, tenantId, customerId).catch(() => null);
    if (since && since.reason !== "server_error") return refused({ ok: false, ...since });
  }
  return refused(answer);
}
