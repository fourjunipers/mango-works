/**
 * Check-out PR 3: return_early(), swap_rental_unit() and correct_check()
 * with a reading, beside everything else that takes a vehicle's row or lock,
 * or the order's row (migration 20270101002600; root CLAUDE.md › Lock order).
 *
 * As checkout-races.test.ts has it for a pickup and a return: each outcome
 * is forced by a test of its own, one session held at a gate with its locks
 * in hand; then the same calls are released at one instant, each round's
 * outcome one of a closed list, with no deadlock by Postgres's own count.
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
  mechanicReads,
  moment,
  NEW_YORK,
  odometer,
} from "./checkout";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  seenWaitingForLock,
  sqlBackground,
  stillHolding,
  type TestTenant,
} from "./helpers";
import { answer, deadlocks, order, pickUp } from "./order-status";
import { earlyCharge, swapCharge } from "./rental-changes";

vi.setConfig(GATE_TIMEOUTS);

const ROUNDS = 12;
const RACE_TIMEOUT = 600_000;
/** Well under the functions' 6-second lock timeout. */
const AT_ONCE = 4_000;
const HOUR = 3_600_000;

let shop: TestTenant;
let newYork: TestTenant;
let saigon: TestTenant;
const tag = Math.random().toString(36).slice(2, 8);
let counter = 0;

beforeAll(async () => {
  [shop, newYork, saigon] = await Promise.all([
    createTenant("ck3-race-bkk", BANGKOK),
    createTenant("ck3-race-nyc", NEW_YORK),
    createTenant("ck3-race-sgn"),
  ]);
}, 180_000);

afterAll(async () => {
  await Promise.all([shop, newYork, saigon].map(deleteTenant));
}, 180_000);

const claims = (userId: string) =>
  `select set_config('request.jwt.claims', '${JSON.stringify({ sub: userId, role: "authenticated" })}', true); set local role authenticated;`;

type Scene = {
  tenant: TestTenant;
  orderId: string;
  rental: string;
  a: string;
  b: string;
  productA: string;
  productB: string;
  /** The pickup's record, and its time. */
  record: string;
  recordAt: string;
  to: Date;
};

/** A vehicle out (1,000 km, no reading taken) and another free (1,000 km). */
async function scene(tenant: TestTenant): Promise<Scene> {
  const [a, b] = await Promise.all([bikes(tenant, 1_000), bikes(tenant, 1_000)]);
  const now = Date.now();
  const to = new Date(now + 47 * HOUR);
  const o = await order(
    tenant,
    [{ product: a.product, unit: a.units[0], from: new Date(now - HOUR), to }],
    { charge: 2_000 },
  );
  expect(await answer(pickUp(tenant.members.staff.db, tenant, o.orderId))).toMatchObject({ ok: true });
  const [record] = inspections(o.orderId);
  return {
    tenant,
    orderId: o.orderId,
    rental: o.rentalIds[0]!,
    a: a.units[0]!,
    b: b.units[0]!,
    productA: a.product,
    productB: b.product,
    record: record!.id,
    recordAt: record!.at,
    to,
  };
}

type Way = "return_early" | "swap, coming back" | "swap, going out" | "correct_check";
const WAYS: Way[] = ["return_early", "swap, coming back", "swap, going out", "correct_check"];
const unitOf = (way: Way, s: Scene) => (way === "swap, going out" ? s.b : s.a);
const sourceOf = (way: Way) =>
  way === "return_early" || way === "swap, coming back" ? "check_in" : "check_out";

const swapSql = (s: Scene, more: Record<string, unknown>, note = "") => {
  const at = new Date(moment("0 seconds"));
  const request = JSON.stringify({
    unit_id: s.b,
    was_unit_id: s.a,
    at: at.toISOString(),
    charge: swapCharge(s.productB, s.productA, at, s.to, 1_000, 1_000),
    ...more,
  });
  return `select platform.swap_rental_unit('${s.tenant.id}', '${s.orderId}', '${s.rental}', '${request}'::jsonb) /* ${note} */;`;
};
const earlySql = (s: Scene, more: Record<string, unknown>, note = "") => {
  const at = new Date(moment("0 seconds"));
  const request = JSON.stringify({
    returned_at: at.toISOString(),
    charge: earlyCharge(s.productA, at, s.to, 500),
    ...more,
  });
  return `select platform.return_early('${s.tenant.id}', '${s.orderId}', '${s.rental}', '${request}'::jsonb) /* ${note} */;`;
};
const correctSql = (s: Scene, request: Record<string, unknown>, note = "", record = s.record) =>
  `select platform.correct_check('${s.tenant.id}', '${s.orderId}', '${record}', '${JSON.stringify(request)}'::jsonb) /* ${note} */;`;

