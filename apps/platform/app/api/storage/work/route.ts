import { filesConfig, timerPassword } from "@/lib/files/config";
import { answer, notHere, sameText, serverDb } from "@/lib/files/requests";
import { runDriveChecks } from "@/lib/files/work";

/**
 * File storage's hourly work (part 1: the daily check of the connections
 * that are due). Called by netlify/functions/storage-work.mts with the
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
  return answer({ checks: await runDriveChecks(config, fetch, serverDb()) });
}
