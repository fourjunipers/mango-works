// The CI summary step (.github/scripts/ci-shards.mjs summary) run on
// hand-made shard reports: it must fail when a database test file is in no
// shard's report, or in two.
import { spawnSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

const SCRIPT = fileURLToPath(
  new URL("../../../.github/scripts/ci-shards.mjs", import.meta.url),
);

const FILES = readdirSync(fileURLToPath(new URL("./db", import.meta.url)), {
  recursive: true,
  encoding: "utf8",
})
  .filter((name) => name.endsWith(".test.ts"))
  .map((name) => name.replaceAll("\\", "/"))
  .sort();

/** The files dealt round four shards. */
const DEALT = [0, 1, 2, 3].map((n) => FILES.filter((_, i) => i % 4 === n));

const made: string[] = [];
afterAll(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true });
});

/** Writes one vitest report per shard, as a CI runner names the files. */
function summary(shards: string[][]) {
  const dir = mkdtempSync(join(tmpdir(), "ci-shards-"));
  made.push(dir);
  shards.forEach((files, i) => {
    const folder = join(dir, `report-${i + 1}`);
    mkdirSync(folder);
    writeFileSync(
      join(folder, "vitest.json"),
      JSON.stringify({
        numPassedTests: files.length,
        numPendingTests: 0,
        numTodoTests: 0,
        numFailedTests: 0,
        testResults: files.map((file) => ({
          name: `/home/runner/work/repo/repo/apps/platform/tests/db/${file}`,
        })),
      }),
    );
  });
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    NEEDS: JSON.stringify({
      "platform-db-new-stack-shards": { result: "success" },
    }),
    SHARDS_VITEST: `${dir}:4`,
  };
  // In CI these belong to the real job: the made-up counts stay out of it.
  delete env.GITHUB_STEP_SUMMARY;
  delete env.SHARDS_PLAYWRIGHT;
  const run = spawnSync(process.execPath, [SCRIPT, "summary"], {
    env,
    encoding: "utf8",
  });
  return { status: run.status, out: run.stdout };
}

const errors = (out: string) =>
  out.split("\n").filter((line) => line.startsWith("::error::"));

describe("the shard summary", () => {
  it("passes when every file is in one report, and prints the total", () => {
    const { status, out } = summary(DEALT);
    expect(errors(out)).toEqual([]);
    expect(status).toBe(0);
    expect(out).toContain(
      `TOTAL vitest, 4 of 4 shards: ${FILES.length} files, ${FILES.length} passed, 0 skipped, 0 failed`,
    );
  });

  it("fails and names a file no shard reported", () => {
    const [first, ...rest] = DEALT;
    const [missing, ...kept] = first!;
    const { status, out } = summary([kept, ...rest]);
    expect(status).toBe(1);
    expect(errors(out)).toEqual([
      expect.stringContaining(`tests/db/${missing}`),
    ]);
  });

  it("fails and names a file two shards reported", () => {
    const [first, second, ...rest] = DEALT;
    const twice = first![0]!;
    const { status, out } = summary([first!, [...second!, twice], ...rest]);
    expect(status).toBe(1);
    expect(errors(out)).toEqual([expect.stringContaining(`tests/db/${twice}`)]);
  });
});
