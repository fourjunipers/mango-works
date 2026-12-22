"use server";

import { revalidatePath } from "next/cache";
import { getLocale } from "next-intl/server";
import { createClient } from "@mango/db/platform-server";
import {
  canSeeCustomers,
  isCustomerId,
  listShows,
  managesCustomers,
  textFields,
  type CustomerDuplicate,
  type CustomerListPage,
  type CustomerOrdersPage,
  type CustomerRefusal,
  type CustomerValues,
  type ListCursor,
  type ListQuery,
  type OrdersCursor,
} from "@/lib/customers";
import {
  customerCall,
  readCustomerList,
  readCustomerOrders,
  readDuplicates,
} from "@/lib/customers-data";
import { requireMembership } from "@/lib/session";

/**
 * The Customers screens' server side (customer profiles PR 2). Owners,
 * managers and staff; "Do not rent" is set and cleared by owners and
 * managers. The database checks the role again. What is searched for is sent
 * here in the request's body, never in an address.
 */
const notAllowed: CustomerRefusal = { ok: false, reason: "not_allowed" };
const invalid: CustomerRefusal = { ok: false, reason: "invalid" };

async function member(slug: string) {
  const { membership } = await requireMembership(slug);
  if (!canSeeCustomers(membership.role)) return null;
  return { membership, tenantId: membership.tenant.id, db: await createClient() };
}

const text = (value: unknown): string => (typeof value === "string" ? value : "");

/** One page of the list, after the last row shown (the cursor as it came). */
export async function listCustomers(
  slug: string,
  query: ListQuery,
  after: ListCursor | null,
): Promise<CustomerListPage | CustomerRefusal> {
  const m = await member(slug);
  if (!m) return notAllowed;
  const asked: ListQuery = {
    q: text(query.q),
    tag: text(query.tag),
    show: listShows.includes(query.show) ? query.show : "all",
  };
  return readCustomerList(m.db, m.tenantId, asked, after, await getLocale());
}

/** The next page of a customer's orders. */
export async function moreCustomerOrders(
  slug: string,
  id: string,
  after: OrdersCursor,
): Promise<CustomerOrdersPage | CustomerRefusal> {
  const m = await member(slug);
  if (!m) return notAllowed;
  if (!isCustomerId(id)) return { ok: false, reason: "not_found" };
  const page = await readCustomerOrders(m.db, m.tenantId, id, after);
  // A merged customer's orders are on the one it became.
  if (page.ok && "merged_into" in page) return { ok: false, reason: "merged", mergedInto: String(page.merged_into) };
  return page;
}

/** Customers who may be the one being added or edited: shown, never a block. */
export async function findDuplicates(
  slug: string,
  typed: { id?: string; full_name: string; phone: string; email: string },
): Promise<{ ok: true; rows: CustomerDuplicate[] } | CustomerRefusal> {
  const m = await member(slug);
  if (!m) return notAllowed;
  return readDuplicates(m.db, m.tenantId, {
    ...(typed.id && isCustomerId(typed.id) ? { id: typed.id } : {}),
    full_name: text(typed.full_name).slice(0, 200),
    phone: text(typed.phone).slice(0, 200),
    email: text(typed.email).slice(0, 320),
  });
}

/**
 * Adds a customer, or saves the fields that changed of one there is. An edit
 * names the copy it was made on (updated_at, as text): without it the save
 * could undo someone else's, so it is refused.
 */
export async function saveCustomer(
  slug: string,
  input: { id?: string; expectedUpdatedAt?: string; changes: Partial<CustomerValues> },
): Promise<{ ok: true; id: string } | CustomerRefusal> {
  const m = await member(slug);
  if (!m) return notAllowed;
  if (input.id !== undefined && (!isCustomerId(input.id) || !input.expectedUpdatedAt))
    return invalid;
  const fields: Record<string, unknown> = {};
  for (const field of textFields) {
    const value = input.changes?.[field];
    if (typeof value === "string") fields[field] = field === "notes" ? value : value.trim();
  }
  if (Array.isArray(input.changes?.tags)) fields.tags = input.changes.tags;
  const saved = await customerCall<{ id: string }>(m.db, "save_customer", {
    p_tenant_id: m.tenantId,
    p_customer: {
      ...(input.id ? { id: input.id, expected_updated_at: input.expectedUpdatedAt } : {}),
      ...fields,
    },
  });
  if (!saved.ok) return saved;
  changed(slug);
  return { ok: true, id: saved.id };
}

/** Archives a customer, or brings one back. */
export async function archiveCustomer(
  slug: string,
  id: string,
  archived: boolean,
  expectedUpdatedAt: string,
): Promise<{ ok: true } | CustomerRefusal> {
  const m = await member(slug);
  if (!m) return notAllowed;
  if (!isCustomerId(id) || !expectedUpdatedAt) return invalid;
  const saved = await customerCall(m.db, "save_customer", {
    p_tenant_id: m.tenantId,
    p_customer: { id, expected_updated_at: expectedUpdatedAt, archived: archived === true },
  });
  if (!saved.ok) return saved;
  changed(slug);
  return { ok: true };
}

/** Sets "Do not rent" with its reason, or clears it (owners and managers). */
export async function setCustomerFlag(
  slug: string,
  id: string,
  flag: { on: boolean; reason: string; expectedUpdatedAt: string },
): Promise<{ ok: true } | CustomerRefusal> {
  const m = await member(slug);
  if (!m || !managesCustomers(m.membership.role)) return notAllowed;
  if (!isCustomerId(id) || !flag.expectedUpdatedAt) return invalid;
  const on = flag.on === true;
  const saved = await customerCall(m.db, "set_customer_flag", {
    p_tenant_id: m.tenantId,
    p_request: {
      customer_id: id,
      do_not_rent: on,
      ...(on ? { reason: text(flag.reason).trim() } : {}),
      expected_updated_at: flag.expectedUpdatedAt,
    },
  });
  if (!saved.ok) return saved;
  changed(slug);
  return { ok: true };
}

/** Every page that shows a customer is read again. */
function changed(slug: string) {
  revalidatePath(`/${slug}/customers`, "layout");
  revalidatePath(`/${slug}/orders`, "layout");
}
