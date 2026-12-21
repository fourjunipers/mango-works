/**
 * Fleet care 1: the odometer writer beside everything else that takes a
 * unit's row or lock (migration 20270101001100_platform_odometer_log; root
 * CLAUDE.md › Lock order, the odometer).
 *
 * record_odometer() takes no advisory lock: it waits for the unit's row with
 * nothing in hand, then writes its reading. move_unit() takes that row
 * without waiting, so one of the two waits or answers `try_again`, and
 * nothing deadlocks.
 *
 * Real sessions held at one gate and released at the same instant, in three
 * shops at once: Bangkok (THB), New York (USD, daylight saving) and Saigon
 * (VND), 30 rounds each. Every round's outcome is one of a closed list, with
 * the rows it must leave, and Postgres's own count of detected deadlocks is
 * read before and after.
 *
 * Which session reaches a lock first is up to the machine, so no gate
 * asserts that every outcome on its list happened. The three gates with more
 * than one right outcome count them and print the counts with the test's
 * output (`reportOutcomes`): a run where one order never happened is seen
 * there, not failed. CI's `--reporter=default` shows the lines; a reporter
 * that hides a passing test's output does not.
 *
 * That each of gate 1's outcomes can happen is proved apart from the race,
 * by the three tests of "gate 1's outcomes, each forced": one session is
 * held at a lock, the other is started, and the answer is asserted.
 *
 * Its own shops and vehicles. Bookings are on fixed days in 2037: gate 1
 * uses days 0 to 1 (one booking per vehicle, made once), gate 3 uses days
 * 10 + 2 × round, and the three forced outcomes use days 100, 110 and 120.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  orderSql,
  seenWaitingForLock,
  serviceClient,
  sql,
  sqlBackground,
  stillHolding,
  type TestTenant,
} from "./helpers";
import { exactlyOne } from "@mango/db/rows";

vi.setConfig(GATE_TIMEOUTS);

const ROUNDS = 30;
/** A test of ROUNDS rounds: each round opens several database sessions. */
const RACE_TIMEOUT = 600_000;

let bangkok: TestTenant;
let newYork: TestTenant;
let saigon: TestTenant;
const service = serviceClient();
const tag = Math.random().toString(36).slice(2, 8);
let counter = 0;

const everyShop = (): [string, TestTenant][] => [
  ["Bangkok", bangkok],
  ["New York", newYork],
  ["Saigon", saigon],
];

const deadlocks = () =>
  Number(
    sql(
      `select pg_stat_force_next_flush(); select deadlocks from pg_stat_database where datname = current_database();`,
    )
      .out.split("\n")
      .pop(),
  );

/** The count once every session that has just gone idle has handed in its numbers. */
async function deadlocksReported() {
  await new Promise((r) => setTimeout(r, 1200));
  return deadlocks();
}

const actingAs = (userId: string) =>
  `select set_config('request.jwt.claims', '${JSON.stringify({ sub: userId, role: "authenticated" })}', true); set local role authenticated;`;

type Session = { as: string; sql: string };
type Ended = { out: string; failed: string; last: string };

const answers = (out: string) =>
  out
    .split("\n")
    .filter(
      (line) =>
        line !== "" &&
        !/^(BEGIN|COMMIT|ROLLBACK|SET|UPDATE \d+|DELETE \d+|INSERT \d+ \d+)$/.test(
          line,
        ),
    );

/** Each session in a transaction of its own, all released at the same instant. */
async function sameInstant(sessions: Session[]): Promise<Ended[]> {
  const gate = await closedGate();
  const runs = sessions.map((session) => {
    const marker = `odo-gate-${tag}-${++counter}`;
    const run = sqlBackground(
      [
        "begin;",
        gate.wait(marker),
        actingAs(session.as),
        session.sql,
        "commit;",
      ].join("\n"),
    );
    return { marker, run };
  });
  await Promise.all(runs.map(({ marker, run }) => holding(marker, run)));
  await gate.open();
  return (await Promise.all(runs.map(({ run }) => run))).map((r) => ({
    ...r,
    last: answers(r.out).pop() ?? "",
  }));
}

/** No session failed at all: no deadlock, no timeout, no error. */
const allClean = (results: Ended[], what: string) => {
  for (const r of results) {
    expect(r.failed, what).not.toMatch(/deadlock/i);
    expect(r.failed, what).toBe("");
  }
};

