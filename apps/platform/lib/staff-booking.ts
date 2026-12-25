import type { CouponOutcome, CouponRefusal } from "@mango/core/discounts";
import { quote, type Discount, type Quote } from "@mango/core/quote";
import { planBookedCharges } from "@mango/core/booked-charges";
import { MOST_ADDED, spreadPriceChange } from "@mango/core/price-change";
import { snapshotQuote } from "@mango/core/quote-snapshot";
import {
  bookingChargeOf,
  type ChargeLineRequest,
  type ChargeRequest,
} from "@mango/booking/charges";
import {
  periodChargeOf,
  type RentalChargeRequest,
} from "@mango/booking/rental-changes";
import {
  askedLineOf,
  foldOrderLines,
  orderLinesOf,
  type MadeLine,
  type SentLines,
} from "@mango/booking/order-lines";
import type { BookingInputs } from "./booking-inputs";
import { lineUnitOf, totalFor, typedChange, type LineUnit, type PricePer } from "@mango/core/line-price";
import { pricedDraftOf, samePricedDraft, type PricedDraft } from "./new-order-draft";
import {
  codeGiven,
  completedRentalsOf,
  couponOutcomeOf,
  couponRequestOf,
  discountRequestOf,
  tookReturningDiscount,
  readCoupon,
  type CouponInputs,
  type CouponUse,
} from "./coupons";
import {
  quoteInputFor,
  snapshotContextFor,
  type PricingInputs,
} from "./pricing-inputs";
import { isChargeRulesChanged, isOrderTryAgain } from "./try-again";
import { readShopChargeRules, type RulesDb } from "@mango/booking/charge-rules";
import { isPriceWriter, type PriceWriter } from "@mango/db/price-writers";

/**
 * The staff paths to the order functions (docs/phase-3-plan.md §3.3, §4;
 * docs/phase-2-plan.md §3.2).
 *
 * A signed-in owner, manager or staff member books at the counter or on the
 * phone, holds or reserves a draft, confirms a hold, cancels, names the
 * units, and moves a booked unit, each as themselves: the database checks
 * the role. Every booking is an order (platform.create_order() and its
 * siblings; Phase 2's reserve() is gone). Every call here goes through one
 * place so that a lock that could not be had in time is answered the same
 * way everywhere: `{ ok: false, reason: "try_again" }`, with nothing
 * written, exactly what the functions themselves answer when Postgres broke
 * a deadlock. Any other database error is thrown as it is.
 *
 * Online channels never come through here: bookOnline() in @mango/booking
 * is their one entry point, and it runs the booking rules first.
 *
 * A coupon goes through bookAsStaff(): it reads the prices and the code,
 * asks decideDiscounts() in @mango/core (through lib/coupons.ts) which
 * discounts the booking gets, prices it with quote(), and hands
 * create_order() the coupon and what the quote says it took, with the
 * booking charge (the quote's snapshot). create_order() counts the use
 * under the coupon's row, for the order's customer, and writes it with the
 * order.
 *
 * Phase 3's order screens call these. Today the vehicle's Details form
 * calls moveUnit().
 */

/** A signed-in member's client on the platform schema. */
export type StaffDb = {
  rpc(
    fn:
      | "pricing_inputs"
      | "booking_inputs"
      | "coupon_inputs"
      | "customer_completed_rentals"
      | "create_order"
      | "hold_order"
      | "reserve_order"
      | "confirm_order"
      | "cancel_order"
      | "assign_order_units"
      | "move_unit",
    args: Record<string, unknown>,
  ): PromiseLike<{
    data: unknown;
    error: { code?: string; message: string } | null;
  }>;
} & RulesDb;

/**
 * The app's StaffDb (neon-move-plan.md row 5.3, §8a point 7): `db` for
 * every read and every other order function, and the three price-writing
 * functions this file calls (create_order, hold_order, reserve_order)
 * through @mango/db/price-writer. With the switch on that is
 * `platform_server` with the staff member's id; off, the user's own
 * client, as before. The writer is made only when one of the three is
 * called, so after the session check and the pricing; with no session it
 * throws and nothing is sent. Loaded then too, so a script that imports
 * this file (the seed) never loads the server-only factory.
 *
 * New order's actions pass `staffCaller(db)`. The database tests and the
 * seed pass a member's client as it is: theirs already send the 14 as
 * `platform_server` on the new stack (@mango/db/testing's priceWriterFetch).
 */
export function staffCaller(db: StaffDb): StaffDb {
  return {
    rpc: (fn, args) =>
      isPriceWriter(fn) ? writeAsServer(fn, args) : db.rpc(fn, args),
    from: (table) => db.from(table),
  };
}

async function writeAsServer(
  fn: Parameters<StaffDb["rpc"]>[0] & PriceWriter,
  args: Record<string, unknown>,
) {
  const { createPriceWriter } = await import("@mango/db/price-writer");
  return (await createPriceWriter()).rpc(fn, args);
}

