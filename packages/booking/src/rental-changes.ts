import "server-only";
import { splitProportionally, vatFor } from "@mango/core/quote";
import type { Json, StoredSnapshot } from "@mango/core/quote-snapshot";
import type { StoredChargeRules } from "./charge-rules";
import { bookingChargeOf, type ChargeLineRequest } from "./charges";
import {
  differencesOf,
  editCharges,
  lineFigures,
  type SentCharge,
  type StoredCharge,
} from "./order-edits";

/**
 * The charges the rental changes send (docs/phase-3-plan.md §6.1 to §6.3;
 * migration 20261203000100): extend_rental, swap_rental_unit and
 * return_early take them in store_charges()'s shape.
 *
 * Nothing is priced here and nothing comes from the browser: the amounts are
 * @mango/core's (extensionPrice, swapAmounts and settleSwap, earlyReturn)
 * and, where a quote() call made the invoice, its stored snapshot
 * (snapshotQuote()). The database checks that the lines add up to the
 * totals and that each line bills the right time.
 *
 * **The snapshots by kind** (readers branch on the charge's kind before
 * readSnapshot(), which reads a quote and nothing else; `quoteOf()` below):
 *  - `extension`, `period`, `late_return`: the quote's own snapshot;
 *  - `swap`: `{ non_taxable, totals: { total, vat }, rental_change, quote }`,
 *    the charge's own figures at the top (store_charges() checks them) and
 *    the quote inside, untouched. A cheaper bike's charge is below 0, which
 *    no quote snapshot can hold (review of PR 102);
 *  - `early_return`: `{ non_taxable, totals, rental_change, charge_rules }`:
 *    no quote() call made it.
 * Every one carries the order's charge rules at its top (`charge_rules`,
 * orders.charge_rules), which store_charges() compares with the order's and
 * reads as the default rules when missing (issue 252): the quote's own for
 * the kinds that are a quote, the quote's copied up for a swap, and the
 * order's, given, for an early return.
 * `rental_change` is the staff's choice (the swap's pricing option, what
 * happens to an unused part left over) and the inputs it came from.
 */

export type RentalChange = {
  /** A swap's pricing option, as the shop allows (products-redesign §9.19). */
  option?: "remainder" | "prorated" | "no_charge" | "manual";
  /** With a manual amount: why, kept in the History. */
  manual_reason?: string;
  /** What happens to an unused part left over: credit, refund or no charge. */
  leftover?: "credit" | "refund" | "no_charge";
  /** The inputs it was worked out from (§5.3: stored, never recomputed). */
  inputs?: Json;
};

/** Where a credit line's money came from: the period it takes back. */
export type CreditSource = {
  rental: number;
  product_id: string;
  product_type: string;
  period_start: string;
  period_end: string;
};

export type CreditLineRequest = CreditSource & {
  kind: "credit";
  amount: string;
  tax_rate_bp: number | null;
  tax_inclusive: boolean;
  tax_amount: string;
};

type Group = {
  rate_bp: number;
  base: string;
  net: string;
  vat: string;
  gross: string;
};

export type RentalChargeRequest = {
  kind: "extension" | "swap" | "early_return" | "period" | "late_return";
  priced_at: string;
  due_at?: string;
  total: string;
  tax_total: string;
  deposit: "0";
  rate_groups: Json;
  snapshot: Json;
  lines: Array<ChargeLineRequest | CreditLineRequest>;
};

const record = (value: Json | undefined): { [key: string]: Json } => {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    throw new RangeError("Not an object");
  return value;
};

/** The quote snapshot a stored charge holds, by its kind; null for an early return. */
export function quoteOf(kind: string, snapshot: Json): Json | null {
  if (kind === "early_return") return null;
  if (kind === "swap") return record(snapshot).quote ?? null;
  return snapshot;
}

function noDeposit(snapshot: StoredSnapshot) {
  const deposit = record(snapshot.deposit);
  if (deposit.amount !== "0")
    throw new RangeError(
      "A rental change carries no deposit (decision 37): price it with none",
    );
}

/**
 * The extension charges: one quote per month period of the added time,
 * each due at its start (decision 17; §9.2 answer 2), its snapshot from a
 * quote() of continuation lines (extensionPrice).
 */
