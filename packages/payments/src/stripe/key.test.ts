/** Which key, for which account, on which site: before any call is made. */
import { afterEach, describe, expect, it, vi } from "vitest";
import { paymentsFor } from "../index";
import { stripeSettings } from "./key";

// Put together at run time: nothing that looks like a key is in this file.
const key = (kind: string, site: string) => [kind, site, "MadeUp1"].join("_");
const TEST = key("rk", "test");
const LIVE = key("rk", "live");

const env = (over: Record<string, string | undefined> = {}) => ({
  PAYMENTS_ENVIRONMENT: "staging",
  STRIPE_ACCOUNT_ID: "acct_a",
  STRIPE_RESTRICTED_KEY: TEST,
  STRIPE_MESSAGE_SECRET: "one",
  ...over,
});
const liveSite = { PAYMENTS_ENVIRONMENT: "live", STRIPE_RESTRICTED_KEY: LIVE };

describe("the one key", () => {
  it("a test key where nothing is live", () => {
    expect(stripeSettings("acct_a", env())).toEqual({
      account: "acct_a",
      key: TEST,
      live: false,
      messageSecrets: ["one"],
    });
  });

  it("a live key on the live site", () => {
    expect(stripeSettings("acct_a", env(liveSite))).toMatchObject({
      key: LIVE,
      live: true,
    });
  });

  it("two message secrets in the days of a change", () => {
    expect(
      stripeSettings("acct_a", env({ STRIPE_MESSAGE_SECRET_NEW: " two\n" }))
        .messageSecrets,
    ).toEqual(["one", "two"]);
  });

  it.each([
    ["another account", {}, "acct_b", "stripe_other_account"],
    ["no account set", { STRIPE_ACCOUNT_ID: "" }, "acct_a", "stripe_not_set"],
    [
      "no key set",
      { STRIPE_RESTRICTED_KEY: undefined },
      "acct_a",
      "stripe_not_set",
    ],
    [
      "a key that may do everything",
      { STRIPE_RESTRICTED_KEY: key("sk", "test") },
      "acct_a",
      "stripe_key_not_restricted",
    ],
    [
      "a live key on a site that isn't live",
      { STRIPE_RESTRICTED_KEY: LIVE },
      "acct_a",
      "stripe_key_wrong_site",
    ],
    [
      "a live key where nobody said what the site is",
      { STRIPE_RESTRICTED_KEY: LIVE, PAYMENTS_ENVIRONMENT: undefined },
      "acct_a",
      "stripe_key_wrong_site",
    ],
    [
      "a test key on the live site",
      { PAYMENTS_ENVIRONMENT: "live" },
      "acct_a",
      "stripe_key_wrong_site",
    ],
    [
      "a test key where nobody said what the site is",
      { PAYMENTS_ENVIRONMENT: undefined },
      "acct_a",
      "stripe_key_wrong_site",
    ],
    [
      "a test key where the papers are real",
      { PAPERS_ENVIRONMENT: "live" },
      "acct_a",
      "stripe_key_wrong_site",
    ],
  ])("refused: %s", (_, over, account, code) => {
    try {
      stripeSettings(account, env(over));
      expect.unreachable();
    } catch (error) {
      expect(error).toMatchObject({ name: "PaymentsSetupError", code });
      expect(String(error)).not.toContain("MadeUp1");
    }
  });
});

describe("through paymentsFor()", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("refuses before any call, and calls nobody", () => {
    const fetch = vi.spyOn(globalThis, "fetch");
    for (const [name, value] of Object.entries(env()))
      vi.stubEnv(name, value as string);
    expect(paymentsFor({ provider: "stripe", account: "acct_a" })).toBeTruthy();
    expect(() =>
      paymentsFor({ provider: "stripe", account: "acct_b" }),
    ).toThrow(expect.objectContaining({ code: "stripe_other_account" }));
    vi.stubEnv("STRIPE_RESTRICTED_KEY", LIVE);
    expect(() =>
      paymentsFor({ provider: "stripe", account: "acct_a" }),
    ).toThrow(expect.objectContaining({ code: "stripe_key_wrong_site" }));
    expect(fetch).not.toHaveBeenCalled();
  });

  it("may not refund by our own call", async () => {
    for (const [name, value] of Object.entries(env()))
      vi.stubEnv(name, value as string);
    const payments = paymentsFor({ provider: "stripe", account: "acct_a" });
    expect(payments.abilities).toEqual({
      card: true,
      promptpay: true,
      hold: true,
      takePart: true,
      refund: false,
    });
  });
});
