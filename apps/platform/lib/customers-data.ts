import "server-only";
import { createClient } from "@mango/db/platform-server";
import { allPages } from "@mango/db/paged";
import { nameOf } from "./customer-choices";
import {
  listFilters,
  reasonOfAnswer,
  reasonOfError,
  type CustomerDuplicate,
  type CustomerListPage,
  type CustomerOrdersPage,
  type CustomerProfile,
  type CustomerRefusal,
  type CustomerRow,
  type ListCursor,
  type ListQuery,
  type OrdersCursor,
} from "./customers";
import { exactAuditRows, type AuditRow } from "./history";

/**
 * The Customers reads and writes, as the signed-in member (the database
 * checks the role again). Every refusal and every error comes back as an
 * answer, never thrown: a thrown database error would be logged with its
 * details, which can hold a customer's name or phone.
 */
type Client = Awaited<ReturnType<typeof createClient>>;

/** One of the customer functions called: its answer, or why not. */
export async function customerCall<T extends object>(
  db: Client,
  fn:
    | "customer_list"
    | "customer_view"
    | "customer_orders"
    | "customer_duplicates"
    | "save_customer"
    | "set_customer_flag",
  args: Record<string, unknown>,
): Promise<({ ok: true } & T) | CustomerRefusal> {
  const { data, error } = await db.rpc(fn as never, args as never);
  if (error) return { ok: false, reason: reasonOfError(error, fn) };
  const answer = data as unknown as
    | ({ ok: true } & T)
    | { ok: false; reason: string; merged_into?: string };
  if (answer.ok) return answer;
  return {
    ok: false,
    reason: reasonOfAnswer(answer.reason),
    ...(answer.merged_into ? { mergedInto: answer.merged_into } : {}),
  };
}

export async function readCustomerList(
  db: Client,
  tenantId: string,
  query: ListQuery,
  after: ListCursor | null,
  locale: string,
): Promise<CustomerListPage | CustomerRefusal> {
  const answer = await customerCall<{ rows: CustomerRow[]; next: ListCursor | null }>(
    db,
    "customer_list",
    { p_tenant_id: tenantId, p_filters: listFilters(query, after) },
  );
  if (!answer.ok) return answer;
  return {
    ok: true,
    rows: answer.rows.map((row) => ({ ...row, country: nameOf(row.nationality, "region", locale) })),
    next: answer.next,
  };
}

export async function readCustomer(
  tenantId: string,
  id: string,
): Promise<CustomerProfile | { ok: true; merged_into: string } | CustomerRefusal> {
  return customerCall<Omit<CustomerProfile, "ok"> | { merged_into: string }>(
    await createClient(),
    "customer_view",
    { p_tenant_id: tenantId, p_customer_id: id },
  );
}

export async function readCustomerOrders(
  db: Client,
  tenantId: string,
  id: string,
  after: OrdersCursor | null,
): Promise<CustomerOrdersPage | CustomerRefusal> {
  return customerCall<Omit<CustomerOrdersPage, "ok">>(db, "customer_orders", {
    p_tenant_id: tenantId,
    p_customer_id: id,
    p_page: { ...(after ? { after } : {}), page_size: 50 },
  });
}

/** Who may be the same person: a hint, so a failed read is no hint at all. */
export async function readDuplicates(
  db: Client,
  tenantId: string,
  customer: { id?: string; full_name?: string; phone?: string; email?: string },
): Promise<{ ok: true; rows: CustomerDuplicate[] } | CustomerRefusal> {
  return customerCall<{ rows: CustomerDuplicate[] }>(db, "customer_duplicates", {
    p_tenant_id: tenantId,
    p_customer: customer,
  });
}

/** Whether the database has the customer functions yet (migration 20270101001600). */
export async function customersReady(tenantId: string): Promise<true | CustomerRefusal> {
  const answer = await customerCall(await createClient(), "customer_duplicates", {
    p_tenant_id: tenantId,
    p_customer: {},
  });
  return answer.ok ? true : answer;
}

/** The customer's audit rows, newest first (owners and managers: the log's own policy). */
export async function readCustomerAudit(
  tenantId: string,
  id: string,
): Promise<AuditRow[] | null> {
  const db = await createClient();
  try {
    const rows = await allPages(
      (from, to) =>
        db
          .from("audit_events")
          .select("id, entity, entity_id, action, actor, before::text, after::text, at", {
            count: "exact",
          })
          .eq("tenant_id", tenantId)
          .eq("entity", "customers")
          .eq("entity_id", id)
          .order("at", { ascending: false })
          .order("id", { ascending: false })
          .range(from, to),
      { key: (row) => String(row.id) },
    );
    return exactAuditRows(rows);
  } catch {
    // Its text could quote a row: only that it failed is logged.
    console.error("customer changes not read");
    return null;
  }
}

/** What an order's page and New order say about its customer. */
export type CustomerWarning = { doNotRent: boolean; reason: string | null };

/**
 * The customer's flag for the order page, in one small select (order_view()
 * is not re-created). Null when it can't be read; the order page still opens.
 */
export async function readCustomerWarning(
  tenantId: string,
  id: string,
): Promise<CustomerWarning | null> {
  const db = await createClient();
  const { data, error } = await db
    .from("customers")
    .select("do_not_rent, do_not_rent_reason")
    .eq("tenant_id", tenantId)
    .eq("id", id);
  if (error) {
    reasonOfError(error, "customer flag");
    return null;
  }
  const row = data[0];
  return row ? { doNotRent: row.do_not_rent, reason: row.do_not_rent_reason } : null;
}

/**
 * The order's customer for the order page's card: the address of their
 * profile, and the flag. One that couldn't be read is null, never false: the
 * card says so, and nobody takes it for "no warning".
 */
export async function customerCardProfile(slug: string, tenantId: string, id: string) {
  const warning = await readCustomerWarning(tenantId, id);
  return {
    href: `/${slug}/customers/${id}`,
    doNotRent: warning ? warning.doNotRent : null,
    reason: warning?.reason ?? null,
  };
}
