// Prints the SQL Better Auth (the pinned version in package.json) generates
// for its tables, in schema better_auth, with uuid ids: the source of
// supabase/migrations/<4.2>_platform_better_auth.sql (neon-move-plan.md §8b.9
// step 4.2). Its own migration planner, `getMigrations().compileMigrations()`,
// is what `auth generate` prints for the Kysely adapter.
//
//   node packages/db/better-auth/generate-sql.mts <database address>
//
// The address names a local throwaway database with no schema better_auth
// (the planner diffs against what is there, so an empty schema gives every
// table). Nothing is written to it. The address is never printed.
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import pg from "pg";
import { BETTER_AUTH_SCHEMA, schemaOptions } from "./schema-options.mts";

const url = process.argv[2];
if (!url) {
  console.error("usage: generate-sql.mts <local database address>");
  process.exit(2);
}
// Better Auth finds its schema by the search path, as its login role does
// (the role's search_path is better_auth).
const address = new URL(url);
address.searchParams.set("options", `-c search_path=${BETTER_AUTH_SCHEMA}`);
const pool = new pg.Pool({ connectionString: address.toString(), max: 1 });
try {
  const auth = betterAuth({ ...schemaOptions(), database: pool });
  const { compileMigrations } = await getMigrations(auth.options);
  process.stdout.write((await compileMigrations()) + "\n");
  console.error(`schema ${BETTER_AUTH_SCHEMA}`);
} finally {
  await pool.end();
}
