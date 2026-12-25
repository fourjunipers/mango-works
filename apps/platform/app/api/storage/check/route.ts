import { filesConfig } from "@/lib/files/config";
import { answer, fromOurSite, memberDb, memberOf, notHere, serverDb, shopOf } from "@/lib/files/requests";
import { checkNow } from "@/lib/files/storage-page";

/**
 * "Check now" (file storage part 3): owner and manager, from our own page.
 * It does for this one shop what the hourly timer does for all: finishes
 * uploads, removes from Drive what is marked, checks the connection. The
 * answer is counts and one word. While file storage is off: 404.
 */
export async function POST(request: Request) {
  const config = filesConfig();
  if (!config) return notHere();
  if (!fromOurSite(request, config)) return answer({ ok: false, reason: "not_allowed" }, 403);
  const shop = await shopOf(request);
  if (!shop) return answer({ ok: false, reason: "bad_input" }, 400);
  const member = await memberOf(shop);
  if (member instanceof Response) return member;
  const done = await checkNow(config, fetch, await memberDb(), serverDb(), member.tenantId);
  if (done.ok) return answer(done);
  return answer(done, done.reason === "not_allowed" ? 403 : done.reason === "not_connected" ? 409 : 503);
}
