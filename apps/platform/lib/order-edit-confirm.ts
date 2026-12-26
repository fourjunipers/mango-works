import "server-only";
import type { Answer } from "./order-calls";
import type { LeftoverChoice } from "@mango/core/rental-period";
import { QuoteError } from "@mango/core/quote";
import { sameFigures, type ShownCancel } from "./cancel-figures";
import { sameSeen, seenAfter, type ReserveSeen } from "./reserve-seen";
import { cancelFor } from "./cancel-rental";
import { lateReturnRequest, priceTimeRefusal } from "./order-change-rules";
import {
  addedBefore,
  additionFor,
  changeLateFor,
  earlyReturnFor,
  editReturnFor,
  extensionFor,
  lateChargeFor,
  pricedAsNow,
  repriceBooking,
  swapFor,
  type ChangeContext,
  type LateOverride,
  type NewLine,
  type BuildRefused,
  type PriceChoice,
  type PricedAs,
  type SwapChoice,
} from "./order-changes";
import type { RefusalAnswer } from "./order-refusals";

/**
 * The Confirm of the order edits that show a preview first: Change dates
 * (change_rental_dates) and the coupon (swap_order_coupon), issue 230;
 * Cancel rental (cancel_rental);
 * Extend, Add products, Edit return time and Change late charge, issue
 * 234 (extend_rental, add_to_order or save_order, edit_return_time,
 * change_late_charge). Each
 * prices the edit again from what the database holds now, checks it
 * against what the dialog showed, and only then sends it.
 *
 * Here, not in the action, so a database test drives the same code the
 * action runs (issue 230): the action sends through orderCall() (the price
 * writer, which needs a session); a test sends straight to the function.
 *
 * `sent: false`: refused here, nothing sent: a builder's refusal; the
 * status it was shown under has changed (status_changed, issue 133); or,
 * checked after that, the figures shown are not what Confirm prices now
 * (total_changed, issues 230 and 234), to the minor unit: a price, a season
 * rule, a coupon, a setting, or a second change to the same charge, between
 * the preview and Confirm. The dialog previews again and shows the new
 * figures; the next Confirm is staff's. These edits price fixed inputs (a
 * time staff picked, an end, products, an amount typed): only such a change
 * moves a figure, never the clock.
 *
 * The database prices nothing (it stores what is sent), so a price changed
 * after this re-price leaves the stored total the one shown, priced on
 * rows read a moment before, as every booking is.
 */
export type Confirmed =
  | { sent: false; answer: RefusalAnswer }
  | { sent: true; answer: Answer };

export type ConfirmSend = (
  fn:
    | "change_rental_dates"
    | "cancel_rental"
    | "swap_order_coupon"
    | "extend_rental"
    | "add_to_order"
    | "save_order"
    | "edit_return_time"
    | "change_late_charge"
    | "return_rental"
    | "return_early"
    | "swap_rental_unit"
    | "hold_order"
    | "reserve_order",
  args: Record<string, unknown>,
) => Promise<Answer>;

/**
 * What the Change dates dialog showed: how it was priced (issue 133), the
 * new total and what the charges it replaces came to (issue 230; minor
 * units, its "Was" and "Now").
 */
export type ShownDates = ShownTotals & {
  /** The preview said the coupon comes off the order (issue 243). */
  couponOff: boolean;
  /**
   * The preview said a held or booked order's coupon comes off: the new
   * dates break its own rules (issue 299). Left out: it did not.
   */
  couponDropped?: boolean;
};
type ShownTotals = { pricedAs: PricedAs; total: number; was: number };

/** What the coupon dialog showed: as the dates', and whether the coupon applied. */
export type ShownCoupon = ShownTotals & { applied: boolean };

const notSent = (reason: string): Confirmed => ({
  sent: false,
  answer: { ok: false, reason },
});

/**
 * A Confirm whose re-price refuses (issue 299, item 2; Mark, answer 4):
 * status_changed first, when the order is no longer priced the way the
 * dialog's preview was (a booked order unreserved to a draft meanwhile,
 * a draft reserved), as the success path answers it; otherwise the
 * re-price's own refusal. Nothing is sent either way.
 */
async function refusedAfterStatus(
  ctx: ChangeContext,
  shownAs: PricedAs,
  refused: BuildRefused,
): Promise<Confirmed> {
  const now = await pricedAsNow(ctx);
  if (now !== null && now !== shownAs) return notSent("status_changed");
  return { sent: false, answer: refused };
}

