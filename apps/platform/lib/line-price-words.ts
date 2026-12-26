import type { PriceScope } from "./line-price-change";

/**
 * What the pencil on a saved order says before it is stored (one-order-page.md,
 * 14.4). Pure, for the screen and the server alike: every figure is the one
 * that change_line_price() stores.
 */

/** A line's pencil, as the page gets it: figures ready to show, minor units. */
export type SavedPencil = {
  rentalId: string;
  lineId: string;
  per: "hour" | "day" | "week" | "month" | "rental";
  /** The price it has now, and its list price, for one day (hour, week, month). */
  each: number;
  list: number;
  /** The first one stands first and is chosen. */
  scopes: PriceScope[];
  /** Staff typed a price on it. */
  typed: boolean;
};

/** The figures shown before Enter; the store refuses any other. */
export type ShownPrice = {
  /** What the order's total moves by: above 0, more. */
  difference: number;
  /** What is then to pay (above 0) or paid too much (below 0). */
  balance: number;
};

export type PriceSaying =
  | { key: "toPay" | "tooMuch" | "lessToPay" | "covered"; difference: number }
  | { key: "moreThen" | "lessThen"; difference: number; balance: number };

/** The one sentence under the field: "฿90 too much paid", "฿150 more to pay". */
export function priceSaying({ difference, balance }: ShownPrice): PriceSaying {
  const before = balance - difference;
  if (difference > 0) {
    if (before >= 0) return { key: "toPay", difference };
    return balance > 0 ? { key: "moreThen", difference, balance } : { key: "covered", difference };
  }
  const less = -difference;
  if (balance >= 0) return { key: "lessToPay", difference: less };
  return before === 0
    ? { key: "tooMuch", difference: less }
    : { key: "lessThen", difference: less, balance: -balance };
}
