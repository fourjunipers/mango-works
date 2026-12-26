"use server";

import type { ShownCancel } from "@/lib/cancel-figures";
import { cancelFor } from "@/lib/cancel-rental";
import type { RemovalPreview } from "@/lib/remove-line";
import { checkRequest, withYes, type SentCheck } from "@/lib/handover-checks";
import type { DepositAfter } from "@/lib/deposit-rule";
import { revalidatePath } from "next/cache";
import { createClient } from "@mango/db/platform-server";
import type { LeftoverChoice } from "@mango/core/rental-period";
import {
  orderCall,
  refused,
  type ActionResult,
  type Answer,
  type Db,
} from "@/lib/order-calls";
import {
  additionFor,
  changeContext,
  changeLateFor,
  editReturnFor,
  extensionFor,
  lateChargeFor,
  nowFor,
  readChangeSettings,
  repriceBooking,
  type LateOverride,
  swapFor,
  swapUnitsFor,
  type ChangeContext,
  type EarlyPreview,
  type EditReturnPreview,
  type LateChangePreview,
  type ExtensionPreview,
  type LatePreview,
  type SwapChoice,
  type SwapPreview,
  type SwapUnit,
  type PriceChoice,
  type PricedAs,
  type SpecialPrice,
} from "@/lib/order-changes";
import {
  confirmAdd,
  confirmCancel,
  confirmChangeLate,
  confirmCoupon,
  confirmDates,
  confirmEarly,
  confirmEditReturn,
  confirmExtend,
  confirmReserve,
  confirmReturn,
  confirmSwap,
  earlyReturnPriced,
  type ConfirmSend,
  type ShownAdd,
  type ShownEarly,
  type ShownReturn,
  type ShownSwap,
  type ShownEditReturn,
  type ShownExtend,
  type ShownLateChange,
} from "@/lib/order-edit-confirm";
import { readProductOrders } from "@/lib/order-data";
import type { OrderBikes } from "@/lib/bike-list";
import { readOrderBikes } from "@/lib/bike-list-read";
import { assignable, liveProductId } from "@/lib/order-assign";
import {
  getPriceCheckProducts,
  getPriceCheckReads,
} from "@/lib/new-order-data";
import { readNextPickups } from "@/lib/next-pickup";
import { nowSent, swapChoicesFor } from "@/lib/order-change-rules";
import { seenAfter, seenOf, seenSent, type ReserveSeen } from "@/lib/reserve-seen";
import { overlapOf, type Overlap, type RefusalAnswer } from "@/lib/order-refusals";
import { requireMembership } from "@/lib/session";

/**
 * The order page's priced changes (Phase 3 stage 9): Return with its late
 * charge, Extend, Swap, Return early, Edit return time, Change dates,
 * Cancel rental, Add products and the coupon. Each preview prices the
 * change on the server (lib/order-changes.ts) and shows its figures; each
 * action prices it again from what the database holds now and sends it to
 * the order function as the signed-in member, who the database checks. The
 * browser sends ids, times, choices and reasons, never an amount (but a
 * manual swap amount, which is the staff's own figure, with a reason).
 */

type Ctx = { db: Db; tenantId: string; ctx: ChangeContext };

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * A time a dialog sent. "now" (Return, Return early, until staff pick a
 * time) is this server's clock less the 30-second margin (nowSent()): the
 * database refuses a time in its own future (re-check of PR 106). Swap,
 * Return and Return early price "now" at the preview's time P and Confirm
 * sends P back (issue 234 R-B, pricedAtOf()).
 */
function instant(iso: string): Date | null {
  if (iso === "now") return nowSent();
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? null : d;
}

/**
 * The time a Swap, Return or Return early preview prices "now" at (P,
 * issue 234 R-B): this server's clock less the margin, never before the
 * pickup (nowFor()). A swap is always now: swap_rental_unit() checks that
 * the new period's charge starts at the swap time it records. The preview
 * says P (`pricedAt`), and Confirm sends it back: priced at P again and
 * recorded at P (lib/order-edit-confirm.ts).
 */
const pricedNow = (o: Ctx, rentalId: string) => nowFor(o.ctx, rentalId);

/** What a Swap, Return or Return early preview adds: P, and how the order's prices were worked out. */
const pricedOf = (o: Ctx, rentalId: string) => ({
  pricedAt: pricedNow(o, rentalId).toISOString(),
  pricedAs: (o.ctx.read.order.status === "draft" ? "draft" : "booked") as PricedAs,
});

/** P as a Confirm sent it back: an ISO time, or null (not a string, not a time). */
function pricedAtOf(sent: unknown): Date | null {
  if (typeof sent !== "string" || !/^\d{4}-\d\d-\d\dT/.test(sent)) return null;
  const d = new Date(sent);
  return Number.isNaN(d.getTime()) ? null : d;
}

/*
 * No time-step check here (Mark, 3 Dec 2026, re-check of PR 106): the
 * order page's pickers offer the shop's step, but an order made before the
 * shop changed its step (30 to 60 minutes) has times off the new one, and
 * staff must still extend or move it. New order's action checks the step.
 */

const bad = (reason = "invalid_request"): { ok: false; refusal: RefusalAnswer } =>
  refused({ ok: false, reason });

/**
 * Issue 133: the status the dialog's preview was priced under, as it sent
 * it back on Confirm. The action prices again, and when that price was
 * worked out under the other status (Reserve, Hold or Unreserve between the
 * preview and Confirm) it refuses status_changed and sends nothing: the
 * dialog previews again and shows the new figures.
 */
const shownAsOf = (shown: unknown): PricedAs | null =>
  shown === "draft" || shown === "booked" ? shown : null;

/** A figure a dialog showed: a whole number of minor units, 0 or more. */
const isFigure = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;

/**
 * Issue 230: the figures the dialog's preview showed, as it sent them back
 * on Confirm (its "Was" and "Now"; the coupon's also whether it applied).
 * Required: left out, or not that shape, is invalid_request and nothing is
 * priced or sent. Confirm refuses total_changed when its own re-price
 * differs (lib/order-edit-confirm.ts).
 */
