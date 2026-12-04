/**
 * Deposit follow-ups item 7: whole-shop "wrote nothing" checks and the
 * scheduled jobs. CI run #358 (PR 106) failed coupons.test.ts "finding 2"
 * once: the minute's hold sweep (pg_cron) expired an old hold of the test
 * shop between the two snapshots. The first test makes that happen on
 * purpose; the others prove holdJobsOff(), which the files with such
 * checks now use, keeps the jobs out and puts them back as they were.
 *
 * Review of PR 107: S1 (restore handed back before the wait, so a hook that
 * times out still puts the jobs back) and the survivors h2 (the wait for a
 * run in flight), h3 (the archive job among those held) and h5 (the pause
 * for pg_cron to read its list again).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  BOOKING_JOB_CALLS,
  BOOKING_JOBS,
  createTenant,
  deleteTenant,
  holdJobsOff,
  JOBS_HELD_HOOK_TIMEOUT,
  JOBS_IDLE_WITHIN,
  JOBS_SETTLE_MS,
  sql,
  sqlBackground,
  type TestTenant,
  until,
  withJobsHeldOff,
} from "./helpers";
import { minutes, order, vehicle } from "./order-status";

// Each scene makes many psql calls (each a docker exec): room for a busy PC.
vi.setConfig({ testTimeout: 90_000 });

let shop: TestTenant;
beforeAll(async () => {
  shop = await createTenant("jobs-held", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
}, 60_000);
afterAll(async () => {
  await deleteTenant(shop);
});

/** coupons.test.ts' snapshot of everything a booking writes in a shop. */
const written = () =>
  sql(`
    select (select count(*) from platform.reservations where tenant_id = '${shop.id}')
      || ' | ' || (select coalesce(string_agg(state, ',' order by id), '') from platform.reservations where tenant_id = '${shop.id}')
      || ' | ' || (select coalesce(string_agg(kind || ':' || unit_id, ',' order by id), '') from platform.unit_blocks where tenant_id = '${shop.id}')
      || ' | ' || (select count(*) from platform.audit_events where tenant_id = '${shop.id}' and entity in ('bookings', 'coupon_redemptions'));
  `).out;

const active = () =>
  sql(`
    select string_agg(jobname || '=' || active, ',' order by jobname)
    from cron.job where jobname in (${BOOKING_JOBS.map((j) => `'${j}'`).join(", ")});`)
    .out;

