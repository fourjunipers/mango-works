/** Reserve of a draft: at once while the price is the one on the page, else asked (one-order-page.md, O13). */
import { describe, expect, it, vi } from "vitest";
import { reserveAtOnce } from "./reserve-at-once";

const seen = { deposit: 200000, lines: [] };
const page = { total: 75000, seen };
const priced = (over: object = {}) => ({
  ok: true as const,
  total: 75000,
  was: 75000,
  couponOff: false,
  pricedAs: "draft" as const,
  seen,
  ...over,
});
const refusal = (reason: string) => ({ ok: false as const, refusal: { ok: false as const, reason } });

describe("reserveAtOnce", () => {
  it("the same price: reserved, with the very figures the server priced", async () => {
    const reserve = vi.fn(async () => ({ ok: true as const }));
    expect(await reserveAtOnce(page, async () => priced(), reserve)).toEqual({ ok: true });
    expect(reserve).toHaveBeenCalledExactlyOnceWith("draft", {
      total: 75000,
      was: 75000,
      couponOff: false,
      seen,
    });
  });

  it("the same total with another deposit, or two bikes that moved against each other: asked, and nothing is sent", async () => {
    const reserve = vi.fn();
    const bike = (rentalId: string, amount: number) => ({ rentalId, productId: null, name: rentalId, at: 0, tax: 700, amount });
    const shown = { total: 75000, seen: { deposit: 200000, lines: [bike("a", 40000), bike("b", 35000)] } };
    for (const now of [
      { ...shown.seen, deposit: 300000 },
      { ...shown.seen, lines: [bike("a", 45000), bike("b", 30000)] },
    ])
      expect(await reserveAtOnce(shown, async () => priced({ seen: now }), reserve)).toEqual({ ok: true, ask: true });
    expect(reserve).not.toHaveBeenCalled();
  });

  it("another price, a coupon that comes off, or a page older than the draft: asked, and nothing is sent", async () => {
    const reserve = vi.fn();
    for (const [shown, over] of [
      [75000, { total: 80000 }],
      [75000, { couponOff: true }],
      // Somebody saved the draft at 800 since this page was read.
      [75000, { total: 80000, was: 80000 }],
    ] as const)
      expect(await reserveAtOnce({ total: shown, seen }, async () => priced(over), reserve)).toEqual({
        ok: true,
        ask: true,
      });
    expect(reserve).not.toHaveBeenCalled();
  });

  it("the price changes between the two: asked, not refused", async () => {
    for (const reason of ["total_changed", "status_changed"])
      expect(await reserveAtOnce(page, async () => priced(), async () => refusal(reason))).toEqual({
        ok: true,
        ask: true,
      });
  });

  it("any other refusal is said as it is, also the first one's", async () => {
    const no = refusal("customer_needed");
    expect(await reserveAtOnce(page, async () => priced(), async () => no)).toBe(no);
    const reserve = vi.fn();
    expect(await reserveAtOnce(page, async () => no, reserve)).toBe(no);
    expect(reserve).not.toHaveBeenCalled();
  });
});
