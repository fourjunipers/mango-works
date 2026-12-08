// Migration files, their checksums, and the baseline's manifest.
//
// Checksums are taken over the bytes as git stores them, not as checked out:
// the repository's .gitattributes (`* text=auto eol=lf`) stores every text
// file with LF endings, so turning CRLF into LF gives git's bytes on any
// machine (files.test.mts holds that every migration is stored so). The
// runner also *applies* those bytes, so a CRLF checkout never writes a CR into
// a function body, and md5 guards over `prosrc` see what Supabase saw.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";

export type Folder = "migrations" | "neon-only";
export type MigrationFile = {
  version: string;
  name: string;
  folder: Folder;
  path: string;
  sql: string;
  checksum: string;
};
export type Superseded = { version: string; name: string; checksum: string };
export type Baseline = {
  dir: string;
  files: { path: string; sql: string }[];
  superseded: Superseded[];
  checksum: string;
};

const FILE_NAME = /^(\d{14})_([a-z0-9]+(?:_[a-z0-9]+)*)\.sql$/;
const VERSION = /^\d{14}$/;
const CHECKSUM = /^[0-9a-f]{64}$/;

/** The text git stores for these bytes: CRLF becomes LF; nothing else changes. */
export function asCommitted(bytes: Buffer): string {
  return bytes.toString("utf8").replace(/\r\n/g, "\n");
}

export function checksum(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Every migration in one folder, in version order. A missing folder is empty;
 * a .sql file not named `<14-digit timestamp>_<snake_case>.sql` is refused. */
export function readFolder(dir: string, folder: Folder): MigrationFile[] {
  if (!existsSync(dir)) return [];
  const files: MigrationFile[] = [];
  for (const file of readdirSync(dir).sort()) {
    if (!file.endsWith(".sql")) continue;
    const m = FILE_NAME.exec(file);
    if (!m)
      throw new Error(
        `${folder}/${file}: the name must be <14-digit timestamp>_<snake_case>.sql`,
      );
    const path = join(dir, file);
    const sql = asCommitted(readFileSync(path));
    files.push({
      version: m[1],
      name: m[2],
      folder,
      path,
      sql,
      checksum: checksum(sql),
    });
  }
  for (let k = 1; k < files.length; k++)
    if (files[k].version === files[k - 1].version)
      throw new Error(
        `${folder}: two files share the timestamp ${files[k].version}`,
      );
  return files;
}

/** supabase/migrations and the Neon-only folder as one sequence by timestamp. */
export function mergeFolders(
  a: MigrationFile[],
  b: MigrationFile[],
): MigrationFile[] {
  const all = [...a, ...b].sort((x, y) =>
    x.version < y.version ? -1 : x.version > y.version ? 1 : 0,
  );
  for (let k = 1; k < all.length; k++)
    if (all[k].version === all[k - 1].version)
      throw new Error(
        `the timestamp ${all[k].version} is used twice: ${all[k - 1].folder}/${all[k - 1].version}_${all[k - 1].name}.sql and ${all[k].folder}/${all[k].version}_${all[k].name}.sql`,
      );
  return all;
}

/**
 * Why a baseline file is not plain SQL that pg's query() can run, or null
 * (Fable's review of PR 158, G): a psql line (`\restrict`, `\connect`, …)
 * or COPY … FROM stdin. pg_dump writes both; make.mts strips the first and
 * dumps rows with --column-inserts.
 */
export function notPlainSql(sql: string): string | null {
  const lines = sql.split("\n");
  for (const [k, line] of lines.entries()) {
    if (line.startsWith("\\"))
      return `line ${k + 1}: a psql line (${line.split(" ")[0]}), which pg's query() cannot run`;
    if (/^COPY\b.*\bFROM\s+stdin\b/i.test(line))
      return `line ${k + 1}: COPY … FROM stdin, which pg's query() cannot run (dump rows with --column-inserts)`;
  }
  return null;
}

/**
 * The baseline: a folder holding `baseline.json` and the SQL files it names.
 *
 *   { "files": ["schema.sql", "reference-rows.sql"],
 *     "superseded": [{ "version": "…", "name": "…", "checksum": "<sha-256>" }, …] }
 *
 * `files` run in order, in one transaction; `superseded` lists every migration
 * the baseline stands for, written to history as applied. Absent folder: null.
 */
export function readBaseline(dir: string): Baseline | null {
  const manifestPath = join(dir, "baseline.json");
  if (!existsSync(manifestPath)) return null;
  const bad = (why: string): never => {
    throw new Error(`baseline.json: ${why}`);
  };
  const raw = readFileSync(manifestPath);
  let manifest: unknown;
  try {
    manifest = JSON.parse(asCommitted(raw));
  } catch {
    return bad("not valid JSON");
  }
  const m = manifest as { files?: unknown; superseded?: unknown };
  if (!Array.isArray(m.files) || m.files.length === 0)
    bad("`files` must list at least one file");
  if (!Array.isArray(m.superseded)) bad("`superseded` must be a list");
  const root = resolve(dir);
  const files = (m.files as unknown[]).map((f) => {
    if (typeof f !== "string" || !f.endsWith(".sql"))
      return bad(`${String(f)} is not a .sql file name`);
    const path = resolve(root, f);
    if (!path.startsWith(root + sep))
      return bad(`${f} is outside the baseline's folder`);
    if (!existsSync(path)) return bad(`${f} does not exist`);
    const sql = asCommitted(readFileSync(path));
    const why = notPlainSql(sql);
    if (why) return bad(`${f} ${why}`);
    return { path, sql };
  });
  const superseded = (m.superseded as unknown[]).map((s) => {
    const x = s as Partial<Superseded>;
    if (typeof x.version !== "string" || !VERSION.test(x.version))
      return bad(
        `superseded version ${String(x.version)} is not a 14-digit timestamp`,
      );
    if (typeof x.name !== "string" || !x.name)
      return bad(`superseded ${x.version} has no name`);
    if (typeof x.checksum !== "string" || !CHECKSUM.test(x.checksum))
      return bad(`superseded ${x.version} has no sha-256 checksum`);
    return { version: x.version, name: x.name, checksum: x.checksum };
  });
  // A baseline stands for the migrations it replaces; one that names none
  // would load and then let every old file run after it (the review's C).
  if (superseded.length === 0)
    bad(
      "`superseded` is empty: a baseline lists every migration it stands for",
    );
  superseded.sort((x, y) => (x.version < y.version ? -1 : 1));
  for (let k = 1; k < superseded.length; k++)
    if (superseded[k].version === superseded[k - 1].version)
      bad(`superseded ${superseded[k].version} is listed twice`);
  const whole = checksum(
    [asCommitted(raw), ...files.map((f) => f.sql)].join("\n\u0000\n"),
  );
  return { dir, files, superseded, checksum: whole };
}
