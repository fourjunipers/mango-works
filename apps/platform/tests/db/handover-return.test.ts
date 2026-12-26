/**
 * A return and its undo, against the clock and against the next customer
 * (20270101003860):
 *  - "late" is judged by the database's clock: a price worked out before the
 *    end (and its grace) and confirmed more than 10 minutes later, when the
 *    return is late, is worked out again (stale_price, "why": "late_now");
 *  - a return can't be undone once its bike, or its helmet, has gone out
 *    again (bike_out_since, with that order's number).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import {
  answer,
  between,
  minutes,
  order,
  pickUp,
  pickUpEnded,
  reservationStates,
  returnRental,
  revertReturn,
  graceRules,
  setGrace,
  vehicle,
  type Booked,
} from "./order-status";
import { earlyCharge, gear, returnEarly, swapUnit } from "./rental-changes";

let shop: TestTenant;
const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;

beforeAll(async () => {
  shop = await createTenant("handover-return");
}, 60_000);
afterAll(() => deleteTenant(shop));

const must = async (called: ReturnType<typeof pickUp>) => {
  const got = await answer(called);
  expect(got, JSON.stringify(got)).toMatchObject({ ok: true });
  return got;
};
/** What a return or its undo could write, as one text. */
const written = (orderId: string) =>
  sqlValue(`select concat_ws('#',
    (select string_agg(n::text, '|' order by n.id) from platform.rentals n where n.order_id = '${orderId}'),
    (select string_agg(r::text, '|' order by r.id) from platform.reservations r where r.booking_id = '${orderId}'),
    (select string_agg(b.period::text, '|' order by b.id) from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id where r.booking_id = '${orderId}'),
    (select string_agg(c::text, '|' order by c.id) from platform.order_charges c where c.order_id = '${orderId}'),
    (select count(*) from platform.inspections i where i.order_id = '${orderId}'),
    (select count(*) from platform.audit_events a where a.entity_id = '${orderId}'));`);
const numberOf = (orderId: string) =>
  Number(sqlValue(`select number from platform.orders where id = '${orderId}';`));

// ============================================================ late by now

/** Out since 10 hours ago, its booked end `end` minutes from now, with this grace. */
async function out(end: number, grace: number) {
  const bike = await vehicle(shop);
  const at = between(-600, end);
  setGrace(shop, grace);
  const o = await order(
    shop,
    [{ product: bike.id, unit: bike.units[0], from: at.start, to: at.end }],
    { charge: 30_000, rules: graceRules(grace) },
  );
  setGrace(shop, 0);
  await must(pickUpEnded(staff(), shop, o.orderId));
  const done = sql(
    `update platform.rentals set picked_up_at = starts_at where order_id = '${o.orderId}';`,
  );
  if (done.failed) throw new Error(done.failed);
  return { ...o, bike, end: at.end };
}
const pricedAt = (o: Booked, ago: number, more: Record<string, unknown> = {}) => {
  const at = minutes(-ago).toISOString();
  return answer(
    returnRental(staff(), shop, o.orderId, o.rentalIds[0], {
      returned_at: at,
      priced_at: at,
      ...more,
    }),
  );
};
const LATE_NOW = { ok: false, reason: "stale_price", why: "late_now" };

describe("Return: late is judged when it is confirmed, with 10 minutes for the counter", () => {
  it("priced 27 minutes ago inside the grace, confirmed after it: priced again, nothing written", async () => {
    // The end 40 minutes ago, 30 minutes of grace: over the line for 10.
    const o = await out(-40, 30);
    const before = written(o.orderId);
    expect(await pricedAt(o, 27)).toEqual(LATE_NOW);
    expect(written(o.orderId)).toBe(before);
  });

  it("priced 5 minutes ago inside the grace, confirmed 2 minutes after it: on time, at the time priced", async () => {
    const o = await out(-32, 30);
    expect(await pricedAt(o, 5)).toMatchObject({ ok: true, late: false, charge_id: null });
  });

  it("the 10 minutes: 9 and a half count, 10 and a half don't", async () => {
    const [near, far] = [await out(-1, 0), await out(-1, 0)];
    expect(await pricedAt(near, 9.5)).toMatchObject({ ok: true, late: false });
    expect(await pricedAt(far, 10.5)).toEqual(LATE_NOW);
  });

  it("late at both times: the late charge is asked for; on time at both: taken as priced", async () => {
    expect(await pricedAt(await out(-100, 30), 20)).toMatchObject({
      ok: false,
      reason: "late_charge_needed",
    });
    expect(await pricedAt(await out(60, 0), 20)).toMatchObject({ ok: true, late: false });
  });

  it("a time typed with a reason, by whoever may, is no price: the 10 minutes don't ask about it", async () => {
    const o = await out(-5, 0);
    expect(
      await answer(
        returnRental(owner(), shop, o.orderId, o.rentalIds[0], {
          returned_at: minutes(-20).toISOString(),
          reason: "Back before noon",
        }),
      ),
    ).toMatchObject({ ok: true, late: false });
  });
});

