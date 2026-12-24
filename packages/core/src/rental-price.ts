/**
 * The price of one unit for one rental, before quantity, seasons, discounts
 * and tax (docs/products-redesign.md §9.3 and §9.18; steps 1 and 2 of the
 * pricer's fixed order, §9.9). Pure functions, `bigint` minor units.
 *
 * Ways of pricing:
 *  - flat fee per period: amount × every started hour, day, week or month
 *  - fixed price: the amount, whatever the length
 *  - by rental length: a price list (below)
 *  - free: 0
 *
 * By rental length (owner decisions, 15 Nov 2026):
 *  1. Under 24 hours, when the list has an hourly price: every started hour ×
 *     the hourly price, never more than the 1-day total.
 *  2. 30 days or fewer: the list's total for that many days. So a rental never
 *     costs more than the list's price for the same number of days.
 *  3. From 31 days: whole months, date to date from the pickup date, at the
 *     monthly price (the list's 30-day total), plus leftover days at the
 *     product's long-stay daily rate. With no rate set it is the monthly
 *     price ÷ 30. Leftover days never cost more than one more month.
 *     A rental of 31 started days that is still short of its first calendar
 *     month (1 Jan 10:00 to 31 Jan 12:00) costs the monthly price.
 */

import { divideHalfUp, LIST_DAYS, type ResolvedList } from "./price-list";
import {
  chargeRulesOf,
  isUnderOneDay,
  rentalDays,
  rentalHours,
  rentalMonths,
  returnWall as readReturnWall,
  type ChargeRules,
} from "./rental-days";
import { fromWallClock, startOfZonedDay, toWallClock } from "./zoned";

const ZERO = BigInt(0);

export type PricePeriod = "hour" | "day" | "week" | "month";

export type Pricing =
  | {
      method: "tiered";
      list: ResolvedList;
      /** For each leftover day after whole months. Empty = monthly ÷ 30. */
      longStayDay?: bigint | null;
    }
  | { method: "per_period"; amount: bigint; period: PricePeriod }
  | { method: "fixed"; amount: bigint }
  | { method: "free" };

export type RentalSpan = {
  start: Date;
  end: Date;
  /** The location's time zone: days and months run on its wall clock. */
  timeZone: string;
  rules?: ChargeRules;
};

/** How the amount was worked out, for the screen and the order's record. */
export type PriceBasis =
  | {
      kind: "hours";
      hours: number;
      hourly: bigint;
      capped: boolean;
      /**
       * Calendar days only (Q6): how many calendar days the cap was the
       * price of, 1 or 2, the dates the rental touches. Absent on 24-hour
       * periods, where the cap is always the 1-day total.
       */
      capDays?: number;
    }
  | { kind: "list"; days: number }
  | {
      kind: "months";
      days: number;
      months: number;
      monthly: bigint;
      leftoverDays: number;
      longStayDay: bigint;
      /** True when the product has no rate of its own. */
      longStayFromMonthly: boolean;
      /** True when the leftover days were held to one more month. */
      leftoverCapped: boolean;
      /** True when 31 days have started but the first month is not complete. */
      underOneMonth: boolean;
    }
  | { kind: "periods"; period: PricePeriod; count: number }
  | { kind: "fixed" }
  | { kind: "free" }
  /**
   * A later period of a rental (an extension, or the new bike after a swap):
   * the price of the whole rental to this period's end, less the price of the
   * rental up to this period's start. See `continuationPrice`.
   */
  | {
      kind: "continuation";
      rentalStart: Date;
      whole: UnitPrice;
      soFar: UnitPrice;
    }
  /**
   * A booked rental made longer before its pickup: what was booked at its
   * booked price, and the added time from `addedFrom` (booked-price.ts).
   */
  | {
      kind: "booked_and_added";
      booked: UnitPrice;
      /** The added time, as a continuation at the prices when it was added. */
      added: UnitPrice;
      addedFrom: Date;
    }
  /**
   * The late part of a rental returned after its booked end
   * (charge-rules-plan.md §4.1): `lateReturnPrice()`.
   */
  | {
      kind: "late_return";
      /** The line's own pickup. */
      rentalStart: Date;
      /** The recorded return. */
      returnedAt: Date;
      /** Where the return counts as being after the grace: a boundary, or the return. */
      chargedTo: Date;
      /** The whole late days (and late hours of an hourly booking), as a continuation. */
      days: UnitPrice | null;
      /** The hourly part-day (§4.1 step 3), its own piece for seasons. */
      hours: LateHours | null;
    };

