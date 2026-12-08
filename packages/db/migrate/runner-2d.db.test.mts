// Fable's review of PR 158, built in PR 2d (neon-move-plan.md §8a point 1,
// "From Fable's review of PR 158"): B to E, against a real Postgres 17.
// A is in targets.test.mts; F in runner.test.mts; G in files.test.mts.
import { cpSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { checksum } from "./files.mts";
import { applyFile, inOneTransaction, run } from "./runner.mts";
import {
  folders,
  freshDatabase,
  history,
  options,
  query,
  tableExists,
} from "./test-helpers.mts";

const FIXTURE = join(import.meta.dirname, "fixtures");

const failed = (p: Promise<unknown>) =>
  p.then(
    () => {
      throw new Error("the run succeeded; it should have failed");
    },
    (e: Error) => e,
  );

function fixture() {
  const f = folders();
  cpSync(join(FIXTURE, "migrations"), f.migrationsDir, { recursive: true });
  cpSync(join(FIXTURE, "baseline"), f.baselineDir, { recursive: true });
  return f;
}

describe("B. the database knows its target", () => {
  it("one row in migration_history.target, written with the baseline", async () => {
    const db = await freshDatabase();
    await run(options(db.target, fixture(), { requireBaseline: true }));
    expect(
      await query(db.url, "select name from migration_history.target"),
    ).toEqual([{ name: "local" }]);
  });

  it("a run whose target differs from it is refused, before anything is applied", async () => {
    const db = await freshDatabase();
    const f = fixture();
    await run(options(db.target, f, { requireBaseline: true }));
    f.write("20260101000400_fourth.sql", "insert into items values (4);\n");
    const err = await failed(
      run(
        options({ ...db.target, name: "staging" }, f, {
          requireBaseline: true,
        }),
      ),
    );
    expect(err.message).toMatch(/local/);
    expect(err.message).toMatch(/staging/);
    expect((await history(db.url)).map((h) => h.version)).not.toContain(
      "20260101000400",
    );
  });

  it("a dry run with another target is refused too", async () => {
    const db = await freshDatabase();
    const f = fixture();
    await run(options(db.target, f, { requireBaseline: true }));
    await failed(
      run(
        options({ ...db.target, name: "live" }, f, {
          requireBaseline: true,
          dryRun: true,
        }),
      ),
    );
  });

  it("without a baseline, the first file's transaction writes it", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "create table a (id int);\n");
    await run(options(db.target, f));
    expect(
      await query(db.url, "select name from migration_history.target"),
    ).toEqual([{ name: "local" }]);
  });

  it("history with no target row is refused", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "create table a (id int);\n");
    await run(options(db.target, f));
    await query(db.url, "delete from migration_history.target");
    f.write("20260101000200_b.sql", "create table b (id int);\n");
    expect((await failed(run(options(db.target, f)))).message).toMatch(
      /target/,
    );
    expect(await tableExists(db.url, "b")).toBe(false);
  });
});

describe("C. the baseline is loaded once, judged by the database", () => {
  it("history emptied after a load: the baseline is not loaded again", async () => {
    const db = await freshDatabase();
    const f = fixture();
    await run(options(db.target, f, { requireBaseline: true }));
    await query(db.url, "delete from migration_history.applied");
    const err = await failed(
      run(options(db.target, f, { requireBaseline: true })),
    );
    expect(err.message).toMatch(/already loaded/);
    expect(await history(db.url)).toEqual([]);
  });

  it("a baseline with an empty superseded list is refused", async () => {
    const db = await freshDatabase();
    const f = fixture();
    writeFileSync(
      join(f.baselineDir, "baseline.json"),
      JSON.stringify({ files: ["schema.sql", "rows.sql"], superseded: [] }),
    );
    const err = await failed(
      run(options(db.target, f, { requireBaseline: true })),
    );
    expect(err.message).toMatch(/superseded/);
    expect(await tableExists(db.url, "items")).toBe(false);
  });

  it("a baseline edited after it was loaded is refused, naming both checksums", async () => {
    const db = await freshDatabase();
    const f = fixture();
    await run(options(db.target, f, { requireBaseline: true }));
    const [{ checksum: loaded }] = await query<{ checksum: string }>(
      db.url,
      "select checksum from migration_history.baseline",
    );
    writeFileSync(
      join(f.baselineDir, "rows.sql"),
      "insert into items values (1), (2), (99);\n",
    );
    const err = await failed(
      run(options(db.target, f, { requireBaseline: true })),
    );
    expect(err.message).toContain(loaded);
    expect(err.message).toMatch(/[0-9a-f]{64}[\s\S]*[0-9a-f]{64}/);
  });

  it("a loaded database whose baseline is gone from the checkout is refused", async () => {
    const db = await freshDatabase();
    const f = fixture();
    await run(options(db.target, f, { requireBaseline: true }));
    const err = await failed(
      run(options(db.target, f, { requireBaseline: true, baselineDir: null })),
    );
    expect(err.message).toMatch(/baseline/);
  });

  it("a baseline is loaded only into an empty database", async () => {
    const db = await freshDatabase();
    await query(db.url, "create table public.something_else (id int)");
    const err = await failed(
      run(options(db.target, fixture(), { requireBaseline: true })),
    );
    expect(err.message).toMatch(/empty/);
    expect(await tableExists(db.url, "items")).toBe(false);
  });

  it("a database migrated from files, with no baseline recorded, never takes one", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20270101000100_a.sql", "create table a (id int);\n");
    await run(options(db.target, f));
    cpSync(join(FIXTURE, "baseline"), f.baselineDir, { recursive: true });
    const err = await failed(run(options(db.target, f)));
    expect(err.message).toMatch(/baseline/);
  });
});

describe("D. one transaction per file, checked", () => {
  it("a step that ends the runner's transaction fails loudly, naming it", async () => {
    const db = await freshDatabase();
    const err = await failed(
      inOneTransaction(db.target, "20260101000100_sneaky", async (c) => {
        await c.query(
          "create table t1 (id int); commit; create table t2 (id int);",
        );
      }),
    );
    expect(err.message).toMatch(/20260101000100_sneaky/);
    expect(err.message).toMatch(/transaction/);
  });

  it("a file that ends the transaction gets no history row", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", "create table a (id int);\n");
    await run(options(db.target, f));
    // The scanner refuses a top-level COMMIT before anything runs (planRun),
    // so the file reaches the runner's file step directly here: the check is
    // the second line of defence.
    const sql = "create table b (id int);\ncommit;\n";
    const err = await failed(
      applyFile(db.target, {
        version: "20260101000200",
        name: "b",
        folder: "migrations",
        path: "20260101000200_b.sql",
        sql,
        checksum: checksum(sql),
      }),
    );
    expect(err.message).toMatch(/20260101000200_b/);
    expect((await history(db.url)).map((h) => h.version)).toEqual([
      "20260101000100",
    ]);
  });
});

describe("E. commit errors told apart", () => {
  it("a deferred constraint that fails at commit says so, and nothing is kept", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write(
      "20260101000100_deferred.sql",
      [
        "create table p (id int primary key);",
        "create table ch (pid int references p deferrable initially deferred);",
        "insert into ch values (1);",
        "",
      ].join("\n"),
    );
    const err = await failed(run(options(db.target, f)));
    expect(err.message).toMatch(/20260101000100_deferred/);
    expect(err.message).toMatch(/failed at commit, nothing kept/);
    expect(err.message).toMatch(/23503/);
    expect(err.message).not.toMatch(/answer was lost/);
    expect(await tableExists(db.url, "p")).toBe(false);
    expect(await history(db.url)).toEqual([]);
  });
});
