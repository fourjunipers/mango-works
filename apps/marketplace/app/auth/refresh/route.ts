import { NextResponse, type NextRequest } from "next/server";
import { setRefreshedMarker } from "@mango/db/auth/proxy";
import { getFreshSessionUser } from "@mango/db/auth/server";
import { localePath, splitLocalePath } from "@/i18n/config";
import { safeNextPath } from "@/lib/auth/redirect";

/** The dashboards sign in on /login; customer pages in their own language. */
const dashboards = /^\/(vendor|admin)(\/|$)/;

/**
 * Neon step 5.8 (Mark's option B, 13 Dec 2026): the cookie cache's refresh,
 * on Node. The proxy runs on Netlify's Edge and reads cookies only; when a
 * page navigation has its session cookie but the cache is missing, run out
 * or doesn't check, it sends the browser here with `next`, the page asked
 * for. The session is read from the database (getFreshSessionUser: Better
 * Auth's getSession with the cache skipped, which sets a new cache cookie
 * on this answer), then the browser goes on to `next`.
 *
 * `next` must be a same-origin path (safeNextPath); anything else goes to
 * "/". Signed out, or the session refused: to the sign-in page the proxy
 * would have sent the visitor to, with `next` kept, never back to `next`,
 * so there is no loop (and the proxy never sends /auth/* here). Never
 * cached. With a session found it also sets mw-refreshed for 30 seconds
 * (setRefreshedMarker), which bounds the hop should the proxy never be able
 * to check the new cache.
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const next = safeNextPath(searchParams.get("next"));
  const user = await getFreshSessionUser().catch(() => null);

  let to: URL;
  if (user) to = new URL(next, origin);
  else {
    const path = new URL(next, origin).pathname;
    const login = dashboards.test(path)
      ? "/login"
      : localePath(splitLocalePath(path).locale, "/login");
    to = new URL(login, origin);
    if (next !== "/") to.searchParams.set("next", next);
  }
  const response = NextResponse.redirect(to);
  response.headers.set("cache-control", "no-store");
  // Bounds the hop: should the proxy still be unable to check the new
  // cache, the next page passes instead of coming back here.
  if (user) setRefreshedMarker(response);
  return response;
}
