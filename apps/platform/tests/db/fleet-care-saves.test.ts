/**
 * Fleet care 4: the writers (migration
 * 20270101001200_platform_fleet_care_schedules; issue 337).
 *
 *  - platform.set_last_done(): sets, replaces or removes a vehicle's "last
 *    done" entry for one task.
 *  - platform.save_service_task(): a shop's tasks.
 *  - platform.save_service_schedule(): a product's or a vehicle's schedule
 *    rows, and when each starts counting.
 *  - platform.save_fleet_care_settings(): the three settings.
 *  - platform_private.care_roles(): who may, held against the app's mirror.
 *
 * Each refusal has a test of its own, with every other input valid.
 *
 * Its own shops and vehicles. Fixed days, all in 2026 and already past, so
 * set_last_done() takes them: 28 Feb, 1 Mar, 2 Mar (last done), and the
 * "now" of each state: 1 Apr, 23 May, 30 May 2026 (a parameter of
 * serviceStatesFromBasis(), never the clock).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { careActions, careRoles } from "@/lib/care-permissions";
import { roles, type Role } from "@/lib/roles";
import { serviceStatesFromBasis } from "@/lib/service-basis";
import {
  anonClient,
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  sqlValue,
  type TestTenant,
  type TestUser,
} from "./helpers";
import {
  addGear,
  addModel,
  addPlace,
  addUnit,
  BANGKOK_SHOP,
  basisOf,
  builtInTasks,
  careCounts,
  dayAt,
  dbNow,
  history,
  NO_SUCH,
  ok,
  reading,
  refused,
  saveSchedule,
  saveSettings,
  saveTask,
  scheduleRows,
  service,
  setLastDone,
  type TaskCode,
} from "./fleet-care";

let shop: TestTenant;
let other: TestTenant;
let stranger: TestUser;
let modelId: string;
let otherModelId: string;
let otherUnit: string;
let tasks: Record<TaskCode, string>;
let otherTasks: Record<TaskCode, string>;
let gear: { productId: string; unitIds: string[] };

const OIL = { enabled: true, every_km: 3000, every_days: 90 };
const vehicle = (extra: Record<string, unknown> = {}) =>
  addUnit(shop, modelId, { current_odometer_km: 20000, ...extra });

/** Everyone who is not in `allowed`: the other roles, a stranger, another shop's owner. */
const others = (allowed: readonly Role[]) => [
  ...roles
    .filter((role) => !allowed.includes(role))
    .map((role) => ({ who: role as string, db: shop.members[role].db })),
  { who: "a signed-in stranger", db: stranger.db },
  { who: "another shop's owner", db: other.members.owner.db },
];

beforeAll(async () => {
  [shop, other, stranger] = await Promise.all([
    createTenant("care-saves", BANGKOK_SHOP),
    createTenant("care-saves-b", BANGKOK_SHOP),
    createUser("care-saves-stranger"),
  ]);
  [modelId, otherModelId] = await Promise.all([
    addModel(shop),
    addModel(other),
  ]);
  [tasks, otherTasks, otherUnit, gear] = await Promise.all([
    builtInTasks(shop),
    builtInTasks(other),
    addUnit(other, otherModelId),
    addGear(shop),
  ]);
}, 120_000);

afterAll(async () => {
  await Promise.all([
    deleteTenant(shop),
    deleteTenant(other),
    deleteUser(stranger),
  ]);
});

describe("who may do what: the database's rule and the app's mirror", () => {
  it("care_roles() answers what lib/care-permissions.ts does, for every action, and nobody for an action it does not know", () => {
    const rows = sqlValue(`
      select string_agg(a || ' [' || array_to_string(platform_private.care_roles(a), ',') || ']', E'\\n' order by n)
      from unnest(array['${careActions.join("', '")}', 'anything']) with ordinality as t(a, n);`).split(
      "\n",
    );
    expect(rows).toEqual([
      ...careActions.map(
        (action) => `${action} [${careRoles(action).join(",")}]`,
      ),
      "anything []",
    ]);
  });
});

// ------------------------------------------------------------ set_last_done
describe("set_last_done: who may", () => {
  it.each(["owner", "manager", "mechanic"] as const)(
    "a %s sets, replaces and removes an entry",
    async (role) => {
      const unit = await vehicle();
      const db = shop.members[role].db;
      const first = await ok(
        setLastDone(db, shop.id, unit, tasks.oil, "2026-03-01", 10000),
      );
      expect(first).toEqual({
        ok: true,
        job_id: expect.any(String),
        replaced: false,
      });
      expect(
        await ok(
          setLastDone(db, shop.id, unit, tasks.oil, "2026-03-02", 10001),
        ),
      ).toEqual({ ok: true, job_id: first.job_id, replaced: true });
      expect(history(unit)).toEqual([`${tasks.oil} 2026-03-02 10001.0`]);
      expect(
        await ok(setLastDone(db, shop.id, unit, tasks.oil, null, null)),
      ).toEqual({ ok: true, removed: true });
      expect(history(unit)).toEqual([]);
    },
  );

  it("the server does too, and the entry's job names nobody", async () => {
    const unit = await vehicle();
    const set = await ok(
      setLastDone(service, shop.id, unit, tasks.oil, "2026-03-01", 10000),
    );
    expect(
      sqlValue(
        `select coalesce(created_by::text, 'nobody') from platform.maintenance_jobs where id = '${set.job_id}';`,
      ),
    ).toBe("nobody");
    expect(
      await ok(setLastDone(service, shop.id, unit, tasks.oil, null, null)),
    ).toEqual({ ok: true, removed: true });
  });

  it("staff, a driver, a stranger and another shop's owner are answered not_allowed, setting and removing, and nothing is written", async () => {
    const unit = await vehicle();
    await ok(
      setLastDone(service, shop.id, unit, tasks.oil, "2026-03-01", 10000),
    );
    const before = history(unit);
    for (const { who, db } of others(careRoles("last_done"))) {
      for (const [on, km] of [
        ["2026-03-02", 10001],
        [null, null],
      ] as const) {
        const { answer, error } = await setLastDone(
          db,
          shop.id,
          unit,
          tasks.oil,
          on,
          km,
        );
        expect(error, who).toBeNull();
        expect(answer, who).toEqual({ ok: false, reason: "not_allowed" });
      }
    }
    expect(history(unit)).toEqual(before);
  });

  it("a signed-out visitor can't call it at all", async () => {
    const unit = await vehicle();
    const { answer, error } = await setLastDone(
      anonClient(),
      shop.id,
      unit,
      tasks.oil,
      "2026-03-01",
      1,
    );
    expect(answer).toBeNull();
    expect(error).not.toBeNull();
    expect(history(unit)).toEqual([]);
  });
});

