/**
 * The periods of the reports and what each is compared with (sales plan,
 * section 3). Every day here is a calendar date as text, never an instant:
 * no zone and no clock change can move one.
 */
import { describe, expect, it } from "vitest";
import {
  addDays,
  dayCount,
  isDay,
  resolvePeriod,
  type SalesPeriod,
} from "./sales-period";

const of = (...args: Parameters<typeof resolvePeriod>): SalesPeriod => {
  const period = resolvePeriod(...args);
  if ("problem" in period) throw new Error(period.problem);
  return period;
};
const days = (p: SalesPeriod) => [p.from, p.to, p.compareFrom, p.compareTo];

describe("each choice and what it is compared with", () => {
  it.each([
    ["today", "2026-12-23", "2026-12-23", "2026-12-23", "2026-12-22", "2026-12-22"],
    ["today", "2027-01-01", "2027-01-01", "2027-01-01", "2026-12-31", "2026-12-31"],
    // Wednesday: Monday to Wednesday, and the same weekdays of last week.
    ["week", "2026-12-23", "2026-12-21", "2026-12-23", "2026-12-14", "2026-12-16"],
    // A Monday is a week of one day; a Sunday ends one.
    ["week", "2026-12-21", "2026-12-21", "2026-12-21", "2026-12-14", "2026-12-14"],
    ["week", "2026-12-27", "2026-12-21", "2026-12-27", "2026-12-14", "2026-12-20"],
    // 1 to 23 Dec with 1 to 23 Nov, not the whole of November.
    ["month", "2026-12-23", "2026-12-01", "2026-12-23", "2026-11-01", "2026-11-23"],
    ["month", "2027-01-31", "2027-01-01", "2027-01-31", "2026-12-01", "2026-12-31"],
    // A date the earlier month lacks is cut to its last day.
    ["month", "2027-03-31", "2027-03-01", "2027-03-31", "2027-02-01", "2027-02-28"],
    ["month", "2027-03-29", "2027-03-01", "2027-03-29", "2027-02-01", "2027-02-28"],
    ["month", "2028-03-31", "2028-03-01", "2028-03-31", "2028-02-01", "2028-02-29"],
    ["month", "2026-12-31", "2026-12-01", "2026-12-31", "2026-11-01", "2026-11-30"],
    // 30 April: 1 to 30 March, so 31 March is not in it (the help says so).
    ["month", "2027-04-30", "2027-04-01", "2027-04-30", "2027-03-01", "2027-03-30"],
    ["year", "2026-12-23", "2026-01-01", "2026-12-23", "2025-01-01", "2025-12-23"],
    // 29 February: the year before has none.
    ["year", "2028-02-29", "2028-01-01", "2028-02-29", "2027-01-01", "2027-02-28"],
    ["year", "2028-12-31", "2028-01-01", "2028-12-31", "2027-01-01", "2027-12-31"],
    ["year", "2029-02-28", "2029-01-01", "2029-02-28", "2028-01-01", "2028-02-28"],
  ] as const)("%s on %s", (choice, today, ...expected) => {
    expect(days(of(choice, today))).toEqual(expected);
  });

  it("own dates: the same number of days just before", () => {
    expect(
      days(of("own", "2026-12-23", { from: "2026-12-01", to: "2026-12-10" })),
    ).toEqual(["2026-12-01", "2026-12-10", "2026-11-21", "2026-11-30"]);
    expect(
      days(of("own", "2026-12-23", { from: "2028-02-29", to: "2028-02-29" })),
    ).toEqual(["2028-02-29", "2028-02-29", "2028-02-28", "2028-02-28"]);
  });

  it("own dates: 366 days at most, both ends counted, as the database has it", () => {
    const from = "2028-01-01";
    expect(of("own", "2030-01-01", { from, to: "2028-12-31" }).compareFrom).toBe(
      "2026-12-31",
    );
    expect(resolvePeriod("own", "2030-01-01", { from, to: "2029-01-01" })).toEqual({
      problem: "tooLong",
    });
  });

  it("own dates that are no period are refused and never put right in silence", () => {
    const own = (from?: string, to?: string) =>
      resolvePeriod("own", "2026-12-23", { from, to });
    expect(own()).toEqual({ problem: "missing" });
    expect(own("2026-12-01")).toEqual({ problem: "missing" });
    expect(own("2026-12-02", "2026-12-01")).toEqual({ problem: "order" });
    for (const bad of ["2026-02-30", "26-1-1", "2026-12-01T00:00", "0001-01-01", "9999-12-31"])
      expect(own(bad, bad), bad).toEqual({ problem: "invalid" });
  });
});

