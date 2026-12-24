import "server-only";
import { cache } from "react";
import { getTranslations } from "next-intl/server";
import { createClient } from "@mango/db/platform-server";
import type { RenewalKind } from "./fleet";
import { catalogName } from "./fleet-import";
import { exactAuditRows, type AuditRow } from "./history";
import { atMostOne, exactlyOne } from "@mango/db/rows";
import { allPages, keysetPages } from "@mango/db/paged";
import { memberName } from "./member-name";
import { byNameThenId } from "./row-order";

export { catalogName };

/**
 * Reads for the fleet and location screens. Everything runs as the signed-in
 * user, so RLS decides what comes back: another shop's rows simply aren't
 * there. The shared catalog lives in `public`, which PostgREST can't join to
 * from `platform`, so catalog entries are fetched beside the models.
 */

export type CatalogEntry = {
  id: string;
  slug: string;
  make: string;
  model: string;
  year_from: number | null;
  year_to: number | null;
  cc: number;
  type: string;
  transmission: "automatic" | "semi_auto" | "manual";
  status: string;
};

const catalogColumns =
  "id, slug, make, model, year_from, year_to, cc, type, transmission, status";

/**
 * The presets: approved catalog entries, the same list Moto Mangos uses.
 * Approving an entry makes it a preset for every shop at once.
 */
export const getCatalog = cache(async (): Promise<CatalogEntry[]> => {
  const supabase = await createClient();
  // Platform-wide, so page by page (issue 229).
  return allPages(
    (from, to) =>
      supabase
        .schema("public")
        .from("bike_catalog")
        .select(catalogColumns, { count: "exact" })
        .eq("status", "approved")
        .order("make")
        .order("model")
        .order("year_from")
        .order("id")
        .range(from, to),
    { key: (entry) => entry.id },
  );
});

export const getLocations = cache(async (tenantId: string) => {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("locations")
    .select(
      "id, name, is_default, timezone, address, maps_url, phone, whatsapp, line_id, email",
    )
    .eq("tenant_id", tenantId)
    .order("is_default", { ascending: false })
    .order("name");
  if (error) throw error;
  return data;
});

/**
 * One location's closures, by first day (its page's Closures panel), page by
 * page: a place can have more than the API's 1,000 (issue 229).
 */
export async function getLocationClosures(tenantId: string, locationId: string) {
  const supabase = await createClient();
  return allPages(
    (from, to) =>
      supabase
        .from("location_closures")
        .select("id, start_date, end_date, note, repeats_yearly", { count: "exact" })
        .eq("tenant_id", tenantId)
        .eq("location_id", locationId)
        .order("start_date")
        .order("id")
        .range(from, to),
    { key: (c) => c.id },
  );
}

const unitColumns =
  "id, product_id, location_id, plate, plate_pending, frame_number, engine_number, colour, model_year, current_odometer_km, status, qr_token, notes, created_at, updated_at";

/**
 * Every model with its catalog entry and its units, by model name then plate.
 *
 * The models are read by key (issue 229): the new-unit form's model choices
 * and a unit's move form, whose choice is sent to move_unit(), are drawn
 * from this list, so a read that stopped early throws rather than offering
 * part of the fleet. Sorted by name then id afterwards, as the database did.
 */
