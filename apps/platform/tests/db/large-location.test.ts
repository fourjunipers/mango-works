/**
 * A place with more than 1,000 vehicles (issue 134). The order page's swap
 * and assign lists and the product page's booking count and History used to
 * put every unit id of the place (or of the product) into one GET address,
 * which fails ("URI too long") past about 200 units; and a units read with
 * no paging stops at the API's 1,000 rows without an error. Each read now
 * filters on the server (a join to `units`) and reads page by page, so the
 * address stays the same length however large the fleet is.
 *
 * Two shops, built the same way: one with 10 vehicles of one product at its
 * place, one with 1,100. In each: one rental out now (from an hour ago to
 * three days ahead), one booked from day 10 to day 12, and one vehicle
 * (picked by the database, no fixed id) in repair from day 1 to day 13, so
 * busy over both. Beside it, a second product with one vehicle, booked from
 * day 10 to day 12 and then put into repair: the booking count of the first
 * product must leave it out (2, not 3). The answers are pinned exactly: with 1,100 units, a list
 * of 1,098 proves that the units past row 1,000 are there, whatever order
 * the database keeps them in.
 */
import { randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { changeContext, swapUnitsFor, type ChangeContext } from "@/lib/order-changes";
import { readOrderBikes } from "@/lib/bike-list-read";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { countUpcomingBookings, getProductHistory } from "@/lib/fleet-data";
import { createTenant, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { customer, minutes, vehicle } from "./order-status";

vi.setConfig({ testTimeout: 60_000 });

// The fleet reads run as the signed-in user (createClient()): here the
// shop's owner, whose role may read the audit log.
const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => state.client,
}));

const DAY = 86_400_000;

type Fixture = {
  shop: TestTenant;
  productId: string;
  /** The rental out now, and the one booked ahead. */
  out: { orderId: string; rentalId: string; unitId: string };
  ahead: { orderId: string; rentalId: string; unitId: string };
  /** The vehicle in repair from day 1 to day 13. */
  busy: string;
  unitIds: string[];
};

async function fixture(label: string, count: number): Promise<Fixture> {
  const shop = await createTenant(label, {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  const bike = await vehicle(shop, 1);
  // The rest in one statement, ids by the database's default.
  const tag = randomUUID().slice(0, 8);
  expect(
    sql(
      `insert into platform.units (tenant_id, product_id, location_id, plate)
       select '${shop.id}', '${bike.id}', '${shop.locationId}', 'LL-${tag}-' || g
       from generate_series(1, ${count - 1}) g;`,
    ).failed,
  ).toBe("");
  // A second product in the same shop, with one vehicle and one booking
  // ahead (below): the product's count must not take it in (PR 222's Fable
  // note a). Its vehicle is then put into repair, so the swap and assign
  // lists, which offer every active vehicle at the place, leave it out.
  const otherBike = await vehicle(shop, 1);
  for (const id of [bike.id, otherBike.id]) {
    const { error } = await shop.members.owner.db.rpc("save_product_pricing", {
      p_product_id: id,
      p_settings: {
        pricing_method: "per_period",
        price_amount: 30_000,
        price_period: "day",
      } as never,
    });
    if (error) throw new Error(error.message);
  }
  const set = await shop.members.owner.db.rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: { deposit_mode: "none" } as never,
  });
  if (set.error) throw new Error(set.error.message);

  // In repair over both bookings below, so neither can take it.
  const now = Date.now();
  const busy = sqlValue(
    `select id from platform.units where product_id = '${bike.id}' order by id desc limit 1;`,
  );
  expect(
    sql(
      `insert into platform.unit_blocks (tenant_id, unit_id, kind, period)
       values ('${shop.id}', '${busy}', 'downtime',
         tstzrange('${new Date(now + DAY).toISOString()}', '${new Date(now + 13 * DAY).toISOString()}'));`,
    ).failed,
  ).toBe("");

  const book = async (start: Date, end: Date, productId = bike.id) => {
    const answer = await bookAsStaff(
      shop.members.staff.db as unknown as StaffDb,
      shop.id,
      {
        channel: "walk_in",
        locationId: shop.locationId,
        customerId: await customer(shop),
        lines: [{ productId, start, end, quantity: 1 }],
        idempotencyKey: randomUUID(),
      },
    );
    if (!answer.ok) throw new Error(`book: ${JSON.stringify(answer)}`);
    const orderId = answer.booking_id;
    const rentalId = answer.lines[0].rental_ids[0];
    const unitId = sqlValue(
      `select b.unit_id from platform.unit_blocks b
       join platform.reservations r on r.id = b.reservation_id
       where r.rental_id = '${rentalId}';`,
    );
    return { orderId, rentalId, unitId };
  };
  const start = minutes(-60, now);
  const out = await book(start, new Date(start.getTime() + 3 * DAY));
  const picked = await shop.members.staff.db.rpc("pick_up" as never, {
    p_tenant_id: shop.id,
    p_order_id: out.orderId,
  } as never);
  expect(picked.error).toBeNull();
  expect(picked.data).toMatchObject({ ok: true });
  sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${out.orderId}';`);
  const ahead = await book(
    new Date(now + 10 * DAY),
    new Date(now + 12 * DAY),
  );
  await book(new Date(now + 10 * DAY), new Date(now + 12 * DAY), otherBike.id);
  expect(
    sql(`update platform.units set status = 'maintenance' where id = '${otherBike.units[0]}';`)
      .failed,
  ).toBe("");
  const unitIds = sqlValue(
    `select string_agg(id::text, ',' order by id) from platform.units where product_id = '${bike.id}';`,
  ).split(",");
  expect(unitIds).toHaveLength(count);
  return { shop, productId: bike.id, out, ahead, busy, unitIds };
}

