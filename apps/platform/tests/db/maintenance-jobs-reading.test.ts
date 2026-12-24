/**
 * Fleet care 5b PR 1: the reading of a job, by close_job() and log_job()
 * (migration 20270101002500_platform_job_functions; issue 337): the plan's
 * table, its longer examples, and the day at the vehicle's place. Split from
 * maintenance-jobs.test.ts for the shards; its shop is its own.
 *
 * The letters (A to Z) are the plan's examples; "fault n" and "point n" the
 * reviews' findings each one answers. Every test has its own vehicle, at a
 * place where it is about midday now, so there is always an earlier and a
 * later "today".
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type Role } from "@/lib/roles";
import { createTenant, deleteTenant, type TestTenant } from "./helpers";
import {
  addModel,
  addPlace,
  asOwner,
  BANGKOK_SHOP,
  builtInTasks,
  dayAt,
  ok,
  reading,
  refused,
  type TaskCode,
} from "./fleet-care";
import {
  ago,
  bike,
  closeJob,
  endOf,
  instant,
  kmOf,
  logJob,
  logOf,
  middayZone,
  no,
  on,
  openJob,
  same,
  setLog,
  unchanged,
  voidedJob,
  voidJob,
  type Entry,
  type Job,
} from "./maintenance-jobs";

let shop: TestTenant;
let model: string;
let tasks: Record<TaskCode, string>;
/** A place of the Bangkok shop where it is about midday. */
let midday: string;
let middayPlace: string;

const db = (role: Role) => shop.members[role].db;
const newBike = (km = 13_000) =>
  bike(shop, model, km, { location_id: middayPlace });
const oil = () => [{ task_id: tasks.oil }];
/** An open job of a new vehicle, by the mechanic unless told otherwise. */
async function opened(job: Job = {}, km = 13_000, role: Role = "mechanic") {
  const unit = await newBike(km);
  const made = await ok(
    openJob(db(role), shop.id, { unit_id: unit, tasks: oil(), ...job }),
  );
  return {
    unit,
    job: made.job_id as string,
    at: made.updated_at as string,
    hold: made.hold as {
      block_id: string;
      from: string;
      until: string | null;
    } | null,
  };
}
const closing = (o: { job: string; at: string }, more: Job = {}) => ({
  id: o.job,
  expected_updated_at: o.at,
  odometer_km: 13_050,
  ...more,
});

beforeAll(async () => {
  shop = await createTenant("jobs-read-th", BANGKOK_SHOP);
  tasks = await builtInTasks(shop);
  model = await addModel(shop);
  midday = middayZone();
  middayPlace = await addPlace(shop, midday);
}, 180_000);

afterAll(async () => {
  await deleteTenant(shop);
}, 120_000);

