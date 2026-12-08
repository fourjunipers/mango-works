import { readSnapshotLine } from "@mango/core/quote-snapshot";
import type { OrderViewRead } from "./order-view-read";

/** A late line's hourly part-day, as the order view's read carries it. */
export type LateHoursRead = NonNullable<OrderViewRead["lines"][number]["late_hours"]>;

/**
 * A late charge line's hourly part-day (charge-rules-plan §6.4, snapshot
 * version 3's `late_hours` piece), read from the line's stored snapshot:
 * the started hours, the hourly price, whether it was capped at the day,
 * and that day's price. Null for any other line, and for a snapshot that
 * can't be read: the page then shows the line without the words.
 */
export function lateHoursOfSnapshot(stored: unknown): LateHoursRead | null {
  if (stored === null || stored === undefined) return null;
  let basis;
  try {
    basis = readSnapshotLine(stored).unitPrice.basis;
  } catch {
    return null;
  }
  if (basis.kind !== "late_return" || basis.hours === null) return null;
  const h = basis.hours;
  return {
    hours: h.hours,
    hourly: Number(h.hourly),
    capped: h.capped,
    day_price: Number(h.dayPrice),
  };
}
