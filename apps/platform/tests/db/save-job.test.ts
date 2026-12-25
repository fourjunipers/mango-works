/**
 * Fleet care 5b PR 2: save_job(), which changes a job that is there: its
 * tasks, note, who did it, costs and hold (migration
 * 20270101002550_platform_save_job; issue 337). The races are in
 * save-job-races.test.ts.
 *
 * The letters are the plan's examples; "fault n" and "point n" the reviews'
 * findings each one answers. Every test has its own vehicle. Bookings are
 * made by hand on fixed days of May 2037; what has to span now takes both
 * ends from one clock reading.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { roles, type Role } from "@/lib/roles";
import {
  holdJobsOffForFile,
  anonClient,
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  sql,
  sqlValue,
  type TestTenant,
  type TestUser,
} from "./helpers";
import {
  addModel,
  asOwner,
  BANGKOK_SHOP,
  basisOf,
  builtInTasks,
  NO_SUCH,
  ok,
  refused,
  saveSchedule,
  saveTask,
  type TaskCode,
} from "./fleet-care";
import {
  ago,
  ahead,
  bike,
  blockRow,
  blocksOf,
  closeJob,
  costOf,
  costSettings,
  downtime,
  instant,
  jobRow,
  json,
  key,
  kmOf,
  logJob,
  logOf,
  NEW_YORK_SHOP,
  no,
  openJob,
  openJobs,
  same,
  saveJob,
  setBlock,
  tasksOf,
  unchanged,
  voidJob,
  type Job,
} from "./maintenance-jobs";
import {
  asBookedBefore,
  answer,
  between,
  order,
  pickUp,
  returnRental,
  revertReturn,
  runOut,
  setStaff,
  vehicle,
} from "./order-status";

// A test here needs a hold that has run out and is not swept yet: the stack's
// own minute job is held off for this file, so it can't sweep it first.
holdJobsOffForFile();

let shop: TestTenant;
let newYork: TestTenant;
let stranger: TestUser;
let model: string;
let tasks: Record<TaskCode, string>;

const db = (role: Role, t = shop) => t.members[role].db;
const oil = () => [{ task_id: tasks.oil }];
const JOB_ROLES: Role[] = ["owner", "manager", "staff", "mechanic"];

type Hold = { block_id: string; from: string; until: string | null };
type Open = { unit: string; job: string; at: string; hold: Hold | null };
async function opened(job: Job = {}, unit?: string): Promise<Open> {
  const mine = unit ?? (await bike(shop, model));
  const made = await ok(
    openJob(db("mechanic"), shop.id, {
      unit_id: mine,
      tasks: oil(),
      ...job,
    }),
  );
  return {
    unit: mine,
    job: made.job_id as string,
    at: made.updated_at as string,
    hold: made.hold as Hold | null,
  };
}
/** An open job whose hold runs from one SQL time to another. */
async function heldJob(from: string, until: string | null, job: Job = {}) {
  const j = await opened({ hold: true, hold_until: null, ...job });
  setBlock(j.hold!.block_id, from, until);
  return j;
}
/** A finished job. */
async function done(job: Job = {}, km = 13_050): Promise<Open> {
  const j = await opened(job);
  await ok(
    closeJob(db("staff"), shop.id, {
      id: j.job,
      expected_updated_at: j.at,
      odometer_km: km,
    }),
  );
  return { ...j, at: jobRow(j.job).updated_at };
}
/** What a form just loaded sends: the job as it is now, and `more`. */
const form = (j: { job: string }, more: Job = {}): Job => ({
  id: j.job,
  expected_updated_at: jobRow(j.job).updated_at,
  ...more,
});
/** The job's hold as open_jobs() shows it, the way a form sends it back. */
async function shown(j: { unit: string; job: string }) {
  const read = await ok(openJobs(db("staff"), shop.id, [j.unit]));
  const hold = (
    read.jobs as { job_id: string; hold: Hold & { state: string } }[]
  ).find((x) => x.job_id === j.job)!.hold;
  return hold.state === "none"
    ? null
    : { block_id: hold.block_id, until: hold.until };
}
/** A changed hold, sent with the hold as shown. */
const holding = async (
  j: { unit: string; job: string },
  until: string | null,
  more: Job = {},
) =>
  form(j, {
    hold: true,
    hold_until: until,
    hold_seen: await shown(j),
    ...more,
  });
const save = (job: Job, role: Role = "staff") =>
  saveJob(db(role), shop.id, job);
const minute = () => instant("date_trunc('minute', clock_timestamp())");
const iso = (expression: string) => instant(expression);

beforeAll(async () => {
  [shop, newYork, stranger] = await Promise.all([
    createTenant("save-job-th", BANGKOK_SHOP),
    createTenant("save-job-us", NEW_YORK_SHOP),
    createUser("save-job-stranger"),
  ]);
  // A new shop doesn't track costs.
  for (const each of [shop, newYork]) costSettings(each.id, true, false);
  tasks = await builtInTasks(shop);
  model = await addModel(shop);
  setStaff(shop, "staff_can_revert", true);
}, 180_000);

afterAll(async () => {
  await Promise.all([shop, newYork].map(deleteTenant));
  await deleteUser(stranger);
}, 120_000);

describe("who may call it", () => {
  it.each<Role>([...roles])(
    "%s: owner, manager, staff and mechanic, on an open job and a finished one; the role comes before the shape",
    async (role) => {
      const [open, finished] = [await opened(), await done()];
      if (JOB_ROLES.includes(role)) {
        for (const j of [open, finished])
          await ok(save(form(j, { notes: `By ${role}` }), role));
        expect(jobRow(finished.job).notes).toBe(`By ${role}`);
        return;
      }
      await unchanged(shop.id, async () => {
        for (const job of [form(open, { notes: "x" }), { nonsense: 1 }])
          expect(await no(save(job, role), "not_allowed")).toEqual({
            ok: false,
            reason: "not_allowed",
          });
      });
    },
  );

  it("another shop's owner, a person with no shop, no shop at all: not_allowed; signed out: refused by the database", async () => {
    const j = await opened();
    const job = form(j, { notes: "x" });
    await unchanged(shop.id, async () => {
      await no(saveJob(db("owner", newYork), shop.id, job), "not_allowed");
      await no(saveJob(stranger.db, shop.id, job), "not_allowed");
      await no(saveJob(db("owner"), null, job), "not_allowed");
      const { error } = await saveJob(anonClient(), shop.id, job);
      expect(error?.code).toBe("42501");
    });
  });
});

