// Point 7's Neon-only step (neon-move-plan.md §8a point 7, D5; row 2f): the
// runner applies supabase/neon-only/20261220000100_platform_server_grants.sql
// on the new stack (local and Neon), never on Supabase. On a fresh database
// it runs after the baseline and the migrations before it, and leaves the 14
// price-writing functions callable by platform_server (and by service_role
// where it could before) and not by authenticated. The test setup no longer
// runs it.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  ALLOWED_CLASS_USES,
  CLASS_USES_SQL,
} from "../baseline/posix-classes.mts";
import {
  bootstrappedDatabase,
  migrate,
  query,
  REPO,
  withClient,
} from "./helpers.mts";

const FOURTEEN = [
  "create_order",
  "hold_order",
  "reserve_order",
  "save_order",
  "add_to_order",
  "change_rental_dates",
  "cancel_rental",
  "return_rental",
  "extend_rental",
  "swap_rental_unit",
  "return_early",
  "edit_return_time",
  "change_late_charge",
  "swap_order_coupon",
];

let db: { name: string; url: string };

beforeAll(async () => {
  db = await bootstrappedDatabase();
  await migrate(db.url);
}, 180_000);

describe("the Neon-only step on a fresh database", () => {
  it("is recorded as applied from supabase/neon-only, after the last migration before it", async () => {
    const rows = await query<{ version: string; folder: string; via: string }>(
      db.url,
      `select version, folder, via from migration_history.applied
        where version >= '20261219000000' order by version`,
    );
    expect(rows.slice(0, 4)).toEqual([
      { version: "20261219000100", folder: "migrations", via: "file" },
      { version: "20261219000200", folder: "migrations", via: "file" },
      { version: "20261220000100", folder: "neon-only", via: "file" },
      { version: "20261220000200", folder: "migrations", via: "file" },
    ]);
  });

  // service_role keeps what it had: 12 of the 14. edit_return_time and
  // change_late_charge were granted to authenticated only (§8a point 7's
  // table), so on the new stack only platform_server may call them.
  const STAFF_ONLY = ["change_late_charge", "edit_return_time"];

  it("leaves each of the 14 executable by platform_server (and service_role as before), not by authenticated, anon or PUBLIC", async () => {
    const rows = await query<{ line: string }>(
      db.url,
      `select p.proname || ' ps:' || has_function_privilege('platform_server', p.oid, 'execute')
              || ' sr:' || has_function_privilege('service_role', p.oid, 'execute')
              || ' au:' || has_function_privilege('authenticated', p.oid, 'execute')
              || ' an:' || has_function_privilege('anon', p.oid, 'execute')
              || ' pu:' || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null) as line
         from pg_proc p
        where p.pronamespace = 'platform'::regnamespace and p.proname = any ($1)
        order by p.proname`,
      [FOURTEEN],
    );
    expect(rows.map((r) => r.line)).toEqual(
      [...FOURTEEN]
        .sort()
        .map(
          (f) =>
            `${f} ps:true sr:${!STAFF_ONLY.includes(f)} au:false an:false pu:false`,
        ),
    );
  });

  it("leaves the two that type an extra charge (20270101002960) and the pencil on a saved line (20270101003795) executable by platform_server alone; their void by authenticated", async () => {
    const rows = await query<{ line: string }>(
      db.url,
      `select p.proname || ' ' || (
                select string_agg(a.grantee::regrole::text, ',' order by a.grantee::regrole::text)
                  from aclexplode(p.proacl) a where a.grantee <> p.proowner) as line
         from pg_proc p
        where p.pronamespace = 'platform'::regnamespace
          and p.proname in ('add_staff_charge', 'add_unit_charge', 'change_line_price', 'void_staff_charge')
        order by p.proname`,
    );
    expect(rows.map((r) => r.line)).toEqual([
      "add_staff_charge platform_server",
      "add_unit_charge platform_server",
      "change_line_price platform_server",
      "void_staff_charge authenticated",
    ]);
  });

  it("gives platform_server USAGE on platform and nothing on platform_private", async () => {
    expect(
      await query(
        db.url,
        `select has_schema_privilege('platform_server', 'platform', 'usage') as platform,
                has_schema_privilege('platform_server', 'platform_private', 'usage') as private`,
      ),
    ).toEqual([{ platform: true, private: false }]);
  });
});

