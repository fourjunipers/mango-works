/**
 * Customer profiles, PR 1: response times of the customer reads (migration
 * 20270101001600; the plan's pin P8 and the build's pin B1), measured in the
 * database as order-reads-speed.test.ts measures the order reads.
 *
 *   - customer_list() and customer_duplicates() on a shop of 20,000
 *     customers: the first page, a name search, a phone search, a hint.
 *     "Contains" searches read one shop's customers, on purpose (no new
 *     extension), so this is the figure to watch as shops grow.
 *   - customer_view() of one customer with 500 orders, each with two charges
 *     and two payments: under 3 seconds. Its totals are worked out per
 *     order by order_money_core(), so that the profile is the sum of its
 *     order pages; this is the pin that says that is fast enough. The
 *     customer screens PR replaces the per-order call and brings the limit
 *     down again (docs/phase-1b-plan.md, section 12).
 *
 * Then the same reads among many shops. Postgres makes a plan for the
 * parameters sent for the first five calls on a connection; after that it may
 * keep one general plan, made for the average shop and for parameters that
 * may be null. In a database of many small shops that plan can be very slow
 * for a large one (service_basis(), 20270101001550). So the shop gets 10,000
 * more orders with their rentals, 60 small shops stand beside it, every table
 * the reads use is analyzed, and each read is timed after ten calls on one
 * connection: ten of the same call, and ten calls with other parameters (a
 * customer with few orders, a hint for a name alone). The limits are the same.
 *
 * The shop is written straight into the tables by SQL (as the database's
 * owner, with the row triggers off for the load, which only this test's own
 * shop is in). Every date is fixed and long past; nothing depends on today.
 * Each read is called as the shop's owner, through the role and claims the
 * API would set, once to warm up and then 5 times; the median of psql's
 * timing must be under the target. The figures are printed.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";

const CUSTOMERS = 20_000;
const ORDERS = 500;
/** Orders of the shop's other customers, with rentals, for the second part. */
const MORE_ORDERS = 10_000;
const SMALL_SHOPS = 60;
/** Calls on the connection before the timed ones: past the five after which a plan may be kept. */
const CALLS_BEFORE = 10;

const TARGETS_MS: Record<string, number> = {
  "customer_list, first page": 400,
  "customer_list, a name search": 400,
  "customer_list, a phone search": 400,
  "customer_list, page 2 by its cursor": 400,
  "customer_duplicates, name, phone and email": 400,
  "customer_view, 500 orders": 3_000,
  "customer_orders, first page of 500": 400,
};

let shop: TestTenant;
const big = randomUUID();
const timings: Record<string, number[]> = {};
const amongShops: string[] = [];
/** The small shops' ids, made and removed by SQL: nobody signs in to them. */
let others: string[] = [];

