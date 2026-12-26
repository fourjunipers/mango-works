/**
 * The pencil on a saved order (one-order-page.md, 14.4 to 14.6): the charges
 * that a price typed on a bike or gear line sends to change_line_price().
 *
 * Nothing is priced again. The line's new total comes from the price typed;
 * every other line, the coupon's part, the seasons and the deposit asked stay
 * exactly as they are stored:
 *
 *  - a charge with no money, and no difference beside it, is written again as
 *    it is stored, with the one line changed;
 *  - every other charge stays, and a difference beside it takes the line as it
 *    was back and charges it as it is now. A difference that only held an
 *    earlier price of the same line, with no money on it, goes.
 *
 * Pure. The database checks every sum again, and that no charge or its money
 * moved since they were read ("seen").
 */
import { shareOf } from "@mango/booking/charges";
import type { StoredChargeRules } from "@mango/booking/charge-rules";
import { rulesFromStored } from "@mango/booking/charge-rules";
import { differencesOf, lineFigures, type SentCharge, type StoredCharge, type StoredLine } from "@mango/booking/order-edits";
import { eachNow, totalFor, type LineUnit } from "@mango/core/line-price";
import { MOST_ADDED } from "@mango/core/price-change";
import { lineTaxShares, vatFor } from "@mango/core/quote";
import { readSnapshotLine, upgradeSnapshot, type Json } from "@mango/core/quote-snapshot";
import { isOwnMonth, storedLineUnit, totalAlong } from "@mango/core/stored-line-unit";
import type { DifferenceCharge } from "@mango/core/charge-difference";
import { linesInForce, type PricedLine } from "./booked-lines";
import { chargedBeforeTyped, isTakenBack } from "./price-change-carry";

/** A stored line, with what the pencil needs beside its price. */
export type PriceLine = StoredLine &
  PricedLine & {
    id: string;
    note?: string | null;
    closed_at: string | null;
    charged_quantity: number | null;
    discount_total: number | string | null;
    price_change_num: number | string | null;
    price_change_den: number | string | null;
    override_reason: string | null;
  };
/** A live charge; `batch`: the call that wrote it (order_charges.batch). */
export type PriceCharge = Omit<StoredCharge, "lines"> & {
  kind: string;
  batch: number;
  deposit: number;
  due_at: string | null;
  created_at: string;
  snapshot: unknown;
  lines: PriceLine[];
};

/** "from": this month and every later one; "month": this month alone; "line": a line with one price. */
export type PriceScope = "line" | "month" | "from";

type Obj = Record<string, Json>;
const ZERO = BigInt(0);
const big = (v: number | string | null | undefined) => BigInt(v ?? 0);
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const objects = (v: unknown): Obj[] => (Array.isArray(v) ? v.filter(isObj) : []);
const sumOf = <T>(items: readonly T[], of: (item: T) => bigint) => items.reduce((sum, i) => sum + of(i), ZERO);
const hasMoney = (c: PriceCharge) => big(c.allocated) !== ZERO;
const isPrice = (l: { kind: string }) => l.kind === "period" || l.kind === "extra";
const typedDiscount = (d: Obj) => typeof d.discount_id === "string" && d.discount_id.startsWith("price_change_");

/** The charges this one belongs with: a difference and what it is beside. */
function groupOf(charges: readonly PriceCharge[], id: string): PriceCharge[] {
  const beside = (c: PriceCharge): string[] => {
    const of = isObj(c.snapshot) ? c.snapshot.difference_of : null;
    return Array.isArray(of) ? of.filter((x): x is string => typeof x === "string") : [];
  };
  const ids = new Set([id]);
  for (let size = 0; size !== ids.size; ) {
    size = ids.size;
    for (const c of charges) {
      const near = [c.id, ...beside(c)];
      if (near.some((x) => ids.has(x))) near.forEach((x) => ids.add(x));
    }
  }
  return charges.filter((c) => ids.has(c.id));
}

const inForceOf = (charges: readonly PriceCharge[], rentalId: string) => {
  const batch = new Map(charges.map((c) => [c.id, c.batch]));
  return linesInForce(charges, (id) => batch.get(id)!, rentalId);
};

