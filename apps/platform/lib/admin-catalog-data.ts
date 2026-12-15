import type { createClient } from "@mango/db/platform-server";

/** A signed-in user's client (the platform admin's). */
export type AdminDb = Awaited<ReturnType<typeof createClient>>;

/**
 * Catalog requests waiting for review, for Mango Works staff
 * (app/admin/catalog). The shop's note and name are private: only this
 * function returns them, and only to a platform admin.
 */
export async function getCatalogRequests(db: AdminDb) {
  const { data, error } = await db.rpc("catalog_requests");
  if (error) throw error;
  return data;
}
