/**
 * What "Delete product" answers when the database refuses it with a
 * foreign key (23503): something still points at the product. Judged by
 * the error's code and the product's own type, never the message (root
 * CLAUDE.md, the Neon move).
 *
 * - A service has no stock, so what points at it is an order (its rentals
 *   and lines). It can't be deleted, but it can be retired: it then can't
 *   be booked or offered with a vehicle, and the orders keep it (Phase 3
 *   stage 12, plan §5.3). Retire is offered unless it is retired already.
 * - Gear and items for sale: their stock, as before.
 * - A vehicle product: its vehicles, as before.
 */
import type { FormState } from "@/components/action-form";

export function productDeleteRefusal(
  error: { code?: string; message?: string } | null,
  product: { type: string; retired: boolean },
): FormState | null {
  if (error?.code !== "23503") return null;
  if (product.type === "service")
    return product.retired
      ? { errors: { form: "serviceOnOrders" } }
      : { errors: { form: "serviceOnOrders" }, offer: "retire" };
  if (product.type === "gear" || product.type === "sale_item")
    return { errors: { form: "productHasStock" } };
  return { errors: { form: "productHasVehicles" } };
}
