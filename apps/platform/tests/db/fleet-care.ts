/**
 * Shared set-up for the fleet care database tests (migration
 * 20270101001200_platform_fleet_care_schedules): vehicles, places, gear and
 * one-line calls of the new functions.
 */
import { expect } from "vitest";
import { exactlyOne } from "@mango/db/rows";
import {
  serviceClient,
  sql,
  sqlValue,
  type Db,
  type TestTenant,
} from "./helpers";
import type { ServiceBasis } from "@/lib/service-basis";

export const service = serviceClient();
export const tag = Math.random().toString(36).slice(2, 8);
let counter = 0;

export const BANGKOK_SHOP = {
  country: "TH",
  currency: "THB",
  locale: "th-TH",
  timezone: "Asia/Bangkok",
};

export const TASK_CODES = [
  "oil",
  "tyre_front",
  "tyre_rear",
  "brakes",
  "belt",
  "battery",
  "gps_battery",
  "smart_key_battery",
] as const;
export type TaskCode = (typeof TASK_CODES)[number];

/** An id no row has. */
export const NO_SUCH = "00000000-0000-4000-8000-000000000001";

export async function addModel(tenant: TestTenant, extra: object = {}) {
  const { data, error } = await exactlyOne(
    service
      .from("products")
      .insert({
        tenant_id: tenant.id,
        name: `Care ${tag} ${++counter}`,
        vehicle_type: "motorbike",
        ...extra,
      })
      .select("id"),
  );
  if (error) throw error;
  return data.id as string;
}

/** A fresh vehicle of `productId`, added by the service role. */
export async function addUnit(
  tenant: TestTenant,
  productId: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const { data, error } = await exactlyOne(
    service
      .from("units")
      .insert({
        tenant_id: tenant.id,
        product_id: productId,
        location_id: tenant.locationId,
        plate: `FC-${tag}-${++counter}`,
        ...extra,
      })
      .select("id"),
  );
  if (error) throw error;
  return data.id as string;
}

/** A second place of the shop, in `timezone`. */
export async function addPlace(tenant: TestTenant, timezone: string) {
  const { data, error } = await exactlyOne(
    service
      .from("locations")
      .insert({
        tenant_id: tenant.id,
        name: `Place ${tag} ${++counter}`,
        timezone,
      })
      .select("id"),
  );
  if (error) throw error;
  return data.id as string;
}

/** Rental gear with two units (helmets). */
export async function addGear(tenant: TestTenant) {
  const { data: productId, error } = await tenant.members.owner.db.rpc(
    "create_general_product",
    {
      p_tenant_id: tenant.id,
      p_type: "gear",
      p_name: `Helmet ${tag} ${++counter}`,
      p_track_units: false,
      p_quantities: [{ location_id: tenant.locationId, quantity: 2 }],
    },
  );
  if (error) throw error;
  const { data: units, error: unitsError } = await service
    .from("units")
    .select("id")
    .eq("product_id", productId as string);
  if (unitsError) throw unitsError;
  return {
    productId: productId as string,
    unitIds: units.map((u) => u.id as string),
  };
}

/** The shop's built-in tasks, by code. */
export async function builtInTasks(
  tenant: TestTenant,
): Promise<Record<TaskCode, string>> {
  const { data, error } = await service
    .from("service_tasks")
    .select("id, code")
    .eq("tenant_id", tenant.id)
    .not("code", "is", null);
  if (error) throw error;
  return Object.fromEntries(data.map((t) => [t.code, t.id])) as Record<
    TaskCode,
    string
  >;
}

export type Answer = { ok: boolean; reason?: string } & Record<string, unknown>;
type Called = {
  answer: Answer | null;
  error: { code?: string; message: string } | null;
};

async function call(db: Db, fn: string, args: object): Promise<Called> {
  const { data, error } = await db.rpc(fn as never, args as never);
  return { answer: data as Answer | null, error };
}

export const setLastDone = (
  db: Db,
  tenantId: string,
  unitId: string | null,
  taskId: string | null,
  doneOn: string | null,
  km: number | null,
  /** The yes to "above the odometer"; left out, it isn't sent. */
  aboveOk?: boolean | null,
) =>
  call(db, "set_last_done", {
    p_tenant_id: tenantId,
    p_unit_id: unitId,
    p_task_id: taskId,
    p_done_on: doneOn,
    p_km: km,
    ...(aboveOk === undefined ? {} : { p_above_ok: aboveOk }),
  });

export const saveTask = (db: Db, tenantId: string, task: unknown) =>
  call(db, "save_service_task", { p_tenant_id: tenantId, p_task: task });

export const saveSchedule = (db: Db, tenantId: string, schedule: unknown) =>
  call(db, "save_service_schedule", {
    p_tenant_id: tenantId,
    p_schedule: schedule,
  });

export const saveSettings = (db: Db, tenantId: string, settings: unknown) =>
  call(db, "save_fleet_care_settings", {
    p_tenant_id: tenantId,
    p_settings: settings,
  });

export const basis = (db: Db, tenantId: string | null, unitIds?: string[]) =>
  call(db, "service_basis", {
    p_tenant_id: tenantId,
    ...(unitIds ? { p_unit_ids: unitIds } : {}),
  });

/** The call, expecting `{ ok: true }`. */
export async function ok(called: Promise<Called>): Promise<Answer> {
  const { answer, error } = await called;
  expect(error, JSON.stringify(error)).toBeNull();
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  return answer!;
}

