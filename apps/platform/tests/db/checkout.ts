/**
 * Shared by the check-out tests (check-out PR 1; migration
 * 20270101001800_platform_checkout_records): vehicles with a known odometer,
 * orders that span now, and what a hand-over left behind.
 */
import { exactlyOne } from "@mango/db/rows";
import { type Db, sql, sqlValue, type TestTenant } from "./helpers";
import { type Booked, name, order, service } from "./order-status";

export const BANGKOK = {
  country: "TH",
  currency: "THB",
  locale: "th-TH",
  timezone: "Asia/Bangkok",
};
export const NEW_YORK = {
  country: "US",
  currency: "USD",
  locale: "en-US",
  timezone: "America/New_York",
};

let plates = 0;
const run = Math.random().toString(36).slice(2, 7);

export type Bikes = { product: string; units: string[] };

/** One vehicle product with a vehicle for each odometer value. */
export async function bikes(
  tenant: TestTenant,
  ...kms: number[]
): Promise<Bikes> {
  const product = await exactlyOne(
    service
      .from("products")
      .insert({
        tenant_id: tenant.id,
        name: name("Check bike"),
        vehicle_type: "motorbike",
      })
      .select("id")
      .throwOnError(),
  );
  const units: string[] = [];
  for (const km of kms) {
    const unit = await exactlyOne(
      service
        .from("units")
        .insert({
          tenant_id: tenant.id,
          product_id: product.data!.id,
          location_id: tenant.locationId,
          plate: `CK-${run}-${++plates}`,
          current_odometer_km: km,
        })
        .select("id")
        .throwOnError(),
    );
    units.push(unit.data!.id);
  }
  return { product: product.data!.id, units };
}

const HOUR = 3_600_000;

/** A reserved order of these vehicles, from an hour ago to 47 hours ahead. */
export async function reserved(
  tenant: TestTenant,
  vehicles: { product: string; unit?: string }[],
  hours: { from: number; to: number } = { from: -1, to: 47 },
  client?: Db,
): Promise<Booked> {
  const now = Date.now();
  return order(
    tenant,
    vehicles.map((v) => ({
      product: v.product,
      ...(v.unit ? { unit: v.unit } : {}),
      from: new Date(now + hours.from * HOUR),
      to: new Date(now + hours.to * HOUR),
    })),
    client ? { client } : {},
  );
}

/** A reading in km, as the dialog sends it in a shop that shows km. */
export const km = (value: number, more: Record<string, unknown> = {}) => ({
  odometer_km: value,
  odometer_typed: value,
  odometer_unit: "km",
  ...more,
});

/** A reading in miles, its km worked out by whoever calls. */
export const mi = (
  typed: number,
  asKm: number,
  more: Record<string, unknown> = {},
) => ({
  odometer_km: asKm,
  odometer_typed: typed,
  odometer_unit: "mi",
  ...more,
});

const json = <T>(statement: string) => JSON.parse(sqlValue(statement)) as T;

export type Inspection = {
  id: string;
  tenant_id: string;
  order_id: string;
  rental_id: string;
  reservation_id: string;
  unit_id: string;
  kind: string;
  via: string;
  odometer_km: number | null;
  odometer_typed: number | null;
  odometer_unit: string | null;
  fuel_eighths: number | null;
  no_reading_reason: string | null;
  reading_id: string | null;
  corrects_id: string | null;
  at: string;
  recorded_by: string | null;
  voided_at: string | null;
  voided_by: string | null;
};

/** An order's records, in the order they were written. */
export const inspections = (orderId: string) =>
  json<Inspection[]>(
    `select coalesce(json_agg(i order by i.seq), '[]') from platform.inspections i where i.order_id = '${orderId}';`,
  );

/** A record in one line: what is written of it, not who or when. */
export const brief = (i: Inspection) =>
  [
    `${i.kind}/${i.via}`,
    i.odometer_km === null ? "no reading" : `${i.odometer_km} km`,
    i.odometer_typed === null
      ? "-"
      : `typed ${i.odometer_typed} ${i.odometer_unit}`,
    i.fuel_eighths === null ? "no fuel" : `${i.fuel_eighths}/8`,
    i.no_reading_reason ?? "-",
    i.voided_at === null ? "live" : "voided",
  ].join(", ");

export const briefs = (orderId: string) => inspections(orderId).map(brief);

export type Reading = {
  id: string;
  km: number;
  source: string;
  at: string;
  is_correction: boolean;
  superseded_by: string | null;
  rental_id: string | null;
};

/** A vehicle's odometer log, in the order it was written. */
export const readings = (unitId: string) =>
  json<Reading[]>(
    `select coalesce(json_agg(r order by r.seq), '[]') from platform.odometer_readings r where r.unit_id = '${unitId}';`,
  );

