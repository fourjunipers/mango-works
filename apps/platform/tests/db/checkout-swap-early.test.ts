/**
 * Check-out PR 3 (migration 20270101002600_platform_checkout_swap_early):
 *
 *  - return_early() takes "check_in", as return_rental() does;
 *  - swap_rental_unit() takes "check_in" (the old vehicle, coming back) and
 *    "check_out" (the new one, going out), either alone;
 *  - correct_check(), "Correct reading": an owner or a manager replaces one
 *    live record; the reading goes through the odometer's one writer, dated
 *    at the hand-over, and the wrong one stays in the log.
 *
 * The keys left out change no answer, no refusal and no audit event; that
 * no figure of money moves, with or without them, is
 * checkout-swap-early-money.test.ts, and the races are
 * checkout-swap-early-races.test.ts.
 *
 * Its own shops and vehicles, on orders that began an hour ago.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { asWritten } from "../as-written";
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
} from "./checkout";
import { basisOf, builtInTasks, ok, saveSchedule, tried, triedAsServer } from "./fleet-care";
import {
  anonClient,
  createTenant,
  createUser,
  type Db,
  deleteTenant,
  deleteUser,
  GATE_TIMEOUTS,
  sql,
  sqlValue,
  type TestTenant,
  type TestUser,
} from "./helpers";
import { serverPays } from "./ledger";
import {
  type Answer,
  answer,
  archiveOrder,
  order,
  pickUp,
  returnRental,
  revertPickup,
  revertReturn,
} from "./order-status";
import {
  charge,
  earlyCharge,
  gear,
  longRental,
  periodOf,
  returnEarly,
  swapCharge,
  swapUnit,
} from "./rental-changes";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

const HOUR = 3_600_000;
const NO_SUCH = "00000000-0000-4000-8000-000000000001";

let shop: TestTenant;
/** Shows miles, in US dollars. */
let miles: TestTenant;
let outsider: TestUser;

const staff = () => shop.members.staff.db;
const manager = () => shop.members.manager.db;
const owner = () => shop.members.owner.db;

const run = (statement: string) => {
  const done = sql(statement);
  if (done.failed) throw new Error(done.failed);
};

beforeAll(async () => {
  shop = await createTenant("checkout-swap", BANGKOK);
  miles = await createTenant("checkout-swap-mi", NEW_YORK);
  run(
    `update platform.tenants set distance_unit = 'mi' where id = '${miles.id}';
     update platform.tenants set staff_can_revert = true where id in ('${shop.id}', '${miles.id}');`,
  );
  outsider = await createUser("checkout-swap-outsider");
}, 180_000);

afterAll(async () => {
  await deleteTenant(shop);
  await deleteTenant(miles);
  await deleteUser(outsider);
}, 180_000);

// ------------------------------------------------------------------ set-up

type Scene = {
  tenant: TestTenant;
  orderId: string;
  rental: string;
  /** The vehicle that is out, and its product. */
  a: string;
  productA: string;
  /** The one to swap to. */
  b: string;
  productB: string;
  units: string[];
  to: Date;
};

/** A vehicle out since a moment ago (12,000 km), and another free (8,000 km). */
async function out(
  opts: {
    tenant?: TestTenant;
    kmA?: number;
    kmB?: number;
    check?: Record<string, unknown>;
  } = {},
): Promise<Scene> {
  const tenant = opts.tenant ?? shop;
  const a = await bikes(tenant, opts.kmA ?? 12_000);
  const b = await bikes(tenant, opts.kmB ?? 8_000);
  const now = Date.now();
  const to = new Date(now + 47 * HOUR);
  const o = await order(
    tenant,
    [{ product: a.product, unit: a.units[0], from: new Date(now - HOUR), to }],
    { charge: 2_000 },
  );
  const rental = o.rentalIds[0]!;
  const picked = await answer(
    pickUp(
      tenant.members.staff.db,
      tenant,
      o.orderId,
      opts.check ? { checks: [{ rental_id: rental, ...opts.check }] } : null,
    ),
  );
  expect(picked, JSON.stringify(picked)).toMatchObject({ ok: true });
  return {
    tenant,
    orderId: o.orderId,
    rental,
    a: a.units[0]!,
    productA: a.product,
    b: b.units[0]!,
    productB: b.product,
    units: [a.units[0]!, b.units[0]!],
    to,
  };
}

/** By the database's clock: after the pickup it has just stamped. */
const rightNow = () => new Date(moment("0 seconds"));

const swapRequest = (s: Scene, more: Record<string, unknown> = {}, at = rightNow()) => ({
  unit_id: s.b,
  was_unit_id: s.a,
  at: at.toISOString(),
  charge: swapCharge(s.productB, s.productA, at, s.to, 1_000, 1_000),
  ...more,
});
const swap = (s: Scene, more: Record<string, unknown> = {}, client?: Db, at?: Date) =>
  swapUnit(client ?? s.tenant.members.staff.db, s.tenant, s.orderId, s.rental, swapRequest(s, more, at));

