import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Panel } from "@/components/action-form";
import { buttonVariants } from "@/components/ui/button";
import {
  getLastDone,
  getScheduleRows,
  getServiceTasks,
  getUnitBasis,
  getWarnings,
} from "@/lib/care-data";
import { canCare } from "@/lib/care-permissions";
import {
  countedWords,
  everyWords,
  stateWords,
  taskName,
  worstFirst,
} from "@/lib/care-words";
import type { Role } from "@/lib/roles";
import { serviceStatesFromBasis } from "@/lib/service-basis";
import type { TenantSummary } from "@/lib/session";
import { cn } from "@/lib/utils";
import { LastDoneButton, OwnScheduleButton } from "./service-actions";

const badge = {
  overdue: "bg-destructive/10 text-destructive",
  due: "bg-amber-100 text-amber-900 dark:bg-amber-950 dark:text-amber-200",
  due_soon: "bg-highlight text-highlight-foreground",
  fine: "bg-muted text-muted-foreground",
} as const;

/**
 * What is due on one vehicle (docs/phase-1b-plan.md §4.1): every task with
 * a schedule here, worst first, in words, and what it is counted from.
 * Everyone but drivers reads it. Owners, managers and mechanics enter "last
 * done"; owners and managers give the vehicle its own schedule. It never
 * blocks anything.
 */
export async function ServiceSection({
  slug,
  tenant,
  role,
  unit,
  productName,
  now,
}: {
  slug: string;
  tenant: TenantSummary;
  role: Role;
  unit: { id: string; product_id: string; status: string };
  productName: string;
  now: Date;
}) {
  const [t, locale] = await Promise.all([
    getTranslations("FleetCare"),
    getLocale(),
  ]);
  // The vehicles service_basis() answers for; any other has nothing due.
  if (unit.status !== "active" && unit.status !== "maintenance")
    return (
      <Panel title={t("vehicle.title")}>
        <p className="text-sm text-muted-foreground">{t("vehicle.gone")}</p>
      </Panel>
    );

  const setup = canCare(role, "setup");
  const mayEnter = canCare(role, "last_done");
  const [basis, tasks, ownRows, productRows, lastDone, warnings] =
    await Promise.all([
      getUnitBasis(tenant.id, unit.id),
      getServiceTasks(tenant.id),
      getScheduleRows(tenant.id, { unit_id: unit.id }),
      getScheduleRows(tenant.id, { product_id: unit.product_id }),
      mayEnter
        ? getLastDone(tenant.id, unit.id)
        : ({} as Awaited<ReturnType<typeof getLastDone>>),
      getWarnings(tenant.id),
    ]);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const rows = worstFirst(
    serviceStatesFromBasis(basis, now).flatMap((row) => {
      const task = byId.get(row.taskId);
      return task ? [{ ...row, task, position: task.position }] : [];
    }),
  );
  const shown = new Set(rows.map((row) => row.taskId));
  const others = tasks.filter((task) => !task.archived && !shown.has(task.id));
  const productHasSchedule = Object.entries(productRows).some(
    ([taskId, row]) => row.enabled && byId.get(taskId)?.archived === false,
  );
  const distanceUnit = tenant.distanceUnit;
  const own = (task: { id: string; code: string | null; name: string | null }) => (
    <OwnScheduleButton
      slug={slug}
      unitId={unit.id}
      task={{ id: task.id, name: taskName(t, task) }}
      own={ownRows[task.id] ?? null}
      product={productRows[task.id] ?? null}
      unit={distanceUnit}
      warnings={{
        km: warnings.service_warn_km,
        days: warnings.service_warn_days,
      }}
    />
  );

  return (
    <Panel title={t("vehicle.title")}>
      {basis.units.some(({ out_until }) => out_until !== null) && (
        <p className="mb-3 text-sm">{t("vehicle.out")}</p>
      )}
      {rows.length === 0 ? (
        <div className="space-y-3">
          <p className="text-sm text-muted-foreground">
            {productHasSchedule
              ? t("vehicle.emptyOwn")
              : t("vehicle.empty", { product: productName })}
          </p>
          {setup && !productHasSchedule && (
            <Link
              href={`/${slug}/products/${unit.product_id}?tab=service`}
              className={cn(buttonVariants({ variant: "outline" }), "h-11 px-4")}
            >
              {t("vehicle.setSchedule")}
            </Link>
          )}
        </div>
      ) : (
        <ul className="divide-y rounded-md border" data-testid="service-tasks">
          {rows.map((row) => {
            const name = taskName(t, row.task);
            const schedule = basis.schedules[row.scheduleId]!;
            return (
              <li key={row.taskId} className="space-y-1 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="min-w-0 font-medium break-words">
                    {t("vehicle.line", {
                      task: name,
                      state: stateWords(t, row.state, distanceUnit, locale),
                    })}
                  </p>
                  <span
                    className={cn(
                      "inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium",
                      badge[row.state.state],
                    )}
                  >
                    {t(`state.${row.state.state}`)}
                  </span>
                </div>
                <p className="text-sm text-muted-foreground">
                  {everyWords(t, schedule, distanceUnit, locale)}
                  {schedule.on === "unit" && ` ${t("vehicle.ownSchedule")}`}
                </p>
                <p className="text-sm text-muted-foreground">
                  {countedWords(t, row.countedFrom, distanceUnit, locale)}
                </p>
                {(mayEnter || setup) && (
                  <div className="flex flex-wrap gap-2 pt-1">
                    {mayEnter && (
                      <LastDoneButton
                        slug={slug}
                        unitId={unit.id}
                        task={{ id: row.taskId, name }}
                        entry={lastDone[row.taskId] ?? null}
                        today={row.state.today}
                        unit={distanceUnit}
                      />
                    )}
                    {setup && own(row.task)}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {setup && others.length > 0 && (
        <details className="mt-4">
          <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">
            {t("vehicle.others", { count: others.length })}
          </summary>
          <ul className="divide-y rounded-md border">
            {others.map((task) => (
              <li
                key={task.id}
                className="flex flex-wrap items-center justify-between gap-2 p-3"
              >
                <div className="min-w-0 text-sm">
                  <p className="font-medium break-words">{taskName(t, task)}</p>
                  <p className="text-muted-foreground">
                    {t(
                      ownRows[task.id]
                        ? "vehicle.notHere"
                        : "vehicle.noSchedule",
                    )}
                  </p>
                </div>
                {own(task)}
              </li>
            ))}
          </ul>
        </details>
      )}
    </Panel>
  );
}
