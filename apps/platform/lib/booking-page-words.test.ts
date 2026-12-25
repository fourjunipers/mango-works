import { describe, expect, it } from "vitest";
import { dayWords, halfHours, near, pageMoney, pageTime } from "./booking-page-words";

describe("the booking page's days, times and money", () => {
  it("money without empty decimals, exact at any size", () => {
    expect(pageMoney("130000", "THB", "en")).toBe("฿1,300");
    expect(pageMoney("130050", "THB", "en")).toBe("฿1,300.50");
    expect(pageMoney("5", "THB", "en")).toBe("฿0.05");
    expect(pageMoney("1200000", "VND", "en")).toBe("₫1,200,000");
    expect(pageMoney("130000", "THB", "th")).toBe("฿1,300");
  });
  it("the shop's clock, in both languages", () => {
    expect(dayWords("2027-01-14", "en")).toMatch(/^Thu,? 14 Jan$/);
    expect(pageTime("2027-01-14T10:00", "en")).toMatch(/14 Jan, 10:00$/);
    expect(pageTime("2027-01-14T10:00", "th")).toMatch(/14 ม\.ค\., 10:00$/);
  });
  it("half hours between two times, and the nearest open one", () => {
    expect(halfHours({ first: "09:30", last: "11:00" })).toEqual(["09:30", "10:00", "10:30", "11:00"]);
    expect(near("08:00", { first: "09:00", last: "18:00" })).toBe("09:00");
    expect(near("19:00", { first: "09:00", last: "18:00" })).toBe("18:00");
    expect(near("10:00", { first: "09:00", last: "18:00" })).toBe("10:00");
  });
});
