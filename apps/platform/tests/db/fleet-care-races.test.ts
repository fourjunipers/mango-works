/**
 * Fleet care 4: the writers against each other and against a delete
 * (migration 20270101001200_platform_fleet_care_schedules; root CLAUDE.md ›
 * Lock order, the care writers).
 *
 * Every race here is FORCED: one session does its part and waits at a gate
 * with its locks in hand, the other is seen waiting for a lock in
 * pg_stat_activity, and only then is the gate opened. None is judged by
 * repeating random runs. Postgres's own count of detected deadlocks is read
 * before and after each: it never moves.
 *
 * Its own shop and vehicles; past days of 2026 for "last done".
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  seenWaitingForLock,
  sql,
  sqlBackground,
  sqlValue,
  type TestTenant,
} from "./helpers";
import {
  addModel,
  addUnit,
  BANGKOK_SHOP,
  builtInTasks,
  dbNow,
  history,
  ok,
  refused,
  saveSchedule,
  saveTask,
  scheduleRows,
  service,
  setLastDone,
  tag,
  type TaskCode,
} from "./fleet-care";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let modelId: string;
let tasks: Record<TaskCode, string>;
let markers = 0;

const AS_SERVER = `select set_config('request.jwt.claims', '{"role":"service_role"}', true);`;
const OIL = { enabled: true, every_km: 3000, every_days: 90 };

const deadlocksNow = () =>
  Number(
    sql(
      `select pg_stat_force_next_flush(); select deadlocks from pg_stat_database where datname = current_database();`,
    )
      .out.split("\n")
      .pop(),
  );
const deadlocks = deadlocksNow;
/** The count once a backend that found one has had time to report it. */
async function deadlocksReported() {
  await new Promise((r) => setTimeout(r, 1200));
  return deadlocksNow();
}

/**
 * A session that runs `statements` as the server and then waits at a gate,
 * its transaction open. Answers once it is there.
 */
async function held(statements: string) {
  const gate = await closedGate();
  const marker = `care-race-${tag}-${++markers}`;
  const session = sqlBackground(
    ["begin;", AS_SERVER, statements, gate.wait(marker), "commit;"].join("\n"),
  );
  await holding(marker, session);
  return {
    /** Lets it commit, and answers what it printed. */
    release: async () => {
      await gate.open();
      const { out, failed } = await session;
      expect(failed).toBe("");
      return out;
    },
  };
}

const lastDone = (unit: string, on: string | null, km: number | null) =>
  `select platform.set_last_done('${shop.id}', '${unit}', '${tasks.oil}', ${on ? `'${on}'` : "null"}, ${km ?? "null"});`;
const schedule = (target: object, row: object) =>
  `select platform.save_service_schedule('${shop.id}', '${JSON.stringify({ ...target, tasks: [{ task_id: tasks.oil, ...row }] })}'::jsonb);`;
const jobsOf = (unit: string) =>
  sqlValue(
    `select count(*) from platform.maintenance_jobs where unit_id = '${unit}';`,
  );
const vehicle = () => addUnit(shop, modelId, { current_odometer_km: 20000 });

beforeAll(async () => {
  shop = await createTenant("care-races", BANGKOK_SHOP);
  modelId = await addModel(shop);
  tasks = await builtInTasks(shop);
}, 120_000);

afterAll(async () => {
  await deleteTenant(shop);
});

