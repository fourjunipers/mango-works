import { NextResponse, type NextRequest } from "next/server";
import { refreshSession } from "@mango/db/auth/proxy";

/**
 * Pages anyone can open. Everything else needs a signed-in user.
 * /api/outbox/send is the email sender's (Phase 3 stage 8): it checks its
 * own shared secret, and does nothing while sending is off.
 */
const publicPaths = /^\/(login|auth|offline|api\/outbox\/send)(\/|$)/;

/**
 * Refreshes the session cookie before pages render, and sends signed-out
 * visitors to sign in. This is only an optimistic check: pages verify access
 * again (lib/session.ts), and RLS guards the data.
 */
export async function proxy(request: NextRequest) {
  const { response, signedIn } = await refreshSession(request, () =>
    NextResponse.next({ request }),
  );
  const { pathname, search } = request.nextUrl;

  if (!signedIn && !publicPaths.test(pathname)) {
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