describe("the shape: refused whole, before any lock", () => {
  it("not an object, a required key missing or null, a key of another function, a wrong type: invalid_request (22023)", async () => {
    const j = await opened();
    const good = form(j, { notes: "x" });
    const without = (k: string) =>
      Object.fromEntries(Object.entries(good).filter(([x]) => x !== k));
    const bad: unknown[] = [
      null,
      [],
      ["hold_seen"],
      "hold_seen",
      5,
      true,
      without("id"),
      without("expected_updated_at"),
      { ...good, id: null },
      { ...good, id: "x" },
      { ...good, expected_updated_at: null },
      { ...good, expected_updated_at: "yesterday" },
      ...Object.entries({
        unit_id: j.unit,
        idempotency_key: key(),
        odometer_km: 13_050,
        done_on: "2026-12-01",
        lower_answer: "log_only",
        status: "done",
        surprise: 1,
      }).map(([k, v]) => ({ ...good, [k]: v })),
      { ...good, notes: 5 },
      { ...good, notes: "x".repeat(2001) },
      { ...good, tasks: null },
      { ...good, tasks: [{ task_id: tasks.oil }, { task_id: tasks.oil }] },
      { ...good, tasks: [{ task_id: tasks.oil, extra: 1 }] },
      { ...good, done_by_kind: "friend" },
      { ...good, garage_name: "No kind" },
      { ...good, parts_cost: 1.5 },
      { ...good, parts_cost: -1 },
      { ...good, hold: "yes" },
      { ...good, hold: null },
    ];
    await unchanged(shop.id, async () => {
      for (const job of bad)
        await refused(
          saveJob(db("owner"), shop.id, job),
          "invalid_request",
          "22023",
        );
    });
  });

  it("the hold's keys: hold true needs hold_until and hold_seen; hold_seen is null or exactly {block_id, until}; with anything else they are invalid_request", async () => {
    const j = await opened({ hold: true, hold_until: null });
    const good = form(j);
    const until = "2037-06-01T00:00:00Z";
    const seen = { block_id: j.hold!.block_id, until: null };
    const bad: Job[] = [
      { hold: true },
      { hold: true, hold_until: until },
      { hold: true, hold_seen: seen },
      { hold: false, hold_seen: seen },
      { hold: false, hold_seen: null },
      { hold: false, hold_until: null },
      { hold_seen: seen },
      { hold_seen: null },
      { hold_until: until },
      ...[
        {},
        [],
        "x",
        5,
        false,
        { block_id: seen.block_id },
        { until: null },
        { ...seen, from: "2037-01-01T00:00:00Z" },
        { ...seen, block_id: null },
        { ...seen, block_id: "x" },
        { ...seen, block_id: 5 },
        { ...seen, until: "tomorrow" },
        { ...seen, until: 5 },
      ].map((hold_seen) => ({ hold: true, hold_until: until, hold_seen })),
    ];
    await unchanged(shop.id, async () => {
      for (const job of bad)
        await refused(
          save({ ...good, ...job }),
          "invalid_request",
          "22023",
        );
    });
  });

  it("a job that is not there, and another shop's: job_not_found (P0001), the same answer", async () => {
    const theirs = await ok(
      openJob(db("owner", newYork), newYork.id, {
        unit_id: await bike(newYork, await addModel(newYork)),
        notes: "Theirs",
      }),
    );
    await unchanged(newYork.id, async () => {
      for (const id of [NO_SUCH, theirs.job_id])
        await refused(
          save({
            id,
            expected_updated_at: theirs.updated_at,
            notes: "Mine",
          }),
          "job_not_found",
          "P0001",
        );
    });
  });
});

describe("the job's state", () => {
  it("a last-done entry is history_job, a void job job_void, whatever else is sent; an old form stale; a second identical tap stale", async () => {
    const [voided, old, twice] = [
      await opened(),
      await opened(),
      await opened(),
    ];
    await ok(voidJob(db("owner"), shop.id, voided.job));
    const history = asOwner(`
      insert into platform.maintenance_jobs (tenant_id, unit_id, status, is_history, done_on, closed_at, odometer_km)
      values ('${shop.id}', '${old.unit}', 'done', true, '2026-03-01', now(), 5) returning id;`).split(
      "\n",
    )[0]!;
    await unchanged(shop.id, async () => {
      for (const more of [{ notes: "x" }, { hold: false }]) {
        await no(save(form({ job: history }, more)), "history_job");
        await no(save({ ...form(voided, more) }), "job_void");
        // The state comes before the form's age.
        await no(
          save({
            ...form(voided, more),
            expected_updated_at: "2026-12-01T00:00:00Z",
          }),
          "job_void",
        );
      }
      await no(
        save({
          ...form(old, { notes: "x" }),
          expected_updated_at: "2026-12-01T00:00:00+00:00",
        }),
        "stale",
      );
    });
    const tap = form(twice, { notes: "Once" });
    await ok(save(tap));
    await unchanged(shop.id, () => no(save(tap), "stale"));
  });

  it("closed or voided while the form was open: stale, and job_void", async () => {
    const [closed, voided] = [await opened(), await opened()];
    const forms = [closed, voided].map((j) => form(j, { notes: "Late" }));
    await ok(
      closeJob(db("staff"), shop.id, {
        id: closed.job,
        expected_updated_at: closed.at,
        odometer_km: 13_050,
      }),
    );
    await ok(voidJob(db("manager"), shop.id, voided.job));
    await unchanged(shop.id, async () => {
      await no(save(forms[0]!), "stale");
      await no(save(forms[1]!), "job_void");
    });
  });

  it("a finished job sent any hold key is not_open, status done, before stale", async () => {
    const j = await done({ hold: true, hold_until: null });
    const seen = { block_id: blocksOf(j.unit)[0]?.id ?? NO_SUCH, until: null };
    await unchanged(shop.id, async () => {
      for (const more of [
        { hold: false },
        { hold: true, hold_until: null, hold_seen: null },
        { hold: true, hold_until: "2037-06-01T00:00:00Z", hold_seen: seen },
      ])
        for (const at of [jobRow(j.job).updated_at, "2026-12-01T00:00:00Z"])
          expect(
            await no(
              save({ ...form(j, more), expected_updated_at: at }),
              "not_open",
            ),
          ).toEqual({ ok: false, reason: "not_open", status: "done" });
    });
  });
});

