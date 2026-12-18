import "server-only";
import {
  chargeDifference,
  type DifferenceCharge,
} from "@mango/core/charge-difference";
import type { Json } from "@mango/core/quote-snapshot";
import { sameStoredRules, type StoredChargeRules } from "./charge-rules";

/**
 * The charges an order edit sends (docs/phase-3-plan.md §3.2, §6.3, S5;
 * migration 20261202000100): save_order, change_rental_dates, cancel_rental,
 * swap_order_coupon and add_to_order take `replace` and `charges`.
 *
 * Every charge the edit re-prices goes in `replace` with the money the
 * server saw on it. The database voids the ones with none, and keeps the
 * ones with money: a tax invoice already shows that money against them.
 * For those, the new price is charged as a difference beside them
 * (chargeDifference() in @mango/core): above 0 when more is owed, below 0
 * (a credit, which the ledger's credit routine then uses) when less.
 *
 * Nothing is priced here, and nothing comes from the browser: `next` is the
 * server's own quote of the order as it now stands (bookingChargeOf()).
 *
 * Every difference carries the order's charge rules at the top of its
 * snapshot (`charge_rules`, orders.charge_rules, given by the caller from
 * the order, never the shop's of today): store_charges() compares them with
 * the order's and reads a missing value as the default rules (issue 252).
 * A difference may have no quote beside it (`next` null), so the rules are
 * always given, never read from `next`.
 */

/** A stored line, as platform.order_lines has it. */
export type StoredLine = {
  rental_id: string | null;
  kind: string;
  product_id: string | null;
  product_type: string | null;
  period_start: string | null;
  period_end: string | null;
  quantity: number;
  amount: number | string;
  tax_rate_bp: number | null;
  tax_profile_id: string | null;
  tax_profile_name: string | null;
  tax_inclusive: boolean | null;
  tax_amount: number | string;
};

/** A stored charge with what is allocated to it (order_money()). */
export type StoredCharge = {
  id: string;
  total: number | string;
  tax_total: number | string;
  rate_groups: {
    rate_bp: number | null;
    gross: string | number;
    net?: string | number;
    vat?: string | number;
  }[];
  allocated: number | string;
  lines: StoredLine[];
};

/** A charge as the order functions take it (store_charges()). */
export type SentCharge = {
  kind: string;
  priced_at: string;
  total: string;
  tax_total: string;
  deposit?: string;
  rate_groups: Json;
  snapshot: Json;
  lines: Record<string, Json>[];
};

export type EditCharges = {
  replace: { charge_id: string; allocated: string }[];
  charges: SentCharge[];
};

const big = (value: number | string | undefined) => BigInt(value ?? 0);
const ZERO = BigInt(0);

function figuresOf(charge: StoredCharge): DifferenceCharge {
  return {
    total: big(charge.total),
    taxTotal: big(charge.tax_total),
    groups: charge.rate_groups
      .filter((g) => g.rate_bp !== null)
      .map((g) => ({
        rateBp: g.rate_bp as number,
        gross: big(g.gross),
        net: g.net === undefined ? big(g.gross) - big(g.vat) : big(g.net),
        vat: big(g.vat),
      })),
    lines: charge.lines.map((l) => ({
      amount: big(l.amount),
      taxAmount: big(l.tax_amount),
      taxRateBp: l.tax_rate_bp,
      taxInclusive: l.tax_inclusive !== false,
    })),
  };
}

function figuresOfSent(charge: SentCharge): DifferenceCharge {
  const groups = (charge.rate_groups ?? []) as {
    rate_bp: number | null;
    gross: string;
    net: string;
    vat: string;
  }[];
  return {
    total: big(charge.total),
    taxTotal: big(charge.tax_total),
    groups: groups
      .filter((g) => g.rate_bp !== null)
      .map((g) => ({
        rateBp: g.rate_bp as number,
        gross: big(g.gross),
        net: big(g.net),
        vat: big(g.vat),
      })),
    lines: charge.lines.map((l) => ({
      amount: big(l.amount as string),
      taxAmount: big((l.tax_amount as string | undefined) ?? "0"),
      taxRateBp: (l.tax_rate_bp as number | null | undefined) ?? null,
      taxInclusive: l.tax_inclusive !== false,
    })),
  };
}

/**
 * What an edit sends: `current`, the charges it re-prices (with their money
 * and lines); `next`, the server's quote of what they now come to (null:
 * nothing, e.g. every rental they billed is cancelled); `rentalIndex`, a
 * rental's position on the order (the "rental" a line names).
 */
export function editCharges(
  current: readonly StoredCharge[],
  next: SentCharge | null,
  rentalIndex: (rentalId: string) => number,
  pricedAt: string,
  /** The order's charge rules (orders.charge_rules), for the differences. */
  chargeRules: StoredChargeRules,
): EditCharges {
  const replace = current.map((c) => ({
    charge_id: c.id,
    allocated: big(c.allocated).toString(),
  }));
  const kept = current.filter((c) => big(c.allocated) !== BigInt(0));
  if (kept.length === 0) return { replace, charges: next ? [next] : [] };

  const charges = differencesOf(
    kept.map((c) => ({ id: c.id, figures: figuresOf(c), lines: c.lines })),
    next,
    kept.map((c) => c.id),
    rentalIndex,
    pricedAt,
    chargeRules,
  );
  return { replace, charges };
}

