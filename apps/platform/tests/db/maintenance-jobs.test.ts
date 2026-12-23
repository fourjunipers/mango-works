/**
 * Fleet care 5b PR 1: open_job(), close_job(), log_job(), void_job(), and the
 * one new answer of revert_return() (migration
 * 20270101002300_platform_job_functions; issue 337). The read open_jobs() is
 * in open-jobs.test.ts, the races in maintenance-jobs-races.test.ts.
 *
 * The letters (A to Z) are the plan's examples; "fault n" and "point n" the
 * reviews' findings each one answers. Three shops: Bangkok in baht, New York
 * in dollars, Saigon in dong, plus one place in Havana. Every test has its
 * own vehicle. Reading tests stand at a place where it is about midday now,
 * so there is always an earlier and a later "today".
 *
 * Bookings are made by hand on fixed days of March 2037, each test on its own
 * vehicle; what has to span now takes both ends from one clock reading.
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { roles, type Role } from "@/lib/roles";
import {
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
  addGear,
  addModel,
  addPlace,
  asOwner,
  BANGKOK_SHOP,
  basisOf,
  builtInTasks,
  dayAt,
  NO_SUCH,
  ok,
  reading,
  refused,
  saveSchedule,
  saveTask,
  service,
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
  endOf,
  instant,
  jobRow,
  json,
  key,
  kmOf,
  logJob,
  logOf,
  middayZone,
  NEW_YORK_SHOP,
  no,
  on,
  openJob,
  SAIGON_SHOP,
  same,
  setBlock,
  setLog,
  tasksOf,
  unchanged,
  voidedJob,
  voidJob,
  type Entry,
  type Job,
} from "./maintenance-jobs";
import {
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

let shop: TestTenant;
let newYork: TestTenant;
let saigon: TestTenant;
let stranger: TestUser;
let model: string;
let tasks: Record<TaskCode, string>;
/** A place of the Bangkok shop where it is about midday. */
let midday: string;
let middayPlace: string;

const db = (role: Role, t = shop) => t.members[role].db;
const newBike = (km = 13_000) =>
  bike(shop, model, km, { location_id: middayPlace });
const oil = () => [{ task_id: tasks.oil }];
/** An open job of a new vehicle, by the mechanic unless told otherwise. */
async function opened(job: Job = {}, km = 13_000, role: Role = "mechanic") {
  const unit = await newBike(km);
  const made = await ok(
    openJob(db(role), shop.id, { unit_id: unit, tasks: oil(), ...job }),
  );
  return {
    unit,
    job: made.job_id as string,
    at: made.updated_at as string,
    hold: made.hold as {
      block_id: string;
      from: string;
      until: string | null;
    } | null,
  };
}
const closing = (o: { job: string; at: string }, more: Job = {}) => ({
  id: o.job,
  expected_updated_at: o.at,
  odometer_km: 13_050,
  ...more,
});
/** The job's updated_at as it is now, as a form just loaded would have it. */
const seen = (job: string) => jobRow(job).updated_at;

beforeAll(async () => {
  [shop, newYork, saigon, stranger] = await Promise.all([
    createTenant("jobs-th", BANGKOK_SHOP),
    createTenant("jobs-us", NEW_YORK_SHOP),
    createTenant("jobs-vn", SAIGON_SHOP),
    createUser("jobs-stranger"),
  ]);
  tasks = await builtInTasks(shop);
  model = await addModel(shop);
  midday = middayZone();
  middayPlace = await addPlace(shop, midday);
}, 180_000);

afterAll(async () => {
  await Promise.all([shop, newYork, saigon].map(deleteTenant));
  await deleteUser(stranger);
}, 120_000);

describe("who may call each", () => {
  it.each<Role>([...roles])(
    "%s: open, close and log for owner, manager, staff and mechanic; void for owner and manager",
    async (role) => {
      const worker = role !== "driver";
      const boss = role === "owner" || role === "manager";
      const unit = await newBike();
      const open = await openJob(db(role), shop.id, {
        unit_id: unit,
        tasks: oil(),
      });
      expect(open.error).toBeNull();
      expect(open.answer).toMatchObject(
        worker ? { ok: true } : { ok: false, reason: "not_allowed" },
      );
      const log = await logJob(db(role), shop.id, {
        unit_id: unit,
        tasks: oil(),
        odometer_km: 13_010,
      });
      expect(log.answer).toMatchObject(
        worker ? { ok: true } : { ok: false, reason: "not_allowed" },
      );
      const job = await opened();
      const close = await closeJob(db(role), shop.id, closing(job));
      expect(close.answer).toMatchObject(
        worker ? { ok: true } : { ok: false, reason: "not_allowed" },
      );
      const gone = await voidJob(db(role), shop.id, job.job);
      expect(gone.answer).toMatchObject(
        boss ? { ok: true } : { ok: false, reason: "not_allowed" },
      );
    },
  );

  it("another shop's owner, a person with no shop, and no shop at all: not_allowed, nothing written", async () => {
    const job = await opened();
    await unchanged(shop.id, async () => {
      for (const who of [db("owner", newYork), stranger.db]) {
        await no(
          openJob(who, shop.id, { unit_id: job.unit, tasks: oil() }),
          "not_allowed",
        );
        await no(
          logJob(who, shop.id, {
            unit_id: job.unit,
            tasks: oil(),
            odometer_km: 13_050,
          }),
          "not_allowed",
        );
        await no(closeJob(who, shop.id, closing(job)), "not_allowed");
        await no(voidJob(who, shop.id, job.job), "not_allowed");
      }
      await no(openJob(db("owner"), null, {}), "not_allowed");
      await no(closeJob(db("owner"), null, {}), "not_allowed");
      await no(logJob(db("owner"), null, {}), "not_allowed");
      await no(voidJob(db("owner"), null, job.job), "not_allowed");
    });
  });

  it("the role comes before the shape: a driver with a call that makes no sense is answered not_allowed", async () => {
    for (const bad of [null, [], "x", { nonsense: 1 }]) {
      await no(openJob(db("driver"), shop.id, bad), "not_allowed");
      await no(closeJob(db("driver"), shop.id, bad), "not_allowed");
      await no(logJob(db("driver"), shop.id, bad), "not_allowed");
    }
    await no(voidJob(db("staff"), shop.id, null, null), "not_allowed");
  });

  it("a signed-out visitor and the server can't call the writers at all", async () => {
    const unit = await newBike();
    for (const who of [anonClient(), service]) {
      for (const called of [
        openJob(who, shop.id, { unit_id: unit, tasks: oil() }),
        closeJob(who, shop.id, {}),
        logJob(who, shop.id, { unit_id: unit, tasks: oil(), odometer_km: 1 }),
        voidJob(who, shop.id, NO_SUCH),
      ]) {
        expect((await called).error?.code).toBe("42501");
      }
    }
  });
});

describe("the shape of a call: refused whole, before any lock", () => {
  const BAD: [string, Job][] = [
    ["an unknown key", { surprise: 1 }],
    ["tasks not a list", { tasks: null }],
    ["a task that is not an object", { tasks: ["x"] }],
    ["a task with an unknown key", { tasks: [{ task_id: NO_SUCH, km: 1 }] }],
    ["a task with no id", { tasks: [{ note: "x" }] }],
    ["a task id that is no id", { tasks: [{ task_id: "oil" }] }],
    ["a task twice", { tasks: [{ task_id: NO_SUCH }, { task_id: NO_SUCH }] }],
    [
      "51 tasks",
      {
        tasks: Array.from({ length: 51 }, () => ({ task_id: key() })),
      },
    ],
    [
      "a task's note over 500",
      { tasks: [{ task_id: NO_SUCH, note: "x".repeat(501) }] },
    ],
    [
      "a task's note that is no text",
      { tasks: [{ task_id: NO_SUCH, note: 5 }] },
    ],
    ["notes over 2,000", { notes: "x".repeat(2001) }],
    ["notes that are no text", { notes: ["x"] }],
    ["done by somebody else", { done_by_kind: "friend" }],
    ["done by a number", { done_by_kind: 1 }],
    [
      "a person without in_house",
      { done_by_kind: "garage", done_by_user: NO_SUCH },
    ],
    ["a person alone", { done_by_user: NO_SUCH }],
    ["a person that is no id", { done_by_kind: "in_house", done_by_user: "x" }],
    [
      "a garage without garage",
      { done_by_kind: "in_house", garage_name: "Somchai" },
    ],
    [
      "a garage name over 200",
      { done_by_kind: "garage", garage_name: "x".repeat(201) },
    ],
    ["a cost below 0", { parts_cost: -1 }],
    ["a cost with a fraction", { labour_cost: 1.5 }],
    ["a cost that is no number", { parts_cost: { baht: 5 } }],
  ];
  const HOLD: [string, Job][] = [
    ["a hold that is no yes or no", { hold: "yes" }],
    ["a hold of null", { hold: null }],
    ["a hold without its end", { hold: true }],
    ["an end without a hold", { hold_until: "2037-01-01T00:00:00Z" }],
    ["an end with hold false", { hold: false, hold_until: null }],
    [
      "an end without its offset",
      { hold: true, hold_until: "2037-01-01T00:00:00" },
    ],
    [
      "an end on a day there is not",
      { hold: true, hold_until: "2037-02-30T00:00:00Z" },
    ],
    ["an end that is a number", { hold: true, hold_until: 5 }],
    ["an odometer", { odometer_km: 13_050 }],
  ];
  const READING: [string, Job][] = [
    ["a reading below 0", { odometer_km: -1 }],
    ["a reading too high", { odometer_km: 100_000_000 }],
    ["a reading with two decimals", { odometer_km: 13_050.25 }],
    ["a reading in text", { odometer_km: "13050" }],
    ["no reading", { odometer_km: null }],
    ["a day before 2000", { done_on: "1999-12-31" }],
    ["a day there is not", { done_on: "2026-02-30" }],
    ["a day with a time", { done_on: "2026-02-03T00:00:00Z" }],
    ["a day of null", { done_on: null }],
    ["an answer there is not", { lower_answer: "yes" }],
    ["an answer of null", { lower_answer: null }],
    ["a hold", { hold: false }],
  ];

  it("open_job()", async () => {
    const unit = await newBike();
    const good = { unit_id: unit, tasks: oil(), idempotency_key: key() };
    await unchanged(shop.id, async () => {
      for (const [what, bad] of [
        ...BAD,
        ...HOLD,
        ["no vehicle", { unit_id: null }],
        ["a vehicle that is no id", { unit_id: "x" }],
        ["no key", { idempotency_key: null }],
        ["a key that is no id", { idempotency_key: "x" }],
      ] as [string, Job][]) {
        const { answer: a, error } = await openJob(db("owner"), shop.id, {
          ...good,
          ...bad,
        });
        expect([what, a, error?.message, error?.code]).toEqual([
          what,
          null,
          "invalid_request",
          "22023",
        ]);
      }
      for (const bad of [null, [], "x", 5])
        await refused(
          openJob(db("owner"), shop.id, bad),
          "invalid_request",
          "22023",
        );
      await refused(
        openJob(db("owner"), shop.id, { tasks: oil() }),
        "invalid_request",
        "22023",
      );
    });
  });

  it("log_job()", async () => {
    const unit = await newBike();
    const good = {
      unit_id: unit,
      tasks: oil(),
      odometer_km: 13_050,
      idempotency_key: key(),
    };
    await unchanged(shop.id, async () => {
      for (const [what, bad] of [
        ...BAD,
        ...READING,
        ["no vehicle", { unit_id: null }],
        ["no key", { idempotency_key: null }],
      ] as [string, Job][]) {
        const { answer: a, error } = await logJob(db("owner"), shop.id, {
          ...good,
          ...bad,
        });
        expect([what, a, error?.message, error?.code]).toEqual([
          what,
          null,
          "invalid_request",
          "22023",
        ]);
      }
    });
  });

  it("close_job()", async () => {
    const job = await opened();
    await unchanged(shop.id, async () => {
      for (const [what, bad] of [
        ...BAD,
        ...READING,
        ["no job", { id: null }],
        ["a job that is no id", { id: 5 }],
        ["no time seen", { expected_updated_at: null }],
        ["a time seen with no offset", { expected_updated_at: "2026-12-23" }],
        ["a key of its own", { idempotency_key: key() }],
        ["a vehicle", { unit_id: job.unit }],
      ] as [string, Job][]) {
        const { answer: a, error } = await closeJob(
          db("owner"),
          shop.id,
          closing(job, bad),
        );
        expect([what, a, error?.message, error?.code]).toEqual([
          what,
          null,
          "invalid_request",
          "22023",
        ]);
      }
    });
  });

  it("void_job(): a reason of 1 to 500 characters once trimmed", async () => {
    const job = await opened();
    await unchanged(shop.id, async () => {
      for (const reason of [null, "", " \t\r\n ", "x".repeat(501)])
        await refused(
          voidJob(db("owner"), shop.id, job.job, reason),
          "invalid_request",
          "22023",
        );
      await refused(
        voidJob(db("owner"), shop.id, null),
        "invalid_request",
        "22023",
      );
    });
    await ok(
      voidJob(db("owner"), shop.id, job.job, `\t ${"x".repeat(500)} \n`),
    );
    expect(jobRow(job.job).void_reason).toBe("x".repeat(500));
  });

  it("the longest of everything is taken, trimmed of spaces, tabs and line breaks", async () => {
    const unit = await newBike();
    const made = await ok(
      openJob(db("staff"), shop.id, {
        unit_id: unit,
        tasks: [{ task_id: tasks.oil, note: `\n ${"n".repeat(500)}\t` }],
        notes: ` ${"m".repeat(2000)}\r\n`,
        done_by_kind: "garage",
        garage_name: `\t${"g".repeat(200)} `,
      }),
    );
    expect(jobRow(made.job_id)).toMatchObject({
      notes: "m".repeat(2000),
      garage_name: "g".repeat(200),
      done_by_kind: "garage",
    });
    expect(tasksOf(made.job_id)).toEqual([
      `${tasks.oil} ${"n".repeat(500)} - -`,
    ]);
  });
});