describe("what is saved", () => {
  it("the whole answer; a key left out stays; a save that changes nothing still moves updated_at and writes no audit row", async () => {
    const j = await opened({
      notes: "First",
      done_by_kind: "garage",
      garage_name: "Somchai",
      parts_cost: 500,
      hold: true,
      hold_until: null,
    });
    const was = jobRow(j.job);
    const audits = () =>
      sqlValue(
        `select count(*) from platform.audit_events where tenant_id = '${shop.id}';`,
      );
    const before = audits();
    const a = await ok(save(form(j)));
    expect(Object.keys(a).sort()).toEqual([
      "hold",
      "job_id",
      "ok",
      "removed_from_finished",
      "status",
      "updated_at",
    ]);
    expect(a).toMatchObject({
      job_id: j.job,
      status: "open",
      removed_from_finished: [],
    });
    expect(a.hold).toEqual(j.hold);
    expect(audits()).toBe(before);
    const row = jobRow(j.job);
    expect({ ...row, updated_at: null }).toEqual({ ...was, updated_at: null });
    expect(row.updated_at).not.toBe(was.updated_at);
    expect(same(a.updated_at)).toBe(same(row.updated_at));
    expect(tasksOf(j.job)).toEqual([`${tasks.oil} - - -`]);
    expect(costOf(j.job)).toMatchObject({ parts_cost: 500 });
  });

  it("notes and who did it: null clears; another kind drops the other kind's name; text is trimmed", async () => {
    const by = {
      done_by_kind: "in_house",
      done_by_user: shop.members.mechanic.id,
    };
    const j = await opened({ notes: "N", ...by });
    await ok(save(form(j, { done_by_kind: "in_house" })));
    expect(jobRow(j.job)).toMatchObject({ notes: "N", ...by });
    await ok(
      save(
        form(j, {
          notes: "  New \n",
          done_by_kind: "garage",
          garage_name: " Somchai ",
        }),
      ),
    );
    expect(jobRow(j.job)).toMatchObject({
      notes: "New",
      done_by_kind: "garage",
      done_by_user: null,
      garage_name: "Somchai",
    });
    await ok(save(form(j, { done_by_kind: "garage" })));
    expect(jobRow(j.job).garage_name).toBe("Somchai");
    await ok(save(form(j, { notes: null, done_by_kind: null })));
    expect(jobRow(j.job)).toMatchObject({
      notes: null,
      done_by_kind: null,
      garage_name: null,
    });
  });

  it("a person of no shop is invalid_person; one on the job already who has left stays", async () => {
    const j = await opened();
    await unchanged(shop.id, () =>
      no(
        save(form(j, { done_by_kind: "in_house", done_by_user: stranger.id })),
        "invalid_person",
      ),
    );
    asOwner(
      `update platform.maintenance_jobs set done_by_kind = 'in_house', done_by_user = '${stranger.id}' where id = '${j.job}';`,
    );
    await ok(
      save(form(j, { done_by_kind: "in_house", done_by_user: stranger.id })),
    );
    expect(jobRow(j.job).done_by_user).toBe(stranger.id);
  });

  it("the tasks by difference: an unchanged one keeps its row and gets no audit row; a changed note, a new one and a dropped one get one each, by the caller", async () => {
    const j = await opened({
      tasks: [
        { task_id: tasks.oil, note: "a" },
        { task_id: tasks.brakes, note: "b" },
        { task_id: tasks.belt },
      ],
    });
    const ids = () =>
      json<Record<string, string>>(
        `select json_object_agg(task_id, id) from platform.maintenance_job_tasks where job_id = '${j.job}';`,
      );
    const before = ids();
    const a = await ok(
      save(
        form(j, {
          tasks: [
            { task_id: tasks.battery },
            { task_id: tasks.oil, note: "a" },
            { task_id: tasks.brakes, note: "B" },
          ],
        }),
        "manager",
      ),
    );
    // An open job: nothing was done yet, so nothing was taken off.
    expect(a.removed_from_finished).toEqual([]);
    const after = ids();
    expect(after[tasks.oil]).toBe(before[tasks.oil]);
    expect(after[tasks.brakes]).toBe(before[tasks.brakes]);
    expect(Object.keys(after).sort()).toEqual(
      [tasks.battery, tasks.oil, tasks.brakes].sort(),
    );
    const actions = (id: string) =>
      sqlValue(`
        select coalesce(string_agg(action || ' ' || (actor = '${shop.members.manager.id}'), ',' order by id), '')
        from platform.audit_events where entity = 'maintenance_job_tasks' and entity_id = '${id}';`);
    expect(actions(after[tasks.oil]!)).toBe("insert false");
    expect(actions(after[tasks.brakes]!)).toBe("insert false,update true");
    expect(actions(after[tasks.battery]!)).toBe("insert true");
    expect(actions(before[tasks.belt]!)).toBe("insert false,delete true");
  });

  it("task_not_found, another shop's too; an archived one only if the job has it already (P0001)", async () => {
    const own = (
      await ok(saveTask(db("owner"), shop.id, { name: "Polish mirrors" }))
    ).task_id as string;
    const [has, hasNot] = [
      await opened({ tasks: [{ task_id: own }] }),
      await opened(),
    ];
    asOwner(
      `update platform.service_tasks set archived_at = now() where id = '${own}';`,
    );
    const theirs = (await builtInTasks(newYork)).oil;
    await unchanged(shop.id, async () => {
      for (const id of [NO_SUCH, theirs])
        await refused(
          save(form(hasNot, { tasks: [{ task_id: id }] })),
          "task_not_found",
          "P0001",
        );
      await refused(
        save(form(hasNot, { tasks: [{ task_id: own }] })),
        "task_archived",
        "P0001",
      );
    });
    await ok(save(form(has, { tasks: [{ task_id: own, note: "Still" }] })));
    expect(tasksOf(has.job)).toEqual([`${own} Still - -`]);
  });

  it("a job keeps a task or a note: nothing_done, open or finished, before the hold's own refusals", async () => {
    const [open, noted, finished] = [
      await opened(),
      await opened({ notes: "Rattles" }),
      await done(),
    ];
    await unchanged(shop.id, async () => {
      await no(save(form(open, { tasks: [] })), "nothing_done");
      await no(save(form(open, { tasks: [], notes: " " })), "nothing_done");
      await no(save(form(finished, { tasks: [] })), "nothing_done");
      await no(
        save(
          form(open, {
            tasks: [],
            hold: true,
            hold_until: "2020-01-01T00:00:00Z",
            hold_seen: null,
          }),
        ),
        "nothing_done",
      );
    });
    await ok(save(form(noted, { tasks: [] })));
    expect(tasksOf(noted.job)).toEqual([]);
    await no(save(form(noted, { notes: null })), "nothing_done");
    await ok(save(form(finished, { tasks: [], notes: "Only a look" })));
  });
});

