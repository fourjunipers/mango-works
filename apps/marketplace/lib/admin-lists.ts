import { allPages } from "@mango/db/paged";
import type { Db } from "@mango/db/types";

/**
 * The marketplace admin's lists, and the hidden vendor screen's catalog
 * picker. Each reads every row, page by page (issue 229: the API answers at
 * most 1,000 rows and says nothing about the rest), in its order with the id
 * last so the pages never overlap, and answers `{ data, error }` as a read
 * does.
 */

type Rows<T> = { data: T[] | null; error: { message: string } | null };

/** Every page of a read, or its error, as `{ data, error }`. */
export async function everyRow<T>(read: () => Promise<T[]>): Promise<Rows<T>> {
  try {
    return { data: await read(), error: null };
  } catch (e) {
    return {
      data: null,
      error: { message: e instanceof Error ? e.message : String(e) },
    };
  }
}

const byId = { key: (row: { id: string }) => row.id };

/**
 * The ids of models, grouped by the column given: every model, page by page,
 * read on its own (issue 251). Not embedded in the entries' or the shops'
 * read: `max_rows` cuts an embedded list at 1,000 rows too (PR 250).
 */
function modelsBy<K extends "catalog_id" | "shop_id">(
  rows: ({ id: string } & Record<K, string>)[],
  column: K,
) {
  const by = new Map<string, { id: string }[]>();
  for (const row of rows) {
    const list = by.get(row[column]);
    if (list) list.push({ id: row.id });
    else by.set(row[column], [{ id: row.id }]);
  }
  return by;
}

/** Catalog entries with one status, by make, model and year (/admin/catalog). */
export function catalogEntries(
  db: Db,
  status: "approved" | "requested" | "rejected",
) {
  return everyRow(async () => {
    const [entries, models] = await Promise.all([
      allPages(
        (from, to) =>
          db
            .from("bike_catalog")
            .select(
              "id, make, model, year_from, year_to, cc, type, stock_photo, abs, key_type",
              { count: "exact" },
            )
            .eq("status", status)
            .order("make")
            .order("model")
            .order("year_from")
            .order("id")
            .range(from, to),
        byId,
      ),
      // The models of this status's entries only, by id.
      allPages(
        (from, to) =>
          db
            .from("bike_models")
            .select("id, catalog_id, catalog:bike_catalog!inner (status)", {
              count: "exact",
            })
            .eq("catalog.status", status)
            .order("id")
            .range(from, to),
        byId,
      ),
    ]);
    const byEntry = modelsBy(models, "catalog_id");
    return entries.map((entry) => ({
      ...entry,
      bike_models: byEntry.get(entry.id) ?? [],
    }));
  });
}

/** Every shop with its models, by name (/admin/shops). */
export function adminShops(db: Db) {
  return everyRow(async () => {
    const [shops, models] = await Promise.all([
      allPages(
        (from, to) =>
          db
            .from("shops")
            .select(
              "id, name, status, boost_level, flagged_for_review, created_at, approved_at",
              { count: "exact" },
            )
            .order("name")
            .order("id")
            .range(from, to),
        byId,
      ),
      allPages(
        (from, to) =>
          db
            .from("bike_models")
            .select("id, shop_id", { count: "exact" })
            .order("id")
            .range(from, to),
        byId,
      ),
    ]);
    const byShop = modelsBy(models, "shop_id");
    return shops.map((shop) => ({
      ...shop,
      bike_models: byShop.get(shop.id) ?? [],
    }));
  });
}

/** Shops waiting for approval, oldest first (/admin). */
export function pendingShops(db: Db) {
  return everyRow(() =>
    allPages(
      (from, to) =>
        db
          .from("shops")
          .select("id, name, submitted_at", { count: "exact" })
          .eq("status", "pending")
          .order("submitted_at")
          .order("id")
          .range(from, to),
      byId,
    ),
  );
}

/** Live shops with flagged edits (/admin). */
export function flaggedShops(db: Db) {
  return everyRow(() =>
    allPages(
      (from, to) =>
        db
          .from("shops")
          .select("id, name", { count: "exact" })
          .eq("status", "live")
          .eq("flagged_for_review", true)
          .order("id")
          .range(from, to),
      byId,
    ),
  );
}

/** Flagged models of live shops (/admin). */
export function flaggedModels(db: Db) {
  return everyRow(() =>
    allPages(
      (from, to) =>
        db
          .from("bike_models")
          .select(
            "id, shop:shops!inner (id, name, status), catalog:bike_catalog (make, model, year_from, year_to)",
            { count: "exact" },
          )
          .eq("flagged_for_review", true)
          .eq("shop.status", "live")
          .order("id")
          .range(from, to),
      byId,
    ),
  );
}

/**
 * The vendor's "add a bike" picker (/vendor/fleet/new): RLS returns approved
 * entries plus the shop's own requests.
 */
export function catalogChoices(db: Db) {
  return everyRow(() =>
    allPages(
      (from, to) =>
        db
          .from("bike_catalog")
          .select(
            "id, make, model, year_from, year_to, cc, type, transmission, status",
            { count: "exact" },
          )
          .neq("status", "rejected")
          .order("make")
          .order("model")
          .order("id")
          .range(from, to),
      byId,
    ),
  );
}
