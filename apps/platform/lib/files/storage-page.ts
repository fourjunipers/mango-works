import type { FilesConfig } from "./config";
import type { FilesDb } from "./connect";
import { filesStillToDelete } from "./delete";
import type { Fetch } from "./google";
import { runDriveChecks, runFileWork } from "./work";

/**
 * What Settings › File storage asks of the database (the building plan,
 * revision 2, sections 3 and 4). Who may see or do what is the database's to
 * say: these only hand its answers on, as our own words.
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
  /** Staff: connected or not ("Ask the owner"). */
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
      /** Marked, and still in Drive: all of the shop's, not only those this run was handed. */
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
  const waiting = await filesStillToDelete(member, tenantId);
  if (files.stopped || checks.failed || !waiting.ok) return { ok: false, reason: "failed" };
  return {
    ok: true,
    finished: files.finished,
    deleted: files.deleted,
    stillToDelete: waiting.files.length,
    connection: checks.disconnected > 0 ? "disconnected" : checks.ok > 0 ? "ok" : checks.tried === 0 ? "just_checked" : "no_answer",
  };
}
