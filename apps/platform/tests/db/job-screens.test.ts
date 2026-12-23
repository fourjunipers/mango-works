/**
 * Fleet care 6: the reads and the server actions of maintenance jobs
 * (lib/job-data.ts, fleet/job-actions.ts, the cost switches of
 * settings/fleet-care/actions.ts; issue 337), run as each signed-in member
 * against the real database. As in fleet-care-screens.test.ts, only the
 * session's cookie is stood in for. The job functions' own rules are held by
 * maintenance-jobs*.test.ts and save-job.test.ts.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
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
  asOwner,
  BANGKOK_SHOP,
  builtInTasks,
  dayAt,
  ownerLastDone,
  NO_SUCH,
  type TaskCode,
} from "./fleet-care";
import {
  ahead,
  ago,
  bike,
  blockRow,
  costOf,
  costSettings,
  everything,
  instant,
  jobRow,
  key,
  kmOf,
  setBlock,
  tasksOf,
} from "./maintenance-jobs";

const signedIn = vi.hoisted(() => ({
  user: null as null | { id: string; db: unknown },
  /** The database functions asked for, by name. */
  asked: [] as string[],
}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () =>
    new Proxy(signedIn.user!.db as Record<string, unknown>, {
      get: (db, name) => {
        const own = db[name as string];
        if (typeof own !== "function") return own;
        return (...args: unknown[]) => {
          if (name === "rpc") signedIn.asked.push(String(args[0]));
          return own.apply(db, args);
        };
      },
    }),
}));
vi.mock("@mango/db/auth/server", () => ({
  getSessionUser: async () => signedIn.user && { id: signedIn.user.id },
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

import {
  closeJobAction,
  editJobAction,
  logJobAction,
  startJobAction,
  voidJobAction,
} from "@/app/[tenant]/fleet/job-actions";
import { saveJobCostSettingAction } from "@/app/[tenant]/settings/fleet-care/actions";
import { getJobCostSettings, getUnitJobs } from "@/lib/job-data";
import { sendJob, type JobDb } from "@/lib/job-save";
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
const owner = <T>(run: () => Promise<T>) => as(member("owner"), run);
const NOT_FOUND = "NEXT_HTTP_ERROR_FALLBACK;404";
const NOT_ALLOWED = { ok: false, reason: "not_allowed" };
const OK = { ok: true };

/** A form's call, as the browser sends it. */
const sent = (job: object, part: object = {}) => ({
  unit: "km",
  currency: "THB",
  job,
  ...part,
});
const ticked = (...codes: TaskCode[]) =>
  codes.map((code) => ({ task_id: tasks[code], note: null }));
const done = (part: object = {}) => ({
  unit_id: unit,
  idempotency_key: key(),
  tasks: ticked("oil"),
  done_on: dayAt("Asia/Bangkok"),
  odometer_km: 13_000,
  ...part,
});
const begun = (part: object = {}) => ({
  unit_id: unit,
  idempotency_key: key(),
  tasks: ticked("oil"),
  ...part,
});
/** The vehicle's jobs as a page opened now shows them to `role`. */
const jobs = (role: Role = "owner") =>
  as(member(role), () => getUnitJobs(shop.id, unit));
const there = async () => {
  const [job] = await jobs();
  return { job: job!, id: job!.id, expected_updated_at: job!.updatedAt };
};

beforeAll(async () => {
  [shop, other, stranger] = await Promise.all([
    createTenant("job-screens", BANGKOK_SHOP),
    createTenant("job-screens-b", BANGKOK_SHOP),
    createUser("job-screens-stranger"),
  ]);
  model = await addModel(shop);
  tasks = await builtInTasks(shop);
}, 180_000);
beforeEach(async () => {
  unit = await bike(shop, model);
  costSettings(shop.id, true, false);
});
afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
  await deleteUser(stranger);
}, 60_000);

describe("who may save", () => {
  const workers: readonly Role[] = ["owner", "manager", "staff", "mechanic"];
  const cases: {
    name: string;
    may: readonly Role[];
    open?: boolean;
    send: (at: { id: string; expected_updated_at: string }) => Promise<unknown>;
  }[] = [
    { name: "log a job", may: workers, send: () => logJobAction(shop.slug, sent(done())) },
    { name: "start a job", may: workers, send: () => startJobAction(shop.slug, sent(begun())) },
    {
      name: "change a job",
      may: workers,
      open: true,
      send: (at) => editJobAction(shop.slug, sent({ ...at, notes: "x" })),
    },
    {
      name: "close a job",
      may: workers,
      open: true,
      send: (at) =>
        closeJobAction(
          shop.slug,
          sent({ ...at, done_on: dayAt("Asia/Bangkok"), odometer_km: 13_000 }),
        ),
    },
    {
      name: "void a job",
      may: ["owner", "manager"],
      open: true,
      send: ({ id }) => voidJobAction(shop.slug, { id, reason: "Twice" }),
    },
    {
      name: "the cost switches",
      may: ["owner", "manager"],
      send: () => saveJobCostSettingAction(shop.slug, { staff: true }),
    },
  ];
  for (const { name, may, open, send } of cases)
    it(`${name}: ${may.join(", ")}; nobody else, and nothing is written`, async () => {
      const at = { id: NO_SUCH, expected_updated_at: "2026-01-01T00:00:00+00:00" };
      const fresh = async () => {
        if (!open) return at;
        expect(await owner(() => startJobAction(shop.slug, sent(begun())))).toEqual(OK);
        const { id, expected_updated_at } = await there();
        return { id, expected_updated_at };
      };
      const now = await fresh();
      const all = () =>
        everything(shop.id) +
        sqlValue(`select t::text from platform.tenants t where id = '${shop.id}';`);
      const before = all();
      signedIn.asked = [];
      for (const role of roles.filter((r) => !may.includes(r)))
        expect(await as(member(role), () => send(now)), role).toEqual(NOT_ALLOWED);
      for (const user of [stranger, other.members.owner])
        await expect(as(user, () => send(now))).rejects.toThrow(NOT_FOUND);
      expect(all()).toBe(before);
      // Refused by the action itself: the database was not even asked.
      expect(signedIn.asked).toEqual([]);
      for (const role of may) {
        unit = await bike(shop, model);
        const own = await fresh();
        expect(await as(member(role), () => send(own)), role).toEqual(OK);
      }
    });
});

describe("what is sent", () => {
  it("anything not in its shape is refused here, and nothing is written", async () => {
    expect(await owner(() => startJobAction(shop.slug, sent(begun())))).toEqual(OK);
    const { id, expected_updated_at } = await there();
    const before = everything(shop.id);
    const bad: [string, () => Promise<unknown>][] = [
      ["nothing", () => logJobAction(shop.slug, null)],
      ["no key", () => logJobAction(shop.slug, sent(done({ idempotency_key: undefined })))],
      ["an unknown key", () => logJobAction(shop.slug, sent(done({ tenant_id: other.id })))],
      ["a day that isn't one", () => logJobAction(shop.slug, sent(done({ done_on: "2026-02-30" })))],
      ["a cost that is a text", () => logJobAction(shop.slug, sent(done({ parts_cost: "5" })))],
      ["a hold on a job that is done", () => logJobAction(shop.slug, sent(done({ hold: true, hold_until: null })))],
      ["another currency", () => logJobAction(shop.slug, sent(done(), { currency: "JPY" }))],
      ["another unit", () => logJobAction(shop.slug, sent(done(), { unit: "mi" }))],
      ["an edit with a day", () => editJobAction(shop.slug, sent({ id, expected_updated_at, done_on: "2026-01-01" }))],
      ["no reason", () => voidJobAction(shop.slug, { id, reason: "  " })],
      ["both switches at once", () => saveJobCostSettingAction(shop.slug, { track: false, staff: true })],
    ];
    for (const [name, send] of bad)
      expect(await owner(send), name).toEqual({ ok: false, reason: "invalid" });
    expect(everything(shop.id)).toBe(before);
  });

  it("the same form sent twice is one job; changed in between, it is refused and says so", async () => {
    const job = done();
    expect(await owner(() => logJobAction(shop.slug, sent(job)))).toEqual(OK);
    expect(await owner(() => logJobAction(shop.slug, sent(job)))).toEqual(OK);
    expect(await owner(() => logJobAction(shop.slug, sent({ ...job, notes: "More" })))).toEqual({
      ok: false,
      reason: "key_reused",
    });
    expect(await jobs()).toHaveLength(1);
  });

  it("a task archived meanwhile is named", async () => {
    asOwner(`update platform.service_tasks set archived_at = now() where id = '${tasks.belt}';`);
    try {
      expect(
        await owner(() =>
          logJobAction(shop.slug, sent(done({ tasks: ticked("oil", "belt") }))),
        ),
      ).toEqual({ ok: false, reason: "task_archived", taskIds: [tasks.belt] });
      expect(await jobs()).toEqual([]);
    } finally {
      asOwner(`update platform.service_tasks set archived_at = null where id = '${tasks.belt}';`);
    }
  });
});

describe("the vehicle's jobs", () => {
  it("open first, then by day, newest first; a voided one stays; no 'last done' entry", async () => {
    ownerLastDone(shop.id, unit, tasks.brakes, dayAt("Asia/Bangkok", -30), 9_000);
    const day = (n: number) => dayAt("Asia/Bangkok", n);
    for (const [notes, n, km] of [
      ["b", -5, 12_000],
      ["a", -1, 12_900],
      ["c", -9, 11_000],
    ] as const)
      expect(
        await owner(() =>
          logJobAction(
            shop.slug,
            sent(done({ notes, done_on: day(n), odometer_km: km, lower_answer: "log_only" })),
          ),
        ),
        notes,
      ).toEqual(OK);
    expect(await owner(() => startJobAction(shop.slug, sent(begun({ notes: "open" }))))).toEqual(OK);
    const [, , b] = await jobs();
    expect(await owner(() => voidJobAction(shop.slug, { id: b!.id, reason: "Wrong bike" }))).toEqual(OK);
    const now = await jobs("staff");
    expect(now.map((job) => [job.notes, job.status])).toEqual([
      ["open", "open"],
      ["a", "done"],
      ["b", "void"],
      ["c", "done"],
    ]);
    expect(now[2]).toMatchObject({ voidReason: "Wrong bike", doneOn: day(-5), km: 12_000 });
    expect(now[1]!.tasks).toEqual([{ id: tasks.oil, note: null }]);
  });

  it("a driver reads none; a stranger and another shop's owner neither", async () => {
    expect(await owner(() => logJobAction(shop.slug, sent(done())))).toEqual(OK);
    for (const user of [member("driver"), stranger, other.members.owner])
      await expect(as(user, () => getUnitJobs(shop.id, unit))).rejects.toThrow("not_allowed");
  });

  it("every time is the database's own text, to the microsecond", async () => {
    const until = instant(ahead("2 days"));
    expect(
      await owner(() => startJobAction(shop.slug, sent(begun({ hold: true, hold_until: until })))),
    ).toEqual(OK);
    const { job } = await there();
    const micro = (text: string) => instant(`'${text}'::timestamptz`);
    expect(micro(job.updatedAt)).toBe(instant(`'${jobRow(job.id).updated_at}'::timestamptz`));
    expect(micro(job.hold!.until!)).toBe(until);
    expect(job.hold).toMatchObject({ running: true, blockId: jobRow(job.id).block_id });
  });
});

describe("costs", () => {
  const priced = () => done({ parts_cost: 0, labour_cost: 25_050 });
  const seen = async (role: Role) => {
    const [job] = await jobs(role);
    return [job!.parts, job!.labour];
  };
  it("owner, manager and mechanic enter and read them; staff only with the shop's switch", async () => {
    for (const role of ["owner", "manager", "mechanic"] as const) {
      unit = await bike(shop, model);
      expect(await as(member(role), () => logJobAction(shop.slug, sent(priced())))).toEqual(OK);
      expect(await seen(role), role).toEqual([0, 25_050]);
    }
    expect(await seen("staff")).toEqual([null, null]);
    const before = everything(shop.id);
    const asStaff = () => as(member("staff"), () => logJobAction(shop.slug, sent(priced())));
    expect(await asStaff()).toEqual({ ok: false, reason: "cost_not_allowed" });
    expect(everything(shop.id)).toBe(before);
    expect(await owner(() => saveJobCostSettingAction(shop.slug, { staff: true }))).toEqual(OK);
    expect(await asStaff()).toEqual(OK);
    expect(await seen("staff")).toEqual([0, 25_050]);
  });
  it("with tracking off nobody reads or enters one, and what is saved is kept", async () => {
    expect(await owner(() => logJobAction(shop.slug, sent(priced())))).toEqual(OK);
    const [job] = await jobs();
    expect(await owner(() => saveJobCostSettingAction(shop.slug, { track: false }))).toEqual(OK);
    expect(await seen("owner")).toEqual([null, null]);
    expect(await owner(() => logJobAction(shop.slug, sent(priced())))).toEqual({
      ok: false,
      reason: "costs_off",
    });
    expect(costOf(job!.id)).toMatchObject({ parts_cost: 0, labour_cost: 25_050 });
  });
  it("each switch changes itself alone", async () => {
    const read = () => owner(() => getJobCostSettings(shop.id));
    expect(await read()).toEqual({ track: true, staff: false });
    await owner(() => saveJobCostSettingAction(shop.slug, { staff: true }));
    expect(await read()).toEqual({ track: true, staff: true });
    await owner(() => saveJobCostSettingAction(shop.slug, { track: false }));
    expect(await read()).toEqual({ track: false, staff: true });
  });
});

describe("changing and closing", () => {
  const start = async (hold: string | null) => {
    expect(
      await owner(() => startJobAction(shop.slug, sent(begun({ hold: true, hold_until: hold })))),
    ).toEqual(OK);
    return there();
  };
  const seen = (job: Awaited<ReturnType<typeof there>>["job"]) => ({
    block_id: job.hold!.blockId,
    until: job.hold!.until,
  });

  it("a note leaves the hold alone; a new end moves it, from the text the page was given", async () => {
    const until = instant(ahead("2 days"));
    const first = await start(until);
    const block = blockRow(first.job.hold!.blockId);
    expect(
      await owner(() => editJobAction(shop.slug, sent({ id: first.id, expected_updated_at: first.expected_updated_at, notes: "Waiting for a part" }))),
    ).toEqual(OK);
    expect(blockRow(first.job.hold!.blockId)).toEqual(block);
    const second = await there();
    const later = instant(ahead("3 days"));
    expect(
      await owner(() =>
        editJobAction(
          shop.slug,
          sent({ id: second.id, expected_updated_at: second.expected_updated_at, hold: true, hold_until: later, hold_seen: seen(second.job) }),
        ),
      ),
    ).toEqual(OK);
    expect(blockRow(first.job.hold!.blockId)).toMatchObject({ until: later });
    expect((await there()).job).toMatchObject({ notes: "Waiting for a part" });
  });

  it("an old page changes nothing: the job changed, or its hold was ended by someone else", async () => {
    const at = await start(null);
    const ids = { id: at.id, expected_updated_at: at.expected_updated_at };
    setBlock(at.job.hold!.blockId, ago("2 hours"), ago("1 hour"));
    const before = everything(shop.id);
    const stale = { ok: false, reason: "stale" };
    expect(
      await owner(() =>
        editJobAction(shop.slug, sent({ ...ids, hold: true, hold_until: instant(ahead("1 day")), hold_seen: seen(at.job) })),
      ),
    ).toEqual(stale);
    expect(everything(shop.id)).toBe(before);
    expect((await there()).job.hold).toMatchObject({ running: false });
    expect(await owner(() => editJobAction(shop.slug, sent({ ...ids, notes: "First" })))).toEqual(OK);
    expect(await owner(() => editJobAction(shop.slug, sent({ ...ids, notes: "Second" })))).toEqual(stale);
    expect(jobRow(at.id).notes).toBe("First");
  });

  it("closing writes the day, the reading and the tasks; a second press says it is closed", async () => {
    const { id, expected_updated_at } = await start(null);
    const close = () =>
      closeJobAction(
        shop.slug,
        sent({ id, expected_updated_at, tasks: ticked("brakes"), done_on: dayAt("Asia/Bangkok"), odometer_km: 13_400 }),
      );
    expect(await owner(close)).toEqual(OK);
    expect(tasksOf(id)).toEqual([`${tasks.brakes} - ${dayAt("Asia/Bangkok")} 13400.0`]);
    expect(kmOf(unit)).toBe(13_400);
    expect(await owner(close)).toEqual({ ok: false, reason: "not_open" });
  });
});

describe("the database's questions and refusals reach the screen", () => {
  it("a lower reading: asked with the answers there are, then saved with one", async () => {
    const job = done({ odometer_km: 12_000 });
    const asked = await owner(() => logJobAction(shop.slug, sent(job)));
    expect(asked).toMatchObject({
      ok: false,
      reason: "lower_reading",
      question: { current: 13_000, fromVoid: false, answers: ["earlier_today", "odometer_wrong"] },
    });
    expect(await jobs()).toEqual([]);
    expect(
      await owner(() => logJobAction(shop.slug, sent({ ...job, lower_answer: "odometer_wrong" }))),
    ).toEqual(OK);
    expect(kmOf(unit)).toBe(12_000);
  });
  it("in miles, the reading on show sent twice, its first answer lost: one job, and no question", async () => {
    // 100.5 km shows as 62.4 mi, which is read back as 100.4 km.
    unit = await bike(shop, model, 100.5);
    const send = () =>
      sendJob(
        member("owner").db as unknown as JobDb,
        "log_job",
        shop.id,
        job,
        "mi",
      );
    const job = done({ odometer_km: 100.4 });
    expect(await send()).toEqual(OK);
    expect(await send()).toEqual(OK);
    expect((await jobs()).map(({ km }) => km)).toEqual([100.5]);
  });
  it("a reading left by a voided job is said to be one", async () => {
    expect(await owner(() => logJobAction(shop.slug, sent(done({ odometer_km: 31_000 }))))).toEqual(OK);
    const { id } = await there();
    expect(await owner(() => voidJobAction(shop.slug, { id, reason: "Typed 31 for 13" }))).toEqual(OK);
    expect(await owner(() => logJobAction(shop.slug, sent(done({ odometer_km: 13_100 }))))).toMatchObject({
      question: { current: 31_000, fromVoid: true, answers: expect.arrayContaining(["odometer_wrong"]) },
    });
  });
  it("a refused hold names what is in the way, with nothing written", async () => {
    expect(
      await owner(() => startJobAction(shop.slug, sent(begun({ hold: true, hold_until: null })))),
    ).toEqual(OK);
    const before = everything(shop.id);
    expect(
      await as(member("mechanic"), () =>
        startJobAction(shop.slug, sent(begun({ hold: true, hold_until: null }))),
      ),
    ).toMatchObject({
      ok: false,
      reason: "unit_taken",
      conflict: { kind: "job", orderId: null, until: null, out: false },
      freeUntil: null,
    });
    expect(everything(shop.id)).toBe(before);
  });
});
