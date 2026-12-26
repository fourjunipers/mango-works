/**
 * Check-out PR 2: the reads behind the dialogs and the order page's
 * Check-out / Check-in block (lib/handover-checks-data.ts), by role, and the
 * dialogs' requests against the real pick_up() and return_rental().
 *
 *   - Owner, manager, staff and mechanic read the records; a driver and
 *     another shop's owner read none. No answer carries a customer or money.
 *   - A record made without the new keys, a missing one and a voided one all
 *     read as no reading.
 *   - Two rentals on one vehicle: lower_reading without the vehicle, let
 *     through once every entry is confirmed.
 *   - A yes for each of two vehicles goes through to a saved pickup; a
 *     vehicle that is lower only now is asked about, and nothing is written.
 *   - In miles, a number that shows the same as the vehicle's asks nothing.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { checkRequest, withYes, type SentCheck } from "@/lib/handover-checks";
import {
  readHandoverLines,
  readHandoverSetup,
  readRecordSetup,
  readUnitSetup,
} from "@/lib/handover-checks-data";
import { BANGKOK, bikes, briefs, reserved } from "./checkout";
import { createTenant, type Db, deleteTenant, sql, type TestTenant } from "./helpers";
import { keysIn } from "./order-reads";
import { type Answer, answer, order, pickUpEnded } from "./order-status";
import { swapCharge, swapUnit } from "./rental-changes";

const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@mango/db/platform-server", () => ({ createClient: async () => state.client }));

let shop: TestTenant;
let other: TestTenant;

beforeAll(async () => {
  shop = await createTenant("handover-a", BANGKOK);
  other = await createTenant("handover-b", BANGKOK);
}, 120_000);
afterAll(async () => {
  for (const t of [shop, other]) if (t) await deleteTenant(t);
}, 120_000);

const as = (db: Db) => {
  state.client = db;
};
const entry = (rentalId: string, odometer: number, more: Partial<SentCheck> = {}): SentCheck => ({
  rentalId,
  odometer,
  unit: "km",
  fuel: null,
  confirmLower: false,
  reason: null,
  ...more,
});
async function call(fn: string, args: Record<string, unknown>) {
  const { data, error } = await shop.members.owner.db.rpc(fn as never, args as never);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as unknown as Answer;
}
const pick = (orderId: string, checks: SentCheck[] | null) =>
  call("pick_up", {
    p_tenant_id: shop.id,
    p_order_id: orderId,
    p_request: checks ? { checks: checks.map((c) => checkRequest(c, true)) } : null,
  });
const undo = (orderId: string) =>
  call("revert_pickup", { p_tenant_id: shop.id, p_order_id: orderId });

describe("the dialogs' setup", () => {
  it("names each vehicle with a unit, its reading now, and nothing for one with none", async () => {
    const b = await bikes(shop, 12_000, 500);
    const o = await reserved(shop, b.units.map((unit) => ({ product: b.product, unit })));
    as(shop.members.staff.db);
    const setup = await readHandoverSetup(shop.id, "km", o.orderId, "reserved", null);
    expect(setup.unit).toBe("km");
    expect(
      new Map(setup.vehicles.map((v) => [v.unitId, v.currentKm])),
    ).toEqual(new Map([[b.units[0], 12_000], [b.units[1], 500]]));
    const one = await readHandoverSetup(shop.id, "km", o.orderId, "reserved", [o.rentalIds[1]]);
    expect(one.vehicles.map((v) => v.rentalId)).toEqual([o.rentalIds[1]]);
    // Its vehicle taken away: no fields (the database blocks the pickup).
    const gone = sql(
      `delete from platform.unit_blocks where reservation_id = '${o.reservationIds[1]}';`,
    );
    expect(gone.failed).toBeFalsy();
    const left = await readHandoverSetup(shop.id, "km", o.orderId, "reserved", null);
    expect(left.vehicles.map((v) => v.rentalId)).toEqual([o.rentalIds[0]]);
  });

  it("for a return: the check-out record and when the latest live reading was taken", async () => {
    const b = await bikes(shop, 12_000);
    const o = await reserved(shop, [{ product: b.product, unit: b.units[0] }]);
    expect(await pick(o.orderId, [entry(o.rentalIds[0], 12_050, { fuel: 8 })])).toMatchObject({ ok: true });
    as(shop.members.staff.db);
    const [v] = (await readHandoverSetup(shop.id, "km", o.orderId, "out", o.rentalIds)).vehicles;
    expect(v).toMatchObject({ currentKm: 12_050, out: { km: 12_050, typed: 12_050, unit: "km", fuel: 8 } });
    expect(Date.parse(v.lastReadingAt!)).toBe(Date.parse(v.out!.at));
  });
});

describe("the order page's lines", () => {
  it("by role: owner, manager, staff and mechanic read them, a driver and another shop's owner none; no customer and no money", async () => {
    const b = await bikes(shop, 12_000);
    const o = await reserved(shop, [{ product: b.product, unit: b.units[0] }]);
    await pick(o.orderId, [entry(o.rentalIds[0], 12_050, { fuel: 6 })]);
    for (const role of ["owner", "manager", "staff", "mechanic"] as const) {
      as(shop.members[role].db);
      const lines = await readHandoverLines(shop.id, o.orderId, role);
      expect(lines, role).toHaveLength(1);
      expect(lines[0], role).toMatchObject({
        rentalId: o.rentalIds[0],
        returned: false,
        out: { km: 12_050, fuel: 6, reason: null },
        in: null,
      });
      expect([...keysIn(lines)].join(" "), role).not.toMatch(
        /customer|phone|email|amount|total|price|charge|deposit|currency/i,
      );
    }
    // A driver reads the reservation but no record: no line at all, never a
    // "No reading" that is not true.
    as(shop.members.driver.db);
    expect(await readHandoverLines(shop.id, o.orderId, "driver")).toEqual([]);
    as(other.members.owner.db);
    expect(await readHandoverLines(shop.id, o.orderId, "staff")).toEqual([]);
    expect(await readHandoverLines(other.id, o.orderId, "owner")).toEqual([]);
  });

  it("a hand-over with no keys, a missing record and an undone one all read as no reading", async () => {
    const b = await bikes(shop, 12_000);
    const o = await reserved(shop, [{ product: b.product, unit: b.units[0] }]);
    await pick(o.orderId, null);
    as(shop.members.staff.db);
    expect((await readHandoverLines(shop.id, o.orderId, "staff"))[0].out).toMatchObject({ km: null, reason: null });

    // As a rental picked up before the table existed: no row at all.
    sql(`begin; set local session_replication_role = replica;
      delete from platform.inspections where order_id = '${o.orderId}'; commit;`);
    expect((await readHandoverLines(shop.id, o.orderId, "staff"))[0]).toMatchObject({ out: null, returned: false });

    expect(await undo(o.orderId)).toMatchObject({ ok: true });
    expect(await readHandoverLines(shop.id, o.orderId, "staff")).toEqual([]);
    // Picked up again: the new record, never the voided one.
    await pick(o.orderId, [entry(o.rentalIds[0], 12_010)]);
    await undo(o.orderId);
    await pick(o.orderId, [entry(o.rentalIds[0], 12_020)]);
    expect((await readHandoverLines(shop.id, o.orderId, "staff")).map((l) => l.out?.km)).toEqual([12_020]);
  });
});

describe("a return undone", () => {
  it("its check-in is gone from the page, the check-out stays, and the next Return starts from it", async () => {
    const b = await bikes(shop, 12_000);
    const o = await reserved(shop, [{ product: b.product, unit: b.units[0] }]);
    const [rental] = o.rentalIds;
    await pick(o.orderId, [entry(rental, 12_050, { fuel: 8 })]);
    expect(
      await call("return_rental", {
        p_tenant_id: shop.id,
        p_order_id: o.orderId,
        p_rental_id: rental,
        p_request: { check_in: checkRequest(entry(rental, 12_400, { fuel: 6 }), false) },
      }),
    ).toMatchObject({ ok: true });
    as(shop.members.staff.db);
    expect(await readHandoverLines(shop.id, o.orderId, "staff")).toMatchObject([
      { returned: true, out: { km: 12_050 }, in: { km: 12_400, fuel: 6 } },
    ]);
    expect(
      await call("revert_return", {
        p_tenant_id: shop.id,
        p_order_id: o.orderId,
        p_rental_id: rental,
      }),
    ).toMatchObject({ ok: true });
    expect(await readHandoverLines(shop.id, o.orderId, "staff")).toMatchObject([
      { returned: false, out: { km: 12_050, fuel: 8 }, in: null },
    ]);
    const setup = await readHandoverSetup(shop.id, "km", o.orderId, "out", [rental]);
    expect(setup.vehicles[0].out).toMatchObject({ km: 12_050 });
  });
});

describe("after a swap (plan 1.4, 1.6)", () => {
  it("two lines, the first vehicle first, each with its own two sides: the swap's readings, one in and one out", async () => {
    const a = await bikes(shop, 5_000);
    const b = await bikes(shop, 6_000);
    const now = Date.now();
    const to = new Date(now + 47 * 3_600_000);
    const o = await order(
      shop,
      [{ product: a.product, unit: a.units[0], from: new Date(now - 3_600_000), to }],
      { charge: 2_000 },
    );
    const rental = o.rentalIds[0];
    expect(await pick(o.orderId, [entry(rental, 5_000)])).toMatchObject({ ok: true });
    // By the database's clock: after the pickup it has just stamped.
    const at = new Date(sql("select to_json(clock_timestamp()) #>> '{}';").out.trim());
    expect(
      await answer(
        swapUnit(shop.members.owner.db, shop, o.orderId, rental, {
          unit_id: b.units[0],
          was_unit_id: a.units[0],
          at: at.toISOString(),
          charge: swapCharge(b.product, a.product, at, to, 1_000, 1_000),
          check_in: checkRequest(entry(rental, 5_300, { fuel: 5 }), false),
          check_out: checkRequest(entry(rental, 6_010, { fuel: 8 }), false),
        }),
      ),
    ).toMatchObject({ ok: true });
    as(shop.members.staff.db);
    const lines = await readHandoverLines(shop.id, o.orderId, "staff");
    expect(lines).toMatchObject([
      { rentalId: rental, returned: true, out: { km: 5_000 }, in: { km: 5_300, fuel: 5 } },
      { rentalId: rental, returned: false, out: { km: 6_010, fuel: 8 }, in: null },
    ]);
    // Return asks about the vehicle the rental has now, and only that one.
    const setup = await readHandoverSetup(shop.id, "km", o.orderId, "out", [rental]);
    expect(setup.vehicles).toMatchObject([
      { unitId: b.units[0], currentKm: 6_010, out: { km: 6_010, fuel: 8 } },
    ]);
  });
});

describe("Swap's new vehicle and Correct reading (check-out PR 3)", () => {
  it("the vehicle chosen, under the rental's id; another shop's is no vehicle", async () => {
    const b = await bikes(shop, 7_000);
    const rental = "00000000-0000-4000-8000-000000000001";
    as(shop.members.staff.db);
    const setup = await readUnitSetup(shop.id, "km", rental, b.units[0]);
    expect(setup).toMatchObject({
      unit: "km",
      vehicles: [{ rentalId: rental, unitId: b.units[0], currentKm: 7_000, out: null }],
    });
    expect(setup.vehicles[0].name).toBeTruthy();
    expect(setup.vehicles[0].plate).toBeTruthy();
    as(other.members.owner.db);
    for (const tenant of [shop.id, other.id])
      expect((await readUnitSetup(tenant, "km", rental, b.units[0])).vehicles).toEqual([]);
  });

  it("the record's own values fill the fields; corrected, the page has the new record and who did it, and the old one is gone", async () => {
    const b = await bikes(shop, 7_000);
    const o = await reserved(shop, [{ product: b.product, unit: b.units[0] }]);
    const [rental] = o.rentalIds;
    await pick(o.orderId, [entry(rental, 71_000, { fuel: 3 })]);
    as(shop.members.owner.db);
    const [line] = await readHandoverLines(shop.id, o.orderId, "owner");
    expect(line.out).toMatchObject({ corrected: false });
    const id = line.out!.id!;
    expect(await readRecordSetup(shop.id, "km", o.orderId, id)).toMatchObject({
      vehicles: [
        {
          rentalId: rental,
          currentKm: 71_000,
          start: { odometer: "71000", noReading: false, reason: "", fuel: 3 },
        },
      ],
    });
    const correct = (check: SentCheck) =>
      call("correct_check", {
        p_tenant_id: shop.id,
        p_order_id: o.orderId,
        p_inspection_id: id,
        p_request: checkRequest(check, false),
      });
    expect(await correct(entry(rental, 7_100, { fuel: 3 }))).toMatchObject({
      ok: false,
      reason: "lower_reading",
      rental_id: rental,
      current: 71_000,
    });
    expect(await correct(entry(rental, 7_100, { fuel: 3, confirmLower: true }))).toMatchObject({ ok: true });
    const [now] = await readHandoverLines(shop.id, o.orderId, "owner");
    expect(now.out).toMatchObject({ km: 7_100, fuel: 3, corrected: true, at: line.out!.at });
    expect(now.out!.id).not.toBe(id);
    expect((await readRecordSetup(shop.id, "km", o.orderId, id)).vehicles).toEqual([]);
    as(other.members.owner.db);
    expect((await readRecordSetup(shop.id, "km", o.orderId, now.out!.id!)).vehicles).toEqual([]);
  });
});

describe("a yes through to the pickup (withYes())", () => {
  const odometers = (units: string[]) =>
    units.map((u) => Number(sql(`select current_odometer_km from platform.units where id = '${u}';`).out));
  /** As pickUp() sends them. */
  const pickWithYes = (tenant: TestTenant, orderId: string, sent: SentCheck[]) =>
    withYes(sent, sent.map((c) => checkRequest(c, true)!), async (checks) => {
      const { data, error } = await tenant.members.owner.db.rpc("pick_up" as never, {
        p_tenant_id: tenant.id,
        p_order_id: orderId,
        p_request: { checks },
      } as never);
      if (error) throw new Error((error as { message: string }).message);
      return data as unknown as Answer;
    });
  const two = async (tenant: TestTenant, ...km: [number, number]) => {
    const b = await bikes(tenant, ...km);
    const o = await reserved(tenant, b.units.map((unit) => ({ product: b.product, unit })));
    return { ...o, units: b.units };
  };

  it("two yeses, each about its own reading: picked up, both readings recorded", async () => {
    const o = await two(shop, 12_000, 5_000);
    const yes = { confirmLower: true };
    expect(
      await pickWithYes(shop, o.orderId, [
        entry(o.rentalIds[0], 11_900, { ...yes, confirmedKm: 12_000 }),
        entry(o.rentalIds[1], 4_900, { ...yes, confirmedKm: 5_000 }),
      ]),
    ).toMatchObject({ ok: true });
    expect(briefs(o.orderId)).toHaveLength(2);
    expect(odometers(o.units)).toEqual([11_900, 4_900]);
  });

  it("one yes, and the other vehicle is lower only now: asked about that one, nothing written for either", async () => {
    const o = await two(shop, 12_000, 5_000);
    // It showed 4,800 when the dialog was opened.
    expect(
      await pickWithYes(shop, o.orderId, [
        entry(o.rentalIds[0], 11_900, { confirmLower: true, confirmedKm: 12_000 }),
        entry(o.rentalIds[1], 4_900),
      ]),
    ).toMatchObject({ ok: false, reason: "lower_reading", rental_id: o.rentalIds[1], current: 5_000 });
    expect(briefs(o.orderId)).toEqual([]);
    expect(odometers(o.units)).toEqual([12_000, 5_000]);
  });

  it("62.1 mi on a vehicle at 100.0 km, which shows 62.1: picked up and nothing asked; on one that shows 62.2 it asks", async () => {
    expect(sql(`update platform.tenants set distance_unit = 'mi' where id = '${other.id}';`).failed).toBeFalsy();
    const o = await two(other, 100, 100.1);
    const miles = (rentalId: string) => entry(rentalId, 62.1, { unit: "mi" });
    expect(await pickWithYes(other, o.orderId, o.rentalIds.map(miles))).toMatchObject({
      ok: false,
      reason: "lower_reading",
      rental_id: o.rentalIds[1],
      current: 100.1,
    });
    expect(briefs(o.orderId)).toEqual([]);
    expect(
      await pickWithYes(other, o.orderId, [
        miles(o.rentalIds[0]),
        { ...miles(o.rentalIds[1]), odometer: 62.2 },
      ]),
    ).toMatchObject({ ok: true });
    expect(briefs(o.orderId)).toHaveLength(2);
  });
});

