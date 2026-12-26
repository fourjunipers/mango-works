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
 * Only a yes sends (migration 20270101003200). Just before each send the
 * database is asked (start_outbox_send): is this message still this run's,
 * is what it says still true, is it still for the same person? A claim is
 * only a list of messages; it carries no facts and no address.
 *
 * Never one message twice (review of PR 105; Mark, 2 Dec 2026):
 *  - a claim takes a lease on each row (`for update skip locked`), and only
 *    the claim holding it, by the database's word, may start a send or
 *    record its outcome;
 *  - the first try's email is kept word for word before the provider gets
 *    it, and a retry is exactly that email to the same address, or nothing;
 *  - every try carries the same idempotency key (`outbox-<environment>-<id>`):
 *    when a send was accepted but its outcome could not be recorded (the
 *    database call failed, the run stopped), the next run's send is answered
 *    by the provider with the first result, and nothing is sent again. The
 *    provider knows a key for 24 hours, so 23 hours after its first try the
 *    database lets a message go no more: "may have been sent".
 *
 * A paper or an agreement goes along as a PDF, made here just before the send
 * and kept nowhere. Its name and fingerprint are kept with the words: a retry
 * makes it again and sends it only when it is the very same file.
 *
 * A run is short: Netlify's timer, which calls the route, has 30 seconds.
 */
import { createHash } from "node:crypto";
import { retryAt } from "./backoff";
import { isBookingMail, senderName } from "./booking-mail";
import { outboxKey, type SenderConfig } from "./config";
import { isPaperMail } from "./paper-mail";
import { KeyUsedError } from "./transport";
import type {
  EmailTransport,
  Outcome,
  OutboxStore,
  SentWords,
  StartedMessage,
} from "./types";
import { wordMessage } from "./wording";

/** What one run did. An email two runs handed over is counted by the one that recorded it. */
export type SendReport = {
  enabled: boolean;
  /** Not sent: too old, or the rentals are back. */
  expired: number;
  /** Not sent: what they said, or whom they were for, has changed. */
  canceled: number;
  sent: number;
  retried: number;
  /** Given up: refused five times, no address, "may have been sent", or its key used with other words. */
  failed: number;
  /** Claimed but not sent and not ended: the next run has them. */
  left: number;
  /** Tried, but the outcome could not be recorded: the next run sends them again, under the same key. */
  unrecorded: number;
};

/** How many messages one run claims. */
export const MAX_MESSAGES = 20;
/** The longest one send may take. */
export const SEND_TIMEOUT_MS = 8_000;
/** No send starts later than this after the run began. */
export const NEW_SENDS_FOR_MS = 15_000;
/** The run is over by then: the last send, and two seconds to record it. */
export const RUN_ENDS_WITHIN_MS = 25_000;
/** The longest the claim, and any other call to the database, may take. */
const CLAIM_TIMEOUT_MS = 10_000;
const CALL_TIMEOUT_MS = 5_000;
/**
 * How long a claim holds a message before another run may take it: well past
 * the end of its run, and well before the timer's next (every 5 minutes),
 * which so finds what this one left. A run right after a booking (soon.ts)
 * may come in between: it leaves a held message alone.
 */
export const LEASE_SECONDS = 120;

/** Makes the PDF that a message carries. Throws when it can't. */
export type AttachmentMaker = (
  message: StartedMessage,
) => Promise<{ name: string; pdf: Uint8Array }>;

export type SendOptions = {
  config: SenderConfig;
  store: OutboxStore;
  transport: EmailTransport;
  /** For papers and agreements; without it none of them goes. */
  attach?: AttachmentMaker;
  /** The time the claim, the starts and the retries are dated with. */
  now?: () => Date;
  /** Elapsed time, in milliseconds, for the limits (a monotonic clock). */
  clock?: () => number;
  /** One shop only (tests; a by-hand run). */
  tenantId?: string;
};

