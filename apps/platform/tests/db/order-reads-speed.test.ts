/**
 * Phase 3, stage 7: the reads' response times (docs/phase-3-plan.md §8 row
 * 7), measured in the database on a shop with 10,000 orders.
 *
 * The shop is written straight into the tables by SQL (as the database's
 * owner, with the row triggers off for the load, which only this test's
 * own shop is in): 20 products of 10 vehicles each; 10,000 orders over the
 * past year and the next two months, one vehicle rental each, with their
 * reservation, block, booking charge, line and payments; archived,
 * canceled, returned, out (some overdue), reserved, held and draft orders;
 * every fourth unpaid, some at risk (units in repair).
 *
 * Each read is called as the shop's owner, through the role and claims the
 * API would set, once to warm up and then 5 times; the median of psql's
 * timing (in the database's own container) must be under the target.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";

const ORDERS = 10_000;
const UNITS = 200;

const TARGETS_MS: Record<string, number> = {
  "order_list, first page": 200,
  "order_list, a search": 200,
  "order_list, at risk and unpaid": 200,
  "order_list, page 50 by pickup": 200,
  "order_list, picked up (a status)": 200,
  "order_list, page size 100": 200,
  today_board: 150,
  bookings_at_risk: 150,
  order_view: 100,
  "order_history, 60 events, 30,000 in the shop": 50,
  order_deposits: 50,
  product_orders: 50,
  "timeline, 7 days": 300,
};

let shop: TestTenant;
const timings: Record<string, number[]> = {};

function seed(t: TestTenant) {
  const done = sql(`
    begin;
    set local session_replication_role = replica;
    create temp table s_products on commit drop as
      select gen_random_uuid() as id, g as n from generate_series(0, 19) g;
    insert into platform.products (id, tenant_id, name, vehicle_type, type)
      select id, '${t.id}', 'Speed scooter ' || n, 'motorbike', 'vehicle' from s_products;
    create temp table s_units on commit drop as
      select gen_random_uuid() as id, g as n, (select id from s_products where n = g / 10) as product_id
      from generate_series(0, ${UNITS - 1}) g;
    insert into platform.units (id, tenant_id, product_id, location_id, plate, product_type, status)
      select id, '${t.id}', product_id, '${t.locationId}', 'SPD ' || lpad(n::text, 4, '0'), 'vehicle',
        case when n % 50 = 7 then 'maintenance' else 'active' end
      from s_units;
    create temp table s_orders on commit drop as
      select g as n, gen_random_uuid() as id, gen_random_uuid() as customer_id,
        gen_random_uuid() as rental_id, gen_random_uuid() as reservation_id,
        gen_random_uuid() as charge_id,
        (select id from s_units where n = g % ${UNITS}) as unit_id,
        (select product_id from s_units where n = g % ${UNITS}) as product_id,
        now() - interval '365 days' + (g / ${UNITS}) * interval '204 hours' + (g % 5) * interval '1 hour' as starts_at
      from generate_series(0, ${ORDERS - 1}) g;
    alter table s_orders add column ends_at timestamptz, add column status text, add column state text, add column paid bigint;
    update s_orders set ends_at = starts_at + interval '3 days';
    update s_orders set
      status = case
        when ends_at < now() - interval '7 days' then case when n % 20 = 3 then 'canceled' else 'archived' end
        when n % 97 = 5 then 'new'
        when n % 89 = 4 then 'draft'
        else 'booked' end;
    update s_orders set state = case
        when status = 'canceled' then 'cancelled'
        when status = 'draft' then null
        when status = 'new' then 'held'
        when ends_at < now() and (status = 'archived' or n % 13 <> 0) then 'returned'
        when starts_at <= now() then 'out'
        else 'reserved' end,
      paid = case when n % 4 = 0 then 0 when n % 4 = 1 then 50000 else 100000 end;
    insert into platform.customers (id, tenant_id, full_name, phone)
      select customer_id, '${t.id}', 'Speed Customer ' || n, '+66 8' || lpad(n::text, 8, '0') from s_orders;
    insert into platform.orders (id, tenant_id, number, code, customer_id, status, hold_expires_at, channel, mode, currency, created_at, archived_at, canceled_at, cancelled_by, cancel_reason)
      select o.id, '${t.id}', n + 1,
        (select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', ((n / (32 ^ k)::int) % 32) + 1, 1), '' order by k desc)
         from generate_series(0, 5) k),
        customer_id, status, case when status = 'new' then now() + interval '1 hour' end,
        case when n % 10 = 0 then 'marketplace' else 'walk_in' end, 'staff', '${t.currency}',
        starts_at - interval '2 days',
        case when status = 'archived' then ends_at + interval '7 days' end,
        case when status = 'canceled' then starts_at - interval '1 day' end,
        case when status = 'canceled' then 'customer' end,
        case when status = 'canceled' then 'customer_request' end
      from s_orders o;
    insert into platform.rentals (id, tenant_id, order_id, product_id, product_type, location_id, quantity, starts_at, ends_at, status, picked_up_at, returned_at, position)
      select rental_id, '${t.id}', id, product_id, 'vehicle', '${t.locationId}', 1, starts_at, ends_at,
        case when status = 'canceled' then 'canceled' when status in ('draft') then 'draft' else 'booked' end,
        case when state in ('out', 'returned') then starts_at end,
        case when state = 'returned' then ends_at end, 0
      from s_orders;
    insert into platform.reservations (id, tenant_id, booking_id, rental_id, product_id, product_type, location_id, starts_at, ends_at, block_period, quantity, channel, mode, state, hold_expires_at)
      select reservation_id, '${t.id}', id, rental_id, product_id, 'vehicle', '${t.locationId}', starts_at, ends_at,
        tstzrange(starts_at, ends_at + interval '1 hour', '[)'), 1, 'walk_in', 'staff', state,
        case when state = 'held' then now() + interval '1 hour' end
      from s_orders where state is not null;
    insert into platform.unit_blocks (tenant_id, unit_id, kind, period, reservation_id)
      select '${t.id}', unit_id, case when state = 'held' then 'hold' else 'allocation' end,
        tstzrange(starts_at, ends_at + interval '1 hour', '[)'), reservation_id
      from s_orders where state in ('held', 'reserved', 'out', 'returned');
    insert into platform.order_charges (id, tenant_id, order_id, kind, currency, priced_at, total, tax_total, deposit, snapshot, status, created_at, batch)
      select charge_id, '${t.id}', id, 'booking', '${t.currency}', starts_at - interval '2 days', 100000, 0, 0, '{}',
        case when status = 'canceled' then 'void' else 'open' end, starts_at - interval '2 days', 1
      from s_orders where status <> 'draft';
    insert into platform.order_lines (tenant_id, order_id, charge_id, rental_id, kind, product_id, product_type, period_start, period_end, amount, currency, position)
      select '${t.id}', id, charge_id, rental_id, 'period', product_id, 'vehicle', starts_at, ends_at, 100000, '${t.currency}', 0
      from s_orders where status <> 'draft';
    insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, received_at)
      select '${t.id}', id, 'payment', 'cash', paid, '${t.currency}', 'system', starts_at
      from s_orders where paid > 0 and status not in ('draft', 'new');
    insert into platform.payment_allocations (tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups)
      select p.tenant_id, p.order_id, p.id, o.charge_id, p.amount, 'receipt', '[]'::jsonb
      from platform.payments p join s_orders o on o.id = p.order_id
      where p.tenant_id = '${t.id}' and o.status <> 'canceled';
    commit;
    analyze platform.orders; analyze platform.rentals; analyze platform.reservations;
    analyze platform.unit_blocks; analyze platform.order_charges; analyze platform.payments;
    analyze platform.customers; analyze platform.units; analyze platform.order_lines;
    analyze platform.payment_allocations; analyze platform.products; analyze platform.locations;`);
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
      ...Array.from(
        { length: 5 },
        () => `select length((${calls[name]})::text);`,
      ),
      "\\timing off",
    ]),
    "commit;",
  ].join("\n");
  const run = sql(script);
  if (run.failed) throw new Error(run.failed);
  const times = [...run.out.matchAll(/Time: ([\d.]+) ms/g)].map((m) =>
    Number(m[1]),
  );
  expect(times).toHaveLength(names.length * 5);
  names.forEach((name, i) => (timings[name] = times.slice(i * 5, i * 5 + 5)));
}

const median = (xs: number[]) =>
  [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

beforeAll(async () => {
  shop = await createTenant("reads-speed");
  seed(shop);
}, 180_000);

afterAll(async () => {
  console.log(
    "order reads, 10,000 orders, median of 5 (ms):\n" +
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

describe("response times on 10,000 orders in one shop", () => {
  it("the seeded shop is what the targets are about", () => {
    const counts = sql(`
      select count(*) from platform.orders where tenant_id = '${shop.id}';
      select count(*) from platform.reservations where tenant_id = '${shop.id}' and state = 'out' and ends_at < now();
      select count(*) from platform.reservations where tenant_id = '${shop.id}' and state in ('held', 'reserved');`).out.split(
      "\n",
    );
    expect(Number(counts[0])).toBe(ORDERS);
    expect(Number(counts[1])).toBeGreaterThan(0);
    expect(Number(counts[2])).toBeGreaterThan(100);
  });

  it("each read is under its target", () => {
    const t = shop.id;
    const someOrder = sql(
      `select id from platform.orders where tenant_id = '${t}' and status = 'booked' order by created_at desc limit 1;`,
    ).out;
    const product = sql(
      `select id from platform.products where tenant_id = '${t}' limit 1;`,
    ).out;
    // The shop's audit trail: three events for every order, and 60 for
    // this one (as the order functions write them: entity 'bookings').
    const audit = sql(`
      insert into platform.audit_events (tenant_id, entity, entity_id, action, actor, after, at)
      select '${t}', 'bookings', o.id::text, a.action, null, jsonb_build_object('channel', 'walk_in'), o.created_at
      from platform.orders o cross join (values ('reserve'), ('pick_up'), ('return')) a(action)
      where o.tenant_id = '${t}';
      insert into platform.audit_events (tenant_id, entity, entity_id, action, actor, after, at)
      select '${t}', 'bookings', '${someOrder}', (array['save', 'extend', 'change_dates', 'pick_up', 'return'])[1 + g % 5],
        null, jsonb_build_object('rental_ids', '[]'::jsonb), now() - g * interval '1 hour'
      from generate_series(1, 57) g;
      analyze platform.audit_events;`);
    if (audit.failed) throw new Error(audit.failed);
    timeAs(shop.members.owner.id, {
      "order_list, first page": `platform.order_list('${t}', '{}')`,
      "order_list, a search": `platform.order_list('${t}', '{"q": "Speed Customer 512"}')`,
      "order_list, at risk and unpaid": `platform.order_list('${t}', '{"at_risk": true, "payment_statuses": ["unpaid", "partly_paid"]}')`,
      "order_list, page 50 by pickup": `platform.order_list('${t}', '{"page": 50, "sort": "pickup", "direction": "asc"}')`,
      "order_list, picked up (a status)": `platform.order_list('${t}', '{"statuses": ["picked_up"]}')`,
      "order_list, page size 100": `platform.order_list('${t}', '{"page_size": 100}')`,
      today_board: `platform.today_board('${t}')`,
      bookings_at_risk: `platform.bookings_at_risk('${t}')`,
      order_view: `platform.order_view('${t}', '${someOrder}')`,
      "order_history, 60 events, 30,000 in the shop": `platform.order_history('${t}', '${someOrder}')`,
      order_deposits: `platform.order_deposits('${t}', '${someOrder}')`,
      product_orders: `platform.product_orders('${t}', '${product}', now(), now() + interval '7 days')`,
      "timeline, 7 days": `platform.timeline('${t}', now(), now() + interval '7 days')`,
    });
    const over = Object.entries(timings)
      .filter(([name, xs]) => median(xs) >= TARGETS_MS[name])
      .map(
        ([name, xs]) =>
          `${name}: ${median(xs)} ms (target ${TARGETS_MS[name]})`,
      );
    expect(over).toEqual([]);
  });

  it("the answers are of the whole shop", () => {
    const claims = JSON.stringify({
      sub: shop.members.owner.id,
      role: "authenticated",
    });
    const out = sql(`
      begin;
      select set_config('request.jwt.claims', '${claims}', true);
      set local role authenticated;
      select platform.order_list('${shop.id}', '{}') ->> 'total';
      select jsonb_array_length(platform.bookings_at_risk('${shop.id}') -> 'items') > 0;
      commit;`).out.split("\n");
    expect(out).toContain(String(ORDERS));
    expect(out).toContain("t");
  });
});