const earlyRequest = (s: Scene, more: Record<string, unknown> = {}, at = rightNow()) => ({
  returned_at: at.toISOString(),
  charge: earlyCharge(s.productA, at, s.to, 500),
  ...more,
});
const early = (s: Scene, more: Record<string, unknown> = {}, client?: Db, at?: Date) =>
  returnEarly(client ?? s.tenant.members.staff.db, s.tenant, s.orderId, s.rental, earlyRequest(s, more, at));

const correct = async (
  s: { tenant: TestTenant; orderId: string },
  inspectionId: string | null,
  request: unknown,
  client?: Db,
) => {
  const { data, error } = await (client ?? s.tenant.members.manager.db).rpc(
    "correct_check" as never,
    {
      p_tenant_id: s.tenant.id,
      p_order_id: s.orderId,
      p_inspection_id: inspectionId,
      p_request: request,
    } as never,
  );
  return { data: data as Answer | null, error };
};

const went = async (called: Parameters<typeof answer>[0]) => {
  const done = await answer(called);
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
  return done;
};

/** Refused with exactly this, and nothing written. */
async function refused(
  s: Scene,
  called: () => Parameters<typeof answer>[0],
  expected: Record<string, unknown>,
) {
  const before = everything(s.tenant, s.orderId, s.units);
  expect(await answer(called())).toEqual({ ok: false, ...expected });
  expect(everything(s.tenant, s.orderId, s.units)).toBe(before);
}

const live = (orderId: string) =>
  inspections(orderId).filter((i) => i.voided_at === null);

// ================================================================ return early

describe("return_early() with check_in", () => {
  it("the reading and the fuel: a record via return_early, naming its reading, dated at the return; the answer has the keys it had", async () => {
    const s = await out({ check: km(12_000, { fuel: 8 }) });
    const at = rightNow();
    const done = await went(early(s, { check_in: km(12_240, { fuel: 6 }) }, undefined, at));
    expect(briefs(s.orderId)).toEqual([
      "out/pickup, 12000 km, typed 12000 km, 8/8, -, live",
      "in/return_early, 12240 km, typed 12240 km, 6/8, -, live",
    ]);
    expect(log(s.a)).toEqual(["12000 first", "12000 check_out", "12240 check_in"]);
    const record = inspections(s.orderId)[1]!;
    const reading = readings(s.a)[2]!;
    expect(record).toMatchObject({
      unit_id: s.a,
      rental_id: s.rental,
      reading_id: reading.id,
      recorded_by: shop.members.staff.id,
    });
    expect(reading.rental_id).toBe(s.rental);
    expect(Date.parse(record.at)).toBe(at.getTime());
    expect(Date.parse(reading.at)).toBe(at.getTime());
    expect(odometer(s.a)).toBe(12_240);
    expect(audited(s.orderId, "return_early").checks).toEqual([
      {
        inspection_id: record.id,
        rental_id: s.rental,
        unit_id: s.a,
        odometer_km: 12_240,
        odometer_typed: 12_240,
        odometer_unit: "km",
        fuel: 6,
        no_reading_reason: null,
        reading_id: reading.id,
      },
    ]);
    const plain = await out();
    const without = await went(early(plain));
    expect(Object.keys(done).sort()).toEqual(Object.keys(without).sort());
    // Left out: a record with no reading and no reason, and no word of it in
    // the audit event.
    expect(briefs(plain.orderId)[1]).toBe("in/return_early, no reading, -, no fuel, -, live");
    expect(audited(plain.orderId, "return_early")).not.toHaveProperty("checks");
    expect(log(plain.a)).toEqual(["12000 first"]);
  });

  it("no reading, with its reason and the fuel: the vehicle and its log as they were", async () => {
    const s = await out();
    await went(early(s, { check_in: { no_reading_reason: "  Dead display ", fuel: 3 } }));
    expect(briefs(s.orderId)[1]).toBe("in/return_early, no reading, -, 3/8, Dead display, live");
    expect(log(s.a)).toEqual(["12000 first"]);
  });

  it("a lower reading is asked about with nothing written; confirmed, it corrects the log; the same value is not lower", async () => {
    const s = await out();
    await refused(s, () => early(s, { check_in: km(11_999.9) }), {
      reason: "lower_reading",
      rental_id: s.rental,
      unit_id: s.a,
      current: 12_000,
    });
    await went(early(s, { check_in: km(11_999.9, { confirm_lower: true }) }));
    expect(log(s.a)).toEqual(["12000 first superseded", "11999.9 check_in corrects"]);
    const same = await out();
    await went(early(same, { check_in: km(12_000) }));
  });

  it("dated before a later reading: not asked, logged only", async () => {
    const s = await out();
    const at = rightNow();
    mechanicReads(shop, s.a, 12_400, moment("0 seconds"));
    await went(early(s, { check_in: km(12_350) }, undefined, at));
    expect(odometer(s.a)).toBe(12_400);
    expect(log(s.a)).toEqual(["12000 first", "12400 manual", "12350 check_in"]);
  });

  it("the function's own refusals come first: in_the_future, before_pickup, not_out; then the distance unit: try_again, before the lower question", async () => {
    const s = await out();
    const low = { check_in: km(1) };
    await refused(s, () => early(s, low, undefined, new Date(Date.now() + 60_000)), {
      reason: "in_the_future",
    });
    await refused(s, () => early(s, low, undefined, new Date(Date.now() - 2 * HOUR)), {
      reason: "before_pickup",
    });
    await refused(s, () => early(s, { check_in: mi(1, 1.6) }), { reason: "try_again" });
    await went(early(s));
    expect(await answer(early(s, low))).toEqual({ ok: false, reason: "not_out" });
  });

  it("an extra returned early by itself is not a vehicle: check_mismatch; without the key it comes back as before, with no record", async () => {
    const helmet = await gear(shop);
    const b = await bikes(shop, 500);
    const now = Date.now();
    const to = new Date(now + 47 * HOUR);
    const o = await order(
      shop,
      [
        { product: b.product, unit: b.units[0], from: new Date(now - HOUR), to },
        { product: helmet, parent: 0, type: "gear", from: new Date(now - HOUR), to } as never,
      ],
      { charge: 2_000 },
    );
    await went(pickUp(staff(), shop, o.orderId));
    const hat = o.rentalIds[1]!;
    const request = (more = {}) => {
      const at = rightNow();
      return { returned_at: at.toISOString(), charge: earlyCharge(helmet, at, to, 0), ...more };
    };
    const before = everything(shop, o.orderId, b.units);
    expect(await answer(returnEarly(staff(), shop, o.orderId, hat, request({ check_in: km(500) })))).toEqual({
      ok: false,
      reason: "check_mismatch",
    });
    expect(everything(shop, o.orderId, b.units)).toBe(before);
    await went(returnEarly(staff(), shop, o.orderId, hat, request()));
    expect(briefs(o.orderId)).toEqual(["out/pickup, no reading, -, no fuel, -, live"]);
  });

  it("its undo: Undo return voids the check-in alone, the odometer stays; returned again, a second record; Undo pickup voids the check-out", async () => {
    const s = await out({ check: km(12_000) });
    await went(early(s, { check_in: km(12_100) }));
    await went(revertReturn(owner(), shop, s.orderId, s.rental));
    expect(briefs(s.orderId).map((b) => b.split(", ").pop())).toEqual(["live", "voided"]);
    expect(odometer(s.a)).toBe(12_100);
    await went(early(s, { check_in: km(12_150) }));
    expect(briefs(s.orderId)).toEqual([
      "out/pickup, 12000 km, typed 12000 km, no fuel, -, live",
      "in/return_early, 12100 km, typed 12100 km, no fuel, -, voided",
      "in/return_early, 12150 km, typed 12150 km, no fuel, -, live",
    ]);
    await went(revertReturn(owner(), shop, s.orderId, s.rental));
    await went(revertPickup(owner(), shop, s.orderId));
    expect(live(s.orderId)).toEqual([]);
  });
});

