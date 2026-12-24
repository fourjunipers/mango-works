/**
 * Whose bike was it last (unit_handover(), 20270101002950): the hand-over
 * that is out, else the one that went out last. By the time it went out (the
 * pickup, or the swap for a bike that was swapped in), which nothing moves
 * afterwards; never by its booked start, and never by the time of the return,
 * which staff can change. And "since", as the mechanic is shown it. The order
 * page's list (chargeBikes()) names the same hand-over.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { orderViewFrom } from "@/lib/order-view-read";
import { readOrderView } from "@/lib/order-data";
import { readStaffCharges } from "@/lib/staff-charges-data";
import { createTenant, deleteTenant, sqlValue, type Db, type TestTenant } from "./helpers";
import {
  answer,
  between,
  order,
  pickUp,
  returnRental,
  revertReturn,
  setGrace,
  vehicle,
} from "./order-status";
import { earlyCharge, editReturnTime, returnEarly, swapUnit } from "./rental-changes";
import { addUnitCharge, broken, must, outBike, run, staffChargesOf, unitChargeTarget } from "./staff-charges";

// The order page's reads, as the shop's staff member.
const signedIn = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => signedIn.client as Db }));

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

let shop: TestTenant;
const owner = () => shop.members.owner.db;
const staff = () => shop.members.staff.db;
const mechanic = () => shop.members.mechanic.db;

beforeAll(async () => {
  shop = await createTenant("extra-handover");
});
afterEach(() => {
  setGrace(shop, 0);
  expect(broken(shop)).toEqual([]);
});
afterAll(() => deleteTenant(shop));

const utc = (expression: string, rentalId: string) =>
  sqlValue(
    `select to_char(${expression} at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from platform.rentals where id = '${rentalId}';`,
  );
const returnedAt = (rentalId: string) => utc("returned_at", rentalId);
const press = async (unitId: string) => {
  const shown = await unitChargeTarget(mechanic(), shop, unitId);
  const { data } = await addUnitCharge(mechanic(), shop, {
    unit_id: unitId,
    reason: "damage",
    amount: 80_000,
    handover_id: shown.handover_id,
  });
  expect(data).toEqual({ ok: true });
  return shown;
};

/** Customer A had the bike and brought it back; then B took it. */
async function aThenB(bBack: boolean) {
  const bike = await vehicle(shop);
  const unitId = bike.units[0];
  const first = between(-120, 0.1);
  const next = { start: first.end, end: between(0, 600).end };
  // A return made again a moment after the booked end is still on time here.
  setGrace(shop, 60);
  const [a, b] = [
    await order(shop, [{ product: bike.id, from: first.start, to: first.end, unit: unitId }]),
    await order(shop, [{ product: bike.id, from: next.start, to: next.end, unit: unitId }]),
  ];
  setGrace(shop, 0);
  must(await answer(pickUp(staff(), shop, a.orderId)));
  must(await answer(returnRental(staff(), shop, a.orderId, a.rentalIds[0])));
  run(`select pg_sleep_until('${next.start.toISOString()}');`);
  must(await answer(pickUp(staff(), shop, b.orderId)));
  if (bBack) must(await answer(returnRental(staff(), shop, b.orderId, b.rentalIds[0])));
  return { unitId, a, b };
}
const charged = (o: { a: { orderId: string }; b: { orderId: string } }) => [
  staffChargesOf(o.a.orderId),
  staffChargesOf(o.b.orderId),
];

describe("the last hand-over is the one that went out last", () => {
  it("A back, B back, A's return undone and made again: the press lands on B", async () => {
    const o = await aThenB(true);
    must(await answer(revertReturn(owner(), shop, o.a.orderId, o.a.rentalIds[0])));
    must(await answer(returnRental(staff(), shop, o.a.orderId, o.a.rentalIds[0])));
    // A's return is now the later of the two.
    expect(returnedAt(o.a.rentalIds[0]) > returnedAt(o.b.rentalIds[0])).toBe(true);
    const shown = await press(o.unitId);
    expect(shown).toMatchObject({ state: "returned", handover_id: o.b.reservationIds[0] });
    expect(charged(o)).toEqual(["", "open 80000"]);
  });

  it("A's return time edited to after B's: the press lands on B", async () => {
    const o = await aThenB(true);
    must(
      await answer(
        editReturnTime(owner(), shop, o.a.orderId, o.a.rentalIds[0], {
          returned_at: sqlValue(
            `select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"');`,
          ),
          was_returned_at: returnedAt(o.a.rentalIds[0]),
          reason: "Typed too early",
        }),
      ),
    );
    expect(returnedAt(o.a.rentalIds[0]) > returnedAt(o.b.rentalIds[0])).toBe(true);
    const shown = await press(o.unitId);
    expect(shown).toMatchObject({ state: "returned", handover_id: o.b.reservationIds[0] });
    expect(charged(o)).toEqual(["", "open 80000"]);
  });

  it("A's return undone while B has the bike: B is shown and charged, whichever was booked later", async () => {
    const o = await aThenB(false);
    must(await answer(revertReturn(owner(), shop, o.a.orderId, o.a.rentalIds[0])));
    const shown = await press(o.unitId);
    expect(shown).toMatchObject({ state: "out", handover_id: o.b.reservationIds[0] });
    // Booked in the other order: A's row is the younger one.
    run(
      `update platform.reservations set created_at = created_at + interval '1 hour' where id = '${o.a.reservationIds[0]}';`,
    );
    expect((await press(o.unitId)).handover_id).toBe(o.b.reservationIds[0]);
    expect(charged(o)).toEqual(["", "open 80000,open 80000"]);
  });
});