export type ShownFigures = { total: number; was: number };
export type ShownCouponFigures = ShownFigures & { applied: boolean };
/**
 * Change dates': whether the preview said the coupon comes off (issue 243),
 * and whether it said a held or booked order's coupon comes off because the
 * new dates break its rules (issue 299; optional, false when left out, so a
 * page opened before this change previews again rather than failing).
 */
export type ShownDatesFigures = ShownFigures & { couponOff: boolean; couponDropped?: boolean };

function figuresOf(shown: unknown): ShownFigures | null {
  if (shown === null || typeof shown !== "object") return null;
  const { total, was } = shown as Record<string, unknown>;
  return isFigure(total) && isFigure(was) ? { total, was } : null;
}

function couponFiguresOf(shown: unknown): ShownCouponFigures | null {
  const figures = figuresOf(shown);
  const applied = (shown as { applied?: unknown } | null)?.applied;
  return figures && typeof applied === "boolean" ? { ...figures, applied } : null;
}

function datesFiguresOf(shown: unknown): ShownDatesFigures | null {
  const figures = figuresOf(shown);
  const couponOff = (shown as { couponOff?: unknown } | null)?.couponOff;
  const couponDropped = (shown as { couponDropped?: unknown } | null)?.couponDropped ?? false;
  return figures && typeof couponOff === "boolean" && typeof couponDropped === "boolean"
    ? { ...figures, couponOff, couponDropped }
    : null;
}

/** A difference a dialog showed: a whole number of minor units, below 0 a credit. */
const isSigned = (x: unknown): x is number => Number.isSafeInteger(x);

/** The figures sent back, as an object (never null or a list). */
const fieldsOf = (shown: unknown): Record<string, unknown> | null =>
  shown !== null && typeof shown === "object" && !Array.isArray(shown)
    ? (shown as Record<string, unknown>)
    : null;

/**
 * Issue 234: the figures the Extend, Add products, Edit return time and
 * Change late charge dialogs showed, as they sent them back on Confirm.
 * Required, as for Change dates: left out, or not that shape, is
 * invalid_request and nothing is priced or sent. Confirm refuses
 * total_changed when its own re-price differs (lib/order-edit-confirm.ts).
 */
function extendFiguresOf(shown: unknown): ShownExtend | null {
  const f = fieldsOf(shown);
  if (!f || !Array.isArray(f.periods) || !f.periods.every(isFigure) || !isFigure(f.total))
    return null;
  return { periods: [...f.periods], total: f.total };
}

/**
 * Issue 234 part 2 (R-B): what the Return, Return early and Swap dialogs
 * showed, as they sent it back on Confirm, with how the order was priced
 * (status_changed). Required: left out, or not that shape, is
 * invalid_request and nothing is priced or sent.
 */
function returnShownOf(shown: unknown): ShownReturn | null {
  const f = fieldsOf(shown);
  if (!f) return null;
  const pricedAs = shownAsOf(f.pricedAs);
  if (!pricedAs || typeof f.late !== "boolean" || typeof f.freeBooking !== "boolean") return null;
  if (f.amount !== null && !isFigure(f.amount)) return null;
  // With staff's own late charge: what it came to as shown (absent: none).
  const typed = f.typed ?? null;
  if (typed !== null && !isFigure(typed)) return null;
  return { pricedAs, late: f.late, amount: f.amount, freeBooking: f.freeBooking, typed };
}

function earlyShownOf(shown: unknown): ShownEarly | null {
  const f = fieldsOf(shown);
  if (!f) return null;
  const pricedAs = shownAsOf(f.pricedAs);
  if (!pricedAs || !isFigure(f.credit)) return null;
  if (f.difference !== null && !isSigned(f.difference)) return null;
  // With "No charge": what is dropped and what stays owed (absent: neither).
  const none = f.noCharge ?? null;
  const noCharge = none === null ? null : fieldsOf(none);
  if (none !== null && (!noCharge || !isFigure(noCharge.dropped) || !isFigure(noCharge.stays)))
    return null;
  return {
    pricedAs,
    credit: f.credit,
    difference: f.difference,
    noCharge: noCharge && {
      dropped: noCharge.dropped as number,
      stays: noCharge.stays as number,
    },
  };
}

function swapShownOf(shown: unknown): ShownSwap | null {
  const f = fieldsOf(shown);
  if (!f) return null;
  const pricedAs = shownAsOf(f.pricedAs);
  if (!pricedAs || !isFigure(f.newCharged) || !isFigure(f.unusedCredit)) return null;
  if (!isSigned(f.total) || !isFigure(f.laterMonths) || !isSigned(f.laterTotal)) return null;
  if (f.depositMore !== null && f.depositMore !== undefined && !isSigned(f.depositMore)) return null;
  return {
    pricedAs,
    newCharged: f.newCharged,
    unusedCredit: f.unusedCredit,
    total: f.total,
    laterMonths: f.laterMonths,
    laterTotal: f.laterTotal,
    ...(f.depositMore === undefined
      ? null
      : { depositMore: f.depositMore === null ? null : f.depositMore }),
  };
}

/**
 * What the Cancel rental dialog showed, as it sent it back on Confirm
 * (lib/cancel-figures.ts). Required, every figure of it.
 */
function cancelShownOf(shown: unknown): ShownCancel | null {
  const f = fieldsOf(shown);
  const deposit = fieldsOf(f?.deposit);
  if (!f || !deposit || !Array.isArray(f.changed)) return null;
  const pricedAs = shownAsOf(f.pricedAs);
  const couponOff = f.couponOff === "off" || f.couponOff === "returning" ? f.couponOff : null;
  if (!pricedAs || (f.couponOff !== null && couponOff === null)) return null;
  // An order's total is below 0 only when its credits are more than its charges.
  if (!isSigned(f.before) || !isSigned(f.total) || !isSigned(f.balance)) return null;
  if (!isFigure(deposit.before) || !isFigure(deposit.after)) return null;
  const changed: ShownCancel["changed"] = [];
  for (const one of f.changed) {
    const c = fieldsOf(one);
    if (!c || typeof c.rentalId !== "string" || !isSigned(c.before) || !isSigned(c.after)) return null;
    changed.push({ rentalId: c.rentalId, before: c.before, after: c.after, why: [] });
  }
  return {
    pricedAs,
    before: f.before,
    total: f.total,
    balance: f.balance,
    changed,
    couponOff,
    taxChanged: f.taxChanged === true,
    deposit: { before: deposit.before, after: deposit.after },
  };
}

