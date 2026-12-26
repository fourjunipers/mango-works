/**
 * Pick up before the booked start (20270101004030; Mark, 25 Dec 2026): from
 * 60 minutes before it simply works, earlier it asks once, and never when
 * the bike is with somebody else, booked in between or in repair. The price
 * and the booked dates stay; the bike is taken from now on.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { blockWith, chargesOf } from "./order-edits";
import {
  answer,
  between,
  blockOf,
  iso,
  minutes,
  order,
  pickUp,
  reservationStates,
  returnRental,
  revertPickup,
  revertReturn,
  runOut,
  vehicle,
} from "./order-status";
import { online } from "./restore-online";

let shop: TestTenant;
const DAY = 1440;
const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;

beforeAll(async () => {
  shop = await createTenant("early-pickup");
}, 60_000);
afterAll(() => deleteTenant(shop));

const booked = async (from: number, to = 3 * DAY) => {
  const bike = await vehicle(shop);
  const at = span(from, to);
  const o = await order(shop, [{ product: bike.id, unit: bike.units[0], ...at }], { charge: 75_000 });
  return { ...o, ...at, bike };
};
/** Both ends from one reading of the clock. */
const span = (a: number, b: number) => {
  const { start, end } = between(a, b);
  return { from: start, to: end };
};
const lowerOf = (reservationId: string) => Date.parse(blockOf(reservationId).split("|")[0]);
const dates = (o: { rentalIds: string[] }) =>
  sqlValue(
    `select concat_ws('|', n.starts_at, n.ends_at, r.starts_at, r.ends_at, r.block_period) from platform.rentals n join platform.reservations r on r.rental_id = n.id where n.id = '${o.rentalIds[0]}';`,
  );

describe("from 60 minutes before the start", () => {
  it("staff simply hand over: the bike is taken from now, the dates and the price stay, the real time is stored", async () => {
    const o = await booked(55);
    const charges = chargesOf(o.orderId);
    const was = dates(o);
    const before = Date.now();
    const got = await answer(pickUp(staff(), shop, o.orderId));
    expect(got).toMatchObject({ ok: true, state: "picked_up" });
    const lower = lowerOf(o.reservationIds[0]);
    expect(Math.abs(lower - before)).toBeLessThan(60_000);
    expect(blockOf(o.reservationIds[0]).split("|")[1]).toBe(iso(o.to));
    expect(dates(o)).toBe(was);
    expect(chargesOf(o.orderId)).toEqual(charges);
    expect(Math.abs(Date.parse(got.picked_up_at as string) - before)).toBeLessThan(60_000);
    // Nobody else is given the bike for the hour before the start.
    expect(
      await blockWith(shop, o.bike.id, o.bike.units[0], minutes(5), minutes(30)).catch((e) =>
        String(e),
      ),
    ).toContain("unit_taken");
  });
});

describe("earlier than that", () => {
  it("2 hours and a day before: asked once, with the start; with the yes it goes", async () => {
    for (const from of [65, 120, DAY]) {
      const o = await booked(from);
      const was = dates(o);
      const asked = await answer(pickUp(staff(), shop, o.orderId));
      expect(asked, String(from)).toMatchObject({
        ok: false,
        reason: "before_pickup_time",
        rental_id: o.rentalIds[0],
      });
      expect(Date.parse(asked.starts_at as string)).toBe(o.from.getTime());
      expect(reservationStates(o.orderId)).toBe("reserved");
      expect(lowerOf(o.reservationIds[0])).toBe(o.from.getTime());
      expect((await answer(pickUp(staff(), shop, o.orderId, { early: true }))).ok).toBe(true);
      expect(dates(o)).toBe(was);
    }
  });

  it("an early that is no yes or no is a wrong request; false is as if it wasn't there", async () => {
    const o = await booked(DAY);
    for (const early of ["true", 1, null])
      expect((await pickUp(staff(), shop, o.orderId, { early })).error?.message).toBe(
        "invalid_request",
      );
    expect(await answer(pickUp(staff(), shop, o.orderId, { early: false }))).toMatchObject({
      reason: "before_pickup_time",
    });
  });

  it("of several rentals the one that starts last is named, by its bike and not by its helmet", async () => {
    const bike = await vehicle(shop, 2);
    const o = await order(shop, [
      { product: bike.id, unit: bike.units[0], from: minutes(-5), to: minutes(DAY) },
      { product: bike.id, unit: bike.units[1], from: minutes(300), to: minutes(DAY) },
    ]);
    expect(await answer(pickUp(staff(), shop, o.orderId))).toMatchObject({
      reason: "before_pickup_time",
      rental_id: o.rentalIds[1],
    });
    // The one that has started goes alone, unasked.
    expect(
      (await answer(pickUp(staff(), shop, o.orderId, { rental_ids: [o.rentalIds[0]] }))).ok,
    ).toBe(true);
  });
});

