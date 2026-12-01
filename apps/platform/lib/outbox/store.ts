import "server-only";
/**
 * The outbox in the database, for the sender: the service role's two calls
 * of migration 20261205000100 (claim_outbox_messages,
 * finish_outbox_message). Server only: it uses the service-role client.
 */
import { createAdminClient } from "@mango/db/admin";
import type { ClaimResult, OutboxStore } from "./types";

export function databaseOutboxStore(): OutboxStore {
  const db = createAdminClient().schema("platform");
  return {
    async claim({ limit, now, leaseSeconds, tenantId }) {
      const { data, error } = await db.rpc("claim_outbox_messages", {
        p_limit: limit,
        p_now: now.toISOString(),
        p_lease_seconds: leaseSeconds,
        ...(tenantId ? { p_tenant_id: tenantId } : {}),
      });
      if (error) throw new Error(`claim_outbox_messages: ${error.message}`);
      return data as unknown as ClaimResult;
    },
    async finish(id, attempt, outcome) {
      const { data, error } = await db.rpc("finish_outbox_message", {
        p_id: id,
        p_attempt: attempt,
        p_outcome: outcome.outcome,
        ...(outcome.outcome === "retry"
          ? { p_retry_at: outcome.retryAt.toISOString() }
          : {}),
        ...(outcome.outcome !== "sent" ? { p_error: outcome.error } : {}),
      });
      if (error) throw new Error(`finish_outbox_message: ${error.message}`);
      const answer = data as unknown as { ok: boolean; reason?: string };
      // Another run took the message over after this one's lease ran out:
      // its outcome is the one that counts.
      if (!answer.ok && answer.reason !== "stale_claim")
        throw new Error(`finish_outbox_message: ${JSON.stringify(answer)}`);
    },
  };
}
