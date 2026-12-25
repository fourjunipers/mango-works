import "server-only";
import { z } from "zod";
import type { createClient } from "@mango/db/platform-server";
import { isSlip, paperKinds, type PaperKindCode } from "./papers-kinds";
import { isOrderTryAgain } from "./try-again";

/**
 * What the screens read and make of a shop's papers (part 2.1), as the
 * signed-in member; the database checks the role in every call. An answer
 * that isn't whole is a read that failed, never a list with less in it.
 * Only an error's code is logged: a paper holds names and amounts.
 */
type Client = Awaited<ReturnType<typeof createClient>>;

export type PapersProblem = "not_allowed" | "not_found" | "failed";
export type PapersRead<T> = { kind: "ready"; data: T } | { kind: PapersProblem };

export type PapersCursor = { at: string; id: string };
export type PapersFilters = {
  kind?: PaperKindCode;
  /** The paper's own date, "2026-12-24". */
  from?: string;
  to?: string;
  before?: PapersCursor | null;
};

export type ListedPaper = {
  id: string;
  /** null: an invoice, which no payment made. */
  paymentId: string | null;
  kind: PaperKindCode;
  code: string;
  date: string;
  total: number;
  vat: number;
  currency: string;
  canceled: boolean;
  orderId: string;
  orderNumber: number;
  /** null: a walk-in customer. */
  buyer: string | null;
  corrects: string | null;
};
export type MissingPaper = {
  paymentId: string;
  orderId: string;
  orderNumber: number;
  kind: PaperKindCode;
  amount: number;
  currency: string;
  at: string;
};
/** A refund whose VAT was taken from the invoice, for somebody to look at. */
export type RefundToLookAt = {
  paymentId: string;
  orderId: string;
  orderNumber: number;
  amount: number;
  currency: string;
  at: string;
  /** null: its paper is missing. */
  paper: { id: string; code: string } | null;
};
export type PapersPage = {
  on: boolean;
  papers: ListedPaper[];
  next: PapersCursor | null;
  /** Every missing paper of the shop, oldest first, whatever the filters. */
  missing: MissingPaper[];
  /** Refunds "for a look", newest first, whatever the filters. */
  look: RefundToLookAt[];
};

const kind = z.enum(paperKinds);
const whole = z.int();
const refused = z.object({ ok: z.literal(false), reason: z.string() });
const missingRow = z.object({
  payment_id: z.string(),
  order_id: z.string(),
  kind,
  amount: whole,
  currency: z.string(),
  received_at: z.string(),
});
const listAnswer = z.object({
  ok: z.literal(true),
  on: z.boolean(),
  documents: z.array(
    z.object({
      document_id: z.string(),
      payment_id: z.string().nullable(),
      kind,
      code: z.string(),
      date: z.string(),
      total: whole,
      vat: whole,
      currency: z.string(),
      status: z.string(),
      order_id: z.string(),
      buyer_name: z.string().nullable(),
      corrects_code: z.string().nullable(),
    }),
  ),
  next: z.object({ at: z.string(), id: z.string() }).nullable(),
  missing: z.array(missingRow),
  look: z.array(
    missingRow.omit({ kind: true }).extend({
      document_id: z.string().nullable(),
      code: z.string().nullable(),
    }),
  ),
});

const failed = (step: string, code: string | undefined) => {
  console.error("papers failed", step, code ?? "");
  return { kind: "failed" } as const;
};

async function call<T>(
  step: "papers_list" | "order_documents",
  asked: PromiseLike<{ data: unknown; error: { code?: string } | null }>,
  shape: z.ZodType<T>,
): Promise<PapersRead<T>> {
  const { data, error } = await asked;
  if (error) return failed(step, error.code);
  const no = refused.safeParse(data);
  if (no.success) {
    const { reason } = no.data;
    return reason === "not_allowed" || reason === "not_found"
      ? { kind: reason }
      : failed(step, "reason");
  }
  const yes = shape.safeParse(data);
  return yes.success ? { kind: "ready", data: yes.data } : failed(step, "answer");
}

/** Orders asked for in one address: more would make it too long. */
const AT_ONCE = 100;

