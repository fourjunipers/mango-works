"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@mango/db/platform-server";
import type { FormState } from "@/components/action-form";
import { canPapers } from "@/lib/papers-permissions";
import { savePaperSettings, switchPapersOn, type SwitchAnswer } from "@/lib/papers-settings";
import { requireMembership } from "@/lib/session";

/**
 * Settings › Papers. The role check here only spares a round trip:
 * save_document_settings() refuses anyone but the shop's owner itself.
 */
export async function savePaperSettingsAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const slug = String(formData.get("slug") ?? "");
  const { membership } = await requireMembership(slug);
  if (!canPapers(membership.role, "settings")) return { errors: { form: "errors.ownerOnly" } };
  const answer = await savePaperSettings(await createClient(), membership.tenant.id, (name) =>
    String(formData.get(name) ?? ""),
  );
  if (!answer.ok) return { errors: answer.errors };
  revalidatePath(`/${slug}/settings/papers`);
  return { ok: true, values: { version: answer.version ?? "" } };
}

/** `version`: the saved details the owner saw on the sample. Nobody can undo it. */
export async function switchPapersOnAction(
  slug: string,
  version: string | null,
): Promise<SwitchAnswer> {
  const { membership } = await requireMembership(slug);
  if (!canPapers(membership.role, "settings")) return { ok: false, reason: "not_allowed" };
  const answer = await switchPapersOn(await createClient(), membership.tenant.id, version);
  if (answer.ok) revalidatePath(`/${slug}`, "layout");
  return answer;
}
