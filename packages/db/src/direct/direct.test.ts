/**
 * `@mango/db/direct` (neon-move-plan.md, stage 5 build outline, row 5.4;
 * §8b.6 (c); step 5.0 D1, D2, Fable F4): the scripts' direct connection.
 * Unit tests with a fake pool (no database); the stack's own tests are
 * stack/direct.stack.test.mts.
 *
 * - One function runs a callback inside a transaction as `service_role`
 *   and nothing else: `set local role service_role` and the constant claims
 *   `{"role":"service_role"}` (set_config(..., true)) together, then a
 *   check that current_user is service_role and the claims are those,
 *   before the callback runs; again before the commit.
 * - Any other role is refused before a connection is asked for.
 * - The callback's client refuses a session `set`, a role change, the
 *   claims, transaction control and more than one statement.
 * - Nothing it throws carries an error's text or the address: codes only.
 * - The address (MW_DIRECT_DATABASE_URL) is read in one file, and given to
 *   pg as its parts.
 */
import { describe, expect, it, vi } from "vitest";
import { directAddress, DIRECT_ADDRESS_VARIABLE } from "./address";
import { DirectError, refusedStatement, runAs, type DirectPool } from "./index";
import { poolFrom } from "./pool";

/** The read after the commit or the rollback. */
const AFTER =
  "select current_user, session_user, current_setting('request.jwt.claims', true) as claims";
/** Inside the transaction, before the commit: the session set back, then read. */
const RESET_SESSION =
  "select set_config('role', 'none', false), set_config('request.jwt.claims', '', false)";
const BEFORE_COMMIT =
  "select session_user, current_user, current_setting('request.jwt.claims', true) as claims";
/** What a clean connection answers either read: its login role, no claims. */
const CLEAN = { current_user: "owner", session_user: "owner", claims: null };

/**
 * A fake pg pool of one client, recording every query. The read before the
 * commit and the one after the commit or rollback are answered clean unless
 * `beforeCommit` or `after` says otherwise.
 */
function fakePool(
  answer: (
    text: string,
  ) => { rows: Record<string, unknown>[] } | Error = () => ({ rows: [] }),
  after: () => { rows: Record<string, unknown>[] } | Error = () => ({
    rows: [CLEAN],
  }),
  beforeCommit: () => { rows: Record<string, unknown>[] } | Error = () => ({
    rows: [CLEAN],
  }),
) {
  const sent: string[] = [];
  const releasedWith: unknown[] = [];
  let released = 0;
  let connects = 0;
  const client = {
    query: vi.fn(async (text: string) => {
      sent.push(text.trim());
      const a =
        text.trim() === AFTER
          ? after()
          : text.trim() === BEFORE_COMMIT
            ? beforeCommit()
            : answer(text.trim());
      if (a instanceof Error) throw a;
      return { ...a, rowCount: a.rows.length };
    }),
    release: vi.fn((destroy?: unknown) => {
      releasedWith.push(destroy);
      released++;
    }),
  };
  const pg = {
    connect: vi.fn(async () => {
      connects++;
      return client;
    }),
    end: vi.fn(async () => {}),
    on: vi.fn(),
  };
  return {
    pool: poolFrom(pg as never),
    sent,
    releasedWith,
    get released() {
      return released;
    },
    get connects() {
      return connects;
    },
  };
}

/** A database that answers the entry's check as a well-behaved one would. */
const AS_SERVICE = (text: string) =>
  /current_user/.test(text)
    ? {
        rows: [
          { current_user: "service_role", claims: '{"role":"service_role"}' },
        ],
      }
    : { rows: [] };

const pgError = (code: string, message: string) =>
  Object.assign(new Error(message), { code, severity: "ERROR" });

