import "server-only";
import { createClient } from "@supabase/supabase-js";
import type { Database } from "./database.types";
import { onBetterAuth } from "./auth/switch";
import { dataApiClient } from "./data-api/client";
import { serviceTokens } from "./data-api/tokens";
import { supabaseUrl } from "./env";

/**
 * Service-role client: bypasses RLS. Server routes and admin pages only, after
 * checking the caller is allowed. The `server-only` import makes the build fail
 * if this module is ever pulled into a Client Component.
 *
 * The switch (NEXT_PUBLIC_MW_SIGN_IN, ./auth/switch.ts) chooses the side.
 * Off (unset or "supabase"): today's Supabase client, unchanged, with
 * nothing of the Neon side loaded and none of its variables read. On
 * ("better-auth"): the Neon Data API (neon-move-plan.md, stage 5 build
 * outline, row 5.1): a service_role token (60 s) signed on every call.
 * Its callers do not change. The client is made at once; the signer is
 * loaded on its first call.
 */
export function createAdminClient() {
  if (onBetterAuth()) return dataApiClient(serviceTokens());
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!key)
    throw new Error("Missing environment variable SUPABASE_SERVICE_ROLE_KEY");

  return createClient<Database>(supabaseUrl(), key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
