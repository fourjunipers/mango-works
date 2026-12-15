import { keysetPages } from "@mango/db/paged";
import type { Db } from "@mango/db/types";
import { everyRow } from "./admin-lists";

/**
 * Catalog requests waiting for the marketplace admin, oldest first and then
 * by id: the ones a marketplace shop made. A request from a shop on the
 * platform has no marketplace shop (requested_by_shop_id is null) and is
 * reviewed in the platform's own admin, which also unlinks or relinks that
 * shop's models; deciding it here would skip that.
 *
 * Every request, read page by page by id (issue 229, keyset paging: a
 * request decided or added while the queue is read can neither skip nor
 * repeat another), then put in the queue's order here. Answers
 * `{ data, error }` as a read does.
 */
export function catalogRequestQueue(db: Db) {
  return everyRow(async () => {
    const rows = await keysetPages((after, size) => {
      const page = db
        .from("bike_catalog")
        .select(
          "id, make, model, year_from, year_to, cc, created_at, shop:shops (name)",
          { count: "exact" },
        )
        .eq("status", "requested")
        .not("requested_by_shop_id", "is", null)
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
  });
}
