/**
 * Late rentals on the Dashboard (Phase 3 stage 8; decision 28: overdue
 * alerts go to the Dashboard while emails are off). The read is
 * platform.overdue_alerts() (migration 20261205000100): rentals out past
 * their end plus each order's own grace (orders.charge_rules, charge rules
 * CR2), with whole days late counted in the
 * place's own calendar. No customer and no money: everyone in the shop sees
 * the board.
 */
import { dateInZone } from "./shop-time";
import type { DashboardItem } from "./dashboard";

export type OverdueAlert = {
  order_id: string;
  order_number: number;
  rental_id: string;
  product_name: string;
  plate: string | null;
  ends_at: string;
  overdue_at: string;
  timezone: string;
  days_late: number;
  alert_day: number | null;
  alert_queued: boolean;
};

/**
 * The Dashboard items for late rentals: one per rental, in the Late tab's
 * "Overdue vehicles", dated the day it became late (in the place's zone).
 * It opens the Orders tab's overdue filter searched by the order number
 * until the order page arrives (stage 9). `title` words it
 * (Dashboard.overdue).
 */
export function overdueItems(
  alerts: readonly OverdueAlert[],
  slug: string,
  title: (alert: OverdueAlert, item: string) => string,
): DashboardItem[] {
  return alerts.map((alert) => ({
    id: `overdue-${alert.rental_id}`,
    kind: "overdueBike",
    date: dateInZone(new Date(alert.overdue_at), alert.timezone),
    title: title(
      alert,
      alert.plate
        ? `${alert.product_name} (${alert.plate})`
        : alert.product_name,
    ),
    href: `/${slug}/orders?filter=overdue&q=${alert.order_number}`,
  }));
}