function addFiguresOf(shown: unknown): ShownAdd | null {
  const f = fieldsOf(shown);
  return f && isFigure(f.total) && isFigure(f.deposit)
    ? { total: f.total, deposit: f.deposit }
    : null;
}

function editReturnFiguresOf(shown: unknown): ShownEditReturn | null {
  const f = fieldsOf(shown);
  if (!f) return null;
  const { amount, difference } = f;
  if (!(amount === null || isFigure(amount))) return null;
  if (!(difference === null || isSigned(difference))) return null;
  return { amount, difference };
}

function lateFiguresOf(shown: unknown): ShownLateChange | null {
  const f = fieldsOf(shown);
  if (!f) return null;
  const { current, amount, difference } = f;
  if (!isFigure(current) || !isFigure(amount)) return null;
  if (!(difference === null || isSigned(difference))) return null;
  return { current, amount, difference };
}

/**
 * A shorter rental's special-price choice as the dialog sent it (Mark, 4 Dec
 * 2026, decision 2): recalculate (the default), keep, or a new price with
 * an optional reason. A new price is the database's to refuse to a member
 * without staff_can_change_price (store_charges(): a new change).
 */
export type SentPriceChoice =
  | "recalculate"
  | "keep"
  | { amount: number; reason: string };

function priceChoiceOf(sent: SentPriceChoice | null | undefined): PriceChoice | null {
  if (sent === undefined || sent === null || sent === "recalculate") return "recalculate";
  if (sent === "keep") return "keep";
  if (
    typeof sent !== "object" ||
    !Number.isInteger(sent.amount) ||
    sent.amount < 0 ||
    typeof sent.reason !== "string" ||
    sent.reason.trim().length > 500
  )
    return null;
  return { amount: sent.amount, reason: sent.reason.trim() };
}

function priceChoicesOf(
  sent: Record<string, SentPriceChoice> | undefined,
): Map<string, PriceChoice> | null {
  const map = new Map<string, PriceChoice>();
  for (const [rentalId, choice] of Object.entries(sent ?? {})) {
    if (!UUID.test(rentalId)) return null;
    const clean = priceChoiceOf(choice);
    if (!clean) return null;
    map.set(rentalId, clean);
  }
  return map;
}

async function open(
  slug: string,
  orderId: string,
): Promise<Ctx | { ok: false; refusal: RefusalAnswer }> {
  if (!UUID.test(orderId)) return bad("not_found");
  const { membership } = await requireMembership(slug);
  const db = await createClient();
  const ctx = await changeContext(db, membership.tenant.id, orderId);
  if ("ok" in ctx && ctx.ok === false) return refused(ctx);
  return { db, tenantId: membership.tenant.id, ctx: ctx as ChangeContext };
}

/** "Next pickup of this bike" for rentals of this order at new dates (lib/next-pickup.ts). */
const nextPickupsFor = (
  o: Ctx,
  asked: readonly { rentalId: string; start?: Date; end: Date }[],
) =>
  readNextPickups(
    o.db,
    o.tenantId,
    asked.map(({ rentalId, start, end }) => {
      const from = start ?? o.ctx.rentals.find((r) => r.id === rentalId)?.starts_at;
      return from
        ? {
            rental_id: rentalId,
            starts_at: new Date(from).toISOString(),
            ends_at: end.toISOString(),
          }
        : null;
    }),
  );

const isRefusal = (
  x: Ctx | { ok: false; refusal: RefusalAnswer },
): x is { ok: false; refusal: RefusalAnswer } => "refusal" in x;

type Readings<T> = Partial<Record<"check_in" | "check_out", T | null>>;
/**
 * How a Confirm with readings beside its price is sent: a yes to "lower than
 * the current reading" goes only with the reading it was about (withYes()).
 * `built` are checkRequest()'s, under the names the database takes them by.
 */
const sendReadings =
  (
    db: Db,
    sent: Readings<SentCheck>,
    built: Readings<Record<string, unknown>>,
  ): ConfirmSend =>
  (fn, args) => {
    const names = (["check_in", "check_out"] as const).filter((n) => built[n]);
    return withYes(
      names.map((n) => sent[n]!),
      names.map((n) => built[n]!),
      (checks) =>
        orderCall(db, fn, {
          ...args,
          p_request: {
            ...(args.p_request as object),
            ...Object.fromEntries(names.map((n, i) => [n, checks[i]])),
          },
        }),
      // Only a swap has two, and only its answer names one.
      "check_out" in built ? names : undefined,
    );
  };

function done(slug: string, orderId: string, answer: Answer) {
  revalidatePath(`/${slug}/orders/${orderId}`);
  return answer;
}

/** The booking in the way of a product over some dates (the overlap's words). */
async function overlapFor(
  tenantId: string,
  orderId: string,
  productId: string,
  start: Date,
  end: Date,
  /** The bike asked for: the booking that holds it (else the first one). */
  unitId: string | null = null,
): Promise<Overlap | null> {
  const rows = await readProductOrders(
    tenantId,
    productId,
    start.toISOString(),
    end.toISOString(),
    orderId,
  );
  return overlapOf(rows, unitId);
}

// ------------------------------------------------------------ return

export async function previewReturn(
  slug: string,
  orderId: string,
  rentalId: string,
  returnedAt: string,
  /** Staff's own amount, as typed (before VAT where the shop adds it): the preview says what it comes to. */
  amount: number | null = null,
): Promise<ActionResult<{ preview: LatePreview; pricedAt: string; pricedAs: PricedAs }>> {
  const at = instant(returnedAt);
  const own = overrideOf(amount === null ? null : { amount, reason: "preview" });
  if (!at || own === false) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const priced = pricedOf(o, rentalId);
  const built = await lateChargeFor(
    { ...o.ctx, now: new Date(priced.pricedAt) },
    rentalId,
    returnedAt === "now" ? new Date(priced.pricedAt) : at,
    own,
  );
  if (!built.ok) return refused(built);
  return { ok: true, preview: built.preview, ...priced };
}