describe("set_last_done: what an entry is", () => {
  it("one history job, done, with its one task row; the job's creator is who set it; replacing changes that job and writes no second", async () => {
    const unit = await vehicle();
    const mechanic = shop.members.mechanic;
    const set = await ok(
      setLastDone(mechanic.db, shop.id, unit, tasks.oil, "2026-03-01", 10000.5),
    );
    const row = () =>
      sqlValue(`
        select j.status || ' ' || j.is_history || ' ' || j.done_on || ' ' || j.odometer_km
          || ' ' || j.created_by || ' ' || (j.closed_at is not null)
          || ' | ' || t.task_id || ' ' || t.done_on || ' ' || t.done_km || ' ' || t.is_history
          || ' | ' || (select count(*) from platform.maintenance_jobs where unit_id = '${unit}')
        from platform.maintenance_jobs j
        join platform.maintenance_job_tasks t on t.job_id = j.id
        where j.id = '${set.job_id}';`);
    expect(row()).toBe(
      `done true 2026-03-01 10000.5 ${mechanic.id} true | ${tasks.oil} 2026-03-01 10000.5 true | 1`,
    );
    await ok(
      setLastDone(
        shop.members.owner.db,
        shop.id,
        unit,
        tasks.oil,
        "2026-02-28",
        9999.9,
      ),
    );
    expect(row()).toBe(
      `done true 2026-02-28 9999.9 ${mechanic.id} true | ${tasks.oil} 2026-02-28 9999.9 true | 1`,
    );
  });

  it("setting, replacing and removing are each in the audit log, for the job and for its task row, with who did it", async () => {
    const unit = await vehicle();
    const mechanic = shop.members.mechanic;
    const set = await ok(
      setLastDone(mechanic.db, shop.id, unit, tasks.oil, "2026-03-01", 10000),
    );
    const taskRow = sqlValue(
      `select id from platform.maintenance_job_tasks where job_id = '${set.job_id}';`,
    );
    await ok(
      setLastDone(mechanic.db, shop.id, unit, tasks.oil, "2026-03-02", 10001),
    );
    await ok(setLastDone(mechanic.db, shop.id, unit, tasks.oil, null, null));
    const trail = async (entity: string, id: string) => {
      const { data, error } = await shop.members.owner.db
        .from("audit_events")
        .select("action, actor")
        .eq("entity", entity)
        .eq("entity_id", id)
        .order("id");
      expect(error).toBeNull();
      return data!.map((e) => `${e.action} ${e.actor === mechanic.id}`);
    };
    expect(await trail("maintenance_jobs", set.job_id as string)).toEqual([
      "insert true",
      "update true",
      "delete true",
    ]);
    expect(await trail("maintenance_job_tasks", taskRow)).toEqual([
      "insert true",
      "update true",
      "delete true",
    ]);
  });

  it("an entry per task: setting the belt leaves the oil's as it is", async () => {
    const unit = await vehicle();
    await ok(setLastDone(service, shop.id, unit, tasks.oil, "2026-03-01", 100));
    await ok(
      setLastDone(service, shop.id, unit, tasks.belt, "2026-03-02", 200),
    );
    expect(history(unit).sort()).toEqual(
      [
        `${tasks.oil} 2026-03-01 100.0`,
        `${tasks.belt} 2026-03-02 200.0`,
      ].sort(),
    );
    expect(
      await ok(setLastDone(service, shop.id, unit, tasks.belt, null, null)),
    ).toEqual({ ok: true, removed: true });
    expect(history(unit)).toEqual([`${tasks.oil} 2026-03-01 100.0`]);
  });

  it("removing with nothing to remove answers removed: false and writes nothing", async () => {
    const unit = await vehicle();
    const before = careCounts(shop.id);
    for (const db of [service, shop.members.mechanic.db]) {
      expect(
        await ok(setLastDone(db, shop.id, unit, tasks.belt, null, null)),
      ).toEqual({ ok: true, removed: false });
    }
    expect(careCounts(shop.id)).toBe(before);
  });

  it("it writes no reading and changes nothing on the vehicle", async () => {
    const unit = await vehicle();
    const unitRow = () =>
      sqlValue(
        `select md5(u::text) || ' ' || (select count(*) from platform.odometer_readings r where r.unit_id = u.id) from platform.units u where u.id = '${unit}';`,
      );
    const before = unitRow();
    await ok(setLastDone(service, shop.id, unit, tasks.oil, "2026-03-01", 5));
    await ok(setLastDone(service, shop.id, unit, tasks.oil, "2026-03-02", 6));
    await ok(setLastDone(service, shop.id, unit, tasks.oil, null, null));
    expect(unitRow()).toBe(before);
  });

  it.each(["sold", "retired", "lost"])(
    "a %s vehicle still takes an entry",
    async (status) => {
      const unit = await vehicle();
      const changed = await shop.members.owner.db
        .from("units")
        .update({ status })
        .eq("id", unit)
        .select("id");
      expect(changed.error).toBeNull();
      expect(changed.data).toHaveLength(1);
      await ok(
        setLastDone(service, shop.id, unit, tasks.oil, "2026-03-01", 10000),
      );
      expect(history(unit)).toEqual([`${tasks.oil} 2026-03-01 10000.0`]);
    },
  );
});