describe("Return early: the same", () => {
  const early = (o: Awaited<ReturnType<typeof out>>, ago: number, grace = 0) => {
    const at = minutes(-ago);
    const credit = earlyCharge(o.bike.id, at, o.end, 100);
    return answer(
      returnEarly(staff(), shop, o.orderId, o.rentalIds[0], {
        returned_at: at.toISOString(),
        priced_at: at.toISOString(),
        charge: {
          ...credit,
          snapshot: { ...credit.snapshot, charge_rules: graceRules(grace) },
        },
      }),
    );
  };

  it("early 20 minutes ago and late by now: priced again, nothing written", async () => {
    const o = await out(-12, 0);
    const before = written(o.orderId);
    expect(await early(o, 20)).toEqual(LATE_NOW);
    expect(written(o.orderId)).toBe(before);
  });

  it("early 20 minutes ago and inside the grace by now, or 9 minutes ago and late by now: taken", async () => {
    expect(await early(await out(-12, 30), 20, 30)).toMatchObject({ ok: true });
    expect(await early(await out(-5, 0), 9)).toMatchObject({ ok: true });
  });
});

// ============================================================ the undo

/** Customer A had the bike, two hours booked with half an hour left, and brought it back. */
async function aBack() {
  const bike = await vehicle(shop, 2);
  const a = await order(shop, [
    { product: bike.id, unit: bike.units[0], from: minutes(-120), to: minutes(30) },
  ]);
  await must(pickUp(staff(), shop, a.orderId));
  await must(returnRental(staff(), shop, a.orderId, a.rentalIds[0]));
  return { a, bike };
}
const undo = (o: Booked) => answer(revertReturn(owner(), shop, o.orderId, o.rentalIds[0]));
async function refused(a: Booked, by: Booked) {
  const before = written(a.orderId);
  expect(await undo(a)).toEqual({
    ok: false,
    reason: "bike_out_since",
    order_id: by.orderId,
    order_number: numberOf(by.orderId),
  });
  expect(written(a.orderId)).toBe(before);
}

