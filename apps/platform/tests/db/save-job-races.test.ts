/**
 * Fleet care 5b PR 2: save_job() beside everything else that takes a
 * vehicle's lock, its row, the job's row or its hold's block (migration
 * 20270101002550_platform_save_job; root CLAUDE.md › Lock order, the job
 * functions).
 *
 * Every race is FORCED, as in maintenance-jobs-races.test.ts: queued() lines
 * two calls up behind the vehicle's own lock, in the order given; held()
 * stops one side at a gate with its locks in hand while the other is sent.
 * Then a mixed run. Postgres's own count of deadlocks never moves.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  GATE_WAIT,
  holding,
  seenWaitingForLock,
  sqlBackground,
  stillHolding,
  until,
  type TestTenant,
} from "./helpers";
import {
  addModel,
  BANGKOK_SHOP,
  builtInTasks,
  ok,
  refused,
  type Answer,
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
  jobRow,
  logJob,
  NEW_YORK_SHOP,
  no,
  openJob,
  SAIGON_SHOP,
  saveJob,
  setBlock,
  tasksOf,
  voidJob,
  type Job,
} from "./maintenance-jobs";
import {
  asBookedBefore,
  answer,
  between,
  deadlocks,
  order,
  pickUp,
  returnRental,
  revertReturn,
  setStaff,
  vehicle,
} from "./order-status";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let newYork: TestTenant;
let saigon: TestTenant;
let model: string;
let tasks: Record<TaskCode, string>;
const tag = Math.random().toString(36).slice(2, 8);
let counter = 0;
const mark = () => `save-race-${tag}-${++counter}`;

const staff = () => shop.members.staff;
const owner = () => shop.members.owner;

beforeAll(async () => {
  [shop, newYork, saigon] = await Promise.all([
    createTenant("save-race-bkk", BANGKOK_SHOP),
    createTenant("save-race-nyc", NEW_YORK_SHOP),
    createTenant("save-race-sgn", SAIGON_SHOP),
  ]);
  model = await addModel(shop);
  tasks = await builtInTasks(shop);
  setStaff(shop, "staff_can_revert", true);
}, 180_000);

afterAll(async () => {
  await Promise.all([shop, newYork, saigon].map(deleteTenant));
}, 180_000);

/** Runs a race, and expects Postgres to have found no deadlock in it. */
async function noDeadlock<T>(race: () => Promise<T>): Promise<T> {
  const before = deadlocks();
  const result = await race();
  // A backend that found one needs a moment to report it.
  await new Promise((r) => setTimeout(r, 1_200));
  expect(deadlocks()).toBe(before);
  return result;
}

const claims = (userId: string) =>
  `select set_config('request.jwt.claims', '${JSON.stringify({ sub: userId, role: "authenticated" })}', true); set local role authenticated;`;

/**
 * A session that runs `statement` (as `userId`, or as the database's owner)
 * and then waits at a gate, its transaction open.
 */
async function held(statement: string, userId?: string) {
  const gate = await closedGate();
  const marker = mark();
  const session = sqlBackground(
    [
      "begin;",
      userId ? claims(userId) : "",
      statement,
      "reset role;",
      gate.wait(marker),
      "commit;",
    ].join("\n"),
  );
  await holding(marker, session);
  return {
    still: () => stillHolding(marker),
    release: async () => {
      await gate.open();
      const { out, failed } = await session;
      expect(failed).toBe("");
      return out;
    },
  };
}

/** How many sessions wait for an advisory lock (not at a gate). */
const waitingFor = (n: number) =>
  until(
    `select 'seen' from pg_stat_activity a where a.wait_event = 'advisory' and a.query not like '%${GATE_WAIT}%' having count(*) >= ${n};`,
  );

/** `first`, then `second`, queued behind the vehicle's own lock. */
async function queued<A, B>(
  unit: string,
  first: () => PromiseLike<A>,
  second: () => PromiseLike<B>,
): Promise<[A, B]> {
  return noDeadlock(async () => {
    const lock = await held(
      `select platform_private.lock_units(array['${unit}']::uuid[]);`,
    );
    const a = Promise.resolve(first());
    await waitingFor(1);
    const b = Promise.resolve(second());
    await waitingFor(2);
    await lock.release();
    return Promise.all([a, b]);
  });
}

