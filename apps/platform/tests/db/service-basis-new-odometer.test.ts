/**
 * Fleet care 6 (issue 337): a new odometer starts the count again (migration
 * 20270101002920_platform_odometer_never_refused, platform.service_basis()).
 *
 * Mark, 23 Dec 2026: "if somebody puts in a new odometer and updates the
 * odometer to 0, then the 3,000 km countdown (or whatever mileage they use)
 * starts from there." Nobody is asked anything: while the odometer shows
 * less than the km a task counts from, the distance counts from the reading
 * that brought it below; for a job above every reading, from the one that
 * brought it below the highest. A reading that was only logged (one with a later
 * date was there when it was typed) never moved the odometer, so it neither
 * starts nor ends anything. The days go on as they were.
 *
 * Every figure is worked out by serviceState() from the basis, with a
 * schedule of every 3,000 km. Readings are written through the functions the
 * screens call. The limits at the end are pinned as they are
 * (docs/phase-1b-plan.md, section 2.4).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  serviceStatesFromBasis,
  type ServiceBasisCountedFrom,
} from "@/lib/service-basis";
import { createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";
import {
  addModel,
  addUnit,
  BANGKOK_SHOP,
  basisOf,
  builtInTasks,
  dayAt,
  dbNow,
  ok,
  ownerLastDone,
  reading,
  saveSchedule,
  service,
  setLastDone,
  type TaskCode,
} from "./fleet-care";
import { bikes, km as shown, reserved } from "./checkout";
import { closeJob, logJob, openJob, voidJob } from "./maintenance-jobs";
import { pickUp, returnRental } from "./order-status";

const ZONE = BANGKOK_SHOP.timezone;
let shop: TestTenant;
let tasks: Record<TaskCode, string>;
let model: string;
/** The last job's day: ten days ago. */
let jobDay: string;

const every = (target: object, values: object = {}) =>
  ok(
    saveSchedule(service, shop.id, {
      ...target,
      tasks: [{ task_id: tasks.oil, enabled: true, every_km: 3000, ...values }],
    }),
  );

beforeAll(async () => {
  shop = await createTenant("care-new-odo", BANGKOK_SHOP);
  tasks = await builtInTasks(shop);
  model = await addModel(shop);
  await every({ product_id: model });
  jobDay = dayAt(ZONE, -10);
}, 120_000);
afterAll(() => deleteTenant(shop));

/** What the oil counts from, and what is left of it. */
async function oil(unit: string) {
  const b = await basisOf(service, shop.id, [unit]);
  const row = serviceStatesFromBasis(b, new Date()).find(
    (s) => s.taskId === tasks.oil,
  )!;
  return {
    from: row.countedFrom as ServiceBasisCountedFrom,
    left: row.state.kmLeft,
    due: row.state.dueKm,
    state: row.state.state,
  };
}
const left = async (unit: string) => (await oil(unit)).left;

/** A vehicle with its last oil job ten days ago at `job` km, then at `now` km. */
async function vehicle(job: number, now: number) {
  const unit = await addUnit(shop, model, { current_odometer_km: job });
  ownerLastDone(shop.id, unit, tasks.oil, jobDay, job, false);
  await to(unit, now);
  return unit;
}
/** A typed reading, now; a lower one with the yes. */
const to = (unit: string, km: number) =>
  reading(shop.id, unit, km, { confirm: true });
/** A reading of a past moment, typed now: only logged. */
async function late(unit: string, km: number, at: string) {
  const before = sqlValue(
    `select current_odometer_km from platform.units where id = '${unit}';`,
  );
  await reading(shop.id, unit, km, { at });
  expect(
    sqlValue(`select current_odometer_km from platform.units where id = '${unit}';`),
  ).toBe(before);
}

