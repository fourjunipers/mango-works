/**
 * The pure rules behind the order page's priced changes (Phase 3 stage 9;
 * lib/order-changes.ts builds the requests with them). No database and no
 * price read: which time is late, where an extension's month charges start
 * and end, which charges a date change or a cancel re-prices, what a swap's
 * pricing option charges for the new bike, how old a priced time may be,
 * and the Return dialog's late-charge fields. Amounts are worked out only
 * from figures the caller passes in (a discount, a deposit, VAT on a
 * charge), never priced from a list here.
 *
 * Amounts are `bigint` minor units, except on the Return path: the late
 * preview and `LateOverride` carry `number` minor units, so
 * `returnRequest()` and `lateReturnRequest()` take them as numbers, and the
 * Return dialog's helpers (`lateOverrideOf()`, `returnLateOverride()`,
 * `lateDiscountWordsShown()`, `waitsForTax()`) read the amount staff typed
 * with parseMoney() into one. A request's charges (`mergedCharge()`) carry
 * their amounts as strings, as sent. Every time is a Date (an ISO string in
 * a request).
 */
import { LONG_RENTAL_DAYS } from "@mango/core/booked-charges";
import { divideHalfUp } from "@mango/core/price-list";
import { vatFor, type DepositSetting } from "@mango/core/quote";
import type { Json } from "@mango/core/quote-snapshot";
import type { SentCharge } from "@mango/booking/order-edits";
import { chargeRulesOf, rentalDays, type ChargeRules } from "@mango/core/rental-days";
import { carryDiscount, type OldSeasons, type PeriodAmounts, type SwapAmounts } from "@mango/core/rental-period";
import { addWallMonths, fromWallClock, toWallClock } from "@mango/core/zoned";
import { parseMoney } from "./money";
import type { LateOverride } from "./order-changes";

const ZERO = BigInt(0);
const DAY_MS = 86_400_000;

/** The one thing logged when an early return's seasons can't be priced (issue 220). */
export const EARLY_RETURN_SEASON_UNPRICED = "early_return_season_unpriced";

/**
 * The old product's seasons an early return splits its unused part by
 * (issue 220, Mark, 14 Dec 2026, option B). When they can't be priced
 * (null) the return is never refused (decision 3): no season, so the
 * credit is today's list-only split, and only the code is logged, never a
 * message or an error object. A swap refuses instead (cant_be_priced).
 */
export function earlyReturnSeasons(seasons: OldSeasons | null): OldSeasons {
  if (seasons) return seasons;
  console.warn(EARLY_RETURN_SEASON_UNPRICED);
  return { period: ZERO, left: ZERO };
}

/**
 * Late = the recorded return is after the booked end plus the ORDER's grace
 * (orders.charge_rules, fixed when the order was made; never the shop's
 * grace of today)
 * (return_rental(), edit_return_time(): `late_return_grace_minutes`).
 */
export function isLate(
  endsAt: Date,
  returnedAt: Date,
  graceMinutes: number,
): boolean {
  return returnedAt.getTime() > endsAt.getTime() + graceMinutes * 60_000;
}

/** When a return becomes late. */
export function lateFrom(endsAt: Date, graceMinutes: number): Date {
  return new Date(endsAt.getTime() + graceMinutes * 60_000);
}

/**
 * The periods an extension bills, one charge each (plan §6.1, decisions 3
 * and 17): a rental that comes to more than 30 days (by the order's charge
 * rules) runs in month periods date to date from its own pickup, so the
 * added time is cut at each month boundary it crosses; a shorter rental's
 * extension is one period. Each runs from the end before it, the first from
 * the old end. On calendar days the months run from 00:00 on the pickup
 * date, as a booking's months do (charge-rules-plan §5.3, decision D).
 */
export function extensionPeriods(input: {
  rentalStart: Date;
  wasEnd: Date;
  newEnd: Date;
  timeZone: string;
  /** The order's charge rules. Absent: the default rules. */
  rules?: ChargeRules;
}): { start: Date; end: Date }[] {
  const { rentalStart, wasEnd, newEnd, timeZone, rules } = input;
  if (newEnd.getTime() <= wasEnd.getTime())
    throw new RangeError("An extension ends after the rental's end");
  const long =
    rentalDays(rentalStart, newEnd, { timeZone, rules }) > LONG_RENTAL_DAYS;
  if (!long) return [{ start: wasEnd, end: newEnd }];
  const real = toWallClock(rentalStart, timeZone);
  const wall =
    chargeRulesOf(rules).dayCounting === "calendar_days"
      ? real - (((real % DAY_MS) + DAY_MS) % DAY_MS)
      : real;
  const cuts: Date[] = [];
  for (let month = 1; month <= 1200; month++) {
    const at = fromWallClock(addWallMonths(wall, month), timeZone);
    if (at.getTime() >= newEnd.getTime()) break;
    if (at.getTime() > wasEnd.getTime()) cuts.push(at);
  }
  const edges = [wasEnd, ...cuts, newEnd];
  return edges.slice(0, -1).map((start, i) => ({ start, end: edges[i + 1] }));
}

/**
 * The order a rental's period lines are read in for "the last period"
 * (lastPeriodOf(): what Extend and a late charge carry), latest first and
 * fully fixed (review of PR 150, S1): the later end, then the later start,
 * then the line written later, then the greater id. After a swap the closed
 * booked line and the swap's line share their end; the swap's starts later
 * (a swap is always strictly inside its period), so it wins, whatever order
 * the database returns the rows in.
 */
