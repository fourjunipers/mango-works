import "server-only";
import { defaultOrderSettings } from "./order-settings";
import { allPages, keysetPages } from "@mango/db/paged";
import { compareKey } from "./row-order";
import {
  bookedDepositOf,
  bookedLineOf,
  daysOf,
  lengthened,
  linesInForce,
  nameProducts,
  unchangedCharges,
  usableBooked,
  withBooked,
  type BookedLine,
} from "./booked-lines";
import { blocksInTheWay, freeForSwap, onOrderTouching, swapWindow } from "./swap-units";
import { eachOf, lineUnitOf, listEach, type LineUnit, type PricePer } from "@mango/core/line-price";
import {
  carryOnto,
  changesToCarry,
  markOwn,
  ownRatios,
  chargedBeforeTyped,
  isTakenBack,
  markCarried,
  type ChangedLine,
  type Ratio,
} from "./price-change-carry";
import { planBookedCharges } from "@mango/core/booked-charges";
import { rentalDays, type FullChargeRules } from "@mango/core/rental-days";
import { rulesFromStored, storedRules, type StoredChargeRules } from "@mango/booking/charge-rules";
import { MOST_ADDED, spreadPriceChange } from "@mango/core/price-change";
import {
  couponChannelFor,
  couponDiscountId,
  normalizeCouponCode,
  returningCustomerDiscount,
  type CouponRefusal,
} from "@mango/core/discounts";
import {
  quote,
  type Discount,
  type Quote,
  type QuoteInput,
} from "@mango/core/quote";
import { snapshotQuote, upgradeSnapshot, type Json } from "@mango/core/quote-snapshot";
import {
  earlyReturn,
  proratedDifference,
  settleSwap,
  swapAmounts,
  type LeftoverChoice,
  type OldSeasons,
  type PeriodAmounts,
  type SwapAmounts,
  type SwapSeasons,
} from "@mango/core/rental-period";
import { addZonedDays } from "@mango/core/zoned";
import { bookingChargeOf } from "@mango/booking/charges";
import {
  codeGiven,
  couponOutcomeOf,
  discountRequestOf,
  readCoupon,
  readCouponsById,
  tookReturningDiscount,
  type CouponDb,
  type CouponListDb,
} from "@mango/booking/coupons";
import { editCharges, type SentCharge, type StoredCharge } from "@mango/booking/order-edits";
import {
  earlyReturnChargeOf,
  extensionChargesOf,
  lateChargeOf,
  lateDifferenceOf,
  LaterMonthsRefused,
  laterMonthsChange,
  laterMonthsOf,
  periodChargeOf,
  swapChargeOf,
  type RentalChargeRequest,
} from "@mango/booking/rental-changes";
import {
  depositOf,
  pricingOf,
  quoteInputFor,
  seasonsOf,
  snapshotContextFor,
  type LineRequest,
  type PricingInputs,
} from "@mango/booking/pricing-inputs";
import {
  depositAfter,
  depositStateOf,
  swapDepositMore,
  type DepositAfter,
  type DepositState,
  type DepositMode,
} from "./deposit-rule";
import type { Db } from "./order-calls";
import { readOrderView, readStoredCharges } from "./order-data";
import type { OrderViewRead } from "./order-view-read";
import {
  addedDeposit,
  mergedCharge,
  discountTo,
  extensionPeriods,
  isLate,
  lateFrom,
  nowSent,
  repricedParts,
  repricedSet,
  lastBookedFirst,
  lateDiscountBp,
  laterDayOff,
  basisPoints,
  laterDayRatioOf,
  laterDayRecord,
  laterProductOf,
  lastDaySwapChoices,
  earlyReturnSeasons,
  lastDaySwapRatio,
  lastDayTwinOf,
  swapChoicesFor,
  swapKindOf,
  lateReturnRequest,
  swapNewCharged,
  type LaterDayPrice,
  type LaterDayRatios,
  type SwapOption,
  type SwapStep,
} from "./order-change-rules";

/**
 * The priced changes of the order page (Phase 3 stage 9): each builds the
 * request one order function takes, priced here on the server by
 * @mango/core and shaped by @mango/booking, never from a browser figure
 * (the screens send ids, times, choices and reasons). The migrations'
 * headers say what each function checks; the builders follow them:
 *
 *   return_rental      late_charge (extensionPrice from each rental's end)
 *   extend_rental      one extension charge per month period added
 *   swap_rental_unit   the swap charge, the later months re-issued
 *   return_early       credit lines for the unused parts
 *   edit_return_time   the new late charge, or a difference beside a paid one
 *   change_late_charge the late charge's price changed at the same return time
 *   change_rental_dates, cancel_rental, swap_order_coupon
 *                      the booking re-priced (replace, charges, coupon)
 *   add_to_order / save_order lines   an addition charge for the new lines
 *
 * A builder answers `{ ok: false, reason }` for a refusal of its own (a
 * product with no price), with the database's words; the request otherwise.
 */

const ZERO = BigInt(0);

export type RentalRow = {
  id: string;
  parent_rental_id: string | null;
  position: number;
  product_id: string;
  product_type: string;
  location_id: string;
  starts_at: string;
  ends_at: string;
  status: string;
  quantity: number;
  picked_up_at: string | null;
  returned_at: string | null;
  /** The return that wrote `returned_at`: the rentals returned together share it. */
  return_id: string | null;
  return_charge_id: string | null;
  late_charged: number | null;
  /** Its own deposit, from the pencil or a bike change; null: as its lines say. */
  deposit_asked: number | null;
};

type ReservationRow = {
  id: string;
  rental_id: string;
  state: string;
  product_id: string;
  location_id: string;
};

export type ChangeContext = {
  db: Db;
  tenantId: string;
  orderId: string;
  read: Extract<OrderViewRead, { ok: true }>;
  /** Every rental of the order, by position (the "rental" index of an edit's charge lines). */
  rentals: RentalRow[];
  reservations: ReservationRow[];
  timeZone: string;
  /** The order's charge rules (orders.charge_rules): every pricing of a change uses them. */
  rules: FullChargeRules;
  now: Date;
};

export type Built<T> = { ok: true } & T;
export type BuildRefused = { ok: false; reason: string; line?: number };

async function rows<T>(
  query: PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return data ?? [];
}

/**
 * The reads a change prices from (an order's charges and lines) go by key,
 * to the end (keysetPages(), issue 229): an order can have more than the
 * API's 1,000, and a read that stopped early throws rather than pricing
 * from part of the order. In id order; each caller sorts what it needs.
 */
const byKey = <Q extends { gt(column: "id", value: string): Q }>(
  page: Q,
  after: string | null,
): Q => (after === null ? page : page.gt("id", after));

/**
 * Each charge's order_charges.batch (the call that wrote it; isTakenBack()
 * compares it: Fable's review of PR 136, issue 139), as a function of a
 * line's charge id. Read after the lines it is asked for: a charge is never
 * deleted, so every line read already has its charge here.
 */
export async function chargeBatches(ctx: ChangeContext): Promise<(chargeId: string) => number> {
  const charges = await keysetPages((after, size) =>
    byKey(
      ctx.db
        .from("order_charges")
        .select("id, batch", { count: "exact" })
        .eq("tenant_id", ctx.tenantId)
        .eq("order_id", ctx.orderId)
        .order("id")
        .limit(size),
      after,
    ),
  );
  const batchOf = new Map(charges.map((c) => [c.id, Number(c.batch)]));
  return (chargeId) => {
    const batch = batchOf.get(chargeId);
    if (batch === undefined) throw new Error(`No charge ${chargeId} on the order`);
    return batch;
  };
}

/**
 * The order's changed lines (a staff price change, new or carried), for
 * the changes a re-price carries (lib/price-change-carry.ts).
 */
export async function changedLines(ctx: ChangeContext): Promise<ChangedLine[]> {
  const voided = new Set(ctx.read.charges.filter((c) => c.status === "void").map((c) => c.id));
  const found = (await keysetPages((after, size) =>
    byKey(
      ctx.db
        .from("order_lines")
        .select(
          "rental_id, charge_id, kind, period_start, period_end, amount, price_change_num, price_change_den, price_change_once, created_at, id",
          { count: "exact" },
        )
        .eq("tenant_id", ctx.tenantId)
        .eq("order_id", ctx.orderId)
        .in("kind", ["period", "extra", "credit"])
        .order("id")
        .limit(size),
      after,
    ),
  )) as Omit<ChangedLine, "live" | "charge_batch">[];
  const batchOf = await chargeBatches(ctx);
  return found.map((l) => ({ ...l, charge_batch: batchOf(l.charge_id), live: !voided.has(l.charge_id) }));
}

/** What every builder reads first: the order as the page reads it, its rentals and live reservations. */
export async function changeContext(
  db: Db,
  tenantId: string,
  orderId: string,
): Promise<ChangeContext | BuildRefused> {
  const read = await readOrderView(tenantId, orderId, db);
  if (!read.ok) return read;
  const [rentals, reservations] = await Promise.all([
    rows<RentalRow>(
      db
        .from("rentals")
        .select(
          "id, parent_rental_id, position, product_id, product_type, location_id, starts_at, ends_at, status, quantity, picked_up_at, returned_at, return_id, return_charge_id, late_charged, deposit_asked",
        )
        .eq("tenant_id", tenantId)
        .eq("order_id", orderId)
        .order("position"),
    ),
    rows<ReservationRow>(
      db
        .from("reservations")
        .select("id, rental_id, state, product_id, location_id")
        .eq("tenant_id", tenantId)
        .eq("booking_id", orderId)
        .in("state", ["held", "reserved", "out"]),
    ),
  ]);
  return {
    db,
    tenantId,
    orderId,
    read,
    rentals,
    reservations,
    timeZone: read.order.time_zone ?? "UTC",
    rules: rulesFromStored(read.order.charge_rules),
    now: new Date(),
  };
}

/** A rental's position on the order: the index store_charges() reads. */
export function rentalIndexOf(ctx: ChangeContext, rentalId: string): number {
  const index = ctx.rentals.findIndex((r) => r.id === rentalId);
  if (index < 0) throw new RangeError(`Rental ${rentalId} is not on the order`);
  return index;
}

/**
 * The rental named and its extras, the named one first then the extras by
 * position (the "rental" indexes of a rental change's charge lines), each
 * kept when `keep` says so.
 */
function withExtras(
  ctx: ChangeContext,
  rentalId: string,
  keep: (r: RentalRow) => boolean,
): RentalRow[] {
  const main = ctx.rentals.find((r) => r.id === rentalId);
  if (!main) return [];
  const extras = ctx.rentals.filter(
    (r) => r.parent_rental_id === rentalId && r.status === "booked" && keep(r),
  );
  return [main, ...extras];
}

const isOut = (ctx: ChangeContext) => (r: RentalRow) =>
  ctx.reservations.some((x) => x.rental_id === r.id && x.state === "out");

/**
 * "Now" for a rental that is out (Return, Return early, Swap): this clock
 * less the margin (nowSent()), but never before the pickup of the rental
 * or of an extra out with it, which the database refuses (`before_pickup`;
 * a late booking picked up and returned at once, found by the browser test
 * of the re-check of PR 106). A pickup time is the database's own, so never
 * in its future.
 */
export function nowFor(ctx: ChangeContext, rentalId: string, now: Date = new Date()): Date {
  const sent = nowSent(now).getTime();
  // The database keeps microseconds and a Date milliseconds: the next
  // whole millisecond, so a pickup at .123456 is never after the time sent.
  const pickedUp = withExtras(ctx, rentalId, isOut(ctx)).map((r) =>
    r.picked_up_at ? Date.parse(r.picked_up_at) + 1 : 0,
  );
  return new Date(Math.max(sent, ...pickedUp));
}

export async function readPricing(
  ctx: Pick<ChangeContext, "db" | "tenantId">,
  productIds: readonly string[],
): Promise<PricingInputs> {
  const { data, error } = await ctx.db.rpc("pricing_inputs", {
    p_tenant_id: ctx.tenantId,
    p_product_ids: [...new Set(productIds)],
  });
  if (error) throw new Error(error.message);
  return data as unknown as PricingInputs;
}

/** The shop's swap and leftover choices (pricing_settings, stage 6). */
export type RentalChangeSettings = {
  swapOptions: SwapOption[];
  swapDefault: SwapOption;
  swapKeepDiscount: boolean;
  leftoverOptions: LeftoverChoice[];
  leftoverDefault: LeftoverChoice;
};

export async function readChangeSettings(
  ctx: Pick<ChangeContext, "db" | "tenantId">,
): Promise<RentalChangeSettings> {
  const found = await rows<{
    swap_options: string[];
    swap_default: string;
    swap_keep_discount: boolean;
    leftover_options: string[];
    leftover_default: string;
  }>(
    ctx.db
      .from("pricing_settings")
      .select(
        "swap_options, swap_default, swap_keep_discount, leftover_options, leftover_default",
      )
      .eq("tenant_id", ctx.tenantId),
  );
  const row = found[0];
  // A shop with no pricing settings row works by the columns' defaults,
  // which Settings › Orders shows (lib/order-settings.ts, stage 10).
  const d = defaultOrderSettings;
  return {
    swapOptions: (row?.swap_options ?? d.swap_options) as SwapOption[],
    swapDefault: (row?.swap_default ?? d.swap_default) as SwapOption,
    swapKeepDiscount: row?.swap_keep_discount ?? d.swap_keep_discount,
    leftoverOptions: (row?.leftover_options ?? d.leftover_options) as LeftoverChoice[],
    leftoverDefault: (row?.leftover_default ?? d.leftover_default) as LeftoverChoice,
  };
}

/** A span priced by the order's rules (charge-rules-plan §7.1). */
const span = (ctx: ChangeContext, start: Date | string, end: Date | string) => ({
  start: new Date(start),
  end: new Date(end),
  timeZone: ctx.timeZone,
  rules: ctx.rules,
});

/** What a plan's charges come to, each priced as it will be stored. */
function planTotal(plan: { charges: readonly { quote: QuoteInput }[] }): bigint {
  return plan.charges.reduce((sum, c) => {
    const q = quote(c.quote);
    return q.ok ? sum + q.totals.total : sum;
  }, ZERO);
}

/** A quote, or the line it can't price. */
function priced(input: QuoteInput): Extract<Quote, { ok: true }> | BuildRefused {
  const q = quote(input);
  return q.ok
    ? q
    : { ok: false, reason: "cant_be_priced", line: Number(q.unpriced[0].lineId) };
}

/** A priced line's season adjustment: its price after seasons less its list price (signed). */
const seasonOfLine = (line: { listPrice: bigint; seasonPrice: bigint }) => line.seasonPrice - line.listPrice;

/**
 * The old bike's seasons over a billed period [start, end] and over its
 * days left [at, end] (issue 220, Mark, 14 Dec 2026, option B): each its
 * quote over that span on today's price rows and season rules, as a
 * continuation from the pickup (from the pickup itself, a fresh quote), as
 * swapFor() prices the Prorated difference's seasons. Null when either
 * can't be priced.
 */
function oldSeasonsOver(
  ctx: ChangeContext,
  pricing: PricingInputs,
  productId: string,
  rentalStart: Date,
  bounds: { start: Date; at: Date; end: Date },
): OldSeasons | null {
  const over = (from: Date) =>
    priced({
      ...quoteInputFor(pricing, [
        {
          id: "0",
          productId,
          quantity: 1,
          span: span(ctx, from, bounds.end),
          rentalStart: from.getTime() > rentalStart.getTime() ? rentalStart : null,
        },
      ]),
      deposit: { shop: { mode: "none" as const } },
    });
  const whole = over(bounds.start);
  const left = over(bounds.at);
  if (!whole.ok || !left.ok) return null;
  return { period: seasonOfLine(whole.lines[0]), left: seasonOfLine(left.lines[0]) };
}

// ------------------------------------------------------------ return (late charge)

export type LatePreview = {
  late: boolean;
  /** When the return becomes late: the end plus the order's grace. */
  lateFrom: string;
  /** The late charge, when late (minor units). */
  amount: number | null;
  /**
   * Late with nothing to pay because the rental carries a 100% staff price
   * change (decision H): the free booking stays free.
   */
  freeBooking?: boolean;
  /**
   * The shop adds VAT on top (tax_inclusive off): staff's own amount is
   * typed before VAT, as on New order (review of PR 150, B1), and `amount`
   * is what it comes to with VAT.
   */
  taxAdded?: boolean;
  /** With VAT on top: the late charge before VAT, before staff's own amount (minor units). */
  beforeTax?: number;
  /**
   * The vehicle's hourly part-day, when the order's rules charge the last
   * part of a late day by the hour (charge rules CR4's wording: "Late 3
   * hours at ฿50/hour", or capped at the day). Minor units, one unit.
   */
  hours?: { hours: number; hourly: number; capped: boolean; dayPrice: number };
  /**
   * The booking's discount the late charge includes on the vehicle's late
   * line, in basis points (decision B; issue 163: the Return dialog says
   * "Includes the booking's discount (10% off)"). Words only: the amount is
   * `amount`, priced as before. Absent when nothing is carried, when staff
   * typed their own amount, or when a manual swap's floor set the day's price.
   */
  discountBp?: number;
};

/**
 * Staff's own amount for the late charge (charge-rules-plan §4.5, decision
 * E): ฿0 is a waiver with the reason (the waive or the change-price
 * permission); a lower amount is a staff price change on the late lines
 * (the change-price permission), never above what the late charge comes to.
 */
export type LateOverride = { amount: number; reason: string };

type LatePriced =
  | {
      ok: true;
      charge: RentalChargeRequest | null;
      /** What the late time comes to (minor units): 0 is nothing to pay. */
      amount: number;
      freeBooking: boolean;
      /** The waiver's reason, when staff typed ฿0. */
      waive: string | null;
      /** The late charge before VAT and before staff's own amount (the lines' sum). */
      beforeTax: number;
      /** The shop adds VAT on top: staff's own amount is before VAT. */
      taxAdded: boolean;
      /**
       * The most staff may type (the lines' sum, before VAT where it is
       * added on top): what the late time comes to with the booking's own
       * discount, whatever the late charge was changed to before.
       */
      max: number;
      /** The vehicle line's hourly part-day, if it has one (LatePreview.hours). */
      hours: LatePreview["hours"] | null;
      /** The discount carried onto the vehicle's late line (LatePreview.discountBp), or null. */
      discountBp: number | null;
    }
  | BuildRefused;

/**
 * The charges of a return that are not void: its late charge and the
 * differences stored beside it (`difference_of` names the late charge).
 */
function returnCharges<C extends { id: string; kind: string; snapshot: unknown }>(
  stored: readonly C[],
  main: RentalRow,
): { returnCharge: C | undefined; beside: C[] } {
  const returnCharge = stored.find((c) => c.id === main.return_charge_id);
  const beside = stored.filter((c) => {
    if (c.kind !== "difference") return false;
    const of = (c.snapshot as { difference_of?: string[] } | null)?.difference_of;
    return Array.isArray(of) && main.return_charge_id !== null && of.includes(main.return_charge_id);
  });
  return { returnCharge, beside };
}

/**
 * The late charge of `group` (the vehicle first, then its extras returned
 * with it) returned at `returnedAt` (charge-rules-plan §4.1, §4.3, §4.5):
 *  - each rental billed from its own booked end to the return, as a late
 *    line (quote()'s `lateReturn`) by the ORDER's rules: its grace, its day
 *    counting, its hourly part-day; an extra follows its vehicle's grace
 *    boundaries (decision I);
 *  - the booking's discount carried exactly as Extend carries it (decision
 *    B): a staff price change in force, the same percentage off each line
 *    of a changed rental (marked carried, so staff without the change-price
 *    permission may send it); otherwise the vehicle's last booked period's
 *    discount ratio (carryDiscount()), never both;
 *  - 0 after that (a few hours billed nothing, a ratio that rounds to 0) is
 *    "nothing to pay": no charge, with `freeBooking` when the vehicle
 *    carries a 100% change (decision H);
 *  - `override`: ฿0 a waiver with its reason, unless the late time already
 *    prices at ฿0 (then "nothing to pay", as above: review of PR 150, N1);
 *    a lower amount a price change on the late lines, one ratio off what
 *    they come to before any carry. The amount is the lines' sum: before
 *    VAT where the shop adds VAT on top, as on New order (B1);
 *  - the most that can be typed (CR3b, Mark, 7 Dec 2026) is what the late
 *    time comes to with the BOOKING's own discount, ignoring any change
 *    staff made to this return's late charge before: a late day of ฿300 cut
 *    to ฿150 can go back up to ฿300, and a waived one can be set to ฿200.
 *    With nothing typed the earlier change is still carried (฿300 cut to
 *    ฿200, corrected to two days: ฿400), because the late charge's own
 *    lines are then the rental's change in force.
 */
