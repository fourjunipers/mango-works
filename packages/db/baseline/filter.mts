// Turns pg_dump's text into the baseline's plain SQL (§8a point 1, G): what
// the runner hands to pg's query(), so no psql line (`\restrict`,
// `\unrestrict`, `\connect`) and no COPY from stdin, and none of the
// allow-listed objects (allow-list.mts). It never rewrites a function body:
// an entry is kept whole or left out whole, apart from one grant line.
import { NAMING_EXCEPTIONS } from "./allow-list.mts";

export type Entry = { header: string; text: string };

const HEADER = /^--\n-- (Name: [^\n]*)\n--\n/m;

/** The dump as its preamble, its entries (each with its "Name: …" header), and its trailer. */
export function splitDump(dump: string): {
  preamble: string;
  entries: Entry[];
  trailer: string;
} {
  if (dump.includes("\r"))
    throw new Error("the dump holds a CR: expected LF only");
  const parts = dump.split(/(?=^--\n-- Name: )/m);
  const preamble = parts.shift() ?? "";
  const entries: Entry[] = [];
  let trailer = "";
  for (const [k, p] of parts.entries()) {
    const m = HEADER.exec(p);
    if (!m || m.index !== 0) throw new Error(`entry ${k}: no header`);
    let text = p;
    if (k === parts.length - 1) {
      const end = text.indexOf("\n--\n-- PostgreSQL database dump complete\n");
      if (end < 0) throw new Error("the dump has no end marker");
      trailer = text.slice(end + 1);
      text = text.slice(0, end + 1);
    }
    entries.push({ header: m[1], text });
  }
  return { preamble, entries, trailer };
}

const PSQL_LINE = /^\\[a-z]+\b.*$/gm;

/** Lines that only psql understands (`\restrict <key>`, `\unrestrict <key>`) removed. */
export function stripPsql(text: string): string {
  return text.replace(/^\\(?:restrict|unrestrict) [A-Za-z0-9]+\n/gm, "");
}

/** Plain SQL that pg's query() can run: no psql line, no COPY from stdin. */
export function assertPlainSql(name: string, text: string): void {
  const psql = text.match(PSQL_LINE);
  if (psql) throw new Error(`${name}: a psql line: ${psql[0]}`);
  if (/^COPY\b[^\n]*\bFROM stdin;$/im.test(text))
    throw new Error(
      `${name}: COPY … FROM stdin (dump the rows with --column-inserts)`,
    );
  if (text.includes("\r"))
    throw new Error(`${name}: a CR (the baseline is LF only)`);
}

