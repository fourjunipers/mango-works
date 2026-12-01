/**
 * The outbox as the sender sees it (Phase 3 stage 8, migration
 * 20261205000100_platform_order_jobs; docs/phase-3-plan.md §3.6).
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
] as const;
export type OutboxKind = (typeof outboxKinds)[number];

/** One message the sender has claimed (platform.claim_outbox_messages). */
export type ClaimedMessage = {
  id: number;
  tenant_id: string;
  kind: OutboxKind;
  channel: "email" | "line";
  recipient: "shop" | "customer";
  /** This claim's attempt number: 1 for the first try. */
  attempt: number;
  due_at: string;
  /** The facts the job queued (see the migration's section 6). */
  payload: Record<string, unknown>;
  shop_name: string;
  /** BCP 47, the customer's or the shop's. */
  language: string | null;
  /** Addresses read when claimed. Empty: nobody to send to. */
  to: string[];
  /** The shop's address, for a customer message (decision 16). */
  reply_to: string | null;
};

export type ClaimResult = { expired: number; messages: ClaimedMessage[] };

export type Outcome =
  | { outcome: "sent" }
  | { outcome: "retry"; retryAt: Date; error: string }
  | { outcome: "failed"; error: string };

/** Where the sender reads and records messages. */
export interface OutboxStore {
  claim(options: {
    limit: number;
    now: Date;
    leaseSeconds: number;
    tenantId?: string;
  }): Promise<ClaimResult>;
  finish(id: number, attempt: number, outcome: Outcome): Promise<void>;
}

/** An email, worded and addressed. */
export type Email = {
  from: string;
  to: string[];
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
};

/** Whatever sends an email. Throws when it could not. */
export interface EmailTransport {
  send(email: Email): Promise<{ id: string }>;
}
