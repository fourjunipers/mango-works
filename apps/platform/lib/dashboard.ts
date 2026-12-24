/**
 * Dashboard tabs (SPEC › Staff app 1): Today, Tomorrow, Upcoming (the next 7
 * days after tomorrow) and Late. Each item lands in exactly one tab and one
 * section. Dates are calendar dates in the shop's time zone (lib/shop-time).
 * Each phase feeds its own kinds in here: renewals (Phase 1a), and from
 * Phase 3 stage 10 the Today board's pickups and returns (lib/today-board.ts).
 */
import { addCalendarDays, type CalendarDate } from "./shop-time";

export const dashboardTabs = ["today", "tomorrow", "upcoming", "late"] as const;
export type DashboardTab = (typeof dashboardTabs)[number];

/** Upcoming covers this many days, starting the day after tomorrow. */
export const upcomingDays = 7;

/** Things due on a date: in Today, Tomorrow or Upcoming, or Late once past. */
export type ScheduledKind =
  "pickup" | "return" | "delivery" | "collection" | "service" | "renewal";
/** Things that are late by nature, whatever their date. */
export type LateKind = "overdueBike" | "failedCharge" | "unpaid";

export type DashboardItem = {
  id: string;
  kind: ScheduledKind | LateKind;
  /** Due date in the shop's zone. Late kinds may leave it out. */
  date?: CalendarDate;
  title: string;
  /** The order or bike the item opens. */
  href: string;
  /**
   * Where it goes, when its source decided already (the Today board's
   * orders, judged against now by today_board()); else placeItem() by date.
   */
  place?: { tab: DashboardTab; section: DashboardSection };
  /** The exact moment, to sort items of one day (an ISO instant). */
  at?: string;
  /**
   * An overdue service's place among the overdue, as the due list has them
   * (lateOrder()), and whether it is over by distance: that has no day, so
   * it stands before everything that has one.
   */
  late?: { distance: boolean; order: number };
  /** A line under the title: its time, how late. */
  when?: string;
  /** The place's name, in a shop with several places. */
  where?: string;
  /** Who it is for (the customer); never shown to mechanics or drivers. */
  who?: string;
  flags?: ("atRisk" | "shortage")[];
  /** Why it is at risk (lib/today-board.ts riskReasons). */
  risks?: string[];
};

export type DashboardSection =
  | "pickups"
  | "returns"
  | "deliveries"
  | "servicesDue"
  | "renewalsDue"
  | "overdueBikes"
  | "missed"
  | "overdueMaintenance"
  | "failedCharges"
  | "unpaid";

/** The sections each tab shows, in order, with the phase that fills them. */
export const sectionsByTab: Record<
  DashboardTab,
  readonly { section: DashboardSection; phase: number }[]
> = {
  today: scheduledSections(),
  tomorrow: scheduledSections(),
  upcoming: scheduledSections(),
  late: [
    { section: "overdueBikes", phase: 3 },
    { section: "missed", phase: 3 },
    { section: "overdueMaintenance", phase: 1 },
    { section: "failedCharges", phase: 7 },
    { section: "unpaid", phase: 3 },
  ],
};

function scheduledSections() {
  return [
    { section: "pickups", phase: 3 },
    { section: "returns", phase: 3 },
    { section: "deliveries", phase: 8 },
    { section: "servicesDue", phase: 1 },
    { section: "renewalsDue", phase: 1 },
  ] as const;
}

/** -1, 0 or 1 as `a` is before, the same as, or after `b`. */
export function compareDates(a: CalendarDate, b: CalendarDate): number {
  const ka = a.year * 10_000 + a.month * 100 + a.day;
  const kb = b.year * 10_000 + b.month * 100 + b.day;
  return Math.sign(ka - kb);
}

/** The first and last day of Upcoming. */
export function upcomingRange(today: CalendarDate) {
  return {
    from: addCalendarDays(today, 2),
    to: addCalendarDays(today, 1 + upcomingDays),
  };
}

/**
 * Where an item goes, or null when it isn't on the dashboard (scheduled items
 * further out than Upcoming). Callers pass only items still to do, so a
 * scheduled item whose date has passed is late: a return is an overdue bike,
 * a pickup, delivery or collection is missed, a service or renewal is overdue.
 */
