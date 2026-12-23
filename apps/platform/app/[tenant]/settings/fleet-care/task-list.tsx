"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowDown, ArrowUp } from "lucide-react";
import { CareRefusalMessage } from "@/components/care/refusal";
import { useCareSave } from "@/components/care/use-care-save";
import { describedBy, Field, inputClass } from "@/components/form";
import { OrderSheet } from "@/components/order/sheet";
import { Button } from "@/components/ui/button";
import { nameProblem, type Problem } from "@/lib/care-form";
import type { TaskChange } from "@/lib/care-save";
import type { DistanceUnit } from "@/lib/distance";
import { saveTaskAction } from "./actions";

type Task = {
  id: string;
  name: string;
  builtIn: boolean;
  position: number;
  archived: boolean;
};

/**
 * The shop's service tasks in their order: move, rename (its own), archive,
 * bring back and add. Each change is saved at once.
 */
export function TaskList({
  slug,
  unit,
  tasks,
}: {
  slug: string;
  unit: DistanceUnit;
  tasks: Task[];
}) {
  const t = useTranslations("FleetCare");
  const [renaming, setRenaming] = useState<Task | null>(null);
  const { pending, refusal, send } = useCareSave();
  const inUse = tasks.filter((task) => !task.archived);
  const archived = tasks.filter((task) => task.archived);
  // What was just done, for a screen reader: the list only changes in sight.
  const [said, setSaid] = useState("");
  const save = (change: TaskChange, done: string) => {
    setSaid("");
    send(
      () => saveTaskAction(slug, change),
      () => setSaid(done),
    );
  };
  // A task moved takes its neighbour's place; the others close up round it.
  const move = (
    task: Task,
    /** Where it goes, counted from 0. */
    to: number,
    words: string,
    Icon: typeof ArrowUp,
  ) => (
    <Button
      type="button"
      variant="ghost"
      className="size-11 p-0"
      aria-label={words}
      disabled={pending || !inUse[to]}
      onClick={() =>
        save(
          { id: task.id, position: inUse[to]!.position },
          t("tasks.movedSaid", {
            task: task.name,
            place: to + 1,
            count: inUse.length,
          }),
        )
      }
    >
      <Icon aria-hidden className="size-4" />
    </Button>
  );

  return (
    <div className="space-y-4">
      <p role="status" className="sr-only">
        {said}
      </p>
      {inUse.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("tasks.none")}</p>
      ) : (
        <ol className="divide-y rounded-md border" data-testid="task-list">
          {inUse.map((task, i) => (
            <li
              key={task.id}
              className="flex flex-wrap items-center justify-between gap-x-2 p-2 pl-3"
            >
              <div className="min-w-0 py-1">
                <p className="font-medium break-words">{task.name}</p>
                {!task.builtIn && (
                  <p className="text-xs text-muted-foreground">
                    {t("tasks.own")}
                  </p>
                )}
              </div>
              <div className="ml-auto flex items-center gap-1">
                {move(task, i - 1, t("tasks.up", { task: task.name }), ArrowUp)}
                {move(task, i + 1, t("tasks.down", { task: task.name }), ArrowDown)}
                {!task.builtIn && (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-11 px-3"
                    aria-label={`${t("tasks.rename")}: ${task.name}`}
                    disabled={pending}
                    onClick={() => setRenaming(task)}
                  >
                    {t("tasks.rename")}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 px-3"
                  aria-label={`${t("tasks.archive")}: ${task.name}`}
                  disabled={pending}
                  onClick={() => {
                    if (
                      window.confirm(
                        t("tasks.archiveConfirm", { task: task.name }),
                      )
                    )
                      save(
                        { id: task.id, archived: true },
                        t("tasks.archivedSaid", { task: task.name }),
                      );
                  }}
                >
                  {t("tasks.archive")}
                </Button>
              </div>
            </li>
          ))}
        </ol>
      )}
      {refusal && <CareRefusalMessage refusal={refusal} unit={unit} />}
      {archived.length > 0 && (
        <details>
          <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">
            {t("tasks.archived", { count: archived.length })}
          </summary>
          <ul className="divide-y rounded-md border">
            {archived.map((task) => (
              <li
                key={task.id}
                className="flex flex-wrap items-center justify-between gap-2 p-2 pl-3"
              >
                <span className="min-w-0 text-sm break-words">{task.name}</span>
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 px-3"
                  aria-label={`${t("tasks.restore")}: ${task.name}`}
                  disabled={pending}
                  onClick={() =>
                    save(
                      { id: task.id, archived: false },
                      t("tasks.restoredSaid", { task: task.name }),
                    )
                  }
                >
                  {t("tasks.restore")}
                </Button>
              </li>
            ))}
          </ul>
        </details>
      )}
      <div className="border-t pt-4">
        <h3 className="mb-3 font-medium">{t("tasks.addTitle")}</h3>
        <NameForm slug={slug} unit={unit} id="new-task" submit={t("tasks.add")} />
      </div>
      <OrderSheet
        open={renaming !== null}
        onClose={() => setRenaming(null)}
        title={t("tasks.renameTitle", { task: renaming?.name ?? "" })}
      >
        {renaming && (
          <NameForm
            slug={slug}
            unit={unit}
            id="task-name"
            task={renaming}
            submit={t("save")}
            onDone={() => setRenaming(null)}
          />
        )}
      </OrderSheet>
    </div>
  );
}

/** A task's name: a new task's, or another one for the shop's own. */
function NameForm({
  slug,
  unit,
  id,
  task,
  submit,
  onDone,
}: {
  slug: string;
  unit: DistanceUnit;
  id: string;
  task?: Task;
  submit: string;
  onDone?: () => void;
}) {
  const t = useTranslations("FleetCare");
  const [name, setName] = useState(task?.name ?? "");
  const [problem, setProblem] = useState<Problem | null>(null);
  const { pending, refusal, saved, send, clear } = useCareSave();
  const error = problem ? t(`problem.${problem}`) : undefined;
  return (
    <form
      noValidate
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault();
        const wrong = nameProblem(name);
        setProblem(wrong);
        if (wrong) {
          document.getElementById(id)?.focus();
          return;
        }
        send(
          () => saveTaskAction(slug, { ...(task ? { id: task.id } : {}), name }),
          () => {
            if (!task) setName("");
            onDone?.();
          },
        );
      }}
    >
      <Field id={id} label={t("tasks.name")} error={error}>
        <input
          id={id}
          value={name}
          autoComplete="off"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy(id, { error })}
          className={inputClass}
          onChange={(event) => {
            clear();
            setProblem(null);
            setName(event.target.value);
          }}
        />
      </Field>
      {refusal && <CareRefusalMessage refusal={refusal} unit={unit} />}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" className="h-11 px-6" disabled={pending}>
          {pending ? t("saving") : submit}
        </Button>
        {saved && !pending && (
          <p role="status" className="text-sm text-muted-foreground">
            {t("saved")}
          </p>
        )}
      </div>
    </form>
  );
}
