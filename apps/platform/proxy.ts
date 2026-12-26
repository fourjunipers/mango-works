import { NextResponse, type NextRequest } from "next/server";
import { refreshSession } from "@mango/db/auth/proxy";
// The sign-in brand, for Better Auth's check when the switch is on: the
// proxy is bundled apart from the pages, so it registers it too.
import "./lib/auth/sign-in";

/**
 * Pages anyone can open. Everything else needs a signed-in user.
 * /join is an invitation to a shop's team: signed out, it shows how to sign
 * in and nothing of the shop. So no shop's address can be "join".
 * /book/<shop> is a shop's own booking page, for its customers: it reads no
 * session. No shop's address can be "book" (the database refuses it).
 * /agreement is the rental agreement by link: the customer has no sign-in. Its
 * secret stands after the #, which reaches no server; without the server's
 * setting each address under it answers "not found". No shop's address can be
 * "agreement" (tenants_slug_not_agreement_check).
 * /auth covers Better Auth's own route too (/auth/api, its basePath; step
 * 4.3, C4 item 1), so a signed-out visitor's sign-in request is let through.
 * /api/outbox/send is the email sender's (Phase 3 stage 8): it checks its
 * own shared secret, and does nothing while sending is off.
 * /api/storage/work is file storage's hourly work: it checks its own password
 * (derived from FILES_DB_SECRET), and is a 404 while file storage is off.
 * /api/payments/work is the payment timer's work (its password is derived from
 * PAYMENTS_DB_SECRET), and /api/payments/messages the address for a provider's
 * messages, which checks that each is genuine; both are a 404 while payments
 * are off.
 * /api/webhooks/resend is the email provider's address for returned emails: it
 * checks each report's signature, and is a 404 while sending is off.
 * /api/storage/google/callback is the return from Google when a shop
 * connects its Drive: its address carries Google's one-time code and our
 * state, so it is never redirected, neither to /login?next= nor through
 * /auth/refresh?next=, which would both copy them into an address of ours.
 * The route answers a signed-out browser itself. Exactly that path.
 * /.well-known/jwks is the public key set (below).
 * /api/papers/sample draws an invented paper, and answers 404 unless a
 * server setting opens it (lib/papers/live.ts); only that one path.
 */
const publicPaths =
  /^\/(login|auth|join|agreement|offline|book|api\/outbox\/send|api\/storage\/work|api\/payments\/work|api\/payments\/messages|api\/storage\/google\/callback|api\/webhooks\/resend|api\/papers\/sample|\.well-known\/jwks)(\/|$)/;

/**
 * Where a card page sends the customer, who has no account here: two fixed
 * sentences (app/pay/back). A payment link, and its own way back (app/pay/link).
 * Exactly those three, nothing else under /pay. So no shop's address can be "pay".
 */
const payPaths = /^\/pay\/(back|link\/(back|[0-9a-f]{64}))\/?$/;
const isPublic = (path: string) => publicPaths.test(path) || payPaths.test(path);

/**
 * The public key set Neon reads (/.well-known/jwks/<version>.json, a static
 * file the build writes; neon-move-plan.md §8b.7). The matcher below already
 * leaves it out (it has an extension); this passes it straight through, with
 * no session read and never a redirect, should the matcher ever change. Neon
 * counts a redirect as a failed read and then refuses every key (T2).
 */
const keySetPath = /^\/\.well-known\/jwks(\/|$)/;

/**
 * Signing out: passed straight through, with no session read and its cookies
 * untouched. The route (app/auth/signout) asks the sign-in provider itself
 * and tells the person what it answered, so it must get the session the
 * browser sent. Only this path; every other one is read as below.
 */
const signOutPath = "/auth/signout";

/**
 * Refreshes the session cookie before pages render, and sends signed-out
 * visitors to sign in. This is only an optimistic check: pages verify access
 * again (lib/session.ts), and RLS guards the data. With the switch on it
 * reads cookies only (Netlify runs this on the Edge; Neon step 5.8): a page
 * whose cookie cache needs a refresh goes through /auth/refresh, on Node.
 */
export async function proxy(request: NextRequest) {
  if (keySetPath.test(request.nextUrl.pathname)) return NextResponse.next();
  if (request.nextUrl.pathname === signOutPath) return NextResponse.next();

  const { response, signedIn, refresh } = await refreshSession(request, () =>
    NextResponse.next({ request }),
  );
  const { pathname, search } = request.nextUrl;
  // The customer's Sign: its route answers a signed-out browser itself, in JSON, so what was typed stays.
  if (pathname === "/api/agreement/sign") return response;

  if (refresh && !isPublic(pathname)) return refresh;
  if (!signedIn && !isPublic(pathname)) {
    const login = request.nextUrl.clone();
    login.pathname = "/login";
    login.search = "";
    if (pathname !== "/") login.searchParams.set("next", pathname + search);
    return NextResponse.redirect(login);
  }

  return response;
}

// Everything but Next.js internals and files with an extension (icons,
// manifest, service worker).
export const config = {
  matcher: ["/((?!_next/|.*\\.[^/]+$).*)"],
};
