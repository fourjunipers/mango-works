/**
 * What a rental was booked at, read from the order's own lines: the days
 * they bill, the price list and the seasons they were priced with, the VAT
 * rate. A re-price (repriceBooking()) uses it for a rental the customer
 * didn't change, so its days are never chosen from the rental's end date (an
 * extension moves that, and has charged its days itself) and its price is
 * never taken from today's price list.
 *
 * Every line keeps a copy of how it was priced (order_lines.snapshot). A
 * booking of several bikes in one line is stored as one line for each bike:
 * the copy is then the whole line's, and list_price, season_total and the
 * rest are the bike's own share.
 */
import type { BookedPart, QuoteInput } from "@mango/core/quote";
import { readSnapshotLine, type SnapshotLine } from "@mango/core/quote-snapshot";
import type { Json } from "@mango/db/database.types";
import { isTakenBack } from "./price-change-carry";

const ZERO = BigInt(0);

/** A stored line, as far as its booked price needs it. */
export type PricedLine = {
  rental_id: string | null;
  kind: string;
  product_id: string | null;
  product_type: string | null;
  period_start: string | null;
  period_end: string | null;
  quantity: number;
  included_quantity: number | null;
  list_price: number | string | null;
  season_total: number | string | null;
  amount: number | string;
  tax_rate_bp: number | null;
  tax_profile_id: string | null;
  tax_profile_name: string | null;
  tax_inclusive: boolean | null;
  deposit: number | string;
  snapshot: unknown;
};

/** A rental as it was booked. */
export type BookedLine = {
  parts: BookedPart[];
  pricing: SnapshotLine["pricing"];
  /** How many of it came free with its vehicle. */
  included: number;
  taxRateBp: number | null;
  taxProfile: { id: string; name: string } | null;
  taxInclusive: boolean;
  /** The product each part billed, by its start: a swap changes the later months' bike. */
  products: Map<string, { id: string; type: string; name: string }>;
};

/**
 * The lines that price a rental on `charges`: its period (or extra) lines,
 * but those a later call's credit took back whole (isTakenBack()), in time
 * order. A line closed by a swap or an early return is one of them: what
 * they gave back is on their own charge.
 */
export function linesInForce<L extends PricedLine>(
  charges: readonly { id: string; lines: readonly L[] }[],
  batchOf: (chargeId: string) => number,
  rentalId: string,
): L[] {
  const own = charges.flatMap((c) =>
    c.lines
      .filter((l) => l.rental_id === rentalId)
      .map((l) => ({ line: l, at: { ...l, amount: Number(l.amount), charge_batch: batchOf(c.id) } })),
  );
  const credits = own.filter((l) => l.line.kind === "credit").map((l) => l.at);
  return own
    .filter((l) => (l.line.kind === "period" || l.line.kind === "extra") && !isTakenBack(l.at, credits))
    .map((l) => l.line)
    .sort((a, b) => Date.parse(a.period_start ?? "") - Date.parse(b.period_start ?? ""));
}

/** The seasons of a line's copy, shared as the line's own season_total is. */
function seasonsOf(copy: SnapshotLine, own: bigint): BookedPart["seasons"] {
  let left = own;
  return copy.seasons.map((s, i) => {
    const last = i === copy.seasons.length - 1;
    const amount = last || copy.seasonTotal === ZERO ? left : (s.amount * own) / copy.seasonTotal;
    left -= amount;
    return { ruleId: s.ruleId, name: s.name, adjustBp: s.adjustBp, periodsInside: s.periodsInside, amount };
  });
}

/**
 * The booked price of a rental from its lines in force, or null when they
 * don't say it in full: no readable copy, days left out or billed twice, or
 * another quantity than the rental's now.
 */
export function bookedLineOf(lines: readonly PricedLine[], quantity: number): BookedLine | null {
  if (lines.length === 0) return null;
  const parts: BookedPart[] = [];
  const products: BookedLine["products"] = new Map();
  let last: SnapshotLine | null = null;
  for (const l of lines) {
    if (l.period_start === null || l.period_end === null || l.quantity !== quantity) return null;
    if (l.list_price === null || l.season_total === null || l.product_id === null) return null;
    let copy: SnapshotLine;
    try {
      copy = readSnapshotLine(l.snapshot);
    } catch {
      return null;
    }
    const start = new Date(l.period_start);
    const end = new Date(l.period_end);
    const before = parts.at(-1);
    if (before && before.end.getTime() !== start.getTime()) return null;
    const listPrice = BigInt(l.list_price);
    const seasonTotal = BigInt(l.season_total);
    if (copy.seasons.length === 0 && seasonTotal !== ZERO) return null;
    parts.push({ start, end, unit: copy.unitPrice, listPrice, seasons: seasonsOf(copy, seasonTotal) });
    products.set(start.toISOString(), { id: l.product_id, type: l.product_type ?? copy.productType, name: copy.productName });
    last = copy;
  }
  const line = lines[lines.length - 1];
  const inclusive = line.tax_inclusive !== false;
  if (lines.some((l) => l.tax_rate_bp !== line.tax_rate_bp || (l.tax_inclusive !== false) !== inclusive)) return null;
  return {
    parts,
    pricing: last!.pricing,
    included: line.included_quantity ?? 0,
    taxRateBp: line.tax_rate_bp,
    taxProfile:
      line.tax_profile_id !== null && line.tax_profile_name !== null
        ? { id: line.tax_profile_id, name: line.tax_profile_name }
        : null,
    taxInclusive: inclusive,
    products,
  };
}