export async function confirmDates(
  ctx: ChangeContext,
  dates: ReadonlyMap<string, { start: Date; end: Date }>,
  priceChoice: ReadonlyMap<string, PriceChoice>,
  shown: ShownDates,
  send: ConfirmSend,
): Promise<Confirmed> {
  const built = await repriceBooking(ctx, { dates, priceChoice });
  if (!built.ok) return refusedAfterStatus(ctx, shown.pricedAs, built);
  if (built.repriced.pricedAs !== shown.pricedAs) return notSent("status_changed");
  const {
    replace,
    charges,
    couponAmount,
    couponOff,
    couponDropped,
    couponKeptAsBooked,
    couponUntouched,
    pricedAs,
  } = built.repriced;
  if (
    built.repriced.total !== shown.total ||
    built.repriced.was !== shown.was ||
    Boolean(couponOff) !== shown.couponOff ||
    Boolean(couponDropped) !== Boolean(shown.couponDropped)
  )
    return notSent("total_changed");
  const answer = await send("change_rental_dates", {
    p_tenant_id: ctx.tenantId,
    p_order_id: ctx.orderId,
    p_request: {
      rentals: [...dates].map(([rental_id, d]) => ({
        rental_id,
        starts_at: d.start.toISOString(),
        ends_at: d.end.toISOString(),
      })),
      replace,
      charges,
      ...(couponAmount !== undefined ? { coupon_amount: couponAmount } : {}),
      ...(couponOff ? { coupon_off: true } : {}),
      // Issue 299: a held or booked order's own coupon kept although the
      // shop changed it, or taken off because the new dates break its rules.
      ...(couponKeptAsBooked ? { coupon_kept_as_booked: true } : {}),
      ...(couponDropped ? { coupon_dropped: true } : {}),
      // Issue 303: an added rental's change leaves the order's coupon as it is.
      ...(couponUntouched ? { coupon_untouched: true } : {}),
      priced_as: pricedAs,
    },
  });
  return { sent: true, answer };
}

export async function confirmCoupon(
  ctx: ChangeContext,
  code: string,
  shown: ShownCoupon,
  send: ConfirmSend,
): Promise<Confirmed> {
  const built = await repriceBooking(ctx, { couponCode: code.trim() });
  if (!built.ok) return refusedAfterStatus(ctx, shown.pricedAs, built);
  if (built.repriced.pricedAs !== shown.pricedAs) return notSent("status_changed");
  if (
    built.repriced.total !== shown.total ||
    built.repriced.was !== shown.was ||
    Boolean(built.repriced.coupon) !== shown.applied
  )
    return notSent("total_changed");
  const { replace, charges, coupon, pricedAs } = built.repriced;
  const answer = await send("swap_order_coupon", {
    p_tenant_id: ctx.tenantId,
    p_order_id: ctx.orderId,
    p_request: { coupon: coupon ?? null, replace, charges, priced_as: pricedAs },
  });
  return { sent: true, answer };
}

/**
 * Cancel rental: cancel_rental() with what stays priced again and every
 * figure the dialog showed compared (lib/cancel-figures.ts): the whole
 * order's total before and after, the price of each bike that stays, the
 * coupon, the deposit asked, and what is owed or left as credit, so a
 * payment that came meanwhile is total_changed too, with nothing sent.
 */
export async function confirmCancel(
  ctx: ChangeContext,
  rentalId: string,
  shown: ShownCancel,
  send: ConfirmSend,
  /** Sent by the X with no window: refused when there is something to say by now. */
  unasked = false,
): Promise<Confirmed> {
  const built = await cancelFor(ctx, rentalId);
  if (!built.ok) {
    // Known without a price, whatever the order's status is now.
    if (["rental_canceled", "last_rental", "not_cancellable", "not_found"].includes(built.reason))
      return { sent: false, answer: built };
    // A payment came between the pricing and the read of the order.
    if (built.reason === "charges_changed") return notSent("total_changed");
    return refusedAfterStatus(ctx, shown.pricedAs, built);
  }
  if (built.shown.pricedAs !== shown.pricedAs) return notSent("status_changed");
  if (!sameFigures(shown, built.shown)) return notSent("total_changed");
  if (unasked && !built.atOnce) return notSent("total_changed");
  const { replace, charges, couponAmount, pricedAs } = built.repriced;
  const answer = await send("cancel_rental", {
    p_tenant_id: ctx.tenantId,
    p_order_id: ctx.orderId,
    p_rental_id: rentalId,
    p_request: {
      replace,
      charges,
      ...(couponAmount !== undefined ? { coupon_amount: couponAmount } : {}),
      priced_as: pricedAs,
    },
  });
  return { sent: true, answer };
}

