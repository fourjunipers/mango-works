import type { LedgerRow } from "./order-page";
import type { PaymentMethod } from "./order-view";

/**
 * The refund window's two choices that depend on each other: the payment
 * and the way of giving back. The bank's terminal ("Credit card") gives back
 * only a payment it took itself, and that payment has to be named
 * (refund_order(), migration 20270101003750). Cash, transfer and "Other"
 * give back any payment, a card payment too.
 */
export type RefundWay = "cash" | "transfer" | "terminal" | "other";

export type RefundablePayment = {
  id: string;
  method: PaymentMethod | null;
  /** Minor units, as paid. */
  amount: number;
  /** What its refunds have left of it. */
  left: number;
  receivedAt: string;
};

export type RefundChoice = {
  /** "" for "Automatically". */
  paymentId: string;
  method: RefundWay;
};

/** The order's payments, each with what its refunds have left. */
export function refundablePayments(rows: readonly LedgerRow[]): RefundablePayment[] {
  return rows
    .filter((r) => r.kind === "payment")
    .map((r) => ({
      id: r.id,
      method: r.method,
      amount: r.amount,
      left:
        r.amount -
        rows
          .filter((x) => x.kind === "refund" && x.refunds_payment_id === r.id)
          .reduce((sum, x) => sum + x.amount, 0),
      receivedAt: r.received_at,
    }));
}

const byCard = (payments: readonly RefundablePayment[]) =>
  payments.filter((p) => p.method === "terminal" && p.left > 0);

/**
 * What the window opens with. The latest payment that still has the whole
 * credit left is the one the database would pick: taken by card, the card
 * is suggested again and that payment named. Anything else as before: cash,
 * any payment.
 */
export function refundStart(
  payments: readonly RefundablePayment[],
  credit: number,
): RefundChoice {
  const latest = payments
    .filter((p) => credit > 0 && p.left >= credit)
    .reduce<RefundablePayment | null>(
      (a, b) => (a && Date.parse(a.receivedAt) >= Date.parse(b.receivedAt) ? a : b),
      null,
    );
  return latest?.method === "terminal"
    ? { paymentId: latest.id, method: "terminal" }
    : { paymentId: "", method: "cash" };
}

/**
 * A payment is chosen: a card payment suggests the card. Any other leaves
 * the way as staff set it, Credit card too: money given back on the terminal
 * must never turn into cash by itself.
 */
export function choosePayment(
  paymentId: string,
  method: RefundWay,
  payments: readonly RefundablePayment[],
): RefundChoice {
  const chosen = payments.find((p) => p.id === paymentId);
  return { paymentId, method: chosen?.method === "terminal" ? "terminal" : method };
}

/**
 * A way is chosen: the card names the one card payment; of several, staff do.
 * The card left again, its payment is no longer named.
 */
export function chooseWay(
  method: RefundWay,
  paymentId: string,
  payments: readonly RefundablePayment[],
): RefundChoice {
  if (method !== "terminal") {
    const chosen = payments.find((p) => p.id === paymentId);
    return { paymentId: chosen?.method === "terminal" ? "" : paymentId, method };
  }
  const cards = byCard(payments);
  if (cards.some((p) => p.id === paymentId)) return { paymentId, method };
  return { paymentId: cards.length === 1 ? cards[0].id : "", method };
}

/** By card without a card payment named: the database would refuse it. */
export const refundNeedsPayment = (
  method: RefundWay,
  paymentId: string,
  payments: readonly RefundablePayment[],
) => method === "terminal" && !byCard(payments).some((p) => p.id === paymentId);

/**
 * The rows of "Refund of": "Automatically", each card payment and each kept
 * deposit with money left. Between ordinary payments there is no choice; one
 * is a row only while it is chosen, after the database named it. By card,
 * only what the terminal took. Null: nothing to choose, no list.
 */
export function refundRows(
  payments: readonly RefundablePayment[],
  { paymentId, method }: RefundChoice,
): { automatically: boolean; payments: RefundablePayment[] } | null {
  if (method === "terminal") return { automatically: false, payments: byCard(payments) };
  const rows = payments.filter(
    (p) =>
      p.id === paymentId || ((p.method === "terminal" || p.method === "deposit") && p.left > 0),
  );
  return rows.length ? { automatically: true, payments: rows } : null;
}

/** The card is offered only where the terminal took something that isn't all given back. */
export const mayRefundByCard = (payments: readonly RefundablePayment[]) =>
  byCard(payments).length > 0;