function seed(t: TestTenant) {
  const done = sql(`
    begin;
    set local session_replication_role = replica;
    -- 20,000 customers: nine in ten with an international phone, the tenth
    -- stored as typed with a leading 0; every fourth with an email.
    insert into platform.customers (tenant_id, full_name, phone, email, created_at, updated_at)
      select '${t.id}'::uuid, 'Speed Customer ' || g,
        case when g % 10 = 0 then '08' || lpad(g::text, 8, '0') else '+668' || lpad(g::text, 8, '0') end,
        case when g % 4 = 0 then 'speed.' || g || '@example.test' end,
        timestamptz '2025-01-01 00:00:00+00', timestamptz '2025-01-01 00:00:00+00'
      from generate_series(1, ${CUSTOMERS - 1}) g;
    -- One customer with 500 orders, each ฿1,500 in two charges with ฿1,300
    -- paid in two payments.
    insert into platform.customers (id, tenant_id, full_name, phone, created_at, updated_at)
      values ('${big}', '${t.id}', 'Five Hundred Orders', '+66899999999',
        timestamptz '2025-01-01 00:00:00+00', timestamptz '2025-01-01 00:00:00+00');
    create temp table s_orders on commit drop as
      select g as n, gen_random_uuid() as id,
        gen_random_uuid() as charge_1, gen_random_uuid() as charge_2,
        gen_random_uuid() as payment_1, gen_random_uuid() as payment_2,
        timestamptz '2025-01-01 00:00:00+00' + g * interval '1 hour' as at
      from generate_series(0, ${ORDERS - 1}) g;
    insert into platform.orders (id, tenant_id, number, code, customer_id, status, channel, mode, currency, created_at)
      select o.id, '${t.id}', n + 1,
        (select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', ((n / (32 ^ k)::int) % 32) + 1, 1), '' order by k desc)
         from generate_series(0, 5) k),
        '${big}', case when n % 10 = 9 then 'archived' else 'booked' end,
        'walk_in', 'staff', '${t.currency}', o.at
      from s_orders o;
    update platform.orders set archived_at = created_at + interval '30 days'
      where tenant_id = '${t.id}' and status = 'archived';
    insert into platform.order_charges (id, tenant_id, order_id, kind, currency, priced_at, total, tax_total, deposit, snapshot, status, created_at, batch)
      select charge_1, '${t.id}'::uuid, id, 'booking', '${t.currency}', at, 100000, 0, 0, '{}'::jsonb, 'open', at, 1 from s_orders
      union all
      select charge_2, '${t.id}'::uuid, id, 'extension', '${t.currency}', at, 50000, 0, 0, '{}'::jsonb, 'open', at + interval '1 minute', 2 from s_orders;
    insert into platform.payments (id, tenant_id, order_id, kind, method, amount, currency, source, received_at)
      select payment_1, '${t.id}'::uuid, id, 'payment', 'cash', 100000, '${t.currency}', 'system', at from s_orders
      union all
      select payment_2, '${t.id}'::uuid, id, 'payment', 'transfer', 30000, '${t.currency}', 'system', at + interval '1 minute' from s_orders;
    insert into platform.payment_allocations (tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups)
      select '${t.id}'::uuid, id, payment_1, charge_1, 100000, 'receipt', '[]'::jsonb from s_orders
      union all
      select '${t.id}'::uuid, id, payment_2, charge_2, 30000, 'receipt', '[]'::jsonb from s_orders;
    commit;
    analyze platform.customers; analyze platform.orders; analyze platform.order_charges;
    analyze platform.payments; analyze platform.payment_allocations;`);
  if (done.failed) throw new Error(done.failed);
}

