import { staysOpen } from "./handover-checks";
import type { RefusalAnswer } from "./order-refusals";

/**
 * Where a pickup's refusal is shown: in its own dialog, with everything
 * typed, or, once that was closed, at the top of the page. A pickup takes no
 * money: that is the payment window's (lib/take-money.ts).
 */
export const pickupStays = (reason: string, open: boolean) => open && staysOpen(reason);

/**
 * More than an hour before the start: a question in the pickup's own dialog,
 * not a refusal (Mark, 25 Dec 2026). Of several rentals, the one that starts
 * last. Null for any other refusal.
 */
export const earlyStart = (
  refusal: RefusalAnswer,
): { startsAt: string; rentalId: string | null } | null =>
  refusal.reason === "before_pickup_time" && typeof refusal.starts_at === "string"
    ? {
        startsAt: refusal.starts_at,
        rentalId: typeof refusal.rental_id === "string" ? refusal.rental_id : null,
      }
    : null;
