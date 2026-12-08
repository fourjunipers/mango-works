/**
 * The Today board's orders (Phase 3 stage 10; plan §9, SPEC › Staff app 1):
 * stage 7's platform.today_board() read, turned into Dashboard items.
 *
 * The read decides each item's tab against now, in the default place's
 * time zone: pickups (held or reserved) and returns (out) today, tomorrow
 * and in the 7 days after; late returns (out past their end: flagged at
 * once, SPEC › overdue alerts) and missed pickups. One item per
 * reservation, extras included (Mark, 2 Dec 2026: a bike with two helmets
 * is three items). Every member sees the board; owners, managers and staff
 * also get the customer's name and phone and the order's balance, which the
 * read leaves out for mechanics and drivers.
 *
 * Late returns carry stage 8's overdue_alerts() facts when the rental is
 * past the order's own grace too: the whole days late, counted in the place's
 * calendar. A return late but still inside the grace is on the board with
 * the time it was due (every overdue_alerts() rental is a late return here,
 * not the other way round).
 *
 * Another day's board: not wanted for now (stage 10's to define, plan §14).
 * Every tab is judged against now; the calendar (stage 11) shows any day.
 */
import type {
  DashboardItem,
  DashboardSection,
  DashboardTab,
} from "./dashboard";
import type { OverdueAlert } from "./overdue-alerts";
import { dateInZone } from "./shop-time";

export type BoardTab = DashboardTab;

export const riskReasons = [
  "repair",
  "lost",
  "not_in_fleet",
  "overdue",
  "turnaround_short",
  "extra_elsewhere",
] as const;
export type RiskReason = (typeof riskReasons)[number];

export type BoardRisk = {
  reason: RiskReason;
  unit_id: string | null;
  since: string | null;
  other_order_id: string | null;
  short_by_minutes: number | null;
};

export type BoardUnit = {
  unit_id: string;
  plate: string | null;
  label: string | null;
  status: string;
};

/** One item of today_board() (migration 20261204000100). */
export type BoardItem = {
  tab: BoardTab;
  kind: "pickup" | "return";
  reservation_id: string;
  rental_id: string;
  order_id: string;
  number: number;
  product_id: string;
  product_name: string;
  product_type: string;
  quantity: number;
  location_id: string;
  starts_at: string;
  ends_at: string;
  state: "held" | "reserved" | "out";
  shortage: number;
  overdue: boolean;
  /**
   * A return's own order's grace (orders.charge_rules, charge rules CR2):
   * "within the grace" is judged by it, never by the shop's setting of
   * today. Null on a pickup.
   */
  grace_minutes?: number | null;
  units: BoardUnit[];
  at_risk: BoardRisk[];
  /** Owners, managers and staff only. */
  customer_name?: string | null;
  customer_phone?: string | null;
  balance?: number;
};

export type TodayBoard = {
  ok: true;
  date: string;
  time_zone: string;
  counts: Record<BoardTab | "at_risk", number>;
  items: BoardItem[];
};

/** The words the board's items need, from the page's translations. */
export type BoardWords = {
  /** "Honda Click 160 (DEMO-008) · order #12" */
  title: (item: { product: string; number: number }) => string;
  /** The item's time: "out 10:30", "back 18:00", "due back 18:00 · 2 days late". */
  when: (item: BoardItem, late: Lateness) => string;
  /** "Somchai · +66 81 …"; empty for mechanics and drivers. */
  who: (item: BoardItem) => string;
};

/**
 * How late a late return is: whole days late (overdue_alerts()), still
 * inside the order's own grace, or late with no day count; null for anything
 * that isn't a late return.
 */
export type Lateness = { days: number } | "grace" | "late" | null;

/** What the board needs beside the read: the clock and the shop's places. */
export type BoardOptions = {
  now: Date;
  /** The shop's places by id; named on each item only when there are several. */
  places?: ReadonlyMap<string, string>;
};

