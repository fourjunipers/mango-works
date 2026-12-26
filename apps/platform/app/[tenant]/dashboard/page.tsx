import type { Metadata } from "next";
import Link from "next/link";
import { CalendarDays } from "lucide-react";
import { getLocale, getTranslations } from "next-intl/server";
import { PageHeader, PlannedCard } from "@/components/page";
import { CashCard } from "@/components/cash/cash-card";
import { HoldingCard } from "@/components/reports/holding-card";
import { LateMails } from "@/components/mail/late-mails";
import { ShopMailReturned } from "@/components/mail/shop-mail";
import { SalesCard } from "@/components/reports/sales-card";
import { MotoMangosMark } from "@/components/brand/moto-mangos-mark";
import { RefreshButton } from "@/components/refresh-button";
import { canManageFleet } from "@/lib/roles";
import { readLateMails, readShopMail } from "@/lib/order-mail-data";
import { reviewNews } from "@/lib/vehicle-kinds";
import { requireTab } from "@/lib/access";
import {
  getFleet,
  getFleetRenewals,
  getReminderSettings,
} from "@/lib/fleet-data";
import { getOverdueAlerts } from "@/lib/overdue-alerts-data";
import { overdueItems } from "@/lib/overdue-alerts";
import { canBooking } from "@/lib/booking-permissions";
import { canCare } from "@/lib/care-permissions";
import { changedWords, stateWords, taskName } from "@/lib/care-words";
import { getShopBasis } from "@/lib/due-data";
import { lateOrder, serviceDay, vehicleStates } from "@/lib/due-list";
import { unitPath } from "@/lib/unit-path";
import { Chip } from "@/components/order/bits";
import { getTodayBoard } from "@/lib/today-board-data";
import { getPlaces } from "@/lib/order-list-data";
import {
  atRiskPickups,
  boardItems,
  reasonsOf,
  type BoardItem,
  type RiskReason,
} from "@/lib/today-board";
import { parseIsoDate, renewalsDueNow, renewalWindowEnd } from "@/lib/renewals";
import {
  buildBoard,
  dashboardTabs,
  parseDashboardTab,
  sectionsByTab,
  tabAlert,
  upcomingRange,
  type DashboardItem,
  type DashboardTab,
} from "@/lib/dashboard";
import {
  addCalendarDays,
  dateInZone,
  formatCalendarDate,
  type CalendarDate,
} from "@/lib/shop-time";
import { DashboardTabs, type DashboardTabView } from "./dashboard-tabs";

/**
 * Sections whose items are built: an empty one is good news ("Nothing
 * due."), not "arrives later". Pickups, returns, late returns and missed
 * pickups from the Today board (Phase 3 stage 10); renewals (Phase 1a);
 * services (fleet care 7).
 */
const builtSections = new Set<string>([
  "pickups",
  "returns",
  "overdueBikes",
  "missed",
  "servicesDue",
  "renewalsDue",
  "overdueMaintenance",
]);

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Nav");
  return { title: t("dashboard") };
}

/**
 * Dashboard tab (SPEC › Staff app 1): Today, Tomorrow, Upcoming and Late, in
 * the shop's time zone, with counts; Late highlighted when it isn't empty.
 * From Phase 3 stage 10 the orders' pickups and returns come from the Today
 * board (platform.today_board(), lib/today-board.ts), with the bookings at
 * risk above the tabs. A section not built yet says it comes in a later
 * update (lib/dashboard.ts keeps which phase fills each).
 */
