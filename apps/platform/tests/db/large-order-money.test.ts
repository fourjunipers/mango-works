/**
 * Reads past the API's 1,000 rows that feed availability or money (issue
 * 229, part 2 group A). The API answers at most 1,000 rows (`max_rows`, on
 * both stacks) and says nothing about the rest: each of these used to stop
 * there, or (an order's charges) threw on a line whose charge was cut. They
 * now read by key (keysetPages()), and each read that a screen shows in
 * another order is sorted afterwards: checked here against the database's
 * own order, ties included.
 *
 * One shop of its own, built by SQL with this file's tag:
 *
 * - one vehicle unit with 1,001 bookings, one each, an hour long, on fixed
 *   days from 1 January 2040 (one a day), each its own order;
 * - one order with one rental, 1,005 open charges (three to a second, so
 *   created_at ties), each with a period line and a credit line (two lines
 *   to a position, so position ties: 2,010 lines), on fixed days from
 *   1 February 2041, and 1,005 payments (three to a second).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { countUnitUpcomingBookings } from "@/lib/fleet-data";
import { readOrderLedger, readStoredCharges } from "@/lib/order-data";
import {
  billedLines,
  changeContext,
  changedLines,
  chargeBatches,
  creditLines,
  periodLines,
  type ChangeContext,
} from "@/lib/order-changes";
import { createTenant, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { vehicle } from "./order-status";

vi.setConfig({ testTimeout: 60_000 });

// The reads run as the signed-in user (createClient()): here the shop's
// owner, who may read money.
const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => state.client,
}));

const N = 1005;
const BOOKINGS = 1001;
const tag = randomUUID().slice(0, 8);
let shop: TestTenant;
let booked: { id: string; units: string[] };
let other: string;
let unit: string;
let order: string;
let rental: string;
let ctx: ChangeContext;

function run(statements: string) {
  const { failed } = sql(statements);
  if (failed) throw new Error(`psql failed: ${failed.trim()}`);
}

/** One column of a statement's rows, in the statement's order. */
function column(query: string): string[] {
  const out = sqlValue(`${query};`);
  return out === "" ? [] : out.split("\n").map((line) => line.trim());
}

function one(query: string): string {
  const [value] = column(query);
  if (value === undefined) throw new Error(`no row: ${query}`);
  return value;
}

/** An order code (six of A-H, J-N, P-Z, 2-9) for a number, in SQL. */
const code = (n: string) =>
  `translate(lpad((${n})::text, 6, '0'), '0123456789', 'ABCDEFGHJK')`;

