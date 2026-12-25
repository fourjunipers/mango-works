import { stripePayments } from "../../src/stripe";
import type { StripeSettings } from "../../src/stripe/key";
import type { Bench, MovingCall } from "../provider-suite";
import { newStandIn } from "./stand-in";

export const START = "2027-01-10T04:00:00.000Z";

const CALLS: Record<MovingCall, string> = {
  openPage: "POST /v1/checkout/sessions",
  takeFromHold: "POST /v1/payment_intents/:id/capture",
  letGoHold: "POST /v1/payment_intents/:id/cancel",
  refund: "POST /v1/refunds",
};

const READ = "GET /v1/checkout/sessions/:id";

/** Two accounts at the stand-in, each with its own key and secret. */
export function standInBench(answerWithinMs = 500) {
  const stripe = newStandIn({ now: START });
  const at = (account: string) => {
    // Put together at run time: no text here looks like a key.
    const settings: StripeSettings = {
      account,
      key: ["rk", "test", account].join("_"),
      live: false,
      messageSecrets: [`secret of ${account}`],
    };
    return {
      settings,
      account: stripe.addAccount(settings.key, settings.messageSecrets[0]),
      payments: stripePayments(settings, {
        fetch: stripe.fetch,
        now: stripe.clock.now,
        answerWithinMs,
      }),
    };
  };
  const mine = at("acct_a");
  const other = at("acct_b");
  const { customer, bank, dashboard, clock } = stripe;
  const bench: Bench = {
    payments: mine.payments,
    other: other.payments,
    now: clock.now,
    patience: 0,
    acts: {
      pays: async (page, method) => customer.pays(page, method),
      paysAllTheSame: async (page, method) => customer.pays(page, method, true),
      isRefused: async (page, reason) => customer.isRefused(page, reason),
      paysSlowly: async (page, method) => customer.paysSlowly(page, method),
      bankConfirms: async (page) => bank.says(page, true),
      bankRefuses: async (page) => bank.says(page, false),
      minutesPass: async (minutes) => clock.pass(minutes * 60_000),
      holdRunsOut: async () => clock.pass(7 * 24 * 60 * 60_000),
      dashboardRefund: async (payment, amount) =>
        void dashboard.refund(payment, amount),
      balanceIsEmpty: async () => void (mine.account.balanceIsEmpty = true),
      refundNeedsCustomer: async (refund) =>
        bank.refundIs(refund, "requires_action"),
      refundIsDone: async (refund) => bank.refundIs(refund, "succeeded"),
      refundFails: async (refund) =>
        bank.refundIs(refund, "failed", "lost_or_stolen_card"),
      customerDisputes: async (payment) => void bank.customerDisputes(payment),
      disputeIsWon: async (dispute) => bank.disputeIs(dispute, "won"),
      disputeIsLost: async (dispute) => bank.disputeIs(dispute, "lost"),
      lineIsCut: async (call, when) =>
        stripe.faults.next(CALLS[call], `cut_${when}`),
      // It acts; then what it says of the page makes no sense, twice.
      answerIsUnreadable: async (call) => {
        const spoil = (said: Record<string, unknown>) => delete said.currency;
        stripe.faults.next(CALLS[call], {
          meanwhile: () => {
            stripe.faults.next(READ, { spoil });
            stripe.faults.next(READ, { spoil });
          },
        });
      },
      otherSoftwareIsPaid: async () =>
        stripe.otherSoftwareIsPaid(mine.settings.key),
      messages: async () => mine.account.post.splice(0),
    },
  };
  return { stripe, mine, other, bench };
}