const callSql = (way: Way, s: Scene, value: number, note = "") =>
  way === "return_early"
    ? earlySql(s, { check_in: km(value) }, note)
    : way === "correct_check"
      ? correctSql(s, km(value), note)
      : swapSql(s, { [way === "swap, going out" ? "check_out" : "check_in"]: km(value) }, note);

const recorded = (s: Scene, unit: string, value: number, note = "") =>
  `select platform.record_odometer('${s.tenant.id}', '${unit}', ${value}) /* ${note} */;`;

/** A statement in a transaction of its own, then `after`, in the background. */
const session = (who: string, statement: string, after = "") =>
  sqlBackground(["begin;", who, statement, "reset role;", after, "commit;"].join("\n"));
/** The manager may do all four (the two price writers as the server, by asStackCaller()). */
const manager = (s: Scene) => claims(s.tenant.members.manager.id);
const mechanic = (s: Scene) => claims(s.tenant.members.mechanic.id);

const said = (out: string) =>
  JSON.parse(
    out
      .split("\n")
      .filter((line) => line.startsWith("{") && line.includes('"ok": '))
      .pop()!,
  ) as Record<string, unknown>;

const mark = (what: string) => `ck3-${what}-${tag}-${++counter}`;

describe.each(WAYS)("a typed reading against %s of the same vehicle, each outcome forced", (way) => {
  /** The call waits for the unit's lock while a reading dated before it is saved. */
  async function readingFirst(typed: number, value: number) {
    const s = await scene(shop);
    const unit = unitOf(way, s);
    const gate = await closedGate();
    const marker = mark("unit-lock");
    const holder = sqlBackground(
      [
        "begin;",
        `select platform_private.lock_units(array['${unit}']::uuid[]);`,
        gate.wait(marker),
        "commit;",
      ].join("\n"),
    );
    await holding(marker, holder);
    // Dated no later than the call: the record's own time, or before "at".
    const readAt = way === "correct_check" ? s.recordAt : moment("0 seconds");
    const waiting = mark("waiting");
    const over = session(manager(s), callSql(way, s, value, waiting));
    await seenWaitingForLock(waiting);
    mechanicReads(shop, unit, typed, readAt);
    await stillHolding(marker);
    await gate.open();
    expect((await holder).failed).toBe("");
    const done = await over;
    expect(done.failed).toBe("");
    return { s, unit, got: said(done.out) };
  }

  it("the reading commits first: a lower check is asked about, with nothing written", async () => {
    const { s, unit, got } = await readingFirst(1_500, 1_400);
    expect(got).toEqual({
      ok: false,
      reason: "lower_reading",
      ...(way.startsWith("swap") ? { check: way === "swap, going out" ? "check_out" : "check_in" } : {}),
      rental_id: s.rental,
      unit_id: unit,
      current: 1_500,
    });
    expect(briefs(s.orderId)).toEqual(["out/pickup, no reading, -, no fuel, -, live"]);
    expect(log(unit)).toEqual(["1000 first", "1500 manual"]);
  });

  it("the reading commits first: a higher check moves the vehicle on", async () => {
    const { unit, got } = await readingFirst(1_500, 1_600);
    expect(got).toMatchObject({ ok: true });
    expect(log(unit)).toEqual(["1000 first", "1500 manual", `1600 ${sourceOf(way)}`]);
  });

  it("the reading holds the vehicle's row, not committed: try_again at once, nothing written; sent again, it goes through", async () => {
    const s = await scene(shop);
    const unit = unitOf(way, s);
    const before = everything(shop, s.orderId, [s.a, s.b]);
    const gate = await closedGate();
    const marker = mark("row");
    const reading = session(mechanic(s), recorded(s, unit, 1_500), gate.wait(marker));
    await holding(marker, reading);
    const began = Date.now();
    const refused = await session(manager(s), callSql(way, s, 1_600));
    const took = Date.now() - began;
    expect(refused.failed).toBe("");
    expect(said(refused.out)).toEqual({ ok: false, reason: "try_again" });
    // A call that waited gives the same answer only after its 6-second lock timeout.
    expect(took).toBeLessThan(AT_ONCE);
    await stillHolding(marker);
    expect(everything(shop, s.orderId, [s.a, s.b])).toBe(before);
    await gate.open();
    expect((await reading).failed).toBe("");
    const again = await session(manager(s), callSql(way, s, 1_600));
    expect(said(again.out)).toMatchObject({ ok: true });
  });

  it("the call first: the reading waits for the row, then is judged against the check", async () => {
    const s = await scene(shop);
    const unit = unitOf(way, s);
    const gate = await closedGate();
    const marker = mark("over");
    const over = session(manager(s), callSql(way, s, 1_600), gate.wait(marker));
    await holding(marker, over);
    const waiting = mark("reading");
    const reading = session(mechanic(s), recorded(s, unit, 1_500, waiting));
    await seenWaitingForLock(waiting);
    await gate.open();
    const [first, second] = await Promise.all([over, reading]);
    expect(first.failed).toBe("");
    expect(said(first.out)).toMatchObject({ ok: true });
    expect(second.failed).toBe("");
    expect(said(second.out)).toEqual({ ok: false, reason: "lower_reading", current: 1_600 });
    expect(log(unit)).toEqual(["1000 first", `1600 ${sourceOf(way)}`]);
  });
});

