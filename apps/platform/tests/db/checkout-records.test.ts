/**
 * Check-out PR 1 (migration 20270101001800_platform_checkout_records): what
 * each vehicle showed when it was handed over and when it came back.
 *
 *  - pick_up() takes "checks", return_rental() takes "check_in"; both are
 *    optional. Left out, each function answers and audits what it did before
 *    (the keys and values below were typed out from the bodies on main, not
 *    read from a second call), and writes a record with no reading.
 *  - platform.inspections is append-only: voided once, deleted only with
 *    its shop or, voided, with its vehicle.
 *  - A reading goes through the odometer's one writer, dated at the
 *    hand-over, and the "lower than the last?" question is the writer's own.
 *
 * Its own shops and vehicles, on orders that began an hour ago. The races
 * are in checkout-races.test.ts.
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  afterAll,
  beforeAll,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { toKm } from "@/lib/distance";
import {
  audited,
  BANGKOK,
  bikes,
  briefs,
  everything,
  inspections,
  km,
  log,
  mechanicReads,
  mi,
  moment,
  movePickupBack,
  NEW_YORK,
  odometer,
  odometerAudit,
  readings,
  reserved,
  shifted,
} from "./checkout";
import { addGear, tried, triedAsServer } from "./fleet-care";
import {
  anonClient,
  closedGate,
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  GATE_TIMEOUTS,
  holding,
  serviceClient,
  sql,
  sqlBackground,
  sqlValue,
  stillHolding,
  type TestTenant,
  type TestUser,
} from "./helpers";
import {
  type Answer,
  answer,
  cancel,
  lateCharge,
  order,
  pickUp,
  pickUpEnded,
  reservationStates,
  returnRental,
  revertPickup,
  revertReturn,
} from "./order-status";
import { editReturnTime, gear, swapCharge, swapUnit } from "./rental-changes";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

const service = serviceClient();
let shop: TestTenant;
/** Shows miles, in US dollars. */
let miles: TestTenant;
let outsider: TestUser;

const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;

/** A pickup by staff that must go through. */
const picked = async (
  orderId: string,
  request: Record<string, unknown> | null = null,
) => {
  // Through pickUpEnded(): its booked time may be over.
  const done = await answer(pickUpEnded(staff(), shop, orderId, request));
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
  return done;
};
const returned = async (
  orderId: string,
  rentalId: string,
  request: Record<string, unknown> | null = null,
) => {
  const done = await answer(
    returnRental(staff(), shop, orderId, rentalId, request),
  );
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
  return done;
};

/** One vehicle at `start` km, reserved and ready to hand over, and a spare like it. */
async function ready(start: number) {
  const b = await bikes(shop, start, start);
  const o = await reserved(shop, [{ product: b.product, unit: b.units[0] }]);
  return {
    ...o,
    product: b.product,
    unit: b.units[0]!,
    spare: b.units[1]!,
    rental: o.rentalIds[0]!,
  };
}

beforeAll(async () => {
  shop = await createTenant("checkout", BANGKOK);
  miles = await createTenant("checkout-miles", NEW_YORK);
  const set = sql(
    `update platform.tenants set distance_unit = 'mi' where id = '${miles.id}';
     update platform.tenants set staff_can_revert = true where id in ('${shop.id}', '${miles.id}');`,
  );
  if (set.failed) throw new Error(set.failed);
  outsider = await createUser("checkout-outsider");
}, 180_000);

afterAll(async () => {
  await deleteTenant(shop);
  await deleteTenant(miles);
  await deleteUser(outsider);
}, 180_000);

// ===================================================== the new keys left out

describe("without the new keys: the answers and the audit events of before", () => {
  it("pick_up(), return_rental(), revert_return() and revert_pickup(): the same keys with the same values, typed out", async () => {
    const o = await ready(12_000);
    const [rental] = o.rentalIds;
    const [reservation] = o.reservationIds;
    const who = shop.members.staff.id;
    const times = () =>
      JSON.parse(
        sqlValue(
          `select json_build_object('out', to_jsonb(picked_up_at), 'in', to_jsonb(returned_at), 'by', picked_up_by) from platform.rentals where id = '${rental}';`,
        ),
      ) as { out: string; in: string; by: string };

    const out = await answer(pickUp(staff(), shop, o.orderId));
    expect(times().by).toBe(who);
    expect(out).toEqual({
      ok: true,
      order_id: o.orderId,
      state: "picked_up",
      rental_ids: [rental],
      reservation_ids: [reservation],
      sale_line_ids: [],
      picked_up_at: times().out,
    });
    expect(audited(o.orderId, "pick_up")).toEqual({
      rental_ids: [rental],
      reservation_ids: [reservation],
      sale_line_ids: [],
      picked_up_at: times().out,
    });

    const back = await answer(returnRental(staff(), shop, o.orderId, rental));
    expect(back).toEqual({
      ok: true,
      order_id: o.orderId,
      state: "returned",
      rental_ids: [rental],
      returned_at: times().in,
      late: false,
      charge_id: null,
      clipped_unit_ids: [],
    });
    expect(audited(o.orderId, "return")).toEqual({
      rental_ids: [rental],
      reservation_ids: [reservation],
      returned_at: times().in,
      late: false,
      charge_id: null,
      waived: false,
      waive_reason: null,
      reason: null,
      free_booking: false,
      with_money: null,
      clipped_unit_ids: [],
    });

    const undone = await answer(revertReturn(staff(), shop, o.orderId, rental));
    expect(undone).toEqual({
      ok: true,
      order_id: o.orderId,
      state: "picked_up",
      rental_ids: [rental],
      voided_charge_id: null,
    });
    expect(audited(o.orderId, "revert_return")).toEqual({
      rental_ids: [rental],
      reservation_ids: [reservation],
      voided_charge_id: null,
    });

    const unpicked = await answer(revertPickup(staff(), shop, o.orderId));
    expect(unpicked).toEqual({
      ok: true,
      order_id: o.orderId,
      state: "reserved",
      rental_ids: [rental],
      reservation_ids: [reservation],
      sale_line_ids: [],
    });
    expect(audited(o.orderId, "revert_pickup")).toEqual({
      rental_ids: [rental],
      reservation_ids: [reservation],
      sale_line_ids: [],
    });
    // Nothing in the odometer log but the vehicle's first reading.
    expect(log(o.unit)).toEqual(["12000 first"]);
    expect(odometer(o.unit)).toBe(12_000);
  });

  it("the refusals of before, in their order: nothing to pick up, not out, not returned, unknown key", async () => {
    const o = await ready(100);
    expect(
      await answer(returnRental(staff(), shop, o.orderId, o.rental)),
    ).toEqual({ ok: false, reason: "not_out" });
    expect(
      await answer(revertReturn(staff(), shop, o.orderId, o.rental)),
    ).toEqual({ ok: false, reason: "not_returned" });
    expect(await answer(revertPickup(staff(), shop, o.orderId))).toEqual({
      ok: false,
      reason: "not_out",
    });
    const odd = await pickUp(staff(), shop, o.orderId, { check: [] });
    expect(odd.error?.code).toBe("22023");
    await picked(o.orderId);
    expect(await answer(pickUp(staff(), shop, o.orderId))).toEqual({
      ok: false,
      reason: "nothing_to_pick_up",
    });
  });

  it("each vehicle handed over or taken back gets a record with no reading and no reason; gear gets none", async () => {
    const b = await bikes(shop, 500);
    const helmet = await gear(shop);
    const now = Date.now();
    const o = await order(shop, [
      {
        product: b.product,
        unit: b.units[0],
        from: new Date(now - 3_600_000),
        to: new Date(now + 86_400_000),
      },
      {
        product: helmet,
        parent: 0,
        from: new Date(now - 3_600_000),
        to: new Date(now + 86_400_000),
      },
    ]);
    const out = await picked(o.orderId);
    const back = await returned(o.orderId, o.rentalIds[0]);
    const rows = inspections(o.orderId);
    expect(briefs(o.orderId)).toEqual([
      "out/pickup, no reading, -, no fuel, -, live",
      "in/return, no reading, -, no fuel, -, live",
    ]);
    for (const row of rows)
      expect(row).toMatchObject({
        tenant_id: shop.id,
        rental_id: o.rentalIds[0],
        reservation_id: o.reservationIds[0],
        unit_id: b.units[0],
        reading_id: null,
        corrects_id: null,
        recorded_by: shop.members.staff.id,
      });
    expect(Date.parse(rows[0]!.at)).toBe(
      Date.parse(out.picked_up_at as string),
    );
    expect(Date.parse(rows[1]!.at)).toBe(
      Date.parse(back.returned_at as string),
    );
    expect(log(b.units[0]!)).toEqual(["500 first"]);
  });
});

// ================================================================== examples

