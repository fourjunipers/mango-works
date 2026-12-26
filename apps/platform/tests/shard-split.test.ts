// CI shards the database suite, so the split must hand every file to exactly
// one shard, or a file's tests silently never run. Checked here without a
// database, on the sequencer vitest.db.config.mts names, for the two shard
// counts in .github/workflows/ci.yml (10 on Supabase, 17 on the new stack).
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  BaseSequencer,
  type TestSpecification,
  type Vitest,
} from "vitest/node";
import dbConfig from "../vitest.db.config.mts";
import { shardKey, splitByDuration } from "./db/shard-sequencer";

const APP = fileURLToPath(new URL("..", import.meta.url))
  .replaceAll("\\", "/")
  .replace(/\/$/, "");

const FILES = readdirSync(`${APP}/tests/db`, {
  recursive: true,
  encoding: "utf8",
})
  .filter((name) => name.endsWith(".test.ts"))
  .map((name) => `tests/db/${name.replaceAll("\\", "/")}`)
  .sort();

const configured = dbConfig.test?.sequence?.sequencer;
const Sequencer = (configured ?? BaseSequencer) as typeof BaseSequencer;

/** One shard of the files, as vitest asks the sequencer for it. */
async function shard(files: string[], index: number, count: number) {
  const ctx = {
    config: { root: APP, shard: { index, count } },
  } as unknown as Vitest;
  const specs = files.map((file) => ({
    moduleId: `${APP}/${file}`,
  })) as unknown as TestSpecification[];
  const mine = await new Sequencer(ctx).shard(specs);
  return mine.map((spec) => spec.moduleId.slice(APP.length + 1));
}

const split = (files: string[], count: number) =>
  Promise.all(
    Array.from({ length: count }, (_, i) => shard(files, i + 1, count)),
  );

/** The same files in another order, the same one every run. */
const reordered = (files: string[]) => [
  ...files.filter((_, i) => i % 3 === 2).reverse(),
  ...files.filter((_, i) => i % 3 !== 2).reverse(),
];

const sorted = (shards: string[][]) => shards.map((s) => [...s].sort());

describe("the database suite's shards", () => {
  it("are made by our sequencer, not by vitest's hash of the path", () => {
    expect(configured).toBeDefined();
    expect(configured).not.toBe(BaseSequencer);
  });

  it.each([10, 17])(
    "%i shards hold every test file exactly once, none empty",
    async (count) => {
      const shards = await split(FILES, count);
      expect(FILES.length).toBeGreaterThan(count);
      expect(shards.flat().sort()).toEqual(FILES);
      for (const files of shards) expect(files.length).toBeGreaterThan(0);
    },
  );

  it.each([10, 17])(
    "%i shards are the same when the files come in another order",
    async (count) => {
      expect(sorted(await split(reordered(FILES), count))).toEqual(
        sorted(await split(FILES, count)),
      );
    },
  );

  it.each([10, 17])(
    "a new file no table lists lands in exactly one of %i shards",
    async (count) => {
      const added = "tests/db/zz-brand-new.test.ts";
      const shards = await split([...FILES, added], count);
      expect(shards.flat().filter((f) => f === added)).toHaveLength(1);
      expect(shards.flat().sort()).toEqual([...FILES, added].sort());
    },
  );
});

describe("the split by duration", () => {
  const split2 = (files: string[], weights: Record<string, number>) =>
    splitByDuration(files, (file) => file, 2, weights);

  it("takes the longest first, each into the lightest shard", () => {
    expect(split2(["a", "b", "c", "d"], { a: 1, b: 9, c: 5, d: 4 })).toEqual([
      ["b", "a"],
      ["c", "d"],
    ]);
  });

  it("breaks a tie by the path", () => {
    expect(split2(["b", "a"], { a: 7, b: 7 })).toEqual([["a"], ["b"]]);
  });

  it("counts an unlisted file as 30 seconds", () => {
    expect(split2(["new", "x", "y"], { x: 31, y: 29 })).toEqual([
      ["x"],
      ["new", "y"],
    ]);
  });

  it("names a file the same on Windows and on Linux", () => {
    expect(
      shardKey(
        "C:\\repo\\apps\\platform",
        "C:/repo/apps/platform/tests/db/A.test.ts",
      ),
    ).toBe("tests/db/a.test.ts");
    expect(
      shardKey("/r/apps/platform/", "/r/apps/platform/tests/db/a.test.ts"),
    ).toBe("tests/db/a.test.ts");
  });
});