/**
 * Staff's own amount for the late charge, as sent (charge-rules-plan §4.5):
 * a whole number of minor units, 0 or more, and a reason of up to 500
 * characters. False: not that shape.
 */
function overrideOf(asked: LateOverride | null): LateOverride | null | false {
  if (asked === null || asked === undefined) return null;
  if (
    typeof asked !== "object" ||
    !Number.isSafeInteger(asked.amount) ||
    asked.amount < 0 ||
    typeof asked.reason !== "string"
  )
    return false;
  return { amount: asked.amount, reason: asked.reason.trim().slice(0, 500) };
}

/**
 * return_rental(): back at `returnedAt` ("now": at P, the time the preview
 * priced at, issue 234 R-B), with the late charge priced again at that
 * time and checked against what the preview showed (confirmReturn()),
 * charged when late, or waived with a reason (the database checks
 * staff_can_waive_late_charge). A time picked before now needs
 * staff_can_edit_return_time and a reason: the database decides
 * (back_dated_not_allowed, reason_needed).
 */
export async function returnRental(
  slug: string,
  orderId: string,
  rentalId: string,
  returnedAt: string,
  waiveReason: string | null,
  reason: string | null,
  override: LateOverride | null,
  /** The time the preview priced at (P), as it said it. */
  pricedAt: string,
  /** What the preview showed (R-B). */
  shown: ShownReturn,
  /** The vehicle's odometer and fuel (check-out PR 2); null: no vehicle to read. */
  check: SentCheck | null = null,
): Promise<ActionResult> {
  const at = instant(returnedAt);
  const own = overrideOf(override);
  const P = pricedAtOf(pricedAt);
  const figures = returnShownOf(shown);
  const checkIn = check === null ? null : checkRequest(check, false);
  if (!at || own === false || !P || !figures || (check !== null && !checkIn))
    return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const confirmed = await confirmReturn(
    o.ctx,
    rentalId,
    returnedAt === "now" ? "now" : at,
    P,
    waiveReason,
    reason,
    own,
    figures,
    sendReadings(o.db, { check_in: check }, { check_in: checkIn }),
    checkIn,
  );
  if (!confirmed.sent) return refused(confirmed.answer);
  done(slug, orderId, confirmed.answer);
  return confirmed.answer.ok ? { ok: true } : refused(confirmed.answer);
}

// ------------------------------------------------------------ extend

export async function previewExtend(
  slug: string,
  orderId: string,
  rentalId: string,
  endsAt: string,
): Promise<ActionResult<{ preview: ExtensionPreview; nextPickup: string | null }>> {
  const end = instant(endsAt);
  if (!end) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const built = await extensionFor(o.ctx, rentalId, end);
  if (!built.ok) return refused(built);
  const [nextPickup] = await nextPickupsFor(o, [{ rentalId, end }]);
  return { ok: true, preview: built.preview, nextPickup };
}

export async function extendRental(
  slug: string,
  orderId: string,
  rentalId: string,
  endsAt: string,
  /** The figures the preview showed (issue 234). */
  shownFigures: ShownExtend,
): Promise<ActionResult> {
  const end = instant(endsAt);
  const figures = extendFiguresOf(shownFigures);
  if (!end || !figures) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const confirmed = await confirmExtend(o.ctx, rentalId, end, figures, (fn, args) =>
    orderCall(o.db, fn, args),
  );
  if (!confirmed.sent) return refused(confirmed.answer);
  const answer = confirmed.answer;
  done(slug, orderId, answer);
  if (answer.ok) return { ok: true };
  if (
    answer.reason === "unit_taken" &&
    typeof answer.order_number === "number" &&
    confirmed.request
  )
    return refused(answer, {
      orderId: String(answer.order_id ?? ""),
      number: answer.order_number,
      startsAt: confirmed.request.was_ends_at,
      endsAt: confirmed.request.ends_at,
    });
  return refused(answer);
}

// ------------------------------------------------------------ swap

export async function swapOptions(
  slug: string,
  orderId: string,
  rentalId: string,
): Promise<
  ActionResult<{
    units: SwapUnit[];
    options: SwapPreview["options"];
    option: SwapPreview["option"];
    leftoverOptions: LeftoverChoice[];
    leftover: LeftoverChoice;
  }>
> {
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const [units, settings] = await Promise.all([
    swapUnitsFor(o.ctx, rentalId, pricedNow(o, rentalId)),
    readChangeSettings(o.ctx),
  ]);
  const swap = swapChoicesFor(
    settings.swapOptions,
    settings.swapDefault,
    o.ctx.read.may,
  );
  return {
    ok: true,
    units,
    options: swap.options,
    option: swap.option,
    leftoverOptions: settings.leftoverOptions,
    leftover: settings.leftoverDefault,
  };
}

function swapChoiceOf(choice: SwapChoice): SwapChoice | null {
  if (!UUID.test(choice.unitId)) return null;
  if (!["remainder", "prorated", "no_charge", "manual"].includes(choice.option))
    return null;
  if (!["credit", "refund", "no_charge"].includes(choice.leftover)) return null;
  const manualExtra =
    choice.option === "manual" ? Math.trunc(Number(choice.manualExtra ?? 0)) : 0;
  if (!Number.isFinite(manualExtra)) return null;
  return {
    unitId: choice.unitId,
    option: choice.option,
    manualExtra,
    manualReason:
      choice.option === "manual" ? (choice.manualReason ?? "").trim().slice(0, 500) : null,
    leftover: choice.leftover,
    repair: Boolean(choice.repair),
  };
}

export async function previewSwap(
  slug: string,
  orderId: string,
  rentalId: string,
  choice: SwapChoice,
): Promise<ActionResult<{ preview: SwapPreview; pricedAt: string; pricedAs: PricedAs }>> {
  const clean = swapChoiceOf(choice);
  if (!clean) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const priced = pricedOf(o, rentalId);
  const P = new Date(priced.pricedAt);
  const built = await swapFor({ ...o.ctx, now: P }, rentalId, P, clean);
  if (!built.ok) return refused(built);
  return { ok: true, preview: built.preview, ...priced };
}