export const getFleet = cache(async (tenantId: string) => {
  const supabase = await createClient();
  const [models, units, catalog] = await Promise.all([
    keysetPages((after, size) => {
      const page = supabase
        .from("products")
        .select(
          "id, name, type, catalog_id, make, model, vehicle_type, categories, cc, transmission, bookable_online, catalog_rejected_at, catalog_approved_at, photos, retired_at, sort_position, product_listings(enabled)",
          { count: "exact" },
        )
        .eq("tenant_id", tenantId)
        // Vehicles: general products are read by getGeneralProducts.
        .eq("type", "vehicle")
        .order("id")
        .limit(size);
      return after === null ? page : page.gt("id", after);
    }).then((rows) => rows.sort(byNameThenId)),
    // Page by page: a shop can have more than the API's 1,000 rows of
    // units, and they would be cut without an error (issue 221).
    allPages(
      (from, to) =>
        supabase
          .from("units")
          .select(unitColumns, { count: "exact" })
          .eq("tenant_id", tenantId)
          // Gear units are counted in the database (getProductStock), not listed.
          .eq("product_type", "vehicle")
          .order("plate", { nullsFirst: false })
          .order("id")
          .range(from, to),
      { key: (u) => u.id },
    ),
    getCatalog(),
  ]);
  const vehicles = models.map(
    ({ product_listings: listing, ...model }) => ({
      ...asVehicle(model),
      marketplace_listed: listingOf(listing).enabled,
    }),
  );
  // Where each linked entry stands: the list holds the approved ones; the
  // rest (a shop's own request, waiting or turned down) are looked up.
  const status = new Map<string, string>(
    catalog.map((entry) => [entry.id, "approved"]),
  );
  const others = [
    ...new Set(
      vehicles
        .map((model) => model.catalog_id)
        .filter((id): id is string => id !== null && !status.has(id)),
    ),
  ];
  // In slices of 200 ids, so a long list never makes an address too long
  // (1,000 of them did: issue 229). One row per id, so never past 1,000.
  for (let i = 0; i < others.length; i += 200) {
    const entries = await supabase
      .schema("public")
      .from("bike_catalog")
      .select("id, status")
      .in("id", others.slice(i, i + 200));
    if (entries.error) throw entries.error;
    for (const entry of entries.data) status.set(entry.id, entry.status);
  }
  return vehicles.map((model) => ({
    ...model,
    entry_status: model.catalog_id
      ? (status.get(model.catalog_id) ?? null)
      : null,
    // What the model is, whether it came from a preset or is the shop's own.
    catalog: {
      id: model.catalog_id,
      make: model.make,
      model: model.model,
      cc: model.cc,
      transmission: model.transmission,
    },
    units: units.filter((u) => u.product_id === model.id),
  }));
});

/**
 * A vehicle product always has a make, a model and a kind (the database
 * checks it: products_vehicle_fields_check); the columns are only nullable
 * because other types of product leave them empty.
 */
function asVehicle<
  T extends {
    make: string | null;
    model: string | null;
    vehicle_type: string | null;
  },
>(row: T) {
  return {
    ...row,
    make: row.make ?? "",
    model: row.model ?? "",
    vehicle_type: row.vehicle_type ?? "other",
  };
}

/**
 * A product's Moto Mangos listing (platform.product_listings), under the
 * names the screens use. A product that was never listed has no row: that
 * reads as off, with every count at zero. The API answers with a list for
 * this relation, of one row at most.
 */
function listingOf<
  T extends {
    enabled: boolean;
    instant_units?: number;
    request_units?: number;
    ready_now?: number;
    lead_time_hours?: number | null;
  },
>(listing: T | T[] | null) {
  const row = Array.isArray(listing) ? listing[0] : listing;
  return {
    enabled: row?.enabled ?? false,
    instant_units: row?.instant_units ?? 0,
    request_units: row?.request_units ?? 0,
    ready_now: row?.ready_now ?? 0,
    lead_time_hours: row?.lead_time_hours ?? null,
  };
}

export type FleetModel = Awaited<ReturnType<typeof getFleet>>[number];
export type FleetUnit = FleetModel["units"][number];

/** The shop's model-year bands, for every model. */
export const getYearBands = cache(async (tenantId: string) => {
  const supabase = await createClient();
  // Bands grow with products: page by page (issue 229).
  return allPages(
    (from, to) =>
      supabase
        .from("product_year_bands")
        .select("id, product_id, year_from, year_to", { count: "exact" })
        .eq("tenant_id", tenantId)
        .order("year_from", { ascending: false })
        .order("id")
        .range(from, to),
    { key: (band) => band.id },
  );
});

/**
 * The vehicles held by a block (downtime, a booking, a hold) at this moment:
 * "available" on the Fleet list is an active vehicle that isn't one of these.
 * Vehicles only, filtered on the server (gear has its own count), and page
 * by page: a unit has one block at a time, so a shop with more than 1,000
 * busy at once would be cut at the API's 1,000 rows (issue 221).
 */
export async function getBlockedUnitIds(tenantId: string, now: Date) {
  const supabase = await createClient();
  const at = now.toISOString();
  const blocks = await allPages((from, to) =>
    supabase
      .from("unit_blocks")
      .select("unit_id, unit:units!inner(product_type)", { count: "exact" })
      .eq("tenant_id", tenantId)
      .eq("unit.product_type", "vehicle")
      .overlaps("period", `[${at},${at}]`)
      .order("id")
      .range(from, to),
  );
  return new Set(blocks.map((block) => block.unit_id));
}

