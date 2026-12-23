/**
 * Check-out PR 1: pick_up() and return_rental() with a reading, beside
 * everything else that takes a vehicle's row or lock (migration
 * 20270101001800_platform_checkout_records; root CLAUDE.md › Lock order, the
 * odometer).
 *
 * A hand-over that writes a reading takes the vehicle's row `for no key
 * update` without waiting, under the unit's lock and the order's row.
 * record_odometer() holds nothing and waits for the row. So a reading typed
 * at the same moment is judged before or after the hand-over, or the
 * hand-over answers `try_again`; nobody waits in a circle.
 *
 * Each outcome is forced by a test of its own: one session is held at a gate
 * with its locks in hand, the other is started, and the answer is asserted.
 * Then the same calls are released at one instant, 30 rounds in three shops,
 * each round's outcome one of a closed list, with no deadlock by Postgres's
 * own count. Which outcome a round has is up to the machine: the counts are
 * printed, not asserted.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  BANGKOK,
  bikes,
  briefs,
  everything,
  inspections,
  km,
  log,
  NEW_YORK,
  odometer,
  reserved,
} from "./checkout";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  seenWaitingForLock,
  sql,
  sqlBackground,
  stillHolding,
  type TestTenant,
} from "./helpers";
import {
  answer,
  deadlocks,
  pickUp,
  returnRental,
  revertPickup,
  revertReturn,
} from "./order-status";

vi.setConfig(GATE_TIMEOUTS);

const ROUNDS = 30;
const RACE_TIMEOUT = 600_000;
/** Well under the functions' 6-second lock timeout. */
const AT_ONCE = 4_000;

let shop: TestTenant;
let newYork: TestTenant;
let saigon: TestTenant;
const tag = Math.random().toString(36).slice(2, 8);
let counter = 0;

beforeAll(async () => {
  [shop, newYork, saigon] = await Promise.all([
    createTenant("ck-race-bkk", BANGKOK),
    createTenant("ck-race-nyc", NEW_YORK),
    createTenant("ck-race-sgn"),
  ]);
}, 180_000);

afterAll(async () => {
  await Promise.all([shop, newYork, saigon].map(deleteTenant));
}, 180_000);

const claims = (userId: string) =>
  `select set_config('request.jwt.claims', '${JSON.stringify({ sub: userId, role: "authenticated" })}', true); set local role authenticated;`;

type Way = "pickup" | "return";
type Scene = {
  tenant: TestTenant;
  orderId: string;
  rental: string;
  unit: string;
  product: string;
};

/** One vehicle at `start` km, reserved; for a return, already handed over. */
async function scene(
  tenant: TestTenant,
  way: Way,
  start = 1_000,
): Promise<Scene> {
  const b = await bikes(tenant, start);
  const o = await reserved(tenant, [{ product: b.product, unit: b.units[0] }]);
  if (way === "return")
    expect(
      await answer(pickUp(tenant.members.staff.db, tenant, o.orderId)),
    ).toMatchObject({ ok: true });
  return {
    tenant,
    orderId: o.orderId,
    rental: o.rentalIds[0]!,
    unit: b.units[0]!,
    product: b.product,
  };
}

const request = (way: Way, s: Scene, value: number) =>
  way === "pickup"
    ? { checks: [{ rental_id: s.rental, ...km(value) }] }
    : { check_in: km(value) };

/** The hand-over with a reading, as SQL. */
const handOver = (way: Way, s: Scene, value: number, note = "") => {
  const sent = JSON.stringify(request(way, s, value));
  return way === "pickup"
    ? `select platform.pick_up('${s.tenant.id}', '${s.orderId}', '${sent}'::jsonb) /* ${note} */;`
    : `select platform.return_rental('${s.tenant.id}', '${s.orderId}', '${s.rental}', '${sent}'::jsonb) /* ${note} */;`;
};
/** The hand-over with a reading, through the API. */
const sent = (way: Way, s: Scene, value: number) =>
  answer(
    way === "pickup"
      ? pickUp(
          s.tenant.members.staff.db,
          s.tenant,
          s.orderId,
          request(way, s, value),
        )
      : returnRental(
          s.tenant.members.staff.db,
          s.tenant,
          s.orderId,
          s.rental,
          request(way, s, value),
        ),
  );
