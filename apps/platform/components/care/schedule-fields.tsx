"use client";

import { useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { describedBy, Field, inputClass } from "@/components/form";
import {
  readSchedule,
  type Problem,
  type ScheduleField,
  type ScheduleRow,
  type TypedSchedule,
} from "@/lib/care-form";
import { everyWords } from "@/lib/care-words";
import { formatDistance, type DistanceUnit } from "@/lib/distance";
import { cn } from "@/lib/utils";

export type ShopWarnings = { km: number; days: number };

/**
 * How often one task is due: every N km, and/or every N days or months, with
 * its own warning if wanted, and a sentence that says what it means as it is
 * typed. The caller holds what is typed and switches the task on.
 */
export function ScheduleFields({
  id,
  typed,
  saved,
  problems,
  unit,
  warnings,
  onChange,
}: {
  /** Starts every box's id: a page has many of these. */
  id: string;
  typed: TypedSchedule;
  saved: ScheduleRow | null;
  problems: Partial<Record<ScheduleField, Problem>>;
  unit: DistanceUnit;
  warnings: ShopWarnings;
  onChange: (change: Partial<TypedSchedule>) => void;
}) {
  const t = useTranslations("FleetCare");
  const locale = useLocale();
  // Open from the start when it holds something, so a warning is never out of
  // sight; from then on it is the person's to open and close, whatever is
  // typed or emptied. A problem inside opens it.
  const [open, setOpen] = useState(
    typed.warnKm !== "" || typed.warnDays !== "",
  );
  const read = readSchedule(typed, unit, saved);
  const sentence = "row" in read ? everyWords(t, read.row, unit, locale) : null;
  const error = (field: ScheduleField) =>
    problems[field] && t(`problem.${problems[field]}`);
  const box = (
    field: ScheduleField,
    label: string,
    help?: string,
    beside?: React.ReactNode,
  ) => (
    <Field
      id={`${id}-${field}`}
      label={label}
      help={help}
      error={error(field)}
    >
      <div className="flex gap-2">
        <input
          id={`${id}-${field}`}
          value={typed[field]}
          inputMode={field === "every" || field === "warnDays" ? "numeric" : "decimal"}
          maxLength={12}
          autoComplete="off"
          aria-invalid={problems[field] ? true : undefined}
          aria-describedby={describedBy(`${id}-${field}`, {
            help,
            error: problems[field],
          })}
          className={cn(inputClass, "min-w-0 flex-1")}
          onChange={(event) => onChange({ [field]: event.target.value })}
        />
        {beside}
      </div>
    </Field>
  );

  return (
    <div className="space-y-3">
      <div className="grid gap-4 sm:grid-cols-2">
        {box("everyKm", t("schedule.everyKm", { unit }))}
        {box(
          "every",
          t("schedule.every"),
          undefined,
          <select
            aria-label={t("schedule.per")}
            value={typed.per}
            className={cn(inputClass, "w-28 shrink-0")}
            onChange={(event) =>
              onChange({ per: event.target.value as TypedSchedule["per"] })
            }
          >
            <option value="days">{t("schedule.perDays")}</option>
            <option value="months">{t("schedule.perMonths")}</option>
          </select>,
        )}
      </div>
      {sentence && (
        <p className="text-sm font-medium" data-testid="schedule-sentence">
          {sentence}
        </p>
      )}
      <details
        open={open || !!problems.warnKm || !!problems.warnDays}
        onToggle={(event) => setOpen(event.currentTarget.open)}
      >
        <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">
          {t("schedule.ownWarning")}
        </summary>
        <div className="grid gap-4 pt-1 sm:grid-cols-2">
          {box(
            "warnKm",
            t("schedule.warnKm", { unit }),
            t("schedule.warnKmHelp", {
              value: formatDistance(warnings.km, unit, locale),
            }),
          )}
          {box(
            "warnDays",
            t("schedule.warnDays"),
            t("schedule.warnKmHelp", {
              value: t("count.days", { count: warnings.days }),
            }),
          )}
        </div>
      </details>
    </div>
  );
}
