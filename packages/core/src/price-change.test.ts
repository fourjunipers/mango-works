import { describe, expect, it } from "vitest";
import { partOfPrice, priceBeforeChange, priceChangeOff, spreadPriceChange } from "./price-change";

const b = (n: number) => BigInt(n);

describe("priceChangeOff", () => {
  it("takes the same ratio off a new price: ฿600 → ฿450 is 150/600, so ฿1,200 loses ฿300", () => {
    const ratio = { num: b(15_000), den: b(60_000) };
    expect(priceChangeOff(b(60_000), ratio)).toBe(b(15_000));
    expect(priceChangeOff(b(120_000), ratio)).toBe(b(30_000));
  });

  it("rounds half up to a whole minor unit, as quote() rounds", () => {
    // A third off 100 is 33.33 → 33; a third off 101 is 33.67 → 34; half of 3 is 1.5 → 2.
    expect(priceChangeOff(b(100), { num: b(1), den: b(3) })).toBe(b(33));
    expect(priceChangeOff(b(101), { num: b(1), den: b(3) })).toBe(b(34));
    expect(priceChangeOff(b(3), { num: b(1), den: b(2) })).toBe(b(2));
  });

  it("nothing off nothing, and a ratio outside 0 to 1 is refused", () => {
    expect(priceChangeOff(b(0), { num: b(1), den: b(4) })).toBe(b(0));
    expect(() => priceChangeOff(b(100), { num: b(5), den: b(4) })).toThrow(
      RangeError,
    );
    expect(() => priceChangeOff(b(100), { num: b(1), den: b(0) })).toThrow(
      RangeError,
    );
  });
});

describe("never a free period (Mark, 4 Dec 2026)", () => {
  it("a ratio that rounds to the whole price leaves one minor unit; a change of all of it takes all", () => {
    // 1 off 1 at 99.99% rounds to 1: capped at 0 off.
    expect(priceChangeOff(b(1), { num: b(9_999), den: b(10_000) })).toBe(b(0));
    expect(priceChangeOff(b(3), { num: b(5), den: b(6) })).toBe(b(2));
    expect(priceChangeOff(b(500), { num: b(1), den: b(1) })).toBe(b(500));
  });
});

describe("spreadPriceChange (decision 1: the same percentage off each month)", () => {
  it("฿22,500 at ฿9,000 / ฿9,000 / ฿4,500 changed to ฿5,000: ฿2,000 / ฿2,000 / ฿1,000 paid", () => {
    const prices = [b(900_000), b(900_000), b(450_000)];
    const offs = spreadPriceChange(prices, b(2_250_000 - 500_000));
    expect(offs.map((o, i) => prices[i] - o)).toEqual([b(200_000), b(200_000), b(100_000)]);
  });

  it("the last month takes the rounding, the total off exact", () => {
    const prices = [b(930_000), b(930_000), b(390_000)];
    const off = b(2_250_000 - 500_000);
    const offs = spreadPriceChange(prices, off);
    expect(offs.reduce((s, o) => s + o, b(0))).toBe(off);
    // 22.22% paid each month, rounded half up: 206,667 / 206,667 / the rest.
    expect(prices.map((p, i) => p - offs[i])).toEqual([b(206_667), b(206_667), b(86_666)]);
  });
});

describe("priceBeforeChange and partOfPrice", () => {
  it("turns a change round: ฿660 after 90/750 was ฿750; all of it can't be turned round", () => {
    expect(priceBeforeChange(b(66_000), { num: b(9_000), den: b(75_000) })).toBe(b(75_000));
    expect(priceBeforeChange(b(0), { num: b(1), den: b(1) })).toBeNull();
  });

  it("one of two pieces, half up; no pieces told: the whole", () => {
    expect(partOfPrice(b(135_001), b(1), b(2))).toBe(b(67_501));
    expect(partOfPrice(b(135_001), b(1), b(0))).toBe(b(135_001));
  });
});

// One-order-page plan, 14.5: a price typed above the list is a change with a
// minus: ฿250 a day typed ฿300 "took off" −50 of 250.
describe("a price above the list", () => {
  const up = { num: b(-15_000), den: b(75_000) };

  it("adds the same ratio to a new price, half up on what is added", () => {
    expect(priceChangeOff(b(75_000), up)).toBe(b(-15_000));
    expect(priceChangeOff(b(50_000), up)).toBe(b(-10_000));
    expect(priceChangeOff(b(101), { num: b(-1), den: b(2) })).toBe(b(-51));
    expect(priceChangeOff(b(100), { num: b(-1), den: b(3) })).toBe(b(-33));
    expect(priceChangeOff(b(0), up)).toBe(b(0));
  });

  it("at most eleven times the price: ten times added, and nothing over it", () => {
    expect(priceChangeOff(b(100), { num: b(-10), den: b(1) })).toBe(b(-1_000));
    expect(() => priceChangeOff(b(100), { num: b(-11), den: b(1) })).toThrow(RangeError);
    expect(() => spreadPriceChange([b(100)], b(-1_001))).toThrow(RangeError);
  });

  it("over months: the same ratio on each, the last takes what rounding leaves", () => {
    const offs = spreadPriceChange([b(100_000), b(100_000), b(33_333)], b(-50_000));
    expect(offs).toEqual([b(-21_429), b(-21_429), b(-7_142)]);
    expect(offs.reduce((x, y) => x + y, b(0))).toBe(b(-50_000));
  });

  it("turned round: ฿900 was ฿750", () => {
    expect(priceBeforeChange(b(90_000), up)).toBe(b(75_000));
  });
});