describe("a finished job", () => {
  it.each(JOB_ROLES)(
    "%s takes a task off it: the answer names it, and the audit log has who, the task and the day it was done",
    async (role) => {
      const j = await done({
        tasks: [{ task_id: tasks.oil }, { task_id: tasks.brakes }],
      });
      const was = jobRow(j.job);
      const log = logOf(j.unit);
      const a = await ok(save(form(j, { tasks: oil() }), role));
      expect(a).toMatchObject({
        status: "done",
        removed_from_finished: [tasks.brakes],
      });
      expect(
        json<unknown>(`
          select json_agg(json_build_object('actor', e.actor, 'task', e.before ->> 'task_id',
            'done_on', e.before ->> 'done_on', 'km', (e.before ->> 'done_km')::numeric))
          from platform.audit_events e
          where e.tenant_id = '${shop.id}' and e.entity = 'maintenance_job_tasks'
            and e.action = 'delete' and e.before ->> 'job_id' = '${j.job}';`),
      ).toEqual([
        {
          actor: shop.members[role].id,
          task: tasks.brakes,
          done_on: was.done_on,
          km: 13_050,
        },
      ]);
      // Its day, its km, its state and the vehicle's log stay.
      const row = jobRow(j.job);
      expect({ ...row, updated_at: null }).toEqual({
        ...was,
        updated_at: null,
      });
      expect(logOf(j.unit)).toEqual(log);
      expect(kmOf(j.unit)).toBe(13_050);
    },
  );

  it("several taken off: each is named, in id order; an added one is done on the job's own day at its km", async () => {
    const j = await done({
      tasks: [
        { task_id: tasks.oil },
        { task_id: tasks.brakes },
        { task_id: tasks.belt },
      ],
    });
    const a = await ok(
      save(form(j, { tasks: [{ task_id: tasks.battery }] })),
    );
    expect(a.removed_from_finished).toEqual(
      [tasks.oil, tasks.brakes, tasks.belt].sort(),
    );
    expect(tasksOf(j.job)).toEqual([
      `${tasks.battery} - ${jobRow(j.job).done_on} 13050.0`,
    ]);
  });

  it("M: oil taken off the newer job counts from the older one again; put back, from the newer", async () => {
    const product = await addModel(shop);
    await ok(
      saveSchedule(db("owner"), shop.id, {
        product_id: product,
        tasks: [{ task_id: tasks.oil, enabled: true, every_km: 3_000 }],
      }),
    );
    const unit = await bike(shop, product, 9_000);
    const jobs: string[] = [];
    for (const km of [10_000, 13_000])
      jobs.push(
        (
          await ok(
            logJob(db("staff"), shop.id, {
              unit_id: unit,
              tasks: oil(),
              notes: "x",
              odometer_km: km,
            }),
          )
        ).job_id as string,
      );
    const counted = async () =>
      (await basisOf(db("owner"), shop.id, [unit])).units[0]!.tasks[0]!
        .counted_from;
    expect(await counted()).toMatchObject({ km: 13_000 });
    const whole = await counted();
    await ok(save(form({ job: jobs[1]! }, { tasks: [] })));
    expect(await counted()).toMatchObject({ km: 10_000 });
    await ok(save(form({ job: jobs[1]! }, { tasks: oil() })));
    expect(await counted()).toEqual(whole);
  });
});

describe("costs", () => {
  it("who may send one: owner, manager, mechanic; staff with the shop's setting; nobody with tracking off. Without a cost key it saves", async () => {
    const j = await opened({ parts_cost: 45_000, labour_cost: 20_000 });
    for (const role of ["owner", "manager", "mechanic"] as Role[])
      await ok(save(form(j, { parts_cost: 46_000 }), role));
    try {
      for (const cost of [{ parts_cost: 1 }, { labour_cost: null }]) {
        await unchanged(shop.id, () =>
          no(save(form(j, cost), "staff"), "cost_not_allowed"),
        );
      }
      await ok(save(form(j, { notes: "No cost" }), "staff"));
      costSettings(shop.id, true, true);
      await ok(save(form(j, { parts_cost: 47_000 }), "staff"));
      costSettings(shop.id, false, true);
      await unchanged(shop.id, async () => {
        for (const role of JOB_ROLES)
          await no(save(form(j, { parts_cost: null }), role), "costs_off");
      });
      await ok(save(form(j, { notes: "Still saves" }), "owner"));
    } finally {
      costSettings(shop.id, true, false);
    }
    expect(costOf(j.job)).toEqual({
      currency: "THB",
      parts_cost: 47_000,
      labour_cost: 20_000,
      first_parts_cost: 45_000,
      first_labour_cost: 20_000,
    });
  });

  it("the cost check comes after the shape and before the job is looked for", async () => {
    await refused(
      save({ id: NO_SUCH, parts_cost: 1 }, "staff"),
      "invalid_request",
      "22023",
    );
    await no(
      save(
        {
          id: NO_SUCH,
          expected_updated_at: "2026-12-01T00:00:00Z",
          parts_cost: 1,
        },
        "staff",
      ),
      "cost_not_allowed",
    );
  });

  it("added later, on a finished job too: the first amounts stay empty; both cleared, the row goes, and the currency with it", async () => {
    for (const j of [await opened(), await done()]) {
      await ok(save(form(j, { labour_cost: 300 }), "mechanic"));
      expect(costOf(j.job)).toEqual({
        currency: "THB",
        parts_cost: null,
        labour_cost: 300,
        first_parts_cost: null,
        first_labour_cost: null,
      });
      await ok(
        save(form(j, { parts_cost: 0, labour_cost: null }), "mechanic"),
      );
      expect(costOf(j.job)).toMatchObject({ parts_cost: 0, labour_cost: null });
      await ok(save(form(j, { parts_cost: null }), "mechanic"));
      expect(costOf(j.job)).toBeNull();
    }
  });

  it("L: changed or cleared after the opening: the first amounts stay, and the opening sent again is still the same call", async () => {
    const opening = {
      unit_id: await bike(shop, model),
      tasks: oil(),
      idempotency_key: key(),
      parts_cost: 45_000,
      labour_cost: 20_000,
    };
    const { job_id } = await ok(openJob(db("mechanic"), shop.id, opening));
    const j = { job: job_id as string };
    await ok(
      save(form(j, { parts_cost: null, labour_cost: null }), "manager"),
    );
    expect(costOf(j.job)).toMatchObject({
      parts_cost: null,
      labour_cost: null,
      first_parts_cost: 45_000,
      first_labour_cost: 20_000,
    });
    await unchanged(shop.id, async () => {
      expect(
        await ok(openJob(db("mechanic"), shop.id, opening)),
      ).toMatchObject({ repeat: true, job_id });
      await no(
        openJob(db("mechanic"), shop.id, { ...opening, parts_cost: 46_000 }),
        "key_reused",
      );
    });
  });
});