const said = (out: string) =>
  JSON.parse(
    out
      .split("\n")
      .filter((l) => l.startsWith('{"ok"') || l.startsWith('{"'))
      .pop()!,
  ) as Answer;

type Open = {
  unit: string;
  job: string;
  at: string;
  block: string;
};
async function opened(job: Job = {}, unit?: string): Promise<Open> {
  const mine = unit ?? (await bike(shop, model));
  const made = await ok(
    openJob(staff().db, shop.id, {
      unit_id: mine,
      tasks: [{ task_id: tasks.oil }],
      ...job,
    }),
  );
  return {
    unit: mine,
    job: made.job_id as string,
    at: made.updated_at as string,
    block: (made.hold as { block_id: string } | null)?.block_id ?? "",
  };
}
/** An open job with a hold since two hours ago, to `end` (SQL) or open. */
async function withHold(end: string | null = null, unit?: string) {
  const j = await opened({ hold: true, hold_until: null }, unit);
  setBlock(j.block, ago("2 hours"), end);
  return j;
}
const form = (j: Open, more: Job): Job => ({
  id: j.job,
  expected_updated_at: j.at,
  ...more,
});
const save = (job: Job) => saveJob(staff().db, shop.id, job);
const saveSql = (job: Job) =>
  `select platform.save_job('${shop.id}', '${JSON.stringify(job)}'::jsonb);`;
/** The hold changed to `until`, seen as it is stored now. */
const hold = (j: Open, end: string | null): Job => {
  const block = j.block ? blockRow(j.block) : null;
  return form(j, {
    hold: true,
    hold_until: end,
    hold_seen: block && { block_id: block.id, until: block.until },
  });
};
const close = (j: Open) =>
  closeJob(staff().db, shop.id, form(j, { odometer_km: 13_050 }));
const setStatus = (unit: string, status: string) =>
  owner()
    .db.from("units")
    .update({ status })
    .eq("id", unit)
    .select("id")
    .then((r) => r);
const whole = (statement: string) => () =>
  sqlBackground(
    ["begin;", claims(staff().id), statement, "commit;"].join("\n"),
  );

describe("a hold against a booking", () => {
  const FROM = new Date(Date.UTC(2037, 5, 1));
  const book = (v: { id: string; units: string[] }) => () =>
    order(shop, [
      {
        product: v.id,
        unit: v.units[0]!,
        from: FROM,
        to: new Date(Date.UTC(2037, 5, 3)),
      },
    ]).then(
      (o) => o.orderId,
      (e: Error) => `refused: ${e.message}`,
    );

  it.each(["longer", "new"])(
    "a booking first: a %s hold waits and is answered unit_taken with the booking, not try_again",
    async (what) => {
      const v = await vehicle(shop);
      const j =
        what === "new"
          ? await opened({}, v.units[0]!)
          : await withHold(ahead("2 hours"), v.units[0]!);
      const job = hold(j, null);
      const [orderId, saved] = await queued(j.unit, book(v), () => save(job));
      expect(orderId).not.toContain("refused");
      expect(await no(Promise.resolve(saved), "unit_taken")).toMatchObject({
        conflict: { kind: "booking", order_id: orderId },
      });
    },
  );

  it.each(["longer", "new"])(
    "a %s hold first: the booking is refused, and the hold stands",
    async (what) => {
      const v = await vehicle(shop);
      const j =
        what === "new"
          ? await opened({}, v.units[0]!)
          : await withHold(ahead("2 hours"), v.units[0]!);
      const job = hold(j, null);
      const [saved, booking] = await queued(
        j.unit,
        () => save(job),
        book(v),
      );
      expect(saved.answer).toMatchObject({ ok: true });
      expect(booking).toContain("refused");
      expect(blocksOf(j.unit)).toMatchObject([
        { kind: "downtime", until: null },
      ]);
    },
  );

  it("a new hold against the undo of a return, both ways: the undo names the job; the vehicle is out again", async () => {
    for (const undoFirst of [true, false]) {
      const v = await vehicle(shop, 1, { after: 30 });
      const unit = v.units[0]!;
      const span = between(-120, 420);
      const o = await order(shop, [
        { product: v.id, unit, from: span.start, to: span.end },
      ]);
      asBookedBefore(o.orderId, { after: 30 });
      expect(await answer(pickUp(staff().db, shop, o.orderId))).toMatchObject({
        ok: true,
      });
      expect(
        await answer(returnRental(staff().db, shop, o.orderId, o.rentalIds[0]!)),
      ).toMatchObject({ ok: true });
      setBlock(blocksOf(unit)[0]!.id, ago("2 hours"), ago("30 minutes"));
      const j = await opened({}, unit);
      const undo = () =>
        answer(revertReturn(staff().db, shop, o.orderId, o.rentalIds[0]!));
      if (undoFirst) {
        const [undone, saved] = await queued(unit, undo, () =>
          save(hold(j, null)),
        );
        expect(undone).toMatchObject({ ok: true });
        expect(await no(Promise.resolve(saved), "unit_taken")).toMatchObject({
          conflict: { out: true },
        });
      } else {
        const [saved, undone] = await queued(
          unit,
          () => save(hold(j, null)),
          undo,
        );
        expect(saved.answer).toMatchObject({ ok: true });
        expect(undone).toMatchObject({
          reason: "unit_taken",
          in_the_way: { jobs: [{ job_id: j.job }], others: false },
        });
      }
    }
  });
});