describe("what a job names must be there", () => {
  it("a vehicle or a job that is not there, or another shop's: unit_not_found, job_not_found (P0001)", async () => {
    const theirs = await bike(newYork, await addModel(newYork));
    const theirJob = await ok(
      openJob(db("owner", newYork), newYork.id, {
        unit_id: theirs,
        notes: "Theirs",
      }),
    );
    await unchanged(newYork.id, () =>
      unchanged(shop.id, async () => {
        for (const unit of [NO_SUCH, theirs]) {
          await refused(
            openJob(db("owner"), shop.id, { unit_id: unit, tasks: oil() }),
            "unit_not_found",
            "P0001",
          );
          await refused(
            logJob(db("owner"), shop.id, {
              unit_id: unit,
              tasks: oil(),
              odometer_km: 14_000,
            }),
            "unit_not_found",
            "P0001",
          );
        }
        for (const job of [NO_SUCH, theirJob.job_id as string]) {
          await refused(
            closeJob(
              db("owner"),
              shop.id,
              closing({ job, at: theirJob.updated_at as string }),
            ),
            "job_not_found",
            "P0001",
          );
          await refused(
            voidJob(db("owner"), shop.id, job),
            "job_not_found",
            "P0001",
          );
        }
      }),
    );
  });

  it("gear is not a vehicle (22023)", async () => {
    const { unitIds } = await addGear(shop);
    await unchanged(shop.id, async () => {
      await refused(
        openJob(db("owner"), shop.id, { unit_id: unitIds[0], tasks: oil() }),
        "not_a_vehicle",
        "22023",
      );
      await refused(
        logJob(db("owner"), shop.id, {
          unit_id: unitIds[0],
          tasks: oil(),
          odometer_km: 5,
        }),
        "not_a_vehicle",
        "22023",
      );
      // Asked before anything about the job itself.
      await refused(
        logJob(db("owner"), shop.id, {
          unit_id: unitIds[0],
          tasks: [],
          odometer_km: 5,
        }),
        "not_a_vehicle",
        "22023",
      );
    });
  });

  it("another shop's task is task_not_found; an archived one task_archived (P0001)", async () => {
    const unit = await newBike();
    const theirs = (await builtInTasks(newYork)).oil;
    const old = (
      await ok(saveTask(db("owner"), shop.id, { name: "Old task" }))
    ).task_id as string;
    await ok(saveTask(db("owner"), shop.id, { id: old, archived: true }));
    const job = await opened();
    await unchanged(shop.id, async () => {
      for (const [task, message] of [
        [NO_SUCH, "task_not_found"],
        [theirs, "task_not_found"],
        [old, "task_archived"],
      ] as const) {
        const list = [{ task_id: tasks.oil }, { task_id: task }];
        await refused(
          openJob(db("owner"), shop.id, { unit_id: unit, tasks: list }),
          message,
          "P0001",
        );
        await refused(
          logJob(db("owner"), shop.id, {
            unit_id: unit,
            tasks: list,
            odometer_km: 13_050,
          }),
          message,
          "P0001",
        );
        await refused(
          closeJob(db("owner"), shop.id, closing(job, { tasks: list })),
          message,
          "P0001",
        );
      }
    });
  });

  it("who did it is a member of this shop: invalid_person for anyone else", async () => {
    const unit = await newBike();
    const job = await opened();
    await unchanged(shop.id, async () => {
      for (const person of [
        stranger.id,
        newYork.members.mechanic.id,
        NO_SUCH,
      ]) {
        const by = { done_by_kind: "in_house", done_by_user: person };
        await no(
          openJob(db("owner"), shop.id, {
            unit_id: unit,
            tasks: oil(),
            ...by,
          }),
          "invalid_person",
        );
        await no(
          logJob(db("owner"), shop.id, {
            unit_id: unit,
            tasks: oil(),
            odometer_km: 13_050,
            ...by,
          }),
          "invalid_person",
        );
        await no(
          closeJob(db("owner"), shop.id, closing(job, by)),
          "invalid_person",
        );
      }
    });
    const made = await ok(
      openJob(db("staff"), shop.id, {
        unit_id: unit,
        tasks: oil(),
        done_by_kind: "in_house",
        done_by_user: shop.members.mechanic.id,
      }),
    );
    expect(jobRow(made.job_id)).toMatchObject({
      done_by_kind: "in_house",
      done_by_user: shop.members.mechanic.id,
      created_by: shop.members.staff.id,
    });
  });

  it("already on the job: close_job() keeps an archived task and a person who has left the shop; new on it, both are refused", async () => {
    const leaver = await createUser("jobs-leaver");
    asOwner(
      `insert into platform.memberships (tenant_id, user_id, role) values ('${shop.id}', '${leaver.id}', 'mechanic');`,
    );
    const task = (
      await ok(saveTask(db("owner"), shop.id, { name: "Soon archived" }))
    ).task_id as string;
    const by = { done_by_kind: "in_house", done_by_user: leaver.id };
    const list = [{ task_id: task }];
    const [has, hasNot] = [
      await opened({ tasks: list, ...by }),
      await opened(),
    ];
    await ok(saveTask(db("owner"), shop.id, { id: task, archived: true }));
    asOwner(
      `delete from platform.memberships where tenant_id = '${shop.id}' and user_id = '${leaver.id}';`,
    );
    await unchanged(shop.id, async () => {
      await refused(
        closeJob(db("owner"), shop.id, closing(hasNot, { tasks: list })),
        "task_archived",
        "P0001",
      );
      await no(
        closeJob(db("owner"), shop.id, closing(hasNot, by)),
        "invalid_person",
      );
    });
    await ok(
      closeJob(db("owner"), shop.id, closing(has, { tasks: list, ...by })),
    );
    expect(jobRow(has.job)).toMatchObject({
      status: "done",
      done_by_user: leaver.id,
    });
    expect(tasksOf(has.job)).toHaveLength(1);
    asOwner(
      `update platform.maintenance_jobs set done_by_user = null where id = '${has.job}';`,
    );
    await deleteUser(leaver);
  });
});

describe("a job has a task or a note", () => {
  it("neither, or a blank note alone: nothing_done, from all three", async () => {
    const unit = await newBike();
    const job = await opened();
    await unchanged(shop.id, async () => {
      for (const empty of [
        { tasks: [] },
        { tasks: [], notes: null },
        { tasks: [], notes: " \t\r\n " },
      ]) {
        await no(
          openJob(db("staff"), shop.id, { unit_id: unit, ...empty }),
          "nothing_done",
        );
        await no(
          logJob(db("staff"), shop.id, {
            unit_id: unit,
            odometer_km: 13_050,
            ...empty,
          }),
          "nothing_done",
        );
        await no(
          closeJob(db("staff"), shop.id, closing(job, empty)),
          "nothing_done",
        );
      }
      await no(
        openJob(db("staff"), shop.id, { unit_id: unit }),
        "nothing_done",
      );
    });
  });

  it("a note alone is enough", async () => {
    const unit = await newBike();
    const made = await ok(
      openJob(db("staff"), shop.id, { unit_id: unit, notes: " Rattles " }),
    );
    expect(jobRow(made.job_id).notes).toBe("Rattles");
    await ok(
      logJob(db("staff"), shop.id, {
        unit_id: unit,
        notes: "Washed",
        odometer_km: 13_001,
      }),
    );
  });

  it("it comes before the reading's question and before the hold's", async () => {
    const unit = await newBike();
    await downtime(shop, unit, ago("1 hour"), null);
    await unchanged(shop.id, async () => {
      await no(
        logJob(db("staff"), shop.id, {
          unit_id: unit,
          notes: " ",
          odometer_km: 5,
        }),
        "nothing_done",
      );
      await no(
        openJob(db("staff"), shop.id, {
          unit_id: unit,
          notes: " ",
          hold: true,
          hold_until: null,
        }),
        "nothing_done",
      );
    });
  });
});

describe("costs", () => {
  const both = { parts_cost: 45_000, labour_cost: 20_000 };

  it("D: ฿450.00 and ฿200.00 are stored as 45,000 and 20,000 with the amounts as first sent", async () => {
    const job = await opened(both);
    expect(costOf(job.job)).toEqual({
      currency: "THB",
      parts_cost: 45_000,
      labour_cost: 20_000,
      first_parts_cost: 45_000,
      first_labour_cost: 20_000,
    });
    const unit = await newBike();
    const logged = await ok(
      logJob(db("mechanic"), shop.id, {
        unit_id: unit,
        tasks: oil(),
        odometer_km: 13_050,
        parts_cost: 0,
      }),
    );
    expect(costOf(logged.job_id)).toEqual({
      currency: "THB",
      parts_cost: 0,
      labour_cost: null,
      first_parts_cost: 0,
      first_labour_cost: null,
    });
  });

  it("each shop's own currency: $45.99 and ₫120,000", async () => {
    for (const [t, parts] of [
      [newYork, 4_599],
      [saigon, 120_000],
    ] as const) {
      const unit = await bike(t, await addModel(t), 100);
      const made = await ok(
        logJob(db("mechanic", t), t.id, {
          unit_id: unit,
          notes: "Oil",
          odometer_km: 120,
          parts_cost: parts,
        }),
      );
      expect(costOf(made.job_id)).toMatchObject({
        currency: t.currency,
        parts_cost: parts,
      });
    }
  });

  it("who may send one: owner, manager, mechanic; staff with the shop's setting; nobody with tracking off. Without the keys every one of them saves", async () => {
    try {
      for (const [tracked, setting] of [
        [true, false],
        [true, true],
        [false, false],
        [false, true],
      ] as const) {
        costSettings(shop.id, tracked, setting);
        for (const role of ["owner", "manager", "staff", "mechanic"] as const) {
          const expected = !tracked
            ? "costs_off"
            : role === "staff" && !setting
              ? "cost_not_allowed"
              : null;
          // Even a cost of null is a cost key.
          const cost =
            role === "manager" ? { labour_cost: null } : { parts_cost: 100 };
          const job = await opened();
          const unit = await newBike();
          const calls = {
            open: (more: Job) =>
              openJob(db(role), shop.id, {
                unit_id: unit,
                tasks: oil(),
                ...more,
              }),
            log: (more: Job) =>
              logJob(db(role), shop.id, {
                unit_id: unit,
                tasks: oil(),
                odometer_km: 13_050,
                ...more,
              }),
            close: (more: Job) =>
              closeJob(db(role), shop.id, closing(job, more)),
          };
          for (const [name, call] of Object.entries(calls)) {
            const where = `${name} ${role} ${tracked} ${setting}`;
            if (expected) {
              await unchanged(shop.id, async () => {
                const { answer: a } = await call(cost);
                expect([where, a]).toEqual([
                  where,
                  { ok: false, reason: expected },
                ]);
              });
              expect([where, (await call({})).answer?.ok]).toEqual([
                where,
                true,
              ]);
            } else {
              expect([where, (await call(cost)).answer?.ok]).toEqual([
                where,
                true,
              ]);
            }
          }
        }
      }
    } finally {
      costSettings(shop.id, true, false);
    }
  }, 120_000);

  it("the cost check comes after the shape and before the vehicle", async () => {
    await refused(
      openJob(db("staff"), shop.id, {
        unit_id: NO_SUCH,
        parts_cost: "x",
        tasks: oil(),
      }),
      "invalid_request",
      "22023",
    );
    await no(
      openJob(db("staff"), shop.id, {
        unit_id: NO_SUCH,
        parts_cost: 5,
        tasks: oil(),
      }),
      "cost_not_allowed",
    );
  });

  it("closing: a key left out leaves the amount, a number changes it, null clears it; the first amounts stay", async () => {
    const [kept, changed, cleared] = [
      await opened(both),
      await opened(both),
      await opened(both),
    ];
    await ok(closeJob(db("mechanic"), shop.id, closing(kept)));
    await ok(
      closeJob(
        db("mechanic"),
        shop.id,
        closing(changed, { parts_cost: 50_000 }),
      ),
    );
    await ok(
      closeJob(
        db("mechanic"),
        shop.id,
        closing(cleared, { parts_cost: null, labour_cost: null }),
      ),
    );
    const first = { first_parts_cost: 45_000, first_labour_cost: 20_000 };
    expect(costOf(kept.job)).toMatchObject({ ...both, ...first });
    expect(costOf(changed.job)).toMatchObject({
      parts_cost: 50_000,
      labour_cost: 20_000,
      ...first,
    });
    expect(costOf(cleared.job)).toMatchObject({
      parts_cost: null,
      labour_cost: null,
      ...first,
    });
  });

  it("closing a job with no cost: an amount makes the row, with no first amount; two nulls make none; clearing a row with no first amount deletes it", async () => {
    const [added, none, gone] = [
      await opened(),
      await opened(),
      await opened(),
    ];
    await ok(
      closeJob(db("owner"), shop.id, closing(added, { labour_cost: 700 })),
    );
    expect(costOf(added.job)).toEqual({
      currency: "THB",
      parts_cost: null,
      labour_cost: 700,
      first_parts_cost: null,
      first_labour_cost: null,
    });
    await ok(
      closeJob(
        db("owner"),
        shop.id,
        closing(none, { parts_cost: null, labour_cost: null }),
      ),
    );
    expect(costOf(none.job)).toBeNull();
    asOwner(
      `insert into platform.maintenance_job_costs (job_id, tenant_id, currency, parts_cost) values ('${gone.job}', '${shop.id}', 'THB', 5);`,
    );
    await ok(
      closeJob(db("owner"), shop.id, closing(gone, { parts_cost: null })),
    );
    expect(costOf(gone.job)).toBeNull();
  });
});

