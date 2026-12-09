// No migration after the baseline and no Neon-only step uses a regular-
// expression class that answers by the locale provider (posix-classes.mts;
// neon-move-plan.md, open point 18). Read without a database.
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { readBaseline, readFolder } from "../migrate/files.mts";
import { namedClasses, withoutComments } from "./posix-classes.mts";

const SUPABASE = join(import.meta.dirname, "../../../supabase");

describe("no migration after the baseline and no Neon-only step names a POSIX class or \\s \\S \\w \\W \\d \\D", () => {
  const baseline = readBaseline(join(SUPABASE, "baseline"));
  const covered = new Set(baseline!.superseded.map((s) => s.version));
  const files = [
    ...readFolder(join(SUPABASE, "migrations"), "migrations").filter(
      (f) => !covered.has(f.version),
    ),
    ...readFolder(join(SUPABASE, "neon-only"), "neon-only"),
  ];

  it("reads the files after the baseline, and the Neon-only step", () => {
    expect(files.map((f) => `${f.folder}/${f.version}`)).toEqual(
      expect.arrayContaining([
        "migrations/20261219000100",
        "migrations/20261220000200",
        "neon-only/20261220000100",
      ]),
    );
  });

  it.each(files.map((f) => [`${f.folder}/${f.version}_${f.name}.sql`, f.sql]))(
    "%s",
    (_, sql) => {
      expect(namedClasses(sql)).toEqual([]);
    },
  );

  it("the check finds each form, outside comments only, and [0-9] is not one", () => {
    const sql = String.raw`
-- [[:space:]] in a comment is no use
/* nor \s in a block comment */
select 'a' ~ '[[:alpha:]]';
select regexp_replace(x, '\s+', '', 'g'); -- and \d here is a comment
select x ~ '^[0-9]+$', y ~ '[^@[:space:]]', z ~ '\D', w ~ '\w', v ~ '^-?\d+$';
select '-- not a comment: [[:digit:]]';
select 'it''s [[:upper:]]';
`;
    expect(namedClasses(sql)).toEqual([
      "select 'a' ~ '[[:alpha:]]';",
      "select regexp_replace(x, '\\s+', '', 'g');",
      String.raw`select x ~ '^[0-9]+$', y ~ '[^@[:space:]]', z ~ '\D', w ~ '\w', v ~ '^-?\d+$';`,
      "select '-- not a comment: [[:digit:]]';",
      "select 'it''s [[:upper:]]';",
    ]);
    expect(withoutComments("select 1; -- x\nselect 2;")).toBe(
      "select 1; \nselect 2;",
    );
  });
});