export type Refused = {
  ok: false;
  /** `try_again`: nothing was written; the same call may be sent again. */
  reason: string;
  line?: number | null;
};

export type StaffLine = {
  productId: string;
  locationId: string;
  start: Date;
  end: Date;
  /**
   * A vehicle rental is one vehicle: 1 for a vehicle line (so many bikes
   * are so many lines). Gear and services keep a quantity. bookAsStaff()
   * knows which products are vehicles and sends a line for N bikes as N;
   * reserveAsStaff() sends its lines as they are.
   */
  quantity: number;
  /** An extra: the index of the earlier vehicle line it goes with. */
  parent?: number;
  /** Vehicles and gear tracked unit by unit: one id per unit wanted. */
  unitIds?: string[];
};

/** What an order function answers when it has done its work. */
export type StaffReserved = {
  ok: true;
  /** The order's id: reservations.booking_id. */
  booking_id: string;
  /** Its number in the shop, and the code the customer quotes. */
  number: number;
  code: string;
  /** new (held), booked or draft. */
  status: string;
  /** Set while it is held. */
  hold_expires_at?: string;
  /** A repeat of a call already answered (the idempotency key). */
  repeat?: boolean;
  /**
   * One per line asked for. A line sent as N bikes is N rentals: its first
   * reservation, every rental, and all their units. A draft's rentals have
   * no reservation yet.
   */
  lines: {
    reservation_id: string | null;
    rental_ids: string[];
    unit_ids: string[];
    shortage: number;
  }[];
};

type OrderAnswer =
  | {
      ok: true;
      order_id: string;
      number: number;
      code: string;
      status: string;
      hold_expires_at?: string;
      repeat?: boolean;
      lines: MadeLine[];
    }
  | Refused;

async function call<T extends { ok: true }>(
  db: StaffDb,
  fn: Parameters<StaffDb["rpc"]>[0],
  args: Record<string, unknown>,
): Promise<T | Refused> {
  const { data, error } = await db.rpc(fn, args);
  if (error) {
    if (isOrderTryAgain(error)) return { ok: false, reason: "try_again" };
    // The shop's charge rules changed between the price and the save
    // (charge-rules-plan.md §7.3): nothing written, said in words; staff
    // see the new price before they save (review of PR 150, S2).
    if (isChargeRulesChanged(error)) return { ok: false, reason: "charge_rules_changed" };
    throw Object.assign(new Error(error.message), { code: error.code });
  }
  return data as T | Refused;
}

/** An order function's answer, one entry per line the caller asked for. */
function reservedOf(
  answer: OrderAnswer,
  sent: Pick<SentLines, "first" | "count">,
): StaffReserved | Refused {
  if (!answer.ok) {
    return "line" in answer
      ? { ...answer, line: askedLineOf(answer.line, sent) }
      : answer;
  }
  const { order_id, lines, ...order } = answer;
  return {
    ...order,
    booking_id: order_id,
    lines: foldOrderLines(lines, sent).map((line) => ({
      reservation_id: line.reservationId,
      rental_ids: line.rentalIds,
      unit_ids: line.unitIds,
      shortage: line.shortage,
    })),
  };
}

/** Each rental its own line: what create_order() answered, as it is. */
const asMade = (count: number): Pick<SentLines, "first" | "count"> => ({
  first: Array.from({ length: count }, (_, index) => index),
  count: Array.from({ length: count }, () => 1),
});

export type StaffOrder = {
  channel: "walk_in" | "phone";
  /** True: hold the units for the shop's hold time, to be confirmed. */
  hold?: boolean;
  /** True: save it as a draft, which holds nothing. Not with `hold`. */
  draft?: boolean;
  /** The order's customer: whose use a coupon's is. */
  customerId?: string | null;
  notes?: string | null;
  /**
   * A uuid made once per attempt: the same call sent again answers the
   * order the first one made.
   */
  idempotencyKey?: string;
  /**
   * The coupon decideDiscounts() applied and what the quote says it took
   * (lib/coupons.ts, couponUseOf). bookAsStaff() fills it in.
   */
  coupon?: CouponUse | null;
  /** The booking charge (the quote's snapshot). bookAsStaff() fills it in. */
  charges?: readonly (ChargeRequest | RentalChargeRequest)[];
};

const orderRequest = (
  order: StaffOrder,
  lines: Record<string, unknown>[],
): Record<string, unknown> => ({
  channel: order.channel,
  mode: "staff",
  action: order.draft ? "draft" : order.hold ? "hold" : "reserve",
  ...(order.customerId ? { customer_id: order.customerId } : {}),
  ...(order.notes ? { notes: order.notes } : {}),
  ...(order.idempotencyKey ? { idempotency_key: order.idempotencyKey } : {}),
  lines,
  ...(order.coupon ? { coupon: couponRequestOf(order.coupon) } : {}),
  ...(order.charges?.length ? { charges: order.charges } : {}),
});