// ======================================================================== swap

describe("swap_rental_unit() with check_in and check_out", () => {
  it("both: the old vehicle's record in, the new one's out, each with its own reading, at the swap's time; the answer has the keys it had", async () => {
    const s = await out({ check: km(12_000, { fuel: 8 }) });
    const at = rightNow();
    const done = await went(
      swap(s, { check_in: km(12_300, { fuel: 2 }), check_out: km(8_005, { fuel: 7 }) }, undefined, at),
    );
    expect(briefs(s.orderId)).toEqual([
      "out/pickup, 12000 km, typed 12000 km, 8/8, -, live",
      "in/swap, 12300 km, typed 12300 km, 2/8, -, live",
      "out/swap, 8005 km, typed 8005 km, 7/8, -, live",
    ]);
    expect(log(s.a)).toEqual(["12000 first", "12000 check_out", "12300 check_in"]);
    expect(log(s.b)).toEqual(["8000 first", "8005 check_out"]);
    const [picked, back, going] = inspections(s.orderId);
    expect([picked!.unit_id, back!.unit_id, going!.unit_id]).toEqual([s.a, s.a, s.b]);
    expect(back!.reservation_id).toBe(picked!.reservation_id);
    expect(going!.reservation_id).toBe(done.reservation_id);
    expect(back!.reading_id).toBe(readings(s.a)[2]!.id);
    expect(going!.reading_id).toBe(readings(s.b)[1]!.id);
    for (const i of [back!, going!]) {
      expect(i.rental_id).toBe(s.rental);
      expect(Date.parse(i.at)).toBe(at.getTime());
      expect(i.recorded_by).toBe(shop.members.staff.id);
    }
    const event = audited(s.orderId, "swap") as Record<string, Record<string, unknown>[]>;
    expect(event.check_in).toHaveLength(1);
    expect(event.check_in![0]).toMatchObject({ inspection_id: back!.id, unit_id: s.a, odometer_km: 12_300 });
    expect(event.check_out).toHaveLength(1);
    expect(event.check_out![0]).toMatchObject({ inspection_id: going!.id, unit_id: s.b, odometer_km: 8_005 });

    const plain = await out();
    const without = await went(swap(plain));
    expect(Object.keys(done).sort()).toEqual(Object.keys(without).sort());
    expect(briefs(plain.orderId).slice(1)).toEqual([
      "in/swap, no reading, -, no fuel, -, live",
      "out/swap, no reading, -, no fuel, -, live",
    ]);
    const quiet = audited(plain.orderId, "swap");
    expect(quiet).not.toHaveProperty("check_in");
    expect(quiet).not.toHaveProperty("check_out");
    expect([log(plain.a), log(plain.b)]).toEqual([["12000 first"], ["8000 first"]]);
  });

  it("either alone: the other vehicle gets a record with no reading, and the audit event names only the one sent", async () => {
    const one = await out();
    await went(swap(one, { check_in: km(12_010) }));
    expect(briefs(one.orderId).slice(1)).toEqual([
      "in/swap, 12010 km, typed 12010 km, no fuel, -, live",
      "out/swap, no reading, -, no fuel, -, live",
    ]);
    expect(audited(one.orderId, "swap")).toHaveProperty("check_in");
    expect(audited(one.orderId, "swap")).not.toHaveProperty("check_out");
    const two = await out();
    await went(swap(two, { check_out: { no_reading_reason: "Dead display", fuel: 0 } }));
    expect(briefs(two.orderId).slice(1)).toEqual([
      "in/swap, no reading, -, no fuel, -, live",
      "out/swap, no reading, -, 0/8, Dead display, live",
    ]);
    expect(audited(two.orderId, "swap")).not.toHaveProperty("check_in");
    expect(audited(two.orderId, "swap")).toHaveProperty("check_out");
  });

  it("a lower reading says which of the two, the old vehicle's first; one confirmed does not confirm the other", async () => {
    const s = await out();
    const low = { check_in: km(11_000), check_out: km(7_000) };
    const asksIn = {
      reason: "lower_reading",
      check: "check_in",
      rental_id: s.rental,
      unit_id: s.a,
      current: 12_000,
    };
    const asksOut = { ...asksIn, check: "check_out", unit_id: s.b, current: 8_000 };
    await refused(s, () => swap(s, low), asksIn);
    await refused(s, () => swap(s, { ...low, check_out: km(7_000, { confirm_lower: true }) }), asksIn);
    await refused(s, () => swap(s, { ...low, check_in: km(11_000, { confirm_lower: true }) }), asksOut);
    await refused(s, () => swap(s, { check_out: km(7_999.9) }), asksOut);
    await went(
      swap(s, {
        check_in: km(11_000, { confirm_lower: true }),
        check_out: km(7_000, { confirm_lower: true }),
      }),
    );
    expect(log(s.a)).toEqual(["12000 first superseded", "11000 check_in corrects"]);
    expect(log(s.b)).toEqual(["8000 first superseded", "7000 check_out corrects"]);
  });

  it("the swap's own refusals come first: unit_taken, unit_not_active, same_unit, in_the_future, before_pickup; then the distance unit of either: try_again", async () => {
    const s = await out();
    const low = { check_in: km(1), check_out: km(1) };
    await refused(s, () => swap(s, low, undefined, new Date(Date.now() + 60_000)), {
      reason: "in_the_future",
    });
    await refused(s, () => swap(s, low, undefined, new Date(Date.now() - 2 * HOUR)), {
      reason: "before_pickup",
    });
    await refused(s, () => swap(s, { ...low, unit_id: s.a }), { reason: "same_unit" });
    await refused(s, () => swap(s, { check_in: mi(1, 1.6) }), { reason: "try_again" });
    await refused(s, () => swap(s, { check_out: mi(1, 1.6) }), { reason: "try_again" });
    run(`update platform.units set status = 'maintenance' where id = '${s.b}';`);
    await refused(s, () => swap(s, low), { reason: "unit_not_active" });
    run(`update platform.units set status = 'active' where id = '${s.b}';`);
    await order(shop, [
      { product: s.productB, unit: s.b, from: new Date(Date.now() + HOUR), to: s.to },
    ]);
    await refused(s, () => swap(s, low), { reason: "unit_taken" });
  });

  it("the old vehicle goes into repair with its reading: its status and its odometer both land", async () => {
    const s = await out();
    await went(swap(s, { repair: true, check_in: km(12_050), check_out: km(8_000) }));
    expect(
      sqlValue(`select status || ' ' || current_odometer_km from platform.units where id = '${s.a}';`),
    ).toBe("maintenance 12050.0");
    expect(briefs(s.orderId).slice(1)).toEqual([
      "in/swap, 12050 km, typed 12050 km, no fuel, -, live",
      "out/swap, 8000 km, typed 8000 km, no fuel, -, live",
    ]);
  });

  it("dated before a later reading of the new vehicle: not asked, logged only", async () => {
    const s = await out();
    const at = rightNow();
    mechanicReads(shop, s.b, 8_400, moment("0 seconds"));
    await went(swap(s, { check_out: km(8_100) }, undefined, at));
    expect(odometer(s.b)).toBe(8_400);
    expect(log(s.b)).toEqual(["8000 first", "8400 manual", "8100 check_out"]);
  });

  it("miles: each value typed is kept beside its km", async () => {
    const s = await out({ tenant: miles, kmA: 16_000, kmB: 100 });
    await went(swap(s, { check_in: mi(10_000, 16_093.4), check_out: mi(100, 160.9) }));
    expect(briefs(s.orderId).slice(1)).toEqual([
      "in/swap, 16093.4 km, typed 10000 mi, no fuel, -, live",
      "out/swap, 160.9 km, typed 100 mi, no fuel, -, live",
    ]);
    const e = await out({ tenant: miles, kmA: 16_000 });
    await went(early(e, { check_in: mi(10_000, 16_093.4) }));
    expect(briefs(e.orderId)[1]).toBe("in/return_early, 16093.4 km, typed 10000 mi, no fuel, -, live");
  });

  it("the undos after it: Undo return voids the new vehicle's check-in, Undo pickup its check-out from the swap; the old vehicle's two records stay", async () => {
    const s = await out({ check: km(12_000) });
    await went(swap(s, { check_in: km(12_300), check_out: km(8_005) }));
    await went(returnRental(staff(), shop, s.orderId, s.rental, { check_in: km(8_100) }));
    const state = () =>
      inspections(s.orderId).map(
        (i) => `${i.unit_id === s.a ? "A" : "B"} ${i.kind} ${i.voided_at ? "voided" : "live"}`,
      );
    expect(state()).toEqual(["A out live", "A in live", "B out live", "B in live"]);
    await went(revertReturn(owner(), shop, s.orderId, s.rental));
    expect(state()).toEqual(["A out live", "A in live", "B out live", "B in voided"]);
    await went(revertPickup(owner(), shop, s.orderId));
    expect(state()).toEqual(["A out live", "A in live", "B out voided", "B in voided"]);
    expect([odometer(s.a), odometer(s.b)]).toEqual([12_300, 8_100]);
  });

  it("swapped and then returned early: the new vehicle's own check-in", async () => {
    const s = await out();
    await went(swap(s, { check_in: km(12_300), check_out: km(8_005) }));
    const at = rightNow();
    await went(
      returnEarly(staff(), shop, s.orderId, s.rental, {
        returned_at: at.toISOString(),
        charge: earlyCharge(s.productB, at, s.to, 100),
        check_in: km(8_050),
      }),
    );
    expect(log(s.b)).toEqual(["8000 first", "8005 check_out", "8050 check_in"]);
    expect(odometer(s.a)).toBe(12_300);
    expect(inspections(s.orderId)[3]).toMatchObject({ unit_id: s.b, kind: "in", via: "return_early" });
  });
});

