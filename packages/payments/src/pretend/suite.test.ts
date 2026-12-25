import { providerSuite, type Bench } from "../../tests/provider-suite";
import type { Abilities } from "../types";
import { newPretendWorld } from "./index";

const START = "2027-01-10T04:00:00.000Z";

const bench = (abilities: Partial<Abilities>) => async (): Promise<Bench> => {
  const world = newPretendWorld({ now: START, answerWithinMs: 20, abilities });
  const mine = { provider: "pretend", account: "acct_a" } as const;
  return {
    payments: world.paymentsFor(mine),
    other: world.paymentsFor({ provider: "pretend", account: "acct_b" }),
    now: world.clock.now,
    patience: 0,
    acts: {
      pays: async (page, method) => world.customer.pays(page, { method }),
      paysAllTheSame: async (page, method) =>
        world.customer.pays(page, { method, allTheSame: true }),
      isRefused: async (page, reason) => world.customer.isRefused(page, reason),
      paysSlowly: async (page, method) =>
        world.customer.paysSlowly(page, method),
      bankConfirms: async (page) => world.bank.confirms(page),
      bankRefuses: async (page) => world.bank.refuses(page),
      minutesPass: async (minutes) => world.clock.minutesPass(minutes),
      holdRunsOut: async () => world.clock.minutesPass(7 * 24 * 60),
      dashboardRefund: async (payment, amount) =>
        void world.dashboard.refund(payment, amount),
      balanceIsEmpty: async () => world.bank.balance(mine.account, "empty"),
      refundNeedsCustomer: async (refund) =>
        world.bank.refund(refund, "needs_customer"),
      refundIsDone: async (refund) => world.bank.refund(refund, "done"),
      refundFails: async (refund) =>
        world.bank.refund(refund, "failed", "bank_refused"),
      customerDisputes: async (payment) => void world.bank.dispute(payment),
      disputeIsWon: async (dispute) => world.bank.disputeEnds(dispute, "won"),
      disputeIsLost: async (dispute) => world.bank.disputeEnds(dispute, "lost"),
      lineIsCut: async (call, when) =>
        world.faults.next(
          call,
          when === "before" ? "line_cut_before" : "line_cut_after",
        ),
      answerIsUnreadable: async (call) => world.faults.next(call, "unreadable"),
      otherSoftwareIsPaid: async () =>
        world.otherSoftware.isPaid(mine.account, {
          amount: 99900,
          currency: "THB",
        }),
      messages: async () => world.messages.arrived(),
    },
  };
};

providerSuite("the pretend provider", bench({}));

// An account whose refunds are made in the Dashboard only.
providerSuite("the pretend provider, no refunds", bench({ refund: false }), {
  refundByCall: "this key may not refund",
});
