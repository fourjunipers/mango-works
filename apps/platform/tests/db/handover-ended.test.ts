/**
 * Pick up a booking whose time is over (20270101003860): its dates are changed
 * first (rental_over). Whoever may edit return times can say, for each rental,
 * that the customer already has the vehicle ("already_out"): the pickup and its
 * record are then dated with the booked start, and nobody typed a reading. Not
 * when the records show the vehicle on another order meanwhile (bike_elsewhere).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, type Db, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { changeDates } from "./order-edits";
import {
  answer,
  between,
  type Booked,
  minutes,
  order,
  pickUp,
  pickUpEnded,
  reservationStates,
  returnRental,
  saleItem,
  graceRules,
  setGrace,
  stockOf,
  vehicle,
} from "./order-status";
import { gear, swapUnit } from "./rental-changes";

let shop: TestTenant;
const staff = () => shop.members.staff.db;
const manager = () => shop.members.manager.db;
const owner = () => shop.members.owner.db;

beforeAll(async () => {
  shop = await createTenant("handover-ended");
}, 60_000);
afterAll(() => deleteTenant(shop));

const run = (statement: string) => {
  const done = sql(statement);
  if (done.failed) throw new Error(done.failed);
};
const must = async (called: ReturnType<typeof pickUp>) => {
  const got = await answer(called);
  expect(got, JSON.stringify(got)).toMatchObject({ ok: true });
  return got;
};
const mayEditTimes = (on: boolean) =>
  run(`update platform.tenants set staff_can_edit_return_time = ${on} where id = '${shop.id}';`);
const numberOf = (orderId: string) =>
  Number(sqlValue(`select number from platform.orders where id = '${orderId}';`));
/** What a pickup writes, as one text. */
const written = (orderId: string) =>
  sqlValue(`select concat_ws('#',
    (select string_agg(n::text, '|' order by n.id) from platform.rentals n where n.order_id = '${orderId}'),
    (select string_agg(r::text, '|' order by r.id) from platform.reservations r where r.booking_id = '${orderId}'),
    (select count(*) from platform.inspections i where i.order_id = '${orderId}'),
    (select count(*) from platform.audit_events a where a.entity_id = '${orderId}'));`);
const pickedUpAt = (rentalId: string) =>
  Date.parse(
    sqlValue(`select to_char(picked_up_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from platform.rentals where id = '${rentalId}';`),
  );

type Bike = { id: string; units: string[] };
/** One rental of the bike's first (or n-th) unit, from and to in minutes from now. */
async function booked(bike: Bike, from: number, to: number, more: { unit?: number; charge?: number; rules?: Record<string, unknown> } = {}) {
  const at = between(from, to);
  const o = await order(
    shop,
    [{ product: bike.id, unit: bike.units[more.unit ?? 0], from: at.start, to: at.end }],
    { charge: more.charge, rules: more.rules },
  );
  return { ...o, ...at };
}
const ticked = (db: Db, o: Booked, ids: string[] = [o.rentalIds[0]], more: Record<string, unknown> = {}) =>
  answer(pickUp(db, shop, o.orderId, { already_out: ids, ...more }));
/** Several rentals of one order, each with a bike of its own. */
async function several(...spans: [number, number][]) {
  const bike = await vehicle(shop, spans.length);
  return order(
    shop,
    spans.map(([a, b], i) => {
      const at = between(a, b);
      return { product: bike.id, unit: bike.units[i], from: at.start, to: at.end };
    }),
  );
}

