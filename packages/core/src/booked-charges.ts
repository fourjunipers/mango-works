/**
 * The charges of a booking made at once (docs/phase-3-plan.md §3.2, §6.3;
 * decisions 3, 4, 17, 30, 37; M8; Mark's decisions of 1 Dec 2026).
 *
 * A rental over 30 days is split at booking into date-to-date month periods
 * **from its own pickup** (`addWallMonths`, on the location's clock): a bike
 * picked up on 11 Nov bills 11 Nov to 11 Dec, whatever else the order holds
 * (Mark, 1 Dec 2026). Its extras follow its months. The first month of every
 * rental, its whole length when it is not long, and every flat-fee line are
 * on the `booking` charge; each later month of each long rental is a
 * `period` charge of its own, due at its start. A later month of a line is a
 * continuation of it (`rentalStart`), so the months add up to the whole
 * rental's price to the minor unit (today's prices at both ends, frozen at
 * booking).
 *
 * **Discounts are decided once, on the whole booked rental** (`decideDiscounts`
 * runs once): minimum spend, minimum days and the coupon's dates are judged
 * on what was booked, never on one month. Then they are placed:
 *  - a percentage discount (a percentage coupon, the returning-customer
 *    discount, a staff percentage) applies to every period of the booked
 *    length, on each charge's part of its lines (decision 17), rounded per
 *    charge;
 *  - **a fixed amount (a fixed coupon, a staff amount) is spread** (Mark, 1
 *    Dec 2026): on the first charge that holds its lines, as much as that
 *    charge can take, and what is left on the following charges in turn,
 *    until the amount is used or the charges run out; never below 0 on a
 *    charge, and never on the deposit;
 *  - flat-fee lines (a fixed price) and the deposit go on the first charge
 *    only (decisions 30 and 37: the deposit is asked once per rental, never
 *    per month); time-priced extras follow each month's charge;
 *  - credits carried to the booking go on the first charge.
 * The coupon's redemption amount is what it took over all the charges
 * (`couponAmount`): exactly the sum of its amounts on them.
 *
 * Pure: amounts in `bigint` minor units. Nothing here reprices a period.
 */

import {
  decideDiscounts,
  type DiscountDecision,
  type DiscountRequest,
} from "./discounts";
import {
  quote,
  type Discount,
  type QuoteInput,
  type QuoteLineInput,
} from "./quote";
import { chargeRulesOf, rentalDays } from "./rental-days";
import { addWallMonths, fromWallClock, toWallClock } from "./zoned";

const DAY_MS = 24 * 60 * 60 * 1000;

const ZERO = BigInt(0);

/** A rental is split into month periods when it is longer than this. */
export const LONG_RENTAL_DAYS = 30;

export type PlannedCharge = {
  /** The first is the booking charge; each later month of a long rental is its own. */
  kind: "booking" | "period";
  /**
   * The period it bills: for a `period` charge its rental's month; for the
   * booking charge, from the first pickup to the end of the last line on it.
   */
  start: Date;
  end: Date;
  /** When it is due: the start of its period (decision 3). */
  dueAt: Date;
  /** For a `period` charge: the long rental's line (its vehicle, or a line standing alone). */
  rentalLineId: string | null;
  /** What to price it from: `quote()` on this gives the charge. */
  quote: QuoteInput;
};

export type BookedPlan =
  | {
      outcome: "planned";
      /** decideDiscounts' answer on the whole booking. */
      decision: Extract<DiscountDecision, { outcome: "decided" }>;
      /** The booking charge first, then the period charges by due time. */
      charges: PlannedCharge[];
      /**
       * What the coupon took over every charge: its redemption's amount.
       * 0 when no coupon was applied.
       */
      couponAmount: bigint;
    }
  | Exclude<DiscountDecision, { outcome: "decided" }>;

/** Whether a line is priced as one flat fee, whatever its length. */
const flat = (line: QuoteLineInput) =>
  line.pricing !== null &&
  (line.pricing.method === "fixed" || line.pricing.method === "free");