describe("the worked examples", () => {
  it("E1 normal: out 12,000 km full, in 12,240 km 6/8: two records, each naming its reading; the vehicle moves once", async () => {
    const o = await ready(12_000);
    const out = await picked(o.orderId, {
      checks: [{ rental_id: o.rental, ...km(12_000, { fuel: 8 }) }],
    });
    // The answer has the keys it had before.
    expect(Object.keys(out).sort()).toEqual([
      "ok",
      "order_id",
      "picked_up_at",
      "rental_ids",
      "reservation_ids",
      "sale_line_ids",
      "state",
    ]);
    // The same as the vehicle's: logged, the vehicle untouched.
    expect(odometerAudit(o.unit)).toEqual([]);
    const back = await returned(o.orderId, o.rental, {
      check_in: km(12_240, { fuel: 6 }),
    });
    expect(Object.keys(back).sort()).toEqual([
      "charge_id",
      "clipped_unit_ids",
      "late",
      "ok",
      "order_id",
      "rental_ids",
      "returned_at",
      "state",
    ]);
    expect(briefs(o.orderId)).toEqual([
      "out/pickup, 12000 km, typed 12000 km, 8/8, -, live",
      "in/return, 12240 km, typed 12240 km, 6/8, -, live",
    ]);
    expect(log(o.unit)).toEqual([
      "12000 first",
      "12000 check_out",
      "12240 check_in",
    ]);
    const [, first, second] = readings(o.unit);
    const rows = inspections(o.orderId);
    expect(rows.map((r) => r.reading_id)).toEqual([first!.id, second!.id]);
    expect([first!.rental_id, second!.rental_id]).toEqual([o.rental, o.rental]);
    // Dated at the hand-over.
    expect(first!.at).toBe(rows[0]!.at);
    expect(second!.at).toBe(rows[1]!.at);
    expect(Date.parse(first!.at)).toBe(Date.parse(out.picked_up_at as string));
    expect(Date.parse(second!.at)).toBe(Date.parse(back.returned_at as string));
    expect(odometer(o.unit)).toBe(12_240);
    expect(odometerAudit(o.unit)).toEqual([
      `12000>12240 by ${shop.members.staff.id}`,
    ]);
    // The audit event carries what was written.
    expect(audited(o.orderId, "pick_up").checks).toEqual([
      {
        inspection_id: rows[0]!.id,
        rental_id: o.rental,
        unit_id: o.unit,
        odometer_km: 12_000,
        odometer_typed: 12_000,
        odometer_unit: "km",
        fuel: 8,
        no_reading_reason: null,
        reading_id: first!.id,
      },
    ]);
    expect(audited(o.orderId, "return").checks).toEqual([
      {
        inspection_id: rows[1]!.id,
        rental_id: o.rental,
        unit_id: o.unit,
        odometer_km: 12_240,
        odometer_typed: 12_240,
        odometer_unit: "km",
        fuel: 6,
        no_reading_reason: null,
        reading_id: second!.id,
      },
    ]);
  });

  it("E3 a return with no reading: the reason (trimmed) and the fuel, nothing in the log, the vehicle as it was", async () => {
    const o = await ready(12_000);
    await picked(o.orderId, {
      checks: [{ rental_id: o.rental, ...km(12_000, { fuel: 8 }) }],
    });
    await returned(o.orderId, o.rental, {
      check_in: { no_reading_reason: "  odometer cable broken ", fuel: 4 },
    });
    expect(briefs(o.orderId)[1]).toBe(
      "in/return, no reading, -, 4/8, odometer cable broken, live",
    );
    expect(log(o.unit)).toEqual(["12000 first", "12000 check_out"]);
    expect(odometer(o.unit)).toBe(12_000);
  });

  it("E4 a lower reading: asked, with nothing written; confirmed, it corrects the log. 12,000.0 again is not lower, 11,999.9 is", async () => {
    const o = await ready(12_000);
    const ask = (value: number, more = {}) =>
      answer(
        pickUp(staff(), shop, o.orderId, {
          checks: [{ rental_id: o.rental, ...km(value, more) }],
        }),
      );
    const before = everything(shop, o.orderId, [o.unit]);
    const asked = {
      ok: false,
      reason: "lower_reading",
      rental_id: o.rental,
      unit_id: o.unit,
      current: 12_000,
    };
    expect(await ask(11_950)).toEqual(asked);
    expect(await ask(11_950, { confirm_lower: false })).toEqual(asked);
    expect(await ask(11_999.9)).toEqual(asked);
    expect(everything(shop, o.orderId, [o.unit])).toBe(before);

    expect(await ask(11_950, { confirm_lower: true })).toMatchObject({
      ok: true,
    });
    expect(log(o.unit)).toEqual([
      "12000 first superseded",
      "11950 check_out corrects",
    ]);
    expect(odometer(o.unit)).toBe(11_950);
    expect(odometerAudit(o.unit)).toEqual([
      `12000>11950 by ${shop.members.staff.id}`,
    ]);
    await returned(o.orderId, o.rental, { check_in: km(12_100) });
    expect(briefs(o.orderId)).toEqual([
      "out/pickup, 11950 km, typed 11950 km, no fuel, -, live",
      "in/return, 12100 km, typed 12100 km, no fuel, -, live",
    ]);

    // The twin: the same value is not lower, and needs no tick.
    const same = await ready(12_000);
    await picked(same.orderId, {
      checks: [{ rental_id: same.rental, ...km(12_000) }],
    });
    // On the way back too.
    expect(
      await answer(
        returnRental(staff(), shop, same.orderId, same.rental, {
          check_in: km(11_999.9),
        }),
      ),
    ).toEqual({
      ok: false,
      reason: "lower_reading",
      rental_id: same.rental,
      unit_id: same.unit,
      current: 12_000,
    });
    await returned(same.orderId, same.rental, {
      check_in: km(11_999.9, { confirm_lower: true }),
    });
    expect(odometer(same.unit)).toBe(11_999.9);
  });

  it("E5 a return dated before a later reading: not asked, logged only; dated exactly at that reading it is asked, one microsecond before it is not", async () => {
    const pickedLongAgo = async () => {
      const b = await bikes(shop, 12_000);
      const o = await reserved(
        shop,
        [{ product: b.product, unit: b.units[0] }],
        { from: -96, to: 47 },
      );
      await picked(o.orderId, {
        checks: [{ rental_id: o.rentalIds[0], ...km(12_000) }],
      });
      movePickupBack(o.rentalIds[0]!, b.units[0]!, 3);
      const read = moment("1 hour");
      mechanicReads(shop, b.units[0]!, 12_400, read);
      return { ...o, rental: o.rentalIds[0]!, unit: b.units[0]!, read };
    };
    const back = (o: Awaited<ReturnType<typeof pickedLongAgo>>, at: string) =>
      answer(
        returnRental(owner(), shop, o.orderId, o.rental, {
          returned_at: at,
          reason: "Nobody recorded it",
          check_in: km(12_350),
        }),
      );

    const o = await pickedLongAgo();
    const audit = odometerAudit(o.unit);
    const day = shifted(o.read, "-22 hours");
    expect(await back(o, day)).toMatchObject({ ok: true });
    expect(log(o.unit)).toEqual([
      "12000 first",
      "12000 check_out",
      "12400 manual",
      "12350 check_in",
    ]);
    expect(Date.parse(readings(o.unit)[3]!.at)).toBe(Date.parse(day));
    expect(odometer(o.unit)).toBe(12_400);
    expect(odometerAudit(o.unit)).toEqual(audit);
    expect(briefs(o.orderId)[1]).toBe(
      "in/return, 12350 km, typed 12350 km, no fuel, -, live",
    );

    const exact = await pickedLongAgo();
    const before = everything(shop, exact.orderId, [exact.unit]);
    expect(await back(exact, exact.read)).toEqual({
      ok: false,
      reason: "lower_reading",
      rental_id: exact.rental,
      unit_id: exact.unit,
      current: 12_400,
    });
    expect(everything(shop, exact.orderId, [exact.unit])).toBe(before);
    expect(
      await back(exact, shifted(exact.read, "-1 microsecond")),
    ).toMatchObject({ ok: true });
    expect(odometer(exact.unit)).toBe(12_400);
  });

  it("E5 at a pickup: a vehicle whose latest reading is dated later than now is not asked, and only logged", async () => {
    const o = await ready(12_000);
    const ahead = sql(`
      insert into platform.odometer_readings (tenant_id, unit_id, km, source, at)
      values ('${shop.id}', '${o.unit}', 12000, 'manual', clock_timestamp() + interval '1 hour');`);
    expect(ahead.failed).toBe("");
    await picked(o.orderId, {
      checks: [{ rental_id: o.rental, ...km(11_900) }],
    });
    expect(odometer(o.unit)).toBe(12_000);
    expect(log(o.unit)).toEqual([
      "12000 first",
      "12000 manual",
      "11900 check_out",
    ]);
  });

  it("E6 picked up before these records were kept: the return has its own record and the vehicle moves", async () => {
    const o = await ready(12_000);
    await picked(o.orderId);
    // As if the pickup had been made before the migration: no record.
    const gone = sql(`
      begin;
      set local session_replication_role = replica;
      delete from platform.inspections where order_id = '${o.orderId}';
      commit;`);
    expect(gone.failed).toBe("");
    await returned(o.orderId, o.rental, { check_in: km(12_350, { fuel: 8 }) });
    expect(briefs(o.orderId)).toEqual([
      "in/return, 12350 km, typed 12350 km, 8/8, -, live",
    ]);
    expect(odometer(o.unit)).toBe(12_350);
  });

  it("E7 miles: the value typed is kept beside its km (10,000.0 mi is 16,093.4 km, 10,525.0 mi is 16,938.3 km)", async () => {
    const b = await bikes(miles, 16_000);
    const o = await reserved(miles, [{ product: b.product, unit: b.units[0] }]);
    const db = miles.members.staff.db;
    expect(
      await answer(
        pickUp(db, miles, o.orderId, {
          checks: [{ rental_id: o.rentalIds[0], ...mi(10_000, 16_093.4) }],
        }),
      ),
    ).toMatchObject({ ok: true });
    expect(
      await answer(
        returnRental(db, miles, o.orderId, o.rentalIds[0]!, {
          check_in: mi(10_525, 16_938.3),
        }),
      ),
    ).toMatchObject({ ok: true });
    expect(briefs(o.orderId)).toEqual([
      "out/pickup, 16093.4 km, typed 10000 mi, no fuel, -, live",
      "in/return, 16938.3 km, typed 10525 mi, no fuel, -, live",
    ]);
    expect(odometer(b.units[0]!)).toBe(16_938.3);
  });

  it("E9 no fuel gauge: null and left out are the same, no fuel; an empty tank is 0", async () => {
    const o = await ready(4_200);
    await picked(o.orderId, {
      checks: [{ rental_id: o.rental, ...km(4_200, { fuel: null }) }],
    });
    await returned(o.orderId, o.rental, { check_in: km(4_200, { fuel: 0 }) });
    expect(briefs(o.orderId)).toEqual([
      "out/pickup, 4200 km, typed 4200 km, no fuel, -, live",
      "in/return, 4200 km, typed 4200 km, 0/8, -, live",
    ]);
  });

  it("E11 two vehicles, one with no unit, a check for the other only: blocked (no_unit), not check_missing; a check for the one with no unit is no mismatch", async () => {
    const a = await bikes(shop, 700);
    const b = await bikes(shop, 800);
    const o = await reserved(shop, [
      { product: a.product, unit: a.units[0] },
      { product: b.product, unit: b.units[0] },
    ]);
    const bare = sql(
      `delete from platform.unit_blocks where reservation_id = '${o.reservationIds[1]}';`,
    );
    expect(bare.failed).toBe("");
    const before = everything(shop, o.orderId, [a.units[0]!, b.units[0]!]);
    const blocked = {
      ok: false,
      reason: "blocked",
      blockers: [
        { rental_id: o.rentalIds[1], unit_id: null, reason: "no_unit" },
      ],
    };
    const first = { rental_id: o.rentalIds[0], ...km(700) };
    const second = { rental_id: o.rentalIds[1], ...km(800) };
    expect(
      await answer(pickUp(staff(), shop, o.orderId, { checks: [first] })),
    ).toEqual(blocked);
    expect(
      await answer(
        pickUp(staff(), shop, o.orderId, { checks: [first, second] }),
      ),
    ).toEqual(blocked);
    expect(everything(shop, o.orderId, [a.units[0]!, b.units[0]!])).toBe(
      before,
    );
  });

  it("several vehicles in one pickup: each gets its own reading; a check in capitals is the same rental", async () => {
    const b = await bikes(shop, 100, 200, 300);
    const o = await reserved(
      shop,
      b.units.map((unit) => ({ product: b.product, unit })),
    );
    await picked(o.orderId, {
      checks: [
        { rental_id: o.rentalIds[2]!.toUpperCase(), ...km(333) },
        { rental_id: o.rentalIds[0], ...km(111) },
        { rental_id: o.rentalIds[1], no_reading_reason: "Dead display" },
      ],
    });
    expect(b.units.map(odometer)).toEqual([111, 200, 333]);
    const of = new Map(inspections(o.orderId).map((i) => [i.rental_id, i]));
    expect(o.rentalIds.map((r) => of.get(r)!.odometer_km)).toEqual([
      111,
      null,
      333,
    ]);
    expect(o.rentalIds.map((r) => of.get(r)!.unit_id)).toEqual(b.units);
    // A return names one rental: its own vehicle, no other.
    await returned(o.orderId, o.rentalIds[0]!, { check_in: km(150) });
    expect(b.units.map(odometer)).toEqual([150, 200, 333]);
  });

  it("a Moto Mangos order picks up and returns with checks, and so does the server (nobody is named)", async () => {
    const o = await ready(900);
    const online = sql(
      `update platform.orders set channel = 'marketplace' where id = '${o.orderId}';`,
    );
    expect(online.failed).toBe("");
    expect(
      await answer(
        pickUp(service, shop, o.orderId, {
          checks: [{ rental_id: o.rental, ...km(905, { fuel: 7 }) }],
        }),
      ),
    ).toMatchObject({ ok: true });
    await returned(o.orderId, o.rental, { check_in: km(990, { fuel: 3 }) });
    expect(briefs(o.orderId)).toEqual([
      "out/pickup, 905 km, typed 905 km, 7/8, -, live",
      "in/return, 990 km, typed 990 km, 3/8, -, live",
    ]);
    expect(inspections(o.orderId).map((i) => i.recorded_by)).toEqual([
      null,
      shop.members.staff.id,
    ]);
  });
});