export type Pencil = {
  lineId: string;
  per: LineUnit["per"];
  unit: LineUnit;
  scopes: PriceScope[];
  /** A price typed by staff is on it. */
  typed: boolean;
};
type Reading = { timeZone: string; chargeRules?: StoredChargeRules };

/** A rental's lines in force, each with what its price is for. */
function pricedLines(charges: readonly PriceCharge[], rentalId: string, at: Reading) {
  const lines = inForceOf(charges, rentalId);
  const rules = at.chargeRules && rulesFromStored(at.chargeRules);
  const spans = lines.map((l) =>
    l.period_start === null || l.period_end === null ? null : { start: new Date(l.period_start), end: new Date(l.period_end) },
  );
  const rentalStart = spans.find((s) => s !== null)?.start;
  const month = (s: { start: Date; end: Date } | null) =>
    s !== null && isOwnMonth({ ...s, rentalStart: rentalStart!, timeZone: at.timeZone, rules });
  const monthly = lines.length > 1 && spans.some(month);
  const priced = lines.map((line, i) => {
    const span = spans[i];
    let unit: LineUnit | null = null;
    if (span && line.list_price !== null) {
      try {
        const copy = readSnapshotLine(line.snapshot);
        unit = storedLineUnit({
          unit: copy.unitPrice,
          charged: line.charged_quantity ?? line.quantity - (line.included_quantity ?? 0),
          list: big(line.list_price),
          before: beforeOf(line),
          ...span, rentalStart: rentalStart!, monthly, timeZone: at.timeZone, rules,
        });
      } catch {
        // No readable copy of how it was priced: no pencil.
      }
    }
    return { line, span, unit };
  });
  return { priced, monthly };
}

/** What a line came to with no price typed on it. */
const beforeOf = (l: PriceLine) =>
  chargedBeforeTyped({
    ...l,
    amount: Number(l.amount),
    list_price: l.list_price === null ? null : Number(l.list_price),
    season_total: l.season_total === null ? null : Number(l.season_total),
    price_change_num: l.price_change_num === null ? null : Number(l.price_change_num),
    price_change_den: l.price_change_den === null ? null : Number(l.price_change_den),
  });

/**
 * The lines of a rental with a pencil. A rental billed by the month: the month
 * that runs, and one that is over and not paid in full; never a month to come
 * ("From now on" is its price), never a paid one that is over.
 */
export function penciledLines(
  a: { charges: readonly PriceCharge[]; rentalId: string; now: Date; pickedUp: boolean } & Reading,
): Pencil[] {
  const { priced, monthly } = pricedLines(a.charges, a.rentalId, a);
  const open = priced.filter((p) => p.line.closed_at === null && p.span !== null);
  const pencil = (p: (typeof open)[number], scopes: PriceScope[]): Pencil[] =>
    p.unit === null
      ? []
      : [{ lineId: p.line.id, per: p.unit.per, unit: p.unit, scopes, typed: p.line.price_change_num !== null }];
  if (!monthly) return open.flatMap((p) => pencil(p, ["line"]));
  const now = a.now.getTime();
  const running = a.pickedUp ? open.findIndex((p) => now < p.span!.end.getTime()) : 0;
  const at = running < 0 ? open.length - 1 : running;
  return open.flatMap((p, i) => {
    if (i > at) return [];
    if (i === at) return pencil(p, i < open.length - 1 ? ["from", "month"] : ["month"]);
    const group = groupOf(a.charges, chargeOf(a.charges, p.line).id);
    return sumOf(group, (c) => big(c.total) - big(c.allocated)) > ZERO ? pencil(p, ["month"]) : [];
  });
}

const chargeOf = (charges: readonly PriceCharge[], line: PriceLine) => charges.find((c) => c.lines.includes(line))!;

