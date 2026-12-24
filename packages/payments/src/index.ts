import "server-only";
import { clientFor, namedAccount } from "./client";
import { PaymentsSetupError } from "./errors";
import type { PaymentAccount, Payments } from "./types";

export { PaymentsSetupError } from "./errors";
export { mismatches, type Expected, type Mismatch } from "./standing";
export * from "./types";

/** The payment provider, for one account. The only way to one. */
export function paymentsFor(account: PaymentAccount): Payments {
  const named = namedAccount(account);
  switch (named.provider) {
    case "pretend":
    case "stripe":
      throw new PaymentsSetupError("provider_not_built");
  }
}
void clientFor;
