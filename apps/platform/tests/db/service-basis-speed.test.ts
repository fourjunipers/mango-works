/**
 * Fleet care 4: how long platform.service_basis() takes for a whole shop
 * (migration 20270101001200_platform_fleet_care_schedules; issue 337).
 *
 * Two shops are written straight into the tables by SQL (as the database's
 * owner, with the row triggers off for the load, which only this test's own
 * shops are in): one of 150 vehicles and one of 2,000. Each has 20 products
 * with a schedule row for 6 tasks, a vehicle's own row on every tenth
 * vehicle, and for every vehicle 41 readings and 40 done jobs of 3 tasks
 * each. Four of the six tasks count from a job; two count from the start
 * (the reading at the schedule's start), so both paths are measured.
 *
 * The read is called for the whole shop as its owner, through the role and
 * claims the API would set, once to warm up and then 5 times; psql's timing
 * in the database's own container.
 *
 * ONE figure is asserted: 2,000 vehicles and 6 tasks (12,000 pairs) under
 * 150 ms. The others are recorded and printed, not asserted (Mark, 22 Dec
 * 2026): 150 vehicles, 2,000 vehicles with 8 tasks, and each answer's size.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import { BANGKOK_SHOP } from "./fleet-care";

const TARGET_MS = 150;
const JOBS = 40;

let small: TestTenant;
let large: TestTenant;
const figures: string[] = [];

function seed(t: TestTenant, vehicles: number) {
  const done = sql(`
    begin;
    set local session_replication_role = replica;
    create temp table s_tasks on commit drop as
      select id, position as n from platform.service_tasks
      where tenant_id = '${t.id}' and position <= 6;
    create temp table s_products on commit drop as
      select gen_random_uuid() as id, g as n from generate_series(0, 19) g;
    insert into platform.products (id, tenant_id, name, vehicle_type, type)
      select id, '${t.id}', 'Care scooter ' || n, 'motorbike', 'vehicle' from s_products;
    create temp table s_units on commit drop as
      select gen_random_uuid() as id, g as n,
        (select id from s_products where n = g % 20) as product_id,
        1000 + g % 500 as km0
      from generate_series(0, ${vehicles - 1}) g;
    insert into platform.units (
        id, tenant_id, product_id, location_id, plate, product_type, status,
        current_odometer_km, created_at)
      select id, '${t.id}', product_id, '${t.locationId}', 'CARE ' || lpad(n::text, 5, '0'),
        'vehicle', case when n % 50 = 7 then 'maintenance' else 'active' end,
        km0 + ${JOBS} * 500, now() - interval '400 days'
      from s_units;
    insert into platform.odometer_readings (tenant_id, unit_id, km, source, at)
      select '${t.id}', u.id, u.km0 + k * 500,
        case when k = 0 then 'first' else 'manual' end,
        now() - interval '400 days' + k * interval '9 days'
      from s_units u cross join generate_series(0, ${JOBS}) k
      order by k, u.n;
    insert into platform.service_schedules (
        tenant_id, task_id, product_id, enabled, every_km, every_days, starts_at)
      select '${t.id}', s.id, p.id, true, 3000, 90, now() - interval '300 days'
      from s_products p cross join s_tasks s;
    insert into platform.service_schedules (
        tenant_id, task_id, unit_id, enabled, every_km, warn_km, starts_at)
      select '${t.id}', (select id from s_tasks where n = 1), u.id, true, 2000, 100,
        now() - interval '300 days'
      from s_units u where u.n % 10 = 3;
    create temp table s_jobs on commit drop as
      select gen_random_uuid() as id, u.id as unit_id, k,
        (now() - interval '390 days' + k * interval '9 days')::date as done_on,
        u.km0 + k * 500 as km
      from s_units u cross join generate_series(1, ${JOBS}) k;
    insert into platform.maintenance_jobs (
        id, tenant_id, unit_id, status, opened_at, done_on, closed_at, odometer_km, done_by_kind)
      select id, '${t.id}', unit_id, 'done', done_on, done_on, done_on + 1, km, 'in_house'
      from s_jobs;
    insert into platform.maintenance_job_tasks (
        tenant_id, job_id, unit_id, task_id, done_on, done_km)
      select '${t.id}', j.id, j.unit_id, s.id, j.done_on, j.km
      from s_jobs j cross join generate_series(0, 2) x
      join s_tasks s on s.n = 1 + (j.k + x) % 4;
    commit;
    analyze platform.units; analyze platform.products; analyze platform.odometer_readings;
    analyze platform.service_schedules; analyze platform.maintenance_jobs;
    analyze platform.maintenance_job_tasks; analyze platform.service_tasks;`);
  if (done.failed) throw new Error(done.failed);
}

/** Schedule rows for the shop's last two tasks too: 8 tasks a vehicle. */
function addTwoTasks(t: TestTenant) {
  const done = sql(`
    begin;
    set local session_replication_role = replica;
    insert into platform.service_schedules (
        tenant_id, task_id, product_id, enabled, every_months, starts_at)
      select '${t.id}', s.id, p.id, true, 12, now() - interval '300 days'
      from platform.products p
      join platform.service_tasks s on s.tenant_id = p.tenant_id and s.position > 6
      where p.tenant_id = '${t.id}';
    commit;
    analyze platform.service_schedules;`);
  if (done.failed) throw new Error(done.failed);
}

