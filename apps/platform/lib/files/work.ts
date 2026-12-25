import type { FilesConfig } from "./config";
import type { FilesDb } from "./connect";
import { checkConnection, FOLDER_KINDS, type DueConnection } from "./drive-check";
import { withDeadline } from "./deadline";
import type { Fetch } from "./google";
import { afterRemoval404, askTopFolder, driveFor, withItsFolders } from "./session";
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
  /** Due, and not asked: its Drive was silent earlier in the same run. */
  skipped: number;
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
    until = Date.now() + budgetMs,
    silent = new Set<string>(),
  }: {
    /** Only this shop, now (after a connect), whenever it was last checked. */
    tenantId?: string;
    limit?: number;
    budgetMs?: number;
    /** The run's deadline, as a time: no check starts after it, and every call to Google is cut off at it. */
    until?: number;
    /** The shops whose Drive was silent in this run: not asked again, and added to. */
    silent?: Set<string>;
  } = {},
): Promise<ChecksReport> {
  const report: ChecksReport = { tried: 0, ok: 0, disconnected: 0, noAnswer: 0, unreadable: 0, skipped: 0, failed: false };
  const capped = withDeadline(fetcher, until);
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

    // Silent once in this run: not asked again. The database rests it for 5
    // minutes, and the next run takes it up.
    if (silent.has(connection.tenant_id)) {
      report.skipped += 1;
      continue;
    }
    report.tried += 1;
    const checked = await checkConnection(config, capped, connection);
    if (checked.outcome === "no_answer") {
      report.noAnswer += 1;
      silent.add(connection.tenant_id);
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
 * - 404: believed only if the top folder that file was sent under (noted
 *   on its row) answers, asked after the 404 and never remembered from
 *   earlier in the run. Otherwise nothing changes: the upload is not
 *   "failed", and a file to delete stays under "Still to delete". The
 *   database checks the folder named against the row's own.
 * - It has the file and does not say its size or checksum: no answer yet.
 * - It has the file, and the file's folder or top folder is in the bin or
 *   gone: the file is in the bin, whatever its own answer says (that is
 *   late). One of them silent: no answer yet.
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

/** Every fourth turn of a run asks for an upload first. */
const UPLOAD_TURN = 4;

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
    until = Date.now() + budgetMs,
    silent = new Set<string>(),
    closed = new Set<string>(),
  }: {
    tenantId?: string;
    recordKind?: string;
    recordId?: string;
    limit?: number;
    budgetMs?: number;
    /** The run's deadline, as a time: no file is started after it, and every call to Google is cut off at it. */
    until?: number;
    /** The shops whose Drive was silent in this run: in a run over every shop their files are left out; it is added to. */
    silent?: Set<string>;
    /** Added to: the ids of the files this run closed as deleted. They are for the caller, never in the report. */
    closed?: Set<string>;
  } = {},
): Promise<FileWorkReport> {
  const capped = withDeadline(fetcher, until);
  const report: FileWorkReport = { tried: 0, finished: 0, failed: 0, deleted: 0, stillToDelete: 0, leftAlone: 0, stopped: false };
  /**
   * Shops whose files are left out for the rest of this run, without their
   * Drive having been silent: a removal was refused, or there is no way in
   * (access removed, blocked). Their daily check still runs in this run: it
   * is the check that says a shop is disconnected.
   */
  const refusing = new Set<string>();
  /** One sign-in at Google per shop and run. */
  const sessions = new Map<string, Awaited<ReturnType<typeof driveFor>>>();

  for (let round = 0; round < limit && Date.now() < until; round += 1) {
    const next = await db.rpc("next_file_work", {
      p_secret: config.dbSecret,
      ...(tenantId ? { p_tenant_id: tenantId } : {}),
      ...(recordKind ? { p_record_kind: recordKind } : {}),
      ...(recordId ? { p_record_id: recordId } : {}),
      // The timer's run over every shop leaves a silent shop out. A run for one
      // shop (a record's page, "Check now", a delete) goes on with that shop's
      // other files: one stuck file never holds the others back, and the
      // run's deadline bounds it.
      ...(!tenantId && silent.size + refusing.size > 0 ? { p_skip_tenant_ids: [...silent, ...refusing] } : {}),
      // Every fourth turn is an upload's, if one waits: deletions that are
      // refused again and again never keep a photo from being finished.
      ...(round % UPLOAD_TURN === UPLOAD_TURN - 1 ? { p_uploads_first: true } : {}),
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
      session = await driveFor(config, capped, shop, answer.token);
      sessions.set(shop, session);
    }
    // No way into this shop's Drive (silent, access removed, blocked, a token
    // we can't open): its other files would get the same answer in this run.
    if (!session.ok) (session.reason === "no_answer" ? silent : refusing).add(shop);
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
      const outcome = removed.ok
        ? { p_outcome: "gone" }
        : removed.reason === "not_found"
          ? await afterRemoval404(session.api, rootFolderId)
          : { p_outcome: "still_there", p_problem: removed.reason === "no_answer" ? "no_answer" : "refused" };
      // Silence, also from the top folder, or a refusal: this shop is left out for the rest of the run.
      if ("p_problem" in outcome) {
        if (outcome.p_problem === "no_answer" || outcome.p_problem === "folder_unreadable") silent.add(shop);
        else if (outcome.p_problem === "refused") refusing.add(shop);
      }
      const told = await call("finish_delete", outcome);
      if (!told) return { ...report, stopped: true };
      // "Gone" closes a row only 5 minutes after its last send (the database's rule).
      if (told.state === "deleted") {
        report.deleted += 1;
        closed.add(file.id);
      }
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
      const seen = await withItsFolders(session.api, held.value, folderId, rootFolderId);
      if (seen.silent) silent.add(shop);
      const told = await call("finish_upload", seenInDrive(seen.file));
      if (!told) return { ...report, stopped: true };
      if (told.state === "ready") report.finished += 1;
      else if (told.remove === true) {
        const gone = await removeNow(config, db, session.api, file.id, file.drive_file_id, rootFolderId);
        if (gone) {
          report.deleted += 1;
          closed.add(file.id);
        }
        else report.stillToDelete += 1;
      } else report.leftAlone += 1;
      continue;
    }
    if (held.reason === "not_found" && (await askTopFolder(session.api, rootFolderId)) === "readable") {
      const told = await call("finish_upload", { p_outcome: "not_there", p_readable_root: rootFolderId });
      if (!told) return { ...report, stopped: true };
      if (told.state === "failed") report.failed += 1;
      else report.leftAlone += 1;
      continue;
    }
    if (held.reason === "no_answer") silent.add(shop);
    report.leftAlone += 1;
  }
  return report;
}

/**
 * The timer's whole run (the review of 24 Dec 2026, point 5). The file work
 * first, and in it deletions before uploads (the database's order): a
 * passport that should be gone never waits behind a check. Then the daily
 * checks. One deadline for all of it, which also cuts off every single call
 * to Google; the file work stops taking new files after its share, so the
 * checks always get some of the time. A shop whose Drive was silent once,
 * refused a removal or could not be entered is left out for the rest of the
 * run (a silent one: files and check alike), and every fourth turn of the
 * file work asks for an upload first.
 *
 * Counts only.
 */
export async function runStorageWork(
  config: FilesConfig,
  fetcher: Fetch,
  db: FilesDb,
  { budgetMs = 20_000, filesShareMs = 12_000 }: { budgetMs?: number; filesShareMs?: number } = {},
): Promise<{ files: FileWorkReport; checks: ChecksReport }> {
  const until = Date.now() + budgetMs;
  const silent = new Set<string>();
  const files = await runFileWork(config, fetcher, db, { limit: 40, until: Math.min(until, Date.now() + filesShareMs), silent });
  const checks = await runDriveChecks(config, fetcher, db, { until, silent });
  return { files, checks };
}
