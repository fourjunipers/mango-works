/**
 * The time between two rentals of a bike, for online bookings only
 * (migration 20270101003410; docs of the decision: online-booking.md §6, §7).
 *
 *   - Online: the bike must be free for the wanted time and the time between
 *     on BOTH sides. What the page shows (availability) and what books
 *     (create_order) give the same answer in every case here.
 *   - Staff are bound by nothing but the rule that two rentals never overlap.
 *   - Nothing of it is stored with a booking: a bike is blocked for exactly
 *     the rental's own time.
 *
 * The rental of every example: Monday 1 to Monday 8 March 2027, 10:00, at a
 * shop in Bangkok.
 */
import { readFileSync } from "node:fs";
import { exactlyOne } from "@mango/db/rows";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createCatalogEntry,
  createTenant,
  deleteTenant,
  forceListing,
  removeCatalogEntry,
  sql,
  sqlValue,
  type Db,
  type TestTenant,
} from "./helpers";
import { answer as answered, customer, order, service, vehicle, type Answer } from "./order-status";
import { extendRental, extension } from "./rental-changes";

vi.setConfig({ testTimeout: 60_000 });

let shop: TestTenant;
let catalogId: string;
const HOUR = 60;
const DAY = 24 * HOUR;
/** "08T10:00": that day of March 2027 on the shop's clock. */
const at = (text: string) => new Date(`2027-03-${text}:00+07:00`);
const staff = () => shop.members.staff.db;