describe("open_job()", () => {
  it("an open job with its tasks and notes; no reading, no block, no change of the vehicle", async () => {
    const unit = await newBike();
    const before = [logOf(unit), kmOf(unit)];
    const made = await ok(
      openJob(db("mechanic"), shop.id, {
        unit_id: unit,
        tasks: [{ task_id: tasks.oil, note: "10W-40" }, { task_id: tasks.belt }],
        notes: "Slips",
      }),
    );
    expect(Object.keys(made).sort()).toEqual([
      "hold",
      "job_id",
      "ok",
      "repeat",
      "status",
      "updated_at",
    ]);
    expect(made).toMatchObject({ repeat: false, status: "open", hold: null });
    const row = jobRow(made.job_id);
    expect(row).toMatchObject({
      unit_id: unit,
      status: "open",
      is_history: false,
      done_on: null,
      closed_at: null,
      odometer_km: null,
      notes: "Slips",
      block_id: null,
      earlier_block_ids: [],
      created_by: shop.members.mechanic.id,
    });
    expect(same(made.updated_at)).toBe(same(row.updated_at));
    expect(tasksOf(made.job_id)).toEqual(
      [`${tasks.oil} 10W-40 - -`, `${tasks.belt} - - -`].sort(),
    );
    expect([logOf(unit), kmOf(unit)]).toEqual(before);
    expect(blocksOf(unit)).toEqual([]);
    expect(
      sqlValue(`select status from platform.units where id = '${unit}';`),
    ).toBe("active");
  });

  it("H: a sold, retired or lost vehicle is unit_not_in_fleet, before the hold; one in repair is fine; logging works on every one", async () => {
    for (const status of ["sold", "retired", "lost", "maintenance"]) {
      const unit = await newBike();
      asOwner(
        `begin; set local session_replication_role = replica; update platform.units set status = '${status}' where id = '${unit}'; commit;`,
      );
      const call = () =>
        openJob(db("staff"), shop.id, {
          unit_id: unit,
          tasks: oil(),
          hold: true,
          // Before the start: hold_until_past if the hold were asked first.
          hold_until: status === "maintenance" ? null : "2020-01-01T00:00:00Z",
        });
      if (status === "maintenance") await ok(call());
      else
        await unchanged(shop.id, () => no(call(), "unit_not_in_fleet"));
      await ok(
        logJob(db("staff"), shop.id, {
          unit_id: unit,
          tasks: oil(),
          odometer_km: 13_050,
        }),
      );
      expect(kmOf(unit)).toBe(13_050);
    }
  });

  it("H: a vehicle with a running hold can't be sold: unit_has_future_blocks", async () => {
    const job = await opened({ hold: true, hold_until: null });
    const { error } = await db("owner")
      .from("units")
      .update({ status: "sold" })
      .eq("id", job.unit);
    expect(error?.message).toBe("unit_has_future_blocks");
  });
});

describe("the hold: making one", () => {
  const hold = (unit: string, until: string | null, role: Role = "staff") =>
    openJob(db(role), shop.id, {
      unit_id: unit,
      tasks: oil(),
      hold: true,
      hold_until: until,
    });
  /** A booking of March 2037 of a new vehicle: its order and its block. */
  async function booked(day: number, action: "reserve" | "hold" = "reserve") {
    const v = await vehicle(shop);
    const d = (n: number) => new Date(Date.UTC(2037, 2, n, 2));
    const o = await order(
      shop,
      [{ product: v.id, unit: v.units[0]!, from: d(day), to: d(day + 2) }],
      { action },
    );
    return { unit: v.units[0]!, o, block: blocksOf(v.units[0]!)[0]! };
  }
  const numberOf = (orderId: string) =>
    json<number | null>(
      `select coalesce(to_json(number), 'null') from platform.orders where id = '${orderId}';`,
    );

  it("from now to the time given, or open: a downtime block of the job, its start a whole millisecond not before now", async () => {
    const before = instant("clock_timestamp()");
    const [dated, open] = [
      await opened({ hold: true, hold_until: "2037-03-01T00:00:00+07:00" }),
      await opened({ hold: true, hold_until: null }),
    ];
    const after = instant(ahead("2 milliseconds"));
    for (const job of [dated, open]) {
      const [block] = blocksOf(job.unit);
      expect(block).toMatchObject({ id: job.hold!.block_id, kind: "downtime" });
      expect(jobRow(job.job).block_id).toBe(block!.id);
      expect(same(job.hold!.from)).toBe(block!.from);
      expect(block!.from >= before && block!.from <= after).toBe(true);
      expect(block!.from).toMatch(/\.[0-9]{3}000Z$/);
    }
    expect(same(dated.hold!.until)).toBe("2037-02-28T17:00:00.000000Z");
    expect(blocksOf(dated.unit)[0]!.until).toBe("2037-02-28T17:00:00.000000Z");
    expect(open.hold!.until).toBeNull();
    expect(blocksOf(open.unit)[0]!.until).toBeNull();
  });

  it("an end at or before the start: hold_until_past, with the earliest start", async () => {
    const unit = await newBike();
    await unchanged(shop.id, async () => {
      const a = await no(
        hold(unit, new Date(Date.now() - 60_000).toISOString()),
        "hold_until_past",
      );
      expect(Object.keys(a).sort()).toEqual(["earliest", "ok", "reason"]);
      expect(
        Math.abs(Date.parse(String(a.earliest)) - Date.now()),
      ).toBeLessThan(60_000);
    });
  });

  it("C: a booking in the way is named, with the time the vehicle is free until; a hold to that time then works", async () => {
    const { unit, o, block } = await booked(3);
    const expected = {
      ok: false,
      reason: "unit_taken",
      conflict: {
        kind: "booking",
        order_id: o.orderId,
        order_number: numberOf(o.orderId),
        out: false,
        expires_at: null,
        expired: false,
        job_id: null,
      },
    };
    let free = "";
    await unchanged(shop.id, async () => {
      for (const until of ["2037-03-04T00:00:00Z", null]) {
        const a = await no(hold(unit, until), "unit_taken");
        expect(a).toMatchObject(expected);
        const conflict = a.conflict as Record<string, unknown>;
        expect(Object.keys(conflict).sort()).toEqual([
          "expired",
          "expires_at",
          "from",
          "job_id",
          "kind",
          "order_id",
          "order_number",
          "out",
          "until",
        ]);
        expect(same(conflict.from)).toBe(block.from);
        expect(same(conflict.until)).toBe(block.until);
        expect(same(a.free_until)).toBe(block.from);
        free = String(a.free_until);
      }
      const mechanic = await no(hold(unit, null, "mechanic"), "unit_taken");
      expect(mechanic.conflict).toMatchObject({
        ...expected.conflict,
        order_id: null,
      });
    });
    const made = await ok(hold(unit, free));
    expect(same((made.hold as { until: string }).until)).toBe(block.from);
  });

  it("two in the way: the first one is named", async () => {
    const { unit, o } = await booked(9);
    await downtime(shop, unit, "'2037-03-20Z'", "'2037-03-21Z'");
    const a = await no(hold(unit, null), "unit_taken");
    expect(a.conflict).toMatchObject({ kind: "booking", order_id: o.orderId });
  });

  it("a website's or staff's hold: kind hold, when it runs out, and whether it has by the database's clock", async () => {
    const { unit, o } = await booked(6, "hold");
    const a = await no(hold(unit, null), "unit_taken");
    expect(a.conflict).toMatchObject({
      kind: "hold",
      order_id: o.orderId,
      expired: false,
      out: false,
    });
    expect((a.conflict as { expires_at: string }).expires_at).not.toBeNull();
    runOut(o.orderId);
    const later = await no(hold(unit, null), "unit_taken");
    expect(later.conflict).toMatchObject({ kind: "hold", expired: true });
  });

  it("downtime and a transfer by hand, and another job's hold, each by its kind; a block running now leaves nothing free", async () => {
    const [byHand, transfer] = [await newBike(), await newBike()];
    downtime(shop, byHand, ago("1 hour"), null);
    const a = await no(hold(byHand, null), "unit_taken");
    expect(a).toMatchObject({
      free_until: null,
      conflict: {
        kind: "downtime",
        order_id: null,
        order_number: null,
        until: null,
        job_id: null,
      },
    });
    asOwner(
      `insert into platform.unit_blocks (tenant_id, unit_id, kind, period) values ('${shop.id}', '${transfer}', 'transfer', tstzrange(${ago("1 hour")}, null, '[)'));`,
    );
    expect(
      (await no(hold(transfer, null), "unit_taken")).conflict,
    ).toMatchObject({ kind: "transfer" });
    const other = await opened({ hold: true, hold_until: null });
    expect(
      (await no(hold(other.unit, null), "unit_taken")).conflict,
    ).toMatchObject({ kind: "job", job_id: other.job, order_id: null });
  });

  it("Z (point 4): a job's hold moved to another vehicle is plain downtime there, with no job; so is a block a job names of a kind that is not downtime", async () => {
    const other = await opened({ hold: true, hold_until: null });
    const unit = await newBike();
    asOwner(
      `update platform.unit_blocks set unit_id = '${unit}' where id = '${other.hold!.block_id}';`,
    );
    expect((await no(hold(unit, null), "unit_taken")).conflict).toMatchObject({
      kind: "downtime",
      job_id: null,
    });
    // An earlier hold of a job is the job's too.
    const [b, c] = [await opened(), await opened()];
    const earlier = downtime(shop, b.unit, ago("1 hour"), null);
    const elsewhere = downtime(shop, c.unit, ago("1 hour"), null);
    asOwner(
      `update platform.maintenance_jobs set earlier_block_ids = array['${earlier}', '${elsewhere}']::uuid[] where id = '${b.job}';`,
    );
    expect((await no(hold(b.unit, null), "unit_taken")).conflict).toMatchObject(
      { kind: "job", job_id: b.job },
    );
    expect((await no(hold(c.unit, null), "unit_taken")).conflict).toMatchObject(
      { kind: "downtime", job_id: null },
    );
  });

  /** A vehicle with a 30-minute buffer, handed over; `back` returns it. */
  async function out(after = 30) {
    const v = await vehicle(shop, 1, { after });
    const span = between(-120, 420);
    const o = await order(shop, [
      { product: v.id, unit: v.units[0]!, from: span.start, to: span.end },
    ]);
    expect(await answer(pickUp(db("staff"), shop, o.orderId))).toMatchObject({
      ok: true,
    });
    return {
      unit: v.units[0]!,
      o,
      back: async () => {
        expect(
          await answer(
            returnRental(db("staff"), shop, o.orderId, o.rentalIds[0]!),
          ),
        ).toMatchObject({ ok: true });
        return blocksOf(v.units[0]!)[0]!;
      },
    };
  }

  it("I: the vehicle still out: unit_taken with out: true, and nothing free, also once its booked time has passed", async () => {
    const { unit, o } = await out();
    const expected = {
      free_until: null,
      conflict: {
        kind: "booking",
        out: true,
        order_id: o.orderId,
        order_number: numberOf(o.orderId),
      },
    };
    expect(await no(hold(unit, null), "unit_taken")).toMatchObject(expected);
    setBlock(blocksOf(unit)[0]!.id, ago("3 hours"), ago("1 hour"));
    expect(await no(hold(unit, null), "unit_taken")).toMatchObject(expected);
  });

  it("I, X (point 2): just returned: the hold starts where the return's buffer ends, rounded up to a whole millisecond, and the app's own End downtime period is accepted", async () => {
    const { unit, back } = await out();
    const returned = await back();
    setBlock(
      returned.id,
      ago("2 hours"),
      "(date_trunc('second', clock_timestamp()) + interval '30 minutes 0.123456 seconds')",
    );
    const end = blocksOf(unit)[0]!.until!;
    expect(end).toMatch(/\.123456Z$/);
    const made = await ok(hold(unit, null));
    const { from, block_id } = made.hold as { from: string; block_id: string };
    expect(same(from)).toBe(end.replace(".123456Z", ".124000Z"));
    // endDowntime() (app/[tenant]/fleet/actions.ts) reads the start through a
    // Date and writes it back in milliseconds.
    const start = new Date(from);
    const until = new Date(start.getTime() + 30 * 60_000);
    const { data, error } = await db("mechanic")
      .from("unit_blocks")
      .update({ period: `[${start.toISOString()},${until.toISOString()})` })
      .eq("id", block_id)
      .select("id");
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
  });

  it("I: two returned rentals' blocks one after the other: the hold starts at the second one's end", async () => {
    const first = await out();
    const a = await first.back();
    const v = await out();
    const b = await v.back();
    // The second rental's block put on the first vehicle, right after.
    asOwner(`
      begin; set local session_replication_role = replica;
      update platform.unit_blocks set period = tstzrange(${ago("2 hours")}, date_trunc('minute', clock_timestamp()) + interval '30 minutes', '[)') where id = '${a.id}';
      update platform.unit_blocks set unit_id = '${first.unit}',
        period = tstzrange(date_trunc('minute', clock_timestamp()) + interval '30 minutes',
          date_trunc('minute', clock_timestamp()) + interval '45 minutes', '[)') where id = '${b.id}';
      commit;`);
    const made = await ok(hold(first.unit, null));
    const last = blocksOf(first.unit).find((x) => x.id === b.id)!;
    expect(same((made.hold as { from: string }).from)).toBe(last.until);
  });

  it("I: the next booking begins inside the buffer: unit_taken, nothing free", async () => {
    const { unit, back } = await out();
    const returned = await back();
    setBlock(returned.id, ago("2 hours"), ahead("20 minutes"));
    asOwner(`
      insert into platform.unit_blocks (tenant_id, unit_id, kind, period)
      select tenant_id, unit_id, 'downtime', tstzrange(upper(period), upper(period) + interval '1 day', '[)')
      from platform.unit_blocks where id = '${returned.id}';`);
    expect(await no(hold(unit, null), "unit_taken")).toMatchObject({
      free_until: null,
      conflict: { kind: "downtime" },
    });
  });

  it("hold_until inside a returned rental's buffer is hold_until_past, with the buffer's end as the earliest", async () => {
    const { unit, back } = await out();
    const returned = await back();
    setBlock(
      returned.id,
      ago("2 hours"),
      "(date_trunc('minute', clock_timestamp()) + interval '30 minutes')",
    );
    const a = await no(
      hold(unit, new Date(Date.now() + 10 * 60_000).toISOString()),
      "hold_until_past",
    );
    expect(same(a.earliest)).toBe(blocksOf(unit)[0]!.until);
  });
});