/**
 * An order at the counter or on the phone, with no price worked out here:
 * its lines are sent as they are, one rental each (so a vehicle line is one
 * bike). Never an online channel.
 */
export async function reserveAsStaff(
  db: StaffDb,
  tenantId: string,
  booking: StaffOrder & { lines: readonly StaffLine[] },
): Promise<StaffReserved | Refused> {
  const sent = orderLinesOf(booking.lines, () => false);
  const answer = await call<Extract<OrderAnswer, { ok: true }>>(
    db,
    "create_order",
    { p_tenant_id: tenantId, p_order: orderRequest(booking, sent.lines) },
  );
  return reservedOf(answer, sent);
}

export type StaffBooking = Omit<StaffOrder, "coupon" | "charges"> & {
  /** The pickup place: its clock says which day the booking is made. */
  locationId: string;
  lines: readonly Omit<StaffLine, "locationId">[];
  /** The code the customer gave. Empty: none. */
  couponCode?: string | null;
  /** The staff's own discounts: always last, never blocked. */
  discounts?: readonly Discount[];
  /**
   * Staff price changes (§9.2 answer 8; migration 20261208000100): a line
   * (its index in `lines`) brought to `amount` (minor units: what the line
   * comes to, as the screen shows it), with why when staff said (optional:
   * blank is none). New order sends the price per day (or month) the line
   * shows (`each`, `per`), and the total is worked out here (typedTotals()).
   * The caller checks who may (staff_can_change_price); the database checks
   * again.
   */
  priceChanges?: readonly (PriceChange | TypedPrice)[];
  /** The moment the booking is made. */
  now?: Date;
  /**
   * The figures New order showed (issue 153; Mark, 15 Dec 2026, D4): its
   * PricedDraft as Save sent it. placeOrder() always gives it; the
   * database tests' bookings leave it out (staff-booking-callers.test.ts
   * pins placeOrder() as the one caller outside the tests).
   */
  shown?: PricedDraft;
};

export type PriceChange = { line: number; amount: bigint; reason: string };
/** A line's price as typed at the pencil: for one day, hour, week or month. */
export type TypedPrice = { line: number; each: bigint; per: PricePer; reason: string };

/** The id of the staff discount that brings line `line` to its changed price. */
export const priceChangeId = (line: number) => `price_change_${line}`;

export type StaffBooked =
  | (StaffReserved & {
      /** The price it was booked at. */
      quote: Extract<Quote, { ok: true }>;
      /** What became of the code. Null: none was given. */
      coupon: CouponOutcome | null;
    })
  | (Refused & {
      /** With `coupon_refused`: why the code was refused. */
      coupon?: CouponRefusal;
    });

async function read<T>(
  db: StaffDb,
  fn: "pricing_inputs" | "booking_inputs",
  args: Record<string, unknown>,
): Promise<T> {
  const { data, error } = await db.rpc(fn, args);
  if (error)
    throw Object.assign(new Error(error.message), { code: error.code });
  return data as T;
}

/**
 * An order at the counter or on the phone, priced, with its coupon and its
 * booking charge.
 *
 * Staff are not bound by the booking rules (hours, notice, minimum days),
 * so offer() is not asked; the price is quote()'s, with the discounts
 * decideDiscounts() gave. A line for N bikes is priced as one line and sent
 * as N rentals. Answers, beside create_order()'s own:
 *
 * - `coupon_refused`, with why: nothing is booked, so the member can tell
 *   the customer and book again without the code;
 * - `cant_be_priced`, with the line: a product has no price yet;
 * - `coupon_used_up` / `coupon_not_valid` / `customer_needed` from
 *   create_order(): the last use went to another booking, the coupon
 *   changed since it was read, or it has a limit per customer and the order
 *   has no customer;
 * - `try_again`: a lock could not be had in time. Nothing was written;
 * - `charge_rules_changed`: the shop's charge rules changed after the
 *   price staff saw. Nothing was written and nothing is priced again here:
 *   staff see the new price before they save (review of PR 150, S2).
 * - `total_changed` (issue 153): given the figures New order showed
 *   (`shown`), it prices the booking otherwise now, any field of
 *   PricedDraft (samePricedDraft()): a price, a season, a coupon, the
 *   customer's returning discount or a setting changed after the preview.
 *   Nothing was sent; the screen prices again and the next Save is staff's.
 */
