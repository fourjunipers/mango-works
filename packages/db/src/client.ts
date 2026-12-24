import { createBrowserClient } from "@supabase/ssr";
import { secureCookie } from "./auth/secure-cookie";
import type { Database } from "./database.types";
import { supabaseAnonKey, supabaseUrl } from "./env";

/** Supabase client for Client Components. Uses the anon key and RLS. */
export function createClient() {
  // Null while Next.js renders the form on the server: no cookie is set there.
  const protocol = typeof window === "undefined" ? null : window.location.protocol;
  return createBrowserClient<Database>(supabaseUrl(), supabaseAnonKey(), {
    cookieOptions: secureCookie({ protocol }),
  });
}
