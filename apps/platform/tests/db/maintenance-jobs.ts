/**
 * Shared by the job functions' tests (fleet care 5b; migrations
 * 20270101002500_platform_job_functions, 20270101002550_platform_save_job): one-line calls, a vehicle with a
 * chosen odometer log, holds moved to a chosen time, and what a refused call
 * must leave alone.
 */
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { sql, sqlValue, type Db, type TestTenant } from "./helpers";
import { addUnit, asOwner, type Answer } from "./fleet-care";

export const NEW_YORK_SHOP = {
  country: "US",
  currency: "USD",
  locale: "en-US",
  timezone: "America/New_York",
};
export const SAIGON_SHOP = {
  country: "VN",
  currency: "VND",
  locale: "vi-VN",
  timezone: "Asia/Ho_Chi_Minh",
};

export type Called = {
  answer: Answer | null;
  error: { code?: string; message: string } | null;
};
export type Job = Record<string, unknown>;

async function rpc(db: Db, fn: string, args: object): Promise<Called> {
  const { data, error } = await db.rpc(fn as never, args as never);
  return { answer: data as Answer | null, error };
}

export const key = () => randomUUID();

/** open_job() with a key of its own unless `job` has one. */
export const openJob = (db: Db, tenantId: string | null, job: unknown) =>
  rpc(db, "open_job", { p_tenant_id: tenantId, p_job: keyed(job) });
export const logJob = (db: Db, tenantId: string | null, job: unknown) =>
  rpc(db, "log_job", { p_tenant_id: tenantId, p_job: keyed(job) });
export const closeJob = (db: Db, tenantId: string | null, job: unknown) =>
  rpc(db, "close_job", { p_tenant_id: tenantId, p_job: job });
export const saveJob = (db: Db, tenantId: string | null, job: unknown) =>
  rpc(db, "save_job", { p_tenant_id: tenantId, p_job: job });
export const voidJob = (
  db: Db,
  tenantId: string | null,
  jobId: string | null,
  reason: string | null = "Typed by mistake",
) =>
  rpc(db, "void_job", {
    p_tenant_id: tenantId,
    p_job_id: jobId,
    p_reason: reason,
  });
export const openJobs = (
  db: Db,
  tenantId: string | null,
  unitIds?: string[] | null,
) =>
  rpc(db, "open_jobs", {
    p_tenant_id: tenantId,
    ...(unitIds === undefined ? {} : { p_unit_ids: unitIds }),
  });

const keyed = (job: unknown) =>
  job && typeof job === "object" && !Array.isArray(job)
    ? { idempotency_key: key(), ...job }
    : job;

/** The call, answered `{ ok: false, reason }`: the whole answer. */
export async function no(
  called: Promise<Called>,
  reason: string,
): Promise<Answer> {
  const { answer, error } = await called;
  expect(error, JSON.stringify(error)).toBeNull();
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: false, reason });
  return answer!;
}

export const json = <T>(statement: string) =>
  JSON.parse(sqlValue(statement)) as T;

// ---- Time, always the database's ------------------------------------------------------------

/**
 * A zone where it is about midday now, so that "earlier today" and "later
 * today" both exist whenever the test runs.
 */
export function middayZone(): string {
  const zones = [
    "Pacific/Pago_Pago",
    "Pacific/Honolulu",
    "America/Los_Angeles",
    "America/New_York",
    "America/Sao_Paulo",
    "Atlantic/Azores",
    "Europe/London",
    "Europe/Athens",
    "Asia/Dubai",
    "Asia/Karachi",
    "Asia/Dhaka",
    "Asia/Bangkok",
    "Asia/Singapore",
    "Asia/Tokyo",
    "Australia/Brisbane",
    "Pacific/Noumea",
    "Pacific/Auckland",
  ];
  return sqlValue(`
    select z from unnest(array[${zones.map((z) => `'${z}'`).join(", ")}]) z
    order by abs(extract(epoch from (clock_timestamp() at time zone z)::time) - 13 * 3600), z
    limit 1;`);
}

/** SQL: a clock time on a day counted from today, at a zone. */
export const on = (zone: string, day: number, time: string) =>
  `(((clock_timestamp() at time zone '${zone}')::date + ${day} + time '${time}') at time zone '${zone}')`;
