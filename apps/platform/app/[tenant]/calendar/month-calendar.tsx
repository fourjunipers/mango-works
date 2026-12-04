import Link from "next/link";
import { getLocale, getTranslations } from "next-intl/server";
import { Plate } from "@/components/order/bits";
import { dayItems, monthWeeks, type DayItem, type Timeline } from "@/lib/gantt";
import { cn } from "@/lib/utils";

/**
 * The month calendar (Phase 3 stage 11; plan §9 "Month calendar"):
 * pickups and returns per day in the shop's time zone, each said in words
 * ("Pickup", "Return") with its order number, vehicle and time. A grid from
 * 768 px; a list of the days with something on them below that. It only
 * reads: bookings are changed on the timeline or the order page. Tapping
 * one opens its order (owners, managers and staff).
 */
export async function MonthCalendar({
  slug,
  timeline,
  year,
  month,
  timeZone,
  canOpen,
  today,
}: {
  slug: string;
  timeline: Timeline;
  year: number;
  month: number;
  timeZone: string;
  canOpen: boolean;
  today: string;
}) {
  const t = await getTranslations("Calendar");
  const locale = await getLocale();
  const items = dayItems(timeline, timeZone);
  const weeks = monthWeeks(year, month);
  const time = new Intl.DateTimeFormat(locale, {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const dayLong = new Intl.DateTimeFormat(locale, {
    timeZone: "UTC",
    weekday: "long",
    day: "numeric",
    month: "long",
  });
  const weekday = new Intl.DateTimeFormat(locale, { timeZone: "UTC", weekday: "short" });
  // 2024-01-01 was a Monday.
  const weekdays = Array.from({ length: 7 }, (_, i) =>
    weekday.format(new Date(Date.UTC(2024, 0, 1 + i))),
  );
  const inMonth = (day: string) =>
    day.startsWith(`${year}-${String(month).padStart(2, "0")}-`);

  const entry = (x: DayItem, compact: boolean) => {
    const words = [
      t(x.kind === "pickup" ? "pickup" : "return"),
      time.format(new Date(x.at)),
      x.number !== null ? `#${x.number}` : t("held"),
    ].join(" ");
    const body = (
      <>
        <span className="font-medium">{words}</span>
        <span className="flex min-w-0 items-center gap-1 text-muted-foreground">
          {x.plate && <Plate>{x.plate}</Plate>}
          <span className="truncate">
            {compact ? x.productName : [x.productName, x.customerName].filter(Boolean).join(" · ")}
          </span>
        </span>
      </>
    );
    const cls = cn(
      "flex flex-col gap-0.5 rounded border-l-4 px-1.5 py-1 text-xs",
      x.kind === "pickup" ? "border-l-primary bg-primary/5" : "border-l-muted-foreground bg-muted/50",
    );
    return canOpen && x.orderId ? (
      <Link href={`/${slug}/orders/${x.orderId}`} className={cn(cls, "hover:bg-muted")}>
        {body}
      </Link>
    ) : (
      <div className={cls}>{body}</div>
    );
  };

  const listDays = [...items.keys()].filter(inMonth).sort();

  return (
    <>
      <div className="hidden overflow-hidden rounded-lg border bg-card md:block" data-testid="month-grid">
        <div className="grid grid-cols-7 border-b bg-muted/40 text-xs font-medium">
          {weekdays.map((w) => (
            <div key={w} className="px-2 py-1.5">
              {w}
            </div>
          ))}
        </div>
        {weeks.map((week, i) => (
          <div key={i} className="grid grid-cols-7 border-b last:border-b-0">
            {week.map((day, j) => (
              <div
                key={day ?? `x${j}`}
                data-testid={day ? `day-${day}` : undefined}
                className={cn(
                  "min-h-28 border-r p-1 last:border-r-0",
                  !day && "bg-muted/30",
                  day === today && "bg-primary/5",
                )}
              >
                {day && (
                  <>
                    <p className={cn("mb-1 text-xs", day === today && "font-semibold")}>
                      {Number(day.slice(8))}
                      {day === today && ` · ${t("today")}`}
                    </p>
                    <div className="flex flex-col gap-1">
                      {(items.get(day) ?? []).map((x, k) => (
                        <div key={k}>{entry(x, true)}</div>
                      ))}
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        ))}
      </div>
      <div className="flex flex-col gap-4 md:hidden" data-testid="month-list">
        {listDays.length === 0 && (
          <p className="text-sm text-muted-foreground">{t("nothingThisMonth")}</p>
        )}
        {listDays.map((day) => (
          <section key={day} data-testid={`list-day-${day}`} className="flex flex-col gap-1.5">
            <h2 className="text-sm font-semibold">
              {dayLong.format(new Date(`${day}T00:00:00Z`))}
              {day === today && ` · ${t("today")}`}
            </h2>
            {(items.get(day) ?? []).map((x, k) => (
              <div key={k}>{entry(x, false)}</div>
            ))}
          </section>
        ))}
      </div>
    </>
  );
}
