/**
 * Fleet care 5b PR 1: how long platform.open_jobs() takes (migration
 * 20270101002500_platform_job_functions; issue 337).
 *
 * One shop of 2,000 vehicles with 80,000 done jobs and 500 open ones, every
 * second open job with a hold, written straight into the tables by SQL (the
 * row triggers off for the load), beside 60 small shops of 3 vehicles, all
 * tables analyzed. Postgres may keep one general plan for a connection after
 * five calls, made for the average shop and any list of vehicles
 * (service-basis-speed.test.ts has the story), so the read is called 10
 * times and then timed 5 times on ONE connection, for the whole shop and for
 * 20 named vehicles, as the shop's owner.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import { asOwner, BANGKOK_SHOP } from "./fleet-care";

const SHOP_MS = 100;
const LIST_MS = 50;
const CALLS_BEFORE = 10;
const SMALL_SHOPS = 60;

let large: TestTenant;
let others: string[] = [];
const figures: string[] = [];

/** `vehicles` vehicles, 40 done jobs each, and `open` open jobs. */
const seedSql = (
  t: Pick<TestTenant, "id" | "locationId">,
  vehicles: number,
  open: number,
) => `
  begin;
  set local session_replication_role = replica;
  create temp table s_tasks on commit drop as
    select id, position as n from platform.service_tasks where tenant_id = '${t.id}';
  create temp table s_product on commit drop as select gen_random_uuid() as id;
  insert into platform.products (id, tenant_id, name, vehicle_type, type)
    select id, '${t.id}', 'Jobs scooter', 'motorbike', 'vehicle' from s_product;
  create temp table s_units on commit drop as
    select gen_random_uuid() as id, g as n from generate_series(0, ${vehicles - 1}) g;
  insert into platform.units (id, tenant_id, product_id, location_id, plate, product_type, status)
    select u.id, '${t.id}', p.id, '${t.locationId}', 'JOBS ' || lpad(u.n::text, 5, '0'), 'vehicle', 'active'
    from s_units u cross join s_product p;
  create temp table s_jobs on commit drop as
    select gen_random_uuid() as id, u.id as unit_id, k, k > 40 as is_open,
      case when k > 40 and u.n % 2 = 0 then gen_random_uuid() end as block_id
    from s_units u cross join generate_series(1, 41) k
    where k <= 40 or u.n < ${open};
  insert into platform.unit_blocks (id, tenant_id, unit_id, kind, period)
    select block_id, '${t.id}', unit_id, 'downtime', tstzrange(now() - interval '1 day', null, '[)')
    from s_jobs where block_id is not null;
  insert into platform.maintenance_jobs (
      id, tenant_id, unit_id, status, opened_at, done_on, closed_at, odometer_km, block_id)
    select id, '${t.id}', unit_id, case when is_open then 'open' else 'done' end,
      now() - interval '1 day' * (41 - k),
      case when not is_open then current_date - 1 end, case when not is_open then now() end,
      case when not is_open then k end, block_id
    from s_jobs;
  insert into platform.maintenance_job_tasks (tenant_id, job_id, unit_id, task_id)
    select '${t.id}', j.id, j.unit_id, s.id
    from s_jobs j join s_tasks s on s.n in (1 + j.k % 4, 5);
  commit;`;

function analyzeAll() {
  asOwner(`
    analyze platform.tenants; analyze platform.memberships; analyze platform.units;
    analyze platform.unit_blocks; analyze platform.service_tasks;
    analyze platform.maintenance_jobs; analyze platform.maintenance_job_tasks;`);
}

