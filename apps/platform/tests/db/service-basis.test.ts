/**
 * Fleet care 4: platform.service_basis(), the read behind "what is due"
 * (migration 20270101001200_platform_fleet_care_schedules; issue 337).
 *
 * The database gives the inputs and works out no state: the effective
 * schedule of every vehicle and task, and what each counts from.
 * serviceStatesFromBasis() (apps/platform/lib/service-basis.ts) feeds them
 * to serviceState() in @mango/core. The first block proves the two together
 * give every one of the 25 shared cases (service-state.cases.ts), each on a
 * vehicle of its own, through the real functions.
 *
 * Its own shops and vehicles. The shared cases are dated 2035; their
 * counted-from rows are written as the database's owner, because
 * set_last_done() rightly refuses a day that has not come. Everything else
 * uses past days of 2026 and the clock. One rental is written by hand on
 * 1 to 3 Feb 2037.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  SERVICE_STATE_CASES,
  type ServiceStateCase,
} from "@mango/core/service-state.cases";
import {
  serviceStatesFromBasis,
  type ServiceBasis,
  type ServiceTaskState,
} from "@/lib/service-basis";
import {
  anonClient,
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  orderWithRental,
  sqlValue,
  type TestTenant,
  type TestUser,
} from "./helpers";
import {
  addGear,
  addModel,
  addPlace,
  addUnit,
  asOwner,
  BANGKOK_SHOP,
  basis,
  basisOf,
  builtInTasks,
  dayAt,
  dbNow,
  history,
  NO_SUCH,
  ok,
  ownerLastDone,
  reading,
  saveSchedule,
  saveSettings,
  saveTask,
  service,
  setLastDone,
  type TaskCode,
} from "./fleet-care";

let shop: TestTenant;
let other: TestTenant;
let stranger: TestUser;
let tasks: Record<TaskCode, string>;
let otherTasks: Record<TaskCode, string>;
let places: Record<string, string>;

const OIL = { enabled: true, every_km: 3000, every_days: 90 };
const template = (productId: string, rows: object[] = [{}]) =>
  ok(
    saveSchedule(service, shop.id, {
      product_id: productId,
      tasks: rows.map((row) => ({ task_id: tasks.oil, ...OIL, ...row })),
    }),
  );
const own = (unitId: string, rows: object[]) =>
  ok(
    saveSchedule(service, shop.id, {
      unit_id: unitId,
      tasks: rows.map((row) => ({ task_id: tasks.oil, ...row })),
    }),
  );

/** The basis of some vehicles, as the server. */
const of = (...unitIds: string[]) => basisOf(service, shop.id, unitIds);
/** One vehicle's entry in it. */
const unitIn = (b: ServiceBasis, unitId: string) =>
  b.units.find((u) => u.unit_id === unitId);
/** One vehicle's one task: what it counts from. */
async function countedFrom(unitId: string) {
  const b = await of(unitId);
  expect(b.units).toHaveLength(1);
  expect(b.units[0]!.tasks).toHaveLength(1);
  return b.units[0]!.tasks[0]!.counted_from;
}

/** In the cases file's own words. */
const inWords = ({ state: s }: ServiceTaskState) => ({
  state: s.state,
  decided_by: s.decidedBy,
  today: s.today,
  due_on: s.dueOn,
  due_km: s.dueKm,
  km_used: s.kmUsed,
  km_left: s.kmLeft,
  days_left: s.daysLeft,
  km_state: s.kmState,
  date_state: s.dateState,
});

beforeAll(async () => {
  [shop, other, stranger] = await Promise.all([
    createTenant("care-basis", BANGKOK_SHOP),
    createTenant("care-basis-b", BANGKOK_SHOP),
    createUser("care-basis-stranger"),
  ]);
  [tasks, otherTasks] = await Promise.all([
    builtInTasks(shop),
    builtInTasks(other),
  ]);
  places = {
    "Asia/Bangkok": shop.locationId,
    "America/New_York": await addPlace(shop, "America/New_York"),
  };
  // No default warning, so a case with none of its own is never due soon.
  await ok(
    saveSettings(service, shop.id, {
      service_warn_km: 0,
      service_warn_days: 0,
    }),
  );
}, 120_000);

afterAll(async () => {
  await Promise.all([
    deleteTenant(shop),
    deleteTenant(other),
    deleteUser(stranger),
  ]);
});

