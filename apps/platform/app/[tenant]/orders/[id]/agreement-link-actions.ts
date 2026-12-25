"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { createClient } from "@mango/db/platform-server";
import { isLinkSecret, linkText } from "@/lib/agreement/link";
import { agreementLinkConfig } from "@/lib/agreement/link-data";
import { requireMembership } from "@/lib/session";
import { isOrderTryAgain } from "@/lib/try-again";

/**
 * Staff's side of the agreement by link (migration 20270101003840): make one,
 * withdraw one, and withdraw and erase what was signed with one. Who may is
 * the database's to say.
 */
const problems = ["pickup_passed", "too_many_links", "signed", "not_allowed", "try_again"] as const;
export type LinkProblem = (typeof problems)[number] | "other";
export type MadeAgreementLink = { id: string; link: string; until: string };
export type LinkDone = { ok: true } | { problem: LinkProblem };

const wanted = z.object({ slug: z.string().min(1), order: z.uuid(), link: z.uuid().optional(), agreement: z.uuid().optional() });

type Said = { ok?: unknown; reason?: unknown; id?: unknown; secret?: unknown; until?: unknown } | null;

async function ask(
  { slug, order }: { slug: string; order: string },
  fn: "make_agreement_link" | "withdraw_agreement_link" | "withdraw_agreement",
  about: Record<string, string>,
): Promise<{ said: NonNullable<Said> } | { problem: LinkProblem }> {
  const { membership } = await requireMembership(slug);
  const { data, error } = await (await createClient()).rpc(fn as never, { p_tenant_id: membership.tenant.id, ...about } as never);
  // After a refusal too: what is on the screen may be why.
  revalidatePath(`/${slug}/orders/${order}`);
  if (error) {
    console.error("agreement link", fn, (error as { code?: string }).code);
    return { problem: isOrderTryAgain(error) ? "try_again" : "other" };
  }
  const said = data as unknown as Said;
  if (said?.ok === true) return { said };
  return { problem: problems.find((one) => one === said?.reason) ?? "other" };
}

/**
 * A new link, in place of an open one. It is in this one answer and nowhere
 * else: call it with a FormData, never through useActionState, which would
 * send the last answer back with the next press.
 */
export async function makeAgreementLink(formData: FormData): Promise<{ made: MadeAgreementLink } | { problem: LinkProblem }> {
  const parsed = wanted.safeParse(Object.fromEntries(formData));
  // Before one is made: one that nobody can open would only replace a good one.
  const config = agreementLinkConfig();
  if (!parsed.success || !config) return { problem: "other" };
  const answer = await ask(parsed.data, "make_agreement_link", { p_order_id: parsed.data.order });
  if ("problem" in answer) return answer;
  const { id, secret, until } = answer.said;
  if (typeof id !== "string" || !isLinkSecret(secret) || typeof until !== "string") return { problem: "other" };
  return { made: { id, link: linkText(config.siteUrl, secret), until } };
}

export async function withdrawAgreementLink(formData: FormData): Promise<LinkDone> {
  const parsed = wanted.safeParse(Object.fromEntries(formData));
  if (!parsed.success || !parsed.data.link) return { problem: "other" };
  const answer = await ask(parsed.data, "withdraw_agreement_link", { p_link_id: parsed.data.link });
  return "problem" in answer ? answer : { ok: true };
}

/** "Withdraw and erase": owners and managers. It can't be undone. */
export async function eraseSigned(formData: FormData): Promise<LinkDone> {
  const parsed = wanted.safeParse(Object.fromEntries(formData));
  if (!parsed.success || !parsed.data.agreement) return { problem: "other" };
  const answer = await ask(parsed.data, "withdraw_agreement", { p_agreement_id: parsed.data.agreement });
  return "problem" in answer ? answer : { ok: true };
}
