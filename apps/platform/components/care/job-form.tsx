"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import {
  closeJobAction,
  editJobAction,
  logJobAction,
  startJobAction,
  voidJobAction,
} from "@/app/[tenant]/fleet/job-actions";
import { describedBy, Field, inputClass } from "@/components/form";
import { OrderSheet } from "@/components/order/sheet";
import { Button } from "@/components/ui/button";
import { formatDistance } from "@/lib/distance";
import {
  readJob,
  typedJob,
  type JobField,
  type JobPlace,
  type JobProblems,
  type JobUse,
  type SavedJob,
} from "@/lib/job-form";
import type { JobRefusal, ReadingAnswer } from "@/lib/job-save";
import { dateInZone } from "@/lib/shop-time";
import { cn } from "@/lib/utils";
import { useCardSaved } from "./card-saved";
import { JobRefusalMessage } from "./job-refusal";
import { useCareSave } from "./use-care-save";

/** What every job form on a vehicle's page needs of the shop. */
export type JobShop = JobPlace & {
  slug: string;
  unitId: string;
  /** The vehicle's odometer, in km. */
  currentKm: number;
  /** The tasks that can be ticked, in the shop's order. */
  tasks: { id: string; name: string }[];
  members: { id: string; name: string }[];
  mayCost: boolean;
  stepMinutes: number;
};
/** A job with its archived tasks' names, and its day in words. */
type Job = SavedJob & {
  name: string;
  oldTasks: JobShop["tasks"];
  done: string;
};

const actions = {
  log: logJobAction,
  start: startJobAction,
  edit: editJobAction,
  close: closeJobAction,
};
const submitWords = {
  log: "form.saveLog",
  start: "form.saveStart",
  edit: "form.saveEdit",
  close: "form.saveClose",
} as const;
/**
 * One job form's sheet, and the button that opens it. On the bike card what
 * it saves is confirmed there, beside the open jobs or the four buttons.
 */
function useJobSheet(place: "actions" | "jobs") {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const card = useCardSaved();
  return {
    open,
    button,
    show: () => {
      card?.opened();
      setOpen(true);
    },
    close: () => setOpen(false),
    saved: () => {
      setOpen(false);
      card?.saved(place, button.current);
    },
  };
}
const areaClass = cn(inputClass, "h-auto min-h-20 py-2");

/** A button that opens the job form in a sheet. */
export function JobButton({
  use,
  shop,
  job = null,
  primary = false,
  ticked,
  icon,
  className,
}: {
  use: JobUse;
  shop: JobShop;
  job?: Job | null;
  primary?: boolean;
  /** A new job's tasks that start ticked, and what is said about them. */
  ticked?: { tasks: string[]; help: string };
  icon?: ReactNode;
  className?: string;
}) {
  const t = useTranslations("FleetJobs");
  const { open, button, show, close, saved } = useJobSheet(
    job ? "jobs" : "actions",
  );
  const label = t(use);
  return (
    <>
      <Button
        ref={button}
        type="button"
        variant={primary ? "default" : "outline"}
        className={cn("h-11 px-4", className)}
        // Which job, for a screen reader: the same button is on every one.
        aria-label={
          job ? t("which", { action: label, job: job.name }) : undefined
        }
        onClick={show}
      >
        {icon}
        {label}
      </Button>
      <OrderSheet open={open} onClose={close} title={t(`${use}Title`)}>
        <JobForm
          use={use}
          shop={shop}
          job={job}
          ticked={ticked}
          onSaved={saved}
          onDone={close}
        />
      </OrderSheet>
    </>
  );
}