export async function bookAsStaff(
  db: StaffDb,
  tenantId: string,
  booking: StaffBooking,
): Promise<StaffBooked> {
  const planned = await planStaffBooking(db, tenantId, booking);
  if (!planned.ok) return planned;
  if (booking.shown && !samePricedDraft(pricedDraftOf(planned, booking), booking.shown))
    return { ok: false, reason: "total_changed" };
  const answer = await call<Extract<OrderAnswer, { ok: true }>>(
    db,
    "create_order",
    {
      p_tenant_id: tenantId,
      p_order: orderRequest(
        { ...booking, coupon: planned.couponUse, charges: planned.charges },
        planned.sent.lines,
      ),
    },
  );
  const reserved = reservedOf(answer, planned.sent);
  if (!reserved.ok) return reserved;
  return {
    ...reserved,
    quote: planned.quote,
    coupon: planned.coupon,
  };
}

/** A staff booking priced and split into its charges, not yet sent. */
export type StaffPlan = {
  ok: true;
  /** The whole booking priced at once (what the screen shows as its lines). */
  quote: Extract<Quote, { ok: true }>;
  /** Each charge priced: the booking charge first, then later months. */
  priced: {
    kind: "booking" | "period";
    dueAt: Date;
    quote: Extract<Quote, { ok: true }>;
    /** A later month: the long rental's line (its quote line id). */
    rentalLineId: string | null;
  }[];
  charges: (ChargeRequest | RentalChargeRequest)[];
  coupon: CouponOutcome | null;
  couponUse: CouponUse | null;
  sent: SentLines;
  /** The shop's tax style: prices include VAT, or VAT is added. */
  taxInclusive: boolean;
};

/** A plan with what each line's price is for (the pencil, lib/line-price.ts). */
export type StaffPlanned = StaffPlan & {
  /** One per line of the booking, before any staff price change; null: nothing to change. */
  units: (LineUnit | null)[];
};

/**
 * A staff booking priced, with the charges create_order() takes, and
 * nothing sent (New order's live total and bookAsStaff() both ask it, so
 * the screen shows exactly what would be booked). A rental over 30 days is
 * split into month charges by planBookedCharges() (decisions 3, 17): the
 * booking charge holds the first month of each rental and the deposit;
 * each later month is a `period` charge due at its start.
 */
export async function planStaffBooking(
  db: StaffDb,
  tenantId: string,
  booking: StaffBooking,
): Promise<
  | StaffPlanned
  | (Refused & {
      coupon?: CouponRefusal;
      /** With a price typed refused: what each line's price is for, so that it can be typed again. */
      units?: (LineUnit | null)[];
    })
> {
  const typed = booking.priceChanges ?? [];
  // Read once, at one moment, for every way priced below.
  const asked: StaffBooking = { ...booking, priceChanges: [], now: booking.now ?? new Date() };
  const read = await readPlanInputs(db, tenantId, asked);
  const first = planOnce(read, asked);
  const plain = first.plan;
  if (!plain.ok) return plain;
  const units = booking.lines.map((_, index) => {
    const line = plain.quote.lines.find((l) => l.id === String(index));
    return line ? lineUnitOf(line, lineAmount(plain, index)) : null;
  });
  if (typed.length === 0) return { ...plain, units };
  for (const change of typed)
    if (
      !Number.isInteger(change.line) ||
      change.line < 0 ||
      change.line >= booking.lines.length ||
      ("each" in change ? change.each : change.amount) < BigInt(0)
    )
      return { ok: false, reason: "invalid_request" };
  const changes = typedTotals(typed, units);
  if (!Array.isArray(changes)) return { ...changes, units };
  const changed = planWithChanges(read, asked, first, plain, changes);
  return { ...changed, units };
}

/**
 * The prices typed per day (or month) as what their lines come to. The
 * price a line has already is no change, however it was rounded to be
 * shown. A line priced another way by now (3 days became 2 months) is
 * refused, price_unit_changed: staff type its price again, nothing is
 * guessed.
 */
function typedTotals(
  typed: readonly (PriceChange | TypedPrice)[],
  units: readonly (LineUnit | null)[],
): PriceChange[] | Refused {
  const out: PriceChange[] = [];
  for (const change of typed) {
    if (!("each" in change)) {
      out.push(change);
      continue;
    }
    const { line, each, per, reason } = change;
    const unit = units[line];
    if (!unit || unit.per !== per) return { ok: false, reason: "price_unit_changed", line };
    const what = typedChange(Number(each), unit);
    if (what === "tooMuch") return { ok: false, reason: "price_over_limit", line };
    out.push({
      line,
      reason,
      amount: BigInt(what === "same" ? unit.before : totalFor(Number(each), unit)),
    });
  }
  return out;
}

