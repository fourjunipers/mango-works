import { createServerClient } from "@supabase/ssr";
import type { NextRequest, NextResponse } from "next/server";
import { supabaseAnonKey, supabaseUrl } from "../env";
import { onBetterAuth } from "./switch";

/**
 * Sign-in in the apps' proxy.ts: refreshes the session cookie before a page
 * renders and says whether anyone is signed in. The check is local (the
 * token's signature against the cached signing keys, no call to Auth with
 * asymmetric keys). It is only an optimistic check: pages check again
 * (getSessionUser) and RLS guards the data.
 *
 * `respond` makes the response to send when the visitor may stay (a next()
 * or a rewrite). It is called once, and again if the session was refreshed,
 * so the fresh response carries the request's new cookies; the new cookies
 * and the cache headers the refresh asks for are then set on it.
 */
export async function refreshSession(
  request: NextRequest,
  respond: () => NextResponse,
): Promise<{ response: NextResponse; signedIn: boolean }> {
  // The switch on: Better Auth's check (loaded only then). Off: unchanged.
  if (onBetterAuth())
    return (await import("./better-auth/proxy-path")).refreshSession(
      request,
      respond,
    );
  let response = respond();

  const supabase = createServerClient(supabaseUrl(), supabaseAnonKey(), {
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
  return { response, signedIn: !!data?.claims };
}
