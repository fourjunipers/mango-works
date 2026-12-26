/**
 * The order functions' refusals in words (Phase 3 stage 9). Every order
 * function answers `{ ok: false, reason }` with nothing written (a hold that
 * ran out stays settled); the screens never guess what the database would
 * say, they show what it said. Each reason the Phase 3 migrations return is
 * named here once, with the message key it is shown under
 * (`OrderActions.refusal.<key>`); a reason not on the list is shown as
 * "refused" with the reason's own code, so nothing is ever silent.
 *
 * The overlap refusal (§8 row 9: "This vehicle is booked from … (order
 * #…)") needs the booking in the way. create_order() names only the line,
 * so the screen asks the hover card's read (product_orders) which of the
 * product's orders holds the unit over those dates: `overlapOf()`.
 */

import { asksAboutReadings } from "./handover-checks";

/** Every reason an order, ledger or rental-change function answers. */
export const refusalReasons = [
  // Every function
  "not_allowed",
  // A booking of the shop's own page still held: cancel only (20270101003640)
  "online_hold",
  "not_found",
  "try_again",
  "not_booked",
  "hold_expired",
  "stale",
  "bookings_changed",
  // Booking and stock
  "unit_taken",
  "unit_twice",
  "unavailable",
  "nothing_to_reserve",
  "not_reservable",
  "not_held",
  "not_draft",
  "not_assignable",
  "too_many_lines",
  "customer_needed",
  "customer_not_found",
  // Customer profiles (20270101001600): raised by customers_guard, and from
  // PR 3 by the guards on orders and coupon uses, when a customer was merged
  // away or deleted since the screen read them
  "customer_merged",
  "customer_anonymised",
  "coupon_not_valid",
  "coupon_used_up",
  "coupon_refused",
  "coupon_not_combinable_with_returning",
  "cant_be_priced",
  "not_listed",
  "cap_reached",
  // Status
  "blocked",
  "before_pickup_time",
  // Handed over before its start, with another booking or a repair in between
  // (pick_up(), 20270101003800)
  "busy_before_start",
  // The booked time is over: Change dates, or the customer already has it
  // (pick_up(), 20270101003860)
  "rental_over",
  // … and the records show it on another order meanwhile; names that order
  "bike_elsewhere",
  "nothing_to_pick_up",
  "location_needed",
  "location_not_found",
  "stock_below_zero",
  "not_out",
  "not_returned",
  // One of the rental's vehicles has gone out again since (revert_return(),
  // and with "why": "return_time" return_rental(); 20270101003860); names
  // that order
  "bike_out_since",
  // Correct reading (correct_check(), 20270101002600)
  "check_voided",
  "in_the_future",
  "before_pickup",
  "late_charge_needed",
  "late_charge",
  "not_late",
  "charge_has_money",
  "open_balance",
  "open_chargeback",
  "credit",
  "deposit_held",
  "not_archived",
  "too_early_for_no_show",
  "unit_is_out",
  // Edits
  "not_editable",
  "not_cancellable",
  // Cancel order while its items for sale are handed over (20270101003860)
  "sold_items_out",
  "last_rental",
  // Cancel rental pressed again after its answer was lost: the app knows the
  // rental is canceled already, and nothing is sent
  "rental_canceled",
  "not_canceled",
  "not_restorable",
  // Canceled before it was ever paid or confirmed (restore_order(), 20270101003800)
  "never_confirmed",
  "picked_up",
  "pickup_moved",
  // Rental changes
  "not_extendable",
  "not_later",
  "not_early",
  "early_return",
  "rental_overdue",
  "swap_at_period_start",
  "same_unit",
  "wrong_location",
  "unit_not_found",
  "unit_not_active",
  "unit_busy",
  "unit_not_in_fleet",
  "unchanged",
  "charges_changed",
  "later_periods_needed",
  "no_later_periods",
  "difference_needed",
  // Ledger
  "overpayment",
  "order_archived",
  "idempotency_key_required",
  "refund_exceeds_payment",
  "refund_credit_first",
  "invalid_payment",
  "invalid_charge",
  "invalid_deposit",
  "deposit_exceeded",
  "no_credit",
  "already_charged_back",
  "already_reversed",
  "chargeback_exceeds_payment",
  "write_off_not_kept",
  // Keep the money: another amount than the screen said (lib/keep-the-money.ts)
  "keep_changed",
  "credit_refunded",
  // A refund that would take more off paid charges than the dialog warned
  // of: the credit went down since the page was read (issue 130,
  // 20261231000100)
  "credit_changed",
  // Staff named a payment the credit does not belong to; the answer
  // carries the one it does (papers 1.R, 20270101003210)
  "refund_other_payment",
  // An error the database raised, and an answer lost on the way
  "server_error",
  "no_answer",
  "off_step",
  // A return dated before now (20261207000100)
  "back_dated_not_allowed",
  "reason_needed",
  // A manual swap price without staff_can_change_price (the deposit
  // follow-up's swap_rental_unit; words here first, re-check of PR 106)
  "price_change_not_allowed",
  // A staff price change on New order (20261208000100)
  "price_too_high",
  // The price typed was per day and the line is priced per month now, or
  // the other way round (New order's pencil; nothing sent)
  "price_unit_changed",
  // Return early recalculated on a rental billed at two VAT rates: its
  // price isn't built yet (issue 259 items 1 and 2; the app refuses it,
  // nothing sent): staff can keep the special price
  "credit_exceeds_base",
  // The shop's charge rules changed between the price and the save (CR2,
  // 20261214000100): priced again once by the caller, then this
  "charge_rules_changed",
  // ฿0 on a late charge is a waiver and needs its reason (CR3, decision E)
  "waive_reason_needed",
  // A late return whose late time comes to ฿0: Change late charge has
  // nothing to change (CR3b, 20261215000100)
  "no_late_charge_to_change",
  // An edit priced under another status than the order has now (issue
  // 133, 20261227000100): the dialog previews again
  "status_changed",
  // The figures an edit's preview showed are not what Confirm prices now
  // (issue 230: a price, season rule, coupon or setting changed meanwhile;
  // checked by the app, nothing sent): the dialog previews again
  "total_changed",
  // Swap, Return or Return early confirmed more than 30 minutes after its
  // preview priced it (issue 234 R-B; the app checks by its clock, the
  // database by its own): the dialog offers Price again. With "why":
  // "late_now", on time when it was priced and late by now (20270101003860)
  "stale_price",
  // Extra charges typed by staff (20270101002950)
  "not_picked_up",
  "order_canceled",
  "unit_not_on_order",
  "invalid_amount",
  "note_needed",
  "key_reused",
  // The payment window: somebody else took or changed something since it was
  // read (take_order_money(), 20270101003740)
  "figures_changed",
  "has_payments",
  "not_rented",
  "ask_owner_or_manager",
  "handover_changed",
  // Checked before anything is sent
  "dates_invalid",
  "invalid_request",
  "invalid_customer",
] as const;
export type RefusalReason = (typeof refusalReasons)[number];