describe("save_job() against the other job functions", () => {
  it("two save_job() of one form: the second is stale", async () => {
    const j = await opened();
    const [a, b] = await queued(
      j.unit,
      () => save(form(j, { notes: "First" })),
      () => save(form(j, { notes: "Second" })),
    );
    expect(a.answer).toMatchObject({ ok: true });
    await no(Promise.resolve(b), "stale");
    expect(jobRow(j.job).notes).toBe("First");
  });

  it("a task added against close_job(), both ways: stale; with a hold key, not_open. The added task is done only if it was saved first", async () => {
    const more = { tasks: [{ task_id: tasks.oil }, { task_id: tasks.belt }] };
    const [late, lateHold, early] = [
      await opened(),
      await withHold(),
      await opened(),
    ];
    const [closed, saved] = await queued(
      late.unit,
      () => close(late),
      () => save(form(late, more)),
    );
    expect(closed.answer).toMatchObject({ ok: true });
    await no(Promise.resolve(saved), "stale");
    expect(tasksOf(late.job)).toHaveLength(1);

    const job = hold(lateHold, "2037-06-01T00:00:00Z");
    const [, longer] = await queued(
      lateHold.unit,
      () => close(lateHold),
      () => save(job),
    );
    await no(Promise.resolve(longer), "not_open");
    expect(blockRow(lateHold.block)!.until).not.toBeNull();

    const [first, second] = await queued(
      early.unit,
      () => save(form(early, more)),
      () => close(early),
    );
    expect(first.answer).toMatchObject({ ok: true });
    await no(Promise.resolve(second), "stale");
    expect(jobRow(early.job).status).toBe("open");
  });

  it("against void_job(), both ways: job_void; or saved, then voided with its new hold", async () => {
    const [late, early] = [await opened(), await opened()];
    const [voided, saved] = await queued(
      late.unit,
      () => voidJob(owner().db, shop.id, late.job),
      () => save(hold(late, null)),
    );
    expect(voided.answer).toMatchObject({ ok: true });
    await no(Promise.resolve(saved), "job_void");
    expect(blocksOf(late.unit)).toEqual([]);

    const [first, second] = await queued(
      early.unit,
      () => save(hold(early, null)),
      () => voidJob(owner().db, shop.id, early.job),
    );
    expect(first.answer).toMatchObject({ ok: true });
    expect(second.answer).toMatchObject({ ok: true, hold_removed: true });
    expect(blocksOf(early.unit)).toEqual([]);
  });
});

