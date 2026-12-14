import { NextResponse, type NextRequest } from "next/server";
import { setRefreshedMarker } from "@mango/db/auth/proxy";
import { getFreshSessionUser } from "@mango/db/auth/server";
import {
  defaultLocale,
  localePath,
  splitLocalePath,
  type CustomerLocale,
} from "@/i18n/config";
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
 *
 * The read fails (it throws: the database, the network, a timeout; Mark,
 * 14 Dec 2026): 503 with Login.errorSignin in the visitor's language (next's
 * locale prefix; English on the dashboards), never "signed out". No
 * redirect, no cookie set or cleared, no marker, so it gives no access and
 * cannot loop; the next try is the visitor's own.
 */
export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;
  const next = safeNextPath(searchParams.get("next"));
  const path = new URL(next, origin).pathname;
  let user;
  try {
    user = await getFreshSessionUser();
  } catch (error) {
    logFailure(error);
    return failedPage(
      dashboards.test(path) ? defaultLocale : splitLocalePath(path).locale,
    );
  }

  let to: URL;
  if (user) to = new URL(next, origin);
  else {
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

const CODE = /^[A-Za-z0-9_]{1,40}$/;

/** Only a code that is a plain identifier; never the message or the error. */
function checkedCode(value: unknown): string {
  return typeof value === "string" && CODE.test(value) ? value : "unknown";
}

function logFailure(error: unknown) {
  const e = error as { code?: unknown; body?: { code?: unknown }; cause?: { code?: unknown } } | null;
  const code = checkedCode(e?.code ?? e?.body?.code);
  const cause = e?.cause ? `, cause ${checkedCode(e.cause.code)}` : "";
  console.error(`auth/refresh: session read failed (${code}${cause})`);
}

/** Element text only (a <p> and the <title>), never an attribute. */
const escapeHtml = (text: string) =>
  text.replace(/[&<>]/g, (c) => `&#${c.charCodeAt(0)};`);

async function failedPage(locale: CustomerLocale) {
  const messages = (await import(`../../../messages/${locale}.json`)).default as {
    Login: { errorSignin: string };
  };
  const text = escapeHtml(messages.Login.errorSignin);
  const html = `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>${text}</title></head><body style="font-family:system-ui,sans-serif;padding:24px"><p>${text}</p></body></html>`;
  return new NextResponse(html, {
    status: 503,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
  });
}
