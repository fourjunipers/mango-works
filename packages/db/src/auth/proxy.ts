import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { supabaseAnonKey, supabaseUrl } from "../env";
import { secureCookie } from "./secure-cookie";
import { onBetterAuth } from "./switch";

/**
 * What the proxy's session check answers.
 *
 * `response` is the response to send when the visitor may stay. `signedIn`
 * says whether to let the visitor through as signed in; it is only an
 * optimistic check: pages check again (getSessionUser) and RLS guards the
 * data.
 *
 * `refresh` (the switch on only, Neon step 5.8) is a redirect through
 * /auth/refresh, given for a GET page navigation whose session cookie is
 * there but whose cookie cache is missing, run out or doesn't check. A page
 * that needs a signed-in user sends it instead of `response`; a public page
 * ignores it. Otherwise null.
 */
export type ProxySession = {
  response: NextResponse;
  signedIn: boolean;
  refresh: NextResponse | null;
};

/** Where the proxy sends a page whose cookie cache needs a refresh (on Node). */
export const REFRESH_PATH = "/auth/refresh";

/**
 * The marker that bounds the refresh hop. /auth/refresh sets it (for 30
 * seconds) only when it found a session; a page navigation that would be
 * refreshed but carries it passes through instead. Should the Edge never be
 * able to check the cache Node sets (MW_BETTER_AUTH_SECRET missing, short or
 * another there; MW_SITE_URL's scheme giving the wrong __Secure- name; the
 * route unable to set cookies), every page would otherwise loop proxy ->
 * /auth/refresh -> page until the browser gives up on too many redirects.
 */
export const REFRESHED_COOKIE = "mw-refreshed";

/** The marker's attributes; Secure when MW_SITE_URL is https. */
export function refreshedCookieOptions(env: NodeJS.ProcessEnv = process.env) {
  return {
    maxAge: 30,
    path: "/",
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isHttps(env.MW_SITE_URL),
  };
}

/** Sets the marker on the refresh route's answer (a session was found). */
export function setRefreshedMarker(
  response: NextResponse,
  env: NodeJS.ProcessEnv = process.env,
): void {
  response.cookies.set(REFRESHED_COOKIE, "1", refreshedCookieOptions(env));
}

function isHttps(address: string | undefined): boolean {
  try {
    return new URL(address?.trim() ?? "").protocol === "https:";
  } catch {
    return false;
  }
}

/** The sign-in routes: with the switch on the proxy never reads a session there. */
const authPaths = /^\/auth(\/|$)/;

/**
 * Sign-in in the apps' proxy.ts.
 *
 * The switch off (Supabase), unchanged: refreshes the session cookie before
 * a page renders and says whether anyone is signed in. The check is local
 * (the token's signature against the cached signing keys, no call to Auth
 * with asymmetric keys). `respond` makes the response to send when the
 * visitor may stay (a next() or a rewrite). It is called once, and again if
 * the session was refreshed, so the fresh response carries the request's
 * new cookies; the new cookies and the cache headers the refresh asks for
 * are then set on it.
 *
 * The switch on (Better Auth; Neon step 5.8, Mark's option B): Netlify runs
 * proxy.ts as an Edge Function on Deno, so this reads cookies only and
 * never touches the database (better-auth/proxy-path.ts). It sets no
 * cookie: the cache is refreshed by /auth/refresh, on Node. /auth/* is
 * skipped entirely, no session read, so a sign-in route never carries a
 * cookie the proxy wrote.
 */
export async function refreshSession(
  request: NextRequest,
  respond: () => NextResponse,
): Promise<ProxySession> {
  if (onBetterAuth()) return betterAuthSession(request, respond);
  let response = respond();

  const supabase = createServerClient(supabaseUrl(), supabaseAnonKey(), {
    cookieOptions: secureCookie(
      request.headers.get("x-forwarded-proto") ?? request.nextUrl.protocol,
    ),
    cookies: {
      getAll() {
        return request.cookies.getAll();
      },
      setAll(cookiesToSet, headers) {
        for (const { name, value } of cookiesToSet)
          request.cookies.set(name, value);
        response = respond();
        for (const { name, value, options } of cookiesToSet) {
          response.cookies.set(name, value, options);
        }
        for (const [key, value] of Object.entries(headers ?? {})) {
          response.headers.set(key, value);
        }
      },
    },
  });

  const { data } = await supabase.auth.getClaims();
  return { response, signedIn: !!data?.claims, refresh: null };
}

async function betterAuthSession(
  request: NextRequest,
  respond: () => NextResponse,
): Promise<ProxySession> {
  if (authPaths.test(request.nextUrl.pathname))
    return { response: respond(), signedIn: false, refresh: null };
  // Loaded only with the switch on (Better Auth's cookie helpers).
  const { proxyVerdict } = await import("./better-auth/proxy-path");
  const verdict = await proxyVerdict(request);
  if (verdict === "signed-out")
    return { response: respond(), signedIn: false, refresh: null };
  if (verdict === "signed-in" || !isPageNavigation(request))
    return { response: respond(), signedIn: true, refresh: null };
  // Just refreshed and still not checkable here: pass, as a non-navigation
  // does. The marker can be forged, and forging it gains only the
  // pass-through every non-navigation already gets (pages check the session
  // on Node, RLS guards the data), so it bounds the hop without granting
  // anything.
  if (request.cookies.has(REFRESHED_COOKIE))
    return { response: respond(), signedIn: true, refresh: null };
  return {
    response: respond(),
    signedIn: true,
    refresh: refreshRedirect(request),
  };
}

/**
 * A browser's GET page navigation: not a Server Action, an RSC fetch or a
 * router prefetch. Only these are sent through the refresh route; anything
 * else passes through (the page checks the session again on Node).
 *
 * Next 16.4.5 strips the RSC and prefetch headers and the _rsc query before
 * the proxy runs (next/dist/server/web/adapter.js), so a router fetch can't
 * be told by them here. The browser's Fetch Metadata can: a page load is
 * Sec-Fetch-Mode navigate, a router fetch is cors. Not Sec-Fetch-Dest: a
 * navigation a service worker passes on (the platform's sw.js) arrives as
 * navigate with dest "empty". A request without Sec-Fetch-Mode is never
 * redirected. The Next headers are still checked, for a runtime that
 * leaves them in.
 */
function isPageNavigation(request: NextRequest): boolean {
  const h = request.headers;
  return (
    request.method === "GET" &&
    h.get("sec-fetch-mode") === "navigate" &&
    !h.has("rsc") &&
    !h.has("next-router-prefetch") &&
    !h.has("next-action")
  );
}

function refreshRedirect(request: NextRequest): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = REFRESH_PATH;
  url.search = "";
  url.searchParams.set(
    "next",
    request.nextUrl.pathname + request.nextUrl.search,
  );
  const response = NextResponse.redirect(url);
  response.headers.set("cache-control", "no-store");
  return response;
}
