import "server-only";
import { runAgreementCopies, type CopiesReport } from "./agreement-copy";
import type { FilesConfig } from "./config";
import type { FilesDb } from "./connect";
import type { Fetch } from "./google";
import { runDriveChecks, runFileWork, type ChecksReport, type FileWorkReport } from "./work";

/**
 * The timer's whole run (the review of 24 Dec 2026, point 5). The file work
 * first, and in it deletions before uploads (the database's order): a
 * passport that should be gone never waits behind a check. Then the copies
 * of signed agreements that are still to be made, some at a time. Then the
 * daily checks. One deadline for all of it, which also cuts off every single call
 * to Google; the file work and the copies stop after their share, so the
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
  { budgetMs = 20_000, filesShareMs = 10_000, copiesUntilMs = 16_000 }: { budgetMs?: number; filesShareMs?: number; copiesUntilMs?: number } = {},
): Promise<{ files: FileWorkReport; copies: CopiesReport; checks: ChecksReport }> {
  const from = Date.now();
  const until = from + budgetMs;
  const silent = new Set<string>();
  const files = await runFileWork(config, fetcher, db, { limit: 40, until: Math.min(until, Date.now() + filesShareMs), silent });
  const copies = await runAgreementCopies(config, fetcher, db, { until: Math.min(until, from + copiesUntilMs), silent });
  const checks = await runDriveChecks(config, fetcher, db, { until, silent });
  return { files, copies, checks };
}
