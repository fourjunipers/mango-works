/**
 * The charges of a booking made at once (docs/phase-3-plan.md §3.2, §6.3;
 * decisions 3, 4, 17, 30, 37; M8).
 *
 * A rental over 30 days is split at booking into date-to-date month periods
 * from its pickup (`addWallMonths`, on the location's clock), each its own
 * charge with `due_at` at its start: the first is the `booking` charge, the
 * rest are `period` charges. A later period of a line is a continuation of
 * it (`rentalStart`), so the periods add up to the whole rental's price to
 * the minor unit (today's prices at both ends, frozen at booking).
 *
 * **Discounts are decided once, on the whole booked rental** (`decideDiscounts`
 * runs once): minimum spend, minimum days and the coupon's dates are judged
 * on what was booked, never on one month. Then they are placed:
 *  - a percentage discount (a percentage coupon, the returning-customer
 *    discount, a staff percentage) applies to every period of the booked
 *    length, on each charge's part of its lines (decision 17);
 *  - a fixed amount (a fixed coupon, a staff amount) goes on the first charge
 *    that holds its lines (decision 17: the first);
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
import { rentalDays } from "./rental-days";
import { addWallMonths, fromWallClock, toWallClock } from "./zoned";

const ZERO = BigInt(0);

/** A rental is split into month periods when it is longer than this. */
export const LONG_RENTAL_DAYS = 30;

export type PlannedCharge = {
  /** The first is the booking charge; each later month period is its own. */
  kind: "booking" | "period";
  /** The month period it bills: its own start and end. */
  start: Date;
  end: Date;
  /** When it is due: the start of its period (decision 3). */
  dueAt: Date;
  /** What to price it from: `quote()` on this gives the charge. */
  quote: QuoteInput;
};

export type BookedPlan =
  | {
      outcome: "planned";
      /** decideDiscounts' answer on the whole booking. */
      decision: Extract<DiscountDecision, { outcome: "decided" }>;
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

const isLong = (line: QuoteLineInput) =>
  rentalDays(line.span.start, line.span.end, {
    timeZone: line.span.timeZone,
    rules: line.span.rules,
  }) > LONG_RENTAL_DAYS;

/** The month boundaries from `origin` up to and past `last`, on the clock of `timeZone`. */
function boundaries(origin: Date, last: Date, timeZone: string): Date[] {
  const wall = toWallClock(origin, timeZone);
  const out = [origin];
  for (let month = 1; out[out.length - 1].getTime() < last.getTime(); month++) {
    if (month > 1200) throw new RangeError("A booking of more than 100 years");
    const next = fromWallClock(addWallMonths(wall, month), timeZone);
    out.push(next.getTime() < last.getTime() ? next : last);
  }
  return out;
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

  const single = (): BookedPlan => {
    const only: QuoteInput = { ...base, discounts: decision.discounts };
    const starts = base.lines.map((line) => line.span.start.getTime());
    const ends = base.lines.map((line) => line.span.end.getTime());
    const start = new Date(Math.min(...starts));
    return {
      outcome: "planned",
      decision,
      charges: [
        {
          kind: "booking",
          start,
          end: new Date(Math.max(...ends)),
          dueAt: start,
          quote: only,
        },
      ],
      couponAmount: couponId ? takenBy(only, couponId) : ZERO,
    };
  };
  if (base.lines.length === 0 || !base.lines.some(isLong)) return single();

  // The whole booking priced once: the deposit asked on the first charge.
  const whole = quote({ ...base, discounts: decision.discounts });
  if (!whole.ok) throw new RangeError("A decided booking can't be priced");
  const deposit = whole.deposit.amount;

  const origin = new Date(
    Math.min(...base.lines.map((line) => line.span.start.getTime())),
  );
  const last = new Date(
    Math.max(...base.lines.map((line) => line.span.end.getTime())),
  );
  const timeZone = base.lines[0].span.timeZone;
  const cuts = boundaries(origin, last, timeZone);

  const pieces: QuoteLineInput[][] = [];
  for (let index = 0; index + 1 < cuts.length; index++) {
    const from = cuts[index];
    const to = cuts[index + 1];
    const lines: QuoteLineInput[] = [];
    for (const line of base.lines) {
      if (flat(line) || !isLong(line)) {
        // A flat fee, or a line that is not long: whole, on the first charge
        // that its pickup falls in (the first, for a booking made at once).
        const home =
          line.span.start.getTime() >= from.getTime() &&
          (line.span.start.getTime() < to.getTime() ||
            index === cuts.length - 2);
        if (home) lines.push(line);
        continue;
      }
      const start = Math.max(line.span.start.getTime(), from.getTime());
      const end = Math.min(line.span.end.getTime(), to.getTime());
      if (start >= end) continue;
      lines.push({
        ...line,
        span: { ...line.span, start: new Date(start), end: new Date(end) },
        rentalStart:
          start > line.span.start.getTime()
            ? line.span.start
            : line.rentalStart,
      });
    }
    // An extra whose vehicle is not on this charge stands alone on it.
    const ids = new Set(lines.map((line) => line.id));
    pieces.push(
      lines.map((line) =>
        line.extraOf && !ids.has(line.extraOf.lineId)
          ? { ...line, extraOf: null }
          : line,
      ),
    );
  }

  /** The discount as it applies to one charge, or null when it doesn't. */
  const placed = (
    discount: Discount,
    index: number,
    lines: QuoteLineInput[],
  ): Discount | null => {
    const present = new Set(lines.map((line) => line.id));
    const on =
      discount.lines === "all"
        ? "all"
        : discount.lines.filter((id) => present.has(id));
    if (on !== "all" && on.length === 0) return null;
    if (discount.percentBp !== undefined) return { ...discount, lines: on };
    // A fixed amount: the first charge holding any of its lines.
    const first = pieces.findIndex((each) =>
      each.some(
        (line) => discount.lines === "all" || discount.lines.includes(line.id),
      ),
    );
    return first === index ? { ...discount, lines: on } : null;
  };

  const charges: PlannedCharge[] = pieces.map((lines, index) => {
    const first = index === 0;
    const discounts = decision.discounts
      .map((discount) => placed(discount, index, lines))
      .filter((discount): discount is Discount => discount !== null);
    return {
      kind: first ? "booking" : "period",
      start: cuts[index],
      end: cuts[index + 1],
      dueAt: cuts[index],
      quote: {
        ...base,
        lines,
        discounts,
        credits: first ? base.credits : [],
        deposit: first
          ? {
              shop: base.deposit.shop,
              customer: null,
              order:
                deposit > ZERO
                  ? { mode: "fixed_per_order", amount: deposit }
                  : { mode: "none" },
            }
          : { shop: { mode: "none" }, customer: null, order: { mode: "none" } },
      },
    };
  });

  return {
    outcome: "planned",
    decision,
    charges,
    couponAmount: couponId
      ? charges.reduce((sum, each) => sum + takenBy(each.quote, couponId), ZERO)
      : ZERO,
  };
}
