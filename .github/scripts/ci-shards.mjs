// The sharded CI jobs' counts (.github/workflows/ci.yml). No dependencies.
//
//   node .github/scripts/ci-shards.mjs shard <vitest|playwright> <report.json>
//     In a shard, after its tests: prints the shard's counts and fails if the
//     report is missing or the shard ran no test.
//
//   node .github/scripts/ci-shards.mjs summary
//     In a summary job (the required check's name): fails unless every job
//     in NEEDS (the workflow's toJSON(needs)) has the result "success", then
//     sums the reports found under each SHARDS_<KIND> folder and fails unless
//     there is one report per shard, each with a test that ran. The vitest
//     reports are the platform's database suite: between them they must name
//     every one of its test files on disk exactly once.
//     SHARDS_VITEST=<dir>:<count> and/or SHARDS_PLAYWRIGHT=<dir>:<count>.
//
// Vitest's JSON reporter: numPassedTests, numPendingTests (skipped),
// numTodoTests, numFailedTests and one testResults entry per file.
// Playwright's: stats.expected (passed), skipped, unexpected (failed), flaky.
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const DB_TESTS = fileURLToPath(
  new URL("../../apps/platform/tests/db", import.meta.url),
);

// Database test files a run skips whole, so no report names them, by the
// shards' job (the keys of NEEDS). A file belongs here when its entry in
// apps/platform/tests/db/stack-skips.ts is `test: "*"`. None today.
const SKIPPED_WHOLE = {
  "platform-db-new-stack-shards": [],
  "platform-db-shards": [],
};

const fail = (message) => {
  console.log(`::error::${message}`);
  process.exitCode = 1;
};

function readVitest(path) {
  const r = JSON.parse(readFileSync(path, "utf8"));
  return {
    files: r.testResults.length,
    passed: r.numPassedTests,
    skipped: r.numPendingTests + r.numTodoTests,
    failed: r.numFailedTests,
  };
}

function readPlaywright(path) {
  const { stats } = JSON.parse(readFileSync(path, "utf8"));
  return {
    passed: stats.expected,
    skipped: stats.skipped,
    flaky: stats.flaky,
    failed: stats.unexpected,
  };
}

const READ = { vitest: readVitest, playwright: readPlaywright };

/** A test ran: passed, flaky or failed (skipped ones did not run). */
const ran = (c) => c.passed + (c.flaky ?? 0) + c.failed;

const line = (c) =>
  Object.entries(c)
    .map(([k, v]) => `${v} ${k}`)
    .join(", ");

/** Every *.json file under dir, at any depth (download-artifact makes a folder per artifact). */
function reports(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return reports(path);
    return name.endsWith(".json") ? [path] : [];
  });
}

function shard(kind, path) {
  if (!READ[kind]) return fail(`unknown kind "${kind}"`);
  if (!path || !existsSync(path)) return fail(`no ${kind} report at ${path}`);
  const c = READ[kind](path);
  console.log(`${kind}: ${line(c)}`);
  if (ran(c) === 0) fail(`this shard ran no ${kind} test`);
}

/** Fails for each database test file the reports name twice or not at all. */
function everyFileOnce(paths, jobs) {
  const seen = new Map();
  for (const path of paths) {
    for (const { name } of JSON.parse(readFileSync(path, "utf8")).testResults) {
      const file = name.replaceAll("\\", "/").split("/apps/platform/tests/db/").pop();
      seen.set(file, (seen.get(file) ?? 0) + 1);
    }
  }
  const skipped = new Set(jobs.flatMap((job) => SKIPPED_WHOLE[job] ?? []));
  const onDisk = readdirSync(DB_TESTS, { recursive: true })
    .map((name) => name.replaceAll("\\", "/"))
    .filter((name) => name.endsWith(".test.ts"))
    .sort();
  for (const file of onDisk) {
    if (!seen.has(file) && !skipped.has(file))
      fail(`tests/db/${file} is in no shard's report: its tests did not run`);
  }
  for (const [file, times] of seen) {
    if (times > 1) fail(`tests/db/${file} is reported ${times} times`);
  }
}

function summary() {
  const needs = JSON.parse(process.env.NEEDS ?? "{}");
  const names = Object.keys(needs);
  if (names.length === 0) fail("NEEDS is empty: the summary checks no job");
  const out = ["| Job | Result |", "| --- | --- |"];
  for (const name of names) {
    const result = needs[name].result;
    out.push(`| ${name} | ${result} |`);
    console.log(`${name}: ${result}`);
    if (result !== "success") fail(`${name}: ${result} (every shard must succeed)`);
  }
  out.push("");
  for (const kind of Object.keys(READ)) {
    const spec = process.env[`SHARDS_${kind.toUpperCase()}`];
    if (!spec) continue;
    const at = spec.lastIndexOf(":");
    const dir = spec.slice(0, at);
    const count = Number(spec.slice(at + 1));
    const paths = reports(dir).sort();
    if (kind === "vitest") everyFileOnce(paths, names);
    const total = {};
    for (const path of paths) {
      const c = READ[kind](path);
      console.log(`${kind} ${path}: ${line(c)}`);
      if (ran(c) === 0) fail(`${path} ran no ${kind} test`);
      for (const [k, v] of Object.entries(c)) total[k] = (total[k] ?? 0) + v;
    }
    if (paths.length !== count)
      fail(`${kind}: ${paths.length} shard reports, expected ${count}`);
    const text = `${kind}, ${paths.length} of ${count} shards: ${line(total)}`;
    console.log(`TOTAL ${text}`);
    out.push(`**TOTAL ${text}**`, "");
  }
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, out.join("\n") + "\n");
}

const [mode, ...rest] = process.argv.slice(2);
if (mode === "shard") shard(...rest);
else if (mode === "summary") summary();
else fail(`usage: ci-shards.mjs shard <vitest|playwright> <report.json> | summary`);