describe("serviceState() fed from service_basis(): the 25 shared cases, each on a vehicle of its own", () => {
  let caseModel: string;

  beforeAll(async () => {
    caseModel = await addModel(shop);
  });

  it("the shop's defaults are 0 and 0 here, so a row with no warning stays one with none", async () => {
    const b = await basisOf(service, shop.id, []);
    expect(b.defaults).toEqual({ warn_km: 0, warn_days: 0 });
  });

  it.each(SERVICE_STATE_CASES.map((c) => [c.what, c] as const))(
    "%s",
    async (_what, c: ServiceStateCase) => {
      expect(places[c.time_zone], c.time_zone).toBeDefined();
      const unit = await addUnit(shop, caseModel, {
        location_id: places[c.time_zone],
      });
      // The reading, through the one writer.
      if (c.current_km > 0) await reading(shop.id, unit, c.current_km);
      // The schedule, through its function, with the case's values as they
      // are (null stays null).
      await own(unit, [{ enabled: true, ...c.schedule }]);
      // A done job with the task, on the case's day (2035) at its km.
      ownerLastDone(
        shop.id,
        unit,
        tasks.oil,
        c.counted_from.on,
        c.counted_from.km,
        false,
      );

      const b = await basisOf(shop.members.owner.db, shop.id, [unit]);
      // a. The basis carries the case's inputs exactly.
      expect(b.defaults).toEqual({ warn_km: 0, warn_days: 0 });
      expect(b.units).toHaveLength(1);
      const entry = b.units[0]!;
      expect(entry.current_km).toBe(c.current_km);
      expect(b.locations[entry.location_id]).toEqual({
        time_zone: c.time_zone,
      });
      expect(entry.tasks).toHaveLength(1);
      expect(entry.tasks[0]!.counted_from).toEqual({
        ...c.counted_from,
        kind: "job",
      });
      expect(b.schedules[entry.tasks[0]!.schedule_id]).toEqual({
        task_id: tasks.oil,
        on: "unit",
        ...c.schedule,
      });
      // b. And serviceState() gives the case's answer from it.
      const states = serviceStatesFromBasis(b, new Date(c.now));
      expect(states).toHaveLength(1);
      expect(inWords(states[0]!)).toEqual(c.expected);
    },
  );

  it("the defaults themselves: the same vehicle with no warning of its own is due soon in a shop left at 300 km and 7 days", async () => {
    const model = await addModel(other);
    const unit = await addUnit(other, model, { current_odometer_km: 12700 });
    await ok(
      saveSchedule(service, other.id, {
        unit_id: unit,
        tasks: [{ task_id: otherTasks.oil, ...OIL }],
      }),
    );
    ownerLastDone(other.id, unit, otherTasks.oil, "2035-03-01", 10000, false);
    const b = await basisOf(service, other.id, [unit]);
    expect(b.defaults).toEqual({ warn_km: 300, warn_days: 7 });
    expect(b.schedules[b.units[0]!.tasks[0]!.schedule_id]).toMatchObject({
      warn_km: null,
      warn_days: null,
    });
    const [state] = serviceStatesFromBasis(b, new Date("2035-05-23T05:00:00Z"));
    expect(inWords(state!)).toMatchObject({
      state: "due_soon",
      decided_by: "both",
      km_left: 300,
      days_left: 7,
    });
    // The same inputs with the shop's defaults at 0 and 0: fine.
    b.defaults = { warn_km: 0, warn_days: 0 };
    const [none] = serviceStatesFromBasis(b, new Date("2035-05-23T05:00:00Z"));
    expect(none!.state.state).toBe("fine");
  });
});

