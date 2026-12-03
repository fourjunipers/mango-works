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
 * Never one message twice (review of PR 105; Mark, 2 Dec 2026: fixed now,
 * not in Phase 6):
 *  - a claim takes a lease on each row (`for update skip locked`), and only
 *    the claim holding it may record its outcome;
 *  - the run stops before its lease is nearly over, and each send is given
 *    a timeout shorter than what is left of the lease, so a message is never
 *    still being sent when the next run may claim it again;
 *  - every attempt at a message carries the same idempotency key
 *    (`outbox-<environment>-<id>`): when a send was accepted but its outcome
 *    could not be recorded (the database call failed, the run stopped), the
 *    next run's send is answered by the provider with the first result, or
 *    refused as a repeat with other words (Resend's 409
 *    invalid_idempotent_request, after the customer's language changed),
 *    and nothing is sent again: both count as sent.
 */
import { retryAt } from "./backoff";
import { outboxKey, type SenderConfig } from "./config";
import type {
  ClaimedMessage,
  EmailTransport,
  Outcome,
  OutboxStore,
} from "./types";
import { wordMessage } from "./wording";

export type SendReport = {
  enabled: boolean;
  expired: number;
  sent: number;
  retried: number;
  failed: number;
  /** Claimed but not tried: the lease was nearly over. The next run has them. */
  left: number;
  /** Tried, but the outcome could not be recorded: the next run sends them again, under the same key. */
  unrecorded: number;
};

/** What a run keeps in hand before its lease ends: one send's timeout and the record. */
export const LEASE_MARGIN_MS = 60_000;
/** The longest one send may take. */
export const SEND_TIMEOUT_MS = 30_000;

export type SendOptions = {
  config: SenderConfig;
  store: OutboxStore;
  transport: EmailTransport;
  /** The time the claim and the retries are dated with. */
  now?: () => Date;
  /** Elapsed time, in milliseconds, for the lease (a monotonic clock). */
  clock?: () => number;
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
    left: 0,
    unrecorded: 0,
  };
  // The switch first: off means the outbox is not even read.
  if (!options.config.enabled) return report;
  const from = options.config.from;
  if (!from) throw new Error("EMAIL_FROM must be set when EMAIL_SENDING is on");
  const environment = options.config.environment;
  if (!environment)
    throw new Error("OUTBOX_ENVIRONMENT must be set when EMAIL_SENDING is on");

  const now = options.now ?? (() => new Date());
  const clock = options.clock ?? (() => performance.now());
  const leaseSeconds = options.leaseSeconds ?? 300;
  // The lease is counted from just before the claim, so this run's own
  // deadline is never later than the database's.
  const leaseEnds = clock() + leaseSeconds * 1000;
  const claimed = await options.store.claim({
    limit: options.limit ?? 50,
    now: now(),
    leaseSeconds,
    tenantId: options.tenantId,
  });
  report.expired = claimed.expired;

  for (const [index, message] of claimed.messages.entries()) {
    const remaining = leaseEnds - clock();
    if (remaining <= LEASE_MARGIN_MS) {
      // Too close to the end of the lease to send and record: leave the
      // rest for the next run, which may claim them once the lease is over.
      report.left = claimed.messages.length - index;
      break;
    }
    const timeoutMs = Math.min(SEND_TIMEOUT_MS, remaining - LEASE_MARGIN_MS);
    const outcome = await sendOne(
      message,
      from,
      environment,
      options,
      now,
      timeoutMs,
    );
    try {
      await options.store.finish(message.id, message.attempt, outcome);
    } catch (cause) {
      // Not recorded: the message stays claimed until its lease is over,
      // then the next run tries it again under the same idempotency key.
      // Said in the log, with the message's id and what went wrong only (no
      // address, no words: review of PR 105).
      report.unrecorded++;
      console.error(
        `outbox: could not record message ${message.id} (attempt ${message.attempt}, ${outcome.outcome}): ${
          cause instanceof Error ? cause.message : String(cause)
        }`,
      );
      continue;
    }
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
  environment: string,
  options: SendOptions,
  now: () => Date,
  timeoutMs: number,
): Promise<Outcome> {
  // Nobody to send to (a customer without an address, a shop without one):
  // trying again would not help.
  if (message.channel !== "email" || message.to.length === 0)
    return {
      outcome: "failed",
      error: message.channel !== "email" ? "channel_not_built" : "no_address",
    };
  try {
    const words = wordMessage(message);
    await options.transport.send(
      {
        from,
        to: message.to,
        ...(message.reply_to ? { replyTo: message.reply_to } : {}),
        ...words,
        idempotencyKey: outboxKey(environment, message.id),
      },
      { timeoutMs },
    );
    return { outcome: "sent" };
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : String(cause);
    const again = retryAt(message.attempt, now());
    return again
      ? { outcome: "retry", retryAt: again, error }
      : { outcome: "failed", error };
  }
}