/** The hourly part-day of a late return (§4.1 step 3, §6.4). */
export type LateHours = {
  /** Started hours from the start of the last charged day to the return. */
  hours: number;
  hourly: bigint;
  /** True when the hours cost more than the day and the day's price was taken. */
  capped: boolean;
  /** What that day costs in full: its list step, or the long-stay rate. */
  dayPrice: bigint;
  amount: bigint;
  /** The start of the day it belongs to (seasons, §5.4). */
  dayStart: Date;
};

export type UnitPrice = { amount: bigint; basis: PriceBasis };

function assertPositive(value: bigint, what: string): void {
  if (typeof value !== "bigint" || value <= ZERO) {
    throw new RangeError(`${what} must be more than 0`);
  }
}

/** The long-stay daily rate in use: the product's own, or the monthly price ÷ 30. */
export function longStayRate(
  monthly: bigint,
  longStayDay?: bigint | null,
): { rate: bigint; fromMonthly: boolean } {
  if (longStayDay === undefined || longStayDay === null) {
    return {
      rate: divideHalfUp(monthly, BigInt(LIST_DAYS)),
      fromMonthly: true,
    };
  }
  assertPositive(longStayDay, "The long-stay daily rate");
  return { rate: longStayDay, fromMonthly: false };
}

function tieredPrice(
  list: ResolvedList,
  longStayDay: bigint | null | undefined,
  span: RentalSpan,
  byDays = false,
): UnitPrice {
  if (list.days.length !== LIST_DAYS) {
    throw new RangeError(`A price list has ${LIST_DAYS} days`);
  }
  const options = { timeZone: span.timeZone, rules: span.rules };
  const days = rentalDays(span.start, span.end, options);

  // Under 24 hours on the real clock, in both counting modes (Q6): every
  // started hour, never more than what the day count would cost (the 1-day
  // total on 24-hour periods; the 1 or 2 calendar days it touches).
  if (
    !byDays &&
    list.hourly !== null &&
    isUnderOneDay(span.start, span.end, options)
  ) {
    const hours = rentalHours(span.start, span.end);
    const byHour = list.hourly * BigInt(hours);
    const calendar = chargeRulesOf(span.rules).dayCounting === "calendar_days";
    const cap = list.days[(calendar ? days : 1) - 1];
    const capped = byHour > cap;
    return {
      amount: capped ? cap : byHour,
      basis: {
        kind: "hours",
        hours,
        hourly: list.hourly,
        capped,
        ...(calendar ? { capDays: days } : {}),
      },
    };
  }

  if (days <= LIST_DAYS) {
    return { amount: list.days[days - 1], basis: { kind: "list", days } };
  }

  const { months, leftoverDays } = rentalMonths(span.start, span.end, options);
  const monthly = list.days[LIST_DAYS - 1];
  const { rate, fromMonthly } = longStayRate(monthly, longStayDay);
  // The 31st day can start before the first month is complete (a 31-day month,
  // returned later in the day than the pickup). That is the monthly price:
  // not less than 30 days cost, not more than the month it is about to become.
  const underOneMonth = months === 0;
  const leftover = rate * BigInt(leftoverDays);
  const leftoverCapped = !underOneMonth && leftover > monthly;
  return {
    amount:
      monthly * BigInt(months) +
      (underOneMonth || leftoverCapped ? monthly : leftover),
    basis: {
      kind: "months",
      days,
      months,
      monthly,
      leftoverDays,
      longStayDay: rate,
      longStayFromMonthly: fromMonthly,
      leftoverCapped,
      underOneMonth,
    },
  };
}

