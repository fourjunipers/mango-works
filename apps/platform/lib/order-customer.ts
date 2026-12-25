import { isOnlineHold } from "./order-refusals";
import type { OrderStatus } from "./order-view";

/**
 * Whether the order page offers "Add customer": only an order that has none
 * (one who is there is never changed or taken off: Mark, 24 Dec 2026), made
 * by staff or on the shop's own booking page (staff change those like any
 * other once it is confirmed; Moto Mangos' and the api's stay theirs), and
 * not closed or still asked for. addOrderCustomer() and save_order() check
 * again.
 */
export function mayAddCustomer(order: {
  customer: object | null;
  channel: string;
  status: OrderStatus;
}): boolean {
  return (
    order.customer === null &&
    !isOnlineHold(order) &&
    !["marketplace", "api"].includes(order.channel) &&
    !["canceled", "archived", "requested"].includes(order.status)
  );
}
