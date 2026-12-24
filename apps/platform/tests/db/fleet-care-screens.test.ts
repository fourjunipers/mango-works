/**
 * Fleet care 6: the reads and the server actions of the fleet care screens
 * (lib/care-data.ts, settings/fleet-care/actions.ts, fleet/care-actions.ts;
 * issue 337), run as each signed-in member against the real database.
 *
 * Only the session's cookie is stood in for: who is signed in, and their own
 * client. requireMembership(), the role checks, the reads through row
 * security and the database functions are the real ones. A stranger and
 * another shop's owner get the 404 a wrong address gets, and nothing they
 * or a refused role sends is written.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  sqlValue,
  type TestTenant,
  type TestUser,
} from "./helpers";
import {
  addModel,
  addUnit,
  BANGKOK_SHOP,
  builtInTasks,
  dayAt,
  history,
  NO_SUCH,
  reading,
  scheduleRows,
  type TaskCode,
} from "./fleet-care";

const signedIn = vi.hoisted(() => ({
  user: null as null | { id: string; db: unknown },
}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => signedIn.user!.db,
}));
vi.mock("@mango/db/auth/server", () => ({
  getSessionUser: async () => signedIn.user && { id: signedIn.user.id },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import {
  correctRenewalAction,
  saveLastDoneAction,
  saveScheduleAction,
} from "@/app/[tenant]/fleet/care-actions";
import {
  saveTaskAction,
  saveWarningsAction,
} from "@/app/[tenant]/settings/fleet-care/actions";
import {
  getLastDone,
  getScheduleRows,
  getServiceTasks,
  getUnitBasis,
  getWarnings,
} from "@/lib/care-data";
import { roles, type Role } from "@/lib/roles";

let shop: TestTenant;
let other: TestTenant;
let stranger: TestUser;
let model: string;
let unit: string;
let tasks: Record<TaskCode, string>;

const as = <T>(user: TestUser, run: () => Promise<T>) => {
  signedIn.user = user;
  return run();
};
const member = (role: Role) => shop.members[role];
const NOT_FOUND = "NEXT_HTTP_ERROR_FALLBACK;404";
const NOT_ALLOWED = { ok: false, reason: "not_allowed" };

const typed = (part: object = {}) => ({
  on: true,
  everyKm: "3000",
  every: "3",
  per: "months",
  warnKm: "",
  warnDays: "",
  ...part,
});
type Target = { product_id: string } | { unit_id: string };
/** The rows as a page opened now shows them, by task id. */
const shownRows = async (target: Target) =>
  Object.fromEntries(
    (await scheduleRows(target)).map((row) => [
      row.task_id,
      {
        enabled: row.enabled,
        every_km: row.every_km,
        every_days: row.every_days,
        every_months: row.every_months,
        warn_km: row.warn_km,
        warn_days: row.warn_days,
      },
    ]),
  );
/** One task as a page opened just now sends it. */
const schedule = async (
  target: Target,
  taskId: string,
  value: object | null = typed(),
) => ({
  target,
  tasks: [
    { taskId, shown: (await shownRows(target))[taskId] ?? null, typed: value },
  ],
});

/** Every fleet care row and setting of a shop, whole. */
const careRows = (tenantId: string) =>
  sqlValue(`
    select md5(string_agg(line, E'\\n' order by line)) from (
      select s::text as line from platform.service_tasks s where s.tenant_id = '${tenantId}'
      union all select s::text from platform.service_schedules s where s.tenant_id = '${tenantId}'
      union all select s::text from platform.maintenance_jobs s where s.tenant_id = '${tenantId}'
      union all select s::text from platform.maintenance_job_tasks s where s.tenant_id = '${tenantId}'
      union all select s::text from platform.odometer_readings s where s.tenant_id = '${tenantId}'
      union all select s::text from platform.unit_renewals s where s.tenant_id = '${tenantId}'
      union all select s::text from platform.unit_renewal_costs s where s.tenant_id = '${tenantId}'
      union all select s::text from platform.tenants s where s.id = '${tenantId}') r;`);

