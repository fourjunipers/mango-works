import "server-only";
import { createHmac } from "node:crypto";
import { siteAddress } from "@mango/db/site-address";

/**
 * The settings of the payment engine, all or none: PAYMENTS_DB_SECRET,
 * PAYMENTS_ENVIRONMENT and MW_SITE_URL. With one missing or wrong, nothing of
 * it shows anywhere, its addresses answer 404 and its timer does nothing. A
 * shop must have a payment account too, and that the database says.
 *
 * The secret is never logged, never in an error, never sent to the browser.
 */
export type PaymentsConfig = {
  /** What the database's payments doors check: 64 hex characters. */
  dbSecret: string;
  /** Is money real here? A shop's account must say the same (its row's `live`). */
  live: boolean;
  siteUrl: string;
};

type Env = Record<string, string | undefined>;

/** The words of @mango/payments (src/site.ts), and "live". */
const PLACES = ["local", "test", "preview", "staging", "live"];

export function paymentsConfig(env: Env = process.env): PaymentsConfig | null {
  const dbSecret = env.PAYMENTS_DB_SECRET?.trim();
  const place = env.PAYMENTS_ENVIRONMENT ?? "";
  if (!dbSecret || !/^[0-9a-f]{64}$/.test(dbSecret) || !PLACES.includes(place)) return null;
  try {
    const siteUrl = siteAddress({ MW_SITE_URL: env.MW_SITE_URL } as unknown as NodeJS.ProcessEnv);
    return { dbSecret, live: place === "live", siteUrl };
  } catch {
    return null;
  }
}

/**
 * The timer's password, derived from the database secret as file storage's:
 * what netlify/functions/payments-work.mts sends and /api/payments/work
 * checks. It can't be turned back into the secret.
 */
export function timerPassword(config: Pick<PaymentsConfig, "dbSecret">): string {
  return createHmac("sha256", Buffer.from(config.dbSecret, "hex"))
    .update("mango-works payments timer v1")
    .digest("hex");
}
