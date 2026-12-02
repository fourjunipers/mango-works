/**
 * Phase 3, stage 8: close_expired_holds_on_orders() (migration
 * 20261205000100; docs/phase-3-plan.md §3.6, M4; decision 5; Mark, 1 Dec
 * 2026: the job settles through settle_order_hold(), so an online order's
 * charges are voided as on every other path).
 *
 * The job acts only on `new` orders whose held reservations the sweep has
 * already expired; it takes the order's row `skip locked` and nothing
 * before it, and touches no reservation or block.
 *
 * The local stack runs this job itself every five minutes. Each test makes
 * its own run-out orders and checks those orders, so a scheduled run in
 * between changes what the job's answer counts, never what the order ends
 * as.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  seenWaitingForLock,
  sql,
  sqlBackground,
  sqlWithWarnings,
  stillHolding,
  type TestTenant,
} from "./helpers";
import { allocations, money, payments, serverPays } from "./ledger";
import {
  auditActions,
  closeHolds,
  customerWith,
  service,
  stockPicture,
  sweep,
  withJobPaused,
} from "./order-jobs";
import {
  deadlocks,
  minutes,
  order,
  runOut,
  statusOf,
  vehicle,
} from "./order-status";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let deadlocksBefore: number;

beforeAll(async () => {
  deadlocksBefore = deadlocks();
  shop = await createTenant("jobs-holds", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
});

afterAll(async () => {
  expect(deadlocks()).toBe(deadlocksBefore);
  await deleteTenant(shop);
});

/** An online hold (the booking page, by the server) with a booking charge. */
async function onlineHold(charge: number) {
  const bike = await vehicle(shop);
  const customer = await customerWith(shop, { email: "hold@example.test" });
  const from = minutes(24 * 60);
  const to = minutes(48 * 60);
  const { data, error } = await service.rpc("create_order", {
    p_tenant_id: shop.id,
    p_order: {
      channel: "booking_page",
      mode: "instant",
      action: "hold",
      customer_id: customer,
      lines: [
        {
          product_id: bike.id,
          location_id: shop.locationId,
          starts_at: from.toISOString(),
          ends_at: to.toISOString(),
          quantity: 1,
        },
      ],
      charges: [
        {
          kind: "booking",
          priced_at: new Date().toISOString(),
          total: charge,
          tax_total: 0,
          rate_groups: [],
          snapshot: { non_taxable: charge },
          lines: [
            {
              rental: 0,
              kind: "period",
              product_id: bike.id,
              product_type: "vehicle",
              period_start: from.toISOString(),
              period_end: to.toISOString(),
              amount: charge,
            },
          ],
        },
      ],
    } as never,
  });
  if (error) throw new Error(error.message);
  const answer = data as unknown as { ok: boolean; order_id: string };
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  return answer.order_id;
}

/** A staff hold at the counter. */
async function staffHold() {
  const bike = await vehicle(shop);
  return order(
    shop,
    [{ product: bike.id, from: minutes(24 * 60), to: minutes(48 * 60) }],
    { action: "hold", charge: 100 },
  );
}

/** Runs the hold out, and the sweep with it (as pg_cron would have). */
function expire(orderId: string) {
  runOut(orderId);
  sweep(shop);
}

/** An order's ledger as plain facts, ids and times left out. */
async function ledgerPicture(orderId: string) {
  const charges = JSON.parse(
    sql(
      `select json_agg(json_build_object('kind', kind, 'status', status, 'total', total, 'voided', voided_at is not null) order by kind, total) from platform.order_charges where order_id = '${orderId}';`,
    ).out,
  );
  const m = await money(shop, orderId);
  return {
    status: statusOf(orderId),
    charges,
    payments: (await payments(orderId)).map((p) => ({
      kind: p.kind,
      amount: p.amount,
    })),
    allocations: (await allocations(orderId))
      .map((a) => ({ amount: a.amount, reason: a.reason }))
      .sort((a, b) => a.reason.localeCompare(b.reason) || a.amount - b.amount),
    money: {
      balance: m.balance,
      open: m.open,
      credit: m.credit,
      paid: m.paid,
    },
    audit: auditActions(orderId)
      .split(",")
      .filter((a) => ["expire", "hold_expired"].includes(a)),
  };
}