describe("who may read it", () => {
  let unit: string;

  beforeAll(async () => {
    const model = await addModel(shop);
    unit = await addUnit(shop, model, { current_odometer_km: 100 });
    await template(model);
  });

  it.each(["owner", "manager", "staff", "mechanic"] as const)(
    "a %s reads the whole of it: the same answer as the server's",
    async (role) => {
      const [mine, servers] = await Promise.all([
        basisOf(shop.members[role].db, shop.id, [unit]),
        of(unit),
      ]);
      expect({ ...mine, as_of: "" }).toEqual({ ...servers, as_of: "" });
      expect(mine.units[0]!.tasks).toHaveLength(1);
    },
  );

  it("the server reads it", async () => {
    const b = await of(unit);
    expect(b.ok).toBe(true);
    expect(b.units.map((u) => u.unit_id)).toEqual([unit]);
  });

  it("a driver is answered not_allowed", async () => {
    const { answer, error } = await basis(shop.members.driver.db, shop.id);
    expect(error).toBeNull();
    expect(answer).toEqual({ ok: false, reason: "not_allowed" });
  });

  it("a signed-in person with no shop (a Moto Mangos customer) is answered not_allowed", async () => {
    const { answer, error } = await basis(stranger.db, shop.id, [unit]);
    expect(error).toBeNull();
    expect(answer).toEqual({ ok: false, reason: "not_allowed" });
  });

  it("another shop's owner, mechanic and driver are answered not_allowed", async () => {
    for (const role of ["owner", "mechanic", "driver"] as const) {
      const { answer, error } = await basis(other.members[role].db, shop.id, [
        unit,
      ]);
      expect(error, role).toBeNull();
      expect(answer, role).toEqual({ ok: false, reason: "not_allowed" });
    }
  });

  it("a signed-out visitor can't call it at all", async () => {
    const { answer, error } = await basis(anonClient(), shop.id);
    expect(answer).toBeNull();
    expect(error).not.toBeNull();
  });

  it("no shop, or a shop that does not exist: not_allowed, for the server too", async () => {
    for (const tenant of [null, NO_SUCH]) {
      for (const db of [service, shop.members.owner.db]) {
        const { answer, error } = await basis(db, tenant);
        expect(error).toBeNull();
        expect(answer).toEqual({ ok: false, reason: "not_allowed" });
      }
    }
  });

  it("another shop's vehicle in the list is simply absent, for a member and for the server; so is one that does not exist", async () => {
    const model = await addModel(other);
    const theirs = await addUnit(other, model);
    await ok(
      saveSchedule(service, other.id, {
        product_id: model,
        tasks: [{ task_id: otherTasks.oil, ...OIL }],
      }),
    );
    for (const db of [shop.members.owner.db, service]) {
      const b = await basisOf(db, shop.id, [unit, theirs, NO_SUCH]);
      expect(b.units.map((u) => u.unit_id)).toEqual([unit]);
      expect(JSON.stringify(b)).not.toContain(theirs);
      expect(JSON.stringify(b)).not.toContain(other.id);
      expect(JSON.stringify(b)).not.toContain(otherTasks.oil);
    }
    const none = await basisOf(shop.members.owner.db, shop.id, [theirs]);
    expect(none.units).toEqual([]);
    expect(none.schedules).toEqual({});
    expect(none.locations).toEqual({});
  });
});

describe("its shape", () => {
  it("the keys of the answer, of a vehicle and of a schedule; no customer and no money anywhere in it", async () => {
    const model = await addModel(shop);
    const unit = await addUnit(shop, model, { current_odometer_km: 1234.5 });
    await template(model, [{ warn_km: 250, warn_days: null }]);
    const before = dbNow();
    const b = await of(unit);
    expect(Object.keys(b).sort()).toEqual(
      [
        "as_of",
        "defaults",
        "locations",
        "ok",
        "schedules",
        "tasks",
        "units",
      ].sort(),
    );
    expect(Date.parse(b.as_of)).toBeGreaterThanOrEqual(
      Date.parse(before) - 1000,
    );
    expect(b.locations).toEqual({
      [shop.locationId]: { time_zone: "Asia/Bangkok" },
    });
    const entry = b.units[0]!;
    expect(entry).toEqual({
      unit_id: unit,
      product_id: model,
      location_id: shop.locationId,
      status: "active",
      current_km: 1234.5,
      out_until: null,
      tasks: [
        {
          schedule_id: expect.any(String),
          counted_from: {
            on: dayAt("Asia/Bangkok"),
            km: 1234.5,
            kind: "start",
          },
        },
      ],
    });
    expect(b.schedules).toEqual({
      [entry.tasks[0]!.schedule_id]: {
        task_id: tasks.oil,
        on: "product",
        every_km: 3000,
        every_days: 90,
        every_months: null,
        warn_km: 250,
        warn_days: null,
      },
    });
  });

  it("the tasks are the shop's tasks in use, each with its code or name and its position", async () => {
    const added = await ok(saveTask(service, shop.id, { name: "Chain" }));
    const gone = await ok(saveTask(service, shop.id, { name: "Old task" }));
    await ok(saveTask(service, shop.id, { id: gone.task_id, archived: true }));
    const b = await basisOf(service, shop.id, []);
    expect(b.tasks[tasks.oil]).toEqual({
      code: "oil",
      name: null,
      position: 1,
    });
    expect(b.tasks[added.task_id as string]).toEqual({
      code: null,
      name: "Chain",
      position: 9,
    });
    expect(b.tasks[gone.task_id as string]).toBeUndefined();
    expect(Object.keys(b.tasks)).toHaveLength(9);
    expect(b.units).toEqual([]);
  });

  it("vehicles come in id order, a vehicle's tasks in the tasks' order; with no list, every vehicle of the shop in use", async () => {
    const model = await addModel(shop);
    const units = await Promise.all([
      addUnit(shop, model),
      addUnit(shop, model),
      addUnit(shop, model),
    ]);
    await ok(
      saveSchedule(service, shop.id, {
        product_id: model,
        tasks: [
          { task_id: tasks.battery, enabled: true, every_months: 12 },
          { task_id: tasks.oil, ...OIL },
          { task_id: tasks.brakes, enabled: true, every_km: 8000 },
        ],
      }),
    );
    const b = await of(...units);
    expect(b.units.map((u) => u.unit_id)).toEqual([...units].sort());
    for (const u of b.units) {
      expect(u.tasks.map((t) => b.schedules[t.schedule_id]!.task_id)).toEqual([
        tasks.oil,
        tasks.brakes,
        tasks.battery,
      ]);
    }
    const all = await basisOf(service, shop.id);
    const inUse = sqlValue(
      `select count(*) from platform.units where tenant_id = '${shop.id}' and product_type = 'vehicle' and status in ('active', 'maintenance');`,
    );
    expect(all.units).toHaveLength(Number(inUse));
    expect(all.units.map((u) => u.unit_id)).toEqual(
      all.units.map((u) => u.unit_id).sort(),
    );
  });

  it("it is a read: stable, and it writes nothing", async () => {
    expect(
      sqlValue(
        `select provolatile from pg_proc where oid = 'platform.service_basis(uuid,uuid[])'::regprocedure;`,
      ),
    ).toBe("s");
  });
});

