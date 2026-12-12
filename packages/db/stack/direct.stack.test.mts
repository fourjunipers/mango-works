// `@mango/db/direct` on the new stack (neon-move-plan.md row 5.4; step 5.0
// D1, D2 and Fable's F4): the scripts' direct connection, run as the
// database's owner would run it on Neon.
//
// The stack's own login is `postgres`, a superuser, which sees past RLS and
// may take any role: no proof of anything. So the file makes an owner as Neon
// makes one: a login role with createrole and no superuser, whose membership
// in service_role is ADMIN only (what Postgres 16+ gives a role's maker, D1),
// and a database of its own with the baseline loaded. The entry connects as
// that owner. Dropped again at the end.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { directAddress } from "../src/direct/address.ts";
import { probe } from "../src/direct/pool.ts";
import {
  directPool,
  runAs,
  type DirectClient,
  type DirectPool,
} from "../src/direct/index.ts";
import {
  BOOTSTRAP,
  bootstrappedDatabase,
  migrateBaselineOnly,
  query,
  stackUrl,
  withClient,
} from "./helpers.mts";

const OWNER = `mw_direct_owner_${process.pid}`;
const PASSWORD = randomBytes(18).toString("hex");

/** The bootstrap's D1 line, as the file has it (one statement, its own line). */
function bootstrapGrant(): string {
  const lines = readFileSync(BOOTSTRAP, "utf8")
    .split("\n")
    .filter((l) => /^grant service_role to current_user\b/.test(l));
  expect(lines).toEqual([
    "grant service_role to current_user with inherit false, set true;",
  ]);
  return lines[0];
}

let db: { name: string; url: string };
let ownerUrl: string;
let pools: DirectPool[] = [];

/** A pool of the entry's own, at the owner's address, one connection. */
function ownerPool(max = 1): DirectPool {
  const a = directAddress({ MW_DIRECT_DATABASE_URL: ownerUrl });
  if (!a.ok) throw new Error(a.message);
  const p = directPool(a.config, { max });
  pools.push(p);
  return p;
}

const WHO = `select current_user::text as who, session_user::text as login,
                   coalesce(current_setting('request.jwt.claims', true), '') as claims,
                   pg_backend_pid() as pid`;

async function who(c: DirectClient) {
  return (await c.query(WHO)).rows[0] as {
    who: string;
    login: string;
    claims: string;
    pid: number;
  };
}

/** What a plain connection of the owner's sees (outside the entry). */
async function asOwner<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  return withClient(ownerUrl, fn);
}

beforeAll(async () => {
  db = await bootstrappedDatabase();
  const result = await migrateBaselineOnly(db.url);
  expect(result.baselineLoaded).toBe(true);
  await query(
    stackUrl(),
    `create role ${OWNER} login createrole nosuperuser noinherit password '${PASSWORD}'`,
  );
  // Neon's owner made service_role (the bootstrap): ADMIN only, no set.
  await query(
    stackUrl(),
    `grant service_role to ${OWNER} with admin true, inherit false, set false`,
  );
  // Neon's owner may also take authenticated (step 5.0 D2): what lets a
  // callback's DO block leave a session-level role behind (below).
  await query(
    stackUrl(),
    `grant authenticated to ${OWNER} with inherit false, set true`,
  );
  await query(
    db.url,
    `grant connect, create on database ${db.name} to ${OWNER}`,
  );
  // A table with RLS on and no policy: only a role that sees past RLS sees
  // its row. The owner is not the table's owner, so RLS holds for it.
  await query(
    db.url,
    `create schema direct_test;
     create table direct_test.secret (id int primary key);
     insert into direct_test.secret values (1);
     alter table direct_test.secret enable row level security;
     grant usage on schema direct_test to ${OWNER}, service_role, authenticated;
     grant select on direct_test.secret to ${OWNER}, service_role, authenticated;
     grant usage on schema platform_private to ${OWNER};
     grant execute on function platform_private.app_role() to ${OWNER};`,
  );
  const u = new URL(db.url);
  u.username = OWNER;
  u.password = PASSWORD;
  ownerUrl = u.toString();
}, 180_000);