describe("the hold's block", () => {
  const end = (j: Open) =>
    `update platform.unit_blocks set period = tstzrange(lower(period), date_trunc('minute', clock_timestamp()), '[)') where id = '${j.block}';`;

  it("End downtime first, whole: a changed hold is stale, never put back; a note is saved and the vehicle stays free", async () => {
    const [longer, noted] = [await withHold(), await withHold()];
    const job = hold(longer, "2037-06-01T00:00:00Z");
    const [, saved] = await queued(longer.unit, whole(end(longer)), () =>
      save(job),
    );
    await no(Promise.resolve(saved), "stale");
    const [, note] = await queued(noted.unit, whole(end(noted)), () =>
      save(form(noted, { notes: "x" })),
    );
    expect(note.answer).toMatchObject({ ok: true });
    for (const j of [longer, noted])
      expect(blockRow(j.block)!.until! <= new Date().toISOString()).toBe(true);
  });

  it("End downtime holds the block and waits for the lock: a changed hold is try_again, never a circle; a note does not touch the block and is saved", async () => {
    const cases: [string, (j: Open) => Job][] = [
      ["try_again", (j) => hold(j, "2037-06-01T00:00:00Z")],
      ["try_again", (j) => form(j, { hold: false })],
      ["ok", (j) => form(j, { notes: "x" })],
    ];
    for (const [expected, jobOf] of cases) {
      const j = await withHold();
      const job = jobOf(j);
      const [saved, ended] = await queued(
        j.unit,
        () => save(job),
        whole(end(j)),
      );
      if (expected === "ok") expect(saved.answer).toMatchObject({ ok: true });
      else await no(Promise.resolve(saved), expected);
      expect(ended.failed).toBe("");
      expect(blockRow(j.block)!.until).not.toBeNull();
    }
  });

  it("Remove downtime not committed yet: a changed hold is try_again at once; a note waits for the job's row and is then stale", async () => {
    const j = await withHold();
    const changed = [
      hold(j, "2037-06-01T00:00:00Z"),
      form(j, { hold: false }),
    ];
    await noDeadlock(async () => {
      const removal = await held(
        `delete from platform.unit_blocks where id = '${j.block}';`,
        staff().id,
      );
      for (const job of changed) await no(save(job), "try_again");
      const note = save(form(j, { notes: "x" }));
      await seenWaitingForLock("save_job");
      await removal.still();
      await removal.release();
      await no(note, "stale");
    });
    expect(blocksOf(j.unit)).toEqual([]);
  });

  it("a note has the job's row before Remove downtime commits: saved, its answer still shows the hold; the next save from that form is stale", async () => {
    const j = await withHold();
    const { answered, removed } = await noDeadlock(async () => {
      const note = await held(saveSql(form(j, { notes: "x" })), staff().id);
      const removal = whole(
        `delete from platform.unit_blocks where id = '${j.block}';`,
      )();
      // The block is gone in the removal; its key waits for the job's row.
      await until(
        `select 'seen' from pg_stat_activity a where a.wait_event_type = 'Lock'
           and a.wait_event in ('transactionid', 'tuple')
           and a.query ilike '%delete from%unit_blocks%' and a.pid <> pg_backend_pid() limit 1;`,
      );
      await note.still();
      const answered = said(await note.release());
      return { answered, removed: await removal };
    });
    expect(removed.failed).toBe("");
    expect(answered).toMatchObject({ ok: true, hold: { block_id: j.block } });
    expect(blocksOf(j.unit)).toEqual([]);
    expect(jobRow(j.job)).toMatchObject({ notes: "x", block_id: null });
    await no(
      save({
        id: j.job,
        expected_updated_at: answered.updated_at,
        notes: "y",
      }),
      "stale",
    );
  });
});

