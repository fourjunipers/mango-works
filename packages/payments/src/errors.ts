/**
 * The program or the site is set up wrongly: thrown, never answered, so it
 * can't pass for a payment that didn't work. A code and a fixed sentence,
 * nothing from outside.
 */
const WORDS = {
  account_missing: "A payment provider is only called for a named account.",
  stripe_not_set:
    "Stripe's account and restricted key aren't both set on this server.",
  stripe_other_account:
    "This server's Stripe key belongs to another account than the one named.",
  stripe_key_not_restricted: "Only a restricted Stripe key is used here.",
  stripe_key_wrong_site:
    "A live Stripe key works only where PAYMENTS_ENVIRONMENT is live, a test key only where nothing is.",
  stripe_message_secret_missing:
    "The secret for Stripe's messages isn't set on this server.",
  pretend_not_here:
    "The pretend payment provider runs only where PAYMENTS_ENVIRONMENT is local, test, preview or staging, and nothing on the site is live.",
} as const;

export type SetupCode = keyof typeof WORDS;

export class PaymentsSetupError extends Error {
  readonly code: SetupCode;

  constructor(code: SetupCode) {
    super(WORDS[code]);
    this.name = "PaymentsSetupError";
    this.code = code;
  }
}