beforeAll(async () => {
  shop = await createTenant("timebetween", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  catalogId = await createCatalogEntry("timebetween");
}, 120_000);
afterAll(async () => {
  await deleteTenant(shop);
  await removeCatalogEntry(catalogId);
});

/** A model switched on for Moto Mangos, `units` of its bikes to offer. */
async function list(product: string, units: number) {
  await service.from("products").update({ catalog_id: catalogId }).eq("id", product).throwOnError();
  const { error } = await forceListing(shop.id, product, {
    marketplace_listed: true,
    instant_units: units,
    request_units: 0,
  });
  if (error) throw new Error(error.message);
}

/** The shop's own time between, in minutes. */
function shopTime(after: number | null, before: number | null = null) {
  const done = sql(
    `update platform.tenants set buffer_after_minutes = ${after ?? "null"}, buffer_before_minutes = ${before ?? "null"} where id = '${shop.id}';`,
  );
  expect(done.failed).toBe("");
}

async function call(client: Db, fn: string, args: Record<string, unknown>): Promise<Answer> {
  const { data, error } = await client.rpc(fn as never, args as never);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as unknown as Answer;
}

/** The online way to book: the server, for the booking page or Moto Mangos. */
async function online(product: string, from: Date, to: Date, channel = "booking_page", hold = false) {
  return call(service, "create_order", {
    p_tenant_id: shop.id,
    p_order: {
      channel,
      mode: "instant",
      action: hold ? "hold" : "reserve",
      lines: [
        {
          product_id: product,
          location_id: shop.locationId,
          starts_at: from.toISOString(),
          ends_at: to.toISOString(),
          quantity: 1,
        },
      ],
    },
  });
}

/** The counter's way, refused or not. */
async function counter(product: string, from: Date, to: Date, unit?: string) {
  return call(staff(), "create_order", {
    p_tenant_id: shop.id,
    p_order: {
      channel: "walk_in",
      mode: "staff",
      action: "reserve",
      lines: [
        {
          product_id: product,
          location_id: shop.locationId,
          starts_at: from.toISOString(),
          ends_at: to.toISOString(),
          quantity: 1,
          ...(unit ? { unit_ids: [unit] } : {}),
        },
      ],
    },
  });
}

async function free(client: Db, product: string, from: Date, to: Date, more: Record<string, unknown> = {}) {
  const { data, error } = await client.rpc("availability", {
    p_tenant_id: shop.id,
    p_items: [
      {
        product_id: product,
        location_id: shop.locationId,
        starts_at: from.toISOString(),
        ends_at: to.toISOString(),
        ...more,
      },
    ] as never,
  });
  if (error) throw new Error(error.message);
  return (data as unknown as { available: number }[])[0].available;
}

/** The line staff read: when the bike's next booking begins, or null. */
async function nextPickup(item: Record<string, unknown>, client: Db = staff()) {
  const { data, error } = await client.rpc("next_pickups" as never, {
    p_tenant_id: shop.id,
    p_items: [item],
  } as never);
  if (error) throw new Error((error as { message: string }).message);
  const [one] = data as unknown as { next_pickup: string | null }[];
  return one.next_pickup === null ? null : new Date(one.next_pickup).toISOString();
}
const wanted = (product: string, from: Date, to: Date, unit?: string) => ({
  product_id: product,
  location_id: shop.locationId,
  starts_at: from.toISOString(),
  ends_at: to.toISOString(),
  ...(unit ? { unit_id: unit } : {}),
});

/** A model of `count` bikes with the rental of the examples on one of them. */
async function rented(after: number | null, count = 1, from = at("01T10:00"), to = at("08T10:00")) {
  const bike = await vehicle(shop, count, after === null ? {} : { after });
  const made = await order(shop, [{ product: bike.id, from, to }]);
  return { ...bike, ...made };
}

/** Shown to an online customer, then booked by one: both say the same. */
async function shownAndBooked(product: string, from: Date, to: Date, channel?: string) {
  const shown = await free(service, product, from, to);
  const answer = await online(product, from, to, channel);
  expect(answer.ok, `shown ${shown}, booked ${JSON.stringify(answer)}`).toBe(shown > 0);
  if (!answer.ok) expect(answer.reason).toBe("unavailable");
  return answer.ok;
}

const blockOf = (orderId: string) =>
  sqlValue(
    `select string_agg((b.period = tstzrange(r.starts_at, r.ends_at, '[)') and r.block_period = b.period)::text, ',') from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id where r.booking_id = '${orderId}';`,
  );

describe("back on Monday 10:00, 24 hours between", () => {
  it("online: a pickup on Tuesday 09:59 is refused, 10:00 is booked", async () => {
    const bike = await rented(DAY);
    expect(await shownAndBooked(bike.id, at("09T09:59"), at("11T10:00"))).toBe(false);
    expect(await shownAndBooked(bike.id, at("09T10:00"), at("11T10:00"))).toBe(true);
  });

  it("staff: Monday 10:30 is free and booked, 09:59 is refused", async () => {
    const bike = await rented(DAY);
    expect(await free(staff(), bike.id, at("08T09:59"), at("08T18:00"))).toBe(0);
    expect(await counter(bike.id, at("08T09:59"), at("08T18:00"))).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(await free(staff(), bike.id, at("08T10:30"), at("08T18:00"))).toBe(1);
    expect(await counter(bike.id, at("08T10:30"), at("08T18:00"))).toMatchObject({ ok: true });
  });

  it("nothing is stored with a booking, online or at the counter: the bike is blocked for the rental's own time", async () => {
    const bike = await rented(DAY);
    expect(blockOf(bike.orderId)).toBe("true");
    const answer = await online(bike.id, at("12T10:00"), at("14T10:00"));
    expect(answer.ok).toBe(true);
    expect(blockOf(String(answer.order_id))).toBe("true");
  });
});

describe("the other way round: the next pickup is on Saturday 6 March at 10:00", () => {
  const next = () => rented(DAY, 1, at("06T10:00"), at("08T10:00"));

  it("online: a return on Friday 10:01 is refused, 10:00 is booked", async () => {
    const bike = await next();
    expect(await shownAndBooked(bike.id, at("03T10:00"), at("05T10:01"))).toBe(false);
    expect(await shownAndBooked(bike.id, at("03T10:00"), at("05T10:00"))).toBe(true);
  });

  it("staff: until Saturday 10:00 with the line, 10:01 is refused", async () => {
    const bike = await next();
    expect(await nextPickup(wanted(bike.id, at("03T10:00"), at("06T10:00")))).toBe(
      at("06T10:00").toISOString(),
    );
    expect(await counter(bike.id, at("03T10:00"), at("06T10:01"))).toMatchObject({ ok: false });
    expect(await counter(bike.id, at("03T10:00"), at("06T10:00"))).toMatchObject({ ok: true });
  });
});

describe("whose time counts", () => {
  it("the model's own time wins over the shop's, 0 included; a model with none has the shop's", async () => {
    shopTime(DAY);
    try {
      const own = await rented(2 * HOUR);
      expect(await shownAndBooked(own.id, at("08T11:59"), at("09T10:00"))).toBe(false);
      expect(await shownAndBooked(own.id, at("08T12:00"), at("09T10:00"))).toBe(true);
      const zero = await rented(0);
      expect(await shownAndBooked(zero.id, at("08T09:59"), at("09T10:00"))).toBe(false);
      expect(await shownAndBooked(zero.id, at("08T10:00"), at("09T10:00"))).toBe(true);
      const none = await rented(null);
      expect(await shownAndBooked(none.id, at("09T09:59"), at("11T10:00"))).toBe(false);
      expect(await shownAndBooked(none.id, at("09T10:00"), at("11T10:00"))).toBe(true);
    } finally {
      shopTime(null);
    }
  });

  it("no time anywhere: back to back online", async () => {
    const bike = await rented(null);
    expect(await shownAndBooked(bike.id, at("08T10:00"), at("09T10:00"))).toBe(true);
  });

  it("a member asking for an online customer (Check a price) sees what the customer would; an unknown word is refused", async () => {
    const bike = await rented(DAY);
    const span = [at("08T10:30"), at("08T18:00")] as const;
    expect(await free(staff(), bike.id, ...span, { online: true })).toBe(0);
    expect(await free(staff(), bike.id, ...span, { online: false })).toBe(1);
    // The server always asks for an online customer.
    expect(await free(service, bike.id, ...span, { online: false })).toBe(0);
    await expect(free(staff(), bike.id, ...span, { online: "yes" })).rejects.toThrow("invalid_request");
  });

  it("downtime counts as anything else on the bike: not within the time between, on either side", async () => {
    const bike = await vehicle(shop, 1, { after: DAY });
    const made = sql(
      `insert into platform.unit_blocks (tenant_id, unit_id, kind, period) values ('${shop.id}', '${bike.units[0]}', 'downtime', tstzrange('${at("08T10:00").toISOString()}', '${at("10T10:00").toISOString()}', '[)'));`,
    );
    expect(made.failed).toBe("");
    expect(await shownAndBooked(bike.id, at("05T10:00"), at("07T10:01"))).toBe(false);
    expect(await shownAndBooked(bike.id, at("11T09:59"), at("12T10:00"))).toBe(false);
    expect(await shownAndBooked(bike.id, at("05T10:00"), at("07T10:00"))).toBe(true);
    expect(await shownAndBooked(bike.id, at("11T10:00"), at("12T10:00"))).toBe(true);
  });
});

describe("two customers at the same moment", () => {
  it("one bike, rentals that don't overlap but are too close: one booking, ten times over", async () => {
    for (let round = 0; round < 10; round++) {
      const bike = await vehicle(shop, 1, { after: DAY });
      const answers = await Promise.all([
        online(bike.id, at("01T10:00"), at("03T10:00")),
        online(bike.id, at("04T09:00"), at("06T10:00")),
      ]);
      expect(answers.filter((a) => a.ok)).toHaveLength(1);
      expect(answers.find((a) => !a.ok)).toMatchObject({ reason: "unavailable" });
    }
  });

  it("one order with both rentals of the one bike: too close is refused, far enough is booked", async () => {
    const bike = await vehicle(shop, 1, { after: DAY });
    const two = (second: Date) =>
      call(service, "create_order", {
        p_tenant_id: shop.id,
        p_order: {
          channel: "booking_page",
          mode: "instant",
          action: "reserve",
          lines: [
            [at("01T10:00"), at("03T10:00")],
            [second, at("08T10:00")],
          ].map(([from, to]) => ({
            product_id: bike.id,
            location_id: shop.locationId,
            starts_at: from.toISOString(),
            ends_at: to.toISOString(),
            quantity: 1,
          })),
        },
      });
    expect(await two(at("04T09:59"))).toMatchObject({ ok: false, reason: "unavailable", line: 1 });
    expect(await two(at("04T10:00"))).toMatchObject({ ok: true });
  });
});

describe("late, or in repair: never offered online, whatever the time between", () => {
  it("a bike out past its end, with 0 hours; then back late: the time counts from the real return", async () => {
    const bike = await vehicle(shop, 1, { after: 0 });
    const now = Date.now();
    const made = await order(shop, [
      { product: bike.id, from: new Date(now - 2 * DAY * 60_000), to: new Date(now - 60 * 60_000) },
    ]);
    expect(
      await call(staff(), "pick_up", { p_tenant_id: shop.id, p_order_id: made.orderId }),
    ).toMatchObject({ ok: true });
    const later = [new Date(now + 5 * DAY * 60_000), new Date(now + 6 * DAY * 60_000)] as const;
    expect(await shownAndBooked(bike.id, ...later)).toBe(false);
    expect(
      await call(staff(), "return_rental", {
        p_tenant_id: shop.id,
        p_order_id: made.orderId,
        p_rental_id: made.rentalIds[0],
        p_request: { waive_reason: "Flat tyre" },
      }),
    ).toMatchObject({ ok: true });
    await service.from("products").update({ buffer_after_minutes: DAY }).eq("id", bike.id).throwOnError();
    const back = new Date(
      sqlValue(`select to_json(returned_at) #>> '{}' from platform.rentals where id = '${made.rentalIds[0]}';`),
    ).getTime();
    const from = (extra: number) => new Date(back + DAY * 60_000 + extra);
    const to = new Date(back + 4 * DAY * 60_000);
    expect(await shownAndBooked(bike.id, from(-60_000), to)).toBe(false);
    expect(await shownAndBooked(bike.id, from(60_000), to)).toBe(true);
  });

  it("a bike in repair, with 0 hours", async () => {
    const bike = await vehicle(shop, 1, { after: 0 });
    await service.from("units").update({ status: "maintenance" }).eq("id", bike.units[0]).throwOnError();
    expect(await shownAndBooked(bike.id, at("01T10:00"), at("02T10:00"))).toBe(false);
  });
});

describe("a bike that staff are waiting for (an order saved short)", () => {
  it("one bike, 24 hours between, a staff order from Friday 20:00 saved 1 short: Wednesday 10:00 to Friday 10:00 is not shown and not booked online; for staff the count is as before", async () => {
    sql(`update platform.tenants set allow_overbooking = true where id = '${shop.id}';`);
    try {
      const bike = await vehicle(shop, 1, { after: DAY });
      const spare = await vehicle(shop, 1, { after: DAY });
      for (const { id } of [bike, spare]) {
        // Out from Saturday 10:00: a full day after Friday 10:00.
        expect(await counter(id, at("13T10:00"), at("15T10:00"))).toMatchObject({ ok: true });
      }
      const wednesday = [at("10T10:00"), at("12T10:00")] as const;
      expect(await free(service, bike.id, ...wednesday)).toBe(1);
      expect(await counter(bike.id, at("12T20:00"), at("14T10:00"))).toMatchObject({ ok: true });
      expect(
        sqlValue(`select sum(shortage) from platform.reservations where product_id = '${bike.id}' and state = 'reserved';`),
      ).toBe("1");
      // Shown, then booked, by the booking page and by Moto Mangos.
      expect(await free(service, bike.id, ...wednesday)).toBe(0);
      expect(await online(bike.id, ...wednesday)).toMatchObject({ ok: false, reason: "unavailable" });
      await list(bike.id, 1);
      expect(await online(bike.id, ...wednesday, "marketplace")).toMatchObject({ ok: false, reason: "unavailable" });
      // Without the order that is short, the same days are booked.
      expect(await online(spare.id, ...wednesday)).toMatchObject({ ok: true });
      // Staff: only what is owed in the rental's own time counts.
      expect(await free(staff(), bike.id, ...wednesday)).toBe(1);
      expect(await free(staff(), bike.id, at("12T19:00"), at("12T21:00"))).toBe(0);
      expect(await counter(bike.id, ...wednesday)).toMatchObject({ ok: true });
    } finally {
      sql(`update platform.tenants set allow_overbooking = false where id = '${shop.id}';`);
    }
  });
});

describe("which bike staff get", () => {
  it("the best fit, as before: the bike back last, also when that is closer than the time between", async () => {
    // One bike back on Monday 10:00 (the closest fit), the other never out.
    const bike = await rented(DAY, 2);
    const close = bike.unitIds[0][0];
    const other = bike.units.find((u) => u !== close)!;
    const span = [at("08T10:30"), at("08T18:00")] as const;
    const first = await counter(bike.id, ...span);
    expect((first.lines as { unit_ids: string[] }[])[0].unit_ids).toEqual([close]);
    const second = await counter(bike.id, ...span);
    expect((second.lines as { unit_ids: string[] }[])[0].unit_ids).toEqual([other]);
  });
});

describe("the line for staff: Next pickup of this bike", () => {
  it("New order: the bike named, or the one it would get; none when there is time enough, or no time is set", async () => {
    // One bike with a pickup on Tuesday 09:00.
    const bike = await rented(DAY, 1, at("09T09:00"), at("12T10:00"));
    const tuesday = at("09T09:00").toISOString();
    expect(await nextPickup(wanted(bike.id, at("08T10:30"), at("08T18:00")))).toBe(tuesday);
    expect(await nextPickup(wanted(bike.id, at("08T10:30"), at("08T18:00"), bike.units[0]))).toBe(tuesday);
    expect(await nextPickup(wanted(bike.id, at("07T10:00"), at("08T09:00")))).toBeNull();
    expect(await nextPickup(wanted(bike.id, at("07T10:00"), at("08T09:01")))).toBe(tuesday);
    const none = await rented(null, 1, at("09T09:00"), at("12T10:00"));
    expect(await nextPickup(wanted(none.id, at("08T10:30"), at("08T18:00")))).toBeNull();
  });

  it("New order: the bike it speaks of is the bike the order gets", async () => {
    // Two bikes, one with a pickup on Tuesday 09:00: the best fit.
    const bike = await rented(DAY, 2, at("09T09:00"), at("12T10:00"));
    const close = bike.unitIds[0][0];
    const other = bike.units.find((u) => u !== close)!;
    const span = [at("08T10:30"), at("08T18:00")] as const;
    const tuesday = at("09T09:00").toISOString();
    expect(await nextPickup(wanted(bike.id, ...span))).toBe(tuesday);
    expect(await nextPickup(wanted(bike.id, ...span, other))).toBeNull();
    const made = await counter(bike.id, ...span);
    expect((made.lines as { unit_ids: string[] }[])[0].unit_ids).toEqual([close]);
    expect(await nextPickup(wanted(bike.id, ...span))).toBeNull();
  });

  it("New order with several lines: the second bike it would get, and never one another line names", async () => {
    // Three bikes: one with a pickup on Tuesday 09:00, two never out.
    const bike = await rented(DAY, 3, at("09T09:00"), at("12T10:00"));
    const base = wanted(bike.id, at("08T10:30"), at("08T18:00"));
    const tuesday = at("09T09:00").toISOString();
    expect(await nextPickup({ ...base, nth: 1, not_unit_ids: [] })).toBe(tuesday);
    expect(await nextPickup({ ...base, nth: 2 })).toBeNull();
    expect(await nextPickup({ ...base, nth: 1, not_unit_ids: [bike.unitIds[0][0]] })).toBeNull();
    expect(await nextPickup({ ...base, nth: 4 })).toBeNull();
    await expect(nextPickup({ ...base, not_unit_ids: "x" })).rejects.toThrow("invalid_request");
  });

  it("Extend and Change dates: by the rental, its own booking not counted", async () => {
    const bike = await vehicle(shop, 1, { after: DAY });
    const mine = await order(shop, [{ product: bike.id, from: at("05T10:00"), to: at("07T10:00") }]);
    await order(shop, [{ product: bike.id, from: at("09T09:00"), to: at("12T10:00") }]);
    const ask = (from: Date, to: Date) =>
      nextPickup({ rental_id: mine.rentalIds[0], starts_at: from.toISOString(), ends_at: to.toISOString() });
    expect(await ask(at("05T10:00"), at("08T09:00"))).toBeNull();
    expect(await ask(at("05T10:00"), at("08T10:00"))).toBe(at("09T09:00").toISOString());
    expect(await ask(at("06T10:00"), at("09T09:00"))).toBe(at("09T09:00").toISOString());
  });

  it("only for the shop's own team, and it says nothing but the time", async () => {
    const bike = await rented(DAY, 1, at("09T09:00"), at("12T10:00"));
    const other = await createTenant("timebetween-other");
    try {
      await expect(
        nextPickup(wanted(bike.id, at("08T10:30"), at("08T18:00")), other.members.owner.db),
      ).rejects.toThrow("not_allowed");
    } finally {
      await deleteTenant(other);
    }
    const { data } = await staff().rpc("next_pickups" as never, {
      p_tenant_id: shop.id,
      p_items: [wanted(bike.id, at("08T10:30"), at("08T18:00"))],
    } as never);
    expect(Object.keys((data as unknown as object[])[0])).toEqual(["next_pickup"]);
  });
});

const extend = (orderId: string, rentalId: string, product: string, was: Date, end: Date) =>
  answered(
    extendRental(staff(), shop, orderId, rentalId, {
      was_ends_at: was.toISOString(),
      ends_at: end.toISOString(),
      charges: extension(product, was, end, 100),
    }),
  );

describe("Extend", () => {
  it("into the time between: goes; into the next rental: refused", async () => {
    const bike = await vehicle(shop, 1, { after: DAY });
    const now = Date.now();
    const start = new Date(now - 60 * 60_000);
    const end = new Date(now + DAY * 60_000);
    const mine = await order(shop, [{ product: bike.id, from: start, to: end }], { charge: 100 });
    expect(
      await call(staff(), "pick_up", { p_tenant_id: shop.id, p_order_id: mine.orderId }),
    ).toMatchObject({ ok: true });
    const next = new Date(end.getTime() + 25 * 60 * 60_000);
    expect(await online(bike.id, next, new Date(next.getTime() + DAY * 60_000))).toMatchObject({ ok: true });
    const into = new Date(end.getTime() + 24 * 60 * 60_000);
    const over = new Date(next.getTime() + 60_000);
    expect(await extend(mine.orderId, mine.rentalIds[0], bike.id, end, over)).toMatchObject({
      ok: false,
      reason: "unit_taken",
    });
    expect(await extend(mine.orderId, mine.rentalIds[0], bike.id, end, into)).toMatchObject({ ok: true });
  });
});

describe("a booking made before this change keeps the time it stored", () => {
  it("staff and online still find the bike taken in it, as on the day it was made", async () => {
    const bike = await rented(DAY);
    const wide = sql(`
      begin;
      update platform.unit_blocks set period = tstzrange(lower(period), upper(period) + interval '24 hours', '[)')
        where reservation_id = '${bike.reservationIds[0]}';
      update platform.reservations set block_period = tstzrange(lower(block_period), upper(block_period) + interval '24 hours', '[)')
        where id = '${bike.reservationIds[0]}';
      commit;`);
    expect(wide.failed).toBe("");
    expect(await free(staff(), bike.id, at("09T09:59"), at("09T18:00"))).toBe(0);
    expect(await free(staff(), bike.id, at("09T10:00"), at("09T18:00"))).toBe(1);
    // Online never sooner than before: the stored day and the time between.
    expect(await shownAndBooked(bike.id, at("10T09:59"), at("12T10:00"))).toBe(false);
    expect(await shownAndBooked(bike.id, at("10T10:00"), at("12T10:00"))).toBe(true);
  });
});

describe("Moto Mangos", () => {
  async function listed(after: number | null, bikes: number, units: number) {
    const bike = await vehicle(shop, bikes, after === null ? {} : { after });
    await list(bike.id, units);
    return bike;
  }
  const mango = (product: string, from: Date, to: Date) => online(product, from, to, "marketplace");

  it("keeps the same distance, on both sides", async () => {
    const bike = await listed(DAY, 1, 1);
    expect(await counter(bike.id, at("05T10:00"), at("08T10:00"))).toMatchObject({ ok: true });
    for (const [from, to, ok] of [
      ["09T09:59", "11T10:00", false],
      ["02T10:00", "04T10:01", false],
      ["09T10:00", "11T10:00", true],
      ["02T10:00", "04T10:00", true],
    ] as const)
      expect((await mango(bike.id, at(from), at(to))).ok, `${from} to ${to}`).toBe(ok);
  });

  it("its limit counts two of its rentals closer than the time between as two at once, as before", async () => {
    // Four bikes, two of them for Moto Mangos. Two rentals an hour apart.
    const bike = await listed(DAY, 4, 2);
    expect(await mango(bike.id, at("01T10:00"), at("03T10:00"))).toMatchObject({ ok: true });
    expect(await mango(bike.id, at("03T11:00"), at("05T10:00"))).toMatchObject({ ok: true });
    expect(await mango(bike.id, at("02T10:00"), at("04T10:00"))).toMatchObject({
      ok: false,
      reason: "cap_reached",
    });
    const { data } = await service.rpc("availability", {
      p_tenant_id: shop.id,
      p_items: [wanted(bike.id, at("02T10:00"), at("04T10:00"))] as never,
    });
    expect((data as unknown as { marketplace: object }[])[0].marketplace).toMatchObject({
      mm_held: 2,
      mm_instant: 2,
    });
    // A rental a full day clear of the first counts only the second.
    expect(await mango(bike.id, at("04T10:00"), at("06T10:00"))).toMatchObject({ ok: true });
  });
});

describe("staff change an order from the booking page like any other", () => {
  async function booked(channel = "booking_page", hold = false) {
    const bike = await vehicle(shop, 2, { after: DAY });
    const answer = await online(bike.id, at("01T10:00"), at("03T10:00"), channel, hold);
    expect(answer).toMatchObject({ ok: true });
    const lines = answer.lines as { rental_id: string; unit_ids: string[] }[];
    return { bike, orderId: String(answer.order_id), rentalId: lines[0].rental_id, unit: lines[0].unit_ids[0] };
  }
  const dates = (orderId: string, rentalId: string, from: Date, to: Date, pricedAs = "booked") =>
    call(staff(), "change_rental_dates", {
      p_tenant_id: shop.id,
      p_order_id: orderId,
      p_request: {
        priced_as: pricedAs,
        rentals: [{ rental_id: rentalId, starts_at: from.toISOString(), ends_at: to.toISOString() }],
      },
    });
  const customerTo = async (orderId: string) =>
    call(staff(), "save_order", {
      p_tenant_id: shop.id,
      p_order_id: orderId,
      p_request: { customer_id: await customer(shop) },
    });
  const addLine = (orderId: string, product: string, from: Date, to: Date, unit?: string) =>
    call(staff(), "add_to_order", {
      p_tenant_id: shop.id,
      p_order_id: orderId,
      p_request: {
        lines: [
          {
            product_id: product,
            location_id: shop.locationId,
            starts_at: from.toISOString(),
            ends_at: to.toISOString(),
            quantity: 1,
            ...(unit ? { unit_ids: [unit] } : {}),
          },
        ],
      },
    });

  it("dates, bike, customer and one more bike, also too close for online and by name", async () => {
    const o = await booked();
    // The next rental of the bike, on Friday 10:00.
    const other = o.bike.units.find((u) => u !== o.unit)!;
    expect(await counter(o.bike.id, at("05T10:00"), at("07T10:00"), o.unit)).toMatchObject({ ok: true });
    expect(await dates(o.orderId, o.rentalId, at("01T10:00"), at("05T09:00"))).toMatchObject({ ok: true });
    expect(await customerTo(o.orderId)).toMatchObject({ ok: true });
    expect(await addLine(o.orderId, o.bike.id, at("01T10:00"), at("05T09:30"), other)).toMatchObject({ ok: true });
  });

  /** Every change staff can ask for, but the cancel and the confirm. */
  const changes = (o: { bike: { id: string; units: string[] }; orderId: string; rentalId: string; unit: string }) => {
    const other = o.bike.units.find((u) => u !== o.unit)!;
    const ask = (fn: string, more: Record<string, unknown>) => () =>
      call(staff(), fn, { p_tenant_id: shop.id, p_order_id: o.orderId, ...more });
    return {
      dates: () => dates(o.orderId, o.rentalId, at("01T10:00"), at("04T10:00")),
      bike: ask("assign_order_units", { p_rental_id: o.rentalId, p_unit_ids: [other] }),
      // As the order page adds them: to a held order through save_order(), to a booked one through add_to_order().
      extras: (held = false) =>
        held
          ? ask("save_order", {
              p_request: { lines: [{ ...wanted(o.bike.id, at("10T10:00"), at("11T10:00")), quantity: 1 }] },
            })()
          : addLine(o.orderId, o.bike.id, at("10T10:00"), at("11T10:00")),
      customer: () => customerTo(o.orderId),
      "one bike off": ask("cancel_rental", { p_rental_id: o.rentalId, p_request: { priced_as: "booked" } }),
    };
  };
  const all = (orderId: string) =>
    sql(`select jsonb_build_object(
      'order', (select to_jsonb(o) from platform.orders o where o.id = '${orderId}'),
      'rentals', (select jsonb_agg(to_jsonb(n) order by n.id) from platform.rentals n where n.order_id = '${orderId}'),
      'reservations', (select jsonb_agg(to_jsonb(r) order by r.id) from platform.reservations r where r.booking_id = '${orderId}'),
      'blocks', (select jsonb_agg(to_jsonb(b) order by b.id) from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id where r.booking_id = '${orderId}'),
      'charges', (select jsonb_agg(to_jsonb(c) order by c.id) from platform.order_charges c where c.order_id = '${orderId}'));`).out;

  it("still held (not paid or confirmed yet): every change and the confirm are refused online_hold, with nothing written; the cancel works", async () => {
    const o = await booked("booking_page", true);
    const before = all(o.orderId);
    for (const [what, change] of Object.entries(changes(o)))
      expect(await change(true), what).toMatchObject({ ok: false, reason: "online_hold" });
    expect(await changes(o).extras()).toMatchObject({ ok: false, reason: "not_booked" });
    expect(
      await call(staff(), "swap_order_coupon", {
        p_tenant_id: shop.id,
        p_order_id: o.orderId,
        p_request: { priced_as: "booked", coupon_id: null, coupon_amount: null },
      }),
      "coupon",
    ).toMatchObject({ ok: false, reason: "online_hold" });
    for (const role of ["staff", "manager", "owner"] as const)
      expect(
        await call(shop.members[role].db, "confirm_order", { p_tenant_id: shop.id, p_order_id: o.orderId }),
        role,
      ).toMatchObject({ ok: false, reason: "online_hold" });
    expect(all(o.orderId)).toBe(before);
    expect(
      await call(staff(), "cancel_order", { p_tenant_id: shop.id, p_order_id: o.orderId }),
    ).toMatchObject({ ok: true });
    expect(sqlValue(`select status from platform.orders where id = '${o.orderId}';`)).toBe("canceled");
  });

  it("the server confirms the hold, and then each of the same changes works", async () => {
    for (const what of ["dates", "bike", "extras", "customer", "one bike off"] as const) {
      const o = await booked("booking_page", true);
      expect(
        await call(service, "confirm_order", { p_tenant_id: shop.id, p_order_id: o.orderId }),
      ).toMatchObject({ ok: true });
      if (what === "one bike off") {
        // The last one is the cancel's: a second is added first, then taken off.
        const added = await changes(o).extras();
        o.rentalId = (added.lines as { rental_id?: string; rental_ids?: string[] }[])[0].rental_id ?? "";
      }
      const answer = await changes(o)[what]();
      expect(answer, `${what}: ${JSON.stringify(answer)}`).toMatchObject({ ok: true });
    }
  });

  it("the team's own hold is changed and confirmed as before", async () => {
    const bike = await vehicle(shop, 2, { after: DAY });
    const made = await call(staff(), "create_order", {
      p_tenant_id: shop.id,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "hold",
        lines: [{ ...wanted(bike.id, at("01T10:00"), at("03T10:00")), quantity: 1 }],
      },
    });
    expect(made).toMatchObject({ ok: true });
    expect(await customerTo(String(made.order_id))).toMatchObject({ ok: true });
    expect(
      await call(staff(), "confirm_order", { p_tenant_id: shop.id, p_order_id: String(made.order_id) }),
    ).toMatchObject({ ok: true });
  });

  it("a Moto Mangos order, and one of the api, stay closed to them", async () => {
    for (const channel of ["marketplace", "api"]) {
      const bike = await vehicle(shop, 2, { after: DAY });
      await list(bike.id, 2);
      const answer = await online(bike.id, at("01T10:00"), at("03T10:00"), channel);
      expect(answer, channel).toMatchObject({ ok: true });
      const id = String(answer.order_id);
      const rental = (answer.lines as { rental_id: string }[])[0].rental_id;
      const refused = { ok: false, reason: "not_allowed" };
      expect(await dates(id, rental, at("01T10:00"), at("04T10:00")), channel).toMatchObject(refused);
      expect(await customerTo(id), channel).toMatchObject(refused);
      expect(await addLine(id, bike.id, at("01T10:00"), at("03T10:00")), channel).toMatchObject(refused);
    }
  });

  it("a member still can't make an order for the booking page, and a mechanic or driver changes none", async () => {
    const o = await booked();
    const { data } = await staff().rpc("create_order", {
      p_tenant_id: shop.id,
      p_order: {
        channel: "booking_page",
        mode: "instant",
        action: "reserve",
        lines: [{ ...wanted(o.bike.id, at("20T10:00"), at("21T10:00")), quantity: 1 }],
      } as never,
    });
    expect(data).toMatchObject({ ok: false, reason: "not_allowed" });
    for (const role of ["mechanic", "driver"] as const)
      expect(
        await call(shop.members[role].db, "change_rental_dates", {
          p_tenant_id: shop.id,
          p_order_id: o.orderId,
          p_request: {
            priced_as: "booked",
            rentals: [
              { rental_id: o.rentalId, starts_at: at("01T10:00").toISOString(), ends_at: at("04T10:00").toISOString() },
            ],
          },
        }),
        role,
      ).toMatchObject({ ok: false, reason: "not_allowed" });
  });

  it("the server's own additions to it keep the distance", async () => {
    const o = await booked();
    const other = o.bike.units.find((u) => u !== o.unit)!;
    expect(await counter(o.bike.id, at("04T09:00"), at("07T10:00"), other)).toMatchObject({ ok: true });
    const { data } = await exactlyOne(service.from("orders").select("channel").eq("id", o.orderId));
    expect(data!.channel).toBe("booking_page");
    expect(
      await call(service, "add_to_order", {
        p_tenant_id: shop.id,
        p_order_id: o.orderId,
        p_request: { lines: [{ ...wanted(o.bike.id, at("01T10:00"), at("03T10:00")), quantity: 1 }] },
      }),
    ).toMatchObject({ ok: false, reason: "unavailable" });
  });
});

