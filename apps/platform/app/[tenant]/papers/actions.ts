"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@mango/db/platform-server";
import { makeInvoice, type InvoiceAnswer } from "@/lib/invoices-data";
import { makePaper, type MakeAnswer } from "@/lib/papers-data";
import { isPaperId } from "@/lib/papers-kinds";
import { canPapers } from "@/lib/papers-permissions";
import { requireMembership } from "@/lib/session";

/**
 * "Make paper", from the Papers page and from the order. The shop is the
 * signed-in member's own; the database checks the role and the payment again.
 */
export async function makePaperAction(slug: string, paymentId: string): Promise<MakeAnswer> {
  const { membership } = await requireMembership(slug);
  if (!canPapers(membership.role, "read")) return { ok: false, reason: "not_allowed" };
  if (!/^[0-9a-f-]{36}$/i.test(String(paymentId))) return { ok: false, reason: "not_found" };
  const answer = await makePaper(await createClient(), membership.tenant.id, paymentId);
  if (answer.ok) revalidatePath(`/${slug}/papers`);
  return answer;
}

/** "Make an invoice", from the order (part 2.4): a bill for what is open on it now. */
export async function makeInvoiceAction(slug: string, orderId: string): Promise<InvoiceAnswer> {
  const { membership } = await requireMembership(slug);
  if (!canPapers(membership.role, "read")) return { ok: false, reason: "not_allowed" };
  if (!isPaperId(String(orderId))) return { ok: false, reason: "not_found" };
  const answer = await makeInvoice(await createClient(), membership.tenant.id, orderId);
  if (answer.ok) revalidatePath(`/${slug}/papers`);
  return answer;
}
