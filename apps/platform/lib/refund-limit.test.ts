import { describe, expect, it } from "vitest";
import en from "../messages/en.json";
import th from "../messages/th.json";
import { isKnownRefusal } from "./order-refusals";
import {
  checkRefund,
  offeredPayment,
  refundPressOf,
  refundStays,
  refundSumOf,
  whatChanged,
  type RefundSum,
  type RefundTyped,
} from "./refund-limit";
import type { RefundablePayment } from "./refund-way";

/** The refund window (one-order-page plan, section 18), by its rows of 18.3. */
const pay = (
  id: string,
  method: RefundablePayment["method"],
  baht: number,
  left = baht,
): RefundablePayment => ({
  id,
  method,
  amount: baht * 100,
  left: left * 100,
  receivedAt: "2026-12-22T03:00:00Z",
});
const sum = (more: Partial<RefundSum> = {}): RefundSum => ({
  total: 75_000,
  credit: 0,
  open: 0,
  payments: [pay("cash", "cash", 750)],
  ...more,
});
const typed = (amount: string, more: Partial<RefundTyped> = {}): RefundTyped => ({
  amount,
  paymentId: "",
  method: "cash",
  note: "",
  ...more,
});
const check = (t: RefundTyped, s: RefundSum, cap?: number) => checkRefund(t, s, "THB", cap);