/** SQL: the last microsecond of that day. */
export const endOf = (zone: string, day: number) =>
  on(zone, day, "23:59:59.999999");
export const ago = (interval: string) =>
  `(clock_timestamp() - interval '${interval}')`;
export const ahead = (interval: string) =>
  `(clock_timestamp() + interval '${interval}')`;

/** A moment in SQL, as an ISO text with its microseconds. */
export const instant = (expression: string) =>
  sqlValue(
    `select to_char((${expression}) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');`,
  );
/** An instant the API answered, in the same text. */
export const same = (at: unknown) => instant(`'${String(at)}'::timestamptz`);

// ---- A vehicle and its odometer log ---------------------------------------------------------

export type Entry = {
  km: number;
  /** SQL. */
  at: string;
  /** The job the reading came from. */
  job?: string;
};

/**
 * Replaces a vehicle's log, in the order given (so `seq` follows it), and
 * sets its km to the latest entry's. As the database's owner, the log's
 * guards off for this one transaction.
 */
export function setLog(tenantId: string, unitId: string, entries: Entry[]) {
  asOwner(`
    begin;
    set local session_replication_role = replica;
    delete from platform.odometer_readings where unit_id = '${unitId}';
    ${entries
      .map(
        (e, i) => `
    insert into platform.odometer_readings (tenant_id, unit_id, km, source, at, job_id)
    values ('${tenantId}', '${unitId}', ${e.km}, '${i === 0 ? "first" : e.job ? "service" : "manual"}',
      ${e.at}, ${e.job ? `'${e.job}'` : "null"});`,
      )
      .join("")}
    update platform.units u set current_odometer_km = (
      select r.km from platform.odometer_readings r
      where r.unit_id = u.id order by r.at desc, r.seq desc limit 1)
    where u.id = '${unitId}';
    commit;`);
}

/** A voided job of the vehicle, for a reading in setLog() to come from. */
export const voidedJob = (tenant: TestTenant, unitId: string) =>
  asOwner(`
    insert into platform.maintenance_jobs (tenant_id, unit_id, status, voided_by, void_reason, closed_at)
    values ('${tenant.id}', '${unitId}', 'void', '${tenant.members.owner.id}', 'x', now())
    returning id;`).split("\n")[0]!;

export type LogRow = {
  km: number;
  at: string;
  source: string;
  is_correction: boolean;
  live: boolean;
  job_id: string | null;
};
/** A vehicle's log in the order it was written. */
export const logOf = (unitId: string) =>
  json<LogRow[]>(`
    select coalesce(json_agg(json_build_object(
      'km', r.km, 'at', to_char(r.at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
      'source', r.source, 'is_correction', r.is_correction,
      'live', r.superseded_by is null, 'job_id', r.job_id) order by r.seq), '[]')
    from platform.odometer_readings r where r.unit_id = '${unitId}';`);
export const kmOf = (unitId: string) =>
  Number(
    sqlValue(
      `select current_odometer_km from platform.units where id = '${unitId}';`,
    ),
  );

/** A fresh vehicle at `km`. */
export const bike = (
  tenant: TestTenant,
  productId: string,
  km = 13_000,
  extra: Record<string, unknown> = {},
) => addUnit(tenant, productId, { current_odometer_km: km, ...extra });

// ---- Jobs, tasks, costs, blocks as stored ---------------------------------------------------

export type JobRow = {
  id: string;
  unit_id: string;
  status: string;
  is_history: boolean;
  done_on: string | null;
  closed_at: string | null;
  odometer_km: number | null;
  done_by_kind: string | null;
  done_by_user: string | null;
  garage_name: string | null;
  notes: string | null;
  block_id: string | null;
  created_by: string | null;
  voided_by: string | null;
  void_reason: string | null;
  updated_at: string;
  idempotency_key: string | null;
  request_hash: string | null;
  earlier_block_ids: string[];
};
export const jobRow = (jobId: unknown) =>
  json<JobRow | null>(
    `select coalesce((select to_json(j) from platform.maintenance_jobs j where j.id = '${String(jobId)}'), 'null');`,
  )!;