const recorded = (s: Scene, value: number, note = "") =>
  `select platform.record_odometer('${s.tenant.id}', '${s.unit}', ${value}) /* ${note} */;`;

/** A member's statement in a transaction of its own, then `after`, in the background. */
const session = (userId: string, statement: string, after = "") =>
  sqlBackground(
    ["begin;", claims(userId), statement, "reset role;", after, "commit;"].join(
      "\n",
    ),
  );

/** The one answer a session printed. */
const said = (out: string) =>
  JSON.parse(
    out
      .split("\n")
      .filter((line) => line.startsWith('{"ok"'))
      .pop()!,
  ) as Record<string, unknown>;

const mark = (what: string) => `ck-${what}-${tag}-${++counter}`;
const records = (s: Scene, way: Way) =>
  inspections(s.orderId).filter(
    (i) => i.kind === (way === "pickup" ? "out" : "in"),
  );

describe.each<[Way, string]>([
  ["pickup", "pick_up()"],
  ["return", "return_rental()"],
])(
  "a typed reading against a %s of the same vehicle, each outcome forced",
  (way, fn) => {
    const source = way === "pickup" ? "check_out" : "check_in";

    /** The hand-over waits for the unit's lock while the reading is saved. */
    async function readingFirst(typed: number, value: number) {
      const s = await scene(shop, way);
      const gate = await closedGate();
      const marker = mark("unit-lock");
      const holder = sqlBackground(
        [
          "begin;",
          `select platform_private.lock_units(array['${s.unit}']::uuid[]);`,
          gate.wait(marker),
          "commit;",
        ].join("\n"),
      );
      await holding(marker, holder);
      const waiting = mark("waiting");
      const over = session(
        shop.members.staff.id,
        handOver(way, s, value, waiting),
      );
      await seenWaitingForLock(waiting);
      const read = await shop.members.mechanic.db.rpc("record_odometer", {
        p_tenant_id: shop.id,
        p_unit_id: s.unit,
        p_km: typed,
      });
      expect(read.data).toMatchObject({ ok: true, current: typed });
      await stillHolding(marker);
      await gate.open();
      expect((await holder).failed).toBe("");
      const done = await over;
      expect(done.failed).toBe("");
      return { s, got: said(done.out) };
    }

    it(`the reading commits first: ${fn} is judged against it, and a lower check is asked about with nothing written`, async () => {
      const { s, got } = await readingFirst(1_500, 1_400);
      expect(got).toEqual({
        ok: false,
        reason: "lower_reading",
        rental_id: s.rental,
        unit_id: s.unit,
        current: 1_500,
      });
      expect(records(s, way)).toEqual([]);
      expect(log(s.unit)).toEqual(["1000 first", "1500 manual"]);
    });

    it(`the reading commits first: a higher check moves the vehicle on`, async () => {
      const { s, got } = await readingFirst(1_500, 1_600);
      expect(got).toMatchObject({ ok: true });
      expect(records(s, way)).toHaveLength(1);
      expect(log(s.unit)).toEqual([
        "1000 first",
        "1500 manual",
        `1600 ${source}`,
      ]);
      expect(odometer(s.unit)).toBe(1_600);
    });

    it(`the reading holds the vehicle's row, not committed: ${fn} answers try_again at once, with nothing written`, async () => {
      const s = await scene(shop, way);
      const before = everything(shop, s.orderId, [s.unit]);
      const gate = await closedGate();
      const marker = mark("row");
      const reading = session(
        shop.members.mechanic.id,
        recorded(s, 1_500),
        gate.wait(marker),
      );
      await holding(marker, reading);
      const began = Date.now();
      const got = await sent(way, s, 1_600);
      const took = Date.now() - began;
      expect(got).toEqual({ ok: false, reason: "try_again" });
      // Without waiting: a call that waited would give the same answer, but
      // only after its 6-second lock timeout.
      expect(took).toBeLessThan(AT_ONCE);
      await stillHolding(marker);
      expect(everything(shop, s.orderId, [s.unit])).toBe(before);
      await gate.open();
      expect((await reading).failed).toBe("");
      // Sent again, it goes through.
      expect(await sent(way, s, 1_600)).toMatchObject({ ok: true });
      expect(log(s.unit)).toEqual([
        "1000 first",
        "1500 manual",
        `1600 ${source}`,
      ]);
    });

    it(`the ${way} first: the reading waits for the row, then is judged against the check`, async () => {
      const s = await scene(shop, way);
      const gate = await closedGate();
      const marker = mark("over");
      const over = session(
        shop.members.staff.id,
        handOver(way, s, 1_600),
        gate.wait(marker),
      );
      await holding(marker, over);
      const waiting = mark("reading");
      const reading = session(
        shop.members.mechanic.id,
        recorded(s, 1_500, waiting),
      );
      await seenWaitingForLock(waiting);
      await gate.open();
      const [first, second] = await Promise.all([over, reading]);
      expect(first.failed).toBe("");
      expect(second.failed).toBe("");
      expect(said(second.out)).toEqual({
        ok: false,
        reason: "lower_reading",
        current: 1_600,
      });
      expect(records(s, way)).toHaveLength(1);
      expect(log(s.unit)).toEqual(["1000 first", `1600 ${source}`]);
    });
  },
);

