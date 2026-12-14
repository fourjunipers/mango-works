/**
 * Rental length in days (owner decision, 2026-11-07): every started 24 hours
 * is a day. 10:00 Mon → 10:00 Tue is 1 day; → 10:00 Wed is 2 days; → 10:30
 * Tue is 2 days. That is the default; a shop may count calendar days
 * instead, where the pickup date and the return date each count
 * (docs/platform/charge-rules-plan.md, D3). The grace on returns is not
 * here: it applies to a recorded return only (`lateReturnPrice()`).
 *
 * This is the only place a rental day is counted, for every channel.
 */

import { addWallMonths, fromWallClock, toWallClock } from "./zoned";

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** How a shop counts the days a vehicle is out (charge-rules-plan.md §3). */
export type DayCounting = "periods_24h" | "calendar_days";

/**
 * A shop's charge rules (docs/platform/charge-rules-plan.md §3.2), fixed on
 * each order when it is created (§7.1). A key left out is its default, so
 * `{}` and no rules at all are `DEFAULT_RULES`. `rentalDays()` and the
 * pricer read only `dayCounting`; the grace and the hourly late charge are
 * read only by `lateReturnPrice()` and `lateReturnPoint()`, because they
 * apply to a recorded return alone (Q1).
 *
 * `version` is the stored form's (`orders.charge_rules`, the snapshot's
 * `charge_rules`): only 1 exists.
 */
export type ChargeRules = {
  readonly version?: 1;
  readonly dayCounting?: DayCounting;
  /** 0 to 1,440 minutes. */
  readonly graceMinutes?: number;
  readonly lateHourly?: boolean;
};

/** The rules with every key filled in. */
export type FullChargeRules = {
  readonly dayCounting: DayCounting;
  readonly graceMinutes: number;
  readonly lateHourly: boolean;
};

/** D1: 24 hours = 1 rental day, each started 24 hours one more, no grace. */
export const DEFAULT_RULES: FullChargeRules = Object.freeze({
  dayCounting: "periods_24h",
  graceMinutes: 0,
  lateHourly: false,
});

const RULE_KEYS = new Set([
  "version",
  "dayCounting",
  "graceMinutes",
  "lateHourly",
]);
export const MAX_GRACE_MINUTES = 1440;

/**
 * The rules with every key filled in, checked. A key this code does not
 * know is a rule that is not built (products-redesign §9.17's are out of
 * scope, D7), and is refused rather than ignored.
 */
export function chargeRulesOf(rules: ChargeRules | undefined): FullChargeRules {
  if (rules === undefined || rules === null) return DEFAULT_RULES;
  if (typeof rules !== "object" || Array.isArray(rules)) {
    throw new RangeError("Charge rules are an object");
  }
  for (const key of Object.keys(rules)) {
    if (!RULE_KEYS.has(key)) {
      throw new RangeError(`Charge rule ${key} is not built`);
    }
  }
  const { version, dayCounting, graceMinutes, lateHourly } = rules;
  if (version !== undefined && version !== 1) {
    throw new RangeError(
      `Charge rules version ${String(version)} is not built`,
    );
  }
  if (
    dayCounting !== undefined &&
    dayCounting !== "periods_24h" &&
    dayCounting !== "calendar_days"
  ) {
    throw new RangeError(`Unknown day counting: ${String(dayCounting)}`);
  }
  if (
    graceMinutes !== undefined &&
    (!Number.isInteger(graceMinutes) ||
      graceMinutes < 0 ||
      graceMinutes > MAX_GRACE_MINUTES)
  ) {
    throw new RangeError(
      `The grace must be a whole number of minutes from 0 to ${MAX_GRACE_MINUTES}`,
    );
  }
  if (lateHourly !== undefined && typeof lateHourly !== "boolean") {
    throw new RangeError("Hourly late charging is true or false");
  }
  return {
    dayCounting: dayCounting ?? DEFAULT_RULES.dayCounting,
    graceMinutes: graceMinutes ?? DEFAULT_RULES.graceMinutes,
    lateHourly: lateHourly ?? DEFAULT_RULES.lateHourly,
  };
}

/** True when the two sets of rules are the same once their defaults are filled in. */
export function sameChargeRules(
  a: ChargeRules | undefined,
  b: ChargeRules | undefined,
): boolean {
  const x = chargeRulesOf(a);
  const y = chargeRulesOf(b);
  return (
    x.dayCounting === y.dayCounting &&
    x.graceMinutes === y.graceMinutes &&
    x.lateHourly === y.lateHourly
  );
}

export type RentalDaysOptions = {
  /**
   * The location's time zone. With it, a day is 24 hours on the clock at the
   * location, so a night when the clocks change is still one day; the return
   * is read as `returnWall()` reads it, so a later one never counts fewer
   * days (issue 142). Without it
   * a day is 24 elapsed hours, which is the same thing wherever there is no
   * daylight saving (the marketplace, Thailand only, until 3M).
   */
  timeZone?: string;
  rules?: ChargeRules;
};

/** A wall-clock value at 00:00 of its own date (see `zoned.ts`). */
const floorToDate = (wall: number) =>
  wall - (((wall % DAY_MS) + DAY_MS) % DAY_MS);

/**
 * The wall-clock value of the first instant of the date that starts at the
 * wall-clock value `date` (00:00), read back on the clock: 00:00, or 01:00
 * where the clocks skip midnight (America/Santiago). The database's
 * charged_days() reads it the same way.
 */