describe("the vehicle's row held by a reading, and a call that writes none of it", () => {
  it.each<[string, (s: Scene) => string]>([
    ["return_early() without the key", (s) => earlySql(s, {})],
    ["return_early() with no reading", (s) => earlySql(s, { check_in: { no_reading_reason: "Dead" } })],
    ["a swap without the keys", (s) => swapSql(s, {})],
    ["a swap with the other vehicle's reading only", (s) => swapSql(s, { check_out: km(1_100) })],
  ])("%s goes through at once, as before", async (_what, call) => {
    const s = await scene(shop);
    const gate = await closedGate();
    const marker = mark("row");
    const reading = session(mechanic(s), recorded(s, s.a, 1_500), gate.wait(marker));
    await holding(marker, reading);
    const began = Date.now();
    const done = await session(manager(s), call(s));
    expect(done.failed).toBe("");
    expect(said(done.out)).toMatchObject({ ok: true });
    expect(Date.now() - began).toBeLessThan(AT_ONCE);
    await stillHolding(marker);
    await gate.open();
    expect((await reading).failed).toBe("");
  });

  it("a swap that sends the old vehicle into repair stays unit_busy, with its reading or without", async () => {
    const s = await scene(shop);
    const before = everything(shop, s.orderId, [s.a, s.b]);
    const gate = await closedGate();
    const marker = mark("row");
    const reading = session(mechanic(s), recorded(s, s.a, 1_500), gate.wait(marker));
    await holding(marker, reading);
    for (const more of [{}, { check_in: km(1_600) }]) {
      const done = await session(manager(s), swapSql(s, { repair: true, ...more }));
      expect(said(done.out)).toEqual({ ok: false, reason: "unit_busy" });
    }
    await stillHolding(marker);
    expect(everything(shop, s.orderId, [s.a, s.b])).toBe(before);
    await gate.open();
    expect((await reading).failed).toBe("");
  });
});

describe("Correct reading against whatever ends the record it corrects: the order's row decides", () => {
  const undo = (s: Scene, note = "") =>
    `select platform.revert_pickup('${s.tenant.id}', '${s.orderId}', null) /* ${note} */;`;
  /** `first` commits while `second` waits for it. */
  async function oneAfterTheOther(
    first: { who: string; call: string },
    second: { who: string; call: (note: string) => string },
  ) {
    const gate = await closedGate();
    const marker = mark("first");
    const one = session(first.who, first.call, gate.wait(marker));
    await holding(marker, one);
    const waiting = mark("second");
    const two = session(second.who, second.call(waiting));
    await seenWaitingForLock(waiting);
    await gate.open();
    const done = await Promise.all([one, two]);
    for (const d of done) expect(d.failed).toBe("");
    return done.map((d) => said(d.out)) as [Record<string, unknown>, Record<string, unknown>];
  }
  const owner = () => claims(shop.members.owner.id);

  it("two corrections of one record: the second waits, then is check_voided; one live record", async () => {
    const s = await scene(shop);
    const [one, two] = await oneAfterTheOther(
      { who: manager(s), call: correctSql(s, km(1_100)) },
      { who: owner(), call: (n) => correctSql(s, km(1_200), n) },
    );
    expect(one).toMatchObject({ ok: true });
    expect(two).toEqual({ ok: false, reason: "check_voided" });
    expect(briefs(s.orderId)).toEqual([
      "out/pickup, no reading, -, no fuel, -, voided",
      "out/correction, 1100 km, typed 1100 km, no fuel, -, live",
    ]);
    expect(log(s.a)).toEqual(["1000 first", "1100 check_out"]);
  });

  it("Undo pickup first: the correction is check_voided and writes nothing", async () => {
    const s = await scene(shop);
    const [one, two] = await oneAfterTheOther(
      { who: owner(), call: undo(s) },
      { who: manager(s), call: (n) => correctSql(s, km(1_100), n) },
    );
    expect(one).toMatchObject({ ok: true });
    expect(two).toEqual({ ok: false, reason: "check_voided" });
    expect(briefs(s.orderId)).toEqual(["out/pickup, no reading, -, no fuel, -, voided"]);
    expect(log(s.a)).toEqual(["1000 first"]);
  });

  it("the correction first: Undo pickup waits, then voids the correction too", async () => {
    const s = await scene(shop);
    const [one, two] = await oneAfterTheOther(
      { who: manager(s), call: correctSql(s, km(1_100)) },
      { who: owner(), call: (n) => undo(s, n) },
    );
    expect(one).toMatchObject({ ok: true });
    expect(two).toMatchObject({ ok: true });
    expect(inspections(s.orderId).every((i) => i.voided_at !== null)).toBe(true);
  });

  it("a swap first: the correction of the old vehicle's check-out waits, then goes through, and is only logged", async () => {
    const s = await scene(shop);
    const [one, two] = await oneAfterTheOther(
      { who: manager(s), call: swapSql(s, { check_in: km(1_300), check_out: km(1_010) }) },
      { who: owner(), call: (n) => correctSql(s, km(1_100), n) },
    );
    expect(one).toMatchObject({ ok: true });
    expect(two).toMatchObject({ ok: true });
    expect(odometer(s.a)).toBe(1_300);
    expect(log(s.a)).toEqual(["1000 first", "1300 check_in", "1100 check_out"]);
  });
});