describe("runAs(): service_role only", () => {
  it("sets the role and the constant claims together, checks them, runs the callback, checks again, commits", async () => {
    const f = fakePool(AS_SERVICE);
    const got = await runAs(f.pool, "service_role", async (db) => {
      await db.query("select 1");
      return "done";
    });
    expect(got).toBe("done");
    expect(f.sent).toEqual([
      "begin",
      "set local role service_role",
      `select set_config('request.jwt.claims', '{"role":"service_role"}', true)`,
      "select current_user, current_setting('request.jwt.claims', true) as claims",
      "select 1",
      "select current_user, current_setting('request.jwt.claims', true) as claims",
      RESET_SESSION,
      BEFORE_COMMIT,
      "commit",
      AFTER,
    ]);
    expect(f.released).toBe(1);
  });

  it.each([
    "authenticated",
    "anon",
    "platform_server",
    "postgres",
    "better_auth_login",
    "SERVICE_ROLE",
    "service_role ",
    "",
  ])("refuses %j before a connection is asked for", async (role) => {
    const f = fakePool(AS_SERVICE);
    const callback = vi.fn();
    await expect(runAs(f.pool, role as never, callback)).rejects.toMatchObject({
      code: "role_refused",
    });
    expect(f.connects).toBe(0);
    expect(callback).not.toHaveBeenCalled();
  });

  it("current_user is not service_role after the switch (D2): rolled back, the callback never runs", async () => {
    const f = fakePool((text) =>
      /current_user/.test(text)
        ? {
            rows: [
              {
                current_user: "neondb_owner",
                claims: '{"role":"service_role"}',
              },
            ],
          }
        : { rows: [] },
    );
    const callback = vi.fn();
    await expect(runAs(f.pool, "service_role", callback)).rejects.toMatchObject(
      {
        code: "not_service_role",
      },
    );
    expect(callback).not.toHaveBeenCalled();
    expect(f.sent.slice(-2)).toEqual(["rollback", AFTER]);
    expect(f.sent).not.toContain("commit");
  });

  it("the claims are not the constant: rolled back, the callback never runs", async () => {
    const f = fakePool((text) =>
      /current_user/.test(text)
        ? { rows: [{ current_user: "service_role", claims: "" }] }
        : { rows: [] },
    );
    const callback = vi.fn();
    await expect(runAs(f.pool, "service_role", callback)).rejects.toMatchObject(
      {
        code: "not_service_role",
      },
    );
    expect(callback).not.toHaveBeenCalled();
  });

  it("the role changed during the callback (a function's set local role): rolled back, never committed", async () => {
    let checks = 0;
    const f = fakePool((text) =>
      /current_user/.test(text)
        ? {
            rows: [
              {
                current_user: ++checks === 1 ? "service_role" : "authenticated",
                claims: '{"role":"service_role"}',
              },
            ],
          }
        : { rows: [] },
    );
    await expect(
      runAs(f.pool, "service_role", async (db) => {
        await db.query("select something_that_sets_a_role()");
      }),
    ).rejects.toMatchObject({ code: "not_service_role" });
    expect(f.sent.slice(-2)).toEqual(["rollback", AFTER]);
    expect(f.sent).not.toContain("commit");
  });

  it("the owner may not take service_role (42501, D1's missing grant): refused by its code, the address and text never repeated", async () => {
    const f = fakePool((text) =>
      text.startsWith("set local role")
        ? pgError(
            "42501",
            'permission denied to set role "service_role" at ep-secret.pooler.example.test',
          )
        : { rows: [] },
    );
    const error = await runAs(f.pool, "service_role", async () => {}).catch(
      (e) => e,
    );
    expect(error).toBeInstanceOf(DirectError);
    expect(error).toMatchObject({ code: "42501" });
    expect(String(error.message)).not.toMatch(
      /permission|ep-secret|service_role"/,
    );
    expect(error.cause).toBeUndefined();
    expect(f.sent.slice(-2)).toEqual(["rollback", AFTER]);
  });

  it("a database error in the callback: rolled back, thrown with its code alone", async () => {
    const f = fakePool((text) =>
      text === "select boom()"
        ? pgError("P0001", "hold_expired for customer jane@example.test")
        : AS_SERVICE(text),
    );
    const error = await runAs(f.pool, "service_role", (db) =>
      db.query("select boom()"),
    ).catch((e) => e);
    expect(error).toBeInstanceOf(DirectError);
    expect(error.code).toBe("P0001");
    expect(error.message).toBe("direct: P0001");
    expect(JSON.stringify(error)).not.toMatch(/jane|hold_expired/);
    expect(f.sent.slice(-2)).toEqual(["rollback", AFTER]);
    expect(f.released).toBe(1);
  });

  it("the callback's own error: rolled back and passed on as it is", async () => {
    const f = fakePool(AS_SERVICE);
    const mine = new Error("my own");
    await expect(
      runAs(f.pool, "service_role", async () => {
        throw mine;
      }),
    ).rejects.toBe(mine);
    expect(f.sent.slice(-2)).toEqual(["rollback", AFTER]);
  });

  it("a connection that fails: its code only", async () => {
    const failing = poolFrom({
      connect: async () => {
        throw Object.assign(
          new Error("getaddrinfo ENOTFOUND ep-secret.example.test"),
          {
            code: "ENOTFOUND",
          },
        );
      },
      end: async () => {},
      on: () => {},
    } as never);
    const error = await runAs(failing, "service_role", async () => {}).catch(
      (e) => e,
    );
    expect(error).toMatchObject({
      code: "ENOTFOUND",
      message: "direct: ENOTFOUND",
    });
    expect(JSON.stringify(error)).not.toMatch(/ep-secret/);
  });

  it("the client handed to the callback is no use after it returns", async () => {
    const f = fakePool(AS_SERVICE);
    let kept: { query: (t: string) => Promise<unknown> } | undefined;
    await runAs(f.pool, "service_role", async (db) => {
      kept = db;
    });
    await expect(kept!.query("select 1")).rejects.toMatchObject({
      code: "closed",
    });
  });

  it("the pool handle exposes nothing to query with outside runAs()", () => {
    const f = fakePool();
    const pool: DirectPool = f.pool;
    expect(Object.keys(pool)).toEqual(["end"]);
    expect(pool).not.toHaveProperty("query");
    expect(pool).not.toHaveProperty("connect");
  });
});