describe("set_last_done: each refusal, alone", () => {
  let unit: string;
  const set = (
    args: Partial<{
      tenant: string;
      unit: string | null;
      task: string | null;
      on: string | null;
      km: number | null;
      aboveOk: boolean | null;
    }>,
  ) =>
    setLastDone(
      service,
      args.tenant ?? shop.id,
      args.unit === undefined ? unit : args.unit,
      args.task === undefined ? tasks.oil : args.task,
      args.on === undefined ? "2026-03-01" : args.on,
      args.km === undefined ? 10000 : args.km,
      args.aboveOk,
    );

  beforeAll(async () => {
    unit = await vehicle();
  });

  it("every other input valid is taken (the baseline of this block)", async () => {
    await ok(set({}));
    await ok(set({ on: null, km: null }));
  });

  it.each([
    ["no vehicle", { unit: null }],
    ["no task", { task: null }],
    ["a day and no km", { km: null }],
    ["a km and no day", { on: null }],
    ["a km below 0", { km: -0.1 }],
    ["a km of 100,000,000", { km: 100_000_000 }],
    ["a km with two decimals", { km: 10000.05 }],
  ])("%s: invalid_request (22023)", async (_what, args) => {
    const before = careCounts(shop.id);
    await refused(set(args), "invalid_request", "22023");
    expect(careCounts(shop.id)).toBe(before);
  });

  it.each([
    ["a year typed as 26", "0026-12-01"],
    ["a BC date", "0044-03-15 BC"],
    ["-infinity", "-infinity"],
    ["infinity", "infinity"],
    ["the last day of 1999", "1999-12-31"],
  ])(
    "a day the read can't use, %s: invalid_request (22023), before any row is read, and nothing is written",
    async (_what, on) => {
      const mine = await vehicle();
      const before = careCounts(shop.id);
      await refused(set({ unit: mine, on }), "invalid_request", "22023");
      // A shape check: it comes before the vehicle is looked for.
      await refused(set({ unit: NO_SUCH, on }), "invalid_request", "22023");
      expect(careCounts(shop.id)).toBe(before);
      // The entry there is stays as it was.
      await ok(set({ unit: mine }));
      await refused(set({ unit: mine, on }), "invalid_request", "22023");
      expect(history(mine)).toEqual([`${tasks.oil} 2026-03-01 10000.0`]);
    },
  );

  it("the first day taken is 1 January 2000, and the read works with it", async () => {
    const mine = await vehicle();
    await ok(set({ unit: mine, on: "2000-01-01" }));
    expect(history(mine)).toEqual([`${tasks.oil} 2000-01-01 10000.0`]);
    await ok(
      saveSchedule(service, shop.id, {
        unit_id: mine,
        tasks: [{ task_id: tasks.oil, ...OIL }],
      }),
    );
    const [state] = serviceStatesFromBasis(
      await basisOf(service, shop.id, [mine]),
      new Date("2026-04-01T05:00:00Z"),
    );
    expect(state!.state).toMatchObject({ state: "overdue" });
  });

  it("the edges of a km that is taken: 0, one decimal, and 99,999,999.9 on a vehicle at that reading", async () => {
    await ok(set({ km: 0 }));
    await ok(set({ km: 10000.1 }));
    const far = await vehicle({ current_odometer_km: 99_999_999.9 });
    await ok(set({ unit: far, km: 99_999_999.9 }));
    expect(history(far)).toEqual([`${tasks.oil} 2026-03-01 99999999.9`]);
  });

  it("a vehicle that does not exist, and another shop's: unit_not_found (P0001)", async () => {
    await refused(set({ unit: NO_SUCH }), "unit_not_found", "P0001");
    await refused(set({ unit: otherUnit }), "unit_not_found", "P0001");
    expect(history(otherUnit)).toEqual([]);
  });

  it("removing an entry of a vehicle that does not exist, or another shop's, is unit_not_found too, never removed: false", async () => {
    for (const unit of [NO_SUCH, otherUnit]) {
      await refused(
        set({ unit, on: null, km: null }),
        "unit_not_found",
        "P0001",
      );
    }
  });

  it("a gear unit: not_a_vehicle (22023)", async () => {
    await refused(set({ unit: gear.unitIds[0]! }), "not_a_vehicle", "22023");
  });

  it("a task that does not exist, and another shop's: task_not_found (P0001)", async () => {
    await refused(set({ task: NO_SUCH }), "task_not_found", "P0001");
    await refused(set({ task: otherTasks.oil }), "task_not_found", "P0001");
  });

  it("an archived task: task_archived (P0001) when setting; its entry can still be removed", async () => {
    const mine = await vehicle();
    const added = await ok(saveTask(service, shop.id, { name: "Chain" }));
    const chain = added.task_id as string;
    await ok(set({ unit: mine, task: chain }));
    await ok(saveTask(service, shop.id, { id: chain, archived: true }));
    await refused(set({ unit: mine, task: chain }), "task_archived", "P0001");
    expect(history(mine)).toEqual([`${chain} 2026-03-01 10000.0`]);
    expect(
      await ok(set({ unit: mine, task: chain, on: null, km: null })),
    ).toEqual({ ok: true, removed: true });
  });

  it("a day after today at the vehicle's place: date_in_future (P0001, the code the fleet's other functions raise it under); today is taken", async () => {
    await ok(set({ on: dayAt("Asia/Bangkok") }));
    await refused(
      set({ on: dayAt("Asia/Bangkok", 1) }),
      "date_in_future",
      "P0001",
    );
    expect(history(unit)).toEqual([
      `${tasks.oil} ${dayAt("Asia/Bangkok")} 10000.0`,
    ]);
  });

  it("today is the vehicle's place's, not the shop's first place's or UTC's: 25 hours apart, the same call is taken at one place and refused at the other", async () => {
    const [ahead, behind] = await Promise.all([
      addPlace(shop, "Pacific/Kiritimati"),
      addPlace(shop, "Pacific/Pago_Pago"),
    ]);
    const [early, late] = await Promise.all([
      vehicle({ location_id: ahead }),
      vehicle({ location_id: behind }),
    ]);
    // Kiritimati's today is always a day or two after Pago Pago's.
    const today = dayAt("Pacific/Kiritimati");
    expect(today > dayAt("Pacific/Pago_Pago")).toBe(true);
    await ok(set({ unit: early, on: today }));
    await refused(set({ unit: late, on: today }), "date_in_future", "P0001");
    await ok(set({ unit: late, on: dayAt("Pacific/Pago_Pago") }));
  });

  it("a km above the vehicle's reading is answered above_odometer with the reading, and nothing is written, until the yes comes with it; the reading itself is taken", async () => {
    const mine = await vehicle({ current_odometer_km: 12700 });
    // Left out, no, and null: each asks.
    for (const aboveOk of [undefined, false, null]) {
      const { answer, error } = await set({ unit: mine, km: 12700.1, aboveOk });
      expect(error).toBeNull();
      expect(answer).toEqual({
        ok: false,
        reason: "above_odometer",
        current: 12700,
      });
      expect(history(mine)).toEqual([]);
    }
    await ok(set({ unit: mine, km: 12700 }));
    // With the yes it replaces the entry, and nothing else moves.
    const readings = () =>
      sqlValue(`select count(*) || ' ' || (select current_odometer_km from platform.units where id = '${mine}')
        from platform.odometer_readings where unit_id = '${mine}';`);
    const before = readings();
    expect(await ok(set({ unit: mine, km: 12700.1, aboveOk: true }))).toMatchObject({ replaced: true });
    expect(history(mine)).toEqual([`${tasks.oil} 2026-03-01 12700.1`]);
    await ok(set({ unit: mine, km: 99_999_999.9, aboveOk: true }));
    expect(history(mine)).toEqual([`${tasks.oil} 2026-03-01 99999999.9`]);
    expect(readings()).toBe(before);
  });

  it("the yes is about the reading alone: a bad km, a day to come and another shop's vehicle are refused with it too", async () => {
    await refused(set({ km: 100_000_000, aboveOk: true }), "invalid_request", "22023");
    await refused(set({ on: dayAt("Asia/Bangkok", 1), aboveOk: true }), "date_in_future", "P0001");
    await refused(set({ unit: otherUnit, aboveOk: true }), "unit_not_found", "P0001");
  });

  it("last done at 15,000 on a vehicle at 13,000, every 3,000 km: due at 18,000, and the km count once the vehicle is past 15,000", async () => {
    const mine = await vehicle({ current_odometer_km: 13_000 });
    await ok(set({ unit: mine, km: 15_000, aboveOk: true }));
    await ok(
      saveSchedule(service, shop.id, {
        unit_id: mine,
        tasks: [{ task_id: tasks.oil, enabled: true, every_km: 3000 }],
      }),
    );
    const state = async () =>
      serviceStatesFromBasis(await basisOf(service, shop.id, [mine]), new Date())[0]!.state;
    expect(await state()).toMatchObject({ state: "fine", dueKm: 18_000 });
    const drive = async (km: number) => {
      const { error } = await service.rpc("record_odometer", {
        p_tenant_id: shop.id, p_unit_id: mine, p_km: km,
      });
      if (error) throw new Error(error.message);
    };
    await drive(15_500);
    expect(await state()).toMatchObject({ state: "fine", kmLeft: 2_500 });
    await drive(18_000);
    expect(await state()).toMatchObject({ state: "due", kmLeft: 0 });
  });
});