describe("a booking whose time is over", () => {
  it("is refused, with nothing written; one that ends in a minute goes out", async () => {
    const over = await booked(await vehicle(shop), -360, -240);
    const before = written(over.orderId);
    expect(await answer(pickUp(staff(), shop, over.orderId))).toEqual({
      ok: false,
      reason: "rental_over",
      rental_id: over.rentalIds[0],
      rental_ids: over.rentalIds,
    });
    expect(written(over.orderId)).toBe(before);
    await must(pickUp(staff(), shop, (await booked(await vehicle(shop), -120, 1)).orderId));
  });

  it("its dates are changed, and then it goes out", async () => {
    const o = await booked(await vehicle(shop), -360, -240);
    const at = between(-1, 120);
    await must(
      changeDates(staff(), shop, o.orderId, {
        priced_as: "booked",
        rentals: [
          { rental_id: o.rentalIds[0], starts_at: at.start.toISOString(), ends_at: at.end.toISOString() },
        ],
      }),
    );
    await must(pickUp(staff(), shop, o.orderId));
    expect(reservationStates(o.orderId)).toBe("out");
  });

  it("items for sale alone still leave the shop, when the rental was handed over before", async () => {
    const [bike, oil] = [await vehicle(shop), await saleItem(shop, 5)];
    const at = between(-360, -240);
    const o = await order(
      shop,
      [{ product: bike.id, unit: bike.units[0], from: at.start, to: at.end }],
      { sale: { product: oil, quantity: 2, amount: 500 } },
    );
    await must(pickUpEnded(staff(), shop, o.orderId));
    expect(stockOf(oil)).toBe(3);
    run(`begin; set local session_replication_role = replica;
      delete from platform.stock_movements where product_id = '${oil}' and kind = 'sold'; commit;`);
    await must(pickUp(staff(), shop, o.orderId));
    expect(stockOf(oil)).toBe(3);
  });

  it("one early and one over in one order: the over one is named first; ticked, the early one asks; with both yeses each has its own time", async () => {
    const o = await several([300, 900], [-360, -240]);
    const [early, over] = o.rentalIds;
    for (const request of [null, { early: true }])
      expect(await answer(pickUp(owner(), shop, o.orderId, request))).toMatchObject({
        reason: "rental_over",
        rental_ids: [over],
      });
    expect(await ticked(owner(), o, [over])).toMatchObject({
      reason: "before_pickup_time",
      rental_id: early,
    });
    const before = Date.now();
    expect(await ticked(owner(), o, [over], { early: true })).toMatchObject({ ok: true });
    expect(Math.abs(pickedUpAt(early) - before)).toBeLessThan(60_000);
    expect(before - pickedUpAt(over)).toBeGreaterThan(359 * 60_000);
  });
});

