import { staysOpen } from "./handover-checks";
import type { RefusalAnswer } from "./order-refusals";

/**
 * Where a pickup's refusal is shown: in its own dialog, with everything
 * typed, or, once that was closed, at the top of the page. A pickup takes no
 * money: that is the payment window's (lib/take-money.ts).
 */
export const pickupStays = (reason: string, open: boolean) => open && staysOpen(reason);

/**
 * Rentals whose booked time is over (Mark, 24 Dec 2026): their dates are
 * changed first, or staff who may edit return times say that the customer
 * already has the vehicle. The rentals' ids; null for any other refusal.
 */
export const overRentals = (refusal: RefusalAnswer): string[] | null =>
  refusal.reason === "rental_over" &&
  Array.isArray(refusal.rental_ids) &&
  refusal.rental_ids.length > 0
    ? refusal.rental_ids.filter((id): id is string => typeof id === "string")
    : null;

/** Nobody read a vehicle that the customer already had: its fields are not sent. */
export function withoutTheirs<T extends { rentalId: string }>(
  sent: T[] | null,
  alreadyOut: readonly string[],
): T[] | null {
  const rest = sent?.filter((s) => !alreadyOut.includes(s.rentalId)) ?? [];
  return rest.length > 0 ? rest : null;
}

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
