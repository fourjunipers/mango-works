import { describe, expect, it } from "vitest";
import { changePercent, reportMoney } from "./report-format";

describe("reportMoney", () => {
  it.each([
    [107000, "THB", "en", "฿1,070.00"],
    [107000, "THB", "th", "฿1,070.00"],
    [-30000, "THB", "en", "−฿300.00"],
    [0, "THB", "en", "฿0.00"],
    [5, "THB", "en", "฿0.05"],
    [-5, "THB", "en", "−฿0.05"],
    [1200, "JPY", "en", "¥1,200"],
    [1234567890123, "THB", "en", "฿12,345,678,901.23"],
  ])("%d %s in %s is %s", (minor, currency, locale, text) => {
    expect(reportMoney(minor, currency, locale)).toBe(text);
  });
  it("is never a figure when there is none", () => {
    for (const none of [undefined, null, NaN, 1.5])
      expect(() => reportMoney(none as never, "THB", "en")).toThrow();
  });
});

describe("changePercent", () => {
  it.each([
    [5000, 10000, "+50%"],
    [-2500, 10000, "−25%"],
    [0, 10000, "0%"],
    [3333, 10000, "+33.3%"],
  ])("a change of %d on %d is %s", (change, before, text) => {
    expect(changePercent(change, before, "en")).toBe(text);
  });
  it("is not said when it would round to 0% and is not 0", () => {
    expect(changePercent(1, 30000, "en")).toBeNull();
  });
  it("is not said when there was nothing before, or less", () => {
    expect(changePercent(5000, 0, "en")).toBeNull();
    expect(changePercent(5000, -100, "en")).toBeNull();
  });
});
