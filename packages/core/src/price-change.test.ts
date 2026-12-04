import { describe, expect, it } from "vitest";
import { priceChangeOff } from "./price-change";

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
