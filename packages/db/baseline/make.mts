// Makes the baseline (neon-move-plan.md §7.5 "Stage 2 in detail", §8a points
// 1 and 11) from a fresh local Supabase replay of every migration:
//
//   supabase/baseline/schema.sql          pg_dump --schema-only of public,
//                                         platform and platform_private, less
//                                         the allow-list (allow-list.mts)
//   supabase/baseline/reference-rows.sql  the rows migrations wrote, as
//                                         --column-inserts
//   supabase/baseline/baseline.json       the files, and every migration it
//                                         supersedes with its checksum
//   packages/db/baseline/replay-snapshot.json
//                                         the replay's catalog, grants and
//                                         reference rows, which the stack
//                                         tests compare the new stack with
//
// From the repository root (Docker running; no stack on the chosen ports):
//
//   node packages/db/baseline/make.mts [--project-id mw_baseline] [--port-base 55420]
//                                      [--reuse] [--keep-running]
//
// --reuse skips starting and resetting the replay (it must be a fresh one);
// --keep-running leaves the replay's stack up. The stack is stopped with its
// volume kept. Two runs give the same bytes. It never touches staging or live.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { readFolder } from "../migrate/files.mts";
import {
  newObjectProbe,
  snapshot,
  SCHEMAS,
  tablesWithRows,
} from "./catalog.mts";
import { filterRowsDump, filterSchemaDump } from "./filter.mts";
import { topLevelRowWrites } from "./inserts.mts";
import {
  prepareReplay,
  REPO,
  startReplay,
  stopReplay,
  type Replay,
} from "./replay.mts";

const OUT = join(REPO, "supabase/baseline");
const SNAPSHOT = join(import.meta.dirname, "replay-snapshot.json");
const SCRATCH = "mw_baseline_rows";

function args(argv: string[]) {
  const o = {
    projectId: "mw_baseline",
    portBase: 55420,
    reuse: false,
    keepRunning: false,
  };
  for (let k = 0; k < argv.length; k++) {
    const a = argv[k];
    if (a === "--project-id") o.projectId = argv[++k];
    else if (a === "--port-base") o.portBase = Number(argv[++k]);
    else if (a === "--reuse") o.reuse = true;
    else if (a === "--keep-running") o.keepRunning = true;
    else throw new Error(`unknown argument: ${a}`);
  }
  if (!Number.isInteger(o.portBase) || o.portBase < 1024 || o.portBase > 65000)
    throw new Error("--port-base is a port number");
  return o;
}

function pgDump(r: Replay, args: string[]): string {
  return execFileSync(
    "docker",
    [
      "exec",
      r.container,
      "pg_dump",
      "-U",
      "postgres",
      "-d",
      "postgres",
      ...args,
    ],
    { encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
}

/** JSON with sorted keys, two spaces, LF, ending in a newline. */
export function stableJson(value: unknown): string {
  const sort = (v: unknown): unknown =>
    Array.isArray(v)
      ? v.map(sort)
      : v && typeof v === "object"
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, sort((v as Record<string, unknown>)[k])]),
          )
        : v;
  return `${JSON.stringify(sort(value), null, 2)}\n`;
}

type Reference = { table: string; columns: string[]; generated: string[] };

/** Each reference table's columns, less those a volatile or stable default fills
 * (gen_random_uuid(), now()): those are made again at load, so two replays
 * give the same file. */
async function referenceColumns(
  c: pg.Client,
  tables: string[],
): Promise<Reference[]> {
  const out: Reference[] = [];
  for (const table of tables) {
    // A default's expression tree names each function it calls by oid
    // (`:funcid n`); a built-in's dependency is not in pg_depend (it is
    // pinned), so the tree is read instead. CURRENT_TIMESTAMP and friends
    // are SQLVALUEFUNCTION nodes.
    const { rows } = await c.query<{ name: string; generated: boolean }>(
      `select a.attname as name,
              coalesce((
                select d.adbin::text ~ '[{]SQLVALUEFUNCTION'
                    or exists (
                      select from pg_catalog.regexp_matches(d.adbin::text, ':funcid ([0-9]+)', 'g') m
                        join pg_catalog.pg_proc p on p.oid = m[1]::pg_catalog.oid
                       where p.provolatile <> 'i')
                  from pg_catalog.pg_attrdef d
                 where d.adrelid = a.attrelid and d.adnum = a.attnum), false) as generated
         from pg_catalog.pg_attribute a
        where a.attrelid = $1::pg_catalog.regclass and a.attnum > 0 and not a.attisdropped
          and a.attgenerated = ''
        order by a.attnum`,
      [table],
    );
    out.push({
      table,
      columns: rows.filter((r) => !r.generated).map((r) => r.name),
      generated: rows.filter((r) => r.generated).map((r) => r.name),
    });
  }
  return out;
}

