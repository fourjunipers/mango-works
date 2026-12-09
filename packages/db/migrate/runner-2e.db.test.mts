// Fable's findings on PR 166, closed in PR 2e (neon-move-plan.md §8a.2):
// F1 (the runner reads every default privilege before a baseline loads), L1
// (the emptiness check sees standalone enums and domains) and L2 (a file that
// ends the runner's transaction still gets a schema-cache refresh), against a
// real Postgres 17.
import { cpSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { run } from "./runner.mts";
import {
  adminUrl,
  folders,
  freshDatabase,
  options,
  query,
  tableExists,
} from "./test-helpers.mts";

// L2 needs a file that ends the transaction to reach the runner's file step.
// The scanner refuses every such statement before anything runs (and
// Postgres refuses a COMMIT inside a DO block or a procedure), so the D check
// is the second line of defence; to reach it, the scanner lets through a
// file that carries this marker, here only.
const LET_THROUGH = "-- runner-2e: let this file past the scanner";
vi.mock("./scan.mts", async (original) => {
  const real = await original<typeof import("./scan.mts")>();
  return {
    ...real,
    transactionControl: (sql: string) =>
      sql.includes(LET_THROUGH) ? [] : real.transactionControl(sql),
  };
});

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

const loadInto = (target: Awaited<ReturnType<typeof freshDatabase>>["target"]) =>
  run(options(target, fixture(), { requireBaseline: true }));

describe("F1. default privileges, read before a baseline loads", () => {
  it("an entry in a schema that gives a right to another role refuses the baseline, naming it", async () => {
    const db = await freshDatabase();
    await query(
      db.url,
      "alter default privileges in schema public grant select on tables to anon",
    );
    const err = await failed(loadInto(db.target));
    expect(err.message).toMatch(/default privileges/);
    // The owner's name is not matched: the runner redacts the address's
    // parts, and the test password is "postgres" too.
    expect(err.message).toMatch(/in schema public on tables: SELECT to anon/);
    expect(await tableExists(db.url, "items")).toBe(false);
  });

  it("an entry with no schema (every schema) is read too", async () => {
    const db = await freshDatabase();
    await query(
      db.url,
      "alter default privileges grant usage on sequences to authenticated",
    );
    const err = await failed(loadInto(db.target));
    expect(err.message).toMatch(
      /in every schema on sequences: USAGE to authenticated/,
    );
    expect(await tableExists(db.url, "items")).toBe(false);
  });

  it("an entry that gives PUBLIC a right refuses it too", async () => {
    const db = await freshDatabase();
    await query(
      db.url,
      "alter default privileges in schema public grant select on tables to public",
    );
    const err = await failed(loadInto(db.target));
    expect(err.message).toMatch(/on tables: SELECT to PUBLIC/);
  });

  it("an entry that holds only the owner's own rights does not (a revoke from PUBLIC makes one)", async () => {
    const db = await freshDatabase();
    await query(
      db.url,
      "alter default privileges revoke execute on functions from public",
    );
    expect(
      await query(db.url, "select count(*)::int as n from pg_default_acl"),
    ).toEqual([{ n: 1 }]);
    expect((await loadInto(db.target)).baselineLoaded).toBe(true);
  });

  it("an entry that gives rights to neon_superuser does not (Neon's own)", async () => {
    const db = await freshDatabase();
    await query(
      adminUrl(),
      "do $$ begin if not exists (select from pg_roles where rolname = 'neon_superuser') then create role neon_superuser nologin; end if; end $$",
    );
    try {
      await query(
        db.url,
        "alter default privileges in schema public grant all on tables to neon_superuser with grant option",
      );
      expect((await loadInto(db.target)).baselineLoaded).toBe(true);
    } finally {
      // The role is the cluster's: this test's database goes, then the role.
      await query(adminUrl(), `drop database ${db.name} with (force)`);
      await query(adminUrl(), "drop role neon_superuser");
    }
  });

  it("once the baseline is loaded, a later run does not read them again", async () => {
    const db = await freshDatabase();
    await loadInto(db.target);
    await query(
      db.url,
      "alter default privileges in schema public grant select on tables to anon",
    );
    const f = fixture();
    f.write("20260101000400_fourth.sql", "insert into items values (4);\n");
    const r = await run(options(db.target, f, { requireBaseline: true }));
    expect(r.applied).toEqual(["20260101000400_fourth"]);
  });
});

describe("L1. the emptiness check sees standalone enums and domains", () => {
  it("an enum in public refuses the baseline, naming it", async () => {
    const db = await freshDatabase();
    await query(db.url, "create type public.mood as enum ('calm')");
    const err = await failed(loadInto(db.target));
    expect(err.message).toMatch(/empty/);
    expect(err.message).toMatch(/type public\.mood/);
    expect(await tableExists(db.url, "items")).toBe(false);
  });

  it("a domain in public refuses it too", async () => {
    const db = await freshDatabase();
    await query(
      db.url,
      "create domain public.positive as int check (value > 0)",
    );
    const err = await failed(loadInto(db.target));
    expect(err.message).toMatch(/type public\.positive/);
  });

  it("a type an extension owns does not", async () => {
    const db = await freshDatabase();
    await query(db.url, "create extension citext schema public");
    expect((await loadInto(db.target)).baselineLoaded).toBe(true);
  });
});

describe("L2. a file that ends the runner's transaction", () => {
  it("fails the run, and the schema cache is refreshed first, for what it committed", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write(
      "20260101000100_sneaky.sql",
      `${LET_THROUGH}\ncreate table sneaky_a (id int);\ncommit;\ncreate table sneaky_b (id int);\n`,
    );
    let calls = 0;
    const err = await failed(
      run(options(db.target, f, { refresh: async () => void calls++ })),
    );
    expect(err.message).toMatch(/20260101000100_sneaky/);
    expect(err.message).toMatch(/ended or replaced the runner's transaction/);
    // What ran before the COMMIT is in the database; the cache was told.
    expect(await tableExists(db.url, "sneaky_a")).toBe(true);
    expect(calls).toBe(1);
  });

  it("a file that fails inside its transaction still gets no refresh (nothing of it was kept)", async () => {
    const db = await freshDatabase();
    const f = folders();
    f.write("20260101000100_a.sql", `${LET_THROUGH}\nselect 1/0;\n`);
    let calls = 0;
    await failed(
      run(options(db.target, f, { refresh: async () => void calls++ })),
    );
    expect(calls).toBe(0);
  });
});
