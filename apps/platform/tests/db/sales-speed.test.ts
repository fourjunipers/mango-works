/**
 * The sales reports stay fast on two full years of one shop
 * (migration 20270101003000_platform_sales_moves; the plan's section 5).
 *
 * The shop, written by hand as the database's owner with the triggers off:
 *  - 50,000 payments from 1 Jan 2025 to 31 Dec 2026, 25,000 a year, November
 *    to March twice as many a month as the others (about 2,940 : 1,470);
 *    2,000 of them are deposits kept;
 *  - 5,000 refunds and 15,000 deposit rows (7,000 taken, 6,000 given back,
 *    2,000 captures), spread the same way: 70,000 rows on 35,000 orders;
 *  - three locations in two time zones: the default (orders with no rental),
 *    one more in Bangkok and one in Tokyo (orders with a rental there);
 *  - 60 small shops beside it, so a plan made for the average shop is wrong
 *    for this one.
 * "This year" is 2026 read as on 31 December, so it and the year before are
 * all 70,000 rows. Ten calls on the one connection before the timed ones,
 * then the median of five, as Postgres chooses its plans and with the
 * general plan forced.
 *
 * The limits are the plan's: do not raise them; a miss is reported with the
 * figures, and the plan names what comes next.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { addLocation, byHand, movesCall, salesShop } from "./sales";

const tag = Math.random().toString(36).slice(2, 8);
const ORDERS = 35_000;
const PAYMENTS = 50_000;
const ROWS = 70_000;
const SMALL_SHOPS = 60;
const CALLS_BEFORE = 10;
const RUNS = 5;
const MONTH_LIMIT_MS = 150;
const YEAR_LIMIT_MS = 500;

let shop: TestTenant;
let small: string[] = [];
let setUpSeconds = 0;
let indexMs = 0;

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

beforeAll(async () => {
  shop = await salesShop("sales-speed");
  const started = Date.now();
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
    insert into platform.payments (id, tenant_id, order_id, kind, method, amount, currency, source, received_at)
    select d.id, ${t}, d.order_id, 'deposit_in', 'cash', 300000, 'THB', 'system', ${when("d.g", 7000)} from d;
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
  small = sqlValue(`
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
  // What the migration's lock costs on a ledger of this size: the build.
  indexMs = Number(
    sqlValue(`
      begin;
      drop index platform.payments_received_idx;
      select clock_timestamp() as t0 \\gset
      create index payments_received_idx on platform.payments (tenant_id, received_at, id);
      select round(extract(epoch from (clock_timestamp() - :'t0'::timestamptz)) * 1000);
      rollback;`)
      .split("\n")
      .find((line) => /^\d+$/.test(line)),
  );
  setUpSeconds = (Date.now() - started) / 1000;
}, 600_000);

afterAll(async () => {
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
}, 600_000);

type Mode = "auto" | "force_generic_plan";

/**
 * Every query on one connection: CALLS_BEFORE of each before its RUNS timed
 * ones. Each query gives one text, its answer.
 */
function measured(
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

const YEAR = ["2026-01-01", "2026-12-31", "2025-01-01", "2025-12-31"] as const;
const MONTH = ["2026-12-01", "2026-12-31", "2026-11-01", "2026-11-30"] as const;
type Dates = readonly [string, string, string, string];

describe("sales_moves() on 70,000 ledger rows of one shop, among 60 small ones", () => {
  /** Both periods, added up by day as a summary would. */
  const both = ([from, to, before, until]: Dates) => `
    select sum(n) || ' ' || sum(s) || ' ' || sum(v) from (
      select count(*) as n, sum(m.sales) as s, sum(m.vat) as v from ${movesCall(shop.id, from, to)} m group by m.day
      union all
      select count(*), sum(m.sales), sum(m.vat) from ${movesCall(shop.id, before, until)} m group by m.day) x`;

  it.each(["auto", "force_generic_plan"] as const)(
    `%s: a year and the year before under ${YEAR_LIMIT_MS} ms, a month and the month before under ${MONTH_LIMIT_MS} ms`,
    (mode) => {
      const year = measured(
        "sales_moves(), a year and the year before",
        mode,
        both(YEAR),
      );
      const month = measured(
        "sales_moves(), a month and the month before",
        mode,
        both(MONTH),
      );
      console.log(
        `sales speed: set-up ${setUpSeconds.toFixed(1)} s; the index built in ${indexMs} ms`,
      );
      // 50,000 payments less 5,000 refunds, of 1,070.00 with 70.00 of VAT.
      expect(year.answer).toBe(`${ROWS} ${45_000 * 107_000} ${45_000 * 7_000}`);
      expect(year.median).toBeLessThan(YEAR_LIMIT_MS);
      expect(month.median).toBeLessThan(MONTH_LIMIT_MS);
    },
    120_000,
  );
});

describe("the place and the day on that shop", () => {
  // The migration writes the date's expression in instead of calling
  // cash_business_date() once a row: the plan asks for this when it does.
  it("all 70,000 rows have cash_location()'s place and cash_business_date()'s day", () => {
    expect(
      sqlValue(`
        with places as materialized (
          select o.id, platform_private.cash_location(o.tenant_id, o.id) as place
          from platform.orders o where o.tenant_id = '${shop.id}'
        )
        select count(*) || ' ' || count(distinct m.location_id) || ' ' || count(*) filter (where
          m.location_id is distinct from p.place
          or m.day is distinct from platform_private.cash_business_date(m.at, l.timezone))
        from ${movesCall(shop.id)} m
        left join places p on p.id = m.order_id
        left join platform.locations l on l.id = p.place;`),
    ).toBe(`${ROWS} 3 0`);
  }, 120_000);
});

describe("sales_summary() on that shop", () => {
  const call = ([from, to, before, until]: Dates, more = "") => `
    select (s -> 'totals' ->> 'rows')::int + (s -> 'compare' ->> 'rows')::int || ' '
      || (s -> 'totals' ->> 'sales')::bigint + (s -> 'compare' ->> 'sales')::bigint || ' '
      || (s -> 'totals' ->> 'vat')::bigint + (s -> 'compare' ->> 'vat')::bigint
    from platform.sales_summary('${shop.id}', '{"from":"${from}","to":"${to}","compare_from":"${before}","compare_to":"${until}"${more}}') s`;

  it.each(["auto", "force_generic_plan"] as const)(
    `%s: a year and the year before under ${YEAR_LIMIT_MS} ms, a month and the month before under ${MONTH_LIMIT_MS} ms, whole and by location`,
    (mode) => {
      const place = `,"location_id":"${shop.locationId}"`;
      const year = measured("sales_summary(), a year", mode, call(YEAR));
      const yearHere = measured(
        "sales_summary(), a year, one location",
        mode,
        call(YEAR, place),
      );
      const month = measured("sales_summary(), a month", mode, call(MONTH));
      expect(year.answer).toBe(`${ROWS} ${45_000 * 107_000} ${45_000 * 7_000}`);
      expect(year.median).toBeLessThan(YEAR_LIMIT_MS);
      expect(yearHere.median).toBeLessThan(YEAR_LIMIT_MS);
      expect(month.median).toBeLessThan(MONTH_LIMIT_MS);
    },
    120_000,
  );
});