describe("set_last_done against its twin", () => {
  it("two first entries for one vehicle and task: the second waits at the unique index, then replaces the first. One entry, the second's values", async () => {
    const unit = await vehicle();
    const before = deadlocks();
    const first = await held(lastDone(unit, "2026-03-01", 10000));
    const second = setLastDone(
      service,
      shop.id,
      unit,
      tasks.oil,
      "2026-03-02",
      10002,
    );
    await seenWaitingForLock("set_last_done");
    expect(await first.release()).toContain('"replaced": false');
    expect(await ok(second)).toMatchObject({ ok: true, replaced: true });
    expect(history(unit)).toEqual([`${tasks.oil} 2026-03-02 10002.0`]);
    expect(jobsOf(unit)).toBe("1");
    expect(await deadlocksReported()).toBe(before);
  });

  it("two replacements: the second waits at the entry's job row and is applied after the first", async () => {
    const unit = await vehicle();
    await ok(
      setLastDone(service, shop.id, unit, tasks.oil, "2026-02-28", 9000),
    );
    const before = deadlocks();
    const first = await held(lastDone(unit, "2026-03-01", 10000));
    const second = setLastDone(
      service,
      shop.id,
      unit,
      tasks.oil,
      "2026-03-02",
      10002,
    );
    await seenWaitingForLock("set_last_done");
    expect(await first.release()).toContain('"replaced": true');
    expect(await ok(second)).toMatchObject({ ok: true, replaced: true });
    expect(history(unit)).toEqual([`${tasks.oil} 2026-03-02 10002.0`]);
    expect(jobsOf(unit)).toBe("1");
    expect(await deadlocksReported()).toBe(before);
  });

  it("two removals: the second waits, finds nothing left and answers removed: false", async () => {
    const unit = await vehicle();
    await ok(
      setLastDone(service, shop.id, unit, tasks.oil, "2026-03-01", 10000),
    );
    const before = deadlocks();
    const first = await held(lastDone(unit, null, null));
    const second = setLastDone(service, shop.id, unit, tasks.oil, null, null);
    await seenWaitingForLock("set_last_done");
    expect(await first.release()).toContain('"removed": true');
    expect(await ok(second)).toEqual({ ok: true, removed: false });
    expect(history(unit)).toEqual([]);
    expect(jobsOf(unit)).toBe("0");
    expect(await deadlocksReported()).toBe(before);
  });

  it("a removal, then a new entry that waited for it: the entry is written as a first one", async () => {
    const unit = await vehicle();
    const old = await ok(
      setLastDone(service, shop.id, unit, tasks.oil, "2026-03-01", 10000),
    );
    const before = deadlocks();
    const first = await held(lastDone(unit, null, null));
    const second = setLastDone(
      service,
      shop.id,
      unit,
      tasks.oil,
      "2026-03-02",
      10002,
    );
    await seenWaitingForLock("set_last_done");
    await first.release();
    const set = await ok(second);
    expect(set).toMatchObject({ ok: true, replaced: false });
    expect(set.job_id).not.toBe(old.job_id);
    expect(history(unit)).toEqual([`${tasks.oil} 2026-03-02 10002.0`]);
    expect(await deadlocksReported()).toBe(before);
  });
});

describe("set_last_done against the vehicle's delete", () => {
  it("the delete first, a first entry second: the entry waits at the vehicle's row and is answered unit_not_found (P0001), never a raw key violation", async () => {
    const unit = await vehicle();
    const before = deadlocks();
    const first = await held(
      `delete from platform.units where id = '${unit}';`,
    );
    const second = setLastDone(
      service,
      shop.id,
      unit,
      tasks.oil,
      "2026-03-01",
      10000,
    );
    await seenWaitingForLock("set_last_done");
    await first.release();
    await refused(second, "unit_not_found", "P0001");
    expect(jobsOf(unit)).toBe("0");
    expect(await deadlocksReported()).toBe(before);
  });

  it("the delete first, a replacement second: it waits at the entry's job row, finds it gone with the vehicle, and is answered unit_not_found (P0001)", async () => {
    const unit = await vehicle();
    await ok(
      setLastDone(service, shop.id, unit, tasks.oil, "2026-02-28", 9000),
    );
    const before = deadlocks();
    const first = await held(
      `delete from platform.units where id = '${unit}';`,
    );
    const second = setLastDone(
      service,
      shop.id,
      unit,
      tasks.oil,
      "2026-03-01",
      10000,
    );
    await seenWaitingForLock("set_last_done");
    await first.release();
    await refused(second, "unit_not_found", "P0001");
    expect(jobsOf(unit)).toBe("0");
    expect(await deadlocksReported()).toBe(before);
  });

  it("the entry first, the delete second: the delete waits, then goes, taking the entry with it", async () => {
    const unit = await vehicle();
    const before = deadlocks();
    const first = await held(lastDone(unit, "2026-03-01", 10000));
    const second = shop.members.owner.db
      .from("units")
      .delete()
      .eq("id", unit)
      .select("id")
      .then((answer) => answer);
    await seenWaitingForLock('DELETE FROM "platform"."units"');
    expect(await first.release()).toContain('"replaced": false');
    const { data, error } = await second;
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect(jobsOf(unit)).toBe("0");
    expect(history(unit)).toEqual([]);
    expect(await deadlocksReported()).toBe(before);
  });
});

