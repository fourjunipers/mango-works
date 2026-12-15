import { keysetPages } from "@mango/db/paged";
import type { createClient } from "@mango/db/platform-server";

/** A signed-in user's client (the platform admin's). */
export type AdminDb = Awaited<ReturnType<typeof createClient>>;

/**
 * Catalog requests waiting for review, for Mango Works staff
 * (app/admin/catalog), oldest first and then by id. The shop's note and name
 * are private: only this function returns them, and only to a platform
 * admin.
 *
 * Platform-wide, so read page by page by id (issue 229, keyset paging: a
 * request reviewed or added while the queue is read can neither skip nor
 * repeat another), then put in the queue's order here.
 */
export async function getCatalogRequests(db: AdminDb) {
  const rows = await keysetPages((after, size) => {
    const page = db
      .rpc("catalog_requests", undefined, { count: "exact" })
      .order("id")
      .limit(size);
    return after === null ? page : page.gt("id", after);
  });
  // created_at as the API writes it (one offset, microseconds with their
  // trailing zeros left off) sorts as text in time order.
  return rows.sort((a, b) =>
    a.created_at < b.created_at
      ? -1
      : a.created_at > b.created_at
        ? 1
        : a.id < b.id
          ? -1
          : a.id > b.id
            ? 1
            : 0,
  );
}
