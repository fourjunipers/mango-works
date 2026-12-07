// The migration runner for the new stack (local and Neon). Its guarantees are
// neon-move-plan.md §8a point 1's list; each has a test (migrate/*.test.mts).
//
// One run:
//   1. read supabase/migrations and supabase/neon-only as one sequence by
//      timestamp, and the baseline if there is one;
//   2. connect (the "lock session"), refuse a database with Supabase's roles,
//      take the session advisory lock (waiting for another run if need be);
//   3. read history, refuse an edited, renamed or missing applied file, an
//      out-of-order file and a file with its own transaction control: all
//      before anything is applied;
//   4. on an empty database, load the baseline and write what it supersedes as
//      applied, in one transaction;
//   5. apply each pending file in a fresh session, in one transaction with its
//      history row, after checking the run still holds its lock;
//   6. refresh the schema cache, even when nothing was applied; the run fails
//      if the refresh fails.
// A dry run does 1 to 3 read-only (no lock, no history schema) and prints the
// plan.
import pg from "pg";
import {
  mergeFolders,
  readBaseline,
  readFolder,
  type Baseline,
  type MigrationFile,
} from "./files.mts";
import { neonRefresh } from "./refresh.mts";
import { redact } from "./redact.mts";
import { transactionControl } from "./scan.mts";
import type { Target } from "./targets.mts";

export type RunOptions = {
  target: Target;
  migrationsDir: string;
  neonOnlyDir: string;
  baselineDir: string | null;
  /** On an empty database, refuse to run without a baseline (the command line: always). */
  requireBaseline: boolean;
  dryRun: boolean;
  log: (line: string) => void;
  /** The schema-cache refresh; by default NOTIFY pgrst locally, Neon's PATCH on Neon. */
  refresh?: () => Promise<void>;
  /** How long to wait for another run's lock. Default 10 minutes. */
  lockTimeoutMs?: number;
};
export type RunResult = {
  applied: string[];
  baselineLoaded: boolean;
  refreshed: boolean;
  plan: string[];
};

export const HISTORY_SCHEMA = "migration_history";
/** The session advisory lock's key (one bigint, so it never meets the
 * two-key unit and product locks, namespaces 1a01 and 1a02). */
export const LOCK_KEY = 7170407;

type HistoryRow = {
  version: string;
  name: string;
  folder: string;
  checksum: string;
};

const HISTORY_DDL = `
create schema if not exists ${HISTORY_SCHEMA};
revoke all on schema ${HISTORY_SCHEMA} from public;
create table if not exists ${HISTORY_SCHEMA}.applied (
  version text primary key check (version ~ '^[0-9]{14}$'),
  name text not null,
  folder text not null check (folder in ('migrations', 'neon-only')),
  checksum text not null check (checksum ~ '^[0-9a-f]{64}$'),
  via text not null check (via in ('file', 'baseline')),
  applied_at timestamptz not null default clock_timestamp()
);
create table if not exists ${HISTORY_SCHEMA}.baseline (
  checksum text primary key check (checksum ~ '^[0-9a-f]{64}$'),
  loaded_at timestamptz not null default clock_timestamp()
);
revoke all on all tables in schema ${HISTORY_SCHEMA} from public;
`;

const id = (f: { version: string; name: string }) => `${f.version}_${f.name}`;

async function connect(target: Target): Promise<pg.Client> {
  const c = new pg.Client({
    host: target.connection.host,
    port: target.connection.port,
    user: target.connection.user,
    password: target.connection.password,
    database: target.connection.database,
    ssl: target.connection.ssl ? { rejectUnauthorized: true } : false,
    application_name: "mango-migrate",
    connectionTimeoutMillis: 30_000,
  });
  // A connection that ends under us (terminated, network) must fail the step
  // that uses it, not crash the process.
  c.on("error", () => {});
  await c.connect();
  return c;
}

/** Which line of `sql` a Postgres error position (1-based character) is on. */
function lineOf(sql: string, position: unknown): string {
  const p = Number(position);
  if (!Number.isFinite(p) || p < 1) return "";
  return ` (line ${sql.slice(0, p - 1).split("\n").length})`;
}