/** Every started period. A week is 7 days; a month is date to date. */
export function chargedPeriods(period: PricePeriod, span: RentalSpan): number {
  const options = { timeZone: span.timeZone, rules: span.rules };
  switch (period) {
    case "hour":
      return rentalHours(span.start, span.end);
    case "day":
      return rentalDays(span.start, span.end, options);
    case "week":
      return Math.ceil(rentalDays(span.start, span.end, options) / 7);
    case "month": {
      const { months, leftoverDays } = rentalMonths(
        span.start,
        span.end,
        options,
      );
      return months + (leftoverDays > 0 ? 1 : 0);
    }
  }
}

/**
 * The list price of one unit for the rental. Seasons, quantity, discounts and
 * tax come after it, in `quote()`.
 */
export function unitPrice(pricing: Pricing, span: RentalSpan): UnitPrice {
  return priceOf(pricing, span, false);
}

/** `unitPrice`, or with `byDays` the day count's price even under 24 hours. */
function priceOf(
  pricing: Pricing,
  span: RentalSpan,
  byDays: boolean,
): UnitPrice {
  switch (pricing.method) {
    case "tiered":
      return tieredPrice(pricing.list, pricing.longStayDay, span, byDays);
    case "per_period": {
      assertPositive(pricing.amount, "The price");
      const count = chargedPeriods(pricing.period, span);
      return {
        amount: pricing.amount * BigInt(count),
        basis: { kind: "periods", period: pricing.period, count },
      };
    }
    case "fixed":
      assertPositive(pricing.amount, "The price");
      return { amount: pricing.amount, basis: { kind: "fixed" } };
    case "free":
      return { amount: ZERO, basis: { kind: "free" } };
  }
}

/**
 * The list price of a later period of a rental, priced as a continuation
 * (docs/products-redesign.md §9.19; owner decisions, 15 Nov 2026):
 *
 *   price of the whole rental, from the original pickup to this period's end
 * − price of the rental from the original pickup to this period's start
 *
 * Both at the prices passed in, which are today's, so a price rise reaches
 * only the new period and nothing reprices a period already billed. The
 * rental's clock runs from the original pickup: whole months renew at the
 * monthly price (month 13 costs one month), and days after the first month
 * cost the long-stay daily rate (a month extended by 14 days costs 14 of
 * them, not the two-week price).
 *
 * `span` is the new period; `rentalStart` is the original pickup.
 */
export function continuationPrice(
  pricing: Pricing,
  span: RentalSpan,
  rentalStart: Date,
): UnitPrice {
  if (!(rentalStart.getTime() < span.start.getTime())) {
    throw new RangeError("A continuation starts after the original pickup");
  }
  if (!(span.start.getTime() < span.end.getTime())) {
    throw new RangeError("The new end must be after the current end");
  }
  const whole = unitPrice(pricing, { ...span, start: rentalStart });
  const soFar = unitPrice(pricing, {
    ...span,
    start: rentalStart,
    end: span.start,
  });
  if (whole.amount < soFar.amount) {
    // A price list never falls as days rise, so this can't happen.
    throw new RangeError("A longer rental can't cost less than a shorter one");
  }
  return {
    amount: whole.amount - soFar.amount,
    basis: { kind: "continuation", rentalStart, whole, soFar },
  };
}

// ------------------------------------------------------------- late returns

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MINUTE_MS = 60 * 1000;

const floorToDate = (wall: number) =>
  wall - (((wall % DAY_MS) + DAY_MS) % DAY_MS);