async function product(tenant: TestTenant) {
  const { data, error } = await exactlyOne(
    service
      .from("products")
      .insert({
        tenant_id: tenant.id,
        name: `Odometer races ${tag} ${++counter}`,
        vehicle_type: "motorbike",
      })
      .select("id"),
  );
  if (error) throw error;
  return data.id as string;
}

async function unitOf(tenant: TestTenant, productId: string) {
  const { data, error } = await exactlyOne(
    service
      .from("units")
      .insert({
        tenant_id: tenant.id,
        product_id: productId,
        location_id: tenant.locationId,
        plate: `ODR-${tag}-${++counter}`,
      })
      .select("id"),
  );
  if (error) throw error;
  return data.id as string;
}

/** How often each right outcome happened, printed with the run's output. */
function reportOutcomes(gate: string, counts: Map<string, number>) {
  const total = [...counts.values()].reduce((sum, n) => sum + n, 0);
  const parts = [...counts.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([outcome, n]) => `${outcome}: ${n}`);
  console.log(`[odometer-races] ${gate}: ${parts.join(", ")} (of ${total})`);
}
const countOutcome = (counts: Map<string, number>, outcome: string) =>
  counts.set(outcome, (counts.get(outcome) ?? 0) + 1);

/** Day `d` at 03:00 UTC in 2037. */
const at = (d: number) => new Date(Date.UTC(2037, 0, 1, 3) + d * 86_400_000);

const recordSql = (tenant: TestTenant, unit: string, km: number) =>
  `select platform.record_odometer('${tenant.id}', '${unit}', ${km});`;

const moveSql = (
  tenant: TestTenant,
  unit: string,
  productId: string,
  details?: Record<string, unknown>,
) =>
  `select platform.move_unit('${tenant.id}', '${unit}', '${productId}', '${tenant.locationId}', null, null, ${details ? `'${JSON.stringify(details)}'::jsonb` : "null"});`;

const bookSql = (
  tenant: TestTenant,
  productId: string,
  unit: string,
  from: Date,
  to: Date,
) =>
  `select ${orderSql(tenant.id, {
    channel: "walk_in",
    mode: "staff",
    lines: [
      {
        product_id: productId,
        location_id: tenant.locationId,
        starts_at: from.toISOString(),
        ends_at: to.toISOString(),
        quantity: 1,
        unit_ids: [unit],
      },
    ],
  })};`;

async function state(unit: string) {
  const { data: row, error } = await exactlyOne(
    service
      .from("units")
      .select("current_odometer_km, product_id, status")
      .eq("id", unit),
  );
  if (error) throw error;
  const { data: rows, error: readError } = await service
    .from("odometer_readings")
    .select("km, source, is_correction, superseded_by, at, seq")
    .eq("unit_id", unit)
    .order("seq");
  if (readError) throw readError;
  return { ...row, readings: rows };
}

/** The unit's current value is its latest live reading's. */
function expectLatest(s: Awaited<ReturnType<typeof state>>, what: string) {
  const live = s.readings
    .filter((r) => r.superseded_by === null)
    .sort(
      (a, b) => Date.parse(b.at) - Date.parse(a.at) || b.seq - a.seq,
    );
  expect(live[0]!.km, what).toBe(s.current_odometer_km);
}

beforeAll(async () => {
  [bangkok, newYork, saigon] = await Promise.all([
    createTenant("odo-bkk", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    }),
    createTenant("odo-nyc", {
      country: "US",
      currency: "USD",
      locale: "en-US",
      timezone: "America/New_York",
    }),
    createTenant("odo-sgn"),
  ]);
}, 180_000);

afterAll(async () => {
  await Promise.all([bangkok, newYork, saigon].map(deleteTenant));
}, 180_000);

