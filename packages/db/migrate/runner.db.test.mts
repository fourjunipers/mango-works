// The runner against a real Postgres 17 (one plain container, no Supabase
// stack): every guarantee in docs/platform/neon-move-plan.md §8a point 1 that
// needs a database. Each test gets a database of its own.
import { spawnSync } from "node:child_process";
import { cpSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { describe, expect, it } from "vitest";
import { checksum } from "./files.mts";
import { neonRefresh } from "./refresh.mts";
import { HISTORY_SCHEMA, LOCK_KEY, run } from "./runner.mts";
import {
  adminUrl,
  fakeNeon,
  folders,
  freshDatabase,
  history,
  options,
  query,
  tableExists,
  withClient,
} from "./test-helpers.mts";

const FIXTURE = join(import.meta.dirname, "fixtures");

const failed = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error("the run succeeded; it should have failed");
    },
    (e: Error) => e,
  );

describe("applying files", () => {
  it("applies each file once, in order, with its history row", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write(
      "20260101000100_a.sql",
      "create table log (n serial primary key, what text);\ninsert into log (what) values ('a');\n",
    );
    f.write("20260101000200_b.sql", "insert into log (what) values ('b');\n");
    const r = await run(options(db.target, f));
    expect(r.applied).toEqual(["20260101000100_a", "20260101000200_b"]);
    expect(await query(db.url, "select what from log order by n")).toEqual([
      { what: "a" },
      { what: "b" },
    ]);
    expect(await history(db.url)).toEqual([
      {
        version: "20260101000100",
        name: "a",
        folder: "migrations",
        via: "file",
        checksum: checksum(
          "create table log (n serial primary key, what text);\ninsert into log (what) values ('a');\n",
        ),
      },
      {
        version: "20260101000200",
        name: "b",
        folder: "migrations",
        via: "file",
        checksum: checksum("insert into log (what) values ('b');\n"),
      },
    ]);
  });

  it("a file run twice writes once", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write(
      "20260101000100_a.sql",
      "create table log (what text);\ninsert into log values ('a');\n",
    );
    await run(options(db.target, f));
    const again = await run(options(db.target, f));
    expect(again.applied).toEqual([]);
    expect(await query(db.url, "select count(*)::int as n from log")).toEqual([
      { n: 1 },
    ]);
    expect(await history(db.url)).toHaveLength(1);
  });

  it("then applies only what is new", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "create table log (what text);\n");
    await run(options(db.target, f));
    f.write("20260101000200_b.sql", "insert into log values ('b');\n");
    expect((await run(options(db.target, f))).applied).toEqual([
      "20260101000200_b",
    ]);
  });
});

describe("one transaction per file, its history row inside it", () => {
  it("a failing file leaves nothing behind, history row included; files before it stay", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "create table kept (id int);\n");
    f.write(
      "20260101000200_b.sql",
      "create table half (id int);\ninsert into half values (1);\nselect 1/0;\n",
    );
    f.write("20260101000300_c.sql", "create table never (id int);\n");
    const err = await failed(run(options(db.target, f)));
    expect(err.message).toContain("20260101000200_b");
    expect(await tableExists(db.url, "kept")).toBe(true);
    expect(await tableExists(db.url, "half")).toBe(false);
    expect(await tableExists(db.url, "never")).toBe(false);
    expect((await history(db.url)).map((h) => h.version)).toEqual([
      "20260101000100",
    ]);

    f.write("20260101000200_b.sql", "create table half (id int);\n");
    expect((await run(options(db.target, f))).applied).toEqual([
      "20260101000200_b",
      "20260101000300_c",
    ]);
  });

  it("a file with its own begin or commit is refused before anything runs", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "create table a (id int);\n");
    f.write(
      "20260101000200_b.sql",
      "create table b (id int);\ncommit;\ncreate table c (id int);\n",
    );
    const err = await failed(run(options(db.target, f)));
    expect(err.message).toMatch(/20260101000200_b.*line 2.*commit/s);
    expect(await tableExists(db.url, "a")).toBe(false);
    expect(await tableExists(db.url, "b")).toBe(false);
  });

  it("a statement that cannot run in a transaction is refused by Postgres, and leaves nothing", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write(
      "20260101000100_a.sql",
      "create table t (id int);\ncreate index concurrently t_id on t (id);\n",
    );
    const err = await failed(run(options(db.target, f)));
    expect(err.message).toMatch(/cannot run inside a transaction block/);
    expect(await tableExists(db.url, "t")).toBe(false);
    expect(await history(db.url)).toEqual([]);
  });

  it("a connection lost in the middle of a file leaves nothing, and the next run applies it", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write(
      "20260101000100_a.sql",
      "create table lost (id int);\nselect pg_terminate_backend(pg_backend_pid());\n",
    );
    await failed(run(options(db.target, f)));
    expect(await tableExists(db.url, "lost")).toBe(false);
    expect(await history(db.url)).toEqual([]);

    f.write("20260101000100_a.sql", "create table lost (id int);\n");
    expect((await run(options(db.target, f))).applied).toEqual([
      "20260101000100_a",
    ]);
  });
});

