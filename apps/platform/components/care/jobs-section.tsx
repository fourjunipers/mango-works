import { getLocale, getTranslations } from "next-intl/server";
import { Panel } from "@/components/action-form";
import { getServiceTasks } from "@/lib/care-data";
import { canCare, mayJobCost, mayRenewalCost } from "@/lib/care-permissions";
import { dayWords, taskName } from "@/lib/care-words";
import { formatDistance } from "@/lib/distance";
import { hasLeftFleet, type UnitStatus } from "@/lib/fleet";
import { getMemberNames } from "@/lib/fleet-data";
import { getJobCostSettings, readUnitJobs, type UnitJob } from "@/lib/job-data";
import { formatMoney } from "@/lib/money";
import type { Role } from "@/lib/roles";
import type { TenantSummary } from "@/lib/session";
import { formatInstant } from "@/lib/shop-time";
import { cn } from "@/lib/utils";
import { JobButton, VoidJobButton, type JobShop } from "./job-form";

/** Finished and voided jobs shown before "earlier jobs". */
const SHOWN = 5;

type JobsOf = {
  slug: string;
  tenant: TenantSummary;
  role: Role;
  unit: { id: string; status: string; current_odometer_km: number };
  zone: string;
  stepMinutes: number;
};

/**
 * A vehicle's jobs, and what the job forms need of the shop. `jobs` is null
 * when they couldn't be read: the forms open all the same, and the page says
 * so.
 */
export async function loadJobs({
  slug,
  tenant,
  role,
  unit,
  zone,
  stepMinutes,
}: JobsOf) {
  const [tCare, locale, jobs, tasks, members, settings] = await Promise.all([
    getTranslations("FleetCare"),
    getLocale(),
    readUnitJobs(tenant.id, unit.id),
    getServiceTasks(tenant.id),
    getMemberNames(tenant.id),
    getJobCostSettings(tenant.id),
  ]);
  const mayCost = mayJobCost(role, settings);
  const named = tasks.map((task) => ({
    id: task.id,
    name: taskName(tCare, task),
    archived: task.archived,
  }));
  const shop: JobShop = {
    slug,
    unitId: unit.id,
    unit: tenant.distanceUnit,
    currency: tenant.currency,
    zone,
    currentKm: unit.current_odometer_km,
    tasks: named
      .filter((task) => !task.archived)
      .map(({ id, name }) => ({ id, name })),
    members: [...members]
      .map(([id, name]) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, locale)),
    mayCost,
    mayVoid: canCare(role, "void"),
    stepMinutes,
  };
  return {
    shop,
    jobs,
    named,
    members,
    role,
    tenant,
    renewalCost: mayRenewalCost(role, settings),
  };
}
export type LoadedJobs = Awaited<ReturnType<typeof loadJobs>>;

