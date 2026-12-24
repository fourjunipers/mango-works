/**
 * Whose bike was it last (unit_handover(), 20270101002950): the hand-over
 * that is out, else the one that went out last. By the start of its block,
 * which nothing moves once the bike was picked up; never by the time of the
 * return, which staff can change. And "since", as the mechanic is shown it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";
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

vi.setConfig({ testTimeout: 60_000, hookTimeout: 120_000 });

let shop: TestTenant;
const owner = () => shop.members.owner.db;
const staff = () => shop.members.staff.db;
const mechanic = () => shop.members.mechanic.db;

beforeAll(async () => {
  shop = await createTenant("extra-handover");
});
afterEach(() => expect(broken(shop)).toEqual([]));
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
