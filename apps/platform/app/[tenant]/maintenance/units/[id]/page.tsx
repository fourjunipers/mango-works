import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";
import { Panel } from "@/components/action-form";
import { BackLink } from "@/components/back-link";
import { CardSaved, SavedNote } from "@/components/care/card-saved";
import { JobLines, loadJobs } from "@/components/care/jobs-section";
import { RenewalDates } from "@/components/care/renewal-dates";
import { StateBadge } from "@/components/care/state-badge";
import { UnitCardActions } from "@/components/care/unit-card-actions";
import { StatusBadge } from "@/components/fleet/unit-bits";
import { PageHeader } from "@/components/page";
import { buttonVariants } from "@/components/ui/button";
import { requireTab } from "@/lib/access";
import { countedWords, stateWords, taskName } from "@/lib/care-words";
import { formatDistance, fromKm } from "@/lib/distance";
import { getOneBasis } from "@/lib/due-data";
import {
  dueTasks,
  toTick,
  vehicleStates,
  type VehicleTask,
} from "@/lib/due-list";
import { hasLeftFleet } from "@/lib/fleet";
import {
  getFleet,
  getLocations,
  getReminderSettings,
  getUnit,
  getUnitRenewals,
} from "@/lib/fleet-data";
import { readShopOrderSettings } from "@/lib/order-data";
import { currentRenewals } from "@/lib/renewals";
import { canManageFleet, canSeeArea } from "@/lib/roles";
import { dateInZone, formatInstant } from "@/lib/shop-time";
import { mayChargeByUnit } from "@/lib/staff-charges";
import { getUnitBookings } from "@/lib/unit-bookings-data";
import { cn } from "@/lib/utils";

const uuid = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Nav");
  return { title: t("maintenance") };
}

/**
 * The bike card (docs/phase-1b-plan.md §4.2), made for a phone: what this
 * vehicle needs now, and the four things done to it most. Where a search
 * result and a sticker open for a mechanic (lib/unit-path.ts). Drivers have
 * no Maintenance tab, so no card. Every form is the vehicle page's own.
 */