/** One stored line as a charge of its own: the per-month difference's input (issue 143). */
export function lineFigures(line: StoredLine): DifferenceCharge {
  const amount = big(line.amount);
  const vat = big(line.tax_amount);
  const inclusive = line.tax_inclusive !== false;
  const gross = inclusive ? amount : amount + vat;
  return {
    total: gross,
    taxTotal: vat,
    groups:
      line.tax_rate_bp === null
        ? []
        : [{ rateBp: line.tax_rate_bp, gross, net: gross - vat, vat }],
    lines: [{ amount, taxAmount: vat, taxRateBp: line.tax_rate_bp, taxInclusive: inclusive }],
  };
}

/**
 * The difference charge(s) beside what is kept (`kept`: each with the
 * figures chargeDifference() reads and the lines it takes back, in the same
 * order), for `next` (null: nothing). `differenceOf` names the kept charges
 * in the snapshot.
 */
export function differencesOf(
  kept: readonly { id: string; figures: DifferenceCharge; lines: readonly StoredLine[] }[],
  next: SentCharge | null,
  differenceOf: readonly string[],
  rentalIndex: (rentalId: string) => number,
  pricedAt: string,
  /** The order's charge rules (orders.charge_rules), at the top of each difference. */
  chargeRules: StoredChargeRules,
): SentCharge[] {
  // The quote must prove it was priced by the order's rules: the rules at
  // the top of each difference come from the caller, and store_charges()
  // reads only those, so it cannot see the quote's (issue 264 item 1; Mark,
  // 17 Dec 2026). A quote with none is refused before anything is worked
  // out, even when the difference would be ฿0; one with other rules too.
  // With no quote (`next` null) there is nothing to check.
  if (next !== null) {
    const quoted = next.snapshot;
    if (
      quoted === null || typeof quoted !== "object" || Array.isArray(quoted) ||
      quoted.charge_rules === undefined || quoted.charge_rules === null
    )
      throw new RangeError("The quote carries no charge rules: it cannot be sent beside the order's");
    if (!sameStoredRules(quoted.charge_rules, chargeRules))
      throw new RangeError("The quote was priced by other charge rules than the order's");
  }
  const empty: SentCharge = {
    kind: "difference",
    priced_at: pricedAt,
    total: "0",
    tax_total: "0",
    rate_groups: [],
    snapshot: {},
    lines: [],
  };
  const quote = next ?? empty;
  const differences = chargeDifference(
    kept.map((c) => c.figures),
    figuresOfSent(quote),
  );
  return differences.map((d): SentCharge => ({
    kind: "difference",
    priced_at: pricedAt,
    total: d.total.toString(),
    tax_total: d.taxTotal.toString(),
    deposit: "0",
    rate_groups: d.groups.map((g) => ({
      rate_bp: g.rateBp,
      gross: g.gross.toString(),
      net: g.net.toString(),
      vat: g.vat.toString(),
    })),
    snapshot: {
      non_taxable: d.nonTaxable.toString(),
      totals: { total: d.total.toString(), vat: d.taxTotal.toString() },
      difference_of: [...differenceOf],
      charge_rules: chargeRules,
      quote: next ? next.snapshot : null,
    },
    lines: d.lines.map((pick) => {
      if (pick.from === "next") {
        const line = quote.lines[pick.index];
        return { ...line, deposit: "0" };
      }
      const line = kept[pick.charge].lines[pick.index];
      // A line taken back is negated. A kept line above 0 becomes a credit
      // line; a kept credit line (below 0: a credit difference's own take-
      // back, issue 128) is charged again, a line above 0 that
      // store_charges() takes only as a line that is not a credit:
      // `manual`, as revert_return() takes back a credit line (migration
      // 20261208000100).
      const recharged = big(line.amount) < ZERO || big(line.tax_amount) < ZERO;
      return {
        ...(line.rental_id === null
          ? {}
          : { rental: rentalIndex(line.rental_id) }),
        kind: recharged ? "manual" : "credit",
        product_id: line.product_id,
        product_type: line.product_type,
        period_start: line.period_start,
        period_end: line.period_end,
        quantity: line.quantity,
        amount: (-big(line.amount)).toString(),
        tax_rate_bp: line.tax_rate_bp,
        tax_profile_id: line.tax_profile_id,
        tax_profile_name: line.tax_profile_name,
        tax_inclusive: line.tax_inclusive !== false,
        tax_amount: (-big(line.tax_amount)).toString(),
        deposit: "0",
        note: `Taken back from charge ${kept[pick.charge].id}`,
      };
    }),
  }));
}