describe('"already_out": the customer already has the vehicle', () => {
  it("two over and one ticked: the other is named, nothing is written; both ticked: both", async () => {
    const o = await several([-360, -240], [-360, -240]);
    const [a, b] = o.rentalIds;
    const before = written(o.orderId);
    expect(await answer(pickUp(owner(), shop, o.orderId))).toMatchObject({
      reason: "rental_over",
      rental_id: a,
      rental_ids: [a, b],
    });
    expect(await ticked(owner(), o, [a])).toMatchObject({ reason: "rental_over", rental_id: b, rental_ids: [b] });
    expect(written(o.orderId)).toBe(before);
    expect(await ticked(owner(), o, [a, b])).toMatchObject({ ok: true });
  });

  it("owner, manager and staff with the switch: the pickup, its record and the helmet say the booked start; staff without it: not_allowed", async () => {
    mayEditTimes(false);
    const locked = await booked(await vehicle(shop), -360, -240);
    const before = written(locked.orderId);
    expect(await ticked(staff(), locked)).toEqual({ ok: false, reason: "not_allowed" });
    expect(written(locked.orderId)).toBe(before);

    mayEditTimes(true);
    for (const db of [owner(), manager(), staff()]) {
      const [bike, helmet] = [await vehicle(shop), await gear(shop, 1)];
      const at = between(-360, -240);
      const o = await order(shop, [
        { product: bike.id, unit: bike.units[0], from: at.start, to: at.end },
        { product: helmet, from: at.start, to: at.end, parent: 0, type: "gear" },
      ]);
      expect(await ticked(db, o)).toMatchObject({ ok: true, state: "picked_up" });
      for (const id of o.rentalIds) expect(pickedUpAt(id)).toBe(at.start.getTime());
      expect(
        sqlValue(
          `select count(*) || '|' || bool_and(abs(extract(epoch from i.at - n.starts_at)) < 0.01) || '|' || count(i.odometer_km) from platform.inspections i join platform.rentals n on n.id = '${o.rentalIds[0]}' where i.order_id = '${o.orderId}';`,
        ),
      ).toBe("1|true|0");
    }
    mayEditTimes(false);
  });

  it("only a bike of this pickup that is over: anything else is a wrong request; a reading for one is no match", async () => {
    const o = await several([-60, 240], [-360, -240]);
    const [live, over] = o.rentalIds;
    const other = await booked(await vehicle(shop), -360, -240);
    for (const already_out of [[live], [live, over], [other.rentalIds[0]], [], "x", ["x"], null])
      expect(
        (await pickUp(owner(), shop, o.orderId, { already_out })).error?.message,
        JSON.stringify(already_out),
      ).toBe("invalid_request");
    const unit = sqlValue(`select distance_unit from platform.tenants where id = '${shop.id}';`);
    const check = (rental_id: string) => ({ rental_id, odometer_km: unit === "mi" ? 160.9 : 100, odometer_typed: 100, odometer_unit: unit });
    expect(await ticked(owner(), o, [over], { checks: [check(live), check(over)] })).toMatchObject({
      reason: "check_mismatch",
    });
    expect(await ticked(owner(), o, [over], { checks: [check(live)] })).toMatchObject({ ok: true });
  });

  it("back at 5 minutes after the end, inside the grace, typed hours later with a reason: on time, no late charge", async () => {
    setGrace(shop, 30);
    const o = await booked(await vehicle(shop), -1680, -240, {
      charge: 30_000,
      rules: graceRules(30),
    });
    setGrace(shop, 0);
    expect(await ticked(owner(), o)).toMatchObject({ ok: true });
    expect(
      await answer(
        returnRental(owner(), shop, o.orderId, o.rentalIds[0], {
          returned_at: minutes(5, o.end.getTime()).toISOString(),
          reason: "Nobody pressed",
        }),
      ),
    ).toMatchObject({ ok: true, late: false, charge_id: null });
  });

  it("History says it", async () => {
    const o = await booked(await vehicle(shop), -360, -240);
    expect(await ticked(owner(), o)).toMatchObject({ ok: true });
    const { data } = await owner().rpc("order_history", { p_tenant_id: shop.id, p_order_id: o.orderId });
    const events = (data as unknown as { events: { event: string; detail: Record<string, unknown> }[] }).events;
    expect(events.find((e) => e.event === "pick_up")?.detail.already_out).toEqual(o.rentalIds);
  });
});