// ================================================================== refusals

describe("the refusals, each alone and in order, with nothing written", () => {
  it("pick_up(): not_found, check_mismatch (already out, not asked for, gear), check_missing, before_pickup_time before lower_reading", async () => {
    const b = await bikes(shop, 100, 200);
    const helmet = await gear(shop);
    const now = Date.now();
    const from = new Date(now - 3_600_000);
    const to = new Date(now + 86_400_000);
    const o = await order(shop, [
      { product: b.product, unit: b.units[0], from, to },
      { product: b.product, unit: b.units[1], from, to },
      { product: helmet, parent: 0, from, to },
    ]);
    const [one, two, hat] = o.rentalIds as [string, string, string];
    const other = await ready(5);
    const ask = async (request: Record<string, unknown>) => {
      const before = everything(shop, o.orderId, b.units);
      const got = await answer(pickUp(staff(), shop, o.orderId, request));
      expect(got.ok, JSON.stringify(got)).toBe(false);
      expect(everything(shop, o.orderId, b.units)).toBe(before);
      return got;
    };
    const c1 = { rental_id: one, ...km(100) };
    const c2 = { rental_id: two, ...km(200) };

    expect(
      await ask({ checks: [{ rental_id: other.rental, ...km(5) }] }),
    ).toEqual({ ok: false, reason: "not_found" });
    // Gear, though this call hands it over.
    expect(
      await ask({ checks: [c1, c2, { rental_id: hat, ...km(1) }] }),
    ).toEqual({ ok: false, reason: "check_mismatch" });
    // On the order, not asked for; judged before the entry that is missing.
    expect(await ask({ rental_ids: [one], checks: [c2] })).toEqual({
      ok: false,
      reason: "check_mismatch",
    });
    expect(await ask({ checks: [c1] })).toEqual({
      ok: false,
      reason: "check_missing",
    });
    // Before "lower": the missing entry is said first.
    expect(await ask({ checks: [{ rental_id: one, ...km(1) }] })).toEqual({
      ok: false,
      reason: "check_missing",
    });
    // Already out.
    await picked(o.orderId, { rental_ids: [one], checks: [c1] });
    expect(await ask({ checks: [c1, c2] })).toEqual({
      ok: false,
      reason: "check_mismatch",
    });

    // The pickup time is judged before the reading.
    const alone = await bikes(shop, 200);
    const early = await reserved(
      shop,
      [{ product: alone.product, unit: alone.units[0] }],
      { from: 100, to: 120 },
    );
    expect(
      await answer(
        pickUp(staff(), shop, early.orderId, {
          checks: [{ rental_id: early.rentalIds[0], ...km(1) }],
        }),
      ),
    ).toEqual({
      ok: false,
      reason: "before_pickup_time",
      rental_id: early.rentalIds[0],
      starts_at: expect.any(String),
    });
  });

  it("pick_up(): blocked is said before a lower reading", async () => {
    const o = await ready(100);
    const off = sql(
      `update platform.units set status = 'maintenance' where id = '${o.unit}';`,
    );
    expect(off.failed).toBe("");
    expect(
      await answer(
        pickUp(staff(), shop, o.orderId, {
          checks: [{ rental_id: o.rental, ...km(1) }],
        }),
      ),
    ).toEqual({
      ok: false,
      reason: "blocked",
      blockers: [
        { rental_id: o.rental, unit_id: o.unit, reason: "unit_not_active" },
      ],
    });
  });

  it("return_rental(): a late charge beside a lower check-in: asked with no charge stored; confirmed, one charge, one record, the reading saved", async () => {
    const b = await bikes(shop, 12_000);
    const unit = b.units[0]!;
    const o = await reserved(shop, [{ product: b.product, unit }], {
      from: -5,
      to: -2,
    });
    const rental = o.rentalIds[0]!;
    await picked(o.orderId, { checks: [{ rental_id: rental, ...km(12_000) }] });
    movePickupBack(rental, unit, 1);
    const endsAt = new Date(
      sqlValue(
        `select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from platform.rentals where id = '${rental}';`,
      ),
    );
    const at = new Date(Date.now() - 1000);
    /** ฿300, in satang. The confirmed call sends the same request again. */
    const back = (more = {}) =>
      answer(
        returnRental(staff(), shop, o.orderId, rental, {
          returned_at: at.toISOString(),
          priced_at: at.toISOString(),
          late_charge: lateCharge(
            [{ index: 0, productId: b.product, endsAt }],
            at,
            30_000,
          ),
          check_in: km(11_950, more),
        }),
      );
    const charges = () =>
      JSON.parse(
        sqlValue(
          `select coalesce(json_agg(json_build_object('id', id, 'kind', kind, 'total', total, 'status', status)), '[]') from platform.order_charges where order_id = '${o.orderId}';`,
        ),
      ) as { id: string }[];
    const returnCharge = () =>
      sqlValue(
        `select coalesce(return_charge_id::text, '-') from platform.rentals where id = '${rental}';`,
      );

    const before = everything(shop, o.orderId, [unit]);
    expect(await back()).toEqual({
      ok: false,
      reason: "lower_reading",
      rental_id: rental,
      unit_id: unit,
      current: 12_000,
    });
    expect(charges()).toEqual([]);
    expect(returnCharge()).toBe("-");
    expect(reservationStates(o.orderId)).toBe("out");
    expect(everything(shop, o.orderId, [unit])).toBe(before);

    const done = await back({ confirm_lower: true });
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true, late: true });
    expect(charges()).toEqual([
      {
        id: done.charge_id,
        kind: "late_return",
        total: 30_000,
        status: "open",
      },
    ]);
    expect(returnCharge()).toBe(done.charge_id);
    expect(reservationStates(o.orderId)).toBe("returned");
    expect(briefs(o.orderId)).toEqual([
      "out/pickup, 12000 km, typed 12000 km, no fuel, -, live",
      "in/return, 11950 km, typed 11950 km, no fuel, -, live",
    ]);
    expect(log(unit)).toEqual([
      "12000 first superseded",
      "12000 check_out superseded",
      "11950 check_in corrects",
    ]);
    expect(odometer(unit)).toBe(11_950);
  });

  it("return_rental(): its own refusals first, then check_mismatch for gear; never check_missing", async () => {
    const helmet = await gear(shop);
    const now = Date.now();
    const o = await order(shop, [
      {
        product: helmet,
        type: "gear",
        from: new Date(now - 3_600_000),
        to: new Date(now + 86_400_000),
      },
    ]);
    expect(
      await answer(
        returnRental(staff(), shop, o.orderId, o.rentalIds[0]!, {
          check_in: km(1),
        }),
      ),
    ).toEqual({ ok: false, reason: "not_out" });
    await picked(o.orderId);
    expect(inspections(o.orderId)).toEqual([]);
    expect(
      await answer(
        returnRental(staff(), shop, o.orderId, o.rentalIds[0]!, {
          check_in: km(1),
        }),
      ),
    ).toEqual({ ok: false, reason: "check_mismatch" });
    await returned(o.orderId, o.rentalIds[0]!);

    // A vehicle with its extra, no check at all: goes through.
    const bike = await ready(50);
    await picked(bike.orderId, {
      checks: [{ rental_id: bike.rental, ...km(50) }],
    });
    // The time is judged before the reading.
    expect(
      await answer(
        returnRental(staff(), shop, bike.orderId, bike.rental, {
          returned_at: new Date(Date.now() + 3_600_000).toISOString(),
          check_in: km(1),
        }),
      ),
    ).toEqual({ ok: false, reason: "in_the_future" });
    await returned(bike.orderId, bike.rental);
  });

  it("a distance unit that is not the shop's any more: try_again, both ways round, nothing written; a reason needs no unit", async () => {
    const o = await ready(100);
    const before = everything(shop, o.orderId, [o.unit]);
    expect(
      await answer(
        pickUp(staff(), shop, o.orderId, {
          checks: [{ rental_id: o.rental, ...mi(100, 160.9) }],
        }),
      ),
    ).toEqual({ ok: false, reason: "try_again" });
    expect(everything(shop, o.orderId, [o.unit])).toBe(before);
    await picked(o.orderId, {
      checks: [{ rental_id: o.rental, no_reading_reason: "Dark" }],
    });
    expect(
      await answer(
        returnRental(staff(), shop, o.orderId, o.rental, {
          check_in: mi(100, 160.9),
        }),
      ),
    ).toEqual({ ok: false, reason: "try_again" });

    const b = await bikes(miles, 100);
    const m = await reserved(miles, [{ product: b.product, unit: b.units[0] }]);
    expect(
      await answer(
        pickUp(miles.members.staff.db, miles, m.orderId, {
          checks: [{ rental_id: m.rentalIds[0], ...km(200) }],
        }),
      ),
    ).toEqual({ ok: false, reason: "try_again" });
  });

  it("the vehicle's row held by someone else: try_again when it gets a reading, before blocked and lower_reading; 'No reading', gear and a call with no check don't mind", async () => {
    const { productId: helmets, unitIds: hats } = await addGear(shop);
    const b = await bikes(shop, 100, 200);
    const now = Date.now();
    const span = {
      from: new Date(now - 3_600_000),
      to: new Date(now + 86_400_000),
    };
    const o = await order(shop, [
      { product: b.product, unit: b.units[0], ...span },
      { product: b.product, unit: b.units[1], ...span },
      {
        product: helmets,
        type: "gear",
        ...span,
      },
    ]);
    const plain = await ready(300);

    /** `request` sent while another session holds these units' rows. */
    const whileHeld = async (
      units: string[],
      send: () => Promise<Answer>,
      strength = "no key update",
    ) => {
      const gate = await closedGate();
      const marker = `ck-row-${units[0]}-${Math.random()}`;
      const holder = sqlBackground(
        [
          "begin;",
          `select 1 from platform.units where id in (${units.map((u) => `'${u}'`).join(", ")}) for ${strength};`,
          gate.wait(marker),
          "commit;",
        ].join("\n"),
      );
      await holding(marker, holder);
      const got = await send();
      await stillHolding(marker);
      await gate.open();
      expect((await holder).failed).toBe("");
      return got;
    };
    const send = (request: Record<string, unknown> | null) => () =>
      answer(pickUp(staff(), shop, o.orderId, request));
    const reads = {
      rental_id: o.rentalIds[0],
      ...km(1), // lower too: the held row is said first
    };
    const none = { rental_id: o.rentalIds[1], no_reading_reason: "Broken" };

    const before = everything(shop, o.orderId, b.units);
    expect(
      await whileHeld([b.units[0]!], send({ checks: [reads, none] })),
    ).toEqual({ ok: false, reason: "try_again" });
    expect(everything(shop, o.orderId, b.units)).toBe(before);
    // The gear's row and the "No reading" vehicle's, held: no matter.
    expect(
      await whileHeld(
        [...hats, b.units[1]!],
        send({ checks: [{ ...reads, ...km(100) }, none] }),
      ),
    ).toMatchObject({ ok: true });
    // No check: as before.
    expect(
      await whileHeld([plain.unit], () =>
        answer(pickUp(staff(), shop, plain.orderId)),
      ),
    ).toMatchObject({ ok: true });
    // The way back.
    const back =
      (rental: string, request: Record<string, unknown> | null) => () =>
        answer(returnRental(staff(), shop, o.orderId, rental, request));
    const out = everything(shop, o.orderId, b.units);
    expect(
      await whileHeld(
        [b.units[0]!],
        back(o.rentalIds[0]!, { check_in: km(1) }),
      ),
    ).toEqual({ ok: false, reason: "try_again" });
    expect(everything(shop, o.orderId, b.units)).toBe(out);
    expect(
      await whileHeld(
        [b.units[1]!],
        back(o.rentalIds[1]!, { check_in: { no_reading_reason: "Broken" } }),
      ),
    ).toMatchObject({ ok: true });
  });
});

