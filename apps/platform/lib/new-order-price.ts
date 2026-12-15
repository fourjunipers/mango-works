import type { PricedDraft } from "./new-order-draft";

/**
 * New order's price as the screen holds it, and what its Save buttons send
 * (Mark, 15 Dec 2026, issue 153, D5).
 *
 * An answer counts only for the draft, and the round, it priced: Reserve,
 * Hold and Save as draft send the figures shown for THIS draft (placeOrder()
 * requires them, and bookAsStaff() refuses total_changed when it prices
 * otherwise), and nothing while its price hasn't arrived or when it was
 * refused. Today's refusals are the same at Save (both run serverProblem()
 * and planStaffBooking()), so a refused price costs staff nothing.
 *
 * A price that got no answer (no_answer: none came back; server_error:
 * something broke on the way) says nothing about the draft, and the screen
 * prices again only when the draft changes: "Price again" asks for the same
 * draft once more (the next round). Save waits for that price.
 */
export type PriceAnswer =
  | { ok: true; priced: PricedDraft }
  | { ok: false; reason: string };

/** The answer held, and the key (draft and round) it priced. */
export type PriceShown = { key: string; answer: PriceAnswer } | null;

/**
 * What a price is for: the draft as sent and the round. A new round
 * (Price again, or a Save refused total_changed) is a new key, so the
 * answer before it no longer lets Save send.
 */
export const priceKey = (draft: unknown, round: number): string =>
  JSON.stringify({ draft, round });

/** The figures shown for `key`, or null: Save is off. */
export function shownForSave(state: PriceShown, key: string): PricedDraft | null {
  return state && state.key === key && state.answer.ok ? state.answer.priced : null;
}

/** The answers that say nothing about the draft: pricing again may answer. */
const NO_ANSWER_REASONS = new Set(["no_answer", "server_error"]);

/** The price for `key` got no answer: "Price again" is offered. */
export function showsPriceAgain(state: PriceShown, key: string): boolean {
  return (
    state !== null &&
    state.key === key &&
    !state.answer.ok &&
    NO_ANSWER_REASONS.has(state.answer.reason)
  );
}

/**
 * A Save: `send` with the figures shown for `key`, or nothing (false) when
 * there are none.
 */
export async function saveWith(
  state: PriceShown,
  key: string,
  send: (shown: PricedDraft) => Promise<unknown>,
): Promise<boolean> {
  const shown = shownForSave(state, key);
  if (!shown) return false;
  await send(shown);
  return true;
}
