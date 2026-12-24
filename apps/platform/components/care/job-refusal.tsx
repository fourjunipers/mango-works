"use client";

import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { FocusedAlert } from "@/components/focused-alert";
import { Button } from "@/components/ui/button";
import type { JobRefusal, ReadingAnswer } from "@/lib/job-save";
import {
  answerWords,
  conflictWords,
  questionWords,
  type Show,
} from "@/lib/job-words";
import { formatInstant } from "@/lib/shop-time";

/**
 * Why a job was not saved, in words. About the odometer it asks, with a
 * button for each answer the database offers; about a hold it says what is
 * in the way and until when the vehicle is free.
 */
export function JobRefusalMessage({
  refusal,
  slug,
  zone,
  unit,
  typedKm = 0,
  names = {},
  pending = false,
  onAnswer,
}: {
  refusal: JobRefusal;
  slug: string;
  /** The reading that was sent. */
  typedKm?: number;
  /** The tasks' names by id. */
  names?: Record<string, string>;
  pending?: boolean;
  onAnswer?: (answer: ReadingAnswer) => void;
} & Omit<Show, "locale">) {
  const t = useTranslations("FleetJobs");
  const locale = useLocale();
  const show = { unit, zone, locale };
  const { reason, question, conflict } = refusal;

  const words = () => {
    switch (reason) {
      case "lower_reading":
      case "above_later_reading":
      case "above_odometer":
        return (
          <>
            <p>{questionWords(t, reason, question!, typedKm, show)}</p>
            {question!.answers.length > 0 ? (
              <>
                <p className="mt-1">{t("question.notYet")}</p>
                <ul className="mt-3 space-y-3">
                  {question!.answers.map((answer) => {
                    const { label, help } = answerWords(
                      t,
                      answer,
                      question!,
                      typedKm,
                      show,
                    );
                    return (
                      <li key={answer}>
                        <Button
                          type="button"
                          variant="outline"
                          className="h-auto min-h-11 w-full px-4 py-2 whitespace-normal text-foreground"
                          disabled={pending}
                          aria-describedby={`job-answer-${answer}`}
                          onClick={() => onAnswer?.(answer)}
                        >
                          {label}
                        </Button>
                        <p id={`job-answer-${answer}`} className="mt-1">
                          {help}
                        </p>
                      </li>
                    );
                  })}
                </ul>
                <p className="mt-3">{t("question.fix")}</p>
              </>
            ) : (
              <p className="mt-1">{t("question.fixOnly")}</p>
            )}
          </>
        );
      case "unit_taken": {
        const { why, then } = conflictWords(
          t,
          conflict!,
          refusal.freeUntil ?? null,
          show,
        );
        return (
          <>
            <p>{why}</p>
            <p className="mt-1">{then}</p>
            {conflict!.orderId && (
              // A tab of its own: the form stays as it is.
              <Link
                href={`/${slug}/orders/${conflict!.orderId}`}
                target="_blank"
                className="mt-1 inline-flex min-h-11 items-center font-medium underline underline-offset-4"
              >
                {t("taken.openOrder", { order: conflict!.orderNumber ?? 0 })}
              </Link>
            )}
          </>
        );
      }
      case "hold_until_past":
        return t("refusal.hold_until_past", {
          earliest: formatInstant(new Date(refusal.earliest!), zone, locale),
        });
      case "task_archived": {
        const tasks = (refusal.taskIds ?? []).flatMap((id) => names[id] ?? []);
        return t("refusal.task_archived", {
          tasks: tasks.join(", "),
          count: tasks.length,
        });
      }
      default:
        return t(`refusal.${reason}`);
    }
  };
  return (
    <FocusedAlert
      as="div"
      answer={refusal}
      className="rounded-lg bg-destructive/10 px-3 py-2.5 text-sm text-destructive"
    >
      {words()}
    </FocusedAlert>
  );
}