describe("the reading: the plan's table, today being the 22nd there", () => {
  /** What is written: when, and what the vehicle shows after. */
  type Written = {
    at: "now" | "end" | { before: number };
    bike: number;
    correction?: boolean;
  };
  type Line = {
    n: number | string;
    what: string;
    /** Days from today. */
    day: number;
    log: (z: string, job: string) => Entry[];
    typed: number;
    asks?: {
      reason?: string;
      answers: string[];
      fromVoid?: boolean;
      earlier: number | null;
      later: number | null;
    };
    /** By the answer given; "" is a call with none. */
    then: Record<string, Written>;
  };
  const d20 = (z: string) => on(z, -2, "10:00");
  const evening = (z: string) => on(z, -1, "18:00");
  const LINES: Line[] = [
    {
      n: 1,
      what: "today, above the vehicle's reading",
      day: 0,
      log: () => [{ km: 13_120, at: ago("3 hours") }],
      typed: 13_150,
      then: { "": { at: "now", bike: 13_150 } },
    },
    {
      n: 2,
      what: "today, between yesterday's and today's (K)",
      day: 0,
      log: (z) => [
        { km: 13_000, at: d20(z) },
        { km: 13_120, at: ago("1 hour") },
      ],
      typed: 13_050,
      asks: {
        answers: ["earlier_today", "odometer_wrong"],
        earlier: 13_000,
        later: 13_120,
      },
      then: {
        earlier_today: { at: { before: 13_120 }, bike: 13_120 },
        odometer_wrong: { at: "now", bike: 13_050, correction: true },
      },
    },
    {
      n: 3,
      what: "today, far below both",
      day: 0,
      log: (z) => [
        { km: 13_000, at: d20(z) },
        { km: 13_120, at: ago("1 hour") },
      ],
      typed: 1_305,
      asks: {
        answers: ["log_only", "odometer_wrong"],
        earlier: 13_000,
        later: 13_120,
      },
      then: {
        log_only: { at: { before: 13_120 }, bike: 13_120 },
        odometer_wrong: { at: "now", bike: 1_305, correction: true },
      },
    },
    {
      n: 4,
      what: "today, below a reading of an earlier day (F)",
      day: 0,
      log: (z) => [{ km: 13_400, at: d20(z) }],
      typed: 13_040,
      asks: { answers: ["odometer_wrong"], earlier: 13_400, later: null },
      then: { odometer_wrong: { at: "now", bike: 13_040, correction: true } },
    },
    {
      n: 5,
      what: "yesterday, nothing after it (G)",
      day: -1,
      log: (z) => [{ km: 12_900, at: d20(z) }],
      typed: 13_050,
      then: { "": { at: "end", bike: 13_050 } },
    },
    {
      n: 6,
      what: "yesterday, below a reading of the day before, nothing after",
      day: -1,
      log: (z) => [{ km: 13_400, at: d20(z) }],
      typed: 13_040,
      asks: { answers: ["odometer_wrong"], earlier: 13_400, later: null },
      then: { odometer_wrong: { at: "end", bike: 13_040, correction: true } },
    },
    {
      n: 7,
      what: "yesterday, below that evening's reading (G)",
      day: -1,
      log: (z) => [
        { km: 13_000, at: d20(z) },
        { km: 13_090, at: evening(z) },
      ],
      typed: 13_050,
      then: { "": { at: { before: 13_090 }, bike: 13_090 } },
    },
    {
      n: 8,
      what: "yesterday, far below both",
      day: -1,
      log: (z) => [
        { km: 13_000, at: d20(z) },
        { km: 13_090, at: evening(z) },
      ],
      typed: 1_305,
      asks: { answers: ["log_only"], earlier: 13_000, later: 13_090 },
      then: { log_only: { at: { before: 13_090 }, bike: 13_090 } },
    },
    {
      n: 9,
      what: "yesterday, between the day before's and today's (G)",
      day: -1,
      log: (z) => [
        { km: 13_000, at: d20(z) },
        { km: 13_120, at: ago("1 hour") },
      ],
      typed: 13_050,
      then: { "": { at: "end", bike: 13_120 } },
    },
    {
      n: 10,
      what: "yesterday, far below the day before's (J)",
      day: -1,
      log: (z) => [
        { km: 13_000, at: d20(z) },
        { km: 13_120, at: ago("1 hour") },
      ],
      typed: 1_305,
      asks: { answers: ["log_only"], earlier: 13_000, later: 13_120 },
      then: { log_only: { at: "end", bike: 13_120 } },
    },
    {
      n: 11,
      what: "yesterday, above the vehicle's reading (G)",
      day: -1,
      log: (z) => [
        { km: 13_000, at: d20(z) },
        { km: 13_120, at: ago("1 hour") },
      ],
      typed: 13_500,
      asks: {
        reason: "above_odometer",
        answers: ["log_only"],
        earlier: 13_000,
        later: 13_120,
      },
      then: { log_only: { at: "end", bike: 13_120 } },
    },
    {
      n: 12,
      what: "yesterday, above this morning's reading but not above the vehicle's (Q, fault 1)",
      day: -1,
      log: (z) => [
        { km: 13_000, at: d20(z) },
        { km: 13_120, at: ago("3 hours") },
        { km: 13_520, at: ago("2 hours") },
      ],
      typed: 13_500,
      asks: {
        reason: "above_later_reading",
        answers: ["log_only"],
        earlier: 13_000,
        later: 13_120,
      },
      then: { log_only: { at: "end", bike: 13_520 } },
    },
    {
      n: 13,
      what: "yesterday, the latest a voided job's of that day (R, fault 2)",
      day: -1,
      log: (z, job) => [
        { km: 13_000, at: d20(z) },
        { km: 13_500, at: endOf(z, -1), job },
      ],
      typed: 13_050,
      asks: {
        answers: ["odometer_wrong", "log_only"],
        fromVoid: true,
        earlier: 13_000,
        later: 13_500,
      },
      then: {
        odometer_wrong: { at: "end", bike: 13_050, correction: true },
        log_only: { at: { before: 13_500 }, bike: 13_500 },
      },
    },
    {
      n: 14,
      what: "yesterday, the latest a voided job's of today (R, fault 2)",
      day: -1,
      log: (z, job) => [
        { km: 13_000, at: d20(z) },
        { km: 13_500, at: ago("1 hour"), job },
      ],
      typed: 13_050,
      asks: {
        answers: ["log_only"],
        fromVoid: true,
        earlier: 13_000,
        later: 13_500,
      },
      then: { log_only: { at: "end", bike: 13_500 } },
    },
    {
      n: 15,
      what: "before the first reading, below it",
      day: -12,
      log: (z) => [{ km: 13_000, at: d20(z) }],
      typed: 12_500,
      then: { "": { at: "end", bike: 13_000 } },
    },
    {
      n: 16,
      what: "before a first reading of 0 (Q, fault 1)",
      day: -12,
      log: (z) => [
        { km: 0, at: d20(z) },
        { km: 13_000, at: ago("1 hour") },
      ],
      typed: 12_500,
      asks: {
        reason: "above_later_reading",
        answers: ["log_only"],
        earlier: null,
        later: 0,
      },
      then: { log_only: { at: "end", bike: 13_000 } },
    },
    {
      n: 18,
      what: "point 1: yesterday, a true evening reading before a voided job's latest",
      day: -1,
      log: (z, job) => [
        { km: 13_000, at: d20(z) },
        { km: 13_060, at: evening(z) },
        { km: 13_500, at: endOf(z, -1), job },
      ],
      typed: 13_050,
      asks: {
        answers: ["log_only"],
        fromVoid: true,
        earlier: 13_000,
        later: 13_060,
      },
      then: { log_only: { at: { before: 13_060 }, bike: 13_500 } },
    },
    {
      n: "13 today",
      what: "today, the latest a voided job's of today: both answers, the correction first",
      day: 0,
      log: (z, job) => [
        { km: 13_000, at: d20(z) },
        { km: 13_500, at: ago("1 hour"), job },
      ],
      typed: 13_050,
      asks: {
        answers: ["odometer_wrong", "log_only"],
        fromVoid: true,
        earlier: 13_000,
        later: 13_500,
      },
      then: {
        odometer_wrong: { at: "now", bike: 13_050, correction: true },
        log_only: { at: { before: 13_500 }, bike: 13_500 },
      },
    },
    {
      n: "18 today",
      what: "today, a true reading between and a voided job's latest: the ordinary question",
      day: 0,
      log: (z, job) => [
        { km: 13_000, at: d20(z) },
        { km: 13_060, at: ago("2 hours") },
        { km: 13_500, at: ago("1 hour"), job },
      ],
      typed: 13_050,
      asks: {
        answers: ["earlier_today", "odometer_wrong"],
        fromVoid: true,
        earlier: 13_000,
        later: 13_060,
      },
      then: {
        earlier_today: { at: { before: 13_060 }, bike: 13_500 },
        odometer_wrong: { at: "now", bike: 13_050, correction: true },
      },
    },
  ];

  const scene = async (line: Line) => {
    const unit = await newBike();
    setLog(shop.id, unit, line.log(midday, voidedJob(shop, unit)));
    return unit;
  };
  const sent = (unit: string, line: Line, lowerAnswer?: string): Job => ({
    unit_id: unit,
    tasks: oil(),
    odometer_km: line.typed,
    // Today is the default.
    ...(line.day === 0 ? {} : { done_on: dayAt(midday, line.day) }),
    ...(lowerAnswer ? { lower_answer: lowerAnswer } : {}),
  });

  it.each(LINES.map((l) => [l.n, l.what, l] as const))(
    "line %s: %s",
    async (_n, _what, line) => {
      const unit = await scene(line);
      if (line.asks) {
        const was = logOf(unit);
        const latest = was.at(-1)!;
        const kmAt = (km: number | null) =>
          km === null ? null : was.find((r) => r.km === km)!;
        // Unanswered, and with every answer that is not offered.
        const others = ["earlier_today", "log_only", "odometer_wrong"].filter(
          (x) => !line.asks!.answers.includes(x),
        );
        await unchanged(shop.id, async () => {
          for (const given of [undefined, ...others]) {
            const a = await no(
              logJob(db("staff"), shop.id, sent(unit, line, given)),
              line.asks!.reason ?? "lower_reading",
            );
            expect(Object.keys(a).sort()).toEqual([
              "answers",
              "current",
              "current_at",
              "current_from_void",
              "earlier",
              "later",
              "ok",
              "reason",
            ]);
            expect(a).toMatchObject({
              answers: line.asks!.answers,
              current: latest.km,
              current_from_void: line.asks!.fromVoid ?? false,
            });
            expect(same(a.current_at)).toBe(latest.at);
            for (const side of ["earlier", "later"] as const) {
              const row = kmAt(line.asks![side]);
              const got = a[side] as { km: number; at: string } | null;
              expect([side, got && { km: got.km, at: same(got.at) }]).toEqual([
                side,
                row && { km: row.km, at: row.at },
              ]);
            }
          }
        });
      }
      for (const [given, want] of Object.entries(line.then)) {
        const mine = given === "" ? unit : await scene(line);
        const was = logOf(mine);
        const from = instant("clock_timestamp()");
        const a = await ok(
          logJob(
            db("staff"),
            shop.id,
            sent(mine, line, given === "" ? undefined : given),
          ),
        );
        const written = logOf(mine).at(-1)!;
        expect(written).toMatchObject({
          km: line.typed,
          source: "service",
          job_id: a.job_id,
          is_correction: want.correction ?? false,
          live: true,
        });
        if (want.at === "now") {
          expect(written.at >= from).toBe(true);
          expect(written.at <= instant("clock_timestamp()")).toBe(true);
        } else if (want.at === "end") {
          expect(written.at).toBe(instant(endOf(midday, line.day)));
        } else {
          const { before } = want.at;
          const next = was.find((r) => r.km === before)!;
          expect(written.at).toBe(
            instant(`'${next.at}'::timestamptz - interval '1 microsecond'`),
          );
        }
        const start = was.at(-1)!.km;
        expect(kmOf(mine)).toBe(want.bike);
        expect(a).toMatchObject({
          repeat: false,
          status: "done",
          done_on: dayAt(midday, line.day),
          odometer_km: line.typed,
          current_odometer_km: want.bike,
          moved: want.bike !== start,
        });
        // A correction takes the higher ones out; anything else none.
        expect(
          logOf(mine)
            .filter((r) => !r.live)
            .map((r) => r.km),
        ).toEqual(
          want.correction
            ? was.filter((r) => r.km > line.typed).map((r) => r.km)
            : [],
        );
      }
    },
    60_000,
  );

  it("line 17: a day that has not come: date_in_future (P0001)", async () => {
    const unit = await newBike();
    const job = await opened();
    await unchanged(shop.id, async () => {
      const tomorrow = dayAt(midday, 1);
      await refused(
        logJob(db("staff"), shop.id, {
          unit_id: unit,
          tasks: oil(),
          odometer_km: 13_050,
          done_on: tomorrow,
        }),
        "date_in_future",
        "P0001",
      );
      await refused(
        closeJob(db("staff"), shop.id, closing(job, { done_on: tomorrow })),
        "date_in_future",
        "P0001",
      );
    });
  });

  it.each([2, 4, 9, 11, 13])(
    "close_job() asks and writes the same (line %s)",
    async (n) => {
      const line = LINES.find((l) => l.n === n)!;
      const unit = await scene(line);
      const made = await ok(
        openJob(db("staff"), shop.id, { unit_id: unit, tasks: oil() }),
      );
      const rest = sent(unit, line);
      delete rest.unit_id;
      delete rest.tasks;
      const call = (more: Job = {}) =>
        closeJob(db("staff"), shop.id, {
          id: made.job_id,
          expected_updated_at: made.updated_at,
          ...rest,
          ...more,
        });
      if (line.asks)
        await unchanged(shop.id, async () =>
          expect(
            await no(call(), line.asks!.reason ?? "lower_reading"),
          ).toMatchObject({ answers: line.asks!.answers }),
        );
      const [given] = Object.keys(line.then);
      if (given === undefined) return;
      const a = await ok(call(given === "" ? {} : { lower_answer: given }));
      expect(a.current_odometer_km).toBe(line.then[given]!.bike);
      expect(kmOf(unit)).toBe(line.then[given]!.bike);
    },
  );

  it("an answer no question asked for is no trouble: the job saves as it would without it", async () => {
    const unit = await newBike();
    const a = await ok(
      logJob(db("staff"), shop.id, {
        unit_id: unit,
        tasks: oil(),
        odometer_km: 13_050,
        lower_answer: "odometer_wrong",
      }),
    );
    expect(a.current_odometer_km).toBe(13_050);
    expect(logOf(unit).at(-1)!.is_correction).toBe(false);
  });

  it("a voided job's reading that is not the latest is skipped", async () => {
    const unit = await newBike();
    const job = voidedJob(shop, unit);
    setLog(shop.id, unit, [
      { km: 13_000, at: d20(midday) },
      { km: 13_500, at: on(midday, -1, "09:00"), job },
      { km: 13_120, at: ago("1 hour") },
    ]);
    asOwner(
      `begin; set local session_replication_role = replica; update platform.units set current_odometer_km = 13120 where id = '${unit}'; commit;`,
    );
    await ok(
      logJob(db("staff"), shop.id, {
        unit_id: unit,
        tasks: oil(),
        odometer_km: 13_050,
        done_on: dayAt(midday, -1),
      }),
    );
    expect(logOf(unit).at(-1)!.at).toBe(instant(endOf(midday, -1)));
  });
});

