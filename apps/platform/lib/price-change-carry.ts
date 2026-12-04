/**
 * A staff price change survives a re-price as the same percentage off
 * (Mark, 4 Dec 2026; review of PR 110, S1; migration 20261208000100, item
 * 1c). A change stores its ratio on its lines (price_change_num /
 * price_change_den: what the staff discount took off the rental's price
 * before it; ฿600 to ฿450 is 150 / 600). When a re-price replaces the
 * charges that hold a rental's change, each new line of that rental gets
 * the same ratio of its new price off, as a staff discount after every other
 * discount (the coupon is decided on the price before it, as on New order),
 * rounded half up to a whole minor unit as quote() rounds, and is sent as
 * carried ("price_change_carried", "price_change_off"). The database checks
 * the ratio against the rental's own change and keeps who made it and why.
 */
import { priceChangeOff } from "@mango/core/price-change";
import { quote, type QuoteInput } from "@mango/core/quote";
import type { Json } from "@mango/db/database.types";

export type Ratio = { num: bigint; den: bigint };

const ZERO = BigInt(0);

/** A changed line as the database keeps it (order_lines). */
export type ChangedLine = {
  rental_id: string | null;
  charge_id: string;
  price_change_num: number | null;
  price_change_den: number | null;
  created_at: string;
  id: string;
};

/**
 * The changes a re-price of `replaced` must carry: each rental with a
 * changed line on one of those charges, by its line id on the order (its
 * position), with its latest change's ratio, as store_charges() reads it
 * (the latest changed line of the rental, any charge).
 */
export function changesToCarry(
  changed: readonly ChangedLine[],
  replaced: readonly string[],
  lineIdOf: (rentalId: string) => string,
): Map<string, Ratio> {
  const carry = new Map<string, Ratio>();
  const rows = changed
    .filter(
      (l) =>
        l.rental_id !== null &&
        l.price_change_num !== null &&
        l.price_change_den !== null,
    )
    .sort(
      (a, b) =>
        Date.parse(b.created_at) - Date.parse(a.created_at) ||
        (a.id < b.id ? 1 : a.id > b.id ? -1 : 0),
    );
  const held = new Set(
    rows.filter((l) => replaced.includes(l.charge_id)).map((l) => l.rental_id!),
  );
  for (const l of rows) {
    if (!held.has(l.rental_id!)) continue;
    const key = lineIdOf(l.rental_id!);
    if (carry.has(key)) continue;
    carry.set(key, {
      num: BigInt(l.price_change_num!),
      den: BigInt(l.price_change_den!),
    });
  }
  return carry;
}

/**
 * One charge's quote with the carried changes on it: for each line of a
 * changed rental, the ratio of its price (after every other discount) off,
 * as a staff discount of its own. Answers the input and each carried line's
 * discount (0 included: such a line is still sent as carried).
 */
export function carryOnto(
  input: QuoteInput,
  carry: ReadonlyMap<string, Ratio>,
): { input: QuoteInput; offs: Map<string, bigint> } {
  const offs = new Map<string, bigint>();
  if (carry.size === 0) return { input, offs };
  const priced = quote(input);
  if (!priced.ok) return { input, offs };
  const extra: NonNullable<QuoteInput["discounts"]>[number][] = [];
  for (const line of priced.lines) {
    const ratio = carry.get(line.id);
    if (!ratio) continue;
    const off = priceChangeOff(line.amount, ratio);
    offs.set(line.id, off);
    if (off > ZERO)
      extra.push({
        id: `price_change_kept_${line.id}`,
        source: "staff",
        lines: [line.id],
        amount: off,
      });
  }
  return {
    input: extra.length
      ? { ...input, discounts: [...(input.discounts ?? []), ...extra] }
      : input,
    offs,
  };
}

/** Marks each built line of a carried rental: "price_change_carried" and its discount. */
export function markCarried(
  lines: readonly Record<string, unknown>[],
  offs: ReadonlyMap<string, bigint>,
): void {
  for (const line of lines) {
    if (line.kind !== "period" && line.kind !== "extra") continue;
    const id = (line.snapshot as { id?: Json } | null)?.id;
    if (typeof id !== "string" || !offs.has(id)) continue;
    line.price_change_carried = true;
    line.price_change_off = offs.get(id)!.toString();
  }
}
