import { describe, expect, it } from "vitest";
import { askOf, shareAmount } from "./link-shown";

const offer = { currency: "THB", open: 117_000, total: 130_000, paid: 13_000 };
const choice = (more: object) => ({ part: "open" as const, percent: "", amount: "", ...more });

describe("what is chosen in the window", () => {
  it("everything open, or nothing when nothing is", () => {
    expect(askOf(choice({}), offer)).toEqual({ ask: { part: "open" }, amount: 117_000 });
    expect(askOf(choice({}), { ...offer, open: 0 })).toBeNull();
  });
  it("a percentage of the order in whole baht, less what is paid, never more than is open", () => {
    expect(askOf(choice({ part: "share", percent: "50" }), offer)).toEqual({
      ask: { part: "share", share_bp: 5000 }, amount: 52_000,
    });
    expect(askOf(choice({ part: "share", percent: "12,5" }), offer)?.ask).toEqual({ part: "share", share_bp: 1250 });
    expect(shareAmount({ currency: "THB", open: 130_050, total: 130_050, paid: 0 }, 10_000)).toBe(130_050);
    expect(shareAmount({ currency: "JPY", open: 1555, total: 1555, paid: 0 }, 1000)).toBe(156);
  });
  it.each(["", "0", "10", "101", "-5", "5.555", "abc"])("percent %j: nothing to ask for", (percent) => {
    expect(askOf(choice({ part: "share", percent }), offer)).toBeNull();
  });
  it("an amount up to what is open, in the order's currency", () => {
    expect(askOf(choice({ part: "amount", amount: "1,170" }), offer)?.amount).toBe(117_000);
    for (const amount of ["1170.01", "0", "", "-1", "1.234"])
      expect(askOf(choice({ part: "amount", amount }), offer), amount).toBeNull();
  });
});
