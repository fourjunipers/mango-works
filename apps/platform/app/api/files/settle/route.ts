import { filesConfig } from "@/lib/files/config";
import { recordFiles } from "@/lib/files/delete";
import { answer, fromOurSite, isSlug, isUuid, memberDb, memberOf, notHere, serverDb } from "@/lib/files/requests";
import { runFileWork } from "@/lib/files/work";

/**
 * "The page opens first and asks Drive afterwards" (file storage, section
 * 3): a record's page calls this once it is on screen, when a photo is
 * still being checked. Our server asks Drive about that record's unfinished
 * files and finishes them. Only somebody who may see the record's files:
 * record_files() is asked as the person first. Counts only. While file
 * storage is off: 404.
 */
export async function POST(request: Request) {
  const config = filesConfig();
  if (!config) return notHere();
  if (!fromOurSite(request, config)) return answer({ ok: false, reason: "not_allowed" }, 403);
  let body: { shop?: unknown; recordKind?: unknown; recordId?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return answer({ ok: false, reason: "bad_input" }, 400);
  }
  const { shop, recordKind, recordId } = body ?? {};
  if (!isSlug(shop) || (recordKind !== "customer" && recordKind !== "maintenance_job") || !isUuid(recordId))
    return answer({ ok: false, reason: "bad_input" }, 400);
  const member = await memberOf(shop);
  if (member instanceof Response) return member;
  const seen = await recordFiles(await memberDb(), member.tenantId, recordKind, recordId);
  if (!seen.ok) return answer(seen, seen.reason === "not_allowed" ? 403 : 503);
  if (!seen.files.some((f) => f.state === "uploading")) return answer({ ok: true, finished: 0, failed: 0 });
  const work = await runFileWork(config, fetch, serverDb(), {
    tenantId: member.tenantId,
    recordKind,
    recordId,
    limit: 5,
    budgetMs: 8_000,
  });
  return answer({ ok: !work.stopped, finished: work.finished, failed: work.failed });
}
