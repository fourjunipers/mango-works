import "server-only";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { cookies } from "next/headers";
import type { Database } from "./database.types";
import { supabaseAnonKey, supabaseUrl } from "./env";

/**
 * Supabase Storage for the server, whatever the switch says
 * (neon-move-plan.md, stage 5 build outline, row 5.1). `.storage` is not on
 * the Neon side: a Neon-side client's fetch refuses every address outside
 * the Data API's. So the marketplace's server files that remove or list
 * photos take their storage client from here, and it always uses Supabase,
 * until stage 6's file-storage module replaces it. No site turns the switch
 * on before stage 8, and stage 8 needs stage 6.
 *
 * The two clients are made as today's server.ts and admin.ts make theirs
 * with the switch off. Only `.storage` is handed out: the database goes
 * through the factories. The browser's uploads (components/photo-picker.tsx)
 * use @mango/db/client, which has no Neon side (K3).
 */

/** Storage as the signed-in user (anon key and the session's cookies, RLS). */
export async function createStorageClient() {
  const cookieStore = await cookies();
  return createServerClient<Database>(supabaseUrl(), supabaseAnonKey(), {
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
  }).storage;
}

/** Storage with the service-role key: admin pages only, after the admin check. */
export function createAdminStorageClient() {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key)
    throw new Error("Missing environment variable SUPABASE_SERVICE_ROLE_KEY");
  return createClient<Database>(supabaseUrl(), key, {
    auth: { persistSession: false, autoRefreshToken: false },
  }).storage;
}
