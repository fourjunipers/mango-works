import "server-only";
import { z } from "zod";
import type { createClient } from "@mango/db/platform-server";
import { notThere } from "./papers-print";
import { isOrderTryAgain } from "./try-again";

/**
 * "Paper to" and "Make the paper again" (documents-and-emails.md part 1.3),
 * as the signed-in member; the database checks the role in every call.
 *
 * NOT YET TRIED ON THE DATABASE (25 Dec 2026): written from the list of
 * functions, tested against made-up answers. Until that migration is in,
 * every call answers "not_there" and the page says it isn't open yet.
 * Only an error's code is logged, never a name or a tax ID.
 */
type Client = Awaited<ReturnType<typeof createClient>>;

const text = z.string().nullable();
const buyer = z.object({ name: text, address: text, tax_id: text, branch: text });
export type Buyer = z.infer<typeof buyer>;
const paperTo = buyer.extend({ source: z.enum(["order", "customer", "walk_in"]) });
export type PaperTo = z.infer<typeof paperTo>;

const orderBuyer = z.object({
  ok: z.literal(true),
  customer_id: text,
  saved: buyer.nullable(),
  withholds_tax: z.boolean(),
  may_withhold: z.boolean(),
  may_stop_withholding: z.boolean(),
  paper_to: paperTo,
});
export type OrderBuyer = Omit<z.infer<typeof orderBuyer>, "ok">;

export type BuyerRead =
  | { kind: "ready"; data: OrderBuyer }
  | { kind: "not_there" | "not_found" | "failed" };

const log = (step: string, code: string | undefined) =>
  console.error("papers failed", step, code ?? "");

const call = (db: Client, fn: string, args: Record<string, unknown>) =>
  db.rpc(fn as never, args as never) as unknown as PromiseLike<{
    data: unknown;
    error: { code?: string; message?: string } | null;
  }>;

export async function readOrderBuyer(db: Client, tenantId: string, orderId: string): Promise<BuyerRead> {
  const { data, error } = await call(db, "order_buyer", { p_tenant_id: tenantId, p_order_id: orderId });
  if (error) {
    if (notThere(error)) return { kind: "not_there" };
    log("order_buyer", error.code);
    return { kind: "failed" };
  }
  const yes = orderBuyer.safeParse(data);
  if (yes.success) return { kind: "ready", data: yes.data };
  if ((data as { ok?: unknown } | null)?.ok === false) return { kind: "not_found" };
  log("order_buyer", "answer");
  return { kind: "failed" };
}

// ----------------------------------------------------------------- save

/** A refusal, by the field it stands under and its words (Papers.to.errors). */
const refusals: Record<string, [field: string, key: string]> = {
  not_allowed: ["form", "notAllowed"],
  not_found: ["form", "notAllowed"],
  customer_changed: ["form", "customerChanged"],
  customer_anonymised: ["form", "customerDeleted"],
  name_missing: ["name", "nameMissing"],
  tax_id_unfit: ["tax_id", "taxId"],
  branch_unfit: ["branch_number", "branch"],
  has_papers: ["withholds_tax", "hasPapers"],
  money_taken: ["withholds_tax", "moneyTaken"],
};
export type SaveBuyerAnswer = { ok: true } | { ok: false; errors: Record<string, string> };

const no = (field: string, key: string): SaveBuyerAnswer => ({
  ok: false,
  errors: { [field]: `errors.${key}` },
});

/** `get` reads the form's boxes: name, address, tax_id, branch, branch_number, withholds_tax. */
export async function saveOrderBuyer(
  db: Client,
  tenantId: string,
  orderId: string,
  box: (box: string) => string,
): Promise<SaveBuyerAnswer> {
  // The browser sends a line end as two signs; the database counts one.
  const get = (name: string) => box(name).replaceAll("\r\n", "\n");
  for (const [name, most] of [["name", 200], ["address", 500], ["tax_id", 40]] as const)
    if (get(name).trim().length > most) return no(name, "tooLong");
  let branch: string | null = get("branch") || null;
  if (branch === "branch") {
    branch = get("branch_number").trim();
    if (!/^[0-9]{5}$/.test(branch)) return no("branch_number", "branch");
  }
  const { data, error } = await call(db, "save_order_buyer", {
    p_tenant_id: tenantId,
    p_order_id: orderId,
    p_buyer: {
      customer_id: get("customer_id") || null,
      name: get("name").trim() || null,
      address: get("address").trim() || null,
      tax_id: get("tax_id").trim() || null,
      branch,
      // A tick that couldn't be changed isn't sent: what is saved stays.
      ...(get("may_tick") ? { withholds_tax: get("withholds_tax") !== "" } : {}),
    },
  });
  if (error) {
    if (isOrderTryAgain(error)) return no("form", "tryAgain");
    if (notThere(error)) return no("form", "notThere");
    log("save_order_buyer", error.code);
    return no("form", error.code ? "failed" : "noAnswer");
  }
  const answer = data as { ok?: boolean; reason?: string; field?: string } | null;
  if (answer?.ok === true) return { ok: true };
  if (answer?.reason === "unprintable")
    return no(answer.field === "address" ? "address" : "name", "unprintable");
  const known = Object.hasOwn(refusals, answer?.reason ?? "") ? refusals[answer!.reason!] : undefined;
  if (known) return no(...known);
  log("save_order_buyer", "answer");
  return no("form", "failed");
}

// ----------------------------------------------------- make it again

const reasons = [
  "not_allowed", "not_found", "replaced", "canceled", "follows_paper", "wrong_kind",
  "month_over", "customer_anonymised", "buyer_missing", "buyer_changed", "same_buyer", "unprintable",
] as const;
export type AgainRefusal = (typeof reasons)[number] | "try_again" | "not_there" | "failed" | "no_answer";
export type AgainAnswer =
  | { ok: true; papers: { id: string; code: string; replaces: string }[] }
  /** `code`: the paper the refusal is about, for replaced and follows_paper. */
  | { ok: false; reason: AgainRefusal; code?: string };

const again = z.object({
  ok: z.literal(true),
  documents: z.array(
    z.object({ document_id: z.string(), code: z.string(), replaces_code: z.string() }),
  ),
});
const refused = z.object({ ok: z.literal(false), reason: z.enum(reasons), code: z.string().optional() });

/** `shown`: who the dialog said the paper will be made out to. */
export async function reissuePaper(
  db: Client,
  tenantId: string,
  paperId: string,
  shown: Buyer,
  reason: string,
): Promise<AgainAnswer> {
  const { data, error } = await call(db, "reissue_document", {
    p_tenant_id: tenantId,
    p_document_id: paperId,
    p_request: {
      buyer: { name: shown.name, address: shown.address, tax_id: shown.tax_id, branch: shown.branch },
      ...(reason.trim() ? { reason: reason.trim().slice(0, 500) } : {}),
    },
  });
  if (error) {
    if (isOrderTryAgain(error)) return { ok: false, reason: "try_again" };
    if (notThere(error)) return { ok: false, reason: "not_there" };
    log("reissue_document", error.code);
    return { ok: false, reason: error.code ? "failed" : "no_answer" };
  }
  const yes = again.safeParse(data);
  if (yes.success)
    return {
      ok: true,
      papers: yes.data.documents.map((d) => ({ id: d.document_id, code: d.code, replaces: d.replaces_code })),
    };
  const said = refused.safeParse(data);
  if (said.success) return said.data;
  log("reissue_document", "answer");
  return { ok: false, reason: "failed" };
}