describe("the figures", () => {
  it("a. last job at 29,900, the odometer at 30,500, then changed to 0: due in 3,000; 500 left at 2,500; due at 3,000; 340 over at 3,340", async () => {
    const unit = await vehicle(29900, 30500);
    expect(await oil(unit)).toMatchObject({ left: 2400, due: 32900 });
    await to(unit, 0);
    expect(await oil(unit)).toEqual({
      from: { on: jobDay, km: 0, kind: "job", odometer_changed: true },
      left: 3000,
      due: 3000,
      state: "fine",
    });
    await to(unit, 2500);
    expect(await left(unit)).toBe(500);
    await to(unit, 3000);
    expect(await oil(unit)).toMatchObject({ left: 0, state: "due" });
    await to(unit, 3340);
    expect(await oil(unit)).toMatchObject({ left: -340, state: "overdue" });
  });

  it("b. the new speedometer starts at 12: due at 3,012", async () => {
    const unit = await vehicle(29900, 30500);
    await to(unit, 12);
    expect(await oil(unit)).toMatchObject({
      from: { km: 12, odometer_changed: true },
      due: 3012,
    });
  });

  it("c. last job at 12,000, by mistake 1,300, then 13,050: due in 1,950, as if nothing had happened; in between it counts from 1,300", async () => {
    const unit = await vehicle(12000, 13000);
    await to(unit, 1300);
    expect(await oil(unit)).toMatchObject({
      from: { km: 1300, odometer_changed: true },
      left: 3000,
    });
    await to(unit, 13050);
    expect(await oil(unit)).toMatchObject({
      from: { on: jobDay, km: 12000, kind: "job" },
      left: 1950,
    });
    expect((await oil(unit)).from).not.toHaveProperty("odometer_changed");
  });

  it("d. after a, at 1,000 somebody corrects to 990: it still counts from 0", async () => {
    const unit = await vehicle(29900, 30500);
    for (const km of [0, 1000, 990]) await to(unit, km);
    expect(await oil(unit)).toMatchObject({ from: { km: 0 }, left: 2010 });
  });

  it("e. after a, a job is done at 2,900: from then on it counts from 2,900", async () => {
    const unit = await vehicle(29900, 30500);
    await to(unit, 0);
    await to(unit, 2500);
    await ok(
      logJob(shop.members.owner.db, shop.id, {
        unit_id: unit,
        tasks: [{ task_id: tasks.oil }],
        odometer_km: 2900,
      }),
    );
    const from = { on: dayAt(ZONE), km: 2900, kind: "job" };
    expect(await oil(unit)).toMatchObject({ from, left: 3000 });
    await to(unit, 4000);
    expect((await oil(unit)).from).toEqual(from);
    expect(await left(unit)).toBe(1900);
  });

  it("g. never done, the start at 29,000, then 0, then 3,100: 100 over", async () => {
    const unit = await addUnit(shop, model, { current_odometer_km: 29000 });
    await to(unit, 0);
    expect(await oil(unit)).toMatchObject({
      from: { km: 0, kind: "start", odometer_changed: true },
      left: 3000,
    });
    await to(unit, 3100);
    expect(await oil(unit)).toMatchObject({ left: -100, state: "overdue" });
  });

  it("i. never done, added at 0 and at 29,000 when the schedule began: a second-hand speedometer at 2,000 counts from 2,000, not from the first 0", async () => {
    const own = await addModel(shop);
    const unit = await addUnit(shop, own, { current_odometer_km: 0 });
    await to(unit, 29000);
    await every({ product_id: own });
    expect(await oil(unit)).toMatchObject({ from: { km: 29000 }, left: 3000 });
    await to(unit, 2000);
    expect(await oil(unit)).toMatchObject({
      from: { km: 2000, kind: "start", odometer_changed: true },
      left: 3000,
    });
  });

  it("j. never done, the schedule switched on after the new odometer: it counts from the reading at that start, and no change is named", async () => {
    const own = await addModel(shop);
    const unit = await addUnit(shop, own, { current_odometer_km: 29000 });
    await to(unit, 0);
    await to(unit, 500);
    await every({ product_id: own });
    const from = { on: dayAt(ZONE), km: 500, kind: "start" };
    expect(await oil(unit)).toMatchObject({ left: 3000, due: 3500 });
    expect((await oil(unit)).from).toEqual(from);
    await to(unit, 700);
    expect((await oil(unit)).from).toEqual(from);
    expect(await left(unit)).toBe(2800);
  });

  it("k. a small correction downwards, 29,000 to 28,900, with the last job at 29,000: it counts from 28,900 until the odometer is at 29,000 again", async () => {
    const unit = await vehicle(29000, 29000);
    await to(unit, 28900);
    expect(await oil(unit)).toMatchObject({
      from: { on: jobDay, km: 28900, odometer_changed: true },
      left: 3000,
      due: 31900,
    });
    await to(unit, 29100);
    expect((await oil(unit)).from).toEqual({ on: jobDay, km: 29000, kind: "job" });
  });
});