/**
 * swap_rental_unit() at P, the time the preview priced at (issue 234 R-B),
 * priced again at P and checked against what the preview showed
 * (confirmSwap()). Answered charges_changed (a payment landed on a later
 * month between the read and the call): read, priced at the same P,
 * checked (the window and the figures) and sent once more.
 */
export async function swapRental(
  slug: string,
  orderId: string,
  rentalId: string,
  choice: SwapChoice,
  /** The time the preview priced at (P), as it said it. */
  pricedAt: string,
  /** What the preview showed (R-B). */
  shown: ShownSwap,
  /**
   * The odometer and fuel of the vehicle coming back ("in") and of the one
   * going out ("out") (check-out PR 3); null: nothing to read.
   */
  checks: { in: SentCheck | null; out: SentCheck | null } = { in: null, out: null },
): Promise<ActionResult<{ refundDue: number }>> {
  const clean = swapChoiceOf(choice);
  const P = pricedAtOf(pricedAt);
  const figures = swapShownOf(shown);
  if (!clean || !P || !figures) return bad();
  if (clean.option === "manual" && !clean.manualReason) return bad();
  const readings = {
    in: checks?.in ? checkRequest(checks.in, false) : null,
    out: checks?.out ? checkRequest(checks.out, false) : null,
  };
  if ((checks?.in && !readings.in) || (checks?.out && !readings.out)) return bad();
  let answer: Answer = { ok: false, reason: "try_again" };
  for (let attempt = 0; attempt < 2; attempt++) {
    const o = await open(slug, orderId);
    if (isRefusal(o)) return o;
    const confirmed = await confirmSwap(
      o.ctx,
      rentalId,
      P,
      clean,
      figures,
      sendReadings(
        o.db,
        { check_in: checks?.in, check_out: checks?.out },
        { check_in: readings.in, check_out: readings.out },
      ),
      readings,
    );
    if (!confirmed.sent) {
      if (attempt > 0) done(slug, orderId, confirmed.answer);
      return refused(confirmed.answer);
    }
    answer = confirmed.answer;
    if (answer.ok || answer.reason !== "charges_changed") break;
  }
  done(slug, orderId, answer);
  return answer.ok
    ? { ok: true, refundDue: Number(answer.refund_due ?? 0) }
    : refused(answer);
}

// ------------------------------------------------------------ assign a bike

/**
 * The bikes of a held or reserved rental's model at its place, each free or
 * with what keeps it, as the database says (lib/bike-list-read.ts).
 */
export async function assignOptions(
  slug: string,
  orderId: string,
  rentalId: string,
): Promise<ActionResult<OrderBikes>> {
  if (!UUID.test(rentalId)) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  if (!o.ctx.rentals.some((r) => r.id === rentalId)) return bad("not_found");
  const list = await readOrderBikes(
    o.db,
    o.tenantId,
    o.ctx.read.rentals.find((r) => r.id === rentalId) ?? { id: rentalId },
  );
  return list.ok ? list : refused(list);
}

/**
 * assign_order_units(): the rental's bike set to `unitId` (the same
 * product, free), or, with null, its shortage filled with the best free
 * one. No money moves: the same product costs the same. A bike that is
 * taken is said with the booking in the way ("This vehicle is booked from
 * … (order #…)"), as New order says it.
 */
export async function assignUnit(
  slug: string,
  orderId: string,
  rentalId: string,
  unitId: string | null,
): Promise<ActionResult> {
  if (!UUID.test(rentalId) || (unitId !== null && !UUID.test(unitId))) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const found = assignable(o.ctx, rentalId);
  if (!found) return bad("not_assignable");
  const answer = await orderCall(o.db, "assign_order_units", {
    p_tenant_id: o.tenantId,
    p_order_id: orderId,
    p_rental_id: rentalId,
    p_unit_ids: unitId === null ? null : [unitId],
  });
  done(slug, orderId, answer);
  if (answer.ok) return { ok: true };
  if (answer.reason === "unit_taken" || answer.reason === "unavailable")
    return refused(
      answer,
      await overlapFor(
        o.tenantId,
        orderId,
        // The product the bike's reservation names now (a move_unit() takes
        // it along), not the rental's as booked (review of PR 110).
        found.reservation.product_id,
        new Date(found.rental.starts_at),
        new Date(found.rental.ends_at),
        unitId,
      ),
    );
  return refused(answer);
}

// ------------------------------------------------------------ return early

export async function previewReturnEarly(
  slug: string,
  orderId: string,
  rentalId: string,
  returnedAt: string,
  leftover: LeftoverChoice | null,
  priceChoice?: SentPriceChoice | null,
): Promise<ActionResult<{ preview: EarlyPreview; pricedAt: string; pricedAs: PricedAs }>> {
  const at = instant(returnedAt);
  const price = priceChoiceOf(priceChoice);
  if (!at || !price) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const settings = await readChangeSettings(o.ctx);
  const choice =
    leftover && settings.leftoverOptions.includes(leftover)
      ? leftover
      : settings.leftoverDefault;
  const priced = pricedOf(o, rentalId);
  // A rental it can't price yet is refused credit_exceeds_base, with the
  // special price to keep (issue 259 item 2, earlyReturnPriced()).
  const built = await earlyReturnPriced(
    { ...o.ctx, now: new Date(priced.pricedAt) },
    rentalId,
    returnedAt === "now" ? new Date(priced.pricedAt) : at,
    choice,
    price,
  );
  if (!built.ok) return refused(built);
  return {
    ok: true,
    preview: { ...built.preview, options: settings.leftoverOptions },
    ...priced,
  };
}

/**
 * return_early() at `returnedAt` ("now": at P, the time the preview priced
 * at, issue 234 R-B), priced again at that time and checked against what
 * the preview showed (confirmEarly()).
 */
