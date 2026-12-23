"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import {
  saveLastDoneAction,
  saveScheduleAction,
} from "@/app/[tenant]/fleet/care-actions";
import { describedBy, Field, inputClass } from "@/components/form";
import { OrderSheet } from "@/components/order/sheet";
import { Button } from "@/components/ui/button";
import {
  kmText,
  readLastDone,
  readSchedule,
  typedSchedule,
  type Problem,
  type ScheduleField,
  type ScheduleRow,
  type TypedLastDone,
} from "@/lib/care-form";
import type { DistanceUnit } from "@/lib/distance";
import { CareRefusalMessage } from "./refusal";
import { ScheduleFields, type ShopWarnings } from "./schedule-fields";
import { useCareSave } from "./use-care-save";

type Task = { id: string; name: string };

const Opener = ({
  label,
  task,
  onClick,
}: {
  label: string;
  task: string;
  onClick: () => void;
}) => (
  <Button
    type="button"
    variant="outline"
    className="h-11 px-3"
    // Which task, for a screen reader: the same button is on every line.
    aria-label={`${label}: ${task}`}
    onClick={onClick}
  >
    {label}
  </Button>
);

/** "Last done" of one task on this vehicle: enter it, change it, remove it. */
export function LastDoneButton({
  slug,
  unitId,
  task,
  entry,
  today,
  unit,
}: {
  slug: string;
  unitId: string;
  task: Task;
  entry: { on: string; km: number } | null;
  /** The date at the vehicle's place: nothing later can be entered. */
  today: string;
  unit: DistanceUnit;
}) {
  const t = useTranslations("FleetCare");
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <Opener
        label={t("vehicle.lastDone")}
        task={task.name}
        onClick={() => setOpen(true)}
      />
      <OrderSheet
        open={open}
        onClose={close}
        title={t("vehicle.lastDoneFor", { task: task.name })}
      >
        <LastDoneForm
          {...{ slug, unitId, task, entry, today, unit }}
          onDone={close}
        />
      </OrderSheet>
    </>
  );
}

function LastDoneForm({
  slug,
  unitId,
  task,
  entry,
  today,
  unit,
  onDone,
}: Parameters<typeof LastDoneButton>[0] & { onDone: () => void }) {
  const t = useTranslations("FleetCare");
  const [typed, setTyped] = useState<TypedLastDone>({
    date: entry?.on ?? "",
    reading: kmText(entry?.km ?? null, unit),
  });
  const [problems, setProblems] = useState<
    Partial<Record<keyof TypedLastDone, Problem>>
  >({});
  const { pending, refusal, send, clear } = useCareSave();
  const error = (field: keyof TypedLastDone) =>
    problems[field] && t(`problem.${problems[field]}`);
  const props = (field: keyof TypedLastDone) => ({
    id: `last-done-${field}`,
    value: typed[field],
    className: inputClass,
    autoComplete: "off",
    // What is on its way is what the boxes show.
    readOnly: pending,
    "aria-invalid": problems[field] ? true : undefined,
    "aria-describedby": describedBy(`last-done-${field}`, {
      error: problems[field],
    }),
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => {
      const { value } = event.target;
      // The question was about what the boxes showed: it goes with it.
      if (refusal?.reason === "above_odometer") clear();
      setTyped((now) => ({ ...now, [field]: value }));
      setProblems((now) => ({ ...now, [field]: undefined }));
    },
  });
  const save = (value: TypedLastDone | null, yes?: { aboveOk: true }) =>
    send(
      () =>
        saveLastDoneAction(slug, {
          unitId,
          taskId: task.id,
          typed: value,
          ...yes,
        }),
      onDone,
    );
  const read = readLastDone(typed, unit, entry?.km ?? null);

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const wrong = "errors" in read ? read.errors : {};
        setProblems(wrong);
        const first = Object.keys(wrong)[0];
        if (first) document.getElementById(`last-done-${first}`)?.focus();
        else save(typed);
      }}
    >
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          id="last-done-date"
          label={t("vehicle.date")}
          error={error("date")}
        >
          <input type="date" min="2000-01-01" max={today} {...props("date")} />
        </Field>
        <Field
          id="last-done-reading"
          label={t("vehicle.reading", { unit })}
          error={error("reading")}
        >
          <input inputMode="decimal" maxLength={12} {...props("reading")} />
        </Field>
      </div>
      {refusal && (
        <CareRefusalMessage
          refusal={refusal}
          unit={unit}
          above={
            "done" in read
              ? {
                  typedKm: read.done.km,
                  onYes: () => save(typed, { aboveOk: true }),
                }
              : undefined
          }
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-11 px-6" disabled={pending}>
          {t(pending ? "saving" : "save")}
        </Button>
        {entry && (
          <Button
            type="button"
            variant="outline"
            className="h-11 border-destructive/40 px-4 text-destructive"
            disabled={pending}
            onClick={() => {
              if (window.confirm(t("vehicle.removeConfirm"))) save(null);
            }}
          >
            {t("vehicle.remove")}
          </Button>
        )}
      </div>
    </form>
  );
}

