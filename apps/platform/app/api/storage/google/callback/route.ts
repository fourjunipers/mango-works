import { cookies } from "next/headers";
import { CALLBACK_PATH, filesConfig } from "@/lib/files/config";
import { CONNECT_COOKIE, CONNECT_SHOP_COOKIE, finishConnection } from "@/lib/files/connect";
import { isSlug, memberDb, notHere, serverDb } from "@/lib/files/requests";
import { runDriveChecks } from "@/lib/files/work";
import { mustSignInAgain } from "@/lib/fresh-session";
import { getMemberships, getUser } from "@/lib/session";

/**
 * The return from Google (file storage part 1): exactly
 * /api/storage/google/callback, the address registered with Google. The
 * one-time cookies are deleted whatever happens. The browser is then sent
 * to our own site (the address from MW_SITE_URL, never one from the request)
 * with the outcome as one word: `?files=connected` on the shop's Settings ›
 * File storage, or `?files=<reason>` on that page of the shop Connect was
 * pressed in (its slug came back in a cookie, and is believed only for a
 * shop the signed-in person owns), else on the start page. Neither Google's
 * code nor anything Google said is passed on.
 *
 * A signed-out browser does get here: proxy.ts lets this path through,
 * because a redirect to sign in would carry Google's code and our state
 * along in `next`. This route answers it: the one-time cookie goes, and the
 * browser is sent to /login with nothing after it. Nothing is asked of the
 * database or of Google; the state is left to run out (10 minutes).
 *
 * A signed-in browser must be freshly signed in, as at the start, before
 * Google is asked for the token (the review of files-11, 24 Dec 2026).
 */
export async function GET(request: Request) {
  const config = filesConfig();
  if (!config) return notHere();
  const asked = new URL(request.url).searchParams;
  const jar = await cookies();
  const cookie = jar.get(CONNECT_COOKIE)?.value;
  const secure = config.siteUrl.startsWith("https://") ? "; Secure" : "";
  const leave = (to: URL) => {
    const response = new Response(null, {
      status: 303,
      headers: { location: to.href, "cache-control": "no-store", "referrer-policy": "no-referrer" },
    });
    // The date as well: when the sign-in renews its own cookie in this
    // answer, Next.js writes every cookie anew and loses a Max-Age of 0.
    for (const name of [CONNECT_COOKIE, CONNECT_SHOP_COOKIE])
      response.headers.append(
        "set-cookie",
        `${name}=; Path=${CALLBACK_PATH}; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax${secure}`,
      );
    return response;
  };

  if (!(await getUser())) return leave(new URL("/login", config.siteUrl));

  // "No" on Google's page asks Google nothing, so it needs no fresh sign-in.
  const again = asked.get("error") ? false : await mustSignInAgain();
  const done = again
    ? ({ ok: false, reason: again === "unavailable" ? "try_again" : "sign_in_again" } as const)
    : await finishConnection(config, fetch, await memberDb(), {
        state: asked.get("state"),
        code: asked.get("code"),
        error: asked.get("error"),
        cookie,
      });

  if (done.ok) {
    // The folders, at once; if Google is slow the hourly timer makes them.
    try {
      await runDriveChecks(config, fetch, serverDb(), { tenantId: done.tenantId, budgetMs: 8_000 });
    } catch {
      // The connection stands; the timer checks it.
    }
  }

  let slug = done.ok ? done.slug : null;
  if (!slug) {
    // Where Connect was pressed: only a shop this person owns.
    const pressed = jar.get(CONNECT_SHOP_COOKIE)?.value;
    if (isSlug(pressed) && (await getMemberships()).some((m) => m.tenant.slug === pressed && m.role === "owner")) slug = pressed;
  }
  const to = new URL(slug ? `/${slug}/settings/files` : "/", config.siteUrl);
  to.searchParams.set("files", done.ok ? "connected" : done.reason);
  return leave(to);
}