const renewalForm = (id: string, part: Record<string, string> = {}) => {
  const data = new FormData();
  for (const [name, value] of Object.entries({
    slug: shop.slug,
    renewal: id,
    fix_kind: "road_tax",
    fix_provider: "DLT",
    fix_reference_no: "R-1",
    fix_starts_at: "2026-01-10",
    fix_expires_at: "2027-01-10",
    ...part,
  }))
    data.set(name, value);
  return data;
};
async function renewal(cost = "50000") {
  const { data, error } = await member("owner").db.rpc("record_renewal", {
    p_tenant_id: shop.id,
    p_renewal: {
      unit_id: unit,
      kind: "road_tax",
      expires_at: "2027-01-10",
      cost,
    },
  });
  if (error) throw error;
  return (data as { id: string }).id;
}
const renewalLine = (id: string) =>
  sqlValue(`
    select concat_ws(' ', r.kind, r.provider, r.reference_no, r.starts_at, r.expires_at,
      coalesce((select c.cost::text from platform.unit_renewal_costs c where c.renewal_id = r.id), 'none'))
    from platform.unit_renewals r where r.id = '${id}';`);

beforeAll(async () => {
  [shop, other, stranger] = await Promise.all([
    createTenant("care-screens", BANGKOK_SHOP),
    createTenant("care-screens-b", BANGKOK_SHOP),
    createUser("care-screens-stranger"),
  ]);
  model = await addModel(shop);
  unit = await addUnit(shop, model, { current_odometer_km: 20000 });
  tasks = await builtInTasks(shop);
}, 180_000);

afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
  await deleteUser(stranger);
}, 60_000);

/** Everyone whose call must change nothing, and what they are told. */
const outsiders = () => [
  { who: "a stranger", user: stranger },
  { who: "another shop's owner", user: other.members.owner },
];

describe("who may save", () => {
  const actions: {
    name: string;
    may: readonly Role[];
    send: () => Promise<unknown>;
    no: unknown;
  }[] = [
    {
      name: "a task",
      may: ["owner", "manager"],
      send: () => saveTaskAction(shop.slug, { id: tasks.belt, archived: true }),
      no: NOT_ALLOWED,
    },
    {
      name: "the warnings",
      may: ["owner", "manager"],
      send: () => saveWarningsAction(shop.slug, { km: "350", days: "8" }),
      no: NOT_ALLOWED,
    },
    {
      name: "a product's schedule",
      may: ["owner", "manager"],
      send: async () =>
        saveScheduleAction(shop.slug, await schedule({ product_id: model }, tasks.oil)),
      no: NOT_ALLOWED,
    },
    {
      name: "a vehicle's own schedule",
      may: ["owner", "manager"],
      send: async () =>
        saveScheduleAction(shop.slug, await schedule({ unit_id: unit }, tasks.brakes)),
      no: NOT_ALLOWED,
    },
    {
      name: "last done",
      may: ["owner", "manager", "mechanic"],
      send: () =>
        saveLastDoneAction(shop.slug, {
          unitId: unit,
          taskId: tasks.oil,
          typed: { date: "2026-03-01", reading: "18000" },
        }),
      no: NOT_ALLOWED,
    },
  ];
  for (const { name, may, send, no } of actions)
    it(`${name}: ${may.join(", ")}; nobody else, and nothing is written`, async () => {
      const before = careRows(shop.id);
      for (const role of roles.filter((r) => !may.includes(r)))
        expect(await as(member(role), send), role).toEqual(no);
      for (const { who, user } of outsiders())
        await expect(as(user, send), who).rejects.toThrow(NOT_FOUND);
      expect(careRows(shop.id)).toBe(before);
      for (const role of may)
        expect(await as(member(role), send), role).toEqual({ ok: true });
    });

  it("a renewal's correction: all but drivers; the cost is the owner's and the manager's", async () => {
    const id = await renewal();
    const before = renewalLine(id);
    const send = (part: Record<string, string>) => () =>
      correctRenewalAction({}, renewalForm(id, part));
    expect(await as(member("driver"), send({ fix_provider: "X" }))).toEqual({
      errors: { form: "refusal.not_allowed" },
    });
    for (const { who, user } of outsiders())
      await expect(as(user, send({})), who).rejects.toThrow(NOT_FOUND);
    expect(renewalLine(id)).toBe(before);

    for (const role of ["staff", "mechanic"] as const) {
      // A cost they send all the same is not passed on.
      expect(
        await as(
          member(role),
          send({ fix_provider: role, fix_cost: "1", cost_shown: "" }),
        ),
      ).toEqual({ ok: true });
      expect(renewalLine(id)).toBe(
        `road_tax ${role} R-1 2026-01-10 2027-01-10 50000`,
      );
    }
    for (const [role, cost, kept] of [
      ["owner", "600.50", "60050"],
      ["manager", "", "none"],
    ] as const) {
      expect(
        await as(
          member(role),
          send({ fix_cost: cost, cost_shown: "500", fix_kind: "inspection" }),
        ),
      ).toEqual({ ok: true });
      expect(renewalLine(id)).toBe(
        `inspection DLT R-1 2026-01-10 2027-01-10 ${kept}`,
      );
    }
  });
});

