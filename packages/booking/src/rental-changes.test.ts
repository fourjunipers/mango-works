/**
 * The rental changes' charges (./rental-changes.ts): built from @mango/core's
 * amounts and quote snapshots, their lines adding up to their totals as
 * store_charges() checks (each line's amount, plus its VAT when VAT is on
 * top), their rate groups to their VAT, and never a deposit.
 */
import { quote, type QuoteInput } from "@mango/core/quote";
import { readSnapshot, snapshotQuote } from "@mango/core/quote-snapshot";
import { settleSwap, swapAmounts } from "@mango/core/rental-period";
import { describe, expect, it } from "vitest";
import {
  earlyReturnChargeOf,
  extensionChargesOf,
  lateDifferenceOf,
  quoteOf,
  swapChargeOf,
  type RentalChargeRequest,
} from "./rental-changes";

/** The order's charge rules the differences carry: the default rules (issue 252). */
const ORDER_RULES = {
  version: 1,
  day_counting: "periods_24h",
  grace_minutes: 0,
  late_hourly: false,
} as const;

const BANGKOK = "Asia/Bangkok";
/** The default rules in the stored form (an early return carries the order's: issue 252). */
const DEFAULT_STORED = {
  version: 1,
  day_counting: "periods_24h",
  grace_minutes: 0,
  late_hourly: false,
} as const;
const at = (date: string) => new Date(`${date}T10:00:00+07:00`);
const thb = (baht: number) => BigInt(baht * 100);

/** ฿3,000 a month, ฿1,500 two weeks, ฿100 a day after a month. */
const bikeA = {
  method: "per_period" as const,
  amount: thb(100),
  period: "day" as const,
};

const context = (input: QuoteInput) => ({
  currency: "THB",
  exponent: 2,
  pricedAt: new Date("2027-01-15T03:00:00.000Z"),
  lines: Object.fromEntries(
    input.lines.map((l) => [
      l.id,
      {
        productName: l.id,
        productType: "vehicle" as const,
        taxProfile: l.taxRateBp === null ? null : { id: "vat", name: "VAT 7%" },
      },
    ]),
  ),
});

const invoice = (
  more: Partial<QuoteInput> & Pick<QuoteInput, "lines">,
): QuoteInput => ({
  taxInclusive: true,
  couponsEnabled: false,
  deposit: { shop: { mode: "none" } },
  ...more,
});

/** What store_charges() adds up: each line's amount, plus its VAT when on top. */
function linesAddUp(charge: RentalChargeRequest) {
  const gross = charge.lines.reduce(
    (sum, l) =>
      sum +
      BigInt(l.amount) +
      (l.tax_inclusive === false ? BigInt(l.tax_amount) : BigInt(0)),
    BigInt(0),
  );
  const tax = charge.lines.reduce(
    (sum, l) => sum + BigInt(l.tax_amount),
    BigInt(0),
  );
  const groups = charge.rate_groups as Array<{ gross: string; vat: string }>;
  expect(gross).toBe(BigInt(charge.total));
  expect(tax).toBe(BigInt(charge.tax_total));
  expect(groups.reduce((s, g) => s + BigInt(g.vat), BigInt(0))).toBe(
    BigInt(charge.tax_total),
  );
  expect(charge.deposit).toBe("0");
}

const from = {
  rental: 0,
  product_id: "a",
  product_type: "vehicle",
  period_start: "2027-01-15T03:00:00.000Z",
  period_end: "2027-02-01T03:00:00.000Z",
};

