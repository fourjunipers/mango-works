import "server-only";
import { namedAccount } from "./client";
import { PaymentsSetupError } from "./errors";
import { pretendWorld } from "./pretend";
import type { PaymentAccount, Payments } from "./types";

export { PaymentsSetupError } from "./errors";
export {
  compare,
  type Comparison,
  type Expected,
  type NotOurs,
} from "./standing";
export * from "./types";

/**
 * The payment provider, for one account. The only way to one: what a
 * provider's own code exports stays in this package (ESLint,
 * `mango-entries/payment-provider-only`).
 */
export function paymentsFor(account: PaymentAccount): Payments {
  const named = namedAccount(account);
  if (named.provider === "pretend") return pretendWorld().paymentsFor(named);
  throw new PaymentsSetupError("provider_not_built");
}