// ------------------------------------------------------------ issue 119

/** What the Reserve (or Hold) dialog showed: as the dates', whether the coupon comes off. */
export type ShownReserve = ShownTotals & {
  couponOff: boolean;
  /** The deposit and each line shown (lib/reserve-seen.ts); the page's action always sends them. */
  seen?: ReserveSeen;
};

/**
 * Reserve or Hold of a draft (issue 119; Mark, 16-17 Dec 2026): the draft
 * priced again now (repriceBooking() with `reserve`), its discounts decided
 * again, checked against what the dialog showed: status_changed when it is
 * no longer priced as a draft (reserved, held or cancelled meanwhile), then
 * total_changed when the total, what the charges it replaces came to,
 * whether the coupon comes off, the deposit or a line differ. Then hold_order() or reserve_order()
 * with the charges, the charges they replace, "priced_as": "draft", and the
 * order's coupon with what it takes now or "coupon_off" (on every Reserve
 * and Hold, Q5: the database checks the status and the charges again under
 * the order's row). The draft's own coupon refused by its own rules, or
 * taking nothing today, is repriceBooking()'s coupon_not_valid, nothing
 * sent (Q4; Fable's review of PR 292). With a coupon on the order the
 * request carries exactly one of "coupon" and "coupon_off"; the database
 * refuses neither (invalid_request).
 */
export async function confirmReserve(
  ctx: ChangeContext,
  how: "hold" | "reserve",
  shown: ShownReserve,
  send: ConfirmSend,
): Promise<Confirmed> {
  const built = await repriceBooking(ctx, { reserve: true });
  // Judged against what the dialog was shown (issue 303, item 4): a draft
  // shown as booked is status_changed, whatever the re-price refused.
  if (!built.ok) return refusedAfterStatus(ctx, shown.pricedAs, built);
  const { replace, charges, coupon, couponOff, pricedAs, total, was } = built.repriced;
  if (pricedAs !== "draft" || shown.pricedAs !== "draft") return notSent("status_changed");
  if (total !== shown.total || was !== shown.was || Boolean(couponOff) !== shown.couponOff)
    return notSent("total_changed");
  if (shown.seen && !sameSeen(shown.seen, seenAfter(ctx.read, replace, charges, ctx.rentals)))
    return notSent("total_changed");
  const answer = await send(how === "hold" ? "hold_order" : "reserve_order", {
    p_tenant_id: ctx.tenantId,
    p_order_id: ctx.orderId,
    p_request: {
      charges,
      replace,
      priced_as: pricedAs,
      ...(couponOff ? { coupon_off: true } : coupon ? { coupon } : {}),
    },
  });
  return { sent: true, answer };
}

// ------------------------------------------------------------ issue 234

/** What the Extend dialog showed: each added period's total, then the total (minor units). */
export type ShownExtend = { periods: number[]; total: number };

/** What Add products showed: the addition's total and its deposit (minor units). */
export type ShownAdd = { total: number; deposit: number };

/**
 * What Edit return time showed: the late charge (null: not late; 0: none
 * to pay, waived) and the difference beside a late charge with money on
 * it (null: none; below 0: a credit). With an amount typed, the figures of
 * the preview priced with it (Mark, 15 Dec 2026, D1).
 */
export type ShownEditReturn = { amount: number | null; difference: number | null };

/**
 * What Change late charge showed: the late charge now, what the amount
 * typed comes to, and the difference (null: none; below 0: a credit).
 * `current` too (Mark, 15 Dec 2026, D2): a second change made meanwhile
 * moves it even where the amount and the difference stay.
 */
export type ShownLateChange = { current: number; amount: number; difference: number | null };

/** Extend: extend_rental() with the periods priced again. */
export async function confirmExtend(
  ctx: ChangeContext,
  rentalId: string,
  end: Date,
  shown: ShownExtend,
  send: ConfirmSend,
): Promise<Confirmed & { request?: { ends_at: string; was_ends_at: string } }> {
  const built = await extensionFor(ctx, rentalId, end);
  if (!built.ok) return { sent: false, answer: built };
  // Each added period and the total, as shown (a period's split moves
  // even where the total stays).
  const { periods, total } = built.preview;
  if (
    total !== shown.total ||
    periods.length !== shown.periods.length ||
    periods.some((p, i) => p.total !== shown.periods[i])
  )
    return notSent("total_changed");
  const answer = await send("extend_rental", {
    p_tenant_id: ctx.tenantId,
    p_order_id: ctx.orderId,
    p_rental_id: rentalId,
    p_request: built.request,
  });
  return { sent: true, answer, request: built.request };
}