describe("a pickup with a reading against the vehicle going into repair", () => {
  const repair = (s: Scene, note = "") =>
    `update platform.units set status = 'maintenance' where id = '${s.unit}' /* ${note} */;`;

  it("repair holds the row, not committed: try_again at once, nothing written; committed: blocked (unit_not_active)", async () => {
    const s = await scene(shop, "pickup");
    const before = everything(shop, s.orderId, [s.unit]);
    const gate = await closedGate();
    const marker = mark("repair");
    const fixing = session(shop.members.owner.id, repair(s), gate.wait(marker));
    await holding(marker, fixing);
    const began = Date.now();
    expect(await sent("pickup", s, 1_600)).toEqual({
      ok: false,
      reason: "try_again",
    });
    expect(Date.now() - began).toBeLessThan(AT_ONCE);
    await stillHolding(marker);
    expect(everything(shop, s.orderId, [s.unit])).toBe(before);
    await gate.open();
    expect((await fixing).failed).toBe("");
    expect(await sent("pickup", s, 1_600)).toEqual({
      ok: false,
      reason: "blocked",
      blockers: [
        { rental_id: s.rental, unit_id: s.unit, reason: "unit_not_active" },
      ],
    });
    expect(log(s.unit)).toEqual(["1000 first"]);
  });

  it("the pickup first: the repair waits for the row and then lands, the reading kept", async () => {
    const s = await scene(shop, "pickup");
    const gate = await closedGate();
    const marker = mark("over");
    const over = session(
      shop.members.staff.id,
      handOver("pickup", s, 1_600),
      gate.wait(marker),
    );
    await holding(marker, over);
    const waiting = mark("repair");
    const fixing = session(shop.members.owner.id, repair(s, waiting));
    await seenWaitingForLock(waiting);
    await gate.open();
    const [first, second] = await Promise.all([over, fixing]);
    expect(first.failed).toBe("");
    expect(second.failed).toBe("");
    expect(
      sql(
        `select status || ' ' || current_odometer_km from platform.units where id = '${s.unit}';`,
      ).out,
    ).toBe("maintenance 1600.0");
    expect(records(s, "pickup")).toHaveLength(1);
  });
});

