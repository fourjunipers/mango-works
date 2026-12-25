/**
 * New order on the order page's sheet (one-order-page.md, section 2 and piece
 * K1): the dates at the top, the sum, and why Reserve is grey. Pure; the
 * prices are the server's (lib/new-order-draft.ts), only added up here.
 */
import type { DraftLine, PricedDraft } from "./new-order-draft";
import type { UnsavedMain } from "./order-sheet";

export type OrderDates = { pickupAt: string; returnAt: string };

const same = (a: string, b: string) => Date.parse(a) === Date.parse(b);

/** The line has other dates than the order. */
export const hasOwnDates = (line: OrderDates, order: OrderDates): boolean =>
  !same(line.pickupAt, order.pickupAt) || !same(line.returnAt, order.returnAt);

/** The order's dates changed: every line that had them gets the new ones. */
export const movedDates = (lines: readonly DraftLine[], was: OrderDates, now: OrderDates): DraftLine[] =>
  lines.map((l) =>
    hasOwnDates(l, was) ? l : { ...l, pickupAt: now.pickupAt, returnAt: now.returnAt },
  );

/**
 * What is to pay for the booking, and what only on a later day: the months
 * after the first one of a long rental.
 */
export function unsavedSum(priced: PricedDraft): {
  rental: number;
  later: { amount: number; at: string } | null;
  toPay: number;
} {
  const months = priced.charges.filter((c) => c.kind === "period");
  const amount = months.reduce((sum, c) => sum + c.total, 0);
  const rental = priced.total - amount;
  const next = months.map((c) => c.dueAt).sort((a, b) => Date.parse(a) - Date.parse(b))[0];
  return { rental, later: next ? { amount, at: next } : null, toPay: rental + priced.deposit };
}

export type Grey = "customerAndProduct" | "product" | "customer" | "free" | "reading" | "price";

/** Why Reserve is grey, to be said beside it; null: it can be pressed. */
export function whyGrey({
  waitsFor,
  customer,
  reading,
}: {
  waitsFor: UnsavedMain["waitsFor"];
  customer: boolean;
  /** The price is being worked out: nothing is wrong. */
  reading: boolean;
}): Grey | null {
  if (waitsFor === "product") return customer ? "product" : "customerAndProduct";
  if (waitsFor === "price") return reading ? "reading" : "price";
  return waitsFor;
}
