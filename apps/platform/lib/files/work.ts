import type { FilesConfig } from "./config";
import type { FilesDb } from "./connect";
import { checkConnection, FOLDER_KINDS, type DueConnection } from "./drive-check";
import type { Fetch } from "./google";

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