export default async function DashboardPage({
  params,
  searchParams,
}: PageProps<"/[tenant]/dashboard">) {
  const [{ tenant: slug }, query] = await Promise.all([params, searchParams]);
  const { membership } = await requireTab(slug, "dashboard");
  const { tenant, role } = membership;
  // Drivers see no fleet care: no services, and no card for them.
  const care = canCare(role, "read");
  const [
    t,
    tFleet,
    locale,
    fleet,
    renewals,
    reminders,
    overdue,
    todayBoard,
    places,
    tCare,
    tDue,
    basis,
    lateMails,
    shopMail,
  ] = await Promise.all([
    getTranslations("Dashboard"),
    getTranslations("Fleet"),
    getLocale(),
    getFleet(tenant.id),
    getFleetRenewals(tenant.id),
    getReminderSettings(tenant.id),
    getOverdueAlerts(tenant.id),
    getTodayBoard(tenant.id),
    getPlaces(tenant.id),
    getTranslations("FleetCare"),
    getTranslations("FleetDue"),
    care ? getShopBasis(tenant.id) : null,
    canBooking(role, "orders") ? readLateMails(tenant.id) : [],
    canManageFleet(role) ? readShopMail(tenant.id) : null,
  ]);
  // A failed read is said on the cards it is missing from: never "Nothing due".
  const servicesFailed = care && !basis;
  // Owners, managers and staff open orders; mechanics and drivers see units
  // and dates only (the read leaves the customer out for them), and an item
  // opens its vehicle instead.
  const readsOrders = canBooking(membership.role, "orders");

  // Rendered on the server only, in the shop's zone, so it can't mismatch.
  const now = new Date();
  // What Moto Mangos decided about the shop's requests, for the people who
  // sent them: a rejection until it is dealt with, an approval for two weeks.
  const reviews = canManageFleet(membership.role)
    ? fleet.flatMap((model) => {
        const news = reviewNews(model, now);
        return news ? [{ model, news }] : [];
      })
    : [];
  const today = dateInZone(now, tenant.timezone);
  // Each phase adds its items here (orders, bikes, charges).
  // Tax and insurance: the current record of each kind per bike, from the
  // shop's first reminder day until it is renewed. Expired ones go under Late.
  const bikes = new Map(
    fleet.flatMap((model) =>
      model.units.map((unit) => [unit.id, unit] as const),
    ),
  );
  const renewalItems: DashboardItem[] = renewalsDueNow(
    renewals,
    new Map([...bikes].map(([id, unit]) => [id, unit.status] as const)),
    today,
    reminders.renewal_reminder_days,
  ).map((renewal) => ({
    id: `renewal-${renewal.id}`,
    kind: "renewal",
    date: parseIsoDate(renewal.expires_at),
    title: `${bikes.get(renewal.unit_id)?.plate ?? tFleet("noPlate")} · ${tFleet(`renewals.kind.${renewal.kind}`)}`,
    href: `/${slug}/fleet/units/${renewal.unit_id}`,
  }));
  // Services (fleet care 7): one item per vehicle, on its most urgent day at
  // its own place (serviceDay()), naming every task of it that is due.
  const productOf = new Map(
    fleet.flatMap((model) =>
      model.units.map((unit) => [unit.id, model.name] as const),
    ),
  );
  const vehicles = basis ? vehicleStates(basis, now) : [];
  // Late lists them as the due list does; a renewal stands by its date.
  const late = lateOrder(
    vehicles,
    new Map([...bikes].map(([id, unit]) => [id, unit.plate] as const)),
  );
  const serviceItems: DashboardItem[] = vehicles.flatMap((vehicle) => {
    const day = serviceDay(vehicle);
    if (!day) return [];
    return [
      {
        id: `service-${vehicle.unitId}`,
        kind: "service" as const,
        place: {
          tab: day.tab,
          section:
            day.tab === "late"
              ? ("overdueMaintenance" as const)
              : ("servicesDue" as const),
        },
        date: day.date ? parseIsoDate(day.date) : undefined,
        late: late.get(vehicle.unitId),
        title: [
          bikes.get(vehicle.unitId)?.plate ?? tFleet("noPlate"),
          productOf.get(vehicle.unitId),
        ]
          .filter(Boolean)
          .join(" · "),
        when: [
          ...day.tasks.flatMap((task) => [
            tCare("vehicle.line", {
              task: taskName(tCare, task),
              state: stateWords(tCare, task.state, tenant.distanceUnit, locale),
            }),
            changedWords(tCare, task.countedFrom, tenant.distanceUnit, locale),
          ]),
          vehicle.outUntil !== null && tDue("out"),
        ]
          .filter(Boolean)
          .join(" · "),
        href: unitPath(slug, role, vehicle.unitId),
      },
    ];
  });
  // The Today board (Phase 3 stage 10): pickups and returns in each tab,
  // late returns and missed pickups under Late, judged against now by
  // today_board(); a late return past the grace says how many days late
  // (stage 8's overdue_alerts()). A shop with no place yet has no board:
  // its late rentals alone, as before.
  const boardZone = todayBoard?.time_zone ?? tenant.timezone;
  const timeOf = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      timeZone: boardZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(iso));
  const dayTimeOf = (iso: string) =>
    new Intl.DateTimeFormat(locale, {
      timeZone: boardZone,
      weekday: "short",
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(iso));
  const orderItems = todayBoard
    ? boardItems(
        todayBoard,
        overdue,
        slug,
        {
          title: ({ product, number }) =>
            t("board.title", { item: product, number }),
          when: (item, late) => {
            if (item.kind === "pickup")
              return item.tab === "late"
                ? t("board.missedAt", { when: dayTimeOf(item.starts_at) })
                : t("board.pickupAt", { time: timeOf(item.starts_at) });
            if (item.tab !== "late")
              return t("board.returnAt", { time: timeOf(item.ends_at) });
            if (late === "grace")
              return t("board.lateInGrace", { when: dayTimeOf(item.ends_at) });
            if (late === "late" || late === null)
              return t("board.lateSince", { when: dayTimeOf(item.ends_at) });
            return t("board.lateBy", {
              when: dayTimeOf(item.ends_at),
              days: late.days,
            });
          },
          who: (item) =>
            [item.customer_name, item.customer_phone]
              .filter(Boolean)
              .join(" · "),
        },
        {
          now,
          places: new Map(places.map((p) => [p.id, p.name])),
        },
      ).map((item, i) =>
        readsOrders ? item : { ...item, href: unitHref(todayBoard.items[i]) },
      )
    : overdueItems(overdue, slug, (alert, item) =>
        t("overdue", {
          item,
          number: alert.order_number,
          days: alert.days_late,
        }),
      );
  function unitHref(item: BoardItem): string {
    const unit = item.units[0];
    return unit ? `/${slug}/fleet/units/${unit.unit_id}` : "";
  }
  const atRisk = todayBoard ? atRiskPickups(todayBoard) : [];
  const board = buildBoard(
    [...orderItems, ...serviceItems, ...renewalItems],
    today,
  );

  const shortDate = (date: CalendarDate) =>
    new Intl.DateTimeFormat(locale, {
      timeZone: "UTC",
      weekday: "short",
      day: "numeric",
      month: "short",
    }).format(new Date(Date.UTC(date.year, date.month - 1, date.day)));
  const range = upcomingRange(today);
  // Renewals are listed from the shop's first reminder day, further out than
  // the 7 days above, so their card says how far it reaches.
  const renewalEnd = renewalWindowEnd(today, reminders.renewal_reminder_days);
  const when: Record<DashboardTab, string> = {
    today: formatCalendarDate(today, locale),
    tomorrow: formatCalendarDate(addCalendarDays(today, 1), locale),
    upcoming: t("range", {
      from: shortDate(range.from),
      to: shortDate(range.to),
    }),
    late: t("lateIntro"),
  };
  const shopTime = new Intl.DateTimeFormat(locale, {
    timeZone: tenant.timezone,
    hour: "numeric",
    minute: "2-digit",
  }).format(now);

  const tabs: DashboardTabView[] = dashboardTabs.map((key) => {
    const { count, sections } = board[key];
    return {
      key,
      label: t(key),
      count,
      countLabel: t("count", { count }),
      alert: tabAlert(key, count),
      panel: (
        <>
          <p className="mb-3 text-sm text-muted-foreground">{when[key]}</p>
          {key === "late" && <LateMails slug={slug} mails={lateMails} />}
          <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {sectionsByTab[key].map(({ section }) => {
              if (section === "servicesDue" && !care) return null;
              const list = sections[section] ?? [];
              const title = t(`sections.${section}`);
              const failed =
                servicesFailed &&
                (section === "servicesDue" ||
                  section === "overdueMaintenance") ? (
                  <p role="alert" className="mt-2 text-sm">
                    {tDue("failed")}
                  </p>
                ) : null;
              // A built section (builtSections) that is empty says "Nothing
              // due.", unless the services in it could not be read.
              if (list.length === 0 && builtSections.has(section))
                return (
                  <section
                    key={section}
                    aria-label={title}
                    className="rounded-lg border bg-card p-4"
                  >
                    <h3 className="font-medium">{title}</h3>
                    {failed ?? (
                      <p className="mt-2 text-sm text-muted-foreground">
                        {t("noRenewals")}
                      </p>
                    )}
                  </section>
                );
              return list.length === 0 ? (
                <PlannedCard key={section} title={title} />
              ) : (
                <section
                  key={section}
                  aria-label={title}
                  className={
                    key === "late"
                      ? "min-w-0 rounded-lg border border-highlight-border bg-highlight p-4 text-highlight-foreground"
                      : "min-w-0 rounded-lg border bg-card p-4"
                  }
                >
                  <h3 className="font-medium">
                    {title} · {list.length}
                  </h3>
                  {key === "upcoming" &&
                    section === "renewalsDue" &&
                    renewalEnd && (
                      <p className="mt-1 text-sm text-muted-foreground">
                        {t("renewalsRange", { to: shortDate(renewalEnd) })}
                      </p>
                    )}
                  {failed}
                  <ul className="mt-2 divide-y">
                    {list.map((item) => {
                      const body = (
                        <>
                          <span className="min-w-0">
                            <span className="block [overflow-wrap:anywhere]">
                              {item.title}
                            </span>
                            {(item.when || item.where || item.who) && (
                              <span className="block text-sm [overflow-wrap:anywhere] opacity-80">
                                {[item.when, item.where, item.who]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </span>
                            )}
                            {(item.flags?.length ?? 0) > 0 && (
                              <span className="mt-1 flex flex-wrap gap-1">
                                {item.flags?.includes("atRisk") && (
                                  <Chip
                                    tone="bad"
                                    title={item.risks
                                      ?.map((r) =>
                                        t(`board.reasons.${r as RiskReason}`),
                                      )
                                      .join(", ")}
                                  >
                                    {t("board.flags.atRisk")}
                                  </Chip>
                                )}
                                {item.flags?.includes("shortage") && (
                                  <Chip tone="highlight">
                                    {t("board.flags.shortage")}
                                  </Chip>
                                )}
                              </span>
                            )}
                          </span>
                          {item.date &&
                            (key === "upcoming" || key === "late") && (
                              <span className="shrink-0 text-sm">
                                {shortDate(item.date)}
                              </span>
                            )}
                        </>
                      );
                      const row =
                        "flex min-h-11 items-center justify-between gap-3 py-2";
                      return (
                        <li
                          key={item.id}
                          data-testid="board-item"
                          data-kind={item.kind}
                        >
                          {item.href ? (
                            <Link
                              href={item.href}
                              className={`${row} hover:underline`}
                            >
                              {body}
                            </Link>
                          ) : (
                            <div className={row}>{body}</div>
                          )}
                        </li>
                      );
                    })}
                  </ul>
                </section>
              );
            })}
          </div>
        </>
      ),
    };
  });

  return (
    <>
      <PageHeader
        title={t("title")}
        intro={t("shopTime", { time: shopTime, zone: tenant.timezone })}
        actions={
          <>
            <Link
              href={`/${tenant.slug}/calendar`}
              data-testid="calendar-link"
              className="inline-flex h-11 items-center gap-1.5 rounded-md border bg-card px-3 text-sm hover:bg-muted sm:h-9"
            >
              <CalendarDays aria-hidden className="size-4" />
              {t("calendar")}
            </Link>
            <RefreshButton />
          </>
        }
      />
      <ShopMailReturned slug={tenant.slug} mail={shopMail} />
      <CashCard tenant={tenant} role={membership.role} places={places} />
      <HoldingCard tenant={tenant} role={role} />
      <SalesCard tenant={tenant} role={role} />
      {reviews.length > 0 && (
        <section
          aria-labelledby="moto-mangos-news"
          className="mb-5 rounded-lg border bg-card p-4"
        >
          <h2
            id="moto-mangos-news"
            className="mb-2 flex items-center gap-2 font-semibold"
          >
            <MotoMangosMark className="size-6" />
            {t("motoMangos.title")}
          </h2>
          <ul className="divide-y">
            {reviews.map(({ model, news }) => (
              <li key={model.id}>
                <Link
                  href={`/${slug}/products/${model.id}?tab=moto-mangos`}
                  className="flex min-h-11 flex-wrap items-center justify-between gap-x-4 py-2 text-sm hover:underline"
                >
                  <span className="font-medium">{model.name}</span>
                  <span
                    className={
                      news === "added" ? "text-emerald-800" : "text-amber-800"
                    }
                  >
                    {t(`motoMangos.${news}`)}
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
      {atRisk.length > 0 && (
        <section
          aria-labelledby="board-at-risk"
          data-testid="board-at-risk"
          className="mb-5 rounded-lg border border-destructive/40 bg-destructive/5 p-4"
        >
          <h2 id="board-at-risk" className="font-semibold">
            {t("board.atRiskTitle")} · {atRisk.length}
          </h2>
          <p className="mt-1 text-sm">
            {t("board.atRiskIntro", { count: atRisk.length })}{" "}
            {reasonsOf(atRisk)
              .map((r) => t(`board.reasons.${r}`))
              .join(", ")}
          </p>
          {readsOrders && (
            <Link
              href={`/${slug}/orders?atRisk=1`}
              className="mt-2 inline-flex min-h-11 items-center text-sm font-medium underline"
            >
              {t("board.atRiskOpen")}
            </Link>
          )}
        </section>
      )}
      <DashboardTabs
        tabs={tabs}
        initial={parseDashboardTab(query.view)}
        label={t("tabsLabel")}
      />
    </>
  );
}