describe("set_last_done: a twin on each state boundary", () => {
  // Oil every 3,000 km or 90 days, warnings 300 km and 7 days.
  let unit: string;
  const NOON = (day: string) => new Date(`${day}T05:00:00Z`);

  const stateWith = async (on: string, km: number, now: Date) => {
    await ok(setLastDone(service, shop.id, unit, tasks.oil, on, km));
    const [only, ...rest] = serviceStatesFromBasis(
      await basisOf(service, shop.id, [unit]),
      now,
    );
    expect(rest).toEqual([]);
    expect(only!.countedFrom).toEqual({ on, km, kind: "last_done" });
    return only!.state;
  };

  beforeAll(async () => {
    const model = await addModel(shop);
    unit = await addUnit(shop, model, { current_odometer_km: 12700 });
    await ok(
      saveSchedule(service, shop.id, {
        product_id: model,
        tasks: [{ task_id: tasks.oil, ...OIL, warn_km: 300, warn_days: 7 }],
      }),
    );
  });

  it.each([
    [12700, 10000, "due_soon", 300],
    [12700, 10000.1, "fine", 300.1],
    [13000, 10000, "due", 0],
    [13000, 10000.1, "due_soon", 0.1],
    [13000, 9999.9, "overdue", -0.1],
  ])(
    "by km, at %d km: last done at %d is %s (%d km left)",
    async (odometer, lastDone, state, left) => {
      const { data } = await service
        .from("units")
        .select("current_odometer_km")
        .eq("id", unit);
      if (data![0]!.current_odometer_km !== odometer)
        await reading(shop.id, unit, odometer);
      // 1 Apr 2026: 59 days to the 90, so the date says fine.
      const s = await stateWith("2026-03-01", lastDone, NOON("2026-04-01"));
      expect({ state: s.kmState, left: s.kmLeft, date: s.dateState }).toEqual({
        state,
        left,
        date: "fine",
      });
      expect(s.state).toBe(state);
    },
  );

  it.each([
    ["2026-05-23", "2026-03-01", "due_soon", 7],
    ["2026-05-23", "2026-03-02", "fine", 8],
    ["2026-05-30", "2026-03-01", "due", 0],
    ["2026-05-30", "2026-03-02", "due_soon", 1],
    ["2026-05-30", "2026-02-28", "overdue", -1],
  ])(
    "by date, on %s: last done on %s is %s (%d days left)",
    async (today, lastDone, state, left) => {
      // The km far off: last done at 12,600, the reading 12,700 or 13,000.
      const s = await stateWith(lastDone, 12600, NOON(today));
      expect({ state: s.dateState, left: s.daysLeft, km: s.kmState }).toEqual({
        state,
        left,
        km: "fine",
      });
      expect(s.state).toBe(state);
    },
  );
});

