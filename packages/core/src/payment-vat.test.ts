import { describe, expect, it } from "vitest";
import { paymentVat, splitOverGroups, vatOfGross } from "./payment-vat";

const VAT_7 = 700;
const n = (value: number) => BigInt(value);
/** Baht to satang. */
const thb = (baht: number) => BigInt(Math.round(baht * 100));

describe("paymentVat: VAT once on each payment's total, per rate group, half up (decision 27)", () => {
  it("฿3,000 at 7% included is ฿196.26 of VAT and ฿2,803.74 net (the accountant's figures)", () => {
    expect(
      paymentVat({
        amount: thb(3000),
        allocations: [{ rateGroups: [{ rateBp: VAT_7, gross: thb(3000) }] }],
      }),
    ).toEqual([
      {
        rateBp: VAT_7,
        gross: thb(3000),
        net: thb(2803.74),
        vat: thb(196.26),
      },
    ]);
  });

  it("the ฿300 that settles a ฿1,800 charge after ฿1,500 of credit carries ฿19.63 of VAT", () => {
    const [group] = paymentVat({
      amount: thb(300),
      allocations: [{ rateGroups: [{ rateBp: VAT_7, gross: thb(300) }] }],
    });
    expect(group.vat).toBe(thb(19.63));
    // Across both invoices: the VAT on the ฿3,300 paid in all.
    expect(thb(196.26) + group.vat).toBe(thb(215.89));
  });

  it("one payment covering three month charges gives one VAT figure, not the sum of three", () => {
    const month = { rateGroups: [{ rateBp: VAT_7, gross: thb(3000) }] };
    const [group] = paymentVat({
      amount: thb(9000),
      allocations: [month, month, month],
    });
    // ฿9,000 × 7 ÷ 107 = ฿588.785: half up to ฿588.79. Three times ฿196.26
    // would be ฿588.78.
    expect(group.vat).toBe(thb(588.79));
    expect(group.vat).not.toBe(thb(196.26) * n(3));
    expect(group.net + group.vat).toBe(thb(9000));
  });

  it("rounds half up, to the smallest unit of the currency", () => {
    // At 100%: half of the gross. 105 → 52.5 → 53 (half even would say 52,
    // rounding down 52).
    expect(vatOfGross(n(105), 10000)).toBe(n(53));
    expect(vatOfGross(n(107), 10000)).toBe(n(54));
    expect(vatOfGross(n(104), 10000)).toBe(n(52));
    // VND has no decimals: ₫1,000,000 at 10% is ₫90,909.09 → ₫90,909.
    expect(vatOfGross(n(1_000_000), 1000)).toBe(n(90_909));
    // USD cents: $100.00 at 8.87% is $8.1473 → $8.15.
    expect(vatOfGross(n(10_000), 887)).toBe(n(815));
  });

  it("is the same formula whether the shop's prices include VAT or add it: a payment is a gross amount", () => {
    // On top: ฿1,000 net + ฿70 VAT is a ฿1,070 charge. Paid in full, the
    // invoice says ฿70.
    const [group] = paymentVat({
      amount: thb(1070),
      allocations: [{ rateGroups: [{ rateBp: VAT_7, gross: thb(1070) }] }],
    });
    expect(group).toMatchObject({ vat: thb(70), net: thb(1000) });
  });

  it("keeps each rate apart, with what is not taxable last and untaxed", () => {
    expect(
      paymentVat({
        amount: n(1000),
        allocations: [
          {
            rateGroups: [
              { rateBp: null, gross: n(200) },
              { rateBp: 1000, gross: n(330) },
            ],
          },
          { rateGroups: [{ rateBp: 700, gross: n(470) }] },
        ],
      }),
    ).toEqual([
      { rateBp: 700, gross: n(470), net: n(439), vat: n(31) },
      { rateBp: 1000, gross: n(330), net: n(300), vat: n(30) },
      { rateBp: null, gross: n(200), net: n(200), vat: n(0) },
    ]);
  });

  it("taxes money on no charge at the rate it is given, with the rest of that rate", () => {
    expect(
      paymentVat({
        amount: n(1070),
        allocations: [{ rateGroups: [{ rateBp: 700, gross: n(535) }] }],
        unplacedRateBp: 700,
      }),
    ).toEqual([{ rateBp: 700, gross: n(1070), net: n(1000), vat: n(70) }]);
    // No default rate: the rest is not taxed.
    expect(
      paymentVat({ amount: n(500), allocations: [], unplacedRateBp: null }),
    ).toEqual([{ rateBp: null, gross: n(500), net: n(500), vat: n(0) }]);
  });

  it("a refund's group is rounded on its size, so it reverses what was charged", () => {
    expect(vatOfGross(-thb(3000), VAT_7)).toBe(-thb(196.26));
    expect(vatOfGross(n(0), VAT_7)).toBe(n(0));
  });

  it("a negative tie rounds away from 0, as its positive twin does: −105 at 100% is −53", () => {
    // 52.5 either way. Half up on the size: 53, so −53 (not −52).
    expect(vatOfGross(n(105), 10000)).toBe(n(53));
    expect(vatOfGross(n(-105), 10000)).toBe(n(-53));
    expect(vatOfGross(n(-107), 10000)).toBe(n(-54));
    // Not a tie: the nearer whole unit.
    expect(vatOfGross(n(-104), 10000)).toBe(n(-52));
    expect(
      paymentVat({
        amount: n(0),
        allocations: [
          {
            rateGroups: [
              { rateBp: 10000, gross: n(-105) },
              { rateBp: 700, gross: n(105) },
            ],
          },
        ],
      }),
    ).toEqual([
      { rateBp: 700, gross: n(105), net: n(98), vat: n(7) },
      { rateBp: 10000, gross: n(-105), net: n(-52), vat: n(-53) },
    ]);
  });

  it("refuses allocations that add up to more than the payment, and a rate that is not one", () => {
    expect(() =>
      paymentVat({
        amount: n(100),
        allocations: [{ rateGroups: [{ rateBp: 700, gross: n(101) }] }],
      }),
    ).toThrow(RangeError);
    expect(() => vatOfGross(n(100), 10001)).toThrow(RangeError);
    expect(() => vatOfGross(n(100), 7.5)).toThrow(RangeError);
  });
});

