import { siteAddress } from "@mango/db/site-address";

/**
 * The sender's switch and settings, read from server config (never from a
 * shop's settings: decision 28, plan §3.6).
 *
 * EMAIL_SENDING      "on" sends. Anything else, or unset, is off: Phase 3
 *                    ships off, and it stays off until Phase 6 has verified
 *                    the sending domain (decision 16). With it off the sender
 *                    returns before it reads the outbox, so nothing reaches a
 *                    transport and every message stays queued "sending off".
 * EMAIL_SENDING_SINCE  When that was switched on, e.g.
 *                    2027-01-05T09:00:00+07:00. The order page tells of a
 *                    "Booked" that was never tried only for bookings made
 *                    since then. Unset: of none.
 * EMAIL_FROM         The neutral Mango Works sender address (decision 16).
 * OUTBOX_ENVIRONMENT The environment's name in every idempotency key
 *                    (`outbox-<environment>-<id>`), e.g. "live" or
 *                    "staging": outbox ids restart after a reset, and two
 *                    environments may share one Resend account, so a bare id
 *                    could match another environment's message (re-check of
 *                    PR 105). Letters, digits and dashes; required when
 *                    sending is on.
 * MW_SITE_URL        The app's own address, for the link to the order in the
 *                    shop's mail. Unset or no address: that mail names the
 *                    order by its number, without a link.
 */
export type SenderConfig = {
  enabled: boolean;
  from: string | null;
  environment: string | null;
  site?: string | null;
  /** When it was switched on, as an ISO time; null: not known. */
  since?: string | null;
};

export function senderConfig(
  env: Record<string, string | undefined> = process.env,
): SenderConfig {
  const environment = env.OUTBOX_ENVIRONMENT?.trim() ?? "";
  return {
    enabled: env.EMAIL_SENDING === "on",
    from: env.EMAIL_FROM?.trim() || null,
    environment: /^[a-z0-9][a-z0-9-]{0,30}$/i.test(environment)
      ? environment
      : null,
    site: siteOf(env),
    since: timeOf(env.EMAIL_SENDING_SINCE),
  };
}

function timeOf(value: string | undefined): string | null {
  const time = Date.parse(value ?? "");
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

function siteOf(env: Record<string, string | undefined>): string | null {
  try {
    return siteAddress(env as NodeJS.ProcessEnv);
  } catch {
    return null;
  }
}

/** The idempotency key of an outbox message in an environment. */
export function outboxKey(environment: string, id: number): string {
  return `outbox-${environment}-${id}`;
}