describe("the hold", () => {
  const FAR = "2037-06-01T00:00:00Z";

  it("no hold key: a running, an ended and no hold all stay as they are", async () => {
    const jobs = [
      await heldJob(ago("2 hours"), ahead("2 hours")),
      await heldJob(ago("2 hours"), ago("1 hour")),
      await opened(),
    ];
    for (const j of jobs) {
      const was = blocksOf(j.unit);
      const { block_id } = jobRow(j.job);
      const a = await ok(save(form(j, { notes: "Only a note" })));
      expect(blocksOf(j.unit)).toEqual(was);
      expect(jobRow(j.job)).toMatchObject({ block_id, earlier_block_ids: [] });
      expect((a.hold as Hold | null)?.block_id ?? null).toBe(block_id);
    }
  });

  it("hold: false ends a running one at this whole minute, deletes one not begun, leaves an ended one and none", async () => {
    const [running, coming, ended, none] = [
      await heldJob(ago("2 hours"), null),
      await heldJob(ahead("20 minutes"), null),
      await heldJob(ago("2 hours"), ago("1 hour")),
      await opened(),
    ];
    const before = minute();
    const a = await ok(save(form(running, { hold: false })));
    const until = blockRow(running.hold!.block_id)!.until;
    expect([before, minute()]).toContain(until);
    expect(same((a.hold as Hold).until)).toBe(until);
    expect(jobRow(running.job)).toMatchObject({
      status: "open",
      block_id: running.hold!.block_id,
    });

    expect((await ok(save(form(coming, { hold: false })))).hold).toBeNull();
    expect(blocksOf(coming.unit)).toEqual([]);
    expect(jobRow(coming.job).block_id).toBeNull();

    const was = blocksOf(ended.unit);
    await ok(save(form(ended, { hold: false })));
    expect(blocksOf(ended.unit)).toEqual(was);
    expect((await ok(save(form(none, { hold: false })))).hold).toBeNull();
  });

  it("hold_until null: a running one is open-ended, in the same block; an open-ended one stays", async () => {
    const j = await heldJob(ago("2 hours"), ahead("2 hours"));
    const was = blockRow(j.hold!.block_id)!;
    for (let i = 0; i < 2; i++) {
      const a = await ok(save(await holding(j, null)));
      expect(a.hold).toMatchObject({ block_id: was.id, until: null });
      expect(blocksOf(j.unit)).toEqual([{ ...was, until: null }]);
    }
    expect(jobRow(j.job).earlier_block_ids).toEqual([]);
  });

  it.each([
    ["open-ended", null],
    ["dated", FAR],
  ])(
    "an ended one, or none, with a new end (%s): a new block from now; the ended one is kept as earlier",
    async (_, until) => {
      const [ended, none] = [
        await heldJob(ago("3 hours"), ago("2 hours")),
        await opened(),
      ];
      for (const j of [ended, none]) {
        const was = blocksOf(j.unit);
        const before = instant("clock_timestamp()");
        const a = await ok(save(await holding(j, until)));
        const hold = a.hold as Hold;
        const now = blocksOf(j.unit);
        expect(now.slice(0, -1)).toEqual(was);
        expect(now.at(-1)).toMatchObject({
          id: hold.block_id,
          kind: "downtime",
          from: same(hold.from),
          until: until && same(until),
        });
        expect(now.at(-1)!.from >= before).toBe(true);
        expect(jobRow(j.job)).toMatchObject({
          block_id: hold.block_id,
          earlier_block_ids: was.map((b) => b.id),
        });
      }
    },
  );

  it("a third hold: both ended ones are kept, in order", async () => {
    const j = await heldJob(ago("5 hours"), ago("4 hours"));
    const second = (await ok(save(await holding(j, null)))).hold as Hold;
    setBlock(second.block_id, ago("3 hours"), ago("2 hours"));
    const third = (await ok(save(await holding(j, null)))).hold as Hold;
    expect(jobRow(j.job)).toMatchObject({
      block_id: third.block_id,
      earlier_block_ids: [j.hold!.block_id, second.block_id],
    });
  });

  it("the same minute as the stored end: no change, running or ended (N, fault 4)", async () => {
    for (const [from, end] of [
      [ago("2 hours"), "date_trunc('minute', clock_timestamp()) + interval '2 hours 30.5 seconds'"],
      [ago("26 hours"), "date_trunc('minute', clock_timestamp()) - interval '20 hours' + interval '30.5 seconds'"],
    ] as const) {
      const j = await heldJob(from, end);
      const was = blocksOf(j.unit);
      for (const until of [
        iso(`date_trunc('minute', '${was[0]!.until}'::timestamptz)`),
        iso(
          `date_trunc('minute', '${was[0]!.until}'::timestamptz) + interval '59 seconds'`,
        ),
      ]) {
        await ok(save(await holding(j, until, { notes: until })));
        expect(jobRow(j.job).notes).toBe(until);
      }
      expect(blocksOf(j.unit)).toEqual(was);
      expect(jobRow(j.job).earlier_block_ids).toEqual([]);
    }
  });

  it("an end at or before now, or at or before the hold's start: hold_until_past, with the earliest", async () => {
    const [running, coming, ended, none] = [
      await heldJob(ago("2 hours"), ahead("2 hours")),
      await heldJob(ahead("2 hours"), ahead("4 hours")),
      await heldJob(ago("3 hours"), ago("2 hours")),
      await opened(),
    ];
    const past = iso(ago("5 minutes"));
    await unchanged(shop.id, async () => {
      for (const j of [running, ended, none]) {
        const a = await no(save(await holding(j, past)), "hold_until_past");
        expect(Object.keys(a).sort()).toEqual(["earliest", "ok", "reason"]);
        expect(
          Math.abs(Date.parse(String(a.earliest)) - Date.now()),
        ).toBeLessThan(60_000);
      }
      const start = blockRow(coming.hold!.block_id)!.from;
      for (const until of [iso(ahead("1 hour")), start]) {
        const a = await no(save(await holding(coming, until)), "hold_until_past");
        expect(same(a.earliest)).toBe(start);
      }
    });
  });

  it("shortened: no other check, on a vehicle marked lost or out of the fleet too", async () => {
    const j = await heldJob(ago("2 hours"), ahead("5 hours"));
    const until = iso(ahead("1 hour"));
    asOwner(`
      begin; set local session_replication_role = replica;
      update platform.units set status = 'sold' where id = '${j.unit}'; commit;`);
    const a = await ok(save(await holding(j, until)));
    expect(same((a.hold as Hold).until)).toBe(until);
    expect(blocksOf(j.unit)).toMatchObject([{ id: j.hold!.block_id, until }]);
  });

  it("the same end sent again on a vehicle out of the fleet is no change: open-ended, and dated", async () => {
    for (const end of [null, ahead("5 hours")]) {
      const j = await heldJob(ago("2 hours"), end);
      asOwner(`
        begin; set local session_replication_role = replica;
        update platform.units set status = 'sold' where id = '${j.unit}'; commit;`);
      const was = blocksOf(j.unit);
      await ok(save(await holding(j, was[0]!.until)));
      expect(blocksOf(j.unit)).toEqual(was);
    }
  });

  it("lengthened: the same block, a later end", async () => {
    const j = await heldJob(ago("2 hours"), ahead("1 hour"));
    const was = blockRow(j.hold!.block_id)!;
    const a = await ok(save(await holding(j, FAR)));
    expect(blocksOf(j.unit)).toEqual([{ ...was, until: same(FAR) }]);
    expect((a.hold as Hold).block_id).toBe(was.id);
    expect(jobRow(j.job).earlier_block_ids).toEqual([]);
  });

  /** A vehicle with a booking of May 2037, and its block. */
  async function booked(day: number, action: "reserve" | "hold" = "reserve") {
    const v = await vehicle(shop);
    const d = (n: number) => new Date(Date.UTC(2037, 4, n, 2));
    const o = await order(
      shop,
      [{ product: v.id, unit: v.units[0]!, from: d(day), to: d(day + 2) }],
      { action },
    );
    return { unit: v.units[0]!, o, block: blocksOf(v.units[0]!)[0]! };
  }

  it("C: a booking right behind it: up to its start the hold may go, one minute further is unit_taken, naming it and the time that is free", async () => {
    const { unit, o, block } = await booked(4);
    const j = await opened({ hold: true, hold_until: "2037-05-01T00:00:00Z" }, unit);
    const over = iso(`'${block.from}'::timestamptz + interval '1 minute'`);
    await unchanged(shop.id, async () => {
      for (const until of [over, null, FAR]) {
        const a = await no(save(await holding(j, until)), "unit_taken");
        expect(a.conflict).toMatchObject({
          kind: "booking",
          order_id: o.orderId,
          out: false,
        });
        expect(same(a.free_until)).toBe(block.from);
      }
      const mechanic = await no(
        save(await holding(j, null), "mechanic"),
        "unit_taken",
      );
      expect(mechanic.conflict).toMatchObject({ order_id: null });
      expect(
        (mechanic.conflict as { order_number: unknown }).order_number,
      ).not.toBeNull();
    });
    await ok(save(await holding(j, block.from)));
    expect(blockRow(j.hold!.block_id)!.until).toBe(block.from);
    // At its limit now: the refusal still says until when it is free.
    expect(
      same((await no(save(await holding(j, over)), "unit_taken")).free_until),
    ).toBe(block.from);
  });

  it("a new hold after an ended one, with a booking behind it: the same refusal, and to its start it works", async () => {
    const { unit, block } = await booked(10);
    const j = await opened({ hold: true, hold_until: "2037-05-01T00:00:00Z" }, unit);
    setBlock(j.hold!.block_id, ago("3 hours"), ago("2 hours"));
    await unchanged(shop.id, async () => {
      const a = await no(save(await holding(j, null)), "unit_taken");
      expect(same(a.free_until)).toBe(block.from);
    });
    await ok(save(await holding(j, block.from)));
    expect(blocksOf(unit)).toHaveLength(3);
  });

  it("a website's or staff's hold that ran out, plain downtime and another job's hold, in the way of a longer hold: each by its kind", async () => {
    const { unit, o } = await booked(16, "hold");
    runOut(o.orderId);
    const a = await opened({ hold: true, hold_until: "2037-05-01T00:00:00Z" }, unit);
    expect(
      (await no(save(await holding(a, null)), "unit_taken")).conflict,
    ).toMatchObject({ kind: "hold", expired: true });

    const b = await heldJob(ago("1 hour"), ahead("1 hour"));
    downtime(shop, b.unit, ahead("3 hours"), ahead("4 hours"));
    expect(
      (await no(save(await holding(b, null)), "unit_taken")).conflict,
    ).toMatchObject({ kind: "downtime", job_id: null });

    const c = await heldJob(ago("3 hours"), ago("2 hours"));
    const other = await opened({ hold: true, hold_until: null }, c.unit);
    expect(await no(save(await holding(c, null)), "unit_taken")).toMatchObject({
      free_until: null,
      conflict: { kind: "job", job_id: other.job },
    });
    // The every-minute job clears it otherwise, under a later unchanged().
    sqlValue(`select platform_private.release_expired_holds(now(), '${shop.id}');`);
  });

  it("out on a rental: a new hold is unit_taken, out: true; a note is saved", async () => {
    const v = await vehicle(shop, 1, { after: 30 });
    const span = between(-120, 420);
    const o = await order(shop, [
      { product: v.id, unit: v.units[0]!, from: span.start, to: span.end },
    ]);
    asBookedBefore(o.orderId, { after: 30 });
    expect(await answer(pickUp(db("staff"), shop, o.orderId))).toMatchObject({
      ok: true,
    });
    const j = await opened({}, v.units[0]!);
    await unchanged(shop.id, async () => {
      expect(
        await no(save(await holding(j, null)), "unit_taken"),
      ).toMatchObject({ free_until: null, conflict: { out: true } });
    });
    await ok(save(form(j, { notes: "On its return" })));
    // Back: the new hold starts behind the return's buffer.
    expect(
      await answer(returnRental(db("staff"), shop, o.orderId, o.rentalIds[0]!)),
    ).toMatchObject({ ok: true });
    const hold = (await ok(save(await holding(j, null)))).hold as Hold;
    const [buffer, mine] = blocksOf(j.unit);
    expect(same(hold.from)).toBe(mine!.from);
    expect(mine!.from >= buffer!.until!).toBe(true);
    // Lengthening one that has not begun, the buffer before it.
    await ok(save(await holding(j, FAR)));
    await ok(save(await holding(j, null)));
    expect(blocksOf(j.unit)).toHaveLength(2);
  });

  /** A vehicle whose rental was picked up two hours ago. */
  async function out() {
    const v = await vehicle(shop, 1, { after: 30 });
    const unit = v.units[0]!;
    const span = between(-120, 420);
    const o = await order(shop, [
      { product: v.id, unit, from: span.start, to: span.end },
    ]);
    asBookedBefore(o.orderId, { after: 30 });
    const done = async (called: Parameters<typeof answer>[0]) =>
      expect(await answer(called)).toMatchObject({ ok: true });
    await done(pickUp(db("staff"), shop, o.orderId));
    return {
      unit,
      o,
      back: () =>
        done(returnRental(db("staff"), shop, o.orderId, o.rentalIds[0]!)),
      undo: () =>
        done(revertReturn(db("staff"), shop, o.orderId, o.rentalIds[0]!)),
    };
  }

  it("not begun yet, behind a returned rental's buffer: lengthened and shortened from its own start, and ended by removing it", async () => {
    const rental = await out();
    await rental.back();
    const j = await opened({ hold: true, hold_until: null }, rental.unit);
    const [buffer, made] = blocksOf(j.unit);
    expect(made!.from > iso("clock_timestamp()")).toBe(true);
    expect(made!.from >= buffer!.until!).toBe(true);
    const start = `'${made!.from}'::timestamptz`;
    // Open-ended to dated is shorter; then longer, dated and open-ended.
    for (const until of [
      iso(`${start} + interval '2 hours'`),
      iso(`${start} + interval '1 hour'`),
      iso(`${start} + interval '3 hours'`),
      null,
    ]) {
      const a = await ok(save(await holding(j, until)));
      expect(a.hold).toMatchObject({ block_id: made!.id });
      expect(blocksOf(j.unit)).toEqual([buffer, { ...made!, until }]);
    }
    // Later than now, but not than its start.
    const early = await no(
      save(
        await holding(
          j,
          iso("clock_timestamp() + interval '5 minutes'"),
        ),
      ),
      "hold_until_past",
    );
    expect(same(early.earliest)).toBe(made!.from);
    expect((await ok(save(form(j, { hold: false })))).hold).toBeNull();
    expect(blocksOf(j.unit)).toEqual([buffer]);
    expect(jobRow(j.job)).toMatchObject({
      status: "open",
      block_id: null,
      earlier_block_ids: [],
    });
  });

  it("running on a vehicle that is out again, a late return undone: longer is unit_taken, out: true; shorter and ending it work", async () => {
    const rental = await out();
    await rental.back();
    // Booked to end 90 minutes ago, buffer to an hour ago; back 30 ago.
    setBlock(blocksOf(rental.unit)[0]!.id, ago("2 hours"), ago("30 minutes"));
    asOwner(`
      begin; set local session_replication_role = replica;
      update platform.reservations set starts_at = ${ago("4 hours")}, ends_at = ${ago("90 minutes")},
        block_period = tstzrange(${ago("5 hours")}, ${ago("60 minutes")}, '[)')
      where id = '${rental.o.reservationIds[0]}';
      commit;`);
    const j = await opened(
      { hold: true, hold_until: iso(ahead("5 hours")) },
      rental.unit,
    );
    // Begun a while ago, so that ending it does not remove it.
    const { until } = blockRow(j.hold!.block_id)!;
    setBlock(j.hold!.block_id, ago("20 minutes"), `'${until}'`);
    await rental.undo();
    await unchanged(shop.id, async () => {
      for (const longer of [iso(ahead("6 hours")), null])
        expect(
          await no(save(await holding(j, longer)), "unit_taken"),
        ).toMatchObject({
          free_until: null,
          conflict: { kind: "booking", order_id: rental.o.orderId, out: true },
        });
    });
    const shorter = iso(ahead("1 hour"));
    await ok(save(await holding(j, shorter)));
    expect(blockRow(j.hold!.block_id)!.until).toBe(shorter);
    await ok(save(form(j, { hold: false })));
    expect(
      blockRow(j.hold!.block_id)!.until! <= iso("clock_timestamp()"),
    ).toBe(true);
  });

  it.each(["sold", "retired", "lost"])(
    "H: a vehicle %s: a note works; a new or a longer hold is unit_not_in_fleet",
    async (status) => {
      const [running, none] = [
        await heldJob(ago("2 hours"), ahead("2 hours")),
        await opened(),
      ];
      for (const j of [running, none])
        asOwner(`
          begin; set local session_replication_role = replica;
          update platform.units set status = '${status}' where id = '${j.unit}'; commit;`);
      await unchanged(shop.id, async () => {
        for (const j of [running, none])
          for (const until of [null, FAR])
            await no(save(await holding(j, until)), "unit_not_in_fleet");
      });
      for (const j of [running, none])
        await ok(save(form(j, { notes: "Sold as it is" })));
      await ok(save(form(running, { hold: false })));
    },
  );
});

