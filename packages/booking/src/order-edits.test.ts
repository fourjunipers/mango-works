/**
 * What an order edit sends (./order-edits.ts): unpaid charges replaced,
 * paid ones kept with a difference beside them; and a line of N bikes
 * billed per bike (./charges.ts, §14 stage 5).
 */
import { describe, expect, it } from "vitest";
import { shareOf } from "./charges";
import { editCharges, type SentCharge, type StoredCharge } from "./order-edits";

/** The order's charge rules the differences carry: the default rules (issue 252). */
const ORDER_RULES = {
  version: 1,
  day_counting: "periods_24h",
  grace_minutes: 0,
  late_hourly: false,
} as const;

const AT = "2031-01-01T03:00:00.000Z";

const stored = (
  id: string,
  total: number,
  allocated: number,
): StoredCharge => ({
  id,
  total,
  tax_total: Math.round((total * 700) / 10700),
  rate_groups: [
    {
      rate_bp: 700,
      gross: String(total),
      net: String(total - Math.round((total * 700) / 10700)),
      vat: String(Math.round((total * 700) / 10700)),
    },
  ],
  allocated,
  lines: [
    {
      rental_id: "rental-a",
      kind: "period",
      product_id: "scooter",
      product_type: "vehicle",
      period_start: AT,
      period_end: AT,
      quantity: 1,
      amount: total,
      tax_rate_bp: 700,
      tax_profile_id: null,
      tax_profile_name: "VAT",
      tax_inclusive: true,
      tax_amount: Math.round((total * 700) / 10700),
    },
  ],
});

const quote = (total: number): SentCharge => {
  const vat = Math.round((total * 700) / 10700);
  return {
    kind: "booking",
    priced_at: AT,
    total: String(total),
    tax_total: String(vat),
    deposit: "0",
    rate_groups: [
      {
        rate_bp: 700,
        gross: String(total),
        net: String(total - vat),
        vat: String(vat),
      },
    ],
    // The order's rules, as every quote snapshotQuote() makes carries them (issue 264).
    snapshot: { charge_rules: { ...ORDER_RULES } },
    lines: [
      {
        rental: 0,
        kind: "period",
        amount: String(total),
        tax_rate_bp: 700,
        tax_inclusive: true,
        tax_amount: String(vat),
      },
    ],
  };
};

describe("editCharges", () => {
  it("an unpaid charge is replaced by the new quote", () => {
    const sent = editCharges(
      [stored("c1", 100000, 0)],
      quote(150000),
      () => 0,
      AT,
      ORDER_RULES,
    );
    expect(sent.replace).toEqual([{ charge_id: "c1", allocated: "0" }]);
    expect(sent.charges).toEqual([quote(150000)]);
  });

  it("a paid charge is kept and the change charged beside it; a credit when less", () => {
    const more = editCharges(
      [stored("c1", 100000, 100000)],
      quote(150000),
      () => 0,
      AT,
      ORDER_RULES,
    );
    expect(more.charges).toHaveLength(1);
    expect(more.charges[0]).toMatchObject({
      kind: "difference",
      total: "50000",
      deposit: "0",
    });
    expect(more.charges[0].lines.map((l) => [l.kind, l.amount])).toEqual([
      ["period", "150000"],
      ["credit", "-100000"],
    ]);
    const less = editCharges(
      [stored("c1", 100000, 40000)],
      quote(60000),
      () => 0,
      AT,
      ORDER_RULES,
    );
    expect(less.charges[0]).toMatchObject({
      kind: "difference",
      total: "-40000",
    });
    expect(less.replace).toEqual([{ charge_id: "c1", allocated: "40000" }]);
  });

  it("nothing left to charge (every rental cancelled): a credit of the whole paid charge", () => {
    const sent = editCharges([stored("c1", 100000, 100000)], null, () => 0, AT, ORDER_RULES);
    expect(sent.charges.map((c) => c.total)).toEqual(["-100000"]);
  });

  it("nothing changed on a paid charge: no new charge", () => {
    expect(
      editCharges([stored("c1", 100000, 5)], quote(100000), () => 0, AT, ORDER_RULES)
        .charges,
    ).toEqual([]);
  });
});

describe("shareOf: an amount shared over N bikes in whole minor units", () => {
  it("adds up, the first parts taking the remainder, for negative amounts too", () => {
    for (const whole of [0, 1, 7, 100, 101, 102, -101, 99999]) {
      for (const count of [1, 2, 3, 7]) {
        const parts = Array.from({ length: count }, (_, i) =>
          shareOf(BigInt(whole), count, i),
        );
        expect(parts.reduce((a, b) => a + b, BigInt(0))).toBe(BigInt(whole));
        const max = parts.reduce((a, b) => (a > b ? a : b));
        const min = parts.reduce((a, b) => (a < b ? a : b));
        expect(max - min <= BigInt(1)).toBe(true);
      }
    }
    expect([0, 1, 2].map((i) => shareOf(BigInt(100), 3, i))).toEqual([
      BigInt(34),
      BigInt(33),
      BigInt(33),
    ]);
  });
});