/** The booking with its staff price changes, from the plan without them. */
function planWithChanges(
  read: PlanInputs,
  asked: StaffBooking,
  first: ReturnType<typeof planOnce>,
  plain: StaffPlan,
  changes: readonly PriceChange[],
):
  | StaffPlan
  | (Refused & {
      coupon?: CouponRefusal;
    }) {
  if (!first.ways) return withPriceChanges(read, asked, plain, changes);
  // Issue 278 (Mark, 16 Dec 2026): a coupon that can't be combined with the
  // returning-customer discount, and that discount, compared on the prices
  // as they would be stored, after the staff price changes, never on list
  // prices. A price typed is the line's final price, so the coupon can come
  // out better (฿170 on bike B beside bike A typed ฿450: ฿1,180 against
  // ฿1,260) or worse (on A itself it takes nothing in the end). Both ways
  // are priced with the changes; the one that leaves less to pay is
  // booked. The same: the returning discount, as at any booking (decision
  // 1), so the coupon is not used. A price typed may be above what the line
  // comes to (Mark, 25 Dec 2026, in place of decision 2); a way where it is
  // more than eleven times that is not on offer; both, as the list-price
  // decision would have answered it.
  //
  // A price typed equal to what the line comes to is no change (the
  // coordinator's read of PR 286 at d75ca9a). What a line comes to is its
  // price after that way's coupon or returning discount, so the price can
  // be the line's in one way and not the other: the ways are compared when
  // a change survives (another price than that way's) in either. Otherwise the
  // booking is as with no price typed, as on main.
  const couponWay = planOnce(read, asked, undefined, "coupon").plan;
  const returningWay = planOnce(read, asked, undefined, { lost: first.ways }).plan;
  if (!(couponWay.ok && survives(couponWay, changes)) && !(returningWay.ok && survives(returningWay, changes)))
    return withPriceChanges(read, asked, plain, changes);
  const byCoupon = couponWay.ok ? withPriceChanges(read, asked, couponWay, changes, "coupon") : couponWay;
  const byReturning = returningWay.ok
    ? withPriceChanges(read, asked, returningWay, changes, { lost: first.ways })
    : returningWay;
  for (const way of [byCoupon, byReturning])
    if (!way.ok && way.reason !== "price_over_limit") return way;
  if (byCoupon.ok && byReturning.ok)
    return planTotalOf(byCoupon) < planTotalOf(byReturning) ? byCoupon : byReturning;
  if (byCoupon.ok) return byCoupon;
  if (byReturning.ok) return byReturning;
  return plain.coupon?.applied ? byCoupon : byReturning;
}

/** What a plan's charges come to, as they would be stored (minor units). */
function planTotalOf(plan: StaffPlan): number {
  return plan.charges.reduce((sum, c) => sum + Number(c.total), 0);
}

/** Line `line`'s price on each charge of `plan`, after its discounts. */
function lineBases(plan: StaffPlan, line: number): bigint[] {
  return plan.priced.map((c) =>
    c.quote.lines.filter((l) => l.id === String(line)).reduce((sum, l) => sum + l.amount, BigInt(0)),
  );
}

/** Whether a change changes its line in `plan` (a price other than the line's). */
function survives(plan: StaffPlan, changes: readonly PriceChange[]): boolean {
  return changes.some((change) => change.amount !== lineBases(plan, change.line).reduce((sum, b) => sum + b, BigInt(0)));
}

/**
 * A plan with the staff price changes on it. `base` is the plan the same
 * way (`way`) without them.
 */
