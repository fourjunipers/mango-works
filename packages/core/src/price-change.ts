/**
 * A staff price change as a ratio (review of PR 110, S1; Mark, 4 Dec 2026:
 * a change survives a re-price as the same percentage off). A change
 * stores what it took off the price before it, num / den (฿600 to ฿450 is
 * 150 / 600); a re-price takes the same ratio of the new price off,
 * rounded half up to a whole minor unit as quote() rounds. The database
 * checks the same figure (store_charges(), migration 20261208000100).
 *
 * A price typed above the list (one-order-page plan, 14.5) is the same thing
 * with a minus: ฿250 to ฿300 took −50 of 250 off. At most ten times the price
 * is added, so a price is never more than eleven times what it was.
 */
import { divideHalfUp } from "./price-list";

export type PriceChangeRatio = { num: bigint; den: bigint };

const ZERO = BigInt(0);
const ONE = BigInt(1);
/** How many times the price a typed price may add to it. */
export const MOST_ADDED = BigInt(10);

/**
 * What a price change takes off `price` (minor units): num/den of it, half
 * up, but never all of it unless the change itself is all of it: no period
 * is made free by rounding (Mark, 4 Dec 2026, decisions 1 and 4). Below 0
 * for a price above the list: what is added, half up. The
 * database checks the same figure (store_charges()).
 */
export function priceChangeOff(price: bigint, ratio: PriceChangeRatio): bigint {
  if (ratio.den <= ZERO || ratio.num < -MOST_ADDED * ratio.den || ratio.num > ratio.den)
    throw new RangeError("A price change's ratio is between -10 and 1");
  if (price <= ZERO) return ZERO;
  if (ratio.num < ZERO) return -divideHalfUp(price * -ratio.num, ratio.den);
  if (ratio.num === ratio.den) return price;
  const off = divideHalfUp(price * ratio.num, ratio.den);
  return off >= price ? price - ONE : off;
}

/**
 * The price a change was made on, from what it came to: the fraction turned
 * round, half up. Null when the change took all of it (nothing to turn
 * round).
 */
export function priceBeforeChange(amount: bigint, ratio: PriceChangeRatio): bigint | null {
  const left = ratio.den - ratio.num;
  return left <= ZERO ? null : divideHalfUp(amount * ratio.den, left);
}

/** `part` pieces of `whole` of a price, half up. */
export function partOfPrice(price: bigint, part: bigint, whole: bigint): bigint {
  return whole <= ZERO ? price : divideHalfUp(price * part, whole);
}

/**
 * A rental's change spread over its months (Mark, 4 Dec 2026, decision 1):
 * the same ratio off each month's price, the last month taking what
 * rounding leaves so the months add up to exactly `total` off. The months
 * in billing order; answers what each takes off.
 */
export function spreadPriceChange(prices: readonly bigint[], total: bigint): bigint[] {
  if (prices.length === 0) return [];
  const whole = prices.reduce((sum, p) => sum + p, ZERO);
  if (total < -MOST_ADDED * whole || total > whole)
    throw new RangeError("A change takes off at most all of the price, or adds at most ten times it");
  if (whole === ZERO) return prices.map(() => ZERO);
  const ratio = { num: total, den: whole };
  const offs = prices.slice(0, -1).map((p) => priceChangeOff(p, ratio));
  const rest = total - offs.reduce((sum, o) => sum + o, ZERO);
  return [...offs, rest];
}
