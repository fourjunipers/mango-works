import "server-only";
/**
 * The outbox in the database, for the sender: the service role's four calls
 * (claim_outbox_messages, start_outbox_send, keep_outbox_words,
 * finish_outbox_message; migrations 20261205000100 and 20270101003200).
 * Server only: it uses the service-role client.
 */
import { createAdminClient } from "@mango/db/admin";
import type { ClaimResult, OutboxStore, StartAnswer } from "./types";

export function databaseOutboxStore(): OutboxStore {
  const db = createAdminClient().schema("platform");
  // Given up after its time: the run ends on time whatever the database does.
  const within = (timeoutMs: number) =>
    AbortSignal.timeout(Math.max(1, Math.floor(timeoutMs)));
  return {
    async claim({ limit, now, leaseSeconds, tenantId, timeoutMs }) {
      const { data, error } = await db
        .rpc("claim_outbox_messages", {
          p_limit: limit,
          p_now: now.toISOString(),
          p_lease_seconds: leaseSeconds,
          ...(tenantId ? { p_tenant_id: tenantId } : {}),
        })
        .abortSignal(within(timeoutMs));
      if (error) throw new Error(`claim_outbox_messages: ${error.message}`);
      return data as unknown as ClaimResult;
    },
    async start(id, attempt, { now, timeoutMs }) {
      const { data, error } = await db
        .rpc("start_outbox_send", {
          p_id: id,
          p_attempt: attempt,
          p_now: now.toISOString(),
        })
        .abortSignal(within(timeoutMs));
      if (error) throw new Error(`start_outbox_send: ${error.message}`);
      return data as unknown as StartAnswer;
    },
    async keep(id, attempt, words, { now, timeoutMs }) {
      const { data, error } = await db
        .rpc("keep_outbox_words", {
          p_id: id,
          p_attempt: attempt,
          p_words: words,
          p_now: now.toISOString(),
        })
        .abortSignal(within(timeoutMs));
      if (error) throw new Error(`keep_outbox_words: ${error.message}`);
      return (data as unknown as { ok: boolean }).ok === true;
    },
    async finish(id, attempt, outcome, { timeoutMs }) {
      const { data, error } = await db
        .rpc("finish_outbox_message", {
          p_id: id,
          p_attempt: attempt,
          p_outcome: outcome.outcome,
          ...(outcome.outcome === "retry"
            ? { p_retry_at: outcome.retryAt.toISOString() }
            : {}),
          ...(outcome.outcome !== "sent" ? { p_error: outcome.error } : {}),
        })
        .abortSignal(within(timeoutMs));
      if (error) throw new Error(`finish_outbox_message: ${error.message}`);
      const answer = data as unknown as { ok: boolean; reason?: string };
      // Another run took the message over after this one's lease ran out:
      // its outcome is the one that counts.
      if (!answer.ok && answer.reason !== "stale_claim")
        throw new Error(`finish_outbox_message: ${JSON.stringify(answer)}`);
      return answer.ok;
    },
  };
}
