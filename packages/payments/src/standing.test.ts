import { describe, expect, it } from "vitest";
import type { Facts } from "./provider";
import { mismatches, standingOf } from "./standing";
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

describe("is it the payment we asked for?", () => {
  const expected = {
    account: "acct_a",
    reference: "row-1",
    live: true,
    kind: "payment",
    amount: 105000,
    currency: "THB",
  } as const;
  const standing = standingOf(paid());

  it("yes", () => expect(mismatches(standing, expected)).toEqual([]));

  it.each([
    ["another shop's", { account: "acct_b" }, "wrong_account"],
    ["another row's", { reference: "row-2" }, "wrong_reference"],
    ["a test payment on the real site", { live: false }, "wrong_site"],
    ["a hold", { kind: "hold" }, "wrong_kind"],
    ["another amount", { amount: 104999 }, "wrong_amount"],
    ["another currency", { currency: "JPY" }, "wrong_currency"],
  ] as const)("%s", (_, over, problem) => {
    expect(mismatches(standing, { ...expected, ...over })).toEqual([problem]);
  });

  it.each([
    [{ amount: 104999 }, "wrong_amount"],
    [{ currency: "USD" }, "wrong_currency"],
  ])("asked rightly, but the money differs: %j", (over, problem) => {
    const facts = paid();
    Object.assign(facts.payments[0], over);
    expect(mismatches(standingOf(facts), expected)).toEqual([problem]);
  });

  it("a hold over another amount", () => {
    const facts = hold();
    facts.hold!.amount = 1;
    expect(
      mismatches(standingOf(facts), { ...expected, kind: "hold" }),
    ).toEqual(["wrong_amount"]);
  });

  it("a part taken from the hold is no other amount", () => {
    const facts = hold({ state: "taken" });
    facts.payments = [{ ...paid().payments[0], amount: 29000, fromHold: true }];
    expect(
      mismatches(standingOf(facts), { ...expected, kind: "hold" }),
    ).toEqual([]);
  });
});
