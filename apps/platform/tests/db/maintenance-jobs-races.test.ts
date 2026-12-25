/**
 * Fleet care 5b PR 1: the job functions beside everything else that takes a
 * vehicle's lock, its row or its blocks (migration
 * 20270101002500_platform_job_functions; root CLAUDE.md › Lock order, the job
 * functions).
 *
 * Every race is FORCED, and none is judged by repeating random runs:
 *   - queued(): a session holds the vehicle's lock; the first call is seen
 *     waiting for it, then the second; the lock is let go. Postgres gives an
 *     advisory lock in the order it was asked for, so the first is whole
 *     before the second goes on.
 *   - held(): one side has done its part and waits at a gate with its locks
 *     in hand; the other is started; then the gate is opened.
 * Then a mixed run: 30 rounds in three shops, every answer one of a closed
 * list. Postgres's own count of deadlocks is read before and after each: it
 * never moves.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  holdJobsOffForFile,
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  GATE_WAIT,
  holding,
  seenWaitingForLock,
  sql,
  sqlBackground,
  sqlValue,
  stillHolding,
  until,
  type TestTenant,
} from "./helpers";
import {
  addModel,
  asOwner,
  BANGKOK_SHOP,
  builtInTasks,
  ok,
  refused,
  type Answer,
  type TaskCode,
} from "./fleet-care";
import {
  ago,
  bike,
  blockRow,
  blocksOf,
  closeJob,
  costOf,
  costSettings,
  jobRow,
  key,
  kmOf,
  logJob,
  logOf,
  NEW_YORK_SHOP,
  no,
  openJob,
  SAIGON_SHOP,
  same,
  setBlock,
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
  runOut,
  setStaff,
  vehicle,
} from "./order-status";

// A test here needs a hold that has run out and is not swept yet: the stack's
// own minute job is held off for this file, so it can't sweep it first.
holdJobsOffForFile();

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let newYork: TestTenant;
let saigon: TestTenant;
let model: string;
let tasks: Record<TaskCode, string>;
const tag = Math.random().toString(36).slice(2, 8);
let counter = 0;
const mark = () => `job-race-${tag}-${++counter}`;

const staff = () => shop.members.staff;
const owner = () => shop.members.owner;

beforeAll(async () => {
  [shop, newYork, saigon] = await Promise.all([
    createTenant("job-race-bkk", BANGKOK_SHOP),
    createTenant("job-race-nyc", NEW_YORK_SHOP),
    createTenant("job-race-sgn", SAIGON_SHOP),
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

const callSql = (fn: string, job: Job) =>
  `select platform.${fn}('${shop.id}', '${JSON.stringify(job)}'::jsonb);`;
const voidSql = (job: string) =>
  `select platform.void_job('${shop.id}', '${job}', 'Mistake');`;

async function opened(job: Job = {}, unit?: string) {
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
const withHold = async () => {
  const j = await opened({ hold: true, hold_until: null });
  setBlock(j.block, ago("2 hours"), null);
  return j;
};
type Open = { job: string; at: string };
const closing = (j: Open, km = 13_050): Job => ({
  id: j.job,
  expected_updated_at: j.at,
  odometer_km: km,
});
const close = (j: Open, km?: number) =>
  closeJob(staff().db, shop.id, closing(j, km));
const hold = (unit: string) =>
  openJob(staff().db, shop.id, {
    unit_id: unit,
    tasks: [{ task_id: tasks.brakes }],
    hold: true,
    hold_until: null,
  });
const setStatus = (unit: string, status: string) =>
  owner()
    .db.from("units")
    .update({ status })
    .eq("id", unit)
    .select("id")
    .then((r) => r);

describe("open_job() with a hold", () => {
  /** create_order() of the vehicle, its refusal as text. */
  const book = (v: { id: string; units: string[] }) => () =>
    order(shop, [
      {
        product: v.id,
        unit: v.units[0]!,
        from: new Date(Date.UTC(2037, 3, 1)),
        to: new Date(Date.UTC(2037, 3, 3)),
      },
    ]).then(
      (o) => o.orderId,
      (e: Error) => `refused: ${e.message}`,
    );

  it("a booking first: the job waits and is answered unit_taken with the booking, not try_again", async () => {
    const v = await vehicle(shop);
    const [orderId, job] = await queued(v.units[0]!, book(v), () =>
      hold(v.units[0]!),
    );
    expect(orderId).not.toContain("refused");
    expect(await no(Promise.resolve(job), "unit_taken")).toMatchObject({
      conflict: { kind: "booking", order_id: orderId },
    });
  });

  it("the job first: the booking is refused, and the hold stands", async () => {
    const v = await vehicle(shop);
    const [job, booking] = await queued(
      v.units[0]!,
      () => hold(v.units[0]!),
      book(v),
    );
    expect(job.answer).toMatchObject({ ok: true });
    expect(booking).toContain("refused");
    expect(blocksOf(v.units[0]!)).toMatchObject([{ kind: "downtime" }]);
  });

  /** A rented vehicle, back or not. */
  async function rented(back: boolean) {
    const v = await vehicle(shop, 1, { after: 30 });
    const unit = v.units[0]!;
    const span = between(-120, 420);
    const o = await order(shop, [
      { product: v.id, unit, from: span.start, to: span.end },
    ]);
    asBookedBefore(o.orderId, { after: 30 });
    expect(
      await answer(pickUp(staff().db, shop, o.orderId)),
    ).toMatchObject({ ok: true });
    const giveBack = () =>
      answer(returnRental(staff().db, shop, o.orderId, o.rentalIds[0]!));
    if (back) {
      expect(await giveBack()).toMatchObject({ ok: true });
      setBlock(blocksOf(unit)[0]!.id, ago("2 hours"), ago("30 minutes"));
    }
    return {
      unit,
      giveBack,
      undo: () =>
        answer(revertReturn(staff().db, shop, o.orderId, o.rentalIds[0]!)),
    };
  }

  it("the return first: the hold starts where the return's buffer ends", async () => {
    const r = await rented(false);
    const [back, job] = await queued(r.unit, r.giveBack, () => hold(r.unit));
    expect(back).toMatchObject({ ok: true });
    expect(job.answer).toMatchObject({ ok: true });
    const [returned, made] = blocksOf(r.unit);
    const from = same((job.answer!.hold as { from: string }).from);
    expect(from).toBe(made!.from);
    expect(from >= returned!.until!).toBe(true);
    expect(Date.parse(from) - Date.parse(returned!.until!)).toBeLessThan(2);
  });

  it("the job first: the vehicle is still out, and the return goes on", async () => {
    const r = await rented(false);
    const [job, back] = await queued(r.unit, () => hold(r.unit), r.giveBack);
    expect(await no(Promise.resolve(job), "unit_taken")).toMatchObject({
      conflict: { out: true },
    });
    expect(back).toMatchObject({ ok: true });
  });

  it("the undo of a return first: the vehicle is out again", async () => {
    const r = await rented(true);
    const [undone, job] = await queued(r.unit, r.undo, () => hold(r.unit));
    expect(undone).toMatchObject({ ok: true });
    expect(await no(Promise.resolve(job), "unit_taken")).toMatchObject({
      conflict: { out: true },
    });
  });

  it("the job first: the undo is refused and names it", async () => {
    const r = await rented(true);
    const [job, undone] = await queued(r.unit, () => hold(r.unit), r.undo);
    expect(undone).toMatchObject({
      ok: false,
      reason: "unit_taken",
      in_the_way: { jobs: [{ job_id: job.answer!.job_id }], others: false },
    });
  });

  it("the hold sweep at work on this vehicle: the job never waits for it, and is answered with the run-out hold", async () => {
    const v = await vehicle(shop);
    const o = await order(
      shop,
      [
        {
          product: v.id,
          unit: v.units[0]!,
          from: new Date(Date.UTC(2037, 3, 10)),
          to: new Date(Date.UTC(2037, 3, 12)),
        },
      ],
      { action: "hold" },
    );
    runOut(o.orderId);
    await noDeadlock(async () => {
      const sweep = await held(
        `select platform_private.release_expired_holds(now(), '${shop.id}');`,
      );
      expect(await no(hold(v.units[0]!), "unit_taken")).toMatchObject({
        conflict: { kind: "hold", expired: true, order_id: o.orderId },
      });
      await sweep.still();
      await sweep.release();
      await ok(hold(v.units[0]!));
    });
  });

  it("a sale first: the job is unit_not_in_fleet", async () => {
    const unit = await bike(shop, model);
    const [sale, job] = await queued(
      unit,
      () => setStatus(unit, "sold"),
      () => hold(unit),
    );
    expect(sale.error).toBeNull();
    await no(Promise.resolve(job), "unit_not_in_fleet");
  });

  it("the job first: the sale is refused, unit_has_future_blocks", async () => {
    const unit = await bike(shop, model);
    const [job, sale] = await queued(
      unit,
      () => hold(unit),
      () => setStatus(unit, "sold"),
    );
    expect(job.answer).toMatchObject({ ok: true });
    expect(sale.error?.message).toBe("unit_has_future_blocks");
  });
});