let small: Fixture;
let large: Fixture;

beforeAll(async () => {
  [small, large] = await Promise.all([
    fixture("large-location-10", 10),
    fixture("large-location-1100", 1100),
  ]);
}, 180_000);
afterAll(async () => {
  await deleteTenant(small?.shop);
  await deleteTenant(large?.shop);
});

async function ctxOf(f: Fixture, orderId: string): Promise<ChangeContext> {
  const ctx = await changeContext(
    f.shop.members.staff.db as never,
    f.shop.id,
    orderId,
  );
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}

/** Every API address sent while `run` runs. */
async function addresses(run: () => Promise<unknown>): Promise<string[]> {
  const sent: string[] = [];
  const real = globalThis.fetch;
  const spy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url.includes("/rest/v1/")) sent.push(url);
    return real(input, init);
  });
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  return sent;
}

afterEach(() => {
  state.client = null;
});

describe.each([
  { size: 10, of: () => small },
  { size: 1100, of: () => large },
])("a place with $size vehicles (issue 134)", ({ size, of }) => {
  it(`the swap list is every free vehicle: ${size - 2}, without the one in repair`, async () => {
    const f = of();
    const ctx = await ctxOf(f, f.out.orderId);
    const offered = await swapUnitsFor(ctx, f.out.rentalId, new Date());
    const ids = offered.map((u) => u.unitId).sort();
    expect(ids).toHaveLength(size - 2);
    expect(ids).toEqual(
      f.unitIds.filter((id) => id !== f.out.unitId && id !== f.busy).sort(),
    );
    expect(ids).not.toContain(f.busy);
  });

  it(`the bike list is every vehicle, ${size}, all free but the one in repair`, async () => {
    const f = of();
    const ctx = await ctxOf(f, f.ahead.orderId);
    const list = await readOrderBikes(ctx.db, f.shop.id, { id: f.ahead.rentalId });
    if (!list.ok) throw new Error(JSON.stringify(list));
    expect(list.bikes.filter((b) => b.current).map((b) => b.unitId)).toEqual([f.ahead.unitId]);
    expect(list.bikes.map((b) => b.unitId).sort()).toEqual([...f.unitIds].sort());
    expect(list.bikes.filter((b) => !b.free).map((b) => b.unitId)).toEqual([f.busy]);
  });

  it("the Moto Mangos tab counts the product's two bookings ahead, not the other product's", async () => {
    const f = of();
    state.client = f.shop.members.owner.db;
    expect(await countUpcomingBookings(f.shop.id, f.productId)).toBe(2);
  });

  it("History has the newest change of the vehicle last in id order", async () => {
    const f = of();
    const last = f.unitIds[f.unitIds.length - 1];
    expect(
      sql(`update platform.units set notes = 'History ${size}' where id = '${last}';`).failed,
    ).toBe("");
    state.client = f.shop.members.owner.db;
    const rows = await getProductHistory(f.shop.id, f.productId, f.unitIds, 100);
    expect(rows.length).toBeLessThanOrEqual(100);
    expect(rows[0]).toMatchObject({
      entity: "units",
      entity_id: last,
      action: "update",
    });
  });
});

describe("the addresses stay the same length (issue 134)", () => {
  /** A date and time, with or without fractional seconds and a zone. */
  const TIMESTAMP = /\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}(:?\d{2})?)?/g;
  /**
   * The longest address each read sends, without the page's own `offset`
   * and `limit` (a later page's offset has more digits): with 1,100 units
   * the same as with 10, and short. Every timestamp counts as one placeholder:
   * Postgres prints them without trailing zeros, and the fixtures' times come
   * from Date.now().
   */
  async function longest(run: () => Promise<unknown>) {
    const sent = await addresses(run);
    expect(sent.length).toBeGreaterThan(0);
    return Math.max(
      ...sent.map((url) => {
        const u = new URL(url);
        u.searchParams.delete("offset");
        u.searchParams.delete("limit");
        u.search = new URLSearchParams(
          [...u.searchParams].map(([key, value]) => [key, value.replace(TIMESTAMP, "TIME")]),
        ).toString();
        return u.href.length;
      }),
    );
  }
  const lists = (f: Fixture) => async () => {
    await swapUnitsFor(await ctxOf(f, f.out.orderId), f.out.rentalId, new Date());
    await readOrderBikes((await ctxOf(f, f.ahead.orderId)).db, f.shop.id, { id: f.ahead.rentalId });
    state.client = f.shop.members.owner.db;
    await countUpcomingBookings(f.shop.id, f.productId);
  };

  it("swap, assign and the booking count: with 1,100 units as with 10, under 2,000 characters", async () => {
    const few = await longest(lists(small));
    const many = await longest(lists(large));
    expect(many).toBeLessThan(2_000);
    expect(many).toBe(few);
  });

  /**
   * The audit log has no link to `units` to join on: History asks for the
   * vehicles' rows 100 ids at a time, so its address
   * is bounded, not fixed: under 6,000 characters at any size (about 200
   * ids is where the API refuses).
   */
  it("History: every address under 6,000 characters with 1,100 units", async () => {
    const many = await longest(async () => {
      state.client = large.shop.members.owner.db;
      await getProductHistory(large.shop.id, large.productId, large.unitIds, 100);
    });
    expect(many).toBeLessThan(6_000);
  });
});
