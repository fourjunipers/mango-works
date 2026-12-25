import "server-only";
import type { createClient } from "@mango/db/platform-server";
import { nameOf } from "./customer-choices";
import {
  isMergeField,
  isMergeReason,
  sameNumber,
  mergeDetails,
  mergeReasonOfError,
  readReasonOfError,
  type MergeDetail,
  type MergeField,
  type MergeNumber,
  type MergeRead,
  type MergeRefusal,
  type MergeSide,
} from "./customer-merge";
import { customerCall } from "./customers-data";
import { filesConfig } from "./files/config";
import type { FilesDb } from "./files/connect";
import { shownNumber } from "./files/customer-number";
import { inDriveCount, recordFiles } from "./files/delete";

/**
 * The merge page's read and its one write, as the signed-in member (the
 * database checks the role again). As in customers-data.ts, a refusal or an
 * error is an answer, never thrown, and only an error's code is logged.
 */
type Client = Awaited<ReturnType<typeof createClient>>;

const columns =
  "id, full_name, phone, email, line_id, nationality, language, local_address, notes, tags, do_not_rent, do_not_rent_reason, archived_at, updated_at, merged_into_id, anonymised_at, marketplace_account_id";
/** With the passport number, locked: not read while file storage is off for the site. */
const withNumber = `${columns}, passport_number` as const;

const numberOfRow = (tenantId: string, stored: string | null): MergeNumber => {
  const { number, unreadable } = shownNumber(tenantId, stored);
  return unreadable ? { state: "unreadable" } : number === null ? { state: "none" } : { state: "read", number };
};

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
  const on = filesConfig() !== null;
  const photosOf = async (id: string) =>
    on ? recordFiles(db as unknown as FilesDb, tenantId, "customer", id) : null;
  const [both, photos, ...counted] = await Promise.all([
    db
      .from("customers")
      .select(on ? withNumber : (columns as typeof withNumber))
      .eq("tenant_id", tenantId)
      .in("id", ids),
    Promise.all(ids.map(photosOf)),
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
  if (photos.some((list) => list && !list.ok)) {
    console.error("customer call failed", "merge: photos");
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
      ...(on
        ? {
            number: numberOfRow(tenantId, row.passport_number),
            photos: photos[i]?.ok ? inDriveCount(photos[i].files) : 0,
          }
        : {}),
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
  accepted: readonly MergeField[];
  /** Whose passport number stays, when both have one: the id of one of the two. */
  numberOf?: string;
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
 *
 * Two passport numbers: the database keeps the kept customer's. When the
 * person chose the other one, it is first saved on the kept customer (the
 * locked text as it is: it is bound to the shop, not to a customer), then
 * the two are merged. By then the database has said that nothing else stands
 * in the way, so a refusal after that is a busy row or somebody's change:
 * the kept customer's own number is put back. If even that fails, or our
 * server stops in between, both customers hold the number that was chosen:
 * the one that is lost is the one the person gave up. When it couldn't be
 * put back the answer says so (`numberChanged`). A later database part is to
 * let merge_customers() take the choice itself, in one step
 * (docs/PROGRESS.md, "Photos of a customer's documents").
 */
export async function sendMerge(
  db: Client,
  tenantId: string,
  { keepId, mergeId, keepUpdatedAt, mergeUpdatedAt, accepted, numberOf }: MergeRequest,
): Promise<{ ok: true } | MergeRefusal> {
  const ask = async (acceptLost: boolean, keptAt = keepUpdatedAt): Promise<{ ok: true } | MergeRefusal> => {
    const { data, error } = await db.rpc("merge_customers", {
      p_tenant_id: tenantId,
      p_request: {
        keep_id: keepId,
        merge_id: mergeId,
        keep_updated_at: keptAt,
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
      const said: unknown[] = Array.isArray(answer.fields) ? answer.fields : [];
      // Two keys while a key change runs: our server compares the two itself.
      const fields = said.map((field) =>
        field === "passport_number_not_compared" ? "passport_number" : field,
      );
      // One with no name here couldn't be shown, so it can't be accepted.
      if (fields.length === 0 || !fields.every(isMergeField)) {
        console.error("customer call failed", "merge_customers", "unknown detail");
        return { ok: false, reason: "server_error" };
      }
      return { ok: false, reason: "details_lost", fields };
    }
    return { ok: false, reason: isMergeReason(answer.reason) ? answer.reason : "server_error" };
  };
  const first = await ask(false);
  if (first.ok || first.reason !== "details_lost") return first;
  const ticked = (fields: readonly MergeField[]) => fields.every((field) => accepted.includes(field));
  // Without a passport number in it, or while the page can't ask about one:
  // every detail named has to be ticked.
  if (!filesConfig() || !first.fields!.includes("passport_number"))
    return ticked(first.fields!) ? ask(true) : first;

  const others = first.fields!.filter((field) => field !== "passport_number");
  const refused = (askNumber: boolean): MergeRefusal => ({
    ok: false,
    reason: "details_lost",
    fields: others,
    ...(askNumber ? { askNumber } : {}),
  });
  const { data, error } = await db
    .from("customers")
    .select("id, passport_number")
    .eq("tenant_id", tenantId)
    .in("id", [keepId, mergeId]);
  // Nothing was written yet: a read that failed says no more than that.
  if (error) {
    console.error("customer call failed", "merge: numbers", error.code ?? "");
    return { ok: false, reason: "server_error" };
  }
  const storedOf = (id: string) => data.find((row) => row.id === id.toLowerCase())?.passport_number ?? null;
  const [kept, other] = [storedOf(keepId), storedOf(mergeId)];
  const same = sameNumber(numberOfRow(tenantId, kept), numberOfRow(tenantId, other));
  if (!same && numberOf !== keepId && numberOf !== mergeId) return refused(true);
  if (!ticked(others)) return refused(false);
  if (same || numberOf === keepId) return ask(true);

  const put = (expected: string, stored: string | null) =>
    customerCall<{ updated_at: string }>(db, "save_customer", {
      p_tenant_id: tenantId,
      p_customer: { id: keepId, expected_updated_at: expected, passport_number: stored },
    });
  const moved = await put(keepUpdatedAt, other);
  if (!moved.ok)
    return { ok: false, reason: isMergeReason(moved.reason) ? moved.reason : "server_error" };
  const answer = await ask(true, moved.updated_at);
  // No answer: they may be one already, with the number that was chosen.
  if (!answer.ok && answer.reason !== "no_answer") {
    const back = await put(moved.updated_at, kept);
    if (!back.ok) {
      console.error("customer call failed", "merge: number back", back.reason);
      return { ...answer, numberChanged: true };
    }
  }
  return answer;
}
