import "server-only";
import { createClient } from "@mango/db/platform-server";
import { createPriceWriter, type PriceWriterDb } from "@mango/db/price-writer";
import { isPriceWriter, type PriceWriter } from "@mango/db/price-writers";
import {
  isKnownRefusal,
  type Overlap,
  type RefusalAnswer,
} from "./order-refusals";
import { closeStaleSoon } from "./payments/stale-soon";
import { isOrderTryAgain } from "./try-again";

/**
 * Every call the order screens make to an order, ledger or rental-change
 * function goes through `orderCall()` (Phase 3 stage 9), as the signed-in
 * member: the database checks the role and the staff permissions, and its
 * answer comes back as it is. A lock that could not be had in time (55P03,
 * 57014, 40P01) is answered `try_again` with nothing written, as
 * lib/staff-booking.ts does; no answer at all is `no_answer` (calledError);
 * any other error is answered as a refusal too (refusalOfError), never thrown.
 *
 * **The 14 price-writing functions** (@mango/db/price-writers; neon-move-plan.md
 * row 5.3, §8a point 7) are sent through @mango/db/price-writer instead of
 * `db`: with the switch on, as `platform_server` with the staff member's id
 * (the database still judges them as that member); with it off, through the
 * user's own client, as before. The writer is asked for only here, when the
 * call is made: after the action's session check and its pricing. Every
 * other function (the ledger, save_customer, the status functions) stays on
 * `db`, the user's own client.
 */

// create_order() is reached only through lib/staff-booking.ts (bookAsStaff).
export type OrderFunction =
  | "hold_order"
  | "reserve_order"
  | "confirm_order"
  | "cancel_order"
  | "send_booking_canceled"
  | "send_order_mail"
  | "assign_order_units"
  | "pick_up"
  | "revert_pickup"
  | "return_rental"
  | "revert_return"
  | "correct_check"
  | "archive_order"
  | "unarchive_order"
  | "save_order"
  | "change_rental_dates"
  | "change_line_price"
  | "add_to_order"
  | "unreserve_order"
  | "cancel_rental"
  | "restore_order"
  | "swap_order_coupon"
  | "add_staff_charge"
  | "add_unit_charge"
  | "void_staff_charge"
  | "unit_charge_target"
  | "extend_rental"
  | "swap_rental_unit"
  | "set_order_deposit"
  | "return_early"
  | "edit_return_time"
  | "change_late_charge"
  | "take_order_money"
  | "record_refund"
  | "record_deposit"
  | "write_off_credit"
  | "undo_payment"
  | "save_customer";

export type Answer = ({ ok: true } & Record<string, unknown>) | RefusalAnswer;

export type Db = Awaited<ReturnType<typeof createClient>>;

/**
 * What is done to an order may change what its payment link asks for: once
 * the answer has gone, a page that asks for something else is closed.
 */
export async function orderCall(
  db: Db,
  fn: OrderFunction,
  args: Record<string, unknown>,
): Promise<Answer> {
  const answer = await callIt(db, fn, args);
  const orderId = answer.ok && orderOf(args, answer);
  if (orderId && typeof args.p_tenant_id === "string") closeStaleSoon(args.p_tenant_id, orderId);
  return answer;
}

/** The order a call was about: named by itself, in its request, or in the answer. */
function orderOf(args: Record<string, unknown>, answer: Answer): string | null {
  const named = [args.p_order_id, ...Object.values(args).map((v) => (v as { order_id?: unknown } | null)?.order_id)];
  const id = [...named, (answer as Record<string, unknown>).order_id].find((v) => typeof v === "string");
  return typeof id === "string" ? id : null;
}

async function callIt(
  db: Db,
  fn: OrderFunction,
  args: Record<string, unknown>,
): Promise<Answer> {
  if (isPriceWriter(fn)) return priceWriterCall(fn, args);
  const { data, error } = await db.rpc(fn as never, args as never);
  if (error) return calledError(error, fn);
  return data as unknown as Answer;
}

/**
 * One of the 14 through @mango/db/price-writer, made now. No session: it
 * signed and sent nothing, answered not_allowed. Anything else it throws (a
 * missing setting) is logged by its code and answered server_error.
 */
async function priceWriterCall(
  fn: OrderFunction & PriceWriter,
  args: Record<string, unknown>,
): Promise<Answer> {
  let writer: PriceWriterDb;
  try {
    writer = await createPriceWriter();
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code === "no_session") return { ok: false, reason: "not_allowed" };
    console.error("price writer not made", typeof code === "string" ? code : "");
    return { ok: false, reason: "server_error" };
  }
  const { data, error } = await writer.rpc(fn, args);
  if (error) return calledError(error, fn);
  return data as unknown as Answer;
}

/**
 * An error of a call that was sent. Without a code it is not the database's:
 * the connection dropped, and it may have been saved (as lib/cash-save.ts).
 * Its message is not logged: it is the network's.
 */
function calledError(
  error: { code?: string; message: string },
  fn: OrderFunction,
): RefusalAnswer {
  if (error.code) return refusalOfError(error, fn);
  console.error("order function gave no answer");
  return { ok: false, reason: "no_answer" };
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
 * anything else is server_error, whatever its message says (re-check of PR
 * 106), logged here by its code and `what` was called, never by its text: a
 * database error's text can hold a row, with a customer's name and phone.
 */
export function refusalOfError(
  error: { code?: string; message: string },
  what = "unnamed call",
): RefusalAnswer {
  if (isOrderTryAgain(error)) return { ok: false, reason: "try_again" };
  const byCode = error.code !== undefined ? REASON_BY_CODE[error.code] : undefined;
  if (byCode) return { ok: false, reason: byCode };
  if (
    error.code !== undefined &&
    RAISED_REASON_CODES.includes(error.code) &&
    isKnownRefusal(error.message)
  )
    return { ok: false, reason: error.message };
  console.error("order function error", what, error.code);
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
