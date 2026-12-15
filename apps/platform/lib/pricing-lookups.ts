import type { createClient } from "@mango/db/platform-server";
import type { ListKind } from "./pricing-form";

/** A signed-in member's client. */
export type LookupDb = Awaited<ReturnType<typeof createClient>>;

/**
 * The shop's active tax profiles that Settings › Pricing may save as the
 * default (lib/pricing-settings.ts settingsPayload()). Null when the read
 * failed.
 */
export async function activeTaxProfileIds(
  db: LookupDb,
  tenantId: string,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  chosen: string,
): Promise<string[] | null> {
  const { data, error } = await db
    .from("tax_profiles")
    .select("id")
    .eq("tenant_id", tenantId)
    .is("archived_at", null);
  if (error) return null;
  return data.map((p) => p.id);
}

/**
 * The shop's shared price lists a product's pricing may name, with their
 * kinds (lib/pricing-form.ts pricingPayload()). A failed read is no list.
 */
export async function sharedListKinds(
  db: LookupDb,
  tenantId: string,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  chosen: string,
): Promise<Map<string, ListKind>> {
  const { data } = await db
    .from("price_templates")
    .select("id, kind")
    .eq("tenant_id", tenantId)
    .is("product_id", null);
  return new Map((data ?? []).map((l) => [l.id, l.kind as ListKind]));
}