describe("the hold: ending one with close_job()", () => {
  /** The current whole minute, before and after a call, so either is right. */
  const minute = () => instant("date_trunc('minute', clock_timestamp())");

  it("B: a running hold, dated or open, ends at the current whole minute", async () => {
    for (const until of [ahead("2 days"), null]) {
      const job = await opened({ hold: true, hold_until: null });
      setBlock(job.hold!.block_id, ago("3 days"), until);
      const before = minute();
      const a = await ok(
        closeJob(
          db("staff"),
          shop.id,
          closing(job, { odometer_km: 13_400 }),
        ),
      );
      expect(a.hold_ended).toBe(true);
      expect([before, minute()]).toContain(
        blockRow(job.hold!.block_id)!.until,
      );
      expect(jobRow(job.job).block_id).toBe(job.hold!.block_id);
      expect(kmOf(job.unit)).toBe(13_400);
    }
  });

  it("I: a hold that begins at or after this minute is deleted", async () => {
    const job = await opened({ hold: true, hold_until: null });
    setBlock(job.hold!.block_id, ahead("20 minutes"), null);
    const a = await ok(closeJob(db("staff"), shop.id, closing(job)));
    expect(a.hold_ended).toBe(true);
    expect(blockRow(job.hold!.block_id)).toBeNull();
    expect(jobRow(job.job)).toMatchObject({ status: "done", block_id: null });
    expect(same(a.updated_at)).toBe(same(seen(job.job)));
  });

  it("one that has ended already is left as it is", async () => {
    const job = await opened({ hold: true, hold_until: null });
    setBlock(job.hold!.block_id, ago("3 hours"), ago("2 hours"));
    const was = blockRow(job.hold!.block_id);
    const a = await ok(closeJob(db("staff"), shop.id, closing(job)));
    expect(a.hold_ended).toBe(false);
    expect(blockRow(job.hold!.block_id)).toEqual(was);
  });

  it("removed by hand meanwhile: the form is stale; loaded again, the job closes with no hold", async () => {
    const job = await opened({ hold: true, hold_until: null });
    const { error } = await db("mechanic")
      .from("unit_blocks")
      .delete()
      .eq("id", job.hold!.block_id);
    expect(error).toBeNull();
    await no(closeJob(db("staff"), shop.id, closing(job)), "stale");
    const a = await ok(
      closeJob(
        db("staff"),
        shop.id,
        closing({ job: job.job, at: seen(job.job) }),
      ),
    );
    expect(a.hold_ended).toBe(false);
  });

  it("Z (point 4): its block moved to another vehicle is left alone there, and the job forgets it", async () => {
    const job = await opened({ hold: true, hold_until: null });
    const elsewhere = await newBike();
    asOwner(
      `update platform.unit_blocks set unit_id = '${elsewhere}' where id = '${job.hold!.block_id}';`,
    );
    setBlock(job.hold!.block_id, ago("1 day"), null);
    const was = blockRow(job.hold!.block_id);
    const a = await ok(closeJob(db("staff"), shop.id, closing(job)));
    expect(a.hold_ended).toBe(false);
    expect(blockRow(job.hold!.block_id)).toEqual(was);
    expect(jobRow(job.job).block_id).toBeNull();
  });
});

describe("close_job()", () => {
  it("the whole answer, and the job as stored", async () => {
    const job = await opened({ notes: "First" });
    const a = await ok(closeJob(db("staff"), shop.id, closing(job)));
    expect(Object.keys(a).sort()).toEqual([
      "current_odometer_km",
      "done_on",
      "hold_ended",
      "job_id",
      "moved",
      "odometer_km",
      "ok",
      "status",
      "updated_at",
    ]);
    const today = dayAt(midday);
    expect(a).toMatchObject({
      job_id: job.job,
      status: "done",
      done_on: today,
      odometer_km: 13_050,
      current_odometer_km: 13_050,
      moved: true,
      hold_ended: false,
    });
    const row = jobRow(job.job);
    expect(row).toMatchObject({
      status: "done",
      done_on: today,
      odometer_km: 13_050,
      notes: "First",
      void_reason: null,
    });
    expect(row.closed_at).not.toBeNull();
    expect(same(a.updated_at)).toBe(same(row.updated_at));
    expect(tasksOf(job.job)).toEqual([`${tasks.oil} - ${today} 13050.0`]);
    expect(logOf(job.unit).at(-1)).toMatchObject({
      km: 13_050,
      source: "service",
      job_id: job.job,
      is_correction: false,
    });
  });

  it("notes and who did it: a key left out leaves it, null clears it; another kind drops the other kind's name", async () => {
    const by = {
      done_by_kind: "in_house",
      done_by_user: shop.members.mechanic.id,
    };
    const [kept, garage, cleared] = [
      await opened({ notes: "N", ...by }),
      await opened({ notes: "N", ...by }),
      await opened({ notes: "N", ...by }),
    ];
    await ok(
      closeJob(
        db("staff"),
        shop.id,
        closing(kept, { done_by_kind: "in_house" }),
      ),
    );
    expect(jobRow(kept.job)).toMatchObject({ notes: "N", ...by });
    await ok(
      closeJob(
        db("staff"),
        shop.id,
        closing(garage, { done_by_kind: "garage", garage_name: "Somchai" }),
      ),
    );
    expect(jobRow(garage.job)).toMatchObject({
      done_by_kind: "garage",
      done_by_user: null,
      garage_name: "Somchai",
    });
    await ok(
      closeJob(
        db("staff"),
        shop.id,
        closing(cleared, { notes: null, done_by_kind: null }),
      ),
    );
    expect(jobRow(cleared.job)).toMatchObject({
      notes: null,
      done_by_kind: null,
      done_by_user: null,
    });
  });

  it("the new list of tasks: dropped ones go, new ones come, an unchanged one keeps its row", async () => {
    const job = await opened({
      tasks: [
        { task_id: tasks.oil, note: "a" },
        { task_id: tasks.brakes },
        { task_id: tasks.belt, note: "b" },
      ],
    });
    const ids = () =>
      json<Record<string, string>>(
        `select json_object_agg(task_id, id) from platform.maintenance_job_tasks where job_id = '${job.job}';`,
      );
    const before = ids();
    await ok(
      closeJob(
        db("staff"),
        shop.id,
        closing(job, {
          tasks: [
            { task_id: tasks.battery },
            { task_id: tasks.oil, note: "a" },
            { task_id: tasks.belt, note: " " },
          ],
        }),
      ),
    );
    const after = ids();
    expect(Object.keys(after).sort()).toEqual(
      [tasks.battery, tasks.belt, tasks.oil].sort(),
    );
    expect(after[tasks.oil]).toBe(before[tasks.oil]);
    expect(after[tasks.belt]).toBe(before[tasks.belt]);
    expect(tasksOf(job.job).map((t) => t.split(" ").slice(0, 2))).toEqual(
      [
        [tasks.battery, "-"],
        [tasks.belt, "-"],
        [tasks.oil, "a"],
      ].sort(),
    );
    // By difference: closing fills the day on oil's row (one audit row), and
    // nothing else touches it.
    expect(
      sqlValue(
        `select string_agg(action, ',' order by id) from platform.audit_events where entity = 'maintenance_job_tasks' and entity_id = '${after[tasks.oil]}';`,
      ),
    ).toBe("insert,update");
  });

  it("V (fault 6): a task dropped at closing was never done: its audit row has no day done", async () => {
    const job = await opened({
      tasks: [{ task_id: tasks.oil }, { task_id: tasks.brakes }],
    });
    await ok(closeJob(db("staff"), shop.id, closing(job, { tasks: oil() })));
    expect(
      json<unknown>(`
        select json_agg(json_build_object('action', e.action, 'done_on', e.before -> 'done_on',
          'actor', e.actor) order by e.id)
        from platform.audit_events e
        where e.entity = 'maintenance_job_tasks' and e.tenant_id = '${shop.id}'
          and coalesce(e.before, e.after) ->> 'job_id' = '${job.job}'
          and coalesce(e.before, e.after) ->> 'task_id' = '${tasks.brakes}' and e.action <> 'insert';`),
    ).toEqual([
      { action: "delete", done_on: null, actor: shop.members.staff.id },
    ]);
  });

  it("a second identical tap is not_open with status done; a void job not_open with status void; a last-done entry history_job; an old form stale", async () => {
    const [done, voided, stale] = [
      await opened(),
      await opened(),
      await opened(),
    ];
    await ok(closeJob(db("staff"), shop.id, closing(done)));
    await ok(voidJob(db("owner"), shop.id, voided.job));
    const history = asOwner(`
      insert into platform.maintenance_jobs (tenant_id, unit_id, status, is_history, done_on, closed_at, odometer_km)
      values ('${shop.id}', '${stale.unit}', 'done', true, '2026-03-01', now(), 5) returning id;`).split(
      "\n",
    )[0]!;
    await unchanged(shop.id, async () => {
      expect(
        await no(closeJob(db("staff"), shop.id, closing(done)), "not_open"),
      ).toEqual({ ok: false, reason: "not_open", status: "done" });
      expect(
        await no(closeJob(db("staff"), shop.id, closing(voided)), "not_open"),
      ).toEqual({ ok: false, reason: "not_open", status: "void" });
      await no(
        closeJob(
          db("staff"),
          shop.id,
          closing({ job: history, at: seen(history) }),
        ),
        "history_job",
      );
      await no(voidJob(db("owner"), shop.id, history), "history_job");
      await no(
        closeJob(
          db("staff"),
          shop.id,
          closing({ job: stale.job, at: "2026-12-01T00:00:00+00:00" }),
        ),
        "stale",
      );
    });
  });
});

