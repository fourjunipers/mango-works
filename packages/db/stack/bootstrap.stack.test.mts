// The bootstrap's own test (neon-move-plan.md §8a point 11: role attributes
// and the grants to authenticator are not in a schema dump, so they are
// checked here), and the image's extensions.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  BOOTSTRAP,
  bootstrappedDatabase,
  query,
  stackUrl,
  withClient,
} from "./helpers.mts";

type Role = {
  rolname: string;
  rolsuper: boolean;
  rolinherit: boolean;
  rolcreaterole: boolean;
  rolcreatedb: boolean;
  rolcanlogin: boolean;
  rolreplication: boolean;
  rolbypassrls: boolean;
};

const ROLES = [
  "anon",
  "authenticated",
  "authenticator",
  "better_auth_login",
  "platform_server",
  "service_role",
];

describe("the roles", () => {
  it("each has exactly its attributes", async () => {
    const rows = await query<Role>(
      stackUrl(),
      `select rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin,
              rolreplication, rolbypassrls
         from pg_roles where rolname = any($1) order by rolname`,
      [ROLES],
    );
    const none = {
      rolsuper: false,
      rolinherit: false,
      rolcreaterole: false,
      rolcreatedb: false,
      rolreplication: false,
    };
    expect(rows).toEqual([
      { rolname: "anon", ...none, rolcanlogin: false, rolbypassrls: false },
      {
        rolname: "authenticated",
        ...none,
        rolcanlogin: false,
        rolbypassrls: false,
      },
      // The Data API's login role.
      {
        rolname: "authenticator",
        ...none,
        rolcanlogin: true,
        rolbypassrls: false,
      },
      // Better Auth's login role (neon-move-plan.md §8b.5, step 4.2): its
      // own connection, no token ever names it.
      {
        rolname: "better_auth_login",
        ...none,
        rolcanlogin: true,
        rolbypassrls: false,
      },
      // Never treated as service_role: no bypassrls (§8a point 7).
      {
        rolname: "platform_server",
        ...none,
        rolcanlogin: false,
        rolbypassrls: false,
      },
      // Sees past RLS (spike row 3).
      {
        rolname: "service_role",
        ...none,
        rolcanlogin: false,
        rolbypassrls: true,
      },
    ]);
  });

  it("authenticator may take exactly anon, authenticated, service_role and platform_server", async () => {
    const rows = await query<{
      role: string;
      admin: boolean;
      inherit: boolean;
      set: boolean;
    }>(
      stackUrl(),
      `select r.rolname as role, m.admin_option as admin, m.inherit_option as inherit, m.set_option as set
         from pg_auth_members m
         join pg_roles r on r.oid = m.roleid
         join pg_roles u on u.oid = m.member
        where u.rolname = 'authenticator' order by 1`,
    );
    expect(rows.map((r) => r.role)).toEqual([
      "anon",
      "authenticated",
      "platform_server",
      "service_role",
    ]);
    // Explicit, so nothing depends on whether authenticator inherits (Neon's
    // authenticator is Neon's): no admin, no inherit, set only.
    for (const r of rows)
      expect([r.role, r.admin, r.inherit, r.set]).toEqual([
        r.role,
        false,
        false,
        true,
      ]);
  });

  it("no other role is a member of service_role or platform_server, and authenticator is a member of nothing else", async () => {
    const rows = await query<{ role: string; member: string }>(
      stackUrl(),
      `select r.rolname as role, u.rolname as member
         from pg_auth_members m
         join pg_roles r on r.oid = m.roleid
         join pg_roles u on u.oid = m.member
        where r.rolname in ('service_role', 'platform_server', 'anon', 'authenticated')
          and u.rolname <> 'authenticator'
          and not u.rolsuper`,
    );
    expect(rows).toEqual([]);
  });

  it("statement_timeout = 8s on authenticator only, search_path on Better Auth's login role only; no role a token can name carries a setting", async () => {
    const rows = await query<{ role: string; setconfig: string[] }>(
      stackUrl(),
      `select r.rolname as role, s.setconfig
         from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
        where r.rolname = any($1) order by 1`,
      [ROLES],
    );
    expect(rows).toEqual([
      { role: "authenticator", setconfig: ["statement_timeout=8s"] },
      // Its own schema only, so Better Auth never relies on public (which
      // the Neon-only step 20261221000200 closes to PUBLIC).
      { role: "better_auth_login", setconfig: ["search_path=better_auth"] },
    ]);
  });

  it("Better Auth's login role logs in with its own password (the image sets it from the env) and lands in its own schema", async () => {
    const u = new URL(stackUrl());
    u.username = "better_auth_login";
    u.password =
      process.env.MW_STACK_BETTER_AUTH_PASSWORD ?? "better-auth-local";
    const [row] = await query<{ who: string; path: string }>(
      u.toString(),
      "select current_user as who, current_setting('search_path') as path",
    );
    expect(row).toEqual({ who: "better_auth_login", path: "better_auth" });
  });

  it("Better Auth's login role is no member of any role and is granted to nobody (authenticator can't take it)", async () => {
    const rows = await query(
      stackUrl(),
      `select r.rolname as role, u.rolname as member
         from pg_auth_members m
         join pg_roles r on r.oid = m.roleid
         join pg_roles u on u.oid = m.member
        where (r.rolname = 'better_auth_login' or u.rolname = 'better_auth_login')
          and not u.rolsuper
          -- A role's maker gets an ADMIN-only membership (Postgres 16+, on
          -- Neon the owner role): it passes no right.
          and (m.inherit_option or m.set_option)`,
    );
    expect(rows).toEqual([]);
    expect(
      await query(
        stackUrl(),
        "select rolname from pg_roles where rolname = 'better_auth_login'",
      ),
    ).toEqual([{ rolname: "better_auth_login" }]);
  });

  it("the image's password step names no password in its file", () => {
    const script = readFileSync(
      join(import.meta.dirname, "better-auth-login.sh"),
      "utf8",
    );
    expect(script).toMatch(/^\\getenv pw BETTER_AUTH_LOGIN_PASSWORD$/m);
    expect(script).not.toMatch(/-v pw=/);
    expect(script).toMatch(/^alter role better_auth_login password :'pw';$/m);
  });

  it("the bootstrap grants with inherit false and set true even to an authenticator that inherits", async () => {
    const sql = readFileSync(BOOTSTRAP, "utf8");
    await withClient(stackUrl(), async (c) => {
      await c.query("begin");
      try {
        await c.query("alter role authenticator inherit");
        await c.query(
          "revoke anon, service_role, platform_server from authenticator",
        );
        await c.query(sql);
        const { rows } = await c.query<{
          role: string;
          inherit: boolean;
          set: boolean;
        }>(
          `select r.rolname as role, m.inherit_option as inherit, m.set_option as set
             from pg_auth_members m
             join pg_roles r on r.oid = m.roleid
             join pg_roles u on u.oid = m.member
            where u.rolname = 'authenticator' and r.rolname <> 'authenticated' order by 1`,
        );
        expect(rows).toEqual([
          { role: "anon", inherit: false, set: true },
          { role: "platform_server", inherit: false, set: true },
          { role: "service_role", inherit: false, set: true },
        ]);
      } finally {
        await c.query("rollback");
      }
    });
  });

  // Step 5.0 D1 (decided by Mark): on Postgres 16+ the role that makes
  // service_role (Neon's owner) gets an ADMIN-only membership and may not
  // `set role` to it; the scripts' direct entry needs it to. The bootstrap
  // gives it to whoever runs it, never inherited. stack/direct.stack.test.mts
  // runs it as an owner made as Neon makes one.
  it("gives its runner service_role with inherit false and set true, and runs again harmlessly (D1)", async () => {
    const sql = readFileSync(BOOTSTRAP, "utf8");
    expect(sql).toMatch(
      /^grant service_role to current_user with inherit false, set true;$/m,
    );
    await withClient(stackUrl(), async (c) => {
      await c.query("begin");
      try {
        await c.query("revoke service_role from current_user");
        await c.query(sql);
        await c.query(sql);
        const { rows } = await c.query<{
          admin: boolean;
          inherit: boolean;
          set: boolean;
        }>(
          `select m.admin_option as admin, m.inherit_option as inherit, m.set_option as set
             from pg_auth_members m
             join pg_roles r on r.oid = m.roleid
            where r.rolname = 'service_role' and m.member = (select oid from pg_roles where rolname = current_user)`,
        );
        expect(rows).toEqual([{ admin: false, inherit: false, set: true }]);
      } finally {
        await c.query("rollback");
      }
    });
  });

  it("the local roles script grants authenticated the same way", () => {
    const script = readFileSync(
      join(import.meta.dirname, "local-roles.sh"),
      "utf8",
    );
    expect(script).toMatch(
      /^grant authenticated to authenticator with inherit false, set true;$/m,
    );
  });

  it("the bootstrap refuses a role that is there with other attributes, rather than changing it", async () => {
    const sql = readFileSync(BOOTSTRAP, "utf8");
    await withClient(stackUrl(), async (c) => {
      await c.query("begin");
      try {
        await c.query("alter role platform_server bypassrls");
        await expect(c.query(sql)).rejects.toThrow(
          /role platform_server exists with other attributes/,
        );
      } finally {
        await c.query("rollback");
      }
    });
    await withClient(stackUrl(), async (c) => {
      await c.query("begin");
      try {
        await c.query("alter role better_auth_login nologin");
        await expect(c.query(sql)).rejects.toThrow(
          /role better_auth_login exists with other attributes/,
        );
      } finally {
        await c.query("rollback");
      }
    });
  });
});