beforeAll(async () => {
  large = await createTenant("open-jobs-speed", BANGKOK_SHOP);
  const made = asOwner(`
    with shops as (
      insert into platform.tenants (name, slug, country, currency, locale)
      select 'Small shop ' || g, 'jobs-speed-small-' || g || '-' || substr(gen_random_uuid()::text, 1, 8),
        'TH', 'THB', 'th-TH'
      from generate_series(1, ${SMALL_SHOPS}) g
      returning id
    )
    insert into platform.locations (tenant_id, name, timezone, is_default)
    select id, 'Shop', 'Asia/Bangkok', true from shops
    returning tenant_id || ' ' || id;`);
  const shops = [...made.matchAll(/^([0-9a-f-]{36}) ([0-9a-f-]{36})$/gm)].map(
    ([, id, locationId]) => ({ id: id!, locationId: locationId! }),
  );
  others = shops.map((s) => s.id);
  expect(others).toHaveLength(SMALL_SHOPS);
  asOwner(
    [seedSql(large, 2000, 500), ...shops.map((s) => seedSql(s, 3, 1))].join(
      "\n",
    ),
  );
  analyzeAll();
}, 300_000);

afterAll(async () => {
  console.log(
    `open_jobs, median of 5 after ${CALLS_BEFORE} calls on one connection (asserted: the shop under ${SHOP_MS} ms, 20 vehicles under ${LIST_MS} ms):\n${figures.join("\n")}`,
  );
  if (others.length > 0) {
    const ids = `(${others.map((id) => `'${id}'`).join(", ")})`;
    asOwner(`
      begin;
      set local lock_timeout = '5s';
      set local session_replication_role = replica;
      delete from platform.audit_events where tenant_id in ${ids};
      set local session_replication_role = origin;
      delete from platform.tenants where id in ${ids};
      commit;`);
  }
  await deleteTenant(large);
}, 300_000);

const median = (xs: number[]) =>
  [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

function timed(what: string, units: string, jobs: number) {
  const claims = JSON.stringify({
    sub: large.members.owner.id,
    role: "authenticated",
  });
  const call = `platform.open_jobs('${large.id}', (select u from picked))`;
  const run = sql(
    [
      `create temp table picked as select ${units} as u;`,
      "grant select on picked to authenticated;",
      "begin;",
      `select set_config('request.jwt.claims', '${claims}', true);`,
      "set local role authenticated;",
      "set local statement_timeout = '8s';",
      `select 'shape ' || jsonb_array_length(${call} -> 'jobs');`,
      ...Array.from(
        { length: CALLS_BEFORE },
        () => `select length((${call})::text);`,
      ),
      "\\timing on",
      ...Array.from({ length: 5 }, () => `select length((${call})::text);`),
      "\\timing off",
      "commit;",
    ].join("\n"),
  );
  if (run.failed) throw new Error(run.failed);
  expect(run.out).toContain(`shape ${jobs}`);
  const times = [...run.out.matchAll(/Time: ([\d.]+) ms/g)].map((m) =>
    Number(m[1]),
  );
  expect(times).toHaveLength(5);
  figures.push(
    `  ${what}: median ${median(times).toFixed(1)} ms (runs ${times.map((x) => x.toFixed(1)).join(", ")}); ${jobs} jobs`,
  );
  return median(times);
}

describe("open_jobs() beside 60 small shops", () => {
  it("the seeded shop is what the figures are about", () => {
    expect(
      sql(`
        select (select count(*) from platform.units where tenant_id = '${large.id}') || ' vehicles, '
          || count(*) filter (where status = 'done') || ' done, '
          || count(*) filter (where status = 'open') || ' open, '
          || count(block_id) || ' held'
        from platform.maintenance_jobs where tenant_id = '${large.id}';`).out,
    ).toBe("2000 vehicles, 80000 done, 500 open, 250 held");
  });

  it(`the whole shop, 500 open jobs, in under ${SHOP_MS} ms`, () => {
    expect(timed("the shop", "null::uuid[]", 500)).toBeLessThan(SHOP_MS);
  });

  it(`20 named vehicles in under ${LIST_MS} ms`, () => {
    expect(
      timed(
        "20 vehicles",
        `(select array_agg(id) from (select id from platform.units where tenant_id = '${large.id}' order by plate limit 20) x)`,
        20,
      ),
    ).toBeLessThan(LIST_MS);
  });
});