describe("close_expired_holds_on_orders: only what the sweep expired", () => {
  it("a staff order becomes a draft; its reservations and blocks are not touched by the job", async () => {
    const held = await staffHold();
    expire(held.orderId);
    const stock = stockPicture(held.orderId);
    expect(stock).toContain(":expired:");
    closeHolds(shop);
    expect(statusOf(held.orderId)).toBe("draft");
    expect(
      sql(
        `select string_agg(status, ',') from platform.rentals where order_id = '${held.orderId}';`,
      ).out,
    ).toBe("draft");
    // Same reservations, same states, same updated_at, same block counts.
    expect(stockPicture(held.orderId)).toBe(stock);
    expect(
      auditActions(held.orderId)
        .split(",")
        .filter((a) => a === "hold_expired"),
    ).toHaveLength(1);
  });

  it("a hold the sweep has not expired yet is left for it: still new, still held, nothing touched", async () => {
    const held = await staffHold();
    // The order's hold has run out but its reservation's has not, so no
    // sweep (pg_cron's included) expires it: only a job that ignored the
    // reservation would settle this order.
    const done = sql(
      `update platform.orders set hold_expires_at = now() - interval '1 minute' where id = '${held.orderId}';`,
    );
    expect(done.failed).toBe("");
    const stock = stockPicture(held.orderId);
    const audit = auditActions(held.orderId);
    closeHolds(shop);
    expect(statusOf(held.orderId)).toBe("new");
    expect(stockPicture(held.orderId)).toBe(stock);
    expect(stock).toContain(":held:");
    expect(auditActions(held.orderId)).toBe(audit);
    expire(held.orderId);
    closeHolds(shop);
    expect(statusOf(held.orderId)).toBe("draft");
  });

  it("a hold not run out, a draft, a booked order: untouched", async () => {
    const live = await staffHold();
    const draft = await staffHold();
    expire(draft.orderId);
    closeHolds(shop);
    const booked = await order(shop, [
      {
        product: (await vehicle(shop)).id,
        from: minutes(24 * 60),
        to: minutes(48 * 60),
      },
    ]);
    const before = [live, draft, booked].map((o) => auditActions(o.orderId));
    closeHolds(shop);
    expect([live, draft, booked].map((o) => statusOf(o.orderId))).toEqual([
      "new",
      "draft",
      "booked",
    ]);
    expect([live, draft, booked].map((o) => auditActions(o.orderId))).toEqual(
      before,
    );
  });

  it("run twice: writes once (one settlement, one void, one audit event)", async () => {
    const orderId = await onlineHold(100);
    expire(orderId);
    closeHolds(shop);
    const first = await ledgerPicture(orderId);
    const audit = auditActions(orderId);
    const second = closeHolds(shop);
    expect(second.closed).toBe(0);
    expect(await ledgerPicture(orderId)).toEqual(first);
    expect(auditActions(orderId)).toBe(audit);
  });

  /**
   * Two identical online holds, each paid `paid` during its hold (and, with
   * `writeOff`, its credit written off). The first runs out and is settled
   * by the job; only then does the second run out, and it is settled by an
   * order function: confirm_order() by the server, which settles a run-out
   * hold first and answers hold_expired (plan §3.3 step 4). The two ledgers
   * must then be the same (review of PR 105: the second must still be `new`
   * when confirm_order() is called, or the test compares the job with
   * itself). The scheduled close job is paused meanwhile, so it cannot
   * settle the second first.
   */
  async function jobAgainstOrderFunction(paid: number, writeOff: boolean) {
    const byJob = await onlineHold(1000);
    const byFunction = await onlineHold(1000);
    for (const id of [byJob, byFunction]) {
      await serverPays(shop, id, paid);
      if (writeOff) {
        const written = await service.rpc("write_off_credit", {
          p_tenant_id: shop.id,
          p_order_id: id,
          p_note: "kept by the shop",
        } as never);
        expect(written.error).toBeNull();
        expect(
          (written.data as unknown as { ok: boolean }).ok,
          JSON.stringify(written.data),
        ).toBe(true);
      }
    }
    return withJobPaused("platform-close-expired-holds-on-orders", async () => {
      expire(byJob);
      closeHolds(shop);
      expect(statusOf(byJob)).toBe("canceled");

      expire(byFunction);
      expect(statusOf(byFunction)).toBe("new");
      const { data, error } = await service.rpc("confirm_order", {
        p_tenant_id: shop.id,
        p_order_id: byFunction,
      });
      expect(error).toBeNull();
      expect((data as unknown as { reason: string }).reason).toBe(
        "hold_expired",
      );
      const job = await ledgerPicture(byJob);
      expect(job).toEqual(await ledgerPicture(byFunction));
      return { byJob, job };
    });
  }

  it("an online order with a payment taken during its hold: settled by the job, its ledger is exactly the one an order function leaves", async () => {
    const { byJob, job } = await jobAgainstOrderFunction(600, false);
    expect(job.status).toBe("canceled");
    expect(job.money.credit).toBe(600);
    expect(job.charges).toEqual([
      { kind: "booking", status: "void", total: 1000, voided: true },
    ]);
    expect(
      sql(
        `select cancelled_by || ' ' || cancel_reason from platform.orders where id = '${byJob}';`,
      ).out,
    ).toBe("system expired");
  });

  it("an overpaid online hold whose credit was written off: the job and the order function leave the same ledger (the write-off kept)", async () => {
    const { job } = await jobAgainstOrderFunction(1200, true);
    expect(job.status).toBe("canceled");
    expect(job.charges).toEqual([
      { kind: "booking", status: "void", total: 1000, voided: true },
    ]);
  });

  it("R8: an order that raises an error is undone on its own, counted failed and named; the run closes the others", async () => {
    const made = [await staffHold(), await staffHold()];
    for (const m of made) expire(m.orderId);
    const ids = made.map((m) => m.orderId).sort();
    const bad = ids[1]!;
    const run = sqlWithWarnings(`
      begin;
      create function pg_temp.boom() returns trigger language plpgsql as $$
      begin
        if new.id = '${bad}' and new.status = 'draft' then
          raise exception 'this order is broken';
        end if;
        return new;
      end $$;
      create trigger review_boom before update on platform.orders
        for each row execute function pg_temp.boom();
      select platform_private.close_expired_holds_on_orders(500, '${shop.id}')::text;
      select string_agg(id || ':' || status, ',' order by id) from platform.orders
        where id in ('${ids[0]}', '${ids[1]}');
      rollback;`);
    expect(run.failed).toBe("");
    expect(run.stderr).toContain(
      `close_expired_holds_on_orders: order ${bad} failed: this order is broken`,
    );
    const lines = run.out.split("\n");
    const answer = JSON.parse(lines.find((l) => l.startsWith("{"))!) as {
      closed: number;
      failed: number;
    };
    expect(answer.failed).toBe(1);
    expect(answer.closed).toBeGreaterThanOrEqual(1);
    expect(lines.find((l) => l.includes(bad))).toBe(
      `${ids[0]}:draft,${bad}:new`,
    );
  });
});