async function priceLate(
  ctx: ChangeContext,
  group: RentalRow[],
  returnedAt: Date,
  override: LateOverride | null,
): Promise<LatePriced> {
  const main = group[0];
  if (override && (!Number.isInteger(override.amount) || override.amount < 0))
    return { ok: false, reason: "invalid_request" };
  const billed = group.filter((r) => new Date(r.ends_at).getTime() < returnedAt.getTime());
  // After a swap, the vehicle by laterProductFor() (issue 152).
  const later = await laterProductFor(ctx, main);
  const lines: LineRequest[] = billed.map((r, k) => ({
    id: String(group.indexOf(r)),
    productId: r === main ? later.productId : r.product_id,
    quantity: r.quantity,
    span: span(ctx, r.ends_at, returnedAt),
    lateReturn: { rentalStart: new Date(r.starts_at) },
    extraOf: k > 0 && billed[0] === main ? "0" : null,
  }));
  const ratios = billed[0] === main ? await laterRatiosFor(ctx, main.id, later, main.ends_at) : null;
  // The late lines record no `later_day_ratio` (issue 205, decision 2, Mark,
  // 14 Dec 2026), though their vehicle line is priced through laterDayOff():
  // nothing reads a late line's ratio (lastPeriodOf() reads only booked
  // periods here, `bookedTo`; nothing is extended or swapped after a return).
  const pricing = await readPricing(ctx, [
    ...lines.map((l) => l.productId),
    ...(ratios?.floor ? [ratios.floor.productId] : []),
  ]);
  const bare: QuoteInput = {
    ...quoteInputFor(pricing, lines),
    deposit: { shop: { mode: "none" } },
  };
  const plain = priced(bare);
  if (!plain.ok) return plain;

  // Decision B: the change in force on the order's charges that are not
  // void (as return_rental() reads it), else the last booked period's ratio.
  const open = await readStoredCharges(ctx.tenantId, ctx.orderId, ctx.db);
  const changed = await changedLines(ctx);
  const lineOf = (id: string) => {
    const k = group.findIndex((r) => r.id === id);
    return k < 0 ? "" : String(k);
  };
  const carry = changesToCarry(changed, open.map((c) => c.id), lineOf);
  carry.delete("");
  // The same with this return's late charge and the differences beside it
  // left out: the booking's own change, for the most that can be typed.
  const ofReturn = returnCharges(open, main);
  const lateIds = new Set([...ofReturn.beside.map((c) => c.id), main.return_charge_id ?? ""]);
  const own = changesToCarry(changed, open.map((c) => c.id).filter((id) => !lateIds.has(id)), lineOf);
  own.delete("");
  const sameCarry =
    own.size === carry.size &&
    [...own].every(([k, r]) => carry.get(k)?.num === r.num && carry.get(k)?.den === r.den);
  // The late lines with a carry on them: its changes per line, else the
  // vehicle's last booked period's ratio.
  // After a manual swap, the floor's day (issue 152): the vehicle's late
  // line on the product priced before that swap.
  let floor: { price: LaterDayPrice; last: PeriodAmounts | null } | null = null;
  if (ratios?.floor && plain.lines[0]?.id === "0") {
    const noSwap = priced({
      ...quoteInputFor(pricing, [{ ...lines[0], productId: ratios.floor.productId }]),
      deposit: { shop: { mode: "none" } },
    });
    if (!noSwap.ok) return noSwap;
    floor = { price: dayPrice(noSwap.lines[0]), last: ratios.floor.last };
  }
  const carriedBy = async (changes: Map<string, Ratio>) => {
    let input = bare;
    if (!changes.has("0") && plain.lines[0]?.id === "0") {
      const lastRatio = ratios?.last ?? null;
      if (lastRatio) {
        const off = laterDayOff(dayPrice(plain.lines[0]), lastRatio, floor);
        if (off > ZERO)
          input = {
            ...input,
            discounts: [{ id: "keep_last_discount", source: "staff", lines: ["0"], amount: off }],
          };
      }
    }
    const kept = carryOnto(input, changes);
    const quoted = priced(kept.input);
    if (!quoted.ok) return quoted;
    return {
      ok: true as const,
      kept,
      total: quoted.lines.reduce((sum, l) => sum + l.amount, ZERO),
      vehicle: quoted.lines.find((l) => l.id === "0")?.amount ?? null,
    };
  };
  const carried = await carriedBy(carry);
  if (!carried.ok) return carried;
  const kept = carried.kept;
  const computed = carried.total;
  let ceiling = computed;
  if (!sameCarry) {
    const most = await carriedBy(own);
    if (!most.ok) return most;
    ceiling = most.total;
  }
  // The vehicle line's hourly part-day, for the dialog's words (CR4).
  const vehicleBasis = plain.lines.find((l) => l.id === "0")?.unit.basis;
  const partDay =
    vehicleBasis?.kind === "late_return" && vehicleBasis.hours !== null
      ? vehicleBasis.hours
      : null;
  const shown = {
    beforeTax: Number(computed),
    taxAdded: pricing.settings?.tax_inclusive === false,
    max: Number(ceiling),
    hours: partDay
      ? {
          hours: partDay.hours,
          hourly: Number(partDay.hourly),
          capped: partDay.capped,
          dayPrice: Number(partDay.dayPrice),
        }
      : null,
  };

  // The discount the vehicle's late line carries, for the dialog's words
  // (issue 163): the change in force (carry), else the last booked period's
  // ratio, as carriedBy() took it. Not when a manual swap's floor moved the
  // day's price (the percent would not be what came off). Words only.
  let discountBp: number | null = null;
  if (plain.lines[0]?.id === "0" && carried.vehicle !== null) {
    discountBp = lateDiscountBp({
      inForce: carry.get("0") ?? null,
      last: ratios?.last ?? null,
      day: dayPrice(plain.lines[0]),
      floor,
      lineOff: plain.lines[0].amount - carried.vehicle,
    });
  }

  // Nothing to pay already (a few hours billed nothing, a carried ratio
  // that rounds to 0, a free booking): no_late_charge whatever staff typed.
  if (computed === ZERO) {
    const ratio = carry.get("0");
    return {
      ok: true,
      charge: null,
      amount: 0,
      freeBooking: ratio !== undefined && ratio.num === ratio.den,
      waive: null,
      discountBp: null,
      ...shown,
    };
  }
  if (override?.amount === 0) {
    const waive = override.reason.trim();
    if (!waive) return { ok: false, reason: "waive_reason_needed" };
    return { ok: true, charge: null, amount: 0, freeBooking: false, waive, discountBp: null, ...shown };
  }
  if (override && BigInt(override.amount) !== computed) {
    const asked = BigInt(override.amount);
    if (asked > ceiling) return { ok: false, reason: "price_too_high" };
    // One ratio off the late lines' price before any carry, spread so the
    // lines add up to exactly the amount typed (as New order spreads one).
    // Below 0 between the list and a carried price above it.
    const bases = plain.lines.map((l) => l.amount);
    const base = bases.reduce((sum, b) => sum + b, ZERO);
    if (asked === base) {
      // Back up to the late time's price with nothing off (the booking has
      // no discount to carry): the lines as they are priced, no change on
      // them. An earlier change to the late charge is dropped, which the
      // database takes from a member who may change a price.
      const charge = lateChargeOf(
        snapshotQuote(bare, snapshotContextFor(pricing, lines, { pricedAt: ctx.now })),
        (id) => Number(id),
      );
      return { ok: true, charge, amount: Number(charge.total), freeBooking: false, waive: null, discountBp: null, ...shown };
    }
    const offs = spreadPriceChange(bases, base - asked);
    const changed: QuoteInput = {
      ...bare,
      discounts: plain.lines.flatMap((l, i) =>
        offs[i] !== ZERO
          ? [{ id: `price_change_${l.id}`, source: "staff" as const, lines: [l.id], amount: offs[i] }]
          : [],
      ),
    };
    const q = priced(changed);
    if (!q.ok) return q;
    if (q.lines.reduce((sum, l) => sum + l.amount, ZERO) !== asked)
      return { ok: false, reason: "invalid_request" };
    const charge = lateChargeOf(
      snapshotQuote(changed, snapshotContextFor(pricing, lines, { pricedAt: ctx.now })),
      (id) => Number(id),
    );
    const reason = override.reason.trim();
    for (const line of charge.lines as Record<string, unknown>[]) {
      if (line.kind !== "period" && line.kind !== "extra") continue;
      line.price_changed = true;
      line.price_change_num = (base - asked).toString();
      line.price_change_den = base.toString();
      if (reason) line.override_reason = reason;
    }
    return { ok: true, charge, amount: Number(charge.total), freeBooking: false, waive: null, discountBp: null, ...shown };
  }

  const charge = lateChargeOf(
    snapshotQuote(kept.input, snapshotContextFor(pricing, lines, { pricedAt: ctx.now })),
    (id) => Number(id),
  );
  markCarried(charge.lines as Record<string, unknown>[], kept.offs);
  return { ok: true, charge, amount: Number(charge.total), freeBooking: false, waive: null, discountBp, ...shown };
}

/**
 * The late charge of a return at `returnedAt` (§6.3): the rental named and
 * its extras that are out, priced by priceLate(). Null when not late (by
 * the order's grace).
 */
export async function lateChargeFor(
  ctx: ChangeContext,
  rentalId: string,
  returnedAt: Date,
  override: LateOverride | null = null,
): Promise<
  | Built<{ preview: LatePreview; charge: RentalChargeRequest | null; waive: string | null }>
  | BuildRefused
> {
  const group = withExtras(ctx, rentalId, isOut(ctx));
  const main = group[0];
  if (!main) return { ok: false, reason: "not_found" };
  const grace = ctx.rules.graceMinutes;
  const late = isLate(new Date(main.ends_at), returnedAt, grace);
  const preview: LatePreview = {
    late,
    lateFrom: lateFrom(new Date(main.ends_at), grace).toISOString(),
    amount: null,
  };
  if (!late) return { ok: true, preview, charge: null, waive: null };
  const built = await priceLate(ctx, group, returnedAt, override);
  if (!built.ok) return built;
  preview.amount = built.waive ? 0 : built.amount;
  if (built.freeBooking) preview.freeBooking = true;
  if (built.hours && !built.waive) preview.hours = built.hours;
  if (built.discountBp !== null) preview.discountBp = built.discountBp;
  if (built.taxAdded) {
    preview.taxAdded = true;
    preview.beforeTax = built.beforeTax;
  }
  return { ok: true, preview, charge: built.charge, waive: built.waive };
}

/**
 * return_rental()'s request as the Return dialog sends it: "now" (staff
 * kept the dialog's now) priced and recorded at `now`, the time the
 * preview priced at (P, from nowFor(); issue 234 R-B), or the time staff
 * picked with their reason; the late charge priced at that time
 * (returnRequest() says what goes in), or staff's own amount for it
 * (`override`). The action's Confirm (confirmReturn() in
 * lib/order-edit-confirm.ts) builds the same request from the same parts.
 */
export async function returnFor(
  ctx: ChangeContext,
  rentalId: string,
  asked: Date | "now",
  waiveReason: string | null,
  reason: string | null,
  now: Date = new Date(),
  override: LateOverride | null = null,
): Promise<
  | Built<{ preview: LatePreview; request: Record<string, unknown> }>
  | BuildRefused
> {
  const at = asked === "now" ? now : asked;
  const built = await lateChargeFor(ctx, rentalId, at, override);
  if (!built.ok) return built;
  return {
    ok: true,
    preview: built.preview,
    request: lateReturnRequest(built, asked === "now", at, now, waiveReason, reason),
  };
}


// ------------------------------------------------------------ extend

export type ExtensionPreview = {
  periods: { start: string; end: string; total: number }[];
  total: number;
};

/** A rental's period lines, in id order (lastPeriodOf() sorts them). */
export async function periodLines(ctx: ChangeContext, rentalId: string) {
  return keysetPages((after, size) =>
    byKey(
      ctx.db
        .from("order_lines")
        .select(
          "amount, quantity, season_total, list_price, price_change_num, price_change_den, period_start, period_end, charge_id, created_at, id, snapshot",
          { count: "exact" },
        )
        .eq("tenant_id", ctx.tenantId)
        .eq("order_id", ctx.orderId)
        .eq("rental_id", rentalId)
        .eq("kind", "period")
        .order("id")
        .limit(size),
      after,
    ),
  );
}

/** The last billed period of a rental: what "keep the last period's discount" carries. */
async function lastPeriodOf(
  ctx: ChangeContext,
  rentalId: string,
  options: {
    /**
     * The rental's booked end, for a late charge: only periods it booked
     * count, never a late charge's lines or a difference beside it (they
     * start at the booked end), so Edit return time takes the ratio from the
     * last booked period, as Return did.
     */
    bookedTo?: string;
    /**
     * Charges whose lines never count (issue 152): a no-charge swap's, whose
     * line holds the old bike's unused part, not a discount; for the floor
     * after a manual swap, that swap's too.
     */
    skip?: ReadonlySet<string>;
    /**
     * Manual swaps' charges (issue 152, after Fable's review of PR 173): a
     * line of theirs at ฿0 is a 0% ratio, so laterDayOff()'s floor applies;
     * a ฿0 line anywhere else carries nothing, as before.
     */
    zeroRatio?: ReadonlySet<string>;
    /** Read for a swap inside the booked period (laterDayRatioOf()'s `inPeriod`). */
    inPeriod?: boolean;
    /**
     * For a floor's own ratio (laterRatiosFor()): a line that recorded a
     * floor is read as before, charged ÷ (list + season) (Fable's fault 1).
     */
    recordedFloorAsLine?: boolean;
  } = {},
): Promise<
  | (PeriodAmounts & {
      chargeId: string;
      /** Present only on a line that recorded what it carried (issue 205). */
      recordedFloor?: LaterDayRatios["floor"];
    })
  | null
> {
  const { bookedTo, skip, zeroRatio, inPeriod, recordedFloorAsLine } = options;
  const lines = await periodLines(ctx, rentalId);
  // Latest first in a fixed order (lastBookedFirst(): after a swap, the
  // swap's line before the closed booked line it ends with).
  lines.sort(lastBookedFirst);
  const voided = new Set(
    ctx.read.charges.filter((c) => c.status === "void").map((c) => c.id),
  );
  // Not a line taken back whole by a later credit (on a charge written by
  // a later call than the line's: Fable's review of PR 136, issue 139; a
  // re-price beside a paid charge, a revert): the line written in its place is the last period
  // (review of PR 110: an extension after a dropped special price kept the
  // superseded line's discount).
  const credits = (await changedLines(ctx)).filter((l) => l.live && l.kind === "credit");
  const batchOf = await chargeBatches(ctx);
  const last = lines.find(
    (l) =>
      !voided.has(l.charge_id) &&
      !skip?.has(l.charge_id) &&
      (bookedTo === undefined ||
        (l.period_end !== null && Date.parse(l.period_end) <= Date.parse(bookedTo))) &&
      !isTakenBack({ ...l, rental_id: rentalId, charge_batch: batchOf(l.charge_id) }, credits),
  );
  if (!last) return null;
  // A line priced through laterDayOff() (an Extend, a Remainder swap with the
  // discount kept, a last-day swap's ฿0 line for one: issue 205, Mark, 13 and
  // 14 Dec 2026) recorded the ratio it carried and its floor: that, the same
  // ratio again, never its charged ÷ (list + season), which drifts once a
  // season and a discount meet on it. A recorded 0% with no floor carries
  // nothing (decision 1). No record, or one that can't be read: as before.
  const recorded = laterDayRatioOf(last.snapshot, { inPeriod });
  if (recorded && !(recordedFloorAsLine && recorded.floor))
    return recorded.last
      ? { ...recorded.last, chargeId: last.charge_id, recordedFloor: recorded.floor }
      : null;
  // Less the price staff typed for it, when it has one (one-order-page plan,
  // 14.9): whoever carries that price reads it as the change in force, never
  // from here; and after a swap to another model nothing carries it.
  const charged = chargedBeforeTyped(last);
  // The price after seasons and before any discount: the list price plus
  // the season adjustment (season_total is the adjustment, signed, not the
  // price after it).
  const before =
    last.list_price === null
      ? charged
      : BigInt(last.list_price) + BigInt(last.season_total ?? 0);
  // A swap on the last charged day (issue 174, Mark, 13 Dec 2026): its ฿0
  // line carries the ratio a swap one day earlier would have (swapFor()).
  const lastDay = charged === ZERO ? lastDayRatioOf(last.snapshot) : null;
  if (lastDay) return { ...lastDay, chargeId: last.charge_id };
  if (charged === ZERO && before > ZERO && zeroRatio?.has(last.charge_id))
    return { priceBeforeDiscount: before, charged, chargeId: last.charge_id };
  return charged > ZERO && before >= charged
    ? { priceBeforeDiscount: before, charged, chargeId: last.charge_id }
    : null;
}

/**
 * The ratio a last-day swap's ฿0 period line holds in its snapshot
 * (`last_day_ratio`, written by swapFor(), issue 174), or null: anything
 * else, or amounts that are not a ratio of at most 100%.
 */
function lastDayRatioOf(snapshot: unknown): PeriodAmounts | null {
  const kept = (snapshot as { last_day_ratio?: { price_before_discount?: unknown; charged?: unknown } } | null)
    ?.last_day_ratio;
  const int = (v: unknown) => (typeof v === "string" && /^[0-9]+$/.test(v) ? BigInt(v) : null);
  const before = int(kept?.price_before_discount);
  const charged = int(kept?.charged);
  if (before === null || charged === null || before <= ZERO || charged > before) return null;
  return { priceBeforeDiscount: before, charged };
}

/** One order line's snapshot (null when it has none). */
async function lineSnapshot(ctx: ChangeContext, lineId: string): Promise<unknown> {
  const found = await rows<{ snapshot: unknown }>(
    ctx.db
      .from("order_lines")
      .select("snapshot")
      .eq("tenant_id", ctx.tenantId)
      .eq("order_id", ctx.orderId)
      .eq("id", lineId),
  );
  return found[0]?.snapshot ?? null;
}

/**
 * The product a rental's added and late days are priced by, after its swaps
 * (issue 152, laterProductOf()): each swap from the rental's reservations
 * (a swap ends one at `swapped_at` and starts the next there, on the new
 * bike's product), with its swap charge's option; a swap with no charge
 * (the same price for the rest, decision 3) keeps the price.
 */
async function laterProductFor(ctx: ChangeContext, rental: RentalRow) {
  const reservations = await rows<{ product_id: string; starts_at: string; swapped_at: string | null }>(
    ctx.db
      .from("reservations")
      .select("product_id, starts_at, swapped_at")
      .eq("tenant_id", ctx.tenantId)
      .eq("rental_id", rental.id)
      .in("state", ["out", "returned"]),
  );
  const swapped = reservations
    .filter((r) => r.swapped_at !== null)
    .sort((a, b) => Date.parse(a.swapped_at!) - Date.parse(b.swapped_at!));
  if (swapped.length === 0) return laterProductOf(rental.product_id, []);
  const charges = await rows<{ id: string; status: string; snapshot: unknown }>(
    ctx.db
      .from("order_charges")
      .select("id, status, snapshot")
      .eq("tenant_id", ctx.tenantId)
      .eq("order_id", ctx.orderId)
      .eq("kind", "swap"),
  );
  // Each swap charge's own period line starts at the swap.
  const lines =
    charges.length === 0
      ? []
      : await rows<{ charge_id: string; period_start: string | null }>(
          ctx.db
            .from("order_lines")
            .select("charge_id, period_start")
            .eq("tenant_id", ctx.tenantId)
            .eq("order_id", ctx.orderId)
            .eq("rental_id", rental.id)
            .eq("kind", "period")
            .in(
              "charge_id",
              charges.map((c) => c.id),
            ),
        );
  const steps: SwapStep[] = [];
  for (const r of swapped) {
    const at = Date.parse(r.swapped_at!);
    const next = reservations.find((n) => Date.parse(n.starts_at) === at && n !== r);
    if (!next) continue;
    const ids = new Set(
      lines.filter((l) => l.period_start !== null && Date.parse(l.period_start) === at).map((l) => l.charge_id),
    );
    const found = charges
      .filter((c) => ids.has(c.id))
      .sort((a, b) => Number(a.status === "void") - Number(b.status === "void"))[0];
    const change = (found?.snapshot as { rental_change?: { option?: unknown } } | null)?.rental_change;
    const option = typeof change?.option === "string" ? (change.option as SwapOption) : null;
    steps.push({ from: r.product_id, to: next.product_id, option, chargeId: found?.id ?? null });
  }
  return laterProductOf(rental.product_id, steps);
}

/**
 * The ratios an added or late day of the vehicle carries (issue 152): the
 * last period's (lastPeriodOf(), a no-charge swap's line skipped), and after
 * a manual swap, the floor's: the product priced before that swap at the
 * ratio of the line before the swap's.
 */
async function laterRatiosFor(
  ctx: ChangeContext,
  rentalId: string,
  later: Awaited<ReturnType<typeof laterProductFor>>,
  bookedTo?: string,
  /** For a swap inside the booked period (Fable's fault 2): a recorded 0% is 0%. */
  inPeriod = false,
): Promise<{ last: (PeriodAmounts & { chargeId: string }) | null; floor: LaterDayRatios["floor"] }> {
  const last = await lastPeriodOf(ctx, rentalId, {
    bookedTo,
    skip: later.skip,
    zeroRatio: new Set(later.manual.keys()),
    inPeriod,
  });
  // A recorded line (issue 205) gives its floor as recorded, or none.
  if (last?.recordedFloor !== undefined) return { last, floor: last.recordedFloor };
  const before = last ? later.manual.get(last.chargeId) : undefined;
  if (!last || before === undefined) return { last, floor: null };
  // No zeroRatio here (issue 175): a manual swap's ฿0 line before this one
  // carries nothing for the floor, so the floor's day is the full price it
  // was swapped from, never ฿0 (A ฿300, −฿300 typed to B ฿500, ฿0 typed to C
  // ฿200: an added day is ฿200, not ฿0).
  // A line found here that recorded a floor (Fable's fault 1 on PR 213, Mark,
  // 14 Dec 2026: a floored Extend, then a second manual swap) is read as
  // before, charged ÷ (list + season), never its bare recorded ratio, which
  // would drop its floor (฿300 → ฿500 manual, Extend ฿300 a day at the ฿300
  // bike's floor, then manual to ฿200: an added day ฿200, not ฿0). No nested
  // floor is built. Where a season and a discount meet on that line its
  // ratio can still drift a little (accepted, Mark, 14 Dec 2026).
  const floorLast = await lastPeriodOf(ctx, rentalId, {
    bookedTo,
    skip: new Set([...later.skip, last.chargeId]),
    inPeriod,
    recordedFloorAsLine: true,
  });
  return { last, floor: { productId: before, last: floorLast } };
}

/** A priced vehicle line's day price before any discount (laterDayOff()). */
const dayPrice = (line: { listPrice: bigint; seasonPrice: bigint }): LaterDayPrice => ({
  list: line.listPrice,
  seasonPrice: line.seasonPrice,
});

/**
 * Puts what the vehicle's line carried through laterDayOff() in its snapshot
 * (`later_day_ratio`, issue 205): the vehicle's period line (rental 0), never
 * an extra's. Nothing when nothing was carried.
 */
function recordLaterDay(lines: Record<string, unknown>[], record: ReturnType<typeof laterDayRecord> | null): void {
  if (!record) return;
  for (const l of lines)
    if (l.kind === "period" && l.rental === 0)
      l.snapshot = { ...(l.snapshot as Record<string, unknown> | null), later_day_ratio: record };
}

/**
 * extend_rental's charges (§6.1): the rental and the extras that end with
 * it, from the old end to the new, one extension charge per month period
 * of the added time (a long rental's months from its own pickup), each due
 * at its start; the vehicle keeps the last period's discount (the staff
 * discount that brings it to carryDiscount() of its list price).
 */
export async function extensionFor(
  ctx: ChangeContext,
  rentalId: string,
  newEnd: Date,
): Promise<
  | Built<{
      preview: ExtensionPreview;
      request: { ends_at: string; was_ends_at: string; charges: RentalChargeRequest[] };
    }>
  | BuildRefused
