/**
 * What a refund makes owed again (issue 130; Mark, 15 Dec 2026: warn and
 * allow). The refund dialog starts at the order's credit (order_money's
 * `credit`: unplaced money plus credit charges not used up). A refund above
 * it is taken off what was paid on charges, so `amount − credit` is owed
 * again: the dialog says so and asks a second time before it records it.
 *
 * Minor units in, minor units out (the currency's own exponent). Nothing is
 * warned of for an amount that is not a positive whole number: the form
 * refuses that itself.
 *
 * The figure is the page's: the credit can change before the refund lands.
 * The dialog sends it as `owed_again`, and record_refund() answers
 * `credit_changed` when the refund would take more off paid charges
 * (migration 20261231000100).
 */
export function refundOwedAgain(amount: number, credit: number): number {
  if (!Number.isSafeInteger(amount) || amount <= 0) return 0;
  return Math.max(0, amount - Math.max(0, credit));
}

/**
 * The refund dialog's step (issue 130). `owed` is what the amount typed
 * makes owed again (refundOwedAgain()); `asked` is the figure the first
 * press asked about, or null. Nothing owed: the press sends. Owed and not
 * asked about this very figure: warn, and the press only asks. Asked about
 * it: the second press sends. A changed amount, or a credit the page read
 * again, is another figure, so it warns again.
 */
export function refundStep(
  owed: number,
  asked: number | null,
): "send" | "warn" | "confirm" {
  if (owed <= 0) return "send";
  return asked === owed ? "confirm" : "warn";
}
