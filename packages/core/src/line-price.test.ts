/** The price a line shows and the price typed at the pencil (one-order-page.md, part F). */
import { describe, expect, it } from "vitest";
import type { QuotedLine } from "./quote";
import type { PriceBasis } from "./rental-price";
import { eachNow, lineUnitOf, listEach, totalFor, typedChange, type LineUnit } from "./line-price";

const big = BigInt;
const quoted = (amount: number, basis: PriceBasis, chargedQuantity = 1) =>
  ({ unit: { amount: big(amount), basis }, chargedQuantity }) as Pick<QuotedLine, "unit" | "chargedQuantity">;
const unit = (amount: number, basis: PriceBasis, qty = 1, before = amount * qty) => {
  const u = lineUnitOf(quoted(amount, basis, qty), big(before));
  if (!u) throw new Error("no unit");
  return u;
};
const months = (over: object = {}) =>
  ({
    kind: "months",
    days: 65,
    months: 2,
    monthly: big(600_000),
    leftoverDays: 5,
    longStayDay: big(20_000),
    longStayFromMonthly: true,
    leftoverCapped: false,
    underOneMonth: false,
    ...over,
  }) as PriceBasis;

describe("what a line's price is for", () => {
  it("days, hours, weeks, months, a fixed price", () => {
    expect(unit(75_000, { kind: "list", days: 3 })).toMatchObject({ per: "day", count: 3, qty: 1, extraDays: 0 });
    expect(unit(20_000, { kind: "hours", hours: 4, hourly: big(5_000), capped: false })).toMatchObject({ per: "hour", count: 4 });
    // The hours cost more than the day: the day's price was taken.
    expect(unit(25_000, { kind: "hours", hours: 9, hourly: big(5_000), capped: true })).toMatchObject({ per: "day", count: 1 });
    expect(unit(50_000, { kind: "hours", hours: 20, hourly: big(5_000), capped: true, capDays: 2 })).toMatchObject({ per: "day", count: 2 });
    expect(unit(280_000, { kind: "periods", period: "week", count: 2 })).toMatchObject({ per: "week", count: 2 });
    expect(unit(1_300_000, months())).toMatchObject({ per: "month", count: 2, extraDays: 5 });
    expect(unit(600_000, months({ months: 0, leftoverDays: 31, underOneMonth: true }))).toMatchObject({ per: "month", count: 1, extraDays: 0 });
    expect(unit(50_000, { kind: "fixed" }, 2)).toMatchObject({ per: "rental", count: 1, qty: 2 });
  });
  it("free, all included with the vehicle, or nothing left to lower: no price to change", () => {
    expect(lineUnitOf(quoted(0, { kind: "free" }), big(0))).toBeNull();
    expect(lineUnitOf(quoted(5_000, { kind: "list", days: 1 }, 0), big(0))).toBeNull();
    expect(lineUnitOf(quoted(5_000, { kind: "list", days: 1 }), big(0))).toBeNull();
  });
});

describe("the total worked out from the price typed", () => {
  it("days × pieces × the price", () => {
    expect(totalFor(22_000, unit(75_000, { kind: "list", days: 3 }))).toBe(66_000);
    expect(totalFor(4_000, unit(15_000, { kind: "list", days: 3 }, 2))).toBe(24_000);
  });
  it("a month and some days: the days go down by the same part", () => {
    const u = unit(1_300_000, months());
    expect(eachNow(u)).toBe(600_000);
    // ฿5,400 instead of ฿6,000 is 10% off: ฿13,000 becomes ฿11,700.
    expect(totalFor(540_000, u)).toBe(1_170_000);
  });
  it("฿700 for 3 days: shown as ฿233.33, and that typed again changes nothing", () => {
    const u = unit(70_000, { kind: "list", days: 3 });
    expect(eachNow(u)).toBe(23_333);
    expect(typedChange(23_333, u)).toBe("same");
    // ฿233 a day is ฿699, a satang more or less is never lost on the way.
    expect(totalFor(23_300, u)).toBe(69_900);
  });
  it("a whole currency (yen): no fractions", () => {
    const u = unit(1_000, { kind: "list", days: 3 });
    expect(eachNow(u)).toBe(333);
    expect(totalFor(300, u)).toBe(900);
  });
  it("very large amounts stay exact", () => {
    const u = unit(9_000_000_000_000, months({ monthly: big(6_000_000_000_000) }));
    expect(totalFor(3_000_000_000_001, u)).toBe(4_500_000_000_002);
  });
});

describe("what was typed", () => {
  // ฿250 a day on the list, 10% off for a returning customer: ฿225 now.
  const u: LineUnit = unit(75_000, { kind: "list", days: 3 }, 1, 67_500);
  it("lower or higher: a change; the price now: none; more than eleven times it: refused", () => {
    expect(eachNow(u)).toBe(22_500);
    expect(listEach(u)).toBe(25_000);
    expect(typedChange(22_000, u)).toBe("lower");
    expect(typedChange(0, u)).toBe("lower");
    expect(typedChange(22_500, u)).toBe("same");
    expect(typedChange(22_501, u)).toBe("higher");
    expect(typedChange(25_000, u)).toBe("higher");
    expect(typedChange(247_500, u)).toBe("higher");
    expect(typedChange(247_501, u)).toBe("tooMuch");
  });
  it("one below what is shown is always below the line's total, one above it above", () => {
    for (const [amount, days] of [[70_000, 3], [100_001, 7], [99_999, 30], [1_000, 3]] as const) {
      const x = unit(amount, { kind: "list", days });
      expect(totalFor(eachNow(x) - 1, x)).toBeLessThan(x.before);
      expect(totalFor(eachNow(x) + 1, x)).toBeGreaterThan(x.before);
    }
  });
});
