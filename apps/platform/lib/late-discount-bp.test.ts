/**
 * Issue 241: the Return dialog's late-charge discount words (the percent the
 * preview carries, lateDiscountBp()). Words only: no amount here is computed,
 * sent or saved. Amounts are THB minor units.
 */
import { describe, expect, it } from "vitest";
import { lateDiscountBp } from "./order-change-rules";

const thb = (baht: number) => BigInt(Math.round(baht * 100));
const day = (list: number, season = 0) => ({ list: thb(list), seasonPrice: thb(list + season) });
const ratio = (charged: number, before: number) => ({ priceBeforeDiscount: thb(before), charged: thb(charged) });

describe("lateDiscountBp(): the percent the late-charge words say", () => {
  it("a whole late day, 10% off, no season: says 10% (pin: unchanged)", () => {
    expect(
      lateDiscountBp({ inForce: null, last: ratio(270, 300), day: day(300), floor: null, lineOff: thb(30) }),
    ).toBe(1000);
  });

  it("a whole late day with a change in force: its percent (pin: unchanged)", () => {
    expect(
      lateDiscountBp({
        inForce: { num: BigInt(25), den: BigInt(100) },
        last: null,
        day: day(400),
        floor: null,
        lineOff: thb(100),
      }),
    ).toBe(2500);
  });

  it("a season on the late day (฿300 list, +20%, 10% off): no percent, neither 10% nor 8.33%", () => {
    expect(
      lateDiscountBp({ inForce: null, last: ratio(270, 300), day: day(300, 60), floor: null, lineOff: thb(30) }),
    ).toBeNull();
  });

  it("a season on the late day with a change in force: no percent", () => {
    expect(
      lateDiscountBp({
        inForce: { num: BigInt(1), den: BigInt(10) },
        last: null,
        day: day(300, 60),
        floor: null,
        lineOff: thb(30),
      }),
    ).toBeNull();
  });

  it("a cheaper season (฿300 list, −20%) says no percent either", () => {
    expect(
      lateDiscountBp({ inForce: null, last: ratio(270, 300), day: day(300, -60), floor: null, lineOff: thb(24) }),
    ).toBeNull();
  });

  it("a ratio that takes ฿0 off a ฿4 late charge (0.1%): no words", () => {
    expect(
      lateDiscountBp({
        inForce: { num: BigInt(1), den: BigInt(1000) },
        last: null,
        day: day(300),
        floor: null,
        lineOff: BigInt(0),
      }),
    ).toBeNull();
    expect(
      lateDiscountBp({ inForce: null, last: ratio(299.7, 300), day: day(300), floor: null, lineOff: BigInt(0) }),
    ).toBeNull();
  });

  it("the floor moved the day's price after a manual swap: no percent (pin: unchanged)", () => {
    // ฿300 → ฿200 manual downgrade at 10% off: the floor lifts the day, so
    // the percent would not be what came off.
    const floor = { price: day(300), last: ratio(270, 300) };
    expect(
      lateDiscountBp({ inForce: null, last: ratio(270, 300), day: day(200), floor, lineOff: thb(0.01) }),
    ).toBeNull();
  });
});
