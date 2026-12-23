import { filesConfig } from "@/lib/files/config";
import { beginConnection, CONNECT_COOKIE } from "@/lib/files/connect";
import { CALLBACK_PATH } from "@/lib/files/config";
import { answer, freshOwner, fromOurSite, memberDb, notHere, shopOf } from "@/lib/files/requests";

/**
 * "Connect Google Drive" (file storage part 1). The owner of the shop,
 * freshly signed in, from our own page: answers with Google's address to go
 * to, and sets the one-time cookie the return needs (HttpOnly, 10 minutes,
 * sent only to the return address). While file storage is off: 404.
 */
export async function POST(request: Request) {
  const config = filesConfig();
  if (!config) return notHere();
  if (!fromOurSite(request, config)) return answer({ ok: false, reason: "not_allowed" }, 403);
  const shop = await shopOf(request);
  if (!shop) return answer({ ok: false, reason: "bad_input" }, 400);
  const owner = await freshOwner(shop);
  if (owner instanceof Response) return owner;

  const begun = await beginConnection(config, await memberDb(), owner.tenantId);
  if (!begun.ok) return answer(begun, begun.reason === "not_allowed" ? 403 : 503);
  const secure = config.siteUrl.startsWith("https://") ? "; Secure" : "";
  return answer({ ok: true, url: begun.url }, 200, {
    // Lax: the return is a top-level navigation from Google.
    "set-cookie": `${CONNECT_COOKIE}=${begun.cookie}; Path=${CALLBACK_PATH}; Max-Age=${begun.maxAge}; HttpOnly; SameSite=Lax${secure}`,
  });
}