/** Every function, procedure or trigger function whose body names
 * platform_server, in any case, in any schema but the system's. */
const NAMING_SQL = `
  select n.nspname || '.' || p.proname as fn
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname not in ('pg_catalog', 'information_schema')
     and p.prosrc ~* 'platform_server'
   order by 1`;

describe("no function body names platform_server (neon-move-plan.md §8a point 7)", () => {
  // A platform_server caller goes down the member branch because every role
  // test compares with 'service_role' only. Naming platform_server beside it
  // would let a staff call skip the member rules.
  it("none, after every migration and the Neon-only step", async () => {
    expect(await query(db.url, NAMING_SQL)).toEqual([]);
  });

  it("the check sees one (made in a transaction that is rolled back)", async () => {
    const seen = await withClient(db.url, async (c) => {
      await c.query("begin");
      try {
        await c.query(
          `create function platform.zz_names_it() returns boolean language sql
             as $$ select platform_private.app_role() in ('service_role', 'Platform_Server') $$`,
        );
        return (await c.query(NAMING_SQL)).rows;
      } finally {
        await c.query("rollback");
      }
    });
    expect(seen).toEqual([{ fn: "platform.zz_names_it" }]);
  });
});

describe("no function body or constraint uses a POSIX class or a class shorthand, apart from the baseline's own, each pinned (neon-move-plan.md, open point 18)", () => {
  // The three locale providers we run (libc locally, builtin on Neon, ICU
  // on Supabase) match different characters for each class: until point 18
  // is settled, name the characters instead (posix-classes.mts says why).
  // save_customer() is not on the list: 20261220000200 names its spaces.
  it("the uses are exactly the allow-list, each with its pin", async () => {
    expect(await query(db.url, CLASS_USES_SQL)).toEqual(
      ALLOWED_CLASS_USES.map(({ name, pin }) => ({ name, pin })).sort((a, b) =>
        a.name < b.name ? -1 : 1,
      ),
    );
  });

  it("the check sees an allowed function given one more \\s, and a new one (made in a transaction that is rolled back)", async () => {
    const seen = await withClient(db.url, async (c) => {
      await c.query("begin");
      try {
        await c.query(String.raw`
          create or replace function platform_private.norm(p_text text) returns text
            language sql immutable set search_path = ''
            as $$ select regexp_replace(regexp_replace(lower(coalesce(p_text, '')), '\s+', '', 'g'), '^\s', '') $$`);
        await c.query(
          `create function platform.zz_upper_class(p text) returns boolean language sql
             as $$ select p ~ '^[[:upper:]]' $$`,
        );
        return (await c.query<{ name: string; pin: string }>(CLASS_USES_SQL))
          .rows;
      } finally {
        await c.query("rollback");
      }
    });
    const pins = new Map(ALLOWED_CLASS_USES.map((u) => [u.name, u.pin]));
    const unlisted = seen.filter((r) => pins.get(r.name) !== r.pin);
    expect(unlisted.map((r) => r.name)).toEqual([
      "platform.zz_upper_class(text)",
      "platform_private.norm(text)",
    ]);
  });
});

