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
 * Beside them, 60 small shops of 3 vehicles each. Postgres may keep one
 * general plan for a connection after five calls, made for the AVERAGE shop
 * and any list of vehicles: among many small shops that plan took over 5
 * seconds for the one with 2,000 vehicles (22 Dec 2026), where a plan made
 * for the call takes about 0.2. The function's plan_cache_mode
 * (20270101001550) has a plan made for every call.
 *
 * The read is called for the whole shop as its owner, through the role and
 * claims the API would set, 10 times and then 5 times timed, all on ONE
 * connection, with every table it uses analyzed; psql's timing in the
 * database's own container. The API's 8-second limit is set as well, so a
 * general plan fails here at once and not after minutes.
 *
 * And the same two shops with every vehicle's odometer changed to 0 after all
 * of that (20270101002920: such a vehicle's distance counts from the reading
 * that brought it below), with six readings since and one typed late: written
 * inside the measuring transaction and rolled back with it.
 *
 * And a shop as it gets older: 150 vehicles with 1,000 readings each, first
 * with nothing changed, then with one vehicle in ten once corrected. Two of
 * the six tasks were never done, so every vehicle is asked whether its
 * odometer was ever lowered (odometer_readings_unit_superseded).
 *
 * Asserted: 2,000 vehicles and 6 tasks (12,000 pairs) under 300 ms, 450 ms
 * with every odometer changed (CHANGED_TARGET_MS says why), and 150 vehicles
 * under 75 ms in every state. 2,000 vehicles with 8 tasks and each answer's
 * size are recorded and printed, not asserted (Mark, 22 Dec 2026).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import { BANGKOK_SHOP } from "./fleet-care";

const TARGET_MS = 300;
/**
 * 2,000 vehicles with EVERY odometer changed to a lower one, and only that
 * state (agreed 23 Dec 2026). Each such vehicle's log is read whole, about
 * 50 readings, to find where its distance starts again: 310 to 351 ms
 * measured, where the same shop with none changed takes 152 to 186. A whole
 * fleet with new odometers at once does not happen: with 100 or 500 of the
 * 2,000 changed it is about 240 ms. Under 300 ms would take a more
 * complicated function, which is not worth it.
 */
const CHANGED_TARGET_MS = 450;
/** 150 vehicles: 10 to 30 ms with a plan for the call, 88 to 339 ms with the general one. */
const SMALL_TARGET_MS = 75;
/** Calls on the connection before the timed ones: past the five after which a plan may be kept. */
const CALLS_BEFORE = 10;
const JOBS = 40;
const SMALL_SHOPS = 60;
/** Readings a vehicle in the shop that has been open for long. */
const OLD_READINGS = 1000;

let small: TestTenant;
let large: TestTenant;
let old: TestTenant;
/** The small shops' ids, made and removed by SQL: nobody signs in to them. */
let others: string[] = [];
const figures: string[] = [];

/** The SQL that fills a shop with `vehicles` vehicles and their history. */
function seedSql(
  t: Pick<TestTenant, "id" | "locationId">,
  vehicles: number,
) {
  return `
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
    commit;`;
}

/** SMALL_SHOPS shops of 3 vehicles each. */
function addSmallShops() {
  const made = sql(`
    with shops as (
      insert into platform.tenants (name, slug, country, currency, locale)
      select 'Small shop ' || g, 'care-speed-small-' || g || '-' || substr(gen_random_uuid()::text, 1, 8),
        'TH', 'THB', 'th-TH'
      from generate_series(1, ${SMALL_SHOPS}) g
      returning id
    )
    insert into platform.locations (tenant_id, name, timezone, is_default)
    select id, 'Shop', 'Asia/Bangkok', true from shops
    returning tenant_id || ' ' || id;`);
  if (made.failed) throw new Error(made.failed);
  const shops = [...made.out.matchAll(/^([0-9a-f-]{36}) ([0-9a-f-]{36})$/gm)].map(
    ([, id, locationId]) => ({ id: id!, locationId: locationId! }),
  );
  others = shops.map((s) => s.id);
  expect(others).toHaveLength(SMALL_SHOPS);
  const done = sql(shops.map((s) => seedSql(s, 3)).join("\n"));
  if (done.failed) throw new Error(done.failed);
}

/** As deleteTenant() does it, for shops with no members. */
function removeSmallShops() {
  if (others.length === 0) return;
  const ids = `(${others.map((id) => `'${id}'`).join(", ")})`;
  const done = sql(`
    begin;
    set local lock_timeout = '5s';
    set local session_replication_role = replica;
    delete from platform.audit_events where tenant_id in ${ids};
    set local session_replication_role = origin;
    delete from platform.tenants where id in ${ids};
    commit;`);
  if (done.failed) throw new Error(done.failed);
}

