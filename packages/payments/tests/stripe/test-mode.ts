import Stripe from "stripe";
import { stripePayments } from "../../src/stripe";
import { connect } from "../../src/stripe/calls";
import { stripeSettings } from "../../src/stripe/key";
import type { Method } from "../../src/types";
import type { Bench, MovingCall, Need } from "../provider-suite";

/**
 * The suite's bench in Stripe's own test mode. The key comes from the same
 * server settings as the site's, is refused unless it is a restricted test
 * key, and is never printed.
 *
 * Paying on Stripe's page can't be done by a program: "Checkout has security
 * measures in place that prevent automated testing"
 * (https://docs.stripe.com/automated-testing, read 25 December 2026). With
 * `STRIPE_TRIAL_WITH_A_PERSON=yes` the bench says what to do and waits.
 */
type Given = {
  env: Record<string, string | undefined>;
  fetch?: typeof globalThis.fetch;
  say?: (line: string) => void;
  answerWithinMs?: number;
};

const ALONE = "only a person can pay on Stripe's page";
const CANNOT: Partial<Record<Need, string>> = {
  refundByCall: "the restricted key may not refund",
  anotherAccount: "there is one test account",
  paysAllTheSame: "Stripe's page takes no second or late payment by itself",
  paysSlowly: "Stripe's test bank answers at once",
  bankConfirms: "Stripe's test bank answers at once",
  bankRefuses: "Stripe's test bank answers at once",
  minutesPass: "real minutes can't be hurried",
  holdRunsOut: "a hold lasts for days",
  balanceIsEmpty: "the test balance can't be emptied from here",
  refundNeedsCustomer: "only Stripe and the customer can",
  refundIsDone: "only Stripe and the customer can",
  refundFails: "needs a test card of its own, paid by hand",
  customerDisputes: "needs a test card of its own, paid by hand",
  disputeIsWon: "decided in the Dashboard",
  disputeIsLost: "decided in the Dashboard",
  answerIsUnreadable: "Stripe's own answers can't be spoilt",
  messages: "Stripe can't reach this computer",
};

const PATHS: Record<MovingCall, RegExp> = {
  openPage: /^\/v1\/checkout\/sessions$/,
  takeFromHold: /\/capture$/,
  letGoHold: /\/cancel$/,
  refund: /^\/v1\/refunds$/,
};

/** Published by Stripe for its test mode: https://docs.stripe.com/testing */
const GOOD_CARD = "4242 4242 4242 4242";
const NO_MONEY_CARD = "4000 0000 0000 9995";

export function testMode({
  env,
  fetch = globalThis.fetch,
  say = console.info,
  answerWithinMs,
}: Given) {
  const settings = stripeSettings(env.STRIPE_ACCOUNT_ID?.trim() ?? "", {
    PAYMENTS_ENVIRONMENT: "test",
    ...env,
  });
  if (settings.live) throw new Error("Only a test key is used here.");
  const withAPerson = env.STRIPE_TRIAL_WITH_A_PERSON === "yes";

  /** The line, with a cut where a test wants one. */
  const cuts: { path: RegExp; when: "before" | "after" }[] = [];
  const line: typeof globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(String(input));
    const at = cuts.findIndex(
      ({ path }) => init?.method === "POST" && path.test(pathname),
    );
    if (at < 0) return fetch(input, init);
    const [{ when }] = cuts.splice(at, 1);
    if (when === "after") await fetch(input, init);
    return new Promise<never>(() => {});
  };

  const payments = stripePayments(settings, { fetch: line, answerWithinMs });
  const addressOf = async (page: string) => {
    const answer = await payments.standing(page);
    return (answer.ok && answer.standing.page.address) || "(closed)";
  };
  const cannotHere = async (): Promise<never> => {
    throw new Error("This bench can't: the test should be skipped");
  };

  const bench: Bench = {
    payments,
    // Never touched: `anotherAccount` is named in `cannot`.
    other: payments,
    now: Date.now,
    patience: withAPerson ? 10 * 60_000 : 10_000,
    acts: {
      pays: async (page: string, method: Method) =>
        say(
          `Pay on page ${page} by ${method === "card" ? `card ${GOOD_CARD}, any later date, any CVC` : "PromptPay, and authorize the test payment"}: ${await addressOf(page)}`,
        ),
      isRefused: async (page) =>
        say(
          `Try to pay on page ${page} by card ${NO_MONEY_CARD}, and leave it open: ${await addressOf(page)}`,
        ),
      dashboardRefund: async (payment, amount) =>
        say(
          `Refund ${payment}: ${amount} satang, in the Dashboard's test mode.`,
        ),
      lineIsCut: async (call, when) =>
        void cuts.push({ path: PATHS[call], when }),
      /** Open, not paid: whose it is can be told all the same. */
      otherSoftwareIsPaid: async () => {
        try {
          const { id } = await connect(
            settings.key,
            fetch,
          ).checkout.sessions.create({
            mode: "payment",
            line_items: [
              {
                quantity: 1,
                price_data: {
                  currency: "thb",
                  unit_amount: 99900,
                  product_data: { name: "Made by other software" },
                },
              },
            ],
            payment_intent_data: { metadata: { order: "4711" } },
            allowed_payment_method_types: ["card"],
            expires_at: Math.floor(Date.now() / 1000) + 31 * 60,
            success_url: "https://shop.example/done",
          });
          return id;
        } catch (error) {
          // Stripe's own words stay out of the log.
          const status =
            error instanceof Stripe.errors.StripeError && error.statusCode;
          throw new Error(`Stripe refused the other page: ${status}`);
        }
      },
      paysAllTheSame: cannotHere,
      paysSlowly: cannotHere,
      bankConfirms: cannotHere,
      bankRefuses: cannotHere,
      minutesPass: cannotHere,
      holdRunsOut: cannotHere,
      balanceIsEmpty: cannotHere,
      refundNeedsCustomer: cannotHere,
      refundIsDone: cannotHere,
      refundFails: cannotHere,
      customerDisputes: cannotHere,
      disputeIsWon: cannotHere,
      disputeIsLost: cannotHere,
      answerIsUnreadable: cannotHere,
      messages: cannotHere,
    },
  };

  const cannot: Partial<Record<Need, string>> = withAPerson
    ? CANNOT
    : { ...CANNOT, pays: ALONE, isRefused: ALONE, dashboardRefund: ALONE };
  return { makeBench: async () => bench, cannot };
}