describe("splitOverGroups: what a charge's rate groups receive from a payment", () => {
  const open = [
    { rateBp: 700, gross: n(1000) },
    { rateBp: 1000, gross: n(500) },
    { rateBp: null, gross: n(100) },
  ];

  it("shares a part payment in proportion, adding up to the amount exactly", () => {
    const parts = splitOverGroups(n(100), open);
    // 62.5, 31.25, 6.25: rounded down, and the one unit left goes to the
    // largest remainder.
    expect(parts).toEqual([
      { rateBp: 700, gross: n(63) },
      { rateBp: 1000, gross: n(31) },
      { rateBp: null, gross: n(6) },
    ]);
    expect(parts.reduce((sum, part) => sum + part.gross, n(0))).toBe(n(100));
  });

  it("gives the unit left over to the earlier group on a tie", () => {
    expect(
      splitOverGroups(n(1), [
        { rateBp: 700, gross: n(5) },
        { rateBp: 1000, gross: n(5) },
      ]),
    ).toEqual([{ rateBp: 700, gross: n(1) }]);
  });

  it("the payment that settles the charge takes each group's rest exactly", () => {
    expect(splitOverGroups(n(1600), open)).toEqual(open);
  });

  it("never gives a group more than it has open", () => {
    for (let amount = 0; amount <= 1600; amount += 7) {
      const parts = splitOverGroups(n(amount), open);
      for (const part of parts) {
        const group = open.find((o) => o.rateBp === part.rateBp)!;
        expect(part.gross <= group.gross, `${amount}`).toBe(true);
      }
      expect(parts.reduce((sum, part) => sum + part.gross, n(0))).toBe(
        n(amount),
      );
    }
  });

  it("a negative group takes no share of a part payment, and is taken with the rest by the payment that settles the charge", () => {
    const mixed = [
      { rateBp: 700, gross: n(900) },
      { rateBp: 1000, gross: n(-100) },
      { rateBp: null, gross: n(200) },
    ];
    // 1,000 is open in all (900 − 100 + 200).
    expect(splitOverGroups(n(110), mixed)).toEqual([
      { rateBp: 700, gross: n(90) },
      { rateBp: null, gross: n(20) },
    ]);
    expect(splitOverGroups(n(1000), mixed)).toEqual(mixed);
    expect(() => splitOverGroups(n(1001), mixed)).toThrow(RangeError);
  });

  it("refuses more than is open, and a negative amount", () => {
    expect(() => splitOverGroups(n(1601), open)).toThrow(RangeError);
    expect(() => splitOverGroups(n(-1), open)).toThrow(RangeError);
  });
});
