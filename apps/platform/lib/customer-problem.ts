import "server-only";
import type { createClient } from "@mango/db/platform-server";
import { pickedOf, reasonOfError, type PickedCustomer } from "./customers";

/** Why a customer can't go on an order (New order, and Add customer on the order page); with customer_merged, the customer it became. */
export type CustomerProblem = { reason: string; mergedInto?: PickedCustomer };

/**
 * The customer's own problem (customer profiles PR 2): not this shop's,
 * merged into another (named, through a chain of merges, so the screen can
 * offer them) or deleted. "Do not rent" is no problem: it warns on the
 * screen and blocks nothing. On a database without those columns yet, the
 * check is as it was.
 */
export async function pickedCustomerProblem(
  db: Awaited<ReturnType<typeof createClient>>,
  tenantId: string,
  customerId: string,
): Promise<CustomerProblem | null> {
  const read = (id: string) =>
    db
      .from("customers")
      .select(
        "id, full_name, phone, email, do_not_rent, do_not_rent_reason, merged_into_id, anonymised_at",
      )
      .eq("tenant_id", tenantId)
      .eq("id", id);
  let id = customerId;
  // A merge never makes a ring; the count only keeps a surprise from looping.
  for (let hop = 0; hop < 20; hop++) {
    const { data, error } = await read(id);
    if (error) {
      if (reasonOfError(error, "new order customer") !== "not_available")
        return { reason: "server_error" };
      const old = await db
        .from("customers")
        .select("id")
        .eq("tenant_id", tenantId)
        .eq("id", id);
      if (old.error) throw old.error;
      return old.data.length === 0 ? { reason: "customer_not_found" } : null;
    }
    const row = data[0];
    if (!row) return { reason: "customer_not_found" };
    if (row.anonymised_at) return { reason: "customer_anonymised" };
    if (!row.merged_into_id)
      return hop === 0 ? null : { reason: "customer_merged", mergedInto: pickedOf(row) };
    id = row.merged_into_id;
  }
  return { reason: "customer_not_found" };
}