// ============================================== refused after the records are written

// An early return's and a swap's own late refusal, the order's rules changed
// while the call waits, are in checkout-swap-early-races.test.ts.
describe("a refusal raised after the records are written undoes them: no record, no log row, the odometer as before", () => {
  const nothing = (s: Pick<Scene, "a" | "b" | "orderId">) => {
    expect(briefs(s.orderId)).toEqual(["out/pickup, no reading, -, no fuel, -, live"]);
    expect([log(s.a), log(s.b)]).toEqual([["12000 first"], ["8000 first"]]);
    expect([odometer(s.a), odometer(s.b)]).toEqual([12_000, 8_000]);
  };

  it("swap_rental_unit(): charges_changed, its last check, with both readings (later months billed on top of the old ones)", async () => {
    const [a, b] = [await bikes(shop, 12_000), await bikes(shop, 8_000)];
    const start = Date.now() - 10 * 24 * HOUR;
    const bounds = [0, 1, 2, 3].map((i) => new Date(start + i * 30 * 24 * HOUR));
    const r = await longRental(shop, a.product, a.units[0]!, bounds, [3_000, 3_000, 3_000]);
    await serverPays(shop, r.orderId, 9_000);
    const s = { tenant: shop, orderId: r.orderId, a: a.units[0]!, b: b.units[0]!, units: [a.units[0]!, b.units[0]!] } as Scene;
    const at = rightNow();
    const more = (i: 1 | 2) =>
      charge("difference", [periodOf(0, b.product, bounds[i]!, bounds[i + 1]!, 3_000)]);
    await refused(
      s,
      () =>
        swapUnit(staff(), shop, r.orderId, r.rentalId, {
          unit_id: s.b,
          was_unit_id: s.a,
          at: at.toISOString(),
          charge: swapCharge(b.product, a.product, at, bounds[1]!, 4_000, 2_000),
          replace: [1, 2].map((i) => ({ charge_id: r.chargeIds[i], allocated: 3_000 })),
          charges: [more(1), more(2)],
          check_in: km(12_300),
          check_out: km(8_100),
        }),
      { reason: "charges_changed" },
    );
    nothing(s);
  });
});