export async function returnEarly(
  slug: string,
  orderId: string,
  rentalId: string,
  returnedAt: string,
  leftover: LeftoverChoice,
  priceChoice: SentPriceChoice | null | undefined,
  /** The time the preview priced at (P), as it said it. */
  pricedAt: string,
  /** What the preview showed (R-B). */
  shown: ShownEarly,
  /** The vehicle's odometer and fuel (check-out PR 3); null: no vehicle to read. */
  check: SentCheck | null = null,
): Promise<ActionResult<{ refundDue: number }>> {
  const at = instant(returnedAt);
  const price = priceChoiceOf(priceChoice);
  const P = pricedAtOf(pricedAt);
  const figures = earlyShownOf(shown);
  const checkIn = check === null ? null : checkRequest(check, false);
  if (check !== null && !checkIn) return bad();
  if (!at || !price || !P || !figures || !["credit", "refund", "no_charge"].includes(leftover))
    return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const confirmed = await confirmEarly(
    o.ctx,
    rentalId,
    returnedAt === "now" ? "now" : at,
    P,
    leftover,
    price,
    figures,
    sendReadings(o.db, { check_in: check }, { check_in: checkIn }),
    checkIn,
  );
  if (!confirmed.sent) return refused(confirmed.answer);
  const answer = confirmed.answer;
  done(slug, orderId, answer);
  return answer.ok
    ? { ok: true, refundDue: Number(answer.refund_due ?? 0) }
    : refused(answer);
}

// ------------------------------------------------------------ edit return time

export async function previewEditReturn(
  slug: string,
  orderId: string,
  rentalId: string,
  returnedAt: string,
  waive: boolean,
  /** Staff's own amount, as typed (before VAT where the shop adds it): the preview says what it comes to. */
  amount: number | null = null,
): Promise<ActionResult<{ preview: EditReturnPreview }>> {
  const at = instant(returnedAt);
  const own = overrideOf(amount === null ? null : { amount, reason: "preview" });
  if (!at || own === false) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const built = await editReturnFor(
    o.ctx,
    rentalId,
    at,
    "preview",
    waive ? "preview" : null,
    own,
  );
  if (!built.ok) return refused(built);
  return { ok: true, preview: built.preview };
}

/** edit_return_time(): a reason always; a waiver needs its own reason. */
export async function editReturnTime(
  slug: string,
  orderId: string,
  rentalId: string,
  returnedAt: string,
  reason: string,
  waiveReason: string | null,
  /** The figures the preview showed (issue 234): with an amount typed, its own preview's. */
  shownFigures: ShownEditReturn,
  override: LateOverride | null = null,
): Promise<ActionResult> {
  const at = instant(returnedAt);
  const why = reason.trim().slice(0, 500);
  const own = overrideOf(override);
  const figures = editReturnFiguresOf(shownFigures);
  if (!at || !why || own === false || !figures) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const confirmed = await confirmEditReturn(
    o.ctx,
    rentalId,
    at,
    why,
    waiveReason?.trim().slice(0, 500) || null,
    own,
    figures,
    (fn, args) => orderCall(o.db, fn, args),
  );
  if (!confirmed.sent) return refused(confirmed.answer);
  const answer = confirmed.answer;
  done(slug, orderId, answer);
  return answer.ok ? { ok: true } : refused(answer);
}

// ------------------------------------------------------------ change late charge

/**
 * What the Change late charge dialog shows (CR3b): the late charge now and
 * the most it can be; with an amount typed (before VAT where the shop adds
 * it), what that comes to and the difference beside a late charge with
 * money on it.
 */
export async function previewChangeLate(
  slug: string,
  orderId: string,
  rentalId: string,
  amount: number | null,
): Promise<ActionResult<{ preview: LateChangePreview }>> {
  const own = overrideOf(amount === null ? null : { amount, reason: "preview" });
  if (own === false) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const built = await changeLateFor(o.ctx, rentalId, own);
  if (!built.ok) return refused(built);
  return { ok: true, preview: built.preview };
}

/**
 * change_late_charge(): the late charge's price at the same return time.
 * The reason is optional, but ฿0 is a waiver and needs one (the builder
 * answers waive_reason_needed).
 */
export async function changeLateCharge(
  slug: string,
  orderId: string,
  rentalId: string,
  amount: number,
  reason: string,
  /** The figures the preview showed (issue 234). */
  shownFigures: ShownLateChange,
): Promise<ActionResult> {
  const own = overrideOf({ amount, reason: typeof reason === "string" ? reason : "" });
  const figures = lateFiguresOf(shownFigures);
  if (!own || !figures) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const confirmed = await confirmChangeLate(o.ctx, rentalId, own, figures, (fn, args) =>
    orderCall(o.db, fn, args),
  );
  if (!confirmed.sent) return refused(confirmed.answer);
  const answer = confirmed.answer;
  done(slug, orderId, answer);
  return answer.ok ? { ok: true } : refused(answer);
}

// ------------------------------------------------------------ change dates

export type DatesAsked = { rentalId: string; startsAt: string; endsAt: string };

function datesOf(asked: readonly DatesAsked[]) {
  const map = new Map<string, { start: Date; end: Date }>();
  for (const a of asked) {
    const start = instant(a.startsAt);
    const end = instant(a.endsAt);
    if (!UUID.test(a.rentalId) || !start || !end || end <= start) return null;
    map.set(a.rentalId, { start, end });
  }
  return map.size > 0 ? map : null;
}

export async function previewChangeDates(
  slug: string,
  orderId: string,
  asked: DatesAsked[],
  priceChoice?: Record<string, SentPriceChoice>,
): Promise<
  ActionResult<{
    total: number;
    was: number;
    couponOff: boolean;
    couponDropped: boolean;
    special: SpecialPrice[];
    pricedAs: PricedAs;
    /** By rental: when its bike's next booking begins, if close behind the new return. */
    nextPickups: Record<string, string | null>;
  }>
> {
  const dates = datesOf(asked);
  const choices = priceChoicesOf(priceChoice);
  if (!dates || !choices) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const built = await repriceBooking(o.ctx, { dates, priceChoice: choices });
  if (!built.ok) return refused(built);
  const asks = [...dates].map(([rentalId, d]) => ({ rentalId, ...d }));
  const next = await nextPickupsFor(o, asks);
  return {
    ok: true,
    nextPickups: Object.fromEntries(asks.map((a, i) => [a.rentalId, next[i]])),
    total: built.repriced.total,
    was: built.repriced.was,
    couponOff: built.repriced.couponOff ?? false,
    couponDropped: built.repriced.couponDropped ?? false,
    special: built.repriced.special ?? [],
    pricedAs: built.repriced.pricedAs,
  };
}