describe("schema extensions", () => {
  it("holds PostGIS and pgcrypto after the bootstrap, and nothing names the auth schema", async () => {
    const db = await bootstrappedDatabase();
    // Run twice: the bootstrap may be run again on a database that has it.
    await query(db.url, readFileSync(BOOTSTRAP, "utf8"));
    const ext = await query<{ extname: string; schema: string }>(
      db.url,
      `select e.extname, n.nspname as schema from pg_extension e
         join pg_namespace n on n.oid = e.extnamespace order by 1`,
    );
    expect(ext).toEqual([
      { extname: "pgcrypto", schema: "extensions" },
      { extname: "plpgsql", schema: "pg_catalog" },
      { extname: "postgis", schema: "extensions" },
    ]);
    const usage = await query<{ role: string; usage: boolean }>(
      db.url,
      `select r as role, has_schema_privilege(r, 'extensions', 'usage') as usage
         from unnest(array['anon', 'authenticated', 'service_role', 'platform_server']) r order by 1`,
    );
    expect(usage).toEqual([
      { role: "anon", usage: true },
      { role: "authenticated", usage: true },
      { role: "platform_server", usage: false },
      { role: "service_role", usage: true },
    ]);
    expect(
      await query(
        db.url,
        "select nspname from pg_namespace where nspname in ('auth', 'storage', 'cron', 'vault')",
      ),
    ).toEqual([]);
  });

  it("the image offers the extensions at Neon's versions where a package exists (§8a point 9)", async () => {
    const rows = await query<{ name: string; default_version: string }>(
      stackUrl(),
      `select name, default_version from pg_available_extensions
        where name in ('postgis', 'pg_cron', 'btree_gist', 'pgcrypto', 'citext') order by 1`,
    );
    expect(rows).toEqual([
      { name: "btree_gist", default_version: "1.7" },
      { name: "citext", default_version: "1.6" },
      // pg_cron is installed in the image, never created by the baseline.
      { name: "pg_cron", default_version: "1.6" },
      { name: "pgcrypto", default_version: "1.3" },
      // Neon: 3.5.7. No package of it exists for Postgres 17 (Dockerfile).
      { name: "postgis", default_version: "3.5.2" },
    ]);
    const [{ v }] = await query<{ v: string }>(
      stackUrl(),
      "select current_setting('server_version') as v",
    );
    expect(v).toMatch(/^17\./);
  });
});

// The database's text order (open point 18, decided by Mark on 10 Dec 2026):
// ICU en-US, as on staging and live, and as Neon's app database is made
// (`create database … locale_provider icu icu_locale 'en-US' template
// template0`). The image's initdb arguments set it (Dockerfile), and every
// database made later copies it from template1. The ICU version is not
// checked: it differs between hosts (neon-move-plan.md, point 18).
describe("the locale", () => {
  const LOCALE = `select datlocprovider::text, datcollate, datctype, datlocale
                    from pg_database where datname = current_database()`;
  const ICU_EN_US = {
    datlocprovider: "i",
    datcollate: "en_US.UTF-8",
    datctype: "en_US.UTF-8",
    datlocale: "en-US",
  };

  it("the stack's postgres database is ICU en-US, as staging, live and Neon's app database", async () => {
    expect(await query(stackUrl(), LOCALE)).toEqual([ICU_EN_US]);
  });

  it("so is a database made later, bootstrapped as on Neon", async () => {
    const db = await bootstrappedDatabase();
    expect(await query(db.url, LOCALE)).toEqual([ICU_EN_US]);
  });
});
