/**
 * Phase 3, stage 8: the jobs run beside themselves (migration
 * 20261205000100; docs/phase-3-plan.md §3.6, §4.3, §4.4, §10). Each run is
 * its own database session, released together or held at a gate; the
 * deadlock count is read before and after.
 *
 *  - queue_due_messages(): one runner. A run that finds the job lock taken
 *    answers `running` at once and writes nothing; however many run at
 *    once, each message is in the outbox once.
 *  - close_expired_holds_on_orders() and archive_settled_orders(): two runs
 *    at once settle or archive each order once (`skip locked`), never wait
 *    for each other, never deadlock.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  sqlBackground,
  type TestTenant,
} from "./helpers";
import { serverPays } from "./ledger";
import {
  auditActions,
  customerWith,
  outbox,
  outUntil,
  sweep,
  ts,
} from "./order-jobs";
import {
  answer,
  deadlocks,
  minutes,
  order,
  returnRental,
  runOut,
  statusOf,
  vehicle,
} from "./order-status";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let deadlocksBefore: number;

beforeAll(async () => {
  deadlocksBefore = deadlocks();
  shop = await createTenant("jobs-races", {
    country: "GB",
    currency: "GBP",
    locale: "en-GB",
    timezone: "Europe/London",
  });
});

afterAll(async () => {
  expect(deadlocks()).toBe(deadlocksBefore);
  await deleteTenant(shop);
});

const DAY = 86_400_000;
const MINUTE = 60_000;
const plus = (d: Date, ms: number) => new Date(d.getTime() + ms);

const queueSql = (now: Date) =>
  `select platform_private.queue_due_messages(${ts(now)}, '${shop.id}')::text;`;

describe("queue_due_messages: one runner", () => {
  it("a run holding the job lock: a second run answers `running` at once, writing nothing; the first writes each message once", async () => {
    const end = new Date("2035-11-05T10:00:00Z");
    const rentals = [];
    for (let i = 0; i < 3; i++)
      rentals.push(
        await outUntil(
          shop,
          end,
          await customerWith(shop, { email: `q${i}@example.test` }),
        ),
      );
    const now = plus(end, DAY + 61 * MINUTE);
    const before = deadlocks();
    const gate = await closedGate();
    const marker = `queue holder ${shop.id}`;
    const first = sqlBackground(`
      begin;
      ${queueSql(now)}
      ${gate.wait(marker)}
      commit;`);
    await holding(marker, first);
    const started = Date.now();
    const second = await sqlBackground(queueSql(now));
    expect(Date.now() - started).toBeLessThan(5_000);
    expect(second.failed).toBe("");
    expect(JSON.parse(second.out)).toEqual({ ran: false, reason: "running" });
    await gate.open();
    const done = await first;
    expect(done.failed).toBe("");
    expect(
      JSON.parse(done.out.split("\n").find((l) => l.startsWith("{"))!),
    ).toMatchObject({
      ran: true,
      overdue_staff: 3,
    });
    for (const r of rentals)
      expect(
        outbox(shop, "overdue_staff").filter(
          (x) => x.payload.order_id === r.orderId,
        ),
      ).toHaveLength(1);
    expect(deadlocks()).toBe(before);
  });

  it("eight runs released together: each message once, 0 deadlocks", async () => {
    // The bikes of the test before are back: they are on no list.
    const back = await sqlBackground(
      `update platform.reservations set state = 'returned' where tenant_id = '${shop.id}' and state = 'out';`,
    );
    expect(back.failed).toBe("");
    const end = new Date("2035-11-12T10:00:00Z");
    const rentals = [];
    for (let i = 0; i < 4; i++)
      rentals.push(
        await outUntil(
          shop,
          end,
          await customerWith(shop, { email: `r${i}@example.test` }),
        ),
      );
    const before = deadlocks();
    const gate = await closedGate();
    const now = plus(end, DAY + 61 * MINUTE);
    const runs = Array.from({ length: 8 }, (_, i) =>
      sqlBackground(`
        begin;
        ${gate.wait(`queue race ${i}`)}
        ${queueSql(now)}
        commit;`),
    );
    for (let i = 0; i < 8; i++) await holding(`queue race ${i}`);
    await gate.open();
    const answers = (await Promise.all(runs)).map((r) => {
      expect(r.failed).toBe("");
      return JSON.parse(r.out.split("\n").find((l) => l.startsWith("{"))!);
    });
    const ran = answers.filter((a) => a.ran);
    expect(ran.length).toBeGreaterThanOrEqual(1);
    expect(ran.reduce((sum, a) => sum + a.overdue_staff, 0)).toBe(4);
    for (const r of rentals)
      expect(
        outbox(shop, "overdue_staff").filter(
          (x) => x.payload.order_id === r.orderId,
        ),
      ).toHaveLength(1);
    expect(deadlocks()).toBe(before);
  });
});

describe("close_expired_holds_on_orders and archive_settled_orders: two runs at once", () => {
  it("six run-out holds, four close runs released together: each settled once, 0 deadlocks", async () => {
    const orders = [];
    for (let i = 0; i < 6; i++) {
      const bike = await vehicle(shop);
      orders.push(
        await order(
          shop,
          [{ product: bike.id, from: minutes(24 * 60), to: minutes(48 * 60) }],
          { action: "hold", charge: 100 },
        ),
      );
    }
    for (const o of orders) runOut(o.orderId);
    sweep(shop);
    const before = deadlocks();
    const gate = await closedGate();
    const runs = Array.from({ length: 4 }, (_, i) =>
      sqlBackground(`
        begin;
        ${gate.wait(`close race ${i}`)}
        select platform_private.close_expired_holds_on_orders(500, '${shop.id}')::text;
        commit;`),
    );
    for (let i = 0; i < 4; i++) await holding(`close race ${i}`);
    await gate.open();
    for (const r of await Promise.all(runs)) expect(r.failed).toBe("");
    for (const o of orders) {
      expect(statusOf(o.orderId)).toBe("draft");
      expect(
        auditActions(o.orderId)
          .split(",")
          .filter((a) => a === "hold_expired"),
      ).toHaveLength(1);
    }
    expect(deadlocks()).toBe(before);
  });

  it("four returned, settled orders, three archive runs released together: each archived once, 0 deadlocks", async () => {
    const orders = [];
    for (let i = 0; i < 4; i++) {
      const r = await outUntil(
        shop,
        minutes(60),
        await customerWith(shop, { email: null }),
        100,
      );
      await answer(
        returnRental(shop.members.staff.db, shop, r.orderId, r.rentalIds[0]!),
      );
      await serverPays(shop, r.orderId, 100);
      orders.push(r);
    }
    const before = deadlocks();
    const gate = await closedGate();
    const now = new Date(Date.now() + 8 * DAY);
    const runs = Array.from({ length: 3 }, (_, i) =>
      sqlBackground(`
        begin;
        ${gate.wait(`archive race ${i}`)}
        select platform_private.archive_settled_orders(${ts(now)}, 500, '${shop.id}')::text;
        commit;`),
    );
    for (let i = 0; i < 3; i++) await holding(`archive race ${i}`);
    await gate.open();
    for (const r of await Promise.all(runs)) expect(r.failed).toBe("");
    for (const o of orders) {
      expect(statusOf(o.orderId)).toBe("archived");
      expect(
        auditActions(o.orderId)
          .split(",")
          .filter((a) => a === "archive"),
      ).toHaveLength(1);
    }
    expect(deadlocks()).toBe(before);
  });
});
