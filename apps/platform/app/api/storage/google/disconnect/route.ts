import { filesConfig } from "@/lib/files/config";
import { disconnectDrive } from "@/lib/files/connect";
import { answer, freshOwner, fromOurSite, memberDb, notHere, shopOf } from "@/lib/files/requests";

/**
 * "Disconnect" (file storage part 1). The owner of the shop, freshly signed
 * in, from our own page. Our copy of the token is deleted; Google is not
 * called and the files stay in the shop's Drive. While file storage is off:
 * 404.
 */
export async function POST(request: Request) {
  const config = filesConfig();
  if (!config) return notHere();
  if (!fromOurSite(request, config)) return answer({ ok: false, reason: "not_allowed" }, 403);
  const shop = await shopOf(request);
  if (!shop) return answer({ ok: false, reason: "bad_input" }, 400);
  const owner = await freshOwner(shop);
  if (owner instanceof Response) return owner;

  const done = await disconnectDrive(config, await memberDb(), owner.tenantId);
  if (!done.ok) return answer(done, done.reason === "not_allowed" ? 403 : 503);
  return answer(done);
}