export type LinePriceRequest = {
  charges: readonly PriceCharge[];
  rentalId: string;
  lineId: string;
  scope: PriceScope;
  /** The price typed, for one day (hour, week, month), in minor units. */
  each: number;
  pricedAt: string;
  chargeRules: StoredChargeRules;
  timeZone: string;
  rentalIndex: (rentalId: string) => number;
};
export type LinePriceAnswer =
  | {
      ok: true;
      /** The charges that go: none of them has money. */
      replace: { charge_id: string; allocated: string }[];
      /** Every live charge with its money, as it was read. */
      seen: { charge_id: string; allocated: string }[];
      charges: (SentCharge & { due_at?: string })[];
      /** What the order's total moves by: above 0, more to pay. */
      difference: number;
      /** The price typed against the one before it, for History. */
      each: number;
      per: LineUnit["per"];
      list: number;
      backToList: boolean;
    }
  | { ok: false; reason: "line_not_found" | "nothing_changed" | "price_over_limit" | "price_not_changeable" };

/** A line's total before a price was typed, and now. */
type Change = { before: bigint; now: bigint };

/**
 * How a line says that staff typed its price: what came off, of what it was;
 * below 0 for a price above the list (14.5).
 */
function marksOf({ before, now }: Change): Record<string, Json> {
  if (now === before) return {};
  return { price_changed: true, price_change_num: (before - now).toString(), price_change_den: before.toString() };
}

export function changeLinePrice(a: LinePriceRequest): LinePriceAnswer {
  const { priced } = pricedLines(a.charges, a.rentalId, a);
  const target = priced.find((p) => p.line.id === a.lineId && p.line.closed_at === null);
  if (!target) return { ok: false, reason: "line_not_found" };
  if (!target.unit || !Number.isSafeInteger(a.each) || a.each < 0) return { ok: false, reason: "price_not_changeable" };
  const unit = target.unit;
  // The price the line shows, typed again, is the price it had: ฿233.33 a day is ฿700 for 3.
  const backToList = a.each === eachNow(unit);
  const changes = new Map<PriceLine, Change>();
  for (const p of priced) {
    const later = a.scope === "from" && p.span !== null && p.span.start.getTime() > target.span!.start.getTime();
    if ((p !== target && !later) || p.line.closed_at !== null || p.unit === null) continue;
    const before = big(p.unit.before);
    const now = backToList ? before : BigInt(p === target ? totalFor(a.each, unit) : totalAlong(a.each, unit, p.unit));
    if (now !== big(p.line.amount)) changes.set(p.line, { before, now });
  }
  if (changes.size === 0) return { ok: false, reason: "nothing_changed" };
  // At most eleven times the price, as store_charges() takes it.
  if ([...changes.values()].some((c) => c.now > c.before * (MOST_ADDED + BigInt(1))))
    return { ok: false, reason: "price_over_limit" };

  const gone: PriceCharge[] = [];
  const charges: (SentCharge & { due_at?: string })[] = [];
  const done = new Set<string>();
  for (const line of changes.keys()) {
    const at = chargeOf(a.charges, line);
    if (done.has(at.id)) continue;
    const group = groupOf(a.charges, at.id);
    group.forEach((c) => done.add(c.id));
    const again = group.length === 1 && !hasMoney(at) ? writtenAgain(at, changes, a) : null;
    if (again) {
      gone.push(at);
      charges.push(again);
      continue;
    }
    const beside = besideKept(group, changes, a);
    gone.push(...beside.gone);
    charges.push(...beside.charges);
  }
  const named = (c: PriceCharge) => ({ charge_id: c.id, allocated: big(c.allocated).toString() });
  return {
    ok: true,
    replace: gone.map(named),
    seen: a.charges.map(named),
    charges,
    difference: Number(sumOf(charges, (c) => big(c.total)) - sumOf(gone, (c) => big(c.total))),
    each: a.each,
    per: unit.per,
    list: unit.list,
    backToList,
  };
}