function JobForm({
  use,
  shop,
  job: given,
  ticked,
  onSaved,
  onDone,
}: {
  use: JobUse;
  shop: JobShop;
  job: Job | null;
  ticked?: { tasks: string[]; help: string };
  onSaved: () => void;
  /** Closes with nothing saved. */
  onDone: () => void;
}) {
  const t = useTranslations("FleetJobs");
  const locale = useLocale();
  // The job as the form was opened on it: a newer one is never taken for
  // what was seen.
  const [job] = useState(given);
  const [key] = useState(() => crypto.randomUUID());
  const [shown] = useState(() => {
    const { year, month, day } = dateInZone(new Date(), shop.zone);
    const two = (n: number) => String(n).padStart(2, "0");
    const typed = typedJob(job, shop, `${year}-${two(month)}-${two(day)}`);
    if (job || !ticked) return typed;
    // Only a task the form lists: a tick nobody can see is never sent.
    const listed = shop.tasks.filter(({ id }) => ticked.tasks.includes(id));
    return { ...typed, tasks: listed.map(({ id }) => id) };
  });
  const [typed, setTyped] = useState(shown);
  const [problems, setProblems] = useState<JobProblems>({});
  const [sentKm, setSentKm] = useState(0);
  const [more, setMore] = useState(
    shown.who !== "" || shown.parts !== "" || shown.labour !== "",
  );
  const { pending, refusal, send, clear } = useCareSave<JobRefusal>();

  // The first box with a problem gets the focus, once it is on the screen.
  useEffect(() => {
    const [first] = Object.keys(problems);
    if (first) document.getElementById(`job-${first}`)?.focus();
  }, [problems]);

  const change = (part: Partial<typeof typed>) => {
    setTyped((now) => ({ ...now, ...part }));
    if (Object.keys(problems).length > 0) setProblems({});
    // An answer is about what was sent, not about what is typed now.
    if (refusal?.question) clear();
  };
  const submit = (answer?: ReadingAnswer) => {
    const read = readJob(use, typed, shown, job, shop);
    if ("errors" in read) {
      clear();
      if (read.errors.garage || read.errors.parts || read.errors.labour)
        setMore(true);
      setProblems(read.errors);
      return;
    }
    // Nothing was changed: nothing to save.
    if (use === "edit" && Object.keys(read.job).length === 0) return onDone();
    setSentKm(read.job.odometer_km ?? 0);
    send(
      () =>
        actions[use](shop.slug, {
          unit: shop.unit,
          currency: shop.currency,
          job: {
            ...(job
              ? { id: job.id, expected_updated_at: job.updatedAt }
              : { unit_id: shop.unitId, idempotency_key: key }),
            ...read.job,
            ...(answer && { lower_answer: answer }),
          },
        }),
      onSaved,
    );
  };

  const error = (field: JobField) =>
    problems[field] && t(`problem.${problems[field]}`);
  const box = (
    field: Exclude<JobField, "tasks">,
    label: string,
    input: React.InputHTMLAttributes<HTMLInputElement>,
    help?: string,
  ) => {
    const id = `job-${field}`;
    return (
      <Field id={id} label={label} help={help} error={error(field)}>
        <input
          id={id}
          value={typed[field]}
          className={inputClass}
          autoComplete="off"
          aria-invalid={problems[field] ? true : undefined}
          aria-describedby={describedBy(id, { help, error: problems[field] })}
          onChange={(event) => change({ [field]: event.target.value })}
          {...input}
        />
      </Field>
    );
  };
  // One the job has stays on the list when it was archived since.
  const tasks = [...shop.tasks, ...(job?.oldTasks ?? [])];
  const done = use === "log" || use === "close";
  // Work still to do: only then can the vehicle be blocked for it.
  const mayHold = use === "start" || (use === "edit" && job?.status === "open");
  const takenOff =
    job?.status === "done" &&
    shown.tasks.some((id) => !typed.tasks.includes(id));
  const members = shop.members;
  const personLeft =
    !["", "team", "garage"].includes(shown.who) &&
    !members.some(({ id }) => id === shown.who);
  const radio = (untilClosed: boolean, label: string) => (
    <label className="flex min-h-11 items-center gap-3 text-sm">
      <input
        type="radio"
        name="job-until-kind"
        checked={typed.untilClosed === untilClosed}
        className="size-5 accent-primary"
        onChange={() => change({ untilClosed })}
      />
      {label}
    </label>
  );

  return (
    <form
      noValidate
      className="space-y-4"
      data-testid="job-form"
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
    >
      {job?.status === "done" && (
        <p className="text-sm text-muted-foreground">
          {t("form.doneFixed", { done: job.done })}
        </p>
      )}
      <fieldset
        id="job-tasks"
        tabIndex={-1}
        className="outline-none"
        aria-describedby={problems.tasks ? "job-tasks-error" : undefined}
      >
        <legend className="mb-1 text-sm font-medium">
          {t(mayHold ? "form.tasksOpen" : "form.tasks")}
        </legend>
        {ticked?.help && (
          <p className="text-sm text-muted-foreground">{ticked.help}</p>
        )}
        <div className="grid grid-cols-2 gap-x-3">
          {tasks.map(({ id, name }) => (
            <label
              key={id}
              className="flex min-h-11 min-w-0 items-center gap-2.5 text-sm"
            >
              <input
                type="checkbox"
                checked={typed.tasks.includes(id)}
                className="size-5 shrink-0 accent-primary"
                onChange={(event) =>
                  change({
                    tasks: event.target.checked
                      ? [...typed.tasks, id]
                      : typed.tasks.filter((other) => other !== id),
                  })
                }
              />
              <span className="min-w-0 break-words">{name}</span>
            </label>
          ))}
        </div>
        {error("tasks") && (
          <p
            id="job-tasks-error"
            role="alert"
            className="text-sm text-destructive"
          >
            {error("tasks")}
          </p>
        )}
        {takenOff && (
          <p className="text-sm text-muted-foreground">{t("form.takenOff")}</p>
        )}
      </fieldset>
      {done && (
        <div className="grid gap-4 sm:grid-cols-2">
          {box("date", t("form.day"), {
            type: "date",
            min: "2000-01-01",
            max: shown.date,
          })}
          {box(
            "reading",
            t("form.reading", { unit: shop.unit }),
            { inputMode: "decimal", maxLength: 12 },
            t("form.readingHelp", {
              current: formatDistance(shop.currentKm, shop.unit, locale),
            }),
          )}
        </div>
      )}
      <Field id="job-notes" label={t("form.note")} error={error("notes")}>
        <textarea
          id="job-notes"
          rows={2}
          value={typed.notes}
          className={areaClass}
          aria-invalid={problems.notes ? true : undefined}
          aria-describedby={describedBy("job-notes", { error: problems.notes })}
          onChange={(event) => change({ notes: event.target.value })}
        />
      </Field>
      {mayHold && (
        <div>
          <label className="flex min-h-11 items-center gap-3 text-sm font-medium">
            <input
              type="checkbox"
              checked={typed.block}
              className="size-5 shrink-0 accent-primary"
              onChange={(event) => change({ block: event.target.checked })}
            />
            {t("form.block")}
          </label>
          {typed.block && (
            <div
              role="radiogroup"
              aria-label={t("form.until")}
              className="space-y-1 pl-8"
            >
              {radio(true, t("form.untilClosed"))}
              {radio(false, t("form.untilTime"))}
              {!typed.untilClosed &&
                box("until", t("form.until"), {
                  type: "datetime-local",
                  step: shop.stepMinutes * 60,
                })}
            </div>
          )}
        </div>
      )}
      {use === "close" && job?.hold?.running && (
        <p className="text-sm">{t("form.closeEnds")}</p>
      )}
      <details
        open={more}
        onToggle={(event) => setMore(event.currentTarget.open)}
      >
        <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">
          {t(shop.mayCost ? "form.moreCosts" : "form.more")}
        </summary>
        <div className="grid gap-4 pt-1 sm:grid-cols-2">
          <Field id="job-who" label={t("form.who")}>
            <select
              id="job-who"
              value={typed.who}
              className={inputClass}
              onChange={(event) => change({ who: event.target.value })}
            >
              <option value="">{t("form.whoBlank")}</option>
              {members.map(({ id, name }) => (
                <option key={id} value={id}>
                  {name}
                </option>
              ))}
              {personLeft && (
                <option value={shown.who}>{t("form.whoLeft")}</option>
              )}
              <option value="team">{t("form.whoTeam")}</option>
              <option value="garage">{t("form.whoGarage")}</option>
            </select>
          </Field>
          {typed.who === "garage" && box("garage", t("form.garage"), {})}
          {shop.mayCost &&
            (["parts", "labour"] as const).map((field) => (
              <div key={field}>
                {box(
                  field,
                  t(`form.${field}`, { currency: shop.currency }),
                  { inputMode: "decimal", maxLength: 20 },
                  t("form.costHelp"),
                )}
              </div>
            ))}
        </div>
      </details>
      {refusal && (
        <JobRefusalMessage
          refusal={refusal}
          slug={shop.slug}
          zone={shop.zone}
          unit={shop.unit}
          typedKm={sentKm}
          names={Object.fromEntries(tasks.map(({ id, name }) => [id, name]))}
          pending={pending}
          onAnswer={submit}
        />
      )}
      <Button type="submit" className="h-11 px-6" disabled={pending}>
        {t(pending ? "form.saving" : submitWords[use])}
      </Button>
    </form>
  );
}