/** Each call: 1 warm-up, then 5 timed; psql's timings in ms, in call order. */
function timeAs(userId: string, calls: Record<string, string>) {
  const claims = JSON.stringify({ sub: userId, role: "authenticated" });
  const names = Object.keys(calls);
  const script = [
    "begin;",
    `select set_config('request.jwt.claims', '${claims}', true);`,
    "set local role authenticated;",
    ...names.flatMap((name) => [
      `select length((${calls[name]})::text);`,
      "\\timing on",
      ...Array.from({ length: 5 }, () => `select length((${calls[name]})::text);`),
      "\\timing off",
    ]),
    "commit;",
  ].join("\n");
  const run = sql(script);
  if (run.failed) throw new Error(run.failed);
  const times = [...run.out.matchAll(/Time: ([\d.]+) ms/g)].map((m) => Number(m[1]));
  expect(times).toHaveLength(names.length * 5);
  names.forEach((name, i) => (timings[name] = times.slice(i * 5, i * 5 + 5)));
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** A read's answer as the shop's owner. */
function asOwner(statement: string): string {
  const claims = JSON.stringify({ sub: shop.members.owner.id, role: "authenticated" });
  const run = sql(
    [
      "begin;",
      `select set_config('request.jwt.claims', '${claims}', true);`,
      "set local role authenticated;",
      `select 'answer ' || (${statement})::text;`,
      "commit;",
    ].join("\n"),
  );
  if (run.failed) throw new Error(run.failed);
  const line = run.out.split("\n").find((l) => l.startsWith("answer "));
  if (!line) throw new Error(`No answer in: ${run.out}`);
  return line.slice("answer ".length);
}

/**
 * The large shop's 10,000 more orders, the rentals of its 500 orders, and 60
 * small shops of 10 customers and 10 orders. Nine orders in ten are returned
 * and long past; the tenth is reserved in 2099, some on a bike in repair.
 */
function seedManyShops(t: TestTenant) {
  const made = sql(`
    with shops as (
      insert into platform.tenants (name, slug, country, currency, locale)
      select 'Small shop ' || g, 'cust-speed-small-' || g || '-' || substr(gen_random_uuid()::text, 1, 8),
        'TH', '${t.currency}', 'th-TH'
      from generate_series(1, ${SMALL_SHOPS}) g
      returning id
    )
    insert into platform.locations (tenant_id, name, timezone, is_default)
    select id, 'Shop', 'Asia/Bangkok', true from shops
    returning 'shop ' || tenant_id;`);
  if (made.failed) throw new Error(made.failed);
  others = [...made.out.matchAll(/^shop ([0-9a-f-]{36})$/gm)].map((m) => m[1]!);
  expect(others).toHaveLength(SMALL_SHOPS);
  const done = sql(`
    begin;
    set local session_replication_role = replica;
    create temp table s_shops on commit drop as
      select l.tenant_id, l.id as location_id, l.tenant_id = '${t.id}' as large,
        case when l.tenant_id = '${t.id}' then ${MORE_ORDERS} else 10 end as orders,
        case when l.tenant_id = '${t.id}' then 200 else 3 end as units
      from platform.locations l
      where l.is_default and l.tenant_id in ('${t.id}', '${others.join("', '")}');
    insert into platform.customers (tenant_id, full_name, phone, created_at, updated_at)
      select s.tenant_id, 'Small Customer ' || g, '+668' || lpad(g::text, 8, '0'),
        timestamptz '2025-01-01 00:00:00+00', timestamptz '2025-01-01 00:00:00+00'
      from s_shops s cross join generate_series(1, 10) g where not s.large;
    create temp table s_products on commit drop as
      select gen_random_uuid() as id, s.tenant_id, g as n
      from s_shops s cross join lateral generate_series(0, (s.units - 1) / 10) g;
    insert into platform.products (id, tenant_id, name, vehicle_type, type)
      select id, tenant_id, 'Speed scooter ' || n, 'motorbike', 'vehicle' from s_products;
    create temp table s_units on commit drop as
      select gen_random_uuid() as id, s.tenant_id, s.location_id, g as n, p.id as product_id
      from s_shops s cross join lateral generate_series(0, s.units - 1) g
      join s_products p on p.tenant_id = s.tenant_id and p.n = g / 10;
    insert into platform.units (id, tenant_id, product_id, location_id, plate, product_type, status)
      select id, tenant_id, product_id, location_id, 'SPD ' || lpad(n::text, 4, '0'), 'vehicle',
        case when n % 50 = 7 then 'maintenance' else 'active' end
      from s_units;
    -- n: the order's place among its shop's; the 500 orders come first.
    create temp table s_rows on commit drop as
      select x.*, gen_random_uuid() as rental_id, gen_random_uuid() as reservation_id,
        gen_random_uuid() as charge_id, gen_random_uuid() as payment_id,
        u.id as unit_id, u.product_id, u.location_id
      from (
        select o.id, o.tenant_id, o.customer_id, false as fresh, false as ahead, s.units,
          (row_number() over (order by o.number))::integer - 1 as n,
          timestamptz '2024-01-01 00:00:00+00' as base
        from platform.orders o join s_shops s on s.tenant_id = o.tenant_id and s.large
        union all
        select gen_random_uuid(), s.tenant_id, c.id, true, g % 10 = 9, s.units, g,
          case when g % 10 = 9 then timestamptz '2099-01-01 00:00:00+00' else timestamptz '2025-01-01 00:00:00+00' end
        from s_shops s cross join lateral generate_series(0, s.orders - 1) g
        join (
          select id, tenant_id, row_number() over (partition by tenant_id order by id) - 1 as cn
          from platform.customers where id <> '${big}'
        ) c on c.tenant_id = s.tenant_id and c.cn = g
      ) x
      join s_units u on u.tenant_id = x.tenant_id and u.n = x.n % x.units;
    alter table s_rows add column starts_at timestamptz;
    update s_rows set starts_at = base + (n / units) * interval '5 days';
    insert into platform.orders (id, tenant_id, number, code, customer_id, status, channel, mode, currency, created_at, archived_at)
      select r.id, r.tenant_id, 1000 + n,
        (select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', (((n + 1000) / (32 ^ k)::int) % 32) + 1, 1), '' order by k desc)
         from generate_series(0, 5) k),
        customer_id, case when ahead then 'booked' else 'archived' end, 'walk_in', 'staff', '${t.currency}',
        timestamptz '2025-01-01 00:00:00+00' + n * interval '10 minutes',
        case when not ahead then starts_at + interval '10 days' end
      from s_rows r where fresh;
    insert into platform.rentals (id, tenant_id, order_id, product_id, product_type, location_id, quantity, starts_at, ends_at, status, picked_up_at, returned_at, position)
      select rental_id, tenant_id, id, product_id, 'vehicle', location_id, 1, starts_at, starts_at + interval '3 days',
        'booked', case when not ahead then starts_at end,
        case when not ahead then starts_at + interval '3 days' end, 0
      from s_rows;
    insert into platform.reservations (id, tenant_id, booking_id, rental_id, product_id, product_type, location_id, starts_at, ends_at, block_period, quantity, channel, mode, state)
      select reservation_id, tenant_id, id, rental_id, product_id, 'vehicle', location_id, starts_at, starts_at + interval '3 days',
        tstzrange(starts_at, starts_at + interval '73 hours', '[)'), 1, 'walk_in', 'staff',
        case when ahead then 'reserved' else 'returned' end
      from s_rows;
    insert into platform.unit_blocks (tenant_id, unit_id, kind, period, reservation_id)
      select tenant_id, unit_id, 'allocation', tstzrange(starts_at, starts_at + interval '73 hours', '[)'), reservation_id
      from s_rows;
    insert into platform.order_charges (id, tenant_id, order_id, kind, currency, priced_at, total, tax_total, deposit, snapshot, status, created_at, batch)
      select charge_id, tenant_id, id, 'booking', '${t.currency}', starts_at, 100000, 0, 0, '{}'::jsonb, 'open', starts_at, 1
      from s_rows where fresh;
    insert into platform.payments (id, tenant_id, order_id, kind, method, amount, currency, source, received_at)
      select payment_id, tenant_id, id, 'payment', 'cash', 100000, '${t.currency}', 'system', starts_at
      from s_rows where fresh;
    insert into platform.payment_allocations (tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups)
      select tenant_id, id, payment_id, charge_id, 100000, 'receipt', '[]'::jsonb from s_rows where fresh;
    commit;
    analyze platform.tenants; analyze platform.memberships; analyze platform.locations;
    analyze platform.users; analyze platform.customers; analyze platform.products;
    analyze platform.units; analyze platform.orders; analyze platform.rentals;
    analyze platform.reservations; analyze platform.unit_blocks; analyze platform.order_charges;
    analyze platform.order_lines; analyze platform.payments; analyze platform.payment_allocations;`);
  if (done.failed) throw new Error(done.failed);
}

/** As deleteTenant() does it, for shops with no members. */
function removeSmallShops() {
  if (others.length === 0) return;
  const ids = `('${others.join("', '")}')`;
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

/**
 * CALLS_BEFORE calls of `before`, then 5 timed ones of `call`, on ONE
 * connection, as the shop's owner. The API's 8-second limit is set too, so a
 * bad general plan fails here at once.
 */
function timeAfterCalls(before: string, call: string): number[] {
  const claims = JSON.stringify({ sub: shop.members.owner.id, role: "authenticated" });
  const run = sql(
    [
      "begin;",
      `select set_config('request.jwt.claims', '${claims}', true);`,
      "set local role authenticated;",
      "set local statement_timeout = '8s';",
      ...Array.from({ length: CALLS_BEFORE }, () => `select length((${before})::text);`),
      "\\timing on",
      ...Array.from({ length: 5 }, () => `select length((${call})::text);`),
      "\\timing off",
      "commit;",
    ].join("\n"),
  );
  if (run.failed) throw new Error(run.failed);
  const times = [...run.out.matchAll(/Time: ([\d.]+) ms/g)].map((m) => Number(m[1]));
  expect(times).toHaveLength(5);
  return times;
}

beforeAll(async () => {
  shop = await createTenant("cust-speed");
  seed(shop);
}, 180_000);

afterAll(async () => {
  console.log(
    `customer reads, ${CUSTOMERS.toLocaleString("en")} customers and one with ${ORDERS} orders, median of 5 (ms):\n` +
      Object.entries(timings)
        .map(
          ([name, xs]) =>
            `  ${name}: ${median(xs).toFixed(1)} (target ${TARGETS_MS[name]}; runs ${xs.map((x) => x.toFixed(0)).join(", ")})`,
        )
        .join("\n") +
      `\namong ${SMALL_SHOPS} small shops, median of 5 after ${CALLS_BEFORE} calls on one connection (ms):\n` +
      amongShops.join("\n"),
  );
  // Kept for looking at query plans by hand: READS_SPEED_KEEP=1 (local only).
  if (!process.env.READS_SPEED_KEEP) {
    removeSmallShops();
    await deleteTenant(shop);
  }
}, 180_000);

describe("response times on 20,000 customers, and a customer with 500 orders", () => {
  it("the seeded shop is what the targets are about, and the answers are of the whole of it", () => {
    const t = shop.id;
    const counts = sql(`
      select count(*) from platform.customers where tenant_id = '${t}';
      select count(*) from platform.orders where tenant_id = '${t}' and customer_id = '${big}';
      select count(*) from platform.order_charges where tenant_id = '${t}';
      select count(*) from platform.payments where tenant_id = '${t}';`).out.split("\n");
    expect(counts.map(Number)).toEqual([CUSTOMERS, ORDERS, ORDERS * 2, ORDERS * 2]);

    // 500 orders of 1,500.00 with 1,300.00 paid: 200.00 owed on each.
    expect(JSON.parse(asOwner(`platform.customer_view('${t}', '${big}') -> 'totals'`))).toEqual([
      {
        currency: shop.currency,
        orders: ORDERS,
        charged: ORDERS * 150_000,
        paid: ORDERS * 130_000,
        owed: ORDERS * 20_000,
        credit: 0,
      },
    ]);
    // One customer has the name, one the phone (stored with a leading 0, typed abroad).
    expect(
      asOwner(
        `jsonb_array_length(platform.customer_list('${t}', '{"q": "Speed Customer 15120"}') -> 'rows')`,
      ),
    ).toBe("1");
    expect(
      asOwner(
        `platform.customer_list('${t}', '{"q": "+66 800 015 120"}') -> 'rows' -> 0 ->> 'full_name'`,
      ),
    ).toBe("Speed Customer 15120");
    expect(
      asOwner(
        `platform.customer_list('${t}', '{"q": "080 0015 121"}') -> 'rows' -> 0 ->> 'full_name'`,
      ),
    ).toBe("Speed Customer 15121");
  });

  it("each read is under its target", () => {
    const t = shop.id;
    const cursor = asOwner(`platform.customer_list('${t}', '{}') -> 'next'`);
    timeAs(shop.members.owner.id, {
      "customer_list, first page": `platform.customer_list('${t}', '{}')`,
      "customer_list, a name search": `platform.customer_list('${t}', '{"q": "Customer 1512"}')`,
      "customer_list, a phone search": `platform.customer_list('${t}', '{"q": "080 0015 12"}')`,
      "customer_list, page 2 by its cursor": `platform.customer_list('${t}', jsonb_build_object('after', '${cursor.replaceAll("'", "''")}'::jsonb))`,
      "customer_duplicates, name, phone and email": `platform.customer_duplicates('${t}', '{"full_name": "speed customer 15120", "phone": "+66800015120", "email": "SPEED.15120@example.test"}')`,
      "customer_view, 500 orders": `platform.customer_view('${t}', '${big}')`,
      "customer_orders, first page of 500": `platform.customer_orders('${t}', '${big}', '{}')`,
    });
    const over = Object.entries(timings)
      .filter(([name, xs]) => median(xs) >= TARGETS_MS[name])
      .map(([name, xs]) => `${name}: ${median(xs)} ms (target ${TARGETS_MS[name]})`);
    expect(over).toEqual([]);
  });
});

describe("the same reads among 60 small shops, after ten calls on one connection", () => {
  beforeAll(() => seedManyShops(shop), 180_000);

  it("each read is under its target, whether the calls before were the same or had other parameters", () => {
    const t = shop.id;
    // A customer of the large shop with one order, for the calls before.
    const few = sql(`
      select customer_id from platform.orders
      where tenant_id = '${t}' and customer_id <> '${big}' order by number limit 1;`).out;
    const hint = `platform.customer_duplicates('${t}', '{"full_name": "speed customer 15120", "phone": "+66800015120", "email": "SPEED.15120@example.test"}')`;
    const view = (id: string) => `platform.customer_view('${t}', '${id}')`;
    const orders = (id: string) => `platform.customer_orders('${t}', '${id}', '{}')`;
    const page = `platform.customer_list('${t}', '{}')`;
    // The answers are of the whole of it: the page is full, and has its bikes.
    expect(
      asOwner(`jsonb_path_query_array(${orders(big)}, '$.rows[*].plates[0]') -> 49 is not null`),
    ).toBe("true");
    const calls: [name: string, target: string, before: string, call: string][] = [
      ["customer_list, first page", "customer_list, first page", page, page],
      ["customer_list, a phone search after first pages", "customer_list, a phone search", page, `platform.customer_list('${t}', '{"q": "080 0015 12"}')`],
      ["customer_duplicates, name, phone and email", "customer_duplicates, name, phone and email", hint, hint],
      ["customer_duplicates, after hints for a name alone", "customer_duplicates, name, phone and email", `platform.customer_duplicates('${t}', '{"full_name": "speed customer 7"}')`, hint],
      ["customer_view, 500 orders", "customer_view, 500 orders", view(big), view(big)],
      ["customer_view, 500 orders after a customer with one", "customer_view, 500 orders", view(few), view(big)],
      ["customer_orders, first page of 500", "customer_orders, first page of 500", orders(big), orders(big)],
      ["customer_orders, 500 orders after a customer with one", "customer_orders, first page of 500", orders(few), orders(big)],
    ];
    const over: string[] = [];
    for (const [name, target, before, call] of calls) {
      const times = timeAfterCalls(before, call);
      const limit = TARGETS_MS[target]!;
      amongShops.push(
        `  ${name}: ${median(times)!.toFixed(1)} (target ${limit}; runs ${times.map((x) => x.toFixed(0)).join(", ")})`,
      );
      if (median(times)! >= limit) over.push(`${name}: ${median(times)} ms (target ${limit})`);
    }
    expect(over).toEqual([]);
  }, 300_000);
});