// ============================================================= correct reading

describe("correct_check(): Correct reading", () => {
  /** Out with 21,000 km typed for 12,000. */
  const mistyped = async (kmA = 12_000) => {
    const s = await out({ kmA, check: km(21_000, { fuel: 8 }) });
    return { ...s, wrong: inspections(s.orderId)[0]! };
  };

  it("a reading typed too high: asked (it is lower than the vehicle's), then the old record is voided and a new one names it, at the same time; both readings are in the log", async () => {
    const s = await mistyped();
    const right = km(12_010, { fuel: 8 });
    await refused(s, () => correct(s, s.wrong.id, right), {
      reason: "lower_reading",
      rental_id: s.rental,
      unit_id: s.a,
      current: 21_000,
    });
    const charges = () =>
      sqlValue(`
        select md5(string_agg(x::text, '|' order by x.id)) from platform.order_charges x where order_id = '${s.orderId}';
        select md5(string_agg(x::text, '|' order by x.id)) from platform.order_lines x where order_id = '${s.orderId}';
        select md5(string_agg(x::text, '|' order by x.id)) from platform.rentals x where order_id = '${s.orderId}';
        select md5(string_agg(x::text, '|' order by x.id)) from platform.reservations x where booking_id = '${s.orderId}';`);
    const money = charges();
    const done = await went(correct(s, s.wrong.id, { ...right, confirm_lower: true }));
    const [was, now] = inspections(s.orderId);
    expect(done).toEqual({
      ok: true,
      order_id: s.orderId,
      inspection_id: now!.id,
      corrects_id: s.wrong.id,
    });
    expect(briefs(s.orderId)).toEqual([
      "out/pickup, 21000 km, typed 21000 km, 8/8, -, voided",
      "out/correction, 12010 km, typed 12010 km, 8/8, -, live",
    ]);
    expect(was!.voided_by).toBe(shop.members.manager.id);
    expect(now).toMatchObject({
      corrects_id: s.wrong.id,
      at: s.wrong.at,
      rental_id: s.rental,
      reservation_id: s.wrong.reservation_id,
      unit_id: s.a,
      recorded_by: shop.members.manager.id,
    });
    expect(log(s.a)).toEqual([
      "12000 first",
      "21000 check_out superseded",
      "12010 check_out corrects",
    ]);
    const reading = readings(s.a)[2]!;
    expect(reading).toMatchObject({ id: now!.reading_id, at: s.wrong.at, rental_id: s.rental });
    expect(odometer(s.a)).toBe(12_010);
    expect(odometerAudit(s.a)).toEqual([
      `12000>21000 by ${shop.members.staff.id}`,
      `21000>12010 by ${shop.members.manager.id}`,
    ]);
    // Nothing of the order's money or stock.
    expect(charges()).toBe(money);
    const event = JSON.parse(
      sqlValue(
        `select json_build_object('before', before, 'after', after, 'actor', actor) from platform.audit_events where entity_id = '${s.orderId}' and action = 'correct_check';`,
      ),
    ) as Record<string, unknown>;
    expect(event).toEqual({
      actor: shop.members.manager.id,
      before: {
        inspection_id: s.wrong.id,
        odometer_km: 21_000,
        odometer_typed: 21_000,
        odometer_unit: "km",
        fuel: 8,
        no_reading_reason: null,
        reading_id: s.wrong.reading_id,
      },
      after: {
        inspection_id: now!.id,
        rental_id: s.rental,
        unit_id: s.a,
        kind: "out",
        odometer_km: 12_010,
        odometer_typed: 12_010,
        odometer_unit: "km",
        fuel: 8,
        no_reading_reason: null,
        reading_id: now!.reading_id,
      },
    });
  });

  it("only the fuel is corrected: the record's row of the log is kept and no other is written, though a later reading is higher", async () => {
    const s = await out({ check: km(12_000, { fuel: 8 }) });
    await went(returnRental(staff(), shop, s.orderId, s.rental, { check_in: km(12_200) }));
    const first = inspections(s.orderId)[0]!;
    const before = log(s.a);
    await went(correct(s, first.id, km(12_000, { fuel: 5 })));
    const now = inspections(s.orderId)[2]!;
    expect(briefs(s.orderId)[2]).toBe("out/correction, 12000 km, typed 12000 km, 5/8, -, live");
    expect(now.reading_id).toBe(first.reading_id);
    expect(log(s.a)).toEqual(before);
  });

  it("a returned rental's check-out: dated before the check-in, so not asked and only logged; its check-in then moves the vehicle", async () => {
    const s = await out({ check: km(12_000) });
    await went(returnRental(staff(), shop, s.orderId, s.rental, { check_in: km(12_200) }));
    const [first, second] = inspections(s.orderId);
    await went(correct(s, first!.id, km(11_500)));
    expect(odometer(s.a)).toBe(12_200);
    expect(log(s.a).at(-1)).toBe("11500 check_out");
    await went(correct(s, second!.id, km(12_250)));
    expect(odometer(s.a)).toBe(12_250);
    expect(log(s.a).at(-1)).toBe("12250 check_in");
    expect(live(s.orderId).map((i) => `${i.kind}/${i.via} ${i.odometer_km}`)).toEqual([
      "out/correction 11500",
      "in/correction 12250",
    ]);
  });

  it("a record without a reading gets one, and one with a reading becomes 'No reading' with its reason: the log keeps what it has", async () => {
    const s = await out();
    const bare = inspections(s.orderId)[0]!;
    const { data } = await correct(s, bare.id, km(12_020));
    expect(data).toMatchObject({ ok: true });
    expect(log(s.a)).toEqual(["12000 first", "12020 check_out"]);
    await went(correct(s, data!.inspection_id as string, { no_reading_reason: "Wrong bike read" }));
    expect(briefs(s.orderId)).toEqual([
      "out/pickup, no reading, -, no fuel, -, voided",
      "out/correction, 12020 km, typed 12020 km, no fuel, -, voided",
      "out/correction, no reading, -, no fuel, Wrong bike read, live",
    ]);
    expect(log(s.a)).toEqual(["12000 first", "12020 check_out"]);
    expect(odometer(s.a)).toBe(12_020);
  });

  it("130,500 typed for 13,050, then 'No reading': the odometer and service_basis() stay as they are; the right reading puts both right", async () => {
    const s = await out({ kmA: 13_000, check: km(130_500) });
    const { oil } = await builtInTasks(shop);
    await ok(
      saveSchedule(owner(), shop.id, {
        unit_id: s.a,
        tasks: [{ task_id: oil, enabled: true, every_km: 3_000, every_days: 90 }],
      }),
    );
    const due = async () => (await basisOf(owner(), shop.id, [s.a])).units;
    const before = await due();
    expect(before).toHaveLength(1);
    expect(JSON.stringify(before)).toMatch(asWritten("130500"));
    const wrong = inspections(s.orderId)[0]!;
    const { data } = await correct(s, wrong.id, { no_reading_reason: "Typed wrong" });
    expect(data).toMatchObject({ ok: true });
    expect(briefs(s.orderId).at(-1)).toBe("out/correction, no reading, -, no fuel, Typed wrong, live");
    expect(odometer(s.a)).toBe(130_500);
    expect(log(s.a)).toEqual(["13000 first", "130500 check_out"]);
    expect(await due()).toEqual(before);

    await went(correct(s, data!.inspection_id as string, km(13_050, { confirm_lower: true })));
    expect(odometer(s.a)).toBe(13_050);
    expect(JSON.stringify(await due())).not.toMatch(asWritten("130500"));
  });

  it("after a swap: the old vehicle's and the new one's records, each on its own vehicle", async () => {
    const s = await out();
    await went(swap(s, { check_in: km(12_300), check_out: km(8_005) }));
    const [, back, going] = inspections(s.orderId);
    await went(correct(s, back!.id, km(12_310)));
    await went(correct(s, going!.id, km(8_015)));
    expect([odometer(s.a), odometer(s.b)]).toEqual([12_310, 8_015]);
    expect(live(s.orderId).slice(1).map((i) => [i.unit_id, i.kind, i.odometer_km])).toEqual([
      [s.a, "in", 12_310],
      [s.b, "out", 8_015],
    ]);
  });

  it("check_voided: a record undone, or corrected already; the correction itself can be corrected, and Undo pickup voids it", async () => {
    const s = await mistyped();
    await went(correct(s, s.wrong.id, km(12_010, { confirm_lower: true })));
    await refused(s, () => correct(s, s.wrong.id, km(12_020)), { reason: "check_voided" });
    const second = inspections(s.orderId)[1]!;
    await went(correct(s, second.id, km(12_020)));
    await went(revertPickup(owner(), shop, s.orderId));
    expect(live(s.orderId)).toEqual([]);
    const third = inspections(s.orderId)[2]!;
    await refused(s, () => correct(s, third.id, km(12_030)), { reason: "check_voided" });
  });

  it("not_found: no such record, another order's, an order of another shop; not_booked: an archived order", async () => {
    const s = await out();
    const other = await out();
    const theirs = inspections(other.orderId)[0]!;
    await refused(s, () => correct(s, NO_SUCH, km(12_000)), { reason: "not_found" });
    await refused(s, () => correct(s, theirs.id, km(12_000)), { reason: "not_found" });
    await refused(s, () => correct({ ...s, orderId: NO_SUCH }, theirs.id, km(12_000)), {
      reason: "not_found",
    });
    const abroad = await out({ tenant: miles });
    const foreign = inspections(abroad.orderId)[0]!;
    expect(
      await answer(correct({ tenant: shop, orderId: abroad.orderId }, foreign.id, km(12_000))),
    ).toEqual({ ok: false, reason: "not_found" });

    await went(returnRental(staff(), shop, s.orderId, s.rental));
    run(
      `update platform.order_charges set status = 'void' where order_id = '${s.orderId}';`,
    );
    await went(archiveOrder(owner(), shop, s.orderId) as never);
    const mine = inspections(s.orderId)[0]!;
    await refused(s, () => correct(s, mine.id, km(12_000)), { reason: "not_booked" });
  });

  it("the shop's distance unit changed under an open page: try_again; the record's own values are not asked for again", async () => {
    const s = await out({ tenant: miles, kmA: 16_000, check: mi(10_000, 16_093.4) });
    const mine = inspections(s.orderId)[0]!;
    await refused(s, () => correct(s, mine.id, km(16_100)), { reason: "try_again" });
    run(`update platform.tenants set distance_unit = 'km' where id = '${miles.id}';`);
    try {
      await went(correct(s, mine.id, mi(10_000, 16_093.4, { fuel: 4 })));
    } finally {
      run(`update platform.tenants set distance_unit = 'mi' where id = '${miles.id}';`);
    }
    expect(live(s.orderId)[0]).toMatchObject({ odometer_unit: "mi", fuel_eighths: 4 });
  });
});

