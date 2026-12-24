import type { FilesConfig } from "./config";
import type { FilesDb } from "./connect";
import type { Drive } from "./drive";
import { checkConnection, FOLDER_KINDS, type DueConnection } from "./drive-check";
import type { Fetch } from "./google";
import { driveFor, topFolderReadable } from "./session";
import { removeNow, seenInDrive } from "./upload";

/**
 * The timer's work for file storage, part 1: the daily check of the
 * connections that are due (the building plan, revision 2, section 4). Part
 * 2 adds the work list of the files.
 *
 * `db`: our server, on schema public, with no person. The database hands out
 * one due connection at a time and rests it for 5 minutes, so two timers at
 * once never check the same shop, and a check that died is tried again.
 * What Google answered is saved by drive_checked(), which changes nothing if
 * the shop's token is another one by then.
 *
 * Counts only: no shop, no token and nothing Google said is in the report.
 */
export type ChecksReport = {
  tried: number;
  ok: number;
  disconnected: number;
  noAnswer: number;
  unreadable: number;
  /** The database refused or failed: the run stopped there. */
  failed: boolean;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function dueConnection(value: unknown): DueConnection | null {
  if (typeof value !== "object" || value === null) return null;
  const c = value as Record<string, unknown>;
  if (typeof c.tenant_id !== "string" || !UUID.test(c.tenant_id)) return null;
  if (typeof c.token !== "string" || typeof c.account_id !== "string") return null;
  const folders: DueConnection["folder_ids"] = {};
  const given = (typeof c.folder_ids === "object" && c.folder_ids !== null ? c.folder_ids : {}) as Record<string, unknown>;
  for (const kind of FOLDER_KINDS) {
    const id = given[kind];
    if (typeof id === "string") folders[kind] = id;
  }
  return {
    tenant_id: c.tenant_id,
    token: c.token,
    account_id: c.account_id,
    root_folder_id: typeof c.root_folder_id === "string" ? c.root_folder_id : null,
    folder_ids: folders,
  };
}

export async function runDriveChecks(
  config: FilesConfig,
  fetcher: Fetch,
  db: FilesDb,
  {
    tenantId,
    limit = 10,
    budgetMs = 15_000,
  }: {
    /** Only this shop, now (after a connect), whenever it was last checked. */
    tenantId?: string;
    limit?: number;
    budgetMs?: number;
  } = {},
): Promise<ChecksReport> {
  const report: ChecksReport = { tried: 0, ok: 0, disconnected: 0, noAnswer: 0, unreadable: 0, failed: false };
  const until = Date.now() + budgetMs;
  const rounds = tenantId ? 1 : limit;

  for (let round = 0; round < rounds && Date.now() < until; round += 1) {
    const next = await db.rpc("next_drive_check", {
      p_secret: config.dbSecret,
      ...(tenantId ? { p_tenant_id: tenantId } : {}),
    });
    const answer = (next.data ?? {}) as { ok?: unknown; connection?: unknown };
    if (next.error || answer.ok !== true) return { ...report, failed: true };
    if (answer.connection === null || answer.connection === undefined) break;
    const connection = dueConnection(answer.connection);
    if (!connection) return { ...report, failed: true };

    report.tried += 1;
    const checked = await checkConnection(config, fetcher, connection);
    if (checked.outcome === "no_answer") {
      report.noAnswer += 1;
      continue;
    }
    if (checked.outcome === "unreadable") {
      // Not ours to judge here: nothing is changed, and it is tried again.
      report.unreadable += 1;
      continue;
    }
    const saved = await db.rpc("drive_checked", {
      p_secret: config.dbSecret,
      p_tenant_id: connection.tenant_id,
      // The token the check asked with: a newer connection is left alone.
      p_token: connection.token,
      p_outcome: checked.outcome,
      ...(checked.outcome === "disconnected"
        ? { p_reason: checked.reason }
        : {
            ...(checked.full ? { p_reason: "full" } : {}),
            ...(checked.rootFolderId ? { p_root_folder_id: checked.rootFolderId } : {}),
            ...(checked.folderIds ? { p_folder_ids: checked.folderIds } : {}),
            ...(checked.newToken ? { p_new_token: checked.newToken } : {}),
          }),
    });
    if (saved.error || (saved.data as { ok?: unknown } | null)?.ok !== true) return { ...report, failed: true };
    if (checked.outcome === "ok") report.ok += 1;
    else report.disconnected += 1;
  }
  return report;
}

/**
 * The file work (part 2): finishing uploads whose answer was lost, and
 * removing from Drive what is marked "to delete". For the timer (every
 * shop), "Check now" (one shop) and the opening of a record's page (that
 * record).
 *
 * The database hands out one file at a time, the one tried longest ago, and
 * rests it for 5 minutes after a try, so one stuck file never blocks the
 * others and two runs never take the same file.
 *
 * What Drive says decides, and only what it says:
 * - It has the file: the upload is finished (or, if a check fails, the file
 *   is removed again).
 * - 404: believed only if, in the same run, the app can still read its own
 *   top folder on that connection. Otherwise nothing changes: the upload is
 *   not "failed", and a file to delete stays under "Still to delete".
 * - Silence, a refusal, a token that does not work: nothing is marked failed
 *   or deleted.
 *
 * Counts only: no shop, no id and nothing Google said is in the report.
 */
export type FileWorkReport = {
  tried: number;
  /** Uploads that are ready now. */
  finished: number;
  /** Uploads of which Drive has nothing: "This photo didn't arrive." */
  failed: number;
  /** Removed from Drive. */
  deleted: number;
  /** Marked, and still in Drive after this try. */
  stillToDelete: number;
  /** Nothing could be said: left as it was. */
  leftAlone: number;
  /** The database refused or failed: the run stopped there. */
  stopped: boolean;
};

export async function runFileWork(
  config: FilesConfig,
  fetcher: Fetch,
  db: FilesDb,
  {
    tenantId,
    recordKind,
    recordId,
    limit = 20,
    budgetMs = 15_000,
  }: { tenantId?: string; recordKind?: string; recordId?: string; limit?: number; budgetMs?: number } = {},
): Promise<FileWorkReport> {
  const report: FileWorkReport = { tried: 0, finished: 0, failed: 0, deleted: 0, stillToDelete: 0, leftAlone: 0, stopped: false };
  const until = Date.now() + budgetMs;
  /** One sign-in at Google per shop and run. */
  const sessions = new Map<string, Awaited<ReturnType<typeof driveFor>>>();
  /** "In the same run": asked once per shop. */
  const readable = new Map<string, boolean>();

  for (let round = 0; round < limit && Date.now() < until; round += 1) {
    const next = await db.rpc("next_file_work", {
      p_secret: config.dbSecret,
      ...(tenantId ? { p_tenant_id: tenantId } : {}),
      ...(recordKind ? { p_record_kind: recordKind } : {}),
      ...(recordId ? { p_record_id: recordId } : {}),
    });
    const answer = (next.data ?? {}) as { ok?: unknown; file?: unknown; token?: unknown; root_folder_id?: unknown; folder_id?: unknown };
    if (next.error || answer.ok !== true) return { ...report, stopped: true };
    if (answer.file === null || answer.file === undefined) break;
    const file = answer.file as { id?: unknown; tenant_id?: unknown; state?: unknown; drive_file_id?: unknown };
    if (
      typeof file.id !== "string" ||
      typeof file.tenant_id !== "string" ||
      typeof file.drive_file_id !== "string" ||
      typeof answer.token !== "string"
    )
      return { ...report, stopped: true };
    report.tried += 1;
    const shop = file.tenant_id;
    const rootFolderId = typeof answer.root_folder_id === "string" ? answer.root_folder_id : null;
    const folderId = typeof answer.folder_id === "string" ? answer.folder_id : null;

    let session = sessions.get(shop);
    if (!session) {
      session = await driveFor(config, fetcher, shop, answer.token);
      sessions.set(shop, session);
    }
    const topReadable = async (api: Drive) => {
      let known = readable.get(shop);
      if (known === undefined) {
        known = await topFolderReadable(api, rootFolderId);
        readable.set(shop, known);
      }
      return known;
    };
    const call = async (fn: string, args: Record<string, unknown>) => {
      const done = await db.rpc(fn, { p_secret: config.dbSecret, p_file_id: file.id, ...args });
      return done.error ? null : ((done.data ?? {}) as Record<string, unknown>);
    };

    if (file.state === "to_delete") {
      if (!session.ok) {
        // No way into the Drive now: listed, with why.
        await call("finish_delete", {
          p_outcome: "still_there",
          p_problem: session.reason === "no_answer" ? "no_answer" : "no_drive",
        });
        report.stillToDelete += 1;
        continue;
      }
      const removed = await session.api.remove(file.drive_file_id);
      let gone = removed.ok;
      let problem = "refused";
      if (!removed.ok) {
        if (removed.reason === "not_found") {
          gone = await topReadable(session.api);
          problem = "folder_unreadable";
        } else if (removed.reason === "no_answer") problem = "no_answer";
      }
      const told = await call("finish_delete", gone ? { p_outcome: "gone" } : { p_outcome: "still_there", p_problem: problem });
      if (!told) return { ...report, stopped: true };
      // "Gone" closes a row only 5 minutes after its last send (the database's rule).
      if (gone && told.state === "deleted") report.deleted += 1;
      else report.stillToDelete += 1;
      continue;
    }

    // An upload to finish.
    if (!session.ok) {
      report.leftAlone += 1;
      continue;
    }
    const held = await session.api.get(file.drive_file_id);
    if (held.ok) {
      const told = await call("finish_upload", seenInDrive(held.value, folderId));
      if (!told) return { ...report, stopped: true };
      if (told.state === "ready") report.finished += 1;
      else if (told.remove === true) {
        const gone = await removeNow(config, db, session.api, file.id, file.drive_file_id, rootFolderId);
        if (gone) report.deleted += 1;
        else report.stillToDelete += 1;
      } else report.leftAlone += 1;
      continue;
    }
    if (held.reason === "not_found" && (await topReadable(session.api))) {
      const told = await call("finish_upload", { p_outcome: "not_there", p_root_readable: true });
      if (!told) return { ...report, stopped: true };
      if (told.state === "failed") report.failed += 1;
      else report.leftAlone += 1;
      continue;
    }
    report.leftAlone += 1;
  }
  return report;
}