export function isKnownRefusal(reason: string): reason is RefusalReason {
  return (refusalReasons as readonly string[]).includes(reason);
}

/**
 * A Confirm refused because what it would price is not what the dialog
 * showed (issues 133 and 230): the dialog runs its preview again, so the
 * new figures show under the refusal's words.
 */
export function previewsAgain(reason: string): boolean {
  return reason === "status_changed" || reason === "total_changed";
}

/**
 * A Confirm refused because its price was worked out too long ago
 * (stale_price, issue 234 R-B): the dialog shows Price again beside the
 * refusal's words, and prices for now only when staff press it.
 */
export function offersPriceAgain(reason: string): boolean {
  return reason === "stale_price";
}

/**
 * A dialog's Confirm, sent once: refused status_changed or total_changed,
 * `previewAgain()` asks for a new preview, and nothing is sent again by
 * itself (Mark, 14 Dec 2026): each new round needs staff to press Confirm.
 */
export async function confirmOnce<R extends { ok: true } | { ok: false; refusal: { reason: string } }>(
  confirm: () => Promise<R>,
  previewAgain: () => void,
): Promise<R> {
  const result = await confirm();
  if (!result.ok && previewsAgain(result.refusal.reason)) previewAgain();
  return result;
}

/**
 * What the screen shows for a refusal: a known reason's own message, with
 * the values the answer carried that the message uses; anything else as
 * "refused (reason)".
 */