describe.each([
  ["prices include VAT", true],
  ["VAT added on top", false],
])("rental-change charges, %s", (_, taxInclusive) => {
  it("an extension: one charge per period, each due at its start, no deposit", () => {
    const line = {
      id: "a",
      productId: "a",
      pricing: bikeA,
      quantity: 1,
      taxRateBp: 700,
      vehicle: true,
      rentalStart: at("2027-01-01"),
    };
    const one = invoice({
      taxInclusive,
      lines: [
        {
          ...line,
          span: {
            start: at("2027-02-01"),
            end: at("2027-03-01"),
            timeZone: BANGKOK,
          },
        },
      ],
    });
    const two = invoice({
      taxInclusive,
      lines: [
        {
          ...line,
          span: {
            start: at("2027-03-01"),
            end: at("2027-03-10"),
            timeZone: BANGKOK,
          },
        },
      ],
    });
    const charges = extensionChargesOf(
      [
        {
          snapshot: snapshotQuote(one, context(one)),
          dueAt: at("2027-02-01").toISOString(),
        },
        {
          snapshot: snapshotQuote(two, context(two)),
          dueAt: at("2027-03-01").toISOString(),
        },
      ],
      () => 0,
    );
    expect(charges.map((c) => [c.kind, c.due_at])).toEqual([
      ["extension", at("2027-02-01").toISOString()],
      ["extension", at("2027-03-01").toISOString()],
    ]);
    charges.forEach(linesAddUp);
  });

  it("a swap to a dearer bike: the new period and the credit beside it, adding up to what is paid now", () => {
    const period = {
      rentalStart: at("2027-01-01"),
      start: at("2027-01-01"),
      end: at("2027-02-01"),
      at: at("2027-01-15"),
      timeZone: BANGKOK,
      pricing: bikeA,
      priceBeforeDiscount: thb(3100),
      charged: thb(3100),
    };
    const dearer = {
      method: "per_period" as const,
      amount: thb(150),
      period: "day" as const,
    };
    const swap = swapAmounts(period, dearer, { old: 0n, new: 0n, oldPeriod: 0n });
    const settled = settleSwap(
      swap.remainder.fullPrice.newCharged,
      swap.unusedCharged,
      "credit",
    );
    const input = invoice({
      taxInclusive,
      lines: [
        {
          id: "b",
          productId: "b",
          pricing: dearer,
          quantity: 1,
          taxRateBp: 700,
          vehicle: true,
          rentalStart: period.start,
          span: swap.span,
        },
      ],
      credits: [
        { id: "from-a", amount: settled.creditApplied, taxRateBp: 700 },
      ],
    });
    const charge = swapChargeOf(
      snapshotQuote(input, context(input)),
      () => 0,
      from,
      { option: "remainder" },
    );
    linesAddUp(charge);
    const priced = quote(input);
    if (!priced.ok) throw new Error("unpriced");
    expect(BigInt(charge.total)).toBe(priced.totals.total);
    expect(charge.lines.map((l) => l.kind)).toEqual(["period", "credit"]);
    expect(BigInt(charge.lines[1].amount)).toBe(-settled.creditApplied);
    // The choice is kept beside the quote; the quote still reads.
    expect(
      (charge.snapshot as { rental_change: unknown }).rental_change,
    ).toEqual({ option: "remainder" });
    expect(() => readSnapshot(quoteOf("swap", charge.snapshot))).not.toThrow();
  });

  it("a swap to a cheaper bike: the rest kept as credit makes a credit charge, every part below 0", () => {
    const period = {
      rentalStart: at("2027-01-01"),
      start: at("2027-01-01"),
      end: at("2027-02-01"),
      at: at("2027-01-15"),
      timeZone: BANGKOK,
      pricing: bikeA,
      priceBeforeDiscount: thb(3100),
      charged: thb(3100),
    };
    const cheaper = {
      method: "per_period" as const,
      amount: thb(50),
      period: "day" as const,
    };
    const swap = swapAmounts(period, cheaper, { old: 0n, new: 0n, oldPeriod: 0n });
    const settled = settleSwap(
      swap.remainder.fullPrice.newCharged,
      swap.unusedCharged,
      "credit",
    );
    expect(settled.creditKept > BigInt(0)).toBe(true);
    const input = invoice({
      taxInclusive,
      lines: [
        {
          id: "b",
          productId: "b",
          pricing: cheaper,
          quantity: 1,
          taxRateBp: 700,
          vehicle: true,
          rentalStart: period.start,
          span: swap.span,
        },
      ],
      credits: [
        { id: "from-a", amount: settled.creditApplied, taxRateBp: 700 },
      ],
    });
    const charge = swapChargeOf(
      snapshotQuote(input, context(input)),
      () => 0,
      from,
      { option: "remainder", leftover: "credit" },
      { amount: settled.creditKept, taxRateBp: 700 },
    );
    linesAddUp(charge);
    expect(BigInt(charge.total) < BigInt(0)).toBe(true);
    for (const g of charge.rate_groups as Array<{
      gross: string;
      vat: string;
      net: string;
    }>) {
      expect(BigInt(g.gross) <= BigInt(0) && BigInt(g.vat) <= BigInt(0)).toBe(
        true,
      );
    }
  });

  it("an early return: the unused part as credit lines, VAT once per rate group; no charge is a charge of 0", () => {
    const credits = [
      { ...from, amount: thb(1700), taxRateBp: 700 },
      {
        ...from,
        rental: 1,
        product_id: "helmet",
        product_type: "gear",
        amount: thb(170),
        taxRateBp: 700,
      },
      {
        ...from,
        rental: 1,
        product_id: "lock",
        product_type: "gear",
        amount: thb(30),
        taxRateBp: null,
      },
    ];
    const charge = earlyReturnChargeOf({
      pricedAt: "2027-01-15T03:00:00.000Z",
      taxInclusive,
      leftover: "refund",
      credits,
      chargeRules: DEFAULT_STORED,
    });
    linesAddUp(charge);
    expect(
      charge.lines.every(
        (l) => l.kind === "credit" && BigInt(l.amount) <= BigInt(0),
      ),
    ).toBe(true);
    expect((charge.snapshot as { non_taxable: string }).non_taxable).toBe(
      (-thb(30)).toString(),
    );
    const none = earlyReturnChargeOf({
      pricedAt: charge.priced_at,
      taxInclusive,
      leftover: "no_charge",
      credits,
      chargeRules: DEFAULT_STORED,
    });
    expect([none.total, none.lines.length]).toEqual(["0", 0]);
  });

  it("\"No charge\" with months not begun: what the database says is dropped, with the VAT it says", () => {
    const month = (rental: number, amount: string, tax: string, rate: number | null) => ({
      rental,
      charge_id: "c",
      product_id: "p",
      product_type: "vehicle",
      period_start: "2027-02-14T03:00:00.000Z",
      period_end: "2027-03-16T03:00:00.000Z",
      amount,
      tax_rate_bp: rate,
      tax_inclusive: true,
      tax_amount: tax,
      gross: amount,
    });
    const charge = earlyReturnChargeOf({
      pricedAt: "2027-01-15T03:00:00.000Z",
      taxInclusive: true,
      leftover: "no_charge",
      credits: [],
      drops: [month(0, "600000", "39252", 700), month(1, "50000", "0", null)],
      chargeRules: DEFAULT_STORED,
    } as never);
    linesAddUp(charge);
    expect(charge).toMatchObject({
      kind: "early_return",
      total: "-650000",
      tax_total: "-39252",
      rate_groups: [{ rate_bp: 700, net: "-560748", vat: "-39252", gross: "-600000" }],
      snapshot: { non_taxable: "-50000" },
    });
    expect(charge.lines.map((l) => l.amount)).toEqual(["-600000", "-50000"]);
  });
});

