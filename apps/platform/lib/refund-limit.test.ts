import { describe, expect, it } from "vitest";
import { refundOwedAgain, refundStep } from "./refund-limit";

/**
 * Issue 130 (Mark, 15 Dec 2026: warn and allow). A refund above the
 * order's credit is taken off what was paid on charges, so that much is
 * owed again. In minor units; THB ×100.
 */
describe("refundOwedAgain", () => {
  const thb = (baht: number) => baht * 100;

  it("charged ฿1,000, paid ฿1,200, credit ฿200: a ฿300 refund makes ฿100 owed again", () => {
    expect(refundOwedAgain(thb(300), thb(200))).toBe(thb(100));
  });

  it("a refund of the whole credit, or less, makes nothing owed", () => {
    expect(refundOwedAgain(thb(200), thb(200))).toBe(0);
    expect(refundOwedAgain(thb(150), thb(200))).toBe(0);
  });

  it("one minor unit above the credit is one minor unit owed", () => {
    expect(refundOwedAgain(thb(200) + 1, thb(200))).toBe(1);
  });

  it("with no credit, the whole refund is owed again", () => {
    expect(refundOwedAgain(thb(50), 0)).toBe(thb(50));
  });

  it("an amount that is not a positive whole number warns of nothing", () => {
    for (const amount of [0, -1, 1.5, Number.NaN])
      expect(refundOwedAgain(amount, thb(200))).toBe(0);
  });

  it("a currency with no minor unit counts the same (JPY ×1)", () => {
    expect(refundOwedAgain(3000, 2000)).toBe(1000);
  });
});

/**
 * The dialog's two steps (issue 130): a refund that makes money owed again
 * is warned of as it is typed; the first press asks again; only a second
 * press of that same figure sends it.
 */
describe("refundStep", () => {
  it("nothing owed: no warning, the first press sends", () => {
    expect(refundStep(0, null)).toBe("send");
    expect(refundStep(0, 10000)).toBe("send");
  });

  it("owed again and not yet asked: warn, and the press only asks", () => {
    expect(refundStep(10000, null)).toBe("warn");
  });

  it("asked about this very figure: the second press sends it", () => {
    expect(refundStep(10000, 10000)).toBe("confirm");
  });

  it("another figure since it asked (the amount or the credit changed): warn again", () => {
    expect(refundStep(15000, 10000)).toBe("warn");
  });
});
