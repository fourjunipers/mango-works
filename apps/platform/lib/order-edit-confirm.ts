import "server-only";
import type { Answer } from "./order-calls";
import {
  repriceBooking,
  type ChangeContext,
  type PriceChoice,
  type PricedAs,
} from "./order-changes";
import type { RefusalAnswer } from "./order-refusals";

/**
 * The Confirm of the two booking edits that show a preview first: Change
 * dates (change_rental_dates) and the coupon (swap_order_coupon). Each
 * prices the edit again from what the database holds now, checks it
 * against what the dialog showed, and only then sends it.
 *
 * Here, not in the action, so a database test drives the same code the
 * action runs (issue 230): the action sends through orderCall() (the price
 * writer, which needs a session); a test sends straight to the function.
 *
 * `sent: false`: refused here, nothing sent (a builder's refusal, or the
 * status it was shown under has changed: issue 133).
 */
export type Confirmed =
  | { sent: false; answer: RefusalAnswer }
  | { sent: true; answer: Answer };

export type ConfirmSend = (
  fn: "change_rental_dates" | "swap_order_coupon",
  args: Record<string, unknown>,
) => Promise<Answer>;

/** What the Change dates dialog showed: how it was priced (issue 133). */
export type ShownDates = { pricedAs: PricedAs };

/** What the coupon dialog showed: how it was priced (issue 133). */
export type ShownCoupon = { pricedAs: PricedAs };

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
  const { replace, charges, coupon, pricedAs } = built.repriced;
  const answer = await send("swap_order_coupon", {
    p_tenant_id: ctx.tenantId,
    p_order_id: ctx.orderId,
    p_request: { coupon: coupon ?? null, replace, charges, priced_as: pricedAs },
  });
  return { sent: true, answer };
}