describe('"since"', () => {
  it("after two swaps: each bike from or until its own swap", async () => {
    const three = await vehicle(shop, 3);
    const { start, end } = between(-60, 600);
    const o = await order(shop, [{ product: three.id, from: start, to: end, unit: three.units[0] }], {
      charge: 1000,
    });
    must(await answer(pickUp(staff(), shop, o.orderId)));
    for (const i of [0, 1])
      must(
        await answer(
          swapUnit(staff(), shop, o.orderId, o.rentalIds[0], {
            unit_id: three.units[i + 1],
            was_unit_id: three.units[i],
            same_price: true,
          }),
        ),
      );
    const swaps = JSON.parse(
      sqlValue(
        `select jsonb_agg(swapped_at order by swapped_at) from platform.reservations where rental_id = '${o.rentalIds[0]}' and swapped_at is not null;`,
      ),
    ).map(Date.parse) as number[];
    expect(swaps).toHaveLength(2);
    const seen = [];
    for (const unit of three.units) {
      const got = await unitChargeTarget(mechanic(), shop, unit);
      seen.push([got.state, Date.parse(got.since!)]);
    }
    expect(seen).toEqual([
      ["returned", swaps[0]],
      ["returned", swaps[1]],
      ["out", swaps[1]],
    ]);
  });

  it("after an early return, and after its time was edited", async () => {
    const o = await outBike(shop, { charge: 3000 });
    const at = new Date(sqlValue(`select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');`));
    must(
      await answer(
        returnEarly(staff(), shop, o.orderId, o.rentalId, {
          returned_at: at.toISOString(),
          charge: earlyCharge(o.productId, at, o.end, 100),
        }),
      ),
    );
    const early = await unitChargeTarget(mechanic(), shop, o.unitId);
    expect(early.state).toBe("returned");
    expect(Date.parse(early.since!)).toBe(at.getTime());

    const p = await outBike(shop);
    must(await answer(returnRental(staff(), shop, p.orderId, p.rentalId)));
    const edited = utc("(picked_up_at + interval '1 millisecond')", p.rentalId);
    must(
      await answer(
        editReturnTime(owner(), shop, p.orderId, p.rentalId, {
          returned_at: edited,
          was_returned_at: returnedAt(p.rentalId),
          reason: "Typed late",
        }),
      ),
    );
    const now = await unitChargeTarget(mechanic(), shop, p.unitId);
    expect(now.state).toBe("returned");
    expect(Date.parse(now.since!)).toBe(Date.parse(edited));
  });
});

/** The hand-over of this bike that the order's page lists, and the one the database finds on it. */
async function both(orderId: string, unitId: string) {
  signedIn.client = staff();
  const read = await readOrderView(shop.id, orderId);
  if (!read.ok) throw new Error(read.reason);
  const { bikes } = await readStaffCharges(shop.id, orderViewFrom(read, new Date()));
  return {
    page: bikes.filter((b) => b.unitId === unitId).map((b) => b.handoverId),
    database: sqlValue(
      `select reservation_id from platform_private.unit_handover('${shop.id}', '${unitId}', '${orderId}');`,
    ),
  };
}
const reservationOf = (rentalId: string) =>
  sqlValue(`select id from platform.reservations where rental_id = '${rentalId}';`);

/** One bike booked twice: A's time is over and nobody came; B's runs now. */
async function lateOne(oneOrder: boolean) {
  const bike = await vehicle(shop);
  const unitId = bike.units[0];
  const early = between(-180, -120);
  const now = between(-60, 600);
  const a = { product: bike.id, from: early.start, to: early.end, unit: unitId };
  const b = { product: bike.id, from: now.start, to: now.end };
  // A comes back after the booked end: no question about a late charge here.
  setGrace(shop, 600);
  if (oneOrder) {
    // The product has this one unit: the same bike, not named twice.
    const o = await order(shop, [a, b]);
    return {
      unitId,
      a: { orderId: o.orderId, rentalId: o.rentalIds[0] },
      b: { orderId: o.orderId, rentalId: o.rentalIds[1] },
    };
  }
  const [x, y] = [await order(shop, [a]), await order(shop, [{ ...b, unit: unitId }])];
  return {
    unitId,
    a: { orderId: x.orderId, rentalId: x.rentalIds[0] },
    b: { orderId: y.orderId, rentalId: y.rentalIds[0] },
  };
}
type One = { orderId: string; rentalId: string };
const goOut = async (o: One) =>
  must(await answer(pickUp(staff(), shop, o.orderId, { rental_ids: [o.rentalId] })));
const comeBack = async (o: One) =>
  must(await answer(returnRental(staff(), shop, o.orderId, o.rentalId)));

