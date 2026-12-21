import { describe, expect, it } from "vitest";
import {
  SERVICE_STATE_CASES,
  type ServiceStateCase,
} from "./service-state.cases";
import { serviceState, type ServiceSchedule } from "./service-state";

function scheduleOf(c: ServiceStateCase): ServiceSchedule {
  return {
    everyKm: c.schedule.every_km,
    everyDays: c.schedule.every_days,
    everyMonths: c.schedule.every_months,
    warnKm: c.schedule.warn_km,
    warnDays: c.schedule.warn_days,
  };
}

function run(c: ServiceStateCase) {
  const result = serviceState(
    scheduleOf(c),
    { on: c.counted_from.on, km: c.counted_from.km },
    c.current_km,
    new Date(c.now),
    c.time_zone,
  );
  // In the cases file's own words, so one list serves this and the SQL read.
  return {
    state: result.state,
    decided_by: result.decidedBy,
    today: result.today,
    due_on: result.dueOn,
    due_km: result.dueKm,
    km_used: result.kmUsed,
    km_left: result.kmLeft,
    days_left: result.daysLeft,
    km_state: result.kmState,
    date_state: result.dateState,
  };
}

const OIL: ServiceSchedule = {
  everyKm: 3000,
  everyDays: 90,
  warnKm: 300,
  warnDays: 7,
};
const FROM = { on: "2035-03-01", km: 10000 };
const NOON = new Date("2035-04-01T05:00:00Z");

describe("serviceState: the shared cases (service-state.cases.ts)", () => {
  it.each(SERVICE_STATE_CASES.map((c) => [c.what, c] as const))(
    "%s",
    (_what, c) => {
      expect(run(c)).toEqual(c.expected);
    },
  );

  it("the cases cover every state, both limits, and a DST zone", () => {
    const states = new Set(SERVICE_STATE_CASES.map((c) => c.expected.state));
    expect([...states].sort()).toEqual(["due", "due_soon", "fine", "overdue"]);
    const decided = new Set(
      SERVICE_STATE_CASES.map((c) => c.expected.decided_by),
    );
    expect([...decided].sort()).toEqual(["both", "date", "km"]);
    expect(
      SERVICE_STATE_CASES.some((c) => c.time_zone === "America/New_York"),
    ).toBe(true);
  });

  it("never gives a negative km used, whatever the reading", () => {
    for (const km of [0, 1, 9999.9, 10000, 10000.1, 13000, 50000]) {
      const result = serviceState(OIL, FROM, km, NOON, "Asia/Bangkok");
      expect(result.kmUsed).toBeGreaterThanOrEqual(0);
      expect(result.kmLeft).toBe(3000 - (result.kmUsed ?? 0));
    }
  });

  it("km come out to one decimal, with no floating-point dust", () => {
    const result = serviceState(OIL, FROM, 12345.7, NOON, "Asia/Bangkok");
    expect(result.kmUsed).toBe(2345.7);
    expect(result.kmLeft).toBe(654.3);
  });

  it("a warning as large as the interval is due soon from the start", () => {
    const result = serviceState(
      { everyKm: 300, warnKm: 300 },
      FROM,
      10000,
      NOON,
      "Asia/Bangkok",
    );
    expect(result.state).toBe("due_soon");
  });

  it("a zero warning is the same as none", () => {
    const zero = serviceState(
      { ...OIL, warnKm: 0, warnDays: 0 },
      FROM,
      12999,
      new Date("2035-05-29T05:00:00Z"),
      "Asia/Bangkok",
    );
    expect(zero.state).toBe("fine");
  });
});

describe("serviceState: refused inputs", () => {
  const bangkok = "Asia/Bangkok";

  it("refuses a schedule with no interval", () => {
    expect(() => serviceState({}, FROM, 10000, NOON, bangkok)).toThrow(
      RangeError,
    );
    expect(() =>
      serviceState({ warnKm: 300, warnDays: 7 }, FROM, 10000, NOON, bangkok),
    ).toThrow(RangeError);
  });

  it("refuses days and months together (at most one)", () => {
    expect(() =>
      serviceState(
        { everyDays: 90, everyMonths: 3 },
        FROM,
        10000,
        NOON,
        bangkok,
      ),
    ).toThrow(RangeError);
  });

  it("refuses an interval of zero, below zero, or not a whole number of days or months", () => {
    for (const schedule of [
      { everyKm: 0 },
      { everyKm: -1 },
      { everyDays: 0 },
      { everyDays: 1.5 },
      { everyMonths: 0 },
      { everyMonths: 2.5 },
    ]) {
      expect(
        () => serviceState(schedule, FROM, 10000, NOON, bangkok),
        JSON.stringify(schedule),
      ).toThrow(RangeError);
    }
  });

  it("refuses a negative warning, or a warning in days that is not a whole number", () => {
    expect(() =>
      serviceState({ ...OIL, warnKm: -1 }, FROM, 10000, NOON, bangkok),
    ).toThrow(RangeError);
    expect(() =>
      serviceState({ ...OIL, warnDays: 1.5 }, FROM, 10000, NOON, bangkok),
    ).toThrow(RangeError);
  });

  it("refuses a bad counted-from date, a negative km, a bad now or an unknown time zone", () => {
    for (const on of ["2035-02-30", "1 Mar 2035", "2035-3-1", ""]) {
      expect(
        () => serviceState(OIL, { on, km: 10000 }, 10000, NOON, bangkok),
        on,
      ).toThrow(RangeError);
    }
    expect(() =>
      serviceState(OIL, { on: FROM.on, km: -1 }, 10000, NOON, bangkok),
    ).toThrow(RangeError);
    expect(() => serviceState(OIL, FROM, -1, NOON, bangkok)).toThrow(
      RangeError,
    );
    expect(() => serviceState(OIL, FROM, Number.NaN, NOON, bangkok)).toThrow(
      RangeError,
    );
    expect(() =>
      serviceState(OIL, FROM, 10000, new Date("nope"), bangkok),
    ).toThrow(RangeError);
    expect(() =>
      serviceState(OIL, FROM, 10000, NOON, "Mars/Olympus_Mons"),
    ).toThrow(RangeError);
  });
});