/** What every line that is sent says of itself, but its price. */
const sentLine = (l: PriceLine, a: LinePriceRequest): Record<string, Json> => ({
  ...(l.rental_id === null ? {} : { rental: a.rentalIndex(l.rental_id) }),
  kind: l.kind,
  product_id: l.product_id,
  product_type: l.product_type,
  period_start: l.period_start,
  period_end: l.period_end,
  quantity: l.quantity,
  included_quantity: l.included_quantity,
  charged_quantity: l.charged_quantity,
  list_price: l.list_price === null ? null : String(l.list_price),
  season_total: l.season_total === null ? null : String(l.season_total),
  discount_total: l.discount_total === null ? null : String(l.discount_total),
  amount: String(l.amount),
  tax_rate_bp: l.tax_rate_bp,
  tax_profile_id: l.tax_profile_id,
  tax_profile_name: l.tax_profile_name,
  tax_inclusive: l.tax_inclusive !== false,
  tax_amount: String(l.tax_amount),
  deposit: String(l.deposit),
  snapshot: l.snapshot as Json,
  ...(l.note ? { note: l.note } : {}),
});

const discountTotal = (l: PriceLine, now: bigint) => (big(l.list_price) + big(l.season_total) - now).toString();

/** A line's own copy with its new price: one piece of it when several were booked on one line. */
function copyWith(own: Obj, id: string, { before, now }: Change): Obj {
  const off = before - now;
  const typed: Obj = {
    discount_id: `price_change_${id}`, source: "staff", coupon_id: null, coupon_code: null,
    kind: "fixed", percent_bp: null, fixed_amount: off.toString(), amount: off.toString(),
  };
  return {
    ...own,
    id,
    discounts: [...objects(own.discounts).filter((d) => !typedDiscount(d)), ...(off !== ZERO ? [typed] : [])],
    discount_total: (big(own.season_price as string) - now).toString(),
    amount: now.toString(),
  };
}

const SHARED = ["list_price", "season_total", "season_price", "discount_total", "amount", "tax_amount", "deposit"] as const;
/** Piece `part` of `count` of a copy, shared as bookingChargeOf() shares it; and what is left of it. */
function split(copy: Obj, count: number, part: number): { own: Obj; rest: Obj } {
  const own: Obj = { ...copy, quantity: 1 };
  const rest: Obj = { ...copy, quantity: count - 1 };
  const share = (v: Json) => shareOf(big(v as string), count, part);
  for (const key of ["included_quantity", "charged_quantity"] as const) {
    own[key] = Number(share(copy[key]));
    rest[key] = Number(copy[key]) - Number(own[key]);
  }
  for (const key of SHARED) {
    if (copy[key] === null || copy[key] === undefined) continue;
    own[key] = share(copy[key]).toString();
    rest[key] = (big(copy[key] as string) - share(copy[key])).toString();
  }
  // The parts of a line's discounts and seasons add up to the line's own.
  const parts = (key: "discounts" | "seasons", whole: bigint) => {
    const all = objects(copy[key]);
    let left = whole;
    const mine = all.map((d, i) => {
      const amount = i === all.length - 1 ? left : share(d.amount);
      left -= amount;
      return amount;
    });
    own[key] = all.map((d, i) => ({ ...d, amount: mine[i].toString() }));
    rest[key] = all.map((d, i) => ({ ...d, amount: (big(d.amount as string) - mine[i]).toString() }));
  };
  parts("discounts", big(own.discount_total as string));
  parts("seasons", big(own.season_total as string));
  return { own, rest };
}

/**
 * A charge with no money, written again as it is stored with its changed lines
 * at their new price. Null when its own copy can't be written again safely (a
 * swap's, one with a credit, one from before copies were kept): a difference
 * beside it then says the same.
 */