/**
 * Whether a rental's span is long: more than LONG_RENTAL_DAYS by its rules.
 * Pricing splits such a rental into months (below, unless its line is flat);
 * the order page names its charges by month with the same rule (issue 333).
 */
export function isLongSpan(span: QuoteLineInput["span"]): boolean {
  return (
    rentalDays(span.start, span.end, {
      timeZone: span.timeZone,
      rules: span.rules,
    }) > LONG_RENTAL_DAYS
  );
}

/** A line at its booked price is billed in the parts it was booked in. */
const isLong = (line: QuoteLineInput) =>
  !flat(line) && (line.booked ? line.booked.length > 1 : isLongSpan(line.span));

/**
 * The month boundaries of a rental, date to date from its own pickup: at
 * the pickup's time of day, or on calendar days from 00:00 on the pickup
 * date, as `rentalMonths()` counts them (charge-rules-plan.md §5.3).
 */
function months(line: QuoteLineInput): Date[] {
  const { start, end, timeZone } = line.span;
  if (line.booked) return [start, ...line.booked.map((part) => part.end)];
  const real = toWallClock(start, timeZone);
  const wall =
    chargeRulesOf(line.span.rules).dayCounting === "calendar_days"
      ? real - (((real % DAY_MS) + DAY_MS) % DAY_MS)
      : real;
  const out = [start];
  for (let month = 1; out[out.length - 1].getTime() < end.getTime(); month++) {
    if (month > 1200) throw new RangeError("A booking of more than 100 years");
    const next = fromWallClock(addWallMonths(wall, month), timeZone);
    out.push(next.getTime() < end.getTime() ? next : end);
  }
  return out;
}

/** The part of `line` inside [from, to), a continuation when it starts later. */
function piece(
  line: QuoteLineInput,
  from: Date,
  to: Date,
): QuoteLineInput | null {
  const start = Math.max(line.span.start.getTime(), from.getTime());
  const end = Math.min(line.span.end.getTime(), to.getTime());
  if (start >= end) return null;
  return {
    ...line,
    span: { ...line.span, start: new Date(start), end: new Date(end) },
    rentalStart:
      start > line.span.start.getTime() ? line.span.start : line.rentalStart,
  };
}

/** What `quote()` took for one discount over a priced invoice. */
function takenBy(input: QuoteInput, discountId: string): bigint {
  const priced = quote(input);
  if (!priced.ok) throw new RangeError("A planned charge can't be priced");
  return priced.lines.reduce(
    (sum, line) =>
      line.discounts
        .filter((each) => each.discountId === discountId)
        .reduce((lineSum, each) => lineSum + each.amount, sum),
    ZERO,
  );
}

/**
 * The charges of a booking, with the discounts decided once on all of it.
 * `request` is what `decideDiscounts` takes: the whole booked rental.
 */