// ================================================================ wrong shapes

describe("a wrong shape is raised (22023) with nothing written", () => {
  const shapes: [string, unknown][] = [
    ["null", null],
    ["a list", [km(12_000)]],
    ["a text", "12000"],
    ["empty", {}],
    ["fuel alone", { fuel: 4 }],
    ["a reading and a reason", km(12_000, { no_reading_reason: "x" })],
    ["no typed value", { odometer_km: 12_000, odometer_unit: "km" }],
    ["an unknown unit", { odometer_km: 1, odometer_typed: 1, odometer_unit: "nm" }],
    ["a text for a number", { ...km(1), odometer_km: "12000" }],
    ["below zero", km(-1)],
    ["two decimals", km(12_000.25)],
    ["fuel 9", km(12_000, { fuel: 9 })],
    ["a blank reason", { no_reading_reason: "  " }],
    ["an unknown key", km(12_000, { fule: 3 })],
    ["a rental named", km(12_000, { rental_id: NO_SUCH })],
  ];

  it("return_early()'s check_in, swap_rental_unit()'s check_in and check_out, correct_check()'s request", async () => {
    const s = await out();
    const mine = inspections(s.orderId)[0]!;
    const before = everything(shop, s.orderId, s.units);
    for (const [what, shape] of shapes)
      for (const [where, called] of [
        ["early", () => early(s, { check_in: shape })],
        ["swap in", () => swap(s, { check_in: shape })],
        ["swap out", () => swap(s, { check_out: shape })],
        ["swap out, a good in", () => swap(s, { check_in: km(12_000), check_out: shape })],
        ["correct", () => correct(s, mine.id, shape)],
      ] as const) {
        const { data, error } = await called();
        expect(data, `${where}: ${what}`).toBeNull();
        expect(error, `${where}: ${what}`).toMatchObject({
          code: "22023",
          message: "invalid_request",
        });
      }
    // The other function's words for it.
    for (const called of [
      () => early(s, { check_out: km(1) }),
      () => early(s, { checks: [km(1)] }),
      () => swap(s, { checks: [km(1)] }),
      () => correct(s, null, km(12_000)),
    ])
      expect((await called()).error).toMatchObject({ code: "22023", message: "invalid_request" });
    expect(everything(shop, s.orderId, s.units)).toBe(before);
  });
});