describe("close_job() and log_job() against the vehicle's row", () => {
  it("close_job() against a pickup that writes a reading: whichever is first, both readings are there", async () => {
    for (const pickupFirst of [true, false]) {
      const v = await vehicle(shop);
      const unit = v.units[0]!;
      const j = await opened({}, unit);
      const span = between(-60, 420);
      const o = await order(shop, [
        { product: v.id, unit, from: span.start, to: span.end },
      ]);
      const [first, second] = pickupFirst ? [100, 200] : [200, 100];
      const pickup = () =>
        answer(
          pickUp(staff().db, shop, o.orderId, {
            checks: [
              {
                rental_id: o.rentalIds[0],
                odometer_km: first,
                odometer_typed: first,
                odometer_unit: "km",
              },
            ],
          }),
        );
      const [a, b] = await (pickupFirst
        ? queued(unit, pickup, () => close(j, second))
        : queued(
            unit,
            () => close(j, second),
            pickup,
          ));
      const answers = [a, b].map((x) =>
        "answer" in x ? (x as { answer: Answer }).answer : x,
      );
      expect(answers).toMatchObject([{ ok: true }, { ok: true }]);
      expect(logOf(unit).map((r) => r.km)).toEqual([0, 100, 200]);
      expect(kmOf(unit)).toBe(200);
    }
  });

  it("marked lost first: the hold has ended already when the job closes", async () => {
    const j = await withHold();
    const [lost, closed] = await queued(
      j.unit,
      () => setStatus(j.unit, "lost"),
      () => close(j),
    );
    expect(lost.error).toBeNull();
    expect(closed.answer).toMatchObject({ ok: true, hold_ended: false });
    expect(blockRow(j.block)!.until).not.toBeNull();
  });

  it.each(["lost", "sold"])(
    "close_job() first while a change to %s holds the vehicle's row: try_again, nothing written; the change goes on",
    async (status) => {
      const j = status === "lost" ? await withHold() : await opened();
      const lock = await held(
        `select platform_private.lock_units(array['${j.unit}']::uuid[]);`,
      );
      await noDeadlock(async () => {
        const closed = close(j);
        await waitingFor(1);
        const change = setStatus(j.unit, status);
        await waitingFor(2);
        await lock.release();
        await no(closed, "try_again");
        expect((await change).error).toBeNull();
      });
      expect(jobRow(j.job).status).toBe("open");
    },
  );

  it.each(["lost", "sold"])(
    "log_job() first while a change to %s holds the vehicle's row: try_again, never a circle; the change goes on",
    async (status) => {
      const unit = await bike(shop, model);
      const [log, change] = await queued(
        unit,
        () =>
          logJob(staff().db, shop.id, {
            unit_id: unit,
            notes: "x",
            odometer_km: 13_050,
          }),
        () => setStatus(unit, status),
      );
      await no(Promise.resolve(log), "try_again");
      expect(change.error).toBeNull();
      expect(logOf(unit)).toHaveLength(1);
    },
  );

  it("a typed reading holds the row: log_job() is try_again at once, and nothing is written", async () => {
    const unit = await bike(shop, model);
    await noDeadlock(async () => {
      const read = await held(
        `select platform.record_odometer('${shop.id}', '${unit}', 13100);`,
        staff().id,
      );
      await no(
        logJob(staff().db, shop.id, {
          unit_id: unit,
          notes: "x",
          odometer_km: 13_050,
        }),
        "try_again",
      );
      await read.still();
      await read.release();
    });
    expect(logOf(unit).map((r) => r.km)).toEqual([13_000, 13_100]);
  });

  it("log_job() first: the typed reading waits for the row and is judged after it", async () => {
    const unit = await bike(shop, model);
    await noDeadlock(async () => {
      const log = await held(
        callSql("log_job", {
          unit_id: unit,
          notes: "x",
          odometer_km: 13_050,
          idempotency_key: key(),
        }),
        staff().id,
      );
      const read = staff().db.rpc("record_odometer", {
        p_tenant_id: shop.id,
        p_unit_id: unit,
        p_km: 13_040,
      });
      const typed = Promise.resolve(read.then((r) => r));
      await seenWaitingForLock("record_odometer");
      await log.release();
      expect((await typed).data).toMatchObject({
        ok: false,
        reason: "lower_reading",
        current: 13_050,
      });
    });
  });

  it("move_unit() has the vehicle: log_job() waits for its lock, then saves; the row held by something else, it is try_again", async () => {
    const unit = await bike(shop, model);
    const to = await addModel(shop);
    await noDeadlock(async () => {
      const move = await held(
        `select platform.move_unit('${shop.id}', '${unit}', '${to}', '${shop.locationId}');`,
        owner().id,
      );
      const log = logJob(staff().db, shop.id, {
        unit_id: unit,
        notes: "x",
        odometer_km: 13_050,
      });
      await seenWaitingForLock("log_job");
      await move.release();
      await ok(log);
      const row = await held(
        `select 1 from platform.units where id = '${unit}' for no key update;`,
      );
      await no(
        logJob(staff().db, shop.id, {
          unit_id: unit,
          notes: "x",
          odometer_km: 13_060,
        }),
        "try_again",
      );
      await row.release();
    });
    expect(kmOf(unit)).toBe(13_050);
  });
});

