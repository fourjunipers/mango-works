import "server-only";
/**
 * The rental agreement as a PDF: read as the signed-in member, drawn, handed
 * back. Nothing is stored and nothing is cached. The database decides who
 * may read (agreement_view(), agreement_offer(): owner, manager, staff of
 * that very shop); every other answer is "not found".
 *
 * A signed one is drawn from what was signed, alone. The one to sign by hand
 * is drawn from today's offer, what the page would show, and leaves nothing
 * behind: what is signed on paper is not in the system.
 */
import type { createClient } from "@mango/db/platform-server";
import { drawAgreement, drawAgreementToSign } from "../papers/agreement/draw";
import { PaperContentError } from "../papers/errors";
import { papersAreLive } from "../papers/live";

type Client = Awaited<ReturnType<typeof createClient>>;

const REFUSALS = [
  "order_canceled",
  "hold_expired",
  "no_customer",
  "customer_deleted",
  "no_terms",
] as const;
export type AgreementRefusal = (typeof REFUSALS)[number];

export type AgreementPdfAnswer =
  /** `name`: the file's name without ".pdf"; never a person's. */
  | { kind: "ready"; pdf: Uint8Array; name: string }
  | { kind: "not_found" }
  /** To sign by hand only: why this order has none. */
  | { kind: "refused"; reason: AgreementRefusal }
  | { kind: "failed" };

/** compress: false gives readable content, for tests. */
type Options = { compress?: boolean };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

const failed = (step: string, code: string): AgreementPdfAnswer => {
  // Never what is on the paper: names and addresses.
  console.error("agreement pdf failed", step, code);
  return { kind: "failed" };
};

type Answer = { ok?: unknown; reason?: unknown; [more: string]: unknown };

/** The database's `ok` answer, or what to say instead. */
function read(
  data: unknown,
  error: { code?: string } | null,
): { ok: Answer } | { no: AgreementPdfAnswer } {
  if (error) return { no: failed("read", error.code ?? "") };
  const answer = data as Answer | null;
  if (answer?.ok === true) return { ok: answer };
  if (answer?.ok !== false) return { no: failed("read", "answer") };
  if (answer.reason === "not_found" || answer.reason === "not_allowed")
    return { no: { kind: "not_found" } };
  const reason = REFUSALS.find((r) => r === answer.reason);
  return {
    no: reason ? { kind: "refused", reason } : failed("read", "reason"),
  };
}

async function drawn(
  draw: () => Promise<Uint8Array>,
  name: () => string,
): Promise<AgreementPdfAnswer> {
  try {
    return { kind: "ready", pdf: await draw(), name: name() };
  } catch (error) {
    return failed(
      "draw",
      error instanceof PaperContentError
        ? "content"
        : error instanceof Error
          ? error.name
          : "",
    );
  }
}

export async function agreementPdf(
  db: Client,
  tenantId: string,
  orderId: string,
  id: string,
  { compress }: Options = {},
): Promise<AgreementPdfAnswer> {
  if (!UUID.test(orderId) || !UUID.test(id)) return { kind: "not_found" };
  const { data, error } = await db.rpc("agreement_view", {
    p_tenant_id: tenantId,
    p_agreement_id: id,
  });
  const answer = read(data, error);
  if ("no" in answer) return answer.no;
  const agreement = answer.ok.agreement as
    { order_id?: string; content: { order: { number: number } } } | undefined;
  if (!agreement) return failed("read", "answer");
  // An address names an order and its agreement, or nothing.
  if (agreement.order_id !== orderId.toLowerCase())
    return { kind: "not_found" };
  return drawn(
    () => drawAgreement(agreement, { test: !papersAreLive(), compress }),
    () => `agreement-${agreement.content.order.number}`,
  );
}

/**
 * The copy for the shop's own Drive, from what our server was handed
 * (next_agreement_copy()). The drawing of "Show PDF", but **never with a
 * passport number**: the database's list of fields has none, and there is no
 * line for it here. Whoever adds one to "Show PDF" leaves it out here.
 */
export async function agreementCopyPdf(
  handed: unknown,
  { compress }: Options = {},
): Promise<AgreementPdfAnswer> {
  return drawn(
    () => drawAgreement(handed, { test: !papersAreLive(), compress }),
    () =>
      `agreement-${(handed as { content: { order: { number: number } } }).content.order.number}`,
  );
}

export async function agreementToSignPdf(
  db: Client,
  tenantId: string,
  orderId: string,
  /** One the terms don't have, or none: the database chooses. */
  language: "en" | "th" | undefined,
  { compress, now = new Date() }: Options & { now?: Date } = {},
): Promise<AgreementPdfAnswer> {
  if (!UUID.test(orderId)) return { kind: "not_found" };
  const { data, error } = await db.rpc("agreement_offer", {
    p_tenant_id: tenantId,
    p_order_id: orderId,
    ...(language && { p_language: language }),
  });
  const answer = read(data, error);
  if ("no" in answer) return answer.no;
  const offer = answer.ok as { order: { number: number } } & Answer;
  return drawn(
    () =>
      drawAgreementToSign(offer, {
        test: !papersAreLive(),
        compress,
        printedAt: now.toISOString(),
      }),
    () => `agreement-${offer.order.number}-to-sign`,
  );
}
