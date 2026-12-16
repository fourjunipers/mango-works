/**
 * Which photos a vendor form saves after taking some off (issue #157).
 * Files are deleted first, then the row is written (Mark, D1, 16 Dec 2026):
 * a photo whose file stayed is never dropped from the row, so nothing stays
 * public that the owner can't see listed. Pure: the delete itself is
 * @mango/db/storage's deletePhotos().
 */
import type { ActionState } from "@/lib/forms";

/** The vendor reads this when a photo couldn't be deleted (Errors.photoDeleteFailed). */
export const photoDeleteFailed: ActionState = {
  status: "error",
  notice: "photoDeleteFailed",
};

/** The stored files on `before` that `after` dropped (never a /public placeholder). */
export function storedPhotosRemoved(
  before: string[],
  after: string[],
): string[] {
  return before.filter((p) => !after.includes(p) && !p.startsWith("/"));
}

/**
 * The row's photos once the deletes are done: the new list, then any photo
 * whose file was `kept`. If that is over `max` (the row's CHECK), the old
 * list without the files that did go: the vendor's other photo changes are
 * not saved then, and they are told to try again.
 */
export function photosToSave(
  before: string[],
  after: string[],
  kept: string[],
  max: number,
): string[] {
  const next = [
    ...after,
    ...before.filter((p) => kept.includes(p) && !after.includes(p)),
  ];
  if (next.length <= max) return next;
  const gone = storedPhotosRemoved(before, after).filter(
    (p) => !kept.includes(p),
  );
  return before.filter((p) => !gone.includes(p));
}

/** The paths of a failed delete to keep: those it names, or all asked if it names none. */
export function keptOf(asked: string[], kept: string[]): string[] {
  const named = asked.filter((p) => kept.includes(p));
  return named.length > 0 ? named : asked;
}