export function lastBookedFirst(
  a: { period_start: string | null; period_end: string | null; created_at: string; id: string },
  b: { period_start: string | null; period_end: string | null; created_at: string; id: string },
): number {
  const at = (v: string | null) => (v === null ? Number.NEGATIVE_INFINITY : Date.parse(v));
  return (
    at(b.period_end) - at(a.period_end) ||
    at(b.period_start) - at(a.period_start) ||
    Date.parse(b.created_at) - Date.parse(a.created_at) ||
    (a.id < b.id ? 1 : a.id > b.id ? -1 : 0)
  );
}

/** A charge as an edit sees it: its kind, and the rentals its lines bill. */
export type ChargeBilling = {
  id: string;
  kind: string;
  rentalIds: readonly (string | null)[];
};

/** The charge kinds that bill a booking's rentals before pickup. */
export const repricedKinds = [
  "booking",
  "period",
  "addition",
  "difference",
] as const;

/**
 * The charges an edit re-prices and the rentals it prices again (stage 5's
 * edits: change_rental_dates, cancel_rental, swap_order_coupon): every
 * booking, period, addition or difference charge with a line on one of the
 * rentals changed, and, since such a charge also bills other rentals, every
 * charge billing those, until nothing new is found. The edit's new quote is
 * then of exactly those rentals (less the cancelled ones), so a charge is
 * never half re-priced. Extension, late, swap and early-return charges are
 * never re-priced here: they come after pickup, which an edit is before.
 */
export function repricedSet(
  charges: readonly ChargeBilling[],
  changed: readonly string[],
): { chargeIds: string[]; rentalIds: string[] } {
  const kinds = repricedKinds as readonly string[];
  const billing = charges.filter((c) => kinds.includes(c.kind));
  const rentals = new Set(changed);
  const chosen = new Set<string>();
  for (let grew = true; grew; ) {
    grew = false;
    for (const c of billing) {
      if (chosen.has(c.id)) continue;
      if (c.rentalIds.some((r) => r !== null && rentals.has(r))) {
        chosen.add(c.id);
        grew = true;
        for (const r of c.rentalIds) if (r !== null) rentals.add(r);
      }
    }
  }
  return {
    chargeIds: billing.filter((c) => chosen.has(c.id)).map((c) => c.id),
    rentalIds: [...rentals],
  };
}

/**
 * The charges a change of a held or booked order re-prices (repricedSet()),
 * in two parts priced apart (issue 315, Mark, 18 Dec 2026: an added rental
 * never gets the booking's coupon, also when it is changed in one request
 * with the booked rental). The set is split by its own closure: charges
 * that share a rental, directly or through other charges, are one group
 * and are never taken apart.
 *
 * - `booked`: every group that holds a booking charge, WHOLE: its period
 *   and difference charges, and an addition that a difference joins to it
 *   (a paid order moved together before the fix has one difference billing
 *   both the booked and the added rental: that order stays one part).
 * - `added`: the groups with no booking charge (added rentals).
 *
 * A rental changed that no charge bills goes with the booked part (as
 * before the split), or with the added part when nothing else is re-priced.
 * Each part lists its charges in the order given and the rentals they bill.
 */
export function repricedParts(
  charges: readonly ChargeBilling[],
  changed: readonly string[],
): Record<"booked" | "added", { chargeIds: string[]; rentalIds: string[] }> {
  const set = repricedSet(charges, changed);
  const chosen = charges.filter((c) => set.chargeIds.includes(c.id));
  const booked = { chargeIds: [] as string[], rentalIds: [] as string[] };
  const added = { chargeIds: [] as string[], rentalIds: [] as string[] };
  const placed = new Set<string>();
  for (const c of chosen) {
    if (placed.has(c.id)) continue;
    const group = repricedSet(
      chosen,
      c.rentalIds.filter((r): r is string => r !== null),
    );
    const part = chosen.some((x) => x.kind === "booking" && group.chargeIds.includes(x.id))
      ? booked
      : added;
    for (const id of group.chargeIds) placed.add(id);
    part.chargeIds.push(...group.chargeIds);
    for (const r of group.rentalIds) if (!part.rentalIds.includes(r)) part.rentalIds.push(r);
  }
  const loose = set.rentalIds.filter(
    (r) => !booked.rentalIds.includes(r) && !added.rentalIds.includes(r),
  );
  (booked.chargeIds.length > 0 || added.chargeIds.length === 0 ? booked : added).rentalIds.push(...loose);
  const inOrder = (ids: string[]) => chosen.filter((c) => ids.includes(c.id)).map((c) => c.id);
  return {
    booked: { chargeIds: inOrder(booked.chargeIds), rentalIds: booked.rentalIds },
    added: { chargeIds: inOrder(added.chargeIds), rentalIds: added.rentalIds },
  };
}

/** A swap's pricing option, as the shop allows (products-redesign §9.19). */
export type SwapOption = "remainder" | "prorated" | "no_charge" | "manual";

