import "server-only";
import { splitProportionally, vatFor } from "@mango/core/quote";
import type { Json, StoredSnapshot } from "@mango/core/quote-snapshot";
import { bookingChargeOf, type ChargeLineRequest } from "./charges";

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
 * **The staff's choice is kept under the snapshot's `rental_change` key**
 * (the swap's pricing option and what happens to an unused part left
 * over): a quote snapshot is read strictly by readSnapshot(), so a reader
 * takes that key off first (`quoteOf()` below).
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
  kind: "extension" | "swap" | "early_return";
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

/** A stored rental-change snapshot without its `rental_change` key: the quote. */
export function quoteOf(snapshot: Json): Json {
  const quote = { ...record(snapshot) };
  delete quote.rental_change;
  return quote;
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
      ...snapshot,
      non_taxable: nonTaxable.toString(),
      rental_change: change,
    },
    lines,
  };
}

/**
 * The early-return charge: each unused part (earlyReturn(), in the line's
 * own terms: gross where prices include VAT, net where it is added) as a
 * credit line, VAT worked out once per rate group, so the charge is the
 * negative of what the customer was charged for the time not used. Under
 * "no charge" the shop keeps it: a charge of 0 with no lines.
 */
export function earlyReturnChargeOf(input: {
  pricedAt: string;
  taxInclusive: boolean;
  leftover: NonNullable<RentalChange["leftover"]>;
  credits: Array<CreditSource & { amount: bigint; taxRateBp: number | null }>;
  inputs?: Json;
}): RentalChargeRequest {
  const change: RentalChange = {
    leftover: input.leftover,
    inputs: input.inputs ?? null,
  };
  if (input.leftover === "no_charge") {
    return {
      kind: "early_return",
      priced_at: input.pricedAt,
      total: "0",
      tax_total: "0",
      deposit: "0",
      rate_groups: [],
      snapshot: { non_taxable: "0", rental_change: change },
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
      rental_change: change,
    },
    lines: made.lines,
  };
}
