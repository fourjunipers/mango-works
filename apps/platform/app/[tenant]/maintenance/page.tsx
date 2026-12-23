import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Search } from "lucide-react";
import { DueServices } from "@/components/care/due-services";
import { QrScanner } from "@/components/fleet/qr-scanner";
import { matchesUnit, UnitRow } from "@/components/fleet/unit-bits";
import { inputClass } from "@/components/form";
import { DueRenewals } from "@/components/maintenance/due-renewals";
import { PageHeader } from "@/components/page";
import { Button } from "@/components/ui/button";
import { requireTab } from "@/lib/access";
import {
  getFleet,
  getFleetRenewals,
  getReminderSettings,
} from "@/lib/fleet-data";
import { renewalsDueNow } from "@/lib/renewals";
import { dateInZone } from "@/lib/shop-time";
import { unitPath } from "@/lib/unit-path";
import { cn } from "@/lib/utils";

/** Matches listed before the page asks for a narrower search. */
const maintenanceLimit = 50;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Nav");
  return { title: t("maintenance") };
}

/**
 * Maintenance tab (SPEC › Staff app 4): find a bike by plate, frame or engine number,
 * or scan its QR sticker with the camera button beside the search (or with
 * the phone's own camera app: the sticker is a link). The
 * bike page has the odometer, status and downtime; a mechanic's result opens
 * the bike card (lib/unit-path.ts). The search also reads a bike's notes. The
 * due list shows the services due (fleet care 7), then the tax and insurance
 * renewals due or expired across the fleet, as the Dashboard lists them.
 */
export default async function MaintenancePage({
  params,
  searchParams,
}: PageProps<"/[tenant]/maintenance">) {
  const [{ tenant: slug }, query] = await Promise.all([params, searchParams]);
  const { membership } = await requireTab(slug, "maintenance");
  const { tenant, role } = membership;
  const [t, tDue, tCommon, locale, fleet, renewals, reminders] =
    await Promise.all([
      getTranslations("Maintenance"),
      getTranslations("FleetDue"),
      getTranslations("Common"),
      getLocale(),
      getFleet(tenant.id),
      getFleetRenewals(tenant.id),
      getReminderSettings(tenant.id),
    ]);
  const plate = typeof query.plate === "string" ? query.plate.trim() : "";
  const all = fleet.flatMap((model) =>
    model.units.map((unit) => ({ unit, modelName: model.name })),
  );
  // The renewals due or expired, for the vehicles still in the fleet: the
  // Dashboard's rule and order (lib/renewals.ts renewalsDueNow).
  const plates = new Map(all.map(({ unit }) => [unit.id, unit.plate] as const));
  const due = renewalsDueNow(
    renewals,
    new Map(all.map(({ unit }) => [unit.id, unit.status] as const)),
    dateInZone(new Date(), tenant.timezone),
    reminders.renewal_reminder_days,
  ).map((r) => ({ ...r, plate: plates.get(r.unit_id) ?? null }));
  // With no search: the bikes in maintenance, which is what a mechanic opens this for.
  const shown = plate
    ? all.filter(({ unit }) => matchesUnit(unit, plate))
    : all.filter(({ unit }) => unit.status === "maintenance");

  return (
    <>
      <PageHeader title={t("title")} />
      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <section aria-labelledby="find-bike" className="space-y-3">
          <h2 id="find-bike" className="text-lg font-semibold">
            {t("searchLabel")}
          </h2>
          <form
            role="search"
            action={`/${slug}/maintenance`}
            className="flex gap-2"
          >
            <label htmlFor="plate" className="sr-only">
              {t("searchPlaceholder")}
            </label>
            <input
              id="plate"
              name="plate"
              type="search"
              defaultValue={plate}
              placeholder={t("searchPlaceholder")}
              autoComplete="off"
              className={cn(inputClass, "flex-1")}
            />
            <Button type="submit" className="h-11 px-4">
              <Search aria-hidden />
              <span className="max-sm:sr-only">{tCommon("search")}</span>
            </Button>
            <QrScanner />
          </form>
          <p className="text-sm text-muted-foreground">{t("searchHelp")}</p>

          {plate && shown.length === 0 && (
            <p className="rounded-lg border bg-card p-4 text-muted-foreground">
              {t("noMatch", { query: plate })}
            </p>
          )}
          {shown.length > maintenanceLimit && (
            <p className="text-sm text-muted-foreground">
              {t("showingFirst", { count: maintenanceLimit })}
            </p>
          )}
          {shown.length > 0 && (
            <ul className="divide-y overflow-hidden rounded-lg border bg-card">
              {shown.slice(0, maintenanceLimit).map(({ unit, modelName }) => (
                <UnitRow
                  key={unit.id}
                  unit={unit}
                  href={unitPath(slug, role, unit.id)}
                  distanceUnit={tenant.distanceUnit}
                  locale={locale}
                  detail={modelName}
                />
              ))}
            </ul>
          )}
          <Link
            href={`/${slug}/fleet`}
            className="inline-flex min-h-11 items-center font-medium underline"
          >
            {t("openFleet")}
          </Link>
        </section>
        <section aria-labelledby="due-list" className="space-y-3">
          <h2 id="due-list" className="text-lg font-semibold">
            {t("due")}
          </h2>
          <section aria-labelledby="due-services" data-testid="due-services">
            <h3 id="due-services" className="mb-2 font-medium">
              {tDue("title")}
            </h3>
            <DueServices
              slug={slug}
              tenant={tenant}
              role={role}
              query={query}
              now={new Date()}
              plate={plate}
            />
          </section>
          <DueRenewals
            slug={slug}
            today={dateInZone(new Date(), tenant.timezone)}
            items={due}
          />
        </section>
      </div>
    </>
  );
}