function withPriceChanges(
  read: PlanInputs,
  asked: StaffBooking,
  base: StaffPlan,
  changes: readonly PriceChange[],
  way?: PlanWay,
):
  | StaffPlan
  | (Refused & {
      coupon?: CouponRefusal;
    }) {
  // A staff price change (§9.2 answer 8), shown as one line for the whole
  // rental and billed month by month at the SAME percentage off every
  // month (Mark, 4 Dec 2026, decision 1: ฿22,500 changed to ฿5,000 is
  // 77.78% off, ฿2,000 / ฿2,000 / ฿1,000), the last month taking what
  // rounding leaves so the months add up to exactly the price typed (no
  // month made free: @mango/core's spreadPriceChange()). Each month's part
  // is a staff discount on that charge, after every other discount (the
  // coupon was decided on the price before it, as on New order). A price
  // above what the line comes to now is the same with a minus (one-order-page
  // plan, 14.5), up to eleven times it (price_over_limit); the same price is
  // no change.
  const extra = new Map<number, Discount[]>();
  /** Each change's ratio: what it takes off the line's price before it. */
  const ratios = new Map<string, { num: bigint; den: bigint }>();
  for (const change of changes) {
    const bases = lineBases(base, change.line);
    const now = bases.reduce((sum, b) => sum + b, BigInt(0));
    if (change.amount > now * (MOST_ADDED + BigInt(1)))
      return { ok: false, reason: "price_over_limit", line: change.line };
    if (change.amount === now) continue;
    ratios.set(priceChangeId(change.line), { num: now - change.amount, den: now });
    const offs = spreadPriceChange(bases, now - change.amount);
    offs.forEach((off, index) => {
      if (off === BigInt(0)) return;
      extra.set(index, [
        ...(extra.get(index) ?? []),
        { id: priceChangeId(change.line), source: "staff", lines: [String(change.line)], amount: off },
      ]);
    });
  }
  // The same price typed again changes nothing and is not a price change.
  if (ratios.size === 0) return base;
  const changed = planOnce(read, asked, (index) => extra.get(index) ?? [], way).plan;
  if (!changed.ok) return changed;
  for (const change of changes)
    if (ratios.has(priceChangeId(change.line)) && lineAmount(changed, change.line) !== change.amount)
      return { ok: false, reason: "invalid_request", line: change.line };
  // Each stored line the staff discount changed is marked as
  // changed, with the change's ratio and the reason when staff gave one
  // (optional, Mark, 4 Dec 2026): store_charges() keeps the caller as
  // override_by and the reason as override_reason. A line of N bikes is N
  // stored lines, each marked.
  const reasons = new Map(changes.map((c) => [priceChangeId(c.line), c.reason.trim()]));
  for (const charge of changed.charges)
    for (const line of charge.lines as ChargeLineRequest[]) {
      // A booking's or a month's lines are period and extra lines only
      // (bookingChargeOf(), periodChargeOf()): never a credit.
      if (line.kind !== "period" && line.kind !== "extra") continue;
      const taken = (
        line.snapshot as { discounts?: { discount_id?: string; amount?: string }[] }
      ).discounts?.find(
        (d) =>
          d.discount_id !== undefined &&
          ratios.has(d.discount_id) &&
          BigInt(d.amount ?? "0") !== BigInt(0),
      );
      if (!taken) continue;
      line.price_changed = true;
      const ratio = ratios.get(taken.discount_id!)!;
      line.price_change_num = ratio.num.toString();
      line.price_change_den = ratio.den.toString();
      const reason = reasons.get(taken.discount_id!);
      if (reason) line.override_reason = reason;
    }
  return changed;
}

/** What draft line `line` comes to over every charge of the plan. */
function lineAmount(plan: StaffPlan, line: number): bigint {
  return plan.priced
    .flatMap((c) => c.quote.lines)
    .filter((l) => l.id === String(line))
    .reduce((sum, l) => sum + l.amount, BigInt(0));
}

/** What a staff booking is priced from, read once (planStaffBooking()). */
type PlanInputs = {
  inputs: BookingInputs;
  pricing: PricingInputs;
  coupon: CouponInputs | null;
  completedRentals: number;
  rules: Awaited<ReturnType<typeof readShopChargeRules>>;
};

async function readPlanInputs(
  db: StaffDb,
  tenantId: string,
  booking: StaffBooking,
): Promise<PlanInputs> {
  if (booking.lines.length === 0) throw new RangeError("No lines to book");
  const productIds = [...new Set(booking.lines.map((line) => line.productId))];
  const [inputs, pricing, coupon, completedRentals, rules] = await Promise.all([
    read<BookingInputs>(db, "booking_inputs", {
      p_tenant_id: tenantId,
      p_location_id: booking.locationId,
      p_product_ids: productIds,
    }),
    read<PricingInputs>(db, "pricing_inputs", {
      p_tenant_id: tenantId,
      p_product_ids: productIds,
    }),
    codeGiven(booking.couponCode)
      ? readCoupon(db, tenantId, booking.couponCode, {
          customerId: booking.customerId,
        })
      : Promise.resolve<CouponInputs | null>(null),
    // The order's customer's completed rentals, from real orders (stage
    // 12), for the returning-customer discount. No customer: 0.
    completedRentalsOf(db, tenantId, booking.customerId),
    // The shop's charge rules now (charge-rules-plan.md §2.2): a new order
    // is priced with them and keeps them (the database copies the same
    // rules onto it and checks the charges against them, §7.3).
    readShopChargeRules(db, tenantId),
  ]);
  return { inputs, pricing, coupon, completedRentals, rules };
}

/**
 * Which way a plan is priced (issue 278): as decideDiscounts() decides
 * (undefined), with the coupon and no returning discount ("coupon"), or
 * with the returning discount and the coupon as it lost to it (`lost`).
 */
type PlanWay = "coupon" | { lost: { couponId: string; code: string } };

/**
 * planStaffBooking() with no price change, priced from `read`. `ways`:
 * the coupon (one that can't be combined with the returning discount) and
 * the returning discount are both on offer, so the two ways can be
 * compared with the staff price changes on them (issue 278).
 */
