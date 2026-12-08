// The migration runner for the new stack (local and Neon). Its guarantees are
// neon-move-plan.md §8a point 1's list, and Fable's A to G from the review of
// PR 158; each has a test (migrate/*.test.mts).
//
// One run:
//   1. read supabase/migrations and supabase/neon-only as one sequence by
//      timestamp, and the baseline if there is one (plain SQL only, G);
//   2. connect (the "lock session"), refuse a database with Supabase's roles,
//      take the session advisory lock (waiting for another run if need be);
//   3. read history, the target the database was made for (B) and the
//      baseline it was loaded from (C); refuse another target, an edited,
//      renamed or missing applied file, an out-of-order file, a file with its
//      own transaction control, and a baseline that is edited, missing or
//      would load into a database that is not empty: all before anything is
//      applied;
//   4. on an empty database, load the baseline, write what it supersedes as
//      applied and the target, in one transaction;
//   5. apply each pending file in a fresh session, in one transaction with its
//      history row, after checking the run still holds its lock, and that the
//      file left the transaction as it found it (D);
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

/** What the database says about itself, read before anything is planned. */
export type DatabaseState = {
  history: HistoryRow[];
  /** The target written by the first run (B); null if none was written. */
  target: string | null;
  /** The checksums of the baselines it was loaded from (C): none, or one. */
  baselines: string[];
  /** Objects already in public, platform or platform_private (a baseline loads only where there are none). */
  objects: string[];
  /**
   * Default privileges (pg_default_acl, in any schema or none) that give a
   * right to a role other than the entry's own owner and neon_superuser,
   * one line per right: a baseline never loads under them (Fable's F1 on PR
   * 166), because every object it makes would carry them.
   */
  defaultPrivileges: string[];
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
create table if not exists ${HISTORY_SCHEMA}.target (
  one boolean primary key default true check (one),
  name text not null check (name in ('local', 'staging', 'live')),
  written_at timestamptz not null default clock_timestamp()
);
revoke all on all tables in schema ${HISTORY_SCHEMA} from public;
`;

const id = (f: { version: string; name: string }) => `${f.version}_${f.name}`;

/** How the runner connects: the parts of the checked address, never the
 * string; TCP keepalive on, so a long file on a connection that looks idle
 * is not dropped by the network (F). */
export function clientConfig(target: Target): pg.ClientConfig {
  return {
    host: target.connection.host,
    port: target.connection.port,
    user: target.connection.user,
    password: target.connection.password,
    database: target.connection.database,
    ssl: target.connection.ssl ? { rejectUnauthorized: true } : false,
    application_name: "mango-migrate",
    connectionTimeoutMillis: 30_000,
    keepAlive: true,
  };
}

async function connect(target: Target): Promise<pg.Client> {
  const c = new pg.Client(clientConfig(target));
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
  db: DatabaseState,
  baseline: Baseline | null,
  requireBaseline: boolean,
  targetName: string,
): {
  loadBaseline: Baseline | null;
  pending: MigrationFile[];
  refusals: string[];
} {
  const { history } = db;
  const refusals: string[] = [];
  const byVersion = new Map(files.map((f) => [f.version, f]));

  // B: the database knows its target.
  if (db.target !== null && db.target !== targetName)
    refusals.push(
      `this database was made for the ${db.target} target (migration_history.target); this run is for ${targetName}`,
    );
  else if (db.target === null && history.length > 0)
    refusals.push(
      "this database has history but no target recorded (migration_history.target): it was not made by this runner as it is now; look before running",
    );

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

  // C: whether a baseline was loaded is the database's to say.
  if (db.baselines.length > 1) {
    refusals.push(
      `this database records ${db.baselines.length} baselines (migration_history.baseline); a database is loaded from one`,
    );
  } else if (db.baselines.length === 1) {
    const loaded = db.baselines[0];
    if (!baseline)
      refusals.push(
        `this database was loaded from a baseline (checksum ${loaded}) that is not in this checkout (supabase/baseline)`,
      );
    else if (baseline.checksum !== loaded)
      refusals.push(
        `the baseline was edited after it was loaded: loaded ${loaded}, the checkout's is ${baseline.checksum}. A loaded baseline is never edited; a schema change is a new migration. A new baseline loads only into an empty database`,
      );
    if (history.length === 0)
      refusals.push(
        `the baseline is already loaded (checksum ${loaded}), but history is empty: it is never loaded twice; look before running`,
      );
  } else if (history.length > 0) {
    if (baseline)
      refusals.push(
        "this database has history but records no baseline: a baseline is loaded only into an empty database",
      );
  } else if (baseline) {
    if (db.objects.length)
      refusals.push(
        `a baseline is loaded only into an empty database; this one already holds ${db.objects.slice(0, 5).join(", ")}${db.objects.length > 5 ? `, and ${db.objects.length - 5} more` : ""}`,
      );
    if (db.defaultPrivileges.length)
      refusals.push(
        `a baseline is not loaded under default privileges that give rights to another role (every object it makes would carry them); this database has: ${db.defaultPrivileges.join("; ")}. Remove them (alter default privileges … revoke) and run again`,
      );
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
    const newest = baseline.superseded.at(-1)!.version;
    pending = pending.filter((f) => !superseded.has(f.version));
    for (const f of pending)
      if (f.version <= newest)
        refusals.push(
          `${id(f)} (${f.folder}) is older than the baseline's newest migration (${newest}) but not on its list`,
        );
  } else if (requireBaseline) {
    refusals.push(
      "this database has no history and there is no baseline (supabase/baseline/baseline.json): the old migrations cannot replay on plain Postgres",
    );
  }

  if (history.length > 0) {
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

async function readState(c: pg.Client): Promise<DatabaseState> {
  const { rows: t } = await c.query<{
    applied: string | null;
    baseline: string | null;
    target: string | null;
  }>(
    `select to_regclass('${HISTORY_SCHEMA}.applied')::text as applied,
            to_regclass('${HISTORY_SCHEMA}.baseline')::text as baseline,
            to_regclass('${HISTORY_SCHEMA}.target')::text as target`,
  );
  const state: DatabaseState = {
    history: [],
    target: null,
    baselines: [],
    objects: [],
    defaultPrivileges: [],
  };
  if (t[0].applied)
    state.history = (
      await c.query<HistoryRow>(
        `select version, name, folder, checksum from ${HISTORY_SCHEMA}.applied order by version`,
      )
    ).rows;
  if (t[0].baseline)
    state.baselines = (
      await c.query<{ checksum: string }>(
        `select checksum from ${HISTORY_SCHEMA}.baseline order by loaded_at, checksum`,
      )
    ).rows.map((r) => r.checksum);
  if (t[0].target)
    state.target =
      (
        await c.query<{ name: string }>(
          `select name from ${HISTORY_SCHEMA}.target`,
        )
      ).rows[0]?.name ?? null;
  // What a baseline would collide with: schemas platform and platform_private,
  // and any relation, function, enum or domain of our three schemas (not an
  // extension's; a table's own row type comes with its relation).
  state.objects = (
    await c.query<{ name: string }>(
      `select 'schema ' || nspname as name from pg_catalog.pg_namespace
        where nspname in ('platform', 'platform_private')
       union all
       select n.nspname || '.' || c.relname from pg_catalog.pg_class c
         join pg_catalog.pg_namespace n on n.oid = c.relnamespace
        where n.nspname in ('public', 'platform', 'platform_private')
          and not exists (select from pg_catalog.pg_depend d where d.objid = c.oid and d.deptype = 'e')
       union all
       select n.nspname || '.' || p.proname || '()' from pg_catalog.pg_proc p
         join pg_catalog.pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('public', 'platform', 'platform_private')
          and not exists (select from pg_catalog.pg_depend d where d.objid = p.oid and d.deptype = 'e')
       union all
       select 'type ' || n.nspname || '.' || t.typname from pg_catalog.pg_type t
         join pg_catalog.pg_namespace n on n.oid = t.typnamespace
        where n.nspname in ('public', 'platform', 'platform_private')
          and t.typtype in ('e', 'd')
          and not exists (select from pg_catalog.pg_depend d where d.objid = t.oid and d.deptype = 'e')
       order by 1`,
    )
  ).rows.map((r) => r.name);
  // F1: every default privilege, whatever its schema (none: every schema),
  // that gives a right to anyone but the entry's own role and
  // neon_superuser (Neon's own entries give it rights; PUBLIC counts as
  // another role).
  state.defaultPrivileges = (
    await c.query<{ line: string }>(
      `select pg_catalog.pg_get_userbyid(d.defaclrole)
              || case when d.defaclnamespace = 0 then ' in every schema'
                      else ' in schema ' || n.nspname end
              || ' on ' || case d.defaclobjtype when 'r' then 'tables' when 'S' then 'sequences'
                                                when 'f' then 'functions' when 'T' then 'types'
                                                when 'n' then 'schemas' else d.defaclobjtype::text end
              || ': ' || a.privilege_type || ' to '
              || case when a.grantee = 0 then 'PUBLIC' else pg_catalog.pg_get_userbyid(a.grantee)::text end
              || case when a.is_grantable then ' with grant option' else '' end as line
         from pg_catalog.pg_default_acl d
         left join pg_catalog.pg_namespace n on n.oid = d.defaclnamespace,
              pg_catalog.aclexplode(d.defaclacl) a
        where a.grantee <> d.defaclrole
          and (a.grantee = 0 or pg_catalog.pg_get_userbyid(a.grantee) <> 'neon_superuser')
        order by 1`,
    )
  ).rows.map((r) => r.line);
  return state;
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

    const state = await readState(lock);
    const p = planRun(
      files,
      state,
      baseline,
      opts.requireBaseline,
      target.name,
    );
    if (p.refusals.length)
      throw new Error(
        `refused, nothing applied:\n- ${p.refusals.join("\n- ")}`,
      );
    if (p.loadBaseline) {
      const sup = p.loadBaseline.superseded;
      result.plan.push(
        `load baseline (supersedes ${sup.length} files, to ${sup.at(-1)!.version})`,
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
    // B: the first step that commits writes the target, in its own transaction.
    let writeTarget = state.target === null;
    const targetRow = async (c: pg.Client) => {
      if (!writeTarget) return;
      await c.query(`insert into ${HISTORY_SCHEMA}.target (name) values ($1)`, [
        target.name,
      ]);
    };

    try {
      if (p.loadBaseline) {
        await inOneTransaction(target, "the baseline", async (c, check) => {
          for (const b of p.loadBaseline!.files) {
            try {
              await c.query(b.sql);
            } catch (e) {
              throw new Error(
                `${b.path}${lineOf(b.sql, (e as { position?: unknown }).position)}: ${(e as Error).message}`,
              );
            }
            await check(b.path);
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
          await targetRow(c);
          await stillLocked(c);
        });
        writeTarget = false;
        result.baselineLoaded = true;
        log(
          `loaded the baseline; ${p.loadBaseline.superseded.length} superseded migrations written as applied`,
        );
      }

      for (const f of p.pending) {
        const started = Date.now();
        await applyFile(target, f, async (c) => {
          await targetRow(c);
          await stillLocked(c);
        });
        writeTarget = false;
        result.applied.push(id(f));
        log(`applied ${f.folder}/${id(f)}.sql (${Date.now() - started} ms)`);
      }
    } catch (e) {
      // What committed before the failure is kept; bring the cache up to it.
      // A step that ended the runner's transaction (D) may have committed
      // part of itself under it, with no history row: refresh for that too
      // (Fable's L2 on PR 166).
      if (
        result.applied.length ||
        result.baselineLoaded ||
        e instanceof TransactionChanged
      )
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

/** One migration file and its history row, in one transaction, in a fresh
 * session. The transaction is checked after the file, before its history row
 * is written (D), so a file that ends it never gets one. */
export async function applyFile(
  target: Target,
  f: MigrationFile,
  beforeCommit: (c: pg.Client) => Promise<void> = async () => {},
): Promise<void> {
  await inOneTransaction(target, id(f), async (c, check) => {
    try {
      await c.query(f.sql);
    } catch (e) {
      throw new Error(
        `${(e as Error).message}${lineOf(f.sql, (e as { position?: unknown }).position)}`,
      );
    }
    await check("the file");
    await c.query(
      `insert into ${HISTORY_SCHEMA}.applied (version, name, folder, checksum, via) values ($1, $2, $3, $4, 'file')`,
      [f.version, f.name, f.folder, f.checksum],
    );
    await beforeCommit(c);
  });
}

/** A step that ended or replaced the runner's transaction (D). */
class TransactionChanged extends Error {}

/**
 * One step in a fresh session, in one transaction: all of it, or none.
 *
 * D: the transaction's id is read when it begins and again after the step
 * (and wherever the step calls `check`); if it changed, something in the step
 * committed or rolled back under the runner, and the run fails loudly, naming
 * the step. E: a commit refused with a Postgres code (a deferred constraint)
 * kept nothing; only a commit with no answer at all (the connection gone) is
 * left for history to tell.
 */
export async function inOneTransaction(
  target: Target,
  what: string,
  body: (
    c: pg.Client,
    check: (where: string) => Promise<void>,
  ) => Promise<void>,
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
    let xid = "";
    const check = async (where: string) => {
      const { rows } = await c.query<{ x: string }>(
        "select pg_catalog.pg_current_xact_id()::text as x",
      );
      if (rows[0].x !== xid)
        throw new TransactionChanged(
          `${what}: ${where} ended or replaced the runner's transaction (transaction ${xid} became ${rows[0].x}). What ran before that point may be committed, and no history row was written for it. Look at the database before running again`,
        );
    };
    try {
      await c.query("begin");
      xid = (
        await c.query<{ x: string }>(
          "select pg_catalog.pg_current_xact_id()::text as x",
        )
      ).rows[0].x;
      await body(c, check);
      await check("the step");
    } catch (e) {
      await c.query("rollback").catch(() => {});
      if (e instanceof TransactionChanged) throw e;
      throw new Error(
        `${what} failed, and nothing of it was kept: ${(e as Error).message}`,
      );
    }
    try {
      await c.query("commit");
    } catch (e) {
      const code = (e as { code?: unknown }).code;
      if (typeof code === "string" && code)
        throw new Error(
          `${what} failed at commit, nothing kept: ${code} ${(e as Error).message}`,
        );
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