export function extensionChargesOf(
  periods: Array<{ snapshot: StoredSnapshot; dueAt: string }>,
  rentalOf: (lineId: string) => number | readonly number[],
): RentalChargeRequest[] {
  return periods.map(({ snapshot, dueAt }) => {
    noDeposit(snapshot);
    const charge = bookingChargeOf(snapshot, rentalOf);
    return { ...charge, kind: "extension", due_at: dueAt, deposit: "0" };
  });
}

/** One credit line per rate group, VAT worked out once per group, the lines' shares in proportion. */
function creditLines(
  credits: Array<CreditSource & { amount: bigint; taxRateBp: number | null }>,
  taxInclusive: boolean,
): {
  lines: CreditLineRequest[];
  groups: Group[];
  gross: bigint;
  nonTaxable: bigint;
} {
  const byRate = new Map<number | null, typeof credits>();
  for (const credit of credits) {
    if (credit.amount < BigInt(0))
      throw new RangeError("A credit is given as its size");
    byRate.set(credit.taxRateBp, [
      ...(byRate.get(credit.taxRateBp) ?? []),
      credit,
    ]);
  }
  const lines: CreditLineRequest[] = [];
  const groups: Group[] = [];
  let gross = BigInt(0);
  let nonTaxable = BigInt(0);
  for (const [rate, members] of byRate) {
    const amounts = members.map((m) => m.amount);
    const base = amounts.reduce((a, b) => a + b, BigInt(0));
    const vat =
      rate === null ? BigInt(0) : vatFor(base, rate, taxInclusive).vat;
    const shares = splitProportionally(vat, amounts);
    members.forEach((m, i) =>
      lines.push({
        rental: m.rental,
        kind: "credit",
        product_id: m.product_id,
        product_type: m.product_type,
        period_start: m.period_start,
        period_end: m.period_end,
        amount: (-m.amount).toString(),
        tax_rate_bp: rate,
        tax_inclusive: taxInclusive,
        tax_amount: (-shares[i]).toString(),
      }),
    );
    if (rate === null) {
      nonTaxable += base;
      gross += base;
    } else {
      const group = vatFor(base, rate, taxInclusive);
      groups.push({
        rate_bp: rate,
        base: (-group.base).toString(),
        net: (-group.net).toString(),
        vat: (-group.vat).toString(),
        gross: (-group.gross).toString(),
      });
      gross += group.gross;
    }
  }
  return { lines, groups, gross, nonTaxable };
}

/**
 * The swap charge: the new bike's period, from the swap time to the end of
 * the period it falls in, priced by quote() with the old bike's unused part
 * applied as a credit (`settleSwap`'s creditApplied, in the snapshot's
 * credits), each credit a credit line beside it so the lines add up to the
 * total. What is left over for a cheaper bike (creditKept or refund) is one
 * more credit line, and the charge is then below 0: a credit charge.
 * "No charge" leaves nothing over (forgone): pass `rest` 0.
 */