describe("a job done just before the new odometer, above every reading typed on the old one", () => {
  const owner = () => shop.members.owner.db;
  /** 30,000 typed; a new odometer, 50 typed with the yes. */
  async function replaced() {
    const unit = await addUnit(shop, model, { current_odometer_km: 30000 });
    await to(unit, 50);
    return unit;
  }
  async function countsFrom50(unit: string, on: string, kind: string) {
    expect(await oil(unit)).toEqual({
      from: { on, km: 50, kind, odometer_changed: true },
      left: 3000,
      due: 3050,
      state: "fine",
    });
    await to(unit, 2550);
    expect(await left(unit)).toBe(500);
    await to(unit, 3050);
    expect(await oil(unit)).toMatchObject({ left: 0, state: "due" });
  }

  it("log_job(): last week's oil job at 30,100, entered with log_only", async () => {
    const unit = await replaced();
    const day = dayAt(ZONE, -7);
    const job = { unit_id: unit, tasks: [{ task_id: tasks.oil }], done_on: day, odometer_km: 30100 };
    expect((await logJob(owner(), shop.id, job)).answer).toMatchObject({
      ok: false,
      reason: "above_odometer",
      answers: ["log_only"],
    });
    await ok(logJob(owner(), shop.id, { ...job, lower_answer: "log_only" }));
    await countsFrom50(unit, day, "job");
  });

  it("close_job(): the same job, opened first", async () => {
    const unit = await replaced();
    const day = dayAt(ZONE, -7);
    const made = await ok(
      openJob(owner(), shop.id, { unit_id: unit, tasks: [{ task_id: tasks.oil }] }),
    );
    await ok(
      closeJob(owner(), shop.id, {
        id: made.job_id,
        expected_updated_at: made.updated_at,
        done_on: day,
        odometer_km: 30100,
        lower_answer: "log_only",
      }),
    );
    await countsFrom50(unit, day, "job");
  });

  it("'last done' at 30,100, saved after the question", async () => {
    const unit = await replaced();
    const day = dayAt(ZONE, -7);
    const save = (yes?: boolean) =>
      setLastDone(owner(), shop.id, unit, tasks.oil, day, 30100, yes);
    expect((await save()).answer).toMatchObject({ ok: false, reason: "above_odometer" });
    await ok(save(true));
    await countsFrom50(unit, day, "last_done");
  });

  it("accepted with it: 9,000 corrected to 8,900 and 'last done' at 15,000 counts from 8,900", async () => {
    const unit = await addUnit(shop, model, { current_odometer_km: 9000 });
    await to(unit, 8900);
    await ok(setLastDone(service, shop.id, unit, tasks.oil, jobDay, 15000, true));
    expect(await oil(unit)).toMatchObject({
      from: { on: jobDay, km: 8900, kind: "last_done", odometer_changed: true },
      left: 3000,
      due: 11900,
    });
  });
});

describe("a voided job's mistaken high reading on a new odometer, then corrected", () => {
  /** Figure a at 1,000; then a job of another task at `km` by mistake, voided. */
  async function mistaken(km: number) {
    const unit = await vehicle(29900, 30500);
    await to(unit, 0);
    await to(unit, 1000);
    const wrong = await ok(
      logJob(shop.members.owner.db, shop.id, {
        unit_id: unit,
        tasks: [{ task_id: tasks.brakes }],
        odometer_km: km,
      }),
    );
    await ok(voidJob(shop.members.owner.db, shop.id, wrong.job_id as string));
    return unit;
  }

  it("10,000, below the old job's km: it counts from 0 all along", async () => {
    const unit = await mistaken(10000);
    expect(await oil(unit)).toMatchObject({ from: { km: 0 }, left: -7000 });
    await to(unit, 1050);
    expect(await oil(unit)).toMatchObject({ from: { km: 0 }, left: 1950 });
  });

  it("31,000, above it: from the old job until it is corrected, then from the 1,050 (the limit below)", async () => {
    const unit = await mistaken(31000);
    expect(await oil(unit)).toMatchObject({ from: { km: 29900 }, left: 1900 });
    await to(unit, 1050);
    expect(await oil(unit)).toMatchObject({
      from: { km: 1050, odometer_changed: true },
      left: 3000,
    });
  });
});

