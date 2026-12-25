"use server";

import { revalidatePath } from "next/cache";
import { getLocale } from "next-intl/server";
import { createClient } from "@mango/db/platform-server";
import {
  canSeeCustomers,
  deletesCustomers,
  detailFields,
  detailsToAdd,
  emptyDetails,
  isCustomerId,
  listShows,
  managesCustomers,
  pickedOf,
  reasonOfError,
  textFields,
  type CustomerDuplicate,
  type CustomerListPage,
  type CustomerOrdersPage,
  type CustomerRefusal,
  type CustomerValues,
  type ExistingCustomer,
  type ListCursor,
  type ListQuery,
  type OrdersCursor,
  type PickedCustomer,
} from "@/lib/customers";
import type { DeleteAnswer } from "@/lib/customer-delete";
import { sendDelete, type DeleteRequest } from "@/lib/customer-delete-data";
import { isMergeField, type MergeRefusal } from "@/lib/customer-merge";
import { sendMerge, type MergeRequest } from "@/lib/customer-merge-data";
import {
  customerCall,
  readCustomerList,
  readCustomerOrders,
  readDuplicates,
} from "@/lib/customers-data";
import { filesConfig } from "@/lib/files/config";
import { removeCustomerPhotos } from "@/lib/files/customer-delete-work";
import { numberToSave } from "@/lib/files/customer-number";
import { customerPhotoList, type CustomerPhotos } from "@/lib/files/customer-photos";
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