describe("the reading: the plan's table, today being the 22nd there", () => {
  /** What is written: when, and what the vehicle shows after. */
  type Written = {
    at: "now" | "end" | { before: number };
    bike: number;
    correction?: boolean;
  };
  type Line = {
    n: number | string;
    what: string;
    /** Days from today. */
    day: number;
    log: (z: string, job: string) => Entry[];
    typed: number;
    asks?: {
      reason?: string;
      answers: string[];
      fromVoid?: boolean;
      earlier: number | null;
      later: number | null;
    };
    /** By the answer given; "" is a call with none. */
    then: Record<string, Written>;
  };
  const d20 = (z: string) => on(z, -2, "10:00");
  const evening = (z: string) => on(z, -1, "18:00");
  const LINES: Line[] = [
    {
      n: 1,
      what: "today, above the vehicle's reading",
      day: 0,
      log: () => [{ km: 13_120, at: ago("3 hours") }],
      typed: 13_150,
      then: { "": { at: "now", bike: 13_150 } },
    },
    {
      n: 2,
      what: "today, between yesterday's and today's (K)",
      day: 0,
      log: (z) => [
        { km: 13_000, at: d20(z) },
        { km: 13_120, at: ago("1 hour") },
      ],
      typed: 13_050,
      asks: {
        answers: ["earlier_today", "odometer_wrong"],
        earlier: 13_000,
        later: 13_120,
      },
      then: {
        earlier_today: { at: { before: 13_120 }, bike: 13_120 },
        odometer_wrong: { at: "now", bike: 13_050, correction: true },
      },
    },
    {
      n: 3,
      what: "today, far below both",
      day: 0,
      log: (z) => [
        { km: 13_000, at: d20(z) },
        { km: 13_120, at: ago("1 hour") },
      ],
      typed: 1_305,
      asks: {
        answers: ["log_only", "odometer_wrong"],
        earlier: 13_000,
        later: 13_120,
      },
      then: {
        log_only: { at: { before: 13_120 }, bike: 13_120 },
        odometer_wrong: { at: "now", bike: 1_305, correction: true },
      },
    },
    {
      n: 4,
      what: "today, below a reading of an earlier day (F)",
      day: 0,
      log: (z) => [{ km: 13_400, at: d20(z) }],
      typed: 13_040,
      asks: { answers: ["odometer_wrong"], earlier: 13_400, later: null },
      then: { odometer_wrong: { at: "now", bike: 13_040, correction: true } },
    },
    {
      n: 5,
      what: "yesterday, nothing after it (G)",
      day: -1,
      log: (z) => [{ km: 12_900, at: d20(z) }],
      typed: 13_050,
      then: { "": { at: "end", bike: 13_050 } },
    },
    {
      n: 6,
      what: "yesterday, below a reading of the day before, nothing after",
      day: -1,
      log: (z) => [{ km: 13_400, at: d20(z) }],
      typed: 13_040,
      asks: { answers: ["odometer_wrong"], earlier: 13_400, later: null },
      then: { odometer_wrong: { at: "end", bike: 13_040, correction: true } },
    },
    {
      n: 7,
      what: "yesterday, below that evening's reading (G)",
      day: -1,
      log: (z) => [
        { km: 13_000, at: d20(z) },
        { km: 13_090, at: evening(z) },
      ],
      typed: 13_050,
      then: { "": { at: { before: 13_090 }, bike: 13_090 } },
    },
    {
      n: 8,
      what: "yesterday, far below both",
      day: -1,
      log: (z) => [
        { km: 13_000, at: d20(z) },
        { km: 13_090, at: evening(z) },
      ],
      typed: 1_305,
      asks: { answers: ["log_only"], earlier: 13_000, later: 13_090 },
      then: { log_only: { at: { before: 13_090 }, bike: 13_090 } },
    },
    {
      n: 9,
      what: "yesterday, between the day before's and today's (G)",
      day: -1,
      log: (z) => [
        { km: 13_000, at: d20(z) },
        { km: 13_120, at: ago("1 hour") },
      ],
      typed: 13_050,
      then: { "": { at: "end", bike: 13_120 } },
    },
    {
      n: 10,
      what: "yesterday, far below the day before's (J)",
      day: -1,
      log: (z) => [
        { km: 13_000, at: d20(z) },
        { km: 13_120, at: ago("1 hour") },
      ],
      typed: 1_305,
      asks: { answers: ["log_only"], earlier: 13_000, later: 13_120 },
      then: { log_only: { at: "end", bike: 13_120 } },
    },
    {
      n: 11,
      what: "yesterday, above the vehicle's reading (G)",
      day: -1,
      log: (z) => [
        { km: 13_000, at: d20(z) },
        { km: 13_120, at: ago("1 hour") },
      ],
      typed: 13_500,
      asks: {
        reason: "above_odometer",
        answers: [],
        earlier: 13_000,
        later: 13_120,
      },
      then: {},
    },
    {
      n: 12,
      what: "yesterday, above this morning's reading but not above the vehicle's (Q, fault 1)",
      day: -1,
      log: (z) => [
        { km: 13_000, at: d20(z) },
        { km: 13_120, at: ago("3 hours") },
        { km: 13_520, at: ago("2 hours") },
      ],
      typed: 13_500,
      asks: {
        reason: "above_later_reading",
        answers: ["log_only"],
        earlier: 13_000,
        later: 13_120,
      },
      then: { log_only: { at: "end", bike: 13_520 } },
    },
    {
      n: 13,
      what: "yesterday, the latest a voided job's of that day (R, fault 2)",
      day: -1,
      log: (z, job) => [
        { km: 13_000, at: d20(z) },
        { km: 13_500, at: endOf(z, -1), job },
      ],
      typed: 13_050,
      asks: {
        answers: ["odometer_wrong", "log_only"],
        fromVoid: true,
        earlier: 13_000,
        later: 13_500,
      },
      then: {
        odometer_wrong: { at: "end", bike: 13_050, correction: true },
        log_only: { at: { before: 13_500 }, bike: 13_500 },
      },
    },
    {
      n: 14,
      what: "yesterday, the latest a voided job's of today (R, fault 2)",
      day: -1,
      log: (z, job) => [
        { km: 13_000, at: d20(z) },
        { km: 13_500, at: ago("1 hour"), job },
      ],
      typed: 13_050,
      asks: {
        answers: ["log_only"],
        fromVoid: true,
        earlier: 13_000,
        later: 13_500,
      },
      then: { log_only: { at: "end", bike: 13_500 } },
    },
    {
      n: 15,
      what: "before the first reading, below it",
      day: -12,
      log: (z) => [{ km: 13_000, at: d20(z) }],
      typed: 12_500,
      then: { "": { at: "end", bike: 13_000 } },
    },
    {
      n: 16,
      what: "before a first reading of 0 (Q, fault 1)",
      day: -12,
      log: (z) => [
        { km: 0, at: d20(z) },
        { km: 13_000, at: ago("1 hour") },
      ],
      typed: 12_500,
      asks: {
        reason: "above_later_reading",
        answers: ["log_only"],
        earlier: null,
        later: 0,
      },
      then: { log_only: { at: "end", bike: 13_000 } },
    },
    {
      n: 18,
      what: "point 1: yesterday, a true evening reading before a voided job's latest",
      day: -1,
      log: (z, job) => [
        { km: 13_000, at: d20(z) },
        { km: 13_060, at: evening(z) },
        { km: 13_500, at: endOf(z, -1), job },
      ],
      typed: 13_050,
      asks: {
        answers: ["log_only"],
        fromVoid: true,
        earlier: 13_000,
        later: 13_060,
      },
      then: { log_only: { at: { before: 13_060 }, bike: 13_500 } },
    },
    {
      n: "13 today",
      what: "today, the latest a voided job's of today: both answers, the correction first",
      day: 0,
      log: (z, job) => [
        { km: 13_000, at: d20(z) },
        { km: 13_500, at: ago("1 hour"), job },
      ],
      typed: 13_050,
      asks: {
        answers: ["odometer_wrong", "log_only"],
        fromVoid: true,
        earlier: 13_000,
        later: 13_500,
      },
      then: {
        odometer_wrong: { at: "now", bike: 13_050, correction: true },
        log_only: { at: { before: 13_500 }, bike: 13_500 },
      },
    },
    {
      n: "18 today",
      what: "today, a true reading between and a voided job's latest: the ordinary question",
      day: 0,
      log: (z, job) => [
        { km: 13_000, at: d20(z) },
        { km: 13_060, at: ago("2 hours") },
        { km: 13_500, at: ago("1 hour"), job },
      ],
      typed: 13_050,
      asks: {
        answers: ["earlier_today", "odometer_wrong"],
        fromVoid: true,
        earlier: 13_000,
        later: 13_060,
      },
      then: {
        earlier_today: { at: { before: 13_060 }, bike: 13_500 },
        odometer_wrong: { at: "now", bike: 13_050, correction: true },
      },
    },
  ];

  const scene = async (line: Line) => {
    const unit = await newBike();
    setLog(shop.id, unit, line.log(midday, voidedJob(shop, unit)));
    return unit;
  };
  const sent = (unit: string, line: Line, lowerAnswer?: string): Job => ({
    unit_id: unit,
    tasks: oil(),
    odometer_km: line.typed,
    // Today is the default.
    ...(line.day === 0 ? {} : { done_on: dayAt(midday, line.day) }),
    ...(lowerAnswer ? { lower_answer: lowerAnswer } : {}),
  });

  it.each(LINES.map((l) => [l.n, l.what, l] as const))(
    "line %s: %s",
    async (_n, _what, line) => {
      const unit = await scene(line);
      if (line.asks) {
        const was = logOf(unit);
        const latest = was.at(-1)!;
        const kmAt = (km: number | null) =>
          km === null ? null : was.find((r) => r.km === km)!;
        // Unanswered, and with every answer that is not offered.
        const others = ["earlier_today", "log_only", "odometer_wrong"].filter(
          (x) => !line.asks!.answers.includes(x),
        );
        await unchanged(shop.id, async () => {
          for (const given of [undefined, ...others]) {
            const a = await no(
              logJob(db("staff"), shop.id, sent(unit, line, given)),
              line.asks!.reason ?? "lower_reading",
            );
            expect(Object.keys(a).sort()).toEqual([
              "answers",
              "current",
              "current_at",
              "current_from_void",
              "earlier",
              "later",
              "ok",
              "reason",
            ]);
            expect(a).toMatchObject({
              answers: line.asks!.answers,
              current: latest.km,
              current_from_void: line.asks!.fromVoid ?? false,
            });
            expect(same(a.current_at)).toBe(latest.at);
            for (const side of ["earlier", "later"] as const) {
              const row = kmAt(line.asks![side]);
              const got = a[side] as { km: number; at: string } | null;
              expect([side, got && { km: got.km, at: same(got.at) }]).toEqual([
                side,
                row && { km: row.km, at: row.at },
              ]);
            }
          }
        });
      }
      for (const [given, want] of Object.entries(line.then)) {
        const mine = given === "" ? unit : await scene(line);
        const was = logOf(mine);
        const from = instant("clock_timestamp()");
        const a = await ok(
          logJob(
            db("staff"),
            shop.id,
            sent(mine, line, given === "" ? undefined : given),
          ),
        );
        const written = logOf(mine).at(-1)!;
        expect(written).toMatchObject({
          km: line.typed,
          source: "service",
          job_id: a.job_id,
          is_correction: want.correction ?? false,
          live: true,
        });
        if (want.at === "now") {
          expect(written.at >= from).toBe(true);
          expect(written.at <= instant("clock_timestamp()")).toBe(true);
        } else if (want.at === "end") {
          expect(written.at).toBe(instant(endOf(midday, line.day)));
        } else {
          const { before } = want.at;
          const next = was.find((r) => r.km === before)!;
          expect(written.at).toBe(
            instant(`'${next.at}'::timestamptz - interval '1 microsecond'`),
          );
        }
        const start = was.at(-1)!.km;
        expect(kmOf(mine)).toBe(want.bike);
        expect(a).toMatchObject({
          repeat: false,
          status: "done",
          done_on: dayAt(midday, line.day),
          odometer_km: line.typed,
          current_odometer_km: want.bike,
          moved: want.bike !== start,
        });
        // A correction takes the higher ones out; anything else none.
        expect(
          logOf(mine)
            .filter((r) => !r.live)
            .map((r) => r.km),
        ).toEqual(
          want.correction
            ? was.filter((r) => r.km > line.typed).map((r) => r.km)
            : [],
        );
      }
    },
    60_000,
  );

  it("line 17: a day that has not come: date_in_future (P0001)", async () => {
    const unit = await newBike();
    const job = await opened();
    await unchanged(shop.id, async () => {
      const tomorrow = dayAt(midday, 1);
      await refused(
        logJob(db("staff"), shop.id, {
          unit_id: unit,
          tasks: oil(),
          odometer_km: 13_050,
          done_on: tomorrow,
        }),
        "date_in_future",
        "P0001",
      );
      await refused(
        closeJob(db("staff"), shop.id, closing(job, { done_on: tomorrow })),
        "date_in_future",
        "P0001",
      );
    });
  });

  it.each([2, 4, 9, 11, 13])(
    "close_job() asks and writes the same (line %s)",
    async (n) => {
      const line = LINES.find((l) => l.n === n)!;
      const unit = await scene(line);
      const made = await ok(
        openJob(db("staff"), shop.id, { unit_id: unit, tasks: oil() }),
      );
      const rest = sent(unit, line);
      delete rest.unit_id;
      delete rest.tasks;
      const call = (more: Job = {}) =>
        closeJob(db("staff"), shop.id, {
          id: made.job_id,
          expected_updated_at: made.updated_at,
          ...rest,
          ...more,
        });
      if (line.asks)
        await unchanged(shop.id, async () =>
          expect(
            await no(call(), line.asks!.reason ?? "lower_reading"),
          ).toMatchObject({ answers: line.asks!.answers }),
        );
      const [given] = Object.keys(line.then);
      if (given === undefined) return;
      const a = await ok(call(given === "" ? {} : { lower_answer: given }));
      expect(a.current_odometer_km).toBe(line.then[given]!.bike);
      expect(kmOf(unit)).toBe(line.then[given]!.bike);
    },
  );

  it("an answer no question asked for is no trouble: the job saves as it would without it", async () => {
    const unit = await newBike();
    const a = await ok(
      logJob(db("staff"), shop.id, {
        unit_id: unit,
        tasks: oil(),
        odometer_km: 13_050,
        lower_answer: "odometer_wrong",
      }),
    );
    expect(a.current_odometer_km).toBe(13_050);
    expect(logOf(unit).at(-1)!.is_correction).toBe(false);
  });

  it("a voided job's reading that is not the latest is skipped", async () => {
    const unit = await newBike();
    const job = voidedJob(shop, unit);
    setLog(shop.id, unit, [
      { km: 13_000, at: d20(midday) },
      { km: 13_500, at: on(midday, -1, "09:00"), job },
      { km: 13_120, at: ago("1 hour") },
    ]);
    asOwner(
      `begin; set local session_replication_role = replica; update platform.units set current_odometer_km = 13120 where id = '${unit}'; commit;`,
    );
    await ok(
      logJob(db("staff"), shop.id, {
        unit_id: unit,
        tasks: oil(),
        odometer_km: 13_050,
        done_on: dayAt(midday, -1),
      }),
    );
    expect(logOf(unit).at(-1)!.at).toBe(instant(endOf(midday, -1)));
  });
});

