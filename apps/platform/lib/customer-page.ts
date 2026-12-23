import "server-only";
import { redirect } from "next/navigation";
import { canSeeCustomers, isCustomerId, type CustomerProfile, type CustomerRefusal } from "./customers";
import { readCustomer } from "./customers-data";
import { requireMembership } from "./session";

/**
 * The customer a page is about, or why not. The address of a customer who
 * was merged away opens the one it became. A role with no customers is
 * refused before anything is read.
 */
export async function customerForPage(slug: string, id: string) {
  const { membership } = await requireMembership(slug);
  let read: CustomerProfile | CustomerRefusal;
  if (!canSeeCustomers(membership.role)) read = { ok: false, reason: "not_allowed" };
  else if (!isCustomerId(id)) read = { ok: false, reason: "not_found" };
  else {
    const answer = await readCustomer(membership.tenant.id, id);
    if (answer.ok && "merged_into" in answer)
      redirect(`/${membership.tenant.slug}/customers/${answer.merged_into}`);
    read = answer;
  }
  return { membership, read };
}