export type RefusalWords =
  | { key: RefusalReason; values: Record<string, string | number> }
  | { key: "look_at_readings"; values: Record<string, never> }
  | { key: "unknown"; values: { reason: string } };

/**
 * A refusal answer, as the order functions return it (extra keys are the
 * reason's own details: "late_from", "open", "left", "blockers", …).
 */
export type RefusalAnswer = { ok: false; reason: string } & Record<
  string,
  unknown
>;

/** The details a message shows, already formatted by the caller where they are times or money. */
export function refusalWords(
  answer: RefusalAnswer,
  format: {
    time: (iso: string) => string;
    money: (minor: number) => string;
  },
): RefusalWords {
  const { reason } = answer;
  // The dialog asks these itself; elsewhere it was closed meanwhile.
  if (asksAboutReadings(reason)) return { key: "look_at_readings", values: {} };
  if (!isKnownRefusal(reason)) return { key: "unknown", values: { reason } };
  const values: Record<string, string | number> = {};
  if (typeof answer.late_from === "string")
    values.time = format.time(answer.late_from);
  for (const key of ["open", "left", "amount", "owed", "max"] as const) {
    const v = answer[key];
    if (typeof v === "number" || (typeof v === "string" && /^-?\d+$/.test(v)))
      values[key] = format.money(Number(v));
  }
  if (typeof answer.product_name === "string") values.name = answer.product_name;
  if (typeof answer.order_number === "number")
    values.number = answer.order_number;
  return { key: reason, values };
}

// ------------------------------------------------------------ which words

/** Where a refusal is shown, when the reason alone doesn't say what happened. */
export type RefusalContext = {
  /** The action refused, where it has words of its own (issue 233). */
  action?:
    | "cancel_rental"
    // An online booking brought back (restore_order())
    | "restore"
    | "swap_coupon"
    | "change_dates"
    | "add_products"
    // Extra charges: on the order page, taken off there, and by the vehicle alone
    | "add_charge"
    | "void_charge"
    | "unit_charge"
    // A payment, a refund or a deposit, in its own dialog (lib/lost-answer.ts)
    | "money"
    // The payment window (lib/take-money.ts)
    | "take_money";
  /** The order was booked online: a run-out hold cancels it, not drafts it. */
  online?: boolean;
  /** The order's status: only a draft or a held order can take its coupon off. */
  status?: string;
  /** Said on the page, after the sheet that sent it was closed: its key is gone. */
  closed?: boolean;
  /** The mechanic's sheet: the new hand-over isn't on screen. */
  unread?: boolean;
  /** The answer's own "why", where one reason has two sentences. */
  why?: unknown;
};

/** The channels whose orders `settle_order_hold()` cancels when the hold runs out. */
export function isOnlineChannel(channel: string): boolean {
  return ["booking_page", "marketplace", "api"].includes(channel);
}

/**
 * A booking from the shop's own booking page that is not paid or confirmed
 * yet: the team may cancel it and nothing else (Mark, 25 Dec 2026), so that
 * the customer pays the price the page showed. platform_private.online_hold()
 * refuses the rest.
 */
export const isOnlineHold = (order: { channel: string; status: string }) =>
  order.channel === "booking_page" && order.status === "held";

/**
 * Restore reserves a booking of the shop's own page again at once; any other
 * order comes back as a draft (platform.restore_order()).
 */
export const reservedAgain = (order: { channel: string }) => order.channel === "booking_page";

/**
 * The message key a refusal is shown under: its reason's own, or the one for
 * what really happened to this order after this action (issue 233). Display
 * only: the reason stays what the database said.
 */