describe("a fresh session per file", () => {
  it("no setting leaks from one file to the next", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write(
      "20260101000100_a.sql",
      "create table seen (search_path text, x text, tz text);\nset search_path = pg_catalog;\nset app.x = 'leaked';\nset timezone = 'Pacific/Chatham';\n",
    );
    f.write(
      "20260101000200_b.sql",
      "insert into public.seen select current_setting('search_path'), current_setting('app.x', true), current_setting('timezone');\n",
    );
    await run(options(db.target, f));
    const [row] = await query<{
      search_path: string;
      x: string | null;
      tz: string;
    }>(db.url, "select * from seen");
    expect(row.search_path).toBe('"$user", public');
    expect(row.x).toBeNull();
    expect(row.tz).not.toBe("Pacific/Chatham");
  });
});

describe("checksums", () => {
  it("one changed byte in an applied file is refused, and nothing else runs", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "create table a (id int);\n");
    await run(options(db.target, f));
    f.write("20260101000100_a.sql", "create table a (id int); \n");
    f.write("20260101000200_b.sql", "create table b (id int);\n");
    const err = await failed(run(options(db.target, f)));
    expect(err.message).toMatch(/20260101000100_a.*changed/s);
    expect(await tableExists(db.url, "b")).toBe(false);
  });

  it("the same file checked out with CRLF endings is not a change", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "create table a (\n  id int\n);\n");
    await run(options(db.target, f));
    f.write("20260101000100_a.sql", "create table a (\r\n  id int\r\n);\r\n");
    expect((await run(options(db.target, f))).applied).toEqual([]);
  });

  it("applies the bytes as git stores them: a CRLF checkout writes no CR into a function body", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write(
      "20260101000100_a.sql",
      "create function f() returns int language sql as $$\r\n  select 1\r\n$$;\r\n",
    );
    await run(options(db.target, f));
    const [r] = await query<{ src: string }>(
      db.url,
      "select prosrc as src from pg_proc where proname = 'f'",
    );
    expect(r.src).toBe("\n  select 1\n");
  });

  it("an applied file that is missing is refused", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "select 1;\n");
    await run(options(db.target, f));
    f.remove("20260101000100_a.sql");
    expect((await failed(run(options(db.target, f)))).message).toMatch(
      /20260101000100.*missing/s,
    );
  });

  it("an applied file renamed is refused", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "select 1;\n");
    await run(options(db.target, f));
    f.remove("20260101000100_a.sql");
    f.write("20260101000100_b.sql", "select 1;\n");
    expect((await failed(run(options(db.target, f)))).message).toMatch(
      /20260101000100/,
    );
  });
});

describe("order", () => {
  it("a file older than the newest applied one is refused, and nothing runs", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000200_b.sql", "create table b (id int);\n");
    await run(options(db.target, f));
    f.write("20260101000100_a.sql", "create table a (id int);\n");
    f.write("20260101000300_c.sql", "create table c (id int);\n");
    const err = await failed(run(options(db.target, f)));
    expect(err.message).toMatch(/20260101000100_a.*older/s);
    expect(await tableExists(db.url, "a")).toBe(false);
    expect(await tableExists(db.url, "c")).toBe(false);
  });

  it("Neon-only files are merged with supabase/migrations by timestamp", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write(
      "20260101000100_a.sql",
      "create table log (n serial, what text);\ninsert into log (what) values ('a');\n",
    );
    f.write("20260101000300_c.sql", "insert into log (what) values ('c');\n");
    f.write(
      "20260101000200_b.sql",
      "insert into log (what) values ('b, neon only');\n",
      "neon-only",
    );
    const r = await run(options(db.target, f));
    expect(r.applied).toEqual([
      "20260101000100_a",
      "20260101000200_b",
      "20260101000300_c",
    ]);
    expect(
      (await query(db.url, "select what from log order by n")).map(
        (x) => x.what,
      ),
    ).toEqual(["a", "b, neon only", "c"]);
    expect((await history(db.url)).map((h) => h.folder)).toEqual([
      "migrations",
      "neon-only",
      "migrations",
    ]);
  });

  it("a Neon-only file older than the newest applied one is refused too", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000200_b.sql", "select 1;\n");
    await run(options(db.target, f));
    f.write("20260101000100_a.sql", "select 1;\n", "neon-only");
    expect((await failed(run(options(db.target, f)))).message).toMatch(/older/);
  });
});