describe("the settings a shop has stored when the migration runs", () => {
  it("'before' is added to 'after' once, for the shop and for each model with a time of its own: the same distance as before", async () => {
    const text = readFileSync(
      "../../supabase/migrations/20270101003410_platform_time_between.sql",
      "utf8",
    );
    const fold = /-- \[fold\]\n([\s\S]*?)-- \[\/fold\]/.exec(text)![1];
    const models = {
      none: await vehicle(shop),
      after: await vehicle(shop),
      before: await vehicle(shop),
      both: await vehicle(shop),
      zero: await vehicle(shop),
    };
    const set = (id: string, before: string, after: string) =>
      `update platform.products set buffer_before_minutes = ${before}, buffer_after_minutes = ${after} where id = '${id}';`;
    const read = `select string_agg(coalesce(p.buffer_before_minutes::text, '-') || '/' || coalesce(p.buffer_after_minutes::text, '-'), ' ' order by array_position(array[${Object.values(
      models,
    )
      .map((m) => `'${m.id}'`)
      .join(",")}]::uuid[], p.id)) from platform.products p where p.id in (${Object.values(models)
      .map((m) => `'${m.id}'`)
      .join(",")});`;
    const run = (before: string, after: string) => {
      const ran = sql(`begin;
        update platform.tenants set buffer_before_minutes = ${before}, buffer_after_minutes = ${after} where id = '${shop.id}';
        ${set(models.after.id, "null", "300")}
        ${set(models.before.id, "60", "null")}
        ${set(models.both.id, "60", "300")}
        ${set(models.zero.id, "0", "0")}
        ${fold}
        select coalesce(buffer_before_minutes::text, '-') || '/' || coalesce(buffer_after_minutes::text, '-') from platform.tenants where id = '${shop.id}';
        ${read}
        rollback;`);
      expect(ran.failed).toBe("");
      return ran.out.split("\n").filter((line) => line.includes("/"));
    };
    // The shop: 2 hours before, 24 after. Shop, then none, after, before, both, zero.
    expect(run("120", "1440")).toEqual(["-/1560", "-/- -/420 -/1500 -/360 -/0"]);
    // A shop with only "after": nothing changes but the models with a "before".
    expect(run("null", "1440")).toEqual(["-/1440", "-/- -/300 -/1500 -/360 -/0"]);
  });
});