describe("where the records show the vehicle", () => {
  const elsewhere = (o: Booked, by: Booked) => ({
    ok: false,
    reason: "bike_elsewhere",
    rental_id: o.rentalIds[0],
    order_id: by.orderId,
    order_number: numberOf(by.orderId),
  });
  /** As if the return had been pressed then: minutes from now (no block reaches into the next one). */
  const backAt = (o: Booked, at: number) =>
    run(`begin; set local session_replication_role = replica;
      update platform.rentals set returned_at = now() + interval '${at} minutes' where order_id = '${o.orderId}'; commit;`);
  const tookAt = (o: Booked, at: number) =>
    run(`begin; set local session_replication_role = replica;
      update platform.rentals set picked_up_at = now() + interval '${at} minutes' where order_id = '${o.orderId}'; commit;`);

  it("out on another order now: blocked, as without the tick", async () => {
    const bike = await vehicle(shop);
    const o = await booked(bike, -360, -240);
    await must(pickUp(staff(), shop, (await booked(bike, -60, 300)).orderId));
    expect(await ticked(owner(), o)).toMatchObject({
      reason: "blocked",
      blockers: [{ reason: "unit_out", unit_id: bike.units[0] }],
    });
  });

  it("brought back by the customer before only after this booking's start: refused, with that order's number", async () => {
    const bike = await vehicle(shop);
    const late = await booked(bike, -600, -400);
    const o = await booked(bike, -360, -240);
    await must(pickUpEnded(staff(), shop, late.orderId));
    tookAt(late, -600);
    setGrace(shop, 0);
    await must(
      returnRental(owner(), shop, late.orderId, late.rentalIds[0], {
        returned_at: minutes(-401).toISOString(),
        reason: "On time",
      }),
    );
    backAt(late, -300);
    const before = written(o.orderId);
    expect(await ticked(owner(), o)).toEqual(elsewhere(o, late));
    expect(written(o.orderId)).toBe(before);
    // Back before it began: nothing stands against it.
    backAt(late, -361);
    expect(await ticked(owner(), o)).toMatchObject({ ok: true });
  });

  it("the next customer took it before their booked start: a return time counts against the hand-over, not the booking", async () => {
    const bike = await vehicle(shop);
    const o = await booked(bike, -360, -240);
    const next = await booked(bike, -100, 300);
    await must(pickUp(staff(), shop, next.orderId));
    await must(returnRental(staff(), shop, next.orderId, next.rentalIds[0]));
    // Handed over 100 minutes before the booked start: its block began then.
    run(`begin; set local session_replication_role = replica;
      update platform.rentals set picked_up_at = now() - interval '200 minutes' where order_id = '${next.orderId}';
      update platform.unit_blocks b set period = tstzrange(now() - interval '200 minutes', upper(b.period), '[)')
        from platform.reservations r where r.id = b.reservation_id and r.booking_id = '${next.orderId}'; commit;`);
    expect(await ticked(owner(), o)).toMatchObject({ ok: true });
    expect(
      await answer(
        returnRental(owner(), shop, o.orderId, o.rentalIds[0], {
          returned_at: minutes(-150).toISOString(),
          reason: "Nobody pressed",
        }),
      ),
    ).toMatchObject({ reason: "bike_out_since", why: "return_time", order_number: numberOf(next.orderId) });
  });

  it("it went out on another order after this booking's end and is back: taken; a return time from that hand-over on is refused, with its number", async () => {
    const bike = await vehicle(shop);
    const o = await booked(bike, -360, -240);
    const next = await booked(bike, -200, 300);
    await must(pickUp(staff(), shop, next.orderId));
    await must(returnRental(staff(), shop, next.orderId, next.rentalIds[0]));
    tookAt(next, -200);
    expect(await ticked(owner(), o)).toMatchObject({ ok: true });
    const back = (at: number) =>
      answer(
        returnRental(owner(), shop, o.orderId, o.rentalIds[0], {
          returned_at: minutes(at).toISOString(),
          reason: "Nobody pressed",
        }),
      );
    const before = written(o.orderId);
    for (const at of [-199, -30])
      expect(await back(at)).toMatchObject({
        ok: false,
        reason: "bike_out_since",
        why: "return_time",
        order_id: next.orderId,
        order_number: numberOf(next.orderId),
      });
    expect(await answer(returnRental(owner(), shop, o.orderId, o.rentalIds[0]))).toMatchObject({
      reason: "bike_out_since",
    });
    expect(written(o.orderId)).toBe(before);
    expect(await back(-245)).toMatchObject({ ok: true, late: false });
  });

  it("a swap onto it during the booking counts from the swap", async () => {
    const bike = await vehicle(shop, 2);
    const o = await booked(bike, -30, -1);
    const c = await booked(bike, -600, 600, { unit: 1, charge: 1000 });
    await must(pickUp(staff(), shop, c.orderId));
    await must(
      swapUnit(staff(), shop, c.orderId, c.rentalIds[0], {
        unit_id: bike.units[0],
        was_unit_id: bike.units[1],
        same_price: true,
      }),
    );
    await must(returnRental(staff(), shop, c.orderId, c.rentalIds[0]));
    // The swap came after this booking's end: taken.
    expect(await ticked(owner(), o)).toMatchObject({ ok: true });
  });
});
