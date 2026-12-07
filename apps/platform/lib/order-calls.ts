import "server-only";
import { createClient } from "@mango/db/platform-server";
import {
  isKnownRefusal,
  type Overlap,
  type RefusalAnswer,
} from "./order-refusals";
import { isOrderTryAgain } from "./try-again";

/**
 * Every call the order screens make to an order, ledger or rental-change
 * function goes through `orderCall()` (Phase 3 stage 9), as the signed-in
 * member: the database checks the role and the staff permissions, and its
 * answer comes back as it is. A lock that could not be had in time (55P03,
 * 57014, 40P01) is answered `try_again` with nothing written, as
 * lib/staff-booking.ts does; any other error is answered as a refusal too
 * (refusalOfError), never thrown.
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
  | "change_late_charge"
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
  if (error) return refusalOfError(error);
  return data as unknown as Answer;
}

/**
 * The codes the order functions raise their own reasons with: `raise
 * exception '<reason>'` (P0001) or `using errcode = '22023'`.
 */
const RAISED_REASON_CODES: readonly string[] = ["P0001", "22023"];

/**
 * Refusals raised with a code of their own, read by that code alone, never
 * by the message (CLAUDE.md: branch on an error's code). swap_order_coupon()
 * catches RSV05 itself and answers the reason; this is the app's side.
 */
const REASON_BY_CODE: Readonly<Record<string, string>> = {
  RSV05: "coupon_not_combinable_with_returning",
};

/**
 * A database error as a refusal the screens say in words (review of PR
 * 106: a raised error landed on "Something went wrong" and lost the
 * draft). A lock not had in time is try_again; an error the functions
 * raised themselves (by its code, as the root rules ask, then its reason:
 * invalid_request, invalid_charge, customer_not_found, …) is that reason;
 * anything else is server_error, logged here with its code, whatever its
 * message says (re-check of PR 106).
 */
export function refusalOfError(error: {
  code?: string;
  message: string;
}): RefusalAnswer {
  if (isOrderTryAgain(error)) return { ok: false, reason: "try_again" };
  const byCode = error.code !== undefined ? REASON_BY_CODE[error.code] : undefined;
  if (byCode) return { ok: false, reason: byCode };
  if (
    error.code !== undefined &&
    RAISED_REASON_CODES.includes(error.code) &&
    isKnownRefusal(error.message)
  )
    return { ok: false, reason: error.message };
  console.error("order function error", error.code, error.message);
  return { ok: false, reason: "server_error" };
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