/** The orders' own numbers ("#1042"): papers_list() has only their codes. */
async function orderNumbers(
  db: Client,
  tenantId: string,
  ids: string[],
): Promise<Map<string, number> | null> {
  const all = [...new Set(ids)];
  const chunks = Array.from({ length: Math.ceil(all.length / AT_ONCE) }, (_, i) =>
    all.slice(i * AT_ONCE, (i + 1) * AT_ONCE),
  );
  const answers = await Promise.all(
    chunks.map((chunk) =>
      db.from("orders").select("id, number").eq("tenant_id", tenantId).in("id", chunk),
    ),
  );
  const numbers = new Map<string, number>();
  for (const { data, error } of answers) {
    if (error) {
      failed("orders", error.code);
      return null;
    }
    for (const row of data) if (row.number !== null) numbers.set(row.id, row.number);
  }
  return all.every((id) => numbers.has(id)) ? numbers : null;
}

export async function papersPage(
  db: Client,
  tenantId: string,
  { before, ...filters }: PapersFilters,
  limit = 50,
): Promise<PapersRead<PapersPage>> {
  const read = await call(
    "papers_list",
    db.rpc("papers_list", {
      p_tenant_id: tenantId,
      p_filters: { ...filters, limit, ...(before ? { before } : {}) },
    }),
    listAnswer,
  );
  if (read.kind !== "ready") return read;
  const { on, documents, next, missing, look } = read.data;
  const numbers = await orderNumbers(db, tenantId, [...documents, ...missing, ...look].map((r) => r.order_id));
  if (!numbers) return { kind: "failed" };
  return {
    kind: "ready",
    data: {
      on,
      next,
      papers: documents.map((d) => ({
        id: d.document_id,
        paymentId: d.payment_id,
        kind: d.kind,
        code: d.code,
        date: d.date,
        total: d.total,
        vat: d.vat,
        currency: d.currency,
        canceled: d.status === "canceled",
        orderId: d.order_id,
        orderNumber: numbers.get(d.order_id)!,
        buyer: d.buyer_name,
        corrects: d.corrects_code,
      })),
      missing: missing.map((m) => ({
        paymentId: m.payment_id,
        orderId: m.order_id,
        orderNumber: numbers.get(m.order_id)!,
        kind: m.kind,
        amount: m.amount,
        currency: m.currency,
        at: m.received_at,
      })),
      look: look.map((l) => ({
        paymentId: l.payment_id,
        orderId: l.order_id,
        orderNumber: numbers.get(l.order_id)!,
        amount: l.amount,
        currency: l.currency,
        at: l.received_at,
        paper: l.document_id && l.code ? { id: l.document_id, code: l.code } : null,
      })),
    },
  };
}

// ------------------------------------------------------------- one order

/** Where a payment's paper stands; order_documents()'s own words. */
const states = [
  "made",
  "missing",
  "before_switch",
  "none",
  "undone",
  "reversed",
  "marketplace",
  "withholds_tax",
] as const;

/** A payment, refund or deposit of an order, with its paper. */
export type PaymentPaper = {
  paymentId: string;
  paymentKind: "payment" | "refund" | "deposit_in" | "deposit_out";
  amount: number;
  state: (typeof states)[number];
  /** The kind it has, or would get when it is missing. */
  kind: PaperKindCode | null;
  paper: { id: string; code: string; canceled: boolean } | null;
};

const orderAnswer = z.object({
  ok: z.literal(true),
  on: z.boolean(),
  documents: z.array(z.object({ document_id: z.string(), status: z.string() })),
  payments: z.array(
    z.object({
      payment_id: z.string(),
      payment_kind: z.enum(["payment", "refund", "deposit_in", "deposit_out"]),
      amount: whole,
      paper: z.enum(states),
      kind: kind.nullable(),
      document_id: z.string().nullable(),
      code: z.string().nullable(),
    }),
  ),
});

/** Nothing at all while the shop has papers off. Oldest first. */
export async function orderPapers(
  db: Client,
  tenantId: string,
  orderId: string,
): Promise<PapersRead<PaymentPaper[]>> {
  const read = await call(
    "order_documents",
    db.rpc("order_documents", { p_tenant_id: tenantId, p_order_id: orderId }),
    orderAnswer,
  );
  if (read.kind !== "ready") return read;
  const canceled = new Set(
    read.data.documents.filter((d) => d.status === "canceled").map((d) => d.document_id),
  );
  return {
    kind: "ready",
    data: !read.data.on
      ? []
      : read.data.payments.map((p) => ({
          paymentId: p.payment_id,
          paymentKind: p.payment_kind,
          amount: p.amount,
          state: p.paper,
          kind: p.kind,
          paper:
            p.document_id && p.code
              ? { id: p.document_id, code: p.code, canceled: canceled.has(p.document_id) }
              : null,
        })),
  };
}