describe("the hold's block", () => {
  const minute = `date_trunc('minute', clock_timestamp())`;
  const end = (block: string) =>
    `update platform.unit_blocks set period = tstzrange(lower(period), ${minute}, '[)') where id = '${block}';`;

  it("End downtime first, whole: the hold has ended, and the job closes", async () => {
    const j = await withHold();
    const [, closed] = await queued(
      j.unit,
      () =>
        sqlBackground(
          ["begin;", claims(staff().id), end(j.block), "commit;"].join("\n"),
        ),
      () => close(j),
    );
    expect(closed.answer).toMatchObject({ ok: true, hold_ended: false });
  });

  it("End downtime holds the block and waits for the lock: close_job() and void_job() are try_again, never a circle", async () => {
    for (const fn of ["close", "void"] as const) {
      const j = await withHold();
      const [job, ended] = await queued(
        j.unit,
        () =>
          fn === "close" ? close(j) : voidJob(owner().db, shop.id, j.job),
        () =>
          sqlBackground(
            ["begin;", claims(staff().id), end(j.block), "commit;"].join("\n"),
          ),
      );
      await no(Promise.resolve(job), "try_again");
      expect(ended.failed).toBe("");
      expect(jobRow(j.job).status).toBe("open");
    }
  });

  it("Remove downtime not committed yet: try_again at once; then the form is stale", async () => {
    const j = await withHold();
    await noDeadlock(async () => {
      const removal = await held(
        `delete from platform.unit_blocks where id = '${j.block}';`,
        staff().id,
      );
      await no(close(j), "try_again");
      await no(voidJob(owner().db, shop.id, j.job), "try_again");
      await removal.still();
      await removal.release();
      await no(close(j), "stale");
    });
  });
});

