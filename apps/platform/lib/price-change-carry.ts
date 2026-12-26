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
 * A price typed above the list is a change with a minus (one-order-page plan,
 * 14.5): ฿250 to ฿300 is −50 / 250, carried as the same percentage over.
 */
import { partOfPrice, priceBeforeChange, priceChangeOff } from "@mango/core/price-change";
import { quote, type QuoteInput } from "@mango/core/quote";
import type { Json } from "@mango/db/database.types";

export type Ratio = { num: bigint; den: bigint };

const ZERO = BigInt(0);

/** A line as the database keeps it (order_lines), for the change in force. */
export type ChangedLine = {
  rental_id: string | null;
  charge_id: string;
  /** Its charge's order_charges.batch: the call that wrote it (isTakenBack()). */
  charge_batch: number;
  kind: string;
  period_start: string | null;
  period_end: string | null;
  amount: number;
  price_change_num: number | null;
  price_change_den: number | null;
  /** The price, typed or the list's, is this month's alone ("This month" at the pencil): never the rental's. */
  price_change_once?: boolean;
  created_at: string;
  id: string;
  /** Its charge is not void. */
  live: boolean;
};

/**
 * The changes a call must carry, by each rental's line id on the call: a
 * rental's change in force is that of its latest period (or extra) line, by
 * the period's end and then the most recently written, on a live charge in `charges` (the charges a re-price replaces, or
 * the order's live ones), leaving out a line a later credit line took back
 * whole (the same period, minus the same amount, on a charge written by a
 * later call than the line's: a re-price beside a paid charge, or a revert;
 * isTakenBack()) and a price of one month alone (price_change_once), typed or
 * back at the list.
 * If that line has no change, the rental has none:
 * a change dropped stays dropped (review of PR 110, S1; Mark, 4 Dec 2026).
 * As the database reads it (price_change_rules_for()).
 */
export function changesToCarry(
  lines: readonly ChangedLine[],
  charges: readonly string[],
  lineIdOf: (rentalId: string) => string,
): Map<string, Ratio> {
  const carry = new Map<string, Ratio>();
  const live = lines.filter((l) => l.live);
  const credits = live.filter((t) => t.kind === "credit");
  const takenBack = (l: ChangedLine) => isTakenBack(l, credits);
  const latest = new Map<string, ChangedLine>();
  for (const l of live) {
    if (l.rental_id === null || (l.kind !== "period" && l.kind !== "extra")) continue;
    if (l.price_change_once || !charges.includes(l.charge_id) || takenBack(l)) continue;
    const now = latest.get(l.rental_id);
    if (!now || isLater(l, now)) latest.set(l.rental_id, l);
  }
  for (const [rentalId, l] of latest) {
    if (l.price_change_num === null || l.price_change_den === null) continue;
    const key = lineIdOf(rentalId);
    if (key === "") continue;
    carry.set(key, { num: BigInt(l.price_change_num), den: BigInt(l.price_change_den) });
  }
  return carry;
}

/** By the period's end (none: before every other), then as written, then by id. */
function isLater(a: ChangedLine, b: ChangedLine): boolean {
  const ends = (l: ChangedLine) => (l.period_end === null ? Number.NEGATIVE_INFINITY : Date.parse(l.period_end));
  if (ends(a) !== ends(b)) return ends(a) > ends(b);
  const [x, y] = [Date.parse(a.created_at), Date.parse(b.created_at)];
  return x === y ? a.id > b.id : x > y;
}

/** A line, or a credit line, as isTakenBack() compares them. */
export type TakenBackLine = {
  rental_id: string | null;
  period_start: string | null;
  period_end: string | null;
  amount: number;
  /** Its charge's order_charges.batch. */
  charge_batch: number;
};

/**
 * Whether a line was taken back whole by one of `credits` (live credit
 * lines): the same rental and period, minus the same amount, on a charge
 * written by a LATER call than the line's own (order_charges.batch: every
 * charge one call writes shares one batch). Without the later call, a price
 * back where it was (A, B, A) counted the newest line as taken back by the
 * credit that took back the first (Fable's review of PR 136); with only a
 * later charge (seq), one call's two differences (one rate up, another down)
 * took back the up charge's new line by the down charge's credit for the
 * old one (issue 139). As the database reads it
 * (platform_private.line_taken_back(), 20261213000100).
 */