export async function sendDueMessages(
  options: SendOptions,
): Promise<SendReport> {
  const report: SendReport = {
    enabled: options.config.enabled,
    expired: 0,
    canceled: 0,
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

  const { store, transport } = options;
  const now = options.now ?? (() => new Date());
  const clock = options.clock ?? (() => performance.now());
  const began = clock();
  /** What is left of the time in which a send may start. */
  const forSending = () => NEW_SENDS_FOR_MS - (clock() - began);
  const beforeSending = () => ({
    now: now(),
    timeoutMs: Math.min(CALL_TIMEOUT_MS, forSending()),
  });

  const claimed = await store.claim({
    limit: MAX_MESSAGES,
    now: now(),
    leaseSeconds: LEASE_SECONDS,
    tenantId: options.tenantId,
    timeoutMs: CLAIM_TIMEOUT_MS,
  });
  report.expired = claimed.expired;
  report.canceled = claimed.cancelled;
  report.failed = claimed.failed;

  for (const [index, { id, attempt }] of claimed.messages.entries()) {
    if (forSending() <= 0) {
      report.left += claimed.messages.length - index;
      break;
    }

    // 1. May it go, and what exactly? Then its words, kept before anybody
    // gets them. Without a yes to both, nothing is sent.
    let outcome: Outcome | null = null;
    let message: StartedMessage;
    let words: SentWords | null = null;
    let file: File | null = null;
    try {
      const answer = await store.start(id, attempt, beforeSending());
      if (!answer.ok) {
        if (answer.reason !== "ended") report.left++;
        else if (answer.status === "cancelled") report.canceled++;
        else report[answer.status]++;
        continue;
      }
      message = answer.message;
      // Nobody to send to (a customer without an address, a shop without
      // one): trying again would not help.
      if (message.channel !== "email")
        outcome = { outcome: "failed", error: "channel_not_built" };
      else if (message.to.length === 0)
        outcome = { outcome: "failed", error: "no_address" };
      else if (message.words) {
        words = message.words;
        if (words.attachment) {
          try {
            file = await fileOf(message, options.attach);
            // Other bytes under the same key would be another email.
            if (file.sha256 !== words.attachment.sha256)
              outcome = { outcome: "failed", error: "file_changed" };
            else file.name = words.attachment.name;
          } catch (cause) {
            outcome = again(message.try, now(), cause);
          }
          if (outcome) words = null;
        }
      } else {
        try {
          if (isPaperMail(message))
            file = await fileOf(message, options.attach);
          words = {
            // A customer who booked, or gets a paper, sees the shop as the sender.
            from:
              message.recipient === "customer" &&
              (isBookingMail(message) || isPaperMail(message))
                ? senderName(message.shop_name, from)
                : from,
            reply_to: message.reply_to,
            ...wordMessage(message, options.config.site),
            ...(file
              ? { attachment: { name: file.name, sha256: file.sha256 } }
              : {}),
          };
        } catch (cause) {
          // It reached nobody, so no try counts it. Its claims do: else it
          // would come back at every run.
          outcome = again(attempt, now(), cause);
        }
        if (
          words &&
          (forSending() <= 0 ||
            !(await store.keep(id, attempt, words, beforeSending())))
        ) {
          report.left++;
          continue;
        }
      }
    } catch (cause) {
      // Said in the log, with the message's id and what went wrong only (no
      // address, no words: review of PR 105). Its lease runs out, and the
      // next run asks again.
      report.left++;
      console.error(
        `outbox: could not start message ${id} (attempt ${attempt}): ${said(cause)}`,
      );
      continue;
    }

    // 2. The send, unless those two calls took too long.
    if (words) {
      if (forSending() <= 0) {
        report.left++;
        continue;
      }
      try {
        await transport.send(
          {
            from: words.from,
            to: message.to,
            ...(words.reply_to ? { replyTo: words.reply_to } : {}),
            subject: words.subject,
            text: words.text,
            html: words.html,
            ...(file
              ? { attachment: { name: file.name, content: file.content } }
              : {}),
            idempotencyKey: outboxKey(environment, id),
          },
          { timeoutMs: SEND_TIMEOUT_MS },
        );
        outcome = { outcome: "sent" };
      } catch (cause) {
        outcome =
          cause instanceof KeyUsedError
            ? { outcome: "failed", error: cause.message }
            : again(message.try, now(), cause);
      }
    }
    if (!outcome) continue;

    // 3. What became of it.
    let ours: boolean;
    try {
      ours = await store.finish(id, attempt, outcome, {
        timeoutMs: Math.min(
          CALL_TIMEOUT_MS,
          RUN_ENDS_WITHIN_MS - (clock() - began),
        ),
      });
    } catch (cause) {
      // Not recorded: the message stays claimed until its lease is over,
      // then the next run tries it again under the same idempotency key.
      report.unrecorded++;
      console.error(
        `outbox: could not record message ${id} (attempt ${attempt}, ${outcome.outcome}): ${said(cause)}`,
      );
      continue;
    }
    // Another run took it over and recorded it: that run counts it.
    if (!ours) continue;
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

type File = { name: string; sha256: string; content: string };

async function fileOf(
  message: StartedMessage,
  attach: AttachmentMaker | undefined,
): Promise<File> {
  if (!attach) throw new Error("nobody makes the file");
  const { name, pdf } = await attach(message);
  return {
    name,
    sha256: createHash("sha256").update(pdf).digest("hex"),
    content: Buffer.from(pdf).toString("base64"),
  };
}

const said = (cause: unknown) =>
  cause instanceof Error ? cause.message : String(cause);

/** Try number `tried` failed: when to try again, or that it was the last. */
function again(tried: number, now: Date, cause: unknown): Outcome {
  const error = said(cause);
  const next = retryAt(tried, now);
  return next
    ? { outcome: "retry", retryAt: next, error }
    : { outcome: "failed", error };
}
