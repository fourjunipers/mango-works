import "server-only";
import { createClient } from "@mango/db/platform-server";
import { keysetPages } from "@mango/db/paged";
import { atMostOne } from "@mango/db/rows";
import type { DistanceUnit } from "./distance";
import { getTeam } from "./fleet-data";
import {
  startOf,
  type CheckRecord,
  type HandoverLine,
  type HandoverSetup,
  type HandoverVehicle,
} from "./handover-checks";
import { memberName, personIn } from "./member-name";
import type { Role } from "./roles";

/**
 * The reads behind the pickup and Return dialogs' readings and the order
 * page's Check-out / Check-in block (check-out PR 2). Plain selects as the
 * signed-in member, so row-level security decides: another shop reads
 * nothing, and a driver reads no record. No customer and no money is read.
 *
 * A record that is not there (a rental picked up before the records existed,
 * a vehicle of an earlier swap) is `null`, and reads as "No reading".
 */

type Reservation = {
  id: string;
  rental_id: string;
  state: string;
  swapped_at: string | null;
  created_at: string;
  unit: { id: string; plate: string | null; label: string | null; current_odometer_km: number } | null;
  name: string | null;
};

/** The order's vehicle reservations in these states, each with its unit. */
export async function vehicleReservations(
  tenantId: string,
  orderId: string,
  states: ("reserved" | "out" | "returned")[],
  rentalIds: string[] | null,
): Promise<Reservation[]> {
  const supabase = await createClient();
  const reservations = await keysetPages((after, size) => {
    let page = supabase
      .from("reservations")
      .select("id, rental_id, product_id, state, swapped_at, created_at", {
        count: "exact",
      })
      .eq("tenant_id", tenantId)
      .eq("booking_id", orderId)
      .eq("product_type", "vehicle")
      .in("state", states)
      .order("id")
      .limit(size);
    if (rentalIds) page = page.in("rental_id", rentalIds);
    return after === null ? page : page.gt("id", after);
  });
  if (reservations.length === 0) return [];
  const blocks = await keysetPages((after, size) => {
    const page = supabase
      .from("unit_blocks")
      .select("id, reservation_id, unit_id", { count: "exact" })
      .eq("tenant_id", tenantId)
      .in("reservation_id", reservations.map((r) => r.id))
      .order("id")
      .limit(size);
    return after === null ? page : page.gt("id", after);
  });
  const unitIds = [...new Set(blocks.flatMap((b) => b.unit_id ?? []))];
  const productIds = [...new Set(reservations.flatMap((r) => r.product_id ?? []))];
  const [units, products] = await Promise.all([
    keysetPages((after, size) => {
      const page = supabase
        .from("units")
        .select("id, plate, label, current_odometer_km", { count: "exact" })
        .eq("tenant_id", tenantId)
        .in("id", unitIds)
        .order("id")
        .limit(size);
      return after === null ? page : page.gt("id", after);
    }),
    keysetPages((after, size) => {
      const page = supabase
        .from("products")
        .select("id, name", { count: "exact" })
        .eq("tenant_id", tenantId)
        .in("id", productIds)
        .order("id")
        .limit(size);
      return after === null ? page : page.gt("id", after);
    }),
  ]);
  const unitOf = new Map(blocks.map((b) => [b.reservation_id, b.unit_id]));
  const unitById = new Map(units.map((u) => [u.id, u]));
  const nameById = new Map(products.map((p) => [p.id, p.name]));
  return reservations.map((r) => ({
    id: r.id,
    rental_id: r.rental_id,
    state: r.state,
    swapped_at: r.swapped_at,
    created_at: r.created_at,
    unit: unitById.get(unitOf.get(r.id) ?? "") ?? null,
    name: nameById.get(r.product_id ?? "") ?? null,
  }));
}

/** The live record of each reservation and direction, by `${reservation}:${kind}`. */
async function records(
  tenantId: string,
  orderId: string,
): Promise<Map<string, CheckRecord & { recordedBy: string | null }>> {
  const supabase = await createClient();
  const rows = await keysetPages((after, size) => {
    const page = supabase
      .from("inspections")
      .select(
        "id, reservation_id, kind, odometer_km, odometer_typed, odometer_unit, fuel_eighths, no_reading_reason, at, recorded_by, via",
        { count: "exact" },
      )
      .eq("tenant_id", tenantId)
      .eq("order_id", orderId)
      .is("voided_at", null)
      .order("id")
      .limit(size);
    return after === null ? page : page.gt("id", after);
  });
  return new Map(
    rows.map((r) => [
      `${r.reservation_id}:${r.kind}`,
      {
        id: r.id,
        corrected: r.via === "correction",
        km: r.odometer_km,
        typed: r.odometer_typed,
        unit: r.odometer_unit as DistanceUnit | null,
        fuel: r.fuel_eighths,
        reason: r.no_reading_reason,
        at: r.at,
        by: null,
        recordedBy: r.recorded_by,
      },
    ]),
  );
}

const plain = (
  r: (CheckRecord & { recordedBy: string | null }) | undefined,
  names: ReadonlyMap<string, string | null> = new Map(),
): CheckRecord | null => {
  if (!r) return null;
  const { recordedBy, ...record } = r;
  const inTeam = recordedBy !== null && names.has(recordedBy);
  return { ...record, by: personIn(names.get(recordedBy ?? "") ?? null, inTeam) };
};