> {
  const main = ctx.rentals.find((r) => r.id === rentalId);
  if (!main) return { ok: false, reason: "not_found" };
  const wasEnd = new Date(main.ends_at);
  if (newEnd.getTime() <= wasEnd.getTime())
    return { ok: false, reason: "not_later" };
  const live = (r: RentalRow) =>
    r.ends_at === main.ends_at &&
    ctx.reservations.some(
      (x) => x.rental_id === r.id && (x.state === "reserved" || x.state === "out"),
    );
  const group = withExtras(ctx, rentalId, live);
  // After a swap, the vehicle by laterProductFor() (issue 152).
  const later = await laterProductFor(ctx, main);
  const ratios = await laterRatiosFor(ctx, rentalId, later);
  const last = ratios.last;
  const productOf = (r: RentalRow) => (r === main ? later.productId : r.product_id);
  const pricing = await readPricing(ctx, [
    ...group.map(productOf),
    ...(ratios.floor ? [ratios.floor.productId] : []),
  ]);
  const periods = extensionPeriods({
    rentalStart: new Date(main.starts_at),
    wasEnd,
    newEnd,
    timeZone: ctx.timeZone,
    rules: ctx.rules,
  });
  // A staff price change on a rental it extends carries on, the same
  // percentage off the added time, without asking (Mark, 4 Dec 2026,
  // decision 2), in place of the last period's discount (which already
  // holds the change: it would be taken twice). The change in force is the
  // one on the order's charges that are not void, as extend_rental() reads
  // it.
  const open = await readStoredCharges(ctx.tenantId, ctx.orderId, ctx.db);
  const carry = changesToCarry(
    await changedLines(ctx),
    open.map((c) => c.id),
    (id) => {
      const k = group.findIndex((r) => r.id === id);
      return k < 0 ? "" : String(k);
    },
  );
  carry.delete("");
  const built: {
    snapshot: ReturnType<typeof snapshotQuote>;
    dueAt: string;
    offs: Map<string, bigint>;
    /** What the vehicle's line carried through laterDayOff() (issue 205). */
    record: ReturnType<typeof laterDayRecord> | null;
  }[] = [];
  const preview: ExtensionPreview = { periods: [], total: 0 };
  for (const p of periods) {
    const lines: LineRequest[] = group.map((r, k) => ({
      id: String(k),
      productId: productOf(r),
      quantity: r.quantity,
      span: span(ctx, p.start, p.end),
      rentalStart: new Date(r.starts_at),
      extraOf: k > 0 ? "0" : null,
    }));
    let input = quoteInputFor(pricing, lines);
    let record: ReturnType<typeof laterDayRecord> | null = null;
    if (last && !carry.has("0")) {
      const plain = priced(input);
      if (!plain.ok) return plain;
      record = laterDayRecord(last, ratios.floor);
      let floor: { price: LaterDayPrice; last: PeriodAmounts | null } | null = null;
      if (ratios.floor) {
        const noSwap = priced(
          quoteInputFor(pricing, [{ ...lines[0], productId: ratios.floor.productId }]),
        );
        if (!noSwap.ok) return noSwap;
        floor = { price: dayPrice(noSwap.lines[0]), last: ratios.floor.last };
      }
      const off = laterDayOff(dayPrice(plain.lines[0]), last, floor);
      if (off > ZERO) {
        const keep: Discount = {
          id: "keep_last_discount",
          source: "staff",
          lines: ["0"],
          amount: off,
        };
        input = { ...input, discounts: [keep] };
      }
    }
    const q = priced(input);
    if (!q.ok) return q;
    input = { ...input, deposit: { shop: { mode: "none" } } };
    const kept = carryOnto(input, carry);
    built.push({
      snapshot: snapshotQuote(
        kept.input,
        snapshotContextFor(pricing, lines, { pricedAt: ctx.now }),
      ),
      dueAt: p.start.toISOString(),
      offs: kept.offs,
      record,
    });
  }
  const charges = extensionChargesOf(built, (id) => Number(id));
  charges.forEach((c, i) => markCarried(c.lines as Record<string, unknown>[], built[i].offs));
  charges.forEach((c, i) => recordLaterDay(c.lines as Record<string, unknown>[], built[i].record));
  charges.forEach((c, i) => {
    preview.periods.push({
      start: periods[i].start.toISOString(),
      end: periods[i].end.toISOString(),
      total: Number(c.total),
    });
    preview.total += Number(c.total);
  });
  return {
    ok: true,
    preview,
    request: {
      ends_at: newEnd.toISOString(),
      was_ends_at: wasEnd.toISOString(),
      charges,
    },
  };
}

// ------------------------------------------------------------ billed lines

type BilledLine = {
  id: string;
  charge_id: string;
  rental_id: string | null;
  kind: string;
  product_id: string | null;
  product_type: string | null;
  period_start: string | null;
  period_end: string | null;
  closed_at: string | null;
  quantity: number;
  amount: number;
  season_total: number | null;
  list_price: number | null;
  price_change_num: number | null;
  price_change_den: number | null;
  tax_rate_bp: number | null;
  tax_inclusive: boolean | null;
};

/** These rentals' credit lines, void ones included (billedLines() leaves those out). */
export async function creditLines(ctx: ChangeContext, rentalIds: string[]) {
  return keysetPages((after, size) =>
    byKey(
      ctx.db
        .from("order_lines")
        .select("id, charge_id, rental_id, period_start, period_end, amount", { count: "exact" })
        .eq("tenant_id", ctx.tenantId)
        .eq("order_id", ctx.orderId)
        .in("rental_id", rentalIds)
        .eq("kind", "credit")
        .order("id")
        .limit(size),
      after,
    ),
  );
}

/**
 * These rentals' period and extra lines still billed (not closed, not on a
 * void charge, not taken back by a later credit), in time order:
 * period_start, then id (nulls last). Read by key, the lines come back in
 * id order, and ids are random: Return early sets its "used_charged"
 * credit against the first line's tax rate, the rental's first period
 * (Fable's read of PR 257), and lists its credit lines in this order.
 */
export async function billedLines(ctx: ChangeContext, rentalIds: string[]) {
  const voided = new Set(
    ctx.read.charges.filter((c) => c.status === "void").map((c) => c.id),
  );
  const found = (await keysetPages((after, size) =>
    byKey(
      ctx.db
        .from("order_lines")
        .select(
          "id, charge_id, rental_id, kind, product_id, product_type, period_start, period_end, closed_at, quantity, amount, season_total, list_price, price_change_num, price_change_den, tax_rate_bp, tax_inclusive",
          { count: "exact" },
        )
        .eq("tenant_id", ctx.tenantId)
        .eq("order_id", ctx.orderId)
        .in("rental_id", rentalIds)
        .in("kind", ["period", "extra"])
        .is("closed_at", null)
        .order("id")
        .limit(size),
      after,
    ),
  )) as BilledLine[];
  // A line a later credit line took back whole (on a charge written by a
  // later call than the line's: Fable's review of PR 136, issue 139; a
  // re-price beside a paid charge, a revert) is billed no more: the line
  // written in its place is (review of PR 110: Return early credited both).
  // swap_rental_unit() picks the billed period by the same rule
  // (platform_private.line_taken_back(), issue 138).
  const credits = await creditLines(ctx, rentalIds);
  const batchOf = await chargeBatches(ctx);
  const live = credits
    .filter((c) => !voided.has(c.charge_id))
    .map((c) => ({ ...c, charge_batch: batchOf(c.charge_id) }));
  const standing = found.filter(
    (l) => !voided.has(l.charge_id) && !isTakenBack({ ...l, charge_batch: batchOf(l.charge_id) }, live),
  );
  // The swap closed the bike's line it fell in. A re-price since may have
  // written that line again (the booking's coupon and VAT are worked out
  // over every bike on the charge), and only the database closes a line: so
  // a line that starts before the rental's last swap is billed no more
  // either. What was left of it is on the swap's own charge.
  const swaps = new Set(ctx.read.charges.filter((c) => c.kind === "swap").map((c) => c.id));
  const swappedAt = (l: BilledLine) =>
    Math.max(
      ...standing
        .filter((s) => s.kind === "period" && s.rental_id === l.rental_id && swaps.has(s.charge_id) && s.period_start !== null)
        .map((s) => Date.parse(s.period_start!)),
    );
  return standing
    .filter((l) => l.kind !== "period" || l.period_start === null || Date.parse(l.period_start) >= swappedAt(l))
    .sort((a, b) => compareKey(a.period_start, b.period_start) || compareKey(a.id, b.id));
}

// ------------------------------------------------------------ return early

export type EarlyPreview = {
  /** The credit (the unused part), minor units, 0 or more. */
  credit: number;
  leftover: LeftoverChoice;
  options: LeftoverChoice[];
  /** The rental's special price, when it has a staff price change (decision 2). */
  special?: SpecialPrice;
  /** With a special price: what the choice adds for the days used (minor units, signed). */
  difference?: number;
};

/**
 * return_early()'s charge (§6.3): each billed period of the rental and its
 * extras that are out, left unused by a return at `at`, credited: a period
 * the return falls in for its unused part (earlyReturn(): charged × the
 * unused share of each day's real price, list + season: issue 220), a
 * period that starts after it whole.
 */
export async function earlyReturnFor(
  ctx: ChangeContext,
  rentalId: string,
  at: Date,
  leftover: LeftoverChoice,
  /** For a rental with a staff price change (decision 2); none: defaultChoice(). */
  asked?: PriceChoice,
): Promise<
  | Built<{
      preview: Omit<EarlyPreview, "options">;
      request: {
        returned_at: string;
        charge: RentalChargeRequest;
        price_change?: "keep" | "recalculate" | "new";
        charges?: RentalChargeRequest[];
      };
    }>
  | BuildRefused
> {
  const group = withExtras(ctx, rentalId, isOut(ctx));
  const main = group[0];
  if (!main) return { ok: false, reason: "not_found" };
  if (at.getTime() >= new Date(main.ends_at).getTime())
    return { ok: false, reason: "not_early" };
  const lines = (await billedLines(ctx, group.map((r) => r.id))).filter(
    (l) =>
      l.period_end !== null &&
      l.period_start !== null &&
      new Date(l.period_end).getTime() > at.getTime() &&
      l.amount > 0,
  );
  const pricing = await readPricing(
    ctx,
    lines.flatMap((l) => (l.product_id ? [l.product_id] : [])),
  );
  const byProduct = new Map(pricing.products.map((p) => [p.product_id, p]));
  const credits = [];
  for (const l of lines) {
    const index = group.findIndex((r) => r.id === l.rental_id);
    const rental = group[index];
    const start = new Date(l.period_start!);
    const end = new Date(l.period_end!);
    let amount = BigInt(l.amount);
    if (start.getTime() < at.getTime()) {
      const pricingRow = pricingOf(byProduct.get(l.product_id ?? ""));
      if (!pricingRow) continue;
      // The old product's seasons on today's rules (issue 220). When they
      // can't be priced the return still goes ahead, at today's list-only
      // split (Mark, 14 Dec 2026, decision 3): only a code is logged.
      const seasons = earlyReturnSeasons(
        oldSeasonsOver(ctx, pricing, l.product_id!, new Date(rental.starts_at), { start, at, end }),
      );
      amount = earlyReturn(
        {
          rentalStart: new Date(rental.starts_at),
          start,
          end,
          at,
          timeZone: ctx.timeZone,
          rules: ctx.rules,
          pricing: pricingRow,
          priceBeforeDiscount: BigInt(l.amount),
          charged: BigInt(l.amount),
        },
        leftover,
        seasons,
      ).unusedCharged;
    }
    if (amount <= ZERO) continue;
    credits.push({
      rental: index,
      product_id: l.product_id!,
      product_type: l.product_type ?? rental.product_type,
      period_start: (start.getTime() < at.getTime() ? at : start).toISOString(),
      period_end: end.toISOString(),
      amount,
      taxRateBp: l.tax_rate_bp,
    });
  }
  const charge = earlyReturnChargeOf({
    pricedAt: ctx.now.toISOString(),
    taxInclusive: pricing.settings?.tax_inclusive ?? true,
    leftover,
    credits,
    // The order's own rules (orders.charge_rules), as store_charges() checks them (issue 252).
    chargeRules: storedRules(ctx.rules),
    inputs: {
      returned_at: at.toISOString(),
      credits: credits.map((c) => ({
        rental: c.rental,
        period_start: c.period_start,
        period_end: c.period_end,
        amount: c.amount.toString(),
      })),
    },
  });
  const credit = credits.reduce((s, c) => s + c.amount, ZERO);
  const request: {
    returned_at: string;
    charge: RentalChargeRequest;
    price_change?: "keep" | "recalculate" | "new";
    charges?: RentalChargeRequest[];
  } = { returned_at: at.toISOString(), charge };
  const preview: Omit<EarlyPreview, "options"> = { credit: Number(credit), leftover };

  // A special price (a staff price change) is conditional on the rental
  // staying long (Mark, 4 Dec 2026, decision 2). Returned early, staff
  // choose for the days used: "keep" the same percentage off (the credit
  // above, as before), "recalculate" at the standard price (the default; for
  // a price above the list "keep" is, one-order-page plan, 14.3 row 20),
  // or a new price. The last two are one difference charge: what was
  // charged for the days used taken back (credits) and the days used billed
  // again, at list (marked dropped) or at the new price (a new change).
  const open = await readStoredCharges(ctx.tenantId, ctx.orderId, ctx.db);
  const carry = changesToCarry(await changedLines(ctx), open.map((c) => c.id), (id) =>
    id === main.id ? "0" : "",
  );
  const ratio = carry.get("0");
  if (!ratio) return { ok: true, preview, request };
  const choice = asked ?? defaultChoice(ratio);
  const billed = (await billedLines(ctx, [main.id])).filter((l) => l.kind === "period" && l.amount > 0);
  const charged = billed.reduce((sum, l) => sum + BigInt(l.amount), ZERO);
  // Handed over early and back before the booked start: no day was used, so
  // there is nothing to price again, and nothing to choose.
  if (at.getTime() <= new Date(main.starts_at).getTime()) {
    request.price_change = "keep";
    return { ok: true, preview, request };
  }
  const usedCharged =
    charged - credits.filter((c) => c.rental === 0).reduce((sum, c) => sum + c.amount, ZERO);
  preview.special = {
    rentalId: main.id,
    amount: Number(charged),
    days: rentalDays(new Date(main.starts_at), new Date(main.ends_at), {
      timeZone: ctx.timeZone,
      rules: ctx.rules,
    }),
    percentBp: basisPoints(ratio.num, ratio.den),
  };
  if (choice === "keep") {
    request.price_change = "keep";
    preview.difference = 0;
    return { ok: true, preview, request };
  }
  // The days used at list, from the rental's start to the return (a
  // rental of its own: its first period, not a continuation).
  const usedLine: LineRequest = {
    id: "0",
    productId: main.product_id,
    quantity: main.quantity,
    span: span(ctx, new Date(main.starts_at), at),
  };
  const usedPricing = await readPricing(ctx, [main.product_id]);
  let usedInput: QuoteInput = {
    ...quoteInputFor(usedPricing, [usedLine]),
    deposit: { shop: { mode: "none" as const } },
  };
  const atList = priced(usedInput);
  if (!atList.ok) return atList;
  const list = atList.lines[0].amount;
  let ratioNew: { num: bigint; den: bigint } | null = null;
  if (choice !== "recalculate") {
    const asked = BigInt(choice.amount);
    if (asked < ZERO) return { ok: false, reason: "invalid_request" };
    if (asked > list * (MOST_ADDED + BigInt(1))) return { ok: false, reason: "price_over_limit" };
    if (asked !== list) {
      ratioNew = { num: list - asked, den: list };
      usedInput = {
        ...usedInput,
        discounts: [{ id: "price_change_0", source: "staff", lines: ["0"], amount: list - asked }],
      };
    }
  }
  const newUsed = choice === "recalculate" ? list : BigInt(choice.amount);
  const difference = newUsed - usedCharged;
  preview.difference = Number(difference);
  if (difference === ZERO) {
    // Nothing to bill or give back: the special price stands for the days used.
    request.price_change = "keep";
    return { ok: true, preview, request };
  }
  // What was charged for the days used, taken back: as a credit inside the
  // quote up to the new price, the rest a credit line beside it.
  const taxRateBp = billed[0]?.tax_rate_bp ?? null;
  const applied = usedCharged < newUsed ? usedCharged : newUsed;
  const withCredit: QuoteInput =
    applied > ZERO
      ? { ...usedInput, credits: [{ id: "used_charged", amount: applied, taxRateBp }] }
      : usedInput;
  const q = priced(withCredit);
  if (!q.ok) return q;
  const diff = swapChargeOf(
    snapshotQuote(withCredit, snapshotContextFor(usedPricing, [usedLine], { pricedAt: ctx.now })),
    () => 0,
    {
      rental: 0,
      product_id: main.product_id,
      product_type: main.product_type,
      period_start: main.starts_at,
      period_end: at.toISOString(),
    },
    { option: "manual", leftover: "credit" },
    { amount: usedCharged - applied, taxRateBp },
  );
  const diffLines = diff.lines as Record<string, unknown>[];
  for (const line of diffLines) {
    if (line.kind !== "period") continue;
    if (choice === "recalculate") line.price_change_dropped = true;
    else if (ratioNew) {
      line.price_changed = true;
      line.price_change_num = ratioNew.num.toString();
      line.price_change_den = ratioNew.den.toString();
      if (choice.reason.trim()) line.override_reason = choice.reason.trim();
    } else line.price_change_dropped = true;
  }
  request.price_change = choice === "recalculate" || !ratioNew ? "recalculate" : "new";
  request.charges = [
    {
      ...diff,
      kind: "difference",
      snapshot: { ...(diff.snapshot as Record<string, unknown>), price_change: request.price_change },
    } as unknown as RentalChargeRequest,
  ];
  return { ok: true, preview, request };
}

// ------------------------------------------------------------ edit return time

export type EditReturnPreview = LatePreview & {
  /** The change against what the return's late charges come to now. */
  difference: number | null;
};

/**
 * edit_return_time()'s request (§6.3): the new late charge priced by
 * priceLate() at the new time (the order's rules, the carry, a free
 * booking), or a waiver, or no_late_charge when the late time prices at 0;
 * and when the return's late charge holds money (or a difference was stored
 * beside it before) the difference against what it comes to now
 * (lateDifferenceOf: every charge of that return, paid or not). A waiver
 * there (the late charges netted to 0 with money on them) carries the
 * waiver's keys on the difference (decision E). `override`: staff's own
 * amount, as on Return.
 */
export async function editReturnFor(
  ctx: ChangeContext,
  rentalId: string,
  returnedAt: Date,
  reason: string,
  waiveReason: string | null,
  override: LateOverride | null = null,
): Promise<
  | Built<{ preview: EditReturnPreview; request: Record<string, unknown> }>
  | BuildRefused
> {
  const main = ctx.rentals.find((r) => r.id === rentalId);
  if (!main || !main.returned_at) return { ok: false, reason: "not_returned" };
  const group = returnedGroup(ctx, main);
  const grace = ctx.rules.graceMinutes;
  const late = isLate(new Date(main.ends_at), returnedAt, grace);
  let charge: RentalChargeRequest | null = null;
  let waive = waiveReason?.trim() || null;
  let freeBooking = false;
  let beforeTax: number | null = null;
  let hours: LatePreview["hours"] | null = null;
  if (late && !waive) {
    const built = await priceLate(ctx, group, returnedAt, override);
    if (!built.ok) return built;
    charge = built.charge;
    waive = built.waive;
    freeBooking = built.freeBooking;
    if (built.taxAdded) beforeTax = built.beforeTax;
    if (!built.waive) hours = built.hours;
  }
  // Late with the late time priced at 0 (a few hours booked are billed a
  // whole day, a carried ratio that rounds to 0): no_late_charge, never a 0
  // charge or a waiver, as the Return dialog sends it (returnRequest();
  // Mark, 4 Dec 2026, migration 20261208000100). Against a late charge
  // with money it is a new late amount of 0: the difference below credits
  // what that charge holds.
  const free = late && !waive && charge === null;
  const request: Record<string, unknown> = {
    returned_at: returnedAt.toISOString(),
    was_returned_at: main.returned_at,
    reason,
  };
  if (charge) request.late_charge = charge;
  if (late && waive) request.waive_reason = waive;
  if (free) request.no_late_charge = true;
  if (free && freeBooking) request.free_booking = true;

  // The return's charges: its late charge and the differences beside it.
  const stored = await readStoredCharges(ctx.tenantId, ctx.orderId, ctx.db);
  const beside = differenceBeside(ctx, main, group, stored, charge, late ? waive : null);
  if (!beside.ok) return beside;
  let difference: number | null = null;
  if (beside.sent) {
    request.difference = beside.sent;
    difference = Number(beside.sent.total);
  }
  return {
    ok: true,
    preview: {
      late,
      lateFrom: lateFrom(new Date(main.ends_at), grace).toISOString(),
      amount: charge ? Number(charge.total) : late ? 0 : null,
      ...(free && freeBooking ? { freeBooking: true } : {}),
      ...(beforeTax !== null ? { taxAdded: true, beforeTax } : {}),
      ...(hours ? { hours } : {}),
      difference,
    },
    request,
  };
}

/**
 * A returned rental and the rentals returned with it (its extras), in the
 * order the database numbers them: exactly edit_return()'s `v_rentals`,
 * the rentals of the same return (`return_id`), the one named first, then
 * by position, then id. The late charge's lines AND the lines a difference
 * takes back carry an index into this group, never the rental's place on
 * the whole order (review of PR 160: a bike that is not first on its order).
 */
function returnedGroup(ctx: ChangeContext, main: RentalRow): RentalRow[] {
  if (main.return_id === null) return [main];
  const others = ctx.rentals
    .filter((r) => r.id !== main.id && r.return_id === main.return_id)
    .sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return [main, ...others];
}

/** A stored line of the return's charges names a rental that is not of that return. */
class OutsideReturn extends Error {}

/**
 * The difference a returned rental's new late charge needs beside the old
 * one: when the return's late charge holds money (or a difference was
 * stored beside it before), the new late charge (null: none) less what the
 * return's late charges come to now (lateDifferenceOf: every charge of that
 * return, paid or not). Null when there is no money, or nothing changes.
 * `waive`: the waiver's reason; a waiver that takes the late charges to 0
 * with money on the late charge puts the waiver's keys on the difference
 * (store_charges(), CR2; decision E).
 */