// ================================================================ validation

describe("the shape is checked before any lock", () => {
  it("each malformed request is invalid_request at once, while another session holds the product's stock lock, the unit's lock and the order's row", async () => {
    const o = await ready(100);
    const r = o.rental;
    const good = km(100);
    const entries: [string, unknown][] = [
      ["no reading and no reason", {}],
      ["fuel alone", { fuel: 3 }],
      ["a reading and a reason", { ...good, no_reading_reason: "x" }],
      [
        "part of a reading and a reason",
        { odometer_unit: "km", no_reading_reason: "x" },
      ],
      ["km as text", { ...good, odometer_km: "100" }],
      ["typed as text", { ...good, odometer_typed: "100" }],
      ["km null", { ...good, odometer_km: null }],
      ["km only", { odometer_km: 100 }],
      ["no unit", { odometer_km: 100, odometer_typed: 100 }],
      ["no typed", { odometer_km: 100, odometer_unit: "km" }],
      ["another unit", { ...good, odometer_unit: "m" }],
      ["unit null", { ...good, odometer_unit: null }],
      ["unit in capitals", { ...good, odometer_unit: "KM" }],
      ["km and typed differ", { ...good, odometer_typed: 100.1 }],
      ["miles that don't match", mi(10_000, 16_093.5)],
      ["miles as km", mi(100, 100)],
      // 1.25 mi is 2.0 km all the same: refused for its own two decimals.
      ["miles with two decimals", mi(1.25, 2)],
      ["below zero", km(-0.1)],
      ["too large", km(100_000_000)],
      ["miles too large in km", mi(99_999_999.9, 160_934_399.8)],
      ["two decimals", km(100.05)],
      ["fuel 9", { ...good, fuel: 9 }],
      ["fuel -1", { ...good, fuel: -1 }],
      ["fuel 2.5", { ...good, fuel: 2.5 }],
      ["fuel as text", { ...good, fuel: "3" }],
      ["fuel true", { ...good, fuel: true }],
      ["confirm_lower as text", { ...good, confirm_lower: "yes" }],
      ["confirm_lower 1", { ...good, confirm_lower: 1 }],
      ["confirm_lower null", { ...good, confirm_lower: null }],
      ["a blank reason", { no_reading_reason: " \n\t " }],
      ["a reason of 201", { no_reading_reason: "x".repeat(201) }],
      ["a reason that is a number", { no_reading_reason: 5 }],
      ["a reason null", { no_reading_reason: null }],
      ["another key", { ...good, note: "x" }],
      ["a list", [good]],
      ["text", "100"],
      ["null", null],
    ];
    const pickups: [string, unknown][] = [
      ...entries.map(([what, entry]): [string, unknown] => [
        what,
        [
          entry !== null && typeof entry === "object" && !Array.isArray(entry)
            ? { rental_id: r, ...entry }
            : entry,
        ],
      ]),
      ["checks: null", null],
      ["checks: none", []],
      ["checks: an object", { rental_id: r, ...good }],
      [
        "checks: 201",
        Array.from({ length: 201 }, () => ({ rental_id: r, ...good })),
      ],
      ["no rental", [good]],
      ["rental null", [{ rental_id: null, ...good }]],
      ["rental not a uuid", [{ rental_id: "abc", ...good }]],
      [
        "a rental twice",
        [
          { rental_id: r, ...good },
          { rental_id: r, ...good },
        ],
      ],
      [
        "a rental twice, once in capitals",
        [
          { rental_id: r, ...good },
          { rental_id: r.toUpperCase(), ...good },
        ],
      ],
    ];
    const returns: [string, unknown][] = [
      ...entries,
      ["a rental inside", { rental_id: r, ...good }],
    ];

    const gate = await closedGate();
    const marker = `ck-shape-${r}`;
    const holder = sqlBackground(
      [
        "begin;",
        `select platform_private.lock_product_stock('${o.product}', array['${shop.locationId}']::uuid[]);`,
        `select platform_private.lock_units(array['${o.unit}']::uuid[]);`,
        `select 1 from platform.orders where id = '${o.orderId}' for update;`,
        gate.wait(marker),
        "rollback;",
      ].join("\n"),
    );
    await holding(marker, holder);
    for (const [what, checks] of pickups) {
      const { data, error } = await pickUp(staff(), shop, o.orderId, {
        checks,
      });
      expect(data, `pick_up, ${what}`).toBeNull();
      expect(`${error?.code} ${error?.message}`, `pick_up, ${what}`).toBe(
        "22023 invalid_request",
      );
    }
    for (const [what, check_in] of returns) {
      const { data, error } = await returnRental(staff(), shop, o.orderId, r, {
        check_in,
      });
      expect(data, `return_rental, ${what}`).toBeNull();
      expect(`${error?.code} ${error?.message}`, `return_rental, ${what}`).toBe(
        "22023 invalid_request",
      );
    }
    // Another order's rental: answered before the locks as well.
    expect(
      await answer(
        pickUp(staff(), shop, o.orderId, {
          checks: [{ rental_id: crypto.randomUUID(), ...good }],
        }),
      ),
    ).toEqual({ ok: false, reason: "not_found" });
    await stillHolding(marker);
    await gate.open();
    await holder;
    expect(inspections(o.orderId)).toEqual([]);
  });

  it("what JSON text can say and a client can't: fuel 6.0 is refused, 12000.00 km is taken; the edges 0 and 99,999,999.9, a reason of 200", () => {
    const shape = (value: string, key = "check_in") =>
      tried(
        `perform platform_private.check_request('${value}'::jsonb, '${key}')`,
      );
    const read = (value: string, more = "") =>
      `{"odometer_km": ${value}, "odometer_typed": ${value}, "odometer_unit": "km"${more}}`;
    expect(shape(read("5", ', "fuel": 6.0'))).toBe("22023 invalid_request");
    expect(shape(read("12000.00"))).toBe("passed");
    expect(shape(read("0"))).toBe("passed");
    expect(shape(read("99999999.9"))).toBe("passed");
    expect(shape(read("1e400"))).toBe("22023 invalid_request");
    expect(shape(`{"no_reading_reason": "${"x".repeat(200)}"}`)).toBe("passed");
    expect(shape(read("5"), "check_out")).toBe("22023 invalid_request");
    // What it answers: the rental in lower case, the reason trimmed.
    const rental = crypto.randomUUID();
    expect(
      JSON.parse(
        sqlValue(
          `select platform_private.check_request('[{"rental_id": "${rental.toUpperCase()}", "no_reading_reason": " broken "}]', 'checks');`,
        ),
      ),
    ).toEqual([{ rental_id: rental, no_reading_reason: "broken" }]);
    // An unknown key name means nobody's shape, never everybody's.
    expect(
      tried(
        `perform platform_private.check_request('${read("5")}'::jsonb, null)`,
      ),
    ).toBe("22023 invalid_request");
  });

  it("the miles: toKm() and the database agree on every tenth of a mile swept, and on every value nearest a rounding edge", () => {
    /** Tenths of a mile: a range, both ways worked out, compared by hash. */
    const sweep = (from: number, to: number) => {
      const hash = createHash("md5");
      let first = true;
      for (let start = from; start <= to; start += 50_000) {
        const part: string[] = [];
        for (let i = start; i < start + 50_000 && i <= to; i++)
          part.push(toKm(i / 10, "mi").toFixed(1));
        hash.update((first ? "" : ",") + part.join(","));
        first = false;
      }
      const inDb = sqlValue(
        `select md5(string_agg(round((i / 10.0)::numeric(9, 1) * 1.609344, 1)::text, ',' order by i)) from generate_series(${from}, ${to}) i;`,
      );
      expect(inDb, `${from} to ${to}`).toBe(hash.digest("hex"));
    };
    for (let start = 0; start < 3_000_000; start += 500_000)
      sweep(start, start + 499_999);
    sweep(99_500_000, 99_999_990);

    // typed × 1.609344 is a multiple of 0.0000064 tenths of a km, so no value
    // lands on a half: the nearest are 0.000032 of a tenth away. They come
    // round every 15,625 tenths of a mile.
    const near = Array.from({ length: 15_625 }, (_, i) => i).filter(
      (i) => Math.abs(((i * 1_609_344) % 1_000_000) - 500_000) <= 96,
    );
    expect(near.length).toBeGreaterThan(1);
    const edges: number[] = [];
    for (let base = 0; base + 15_625 <= 99_999_990; base += 15_625)
      for (const i of near) edges.push(base + i);
    const js = createHash("md5")
      .update(edges.map((i) => toKm(i / 10, "mi").toFixed(1)).join(","))
      .digest("hex");
    const db = sqlValue(
      `select md5(string_agg(round((i / 10.0)::numeric(9, 1) * 1.609344, 1)::text, ',' order by i)) from (select b * 15625 + n as i from generate_series(0, ${Math.floor((99_999_990 - 15_625) / 15_625)}) b, unnest(array[${near.join(", ")}]) n) x;`,
    );
    expect(db).toBe(js);

    // The function's own check, on the last 200 of them: taken as toKm()
    // has it, refused a tenth of a km either side.
    const entries = (by: number) =>
      JSON.stringify(
        edges
          .slice(-200)
          .filter((i) => toKm(i / 10, "mi") <= 99_999_999)
          .concat(edges.slice(0, 100))
          .slice(0, 200)
          .map((i) => ({
            rental_id: crypto.randomUUID(),
            odometer_km: Number((toKm(i / 10, "mi") + by).toFixed(1)),
            odometer_typed: i / 10,
            odometer_unit: "mi",
          })),
      );
    const call = (by: number) =>
      tried(
        `perform platform_private.check_request('${entries(by)}'::jsonb, 'checks')`,
      );
    expect(call(0)).toBe("passed");
    expect(call(0.1)).toBe("22023 invalid_request");
    expect(call(-0.1)).toBe("22023 invalid_request");
  });
});