export function swapChargeOf(
  snapshot: StoredSnapshot,
  rentalOf: (lineId: string) => number | readonly number[],
  from: CreditSource,
  change: RentalChange & { option: NonNullable<RentalChange["option"]> },
  rest: { amount: bigint; taxRateBp: number | null } = {
    amount: BigInt(0),
    taxRateBp: null,
  },
): RentalChargeRequest {
  noDeposit(snapshot);
  // The rules the quote was priced with go to the top as they are, where
  // store_charges() reads them (issue 252). They are the quote's own, never
  // the caller's: store_charges() compares them with orders.charge_rules
  // under the order's lock, so a quote priced by other rules than the
  // order's is refused there (charge_rules_changed, nothing written). That
  // is the check differencesOf() has to make itself, because a difference's
  // rules come from its caller (issue 264 items 1 and 2; Mark, 17 Dec 2026).
  const chargeRules = snapshot.charge_rules;
  if (chargeRules === null || typeof chargeRules !== "object" || Array.isArray(chargeRules))
    throw new RangeError("A swap's quote carries its charge rules");
  const charge = bookingChargeOf(snapshot, rentalOf);
  const taxInclusive = snapshot.tax_inclusive === true;
  const applied = (Array.isArray(snapshot.credits) ? snapshot.credits : []).map(
    (stored) => {
      const credit = record(stored);
      return {
        ...from,
        kind: "credit" as const,
        amount: `-${String(credit.amount)}`,
        tax_rate_bp:
          typeof credit.tax_rate_bp === "number" ? credit.tax_rate_bp : null,
        tax_inclusive: taxInclusive,
        tax_amount: "0",
      };
    },
  );
  let lines: RentalChargeRequest["lines"] = [...charge.lines, ...applied];
  let total = BigInt(charge.total);
  let tax = BigInt(charge.tax_total);
  let groups = charge.rate_groups;
  let nonTaxable = BigInt(String(snapshot.non_taxable ?? "0"));
  if (rest.amount > BigInt(0)) {
    if (total !== BigInt(0))
      throw new RangeError(
        "A rest is left over only when the credit covers the new period",
      );
    if (change.leftover === undefined || change.leftover === "no_charge")
      throw new RangeError("A rest left over is kept as credit or refunded");
    const left = creditLines([{ ...from, ...rest }], taxInclusive);
    lines = [...lines, ...left.lines];
    total -= left.gross;
    tax -= left.groups.reduce((s, g) => s + -BigInt(g.vat), BigInt(0));
    groups = left.groups as unknown as Json;
    nonTaxable -= left.nonTaxable;
  }
  return {
    ...charge,
    kind: "swap",
    deposit: "0",
    total: total.toString(),
    tax_total: tax.toString(),
    rate_groups: groups,
    snapshot: {
      non_taxable: nonTaxable.toString(),
      totals: { total: total.toString(), vat: tax.toString() },
      rental_change: change,
      charge_rules: chargeRules,
      quote: snapshot,
    },
    lines,
  };
}

/**
 * A swap's later months that cannot be re-issued as they stand: a refusal
 * the dialog shows by its reason (OrderActions.refusal), never thrown past
 * swapFor(). Dead lines that do not come to ฿0 (issue 247) are refused
 * charges_changed, as swap_rental_unit() refuses them.
 */
export class LaterMonthsRefused extends RangeError {
  readonly reason: "charges_changed";

  constructor(reason: "charges_changed") {
    super(`A swap's later months are refused: ${reason}`);
    this.reason = reason;
  }
}

/**
 * A swap's later months, by line (issue 143; Mark, 15 Dec 2026, approach
 * C). `months`: each live later month and the new bike's quote of it
 * (periodChargeOf(): the vehicle and the extras the month bills). A month
 * is live when a period line of the rental from `from` on is still billed
 * (open, on a charge that is not void, not taken back: billedLines()), as
 * swap_rental_unit() counts them (20270101000300, issue 247). `charges`:
 * every charge that is not void and holds a line of the rental or its
 * extras (`own`) from `from` (the end of the billed period the swap falls
 * in) on, closed or not, taken back or not.
 *
 * A later line of `own` in a live month is re-issued. One in no live month
 * is dead (dates shortened or moved earlier before pickup, issue 247): it
 * is left as it is, and it must already come to ฿0 for each rental and
 * period start, or the swap is refused (LaterMonthsRefused).
 *
 * `replace` keeps the meaning it has for every edit: a charge there with no
 * money is voided (replace_charges()), one with money stays with a
 * difference beside it. Only a charge with a line in a live month goes
 * there: with money; or with no money when every line it has is a line of
 * `own` in a live month (it bills nothing else, so voiding it drops nothing
 * else). One that also bills the current month, another vehicle, another
 * rental's extras or a dead month stays out and keeps its own lines. Then,
 * month by month, every line of `own` in that month on a charge that is
 * not voided is taken back and the new quote's lines billed (one charge per
 * rate direction, chargeDifference()): each later month bills the new quote
 * exactly, whatever its history (a re-price, an earlier swap, an extra
 * returned early). A month with nothing left to take back is issued as its
 * quote. An ordinary swap (each later month on a period charge of its own)
 * sends what an edit sends for it (editCharges(): voided and re-issued when
 * it holds no money, kept with a difference beside it when it does).
 *
 * A month that prices the same on the new bike (issue 265; Mark, 16 Dec
 * 2026, option iii): store_charges() takes no difference of 0 with lines,
 * and swap_rental_unit() needs every live month to bill a period line of
 * the new bike. So the month is sent as two charges: its quote (a period
 * charge due at its start) and a difference taking back the old lines (no
 * quote beside it). Together they come to 0. A take-back of 0 (a ฿0 month)
 * is no charge, so a ฿0 month sends its quote alone.
 *
 * The order (issue 265): each such pair first, the period charge straight
 * before its take-back, then every other charge, in month order;
 * `pairsFirst` says how many leading entries of `charges` are the pairs,
 * and is sent as "pairs_first". swap_rental_unit() (20270101000400) stores
 * those first, then the swap charge, then the rest, as it stored them
 * before: the ledger applies credit after each charge to the oldest open
 * charge (apply_order_credit()). So a take-back's credit pays its own
 * month's period charge, not the swap charge (due at once) or an earlier
 * month's money difference (due when made), which stay owed at once; and a
 * cheaper month's credit, stored after the swap charge, pays it as before
 * (Fable's review of PR 287). "Oldest" is by due date and then when made,
 * and includes charges not yet due: an open charge due before the month
 * (another rental's month, say, or a charge not paid) is paid from the
 * take-back first all the same, and the month's period charge owes that
 * much at its start, as for any credit.
 */