describe("not finished", () => {
  it.each(["today", "week", "month", "year"] as const)(
    "%s ends today: said on the period, and the whole last day on the other side",
    (choice) => {
      const p = of(choice, "2026-12-23");
      expect(p.unfinished).toBe("today");
      expect(p.compareNote).toBe("wholeDay");
    },
  );
  it("own dates that end today are not finished either", () => {
    const p = of("own", "2026-12-23", { from: "2026-12-20", to: "2026-12-23" });
    expect([p.unfinished, p.compareNote]).toEqual(["today", "wholeDay"]);
  });
  it("own dates in the past are finished on both sides", () => {
    const p = of("own", "2026-12-23", { from: "2026-12-20", to: "2026-12-22" });
    expect([p.unfinished, p.compareNote]).toEqual([null, null]);
  });
  it("own dates that end after today: the other side has all of its days", () => {
    const p = of("own", "2026-12-23", { from: "2026-12-20", to: "2026-12-25" });
    expect([p.unfinished, p.compareNote]).toEqual(["ahead", "wholeDays"]);
  });
  it("a comparison that itself reaches today is not finished", () => {
    const p = of("own", "2026-12-23", { from: "2026-12-24", to: "2026-12-25" });
    expect([p.compareTo, p.unfinished, p.compareNote]).toEqual([
      "2026-12-23",
      "ahead",
      "today",
    ]);
    const later = of("own", "2026-12-23", { from: "2026-12-26", to: "2026-12-27" });
    expect(later.compareNote).toBe("ahead");
  });
});

describe("several time zones: a day is over when it is over everywhere", () => {
  const own = (to: string, earliest?: string) => {
    const p = of("own", "2026-12-24", { from: to, to }, earliest);
    return [p.unfinished, p.compareNote];
  };
  it("the last day still runs at a location that is behind", () => {
    expect(own("2026-12-23")).toEqual([null, null]);
    expect(own("2026-12-23", "2026-12-23")).toEqual(["elsewhere", "wholeDay"]);
    expect(own("2026-12-22", "2026-12-23")).toEqual([null, null]);
  });
  it("and so does the day it is compared with", () => {
    expect(own("2026-12-24", "2026-12-23")).toEqual(["today", "elsewhere"]);
    expect(own("2026-12-25", "2026-12-23")).toEqual(["ahead", "today"]);
    const p = of("today", "2026-12-24", {}, "2026-12-23");
    expect([p.to, p.unfinished, p.compareNote]).toEqual(["2026-12-24", "today", "elsewhere"]);
  });
});

describe("calendar dates", () => {
  it("steps by dates over a clock change, a month and a leap day", () => {
    expect(addDays("2026-10-31", 1)).toBe("2026-11-01");
    expect(addDays("2026-11-01", 1)).toBe("2026-11-02");
    expect(addDays("2028-02-28", 1)).toBe("2028-02-29");
    expect(addDays("2027-01-01", -1)).toBe("2026-12-31");
    expect(dayCount("2026-12-01", "2026-12-31")).toBe(31);
    expect(dayCount("2026-12-01", "2026-12-01")).toBe(1);
  });
  it("knows a date from what only looks like one", () => {
    expect(isDay("2028-02-29")).toBe(true);
    for (const bad of ["2027-02-29", "2026-13-01", "", "x", null, 20261201])
      expect(isDay(bad), String(bad)).toBe(false);
  });
});
