import "server-only";
import type { Json, StoredSnapshot } from "@mango/core/quote-snapshot";

/**
 * The charge platform.create_order() stores with a new order
 * (docs/phase-3-plan.md §3.2): one quote() call, as its snapshot has it.
 *
 * Nothing is worked out here. Every figure is read from the stored snapshot
 * (snapshotQuote() in @mango/core), which holds amounts as strings of
 * digits; the database adds them up and compares (store_charges(), migration
 * 20261125000100), and refuses a charge whose lines and rate groups do not
 * come to its totals.
 */

export type ChargeLineRequest = {
  /** The index of the order's line (its rental) this line bills. */
  rental: number;
  kind: "period" | "extra";
  product_id: string;
  product_type: string;
  period_start: string;
  period_end: string;
  quantity: number;
  included_quantity: number;
  charged_quantity: number;
  list_price: string;
  season_total: string;
  discount_total: string;
  amount: string;
  tax_rate_bp: number | null;
  tax_profile_id: string | null;
  tax_profile_name: string | null;
  tax_inclusive: boolean;
  tax_amount: string;
  deposit: string;
  snapshot: Json;
  /**
   * A staff price change on this line (migration 20261208000100):
   * store_charges() takes it only from a member who may change a price and
   * keeps the caller as order_lines.override_by.
   */
  price_changed?: true;
  /**
   * With price_changed: what the change took off the rental's price before
   * it, as num / den (the line's own share of the rental's change is the
   * staff discount in its snapshot). Kept so a re-price can carry the same
   * percentage off (Mark, 4 Dec 2026).
   */
  price_change_num?: string;
  price_change_den?: string;
  /** Why, when staff said (optional, Mark, 4 Dec 2026): override_reason. */
  override_reason?: string;
  /** A re-price carried the rental's change onto this line, with its staff discount. */
  price_change_carried?: true;
  price_change_off?: string;
};

export type ChargeRequest = {
  kind: "booking";
  priced_at: string;
  total: string;
  tax_total: string;
  deposit: string;
  rate_groups: Json;
  snapshot: StoredSnapshot;
  lines: ChargeLineRequest[];
};

type Stored = { [key: string]: Json };

const record = (value: Json | undefined, what: string): Stored => {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new RangeError(`The snapshot has no ${what}`);
  return value;
};

const text = (value: Json | undefined, what: string): string => {
  if (typeof value !== "string")
    throw new RangeError(`The snapshot has no ${what}`);
  return value;
};

const whole = (value: Json | undefined, what: string): number => {
  if (typeof value !== "number" || !Number.isInteger(value))
    throw new RangeError(`The snapshot has no ${what}`);
  return value;
};

/**
 * The booking charge of a new order, from the stored snapshot of its quote.
 *
 * `rentalOf` says which of the order's lines a quote line bills: the index
 * of its rental in create_order()'s `lines`, or for a quote line of N bikes
 * the indexes of its N rentals (a vehicle rental is one bike). Such a line
 * is split into N lines of one bike, each naming its own rental, so one
 * rental can be cancelled on its own (cancel_rental(), stage 5; §14): every
 * amount is shared out in whole minor units, the first lines taking one
 * more each until the remainder is gone, so the lines still add up to the
 * charge exactly. Any other line names the first rental it is given.
 */
export function bookingChargeOf(
  snapshot: StoredSnapshot,
  rentalOf: (lineId: string) => number | readonly number[],
): ChargeRequest {
  const totals = record(snapshot.totals, "totals");
  const deposit = record(snapshot.deposit, "deposit");
  const lines = snapshot.lines;
  if (!Array.isArray(lines)) throw new RangeError("The snapshot has no lines");
  return {
    kind: "booking",
    priced_at: text(snapshot.priced_at, "priced_at"),
    total: text(totals.total, "total"),
    tax_total: text(totals.vat, "VAT total"),
    deposit: text(deposit.amount, "deposit"),
    rate_groups: snapshot.tax_groups ?? [],
    snapshot,
    lines: lines.flatMap((stored) => {
      const line = record(stored, "line");
      const id = text(line.id, "line id");
      const rentals = rentalOf(id);
      const rentalIndexes = typeof rentals === "number" ? [rentals] : rentals;
      if (rentalIndexes.length === 0)
        throw new RangeError(`Line ${id} names no rental`);
      const billed: ChargeLineRequest = {
        rental: rentalIndexes[0],
        kind: line.parent_line_id === null ? "period" : "extra",
        product_id: text(line.product_id, "product"),
        product_type: text(line.product_type, "product type"),
        period_start: text(line.start, "start"),
        period_end: text(line.end, "end"),
        quantity: whole(line.quantity, "quantity"),
        included_quantity: whole(line.included_quantity, "included quantity"),
        charged_quantity: whole(line.charged_quantity, "charged quantity"),
        list_price: text(line.list_price, "list price"),
        season_total: text(line.season_total, "season total"),
        discount_total: text(line.discount_total, "discount total"),
        amount: text(line.amount, "amount"),
        tax_rate_bp:
          line.tax_rate_bp === null ? null : whole(line.tax_rate_bp, "rate"),
        tax_profile_id:
          typeof line.tax_profile_id === "string" ? line.tax_profile_id : null,
        tax_profile_name:
          typeof line.tax_profile_name === "string"
            ? line.tax_profile_name
            : null,
        tax_inclusive: line.tax_inclusive === true,
        tax_amount: text(line.tax_amount, "tax amount"),
        // A line has a deposit of its own only in the per-vehicle mode.
        deposit: typeof line.deposit === "string" ? line.deposit : "0",
        snapshot: line,
      };
      const quantity = billed.quantity;
      if (
        rentalIndexes.length === 1 ||
        billed.product_type !== "vehicle" ||
        billed.kind !== "period" ||
        quantity !== rentalIndexes.length
      )
        return [billed];
      return rentalIndexes.map((rental, part) => ({
        ...billed,
        rental,
        quantity: 1,
        included_quantity: share(billed.included_quantity, quantity, part),
        charged_quantity: share(billed.charged_quantity, quantity, part),
        list_price: shareText(billed.list_price, quantity, part),
        season_total: shareText(billed.season_total, quantity, part),
        discount_total: shareText(billed.discount_total, quantity, part),
        amount: shareText(billed.amount, quantity, part),
        tax_amount: shareText(billed.tax_amount, quantity, part),
        deposit: shareText(billed.deposit, quantity, part),
      }));
    }),
  };
}

/**
 * Part `part` of `whole` shared over `count`: the first `whole mod count`
 * parts take one more. Parts add up to the whole, for a negative whole too.
 */
export function shareOf(whole: bigint, count: number, part: number): bigint {
  const n = BigInt(count);
  const base = whole / n;
  const left = whole - base * n;
  const step = left < BigInt(0) ? BigInt(-1) : BigInt(1);
  const extra = left < BigInt(0) ? -left : left;
  return base + (BigInt(part) < extra ? step : BigInt(0));
}

const share = (whole: number, count: number, part: number) =>
  Number(shareOf(BigInt(whole), count, part));
const shareText = (whole: string, count: number, part: number) =>
  shareOf(BigInt(whole), count, part).toString();