/** What the baseline may never name, and where an entry may (NAMING_EXCEPTIONS). */
const FORBIDDEN: [RegExp, string][] = [
  [/\bauth\./, "auth."],
  [/\bstorage\./, "storage."],
  [/\bcron\./, "cron."],
  [/\bvault\./, "vault."],
  [/\bsupabase_[a-z_]+\b/, "a supabase_ role"],
  [
    /\b(?:TO|FROM|ROLE|OWNER TO|AUTHORIZATION)\s+"?postgres"?\b/i,
    "the postgres role",
  ],
  // neon-move-plan.md §8a point 7: no body may name platform_server (it is
  // judged as a member because every role test names service_role only),
  // and its grants are the Neon-only step's, never the baseline's.
  [/\bplatform_server\b/i, "platform_server"],
  [/\bcreate\s+extension\s+(?:if\s+not\s+exists\s+)?"?pg_cron/i, "pg_cron"],
];

export function namingFindings(entries: Entry[]): string[] {
  const out: string[] = [];
  for (const e of entries)
    for (const [re, what] of FORBIDDEN) {
      if (!re.test(e.text)) continue;
      const ok = NAMING_EXCEPTIONS.some(
        (x) => e.header.startsWith(x.entry) && x.names === what,
      );
      if (!ok) out.push(`${e.header}: names ${what}`);
    }
  return out;
}

export type Filtered = { sql: string; dropped: string[] };

/** The prelude the baseline's schema file starts with: the extensions migrations created. */
export const SCHEMA_PRELUDE = `-- The extensions migrations created (20261110000500, 20261124000100). The
-- bootstrap (packages/db/stack/bootstrap.sql) made schema extensions with
-- PostGIS and pgcrypto in it.
create extension if not exists btree_gist with schema extensions;
create extension if not exists citext with schema extensions;
`;

export function filterSchemaDump(dump: string, banner: string): Filtered {
  const { preamble, entries, trailer } = splitDump(dump);
  const dropped: string[] = [];
  const kept: Entry[] = [];
  const defaults: Entry[] = [];
  for (const e of entries) {
    if (/^Name: public; Type: SCHEMA;/.test(e.header)) {
      dropped.push(e.header);
      continue;
    }
    if (/; Type: DEFAULT ACL;/.test(e.header)) {
      const kept = keptDefaultAcl(e);
      if (kept) defaults.push(kept);
      else dropped.push(defaultAclName(e));
      continue;
    }
    if (/^Name: SCHEMA public; Type: ACL;/.test(e.header)) {
      const line = "GRANT USAGE ON SCHEMA public TO postgres;\n";
      if (!e.text.includes(line))
        throw new Error(
          "the public schema's grants have no grant to postgres: check the allow-list",
        );
      kept.push({ header: e.header, text: e.text.replace(line, "") });
      dropped.push(`${e.header} (its line ${line.trim()})`);
      continue;
    }
    kept.push(e);
  }
  if (defaults.length !== 3)
    throw new Error(
      `expected service_role's 3 default privileges in platform, found ${defaults.length}: check the allow-list`,
    );
  // Last, after every object and grant, so they change nothing the dump
  // itself creates.
  kept.push(...defaults);
  const findings = namingFindings(kept);
  if (findings.length)
    throw new Error(
      `the baseline would name what it must not:\n- ${findings.join("\n- ")}`,
    );
  const sql =
    banner +
    stripPsql(preamble) +
    SCHEMA_PRELUDE +
    "\n" +
    kept.map((e) => e.text).join("") +
    stripPsql(trailer);
  assertPlainSql("schema.sql", sql);
  return { sql, dropped };
}

const DEFAULT_ACL =
  /^ALTER DEFAULT PRIVILEGES FOR ROLE (\w+) IN SCHEMA (\w+) (GRANT|REVOKE) .*;$/;
const SERVICE_ROLE_DEFAULT =
  /^ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA platform (GRANT (?:ALL|EXECUTE) ON (?:TABLES|SEQUENCES|FUNCTIONS) TO service_role;)$/;

function statements(e: Entry): string[] {
  return e.text
    .split("\n")
    .filter((l) => l.trim() !== "" && !l.startsWith("--"));
}

/** "<header> (role <owner>)": two entries in one schema share a header. */
function defaultAclName(e: Entry): string {
  const roles = [
    ...new Set(statements(e).map((l) => DEFAULT_ACL.exec(l)?.[1] ?? "?")),
  ];
  return `${e.header} (role ${roles.join(", ")})`;
}

/**
 * service_role's default privileges in platform (20261110000100) are kept,
 * written without `FOR ROLE postgres` so they bind to the role that loads the
 * baseline (postgres locally, the owner role on Neon). The others are left
 * out (allow-list: postgres's and supabase_admin's in public); anything else
 * stops the script.
 */
function keptDefaultAcl(e: Entry): Entry | null {
  const lines = statements(e);
  const m = lines.map((l) => SERVICE_ROLE_DEFAULT.exec(l));
  if (lines.length === 1 && m[0])
    return {
      header: e.header,
      text: e.text.replace(
        lines[0],
        `ALTER DEFAULT PRIVILEGES IN SCHEMA platform ${m[0][1]}`,
      ),
    };
  for (const l of lines) {
    const d = DEFAULT_ACL.exec(l);
    if (
      !d ||
      d[2] !== "public" ||
      !["postgres", "supabase_admin"].includes(d[1])
    )
      throw new Error(
        `an unexpected default privilege: ${l} (check the allow-list)`,
      );
  }
  return null;
}

export function filterRowsDump(
  dump: string,
  banner: string,
  rename: Record<string, string>,
): string {
  let sql = stripPsql(dump);
  for (const [from, to] of Object.entries(rename)) {
    const re = new RegExp(`^INSERT INTO ${from.replace(".", "\\.")} `, "gm");
    if (!re.test(sql))
      throw new Error(`the rows dump has no insert into ${from}`);
    sql = sql.replace(re, `INSERT INTO ${to} `);
  }
  sql = sql.replace(
    /^-- Data for Name: ([a-z_]+); Type: TABLE DATA; Schema: ([a-z_]+);/gm,
    (m, t: string, s: string) => {
      const to = rename[`${s}.${t}`];
      if (!to) return m;
      const [ts, tt] = to.split(".");
      return `-- Data for Name: ${tt}; Type: TABLE DATA; Schema: ${ts};`;
    },
  );
  for (const from of Object.keys(rename))
    if (sql.includes(from.split(".")[0]))
      throw new Error(`the rows dump still names ${from.split(".")[0]}`);
  sql = banner + sql;
  assertPlainSql("reference-rows.sql", sql);
  if (/^(?!INSERT INTO |SET |SELECT pg_catalog\.set_config|--|$).+/m.test(sql))
    throw new Error(
      `reference-rows.sql: a line that is not an insert, a setting or a comment: ${/^(?!INSERT INTO |SET |SELECT pg_catalog\.set_config|--|$).+/m.exec(sql)?.[0]}`,
    );
  return sql;
}