describe("save_service_schedule against its twin and against a delete", () => {
  it("two saves of a row there is: the second waits at the row and is applied after the first", async () => {
    const model = await addModel(shop);
    await ok(
      saveSchedule(service, shop.id, {
        product_id: model,
        tasks: [{ task_id: tasks.oil, ...OIL }],
      }),
    );
    const before = deadlocks();
    const first = await held(
      schedule({ product_id: model }, { ...OIL, every_km: 2500 }),
    );
    const second = saveSchedule(service, shop.id, {
      product_id: model,
      tasks: [{ task_id: tasks.oil, ...OIL, every_km: 2000 }],
    });
    await seenWaitingForLock("save_service_schedule");
    await first.release();
    expect(await ok(second)).toEqual({ ok: true, saved: 1, removed: 0 });
    expect(await scheduleRows({ product_id: model })).toMatchObject([
      { task_id: tasks.oil, every_km: 2000 },
    ]);
    expect(await deadlocksReported()).toBe(before);
  });

  it("two saves of a row there is not yet: the second waits at the unique index and then changes the first's row. One row", async () => {
    const model = await addModel(shop);
    const before = deadlocks();
    const first = await held(
      schedule({ product_id: model }, { ...OIL, every_km: 2500 }),
    );
    const second = saveSchedule(service, shop.id, {
      product_id: model,
      tasks: [{ task_id: tasks.oil, ...OIL, every_km: 2000 }],
    });
    await seenWaitingForLock("save_service_schedule");
    await first.release();
    expect(await ok(second)).toEqual({ ok: true, saved: 1, removed: 0 });
    expect(await scheduleRows({ product_id: model })).toMatchObject([
      { task_id: tasks.oil, every_km: 2000 },
    ]);
    expect(await deadlocksReported()).toBe(before);
  });

  it("the start is the clock after the lock: a save that began first and got the row second has the later start", async () => {
    const unit = await vehicle();
    await ok(
      saveSchedule(service, shop.id, {
        unit_id: unit,
        tasks: [{ task_id: tasks.oil, ...OIL, enabled: false }],
      }),
    );
    const [row] = await scheduleRows({ unit_id: unit });
    const before = deadlocks();
    // Another session holds the row. The save that switches it back on is
    // sent now, and waits.
    const holder = await held(
      `select 1 from platform.service_schedules where id = '${row!.id}' for no key update;`,
    );
    const sent = dbNow();
    const waiting = saveSchedule(service, shop.id, {
      unit_id: unit,
      tasks: [{ task_id: tasks.oil, ...OIL }],
    });
    await seenWaitingForLock("save_service_schedule");
    const released = dbNow();
    await holder.release();
    await ok(waiting);
    const [after] = await scheduleRows({ unit_id: unit });
    expect(Date.parse(sent)).toBeLessThan(Date.parse(released));
    expect(Date.parse(after!.starts_at)).toBeGreaterThanOrEqual(
      Date.parse(released),
    );
    expect(await deadlocksReported()).toBe(before);
  });

  it("a product's delete first, a save second: the save waits at the product's row and is answered product_not_found (P0001)", async () => {
    const model = await addModel(shop);
    const before = deadlocks();
    const first = await held(
      `delete from platform.products where id = '${model}';`,
    );
    const second = saveSchedule(service, shop.id, {
      product_id: model,
      tasks: [{ task_id: tasks.oil, ...OIL }],
    });
    await seenWaitingForLock("save_service_schedule");
    await first.release();
    await refused(second, "product_not_found", "P0001");
    expect(await scheduleRows({ product_id: model })).toEqual([]);
    expect(await deadlocksReported()).toBe(before);
  });

  it("a save first, the product's delete second: the delete waits, then goes, taking the row with it", async () => {
    const model = await addModel(shop);
    const before = deadlocks();
    const first = await held(schedule({ product_id: model }, OIL));
    const second = shop.members.owner.db
      .from("products")
      .delete()
      .eq("id", model)
      .select("id")
      .then((answer) => answer);
    await seenWaitingForLock('DELETE FROM "platform"."products"');
    await first.release();
    const { data, error } = await second;
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect(await scheduleRows({ product_id: model })).toEqual([]);
    expect(await deadlocksReported()).toBe(before);
  });

  it("a vehicle's delete first, a save of its own row second: unit_not_found (P0001)", async () => {
    const unit = await vehicle();
    const before = deadlocks();
    const first = await held(
      `delete from platform.units where id = '${unit}';`,
    );
    const second = saveSchedule(service, shop.id, {
      unit_id: unit,
      tasks: [{ task_id: tasks.oil, ...OIL }],
    });
    await seenWaitingForLock("save_service_schedule");
    await first.release();
    await refused(second, "unit_not_found", "P0001");
    expect(await deadlocksReported()).toBe(before);
  });
});