afterAll(async () => {
  for (const p of pools) await p.end().catch(() => {});
  pools = [];
  if (db) {
    await query(stackUrl(), `drop database if exists ${db.name} with (force)`);
  }
  await query(stackUrl(), `drop role if exists ${OWNER}`).catch(async () => {
    await query(stackUrl(), `revoke service_role from ${OWNER} cascade`);
    await query(stackUrl(), `drop role if exists ${OWNER}`);
  });
});

describe("the bootstrap's grant (D1)", () => {
  it("without it the owner may not take service_role: 42501, the callback never runs", async () => {
    const pool = ownerPool();
    let ran = false;
    await expect(
      runAs(pool, "service_role", async () => {
        ran = true;
      }),
    ).rejects.toMatchObject({ code: "42501", message: "direct: 42501" });
    expect(ran).toBe(false);
  });

  it("the owner gives it to itself, and runs it again harmlessly: inherit false, set true", async () => {
    const line = bootstrapGrant();
    await asOwner(async (c) => {
      await c.query(line);
      await c.query(line);
    });
    const rows = await query<{
      admin: boolean;
      inherit: boolean;
      set: boolean;
    }>(
      stackUrl(),
      `select m.admin_option as admin, m.inherit_option as inherit, m.set_option as set
         from pg_auth_members m
         join pg_roles r on r.oid = m.roleid
         join pg_roles u on u.oid = m.member
        where r.rolname = 'service_role' and u.rolname = $1
        order by 1`,
      [OWNER],
    );
    // Two memberships: the maker's ADMIN-only one, and the owner's own.
    expect(rows).toEqual([
      { admin: false, inherit: false, set: true },
      { admin: true, inherit: false, set: false },
    ]);
    // Never inherited: outside the entry the owner still sees no row.
    await asOwner(async (c) => {
      const { rows: seen } = await c.query("select id from direct_test.secret");
      expect(seen).toEqual([]);
    });
  });
});

describe("runAs(): inside the callback", () => {
  it("current_user is service_role, the claims are the constant, app_role() answers service_role, RLS is past", async () => {
    const pool = ownerPool();
    const got = await runAs(pool, "service_role", async (c) => {
      const w = await who(c);
      const role = (await c.query("select platform_private.app_role() as role"))
        .rows[0].role;
      const rows = (await c.query("select id from direct_test.secret")).rows;
      return { w, role, rows };
    });
    expect(got.w).toMatchObject({
      who: "service_role",
      login: OWNER,
      claims: '{"role":"service_role"}',
    });
    expect(got.role).toBe("service_role");
    expect(got.rows).toEqual([{ id: 1 }]);
  });

  it("refuses a session set, a role change and the claims through its API: nothing sent, rolled back", async () => {
    const pool = ownerPool();
    for (const text of [
      "set statement_timeout = '4s'",
      "set role authenticated",
      "set session authorization default",
      "reset role",
      "select set_config('request.jwt.claims', '{\"role\":\"authenticated\"}', false)",
      "commit",
      "select 1; set role anon",
    ])
      await expect(
        runAs(pool, "service_role", (c) => c.query(text)),
      ).rejects.toMatchObject({ code: "statement_refused" });
    await asOwner(async (c) => {
      expect((await c.query("show statement_timeout")).rows[0]).not.toEqual({
        statement_timeout: "4s",
      });
    });
  });

  it.each(["authenticated", "anon", "platform_server", OWNER, "postgres"])(
    "refuses %j: only service_role",
    async (role) => {
      const pool = ownerPool();
      await expect(
        runAs(pool, role as "service_role", async () => {}),
      ).rejects.toMatchObject({ code: "role_refused" });
    },
  );
});