describe("close_expired_holds_on_orders: an order busy elsewhere is skipped, never waited on", () => {
  it("a session holds the order's row: the job answers at once with it skipped; the next run closes it", async () => {
    const held = await staffHold();
    expire(held.orderId);
    const gate = await closedGate();
    const marker = `holder ${held.orderId}`;
    const holder = sqlBackground(`
      begin;
      select 1 from platform.orders where id = '${held.orderId}' for no key update;
      ${gate.wait(marker)}
      commit;`);
    await holding(marker, holder);
    const started = Date.now();
    const done = closeHolds(shop);
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(done.skipped).toBeGreaterThanOrEqual(1);
    expect(statusOf(held.orderId)).toBe("new");
    await stillHolding(marker);
    await gate.open();
    expect((await holder).failed).toBe("");
    closeHolds(shop);
    expect(statusOf(held.orderId)).toBe("draft");
  });

  const confirmSql = (orderId: string) => `
      select set_config('request.jwt.claims', '{"role":"service_role"}', true);
      set local role service_role;
      select platform.confirm_order('${shop.id}', '${orderId}')::text;
      reset role;`;

  it("the job first, confirm_order() waiting for the order's row: one settlement, one void; confirm sees it settled", async () => {
    const orderId = await onlineHold(500);
    await serverPays(shop, orderId, 500);
    expire(orderId);
    const before = deadlocks();
    const gate = await closedGate();
    const marker = `job first ${orderId}`;
    const job = sqlBackground(`
      begin;
      select platform_private.close_expired_holds_on_orders(500, '${shop.id}');
      ${gate.wait(marker)}
      commit;`);
    await holding(marker, job);
    const confirm = sqlBackground(`begin; ${confirmSql(orderId)} commit;`);
    await seenWaitingForLock("confirm_order");
    await gate.open();
    expect((await job).failed).toBe("");
    const answered = await confirm;
    expect(answered.failed).toBe("");
    expect(answered.out).toMatch(/"ok": false/);
    const picture = await ledgerPicture(orderId);
    expect(picture.status).toBe("canceled");
    expect(picture.audit.filter((a) => a === "hold_expired")).toHaveLength(1);
    expect(picture.charges).toEqual([
      { kind: "booking", status: "void", total: 500, voided: true },
    ]);
    expect(picture.money.credit).toBe(500);
    expect(deadlocks()).toBe(before);
  });

  it("confirm_order() first, holding the order's row: the job skips it at once; one settlement, one void", async () => {
    const orderId = await onlineHold(500);
    await serverPays(shop, orderId, 500);
    expire(orderId);
    const before = deadlocks();
    const gate = await closedGate();
    const marker = `confirm first ${orderId}`;
    const confirm = sqlBackground(`
      begin;
      ${confirmSql(orderId)}
      ${gate.wait(marker)}
      commit;`);
    await holding(marker, confirm);
    const started = Date.now();
    closeHolds(shop);
    expect(Date.now() - started).toBeLessThan(5_000);
    await stillHolding(marker);
    await gate.open();
    const answered = await confirm;
    expect(answered.failed).toBe("");
    expect(answered.out).toMatch(/hold_expired/);
    expect(closeHolds(shop).closed).toBe(0);
    const picture = await ledgerPicture(orderId);
    expect(picture.status).toBe("canceled");
    expect(picture.audit.filter((a) => a === "hold_expired")).toHaveLength(1);
    expect(picture.charges).toEqual([
      { kind: "booking", status: "void", total: 500, voided: true },
    ]);
    expect(picture.money.credit).toBe(500);
    expect(deadlocks()).toBe(before);
  });
});
