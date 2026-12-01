/**
 * Phase 3, stage 8: archive_settled_orders(), the 7-day job (migration
 * 20261205000100; decision 12; docs/phase-3-plan.md §2.3, §6.4, §14).
 *
 * The job archives through stage 4's archive_core(), so every refusal stage
 * 4 added holds for it: an open balance, credit, a deposit or card hold
 * held, an open chargeback; and only a returned order. It takes the order's
 * row `skip locked` first and calls archive_core() only when no
 * reservation is live under that row, so no product lock is ever taken
 * after an order's row (§14, the review of PR 94).
 *
 * The job is called with p_now days ahead, for one shop; the local stack's
 * own hourly run (now()) never reaches these orders' day.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  sql,
  sqlBackground,
  stillHolding,
  type TestTenant,
} from "./helpers";
import {
  brokenInvariants,
  ledger,
  RECEIVED,
  serverPays,
  taken,
} from "./ledger";
import {
  archiveSettled,
  auditActions,
  customerWith,
  outUntil,
  service,
  setShop,
  ts,
} from "./order-jobs";
import {
  answer,
  deadlocks,
  minutes,
  order,
  pickUp,
  returnRental,
  statusOf,
  vehicle,
} from "./order-status";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let deadlocksBefore: number;

beforeAll(async () => {
  deadlocksBefore = deadlocks();
  shop = await createTenant("jobs-archive", {
    country: "GB",
    currency: "GBP",
    locale: "en-GB",
    timezone: "Europe/London",
  });
});

afterAll(async () => {
  if (shop) expect(brokenInvariants(shop)).toEqual([]);
  expect(deadlocks()).toBe(deadlocksBefore);
  await deleteTenant(shop);
});

const DAY = 86_400_000;
const days = (n: number) => new Date(Date.now() + n * DAY);

/** A vehicle out on a 100 charge, then returned now; paid when `paid`. */
async function returnedOrder(paid = 100) {
  const r = await outUntil(
    shop,
    minutes(60),
    await customerWith(shop, { email: null }),
    100,
  );
  const back = await answer(
    returnRental(shop.members.staff.db, shop, r.orderId, r.rentalIds[0]!),
  );
  expect(back.ok, JSON.stringify(back)).toBe(true);
  if (paid > 0) await serverPays(shop, r.orderId, paid);
  return r;
}

