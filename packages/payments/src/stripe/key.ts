import { PaymentsSetupError } from "../errors";
import { pretendMayRunHere } from "../site";

type Env = Record<string, string | undefined>;

export type StripeSettings = {
  account: string;
  key: string;
  live: boolean;
  /** One, or two in the days of a change. */
  messageSecrets: string[];
};

/**
 * Which key, for which account. **The only place where the key is chosen.**
 *
 * The server holds one restricted key, for the one account beside it: Mark's
 * own shop. Another account is refused, never served with this key. Later
 * shops come through Connect; what changes for them is this function.
 */
export function stripeSettings(
  account: string,
  env: Env = process.env,
): StripeSettings {
  const set = (name: string) => env[name]?.trim() ?? "";
  const key = set("STRIPE_RESTRICTED_KEY");
  if (!key || !set("STRIPE_ACCOUNT_ID"))
    throw new PaymentsSetupError("stripe_not_set");
  if (account !== set("STRIPE_ACCOUNT_ID"))
    throw new PaymentsSetupError("stripe_other_account");

  return {
    account,
    key,
    live: liveOf(key, env),
    messageSecrets: [
      set("STRIPE_MESSAGE_SECRET"),
      set("STRIPE_MESSAGE_SECRET_NEW"),
    ].filter(Boolean),
  };
}

/**
 * Real money or a test, told by the key itself, and refused on the wrong
 * site. A site that nobody named is neither: both are refused there.
 * https://docs.stripe.com/keys (read 25 December 2026)
 */
function liveOf(key: string, env: Env): boolean {
  const site = /^rk_(live|test)_/.exec(key)?.[1];
  if (!site) throw new PaymentsSetupError("stripe_key_not_restricted");
  const right =
    site === "live"
      ? env.PAYMENTS_ENVIRONMENT === "live"
      : pretendMayRunHere(env);
  if (!right) throw new PaymentsSetupError("stripe_key_wrong_site");
  return site === "live";
}