function firstInstantWall(date: number, timeZone: string): number {
  return toWallClock(fromWallClock(date, timeZone), timeZone);
}

const SECOND_MS = 1000;
/** Longer than any clock change goes back (Antarctica/Troll: 2 hours). */
const LOOK_BACK_S = 6 * 60 * 60;

/**
 * The return on the clock at the location, read as the latest time that
 * clock has shown since `start` (issue 142; Mark, 14 Dec 2026). In the stretch
 * after the clocks go back, until they read again what they read when they
 * went back, the return counts as at that moment (02:00 in New York on its
 * night in November); everywhere else it is the clock's own reading. So a
 * later return never counts fewer days, and a night when the clocks change
 * is still one day. Where the clocks never go back (Asia/Bangkok) it is
 * always `toWallClock(end)`.
 *
 * Offsets change on whole seconds, so the moment is found to the second, in
 * whole seconds: the database's charged_days() makes the same search.
 */
export function returnWall(start: Date, end: Date, timeZone: string): number {
  const wall = toWallClock(end, timeZone);
  const offsetAt = (second: number) =>
    toWallClock(new Date(second * SECOND_MS), timeZone) - second * SECOND_MS;
  let hi = Math.floor(end.getTime() / SECOND_MS);
  let lo = hi - LOOK_BACK_S;
  const now = offsetAt(hi);
  const before = offsetAt(lo);
  if (!(before > now)) return wall;
  // The first second on the later offset: the moment the clocks went back.
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (offsetAt(mid) === now) hi = mid;
    else lo = mid;
  }
  if (!(hi * SECOND_MS > start.getTime())) return wall;
  return Math.max(wall, hi * SECOND_MS + before);
}

/** The real pickup and return as comparable numbers: wall clock with a time zone, else elapsed. */
function realSpan(
  start: Date,
  end: Date,
  options: RentalDaysOptions,
): { from: number; to: number } {
  const from = options.timeZone
    ? toWallClock(start, options.timeZone)
    : start.getTime();
  const to = options.timeZone
    ? returnWall(start, end, options.timeZone)
    : end.getTime();
  if (!(to > from)) {
    throw new RangeError("The return must be after the pickup");
  }
  return { from, to };
}

/**
 * The charged span (§5.2). On 24-hour periods the real one. On calendar days
 * it is widened to 00:00 on the pickup date and 00:00 after the return date,
 * as wall-clock values; a return at the first instant of a date (00:00, or
 * 01:00 where midnight is skipped) ends the day before. Counted in 24-hour
 * wall-clock days, so a 23- or 25-hour date is still one day. The return's
 * date is the one `returnWall()` reads (issue 142).
 */
function span(
  start: Date,
  end: Date,
  options: RentalDaysOptions,
): { from: number; to: number } {
  const rules = chargeRulesOf(options.rules);
  const real = realSpan(start, end, options);
  if (rules.dayCounting === "periods_24h") return real;
  const zone = options.timeZone;
  if (!zone) {
    // Whose dates? Counting UTC's would charge by the wrong calendar.
    throw new RangeError("Calendar days need the location's time zone");
  }
  const from = floorToDate(real.from);
  const endWall = real.to;
  const date = floorToDate(endWall);
  const to = endWall === firstInstantWall(date, zone) ? date : date + DAY_MS;
  return { from, to };
}

export function rentalDays(
  start: Date,
  end: Date,
  options: RentalDaysOptions = {},
): number {
  const { from, to } = span(start, end, options);
  return Math.ceil((to - from) / DAY_MS);
}

/** Every started 60 minutes of real, elapsed time. */
export function rentalHours(start: Date, end: Date): number {
  const ms = end.getTime() - start.getTime();
  if (!(ms > 0)) {
    throw new RangeError("The return must be after the pickup");
  }
  return Math.ceil(ms / HOUR_MS);
}

/**
 * True when the rental is shorter than 24 hours on the clock: always the
 * real pickup and return, never the calendar widening (§2.1, Q6).
 */
export function isUnderOneDay(
  start: Date,
  end: Date,
  options: RentalDaysOptions = {},
): boolean {
  chargeRulesOf(options.rules);
  const { from, to } = realSpan(start, end, options);
  return to - from < DAY_MS;
}

export type RentalMonths = {
  /** Whole months, date to date from the pickup date. */
  months: number;
  /** Every started 24 hours after the last whole month; 0 when it ends on a boundary. */
  leftoverDays: number;
};

/**
 * A rental as whole months plus leftover days (owner decision, 15 Nov 2026).
 * A month is date to date, anchored on the original pickup date: 1 Jan to
 * 1 Feb; from 31 Jan the boundaries are 28 Feb, 31 Mar, 30 Apr. Each boundary
 * keeps the pickup's time of day on the clock at the location. On calendar
 * days (decision D) months run from 00:00 on the pickup date: 1 Jan to
 * 31 Jan, both dates counted, is one month.
 */
export function rentalMonths(
  start: Date,
  end: Date,
  options: RentalDaysOptions & { timeZone: string },
): RentalMonths {
  const { from, to } = span(start, end, options);
  // A month is at most 31 days, so this is never more than the answer.
  let months = Math.floor((to - from) / (31 * DAY_MS));
  while (addWallMonths(from, months + 1) <= to) months += 1;
  const boundary = addWallMonths(from, months);
  return { months, leftoverDays: Math.ceil((to - boundary) / DAY_MS) };
}