describe("the vehicle", () => {
  it("sold first: a new hold is unit_not_in_fleet. The hold first: the sale is refused", async () => {
    const [a, b] = [await opened(), await opened()];
    const [sale, late] = await queued(
      a.unit,
      () => setStatus(a.unit, "sold"),
      () => save(hold(a, null)),
    );
    expect(sale.error).toBeNull();
    await no(Promise.resolve(late), "unit_not_in_fleet");
    const [saved, refusedSale] = await queued(
      b.unit,
      () => save(hold(b, null)),
      () => setStatus(b.unit, "sold"),
    );
    expect(saved.answer).toMatchObject({ ok: true });
    expect(refusedSale.error?.message).toBe("unit_has_future_blocks");
  });

  it("marked lost first: its hold has ended, so a changed one is stale. The save first, while the change holds the vehicle's row: both go through", async () => {
    const [a, b, c] = [await withHold(), await withHold(), await opened()];
    const job = hold(a, "2037-06-01T00:00:00Z");
    const [lost, late] = await queued(
      a.unit,
      () => setStatus(a.unit, "lost"),
      () => save(job),
    );
    expect(lost.error).toBeNull();
    await no(Promise.resolve(late), "stale");
    for (const [j, mine] of [
      [b, hold(b, "2037-06-01T00:00:00Z")],
      [c, hold(c, null)],
    ] as const) {
      const [saved, change] = await queued(
        j.unit,
        () => save(mine),
        () => setStatus(j.unit, "lost"),
      );
      expect(saved.answer).toMatchObject({ ok: true });
      expect(change.error).toBeNull();
      // Ended by the change, or removed when it had not begun by then.
      expect(blocksOf(j.unit).filter((b) => b.until === null)).toEqual([]);
    }
  });

  /** The delete as its owner sends it. */
  const deleteUnit = (unit: string) =>
    Promise.resolve(
      owner()
        .db.from("units")
        .delete()
        .eq("id", unit)
        .select("id")
        .then(({ data, error }) => ({
          message: error?.message ?? null,
          deleted: data?.length ?? 0,
        })),
    );

  it("its delete behind a note (the vehicle's lock alone): unit_busy. Behind a new hold (its insert holds the vehicle's row): it waits, then answers as one sent after the save", async () => {
    const noted = await opened();
    await noDeadlock(async () => {
      const job = await held(
        saveSql(form(noted, { notes: "x" })),
        staff().id,
      );
      expect((await deleteUnit(noted.unit)).message).toBe("unit_busy");
      await job.still();
      await job.release();
    });
    expect(jobRow(noted.job).notes).toBe("x");

    const [first, twin] = [await opened(), await opened()];
    const waited = await noDeadlock(async () => {
      const job = await held(saveSql(hold(first, null)), staff().id);
      let answered = false;
      const gone = deleteUnit(first.unit).finally(() => (answered = true));
      await until(
        `select 'seen' from pg_stat_activity a where a.wait_event_type = 'Lock'
           and a.wait_event in ('transactionid', 'tuple')
           and a.query ilike '%delete from%units%' and a.pid <> pg_backend_pid() limit 1;`,
      );
      await job.still();
      expect(answered).toBe(false);
      expect(said(await job.release())).toMatchObject({ ok: true });
      return gone;
    });
    await ok(save(hold(twin, null)));
    const later = await deleteUnit(twin.unit);
    expect(waited).toEqual(later);
    expect(later).toEqual({ message: null, deleted: 1 });
    expect(jobRow(first.job)).toBeNull();
    expect(blocksOf(first.unit)).toEqual([]);
  });

  it("its delete first: the save waits, reads again and finds no job: job_not_found", async () => {
    const j = await opened();
    await noDeadlock(async () => {
      const removal = await held(
        `delete from platform.units where id = '${j.unit}';`,
      );
      const job = save(form(j, { notes: "x" }));
      await seenWaitingForLock("save_job");
      await removal.release();
      await refused(job, "job_not_found", "P0001");
    });
  });
});

describe("a cost and the shop's currency", () => {
  it("the currency changes while the cost is on its way: try_again, never an amount in another currency", async () => {
    const small = await createTenant("save-race-currency", BANGKOK_SHOP);
    costSettings(small.id, true, true);
    try {
      const who = small.members.mechanic.db;
      const made = await ok(
        openJob(who, small.id, {
          unit_id: await bike(small, await addModel(small)),
          notes: "x",
        }),
      );
      const job = {
        id: made.job_id,
        expected_updated_at: made.updated_at,
        parts_cost: 45_000,
      };
      await noDeadlock(async () => {
        const change = await held(
          `update platform.tenants set currency = 'VND' where id = '${small.id}';`,
        );
        const saving = saveJob(who, small.id, job);
        await seenWaitingForLock("save_job");
        await change.release();
        await no(saving, "try_again");
      });
      expect(costOf(made.job_id)).toBeNull();
      await ok(saveJob(who, small.id, job));
      expect(costOf(made.job_id)).toMatchObject({ currency: "VND" });
    } finally {
      await deleteTenant(small);
    }
  });
});

