import { describe, expect, it, vi } from "vitest";
import { formatAmount, formatDate, formatRate, formatTime } from "./format";

describe("money, by our own code", () => {
  it.each([
    [150000, 2, "1,500.00"],
    [0, 2, "0.00"],
    [5, 2, "0.05"],
    [123456789, 2, "1,234,567.89"],
    // Yen have no decimals.
    [3300, 0, "3,300"],
    [300, 0, "300"],
    [1234567, 3, "1,234.567"],
  ])("%d with %d decimals", (minor, exponent, text) => {
    expect(formatAmount(minor, exponent)).toBe(text);
  });
  it.each([-1, 1.5, Number.NaN, 2 ** 53])("refuses %d", (minor) => {
    expect(() => formatAmount(minor, 2)).toThrow(RangeError);
  });
});

describe("dates, by our own code", () => {
  it("Thai: the Buddhist year and the English date beside it", () => {
    expect(formatDate("2026-12-24", "th")).toBe(
      "24 ธันวาคม 2569 (24 Dec 2026)",
    );
    expect(formatDate("2027-01-01", "th")).toBe("1 มกราคม 2570 (1 Jan 2027)");
    expect(formatDate("2026-12-31", "en")).toBe("31 December 2026");
  });
  it("a time is printed as it was written, in no zone", () => {
    expect(formatTime("2026-12-24T09:05", "th")).toBe("24 ธ.ค. 2569 09:05");
    expect(formatTime("2026-12-24T23:58", "en")).toBe("24 Dec 2026 23:58");
  });
  it.each(["2026-13-01", "2026-02-30", "24/12/2026", "2026-12-24T10:00Z", ""])(
    "refuses %s",
    (d) => {
      expect(() => formatDate(d, "th")).toThrow(RangeError);
    },
  );
  it("asks none of Node's language tables", () => {
    const date = vi.spyOn(Intl, "DateTimeFormat");
    const number = vi.spyOn(Intl, "NumberFormat");
    formatDate("2026-12-24", "th");
    formatTime("2026-12-24T09:05", "th");
    formatAmount(150000, 2);
    expect(date).not.toHaveBeenCalled();
    expect(number).not.toHaveBeenCalled();
    vi.restoreAllMocks();
  });
});

describe("rates", () => {
  it.each([
    [700, "7%"],
    [0, "0%"],
    [1000, "10%"],
    [750, "7.5%"],
    [825, "8.25%"],
  ])("%d", (bp, text) => expect(formatRate(bp)).toBe(text));
});
