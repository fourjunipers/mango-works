/**
 * The sender's switch and settings, read from server config (never from a
 * shop's settings: decision 28, plan §3.6).
 *
 * EMAIL_SENDING   "on" sends. Anything else, or unset, is off: Phase 3 ships
 *                 off, and it stays off until Phase 6 has verified the
 *                 sending domain (decision 16). With it off the sender
 *                 returns before it reads the outbox, so nothing reaches a
 *                 transport and every message stays queued "sending off".
 * EMAIL_FROM      The neutral Mango Works sender address (decision 16).
 */
export type SenderConfig = {
  enabled: boolean;
  from: string | null;
};

export function senderConfig(
  env: Record<string, string | undefined> = process.env,
): SenderConfig {
  return {
    enabled: env.EMAIL_SENDING === "on",
    from: env.EMAIL_FROM?.trim() || null,
  };
}