// ====================================================================== undo

describe("undo", () => {
  it("revert_return() and revert_pickup() void the records; the log and the vehicle keep the reading; the next hand-over writes a new live record", async () => {
    const o = await ready(1_000);
    await picked(o.orderId, {
      checks: [{ rental_id: o.rental, ...km(1_010) }],
    });
    await returned(o.orderId, o.rental, { check_in: km(1_200) });
    const before = log(o.unit);
    expect(
      await answer(revertReturn(owner(), shop, o.orderId, o.rental)),
    ).toMatchObject({ ok: true });
    expect(briefs(o.orderId)).toEqual([
      "out/pickup, 1010 km, typed 1010 km, no fuel, -, live",
      "in/return, 1200 km, typed 1200 km, no fuel, -, voided",
    ]);
    expect(await answer(revertPickup(owner(), shop, o.orderId))).toMatchObject({
      ok: true,
    });
    const rows = inspections(o.orderId);
    expect(rows.map((r) => r.voided_at !== null)).toEqual([true, true]);
    expect(rows.map((r) => r.voided_by)).toEqual([
      shop.members.owner.id,
      shop.members.owner.id,
    ]);
    expect(log(o.unit)).toEqual(before);
    expect(odometer(o.unit)).toBe(1_200);

    await picked(o.orderId, {
      checks: [{ rental_id: o.rental, ...km(1_200) }],
    });
    expect(briefs(o.orderId).slice(2)).toEqual([
      "out/pickup, 1200 km, typed 1200 km, no fuel, -, live",
    ]);
    // The voided rows did not move again.
    expect(inspections(o.orderId).slice(0, 2)).toEqual(rows);

    // A second time round, beside rows voided before.
    await returned(o.orderId, o.rental, { check_in: km(1_300) });
    expect(
      await answer(revertReturn(owner(), shop, o.orderId, o.rental)),
    ).toMatchObject({ ok: true });
    await returned(o.orderId, o.rental, { check_in: km(1_300) });
    expect(
      await answer(revertReturn(owner(), shop, o.orderId, o.rental)),
    ).toMatchObject({ ok: true });
    expect(await answer(revertPickup(owner(), shop, o.orderId))).toMatchObject({
      ok: true,
    });
    const all = inspections(o.orderId);
    expect(all).toHaveLength(5);
    expect(all.every((r) => r.voided_at !== null)).toBe(true);
    expect(all.slice(0, 2)).toEqual(rows);
  });

  it("revert_return() of one rental leaves the other's check-in, and revert_pickup() voids check-out records only", async () => {
    const b = await bikes(shop, 10, 20);
    const o = await reserved(
      shop,
      b.units.map((unit) => ({ product: b.product, unit })),
    );
    await picked(o.orderId);
    for (const rental of o.rentalIds) await returned(o.orderId, rental);
    const live = () =>
      inspections(o.orderId)
        .filter((i) => i.voided_at === null)
        .map((i) => `${i.kind} ${o.rentalIds.indexOf(i.rental_id)}`)
        .sort();
    expect(
      await answer(revertReturn(owner(), shop, o.orderId, o.rentalIds[0]!)),
    ).toMatchObject({ ok: true });
    expect(live()).toEqual(["in 1", "out 0", "out 1"]);
    // A live check-in on a vehicle that is out: no function leaves one, so it
    // is put there by hand.
    const put = sql(`
      insert into platform.inspections
        (tenant_id, order_id, rental_id, reservation_id, unit_id, kind, via, at)
      select tenant_id, order_id, rental_id, reservation_id, unit_id, 'in', 'correction', at
      from platform.inspections
      where rental_id = '${o.rentalIds[0]}' and kind = 'out';`);
    expect(put.failed).toBe("");
    expect(
      await answer(revertPickup(owner(), shop, o.orderId, [o.rentalIds[0]!])),
    ).toMatchObject({ ok: true });
    expect(live()).toEqual(["in 0", "in 1", "out 1"]);
  });

  it("write_checks(): an answer of the odometer's writer that is not ok is raised, and nothing is written", async () => {
    const o = await ready(1_000);
    await picked(o.orderId);
    const reservation = inspections(o.orderId)[0]!.reservation_id;
    expect(
      triedAsServer(`perform platform_private.write_checks(
        '${shop.id}', '${o.orderId}', array['${reservation}']::uuid[],
        '[{"rental_id": "${o.rental}", "odometer_km": 900, "odometer_typed": 900, "odometer_unit": "km"}]',
        'in', 'return', clock_timestamp())`),
    ).toBe("P0001 lower_reading");
  });

  it("revert_return() takes back a difference's amounts by [0-9]: the same values as \\d before, but not another script's digits, which the cast would have refused", () => {
    const pattern = /\(k\.value #>> '\{\}'\) ~ '([^']+)'/.exec(
      sqlValue(
        "select prosrc from pg_proc where oid = 'platform.revert_return(uuid,uuid,uuid)'::regprocedure;",
      ),
    )?.[1];
    expect(pattern).toBe("^-?[0-9]+$");
    const takes = (value: string, by: string) =>
      sqlValue(`select ('${value}' ~ '${by}')::text;`) === "true";
    for (const [value, yes] of [
      ["0", true],
      ["5", true],
      ["-5", true],
      ["007", true],
      ["922337203685477", true],
      ["", false],
      ["-", false],
      ["--5", false],
      ["+5", false],
      [" 5", false],
      ["5 ", false],
      ["5.0", false],
      ["5a", false],
      ["1e3", false],
    ] as [string, boolean][]) {
      expect(takes(value, pattern!), `"${value}"`).toBe(yes);
      expect(takes(value, "^-?\\d+$"), `"${value}" before`).toBe(yes);
    }
    // Thai, Arabic-Indic and full-width: never a number to a cast.
    for (const value of ["๕", "-๕", "5๕", "٥", "５"]) {
      expect(takes(value, pattern!), value).toBe(false);
      expect(tried(`perform '${value}'::bigint`), value).toMatch(/^22P02 /);
    }
  });

  it("revert_pickup() of one rental leaves the other's record", async () => {
    const b = await bikes(shop, 10, 20);
    const o = await reserved(
      shop,
      b.units.map((unit) => ({ product: b.product, unit })),
    );
    await picked(o.orderId);
    expect(
      await answer(revertPickup(owner(), shop, o.orderId, [o.rentalIds[0]!])),
    ).toMatchObject({ ok: true });
    const of = new Map(
      inspections(o.orderId).map((i) => [i.rental_id, i.voided_at]),
    );
    expect(of.get(o.rentalIds[0]!)).not.toBeNull();
    expect(of.get(o.rentalIds[1]!)).toBeNull();
  });

  it("after a swap, both undos leave the old vehicle's records live, and void only the vehicle's the rental has now", async () => {
    const a = await bikes(shop, 5_000);
    const b = await bikes(shop, 6_000);
    const now = Date.now();
    const to = new Date(now + 47 * 3_600_000);
    const o = await order(
      shop,
      [
        {
          product: a.product,
          unit: a.units[0],
          from: new Date(now - 3_600_000),
          to,
        },
      ],
      { charge: 2_000 },
    );
    const rental = o.rentalIds[0]!;
    await picked(o.orderId, { checks: [{ rental_id: rental, ...km(5_000) }] });
    // By the database's clock: after the pickup it has just stamped.
    const at = new Date(moment("0 seconds"));
    const swapped = await answer(
      swapUnit(staff(), shop, o.orderId, rental, {
        unit_id: b.units[0],
        was_unit_id: a.units[0],
        at: at.toISOString(),
        charge: swapCharge(b.product, a.product, at, to, 1_000, 1_000),
      }),
    );
    expect(swapped, JSON.stringify(swapped)).toMatchObject({ ok: true });

    // The return is of the new vehicle; its undo voids that record alone.
    await returned(o.orderId, rental, { check_in: km(6_100) });
    const live = () =>
      inspections(o.orderId).map(
        (i) =>
          `${i.unit_id === a.units[0] ? "A" : "B"} ${i.kind} ${i.voided_at ? "voided" : "live"}`,
      );
    // The swap was sent no reading: its two records say "No reading".
    expect(live()).toEqual(["A out live", "A in live", "B out live", "B in live"]);
    expect(
      await answer(revertReturn(owner(), shop, o.orderId, rental)),
    ).toMatchObject({ ok: true });
    expect(live()).toEqual(["A out live", "A in live", "B out live", "B in voided"]);

    // Undo pickup: the reservation it undoes is the new vehicle's, and so is
    // the one record it voids. The old one's two stay.
    expect(await answer(revertPickup(owner(), shop, o.orderId))).toMatchObject({
      ok: true,
    });
    expect(live()).toEqual(["A out live", "A in live", "B out voided", "B in voided"]);
    await picked(o.orderId, { checks: [{ rental_id: rental, ...km(6_100) }] });
    expect(await answer(revertPickup(owner(), shop, o.orderId))).toMatchObject({
      ok: true,
    });
    expect(live()).toEqual([
      "A out live",
      "A in live",
      "B out voided",
      "B in voided",
      "B out voided",
    ]);
  });

  it("edit_return_time() leaves the record and its reading as they were", async () => {
    const o = await ready(100);
    await picked(o.orderId, { checks: [{ rental_id: o.rental, ...km(100) }] });
    movePickupBack(o.rental, o.unit, 0.01);
    const back = await returned(o.orderId, o.rental, { check_in: km(140) });
    const before = {
      records: JSON.stringify(inspections(o.orderId)),
      log: JSON.stringify(readings(o.unit)),
    };
    const was = new Date(back.returned_at as string);
    const edited = await answer(
      editReturnTime(owner(), shop, o.orderId, o.rental, {
        returned_at: moment("3 minutes"),
        was_returned_at: back.returned_at,
        reason: "Wrong time typed",
      }),
    );
    expect(edited, JSON.stringify(edited)).toMatchObject({ ok: true });
    expect(
      Date.parse(
        sqlValue(
          `select returned_at from platform.rentals where id = '${o.rental}';`,
        ),
      ),
    ).toBeLessThan(was.getTime());
    expect(JSON.stringify(inspections(o.orderId))).toBe(before.records);
    expect(JSON.stringify(readings(o.unit))).toBe(before.log);
  });
});