/** The days lines bill, from the first start to the last end; null when none says. */
export function daysOf(lines: readonly PricedLine[]): { start: Date; end: Date } | null {
  const at = (all: (string | null)[]) => all.flatMap((t) => (t === null ? [] : [Date.parse(t)]));
  const [starts, ends] = [at(lines.map((l) => l.period_start)), at(lines.map((l) => l.period_end))];
  if (starts.length === 0 || ends.length === 0) return null;
  return { start: new Date(Math.min(...starts)), end: new Date(Math.max(...ends)) };
}

/**
 * The booked lines a quote can take, by line id. One charge has one way of
 * showing VAT (in the price, or added): when every line of the quote is a
 * booked one and they agree, it is theirs, else the shop's of today, and a
 * line booked the other way is priced by today's list. An extra is billed
 * in its vehicle's months, so its parts must be cut where its vehicle's are.
 */
export function usableBooked(
  lines: readonly { id: string; extraOf?: string | null }[],
  booked: ReadonlyMap<string, BookedLine>,
  taxInclusive: boolean,
): { booked: Map<string, BookedLine>; taxInclusive: boolean } {
  const ways = new Set(lines.map((l) => booked.get(l.id)?.taxInclusive ?? null));
  const way = ways.size === 1 && !ways.has(null) ? [...ways][0]! : taxInclusive;
  const usable = new Map([...booked].filter(([, b]) => b.taxInclusive === way));
  for (const l of lines) {
    const own = usable.get(l.id);
    if (!l.extraOf || !own || isFlat(own)) continue;
    const vehicle = usable.get(l.extraOf);
    const cuts = own.parts.map((p) => p.end.getTime());
    const last = cuts.at(-1)!;
    if (!vehicle || vehicle.parts.some((p) => p.end.getTime() < last && !cuts.includes(p.end.getTime())))
      usable.delete(l.id);
  }
  return { booked: usable, taxInclusive: way };
}

const isFlat = (b: BookedLine) => b.pricing.method === "fixed" || b.pricing.method === "free";

/** The quote with its booked lines at their booked price. */
export function withBooked(
  quote: QuoteInput,
  from: { booked: ReadonlyMap<string, BookedLine>; taxInclusive: boolean },
): QuoteInput {
  if (from.booked.size === 0) return quote;
  return {
    ...quote,
    taxInclusive: from.taxInclusive,
    lines: quote.lines.map((line) => {
      const b = from.booked.get(line.id);
      if (!b) return line;
      return {
        ...line,
        booked: b.parts,
        pricing: b.pricing,
        taxRateBp: b.taxRateBp,
        extraOf: line.extraOf ? { ...line.extraOf, includedQuantity: b.included } : line.extraOf,
      };
    }),
  };
}

/**
 * Names on each built line the product its booked part billed: a swapped
 * rental's later months are the new bike's, not the one it was booked as.
 */
export function nameProducts(
  lines: readonly Record<string, unknown>[],
  booked: ReadonlyMap<string, BookedLine>,
): void {
  for (const line of lines) {
    const copy = line.snapshot as Record<string, Json> | null;
    if ((line.kind !== "period" && line.kind !== "extra") || typeof copy?.id !== "string") continue;
    const was = booked.get(copy.id)?.products.get(new Date(String(line.period_start)).toISOString());
    if (!was || was.id === line.product_id) continue;
    line.product_id = was.id;
    line.product_type = was.type;
    line.snapshot = { ...copy, product_id: was.id, product_type: was.type, product_name: was.name };
  }
}

/**
 * The later months (period charges) with no money on them that a re-price
 * plans again exactly as they are stored: the same rentals, periods,
 * products, amounts and VAT. They can stay as they are.
 */
export function unchangedCharges<P extends { kind: string; total: string; lines: readonly object[] }>(
  stored: readonly {
    id: string;
    kind: string;
    total: number | string;
    allocated: number | string;
    lines: readonly {
      rental_id: string | null;
      kind: string;
      product_id: string | null;
      period_start: string | null;
      period_end: string | null;
      amount: number | string;
      tax_rate_bp: number | null;
      tax_amount: number | string;
    }[];
  }[],
  planned: readonly P[],
  rentalIndex: (rentalId: string) => number,
): { stored: Set<string>; planned: Set<P> } {
  type Line = Record<string, unknown>;
  const key = (total: number | string, lines: readonly Line[]) =>
    [
      String(total),
      ...lines
        .map((l) =>
          [l.rental, l.kind, l.product_id, Date.parse(String(l.period_start)), Date.parse(String(l.period_end)), String(l.amount), l.tax_rate_bp ?? null, String(l.tax_amount)].join(),
        )
        .sort(),
    ].join(";");
  const same = { stored: new Set<string>(), planned: new Set<P>() };
  for (const c of stored) {
    if (c.kind !== "period" || BigInt(c.allocated) !== ZERO) continue;
    const own = key(
      c.total,
      c.lines.map((l) => ({ ...l, rental: l.rental_id === null ? null : rentalIndex(l.rental_id) })),
    );
    const twin = planned.find(
      (p) => p.kind === "period" && !same.planned.has(p) && key(p.total, p.lines as readonly Line[]) === own,
    );
    if (!twin) continue;
    same.stored.add(c.id);
    same.planned.add(twin);
  }
  return same;
}
