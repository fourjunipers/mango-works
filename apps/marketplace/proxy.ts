import { NextResponse, type NextRequest } from "next/server";
import { refreshSession } from "@mango/db/auth/proxy";
import { defaultLocale, localePath, splitLocalePath } from "@/i18n/config";
import { hiddenRedirect } from "@/lib/hidden-areas";
// The sign-in brand, for the session check with the switch on (Neon step 4.4).
import "./lib/auth/sign-in";

/**
 * Paths that pass straight through, before anything else: no hidden-screen
 * redirect, no language rewrite, no session. The public key set Neon reads
 * (/.well-known/jwks/<version>.json, a static file the build writes;
 * neon-move-plan.md §8b.7). The matcher below already leaves it out (it has
 * an extension); this keeps it safe should the matcher ever change, since
 * Neon counts a redirect as a failed read and then refuses every key (T2).
 */
const publicPaths = /^\/\.well-known\/jwks(\/|$)/;

/** Areas outside the customer site: no language prefix. */
const nonCustomer = /^\/(vendor|admin|auth|api)(\/|$)/;
const dashboards = /^\/(vendor|admin)(\/|$)/;

/** Customer pages that need a signed-in user (path without its language). */
// TODO(phase-4): add checkout and my-bookings routes.
const signedInOnly = /^\/account(\/|$)/;

/**
 * Two jobs:
 * 1. Customer site languages. English has no prefix, so "/account" is served
 *    from app/(customer)/[locale] as "/en/account"; "/en/…" redirects to the
 *    unprefixed URL so each page has one English address.
 * 2. Refreshes the session cookie before signed-in pages render, and
 *    sends signed-out visitors to sign in. This is only an optimistic check:
 *    the layouts verify access again (lib/auth/session.ts).
 * 3. Redirects hidden shop-side screens (lib/hidden-areas.ts).
 */
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (publicPaths.test(pathname)) return NextResponse.next();

  const hidden = hiddenRedirect(pathname);
  if (hidden) return redirectTo(request, hidden);

  if (nonCustomer.test(pathname)) {
    if (!dashboards.test(pathname)) return NextResponse.next();
    return withSession(request, () => NextResponse.next({ request }), "/login");
  }

  const prefixed = pathname.split("/")[1] === defaultLocale;
  const { locale, path } = splitLocalePath(pathname);
  const hiddenCustomer = hiddenRedirect(path, true);
  if (hiddenCustomer)
    return redirectTo(request, localePath(locale, hiddenCustomer));
  if (prefixed) {
    const url = request.nextUrl.clone();
    url.pathname = path;
    return NextResponse.redirect(url, 308);
  }

  const respond =
    locale === defaultLocale
      ? () => {
          const url = request.nextUrl.clone();
          url.pathname = `/${defaultLocale}${path === "/" ? "" : path}`;
          url.search = search;
          return NextResponse.rewrite(url, { request });
        }
      : () => NextResponse.next({ request });

  if (!signedInOnly.test(path)) return respond();
  return withSession(request, respond, localePath(locale, "/login"));
}

/** A temporary redirect (these screens may come back), without the query. */
function redirectTo(request: NextRequest, pathname: string) {
  const url = request.nextUrl.clone();
  url.pathname = pathname;
  url.search = "";
  return NextResponse.redirect(url, 307);
}

async function withSession(
  request: NextRequest,
  respond: () => NextResponse,
  loginPath: string,
) {
  const { response, signedIn, refresh } = await refreshSession(request, respond);

  // The switch on, a cookie cache to refresh: through /auth/refresh, on
  // Node (this proxy runs on the Edge and reads cookies only; step 5.8).
  if (refresh) return refresh;
  if (!signedIn) {
    const login = request.nextUrl.clone();
    login.pathname = loginPath;
    login.search = "";
    login.searchParams.set(
      "next",
      request.nextUrl.pathname + request.nextUrl.search,
    );
    return NextResponse.redirect(login);
  }

  return response;
}

// Everything but Next.js internals and files with an extension. Public
// customer pages only get the language rewrite and stay static.
export const config = {
  matcher: ["/((?!_next/|.*\\.[^/]+$).*)"],
};
