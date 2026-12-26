/**
 * The refund window (one-order-page plan, section 18): money given back in
 * one press, platform.refund_order(). Pure: the lines it shows, what it
 * sends, and when it stays open. The database decides the money; it compares
 * the numbers sent with its own, so what is sent is always what was shown.
 *
 * What is paid too much goes back first. The rest is the lowering: the order
 * costs that much less, and nothing becomes owed again. Minor units
 * throughout.
 */
import { parseMoney } from "./money";
import type { RefundablePayment, RefundWay } from "./refund-way";

/** The order's money as the window shows it. */
export type RefundSum = {
  /** What the order costs: its charges, void ones left out. */
  total: number;
  /** Paid too much. */
  credit: number;
  /** Still to pay; a refund doesn't change it. */
  open: number;
  payments: RefundablePayment[];
};

export function refundSumOf(
  order: { totals: { total: number }; payments: { credit: number; balance: number } },
  payments: RefundablePayment[],
): RefundSum {
  return {
    total: order.totals.total,
    credit: order.payments.credit,
    open: Math.max(order.payments.balance, 0),
    payments,
  };
}

/** `paymentId`: "" for "Automatically". */
export type RefundTyped = { amount: string; paymentId: string; method: RefundWay; note: string };

/** The grey lines under the form, in their order. */
export type RefundLine =
  | { key: "creditNow" | "creditFirst" | "stays"; amount: number }
  | { key: "costs"; then: number; now: number }
  | { key: "split"; deposit: number; rental: number };

export type CheckedRefund = {
  /** 0: nothing that can be sent is typed. */
  amount: number;
  lowers: number;
  paymentId: string;
  method: RefundWay;
  note: string | null;
  /** Something is typed, and it is no amount. */
  bad: boolean;
  atMost: number;
  tooMuch: boolean;
  lines: RefundLine[];
  ready: boolean;
};

/**
 * "At most": what is left of the rental's payments and of a kept deposit
 * that is chosen; of one that isn't, only as much as was paid too much. By
 * card, what that payment has left. Where the money paid too much lies, only
 * the database knows: its own limit (`cap`, from refund_exceeds_payment)
 * wins when it is lower.
 */
function atMostOf({ paymentId, method }: RefundTyped, sum: RefundSum) {
  const left = (of: (p: RefundablePayment) => boolean) =>
    sum.payments.filter(of).reduce((all, p) => all + Math.max(p.left, 0), 0);
  if (method === "terminal") return left((p) => p.id === paymentId && p.method === "terminal");
  const notChosen = (p: RefundablePayment) => p.method === "deposit" && p.id !== paymentId;
  return left((p) => !notChosen(p)) + Math.min(left(notChosen), sum.credit);
}

export function checkRefund(
  typed: RefundTyped,
  sum: RefundSum,
  currency: string,
  cap?: number | null,
): CheckedRefund {
  const parsed = typed.amount.trim() === "" ? 0 : parseMoney(typed.amount, currency);
  const amount = parsed !== null && parsed > 0 ? parsed : 0;
  const bad = typed.amount.trim() !== "" && amount === 0;
  const lowers = Math.max(amount - sum.credit, 0);
  const chosen = sum.payments.find((p) => p.id === typed.paymentId);
  const needsCard = typed.method === "terminal" && chosen?.method !== "terminal";
  const atMost = Math.min(atMostOf(typed, sum), cap ?? Infinity);
  const tooMuch = !needsCard && amount > atMost;

  const lines: RefundLine[] = [];
  if (!tooMuch) {
    if (sum.credit > 0)
      lines.push({ key: lowers > 0 ? "creditFirst" : "creditNow", amount: sum.credit });
    if (lowers > 0) lines.push({ key: "costs", then: sum.total - lowers, now: sum.total });
    if (amount > 0 && sum.open > 0) lines.push({ key: "stays", amount: sum.open });
    // Sure only once the lowering alone empties the deposit: what is paid too
    // much goes first, and may lie on either.
    if (chosen?.method === "deposit" && amount > chosen.left && lowers >= chosen.left)
      lines.push({ key: "split", deposit: chosen.left, rental: amount - chosen.left });
  }
  return {
    amount,
    lowers,
    paymentId: typed.paymentId,
    method: typed.method,
    note: typed.note.trim() || null,
    bad,
    atMost,
    tooMuch,
    lines,
    ready: amount > 0 && !tooMuch && !needsCard,
  };
}

/** One press, exactly as it is sent, and sent again after a lost answer. */
export type RefundPress = {
  amount: number;
  method: RefundWay;
  note: string | null;
  paymentId: string | null;
  /** The numbers shown: the lowering, what the order costs, what is paid too much. */
  lowers: number;
  total: number;
  credit: number;
  idempotencyKey: string;
};

/** The same press as the last one is that very request; anything changed has a new key. */
export function refundPressOf(
  checked: CheckedRefund,
  sum: RefundSum,
  last: RefundPress | null,
  newKey: () => string,
): RefundPress | null {
  if (!checked.ready) return null;
  const press = {
    amount: checked.amount,
    method: checked.method,
    note: checked.note,
    paymentId: checked.paymentId || null,
    lowers: checked.lowers,
    total: sum.total,
    credit: sum.credit,
  };
  const same = (Object.keys(press) as (keyof typeof press)[]).every((k) => last?.[k] === press[k]);
  return last && same ? last : { ...press, idempotencyKey: newKey() };
}

/** What the order's numbers are now, and what the window had shown. */
export type RefundChanged = { key: "changedCost" | "changedCredit"; was: number; now: number };

/**
 * After credit_changed: what is no longer as it was shown. What the order
 * costs first; else what is paid too much. Null: the answer names no other
 * number.
 */
export function whatChanged(
  shown: { total: number; credit: number },
  { reason, total, credit }: { reason: string } & Record<string, unknown>,
): RefundChanged | null {
  if (reason !== "credit_changed") return null;
  if (typeof total === "number" && total !== shown.total)
    return { key: "changedCost", was: shown.total, now: total };
  if (typeof credit === "number" && credit !== shown.credit)
    return { key: "changedCredit", was: shown.credit, now: credit };
  return null;
}

/** Nothing was stored, and another press can help: the form stays. Only after credit_changed the amount is typed again. */
export const refundStays = (reason: string) =>
  [
    "credit_changed",
    "refund_exceeds_payment",
    "terminal_credit_elsewhere",
    "refund_other_payment",
    "refund_credit_first",
    "invalid_payment",
    "open_changed",
    "charge_rules_changed",
    "try_again",
  ].includes(reason);

/**
 * Papers 1.R: staff named a payment that what was paid too much does not
 * belong to, and the database answered `refund_other_payment` with the one
 * it does (migration 20270101003210). The payment to offer in the window, or
 * null: another refusal, or a payment the window does not know.
 */
export function offeredPayment(
  refusal: { reason: string } & Record<string, unknown>,
  payments: readonly { id: string }[],
): string | null {
  if (refusal.reason !== "refund_other_payment") return null;
  const id = refusal.payment_id;
  return typeof id === "string" && payments.some((p) => p.id === id)
    ? id
    : null;
}