export function laterMonthsOf(input: {
  charges: readonly StoredCharge[];
  own: readonly string[];
  from: string;
  months: readonly { start: string; end: string; next: RentalChargeRequest }[];
  rentalIndex: (rentalId: string) => number;
  pricedAt: string;
  /** The order's charge rules (orders.charge_rules), for the differences. */
  chargeRules: StoredChargeRules;
}): {
  replace: { charge_id: string; allocated: string }[];
  charges: SentCharge[];
  /** How many leading entries of `charges` are the same-priced months' pairs (stored before the swap charge). */
  pairsFirst: number;
} {
  for (const { start, next } of input.months)
    if (next.kind !== "period" || next.due_at === undefined || Date.parse(next.due_at) !== Date.parse(start))
      throw new RangeError("A later month is a period charge due at its start");
  const own = new Set(input.own);
  const from = Date.parse(input.from);
  type Stored = StoredCharge["lines"][number];
  const ownLater = (l: Stored) =>
    l.rental_id !== null && own.has(l.rental_id) && l.period_start !== null && Date.parse(l.period_start) >= from;
  const monthOf = (l: Stored) => {
    const at = Date.parse(l.period_start!);
    return input.months.findIndex((m) => Date.parse(m.start) <= at && at < Date.parse(m.end));
  };
  const live = (l: Stored) => ownLater(l) && monthOf(l) >= 0;
  const dead = (l: Stored) => ownLater(l) && monthOf(l) < 0;

  // Dead lines come to ฿0 for each rental and period start.
  const deadSums = new Map<string, bigint>();
  for (const c of input.charges)
    for (const l of c.lines.filter(dead)) {
      const key = `${l.rental_id} ${Date.parse(l.period_start!)}`;
      deadSums.set(key, (deadSums.get(key) ?? BigInt(0)) + BigInt(l.amount));
    }
  if ([...deadSums.values()].some((sum) => sum !== BigInt(0))) throw new LaterMonthsRefused("charges_changed");

  const taking = input.charges.filter((c) => c.lines.some(live));
  const money = (c: StoredCharge) => BigInt(c.allocated) !== BigInt(0);
  const voided = (c: StoredCharge) => !money(c) && c.lines.every(live);
  const replace = taking
    .filter((c) => money(c) || voided(c))
    .map((c) => ({ charge_id: c.id, allocated: BigInt(c.allocated).toString() }));
  const staying = taking.filter((c) => !voided(c));

  const taken = input.months.map(
    () => [] as { id: string; figures: ReturnType<typeof lineFigures>; lines: StoredCharge["lines"] }[],
  );
  for (const c of staying)
    for (const l of c.lines)
      if (live(l)) taken[monthOf(l)].push({ id: c.id, figures: lineFigures(l), lines: [l] });

  // The same-priced months' pairs first, every other charge after, in month
  // order (issue 265): see the comment above.
  const pairs: SentCharge[] = [];
  const rest: SentCharge[] = [];
  input.months.forEach(({ next }, m) => {
    const sent = next as unknown as SentCharge;
    if (taken[m].length === 0) {
      rest.push(sent);
      return;
    }
    const of = [...new Set(taken[m].map((t) => t.id))];
    const differences = differencesOf(taken[m], sent, of, input.rentalIndex, input.pricedAt, input.chargeRules);
    if (differences.length > 0) {
      rest.push(...differences);
      return;
    }
    pairs.push(
      sent,
      ...differencesOf(taken[m], null, of, input.rentalIndex, input.pricedAt, input.chargeRules),
    );
  });
  return { replace, charges: [...pairs, ...rest], pairsFirst: pairs.length };
}