export function refusalMessageKey(
  reason: RefusalReason,
  { action, online, status, closed, unread, why }: RefusalContext = {},
) {
  if (reason === "stale_price" && why === "late_now") return "stale_price_late";
  if (reason === "bike_out_since" && why === "return_time") return "bike_out_since_return";
  if (reason === "hold_expired") {
    // Nothing was settled there: the order is no draft yet.
    if (action === "take_money") return online ? "hold_expired_money_online" : "hold_expired_money";
    if (action === "cancel_rental")
      return online ? "hold_expired_cancel_online" : "hold_expired_cancel";
    if (online) return "hold_expired_online";
    return action === "swap_coupon" ? "hold_expired_coupon" : reason;
  }
  if (reason === "status_changed" && action === "cancel_rental")
    return "status_changed_cancel";
  // restore_order() names the bike that is missing ("product_name").
  if (reason === "unavailable" && action === "restore") return "unavailable_restore";
  // Cancel order answers it too, and keeps the reason's own words.
  if (reason === "not_cancellable" && action === "cancel_rental") return "not_cancellable_line";
  // Its figures hold what is owed too: a payment moves them, not only a price.
  if (reason === "total_changed" && action === "cancel_rental") return "total_changed_cancel";
  // Issue 267: Change dates refuses the order's own coupon that no longer
  // applies, and says what to do first: take it off with Change coupon,
  // which only a draft or a held order can (swap_order_coupon()). A booked
  // order keeps the plain words (Fable's review of PR 297, point 1).
  if (
    reason === "coupon_not_valid" &&
    action === "change_dates" &&
    (status === "draft" || status === "held")
  )
    return "coupon_not_valid_dates";
  // Its key is in the ledger with another amount: nothing more was saved now.
  if (reason === "key_reused" && action === "add_products") return "key_reused_add";
  if (reason === "no_answer" && action === "add_products")
    return closed ? "no_answer_add_closed" : "no_answer_add";
  if (reason === "key_reused" && action === "money") return "key_reused_money";
  // The payment window has read the order again by then: that is what to look at.
  if (reason === "key_reused" && action === "take_money") return "figures_changed";
  if (reason === "no_answer") {
    if (action === "add_charge")
      return closed ? "no_answer_add_charge_closed" : "no_answer_add_charge";
    if (action === "unit_charge") return "no_answer_unit_charge";
    if (action === "money" || action === "take_money") return "no_answer_money";
    // Safe to press again as well: canceled already, and nothing is stored.
    // From the X, or its window closed meanwhile: the order is read again.
    if (action === "cancel_rental") return closed ? "no_answer_cancel_closed" : "no_answer_money";
  }
  if (reason === "reason_needed" && action === "void_charge") return "reason_needed_void_charge";
  // The mechanic has no order to look at.
  if (action === "unit_charge") {
    if (reason === "handover_changed" && unread) return "handover_changed_unread";
    if (reason === "key_reused") return "key_reused_unit_charge";
    if (reason === "not_found") return "not_found_unit_charge";
  }
  return reason;
}

// ------------------------------------------------------------ the overlap

/** One of the product's orders over the line's dates (product_orders). */
export type OverlapCandidate = {
  order_id: string;
  number: number | null;
  pickup_at: string;
  return_at: string;
  units: { unit_id: string; plate?: string | null }[];
};

export type Overlap = {
  orderId: string;
  number: number | null;
  startsAt: string;
  endsAt: string;
};

/**
 * The booking in the way of a line refused as taken. product_orders()
 * already answers only the orders whose blocks (buffers included) overlap
 * the dates asked, so this picks among them: the order holding the named
 * unit when one was named, else the first by pickup. Null when there is
 * none (the unit may be in downtime, or the other booking ended meanwhile).
 */
export function overlapOf(
  candidates: readonly OverlapCandidate[],
  unitId?: string | null,
): Overlap | null {
  const first = candidates
    .filter((c) => !unitId || c.units.some((u) => u.unit_id === unitId))
    .sort((a, b) => Date.parse(a.pickup_at) - Date.parse(b.pickup_at))[0];
  return first
    ? {
        orderId: first.order_id,
        number: first.number,
        startsAt: first.pickup_at,
        endsAt: first.return_at,
      }
    : null;
}
