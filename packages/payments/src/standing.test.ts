import { describe, expect, it } from "vitest";
import type { Facts } from "./provider";
import { compare, standingOf } from "./standing";
import type { Dispute, Refund } from "./types";

const at = "2027-01-10T04:00:00.000Z";
const later = "2027-01-17T04:00:00.000Z";

const base = {
  ref: "page_1",
  reference: "row-1",
  account: "acct_a",
  live: true,
  asked: { amount: 105000, currency: "THB" },
  openedAt: at,
  page: { address: null, closesAt: later },
  lastRefusal: null,
};
const refund = (over: Partial<Refund>): Refund => ({
  ref: "re_1",
  reference: null,
  amount: 40000,
  currency: "THB",
  state: "done",
  askedAt: at,
  doneAt: at,
  why: null,
  ...over,
});
const dispute = (over: Partial<Dispute>): Dispute => ({
  ref: "dp_1",
  amount: 105000,
  currency: "THB",
  state: "open",
  openedAt: at,
  answerBy: later,
  withdrawn: { amount: 105000, at },
  returned: null,
  ...over,
});
const paid = (refunds: Refund[] = [], disputes: Dispute[] = []): Facts => ({
  ...base,
  asked: { ...base.asked },
  kind: "payment",
  state: "paid",
  hold: null,
  payments: [
    {
      ref: "pay_1",
      amount: 105000,
      currency: "THB",
      method: "card",
      paidAt: at,
      fromHold: false,
      refunds,
      disputes,
    },
  ],
});
const hold = (over: Partial<Facts> = {}): Facts =>
  ({
    ...base,
    kind: "hold",
    state: "held",
    payments: [],
    hold: {
      ref: "hold_1",
      amount: 105000,
      currency: "THB",
      placedAt: at,
      endsAt: later,
      taken: null,
      letGo: null,
    },
    ...over,
  }) as Facts;

describe("what is left to refund", () => {
  it.each([
    ["nothing given back", [], [], 105000],
    ["a part done", [refund({})], [], 65000],
    ["a part on its way", [refund({ state: "pending" })], [], 65000],
    [
      "waiting for the customer",
      [refund({ state: "needs_customer" })],
      [],
      65000,
    ],
    ["failed: it is ours again", [refund({ state: "failed" })], [], 105000],
    ["canceled", [refund({ state: "canceled" })], [], 105000],
    ["a chargeback open", [], [dispute({})], 0],
    ["a chargeback lost", [], [dispute({ state: "lost" })], 0],
    ["a chargeback won", [], [dispute({ state: "won" })], 105000],
    ["only a warning", [], [dispute({ state: "warning" })], 105000],
  ] as const)("%s", (_, refunds, disputes, left) => {
    const { payments } = standingOf(paid([...refunds], [...disputes]));
    expect(payments[0].leftToRefund).toBe(left);
  });
});

it("what a provider leaves in its facts goes no further", () => {
  const email = "anna@example.com";
  const spoil = <T extends object>(o: T): T => ({ ...o, email });
  const money = { amount: 1000, at };
  const spoilt = (facts: Facts): Facts =>
    spoil({
      ...facts,
      asked: spoil(facts.asked),
      page: spoil(facts.page),
      lastRefusal: spoil({ at, reason: "declined" as const }),
      hold: facts.hold && {
        ...spoil(facts.hold),
        taken: spoil(money),
        letGo: spoil({ ...money, why: "rest" as const }),
      },
      payments: paid(
        [spoil(refund({}))],
        [spoil(dispute({ withdrawn: spoil(money), returned: spoil(money) }))],
      ).payments.map(spoil),
    } as Facts);
  for (const facts of [paid(), hold()]) {
    const given = spoilt(facts);
    // Every level holds it, so this test can fail.
    expect(JSON.stringify(given).split(email).length - 1).toBe(
      facts.hold ? 12 : 9,
    );
    const standing = standingOf(given);
    expect(JSON.stringify(standing)).not.toContain(email);
    // And nothing of ours got lost on the way.
    const { open, ...rest } = standing;
    expect(open).toBeDefined();
    expect(
      JSON.parse(
        JSON.stringify(given, (k, v) => (k === "email" ? undefined : v)),
      ),
    ).toEqual({
      ...rest,
      payments: rest.payments.map(({ leftToRefund, ...payment }) => {
        expect(leftToRefund).toBeTypeOf("number");
        return payment;
      }),
    });
  }
});