describe("undo of a return, when the bike has gone out again", () => {
  it("B has it, handed over before B's booked start: refused with B's number; B back again: refused too", async () => {
    const { a, bike } = await aBack();
    const b = await order(shop, [
      { product: bike.id, unit: bike.units[0], from: minutes(30), to: minutes(600) },
    ]);
    await must(pickUp(staff(), shop, b.orderId));
    await refused(a, b);
    await must(returnRental(staff(), shop, b.orderId, b.rentalIds[0]));
    await refused(a, b);
  });

  it("B's time touches A's booked end and nothing overlaps: refused all the same", async () => {
    const bike = await vehicle(shop);
    const first = between(-120, -1);
    setGrace(shop, 60);
    const a = await order(shop, [
      { product: bike.id, unit: bike.units[0], from: first.start, to: first.end },
    ]);
    setGrace(shop, 0);
    const b = await order(shop, [
      { product: bike.id, unit: bike.units[0], from: first.end, to: minutes(600) },
    ]);
    await must(pickUpEnded(staff(), shop, a.orderId));
    await must(returnRental(staff(), shop, a.orderId, a.rentalIds[0]));
    await must(pickUp(staff(), shop, b.orderId));
    await refused(a, b);
  });

  it("C got it by a swap, on a rental picked up before A's return: refused, while it is out and once it is back", async () => {
    const bike = await vehicle(shop, 2);
    const c = await order(
      shop,
      [{ product: bike.id, unit: bike.units[1], from: minutes(-180), to: minutes(600) }],
      { charge: 1000 },
    );
    const a = await order(shop, [
      { product: bike.id, unit: bike.units[0], from: minutes(-120), to: minutes(30) },
    ]);
    await must(pickUp(staff(), shop, c.orderId));
    await must(pickUp(staff(), shop, a.orderId));
    await must(returnRental(staff(), shop, a.orderId, a.rentalIds[0]));
    await must(
      swapUnit(staff(), shop, c.orderId, c.rentalIds[0], {
        unit_id: bike.units[0],
        was_unit_id: bike.units[1],
        same_price: true,
      }),
    );
    await refused(a, c);
    await must(returnRental(staff(), shop, c.orderId, c.rentalIds[0]));
    await refused(a, c);
  });

  it("the helmet of the rental went out again on another bike: refused", async () => {
    const [mine, other, helmet] = [await vehicle(shop), await vehicle(shop), await gear(shop, 1)];
    const with1 = (product: string, from: number, to: number) => {
      const at = between(from, to);
      return order(shop, [
        { product, from: at.start, to: at.end },
        { product: helmet, from: at.start, to: at.end, parent: 0, type: "gear" },
      ]);
    };
    const a = await with1(mine.id, -120, 30);
    await must(pickUp(staff(), shop, a.orderId));
    await must(returnRental(staff(), shop, a.orderId, a.rentalIds[0]));
    const b = await with1(other.id, 30, 600);
    await must(pickUp(staff(), shop, b.orderId));
    await refused(a, b);
  });
});

describe("undo of a return, when it hasn't", () => {
  it("the bike is only booked for tomorrow: undone, and A has it again", async () => {
    const { a, bike } = await aBack();
    const next = between(1440, 2880);
    await order(shop, [
      { product: bike.id, unit: bike.units[0], from: next.start, to: next.end },
    ]);
    expect(await undo(a)).toMatchObject({ ok: true, state: "picked_up" });
    expect(reservationStates(a.orderId)).toBe("out");
  });

  it("another customer had it before A: undone", async () => {
    const bike = await vehicle(shop);
    const one = await order(shop, [
      { product: bike.id, unit: bike.units[0], from: minutes(-300), to: minutes(-180) },
    ]);
    setGrace(shop, 600);
    await must(pickUpEnded(staff(), shop, one.orderId));
    setGrace(shop, 0);
    // Back at its booked end, as it happened.
    const done = sql(`
      begin; set local session_replication_role = replica;
      update platform.rentals set picked_up_at = starts_at, returned_at = ends_at, return_id = gen_random_uuid() where order_id = '${one.orderId}';
      update platform.reservations set state = 'returned' where booking_id = '${one.orderId}';
      commit;`);
    if (done.failed) throw new Error(done.failed);
    const a = await order(shop, [
      { product: bike.id, unit: bike.units[0], from: minutes(-120), to: minutes(30) },
    ]);
    await must(pickUp(staff(), shop, a.orderId));
    await must(returnRental(staff(), shop, a.orderId, a.rentalIds[0]));
    expect(await undo(a)).toMatchObject({ ok: true });
  });

  it("the bike A was swapped away from is with B: not looked at, A's last bike comes back to A", async () => {
    const bike = await vehicle(shop, 2);
    const a = await order(
      shop,
      [{ product: bike.id, unit: bike.units[0], from: minutes(-120), to: minutes(30) }],
      { charge: 1000 },
    );
    await must(pickUp(staff(), shop, a.orderId));
    await must(
      swapUnit(staff(), shop, a.orderId, a.rentalIds[0], {
        unit_id: bike.units[1],
        was_unit_id: bike.units[0],
        same_price: true,
      }),
    );
    const b = await order(shop, [
      { product: bike.id, unit: bike.units[0], from: minutes(1), to: minutes(600) },
    ]);
    await must(pickUp(staff(), shop, b.orderId));
    await must(returnRental(staff(), shop, a.orderId, a.rentalIds[0]));
    expect(await undo(a)).toMatchObject({ ok: true });
  });
});
