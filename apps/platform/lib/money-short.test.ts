import { describe, expect, it } from "vitest";
import { formatMoneyShort } from "./money";

describe("formatMoneyShort", () => {
  it.each([
    [275000, "THB", "en", "฿2,750"],
    [4907, "THB", "en", "฿49.07"],
    [4950, "THB", "th", "฿49.50"],
    [-75000, "THB", "en", "-฿750"],
    [0, "THB", "en", "฿0"],
    [1200000, "VND", "en", "₫1,200,000"],
    [12500, "KWD", "en", "KWD 12.500"],
  ])("%i %s in %s: %s", (minor, currency, locale, text) => {
    expect(formatMoneyShort(minor, currency, locale).replace(/\u00a0/g, " ")).toBe(text);
  });
});