describe("the hold as the form saw it (fault 4, point 5)", () => {
  it("T: ended, shortened, moved or removed since: hold true with the old hold is stale, with nothing put back; a note alone is saved", async () => {
    const changes: Record<string, (j: Open) => Promise<unknown> | unknown> = {
      ended: (j) => setBlock(j.hold!.block_id, ago("2 hours"), ago("1 minute")),
      shortened: (j) =>
        setBlock(j.hold!.block_id, ago("2 hours"), ahead("1 hour")),
      moved: async (j) =>
        asOwner(
          `update platform.unit_blocks set unit_id = '${await bike(shop, model)}' where id = '${j.hold!.block_id}';`,
        ),
      removed: (j) =>
        asOwner(
          `delete from platform.unit_blocks where id = '${j.hold!.block_id}';`,
        ),
    };
    for (const [what, change] of Object.entries(changes)) {
      const j = await heldJob(ago("2 hours"), ahead("5 hours"));
      const hold_seen = await shown(j);
      await change(j);
      const blocks = blocksOf(j.unit);
      await unchanged(shop.id, async () => {
        for (const hold_until of [null, "2037-06-01T00:00:00Z"])
          expect(
            await no(
              save(form(j, { hold: true, hold_until, hold_seen })),
              "stale",
            ),
            what,
          ).toEqual({ ok: false, reason: "stale" });
      });
      await ok(save(form(j, { notes: "Only a note" })));
      expect(blocksOf(j.unit), what).toEqual(blocks);
    }
  });

  it("null for a hold that is there, a hold for none, another block's id, another end: stale. The same instant in another zone matches", async () => {
    const [j, none] = [
      await heldJob(ago("2 hours"), "'2037-06-01T00:00:00.123456Z'"),
      await opened(),
    ];
    const seen = { block_id: j.hold!.block_id, until: "2037-06-01T00:00:00.123456Z" };
    await unchanged(shop.id, async () => {
      for (const hold_seen of [
        null,
        { ...seen, block_id: NO_SUCH },
        { ...seen, until: null },
        // What a JavaScript Date makes of it.
        { ...seen, until: "2037-06-01T00:00:00.123Z" },
      ])
        await no(
          save(form(j, { hold: true, hold_until: null, hold_seen })),
          "stale",
        );
      await no(
        save(form(none, { hold: true, hold_until: null, hold_seen: seen })),
        "stale",
      );
    });
    await ok(
      save(
        form(j, {
          hold: true,
          hold_until: null,
          hold_seen: { ...seen, until: "2037-06-01T07:00:00.123456+07:00" },
        }),
      ),
    );
  });

  it("T (point 5): its block is on another vehicle, the old id still stored: the form saw none and sends null, and a new hold is made; the moved block stays, forgotten", async () => {
    const [made, noted] = [
      await heldJob(ago("2 hours"), null),
      await heldJob(ago("2 hours"), null),
    ];
    for (const j of [made, noted]) {
      const elsewhere = await bike(shop, model);
      asOwner(
        `update platform.unit_blocks set unit_id = '${elsewhere}' where id = '${j.hold!.block_id}';`,
      );
      const was = blockRow(j.hold!.block_id);
      expect(jobRow(j.job).block_id).toBe(j.hold!.block_id);
      expect(await shown(j)).toBeNull();
      const a = await ok(
        save(
          j === made
            ? await holding(j, null)
            : form(j, { notes: "Only a note" }),
        ),
      );
      const now = (a.hold as Hold | null)?.block_id ?? null;
      expect(now === null).toBe(j === noted);
      expect(now).not.toBe(was!.id);
      expect(blockRow(j.hold!.block_id)).toEqual(was);
      expect(jobRow(j.job)).toMatchObject({
        block_id: now,
        earlier_block_ids: [],
      });
    }
  });

  it("hold: false from an old form, after End downtime shortened the hold: it stays as it is, and the rest is saved", async () => {
    const j = await heldJob(ago("2 hours"), ahead("5 hours"));
    const old = form(j, { hold: false, notes: "Ready" });
    const { data, error } = await db("mechanic")
      .from("unit_blocks")
      .update({ period: `[${iso(ago("2 hours"))},${iso(ago("10 minutes"))})` })
      .eq("id", j.hold!.block_id)
      .select("id");
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    const was = blocksOf(j.unit);
    const a = await ok(save(old));
    expect(blocksOf(j.unit)).toEqual(was);
    expect(same((a.hold as Hold).until)).toBe(was[0]!.until);
    expect(jobRow(j.job)).toMatchObject({
      notes: "Ready",
      block_id: j.hold!.block_id,
    });
  });

  it("hold: false on a hold moved to another vehicle leaves it alone there", async () => {
    const j = await heldJob(ago("2 hours"), null);
    const elsewhere = await bike(shop, model);
    asOwner(
      `update platform.unit_blocks set unit_id = '${elsewhere}' where id = '${j.hold!.block_id}';`,
    );
    await ok(save(form(j, { hold: false })));
    expect(blocksOf(elsewhere)).toMatchObject([{ until: null }]);
  });
});

