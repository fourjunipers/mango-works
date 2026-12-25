/**
 * The shop of the sales reports' speed tests (sales-speed.test.ts, whose head
 * says what is in it, and sales-speed-lists.test.ts), and how they measure.
 */
import { expect } from "vitest";
import { deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { addLocation, byHand, salesShop } from "./sales";

const tag = Math.random().toString(36).slice(2, 8);
export const ORDERS = 35_000;
const PAYMENTS = 50_000;
export const ROWS = 70_000;
const SMALL_SHOPS = 60;
const CALLS_BEFORE = 10;
const RUNS = 5;
export const MONTH_LIMIT_MS = 150;
export const YEAR_LIMIT_MS = 500;

/**
 * The time of row g of n: half in each year, and within a year by 17 equal
 * parts, two for each month from November to March. 03:00 to 12:59 UTC, so
 * no row is on another date at any of the shop's locations.
 */
const when = (g: string, n: number) => `(
  make_timestamptz(2025 + (${g} % 2)::int,
    (array[1,1,2,2,3,3,4,5,6,7,8,9,10,11,11,12,12])[1 + (((${g} / 2) * 17) / ${n / 2})::int],
    1 + (${g} % 28)::int, 3 + (${g} % 10)::int, (${g} % 60)::int, 0, 'UTC'))`;
const VAT = `'[{"rate_bp": 700, "gross": "107000", "net": "100000", "vat": "7000"}]'::jsonb`;

/** Makes the shop and the small ones beside it, and analyzes the tables. */
export async function bigShop(
  label: string,
): Promise<{ shop: TestTenant; small: string[] }> {
  const shop = await salesShop(label);
  const second = addLocation(shop, "Second", "Asia/Bangkok");
  const tokyo = addLocation(shop, "Tokyo", "Asia/Tokyo");
  const t = `'${shop.id}'::uuid`;
  byHand(`
    create temporary table o on commit drop as
      select g as n, gen_random_uuid() as id from generate_series(0, ${ORDERS - 1}) g;
    insert into platform.orders (id, tenant_id, number, code, status, channel, mode, currency)
    select o.id, ${t}, 1 + o.n,
      (select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + ((o.n >> (5 * k)) & 31), 1), '' order by k)
       from generate_series(0, 5) k),
      'booked', 'walk_in', 'staff', 'THB'
    from o;
    insert into platform.rentals (tenant_id, order_id, product_id, product_type, location_id,
      quantity, starts_at, ends_at, status, position)
    select ${t}, o.id, gen_random_uuid(), 'vehicle',
      case when (o.n + p) % 3 = 1 then '${second}'::uuid else '${tokyo}'::uuid end, 1,
      '2025-01-01T03:00:00Z', '2025-01-02T03:00:00Z', 'booked', p
    from o, generate_series(0, 1) p
    where o.n % 3 > 0 and (p = 0 or o.n % 10 = 0);
    create temporary table d on commit drop as
      select g, gen_random_uuid() as id, gen_random_uuid() as capture, o.id as order_id
      from generate_series(0, 6999) g join o on o.n = g * 5;
    insert into platform.payments (id, tenant_id, order_id, kind, method, amount, currency, source, received_at, deposit_covers)
    select d.id, ${t}, d.order_id, 'deposit_in', 'cash', 300000, 'THB', 'system', ${when("d.g", 7000)}, 300000 from d;
    insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, deposit_source_id, received_at)
    select ${t}, d.order_id, 'deposit_out', 'cash', 180000, 'THB', 'system', d.id, ${when("d.g", 6000)}
    from d where d.g < 6000;
    insert into platform.payments (id, tenant_id, order_id, kind, amount, currency, source, deposit_source_id, received_at)
    select d.capture, ${t}, d.order_id, 'deposit_capture', 107000, 'THB', 'system', d.id, ${when("d.g", 2000)}
    from d where d.g < 2000;
    insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, capture_id, received_at, rate_groups)
    select ${t}, d.order_id, 'payment', 'deposit', 107000, 'THB', 'system', d.capture, ${when("d.g", 2000)}, ${VAT}
    from d where d.g < 2000;
    create temporary table p on commit drop as
      select g, gen_random_uuid() as id, o.id as order_id
      from generate_series(0, ${PAYMENTS - 2000 - 1}) g join o on o.n = g % ${ORDERS};
    insert into platform.payments (id, tenant_id, order_id, kind, method, amount, currency, source, received_at, rate_groups)
    select p.id, ${t}, p.order_id, 'payment',
      (array['cash','cash','transfer','card','promptpay'])[1 + p.g % 5], 107000, 'THB', 'system',
      ${when("p.g", PAYMENTS - 2000)}, ${VAT}
    from p;
    insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, refunds_payment_id, received_at, rate_groups)
    select ${t}, p.order_id, 'refund', 'cash', 107000, 'THB', 'system', p.id, ${when("p.g", 5000)}, ${VAT}
    from p where p.g < 5000;`);
  const small = sqlValue(`
    with made as (
      insert into platform.tenants (name, slug, country, currency, locale)
      select 'Small shop ' || g, 'sales-speed-small-' || g || '-${tag}', 'TH', 'THB', 'th-TH'
      from generate_series(1, ${SMALL_SHOPS}) g returning id
    )
    insert into platform.locations (tenant_id, name, timezone, is_default)
    select id, 'Shop', 'Asia/Bangkok', true from made returning tenant_id;`)
    .split("\n")
    .filter((line) => /^[0-9a-f-]{36}$/.test(line));
  expect(small).toHaveLength(SMALL_SHOPS);
  byHand(`
    insert into platform.orders (tenant_id, number, code, status, channel, mode, currency)
    select s.id, g, 'SMALL' || (g + 1), 'booked', 'walk_in', 'staff', 'THB'
    from unnest(array[${small.map((id) => `'${id}'`).join(", ")}]::uuid[]) s(id), generate_series(1, 6) g;
    insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, received_at, rate_groups)
    select o.tenant_id, o.id, 'payment', 'cash', 107000, 'THB', 'system', ${when("n", 6)}, ${VAT}
    from platform.orders o, generate_series(0, 5) n
    where o.tenant_id = any (array[${small.map((id) => `'${id}'`).join(", ")}]::uuid[]);`);
  sqlValue(
    ["tenants", "memberships", "locations", "orders", "rentals", "payments"]
      .map((table) => `analyze platform.${table};`)
      .join("\n"),
  );
  return { shop, small };
}

export async function dropBigShop(
  shop: TestTenant,
  small: string[],
): Promise<void> {
  if (small.length > 0) {
    const ids = `(${small.map((id) => `'${id}'`).join(", ")})`;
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
  await deleteTenant(shop);
}

export type Mode = "auto" | "force_generic_plan";

/**
 * Every query on one connection: CALLS_BEFORE of each before its RUNS timed
 * ones. Each query gives one text, its answer.
 */
export function measuredIn(
  shop: TestTenant,
  name: string,
  mode: Mode,
  query: string,
): { median: number; answer: string } {
  const once = `
    select 'ms ' || round(extract(epoch from (clock_timestamp() - a.t0)) * 1000, 1) || ' ' || b.answer
    from (select clock_timestamp() as t0 offset 0) a,
      lateral (select q.answer from (${query}) q(answer) where a.t0 is not null offset 0) b;`;
  const out = sqlValue(
    [
      `set plan_cache_mode = ${mode};`,
      `select set_config('request.jwt.claims', '{"sub":"${shop.members.owner.id}","role":"authenticated"}', false);`,
      ...Array.from({ length: CALLS_BEFORE + RUNS }, () => once),
    ].join("\n"),
  )
    .split("\n")
    .filter((line) => line.startsWith("ms "))
    .slice(CALLS_BEFORE)
    .map((line) => /^ms (\S+) (.*)$/.exec(line)!);
  const ms = out.map((m) => Number(m[1])).sort((a, b) => a - b);
  const median = ms[Math.floor(RUNS / 2)];
  console.log(
    `sales speed, ${mode}, ${name}: ${median} ms ${JSON.stringify(ms)}`,
  );
  return { median, answer: out[0][2] };
}