describe("the reading: the plan's longer examples", () => {
  const log = (unit: string, km: number, day: number, more: Job = {}) =>
    logJob(db("staff"), shop.id, {
      unit_id: unit,
      tasks: oil(),
      odometer_km: km,
      done_on: dayAt(midday, day),
      ...more,
    });
  const d20 = () => on(midday, -2, "10:00");

  it("two readings at one instant: the one written last is the one before the job, and the vehicle's latest", async () => {
    const [before, latest] = [await newBike(), await newBike()];
    setLog(shop.id, before, [
      { km: 13_000, at: d20(midday) },
      { km: 13_050, at: d20(midday) },
      { km: 13_120, at: ago("1 hour") },
    ]);
    const yesterday = {
      tasks: oil(),
      odometer_km: 13_020,
      done_on: dayAt(midday, -1),
    };
    expect(
      await no(
        logJob(db("staff"), shop.id, { unit_id: before, ...yesterday }),
        "lower_reading",
      ),
    ).toMatchObject({ answers: ["log_only"], earlier: { km: 13_050 } });
    // The voided one was written first: it is not the latest, so it is skipped.
    setLog(shop.id, latest, [
      { km: 13_000, at: d20(midday) },
      { km: 13_500, at: endOf(midday, -1), job: voidedJob(shop, latest) },
      { km: 13_050, at: endOf(midday, -1) },
    ]);
    await ok(logJob(db("staff"), shop.id, { unit_id: latest, ...yesterday }));
    expect(kmOf(latest)).toBe(13_050);
  });

  it("Q (fault 1): a vehicle added without its km: an old job is above_odometer until today's reading is saved, then it asks and saves", async () => {
    const unit = await newBike(0);
    setLog(shop.id, unit, [{ km: 0, at: d20() }]);
    await no(log(unit, 12_500, -12), "above_odometer");
    await reading(shop.id, unit, 13_000);
    await no(log(unit, 12_500, -12), "above_later_reading");
    await ok(log(unit, 12_500, -12, { lower_answer: "log_only" }));
  });

  it("Q (fault 1): 1,306 confirmed by mistake and put right to 13,120: an older job at 12,900 asks and saves", async () => {
    const unit = await newBike();
    setLog(shop.id, unit, [
      { km: 13_000, at: on(midday, -5, "10:00") },
      { km: 1_306, at: on(midday, -2, "10:00") },
      { km: 13_120, at: on(midday, -2, "11:00") },
    ]);
    // As the correction left it: the higher one superseded.
    asOwner(`
      begin; set local session_replication_role = replica;
      update platform.odometer_readings r set superseded_by = (
        select x.id from platform.odometer_readings x where x.unit_id = r.unit_id and x.km = 1306)
      where r.unit_id = '${unit}' and r.km = 13000;
      commit;`);
    await no(log(unit, 12_900, -6), "above_later_reading");
    await ok(log(unit, 12_900, -6, { lower_answer: "log_only" }));
    expect(kmOf(unit)).toBe(13_120);
  });

  it("Q (fault 1): after a log_only of 1,305 for the 10th, the 9th at 12,500 asks and saves", async () => {
    const unit = await newBike();
    setLog(shop.id, unit, [
      { km: 12_000, at: on(midday, -20, "10:00") },
      { km: 13_000, at: d20() },
    ]);
    await no(log(unit, 1_305, -12), "lower_reading");
    await ok(log(unit, 1_305, -12, { lower_answer: "log_only" }));
    await no(log(unit, 12_500, -13), "above_later_reading");
    await ok(log(unit, 12_500, -13, { lower_answer: "log_only" }));
    expect(kmOf(unit)).toBe(13_000);
  });

  it("R (fault 2): typed 13,500, voided, logged again at 13,050: odometer_wrong makes the vehicle 13,050", async () => {
    const unit = await newBike();
    setLog(shop.id, unit, [{ km: 13_000, at: d20() }]);
    const wrong = await ok(log(unit, 13_500, -1));
    expect(wrong.current_odometer_km).toBe(13_500);
    await ok(voidJob(db("manager"), shop.id, wrong.job_id as string));
    expect(kmOf(unit)).toBe(13_500);
    expect(await no(log(unit, 13_050, -1), "lower_reading")).toMatchObject({
      current_from_void: true,
      answers: ["odometer_wrong", "log_only"],
    });
    await ok(log(unit, 13_050, -1, { lower_answer: "odometer_wrong" }));
    expect(kmOf(unit)).toBe(13_050);
  });

  it("R (fault 2, point 1): line 14's and line 18's way out: the right km saved first as a correction, then the job saves with no question", async () => {
    for (const evening of [false, true]) {
      const unit = await newBike();
      const job = voidedJob(shop, unit);
      setLog(shop.id, unit, [
        { km: 13_000, at: d20() },
        ...(evening
          ? [
              { km: 13_060, at: on(midday, -1, "18:00") },
              { km: 13_500, at: endOf(midday, -1), job },
            ]
          : [{ km: 13_500, at: ago("1 hour"), job }]),
      ]);
      await no(log(unit, 13_050, -1), "lower_reading");
      await reading(shop.id, unit, 13_060, { confirm: true });
      await ok(log(unit, 13_050, -1));
      expect(kmOf(unit)).toBe(13_060);
      expect(
        logOf(unit)
          .filter((r) => r.live)
          .map((r) => r.km),
      ).toEqual(
        evening ? [13_000, 13_060, 13_060, 13_050] : [13_000, 13_060, 13_050],
      );
    }
  });

  it("W (fault 8): 13,120, 13,050, 13,080 and 13,060 for one past day: the second and third just before the first, the fourth asks", async () => {
    const unit = await newBike();
    setLog(shop.id, unit, [{ km: 13_000, at: d20() }]);
    expect((await ok(log(unit, 13_120, -1))).moved).toBe(true);
    expect((await ok(log(unit, 13_050, -1))).moved).toBe(false);
    expect((await ok(log(unit, 13_080, -1))).moved).toBe(false);
    // Before the 13,080 just written, and after the 13,050 at the same instant.
    expect(
      await no(log(unit, 13_060, -1), "above_later_reading"),
    ).toMatchObject({
      answers: ["log_only"],
      earlier: { km: 13_000 },
      later: { km: 13_050 },
    });
    await ok(log(unit, 13_060, -1, { lower_answer: "log_only" }));
    expect(kmOf(unit)).toBe(13_120);
  });

  it("a speedometer that was replaced, a known limit: 30,000, then 50 confirmed: last week's 29,900 is above_odometer", async () => {
    const unit = await newBike(30_000);
    setLog(shop.id, unit, [{ km: 30_000, at: on(midday, -3, "10:00") }]);
    await reading(shop.id, unit, 50, { confirm: true });
    await unchanged(shop.id, async () =>
      expect(
        await no(log(unit, 29_900, -7), "above_odometer"),
      ).toMatchObject({ current: 50, answers: [] }),
    );
  });
});

describe("what is due next", () => {
  /** A vehicle at `km` whose oil is due every 3,000 km from the start. */
  async function scheduled(km: number) {
    const product = await addModel(shop);
    await ok(
      saveSchedule(db("owner"), shop.id, {
        product_id: product,
        tasks: [{ task_id: tasks.oil, enabled: true, every_km: 3_000 }],
      }),
    );
    return bike(shop, product, km, { location_id: middayPlace });
  }
  const countedFrom = async (unit: string) =>
    (await basisOf(db("owner"), shop.id, [unit])).units[0]!.tasks[0]!
      .counted_from;

  it("A: oil logged in one call today at 13,050 counts from 13,050: next due 16,050. No block, no change of status", async () => {
    const unit = await scheduled(13_000);
    await ok(
      logJob(db("staff"), shop.id, {
        unit_id: unit,
        tasks: oil(),
        odometer_km: 13_050,
      }),
    );
    expect(await countedFrom(unit)).toMatchObject({ km: 13_050, kind: "job" });
    expect(blocksOf(unit)).toEqual([]);
    expect(
      sqlValue(`select status from platform.units where id = '${unit}';`),
    ).toBe("active");
  });

  it("E: the second of two oil jobs voided: it counts from the first again; the reading stays", async () => {
    const unit = await scheduled(10_000);
    const log = (km: number) =>
      logJob(db("staff"), shop.id, {
        unit_id: unit,
        tasks: oil(),
        odometer_km: km,
      });
    await ok(log(10_000));
    const second = await ok(log(13_000));
    await reading(shop.id, unit, 13_050);
    expect(await countedFrom(unit)).toMatchObject({ km: 13_000 });
    await ok(voidJob(db("owner"), shop.id, second.job_id as string));
    expect(await countedFrom(unit)).toMatchObject({ km: 10_000, kind: "job" });
    expect(kmOf(unit)).toBe(13_050);
    expect(logOf(unit).map((r) => r.km)).toContain(13_000);
  });

  it("O: a job from before the schedule's start replaces the start: logged at 9,000, due at 12,000", async () => {
    const unit = await scheduled(12_000);
    await reading(shop.id, unit, 13_050);
    expect(await countedFrom(unit)).toMatchObject({
      km: 12_000,
      kind: "start",
    });
    await ok(
      logJob(db("staff"), shop.id, {
        unit_id: unit,
        tasks: oil(),
        odometer_km: 9_000,
        done_on: dayAt(midday, -30),
      }),
    );
    expect(await countedFrom(unit)).toMatchObject({ km: 9_000, kind: "job" });
  });

  it("P: two jobs on one day: the higher counts", async () => {
    const unit = await scheduled(12_900);
    setLog(shop.id, unit, [{ km: 12_900, at: on(midday, -2, "10:00") }]);
    for (const km of [13_080, 13_050])
      await ok(
        logJob(db("staff"), shop.id, {
          unit_id: unit,
          tasks: oil(),
          odometer_km: km,
          done_on: dayAt(midday, -1),
        }),
      );
    expect(await countedFrom(unit)).toMatchObject({ km: 13_080 });
  });
});

describe("the day at the vehicle's place", () => {
  const PLACES = ["Pacific/Kiritimati", "Pacific/Pago_Pago"] as const;

  it("two places 25 hours apart: each one's today is taken and its tomorrow refused, by its own clock", async () => {
    for (const zone of PLACES) {
      const unit = await bike(shop, model, 13_000, {
        location_id: await addPlace(shop, zone),
      });
      const log = (day: number, km: number) =>
        logJob(db("staff"), shop.id, {
          unit_id: unit,
          tasks: oil(),
          odometer_km: km,
          done_on: dayAt(zone, day),
        });
      await refused(log(1, 13_010), "date_in_future", "P0001");
      expect((await ok(log(0, 13_010))).moved).toBe(true);
      const today = await ok(
        logJob(db("staff"), shop.id, {
          unit_id: unit,
          tasks: oil(),
          odometer_km: 13_020,
        }),
      );
      expect(today.done_on).toBe(dayAt(zone));
    }
    // The two days are never the same: the test means what it says.
    expect(dayAt(PLACES[0])).not.toBe(dayAt(PLACES[1]));
  });

  const end = (day: string, zone: string) =>
    instant(`platform_private.local_day_end('${day}', '${zone}')`);

  it("local_day_end(): an ordinary day, New York's two clock changes, and Havana, whose midnight comes twice", () => {
    expect(end("2026-12-21", "Asia/Bangkok")).toBe(
      "2026-12-21T16:59:59.999999Z",
    );
    // 8 March 2026 has 23 hours there, 1 November 25.
    expect(end("2026-03-07", "America/New_York")).toBe(
      "2026-03-08T04:59:59.999999Z",
    );
    expect(end("2026-03-08", "America/New_York")).toBe(
      "2026-03-09T03:59:59.999999Z",
    );
    expect(end("2026-10-31", "America/New_York")).toBe(
      "2026-11-01T03:59:59.999999Z",
    );
    expect(end("2026-11-01", "America/New_York")).toBe(
      "2026-11-02T04:59:59.999999Z",
    );
    // At 1:00 on 2 November 2025 Havana went back to 0:00: the day before
    // ended at the FIRST midnight, 04:00 UTC. (A past year on purpose: the
    // zone data of 2026 has no such change there.)
    expect(end("2025-11-01", "America/Havana")).toBe(
      "2025-11-02T03:59:59.999999Z",
    );
    // Nuuk's day before its change in March has no 23:59:59: the midnight
    // itself is the earlier of the two there.
    expect(end("2026-03-28", "America/Nuuk")).toBe(
      "2026-03-29T00:59:59.999999Z",
    );
    // At 0:00 on 8 March it goes on to 1:00: there is no midnight.
    expect(end("2026-03-07", "America/Havana")).toBe(
      "2026-03-08T04:59:59.999999Z",
    );
  });

  it("a job of 1 November 2025 in Havana is logged at that instant", async () => {
    const unit = await bike(shop, model, 0, {
      location_id: await addPlace(shop, "America/Havana"),
    });
    setLog(shop.id, unit, [{ km: 100, at: "'2025-10-01T00:00:00Z'" }]);
    await ok(
      logJob(db("staff"), shop.id, {
        unit_id: unit,
        tasks: oil(),
        odometer_km: 200,
        done_on: "2025-11-01",
      }),
    );
    expect(logOf(unit).at(-1)!.at).toBe("2025-11-02T03:59:59.999999Z");
  });
});

