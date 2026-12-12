import { createClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { onBetterAuth } from "./auth/switch";
import { dataApiClient } from "./data-api/client";
import { anonTokens } from "./data-api/tokens";
import { supabaseAnonKey, supabaseUrl } from "./env";

/**
 * Supabase client for public data on the server, with no user session: it
 * reads only what anyone may read (RLS as anon). It doesn't touch cookies, so
 * it can be used inside cached functions ("use cache") and on static pages.
 *
 * The switch (NEXT_PUBLIC_MW_SIGN_IN, ./auth/switch.ts) chooses the side.
 * Off (unset or "supabase"): today's Supabase client, unchanged. The Neon
 * side's modules (./data-api/client, ./data-api/tokens) are imported, but
 * nothing of it is read, signed or sent until the switch is on. On
 * ("better-auth"): the Neon Data API (neon-move-plan.md, stage 5 build
 * outline, row 5.1): the signer's anon token (10 minutes, kept, signed
 * on the server; a retry gets a new one). The client is made at once; the
 * signer is loaded on its first call.
 */
export function createPublicClient() {
  if (onBetterAuth()) return dataApiClient(anonTokens());
  return createClient<Database>(supabaseUrl(), supabaseAnonKey(), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