it("a rental change never carries a deposit", () => {
  const input = invoice({
    deposit: { shop: { mode: "fixed_per_order", amount: thb(500) } },
    lines: [
      {
        id: "a",
        productId: "a",
        pricing: bikeA,
        quantity: 1,
        taxRateBp: null,
        vehicle: true,
        span: {
          start: at("2027-02-01"),
          end: at("2027-02-03"),
          timeZone: BANGKOK,
        },
      },
    ],
  });
  expect(() =>
    extensionChargesOf(
      [{ snapshot: snapshotQuote(input, context(input)), dueAt: "x" }],
      () => 0,
    ),
  ).toThrow(/no deposit/);
});

/**
 * Issue 128 through edit_return_time's path: a late charge lowered once
 * leaves a credit difference beside it; a second new time works the
 * difference from both, the credit included.
 */
describe("lateDifferenceOf: a late charge lowered, then changed again (issue 128)", () => {
  const AT = "2031-01-01T03:00:00.000Z";
  const line = (kind: string, amount: number) => ({
    rental_id: "rental-a",
    kind,
    product_id: "scooter",
    product_type: "vehicle",
    period_start: AT,
    period_end: AT,
    quantity: 1,
    amount,
    tax_rate_bp: null,
    tax_profile_id: null,
    tax_profile_name: null,
    tax_inclusive: true,
    tax_amount: 0,
  });
  const late = { id: "late-1", total: 30000, tax_total: 0, rate_groups: [], allocated: 30000, lines: [line("period", 30000)] };
  const lowered = {
    id: "difference-1",
    total: -10000,
    tax_total: 0,
    rate_groups: [],
    allocated: 0,
    lines: [line("period", 20000), line("credit", -30000)],
  };
  const lateOf = (total: number) =>
    ({
      kind: "late_return",
      priced_at: AT,
      total: String(total),
      tax_total: "0",
      deposit: "0",
      rate_groups: [],
      // The order's rules, as every quote snapshotQuote() makes carries them (issue 264).
      snapshot: { charge_rules: ORDER_RULES },
      lines: [{ rental: 0, kind: "period", amount: String(total), tax_rate_bp: null, tax_inclusive: true, tax_amount: "0" }],
    }) as unknown as RentalChargeRequest;

  it("฿300 late, lowered to ฿200, then ฿250: one ฿50 difference", () => {
    const d = lateDifferenceOf([late, lowered], lateOf(25000), () => 0, AT, ORDER_RULES);
    expect(d?.total).toBe("5000");
    expect(d?.lines.map((l) => [l.kind, l.amount])).toEqual([
      ["period", "25000"],
      ["credit", "-30000"],
      ["credit", "-20000"],
      ["manual", "30000"],
    ]);
  });

  it("then not late any more: a credit of what is left (−฿200)", () => {
    expect(lateDifferenceOf([late, lowered], null, () => 0, AT, ORDER_RULES)?.total).toBe("-20000");
  });
});
