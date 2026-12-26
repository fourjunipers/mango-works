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
  /** What is left of it to give back. */
  left: number;
  receivedAt: string;
};

export type RefundChoice = {
  /** "" for "Automatically". */
  paymentId: string;
  method: RefundWay;
};

/**
 * The order's payments, each with what is left of it: less what was refunded
 * and kept of it and charged back on it, unless that was reversed. The same
 * sum as the database's platform_private.payment_money().
 */
export function refundablePayments(rows: readonly LedgerRow[]): RefundablePayment[] {
  const reversed = new Set(
    rows.filter((r) => r.kind === "reversal").map((r) => r.reverses_payment_id),
  );
  const outOf = (id: string) =>
    rows
      .filter(
        (x) =>
          ((["refund", "credit_write_off"].includes(x.kind) && x.refunds_payment_id === id) ||
            (x.kind === "chargeback" && x.reverses_payment_id === id)) &&
          !reversed.has(x.id),
      )
      .reduce((sum, x) => sum + x.amount, 0);
  return rows
    .filter((r) => r.kind === "payment")
    .map((r) => ({
      id: r.id,
      method: r.method,
      amount: r.amount,
      left: r.amount - outOf(r.id),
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

/**
 * The rows of "Refund of". By card: what the terminal took, and nothing
 * else. Any other way: "Automatically" and each kept deposit with money left,
 * never a card payment, so naming a payment can't change the way staff chose.
 * Between ordinary payments there is no choice; one is a row only while it is
 * chosen, after the database named it. Null: nothing to choose, no list.
 */
export function refundRows(
  payments: readonly RefundablePayment[],
  { paymentId, method }: RefundChoice,
): { automatically: boolean; payments: RefundablePayment[] } | null {
  if (method === "terminal") return { automatically: false, payments: byCard(payments) };
  const rows = payments.filter(
    (p) =>
      p.method !== "terminal" && (p.id === paymentId || (p.method === "deposit" && p.left > 0)),
  );
  return rows.length ? { automatically: true, payments: rows } : null;
}

/** The card is offered only where the terminal took something that isn't all given back. */
export const mayRefundByCard = (payments: readonly RefundablePayment[]) =>
  byCard(payments).length > 0;
