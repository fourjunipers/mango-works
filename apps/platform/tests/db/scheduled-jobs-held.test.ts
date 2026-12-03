/**
 * Deposit follow-ups item 7: whole-shop "wrote nothing" checks and the
 * scheduled jobs. CI run #358 (PR 106) failed coupons.test.ts "finding 2"
 * once: the minute's hold sweep (pg_cron) expired an old hold of the test
 * shop between the two snapshots. The first test makes that happen on
 * purpose; the others prove holdJobsOff(), which the files with such
 * checks now use, keeps the jobs out and puts them back as they were.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  BOOKING_JOBS,
  createTenant,
  deleteTenant,
  holdJobsOff,
  sql,
  type TestTenant,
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
    const restore = await holdJobsOff();
    try {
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
});