// ---------------------------------------------------------- make a paper

/**
 * Why a paper couldn't be made, as the screen says it. The database's own
 * words (paper_content()) that somebody at the counter can do something
 * about; the rest is "failed".
 */
const why = {
  paper_name_unprintable: "name_unprintable",
  paper_text_unprintable: "shop_unprintable",
  paper_text_too_long: "too_long",
  paper_invoice_missing: "invoice_missing",
  "55P03": "try_again",
  "57014": "try_again",
  "40P01": "try_again",
} as const;

export type MakeRefusal =
  | (typeof why)[keyof typeof why]
  | "not_allowed"
  | "not_found"
  | "not_missing"
  | "failed"
  | "no_answer";
export type MakeAnswer =
  | { ok: true; papers: { id: string; code: string; kind: PaperKindCode; paymentId: string }[] }
  | { ok: false; reason: MakeRefusal };

const madeAnswer = z.object({
  ok: z.literal(true),
  documents: z.array(
    z.object({ document_id: z.string(), code: z.string(), kind, payment_id: z.string() }),
  ),
});

/** "Make paper". Pressed twice it makes one: the second is told not_missing. */
export async function makePaper(
  db: Client,
  tenantId: string,
  paymentId: string,
): Promise<MakeAnswer> {
  const { data, error } = await db.rpc("make_missing_paper", {
    p_tenant_id: tenantId,
    p_payment_id: paymentId,
  });
  if (error) {
    if (isOrderTryAgain(error)) return { ok: false, reason: "try_again" };
    failed("make_missing_paper", error.code);
    // No code: nobody knows whether it was made.
    return { ok: false, reason: error.code ? "failed" : "no_answer" };
  }
  const made = madeAnswer.safeParse(data);
  if (made.success)
    return {
      ok: true,
      papers: made.data.documents.map((d) => ({
        id: d.document_id,
        code: d.code,
        kind: d.kind,
        paymentId: d.payment_id,
      })),
    };
  const no = z.object({ reason: z.string(), why: z.string().optional() }).safeParse(data);
  const reason = no.data?.reason;
  if (reason === "not_allowed" || reason === "not_found" || reason === "not_missing")
    return { ok: false, reason };
  const word = no.data?.why ?? "";
  if (Object.hasOwn(why, word)) return { ok: false, reason: why[word as keyof typeof why] };
  failed("make_missing_paper", word || "answer");
  return { ok: false, reason: "failed" };
}

// ------------------------------------------------ before a customer goes

export type MissingTaxPapers = {
  on: boolean;
  count: number;
  /** Where they are: the orders, oldest first, each once. */
  orders: { id: string; number: number }[];
};

/**
 * The tax papers still missing on a customer's orders, for the owner who is
 * about to delete the customer. A deposit slip is no tax paper.
 */
export async function missingTaxPapers(
  db: Client,
  tenantId: string,
  customerId: string,
): Promise<PapersRead<MissingTaxPapers>> {
  const read = await papersPage(db, tenantId, {}, 1);
  if (read.kind !== "ready") return read;
  const { on } = read.data;
  const missing = read.data.missing.filter((m) => !isSlip(m.kind));
  const ids = [...new Set(missing.map((m) => m.orderId))];
  const theirs = new Set<string>();
  for (let i = 0; i < ids.length; i += AT_ONCE) {
    const { data, error } = await db
      .from("orders")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("customer_id", customerId)
      .in("id", ids.slice(i, i + AT_ONCE));
    if (error) return failed("customer orders", error.code);
    for (const row of data) theirs.add(row.id);
  }
  const of = missing.filter((m) => theirs.has(m.orderId));
  return {
    kind: "ready",
    data: {
      on,
      count: of.length,
      orders: [...new Map(of.map((m) => [m.orderId, m.orderNumber]))].map(([id, number]) => ({
        id,
        number,
      })),
    },
  };
}