/** Voids a job, with the reason why. */
export function VoidJobButton({ shop, job }: { shop: JobShop; job: Job }) {
  const t = useTranslations("FleetJobs");
  const { open, button, show, close, saved } = useJobSheet("jobs");
  return (
    <>
      <Button
        ref={button}
        type="button"
        variant="outline"
        className="h-11 border-destructive/40 px-4 text-destructive"
        aria-label={t("which", { action: t("void"), job: job.name })}
        onClick={show}
      >
        {t("void")}
      </Button>
      <OrderSheet open={open} onClose={close} title={t("voidTitle")}>
        <VoidForm shop={shop} job={job} onDone={saved} />
      </OrderSheet>
    </>
  );
}

function VoidForm({
  shop,
  job,
  onDone,
}: {
  shop: JobShop;
  job: Job;
  onDone: () => void;
}) {
  const t = useTranslations("FleetJobs");
  const [reason, setReason] = useState("");
  const [wrong, setWrong] = useState(false);
  const { pending, refusal, send } = useCareSave<JobRefusal>();
  return (
    <form
      noValidate
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const length = [...reason.trim()].length;
        const bad = length === 0 || length > 500;
        setWrong(bad);
        if (bad) document.getElementById("job-void-why")?.focus();
        else
          send(() => voidJobAction(shop.slug, { id: job.id, reason }), onDone);
      }}
    >
      <p className="text-sm font-medium">{job.name}</p>
      <p className="text-sm text-muted-foreground">{t("form.voidWhat")}</p>
      <Field
        id="job-void-why"
        label={t("form.voidWhy")}
        error={wrong ? t("problem.voidWhy") : undefined}
      >
        <textarea
          id="job-void-why"
          rows={2}
          value={reason}
          className={areaClass}
          aria-invalid={wrong ? true : undefined}
          aria-describedby={describedBy("job-void-why", { error: wrong })}
          onChange={(event) => {
            setReason(event.target.value);
            setWrong(false);
          }}
        />
      </Field>
      {refusal && (
        <JobRefusalMessage
          refusal={refusal}
          slug={shop.slug}
          zone={shop.zone}
          unit={shop.unit}
        />
      )}
      <Button
        type="submit"
        variant="destructive"
        className="h-11 px-6"
        disabled={pending}
      >
        {t(pending ? "form.saving" : "form.saveVoid")}
      </Button>
    </form>
  );
}
