import { notFound } from "next/navigation";

/**
 * The pilot switch: parts of the staff screens that are hidden while a shop
 * starts testing. NEXT_PUBLIC_PILOT_HIDE is a comma-separated list of the
 * words below; unset or empty hides nothing (the screens as they always
 * were). Unknown words are ignored. UI only: server actions stay as they are.
 *
 * - "coupons": Settings › Coupons, the coupon cards and inputs on New order,
 *   the order page and the Price check.
 * - "booking-rules": Settings › Booking rules.
 * - "moto-mangos": a product's Moto Mangos tab.
 *
 * The variable is public so client components read it too: it is read at
 * build time there, so a change needs a new deploy.
 */
export const pilotWords = ["coupons", "booking-rules", "moto-mangos"] as const;
export type PilotWord = (typeof pilotWords)[number];

/** The words a raw value lists, each once, in the order given. */
export function parsePilotHide(raw: string | undefined): PilotWord[] {
  const listed = (raw ?? "")
    .split(",")
    .map((word) => word.trim().toLowerCase());
  return pilotWords.filter((word) => listed.includes(word)).sort(
    (a, b) => listed.indexOf(a) - listed.indexOf(b),
  );
}

/** Whether the switch lists this word. Reads the variable on every call. */
export function isPilotHidden(
  word: PilotWord,
  raw: string | undefined = process.env.NEXT_PUBLIC_PILOT_HIDE,
): boolean {
  return parsePilotHide(raw).includes(word);
}

/** A hidden page is answered "Page not found". Call it after the page's own access check. */
export function pilotNotFound(word: PilotWord): void {
  if (isPilotHidden(word)) notFound();
}

/** An order's "More" menu without the actions the switch hides. */
export function withoutHiddenMore<T extends { action: string }>(
  more: readonly T[],
): T[] {
  return more.filter(
    (m) => !(m.action === "coupon" && isPilotHidden("coupons")),
  );
}
