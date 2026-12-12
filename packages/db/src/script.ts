/**
 * `@mango/db/script`: the scripts' clients while the database is on Supabase
 * (neon-move-plan.md row 5.4: the switch off). A script keeps its key, the
 * service role's or the publishable one, but no longer imports
 * @supabase/supabase-js itself: every client a script makes comes from here,
 * so the move changes this file and not each script.
 *
 * Node only, for scripts and test code: ESLint refuses it in either app's
 * app/, lib/ and components/ (mango-entries/scripts-only). It reads no
 * environment variable and no signing key: the script passes its address and
 * key, as before. On the local new stack the same clients reach the stack's
 * PostgREST with the stack's tokens in place of the keys (the seed's driver,
 * tests/new-stack/seed.mts). The scripts' direct connection on Neon is
 * @mango/db/direct.
 */
import { createClient } from "@supabase/supabase-js";

/** No session is kept or refreshed: a script's client lives for one run. */
const auth = { persistSession: false, autoRefreshToken: false };

/** A client on the public schema (the shared catalog, profiles). */
export function scriptClient(url: string, key: string) {
  return createClient(url, key, { auth });
}

/** A client on the platform schema. */
export function scriptPlatformClient(url: string, key: string) {
  return createClient(url, key, { auth, db: { schema: "platform" } });
}