// --------------------------------------------------------- save_service_task
describe("save_service_task", () => {
  let mine: TestTenant;
  let myTasks: Record<TaskCode, string>;
  const order = () =>
    sqlValue(`
      select string_agg(coalesce(code, name) || case when archived_at is null then '' else ' (archived)' end,
        ', ' order by position)
        || ' | ' || string_agg(position::text, ',' order by position)
      from platform.service_tasks where tenant_id = '${mine.id}';`);
  const BUILT_IN =
    "oil, tyre_front, tyre_rear, brakes, belt, battery, gps_battery, smart_key_battery";

  beforeAll(async () => {
    mine = await createTenant("care-tasks", BANGKOK_SHOP);
    myTasks = await builtInTasks(mine);
  }, 120_000);

  afterAll(async () => {
    await deleteTenant(mine);
  });

  it("an owner adds a task: trimmed, last in the list, in use; a manager and the server add too", async () => {
    const added = await ok(
      saveTask(mine.members.owner.db, mine.id, { name: "  Chain  " }),
    );
    expect(added).toEqual({
      ok: true,
      task_id: expect.any(String),
      position: 9,
      archived: false,
    });
    await ok(saveTask(mine.members.manager.db, mine.id, { name: "Coolant" }));
    await ok(saveTask(service, mine.id, { name: "Air filter" }));
    expect(order()).toBe(
      `${BUILT_IN}, Chain, Coolant, Air filter | 1,2,3,4,5,6,7,8,9,10,11`,
    );
  });

  it("staff, a mechanic, a driver, a stranger and another shop's owner are answered not_allowed", async () => {
    const before = order();
    for (const { who, db } of [
      ...(["staff", "mechanic", "driver"] as const).map((role) => ({
        who: role as string,
        db: mine.members[role].db,
      })),
      { who: "a stranger", db: stranger.db },
      { who: "another shop's owner", db: other.members.owner.db },
    ]) {
      const { answer, error } = await saveTask(db, mine.id, { name: "Forged" });
      expect(error, who).toBeNull();
      expect(answer, who).toEqual({ ok: false, reason: "not_allowed" });
    }
    expect(order()).toBe(before);
  });

  it.each([
    ["not an object", ["Chain"]],
    ["a text", "Chain"],
    ["nothing", null],
    ["a key it does not know", { name: "Spark plug", colour: "red" }],
    ["an id that is no uuid", { id: "oil", archived: true }],
    ["an id that is a number", { id: 7, archived: true }],
    ["a name that is a number", { name: 7 }],
    ["a name of spaces", { name: "   " }],
    ["a name of 81 characters", { name: "x".repeat(81) }],
    ["archived as a text", { name: "Spark plug", archived: "yes" }],
    ["archived as a number", { name: "Spark plug", archived: 1 }],
    ["a position that is a text", { name: "Spark plug", position: "1" }],
    ["a position of 0", { name: "Spark plug", position: 0 }],
    ["a position of 1.5", { name: "Spark plug", position: 1.5 }],
    ["a position past 100,000", { name: "Spark plug", position: 100_001 }],
    ["a new task with no name", { position: 1 }],
    ["a new task born archived", { name: "Spark plug", archived: true }],
  ])("%s: invalid_request (22023), nothing written", async (_what, task) => {
    const before = order();
    await refused(saveTask(service, mine.id, task), "invalid_request", "22023");
    expect(order()).toBe(before);
  });

  it("a name of 80 characters is taken", async () => {
    const long = "y".repeat(80);
    const added = await ok(saveTask(service, mine.id, { name: long }));
    await ok(saveTask(service, mine.id, { id: added.task_id, archived: true }));
  });

  it("a task that does not exist, and another shop's: task_not_found (P0001)", async () => {
    await refused(
      saveTask(service, mine.id, { id: NO_SUCH, archived: true }),
      "task_not_found",
      "P0001",
    );
    await refused(
      saveTask(service, mine.id, { id: tasks.oil, archived: true }),
      "task_not_found",
      "P0001",
    );
    expect(
      sqlValue(
        `select archived_at is null from platform.service_tasks where id = '${tasks.oil}';`,
      ),
    ).toBe("t");
  });

  it("a built-in task takes no name: builtin_task (P0001)", async () => {
    await refused(
      saveTask(service, mine.id, { id: myTasks.oil, name: "Engine oil" }),
      "builtin_task",
      "P0001",
    );
  });

  it("a name another task in use has, whatever its case: name_taken (P0001), adding and renaming; its own name again is fine", async () => {
    await refused(
      saveTask(service, mine.id, { name: "chain" }),
      "name_taken",
      "P0001",
    );
    const { data } = await service
      .from("service_tasks")
      .select("id, name")
      .eq("tenant_id", mine.id)
      .in("name", ["Chain", "Coolant"]);
    const chain = data!.find((t) => t.name === "Chain")!.id;
    const coolant = data!.find((t) => t.name === "Coolant")!.id;
    await refused(
      saveTask(service, mine.id, { id: coolant, name: "CHAIN" }),
      "name_taken",
      "P0001",
    );
    await ok(saveTask(service, mine.id, { id: chain, name: "chain" }));
    await ok(saveTask(service, mine.id, { id: chain, name: "Chain" }));
  });

  it("an archived task frees its name; bringing it back while the name is taken again is name_taken", async () => {
    const first = await ok(saveTask(service, mine.id, { name: "Spark plug" }));
    expect(
      await ok(
        saveTask(service, mine.id, { id: first.task_id, archived: true }),
      ),
    ).toMatchObject({ archived: true });
    const second = await ok(saveTask(service, mine.id, { name: "spark plug" }));
    await refused(
      saveTask(service, mine.id, { id: first.task_id, archived: false }),
      "name_taken",
      "P0001",
    );
    await ok(
      saveTask(service, mine.id, { id: second.task_id, archived: true }),
    );
    expect(
      await ok(
        saveTask(service, mine.id, { id: first.task_id, archived: false }),
      ),
    ).toMatchObject({ archived: false });
  });

  it("a built-in task can be archived and brought back; archiving twice keeps the first time", async () => {
    const at = () =>
      sqlValue(
        `select coalesce(archived_at::text, 'in use') from platform.service_tasks where id = '${myTasks.gps_battery}';`,
      );
    await ok(
      saveTask(service, mine.id, { id: myTasks.gps_battery, archived: true }),
    );
    const first = at();
    expect(first).not.toBe("in use");
    await ok(
      saveTask(service, mine.id, { id: myTasks.gps_battery, archived: true }),
    );
    expect(at()).toBe(first);
    await ok(
      saveTask(service, mine.id, { id: myTasks.gps_battery, archived: false }),
    );
    expect(at()).toBe("in use");
  });

  it("a position moves the task there and numbers every task 1 to n again; past the end means last", async () => {
    const fresh = await createTenant("care-tasks-order", BANGKOK_SHOP);
    try {
      const theirs = await builtInTasks(fresh);
      const list = () =>
        sqlValue(`
          select string_agg(coalesce(code, name), ' ' order by position)
            || ' | ' || string_agg(position::text, ',' order by position)
          from platform.service_tasks where tenant_id = '${fresh.id}';`);
      expect(
        await ok(saveTask(service, fresh.id, { id: theirs.belt, position: 1 })),
      ).toMatchObject({ position: 1 });
      expect(list()).toBe(
        "belt oil tyre_front tyre_rear brakes battery gps_battery smart_key_battery | 1,2,3,4,5,6,7,8",
      );
      expect(
        await ok(
          saveTask(service, fresh.id, { id: theirs.belt, position: 99 }),
        ),
      ).toMatchObject({ position: 8 });
      expect(list()).toBe(
        "oil tyre_front tyre_rear brakes battery gps_battery smart_key_battery belt | 1,2,3,4,5,6,7,8",
      );
      expect(
        await ok(saveTask(service, fresh.id, { name: "Chain", position: 3 })),
      ).toMatchObject({ position: 3 });
      expect(list()).toBe(
        "oil tyre_front Chain tyre_rear brakes battery gps_battery smart_key_battery belt | 1,2,3,4,5,6,7,8,9",
      );
    } finally {
      await deleteTenant(fresh);
    }
  });

  it("each change is in the audit log with who made it", async () => {
    const owner = mine.members.owner;
    const added = await ok(saveTask(owner.db, mine.id, { name: "Audited" }));
    await ok(
      saveTask(owner.db, mine.id, { id: added.task_id, name: "Audited 2" }),
    );
    const { data, error } = await owner.db
      .from("audit_events")
      .select("action, actor, after")
      .eq("entity", "service_tasks")
      .eq("entity_id", added.task_id as string)
      .order("id");
    expect(error).toBeNull();
    expect(data!.map((e) => `${e.action} ${e.actor}`)).toEqual([
      `insert ${owner.id}`,
      `update ${owner.id}`,
    ]);
    expect(data![1]!.after).toEqual({ name: "Audited 2" });
  });
});