/** Some of a vehicle's jobs, one line each with its buttons. */
export async function JobLines({
  loaded: { shop, named, members, role, tenant },
  rows,
  testId,
  now,
}: {
  loaded: LoadedJobs;
  rows: UnitJob[];
  testId: string;
  now: Date;
}) {
  const [t, locale] = await Promise.all([
    getTranslations("FleetJobs"),
    getLocale(),
  ]);
  const { zone, mayCost } = shop;
  const mayWork = canCare(role, "job");
  const at = (moment: string) => formatInstant(new Date(moment), zone, locale);
  const money = (minor: number) => formatMoney(minor, tenant.currency, locale);

  const line = (job: UnitJob) => {
    const has = named.filter(({ id }) => job.tasks.some((x) => x.id === id));
    const name = has.map((task) => task.name).join(", ") || t("noteOnly");
    const { hold } = job;
    const done =
      job.doneOn && job.km !== null
        ? t("doneLine", {
            day: dayWords(job.doneOn, locale),
            distance: formatDistance(job.km, tenant.distanceUnit, locale),
          })
        : "";
    const by =
      job.doneByKind === "garage"
        ? job.garage
          ? t("byGarageNamed", { name: job.garage })
          : t("byGarage")
        : job.doneByKind === "in_house"
          ? job.doneByUser
            ? t("by", { name: members.get(job.doneByUser) ?? t("byLeft") })
            : t("byTeam")
          : null;
    const costs = mayCost
      ? [
          job.parts === null
            ? null
            : t("partsLine", { amount: money(job.parts) }),
          job.labour === null
            ? null
            : t("labourLine", { amount: money(job.labour) }),
        ].filter(Boolean)
      : [];
    const holdWords = !hold
      ? null
      : !hold.running
        ? t("hold.ended", { until: at(hold.until!) })
        : [
            new Date(hold.from) > now &&
              t("hold.later", { from: at(hold.from) }),
            hold.until
              ? t("hold.until", { until: at(hold.until) })
              : t("hold.untilClosed"),
          ]
            .filter(Boolean)
            .join(" ");
    const forForm = {
      ...job,
      // Costs never travel to someone who may not see them, whatever was read.
      parts: mayCost ? job.parts : null,
      labour: mayCost ? job.labour : null,
      name,
      done,
      oldTasks: has
        .filter((task) => task.archived)
        .map(({ id, name }) => ({ id, name })),
    };
    return (
      <li key={job.id} className="space-y-1 p-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p
            className={cn(
              "min-w-0 text-base font-medium break-words",
              job.status === "void" && "text-muted-foreground line-through",
            )}
          >
            {name}
          </p>
          {job.status !== "done" && (
            <span
              className={cn(
                "inline-flex shrink-0 rounded-full px-2 py-0.5 text-xs font-medium",
                job.status === "open"
                  ? "bg-highlight text-highlight-foreground"
                  : "bg-muted text-muted-foreground",
              )}
            >
              {t(job.status === "open" ? "open" : "voided")}
            </span>
          )}
        </div>
        <p>
          {job.status === "open"
            ? t("since", { when: at(job.openedAt) })
            : done || t("neverDone", { when: at(job.closedAt!) })}
        </p>
        {holdWords && <p>{holdWords}</p>}
        {job.notes && (
          <p className="break-words whitespace-pre-line">{job.notes}</p>
        )}
        {by && <p className="break-words text-muted-foreground">{by}</p>}
        {costs.length > 0 && (
          <p className="text-muted-foreground">{costs.join(" · ")}</p>
        )}
        {job.status === "void" && job.voidReason && (
          <p className="break-words text-muted-foreground">
            {t("voidedWhy", { reason: job.voidReason })}
          </p>
        )}
        {mayWork && job.status !== "void" && (
          <div className="flex flex-wrap gap-2 pt-1">
            {job.status === "open" && (
              <JobButton use="close" shop={shop} job={forForm} primary />
            )}
            <JobButton use="edit" shop={shop} job={forForm} />
            {canCare(role, "void") && (
              <VoidJobButton shop={shop} job={forForm} />
            )}
          </div>
        )}
      </li>
    );
  };

  return (
    <ul className="divide-y rounded-md border" data-testid={testId}>
      {rows.map(line)}
    </ul>
  );
}

/**
 * A vehicle's maintenance (docs/phase-1b-plan.md §2.3, §4.1): its open jobs
 * first, then the log, newest first. Everyone but drivers reads it, logs a
 * job and starts, changes and closes one; owners and managers void. A cost
 * is there only for those who may see it: the database gives it to no one
 * else.
 */
export async function JobsSection({ now, ...of }: JobsOf & { now: Date }) {
  const [t, loaded] = await Promise.all([
    getTranslations("FleetJobs"),
    loadJobs(of),
  ]);
  const { shop } = loaded;
  const jobs = loaded.jobs ?? [];
  const mayWork = canCare(of.role, "job");
  const open = jobs.filter((job) => job.status === "open");
  const log = jobs.filter((job) => job.status !== "open");
  const older = log.slice(SHOWN);
  const list = (rows: UnitJob[], testId: string) => (
    <JobLines loaded={loaded} rows={rows} testId={testId} now={now} />
  );
  return (
    <Panel title={t("title")} intro={t("intro")}>
      <div className="space-y-4">
        {mayWork && (
          <div className="flex flex-wrap gap-2">
            <JobButton use="log" shop={shop} primary />
            {/* A vehicle that has left the fleet takes no new job. */}
            {!hasLeftFleet(of.unit.status as UnitStatus) && (
              <JobButton use="start" shop={shop} />
            )}
          </div>
        )}
        {!loaded.jobs && <p role="alert">{t("failed")}</p>}
        {loaded.jobs?.length === 0 && (
          <p className="text-sm text-muted-foreground">{t("none")}</p>
        )}
        {open.length > 0 && list(open, "open-jobs")}
        {log.length > 0 && list(log.slice(0, SHOWN), "job-log")}
        {older.length > 0 && (
          <details>
            <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">
              {t("more", { count: older.length })}
            </summary>
            {list(older, "older-jobs")}
          </details>
        )}
      </div>
    </Panel>
  );
}
