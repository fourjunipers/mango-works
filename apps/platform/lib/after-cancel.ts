/**
 * What Cancel order opens by itself once the order is canceled: the refund's
 * window and the deposit's, one after the other. The cancel and the money
 * stay calls of their own, so an answer lost in between leaves a canceled
 * order that says "Paid too much", with both choices.
 */
export type AfterCancel = "refund" | "deposit";

export function nextAfterCancel(
  steps: readonly AfterCancel[],
  order: {
    canceled: boolean;
    /** Paid too much, as the page has read it. */
    credit: number;
    /** Deposit money still with the shop. */
    deposit: number;
  },
): { open: AfterCancel | null; rest: AfterCancel[] } | null {
  // Not read again yet: the amounts are the ones from before the cancel.
  if (steps.length === 0 || !order.canceled) return null;
  const at = steps.findIndex((s) => (s === "refund" ? order.credit : order.deposit) > 0);
  return at < 0 ? { open: null, rest: [] } : { open: steps[at], rest: steps.slice(at + 1) };
}