function differenceBeside(
  ctx: ChangeContext,
  main: RentalRow,
  group: readonly RentalRow[],
  stored: Awaited<ReturnType<typeof readStoredCharges>>,
  charge: RentalChargeRequest | null,
  waive: string | null,
): Built<{ sent: NonNullable<ReturnType<typeof lateDifferenceOf>> | null }> | BuildRefused {
  const { returnCharge, beside } = returnCharges(stored, main);
  const withMoney =
    main.late_charged !== null ||
    (returnCharge !== undefined && BigInt(returnCharge.allocated) !== ZERO);
  if (!withMoney || !returnCharge) return { ok: true, sent: null };
  const current: StoredCharge[] = [returnCharge, ...beside];
  // The lines taken back are numbered by the return's own rentals (`group`,
  // the database's v_rentals), as the new late lines are. A stored line on
  // a rental outside that return can't be sent: refused, never index -1.
  const indexOf = (id: string) => {
    const index = group.findIndex((r) => r.id === id);
    if (index < 0) throw new OutsideReturn(id);
    return index;
  };
  let sent: ReturnType<typeof lateDifferenceOf>;
  try {
    sent = lateDifferenceOf(current, charge, indexOf, ctx.now.toISOString(), storedRules(ctx.rules));
  } catch (e) {
    if (e instanceof OutsideReturn) return { ok: false, reason: "invalid_request" };
    throw e;
  }
  if (!sent || BigInt(sent.total) === ZERO) return { ok: true, sent: null };
  if (waive && BigInt(returnCharge.total) > ZERO)
    sent.snapshot = { ...(sent.snapshot as Record<string, unknown>), waived: true, reason: waive };
  return { ok: true, sent };
}

// ------------------------------------------------------------ change the late charge

export type LateChangePreview = {
  /** What the return's late charges come to now (with VAT). */
  current: number;
  /** The most that can be typed: before VAT where the shop adds VAT on top. */
  max: number;
  /** What the amount typed comes to (with VAT); null with nothing typed. */
  amount: number | null;
  /** The difference stored beside a late charge with money on it. */
  difference: number | null;
  /** The shop adds VAT on top: the amount typed is before VAT. */
  taxAdded?: boolean;
};

/**
 * change_late_charge()'s request (charge rules CR3b, issue 151; plan
 * §7.4): the price of a returned rental's late charge changed at the SAME
 * return time. `change`: staff's amount and reason, or null for what the
 * dialog shows before anything is typed.
 *  - the late lines are priced again at the recorded time by priceLate():
 *    ฿0 is a waiver with its reason; any other amount up to `max` (what
 *    the late time comes to with the booking's own discount, whatever the
 *    late charge was changed to before) is the charge with nothing typed, a
 *    price change on the late lines, or the lines at their full price;
 *  - no money on the late charge: the request carries the new charge and
 *    the database voids the old one. With money: the difference beside it
 *    too (differenceBeside()), with the waiver's keys on a ฿0;
 *  - `was_returned_at` and `was_amount` say what this was built on, so a
 *    second change made meanwhile answers try_again.
 * Refused here, in words: a rental not returned, an early return, a return
 * that is not late, one whose late time prices at ฿0 (nothing to change),
 * and the amount it already is.
 */
export async function changeLateFor(
  ctx: ChangeContext,
  rentalId: string,
  change: LateOverride | null,
): Promise<
  | Built<{ preview: LateChangePreview; request: Record<string, unknown> | null }>
  | BuildRefused
> {
  const main = ctx.rentals.find((r) => r.id === rentalId);
  if (!main || !main.returned_at) return { ok: false, reason: "not_returned" };
  if (ctx.read.charges.some((c) => c.id === main.return_charge_id && c.kind === "early_return"))
    return { ok: false, reason: "early_return" };
  const returnedAt = new Date(main.returned_at);
  if (!isLate(new Date(main.ends_at), returnedAt, ctx.rules.graceMinutes))
    return { ok: false, reason: "not_late" };
  const group = returnedGroup(ctx, main);
  const stored = await readStoredCharges(ctx.tenantId, ctx.orderId, ctx.db);
  const { returnCharge } = returnCharges(stored, main);
  // As the database reads it: late_charged once a difference was stored,
  // else the return's charge when it is not void.
  const current = main.late_charged ?? (returnCharge ? Number(returnCharge.total) : 0);
  const priced = await priceLate(ctx, group, returnedAt, null);
  if (!priced.ok) return priced;
  if (priced.max === 0) return { ok: false, reason: "no_late_charge_to_change" };
  const preview: LateChangePreview = {
    current,
    max: priced.max,
    amount: null,
    difference: null,
    ...(priced.taxAdded ? { taxAdded: true } : {}),
  };
  if (!change) return { ok: true, preview, request: null };

  const built = await priceLate(ctx, group, returnedAt, change);
  if (!built.ok) return built;
  // A late time that prices at 0 with what is carried now, with an amount
  // typed: nothing this builder can send (priceLate() answers "nothing to
  // pay" whatever was typed).
  if (!built.charge && !built.waive) return { ok: false, reason: "no_late_charge_to_change" };
  const next = built.waive ? 0 : built.amount;
  if (next === current) return { ok: false, reason: "unchanged" };
  const request: Record<string, unknown> = {
    was_returned_at: main.returned_at,
    was_amount: current,
  };
  const why = change.reason.trim();
  if (why) request.reason = why;
  if (built.charge) request.late_charge = built.charge;
  if (built.waive) request.waive_reason = built.waive;
  const beside = differenceBeside(ctx, main, group, stored, built.charge, built.waive);
  if (!beside.ok) return beside;
  const sent = beside.sent;
  if (sent) request.difference = sent;
  return {
    ok: true,
    preview: { ...preview, amount: next, difference: sent ? Number(sent.total) : null },
    request,
  };
}

// ------------------------------------------------------------ the deposit rule

/**
 * The deposit's four numbers as the order's read gives them (the deposit
 * rule, plan section 13). Null on a read from before its migration: then no
 * window says a deposit sentence and no change sends a deposit.
 */
export function depositNumbersOf(
  read: ChangeContext["read"],
): DepositState | null {
  return depositStateOf(read.deposits);
}

/**
 * A vehicle's own deposit under the shop's setting "Per vehicle": its own,
 * else the shop's amount for a vehicle with none. 0 under every other
 * setting: there no bike has a deposit of its own.
 */
export function ownDeposit(pricing: PricingInputs, productId: string): number {
  const shop = depositOf(pricing.settings);
  if (shop.mode !== "per_product") return 0;
  const row = pricing.products.find((p) => p.product_id === productId);
  return Number(row?.deposit ?? shop.amount ?? 0);
}

/** What the swap window says about the deposit, and the number the swap sends with it. */
export type SwapDeposit = DepositAfter & {
  /** swap_rental_unit()'s "deposit_more": added to what the rental asked. */
  more: number;
};

/** The deposit after a change from `oldProduct` to `newProduct` on this rental. */
function swapDepositFor(
  ctx: ChangeContext,
  pricing: PricingInputs,
  rentalId: string,
  oldProduct: string,
  newProduct: string,
): SwapDeposit | null {
  const numbers = depositNumbersOf(ctx.read);
  if (!numbers) return null;
  const rentalAsks = numbers.asks[rentalId] ?? 0;
  const more = swapDepositMore({
    mode: numbers.mode,
    perVehicle: depositOf(pricing.settings).mode === "per_product",
    difference: ownDeposit(pricing, newProduct) - ownDeposit(pricing, oldProduct),
    rentalAsks,
  });
  const asks = { ...numbers.asks, [rentalId]: rentalAsks + more };
  return { ...depositAfter(numbers, { asks }), more };
}

// ------------------------------------------------------------ swap

export type SwapUnit = {
  unitId: string;
  plate: string | null;
  productId: string;
  productName: string;
  /** The new bike's deposit less the old one's: shown, never moved (§6.2). */
  depositDifference: number;
};

export type SwapPreview = {
  options: SwapOption[];
  option: SwapOption;
  leftoverOptions: LeftoverChoice[];
  leftover: LeftoverChoice;
  /** The old period's unused part, credited whether paid or not. */
  unusedCredit: number;
  /** The new bike's period from the swap to the period's end. */
  newCharged: number;
  /** The swap charge (below 0 for a cheaper bike's rest). */
  total: number;
  /** The later months re-issued for the new bike (a long rental). */
  laterMonths: number;
  /**
   * What those later months add or take off, signed (issue 301, Mark, 17
   * Dec 2026, Q2): the dialog shows it beside the swap charge, with their
   * sum as the Total, and Confirm checks it (Q3). 0 with no later month.
   */
  laterTotal: number;
  depositDifference: number;
  /**
   * The deposit after the change (the deposit rule): what the window says,
   * and `more`, which goes to the database with the swap. Null on a
   * database from before the rule.
   */
  deposit: SwapDeposit | null;
  /**
   * The new bike costs what the old one does for the rest of the rental:
   * only the vehicle changes, every charge stays as it is (Mark, 4 Dec 2026,
   * decision 3).
   */
  samePrice?: boolean;
  /**
   * A swap to another product on the last charged day, nothing left to
   * charge (issue 174, Mark, 11 and 13 Dec 2026): ฿0 now, `options` without
   * "manual", `option` the one priced (a "manual" sent becomes "remainder").
   */
  lastChargedDay?: true;
  /**
   * With `lastChargedDay`: what a later day of the vehicle (one added by
   * Extend, or a day late) costs under each option offered.
   */
  laterDays?: { option: SwapOption; day: number }[];
  /** The price staff typed for the old bike, which ends with it (another model). */
  typedPriceDropped?: TypedPriceDropped;
};

/** One side of TypedPriceDropped: the price for a day (month...), or null when it can't be told so. */
type SwapSidePrice = { name: string; price: { each: number; per: PricePer } | null };

/**
 * A price staff typed for the old bike, not carried by a swap to another
 * model (one-order-page plan, 14.9): what the line came to for a day, and
 * the new bike's list price for a day of the same period.
 */
export type TypedPriceDropped = { from: SwapSidePrice; to: SwapSidePrice };

/**
 * The rental's one live reservation that is out, its unit and place, and
 * its block_period (the rental's time with its buffers: the new bike's
 * block after a swap runs to its end, issue 126).
 */
async function outBlock(ctx: ChangeContext, rentalId: string) {
  const reservation = ctx.reservations.find(
    (x) => x.rental_id === rentalId && x.state === "out",
  );
  if (!reservation) return null;
  const [blocks, periods] = await Promise.all([
    rows<{ unit_id: string }>(
      ctx.db
        .from("unit_blocks")
        .select("unit_id")
        .eq("tenant_id", ctx.tenantId)
        .eq("reservation_id", reservation.id),
    ),
    // A tstzrange: PostgREST sends it as text, the types say unknown.
    rows<{ block_period: unknown }>(
      ctx.db
        .from("reservations")
        .select("block_period")
        .eq("tenant_id", ctx.tenantId)
        .eq("id", reservation.id),
    ),
  ]);
  return blocks[0] && periods[0]
    ? { reservation, unitId: blocks[0].unit_id, blockPeriod: String(periods[0].block_period) }
    : null;
}

/**
 * The vehicles a rental that is out could be swapped to: active, at the
 * same place, with no block over the new bike's block as swap_rental_unit()
 * writes it ([at, the old reservation's block end): its own after-buffer
 * included, half-open; swapWindow(), issue 126), a hold that has run out
 * not in the way (blocksInTheWay(), issue 247), not still out on an overdue
 * rental (freeForSwap(), as unit_free_except() refuses one), and not on this
 * order at a time that overlaps or touches the new one (onOrderTouching(),
 * unit_twice). Any vehicle product of the shop.
 */
export async function swapUnitsFor(
  ctx: ChangeContext,
  rentalId: string,
  at: Date,
): Promise<SwapUnit[]> {
  const main = ctx.rentals.find((r) => r.id === rentalId);
  const out = await outBlock(ctx, rentalId);
  if (!main || !out) return [];
  // Page by page, and the blocks filtered on the server by their unit's
  // place and status: a large place has more than the API's 1,000 rows,
  // and its unit ids would not fit in one address (issue 134).
  const location = out.reservation.location_id;
  const units = await allPages<{
    id: string;
    plate: string | null;
    label: string | null;
    product_id: string;
    status: string;
  }>((from, to) =>
    ctx.db
      .from("units")
      .select("id, plate, label, product_id, status", { count: "exact" })
      .eq("tenant_id", ctx.tenantId)
      .eq("location_id", location)
      .eq("status", "active")
      .order("id")
      .range(from, to),
    // A bike listed twice would be offered twice.
    { key: (u) => u.id },
  );
  if (units.every((u) => u.id === out.unitId)) return [];
  const window = swapWindow(at, out.blockPeriod);
  const [busy, overdue, onOrder] = await Promise.all([
    allPages<{
      unit_id: string;
      kind: string;
      reservation: { state: string; hold_expires_at: string | null } | null;
    }>((from, to) =>
      ctx.db
        .from("unit_blocks")
        .select(
          "unit_id, kind, unit:units!inner(location_id, status), reservation:reservations(state, hold_expires_at)",
          { count: "exact" },
        )
        .eq("tenant_id", ctx.tenantId)
        .eq("unit.location_id", location)
        .eq("unit.status", "active")
        .overlaps("period", window.overlaps)
        .order("id")
        .range(from, to),
    ),
    // Still out on a rental that should have come back by now.
    allPages<{ unit_id: string }>((from, to) =>
      ctx.db
        .from("unit_blocks")
        .select(
          "unit_id, unit:units!inner(location_id, status), reservation:reservations!inner(state, ends_at)",
          { count: "exact" },
        )
        .eq("tenant_id", ctx.tenantId)
        .eq("unit.location_id", location)
        .eq("unit.status", "active")
        .eq("reservation.state", "out")
        .lt("reservation.ends_at", ctx.now.toISOString())
        .order("id")
        .range(from, to),
    ),
    // This order's own live reservations and their units (unit_twice).
    allPages<{
      unit_id: string;
      reservation: { id: string; state: string; starts_at: string; ends_at: string; hold_expires_at: string | null };
    }>((from, to) =>
      ctx.db
        .from("unit_blocks")
        .select(
          "unit_id, reservation:reservations!inner(id, booking_id, state, starts_at, ends_at, hold_expires_at)",
          { count: "exact" },
        )
        .eq("tenant_id", ctx.tenantId)
        .eq("reservation.booking_id", ctx.orderId)
        .in("reservation.state", ["held", "reserved", "out"])
        .order("id")
        .range(from, to),
    ),
  ]);
  const free = freeForSwap(units, {
    out: out.unitId,
    busy: blocksInTheWay(busy, ctx.now),
    overdue: overdue.map((b) => b.unit_id),
    twice: onOrderTouching(onOrder, {
      at,
      endsAt: new Date(main.ends_at),
      except: out.reservation.id,
      now: ctx.now,
    }),
  });
  // One id per product, not per unit.
  const pricing = await readPricing(ctx, [
    ...new Set([main.product_id, ...free.map((u) => u.product_id)]),
  ]);
  const byProduct = new Map(pricing.products.map((p) => [p.product_id, p]));
  const deposit = (id: string) => Number(byProduct.get(id)?.deposit ?? 0);
  return free
    .filter((u) => byProduct.get(u.product_id)?.product_type === "vehicle")
    .map((u) => ({
      unitId: u.id,
      plate: u.plate ?? u.label,
      productId: u.product_id,
      productName: byProduct.get(u.product_id)?.product_name ?? "",
      depositDifference: deposit(u.product_id) - deposit(main.product_id),
    }))
    .sort(
      (a, b) =>
        Number(b.productId === main.product_id) -
          Number(a.productId === main.product_id) ||
        a.productName.localeCompare(b.productName) ||
        (a.plate ?? "").localeCompare(b.plate ?? ""),
    );
}

export type SwapChoice = {
  unitId: string;
  option: SwapOption;
  /** A manual amount: what the customer pays on top of the unused part (minor units). */
  manualExtra?: number | null;
  manualReason?: string | null;
  leftover: LeftoverChoice;
  repair: boolean;
};

/**
 * swap_rental_unit()'s request (§6.2): at `at`, the new bike's period from
 * then to the end of the billed period the swap falls in, charged by the
 * option chosen (swapNewCharged), with the old period's unused part set
 * against it as a credit (settleSwap); what a cheaper bike leaves over is a
 * credit or a refund. A long rental's later months not started yet are
 * re-issued for the new bike by line (laterMonthsOf(), issue 143: each
 * month's lines of the rental taken back on every charge that stays, the
 * new bike's billed).
 */
export async function swapFor(
  ctx: ChangeContext,
  rentalId: string,
  at: Date,
  choice: SwapChoice,
): Promise<
  | Built<{ preview: SwapPreview; request: Record<string, unknown> }>
  | BuildRefused
