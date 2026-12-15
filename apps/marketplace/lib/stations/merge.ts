import { allPages } from "@mango/db/paged";
import type { Db } from "@mango/db/types";
import { planStationMerge, type ExistingStation, type OsmStation } from "./osm";

export type RefreshResult = {
  fetched: number;
  inserted: number;
  updated: number;
  reactivated: number;
  deactivated: number;
  unmatched: string[];
  suspicious: boolean;
};

const point = (s: { lat: number; lng: number }) =>
  `SRID=4326;POINT(${s.lng} ${s.lat})`;

/**
 * Every station, switched off ones included, and each one's OpenStreetMap
 * fields: what the merge plans against.
 */
export async function readStations(db: Db) {
  // Every row of both, page by page (issue 229): read whole
  // only up to the API's 1,000 rows, a station left out would look missing
  // and the merge would plan it again.
  try {
    const [list, meta] = await Promise.all([
      allPages(
        (from, to) =>
          db
            .rpc("station_list", { p_include_inactive: true }, { count: "exact" })
            // The function's own order (name_en), with the id last.
            .order("name_en")
            .order("id")
            .range(from, to),
        { key: (s) => s.id },
      ),
      allPages(
        (from, to) =>
          db
            .from("stations")
            .select("id, osm_id, osm_missing_since", { count: "exact" })
            .order("id")
            .range(from, to),
        { key: (s) => s.id },
      ),
    ]);
    return { list, meta };
  } catch (e) {
    throw new Error(
      `Reading stations: ${e instanceof Error ? e.message : String(e)}`,
    );
  }
}

/**
 * Merge stations from OpenStreetMap into public.stations with a service-role
 * client (rules in lib/stations/osm.ts). Separate from the fetching so
 * tests/db/stations-refresh.test.ts can run it against the local database.
 */
export async function mergeStations(
  db: Db,
  osm: OsmStation[],
  now: Date,
): Promise<RefreshResult> {
  if (osm.length === 0) throw new Error("Overpass returned no stations");
  const { list, meta } = await readStations(db);
  const byId = new Map((meta ?? []).map((m) => [m.id, m]));
  const existing: ExistingStation[] = (list ?? []).map((s) => ({
    id: s.id,
    nameEn: s.name_en,
    nameTh: s.name_th,
    lines: s.lines,
    lat: s.lat,
    lng: s.lng,
    active: s.active,
    osmId: byId.get(s.id)?.osm_id ?? null,
    osmMissingSince: byId.get(s.id)?.osm_missing_since ?? null,
  }));
  const current = new Map(existing.map((s) => [s.id, s]));

  const plan = planStationMerge(existing, osm);
  const seen = now.toISOString();

  if (plan.update.length > 0) {
    const { error } = await db.from("stations").upsert(
      plan.update.map(({ id, osm: o, reactivate }) => ({
        id,
        name_en: o.nameEn,
        name_th: o.nameTh,
        lines: current.get(id)!.lines,
        location: point(o),
        osm_id: o.osmId,
        osm_last_seen_at: seen,
        osm_missing_since: null,
        // Every row carries every column: a bulk upsert fills gaps with null.
        active: reactivate || current.get(id)!.active,
      })),
    );
    if (error) throw new Error(`Updating stations: ${error.message}`);
  }
  if (plan.insert.length > 0) {
    const { error } = await db.from("stations").insert(
      plan.insert.map((o) => ({
        name_en: o.nameEn,
        name_th: o.nameTh,
        lines: o.lines,
        location: point(o),
        osm_id: o.osmId,
        osm_last_seen_at: seen,
      })),
    );
    if (error) throw new Error(`Adding stations: ${error.message}`);
  }
  if (plan.deactivate.length > 0) {
    const { error } = await db
      .from("stations")
      .update({ active: false, osm_missing_since: seen })
      .in("id", plan.deactivate)
      .is("osm_missing_since", null);
    if (error) throw new Error(`Switching stations off: ${error.message}`);
  }

  return {
    fetched: osm.length,
    inserted: plan.insert.length,
    updated: plan.update.length,
    reactivated: plan.update.filter((u) => u.reactivate).length,
    deactivated: plan.deactivate.length,
    unmatched: plan.unmatched,
    suspicious: plan.suspicious,
  };
}