function writtenAgain(charge: PriceCharge, changes: ReadonlyMap<PriceLine, Change>, a: LinePriceRequest): SentCharge | null {
  if (!["booking", "period", "addition", "extension"].includes(charge.kind) || !charge.lines.every(isPrice)) return null;
  let stored: Obj;
  try {
    stored = upgradeSnapshot(charge.snapshot) as Obj;
  } catch {
    return null;
  }
  if (!isObj(stored.totals) || (Array.isArray(stored.credits) && stored.credits.length > 0)) return null;
  const inclusive = stored.tax_inclusive === true;
  const copies = objects(stored.lines);
  // Which copy each stored line has, and which piece of it it is.
  const idOf = new Map<PriceLine, string>();
  for (const l of charge.lines) {
    const id = isObj(l.snapshot) ? l.snapshot.id : null;
    const copy = copies.find((c) => c.id === id);
    if (!copy || (l.tax_inclusive !== false) !== inclusive) return null;
    idOf.set(l, id as string);
  }
  const piecesOf = (id: string) => charge.lines.filter((l) => idOf.get(l) === id);
  if (copies.some((c) => sumOf(piecesOf(c.id as string), (l) => big(l.amount)) !== big(c.amount as string))) return null;

  for (const [line, change] of changes) {
    if (!charge.lines.includes(line)) continue;
    const id = idOf.get(line)!;
    const at = copies.findIndex((c) => c.id === id);
    const pieces = piecesOf(id);
    if (pieces.length === 1) {
      copies[at] = copyWith(copies[at], id, change);
      continue;
    }
    const { own, rest } = split(copies[at], pieces.length, pieces.indexOf(line));
    if (big(own.amount as string) !== big(line.amount)) return null;
    let next = 1;
    while (copies.some((c) => c.id === `${id}.${next}`)) next++;
    const ownId = `${id}.${next}`;
    copies.splice(at, 1, rest, copyWith(own, ownId, change));
    idOf.set(line, ownId);
  }

  // VAT once for each rate over the whole charge, then shared over its lines.
  const forTax = copies.map((c) => ({ amount: big(c.amount as string), taxRateBp: c.tax_rate_bp as number | null }));
  const rates = [...new Set(forTax.flatMap((c) => (c.taxRateBp === null ? [] : [c.taxRateBp])))].sort((x, y) => x - y);
  const groups = rates.map((rate) => vatFor(sumOf(forTax.filter((c) => c.taxRateBp === rate), (c) => c.amount), rate, inclusive));
  const free = sumOf(forTax.filter((c) => c.taxRateBp === null), (c) => c.amount);
  const vat = sumOf(groups, (g) => g.vat);
  const total = sumOf(groups, (g) => g.gross) + free;
  lineTaxShares(forTax, groups).forEach((tax, i) => (copies[i] = { ...copies[i], tax_amount: tax.toString() }));

  // Every discount as it was given, with what it takes now.
  const taken = copies.flatMap((c) => objects(c.discounts).map((d) => ({ line: c.id as string, d })));
  const listed = objects(stored.discounts);
  const discounts = [
    ...listed.map((d): Obj => {
      const mine = taken.filter((t) => t.d.discount_id === d.discount_id);
      const ids = Array.isArray(d.line_ids) ? d.line_ids : [];
      const more = mine.map((t) => t.line).filter((id) => d.all_lines !== true && !ids.includes(id));
      return { ...d, line_ids: [...ids, ...more], total: sumOf(mine, (t) => big(t.d.amount as string)).toString() };
    }).filter((d) => !typedDiscount(d) || d.total !== "0"),
    ...taken
      .filter((t) => typedDiscount(t.d) && !listed.some((d) => d.discount_id === t.d.discount_id))
      .map(({ line, d }): Obj => {
        const { amount, ...named } = d;
        return { ...named, all_lines: false, line_ids: [line], total: amount };
      }),
  ];
  const tax_groups = groups.map((g): Obj => ({
    rate_bp: g.rateBp,
    profile_names: [...new Set(copies.filter((c) => c.tax_rate_bp === g.rateBp).map((c) => c.tax_profile_name))],
    base: g.base.toString(), net: g.net.toString(), vat: g.vat.toString(), gross: g.gross.toString(), tax_inclusive: inclusive,
  }));
  const snapshot: Obj = {
    ...stored,
    lines: copies,
    tax_groups,
    non_taxable: free.toString(),
    discounts,
    totals: {
      ...stored.totals,
      discount: sumOf(copies, (c) => big(c.discount_total as string)).toString(),
      net: (total - vat).toString(), vat: vat.toString(), total: total.toString(),
    },
  };

  const lines = charge.lines.map((l): Record<string, Json> => {
    const copy = copies.find((c) => c.id === idOf.get(l))!;
    const pieces = piecesOf(copy.id as string);
    const tax = shareOf(big(copy.tax_amount as string), pieces.length, pieces.indexOf(l)).toString();
    const change = changes.get(l);
    const own = l.snapshot as Obj;
    // The bike a swap put on a later month is named on the line alone.
    const named = { product_id: own.product_id, product_type: own.product_type, product_name: own.product_name };
    if (change)
      return {
        ...sentLine(l, a), amount: change.now.toString(), discount_total: discountTotal(l, change.now), tax_amount: tax,
        snapshot: { ...copy, ...named }, ...marksOf(change),
      };
    return { ...sentLine(l, a), tax_amount: tax, snapshot: { ...own, tax_amount: copy.tax_amount }, ...keptMarks(l) };
  });
  return {
    kind: charge.kind, priced_at: a.pricedAt, ...(charge.due_at === null ? {} : { due_at: charge.due_at }),
    total: total.toString(), tax_total: vat.toString(), deposit: String(charge.deposit), rate_groups: tax_groups, snapshot, lines,
  } as SentCharge;
}