// ================================================================= the table

describe("platform.inspections", () => {
  const refused = "42501 append_only";
  const undo = async (o: Awaited<ReturnType<typeof ready>>) => {
    expect(await answer(revertPickup(owner(), shop, o.orderId))).toMatchObject({
      ok: true,
    });
  };

  it("a direct update, delete and truncate are refused, for the database's owner and the server; voiding goes through once, whole", async () => {
    const o = await ready(100);
    await picked(o.orderId, { checks: [{ rental_id: o.rental, ...km(100) }] });
    const id = inspections(o.orderId)[0]!.id;
    const who = shop.members.owner.id;
    const row = `where id = '${id}'`;
    const set = (what: string) =>
      `update platform.inspections set ${what} ${row}`;
    const voided = `voided_at = now(), voided_by = '${who}'`;
    for (const what of [
      "fuel_eighths = 1",
      "at = now()",
      "odometer_km = odometer_km",
      "recorded_by = null",
      "voided_at = now()",
      `voided_by = '${who}'`,
      `${voided}, fuel_eighths = 1`,
      `${voided}, at = now()`,
    ])
      expect(tried(set(what)), what).toBe(refused);
    expect(tried(`delete from platform.inspections ${row}`)).toBe(refused);
    expect(tried("truncate platform.inspections")).toBe(refused);
    expect(tried("truncate platform.inspections cascade")).toBe(refused);
    // Its own guard answers, for a service role given the right too.
    for (const statement of [
      "truncate platform.inspections",
      "truncate platform.inspections cascade",
    ])
      expect(
        tried(
          statement,
          "grant truncate on platform.inspections to service_role; set local role service_role;",
        ),
      ).toBe(refused);
    // The service role holds no right to write it at all.
    for (const statement of [
      set("fuel_eighths = 1"),
      `delete from platform.inspections ${row}`,
      "truncate platform.inspections",
    ])
      expect(tried(statement, "set local role service_role;")).toMatch(
        /^42501 permission denied for table inspections/,
      );
    // With the server's claims, as the owner: the guard asks nobody's role.
    expect(triedAsServer(`delete from platform.inspections ${row}`)).toBe(
      refused,
    );

    expect(sql(`${set(voided)};`).failed).toBe("");
    // Voided: not again, not back, and not deleted by hand (E1).
    for (const what of [
      voided,
      "voided_at = null, voided_by = null",
      "fuel_eighths = 1",
    ])
      expect(tried(set(what)), what).toBe(refused);
    expect(tried(`delete from platform.inspections ${row}`)).toBe(refused);
    expect(triedAsServer(`delete from platform.inspections ${row}`)).toBe(
      refused,
    );
    expect(inspections(o.orderId)).toHaveLength(1);
  });

  it("its checks: a half reading, a wrong km, a reading not in the log, a reason beside a reading, half voided, a kind that doesn't fit, a second live record", async () => {
    const o = await ready(100);
    await picked(o.orderId, {
      checks: [{ rental_id: o.rental, ...km(100) }],
    });
    const [row] = inspections(o.orderId);
    const base: Record<string, string> = {
      tenant_id: `'${shop.id}'`,
      order_id: `'${o.orderId}'`,
      rental_id: `'${o.rental}'`,
      reservation_id: `'${o.reservationIds[0]}'`,
      unit_id: `'${o.unit}'`,
      kind: "'in'",
      via: "'return'",
      at: "now()",
    };
    const reading = {
      odometer_km: "100",
      odometer_typed: "100",
      odometer_unit: "'km'",
      reading_id: `'${row!.reading_id}'`,
    };
    const insert = (more: Record<string, string>) => {
      const all = { ...base, ...more };
      return tried(
        `insert into platform.inspections (${Object.keys(all).join(", ")}) values (${Object.values(all).join(", ")})`,
      );
    };
    expect(insert({})).toBe("passed");
    expect(insert(reading)).toBe("passed");
    expect(
      insert({
        ...reading,
        odometer_typed: "100",
        odometer_km: "160.9",
        odometer_unit: "'mi'",
      }),
    ).toBe("passed");
    for (const [more, name] of [
      [{ ...reading, odometer_typed: "null" }, "odometer"],
      [{ ...reading, odometer_unit: "null" }, "odometer"],
      [{ odometer_typed: "100" }, "odometer"],
      [{ odometer_unit: "'km'" }, "odometer"],
      [{ ...reading, odometer_km: "100.1" }, "odometer"],
      [{ ...reading, odometer_unit: "'mi'" }, "odometer"],
      [{ ...reading, odometer_unit: "'m'" }, "odometer_unit"],
      [{ ...reading, reading_id: "null" }, "reading_logged"],
      [{ reading_id: reading.reading_id }, "reading_logged"],
      [{ ...reading, no_reading_reason: "'x'" }, "reason_or_reading"],
      [{ no_reading_reason: "''" }, "reason_length"],
      [{ no_reading_reason: "repeat('x', 201)" }, "reason_length"],
      [{ fuel_eighths: "9" }, "fuel"],
      [{ fuel_eighths: "-1" }, "fuel"],
      [{ voided_at: "now()" }, "voided"],
      [{ kind: "'out'" }, "kind_via"],
      [{ via: "'pickup'" }, "kind_via"],
      [{ via: "'return_early'", kind: "'out'" }, "kind_via"],
      [{ kind: "'both'", via: "'swap'" }, "kind"],
      [{ via: "'found'" }, "via"],
      [
        {
          via: "'correction'",
          id: "'00000000-0000-4000-8000-000000000001'",
          corrects_id: "'00000000-0000-4000-8000-000000000001'",
        },
        "not_its_own",
      ],
    ] as [Record<string, string>, string][])
      expect(insert(more), JSON.stringify(more)).toMatch(
        new RegExp(`^23514 .*\\[inspections_${name}\\]$`),
      );
    expect(insert({ kind: "'out'", via: "'pickup'" })).toMatch(
      /^23505 .*\[inspections_one_live\]$/,
    );
  });

  it("its keys: only a user, a unit and a shop of its own; the shop and the vehicle cascade, nothing else has a delete action", () => {
    expect(
      sqlValue(`
        select string_agg(conname || ' ' || confrelid::regclass || ' ' || confdeltype::text, E'\\n' order by conname)
        from pg_constraint where conrelid = 'platform.inspections'::regclass and contype = 'f';`).split(
        "\n",
      ),
    ).toEqual([
      "inspections_corrects_fkey platform.inspections a",
      "inspections_order_fkey platform.orders a",
      "inspections_reading_fkey platform.odometer_readings a",
      "inspections_recorded_by_fkey platform.users a",
      "inspections_rental_fkey platform.rentals a",
      "inspections_reservation_fkey platform.reservations a",
      "inspections_tenant_id_fkey platform.tenants c",
      "inspections_unit_fkey platform.units c",
      "inspections_voided_by_fkey platform.users a",
    ]);
  });

  it("the odometer log's key to rentals still has no delete action, and says why", () => {
    expect(
      sqlValue(
        `select confdeltype::text || ' ' || coalesce(obj_description(oid, 'pg_constraint'), '-') from pg_constraint where conname = 'odometer_readings_rental_fkey';`,
      ),
    ).toMatch(/^a No delete action, on purpose \(check-out PR 1\)/);
  });

  it("a shop's delete takes its records, live and voided, with readings and without", async () => {
    const gone = await createTenant("checkout-gone", BANGKOK);
    let deleted = false;
    onTestFinished(async () => {
      if (!deleted) await deleteTenant(gone);
    });
    const b = await bikes(gone, 100, 200);
    const o = await reserved(
      gone,
      b.units.map((unit) => ({ product: b.product, unit })),
    );
    const db = gone.members.owner.db;
    const checks = [
      { rental_id: o.rentalIds[0], ...km(120) },
      { rental_id: o.rentalIds[1], no_reading_reason: "Dark" },
    ];
    expect(await answer(pickUp(db, gone, o.orderId, { checks }))).toMatchObject(
      { ok: true },
    );
    expect(await answer(revertPickup(db, gone, o.orderId))).toMatchObject({
      ok: true,
    });
    expect(await answer(pickUp(db, gone, o.orderId, { checks }))).toMatchObject(
      { ok: true },
    );
    expect(inspections(o.orderId)).toHaveLength(4);
    await deleteTenant(gone);
    deleted = true;
    expect(inspections(o.orderId)).toEqual([]);
    expect(b.units.flatMap(readings)).toEqual([]);
  });

  it("a vehicle's delete: never handed over, it goes with its readings; with a live record it is refused (23503), as before; with voided records only, it goes and takes them", async () => {
    const remove = (unit: string) =>
      owner().from("units").delete().eq("id", unit).select("id");
    const fresh = await bikes(shop, 10);
    expect((await remove(fresh.units[0]!)).data).toHaveLength(1);
    expect(readings(fresh.units[0]!)).toEqual([]);

    const live = await ready(100);
    await picked(live.orderId, {
      checks: [{ rental_id: live.rental, ...km(110) }],
    });
    // By its booking's key or by its record, whichever Postgres checks first.
    expect((await remove(live.unit)).error?.code).toBe("23503");
    await returned(live.orderId, live.rental, { check_in: km(120) });
    expect((await remove(live.unit)).error?.code).toBe("23503");
    expect(inspections(live.orderId)).toHaveLength(2);

    const undone = await ready(100);
    await picked(undone.orderId, {
      checks: [{ rental_id: undone.rental, ...km(110) }],
    });
    await undo(undone);
    // The wrong one was handed over: another takes the booking.
    const freed = await owner().rpc("assign_order_units", {
      p_tenant_id: shop.id,
      p_order_id: undone.orderId,
      p_rental_id: undone.rental,
      p_unit_ids: [undone.spare],
    });
    expect(freed.data).toMatchObject({ ok: true });
    expect(briefs(undone.orderId)).toEqual([
      "out/pickup, 110 km, typed 110 km, no fuel, -, voided",
    ]);
    const went = await remove(undone.unit);
    expect(went.error).toBeNull();
    expect(went.data).toHaveLength(1);
    expect(inspections(undone.orderId)).toEqual([]);
    expect(readings(undone.unit)).toEqual([]);

    // Cancelled after it began, the booking keeps the time it had: the
    // vehicle is "in use" as before, whatever its records say.
    const cancelled = await ready(100);
    await picked(cancelled.orderId);
    await undo(cancelled);
    expect(
      await answer(cancel(owner(), shop, cancelled.orderId, "shop")),
    ).toMatchObject({ ok: true });
    expect((await remove(cancelled.unit)).error?.code).toBe("23503");
  });

  it("a live record keeps its vehicle by itself: with the booking's block gone, the delete is refused all the same", async () => {
    const o = await ready(100);
    await picked(o.orderId, { checks: [{ rental_id: o.rental, ...km(100) }] });
    expect(
      sql(
        `delete from platform.unit_blocks where reservation_id = '${o.reservationIds[0]}';`,
      ).failed,
    ).toBe("");
    // The code the app offers "retire instead" for.
    expect(tried(`delete from platform.units where id = '${o.unit}'`)).toBe(
      "23503 unit_in_use",
    );
    // Its vehicle still there, the record itself is not deleted by hand.
    expect(
      tried(`delete from platform.inspections where unit_id = '${o.unit}'`),
    ).toBe(refused);
    expect(inspections(o.orderId)).toHaveLength(1);
  });

  it("who reads: owner, manager, staff and mechanic of the shop; not a driver, not another shop, not a customer or a stranger, not a signed-out visitor; nobody writes", async () => {
    const o = await ready(100);
    await picked(o.orderId, { checks: [{ rental_id: o.rental, ...km(100) }] });
    const id = inspections(o.orderId)[0]!.id;
    const seen = async (db: TestUser["db"]) => {
      const { data, error } = await db
        .from("inspections")
        .select("id")
        .eq("id", id);
      return error ? error.code : data.length;
    };
    const got: Record<string, unknown> = {};
    for (const role of [
      "owner",
      "manager",
      "staff",
      "mechanic",
      "driver",
    ] as const) {
      got[role] = await seen(shop.members[role].db);
      got[`other ${role}`] = await seen(miles.members[role].db);
    }
    // Signed in, a member of no shop: a stranger, and any Moto Mangos customer.
    got.customer = await seen(outsider.db);
    got.server = await seen(service);
    expect(got).toEqual({
      owner: 1,
      manager: 1,
      staff: 1,
      mechanic: 1,
      driver: 0,
      "other owner": 0,
      "other manager": 0,
      "other staff": 0,
      "other mechanic": 0,
      "other driver": 0,
      customer: 0,
      server: 1,
    });
    expect(await seen(anonClient())).not.toBe(1);
    expect(typeof (await seen(anonClient()))).toBe("string");
    for (const db of [owner(), service]) {
      const changed = await db
        .from("inspections")
        .update({ fuel_eighths: 1 })
        .eq("id", id)
        .select("id");
      expect(changed.error?.code).toBe("42501");
      const removed = await db
        .from("inspections")
        .delete()
        .eq("id", id)
        .select("id");
      expect(removed.error?.code).toBe("42501");
    }
  });

  it("who records: those who may hand over; a driver and another shop's owner are refused before anything is read", async () => {
    const o = await ready(100);
    const request = { checks: [{ rental_id: o.rental, ...km(100) }] };
    for (const db of [
      shop.members.driver.db,
      miles.members.owner.db,
      outsider.db,
    ])
      expect(await answer(pickUp(db, shop, o.orderId, request))).toEqual({
        ok: false,
        reason: "not_allowed",
      });
    expect(inspections(o.orderId)).toEqual([]);
  });
});

