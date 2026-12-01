/**
 * The email sender (docs/phase-3-plan.md §3.6, decision 28): reads queued
 * outbox messages, words each in its reader's language, hands it to a
 * transport, and records what happened. Retries with backoff (backoff.ts),
 * then marks failure.
 *
 * Behind a shop-independent switch (config.ts), off in Phase 3: with it off
 * this returns before it reads anything, so nothing reaches the transport
 * and every message stays queued "sending off". When it is turned on, the
 * first claim marks `expired` whatever went stale while it was off (the
 * database's outbox_stale()): no flood of old messages.
 *
 * Two runs at once never send one message twice: a claim takes a lease on
 * each row (`for update skip locked`), and only the claim holding it may
 * record its outcome.
 */
import { retryAt } from "./backoff";
import type { SenderConfig } from "./config";
import type { ClaimedMessage, EmailTransport, OutboxStore } from "./types";
import { wordMessage } from "./wording";

export type SendReport = {
  enabled: boolean;
  expired: number;
  sent: number;
  retried: number;
  failed: number;
};

export type SendOptions = {
  config: SenderConfig;
  store: OutboxStore;
  transport: EmailTransport;
  now?: () => Date;
  /** How many messages one run claims. */
  limit?: number;
  /** How long a claim holds a message before another run may take it. */
  leaseSeconds?: number;
  /** One shop only (tests; a by-hand run). */
  tenantId?: string;
};

export async function sendDueMessages(
  options: SendOptions,
): Promise<SendReport> {
  const report: SendReport = {
    enabled: options.config.enabled,
    expired: 0,
    sent: 0,
    retried: 0,
    failed: 0,
  };
  // The switch first: off means the outbox is not even read.
  if (!options.config.enabled) return report;
  if (!options.config.from)
    throw new Error("EMAIL_FROM must be set when EMAIL_SENDING is on");

  const now = options.now ?? (() => new Date());
  const claimed = await options.store.claim({
    limit: options.limit ?? 50,
    now: now(),
    leaseSeconds: options.leaseSeconds ?? 300,
    tenantId: options.tenantId,
  });
  report.expired = claimed.expired;

  for (const message of claimed.messages) {
    const outcome = await sendOne(message, options.config.from, options, now);
    await options.store.finish(message.id, message.attempt, outcome);
    report[
      outcome.outcome === "sent"
        ? "sent"
        : outcome.outcome === "retry"
          ? "retried"
          : "failed"
    ]++;
  }
  return report;
}

async function sendOne(
  message: ClaimedMessage,
  from: string,
  options: SendOptions,
  now: () => Date,
) {
  // Nobody to send to (a customer without an address, a shop without one):
  // trying again would not help.
  if (message.channel !== "email" || message.to.length === 0)
    return {
      outcome: "failed" as const,
      error: message.channel !== "email" ? "channel_not_built" : "no_address",
    };
  try {
    const words = wordMessage(message);
    await options.transport.send({
      from,
      to: message.to,
      ...(message.reply_to ? { replyTo: message.reply_to } : {}),
      ...words,
    });
    return { outcome: "sent" as const };
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : String(cause);
    const again = retryAt(message.attempt, now());
    return again
      ? { outcome: "retry" as const, retryAt: again, error }
      : { outcome: "failed" as const, error };
  }
}
