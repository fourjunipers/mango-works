/**
 * What is due on a vehicle for one service task (docs/phase-1b-plan.md §3.1).
 *
 * - **Due at:** the counted-from km + `everyKm`; the counted-from date +
 *   `everyDays` calendar days or `everyMonths` calendar months. A month-end
 *   date moves to the last day of a shorter month (31 Jan + 1 month is
 *   28 Feb), and the day is always taken from the counted-from date, so a
 *   12-month task falls on the same date each year.
 * - **State, per limit:** `overdue` once past; `due` on the day or at the km;
 *   `due_soon` within the warning (inclusive: 300 km left with a 300 km
 *   warning is due soon); otherwise `fine`. A limit with no warning (or a
 *   warning of 0) is never due soon. The shop's default warnings are the
 *   caller's to pass in; this function knows no defaults.
 * - **Whichever comes first:** the task's state is the worse of the two;
 *   `decidedBy` names the limit that gave it, or `both` when they give the
 *   same state.
 * - **Today** is the calendar date at the vehicle's location at `now`, so a
 *   time-based task becomes due at local midnight, daylight saving or not.
 * - **A reading below the counted-from km** (a corrected reading) counts as
 *   no km used: `kmUsed` is 0 and the whole interval is left. Never negative.
 *
 * Real readings and dates only: the average km per day is never an input
 * (decision 13). A vehicle out on rental is the caller's matter: it passes
 * the reading from the pickup.
 *
 * km are handled in tenths, as the odometer stores them (numeric(9, 1)), so
 * the answers carry no floating-point dust. This is the one place a service
 * state is worked out (issue 337: `platform.service_basis` gives the inputs);
 * any later SQL reader must agree with it on every case in
 * service-state.cases.ts.
 */

import type { ServiceDecidedBy, ServiceStateName } from "./service-state.cases";
import { addWallMonths, zonedDateString } from "./zoned";

export type { ServiceDecidedBy, ServiceStateName };

/** One task's effective schedule (`service_schedules`). */
export type ServiceSchedule = {
  everyKm?: number | null;
  /** At most one of `everyDays` and `everyMonths`. */
  everyDays?: number | null;
  everyMonths?: number | null;
  /** The row's warning, else the shop's default; none means never due soon. */
  warnKm?: number | null;
  warnDays?: number | null;
};

/** Where the count runs from: the latest done job with the task, else the schedule's start. */
export type ServiceCountedFrom = {
  /** "YYYY-MM-DD", the date at the vehicle's location. */
  on: string;
  km: number;
};

export type ServiceState = {
  state: ServiceStateName;
  decidedBy: ServiceDecidedBy;
  /** "YYYY-MM-DD" at the vehicle's location at `now`. */
  today: string;
  /** "YYYY-MM-DD"; null for a task with no time limit. */
  dueOn: string | null;
  /** null for a task with no km limit. */
  dueKm: number | null;
  /** km since the counted-from reading, never below 0. */
  kmUsed: number | null;
  /** Below 0 once past the km. */
  kmLeft: number | null;
  /** Calendar days from today to `dueOn`: 0 on the day, below 0 once past. */
  daysLeft: number | null;
  kmState: ServiceStateName | null;
  dateState: ServiceStateName | null;
};

const DAY_MS = 24 * 60 * 60 * 1000;
const RANK: Record<ServiceStateName, number> = {
  fine: 0,
  due_soon: 1,
  due: 2,
  overdue: 3,
};

const given = (value: number | null | undefined): value is number =>
  value !== null && value !== undefined;

/** km as whole tenths, refusing what an odometer can't show. */
function tenths(km: number, what: string): number {
  if (!Number.isFinite(km) || km < 0) {
    throw new RangeError(`${what} must be a number ≥ 0, got ${km}`);
  }
  return Math.round(km * 10);
}

function positiveWhole(value: number, what: string): number {
  if (!Number.isInteger(value) || value <= 0) {
    throw new RangeError(`${what} must be a whole number > 0, got ${value}`);
  }
  return value;
}

