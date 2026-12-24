import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { Wrench } from "lucide-react";
import {
  changedWords,
  countedWords,
  dayWords,
  stateWords,
  taskName,
} from "@/lib/care-words";
import { formatDistance, type DistanceUnit } from "@/lib/distance";
import type { OpenJob } from "@/lib/due-data";
import { dueTasks, type VehicleStates, type VehicleTask } from "@/lib/due-list";
import { cn } from "@/lib/utils";
import { StateBadge } from "./state-badge";

/** A vehicle on the list, with what the page knows of it. */
export type DueRow = {
  vehicle: VehicleStates;
  plate: string | null;
  product: string;
  /** The place's name; null in a shop with one place. */
  location: string | null;
  zone: string;
  jobs: OpenJob[];
  href: string;
};

/** "Out, odometer as of pickup" and the open jobs, under a vehicle's name. */
function Notes({ row }: { row: DueRow }) {
  const t = useTranslations("FleetDue");
  const tCare = useTranslations("FleetCare");
  const tJobs = useTranslations("FleetJobs");
  const locale = useLocale();
  return (
    <>
      {row.vehicle.outUntil !== null && (
        <span className="block text-sm font-medium">{t("out")}</span>
      )}
      {row.jobs.map((job) => (
        <span
          key={job.job_id}
          className="flex items-start gap-1.5 text-sm"
          data-testid="due-open-job"
        >
          <Wrench aria-hidden className="mt-0.5 size-4 shrink-0" />
          <span className="min-w-0 [overflow-wrap:anywhere]">
            {t("openJob", {
              date: new Intl.DateTimeFormat(locale, {
                timeZone: row.zone,
                dateStyle: "medium",
              }).format(new Date(job.opened_at)),
              tasks:
                job.tasks.map((task) => taskName(tCare, task)).join(", ") ||
                tJobs("noteOnly"),
            })}
          </span>
        </span>
      ))}
    </>
  );
}

/** One line per vehicle, the whole line opening it: for a phone. */
export function DueLines({
  rows,
  unit,
  className,
}: {
  rows: DueRow[];
  unit: DistanceUnit;
  className?: string;
}) {
  const t = useTranslations("FleetCare");
  const tFleet = useTranslations("Fleet");
  const locale = useLocale();
  return (
    <ul
      data-testid="due-lines"
      className={cn(
        "divide-y overflow-hidden rounded-lg border bg-card",
        className,
      )}
    >
      {rows.map((row) => (
        <li key={row.vehicle.unitId}>
          <Link
            href={row.href}
            className="block min-h-11 space-y-1 px-3 py-2.5 hover:bg-muted focus-visible:bg-muted focus-visible:outline-none"
          >
            <span className="block [overflow-wrap:anywhere]">
              <span className="font-medium">
                {row.plate ?? tFleet("noPlate")}
              </span>
              <span className="text-sm text-muted-foreground">
                {[" ", row.product, row.location].filter(Boolean).join(" · ")}
              </span>
            </span>
            {dueTasks(row.vehicle).map((task) => (
              <span
                key={task.taskId}
                data-testid="due-task"
                className="flex items-start gap-2 text-sm"
              >
                <StateBadge state={task.state.state} />{" "}
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {t("vehicle.line", {
                    task: taskName(t, task),
                    state: stateWords(t, task.state, unit, locale),
                  })}
                  <span className="block text-muted-foreground">
                    {changedWords(t, task.countedFrom, unit, locale)}
                  </span>
                </span>
              </span>
            ))}
            <Notes row={row} />
          </Link>
        </li>
      ))}
    </ul>
  );
}

/** The same as a table, a line for each task: for a computer. */
export function DueTable({
  rows,
  unit,
  places,
  className,
}: {
  rows: DueRow[];
  unit: DistanceUnit;
  /** Whether the shop has several places: only then is there a column. */
  places: boolean;
  className?: string;
}) {
  const t = useTranslations("FleetDue");
  const tCare = useTranslations("FleetCare");
  const tFleet = useTranslations("Fleet");
  const locale = useLocale();
  const columns = [
    "vehicle",
    "product",
    ...(places ? (["location"] as const) : []),
    "task",
    "state",
    "counted",
    "dueAt",
    "left",
  ] as const;
  const cell = "px-3 py-2.5 align-top";
  const dueAt = ({ state }: VehicleTask) => {
    const km =
      state.dueKm === null ? null : formatDistance(state.dueKm, unit, locale);
    const day = state.dueOn === null ? null : dayWords(state.dueOn, locale);
    return km && day
      ? tCare("due.or", { distance: km, time: day })
      : (km ?? day);
  };
  return (
    <div className={cn("overflow-x-auto rounded-lg border bg-card", className)}>
      <table className="w-full text-left text-sm" data-testid="due-table">
        <caption className="sr-only">{t("title")}</caption>
        <thead className="border-b text-muted-foreground">
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col" className="px-3 py-2 font-medium">
                {t(`column.${column}`)}
              </th>
            ))}
          </tr>
        </thead>
        {rows.map((row) => {
          const tasks = dueTasks(row.vehicle);
          return (
            <tbody
              key={row.vehicle.unitId}
              className="border-b last:border-b-0"
              data-testid="due-vehicle"
            >
              {tasks.map((task, i) => (
                <tr key={task.taskId}>
                  {i === 0 && (
                    <>
                      <th
                        scope="rowgroup"
                        rowSpan={tasks.length}
                        className="px-3 py-1 align-top font-normal"
                      >
                        <Link
                          href={row.href}
                          className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
                        >
                          {row.plate ?? tFleet("noPlate")}
                        </Link>
                        <Notes row={row} />
                      </th>
                      <td rowSpan={tasks.length} className={cell}>
                        {row.product}
                      </td>
                      {places && (
                        <td rowSpan={tasks.length} className={cell}>
                          {row.location}
                        </td>
                      )}
                    </>
                  )}
                  <td className={cell}>{taskName(tCare, task)}</td>
                  <td className={cell}>
                    <StateBadge state={task.state.state} />
                  </td>
                  <td className={cn(cell, "text-muted-foreground")}>
                    {countedWords(tCare, task.countedFrom, unit, locale)}
                  </td>
                  <td className={cell}>{dueAt(task)}</td>
                  <td className={cell}>
                    {stateWords(tCare, task.state, unit, locale)}
                  </td>
                </tr>
              ))}
            </tbody>
          );
        })}
      </table>
    </div>
  );
}