describe("never when the bike is not free until then", () => {
  const busy = (o: { rentalIds: string[] }, unit: string) => ({
    ok: false,
    reason: "busy_before_start",
    rental_id: o.rentalIds[0],
    unit_id: unit,
  });

  it("still out with the customer before: blocked, as today, 20 minutes or a day before", async () => {
    for (const from of [20, DAY]) {
      const bike = await vehicle(shop);
      const [unit] = bike.units;
      const one = await order(shop, [
        { product: bike.id, unit, from: minutes(-600), to: minutes(from - 5) },
      ]);
      expect((await answer(pickUp(staff(), shop, one.orderId))).ok).toBe(true);
      const two = await order(shop, [
        { product: bike.id, unit, ...span(from, from + DAY) },
      ]);
      for (const request of [null, { early: true }])
        expect(await answer(pickUp(staff(), shop, two.orderId, request))).toMatchObject({
          reason: "blocked",
          blockers: [{ rental_id: two.rentalIds[0], unit_id: unit, reason: "unit_out" }],
        });
    }
  });

  it("booked for somebody else in between, or in repair until then: refused, asked or not, and nothing is written", async () => {
    const o = await booked(DAY);
    const [unit] = o.bike.units;
    await blockWith(shop, o.bike.id, unit, minutes(120), minutes(300));
    for (const request of [null, { early: true }])
      expect(await answer(pickUp(staff(), shop, o.orderId, request))).toEqual(busy(o, unit));
    expect(reservationStates(o.orderId)).toBe("reserved");

    const soon = await booked(45);
    const down = sql(`
      insert into platform.unit_blocks (tenant_id, unit_id, kind, period)
      values ('${shop.id}', '${soon.bike.units[0]}', 'downtime', tstzrange(now() - interval '1 hour', now() + interval '20 minutes', '[)'));`);
    expect(down.failed).toBe("");
    expect(await answer(pickUp(staff(), shop, soon.orderId))).toEqual(busy(soon, soon.bike.units[0]));
  });

  it("a customer's hold in between is in the way while it lasts, and gone when it ran out", async () => {
    const o = await booked(DAY);
    const held = await online(
      shop,
      [{ product: o.bike.id, from: minutes(200), to: minutes(400) }],
      { confirm: false },
    );
    expect(await answer(pickUp(staff(), shop, o.orderId, { early: true }))).toEqual(
      busy(o, o.bike.units[0]),
    );
    runOut(held.orderId);
    expect((await answer(pickUp(staff(), shop, o.orderId, { early: true }))).ok).toBe(true);
    expect(blockOf(held.reservationIds[0])).toBe("");
  });

  it("two people press for two bookings of one bike at the wrong times: only the first in line gets it", async () => {
    const bike = await vehicle(shop);
    const [unit] = bike.units;
    const first = await order(shop, [{ product: bike.id, unit, from: minutes(30), to: minutes(300) }]);
    const later = await order(shop, [{ product: bike.id, unit, from: minutes(400), to: minutes(900) }]);
    expect(await answer(pickUp(staff(), shop, later.orderId, { early: true }))).toEqual(
      busy(later, unit),
    );
    expect((await answer(pickUp(staff(), shop, first.orderId))).ok).toBe(true);
  });
});

describe("afterwards", () => {
  it("undoing the pickup puts the bike back to its booked time, and it can be picked up again", async () => {
    const o = await booked(DAY);
    const was = blockOf(o.reservationIds[0]);
    expect((await answer(pickUp(staff(), shop, o.orderId, { early: true }))).ok).toBe(true);
    expect(blockOf(o.reservationIds[0])).not.toBe(was);
    expect((await answer(revertPickup(owner(), shop, o.orderId))).ok).toBe(true);
    expect(blockOf(o.reservationIds[0])).toBe(was);
    expect((await answer(pickUp(staff(), shop, o.orderId))).reason).toBe("before_pickup_time");
    expect((await answer(pickUp(staff(), shop, o.orderId, { early: true }))).ok).toBe(true);
  });

  it("brought back before the booked start: the bike is free again; both steps can be undone", async () => {
    const o = await booked(DAY);
    const was = blockOf(o.reservationIds[0]);
    expect((await answer(pickUp(staff(), shop, o.orderId, { early: true }))).ok).toBe(true);
    expect(await answer(returnRental(staff(), shop, o.orderId, o.rentalIds[0]))).toMatchObject({
      ok: true,
    });
    expect(Date.parse(blockOf(o.reservationIds[0]).split("|")[1])).toBeLessThan(o.from.getTime());
    expect(
      (await answer(revertReturn(owner(), shop, o.orderId, o.rentalIds[0]))).ok,
    ).toBe(true);
    expect((await answer(revertPickup(owner(), shop, o.orderId))).ok).toBe(true);
    expect(blockOf(o.reservationIds[0])).toBe(was);
  });

  it("a pickup at or after the start touches no block, as before", async () => {
    const o = await booked(-10);
    const was = blockOf(o.reservationIds[0]);
    expect((await answer(pickUp(staff(), shop, o.orderId))).ok).toBe(true);
    expect(blockOf(o.reservationIds[0])).toBe(was);
  });
});
