import type { ReportQuery } from "./report-query";
import type { CashCheck, CashSentence, SalesFilters } from "./sales-data";
import { dayAt, type SalesPeriod } from "./sales-period";

/** What the reports' screens show where, decided without a screen. */
export type ReportPlace = { id: string; name: string; timezone: string };

/**
 * Where the comparison with the cash close stands (sales plan, section 3).
 * It is one day's, at one location. A method or a person hides it, because
 * a close knows neither; a location never does. With every location shown it
 * starts with the default one, and one can be chosen.
 */
export type CashBox =
  | { kind: "days" }
  | { kind: "day"; place: ReportPlace; choose: boolean }
  | { kind: "unknown" };

export function cashBox(
  query: ReportQuery,
  period: SalesPeriod,
  places: ReportPlace[],
): CashBox | null {
  if (query.method || query.who) return null;
  if (period.from !== period.to) return { kind: "days" };
  const id = query.place ?? query.drawer ?? places[0]?.id;
  if (!id) return null;
  // The default location comes first. One that is not the shop's is said,
  // and not swapped for another one's comparison.
  const place = places.find((p) => p.id === id);
  if (!place) return { kind: "unknown" };
  return { kind: "day", place, choose: !query.place && places.length > 1 };
}

export type SentenceWords =
  | Exclude<CashSentence["kind"], "not_counted_yet">
  | "not_counted_next"
  | "not_counted_on"
  | "not_counted_today"
  | "not_counted_by";

/**
 * Which words a sentence takes. "Not counted yet" has four, by
 * sales_cash_check()'s own comment: "The next close counts it." is true only
 * at a place that has closed before, and only for a day that has come.
 */
export function sentenceWords(
  kind: CashSentence["kind"],
  check: Pick<CashCheck, "ever_closed" | "today" | "day">,
): SentenceWords {
  if (kind !== "not_counted_yet") return kind;
  const ahead = check.day > check.today;
  if (check.ever_closed) return ahead ? "not_counted_on" : "not_counted_next";
  return ahead ? "not_counted_by" : "not_counted_today";
}

/** What the reads are asked for: the four dates, and the filters that are set. */
export function salesFilters(
  period: SalesPeriod,
  query: Pick<ReportQuery, "place" | "method" | "who">,
): SalesFilters {
  return {
    from: period.from,
    to: period.to,
    compare_from: period.compareFrom,
    compare_to: period.compareTo,
    ...(query.place && { location_id: query.place }),
    ...(query.method && { method: query.method }),
    ...(query.who && { recorded_by: query.who }),
  };
}

/**
 * The place an address names, or null for every location. Undefined: it is
 * not one of the shop's, and the page says so.
 */
export function chosenPlace(
  query: Pick<ReportQuery, "place">,
  places: ReportPlace[],
): ReportPlace | null | undefined {
  return query.place === null
    ? null
    : places.find((p) => p.id === query.place);
}

/**
 * Today at the chosen location, or at the default one when all are shown;
 * and the earliest day it still is at any location the page is about.
 */
export function todayAt(
  place: ReportPlace | null,
  places: ReportPlace[],
  timezone: string,
  now: Date,
): [today: string, earliest: string] {
  const today = dayAt(now, place?.timezone ?? timezone);
  const all = place ? [] : places.map((p) => dayAt(now, p.timezone));
  return [today, [today, ...all].sort()[0]];
}
