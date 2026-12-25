import type { Facts } from "./provider";
import type {
  Dispute,
  Hold,
  Money,
  Open,
  Payment,
  Refund,
  Standing,
} from "./types";

/**
 * A provider's facts with what is worked out from them, here only. Throws if
 * they have a hole: half an answer about money is none.
 *
 * Copied field by field, as the input is: a provider's code that leaves more
 * in its facts (a customer's email, say) can't pass it on by accident. A new
 * field in types.ts is added here too.
 */
export function standingOf(facts: Facts): Standing {
  mustBeWhole(facts);
  const { ref, reference, account, live, openedAt } = facts;
  const { asked, page, lastRefusal, hold } = facts;
  return {
    ref,
    reference,
    account,
    live,
    openedAt,
    asked: moneyOf(asked),
    page: { address: page.address, closesAt: page.closesAt },
    lastRefusal: lastRefusal && {
      at: lastRefusal.at,
      reason: lastRefusal.reason,
    },
    payments: facts.payments.map(paymentOf),
    open: openOf(facts),
    // `Facts` holds these three together; apart, TypeScript loses that.
    kind: facts.kind,
    state: facts.state,
    hold: hold && holdOf(hold),
  } as Standing;
}

const moneyOf = ({ amount, currency }: Money): Money => ({ amount, currency });

const movedOf = (moved: { amount: number; at: string } | null) =>
  moved && { amount: moved.amount, at: moved.at };

const holdOf = (hold: Hold): Hold => ({
  ...moneyOf(hold),
  ref: hold.ref,
  placedAt: hold.placedAt,
  endsAt: hold.endsAt,
  taken: movedOf(hold.taken),
  letGo: hold.letGo && {
    amount: hold.letGo.amount,
    at: hold.letGo.at,
    why: hold.letGo.why,
  },
});

const paymentOf = (payment: Facts["payments"][number]): Payment => ({
  ...moneyOf(payment),
  ref: payment.ref,
  method: payment.method,
  paidAt: payment.paidAt,
  fromHold: payment.fromHold,
  leftToRefund: leftToRefund(payment),
  refunds: payment.refunds.map(refundOf),
  disputes: payment.disputes.map(disputeOf),
});

const refundOf = (refund: Refund): Refund => ({
  ...moneyOf(refund),
  ref: refund.ref,
  reference: refund.reference,
  state: refund.state,
  askedAt: refund.askedAt,
  doneAt: refund.doneAt,
  why: refund.why,
});

const disputeOf = (dispute: Dispute): Dispute => ({
  ...moneyOf(dispute),
  ref: dispute.ref,
  state: dispute.state,
  openedAt: dispute.openedAt,
  answerBy: dispute.answerBy,
  withdrawn: movedOf(dispute.withdrawn),
  returned: movedOf(dispute.returned),
});

function mustBeWhole({ state, asked, hold, payments }: Facts) {
  const sums: Money[] = [asked, ...(hold ? [hold] : [])];
  for (const payment of payments)
    sums.push(payment, ...payment.refunds, ...payment.disputes);
  if (
    typeof state !== "string" ||
    sums.some((s) => !Number.isSafeInteger(s.amount) || !s.currency)
  )
    throw new TypeError("A provider's facts have a hole");
}

function leftToRefund(payment: Facts["payments"][number]): number {
  // While the bank has the money, or for good, there is nothing to give back.
  if (payment.disputes.some((d) => d.state === "open" || d.state === "lost"))
    return 0;
  const given = payment.refunds
    .filter((r) => r.state !== "failed" && r.state !== "canceled")
    .reduce((sum, r) => sum + r.amount, 0);
  return Math.max(0, payment.amount - given);
}

function openOf(facts: Facts): Open[] {
  const open: Open[] = [];
  if (facts.state === "awaiting_customer")
    open.push({
      what: "customer_to_pay",
      ref: facts.ref,
      until: facts.page.closesAt,
    });
  if (facts.state === "processing")
    open.push({ what: "bank_to_confirm", ref: facts.ref, until: null });
  if (facts.state === "held" && facts.hold)
    open.push({
      what: "hold_to_settle",
      ref: facts.hold.ref,
      until: facts.hold.endsAt,
    });
  for (const { refunds, disputes } of facts.payments) {
    for (const { state, ref } of refunds) {
      if (state === "pending")
        open.push({ what: "refund_on_its_way", ref, until: null });
      if (state === "needs_customer")
        open.push({ what: "refund_needs_customer", ref, until: null });
    }
    for (const { state, ref, answerBy } of disputes) {
      if (state !== "open" && state !== "warning") continue;
      open.push(
        answerBy
          ? { what: "dispute_to_answer", ref, until: answerBy }
          : { what: "dispute_to_be_decided", ref, until: null },
      );
    }
  }
  return open;
}

/** Our own row of the page. */
export type Expected = Money & {
  account: string;
  reference: string;
  live: boolean;
  kind: Standing["kind"];
  /**
   * What **our page asked for**, kept in our own row when it was opened.
   * Never what the order costs by now: that can have changed meanwhile, and
   * the customer paid what the page said.
   */
  amount: number;
};

/** Not the payment our row is about. */
export type NotOurs =
  | "wrong_account"
  | "wrong_reference"
  /** A test payment where money is real, or the other way round. */
  | "wrong_site"
  | "wrong_kind"
  | "wrong_currency";

/**
 * May it be written into our books? Whatever is `wrong` is a red line for a
 * person, in both cases.
 *
 * - `write: true`: it is ours. **What arrived is written, as it arrived**,
 *   also when it is another amount than our page asked for: that money is
 *   there, and books that leave it out are wrong.
 * - `write: false`: it is not ours. Nothing is written.
 */
export type Comparison =
  | { write: true; wrong: "wrong_amount"[] }
  | { write: false; wrong: (NotOurs | "wrong_amount")[] };

export function compare(standing: Standing, expected: Expected): Comparison {
  // What was asked, what was held and every arrival. A part taken from a
  // hold is smaller by nature: its hold is compared instead.
  const sums: Money[] = [
    standing.asked,
    ...(standing.hold ? [standing.hold] : []),
    ...standing.payments.filter((payment) => !payment.fromHold),
  ];
  const currencies: Money[] = [...sums, ...standing.payments];
  const checks: [NotOurs, boolean][] = [
    ["wrong_account", standing.account !== expected.account],
    ["wrong_reference", standing.reference !== expected.reference],
    ["wrong_site", standing.live !== expected.live],
    ["wrong_kind", standing.kind !== expected.kind],
    [
      "wrong_currency",
      currencies.some((s) => s.currency !== expected.currency),
    ],
  ];
  const notOurs = checks.filter(([, is]) => is).map(([name]) => name);
  const amount = sums.some((s) => s.amount !== expected.amount)
    ? (["wrong_amount"] as const)
    : [];
  return notOurs.length > 0
    ? { write: false, wrong: [...notOurs, ...amount] }
    : { write: true, wrong: [...amount] };
}