describe("what is read", () => {
  it("every role but the driver reads the tasks, schedules and basis; the driver, a stranger and another shop get nothing", async () => {
    await as(member("owner"), async () =>
      saveScheduleAction(shop.slug, await schedule({ product_id: model }, tasks.oil)),
    );
    for (const role of ["owner", "manager", "staff", "mechanic"] as const)
      await as(member(role), async () => {
        expect((await getServiceTasks(shop.id)).length, role).toBeGreaterThan(7);
        expect(
          (await getScheduleRows(shop.id, { product_id: model }))[tasks.oil],
          role,
        ).toMatchObject({ enabled: true, every_km: 3000, every_months: 3 });
        expect((await getUnitBasis(shop.id, unit)).ok, role).toBe(true);
      });
    for (const { who, user } of [
      { who: "a driver", user: member("driver") },
      ...outsiders(),
    ])
      await as(user, async () => {
        expect(await getServiceTasks(shop.id), who).toEqual([]);
        expect(await getScheduleRows(shop.id, { product_id: model }), who).toEqual({});
        expect(await getLastDone(shop.id, unit), who).toEqual({});
        await expect(getUnitBasis(shop.id, unit), who).rejects.toThrow(
          "service_basis: not_allowed",
        );
      });
  });
});

describe("what is saved", () => {
  const owner = <T>(run: () => Promise<T>) => as(member("owner"), run);

  it("the shop's own task: added, renamed, moved, archived; a built-in one keeps its name", async () => {
    const name = "Chain";
    expect(await owner(() => saveTaskAction(shop.slug, { name: `  ${name} ` }))).toEqual({ ok: true });
    const find = async () =>
      (await getServiceTasks(shop.id)).find((task) => task.code === null)!;
    const task = await owner(find);
    expect(task).toMatchObject({ name, archived: false });
    expect(await owner(() => saveTaskAction(shop.slug, { name }))).toEqual({ ok: false, reason: "name_taken" });
    expect(await owner(() => saveTaskAction(shop.slug, { id: tasks.oil, name: "Oil" }))).toEqual({ ok: false, reason: "builtin_task" });
    for (const change of [{ name: "Chain oil" }, { position: 1 }, { archived: true }])
      expect(await owner(() => saveTaskAction(shop.slug, { id: task.id, ...change }))).toEqual({ ok: true });
    expect(await owner(find)).toMatchObject({ name: "Chain oil", archived: true });
    expect(
      await owner(async () =>
        saveScheduleAction(shop.slug, await schedule({ product_id: model }, task.id)),
      ),
    ).toEqual({ ok: false, reason: "task_archived", taskIds: [task.id] });
  });

  it("the shop's warnings", async () => {
    expect(await owner(() => saveWarningsAction(shop.slug, { km: "450", days: "0" }))).toEqual({ ok: true });
    expect(await owner(() => getWarnings(shop.id))).toEqual({ service_warn_km: 450, service_warn_days: 0 });
    expect(await owner(() => saveWarningsAction(shop.slug, { km: "x", days: "7" }))).toEqual({ ok: false, reason: "invalid" });
  });

  describe("a row that is not as the page showed it", () => {
    const changed = (taskIds: string[]) => ({ ok: false, reason: "changed", taskIds });
    const save = (change: object) => owner(() => saveScheduleAction(shop.slug, change));
    const row = (part: object = {}) => ({
      enabled: true,
      every_km: 3000,
      every_days: null,
      every_months: 3,
      warn_km: null,
      warn_days: null,
      ...part,
    });

    it("changed, appeared or gone: refused with the task named, and nothing of the save is written", async () => {
      const product_id = await addModel(shop);
      const target = { product_id };
      expect(await save(await schedule(target, tasks.oil))).toEqual({ ok: true });
      const before = careRows(shop.id);
      const send = (taskId: string, shown: object | null, value: object | null = typed({ everyKm: "9000" })) => ({ taskId, shown, typed: value });
      // Every field counts, the warnings and the switch too.
      for (const part of [{ enabled: false }, { every_km: 2999.9 }, { every_months: 4 }, { every_months: null, every_days: 3 }, { warn_km: 0 }, { warn_days: 0 }])
        expect(await save({ target, tasks: [send(tasks.oil, row(part))] }), JSON.stringify(part)).toEqual(changed([tasks.oil]));
      // Appeared since; gone since, beside one that is as shown.
      expect(await save({ target, tasks: [send(tasks.oil, null)] })).toEqual(changed([tasks.oil]));
      expect(await save({ target, tasks: [send(tasks.oil, row()), send(tasks.tyre_front, row())] })).toEqual(changed([tasks.tyre_front]));
      expect(careRows(shop.id)).toBe(before);
      // A page that does not say what it showed is not one of ours.
      expect(await save({ target, tasks: [{ taskId: tasks.oil, typed: typed() }] })).toEqual({ ok: false, reason: "invalid" });
      expect(await save({ target, tasks: [send(tasks.oil, row())] })).toEqual({ ok: true });
    });

    it("the same for a vehicle's own schedule, and for going back to its product's", async () => {
      const target = { unit_id: await addUnit(shop, model) };
      expect(await save(await schedule(target, tasks.oil))).toEqual({ ok: true });
      const before = careRows(shop.id);
      const old = row({ every_km: 1500 });
      for (const value of [typed({ everyKm: "2000" }), null])
        expect(await save({ target, tasks: [{ taskId: tasks.oil, shown: old, typed: value }] })).toEqual(changed([tasks.oil]));
      expect(careRows(shop.id)).toBe(before);
      expect(await save({ target, tasks: [{ taskId: tasks.oil, shown: row(), typed: null }] })).toEqual({ ok: true });
      // Gone meanwhile.
      expect(await save({ target, tasks: [{ taskId: tasks.oil, shown: row(), typed: null }] })).toEqual(changed([tasks.oil]));
    });
  });

  it("an archived task is named, and only it", async () => {
    const target = { product_id: await addModel(shop) };
    expect(await owner(() => saveTaskAction(shop.slug, { id: tasks.gps_battery, archived: true }))).toEqual({ ok: true });
    const send = (...ids: string[]) =>
      owner(() => saveScheduleAction(shop.slug, { target, tasks: ids.map((taskId) => ({ taskId, shown: null, typed: typed() })) }));
    const before = careRows(shop.id);
    expect(await send(tasks.oil, tasks.gps_battery)).toEqual({ ok: false, reason: "task_archived", taskIds: [tasks.gps_battery] });
    expect(careRows(shop.id)).toBe(before);
    expect(await send(tasks.oil)).toEqual({ ok: true });
  });

  it("one task changed leaves the other rows and their starts alone; days to months keeps the start", async () => {
    const target = { product_id: await addModel(shop) };
    const inDays = typed({ every: "90", per: "days" });
    for (const taskId of [tasks.oil, tasks.brakes])
      expect(await owner(async () => saveScheduleAction(shop.slug, await schedule(target, taskId, inDays)))).toEqual({ ok: true });
    const by = async (taskId: string) => (await scheduleRows(target)).find((r) => r.task_id === taskId)!;
    const [oil, brakes] = [await by(tasks.oil), await by(tasks.brakes)];
    expect(await owner(async () => saveScheduleAction(shop.slug, await schedule(target, tasks.oil, typed({ every: "2" }))))).toEqual({ ok: true });
    expect(await by(tasks.brakes)).toEqual(brakes);
    expect(await by(tasks.oil)).toEqual({ ...oil, every_days: null, every_months: 2 });
  });

  it("a limit added, or a task back on, starts the count again, but not with a last done entry", async () => {
    const product_id = await addModel(shop);
    const target = { product_id };
    const [fresh, done] = [
      await addUnit(shop, product_id, { current_odometer_km: 20000 }),
      await addUnit(shop, product_id, { current_odometer_km: 20000 }),
    ];
    const set = async (part: object) =>
      expect(await owner(async () => saveScheduleAction(shop.slug, await schedule(target, tasks.oil, typed(part))))).toEqual({ ok: true });
    await set({ every: "" });
    expect(await owner(() => saveLastDoneAction(shop.slug, { unitId: done, taskId: tasks.oil, typed: { date: "2026-03-01", reading: "18000" } }))).toEqual({ ok: true });
    const from = (unitId: string) =>
      owner(async () => (await getUnitBasis(shop.id, unitId)).units[0]!.tasks[0]!.counted_from);
    const drive = (km: number) => reading(shop.id, fresh, km);
    expect(await from(fresh)).toMatchObject({ kind: "start", km: 20000 });
    await drive(21000);
    await set({ every: "3" }); // a time limit added
    expect(await from(fresh)).toMatchObject({ kind: "start", km: 21000 });
    await drive(22000);
    await set({ everyKm: "4000" }); // a limit changed: no new start
    expect(await from(fresh)).toMatchObject({ kind: "start", km: 21000 });
    await set({ on: false, everyKm: "4000" });
    await set({ everyKm: "4000" }); // back on
    expect(await from(fresh)).toMatchObject({ kind: "start", km: 22000 });
    expect(await from(done)).toEqual({ kind: "last_done", on: "2026-03-01", km: 18000 });
  });

  it("a cost box left as shown keeps the cost someone else has saved since; a typed 0 is saved as 0", async () => {
    const id = await renewal();
    const cost = () => renewalLine(id).split(" ").at(-1);
    const send = (fix_cost: string, cost_shown: string) =>
      owner(() => correctRenewalAction({}, renewalForm(id, { fix_cost, cost_shown })));
    expect(await as(member("manager"), () => correctRenewalAction({}, renewalForm(id, { fix_cost: "700", cost_shown: "500" })))).toEqual({ ok: true });
    expect(await send("500", "500")).toEqual({ ok: true });
    expect(cost()).toBe("70000");
    expect(await send("0", "700")).toEqual({ ok: true });
    expect(cost()).toBe("0");
  });

  it("a vehicle's own schedule, and back to its product's", async () => {
    await owner(async () => saveScheduleAction(shop.slug, await schedule({ product_id: model }, tasks.oil)));
    const own = { unit_id: unit };
    expect(await owner(async () => saveScheduleAction(shop.slug, await schedule(own, tasks.oil, typed({ everyKm: "1500" }))))).toEqual({ ok: true });
    const oil = async () =>
      Object.values((await getUnitBasis(shop.id, unit)).schedules).find((s) => s.task_id === tasks.oil);
    expect(await owner(oil)).toMatchObject({ on: "unit", every_km: 1500 });
    expect(await owner(async () => saveScheduleAction(shop.slug, await schedule(own, tasks.oil, null)))).toEqual({ ok: true });
    expect(await owner(oil)).toMatchObject({ on: "product", every_km: 3000 });
    expect((await scheduleRows(own)).filter((r) => r.task_id === tasks.oil)).toEqual([]);
  });

  it("last done: saved, changed and removed; above the odometer is asked about, then saved with the yes; a day to come is refused with nothing written", async () => {
    const send = (value: object | null, yes?: { aboveOk: true }) =>
      owner(() =>
        saveLastDoneAction(shop.slug, { unitId: unit, taskId: tasks.battery, typed: value, ...yes }),
      );
    const lines = () => history(unit).filter((l) => l.startsWith(tasks.battery));
    expect(await send({ date: "2026-03-01", reading: "18,000" })).toEqual({ ok: true });
    expect(await send({ date: "2026-03-02", reading: "18100" })).toEqual({ ok: true });
    expect(lines()).toEqual([`${tasks.battery} 2026-03-02 18100.0`]);
    expect(await send({ date: "2026-03-02", reading: "20001" })).toEqual({ ok: false, reason: "above_odometer", currentKm: 20000 });
    expect(await send({ date: dayAt("Asia/Bangkok", 2), reading: "1" })).toEqual({ ok: false, reason: "date_in_future" });
    expect(lines()).toEqual([`${tasks.battery} 2026-03-02 18100.0`]);
    expect(await send({ date: "2026-03-02", reading: "20001" }, { aboveOk: true })).toEqual({ ok: true });
    expect(lines()).toEqual([`${tasks.battery} 2026-03-02 20001.0`]);
    expect(await send(null)).toEqual({ ok: true });
    expect(lines()).toEqual([]);
  });

  it("arguments that are not a screen's are refused before the database is asked", async () => {
    const before = careRows(shop.id);
    for (const send of [
      () => saveTaskAction(shop.slug, { id: tasks.oil }),
      () => saveTaskAction(shop.slug, { name: "x", tenant_id: other.id }),
      () => saveWarningsAction(shop.slug, null),
      () => saveScheduleAction(shop.slug, { target: { product_id: model }, tasks: [] }),
      async () => saveScheduleAction(shop.slug, await schedule({ product_id: model }, tasks.oil, typed({ everyKm: "", every: "" }))),
      () => saveLastDoneAction(shop.slug, { unitId: "x", taskId: tasks.oil, typed: null }),
    ])
      expect(await owner(send)).toEqual({ ok: false, reason: "invalid" });
    const many = Array.from({ length: 51 }, () => ({ taskId: tasks.oil, shown: null, typed: typed() }));
    expect(await owner(() => saveScheduleAction(shop.slug, { target: { product_id: model }, tasks: many }))).toEqual({ ok: false, reason: "too_many" });
    expect(careRows(shop.id)).toBe(before);
  });

  it("another shop's product, vehicle, task or renewal is not found", async () => {
    const theirs = await builtInTasks(other);
    const theirModel = await addModel(other);
    const theirUnit = await addUnit(other, theirModel);
    const before = careRows(other.id);
    expect(await owner(async () => saveScheduleAction(shop.slug, await schedule({ product_id: theirModel }, tasks.oil)))).toEqual({ ok: false, reason: "product_not_found" });
    expect(await owner(async () => saveScheduleAction(shop.slug, await schedule({ product_id: model }, theirs.oil)))).toEqual({ ok: false, reason: "task_not_found" });
    expect(await owner(() => saveLastDoneAction(shop.slug, { unitId: theirUnit, taskId: tasks.oil, typed: null }))).toEqual({ ok: false, reason: "unit_not_found" });
    expect(await owner(() => correctRenewalAction({}, renewalForm(NO_SUCH)))).toEqual({ errors: { form: "refusal.renewal_not_found" } });
    expect(careRows(other.id)).toBe(before);
  });

  it("a correction's bad dates and cost are said at their own boxes", async () => {
    const id = await renewal();
    const before = renewalLine(id);
    const answer = await owner(() =>
      correctRenewalAction({}, renewalForm(id, { fix_expires_at: "", fix_cost: "abc", cost_shown: "500" })),
    );
    expect(Object.keys(answer.errors ?? {}).sort()).toEqual(["fix_cost", "fix_expires_at"]);
    expect(renewalLine(id)).toBe(before);
  });
});