/** Every table the read uses, as autovacuum leaves them in a real database. */
function analyzeAll() {
  const done = sql(`
    analyze platform.tenants; analyze platform.memberships; analyze platform.locations;
    analyze platform.products; analyze platform.units; analyze platform.odometer_readings;
    analyze platform.service_tasks; analyze platform.service_schedules;
    analyze platform.maintenance_jobs; analyze platform.maintenance_job_tasks;
    analyze platform.unit_blocks; analyze platform.reservations;`);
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

/**
 * Every vehicle of the shop changed to 0 five days ago, as write_odometer()
 * leaves it: the 41 readings above superseded, the 0 a correction, six
 * readings since (the last is the vehicle's), and one of a past day typed late.
 */
const changedToZero = (t: TestTenant) => `
  set local session_replication_role = replica;
  create temp table s_new on commit drop as
    select u.id as unit_id, gen_random_uuid() as id
    from platform.units u where u.tenant_id = '${t.id}';
  insert into platform.odometer_readings (id, tenant_id, unit_id, km, source, at, is_correction)
    select id, '${t.id}', unit_id, 0, 'manual', now() - interval '5 days', true from s_new;
  update platform.odometer_readings r set superseded_by = n.id
    from s_new n where r.unit_id = n.unit_id and r.km > 0;
  insert into platform.odometer_readings (tenant_id, unit_id, km, source, at)
    select '${t.id}', unit_id, k * 120, 'manual', now() - interval '5 days' + k * interval '12 hours'
    from s_new cross join generate_series(1, 6) k order by k;
  insert into platform.odometer_readings (tenant_id, unit_id, km, source, at)
    select '${t.id}', unit_id, 400, 'manual', now() - interval '6 days' from s_new;
  update platform.units set current_odometer_km = 720 where tenant_id = '${t.id}';
  set local session_replication_role = origin;
  analyze platform.odometer_readings; analyze platform.units;`;

/** The rest of OLD_READINGS for every vehicle, one about every hour until now, 1 km apart. */
const manyReadings = (t: TestTenant) => {
  const more = OLD_READINGS - (JOBS + 1);
  return `
  begin;
  set local session_replication_role = replica;
  insert into platform.odometer_readings (tenant_id, unit_id, km, source, at)
    select '${t.id}', u.id, u.current_odometer_km + k, 'manual',
      now() - (${more} - k) * interval '55 minutes'
    from platform.units u cross join generate_series(1, ${more}) k
    where u.tenant_id = '${t.id}' order by k, u.id;
  update platform.units set current_odometer_km = current_odometer_km + ${more}
    where tenant_id = '${t.id}';
  commit;`;
};

/** One vehicle in ten corrected 100 km downwards, as write_odometer() leaves it. */
const oneInTenCorrected = (t: TestTenant) => `
  set local session_replication_role = replica;
  create temp table s_new on commit drop as
    select id as unit_id, gen_random_uuid() as id, current_odometer_km - 100 as km
    from (select u.*, row_number() over (order by u.plate) as n
      from platform.units u where u.tenant_id = '${t.id}') u
    where n % 10 = 0;
  insert into platform.odometer_readings (id, tenant_id, unit_id, km, source, at, is_correction)
    select id, '${t.id}', unit_id, km, 'manual', now(), true from s_new;
  update platform.odometer_readings r set superseded_by = n.id
    from s_new n where r.unit_id = n.unit_id and r.km > n.km;
  update platform.units u set current_odometer_km = n.km from s_new n where u.id = n.unit_id;
  set local session_replication_role = origin;
  analyze platform.odometer_readings; analyze platform.units;`;

const median = (xs: number[]) =>
  [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

/**
 * The whole shop's basis as its owner: CALLS_BEFORE calls, then 5 timed, on
 * one connection. Answers the 5 timings (ms), the answer's size in bytes and
 * how many vehicles and vehicle-task pairs it carries, and how many of those
 * count from a changed odometer. `first`: SQL run before, as the owner, and
 * undone with the transaction.
 */
function timed(t: TestTenant, first = "") {
  const claims = JSON.stringify({
    sub: t.members.owner.id,
    role: "authenticated",
  });
  const call = `platform.service_basis('${t.id}')`;
  const run = sql(
    [
      "begin;",
      first,
      `select set_config('request.jwt.claims', '${claims}', true);`,
      "set local role authenticated;",
      "set local statement_timeout = '8s';",
      `select 'shape ' || octet_length(b::text) || ' ' || jsonb_array_length(b -> 'units') || ' ' ||
         (select coalesce(sum(jsonb_array_length(u -> 'tasks')), 0) from jsonb_array_elements(b -> 'units') u)
         || ' ' || (b ->> 'ok') || ' ' ||
         (select count(*) from jsonb_array_elements(b -> 'units') u cross join jsonb_array_elements(u -> 'tasks') t
          where t -> 'counted_from' @> '{"km": 0, "odometer_changed": true}')
       from (select ${call} as b) x;`,
      ...Array.from({ length: CALLS_BEFORE }, () => `select length((${call})::text);`),
      "\\timing on",
      ...Array.from({ length: 5 }, () => `select length((${call})::text);`),
      "\\timing off",
      first ? "rollback;" : "commit;",
    ].join("\n"),
  );
  if (run.failed) throw new Error(run.failed);
  const times = [...run.out.matchAll(/Time: ([\d.]+) ms/g)].map((m) =>
    Number(m[1]),
  );
  expect(times).toHaveLength(5);
  const shape = /shape (\d+) (\d+) (\d+) (\w+) (\d+)/.exec(run.out);
  expect(shape, run.out).not.toBeNull();
  return {
    times,
    bytes: Number(shape![1]),
    units: Number(shape![2]),
    pairs: Number(shape![3]),
    ok: shape![4],
    changed: Number(shape![5]),
  };
}

function record(what: string, r: ReturnType<typeof timed>) {
  figures.push(
    `  ${what}: median ${median(r.times).toFixed(1)} ms (runs ${r.times.map((x) => x.toFixed(0)).join(", ")}); ${r.units} vehicles, ${r.pairs} pairs, ${r.bytes} bytes`,
  );
}

beforeAll(async () => {
  [small, large, old] = await Promise.all([
    createTenant("care-speed-150", BANGKOK_SHOP),
    createTenant("care-speed-2000", BANGKOK_SHOP),
    createTenant("care-speed-old", BANGKOK_SHOP),
  ]);
  const done = sql(
    [seedSql(small, 150), seedSql(large, 2000), seedSql(old, 150), manyReadings(old)].join("\n"),
  );
  if (done.failed) throw new Error(done.failed);
  addSmallShops();
  analyzeAll();
}, 300_000);

afterAll(async () => {
  console.log(
    `service_basis for a whole shop, median of 5 after ${CALLS_BEFORE} calls on one connection (asserted: 2,000 vehicles and 6 tasks under ${TARGET_MS} ms, ${CHANGED_TARGET_MS} with every odometer changed, 150 vehicles under ${SMALL_TARGET_MS} ms):\n` +
      figures.join("\n"),
  );
  // Kept for looking at query plans by hand: BASIS_SPEED_KEEP=1 (local only).
  if (!process.env.BASIS_SPEED_KEEP) {
    removeSmallShops();
    await Promise.all([deleteTenant(small), deleteTenant(large), deleteTenant(old)]);
  }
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

  it(`150 vehicles and 6 tasks: all 900 pairs, in under ${SMALL_TARGET_MS} ms`, () => {
    const r = timed(small);
    expect(r).toMatchObject({ ok: "true", units: 150, pairs: 900 });
    record("150 vehicles, 6 tasks", r);
    expect(median(r.times)).toBeLessThan(SMALL_TARGET_MS);
  });

  it(`2,000 vehicles and 6 tasks: every vehicle and all 12,000 pairs, in under ${TARGET_MS} ms`, () => {
    const r = timed(large);
    expect(r).toMatchObject({ ok: "true", units: 2000, pairs: 12000 });
    record("2,000 vehicles, 6 tasks", r);
    expect(median(r.times)).toBeLessThan(TARGET_MS);
  });

  it(`every odometer changed to 0, 150 vehicles: all 900 pairs count from the 0, in under ${SMALL_TARGET_MS} ms`, () => {
    const r = timed(small, changedToZero(small));
    record("150 vehicles, 6 tasks, every odometer changed", r);
    expect(r).toMatchObject({ ok: "true", units: 150, pairs: 900, changed: 900 });
    expect(median(r.times)).toBeLessThan(SMALL_TARGET_MS);
  });

  it(`every odometer changed to 0, 2,000 vehicles: all 12,000 pairs count from the 0, in under ${CHANGED_TARGET_MS} ms`, () => {
    const r = timed(large, changedToZero(large));
    record("2,000 vehicles, 6 tasks, every odometer changed", r);
    expect(r).toMatchObject({ ok: "true", units: 2000, pairs: 12000, changed: 12000 });
    expect(median(r.times)).toBeLessThan(CHANGED_TARGET_MS);
  });

  it(`150 vehicles with ${OLD_READINGS} readings each, nothing changed: all 900 pairs, in under ${SMALL_TARGET_MS} ms`, () => {
    expect(
      sql(`select count(*) || ' readings' from platform.odometer_readings where tenant_id = '${old.id}';`)
        .out,
    ).toBe(`${150 * OLD_READINGS} readings`);
    const r = timed(old);
    record(`150 vehicles, 6 tasks, ${OLD_READINGS} readings each`, r);
    expect(r).toMatchObject({ ok: "true", units: 150, pairs: 900 });
    expect(median(r.times)).toBeLessThan(SMALL_TARGET_MS);
  });

  it(`the same with one vehicle in ten once corrected: in under ${SMALL_TARGET_MS} ms`, () => {
    const r = timed(old, oneInTenCorrected(old));
    record(`150 vehicles, 6 tasks, ${OLD_READINGS} readings each, one in ten corrected`, r);
    expect(r).toMatchObject({ ok: "true", units: 150, pairs: 900 });
    expect(median(r.times)).toBeLessThan(SMALL_TARGET_MS);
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
