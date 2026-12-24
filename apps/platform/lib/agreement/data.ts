import "server-only";
import { createClient } from "@mango/db/platform-server";
import type { Texts } from "./form";

/**
 * The shop's newest agreement, or null before the first save. As the
 * signed-in person, under row-level security (owner, manager, staff).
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