async function main() {
  const o = args(process.argv.slice(2));
  const migrations = readFolder(
    join(REPO, "supabase/migrations"),
    "migrations",
  );
  const newest = migrations.at(-1)!;
  const r = prepareReplay(o.projectId, o.portBase);
  if (!o.reuse) startReplay(r);
  try {
    const c = new pg.Client({ connectionString: r.url });
    await c.connect();
    try {
      // The replay holds exactly the migrations in this checkout.
      const { rows: applied } = await c.query<{ version: string }>(
        "select version from supabase_migrations.schema_migrations order by version",
      );
      const want = migrations.map((m) => m.version);
      if (applied.map((a) => a.version).join() !== want.join())
        throw new Error(
          `the replay applied ${applied.length} migrations; this checkout has ${want.length}: reset it (run without --reuse)`,
        );

      const banner = (what: string) =>
        `-- ${what}\n` +
        "-- (neon-move-plan.md §8a point 11). Made by packages/db/baseline/make.mts\n" +
        `-- from a fresh local replay of the ${migrations.length} migrations in supabase/migrations,\n` +
        `-- to ${newest.version}. Do not edit: a baseline is never changed once\n` +
        "-- loaded; a schema change is a new migration.\n";

      // The schema.
      const schemaDump = pgDump(r, [
        "--schema-only",
        "--no-owner",
        ...SCHEMAS.flatMap((s) => ["--schema", s]),
      ]);
      const schema = filterSchemaDump(
        schemaDump,
        banner("The baseline's schema: public, platform and platform_private") +
          "--\n" +
          "-- It ends with service_role's default privileges in platform\n" +
          "-- (20261110000100), written without FOR ROLE: they bind to the role\n" +
          "-- that loads the baseline, so every later run on that database must\n" +
          "-- use the same role.\n",
      );

      // The reference rows: every table that holds rows on a fresh replay is
      // one a migration filled, outside any function body.
      const withRows = await tablesWithRows(r.url);
      const written = new Set(
        migrations.flatMap((m) =>
          topLevelRowWrites(m.sql)
            .filter((w) => w.verb === "insert into")
            .map((w) => w.table),
        ),
      );
      for (const t of withRows)
        if (!written.has(t))
          throw new Error(
            `${t} holds rows on a fresh replay, but no migration inserts into it at the top level: look before adding it`,
          );
      const refs = await referenceColumns(c, withRows);

      const snap = await snapshot(
        r.url,
        refs.map((x) => ({ table: x.table, columns: x.columns })),
      );
      const newObjects = await newObjectProbe(r.url);

      await c.query(`drop schema if exists ${SCRATCH} cascade`);
      await c.query(`create schema ${SCRATCH}`);
      const rename: Record<string, string> = {};
      try {
        for (const x of refs) {
          const name = x.table.replace(".", "__");
          const cols = x.columns.map((k) => pg.escapeIdentifier(k)).join(", ");
          const [s, t] = x.table.split(".");
          await c.query(
            `create table ${SCRATCH}.${name} as
               select ${cols} from ${pg.escapeIdentifier(s)}.${pg.escapeIdentifier(t)} x
                order by (row(${x.columns.map((k) => `x.${pg.escapeIdentifier(k)}`).join(", ")}))::text collate "C"`,
          );
          rename[`${SCRATCH}.${name}`] = x.table;
        }
        const rowsDump = pgDump(r, [
          "--data-only",
          "--no-owner",
          "--column-inserts",
          "--schema",
          SCRATCH,
        ]);
        const rows = filterRowsDump(
          rowsDump,
          banner(
            `The baseline's reference rows: ${refs.map((x) => x.table).join(", ")}`,
          ),
          rename,
        );
        writeFileSync(join(OUT, "reference-rows.sql"), rows);
      } finally {
        await c.query(`drop schema if exists ${SCRATCH} cascade`);
      }

      writeFileSync(join(OUT, "schema.sql"), schema.sql);
      writeFileSync(
        join(OUT, "baseline.json"),
        stableJson({
          files: ["schema.sql", "reference-rows.sql"],
          superseded: migrations.map((m) => ({
            version: m.version,
            name: m.name,
            checksum: m.checksum,
          })),
        }),
      );
      writeFileSync(
        SNAPSHOT,
        stableJson({
          from: `a fresh Supabase replay of ${migrations.length} migrations, to ${newest.version}`,
          dropped: schema.dropped,
          reference: refs,
          newObjects,
          ...snap,
        }),
      );
      console.log(
        `baseline: ${migrations.length} migrations superseded; ${schema.dropped.length} dump entries left out; reference tables ${refs.map((x) => x.table).join(", ")}`,
      );
    } finally {
      await c.end();
    }
  } finally {
    if (!o.keepRunning) stopReplay(r);
  }
}

await main();