/** Another line's own typed price goes with it, with its reason. */
const keptMarks = (l: PriceLine): Record<string, Json> =>
  l.price_change_num === null || l.price_change_den === null
    ? {}
    : {
        price_changed: true, price_change_num: String(l.price_change_num), price_change_den: String(l.price_change_den),
        ...(l.override_reason ? { override_reason: l.override_reason } : {}),
      };

/** Two lines on [charge] that cancel each other: a line, and what took it back. */
const undoes = (credit: PriceLine, creditBatch: number, line: PriceLine, batch: number) =>
  credit.kind === "credit" && isPrice(line) &&
  isTakenBack({ ...line, amount: Number(line.amount), charge_batch: batch }, [{ ...credit, amount: Number(credit.amount), charge_batch: creditBatch }]);

/** The difference(s) beside charges that stay. */
function besideKept(group: readonly PriceCharge[], changes: ReadonlyMap<PriceLine, Change>, a: LinePriceRequest) {
  // A difference that goes: no money, no word on the returning-customer
  // discount, and nothing on it but the changed lines, credits for lines of
  // the charges that stay, and nothing another charge takes back.
  const all = group.flatMap((c) => c.lines.map((line) => ({ line, c })));
  const goes = (c: PriceCharge) =>
    c.kind === "difference" && !hasMoney(c) && c.lines.length > 0 &&
    !(isObj(c.snapshot) && typeof c.snapshot.returning_discount_at_booking === "boolean") &&
    c.lines.every((l) =>
      isPrice(l)
        ? changes.has(l)
        : l.kind === "credit" && all.filter((o) => o.c !== c && undoes(l, c.batch, o.line, o.c.batch)).length === 1,
    );
  const candidates = group.filter(goes);
  // One at the most: two that take each other's lines back are read together, so both stay.
  const gone = candidates.length === 1 ? candidates : [];
  const stay = group.filter((c) => !gone.includes(c));

  // What each charge that stays has to give back: the changed lines on it, and
  // the lines whose credit goes.
  const back = new Map<PriceCharge, PriceLine[]>();
  for (const c of stay)
    for (const l of c.lines) {
      const freed = gone.some((g) => g.lines.some((x) => undoes(x, g.batch, l, c.batch)));
      if (isPrice(l) && (changes.has(l) || freed)) back.set(c, [...(back.get(c) ?? []), l]);
    }
  const changed = all.filter((x) => changes.has(x.line)).map((x) => x.line);
  // Back at the price a freed line has: it is in force again, and nothing is sent.
  const next: PriceLine[] = [];
  for (const line of changed) {
    const { now } = changes.get(line)!;
    const same = [...back].flatMap(([c, lines]) => lines.map((l) => ({ c, l }))).find(
      ({ l }) =>
        !changes.has(l) && l.rental_id === line.rental_id && l.period_start === line.period_start &&
        l.period_end === line.period_end && big(l.amount) === now && l.product_id === line.product_id,
    );
    if (same) back.set(same.c, back.get(same.c)!.filter((l) => l !== same.l));
    else next.push(line);
  }
  const kept = [...back].filter(([, lines]) => lines.length > 0);
  if (kept.length === 0 && next.length === 0) return { gone, charges: [] as SentCharge[] };

  const sent = next.map((l): Record<string, Json> => {
    const change = changes.get(l)!;
    const own = l.snapshot as Obj;
    const base = kept.flatMap(([, lines]) => lines).find((x) => x.rental_id === l.rental_id && x.period_start === l.period_start);
    return {
      ...sentLine(l, a), amount: change.now.toString(), discount_total: discountTotal(l, change.now),
      tax_amount: taxBeside(l, change.now, base ?? l).toString(), deposit: "0",
      snapshot: copyWith(alone(own, l), String(own.id), change), ...marksOf(change),
    };
  });
  const figures = sent.map((l) => lineFigures(l as unknown as StoredLine));
  const whole = added(figures);
  const charge: SentCharge = {
    kind: "difference", priced_at: a.pricedAt, total: whole.total.toString(), tax_total: whole.taxTotal.toString(),
    rate_groups: whole.groups.map((g) => ({
      rate_bp: g.rateBp, gross: g.gross.toString(), net: g.net.toString(), vat: g.vat.toString(),
    })),
    snapshot: { charge_rules: a.chargeRules } as Json,
    lines: sent,
  };
  const charges = differencesOf(
    kept.map(([c, lines]) => ({ id: c.id, figures: added(lines.map(lineFigures)), lines })),
    charge, stay.map((c) => c.id), a.rentalIndex, a.pricedAt, a.chargeRules,
  );
  return { gone, charges };
}

