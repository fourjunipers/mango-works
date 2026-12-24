import Link from "next/link";
import { getTranslations } from "next-intl/server";
import { ChevronDown } from "lucide-react";
import { Field, inputClass } from "@/components/form";
import { Button, buttonVariants } from "@/components/ui/button";
import { canCare } from "@/lib/care-permissions";
import { taskName } from "@/lib/care-words";
import { getShopBasis, getShopOpenJobs } from "@/lib/due-data";
import {
  dueStates,
  dueVehicles,
  filterDue,
  noDueFilter,
  parseDueFilter,
  vehicleStates,
  withoutSchedule,
} from "@/lib/due-list";
import { getFleet, getLocations } from "@/lib/fleet-data";
import type { Role } from "@/lib/roles";
import type { TenantSummary } from "@/lib/session";
import { unitPath } from "@/lib/unit-path";
import { cn } from "@/lib/utils";
import { DueLines, DueTable, type DueRow } from "./due-list";

/** Vehicles listed on the Maintenance page; its own page lists them all. */
const SHOWN = 50;

/**
 * What is due across the shop (docs/phase-1b-plan.md §4.2, §4.3): one line
 * per vehicle with a service overdue, due or due soon, with filters. On the
 * Maintenance page it is a part of the page (`full` false); on its own page
 * a computer shows it as a table. A failed read says so, and is never an
 * empty list. For those who may read fleet care: the page asks first.
 */
export async function DueServices({
  slug,
  tenant,
  role,
  query,
  now,
  full = false,
  plate = "",
}: {
  slug: string;
  tenant: TenantSummary;
  role: Role;
  query: Record<string, string | string[] | undefined>;
  now: Date;
  full?: boolean;
  /** The Maintenance page's search, which a filter keeps. */
  plate?: string;
}) {
  const [t, tCare, basis, jobs, fleet, locations] = await Promise.all([
    getTranslations("FleetDue"),
    getTranslations("FleetCare"),
    getShopBasis(tenant.id),
    getShopOpenJobs(tenant.id),
    getFleet(tenant.id),
    getLocations(tenant.id),
  ]);
  if (!basis)
    return (
      <p role="alert" className="rounded-lg border bg-card p-4">
        {t("failed")}
      </p>
    );

  const units = new Map(
    fleet.flatMap((product) =>
      product.units.map(
        (unit) =>
          [unit.id, { plate: unit.plate, product: product.name }] as const,
      ),
    ),
  );
  const places = new Map(locations.map((place) => [place.id, place]));
  const several = locations.length > 1;
  const all = dueVehicles(
    vehicleStates(basis, now),
    new Map([...units].map(([id, { plate }]) => [id, plate] as const)),
  );
  const tasks = Object.entries(basis.tasks)
    .sort(([, a], [, b]) => a.position - b.position)
    .map(([id, task]) => ({ id, name: taskName(tCare, task) }));
  const filter = parseDueFilter(query, {
    tasks: tasks.map(({ id }) => id),
    locations: several ? locations.map(({ id }) => id) : [],
  });
  const filters = Object.values(filter).filter(Boolean).length;
  const found = filters > 0 ? filterDue(all, filter) : all;
  const shown = full ? found : found.slice(0, SHOWN);
  const rows: DueRow[] = shown.map((vehicle) => ({
    vehicle,
    // One added since the fleet was read is listed all the same.
    plate: units.get(vehicle.unitId)?.plate ?? null,
    product: units.get(vehicle.unitId)?.product ?? "",
    location: several ? (places.get(vehicle.locationId)?.name ?? null) : null,
    zone: places.get(vehicle.locationId)?.timezone ?? tenant.timezone,
    jobs: jobs?.get(vehicle.unitId) ?? [],
    href: unitPath(slug, role, vehicle.unitId),
  }));
  const without = withoutSchedule(basis);
  const here = full ? `/${slug}/maintenance/due` : `/${slug}/maintenance`;
  const address = (path: string, keepPlate: boolean, keepFilter: boolean) => {
    const search = new URLSearchParams();
    if (keepPlate && plate) search.set("plate", plate);
    for (const [name, value] of Object.entries(
      keepFilter ? filter : noDueFilter,
    ))
      if (value) search.set(name, value);
    const text = search.toString();
    return text ? `${path}?${text}` : path;
  };
  const select = (
    name: "state" | "task" | "location",
    options: { id: string; name: string }[],
  ) => (
    <Field id={`due-${name}`} label={t(`filter.${name}`)}>
      <select
        id={`due-${name}`}
        name={name}
        defaultValue={filter[name]}
        className={inputClass}
      >
        <option value="">{t("filter.any")}</option>
        {options.map((option) => (
          <option key={option.id} value={option.id}>
            {option.name}
          </option>
        ))}
      </select>
    </Field>
  );

  // Known from what vehicles in use count from: a product may have a schedule
  // all the same, with no vehicle in use under it.
  if (Object.keys(basis.schedules).length === 0)
    return (
      <div>
        <p className="text-sm text-muted-foreground">{t("noSchedule")}</p>
        {canCare(role, "setup") && (
          <Link
            href={`/${slug}/products`}
            className="inline-flex min-h-11 items-center font-medium underline"
          >
            {t("setSchedule")}
          </Link>
        )}
      </div>
    );
  return (
    <div className="space-y-3">
      {all.length > 0 && (
        <details
          // A new view redraws the form, so its fields show the view on screen.
          key={JSON.stringify(filter)}
          open={full || filters > 0}
          className="rounded-lg border bg-card px-3"
        >
          <summary className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
            <ChevronDown aria-hidden className="size-4" />
            {t("filter.title", { count: filters })}
          </summary>
          <form action={here} className="space-y-3 pt-1 pb-3">
            {!full && plate && (
              <input type="hidden" name="plate" value={plate} />
            )}
            <div className="grid gap-3 sm:grid-cols-3">
              {select(
                "state",
                dueStates.map((id) => ({ id, name: tCare(`state.${id}`) })),
              )}
              {select("task", tasks)}
              {several && select("location", locations)}
            </div>
            <div className="flex flex-wrap gap-2">
              <Button type="submit" variant="outline" className="h-11 px-4">
                {t("filter.apply")}
              </Button>
              {filters > 0 && (
                <Link
                  href={address(here, true, false)}
                  className={cn(
                    buttonVariants({ variant: "ghost" }),
                    "h-11 px-4",
                  )}
                >
                  {t("filter.reset")}
                </Link>
              )}
            </div>
          </form>
        </details>
      )}
      {!jobs && (
        <p role="alert" className="text-sm">
          {t("jobsFailed")}
        </p>
      )}
      {found.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          {t(all.length > 0 ? "noneMatch" : "none")}
        </p>
      ) : (
        <>
          <p className="text-sm text-muted-foreground">
            {t("count", { count: found.length })}
            {rows.length < found.length &&
              ` · ${t("showing", { count: rows.length })}`}
          </p>
          <DueLines
            rows={rows}
            unit={tenant.distanceUnit}
            className={full ? "lg:hidden" : undefined}
          />
          {full && (
            <DueTable
              rows={rows}
              unit={tenant.distanceUnit}
              places={several}
              className="max-lg:hidden"
            />
          )}
        </>
      )}
      {without > 0 && (
        <p className="text-sm text-muted-foreground">
          {t("without", { count: without })}
        </p>
      )}
      {!full && all.length > 0 && (
        <Link
          href={address(`/${slug}/maintenance/due`, false, true)}
          className="inline-flex min-h-11 items-center font-medium underline"
        >
          {t("openList")}
        </Link>
      )}
    </div>
  );
}