/**
 * What a swap's later months add or take off, signed (issue 301, Mark, 17
 * Dec 2026, Q2: the Swap dialog shows it, and Confirm checks it): every
 * charge laterMonthsOf() sends, less what each charge it voids billed. A
 * charge in `replace` with no money is voided (replace_charges()); one with
 * money stays, its difference among the charges sent. `stored` is the
 * `charges` laterMonthsOf() was given, `built` its answer.
 */
export function laterMonthsChange(
  stored: readonly StoredCharge[],
  built: {
    replace: readonly { charge_id: string; allocated: string }[];
    charges: readonly { total: string }[];
  },
): bigint {
  const zero = BigInt(0);
  const sent = built.charges.reduce((sum, c) => sum + BigInt(c.total), zero);
  const voided = built.replace
    .filter((r) => BigInt(r.allocated) === zero)
    .reduce((sum, r) => {
      const c = stored.find((x) => x.id === r.charge_id);
      if (!c) throw new RangeError(`A replaced charge is not among those given: ${r.charge_id}`);
      return sum + BigInt(c.total);
    }, zero);
  return sent - voided;
}

/** A later period's charge for the new bike, from its quote: kind period, due at its start. */
export function periodChargeOf(
  snapshot: StoredSnapshot,
  rentalOf: (lineId: string) => number | readonly number[],
  dueAt: string,
): RentalChargeRequest {
  noDeposit(snapshot);
  return {
    ...bookingChargeOf(snapshot, rentalOf),
    kind: "period",
    due_at: dueAt,
    deposit: "0",
  };
}

/**
 * The late charge of a return (or of edit_return_time's new time), from its
 * quote (extensionPrice from the rental's end to the return): kind
 * late_return, no deposit.
 */
export function lateChargeOf(
  snapshot: StoredSnapshot,
  rentalOf: (lineId: string) => number | readonly number[],
): RentalChargeRequest {
  noDeposit(snapshot);
  return {
    ...bookingChargeOf(snapshot, rentalOf),
    kind: "late_return",
    deposit: "0",
  };
}

/**
 * edit_return_time's difference when the late charge holds money: the new
 * late charge (null: not late any more) less what the return comes to now
 * (`current`: the late charge and the differences beside it, as stored), as
 * one difference charge (a late charge has one rate). Null when nothing
 * changes.
 */
export function lateDifferenceOf(
  current: readonly StoredCharge[],
  next: RentalChargeRequest | null,
  rentalIndex: (rentalId: string) => number,
  pricedAt: string,
  /** The order's charge rules (orders.charge_rules), for the difference. */
  chargeRules: StoredChargeRules,
): SentCharge | null {
  // Every charge of the return counts, money on it or not: editCharges()
  // works a difference from the charges it keeps, so each is passed as kept.
  const paid = current.map((c) => ({ ...c, allocated: "1" }));
  const edit = editCharges(
    paid,
    next as unknown as SentCharge | null,
    rentalIndex,
    pricedAt,
    chargeRules,
  );
  if (edit.charges.length > 1)
    throw new RangeError("A late charge's difference is one charge");
  return edit.charges[0] ?? null;
}

/**
 * One line that "No charge" drops, whole or in part, as the database works it
 * out (platform.early_return_drops()): amounts as text, 0 or more; "gross" is
 * what it takes off the charge it is on.
 */
export type EarlyDrop = CreditSource & {
  amount: string;
  tax_rate_bp: number | null;
  tax_inclusive: boolean;
  tax_amount: string;
  gross: string;
};

