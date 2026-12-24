/**
 * The program or the site is set up wrongly: thrown, never answered, so it
 * can't pass for a payment that didn't work. A code and a fixed sentence,
 * nothing from outside.
 */
const WORDS = {
  account_missing: "A payment provider is only called for a named account.",
  provider_not_built: "This payment provider isn't built yet.",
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