describe("after a replaced hold", () => {
  it("S: void_job() removes both blocks; closing ends only the new one and leaves the earlier", async () => {
    const [voided, closed] = [
      await heldJob(ago("3 hours"), ago("2 hours")),
      await heldJob(ago("3 hours"), ago("2 hours")),
    ];
    for (const j of [voided, closed]) {
      const hold = (await ok(save(await holding(j, null)))).hold as Hold;
      setBlock(hold.block_id, ago("1 hour"), null);
      expect(blocksOf(j.unit)).toHaveLength(2);
    }
    const first = blockRow(closed.hold!.block_id);
    await ok(
      closeJob(db("staff"), shop.id, {
        ...form(closed),
        odometer_km: 13_050,
      }),
    );
    expect(blockRow(closed.hold!.block_id)).toEqual(first);
    expect(blocksOf(closed.unit)[1]!.until).not.toBeNull();
    for (const j of [voided, closed]) {
      const a = await ok(voidJob(db("manager"), shop.id, j.job));
      expect(a.hold_removed).toBe(true);
      expect(blocksOf(j.unit)).toEqual([]);
    }
  });

  it("S: an undone return with both of a job's holds in its way names the job once, from the first to the last; voided, the undo works", async () => {
    const v = await vehicle(shop, 1, { after: 30 });
    const unit = v.units[0]!;
    const span = between(-120, 420);
    const o = await order(shop, [
      { product: v.id, unit, from: span.start, to: span.end },
    ]);
    asBookedBefore(o.orderId, { after: 30 });
    expect(await answer(pickUp(db("staff"), shop, o.orderId))).toMatchObject({
      ok: true,
    });
    expect(
      await answer(returnRental(db("staff"), shop, o.orderId, o.rentalIds[0]!)),
    ).toMatchObject({ ok: true });
    setBlock(blocksOf(unit)[0]!.id, ago("2 hours"), ago("50 minutes"));
    const j = await opened({ hold: true, hold_until: null }, unit);
    setBlock(j.hold!.block_id, ago("40 minutes"), ago("30 minutes"));
    const second = (await ok(save(await holding(j, null)))).hold as Hold;
    const undo = () =>
      answer(revertReturn(db("staff"), shop, o.orderId, o.rentalIds[0]!));
    const a = await undo();
    expect(a).toMatchObject({ ok: false, reason: "unit_taken" });
    const way = a.in_the_way as { jobs: (Hold & { job_id: string })[] };
    expect(way.jobs).toHaveLength(1);
    expect(way.jobs[0]).toMatchObject({ job_id: j.job, until: null });
    expect(same(way.jobs[0]!.from)).toBe(blockRow(j.hold!.block_id)!.from);
    // Only the earlier one in the way: named still.
    asOwner(
      `delete from platform.unit_blocks where id = '${second.block_id}';`,
    );
    expect(await undo()).toMatchObject({
      in_the_way: { jobs: [{ job_id: j.job }], others: false },
    });
    await no(voidJob(db("staff"), shop.id, j.job), "not_allowed");
    await ok(voidJob(db("owner"), shop.id, j.job));
    expect(await undo()).toMatchObject({ ok: true });
  });

  it("the audit log keeps every change of a hold, with who made it", async () => {
    const j = await heldJob(ago("2 hours"), ahead("2 hours"));
    await ok(save(await holding(j, null), "mechanic"));
    await ok(save(form(j, { hold: false }), "manager"));
    const second = (await ok(save(await holding(j, null), "staff")))
      .hold as Hold;
    const trail = (id: string) =>
      json<{ action: string; actor: string }[]>(`
        select json_agg(json_build_object('action', action, 'actor', actor) order by id)
        from platform.audit_events where entity = 'unit_blocks' and entity_id = '${id}' and actor is not null;`);
    const who = shop.members;
    expect(trail(j.hold!.block_id)).toEqual([
      { action: "insert", actor: who.mechanic.id },
      { action: "update", actor: who.mechanic.id },
      { action: "update", actor: who.manager.id },
    ]);
    expect(trail(second.block_id)).toEqual([
      { action: "insert", actor: who.staff.id },
    ]);
  });
});

