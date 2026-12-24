import type { FilesDb } from "./connect";
import { isOrderTryAgain } from "../try-again";

/**
 * Deleting a file by hand, and the list "Still to delete" (the building
 * plan, revision 2, section 3). The database marks the file: from that
 * moment it can't be opened and is listed. Removing it from the shop's Drive
 * is the file work's (work.ts), right after the mark and again by the timer
 * until Drive says it is gone.
 */
export type Marked =
  | { ok: true; changed: boolean; state: "to_delete" | "deleted"; recordKind: string; recordId: string }
  | { ok: false; reason: "not_allowed" | "not_found" | "try_again" | "failed" };

const failure = (error: { code?: string }) => (isOrderTryAgain(error) ? ("try_again" as const) : ("failed" as const));

/** `db`: the signed-in person, on schema platform. */
export async function deleteFileByHand(db: FilesDb, tenantId: string, fileId: string): Promise<Marked> {
  const { data, error } = await db.rpc("delete_file", { p_tenant_id: tenantId, p_file_id: fileId });
  if (error) return { ok: false, reason: failure(error) };
  const answer = (data ?? {}) as Record<string, unknown>;
  if (
    answer.ok === true &&
    (answer.state === "to_delete" || answer.state === "deleted") &&
    typeof answer.record_kind === "string" &&
    typeof answer.record_id === "string"
  )
    return {
      ok: true,
      changed: answer.changed === true,
      state: answer.state,
      recordKind: answer.record_kind,
      recordId: answer.record_id,
    };
  if (answer.reason === "not_allowed" || answer.reason === "not_found") return { ok: false, reason: answer.reason };
  return { ok: false, reason: "failed" };
}

/** "I deleted it in Drive myself": owner and manager. Records who said so. */
export async function sayFileGone(
  db: FilesDb,
  tenantId: string,
  fileId: string,
): Promise<
  | { ok: true; changed: boolean }
  /** just_sent: sent less than 5 minutes ago, a send may still arrive in Drive. */
  | { ok: false; reason: "not_allowed" | "not_found" | "not_marked" | "just_sent" | "try_again" | "failed" }
> {
  const { data, error } = await db.rpc("say_file_gone", { p_tenant_id: tenantId, p_file_id: fileId });
  if (error) return { ok: false, reason: failure(error) };
  const answer = (data ?? {}) as Record<string, unknown>;
  if (answer.ok === true) return { ok: true, changed: answer.changed === true };
  if (
    answer.reason === "not_allowed" ||
    answer.reason === "not_found" ||
    answer.reason === "not_marked" ||
    answer.reason === "just_sent"
  )
    return { ok: false, reason: answer.reason };
  return { ok: false, reason: "failed" };
}

export type FileToDelete = {
  id: string;
  recordKind: string;
  recordId: string;
  /** Its record is gone (a deleted job or vehicle). */
  recordGone: boolean;
  fileType: string;
  reason: string;
  deletedAt: string;
  deletedBy: string | null;
  /**
   * Why it is still there, after a try: no_drive, no_answer, refused,
   * folder_unreadable, just_sent, or top_folder_gone (Drive answers 404 for it
   * and for the top folder it was sent under: only "I deleted it in Drive
   * myself" closes it).
   */
  problem: string | null;
};

/** "Still to delete": owner and manager. */
export async function filesStillToDelete(
  db: FilesDb,
  tenantId: string,
): Promise<{ ok: true; files: FileToDelete[] } | { ok: false; reason: "not_allowed" | "failed" }> {
  const { data, error } = await db.rpc("files_to_delete", { p_tenant_id: tenantId });
  if (error) return { ok: false, reason: "failed" };
  const answer = (data ?? {}) as { ok?: unknown; reason?: unknown; files?: unknown };
  if (answer.ok !== true || !Array.isArray(answer.files))
    return { ok: false, reason: answer.reason === "not_allowed" ? "not_allowed" : "failed" };
  return {
    ok: true,
    files: (answer.files as Record<string, unknown>[]).map((f) => ({
      id: String(f.id),
      recordKind: String(f.record_kind),
      recordId: String(f.record_id),
      recordGone: f.record_gone === true,
      fileType: String(f.file_type),
      reason: String(f.delete_reason),
      deletedAt: String(f.deleted_at),
      deletedBy: typeof f.deleted_by === "string" ? f.deleted_by : null,
      problem: typeof f.delete_problem === "string" ? f.delete_problem : null,
    })),
  };
}

export type RecordFile = {
  id: string;
  fileType: string;
  mime: string;
  /** uploading: "still being checked". ready. failed: "This photo didn't arrive." */
  state: "uploading" | "ready" | "failed";
  /** Of a ready file: not_in_drive, in_bin. */
  problem: string | null;
  createdAt: string;
  createdBy: string;
};

/**
 * A record's files, for its page. A customer's: owner, manager and staff. A
 * job's receipts: the roles that see job costs. `canDelete`: whether the
 * database would take this person's "Delete" for a file here.
 */
export async function recordFiles(
  db: FilesDb,
  tenantId: string,
  recordKind: string,
  recordId: string,
): Promise<{ ok: true; canDelete: boolean; files: RecordFile[] } | { ok: false; reason: "not_allowed" | "failed" }> {
  const { data, error } = await db.rpc("record_files", {
    p_tenant_id: tenantId,
    p_record_kind: recordKind,
    p_record_id: recordId,
  });
  if (error) return { ok: false, reason: "failed" };
  const answer = (data ?? {}) as { ok?: unknown; reason?: unknown; files?: unknown; can_delete?: unknown };
  if (answer.ok !== true || !Array.isArray(answer.files))
    return { ok: false, reason: answer.reason === "not_allowed" ? "not_allowed" : "failed" };
  return {
    ok: true,
    canDelete: answer.can_delete === true,
    files: (answer.files as Record<string, unknown>[]).map((f) => ({
      id: String(f.id),
      fileType: String(f.file_type),
      mime: String(f.mime),
      state: f.state === "ready" ? "ready" : f.state === "failed" ? "failed" : "uploading",
      problem: typeof f.problem === "string" ? f.problem : null,
      createdAt: String(f.created_at),
      createdBy: String(f.created_by),
    })),
  };
}
