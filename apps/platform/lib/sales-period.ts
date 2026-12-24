import { dateInZone } from "./shop-time";

/**
 * The periods of the reports, and what each is compared with (sales plan,
 * section 3). The database is given all four dates and works out none of
 * them. A day is a calendar date as text ("2026-12-23"), at the location the
 * page is about: it is stepped as a date and never as 24 hours, so no clock
 * change can move one.
 */
export const periodChoices = ["today", "week", "month", "year", "own"] as const;
export type PeriodChoice = (typeof periodChoices)[number];

/** Both ends counted, as the database counts them. */
export const maxDays = 366;

export type SalesPeriod = {
  choice: PeriodChoice;
  from: string;
  to: string;
  compareFrom: string;
  compareTo: string;
  /**
   * "today": it ends today, which is still running. "ahead": it ends later.
   * "elsewhere": its last day is over here, and not yet at every location.
   */
  unfinished: "today" | "ahead" | "elsewhere" | null;
  /**
   * What to say of the other side. "wholeDay" and "wholeDays": it is
   * finished and the period is not. The others: it isn't either.
   */
  compareNote: "wholeDay" | "wholeDays" | SalesPeriod["unfinished"];
};

export type PeriodProblem = "missing" | "invalid" | "order" | "tooLong";

const pad = (n: number, width = 2) => String(n).padStart(width, "0");
const text = (year: number, month: number, day: number) =>
  `${pad(year, 4)}-${pad(month)}-${pad(day)}`;
const parts = (day: string) => day.split("-").map(Number);
/** Midnight UTC of a date: only ever turned back into a date. */
const stamp = (day: string) => Date.parse(`${day}T00:00:00Z`);

/** The calendar date at an instant, on the wall of a place. */
export function dayAt(instant: Date, timeZone: string): string {
  const { year, month, day } = dateInZone(instant, timeZone);
  return text(year, month, day);
}

/** A calendar date there is, in a year a shop can have. */
export function isDay(value: unknown): value is string {
  if (typeof value !== "string" || !/^2[01]\d\d-\d\d-\d\d$/.test(value))
    return false;
  const at = stamp(value);
  return !Number.isNaN(at) && new Date(at).toISOString().slice(0, 10) === value;
}

export const addDays = (day: string, days: number): string =>
  new Date(stamp(day) + days * 86_400_000).toISOString().slice(0, 10);

/** How many days from one to the other, both counted. */
export const dayCount = (from: string, to: string): number =>
  Math.round((stamp(to) - stamp(from)) / 86_400_000) + 1;

/** The day in that month, or the month's last when it has no such day. */
function dayIn(year: number, month: number, day: number): string {
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return text(year, month, Math.min(day, last));
}

function range(
  choice: Exclude<PeriodChoice, "own">,
  today: string,
): Pick<SalesPeriod, "from" | "to" | "compareFrom" | "compareTo"> {
  const [year, month, day] = parts(today);
  switch (choice) {
    case "today": {
      const before = addDays(today, -1);
      return { from: today, to: today, compareFrom: before, compareTo: before };
    }
    case "week": {
      // Monday is the first day: 0 for a Monday, 6 for a Sunday.
      const sinceMonday = (new Date(stamp(today)).getUTCDay() + 6) % 7;
      const from = addDays(today, -sinceMonday);
      return {
        from,
        to: today,
        compareFrom: addDays(from, -7),
        compareTo: addDays(today, -7),
      };
    }
    case "month": {
      const [y, m] = month === 1 ? [year - 1, 12] : [year, month - 1];
      return {
        from: text(year, month, 1),
        to: today,
        compareFrom: text(y, m, 1),
        compareTo: dayIn(y, m, day),
      };
    }
    case "year":
      return {
        from: text(year, 1, 1),
        to: today,
        compareFrom: text(year - 1, 1, 1),
        compareTo: dayIn(year - 1, month, day),
      };
  }
}

/** Whether a range that ends on `to` is over, here and at every location. */
const running = (
  to: string,
  today: string,
  earliest: string,
): SalesPeriod["unfinished"] =>
  to > today
    ? "ahead"
    : to === today
      ? "today"
      : to >= earliest
        ? "elsewhere"
        : null;

/**
 * The period and its comparison, on `today`. Own dates that are no period
 * are a problem to be said: nothing is swapped or cut in silence.
 * `earliest`: the day it still is at the location furthest behind, when the
 * page is about several.
 */
export function resolvePeriod(
  choice: PeriodChoice,
  today: string,
  own: { from?: string; to?: string } = {},
  earliest = today,
): SalesPeriod | { problem: PeriodProblem } {
  let dates;
  if (choice === "own") {
    const { from, to } = own;
    if (!from || !to) return { problem: "missing" };
    if (!isDay(from) || !isDay(to)) return { problem: "invalid" };
    if (to < from) return { problem: "order" };
    const days = dayCount(from, to);
    if (days > maxDays) return { problem: "tooLong" };
    dates = {
      from,
      to,
      compareFrom: addDays(from, -days),
      compareTo: addDays(from, -1),
    };
  } else dates = range(choice, today);
  const unfinished = running(dates.to, today, earliest);
  return {
    choice,
    ...dates,
    unfinished,
    compareNote:
      running(dates.compareTo, today, earliest) ??
      (unfinished === null
        ? null
        : unfinished === "ahead"
          ? "wholeDays"
          : "wholeDay"),
  };
}

/** The days of a month ("2026-12") that lie in the period. */
export function monthWithin(
  month: string,
  period: Pick<SalesPeriod, "from" | "to">,
): { from: string; to: string } {
  const [year, number] = parts(month);
  const first = text(year, number, 1);
  const last = dayIn(year, number, 31);
  return {
    from: first < period.from ? period.from : first,
    to: last > period.to ? period.to : last,
  };
}
