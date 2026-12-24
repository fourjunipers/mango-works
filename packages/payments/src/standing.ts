import type { Facts } from "./provider";
import type { Money, Open, Payment, Standing } from "./types";

/** A provider's facts with what is worked out from them, here only. */
export function standingOf(facts: Facts): Standing {
  const payments = facts.payments.map((payment) => ({
    ...payment,
    leftToRefund: leftToRefund(payment),
  }));
  // The spread keeps kind, state and hold together; TypeScript loses that.
  return { ...facts, payments, open: openOf(facts) } as Standing;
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

export type Expected = Money & {
  account: string;
  reference: string;
  live: boolean;
  kind: Standing["kind"];
};

export type Mismatch =
  | "wrong_account"
  | "wrong_reference"
  /** A test payment where money is real, or the other way round. */
  | "wrong_site"
  | "wrong_kind"
  | "wrong_amount"
  | "wrong_currency";

/**
 * Is this the payment we asked for? Anything but an empty list: write
 * nothing to the order, and show it to a person. The money may be there all
 * the same.
 */
export function mismatches(standing: Standing, expected: Expected): Mismatch[] {
  // What was asked, what was held and every arrival. A part taken from a
  // hold is smaller by nature: its hold is compared instead.
  const sums: Money[] = [
    standing.asked,
    ...(standing.hold ? [standing.hold] : []),
    ...standing.payments.filter((payment: Payment) => !payment.fromHold),
  ];
  const currencies: Money[] = [...sums, ...standing.payments];
  const wrong: [Mismatch, boolean][] = [
    ["wrong_account", standing.account !== expected.account],
    ["wrong_reference", standing.reference !== expected.reference],
    ["wrong_site", standing.live !== expected.live],
    ["wrong_kind", standing.kind !== expected.kind],
    ["wrong_amount", sums.some((s) => s.amount !== expected.amount)],
    [
      "wrong_currency",
      currencies.some((s) => s.currency !== expected.currency),
    ],
  ];
  return wrong.filter(([, is]) => is).map(([name]) => name);
}
