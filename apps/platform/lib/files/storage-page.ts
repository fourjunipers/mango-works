import type { FilesConfig } from "./config";
import type { FilesDb } from "./connect";
import type { Fetch } from "./google";
import { runDriveChecks, runFileWork } from "./work";
import { isOrderTryAgain } from "../try-again";

/**
 * What Settings › Files and the receipts on a job ask of the database (the
 * building plan, revision 2, sections 3, 4 and 8; migration
 * 20270101003130). Who may see or do what is the database's to say: these
 * only hand its answers on, as our own words.
 */
export type DriveStatus =
  /** Owner and manager: the state in full. */
  | {
      ok: true;
      full: true;
      state: "none" | "connected" | "disconnected";
      accountEmail: string | null;
      connectedAt: string | null;
      disconnectedAt: string | null;
      /** owner, revoked, blocked_by_admin */
      disconnectedReason: string | null;
      /** Of a connected Drive: "full". */
      problem: string | null;
      checkedAt: string | null;
      /** Files exist: only the same Google account is accepted. */
      filesExist: boolean;
    }
  /** Staff and mechanic: connected or not ("Ask the owner"). */
  | { ok: true; full: false; connected: boolean }
  | { ok: false; reason: "not_allowed" | "failed" };

const text = (value: unknown) => (typeof value === "string" && value !== "" ? value : null);

/** `db`: the signed-in person, on schema platform. */
export async function driveStatus(db: FilesDb, tenantId: string): Promise<DriveStatus> {
  const { data, error } = await db.rpc("drive_connection_status", { p_tenant_id: tenantId });
  if (error) return { ok: false, reason: "failed" };
  const a = (data ?? {}) as Record<string, unknown>;
  if (a.ok !== true) return { ok: false, reason: a.reason === "not_allowed" ? "not_allowed" : "failed" };
  if (a.state !== "none" && a.state !== "connected" && a.state !== "disconnected")
    return { ok: true, full: false, connected: a.connected === true };
  return {
    ok: true,
    full: true,
    state: a.state,
    accountEmail: text(a.account_email),
    connectedAt: text(a.connected_at),
    disconnectedAt: text(a.disconnected_at),
    disconnectedReason: text(a.disconnected_reason),
    problem: text(a.problem),
    checkedAt: text(a.checked_at),
    filesExist: a.files_exist === true,
  };
}

export type FileWithoutRecord = {
  id: string;
  recordKind: string;
  fileType: string;
  createdAt: string;
  recordGoneAt: string;
};

/** Ready files whose job or vehicle was deleted: owner and manager. */
export async function filesWithoutRecord(
  db: FilesDb,
  tenantId: string,
): Promise<{ ok: true; files: FileWithoutRecord[] } | { ok: false; reason: "not_allowed" | "failed" }> {
  const { data, error } = await db.rpc("files_without_record", { p_tenant_id: tenantId });
  if (error) return { ok: false, reason: "failed" };
  const answer = (data ?? {}) as { ok?: unknown; reason?: unknown; files?: unknown };
  if (answer.ok !== true || !Array.isArray(answer.files))
    return { ok: false, reason: answer.reason === "not_allowed" ? "not_allowed" : "failed" };
  return {
    ok: true,
    files: (answer.files as Record<string, unknown>[]).map((f) => ({
      id: String(f.id),
      recordKind: String(f.record_kind),
      fileType: String(f.file_type),
      createdAt: String(f.created_at),
      recordGoneAt: String(f.record_gone_at),
    })),
  };
}

/** "Leave it in Drive": owner and manager, for a ready file whose record is gone. */
export async function leaveFile(
  db: FilesDb,
  tenantId: string,
  fileId: string,
): Promise<{ ok: true; changed: boolean } | { ok: false; reason: "not_allowed" | "not_found" | "has_record" | "try_again" | "failed" }> {
  const { data, error } = await db.rpc("leave_file", { p_tenant_id: tenantId, p_file_id: fileId });
  if (error) return { ok: false, reason: isOrderTryAgain(error) ? "try_again" : "failed" };
  const answer = (data ?? {}) as Record<string, unknown>;
  if (answer.ok === true) return { ok: true, changed: answer.changed === true };
  if (answer.reason === "not_allowed" || answer.reason === "not_found" || answer.reason === "has_record")
    return { ok: false, reason: answer.reason };
  return { ok: false, reason: "failed" };
}

/**
 * "Check now": what the hourly timer does, for one shop, now. First this
 * shop's files (deletions, then uploads whose answer was lost), then its
 * connection. Owner and manager: the database says so (only they are told
 * the connection's state). Counts only.
 *
 * `member`: the signed-in person, on schema platform. `server`: our server,
 * on schema public.
 */
export type CheckedNow =
  | {
      ok: true;
      /** Uploads that are ready now. */
      finished: number;
      /** Removed from Drive. */
      deleted: number;
      /** Marked, and still in Drive. */
      stillToDelete: number;
      /**
       * The connection after the check: ok, disconnected, no_answer, or
       * just_checked (the database rests a connection for 5 minutes after a
       * try, so Google was not asked about it again).
       */
      connection: "ok" | "disconnected" | "no_answer" | "just_checked";
    }
  | { ok: false; reason: "not_allowed" | "not_connected" | "failed" };

export async function checkNow(
  config: FilesConfig,
  fetcher: Fetch,
  member: FilesDb,
  server: FilesDb,
  tenantId: string,
  budgetMs = 8_000,
): Promise<CheckedNow> {
  const status = await driveStatus(member, tenantId);
  if (!status.ok) return { ok: false, reason: status.reason };
  if (!status.full) return { ok: false, reason: "not_allowed" };
  if (status.state !== "connected") return { ok: false, reason: "not_connected" };
  const until = Date.now() + budgetMs;
  const files = await runFileWork(config, fetcher, server, { tenantId, limit: 20, until: Math.min(until, Date.now() + budgetMs * 0.6) });
  const checks = await runDriveChecks(config, fetcher, server, { tenantId, until });
  if (files.stopped || checks.failed) return { ok: false, reason: "failed" };
  return {
    ok: true,
    finished: files.finished,
    deleted: files.deleted,
    stillToDelete: files.stillToDelete,
    connection: checks.disconnected > 0 ? "disconnected" : checks.ok > 0 ? "ok" : checks.tried === 0 ? "just_checked" : "no_answer",
  };
}