export function isTakenBack(line: TakenBackLine, credits: readonly TakenBackLine[]): boolean {
  return credits.some(
    (t) =>
      t.charge_batch > line.charge_batch &&
      t.rental_id === line.rental_id &&
      t.period_start === line.period_start &&
      t.period_end === line.period_end &&
      Number(t.amount) === -Number(line.amount),
  );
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
    if (off !== ZERO)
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

/** What chargedBeforeTyped() reads of a line (order_lines). */
export type TypedLine = {
  amount: number;
  quantity?: number;
  list_price: number | null;
  season_total: number | null;
  price_change_num: number | null;
  price_change_den: number | null;
  /** The line's own record of its quote; null: not at hand. */
  snapshot?: unknown;
};

/**
 * What a line came to before the price staff typed for it (one-order-page
 * plan, 14.9): its amount with no typed price on it. A typed price belongs to
 * its line and never moves to another model, so "keep the customer's
 * discount" reads its ratio from here: the coupon and the returning-customer
 * discount are in it, the typed price is not. Exact from the line's own
 * record (the discounts New order and a re-price write as price_change_...),
 * in the line's share when several bikes were booked on one line; without a
 * record the stored fraction turned round, and for a price typed down to ฿0
 * the list price with its season.
 */
export function chargedBeforeTyped(line: TypedLine): bigint {
  const amount = BigInt(line.amount);
  if (line.price_change_num === null || line.price_change_den === null) return amount;
  const int = (v: unknown) =>
    typeof v === "number" && Number.isSafeInteger(v)
      ? BigInt(v)
      : typeof v === "string" && /^-?[0-9]+$/.test(v)
        ? BigInt(v)
        : null;
  const record = line.snapshot as {
    amount?: unknown;
    quantity?: unknown;
    discounts?: { discount_id?: unknown; amount?: unknown }[];
  } | null;
  const recorded = int(record?.amount);
  const typed = Array.isArray(record?.discounts)
    ? record.discounts.filter((d) => typeof d.discount_id === "string" && d.discount_id.startsWith("price_change_"))
    : [];
  const offs = typed.map((d) => int(d.amount));
  if (recorded !== null && offs.length > 0 && offs.every((o) => o !== null)) {
    const before = offs.reduce<bigint>((sum, o) => sum + o!, recorded);
    return recorded > ZERO
      ? partOfPrice(before, amount, recorded)
      : partOfPrice(before, BigInt(line.quantity ?? 1), int(record?.quantity) ?? BigInt(1));
  }
  return (
    priceBeforeChange(amount, { num: BigInt(line.price_change_num), den: BigInt(line.price_change_den) }) ??
    BigInt(line.list_price ?? 0) + BigInt(line.season_total ?? 0)
  );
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

/** A line in force, with the price staff typed on it, if any. */
export type OwnLine = {
  period_start: string | null;
  period_end: string | null;
  price_change_num: number | string | null;
  price_change_den: number | string | null;
  override_reason: string | null;
};
type OwnMonths = ReadonlyMap<string, readonly OwnLine[]>;

const sameTime = (a: unknown, b: unknown) => a !== null && b !== null && Date.parse(String(a)) === Date.parse(String(b));
const ownOf = (own: OwnMonths, id: string, start: unknown, end: unknown) =>
  own.get(id)?.find((l) => sameTime(l.period_start, start) && sameTime(l.period_end, end));
const ratioOf = (l: OwnLine): Ratio | null =>
  l.price_change_num === null || l.price_change_den === null
    ? null
    : { num: BigInt(l.price_change_num), den: BigInt(l.price_change_den) };

/**
 * The changes one charge's quote carries, by line id: for a rental whose
 * dates stay (`own`, its lines in force), the change of the very month a line
 * bills, or none; for any other the rental's change in force (`carry`).
 */
export function ownRatios(
  lines: readonly { id: string; span: { start: Date; end: Date } }[],
  own: OwnMonths,
  carry: ReadonlyMap<string, Ratio>,
): Map<string, Ratio> {
  const ratios = new Map<string, Ratio>();
  for (const line of lines) {
    const month = ownOf(own, line.id, line.span.start.toISOString(), line.span.end.toISOString());
    const ratio = month ? ratioOf(month) : (carry.get(line.id) ?? null);
    if (ratio) ratios.set(line.id, ratio);
  }
  return ratios;
}

/**
 * Marks each built line whose month has another change than the rental's one
 * in force: as staff's own, with its ratio and reason, or as none.
 */
export function markOwn(lines: readonly Record<string, unknown>[], own: OwnMonths, carry: ReadonlyMap<string, Ratio>): void {
  for (const line of lines) {
    if (line.kind !== "period" && line.kind !== "extra") continue;
    const id = (line.snapshot as { id?: Json } | null)?.id;
    if (typeof id !== "string") continue;
    const month = ownOf(own, id, line.period_start, line.period_end);
    if (!month) continue;
    const ratio = ratioOf(month);
    const rule = carry.get(id);
    if (ratio === null) {
      if (rule) line.price_change_dropped = true;
    } else if (!rule || rule.num !== ratio.num || rule.den !== ratio.den) {
      delete line.price_change_carried;
      delete line.price_change_off;
      line.price_changed = true;
      line.price_change_num = ratio.num.toString();
      line.price_change_den = ratio.den.toString();
      if (month.override_reason) line.override_reason = month.override_reason;
    }
  }
}
