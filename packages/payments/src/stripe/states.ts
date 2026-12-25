/**
 * Stripe's words into ours: the one table. Read on 25 December 2026, for the
 * API version in calls.ts; the address is beside each part.
 *
 * A word that isn't here throws, and the client answers `no_answer`: never a
 * guess about money.
 */
import type { DisputeState, RefundState } from "../types";

function look<T>(table: Readonly<Record<string, T>>, word: unknown): T {
  if (typeof word === "string" && Object.hasOwn(table, word))
    return table[word];
  throw new TypeError("Stripe says a word that isn't in the table");
}

/**
 * A page and the payment under it, before the arrivals of money are looked
 * at. `money`: it has arrived. `closed`: nobody can pay there any more.
 */
export type PageWord =
  | "awaiting_customer"
  | "processing"
  | "failed"
  | "held"
  | "canceled"
  | "money"
  | "closed";

/**
 * Pages: https://docs.stripe.com/api/checkout/sessions/object (`status`)
 * Payments: https://docs.stripe.com/api/payment_intents/object (`status`),
 * https://docs.stripe.com/payments/paymentintents/lifecycle
 *
 * `none`: Stripe makes the payment only when the customer begins to pay. A
 * pair that isn't here can't be, by Stripe's pages.
 */
const PAGES: Record<string, Record<string, PageWord>> = {
  open: {
    none: "awaiting_customer",
    // The first try, or the next one after a refusal.
    requires_payment_method: "awaiting_customer",
    requires_confirmation: "awaiting_customer",
    // 3-D Secure, or a PromptPay code on the screen.
    requires_action: "awaiting_customer",
    processing: "processing",
    requires_capture: "held",
    succeeded: "money",
  },
  complete: {
    // The bank said no after the customer had finished.
    requires_payment_method: "failed",
    processing: "processing",
    requires_capture: "held",
    canceled: "canceled",
    succeeded: "money",
  },
  expired: {
    none: "closed",
    requires_payment_method: "closed",
    requires_confirmation: "closed",
    requires_action: "closed",
    canceled: "closed",
    processing: "processing",
    requires_capture: "held",
    succeeded: "money",
  },
};

export const pageWord = (page: string, payment: string | null): PageWord =>
  look(look(PAGES, page), payment === null ? "none" : payment);

/** https://docs.stripe.com/api/refunds/object (`status`) */
const REFUNDS: Record<string, RefundState> = {
  pending: "pending",
  // PromptPay: Stripe has asked the customer for a bank account.
  requires_action: "needs_customer",
  succeeded: "done",
  failed: "failed",
  canceled: "canceled",
};

export const refundState = (word: string | null): RefundState =>
  look(REFUNDS, word);

/** https://docs.stripe.com/api/disputes/object (`status`) */
const DISPUTES: Record<string, { state: DisputeState; toAnswer: boolean }> = {
  // The bank only asks. No money has moved.
  warning_needs_response: { state: "warning", toAnswer: true },
  warning_under_review: { state: "warning", toAnswer: false },
  warning_closed: { state: "won", toAnswer: false },
  needs_response: { state: "open", toAnswer: true },
  under_review: { state: "open", toAnswer: false },
  appeal_needs_response: { state: "open", toAnswer: true },
  appeal_under_review: { state: "open", toAnswer: false },
  // Settled before it became a dispute.
  prevented: { state: "won", toAnswer: false },
  won: { state: "won", toAnswer: false },
  lost: { state: "lost", toAnswer: false },
};

export const disputeState = (word: string) => look(DISPUTES, word);

/**
 * Why a hold ended without being taken.
 * https://docs.stripe.com/api/payment_intents/object (`cancellation_reason`)
 */
const HOLD_ENDS: Record<string, "released" | "ran_out"> = {
  // Nothing said: a person did it.
  none: "released",
  requested_by_customer: "released",
  abandoned: "released",
  duplicate: "released",
  fraudulent: "released",
  // Stripe itself, when the bank's time was over.
  expired: "ran_out",
  automatic: "ran_out",
};

export const holdEnd = (reason: string | null) =>
  look(HOLD_ENDS, reason === null ? "none" : reason);