describe("save_service_task against its twin", () => {
  const task = (t: object) =>
    `select platform.save_service_task('${shop.id}', '${JSON.stringify(t)}'::jsonb);`;

  it("two adds: the second waits at the shop's task rows and gets the next position", async () => {
    const before = deadlocks();
    const first = await held(task({ name: `Twin A ${tag}` }));
    const second = saveTask(service, shop.id, { name: `Twin B ${tag}` });
    await seenWaitingForLock("save_service_task");
    expect(await first.release()).toContain('"position": 9');
    expect(await ok(second)).toMatchObject({ position: 10 });
    expect(
      sqlValue(
        `select string_agg(position::text, ',' order by position) from platform.service_tasks where tenant_id = '${shop.id}';`,
      ),
    ).toBe("1,2,3,4,5,6,7,8,9,10");
    expect(await deadlocksReported()).toBe(before);
  });

  it("two adds of one name: the second waits, then is answered name_taken (P0001)", async () => {
    const before = deadlocks();
    const first = await held(task({ name: `Same ${tag}` }));
    const second = saveTask(service, shop.id, { name: `same ${tag}` });
    await seenWaitingForLock("save_service_task");
    await first.release();
    await refused(second, "name_taken", "P0001");
    expect(await deadlocksReported()).toBe(before);
  });
});

describe("a vehicle's delete against a typed odometer reading", () => {
  const readings = (unit: string) =>
    sqlValue(
      `select count(*) from platform.odometer_readings where unit_id = '${unit}';`,
    );

  it("the reading first: the delete waits for the vehicle's row, then goes, taking the new reading with it", async () => {
    const unit = await vehicle();
    const before = deadlocks();
    const first = await held(
      `select platform.record_odometer('${shop.id}', '${unit}', 20500);`,
    );
    const second = shop.members.owner.db
      .from("units")
      .delete()
      .eq("id", unit)
      .select("id")
      .then((answer) => answer);
    await seenWaitingForLock('DELETE FROM "platform"."units"');
    expect(await first.release()).toContain('"moved": true');
    const { data, error } = await second;
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect(readings(unit)).toBe("0");
    expect(await deadlocksReported()).toBe(before);
  });

  it("the delete first: the reading waits for the vehicle's row, then is answered unit_not_found (P0001), and nothing of the vehicle is left", async () => {
    const unit = await vehicle();
    const before = deadlocks();
    const first = await held(
      `delete from platform.units where id = '${unit}';`,
    );
    // A request is sent only once it is awaited or given a then().
    const second = service
      .rpc("record_odometer", {
        p_tenant_id: shop.id,
        p_unit_id: unit,
        p_km: 20500,
      })
      .then((answer) => answer);
    await seenWaitingForLock("record_odometer");
    await first.release();
    const { data, error } = await second;
    expect(data).toBeNull();
    expect(error?.message).toBe("unit_not_found");
    expect(error?.code).toBe("P0001");
    expect(readings(unit)).toBe("0");
    expect(await deadlocksReported()).toBe(before);
  });
});