/**
 * The swap pricing options a member is offered: the shop's, less "manual"
 * when the member may not change a price (`staff_can_change_price`, which
 * swap_rental_unit() checks too: `price_change_not_allowed`), and the
 * default moved to the first one left when it was "manual" (review of PR
 * 109). As the leftover choices leave "refund" out without the refund
 * permission. A shop that allows only "manual" leaves such a member no
 * choice: the default stays, and the database refuses it in words.
 */
export function swapChoicesFor(
  options: readonly SwapOption[],
  fallback: SwapOption,
  may: { change_price: boolean },
): { options: SwapOption[]; option: SwapOption } {
  const allowed = options.filter((o) => o !== "manual" || may.change_price);
  return {
    options: allowed,
    option: allowed.includes(fallback) ? fallback : (allowed[0] ?? fallback),
  };
}

/**
 * What a swap is, from both bikes priced plain over each billed period left
 * (swapFor(), answered before anything else is priced): the rest of the
 * period the swap falls in and each later month the swap re-prices, each
 * priced after seasons at today's prices (issue 288, Mark, 17 Dec 2026,
 * Q1 a: a bike of the same list price with a season of its own over the
 * days left is priced, both ways):
 *  - `same_price`: every period left costs the same on both (decision 3,
 *    Mark, 4 Dec 2026), only the vehicle changes and no charge is written.
 *    Another unit of the same product is always this, whatever is left;
 *  - `last_charged_day`: another product with nothing left to charge on
 *    either bike (issue 174, Mark, 11 Dec 2026, decision B): priced as any
 *    swap, ฿0 now, so its ฿0 swap charge records the option later days are
 *    priced by (laterProductOf()). Nothing left to charge means no billed
 *    day left, judged on both bikes' list prices (issue 301, Mark, 17 Dec
 *    2026, Q1 a, as before PR 300): two bikes at ฿0 after seasons over
 *    every day left (฿300 -> ฿500, −100% on both) are the same price;
 *  - `priced`: any other swap.
 * The same total over the rest is not enough: seasons in different months
 * (month 2 −฿600 on one, month 3 +฿600 on the other) are priced.
 * A price staff typed on the rental never moves to another model (one-order-
 * page plan, 14.9): with one (`typedPrice`) another product is never the same
 * price, however the list prices compare, since the new bike goes at its own.
 * `old` and `new` are each period's prices after seasons; `oldList` and
 * `newList` its list prices.
 */
export function swapKindOf(rest: {
  periods: readonly { old: bigint; new: bigint; oldList: bigint; newList: bigint }[];
  sameProduct: boolean;
  typedPrice?: boolean;
}): "same_price" | "last_charged_day" | "priced" {
  if (rest.periods.some((p) => p.old !== p.new)) return "priced";
  const nothingLeft = rest.periods.every((p) => p.oldList === ZERO && p.newList === ZERO);
  if (rest.sameProduct) return "same_price";
  return nothingLeft ? "last_charged_day" : rest.typedPrice ? "priced" : "same_price";
}

/**
 * The options a swap on the last charged day offers (issue 174, Mark, 13
 * Dec 2026): the member's own (swapChoicesFor()) with "manual" left out,
 * since nothing is left to charge and a manual swap there would price later
 * days as "remainder" does. `chosen` stays when offered; "manual" (the
 * shop's default, say) becomes "remainder" by name, else the first left.
 * Null when nothing is left (a shop offering only Manual, or a member
 * offered only Manual): there is no choice to make, so the swap is the
 * same-price swap it was before issue 174 (the coordinator's read of PR 195).
 */
export function lastDaySwapChoices(
  options: readonly SwapOption[],
  chosen: SwapOption,
): { options: SwapOption[]; option: SwapOption } | null {
  const left: SwapOption[] = options.filter((o) => o !== "manual");
  if (left.length === 0) return null;
  const option = left.includes(chosen)
    ? chosen
    : left.includes("remainder")
      ? "remainder"
      : left[0];
  return { options: left, option };
}

/**
 * The ratio a last-day swap's ฿0 line carries to later days (issue 174,
 * Mark, 13 Dec 2026: the customer's discount exactly as a swap one day
 * earlier with the same option would carry it). `earlier` is that earlier
 * swap's amounts (swapAmounts()) and `newDay` its new period's price after
 * seasons and before any discount: the earlier swap's line would be charged
 * the option's figure, never above `newDay` (swapFor() brings the line to it
 * by a discount, never a surcharge), so the ratio is that figure of
 * `newDay`. Null for "no_charge" (its line is skipped: the line before it
 * gives the ratio), for "manual" (not offered on the last day), for a new
 * period priced ฿0 (nothing to carry), and for a figure of ฿0 (review of
 * PR 195): the day-earlier twin's line is then ฿0, and a ฿0 line carries
 * nothing (lastPeriodOf()), so later days are at full price there too.
 */
export function lastDaySwapRatio(
  earlier: Pick<SwapAmounts, "unusedCharged" | "remainder" | "proratedDifference">,
  option: SwapOption,
  keepDiscount: boolean,
  newDay: bigint,
): PeriodAmounts | null {
  if (option === "no_charge" || option === "manual" || newDay <= ZERO) return null;
  const figure = swapNewCharged(earlier, option, keepDiscount);
  if (figure <= ZERO) return null;
  return { priceBeforeDiscount: newDay, charged: figure < newDay ? figure : newDay };
}