/**
 * Add products: to a booked order through add_to_order() (reserved at
 * once), to a draft or a held order through save_order(), each with its
 * addition charge priced again.
 */
export async function confirmAdd(
  ctx: ChangeContext,
  place: string,
  added: readonly NewLine[],
  shown: ShownAdd,
  /** One for each press, the same when it is sent again (20270101003870). */
  key: string,
  send: ConfirmSend,
): Promise<Confirmed & { lines?: Record<string, unknown>[] }> {
  const fn = ctx.read.order.status === "booked" ? "add_to_order" : "save_order";
  // Saved before: the database compares the lines and says so.
  const before = await addedBefore(ctx, place, added, key);
  if (before) {
    const answer = await send(fn, {
      p_tenant_id: ctx.tenantId,
      p_order_id: ctx.orderId,
      p_request: { lines: before, key },
    });
    return { sent: true, answer, lines: before };
  }
  const built = await additionFor(ctx, place, added);
  if (!built.ok) return { sent: false, answer: built };
  if (built.total !== shown.total || built.deposit !== shown.deposit)
    return notSent("total_changed");
  const answer = await send(fn, {
    p_tenant_id: ctx.tenantId,
    p_order_id: ctx.orderId,
    p_request: { lines: built.lines, charges: [built.charge], key },
  });
  return { sent: true, answer, lines: built.lines };
}

/** Edit return time: edit_return_time() with the late charge priced again at the new time. */
export async function confirmEditReturn(
  ctx: ChangeContext,
  rentalId: string,
  at: Date,
  reason: string,
  waiveReason: string | null,
  override: LateOverride | null,
  shown: ShownEditReturn,
  send: ConfirmSend,
): Promise<Confirmed> {
  const built = await editReturnFor(ctx, rentalId, at, reason, waiveReason, override);
  if (!built.ok) return { sent: false, answer: built };
  if (built.preview.amount !== shown.amount || built.preview.difference !== shown.difference)
    return notSent("total_changed");
  const answer = await send("edit_return_time", {
    p_tenant_id: ctx.tenantId,
    p_order_id: ctx.orderId,
    p_rental_id: rentalId,
    p_request: built.request,
  });
  return { sent: true, answer };
}

/** Change late charge: change_late_charge() at the same return time, priced again. */
export async function confirmChangeLate(
  ctx: ChangeContext,
  rentalId: string,
  change: LateOverride,
  shown: ShownLateChange,
  send: ConfirmSend,
): Promise<Confirmed> {
  const built = await changeLateFor(ctx, rentalId, change);
  if (!built.ok) return { sent: false, answer: built };
  if (!built.request) return notSent("invalid_request");
  const { current, amount, difference } = built.preview;
  if (current !== shown.current || amount !== shown.amount || difference !== shown.difference)
    return notSent("total_changed");
  const answer = await send("change_late_charge", {
    p_tenant_id: ctx.tenantId,
    p_order_id: ctx.orderId,
    p_rental_id: rentalId,
    p_request: built.request,
  });
  return { sent: true, answer };
}

// ------------------------------------------------------------ issue 234 part 2, R-B

/*
 * Swap, Return and Return early are priced at the clock (Mark, 15 Dec
 * 2026, R-B): the preview priced at P (nowFor(): this server's clock less
 * the margin, never before the pickup) and said so; Confirm sends P back
 * with the figures shown. Each function here:
 *  1. refuses stale_price when P is more than 30 minutes old or more than
 *     60 seconds ahead of this server's clock (priceTimeRefusal()), before
 *     anything is priced;
 *  2. prices again AT P (the context's own `now`, which a charge records
 *     as its priced_at, is P too), from what the database holds now;
 *  3. refuses status_changed when that price was worked out under the
 *     other status, then total_changed when a figure is not the one shown:
 *     only a change other than the clock can move one now;
 *  4. sends with `priced_at` = P beside the time recorded (returned_at, or
 *     the swap's `at`), which is P: the database checks the window again by
 *     its own clock, and judges the new bike of a swap free over [P, end).
 * A time staff picked (Return, Return early) is priced and recorded at that
 * time, sends no priced_at, and keeps the permission and reason rules; P is
 * still the preview's and the window still applies.
 */

