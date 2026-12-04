/**
 * A staff price change as a ratio (review of PR 110, S1; Mark, 4 Dec 2026:
 * a change survives a re-price as the same percentage off). A change
 * stores what it took off the price before it, num / den (฿600 to ฿450 is
 * 150 / 600); a re-price takes the same ratio of the new price off,
 * rounded half up to a whole minor unit as quote() rounds. The database
 * checks the same figure (store_charges(), migration 20261208000100).
 */
import { divideHalfUp } from "./price-list";

export type PriceChangeRatio = { num: bigint; den: bigint };

const ZERO = BigInt(0);

/** What a price change takes off `price` (minor units): num/den of it, half up. */
export function priceChangeOff(price: bigint, ratio: PriceChangeRatio): bigint {
  if (ratio.den <= ZERO || ratio.num < ZERO || ratio.num > ratio.den)
    throw new RangeError("A price change's ratio is between 0 and 1");
  if (price <= ZERO) return ZERO;
  return divideHalfUp(price * ratio.num, ratio.den);
}