/**
 * A day boundary: the instant it falls on, and the end to price a rental to
 * so that it counts exactly the days up to the boundary.
 *
 * Days are counted on the wall clock. Where the clocks skip the boundary's
 * time (New York's 02:30 on a spring-forward night), the boundary is the
 * instant the clocks jump (03:00), as a calendar day starts at 01:00 where
 * midnight is skipped (Fable's review of PR 140, finding 2). That instant
 * reads past the boundary on the clock, so a rental priced to it would count
 * one day more. The days up to the boundary are counted to the instant
 * before the jump instead: the last instant of the day before it.
 */
type DayBoundary = { at: Date; pricedTo: Date };

/** The first instant at or after which a clock in `timeZone` reads more than `wall`. */
function firstInstantPast(wall: number, timeZone: string): Date {
  // fromWallClock() places a skipped time the gap's length past it, so the
  // jump is between a few hours before that and it.
  let hi = fromWallClock(wall, timeZone).getTime();
  let lo = hi - 6 * HOUR_MS;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (toWallClock(new Date(mid), timeZone) > wall) hi = mid;
    else lo = mid;
  }
  return new Date(hi);
}

/** The instant a clock in `timeZone` reads `wall`, or when it jumps past a skipped `wall`. */
function boundaryAtWall(wall: number, timeZone: string): DayBoundary {
  const at = fromWallClock(wall, timeZone);
  if (toWallClock(at, timeZone) === wall) return { at, pricedTo: at };
  const jump = firstInstantPast(wall, timeZone);
  return { at: jump, pricedTo: new Date(jump.getTime() - 1) };
}

/**
 * The start of a rental's `n`th charged day (1 is the pickup's).
 * 24-hour periods: the pickup + (n − 1) × 24 hours on the clock (or the
 * jump, where the clocks skip that time). Calendar days: the first instant
 * of the pickup date + (n − 1) dates, which is 00:00, or 01:00 where the
 * clocks skip midnight; the calendar widening already reads that instant as
 * the end of the day before.
 */
function chargedDayStart(
  rentalStart: Date,
  n: number,
  span: RentalSpan,
): DayBoundary {
  const wall = toWallClock(rentalStart, span.timeZone);
  if (chargeRulesOf(span.rules).dayCounting === "periods_24h") {
    return boundaryAtWall(wall + (n - 1) * DAY_MS, span.timeZone);
  }
  const noon = floorToDate(wall) + (n - 1) * DAY_MS + 12 * HOUR_MS;
  const at = startOfZonedDay(fromWallClock(noon, span.timeZone), span.timeZone);
  return { at, pricedTo: at };
}

/** Where a late return counts as being, worked out once per rental (§4.1 step 1). */
export type LatePoint = {
  returnedAt: Date;
  /** The latest grace boundary when the return is within its grace; else the return. */
  chargedTo: Date;
  /**
   * The end each line is priced to: `chargedTo`, or for a return snapped to
   * a day boundary the clocks skipped, the instant before the jump, so it
   * counts exactly the days to the boundary.
   */
  pricedTo: Date;
  withinGrace: boolean;
  /** True when the latest grace boundary is a charged-day boundary, not the booked end. */
  atDayBoundary: boolean;
  /** The latest grace boundary at or before the return. */
  boundary: Date;
  /** Decided by the vehicle's line: hourly only when it is priced by the hour. */
  rentalClass: "day" | "hour";
};

/**
 * Step 1 of a late return (charge-rules-plan.md §4.1; decisions A, F, G, I):
 * the grace at the booked end and at every charged-day boundary after it.
 * Worked out **once per rental, from the vehicle's line** (`vehicle`: its
 * pricing, and its own pickup to booked end as `span`); every extra on the
 * rental snaps with it.
 *
 *  - The class is "hour" when the vehicle line is priced by the hour (a
 *    price list's hourly price under 24 hours, or a flat fee per hour);
 *    otherwise "day", also for a fixed-price or free vehicle.
 *  - The boundaries are the booked end B, then each charged-day boundary
 *    after it (24-hour periods: the pickup + k × 24 hours on the clock;
 *    calendar days: the first instant of each date). An hourly rental has
 *    the day boundaries only from 24 hours after its pickup (G).
 *  - The latest boundary b at or before the return wins. A return at or
 *    within the grace after b counts as at b.
 */