const median = (xs: number[]) =>
  [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

/**
 * The whole shop's basis as its owner: 1 warm-up, then 5 timed. Answers the
 * 5 timings (ms), the answer's size in bytes and how many vehicles and
 * vehicle-task pairs it carries.
 */
function timed(t: TestTenant) {
  const claims = JSON.stringify({
    sub: t.members.owner.id,
    role: "authenticated",
  });
  const call = `platform.service_basis('${t.id}')`;
  const run = sql(
    [
      "begin;",
      `select set_config('request.jwt.claims', '${claims}', true);`,
      "set local role authenticated;",
      `select 'shape ' || octet_length(b::text) || ' ' || jsonb_array_length(b -> 'units') || ' ' ||
         (select coalesce(sum(jsonb_array_length(u -> 'tasks')), 0) from jsonb_array_elements(b -> 'units') u)
         || ' ' || (b ->> 'ok')
       from (select ${call} as b) x;`,
      "\\timing on",
      ...Array.from({ length: 5 }, () => `select length((${call})::text);`),
      "\\timing off",
      "commit;",
    ].join("\n"),
  );
  if (run.failed) throw new Error(run.failed);
  const times = [...run.out.matchAll(/Time: ([\d.]+) ms/g)].map((m) =>
    Number(m[1]),
  );
  expect(times).toHaveLength(5);
  const shape = /shape (\d+) (\d+) (\d+) (\w+)/.exec(run.out);
  expect(shape, run.out).not.toBeNull();
  return {
    times,
    bytes: Number(shape![1]),
    units: Number(shape![2]),
    pairs: Number(shape![3]),
    ok: shape![4],
  };
}

function record(what: string, r: ReturnType<typeof timed>) {
  figures.push(
    `  ${what}: median ${median(r.times).toFixed(1)} ms (runs ${r.times.map((x) => x.toFixed(0)).join(", ")}); ${r.units} vehicles, ${r.pairs} pairs, ${r.bytes} bytes`,
  );
}

beforeAll(async () => {
  [small, large] = await Promise.all([
    createTenant("care-speed-150", BANGKOK_SHOP),
    createTenant("care-speed-2000", BANGKOK_SHOP),
  ]);
  seed(small, 150);
  seed(large, 2000);
}, 300_000);

afterAll(async () => {
  console.log(
    `service_basis for a whole shop, median of 5 (asserted: 2,000 vehicles and 6 tasks under ${TARGET_MS} ms):\n` +
      figures.join("\n"),
  );
  // Kept for looking at query plans by hand: BASIS_SPEED_KEEP=1 (local only).
  if (!process.env.BASIS_SPEED_KEEP)
    await Promise.all([deleteTenant(small), deleteTenant(large)]);
}, 300_000);

describe("service_basis on a whole shop", () => {
  it("the seeded shops are what the figures are about", () => {
    const counts = (t: TestTenant) =>
      sql(`
        select (select count(*) from platform.units where tenant_id = '${t.id}')
          || ' vehicles, ' || (select count(*) from platform.products where tenant_id = '${t.id}')
          || ' products, ' || (select count(*) from platform.service_schedules where tenant_id = '${t.id}' and product_id is not null)
          || ' product rows, ' || (select count(*) from platform.service_schedules where tenant_id = '${t.id}' and unit_id is not null)
          || ' vehicle rows, ' || (select count(*) from platform.maintenance_jobs where tenant_id = '${t.id}')
          || ' jobs, ' || (select count(*) from platform.maintenance_job_tasks where tenant_id = '${t.id}')
          || ' job tasks, ' || (select count(*) from platform.odometer_readings where tenant_id = '${t.id}')
          || ' readings';`).out;
    expect(counts(small)).toBe(
      "150 vehicles, 20 products, 120 product rows, 15 vehicle rows, 6000 jobs, 18000 job tasks, 6150 readings",
    );
    expect(counts(large)).toBe(
      "2000 vehicles, 20 products, 120 product rows, 200 vehicle rows, 80000 jobs, 240000 job tasks, 82000 readings",
    );
  });

  it("recorded, not asserted: 150 vehicles and 6 tasks", () => {
    const r = timed(small);
    expect(r).toMatchObject({ ok: "true", units: 150, pairs: 900 });
    record("150 vehicles, 6 tasks", r);
  });

  it(`2,000 vehicles and 6 tasks: every vehicle and all 12,000 pairs, in under ${TARGET_MS} ms`, () => {
    const r = timed(large);
    expect(r).toMatchObject({ ok: "true", units: 2000, pairs: 12000 });
    record("2,000 vehicles, 6 tasks", r);
    expect(median(r.times)).toBeLessThan(TARGET_MS);
  });

  it("what the 12,000 pairs count from: 8,000 from a job, 4,000 from the start", () => {
    const rows = sql(`
      begin;
      select set_config('request.jwt.claims', '{"role":"service_role"}', true);
      select 'kind ' || (t -> 'counted_from' ->> 'kind') || ' ' || count(*)
      from jsonb_array_elements(platform.service_basis('${large.id}') -> 'units') u
      cross join jsonb_array_elements(u -> 'tasks') t
      group by t -> 'counted_from' ->> 'kind' order by 1;
      commit;`);
    expect(rows.failed).toBe("");
    expect(rows.out.split("\n").filter((l) => l.startsWith("kind "))).toEqual([
      "kind job 8000",
      "kind start 4000",
    ]);
  });

  it("recorded, not asserted: 2,000 vehicles and 8 tasks (16,000 pairs)", () => {
    addTwoTasks(large);
    const r = timed(large);
    expect(r).toMatchObject({ ok: "true", units: 2000, pairs: 16000 });
    record("2,000 vehicles, 8 tasks", r);
  });
});