describe("two rentals on one vehicle (point 4)", () => {
  it("the second below the first: lower_reading names no vehicle; every entry confirmed goes through", async () => {
    const b = await bikes(shop, 12_000);
    const now = Date.now();
    const HOUR = 3_600_000;
    // One after the other with an hour between, both begun: the same vehicle, handed over together.
    const o = await order(shop, [
      { product: b.product, unit: b.units[0], from: new Date(now - 6 * HOUR), to: new Date(now - 4 * HOUR) },
      { product: b.product, unit: b.units[0], from: new Date(now - 3 * HOUR), to: new Date(now + 24 * HOUR) },
    ]);
    const [low, high] = [...o.rentalIds].sort();
    const readings = [entry(low, 12_300), entry(high, 12_200)];
    // The first one's booked time is over.
    const pickBoth = (checks: SentCheck[]) =>
      answer(
        pickUpEnded(shop.members.owner.db, shop, o.orderId, {
          checks: checks.map((c) => checkRequest(c, true)),
        }),
      );
    const asked = await pickBoth(readings);
    expect(asked).toMatchObject({ ok: false, reason: "lower_reading" });
    expect(asked).not.toHaveProperty("rental_id");
    expect(briefs(o.orderId)).toEqual([]);
    expect(
      await pickBoth(readings.map((r) => ({ ...r, confirmLower: true }))),
    ).toMatchObject({ ok: true });
    expect(briefs(o.orderId)).toHaveLength(2);
  });
});