describe("the refresh", () => {
  async function listen(url: string) {
    const c = new pg.Client({ connectionString: url });
    await c.connect();
    const got: string[] = [];
    c.on("notification", (n) => got.push(`${n.channel}:${n.payload}`));
    await c.query("listen pgrst");
    return { got, end: () => c.end() };
  }
  const settle = () => new Promise((r) => setTimeout(r, 300));

  it("locally it is NOTIFY pgrst, at the end of every run, even when nothing was applied", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "select 1;\n");
    const l = await listen(db.url);
    try {
      expect((await run(options(db.target, f))).refreshed).toBe(true);
      const r2 = await run(options(db.target, f));
      expect([r2.applied, r2.refreshed]).toEqual([[], true]);
      await settle();
      expect(l.got).toEqual(["pgrst:reload schema", "pgrst:reload schema"]);
    } finally {
      await l.end();
    }
  });

  it("a failed refresh fails the run, keeps what was applied, and is retried next time", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "create table a (id int);\n");
    let status = 500;
    const neon = await fakeNeon(() => ({ status, body: {} }));
    try {
      const api = {
        apiBase: neon.apiBase,
        apiKey: "napi_k",
        projectId: "p",
        branchId: "b",
        database: db.name,
        endpointId: "ep-x",
      };
      const refresh = () => neonRefresh(api);
      const err = await failed(run(options(db.target, f, { refresh })));
      expect(err.message).toMatch(/refresh/i);
      expect(err.message).toMatch(/run again/i);
      expect(await tableExists(db.url, "a")).toBe(true);

      status = 200;
      const r = await run(options(db.target, f, { refresh }));
      expect([r.applied, r.refreshed]).toEqual([[], true]);
      expect(neon.seen.map((s) => s.method)).toEqual(["PATCH", "PATCH"]);
    } finally {
      await neon.close();
    }
  });

  it("a failing file still fails the run without a refresh", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "select 1/0;\n");
    let calls = 0;
    await failed(
      run(options(db.target, f, { refresh: async () => void calls++ })),
    );
    expect(calls).toBe(0);
  });
});

describe("one runner at a time", () => {
  it("a second runner waits for the first, then finds nothing to do", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write(
      "20260101000100_a.sql",
      "create table log (what text);\ninsert into log values ('a');\nselect pg_sleep(2);\n",
    );
    const first = run(options(db.target, f));
    // Wait until the first holds the lock.
    for (let i = 0; i < 100; i++) {
      const [r] = await query<{ held: boolean }>(
        db.url,
        "select exists (select 1 from pg_locks where locktype = 'advisory' and objid = $1 and objsubid = 1 and granted) as held",
        [LOCK_KEY],
      );
      if (r.held) break;
      await new Promise((r) => setTimeout(r, 50));
    }
    const lines: string[] = [];
    const second = run(options(db.target, f, { log: (l) => lines.push(l) }));
    const [a, b] = await Promise.all([first, second]);
    expect(a.applied).toEqual(["20260101000100_a"]);
    expect(b.applied).toEqual([]);
    expect(lines.join("\n")).toMatch(/waiting/);
    expect(await query(db.url, "select count(*)::int as n from log")).toEqual([
      { n: 1 },
    ]);
  });

  it("a second runner gives up after its lock wait, having changed nothing", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "select 1;\n");
    await withClient(db.url, async (holder) => {
      await holder.query("select pg_advisory_lock($1)", [LOCK_KEY]);
      const err = await failed(
        run(options(db.target, f, { lockTimeoutMs: 300 })),
      );
      expect(err.message).toMatch(/lock/);
    });
    expect(await tableExists(db.url, `${HISTORY_SCHEMA}.applied`)).toBe(false);
  });

  it("a file is not committed if the run's lock was lost while it ran", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write(
      "20260101000100_a.sql",
      `create table orphan (id int);\nselect pg_terminate_backend(pid) from pg_locks where locktype = 'advisory' and objid = ${LOCK_KEY} and objsubid = 1 and granted;\nselect pg_sleep(0.2);\n`,
    );
    const err = await failed(run(options(db.target, f)));
    expect(err.message).toMatch(/lock/);
    expect(await tableExists(db.url, "orphan")).toBe(false);
    expect(await history(db.url)).toEqual([]);
  });
});