/** Everything that is refused before anything is applied. */
export function planRun(
  files: MigrationFile[],
  history: HistoryRow[],
  baseline: Baseline | null,
  requireBaseline: boolean,
): {
  loadBaseline: Baseline | null;
  pending: MigrationFile[];
  refusals: string[];
} {
  const refusals: string[] = [];
  const byVersion = new Map(files.map((f) => [f.version, f]));

  for (const h of history) {
    const f = byVersion.get(h.version);
    if (!f)
      refusals.push(
        `${id(h)}: applied, but its file is missing from ${h.folder}/`,
      );
    else if (f.name !== h.name || f.folder !== h.folder)
      refusals.push(
        `${id(h)}: applied as ${h.folder}/${id(h)}.sql, but the file is now ${f.folder}/${id(f)}.sql`,
      );
    else if (f.checksum !== h.checksum)
      refusals.push(
        `${id(f)}: applied, and the file has changed since (an applied migration is never edited: write a new one)`,
      );
  }

  const applied = new Set(history.map((h) => h.version));
  let pending = files.filter((f) => !applied.has(f.version));
  let loadBaseline: Baseline | null = null;

  if (history.length === 0 && baseline) {
    loadBaseline = baseline;
    const superseded = new Set(baseline.superseded.map((s) => s.version));
    for (const s of baseline.superseded) {
      const f = byVersion.get(s.version);
      if (!f || f.folder !== "migrations")
        refusals.push(
          `the baseline supersedes ${id(s)}, which is not in supabase/migrations`,
        );
      else if (f.name !== s.name || f.checksum !== s.checksum)
        refusals.push(
          `the baseline supersedes ${id(s)}, but supabase/migrations/${id(f)}.sql differs from its list (name or checksum)`,
        );
    }
    const newest = baseline.superseded.at(-1)?.version ?? "";
    pending = pending.filter((f) => !superseded.has(f.version));
    for (const f of pending)
      if (f.version <= newest)
        refusals.push(
          `${id(f)} (${f.folder}) is older than the baseline's newest migration (${newest}) but not on its list`,
        );
  } else if (history.length === 0 && requireBaseline) {
    refusals.push(
      "this database has no history and there is no baseline (supabase/baseline/baseline.json, made in PR 2d): the old migrations cannot replay on plain Postgres",
    );
  } else if (history.length > 0) {
    const newest = history
      .map((h) => h.version)
      .sort()
      .at(-1)!;
    for (const f of pending)
      if (f.version < newest)
        refusals.push(
          `${id(f)} (${f.folder}) is older than the newest applied migration (${newest}): out of order. Give it a newer timestamp`,
        );
  }

  for (const f of pending)
    for (const t of transactionControl(f.sql))
      refusals.push(
        `${f.folder}/${id(f)}.sql line ${t.line}: ${t.reason}. Each file runs in the runner's own transaction: remove it`,
      );
  for (const b of loadBaseline?.files ?? [])
    for (const t of transactionControl(b.sql))
      refusals.push(`baseline ${b.path} line ${t.line}: ${t.reason}`);

  return { loadBaseline, pending, refusals };
}

export async function run(opts: RunOptions): Promise<RunResult> {
  try {
    return await runInner(opts);
  } catch (e) {
    throw new Error(redact((e as Error).message, opts.target.secrets));
  }
}

