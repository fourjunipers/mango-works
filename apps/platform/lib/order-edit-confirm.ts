import "server-only";
import type { Answer } from "./order-calls";
import {
  additionFor,
  changeLateFor,
  editReturnFor,
  extensionFor,
  repriceBooking,
  type ChangeContext,
  type LateOverride,
  type NewLine,
  type PriceChoice,
  type PricedAs,
} from "./order-changes";
import type { RefusalAnswer } from "./order-refusals";

/**
 * The Confirm of the order edits that show a preview first: Change dates
 * (change_rental_dates) and the coupon (swap_order_coupon), issue 230;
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
    | "swap_order_coupon"
    | "extend_rental"
    | "add_to_order"
    | "save_order"
    | "edit_return_time"
    | "change_late_charge",
  args: Record<string, unknown>,
) => Promise<Answer>;

/**
 * What the Change dates dialog showed: how it was priced (issue 133), the
 * new total and what the charges it replaces came to (issue 230; minor
 * units, its "Was" and "Now").
 */
export type ShownDates = { pricedAs: PricedAs; total: number; was: number };

/** What the coupon dialog showed: as the dates', and whether the coupon applied. */
export type ShownCoupon = ShownDates & { applied: boolean };

const notSent = (reason: string): Confirmed => ({
  sent: false,
  answer: { ok: false, reason },
});

export async function confirmDates(
  ctx: ChangeContext,
  dates: ReadonlyMap<string, { start: Date; end: Date }>,
  priceChoice: ReadonlyMap<string, PriceChoice>,
  shown: ShownDates,
  send: ConfirmSend,
): Promise<Confirmed> {
  const built = await repriceBooking(ctx, { dates, priceChoice });
  if (!built.ok) return { sent: false, answer: built };
  if (built.repriced.pricedAs !== shown.pricedAs) return notSent("status_changed");
  if (built.repriced.total !== shown.total || built.repriced.was !== shown.was)
    return notSent("total_changed");
  const { replace, charges, couponAmount, pricedAs } = built.repriced;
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
  if (!built.ok) return { sent: false, answer: built };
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
  send: ConfirmSend,
): Promise<Confirmed & { lines?: Record<string, unknown>[] }> {
  const built = await additionFor(ctx, place, added);
  if (!built.ok) return { sent: false, answer: built };
  if (built.total !== shown.total || built.deposit !== shown.deposit)
    return notSent("total_changed");
  const booked = ctx.read.order.status === "booked";
  const answer = await send(booked ? "add_to_order" : "save_order", {
    p_tenant_id: ctx.tenantId,
    p_order_id: ctx.orderId,
    p_request: { lines: built.lines, charges: [built.charge] },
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
