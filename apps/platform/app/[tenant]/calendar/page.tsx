import type { Metadata } from "next";
import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/page";
import { requireTab } from "@/lib/access";
import { canBooking } from "@/lib/booking-permissions";
import { readTimeline } from "@/lib/calendar-data";
import {
  parseDay,
  parseMonth,
  parseView,
  TIMELINE_DAYS,
} from "@/lib/gantt";
import { readShopOrderSettings } from "@/lib/order-data";
import { getPlaces } from "@/lib/order-list-data";
import {
  addCalendarDays,
  dateInZone,
  fromLocalInput,
  type CalendarDate,
} from "@/lib/shop-time";
import { cn } from "@/lib/utils";
import { Gantt } from "./gantt";
import { MonthCalendar } from "./month-calendar";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Calendar");
  return { title: t("title") };
}

const iso = (d: CalendarDate) =>
  `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;

const fromIso = (s: string): CalendarDate => {
  const [year, month, day] = s.split("-").map(Number);
  return { year, month, day };
};

/** The instant a calendar day starts in the shop's time zone. */
const startOf = (d: CalendarDate, timeZone: string) =>
  fromLocalInput(`${iso(d)}T00:00`, timeZone)!.getTime();

/**
 * The calendar (Phase 3 stage 11; plan §9): `?view=timeline` (the unit
 * timeline, two weeks from `from`, today by default) or `?view=month`
 * (`month=YYYY-MM`), for one place (`place`) or all. Every member reads it
 * (stage 7's timeline(): no customer for mechanics and drivers); owners,
 * managers and staff change bookings on the timeline, on a desktop.
 */
export default async function CalendarPage({
  params,
  searchParams,
}: PageProps<"/[tenant]/calendar">) {
  const { tenant: slug } = await params;
  const sp = await searchParams;
  const { membership } = await requireTab(slug, "calendar");
  const t = await getTranslations("Calendar");
  const tenantId = membership.tenant.id;
  const timeZone = membership.tenant.timezone;
  const canEdit = canBooking(membership.role, "assign");
  const view = parseView(sp.view);
  const now = new Date();
  const today = dateInZone(now, timeZone);
  const places = await getPlaces(tenantId);
  const place =
    typeof sp.place === "string" && places.some((p) => p.id === sp.place) ? sp.place : null;

  const href = (q: Record<string, string | null>) => {
    const all: Record<string, string | null> = { view, place, ...q };
    const s = new URLSearchParams(
      Object.entries(all).filter((e): e is [string, string] => !!e[1]),
    );
    return `/${slug}/calendar?${s.toString()}`;
  };

  const linkCls =
    "inline-flex h-11 items-center rounded-md border bg-card px-3 text-sm hover:bg-muted sm:h-9";
  const tabCls = (on: boolean) =>
    cn(
      "inline-flex h-11 items-center rounded-md px-3 text-sm sm:h-9",
      on ? "bg-primary text-primary-foreground" : "border bg-card hover:bg-muted",
    );

  const switcher = (
    <nav aria-label={t("views")} className="flex flex-wrap gap-2">
      <Link
        href={href({ view: "timeline", month: null })}
        className={tabCls(view === "timeline")}
        aria-current={view === "timeline" ? "page" : undefined}
      >
        {t("timeline")}
      </Link>
      <Link
        href={href({ view: "month", from: null })}
        className={tabCls(view === "month")}
        aria-current={view === "month" ? "page" : undefined}
      >
        {t("month")}
      </Link>
    </nav>
  );

  const placePicker =
    places.length > 1 ? (
      <nav aria-label={t("place")} className="flex flex-wrap gap-2">
        <Link href={href({ place: null })} className={tabCls(place === null)}>
          {t("allPlaces")}
        </Link>
        {places.map((p) => (
          <Link key={p.id} href={href({ place: p.id })} className={tabCls(place === p.id)}>
            {p.name}
          </Link>
        ))}
      </nav>
    ) : null;

  if (view === "month") {
    const asked = parseMonth(sp.month) ?? { year: today.year, month: today.month };
    const first: CalendarDate = { ...asked, day: 1 };
    const next: CalendarDate =
      asked.month === 12 ? { year: asked.year + 1, month: 1, day: 1 } : { ...asked, month: asked.month + 1, day: 1 };
    const prev: CalendarDate =
      asked.month === 1 ? { year: asked.year - 1, month: 12, day: 1 } : { ...asked, month: asked.month - 1, day: 1 };
    const timeline = await readTimeline(
      tenantId,
      new Date(startOf(first, timeZone)),
      new Date(startOf(next, timeZone)),
      place,
    );
    const ym = (d: CalendarDate) => iso(d).slice(0, 7);
    const title = new Intl.DateTimeFormat(await getLocale(), {
      timeZone: "UTC",
      month: "long",
      year: "numeric",
    });
    return (
      <>
        <PageHeader title={t("title")} actions={switcher} />
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Link href={href({ month: ym(prev) })} className={linkCls} rel="prev">
            {t("previousMonth")}
          </Link>
          <Link href={href({ month: null })} className={linkCls}>
            {t("thisMonth")}
          </Link>
          <Link href={href({ month: ym(next) })} className={linkCls} rel="next">
            {t("nextMonth")}
          </Link>
          <h2 className="ml-1 text-lg font-semibold" data-testid="month-title">
            {title.format(new Date(Date.UTC(asked.year, asked.month - 1, 1)))}
          </h2>
        </div>
        {placePicker && <div className="mb-4">{placePicker}</div>}
        {"ok" in timeline ? (
          <p role="alert" className="text-sm text-destructive">
            {t("notAllowed")}
          </p>
        ) : (
          <MonthCalendar
            slug={slug}
            timeline={timeline}
            year={asked.year}
            month={asked.month}
            timeZone={timeZone}
            canOpen={canEdit}
            today={iso(today)}
          />
        )}
      </>
    );
  }

  const startDay = (() => {
    const asked = parseDay(sp.from);
    return asked ? fromIso(asked) : today;
  })();
  const days = Array.from({ length: TIMELINE_DAYS + 1 }, (_, i) => {
    const d = addCalendarDays(startDay, i);
    return { day: iso(d), start: startOf(d, timeZone) };
  });
  const from = days[0].start;
  const to = days[TIMELINE_DAYS].start;
  const [timeline, settings] = await Promise.all([
    readTimeline(tenantId, new Date(from), new Date(to), place),
    readShopOrderSettings(tenantId),
  ]);

  return (
    <>
      <PageHeader title={t("title")} actions={switcher} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <Link href={href({ from: iso(addCalendarDays(startDay, -7)) })} className={linkCls} rel="prev">
          {t("previousWeek")}
        </Link>
        <Link href={href({ from: null })} className={linkCls}>
          {t("today")}
        </Link>
        <Link href={href({ from: iso(addCalendarDays(startDay, 7)) })} className={linkCls} rel="next">
          {t("nextWeek")}
        </Link>
      </div>
      {placePicker && <div className="mb-4">{placePicker}</div>}
      {"ok" in timeline ? (
        <p role="alert" className="text-sm text-destructive">
          {t("notAllowed")}
        </p>
      ) : (
        <Gantt
          slug={slug}
          timeline={timeline}
          from={from}
          to={to}
          days={days.slice(0, TIMELINE_DAYS)}
          timeZone={timeZone}
          nowIso={now.toISOString()}
          canEdit={canEdit}
          stepMinutes={settings.timeStepMinutes}
        />
      )}
    </>
  );
}