describe("archive_settled_orders: decision 12's conditions, through archive_core()", () => {
  it("settled and back: archived once the shop's days have passed since the return, not before; once only", async () => {
    const r = await returnedOrder();
    expect(archiveSettled(shop, days(6.9)).archived).toBe(0);
    expect(statusOf(r.orderId)).toBe("booked");
    const done = archiveSettled(shop, days(7.01));
    expect(done.archived).toBeGreaterThanOrEqual(1);
    expect(statusOf(r.orderId)).toBe("archived");
    // Run again: nothing more.
    expect(archiveSettled(shop, days(7.02)).archived).toBe(0);
    expect(
      auditActions(r.orderId)
        .split(",")
        .filter((a) => a === "archive"),
    ).toHaveLength(1);
  });

  it("the shop's archive_after_days is the count (3 here)", async () => {
    setShop(shop, "archive_after_days = 3");
    const r = await returnedOrder();
    archiveSettled(shop, days(2.9));
    expect(statusOf(r.orderId)).toBe("booked");
    archiveSettled(shop, days(3.01));
    expect(statusOf(r.orderId)).toBe("archived");
    setShop(shop, "archive_after_days = 7");
  });

  it("not returned: never archived (a vehicle still out)", async () => {
    const r = await outUntil(
      shop,
      minutes(60),
      await customerWith(shop, { email: null }),
      100,
    );
    await serverPays(shop, r.orderId, 100);
    archiveSettled(shop, days(30));
    expect(statusOf(r.orderId)).toBe("booked");
  });

  it("an open balance: refused, left booked", async () => {
    const r = await returnedOrder(0);
    const done = archiveSettled(shop, days(8));
    expect(done.refused.open_balance).toBeGreaterThanOrEqual(1);
    expect(statusOf(r.orderId)).toBe("booked");
  });

  it("credit left: refused", async () => {
    const r = await returnedOrder(150);
    const done = archiveSettled(shop, days(8));
    expect(done.refused.credit).toBeGreaterThanOrEqual(1);
    expect(statusOf(r.orderId)).toBe("booked");
  });

  it("a cash deposit held: refused", async () => {
    const r = await returnedOrder();
    taken(
      await ledger(service, "record_deposit", shop, {
        order_id: r.orderId,
        kind: "deposit_in",
        amount: 2000,
        method: "cash",
        source: "system",
        received_at: RECEIVED,
      }),
    );
    const done = archiveSettled(shop, days(8));
    expect(done.refused.deposit_held).toBeGreaterThanOrEqual(1);
    expect(statusOf(r.orderId)).toBe("booked");
  });

  it("a card hold open: refused; released, archived by the next run", async () => {
    const r = await returnedOrder();
    const hold = taken(
      await ledger(service, "record_deposit", shop, {
        order_id: r.orderId,
        kind: "deposit_hold",
        amount: 3000,
        method: "card",
        source: "system",
        received_at: RECEIVED,
      }),
    );
    archiveSettled(shop, days(8));
    expect(statusOf(r.orderId)).toBe("booked");
    taken(
      await ledger(service, "record_deposit", shop, {
        order_id: r.orderId,
        kind: "deposit_release",
        amount: 3000,
        source: "system",
        received_at: RECEIVED,
        deposit_source_id: hold.payment_id,
      }),
    );
    archiveSettled(shop, days(8));
    expect(statusOf(r.orderId)).toBe("archived");
  });

  it("a chargeback not reversed: refused", async () => {
    const r = await returnedOrder(0);
    const paid = await serverPays(shop, r.orderId, 100);
    taken(
      await ledger(service, "record_chargeback", shop, {
        order_id: r.orderId,
        payment_id: paid.payment_id,
        source: "provider",
        provider: "stripe",
        provider_ref: `dp_${randomUUID()}`,
        received_at: RECEIVED,
      }),
    );
    const done = archiveSettled(shop, days(8));
    expect(done.refused.open_chargeback).toBeGreaterThanOrEqual(1);
    expect(statusOf(r.orderId)).toBe("booked");
  });

  it("one vehicle back, one still out (a live reservation under the row): never given to archive_core(), so no product lock after the row", async () => {
    // Two checks keep this order from archive_core(), each enough alone:
    // archive_due() reads its state (mixed, not returned) and, under the
    // row, the job finds a live reservation. Its last return has a time, so
    // the waiting days are no help: without both checks archive_core() would
    // take the out bike's product lock after the order's row.
    const a = await vehicle(shop);
    const b = await vehicle(shop);
    const booked = await order(
      shop,
      [
        {
          product: a.id,
          from: minutes(-30),
          to: minutes(60),
          unit: a.units[0],
        },
        {
          product: b.id,
          from: minutes(-30),
          to: minutes(60),
          unit: b.units[0],
        },
      ],
      { customer: await customerWith(shop, { email: null }), charge: 50 },
    );
    expect(
      (await answer(pickUp(shop.members.staff.db, shop, booked.orderId))).ok,
    ).toBe(true);
    expect(
      (
        await answer(
          returnRental(
            shop.members.staff.db,
            shop,
            booked.orderId,
            booked.rentalIds[0]!,
          ),
        )
      ).ok,
    ).toBe(true);
    await serverPays(shop, booked.orderId, 100);
    const run = sql(`
      begin;
      select platform_private.archive_settled_orders(${ts(days(8))}, 500, '${shop.id}')::text;
      select count(*) from pg_locks
      where locktype = 'advisory' and pid = pg_backend_pid()
        and classid = x'1a02'::int::oid;
      commit;`);
    expect(run.failed).toBe("");
    const lines = run.out.split("\n");
    expect(lines[lines.length - 2]).toBe("0");
    expect(statusOf(booked.orderId)).toBe("booked");
    // Back from the second ride too: archived.
    expect(
      (
        await answer(
          returnRental(
            shop.members.staff.db,
            shop,
            booked.orderId,
            booked.rentalIds[1]!,
          ),
        )
      ).ok,
    ).toBe(true);
    archiveSettled(shop, days(8));
    expect(statusOf(booked.orderId)).toBe("archived");
  });
});

describe("archive_settled_orders: the lock order (§4.2, §14)", () => {
  it("a session holds the order's row: the job skips it at once; the next run archives it", async () => {
    const r = await returnedOrder();
    const gate = await closedGate();
    const marker = `archive holder ${r.orderId}`;
    const holder = sqlBackground(`
      begin;
      select 1 from platform.orders where id = '${r.orderId}' for no key update;
      ${gate.wait(marker)}
      commit;`);
    await holding(marker, holder);
    const started = Date.now();
    const done = archiveSettled(shop, days(8));
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(done.skipped).toBeGreaterThanOrEqual(1);
    expect(statusOf(r.orderId)).toBe("booked");
    await stillHolding(marker);
    await gate.open();
    expect((await holder).failed).toBe("");
    archiveSettled(shop, days(8));
    expect(statusOf(r.orderId)).toBe("archived");
  });

  it("takes no product or unit advisory lock, not even after the order's row", async () => {
    const r = await returnedOrder();
    const held = sql(`
      begin;
      select platform_private.archive_settled_orders(${ts(days(8))}, 500, '${shop.id}');
      select count(*) from pg_locks
      where locktype = 'advisory' and pid = pg_backend_pid()
        and classid in (x'1a01'::int::oid, x'1a02'::int::oid);
      commit;`);
    expect(held.failed).toBe("");
    const lines = held.out.split("\n");
    expect(lines[lines.length - 2]).toBe("0");
    expect(statusOf(r.orderId)).toBe("archived");
  });
});
