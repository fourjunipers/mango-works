// Helpers for the new stack's tests (stack/*.stack.test.mts): the stack's
// addresses, a fresh database with the bootstrap run in it, loading the
// baseline through the runner, and calls to PostgREST (tokens: roleToken()
// in testing/stack.mts, the signer's).
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import pg from "pg";
import { readBaseline, readFolder } from "../migrate/files.mts";
import { run, type RunResult } from "../migrate/runner.mts";
import { parseTarget } from "../migrate/targets.mts";

export const REPO = join(import.meta.dirname, "../../..");
export const BOOTSTRAP = join(import.meta.dirname, "bootstrap.sql");

// The loopback rule, a twin of testing/local-address.ts's assertLocal():
// the same pattern and the same two messages. **The two copies must stay
// the same.** This file can't import it: packages/booking's
// book-online.test.ts lets only test code import packages/db/testing, and
// this helper is not test code by its path. helpers.test.mts checks that
// the twins answer alike.
const LOCAL = /^(127\.0\.0\.1|localhost|\[::1\])$/;

function assertLocal(address: string | undefined, what: string): URL {
  let url: URL;
  try {
    url = new URL(address ?? "");
  } catch {
    throw new Error(
      `${what} is not set or not an address: DB tests only run against a local stack (127.0.0.1)`,
    );
  }
  if (!LOCAL.test(url.hostname))
    throw new Error(
      `${what} is ${url.hostname}: DB tests only run against a local stack (127.0.0.1)`,
    );
  return url;
}

/**
 * The stack's superuser address (its `postgres` database). Loopback only,
 * by the rule above (Neon step 5.7; the 5.6 review's
 * point 2): these tests create and delete shops and users, and
 * smoke.stack.test.mts gives the Neon-branch checks a gate of its own, so
 * they never reach a hosted database. (PR 2f once ran some of them on a
 * Neon branch through this address; that proof is done and its project
 * deleted. onNeon() below now always answers false.)
 */
export function stackUrl(): string {
  const url = process.env.MW_STACK_DB_URL;
  if (!url)
    throw new Error(
      "Set MW_STACK_DB_URL to the new stack's postgres address (docs/platform/new-stack.md).",
    );
  assertLocal(url, "MW_STACK_DB_URL");
  return url;
}

export function restUrl(): string {
  return process.env.MW_STACK_REST_URL ?? "http://127.0.0.1:55533";
}

/** PostgREST's admin server (/ready, /schema_cache): compose.yaml's port. */
export function restAdminUrl(): string {
  return process.env.MW_STACK_REST_ADMIN_URL ?? "http://127.0.0.1:55535";
}

export function urlFor(database: string): string {
  const u = new URL(stackUrl());
  u.pathname = `/${database}`;
  return u.toString();
}

export async function withClient<T>(
  url: string,
  fn: (c: pg.Client) => Promise<T>,
): Promise<T> {
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try {
    return await fn(c);
  } finally {
    await c.end();
  }
}

export async function query<
  R extends pg.QueryResultRow = Record<string, unknown>,
>(url: string, sql: string, params: unknown[] = []): Promise<R[]> {
  return withClient(url, async (c) => (await c.query<R>(sql, params)).rows);
}

let n = 0;
/** A new database on the stack with the bootstrap run in it (roles are the
 * cluster's and already there; schema extensions and its extensions are
 * per database). */
export async function bootstrappedDatabase(): Promise<{
  name: string;
  url: string;
}> {
  const name = `stack_${process.pid}_${Date.now()}_${n++}`;
  await query(stackUrl(), `create database ${name}`);
  const url = urlFor(name);
  await query(url, readFileSync(BOOTSTRAP, "utf8"));
  return { name, url };
}

/** The runner on the repository's folders, as `npm run migrate -- --target local` runs it. */
export async function migrate(url: string): Promise<RunResult> {
  return runOn(
    url,
    join(REPO, "supabase/migrations"),
    join(REPO, "supabase/neon-only"),
  );
}

let superseded: string | undefined;
/**
 * The runner with the baseline and only the migrations it supersedes, nothing
 * newer and no Neon-only file: what the replay snapshot was made from. A
 * migration added later changes nothing here.
 */
export async function migrateBaselineOnly(url: string): Promise<RunResult> {
  if (!superseded) {
    const baseline = readBaseline(join(REPO, "supabase/baseline"));
    if (!baseline) throw new Error("supabase/baseline holds no baseline");
    const versions = new Set(baseline.superseded.map((s) => s.version));
    const dir = mkdtempSync(join(tmpdir(), "mw-superseded-"));
    const src = join(REPO, "supabase/migrations");
    for (const f of readFolder(src, "migrations"))
      if (versions.has(f.version))
        copyFileSync(f.path, join(dir, basename(f.path)));
    superseded = dir;
  }
  return runOn(url, superseded, join(superseded, "no-neon-only"));
}

/**
 * True when MW_STACK_DB_URL is a Neon branch (PR 2f: the baseline and
 * Neon-only stack tests run there too). Each test then makes its own
 * database on that branch with the owner role, as locally; the runner treats
 * it as the `staging` target (the only Neon targets it has), with the
 * branch's NEON_STAGING_API_KEY, _PROJECT_ID and _BRANCH_ID.
 */
export function onNeon(): boolean {
  return new URL(stackUrl()).hostname.endsWith(".neon.tech");
}

/** The role the runner connects as: postgres locally, the owner role on Neon. */
export function runnerRole(): string {
  return decodeURIComponent(new URL(stackUrl()).username);
}

/** The target the runner writes into migration_history.target. */
export function targetName(): "local" | "staging" {
  return onNeon() ? "staging" : "local";
}

function runOn(
  url: string,
  migrationsDir: string,
  neonOnlyDir: string,
): Promise<RunResult> {
  return run({
    target: onNeon()
      ? parseTarget("staging", {
          ...process.env,
          NEON_STAGING_DATABASE_URL: url,
        })
      : parseTarget("local", { MIGRATE_LOCAL_DATABASE_URL: url }),
    migrationsDir,
    neonOnlyDir,
    baselineDir: join(REPO, "supabase/baseline"),
    requireBaseline: true,
    dryRun: false,
    log: () => {},
    // A test's own database on a Neon branch has no Data API (it is enabled
    // per database), so there is no cache to refresh; the branch's own
    // database is loaded by the command line, which refreshes.
    ...(onNeon() ? { refresh: async () => {} } : {}),
  });
}

export async function rest(
  path: string,
  { jwt, profile }: { jwt?: string; profile?: string } = {},
): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = { accept: "application/json" };
  if (jwt) headers.authorization = `Bearer ${jwt}`;
  if (profile) headers["accept-profile"] = profile;
  const r = await fetch(`${restUrl()}${path}`, { headers });
  const text = await r.text();
  return { status: r.status, body: text ? JSON.parse(text) : null };
}

export const uuid = () => randomUUID();
