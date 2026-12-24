import { createServerClient } from "@supabase/ssr";
import { cookies, headers } from "next/headers";
import type { Database } from "./database.types";
import { secureCookie } from "./auth/secure-cookie";
import { onBetterAuth } from "./auth/switch";
import { supabaseAnonKey, supabaseUrl } from "./env";

/**
 * Supabase client for Server Components, Server Functions and Route Handlers.
 * Acts as the signed-in user (anon key + RLS), never as the service role.
 *
 * The switch (NEXT_PUBLIC_MW_SIGN_IN, ./auth/switch.ts) chooses the side.
 * Off (unset or "supabase"): today's Supabase client, unchanged, with
 * nothing of the Neon side loaded and none of its variables read. On
 * ("better-auth"): the Neon Data API (neon-move-plan.md, stage 5 build
 * outline, row 5.1): the user token from getSessionUser()'s checked
 * session, signed on every call, or the anon token when there is no session.
 * It sets no cookies; the sign-in helper reads the session.
 */
export async function createClient() {
  if (onBetterAuth())
    return (await import("./data-api/session")).sessionClient();
  const cookieStore = await cookies();
  const cookieOptions = secureCookie((await headers()).get("x-forwarded-proto"));

  return createServerClient<Database>(supabaseUrl(), supabaseAnonKey(), {
    cookieOptions,
    cookies: {
      getAll() {
        return cookieStore.getAll();
      },
      setAll(cookiesToSet) {
        try {
          for (const { name, value, options } of cookiesToSet) {
            cookieStore.set(name, value, options);
          }
        } catch {
          // Called from a Server Component, where cookies are read-only.
          // Safe to ignore: proxy.ts refreshes the session on every request.
        }
      },
    },
  });
}
