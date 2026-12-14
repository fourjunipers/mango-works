// Rewrites the database suite's weights table from shard reports. No
// dependencies, and it prints only counts.
//
//   node .github/scripts/shard-weights.mjs <folder>
//
// <folder> holds one folder per CI run, named by the run's id, each with that
// run's new-stack reports:
//
//   gh run download <run-id> -p "report-platform-db-new-stack-*" -D <folder>/<run-id>
//
// Each file's weight is its slowest time in those runs, in whole seconds (at
// least 1). Only the table and the comment above it are rewritten.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const TABLE = fileURLToPath(
  new URL("../../apps/platform/tests/db/shard-weights.ts", import.meta.url),
);
const START = "// --- table: written by .github/scripts/shard-weights.mjs ---";

const folder = process.argv[2];
if (!folder) throw new Error("usage: shard-weights.mjs <folder of run folders>");

const slowest = new Map();
const runs = [];
let reports = 0;
for (const run of readdirSync(folder).sort()) {
  runs.push(run);
  for (const name of readdirSync(join(folder, run), { recursive: true })) {
    if (!String(name).endsWith(".json")) continue;
    reports += 1;
    const report = JSON.parse(readFileSync(join(folder, run, String(name)), "utf8"));
    for (const result of report.testResults) {
      const path = result.name.replaceAll("\\", "/");
      const key = path.slice(path.indexOf("/tests/db/") + 1).toLowerCase();
      const seconds = (result.endTime - result.startTime) / 1000;
      slowest.set(key, Math.max(slowest.get(key) ?? 0, seconds));
    }
  }
}
if (slowest.size === 0) throw new Error(`no report under ${folder}`);

const rows = [...slowest]
  .sort(([a], [b]) => (a < b ? -1 : 1))
  .map(([key, s]) => `  "${key}": ${Math.max(1, Math.round(s))},`);
const text = readFileSync(TABLE, "utf8");
const at = text.indexOf(START);
if (at < 0) throw new Error("the table's start line is gone");
const date = new Date().toISOString().slice(0, 10);
writeFileSync(
  TABLE,
  `${text.slice(0, at)}${START}
// Slowest time per file in CI runs ${runs.join(", ")}, taken ${date}.
export const SHARD_WEIGHTS: Readonly<Record<string, number>> = {
${rows.join("\n")}
};
`,
);
console.log(`${rows.length} files from ${reports} reports of ${runs.length} runs`);