export function planBookedCharges(request: DiscountRequest): BookedPlan {
  const decision = decideDiscounts(request);
  if (decision.outcome !== "decided") return decision;
  const base = request.quote;
  const couponId =
    decision.coupon?.applied === true ? decision.coupon.discountId : null;
  const byId = new Map(base.lines.map((line) => [line.id, line]));

  // Each line's rental: its vehicle when it is an extra of one here, else itself.
  const anchorOf = (line: QuoteLineInput) =>
    line.extraOf && byId.has(line.extraOf.lineId)
      ? byId.get(line.extraOf.lineId)!
      : line;
  const long = base.lines.filter(
    (line) => anchorOf(line) === line && isLong(line),
  );

  // The whole booking priced once: the deposit asked on the first charge.
  const whole = quote({ ...base, discounts: decision.discounts });
  if (!whole.ok) throw new RangeError("A decided booking can't be priced");
  const deposit = whole.deposit.amount;

  type Draft = Omit<PlannedCharge, "quote"> & { lines: QuoteLineInput[] };
  const cuts = new Map(long.map((line) => [line.id, months(line)]));
  const first: QuoteLineInput[] = [];
  const later: Draft[] = [];
  for (const line of base.lines) {
    const anchor = anchorOf(line);
    const bounds = cuts.get(anchor.id);
    if (!bounds || flat(line)) {
      first.push(line);
      continue;
    }
    const head = piece(line, bounds[0], bounds[1]);
    if (head) first.push(head);
  }
  for (const anchor of long) {
    const bounds = cuts.get(anchor.id)!;
    for (let month = 1; month + 1 < bounds.length; month++) {
      const lines = base.lines
        .filter((line) => anchorOf(line) === anchor && !flat(line))
        .map((line) => piece(line, bounds[month], bounds[month + 1]))
        .filter((line): line is QuoteLineInput => line !== null);
      if (lines.length === 0) continue;
      later.push({
        kind: "period",
        start: bounds[month],
        end: bounds[month + 1],
        dueAt: bounds[month],
        rentalLineId: anchor.id,
        lines,
      });
    }
  }
  later.sort(
    (a, b) =>
      a.start.getTime() - b.start.getTime() ||
      base.lines.indexOf(byId.get(a.rentalLineId!)!) -
        base.lines.indexOf(byId.get(b.rentalLineId!)!),
  );
  const firstStart = new Date(
    Math.min(...first.map((l) => l.span.start.getTime())),
  );
  const drafts: Draft[] = [
    {
      kind: "booking",
      start: firstStart,
      end: new Date(Math.max(...first.map((l) => l.span.end.getTime()))),
      dueAt: firstStart,
      rentalLineId: null,
      lines: first,
    },
    ...later,
  ];

  const inputs: QuoteInput[] = drafts.map((draft, index) => ({
    ...base,
    lines: draft.lines,
    discounts: [],
    credits: index === 0 ? base.credits : [],
    // A deposit per vehicle stays per vehicle on the first charge (stage 9):
    // it holds the first month of every rental, so the same vehicles and
    // quantities ask for the same amount, and each line keeps its own
    // deposit (lineDeposits), which tells one rental's deposit from
    // another's on the order. Any other deposit is the whole booking's,
    // fixed on the first charge.
    deposit:
      index === 0
        ? whole.deposit.setting.mode === "per_product"
          ? base.deposit
          : {
              shop: base.deposit.shop,
              customer: null,
              order:
                deposit > ZERO
                  ? { mode: "fixed_per_order", amount: deposit }
                  : { mode: "none" },
            }
        : { shop: { mode: "none" }, customer: null, order: { mode: "none" } },
  }));

  // The discounts in the order decided: a percentage on each charge holding
  // its lines; a fixed amount spread over the charges in turn.
  for (const discount of decision.discounts) {
    const on = (input: QuoteInput) => {
      const present = new Set(input.lines.map((line) => line.id));
      return discount.lines === "all"
        ? ("all" as const)
        : discount.lines.filter((id) => present.has(id));
    };
    if (discount.percentBp !== undefined) {
      for (const input of inputs) {
        const lines = on(input);
        if (lines !== "all" && lines.length === 0) continue;
        input.discounts = [...(input.discounts ?? []), { ...discount, lines }];
      }
      continue;
    }
    let left = discount.amount;
    for (const input of inputs) {
      if (left <= ZERO) break;
      const lines = on(input);
      if (lines !== "all" && lines.length === 0) continue;
      const placed: Discount = { ...discount, lines, amount: left };
      const taken = takenBy(
        { ...input, discounts: [...(input.discounts ?? []), placed] },
        discount.id,
      );
      if (taken === ZERO) continue;
      input.discounts = [
        ...(input.discounts ?? []),
        { ...placed, amount: taken },
      ];
      left -= taken;
    }
  }

  const charges: PlannedCharge[] = drafts.map((draft, index) => ({
    kind: draft.kind,
    start: draft.start,
    end: draft.end,
    dueAt: draft.dueAt,
    rentalLineId: draft.rentalLineId,
    quote: inputs[index],
  }));
  return {
    outcome: "planned",
    decision,
    charges,
    couponAmount: couponId
      ? charges.reduce((sum, each) => sum + takenBy(each.quote, couponId), ZERO)
      : ZERO,
  };
}
