"use client";

import { useEffect, useState, type ReactNode } from "react";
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
  type JobCosts,
  type JobField,
  type JobPlace,
  type JobProblems,
  type JobSent,
  type JobUse,
  type SavedJob,
} from "@/lib/job-form";
import type { ReadingAnswer } from "@/lib/job-save";
import { dateInZone } from "@/lib/shop-time";
import { cn } from "@/lib/utils";
import { JobRefusalMessage } from "./job-refusal";
import { useJobSave, useJobSheet, type JobSheet } from "./use-job-sheet";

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
  mayVoid: boolean;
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
  const sheet = useJobSheet(job ? "jobs" : "actions");
  const { buttonRef } = sheet;
  const label = t(use);
  return (
    <>
      <Button
        ref={buttonRef}
        type="button"
        variant={primary ? "default" : "outline"}
        className={cn("h-11 px-4", className)}
        // Which job, for a screen reader: the same button is on every one.
        aria-label={
          job ? t("which", { action: label, job: job.name }) : undefined
        }
        onClick={sheet.show}
      >
        {icon}
        {label}
      </Button>
      <OrderSheet
        open={sheet.open}
        onClose={sheet.close}
        title={t(`${use}Title`)}
      >
        <JobForm
          use={use}
          shop={shop}
          job={job}
          ticked={ticked}
          sheet={sheet}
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
  sheet,
}: {
  use: JobUse;
  shop: JobShop;
  job: Job | null;
  ticked?: { tasks: string[]; help: string };
  sheet: JobSheet;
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
  // What was sent last, and the boxes it was read from.
  const [last, setLast] = useState<{
    typed: typeof typed;
    job: JobSent;
    /** With an answer in it: the vehicle's reading the question named. */
    about?: number;
  } | null>(null);
  const [costs, setCosts] = useState<JobCosts>("changed");
  const [more, setMore] = useState(
    shown.who !== "" || shown.parts !== "" || shown.labour !== "",
  );
  const { formRef } = sheet;
  const { pending, refusal, send, clear } = useJobSave(sheet);
  const mayCost = shop.mayCost && costs !== "none";

  // The first box from the top with a problem gets the focus, once it is on the screen.
  useEffect(() => {
    const boxes = Object.keys(problems).map((field) => `#job-${field}`);
    if (boxes.length > 0)
      document.querySelector<HTMLElement>(boxes.join())?.focus();
  }, [problems]);

  const change = (part: Partial<typeof typed>) => {
    // Nothing changes under a save that is on its way.
    if (pending) return;
    setTyped((now) => ({ ...now, ...part }));
    if (Object.keys(problems).length > 0) setProblems({});
    // An answer is about what was sent, not about what is typed now.
    if (refusal?.question) clear();
  };
  const post = (sent: JobSent, about?: number) => {
    setLast({ typed, job: sent, about });
    if ("parts_cost" in sent || "labour_cost" in sent) setCosts("both");
    send(
      () =>
        actions[use](shop.slug, {
          unit: shop.unit,
          currency: shop.currency,
          ...(about === undefined ? null : { about }),
          job: {
            ...(job
              ? { id: job.id, expected_updated_at: job.updatedAt }
              : { unit_id: shop.unitId, idempotency_key: key }),
            ...sent,
          },
        }),
      sheet.done,
      // The shop's rule changed: what is saved from here on has no costs.
      ({ reason }) => {
        if (reason === "costs_off" || reason === "cost_not_allowed")
          setCosts("none");
      },
    );
  };
  // The very job the question was about, with the reading its button names.
  const answerQuestion = (lower_answer: ReadingAnswer) => {
    if (last) post({ ...last.job, lower_answer }, refusal?.question?.current);
  };
  const submit = () => {
    // Its answer was lost and nothing was changed since: the same again,
    // with the answer to a question that went with it.
    if (last?.typed === typed && refusal?.reason === "no_answer")
      return post(last.job, last.about);
    const read = readJob(
      use,
      typed,
      shown,
      job,
      shop,
      mayCost ? costs : "none",
    );
    if ("errors" in read) {
      clear();
      if (read.errors.garage || read.errors.parts || read.errors.labour)
        setMore(true);
      setProblems(read.errors);
      return;
    }
    // Nothing was changed: nothing to save.
    if (use === "edit" && Object.keys(read.job).length === 0)
      return sheet.close();
    post(read.job);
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
      ref={formRef}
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
          {t(shop.mayVoid ? "form.doneFixed" : "form.doneFixedAsk", {
            done: job.done,
          })}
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
          {t(mayCost ? "form.moreCosts" : "form.more")}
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
          {mayCost &&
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
          typedKm={last?.job.odometer_km}
          names={Object.fromEntries(tasks.map(({ id, name }) => [id, name]))}
          pending={pending}
          onAnswer={answerQuestion}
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
  const sheet = useJobSheet("jobs");
  const { buttonRef } = sheet;
  return (
    <>
      <Button
        ref={buttonRef}
        type="button"
        variant="outline"
        className="h-11 border-destructive/40 px-4 text-destructive"
        aria-label={t("which", { action: t("void"), job: job.name })}
        onClick={sheet.show}
      >
        {t("void")}
      </Button>
      <OrderSheet
        open={sheet.open}
        onClose={sheet.close}
        title={t("voidTitle")}
      >
        <VoidForm shop={shop} job={job} sheet={sheet} />
      </OrderSheet>
    </>
  );
}

function VoidForm({
  shop,
  job,
  sheet,
}: {
  shop: JobShop;
  job: Job;
  sheet: JobSheet;
}) {
  const t = useTranslations("FleetJobs");
  const [reason, setReason] = useState("");
  const [wrong, setWrong] = useState(false);
  const { formRef } = sheet;
  const { pending, refusal, send } = useJobSave(sheet);
  return (
    <form
      ref={formRef}
      noValidate
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        const length = [...reason.trim()].length;
        const bad = length === 0 || length > 500;
        setWrong(bad);
        if (bad) document.getElementById("job-void-why")?.focus();
        else
          send(
            () => voidJobAction(shop.slug, { id: job.id, reason }),
            sheet.done,
          );
      }}
    >
      <p className="text-sm font-medium break-words">{job.name}</p>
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
            if (pending) return;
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