/**
 * change_rental_dates(): new dates for rentals not yet picked up, the
 * booking re-priced and the coupon decided again. Taken or none free: the
 * booking in the way, by the hover card's read.
 */
export async function changeDates(
  slug: string,
  orderId: string,
  asked: DatesAsked[],
  priceChoice: Record<string, SentPriceChoice> | undefined,
  /** How the preview shown was priced (issue 133). */
  shownAs: PricedAs,
  /** The figures the preview showed (issue 230). */
  shownFigures: ShownDatesFigures,
): Promise<ActionResult> {
  const dates = datesOf(asked);
  const choices = priceChoicesOf(priceChoice);
  const shown = shownAsOf(shownAs);
  const figures = datesFiguresOf(shownFigures);
  if (!dates || !choices || !shown || !figures) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const confirmed = await confirmDates(
    o.ctx,
    dates,
    choices,
    { pricedAs: shown, ...figures },
    (fn, args) => orderCall(o.db, fn, args),
  );
  if (!confirmed.sent) return refused(confirmed.answer);
  const answer = confirmed.answer;
  done(slug, orderId, answer);
  if (answer.ok) return { ok: true };
  if (answer.reason === "unavailable" || answer.reason === "unit_taken") {
    const rentalId =
      typeof answer.rental_id === "string" ? answer.rental_id : [...dates.keys()][0];
    const rental = o.ctx.rentals.find((r) => r.id === rentalId);
    const d = dates.get(rentalId);
    if (rental && d)
      return refused(
        answer,
        await overlapFor(
          o.tenantId,
          orderId,
          // The product the bike's reservation names now (a move_unit()
          // takes it along), not the rental's as booked.
          liveProductId(o.ctx, rental),
          d.start,
          d.end,
        ),
      );
  }
  return refused(answer);
}

// ------------------------------------------------------------ cancel rental

/**
 * Cancel rental, shown first: the rental and its extras off, what stays
 * priced again (a paid charge stays beside a difference, which is then
 * credit) and the coupon decided again. Nothing is written.
 */
export async function previewCancelRental(
  slug: string,
  orderId: string,
  rentalId: string,
): Promise<ActionResult<RemovalPreview>> {
  if (!UUID.test(rentalId)) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const built = await cancelFor(o.ctx, rentalId);
  if (!built.ok) return refused(built);
  const { shown, extras, atOnce, staffCharge, depositBack } = built;
  return { ok: true, shown, extras, atOnce, staffCharge, depositBack };
}

/** cancel_rental(), priced again and compared with what the dialog showed (confirmCancel()). */
export async function cancelRental(
  slug: string,
  orderId: string,
  rentalId: string,
  /** What the preview showed. */
  shown: ShownCancel,
  /** By the X, with no window (lib/remove-line.ts). */
  unasked = false,
): Promise<ActionResult> {
  const figures = cancelShownOf(shown);
  if (!UUID.test(rentalId) || !figures) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const confirmed = await confirmCancel(
    o.ctx,
    rentalId,
    figures,
    (fn, args) => orderCall(o.db, fn, args),
    unasked === true,
  );
  // Canceled already (a second press after a lost answer): the page still
  // shows the rental, so it is read again.
  if (confirmed.sent || confirmed.answer.reason === "rental_canceled")
    done(slug, orderId, confirmed.answer);
  return confirmed.answer.ok ? { ok: true } : refused(confirmed.answer);
}

// ------------------------------------------------------------ coupon

export async function previewCoupon(
  slug: string,
  orderId: string,
  code: string,
): Promise<ActionResult<{ total: number; was: number; applied: boolean; pricedAs: PricedAs }>> {
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const built = await repriceBooking(o.ctx, { couponCode: code.trim() });
  if (!built.ok) return refused(built);
  return {
    ok: true,
    total: built.repriced.total,
    was: built.repriced.was,
    applied: Boolean(built.repriced.coupon),
    pricedAs: built.repriced.pricedAs,
  };
}

/** swap_order_coupon(): another coupon (or none, an empty code) on a held or draft order. */
export async function swapCoupon(
  slug: string,
  orderId: string,
  code: string,
  /** How the preview shown was priced (issue 133). */
  shownAs: PricedAs,
  /** The figures the preview showed, and whether the coupon applied (issue 230). */
  shownFigures: ShownCouponFigures,
): Promise<ActionResult> {
  const shown = shownAsOf(shownAs);
  const figures = couponFiguresOf(shownFigures);
  if (!shown || !figures) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const confirmed = await confirmCoupon(o.ctx, code, { pricedAs: shown, ...figures }, (fn, args) =>
    orderCall(o.db, fn, args),
  );
  if (!confirmed.sent) return refused(confirmed.answer);
  const answer = confirmed.answer;
  done(slug, orderId, answer);
  return answer.ok ? { ok: true } : refused(answer);
}

// ------------------------------------------------------------ reserve or hold

const hows = ["hold", "reserve"] as const;
const howOf = (how: unknown): "hold" | "reserve" | null =>
  (hows as readonly unknown[]).includes(how) ? (how as "hold" | "reserve") : null;

/**
 * Reserve or Hold of a draft (issue 119): the draft priced again now, its
 * discounts decided again. The dialog shows it whether or not the price
 * moved (Mark, 17 Dec 2026). An order that is not a draft is not_draft.
 */
export async function previewReserve(
  slug: string,
  orderId: string,
): Promise<
  ActionResult<{
    total: number;
    was: number;
    couponOff: boolean;
    pricedAs: PricedAs;
    /** The deposit and each line, as the draft stands and as Reserve would store them. */
    seenWas: ReserveSeen;
    seen: ReserveSeen;
  }>
> {
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const built = await repriceBooking(o.ctx, { reserve: true });
  if (!built.ok) return refused(built);
  if (built.repriced.pricedAs !== "draft") return bad("not_draft");
  return {
    ok: true,
    total: built.repriced.total,
    was: built.repriced.was,
    couponOff: built.repriced.couponOff ?? false,
    pricedAs: built.repriced.pricedAs,
    seenWas: seenOf(o.ctx.read),
    seen: seenAfter(o.ctx.read, built.repriced.replace, built.repriced.charges, o.ctx.rentals),
  };
}

