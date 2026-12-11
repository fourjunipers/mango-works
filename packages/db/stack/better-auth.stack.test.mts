// Step 4.2 (neon-move-plan.md §8b.9): the migration's tables are the ones
// Better Auth expects. Better Auth's own planner (getMigrations, what
// `auth generate` and `auth migrate` use), with the options that decide its
// tables (better-auth/schema-options.mts), finds nothing to create or add in
// schema better_auth after the runner has loaded every migration, and the
// generator script prints the same tables into an empty database.
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import pg from "pg";
import { beforeAll, describe, expect, it } from "vitest";
import {
  BETTER_AUTH_SCHEMA,
  schemaOptions,
} from "../better-auth/schema-options.mts";
import { bootstrappedDatabase, migrate, query } from "./helpers.mts";

let db: { name: string; url: string };

beforeAll(async () => {
  db = await bootstrappedDatabase();
  await migrate(db.url);
}, 180_000);

/** The planner on a database, with Better Auth's search path. */
async function plan(url: string) {
  const u = new URL(url);
  u.searchParams.set("options", `-c search_path=${BETTER_AUTH_SCHEMA}`);
  const pool = new pg.Pool({ connectionString: u.toString(), max: 1 });
  try {
    const auth = betterAuth({ ...schemaOptions(), database: pool });
    const m = await getMigrations(auth.options, { throwOnUnsafe: false });
    return {
      toBeCreated: m.toBeCreated.map((t) => t.table),
      toBeAdded: m.toBeAdded.map((t) => t.table),
      toBeAddedIndexes: m.toBeAddedIndexes.length,
      unsafeChanges: m.unsafeChanges,
      schemaProblems: m.schemaProblems,
    };
  } finally {
    await pool.end();
  }
}

describe("Better Auth's tables (better-auth 1.7.28)", () => {
  it("its planner finds nothing to create, add or change after the migrations", async () => {
    expect(await plan(db.url)).toEqual({
      toBeCreated: [],
      toBeAdded: [],
      toBeAddedIndexes: 0,
      unsafeChanges: [],
      schemaProblems: [],
    });
  });

  it("the four tables are in schema better_auth, with the generated keys and indexes", async () => {
    const rows = await query<{ line: string }>(
      db.url,
      `select c.relname || ' ' || pg_get_indexdef(i.indexrelid) as line
         from pg_index i join pg_class c on c.oid = i.indrelid
        where c.relnamespace = 'better_auth'::regnamespace
        order by c.relname || ' ' || pg_get_indexdef(i.indexrelid) collate "C"`,
    );
    expect(rows.map((r) => r.line)).toEqual([
      'account CREATE INDEX "account_userId_idx" ON better_auth.account USING btree ("userId")',
      "account CREATE UNIQUE INDEX account_pkey ON better_auth.account USING btree (id)",
      'session CREATE INDEX "session_userId_idx" ON better_auth.session USING btree ("userId")',
      "session CREATE UNIQUE INDEX session_pkey ON better_auth.session USING btree (id)",
      "session CREATE UNIQUE INDEX session_token_key ON better_auth.session USING btree (token)",
      'user CREATE UNIQUE INDEX user_email_key ON better_auth."user" USING btree (email)',
      'user CREATE UNIQUE INDEX user_pkey ON better_auth."user" USING btree (id)',
      "verification CREATE INDEX verification_identifier_idx ON better_auth.verification USING btree (identifier)",
      "verification CREATE UNIQUE INDEX verification_pkey ON better_auth.verification USING btree (id)",
    ]);
    const keys = await query<{ line: string }>(
      db.url,
      `select conrelid::regclass || ' ' || pg_get_constraintdef(oid) as line
         from pg_constraint
        where contype = 'f' and connamespace = 'better_auth'::regnamespace
        order by conrelid::regclass::text || ' ' || pg_get_constraintdef(oid) collate "C"`,
    );
    expect(keys.map((r) => r.line)).toEqual([
      'better_auth.account FOREIGN KEY ("userId") REFERENCES better_auth."user"(id) ON DELETE CASCADE',
      'better_auth.session FOREIGN KEY ("userId") REFERENCES better_auth."user"(id) ON DELETE CASCADE',
    ]);
  });

  it("the generator prints the four tables into an empty database", async () => {
    const empty = await bootstrappedDatabase();
    const out = execFileSync(
      process.execPath,
      [join(import.meta.dirname, "../better-auth/generate-sql.mts"), empty.url],
      { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
    );
    const tables = [...out.matchAll(/^create table "([a-z]+)"/gm)].map(
      (m) => m[1],
    );
    expect(tables).toEqual(["user", "session", "account", "verification"]);
  });
});
