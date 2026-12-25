/**
 * The refund window: which payment and which way of giving back it starts
 * with, and how the two follow each other. The bank's terminal gives back
 * only a payment it took, and that payment has to be named.
 */
import { describe, expect, it } from "vitest";
import {
  choosePayment,
  chooseWay,
  refundablePayments,
  refundNeedsPayment,
  refundStart,
  type RefundablePayment,
} from "./refund-way";

const pay = (
  id: string,
  method: RefundablePayment["method"],
  left: number,
  day = 1,
): RefundablePayment => ({
  id,
  method,
  left,
  amount: 360_000,
  receivedAt: `2026-12-0${day}T03:00:00Z`,
});
const card = pay("card", "terminal", 360_000, 2);
const cash = pay("cash", "cash", 360_000, 1);

describe("refundStart", () => {
  it("a card payment suggests the card again, on that payment", () => {
    expect(refundStart([card], 50_000)).toEqual({ paymentId: "card", method: "terminal" });
  });
  it("the latest payment with that much left decides", () => {
    expect(refundStart([card, cash], 50_000)).toEqual({ paymentId: "card", method: "terminal" });
    expect(refundStart([card, pay("late", "transfer", 360_000, 3)], 50_000)).toEqual({ paymentId: "", method: "cash" });
    expect(refundStart([card, pay("late", "transfer", 10_000, 3)], 50_000)).toEqual({ paymentId: "card", method: "terminal" });
    expect(refundStart([cash, pay("spent", "terminal", 0, 3)], 50_000)).toEqual({ paymentId: "", method: "cash" });
  });
  it("no card payment, no credit or none with that much left: as before, cash and any payment", () => {
    for (const [list, credit] of [[[cash], 50_000], [[], 50_000], [[card], 0], [[card], 360_001]] as const)
      expect(refundStart(list, credit)).toEqual({ paymentId: "", method: "cash" });
  });
  it("a payment a provider confirmed is not the terminal's", () => {
    expect(refundStart([pay("online", "card", 360_000)], 50_000)).toEqual({ paymentId: "", method: "cash" });
  });
});

describe("the payment and the way follow each other", () => {
  const list = [cash, card];
  it("a card payment chosen: by card", () => {
    expect(choosePayment("card", "cash", list)).toEqual({ paymentId: "card", method: "terminal" });
  });
  it("another payment chosen while the card was: cash; another way stays", () => {
    expect(choosePayment("cash", "terminal", list)).toEqual({ paymentId: "cash", method: "cash" });
    expect(choosePayment("cash", "transfer", list)).toEqual({ paymentId: "cash", method: "transfer" });
  });
  it("the card chosen: the one card payment is named; of two, staff name it", () => {
    expect(chooseWay("terminal", "", list)).toEqual({ paymentId: "card", method: "terminal" });
    expect(chooseWay("terminal", "cash", list)).toEqual({ paymentId: "card", method: "terminal" });
    const two = [...list, pay("card2", "terminal", 1, 3)];
    expect(chooseWay("terminal", "cash", two)).toEqual({ paymentId: "", method: "terminal" });
    expect(chooseWay("terminal", "card2", two)).toEqual({ paymentId: "card2", method: "terminal" });
  });
  it("cash back for a card payment stays possible", () => {
    expect(chooseWay("cash", "card", list)).toEqual({ paymentId: "card", method: "cash" });
  });
  it("by card with no payment named can't be sent", () => {
    expect(refundNeedsPayment("terminal", "")).toBe(true);
    expect(refundNeedsPayment("terminal", "card")).toBe(false);
    expect(refundNeedsPayment("cash", "")).toBe(false);
  });
});

describe("refundablePayments", () => {
  it("each payment with what its refunds have left; no other row", () => {
    const row = (id: string, kind: string, amount: number, of: string | null = null) => ({
      id,
      kind,
      amount,
      method: "terminal" as const,
      deposit_source_id: null,
      refunds_payment_id: of,
      received_at: "2026-12-01T03:00:00Z",
    });
    expect(
      refundablePayments([
        row("a", "payment", 1000),
        row("r1", "refund", 300, "a"),
        row("r2", "refund", 200, "a"),
        row("b", "payment", 400),
        row("d", "deposit_in", 900),
      ]),
    ).toEqual([
      { id: "a", method: "terminal", amount: 1000, left: 500, receivedAt: "2026-12-01T03:00:00Z" },
      { id: "b", method: "terminal", amount: 400, left: 400, receivedAt: "2026-12-01T03:00:00Z" },
    ]);
  });
});