export function lateReturnPoint(
  vehicle: { pricing: Pricing; span: RentalSpan },
  returnedAt: Date,
): LatePoint {
  const { pricing, span } = vehicle;
  const rules = chargeRulesOf(span.rules);
  const pickup = span.start;
  const bookedEnd = span.end;
  if (!(pickup.getTime() < bookedEnd.getTime())) {
    throw new RangeError("The booked end must be after the pickup");
  }
  if (!(returnedAt.getTime() > bookedEnd.getTime())) {
    throw new RangeError("A late return is after the booked end");
  }
  const options = { timeZone: span.timeZone, rules: span.rules };
  const rentalClass =
    (pricing.method === "tiered" &&
      pricing.list.hourly !== null &&
      isUnderOneDay(pickup, bookedEnd, options)) ||
    (pricing.method === "per_period" && pricing.period === "hour")
      ? "hour"
      : "day";

  const zone = span.timeZone;
  const pickupWall = toWallClock(pickup, zone);
  // As rentalDays() reads it: the latest time the clock has shown since the
  // pickup (issue 142), so a return in the hour repeated after the clocks go
  // back counts as at the moment they went back.
  const returnWall = readReturnWall(pickup, returnedAt, zone);
  // The latest day boundary at or before the return, and its wall clock.
  let dayBoundary: DayBoundary | null;
  let dayBoundaryWall: number;
  if (rules.dayCounting === "periods_24h") {
    const k = Math.floor((returnWall - pickupWall) / DAY_MS);
    dayBoundaryWall = pickupWall + k * DAY_MS;
    dayBoundary = k >= 1 ? boundaryAtWall(dayBoundaryWall, zone) : null;
  } else {
    // The first instant of the return's date, as the return reads (issue 142).
    dayBoundaryWall = floorToDate(returnWall);
    const at = fromWallClock(dayBoundaryWall, zone);
    dayBoundary = { at, pricedTo: at };
  }
  const usable =
    dayBoundary !== null &&
    dayBoundary.at.getTime() > bookedEnd.getTime() &&
    dayBoundary.at.getTime() <= returnedAt.getTime() &&
    (rentalClass === "day" || dayBoundaryWall >= pickupWall + DAY_MS);
  const boundary: DayBoundary = usable
    ? dayBoundary!
    : { at: bookedEnd, pricedTo: bookedEnd };
  const withinGrace =
    returnedAt.getTime() <=
    boundary.at.getTime() + rules.graceMinutes * MINUTE_MS;
  return {
    returnedAt,
    chargedTo: withinGrace ? boundary.at : returnedAt,
    pricedTo: withinGrace ? boundary.pricedTo : returnedAt,
    withinGrace,
    atDayBoundary: usable,
    boundary: boundary.at,
    rentalClass,
  };
}

/**
 * The late charge of one line, one unit, before quantity, seasons, discounts
 * and tax (charge-rules-plan.md §4.1 steps 2 and 3):
 *
 *   priceLate(pickup → R) − price(pickup → booked end)
 *
 * on the line's own pickup and booked end (`span`), where R is where the
 * return counts as being after the grace (`point`, from the rental's vehicle
 * line; pass the return itself for a line that is its own vehicle), and
 * `priceLate` replaces the last charged day by its started hours at the
 * hourly price, never more than that day in full, when the rules have
 * hourly late charging on, the line has an hourly price, R is 24 hours or
 * more after the pickup, counts more days than the booking, and falls
 * before that day's end. A fixed or free line, and a return that counts as
 * at the booked end, cost 0.
 */