/**
 * How the Return dialog's late charge looked: late or not, the late charge
 * computed (null: not late), whether a free booking carried it, and with
 * staff's own amount ("Change the late charge") what that came to as shown
 * (with VAT when VAT is added; ฿0 is a waiver). `typed` is null or left out
 * without one.
 */
export type ShownReturn = {
  pricedAs: PricedAs;
  late: boolean;
  amount: number | null;
  freeBooking: boolean;
  typed?: number | null;
};

/** How Return early looked: the credit for the unused part, and the difference beside a staff price change (null: none). */
export type ShownEarly = {
  pricedAs: PricedAs;
  credit: number;
  difference: number | null;
  /** With "No charge": what is no longer owed, and what stays owed. */
  noCharge?: { dropped: number; stays: number } | null;
};

/** How Swap looked: the new period's charge, the credit for the old one's unused part, the difference, the later months moved and what they add (issue 301). */
export type ShownSwap = {
  pricedAs: PricedAs;
  newCharged: number;
  unusedCredit: number;
  total: number;
  laterMonths: number;
  laterTotal: number;
  /**
   * The deposit's extra the window showed (the deposit rule): what is sent
   * as "deposit_more". Null: the window showed none (a database from before
   * the rule). Absent: a window from before the rule, which showed no such
   * number: then none is sent, as before.
   */
  depositMore?: number | null;
};

/** How the order's prices were worked out: as a draft, or booked. */
const pricedAsOf = (ctx: ChangeContext): PricedAs =>
  ctx.read.order.status === "draft" ? "draft" : "booked";

/** Return: return_rental() priced at P ("now") or at the time staff picked. */
export async function confirmReturn(
  ctx: ChangeContext,
  rentalId: string,
  asked: Date | "now",
  pricedAt: Date,
  waiveReason: string | null,
  reason: string | null,
  override: LateOverride | null,
  shown: ShownReturn,
  send: ConfirmSend,
  /** What staff entered about the vehicle coming back (check-out PR 2). */
  checkIn: Record<string, unknown> | null = null,
): Promise<Confirmed> {
  const stale = priceTimeRefusal(pricedAt);
  if (stale) return notSent(stale);
  // With staff's own amount, the figure it came to must have been shown.
  const typed = shown.typed ?? null;
  if (override ? typed === null : typed !== null) return notSent("invalid_request");
  const asNow = asked === "now";
  const at = asNow ? pricedAt : asked;
  const priced = { ...ctx, now: pricedAt };
  // The late charge as computed (the dialog's main preview, the "was" beside
  // an amount typed), then with staff's own amount: each priced again at P
  // and compared with what was shown (review of PR 249; PR 244's D1).
  const computed = await lateChargeFor(priced, rentalId, at);
  if (!computed.ok) return { sent: false, answer: computed };
  const built = override ? await lateChargeFor(priced, rentalId, at, override) : computed;
  if (!built.ok) return { sent: false, answer: built };
  if (pricedAsOf(ctx) !== shown.pricedAs) return notSent("status_changed");
  const p = computed.preview;
  if (p.late !== shown.late || p.amount !== shown.amount || (p.freeBooking === true) !== shown.freeBooking)
    return notSent("total_changed");
  if (override && built.preview.amount !== typed) return notSent("total_changed");
  const answer = await send("return_rental", {
    p_tenant_id: ctx.tenantId,
    p_order_id: ctx.orderId,
    p_rental_id: rentalId,
    p_request: {
      ...lateReturnRequest(built, asNow, at, pricedAt, waiveReason, reason),
      ...(checkIn ? { check_in: checkIn } : null),
    },
  });
  return { sent: true, answer };
}

/**
 * earlyReturnFor(), with the one throw it can't avoid yet answered as a
 * refusal (issue 259 item 2): "recalculate" (or a new price) on a rental
 * whose period lines carry two tax rates sets the days used against the
 * wrong rate, and quote() throws credit_exceeds_base. Mark's rule for that
 * price is decided (item 1) but not built: until it is, the return is
 * refused credit_exceeds_base, with nothing priced or written. Matched by
 * the error's code, never its words; any other throw is thrown as before.
 *
 * "Keep the special price" prices such a rental (it never reaches that
 * quote), so the refusal carries the rental's special price as "keep"
 * reads it, and the dialog can still offer the choice.
 */
