/**
 * Shared by the invoice tests (part 2.4; migration 20270101003820): the
 * calls, and what an invoice's frozen content holds.
 */
import type { Bill } from "../../lib/papers/content";
import { type Db, type TestTenant } from "./helpers";
import type { Called } from "./ledger";
import { type Paper, papers } from "./papers";

export type Invoice = Omit<Paper, "content"> & {
  erased_at: string | null;
  content: Omit<Paper["content"], "bill"> & { bill: Bill };
};

const call = async (db: Db, fn: string, tenant: TestTenant, orderId: string): Promise<Called> => {
  const { data, error } = await db.rpc(
    fn as never,
    { p_tenant_id: tenant.id, p_order_id: orderId } as never,
  );
  return { data: data as Called["data"], error };
};

export const issueInvoice = (db: Db, tenant: TestTenant, orderId: string) =>
  call(db, "issue_invoice", tenant, orderId);
export const orderInvoices = (db: Db, tenant: TestTenant, orderId: string) =>
  call(db, "order_invoices", tenant, orderId);
export const orderSummary = (db: Db, tenant: TestTenant, orderId: string) =>
  call(db, "order_summary", tenant, orderId);

/** The order's invoices as stored, oldest first. */
export const invoices = async (orderId: string) =>
  (await papers(orderId)).filter((p) => p.kind === "INV") as unknown as Invoice[];

/** An invoice that must be made: its stored row. */
export async function billed(db: Db, tenant: TestTenant, orderId: string): Promise<Invoice> {
  const { data, error } = await issueInvoice(db, tenant, orderId);
  if (error) throw new Error(`${error.code} ${error.message}`);
  if (!data?.ok) throw new Error(`Refused: ${JSON.stringify(data)}`);
  const found = (await invoices(orderId)).find((p) => p.id === data.document_id);
  if (!found) throw new Error("The invoice is not stored");
  return found;
}

export type ListedInvoice = {
  document_id: string;
  code: string;
  date: string;
  total: number;
  currency: string;
  state: "current" | "changed" | "settled" | "replaced";
};
export type OrderInvoices = {
  ok: boolean;
  reason?: string;
  on: boolean;
  may_make: boolean;
  why_not: string | null;
  invoices: ListedInvoice[];
};
/** What the order shows of its invoices, newest first. */
export async function shown(db: Db, tenant: TestTenant, orderId: string): Promise<OrderInvoices> {
  const { data, error } = await orderInvoices(db, tenant, orderId);
  if (error) throw new Error(`${error.code} ${error.message}`);
  return data as unknown as OrderInvoices;
}
