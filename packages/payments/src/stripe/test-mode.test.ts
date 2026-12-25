/**
 * The suite against Stripe's own test mode is a command of its own
 * (`npm run test:stripe`) and never runs here. Its bench is tried here on
 * the stand-in: that it refuses every key but a test's, prints none, and
 * brings about what it says it can.
 */
import { describe, expect, it } from "vitest";
import { providerSuite } from "../../tests/provider-suite";
import { newStandIn } from "../../tests/stripe/stand-in";
import { testMode } from "../../tests/stripe/test-mode";

// Put together at run time: nothing that looks like a key is in this file.
const key = (kind: string, site: string) => [kind, site, "MadeUp1"].join("_");
const TEST = key("rk", "test");
const env = (over: Record<string, string | undefined> = {}) => ({
  STRIPE_ACCOUNT_ID: "acct_a",
  STRIPE_RESTRICTED_KEY: TEST,
  ...over,
});

describe("which keys the command takes", () => {
  it.each([
    ["none", { STRIPE_RESTRICTED_KEY: undefined }, "stripe_not_set"],
    ["no account", { STRIPE_ACCOUNT_ID: " " }, "stripe_not_set"],
    ["a live one", { STRIPE_RESTRICTED_KEY: key("rk", "live") }, "wrong_site"],
    [
      "a live one that may do everything",
      { STRIPE_RESTRICTED_KEY: key("sk", "live") },
      "not_restricted",
    ],
    [
      "a test's that may do everything",
      { STRIPE_RESTRICTED_KEY: key("sk", "test") },
      "not_restricted",
    ],
    [
      "a test's, where a live one lies about too",
      { SOMETHING_ELSE: key("sk", "live") },
      "wrong_site",
    ],
    [
      "a test's, on the live site",
      { PAYMENTS_ENVIRONMENT: "live" },
      "wrong_site",
    ],
  ])("refused: %s", (_, over, code) => {
    let calls = 0;
    const fetch = async () => {
      calls++;
      return new Response();
    };
    try {
      testMode({ env: env(over), fetch });
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({ code: expect.stringContaining(code) });
      expect(String(error)).not.toContain("MadeUp1");
    }
    expect(calls).toBe(0);
  });
});

function onStandIn(withAPerson: boolean) {
  const stripe = newStandIn({ now: new Date().toISOString() });
  stripe.addAccount(TEST, "not used");
  const said: string[] = [];
  const mode = testMode({
    env: env(withAPerson ? { STRIPE_TRIAL_WITH_A_PERSON: "yes" } : {}),
    fetch: stripe.fetch,
    say: (line) => {
      said.push(line);
      // The person does what the line asks for.
      const [, page] = /(cs_test_\w+)/.exec(line) ?? [];
      const [, charge, amount] = /Refund (ch_\w+): (\d+)/.exec(line) ?? [];
      if (charge) stripe.dashboard.refund(charge, Number(amount));
      else if (line.includes("9995"))
        stripe.customer.isRefused(page, "not_enough_money");
      else
        stripe.customer.pays(
          page,
          line.includes("PromptPay") ? "promptpay" : "card",
        );
    },
    answerWithinMs: 500,
  });
  return { ...mode, said };
}

const alone = onStandIn(false);
providerSuite("The command, alone", alone.makeBench, alone.cannot);
const person = onStandIn(true);
providerSuite("The command, with a person", person.makeBench, person.cannot);

it("alone it asks nobody for anything; a key is never said", () => {
  expect(alone.said).toEqual([]);
  expect(person.said.length).toBeGreaterThan(10);
  expect(person.said.join()).not.toContain("MadeUp1");
});
