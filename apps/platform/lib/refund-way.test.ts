/**
 * The refund window: which payment and which way of giving back it starts
 * with, and how the two follow each other. The bank's terminal gives back
 * only a payment it took, and that payment has to be named.
 */
import { describe, expect, it } from "vitest";
import {
  choosePayment,
  chooseWay,
  mayRefundByCard,
  refundablePayments,
  refundNeedsPayment,
  refundRows,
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
  it("another payment chosen: the way stays, Credit card too; staff change it themselves", () => {
    expect(choosePayment("cash", "terminal", list)).toEqual({ paymentId: "cash", method: "terminal" });
    expect(choosePayment("cash", "transfer", list)).toEqual({ paymentId: "cash", method: "transfer" });
  });
  it("the card chosen: the one card payment is named; of two, staff name it", () => {
    expect(chooseWay("terminal", "", list)).toEqual({ paymentId: "card", method: "terminal" });
    expect(chooseWay("terminal", "cash", list)).toEqual({ paymentId: "card", method: "terminal" });
    const two = [...list, pay("card2", "terminal", 1, 3)];
    expect(chooseWay("terminal", "cash", two)).toEqual({ paymentId: "", method: "terminal" });
    expect(chooseWay("terminal", "card2", two)).toEqual({ paymentId: "card2", method: "terminal" });
  });
  it("the card left again: Automatically, so nobody is asked about a payment they didn't choose", () => {
    expect(chooseWay("cash", "card", list)).toEqual({ paymentId: "", method: "cash" });
  });
  it("another payment stays chosen when the way changes", () => {
    const deposit = pay("deposit", "deposit", 1);
    expect(chooseWay("transfer", "deposit", [deposit, card])).toEqual({ paymentId: "deposit", method: "transfer" });
  });
  it("by card with no payment named can't be sent", () => {
    expect(refundNeedsPayment("terminal", "", list)).toBe(true);
    expect(refundNeedsPayment("terminal", "cash", list)).toBe(true);
    expect(refundNeedsPayment("terminal", "card", list)).toBe(false);
    expect(refundNeedsPayment("cash", "", list)).toBe(false);
  });
  it("a card payment with nothing left is no way to refund by card", () => {
    const spent = pay("spent", "terminal", 0);
    expect(mayRefundByCard([cash, spent])).toBe(false);
    expect(mayRefundByCard(list)).toBe(true);
    expect(chooseWay("terminal", "", [spent, card])).toEqual({ paymentId: "card", method: "terminal" });
    expect(refundNeedsPayment("terminal", "spent", [spent, card])).toBe(true);
  });
});

describe("the rows of \"Refund of\" (18.2)", () => {
  const deposit = pay("deposit", "deposit", 150_000);
  const rows = (list: RefundablePayment[], method: "cash" | "terminal" = "cash", paymentId = "") =>
    refundRows(list, { paymentId, method });
  it("ordinary payments are no choice: no list at all", () => {
    expect(rows([cash, pay("cash2", "transfer", 1)])).toBeNull();
    expect(rows([pay("spent", "terminal", 0), pay("gone", "deposit", 0)])).toBeNull();
  });
  it("Automatically, each card payment and each kept deposit with money left", () => {
    expect(rows([cash, card, deposit])).toEqual({ automatically: true, payments: [card, deposit] });
  });
  it("by card: only the card payments, no Automatically", () => {
    expect(rows([cash, card, deposit], "terminal", "card")).toEqual({ automatically: false, payments: [card] });
  });
  it("a payment the database named is a row while it is chosen", () => {
    expect(rows([cash, card], "cash", "cash")).toEqual({ automatically: true, payments: [cash, card] });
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