describe("a late pickup: by when it went out, not by its booked start", () => {
  it("B had the bike and brought it back; then A came, long after A's own time: shown and charged while out, and once back", async () => {
    const o = await lateOne(false);
    await goOut(o.b);
    await comeBack(o.b);
    await goOut(o.a);
    expect(await press(o.unitId)).toMatchObject({
      state: "out",
      handover_id: reservationOf(o.a.rentalId),
    });
    await comeBack(o.a);
    expect(await press(o.unitId)).toMatchObject({
      state: "returned",
      handover_id: reservationOf(o.a.rentalId),
    });
    expect(charged(o)).toEqual(["open 80000,open 80000", ""]);
  });
});

describe("the order page and the database name the same hand-over", () => {
  it("a late pickup on one order, and its return undone and made again", async () => {
    const o = await lateOne(true);
    await goOut(o.b);
    await comeBack(o.b);
    await goOut(o.a);
    await comeBack(o.a);
    const a = reservationOf(o.a.rentalId);
    expect(await both(o.a.orderId, o.unitId)).toEqual({ page: [a], database: a });
    must(await answer(revertReturn(owner(), shop, o.a.orderId, o.a.rentalId)));
    expect(await both(o.a.orderId, o.unitId)).toEqual({ page: [a], database: a });
    await comeBack(o.a);
    expect(await both(o.a.orderId, o.unitId)).toEqual({ page: [a], database: a });
  });

  it("the first one's return undone and made again: still the second", async () => {
    const o = await lateOne(true);
    await goOut(o.a);
    await comeBack(o.a);
    await goOut(o.b);
    await comeBack(o.b);
    const b = reservationOf(o.b.rentalId);
    must(await answer(revertReturn(owner(), shop, o.a.orderId, o.a.rentalId)));
    must(await answer(returnRental(staff(), shop, o.a.orderId, o.a.rentalId)));
    expect(returnedAt(o.a.rentalId) > returnedAt(o.b.rentalId)).toBe(true);
    expect(await both(o.a.orderId, o.unitId)).toEqual({ page: [b], database: b });
  });

  it("handed out in the time kept free before its booked start, and back; then the late one: the late one", async () => {
    const bike = await vehicle(shop);
    run(`update platform.products set buffer_before_minutes = 60 where id = '${bike.id}';`);
    const early = between(-300, -240);
    const soon = between(30, 600);
    setGrace(shop, 600);
    const o = await order(shop, [
      { product: bike.id, from: early.start, to: early.end, unit: bike.units[0] },
      { product: bike.id, from: soon.start, to: soon.end },
    ]);
    const [a, b] = o.rentalIds.map((rentalId) => ({ orderId: o.orderId, rentalId }));
    await goOut(b);
    await comeBack(b);
    await goOut(a);
    const late = reservationOf(a.rentalId);
    expect(await both(o.orderId, bike.units[0])).toEqual({ page: [late], database: late });
    await comeBack(a);
    expect(await both(o.orderId, bike.units[0])).toEqual({ page: [late], database: late });
  });

  it("swapped out and in again: the bike's second time, and the other bike's only one", async () => {
    const two = await vehicle(shop, 2);
    const { start, end } = between(-60, 600);
    const o = await order(shop, [{ product: two.id, from: start, to: end, unit: two.units[0] }], {
      charge: 1000,
    });
    must(await answer(pickUp(staff(), shop, o.orderId)));
    for (const [from, to] of [
      [0, 1],
      [1, 0],
    ])
      must(
        await answer(
          swapUnit(staff(), shop, o.orderId, o.rentalIds[0], {
            unit_id: two.units[to],
            was_unit_id: two.units[from],
            same_price: true,
          }),
        ),
      );
    const [first, middle, last] = sqlValue(
      `select string_agg(id::text, ',' order by swapped_at nulls last) from platform.reservations where rental_id = '${o.rentalIds[0]}';`,
    ).split(",");
    expect(first).not.toBe(last);
    for (const back of [false, true]) {
      if (back) must(await answer(returnRental(staff(), shop, o.orderId, o.rentalIds[0])));
      expect(await both(o.orderId, two.units[0])).toEqual({ page: [last], database: last });
      expect(await both(o.orderId, two.units[1])).toEqual({ page: [middle], database: middle });
    }
  });

  it("both of its rentals picked up in one press, the same instant: one of them, and the same one, out and back", async () => {
    const o = await lateOne(true);
    must(await answer(pickUp(staff(), shop, o.a.orderId)));
    expect(
      sqlValue(
        `select count(distinct picked_up_at) || ' ' || count(*) from platform.rentals where order_id = '${o.a.orderId}' and picked_up_at is not null;`,
      ),
    ).toBe("1 2");
    const first = [reservationOf(o.a.rentalId), reservationOf(o.b.rentalId)].sort()[0];
    expect(await both(o.a.orderId, o.unitId)).toEqual({ page: [first], database: first });
    await comeBack(o.a);
    await comeBack(o.b);
    expect(await both(o.a.orderId, o.unitId)).toEqual({ page: [first], database: first });
  });
});