describe("the effective schedule: the vehicle's own row, else its product's", () => {
  let model: string;
  let plain: string;
  let special: string;
  const taskOf = (b: ServiceBasis, unitId: string) =>
    unitIn(b, unitId)!.tasks.map((t) => b.schedules[t.schedule_id]!);

  beforeAll(async () => {
    model = await addModel(shop);
    [plain, special] = await Promise.all([
      addUnit(shop, model),
      addUnit(shop, model),
    ]);
    await template(model, [{ warn_km: 300 }]);
  });

  it("a product's row is the template for every vehicle of it", async () => {
    const b = await of(plain, special);
    expect(taskOf(b, plain)).toEqual(taskOf(b, special));
    expect(taskOf(b, plain)).toMatchObject([
      { on: "product", every_km: 3000, every_days: 90, warn_km: 300 },
    ]);
    expect(Object.keys(b.schedules)).toHaveLength(1);
  });

  it("a vehicle's own row replaces the template's whole, for that vehicle only: nothing is merged", async () => {
    await own(special, [{ enabled: true, every_months: 6 }]);
    const b = await of(plain, special);
    expect(taskOf(b, special)).toEqual([
      {
        task_id: tasks.oil,
        on: "unit",
        every_km: null,
        every_days: null,
        every_months: 6,
        warn_km: null,
        warn_days: null,
      },
    ]);
    expect(taskOf(b, plain)).toMatchObject([{ on: "product", every_km: 3000 }]);
  });

  it("a vehicle's row that is off means not for this vehicle: no pair, and the vehicle is still listed", async () => {
    await own(special, [{ enabled: false }]);
    const b = await of(plain, special);
    expect(unitIn(b, special)).toMatchObject({ unit_id: special, tasks: [] });
    expect(taskOf(b, plain)).toHaveLength(1);
  });

  it("removing the vehicle's row returns it to the template", async () => {
    await own(special, [{ remove: true }]);
    const b = await of(plain, special);
    expect(taskOf(b, special)).toEqual(taskOf(b, plain));
  });

  it("a vehicle's row for a task its product has no row for counts by itself", async () => {
    await ok(
      saveSchedule(service, shop.id, {
        unit_id: special,
        tasks: [{ task_id: tasks.belt, enabled: true, every_km: 20000 }],
      }),
    );
    const b = await of(plain, special);
    expect(taskOf(b, special).map((s) => [s.task_id, s.on])).toEqual([
      [tasks.oil, "product"],
      [tasks.belt, "unit"],
    ]);
    expect(taskOf(b, plain).map((s) => s.task_id)).toEqual([tasks.oil]);
  });

  it("a product's row that is off gives no pair; a vehicle's own row that is on still does", async () => {
    await template(model, [{ enabled: false }]);
    await own(special, [{ enabled: true, every_km: 1000 }]);
    const b = await of(plain, special);
    expect(taskOf(b, plain)).toEqual([]);
    expect(taskOf(b, special).map((s) => [s.task_id, s.on])).toEqual([
      [tasks.oil, "unit"],
      [tasks.belt, "unit"],
    ]);
  });

  it("an archived task's rows are left out, and come back with the task", async () => {
    const added = await ok(saveTask(service, shop.id, { name: "Coolant" }));
    const coolant = added.task_id as string;
    const mine = await addUnit(shop, model);
    await ok(
      saveSchedule(service, shop.id, {
        unit_id: mine,
        tasks: [{ task_id: coolant, enabled: true, every_months: 24 }],
      }),
    );
    expect(taskOf(await of(mine), mine).map((s) => s.task_id)).toEqual([
      coolant,
    ]);
    await ok(saveTask(service, shop.id, { id: coolant, archived: true }));
    const archived = await of(mine);
    expect(unitIn(archived, mine)!.tasks).toEqual([]);
    expect(archived.tasks[coolant]).toBeUndefined();
    await ok(saveTask(service, shop.id, { id: coolant, archived: false }));
    expect(taskOf(await of(mine), mine).map((s) => s.task_id)).toEqual([
      coolant,
    ]);
  });
});