describe("the same call twice", () => {
  it("open_job() and log_job(): the first job again, repeat: true, as it is now, and nothing written", async () => {
    const [a, b] = [await newBike(), await newBike()];
    const open = {
      unit_id: a,
      tasks: oil(),
      hold: true,
      hold_until: null,
      idempotency_key: key(),
    };
    const first = await ok(openJob(db("staff"), shop.id, open));
    const log = {
      unit_id: b,
      tasks: oil(),
      odometer_km: 13_050,
      idempotency_key: key(),
    };
    const logged = await ok(logJob(db("staff"), shop.id, log));
    await unchanged(shop.id, async () => {
      expect(await ok(openJob(db("staff"), shop.id, open))).toEqual({
        ...first,
        repeat: true,
      });
      expect(await ok(logJob(db("staff"), shop.id, log))).toEqual({
        ...logged,
        repeat: true,
        // Nothing moved in this call.
        moved: false,
      });
    });
    expect(Object.keys(logged).sort()).toEqual([
      "current_odometer_km",
      "done_on",
      "job_id",
      "moved",
      "odometer_km",
      "ok",
      "repeat",
      "status",
      "updated_at",
    ]);
  });

  it("the hold it answers is the job's as it is now: none once its block is on another vehicle (point 4)", async () => {
    const open = {
      unit_id: await newBike(),
      tasks: oil(),
      hold: true,
      hold_until: null,
      idempotency_key: key(),
    };
    const first = await ok(openJob(db("staff"), shop.id, open));
    const elsewhere = await newBike();
    asOwner(
      `update platform.unit_blocks set unit_id = '${elsewhere}' where id = '${(first.hold as { block_id: string }).block_id}';`,
    );
    expect(await ok(openJob(db("staff"), shop.id, open))).toEqual({
      ...first,
      repeat: true,
      hold: null,
    });
  });

  it("U (fault 5): the answer given is part of the call: the same key with another answer is key_reused", async () => {
    const unit = await newBike();
    setLog(shop.id, unit, [
      { km: 13_000, at: on(midday, -2, "10:00") },
      { km: 13_120, at: ago("1 hour") },
    ]);
    const job = {
      unit_id: unit,
      tasks: oil(),
      odometer_km: 13_050,
      idempotency_key: key(),
    };
    // A question wrote nothing, so its answer may use the same key.
    await no(logJob(db("staff"), shop.id, job), "lower_reading");
    const early = { ...job, lower_answer: "earlier_today" };
    const saved = await ok(logJob(db("staff"), shop.id, early));
    await unchanged(shop.id, async () => {
      expect(await ok(logJob(db("staff"), shop.id, early))).toMatchObject({
        repeat: true,
        job_id: saved.job_id,
      });
      expect(
        await no(
          logJob(db("staff"), shop.id, {
            ...job,
            lower_answer: "odometer_wrong",
          }),
          "key_reused",
        ),
      ).toEqual({ ok: false, reason: "key_reused", job_id: saved.job_id });
    });
    expect(kmOf(unit)).toBe(13_120);
  });

  it("anything else with that key is key_reused: another task, another vehicle, another person, the other function", async () => {
    const [unit, other] = [await newBike(), await newBike()];
    const job = { unit_id: unit, tasks: oil(), idempotency_key: key() };
    const { job_id } = await ok(openJob(db("staff"), shop.id, job));
    await unchanged(shop.id, async () => {
      for (const called of [
        openJob(db("staff"), shop.id, {
          ...job,
          tasks: [{ task_id: tasks.belt }],
        }),
        openJob(db("staff"), shop.id, { ...job, unit_id: other }),
        openJob(db("manager"), shop.id, job),
        logJob(db("staff"), shop.id, { ...job, odometer_km: 13_050 }),
      ])
        expect(await no(called, "key_reused")).toMatchObject({ job_id });
    });
    // Another shop's key is its own.
    const theirs = await bike(newYork, await addModel(newYork));
    await ok(
      openJob(db("staff", newYork), newYork.id, {
        unit_id: theirs,
        notes: "x",
        idempotency_key: job.idempotency_key,
      }),
    );
  });

  it("L: the costs are compared with the ones first sent, whatever they are now; without a cost key they are not compared", async () => {
    const unit = await newBike();
    const job = {
      unit_id: unit,
      tasks: oil(),
      idempotency_key: key(),
      parts_cost: 45_000,
      labour_cost: 20_000,
    };
    const first = await ok(openJob(db("mechanic"), shop.id, job));
    await ok(
      closeJob(db("manager"), shop.id, {
        id: first.job_id,
        expected_updated_at: first.updated_at,
        odometer_km: 13_050,
        parts_cost: 50_000,
      }),
    );
    await unchanged(shop.id, async () => {
      expect(await ok(openJob(db("mechanic"), shop.id, job))).toMatchObject({
        repeat: true,
        status: "done",
      });
      const bare: Job = { ...job };
      delete bare.parts_cost;
      delete bare.labour_cost;
      expect(await ok(openJob(db("mechanic"), shop.id, bare))).toMatchObject({
        repeat: true,
      });
      for (const cost of [
        { parts_cost: 46_000 },
        { parts_cost: 50_000 },
        { labour_cost: null },
      ])
        await no(
          openJob(db("mechanic"), shop.id, { ...job, ...cost }),
          "key_reused",
        );
    });
    expect(costOf(first.job_id)).toMatchObject({ parts_cost: 50_000 });
  });

  it("L for log_job(): the same rules, for the person, the task and the costs", async () => {
    const job = {
      unit_id: await newBike(),
      tasks: oil(),
      odometer_km: 13_050,
      idempotency_key: key(),
      parts_cost: 45_000,
      labour_cost: 20_000,
    };
    const again = (more: Job = {}, role: Role = "mechanic") =>
      logJob(db(role), shop.id, { ...job, ...more });
    const { job_id } = await ok(again());
    // As a later correction of the costs leaves it.
    asOwner(
      `update platform.maintenance_job_costs set parts_cost = 50000 where job_id = '${String(job_id)}';`,
    );
    await unchanged(shop.id, async () => {
      expect(await ok(again())).toMatchObject({ repeat: true, job_id });
      const bare: Job = { ...job };
      delete bare.parts_cost;
      delete bare.labour_cost;
      expect(await ok(logJob(db("mechanic"), shop.id, bare))).toMatchObject({
        repeat: true,
        job_id,
      });
      for (const called of [
        again({}, "manager"),
        again({ tasks: [{ task_id: tasks.belt }] }),
        again({ odometer_km: 13_051 }),
        again({ parts_cost: 50_000 }),
        again({ labour_cost: null }),
      ])
        expect(await no(called, "key_reused")).toMatchObject({ job_id });
    });
  });

  it("no cost row counts as null and null", async () => {
    const unit = await newBike();
    const job = { unit_id: unit, tasks: oil(), idempotency_key: key() };
    await ok(openJob(db("mechanic"), shop.id, job));
    expect(
      await ok(
        openJob(db("mechanic"), shop.id, {
          ...job,
          parts_cost: null,
          labour_cost: null,
        }),
      ),
    ).toMatchObject({ repeat: true });
    await no(
      openJob(db("mechanic"), shop.id, { ...job, parts_cost: 5 }),
      "key_reused",
    );
  });

  it("the fingerprint on the job's row says nothing of money: the same with and without costs", async () => {
    const unit = await newBike();
    const body = { unit_id: unit, tasks: oil() };
    const [a, b] = [
      await ok(openJob(db("mechanic"), shop.id, body)),
      await ok(openJob(db("mechanic"), shop.id, { ...body, parts_cost: 777 })),
    ];
    expect(jobRow(a.job_id).request_hash).toMatch(/^[0-9a-f]{32}$/);
    expect(jobRow(a.job_id).request_hash).toBe(jobRow(b.job_id).request_hash);
  });

  it("it is answered on a vehicle sold since", async () => {
    const unit = await newBike();
    const job = { unit_id: unit, tasks: oil(), idempotency_key: key() };
    await ok(openJob(db("staff"), shop.id, job));
    asOwner(
      `update platform.units set status = 'sold' where id = '${unit}';`,
    );
    expect(await ok(openJob(db("staff"), shop.id, job))).toMatchObject({
      repeat: true,
    });
  });
});

describe("void_job()", () => {
  it("the whole answer; the job stays with who and why; costs, tasks and the reading stay; a second tap is already_void", async () => {
    const job = await opened({ parts_cost: 500 });
    await ok(closeJob(db("staff"), shop.id, closing(job)));
    const closed = jobRow(job.job).closed_at;
    const a = await ok(
      voidJob(db("manager"), shop.id, job.job, " Wrong vehicle "),
    );
    expect(Object.keys(a).sort()).toEqual([
      "hold_removed",
      "job_id",
      "ok",
      "status",
      "updated_at",
    ]);
    expect(a).toMatchObject({
      job_id: job.job,
      status: "void",
      hold_removed: false,
    });
    const row = jobRow(job.job);
    expect(row).toMatchObject({
      status: "void",
      voided_by: shop.members.manager.id,
      void_reason: "Wrong vehicle",
      closed_at: closed,
    });
    expect(same(a.updated_at)).toBe(same(row.updated_at));
    expect(costOf(job.job)).toMatchObject({ parts_cost: 500 });
    expect(tasksOf(job.job)).toEqual([`${tasks.oil} - - -`]);
    expect(kmOf(job.unit)).toBe(13_050);
    expect(logOf(job.unit).at(-1)).toMatchObject({ live: true, km: 13_050 });
    await unchanged(shop.id, () =>
      no(voidJob(db("owner"), shop.id, job.job), "already_void"),
    );
  });

  it("the hold's block goes whole: running, ended or not begun; closed_at is filled when it was empty", async () => {
    for (const [from, until] of [
      [ago("2 hours"), null],
      [ago("2 hours"), ago("1 hour")],
      [ahead("1 hour"), ahead("2 hours")],
    ] as const) {
      const job = await opened({ hold: true, hold_until: null });
      setBlock(job.hold!.block_id, from, until);
      const a = await ok(voidJob(db("owner"), shop.id, job.job));
      expect(a.hold_removed).toBe(true);
      expect(blocksOf(job.unit)).toEqual([]);
      const row = jobRow(job.job);
      expect(row).toMatchObject({ status: "void", block_id: null });
      expect(row.closed_at).not.toBeNull();
      expect(same(a.updated_at)).toBe(same(row.updated_at));
      // The audit log keeps the block, and who removed it.
      expect(
        sqlValue(
          `select count(*) from platform.audit_events where entity = 'unit_blocks' and entity_id = '${job.hold!.block_id}' and action = 'delete' and actor = '${shop.members.owner.id}';`,
        ),
      ).toBe("1");
    }
  });

  it("its earlier holds go too; one that is on another vehicle now, or is no downtime, stays", async () => {
    const job = await opened({ hold: true, hold_until: null });
    const elsewhere = await newBike();
    const earlier = downtime(shop, job.unit, ago("3 days"), ago("2 days"));
    const moved = downtime(shop, elsewhere, ago("3 days"), ago("2 days"));
    const transfer = asOwner(`
      insert into platform.unit_blocks (tenant_id, unit_id, kind, period)
      values ('${shop.id}', '${job.unit}', 'transfer', tstzrange(${ago("9 days")}, ${ago("8 days")}, '[)')) returning id;`).split(
      "\n",
    )[0]!;
    asOwner(
      `update platform.maintenance_jobs set earlier_block_ids = array['${earlier}', '${moved}', '${transfer}']::uuid[] where id = '${job.job}';`,
    );
    const a = await ok(voidJob(db("owner"), shop.id, job.job));
    expect(a.hold_removed).toBe(true);
    expect(blocksOf(job.unit).map((b) => b.id)).toEqual([transfer]);
    expect(blocksOf(elsewhere).map((b) => b.id)).toEqual([moved]);
    expect(jobRow(job.job).earlier_block_ids).toEqual([]);
  });

  it("Z (point 4): its hold moved to another vehicle stays there, and the job forgets it", async () => {
    const job = await opened({ hold: true, hold_until: null });
    const elsewhere = await newBike();
    asOwner(
      `update platform.unit_blocks set unit_id = '${elsewhere}' where id = '${job.hold!.block_id}';`,
    );
    const a = await ok(voidJob(db("owner"), shop.id, job.job));
    expect(a.hold_removed).toBe(false);
    expect(blocksOf(elsewhere)).toHaveLength(1);
    expect(jobRow(job.job).block_id).toBeNull();
  });
});