// ============================================================ the reverse mix

/**
 * The staff test site can run a new app on old functions until "push to
 * staging": the new keys are then unknown and every call that sends one is
 * refused, with nothing written. Proven against main's own definitions, the
 * bodies this migration md5-checks before it replaces them. The other way
 * round (this database, an app that sends no new key) is the first describe.
 */
it("the seven functions of this migration are the bodies reviewed (md5): a later migration that re-creates one starts from here", () => {
  expect(
    sqlValue(`
      select string_agg(p.proname || ' ' || md5(p.prosrc), E'\\n' order by p.proname collate "C")
      from pg_proc p
      where (p.pronamespace = 'platform'::regnamespace and p.proname in (
               'pick_up', 'return_rental', 'revert_pickup', 'revert_return'))
         or (p.pronamespace = 'platform_private'::regnamespace and p.proname in (
               'check_request', 'inspections_guard', 'write_checks'));`).split(
      "\n",
    ),
  ).toEqual([
    "check_request fe55aa9d21382b05f0b67085914a19eb",
    "inspections_guard ecdb3bac907dca3abf4e2a2bbef8582e",
    "pick_up 3bbbc598fe7f0a38c28efc1a377835c1",
    "return_rental 9584f291c2dcfa8f752bc7cb565aafac",
    "revert_pickup aad3b3dc9978a83bba22e1fe55a09f11",
    "revert_return 6554b45cfeae589f292e0879b2ff7342",
    "write_checks eb15feb52226fac982b7eb32fd89260c",
  ]);
});

