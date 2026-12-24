import type { useTranslations } from "next-intl";
import { formatDistance, type DistanceUnit } from "./distance";
import type { HoldConflict, ReadingAnswer, ReadingQuestion } from "./job-save";
import { formatInstant } from "./shop-time";

/**
 * Maintenance jobs in words (fleet care 6, issue 337): what a job function
 * asks about the odometer, and what stands in the way of a hold.
 */
export type JobT = ReturnType<typeof useTranslations<"FleetJobs">>;
export type Show = { unit: DistanceUnit; locale: string; zone: string };

const when = (at: string, { zone, locale }: Show) =>
  formatInstant(new Date(at), zone, locale);

/** What doesn't fit about the typed reading. */
export function questionWords(
  t: JobT,
  reason: "lower_reading" | "above_later_reading" | "above_odometer",
  question: ReadingQuestion,
  typedKm: number,
  show: Show,
): string {
  const distance = (km: number) => formatDistance(km, show.unit, show.locale);
  const typed = distance(typedKm);
  const current = distance(question.current);
  const { earlier, later } = question;
  if (reason === "above_odometer")
    return t("question.aboveOdometer", { typed, current });
  if (reason === "above_later_reading" && later)
    return t("question.aboveLater", {
      typed,
      other: distance(later.km),
      when: when(later.at, show),
    });
  if (question.fromVoid) return t("question.fromVoid", { typed, current });
  if (earlier && typedKm < earlier.km)
    return t("question.belowEarlier", {
      typed,
      other: distance(earlier.km),
      when: when(earlier.at, show),
    });
  return t("question.belowNow", { typed, current });
}

/** An answer's button, and what it does to the odometer. */
export function answerWords(
  t: JobT,
  answer: ReadingAnswer,
  question: ReadingQuestion,
  typedKm: number,
  { unit, locale }: Show,
): { label: string; help: string } {
  const typed = formatDistance(typedKm, unit, locale);
  const current = formatDistance(question.current, unit, locale);
  return {
    label: t(`answer.${answer}`, { typed }),
    help:
      answer === "odometer_wrong"
        ? t("answer.becomes", { typed })
        : t("answer.stays", { current }),
  };
}

/** What is in the way of a hold, and what to do about it. */
export function conflictWords(
  t: JobT,
  conflict: HoldConflict,
  freeUntil: string | null,
  show: Show,
): { why: string; then: string } {
  const order = conflict.orderNumber ?? 0;
  if (conflict.out)
    return { why: t("taken.out", { order }), then: t("taken.thenOut") };
  const why = t(`taken.${conflict.kind}`, {
    order,
    period: conflict.until
      ? t("taken.period", {
          from: when(conflict.from, show),
          until: when(conflict.until, show),
        })
      : t("taken.noEnd", { from: when(conflict.from, show) }),
  });
  return {
    why,
    then: freeUntil
      ? t("taken.thenFree", { until: when(freeUntil, show) })
      : t("taken.then"),
  };
}
