"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { saveScheduleAction } from "@/app/[tenant]/fleet/care-actions";
import { FocusedAlert } from "@/components/focused-alert";
import { Button } from "@/components/ui/button";
import {
  readSchedule,
  scheduleChanged,
  typedSchedule,
  type Problem,
  type ScheduleField,
  type ScheduleRow,
  type TypedSchedule,
} from "@/lib/care-form";
import type { DistanceUnit } from "@/lib/distance";
import { CareRefusalMessage } from "./refusal";
import { ScheduleFields, type ShopWarnings } from "./schedule-fields";
import { useCareSave } from "./use-care-save";

type Problems = Record<string, Partial<Record<ScheduleField, Problem>>>;

/**
 * A product's service schedule: every task of the shop, on or off, with one
 * Save. Only the tasks that were changed are sent, so two people working on
 * two tasks keep each other's work.
 */
export function ScheduleEditor({
  slug,
  productId,
  tasks: all,
  rows,
  unit,
  warnings,
}: {
  slug: string;
  productId: string;
  tasks: { id: string; name: string }[];
  rows: Record<string, ScheduleRow>;
  unit: DistanceUnit;
  warnings: ShopWarnings;
}) {
  const t = useTranslations("FleetCare");
  // Only what was typed here; every other box shows what is saved.
  const [edits, setEdits] = useState<Record<string, TypedSchedule>>({});
  const [problems, setProblems] = useState<Problems>({});
  // Found archived by someone else on a save: out of the form.
  const [gone, setGone] = useState<string[]>([]);
  const tasks = all.filter(({ id }) => !gone.includes(id));
  const [wrong, setWrong] = useState<object | null>(null);
  const { pending, refusal, saved, send, clear } = useCareSave();
  const savedRow = (id: string) => rows[id] ?? null;
  const typedOf = (id: string) =>
    edits[id] ?? typedSchedule(savedRow(id), unit);
  const change = (id: string, part: Partial<TypedSchedule>) => {
    clear();
    setWrong(null);
    setEdits((now) => ({ ...now, [id]: { ...typedOf(id), ...now[id], ...part } }));
    setProblems((now) => ({ ...now, [id]: {} }));
  };
  const changed = tasks.filter(({ id }) =>
    scheduleChanged(typedOf(id), savedRow(id), unit),
  );

  const submit = () => {
    const found: Problems = {};
    for (const { id } of changed) {
      const read = readSchedule(typedOf(id), unit, savedRow(id));
      if ("errors" in read) found[id] = read.errors;
    }
    setProblems(found);
    if (Object.keys(found).length > 0) {
      setWrong({});
      return;
    }
    setWrong(null);
    send(
      () =>
        saveScheduleAction(slug, {
          target: { product_id: productId },
          tasks: changed.map(({ id }) => ({
            taskId: id,
            shown: savedRow(id),
            typed: typedOf(id),
          })),
        }),
      () => setEdits({}),
      (answer) => {
        if (answer.reason === "task_archived")
          setGone((now) => [...now, ...(answer.taskIds ?? [])]);
      },
    );
  };

  return (
    <form
      noValidate
      className="space-y-4"
      data-testid="schedule-editor"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      <ul className="divide-y rounded-md border">
        {tasks.map(({ id, name }) => {
          const typed = typedOf(id);
          return (
            <li key={id} className="px-3 py-1 sm:px-4">
              <label className="flex min-h-11 items-center gap-3 font-medium">
                <input
                  type="checkbox"
                  checked={typed.on}
                  disabled={pending}
                  className="size-5 shrink-0 accent-primary"
                  onChange={(event) => change(id, { on: event.target.checked })}
                />
                <span className="min-w-0 break-words">{name}</span>
              </label>
              {typed.on && (
                <fieldset disabled={pending} className="pb-3 sm:pl-8">
                  <legend className="sr-only">{name}</legend>
                  <ScheduleFields
                    id={`task-${id}`}
                    typed={typed}
                    saved={savedRow(id)}
                    problems={problems[id] ?? {}}
                    unit={unit}
                    warnings={warnings}
                    onChange={(part) => change(id, part)}
                  />
                </fieldset>
              )}
            </li>
          );
        })}
      </ul>
      {wrong && (
        <FocusedAlert answer={wrong} className="text-sm text-destructive">
          {t("problem.check")}
        </FocusedAlert>
      )}
      {refusal && (
        <CareRefusalMessage
          refusal={refusal}
          unit={unit}
          names={Object.fromEntries(all.map(({ id, name }) => [id, name]))}
          rest={changed.length > 0 ? t("refusal.task_archived_rest") : ""}
        />
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="submit"
          className="h-11 px-6"
          disabled={pending || changed.length === 0}
        >
          {t(pending ? "saving" : "schedule.save")}
        </Button>
        {saved && !pending && changed.length === 0 && (
          <p role="status" className="text-sm text-muted-foreground">
            {t("saved")}
          </p>
        )}
      </div>
    </form>
  );
}