/** One task's own schedule on this vehicle, and the way back to its product's. */
export function OwnScheduleButton({
  slug,
  unitId,
  task,
  own,
  product,
  unit,
  warnings,
}: {
  slug: string;
  unitId: string;
  task: Task;
  own: ScheduleRow | null;
  product: ScheduleRow | null;
  unit: DistanceUnit;
  warnings: ShopWarnings;
}) {
  const t = useTranslations("FleetCare");
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <>
      <Opener
        label={t(own ? "vehicle.changeOwn" : "vehicle.useOwn")}
        task={task.name}
        onClick={() => setOpen(true)}
      />
      <OrderSheet
        open={open}
        onClose={close}
        title={t("vehicle.ownFor", { task: task.name })}
      >
        <OwnScheduleForm
          {...{ slug, unitId, task, own, product, unit, warnings }}
          onDone={close}
        />
      </OrderSheet>
    </>
  );
}

function OwnScheduleForm({
  slug,
  unitId,
  task,
  own,
  product,
  unit,
  warnings,
  onDone,
}: Parameters<typeof OwnScheduleButton>[0] & { onDone: () => void }) {
  const t = useTranslations("FleetCare");
  // A new one starts from the product's, switched on.
  const [typed, setTyped] = useState(() =>
    own
      ? typedSchedule(own, unit)
      : { ...typedSchedule(product, unit), on: true },
  );
  const [problems, setProblems] = useState<
    Partial<Record<ScheduleField, Problem>>
  >({});
  const { pending, refusal, send } = useCareSave();
  const save = (value: typeof typed | null) =>
    send(
      () =>
        saveScheduleAction(slug, {
          target: { unit_id: unitId },
          tasks: [{ taskId: task.id, shown: own, typed: value }],
        }),
      onDone,
    );

  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const read = readSchedule(typed, unit, own);
        const wrong = "errors" in read ? read.errors : {};
        setProblems(wrong);
        const first = Object.keys(wrong)[0];
        if (first) document.getElementById(`own-${first}`)?.focus();
        else save(typed);
      }}
    >
      <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
        <input
          type="checkbox"
          checked={typed.on}
          className="size-5 accent-primary"
          onChange={(event) => {
            const on = event.target.checked;
            setTyped((now) => ({ ...now, on }));
          }}
        />
        {t("vehicle.taskOn")}
      </label>
      <p className="text-sm text-muted-foreground">{t("schedule.restart")}</p>
      {typed.on && (
        <ScheduleFields
          id="own"
          typed={typed}
          saved={own}
          problems={problems}
          unit={unit}
          warnings={warnings}
          onChange={(change) => {
            setTyped((now) => ({ ...now, ...change }));
            setProblems({});
          }}
        />
      )}
      {refusal && (
        <CareRefusalMessage
          refusal={refusal}
          unit={unit}
          names={{ [task.id]: task.name }}
        />
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-11 px-6" disabled={pending}>
          {t(pending ? "saving" : "save")}
        </Button>
        {own && (
          <Button
            type="button"
            variant="outline"
            className="h-11 px-4"
            disabled={pending}
            onClick={() => {
              if (
                window.confirm(
                  t(
                    product?.enabled
                      ? "vehicle.backConfirm"
                      : "vehicle.backConfirmNone",
                    { task: task.name },
                  ),
                )
              )
                save(null);
            }}
          >
            {t("vehicle.backToProduct")}
          </Button>
        )}
      </div>
    </form>
  );
}
