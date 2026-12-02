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
  sqlWithWarnings,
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
  unarchiveOrder,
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
    // Not even a candidate (its money is not settled), so never refused.
    expect(done.refused.open_balance).toBeUndefined();
    expect(statusOf(r.orderId)).toBe("booked");
  });

  it("credit left: refused", async () => {
    const r = await returnedOrder(150);
    const done = archiveSettled(shop, days(8));
    // Not even a candidate (its money is not settled), so never refused.
    expect(done.refused.credit).toBeUndefined();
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
    // Not even a candidate (its money is not settled), so never refused.
    expect(done.refused.deposit_held).toBeUndefined();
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
    // Not even a candidate (its money is not settled), so never refused.
    expect(done.refused.open_chargeback).toBeUndefined();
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

describe("archive_settled_orders: the review of PR 105 and Mark's decisions of 2 Dec 2026", () => {
  it("R1: orders it must refuse never use up a run's limit: three returned orders, the two lower ids unpaid, the highest paid, limit 2: the paid one is archived", async () => {
    const made = [
      await returnedOrder(0),
      await returnedOrder(0),
      await returnedOrder(0),
    ];
    const ids = made.map((m) => m.orderId).sort();
    await serverPays(shop, ids[2]!, 100);
    const done = JSON.parse(
      sql(
        `select platform_private.archive_settled_orders(${ts(days(8))}, 2, '${shop.id}');`,
      ).out,
    ) as { archived: number };
    expect(done.archived).toBeGreaterThanOrEqual(1);
    expect(ids.map((id) => statusOf(id))).toEqual([
      "booked",
      "booked",
      "archived",
    ]);
  });

  it("the limit counts orders archived: limit 1 with three settled orders archives one a run", async () => {
    const made = [
      await returnedOrder(),
      await returnedOrder(),
      await returnedOrder(),
    ];
    const run = () =>
      JSON.parse(
        sql(
          `select platform_private.archive_settled_orders(${ts(days(8))}, 1, '${shop.id}');`,
        ).out,
      ) as { archived: number };
    expect(run().archived).toBe(1);
    expect(run().archived).toBe(1);
    expect(run().archived).toBe(1);
    expect(made.map((m) => statusOf(m.orderId))).toEqual([
      "archived",
      "archived",
      "archived",
    ]);
  });

  it("R2: an order unarchived by hand is archived again only archive_after_days after the unarchive, in the shop's calendar", async () => {
    const r = await returnedOrder();
    // Returned a month ago: due long since.
    const dated = sql(
      `update platform.rentals set returned_at = now() - interval '30 days' where order_id = '${r.orderId}';`,
    );
    expect(dated.failed).toBe("");
    archiveSettled(shop, days(0.01));
    expect(statusOf(r.orderId)).toBe("archived");
    expect(
      (await answer(unarchiveOrder(shop.members.owner.db, shop, r.orderId))).ok,
    ).toBe(true);
    expect(
      sql(
        `select unarchived_at is not null from platform.orders where id = '${r.orderId}';`,
      ).out,
    ).toBe("t");
    // The next runs: the days count from the unarchive, not the return.
    archiveSettled(shop, days(0.05));
    expect(statusOf(r.orderId)).toBe("booked");
    archiveSettled(shop, days(6.99));
    expect(statusOf(r.orderId)).toBe("booked");
    archiveSettled(shop, days(7.01));
    expect(statusOf(r.orderId)).toBe("archived");
  });

  it("the days are the shop's calendar days: 7 days across the March change in Europe/London are 167 hours", async () => {
    const r = await returnedOrder();
    // Returned at 10:00 GMT on Tuesday 20 March 2035; the clocks go forward
    // on the 25th, so 7 days later is 10:00 BST on the 27th: 09:00 UTC.
    const done = sql(
      `update platform.rentals set returned_at = '2035-03-20T10:00:00Z' where order_id = '${r.orderId}';`,
    );
    expect(done.failed).toBe("");
    archiveSettled(shop, new Date("2035-03-27T08:59:59Z"));
    expect(statusOf(r.orderId)).toBe("booked");
    archiveSettled(shop, new Date("2035-03-27T09:00:00Z"));
    expect(statusOf(r.orderId)).toBe("archived");
  });

  it("R8: an order that raises an error is undone on its own, counted failed and named; the run archives the others", async () => {
    const made = [await returnedOrder(), await returnedOrder()];
    const bad = made.map((m) => m.orderId).sort()[0]!;
    const run = sqlWithWarnings(`
      begin;
      create function pg_temp.boom() returns trigger language plpgsql as $$
      begin
        if new.id = '${bad}' and new.status = 'archived' then
          raise exception 'this order is broken';
        end if;
        return new;
      end $$;
      create trigger review_boom before update on platform.orders
        for each row execute function pg_temp.boom();
      select platform_private.archive_settled_orders(${ts(days(8))}, 500, '${shop.id}')::text;
      select string_agg(id || ':' || status, ',' order by id) from platform.orders
        where id in ('${made[0]!.orderId}', '${made[1]!.orderId}');
      rollback;`);
    expect(run.failed).toBe("");
    expect(run.stderr).toContain(
      `archive_settled_orders: order ${bad} failed: this order is broken`,
    );
    const lines = run.out.split("\n");
    const answer = JSON.parse(lines.find((l) => l.startsWith("{"))!) as {
      archived: number;
      failed: number;
    };
    expect(answer.failed).toBe(1);
    expect(answer.archived).toBeGreaterThanOrEqual(1);
    const good = made.map((m) => m.orderId).sort()[1]!;
    expect(lines.find((l) => l.includes(good))).toContain(`${bad}:booked`);
    expect(lines.find((l) => l.includes(good))).toContain(`${good}:archived`);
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