// ----------------------------------------------------- save_service_schedule
describe("save_service_schedule: who may, and what is stored", () => {
  it("an owner saves a product's rows as given: null stays null, 0 stays 0; a manager and the server save too", async () => {
    const model = await addModel(shop);
    const before = dbNow();
    expect(
      await ok(
        saveSchedule(shop.members.owner.db, shop.id, {
          product_id: model,
          tasks: [
            { task_id: tasks.oil, ...OIL, warn_km: 0, warn_days: null },
            {
              task_id: tasks.battery,
              enabled: true,
              every_months: 12,
              warn_days: 14,
            },
          ],
        }),
      ),
    ).toEqual({ ok: true, saved: 2, removed: 0 });
    const rows = await scheduleRows({ product_id: model });
    const of = (task: string) => rows.find((r) => r.task_id === task)!;
    expect(of(tasks.oil)).toMatchObject({
      product_id: model,
      unit_id: null,
      enabled: true,
      every_km: 3000,
      every_days: 90,
      every_months: null,
      warn_km: 0,
      warn_days: null,
    });
    expect(of(tasks.battery)).toMatchObject({
      every_km: null,
      every_days: null,
      every_months: 12,
      warn_km: null,
      warn_days: 14,
    });
    for (const row of rows) {
      expect(Date.parse(row.starts_at)).toBeGreaterThanOrEqual(
        Date.parse(before),
      );
      expect(Date.parse(row.starts_at)).toBeLessThanOrEqual(
        Date.parse(dbNow()),
      );
    }
    await ok(
      saveSchedule(shop.members.manager.db, shop.id, {
        product_id: model,
        tasks: [{ task_id: tasks.belt, enabled: true, every_km: 20000 }],
      }),
    );
    await ok(
      saveSchedule(service, shop.id, {
        product_id: model,
        tasks: [{ task_id: tasks.brakes, enabled: true, every_km: 8000 }],
      }),
    );
    expect(await scheduleRows({ product_id: model })).toHaveLength(4);
  });

  it("staff, a mechanic, a driver, a stranger and another shop's owner are answered not_allowed", async () => {
    const model = await addModel(shop);
    for (const { who, db } of others(careRoles("setup"))) {
      const { answer, error } = await saveSchedule(db, shop.id, {
        product_id: model,
        tasks: [{ task_id: tasks.oil, ...OIL }],
      });
      expect(error, who).toBeNull();
      expect(answer, who).toEqual({ ok: false, reason: "not_allowed" });
    }
    expect(await scheduleRows({ product_id: model })).toEqual([]);
  });

  it("a row that is off needs no interval: on a vehicle it means not for this vehicle", async () => {
    const unit = await vehicle();
    await ok(
      saveSchedule(service, shop.id, {
        unit_id: unit,
        tasks: [{ task_id: tasks.belt, enabled: false }],
      }),
    );
    expect(await scheduleRows({ unit_id: unit })).toMatchObject([
      { task_id: tasks.belt, enabled: false, every_km: null },
    ]);
  });

  it("removing a row gives it back; removing one that is not there removes nothing; a save and a removal go in one call", async () => {
    const model = await addModel(shop);
    await ok(
      saveSchedule(service, shop.id, {
        product_id: model,
        tasks: [{ task_id: tasks.oil, ...OIL }],
      }),
    );
    expect(
      await ok(
        saveSchedule(service, shop.id, {
          product_id: model,
          tasks: [
            { task_id: tasks.oil, remove: true },
            { task_id: tasks.belt, remove: true },
            { task_id: tasks.brakes, enabled: true, every_km: 8000 },
          ],
        }),
      ),
    ).toEqual({ ok: true, saved: 1, removed: 1 });
    expect(
      (await scheduleRows({ product_id: model })).map((r) => r.task_id),
    ).toEqual([tasks.brakes]);
  });

  it("each save is in the audit log with who made it", async () => {
    const model = await addModel(shop);
    const owner = shop.members.owner;
    await ok(
      saveSchedule(owner.db, shop.id, {
        product_id: model,
        tasks: [{ task_id: tasks.oil, ...OIL }],
      }),
    );
    const [row] = await scheduleRows({ product_id: model });
    await ok(
      saveSchedule(owner.db, shop.id, {
        product_id: model,
        tasks: [{ task_id: tasks.oil, ...OIL, every_km: 2500 }],
      }),
    );
    const { data } = await owner.db
      .from("audit_events")
      .select("action, actor, after")
      .eq("entity", "service_schedules")
      .eq("entity_id", row!.id)
      .order("id");
    expect(data!.map((e) => `${e.action} ${e.actor}`)).toEqual([
      `insert ${owner.id}`,
      `update ${owner.id}`,
    ]);
    expect(data![1]!.after).toEqual({ every_km: 2500 });
  });
});

describe("save_service_schedule: each refusal, alone", () => {
  let model: string;
  const one = (row: object) => ({
    product_id: model,
    tasks: [{ task_id: tasks.oil, ...OIL, ...row }],
  });

  beforeAll(async () => {
    model = await addModel(shop);
  });

  it("every other input valid is saved (the baseline of this block)", async () => {
    await ok(saveSchedule(service, shop.id, one({})));
    await ok(saveSchedule(service, shop.id, one({ remove: true })));
  });

  it.each([
    ["not an object", () => [one({})]],
    ["nothing", () => null],
    ["a key it does not know", () => ({ ...one({}), note: "x" })],
    ["no target", () => ({ tasks: one({}).tasks })],
    ["a product and a vehicle", () => ({ ...one({}), unit_id: NO_SUCH })],
    ["a product id that is no uuid", () => ({ ...one({}), product_id: "all" })],
    ["no tasks", () => ({ product_id: model })],
    ["tasks that are no list", () => ({ product_id: model, tasks: {} })],
    ["an empty list", () => ({ product_id: model, tasks: [] })],
    [
      "51 rows",
      () => ({
        product_id: model,
        tasks: Array.from({ length: 51 }, (_, n) => ({
          task_id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
          remove: true,
        })),
      }),
    ],
    ["a row that is no object", () => ({ product_id: model, tasks: ["oil"] })],
    ["a row key it does not know", () => one({ every_weeks: 2 })],
    ["a row with no task", () => ({ product_id: model, tasks: [{ ...OIL }] })],
    ["a task id that is no uuid", () => one({ task_id: "oil" })],
    [
      "a task twice",
      () => ({
        product_id: model,
        tasks: [...one({}).tasks, ...one({}).tasks],
      }),
    ],
    ["enabled as a text", () => one({ enabled: "true" })],
    ["enabled as a number", () => one({ enabled: 1 })],
    ["enabled left out", () => one({ enabled: undefined })],
    ["remove as a text", () => one({ remove: "yes" })],
    ["every_km as a text", () => one({ every_km: "3000" })],
    ["every_km of 0", () => one({ every_km: 0 })],
    ["every_km with two decimals", () => one({ every_km: 0.05 })],
    ["every_km past 9,999,999.9", () => one({ every_km: 10_000_000 })],
    ["every_days of 0", () => one({ every_days: 0 })],
    ["every_days of 1.5", () => one({ every_days: 1.5 })],
    ["every_days of 3,661", () => one({ every_days: 3661 })],
    ["every_days as true", () => one({ every_days: true })],
    ["every_months of 0", () => one({ every_days: null, every_months: 0 })],
    ["every_months of 121", () => one({ every_days: null, every_months: 121 })],
    ["days and months together", () => one({ every_months: 3 })],
    ["warn_km below 0", () => one({ warn_km: -0.1 })],
    ["warn_km with two decimals", () => one({ warn_km: 0.05 })],
    ["warn_days below 0", () => one({ warn_days: -1 })],
    ["warn_days of 1.5", () => one({ warn_days: 1.5 })],
    ["warn_days of 3,661", () => one({ warn_days: 3661 })],
    ["warn_days as a text", () => one({ warn_days: "7" })],
    [
      "a row that is on with no interval",
      () => one({ every_km: null, every_days: null }),
    ],
  ])("%s: invalid_request (22023), nothing written", async (_what, make) => {
    await refused(
      saveSchedule(service, shop.id, make()),
      "invalid_request",
      "22023",
    );
    expect(await scheduleRows({ product_id: model })).toEqual([]);
  });

  it("the edges that are taken: 0.1 km, 1 and 3,660 days, 1 and 120 months, warnings of 0, exactly 50 rows", async () => {
    for (const row of [
      { every_km: 0.1, every_days: 1, warn_km: 0, warn_days: 0 },
      {
        every_km: 9_999_999.9,
        every_days: 3660,
        warn_km: 9_999_999.9,
        warn_days: 3660,
      },
      { every_km: null, every_days: null, every_months: 1 },
      { every_km: null, every_days: null, every_months: 120 },
    ]) {
      await ok(saveSchedule(service, shop.id, one(row)));
    }
    // 50 rows pass the shape; 49 of them name no task of the shop.
    await refused(
      saveSchedule(service, shop.id, {
        product_id: model,
        tasks: [
          { task_id: tasks.oil, remove: true },
          ...Array.from({ length: 49 }, (_, n) => ({
            task_id: `00000000-0000-4000-9000-${String(n).padStart(12, "0")}`,
            remove: true,
          })),
        ],
      }),
      "task_not_found",
      "P0001",
    );
    await ok(saveSchedule(service, shop.id, one({ remove: true })));
  });

  it("a product that does not exist, and another shop's: product_not_found (P0001)", async () => {
    for (const product_id of [NO_SUCH, otherModelId]) {
      await refused(
        saveSchedule(service, shop.id, { ...one({}), product_id }),
        "product_not_found",
        "P0001",
      );
    }
    expect(await scheduleRows({ product_id: otherModelId })).toEqual([]);
  });

  it("a vehicle that does not exist, and another shop's: unit_not_found (P0001)", async () => {
    for (const unit_id of [NO_SUCH, otherUnit]) {
      await refused(
        saveSchedule(service, shop.id, { unit_id, tasks: one({}).tasks }),
        "unit_not_found",
        "P0001",
      );
    }
    expect(await scheduleRows({ unit_id: otherUnit })).toEqual([]);
  });

  it("a gear product and a gear unit: not_a_vehicle (22023)", async () => {
    await refused(
      saveSchedule(service, shop.id, {
        ...one({}),
        product_id: gear.productId,
      }),
      "not_a_vehicle",
      "22023",
    );
    await refused(
      saveSchedule(service, shop.id, {
        unit_id: gear.unitIds[0],
        tasks: one({}).tasks,
      }),
      "not_a_vehicle",
      "22023",
    );
  });

  it("the target is judged before the tasks: a missing product, a missing vehicle and gear are each named even when a task does not exist either", async () => {
    const tasksGone = [{ task_id: NO_SUCH, ...OIL }];
    await refused(
      saveSchedule(service, shop.id, { product_id: NO_SUCH, tasks: tasksGone }),
      "product_not_found",
      "P0001",
    );
    await refused(
      saveSchedule(service, shop.id, { unit_id: NO_SUCH, tasks: tasksGone }),
      "unit_not_found",
      "P0001",
    );
    await refused(
      saveSchedule(service, shop.id, {
        product_id: gear.productId,
        tasks: tasksGone,
      }),
      "not_a_vehicle",
      "22023",
    );
    await refused(
      saveSchedule(service, shop.id, {
        unit_id: gear.unitIds[0],
        tasks: tasksGone,
      }),
      "not_a_vehicle",
      "22023",
    );
  });

  it("a task that does not exist, and another shop's: task_not_found (P0001), for a removal too", async () => {
    for (const task_id of [NO_SUCH, otherTasks.oil]) {
      await refused(
        saveSchedule(service, shop.id, one({ task_id })),
        "task_not_found",
        "P0001",
      );
      await refused(
        saveSchedule(service, shop.id, {
          product_id: model,
          tasks: [{ task_id, remove: true }],
        }),
        "task_not_found",
        "P0001",
      );
    }
  });

  it("an archived task: task_archived (P0001) for a row to save; its row can still be removed", async () => {
    const added = await ok(saveTask(service, shop.id, { name: "Coolant" }));
    const coolant = added.task_id as string;
    await ok(saveSchedule(service, shop.id, one({ task_id: coolant })));
    await ok(saveTask(service, shop.id, { id: coolant, archived: true }));
    await refused(
      saveSchedule(service, shop.id, one({ task_id: coolant })),
      "task_archived",
      "P0001",
    );
    expect(
      await ok(
        saveSchedule(service, shop.id, {
          product_id: model,
          tasks: [{ task_id: coolant, remove: true }],
        }),
      ),
    ).toEqual({ ok: true, saved: 0, removed: 1 });
  });
});