/**
 * The day-earlier twin a last-day swap's ฿0 period line records in its
 * snapshot (`last_day_twin`, written by swapFor(), issue 196): where that
 * twin swap is made, its new period's price and what its line is charged.
 * Null for anything else (a line written before issue 196 included: a
 * second swap off it is priced as before), and for a start outside
 * [the rental's start, the period's end) (Fable's review of PR 199): before
 * the pickup swapAmounts() would throw, at or after the period's end the
 * twin's span would be empty. swapFor() never writes one there.
 */
export function lastDayTwinOf(
  snapshot: unknown,
  bounds: { rentalStart: Date; periodEnd: Date },
): { start: Date; priceBeforeDiscount: bigint; charged: bigint } | null {
  const twin = (snapshot as { last_day_twin?: { start?: unknown; price_before_discount?: unknown; charged?: unknown } } | null)
    ?.last_day_twin;
  const int = (v: unknown) => (typeof v === "string" && /^[0-9]+$/.test(v) ? BigInt(v) : null);
  const before = int(twin?.price_before_discount);
  const charged = int(twin?.charged);
  const start = typeof twin?.start === "string" ? Date.parse(twin.start) : Number.NaN;
  if (before === null || charged === null || charged > before || Number.isNaN(start)) return null;
  if (start < bounds.rentalStart.getTime() || start >= bounds.periodEnd.getTime()) return null;
  return { start: new Date(start), priceBeforeDiscount: before, charged };
}

/**
 * What the new bike's period is charged before the old bike's unused part
 * is set against it (settleSwap): "remainder" the new bike's remainder (at
 * the customer's discount when the shop keeps it), "prorated" the unused
 * part plus the prorated difference, "no charge" just the unused part (the
 * customer pays nothing more), "manual" the unused part plus what staff
 * typed (the extra, which may be below 0). Never below 0.
 */
export function swapNewCharged(
  amounts: Pick<
    SwapAmounts,
    "unusedCharged" | "remainder" | "proratedDifference"
  >,
  option: SwapOption,
  keepDiscount: boolean,
  manualExtra: bigint = ZERO,
): bigint {
  let charged: bigint;
  switch (option) {
    case "remainder":
      charged = keepDiscount
        ? amounts.remainder.keepDiscount.newCharged
        : amounts.remainder.fullPrice.newCharged;
      break;
    case "prorated":
      charged = amounts.unusedCharged + amounts.proratedDifference.amount;
      break;
    case "no_charge":
      charged = amounts.unusedCharged;
      break;
    case "manual":
      charged = amounts.unusedCharged + manualExtra;
      break;
  }
  return charged < ZERO ? ZERO : charged;
}

/**
 * The staff discount that brings a line priced at `list` down to `target`:
 * 0 when the target is the list price or above (a discount never raises a
 * price; the line is then charged at its list).
 */
export function discountTo(list: bigint, target: bigint): bigint {
  return target < list ? list - target : ZERO;
}

/**
 * A vehicle's added or late day before any discount: quote()'s list price
 * and its price after seasons (what the line comes to with nothing off).
 */
export type LaterDayPrice = { list: bigint; seasonPrice: bigint };

/**
 * The staff discount on the vehicle's added or late day (Extend, the late
 * charge), issue 152 (Mark, 10 Dec 2026):
 *  - `last`, the last billed period's ratio (lastPeriodOf()), carried as
 *    before (carryDiscount() of the list price), never above 100%: the day
 *    never costs more than its own price;
 *  - `floor`, after a manual swap: the day never costs less than the lower
 *    of (a) what it would have cost with no swap, the product priced before
 *    the swap at the ratio of the line before the swap's, and (b) the new
 *    bike's price after seasons. A ฿0 manual upgrade from ฿300 to ฿500 is
 *    ฿300 a day; a downgrade to ฿200 with −฿250 typed is ฿200, not ฿50.
 */
export function laterDayOff(
  day: LaterDayPrice,
  last: PeriodAmounts | null,
  floor: { price: LaterDayPrice; last: PeriodAmounts | null } | null = null,
): bigint {
  const off = (price: LaterDayPrice, ratio: PeriodAmounts | null) => {
    // Above 100% (carryDiscount() refuses it): nothing off, never a surcharge.
    if (!ratio || ratio.charged >= ratio.priceBeforeDiscount) return ZERO;
    return discountTo(price.list, carryDiscount(price.list, ratio));
  };
  const carriedOff = off(day, last);
  if (!floor) return carriedOff;
  const atLeastZero = (n: bigint) => (n < ZERO ? ZERO : n);
  const carried = atLeastZero(day.seasonPrice - carriedOff);
  const noSwap = atLeastZero(floor.price.seasonPrice - off(floor.price, floor.last));
  const lowest = noSwap < day.seasonPrice ? noSwap : day.seasonPrice;
  const target = carried > lowest ? carried : lowest;
  return day.seasonPrice - target;
}

/** num ÷ den in basis points, rounded half up (as the early return's percentBp); below 0 for a price above the list. */
export const basisPoints = (num: bigint, den: bigint): number =>
  num < ZERO ? -basisPoints(-num, den) : Number((num * BigInt(10_000) + den / BigInt(2)) / den);

