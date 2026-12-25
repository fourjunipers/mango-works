import type { PickedCustomer } from "./customers";
import type { LineUnit } from "@mango/core/line-price";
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
 * The screen prices again only when the draft changes, so every refused
 * price offers "Price again" (Mark, 15 Dec 2026, issue 245 item 1): a
 * price that got no answer (no_answer, server_error) or was refused for
 * now (try_again: a pricing read timed out) says nothing about the draft,
 * and a refusal such as cant_be_priced can go once the owner adds a price.
 * It asks for the same draft once more (the next round) and never saves;
 * Save waits for that price.
 */
export type PriceAnswer =
  | { ok: true; priced: PricedDraft; units?: (LineUnit | null)[] }
  | {
      ok: false;
      reason: string;
      line?: number | null;
      /** With a price typed refused: what each line's price is for. */
      units?: (LineUnit | null)[];
      /** With customer_merged: the customer the picked one became. */
      mergedInto?: PickedCustomer;
    };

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

/** The price for `key` was refused, or got no answer: "Price again" is offered. */
export function showsPriceAgain(state: PriceShown, key: string): boolean {
  return state !== null && state.key === key && !state.answer.ok;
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
