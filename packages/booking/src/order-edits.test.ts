/**
 * What an order edit sends (./order-edits.ts): unpaid charges replaced,
 * paid ones kept with a difference beside them; and a line of N bikes
 * billed per bike (./charges.ts, §14 stage 5).
 */
import { describe, expect, it } from "vitest";
import { shareOf } from "./charges";
import { editCharges, type SentCharge, type StoredCharge } from "./order-edits";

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
    snapshot: {},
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
    );
    expect(less.charges[0]).toMatchObject({
      kind: "difference",
      total: "-40000",
    });
    expect(less.replace).toEqual([{ charge_id: "c1", allocated: "40000" }]);
  });

  it("nothing left to charge (every rental cancelled): a credit of the whole paid charge", () => {
    const sent = editCharges([stored("c1", 100000, 100000)], null, () => 0, AT);
    expect(sent.charges.map((c) => c.total)).toEqual(["-100000"]);
  });

  it("nothing changed on a paid charge: no new charge", () => {
    expect(
      editCharges([stored("c1", 100000, 5)], quote(100000), () => 0, AT)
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
