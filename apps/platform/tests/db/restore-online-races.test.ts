/**
 * Restore and an early pickup against other calls at the same instant
 * (20270101003800): one of the two wins, nothing is half-written, a bike is
 * never on two orders, and no deadlock.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  sqlBackground,
  sqlValue,
  type TestTenant,
  until,
} from "./helpers";
import { brokenInvariants, money, serverPays } from "./ledger";
import {
  answer,
  type Answer,
  blockOf,
  cancel,
  deadlocks,
  minutes,
  order,
  pickUp,
  statusOf,
  vehicle,
} from "./order-status";
import { restoreOrder } from "./order-edits";
import { online } from "./restore-online";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 300_000 });

const ROUNDS = 5;
const DAY = 1440;
/** One reading of the clock for both ends of a rental. */
const NOW = Date.now();
const at = (n: number) => minutes(n, NOW);
let shop: TestTenant;
let deadlocksBefore: number;

beforeAll(async () => {
  deadlocksBefore = deadlocks();
  shop = await createTenant("restore-races");
});
afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  expect(deadlocks()).toBe(deadlocksBefore);
  await deleteTenant(shop);
});

/** The calls, each in its own session, released together from a gate. */
async function race(calls: { as: string | "service_role"; call: string }[]) {
  const gate = await closedGate();
  const marker = `restore-race-${randomUUID().slice(0, 8)}`;
  const sessions = calls.map(({ as, call }) => {
    const claims =
      as === "service_role"
        ? '{"role":"service_role"}'
        : JSON.stringify({ sub: as, role: "authenticated" });
    return sqlBackground(`
      begin;
      select set_config('request.jwt.claims', '${claims}', true);
      ${gate.wait(marker)}
      select ${call}::text;
      commit;`);
  });
  await until(
    `select case when count(*) = ${calls.length} then 'all' else '' end
     from pg_stat_activity
     where state = 'active' and query like '%${marker}%' and pid <> pg_backend_pid();`,
    120_000,
  );
  await gate.open();
  return (await Promise.all(sessions)).map(({ out, failed }) => {
    expect(failed).toBe("");
    const line = out
      .split("\n")
      .reverse()
      .find((l) => l.startsWith("{"));
    return JSON.parse(line!) as Answer;
  });
}

const json = (value: unknown) => `'${JSON.stringify(value)}'::jsonb`;
const restore = (id: string) => `platform.restore_order('${shop.id}', '${id}')`;
const book = (product: string, from: Date, to: Date) =>
  `platform.create_order('${shop.id}', ${json({
    channel: "walk_in",
    mode: "staff",
    action: "reserve",
    lines: [
      {
        product_id: product,
        location_id: shop.locationId,
        starts_at: from.toISOString(),
        ends_at: to.toISOString(),
        quantity: 1,
      },
    ],
  })})`;
/** Live reservations that hold this unit. */
const holders = (unit: string) =>
  sqlValue(
    `select count(distinct r.booking_id) from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id where b.unit_id = '${unit}' and r.state in ('held', 'reserved', 'out');`,
  );
const who = () => shop.members.staff.id;