describe("what the window says and sends (18.3)", () => {
  it("row 1: ฿750 paid, ฿200 typed: the order then costs ฿550; all of it lowers the order", () => {
    const c = check(typed("200"), sum());
    expect(c.lines).toEqual([{ key: "costs", then: 55_000, now: 75_000 }]);
    expect(c).toMatchObject({ amount: 20_000, lowers: 20_000, atMost: 75_000, ready: true });
  });

  it("row 2: ฿100 paid too much, ฿300 typed: that goes first, ฿200 lowers the order", () => {
    const c = check(typed("300"), sum({ credit: 10_000, payments: [pay("cash", "cash", 850)] }));
    expect(c.lines).toEqual([
      { key: "creditFirst", amount: 10_000 },
      { key: "costs", then: 55_000, now: 75_000 },
    ]);
    expect(c).toMatchObject({ lowers: 20_000, atMost: 85_000, ready: true });
  });

  it("rows 3 and 8: up to what was paid too much nothing is lowered", () => {
    const s = sum({ credit: 9_000, payments: [pay("cash", "cash", 840)] });
    for (const amount of ["90", "50"])
      expect(check(typed(amount), s)).toMatchObject({
        lowers: 0,
        lines: [{ key: "creditNow", amount: 9_000 }],
        ready: true,
      });
    expect(check(typed("90.01"), s).lowers).toBe(1);
  });

  it("row 4: ฿300 of ฿750 paid: what is to pay stays", () => {
    const c = check(typed("200"), sum({ open: 45_000, payments: [pay("cash", "cash", 300)] }));
    expect(c.lines).toEqual([
      { key: "costs", then: 55_000, now: 75_000 },
      { key: "stays", amount: 45_000 },
    ]);
    expect(c.atMost).toBe(30_000);
  });

  it("row 5: more than at most: no other line, and it can't be sent", () => {
    expect(check(typed("800"), sum())).toMatchObject({ tooMuch: true, atMost: 75_000, lines: [], ready: false });
    expect(check(typed("750"), sum())).toMatchObject({ tooMuch: false, ready: true });
  });

  it("row 6: two payments in cash: at most both together", () => {
    const s = sum({ payments: [pay("a", "cash", 300), pay("b", "cash", 450)] });
    expect(check(typed("500"), s)).toMatchObject({ atMost: 75_000, ready: true });
  });

  const kept = sum({
    total: 225_000,
    payments: [pay("cash", "cash", 750), pay("dep", "deposit", 1500)],
  });
  it("row 7: a kept deposit counts only when it is chosen", () => {
    expect(check(typed("200"), kept)).toMatchObject({ atMost: 75_000, ready: true });
    expect(check(typed("751"), kept).tooMuch).toBe(true);
  });

  it("row 7a: the deposit chosen: at most both, and the split is said", () => {
    const c = check(typed("1700", { paymentId: "dep" }), kept);
    expect(c.atMost).toBe(225_000);
    expect(c.lines).toEqual([
      { key: "costs", then: 55_000, now: 225_000 },
      { key: "split", deposit: 150_000, rental: 20_000 },
    ]);
    expect(check(typed("1500", { paymentId: "dep" }), kept).lines).toHaveLength(1);
  });

  it("the split is said only where it is sure: what is paid too much may lie on either", () => {
    const s = { ...kept, credit: 10_000 };
    const split = (amount: string) =>
      check(typed(amount, { paymentId: "dep" }), s).lines.filter((l) => l.key === "split");
    expect(split("1550")).toEqual([]);
    expect(split("1700")).toEqual([{ key: "split", deposit: 150_000, rental: 20_000 }]);
  });

  it("money paid too much may lie on a deposit not chosen: it counts, up to what is left there", () => {
    expect(check(typed("1"), { ...kept, credit: 10_000 }).atMost).toBe(85_000);
    const spent = { ...kept, credit: 10_000, payments: [pay("cash", "cash", 750), pay("dep", "deposit", 1500, 40)] };
    expect(check(typed("1"), spent).atMost).toBe(79_000);
  });

  it("row 7b: by card: at most what that payment has left; without one named nothing is sent", () => {
    const s = sum({ payments: [pay("cash", "cash", 750), pay("card", "terminal", 500, 300)] });
    const by = (paymentId: string, amount: string) =>
      check(typed(amount, { method: "terminal", paymentId }), s);
    expect(by("card", "200")).toMatchObject({ atMost: 30_000, ready: true });
    expect(by("card", "301").tooMuch).toBe(true);
    expect(by("", "200")).toMatchObject({ tooMuch: false, ready: false });
  });

  it("the database's own limit wins over the window's", () => {
    expect(check(typed("700"), sum(), 60_000)).toMatchObject({ atMost: 60_000, tooMuch: true });
    expect(check(typed("700"), sum(), 90_000)).toMatchObject({ atMost: 75_000, ready: true });
  });

  it("nothing typed, or no amount: what was paid too much is said, nothing can be sent", () => {
    const s = sum({ credit: 9_000 });
    expect(check(typed(""), s)).toMatchObject({ bad: false, ready: false, lines: [{ key: "creditNow", amount: 9_000 }] });
    expect(check(typed(""), sum()).lines).toEqual([]);
    for (const amount of ["0", "-5", "abc", "1.234"])
      expect(check(typed(amount), s)).toMatchObject({ bad: true, ready: false });
  });

  it("a currency with no minor unit counts the same (JPY)", () => {
    const s = sum({ total: 3000, credit: 500, payments: [{ ...pay("c", "cash", 0), amount: 3500, left: 3500 }] });
    expect(checkRefund(typed("1500"), s, "JPY")).toMatchObject({ amount: 1500, lowers: 1000 });
  });
});

describe("one press (rows 9, 9a and 10)", () => {
  let n = 0;
  const key = () => `key-${++n}`;
  const press = (t: RefundTyped, s: RefundSum, last: ReturnType<typeof refundPressOf> = null) =>
    refundPressOf(check(t, s), s, last, key);

  it("sends the numbers it showed", () => {
    const s = sum({ credit: 10_000, payments: [pay("cash", "cash", 850)] });
    expect(press(typed("300", { note: "  late  " }), s)).toEqual({
      amount: 30_000,
      method: "cash",
      note: "late",
      paymentId: null,
      lowers: 20_000,
      total: 75_000,
      credit: 10_000,
      idempotencyKey: expect.stringMatching(/^key-/),
    });
  });

  it("the very same press is the very same request; anything changed has a new key", () => {
    const s = sum({ payments: [pay("cash", "cash", 750), pay("card", "terminal", 750)] });
    const first = press(typed("200"), s);
    expect(press(typed("200.00"), s, first)).toBe(first);
    for (const [t, now] of [
      [typed("201"), s],
      [typed("200", { method: "transfer" }), s],
      [typed("200", { note: "x" }), s],
      [typed("200", { paymentId: "card" }), s],
      [typed("200"), { ...s, total: 55_000 }],
      [typed("200"), { ...s, credit: 1 }],
    ] as const)
      expect(press(t, now, first)?.idempotencyKey).not.toBe(first?.idempotencyKey);
  });

  it("nothing is made of what can't be sent", () => {
    expect(press(typed("800"), sum())).toBeNull();
    expect(press(typed(""), sum())).toBeNull();
  });

  it("the window keeps its form where another press can help; the page says the rest", () => {
    for (const reason of ["credit_changed", "refund_exceeds_payment", "terminal_credit_elsewhere", "refund_other_payment", "refund_credit_first", "invalid_payment", "open_changed", "charge_rules_changed", "try_again"])
      expect(refundStays(reason)).toBe(true);
    for (const reason of ["not_allowed", "order_archived", "not_found", "key_reused", "no_answer", "server_error"])
      expect(refundStays(reason)).toBe(false);
  });
});

