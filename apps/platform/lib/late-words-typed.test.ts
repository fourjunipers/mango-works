/**
 * Issue 241 (3), Mark, 15 Dec 2026: the Return dialog's "Includes the
 * booking's discount" line hides while staff's typed late amount differs
 * from the computed one. Display only: the amounts shown and sent are as
 * before. ฿300/day bike, 10% booking discount, a whole day late: ฿270.
 */
import { describe, expect, it } from "vitest";
import { lateDiscountWordsShown, noLateChange } from "./order-change-rules";

const computed = 27000;
const typed = (amount: string, reason = "") => ({ on: true, amount, reason });
const shown = (change: Parameters<typeof lateDiscountWordsShown>[0]["change"]) =>
  lateDiscountWordsShown({ change, currency: "THB", computed });

describe("the late-charge discount words against staff's typed amount", () => {
  it("nothing typed (box off): shown", () => {
    expect(shown(noLateChange)).toBe(true);
  });
  it("box on, field empty: shown", () => {
    expect(shown(typed(""))).toBe(true);
  });
  it("฿270 typed, the computed amount: shown", () => {
    expect(shown(typed("270"))).toBe(true);
  });
  it("฿200 typed: hidden", () => {
    expect(shown(typed("200"))).toBe(false);
  });
  it("฿0 typed with a reason (a waiver): hidden", () => {
    expect(shown(typed("0", "Agreed at the counter"))).toBe(false);
  });
  it("text that is not an amount: shown (nothing typed that can be sent)", () => {
    expect(shown(typed("abc"))).toBe(true);
  });
  it("box off with an amount left in the field: shown", () => {
    expect(shown({ on: false, amount: "200", reason: "" })).toBe(true);
  });
});