describe("runAs(): the session's role and claims set back before the commit, on the same backend", () => {
  it.each([
    [
      "another role is still the session's",
      { current_user: "authenticated", session_user: "owner", claims: null },
    ],
    [
      "claims are still the session's",
      {
        current_user: "owner",
        session_user: "owner",
        claims: '{"role":"anon"}',
      },
    ],
    ["no answer", undefined],
  ])(
    "%s: session_not_reset, rolled back, never committed, the connection destroyed",
    async (_why, row) => {
      const f = fakePool(AS_SERVICE, undefined, () => ({
        rows: row ? [row] : [],
      }));
      await expect(
        runAs(f.pool, "service_role", async () => "done"),
      ).rejects.toMatchObject({
        code: "session_not_reset",
        message: "direct: session_not_reset",
      });
      expect(f.sent.slice(-3)).toEqual([
        RESET_SESSION,
        BEFORE_COMMIT,
        "rollback",
      ]);
      expect(f.sent).not.toContain("commit");
      expect(f.releasedWith).toEqual([true]);
    },
  );

  it("the reset fails: its code, rolled back, never committed", async () => {
    const f = fakePool((text) =>
      text === RESET_SESSION
        ? pgError("42501", "permission denied at ep-secret")
        : AS_SERVICE(text),
    );
    const error = await runAs(f.pool, "service_role", async () => "done").catch(
      (e) => e,
    );
    expect(error).toMatchObject({ code: "42501", message: "direct: 42501" });
    expect(f.sent).not.toContain("commit");
    expect(f.sent).toContain("rollback");
  });
});

