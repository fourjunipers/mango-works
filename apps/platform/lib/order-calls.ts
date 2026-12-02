import "server-only";
import { createClient } from "@mango/db/platform-server";
import type { Overlap, RefusalAnswer } from "./order-refusals";
import { isOrderTryAgain } from "./try-again";

/**
 * Every call the order screens make to an order, ledger or rental-change
 * function goes through `orderCall()` (Phase 3 stage 9), as the signed-in
 * member: the database checks the role and the staff permissions, and its
 * answer comes back as it is. A lock that could not be had in time (55P03,
 * 57014, 40P01) is answered `try_again` with nothing written, as
 * lib/staff-booking.ts does; any other error is thrown.
 */

// create_order() is reached only through lib/staff-booking.ts (bookAsStaff).
export type OrderFunction =
  | "hold_order"
  | "reserve_order"
  | "confirm_order"
  | "cancel_order"
  | "assign_order_units"
  | "pick_up"
  | "revert_pickup"
  | "return_rental"
  | "revert_return"
  | "archive_order"
  | "unarchive_order"
  | "save_order"
  | "change_rental_dates"
  | "add_to_order"
  | "unreserve_order"
  | "cancel_rental"
  | "restore_order"
  | "swap_order_coupon"
  | "extend_rental"
  | "swap_rental_unit"
  | "return_early"
  | "edit_return_time"
  | "record_payment"
  | "record_refund"
  | "record_deposit"
  | "write_off_credit"
  | "save_customer";

export type Answer = ({ ok: true } & Record<string, unknown>) | RefusalAnswer;

export type Db = Awaited<ReturnType<typeof createClient>>;

export async function orderCall(
  db: Db,
  fn: OrderFunction,
  args: Record<string, unknown>,
): Promise<Answer> {
  const { data, error } = await db.rpc(fn as never, args as never);
  if (error) {
    if (isOrderTryAgain(error)) return { ok: false, reason: "try_again" };
    throw Object.assign(new Error(error.message), { code: error.code });
  }
  return data as unknown as Answer;
}

/**
 * What a server action of the order screens answers: done (with what the
 * screen needs next), or the database's refusal as it was given (shown in
 * words by components/order/refusal.tsx), with the booking in the way for
 * an overlap.
 */
export type ActionResult<T extends object = object> =
  | ({ ok: true } & T)
  | { ok: false; refusal: RefusalAnswer; overlap?: Overlap | null };

export function refused(
  refusal: RefusalAnswer,
  overlap?: Overlap | null,
): { ok: false; refusal: RefusalAnswer; overlap?: Overlap | null } {
  return overlap === undefined ? { ok: false, refusal } : { ok: false, refusal, overlap };
}
