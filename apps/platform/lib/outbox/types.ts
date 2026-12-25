/**
 * The outbox as the sender sees it (Phase 3 stage 8, migration
 * 20261205000100_platform_order_jobs; docs/phase-3-plan.md §3.6; the email
 * faults, 20270101003200_platform_outbox_faults).
 *
 * The database queues facts (platform.notification_outbox); the sender, in
 * the app, words them in the reader's language and hands them to a
 * transport. Nothing here knows which provider sends: Resend in production,
 * a fake in tests.
 */

export const outboxKinds = [
  "end_of_rental",
  "overdue_staff",
  "overdue_customer",
  "renewal_reminder",
  "renewal_expired",
  "renewal_digest",
  "booking_confirmed",
  "booking_new",
  "booking_canceled",
  "paper",
  "agreement",
] as const;
export type OutboxKind = (typeof outboxKinds)[number];

/**
 * One message the sender has claimed (platform.claim_outbox_messages): which
 * one, and no more. What it says and to whom is asked just before its send
 * (`StartedMessage`): by then the claim may be old.
 */
export type ClaimedMessage = {
  id: number;
  tenant_id: string;
  kind: OutboxKind;
  channel: "email" | "line";
  recipient: "shop" | "customer";
  /** This claim's number: what tells one run's claim from the next. */
  attempt: number;
  due_at: string;
};

export type ClaimResult = {
  /** Ended by the claim, never sent: too old, or the rentals are back. */
  expired: number;
  /** Ended by the claim: what they said is no longer true. */
  cancelled: number;
  /** Ended by the claim: tried long ago, "may have been sent". */
  failed: number;
  messages: ClaimedMessage[];
};

/** An email word for word, but not to whom: what the first try keeps and a retry sends. */
export type SentWords = {
  from: string;
  reply_to: string | null;
  subject: string;
  text: string;
  html: string;
  /** The file that went along: its name and fingerprint, never the file. */
  attachment?: { name: string; sha256: string };
};

/** A message that may go now (platform.start_outbox_send), as it is now. */
export type StartedMessage = ClaimedMessage & {
  /** The number of the try about to happen, 1 for the first: what the backoff counts. */
  try: number;
  /** The facts, read again (migration 20270101003200, outbox_facts). */
  payload: Record<string, unknown>;
  shop_name: string;
  /** BCP 47, the customer's or the shop's. */
  language: string | null;
  /** Empty: nobody to send to. */
  to: string[];
  /** The shop's address, for a customer message (decision 16). */
  reply_to: string | null;
  /** A retry's: sent exactly so. Null on a first try. */
  words: SentWords | null;
};

/** May this message go? Only a yes sends. */
export type StartAnswer =
  | { ok: true; message: StartedMessage }
  /** Another run's by now, or its row is locked: left alone. */
  | { ok: false; reason: "stale_claim" | "busy" }
  /** Ended by the database, never sent. `why`: see start_outbox_send(). */
  | {
      ok: false;
      reason: "ended";
      status: "expired" | "cancelled" | "failed";
      why: string | null;
    };

export type Outcome =
  | { outcome: "sent" }
  | { outcome: "retry"; retryAt: Date; error: string }
  | { outcome: "failed"; error: string };

/** How long a call to the database may take before it is given up. */
export type CallLimit = { timeoutMs: number };

/** Where the sender reads and records messages. Every call may throw. */
export interface OutboxStore {
  claim(
    options: {
      limit: number;
      now: Date;
      leaseSeconds: number;
      tenantId?: string;
    } & CallLimit,
  ): Promise<ClaimResult>;
  /** Asked just before each send. */
  start(
    id: number,
    attempt: number,
    options: { now: Date } & CallLimit,
  ): Promise<StartAnswer>;
  /** Keeps a first try's words before the provider gets them. False: not ours any more, don't send. */
  keep(
    id: number,
    attempt: number,
    words: SentWords,
    options: { now: Date } & CallLimit,
  ): Promise<boolean>;
  /** Records the outcome. False: another run took the message over, and its outcome counts. */
  finish(
    id: number,
    attempt: number,
    outcome: Outcome,
    options: CallLimit,
  ): Promise<boolean>;
}

/** An email, worded and addressed. */
export type Email = {
  from: string;
  to: string[];
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
  /** A PDF, in base64. */
  attachment?: { name: string; content: string };
  /**
   * The same for every attempt at one outbox message
   * (`outbox-<environment>-<id>`, config.ts): a provider that has already
   * accepted it answers the first result again and sends nothing (Resend
   * keeps a key for 24 hours).
   */
  idempotencyKey: string;
};

export type SendLimits = {
  /** Give up on the provider after this long (the request is aborted). */
  timeoutMs: number;
};

/**
 * Whatever sends an email. Throws when it could not, or it timed out; a
 * KeyUsedError (transport.ts) when the provider knows the key with other words.
 */
export interface EmailTransport {
  send(email: Email, limits: SendLimits): Promise<{ id: string }>;
}