> {
  const main = ctx.rentals.find((r) => r.id === rentalId);
  const out = await outBlock(ctx, rentalId);
  if (!main || !out) return { ok: false, reason: "not_out" };
  if (at.getTime() >= new Date(main.ends_at).getTime())
    return { ok: false, reason: "rental_overdue" };
  // At or before the pickup (the first period's start, the pickup time):
  // before_pickup, as swap_rental_unit() answers, before anything is priced
  // (the pricing below needs a time after the pickup: issue 152).
  const pickedUp = Math.max(
    Date.parse(main.starts_at),
    main.picked_up_at ? Date.parse(main.picked_up_at) : Number.NEGATIVE_INFINITY,
  );
  if (at.getTime() <= pickedUp) return { ok: false, reason: "before_pickup" };
  const settings = await readChangeSettings(ctx);
  const units = await rows<{ id: string; product_id: string; location_id: string }>(
    ctx.db
      .from("units")
      .select("id, product_id, location_id")
      .eq("tenant_id", ctx.tenantId)
      .eq("id", choice.unitId),
  );
  const unit = units[0];
  if (!unit) return { ok: false, reason: "unit_not_found" };
  const lines = await billedLines(ctx, [rentalId]);
  const current = lines
    .filter(
      (l) =>
        l.kind === "period" &&
        new Date(l.period_start!).getTime() <= at.getTime() &&
        new Date(l.period_end!).getTime() > at.getTime(),
    )
    .sort((a, b) => Date.parse(b.period_start!) - Date.parse(a.period_start!))[0];
  // Exactly at a billed period's start (a long rental's next month): the old
  // period has no used part to close, so the swap is refused, and staff set
  // the time a minute later (issue 152, Mark, 10 Dec 2026).
  if (current && Date.parse(current.period_start!) === at.getTime())
    return { ok: false, reason: "swap_at_period_start" };
  const periodEnd = new Date(current?.period_end ?? main.ends_at);
  // The ratio "keep the customer's discount" carries (review of PR 195,
  // Medium 1). After a no-charge or a manual swap, the period's line is that
  // swap's own, not a discount of the booking: the ratio is read as an added
  // day's is (laterRatiosFor(), issue 152), a no-charge swap's line skipped
  // and a manual one floored. Any other line gives its own ratio, as before.
  // Only lines that end by the period's end count (issue 198, Mark, 13 Dec
  // 2026): "keep the customer's discount" keeps the booking's discount for
  // the rest of the booked month, so a swap in month 1 reads month 1's lines,
  // never a later month re-issued at list by an earlier swap.
  const steps = current ? await laterProductFor(ctx, main) : null;
  const swapRatios =
    current && steps && (steps.skip.has(current.charge_id) || steps.manual.has(current.charge_id))
      ? await laterRatiosFor(ctx, rentalId, steps, periodEnd.toISOString(), true)
      : null;
  // The period's line as it was recorded, read once.
  const currentSnapshot = current ? await lineSnapshot(ctx, current.id) : null;
  // The period's line priced through laterDayOff() (issue 205): its recorded
  // ratio and floor, the same again, never its charged ÷ (list + season).
  // Read inside the booked period (Fable's fault 2): a recorded 0% is 0% again.
  const currentRecord =
    current && !swapRatios ? laterDayRatioOf(currentSnapshot, { inPeriod: true }) : null;
  const floorProduct = swapRatios?.floor?.productId ?? currentRecord?.floor?.productId ?? null;
  const pricing = await readPricing(ctx, [
    out.reservation.product_id,
    unit.product_id,
    ...(floorProduct ? [floorProduct] : []),
  ]);
  const byProduct = new Map(pricing.products.map((p) => [p.product_id, p]));
  const oldPricing = pricingOf(byProduct.get(out.reservation.product_id));
  const newPricing = pricingOf(byProduct.get(unit.product_id));
  if (!newPricing) return { ok: false, reason: "cant_be_priced", line: 0 };
  // A long rental's later months, not started yet: the rental's period
  // lines still billed from the billed period's end (live months, issue
  // 247: a month a date change took back before pickup is dead and left as
  // it is). Read here, before the swap's kind (issue 288): each is a period
  // the swap re-prices (below).
  const fromLater = (l: { period_start: string | null }) =>
    l.period_start !== null && new Date(l.period_start).getTime() >= periodEnd.getTime();
  const months = [
    ...new Map(
      lines
        .filter((l) => l.kind === "period" && fromLater(l))
        .map((l) => [Date.parse(l.period_start!), { start: l.period_start!, end: l.period_end! }]),
    ).values(),
  ].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  // The same price for the rest of the rental (decision 3): only the
  // vehicle changes. Since issue 288 (Mark, 17 Dec 2026, Q1 a) both bikes
  // are priced plain over each billed period left, the rest of this one and
  // each later month, as continuations from the pickup (as the re-issued
  // months below are quoted), after seasons: a season on either bike over
  // the days left makes the swap priced, both ways. Each period's list
  // prices too: nothing left to charge (the last charged day) is no billed
  // day left, judged on them (issue 301, Mark, 17 Dec 2026, Q1 a).
  const restOver = (productId: string, start: Date, end: Date): { list: bigint; season: bigint } | null => {
    const q = priced({
      ...quoteInputFor(pricing, [
        {
          id: "0",
          productId,
          quantity: 1,
          span: span(ctx, start, end),
          rentalStart: new Date(main.starts_at),
        },
      ]),
      deposit: { shop: { mode: "none" as const } },
    });
    return q.ok ? { list: q.lines[0].listPrice, season: q.lines[0].seasonPrice } : null;
  };
  const periodsLeft = [
    { start: at, end: periodEnd },
    ...months.map((m) => ({ start: new Date(m.start), end: new Date(m.end) })),
  ].map((p) => ({
    old: restOver(out.reservation.product_id, p.start, p.end),
    new: restOver(unit.product_id, p.start, p.end),
  }));
  const pricedLeft = periodsLeft.flatMap((p) =>
    p.old && p.new ? [{ old: p.old.season, new: p.new.season, oldList: p.old.list, newList: p.new.list }] : [],
  );
  // A staff price change on the rental (decision 4): a swap within the model
  // to another price carries the same percentage off onto the swap charge
  // (the new bike's current period) and every re-issued later month,
  // whatever the shop's keep-discount setting (the old period's discount
  // holds the change: kept as well, it would be taken twice).
  // To another model it is not carried (one-order-page plan, 14.9, Mark: a
  // typed price belongs to one line and never moves to another model): the
  // new bike goes at its own price, with the coupon and the returning-
  // customer discount by the shop's setting, as with no price typed. An
  // extra keeps its own (the later months below).
  const openCharges = await readStoredCharges(ctx.tenantId, ctx.orderId, ctx.db);
  const carryNow = changesToCarry(
    await changedLines(ctx),
    openCharges.map((c) => c.id),
    (id) => (id === rentalId ? "0" : ""),
  );
  carryNow.delete("");
  const sameProduct = unit.product_id === out.reservation.product_id;
  const typedDropped = !sameProduct && carryNow.has("0");
  if (typedDropped) carryNow.delete("0");
  let kind: ReturnType<typeof swapKindOf> =
    pricedLeft.length === periodsLeft.length
      ? swapKindOf({ periods: pricedLeft, sameProduct, typedPrice: typedDropped })
      : "priced";
  // The last charged day (issue 174): the usual options less "manual",
  // priced as any swap (฿0 now), so the swap charge records the option.
  // With nothing but "manual" offered there is no choice to make: the
  // same-price swap it was before (the coordinator's read of PR 195).
  let lastDay: { options: SwapOption[]; option: SwapOption } | null = null;
  if (kind === "last_charged_day") {
    lastDay = lastDaySwapChoices(
      swapChoicesFor(settings.swapOptions, settings.swapDefault, ctx.read.may).options,
      choice.option,
    );
    if (lastDay) choice = { ...choice, option: lastDay.option, manualExtra: 0, manualReason: null };
    // With a typed price that ends here the swap is written all the same, so
    // later days go at the new bike's price.
    else kind = typedDropped ? "priced" : "same_price";
  }
  if (kind === "same_price") {
    const settingsNow = settings;
    const depositNow = swapDepositFor(
      ctx,
      pricing,
      rentalId,
      out.reservation.product_id,
      unit.product_id,
    );
    return {
      ok: true,
      preview: {
        options: settingsNow.swapOptions,
        option: choice.option,
        leftoverOptions: settingsNow.leftoverOptions,
        leftover: choice.leftover,
        unusedCredit: 0,
        newCharged: 0,
        total: 0,
        laterMonths: 0,
        laterTotal: 0,
        depositDifference:
          Number(byProduct.get(unit.product_id)?.deposit ?? 0) -
          Number(byProduct.get(out.reservation.product_id)?.deposit ?? 0),
        deposit: depositNow,
        samePrice: true,
      },
      request: {
        unit_id: choice.unitId,
        was_unit_id: out.unitId,
        at: at.toISOString(),
        repair: choice.repair,
        same_price: true,
        // Sent only when it changes what the rental asks: 0 more is nothing
        // to store, and a database from before the rule knows no such key.
        ...(depositNow && depositNow.more !== 0 ? { deposit_more: depositNow.more } : null),
      },
    };
  }
  const charged = BigInt(current?.amount ?? 0);
  const periodStart = new Date(current?.period_start ?? main.starts_at);
  const period =
    oldPricing && current
      ? {
          rentalStart: new Date(main.starts_at),
          start: periodStart,
          end: periodEnd,
          at,
          timeZone: ctx.timeZone,
          rules: ctx.rules,
          pricing: oldPricing,
          // The list price plus the season adjustment, as lastPeriodOf()
          // reads it (season_total is the signed adjustment, not the price
          // after it). Until 13 Dec 2026 this read max(season_total, amount),
          // so a discounted line read as 0% off (issue 174, Mark). Never
          // below what was charged (a line priced up reads as 0% off).
          priceBeforeDiscount: ((before) => (before > charged ? before : charged))(
            current.list_price === null
              ? charged
              : BigInt(current.list_price) + BigInt(current.season_total ?? 0),
          ),
          charged,
        }
      : null;
  // The same period as it was before a typed price that ends with this bike:
  // what "keep the discount" takes its ratio from, and Prorated its unused
  // part (else the typed price would come back as a discount of the new
  // bike). The credit stays what the customer was really charged.
  const beforeTyped: typeof period =
    period && current && typedDropped
      ? ((before) => ({
          ...period,
          charged: before,
          // Not `period`'s: that is never below what was charged, and a
          // price typed above the list is just what must not be read here.
          priceBeforeDiscount: ((list) => (list > before ? list : before))(
            current.list_price === null ? before : BigInt(current.list_price) + BigInt(current.season_total ?? 0),
          ),
        }))(chargedBeforeTyped({ ...current, snapshot: currentSnapshot }))
      : period;
  // "Keep the discount" on a new remainder from `from` to the period's end:
  // the ratio carried (never above 100%), and after a manual swap never
  // below the lower of the product priced before it at the line before its
  // ratio and the new remainder itself (laterDayOff()'s floor, on the span).
  const ratioCarried: PeriodAmounts | null = swapRatios
    ? swapRatios.last
    : currentRecord
      ? currentRecord.last
      : beforeTyped;
  const floor = swapRatios ? swapRatios.floor : (currentRecord?.floor ?? null);
  // The floor product's price over the span: its list price and its price
  // after seasons, as laterDayOff() reads a day (issue 197). When it can't be
  // priced, the refusal (issue 203, Mark, 13 Dec 2026, decision A): a kept
  // discount that needs the floor is then refused, as Extend is, never
  // priced at the carried ratio alone.
  const floorOver = (from: Date): LaterDayPrice | BuildRefused | null => {
    if (!floor) return null;
    const q = priced({
      ...quoteInputFor(pricing, [
        {
          id: "0",
          productId: floor.productId,
          // A vehicle rental is always one vehicle (the database's
          // rentals_vehicle_quantity_check), so 1 is main.quantity, as
          // vehicleDayAfter() uses (issue 197's comment).
          quantity: 1,
          span: span(ctx, from, periodEnd),
          rentalStart: from.getTime() > Date.parse(main.starts_at) ? new Date(main.starts_at) : null,
        },
      ]),
      deposit: { shop: { mode: "none" as const } },
    });
    return q.ok ? dayPrice(q.lines[0]) : q;
  };
  // "Remainder" (issue 201, Mark, 13 Dec 2026, decision B): the new bike's
  // days at what a booking of them costs, its season included, so `day` is
  // the new period priced by quote(): its list price and its price after
  // seasons. The customer's discount kept is laterDayOff() itself (issue 197
  // and decision 1 of 13 Dec 2026), on every branch below: the ratio taken
  // off the list price, the season adjustment kept whole, and after a manual
  // swap the floor as Extend's. Never below ฿0 (a season that lowers the
  // price, a large discount).
  const keptOf = (
    day: LaterDayPrice,
    from: Date,
    ratio: PeriodAmounts | null = ratioCarried,
  ): bigint | BuildRefused => {
    const floorPrice = floorOver(from);
    if (floorPrice !== null && "ok" in floorPrice) return floorPrice;
    const kept =
      day.seasonPrice -
      laterDayOff(day, ratio, floor && floorPrice ? { price: floorPrice, last: floor.last } : null);
    return kept < ZERO ? ZERO : kept;
  };
  // Both Remainder figures from the new period's `day`; `floorRefused` when
  // the kept one needs a floor that can't be priced (its figure is then
  // never used: refusedFor()).
  const withKept = <A extends Omit<EarlierSwap, "remainder">>(
    a: A,
    day: LaterDayPrice,
    from: Date,
    ratio?: PeriodAmounts | null,
  ): { amounts: A & Pick<SwapAmounts, "remainder">; floorRefused: BuildRefused | null } => {
    const kept = keptOf(day, from, ratio);
    const keptFigure = typeof kept === "bigint" ? kept : ZERO;
    return {
      amounts: {
        ...a,
        remainder: {
          keepDiscount: { newCharged: keptFigure, extra: keptFigure - a.unusedCharged },
          fullPrice: { newCharged: day.seasonPrice, extra: day.seasonPrice - a.unusedCharged },
        },
      },
      floorRefused: typeof kept === "bigint" ? null : kept,
    };
  };
  const keepDiscount = carryNow.has("0") ? false : settings.swapKeepDiscount;
  // The refusal an option meets (decision A): only Remainder with the
  // discount kept uses the floored figure.
  const refusedFor = (k: { floorRefused: BuildRefused | null } | null, option: SwapOption) =>
    keepDiscount && option === "remainder" ? (k?.floorRefused ?? null) : null;

  // The new bike's period, brought to the option's figure below by a staff
  // discount (never above its price: quote() takes no surcharge). Priced
  // here first: its days are what Remainder charges (decision B).
  const line: LineRequest = {
    id: "0",
    productId: unit.product_id,
    quantity: 1,
    span: span(ctx, at, periodEnd),
    rentalStart: new Date(main.starts_at),
  };
  const base = {
    ...quoteInputFor(pricing, [line]),
    deposit: { shop: { mode: "none" as const } },
  };
  const plain = priced(base);
  if (!plain.ok) return plain;
  // `productId` priced plain from `from` to the period's end, as a
  // continuation from the pickup (from the pickup itself: a fresh quote).
  const plainOver = (productId: string, from: Date) =>
    priced({
      ...quoteInputFor(pricing, [
        {
          id: "0",
          productId,
          quantity: 1,
          span: span(ctx, from, periodEnd),
          rentalStart: from.getTime() > Date.parse(main.starts_at) ? new Date(main.starts_at) : null,
        },
      ]),
      deposit: { shop: { mode: "none" as const } },
    });
  // Each bike's season on the days a swap at `from` leaves (issue 206, Mark,
  // 14 Dec 2026: Prorated counts the season on every path), on the same
  // basis as the price it sits beside: the quote over [from, the period's
  // end], its price after seasons less its list price. The new bike's is
  // that line's own; the old bike's is priced here, from today's price rows
  // and season rules, as unusedPart() reads its list prices, and over the
  // whole period from `periodStart` too (issue 220, Mark, 14 Dec 2026,
  // option B: the unused part is split by each day's list + season, with
  // the same days-left figure Prorated takes). It can't fail where the
  // period exists, which is priced from the same rows: if it ever does, the
  // refusal, as the 1-day branch's oldPlain.
  const seasonsOver = (
    newLine: { listPrice: bigint; seasonPrice: bigint },
    from: Date,
    periodStart: Date,
  ): SwapSeasons | BuildRefused => {
    const oldOver = plainOver(out.reservation.product_id, from);
    if (!oldOver.ok) return oldOver;
    const oldWhole = plainOver(out.reservation.product_id, periodStart);
    if (!oldWhole.ok) return oldWhole;
    return { old: seasonOfLine(oldOver.lines[0]), new: seasonOfLine(newLine), oldPeriod: seasonOfLine(oldWhole.lines[0]) };
  };
  const seasonsNow = period ? seasonsOver(plain.lines[0], at, period.start) : null;
  if (seasonsNow && "ok" in seasonsNow) return seasonsNow;
  const swapNow =
    period && seasonsNow ? withKept(swapAmounts(period, newPricing, seasonsNow), dayPrice(plain.lines[0]), at) : null;
  const amounts = swapNow?.amounts ?? null;
  const unusedCredit = amounts?.unusedCharged ?? ZERO;
  const refusedNow = refusedFor(swapNow, choice.option);
  if (refusedNow) return refusedNow;
  // Prorated is the unused part and the difference of the two list prices: the
  // unused part before the typed price, so a new bike at ฿1,100 is ฿1,100 a
  // day (฿250 + ฿850), not ฿1,070. No charge and Manual stand on what was
  // really charged: the customer pays nothing more, or what staff type.
  const target = amounts
    ? swapNewCharged(
        choice.option === "prorated" && beforeTyped && seasonsNow
          ? { ...amounts, unusedCharged: swapAmounts(beforeTyped, newPricing, seasonsNow).unusedCharged }
          : amounts,
        choice.option,
        keepDiscount,
        BigInt(choice.manualExtra ?? 0),
      )
    : ZERO;
  // On the last charged day (issue 174, Mark, 13 Dec 2026), the same swap
  // one day earlier on the tenant's clock: the ratio its line would carry
  // is what this one's ฿0 line carries (lastDaySwapRatio()), so a later day
  // costs what it would after that swap.
  // When the period's line is itself a last-day swap's ฿0 line (issue 196:
  // two swaps on the last charged day), the swap a day earlier is made off
  // that swap's own day-earlier twin, the line it records (last_day_twin):
  // the same two swaps one day earlier. Its ratio is that line's, or, when
  // the line is a no-charge swap's (skipped), the one before it, as now.
  let earlier:
    | { amounts: EarlierSwap; newDay: bigint; from: Date; floorRefused: BuildRefused | null }
    | null = null;
  // The ratio the day-earlier twin carried through laterDayOff() (issue 205).
  let earlierRatio: PeriodAmounts | null = null;
  if (lastDay && period) {
    const twin =
      charged === ZERO && current
        ? lastDayTwinOf(currentSnapshot, {
            rentalStart: new Date(main.starts_at),
            periodEnd,
          })
        : null;
    const twinPeriod = twin
      ? { ...period, start: twin.start, priceBeforeDiscount: twin.priceBeforeDiscount, charged: twin.charged }
      : (beforeTyped ?? period);
    // A last-day line that recorded its twin's ratio (issue 205) gives it again.
    const twinRatio: PeriodAmounts | null = twin
      ? swapRatios
        ? swapRatios.last
        : currentRecord
          ? currentRecord.last
          : twinPeriod
      : ratioCarried;
    earlierRatio = twinRatio;
    const back = addZonedDays(at, -1, ctx.timeZone);
    const from = back.getTime() > twinPeriod.start.getTime() ? back : twinPeriod.start;
    const newPlain = plainOver(unit.product_id, from);
    if (!newPlain.ok) return newPlain;
    const newDay = newPlain.lines[0].amount;
    // Both bikes' seasons on the days the twin leaves, [from, the period's
    // end] (issue 206), on both branches below, and the old bike's over the
    // twin's whole period (issue 220: its unused part; on the 1-day branch
    // the whole period is unused, so the share is 1 whatever the season).
    const oldPlain = plainOver(out.reservation.product_id, from);
    if (!oldPlain.ok) return oldPlain;
    const oldWhole = plainOver(out.reservation.product_id, twinPeriod.start);
    if (!oldWhole.ok) return oldWhole;
    const seasons: SwapSeasons = {
      old: seasonOfLine(oldPlain.lines[0]),
      new: seasonOfLine(newPlain.lines[0]),
      oldPeriod: seasonOfLine(oldWhole.lines[0]),
    };
    if (from === back) {
      earlier = {
        ...withKept(
          swapAmounts({ ...twinPeriod, at: back }, newPricing, seasons),
          dayPrice(newPlain.lines[0]),
          back,
          twinRatio,
        ),
        newDay,
        from,
      };
    } else {
      // A day earlier is at or before the period's start (a 1-day rental):
      // a swap at its start, the whole period unused and still to come. Its
      // Remainder as every other path's (the PR 202 review's comment on
      // #201): the ratio off the new bike's list price, the season whole.
      // Its Prorated through the same formula as every other path (issue
      // 206): the whole period left, 1 of 1 day, the list difference and
      // both seasons (฿300 → ฿500 at +20%: ฿200 + ฿100, as it always was).
      earlier = {
        ...withKept(
          {
            unusedCharged: twinPeriod.charged,
            proratedDifference: proratedDifference({
              newPeriodList: newPlain.lines[0].listPrice,
              oldPeriodList: oldPlain.lines[0].listPrice,
              remainingDays: 1,
              periodDays: 1,
              seasons,
            }),
          },
          dayPrice(newPlain.lines[0]),
          from,
          twinRatio,
        ),
        newDay,
        from,
      };
    }
    // The dialog prices every offered option's later day (laterDays below),
    // so on the last charged day it refuses as a whole when the Remainder
    // row needs a floor that can't be priced (fail closed, issue 203, Mark,
    // 13 Dec 2026): a Prorated or No-charge choice is refused too in that
    // state.
    for (const option of lastDay.options) {
      const refused = refusedFor(earlier, option);
      if (refused) return refused;
    }
  }
  const ratioFor = (option: SwapOption) =>
    earlier ? lastDaySwapRatio(earlier.amounts, option, keepDiscount, earlier.newDay) : null;
  // What a Remainder with the discount kept carries through laterDayOff()
  // (issue 205): the ratio and floor it was priced with, recorded on its
  // line; on the last charged day its day-earlier twin's. Nothing to record
  // when nothing was carried.
  // No period (the old bike can't be priced: the swap targets ฿0): nothing
  // was carried, so nothing is recorded (Fable's note on PR 213).
  const keptRatio = !period ? null : lastDay ? (earlier ? earlierRatio : null) : ratioCarried;
  const keptRecord = keepDiscount && keptRatio ? laterDayRecord(keptRatio, floor) : null;

  const off = discountTo(plain.lines[0].amount, target);
  const discounted: QuoteInput = off > ZERO
    ? {
        ...base,
        discounts: [
          { id: "swap_option", source: "staff", lines: ["0"], amount: off },
        ],
      }
    : base;
  const kept = carryOnto(discounted, carryNow);
  const before = priced(kept.input);
  if (!before.ok) return before;
  const newCharged = before.lines[0].amount;
  const settled = settleSwap(newCharged, unusedCredit, choice.leftover);
  const taxRate = current?.tax_rate_bp ?? null;
  const withCredit: QuoteInput =
    settled.creditApplied > ZERO
      ? {
          ...kept.input,
          credits: [
            { id: "from_old_vehicle", amount: settled.creditApplied, taxRateBp: taxRate },
          ],
        }
      : kept.input;
  const q = priced(withCredit);
  if (!q.ok) return q;
  const snapshot = snapshotQuote(
    withCredit,
    snapshotContextFor(pricing, [line], { pricedAt: ctx.now }),
  );
  const leftOver = settled.creditKept + settled.refund;
  const charge = swapChargeOf(
    snapshot,
    () => 0,
    {
      rental: 0,
      product_id: out.reservation.product_id,
      product_type: "vehicle",
      period_start: at.toISOString(),
      period_end: periodEnd.toISOString(),
    },
    {
      option: choice.option,
      ...(choice.option === "manual"
        ? { manual_reason: choice.manualReason ?? "" }
        : {}),
      ...(leftOver > ZERO || settled.forgone > ZERO ? { leftover: choice.leftover } : {}),
      inputs: {
        at: at.toISOString(),
        unused_charged: unusedCredit.toString(),
        new_charged: newCharged.toString(),
        credit_applied: settled.creditApplied.toString(),
      },
    },
    { amount: leftOver, taxRateBp: taxRate },
  );
  markCarried(charge.lines as Record<string, unknown>[], kept.offs);
  if (choice.option === "remainder") recordLaterDay(charge.lines as Record<string, unknown>[], keptRecord);
  // The ratio the last-day swap's ฿0 line carries (lastPeriodOf()).
  const carried = lastDay ? ratioFor(choice.option) : null;
  // And the line its day-earlier twin would have (issue 196), for a later
  // swap on the same last day to make its own twin off: where that swap
  // would be made, its new period's price, and what the line would be
  // charged (the option's figure, never above the price).
  const twinFigure = earlier ? swapNewCharged(earlier.amounts, choice.option, keepDiscount) : ZERO;
  const twinLine = earlier
    ? {
        start: earlier.from.toISOString(),
        price_before_discount: earlier.newDay.toString(),
        charged: (twinFigure < earlier.newDay ? twinFigure : earlier.newDay).toString(),
      }
    : null;
  if (carried || twinLine)
    for (const l of charge.lines as Record<string, unknown>[])
      if (l.kind === "period")
        l.snapshot = {
          ...(l.snapshot as Record<string, unknown> | null),
          ...(carried
            ? {
                last_day_ratio: {
                  price_before_discount: carried.priceBeforeDiscount.toString(),
                  charged: carried.charged.toString(),
                },
              }
            : {}),
          ...(twinLine ? { last_day_twin: twinLine } : {}),
        };

  // A long rental's later months, not started yet, re-issued for the new
  // bike, by line (laterMonthsOf(), issue 143): the months are the rental's
  // period lines still billed from the billed period's end (live months,
  // issue 247: a month a date change took back before pickup is dead and
  // left as it is); each is quoted for the new bike with the extras of this
  // rental that month bills. The charges: every charge holding a line of
  // the rental or its extras from then on, closed or not, taken back or not
  // (issue 247 item 4: an extra's own charge, an extra returned early);
  // laterMonthsOf() takes those with a line in a live month, as
  // swap_rental_unit() does (20270101000300).
  const stored = await readStoredCharges(ctx.tenantId, ctx.orderId, ctx.db);
  const extraIds = ctx.rentals.filter((r) => r.parent_rental_id === rentalId).map((r) => r.id);
  const ownIds = new Set([rentalId, ...extraIds]);
  const later = stored.filter((c) =>
    c.lines.some((l) => l.rental_id !== null && ownIds.has(l.rental_id) && fromLater(l)),
  );
  const extraLines = extraIds.length
    ? (await billedLines(ctx, extraIds)).filter((l) => l.kind === "extra" && l.product_id !== null)
    : [];
  // (`months`, the live later months, are read above, before the swap's kind.)
  // A staff price change on the rental carried onto the re-issued months
  // (S1): the same percentage off the new bike's price.
  // Read from the charges with a line in a live month (the ones re-issued).
  const inLiveMonth = (l: { rental_id: string | null; period_start: string | null }) =>
    l.rental_id !== null &&
    ownIds.has(l.rental_id) &&
    l.period_start !== null &&
    months.some(
      (m) => Date.parse(m.start) <= Date.parse(l.period_start!) && Date.parse(l.period_start!) < Date.parse(m.end),
    );
  const reissuing = later.filter((c) => c.lines.some(inLiveMonth));
  const carry = changesToCarry(
    reissuing.length ? await changedLines(ctx) : [],
    reissuing.map((c) => c.id),
    (id) => String(rentalIndexOf(ctx, id)),
  );
  if (typedDropped) carry.delete(String(rentalIndexOf(ctx, rentalId)));
  const quoted: { start: string; end: string; next: ReturnType<typeof periodChargeOf> }[] = [];
  for (const month of months) {
    const inMonth = (l: { period_start: string | null }) =>
      Date.parse(l.period_start!) >= Date.parse(month.start) &&
      Date.parse(l.period_start!) < Date.parse(month.end);
    const laterLines: LineRequest[] = [
      {
        id: String(rentalIndexOf(ctx, rentalId)),
        productId: unit.product_id,
        quantity: 1,
        span: span(ctx, month.start, month.end),
        rentalStart: new Date(main.starts_at),
      },
      // This rental's extras only (issue 143: another rental's extra on a
      // re-price's merged difference is not this month's).
      ...extraLines.filter(inMonth).map((l) => ({
        id: String(rentalIndexOf(ctx, l.rental_id!)),
        productId: l.product_id!,
        quantity: l.quantity,
        span: span(ctx, l.period_start!, l.period_end!),
        rentalStart: new Date(
          ctx.rentals.find((r) => r.id === l.rental_id)?.starts_at ?? main.starts_at,
        ),
        extraOf: String(rentalIndexOf(ctx, rentalId)),
      })),
    ];
    const laterPricing = await readPricing(
      ctx,
      laterLines.map((l) => l.productId),
    );
    const input = {
      ...quoteInputFor(laterPricing, laterLines),
      deposit: { shop: { mode: "none" as const } },
    };
    const lq = priced(input);
    if (!lq.ok) return lq;
    const kept = carryOnto(input, carry);
    const next = periodChargeOf(
      snapshotQuote(
        kept.input,
        snapshotContextFor(laterPricing, laterLines, { pricedAt: ctx.now }),
      ),
      (id) => Number(id),
      month.start,
    );
    markCarried(next.lines as Record<string, unknown>[], kept.offs);
    quoted.push({ start: month.start, end: month.end, next });
  }
  let reissued: ReturnType<typeof laterMonthsOf>;
  try {
    reissued = laterMonthsOf({
      charges: later,
      own: [rentalId, ...extraIds],
      from: periodEnd.toISOString(),
      months: quoted,
      rentalIndex: (id) => rentalIndexOf(ctx, id),
      pricedAt: ctx.now.toISOString(),
      chargeRules: storedRules(ctx.rules),
    });
  } catch (e) {
    // Dead lines that do not come to ฿0 (issue 247): a refusal the dialog
    // names, as the database would answer it.
    if (e instanceof LaterMonthsRefused) return { ok: false, reason: e.reason };
    throw e;
  }
  const request: Record<string, unknown> = {
    unit_id: choice.unitId,
    was_unit_id: out.unitId,
    at: at.toISOString(),
    repair: choice.repair,
    charge,
  };
  // The deposit rule: the extra the window shows is the extra that is stored.
  const depositNow = swapDepositFor(
    ctx,
    pricing,
    rentalId,
    out.reservation.product_id,
    unit.product_id,
  );
  // As above: only a difference is sent.
  if (depositNow && depositNow.more !== 0) request.deposit_more = depositNow.more;
  if (reissued.replace.length > 0) request.replace = reissued.replace;
  if (reissued.charges.length > 0) request.charges = reissued.charges;
  // How many of them swap_rental_unit() stores before the swap charge (the
  // same-priced months' pairs, issue 265); always sent, 0 when none.
  request.pairs_first = reissued.pairsFirst;
  const deposit = (id: string) => Number(byProduct.get(id)?.deposit ?? 0);
  let lastDayPreview: Pick<SwapPreview, "lastChargedDay" | "laterDays"> = {};
  if (lastDay) {
    // What a later day costs after each option (laterProductOf()): one that
    // charges (remainder, prorated) moves it to the new bike, its ฿0 line
    // carrying the ratio a swap one day earlier would (ratioFor()); "no
    // charge" leaves it as it is now (its line is skipped). A staff price
    // change on the rental is carried either way.
    const now = await laterProductFor(ctx, main);
    const nowRatios = await laterRatiosFor(ctx, rentalId, now);
    const laterDays: { option: SwapOption; day: number }[] = [];
    for (const option of lastDay.options) {
      const day =
        option === "no_charge"
          ? await vehicleDayAfter(ctx, main, now.productId, nowRatios, carryNow)
          : await vehicleDayAfter(
              ctx,
              main,
              unit.product_id,
              // Remainder with the discount kept: what its line records, read
              // as Extend reads it (issue 205).
              (option === "remainder" && keptRecord ? laterDayRatioOf({ later_day_ratio: keptRecord }) : null) ?? {
                last: ratioFor(option),
                floor: null,
              },
              carryNow,
            );
      if (!day.ok) return day;
      laterDays.push({ option, day: day.amount });
    }
    lastDayPreview = { lastChargedDay: true, laterDays };
  }
  // What the window says about a typed price that ends here: both prices for a
  // day (month...) of the whole billed period, so the last charged day has
  // one too.
  let typedPriceDropped: TypedPriceDropped | undefined;
  if (typedDropped) {
    const side = (productId: string, each: (unit: LineUnit) => number): SwapSidePrice => {
      const q = plainOver(productId, periodStart);
      const unitNow = q.ok ? lineUnitOf(q.lines[0], q.lines[0].amount) : null;
      return {
        name: byProduct.get(productId)?.product_name ?? "",
        price: unitNow && { each: each(unitNow), per: unitNow.per },
      };
    };
    typedPriceDropped = {
      from: side(out.reservation.product_id, (u) => eachOf(Number(charged), u)),
      to: side(unit.product_id, listEach),
    };
  }
  return {
    ok: true,
    preview: {
      ...(typedPriceDropped ? { typedPriceDropped } : {}),
      options: lastDay ? lastDay.options : settings.swapOptions,
      option: choice.option,
      leftoverOptions: settings.leftoverOptions,
      leftover: choice.leftover,
      unusedCredit: Number(unusedCredit),
      newCharged: Number(newCharged),
      total: Number(charge.total),
      laterMonths: months.length,
      laterTotal: Number(laterMonthsChange(later, reissued)),
      depositDifference:
        deposit(unit.product_id) - deposit(out.reservation.product_id),
      deposit: depositNow,
      ...lastDayPreview,
    },
    request,
  };
}