/** "12000 first", "12240 check_in", "11950 check_out corrects", "… superseded". */
export const log = (unitId: string) =>
  readings(unitId).map(
    (r) =>
      `${r.km} ${r.source}${r.is_correction ? " corrects" : ""}${r.superseded_by ? " superseded" : ""}`,
  );

export const odometer = (unitId: string) =>
  Number(
    sqlValue(
      `select current_odometer_km from platform.units where id = '${unitId}';`,
    ),
  );

/** The vehicle's audit rows that changed its odometer: "12000>11950 by <who>". */
export const odometerAudit = (unitId: string) =>
  json<string[]>(
    `select coalesce(json_agg((e.before ->> 'current_odometer_km')::float || '>' || (e.after ->> 'current_odometer_km')::float || ' by ' || coalesce(e.actor::text, '-') order by e.id), '[]')
     from platform.audit_events e where e.entity = 'units' and e.entity_id = '${unitId}' and e.action = 'update'
       and e.before ->> 'current_odometer_km' is distinct from e.after ->> 'current_odometer_km';`,
  );

/** What the order's newest audit event of `action` says ("after"). */
export const audited = (orderId: string, action: string) =>
  json<Record<string, unknown>>(
    `select after from platform.audit_events where entity = 'bookings' and entity_id = '${orderId}' and action = '${action}' order by id desc limit 1;`,
  );

/**
 * Everything a refused call must leave alone, as one text: the order, its
 * rentals, reservations, charges, stock and records, the vehicles and their
 * logs, and the shop's audit rows.
 */
export const everything = (
  tenant: TestTenant,
  orderId: string,
  units: string[],
) => {
  const list = units.map((u) => `'${u}'`).join(", ");
  return sqlValue(`
    select md5(coalesce(string_agg(x::text, '|' order by x::text), '-')) from platform.orders x where id = '${orderId}';
    select md5(coalesce(string_agg(x::text, '|' order by x::text), '-')) from platform.rentals x where order_id = '${orderId}';
    select md5(coalesce(string_agg(x::text, '|' order by x::text), '-')) from platform.reservations x where booking_id = '${orderId}';
    select md5(coalesce(string_agg(x::text, '|' order by x::text), '-')) from platform.unit_blocks x where unit_id in (${list});
    select md5(coalesce(string_agg(x::text, '|' order by x::text), '-')) from platform.order_charges x where order_id = '${orderId}';
    select md5(coalesce(string_agg(x::text, '|' order by x::text), '-')) from platform.inspections x where order_id = '${orderId}';
    select md5(coalesce(string_agg(x::text, '|' order by x::text), '-')) from platform.units x where id in (${list});
    select md5(coalesce(string_agg(x::text, '|' order by x::text), '-')) from platform.odometer_readings x where unit_id in (${list});
    select count(*) from platform.stock_movements where tenant_id = '${tenant.id}';
    select count(*) from platform.audit_events where tenant_id = '${tenant.id}';`);
};

/**
 * A hand-over that happened `days` ago: the rental's pickup time, and every
 * reading and record there is of the vehicle, moved back together. As the
 * database's superuser with the guards off for this one transaction.
 */
export function movePickupBack(rentalId: string, unitId: string, days: number) {
  const done = sql(`
    begin;
    set local session_replication_role = replica;
    update platform.rentals set picked_up_at = picked_up_at - interval '${days} days' where id = '${rentalId}';
    update platform.odometer_readings set at = at - interval '${days} days' where unit_id = '${unitId}';
    update platform.inspections set at = at - interval '${days} days' where unit_id = '${unitId}';
    commit;`);
  if (done.failed) throw new Error(done.failed);
}

/** A moment by the database's clock, `ago` before now, to the microsecond. */
export const moment = (ago: string) =>
  sqlValue(
    `select to_char((clock_timestamp() - interval '${ago}') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');`,
  );

/** The same moment, moved by an interval ("-1 microsecond"). */
export const shifted = (at: string, by: string) =>
  sqlValue(
    `select to_char(('${at}'::timestamptz + interval '${by}') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');`,
  );

/** A reading typed in the vehicle's own form, dated `at`. */
export function mechanicReads(
  tenant: TestTenant,
  unitId: string,
  value: number,
  at: string,
) {
  const answer = JSON.parse(
    sqlValue(
      `select platform_private.write_odometer('${tenant.id}', '${unitId}', ${value}, 'manual', '${at}');`,
    ),
  ) as { ok: boolean };
  if (!answer.ok) throw new Error(JSON.stringify(answer));
}