export async function earlyReturnPriced(
  ...args: Parameters<typeof earlyReturnFor>
): Promise<Awaited<ReturnType<typeof earlyReturnFor>> | RefusalAnswer> {
  const [ctx, rentalId, at, leftover, choice] = args;
  try {
    return await earlyReturnFor(...args);
  } catch (error) {
    if (!exceedsBase(error) || choice === "keep") throw error;
  }
  const refusal: RefusalAnswer = { ok: false, reason: "credit_exceeds_base" };
  try {
    const kept = await earlyReturnFor(ctx, rentalId, at, leftover, "keep");
    if (kept.ok && kept.preview.special) refusal.special = kept.preview.special;
  } catch (error) {
    if (!exceedsBase(error)) throw error;
  }
  return refusal;
}

const exceedsBase = (error: unknown) =>
  error instanceof QuoteError && error.code === "credit_exceeds_base";

/** Return early: return_early() priced at P ("now") or at the time staff picked. */
export async function confirmEarly(
  ctx: ChangeContext,
  rentalId: string,
  asked: Date | "now",
  pricedAt: Date,
  leftover: LeftoverChoice,
  price: PriceChoice,
  shown: ShownEarly,
  send: ConfirmSend,
  /** "check_in", as the database takes it (check-out PR 3); null: none. */
  checkIn: Record<string, unknown> | null = null,
): Promise<Confirmed> {
  const stale = priceTimeRefusal(pricedAt);
  if (stale) return notSent(stale);
  const asNow = asked === "now";
  const at = asNow ? pricedAt : asked;
  const built = await earlyReturnPriced({ ...ctx, now: pricedAt }, rentalId, at, leftover, price);
  if (!built.ok) return { sent: false, answer: built };
  if (pricedAsOf(ctx) !== shown.pricedAs) return notSent("status_changed");
  if (
    built.preview.credit !== shown.credit ||
    (built.preview.difference ?? null) !== shown.difference ||
    (built.preview.noCharge?.dropped ?? 0) !== (shown.noCharge?.dropped ?? 0) ||
    (built.preview.noCharge?.stays ?? 0) !== (shown.noCharge?.stays ?? 0)
  )
    return notSent("total_changed");
  const answer = await send("return_early", {
    p_tenant_id: ctx.tenantId,
    p_order_id: ctx.orderId,
    p_rental_id: rentalId,
    p_request: {
      ...built.request,
      ...(asNow ? { priced_at: pricedAt.toISOString() } : null),
      ...(checkIn ? { check_in: checkIn } : null),
    },
  });
  return { sent: true, answer };
}

/** A swap's two readings as the database takes them; null: none. */
export type SwapChecks = Record<"in" | "out", Record<string, unknown> | null>;

/** Swap: swap_rental_unit() priced and recorded at P (a swap is always now). */
export async function confirmSwap(
  ctx: ChangeContext,
  rentalId: string,
  pricedAt: Date,
  choice: SwapChoice,
  shown: ShownSwap,
  send: ConfirmSend,
  /** The old vehicle's "check_in" and the new one's "check_out" (check-out PR 3). */
  checks: SwapChecks = { in: null, out: null },
): Promise<Confirmed> {
  const stale = priceTimeRefusal(pricedAt);
  if (stale) return notSent(stale);
  const built = await swapFor({ ...ctx, now: pricedAt }, rentalId, pricedAt, choice);
  if (!built.ok) return { sent: false, answer: built };
  if (pricedAsOf(ctx) !== shown.pricedAs) return notSent("status_changed");
  const p = built.preview;
  if (
    p.newCharged !== shown.newCharged ||
    p.unusedCredit !== shown.unusedCredit ||
    p.total !== shown.total ||
    p.laterMonths !== shown.laterMonths ||
    p.laterTotal !== shown.laterTotal ||
    // What is shown is what is stored, for the deposit too.
    (shown.depositMore !== undefined &&
      (p.deposit?.more ?? null) !== shown.depositMore)
  )
    return notSent("total_changed");
  const request: Record<string, unknown> = { ...built.request };
  // Not shown, not stored.
  if (shown.depositMore === undefined) delete request.deposit_more;
  const answer = await send("swap_rental_unit", {
    p_tenant_id: ctx.tenantId,
    p_order_id: ctx.orderId,
    p_rental_id: rentalId,
    p_request: {
      ...request,
      priced_at: pricedAt.toISOString(),
      ...(checks.in ? { check_in: checks.in } : null),
      ...(checks.out ? { check_out: checks.out } : null),
    },
  });
  return { sent: true, answer };
}