export async function getModel(tenantId: string, id: string) {
  const supabase = await createClient();
  const { data, error } = await atMostOne(
    supabase
      .from("products")
      .select(
        "id, name, type, catalog_id, make, model, vehicle_type, cc, transmission, description, bookable_online, buffer_before_minutes, buffer_after_minutes, min_age, licence_class, categories, catalog_rejected_at, catalog_reject_reason, catalog_approved_at, retired_at, product_listings(enabled, instant_units, request_units, ready_now, lead_time_hours)",
      )
      .eq("tenant_id", tenantId)
      .eq("id", id)
      .eq("type", "vehicle"),
  );
  if (error) throw error;
  if (!data) return null;
  const { product_listings: listing, ...model } = data;
  const { enabled, ...counts } = listingOf(listing);
  return {
    ...asVehicle(model),
    marketplace_listed: enabled,
    ...counts,
  };
}

export async function getUnit(tenantId: string, id: string) {
  const supabase = await createClient();
  const { data, error } = await atMostOne(
    supabase
      .from("units")
      .select(unitColumns)
      .eq("tenant_id", tenantId)
      .eq("id", id),
  );
  if (error) throw error;
  return data;
}

/**
 * A unit's own blocks (downtime and transfers; its bookings and holds have
 * a panel of their own), newest first. `period` is "[from,to)" with an empty
 * `to` when open-ended. Every one, by key to the end (issue 251): the page
 * sends a block's id back to end or remove it, and the 50 newest blocks of
 * any kind could leave a busy bike's downtime out.
 */
