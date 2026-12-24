import "server-only";
import type { createClient } from "@mango/db/platform-server";
import { nameOf } from "./customer-choices";
import {
  isMergeDetail,
  isMergeReason,
  mergeDetails,
  mergeReasonOfError,
  readReasonOfError,
  type MergeDetail,
  type MergeRead,
  type MergeRefusal,
  type MergeSide,
} from "./customer-merge";

/**
 * The merge page's read and its one write, as the signed-in member (the
 * database checks the role again). As in customers-data.ts, a refusal or an
 * error is an answer, never thrown, and only an error's code is logged.
 */
type Client = Awaited<ReturnType<typeof createClient>>;

const columns =
  "id, full_name, phone, email, line_id, nationality, language, local_address, notes, tags, do_not_rent, do_not_rent_reason, archived_at, updated_at, merged_into_id, anonymised_at, marketplace_account_id";

/**
 * Both customers in one read, in the caller's own shop, with how many orders
 * each has: every one, drafts and archived ones too, as the merge moves them.
 * A read that fails is read_failed: it never says whether they were merged.
 */
export async function readMergePair(
  db: Client,
  tenantId: string,
  fromId: string,
  otherId: string,
  locale: string,
): Promise<MergeRead> {
  const ids = [fromId, otherId].map((id) => id.toLowerCase());
  const orders = (id: string) =>
    db
      .from("orders")
      .select("id", { count: "exact", head: true })
      .eq("tenant_id", tenantId)
      .eq("customer_id", id);
  const [both, ...counted] = await Promise.all([
    db.from("customers").select(columns).eq("tenant_id", tenantId).in("id", ids),
    orders(ids[0]),
    orders(ids[1]),
  ]);
  if (both.error) return { ok: false, reason: readReasonOfError(both.error) };
  const rows = ids.map((id) => both.data.find((row) => row.id === id));
  if (rows.some((row) => !row)) return { ok: false, reason: "not_found" };
  for (const row of rows)
    if (row!.merged_into_id)
      return {
        ok: false,
        reason: ids.includes(row!.merged_into_id) ? "merged_here" : "merged",
        mergedInto: row!.merged_into_id,
      };
  if (rows.some((row) => row!.anonymised_at)) return { ok: false, reason: "anonymised" };
  for (const { count, error } of counted)
    // A head request's error can come with no code: no count is no page.
    if (error || count === null) {
      console.error("customer call failed", "merge: orders", error?.code ?? "");
      return { ok: false, reason: "read_failed" };
    }
  const sides = rows.map((found, i): MergeSide => {
    const row = found!;
    const details = Object.fromEntries(
      mergeDetails.map((field) => [field, row[field]]),
    ) as Record<MergeDetail, string | null>;
    return {
      id: row.id,
      updatedAt: row.updated_at,
      details,
      shown: {
        ...details,
        nationality: nameOf(row.nationality, "region", locale),
        language: nameOf(row.language, "language", locale),
      },
      archived: row.archived_at !== null,
      doNotRent: row.do_not_rent,
      reason: row.do_not_rent_reason,
      hasNotes: !!row.notes,
      hasTags: row.tags.length > 0,
      hasAccount: row.marketplace_account_id !== null,
      orders: counted[i].count!,
    };
  });
  return { ok: true, sides: [sides[0], sides[1]] };
}

export type MergeRequest = {
  keepId: string;
  mergeId: string;
  /** What the page showed of each, exactly as the database sent it. */
  keepUpdatedAt: string;
  mergeUpdatedAt: string;
  /** The details that were shown as lost and ticked. */
  accepted: readonly MergeDetail[];
};

type Answer = {
  ok: boolean;
  reason?: unknown;
  customer_id?: string;
  merged_into?: string;
  fields?: unknown;
};

/**
 * Merges `mergeId` into `keepId`. The database is first asked with nothing
 * accepted, so it says what would be lost; only when every detail it names
 * was ticked is it asked again with accept_lost. In between nothing can
 * change unseen: both calls name the same updated_at of each customer.
 */
export async function sendMerge(
  db: Client,
  tenantId: string,
  { keepId, mergeId, keepUpdatedAt, mergeUpdatedAt, accepted }: MergeRequest,
): Promise<{ ok: true } | MergeRefusal> {
  const ask = async (acceptLost: boolean): Promise<{ ok: true } | MergeRefusal> => {
    const { data, error } = await db.rpc("merge_customers", {
      p_tenant_id: tenantId,
      p_request: {
        keep_id: keepId,
        merge_id: mergeId,
        keep_updated_at: keepUpdatedAt,
        merge_updated_at: mergeUpdatedAt,
        accept_lost: acceptLost,
      },
    });
    if (error) return { ok: false, reason: mergeReasonOfError(error) };
    const answer = data as unknown as Answer | null;
    // Not what merge_customers() answers: something else did, so it is not known.
    if (typeof answer?.ok !== "boolean") return { ok: false, reason: "no_answer" };
    if (answer.ok) return { ok: true };
    if (answer.reason === "merged") {
      const into = answer.merged_into;
      // A second press, or one after a lost answer: it is done.
      if (answer.customer_id === mergeId && into === keepId) return { ok: true };
      return {
        ok: false,
        reason: answer.customer_id === keepId && into === mergeId ? "merged_here" : "merged",
        ...(into ? { mergedInto: into } : {}),
      };
    }
    if (answer.reason === "details_lost") {
      const fields = Array.isArray(answer.fields) ? answer.fields : [];
      // One with no name here couldn't be shown, so it can't be accepted.
      if (fields.length === 0 || !fields.every(isMergeDetail)) {
        console.error("customer call failed", "merge_customers", "unknown detail");
        return { ok: false, reason: "server_error" };
      }
      return { ok: false, reason: "details_lost", fields };
    }
    return { ok: false, reason: isMergeReason(answer.reason) ? answer.reason : "server_error" };
  };
  const first = await ask(false);
  if (first.ok || first.reason !== "details_lost") return first;
  return first.fields!.every((field) => accepted.includes(field)) ? ask(true) : first;
}