describe("which vehicles are in it", () => {
  let model: string;

  beforeAll(async () => {
    model = await addModel(shop);
    await template(model);
  });

  it.each(["sold", "retired", "lost"])(
    "a %s vehicle is absent; its schedule rows and its last-done entry stay",
    async (status) => {
      const unit = await addUnit(shop, model, { current_odometer_km: 500 });
      await own(unit, [{ enabled: true, every_km: 1000 }]);
      await ok(
        setLastDone(service, shop.id, unit, tasks.oil, "2026-03-01", 400),
      );
      expect((await of(unit)).units).toHaveLength(1);
      const changed = await shop.members.owner.db
        .from("units")
        .update({ status })
        .eq("id", unit)
        .select("id");
      expect(changed.error).toBeNull();
      expect((await of(unit)).units).toEqual([]);
      expect(history(unit)).toEqual([`${tasks.oil} 2026-03-01 400.0`]);
      expect(
        sqlValue(
          `select count(*) from platform.service_schedules where unit_id = '${unit}';`,
        ),
      ).toBe("1");
    },
  );

  it("a vehicle in maintenance is in it, as such", async () => {
    const unit = await addUnit(shop, model);
    const changed = await shop.members.owner.db
      .from("units")
      .update({ status: "maintenance" })
      .eq("id", unit)
      .select("id");
    expect(changed.error).toBeNull();
    expect(unitIn(await of(unit), unit)).toMatchObject({
      status: "maintenance",
      tasks: [expect.any(Object)],
    });
  });

  it("gear is never in it", async () => {
    const gear = await addGear(shop);
    expect((await of(...gear.unitIds)).units).toEqual([]);
    const all = await basisOf(service, shop.id);
    for (const id of gear.unitIds) expect(unitIn(all, id)).toBeUndefined();
  });

  it("a vehicle with no task for it is listed with none", async () => {
    const bare = await addUnit(shop, await addModel(shop));
    expect(unitIn(await of(bare), bare)).toMatchObject({
      unit_id: bare,
      tasks: [],
    });
  });

  it("a vehicle out on a rental carries when that rental ends; one that is not, nothing", async () => {
    const [out, home] = await Promise.all([
      addUnit(shop, model),
      addUnit(shop, model),
    ]);
    const starts = "2037-02-01T03:00:00Z";
    const ends = "2037-02-03T03:00:00Z";
    const { orderId, rentalId } = await orderWithRental(shop.id, {
      product_id: model,
      location_id: shop.locationId,
      starts_at: starts,
      ends_at: ends,
    });
    asOwner(`
      begin;
      set local session_replication_role = replica;
      with r as (
        insert into platform.reservations (
          tenant_id, booking_id, rental_id, product_id, product_type, location_id,
          starts_at, ends_at, block_period, quantity, channel, mode, state)
        values (
          '${shop.id}', '${orderId}', '${rentalId}', '${model}', 'vehicle',
          '${shop.locationId}', '${starts}', '${ends}',
          tstzrange('${starts}', '${ends}', '[)'), 1, 'walk_in', 'staff', 'out')
        returning id)
      insert into platform.unit_blocks (tenant_id, unit_id, kind, period, reservation_id)
      select '${shop.id}', '${out}', 'allocation', tstzrange('${starts}', '${ends}', '[)'), r.id
      from r;
      commit;`);
    const b = await of(out, home);
    expect(Date.parse(unitIn(b, out)!.out_until!)).toBe(Date.parse(ends));
    expect(unitIn(b, home)!.out_until).toBeNull();
    // Reserved and not yet out: nothing.
    asOwner(`
      begin;
      set local session_replication_role = replica;
      update platform.reservations set state = 'reserved' where rental_id = '${rentalId}';
      commit;`);
    expect(unitIn(await of(out), out)!.out_until).toBeNull();
  });
});