describe("revert_return(): a job's hold in the way is named", () => {
  beforeAll(() => setStaff(shop, "staff_can_revert", true));

  /** Due in 7 hours, returned by mistake an hour ago, free since 30 minutes. */
  async function returned(count = 1) {
    const v = await vehicle(shop, count, { after: 30 });
    const span = between(-120, 420);
    const o = await order(
      shop,
      v.units.map((unit) => ({
        product: v.id,
        unit,
        from: span.start,
        to: span.end,
      })),
    );
    expect(await answer(pickUp(db("staff"), shop, o.orderId))).toMatchObject({
      ok: true,
    });
    const units = o.unitIds.map((u) => u[0]!);
    expect(
      await answer(
        returnRental(db("staff"), shop, o.orderId, o.rentalIds[0]!),
      ),
    ).toMatchObject({ ok: true });
    const blocks = units.map((u) => blocksOf(u)[0]!.id);
    setBlock(blocks[0], ago("2 hours"), ago("30 minutes"));
    return { units, unit: units[0]!, o, blocks };
  }
  const undo = (o: { orderId: string; rentalIds: string[] }, role: Role) =>
    answer(revertReturn(db(role), shop, o.orderId, o.rentalIds[0]!));
  const job = async (unit: string, more: Job = {}) => {
    const made = await ok(
      openJob(db("mechanic"), shop.id, {
        unit_id: unit,
        tasks: [{ task_id: tasks.brakes }],
        hold: true,
        hold_until: null,
        ...more,
      }),
    );
    return {
      id: made.job_id as string,
      at: made.updated_at as string,
      block: (made.hold as { block_id: string }).block_id,
    };
  };

  it("S (fault 3): staff are told which job; staff and the mechanic can't void it; a manager's void clears it, and the undo then works for staff. Open, ended or closed", async () => {
    for (const state of ["running", "ended", "closed"] as const) {
      const { unit, o } = await returned();
      const j = await job(unit);
      setBlock(
        j.block,
        ago("20 minutes"),
        state === "ended" ? ago("10 minutes") : null,
      );
      if (state === "closed")
        await ok(
          closeJob(db("mechanic"), shop.id, {
            id: j.id,
            expected_updated_at: j.at,
            odometer_km: 100,
          }),
        );
      const block = blockRow(j.block)!;
      await unchanged(shop.id, async () => {
        const a = await undo(o, "staff");
        const way = a.in_the_way as {
          jobs: Record<string, unknown>[];
          others: boolean;
        };
        expect(a).toEqual({
          ok: false,
          reason: "unit_taken",
          in_the_way: {
            jobs: [
              {
                job_id: j.id,
                unit_id: unit,
                status: state === "closed" ? "done" : "open",
                opened_at: expect.any(String),
                tasks: [{ task_id: tasks.brakes, code: "brakes", name: null }],
                from: expect.any(String),
                until: block.until === null ? null : expect.any(String),
              },
            ],
            others: false,
          },
        });
        expect(same(way.jobs[0]!.from)).toBe(block.from);
        if (block.until)
          expect(same(way.jobs[0]!.until)).toBe(block.until);
        await no(voidJob(db("staff"), shop.id, j.id), "not_allowed");
        await no(voidJob(db("mechanic"), shop.id, j.id), "not_allowed");
      });
      await ok(
        voidJob(db(state === "ended" ? "owner" : "manager"), shop.id, j.id),
      );
      expect(await undo(o, "staff")).toMatchObject({ ok: true });
    }
  }, 60_000);

  it("a job with only a note: named with no tasks. A task of the shop's own: by its name", async () => {
    const [noted, named] = [await returned(), await returned()];
    await job(noted.unit, { tasks: [], notes: "Rattles" });
    expect((await undo(noted.o, "staff")).in_the_way).toMatchObject({
      jobs: [{ tasks: [] }],
      others: false,
    });
    const own = (
      await ok(saveTask(db("owner"), shop.id, { name: "Polish mirrors" }))
    ).task_id as string;
    await job(named.unit, { tasks: [{ task_id: own }] });
    expect((await undo(named.o, "staff")).in_the_way).toMatchObject({
      jobs: [{ tasks: [{ task_id: own, code: null, name: "Polish mirrors" }] }],
    });
  });

  it("two jobs in the way of one return: both, oldest first", async () => {
    const { unit, o } = await returned();
    const a = await job(unit);
    setBlock(a.block, ago("20 minutes"), ago("10 minutes"));
    const second = await job(unit);
    const way = (await undo(o, "staff")).in_the_way as {
      jobs: { job_id: string }[];
    };
    expect(way.jobs.map((j) => j.job_id)).toEqual([a.id, second.id]);
  });

  it("a job beside something else: others is true. Without a job, exactly today's answer", async () => {
    const [both, alone] = [await returned(), await returned()];
    const a = await job(both.unit);
    setBlock(a.block, ago("20 minutes"), ago("10 minutes"));
    for (const { unit } of [both, alone])
      downtime(shop, unit, ahead("1 hour"), ahead("2 hours"));
    expect((await undo(both.o, "staff")).in_the_way).toMatchObject({
      jobs: [{ job_id: a.id }],
      others: true,
    });
    expect(await undo(alone.o, "staff")).toEqual({
      ok: false,
      reason: "unit_taken",
    });
  });

  it("Z (point 4): another vehicle's job's block moved here is not named, alone or beside this vehicle's own job", async () => {
    const { unit, o } = await returned();
    const other = await opened({ hold: true, hold_until: null });
    asOwner(
      `update platform.unit_blocks set unit_id = '${unit}', period = tstzrange(${ahead("1 hour")}, ${ahead("2 hours")}, '[)') where id = '${other.hold!.block_id}';`,
    );
    expect(await undo(o, "staff")).toEqual({ ok: false, reason: "unit_taken" });
    const own = await ok(
      openJob(db("mechanic"), shop.id, {
        unit_id: unit,
        tasks: oil(),
        hold: true,
        hold_until: new Date(Date.now() + 30 * 60_000).toISOString(),
      }),
    );
    expect((await undo(o, "staff")).in_the_way).toMatchObject({
      jobs: [{ job_id: own.job_id }],
      others: true,
    });
  });

  it("through one of the job's earlier holds as well", async () => {
    const { unit, o } = await returned();
    const made = await ok(
      openJob(db("mechanic"), shop.id, { unit_id: unit, tasks: oil() }),
    );
    const earlier = downtime(shop, unit, ago("20 minutes"), ago("10 minutes"));
    asOwner(
      `update platform.maintenance_jobs set earlier_block_ids = array['${earlier}']::uuid[] where id = '${String(made.job_id)}';`,
    );
    expect((await undo(o, "staff")).in_the_way).toMatchObject({
      jobs: [{ job_id: made.job_id }],
      others: false,
    });
    await ok(voidJob(db("owner"), shop.id, made.job_id as string));
    expect(await undo(o, "staff")).toMatchObject({ ok: true });
  });

  it("S: after a late return the undo can work beside the hold: the vehicle is out with a hold on it", async () => {
    const { unit, o, blocks } = await returned();
    // Booked to end 90 minutes ago, buffer to an hour ago; back 30 ago.
    asOwner(`
      begin; set local session_replication_role = replica;
      update platform.reservations set starts_at = ${ago("4 hours")}, ends_at = ${ago("90 minutes")},
        block_period = tstzrange(${ago("5 hours")}, ${ago("60 minutes")}, '[)')
      where id = '${o.reservationIds[0]}';
      commit;`);
    const j = await job(unit);
    expect(await undo(o, "staff")).toMatchObject({ ok: true });
    expect(blockRow(j.block)).not.toBeNull();
    expect(blockRow(blocks[0])).not.toBeNull();
  });
});

describe("deleting", () => {
  it("Y (point 3): a vehicle with a done job, its reading, a cost and an ended hold is deleted, and all of them with it", async () => {
    const job = await opened({
      hold: true,
      hold_until: null,
      parts_cost: 100,
    });
    setBlock(job.hold!.block_id, ago("3 hours"), null);
    await ok(closeJob(db("staff"), shop.id, closing(job)));
    expect(blockRow(job.hold!.block_id)).not.toBeNull();
    const { data, error } = await db("owner")
      .from("units")
      .delete()
      .eq("id", job.unit)
      .select("id");
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    expect(
      sqlValue(`
        select (select count(*) from platform.maintenance_jobs where unit_id = '${job.unit}')
          + (select count(*) from platform.maintenance_job_tasks where unit_id = '${job.unit}')
          + (select count(*) from platform.maintenance_job_costs where job_id = '${job.job}')
          + (select count(*) from platform.odometer_readings where unit_id = '${job.unit}')
          + (select count(*) from platform.unit_blocks where unit_id = '${job.unit}');`),
    ).toBe("0");
  });

  it("a shop with open, done and void jobs, costs, holds and readings is deleted whole", async () => {
    const leaving = await createTenant("jobs-leaving", BANGKOK_SHOP);
    const product = await addModel(leaving);
    const own = await builtInTasks(leaving);
    const list = [{ task_id: own.oil }];
    const units = [
      await bike(leaving, product),
      await bike(leaving, product),
      await bike(leaving, product),
    ];
    const who = leaving.members.owner.db;
    const made = [];
    for (const unit of units)
      made.push(
        await ok(
          openJob(who, leaving.id, {
            unit_id: unit,
            tasks: list,
            parts_cost: 5,
            hold: true,
            hold_until: null,
          }),
        ),
      );
    await ok(
      closeJob(who, leaving.id, {
        id: made[1]!.job_id,
        expected_updated_at: made[1]!.updated_at,
        odometer_km: 13_050,
      }),
    );
    await ok(
      logJob(who, leaving.id, {
        unit_id: units[2],
        tasks: list,
        odometer_km: 13_070,
        labour_cost: 7,
      }),
    );
    await ok(voidJob(who, leaving.id, made[2]!.job_id as string));
    await deleteTenant(leaving);
    expect(
      sqlValue(
        `select count(*) from platform.maintenance_jobs where tenant_id = '${leaving.id}';`,
      ),
    ).toBe("0");
  }, 60_000);
});

describe("the source: what no behaviour test can show", () => {
  const body = (name: string) => {
    const { out } = sql(
      `select prosrc from pg_proc where oid = '${name}'::regproc;`,
    );
    return out.replace(/--[^\n]*/g, "").replace(/\s+/g, " ");
  };

  it.each(["platform.close_job", "platform.log_job"])(
    "%s raises reading_refused if write_odometer() still says no",
    (name) => {
      expect(body(name)).toMatch(
        /platform_private\.write_odometer\(.*if not \(v_reading ->> 'ok'\)::boolean then raise exception 'reading_refused' using errcode = 'P0001'/,
      );
    },
  );

  it.each(["platform.close_job", "platform.void_job"])(
    "%s takes the job's row for no key update, after its blocks",
    (name) => {
      const text = body(name);
      const row =
        /from platform\.maintenance_jobs j where j\.id = [a-z_.]+ and j\.tenant_id = p_tenant_id for no key update/.exec(
          text,
        );
      expect(row).not.toBeNull();
      const block = text.indexOf("for update nowait");
      expect(block).toBeGreaterThan(0);
      expect(row!.index).toBeGreaterThan(block);
    },
  );

  it.each(["open_job", "close_job", "log_job", "void_job"])(
    "platform.%s answers try_again for a lock not had, a deadlock and an overlap",
    (name) => {
      expect(body(`platform.${name}`)).toMatch(
        /when lock_not_available or deadlock_detected or exclusion_violation then return jsonb_build_object\('ok', false, 'reason', 'try_again'\)/,
      );
    },
  );
});

describe("the migration", () => {
  const migration = () =>
    readFileSync(
    fileURLToPath(
      new URL(
        "../../../../supabase/migrations/20270101002300_platform_job_functions.sql",
        import.meta.url,
      ),
    ),
    "utf8",
  );

  it("one table lock, in the opening block, under its own 3 seconds", () => {
    const code = migration().replace(/--[^\n]*/g, "");
    const opening = /do \$\$\s*begin([\s\S]*?)end\s*\$\$;/.exec(code)!;
    expect(
      opening[1]!
        .split(";")
        .map((s) => s.trim())
        .filter(Boolean),
    ).toEqual([
      "perform set_config('lock_timeout', '3s', true)",
      "lock table platform.maintenance_jobs in access exclusive mode",
    ]);
    const rest = code.slice(opening.index + opening[0].length);
    expect(/\block\s+table\b/i.test(rest)).toBe(false);
    expect(/\bset\s+local\b/i.test(code)).toBe(false);
  });

  it("nothing Neon has not: no auth schema, no \\d, \\s or \\w", () => {
    const code = migration().replace(/--[^\n]*/g, "");
    expect(code).not.toMatch(/\bauth\./);
    expect(code).not.toMatch(/\\[dswDSW]/);
  });

  it("left as they were (pins that can't be red)", () => {
    const rows = sqlValue(`
      select string_agg(p.oid::regproc || ' ' || md5(p.prosrc), E'\\n')
      from pg_proc p
      where p.oid in ('platform_private.write_odometer'::regproc, 'platform.service_basis'::regproc,
        'platform_private.units_guard'::regproc, 'platform_private.unit_blocks_guard'::regproc,
        'platform.move_unit'::regproc, 'platform.pick_up'::regproc, 'platform.return_rental'::regproc,
        'platform.revert_pickup'::regproc, 'platform.set_last_done'::regproc,
        'platform_private.maintenance_jobs_guard'::regproc,
        'platform_private.maintenance_job_tasks_fill'::regproc,
        'platform_private.maintenance_jobs_copy_done'::regproc,
        'platform_private.care_roles'::regproc, 'platform_private.job_cost_tenant_ids'::regproc,
        'platform_private.maintenance_job_costs_guard'::regproc);`)
      .split("\n")
      .sort();
    expect(rows).toEqual([
      "platform.move_unit afdffcbf3fed4a19d30efedc2c0ac161",
      "platform.pick_up c0c6d0005c6dc3a797355ca9a8810e66",
      "platform.return_rental 1d569b097d05e603cb9efbf48f9cdb49",
      "platform.revert_pickup c6e58491d5ee161619935df0c33e5d4b",
      "platform.service_basis 9b5033f04f8adb4848917eaf4c22331d",
      "platform.set_last_done 05f3ecbc308d8d68704331613ea05e78",
      "platform_private.care_roles f3be79f23a4e1e7e2e6c19a762a224f5",
      "platform_private.job_cost_tenant_ids 2637b91e2cc3b8697a1ae89b33af432d",
      "platform_private.maintenance_job_costs_guard 3e4d7c03ac8459202ab4fb2a406903bd",
      "platform_private.maintenance_job_tasks_fill f032d6a4d94dd5d80b436e8aba045111",
      "platform_private.maintenance_jobs_copy_done 9a3a4b3962b60c3097f64bebb7a12282",
      "platform_private.maintenance_jobs_guard 54d0989ff8cabde2ec68f23cba70de87",
      "platform_private.unit_blocks_guard 986e4d5ea26bfed37796f70ffbcfc95e",
      "platform_private.units_guard f6b5e2bac4e6a31318e0fd774252ffb5",
      "platform_private.write_odometer c3593640775d4468e17a062776ac3494",
    ]);
  });
});
