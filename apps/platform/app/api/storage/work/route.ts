import { filesConfig, timerPassword } from "@/lib/files/config";
import { answer, notHere, sameText, serverDb } from "@/lib/files/requests";
import { runStorageWork } from "@/lib/files/storage-work";

/**
 * File storage's hourly work: first the files (what is marked "to delete"
 * is removed from Drive, then uploads whose answer was lost are finished),
 * then the copies of signed agreements that are still to be made, then the
 * daily check of the connections that are due. One deadline of 20
 * seconds for the whole run, which also cuts off every call to Google; a
 * shop whose Drive is silent is left out for the rest of the run. Called by netlify/functions/storage-work.mts with the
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
  const { files, copies, checks } = await runStorageWork(config, fetch, serverDb());
  return answer({ checks, copies, files });
}