describe("what a task counts from", () => {
  let model: string;

  beforeAll(async () => {
    model = await addModel(shop);
    await template(model);
  });

  it("the newest done job with the task: by day, then by km; an open job and a void one don't count", async () => {
    const unit = await addUnit(shop, model, { current_odometer_km: 9000 });
    ownerLastDone(shop.id, unit, tasks.oil, "2026-01-10", 1000, false);
    ownerLastDone(shop.id, unit, tasks.oil, "2026-03-01", 3000, false);
    ownerLastDone(shop.id, unit, tasks.oil, "2026-03-01", 3500, false);
    ownerLastDone(shop.id, unit, tasks.oil, "2026-02-01", 8000, false);
    // The belt was done later still: another task.
    ownerLastDone(shop.id, unit, tasks.belt, "2026-06-01", 8500, false);
    asOwner(`
      with j as (
        insert into platform.maintenance_jobs (tenant_id, unit_id)
        values ('${shop.id}', '${unit}') returning id)
      insert into platform.maintenance_job_tasks (tenant_id, job_id, unit_id, task_id)
      select '${shop.id}', j.id, '${unit}', '${tasks.oil}' from j;
      with j as (
        insert into platform.maintenance_jobs (
          tenant_id, unit_id, status, done_on, closed_at, odometer_km)
        values ('${shop.id}', '${unit}', 'done', '2026-09-01', now(), 8900) returning id),
      t as (
        insert into platform.maintenance_job_tasks (tenant_id, job_id, unit_id, task_id)
        select '${shop.id}', j.id, '${unit}', '${tasks.oil}' from j returning job_id)
      select count(*) from t;
      update platform.maintenance_jobs
      set status = 'void', voided_by = '${shop.members.owner.id}'
      where unit_id = '${unit}' and done_on = '2026-09-01';`);
    expect(await countedFrom(unit)).toEqual({
      on: "2026-03-01",
      km: 3500,
      kind: "job",
    });
  });

  it("a last-done entry counts as a job does, and says what it is; the newer of the two wins", async () => {
    const unit = await addUnit(shop, model, { current_odometer_km: 9000 });
    await ok(
      setLastDone(service, shop.id, unit, tasks.oil, "2026-03-01", 3000),
    );
    expect(await countedFrom(unit)).toEqual({
      on: "2026-03-01",
      km: 3000,
      kind: "last_done",
    });
    ownerLastDone(shop.id, unit, tasks.oil, "2026-04-01", 4000, false);
    expect(await countedFrom(unit)).toMatchObject({ km: 4000, kind: "job" });
    await ok(
      setLastDone(service, shop.id, unit, tasks.oil, "2026-05-01", 5000),
    );
    expect(await countedFrom(unit)).toMatchObject({
      km: 5000,
      kind: "last_done",
    });
    await ok(setLastDone(service, shop.id, unit, tasks.oil, null, null));
    expect(await countedFrom(unit)).toMatchObject({ km: 4000, kind: "job" });
  });

  it("a reading below the counted-from km: the distance counts from that reading, the day stays the entry's", async () => {
    const unit = await addUnit(shop, model, { current_odometer_km: 10000 });
    await ok(
      setLastDone(service, shop.id, unit, tasks.oil, "2026-03-01", 10000),
    );
    await reading(shop.id, unit, 9500, { confirm: true });
    const b = await of(unit);
    expect(b.units[0]!.current_km).toBe(9500);
    expect(b.units[0]!.tasks[0]!.counted_from).toEqual({
      on: "2026-03-01",
      km: 9500,
      kind: "last_done",
      odometer_changed: true,
    });
    const [state] = serviceStatesFromBasis(b, new Date("2026-04-01T05:00:00Z"));
    expect(state!.state).toMatchObject({
      state: "fine",
      kmUsed: 0,
      kmLeft: 3000,
      dueKm: 12500,
    });
  });
});