/** "YYYY-MM-DD" to midnight UTC of that date, refusing a date that doesn't exist. */
function parseDate(date: string): number {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (match) {
    const [year, month, day] = match.slice(1).map(Number);
    const time = Date.UTC(year, month - 1, day);
    const back = new Date(time);
    if (
      back.getUTCFullYear() === year &&
      back.getUTCMonth() === month - 1 &&
      back.getUTCDate() === day
    ) {
      return time;
    }
  }
  throw new RangeError(`Not a date (YYYY-MM-DD): ${JSON.stringify(date)}`);
}

const formatDate = (time: number) => new Date(time).toISOString().slice(0, 10);

/** One limit's state from what is left of it: 0 is the day or the km itself. */
function stateOf(left: number, warn: number): ServiceStateName {
  if (left < 0) return "overdue";
  if (left === 0) return "due";
  if (left <= warn) return "due_soon";
  return "fine";
}

/**
 * The state of one task on one vehicle: see the top of this file.
 * Throws a RangeError for a schedule the database would refuse (no interval,
 * both days and months, an interval ≤ 0 or not whole), a bad date or km, or
 * an unknown time zone.
 */
export function serviceState(
  schedule: ServiceSchedule,
  countedFrom: ServiceCountedFrom,
  currentKm: number,
  now: Date,
  timeZone: string,
): ServiceState {
  const { everyKm, everyDays, everyMonths, warnKm, warnDays } = schedule;
  if (!given(everyKm) && !given(everyDays) && !given(everyMonths)) {
    throw new RangeError("A schedule needs every N km, days or months");
  }
  if (given(everyDays) && given(everyMonths)) {
    throw new RangeError("A schedule takes every N days or months, not both");
  }
  if (given(everyKm) && !(Number.isFinite(everyKm) && everyKm > 0)) {
    throw new RangeError(`Every N km must be > 0, got ${everyKm}`);
  }
  const warnKmTenths = given(warnKm) ? tenths(warnKm, "The km warning") : 0;
  if (given(warnDays) && !(Number.isInteger(warnDays) && warnDays >= 0)) {
    throw new RangeError(
      `The days warning must be a whole number ≥ 0, got ${warnDays}`,
    );
  }
  const fromTime = parseDate(countedFrom.on);
  const fromKm = tenths(countedFrom.km, "The counted-from km");
  const current = tenths(currentKm, "The current km");
  const today = zonedDateString(now, timeZone);

  let dueKm: number | null = null;
  let kmUsed: number | null = null;
  let kmLeft: number | null = null;
  let kmState: ServiceStateName | null = null;
  if (given(everyKm)) {
    const every = tenths(everyKm, "Every N km");
    const used = Math.max(0, current - fromKm);
    const left = every - used;
    dueKm = (fromKm + every) / 10;
    kmUsed = used / 10;
    kmLeft = left / 10;
    kmState = stateOf(left, warnKmTenths);
  }

  let dueOn: string | null = null;
  let daysLeft: number | null = null;
  let dateState: ServiceStateName | null = null;
  if (given(everyDays) || given(everyMonths)) {
    const dueTime = given(everyDays)
      ? fromTime + positiveWhole(everyDays, "Every N days") * DAY_MS
      : addWallMonths(fromTime, positiveWhole(everyMonths!, "Every N months"));
    dueOn = formatDate(dueTime);
    daysLeft = Math.round((dueTime - parseDate(today)) / DAY_MS);
    dateState = stateOf(daysLeft, warnDays ?? 0);
  }

  let state: ServiceStateName;
  let decidedBy: ServiceDecidedBy;
  if (kmState && dateState) {
    const byKm = RANK[kmState];
    const byDate = RANK[dateState];
    state = byKm >= byDate ? kmState : dateState;
    decidedBy = byKm === byDate ? "both" : byKm > byDate ? "km" : "date";
  } else if (kmState) {
    state = kmState;
    decidedBy = "km";
  } else {
    state = dateState!;
    decidedBy = "date";
  }

  return {
    state,
    decidedBy,
    today,
    dueOn,
    dueKm,
    kmUsed,
    kmLeft,
    daysLeft,
    kmState,
    dateState,
  };
}