beforeAll(async () => {
  shop = await createTenant("large-order-money", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  state.client = shop.members.owner.db;
  booked = await vehicle(shop, 1);
  unit = booked.units[0];
  other = (await vehicle(shop, 0)).id;
  const priced = (await vehicle(shop, 0)).id;

  // 1,001 bookings of the one unit, each its own order, with the tables'
  // own triggers (the block's guard included).
  run(`
    begin;
    with o as (
      insert into platform.orders (tenant_id, code, number, status, channel, mode, currency)
        select '${shop.id}', ${code("g")}, g, 'booked', 'walk_in', 'staff', 'THB'
        from generate_series(1, ${BOOKINGS}) g
        returning id, number
    ), r as (
      insert into platform.rentals (tenant_id, order_id, product_id, product_type, location_id,
          quantity, starts_at, ends_at, status, position)
        select '${shop.id}', o.id, '${booked.id}', 'vehicle', '${shop.locationId}', 1,
          timestamptz '2040-01-01 03:00+00' + make_interval(days => o.number::int),
          timestamptz '2040-01-01 04:00+00' + make_interval(days => o.number::int), 'booked', 0
        from o
        returning id, order_id, starts_at, ends_at
    ), v as (
      insert into platform.reservations (tenant_id, booking_id, rental_id, product_id, product_type,
          location_id, starts_at, ends_at, block_period, quantity, channel, mode, state)
        select '${shop.id}', r.order_id, r.id, '${booked.id}', 'vehicle', '${shop.locationId}',
          r.starts_at, r.ends_at, tstzrange(r.starts_at, r.ends_at), 1, 'walk_in', 'staff', 'reserved'
        from r
        returning id, block_period
    )
    insert into platform.unit_blocks (tenant_id, unit_id, kind, period, reservation_id)
      select '${shop.id}', '${unit}', 'allocation', v.block_period, v.id from v;
    commit;
  `);

  // The order with 1,005 charges.
  order = one(`
    insert into platform.orders (tenant_id, code, number, status, channel, mode, currency)
    values ('${shop.id}', ${code(String(BOOKINGS + 1))}, ${BOOKINGS + 1}, 'booked', 'walk_in', 'staff', 'THB')
    returning id::text`);
  rental = one(`
    insert into platform.rentals (tenant_id, order_id, product_id, product_type, location_id,
        quantity, starts_at, ends_at, status, position)
    values ('${shop.id}', '${order}', '${priced}', 'vehicle', '${shop.locationId}', 1,
      '2041-02-01 03:00+00', '2043-12-01 03:00+00', 'booked', 0)
    returning id::text`);
  // Rows only for the money: its writers are the order functions, and the
  // tables' guards refuse anything else. What is read is the rows.
  run(`
    begin;
    set local session_replication_role = replica;
    insert into platform.order_charges (tenant_id, order_id, kind, status, currency, priced_at,
        total, tax_total, snapshot, batch, created_at)
      select '${shop.id}', '${order}', 'period', 'open', 'THB', '2041-01-01 00:00+00',
        100, 0, '{}', 1 + g,
        timestamptz '2041-01-01 00:00+00' + make_interval(secs => (g / 3)::int)
      from generate_series(0, ${N - 1}) g;
    insert into platform.order_lines (tenant_id, order_id, charge_id, rental_id, kind, product_id,
        product_type, period_start, period_end, quantity, amount, currency, position)
      select '${shop.id}', '${order}', c.id, '${rental}', k.kind,
        case when k.kind = 'period' then '${priced}'::uuid end,
        case when k.kind = 'period' then 'vehicle' end,
        timestamptz '2041-02-01 03:00+00' + make_interval(days => c.n::int),
        timestamptz '2041-02-02 03:00+00' + make_interval(days => c.n::int),
        1, case when k.kind = 'period' then 100 else -1 end, 'THB', c.n / 2
      from (select id, row_number() over (order by seq) - 1 as n
            from platform.order_charges where order_id = '${order}') c
      cross join (values ('period'), ('credit')) k (kind);
    insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source,
        recorded_by, received_at)
      select '${shop.id}', '${order}', 'payment', 'cash', 100, 'THB', 'staff', '${shop.members.owner.id}',
        timestamptz '2041-01-01 00:00+00' + make_interval(secs => (g / 3)::int)
      from generate_series(0, ${N - 1}) g;
    commit;
  `);
  const built = await changeContext(shop.members.owner.db as never, shop.id, order);
  if (!built.ok && "reason" in built) throw new Error(`changeContext: ${built.reason}`);
  ctx = built as ChangeContext;
}, 300_000);

afterAll(async () => {
  await deleteTenant(shop);
}, 180_000);

describe("a unit with 1,001 bookings ahead (issue 229)", () => {
  it("countUnitUpcomingBookings: 1,001, as move_unit() counts them", async () => {
    expect(await countUnitUpcomingBookings(shop.id, unit)).toBe(BOOKINGS);
  });

  // move_unit()'s own count, which never read through the API: a pin.
  it("move_unit() with -1 bookings expected: refused bookings_changed, 1,001, nothing moved (pin)", async () => {
    const { data, error } = await shop.members.owner.db.rpc("move_unit", {
      p_tenant_id: shop.id,
      p_unit_id: unit,
      p_product_id: other,
      p_location_id: shop.locationId,
      p_expected_bookings: -1,
    });
    expect(error).toBeNull();
    expect(data).toMatchObject({ ok: false, reason: "bookings_changed", bookings: BOOKINGS });
    expect(one(`select product_id::text from platform.units where id = '${unit}'`)).toBe(booked.id);
  });

  it("move_unit() with the count the form read: the unit moves, its 1,001 bookings with it", async () => {
    const expected = await countUnitUpcomingBookings(shop.id, unit);
    const { data, error } = await shop.members.owner.db.rpc("move_unit", {
      p_tenant_id: shop.id,
      p_unit_id: unit,
      p_product_id: other,
      p_location_id: shop.locationId,
      p_expected_bookings: expected,
    });
    expect(error).toBeNull();
    expect(data).toMatchObject({ ok: true });
    expect(one(`select product_id::text from platform.units where id = '${unit}'`)).toBe(other);
    expect(
      one(`select count(*)::text from platform.reservations
           where tenant_id = '${shop.id}' and product_id = '${other}' and state = 'reserved'`),
    ).toBe(String(BOOKINGS));
  });
});

describe("an order with 1,005 charges and 2,010 lines (issue 229)", () => {
  it("readStoredCharges: every charge by created_at then id, each with its lines by position then id", async () => {
    const charges = await readStoredCharges(shop.id, order, shop.members.owner.db as never);
    expect(charges.map((c) => c.id)).toEqual(
      column(`select id::text from platform.order_charges where order_id = '${order}'
              order by created_at, id`),
    );
    const lines = column(`select charge_id::text || ' ' || kind || ' ' || amount from platform.order_lines
                          where order_id = '${order}' order by position, id`);
    expect(charges.flatMap((c) => c.lines.map((l) => `${c.id} ${l.kind} ${l.amount}`))).toEqual(
      charges.flatMap((c) => lines.filter((l) => l.startsWith(`${c.id} `))),
    );
    expect(charges.reduce((sum, c) => sum + c.lines.length, 0)).toBe(2 * N);
  });

  it("readOrderLedger: every payment, by received_at then id", async () => {
    const rows = await readOrderLedger(shop.id, order);
    expect(rows.map((r) => r.id)).toEqual(
      column(`select id::text from platform.payments where order_id = '${order}'
              order by received_at, id`),
    );
  });

  it("chargeBatches: each charge's own batch, for every one of the 1,005", async () => {
    const batchOf = await chargeBatches(ctx);
    const stored = column(`select id::text || ' ' || batch from platform.order_charges
                           where order_id = '${order}' order by id`);
    expect(stored).toHaveLength(N);
    expect(stored.map((row) => `${row.split(" ")[0]} ${batchOf(row.split(" ")[0])}`)).toEqual(stored);
  });

  it("changedLines: all 2,010 period and credit lines", async () => {
    expect(await changedLines(ctx)).toHaveLength(2 * N);
  });

  it("periodLines: all 1,005 of the rental's period lines", async () => {
    expect(await periodLines(ctx, rental)).toHaveLength(N);
  });

  it("billedLines and creditLines: all 1,005 of each", async () => {
    expect(await creditLines(ctx, [rental])).toHaveLength(N);
    expect(await billedLines(ctx, [rental])).toHaveLength(N);
  });
});
