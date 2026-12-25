import { filesConfig } from "@/lib/files/config";
import { deleteFileByHand } from "@/lib/files/delete";
import { answer, fromOurSite, isUuid, memberDb, memberOf, notHere, serverDb, shopOf, statusOf } from "@/lib/files/requests";
import { runFileWork } from "@/lib/files/work";

/**
 * Deleting one file by hand (file storage part 2). The file is marked: from
 * that moment it can't be opened and stands under "Still to delete". Then,
 * in the same request, our server tries to remove it from the shop's Drive;
 * if Drive does not answer, the timer tries again. The answer says which:
 * {ok, state: "deleted" | "to_delete"}. While file storage is off: 404.
 */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const config = filesConfig();
  if (!config) return notHere();
  if (!fromOurSite(request, config)) return answer({ ok: false, reason: "not_allowed" }, 403);
  const { id } = await params;
  const shop = await shopOf(request);
  if (!isUuid(id) || !shop) return answer({ ok: false, reason: "bad_input" }, 400);
  const member = await memberOf(shop);
  if (member instanceof Response) return member;

  const marked = await deleteFileByHand(await memberDb(), member.tenantId, id);
  if (!marked.ok) return answer(marked, statusOf(marked.reason));
  if (marked.state === "deleted") return answer({ ok: true, state: "deleted" });

  // Now, for this record only; a short time, so the person is not kept waiting.
  const closed = new Set<string>();
  await runFileWork(config, fetch, serverDb(), {
    tenantId: member.tenantId,
    recordKind: marked.recordKind,
    recordId: marked.recordId,
    limit: 5,
    budgetMs: 8_000,
    closed,
  });
  // The run may have been handed other files of the record: "deleted" only if THIS one went.
  return answer({ ok: true, state: closed.has(id) ? "deleted" : "to_delete" });
}