function planOnce(
  read: PlanInputs,
  booking: StaffBooking,
  /** Staff discounts for the charge at this index of the plan (a price change spread over months). */
  extraFor?: (index: number) => readonly Discount[],
  way?: PlanWay,
): {
  plan:
    | StaffPlan
    | (Refused & {
        coupon?: CouponRefusal;
      });
  ways: { couponId: string; code: string } | null;
} {
  const { inputs, pricing, coupon, completedRentals, rules } = read;
  const now = booking.now ?? new Date();
  const lines = booking.lines.map((line, index) => ({
    id: String(index),
    productId: line.productId,
    quantity: line.quantity,
    span: {
      start: line.start,
      end: line.end,
      timeZone: inputs.location.timezone,
    },
    extraOf: line.parent === undefined ? null : String(line.parent),
  }));
  const request = discountRequestOf({
    pricing,
    quote: quoteInputFor(pricing, lines, { discounts: booking.discounts, rules }),
    now,
    timeZone: inputs.location.timezone,
    channel: booking.channel,
    code: booking.couponCode,
    coupon,
    completedRentals,
  });
  // A product with no price can't be planned (planBookedCharges() throws
  // on it when no coupon was judged): answered before.
  const unpriced = quote(request.quote);
  if (!unpriced.ok) {
    return {
      plan: { ok: false, reason: "cant_be_priced", line: Number(unpriced.unpriced[0].lineId) },
      ways: null,
    };
  }
  const decided = planBookedCharges(request);
  const plan =
    way === undefined || decided.outcome !== "planned"
      ? decided
      : way === "coupon"
        ? planBookedCharges({ ...request, returningCustomer: null })
        : lostTo(planBookedCharges({ ...request, coupon: null }), way.lost);
  if (plan.outcome === "refused") {
    return { plan: { ok: false, reason: "coupon_refused", coupon: plan.reason }, ways: null };
  }
  if (plan.outcome === "cant_price") {
    return {
      plan: {
        ok: false,
        reason: "cant_be_priced",
        line: Number(plan.unpriced[0].lineId),
      },
      ways: null,
    };
  }
  // The whole booking at once, as the screen lists it.
  const whole = quote({ ...request.quote, discounts: plan.decision.discounts });
  if (!whole.ok) {
    return {
      plan: { ok: false, reason: "cant_be_priced", line: Number(whole.unpriced[0].lineId) },
      ways: null,
    };
  }

  // One rental per bike (decision 2): a line for N bikes is sent as N.
  const vehicles = new Set(
    inputs.products
      .filter((product) => product.type === "vehicle")
      .map((product) => product.product_id),
  );
  const sent = orderLinesOf(
    booking.lines.map((line) => ({ ...line, locationId: booking.locationId })),
    (productId) => vehicles.has(productId),
  );
  // A line of N bikes is billed one line per bike, each on its rental.
  const rentalOf = (lineId: string) =>
    Array.from(
      { length: sent.count[Number(lineId)] },
      (_, n) => sent.first[Number(lineId)] + n,
    );
  const context = snapshotContextFor(pricing, lines, {
    pricedAt: now,
    coupons: plan.decision.coupons,
    returningDiscountAtBooking: tookReturningDiscount(plan.decision),
  });
  const priced: StaffPlan["priced"] = [];
  const charges: StaffPlan["charges"] = [];
  for (const [index, base] of plan.charges.entries()) {
    const extra = extraFor?.(index) ?? [];
    const planned = extra.length
      ? { ...base, quote: { ...base.quote, discounts: [...(base.quote.discounts ?? []), ...extra] } }
      : base;
    const one = quote(planned.quote);
    if (!one.ok) {
      return {
        plan: { ok: false, reason: "cant_be_priced", line: Number(one.unpriced[0].lineId) },
        ways: null,
      };
    }
    priced.push({
      kind: planned.kind,
      dueAt: planned.dueAt,
      quote: one,
      rentalLineId: planned.rentalLineId,
    });
    // The quote's snapshot names only the lines on this charge.
    const snapshot = snapshotQuote(planned.quote, context);
    charges.push(
      planned.kind === "booking"
        ? bookingChargeOf(snapshot, rentalOf)
        : periodChargeOf(snapshot, rentalOf, planned.dueAt.toISOString()),
    );
  }
  const couponOutcome = couponOutcomeOf(plan.decision);
  // Both ways on offer (issue 278): asked only of the plan as decided.
  let ways: { couponId: string; code: string } | null = null;
  if (way === undefined && coupon?.coupon && coupon.coupon.with_returning_discount === false) {
    const byCoupon = planBookedCharges({ ...request, returningCustomer: null });
    const byReturning = planBookedCharges({ ...request, coupon: null });
    const outcome = byCoupon.outcome === "planned" ? couponOutcomeOf(byCoupon.decision) : null;
    if (
      byCoupon.outcome === "planned" &&
      outcome?.applied &&
      byCoupon.couponAmount > BigInt(0) &&
      byReturning.outcome === "planned" &&
      byReturning.decision.returningCustomer
    )
      ways = { couponId: outcome.couponId, code: outcome.code };
  }
  const staffPlan: StaffPlan = {
    ok: true,
    quote: whole,
    priced,
    charges,
    coupon: couponOutcome,
    couponUse:
      couponOutcome?.applied && plan.couponAmount > BigInt(0)
        ? { couponId: couponOutcome.couponId, amount: plan.couponAmount }
        : null,
    sent,
    taxInclusive: request.quote.taxInclusive,
  };
  return { plan: staffPlan, ways };
}