/** What lastDaySwapRatio() reads of a swap one day earlier. */
type EarlierSwap = Pick<SwapAmounts, "unusedCharged" | "remainder" | "proratedDifference">;

/**
 * One day of a rental's vehicle after its booked end, as Extend prices it
 * (extensionFor(): a staff price change carried, else the last period's
 * ratio by laterDayOff(), with the floor after a manual swap), on
 * `productId`: what the swap dialog shows for later days on the last
 * charged day (issue 174). The vehicle's line only, no extras.
 */
async function vehicleDayAfter(
  ctx: ChangeContext,
  main: RentalRow,
  productId: string,
  ratios: { last: PeriodAmounts | null; floor: { productId: string; last: PeriodAmounts | null } | null },
  carry: Map<string, Ratio>,
): Promise<{ ok: true; amount: number } | BuildRefused> {
  const end = new Date(main.ends_at);
  const line: LineRequest = {
    id: "0",
    productId,
    quantity: main.quantity,
    span: span(ctx, end, new Date(end.getTime() + 24 * 60 * 60 * 1000)),
    rentalStart: new Date(main.starts_at),
  };
  const pricing = await readPricing(ctx, [
    productId,
    ...(ratios.floor ? [ratios.floor.productId] : []),
  ]);
  let input: QuoteInput = { ...quoteInputFor(pricing, [line]), deposit: { shop: { mode: "none" } } };
  if (!carry.has("0") && ratios.last) {
    const plain = priced(input);
    if (!plain.ok) return plain;
    let floor: { price: LaterDayPrice; last: typeof ratios.last | null } | null = null;
    if (ratios.floor) {
      const noSwap = priced({
        ...quoteInputFor(pricing, [{ ...line, productId: ratios.floor.productId }]),
        deposit: { shop: { mode: "none" } },
      });
      if (!noSwap.ok) return noSwap;
      floor = { price: dayPrice(noSwap.lines[0]), last: ratios.floor.last };
    }
    const off = laterDayOff(dayPrice(plain.lines[0]), ratios.last, floor);
    if (off > ZERO)
      input = {
        ...input,
        discounts: [{ id: "keep_last_discount", source: "staff", lines: ["0"], amount: off }],
      };
  }
  const q = priced(carryOnto(input, carry).input);
  if (!q.ok) return q;
  return { ok: true, amount: Number(q.lines[0].amount) };
}

// ------------------------------------------------------------ the booking re-priced

/** What a booking edit sends beside its own keys. */
/**
 * Whether the order's booking took the returning-customer discount: what
 * its booking charge's snapshot records (`returning_discount_at_booking`,
 * snapshot version 2; a version 1 snapshot reads as true when it holds a
 * returning-customer discount entry). A month charge of the same booking
 * and an addition carry the same flag, and every re-price carries it
 * forward unchanged; the addition keeps it when the booking charge is
 * voided (every rental on it cancelled; re-check of PR 116, finding 2).
 * No version 1 addition ever held a returning-customer entry.
 *
 * Mark's rule (5 Dec 2026): the bigger discount wins at booking, and that
 * result is fixed for the life of the order. A re-price gives the returning
 * discount only when this is true, and never adds it otherwise, including
 * when a coupon that beat it at booking is removed afterwards. An addition
 * gets it only when this is true.
 *
 * A draft holding a payment (issue 122): its re-price decides again, but
 * the paid charge stays with its old snapshot, and the decision goes on
 * the difference charge beside it. repriceBooking() writes it at the top
 * of every difference charge's snapshot (`returning_discount_at_booking`),
 * and the newest open difference that has it decides, over everything
 * above. A difference without it (a swap's later month, a late charge, one
 * from before the fix) says nothing: its quote's flag is that edit's, not
 * the booking's. platform_private.took_returning_discount() reads the same.
 * Charges with no `created_at` count in the order given (readStoredCharges()
 * gives them oldest first).
 */
export function tookReturningDiscountAtBooking(
  charges: readonly { kind: string; snapshot: unknown; created_at?: string }[],
): boolean {
  let newest: { at: number; index: number; took: boolean } | null = null;
  charges.forEach((c, index) => {
    if (c.kind !== "difference" || c.snapshot === null || typeof c.snapshot !== "object") return;
    const took = (c.snapshot as { returning_discount_at_booking?: unknown })
      .returning_discount_at_booking;
    if (typeof took !== "boolean") return;
    const at = c.created_at === undefined ? Number.NEGATIVE_INFINITY : Date.parse(c.created_at);
    if (!newest || at > newest.at || (at === newest.at && index > newest.index))
      newest = { at, index, took };
  });
  if (newest) return (newest as { took: boolean }).took;
  return charges.some((c) => {
    if (c.kind !== "booking" && c.kind !== "period" && c.kind !== "addition") return false;
    if (c.snapshot === null || typeof c.snapshot !== "object") return false;
    try {
      return upgradeSnapshot(c.snapshot).returning_discount_at_booking === true;
    } catch {
      // Not a quote snapshot (a hand-made charge): it says nothing.
      return false;
    }
  });
}

/**
 * What a re-price that puts a coupon on the order refuses, if anything,
 * judged in this order (re-check of PR 116, finding 3):
 *
 * - coupon_not_valid: the coupon's own rules refuse it (switched off,
 *   archived, expired, used up, not these products...): planBookedCharges()
 *   answered "refused". A coupon that is good but loses to the returning
 *   discount is "decided", not refused.
 * - coupon_not_combinable_with_returning (case 5, Mark, 5 Dec 2026, option
 *   A): the booking took the returning discount, so a coupon that can't be
 *   combined with it is refused, whichever would be bigger; the order keeps
 *   the discount. swap_order_coupon() refuses it too. Not on a draft: it is
 *   not a booking yet, and a draft's re-price decides again (finding 1).
 */
export function couponChangeRefusal(a: {
  /** The change gives a code (a coupon swap, not a removal). */
  couponGiven: boolean;
  /** The coupon's rules refused it. */
  refused: boolean;
  draft: boolean;
  /** The booking took the returning discount (tookReturningDiscountAtBooking()). */
  returning: boolean;
  /** The coupon's with_returning_discount; null when no coupon was found. */
  combinable: boolean | null;
}): "coupon_not_valid" | "coupon_not_combinable_with_returning" | null {
  if (!a.couponGiven) return null;
  // Its own validity first (finding 3): a coupon that no longer applies
  // says so, whatever it would combine with.
  if (a.refused) return "coupon_not_valid";
  if (!a.draft && a.returning && a.combinable === false)
    return "coupon_not_combinable_with_returning";
  return null;
}

/** How repriceBooking() priced an edit: as a draft, or as booked (held or booked). */
export type PricedAs = "draft" | "booked";

export type Repriced = {
  replace: { charge_id: string; allocated: string }[];
  charges: (SentCharge | ReturnType<typeof bookingChargeOf> | AdditionCharge | RentalChargeRequest)[];
  /** The coupon's new amount (undefined: the order has no coupon). Null: it no longer applies. */
  couponAmount?: string | null;
  /**
   * A date change takes the draft's coupon off the order: the returning-
   * customer discount is strictly bigger (issue 243). Sent to
   * change_rental_dates() as coupon_off; a null amount alone is refused.
   * Reserve and Hold of a draft the same (issue 119), to hold_order() and
   * reserve_order().
   */
  couponOff?: true;
  /**
   * A change of dates on a held or booked order keeps its own coupon as
   * booked although the SHOP switched it off, archived it, turned its
   * "Accept coupons" off or took the order's channel off it (issue 299,
   * Mark, 17 Dec 2026, Q5 B + C). Sent to change_rental_dates() as
   * coupon_kept_as_booked, only when such a change was set aside (answer 6).
   */
  couponKeptAsBooked?: true;
  /**
   * A change of dates on a held or booked order takes its own coupon off:
   * the CUSTOMER's new dates break its own rules (minimum days or spend,
   * pickup dates, nothing left for it to cover). Its use is given back.
   * Shown in the preview; sent to change_rental_dates() as coupon_dropped
   * beside a null amount (issue 299).
   */
  couponDropped?: true;
  /**
   * An added rental's change of dates on a held or booked order with a
   * coupon (issue 303, Mark, 18 Dec 2026, Q1 A): the coupon was not decided
   * and stays as it is. Sent to change_rental_dates() as coupon_untouched,
   * with no coupon amount.
   */
  couponUntouched?: true;
  /**
   * A cancel on a draft takes the coupon off (a null amount) because the
   * returning-customer discount is bigger on what stays, not because the
   * coupon doesn't fit it. For the dialog's words; never sent.
   */
  couponBeaten?: true;
  /**
   * For swap_order_coupon, and for Reserve and Hold (issue 119): the coupon
   * and what it took, or null for none.
   */
  coupon?: { coupon_id: string; amount: string } | null;
  /** The new total of what was re-priced. */
  total: number;
  /** The old total of the charges replaced. */
  was: number;
  /**
   * The status this was priced under (issue 133): "draft" (the whole order,
   * the discount decided again) or "booked" (any other status). Sent to the
   * order function as `priced_as`, which answers status_changed, with
   * nothing written, when the order is no longer priced that way.
   */
  pricedAs: PricedAs;
  /**
   * Rentals with a staff price change this re-price makes shorter: the
   * dialog asks what to do with the special price (Mark, 4 Dec 2026,
   * decision 2), and says what it was.
   */
  special?: SpecialPrice[];
};

/** A rental's special price as the shortening dialog says it. */
/**
 * The refusals of a held or booked order's own coupon that its new dates
 * make (issue 299): the coupon comes off instead. Everything else the shop
 * changes is set aside (asBooked), or still refused.
 */
const BROKEN_BY_DATES: ReadonlySet<CouponRefusal> = new Set<CouponRefusal>([
  "not_these_products",
  "wrong_dates",
  "too_short",
  "below_minimum",
]);

/**
 * How the order is priced now, read fresh (issue 299, item 2): a Confirm
 * whose re-price refuses answers status_changed first when this is not
 * how the preview was priced. Null: no such order.
 */
export async function pricedAsNow(ctx: ChangeContext): Promise<PricedAs | null> {
  const found = await rows<{ status: string }>(
    ctx.db.from("orders").select("status").eq("tenant_id", ctx.tenantId).eq("id", ctx.orderId),
  );
  if (!found[0]) return null;
  return found[0].status === "draft" ? "draft" : "booked";
}

export type SpecialPrice = {
  rentalId: string;
  /** What the rental came to with the change (minor units). */
  amount: number;
  /** Its days as booked. */
  days: number;
  /** The percentage off, in basis points. */
  percentBp: number;
};

/**
 * What to do with a shorter rental's special price (decision 2): the
 * standard price for the days used (the default), the same percentage off
 * them, or a new price (staff_can_change_price, a reason optional).
 */
export type PriceChoice = "recalculate" | "keep" | { amount: number; reason: string };

/**
 * What happens to a shorter rental's own price while staff have chosen
 * nothing: a lower one was for the longer rental, so the standard price; one
 * above the list is kept (one-order-page plan, 14.3, rows 18 and 20).
 */
const defaultChoice = (ratio: { num: bigint }): PriceChoice => (ratio.num < ZERO ? "keep" : "recalculate");

type Change = {
  /** For a rental with a staff price change made shorter: the choice (none: defaultChoice()). */
  priceChoice?: ReadonlyMap<string, PriceChoice>;
  /** New dates by rental (change_rental_dates). */
  dates?: ReadonlyMap<string, { start: Date; end: Date }>;
  /** Rentals cancelled (cancel_rental: the rental and its extras). */
  cancel?: readonly string[];
  /**
   * Reserve or Hold of a draft (issue 119): the whole draft priced again at
   * this moment, its discounts decided again, the order's own coupon kept
   * or taken off (couponOff) as on a change of dates.
   */
  reserve?: true;
  /** swap_order_coupon: the new code (empty: none). Undefined: the order's own. */
  couponCode?: string | null;
};

/**
 * An edit of the booking (stage 5's change_rental_dates, cancel_rental,
 * swap_order_coupon): the charges billing the rentals changed (and every
 * rental those bill: repricedSet) priced again as they now stand, the
 * coupon decided again on them. Without money on them they are voided and
 * issued again (a long rental again in month charges: planBookedCharges);
 * with money, editCharges() keeps them and sends the difference.
 *
 * A staff price change survives (Mark, 4 Dec 2026; review of PR 110, S1):
 * each re-priced line of a rental whose change these charges hold gets the
 * same percentage off its new price, sent as carried
 * (lib/price-change-carry.ts); the database checks the percentage and
 * keeps who made the change. Otherwise a line is priced at today's prices.
 */
export async function repriceBooking(
  ctx: ChangeContext,
  change: Change,
): Promise<Built<{ repriced: Repriced }> | BuildRefused> {
  const stored = await readStoredCharges(ctx.tenantId, ctx.orderId, ctx.db);
  // The order's coupon, customer, channel and status, read once here: the
  // status decides "draft" below, never the context's copy, which was read
  // when the page loaded (issue 122).
  const orders = await rows<OrderRead>(
    ctx.db
      .from("orders")
      .select("coupon_id, customer_id, channel, status")
      .eq("tenant_id", ctx.tenantId)
      .eq("id", ctx.orderId),
  );
  const read = { stored, order: orders[0] };
  const rules = storedRules(ctx.rules);
  // A decision with no difference to carry it (the same total; Fable's
  // review of PR 132): a ฿0 difference stores it (withFlagKept()), worked
  // out once over everything this re-price sends.
  const flagKept = (
    replace: Repriced["replace"],
    charges: Repriced["charges"],
    took: boolean,
  ): Repriced["charges"] => withFlagKept(stored, replace, charges, took, ctx.now, rules);

  // Issue 315 (Mark, 18 Dec 2026): an added rental never gets the booking's
  // coupon, also when it is changed in one request with the booked rental.
  // On a held or booked order, a change of dates or a cancel whose charges
  // hold both a booked part and an added part (repricedParts(): the split
  // is repricedSet()'s closure) prices each part the way it is priced when
  // changed alone, and sends the two as one request: "moved together" is
  // "A alone" plus "B alone". The booked part decides the coupon; the added
  // part takes none, stays an addition, and says nothing of the coupon. A
  // draft is decided whole (issue 122).
  //
  // Issue 320 (Mark, 19 Dec 2026): a coupon swap on a held order splits the
  // same way, over every rental of the order. The new coupon prices the
  // booked part alone; the added part is not re-priced and not sent (its
  // charges keep their ids, kinds, prices and payments).
  const swap = change.couponCode !== undefined;
  const split =
    read.order?.status !== "draft" && !change.reserve
      ? repricedParts(
          stored.map((c) => ({
            id: c.id,
            kind: c.kind,
            rentalIds: c.lines.map((l) => l.rental_id),
          })),
          swap
            ? ctx.rentals.map((r) => r.id)
            : [...(change.dates ? [...change.dates.keys()] : []), ...(change.cancel ?? [])],
        )
      : null;
  const both = split !== null && split.booked.chargeIds.length > 0 && split.added.chargeIds.length > 0;
  if (swap && split && both) {
    // A booked part with no rental left to price (the booked rental was
    // cancelled, its paid charge kept) counts as absent: the order is
    // priced whole below, the coupon on what is left (Q4, option b).
    const left = ctx.rentals.some((r) => split.booked.rentalIds.includes(r.id) && r.status !== "canceled");
    if (left) {
      const booked = await repricePart(ctx, change, read, split.booked.rentalIds);
      if (!booked.ok) return booked;
      const b = booked.repriced;
      // The dialog shows the whole order (Was and Now): the added part's
      // charges as they are stored, on both sides. Never on the whole
      // re-price below, which prices them itself.
      const untouched = stored
        .filter((c) => split.added.chargeIds.includes(c.id))
        .reduce((sum, c) => sum + Number(c.total), 0);
      return {
        ok: true,
        repriced: {
          ...b,
          charges: flagKept(b.replace, b.charges, booked.took),
          total: b.total + untouched,
          was: b.was + untouched,
        },
      };
    }
  }
  if (swap || !split || !both) {
    const whole = await repricePart(ctx, change, read);
    if (!whole.ok) return whole;
    const { repriced, took } = whole;
    return { ok: true, repriced: { ...repriced, charges: flagKept(repriced.replace, repriced.charges, took) } };
  }
  /** The change, for the rentals of one part only. */
  const only = (rentalIds: readonly string[]): Change => ({
    ...change,
    ...(change.dates
      ? { dates: new Map([...change.dates].filter(([id]) => rentalIds.includes(id))) }
      : {}),
    ...(change.cancel ? { cancel: change.cancel.filter((id) => rentalIds.includes(id)) } : {}),
  });
  const booked = await repricePart(ctx, only(split.booked.rentalIds), read);
  if (!booked.ok) return booked;
  const added = await repricePart(ctx, only(split.added.rentalIds), read);
  if (!added.ok) return added;
  const b = booked.repriced;
  const a = added.repriced;
  const replace = [...b.replace, ...a.replace];
  const special = [...(b.special ?? []), ...(a.special ?? [])];
  return {
    ok: true,
    repriced: {
      replace,
      // The returning-discount flag is the booking's, the same for both
      // parts of a held or booked order.
      charges: flagKept(replace, [...b.charges, ...a.charges], booked.took),
      // The coupon's keys are the booked part's: the added part's
      // "untouched" is not sent beside an amount.
      ...(b.couponAmount !== undefined ? { couponAmount: b.couponAmount } : {}),
      ...(b.couponDropped ? { couponDropped: true as const } : {}),
      ...(b.couponKeptAsBooked ? { couponKeptAsBooked: true as const } : {}),
      total: b.total + a.total,
      was: b.was + a.was,
      pricedAs: b.pricedAs,
      ...(special.length ? { special } : {}),
    },
  };
}

