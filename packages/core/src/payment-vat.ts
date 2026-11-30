/**
 * The VAT of one payment, and how a payment is spread over a charge's rate
 * groups (docs/phase-3-plan.md §6.4; decisions 25 and 27). Pure functions,
 * `bigint` minor units.
 *
 * **Every payment received gets its own tax invoice, and its VAT is worked
 * out once, on the payment's total, per rate group** (not summed charge by
 * charge). A payment is always a gross amount, so the formula is the same
 * for a shop whose prices include VAT and one that adds it on top:
 *
 *     VAT = gross × rate ÷ (100 + rate), half up;   net = gross − VAT
 *
 * **The database does these same sums** (the ledger functions of
 * 20261130000100_platform_payments_ledger: `platform_private.payment_vat()`
 * and `platform_private.charge_split()`), because credit is applied inside
 * the database, with no app code in between. The two are held equal by
 * apps/platform/tests/db/payments-parity.test.ts. Change one and that test
 * fails.
 */

import { divideHalfUp } from "./price-list";
import { splitProportionally } from "./quote";

const ZERO = BigInt(0);
const BP_SCALE = BigInt(10000);

/** A rate in basis points, or null for what is not taxable. */
export type RateBp = number | null;

/** What a payment put into one rate group: a gross amount. */
export type RatePart = { rateBp: RateBp; gross: bigint };

/** One rate group of a payment's tax invoice. */
export type PaymentRateGroup = {
  rateBp: RateBp;
  gross: bigint;
  net: bigint;
  vat: bigint;
};

export type PaymentVatInput = {
  /** The payment's total. */
  amount: bigint;
  /** What each of its allocations put into each rate group. */
  allocations: ReadonlyArray<{ rateGroups: readonly RatePart[] }>;
  /**
   * Money on no charge (a provider payment larger than what was open): the
   * rest of the amount, taxed at this rate (the shop's default tax profile;
   * null for none).
   */
  unplacedRateBp?: RateBp;
};

function assertRate(rateBp: RateBp): void {
  if (rateBp === null) return;
  if (!Number.isInteger(rateBp) || rateBp < 0 || rateBp > 10000) {
    throw new RangeError("A tax rate is 0 to 10000 basis points");
  }
}

/** Rates in order, with "not taxable" last: the order both sides use. */
const byRate = (a: RateBp, b: RateBp) =>
  a === b ? 0 : a === null ? 1 : b === null ? -1 : a - b;

/**
 * The VAT on a gross amount of one rate group, rounded once, half up. A
 * negative gross (a refund's group) is rounded on its size, so a refund
 * reverses exactly what its payment charged.
 */
export function vatOfGross(gross: bigint, rateBp: RateBp): bigint {
  assertRate(rateBp);
  if (rateBp === null || rateBp === 0) return ZERO;
  const rate = BigInt(rateBp);
  const size = gross < ZERO ? -gross : gross;
  const vat = divideHalfUp(size * rate, BP_SCALE + rate);
  return gross < ZERO ? -vat : vat;
}

/**
 * A payment's rate groups: the gross it put into each rate, added up over
 * its allocations (and its unplaced rest), then VAT once per group.
 */
export function paymentVat(input: PaymentVatInput): PaymentRateGroup[] {
  const gross = new Map<RateBp, bigint>();
  let placed = ZERO;
  for (const allocation of input.allocations) {
    for (const part of allocation.rateGroups) {
      assertRate(part.rateBp);
      gross.set(part.rateBp, (gross.get(part.rateBp) ?? ZERO) + part.gross);
      placed += part.gross;
    }
  }
  const rest = input.amount - placed;
  if (rest < ZERO) {
    throw new RangeError("A payment's allocations are more than its amount");
  }
  if (rest > ZERO) {
    const rate = input.unplacedRateBp ?? null;
    assertRate(rate);
    gross.set(rate, (gross.get(rate) ?? ZERO) + rest);
  }
  return [...gross.entries()]
    .filter(([, amount]) => amount !== ZERO)
    .sort(([a], [b]) => byRate(a, b))
    .map(([rateBp, amount]) => {
      const vat = vatOfGross(amount, rateBp);
      return { rateBp, gross: amount, net: amount - vat, vat };
    });
}

/**
 * How `amount` of a payment is spread over a charge's rate groups: in
 * proportion to what each group still has open, in whole minor units that
 * add up to the amount (largest remainders first, earlier groups first on a
 * tie). An amount equal to everything open takes each group's rest exactly,
 * so a charge's allocations add up to its total group by group.
 *
 * `open` is what each group can still take, in the charge's own order (its
 * rate groups, then what is not taxable). A group may be negative (a credit
 * set against one rate of a charge): it takes no share of a part payment,
 * and the payment that settles the charge takes it with the rest, so the
 * groups of that allocation still add up to the amount.
 *
 * This is the split towards a charge's total. The database also splits the
 * other way (a refund, a chargeback, a void: in proportion to what each
 * group holds); that split has no twin here, because only the database
 * makes it.
 */
export function splitOverGroups(
  amount: bigint,
  open: readonly RatePart[],
): RatePart[] {
  if (amount < ZERO) throw new RangeError("An amount can't be negative");
  const total = open.reduce((sum, part) => sum + part.gross, ZERO);
  if (amount > total) throw new RangeError("More than the charge has open");
  const shares =
    amount === total
      ? open.map((part) => part.gross)
      : splitProportionally(
          amount,
          open.map((part) => (part.gross > ZERO ? part.gross : ZERO)),
        );
  return open
    .map((part, index) => ({ rateBp: part.rateBp, gross: shares[index] }))
    .filter((part) => part.gross !== ZERO);
}
