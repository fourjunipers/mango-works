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
 * day after the last cash.
 *
 * Cash collected (*_platform_cash_collected): both again, last, on that same
 * shop with 20,000 collections beside the 40,003 payments: 10,000 at A, all but
 * the last 50 counted by the closes of their days, and 10,000 at B, none
 * counted.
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
import { onFixedDay } from "./cash-clock";
import {
  createTenant,
  deleteTenant,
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
    ${rental("o.id", `case when (o.number - ${BASE + SEVERAL}) + n.position = 1 then ${B} else ${A} end`, "n.position")}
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
  await deleteTenant(shop);
}, 600_000);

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

describe("cash_close_preview() on that shop, with 20,003 transfers beside the cash", () => {
  const PREVIEW_LIMIT_MS = 250;

  it(`for A (51 uncounted rows after its daily closes) and for B (never closed), with the day's transfers, in under ${PREVIEW_LIMIT_MS} ms each`, async () => {
    // One an order, spread over 28 days, so most are not today's.
    sqlValue(`
      insert into platform.payments (
        tenant_id, order_id, kind, method, amount, currency, source, received_at)
      select '${shop.id}', o.id, 'payment', 'transfer', 100, '${shop.currency}', 'system',
        timestamptz '2035-03-01T00:00:00Z' + make_interval(mins => (4 * ((o.number - ${BASE}) % ${ORDERS}))::int)
      from platform.orders o where o.tenant_id = '${shop.id}';
      analyze platform.payments;`);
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
        await once(location);
        const runs = [];
        for (let i = 0; i < RUNS; i++) runs.push(await once(location));
        const ms = runs.map((r) => r.ms).sort((x, y) => x - y);
        const median = ms[Math.floor(RUNS / 2)];
        console.log(
          `cash_close_preview speed, ${name}: ${median} ms ${JSON.stringify(ms)}`,
        );
        expect(runs[0].rows, name).toBe(rows);
        expect(runs[0].takings, name).toBeGreaterThan(0);
        expect(median, name).toBeLessThan(PREVIEW_LIMIT_MS);
      }
    });
  });
});

describe("both again, with 20,000 collections beside the 40,003 payments", () => {
  const COLLECTIONS = 10_000;
  const MOVES_LIMIT_MS = 150;
  const PREVIEW_LIMIT_MS = 250;
  const WANTED = A_UNCOUNTED + UNCOUNTED;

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
      commit;
      analyze platform.cash_close_items;`);
    expect(
      sqlValue(
        `select count(*) from platform.cash_close_items where tenant_id = '${shop.id}' and collection_id is not null;`,
      ),
    ).toBe(String(COLLECTIONS - UNCOUNTED));
  }, 300_000);

  it(`cash_moves() answers A's ${WANTED} uncounted rows in under ${MOVES_LIMIT_MS} ms`, () => {
    for (const since of ["null", START]) {
      const m = measured(true, since);
      console.log(
        `cash_moves speed with collections (true, ${since === "null" ? since : "start line"}): ${m.median} ms ${JSON.stringify(m.ms)}, rows ${m.rows}`,
      );
      expect(m.rows).toBe(WANTED);
      expect(m.median).toBeLessThan(MOVES_LIMIT_MS);
    }
  });

  it(`cash_close_preview() answers for A and for B in under ${PREVIEW_LIMIT_MS} ms each`, async () => {
    await onFixedDay(shop, "2035-03-16T10:00:00+07:00", async (day) => {
      await day.run(
        `do $$ begin perform set_config('request.jwt.claims', '{"sub":"${shop.members.staff.id}","role":"authenticated"}', true); end $$;`,
      );
      const once = async (location: string) => {
        const [rows, ms] = (
          await day.run(`
            select jsonb_array_length(b.p -> 'rows')
              || ' ' || round(extract(epoch from (clock_timestamp() - a.t0)) * 1000, 1)
            from (select clock_timestamp() as t0 offset 0) a,
              lateral (
                select platform.cash_close_preview('${shop.id}', '${location}') as p
                where a.t0 is not null offset 0
              ) b;`)
        )
          .split(" ")
          .map(Number);
        return { rows, ms };
      };
      for (const [name, location, rows] of [
        ["A", shop.locationId, WANTED],
        ["B", kiosk, 0],
      ] as const) {
        await once(location);
        const runs = [];
        for (let i = 0; i < RUNS; i++) runs.push(await once(location));
        const ms = runs.map((r) => r.ms).sort((x, y) => x - y);
        const median = ms[Math.floor(RUNS / 2)];
        console.log(
          `cash_close_preview speed with collections, ${name}: ${median} ms ${JSON.stringify(ms)}`,
        );
        expect(runs[0].rows, name).toBe(rows);
        expect(median, name).toBeLessThan(PREVIEW_LIMIT_MS);
      }
    });
  });
});