// Step 4.2's Neon-only step (20261221000200_platform_better_auth_grants):
// Better Auth's login role gets its schema, its four tables and the three
// functions, nothing else; and PUBLIC loses USAGE on schema public.
describe("Better Auth's login role on a fresh database (step 4.2)", () => {
  it("holds exactly: USAGE on better_auth and platform_private, the four tables' rows, EXECUTE on three functions (link_user, user_disabled and sync_admin_role: 20270101003685)", async () => {
    const rows = await query<{ line: string }>(
      db.url,
      `with g as (
         select 'schema ' || n.nspname || ' ' || a.privilege_type as line
           from pg_namespace n, aclexplode(n.nspacl) a
          where a.grantee = 'better_auth_login'::regrole
         union all
         select 'table ' || n.nspname || '.' || c.relname || ' ' || a.privilege_type
           from pg_class c join pg_namespace n on n.oid = c.relnamespace, aclexplode(c.relacl) a
          where a.grantee = 'better_auth_login'::regrole
         union all
         select 'column ' || c.relname || '.' || at.attname
           from pg_attribute at join pg_class c on c.oid = at.attrelid, aclexplode(at.attacl) a
          where a.grantee = 'better_auth_login'::regrole
         union all
         select 'function ' || p.oid::regprocedure::text
           from pg_proc p, aclexplode(p.proacl) a
          where a.grantee = 'better_auth_login'::regrole
         union all
         select 'database ' || a.privilege_type
           from pg_database d, aclexplode(d.datacl) a
          where a.grantee = 'better_auth_login'::regrole
         union all
         select 'default privileges'
           from pg_default_acl d, aclexplode(d.defaclacl) a
          where a.grantee = 'better_auth_login'::regrole
       )
       select line from g order by line collate "C"`,
    );
    const tables = ["account", "session", "user", "verification"].flatMap((t) =>
      ["DELETE", "INSERT", "SELECT", "UPDATE"].map(
        (p) => `table better_auth.${t} ${p}`,
      ),
    );
    expect(rows.map((r) => r.line)).toEqual(
      [
        "function platform_private.link_user(uuid,text,text)",
        "function platform_private.sync_admin_role(uuid,boolean)",
        "function platform_private.take_sign_in_try(text,text,text)",
        "function platform_private.user_disabled(uuid)",
        "schema better_auth USAGE",
        "schema platform_private USAGE",
        ...tables,
      ].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
    );
  });

  it("PUBLIC no longer holds USAGE on schema public; anon, authenticated and service_role keep theirs by name", async () => {
    expect(
      await query(
        db.url,
        `select coalesce(r.rolname, 'PUBLIC') as who, a.privilege_type as right
           from pg_namespace n, aclexplode(n.nspacl) a
           left join pg_roles r on r.oid = a.grantee
          where n.nspname = 'public' and a.grantee <> n.nspowner
          order by coalesce(r.rolname, 'PUBLIC') collate "C", a.privilege_type collate "C"`,
      ),
    ).toEqual([
      { who: "anon", right: "USAGE" },
      { who: "authenticated", right: "USAGE" },
      { who: "service_role", right: "USAGE" },
    ]);
  });

  // Every role on the stack that may use schema public, and why. A role
  // that lost PUBLIC's USAGE and is not here: authenticator (the Data API's
  // login role; PostgREST reads its schema cache from the catalog and runs
  // every request as the token's role: postgrest.stack.test.mts),
  // platform_server (its 14 functions are in platform and run as their
  // owner with an empty search path), better_auth_login (its own schema
  // only) and, on Neon, Neon's `anonymous` (a token with no role).
  it("the roles that may use public: anon, authenticated and service_role, apart from superusers, the owner and the roles that read or write everything", async () => {
    const rows = await query<{ rolname: string }>(
      db.url,
      `select rolname from pg_roles
        where has_schema_privilege(oid, 'public', 'usage')
          and not rolsuper
          and not pg_has_role(oid, 'pg_database_owner', 'usage')
          and not pg_has_role(oid, 'pg_read_all_data', 'usage')
          and not pg_has_role(oid, 'pg_write_all_data', 'usage')
        order by rolname collate "C"`,
    );
    expect(rows.map((r) => r.rolname)).toEqual([
      "anon",
      "authenticated",
      "service_role",
    ]);
  });
});

/**
 * The two rights of better_auth_login that 20270101003685 takes away, and
 * without the one it gives. The steps before it expect that: a case that runs
 * one of those again puts it back first, in its own transaction.
 */
const AS_BEFORE = `
  grant execute on function platform_private.disable_user(uuid), platform_private.wipe_user(uuid) to better_auth_login;
  revoke execute on function platform_private.take_sign_in_try(text, text, text) from better_auth_login`;

