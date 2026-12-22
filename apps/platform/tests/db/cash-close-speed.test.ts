/**
 * Cash close 1: platform_private.cash_moves() stays fast as a shop's cash
 * history grows (migration 20270101001500_platform_cash_close_tables).
 *
 * The close's preview will run it on every Dashboard load, asking only for
 * what no live close has counted. So the work must follow the uncounted
 * rows, not the shop's whole history: the counted filter and the `since`
 * bound are applied before an order's location is looked up.
 *
 * Its own shop: 10,000 orders with 20,000 cash payments, written by hand as
 * the database's owner, dated on fixed days in March 2035 (ahead of when they
 * are written for as long as this runs, so each row's entered_at is its own
 * time and the `since` bound means the same on any day), all counted by one
 * close but the last 50. The limit below is the coordinator's (22 Dec 2026): do
 * not raise it; a miss is reported with the figures.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTenant,
  deleteTenant,
  sqlValue,
  type TestTenant,
} from "./helpers";

let shop: TestTenant;
let setUpSeconds = 0;
const tag = Math.random().toString(36).slice(2, 8);

const ORDERS = 10_000;
const PAYMENTS = 2 * ORDERS;
const UNCOUNTED = 50;
const LIMIT_MS = 150;
const RUNS = 5;

beforeAll(async () => {
  shop = await createTenant(`cash-speed-${tag}`, {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  const started = Date.now();
  sqlValue(`
    begin;
    -- Orders: a code of six letters from the order's number, a number of
    -- its own.
    insert into platform.orders (tenant_id, number, code, status, channel, mode, currency)
    select '${shop.id}', 2000000000 + g,
      (select string_agg(
         substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + ((g >> (5 * k)) & 31), 1), ''
         order by k)
       from generate_series(0, 5) k),
      'booked', 'walk_in', 'staff', '${shop.currency}'
    from generate_series(1, ${ORDERS}) g;
    -- Two cash payments an order, a minute apart from 1 Mar 2035.
    insert into platform.payments (
      tenant_id, order_id, kind, method, amount, currency, source, received_at)
    select '${shop.id}', o.id, 'payment', 'cash', 10000, '${shop.currency}', 'system',
      timestamptz '2035-03-01T00:00:00Z' + make_interval(mins => (2 * (o.number - 2000000000) + n)::int)
    from platform.orders o, generate_series(0, 1) n
    where o.tenant_id = '${shop.id}';
    -- One close that counted all but the last ${UNCOUNTED}.
    insert into platform.cash_closes (
      tenant_id, location_id, business_date, timezone, currency, opening_float,
      cash_in, cash_refunds, cash_paid_out, deposit_cash_in, deposit_cash_out,
      expected_cash, counted_cash, difference, closed_by, at, idempotency_key)
    values (
      '${shop.id}', '${shop.locationId}', '2035-03-31', 'Asia/Bangkok', '${shop.currency}', 0,
      ${(PAYMENTS - UNCOUNTED) * 10000}, 0, 0, 0, 0,
      ${(PAYMENTS - UNCOUNTED) * 10000}, ${(PAYMENTS - UNCOUNTED) * 10000}, 0,
      '${shop.members.owner.id}', '2035-03-31T13:00:00Z', gen_random_uuid());
    insert into platform.cash_close_items (
      tenant_id, close_id, payment_id, business_date, bucket, amount, late)
    select '${shop.id}', c.id, p.id, '2035-03-01', 'cash_in', p.amount, false
    from platform.cash_closes c,
      (select p.id, p.amount from platform.payments p
       where p.tenant_id = '${shop.id}'
       order by p.received_at
       limit ${PAYMENTS - UNCOUNTED}) p
    where c.tenant_id = '${shop.id}';
    commit;
    analyze platform.orders;
    analyze platform.payments;
    analyze platform.cash_closes;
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

describe("cash_moves() on a shop with 20,000 cash payments over 10,000 orders, all counted but 50", () => {
  it(`asked for the uncounted rows, it answers the 50 in under ${LIMIT_MS} ms; the figures for the three ways of asking are printed`, () => {
    const uncounted = measured(true, "null");
    // A recent instant: the first of the 50 uncounted rows' own times. Every
    // counted row is dated before it.
    const recent = measured(
      true,
      `(select min(x.received_at) from (
          select p.received_at from platform.payments p
          where p.tenant_id = '${shop.id}'
          order by p.received_at desc limit ${UNCOUNTED}) x)`,
    );
    const all = measured(false, "null");
    console.log(
      [
        `cash_moves speed (set-up ${setUpSeconds.toFixed(1)} s; median of ${RUNS}, ms):`,
        `  (true, null):    ${uncounted.median}  ${JSON.stringify(uncounted.ms)}  rows ${uncounted.rows}`,
        `  (true, recent):  ${recent.median}  ${JSON.stringify(recent.ms)}  rows ${recent.rows}`,
        `  (false, null):   ${all.median}  ${JSON.stringify(all.ms)}  rows ${all.rows}`,
      ].join("\n"),
    );
    expect(uncounted.rows).toBe(UNCOUNTED);
    expect(recent.rows).toBe(UNCOUNTED);
    expect(all.rows).toBe(PAYMENTS);
    expect(uncounted.median).toBeLessThan(LIMIT_MS);
  });
});
