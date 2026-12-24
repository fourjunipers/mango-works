import { filesConfig } from "@/lib/files/config";
import { answer, fromOurSite, isUuid, memberDb, memberOf, notHere, shopOf, statusOf } from "@/lib/files/requests";
import { leaveFile } from "@/lib/files/storage-page";

/**
 * "Leave it in Drive" (file storage part 3): owner and manager, for a file
 * whose job or vehicle was deleted. The database closes the row and records
 * who said so; nothing is asked of Google. While file storage is off: 404.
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
  const left = await leaveFile(await memberDb(), member.tenantId, id);
  return left.ok ? answer(left) : answer(left, left.reason === "has_record" ? 409 : statusOf(left.reason));
}