/** Each statement in a transaction of its own, all released at the same instant. */
async function sameInstant(calls: { who: string; sql: string }[]) {
  const gate = await closedGate();
  const runs = calls.map((call) => {
    const marker = mark("gate");
    return {
      marker,
      run: sqlBackground(["begin;", gate.wait(marker), call.who, call.sql, "commit;"].join("\n")),
    };
  });
  await Promise.all(runs.map(({ marker, run }) => holding(marker, run)));
  await gate.open();
  return Promise.all(runs.map(({ run }) => run));
}

it(
  `a swap with both readings, a reading typed on each vehicle, a correction and Undo pickup, released at one instant: each finishes or is refused by a word of its own, one live record a hand-over, no deadlock (${ROUNDS} rounds, three shops)`,
  async () => {
    const before = deadlocks();
    const outcomes = new Map<string, number>();
    const allowed: Record<string, string[]> = {
      swap: ["ok", "try_again", "lower_reading", "not_out", "not_booked"],
      "reading A": ["ok", "lower_reading"],
      "reading B": ["ok", "lower_reading"],
      correct: ["ok", "try_again", "lower_reading", "check_voided"],
      undo: ["ok", "try_again", "not_out"],
    };
    for (let round = 0; round < ROUNDS; round++) {
      const scenes = await Promise.all([shop, newYork, saigon].map(scene));
      const calls = scenes.flatMap((s) => {
        const of = s.tenant.members;
        return [
          { name: "swap", who: claims(of.manager.id), sql: swapSql(s, { check_in: km(1_300), check_out: km(1_010) }) },
          { name: "reading A", who: claims(of.mechanic.id), sql: recorded(s, s.a, 1_200) },
          { name: "reading B", who: claims(of.mechanic.id), sql: recorded(s, s.b, 1_005) },
          { name: "correct", who: claims(of.owner.id), sql: correctSql(s, km(1_100)) },
          // Every second round: an undo ends the others' work often.
          ...(round % 2 === 0
            ? []
            : [
                {
                  name: "undo",
                  who: claims(of.owner.id),
                  sql: `select platform.revert_pickup('${s.tenant.id}', '${s.orderId}', null);`,
                },
              ]),
        ];
      });
      const done = await sameInstant(calls);
      for (const [i, d] of done.entries()) {
        const { name } = calls[i]!;
        expect(d.failed, `round ${round}, ${name}`).toBe("");
        const got = said(d.out);
        const outcome = got.ok ? "ok" : String(got.reason);
        expect(allowed[name], `round ${round}, ${name}: ${outcome}`).toContain(outcome);
        outcomes.set(`${name} ${outcome}`, (outcomes.get(`${name} ${outcome}`) ?? 0) + 1);
      }
      for (const s of scenes) {
        const live = inspections(s.orderId).filter((i) => i.voided_at === null);
        const keys = live.map((i) => `${i.reservation_id} ${i.kind}`);
        expect(new Set(keys).size, `round ${round}`).toBe(keys.length);
      }
    }
    console.log(
      `[checkout-swap-early-races] ${[...outcomes.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([outcome, n]) => `${outcome}: ${n}`)
        .join(", ")}`,
    );
    await new Promise((r) => setTimeout(r, 1_200));
    expect(deadlocks()).toBe(before);
  },
  RACE_TIMEOUT,
);