describe("a pickup with a reading against the vehicle's delete", () => {
  const remove = (s: Scene, note = "") =>
    `delete from platform.units where id = '${s.unit}' /* ${note} */;`;

  it("the pickup holds the unit's lock and not the row yet: the delete is refused at once (unit_busy), and the pickup goes through", async () => {
    const s = await scene(shop, "pickup");
    const gate = await closedGate();
    const marker = mark("order-row");
    // The order's row held elsewhere: the pickup stops there, after the
    // unit's lock and before the unit's row.
    const holder = sqlBackground(
      [
        "begin;",
        `select 1 from platform.orders where id = '${s.orderId}' for update;`,
        gate.wait(marker),
        "commit;",
      ].join("\n"),
    );
    await holding(marker, holder);
    const waiting = mark("pickup");
    const over = session(
      shop.members.staff.id,
      handOver("pickup", s, 1_600, waiting),
    );
    await seenWaitingForLock(waiting);
    const gone = await shop.members.owner.db
      .from("units")
      .delete()
      .eq("id", s.unit);
    expect(gone.error).toMatchObject({ code: "55P03", message: "unit_busy" });
    await stillHolding(marker);
    await gate.open();
    expect((await holder).failed).toBe("");
    const done = await over;
    expect(done.failed).toBe("");
    expect(said(done.out)).toMatchObject({ ok: true });
    expect(odometer(s.unit)).toBe(1_600);
  });

  it("the pickup has written: the delete waits for the row, then is refused (23503)", async () => {
    const s = await scene(shop, "pickup");
    const gate = await closedGate();
    const marker = mark("over");
    const over = session(
      shop.members.staff.id,
      handOver("pickup", s, 1_600),
      gate.wait(marker),
    );
    await holding(marker, over);
    const waiting = mark("delete");
    // The code, not a key's name: which one Postgres checks first may differ.
    const gone = session(
      shop.members.owner.id,
      ["\\set VERBOSITY verbose", remove(s, waiting)].join("\n"),
    );
    await seenWaitingForLock(waiting);
    await gate.open();
    expect((await over).failed).toBe("");
    expect((await gone).failed).toMatch(/ERROR: +23503:/);
    expect(records(s, "pickup")).toHaveLength(1);
    expect(odometer(s.unit)).toBe(1_600);
  });
});

describe("two returns of two rentals on one order, both with a check-in", () => {
  async function pair(tenant: TestTenant) {
    const b = await bikes(tenant, 1_000, 2_000);
    const o = await reserved(
      tenant,
      b.units.map((unit) => ({ product: b.product, unit })),
    );
    expect(
      await answer(pickUp(tenant.members.staff.db, tenant, o.orderId)),
    ).toMatchObject({ ok: true });
    return o.rentalIds.map((rental, i) => ({
      tenant,
      orderId: o.orderId,
      rental,
      unit: b.units[i]!,
      product: b.product,
    }));
  }

  it("the second waits for the first, then goes through: two records, two readings", async () => {
    const [a, b] = (await pair(shop)) as [Scene, Scene];
    const gate = await closedGate();
    const marker = mark("first");
    const first = session(
      shop.members.staff.id,
      handOver("return", a, 1_100),
      gate.wait(marker),
    );
    await holding(marker, first);
    const waiting = mark("second");
    const second = session(
      shop.members.manager.id,
      handOver("return", b, 2_200, waiting),
    );
    await seenWaitingForLock(waiting);
    await gate.open();
    const done = await Promise.all([first, second]);
    for (const d of done) {
      expect(d.failed).toBe("");
      expect(said(d.out)).toMatchObject({ ok: true });
    }
    expect([a, b].map((s) => odometer(s.unit))).toEqual([1_100, 2_200]);
    expect(briefs(a.orderId).slice(2)).toEqual([
      "in/return, 1100 km, typed 1100 km, no fuel, -, live",
      "in/return, 2200 km, typed 2200 km, no fuel, -, live",
    ]);
  });

  it(
    `released at one instant: both go through, no deadlock (${ROUNDS} rounds, three shops)`,
    async () => {
      const before = deadlocks();
      const scenes = await Promise.all([shop, newYork, saigon].map(pair));
      for (let round = 0; round < ROUNDS; round++) {
        const base = 10_000 + round * 10;
        const done = await sameInstant(
          scenes.flat().map((s, i) => ({
            as: s.tenant.members.staff.id,
            sql: handOver("return", s, base + i),
          })),
        );
        for (const [i, s] of scenes.flat().entries()) {
          const what = `round ${round}, ${i}`;
          expect(done[i]!.failed, what).toBe("");
          expect(said(done[i]!.out), what).toMatchObject({ ok: true });
          expect(odometer(s.unit), what).toBe(base + i);
          expect(
            await answer(
              revertReturn(
                s.tenant.members.owner.db,
                s.tenant,
                s.orderId,
                s.rental,
              ),
            ),
            what,
          ).toMatchObject({ ok: true });
        }
      }
      expect(await deadlocksReported()).toBe(before);
    },
    RACE_TIMEOUT,
  );
});

/** The count once every session that has just gone idle has handed in its numbers. */
async function deadlocksReported() {
  await new Promise((r) => setTimeout(r, 1_200));
  return deadlocks();
}

