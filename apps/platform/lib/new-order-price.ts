import type { PricedDraft } from "./new-order-draft";

/**
 * New order's price as the screen holds it, and what its Save buttons send
 * (issue 153). TODAY'S RULES, written out so the pins in
 * new-order-price.test.ts are seen red against them: the screen keeps the
 * last answer whatever draft it priced, and Save sends whatever is held,
 * figures or none.
 */
export type PriceAnswer =
  | { ok: true; priced: PricedDraft }
  | { ok: false; reason: string };

/** The answer held, and the draft (and round) it priced. */
export type PriceShown = { key: string; answer: PriceAnswer } | null;

export const priceKey = (draft: unknown, round: number): string => {
  void round;
  return JSON.stringify(draft);
};

export function shownForSave(state: PriceShown, key: string): PricedDraft | null {
  void key;
  return state?.answer.ok ? state.answer.priced : null;
}

export function showsPriceAgain(state: PriceShown, key: string): boolean {
  void state;
  void key;
  return false;
}

export async function saveWith(
  state: PriceShown,
  key: string,
  send: (shown: PricedDraft) => Promise<unknown>,
): Promise<boolean> {
  await send(shownForSave(state, key) as PricedDraft);
  return true;
}