// Step 4.3's Neon-only step (20261222000200): better_auth_login gets
// user_disabled(), and its end check also refuses USAGE on schema public held
// by Neon's anonymous (where it exists) or platform_server, by name or by
// membership (Fable's N1 on PR 178). Each case runs the step again inside a
// transaction that is rolled back.
describe("step 4.3's Neon-only end check (Fable's N1)", () => {
  const step = () =>
    readFileSync(
      join(REPO, "supabase/neon-only/20261222000200_platform_better_auth_user_disabled.sql"),
      "utf8",
    );

  /**
   * The step run after `before`, rolled back: "" or the error's message.
   * Step 4.4 (20261223000200) gave better_auth_login a fifth function, which
   * this merged step's end check (written for four) refuses: each case takes
   * that grant back first, so the step is checked as it stood; and gives the
   * two that 20270101003685 took away (AS_BEFORE).
   */
  const runAfter = (before: string) =>
    withClient(db.url, async (c) => {
      await c.query("begin");
      try {
        await c.query(AS_BEFORE);
        await c.query(
          "revoke execute on function platform_private.sync_admin_role(uuid, boolean) from better_auth_login",
        );
        await c.query(before);
        await c.query(step());
        return "";
      } catch (e) {
        return (e as Error).message;
      } finally {
        await c.query("rollback");
      }
    });

  it("passes as the stack stands (and may run again)", async () => {
    expect(await runAfter("select 1")).toBe("");
  });

  it("refuses platform_server holding USAGE on public by name", async () => {
    expect(await runAfter("grant usage on schema public to platform_server")).toMatch(
      /platform_server may use schema public/,
    );
  });

  // platform_server is NOINHERIT: a membership passes it rights only when
  // granted WITH INHERIT TRUE (a SET-only one passes none until a SET ROLE,
  // which then acts as the other role, not as platform_server).
  it("refuses platform_server holding it through a membership that passes rights", async () => {
    expect(
      await runAfter(`
        create role zz_public_user nologin;
        grant usage on schema public to zz_public_user;
        grant zz_public_user to platform_server with inherit true;`),
    ).toMatch(/platform_server may use schema public/);
  });

  it("refuses Neon's anonymous holding it, where the role exists", async () => {
    expect(
      await runAfter(`
        create role anonymous nologin;
        grant usage on schema public to anonymous;`),
    ).toMatch(/anonymous may use schema public/);
  });

  it("refuses better_auth_login reaching a fifth function", async () => {
    expect(
      await runAfter(`
        create function platform_private.zz_fifth() returns int language sql as 'select 1';
        grant execute on function platform_private.zz_fifth() to better_auth_login;`),
    ).toMatch(/better_auth_login may execute/);
  });
});

// Step 4.4's Neon-only step (20261223000200): better_auth_login gets
// sync_admin_role(), and the end check closes three gaps of the earlier
// steps (carried fix 3e from step 4.3): Neon's anonymous and PUBLIC are
// checked against all five functions, not only link_session(); CREATE on a
// database counts as reach; and every grantee of the five and of
// link_session() is the owner (or, for the five, better_auth_login), in
// place of a list of named roles. Each case runs the step again inside a
// transaction that is rolled back.
describe("step 4.4's Neon-only step (sync_admin_role, fix 3e)", () => {
  const step = () =>
    readFileSync(
      join(REPO, "supabase/neon-only/20261223000200_platform_better_auth_role_sync_grant.sql"),
      "utf8",
    );

  const runAfter = (before: string) =>
    withClient(db.url, async (c) => {
      await c.query("begin");
      try {
        await c.query(AS_BEFORE);
        await c.query(before);
        await c.query(step());
        return "";
      } catch (e) {
        return (e as Error).message;
      } finally {
        await c.query("rollback");
      }
    });

  it("passes as the stack stands (and may run again)", async () => {
    expect(await runAfter("select 1")).toBe("");
  });

  it("grants better_auth_login EXECUTE on sync_admin_role(), from a stack without it", async () => {
    const seen = await withClient(db.url, async (c) => {
      await c.query("begin");
      try {
        await c.query(AS_BEFORE);
        await c.query(
          "revoke execute on function platform_private.sync_admin_role(uuid, boolean) from better_auth_login",
        );
        await c.query(step());
        const { rows } = await c.query<{ ok: boolean }>(
          "select has_function_privilege('better_auth_login', 'platform_private.sync_admin_role(uuid, boolean)', 'execute') as ok",
        );
        return rows[0].ok;
      } finally {
        await c.query("rollback");
      }
    });
    expect(seen).toBe(true);
  });

  it("refuses better_auth_login holding CREATE on the database", async () => {
    expect(
      await runAfter(`
        do $$ begin
          execute format('grant create on database %I to better_auth_login', current_database());
        end $$;`),
    ).toMatch(/better_auth_login may create in database/);
  });

  for (const fn of [
    "link_user(uuid, text, text)",
    "disable_user(uuid)",
    "wipe_user(uuid)",
    "user_disabled(uuid)",
    "sync_admin_role(uuid, boolean)",
  ]) {
    it(`refuses Neon's anonymous executing ${fn}, where the role exists`, async () => {
      expect(
        await runAfter(`
          create role anonymous nologin;
          grant execute on function platform_private.${fn} to anonymous;`),
      ).toMatch(/wrong EXECUTE|other than its owner/);
    });

    it(`refuses PUBLIC executing ${fn}`, async () => {
      expect(
        await runAfter(`grant execute on function platform_private.${fn} to public;`),
      ).toMatch(/other than its owner/);
    });
  }

  it("refuses any grantee of link_session() but its owner, whatever the role (better_auth_login included)", async () => {
    expect(
      await runAfter(`
        create role zz_any nologin;
        grant execute on function platform_private.link_session() to zz_any;`),
    ).toMatch(/link_session\(\) granted to someone other than its owner/);
    expect(
      await runAfter(
        "grant execute on function platform_private.link_session() to better_auth_login;",
      ),
      // Refused by the reach check first (a sixth function it may execute).
    ).toMatch(/better_auth_login may execute platform_private\.link_session\(\)|link_session\(\) granted to someone other than its owner/);
  });

  it("refuses a grantee of the five other than the owner and better_auth_login (a role no list names)", async () => {
    expect(
      await runAfter(`
        create role zz_any nologin;
        grant execute on function platform_private.user_disabled(uuid) to zz_any;`),
    ).toMatch(/other than its owner and better_auth_login/);
  });

  it("refuses better_auth_login reaching a sixth function", async () => {
    expect(
      await runAfter(`
        create function platform_private.zz_sixth() returns int language sql as 'select 1';
        grant execute on function platform_private.zz_sixth() to better_auth_login;`),
    ).toMatch(/better_auth_login may execute/);
  });
});

