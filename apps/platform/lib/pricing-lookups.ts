import type { createClient } from "@mango/db/platform-server";
import { atMostOne } from "@mango/db/rows";
import type { ListKind } from "./pricing-form";

/** A signed-in member's client. */
export type LookupDb = Awaited<ReturnType<typeof createClient>>;

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether the tax profile Settings › Pricing would save as the default is
 * one of the shop's active profiles (lib/pricing-settings.ts
 * settingsPayload()): that one id, looked up by itself (issue 229: a shop's
 * profiles read whole stop at the API's 1,000 rows). `[chosen]` when it is,
 * `[]` when it isn't (or nothing was chosen), null when the read failed.
 */
export async function activeTaxProfileIds(
  db: LookupDb,
  tenantId: string,
  chosen: string,
): Promise<string[] | null> {
  if (!uuid.test(chosen)) return [];
  const { data, error } = await atMostOne(
    db
      .from("tax_profiles")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("id", chosen)
      .is("archived_at", null),
  );
  if (error) return null;
  return data ? [data.id] : [];
}

/**
 * The shared price list a product's pricing names, with its kind
 * (lib/pricing-form.ts pricingPayload()): that one list, looked up by its id
 * (issue 229). A failed read, or no such shared list of the shop, is no
 * list.
 */
export async function sharedListKinds(
  db: LookupDb,
  tenantId: string,
  chosen: string,
): Promise<Map<string, ListKind>> {
  if (!uuid.test(chosen)) return new Map();
  const { data } = await atMostOne(
    db
      .from("price_templates")
      .select("id, kind")
      .eq("tenant_id", tenantId)
      .eq("id", chosen)
      .is("product_id", null),
  );
  return new Map(data ? [[data.id, data.kind as ListKind]] : []);
}