/**
 * The percent the Return dialog's words say the late charge includes
 * (issue 163; issue 241). Words only: never an amount. Null, no words, when
 *  - a season applies on the late day (Mark, 15 Dec 2026): neither the
 *    list-price ratio nor the seasoned one is what came off;
 *  - the vehicle's line has nothing off, a ratio that rounds to nothing
 *    (`lineOff`, the minor units that really came off the line);
 *  - the ratio is the last period's and a manual swap's floor moved the
 *    day's price, so the percent would not be what came off.
 * `inForce` is the change carried on the line, else `last` its last booked
 * period's ratio.
 */
export function lateDiscountBp(p: {
  inForce: { num: bigint; den: bigint } | null;
  last: PeriodAmounts | null;
  day: LaterDayPrice;
  floor: { price: LaterDayPrice; last: PeriodAmounts | null } | null;
  lineOff: bigint;
}): number | null {
  if (p.day.seasonPrice !== p.day.list) return null;
  if (p.lineOff <= ZERO) return null;
  let bp: number | null = null;
  if (p.inForce) {
    bp = basisPoints(p.inForce.num, p.inForce.den);
  } else if (p.last && p.last.priceBeforeDiscount > ZERO && p.last.charged < p.last.priceBeforeDiscount) {
    const carriedOff = laterDayOff(p.day, p.last);
    if (carriedOff > ZERO && carriedOff === laterDayOff(p.day, p.last, p.floor))
      bp = basisPoints(p.last.priceBeforeDiscount - p.last.charged, p.last.priceBeforeDiscount);
  }
  return bp === 0 ? null : bp;
}

/**
 * What a line priced through laterDayOff() carried (issue 205, Mark, 13 and
 * 14 Dec 2026): the ratio it took off the list price, and after a manual
 * swap its floor, the product priced before that swap and the ratio it was
 * priced at. `last` null: nothing to carry, the day at its price.
 */
export type LaterDayRatios = {
  last: PeriodAmounts | null;
  floor: { productId: string; last: PeriodAmounts | null } | null;
};

const amountsOf = (r: PeriodAmounts) => ({
  price_before_discount: r.priceBeforeDiscount.toString(),
  charged: r.charged.toString(),
});

/**
 * The record a line priced through laterDayOff() keeps in its snapshot
 * (`later_day_ratio`, issue 205): exactly the ratio and floor it was priced
 * with, as integer strings of minor units, never worked out again from the
 * line. Its next read (laterDayRatioOf()) then takes the same ratio off the
 * list price, where the line's own charged ÷ (list + season) would drift once
 * a season and a discount meet on it (฿330, then ฿335).
 */
