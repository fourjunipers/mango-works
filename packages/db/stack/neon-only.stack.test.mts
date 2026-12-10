// Point 7's Neon-only step (neon-move-plan.md §8a point 7, D5; row 2f): the
// runner applies supabase/neon-only/20261220000100_platform_server_grants.sql
// on the new stack (local and Neon), never on Supabase. On a fresh database
// it runs after the baseline and the migrations before it, and leaves the 14
// price-writing functions callable by platform_server (and by service_role
// where it could before) and not by authenticated. The test setup no longer
// runs it.
import { beforeAll, describe, expect, it } from "vitest";
import {
  ALLOWED_CLASS_USES,
  CLASS_USES_SQL,
} from "../baseline/posix-classes.mts";
import {
  bootstrappedDatabase,
  migrate,
  query,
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
