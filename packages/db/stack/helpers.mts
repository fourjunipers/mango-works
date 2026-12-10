// Helpers for the new stack's tests (stack/*.stack.test.mts): the stack's
// addresses, a fresh database with the bootstrap run in it, loading the
// baseline through the runner, and tokens for PostgREST.
import { createHmac, randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import pg from "pg";
import { readBaseline, readFolder } from "../migrate/files.mts";
import { run, type RunResult } from "../migrate/runner.mts";
import { parseTarget } from "../migrate/targets.mts";

export const REPO = join(import.meta.dirname, "../../..");
export const BOOTSTRAP = join(import.meta.dirname, "bootstrap.sql");

/** The stack's superuser address (its `postgres` database). */
export function stackUrl(): string {
  const url = process.env.MW_STACK_DB_URL;
  if (!url)
    throw new Error(
      "Set MW_STACK_DB_URL to the new stack's postgres address (docs/platform/new-stack.md).",
    );
  return url;
}

export function restUrl(): string {
  return process.env.MW_STACK_REST_URL ?? "http://127.0.0.1:55533";
}

/** PostgREST's admin server (/ready, /schema_cache): compose.yaml's port. */
export function restAdminUrl(): string {
  return process.env.MW_STACK_REST_ADMIN_URL ?? "http://127.0.0.1:55535";
}

/** The stack's PostgREST secret: compose.yaml's default unless set. */
export function jwtSecret(): string {
  return (
    process.env.MW_STACK_JWT_SECRET ??
    "local-new-stack-jwt-secret-not-for-any-real-use"
  );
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

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");

/** An HS256 token for the local PostgREST: { role, sub?, exp }. */
export function token(claims: { role: string; sub?: string }): string {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const body = b64url(
    JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + 600 }),
  );
  const sig = createHmac("sha256", jwtSecret())
    .update(`${header}.${body}`)
    .digest("base64url");
  return `${header}.${body}.${sig}`;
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
