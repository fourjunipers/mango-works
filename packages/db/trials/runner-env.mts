// The environment the migration runner gets for the trial database: the
// shell's environment with every NEON_*, MIGRATE_*, SUPABASE_* and *STAGING*
// variable removed, then the runner's "staging" label mapped onto Mark's
// trial values. The runner reads nothing but process.env (no env file).
import { env, need } from "./env.mts";

const DROP = /^(NEON_|MIGRATE_|SUPABASE_|NEXT_PUBLIC_SUPABASE|PG)|STAGING|LIVE/i;

export function runnerEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env))
    if (v !== undefined && !DROP.test(k)) out[k] = v;
  out.NEON_STAGING_DATABASE_URL = need("NEON_TRIALS_OWNER_URL");
  out.NEON_STAGING_API_KEY = need("NEON_TRIALS_API_KEY");
  out.NEON_STAGING_PROJECT_ID = need("NEON_TRIALS_PROJECT_ID");
  out.NEON_STAGING_BRANCH_ID = need("NEON_TRIALS_BRANCH_ID");
  return out;
}

export { env };