/** A job's tasks: "<task id> <note or -> <done_on or -> <km or ->". */
export const tasksOf = (jobId: unknown) => {
  const out = sqlValue(`
    select coalesce(string_agg(t.task_id || ' ' || coalesce(t.note, '-') || ' '
      || coalesce(t.done_on::text, '-') || ' ' || coalesce(t.done_km::text, '-'), E'\\n' order by t.task_id), '')
    from platform.maintenance_job_tasks t where t.job_id = '${String(jobId)}';`);
  return out === "" ? [] : out.split("\n");
};

export type CostRow = {
  currency: string;
  parts_cost: number | null;
  labour_cost: number | null;
  first_parts_cost: number | null;
  first_labour_cost: number | null;
};
export const costOf = (jobId: unknown) =>
  json<CostRow | null>(`
    select coalesce((select json_build_object('currency', c.currency, 'parts_cost', c.parts_cost,
      'labour_cost', c.labour_cost, 'first_parts_cost', c.first_parts_cost,
      'first_labour_cost', c.first_labour_cost)
      from platform.maintenance_job_costs c where c.job_id = '${String(jobId)}'), 'null');`);

export type BlockRow = {
  id: string;
  unit_id: string;
  kind: string;
  from: string;
  until: string | null;
};
const BLOCK = `json_build_object('id', b.id, 'unit_id', b.unit_id, 'kind', b.kind,
  'from', to_char(lower(b.period) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
  'until', to_char(upper(b.period) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))`;
export const blockRow = (blockId: unknown) =>
  json<BlockRow | null>(
    `select coalesce((select ${BLOCK} from platform.unit_blocks b where b.id = '${String(blockId)}'), 'null');`,
  );
export const blocksOf = (unitId: string) =>
  json<BlockRow[]>(
    `select coalesce(json_agg(${BLOCK} order by b.period), '[]') from platform.unit_blocks b where b.unit_id = '${unitId}';`,
  );

/** A block's period set as the database's owner. `until` null: open. SQL. */
export const setBlock = (
  blockId: unknown,
  from: string,
  until: string | null,
) =>
  asOwner(
    `update platform.unit_blocks set period = tstzrange(${from}, ${until ?? "null"}, '[)') where id = '${String(blockId)}';`,
  );
/** A downtime block written as the database's owner. */
export const downtime = (
  tenant: TestTenant,
  unitId: string,
  from: string,
  until: string | null,
) =>
  asOwner(`
    insert into platform.unit_blocks (tenant_id, unit_id, kind, period)
    values ('${tenant.id}', '${unitId}', 'downtime', tstzrange(${from}, ${until ?? "null"}, '[)'))
    returning id;`).split("\n")[0]!;

/**
 * Everything a refused call must leave alone, as one text: the shop's jobs,
 * tasks, costs, readings, blocks, vehicles and audit rows.
 */
export const everything = (tenantId: string) =>
  sqlValue(
    [
      "maintenance_jobs",
      "maintenance_job_tasks",
      "maintenance_job_costs",
      "odometer_readings",
      "unit_blocks",
      "units",
    ]
      .map(
        (t) =>
          `select '${t} ' || md5(coalesce(string_agg(x::text, '|' order by x::text), '-')) from platform.${t} x where tenant_id = '${tenantId}';`,
      )
      .join("\n") +
      `select 'audit ' || count(*) from platform.audit_events where tenant_id = '${tenantId}';`,
  );

/** Runs `call`, and expects the shop to be as it was. */
export async function unchanged<T>(
  tenantId: string,
  call: () => Promise<T>,
): Promise<T> {
  const before = everything(tenantId);
  const answer = await call();
  expect(everything(tenantId)).toBe(before);
  return answer;
}

/** The shop's two cost settings, as the database's owner. */
export const costSettings = (
  tenantId: string,
  tracked: boolean,
  staff: boolean,
) => {
  const { failed } = sql(
    `update platform.tenants set track_maintenance_costs = ${tracked}, staff_can_see_job_costs = ${staff} where id = '${tenantId}';`,
  );
  expect(failed).toBe("");
};
