// Helpers for the new stack's tests (stack/*.stack.test.mts): the stack's
// addresses, a fresh database with the bootstrap run in it, loading the
// baseline through the runner, and tokens for PostgREST.
import { createHmac, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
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
  return run({
    target: parseTarget("local", { MIGRATE_LOCAL_DATABASE_URL: url }),
    migrationsDir: join(REPO, "supabase/migrations"),
    neonOnlyDir: join(REPO, "supabase/neon-only"),
    baselineDir: join(REPO, "supabase/baseline"),
    requireBaseline: true,
    dryRun: false,
    log: () => {},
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
