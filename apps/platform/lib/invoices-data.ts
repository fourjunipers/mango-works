import "server-only";
import { z } from "zod";
import type { createClient } from "@mango/db/platform-server";
import type { PapersRead } from "./papers-data";
import { isOrderTryAgain } from "./try-again";

/**
 * An order's invoices (part 2.4): bills for what is still owed, no tax
 * papers. Read and made as the signed-in member; the database decides who
 * may, works out every figure, and says whether an invoice still fits its
 * order. Only an error's code is logged: a bill holds names and amounts.
 */
type Client = Awaited<ReturnType<typeof createClient>>;

const states = ["current", "changed", "settled", "replaced"] as const;
export type OrderInvoice = {
  id: string;
  code: string;
  date: string;
  total: number;
  currency: string;
  /** The newest: does it still fit the order? An older one: "replaced". */
  state: (typeof states)[number];
};
export type OrderInvoices = {
  on: boolean;
  mayMake: boolean;
  /** Why none can be made now: issue_invoice()'s names, or "same". */
  whyNot: string | null;
  maySummary: boolean;
  /** The newest first. */
  invoices: OrderInvoice[];
};

const answer = z.object({
  ok: z.literal(true),
  on: z.boolean(),
  may_make: z.boolean(),
  why_not: z.string().nullable(),
  may_summary: z.boolean(),
  invoices: z.array(
    z.object({
      document_id: z.string(),
      code: z.string(),
      date: z.string(),
      total: z.int(),
      currency: z.string(),
      state: z.enum(states),
    }),
  ),
});

const failed = (step: string, code: string | undefined) => {
  console.error("invoices failed", step, code ?? "");
  return { kind: "failed" } as const;
};

/** An answer that isn't whole is a read that failed, never fewer invoices. */
export async function orderInvoices(
  db: Client,
  tenantId: string,
  orderId: string,
): Promise<PapersRead<OrderInvoices>> {
  const { data, error } = await db.rpc("order_invoices", {
    p_tenant_id: tenantId,
    p_order_id: orderId,
  });
  if (error) return failed("order_invoices", error.code);
  const reason = refused(data)?.reason;
  if (reason === "not_allowed" || reason === "not_found") return { kind: reason };
  const read = answer.safeParse(data);
  if (!read.success) return failed("order_invoices", "answer");
  const { on, may_make, why_not, may_summary, invoices } = read.data;
  return {
    kind: "ready",
    data: {
      on,
      mayMake: may_make,
      whyNot: why_not,
      maySummary: may_summary,
      invoices: invoices.map(({ document_id, code, date, total, currency, state }) => ({
        id: document_id, code, date, total, currency, state,
      })),
    },
  };
}

const refusal = z.object({ ok: z.literal(false), reason: z.string(), why: z.string().optional() });
const refused = (data: unknown) => refusal.safeParse(data).data;

/** What somebody at the counter can do something about; the rest is "failed". */
const reasons = [
  "not_allowed",
  "not_found",
  "nothing_open",
  "customer_needed",
  "customer_anonymised",
  "hold_expired",
] as const;
const why = {
  paper_name_unprintable: "name_unprintable",
  paper_text_unprintable: "shop_unprintable",
  paper_text_too_long: "too_long",
  paper_too_long: "too_long",
  paper_vat_unregistered: "vat_unregistered",
} as const;

export type InvoiceRefusal =
  | (typeof reasons)[number]
  | (typeof why)[keyof typeof why]
  | "try_again"
  | "failed"
  | "no_answer";
export type InvoiceAnswer =
  | { ok: true; id: string; code: string }
  | { ok: false; reason: InvoiceRefusal };

const made = z.object({ ok: z.literal(true), document_id: z.string(), code: z.string() });

/** "Make an invoice". Pressed twice it makes one: the second gets the same. */
export async function makeInvoice(
  db: Client,
  tenantId: string,
  orderId: string,
): Promise<InvoiceAnswer> {
  const { data, error } = await db.rpc("issue_invoice", {
    p_tenant_id: tenantId,
    p_order_id: orderId,
  });
  if (error) {
    if (isOrderTryAgain(error)) return { ok: false, reason: "try_again" };
    failed("issue_invoice", error.code);
    // No code: nobody knows whether it was made.
    return { ok: false, reason: error.code ? "failed" : "no_answer" };
  }
  const yes = made.safeParse(data);
  if (yes.success) return { ok: true, id: yes.data.document_id, code: yes.data.code };
  const no = refused(data);
  const known = reasons.find((r) => r === no?.reason);
  if (known) return { ok: false, reason: known };
  const word = no?.why ?? "";
  if (Object.hasOwn(why, word)) return { ok: false, reason: why[word as keyof typeof why] };
  failed("issue_invoice", word || no?.reason || "answer");
  return { ok: false, reason: "failed" };
}
