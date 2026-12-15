import type { Db } from "@mango/db/types";

/**
 * The marketplace admin's lists, and the hidden vendor screen's catalog
 * picker (issue 229: moved here so tests/db can read them past 1,000 rows).
 * Each answers `{ data, error }` as a read does.
 */

/** Catalog entries with one status, by make, model and year (/admin/catalog). */
export function catalogEntries(
  db: Db,
  status: "approved" | "requested" | "rejected",
) {
  return db
    .from("bike_catalog")
    .select(
      "id, make, model, year_from, year_to, cc, type, stock_photo, abs, key_type, bike_models (id)",
    )
    .eq("status", status)
    .order("make")
    .order("model")
    .order("year_from");
}

/** Every shop with its models, by name (/admin/shops). */
export function adminShops(db: Db) {
  return db
    .from("shops")
    .select(
      "id, name, status, boost_level, flagged_for_review, created_at, approved_at, bike_models (id)",
    )
    .order("name");
}

/** Shops waiting for approval, oldest first (/admin). */
export function pendingShops(db: Db) {
  return db
    .from("shops")
    .select("id, name, submitted_at")
    .eq("status", "pending")
    .order("submitted_at");
}

/** Live shops with flagged edits (/admin). */
export function flaggedShops(db: Db) {
  return db
    .from("shops")
    .select("id, name")
    .eq("status", "live")
    .eq("flagged_for_review", true);
}

/** Flagged models of live shops (/admin). */
export function flaggedModels(db: Db) {
  return db
    .from("bike_models")
    .select(
      "id, shop:shops!inner (id, name, status), catalog:bike_catalog (make, model, year_from, year_to)",
    )
    .eq("flagged_for_review", true)
    .eq("shop.status", "live");
}

/**
 * The vendor's "add a bike" picker (/vendor/fleet/new): RLS returns approved
 * entries plus the shop's own requests.
 */
export function catalogChoices(db: Db) {
  return db
    .from("bike_catalog")
    .select(
      "id, make, model, year_from, year_to, cc, type, transmission, status",
    )
    .neq("status", "rejected")
    .order("make")
    .order("model");
}