/**
 * What the pickup dialog (`reserved`) or the Return dialog (`out`) starts
 * from: the shop's unit and each vehicle that has a unit, with its reading
 * now. A return also gets the check-out record and when the vehicle's latest
 * live reading was taken.
 */
export async function readHandoverSetup(
  tenantId: string,
  unit: DistanceUnit,
  orderId: string,
  state: "reserved" | "out",
  rentalIds: string[] | null,
): Promise<HandoverSetup> {
  const reservations = await vehicleReservations(tenantId, orderId, [state], rentalIds);
  const out = state === "out" ? await records(tenantId, orderId) : null;
  const vehicles = await Promise.all(
    reservations.flatMap((r): Promise<HandoverVehicle>[] => {
      const u = r.unit;
      if (!u) return [];
      return [
        (async () => ({
          rentalId: r.rental_id,
          unitId: u.id,
          name: r.name,
          plate: u.plate ?? u.label,
          currentKm: u.current_odometer_km,
          lastReadingAt: out ? await latestReadingAt(tenantId, u.id) : null,
          out: plain(out?.get(`${r.id}:out`)),
        }))(),
      ];
    }),
  );
  return { unit, vehicles };
}

/**
 * Swap, "Going out": the vehicle chosen, under the rental's id. No vehicle
 * for one of another shop, or one that isn't there.
 */
export async function readUnitSetup(
  tenantId: string,
  unit: DistanceUnit,
  rentalId: string,
  unitId: string,
): Promise<HandoverSetup> {
  const u = await readUnit(tenantId, unitId);
  return {
    unit,
    vehicles: u
      ? [{ rentalId, ...u, lastReadingAt: await latestReadingAt(tenantId, unitId), out: null }]
      : [],
  };
}

/**
 * Correct reading: one live record of the order, its vehicle as it is now,
 * and the fields filled with what the record says. No vehicle: the record
 * was undone or corrected meanwhile.
 */
export async function readRecordSetup(
  tenantId: string,
  unit: DistanceUnit,
  orderId: string,
  inspectionId: string,
): Promise<HandoverSetup> {
  const supabase = await createClient();
  const { data, error } = await atMostOne(
    supabase
      .from("inspections")
      .select("rental_id, unit_id, odometer_typed, odometer_unit, fuel_eighths, no_reading_reason")
      .eq("tenant_id", tenantId)
      .eq("order_id", orderId)
      .eq("id", inspectionId)
      .is("voided_at", null),
  );
  if (error) throw error;
  const u = data && (await readUnit(tenantId, data.unit_id));
  if (!data || !u) return { unit, vehicles: [] };
  return {
    unit,
    vehicles: [
      {
        rentalId: data.rental_id,
        ...u,
        lastReadingAt: await latestReadingAt(tenantId, data.unit_id),
        out: null,
        start: startOf(
          {
            typed: data.odometer_typed,
            unit: data.odometer_unit as DistanceUnit | null,
            fuel: data.fuel_eighths,
            reason: data.no_reading_reason,
          },
          unit,
        ),
        hadReading: data.odometer_typed !== null,
      },
    ],
  };
}

async function readUnit(tenantId: string, unitId: string) {
  const supabase = await createClient();
  const { data: u, error } = await atMostOne(
    supabase
      .from("units")
      .select("id, plate, label, current_odometer_km, product_id")
      .eq("tenant_id", tenantId)
      .eq("id", unitId),
  );
  if (error) throw error;
  if (!u) return null;
  const product = await atMostOne(
    supabase.from("products").select("name").eq("tenant_id", tenantId).eq("id", u.product_id),
  );
  if (product.error) throw product.error;
  return {
    unitId: u.id,
    name: product.data?.name ?? null,
    plate: u.plate ?? u.label,
    currentKm: u.current_odometer_km,
  };
}

/** When the vehicle's latest live reading was taken: the writer's own order. */
async function latestReadingAt(
  tenantId: string,
  unitId: string,
): Promise<string | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("odometer_readings")
    .select("at")
    .eq("tenant_id", tenantId)
    .eq("unit_id", unitId)
    .is("superseded_by", null)
    .order("at", { ascending: false })
    .order("seq", { ascending: false })
    .limit(1);
  if (error) throw error;
  return data[0]?.at ?? null;
}

/**
 * The order page's block: one line per vehicle handed over, the first
 * vehicle of a swap before the one that replaced it. None for a driver, who
 * may read the reservations but no record: every line would say "No reading"
 * whether or not there is one.
 */
export async function readHandoverLines(
  tenantId: string,
  orderId: string,
  role: Role,
): Promise<HandoverLine[]> {
  if (role === "driver") return [];
  const reservations = await vehicleReservations(
    tenantId,
    orderId,
    ["out", "returned"],
    null,
  );
  if (reservations.length === 0) return [];
  const [found, team] = await Promise.all([
    records(tenantId, orderId),
    getTeam(tenantId),
  ]);
  const names = new Map(team.map((m) => [m.user_id, memberName(m)]));
  return reservations
    .sort(
      (a, b) =>
        Number(a.swapped_at === null) - Number(b.swapped_at === null) ||
        (a.swapped_at ?? a.created_at).localeCompare(b.swapped_at ?? b.created_at) ||
        a.id.localeCompare(b.id),
    )
    .map((r) => ({
      reservationId: r.id,
      rentalId: r.rental_id,
      plate: r.unit ? (r.unit.plate ?? r.unit.label) : null,
      returned: r.state === "returned",
      out: plain(found.get(`${r.id}:out`), names),
      in: plain(found.get(`${r.id}:in`), names),
    }));
}