describe("whole-shop snapshots and the scheduled jobs (item 7)", () => {
  it("a hold that runs out between two snapshots changes the shop's snapshot when the sweep lands (CI run #358)", async () => {
    const bike = await vehicle(shop, 1);
    const held = await order(
      shop,
      [{ product: bike.id, from: minutes(600), to: minutes(900) }],
      { action: "hold" },
    );
    sql(
      `update platform.reservations set hold_expires_at = clock_timestamp() - interval '1 second'
       where booking_id = '${held.orderId}';`,
    );
    const before = written();
    // What pg_cron's minute job does, here on purpose.
    sql(`select platform_private.release_expired_holds(now(), '${shop.id}');`);
    expect(written()).not.toBe(before);
  });

  it("holdJobsOff() pauses the sweep and the close and archive jobs, and puts each back as it was", async () => {
    expect(active()).toBe(
      [...BOOKING_JOBS]
        .sort()
        .map((j) => `${j}=true`)
        .join(","),
    );
    const { restore, idle } = holdJobsOff();
    try {
      await idle;
      expect(active()).not.toContain("=true");
      // A pause inside another one stays paused when the inner one ends.
      await withJobsHeldOff(async () => {
        expect(active()).not.toContain("=true");
      });
      expect(active()).not.toContain("=true");
    } finally {
      restore();
    }
    expect(active()).not.toContain("=false");
  });

  it("withJobsHeldOff() puts the jobs back when its function throws", async () => {
    await expect(
      withJobsHeldOff(async () => {
        throw new Error("thrown inside");
      }),
    ).rejects.toThrow("thrown inside");
    expect(active()).not.toContain("=false");
  });

  it("h3: every pg_cron job that runs one of the booking jobs is held off, the archive job too, read from cron.job's commands, not from BOOKING_JOBS", async () => {
    const runs = (paused: boolean) =>
      sql(`
        select coalesce(string_agg(jobname, ',' order by jobname), '')
        from cron.job
        where (${BOOKING_JOB_CALLS.map((c) => `command like '%${c}%'`).join(" or ")})
          and active = ${!paused};`).out;
    const jobs = runs(false).split(",").filter(Boolean);
    expect(jobs).toContain("platform-archive-settled-orders");
    expect(jobs.length).toBeGreaterThanOrEqual(3);
    await withJobsHeldOff(async () => {
      expect(runs(true).split(",")).toEqual(jobs);
      expect(runs(false)).toBe("");
    });
    expect(runs(false).split(",")).toEqual(jobs);
  });

  /** A session that looks like a job run (its statement names `call`) for `seconds`. */
  const fakeRun = (seconds: number, call: string = "release_expired_holds") =>
    sqlBackground(`select pg_sleep(${seconds}) /* ${call} */;`);
  const running = (call = "release_expired_holds") =>
    sql(`
      select count(*) from pg_stat_activity
      where state = 'active' and query like 'select pg_sleep(%) /* ${call} */;'
        and pid <> pg_backend_pid();`).out;

  it("h2: holdJobsOff() waits for a run already going before it settles", async () => {
    for (const call of BOOKING_JOB_CALLS) {
      const run = fakeRun(4, call);
      await until(
        `select case when count(*) > 0 then 'on' else '' end from pg_stat_activity
         where state = 'active' and query like 'select pg_sleep(%) /* ${call} */;';`,
        30_000,
      );
      const held = holdJobsOff();
      try {
        await held.idle;
        // Settled only once the run had ended.
        expect(running(call), call).toBe("0");
        expect((await run).failed).toBe("");
      } finally {
        held.restore();
      }
    }
  });

  it("h5: a run that starts in the second after the pause (pg_cron's list not read again yet) is waited out too", async () => {
    // One session: a first statement that names no job, then, a second
    // later, one that does: as pg_cron starting a run from its old list.
    const run = sqlBackground(
      `select pg_sleep(1) /* warming up */;
select pg_sleep(4) /* release_expired_holds */;`,
    );
    await until(
      `select case when count(*) > 0 then 'on' else '' end from pg_stat_activity
       where state = 'active' and query like 'select pg_sleep(1) /* warming up */;';`,
      30_000,
    );
    const held = holdJobsOff();
    const paused = Date.now();
    try {
      await held.idle;
      // Never settled inside the second pg_cron may still start a run in,
      // however quick the look (the look alone answers in milliseconds).
      expect(Date.now() - paused).toBeGreaterThanOrEqual(JOBS_SETTLE_MS);
      expect(running()).toBe("0");
      expect((await run).failed).toBe("");
    } finally {
      held.restore();
    }
  });

  it("S1: restore is handed back before the wait, so a beforeAll that times out waiting still puts the jobs back in its afterAll", async () => {
    expect(JOBS_HELD_HOOK_TIMEOUT).toBeGreaterThan(JOBS_IDLE_WITHIN);
    const run = fakeRun(8);
    await until(
      `select case when count(*) > 0 then 'on' else '' end from pg_stat_activity
       where state = 'active' and query like 'select pg_sleep(8) /* release_expired_holds */;';`,
      30_000,
    );
    // What holdJobsOffForFile() does, with the hook's limit cut to 2 s.
    let restoreJobs = () => {};
    const hook = (async () => {
      const held = holdJobsOff();
      restoreJobs = held.restore;
      await held.idle;
    })();
    const timedOut = await Promise.race([
      hook.then(() => false),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 2_000)),
    ]);
    expect(timedOut).toBe(true);
    expect(active()).not.toContain("=true");
    restoreJobs(); // the afterAll
    expect(active()).not.toContain("=false");
    // The wait ends with the run; putting back again changes nothing.
    await hook;
    restoreJobs();
    expect(active()).not.toContain("=false");
    expect((await run).failed).toBe("");
  });
});
