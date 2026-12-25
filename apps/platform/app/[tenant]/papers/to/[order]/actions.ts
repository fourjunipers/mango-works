"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@mango/db/platform-server";
import type { FormState } from "@/components/action-form";
import { reissuePaper, saveOrderBuyer, type AgainAnswer, type Buyer } from "@/lib/papers-buyer";
import { isPaperId } from "@/lib/papers-kinds";
import { canPapers } from "@/lib/papers-permissions";
import { requireMembership } from "@/lib/session";

/** NOT YET TRIED ON THE DATABASE: see lib/papers-buyer.ts. */
export async function saveBuyerAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const get = (name: string) => String(formData.get(name) ?? "");
  const { membership } = await requireMembership(get("slug"));
  const order = get("order");
  if (!canPapers(membership.role, "read") || !isPaperId(order))
    return { errors: { form: "errors.notAllowed" } };
  const answer = await saveOrderBuyer(await createClient(), membership.tenant.id, order, get);
  if (!answer.ok) return { errors: answer.errors };
  revalidatePath(`/${membership.tenant.slug}/papers/to/${order}`);
  return { ok: true };
}

export async function makeAgainAction(
  slug: string,
  paperId: string,
  shown: Buyer,
  reason: string,
): Promise<AgainAnswer> {
  const { membership } = await requireMembership(slug);
  if (!canPapers(membership.role, "list")) return { ok: false, reason: "not_allowed" };
  if (!isPaperId(String(paperId))) return { ok: false, reason: "not_found" };
  const answer = await reissuePaper(
    await createClient(),
    membership.tenant.id,
    paperId,
    shown,
    String(reason ?? ""),
  );
  if (answer.ok) revalidatePath(`/${slug}/papers`, "layout");
  return answer;
}
