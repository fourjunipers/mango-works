import { filesConfig, timerPassword } from "@/lib/files/config";
import { answer, notHere, sameText, serverDb } from "@/lib/files/requests";
import { runDriveChecks, runFileWork } from "@/lib/files/work";

/**
 * File storage's hourly work: the daily check of the connections that are
 * due (part 1), then the files (part 2): uploads whose answer was lost are
 * finished, and what is marked "to delete" is removed from Drive. Called by netlify/functions/storage-work.mts with the
 * timer's password, which both sides derive from FILES_DB_SECRET. While file
 * storage is off: 404, and nothing is read.
 *
 * The answer is counts only.
 */
export async function POST(request: Request) {
  const config = filesConfig();
  if (!config) return notHere();
  const given = request.headers.get("authorization") ?? "";
  if (!sameText(given, `Bearer ${timerPassword(config)}`)) return new Response(null, { status: 401 });
  const db = serverDb();
  const checks = await runDriveChecks(config, fetch, db);
  const files = await runFileWork(config, fetch, db, { limit: 40, budgetMs: 10_000 });
  return answer({ checks, files });
}
