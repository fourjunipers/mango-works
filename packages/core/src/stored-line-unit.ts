/**
 * What the price of a STORED line is for (one-order-page.md, 14.4): the pencil
 * on a saved order shows ฿250 a day, or ฿6,000 a month, and works the line's
 * total out from the price typed. New order asks its quote (lineUnitOf());
 * a stored line is a part of a rental, so its own period says how many days
 * or months it bills.
 */
import { lineUnitOf, totalFor, type LineUnit, type PricePer } from "./line-price";
import { chargeRulesOf, rentalDays, type ChargeRules } from "./rental-days";
import type { UnitPrice } from "./rental-price";
import { addWallMonths, fromWallClock, toWallClock } from "./zoned";

const DAY_MS = 24 * 60 * 60 * 1000;

export type StoredLinePrice = {
  /** Its own copy of how one piece was priced. */
  unit: UnitPrice;
  /** Pieces paid for. */
  charged: number;
  /** The line's list price, and what it came to with no price typed. */
  list: bigint;
  before: bigint;
  start: Date;
  end: Date;
  /** The rental's own pickup: its months run from there. */
  rentalStart: Date;
  /** Billed by the month: a whole month has a month's price, however it was priced. */
  monthly: boolean;
  timeZone: string;
  rules?: ChargeRules;
};

/** Whether [start, end) is one of the rental's own months, date to date. */
export function isOwnMonth(l: Pick<StoredLinePrice, "start" | "end" | "rentalStart" | "timeZone" | "rules">): boolean {
  const real = toWallClock(l.rentalStart, l.timeZone);
  const wall =
    chargeRulesOf(l.rules).dayCounting === "calendar_days" ? real - (((real % DAY_MS) + DAY_MS) % DAY_MS) : real;
  for (let n = 0; n < 1200; n++) {
    const from = n === 0 ? l.rentalStart : fromWallClock(addWallMonths(wall, n), l.timeZone);
    if (from.getTime() > l.start.getTime()) return false;
    if (from.getTime() === l.start.getTime())
      return fromWallClock(addWallMonths(wall, n + 1), l.timeZone).getTime() === l.end.getTime();
  }
  return false;
}

/** What the line's price is for, or null: nothing to change on it. */
export function storedLineUnit(l: StoredLinePrice): LineUnit | null {
  if (l.list <= BigInt(0) || l.before <= BigInt(0) || l.charged < 1) return null;
  const of = (per: PricePer, count: number): LineUnit => ({
    per, count, qty: l.charged, extraDays: 0, num: count * l.charged, den: 1, before: Number(l.before), list: Number(l.list),
  });
  if (l.monthly && isOwnMonth(l)) return of("month", 1);
  const kind = l.unit.basis.kind;
  if (kind === "late_return") return null;
  // A part of a rental (an extension, the bike after a swap, the days after
  // the last month): its own days.
  if (l.monthly || kind === "continuation" || kind === "booked_and_added")
    return of("day", Math.max(1, rentalDays(l.start, l.end, { timeZone: l.timeZone, rules: l.rules })));
  const unit = lineUnitOf({ unit: l.unit, chargedQuantity: l.charged }, l.before);
  return unit && { ...unit, list: Number(l.list) };
}

/** A line's total when another of its rental's lines gets `each`: down, or up, by the same part. */
export function totalAlong(each: number, from: LineUnit, line: LineUnit): number {
  if (from.per === line.per) return totalFor(each, line);
  const month = Number((BigInt(from.list) * BigInt(from.den) + BigInt(from.num) / BigInt(2)) / BigInt(from.num));
  return totalFor(each, { ...line, num: line.list, den: month });
}