describe("what changed, after credit_changed", () => {
  const was = { total: 75_000, credit: 10_000 };
  const answer = (more: object) => ({ ok: false as const, reason: "credit_changed", ...more });
  it("the order costs something else: that, also when the credit changed too", () => {
    const cost = { key: "changedCost", was: 75_000, now: 55_000 };
    expect(whatChanged(was, answer({ total: 55_000, credit: 10_000 }))).toEqual(cost);
    expect(whatChanged(was, answer({ total: 55_000, credit: 0 }))).toEqual(cost);
  });
  it("only what is paid too much changed: that number, 0 too", () => {
    expect(whatChanged(was, answer({ total: 75_000, credit: 0 }))).toEqual({ key: "changedCredit", was: 10_000, now: 0 });
  });
  it("no numbers, the same numbers or another refusal: nothing to name", () => {
    expect(whatChanged(was, answer({}))).toBeNull();
    expect(whatChanged(was, answer(was))).toBeNull();
    expect(whatChanged(was, { ok: false, reason: "try_again", total: 1, credit: 1 })).toBeNull();
  });
});

it("the order's numbers as the function counts them: cost, paid too much, still to pay", () => {
  const order = { totals: { total: 75_000 }, payments: { credit: 0, balance: 45_000 } };
  expect(refundSumOf(order, [])).toEqual({ total: 75_000, credit: 0, open: 45_000, payments: [] });
  expect(refundSumOf({ ...order, payments: { credit: 9_000, balance: -9_000 } }, []).open).toBe(0);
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
      "What was paid too much belongs to another payment. Nothing was refunded: choose \"Automatically\".",
      "What was paid too much belongs to the payment of {payment}. Refund that one?",
      "Refund that payment",
    ]);
    expect(words(th as typeof en)).toEqual([
      "เงินที่ชำระเกินเป็นของการชำระเงินรายการอื่น ยังไม่มีการคืนเงิน โปรดเลือก \"อัตโนมัติ\"",
      "เงินที่ชำระเกินเป็นของการชำระเงิน {payment} คืนเงินจากรายการนั้นหรือไม่",
      "คืนเงินจากการชำระรายการนั้น",
    ]);
    // One word for it in the refund window: "paid too much", never "credit".
    for (const [m, credit] of [[en, /credit/i], [th as typeof en, /เครดิต/]] as const)
      for (const text of [
        ...words(m),
        m.OrderActions.money.creditFirst,
        m.OrderActions.refusal.terminal_credit_elsewhere,
        m.OrderActions.money.creditNow,
        m.OrderActions.refusal.refund_credit_first,
        m.OrderActions.refusal.credit_refunded,
        m.OrderActions.refusal.credit_changed,
        m.OrderPage.cancel.credit,
        m.Settings.orders.archive.daysHelp,
        ...Object.values(m.Settings.orders.permissions),
      ])
        expect(text.replace(/\{\w+\}/g, "")).not.toMatch(credit);
    for (const text of [...words(en), ...words(th as typeof en)])
      expect(text).not.toContain("\u2014");
  });
});