describe("the last bike", () => {
  it("restore against a new booking: exactly one has it", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const bike = await vehicle(shop);
      const [from, to] = [at(3 * DAY), at(4 * DAY)];
      const o = await online(shop, [{ product: bike.id, from, to }], { charge: 100 });
      expect((await answer(cancel(shop.members.staff.db, shop, o.orderId))).ok).toBe(true);
      const [back, fresh] = await race([
        { as: who(), call: restore(o.orderId) },
        { as: shop.members.owner.id, call: book(bike.id, from, to) },
      ]);
      expect([back.ok, fresh.ok].filter(Boolean), `round ${round}`).toHaveLength(1);
      expect((back.ok ? fresh : back).reason).toBe("unavailable");
      expect(holders(bike.units[0])).toBe("1");
      expect(statusOf(o.orderId)).toBe(back.ok ? "booked" : "canceled");
    }
  });

  it("two canceled bookings restored at once: one comes back", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const bike = await vehicle(shop);
      const times = { from: at(3 * DAY), to: at(4 * DAY) };
      const ids: string[] = [];
      for (let i = 0; i < 2; i++) {
        const o = await online(shop, [{ product: bike.id, ...times }]);
        expect((await answer(cancel(shop.members.staff.db, shop, o.orderId))).ok).toBe(true);
        ids.push(o.orderId);
      }
      const got = await race(ids.map((id) => ({ as: who(), call: restore(id) })));
      expect(got.filter((g) => g.ok)).toHaveLength(1);
      expect(ids.map(statusOf).sort()).toEqual(["booked", "canceled"]);
      expect(holders(bike.units[0])).toBe("1");
    }
  });

  it("Restore pressed on two tablets: it comes back once", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const bike = await vehicle(shop, 2);
      const o = await online(shop, [{ product: bike.id, from: at(3 * DAY), to: at(4 * DAY) }]);
      expect((await answer(cancel(shop.members.staff.db, shop, o.orderId))).ok).toBe(true);
      const got = await race([
        { as: who(), call: restore(o.orderId) },
        { as: shop.members.owner.id, call: restore(o.orderId) },
      ]);
      expect(got.filter((g) => g.ok)).toHaveLength(1);
      // As two presses of Reserve: the second is told, or asked to try again.
      expect(["not_canceled", "try_again"]).toContain(got.find((g) => !g.ok)!.reason);
      expect(
        await answer(restoreOrder(shop.members.staff.db, shop, o.orderId)),
      ).toMatchObject({ ok: false, reason: "not_canceled" });
      expect(
        sqlValue(
          `select count(*) from platform.reservations where booking_id = '${o.orderId}' and state = 'reserved';`,
        ),
      ).toBe("1");
    }
  });
});

describe("the money", () => {
  it("'Keep the money' against a restore: whoever is first, 100 is paid and nothing is open or kept", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const bike = await vehicle(shop);
      const o = await online(shop, [{ product: bike.id, from: at(3 * DAY), to: at(4 * DAY) }], {
        charge: 100,
      });
      await serverPays(shop, o.orderId, 100);
      expect((await answer(cancel(shop.members.staff.db, shop, o.orderId))).ok).toBe(true);
      const [back, kept] = await race([
        { as: who(), call: restore(o.orderId) },
        {
          as: shop.members.owner.id,
          call: `platform.write_off_credit('${shop.id}', '${o.orderId}')`,
        },
      ]);
      expect(back, `round ${round}`).toMatchObject({ ok: true });
      if (!kept.ok) expect(kept.reason).toBe("no_credit");
      expect(await money(shop, o.orderId)).toMatchObject({ paid: 100, open: 0, credit: 0 });
    }
  });
});

describe("a pickup before the start", () => {
  it("against a new booking of the hours before: one of them has the bike", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const bike = await vehicle(shop);
      const o = await order(shop, [
        { product: bike.id, from: at(DAY), to: at(2 * DAY), unit: bike.units[0] },
      ]);
      const [out, fresh] = await race([
        { as: who(), call: `platform.pick_up('${shop.id}', '${o.orderId}', '{"early": true}'::jsonb)` },
        { as: shop.members.owner.id, call: book(bike.id, at(60), at(200)) },
      ]);
      expect([out.ok, fresh.ok].filter(Boolean), `round ${round}`).toHaveLength(1);
      if (!out.ok) expect(out.reason).toBe("busy_before_start");
      else expect(fresh.reason).toBe("unavailable");
    }
  });

  it("undone while a customer books the hours before: no block of two orders overlaps, no deadlock", async () => {
    for (let round = 0; round < ROUNDS; round++) {
      const bike = await vehicle(shop);
      const o = await order(shop, [
        { product: bike.id, from: at(DAY), to: at(2 * DAY), unit: bike.units[0] },
      ]);
      const was = blockOf(o.reservationIds[0]);
      expect(
        (await answer(pickUp(shop.members.staff.db, shop, o.orderId, { early: true }))).ok,
      ).toBe(true);
      const [undone, fresh] = await race([
        { as: shop.members.owner.id, call: `platform.revert_pickup('${shop.id}', '${o.orderId}')` },
        { as: who(), call: book(bike.id, at(60), at(200)) },
      ]);
      expect(undone.ok).toBe(true);
      expect(blockOf(o.reservationIds[0])).toBe(was);
      if (!fresh.ok) expect(fresh.reason).toBe("unavailable");
      expect(holders(bike.units[0])).toBe(fresh.ok ? "2" : "1");
    }
  });
});

