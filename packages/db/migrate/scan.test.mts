// Guarantee: a file that contains its own begin or commit is refused, and
// nothing inside a function body, a comment or a string trips it. Proved here
// against every file in supabase/migrations.
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { splitTopLevel, transactionControl } from "./scan.mts";

const MIGRATIONS = join(import.meta.dirname, "../../../supabase/migrations");
const files = readdirSync(MIGRATIONS).filter((f) => f.endsWith(".sql"));

/** What a top-level statement in our migrations may start with. A split in
 * the middle of a function body would start with `if`, `return`, `perform`,
 * `raise`, `end`… and fail this. */
const STATEMENT_STARTS = new Set([
  "alter",
  "analyze",
  "comment",
  "create",
  "delete",
  "do",
  "drop",
  "grant",
  "insert",
  "lock",
  "notify",
  "reset",
  "revoke",
  "select",
  "set",
  "truncate",
  "update",
  "with",
]);

describe("every file in supabase/migrations", () => {
  it("is there (87 or more files)", () => {
    expect(files.length).toBeGreaterThanOrEqual(87);
  });

  it.each(files)("%s: no transaction control at the top level", (file) => {
    const sql = readFileSync(join(MIGRATIONS, file), "utf8");
    expect(transactionControl(sql)).toEqual([]);
  });

  it.each(files)(
    "%s: every top-level statement starts like a statement",
    (file) => {
      const sql = readFileSync(join(MIGRATIONS, file), "utf8");
      const statements = splitTopLevel(sql);
      expect(statements.length).toBeGreaterThan(0);
      for (const s of statements) {
        const first = s.text
          .trim()
          .split(/[^a-z_]+/i)[0]
          .toLowerCase();
        expect(
          STATEMENT_STARTS,
          `line ${s.line}: ${s.text.slice(0, 80)}`,
        ).toContain(first);
      }
    },
  );

  // Its own limit: it reads every migration.
  it("is not a vacuous check: the bodies are full of begin, end and commit-like words", () => {
    let lines = 0;
    for (const file of files) {
      const sql = readFileSync(join(MIGRATIONS, file), "utf8");
      lines += sql
        .split("\n")
        .filter((l) => /^\s*(begin|end|commit|rollback)\b/i.test(l)).length;
    }
    expect(lines).toBeGreaterThan(100);
  }, 30_000);
});

describe("refused", () => {
  it.each([
    ["begin;", "begin"],
    ["BEGIN TRANSACTION;", "begin"],
    ["begin work;", "begin"],
    ["start transaction isolation level serializable;", "start"],
    ["create table t (id int);\ncommit;", "commit"],
    ["commit and chain;", "commit"],
    ["end;", "end"],
    ["rollback;", "rollback"],
    ["abort;", "abort"],
    ["savepoint s1;", "savepoint"],
    ["release savepoint s1;", "release"],
    ["rollback to savepoint s1;", "rollback"],
    ["prepare transaction 'x';", "prepare transaction"],
    ["commit prepared 'x';", "commit"],
    ["select 1; /* c */ begin /* c */ ; select 2;", "begin"],
    ["-- a comment\n  Commit", "commit"],
    [
      "create function f() returns int language sql begin atomic select 1; end;",
      "begin atomic",
    ],
  ])("%j", (sql, word) => {
    const found = transactionControl(sql);
    expect(found.length).toBeGreaterThan(0);
    expect(found[0].reason).toContain(word);
  });

  it("names the line", () => {
    const found = transactionControl("select 1;\n\n-- x\ncommit;\n");
    expect(found).toEqual([expect.objectContaining({ line: 4 })]);
  });
});

describe("not refused", () => {
  it.each([
    ["a line comment", "-- begin;\n-- commit;\nselect 1;"],
    ["a block comment", "/* begin; commit; */ select 1;"],
    ["a nested block comment", "/* outer /* begin; */ commit; */ select 1;"],
    ["a string", "select 'begin; commit;';"],
    ["a doubled quote", "select 'it''s; commit;';"],
    ["an E string", "select E'it\\'s; commit; \\\\';"],
    ["a quoted identifier", 'create table "commit;" ("begin" int);'],
    [
      "a plpgsql body",
      "create function f() returns void language plpgsql as $$\nbegin\n  perform 1;\nexception when others then\n  rollback;\nend;\n$$;",
    ],
    [
      "a tagged body holding $$",
      "create function f() returns text language sql as $fn$ select '$$; commit; $$' $fn$;",
    ],
    ["a do block", "do $$ begin commit; end $$;"],
    ["a single-quoted do block", "do 'begin perform 1; end';"],
    [
      "a positional parameter",
      "create function f(int) returns int language sql as 'select $1';",
    ],
    ["a column called end", 'select 1 as "end";'],
    [
      "a word inside a statement",
      "create table begin_end (commit_at timestamptz);",
    ],
    ["set transaction", "set transaction isolation level serializable;"],
    ["a prepared statement", "prepare q as select 1;"],
  ])("%s", (_label, sql) => {
    expect(transactionControl(sql)).toEqual([]);
  });

  it("splits top-level statements, skipping bodies", () => {
    const s = splitTopLevel(
      "select 1;\ncreate function f() returns void language plpgsql as $$ begin null; end $$;\n-- end\nselect 2;",
    );
    expect(s.map((x) => x.line)).toEqual([1, 2, 4]);
  });
});