describe("everything at once", () => {
  it("30 rounds in three shops: every answer is one of a closed list, and no deadlock", async () => {
    const shops = [shop, newYork, saigon];
    const models = [model, await addModel(newYork), await addModel(saigon)];
    const before = deadlocks();
    const seen = new Map<string, number>();
    const SAVE = ["ok", "try_again", "stale", "job_void"];
    const ALLOWED: Record<string, string[]> = {
      note: SAVE,
      longer: [...SAVE, "not_open"],
      free: [...SAVE, "not_open"],
      close: ["ok", "try_again", "stale", "not_open", "lower_reading"],
      void: ["ok", "try_again"],
      log: ["ok", "try_again"],
      end: ["ok"],
      lost: ["ok"],
    };
    for (let round = 0; round < 30; round++) {
      const t = shops[round % 3]!;
      const who = t.members;
      const unit = await bike(t, models[round % 3]!);
      const made = await ok(
        openJob(who.staff.db, t.id, {
          unit_id: unit,
          notes: "x",
          hold: true,
          hold_until: null,
        }),
      );
      const block = (made.hold as { block_id: string }).block_id;
      setBlock(block, ago("2 hours"), "'2037-06-01T00:00:00Z'");
      const mine = (more: Job): Job => ({
        id: made.job_id,
        expected_updated_at: made.updated_at,
        ...more,
      });
      type Said = {
        answer?: Answer | null;
        error: { message: string } | null;
      };
      const calls: Record<string, () => PromiseLike<Said>> = {
        note: () => saveJob(who.mechanic.db, t.id, mine({ notes: "y" })),
        longer: () =>
          saveJob(
            who.staff.db,
            t.id,
            mine({
              hold: true,
              hold_until: null,
              hold_seen: { block_id: block, until: "2037-06-01T00:00:00Z" },
            }),
          ),
        free: () => saveJob(who.manager.db, t.id, mine({ hold: false })),
        close: () =>
          closeJob(who.staff.db, t.id, mine({ odometer_km: 13_050 })),
        ...(round % 2 === 0
          ? { void: () => voidJob(who.owner.db, t.id, made.job_id as string) }
          : {}),
        log: () =>
          logJob(who.mechanic.db, t.id, {
            unit_id: unit,
            notes: "z",
            odometer_km: 13_060,
          }),
        // Never both in one round, as in maintenance-jobs-races.test.ts.
        ...(round % 5 === 0
          ? {
              lost: () =>
                who.owner.db
                  .from("units")
                  .update({ status: "lost" })
                  .eq("id", unit)
                  .select("id"),
            }
          : {
              end: () =>
                who.mechanic.db
                  .from("unit_blocks")
                  .update({
                    period: `[${new Date(Date.now() - 7_200_000).toISOString()},${new Date(Date.now() - 60_000).toISOString()})`,
                  })
                  .eq("id", block)
                  .select("id"),
            }),
      };
      const names = Object.keys(calls);
      const turned = names.map((_, i) => names[(i + round) % names.length]!);
      const answers = await Promise.all(turned.map((n) => calls[n]!()));
      answers.forEach((a, i) => {
        const name = turned[i]!;
        const body = a.answer;
        const what =
          a.error?.message ?? (body && !body.ok ? body.reason! : "ok");
        seen.set(`${name}: ${what}`, (seen.get(`${name}: ${what}`) ?? 0) + 1);
        expect([name, ALLOWED[name]!.includes(what) || what]).toEqual([
          name,
          true,
        ]);
      });
      // Never more than the one hold, and the job names it or nothing.
      const [left, ...others] = blocksOf(unit);
      expect(others).toEqual([]);
      expect(jobRow(made.job_id).block_id).toBe(left?.id ?? null);
    }
    await new Promise((r) => setTimeout(r, 1_200));
    expect(deadlocks()).toBe(before);
    console.log(
      `mixed run, 30 rounds: ${[...seen]
        .sort()
        .map(([k, n]) => `${k} ${n}`)
        .join("; ")}`,
    );
  }, 300_000);
});