describe("record_odometer() beside the other writers of a unit", () => {
  it(
    `a reading against move_unit() of the same vehicle, which has a booking ahead: the reading is always saved once, the move finishes or answers try_again, no deadlock (${ROUNDS} rounds, three shops)`,
    async () => {
      const before = deadlocks();
      const scenes = [];
      for (const [where, tenant] of everyShop()) {
        const x = await product(tenant);
        const y = await product(tenant);
        const unit = await unitOf(tenant, x);
        const booked = sql(
          `begin; ${actingAs(tenant.members.staff.id)} ${bookSql(tenant, x, unit, at(0), at(1))} commit;`,
        );
        expect(booked.failed, where).toBe("");
        expect(
          JSON.parse(answers(booked.out).pop()!).ok,
          `${where}: ${booked.out}`,
        ).toBe(true);
        scenes.push({ where, tenant, x, y, unit });
      }
      const outcomes = new Map<string, number>();
      for (let round = 0; round < ROUNDS; round++) {
        const km = 1000 + round * 10;
        const targets = await Promise.all(
          scenes.map(async ({ unit, x, y }) =>
            (await state(unit)).product_id === x ? y : x,
          ),
        );
        const results = await sameInstant(
          scenes.flatMap(({ tenant, unit }, i) => [
            { as: tenant.members.staff.id, sql: recordSql(tenant, unit, km) },
            {
              as: tenant.members.owner.id,
              sql: moveSql(tenant, unit, targets[i]!),
            },
          ]),
        );
        allClean(results, `round ${round}`);
        for (const [i, scene] of scenes.entries()) {
          const what = `${scene.where}, round ${round}`;
          const reading = JSON.parse(results[i * 2]!.last);
          const move = JSON.parse(results[i * 2 + 1]!.last);
          expect(reading, what).toMatchObject({ ok: true, current: km });
          const s = await state(scene.unit);
          if (move.ok) {
            expect(move, what).toMatchObject({ ok: true, bookings: 1 });
            expect(s.product_id, what).toBe(targets[i]);
            countOutcome(outcomes, "reading saved / move saved");
          } else {
            expect(move, what).toEqual({ ok: false, reason: "try_again" });
            expect(s.product_id, what).not.toBe(targets[i]);
            countOutcome(outcomes, "reading saved / move try_again");
          }
          // Saved exactly once, whoever went first.
          expect(s.current_odometer_km, what).toBe(km);
          expect(s.readings, what).toHaveLength(round + 2);
          expect(s.readings.at(-1), what).toMatchObject({
            km,
            source: "manual",
            is_correction: false,
            superseded_by: null,
          });
          // Nothing half-moved: the booking names the unit's product.
          const { data: reservations, error } = await service
            .from("reservations")
            .select("product_id, state, unit_blocks!inner(unit_id)")
            .eq("unit_blocks.unit_id", scene.unit);
          expect(error, what).toBeNull();
          expect(reservations, what).toHaveLength(1);
          expect(reservations![0]!.product_id, what).toBe(s.product_id);
        }
      }
      // Asserted above, each round: the reading saved once, and the move
      // either finished or answered try_again, with the rows that go with
      // it. Not asserted: that both happened. The counts are printed.
      reportOutcomes("a reading against a move", outcomes);
      expect(await deadlocksReported()).toBe(before);
    },
    RACE_TIMEOUT,
  );

  it(
    `a reading of base+50 against move_unit() whose details carry base+70: whoever holds the row second is judged against the first, by the clock under the row (${ROUNDS} rounds, three shops)`,
    async () => {
      const before = deadlocks();
      const scenes: {
        where: string;
        tenant: TestTenant;
        x: string;
        unit: string;
      }[] = [];
      for (const [where, tenant] of everyShop()) {
        const x = await product(tenant);
        scenes.push({ where, tenant, x, unit: await unitOf(tenant, x) });
      }
      const outcomes = new Map<string, number>();
      for (let round = 0; round < ROUNDS; round++) {
        const base = 10_000 + round * 100;
        const counts = await Promise.all(
          scenes.map(async ({ unit }) => (await state(unit)).readings.length),
        );
        const results = await sameInstant(
          scenes.flatMap(({ tenant, unit, x }) => [
            {
              as: tenant.members.mechanic.id,
              sql: recordSql(tenant, unit, base + 50),
            },
            {
              as: tenant.members.manager.id,
              sql: moveSql(tenant, unit, x, {
                colour: `Round ${round}`,
                current_odometer_km: base + 70,
              }),
            },
          ]),
        );
        allClean(results, `round ${round}`);
        for (const [i, scene] of scenes.entries()) {
          const what = `${scene.where}, round ${round}`;
          const reading = JSON.parse(results[i * 2]!.last);
          const move = JSON.parse(results[i * 2 + 1]!.last);
          const s = await state(scene.unit);
          const added = s.readings.slice(counts[i]).map((r) => r.km);
          const outcome = `${reading.ok ? "saved" : reading.reason} / ${move.ok ? "saved" : move.reason}`;
          switch (outcome) {
            // The reading first and committed, then the move: both, in order.
            case "saved / saved":
              expect(added, what).toEqual([base + 50, base + 70]);
              expect(s.current_odometer_km, what).toBe(base + 70);
              break;
            // The move held the row: the reading came after it, lower.
            case "lower_reading / saved":
              expect(reading, what).toEqual({
                ok: false,
                reason: "lower_reading",
                current: base + 70,
              });
              expect(added, what).toEqual([base + 70]);
              expect(s.current_odometer_km, what).toBe(base + 70);
              break;
            // The reading held the row: the move did not wait for it.
            case "saved / try_again":
              expect(added, what).toEqual([base + 50]);
              expect(s.current_odometer_km, what).toBe(base + 50);
              break;
            default:
              expect.fail(`${what}: ${outcome} is not an outcome`);
          }
          countOutcome(outcomes, outcome);
          expect(
            s.readings.every((r) => !r.is_correction && !r.superseded_by),
            what,
          ).toBe(true);
          expectLatest(s, what);
        }
      }
      // One of the three outcomes above each round, with its rows. Which of
      // them happened how often is printed, not asserted.
      reportOutcomes("a reading against a move with an odometer", outcomes);
      expect(await deadlocksReported()).toBe(before);
    },
    RACE_TIMEOUT,
  );

  it(
    `a reading against a booking of that vehicle by name: both finish (${ROUNDS} rounds, three shops)`,
    async () => {
      const before = deadlocks();
      const scenes = [];
      for (const [where, tenant] of everyShop()) {
        const x = await product(tenant);
        scenes.push({ where, tenant, x, unit: await unitOf(tenant, x) });
      }
      for (let round = 0; round < ROUNDS; round++) {
        const km = 500 + round;
        const results = await sameInstant(
          scenes.flatMap(({ tenant, unit, x }) => [
            { as: tenant.members.staff.id, sql: recordSql(tenant, unit, km) },
            {
              as: tenant.members.staff.id,
              sql: bookSql(
                tenant,
                x,
                unit,
                at(10 + round * 2),
                at(11 + round * 2),
              ),
            },
          ]),
        );
        allClean(results, `round ${round}`);
        for (const [i, scene] of scenes.entries()) {
          const what = `${scene.where}, round ${round}`;
          expect(JSON.parse(results[i * 2]!.last), what).toMatchObject({
            ok: true,
            current: km,
          });
          expect(
            JSON.parse(results[i * 2 + 1]!.last).ok,
            `${what}: ${results[i * 2 + 1]!.last}`,
          ).toBe(true);
        }
      }
      for (const { where, unit } of scenes) {
        const s = await state(unit);
        expect(s.current_odometer_km, where).toBe(500 + ROUNDS - 1);
        expect(s.readings, where).toHaveLength(ROUNDS + 1);
        const { count, error } = await service
          .from("unit_blocks")
          .select("id", { count: "exact", head: true })
          .eq("unit_id", unit);
        expect(error, where).toBeNull();
        expect(count, where).toBe(ROUNDS);
      }
      expect(await deadlocksReported()).toBe(before);
    },
    RACE_TIMEOUT,
  );

  it(
    `a reading against the vehicle being sold: both finish (${ROUNDS} rounds, three shops)`,
    async () => {
      const before = deadlocks();
      const scenes = [];
      for (const [where, tenant] of everyShop()) {
        const x = await product(tenant);
        scenes.push({ where, tenant, unit: await unitOf(tenant, x) });
      }
      for (let round = 0; round < ROUNDS; round++) {
        const km = 700 + round;
        const results = await sameInstant(
          scenes.flatMap(({ tenant, unit }) => [
            {
              as: tenant.members.mechanic.id,
              sql: recordSql(tenant, unit, km),
            },
            {
              as: tenant.members.owner.id,
              sql: `update platform.units set status = 'sold' where id = '${unit}' returning status;`,
            },
          ]),
        );
        allClean(results, `round ${round}`);
        for (const [i, scene] of scenes.entries()) {
          const what = `${scene.where}, round ${round}`;
          expect(JSON.parse(results[i * 2]!.last), what).toMatchObject({
            ok: true,
            current: km,
          });
          expect(results[i * 2 + 1]!.last, what).toBe("sold");
          const s = await state(scene.unit);
          expect(s, what).toMatchObject({
            status: "sold",
            current_odometer_km: km,
          });
          expect(s.readings, what).toHaveLength(round + 2);
        }
        // Back in the fleet for the next round.
        for (const { unit } of scenes)
          await service
            .from("units")
            .update({ status: "active" })
            .eq("id", unit)
            .throwOnError();
      }
      expect(await deadlocksReported()).toBe(before);
    },
    RACE_TIMEOUT,
  );

  it(
    `two readings on one vehicle, base+10 and base+20: the one that gets the row second is the later one, so base+10 after base+20 is a lower reading (${ROUNDS} rounds, three shops)`,
    async () => {
      const before = deadlocks();
      const scenes = [];
      for (const [where, tenant] of everyShop()) {
        const x = await product(tenant);
        scenes.push({ where, tenant, unit: await unitOf(tenant, x) });
      }
      const outcomes = new Map<string, number>();
      for (let round = 0; round < ROUNDS; round++) {
        const base = 20_000 + round * 100;
        const counts = await Promise.all(
          scenes.map(async ({ unit }) => (await state(unit)).readings.length),
        );
        const results = await sameInstant(
          scenes.flatMap(({ tenant, unit }) => [
            {
              as: tenant.members.staff.id,
              sql: recordSql(tenant, unit, base + 10),
            },
            {
              as: tenant.members.mechanic.id,
              sql: recordSql(tenant, unit, base + 20),
            },
          ]),
        );
        allClean(results, `round ${round}`);
        for (const [i, scene] of scenes.entries()) {
          const what = `${scene.where}, round ${round}`;
          const low = JSON.parse(results[i * 2]!.last);
          const high = JSON.parse(results[i * 2 + 1]!.last);
          const s = await state(scene.unit);
          const added = s.readings.slice(counts[i]);
          // The higher one is saved whoever went first.
          expect(high, what).toMatchObject({ ok: true, current: base + 20 });
          expect(s.current_odometer_km, what).toBe(base + 20);
          if (low.ok) {
            // The lower one had the row first.
            expect(low, what).toMatchObject({ ok: true, current: base + 10 });
            expect(added.map((r) => r.km), what).toEqual([
              base + 10,
              base + 20,
            ]);
            expect(Date.parse(added[1]!.at), what).toBeGreaterThanOrEqual(
              Date.parse(added[0]!.at),
            );
            countOutcome(outcomes, "lower saved, then higher saved");
          } else {
            expect(low, what).toEqual({
              ok: false,
              reason: "lower_reading",
              current: base + 20,
            });
            expect(added.map((r) => r.km), what).toEqual([base + 20]);
            countOutcome(outcomes, "higher saved, then lower_reading");
          }
          expectLatest(s, what);
        }
      }
      // One of the two outcomes above each round. How often each happened is
      // printed, not asserted.
      reportOutcomes("two readings", outcomes);
      expect(await deadlocksReported()).toBe(before);
    },
    RACE_TIMEOUT,
  );
});

