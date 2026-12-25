/**
 * Assign or change the bike of a rental before pickup (§9 "Change
 * vehicle"; plan §3.3: assign_order_units(), the named wrapper of the
 * assign_units core; the order follow-ups after stage 9, Mark, 3 Dec 2026).
 *
 * Same product only, at the rental's place. It moves no money: a unit of
 * the same product costs the same, so nothing is re-priced. Which bikes are
 * free is asked of the database (lib/bike-list-read.ts), which checks again
 * under its locks when one is set.
 */
import type { ChangeContext } from "./order-changes";

/** A vehicle rental that is held or reserved: the stages it can be (re)assigned in. */
export function assignable(ctx: ChangeContext, rentalId: string) {
  const rental = ctx.rentals.find((r) => r.id === rentalId);
  if (!rental || rental.product_type !== "vehicle" || rental.parent_rental_id !== null)
    return null;
  const live = ctx.reservations.filter(
    (r) => r.rental_id === rentalId && ["held", "reserved", "out"].includes(r.state),
  );
  // One live reservation, not yet out (the core's own rule).
  if (live.length !== 1 || live[0].state === "out") return null;
  return { rental, reservation: live[0] };
}

/**
 * The product to ask for "the booking in the way" of a rental: the one its
 * live (held or reserved) reservation names now, which move_unit() changes
 * before pickup, else the rental's as booked.
 */
export function liveProductId(
  ctx: ChangeContext,
  rental: { id: string; product_id: string },
): string {
  const live = ctx.reservations.find(
    (r) => r.rental_id === rental.id && ["held", "reserved"].includes(r.state),
  );
  return live?.product_id ?? rental.product_id;
}
