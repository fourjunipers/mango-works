/** Due now and due later as the page and the payment window say it (lib/take-money.ts). */
import type { OrderView } from "../lib/order-view";
import { takeSumOf } from "../lib/take-money";

export function dueOf(view: OrderView, now = new Date()) {
  const { rentalNow, rentalLater } = takeSumOf(view, now);
  return { dueNow: rentalNow, dueLater: rentalLater };
}