describe("save_service_schedule: when a row starts counting", () => {
  const startOf = async (
    target: { product_id: string } | { unit_id: string },
  ) =>
    (await scheduleRows(target)).find((r) => r.task_id === tasks.oil)!
      .starts_at;
  const save = (target: object, row: object) =>
    ok(
      saveSchedule(service, shop.id, {
        ...target,
        tasks: [{ task_id: tasks.oil, ...row }],
      }),
    );

  it("a changed value keeps the start: oil from 3,000 to 2,500 km, 90 to 60 days, a warning changed", async () => {
    const target = { product_id: await addModel(shop) };
    await save(target, OIL);
    const start = await startOf(target);
    await save(target, { ...OIL, every_km: 2500 });
    await save(target, { ...OIL, every_km: 2500, every_days: 60 });
    await save(target, { ...OIL, every_km: 2500, warn_km: 100, warn_days: 3 });
    expect(await startOf(target)).toBe(start);
  });

  it("days changed to months keeps the start; a limit taken away keeps it too", async () => {
    const target = { product_id: await addModel(shop) };
    await save(target, OIL);
    const start = await startOf(target);
    await save(target, { enabled: true, every_km: 3000, every_months: 3 });
    await save(target, { enabled: true, every_km: 3000 });
    expect(await startOf(target)).toBe(start);
  });

  it("switched off and on again: the start is the moment it went back on", async () => {
    const target = { unit_id: await vehicle() };
    await save(target, OIL);
    const start = await startOf(target);
    await save(target, { ...OIL, enabled: false });
    expect(await startOf(target)).toBe(start);
    const before = dbNow();
    await save(target, OIL);
    const again = await startOf(target);
    expect(Date.parse(again)).toBeGreaterThanOrEqual(Date.parse(before));
    expect(Date.parse(again)).toBeGreaterThan(Date.parse(start));
  });

  it("a days-only row that gains a km limit starts again", async () => {
    const target = { product_id: await addModel(shop) };
    await save(target, { enabled: true, every_days: 90 });
    const start = await startOf(target);
    const before = dbNow();
    await save(target, OIL);
    expect(Date.parse(await startOf(target))).toBeGreaterThanOrEqual(
      Date.parse(before),
    );
    expect(await startOf(target)).not.toBe(start);
  });

  it("a km-only row that gains a time limit starts again, in days or in months", async () => {
    for (const gained of [{ every_days: 180 }, { every_months: 6 }]) {
      const target = { product_id: await addModel(shop) };
      await save(target, { enabled: true, every_km: 3000 });
      const start = await startOf(target);
      const before = dbNow();
      await save(target, { enabled: true, every_km: 3000, ...gained });
      expect(
        Date.parse(await startOf(target)),
        JSON.stringify(gained),
      ).toBeGreaterThanOrEqual(Date.parse(before));
      expect(await startOf(target)).not.toBe(start);
    }
  });

  it("a row removed and saved again is a new row with a new start", async () => {
    const target = { product_id: await addModel(shop) };
    await save(target, OIL);
    const [first] = await scheduleRows(target);
    await save(target, { remove: true });
    const before = dbNow();
    await save(target, OIL);
    const [second] = await scheduleRows(target);
    expect(second!.id).not.toBe(first!.id);
    expect(Date.parse(second!.starts_at)).toBeGreaterThanOrEqual(
      Date.parse(before),
    );
  });

  it("a vehicle's own new row takes its product row's start for that task; with no product row, now", async () => {
    const model = await addModel(shop);
    const unit = await addUnit(shop, model);
    await save({ product_id: model }, OIL);
    const productStart = await startOf({ product_id: model });
    await save({ unit_id: unit }, { ...OIL, every_km: 2000 });
    expect(await startOf({ unit_id: unit })).toBe(productStart);
    const before = dbNow();
    await ok(
      saveSchedule(service, shop.id, {
        unit_id: unit,
        tasks: [{ task_id: tasks.belt, enabled: true, every_km: 20000 }],
      }),
    );
    const belt = (await scheduleRows({ unit_id: unit })).find(
      (r) => r.task_id === tasks.belt,
    )!;
    expect(Date.parse(belt.starts_at)).toBeGreaterThanOrEqual(
      Date.parse(before),
    );
  });

  /** A product row saved, then a vehicle's own first row: both starts. */
  const ownAfter = async (productRows: object[], ownRow: object) => {
    const model = await addModel(shop);
    const unit = await addUnit(shop, model);
    for (const row of productRows) await save({ product_id: model }, row);
    const productStart = await startOf({ product_id: model });
    const before = dbNow();
    await save({ unit_id: unit }, ownRow);
    return { productStart, before, start: await startOf({ unit_id: unit }) };
  };

  it("a vehicle's own new row starts now when its product row is switched off", async () => {
    const { productStart, before, start } = await ownAfter(
      [OIL, { ...OIL, enabled: false }],
      OIL,
    );
    expect(start).not.toBe(productStart);
    expect(Date.parse(start)).toBeGreaterThanOrEqual(Date.parse(before));
  });

  it.each([
    [
      "km, on a product row with days only",
      { enabled: true, every_days: 90 },
      OIL,
    ],
    [
      "days, on a product row with km only",
      { enabled: true, every_km: 3000 },
      OIL,
    ],
    [
      "months, on a product row with km only",
      { enabled: true, every_km: 3000 },
      { enabled: true, every_months: 3 },
    ],
  ])(
    "a vehicle's own new row starts now when it adds a kind of limit its product row lacks: %s",
    async (_what, productRow, ownRow) => {
      const { productStart, before, start } = await ownAfter(
        [productRow],
        ownRow,
      );
      expect(start).not.toBe(productStart);
      expect(Date.parse(start)).toBeGreaterThanOrEqual(Date.parse(before));
    },
  );

  it.each([
    ["km only, on km and days", OIL, { enabled: true, every_km: 3000 }],
    ["days only, on km and days", OIL, { enabled: true, every_days: 90 }],
    [
      "km and months, on km and days (both are time)",
      OIL,
      { enabled: true, every_km: 3000, every_months: 3 },
    ],
    [
      "days, on months",
      { enabled: true, every_months: 3 },
      { enabled: true, every_days: 90 },
    ],
  ])(
    "a vehicle's own new row keeps its product row's start when that row is on and has every kind of limit it has: %s",
    async (_what, productRow, ownRow) => {
      const { productStart, start } = await ownAfter([productRow], ownRow);
      expect(start).toBe(productStart);
    },
  );
});

