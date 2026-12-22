/**
 * Cash close 1: platform_private.cash_moves() stays fast as a shop's cash
 * history grows (migration 20270101001500_platform_cash_close_tables).
 *
 * The close's preview will run it on every Dashboard load, asking only for
 * what no live close has counted. So the work must follow the uncounted
 * rows, not the shop's whole history: the counted filter and the `since`
 * bound are applied before an order's location is looked up, and the
 * locations are looked up in one step, by cash_location()'s rule (compared
 * below for every order).
 *
 * Cash close 2: the preview itself (cash_close_preview()), on that same shop
 * with 20,003 transfer payments beside the cash, for A and for B: under
 * 250 ms each. It runs on a fixed day (cash-clock.ts), 16 March 2035, the
 * day after the last cash. Beside it, 60 small shops, every table the preview
 * reads analyzed, and ten calls on the one connection before the timed ones:
 * after five Postgres may keep one general plan, made for the AVERAGE shop,
 * and among many small shops that is the wrong plan for a large one (the
 * care read's lesson, 20270101001550).
 *
 * Cash collected (*_platform_cash_collected): both again, last, and
 * close_cash() with them, on that same shop with 20,000 collections beside
 * the 40,003 payments: 10,000 at A, all but the last 50 counted by the closes
 * of their days, and 10,000 at B, none counted; two in each small shop. Each
 * after ten calls on the one connection, as Postgres chooses its plans and
 * with the general plan forced.
 *
 * Its own shop, written by hand as the database's owner, in two locations:
 *  - A, the default location, closes daily: 10,000 orders with no rental and
 *    20,000 cash payments, each day's counted by that day's close, all but
 *    the last 50.
 *  - B has never closed: 10,000 orders, each with a rental there and one cash
 *    payment, none counted. They are uncounted rows of the SHOP, so asking
 *    for A must look every one of their locations up and drop them.
 *  - Three orders with several rentals: first at B then A, first at A then B,
 *    and two at one position (the smaller id is B's).
 * Every payment is dated in March 2035 (ahead of when it is written for as
 * long as this runs, so each row's entered_at is its own time and the `since`
 * bound means the same on any day). The limit below is the coordinator's
 * (22 Dec 2026): do not raise it; a miss is reported with the figures.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeRequest, onFixedDay } from "./cash-clock";
import {
  createTenant,
  deleteTenant,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { vehicle } from "./order-status";

let shop: TestTenant;
/** Location B. A is the shop's own, shop.locationId. */
let kiosk: string;
let setUpSeconds = 0;
const tag = Math.random().toString(36).slice(2, 8);

const ORDERS = 10_000;
const PAYMENTS = 2 * ORDERS;
const UNCOUNTED = 50;
/** Of the three orders with several rentals, one is A's. */
const A_UNCOUNTED = UNCOUNTED + 1;
const LIMIT_MS = 150;
const RUNS = 5;
/** Orders' numbers: A's from 1, B's from ORDERS + 1, then the three. */
const BASE = 2_000_000_000;
const SEVERAL = 2 * ORDERS;

/**
 * What the Dashboard's preview and the close itself pass as the `since`
 * bound: safely before A's first close's day (1 Mar 2035).
 */
const START = "timestamptz '2035-02-27T00:00:00Z'";
/** The first of A's 50: payment number PAYMENTS - UNCOUNTED, by the minute. */
const RECENT = `timestamptz '2035-03-01T00:00:00Z' + make_interval(mins => ${PAYMENTS - UNCOUNTED + 2})`;

