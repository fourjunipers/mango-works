/**
 * Issue 220 (Mark, 14 Dec 2026, decision 3): an early return whose old
 * product's seasons can't be priced is never refused. It falls back to
 * today's list-only split (no season), and only the code
 * `early_return_season_unpriced` is logged: never a message or an error
 * object. A swap whose old bike can't be priced keeps refusing
 * (cant_be_priced), as before.
 *
 * The old ฿300-a-day bike booked for 3 days with +20% on day 3 alone
 * (charged ฿960), returned after day 2. Amounts are THB minor units.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { earlyReturn, type OpenPeriod } from "@mango/core/rental-period";
import { EARLY_RETURN_SEASON_UNPRICED, earlyReturnSeasons } from "./order-change-rules";

const thb = (baht: number) => BigInt(baht * 100);
const bkk = (date: string, time = "10:00") => new Date(`${date}T${time}:00+07:00`);

const period: OpenPeriod = {
  rentalStart: bkk("2027-03-01"),
  start: bkk("2027-03-01"),
  end: bkk("2027-03-04"),
  at: bkk("2027-03-02", "15:00"),
  timeZone: "Asia/Bangkok",
  pricing: { method: "per_period", amount: thb(300), period: "day" },
  priceBeforeDiscount: thb(960),
  charged: thb(960),
};

afterEach(() => vi.restoreAllMocks());

describe("issue 220: an early return's seasons", () => {
  it("priced: the credit is split by each day's real price, ฿960 × 360 ÷ 960 = ฿360, nothing logged", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const seasons = earlyReturnSeasons({ period: thb(60), left: thb(60) });
    expect(earlyReturn(period, "credit", seasons).unusedCharged).toBe(thb(360));
    expect(warn).not.toHaveBeenCalled();
  });

  it("can't be priced: not refused, today's list-only credit ฿960 × 300 ÷ 900 = ฿320, and only the code logged", () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const seasons = earlyReturnSeasons(null);
    expect(seasons).toEqual({ period: BigInt(0), left: BigInt(0) });
    expect(earlyReturn(period, "credit", seasons).unusedCharged).toBe(thb(320));
    expect(EARLY_RETURN_SEASON_UNPRICED).toBe("early_return_season_unpriced");
    expect(warn.mock.calls).toEqual([["early_return_season_unpriced"]]);
    expect(error).not.toHaveBeenCalled();
  });
});