describe("the history table", () => {
  it("lives in a schema of its own, outside public, platform and platform_private, with no access for others", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "select 1;\n");
    await run(options(db.target, f));
    expect(HISTORY_SCHEMA).toBe("migration_history");
    expect(["public", "platform", "platform_private"]).not.toContain(
      HISTORY_SCHEMA,
    );
    const role = `nobody_${db.name}`;
    await query(adminUrl(), `create role ${role}`);
    try {
      const [r] = await query<{ usage: boolean; sel: boolean }>(
        db.url,
        `select has_schema_privilege('${role}', 'migration_history', 'usage') as usage,
                has_table_privilege('${role}', 'migration_history.applied', 'select') as sel`,
      );
      expect(r).toEqual({ usage: false, sel: false });
    } finally {
      await query(adminUrl(), `drop role ${role}`);
    }
  });
});

describe("the dry run", () => {
  it("lists what would apply and changes nothing, not even the history schema, and refreshes nothing", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "create table a (id int);\n");
    f.write("20260101000200_b.sql", "select 1;\n", "neon-only");
    let calls = 0;
    const lines: string[] = [];
    const r = await run(
      options(db.target, f, {
        dryRun: true,
        log: (l) => lines.push(l),
        refresh: async () => void calls++,
      }),
    );
    expect(r.plan).toEqual([
      "apply 20260101000100_a (migrations)",
      "apply 20260101000200_b (neon-only)",
      "refresh",
    ]);
    expect(r.applied).toEqual([]);
    expect(calls).toBe(0);
    expect(lines.join("\n")).toMatch(/dry run/i);
    expect(
      await query(
        db.url,
        "select nspname from pg_namespace where nspname = 'migration_history'",
      ),
    ).toEqual([]);
    expect(await tableExists(db.url, "a")).toBe(false);
  });

  it("on a database with history, lists only what is pending", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "select 1;\n");
    await run(options(db.target, f));
    f.write("20260101000200_b.sql", "create table b (id int);\n");
    const r = await run(options(db.target, f, { dryRun: true }));
    expect(r.plan).toEqual(["apply 20260101000200_b (migrations)", "refresh"]);
    expect(await tableExists(db.url, "b")).toBe(false);
    expect(await history(db.url)).toHaveLength(1);
  });

  it("refuses what a real run would refuse", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "commit;\n");
    await expect(run(options(db.target, f, { dryRun: true }))).rejects.toThrow(
      /commit/,
    );
  });
});

