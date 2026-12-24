"use server";

import { revalidatePath } from "next/cache";
import { readDraft } from "@/lib/agreement/form";
import { saveAgreement, type AgreementDb, type SaveAnswer } from "@/lib/agreement/save";
import { canSeeArea } from "@/lib/roles";
import { requireMembership } from "@/lib/session";
import { createClient } from "@mango/db/platform-server";

/**
 * Settings › Agreement: Save makes a new version. The shop is the signed-in
 * member's own, never one the browser names; the role check here only spares
 * a round trip (save_agreement_terms() is the judge). What the browser sent
 * is read box by box and checked again here.
 */
export async function saveAgreementAction(
  slug: string,
  base: number,
  sent: unknown,
): Promise<SaveAnswer> {
  const { membership } = await requireMembership(String(slug));
  if (!canSeeArea(membership.role, "settings"))
    return { ok: false, reason: "not_allowed" };
  const draft = readDraft(sent);
  if (!draft || !Number.isInteger(base)) return { ok: false, reason: "failed" };
  const answer = await saveAgreement(
    (await createClient()) as unknown as AgreementDb,
    membership.tenant.id,
    base,
    draft,
  );
  if (answer.ok) revalidatePath(`/${membership.tenant.slug}/settings/agreement`);
  return answer;
}
