import type { createClient } from "@mango/db/platform-server";

/**
 * A signed-in member's client on the platform schema, from @mango/db (apps
 * never import @supabase/* themselves: root CLAUDE.md, the Neon rules).
 */
export type NamesDb = Awaited<ReturnType<typeof createClient>>;

export type ProductNames = Map<string, { name: string; deleted: boolean }>;

/** Ids per read: rows and the address stay small (issue 229). */
const SLICE = 200;

/**
 * Names for extras History lines: each product's name as it is now, and for
 * a product that has since been deleted, the name its own delete event
 * kept. An extras_change event holds ids only, and a product deleted with
 * links leaves no extras event of its own (PROGRESS, stage 5, item 8).
 *
 * Runs as the member whose client it is given, so row-level security
 * decides (the audit log is owners' and managers'). lib/extras-data.ts
 * calls it for the screens; tests/db/extras-screens.test.ts calls it as
 * the owner.
 */
export async function productNames(
  supabase: NamesDb,
  tenantId: string,
  ids: readonly string[],
): Promise<ProductNames> {
  const names: ProductNames = new Map();
  const wanted = [...new Set(ids)];
  if (wanted.length === 0) return names;
  // In slices of 200 ids (issue 229): each read then has at most 200 rows,
  // under the API's 1,000, and an address that is never too long.
  for (let i = 0; i < wanted.length; i += SLICE) {
    const { data, error } = await supabase
      .from("products")
      .select("id, name")
      .eq("tenant_id", tenantId)
      .in("id", wanted.slice(i, i + SLICE));
    if (error) throw error;
    for (const row of data)
      names.set(row.id, { name: row.name, deleted: false });
  }
  const gone = wanted.filter((id) => !names.has(id));
  for (let i = 0; i < gone.length; i += SLICE) {
    // A product is deleted once: one delete event per id.
    const deleted = await supabase
      .from("audit_events")
      .select("entity_id, before->>name")
      .eq("tenant_id", tenantId)
      .eq("entity", "products")
      .eq("action", "delete")
      .in("entity_id", gone.slice(i, i + SLICE));
    if (deleted.error) throw deleted.error;
    for (const row of deleted.data as {
      entity_id: string;
      name: string | null;
    }[])
      if (row.name) names.set(row.entity_id, { name: row.name, deleted: true });
  }
  return names;
}