// Step 4.5's Neon-only step (20261225000200), carried from Fable's review of
// step 4.4: a tighter end check of better_auth_login, and nothing granted.
//   - Each of select, insert, update and delete is checked separately on
//     each of Better Auth's tables: the earlier checks asked
//     has_table_privilege(..., 'select, insert, update, delete'), which is
//     true when ANY one is held, so a table with SELECT only passed.
//   - Better Auth's tables are exactly account, session, user and
//     verification: a fifth relation in schema better_auth fails, and so
//     does one of the four missing.
//   - No pg_default_acl entry made by better_auth_login (FOR ROLE) or naming
//     it as a grantee.
//   - The role's attributes as bootstrap.sql sets them: login, noinherit, and
//     no superuser, createrole, createdb, replication or bypassrls.
describe("step 4.5's Neon-only end check (Fable's review of 4.4)", () => {
  const STEP = "supabase/neon-only/20261225000200_platform_better_auth_login_end_check.sql";
  const step = () => readFileSync(join(REPO, STEP), "utf8");
  const step44 = () =>
    readFileSync(
      join(REPO, "supabase/neon-only/20261223000200_platform_better_auth_role_sync_grant.sql"),
      "utf8",
    );

  const runAfter = (before: string, sql = step) =>
    withClient(db.url, async (c) => {
      await c.query("begin");
      try {
        await c.query(AS_BEFORE);
        await c.query(before);
        await c.query(sql());
        return "";
      } catch (e) {
        return (e as Error).message;
      } finally {
        await c.query("rollback");
      }
    });

  it("is recorded as applied from supabase/neon-only", async () => {
    expect(
      await query(
        db.url,
        "select folder from migration_history.applied where version = '20261225000200'",
      ),
    ).toEqual([{ folder: "neon-only" }]);
  });

  it("passes as the stack stands (and may run again)", async () => {
    expect(await runAfter("select 1")).toBe("");
  });

  it("refuses a table with SELECT only, which step 4.4's check let through", async () => {
    const selectOnly =
      "revoke insert, update, delete on better_auth.verification from better_auth_login";
    expect(await runAfter(selectOnly, step44)).toBe("");
    expect(await runAfter(selectOnly)).toMatch(
      /better_auth_login lacks delete on better_auth\.verification, insert on better_auth\.verification, update on better_auth\.verification/,
    );
  });

  for (const table of ["account", "session", "user", "verification"])
    for (const right of ["select", "insert", "update", "delete"])
      it(`refuses better_auth_login without ${right} on ${table}`, async () => {
        expect(
          await runAfter(`revoke ${right} on better_auth."${table}" from better_auth_login`),
        ).toMatch(new RegExp(`lacks ${right} on better_auth\\.${table}`));
      });

  for (const right of ["truncate", "references", "trigger", "maintain"])
    it(`refuses better_auth_login holding ${right} on a Better Auth table`, async () => {
      expect(
        await runAfter(`grant ${right} on better_auth.session to better_auth_login`),
      ).toMatch(/better_auth_login holds (truncate|references|trigger|maintain) on better_auth\.session/);
    });

  it("refuses a fifth table in better_auth, even with exactly the four rights", async () => {
    expect(
      await runAfter(`
        create table better_auth.zz_fifth (id uuid primary key);
        grant select, insert, update, delete on better_auth.zz_fifth to better_auth_login;`),
    ).toMatch(/Better Auth's tables are not exactly account, session, user, verification/);
  });

  it("refuses a view in better_auth too", async () => {
    expect(
      await runAfter("create view better_auth.zz_view as select 1 as one"),
    ).toMatch(/Better Auth's tables are not exactly/);
  });

  it("refuses one of the four missing (renamed)", async () => {
    expect(
      await runAfter("alter table better_auth.verification rename to zz_verification"),
    ).toMatch(/Better Auth's tables are not exactly/);
  });

  it("refuses a default-privileges entry made by better_auth_login (FOR ROLE)", async () => {
    expect(
      await runAfter(
        "alter default privileges for role better_auth_login in schema better_auth grant select on tables to anon",
      ),
    ).toMatch(/default privileges made by or naming better_auth_login/);
  });

  it("refuses a default-privileges entry naming better_auth_login as a grantee", async () => {
    expect(
      await runAfter(
        "alter default privileges in schema platform grant select on tables to better_auth_login",
      ),
    ).toMatch(/default privileges made by or naming better_auth_login/);
  });

  for (const attribute of ["superuser", "createrole", "createdb", "replication", "bypassrls", "inherit", "nologin"])
    it(`refuses better_auth_login with ${attribute}`, async () => {
      expect(await runAfter(`alter role better_auth_login ${attribute}`)).toMatch(
        /better_auth_login's attributes are not bootstrap\.sql's/,
      );
    });
});

// The sign-in role (20270101003685): better_auth_login signs people in, and
// locking, unlocking and wiping a person are for the database's owner alone.
describe("the sign-in role's step (20270101003685)", () => {
  const step = () =>
    readFileSync(join(REPO, "supabase/neon-only/20270101003685_platform_sign_in_role.sql"), "utf8");
  const runAfter = (before: string) =>
    withClient(db.url, async (c) => {
      await c.query("begin");
      try {
        await c.query(before);
        await c.query(step());
        return "";
      } catch (e) {
        return (e as Error).message;
      } finally {
        await c.query("rollback");
      }
    });

  it("passes as the stack stands (and may run again)", async () => {
    expect(await runAfter("select 1")).toBe("");
  });

  it("takes wipe_user() away where the role holds it", async () => {
    expect(
      await runAfter("grant execute on function platform_private.wipe_user(uuid) to better_auth_login"),
    ).toBe("");
  });

  for (const name of ["disable_user", "enable_user"])
    it(`refuses better_auth_login holding ${name}()`, async () => {
      expect(
        await runAfter(`grant execute on function platform_private.${name}(uuid) to better_auth_login`),
      ).toMatch(/may lock, unlock or wipe a person/);
    });

  it("refuses any other function, a right on another table, and a fifth table in better_auth", async () => {
    expect(
      await runAfter(`
        create function platform_private.zz_more() returns int language sql as 'select 1';
        grant execute on function platform_private.zz_more() to better_auth_login;`),
    ).toMatch(/better_auth_login may execute/);
    expect(
      await runAfter(`
        create table platform_private.zz_table (id int);
        grant select on platform_private.zz_table to better_auth_login;`),
    ).toMatch(/holds a right on platform_private\.zz_table/);
    expect(await runAfter("create table better_auth.zz_fifth (id uuid)")).toMatch(
      /tables are not exactly/,
    );
  });
});