describe("the start: a vehicle with no job and no entry for the task", () => {
  it("day one: a template saved now for a product of 20 vehicles at 20 readings leaves none overdue, each with 0 km used", async () => {
    const model = await addModel(shop);
    const units = await Promise.all(
      Array.from({ length: 20 }, (_, n) =>
        addUnit(shop, model, { current_odometer_km: 1000 + n * 2777.7 }),
      ),
    );
    await template(model, [{ warn_km: 300, warn_days: 7 }]);
    const b = await of(...units);
    const states = serviceStatesFromBasis(b, new Date());
    expect(states).toHaveLength(20);
    for (const s of states) {
      expect(s.countedFrom.kind).toBe("start");
      expect(s.state).toMatchObject({ state: "fine", kmUsed: 0, kmLeft: 3000 });
    }
    expect(
      b.units.map((u) => u.tasks[0]!.counted_from.km).sort((x, y) => x - y),
    ).toEqual(b.units.map((u) => u.current_km).sort((x, y) => x - y));
  });

  it("the day is the start's date at the vehicle's place, not the shop's first place's", async () => {
    const model = await addModel(shop);
    const [ahead, behind] = await Promise.all([
      addPlace(shop, "Pacific/Kiritimati"),
      addPlace(shop, "Pacific/Pago_Pago"),
    ]);
    const [early, late] = await Promise.all([
      addUnit(shop, model, { location_id: ahead }),
      addUnit(shop, model, { location_id: behind }),
    ]);
    await template(model);
    const b = await of(early, late);
    const on = (id: string) => unitIn(b, id)!.tasks[0]!.counted_from.on;
    expect(on(early)).toBe(dayAt("Pacific/Kiritimati"));
    expect(on(late)).toBe(dayAt("Pacific/Pago_Pago"));
    expect(on(early) > on(late)).toBe(true);
  });

  it("a vehicle added after the template counts from when it was added, at its first reading", async () => {
    const model = await addModel(shop);
    await template(model);
    const unit = await addUnit(shop, model, { current_odometer_km: 4321 });
    await reading(shop.id, unit, 5000);
    expect(await countedFrom(unit)).toEqual({
      on: dayAt("Asia/Bangkok"),
      km: 4321,
      kind: "start",
    });
  });

  it("a corrected reading: added at 10,000, a typo of 100,000, the template saved, the typo corrected. The start is 10,000, and at 13,500 it is overdue by 500", async () => {
    const model = await addModel(shop);
    const unit = await addUnit(shop, model, { current_odometer_km: 10000 });
    await reading(shop.id, unit, 100000);
    await template(model, [{ every_days: null }]);
    expect((await countedFrom(unit)).km).toBe(100000);
    await reading(shop.id, unit, 10000, { confirm: true });
    expect(await countedFrom(unit)).toMatchObject({ km: 10000, kind: "start" });
    await reading(shop.id, unit, 13500);
    const [state] = serviceStatesFromBasis(await of(unit), new Date());
    expect(state!.state).toMatchObject({
      state: "overdue",
      dueKm: 13000,
      kmLeft: -500,
    });
  });

  it("a corrected first reading: added at 500, the template saved, corrected to 300. No live reading is left at or before the start, so it is the earliest live one: 300", async () => {
    const model = await addModel(shop);
    const unit = await addUnit(shop, model, { current_odometer_km: 500 });
    await template(model);
    expect((await countedFrom(unit)).km).toBe(500);
    await reading(shop.id, unit, 300, { confirm: true });
    expect(
      sqlValue(
        `select string_agg(km || case when superseded_by is null then ' live' else ' superseded' end, ', ' order by seq) from platform.odometer_readings where unit_id = '${unit}';`,
      ),
    ).toBe("500.0 superseded, 300.0 live");
    expect(await countedFrom(unit)).toMatchObject({ km: 300, kind: "start" });
    // Driven on: it still counts from 300.
    await reading(shop.id, unit, 900);
    expect((await countedFrom(unit)).km).toBe(300);
  });

  it("known limit, pinned: a wrong reading dated before the start and never corrected is the start, capped at the vehicle's reading: 0 km used. Last done cures it", async () => {
    const model = await addModel(shop);
    const unit = await addUnit(shop, model, { current_odometer_km: 12000 });
    const between = dbNow();
    await template(model, [{ every_days: null }]);
    await reading(shop.id, unit, 13000);
    // Dated before the latest reading: logged as typed, nothing else moves.
    await reading(shop.id, unit, 50000, { at: between });
    const b = await of(unit);
    expect(b.units[0]!.current_km).toBe(13000);
    expect(b.units[0]!.tasks[0]!.counted_from).toMatchObject({
      km: 13000,
      kind: "start",
    });
    const [state] = serviceStatesFromBasis(b, new Date());
    expect(state!.state).toMatchObject({ kmUsed: 0, kmLeft: 3000 });
    await ok(
      setLastDone(service, shop.id, unit, tasks.oil, "2026-03-01", 11000),
    );
    expect(await countedFrom(unit)).toMatchObject({
      km: 11000,
      kind: "last_done",
    });
  });

  it("known limit, pinned: a vehicle moved onto a product counts from that product's row, so it may show overdue on the day of the move. Last done cures it", async () => {
    const [from, to] = await Promise.all([addModel(shop), addModel(shop)]);
    const unit = await addUnit(shop, from, { current_odometer_km: 1000 });
    await template(to, [{ every_days: null }]);
    await reading(shop.id, unit, 5000);
    expect((await of(unit)).units[0]!.tasks).toEqual([]);
    const moved = await shop.members.owner.db.rpc("move_unit", {
      p_tenant_id: shop.id,
      p_unit_id: unit,
      p_product_id: to,
      p_location_id: shop.locationId,
    });
    expect(moved.error).toBeNull();
    expect(moved.data).toMatchObject({ ok: true });
    const b = await of(unit);
    expect(b.units[0]!.product_id).toBe(to);
    expect(b.units[0]!.tasks[0]!.counted_from).toMatchObject({
      km: 1000,
      kind: "start",
    });
    const [state] = serviceStatesFromBasis(b, new Date());
    expect(state!.state).toMatchObject({ state: "overdue", kmLeft: -1000 });
    await ok(
      setLastDone(
        service,
        shop.id,
        unit,
        tasks.oil,
        dayAt("Asia/Bangkok"),
        5000,
      ),
    );
    const [cured] = serviceStatesFromBasis(await of(unit), new Date());
    expect(cured!.state).toMatchObject({ state: "fine", kmUsed: 0 });
  });

  it("a vehicle's own row saved after its product's row counts from the product row's start", async () => {
    const model = await addModel(shop);
    const unit = await addUnit(shop, model, { current_odometer_km: 2000 });
    await template(model, [{ every_days: null }]);
    await reading(shop.id, unit, 2600);
    await own(unit, [{ enabled: true, every_km: 1000 }]);
    const b = await of(unit);
    expect(b.schedules[b.units[0]!.tasks[0]!.schedule_id]!.on).toBe("unit");
    expect(b.units[0]!.tasks[0]!.counted_from).toMatchObject({
      km: 2000,
      kind: "start",
    });
  });

  it("a vehicle's own row saved after its product's row was switched off counts from its reading then: 0 km used, not 9,000 over", async () => {
    const model = await addModel(shop);
    const unit = await addUnit(shop, model, { current_odometer_km: 10000 });
    await template(model, [{ every_days: null }]);
    await template(model, [{ every_days: null, enabled: false }]);
    await reading(shop.id, unit, 22000);
    await own(unit, [{ enabled: true, every_km: 3000 }]);
    const [state] = serviceStatesFromBasis(await of(unit), new Date());
    expect(state!.countedFrom).toMatchObject({ km: 22000, kind: "start" });
    expect(state!.state).toMatchObject({ state: "fine", kmUsed: 0 });
  });

  it("a known limit (docs/phase-1b-plan.md 2.4): a vehicle's own switched-off row removed counts from its product row's start, so it can be overdue at once", async () => {
    const model = await addModel(shop);
    const unit = await addUnit(shop, model, { current_odometer_km: 10000 });
    await template(model, [{ every_days: null }]);
    await own(unit, [{ enabled: false }]);
    await reading(shop.id, unit, 22000);
    await own(unit, [{ remove: true }]);
    const [state] = serviceStatesFromBasis(await of(unit), new Date());
    expect(state!.countedFrom).toMatchObject({ km: 10000, kind: "start" });
    expect(state!.state).toMatchObject({
      state: "overdue",
      kmUsed: 12000,
      kmLeft: -9000,
    });
  });

  it("switched off and on again: it counts from the reading when it went back on, so nothing is overdue", async () => {
    const model = await addModel(shop);
    const unit = await addUnit(shop, model, { current_odometer_km: 1000 });
    await own(unit, [{ enabled: true, every_km: 3000 }]);
    await own(unit, [{ enabled: false }]);
    await reading(shop.id, unit, 9000);
    await own(unit, [{ enabled: true, every_km: 3000 }]);
    expect(await countedFrom(unit)).toMatchObject({ km: 9000, kind: "start" });
  });

  it("an interval's value changed: it goes on counting from the same start", async () => {
    const model = await addModel(shop);
    const unit = await addUnit(shop, model, { current_odometer_km: 1000 });
    await template(model, [{ every_days: null }]);
    await reading(shop.id, unit, 3600);
    await template(model, [{ every_days: null, every_km: 2500 }]);
    const [state] = serviceStatesFromBasis(await of(unit), new Date());
    expect(state!.countedFrom).toMatchObject({ km: 1000, kind: "start" });
    expect(state!.state).toMatchObject({
      state: "overdue",
      dueKm: 3500,
      kmLeft: -100,
    });
  });

  it("a row that gains a km limit starts again at the reading then", async () => {
    const model = await addModel(shop);
    const unit = await addUnit(shop, model, { current_odometer_km: 1000 });
    await template(model, [{ every_km: null }]);
    await reading(shop.id, unit, 7000);
    await template(model);
    expect(await countedFrom(unit)).toMatchObject({ km: 7000, kind: "start" });
  });

  it("a product's row removed and saved again starts again at the reading then", async () => {
    const model = await addModel(shop);
    const unit = await addUnit(shop, model, { current_odometer_km: 1000 });
    await template(model);
    await reading(shop.id, unit, 7000);
    await template(model, [{ remove: true }]);
    expect((await of(unit)).units[0]!.tasks).toEqual([]);
    await template(model);
    expect(await countedFrom(unit)).toMatchObject({ km: 7000, kind: "start" });
  });
});
