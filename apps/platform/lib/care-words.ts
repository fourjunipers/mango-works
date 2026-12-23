import type { useTranslations } from "next-intl";
import type { ServiceState } from "@mango/core/service-state";
import type { ServiceStateName } from "@mango/core/service-state.cases";
import { formatDistance, type DistanceUnit } from "./distance";
import { parseIsoDate } from "./renewals";
import type { ServiceBasisCountedFrom } from "./service-basis";

/**
 * Fleet care in words (issue 337): a schedule as a sentence, a state, what a
 * task counts from. The states themselves come from serviceStatesFromBasis()
 * and serviceState() alone; nothing here works one out.
 */
export type CareT = ReturnType<typeof useTranslations<"FleetCare">>;

export type Interval = {
  every_km: number | null;
  every_days: number | null;
  every_months: number | null;
};

/** A built-in task in the viewer's language; the shop's own as it was typed. */
export function taskName(
  t: CareT,
  task: { code: string | null; name: string | null },
): string {
  return task.code ? t(`task.${task.code}` as "task.oil") : (task.name ?? "");
}

/** "Every 3,000 km or 3 months, whichever comes first."; null with no interval. */
export function everyWords(
  t: CareT,
  row: Interval,
  unit: DistanceUnit,
  locale: string,
): string | null {
  const distance =
    row.every_km === null ? null : formatDistance(row.every_km, unit, locale);
  const time =
    row.every_months !== null
      ? { key: "months" as const, count: row.every_months }
      : row.every_days !== null
        ? { key: "days" as const, count: row.every_days }
        : null;
  if (distance && time)
    return t("every.both", {
      distance,
      time: t(`count.${time.key}`, { count: time.count }),
    });
  if (distance) return t("every.km", { distance });
  if (time) return t(`every.${time.key}`, { count: time.count });
  return null;
}

/** "due in 120 km or 9 days", "due today", "overdue by 340 km". */
export function stateWords(
  t: CareT,
  state: ServiceState,
  unit: DistanceUnit,
  locale: string,
): string {
  const { kmLeft, daysLeft } = state;
  const km = (value: number) => formatDistance(value, unit, locale);
  const days = (count: number) => t("count.days", { count });
  if (state.state === "overdue") {
    const past = [
      kmLeft !== null && kmLeft < 0 ? km(-kmLeft) : null,
      daysLeft !== null && daysLeft < 0 ? days(-daysLeft) : null,
    ].filter((part): part is string => part !== null);
    return t("due.overdue", {
      past:
        past.length === 2
          ? t("due.and", { distance: past[0]!, time: past[1]! })
          : past[0]!,
    });
  }
  if (state.state === "due")
    return t(state.decidedBy === "km" ? "due.now" : "due.today");
  if (kmLeft !== null && daysLeft !== null)
    return t("due.in", {
      left: t("due.or", { distance: km(kmLeft), time: days(daysLeft) }),
    });
  return t("due.in", { left: kmLeft !== null ? km(kmLeft) : days(daysLeft!) });
}

/** A calendar date ("2035-03-01") in the viewer's language. */
export function dayWords(iso: string, locale: string): string {
  const d = parseIsoDate(iso);
  return new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    dateStyle: "medium",
  }).format(new Date(Date.UTC(d.year, d.month - 1, d.day)));
}

/** "Counted from when it was last done: 1 Mar 2035 at 10,000 km." */
export function countedWords(
  t: CareT,
  from: ServiceBasisCountedFrom,
  unit: DistanceUnit,
  locale: string,
): string {
  // After a change of the odometer the day and the km are of two moments.
  const key = !from.odometer_changed
    ? from.kind
    : from.kind === "start"
      ? "start_changed"
      : "done_changed";
  return t(`counted.${key}`, {
    date: dayWords(from.on, locale),
    distance: formatDistance(from.km, unit, locale),
  });
}

/**
 * The same words where a screen says them only when the odometer was changed
 * since (a line of the due list, an item of the Dashboard); else null.
 */
export const changedWords = (
  ...of: Parameters<typeof countedWords>
): string | null => (of[1].odometer_changed ? countedWords(...of) : null);

const rank: Record<ServiceStateName, number> = {
  overdue: 0,
  due: 1,
  due_soon: 2,
  fine: 3,
};

/** Overdue first, then due, due soon and the rest; in the shop's order within each. */
export function worstFirst<T extends { state: ServiceState; position: number }>(
  rows: readonly T[],
): T[] {
  return [...rows].sort(
    (a, b) =>
      rank[a.state.state] - rank[b.state.state] || a.position - b.position,
  );
}
