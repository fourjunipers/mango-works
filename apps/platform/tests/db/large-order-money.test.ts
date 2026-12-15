/**
 * Reads past the API's 1,000 rows that feed availability or money (issue
 * 229, part 2 group A). The API answers at most 1,000 rows (`max_rows`, on
 * both stacks) and says nothing about the rest: each of these used to stop
 * there, or (an order's charges) threw on a line whose charge was cut. They
 * now read by key (keysetPages()), and each read that a screen shows in
 * another order is sorted afterwards: checked here against the database's
 * own order, ties included.
 *
 * One shop of its own, built by SQL and removed at the end:
 *
 * - one vehicle unit with 1,001 bookings, one each, an hour long, on fixed
 *   days from 1 January 2040 (one a day), each its own order;
 * - one order with one rental, 1,005 open charges (three to a second, so
 *   created_at ties), each with a period line and a credit line (two lines
 *   to a position, so position ties: 2,010 lines), on fixed days from
 *   1 February 2041, and 1,005 payments (three to a second);
 * - two rentals of a vehicle each, booked through the API on fixed days in
 *   2042, whose two period lines carry two tax rates (Fable's read of
 *   PR 257).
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
  earlyReturnFor,
  extensionFor,
  periodLines,
  type ChangeContext,
} from "@/lib/order-changes";
import { createTenant, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { customer, vehicle } from "./order-status";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";

vi.setConfig({ testTimeout: 60_000 });

// The reads run as the signed-in user (createClient()): here the shop's
// owner, who may read money.
const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => state.client,
}));

const N = 1005;
const BOOKINGS = 1001;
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
  if ("ok" in built) throw new Error(`changeContext: ${built.reason}`);
  ctx = built;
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

// Fable's read of PR 257: billedLines() came back in id order, and ids are
// random, so Return early took the "used_charged" credit's tax rate from
// whichever of the rental's period lines had the lower id. Prices include
// VAT; a bike at ฿300 a day is booked for 2 days with no VAT at a special
// ฿400, the shop's tax profile becomes 7%, the rental is extended 2 days
// (฿400 at 7%), and it comes back early with one extension day unused,
// recalculated: the ฿600 credit set against "no VAT" (the booking's line,
// the first in time) is more than that rate's base, and quote() refuses.
// Set against 7% (the extension's line first) it was stored, with VAT on
// the whole credit: wrong. Each rental is built twice, its booking line's id
// the lower and then the higher.
describe("Return early's credit: a rental's lines in time order, whatever their ids (Fable's read of PR 257)", () => {
  const DAY = 86_400_000;
  const thb = (baht: number) => baht * 100;
  const owner = () => shop.members.owner.db;
  /** 10:00 in Bangkok on fixed days in 2042, a week apart: no two overlap. */
  const startOf = (k: number) => new Date(Date.parse("2042-03-10T03:00:00.000Z") + 7 * k * DAY);
  let profile: string;
  const rentals: { bookingFirst: boolean; orderId: string; rentalId: string; start: Date }[] = [];

  async function rpc(fn: string, args: Record<string, unknown>) {
    const { data, error } = await owner().rpc(fn as never, args as never);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return data as unknown as { ok?: boolean } & Record<string, unknown>;
  }
  const settings = (values: Record<string, unknown>) =>
    rpc("save_pricing_settings", { p_tenant_id: shop.id, p_settings: values });
  async function ownCtx(orderId: string) {
    const built = await changeContext(owner() as never, shop.id, orderId);
    if ("ok" in built) throw new Error(`context: ${JSON.stringify(built)}`);
    return built;
  }

  /**
   * Booked for 2 days with no VAT at ฿400 (the owner's price), extended 2
   * days at 7% while still booked, then out. Its booking line's id is then made the lower of
   * the two (bookingFirst) or the higher.
   */
  async function rentalWithTwoRates(k: number, bookingFirst: boolean) {
    const bike = await vehicle(shop, 1);
    await rpc("save_product_pricing", {
      p_product_id: bike.id,
      p_settings: { pricing_method: "per_period", price_amount: thb(300), price_period: "day" },
    });
    await settings({ tax_inclusive: true, default_tax_profile_id: null });
    const start = startOf(k);
    const booked = await bookAsStaff(owner() as unknown as StaffDb, shop.id, {
      channel: "walk_in",
      locationId: shop.locationId,
      customerId: await customer(shop),
      lines: [{ productId: bike.id, start, end: new Date(start.getTime() + 2 * DAY), quantity: 1 }],
      priceChanges: [{ line: 0, amount: BigInt(thb(400)), reason: "" }],
      idempotencyKey: randomUUID(),
    });
    if (!booked.ok) throw new Error(`book: ${JSON.stringify(booked)}`);
    const orderId = booked.booking_id;
    const rentalId = booked.lines[0].rental_ids[0];
    await settings({ tax_inclusive: true, default_tax_profile_id: profile });
    const ext = await extensionFor(await ownCtx(orderId), rentalId, new Date(start.getTime() + 4 * DAY));
    if (!ext.ok) throw new Error(`extension: ${JSON.stringify(ext)}`);
    expect(
      await rpc("extend_rental", {
        p_tenant_id: shop.id,
        p_order_id: orderId,
        p_rental_id: rentalId,
        p_request: ext.request,
      }),
      "extend",
    ).toMatchObject({ ok: true });
    // Out, as pick_up() leaves it (its two updates): pick_up() refuses
    // before the booked time (before_pickup_time), and these days are fixed.
    run(`update platform.reservations set state = 'out' where rental_id = '${rentalId}';
         update platform.rentals set picked_up_at = starts_at, picked_up_by = '${shop.members.owner.id}'
          where id = '${rentalId}';`);
    // The two period lines, in time order: ฿400 with no VAT, then ฿400 at 7%.
    const lines = column(
      `select id || ' ' || amount || ' ' || coalesce(tax_rate_bp, 0) from platform.order_lines
        where rental_id = '${rentalId}' and kind = 'period' order by period_start`,
    ).map((row) => row.split(" "));
    expect(lines.map(([, amount, rate]) => [Number(amount), Number(rate)])).toEqual([
      [thb(400), 0],
      [thb(400), 700],
    ]);
    const tail = () => randomUUID().slice(8);
    const [low, high] = [`00000000${tail()}`, `ffffffff${tail()}`];
    const [booking, extension] = bookingFirst ? [low, high] : [high, low];
    run(`update platform.order_lines set id = '${booking}' where id = '${lines[0][0]}';
         update platform.order_lines set id = '${extension}' where id = '${lines[1][0]}';`);
    return { bookingFirst, orderId, rentalId, start };
  }

  beforeAll(async () => {
    profile = String(
      await rpc("save_tax_profile", {
        p_tenant_id: shop.id,
        p_profile: { name: `VAT 7% ${randomUUID().slice(0, 6)}`, rate_bp: 700 },
      }),
    );
    await settings({ deposit_mode: "none", coupons_enabled: false });
    // The orders above were written by SQL with their own numbers: the
    // shop's counter goes past them, as it would have.
    run(`insert into platform.order_counters (tenant_id, next_number)
           select '${shop.id}', max(number) + 1 from platform.orders where tenant_id = '${shop.id}'
         on conflict (tenant_id) do update set next_number = excluded.next_number;`);
    rentals.push(await rentalWithTwoRates(0, true), await rentalWithTwoRates(1, false));
  }, 120_000);
  afterAll(async () => {
    await settings({ tax_inclusive: true, default_tax_profile_id: null });
  });

  it("billedLines(): the rental's period lines by period_start, whichever id is lower", async () => {
    for (const r of rentals) {
      const lines = (await billedLines(await ownCtx(r.orderId), [r.rentalId])).filter(
        (l) => l.kind === "period",
      );
      expect(
        lines.map((l) => [Date.parse(l.period_start!), l.tax_rate_bp ?? 0]),
        `booking line's id ${r.bookingFirst ? "lower" : "higher"}`,
      ).toEqual([
        [r.start.getTime(), 0],
        [r.start.getTime() + 2 * DAY, 700],
      ]);
    }
  });

  it("Return early, recalculated, one extension day unused: credit_exceeds_base, nothing stored, whichever id is lower", async () => {
    for (const r of rentals) {
      const before = column(
        `select id || ' ' || status from platform.order_charges where order_id = '${r.orderId}' order by id`,
      );
      await expect(
        earlyReturnFor(
          await ownCtx(r.orderId),
          r.rentalId,
          new Date(r.start.getTime() + 3 * DAY),
          "credit",
          "recalculate",
        ),
        `booking line's id ${r.bookingFirst ? "lower" : "higher"}`,
      ).rejects.toMatchObject({ code: "credit_exceeds_base" });
      expect(
        column(
          `select id || ' ' || status from platform.order_charges where order_id = '${r.orderId}' order by id`,
        ),
      ).toEqual(before);
      expect(one(`select state from platform.reservations where rental_id = '${r.rentalId}'`)).toBe("out");
    }
  });
});
