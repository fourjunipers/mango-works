import type { LedgerRow } from "./order-page";
import type { PaymentEntry, PaymentMethod } from "./order-view";

/** A payment, or a deposit taken, that undo_payment() would take back now. */
export type Undoable = {
  id: string;
  kind: "payment" | "deposit_in";
  method: PaymentMethod;
  amount: number;
  receivedAt: string;
  /** It has a live paper, which the undo cancels. */
  hasPaper: boolean;
};

type Listed = {
  payment_id: string;
  kind: Undoable["kind"];
  method: PaymentMethod;
  amount: number;
  received_at: string;
  has_paper: boolean;
};

/** platform.undoable_payments()'s answer; a refusal offers nothing. */
export function undoableFrom(answer: unknown): Undoable[] {
  const read = answer as { ok?: boolean; payments?: Listed[] } | null;
  if (!read?.ok) return [];
  return (read.payments ?? []).map((p) => ({
    id: p.payment_id,
    kind: p.kind,
    method: p.method,
    amount: p.amount,
    receivedAt: p.received_at,
    hasPaper: p.has_paper,
  }));
}

/**
 * The list of payments as staff know it: a payment that was undone stays,
 * marked, and the row that undid it isn't shown as a refund beside it (no
 * money was given back). The two add up to nothing.
 */
export function withUndone(
  entries: readonly PaymentEntry[],
  rows: readonly LedgerRow[],
): PaymentEntry[] {
  const undoing = rows.filter((r) => r.typed_wrong && r.kind === "refund");
  const gone = new Set(undoing.map((r) => r.id));
  const undone = new Set(undoing.map((r) => r.refunds_payment_id));
  return entries
    .filter((e) => !gone.has(e.id))
    .map((e) => (undone.has(e.id) ? { ...e, undone: true } : e));
}
