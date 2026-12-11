// The Better Auth options that decide its tables (neon-move-plan.md §8b.9
// step 4.2): only those. Step 4.3's instance spreads these into its own
// configuration, so the tables it expects are the ones the migration made
// (better-auth-schema.stack.test.mts checks that Better Auth's own planner
// finds nothing to add).
//
// - schema better_auth, never auth (Neon's own on Neon, Supabase's on
//   Supabase);
// - uuid ids (advanced.database.generateId), so Better Auth's user id is ours
//   (platform.users.id) and the token's sub;
// - email and password on (it adds no table, but the account's password
//   column is used); no plugin, so no plugin table.
import type { BetterAuthOptions } from "better-auth";

export const BETTER_AUTH_SCHEMA = "better_auth";

export function schemaOptions() {
  return {
    emailAndPassword: { enabled: true },
    advanced: { database: { generateId: "uuid" as const } },
    logger: { disabled: true },
    telemetry: { enabled: false },
  } satisfies Partial<BetterAuthOptions>;
}
