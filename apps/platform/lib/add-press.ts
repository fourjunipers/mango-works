import type { AddAsked } from "@/app/[tenant]/orders/[id]/change-actions";

/**
 * One press of "Add products" (20270101003870), from the press until a sure
 * answer comes. The database adds what a key names once, and keeps the key
 * only when it added something: so the same lines always go with the same key,
 * and a press after a lost answer can't add twice.
 *
 * Kept by the dialogs' frame and not by the window, so that closing the window
 * doesn't forget it; leaving the page does.
 */
export type AddPress<C = unknown> = {
  key: string;
  orderId: string;
  asked: AddAsked[];
  /** What the window shows of them. */
  chosen: C[];
  startsAt: string;
  endsAt: string;
  /** The figures it was first sent with. */
  figures: { total: number; deposit: number };
  /** It may have been saved: its lines can't be changed. */
  locked: boolean;
};

/** The key of a press of these lines: the one before, unless a line was changed. */
export function pressOf<C>(
  before: AddPress<C> | null,
  now: Omit<AddPress<C>, "key" | "locked">,
  newKey: () => string,
): AddPress<C> {
  if (before && (before.locked || JSON.stringify(before.asked) === JSON.stringify(now.asked)))
    return before;
  return { ...now, key: newKey(), locked: false };
}

/** Answers of the database about this very press: it added nothing. */
const SURE: readonly string[] = [
  "not_booked",
  "not_editable",
  "not_found",
  "unavailable",
  "unit_taken",
  "hold_expired",
  "charges_changed",
];
/** Answers that leave open whether the press was saved, also the first time. */
const LOST: readonly string[] = ["no_answer", "server_error", "try_again"];

/**
 * After an answer: null forgets the press. A refusal given before the
 * database was asked (total_changed and its like) says nothing of a press
 * before it, so what was locked stays locked.
 */
export function pressAfter<C>(
  press: AddPress<C>,
  answer: { ok: true } | { ok: false; refusal: { reason: string } },
): AddPress<C> | null {
  if (answer.ok || answer.refusal.reason === "key_reused") return null;
  const { reason } = answer.refusal;
  if (LOST.includes(reason)) return { ...press, locked: true };
  if (SURE.includes(reason)) return { ...press, locked: false };
  return press;
}