describe("the baseline", () => {
  function fixture() {
    const f = folders();
    cpSync(join(FIXTURE, "migrations"), f.migrationsDir, { recursive: true });
    cpSync(join(FIXTURE, "baseline"), f.baselineDir, { recursive: true });
    return f;
  }

  it("on an empty database: loads the baseline, writes what it supersedes as applied, then applies newer files", async () => {
    const db = await freshDatabase();
    const f = fixture();
    const r = await run(options(db.target, f, { requireBaseline: true }));
    expect(r.baselineLoaded).toBe(true);
    expect(r.applied).toEqual(["20260101000300_third_item"]);
    expect((await history(db.url)).map((h) => [h.version, h.via])).toEqual([
      ["20260101000100", "baseline"],
      ["20260101000200", "baseline"],
      ["20260101000300", "file"],
    ]);
    expect(await query(db.url, "select id from items order by id")).toEqual([
      { id: 1 },
      { id: 2 },
      { id: 3 },
    ]);
    // The superseded files were never run: they name auth.users, which plain Postgres has not.
    expect(await tableExists(db.url, "profiles")).toBe(false);
    const [b] = await query<{ n: number }>(
      db.url,
      "select count(*)::int as n from migration_history.baseline",
    );
    expect(b.n).toBe(1);
  });

  it("history reads as on Supabase: each superseded version with its file's own checksum", async () => {
    const db = await freshDatabase();
    const f = fixture();
    await run(options(db.target, f, { requireBaseline: true }));
    const h = await history(db.url);
    const file = readFileSync(
      join(FIXTURE, "migrations/20260101000100_items.sql"),
    );
    expect(h[0]).toMatchObject({
      name: "items",
      folder: "migrations",
      checksum: checksum(file.toString("utf8")),
    });
  });

  it("is not loaded again on a database with history", async () => {
    const db = await freshDatabase();
    const f = fixture();
    await run(options(db.target, f, { requireBaseline: true }));
    const r = await run(options(db.target, f, { requireBaseline: true }));
    expect([r.baselineLoaded, r.applied]).toEqual([false, []]);
  });

  it("is refused when a superseded file's checksum differs from the list", async () => {
    const db = await freshDatabase();
    const f = fixture();
    f.write(
      "20260101000200_profiles.sql",
      readFileSync(
        join(f.migrationsDir, "20260101000200_profiles.sql"),
        "utf8",
      ) + "-- edited\n",
    );
    expect(
      (await failed(run(options(db.target, f, { requireBaseline: true }))))
        .message,
    ).toMatch(/20260101000200/);
    expect(await tableExists(db.url, "items")).toBe(false);
  });

  it("is refused when a file it should supersede is not on its list", async () => {
    const db = await freshDatabase();
    const f = fixture();
    f.write("20260101000150_between.sql", "select 1;\n");
    expect(
      (await failed(run(options(db.target, f, { requireBaseline: true }))))
        .message,
    ).toMatch(/20260101000150/);
  });

  it("a baseline that fails leaves nothing, history included", async () => {
    const db = await freshDatabase();
    const f = fixture();
    writeFileSync(
      join(f.baselineDir, "rows.sql"),
      "insert into items values (1);\nselect 1/0;\n",
    );
    await failed(run(options(db.target, f, { requireBaseline: true })));
    expect(await tableExists(db.url, "items")).toBe(false);
    expect(await tableExists(db.url, "migration_history.applied")).toBe(true);
    expect(await history(db.url)).toEqual([]);
  });

  it("an empty database with no baseline is refused when one is required", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "select 1;\n");
    expect(
      (await failed(run(options(db.target, f, { requireBaseline: true }))))
        .message,
    ).toMatch(/baseline/);
    expect(await history(db.url)).toEqual([]);
  });

  it("a dry run on an empty database names the baseline it would load", async () => {
    const db = await freshDatabase();
    const f = fixture();
    const r = await run(
      options(db.target, f, { requireBaseline: true, dryRun: true }),
    );
    expect(r.plan).toEqual([
      "load baseline (supersedes 2 files, to 20260101000200)",
      "apply 20260101000300_third_item (migrations)",
      "refresh",
    ]);
  });
});

describe("never a Supabase database", () => {
  it("a database with Supabase's roles is refused after connecting, before anything is written", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "create table a (id int);\n");
    await query(adminUrl(), "create role supabase_admin");
    try {
      expect((await failed(run(options(db.target, f)))).message).toMatch(
        /Supabase/,
      );
    } finally {
      await query(adminUrl(), "drop role supabase_admin");
    }
    expect(await tableExists(db.url, "a")).toBe(false);
    expect(
      await query(
        db.url,
        "select nspname from pg_namespace where nspname = 'migration_history'",
      ),
    ).toEqual([]);
  });
});

describe("the command line against the database", () => {
  const CLI = join(import.meta.dirname, "cli.mts");
  const run_ = (url: string, args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args], {
      cwd: join(import.meta.dirname, "../../.."),
      env: {
        PATH: process.env.PATH ?? "",
        SYSTEMROOT: process.env.SYSTEMROOT ?? "",
        MIGRATE_LOCAL_DATABASE_URL: url,
      },
      encoding: "utf8",
      timeout: 60_000,
    });
    return { code: r.status, out: `${r.stdout}${r.stderr}` };
  };

  it("a wrong password fails without printing the address or the password", async () => {
    const db = await freshDatabase();
    const u = new URL(db.url);
    u.password = "wrong-pw-never-print";
    const r = run_(u.toString(), ["--target", "local", "--dry-run"]);
    expect(r.code).toBe(1);
    expect(r.out).not.toContain("wrong-pw-never-print");
    expect(r.out).not.toContain(u.toString());
  });

  it("an empty database without the bootstrap: the repository's baseline fails and leaves nothing", async () => {
    // A new database has no schema extensions (the bootstrap makes it), so
    // the baseline's first statement fails and its transaction keeps nothing.
    const db = await freshDatabase();
    const r = run_(db.url, ["--target", "local"]);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(/the baseline failed, and nothing of it was kept/);
    expect(r.out).not.toContain(db.url);
    expect(await history(db.url)).toEqual([]);
    expect(await tableExists(db.url, "platform.orders")).toBe(false);
  });
});