/** The charges of what happened to a rental after its pickup, its days added or its bike changed. */
const LATER_KINDS: readonly string[] = ["extension", "swap"];

/** The order as repriceBooking() reads it. */
type OrderRead = {
  coupon_id: string | null;
  customer_id: string | null;
  channel: string;
  status: string;
};

/**
 * One part of a re-price (repriceBooking()): the charges billing the
 * rentals changed and every rental those bill, priced again. Its charges
 * are returned before withFlagKept(), with `took` (the returning-discount
 * flag they carry), so the caller works the flag out once.
 */
async function repricePart(
  ctx: ChangeContext,
  change: Change,
  read: { stored: Awaited<ReturnType<typeof readStoredCharges>>; order: OrderRead | undefined },
  /** A coupon swap of a held order's booked part (issue 320): its rentals, in place of every rental of the order. */
  bookedPart?: readonly string[],
): Promise<Built<{ repriced: Repriced; took: boolean }> | BuildRefused> {
  const { stored, order } = read;
  const batchOf = await chargeBatches(ctx);
  const changed = [
    ...(change.dates ? [...change.dates.keys()] : []),
    ...(change.cancel ?? []),
  ];
  // A draft is re-decided on every re-price (Mark, 5 Dec 2026, re-check of
  // PR 116, finding 1): the whole order, so that one decision (the coupon
  // or the returning-customer discount, the bigger) stands on every charge.
  const draft = order?.status === "draft";
  const pricedAs: PricedAs = draft ? "draft" : "booked";
  const all = change.couponCode !== undefined || draft;
  const set = repricedSet(
    stored.map((c) => ({
      id: c.id,
      kind: c.kind,
      rentalIds: c.lines.map((l) => l.rental_id),
    })),
    all ? (bookedPart ?? ctx.rentals.map((r) => r.id)) : changed,
  );
  // What an extension or a swap charged stands by itself, beside the booked
  // days, as long as its rental isn't changed. When the rental's own dates
  // change, or it is canceled (its pickup undone since), its days are all
  // priced here, or none of them: those charges are then re-priced too.
  const laterOwn = (c: { kind: string; lines: readonly { rental_id: string | null }[] }) =>
    LATER_KINDS.includes(c.kind) && c.lines.some((l) => l.rental_id !== null && changed.includes(l.rental_id));
  const current = stored.filter((c) => set.chargeIds.includes(c.id) || laterOwn(c));
  const cancelled = new Set(change.cancel ?? []);
  const priceable = ctx.rentals.filter(
    (r) =>
      set.rentalIds.includes(r.id) &&
      r.status !== "canceled" &&
      !cancelled.has(r.id),
  );
  const was = current.reduce((s, c) => s + Number(c.total), 0);
  const returning = tookReturningDiscountAtBooking(stored);
  // Issue 303 (Mark, 18 Dec 2026, Q1 A): an added rental never touches the
  // order's coupon. On a held or booked order whose re-priced charges hold
  // no booking charge (an added rental's change of dates or cancel), the
  // charges are priced with no coupon and the returning-customer discount as
  // the booking took it; the coupon is not decided at all (not read, not
  // judged), and its amount and use are left as they are: Change dates
  // sends coupon_untouched, Cancel sends no coupon key.
  const additionOnly = !draft && !all && !current.some((c) => c.kind === "booking");

  // The order's coupon, its code, and its uses less this order's own. The
  // order's own code is read on a swap too: entered again, it keeps the
  // coupon on a tie (issue 278).
  let ownCode: string | null = null;
  if (order?.coupon_id) {
    const found = await readCouponsById(
      ctx.db as unknown as CouponListDb,
      ctx.tenantId,
      [order.coupon_id],
    );
    ownCode = found.get(order.coupon_id)?.coupon?.code ?? null;
  }
  const code = additionOnly ? null : change.couponCode !== undefined ? change.couponCode : ownCode;
  const hadCoupon = Boolean(order?.coupon_id);

  if (priceable.length === 0) {
    const edit = editCharges(
      current,
      null,
      (id) => rentalIndexOf(ctx, id),
      ctx.now.toISOString(),
      storedRules(ctx.rules),
    );
    return {
      ok: true,
      repriced: {
        ...edit,
        // Nothing was decided (no rental left to price): the flag as it was.
        charges: flagged(edit.charges, returning),
        // An added rental's cancel leaves the coupon as it is (issue 303):
        // no amount, so cancel_rental() gets no coupon key.
        ...(hadCoupon && !additionOnly ? { couponAmount: null } : {}),
        total: 0,
        was,
        pricedAs,
      },
      took: returning,
    };
  }

  const datesOf = (r: RentalRow) =>
    change.dates?.get(r.id) ?? {
      start: new Date(r.starts_at),
      end: new Date(r.ends_at),
    };
  // The days to be priced, and at which price (lib/booked-lines.ts; Mark,
  // 24 Dec 2026). A rental whose dates don't change here keeps the days and
  // the price its own booked lines bill: price list, seasons and VAT rate as
  // booked, whatever the shop has changed since. One that only becomes
  // longer keeps them too, and pays today's price for the added time alone.
  // Dates that move or become shorter are priced on today's list, and so is
  // everything on a draft: nothing of it is booked yet.
  //
  // A rental handed over, extended or swapped goes by its lines' own days:
  // its end date counts the days an extension has already charged. Another
  // one's lines must say its dates.
  const settled = (r: RentalRow) =>
    r.picked_up_at !== null ||
    stored.some((c) => LATER_KINDS.includes(c.kind) && c.lines.some((l) => l.rental_id === r.id));
  const asBookedLines = new Map<string, BookedLine>();
  const bookedDays = new Map<string, { start: Date; end: Date }>();
  for (const r of priceable) {
    if (draft || change.reserve) continue;
    const [starts, ends] = [Date.parse(r.starts_at), Date.parse(r.ends_at)];
    const asked = change.dates?.get(r.id);
    const longer = asked !== undefined && asked.start.getTime() === starts && asked.end.getTime() > ends;
    if (asked && !longer && (asked.start.getTime() !== starts || asked.end.getTime() !== ends)) continue;
    const id = String(rentalIndexOf(ctx, r.id));
    const inForce = linesInForce(current, batchOf, r.id);
    const days = daysOf(inForce);
    const itsDates = days?.start.getTime() === starts && days.end.getTime() === ends;
    if (!days || (!itsDates && (asked || !settled(r)))) continue;
    if (!longer) bookedDays.set(id, days);
    // Without a full copy of its price: today's price for those days.
    const own = bookedLineOf(inForce, r.quantity);
    if (own) asBookedLines.set(id, own);
  }
  const lines: LineRequest[] = priceable.map((r) => {
    const parent =
      r.parent_rental_id && priceable.some((p) => p.id === r.parent_rental_id)
        ? String(rentalIndexOf(ctx, r.parent_rental_id))
        : null;
    const id = String(rentalIndexOf(ctx, r.id));
    const d = bookedDays.get(id) ?? datesOf(r);
    return {
      id,
      productId: r.product_id,
      quantity: r.quantity,
      span: span(ctx, d.start, d.end),
      extraOf: parent,
    };
  });
  const pricing = await readPricing(ctx, priceable.map((r) => r.product_id));
  const todays = quoteInputFor(pricing, lines);
  const seasonsNow = seasonsOf(pricing.seasons).map((rule, i) => ({ ...rule, name: pricing.seasons[i].name }));
  for (const line of todays.lines) {
    const own = asBookedLines.get(line.id);
    if (!own || line.span.end.getTime() <= own.parts[own.parts.length - 1].end.getTime()) continue;
    // No price today for the added time: the line has none.
    if (line.pricing === null) asBookedLines.delete(line.id);
    else asBookedLines.set(line.id, lengthened(own, line, seasonsNow));
  }
  const kept = usableBooked(lines, asBookedLines, pricing.settings?.tax_inclusive ?? true);
  const found = codeGiven(code)
    ? await readCoupon(ctx.db as unknown as CouponDb, ctx.tenantId, code, {
        bookingId: ctx.orderId,
        customerId: order?.customer_id ?? null,
      })
    : null;
  // The coupon already on the order, not one a swap is putting on.
  const ownCoupon = change.couponCode === undefined && hadCoupon && !additionOnly;
  // A coupon the order's own code finds that is not the order's coupon
  // (its code given to a new coupon after the order's was archived).
  const reused = Boolean(ownCoupon && found?.coupon && found.coupon.id !== order?.coupon_id);
  // The order's own coupon is found again by its code. A draft holds no
  // use, so once it is archived and its code given to a new coupon, the
  // code finds the new one (Fable's review of PR 297, point 2). For Change
  // dates and Reserve or Hold that is the order's own coupon gone:
  // coupon_not_valid, nothing sent (Q1 a), as for one switched off. Its id
  // is the order's coupon_id, read above with the order.
  if ((change.dates || change.reserve) && reused)
    return { ok: false, reason: "coupon_not_valid" };
  // Cancel the same way round (issue 299, item 3; #267 Q3 a): the new
  // coupon is never priced in the order's coupon's place, so the order's
  // coupon is dropped, as taking it off first would.
  const usable = reused && found ? { ...found, coupon: null, uses: null } : found;
  // A held or booked order's own coupon is kept as booked (issue 267, Mark,
  // 17 Dec 2026, Q2 b): it was valid, and had a use, when the booking was
  // made, so its dates (valid from, valid to) and its uses (in total and per
  // customer) are not judged again on a later edit. Everything else is: its
  // switch, its archive, the shop's "Accept coupons", its products, its
  // pickup dates, minimum days and minimum spend on the dates as they now
  // stand. Only the order's own coupon: a code Change coupon puts on is
  // judged in full, and a draft is not booked yet.
  //
  // Issue 299 (Mark, 17 Dec 2026, Q5 B + C): what the SHOP switched since
  // the booking is set aside too, and the coupon kept as booked: switched
  // off, archived, the shop's "Accept coupons" off, the order's channel
  // taken off the coupon. Its terms (products, pickup dates, minimum days
  // and spend, amount) are judged as they stand now (answer 1); a coupon
  // they refuse on the customer's new dates comes off (couponDropped).
  //
  // Only when the re-priced charges include the booking charge (Fable's
  // review of PR 302, Mark, 17 Dec 2026): a change of dates on an added
  // rental re-prices that addition's charge alone, which can't judge the
  // order's coupon; there everything answers as before issue 299 (setAside
  // null: nothing set aside, nothing kept or dropped).
  const ownRow = ownCoupon && !draft && usable?.coupon ? usable.coupon : null;
  const bookingRepriced = current.some((c) => c.kind === "booking");
  const setAside = bookingRepriced ? ownRow : null;
  const orderChannel = couponChannelFor((order?.channel ?? "walk_in") as "walk_in");
  const couponsOn = pricing.settings?.coupons_enabled ?? false;
  const channelTaken = Boolean(setAside && orderChannel !== null && !setAside.channels.includes(orderChannel));
  const shopChanged = Boolean(setAside && (!setAside.active || setAside.archived || !couponsOn || channelTaken));
  const asBooked =
    ownRow && usable
      ? {
          ...usable,
          coupon: {
            ...ownRow,
            valid_from: null,
            valid_to: null,
            max_uses: null,
            max_uses_per_customer: null,
            ...(setAside
              ? {
                  active: true,
                  archived: false,
                  channels: channelTaken && orderChannel ? [...setAside.channels, orderChannel] : setAside.channels,
                }
              : {}),
          },
        }
      : usable;
  // Booked with both discounts, the coupon since set to "can't be combined"
  // (issue 243, Mark, 16 Dec 2026): a date change keeps both, as booked,
  // and so does a cancel (issue 278 item 3, Mark, 18 Dec 2026, Q3).
  const coupon =
    ownCoupon && (change.dates || change.cancel) && !draft && returning && asBooked?.coupon
      ? { ...asBooked, coupon: { ...asBooked.coupon, with_returning_discount: true } }
      : asBooked;
  const request = discountRequestOf({
    pricing,
    quote: withBooked(todays, kept),
    now: ctx.now,
    timeZone: ctx.timeZone,
    channel: (order?.channel ?? "walk_in") as "walk_in",
    code,
    coupon,
    // The returning-customer discount as the booking had it (Mark, 5 Dec
    // 2026): given only when the booking took it (its snapshot says so),
    // never added afterwards, whatever the customer has returned since,
    // this order's own rentals included, and whatever coupon is removed.
    // The count stands for "took it" under the shop's settings now; it is
    // never a fresh count. A draft is not booked yet: it is decided again
    // from the customer's completed rentals at this moment (finding 1).
    completedRentals: draft
      ? (ctx.read.customer?.completed_rentals ?? 0)
      : returning
        ? (pricing.settings?.returning_rentals_needed ?? 1)
        : 0,
  });
  // A booked line says its own type: its product may have no price any more.
  request.productTypes = {
    ...request.productTypes,
    ...Object.fromEntries([...kept.booked].map(([id, b]) => [id, [...b.products.values()][0].type])),
  };
  // The shop's "Accept coupons" off is set aside for the order's own coupon
  // kept as booked (issue 299): the switch only ever stops a coupon.
  if (setAside && !couponsOn) request.quote = { ...request.quote, couponsEnabled: true };
  // The order asked its deposit once, on its booking charge (plan §6.4).
  // Re-pricing charges that are not the booking charge (an added rental's)
  // asks only what an addition would (addedDeposit()); re-pricing the
  // booking charge asks the order's deposit again in its place. So does a
  // coupon swap on a held order with no booking charge left (its booked
  // rental was cancelled), when what is left has no money on it: what the
  // swap sends is stored as the booking charge (below), and carries the
  // order's deposit from the swap on (issue 320, Q4), not from its next
  // change of dates. With money on what is left, its charge stays as it
  // is (an addition), a difference is sent beside it, and no deposit is
  // asked (pinned as it behaves today; a follow-up to issue 320).
  //
  // The deposit asked stays as it was booked (Mark, 24 Dec 2026): the
  // setting the charge was made with, and each bike's own, not the shop's
  // of today. A draft's is today's.
  const becomesBooking = !draft && change.couponCode !== undefined;
  const asking = draft
    ? undefined
    : (current.filter((c) => c.kind === "booking").at(-1) ?? current.filter((c) => c.kind === "addition").at(-1));
  const depositAsked =
    asking && !(becomesBooking && asking.kind !== "booking")
      ? bookedDepositOf(
          asking,
          current.filter((c) => batchOf(c.id) === batchOf(asking.id)),
          request.quote.deposit.shop,
        )
      : null;
  if (depositAsked) {
    const perBike = new Map(
      priceable.map((r) => [
        String(rentalIndexOf(ctx, r.id)),
        linesInForce(current, batchOf, r.id).reduce((sum, l) => sum + BigInt(l.deposit), ZERO),
      ]),
    );
    request.quote = {
      ...request.quote,
      deposit: { ...request.quote.deposit, shop: depositAsked },
      lines:
        depositAsked.mode === "per_product"
          ? request.quote.lines.map((l) => ({ ...l, deposit: perBike.get(l.id) ?? l.deposit }))
          : request.quote.lines,
    };
  }
  if (!current.some((c) => c.kind === "booking") && !becomesBooking) {
    const plain = priced({ ...request.quote, deposit: { shop: { mode: "none" } } });
    if (!plain.ok) return plain;
    request.quote = {
      ...request.quote,
      deposit: {
        // The sum an addition asked, kept as it is.
        shop:
          depositAsked?.mode === "fixed_per_order"
            ? depositAsked
            : addedDeposit(
                request.quote.deposit.shop,
                plain.lines
                  .filter((l) => request.productTypes[l.id] === "vehicle")
                  .map((l) => ({ amount: l.amount, taxRateBp: l.taxRateBp })),
                request.quote.taxInclusive,
              ),
      },
    };
  }
  const whole = priced(request.quote);
  if (!whole.ok) return whole;
  const plan = planBookedCharges(request);
  if (plan.outcome === "cant_price")
    return { ok: false, reason: "cant_be_priced" };
  // The code no longer applies: a date change is then refused by the
  // database (coupon_not_valid); a cancel gives the use back; a coupon swap
  // names the refusal (couponChangeRefusal()).
  const refusal = couponChangeRefusal({
    couponGiven: change.couponCode !== undefined && codeGiven(change.couponCode),
    refused: plan.outcome === "refused",
    draft,
    returning,
    combinable: coupon?.coupon ? coupon.coupon.with_returning_discount : null,
  });
  if (refusal) return { ok: false, reason: refusal };
  // Reserve or Hold (issue 119, Mark 17 Dec 2026, Q4): the draft's own
  // coupon refused by its own rules (switched off, archived, expired, used
  // up...) is coupon_not_valid, with nothing sent, as the database would
  // have answered it. (Change dates is refused below, with every other way
  // its own coupon is not applied: issue 267.)
  if (change.reserve && hadCoupon && plan.outcome === "refused")
    return { ok: false, reason: "coupon_not_valid" };
  const normal =
    plan.outcome === "planned"
      ? plan
      : planBookedCharges({ ...request, coupon: null });
  if (normal.outcome !== "planned")
    return { ok: false, reason: "cant_be_priced" };
  // A staff price change on a rental these charges hold (Mark, 4 Dec 2026;
  // S1, decision 2). Same length or longer: carried, the same percentage
  // off each new line, without asking. Shorter (fewer days): as staff
  // choose (none chosen: defaultChoice()), the standard price ("recalculate",
  // the change dropped), the same percentage ("keep"), or a new price spread over
  // the months as New order spreads one (decision 1).
  const carry = changesToCarry(
    await changedLines(ctx),
    current.map((c) => c.id),
    (id) => String(rentalIndexOf(ctx, id)),
  );
  // A rental whose own dates stay keeps each month's own price (one order
  // page, 14.4): a month can have one that the others haven't.
  const ownMonths = new Map(
    priceable
      .filter((r) => !change.dates?.has(r.id))
      .map((r) => [String(rentalIndexOf(ctx, r.id)), linesInForce(current, batchOf, r.id)]),
  );
  const special: SpecialPrice[] = [];
  const dropped = new Set<string>();
  const renewed = new Map<string, { amount: bigint; reason: string }>();
  for (const r of priceable) {
    const id = String(rentalIndexOf(ctx, r.id));
    const ratio = carry.get(id);
    const asked = change.dates?.get(r.id);
    if (!ratio || !asked) continue;
    // Fewer rental days (Mark, 4 Dec 2026): counted by the order's charge
    // rules, as edit_charges() counts them (charged_days(), CR2); a move
    // within the same number of days carries the price without asking.
    const daysOf = (start: Date, end: Date) =>
      start.getTime() < end.getTime()
        ? rentalDays(start, end, { timeZone: ctx.timeZone, rules: ctx.rules })
        : 0;
    const wasDays = daysOf(new Date(r.starts_at), new Date(r.ends_at));
    if (daysOf(asked.start, asked.end) >= wasDays) continue;
    const lines = current.flatMap((c) => c.lines).filter((l) => l.rental_id === r.id && l.kind === "period");
    special.push({
      rentalId: r.id,
      amount: lines.reduce((sum, l) => sum + Number(l.amount), 0),
      days: wasDays,
      percentBp: basisPoints(ratio.num, ratio.den),
    });
    const choice = change.priceChoice?.get(r.id) ?? defaultChoice(ratio);
    if (choice === "keep") continue;
    carry.delete(id);
    if (choice === "recalculate") dropped.add(id);
    else renewed.set(id, { amount: BigInt(choice.amount), reason: choice.reason.trim() });
  }

  /**
   * The charges a decided plan would be stored as: the staff price changes
   * on them (carried, kept, or a new price), each line's snapshot, and
   * their total. price_over_limit: a new price above eleven times what the
   * line comes to under this plan.
   */
  const storedOf = (plan: Extract<typeof normal, { outcome: "planned" }>) => {
    // Carried forward unchanged: the next re-price and addition read it.
    // A draft's is this re-price's own decision (finding 1).
    const took = draft ? tookReturningDiscount(plan.decision) : returning;
    const today = snapshotContextFor(pricing, lines, {
      pricedAt: ctx.now,
      returningDiscountAtBooking: took,
      coupons: plan.decision.coupons,
    });
    const context = {
      ...today,
      lines: {
        ...today.lines,
        ...Object.fromEntries(
          [...kept.booked].map(([id, b]) => {
            const as = [...b.products.values()][0];
            return [id, { productName: as.name, productType: as.type, taxProfile: b.taxProfile }];
          }),
        ),
      },
    };
    // A new price: its total off spread over the charges (each line's price
    // there before it), as planStaffBooking() spreads one.
    const droppedHere = new Set(dropped);
    const renewedOffs = new Map<string, bigint[]>();
    const renewedRatios = new Map<string, { num: bigint; den: bigint }>();
    for (const [id, asked] of renewed) {
      const bases = plan.charges.map((c) => {
        const q = priced(c.quote);
        return q.ok ? q.lines.filter((l) => l.id === id).reduce((sum, l) => sum + l.amount, ZERO) : ZERO;
      });
      const now = bases.reduce((sum, b) => sum + b, ZERO);
      if (asked.amount < ZERO) return { ok: false as const, reason: "invalid_request" as const };
      if (asked.amount > now * (MOST_ADDED + BigInt(1)))
        return { ok: false as const, reason: "price_over_limit" as const };
      if (asked.amount === now) {
        droppedHere.add(id);
        continue;
      }
      renewedRatios.set(id, { num: now - asked.amount, den: now });
      renewedOffs.set(id, spreadPriceChange(bases, now - asked.amount));
    }
    const planned = plan.charges.map((c, index) => {
      const renewedDiscounts: Discount[] = [...renewedOffs]
        .filter(([, offs]) => offs[index] !== ZERO)
        .map(([id, offs]) => ({
          id: `price_change_${id}`,
          source: "staff" as const,
          lines: [id],
          amount: offs[index],
        }));
      const carried = carryOnto(
        renewedDiscounts.length
          ? { ...c.quote, discounts: [...(c.quote.discounts ?? []), ...renewedDiscounts] }
          : c.quote,
        ownRatios(c.quote.lines, ownMonths, carry),
      );
      const snapshot = snapshotQuote(carried.input, context);
      // An added rental's charge re-priced alone stays an addition (issue
      // 303, Q2): stored as a second booking charge it would ask the
      // order's deposit again on its next re-price.
      const built =
        c.kind === "booking"
          ? additionOnly
            ? { ...bookingChargeOf(snapshot, (id) => Number(id)), kind: "addition" as const }
            : bookingChargeOf(snapshot, (id) => Number(id))
          : periodChargeOf(snapshot, (id) => Number(id), c.dueAt.toISOString());
      const builtLines = built.lines as Record<string, unknown>[];
      markCarried(builtLines, carried.offs);
      markOwn(builtLines, ownMonths, carry);
      nameProducts(builtLines, kept.booked);
      markChoice(builtLines, droppedHere, renewedRatios, renewed);
      return built;
    });
    return {
      ok: true as const,
      planned,
      total: planned.reduce((s, c) => s + Number(c.total), 0),
      took,
      /** A new price that differs from what the line comes to here. */
      renewed: renewedRatios.size > 0,
    };
  };

  // Issue 278 (Mark, 16 Dec 2026): on a draft holding a staff price change
  // that survives this re-price (carried, kept, or a new price), a coupon
  // that can't be combined with the returning-customer discount and that
  // discount are compared on the prices as the charges would be stored,
  // after the change, never on list prices. A
  // staff price change comes off after every other discount, so the two
  // can come out the other way round: a ฿170 coupon on bike B beside bike A
  // changed from ฿900 to ฿450 is ฿1,180 against ฿1,215. Both ways are
  // priced and stored here; the one that leaves less to pay is kept.
  //
  // A tie keeps the coupon when it is the order's own (issue 243, on a
  // change of dates or a cancel nothing changes silently: the returning
  // discount takes the coupon off only when it is strictly bigger), when a
  // swap enters the order's own code again, and on a draft holding a
  // payment (Mark, 5 Dec 2026, issue 122, option b: the decision paid was
  // the coupon's; the paid charge keeps its snapshot and an unchanged total
  // writes no difference, so the other decision would have nowhere to be
  // kept). A new code on a swap ties as at any booking: the returning
  // discount wins and the coupon is not used.
  //
  // A new price may be above what the line comes to there (Mark, 25 Dec
  // 2026, in place of decision 2 of 16 Dec); a way where it is more than
  // eleven times that is not on offer; both: price_over_limit.
  //
  // With no staff change surviving, the decision is main's exactly (Fable's
  // review of PR 286, items 1 and 2): a booking billed in more than one
  // charge rounds a percentage and VAT per charge, so stored totals can tie
  // or cross where the whole quote does not (2 months at ฿3,005 with VAT
  // added and a ฿601 code: ฿5,787.63 both ways as one quote, ฿5,787.63
  // against ฿5,787.64 stored). The order's own code entered again then
  // ties as any new code does. A new price equal to what the line comes
  // to is no change (the coordinator's read of d75ca9a); a line's price is
  // what it comes to in that way, after the coupon or the returning
  // discount, so a price can be the line's in one way and not the other:
  // the comparison runs when a change survives in either.
  const paidDraft = draft && current.some((c) => BigInt(c.allocated) !== ZERO);
  const sameCode =
    change.couponCode !== undefined &&
    ownCode !== null &&
    codeGiven(change.couponCode) &&
    normalizeCouponCode(change.couponCode) === normalizeCouponCode(ownCode);
  const couponOnTie = ownCoupon || sameCode || (paidDraft && !returning);
  // Carried, or a new price that may survive (decided below, per way).
  let staffChange = carry.size > 0 || renewed.size > 0;
  const separate =
    staffChange &&
    draft &&
    plan.outcome === "planned" &&
    coupon?.coupon !== undefined &&
    coupon?.coupon !== null &&
    coupon.coupon.with_returning_discount === false;
  const byCoupon = separate ? planBookedCharges({ ...request, returningCustomer: null }) : null;
  const plainReturning = separate ? planBookedCharges({ ...request, coupon: null }) : null;
  const couponWay = byCoupon?.outcome === "planned" ? couponOutcomeOf(byCoupon.decision) : null;
  let decided = normal;
  let chosen = null as ReturnType<typeof storedOf> | null;
  if (
    byCoupon?.outcome === "planned" &&
    couponWay?.applied === true &&
    byCoupon.couponAmount > ZERO &&
    plainReturning?.outcome === "planned" &&
    plainReturning.decision.returningCustomer
  ) {
    // The returning way, with the coupon as it lost (as decideDiscounts()
    // says it when the returning discount is better).
    const byReturning = {
      ...plainReturning,
      decision: {
        ...plainReturning.decision,
        coupon: {
          applied: false as const,
          because: "returning_discount_is_better" as const,
          couponId: couponWay.couponId,
          code: couponWay.code,
        },
      },
    };
    const withCoupon = storedOf(byCoupon);
    const withReturning = storedOf(byReturning);
    staffChange = carry.size > 0 || [withCoupon, withReturning].some((way) => way.ok && way.renewed);
    if (staffChange) {
      if (!withCoupon.ok && !withReturning.ok) return withCoupon;
      const keepsCoupon =
        withCoupon.ok &&
        (!withReturning.ok ||
          (couponOnTie ? withCoupon.total <= withReturning.total : withCoupon.total < withReturning.total));
      decided = keepsCoupon ? byCoupon : byReturning;
      chosen = keepsCoupon ? withCoupon : withReturning;
    }
  }
  if (!chosen) {
    // Main's decision (issue 243; issue 122, option b): a tie on a draft
    // keeps its own coupon, and a paid draft's, compared on the totals the
    // charges would be stored at; otherwise as decideDiscounts() decided.
    const couponOnly =
      ((draft && ownCoupon) || (paidDraft && !returning)) &&
      normal.decision.returningCustomer &&
      !couponOutcomeOf(normal.decision)?.applied &&
      coupon?.coupon
        ? planBookedCharges({ ...request, returningCustomer: null })
        : null;
    if (
      couponOnly?.outcome === "planned" &&
      couponOutcomeOf(couponOnly.decision)?.applied &&
      planTotal(couponOnly) <= planTotal(normal)
    )
      decided = couponOnly;
  }
  if (!chosen) chosen = storedOf(decided);
  if (!chosen.ok) return chosen;
  const { planned, took, total } = chosen;
  const outcome = couponOutcomeOf(decided.decision);
  const couponAmount =
    outcome?.applied && decided.couponAmount > ZERO
      ? decided.couponAmount.toString()
      : null;
  // Issue 243: the draft's own coupon lost to the returning discount (not
  // refused by its own rules): a date change takes it off, and so do
  // Reserve and Hold (issue 119).
  const beaten =
    draft &&
    ownCoupon &&
    outcome?.applied === false &&
    outcome.because === "returning_discount_is_better";
  const couponOff = (change.dates !== undefined || change.reserve === true) && beaten;
  // Reserve or Hold (Fable's review of PR 292; Mark, 17 Dec 2026): the
  // draft's own coupon not applied today for any other reason (it takes
  // nothing, or its own rules refuse it) is coupon_not_valid, with nothing
  // sent, as on a change of dates: staff take it off, then reserve. So a
  // reprice of an order with a coupon always sends exactly one of "coupon"
  // (what it takes now) or "coupon_off".
  //
  // Change dates the same (issue 267, Mark, 17 Dec 2026, Q1 a and Q2 b):
  // the order's own coupon refused by its own rules (switched off, archived,
  // expired, used up, outside its pickup dates, too short or below its
  // minimum spend on the new dates), or taking nothing there, would be sent
  // as a null amount, which change_rental_dates() refuses on every Confirm;
  // the preview would show a total that can't be saved. It answers
  // coupon_not_valid at the preview and at Confirm, nothing sent: staff take
  // the coupon off (Change coupon), then change the dates. A held or booked
  // order's own coupon is judged as booked (asBooked above). A cancel gives
  // the use back instead (Q3 a), and needs no check here.
  //
  // Issue 299 (Mark, 17 Dec 2026, Q5 B + C): on a held or booked order the
  // shop's changes were set aside above; a coupon that the new dates leave
  // refused by its own rules (BROKEN_BY_DATES), or taking nothing, comes
  // off instead, shown in the preview, its use given back. The returning
  // discount is not added back (the booking's decision, as above).
  const couponDropped =
    change.dates !== undefined &&
    setAside !== null &&
    (plan.outcome === "refused"
      ? BROKEN_BY_DATES.has(plan.reason)
      : !(outcome?.applied && couponAmount));
  const couponKeptAsBooked =
    change.dates !== undefined && shopChanged && Boolean(outcome?.applied && couponAmount);
  if (
    (change.reserve || change.dates) &&
    ownCoupon &&
    !couponOff &&
    !couponDropped &&
    !(outcome?.applied && couponAmount)
  )
    return { ok: false, reason: "coupon_not_valid" };
  const withMoney = current.some((c) => BigInt(c.allocated) !== ZERO);
  let charges: Repriced["charges"];
  let replace: Repriced["replace"];
  if (!withMoney) {
    replace = current.map((c) => ({
      charge_id: c.id,
      allocated: BigInt(c.allocated).toString(),
    }));
    charges = planned;
  } else {
    // A charge with money stays, and the difference beside what is kept:
    // the difference from the planned charges as they would be stored, all
    // together (mergedCharge), not from one quote of the whole booking,
    // which a percentage coupon or VAT on top rounds differently by a minor
    // unit (a stray difference charge; review of PR 106).
    //
    // A month with no money on it that comes out exactly as it stands is
    // left out on both sides: voided and counted into the difference, its
    // price could come to what another bike's credit takes off, and then no
    // line at all would say what that month costs.
    const same = unchangedCharges(current, planned, (id) => rentalIndexOf(ctx, id));
    const next = mergedCharge(planned.filter((c) => !same.planned.has(c)));
    const edit = editCharges(
      current.filter((c) => !same.stored.has(c.id)),
      next,
      (id) => rentalIndexOf(ctx, id),
      ctx.now.toISOString(),
      storedRules(ctx.rules),
    );
    replace = edit.replace;
    // The paid charges keep their old snapshots, so this re-price's
    // decision goes on the difference beside them (issue 122).
    charges = flagged(edit.charges, took);
  }
  void couponDiscountId;
  return {
    ok: true,
    took,
    repriced: {
      replace,
      charges,
      // Reserve and Hold send the coupon as a swap does (issue 119): the
      // order's own with what it takes now, or none.
      ...(change.couponCode !== undefined || change.reserve
        ? {
            coupon:
              outcome?.applied && couponAmount
                ? { coupon_id: outcome.couponId, amount: couponAmount }
                : null,
          }
        : additionOnly
          ? // The coupon untouched (issue 303): the key for Change dates,
            // nothing for Cancel; nothing at all on an order with no coupon.
            hadCoupon && change.dates !== undefined
            ? { couponUntouched: true as const }
            : {}
          : hadCoupon
            ? { couponAmount }
            : {}),
      ...(couponOff ? { couponOff } : {}),
      ...(change.cancel && beaten ? { couponBeaten: true as const } : {}),
      ...(couponDropped ? { couponDropped: true as const } : {}),
      ...(couponKeptAsBooked ? { couponKeptAsBooked: true as const } : {}),
      total,
      was,
      pricedAs,
      ...(special.length ? { special } : {}),
    },
  };
}