export function placeItem(
  item: Pick<DashboardItem, "kind" | "date">,
  today: CalendarDate,
): { tab: DashboardTab; section: DashboardSection } | null {
  switch (item.kind) {
    case "overdueBike":
      return { tab: "late", section: "overdueBikes" };
    case "failedCharge":
      return { tab: "late", section: "failedCharges" };
    case "unpaid":
      return { tab: "late", section: "unpaid" };
  }
  if (!item.date) return null;

  const order = compareDates(item.date, today);
  if (order < 0) {
    switch (item.kind) {
      case "return":
        return { tab: "late", section: "overdueBikes" };
      case "pickup":
      case "delivery":
      case "collection":
        return { tab: "late", section: "missed" };
      case "service":
      case "renewal":
        return { tab: "late", section: "overdueMaintenance" };
    }
  }

  const section = scheduledSection(item.kind);
  if (order === 0) return { tab: "today", section };
  if (compareDates(item.date, addCalendarDays(today, 1)) === 0)
    return { tab: "tomorrow", section };
  if (compareDates(item.date, upcomingRange(today).to) <= 0)
    return { tab: "upcoming", section };
  // A renewal is on the dashboard from the shop's first reminder day (45 days
  // before expiry by default), which is further out than the 7 days of
  // Upcoming. Callers pass only renewals inside that window; they are listed
  // under Upcoming with their date.
  if (item.kind === "renewal") return { tab: "upcoming", section };
  return null;
}

function scheduledSection(kind: ScheduledKind): DashboardSection {
  switch (kind) {
    case "pickup":
      return "pickups";
    case "return":
      return "returns";
    case "delivery":
    case "collection":
      return "deliveries";
    case "service":
      return "servicesDue";
    case "renewal":
      return "renewalsDue";
  }
}

export type DashboardBoard = Record<
  DashboardTab,
  {
    count: number;
    sections: Partial<Record<DashboardSection, DashboardItem[]>>;
  }
>;

/**
 * Sorts items into the four tabs, each item once (a repeated id is kept the
 * first time only). Within a section: services over by distance first, in the
 * due list's order; then by moment when both have one, then by date, undated
 * first (on one date an overdue service, in the due list's order, before a
 * renewal), then by title.
 */
export function buildBoard(
  items: readonly DashboardItem[],
  today: CalendarDate,
): DashboardBoard {
  const board = Object.fromEntries(
    dashboardTabs.map((tab) => [tab, { count: 0, sections: {} }]),
  ) as DashboardBoard;
  const seen = new Set<string>();

  for (const item of items) {
    if (seen.has(item.id)) continue;
    const place = item.place ?? placeItem(item, today);
    if (!place) continue;
    seen.add(item.id);
    const tab = board[place.tab];
    (tab.sections[place.section] ??= []).push(item);
    tab.count++;
  }

  for (const tab of dashboardTabs) {
    for (const list of Object.values(board[tab].sections)) {
      list.sort(
        (a, b) =>
          Number(b.late?.distance ?? false) -
            Number(a.late?.distance ?? false) ||
          (a.late?.distance && b.late?.distance
            ? a.late.order - b.late.order
            : 0) ||
          (a.at && b.at ? Date.parse(a.at) - Date.parse(b.at) : 0) ||
          (a.date && b.date
            ? compareDates(a.date, b.date)
            : a.date
              ? 1
              : b.date
                ? -1
                : 0) ||
          (a.late && b.late
            ? a.late.order - b.late.order
            : Number(!a.late) - Number(!b.late)) ||
          a.title.localeCompare(b.title),
      );
    }
  }
  return board;
}

/** A tab shown in the highlight colours: Late, while it has something in it (SPEC › Staff app 1). */
export function tabAlert(tab: DashboardTab, count: number): boolean {
  return tab === "late" && count > 0;
}

/** The tab named in `?view=`, or Today. */
export function parseDashboardTab(value: unknown): DashboardTab {
  return dashboardTabs.includes(value as DashboardTab)
    ? (value as DashboardTab)
    : "today";
}