beforeAll(async () => {
  shop = await createTenant(`cash-speed-${tag}`, {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  const bike = await vehicle(shop);
  const started = Date.now();
  kiosk = sqlValue(
    `insert into platform.locations (tenant_id, name, timezone)
     values ('${shop.id}', 'Kiosk', 'Asia/Bangkok') returning id;`,
  ).split("\n")[0];
  const rental = (
    order: string,
    location: string,
    position: string,
    id = "gen_random_uuid()",
  ) =>
    `select ${id}, '${shop.id}'::uuid, ${order}, '${bike.id}'::uuid, 'vehicle', ${location}::uuid, 1,
       timestamptz '2035-03-01T03:00:00Z', timestamptz '2035-03-02T03:00:00Z', 'booked', ${position}`;
  const A = `'${shop.locationId}'`;
  const B = `'${kiosk}'`;
  // Each big table is analyzed before the next is filled from it: on a fresh
  // database the foreign keys' and triggers' plans would otherwise be made
  // for empty tables (64 s instead of seconds).
  sqlValue(`
    begin;
    -- Orders: a code of six letters from the order's number, a number of
    -- its own.
    insert into platform.orders (tenant_id, number, code, status, channel, mode, currency)
    select '${shop.id}', ${BASE} + g,
      (select string_agg(
         substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + ((g >> (5 * k)) & 31), 1), ''
         order by k)
       from generate_series(0, 5) k),
      'booked', 'walk_in', 'staff', '${shop.currency}'
    from generate_series(1, ${SEVERAL + 3}) g;
    analyze platform.orders;
    insert into platform.rentals (
      id, tenant_id, order_id, product_id, product_type, location_id, quantity,
      starts_at, ends_at, status, position)
    ${rental("o.id", B, "0")}
    from platform.orders o
    where o.tenant_id = '${shop.id}'
      and o.number between ${BASE + ORDERS + 1} and ${BASE + 2 * ORDERS}
    union all
    ${rental("o.id", `case when (o.number - ${BASE + SEVERAL} + n.position) % 2 = 1 then ${B} else ${A} end`, "n.position")}
    from platform.orders o, generate_series(0, 1) n(position)
    where o.tenant_id = '${shop.id}' and o.number in (${BASE + SEVERAL + 1}, ${BASE + SEVERAL + 2});
    insert into platform.rentals (
      id, tenant_id, order_id, product_id, product_type, location_id, quantity,
      starts_at, ends_at, status, position)
    ${rental("o.id", "x.location", "0", "x.id")}
    from platform.orders o,
      (select gen_random_uuid() as one, gen_random_uuid() as two offset 0) u,
      lateral (values (least(u.one, u.two), ${B}), (greatest(u.one, u.two), ${A})) x(id, location)
    where o.tenant_id = '${shop.id}' and o.number = ${BASE + SEVERAL + 3};
    analyze platform.rentals;
    -- A: two cash payments an order, a minute apart from 1 Mar 2035.
    -- B: one an order over the same days. The three: at the end of them.
    insert into platform.payments (
      tenant_id, order_id, kind, method, amount, currency, source, received_at)
    select '${shop.id}', o.id, 'payment', 'cash', 10000, '${shop.currency}', 'system',
      timestamptz '2035-03-01T00:00:00Z' + make_interval(mins => case
        when o.number <= ${BASE + ORDERS} then 2 * (o.number - ${BASE}) + n
        when o.number <= ${BASE + SEVERAL} then 2 * (o.number - ${BASE + ORDERS})
        else ${PAYMENTS} end::int)
    from platform.orders o, generate_series(0, 1) n
    where o.tenant_id = '${shop.id}' and (n = 0 or o.number <= ${BASE + ORDERS});
    analyze platform.payments;
    -- What A's closes counted: all its payments but the last ${UNCOUNTED}.
    create temporary table counted on commit drop as
    select p.id, p.amount, (p.received_at at time zone 'Asia/Bangkok')::date as day
    from platform.payments p
    join platform.orders o on o.id = p.order_id
    where p.tenant_id = '${shop.id}' and o.number <= ${BASE + ORDERS}
    order by p.received_at
    limit ${PAYMENTS - UNCOUNTED};
    -- One close a day, its cash taken out, so the next float is 0.
    insert into platform.cash_closes (
      tenant_id, location_id, business_date, timezone, currency, opening_float,
      cash_in, cash_refunds, cash_paid_out, deposit_cash_in, deposit_cash_out,
      expected_cash, counted_cash, difference, cash_removed, closed_by, at, idempotency_key)
    select '${shop.id}', ${A}, c.day, 'Asia/Bangkok', '${shop.currency}', 0,
      sum(c.amount), 0, 0, 0, 0, sum(c.amount), sum(c.amount), 0, sum(c.amount),
      '${shop.members.owner.id}', (c.day + time '23:59') at time zone 'Asia/Bangkok',
      gen_random_uuid()
    from counted c group by c.day;
    analyze platform.cash_closes;
    insert into platform.cash_close_items (
      tenant_id, close_id, payment_id, business_date, bucket, amount, late)
    select '${shop.id}', k.id, c.id, c.day, 'cash_in', c.amount, false
    from counted c
    join platform.cash_closes k on k.tenant_id = '${shop.id}' and k.business_date = c.day;
    commit;
    analyze platform.cash_close_items;
  `);
  setUpSeconds = (Date.now() - started) / 1000;
}, 600_000);

afterAll(async () => {
  removeSmallShops();
  await deleteTenant(shop);
}, 600_000);

const SMALL_SHOPS = 60;
/** The small shops' ids, made and removed by SQL: nobody signs in to them. */
let others: string[] = [];

/**
 * SMALL_SHOPS shops, each with one location, 6 orders (half with a rental),
 * 12 cash payments, 6 transfers, 2 expenses, and one close that counted 10 of
 * the payments and one of the expenses. Written with the triggers and foreign
 * keys off, so the rentals name no real product.
 */
function addSmallShops() {
  others = sqlValue(`
    with made as (
      insert into platform.tenants (name, slug, country, currency, locale)
      select 'Small shop ' || g, 'cash-speed-small-' || g || '-${tag}', 'TH', '${shop.currency}', 'th-TH'
      from generate_series(1, ${SMALL_SHOPS}) g
      returning id
    )
    insert into platform.locations (tenant_id, name, timezone, is_default)
    select id, 'Shop', 'Asia/Bangkok', true from made
    returning tenant_id;`)
    .split("\n")
    .filter((line) => /^[0-9a-f-]{36}$/.test(line));
  expect(others).toHaveLength(SMALL_SHOPS);
  const owner = `'${shop.members.owner.id}'::uuid`;
  sqlValue(`
    begin;
    set local session_replication_role = replica;
    create temporary table small on commit drop as
    select tenant_id as id, id as location, gen_random_uuid() as close
    from platform.locations where tenant_id in (${others.map((id) => `'${id}'`).join(", ")});
    insert into platform.orders (tenant_id, number, code, status, channel, mode, currency)
    select s.id, g, 'SMALL' || (g + 1), 'booked', 'walk_in', 'staff', '${shop.currency}'
    from small s, generate_series(1, 6) g;
    insert into platform.rentals (
      tenant_id, order_id, product_id, product_type, location_id, quantity,
      starts_at, ends_at, status, position)
    select s.id, o.id, gen_random_uuid(), 'vehicle', s.location, 1,
      timestamptz '2035-03-01T03:00:00Z', timestamptz '2035-03-02T03:00:00Z', 'booked', 0
    from small s join platform.orders o on o.tenant_id = s.id and o.number <= 3;
    insert into platform.payments (
      tenant_id, order_id, kind, method, amount, currency, source, received_at)
    select s.id, o.id, 'payment', case when n = 2 then 'transfer' else 'cash' end, 10000,
      '${shop.currency}', 'system', timestamptz '2035-03-14T03:00:00Z' + make_interval(hours => (6 * o.number + n)::int)
    from small s join platform.orders o on o.tenant_id = s.id, generate_series(0, 2) n;
    insert into platform.cash_expenses (
      tenant_id, location_id, business_date, amount, currency, category, description,
      paid_by, recorded_by, at, idempotency_key)
    select s.id, s.location, date '2035-03-14' + g, 5000, '${shop.currency}', 'fuel', 'Fuel',
      ${owner}, ${owner}, timestamptz '2035-03-14T05:00:00Z' + make_interval(days => g), gen_random_uuid()
    from small s, generate_series(0, 1) g;
    insert into platform.cash_closes (
      id, tenant_id, location_id, business_date, timezone, currency, opening_float,
      cash_in, cash_refunds, cash_paid_out, deposit_cash_in, deposit_cash_out,
      expected_cash, counted_cash, difference, cash_removed, closed_by, at, idempotency_key)
    select close, id, location, '2035-03-15', 'Asia/Bangkok', '${shop.currency}', 0,
      100000, 0, 5000, 0, 0, 95000, 95000, 0, 95000, ${owner}, '2035-03-15T16:00:00Z', gen_random_uuid()
    from small;
    insert into platform.cash_close_items (
      tenant_id, close_id, payment_id, business_date, bucket, amount, late)
    select p.tenant_id, p.close, p.id, '2035-03-15', 'cash_in', p.amount, false
    from (
      select p.*, s.close, row_number() over (partition by p.tenant_id order by p.received_at, p.id) as n
      from small s join platform.payments p on p.tenant_id = s.id and p.method = 'cash') p
    where p.n <= 10;
    insert into platform.cash_close_items (
      tenant_id, close_id, expense_id, business_date, bucket, amount, late)
    select s.id, s.close, e.id, e.business_date, 'cash_paid_out', -e.amount, false
    from small s join platform.cash_expenses e on e.tenant_id = s.id and e.business_date = '2035-03-14';
    commit;`);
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

/** Every table the preview reads, as autovacuum leaves them. */
const ANALYZE = [
  "tenants",
  "memberships",
  "locations",
  "orders",
  "rentals",
  "payments",
  "cash_expenses",
  "cash_closes",
  "cash_close_items",
]
  .map((table) => `analyze platform.${table};`)
  .join("\n");

/** One call: [rows, milliseconds], timed inside the database. */
function timed(uncounted: boolean, since: string): [number, number] {
  const out = sqlValue(`
    select b.n || ' ' || round(extract(epoch from (clock_timestamp() - a.t0)) * 1000, 1)
    from (select clock_timestamp() as t0 offset 0) a,
      lateral (
        select count(*) as n
        from platform_private.cash_moves('${shop.id}', '${shop.locationId}', ${uncounted}, ${since})
        where a.t0 is not null
      ) b;`);
  const [rows, ms] = out.split(" ").map(Number);
  return [rows, ms];
}

/** The median of RUNS calls after one to warm up. */
function measured(uncounted: boolean, since: string) {
  timed(uncounted, since);
  const runs = Array.from({ length: RUNS }, () => timed(uncounted, since));
  const ms = runs.map(([, m]) => m).sort((x, y) => x - y);
  return { rows: runs[0][0], median: ms[Math.floor(RUNS / 2)], ms };
}

describe("cash_moves() for a location that closes daily, beside one that never has: 40,000 rows' worth of shop, 51 of them wanted", () => {
  it(`asked as the Dashboard and the close ask, it answers A's uncounted rows in under ${LIMIT_MS} ms; the figures for every way of asking are printed`, () => {
    const ways = {
      "(true, null)": measured(true, "null"),
      "(true, start line)": measured(true, START),
      "(true, recent)": measured(true, RECENT),
      "(false, null)": measured(false, "null"),
    };
    console.log(
      [
        `cash_moves speed (set-up ${setUpSeconds.toFixed(1)} s; median of ${RUNS}, ms):`,
        ...Object.entries(ways).map(
          ([way, m]) =>
            `  ${way.padEnd(19)} ${m.median}  ${JSON.stringify(m.ms)}  rows ${m.rows}`,
        ),
      ].join("\n"),
    );
    expect(ways["(true, null)"].rows).toBe(A_UNCOUNTED);
    expect(ways["(true, start line)"].rows).toBe(A_UNCOUNTED);
    expect(ways["(true, recent)"].rows).toBe(A_UNCOUNTED);
    expect(ways["(false, null)"].rows).toBe(PAYMENTS + 1);
    expect(ways["(true, null)"].median).toBeLessThan(LIMIT_MS);
    expect(ways["(true, start line)"].median).toBeLessThan(LIMIT_MS);
  });

  it("every order's cash is at the location cash_location() gives, and only there: with no rental, with one, and with several (the first by position, then by id)", () => {
    expect(
      sqlValue(`
        with moved as (
          select distinct l.id as location_id, m.order_id
          from (values ('${shop.locationId}'::uuid), ('${kiosk}'::uuid)) l(id),
            lateral platform_private.cash_moves('${shop.id}', l.id, false, null) m
        )
        select count(*) || ' ' || count(distinct order_id) || ' '
          || count(*) filter (
            where location_id = platform_private.cash_location('${shop.id}', order_id))
        from moved;`),
    ).toBe(
      Array(3)
        .fill(SEVERAL + 3)
        .join(" "),
    );
    expect(
      sqlValue(`
        select string_agg(
          case platform_private.cash_location('${shop.id}', o.id)
            when '${kiosk}' then 'B' when '${shop.locationId}' then 'A' end, ' ' order by o.number)
        from platform.orders o
        where o.tenant_id = '${shop.id}'
          and o.number in (${BASE + 1}, ${BASE + ORDERS + 1}, ${BASE + SEVERAL + 1},
            ${BASE + SEVERAL + 2}, ${BASE + SEVERAL + 3});`),
    ).toBe("A B B A B");
  });
});

describe("cash_close_preview() on that shop, with 20,003 transfers beside the cash and 60 small shops beside it", () => {
  const PREVIEW_LIMIT_MS = 250;
  /** Past the five after which a plan may be kept for the connection. */
  const CALLS_BEFORE = 10;

  it(`for A (51 uncounted rows after its daily closes) and for B (never closed), with the day's transfers, in under ${PREVIEW_LIMIT_MS} ms each after ${CALLS_BEFORE} calls on the same connection`, async () => {
    // One an order, spread over 28 days, so most are not today's.
    sqlValue(`
      insert into platform.payments (
        tenant_id, order_id, kind, method, amount, currency, source, received_at)
      select '${shop.id}', o.id, 'payment', 'transfer', 100, '${shop.currency}', 'system',
        timestamptz '2035-03-01T00:00:00Z' + make_interval(mins => (4 * ((o.number - ${BASE}) % ${ORDERS}))::int)
      from platform.orders o where o.tenant_id = '${shop.id}';`);
    addSmallShops();
    sqlValue(ANALYZE);
    // A's last cash row is 20,001 minutes after 1 March 00:00 UTC, on 15
    // March in Bangkok, and its last close is that day's.
    await onFixedDay(shop, "2035-03-16T10:00:00+07:00", async (day) => {
      await day.run(
        `do $$ begin perform set_config('request.jwt.claims', '{"sub":"${shop.members.staff.id}","role":"authenticated"}', true); end $$;`,
      );
      const once = async (location: string) => {
        const [rows, takings, ms] = (
          await day.run(`
            select jsonb_array_length(b.p -> 'rows') || ' ' || (b.p -> 'other_takings' -> 0 ->> 'received')
              || ' ' || round(extract(epoch from (clock_timestamp() - a.t0)) * 1000, 1)
            from (select clock_timestamp() as t0 offset 0) a,
              lateral (
                select platform.cash_close_preview('${shop.id}', '${location}') as p
                where a.t0 is not null offset 0
              ) b;`)
        )
          .split(" ")
          .map(Number);
        return { rows, takings, ms };
      };
      for (const [name, location, rows] of [
        ["A", shop.locationId, A_UNCOUNTED],
        // B's first day is today, and its cash was all before it.
        ["B", kiosk, 0],
      ] as const) {
        for (let i = 0; i < CALLS_BEFORE; i++) await once(location);
        const runs = [];
        for (let i = 0; i < RUNS; i++) runs.push(await once(location));
        const ms = runs.map((r) => r.ms).sort((x, y) => x - y);
        const median = ms[Math.floor(RUNS / 2)];
        console.log(
          `cash_close_preview speed, ${name}, after ${CALLS_BEFORE} calls: ${median} ms ${JSON.stringify(ms)}`,
        );
        expect(runs[0].rows, name).toBe(rows);
        expect(runs[0].takings, name).toBeGreaterThan(0);
        expect(median, name).toBeLessThan(PREVIEW_LIMIT_MS);
      }
    });
  });
});

describe("all three with 20,000 collections beside the 40,003 payments, among the small shops", () => {
  const COLLECTIONS = 10_000;
  const MOVES_LIMIT_MS = 150;
  const PREVIEW_LIMIT_MS = 250;
  const CLOSE_LIMIT_MS = 250;
  const CALLS_BEFORE = 10;
  const WANTED = A_UNCOUNTED + UNCOUNTED;
  const B_START = "timestamptz '2035-03-13T00:00:00Z'";
  /**
   * B's payments and collections from then on: one of each every two minutes
   * from 1 March to minute 20,000; and the two orders with several rentals.
   */
  const B_RECENT = 2 * (ORDERS - (12 * 24 * 60) / 2 + 1) + 2;

  beforeAll(() => {
    // Written by hand, two minutes apart at each location over the payments'
    // days. The closes' own cash_collected stays 0 (they are append-only);
    // nothing here reads it.
    sqlValue(`
      begin;
      insert into platform.cash_collections (
        tenant_id, location_id, amount, currency, collected_by, recorded_by, at, idempotency_key)
      select '${shop.id}', l.id, 100, '${shop.currency}', '${shop.members.owner.id}',
        '${shop.members.staff.id}', timestamptz '2035-03-01T00:00:00Z' + make_interval(mins => 2 * g),
        gen_random_uuid()
      from (values ('${shop.locationId}'::uuid), ('${kiosk}'::uuid)) l(id),
        generate_series(1, ${COLLECTIONS}) g;
      analyze platform.cash_collections;
      insert into platform.cash_close_items (
        tenant_id, close_id, collection_id, business_date, bucket, amount, late)
      select '${shop.id}', c.id, k.id, c.business_date, 'cash_collected', -k.amount, false
      from (
        select x.* from platform.cash_collections x
        where x.tenant_id = '${shop.id}' and x.location_id = '${shop.locationId}'
        order by x.at limit ${COLLECTIONS - UNCOUNTED}) k
      join platform.cash_closes c on c.tenant_id = '${shop.id}'
        and c.location_id = '${shop.locationId}'
        and c.business_date = (k.at at time zone 'Asia/Bangkok')::date;
      commit;`);
    expect(
      sqlValue(
        `select count(*) from platform.cash_close_items where tenant_id = '${shop.id}' and collection_id is not null;`,
      ),
    ).toBe(String(COLLECTIONS - UNCOUNTED));
    // Each small shop: one on the day of its close, counted, and one after.
    expect(others).toHaveLength(SMALL_SHOPS);
    sqlValue(`
      begin;
      set local session_replication_role = replica;
      insert into platform.cash_collections (
        tenant_id, location_id, amount, currency, collected_by, recorded_by, at, idempotency_key)
      select l.tenant_id, l.id, 1000, '${shop.currency}', '${shop.members.owner.id}',
        '${shop.members.owner.id}', timestamptz '2035-03-15T05:00:00Z' + make_interval(days => g),
        gen_random_uuid()
      from platform.locations l, generate_series(0, 1) g
      where l.tenant_id in (${others.map((id) => `'${id}'`).join(", ")});
      insert into platform.cash_close_items (
        tenant_id, close_id, collection_id, business_date, bucket, amount, late)
      select k.tenant_id, c.id, k.id, c.business_date, 'cash_collected', -k.amount, false
      from platform.cash_collections k
      join platform.cash_closes c on c.tenant_id = k.tenant_id
      where k.tenant_id in (${others.map((id) => `'${id}'`).join(", ")})
        and k.at < '2035-03-16T00:00:00Z';
      commit;
      ${ANALYZE}
      analyze platform.cash_collections;`);
  }, 300_000);

  it.each([
    ["as Postgres chooses its plans", "auto"],
    ["with the general plan forced", "force_generic_plan"],
  ])(
    `%s, after ${CALLS_BEFORE} calls on one connection: cash_moves() under ${MOVES_LIMIT_MS} ms, cash_close_preview() under ${PREVIEW_LIMIT_MS} and close_cash() under ${CLOSE_LIMIT_MS}, for A and for B`,
    async (_, mode) => {
      await onFixedDay(shop, "2035-03-16T10:00:00+07:00", async (day) => {
        await day.run(`set local plan_cache_mode = ${mode};`);
        /** `answer` of `from`, timed in the database: [answer, ms]. */
        const once = async (answer: string, from: string) => {
          const [value, ms] = (
            await day.run(`
              select b.v || ' ' || round(extract(epoch from (clock_timestamp() - a.t0)) * 1000, 1)
              from (select clock_timestamp() as t0 offset 0) a,
                lateral (select ${answer} as v from ${from} where a.t0 is not null offset 0) b;`)
          ).split(" ");
          return { value, ms: Number(ms) };
        };
        const slow: string[] = [];
        const held = async (
          name: string,
          limit: number,
          wanted: string,
          call: () => Promise<{ value: string; ms: number }>,
        ) => {
          for (let i = 0; i < CALLS_BEFORE; i++) await call();
          const runs = [];
          for (let i = 0; i < RUNS; i++) runs.push(await call());
          const ms = runs.map((r) => r.ms).sort((x, y) => x - y);
          const median = ms[Math.floor(RUNS / 2)];
          console.log(
            `cash speed with collections, ${mode}, ${name}: ${median} ms ${JSON.stringify(ms)}`,
          );
          expect(
            runs.map((r) => r.value),
            name,
          ).toEqual(Array(RUNS).fill(wanted));
          if (!(median < limit)) slow.push(`${name}: ${median} ms`);
        };
        for (const [name, location, moves, rows] of [
          ["A", shop.locationId, WANTED, WANTED],
          // B's cash was all before today, its first day, so the preview and
          // the close count none; they ask cash_moves() for it from three
          // days before.
          ["B", kiosk, B_RECENT, 0],
        ] as const) {
          // As the preview asks: from three days before the start line.
          const since = name === "A" ? START : B_START;
          await held(`cash_moves() ${name}`, MOVES_LIMIT_MS, String(moves), () =>
            once(
              "count(*)",
              `platform_private.cash_moves('${shop.id}', '${location}', true, ${since})`,
            ),
          );
          const shown = await day.preview("staff", location);
          // For every call from here on; the preview above cleared it.
          await day.run(
            `do $$ begin perform set_config('request.jwt.claims', '{"sub":"${shop.members.staff.id}","role":"authenticated"}', true); end $$;`,
          );
          await held(
            `cash_close_preview() ${name}`,
            PREVIEW_LIMIT_MS,
            String(rows),
            () =>
              once(
                "jsonb_array_length(p -> 'rows')",
                `platform.cash_close_preview('${shop.id}', '${location}') p`,
              ),
          );
          const request = JSON.stringify(
            closeRequest(shown, location, shown.drawer_now ?? 0),
          );
          await held(`close_cash() ${name}`, CLOSE_LIMIT_MS, "true", async () => {
            // Closed and undone: the next call closes the same day again, on
            // the same connection and its kept plans.
            await day.run("savepoint before_close;");
            const closed = await once(
              "(c ->> 'ok')",
              `platform.close_cash('${shop.id}', '${request}'::jsonb) c`,
            );
            await day.run("rollback to savepoint before_close;");
            return closed;
          });
        }
        expect(slow).toEqual([]);
      });
    },
    300_000,
  );
});
