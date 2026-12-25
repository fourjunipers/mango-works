import type { LedgerRow } from "./order-page";
import type { PaymentMethod } from "./order-view";

/**
 * The refund window's two choices that depend on each other: the payment
 * and the way of giving back. The bank's terminal ("Credit card") gives back
 * only a payment it took itself, and that payment has to be named
 * (record_refund(), migration 20270101003740). Cash, transfer and "Other"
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
  /** "" for "Any payment with credit left". */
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
  payments.filter((p) => p.method === "terminal");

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
 * must never turn into cash by itself. cardRefusal() then says what is wrong.
 */
export function choosePayment(
  paymentId: string,
  method: RefundWay,
  payments: readonly RefundablePayment[],
): RefundChoice {
  const chosen = payments.find((p) => p.id === paymentId);
  return { paymentId, method: chosen?.method === "terminal" ? "terminal" : method };
}

/** A way is chosen: the card names the one card payment; of several, staff do. */
export function chooseWay(
  method: RefundWay,
  paymentId: string,
  payments: readonly RefundablePayment[],
): RefundChoice {
  if (method !== "terminal") return { paymentId, method };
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
 * Credit card is set, but the money belongs to a payment the terminal didn't
 * take: how that one was paid, and whether the database named it as the
 * credit's (`offered`) or staff chose it. Null: nothing to say.
 */
export function cardRefusal(
  { paymentId, method }: RefundChoice,
  offered: string | null,
  payments: readonly RefundablePayment[],
): { paid: PaymentMethod; credit: boolean } | null {
  if (method !== "terminal") return null;
  const payment = payments.find((p) => p.id === (offered ?? paymentId));
  if (!payment || payment.method === "terminal") return null;
  return { paid: payment.method ?? "other", credit: offered !== null };
}

/** The card is offered only where the terminal took something. */
export const mayRefundByCard = (payments: readonly RefundablePayment[]) =>
  byCard(payments).length > 0;