// ======================================================================= roles

describe("who may", () => {
  it("swap and return early with readings: the owner, a manager and staff; nobody else", async () => {
    for (const role of ["owner", "manager", "staff"] as const) {
      const s = await out();
      await went(swap(s, { check_in: km(12_001), check_out: km(8_001) }, shop.members[role].db));
      const e = await out();
      await went(early(e, { check_in: km(12_001) }, shop.members[role].db));
      expect(inspections(e.orderId)[1]!.recorded_by).toBe(shop.members[role].id);
    }
    const s = await out();
    for (const db of [
      shop.members.mechanic.db,
      shop.members.driver.db,
      miles.members.owner.db,
      outsider.db,
    ]) {
      await refused(s, () => swap(s, { check_in: km(12_001) }, db), { reason: "not_allowed" });
      await refused(s, () => early(s, { check_in: km(12_001) }, db), { reason: "not_allowed" });
    }
  });

  it("Correct reading: the owner and a manager; not staff, a mechanic, a driver, another shop's owner, a stranger, or the server; signed out, no permission at all", async () => {
    const s = await out();
    const mine = () => live(s.orderId)[0]!.id;
    for (const db of [
      staff(),
      shop.members.mechanic.db,
      shop.members.driver.db,
      miles.members.owner.db,
      outsider.db,
    ])
      await refused(s, () => correct(s, mine(), km(12_001), db), { reason: "not_allowed" });
    // Refused before the shape is read: a stranger learns nothing.
    await refused(s, () => correct(s, null, null, staff()), { reason: "not_allowed" });
    const signedOut = await correct(s, mine(), km(12_001), anonClient());
    expect(signedOut.error?.code).toBe("42501");
    // The database's owner with the server's claims: past the grant, still no.
    const call = `platform.correct_check('${shop.id}', '${s.orderId}', '${mine()}', '${JSON.stringify(km(12_001))}'::jsonb)`;
    expect(
      triedAsServer(
        `if ${call} ->> 'reason' is distinct from 'not_allowed' then raise exception 'let in'; end if`,
      ),
    ).toBe("passed");
    expect(tried(`set local role service_role; perform ${call}`)).toMatch(/^42501 /);
    expect(live(s.orderId)).toHaveLength(1);
    await went(correct(s, mine(), km(12_001), owner()));
    await went(correct(s, mine(), km(12_002), manager()));
    expect(inspections(s.orderId).map((i) => i.recorded_by)).toEqual([
      shop.members.staff.id,
      shop.members.owner.id,
      shop.members.manager.id,
    ]);
  });
});

it("a pickup made days ago is corrected at its own time, never today's", async () => {
  const s = await out({ check: km(12_000) });
  movePickupBack(s.rental, s.a, 3);
  const old = inspections(s.orderId)[0]!;
  await went(correct(s, old.id, km(12_040)));
  const now = inspections(s.orderId)[1]!;
  expect(now.at).toBe(old.at);
  expect(readings(s.a).at(-1)!.at).toBe(old.at);
  expect(Date.now() - Date.parse(now.at)).toBeGreaterThan(2 * 24 * HOUR);
});
