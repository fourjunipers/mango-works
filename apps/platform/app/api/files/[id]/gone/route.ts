import { filesConfig } from "@/lib/files/config";
import { sayFileGone } from "@/lib/files/delete";
import { answer, fromOurSite, isUuid, memberDb, memberOf, notHere, shopOf, statusOf } from "@/lib/files/requests";

/**
 * "I deleted it in Drive myself" (file storage part 2): owner and manager,
 * for a file under "Still to delete". The database records who said so.
 * While file storage is off: 404.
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
  const said = await sayFileGone(await memberDb(), member.tenantId, id);
  return said.ok ? answer(said) : answer(said, statusOf(said.reason));
}