/**
 * How late a late return is. Its own alert first; else the alert of the
 * same order with the same booked end: overdue_alerts() leaves extras out,
 * and an extra comes back with its vehicle, so a helmet is as late as its
 * bike. With no alert, "within the grace" only while the clock says so.
 */
export function latenessOf(
  item: BoardItem,
  alerts: readonly OverdueAlert[],
  opts: BoardOptions,
): Lateness {
  if (item.kind !== "return" || !item.overdue) return null;
  const end = Date.parse(item.ends_at);
  const alert =
    alerts.find((a) => a.rental_id === item.rental_id) ??
    alerts.find(
      (a) => a.order_id === item.order_id && Date.parse(a.ends_at) === end,
    );
  if (alert) return { days: alert.days_late };
  return opts.now.getTime() < end + (item.grace_minutes ?? 0) * 60_000
    ? "grace"
    : "late";
}

/** "Click 160 (DEMO-008, DEMO-009)", or "Demo helmet × 2". */
export function itemName(item: BoardItem): string {
  const plates = item.units
    .map((u) => u.plate ?? u.label)
    .filter((p): p is string => !!p);
  if (plates.length > 0) return `${item.product_name} (${plates.join(", ")})`;
  return item.quantity > 1
    ? `${item.product_name} × ${item.quantity}`
    : item.product_name;
}

/** Where a board item goes on the Dashboard: the read's tab, and the section by its kind. */
export function boardPlace(item: Pick<BoardItem, "tab" | "kind">): {
  tab: DashboardTab;
  section: DashboardSection;
} {
  if (item.tab === "late")
    return {
      tab: "late",
      section: item.kind === "return" ? "overdueBikes" : "missed",
    };
  return {
    tab: item.tab,
    section: item.kind === "return" ? "returns" : "pickups",
  };
}

/** The moment that dates an item: a pickup's start, a return's end. */
export const itemMoment = (
  item: Pick<BoardItem, "kind" | "starts_at" | "ends_at">,
) => (item.kind === "return" ? item.ends_at : item.starts_at);

/**
 * The board's items as Dashboard items: each opens its order, dated in the
 * board's time zone, placed in the read's tab, flagged at risk, short or
 * late. A late return is worded by latenessOf(). With several places,
 * each item names its place (Mark, 4 Dec 2026).
 */
export function boardItems(
  board: TodayBoard,
  alerts: readonly OverdueAlert[],
  slug: string,
  words: BoardWords,
  opts: BoardOptions,
): DashboardItem[] {
  const named = opts.places && opts.places.size > 1 ? opts.places : null;
  return board.items.map((item) => {
    const moment = itemMoment(item);
    const flags: NonNullable<DashboardItem["flags"]> = [];
    if (item.kind === "pickup" && item.at_risk.length > 0) flags.push("atRisk");
    if (item.shortage > 0) flags.push("shortage");
    return {
      id: `board-${item.kind}-${item.reservation_id}`,
      kind: item.kind,
      date: dateInZone(new Date(moment), board.time_zone),
      at: moment,
      place: boardPlace(item),
      title: words.title({ product: itemName(item), number: item.number }),
      when: words.when(item, latenessOf(item, alerts, opts)),
      where: named?.get(item.location_id),
      who: words.who(item) || undefined,
      flags,
      risks: item.kind === "pickup" ? item.at_risk.map((r) => r.reason) : [],
      href: `/${slug}/orders/${item.order_id}`,
    };
  });
}

/** The pickups at risk on the board (at most the next 9 days: the read's reach). */
export function atRiskPickups(board: TodayBoard): BoardItem[] {
  return board.items.filter((i) => i.kind === "pickup" && i.at_risk.length > 0);
}

/** Each reason once, in the order the list above gives. */
export function reasonsOf(
  items: readonly { at_risk: BoardRisk[] }[],
): RiskReason[] {
  const seen = new Set(items.flatMap((i) => i.at_risk.map((r) => r.reason)));
  return riskReasons.filter((r) => seen.has(r));
}