/**
 * Issue 128: a kept credit difference (below 0, money on it) re-priced
 * again. Its lines are the quote's lines and the credit lines that took the
 * paid charge back; taking those back again re-charges what they credited,
 * a line above 0, which store_charges() takes only as a non-credit line:
 * `manual`, as revert_return() takes back a credit line (migration
 * 20261208000100).
 */
describe("editCharges: a kept credit difference re-priced again (issue 128)", () => {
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
  /** No VAT: no taxed group, as a shop without VAT stores it. */
  const untaxed = (id: string, total: number, lines: ReturnType<typeof line>[]): StoredCharge => ({
    id,
    total,
    tax_total: 0,
    rate_groups: [],
    allocated: total,
    lines,
  });
  const paid = untaxed("booking-1", 54000, [line("period", 54000)]);
  // The −฿40 difference a ฿100 coupon left: the ฿500 quote less the ฿540 taken back.
  const credit = untaxed("difference-1", -4000, [
    line("period", 50000),
    line("credit", -54000),
  ]);
  const untaxedQuote = (total: number): SentCharge => ({
    ...quote(total),
    tax_total: "0",
    rate_groups: [],
    lines: [{ rental: 0, kind: "period", amount: String(total), tax_rate_bp: null, tax_inclusive: true, tax_amount: "0" }],
  });

  /** What store_charges() checks of a difference's lines (line sum and signs). */
  const storable = (c: SentCharge) => {
    const sum = c.lines.reduce((s, l) => s + BigInt(l.amount as string), BigInt(0));
    expect(sum.toString()).toBe(c.total);
    for (const l of c.lines) {
      if (l.kind === "credit") expect(BigInt(l.amount as string) <= BigInt(0)).toBe(true);
      else expect(BigInt(l.amount as string) >= BigInt(0)).toBe(true);
      expect(["period", "extra", "sale_item", "fee", "manual", "credit"]).toContain(l.kind);
    }
  };

  it("฿540 paid and a −฿40 difference kept; re-priced to ฿800: a ฿300 difference, the old credit re-charged as a manual line", () => {
    const sent = editCharges([paid, credit], untaxedQuote(80000), () => 0, AT, ORDER_RULES);
    expect(sent.replace.map((r) => r.charge_id)).toEqual(["booking-1", "difference-1"]);
    expect(sent.charges).toHaveLength(1);
    const [d] = sent.charges;
    expect(d.kind).toBe("difference");
    expect(d.total).toBe("30000");
    expect(d.rate_groups).toEqual([]);
    expect((d.snapshot as { non_taxable: string }).non_taxable).toBe("30000");
    expect(d.lines.map((l) => [l.kind, l.amount])).toEqual([
      ["period", "80000"],
      ["credit", "-54000"],
      ["credit", "-50000"],
      ["manual", "54000"],
    ]);
    storable(d);
  });

  it("re-priced down again (฿450): a −฿50 credit, every part below 0 but the re-charged line", () => {
    const sent = editCharges([paid, credit], untaxedQuote(45000), () => 0, AT, ORDER_RULES);
    expect(sent.charges.map((c) => c.total)).toEqual(["-5000"]);
    storable(sent.charges[0]);
  });

  it("the same total (฿500): nothing to send", () => {
    expect(editCharges([paid, credit], untaxedQuote(50000), () => 0, AT, ORDER_RULES).charges).toEqual([]);
  });

  it("with VAT (7% included): the kept credit's negative group is taken back too", () => {
    const booking = stored("booking-1", 53500, 53500);
    const [creditSent] = editCharges([booking], quote(42800), () => 0, AT, ORDER_RULES).charges;
    expect(creditSent.total).toBe("-10700");
    const keptCredit: StoredCharge = {
      id: "difference-1",
      total: creditSent.total,
      tax_total: creditSent.tax_total,
      rate_groups: creditSent.rate_groups as StoredCharge["rate_groups"],
      allocated: creditSent.total,
      lines: creditSent.lines.map((l) => ({
        ...line(l.kind as string, Number(l.amount)),
        tax_rate_bp: 700,
        tax_amount: Number(l.tax_amount),
      })),
    };
    const sent = editCharges([booking, keptCredit], quote(64200), () => 0, AT, ORDER_RULES);
    expect(sent.charges.map((c) => [c.total, c.tax_total])).toEqual([["21400", "1400"]]);
    storable(sent.charges[0]);
  });
});
