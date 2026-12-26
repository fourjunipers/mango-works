/**
 * New order on the order page's sheet (one-order-page.md, section 2 and piece
 * K1): the dates at the top, the sum, and why Reserve is grey. Pure; the
 * prices are the server's (lib/new-order-draft.ts), only added up here.
 */
import type { DraftLine, PricedDraft } from "./new-order-draft";
import type { UnsavedMain } from "./order-sheet";
import { duesOf, takeSumOf, toPayNow } from "./take-money";

export type OrderDates = { pickupAt: string; returnAt: string };

/** A line as the screen holds it; `ownDates` stays there, the server never gets it. */
export type SheetLine = DraftLine & {
  /** It was given dates of its own: the order's never move it. */
  ownDates?: boolean;
};

/** The line as it is priced and booked. */
export function draftLineOf(line: SheetLine): DraftLine {
  const sent = { ...line };
  delete sent.ownDates;
  return sent;
}

/** The order's dates changed: every line without its own gets the new ones. */
export const movedDates = (lines: readonly SheetLine[], now: OrderDates): SheetLine[] =>
  lines.map((l) => (l.ownDates ? l : { ...l, pickupAt: now.pickupAt, returnAt: now.returnAt }));

/**
 * The order's dates: what somebody typed; else what its first line was given;
 * else, on an empty order nobody touched, the clock's. A page left open all
 * morning so never starts a rental this morning.
 */
export const datesShown = ({
  touched,
  held,
  clock,
  lines,
}: {
  touched: OrderDates | null;
  held: OrderDates | null;
  clock: OrderDates;
  lines: number;
}): OrderDates => touched ?? (lines > 0 ? held : null) ?? clock;

export type UnsavedSum = {
  /** `open`: due now, counts in "To pay". Else `later` is its first sum with its day. */
  rental: { amount: number; open: boolean; later: { amount: number; at: string; more: boolean } | null };
  /** Beside a rental due now: the months after it. */
  later: { amount: number; at: string } | null;
  toPay: number;
};

/**
 * What is to pay now and what later, by takeSumOf()'s rule, which the saved
 * order and the payment window go by: a rental is due at its bike's pickup,
 * and from an hour before it that is now. The deposit is due as soon as the
 * order is booked, whatever its day (order_deposits() in the database).
 */
export function unsavedSum(priced: PricedDraft, lines: readonly DraftLine[], now: Date): UnsavedSum {
  // An extra goes with its vehicle.
  const rentals = lines
    .filter((l) => l.parent === null)
    .map((l) => ({ stage: "reserved", pickupAt: l.pickupAt }));
  const first = rentals
    .map((r) => r.pickupAt)
    .reduce<string | null>((a, b) => (a !== null && Date.parse(a) <= Date.parse(b) ? a : b), null);
  const order = {
    payments: {
      balance: priced.total,
      credit: 0,
      paid: 0,
      dues: priced.charges
        .filter((c) => c.total > 0)
        .map((c) => ({
          at: c.dueAt,
          open: c.total,
          total: c.total,
          // A later month waits for its own bike, the booking for the first one.
          pickupAt: (c.line === null ? null : lines[c.line]?.pickupAt) ?? first,
        })),
    },
    depositSum: { due: priced.deposit, inHand: 0, word: { key: "" } },
    rentals,
  };
  const sum = takeSumOf(order, now);
  const waits = duesOf(order, now).filter((d) => !d.isNow);
  const nextAt = Math.min(...waits.map((d) => d.at));
  const next =
    waits.length > 0
      ? {
          amount: waits.reduce((all, d) => all + (d.at === nextAt ? d.open : 0), 0),
          at: new Date(nextAt).toISOString(),
          more: waits.some((d) => d.at !== nextAt),
        }
      : null;
  const open = sum.rentalNow > 0 || !next;
  return {
    rental: { amount: open ? sum.rentalNow : sum.rentalLater, open, later: open ? null : next },
    later: open && next ? { amount: sum.rentalLater, at: next.at } : null,
    toPay: toPayNow(sum),
  };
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
