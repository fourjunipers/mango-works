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
        .join("\n"),
  );
  // Kept for looking at query plans by hand: READS_SPEED_KEEP=1 (local only).
  if (!process.env.READS_SPEED_KEEP) await deleteTenant(shop);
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