async function runInner(opts: RunOptions): Promise<RunResult> {
  const { target, log, dryRun } = opts;
  const files = mergeFolders(
    readFolder(opts.migrationsDir, "migrations"),
    readFolder(opts.neonOnlyDir, "neon-only"),
  );
  const baseline = opts.baselineDir ? readBaseline(opts.baselineDir) : null;

  log(
    `${dryRun ? "dry run (nothing will be changed): " : ""}target ${target.name}, database ${target.database}`,
  );
  let lock: pg.Client;
  try {
    lock = await connect(target);
  } catch (e) {
    throw new Error(
      `could not connect to the ${target.name} target: ${(e as Error).message}`,
    );
  }
  const result: RunResult = {
    applied: [],
    baselineLoaded: false,
    refreshed: false,
    plan: [],
  };
  try {
    const { rows: s } = await lock.query<{ supabase: boolean }>(
      `select exists (select 1 from pg_roles where rolname in ('supabase_admin', 'supabase_auth_admin', 'supabase_storage_admin'))
           or exists (select 1 from pg_namespace where nspname = 'supabase_migrations') as supabase`,
    );
    if (s[0].supabase)
      throw new Error(
        "refused: this database has Supabase's roles. The runner never targets Supabase; Supabase keeps `supabase db push`.",
      );

    let lockPid = 0;
    if (!dryRun) {
      const { rows } = await lock.query<{ got: boolean; pid: number }>(
        "select pg_try_advisory_lock($1) as got, pg_backend_pid() as pid",
        [LOCK_KEY],
      );
      lockPid = rows[0].pid;
      if (!rows[0].got) {
        const ms = opts.lockTimeoutMs ?? 600_000;
        log(
          `another run holds the migration lock; waiting (up to ${Math.round(ms / 1000)} s)`,
        );
        await lock.query(`set lock_timeout = ${Math.max(1, Math.floor(ms))}`);
        try {
          await lock.query("select pg_advisory_lock($1)", [LOCK_KEY]);
        } catch (e) {
          if ((e as { code?: string }).code === "55P03")
            throw new Error(
              `another run held the migration lock for longer than ${Math.round(ms / 1000)} s; nothing was changed`,
            );
          throw e;
        }
        await lock.query("reset lock_timeout");
      }
      await lock.query(`begin; ${HISTORY_DDL} commit;`);
    }

    let history: HistoryRow[] = [];
    const { rows: t } = await lock.query<{ t: string | null }>(
      `select to_regclass('${HISTORY_SCHEMA}.applied')::text as t`,
    );
    if (t[0].t)
      history = (
        await lock.query<HistoryRow>(
          `select version, name, folder, checksum from ${HISTORY_SCHEMA}.applied order by version`,
        )
      ).rows;

    const p = planRun(files, history, baseline, opts.requireBaseline);
    if (p.refusals.length)
      throw new Error(
        `refused, nothing applied:\n- ${p.refusals.join("\n- ")}`,
      );
    if (p.loadBaseline) {
      const sup = p.loadBaseline.superseded;
      result.plan.push(
        `load baseline (supersedes ${sup.length} files, to ${sup.at(-1)?.version ?? "none"})`,
      );
    }
    for (const f of p.pending) result.plan.push(`apply ${id(f)} (${f.folder})`);
    result.plan.push("refresh");

    if (dryRun) {
      for (const line of result.plan) log(`would ${line}`);
      return result;
    }

    const refresh = opts.refresh ?? defaultRefresh(target, lock);
    const stillLocked = async (c: pg.Client) => {
      const { rows } = await c.query<{ held: boolean }>(
        `select exists (select 1 from pg_locks where locktype = 'advisory' and classid = 0 and objid = $1
           and objsubid = 1 and pid = $2 and granted) as held`,
        [LOCK_KEY, lockPid],
      );
      if (!rows[0].held)
        throw new Error(
          "the run's migration lock was lost (its session ended); nothing of this step was kept",
        );
    };

    try {
      if (p.loadBaseline) {
        await inOneTransaction(target, "the baseline", async (c) => {
          for (const b of p.loadBaseline!.files) {
            try {
              await c.query(b.sql);
            } catch (e) {
              throw new Error(
                `${b.path}${lineOf(b.sql, (e as { position?: unknown }).position)}: ${(e as Error).message}`,
              );
            }
          }
          for (const s of p.loadBaseline!.superseded)
            await c.query(
              `insert into ${HISTORY_SCHEMA}.applied (version, name, folder, checksum, via) values ($1, $2, 'migrations', $3, 'baseline')`,
              [s.version, s.name, s.checksum],
            );
          await c.query(
            `insert into ${HISTORY_SCHEMA}.baseline (checksum) values ($1)`,
            [p.loadBaseline!.checksum],
          );
          await stillLocked(c);
        });
        result.baselineLoaded = true;
        log(
          `loaded the baseline; ${p.loadBaseline.superseded.length} superseded migrations written as applied`,
        );
      }

      for (const f of p.pending) {
        const started = Date.now();
        await inOneTransaction(target, id(f), async (c) => {
          try {
            await c.query(f.sql);
          } catch (e) {
            throw new Error(
              `${(e as Error).message}${lineOf(f.sql, (e as { position?: unknown }).position)}`,
            );
          }
          await c.query(
            `insert into ${HISTORY_SCHEMA}.applied (version, name, folder, checksum, via) values ($1, $2, $3, $4, 'file')`,
            [f.version, f.name, f.folder, f.checksum],
          );
          await stillLocked(c);
        });
        result.applied.push(id(f));
        log(`applied ${f.folder}/${id(f)}.sql (${Date.now() - started} ms)`);
      }
    } catch (e) {
      // What committed before the failure is kept; bring the cache up to it.
      if (result.applied.length || result.baselineLoaded)
        await refresh().catch(() => {});
      throw e;
    }

    try {
      await refresh();
    } catch (e) {
      throw new Error(
        `${(e as Error).message}\nThe migrations above are committed, but the schema cache was not refreshed. Run again: every run ends with the refresh.`,
      );
    }
    result.refreshed = true;
    log(
      result.applied.length || result.baselineLoaded
        ? "schema cache refreshed"
        : "nothing to apply; schema cache refreshed",
    );
    return result;
  } finally {
    await lock.end().catch(() => {});
  }
}

/** One step in a fresh session, in one transaction: all of it, or none. */
async function inOneTransaction(
  target: Target,
  what: string,
  body: (c: pg.Client) => Promise<void>,
): Promise<void> {
  let c: pg.Client;
  try {
    c = await connect(target);
  } catch (e) {
    throw new Error(
      `${what}: could not connect: ${(e as Error).message}; nothing of it was applied`,
    );
  }
  try {
    try {
      await c.query("begin");
      await body(c);
    } catch (e) {
      await c.query("rollback").catch(() => {});
      throw new Error(
        `${what} failed, and nothing of it was kept: ${(e as Error).message}`,
      );
    }
    try {
      await c.query("commit");
    } catch (e) {
      // The connection can end after Postgres committed and before it said so.
      // The history row is in the same transaction, so history tells: the
      // next run applies the step again only if it did not commit.
      throw new Error(
        `${what}: the commit's answer was lost (${(e as Error).message}); run again, history shows whether it committed`,
      );
    }
  } finally {
    await c.end().catch(() => {});
  }
}

function defaultRefresh(target: Target, lock: pg.Client): () => Promise<void> {
  if (target.kind === "neon") return () => neonRefresh(target.neon!);
  return async () => {
    await lock.query("notify pgrst, 'reload schema'");
  };
}