describe("the reading: the plan's longer examples", () => {
  const log = (unit: string, km: number, day: number, more: Job = {}) =>
    logJob(db("staff"), shop.id, {
      unit_id: unit,
      tasks: oil(),
      odometer_km: km,
      done_on: dayAt(midday, day),
      ...more,
    });
  const d20 = () => on(midday, -2, "10:00");

  it("two readings at one instant: the one written last is the one before the job, and the vehicle's latest", async () => {
    const [before, latest] = [await newBike(), await newBike()];
    setLog(shop.id, before, [
      { km: 13_000, at: d20() },
      { km: 13_050, at: d20() },
      { km: 13_120, at: ago("1 hour") },
    ]);
    const yesterday = {
      tasks: oil(),
      odometer_km: 13_020,
      done_on: dayAt(midday, -1),
    };
    expect(
      await no(
        logJob(db("staff"), shop.id, { unit_id: before, ...yesterday }),
        "lower_reading",
      ),
    ).toMatchObject({ answers: ["log_only"], earlier: { km: 13_050 } });
    // The voided one was written first: it is not the latest, so it is skipped.
    setLog(shop.id, latest, [
      { km: 13_000, at: d20() },
      { km: 13_500, at: endOf(midday, -1), job: voidedJob(shop, latest) },
      { km: 13_050, at: endOf(midday, -1) },
    ]);
    await ok(logJob(db("staff"), shop.id, { unit_id: latest, ...yesterday }));
    expect(kmOf(latest)).toBe(13_050);
  });

  it("Q (fault 1): a vehicle added without its km: an old job is asked about, and saved with the yes; the vehicle's own reading stays 0 until one is typed", async () => {
    const unit = await newBike(0);
    setLog(shop.id, unit, [{ km: 0, at: d20() }]);
    expect(await no(log(unit, 12_500, -12), "above_odometer")).toMatchObject({
      current: 0,
      answers: ["log_only"],
    });
    await ok(log(unit, 12_500, -12, { lower_answer: "log_only" }));
    expect(kmOf(unit)).toBe(0);
    await reading(shop.id, unit, 13_000);
    await no(log(unit, 12_500, -12), "above_later_reading");
    await ok(log(unit, 12_500, -12, { lower_answer: "log_only" }));
  });

  it("Q (fault 1): 1,306 confirmed by mistake and put right to 13,120: an older job at 12,900 asks and saves", async () => {
    const unit = await newBike();
    setLog(shop.id, unit, [
      { km: 13_000, at: on(midday, -5, "10:00") },
      { km: 1_306, at: on(midday, -2, "10:00") },
      { km: 13_120, at: on(midday, -2, "11:00") },
    ]);
    // As the correction left it: the higher one superseded.
    asOwner(`
      begin; set local session_replication_role = replica;
      update platform.odometer_readings r set superseded_by = (
        select x.id from platform.odometer_readings x where x.unit_id = r.unit_id and x.km = 1306)
      where r.unit_id = '${unit}' and r.km = 13000;
      commit;`);
    await no(log(unit, 12_900, -6), "above_later_reading");
    await ok(log(unit, 12_900, -6, { lower_answer: "log_only" }));
    expect(kmOf(unit)).toBe(13_120);
  });

  it("Q (fault 1): after a log_only of 1,305 for the 10th, the 9th at 12,500 asks and saves", async () => {
    const unit = await newBike();
    setLog(shop.id, unit, [
      { km: 12_000, at: on(midday, -20, "10:00") },
      { km: 13_000, at: d20() },
    ]);
    await no(log(unit, 1_305, -12), "lower_reading");
    await ok(log(unit, 1_305, -12, { lower_answer: "log_only" }));
    await no(log(unit, 12_500, -13), "above_later_reading");
    await ok(log(unit, 12_500, -13, { lower_answer: "log_only" }));
    expect(kmOf(unit)).toBe(13_000);
  });

  it("R (fault 2): typed 13,500, voided, logged again at 13,050: odometer_wrong makes the vehicle 13,050", async () => {
    const unit = await newBike();
    setLog(shop.id, unit, [{ km: 13_000, at: d20() }]);
    const wrong = await ok(log(unit, 13_500, -1));
    expect(wrong.current_odometer_km).toBe(13_500);
    await ok(voidJob(db("manager"), shop.id, wrong.job_id as string));
    expect(kmOf(unit)).toBe(13_500);
    expect(await no(log(unit, 13_050, -1), "lower_reading")).toMatchObject({
      current_from_void: true,
      answers: ["odometer_wrong", "log_only"],
    });
    await ok(log(unit, 13_050, -1, { lower_answer: "odometer_wrong" }));
    expect(kmOf(unit)).toBe(13_050);
  });

  it("R (fault 2, point 1): line 14's and line 18's way out: the right km saved first as a correction, then the job saves with no question", async () => {
    for (const evening of [false, true]) {
      const unit = await newBike();
      const job = voidedJob(shop, unit);
      setLog(shop.id, unit, [
        { km: 13_000, at: d20() },
        ...(evening
          ? [
              { km: 13_060, at: on(midday, -1, "18:00") },
              { km: 13_500, at: endOf(midday, -1), job },
            ]
          : [{ km: 13_500, at: ago("1 hour"), job }]),
      ]);
      await no(log(unit, 13_050, -1), "lower_reading");
      await reading(shop.id, unit, 13_060, { confirm: true });
      await ok(log(unit, 13_050, -1));
      expect(kmOf(unit)).toBe(13_060);
      expect(
        logOf(unit)
          .filter((r) => r.live)
          .map((r) => r.km),
      ).toEqual(
        evening ? [13_000, 13_060, 13_060, 13_050] : [13_000, 13_060, 13_050],
      );
    }
  });

  it("W (fault 8): 13,120, 13,050, 13,080 and 13,060 for one past day: the second and third just before the first, the fourth asks", async () => {
    const unit = await newBike();
    setLog(shop.id, unit, [{ km: 13_000, at: d20() }]);
    expect((await ok(log(unit, 13_120, -1))).moved).toBe(true);
    expect((await ok(log(unit, 13_050, -1))).moved).toBe(false);
    expect((await ok(log(unit, 13_080, -1))).moved).toBe(false);
    // Before the 13,080 just written, and after the 13,050 at the same instant.
    expect(
      await no(log(unit, 13_060, -1), "above_later_reading"),
    ).toMatchObject({
      answers: ["log_only"],
      earlier: { km: 13_000 },
      later: { km: 13_050 },
    });
    await ok(log(unit, 13_060, -1, { lower_answer: "log_only" }));
    expect(kmOf(unit)).toBe(13_120);
  });

  it("a speedometer that was replaced: 30,000, then 50 confirmed: last week's 29,900 is asked about, and saved with the yes; the vehicle stays at 50", async () => {
    const unit = await newBike(30_000);
    setLog(shop.id, unit, [{ km: 30_000, at: on(midday, -3, "10:00") }]);
    await reading(shop.id, unit, 50, { confirm: true });
    await unchanged(shop.id, async () =>
      expect(await no(log(unit, 29_900, -7), "above_odometer")).toMatchObject({
        current: 50,
        answers: ["log_only"],
      }),
    );
    // The other answers are not open: it asks again.
    for (const answer of ["odometer_wrong", "earlier_today"])
      await no(log(unit, 29_900, -7, { lower_answer: answer }), "above_odometer");
    const saved = await ok(log(unit, 29_900, -7, { lower_answer: "log_only" }));
    expect(saved).toMatchObject({ moved: false, current_odometer_km: 50 });
    expect(kmOf(unit)).toBe(50);
    expect(logOf(unit).filter((r) => r.live).map((r) => r.km)).toEqual([50, 29_900]);
    // And the biggest number there is.
    await ok(log(unit, 99_999_999.9, -7, { lower_answer: "log_only" }));
    expect(kmOf(unit)).toBe(50);
  });
});