describe("f. a lower reading starts it again wherever it is typed", () => {
  const owner = () => shop.members.owner.db;

  it("in the staff's box, by a staff member", async () => {
    const unit = await vehicle(29900, 30500);
    const { data, error } = await shop.members.staff.db.rpc("record_odometer", {
      p_tenant_id: shop.id,
      p_unit_id: unit,
      p_km: 7,
      p_confirm_lower: true,
    });
    expect(error).toBeNull();
    expect(data).toMatchObject({ ok: true });
    expect(await oil(unit)).toMatchObject({ from: { km: 7 }, left: 3000 });
  });

  it("in Details", async () => {
    const unit = await vehicle(29900, 30500);
    const { data, error } = await owner().rpc("move_unit", {
      p_tenant_id: shop.id,
      p_unit_id: unit,
      p_product_id: model,
      p_location_id: shop.locationId,
      p_details: { current_odometer_km: 8, confirm_lower_odometer: true },
    });
    expect(error).toBeNull();
    expect(data).toMatchObject({ ok: true });
    expect(await oil(unit)).toMatchObject({ from: { km: 8 }, left: 3000 });
  });

  it("with a job of another task", async () => {
    const unit = await vehicle(29900, 30500);
    await ok(
      logJob(shop.members.owner.db, shop.id, {
        unit_id: unit,
        tasks: [{ task_id: tasks.brakes }],
        odometer_km: 9,
        lower_answer: "odometer_wrong",
      }),
    );
    expect(await oil(unit)).toMatchObject({ from: { km: 9 }, left: 3000 });
  });

  it("at pickup, and at return", async () => {
    const handed = async () => {
      const { product, units } = await bikes(shop, 29900);
      await every({ product_id: product });
      ownerLastDone(shop.id, units[0]!, tasks.oil, jobDay, 29900, false);
      await to(units[0]!, 30500);
      const o = await reserved(shop, [{ product, unit: units[0]! }]);
      return { unit: units[0]!, order: o.orderId, rental: o.rentalIds[0]! };
    };
    const good = async (call: Promise<{ data: unknown; error: unknown }>) =>
      expect(await call).toMatchObject({ error: null, data: { ok: true } });
    const out = await handed();
    await good(
      pickUp(owner(), shop, out.order, {
        checks: [{ rental_id: out.rental, ...shown(10, { confirm_lower: true }) }],
      }),
    );
    expect(await oil(out.unit)).toMatchObject({ from: { km: 10 }, left: 3000 });

    const back = await handed();
    await good(
      pickUp(owner(), shop, back.order, {
        checks: [{ rental_id: back.rental, ...shown(30500) }],
      }),
    );
    await good(
      returnRental(owner(), shop, back.order, back.rental, {
        check_in: shown(11, { confirm_lower: true }),
      }),
    );
    expect(await oil(back.unit)).toMatchObject({ from: { km: 11 }, left: 3000 });
  });
});

describe("h. a reading of a past day, typed late, was only logged: the count stays", () => {
  /** Figure a at 2,500: a moment before the 0 and one after it. */
  async function changed() {
    const unit = await vehicle(29900, 30500);
    const before = dbNow();
    await to(unit, 0);
    const after = dbNow();
    await to(unit, 2500);
    expect(await left(unit)).toBe(500);
    return { unit, before, after };
  }

  it.each([
    [500, "before"],
    [20000, "before"],
    [29950, "before"],
    [1000, "after"],
    [20000, "after"],
    [29950, "after"],
  ] as const)("%d km dated %s the 0: due in 500", async (km, when) => {
    const u = await changed();
    await late(u.unit, km, u[when]);
    expect(await oil(u.unit)).toMatchObject({ from: { km: 0 }, left: 500 });
  });

  it("28,000 dated before the 30,500: due in 500", async () => {
    const unit = await addUnit(shop, model, { current_odometer_km: 27000 });
    const between = dbNow();
    ownerLastDone(shop.id, unit, tasks.oil, jobDay, 29900, false);
    for (const km of [30500, 0, 2500]) await to(unit, km);
    await late(unit, 28000, between);
    expect(await left(unit)).toBe(500);
  });

  it("logged with a finished job of a past day (log_only): due in 500", async () => {
    const { unit } = await changed();
    await ok(
      logJob(shop.members.owner.db, shop.id, {
        unit_id: unit,
        tasks: [{ task_id: tasks.brakes }],
        done_on: dayAt(ZONE, -3),
        odometer_km: 20000,
        lower_answer: "log_only",
      }),
    );
    expect(await left(unit)).toBe(500);
  });

  it("a real change still counts when it is typed after a late reading", async () => {
    // The late one first, then the new speedometer.
    const unit = await vehicle(29900, 30000);
    const between = dbNow();
    await to(unit, 30500);
    await late(unit, 500, between);
    expect(await left(unit)).toBe(2400);
    await to(unit, 12);
    expect(await oil(unit)).toMatchObject({ from: { km: 12 }, left: 3000 });
    // And with late ones on both sides of a first change, a job, a second change.
    const u = await changed();
    await late(u.unit, 20000, u.before);
    await late(u.unit, 29950, u.after);
    await ok(
      logJob(shop.members.owner.db, shop.id, {
        unit_id: u.unit,
        tasks: [{ task_id: tasks.oil }],
        odometer_km: 2900,
      }),
    );
    await to(u.unit, 3);
    await to(u.unit, 103);
    expect(await oil(u.unit)).toMatchObject({ from: { km: 3 }, left: 2900 });
  });

  it("two readings at the same moment: the one typed second is the later, so 30,500 and then 0 counts from 0", async () => {
    const unit = await vehicle(29900, 30000);
    const at = dbNow();
    await reading(shop.id, unit, 30500, { at });
    await reading(shop.id, unit, 0, { at, confirm: true });
    expect(await oil(unit)).toMatchObject({ from: { km: 0 }, left: 3000 });
    await reading(shop.id, unit, 40, { at });
    expect(await oil(unit)).toMatchObject({ from: { km: 0 }, left: 2960 });
  });
});