describe("runAs(): the connection is read again after the commit or the rollback", () => {
  it("clean: given back to the pool", async () => {
    const f = fakePool(AS_SERVICE);
    await runAs(f.pool, "service_role", async () => "done");
    expect(f.releasedWith).toEqual([undefined]);
  });

  it.each([
    [
      "another role is left for the session",
      { current_user: "authenticated", session_user: "owner", claims: null },
    ],
    [
      "claims are left for the session",
      {
        current_user: "owner",
        session_user: "owner",
        claims: '{"role":"anon"}',
      },
    ],
    [
      "the empty claims of a reset are fine, these are not",
      { current_user: "owner", session_user: "owner", claims: "{}" },
    ],
    ["no answer", undefined],
  ])(
    "after a commit, %s: connection_not_clean (the work is committed), the connection destroyed",
    async (_why, row) => {
      const f = fakePool(AS_SERVICE, () => ({ rows: row ? [row] : [] }));
      await expect(
        runAs(f.pool, "service_role", async () => "done"),
      ).rejects.toMatchObject({
        code: "connection_not_clean",
        message: "direct: connection_not_clean",
      });
      expect(f.sent).toContain("commit");
      expect(f.sent).not.toContain("rollback");
      expect(f.releasedWith).toEqual([true]);
    },
  );

  it("after a commit, the read itself fails: connection_not_clean, destroyed", async () => {
    const f = fakePool(AS_SERVICE, () =>
      pgError("08006", "connection to ep-secret lost"),
    );
    const error = await runAs(f.pool, "service_role", async () => "done").catch(
      (e) => e,
    );
    expect(error).toMatchObject({ code: "connection_not_clean" });
    expect(JSON.stringify(error)).not.toMatch(/ep-secret/);
    expect(f.releasedWith).toEqual([true]);
  });

  it("after a rollback, not clean: the callback's own error is passed on, the connection destroyed", async () => {
    const f = fakePool(AS_SERVICE, () => ({
      rows: [
        { current_user: "authenticated", session_user: "owner", claims: null },
      ],
    }));
    const mine = new Error("my own");
    await expect(
      runAs(f.pool, "service_role", async () => {
        throw mine;
      }),
    ).rejects.toBe(mine);
    expect(f.sent.slice(-2)).toEqual(["rollback", AFTER]);
    expect(f.releasedWith).toEqual([true]);
  });

  it("after a rollback, clean: given back to the pool", async () => {
    const f = fakePool(AS_SERVICE);
    await expect(
      runAs(f.pool, "service_role", async () => {
        throw new Error("mine");
      }),
    ).rejects.toThrow("mine");
    expect(f.releasedWith).toEqual([undefined]);
  });
});

describe("the callback's client refuses what would leave the transaction or change who it is", () => {
  it.each([
    ["set statement_timeout = '4s'", "a session set"],
    ["SET search_path TO public", "a session set"],
    ["set session statement_timeout = 1", "a session set"],
    ["set role authenticated", "a role change"],
    ["set local role authenticated", "a role change"],
    ["set local role service_role", "a role change"],
    ["set session authorization postgres", "a role change"],
    ["set local session authorization postgres", "a role change"],
    ["reset role", "a reset"],
    ["reset all", "a reset"],
    ["discard all", "a reset"],
    [
      "select set_config('request.jwt.claims', '{}', false)",
      "the claims or a setting",
    ],
    [
      "select pg_catalog.set_config('role', 'authenticated', true)",
      "the claims or a setting",
    ],
    ["begin", "transaction control"],
    ["start transaction", "transaction control"],
    ["commit", "transaction control"],
    ["end", "transaction control"],
    ["rollback", "transaction control"],
    ["abort", "transaction control"],
    ["prepare transaction 'x'", "transaction control"],
    ["select 1; set role authenticated", "more than one statement"],
    ["select 1;select 2", "more than one statement"],
    ["  /* hi */ SET statement_timeout = 1", "a session set"],
    ["-- a comment\nset role anon", "a role change"],
    ["listen x", "a session listen"],
  ])("%j: %s", (text, why) => {
    expect(refusedStatement(text)).toBe(why);
  });

  it.each([
    "select 1",
    "select 1;",
    "select 1 ;  \n",
    "insert into platform.x values ('a; set role b')",
    "select $$ set role x; $$",
    "select $tag$ ; begin $tag$",
    'select "set" from t',
    "set local statement_timeout = '4s'",
    "set local lock_timeout to '1s'",
    "savepoint a",
    "rollback to savepoint a",
    "rollback to a",
    "release savepoint a",
    "-- set role x\nselect 1",
    "select 1 /* ; set role x */",
    "update t set role = 'x' where id = 1",
    "with x as (select 1) select * from x",
  ])("%j: allowed", (text) => {
    expect(refusedStatement(text)).toBeNull();
  });

  it("a refused statement is never sent", async () => {
    const f = fakePool(AS_SERVICE);
    await expect(
      runAs(f.pool, "service_role", (db) =>
        db.query("set statement_timeout = '4s'"),
      ),
    ).rejects.toMatchObject({ code: "statement_refused" });
    expect(f.sent).not.toContain("set statement_timeout = '4s'");
    expect(f.sent.slice(-2)).toEqual(["rollback", AFTER]);
  });
});