/** The call, expecting it raised `message` with `code` and wrote nothing itself. */
export async function refused(
  called: Promise<Called>,
  message: string,
  code: string,
) {
  const { answer, error } = await called;
  expect(answer, JSON.stringify(answer)).toBeNull();
  expect(error?.message).toBe(message);
  expect(error?.code).toBe(code);
}

/** The basis of the shop (or of `unitIds`), as `db`. */
export async function basisOf(
  db: Db,
  tenantId: string,
  unitIds?: string[],
): Promise<ServiceBasis> {
  return (await ok(basis(db, tenantId, unitIds))) as unknown as ServiceBasis;
}

/** A typed odometer reading by the service role, saved. */
export async function reading(
  tenantId: string,
  unitId: string,
  km: number,
  extra: { at?: string; confirm?: boolean } = {},
) {
  await ok(
    call(service, "record_odometer", {
      p_tenant_id: tenantId,
      p_unit_id: unitId,
      p_km: km,
      ...(extra.at ? { p_at: extra.at } : {}),
      ...(extra.confirm ? { p_confirm_lower: true } : {}),
    }),
  );
}

export type ScheduleRow = {
  id: string;
  task_id: string;
  product_id: string | null;
  unit_id: string | null;
  enabled: boolean;
  every_km: number | null;
  every_days: number | null;
  every_months: number | null;
  warn_km: number | null;
  warn_days: number | null;
  starts_at: string;
};

/** The schedule rows of a product or a vehicle, in task order. */
export async function scheduleRows(
  target: { product_id: string } | { unit_id: string },
): Promise<ScheduleRow[]> {
  const [column, id] = Object.entries(target)[0]!;
  const { data, error } = await service
    .from("service_schedules")
    .select(
      "id, task_id, product_id, unit_id, enabled, every_km, every_days, every_months, warn_km, warn_days, starts_at",
    )
    .eq(column, id)
    .order("task_id");
  if (error) throw error;
  return data as ScheduleRow[];
}

/** A vehicle's "last done" entries: `task done_on km`, one line each. */
export function history(unitId: string): string[] {
  const out = sqlValue(`
    select coalesce(string_agg(t.task_id || ' ' || t.done_on || ' ' || t.done_km, E'\\n'
      order by t.task_id), '')
    from platform.maintenance_job_tasks t
    join platform.maintenance_jobs j on j.id = t.job_id
    where t.unit_id = '${unitId}' and t.is_history and j.is_history and j.status = 'done'
      and j.done_on = t.done_on and j.odometer_km = t.done_km;`);
  return out === "" ? [] : out.split("\n");
}

/** How many rows a shop has in each fleet care table, as one line. */
export const careCounts = (tenantId: string) =>
  sqlValue(`
    select (select count(*) from platform.service_tasks where tenant_id = '${tenantId}')
      || ' tasks, ' || (select count(*) from platform.service_schedules where tenant_id = '${tenantId}')
      || ' schedules, ' || (select count(*) from platform.maintenance_jobs where tenant_id = '${tenantId}')
      || ' jobs, ' || (select count(*) from platform.maintenance_job_tasks where tenant_id = '${tenantId}')
      || ' job tasks, ' || (select count(*) from platform.odometer_readings where tenant_id = '${tenantId}')
      || ' readings';`);

/** The database's clock, now. */
export const dbNow = () => sqlValue(`select clock_timestamp()::text;`);

/** Today's date at a place, by the database's clock, plus `days`. */
export const dayAt = (timezone: string, days = 0) =>
  sqlValue(
    `select ((clock_timestamp() at time zone '${timezone}')::date + ${days})::text;`,
  );

/** SQL as the database's owner, expecting it to pass. */
export function asOwner(statements: string): string {
  const { out, failed } = sql(statements);
  expect(failed).toBe("");
  return out;
}

/**
 * A "last done" entry written as the database's owner: for a day the
 * function rightly refuses (the shared cases are dated 2035).
 */
export function ownerLastDone(
  tenantId: string,
  unitId: string,
  taskId: string,
  doneOn: string,
  km: number,
  history = true,
) {
  asOwner(`
    with j as (
      insert into platform.maintenance_jobs (
        tenant_id, unit_id, status, is_history, done_on, closed_at, odometer_km)
      values ('${tenantId}', '${unitId}', 'done', ${history}, '${doneOn}', now(), ${km})
      returning id)
    insert into platform.maintenance_job_tasks (tenant_id, job_id, unit_id, task_id)
    select '${tenantId}', j.id, '${unitId}', '${taskId}' from j;`);
}

/**
 * One statement tried as the database's owner (plpgsql: a call is `perform
 * f()`), then undone whatever happened. Answers "passed", or the refusal as
 * "<sqlstate> <message> [<constraint>]".
 */
export function tried(statement: string, before = ""): string {
  const { failed } = sql(`
    do $try$
    declare
      v_constraint text;
    begin
      ${before}
      ${statement.trim().replace(/;$/, "")};
      raise exception 'mw_passed';
    exception when others then
      if sqlerrm = 'mw_passed' then
        raise exception 'TRIED passed';
      end if;
      get stacked diagnostics v_constraint = constraint_name;
      raise exception 'TRIED % % [%]', sqlstate, sqlerrm, v_constraint;
    end
    $try$;`);
  const found = /TRIED (.*)/.exec(failed);
  if (!found) throw new Error(`tried(): ${failed || "no answer"}`);
  return found[1]!.trim().replace(/ \[\]$/, "");
}

/** The same, with the service role's claims set first. */
export const triedAsServer = (statement: string) =>
  tried(
    statement,
    `perform set_config('request.jwt.claims', '{"role":"service_role"}', true);`,
  );