export function laterDayRecord(
  last: PeriodAmounts,
  floor: { productId: string; last: PeriodAmounts | null } | null,
): Record<string, Json> {
  return {
    ...amountsOf(last),
    ...(floor ? { floor: { product_id: floor.productId, ...(floor.last ? amountsOf(floor.last) : {}) } } : {}),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

/** A recorded ratio: integer strings, a price above 0, charged at most the price. */
function recordedRatio(o: Record<string, unknown>): PeriodAmounts | null {
  const int = (v: unknown) => (typeof v === "string" && /^[0-9]+$/.test(v) ? BigInt(v) : null);
  const before = int(o.price_before_discount);
  const charged = int(o.charged);
  if (before === null || charged === null || before <= ZERO || charged > before) return null;
  return { priceBeforeDiscount: before, charged };
}

/**
 * The ratios a line's snapshot recorded (`later_day_ratio`, laterDayRecord()),
 * the one place a later day's read of such a line is decided (issue 205):
 *  - null: no record (a line written before issue 205, a booking's line, a
 *    staff price change's, a manual or no-charge swap's, a late charge's), or
 *    one that can't be read, its floor included: ignored, never a made-up
 *    ratio, as lastDayRatioOf() ignores a malformed `last_day_ratio`. The
 *    line is then read as before;
 *  - for a day after the booked period (Extend, the late charge, the
 *    dialog's later days: the default), a recorded 0% with no floor carries
 *    nothing (decision 1, Mark, 14 Dec 2026), as a ฿0 booking line does:
 *    `last` null, the day at its price; and a floor recorded at 0% carries
 *    nothing either (Fable's fault 3 on PR 213): `floor.last` null, the
 *    floor's product at full price;
 *  - inside the booked period (`inPeriod`: a swap's "keep the customer's
 *    discount", Fable's fault 2 on PR 213, Mark's rule of 14 Dec 2026) the
 *    same ratio again, 0% included, as #198 keeps the booking's discount for
 *    the rest of the booked period;
 *  - otherwise the ratio and the floor as recorded. A 0% with a floor stays
 *    0% (a manual swap's ฿0 line, whose floor applies: issue 152).
 */
export function laterDayRatioOf(
  snapshot: unknown,
  options: { inPeriod?: boolean } = {},
): LaterDayRatios | null {
  const record = isObject(snapshot) ? snapshot.later_day_ratio : undefined;
  if (!isObject(record)) return null;
  const last = recordedRatio(record);
  if (!last) return null;
  let floor: LaterDayRatios["floor"] = null;
  if (record.floor !== undefined) {
    const f = record.floor;
    if (!isObject(f) || typeof f.product_id !== "string" || !UUID.test(f.product_id)) return null;
    const priced = f.price_before_discount !== undefined || f.charged !== undefined;
    const floorLast = priced ? recordedRatio(f) : null;
    if (priced && !floorLast) return null;
    floor = {
      productId: f.product_id,
      last: floorLast && floorLast.charged === ZERO && !options.inPeriod ? null : floorLast,
    };
  }
  if (last.charged === ZERO && !floor && !options.inPeriod) return { last: null, floor: null };
  return { last, floor };
}

/**
 * One swap of a rental, in order (reservations.swapped_at): the products
 * from and to, the swap charge's option, or null where the swap wrote no
 * charge (the same price for the rest of the rental, decision 3: a swap to
 * another unit of the same product, or one on the last charged day), and
 * that charge's id.
 */
export type SwapStep = {
  from: string;
  to: string;
  option: SwapOption | null;
  chargeId: string | null;
};

/**
 * The product a rental's added and late days are priced by after its swaps
 * (issue 152, Mark, 8 and 10 Dec 2026, and after Fable's review of PR 173),
 * walking them in order from the booked product: only a swap that charged
 * the new bike's price (remainder, prorated, manual) moves to the new bike.
 * A no-charge swap and a swap that wrote no charge keep the price as it was
 * (฿300 swapped free to a ฿500 bike, then that bike for another ฿500 unit:
 * still ฿300). Also:
 *  - `skip`: the no-charge swaps' charges, whose period line never gives the
 *    ratio carried (its amount is the old bike's unused part, not a
 *    discount): the line before it does;
 *  - `manual`: each manual swap's charge, with the product later days were
 *    priced by before it (laterDayOff()'s floor).
 */
export function laterProductOf(
  booked: string,
  steps: readonly SwapStep[],
): { productId: string; skip: Set<string>; manual: Map<string, string> } {
  let productId = booked;
  const skip = new Set<string>();
  const manual = new Map<string, string>();
  for (const step of steps) {
    // No charge written: nothing to say the price changed.
    if (step.option === null) continue;
    if (step.option === "no_charge") {
      if (step.chargeId !== null) skip.add(step.chargeId);
      continue;
    }
    if (step.option === "manual" && step.chargeId !== null) manual.set(step.chargeId, productId);
    productId = step.to;
  }
  return { productId, skip, manual };
}

/**
 * The deposit of charges added to an order that already asked its own
 * (an addition, or a re-priced charge that is not the booking charge),
 * by the setting in force (Mark, 3 Dec 2026; plan §6.4, decision 37: a
 * deposit is asked once):
 *  - none, or a fixed amount per order: nothing (the order asked it once,
 *    on its booking charge);
 *  - per vehicle: the new vehicles' own deposits (the setting as it is,
 *    which puts each on its vehicle's line);
 *  - a percentage: that percentage of the added vehicles' price only (what
 *    each comes to, VAT included); nothing when only gear or services are
 *    added.
 * Returned as the deposit setting to price the added charge with.
 */
export function addedDeposit(
  setting: DepositSetting,
  vehicles: readonly { amount: bigint; taxRateBp: number | null }[],
  taxInclusive: boolean,
): DepositSetting {
  switch (setting.mode) {
    case "none":
    case "fixed_per_order":
      return { mode: "none" };
    case "per_product":
      return setting;
    case "percent_of_order": {
      const gross = vehicles.reduce(
        (sum, v) =>
          sum +
          (taxInclusive || v.taxRateBp === null
            ? v.amount
            : vatFor(v.amount, v.taxRateBp, false).gross),
        ZERO,
      );
      const amount = divideHalfUp(gross * BigInt(setting.percentBp), BigInt(10_000));
      return amount > ZERO
        ? { mode: "fixed_per_order", amount }
        : { mode: "none" };
    }
  }
}

/**
 * How far back "now" is sent (re-check of PR 106, Mark 3 Dec 2026): 30
 * seconds, well inside the database's allowance below, so the time a
 * request takes to arrive never carries it over that line.
 */
export const NOW_MARGIN_MS = 30_000;

/**
 * How far back a return needs no permission and no reason: the database's
 * allowance (migration 20261207000100, `v_now - interval '2 minutes'`).
 * The Return dialog asks a reason for a time picked further back.
 */
export const BACK_DATED_AFTER_MS = 120_000;

/** "Now" as it is priced and sent: this clock less the margin. */
export const nowSent = (now: Date = new Date()): Date =>
  new Date(now.getTime() - NOW_MARGIN_MS);

/**
 * Issue 234 part 2, rule R-B (Mark, 15 Dec 2026): how long the price a
 * Swap, Return or Return early dialog showed may be confirmed, by the age
 * of the time it was priced at (P), on this server's clock. 30:00 is
 * accepted, 30:01 refused (staff get about 29:30 of it: P is the clock less
 * the 30-second margin). The database refuses past 30 minutes too, by its
 * own clock, and refuses any P in its future (in_the_future).
 */
export const PRICE_MAX_AGE_MS = 30 * 60_000;

/**
 * How far ahead of this server's clock a P may be (another server's clock
 * running fast): 60 seconds. Checked here only (Mark, 15 Dec 2026, Q1);
 * the database refuses any future time.
 */
export const PRICE_MAX_AHEAD_MS = 60_000;

/** stale_price when P is more than 30 minutes old or more than 60 seconds ahead of `now`; null when it may be confirmed. */
export function priceTimeRefusal(pricedAt: Date, now: Date = new Date()): "stale_price" | null {
  const age = now.getTime() - pricedAt.getTime();
  return age > PRICE_MAX_AGE_MS || -age > PRICE_MAX_AHEAD_MS ? "stale_price" : null;
}

/**
 * return_rental()'s request (the Return dialog).
 *  - `asNow` (staff kept the dialog's "now"): priced at `at`, the time the
 *    preview priced at (P), and recorded at it: `returned_at` and
 *    `priced_at` both P (R-B, Mark 15 Dec 2026). The database takes it as
 *    now up to 30 minutes back (stale_price after), with no permission and
 *    no reason, and never in its future.
 *  - A time staff picked carries their reason (a return dated before now
 *    needs one, and staff_can_edit_return_time); no priced_at.
 *  - Late: the charge priced, or waived with a reason. Late with the late
 *    time priced at 0 (`amount` 0: a few hours booked are billed a whole
 *    day): `no_late_charge`, never a 0 charge or a waiver, whoever returns
 *    it (Mark, 3 Dec 2026; migration 20261207000100); with `free_booking`
 *    when a 100% staff price change made it free (CR3, decision H).
 *
 * `now` and `lateFrom` are no longer read (before R-B an on-time "now" sent
 * no time); they stay in the input for its callers.
 */
export function returnRequest(input: {
  asNow: boolean;
  at: Date;
  now: Date;
  lateFrom: Date;
  late: boolean;
  charge: unknown | null;
  /** The late charge priced (minor units); 0: nothing to pay. */
  amount?: number | null;
  waiveReason: string | null;
  reason: string | null;
  /**
   * Late with nothing to pay because the rental carries a 100% staff price
   * change (decision H): "free_booking" beside "no_late_charge".
   */
  freeBooking?: boolean;
}): Record<string, unknown> {
  const request: Record<string, unknown> = { returned_at: input.at.toISOString() };
  if (input.asNow) request.priced_at = input.at.toISOString();
  const reason = input.reason?.trim();
  if (!input.asNow && reason) request.reason = reason;
  if (input.late && input.amount === 0) {
    request.no_late_charge = true;
    if (input.freeBooking) request.free_booking = true;
  } else if (input.late) {
    const waive = input.waiveReason?.trim();
    if (waive) request.waive_reason = waive;
    else if (input.charge) request.late_charge = input.charge;
  }
  return request;
}

/**
 * The Return request from a late charge priced at `at` (lateChargeFor()'s
 * answer), as returnRequest() builds it: returnFor()'s and Confirm's
 * (confirmReturn()), so the two send the same.
 */
export function lateReturnRequest(
  built: {
    preview: { late: boolean; lateFrom: string; amount: number | null; freeBooking?: boolean };
    charge: unknown | null;
    waive: string | null;
  },
  asNow: boolean,
  at: Date,
  now: Date,
  waiveReason: string | null,
  reason: string | null,
): Record<string, unknown> {
  return returnRequest({
    asNow,
    at,
    now,
    lateFrom: new Date(built.preview.lateFrom),
    late: built.preview.late,
    charge: built.charge,
    // A waiver typed as ฿0 is a waiver, never "nothing to pay".
    amount: built.waive ? null : built.preview.amount,
    waiveReason: built.waive ?? waiveReason,
    reason,
    freeBooking: built.preview.freeBooking,
  });
}

/**
 * Charges as one, for editCharges()' comparison: their totals, VAT and
 * deposits added, their rate groups added by rate, their lines together.
 * Each figure is what store_charges() would keep for them separately.
 */
export function mergedCharge(
  charges: readonly { total: string; tax_total: string; deposit?: string; rate_groups: Json; snapshot: Json; lines: Record<string, Json>[] }[],
): SentCharge {
  const big = (v: Json | undefined) => BigInt(typeof v === "string" || typeof v === "number" ? v : 0);
  const groups = new Map<number | null, Record<string, bigint>>();
  for (const c of charges)
    for (const g of (c.rate_groups ?? []) as Record<string, Json>[]) {
      const rate = typeof g.rate_bp === "number" ? g.rate_bp : null;
      const at = groups.get(rate) ?? { base: ZERO, net: ZERO, vat: ZERO, gross: ZERO };
      for (const k of ["base", "net", "vat", "gross"]) at[k] += big(g[k]);
      groups.set(rate, at);
    }
  return {
    kind: "booking",
    priced_at: "",
    total: charges.reduce((s, c) => s + BigInt(c.total), ZERO).toString(),
    tax_total: charges.reduce((s, c) => s + BigInt(c.tax_total), ZERO).toString(),
    deposit: charges.reduce((s, c) => s + BigInt(c.deposit ?? "0"), ZERO).toString(),
    rate_groups: [...groups].map(([rate_bp, g]) => ({
      rate_bp,
      base: g.base.toString(),
      net: g.net.toString(),
      vat: g.vat.toString(),
      gross: g.gross.toString(),
    })),
    snapshot: charges[0]?.snapshot ?? {},
    lines: charges.flatMap((c) => c.lines),
  };
}

/**
 * Whether a late-charge dialog's Confirm must wait for its "with VAT" line
 * (Fable's N9, charge rules CR4): where the shop adds VAT on top, the
 * amount staff type is before VAT, and they must see what it comes to with
 * VAT before they save. So Confirm stays disabled while that line is being
 * priced (and while it is refused). VAT in the price, or nothing typed:
 * nothing to wait for.
 */
export function waitsForTax(input: {
  taxAdded: boolean | undefined;
  typed: number | null;
  priced: boolean;
}): boolean {
  return input.taxAdded === true && input.typed !== null && !input.priced;
}

/** A preview's refusals that say nothing about what was asked: it got no answer, or none for now. */
const SAYS_NOTHING = ["no_answer", "server_error", "try_again"];

/**
 * Whether the Return dialog offers Price again for its "with VAT" line
 * (issue 270 item 2): Confirm waits for that line (waitsForTax()) and its
 * answer was lost or said nothing, so nothing would ask it again until
 * staff change the amount or the time. Price again starts the next round,
 * which asks the line again; its lost answer counts as none, so Confirm
 * goes on waiting. A refusal about the amount (price_too_high) is staff's
 * to answer by changing it.
 */
export function offersTaxPriceAgain(input: {
  taxAdded: boolean | undefined;
  typed: number | null;
  priced: boolean;
  /** The with-VAT line's refusal, or null when it has none. */
  refusal: string | null;
}): boolean {
  return waitsForTax(input) && input.refusal !== null && SAYS_NOTHING.includes(input.refusal);
}

/**
 * Whether the Return dialog offers Price again for its plain preview
 * (issue 270): the preview's answer was lost or said nothing, so Confirm
 * (which needs it) stays off and nothing would ask it again until staff
 * change the time. Price again starts the next round, which asks it again.
 * Nothing is offered while it is still being priced (no refusal yet), and
 * a refusal that says something is not answered by asking again.
 */
export function offersPlainPriceAgain(refusal: string | null): boolean {
  return refusal !== null && SAYS_NOTHING.includes(refusal);
}

/**
 * Staff's own amount for the late charge (charge-rules-plan §4.5, decision
 * E): a member with the change-price permission types a lower amount (a
 * price change on the late lines) or 0 (recorded as a waiver, with the
 * reason). The server prices and checks it (price_too_high,
 * price_change_not_allowed, waive_reason_needed).
 */
export type LateChange = { on: boolean; amount: string; reason: string };
export const noLateChange: LateChange = { on: false, amount: "", reason: "" };

/**
 * Late with the late time priced at 0 (a few hours booked are billed a
 * whole day, a free booking): nothing to pay and nothing to waive (Mark,
 * 3 Dec 2026). The Return dialog's helpers below derive it from the
 * preview themselves (issue 258 item 5), so no caller can pass a pair that
 * disagrees; the dialog reads it from here for what it shows.
 */
export function lateNothingToPay(late: { late: boolean; amount: number | null } | undefined): boolean {
  return late?.late === true && late.amount === 0;
}

/** What is sent: null with the box off; "bad" while the amount can't be read or a 0 has no reason. */
export function lateOverrideOf(change: LateChange, currency: string): LateOverride | null | "bad" {
  if (!change.on) return null;
  const minor = parseMoney(change.amount, currency);
  if (minor === null || minor < 0) return "bad";
  if (minor === 0 && change.reason.trim() === "") return "bad";
  return { amount: minor, reason: change.reason };
}

/**
 * The Return dialog's "Change the late charge", as its Confirm sends it:
 * null while the waiver is ticked or there is nothing to pay, and while the
 * preview is not late (issue 253 c, Mark, 15 Dec 2026): a time picked
 * before the booked end returns on time, as with the box off, and the
 * amount typed stays in the form for a late time picked again.
 */
export function returnLateOverride(input: {
  late: { late: boolean; amount: number | null } | undefined;
  waiving: boolean;
  change: LateChange;
  currency: string;
}): LateOverride | null | "bad" {
  if (input.late?.late !== true || input.waiving || lateNothingToPay(input.late)) return null;
  return lateOverrideOf(input.change, input.currency);
}

/**
 * Whether the Return dialog shows its "Includes the booking's discount" line
 * (issue 241, Mark, 15 Dec 2026): not while the amount staff typed differs
 * from `computed`, the late charge as the preview computed it (before VAT
 * where the shop adds VAT on top: what the amount is typed against). Empty,
 * unreadable or equal to the computed amount: shown. Words only.
 */
export function lateDiscountWordsShown(input: {
  change: LateChange;
  currency: string;
  computed: number;
}): boolean {
  if (!input.change.on) return true;
  const minor = parseMoney(input.change.amount, input.currency);
  return minor === null || minor === input.computed;
}

/**
 * The Return dialog's "Waive the late charge", as its Confirm counts it:
 * whether the waiver applies (nothing to pay: none to waive), the reason
 * sent with it (null: none), and whether Confirm waits for that reason.
 * It applies only while the preview is late with something to pay (Mark,
 * 15 Dec 2026, issue 253): a time picked before the booked end hides the
 * box, so its tick and reason stay in the form but neither hold Confirm
 * nor are sent, and back at a late time they apply again.
 */
export function returnWaiver(input: {
  late: { late: boolean; amount: number | null } | undefined;
  waive: boolean;
  why: string;
}): { waiving: boolean; reason: string | null; needsReason: boolean } {
  const waiving = input.late?.late === true && input.waive && !lateNothingToPay(input.late);
  return { waiving, reason: waiving ? input.why : null, needsReason: waiving && input.why.trim() === "" };
}