describe("what stays as it was", () => {
  it("the days go on: only the distance starts again", async () => {
    const own = await addModel(shop);
    await every({ product_id: own }, { every_days: 90 });
    const unit = await addUnit(shop, own, { current_odometer_km: 30500 });
    ownerLastDone(shop.id, unit, tasks.oil, jobDay, 29900, false);
    await to(unit, 0);
    const [row] = serviceStatesFromBasis(
      await basisOf(service, shop.id, [unit]),
      new Date(),
    );
    expect(row!.state).toMatchObject({ kmLeft: 3000, daysLeft: 80 });
  });

  it("a task with no distance keeps the job's own km: nothing starts again", async () => {
    const own = await addModel(shop);
    await every({ product_id: own }, { every_km: null, every_days: 90 });
    const unit = await addUnit(shop, own, { current_odometer_km: 30500 });
    ownerLastDone(shop.id, unit, tasks.oil, jobDay, 29900, false);
    await to(unit, 0);
    expect((await oil(unit)).from).toEqual({ on: jobDay, km: 29900, kind: "job" });
  });

  it("'last done' typed above an odometer that was never lowered: as it was", async () => {
    const unit = await addUnit(shop, model, { current_odometer_km: 9000 });
    await ok(setLastDone(service, shop.id, unit, tasks.oil, jobDay, 15000, true));
    expect(await oil(unit)).toMatchObject({
      from: { on: jobDay, km: 15000, kind: "last_done" },
      left: 3000,
      due: 18000,
    });
    expect((await oil(unit)).from).not.toHaveProperty("odometer_changed");
  });
});

describe("known limits, pinned (docs/phase-1b-plan.md, section 2.4)", () => {
  it("the new odometer passes the old job's km: job at 1,000, 1,500 changed to 0; due in 2,010 at 990, and in 3,000 at 1,000", async () => {
    const unit = await vehicle(1000, 1500);
    await to(unit, 0);
    await to(unit, 990);
    expect(await left(unit)).toBe(2010);
    await to(unit, 1000);
    expect(await oil(unit)).toMatchObject({ from: { km: 1000 }, left: 3000 });
  });

  it("a mistake above the old job's km on the new odometer: 29,900 job, 30,500, 0, 1,000, by mistake 31,000, then 1,050; it counts from 1,050, not from 0", async () => {
    const unit = await vehicle(29900, 30500);
    for (const km of [0, 1000, 31000, 1050]) await to(unit, km);
    expect(await oil(unit)).toMatchObject({
      from: { km: 1050, odometer_changed: true },
      left: 3000,
    });
  });

  it("never done, the start at 29,000, by mistake 1,300, then 29,050: it counts from 1,300 and is overdue", async () => {
    const unit = await addUnit(shop, model, { current_odometer_km: 29000 });
    await to(unit, 1300);
    expect(await left(unit)).toBe(3000);
    await to(unit, 29050);
    expect(await oil(unit)).toMatchObject({
      from: { km: 1300, kind: "start" },
      left: -24750,
      state: "overdue",
    });
  });
});
