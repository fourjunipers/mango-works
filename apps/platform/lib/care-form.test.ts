/** Fleet care's typed boxes: read by one parser, on the screen and on the server. */
import { describe, expect, it } from "vitest";
import {
  keepKm,
  readLastDone,
  readSchedule,
  readWarnings,
  scheduleChanged,
  typedSchedule,
  type ScheduleRow,
  type TypedSchedule,
} from "./care-form";

const blank: TypedSchedule = {
  on: true,
  everyKm: "",
  every: "",
  per: "months",
  warnKm: "",
  warnDays: "",
};
const row = (extra: Partial<ScheduleRow> = {}): ScheduleRow => ({
  enabled: true,
  every_km: 3000,
  every_days: null,
  every_months: 3,
  warn_km: null,
  warn_days: null,
  ...extra,
});

describe("a schedule row", () => {
  it("reads km, a time and the warnings", () => {
    expect(
      readSchedule(
        { ...blank, everyKm: "3,000", every: "3", warnKm: "0", warnDays: "10" },
        "km",
        null,
      ),
    ).toEqual({ row: row({ warn_km: 0, warn_days: 10 }) });
    expect(readSchedule({ ...blank, every: "90", per: "days" }, "km", null)).toEqual({
      row: row({ every_km: null, every_days: 90, every_months: null }),
    });
  });
  it("names each box that is wrong", () => {
    expect(readSchedule(blank, "km", null)).toEqual({ errors: { everyKm: "noInterval" } });
    expect(
      readSchedule(
        { ...blank, everyKm: "0", every: "121", warnKm: "x", warnDays: "3661" },
        "km",
        null,
      ),
    ).toEqual({
      errors: {
        everyKm: "distance",
        every: "months",
        warnKm: "distance",
        warnDays: "warnDays",
      },
    });
    expect(readSchedule({ ...blank, every: "3661", per: "days" }, "km", null)).toEqual({
      errors: { every: "days" },
    });
    expect(readSchedule({ ...blank, everyKm: "9999999" }, "mi", null)).toEqual({
      errors: { everyKm: "distance" },
    });
  });
  it("a warning goes with its limit", () => {
    expect(readSchedule({ ...blank, every: "3", warnKm: "100" }, "km", null)).toEqual({
      row: row({ every_km: null }),
    });
  });
  it("switched off: what can be read is kept, nothing is refused", () => {
    expect(
      readSchedule({ ...blank, on: false, everyKm: "3000", every: "x" }, "km", null),
    ).toEqual({ row: row({ enabled: false, every_months: null }) });
  });
  it("in miles, an untouched box keeps the saved km exactly", () => {
    const saved = row({ every_km: 3000.1, warn_km: 123.4 });
    const typed = typedSchedule(saved, "mi");
    expect(readSchedule(typed, "mi", saved)).toEqual({ row: saved });
    expect(scheduleChanged(typed, saved, "mi")).toBe(false);
    expect(scheduleChanged({ ...typed, every: "4" }, saved, "mi")).toBe(true);
  });
  it("a task never saved and left off is not a change", () => {
    expect(scheduleChanged(typedSchedule(null, "km"), null, "km")).toBe(false);
    expect(typedSchedule(null, "km").on).toBe(false);
  });
});

it("keepKm: the saved km when the box shows it, else the typed value", () => {
  expect(keepKm(62.2, "mi", 100.1)).toBe(100.1);
  expect(keepKm(62.3, "mi", 100.1)).toBe(100.3);
  expect(keepKm(500, "km", null)).toBe(500);
});

it("last done: a date from 2000 on and a reading, both needed", () => {
  expect(readLastDone({ date: "2035-03-01", reading: "10,000" }, "km", null)).toEqual({
    done: { on: "2035-03-01", km: 10000 },
  });
  expect(readLastDone({ date: "", reading: "" }, "km", null)).toEqual({
    errors: { date: "date", reading: "distance" },
  });
  expect(readLastDone({ date: "1999-12-31", reading: "12,5" }, "km", null)).toEqual({
    errors: { date: "date", reading: "distance" },
  });
});

it("the shop's warnings: both needed, 0 is none", () => {
  expect(readWarnings({ km: "300", days: "0" }, "km", 300)).toEqual({
    warnings: { service_warn_km: 300, service_warn_days: 0 },
  });
  expect(readWarnings({ km: "", days: "1.5" }, "km", 300)).toEqual({
    errors: { km: "distance", days: "warnDays" },
  });
});