/**
 * hold_order() or reserve_order() with the draft priced again, checked
 * against what the dialog showed (confirmReserve(): status_changed, then
 * total_changed, with nothing sent).
 */
export async function reserveOrHold(
  slug: string,
  orderId: string,
  how: "hold" | "reserve",
  /** How the preview shown was priced (issue 133). */
  shownAs: PricedAs,
  /** The figures the preview showed, the deposit and each line too, and whether the coupon comes off (issue 230). */
  shownFigures: ShownDatesFigures & { seen: ReserveSeen },
): Promise<ActionResult> {
  const asked = howOf(how);
  const shown = shownAsOf(shownAs);
  const figures = datesFiguresOf(shownFigures);
  const seen = seenSent(shownFigures?.seen);
  if (!asked || !shown || !figures || !seen) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const confirmed = await confirmReserve(o.ctx, asked, { pricedAs: shown, ...figures, seen }, (fn, args) =>
    orderCall(o.db, fn, args),
  );
  if (!confirmed.sent) return refused(confirmed.answer);
  const answer = confirmed.answer;
  done(slug, orderId, answer);
  if (answer.ok) return { ok: true };
  if (answer.reason === "unavailable" || answer.reason === "unit_taken") {
    // The database numbers the draft's lines as it reads them: its rentals
    // by position, the canceled ones left out. The order in the way is named.
    const lines = o.ctx.rentals.filter((r) => r.status !== "canceled");
    const line = typeof answer.line === "number" ? lines[answer.line] : undefined;
    if (line)
      return refused(
        answer,
        await overlapFor(
          o.tenantId,
          orderId,
          line.product_id,
          new Date(line.starts_at),
          new Date(line.ends_at),
        ),
      );
  }
  return refused(answer);
}

// ------------------------------------------------------------ add products

export type AddOption = {
  productId: string;
  name: string;
  type: "vehicle" | "gear" | "service";
  /** Free over the dates; null: a service (nothing to count). */
  free: number | null;
};

/** The order's place: where its live rentals are, else where the first was booked. */
function placeOf(ctx: ChangeContext): string | null {
  return ctx.reservations[0]?.location_id ?? ctx.rentals[0]?.location_id ?? null;
}

/** The shop's rentable products with what is free over the dates at the order's place. */
export async function addOptions(
  slug: string,
  orderId: string,
  startsAt: string,
  endsAt: string,
): Promise<ActionResult<{ products: AddOption[] }>> {
  const start = instant(startsAt);
  const end = instant(endsAt);
  if (!start || !end || end <= start) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const place = placeOf(o.ctx);
  if (!place) return bad("location_needed");
  const products = await getPriceCheckProducts(o.tenantId);
  const reads = await getPriceCheckReads(
    o.tenantId,
    place,
    products.map((p) => p.id),
    { start, end },
  );
  const free = new Map(
    (reads?.rows ?? []).map((r) => [
      r.product_id,
      r.unlimited ? null : (r.available ?? 0),
    ]),
  );
  return {
    ok: true,
    products: products.map((p) => ({
      productId: p.id,
      name: p.name,
      type: p.type,
      free: free.has(p.id) ? (free.get(p.id) ?? null) : p.type === "service" ? null : 0,
    })),
  };
}

export type AddAsked = {
  productId: string;
  quantity: number;
  startsAt: string;
  endsAt: string;
};

function addedOf(asked: readonly AddAsked[]) {
  const out = [];
  for (const a of asked) {
    const start = instant(a.startsAt);
    const end = instant(a.endsAt);
    const quantity = Math.trunc(Number(a.quantity));
    if (
      !UUID.test(a.productId) ||
      !start ||
      !end ||
      end <= start ||
      !(quantity >= 1 && quantity <= 200)
    )
      return null;
    out.push({ productId: a.productId, quantity, start, end });
  }
  return out.length > 0 ? out : null;
}

export async function previewAdd(
  slug: string,
  orderId: string,
  asked: AddAsked[],
): Promise<
  ActionResult<{ total: number; deposit: number; depositAfter: DepositAfter | null }>
> {
  const added = addedOf(asked);
  if (!added) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const place = placeOf(o.ctx);
  if (!place) return bad("location_needed");
  const built = await additionFor(o.ctx, place, added);
  if (!built.ok) return refused(built);
  return {
    ok: true,
    total: built.total,
    deposit: built.deposit,
    depositAfter: built.depositAfter,
  };
}

/**
 * Lines added: to a booked order through add_to_order() (reserved at
 * once, whether or not something is out), to a draft or a held order
 * through save_order() (a draft's as drafts, a held order's held to its
 * own expiry), each with its addition charge.
 */
export async function addProducts(
  slug: string,
  orderId: string,
  asked: AddAsked[],
  /** The figures the preview showed (issue 234). */
  shownFigures: ShownAdd,
  /** One uuid for each press, the same when it is sent again (lib/add-press.ts). */
  key: string,
): Promise<ActionResult> {
  const added = addedOf(asked);
  const figures = addFiguresOf(shownFigures);
  if (!added || !figures || typeof key !== "string" || !UUID.test(key)) return bad();
  const o = await open(slug, orderId);
  if (isRefusal(o)) return o;
  const place = placeOf(o.ctx);
  if (!place) return bad("location_needed");
  const confirmed = await confirmAdd(o.ctx, place, added, figures, key, (fn, args) =>
    orderCall(o.db, fn, args),
  );
  if (!confirmed.sent) return refused(confirmed.answer);
  const answer = confirmed.answer;
  done(slug, orderId, answer);
  if (answer.ok) return { ok: true };
  if ((answer.reason === "unit_taken" || answer.reason === "unavailable") && confirmed.lines) {
    const sent = confirmed.lines[typeof answer.line === "number" ? answer.line : 0];
    if (sent)
      return refused(
        answer,
        await overlapFor(
          o.tenantId,
          orderId,
          String(sent.product_id),
          new Date(String(sent.starts_at)),
          new Date(String(sent.ends_at)),
        ),
      );
  }
  return refused(answer);
}
