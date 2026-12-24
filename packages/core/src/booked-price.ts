/**
 * A booked rental made longer before its pickup (Mark, 24 Dec 2026): who
 * rents longer pays today's price for the added time only. What was booked
 * keeps its booked price; the added time costs what today's price list asks
 * for the longer rental less what it asks for the shorter one
 * (`continuationPrice`, as Extend prices it), with today's seasons on it.
 *
 * Pure: amounts in `bigint` minor units.
 */
import { isLongSpan } from "./booked-charges";
import {
  bookedUnit,
  mergedSeasons,
  type BookedPart,
  type DepositSetting,
  type QuoteLineInput,
} from "./quote";
import { divideHalfUp } from "./price-list";
import { chargeRulesOf } from "./rental-days";
import { continuationPrice } from "./rental-price";
import { lineSeasonAdjustments, type SeasonRule } from "./season";
import { addWallMonths, fromWallClock, toWallClock } from "./zoned";

const DAY_MS = 24 * 60 * 60 * 1000;

/** Several parts as one, for one charge. */
export function joinParts(parts: readonly BookedPart[]): BookedPart {
  return {
    start: parts[0].start,
    end: parts[parts.length - 1].end,
    unit: bookedUnit(parts),
    listPrice: parts.reduce((sum, part) => sum + part.listPrice, BigInt(0)),
    seasons: mergedSeasons(parts),
  };
}

/**
 * The booked parts of `line` made longer to `newEnd`. `line` is priced by
 * today's list, its span the booked one from its pickup; `charged` is how
 * many units it pays for. Up to 30 days the rental stays one part. A longer
 * one goes on in months from its own pickup: its last part grows to the end
 * of its month, and each later month is a part of its own.
 */
export function lengthenBooked(
  line: QuoteLineInput,
  booked: readonly BookedPart[],
  newEnd: Date,
  charged: number,
  seasonRules: readonly (SeasonRule & { name: string })[],
): BookedPart[] {
  if (line.pricing === null) throw new RangeError("The added time has no price");
  const { start, timeZone } = line.span;
  const whole = { ...line.span, end: newEnd };
  const oldEnd = booked[booked.length - 1].end;
  if (!(oldEnd.getTime() < newEnd.getTime())) throw new RangeError("The new end must be later");
  const added = (from: Date, to: Date): BookedPart => {
    const span = { ...line.span, start: from, end: to };
    const unit = continuationPrice(line.pricing!, span, start);
    return {
      start: from,
      end: to,
      unit,
      listPrice: unit.amount * BigInt(charged),
      seasons: lineSeasonAdjustments(unit, span, charged, seasonRules, line.productId).map((s) => {
        const rule = seasonRules.find((r) => r.id === s.ruleId)!;
        return { ...s, name: rule.name, adjustBp: rule.adjustBp };
      }),
    };
  };
  const flat = line.pricing.method === "fixed" || line.pricing.method === "free";
  if (flat || !isLongSpan(whole)) return [joinParts([...booked, added(oldEnd, newEnd)])];

  const real = toWallClock(start, timeZone);
  const wall =
    chargeRulesOf(line.span.rules).dayCounting === "calendar_days"
      ? real - (((real % DAY_MS) + DAY_MS) % DAY_MS)
      : real;
  /** The first month boundary after `from`, or the new end when that comes first. */
  const monthEnd = (from: Date): Date => {
    for (let month = 1; month <= 1200; month++) {
      const at = fromWallClock(addWallMonths(wall, month), timeZone);
      if (at.getTime() > from.getTime()) return at.getTime() < newEnd.getTime() ? at : newEnd;
    }
    throw new RangeError("A booking of more than 100 years");
  };
  const parts = [...booked];
  let at = oldEnd;
  const last = parts[parts.length - 1];
  const grown = monthEnd(last.start);
  if (grown.getTime() > oldEnd.getTime()) {
    parts[parts.length - 1] = joinParts([last, added(oldEnd, grown)]);
    at = grown;
  }
  while (at.getTime() < newEnd.getTime()) {
    const next = monthEnd(at);
    parts.push(added(at, next));
    at = next;
  }
  return parts;
}

/**
 * The deposit setting a stored charge was made with, for a re-price that
 * keeps the deposit asked as it was booked (Mark, 24 Dec 2026): what the
 * shop asks now is for new bookings. A deposit per bike or per order says so
 * itself. A percentage is stored as the sum it came to, so it is found again:
 * the shop's percentage of today when it gives that sum on one of `bases`
 * (what the charge came to, before and after a staff price change), else a
 * percentage that does; when none does, the sum itself stays.
 */
export function bookedDepositSetting(
  stored: { mode: string; amount: bigint; perVehicle: bigint | null; percentage: boolean },
  today: DepositSetting,
  bases: readonly bigint[],
): DepositSetting {
  if (stored.mode === "none") return { mode: "none" };
  if (stored.mode === "per_product")
    return stored.perVehicle === null ? { mode: "per_product" } : { mode: "per_product", amount: stored.perVehicle };
  if (stored.mode === "percent_of_order" || stored.percentage) {
    const scale = BigInt(10_000);
    const gives = (bp: number) => bases.some((base) => divideHalfUp(base * BigInt(bp), scale) === stored.amount);
    if (today.mode === "percent_of_order" && gives(today.percentBp)) return today;
    for (const base of bases) {
      if (base <= BigInt(0)) continue;
      const bp = Number(divideHalfUp(stored.amount * scale, base));
      if (bp >= 1 && bp <= 100_000 && gives(bp)) return { mode: "percent_of_order", percentBp: bp };
    }
  }
  return { mode: "fixed_per_order", amount: stored.amount };
}