describe("the source: what no behaviour test can show", () => {
  const body = () =>
    sql(
      `select prosrc from pg_proc where oid = 'platform.save_job'::regproc;`,
    )
      .out.replace(/--[^\n]*/g, "")
      .replace(/\s+/g, " ");

  it("the vehicle's lock, the block nowait, then the job's row for no key update; try_again for a lock not had, a deadlock and an overlap", () => {
    const text = body();
    const at = [
      "platform_private.lock_units(",
      "for update nowait",
      "for no key update;",
    ].map((x) => text.indexOf(x));
    expect(at.every((i) => i > 0)).toBe(true);
    expect([...at].sort((a, b) => a - b)).toEqual(at);
    expect(text).toMatch(
      /when lock_not_available or deadlock_detected or exclusion_violation then return jsonb_build_object\('ok', false, 'reason', 'try_again'\)/,
    );
  });

  it("no helper of PR 1 changed (pins that can't be red)", () => {
    expect(
      sqlValue(`
        select string_agg(p.proname || ' ' || md5(p.prosrc), E'\\n' order by p.proname collate "C")
        from pg_proc p where p.pronamespace = 'platform_private'::regnamespace
          and p.proname in ('check_job', 'job_cost_refusal', 'job_hold_start', 'end_job_hold', 'write_job_parts');`).split(
        "\n",
      ),
    ).toEqual([
      "check_job fda99fcc320ca6a9906450de4324b7ac",
      "end_job_hold b3bcc81227ce0e11601b6c1c930897d7",
      "job_cost_refusal e46d8d6982a47348227f5355c71e475d",
      "job_hold_start 9eef31d1c2fac14f4a99be188a62a754",
      "write_job_parts 69d8d59d89930a03276b40a9f5a5175f",
    ]);
  });
});
