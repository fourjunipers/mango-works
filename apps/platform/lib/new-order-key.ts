import type { NewOrderDraft } from "./new-order-draft";

/**
 * One order, one key (New order's form and the sheet). The database answers a
 * key it has seen with the order that key made, whatever was pressed then, and
 * writes nothing. So the same press again carries the same key; and once a
 * press got no answer, so do Reserve, Hold and Save as draft alike, until
 * something that is booked changes: if the first press did arrive, staff are
 * led to its order, and no bike is taken twice.
 */
export type Placing = "hold" | "draft" | "reserve";
export type SentOrder = {
  key: string;
  /** The draft and the button, exactly. */
  exact: string;
  /** What is booked: place, customer and lines with their dates. No note, no coupon. */
  booked: string;
  /** A press under this key got no sure answer: its order may be there. */
  lost: boolean;
};

export function keyFor(last: SentOrder | null, draft: NewOrderDraft, how: Placing, newKey: () => string): SentOrder {
  const exact = JSON.stringify({ draft, how });
  const booked = JSON.stringify([draft.locationId, draft.customerId, draft.lines]);
  return last && (last.exact === exact || (last.lost && last.booked === booked))
    ? { ...last, exact }
    : { key: newKey(), exact, booked, lost: false };
}

/** What a refusal leaves open: once lost, a later "no" says nothing of the first press. */
export const afterAnswer = (sent: SentOrder, reason: string): SentOrder =>
  reason === "no_answer" || reason === "server_error" ? { ...sent, lost: true } : sent;

/**
 * A walk-in pays right after Reserve. `found`: the state of an order an
 * earlier press had made; a hold or a draft is shown as it is, no payment asked.
 */
export const opensPayment = (how: Placing, found: string | undefined): boolean =>
  how === "reserve" && (found === undefined || found === "booked");