export default async function BikeCardPage({
  params,
}: PageProps<"/[tenant]/maintenance/units/[id]">) {
  const { tenant: slug, id } = await params;
  const { membership } = await requireTab(slug, "maintenance");
  const { tenant, role } = membership;
  if (!uuid.test(id)) notFound();
  const now = new Date();
  const [
    t,
    tCare,
    tFleet,
    locale,
    unit,
    fleet,
    locations,
    basis,
    renewals,
    reminders,
    bookings,
    orderSettings,
  ] = await Promise.all([
    getTranslations("FleetDue"),
    getTranslations("FleetCare"),
    getTranslations("Fleet"),
    getLocale(),
    getUnit(tenant.id, id),
    getFleet(tenant.id),
    getLocations(tenant.id),
    getOneBasis(tenant.id, id),
    getUnitRenewals(tenant.id, id),
    getReminderSettings(tenant.id),
    getUnitBookings(tenant.id, id, now),
    readShopOrderSettings(tenant.id),
  ]);
  const product = fleet.find((model) => model.id === unit?.product_id);
  // Rental gear has no card: getFleet() has the vehicles' products only.
  if (!unit || !product) notFound();
  const zone =
    locations.find((place) => place.id === unit.location_id)?.timezone ??
    tenant.timezone;
  const jobs = await loadJobs({
    slug,
    tenant,
    role,
    unit,
    zone,
    stepMinutes: orderSettings.timeStepMinutes,
  });
  // Null when the jobs couldn't be read: that is said, never "no open jobs".
  const open = jobs.jobs?.filter((job) => job.status === "open") ?? null;
  const inUse = unit.status === "active" || unit.status === "maintenance";
  const vehicle = basis && vehicleStates(basis, now)[0];
  const due = vehicle ? dueTasks(vehicle) : [];
  const later = vehicle ? vehicle.tasks.slice(due.length) : [];
  // The ticks of a new job: only a task the form lists (one archived since
  // the states were read is not), and none that an open job still has to do.
  const onOpenJobs =
    open && new Set(open.flatMap((job) => job.tasks.map(({ id }) => id)));
  const listed = (ids: string[]) =>
    ids.filter((id) => jobs.shop.tasks.some((task) => task.id === id));
  const ticked = vehicle ? listed(toTick(vehicle, onOpenJobs)) : [];
  const held = vehicle
    ? listed(toTick(vehicle, new Set())).some((id) => onOpenJobs?.has(id))
    : false;
  const help = [
    ticked.length > 0 && t("card.ticked"),
    held && t("card.tickedOpen"),
    inUse && !open && t("card.tickedUnread"),
  ]
    .filter(Boolean)
    .join(" ");
  const out = bookings.find((booking) => booking.state === "out");

  const lines = (tasks: VehicleTask[], testId: string) => (
    <ul className="divide-y rounded-md border" data-testid={testId}>
      {tasks.map((task) => (
        <li key={task.taskId} className="space-y-1 p-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="min-w-0 font-medium break-words">
              {tCare("vehicle.line", {
                task: taskName(tCare, task),
                state: stateWords(
                  tCare,
                  task.state,
                  tenant.distanceUnit,
                  locale,
                ),
              })}
            </p>
            <StateBadge state={task.state.state} />
          </div>
          <p className="text-sm text-muted-foreground">
            {countedWords(tCare, task.countedFrom, tenant.distanceUnit, locale)}
          </p>
        </li>
      ))}
    </ul>
  );

  return (
    <CardSaved headingOf="card-jobs">
      <div className="mx-auto max-w-3xl">
        <BackLink href={`/${slug}/maintenance`} label={t("card.back")} />
        <PageHeader
          title={unit.plate ?? tFleet("noPlate")}
          intro={
            <span className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 break-words">{product.name}</span>
              <StatusBadge status={unit.status} />
              <span className="font-medium text-foreground">
                {formatDistance(
                  unit.current_odometer_km,
                  tenant.distanceUnit,
                  locale,
                )}
              </span>
            </span>
          }
        />
        <div className="space-y-4">
          {out && (
            <p
              data-testid="card-out"
              className="rounded-lg border border-highlight-border bg-highlight p-3 text-sm text-highlight-foreground"
            >
              {t(out.end < now ? "card.outLate" : "card.outUntil", {
                when: formatInstant(out.end, zone, locale),
              })}
            </p>
          )}
          <UnitCardActions
            shop={jobs.shop}
            odometer={String(
              fromKm(unit.current_odometer_km, tenant.distanceUnit),
            )}
            status={unit.status}
            showCost={canManageFleet(role)}
            inFleet={!hasLeftFleet(unit.status)}
            mayCharge={mayChargeByUnit(role)}
            ticked={ticked}
            help={help}
          />
          <Panel title={t("card.due")}>
            {!inUse ? (
              <p className="text-sm text-muted-foreground">
                {tCare("vehicle.gone")}
              </p>
            ) : !vehicle ? (
              <p role="alert">{t("failed")}</p>
            ) : (
              <div className="space-y-3">
                {vehicle.outUntil !== null && (
                  <p className="text-sm">{tCare("vehicle.out")}</p>
                )}
                {due.length > 0 ? (
                  lines(due, "card-due")
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {vehicle.tasks.length > 0
                      ? t("card.nothing")
                      : t("card.noTasks")}
                  </p>
                )}
                {later.length > 0 && (
                  <details>
                    <summary className="min-h-11 cursor-pointer py-2 text-sm font-medium">
                      {t("card.later", { count: later.length })}
                    </summary>
                    {lines(later, "card-later")}
                  </details>
                )}
              </div>
            )}
          </Panel>
          <Panel title={tFleet("renewals.title")}>
            <RenewalDates
              latest={currentRenewals(renewals).get(unit.id) ?? {}}
              today={dateInZone(now, zone)}
              reminderDays={reminders.renewal_reminder_days}
            />
          </Panel>
          <Panel id="card-jobs" title={t("card.jobs")}>
            <div className="space-y-2">
              {" "}
              {!open ? (
                <p role="alert">{t("card.jobsFailed")}</p>
              ) : open.length > 0 ? (
                <JobLines
                  loaded={jobs}
                  rows={open}
                  testId="open-jobs"
                  now={now}
                />
              ) : (
                <p className="text-sm text-muted-foreground">
                  {t("card.noJobs")}
                </p>
              )}
              <SavedNote place="jobs" />
            </div>{" "}
          </Panel>
          {unit.notes && (
            <Panel title={tFleet("unit.notes")}>
              <p className="break-words whitespace-pre-line">{unit.notes}</p>
            </Panel>
          )}
          {canSeeArea(role, "fleet") && (
            <Link
              href={`/${slug}/fleet/units/${unit.id}`}
              className={cn(
                buttonVariants({ variant: "outline" }),
                "h-11 w-full px-4 sm:w-auto",
              )}
            >
              {t("card.openFull")}
            </Link>
          )}
        </div>
      </div>
    </CardSaved>
  );
}