describe("runAs(): after the callback the pooled connection is the owner's again", () => {
  it("after a commit and after a rollback: the same backend, the owner, no claims", async () => {
    const pool = ownerPool(1);
    const inside = await runAs(pool, "service_role", (c) => who(c));
    expect(inside.who).toBe("service_role");
    expect(await probe(pool)).toEqual({
      who: OWNER,
      claims: "",
      pid: inside.pid,
    });
    await expect(
      runAs(pool, "service_role", async (c) => {
        await c.query("select 1/0");
      }),
    ).rejects.toMatchObject({ code: "22012", message: "direct: 22012" });
    expect(await probe(pool)).toEqual({
      who: OWNER,
      claims: "",
      pid: inside.pid,
    });
  });

  it("two callbacks on one pool never see each other's role", async () => {
    const pool = ownerPool(2);
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let firstStarted!: () => void;
    const started = new Promise<void>((r) => (firstStarted = r));
    const first = runAs(pool, "service_role", async (c) => {
      firstStarted();
      await held;
      return who(c);
    });
    // (If the first is refused, it never starts: no wait for it then.)
    await Promise.race([started, first]);
    // Meanwhile the pool's other connection, outside any callback.
    const second = await probe(pool);
    release();
    const one = await first;
    expect(one.who).toBe("service_role");
    expect(second).toMatchObject({ who: OWNER, claims: "" });
    expect(second.pid).not.toBe(one.pid);
  });
});

// The statement filter is a guard, not a boundary: a DO block's own text is
// dollar-quoted, so what it executes is never read. A session-level role or
// claims set inside one would outlive the commit while the check before it
// passes (a `set local` put back on top). On Neon the address is pooled
// (PgBouncer, transaction mode): a read after the commit may run on another
// server backend, so the entry sets the session's role and claims back
// inside the transaction, on the backend that ran it, and reads them there
// before the commit. The local stack has no pooler: the same backend
// (pg_backend_pid) is read after.
describe("runAs(): a callback that sets something for the session", () => {
  async function putBack(statement: string) {
    const pool = ownerPool(1);
    const before = await probe(pool);
    const inside = await runAs(pool, "service_role", async (c) => {
      await c.query(statement);
      return who(c);
    });
    // The check before the commit passed: the local role is service_role.
    expect(inside).toMatchObject({ who: "service_role", pid: before.pid });
    // Committed, and the backend that ran it is the login role again, with
    // no claims.
    expect(await probe(pool)).toEqual({
      who: OWNER,
      claims: "",
      pid: before.pid,
    });
    const next = await runAs(pool, "service_role", (c) => who(c));
    expect(next).toMatchObject({
      who: "service_role",
      login: OWNER,
      claims: '{"role":"service_role"}',
      pid: before.pid,
    });
  }

  it("set_config('role', 'authenticated', false) inside a DO block, service_role put back locally: committed, the backend the owner's again", async () => {
    await putBack(
      "do $$ begin perform set_config('role', 'authenticated', false); perform set_config('role', 'service_role', true); end $$",
    );
  });

  it("a session-level role set inside a DO block, a local service_role on top: committed, the backend the owner's again", async () => {
    await putBack(
      "do $$ begin execute 'set session role authenticated'; execute 'set local role service_role'; end $$",
    );
  });

  it("session-level claims set inside a DO block, the constant put back locally: committed, no claims left", async () => {
    await putBack(
      `do $$ begin execute 'set session request.jwt.claims = ''{"role":"anon"}'''; execute 'set local request.jwt.claims = ''{"role":"service_role"}'''; end $$`,
    );
  });

  it("after a rollback the session set is undone with it: the error's own code, the connection kept clean", async () => {
    const pool = ownerPool(1);
    const before = await probe(pool);
    await expect(
      runAs(pool, "service_role", (c) =>
        c.query(
          "do $$ begin execute 'set session role authenticated'; execute 'set local role service_role'; perform 1/0; end $$",
        ),
      ),
    ).rejects.toMatchObject({ code: "22012" });
    const after = await probe(pool);
    expect(after).toEqual({ who: OWNER, claims: "", pid: before.pid });
  });
});