export async function getUnitBlocks(tenantId: string, unitId: string) {
  const supabase = await createClient();
  const blocks = await keysetPages((after, size) => {
    const page = supabase
      .from("unit_blocks")
      .select("id, kind, period, note, created_at", { count: "exact" })
      .eq("tenant_id", tenantId)
      .eq("unit_id", unitId)
      .in("kind", ["downtime", "transfer"])
      .order("id")
      .limit(size);
    return after === null ? page : page.gt("id", after);
  });
  return blocks
    .sort(
      (a, b) =>
        b.created_at.localeCompare(a.created_at) ||
        (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
    )
    .map((block) => ({ ...block, ...parsePeriod(block.period) }));
}

/** Postgres writes a time range as ["2026-11-10 02:30:00+00","2026-11-11 02:30:00+00"). */
export function parsePeriod(period: unknown): { from: Date; to: Date | null } {
  const [from, to] = String(period)
    .replace(/^[[(]|[\])]$/g, "")
    .split(",")
    .map((part) => part.replace(/^"|"$/g, "").trim());
  return { from: new Date(from), to: to ? new Date(to) : null };
}

/** Purchase and sale details. Null for roles that may not see them (RLS). */
export async function getUnitFinancials(tenantId: string, unitId: string) {
  const supabase = await createClient();
  const { data, error } = await atMostOne(
    supabase
      .from("unit_financials")
      .select(
        "currency, purchase_date, purchase_price, purchased_from, sold_at, sale_price, sold_to",
      )
      .eq("tenant_id", tenantId)
      .eq("unit_id", unitId),
  );
  if (error) throw error;
  return data;
}

const renewalColumns =
  "id, unit_id, kind, provider, reference_no, starts_at, expires_at";

export type RenewalRow = {
  id: string;
  unit_id: string;
  kind: RenewalKind;
  provider: string | null;
  reference_no: string | null;
  starts_at: string | null;
  expires_at: string;
};

/** One bike's tax and insurance records, latest expiry first. */
export async function getUnitRenewals(tenantId: string, unitId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("unit_renewals")
    .select(renewalColumns)
    .eq("tenant_id", tenantId)
    .eq("unit_id", unitId)
    .order("expires_at", { ascending: false });
  if (error) throw error;
  return data as RenewalRow[];
}

/** What each renewal cost, by renewal id. Empty for roles that may not see money (RLS). */
export async function getRenewalCosts(tenantId: string, renewalIds: string[]) {
  if (renewalIds.length === 0) return new Map<string, number>();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("unit_renewal_costs")
    .select("renewal_id, cost")
    .eq("tenant_id", tenantId)
    .in("renewal_id", renewalIds);
  if (error) throw error;
  return new Map(data.map((row) => [row.renewal_id, row.cost]));
}

/**
 * Every renewal in the shop. The caller keeps the current one per bike and
 * kind and applies the shop's reminder days (lib/renewals).
 */
export async function getFleetRenewals(tenantId: string) {
  const supabase = await createClient();
  // Page by page: the records are kept, so a shop of a few hundred bikes
  // passes the API's 1,000 rows in a few years; the oldest, a lapsed one
  // among them, came last and was cut (issue 221).
  const rows = await allPages(
    (from, to) =>
      supabase
        .from("unit_renewals")
        .select(renewalColumns, { count: "exact" })
        .eq("tenant_id", tenantId)
        .order("expires_at", { ascending: false })
        .order("id")
        .range(from, to),
    { key: (r) => r.id },
  );
  return rows as RenewalRow[];
}

/** The shop's reminder setting. */
export async function getReminderSettings(tenantId: string) {
  const supabase = await createClient();
  const { data, error } = await exactlyOne(
    supabase
      .from("tenants")
      .select("renewal_reminder_days, renewal_digest_day")
      .eq("id", tenantId),
  );
  if (error) throw error;
  return data;
}

/** One catalog entry by id: an approved preset, or the shop's own submission (RLS). */
export async function getCatalogEntry(id: string) {
  const supabase = await createClient();
  const { data, error } = await atMostOne(
    supabase
      .schema("public")
      .from("bike_catalog")
      .select(catalogColumns)
      .eq("id", id),
  );
  if (error) throw error;
  return data;
}

/**
 * The audit trail for one product and its vehicles, newest
 * first. Empty for roles that may not read the audit log (RLS: owners and
 * managers only).
 */
export async function getProductHistory(
  tenantId: string,
  productId: string,
  unitIds: string[],
  limit: number,
): Promise<AuditRow[]> {
  const supabase = await createClient();
  // before and after as text, parsed exactly: a price of any size reaches
  // the History as its digits (lib/history.ts parseExactJson).
  const columns =
    "id, entity, entity_id, action, actor, before::text, after::text, at";
  // The vehicles' rows 100 ids at a time (the audit log has no link to
  // `units` to join on): every id in one address fails past about 200
  // (issue 134). Each part keeps its newest `limit`; together, the newest.
  const parts: string[][] = [];
  for (let i = 0; i < unitIds.length; i += 100)
    parts.push(unitIds.slice(i, i + 100));
  const [product, ...units] = await Promise.all([
    supabase
      .from("audit_events")
      .select(columns)
      .eq("tenant_id", tenantId)
      // Its Moto Mangos listing's rows, its pricing's and its extras'
      // (extras_change, on the vehicle's id) are part of the product's story.
      .in("entity", [
        "products",
        "product_listings",
        "product_pricing",
        "product_extras",
      ])
      .eq("entity_id", productId)
      .order("at", { ascending: false })
      .limit(limit),
    ...parts.map((ids) =>
      supabase
        .from("audit_events")
        .select(columns)
        .eq("tenant_id", tenantId)
        .eq("entity", "units")
        .in("entity_id", ids)
        .order("at", { ascending: false })
        .limit(limit),
    ),
  ]);
  if (product.error) throw product.error;
  for (const part of units) if (part.error) throw part.error;
  return exactAuditRows([
    ...product.data,
    ...units.flatMap((part) => part.data ?? []),
  ])
    .sort((a, b) => b.at.localeCompare(a.at) || b.id - a.id)
    .slice(0, limit);
}

/** The shop's team, read once per request. Don't sort or change the rows in place. */
export const getTeam = cache(async (tenantId: string) => {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("tenant_members", {
    p_tenant_id: tenantId,
  });
  if (error) throw error;
  return data ?? [];
});

/**
 * What each team member is called, by user id, for "who did it" (the rule of
 * lib/member-name.ts). A user with no entry is no longer in the team.
 */
export async function getMemberNames(tenantId: string) {
  const team = await getTeam(tenantId);
  const t = await getTranslations("Team");
  return new Map(
    team.map((member) => [member.user_id, memberName(member) ?? t("noName")]),
  );
}

// General products (stage B) -----------------------------------------------------------

/**
 * Every product's name and place, for the one order Fleet and Products share
 * (and the list "Move up" and "Move down" send with a shop's first move).
 * Every product, in id order (issue 229), by key (issue 251): the list is
 * sent to move_product() as the order on screen, and by offset a product
 * deleted between two pages would make the read skip another.
 */
export const getProductOrder = cache(async (tenantId: string) => {
  const supabase = await createClient();
  return keysetPages((after, size) => {
    const page = supabase
      .from("products")
      .select("id, name, sort_position", { count: "exact" })
      .eq("tenant_id", tenantId)
      .order("id")
      .limit(size);
    return after === null ? page : page.gt("id", after);
  });
});

/** Rental gear, items for sale and services. */
export const getGeneralProducts = cache(async (tenantId: string) => {
  const supabase = await createClient();
  // Page by page (issue 229).
  return allPages(
    (from, to) =>
      supabase
        .from("products")
        .select(
          "id, name, type, tracking, description, photos, retired_at, sort_position",
          { count: "exact" },
        )
        .eq("tenant_id", tenantId)
        .neq("type", "vehicle")
        .order("name")
        .order("id")
        .range(from, to),
    { key: (product) => product.id },
  );
});

/** One product of any type, with what every type has. */
export async function getProduct(tenantId: string, id: string) {
  const supabase = await createClient();
  const { data, error } = await atMostOne(
    supabase
      .from("products")
      .select("id, name, type, tracking, description, retired_at, damage_cover")
      .eq("tenant_id", tenantId)
      .eq("id", id),
  );
  if (error) throw error;
  return data;
}

/**
 * Stock by product and location, counted in the database: units in stock,
 * in repair, lost and available for gear; what is on hand for an item for sale.
 */
export const getProductStock = cache(async (tenantId: string) => {
  const supabase = await createClient();
  // Page by page (issue 229): one row per product and place, and a shop can
  // have more than the API's 1,000. A product and place is one row (gear
  // from its units, an item for sale from its movements), so it is the key.
  return allPages(
    (from, to) =>
      supabase
        .rpc("product_stock", { p_tenant_id: tenantId }, { count: "exact" })
        .order("product_id")
        .order("location_id")
        .range(from, to),
    { key: (line) => `${line.product_id}:${line.location_id}` },
  );
});

const runningNow = () => {
  const at = new Date().toISOString();
  return `[${at},${at}]`;
};

/**
 * The units of one gear product, labelled ones first, by label; each with
 * whether downtime is running on it (in repair) and its record while it is
 * out of service.
 */
export async function getGearUnits(tenantId: string, productId: string) {
  const supabase = await createClient();
  // Both page by page: one product can have more than the API's 1,000 units
  // or running blocks (issue 221).
  const [units, blocks] = await Promise.all([
    allPages(
      (from, to) =>
        supabase
          .from("units")
          .select(
            "id, label, status, location_id, created_at, problem_on, expected_back, problem_notes",
            { count: "exact" },
          )
          .eq("tenant_id", tenantId)
          .eq("product_id", productId)
          .in("status", ["active", "maintenance", "lost"])
          .order("label", { nullsFirst: false })
          .order("created_at")
          .order("id")
          .range(from, to),
      { key: (u) => u.id },
    ),
    allPages((from, to) =>
      supabase
        .from("unit_blocks")
        .select("unit_id, kind, unit:units!inner(product_id)", { count: "exact" })
        .eq("tenant_id", tenantId)
        .eq("unit.product_id", productId)
        .overlaps("period", runningNow())
        .order("id")
        .range(from, to),
    ),
  ]);
  const inRepair = new Set(
    blocks.filter((b) => b.kind === "downtime").map((b) => b.unit_id),
  );
  const held = new Set(blocks.map((b) => b.unit_id));
  return units.map((unit) => ({
    ...unit,
    inRepair: inRepair.has(unit.id),
    /** A block of any kind is running on it now: a booking, or a repair. */
    held: held.has(unit.id),
  }));
}

/** An item for sale's ledger, newest first. */
export async function getStockMovements(
  tenantId: string,
  productId: string,
  limit: number,
) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("stock_movements")
    .select("id, location_id, kind, quantity, created_by, created_at")
    .eq("tenant_id", tenantId)
    .eq("product_id", productId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw error;
  return data;
}

/**
 * How many bookings hold this unit from now on: reservations that are held,
 * reserved or out, with a block on it that has not ended. Moving the unit to
 * another product or place moves them with it (platform.move_unit counts
 * the same way), and the form says how many before saving.
 */
export async function countUnitUpcomingBookings(
  tenantId: string,
  unitId: string,
) {
  const supabase = await createClient();
  const now = `[${new Date().toISOString()},)`;
  // By key, to the end (issue 229): the count is sent to move_unit() as the
  // bookings the person was warned of, so a read that stopped early throws
  // rather than giving a smaller number. Blocks, not bookings, are read (a
  // booking can hold the unit twice): counted as distinct bookings here, as
  // move_unit() counts them.
  const blocks = await keysetPages((after, size) => {
    const page = supabase
      .from("unit_blocks")
      .select("id, reservation:reservations!inner(booking_id, state)", {
        count: "exact",
      })
      .eq("tenant_id", tenantId)
      .eq("unit_id", unitId)
      .in("kind", ["allocation", "hold"])
      .in("reservation.state", ["held", "reserved", "out"])
      .overlaps("period", now)
      .order("id")
      .limit(size);
    return after === null ? page : page.gt("id", after);
  });
  return new Set(blocks.map((row) => row.reservation.booking_id)).size;
}

/**
 * Bookings on a product's vehicles that have not ended. Changing or
 * disconnecting its Moto Mangos list entry leaves them as they are; the panel
 * says how many. Found by the vehicles' product on the server, not by their
 * ids: a large product's ids would not fit in one address (issue 134).
 */
export async function countUpcomingBookings(
  tenantId: string,
  productId: string,
) {
  const supabase = await createClient();
  const { count, error } = await supabase
    .from("unit_blocks")
    .select("id, unit:units!inner(product_id)", { count: "exact", head: true })
    .eq("tenant_id", tenantId)
    .eq("kind", "allocation")
    .eq("unit.product_id", productId)
    .overlaps("period", `[${new Date().toISOString()},)`);
  if (error) throw error;
  return count ?? 0;
}

/**
 * The audit rows behind a tracked gear product's units: the units themselves
 * (found by the product they were added to or removed from, so a unit that
 * was written off is still here) and their downtime. lib/history
 * gearUnitHistory turns them into lines. Empty for roles that may not read
 * the audit log (RLS).
 */
export async function getGearUnitAudit(
  tenantId: string,
  productId: string,
  limit: number,
): Promise<AuditRow[]> {
  const supabase = await createClient();
  const columns = "id, entity, entity_id, action, actor, before, after, at";
  const audit = () =>
    supabase
      .from("audit_events")
      .select(columns)
      .eq("tenant_id", tenantId)
      .order("at", { ascending: false })
      .limit(limit);
  // Added or removed: these rows hold the whole unit, its product included.
  const ends = await audit()
    .eq("entity", "units")
    .in("action", ["insert", "delete"])
    .or(
      `after->>product_id.eq.${productId},before->>product_id.eq.${productId}`,
    );
  if (ends.error) throw ends.error;
  const unitIds = [...new Set(ends.data.map((row) => row.entity_id))].slice(
    0,
    150,
  );
  if (unitIds.length === 0) return [];
  const list = `(${unitIds.join(",")})`;
  const [changes, blocks] = await Promise.all([
    audit()
      .eq("entity", "units")
      .eq("action", "update")
      .in("entity_id", unitIds),
    audit()
      .eq("entity", "unit_blocks")
      .in("action", ["insert", "delete"])
      .or(`after->>unit_id.in.${list},before->>unit_id.in.${list}`),
  ]);
  if (changes.error) throw changes.error;
  if (blocks.error) throw blocks.error;
  const blockIds = [...new Set(blocks.data.map((row) => row.entity_id))];
  const ended =
    blockIds.length === 0
      ? { data: [], error: null }
      : await audit()
          .eq("entity", "unit_blocks")
          .eq("action", "update")
          .in("entity_id", blockIds);
  if (ended.error) throw ended.error;
  return [...ends.data, ...changes.data, ...blocks.data, ...ended.data];
}

/**
 * What a fleet import checks the file against (fleet/actions.ts
 * importFleet): the shop's vehicle products, and every plate in the shop,
 * page by page (a shop can have more than the API's 1,000 units: issue
 * 221). A read that fails throws: the import is then refused, never saved
 * unchecked.
 */
export async function getImportTargets(tenantId: string) {
  const supabase = await createClient();
  const [products, units] = await Promise.all([
    // Every vehicle model, page by page (issue 229): a model past the first
    // 1,000 would be planned again under its own name.
    allPages(
      (from, to) =>
        supabase
          .from("products")
          .select("id, name", { count: "exact" })
          .eq("tenant_id", tenantId)
          .eq("type", "vehicle")
          .order("id")
          .range(from, to),
      { key: (product) => product.id },
    ),
    allPages((from, to) =>
      supabase
        .from("units")
        .select("id, plate", { count: "exact" })
        .eq("tenant_id", tenantId)
        .not("plate", "is", null)
        .order("id")
        .range(from, to),
    ),
  ]);
  return {
    products,
    plates: units.flatMap((u) => (u.plate ? [u.plate] : [])),
  };
}
