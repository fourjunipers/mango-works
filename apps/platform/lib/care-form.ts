import {
  fromKm,
  parseDistance,
  toKm,
  type DistanceUnit,
} from "./distance";
import { isIsoDate } from "./fleet";
import { parseWholeInRange } from "./number-input";

/**
 * Fleet care's typed boxes (issue 337): one reader for the screen (its live
 * sentence, its messages) and for the server action. An error is a key of
 * the messages "FleetCare.problem".
 */
export type Problem =
  | "noInterval"
  | "distance"
  | "days"
  | "months"
  | "warnDays"
  | "date"
  | "nameNeeded"
  | "nameTooLong";

/** What a schedule row holds (platform.service_schedules), less its keys. */
export type ScheduleRow = {
  enabled: boolean;
  every_km: number | null;
  every_days: number | null;
  every_months: number | null;
  warn_km: number | null;
  warn_days: number | null;
};

/** Whether two rows hold the same; null is no row. */
export const sameRow = (a: ScheduleRow | null, b: ScheduleRow | null) =>
  a === null || b === null
    ? a === b
    : (Object.keys(a) as (keyof ScheduleRow)[]).every(
        (key) => a[key] === b[key],
      );

/** One task's boxes, in the shop's unit. */
export type TypedSchedule = {
  on: boolean;
  everyKm: string;
  every: string;
  per: "days" | "months";
  /** Blank: the shop's own warning. */
  warnKm: string;
  warnDays: string;
};
export type ScheduleField = "everyKm" | "every" | "warnKm" | "warnDays";

/** The most km a schedule or a warning holds (numeric(8, 1)). */
const maxScheduleKm = 9_999_999.9;
const maxDays = 3660;
const maxMonths = 120;

/** A saved km as its box shows it. */
export const kmText = (km: number | null, unit: DistanceUnit) =>
  km === null ? "" : String(fromKm(km, unit));

/**
 * A typed distance as km. A box that still shows the saved value keeps the
 * saved km: a distance shown in miles would not always convert back to it.
 */
export function keepKm(
  typed: number,
  unit: DistanceUnit,
  saved: number | null,
): number {
  return saved !== null && fromKm(saved, unit) === typed
    ? saved
    : toKm(typed, unit);
}

function readKm(
  text: string,
  unit: DistanceUnit,
  saved: number | null,
  max: number,
): number | null | "invalid" {
  const typed = parseDistance(text);
  if (typeof typed !== "number") return typed;
  const km = keepKm(typed, unit, saved);
  return km > max ? "invalid" : km;
}

/** The boxes as a saved row fills them; blank and off with none. */
export function typedSchedule(
  row: ScheduleRow | null,
  unit: DistanceUnit,
): TypedSchedule {
  return {
    on: row?.enabled ?? false,
    everyKm: kmText(row?.every_km ?? null, unit),
    every: String(row?.every_months ?? row?.every_days ?? ""),
    per: row?.every_days != null ? "days" : "months",
    warnKm: kmText(row?.warn_km ?? null, unit),
    warnDays: String(row?.warn_days ?? ""),
  };
}

/**
 * One task's boxes as a row, or what is wrong with each. A warning is kept
 * only with its limit. Switched off, nothing is refused: what can be read is
 * kept for when it is switched on again.
 */
export function readSchedule(
  typed: TypedSchedule,
  unit: DistanceUnit,
  saved: ScheduleRow | null,
):
  | { row: ScheduleRow }
  | { errors: Partial<Record<ScheduleField, Problem>> } {
  const errors: Partial<Record<ScheduleField, Problem>> = {};
  const value = (
    field: ScheduleField,
    read: number | null | "invalid",
    problem: Problem,
  ): number | null => {
    if (read !== "invalid") return read;
    errors[field] = problem;
    return null;
  };
  const km = readKm(typed.everyKm, unit, saved?.every_km ?? null, maxScheduleKm);
  const everyKm = value("everyKm", km === 0 ? "invalid" : km, "distance");
  const months = typed.per === "months";
  const every = value(
    "every",
    parseWholeInRange(typed.every, 1, months ? maxMonths : maxDays),
    typed.per,
  );
  const warnKm = value(
    "warnKm",
    readKm(typed.warnKm, unit, saved?.warn_km ?? null, maxScheduleKm),
    "distance",
  );
  const warnDays = value(
    "warnDays",
    parseWholeInRange(typed.warnDays, 0, maxDays),
    "warnDays",
  );
  if (typed.on) {
    if (everyKm === null && every === null && !errors.everyKm && !errors.every)
      errors.everyKm = "noInterval";
    if (Object.keys(errors).length > 0) return { errors };
  }
  return {
    row: {
      enabled: typed.on,
      every_km: everyKm,
      every_days: months ? null : every,
      every_months: months ? every : null,
      warn_km: everyKm === null ? null : warnKm,
      warn_days: every === null ? null : warnDays,
    },
  };
}

/** Whether the boxes differ from what is saved: only such a task is sent. */
export function scheduleChanged(
  typed: TypedSchedule,
  saved: ScheduleRow | null,
  unit: DistanceUnit,
): boolean {
  if (!saved && !typed.on) return false;
  const shown = typedSchedule(saved, unit);
  return (Object.keys(shown) as (keyof TypedSchedule)[]).some(
    (key) => shown[key] !== typed[key],
  );
}

export type TypedLastDone = { date: string; reading: string };

/** "Last done" as typed: a day from 2000 on, and the reading then. */
export function readLastDone(
  typed: TypedLastDone,
  unit: DistanceUnit,
  savedKm: number | null,
):
  | { done: { on: string; km: number } }
  | { errors: Partial<Record<keyof TypedLastDone, Problem>> } {
  const on = typed.date.trim();
  const km = readKm(typed.reading, unit, savedKm, Infinity);
  const dateOk = isIsoDate(on) && on >= "2000-01-01";
  if (dateOk && typeof km === "number") return { done: { on, km } };
  return {
    errors: {
      ...(dateOk ? {} : { date: "date" as const }),
      ...(typeof km === "number" ? {} : { reading: "distance" as const }),
    },
  };
}

export type TypedWarnings = { km: string; days: string };

/** When a warning starts, for the whole shop. 0 is no warning. */
export function readWarnings(
  typed: TypedWarnings,
  unit: DistanceUnit,
  savedKm: number,
):
  | { warnings: { service_warn_km: number; service_warn_days: number } }
  | { errors: Partial<Record<keyof TypedWarnings, Problem>> } {
  const km = readKm(typed.km, unit, savedKm, maxScheduleKm);
  const days = parseWholeInRange(typed.days, 0, maxDays);
  if (typeof km === "number" && typeof days === "number")
    return { warnings: { service_warn_km: km, service_warn_days: days } };
  return {
    errors: {
      ...(typeof km === "number" ? {} : { km: "distance" as const }),
      ...(typeof days === "number" ? {} : { days: "warnDays" as const }),
    },
  };
}

/** A task's name as typed, or what is wrong with it. */
export function nameProblem(name: string): Problem | null {
  const length = [...name.trim()].length;
  return length === 0 ? "nameNeeded" : length > 80 ? "nameTooLong" : null;
}