describe("the vehicle's delete", () => {
  /** The delete as its owner sends it: what it answered, and what is left. */
  const deleteUnit = (unit: string) =>
    Promise.resolve(
      owner()
        .db.from("units")
        .delete()
        .eq("id", unit)
        .select("id")
        .then(({ data, error }) => ({
          error: error && { code: error.code, message: error.message },
          deleted: data?.length ?? 0,
          left: sqlValue(`
            select (select count(*) from platform.units where id = '${unit}') || ' vehicle, '
              || (select count(*) from platform.maintenance_jobs where unit_id = '${unit}') || ' jobs, '
              || (select count(*) from platform.maintenance_job_tasks where unit_id = '${unit}') || ' tasks, '
              || (select count(*) from platform.unit_blocks where unit_id = '${unit}') || ' blocks, '
              || (select count(*) from platform.odometer_readings where unit_id = '${unit}') || ' readings';`),
        })),
    );
  const GONE = {
    error: null,
    deleted: 1,
    left: "0 vehicle, 0 jobs, 0 tasks, 0 blocks, 0 readings",
  };

  it("void_job() first, the vehicle's lock alone: the delete is unit_busy", async () => {
    const j = await opened();
    await noDeadlock(async () => {
      const job = await held(voidSql(j.job), owner().id);
      expect((await deleteUnit(j.unit)).error?.message).toBe("unit_busy");
      await job.still();
      await job.release();
    });
    expect(jobRow(j.job).status).toBe("void");
  });

  /**
   * `statement` holds the vehicle's row; the delete is seen waiting for it
   * while the job is not committed yet; then the job commits.
   */
  async function deleteBehind(unit: string, statement: string) {
    return noDeadlock(async () => {
      const job = await held(statement, staff().id);
      let answered = false;
      const gone = deleteUnit(unit).finally(() => (answered = true));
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
  }

  it("close_job() first, the vehicle's row in hand: the delete waits, then goes through, and the job goes with the vehicle", async () => {
    const j = await opened();
    expect(
      await deleteBehind(j.unit, callSql("close_job", closing(j))),
    ).toEqual(GONE);
    expect(jobRow(j.job)).toBeNull();
  });

  it("log_job() on a vehicle with an open job and its hold, and open_job() with a hold: the delete waits, then answers what it answers once that is saved", async () => {
    const log = (unit: string): Job => ({
      unit_id: unit,
      notes: "x",
      odometer_km: 13_050,
      idempotency_key: key(),
    });
    const open = (unit: string): Job => ({
      unit_id: unit,
      tasks: [{ task_id: tasks.oil }],
      hold: true,
      hold_until: null,
      idempotency_key: key(),
    });
    for (const fn of ["log_job", "open_job"] as const) {
      const unit = async () =>
        fn === "log_job" ? (await withHold()).unit : bike(shop, model);
      const [first, twin] = [await unit(), await unit()];
      const job = fn === "log_job" ? log : open;
      const waited = await deleteBehind(first, callSql(fn, job(first)));
      await ok(
        (fn === "log_job" ? logJob : openJob)(staff().db, shop.id, job(twin)),
      );
      expect(blocksOf(twin)).toHaveLength(1);
      const later = await deleteUnit(twin);
      expect([fn, waited]).toEqual([fn, later]);
      expect([fn, later]).toEqual([fn, GONE]);
    }
  });

  it("the delete first: the job function waits, reads again and finds nothing: job_not_found, unit_not_found", async () => {
    for (const fn of ["close_job", "void_job", "log_job", "open_job"]) {
      const j = await opened();
      const call = () =>
        fn === "close_job"
          ? close(j)
          : fn === "void_job"
            ? voidJob(owner().db, shop.id, j.job)
            : fn === "log_job"
              ? logJob(staff().db, shop.id, {
                  unit_id: j.unit,
                  notes: "x",
                  odometer_km: 13_050,
                })
              : hold(j.unit);
      await noDeadlock(async () => {
        const removal = await held(
          `delete from platform.units where id = '${j.unit}';`,
        );
        const job = call();
        await seenWaitingForLock(fn);
        await removal.release();
        await refused(
          job,
          fn === "close_job" || fn === "void_job"
            ? "job_not_found"
            : "unit_not_found",
          "P0001",
        );
      });
    }
  });
});

describe("job functions against each other", () => {
  it("two log_job() with one key: the second waits and is the first again, repeat: true", async () => {
    const unit = await bike(shop, model);
    const job = {
      unit_id: unit,
      notes: "x",
      odometer_km: 13_050,
      idempotency_key: key(),
    };
    const call = () => logJob(staff().db, shop.id, job);
    const [a, b] = await queued(unit, call, call);
    expect(a.answer).toMatchObject({ ok: true, repeat: false });
    expect(b.answer).toMatchObject({
      ok: true,
      repeat: true,
      job_id: a.answer!.job_id,
    });
    expect(logOf(unit)).toHaveLength(2);
  });

  it("one key on two vehicles at once: the second waits at the unique index and is key_reused, with nothing written", async () => {
    const [unit, other] = [await bike(shop, model), await bike(shop, model)];
    const job = { notes: "x", odometer_km: 13_050, idempotency_key: key() };
    await noDeadlock(async () => {
      const first = await held(
        callSql("log_job", { ...job, unit_id: unit }),
        staff().id,
      );
      const second = logJob(staff().db, shop.id, { ...job, unit_id: other });
      await seenWaitingForLock("log_job");
      const { job_id } = said(await first.release());
      expect(await no(second, "key_reused")).toEqual({
        ok: false,
        reason: "key_reused",
        job_id,
      });
    });
    expect(kmOf(other)).toBe(13_000);
    expect(logOf(other)).toHaveLength(1);
  });

  it("close_job() and void_job() of one job, both ways", async () => {
    const [a, b] = [await withHold(), await withHold()];
    const [closed, voided] = await queued(
      a.unit,
      () => close(a),
      () => voidJob(owner().db, shop.id, a.job),
    );
    expect(closed.answer).toMatchObject({ ok: true, hold_ended: true });
    expect(voided.answer).toMatchObject({ ok: true, hold_removed: true });
    const [first, second] = await queued(
      b.unit,
      () => voidJob(owner().db, shop.id, b.job),
      () => close(b),
    );
    expect(first.answer).toMatchObject({ ok: true, hold_removed: true });
    expect(await no(Promise.resolve(second), "not_open")).toMatchObject({
      status: "void",
    });
    expect(kmOf(b.unit)).toBe(13_000);
  });

  it("void_job() and the undo of a return it is in the way of, both ways", async () => {
    for (const voidFirst of [true, false]) {
      const v = await vehicle(shop, 1, { after: 30 });
      const unit = v.units[0]!;
      const span = between(-120, 420);
      const o = await order(shop, [
        { product: v.id, unit, from: span.start, to: span.end },
      ]);
      asBookedBefore(o.orderId, { after: 30 });
      await answer(pickUp(staff().db, shop, o.orderId));
      await answer(
        returnRental(staff().db, shop, o.orderId, o.rentalIds[0]!),
      );
      setBlock(blocksOf(unit)[0]!.id, ago("2 hours"), ago("30 minutes"));
      const j = await opened({ hold: true, hold_until: null }, unit);
      const gone = () => voidJob(owner().db, shop.id, j.job);
      const undo = () =>
        answer(revertReturn(staff().db, shop, o.orderId, o.rentalIds[0]!));
      if (voidFirst) {
        const [a, b] = await queued(unit, gone, undo);
        expect(a.answer).toMatchObject({ ok: true, hold_removed: true });
        expect(b).toMatchObject({ ok: true });
      } else {
        const [a, b] = await queued(unit, undo, gone);
        expect(a).toMatchObject({
          reason: "unit_taken",
          in_the_way: { jobs: [{ job_id: j.job }] },
        });
        expect(b.answer).toMatchObject({ ok: true });
      }
    }
  });
});

describe("a cost and the shop's currency", () => {
  it("the currency changes while the cost is on its way: try_again, never an amount in another currency; the other way round the change is refused", async () => {
    const small = await createTenant("job-race-currency", BANGKOK_SHOP);
    costSettings(small.id, true, true);
    try {
      const model2 = await addModel(small);
      const unit = await bike(small, model2);
      const who = small.members.mechanic.db;
      const job = {
        unit_id: unit,
        notes: "x",
        odometer_km: 13_050,
        parts_cost: 45_000,
      };
      const second = await bike(small, model2);
      const open = await ok(
        openJob(who, small.id, { unit_id: second, notes: "x" }),
      );
      const { odometer_km, ...opening } = job;
      const calls = {
        open_job: () => openJob(who, small.id, opening),
        close_job: () =>
          closeJob(who, small.id, {
            id: open.job_id,
            expected_updated_at: open.updated_at,
            odometer_km,
            parts_cost: 45_000,
          }),
        log_job: () => logJob(who, small.id, job),
      };
      let currency = "THB";
      for (const [fn, call] of Object.entries(calls)) {
        currency = currency === "THB" ? "VND" : "THB";
        await noDeadlock(async () => {
          const change = await held(
            `update platform.tenants set currency = '${currency}' where id = '${small.id}';`,
          );
          const saving = call();
          await seenWaitingForLock(fn);
          await change.release();
          await no(saving, "try_again");
        });
      }
      expect(jobRow(open.job_id).status).toBe("open");
      expect(logOf(unit)).toHaveLength(1);
      const made = await ok(logJob(who, small.id, job));
      expect(costOf(made.job_id)).toMatchObject({ currency: "VND" });
      expect(
        sql(
          `update platform.tenants set currency = 'THB' where id = '${small.id}';`,
        ).failed,
      ).not.toBe("");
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
    const ALLOWED: Record<string, string[]> = {
      // lower_reading: the others' 13,055 or 13,060 landed first.
      close: ["ok", "try_again", "stale", "not_open", "lower_reading"],
      void: ["ok", "try_again"],
      log: ["ok", "try_again", "lower_reading"],
      open: ["ok", "try_again", "unit_taken", "unit_not_in_fleet"],
      read: ["ok", "lower_reading"],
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
      asOwner(
        `update platform.unit_blocks set period = tstzrange(${ago("2 hours")}, null, '[)') where id = '${block}';`,
      );
      type Said = {
        answer?: Answer | null;
        data?: unknown;
        error: { message: string } | null;
      };
      const calls: Record<string, () => PromiseLike<Said>> = {
        close: () =>
          closeJob(who.staff.db, t.id, {
            id: made.job_id,
            expected_updated_at: made.updated_at,
            odometer_km: 13_050,
          }),
        void: () => voidJob(who.owner.db, t.id, made.job_id as string),
        log: () =>
          logJob(who.mechanic.db, t.id, {
            unit_id: unit,
            notes: "y",
            odometer_km: 13_060,
          }),
        open: () =>
          openJob(who.manager.db, t.id, {
            unit_id: unit,
            notes: "z",
            hold: true,
            hold_until: null,
          }),
        read: () =>
          who.staff.db.rpc("record_odometer", {
            p_tenant_id: t.id,
            p_unit_id: unit,
            p_km: 13_055,
          }),
        // Never both in one round: marking a vehicle lost and ending its
        // downtime are two direct updates that can cross each other, with no
        // job function in it, and this run is about the job functions.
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
      // Another order of sending in every round.
      const names = Object.keys(calls);
      const turned = names.map((_, i) => names[(i + round) % names.length]!);
      const answers = await Promise.all(turned.map((n) => calls[n]!()));
      answers.forEach((a, i) => {
        const name = turned[i]!;
        const body = ("answer" in a ? a.answer : a.data) as Answer | null;
        const what =
          a.error?.message ??
          (body && "ok" in body && !body.ok ? body.reason! : "ok");
        seen.set(`${name}: ${what}`, (seen.get(`${name}: ${what}`) ?? 0) + 1);
        expect([name, ALLOWED[name]!.includes(what) || what]).toEqual([
          name,
          true,
        ]);
      });
      // Whoever won: one open or finished job from each open_job and
      // log_job that said yes, and the vehicle at its latest reading.
      expect(kmOf(unit)).toBe(
        Number(
          sqlValue(
            `select km from platform.odometer_readings where unit_id = '${unit}' and superseded_by is null order by at desc, seq desc limit 1;`,
          ),
        ),
      );
    }
    await new Promise((r) => setTimeout(r, 1_200));
    expect(deadlocks()).toBe(before);
    console.log(
      `mixed run, 30 rounds: ${[...seen].sort().map(([k, n]) => `${k} ${n}`).join("; ")}`,
    );
  }, 300_000);
});