/**
 * A booking re-price's difference charges with the booking's
 * returning-discount flag at the top of their snapshots (issue 122): a
 * charge with money keeps its old snapshot, so this is where the flag of
 * the re-price is kept. tookReturningDiscountAtBooking() and
 * platform_private.took_returning_discount() let the newest such
 * difference decide. Only repriceBooking() writes it: another edit's
 * difference (a swap's later month, a late charge) says nothing about the
 * booking.
 */
function flagged<C extends { kind: string; snapshot: unknown }>(charges: C[], took: boolean): C[] {
  return charges.map((c) =>
    c.kind === "difference"
      ? ({
          ...c,
          snapshot: {
            ...(c.snapshot as Record<string, unknown>),
            returning_discount_at_booking: took,
          },
        } as C)
      : c,
  );
}

/**
 * The charges a booking re-price sends, with a ฿0 difference added when,
 * once they land, the readers (tookReturningDiscountAtBooking() and
 * platform_private.took_returning_discount()) would not say `took` (issue
 * 122; Fable's review of PR 132, Mark, 6 Dec 2026: store the decision).
 *
 * That happens when a paid draft's re-price changes the decision and
 * leaves the total as it was: the paid charge keeps its old snapshot and
 * chargeDifference() answers nothing, so no difference carries the flag
 * (฿600 with a ฿60 coupon paid as ฿540, the customer now returning, the
 * coupon taken off: the returning discount gives ฿540 again). It would
 * happen too where the charges voided took the only difference that said
 * it. A difference this call sends already carries `took` (flagged()) and
 * is the newest, so then nothing is added.
 *
 * The ฿0 difference holds only the flag: no line, no VAT, nothing owed.
 * store_charges() takes a difference of ฿0 only so; the money and the
 * order view leave it out (platform_private.is_flag_only_charge()). It
 * bills no rental, so no later edit re-prices it. It carries the order's
 * charge rules like every difference (`chargeRules`, orders.charge_rules;
 * issue 252): store_charges() reads none as the default rules.
 */
function withFlagKept<C extends { kind: string; snapshot: unknown }>(
  stored: readonly { id: string; kind: string; snapshot: unknown; created_at: string }[],
  replace: readonly { charge_id: string; allocated: string }[],
  charges: C[],
  took: boolean,
  now: Date,
  chargeRules: StoredChargeRules,
): (C | SentCharge)[] {
  if (charges.some((c) => c.kind === "difference" && flagOf(c.snapshot) !== undefined))
    return charges;
  // The database voids a replaced charge with no money and keeps one with.
  const voided = new Set(
    replace.filter((r) => BigInt(r.allocated) === ZERO).map((r) => r.charge_id),
  );
  const after = [
    ...stored.filter((c) => !voided.has(c.id)),
    ...charges.map((c) => ({ kind: c.kind, snapshot: c.snapshot })),
  ];
  if (tookReturningDiscountAtBooking(after) === took) return charges;
  const kept = replace.filter((r) => BigInt(r.allocated) !== ZERO).map((r) => r.charge_id);
  return [
    ...charges,
    {
      kind: "difference",
      priced_at: now.toISOString(),
      total: "0",
      tax_total: "0",
      deposit: "0",
      rate_groups: [],
      snapshot: {
        non_taxable: "0",
        totals: { total: "0", vat: "0" },
        difference_of: kept,
        charge_rules: chargeRules,
        quote: null,
        returning_discount_at_booking: took,
      },
      lines: [],
    },
  ];
}

/** A charge snapshot's own returning-discount flag (a difference's), if it has one. */
function flagOf(snapshot: unknown): boolean | undefined {
  if (snapshot === null || typeof snapshot !== "object") return undefined;
  const took = (snapshot as { returning_discount_at_booking?: unknown }).returning_discount_at_booking;
  return typeof took === "boolean" ? took : undefined;
}

/**
 * The lines of a shortened rental as staff chose (decision 2): dropped
 * ("price_change_dropped": the standard price) or a new change
 * ("price_changed", its ratio and reason) where its staff discount took
 * something off.
 */
function markChoice(
  lines: Record<string, unknown>[],
  dropped: ReadonlySet<string>,
  ratios: ReadonlyMap<string, { num: bigint; den: bigint }>,
  renewed: ReadonlyMap<string, { amount: bigint; reason: string }>,
): void {
  for (const line of lines) {
    if (line.kind !== "period" && line.kind !== "extra") continue;
    const snapshot = line.snapshot as {
      id?: string;
      discounts?: { discount_id?: string; amount?: string }[];
    } | null;
    const id = snapshot?.id;
    if (typeof id !== "string") continue;
    if (dropped.has(id)) line.price_change_dropped = true;
    const ratio = ratios.get(id);
    if (
      ratio &&
      snapshot?.discounts?.some(
        (d) => d.discount_id === `price_change_${id}` && BigInt(d.amount ?? "0") !== ZERO,
      )
    ) {
      line.price_changed = true;
      line.price_change_num = ratio.num.toString();
      line.price_change_den = ratio.den.toString();
      const reason = renewed.get(id)?.reason;
      if (reason) line.override_reason = reason;
    }
  }
}

// ------------------------------------------------------------ add products

export type AdditionCharge = Omit<ReturnType<typeof bookingChargeOf>, "kind"> & {
  kind: "addition";
};

export type NewLine = {
  productId: string;
  /** A vehicle: so many rentals of one bike each. Gear and services: one rental of this many. */
  quantity: number;
  start: Date;
  end: Date;
};

/**
 * add_to_order() / save_order()'s new lines and their 'addition' charge:
 * the lines as create_order() takes them (a vehicle line for N bikes sent
 * as N), priced together by quote() with no coupon (§3.3: an addition
 * never takes one), the deposit of the new vehicles on it (decision 37:
 * only a booking or an addition charge carries one).
 *
 * The returning-customer discount: given only when the order's booking
 * took it (tookReturningDiscountAtBooking(), the booking charge's
 * snapshot), so a later re-price of the added rental changes nothing.
 * When a coupon beat it at booking, an addition is charged in full (Mark,
 * 5 Dec 2026). Never from a fresh count.
 */
export async function additionFor(
  ctx: ChangeContext,
  locationId: string,
  added: readonly NewLine[],
): Promise<
  | Built<{
      lines: Record<string, unknown>[];
      charge: AdditionCharge;
      total: number;
      deposit: number;
      /** The order's deposit once this is added (the deposit rule); null before its migration. */
      depositAfter: DepositAfter | null;
    }>
  | BuildRefused
> {
  if (added.length === 0) return { ok: false, reason: "nothing_to_reserve" };
  const numbersNow = depositNumbersOf(ctx.read);
  const pricing = await readPricing(ctx, added.map((l) => l.productId));
  const byProduct = new Map(pricing.products.map((p) => [p.product_id, p]));
  const offset = ctx.rentals.length;
  const sentLines: Record<string, unknown>[] = [];
  const first: number[] = [];
  const counts: number[] = [];
  for (const l of added) {
    const vehicle = byProduct.get(l.productId)?.product_type === "vehicle";
    first.push(sentLines.length);
    const n = vehicle ? l.quantity : 1;
    counts.push(n);
    for (let i = 0; i < n; i++)
      sentLines.push({
        product_id: l.productId,
        location_id: locationId,
        starts_at: l.start.toISOString(),
        ends_at: l.end.toISOString(),
        quantity: vehicle ? 1 : l.quantity,
      });
  }
  const quoteLines: LineRequest[] = added.map((l, i) => ({
    id: String(i),
    productId: l.productId,
    quantity: l.quantity,
    span: span(ctx, l.start, l.end),
  }));
  // Priced first with no deposit, then with the deposit an addition asks
  // (addedDeposit(): none for a fixed amount per order, which the booking
  // charge already asked; the new vehicles' own per vehicle; a percentage
  // of the added vehicles' price only).
  const returning = tookReturningDiscountAtBooking(
    await readStoredCharges(ctx.tenantId, ctx.orderId, ctx.db),
  );
  const unDiscounted = quoteInputFor(pricing, quoteLines);
  const returningDiscount = returning
    ? returningCustomerDiscount(
        discountRequestOf({
          pricing,
          quote: unDiscounted,
          now: ctx.now,
          timeZone: ctx.timeZone,
          channel: "walk_in",
          completedRentals: pricing.settings?.returning_rentals_needed ?? 1,
        }),
      )
    : null;
  const bare: QuoteInput = {
    ...unDiscounted,
    discounts: returningDiscount ? [returningDiscount] : [],
  };
  const plain = priced({ ...bare, deposit: { shop: { mode: "none" } } });
  if (!plain.ok) return plain;
  const vehicles = plain.lines
    .filter((l) => byProduct.get(l.productId)?.product_type === "vehicle")
    .map((l) => ({ amount: l.amount, taxRateBp: l.taxRateBp }));
  const input: QuoteInput = {
    ...bare,
    deposit: {
      shop: addedDeposit(bare.deposit.shop, vehicles, bare.taxInclusive),
    },
  };
  const q = priced(input);
  if (!q.ok) return q;
  const snapshot = snapshotQuote(
    input,
    snapshotContextFor(pricing, quoteLines, {
      pricedAt: ctx.now,
      returningDiscountAtBooking: returning,
    }),
  );
  const booking = bookingChargeOf(snapshot, (id) =>
    Array.from(
      { length: counts[Number(id)] },
      (_, n) => offset + first[Number(id)] + n,
    ),
  );
  return {
    ok: true,
    lines: sentLines,
    charge: { ...booking, kind: "addition" },
    total: Number(booking.total),
    deposit: Number(booking.deposit),
    depositAfter: numbersNow
      ? depositAfter(
          numbersNow,
          depositOf(pricing.settings).mode === "per_product"
            ? { added: Number(booking.deposit) }
            : { orderOwnMore: Number(booking.deposit) },
        )
      : null,
  };
}

/** A figure the dialogs show: Json-safe. */
export type Figures = Record<string, Json>;

// ------------------------------------------------------------ the pencil

/** What the deposit's pencil shows (the deposit rule, plan 13.5). */
export type DepositPencil = {
  mode: DepositMode;
  /** "Own amount" is offered: each bike has a deposit of its own, and the order asks for none itself. */
  ownOffered: boolean;
  /** What the order asks now. */
  asked: number;
  /** The order's numbers, for the sentence under each choice. */
  now: DepositState;
  /** The bikes on the order now: neither canceled nor back. */
  bikes: {
    rentalId: string;
    name: string;
    /** What this rental asks now. */
    asks: number;
    /** Its bike's own deposit under the shop's setting: the share's weight. */
    own: number;
  }[];
};

/**
 * The pencil's choices for this order. The bikes are the ones
 * set_order_deposit() wants named: vehicle rentals that are neither
 * canceled nor returned. Null on a database from before the deposit rule.
 */
export async function depositPencilFor(
  ctx: ChangeContext,
): Promise<DepositPencil | null> {
  const numbers = depositNumbersOf(ctx.read);
  if (!numbers) return null;
  const on = ctx.rentals.filter(
    (r) =>
      r.product_type === "vehicle" &&
      r.status !== "canceled" &&
      r.returned_at === null,
  );
  const shown = (id: string) => ctx.read.rentals.find((r) => r.id === id);
  const productOf = (r: RentalRow) =>
    shown(r.id)?.current_product_id ?? r.product_id;
  const pricing = await readPricing(ctx, on.map(productOf));
  return {
    mode: numbers.mode,
    ownOffered:
      depositOf(pricing.settings).mode === "per_product" &&
      on.length > 0 &&
      ctx.read.deposits.order_required === 0,
    asked: numbers.asked,
    now: numbers,
    bikes: on.map((r) => ({
      rentalId: r.id,
      name: shown(r.id)?.current_product_name ?? shown(r.id)?.product_name ?? "",
      asks:
        ctx.read.deposits.required.find((x) => x.rental_id === r.id)?.amount ?? 0,
      own: ownDeposit(pricing, productOf(r)),
    })),
  };
}