/** Each statement in a session and a transaction of its own, all released at the same instant. */
async function sameInstant(calls: { as: string; sql: string }[]) {
  const gate = await closedGate();
  const runs = calls.map((call) => {
    const marker = mark("gate");
    const run = sqlBackground(
      ["begin;", gate.wait(marker), claims(call.as), call.sql, "commit;"].join(
        "\n",
      ),
    );
    return { marker, run };
  });
  await Promise.all(runs.map(({ marker, run }) => holding(marker, run)));
  await gate.open();
  return Promise.all(runs.map(({ run }) => run));
}

describe("a typed reading and a hand-over, released at one instant", () => {
  it(
    `the reading (base+50) is always saved, once; the pickup and then the return (base+20) finish, ask or answer try_again, each with its rows; no deadlock (${ROUNDS} rounds, three shops)`,
    async () => {
      const before = deadlocks();
      const scenes = await Promise.all(
        [shop, newYork, saigon].map((tenant) => scene(tenant, "pickup")),
      );
      const outcomes = new Map<string, number>();
      for (let round = 0; round < ROUNDS; round++) {
        for (const [step, way] of (["pickup", "return"] as Way[]).entries()) {
          const base = 10_000 + round * 1_000 + step * 500;
          const had = scenes.map((s) => ({
            log: log(s.unit).length,
            records: inspections(s.orderId).length,
          }));
          const done = await sameInstant(
            scenes.flatMap((s) => [
              {
                as: s.tenant.members.mechanic.id,
                sql: recorded(s, base + 50),
              },
              {
                as: s.tenant.members.staff.id,
                sql: handOver(way, s, base + 20),
              },
            ]),
          );
          for (const [i, s] of scenes.entries()) {
            const what = `${way}, round ${round}, shop ${i}`;
            for (const d of [done[i * 2]!, done[i * 2 + 1]!])
              expect(d.failed, what).toBe("");
            const typed = said(done[i * 2]!.out);
            const over = said(done[i * 2 + 1]!.out);
            expect(typed, what).toMatchObject({ ok: true, current: base + 50 });
            const added = log(s.unit).slice(had[i]!.log);
            const written = inspections(s.orderId).length - had[i]!.records;
            expect(odometer(s.unit), what).toBe(base + 50);
            const outcome = over.ok ? "ok" : String(over.reason);
            const checked = `${base + 20} ${way === "pickup" ? "check_out" : "check_in"}`;
            switch (outcome) {
              // It had the row first (or, a return stamped just before the
              // reading, is dated before it and only logged).
              case "ok":
                expect([...added].sort(), what).toEqual([
                  checked,
                  `${base + 50} manual`,
                ]);
                expect(written, what).toBe(1);
                break;
              case "lower_reading":
                expect(over, what).toMatchObject({
                  rental_id: s.rental,
                  unit_id: s.unit,
                  current: base + 50,
                });
                expect(added, what).toEqual([`${base + 50} manual`]);
                expect(written, what).toBe(0);
                break;
              case "try_again":
                expect(added, what).toEqual([`${base + 50} manual`]);
                expect(written, what).toBe(0);
                break;
              default:
                expect.fail(`${what}: ${outcome} is not an outcome`);
            }
            const key = `${way} ${outcome}`;
            outcomes.set(key, (outcomes.get(key) ?? 0) + 1);
            // Ready for the next step: out after the pickup, reserved after
            // the return.
            const db = s.tenant.members.owner.db;
            if (way === "pickup") {
              if (outcome !== "ok")
                expect(
                  await answer(pickUp(db, s.tenant, s.orderId)),
                  what,
                ).toMatchObject({ ok: true });
            } else {
              if (outcome === "ok")
                expect(
                  await answer(revertReturn(db, s.tenant, s.orderId, s.rental)),
                  what,
                ).toMatchObject({ ok: true });
              expect(
                await answer(revertPickup(db, s.tenant, s.orderId)),
                what,
              ).toMatchObject({ ok: true });
            }
          }
        }
      }
      console.log(
        `[checkout-races] ${[...outcomes.entries()]
          .sort(([a], [b]) => a.localeCompare(b))
          .map(([outcome, n]) => `${outcome}: ${n}`)
          .join(", ")}`,
      );
      expect(await deadlocksReported()).toBe(before);
    },
    RACE_TIMEOUT,
  );
});
