import "server-only";
import { createClient } from "@mango/db/platform-server";
import type { Texts } from "./form";

/**
 * The shop's newest agreement, or null before the first save. As the
 * signed-in person, under row-level security (owner, manager, staff).
 *
 * **For the parts that give the agreement to a customer and take the
 * signature**, decided and not built yet:
 * - The newest saved text counts from the first Give: every Save here is
 *   live from then on, with no draft in between, so Settings has to say so
 *   ("not used yet" goes).
 * - A shop has no way back to "no agreement": a version is never deleted and
 *   its terms can't be empty. It needs a switch of its own, not a version.
 * - Sign checks the letters itself (letters.ts).
 */
export async function getNewestAgreement(
  tenantId: string,
): Promise<{ version: number; texts: Texts } | null> {
  const { data, error } = await (await createClient())
    .from("agreement_versions")
    .select("version, texts")
    .eq("tenant_id", tenantId)
    .order("version", { ascending: false })
    .limit(1);
  if (error) throw error;
  const newest = data[0];
  // Only save_agreement_terms() writes the texts, and it checks their shape.
  return newest ? { version: newest.version, texts: newest.texts as Texts } : null;
}
