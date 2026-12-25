/**
 * The pencil on New order (one-order-page.md, part F): a line shows its
 * price per day (or hour, week, month), staff type that price, and the
 * line's total is worked out from it. Whole minor units throughout, rounded
 * half up, the same on the screen and on the server.
 *
 * A price that doesn't divide evenly (a price list's ฿700 for 3 days) is
 * shown rounded, ฿233.33; the line stays ฿700 until another price is typed,
 * and then it is days × that price. A rental of months and some days goes
 * down as a whole: ฿5,400 typed for a ฿6,000 month takes 10% off the days
 * after it too.
 */
import { divideHalfUp } from "./price-list";
import { MOST_ADDED } from "./price-change";
import type { QuotedLine } from "./quote";

export const PRICE_PERS = ["hour", "day", "week", "month", "rental"] as const;
/** What a price is for; "rental": one price, however long. */
export type PricePer = (typeof PRICE_PERS)[number];

export type LineUnit = {
  per: PricePer;
  /** So many days (hours, weeks, months). */
  count: number;
  /** Pieces paid for. */
  qty: number;
  /** Days after the last whole month. */
  extraDays: number;
  /** The line's total is the price typed × num ÷ den. */
  num: number;
  den: number;
  /** What the line comes to with no price typed (discounts off). */
  before: number;
  /** The line's list price, before seasons and discounts. */
  list: number;
};

const ZERO = BigInt(0);
/** value × num ÷ den, half up; all 0 or more. */
const scaled = (value: number, num: number, den: number) =>
  Number(divideHalfUp(BigInt(value) * BigInt(num), BigInt(den)));

/**
 * What the price of a line is for. Null: nothing to change (free, all of it
 * included with the vehicle, or a discount has taken it to 0 already).
 */
export function lineUnitOf(
  line: Pick<QuotedLine, "unit" | "chargedQuantity">,
  before: bigint,
): LineUnit | null {
  const { basis, amount } = line.unit;
  const qty = line.chargedQuantity;
  const list = amount * BigInt(qty);
  if (list <= ZERO || before <= ZERO) return null;
  const of = (per: PricePer, count: number): LineUnit => ({
    per,
    count,
    qty,
    extraDays: 0,
    num: count * qty,
    den: 1,
    before: Number(before),
    list: Number(list),
  });
  switch (basis.kind) {
    case "hours":
      return basis.capped ? of("day", basis.capDays ?? 1) : of("hour", basis.hours);
    case "list":
      return of("day", basis.days);
    case "periods":
      return of(basis.period, basis.count);
    case "fixed":
      return of("rental", 1);
    case "months":
      return {
        ...of("month", Math.max(basis.months, 1)),
        extraDays: basis.underOneMonth ? 0 : basis.leftoverDays,
        num: Number(list),
        den: Number(basis.monthly),
      };
    default:
      return null;
  }
}

/** The line's total for a price typed. */
export const totalFor = (each: number, u: LineUnit) => scaled(each, u.num, u.den);
/** A line's total as the price for one day (hour, week, month). */
export const eachOf = (total: number, u: LineUnit) => scaled(total, u.den, u.num);
/** The price the line shows with none typed. */
export const eachNow = (u: LineUnit) => eachOf(u.before, u);
export const listEach = (u: LineUnit) => eachOf(u.list, u);

/** The most a line may come to: eleven times what it comes to now. */
const mostFor = (u: LineUnit) => u.before * (Number(MOST_ADDED) + 1);
/** The same as a price for one day (hour, week, month), as the refusal says it. */
export const eachAtMost = (u: LineUnit) => {
  const each = eachOf(mostFor(u), u);
  return totalFor(each, u) > mostFor(u) ? each - 1 : each;
};

/**
 * A typed price beside the one the line has now. Lower and higher are a
 * change; more than eleven times the price is a slip of the finger.
 */
export function typedChange(each: number, u: LineUnit): "lower" | "same" | "higher" | "tooMuch" {
  const now = eachNow(u);
  if (totalFor(each, u) > mostFor(u)) return "tooMuch";
  return each < now ? "lower" : each > now ? "higher" : "same";
}