/** The charge that takes `drops` back: their own VAT, line by line, never worked out again. */
function dropCharge(
  pricedAt: string,
  drops: readonly EarlyDrop[],
  change: RentalChange,
  chargeRules: StoredChargeRules,
): RentalChargeRequest {
  const minus = (n: bigint) => (-n).toString();
  const sum = (of: readonly EarlyDrop[], key: "amount" | "tax_amount" | "gross") =>
    of.reduce((s, d) => s + BigInt(d[key]), BigInt(0));
  const rates = [...new Set(drops.map((d) => d.tax_rate_bp))];
  const taxed = rates.filter((r): r is number => r !== null);
  const [total, vat] = [minus(sum(drops, "gross")), minus(sum(drops, "tax_amount"))];
  return {
    kind: "early_return",
    priced_at: pricedAt,
    total,
    tax_total: vat,
    deposit: "0",
    rate_groups: taxed.map((rate): Group => {
      const of = drops.filter((d) => d.tax_rate_bp === rate);
      return {
        rate_bp: rate,
        base: minus(sum(of, "amount")),
        net: minus(sum(of, "gross") - sum(of, "tax_amount")),
        vat: minus(sum(of, "tax_amount")),
        gross: minus(sum(of, "gross")),
      };
    }) as unknown as Json,
    snapshot: {
      non_taxable: minus(sum(drops.filter((d) => d.tax_rate_bp === null), "gross")),
      totals: { total, vat },
      rental_change: change,
      charge_rules: chargeRules,
    },
    lines: drops.map((d) => ({
      rental: d.rental,
      kind: "credit" as const,
      product_id: d.product_id,
      product_type: d.product_type,
      period_start: d.period_start,
      period_end: d.period_end,
      amount: minus(BigInt(d.amount)),
      tax_rate_bp: d.tax_rate_bp,
      tax_inclusive: d.tax_inclusive,
      tax_amount: minus(BigInt(d.tax_amount)),
    })),
  };
}

/**
 * The early-return charge: each unused part (earlyReturn(), in the line's
 * own terms: gross where prices include VAT, net where it is added) as a
 * credit line, VAT worked out once per rate group, so the charge is the
 * negative of what the customer was charged for the time not used. Under
 * "no charge" the shop keeps what is paid; only `drops`, the months not begun
 * that nobody paid, are credited, and with none it is a charge of 0 with no
 * lines.
 */
export function earlyReturnChargeOf(input: {
  pricedAt: string;
  taxInclusive: boolean;
  leftover: NonNullable<RentalChange["leftover"]>;
  credits: Array<CreditSource & { amount: bigint; taxRateBp: number | null }>;
  /** For "no charge": early_return_drops()'s lines, as the database gave them. */
  drops?: readonly EarlyDrop[];
  inputs?: Json;
  /** The order's charge rules (orders.charge_rules), never the shop's of today. */
  chargeRules: StoredChargeRules;
}): RentalChargeRequest {
  const change: RentalChange = {
    leftover: input.leftover,
    inputs: input.inputs ?? null,
  };
  if (input.leftover === "no_charge" && input.drops && input.drops.length > 0)
    return dropCharge(input.pricedAt, input.drops, change, input.chargeRules);
  if (input.leftover === "no_charge") {
    return {
      kind: "early_return",
      priced_at: input.pricedAt,
      total: "0",
      tax_total: "0",
      deposit: "0",
      rate_groups: [],
      snapshot: {
        non_taxable: "0",
        totals: { total: "0", vat: "0" },
        rental_change: change,
        charge_rules: input.chargeRules,
      },
      lines: [],
    };
  }
  const made = creditLines(input.credits, input.taxInclusive);
  return {
    kind: "early_return",
    priced_at: input.pricedAt,
    total: (-made.gross).toString(),
    tax_total: made.groups
      .reduce((s, g) => s + BigInt(g.vat), BigInt(0))
      .toString(),
    deposit: "0",
    rate_groups: made.groups as unknown as Json,
    snapshot: {
      non_taxable: (-made.nonTaxable).toString(),
      totals: {
        total: (-made.gross).toString(),
        vat: made.groups
          .reduce((s, g) => s + BigInt(g.vat), BigInt(0))
          .toString(),
      },
      rental_change: change,
      charge_rules: input.chargeRules,
    },
    lines: made.lines,
  };
}