// -------------------------------------------------- save_fleet_care_settings
describe("save_fleet_care_settings", () => {
  const settings = async (tenant = shop) => {
    const { data } = await service
      .from("tenants")
      .select("track_maintenance_costs, service_warn_km, service_warn_days")
      .eq("id", tenant.id);
    return data![0]!;
  };
  const DEFAULTS = {
    track_maintenance_costs: false,
    service_warn_km: 300,
    service_warn_days: 7,
  };

  it("an owner saves all three and is answered what is stored; a manager and the server save one and the others stay", async () => {
    expect(
      await ok(
        saveSettings(shop.members.owner.db, shop.id, {
          track_maintenance_costs: false,
          service_warn_km: 250.5,
          service_warn_days: 10,
        }),
      ),
    ).toEqual({
      ok: true,
      track_maintenance_costs: false,
      service_warn_km: 250.5,
      service_warn_days: 10,
    });
    await ok(
      saveSettings(shop.members.manager.db, shop.id, { service_warn_days: 0 }),
    );
    await ok(saveSettings(service, shop.id, { service_warn_km: 0 }));
    expect(await settings()).toEqual({
      track_maintenance_costs: false,
      service_warn_km: 0,
      service_warn_days: 0,
    });
    expect(await ok(saveSettings(service, shop.id, {}))).toEqual({
      ok: true,
      track_maintenance_costs: false,
      service_warn_km: 0,
      service_warn_days: 0,
    });
    await ok(saveSettings(service, shop.id, DEFAULTS));
    expect(await settings(other)).toEqual(DEFAULTS);
  });

  it("staff, a mechanic, a driver, a stranger and another shop's owner are answered not_allowed", async () => {
    const before = await settings();
    for (const { who, db } of others(careRoles("setup"))) {
      const { answer, error } = await saveSettings(db, shop.id, {
        service_warn_days: 1,
      });
      expect(error, who).toBeNull();
      expect(answer, who).toEqual({ ok: false, reason: "not_allowed" });
    }
    expect(await settings()).toEqual(before);
  });

  it.each([
    ["not an object", [1]],
    ["nothing", null],
    ["a key it does not know", { staff_can_see_job_costs: true }],
    ["costs as a text", { track_maintenance_costs: "no" }],
    ["costs as a number", { track_maintenance_costs: 0 }],
    ["costs as null", { track_maintenance_costs: null }],
    ["warn km as a text", { service_warn_km: "300" }],
    ["warn km as null", { service_warn_km: null }],
    ["warn km below 0", { service_warn_km: -0.1 }],
    ["warn km with two decimals", { service_warn_km: 0.05 }],
    ["warn km past 9,999,999.9", { service_warn_km: 10_000_000 }],
    ["warn days as true", { service_warn_days: true }],
    ["warn days below 0", { service_warn_days: -1 }],
    ["warn days of 1.5", { service_warn_days: 1.5 }],
    ["warn days of 3,661", { service_warn_days: 3661 }],
  ])("%s: invalid_request (22023), nothing written", async (_what, change) => {
    const before = await settings();
    await refused(
      saveSettings(service, shop.id, change),
      "invalid_request",
      "22023",
    );
    expect(await settings()).toEqual(before);
  });

  it("the edges that are taken: 9,999,999.9 km and 3,660 days", async () => {
    await ok(
      saveSettings(service, shop.id, {
        service_warn_km: 9_999_999.9,
        service_warn_days: 3660,
      }),
    );
    await ok(saveSettings(service, shop.id, DEFAULTS));
  });

  it("a shop that does not exist, asked by the server: tenant_not_found (P0001)", async () => {
    await refused(
      saveSettings(service, NO_SUCH, { service_warn_days: 1 }),
      "tenant_not_found",
      "P0001",
    );
  });

  it("a change is in the audit log with who made it, and only what changed", async () => {
    const owner = shop.members.owner;
    await ok(saveSettings(owner.db, shop.id, { service_warn_days: 9 }));
    const { data } = await owner.db
      .from("audit_events")
      .select("action, actor, before, after")
      .eq("entity", "tenants")
      .order("id", { ascending: false })
      .limit(1);
    expect(data).toEqual([
      {
        action: "update",
        actor: owner.id,
        before: { service_warn_days: 7 },
        after: { service_warn_days: 9 },
      },
    ]);
    await ok(saveSettings(service, shop.id, DEFAULTS));
  });
});
