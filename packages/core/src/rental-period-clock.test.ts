import { describe, expect, it } from "vitest";
import { earlyReturn, swapAmounts, type OpenPeriod } from "./rental-period";
import type { Pricing } from "./rental-price";

/**
 * Issue 234 part 2, rule R-B (Mark, 15 Dec 2026): Swap and Return early
 * are priced at the clock, so their figures move when a day boundary falls
 * between the preview (P) and Confirm. Where the boundary falls is this
 * file's: under calendar days it is midnight at the place; under 24-hour
 * periods (the default) it is the pickup's time of day, and midnight moves
 * nothing. These are pins of the pricing itself (they were right before
 * R-B too); the app's tests pin that Confirm saves P's figure.
 * Amounts in satang.
 */

const BANGKOK = "Asia/Bangkok";
const bkk = (date: string, time: string) => new Date(`${date}T${time}+07:00`);
const day = (baht: number): Pricing => ({ method: "per_period", amount: BigInt(baht * 100), period: "day" });
const NO_SEASON = { period: 0n, left: 0n };

/** Ten days at ฿300, ฿3,000 charged, picked up at 10:00 on 1 December. */
const tenDays = (at: Date, dayCounting: "calendar_days" | "periods_24h"): OpenPeriod => ({
  rentalStart: bkk("2026-12-01", "10:00:00"),
  start: bkk("2026-12-01", "10:00:00"),
  end: dayCounting === "calendar_days" ? bkk("2026-12-10", "18:00:00") : bkk("2026-12-11", "10:00:00"),
  at,
  timeZone: BANGKOK,
  rules: { dayCounting },
  pricing: day(300),
  priceBeforeDiscount: 300000n,
  charged: 300000n,
});

describe("R-B's examples, priced by the real rules", () => {
  it("return early, calendar days: ฿1,800 at 23:57:30 on day 4, ฿1,500 at 00:00:30 on day 5; a day earlier ฿2,100 and ฿1,800", () => {
    const credit = (date: string, time: string) =>
      earlyReturn(tenDays(bkk(date, time), "calendar_days"), "credit", NO_SEASON).unusedCharged;
    expect(credit("2026-12-04", "23:57:30")).toBe(180000n);
    expect(credit("2026-12-05", "00:00:30")).toBe(150000n);
    expect(credit("2026-12-03", "23:57:30")).toBe(210000n);
    expect(credit("2026-12-04", "00:00:30")).toBe(180000n);
  });

  it("return early, 24-hour periods: midnight moves nothing; the pickup's time of day (10:00) does", () => {
    const credit = (date: string, time: string) =>
      earlyReturn(tenDays(bkk(date, time), "periods_24h"), "credit", NO_SEASON).unusedCharged;
    expect(credit("2026-12-04", "23:57:30")).toBe(180000n);
    expect(credit("2026-12-05", "00:00:30")).toBe(180000n);
    expect(credit("2026-12-05", "09:57:30")).toBe(180000n);
    expect(credit("2026-12-05", "10:00:30")).toBe(150000n);
  });

  it("swap ฿300 → ฿500, three days on calendar days, Remainder: ฿400 extra (total ฿1,300) before midnight on day 1, ฿200 (total ฿1,100) after", () => {
    const swap = (date: string, time: string) =>
      swapAmounts(
        {
          rentalStart: bkk("2026-12-01", "10:00:00"),
          start: bkk("2026-12-01", "10:00:00"),
          end: bkk("2026-12-03", "18:00:00"),
          at: bkk(date, time),
          timeZone: BANGKOK,
          rules: { dayCounting: "calendar_days" },
          pricing: day(300),
          priceBeforeDiscount: 90000n,
          charged: 90000n,
        },
        day(500),
        { old: 0n, new: 0n, oldPeriod: 0n },
      ).remainder.fullPrice.extra;
    expect(swap("2026-12-01", "23:57:30")).toBe(40000n);
    expect(swap("2026-12-02", "00:00:30")).toBe(20000n);
  });
});