describe("the address", () => {
  it("is read from MW_DIRECT_DATABASE_URL", () => {
    expect(DIRECT_ADDRESS_VARIABLE).toBe("MW_DIRECT_DATABASE_URL");
  });

  it("a local address: its parts, no TLS", () => {
    expect(
      directAddress({
        MW_DIRECT_DATABASE_URL:
          "postgresql://postgres:pw@127.0.0.1:56340/postgres",
      }),
    ).toEqual({
      ok: true,
      config: {
        host: "127.0.0.1",
        port: 56340,
        user: "postgres",
        password: "pw",
        database: "postgres",
        ssl: false,
      },
    });
  });

  it("a remote address: its parts, TLS with the certificate checked; Neon's own query is allowed", () => {
    const a = directAddress({
      MW_DIRECT_DATABASE_URL:
        "postgresql://owner:s%40cret@ep-x-pooler.ap-southeast-1.aws.neon.tech/mango?sslmode=require&channel_binding=require",
    });
    expect(a).toEqual({
      ok: true,
      config: {
        host: "ep-x-pooler.ap-southeast-1.aws.neon.tech",
        port: 5432,
        user: "owner",
        password: "s@cret",
        database: "mango",
        ssl: { rejectUnauthorized: true },
      },
    });
  });

  it.each([
    [undefined, "is not set"],
    ["", "is not set"],
    ["not an address", "is not an address"],
    ["https://x.example.test/db", "is not a postgres address"],
    [
      "postgresql://u:p@ep-x.example.test/db?host=/tmp",
      "has a query part other than sslmode and channel_binding",
    ],
    [
      "postgresql://u:p@ep-x.example.test/db?sslmode=disable",
      "has a query part other than sslmode and channel_binding",
    ],
    [
      "postgresql://u:p@ep-x.example.test/db?options=-c%20role%3Dx",
      "has a query part other than sslmode and channel_binding",
    ],
    ["postgresql://u:p@ep-x.example.test/db#x", "has a fragment"],
    ["postgresql://u:p@ep-x.example.test/", "names no database"],
    ["postgresql://u:p@ep-x.example.test:99999/db", "is not an address"],
    ["postgresql://u:p@/db", "is not an address"],
  ])("%j: refused (%s), never repeating the address", (address, why) => {
    const a = directAddress({ MW_DIRECT_DATABASE_URL: address });
    expect(a.ok).toBe(false);
    if (a.ok) return;
    expect(a.message).toContain(why);
    for (const part of ["ep-x", "u:p", "example.test", "/tmp", "99999"])
      expect(a.message).not.toContain(part);
  });
});

describe("the address is read in one file", () => {
  it("only this entry names MW_DIRECT_DATABASE_URL (address.ts reads it; index.ts says so in a comment)", async () => {
    const { execFileSync } = await import("node:child_process");
    const { join } = await import("node:path");
    const repo = join(import.meta.dirname, "../../../..");
    const named = execFileSync(
      "git",
      [
        "grep",
        "-l",
        "MW_DIRECT_DATABASE_URL",
        "--",
        "packages/*.ts",
        "packages/*.mts",
        "apps/*.ts",
        "apps/*.mts",
        "apps/*.tsx",
      ],
      { cwd: repo, encoding: "utf8" },
    )
      .split("\n")
      .filter((f) => f && !/\.test\.m?ts$/.test(f));
    expect(named.sort()).toEqual([
      "packages/db/src/direct/address.ts",
      "packages/db/src/direct/index.ts",
    ]);
  });
});