describe("the reverse mix: an app that sends the new keys, on the functions of before", () => {
  const MIGRATIONS = join(__dirname, "../../../../supabase/migrations");
  const MAIN = {
    pick_up: {
      file: "20261201000100_platform_order_status.sql",
      create: "create function platform.pick_up(",
      md5: "95f4e991528d19bdcfbf4bf00d439853",
    },
    return_rental: {
      file: "20261231000300_platform_clock_confirm.sql",
      create: "create or replace function platform.return_rental(",
      md5: "b178a40098d70b24a0789c6c1e9c09e1",
    },
  };
  /** Main's definition under a test-only name, its comments left out (the tests' SQL caller reads them as calls). */
  const mainDefinition = (fn: keyof typeof MAIN) => {
    const m = MAIN[fn];
    const text = readFileSync(join(MIGRATIONS, m.file), "utf8").replace(
      /\r\n/g,
      "\n",
    );
    const start = text.indexOf(m.create);
    const end = text.indexOf("\n$function$;", start) + "\n$function$;".length;
    const statement = text.slice(start, end);
    const body = statement.slice(
      statement.indexOf("as $function$") + "as $function$".length,
      statement.lastIndexOf("$function$"),
    );
    expect(createHash("md5").update(body).digest("hex"), fn).toBe(m.md5);
    return statement
      .replace(/--[^\n]*/g, "")
      .replace(m.create, `create function platform.${fn}_before_checkout(`);
  };

  it("each is invalid_request, nothing written; the function in force is not main's any more", async () => {
    const o = await ready(100);
    const going = await ready(200);
    await picked(going.orderId);
    const cases = [
      {
        fn: "pick_up" as const,
        o,
        args: `'${shop.id}', '${o.orderId}'`,
        request: { checks: [{ rental_id: o.rental, ...km(100) }] },
        signature: "uuid,uuid,jsonb",
      },
      {
        fn: "return_rental" as const,
        o: going,
        args: `'${shop.id}', '${going.orderId}', '${going.rental}'`,
        request: { check_in: km(200) },
        signature: "uuid,uuid,uuid,jsonb",
      },
    ];
    for (const c of cases) {
      const before = everything(shop, c.o.orderId, [c.o.unit]);
      const claims = JSON.stringify({
        sub: shop.members.staff.id,
        role: "authenticated",
      });
      const done = sql(
        [
          "begin;",
          mainDefinition(c.fn),
          `select set_config('request.jwt.claims', '${claims}', true);`,
          `select platform.${c.fn}_before_checkout(${c.args}, $req$${JSON.stringify(c.request)}$req$::jsonb);`,
          "rollback;",
        ].join("\n"),
      );
      expect(done.failed, c.fn).toMatch(/ERROR:\s+invalid_request/);
      expect(everything(shop, c.o.orderId, [c.o.unit]), c.fn).toBe(before);
      expect(
        sqlValue(
          `select md5(prosrc) <> '${MAIN[c.fn].md5}' from pg_proc where oid = 'platform.${c.fn}(${c.signature})'::regprocedure;`,
        ),
        c.fn,
      ).toBe("t");
    }
  });
});