describe("the day at the vehicle's place", () => {
  const PLACES = ["Pacific/Kiritimati", "Pacific/Pago_Pago"] as const;

  it("two places 25 hours apart: each one's today is taken and its tomorrow refused, by its own clock", async () => {
    for (const zone of PLACES) {
      const unit = await bike(shop, model, 13_000, {
        location_id: await addPlace(shop, zone),
      });
      const log = (day: number, km: number) =>
        logJob(db("staff"), shop.id, {
          unit_id: unit,
          tasks: oil(),
          odometer_km: km,
          done_on: dayAt(zone, day),
        });
      await refused(log(1, 13_010), "date_in_future", "P0001");
      expect((await ok(log(0, 13_010))).moved).toBe(true);
      const today = await ok(
        logJob(db("staff"), shop.id, {
          unit_id: unit,
          tasks: oil(),
          odometer_km: 13_020,
        }),
      );
      expect(today.done_on).toBe(dayAt(zone));
    }
    // The two days are never the same: the test means what it says.
    expect(dayAt(PLACES[0])).not.toBe(dayAt(PLACES[1]));
  });

  const end = (day: string, zone: string) =>
    instant(`platform_private.local_day_end('${day}', '${zone}')`);

  it("local_day_end(): an ordinary day, New York's two clock changes, and Havana, whose midnight comes twice", () => {
    expect(end("2026-12-21", "Asia/Bangkok")).toBe(
      "2026-12-21T16:59:59.999999Z",
    );
    // 8 March 2026 has 23 hours there, 1 November 25.
    expect(end("2026-03-07", "America/New_York")).toBe(
      "2026-03-08T04:59:59.999999Z",
    );
    expect(end("2026-03-08", "America/New_York")).toBe(
      "2026-03-09T03:59:59.999999Z",
    );
    expect(end("2026-10-31", "America/New_York")).toBe(
      "2026-11-01T03:59:59.999999Z",
    );
    expect(end("2026-11-01", "America/New_York")).toBe(
      "2026-11-02T04:59:59.999999Z",
    );
    // At 1:00 on 2 November 2025 Havana went back to 0:00: the day before
    // ended at the FIRST midnight, 04:00 UTC. (A past year on purpose: the
    // zone data of 2026 has no such change there.)
    expect(end("2025-11-01", "America/Havana")).toBe(
      "2025-11-02T03:59:59.999999Z",
    );
    // Nuuk's day before its change in March has no 23:59:59: the midnight
    // itself is the earlier of the two there.
    expect(end("2026-03-28", "America/Nuuk")).toBe(
      "2026-03-29T00:59:59.999999Z",
    );
    // At 0:00 on 8 March it goes on to 1:00: there is no midnight.
    expect(end("2026-03-07", "America/Havana")).toBe(
      "2026-03-08T04:59:59.999999Z",
    );
  });

  it("a job of 1 November 2025 in Havana is logged at that instant", async () => {
    const unit = await bike(shop, model, 0, {
      location_id: await addPlace(shop, "America/Havana"),
    });
    setLog(shop.id, unit, [{ km: 100, at: "'2025-10-01T00:00:00Z'" }]);
    await ok(
      logJob(db("staff"), shop.id, {
        unit_id: unit,
        tasks: oil(),
        odometer_km: 200,
        done_on: "2025-11-01",
      }),
    );
    expect(logOf(unit).at(-1)!.at).toBe("2025-11-02T03:59:59.999999Z");
  });
});