/** The photo field of a customer just added on an order; null: nothing of it shows. */
export async function customerPhotos(slug: string, id: string): Promise<CustomerPhotos | "failed" | null> {
  const m = await member(slug);
  if (!m || !isCustomerId(id)) return null;
  return customerPhotoList(m.membership, id);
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

const detailColumns =
  "id, full_name, phone, email, line_id, nationality, language, local_address, notes, tags, do_not_rent, do_not_rent_reason, updated_at, merged_into_id, anonymised_at";
/** With the passport number, locked, to see whether there is one: not read while file storage is off. */
const withNumber = `${detailColumns}, passport_number` as const;
const columnsNow = () => (filesConfig() ? withNumber : (detailColumns as typeof withNumber));

/**
 * Customers who may be the new one being typed, on New order's quick add
 * and on Customers, asked before Save: a failure is a failure, so nobody is
 * saved twice unseen. Each comes with "Do not rent" and its reason, so using
 * them warns as picking them does; when one can't be read, the check failed.
 */
export async function checkExisting(
  slug: string,
  typed: { full_name: string; phone: string; email: string },
): Promise<{ ok: true; rows: ExistingCustomer[] } | CustomerRefusal> {
  const m = await member(slug);
  if (!m) return notAllowed;
  const asked = {
    full_name: text(typed.full_name).trim().slice(0, 200),
    phone: text(typed.phone).trim().slice(0, 200),
    email: text(typed.email).trim().slice(0, 320),
  };
  if (!asked.full_name && !asked.phone && !asked.email) return { ok: true, rows: [] };
  const found = await readDuplicates(m.db, m.tenantId, asked);
  if (!found.ok) return found;
  if (found.rows.length === 0) return { ok: true, rows: [] };
  // At most five (customer_duplicates()).
  const { data, error } = await m.db
    .from("customers")
    .select(columnsNow())
    .eq("tenant_id", m.tenantId)
    .in("id", found.rows.map((row) => row.id));
  if (error) return { ok: false, reason: reasonOfError(error, "possible duplicates") };
  const byId = new Map(data.map((row) => [row.id, row]));
  const rows = found.rows.flatMap(({ id, archived, matches }) => {
    const row = byId.get(id);
    return row
      ? [{ ...pickedOf(row), archived, matches, updatedAt: row.updated_at, empty: emptyDetails(row) }]
      : [];
  });
  return rows.length === found.rows.length ? { ok: true, rows } : { ok: false, reason: "try_again" };
}

/** The same while typing: only a hint, so a failure is no hint. */
export async function findExisting(
  slug: string,
  typed: { full_name: string; phone: string; email: string },
): Promise<ExistingCustomer[]> {
  const answer = await checkExisting(slug, typed);
  return answer.ok ? answer.rows : [];
}

/**
 * Adds what was typed to a customer there already is, only where they have
 * nothing yet. The person saw what would be added on the copy named by
 * updated_at: if that copy has changed, or a field has a value, nothing is
 * saved and the answer is stale. save_customer() holds the copy to that
 * same updated_at under its lock, so nothing can be filled in between.
 */
export async function addCustomerDetails(
  slug: string,
  input: { id: string; expectedUpdatedAt: string; details: Partial<CustomerValues> },
): Promise<{ ok: true; customer: PickedCustomer } | CustomerRefusal> {
  const m = await member(slug);
  if (!m) return notAllowed;
  if (!isCustomerId(input.id) || !input.expectedUpdatedAt) return invalid;
  const { data, error } = await m.db
    .from("customers")
    .select(columnsNow())
    .eq("tenant_id", m.tenantId)
    .eq("id", input.id);
  if (error) return { ok: false, reason: reasonOfError(error, "customer details") };
  const row = data[0];
  if (!row) return { ok: false, reason: "not_found" };
  if (row.anonymised_at) return { ok: false, reason: "anonymised" };
  if (row.merged_into_id) return { ok: false, reason: "merged", mergedInto: row.merged_into_id };
  const typed: Partial<CustomerValues> = {};
  for (const field of textFields) {
    const value = input.details?.[field];
    if (typeof value === "string") typed[field] = value;
  }
  if (Array.isArray(input.details?.tags)) typed.tags = input.details.tags;
  if (typeof input.details?.passport_number === "string")
    typed.passport_number = input.details.passport_number;
  const asked = detailsToAdd(typed, detailFields);
  if (Object.keys(asked).length === 0) return invalid;
  const { passport_number: number, ...details } = detailsToAdd(typed, emptyDetails(row));
  if (
    row.updated_at !== input.expectedUpdatedAt ||
    Object.keys(details).length + (number === undefined ? 0 : 1) !== Object.keys(asked).length
  )
    return { ok: false, reason: "stale" };
  const locked = number === undefined ? null : await numberToSave(m.db, m.tenantId, undefined, number);
  if (locked && !locked.ok) return locked;
  const saved = await customerCall(m.db, "save_customer", {
    p_tenant_id: m.tenantId,
    p_customer: { id: input.id, expected_updated_at: input.expectedUpdatedAt, ...details, ...locked?.field },
  });
  if (!saved.ok) return saved;
  changed(slug);
  return {
    ok: true,
    customer: {
      ...pickedOf(row),
      phone: details.phone ?? row.phone,
      email: details.email ?? row.email,
    },
  };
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
  const number = input.changes?.passport_number;
  if (typeof number === "string") {
    const locked = await numberToSave(m.db, m.tenantId, input.id, number);
    if (!locked.ok) return locked;
    Object.assign(fields, locked.field);
  }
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

/**
 * Merges two customers who are one person (owners and managers; the database
 * checks the role again). There is no way back, so what would be lost is the
 * database's own answer, held against what the person ticked (sendMerge()).
 */
export async function mergeCustomers(
  slug: string,
  input: MergeRequest,
): Promise<{ ok: true } | MergeRefusal> {
  const m = await member(slug);
  if (!m || !managesCustomers(m.membership.role)) return { ok: false, reason: "not_allowed" };
  const { keepId, mergeId, keepUpdatedAt, mergeUpdatedAt, accepted, numberOf } = input;
  if (
    !isCustomerId(text(keepId)) ||
    !isCustomerId(text(mergeId)) ||
    !text(keepUpdatedAt) ||
    !text(mergeUpdatedAt) ||
    !Array.isArray(accepted)
  )
    return { ok: false, reason: "invalid" };
  const answer = await sendMerge(m.db, m.tenantId, {
    keepId,
    mergeId,
    keepUpdatedAt,
    mergeUpdatedAt,
    accepted: accepted.filter(isMergeField),
    ...(isCustomerId(text(numberOf)) ? { numberOf } : {}),
  });
  // With the other number chosen the kept customer was saved, whatever the merge said.
  if (answer.ok || numberOf === mergeId) changed(slug);
  return answer;
}

/**
 * Deletes a customer (the owner; the database checks the role again). There
 * is no way back. Money owed or in credit is the database's own answer, held
 * against what the person was shown and ticked (sendDelete()).
 */
export async function deleteCustomer(slug: string, input: DeleteRequest): Promise<DeleteAnswer> {
  const m = await member(slug);
  if (!m || !deletesCustomers(m.membership.role)) return { ok: false, reason: "not_allowed" };
  const { customerId, expectedUpdatedAt, accepted } = input;
  if (
    !isCustomerId(text(customerId)) ||
    !text(expectedUpdatedAt) ||
    (accepted !== null && typeof accepted !== "string")
  )
    return { ok: false, reason: "invalid" };
  const answer = await sendDelete(m.db, m.tenantId, { customerId, expectedUpdatedAt, accepted });
  // Deleted already: by a press whose answer was lost, or by somebody else.
  if (answer.ok || answer.reason === "anonymised") changed(slug);
  return answer.ok ? removeCustomerPhotos(m.tenantId, customerId, answer) : answer;
}

/** Every page that shows a customer is read again. */
function changed(slug: string) {
  revalidatePath(`/${slug}/customers`, "layout");
  revalidatePath(`/${slug}/orders`, "layout");
}
