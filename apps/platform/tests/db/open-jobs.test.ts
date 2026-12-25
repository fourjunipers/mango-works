/**
 * Fleet care 5b PR 1: platform.open_jobs(), the read behind "this vehicle has
 * an open job" at pickup and on the Dashboard (migration
 * 20270101002500_platform_job_functions; issue 337). Its speed is in
 * open-jobs-speed.test.ts.
 *
 * Two shops of its own, one that changes from test to test only by vehicles
 * of the test's own, so each test asks about its own vehicles.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { roles, type Role } from "@/lib/roles";
import { asWritten } from "../as-written";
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
  addModel,
  asOwner,
  BANGKOK_SHOP,
  builtInTasks,
  NO_SUCH,
  ok,
  saveTask,
  service,
  type TaskCode,
} from "./fleet-care";
import {
  ago,
  ahead,
  bike,
  blockRow,
  closeJob,
  costSettings,
  downtime,
  everything,
  no,
  openJob,
  openJobs,
  same,
  setBlock,
  voidJob,
  type Job,
} from "./maintenance-jobs";

type Listed = {
  job_id: string;
  unit_id: string;
  unit_status: string;
  opened_at: string;
  updated_at: string;
  tasks: { task_id: string; code: string | null; name: string | null }[];
  has_note: boolean;
  hold: {
    state: string;
    block_id: string | null;
    from: string | null;
    until: string | null;
  };
};

let shop: TestTenant;
let other: TestTenant;
let stranger: TestUser;
let model: string;
let tasks: Record<TaskCode, string>;

const db = (role: Role) => shop.members[role].db;
const list = async (units: string[] | null | undefined, who = db("staff")) =>
  (await ok(openJobs(who, shop.id, units))).jobs as Listed[];
async function opened(job: Job = {}) {
  const unit = await bike(shop, model);
  const made = await ok(
    openJob(db("mechanic"), shop.id, {
      unit_id: unit,
      tasks: [{ task_id: tasks.oil }],
      ...job,
    }),
  );
  return {
    unit,
    job: made.job_id as string,
    at: made.updated_at as string,
    block: (made.hold as { block_id: string } | null)?.block_id ?? "",
  };
}
const held = () => opened({ hold: true, hold_until: null });

beforeAll(async () => {
  [shop, other, stranger] = await Promise.all([
    createTenant("open-jobs", BANGKOK_SHOP),
    createTenant("open-jobs-b", BANGKOK_SHOP),
    createUser("open-jobs-stranger"),
  ]);
  tasks = await builtInTasks(shop);
  model = await addModel(shop);
  costSettings(shop.id, true, true);
}, 120_000);

afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
  await deleteUser(stranger);
}, 120_000);

describe("who may read it", () => {
  it.each<Role>([...roles])("%s", async (role) => {
    const { unit, job } = await opened();
    const called = openJobs(db(role), shop.id, [unit]);
    if (role === "driver") await no(called, "not_allowed");
    else expect((await ok(called)).jobs).toMatchObject([{ job_id: job }]);
  });

  it("the server reads it; another shop's owner, a person with no shop and no shop at all are not_allowed; a signed-out visitor can't call it", async () => {
    const { unit, job } = await opened();
    expect(await list([unit], service)).toMatchObject([{ job_id: job }]);
    await no(openJobs(other.members.owner.db, shop.id), "not_allowed");
    await no(openJobs(stranger.db, shop.id), "not_allowed");
    await no(openJobs(db("owner"), null), "not_allowed");
    await no(openJobs(service, null), "not_allowed");
    await no(openJobs(service, NO_SUCH), "not_allowed");
    expect((await openJobs(anonClient(), shop.id)).error?.code).toBe("42501");
  });

  it("another shop's vehicle in the list is simply absent, for a member and for the server", async () => {
    const theirs = await bike(other, await addModel(other));
    await ok(
      openJob(other.members.owner.db, other.id, {
        unit_id: theirs,
        notes: "Theirs",
      }),
    );
    for (const who of [db("owner"), service])
      expect(await list([theirs, NO_SUCH], who)).toEqual([]);
  });
});

describe("its shape", () => {
  it("the whole answer of a job: no money, no customer, no note's text", async () => {
    const own = (
      await ok(saveTask(db("owner"), shop.id, { name: "Wash seat" }))
    ).task_id as string;
    const { unit, job, at, block } = await opened({
      tasks: [
        { task_id: own },
        { task_id: tasks.brakes, note: "SECRET task" },
        { task_id: tasks.oil },
      ],
      notes: "SECRET note",
      parts_cost: 987_654,
      hold: true,
      hold_until: "2037-05-01T00:00:00Z",
    });
    const a = await ok(openJobs(db("staff"), shop.id, [unit]));
    expect(Object.keys(a).sort()).toEqual(["as_of", "jobs", "ok"]);
    const text = JSON.stringify(a);
    expect(text).not.toContain("SECRET");
    expect(text).not.toMatch(asWritten("987654", "9876.54"));
    expect(a.jobs).toEqual([
      {
        job_id: job,
        unit_id: unit,
        unit_status: "active",
        opened_at: expect.any(String),
        updated_at: at,
        tasks: [
          { task_id: tasks.oil, code: "oil", name: null },
          { task_id: tasks.brakes, code: "brakes", name: null },
          { task_id: own, code: null, name: "Wash seat" },
        ],
        has_note: true,
        hold: {
          state: "running",
          block_id: block,
          from: expect.any(String),
          until: expect.any(String),
        },
      },
    ]);
    const [listed] = a.jobs as Listed[];
    expect(same(listed!.hold.from)).toBe(blockRow(block)!.from);
    expect(same(listed!.hold.until)).toBe("2037-05-01T00:00:00.000000Z");
  });

  it("a job with only a note, and one with only a task", async () => {
    const [a, b] = [
      await opened({ tasks: [], notes: "Rattles" }),
      await opened(),
    ];
    expect(await list([a.unit])).toMatchObject([{ tasks: [], has_note: true }]);
    expect(await list([b.unit])).toMatchObject([{ has_note: false }]);
  });

  it("updated_at is what close_job() takes back", async () => {
    const { unit, job } = await held();
    const [listed] = await list([unit]);
    await ok(
      closeJob(db("staff"), shop.id, {
        id: job,
        expected_updated_at: listed!.updated_at,
        odometer_km: 13_010,
      }),
    );
    expect(await list([unit])).toEqual([]);
  });

  it("it is a read: stable, a plan for every call, and it writes nothing", async () => {
    const before = everything(shop.id);
    await list(null);
    expect(everything(shop.id)).toBe(before);
    expect(
      sqlValue(
        `select provolatile::text || ' ' || array_to_string(proconfig, ',') from pg_proc where oid = 'platform.open_jobs'::regproc;`,
      ),
    ).toBe(
      's search_path="",lock_timeout=6s,plan_cache_mode=force_custom_plan',
    );
  });
});

describe("the hold's state", () => {
  const NONE = { state: "none", block_id: null, from: null, until: null };

  it("none; running, open or dated or not begun yet; ended", async () => {
    const plain = await opened();
    expect((await list([plain.unit]))[0]!.hold).toEqual(NONE);
    for (const [from, until, state] of [
      [ago("1 hour"), null, "running"],
      [ago("1 hour"), ahead("1 hour"), "running"],
      [ahead("1 hour"), null, "running"],
      [ago("2 hours"), ago("1 hour"), "ended"],
    ] as const) {
      const j = await held();
      setBlock(j.block, from, until);
      const [listed] = await list([j.unit]);
      expect(listed!.hold).toMatchObject({ state, block_id: j.block });
      expect(listed!.hold.until === null).toBe(until === null);
    }
  });

  it("removed by hand: none", async () => {
    const j = await held();
    asOwner(`delete from platform.unit_blocks where id = '${j.block}';`);
    expect((await list([j.unit]))[0]!.hold).toEqual(NONE);
  });

  it("moved to another vehicle (point 4): none, on the job's own vehicle; the other vehicle has no job", async () => {
    const j = await held();
    const elsewhere = await bike(shop, model);
    asOwner(
      `update platform.unit_blocks set unit_id = '${elsewhere}' where id = '${j.block}';`,
    );
    const jobs = await list([j.unit, elsewhere]);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ unit_id: j.unit, hold: NONE });
  });

  it("a block that is no downtime any more is no hold of the job", async () => {
    const j = await held();
    asOwner(
      `update platform.unit_blocks set kind = 'transfer' where id = '${j.block}';`,
    );
    expect((await list([j.unit]))[0]!.hold).toEqual(NONE);
  });
});

describe("which jobs", () => {
  it("open ones only: not a done, a void or a last-done one; downtime by hand is no job", async () => {
    const [open, done, voided] = [
      await opened(),
      await opened(),
      await opened(),
    ];
    await ok(
      closeJob(db("staff"), shop.id, {
        id: done.job,
        expected_updated_at: done.at,
        odometer_km: 13_010,
      }),
    );
    await ok(voidJob(db("owner"), shop.id, voided.job));
    const bare = await bike(shop, model);
    downtime(shop, bare, ago("1 hour"), null);
    const jobs = await list([open.unit, done.unit, voided.unit, bare]);
    expect(jobs.map((j) => j.job_id)).toEqual([open.job]);
  });

  it("on every vehicle, a sold, lost or retired one too, with its status", async () => {
    for (const status of ["sold", "lost", "retired", "maintenance"]) {
      const j = await opened();
      asOwner(
        `begin; set local session_replication_role = replica; update platform.units set status = '${status}' where id = '${j.unit}'; commit;`,
      );
      expect(await list([j.unit])).toMatchObject([{ unit_status: status }]);
    }
  });

  it("null and no list are the whole shop; an empty list is no vehicle; the oldest first", async () => {
    const [a, b] = [await opened(), await opened()];
    asOwner(
      `update platform.maintenance_jobs set opened_at = ${ago("400 days")} where id = '${b.job}';`,
    );
    expect((await list([a.unit, b.unit])).map((j) => j.job_id)).toEqual([
      b.job,
      a.job,
    ]);
    const whole = await list(null);
    expect(whole[0]!.job_id).toBe(b.job);
    expect(whole.map((j) => j.job_id)).toContain(a.job);
    expect(await list(undefined)).toEqual(whole);
    expect(whole).toHaveLength(
      Number(
        sqlValue(
          `select count(*) from platform.maintenance_jobs where tenant_id = '${shop.id}' and status = 'open';`,
        ),
      ),
    );
    expect(await list([])).toEqual([]);
  });

  it("two open jobs on one vehicle are both there", async () => {
    const a = await opened();
    const second = await ok(
      openJob(db("staff"), shop.id, { unit_id: a.unit, notes: "Also" }),
    );
    expect((await list([a.unit])).map((j) => j.job_id)).toEqual([
      a.job,
      second.job_id,
    ]);
  });
});