/**
 * The plan with the returning discount alone, with the coupon as it lost to
 * it (as decideDiscounts() says it when the returning discount is better):
 * not applied, no use written (issue 278).
 */
function lostTo(
  plan: ReturnType<typeof planBookedCharges>,
  lost: { couponId: string; code: string },
): ReturnType<typeof planBookedCharges> {
  if (plan.outcome !== "planned") return plan;
  return {
    ...plan,
    decision: {
      ...plan.decision,
      coupon: { applied: false, because: "returning_discount_is_better", ...lost },
    },
  };
}

/**
 * A draft held (`hold`) or reserved, with its rentals as they were saved.
 * Also a hold that has run out: it is settled first, then held or reserved
 * again (decision 22). A draft holds no coupon use, and a hold that ran out
 * gave its use back, so the coupon is handed over again.
 */
export async function reserveDraft(
  db: StaffDb,
  tenantId: string,
  orderId: string,
  options: { hold?: boolean; coupon?: CouponUse | null } = {},
): Promise<StaffReserved | Refused> {
  const answer = await call<Extract<OrderAnswer, { ok: true }>>(
    db,
    options.hold ? "hold_order" : "reserve_order",
    {
      p_tenant_id: tenantId,
      p_order_id: orderId,
      ...(options.coupon
        ? { p_request: { coupon: couponRequestOf(options.coupon) } }
        : {}),
    },
  );
  // A refusal names a rental by its place in the order, as it is.
  if (!answer.ok) return answer;
  return reservedOf(answer, asMade(answer.lines.length));
}

type Done = { ok: true; booking_id: string } & Record<string, unknown>;

/** The order functions answer `order_id`: the booking's id by its Phase 2 name too. */
const doneOf = (
  answer: ({ ok: true } & Record<string, unknown>) | Refused,
): Done | Refused =>
  answer.ok ? { ...answer, booking_id: answer.order_id as string } : answer;

/**
 * A held order becomes booked. `hold_expired`: the hold had run out; the
 * order is a draft now, to be held or reserved again (reserveDraft()).
 */
export async function confirmHold(
  db: StaffDb,
  tenantId: string,
  bookingId: string,
): Promise<Done | Refused> {
  return doneOf(
    await call(db, "confirm_order", {
      p_tenant_id: tenantId,
      p_order_id: bookingId,
    }),
  );
}

/**
 * A whole order, with who cancelled and why (the shop, unless said). Not a
 * Moto Mangos order: a member is answered `not_allowed` for those until 3M
 * (the owner, 25 Nov 2026). One
 * rental of an order is cancel_rental()'s (Phase 3 stage 5).
 */
export async function cancelReservation(
  db: StaffDb,
  tenantId: string,
  which: {
    bookingId: string;
    cancelledBy?: "customer" | "shop";
    reason?: "customer_request" | "shop_request" | "no_show" | "other";
  },
): Promise<Done | Refused> {
  return doneOf(
    await call(db, "cancel_order", {
      p_tenant_id: tenantId,
      p_order_id: which.bookingId,
      ...(which.cancelledBy ? { p_cancelled_by: which.cancelledBy } : {}),
      ...(which.reason ? { p_cancel_reason: which.reason } : {}),
    }),
  );
}

/**
 * Before pickup: fill a rental's shortage (no units named), or set the
 * units it holds.
 */
export async function assignUnits(
  db: StaffDb,
  tenantId: string,
  which: { bookingId: string; rentalId: string },
  unitIds?: string[],
): Promise<Done | Refused> {
  return doneOf(
    await call(db, "assign_order_units", {
      p_tenant_id: tenantId,
      p_order_id: which.bookingId,
      p_rental_id: which.rentalId,
      ...(unitIds === undefined ? {} : { p_unit_ids: unitIds }),
    }),
  );
}

/** A unit to another product or place, its upcoming bookings with it. */
export function moveUnit(
  db: StaffDb,
  tenantId: string,
  move: {
    unitId: string;
    productId: string;
    locationId: string;
    expectedBookings?: number;
    expectedUpdatedAt?: string;
    details?: Record<string, unknown>;
  },
): Promise<({ ok: true } & Record<string, unknown>) | Refused> {
  return call(db, "move_unit", {
    p_tenant_id: tenantId,
    p_unit_id: move.unitId,
    p_product_id: move.productId,
    p_location_id: move.locationId,
    p_expected_bookings: move.expectedBookings,
    p_expected_updated_at: move.expectedUpdatedAt,
    p_details: move.details,
  });
}