/**
 * Gate 1's outcomes, each forced: the same two calls as gate 1 (a reading
 * and a move_unit() to another model, of a vehicle with a booking ahead),
 * with one of them held at a lock instead of raced. Each has its own
 * vehicle, in Bangkok, with a booking on fixed days.
 */
describe("gate 1's outcomes, each forced", () => {
  async function bookedVehicle(dayFrom: number) {
    const x = await product(bangkok);
    const y = await product(bangkok);
    const unit = await unitOf(bangkok, x);
    const booked = sql(
      `begin; ${actingAs(bangkok.members.staff.id)} ${bookSql(bangkok, x, unit, at(dayFrom), at(dayFrom + 1))} commit;`,
    );
    expect(booked.failed).toBe("");
    expect(JSON.parse(answers(booked.out).pop()!).ok, booked.out).toBe(true);
    return { x, y, unit };
  }

  async function bookingProduct(unit: string) {
    const { data, error } = await service
      .from("reservations")
      .select("product_id, unit_blocks!inner(unit_id)")
      .eq("unit_blocks.unit_id", unit);
    expect(error).toBeNull();
    expect(data).toHaveLength(1);
    return data![0]!.product_id;
  }

  const manual = (s: Awaited<ReturnType<typeof state>>) =>
    s.readings.filter((r) => r.source === "manual").map((r) => r.km);

  it("reading saved / move saved, the move second: the move waits behind another session's hold of the unit's lock, the reading is saved meanwhile, and the released move saves", async () => {
    const { y, unit } = await bookedVehicle(100);
    const gate = await closedGate();
    const marker = `odo-forced-a-${tag}`;
    const holder = sqlBackground(
      [
        "begin;",
        `select platform_private.lock_units(array['${unit}']::uuid[]);`,
        gate.wait(marker),
        "commit;",
      ].join("\n"),
    );
    await holding(marker, holder);
    const move = sqlBackground(
      [
        "begin;",
        actingAs(bangkok.members.owner.id),
        `${moveSql(bangkok, unit, y).replace(/;$/, "")} /* forced-move-${tag} */;`,
        "commit;",
      ].join("\n"),
    );
    await seenWaitingForLock(`forced-move-${tag}`);
    // The reading takes no unit lock: it is saved while the move waits.
    const reading = await bangkok.members.staff.db.rpc("record_odometer", {
      p_tenant_id: bangkok.id,
      p_unit_id: unit,
      p_km: 7100,
    });
    expect(reading.error).toBeNull();
    expect(reading.data).toMatchObject({ ok: true, current: 7100 });
    await stillHolding(marker);
    await gate.open();
    expect((await holder).failed).toBe("");
    const moved = await move;
    expect(moved.failed).toBe("");
    expect(JSON.parse(answers(moved.out).pop()!)).toMatchObject({
      ok: true,
      bookings: 1,
    });
    const s = await state(unit);
    expect(s.product_id).toBe(y);
    expect(s.current_odometer_km).toBe(7100);
    expect(manual(s)).toEqual([7100]);
    expect(await bookingProduct(unit)).toBe(y);
  });

  it("reading saved / move saved, the move first: the move has saved and holds the unit's row, the reading waits for it and is then saved once", async () => {
    const { y, unit } = await bookedVehicle(110);
    const gate = await closedGate();
    const marker = `odo-forced-b-${tag}`;
    const move = sqlBackground(
      [
        "begin;",
        actingAs(bangkok.members.owner.id),
        moveSql(bangkok, unit, y),
        "reset role;",
        gate.wait(marker),
        "commit;",
      ].join("\n"),
    );
    await holding(marker, move);
    const reading = sqlBackground(
      [
        "begin;",
        actingAs(bangkok.members.staff.id),
        `${recordSql(bangkok, unit, 7200).replace(/;$/, "")} /* forced-reading-${tag} */;`,
        "commit;",
      ].join("\n"),
    );
    await seenWaitingForLock(`forced-reading-${tag}`);
    expect(manual(await state(unit))).toEqual([]);
    await gate.open();
    const [moved, read] = await Promise.all([move, reading]);
    expect(moved.failed).toBe("");
    expect(read.failed).toBe("");
    expect(
      moved.out
        .split("\n")
        .filter((line) => line.startsWith('{"ok"'))
        .map((line) => JSON.parse(line))[0],
    ).toMatchObject({ ok: true, bookings: 1 });
    expect(JSON.parse(answers(read.out).pop()!)).toMatchObject({
      ok: true,
      current: 7200,
    });
    const s = await state(unit);
    expect(s.product_id).toBe(y);
    expect(s.current_odometer_km).toBe(7200);
    expect(manual(s)).toEqual([7200]);
    expect(await bookingProduct(unit)).toBe(y);
  });

  it("reading saved / move try_again: the reading holds the unit's row, the move does not wait for it and answers try_again with nothing moved, and the reading is saved once", async () => {
    const { x, y, unit } = await bookedVehicle(120);
    const gate = await closedGate();
    const marker = `odo-forced-c-${tag}`;
    const reading = sqlBackground(
      [
        "begin;",
        actingAs(bangkok.members.staff.id),
        recordSql(bangkok, unit, 7300),
        "reset role;",
        gate.wait(marker),
        "commit;",
      ].join("\n"),
    );
    await holding(marker, reading);
    const began = Date.now();
    const move = await bangkok.members.owner.db.rpc("move_unit", {
      p_tenant_id: bangkok.id,
      p_unit_id: unit,
      p_product_id: y,
      p_location_id: bangkok.locationId,
    });
    const took = Date.now() - began;
    expect(move.error).toBeNull();
    expect(move.data).toEqual({ ok: false, reason: "try_again" });
    // Without waiting: a move that waited for the row would give the same
    // answer, but only after its six-second lock timeout.
    expect(took).toBeLessThan(4000);
    await stillHolding(marker);
    await gate.open();
    const read = await reading;
    expect(read.failed).toBe("");
    expect(
      read.out
        .split("\n")
        .filter((line) => line.startsWith('{"ok"'))
        .map((line) => JSON.parse(line))[0],
    ).toMatchObject({ ok: true, current: 7300 });
    const s = await state(unit);
    expect(s.product_id).toBe(x);
    expect(s.current_odometer_km).toBe(7300);
    expect(manual(s)).toEqual([7300]);
    expect(await bookingProduct(unit)).toBe(x);
  });
});
