// Helpers for the runner's tests: a fake Neon API on loopback, a fresh
// database per test in the one plain Postgres 17 container, and throwaway
// migration folders.
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";
import type { RunOptions } from "./runner.mts";
import { parseTarget, type Target } from "./targets.mts";

export type Seen = {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: string;
};

export async function fakeNeon(
  answer: (req: Seen) => { status: number; body?: unknown },
) {
  const seen: Seen[] = [];
  const server: Server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => {
      const s = {
        method: req.method!,
        url: req.url!,
        headers: req.headers,
        body,
      };
      seen.push(s);
      const a = answer(s);
      res.writeHead(a.status, { "content-type": "application/json" });
      res.end(a.body === undefined ? "" : JSON.stringify(a.body));
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address() as AddressInfo;
  return {
    seen,
    apiBase: `http://127.0.0.1:${port}/api/v2`,
    close: () => new Promise<void>((r) => server.close(() => r())),
  };
}

/** The container's superuser address: MIGRATE_TEST_ADMIN_URL (CI and the how-to set it). */
export function adminUrl(): string {
  const url = process.env.MIGRATE_TEST_ADMIN_URL;
  if (!url)
    throw new Error(
      "Set MIGRATE_TEST_ADMIN_URL to the test container's postgres address.",
    );
  return url;
}

export function urlFor(database: string): string {
  const u = new URL(adminUrl());
  u.pathname = `/${database}`;
  return u.toString();
}

let n = 0;
/** A new, empty database for one test. */
export async function freshDatabase(): Promise<{
  url: string;
  name: string;
  target: Target;
}> {
  const name = `runner_${process.pid}_${Date.now()}_${n++}`;
  await withClient(adminUrl(), (c) => c.query(`create database ${name}`));
  const url = urlFor(name);
  return {
    url,
    name,
    target: parseTarget("local", { MIGRATE_LOCAL_DATABASE_URL: url }),
  };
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

/** Two throwaway folders, supabase/migrations and supabase/neon-only alike. */
export function folders() {
  const root = mkdtempSync(join(tmpdir(), "mw-runner-"));
  const migrationsDir = join(root, "migrations");
  const neonOnlyDir = join(root, "neon-only");
  const baselineDir = join(root, "baseline");
  mkdirSync(migrationsDir);
  return {
    root,
    migrationsDir,
    neonOnlyDir,
    baselineDir,
    write(
      file: string,
      body: string | Buffer,
      dir: "migrations" | "neon-only" | "baseline" = "migrations",
    ) {
      const d = join(root, dir);
      mkdirSync(d, { recursive: true });
      writeFileSync(join(d, file), body);
    },
    remove(
      file: string,
      dir: "migrations" | "neon-only" | "baseline" = "migrations",
    ) {
      rmSync(join(root, dir, file));
    },
  };
}

/** The options a test run starts from: no baseline required, quiet, a short lock wait. */
export function options(
  target: Target,
  f: ReturnType<typeof folders>,
  extra: Partial<RunOptions> = {},
): RunOptions {
  return {
    target,
    migrationsDir: f.migrationsDir,
    neonOnlyDir: f.neonOnlyDir,
    baselineDir: f.baselineDir,
    requireBaseline: false,
    dryRun: false,
    log: () => {},
    lockTimeoutMs: 20_000,
    ...extra,
  };
}

export async function history(url: string) {
  return query<{
    version: string;
    name: string;
    folder: string;
    via: string;
    checksum: string;
  }>(
    url,
    "select version, name, folder, via, checksum from migration_history.applied order by version",
  );
}

export async function tableExists(url: string, name: string): Promise<boolean> {
  const [r] = await query<{ t: string | null }>(
    url,
    "select to_regclass($1)::text as t",
    [name],
  );
  return r.t !== null;
}