export function lateReturnPrice(
  pricing: Pricing,
  span: RentalSpan,
  point: LatePoint | Date,
): UnitPrice {
  const late =
    point instanceof Date ? lateReturnPoint({ pricing, span }, point) : point;
  const pickup = span.start;
  const bookedEnd = span.end;
  if (!(pickup.getTime() < bookedEnd.getTime())) {
    throw new RangeError("The booked end must be after the pickup");
  }
  if (!(late.returnedAt.getTime() > bookedEnd.getTime())) {
    throw new RangeError("A late return is after the booked end");
  }
  const to = late.chargedTo;
  const nothing = (): UnitPrice => ({
    amount: ZERO,
    basis: {
      kind: "late_return",
      rentalStart: pickup,
      returnedAt: late.returnedAt,
      chargedTo: to,
      days: null,
      hours: null,
    },
  });
  if (pricing.method === "fixed" || pricing.method === "free") return nothing();
  // Priced to `pricedTo`: on a skipped boundary, exactly the days to it.
  const end = late.pricedTo;
  if (!(to.getTime() > bookedEnd.getTime())) return nothing();
  if (!(end.getTime() > bookedEnd.getTime())) return nothing();

  const rules = chargeRulesOf(span.rules);
  const options = { timeZone: span.timeZone, rules: span.rules };
  const whole = { ...span, end };
  const n = rentalDays(pickup, end, options);
  const m = rentalDays(pickup, bookedEnd, options);
  const hourly = pricing.method === "tiered" ? pricing.list.hourly : null;

  // The hourly part-day: never for a return snapped to a day boundary.
  let dayStart: DayBoundary | null = null;
  let dayEnd: DayBoundary | null = null;
  if (
    rules.lateHourly &&
    hourly !== null &&
    n > m &&
    !(late.withinGrace && late.atDayBoundary) &&
    !isUnderOneDay(pickup, end, options)
  ) {
    dayStart = chargedDayStart(pickup, n, whole);
    dayEnd = chargedDayStart(pickup, n + 1, whole);
    // A return exactly at a day's end is a full day; one at its start has
    // nothing of it.
    if (
      !(to.getTime() < dayEnd.at.getTime()) ||
      !(to.getTime() > dayStart.at.getTime())
    ) {
      dayStart = dayEnd = null;
    }
  }

  if (dayStart === null || dayEnd === null || hourly === null) {
    const days = continuationPrice(
      pricing,
      { ...span, start: bookedEnd, end },
      pickup,
    );
    return {
      amount: days.amount,
      basis: {
        kind: "late_return",
        rentalStart: pickup,
        returnedAt: late.returnedAt,
        chargedTo: to,
        days,
        hours: null,
      },
    };
  }

  const booked = unitPrice(pricing, span);
  const toDayStart = priceOf(
    pricing,
    { ...span, end: dayStart.pricedTo },
    true,
  );
  const toDayEnd = priceOf(pricing, { ...span, end: dayEnd.pricedTo }, true);
  const dayPrice = toDayEnd.amount - toDayStart.amount;
  const hours = rentalHours(dayStart.at, to);
  const byHour = hourly * BigInt(hours);
  const capped = byHour > dayPrice;
  const partDay = capped ? dayPrice : byHour;
  const daysAmount = toDayStart.amount - booked.amount;
  if (daysAmount < ZERO || dayPrice < ZERO) {
    // A price list never falls as days rise, so this can't happen.
    throw new RangeError("A longer rental can't cost less than a shorter one");
  }
  const days: UnitPrice | null =
    dayStart.at.getTime() > bookedEnd.getTime() || daysAmount !== ZERO
      ? {
          amount: daysAmount,
          basis: {
            kind: "continuation",
            rentalStart: pickup,
            whole: toDayStart,
            soFar: booked,
          },
        }
      : null;
  return {
    amount: daysAmount + partDay,
    basis: {
      kind: "late_return",
      rentalStart: pickup,
      returnedAt: late.returnedAt,
      chargedTo: to,
      days,
      hours: {
        hours,
        hourly,
        capped,
        dayPrice,
        amount: partDay,
        dayStart: dayStart.at,
      },
    },
  };
}