describe("what is still open", () => {
  it.each([
    ["paid", paid(), []],
    [
      "waiting for the customer",
      { ...paid(), state: "awaiting_customer", payments: [] } as Facts,
      [{ what: "customer_to_pay", ref: "page_1", until: later }],
    ],
    [
      "at the bank",
      { ...paid(), state: "processing", payments: [] } as Facts,
      [{ what: "bank_to_confirm", ref: "page_1", until: null }],
    ],
    ["held", hold(), [{ what: "hold_to_settle", ref: "hold_1", until: later }]],
    ["let go", hold({ state: "let_go" }), []],
    ["ran out", hold({ state: "ran_out" }), []],
    [
      "a refund on its way",
      paid([refund({ state: "pending" })]),
      [{ what: "refund_on_its_way", ref: "re_1", until: null }],
    ],
    [
      "a refund that waits for the customer",
      paid([refund({ state: "needs_customer" })]),
      [{ what: "refund_needs_customer", ref: "re_1", until: null }],
    ],
    ["a refund done", paid([refund({})]), []],
    [
      "a chargeback to answer",
      paid([], [dispute({})]),
      [{ what: "dispute_to_answer", ref: "dp_1", until: later }],
    ],
    [
      "a chargeback answered",
      paid([], [dispute({ answerBy: null })]),
      [{ what: "dispute_to_be_decided", ref: "dp_1", until: null }],
    ],
    ["a chargeback lost", paid([], [dispute({ state: "lost" })]), []],
  ] as const)("%s", (_, facts, open) => {
    expect(standingOf(facts as Facts).open).toEqual(open);
  });
});

describe("is it the payment we asked for, and is it written?", () => {
  /** Our own row: `amount` is what our page asked for. */
  const row = {
    account: "acct_a",
    reference: "row-1",
    live: true,
    kind: "payment",
    amount: 105000,
    currency: "THB",
  } as const;
  const standing = standingOf(paid());

  it("yes: written, nothing wrong", () =>
    expect(compare(standing, row)).toEqual({ write: true, wrong: [] }));

  it.each([
    ["another shop's", { account: "acct_b" }, "wrong_account"],
    ["another row's", { reference: "row-2" }, "wrong_reference"],
    ["a test payment on the real site", { live: false }, "wrong_site"],
    ["a hold", { kind: "hold" }, "wrong_kind"],
    ["another currency", { currency: "JPY" }, "wrong_currency"],
  ] as const)("not ours, nothing is written: %s", (_, over, wrong) => {
    expect(compare(standing, { ...row, ...over })).toEqual({
      write: false,
      wrong: [wrong],
    });
  });

  it("asked rightly, but paid in another currency: not written", () => {
    const facts = paid();
    facts.payments[0].currency = "USD";
    expect(compare(standingOf(facts), row)).toEqual({
      write: false,
      wrong: ["wrong_currency"],
    });
  });

  it("not ours, and another amount besides: both told, nothing written", () => {
    expect(compare(standing, { ...row, account: "acct_b", amount: 1 })).toEqual(
      { write: false, wrong: ["wrong_account", "wrong_amount"] },
    );
  });

  describe("the page asked 130 baht", () => {
    const page = { ...row, amount: 13000 };
    const arrived = (...amounts: number[]) => {
      const facts = paid();
      facts.asked.amount = 13000;
      facts.payments = amounts.map((amount, i) => ({
        ...facts.payments[0],
        ref: `pay_${i}`,
        amount,
      }));
      return standingOf(facts);
    };

    it("130 arrives, though the order's 10% is 156 by now: nothing wrong", () => {
      expect(compare(arrived(13000), page)).toEqual({
        write: true,
        wrong: [],
      });
    });

    it.each([
      ["100 arrives", [10000]],
      ["200 arrives", [20000]],
      ["130, and then 100", [13000, 10000]],
    ])("%s: written, with a red line", (_, amounts) => {
      expect(compare(arrived(...amounts), page)).toEqual({
        write: true,
        wrong: ["wrong_amount"],
      });
    });

    it("130 arrives twice: no other amount", () => {
      expect(compare(arrived(13000, 13000), page).wrong).toEqual([]);
    });
  });

  it("a hold over another amount: written, with a red line", () => {
    const facts = hold();
    facts.hold!.amount = 1;
    expect(compare(standingOf(facts), { ...row, kind: "hold" })).toEqual({
      write: true,
      wrong: ["wrong_amount"],
    });
  });

  it("a part taken from the hold is no other amount", () => {
    const facts = hold({ state: "taken" });
    facts.payments = [{ ...paid().payments[0], amount: 29000, fromHold: true }];
    expect(compare(standingOf(facts), { ...row, kind: "hold" })).toEqual({
      write: true,
      wrong: [],
    });
  });
});
