/**
 * The proxy's session check with the switch on (proxy.ts loads this only
 * then). Better Auth reads the session from the cookie cache (no database
 * call while it is fresh, K6) and, when the cache has run out, from the
 * database, answering with a new cache cookie: the proxy runs before every
 * page, so it is what keeps the cache fresh (a Server Component cannot set
 * cookies). Only an optimistic check: pages check again and RLS guards the
 * data.
 */
import type { NextRequest, NextResponse } from "next/server";
import { applySetCookies } from "./cookies";
import { betterAuthInstance } from "./registry";

export async function refreshSession(
  request: NextRequest,
  respond: () => NextResponse,
): Promise<{ response: NextResponse; signedIn: boolean }> {
  const result = await betterAuthInstance()
    .api.getSession({ headers: request.headers, returnHeaders: true })
    .catch(() => null);
  const cookies: [string, string, Parameters<NextResponse["cookies"]["set"]>[2]][] = [];
  applySetCookies(result?.headers, (name, value, options) =>
    cookies.push([name, value, options]),
  );
  for (const [name, value] of cookies) request.cookies.set(name, value);
  const response = respond();
  for (const [name, value, options] of cookies)
    response.cookies.set(name, value, options);
  return { response, signedIn: !!result?.response?.user?.id };
}