/** One bike's own share of a copy of a line booked for several. */
function alone(copy: Obj, l: PriceLine): Obj {
  const count = Number(copy.quantity);
  if (l.quantity === count) return copy;
  // Which piece it was doesn't matter: the line's own figures are its share.
  const { own } = split(copy, count, 0);
  const staffOff = sumOf(objects(own.discounts).filter(typedDiscount), (d) => big(d.amount as string));
  const others = objects(own.discounts).filter((d) => !typedDiscount(d));
  const off = big(l.list_price) + big(l.season_total) - beforeOf(l);
  let left = off;
  const discounts = others.map((d, i) => {
    const amount = i === others.length - 1 ? left : big(d.amount as string) < left ? big(d.amount as string) : left;
    left -= amount;
    return { ...d, amount: amount.toString() };
  });
  return {
    ...own, discounts: staffOff !== ZERO || others.length > 0 ? discounts : [],
    list_price: String(l.list_price), season_total: String(l.season_total),
    season_price: (big(l.list_price) + big(l.season_total)).toString(),
  };
}

/**
 * A line's VAT at its new price beside the one it takes back: its own, held so
 * that the change's VAT never goes the other way than its money, nor past it.
 */
function taxBeside(line: PriceLine, now: bigint, old: PriceLine): bigint {
  if (line.tax_rate_bp === null) return ZERO;
  const was = big(old.tax_amount);
  const moved = now - big(old.amount);
  const tax = vatFor(now, line.tax_rate_bp, line.tax_inclusive !== false).vat - was;
  if (moved === ZERO) return was;
  const up = moved > ZERO;
  const limit = line.tax_inclusive !== false ? moved : null;
  if (up ? tax < ZERO : tax > ZERO) return was;
  if (limit !== null && (up ? tax > limit : tax < limit)) return was + limit;
  return was + tax;
}

/** Several lines as one charge's figures. */
function added(figures: readonly DifferenceCharge[]): DifferenceCharge {
  const rates = [...new Set(figures.flatMap((f) => f.groups.map((g) => g.rateBp)))].sort((x, y) => x - y);
  return {
    total: sumOf(figures, (f) => f.total),
    taxTotal: sumOf(figures, (f) => f.taxTotal),
    groups: rates.map((rateBp) => {
      const own = figures.flatMap((f) => f.groups.filter((g) => g.rateBp === rateBp));
      return { rateBp, gross: sumOf(own, (g) => g.gross), net: sumOf(own, (g) => g.net), vat: sumOf(own, (g) => g.vat) };
    }),
    lines: figures.flatMap((f) => f.lines),
  };
}
