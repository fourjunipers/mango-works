// The committed baseline, read without a database: what it may and may not
// name (neon-move-plan.md §8a point 11), and the helpers make.mts uses.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ALLOW_LIST, NAMING_EXCEPTIONS } from "./allow-list.mts";
import {
  filterSchemaDump,
  namingFindings,
  splitDump,
  stripPsql,
} from "./filter.mts";
import { topLevelRowWrites } from "./inserts.mts";

const REPO = join(import.meta.dirname, "../../..");
const read = (f: string) =>
  readFileSync(join(REPO, "supabase/baseline", f), "utf8");

describe("the committed baseline", () => {
  const schema = read("schema.sql");
  const rows = read("reference-rows.sql");

  it("names no auth, storage, cron or vault object, no Supabase role and no postgres role, apart from the named exceptions", () => {
    const { entries } = splitDump(schema);
    expect(entries.length).toBeGreaterThan(1000);
    expect(namingFindings(entries)).toEqual([]);
    // Each exception is still used: drop it once nothing needs it.
    for (const x of NAMING_EXCEPTIONS)
      expect(
        entries.some((e) => e.header.startsWith(x.entry)),
        x.entry,
      ).toBe(true);
    expect(namingFindings(splitDump(rows).entries)).toEqual([]);
  });

  it("holds service_role's three default privileges in platform, last and with no FOR ROLE, and no other", () => {
    const defaults = schema.match(/^ALTER DEFAULT PRIVILEGES .*$/gm);
    expect(defaults).toEqual([
      "ALTER DEFAULT PRIVILEGES IN SCHEMA platform GRANT ALL ON SEQUENCES TO service_role;",
      "ALTER DEFAULT PRIVILEGES IN SCHEMA platform GRANT ALL ON FUNCTIONS TO service_role;",
      "ALTER DEFAULT PRIVILEGES IN SCHEMA platform GRANT ALL ON TABLES TO service_role;",
    ]);
    // After every object and grant: nothing but the three follows the first.
    const { entries } = splitDump(schema);
    const first = entries.findIndex((e) =>
      /; Type: DEFAULT ACL;/.test(e.header),
    );
    expect(entries.slice(first).map((e) => e.header)).toEqual([
      "Name: DEFAULT PRIVILEGES FOR SEQUENCES; Type: DEFAULT ACL; Schema: platform; Owner: -",
      "Name: DEFAULT PRIVILEGES FOR FUNCTIONS; Type: DEFAULT ACL; Schema: platform; Owner: -",
      "Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: platform; Owner: -",
    ]);
  });

  it("holds none of the allow-listed entries", () => {
    expect(schema).not.toMatch(/^ALTER DEFAULT PRIVILEGES FOR ROLE/m);
    expect(schema).not.toMatch(/^CREATE SCHEMA public;/m);
    expect(schema).not.toMatch(/TO postgres;/);
    expect(schema).not.toMatch(/^CREATE TRIGGER on_auth_/m);
    expect(schema).not.toMatch(/create extension[^;]*pg_cron/i);
    expect(ALLOW_LIST.length).toBe(7);
  });

  it("holds the disabled-user guard's five triggers and platform.users", () => {
    const triggers = schema.match(
      /^CREATE TRIGGER \w+ BEFORE (?:INSERT|UPDATE)[^;]*refuse_disabled_user\(\);$/gm,
    );
    expect(triggers).toHaveLength(5);
    expect(schema).toMatch(/^CREATE TABLE platform\.users \(/m);
  });

  it("has no psql line and no COPY from stdin", () => {
    for (const t of [schema, rows]) {
      expect(t).not.toMatch(/^\\/m);
      expect(t).not.toMatch(/FROM stdin;$/m);
    }
  });

  // Its own limit: it reads every migration.
  it("writes rows only into the reference tables, each found by the scan of the migrations", () => {
    const tables = [
      ...new Set(
        [...rows.matchAll(/^INSERT INTO ([a-z_]+\.[a-z_]+) /gm)].map(
          (m) => m[1],
        ),
      ),
    ].sort();
    expect(tables).toEqual([
      "public.ranking_settings",
      "public.stations",
      "public.vehicle_types",
    ]);
    const dir = join(REPO, "supabase/migrations");
    const written = new Set(
      readdirSync(dir)
        .filter((f) => f.endsWith(".sql"))
        .flatMap((f) => topLevelRowWrites(readFileSync(join(dir, f), "utf8")))
        .filter((w) => w.verb === "insert into")
        .map((w) => w.table),
    );
    for (const t of tables) expect(written, t).toContain(t);
  }, 30_000);
});

describe("the filter", () => {
  const dump = [
    "--\n-- PostgreSQL database dump\n--\n\n\\restrict abc123\n\nSET x = 1;\n\n",
    "--\n-- Name: public; Type: SCHEMA; Schema: -; Owner: -\n--\n\nCREATE SCHEMA public;\n\n\n",
    "--\n-- Name: f(); Type: FUNCTION; Schema: platform; Owner: -\n--\n\nCREATE FUNCTION platform.f() RETURNS int LANGUAGE sql AS $$select 1$$;\n\n\n",
    ...["SEQUENCES", "FUNCTIONS", "TABLES"].map(
      (k) =>
        `--\n-- Name: DEFAULT PRIVILEGES FOR ${k}; Type: DEFAULT ACL; Schema: platform; Owner: -\n--\n\nALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA platform GRANT ${k === "FUNCTIONS" ? "EXECUTE" : "ALL"} ON ${k} TO service_role;\n\n\n`,
    ),
    "--\n-- Name: SCHEMA public; Type: ACL; Schema: -; Owner: -\n--\n\nGRANT USAGE ON SCHEMA public TO postgres;\nGRANT USAGE ON SCHEMA public TO anon;\n\n\n",
    "--\n-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: -\n--\n\nALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM anon;\n\n\n",
    "--\n-- Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: -\n--\n\nALTER DEFAULT PRIVILEGES FOR ROLE supabase_admin IN SCHEMA public GRANT ALL ON TABLES TO anon;\n\n\n",
    "--\n-- PostgreSQL database dump complete\n--\n\n\\unrestrict abc123\n\n",
  ].join("");

  it("leaves out the public schema, public's default ACLs and the grant to postgres, keeps the rest whole", () => {
    const { sql, dropped } = filterSchemaDump(stripPsql(dump), "-- banner\n");
    expect(sql).not.toMatch(/^\\/m);
    expect(sql).not.toMatch(/CREATE SCHEMA public/);
    expect(sql).not.toMatch(/FOR ROLE/);
    expect(sql).not.toMatch(/IN SCHEMA public/);
    expect(sql).not.toMatch(/TO postgres/);
    expect(sql).toContain("GRANT USAGE ON SCHEMA public TO anon;\n");
    expect(sql).toContain(
      "CREATE FUNCTION platform.f() RETURNS int LANGUAGE sql AS $$select 1$$;\n",
    );
    expect(dropped).toEqual([
      "Name: public; Type: SCHEMA; Schema: -; Owner: -",
      "Name: SCHEMA public; Type: ACL; Schema: -; Owner: - (its line GRANT USAGE ON SCHEMA public TO postgres;)",
      "Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: - (role postgres)",
      "Name: DEFAULT PRIVILEGES FOR TABLES; Type: DEFAULT ACL; Schema: public; Owner: - (role supabase_admin)",
    ]);
  });

  it("keeps service_role's default privileges in platform, with no FOR ROLE, after everything else", () => {
    const { sql } = filterSchemaDump(stripPsql(dump), "");
    const tail = sql.slice(
      sql.indexOf("GRANT USAGE ON SCHEMA public TO anon;"),
    );
    expect(tail.match(/^ALTER DEFAULT PRIVILEGES .*$/gm)).toEqual([
      "ALTER DEFAULT PRIVILEGES IN SCHEMA platform GRANT ALL ON SEQUENCES TO service_role;",
      "ALTER DEFAULT PRIVILEGES IN SCHEMA platform GRANT EXECUTE ON FUNCTIONS TO service_role;",
      "ALTER DEFAULT PRIVILEGES IN SCHEMA platform GRANT ALL ON TABLES TO service_role;",
    ]);
    expect(sql.match(/ALTER DEFAULT PRIVILEGES/g)).toHaveLength(3);
  });

  it("stops at a default privilege it does not know", () => {
    expect(() =>
      filterSchemaDump(
        stripPsql(
          dump.replace(
            "SCHEMA public GRANT ALL ON TABLES TO anon",
            "SCHEMA platform GRANT ALL ON TABLES TO anon",
          ),
        ),
        "",
      ),
    ).toThrow(/an unexpected default privilege/);
  });

  it("refuses a dump with a CR", () => {
    expect(() => splitDump(dump.replace(/\n/g, "\r\n"))).toThrow(/CR/);
  });

  it("finds a name that is not allowed", () => {
    const raw = splitDump(stripPsql(dump)).entries;
    // The raw dump names the postgres role; the filter takes those out.
    expect(namingFindings(raw)).toHaveLength(6);
    // make.mts refuses to write a baseline that names one.
    expect(() =>
      filterSchemaDump(
        stripPsql(dump.replace("select 1", "select count(*) from auth.users")),
        "",
      ),
    ).toThrow(
      "the baseline would name what it must not:\n- Name: f(); Type: FUNCTION; Schema: platform; Owner: -: names auth.",
    );
  });

  it("finds platform_server, in any case (neon-move-plan.md §8a point 7: never beside service_role; its grants are the Neon-only step's)", () => {
    for (const named of [
      "select current_setting('role') = 'platform_server'",
      "select platform_private.app_role() in ('service_role', 'PLATFORM_SERVER')",
    ])
      expect(() =>
        filterSchemaDump(stripPsql(dump.replace("select 1", named)), ""),
      ).toThrow(
        "the baseline would name what it must not:\n- Name: f(); Type: FUNCTION; Schema: platform; Owner: -: names platform_server",
      );
  });
});

describe("topLevelRowWrites", () => {
  it("counts top-level writes, never one inside a function body, string or comment", () => {
    const sql = `
insert into vehicle_types (key) values ('car');
-- insert into nope values (1);
create function f() returns void language sql as $$ insert into inside values (1) $$;
select 'insert into str values (1)';
update platform.tenants set x = 1;
insert into public.stations select * from t;
`;
    expect(topLevelRowWrites(sql).map((w) => `${w.verb} ${w.table}`)).toEqual([
      "insert into public.vehicle_types",
      "update platform.tenants",
      "insert into public.stations",
    ]);
  });
});
