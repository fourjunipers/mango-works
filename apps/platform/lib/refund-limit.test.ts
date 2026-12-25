import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import th from "../messages/th.json";
import { isKnownRefusal } from "./order-refusals";
import { offeredPayment, refundOwedAgain, refundStep } from "./refund-limit";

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

describe("papers 1.R: a credit that belongs to another payment (refund_other_payment)", () => {
  const payments = [{ id: "monday" }, { id: "tuesday" }];

  it("the payment the database offers is offered in the dialog when it is one of the order's payments", () => {
    expect(
      offeredPayment(
        { ok: false, reason: "refund_other_payment", payment_id: "monday" },
        payments,
      ),
    ).toBe("monday");
  });

  it("nothing is offered for another refusal, for a payment the dialog does not list, or with no payment in the answer", () => {
    expect(
      offeredPayment(
        { ok: false, reason: "refund_credit_first", payment_id: "monday" },
        payments,
      ),
    ).toBeNull();
    expect(
      offeredPayment(
        { ok: false, reason: "refund_other_payment", payment_id: "other" },
        payments,
      ),
    ).toBeNull();
    expect(
      offeredPayment({ ok: false, reason: "refund_other_payment" }, payments),
    ).toBeNull();
  });

  it("the refusal is known, and the question and its words are there in English and Thai, with no em dash", () => {
    expect(isKnownRefusal("refund_other_payment")).toBe(true);
    const words = (m: typeof en) => [
      (m.OrderActions.refusal as Record<string, string>).refund_other_payment,
      (m.OrderActions.money as Record<string, string>).refundOtherPayment,
      (m.OrderActions.money as Record<string, string>).refundOtherYes,
    ];
    expect(words(en)).toEqual([
      "What was paid too much belongs to another payment. Nothing was refunded: open Refund again and choose that payment, or \"Any payment with money paid too much\".",
      "What was paid too much belongs to the payment of {payment}. Refund that one?",
      "Refund that payment",
    ]);
    expect(words(th as typeof en)).toEqual([
      "เงินที่ชำระเกินเป็นของการชำระเงินรายการอื่น ยังไม่มีการคืนเงิน โปรดเปิดการคืนเงินอีกครั้ง แล้วเลือกการชำระรายการนั้น หรือ \"การชำระใดก็ได้ที่มีเงินชำระเกิน\"",
      "เงินที่ชำระเกินเป็นของการชำระเงิน {payment} คืนเงินจากรายการนั้นหรือไม่",
      "คืนเงินจากการชำระรายการนั้น",
    ]);
    // One word for it in the refund window: "paid too much", never "credit".
    for (const [m, credit] of [[en, /credit/i], [th as typeof en, /เครดิต/]] as const)
      for (const text of [
        ...words(m),
        m.OrderActions.money.refundAny,
        m.OrderActions.money.creditNow,
        m.OrderActions.refusal.refund_credit_first,
        m.OrderActions.refusal.credit_refunded,
        m.OrderActions.refusal.credit_changed,
        m.OrderPage.cancel.credit,
        m.Settings.orders.archive.daysHelp,
        ...Object.values(m.Settings.orders.permissions),
      ])
        expect(text).not.toMatch(credit);
    for (const text of [...words(en), ...words(th as typeof en)])
      expect(text).not.toContain("\u2014");
  });
});
