/**
 * File storage part 1: the pretend Google Drive (testing/pretend-drive.mjs)
 * "can't run on a real site". Three halves:
 *
 * 1. Its switches are named by nothing but the harness that sets them for a
 *    built app under test (testing/built-app.mts), the tests that check
 *    them, and the docs: no app or package source, no script, no
 *    package.json and no netlify.toml sets them.
 * 2. Its module is named only by test code (the lint rule
 *    mango-entries/testing-only says the same of imports; this also covers
 *    files lint does not read).
 * 3. Loaded into a process anyway, it leaves fetch alone unless both
 *    switches are set AND the site's own address is http://localhost.
 *
 * That no built app's output contains it is checked after a real build
 * (packages/db/built/platform-files.built.test.mts).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { PRETEND_MODULE, PRETEND_SWITCHES, filesNamingAny } from "./pretend-drive-names.mts";

const REPO = join(import.meta.dirname, "../../..");
const MODULE = join(import.meta.dirname, `${PRETEND_MODULE}.mjs`);

/** Files that may name the switches. */
const SWITCH_FILES = new Set([
  `packages/db/testing/${PRETEND_MODULE}.mjs`,
  "packages/db/testing/built-app.mts",
  "packages/db/testing/pretend-drive-guard.test.mts",
  "packages/db/built/platform-files.built.test.mts",
]);
/** Files that may name the module: test code, the harness, the package's export, the docs. */
const moduleAllowed = (path: string) =>
  path.startsWith("docs/") ||
  path.startsWith("packages/db/testing/") ||
  path.startsWith("packages/db/built/") ||
  path === "packages/db/package.json" ||
  /^apps\/(platform|marketplace)\/(tests|e2e|e2e-built)\//.test(path) ||
  /[.]test[.][a-z]+$/.test(path);

const tracked = () =>
  execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
    cwd: REPO,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);

/** The name of fetch in a new process that loaded the module with `env`. */
function fetchNameWith(env: Record<string, string>) {
  return execFileSync(
    process.execPath,
    [`--import=${pathToFileURL(MODULE).href}`, "-e", "process.stdout.write(JSON.stringify(globalThis.fetch.name))"],
    { encoding: "utf8", env: { PATH: process.env.PATH ?? "", SystemRoot: process.env.SystemRoot ?? "", ...env } },
  );
}

describe("the pretend Drive can't run on a real site", () => {
  const folders: string[] = [];
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  // Reads every file in the repo: past the default 5 s on a busy laptop.
  it("no file names its switches but the harness, its tests and the docs", { timeout: 60_000 }, () => {
    const naming = filesNamingAny(REPO, tracked(), PRETEND_SWITCHES);
    expect(naming.filter((p) => !SWITCH_FILES.has(p) && !p.startsWith("docs/"))).toEqual([]);
    // And the harness does set them (or this test would pass for nothing).
    expect(naming).toContain("packages/db/testing/built-app.mts");
  });

  it("no file names its module but test code, the harness and the docs", { timeout: 60_000 }, () => {
    const naming = filesNamingAny(REPO, tracked(), [PRETEND_MODULE]);
    expect(naming.filter((p) => !moduleAllowed(p))).toEqual([]);
    expect(naming).toContain("packages/db/package.json");
  });

  it("the check finds a file that sets a switch or imports the module (a fixture)", () => {
    const root = mkdtempSync(join(tmpdir(), "mw-drive-guard-"));
    folders.push(root);
    mkdirSync(join(root, "apps", "platform", "lib"), { recursive: true });
    writeFileSync(join(root, "apps", "platform", "netlify.toml"), `${PRETEND_SWITCHES[0]} = "1"\n`);
    writeFileSync(
      join(root, "apps", "platform", "lib", "drive.ts"),
      `import "../../../packages/db/testing/${PRETEND_MODULE}.mjs";\n`,
    );
    writeFileSync(join(root, "apps", "platform", "lib", "other.ts"), `export const x = 1;\n`);
    const files = ["apps/platform/netlify.toml", "apps/platform/lib/drive.ts", "apps/platform/lib/other.ts"];
    expect(filesNamingAny(root, files, PRETEND_SWITCHES)).toEqual(["apps/platform/netlify.toml"]);
    expect(filesNamingAny(root, files, [PRETEND_MODULE]).filter((p) => !moduleAllowed(p))).toEqual([
      "apps/platform/lib/drive.ts",
    ]);
  });

  it("loaded with both switches on http://localhost it answers for Google (so the next test can be red)", () => {
    const file = join(mkdtempSync(join(tmpdir(), "mw-drive-guard-")), "drive.json");
    folders.push(join(file, ".."));
    expect(
      fetchNameWith({ [PRETEND_SWITCHES[0]]: "1", [PRETEND_SWITCHES[1]]: file, MW_SITE_URL: "http://localhost:3200" }),
    ).not.toBe('"fetch"');
  });

  it.each([
    ["no switch", {}],
    ["the first switch alone", { [PRETEND_SWITCHES[0]]: "1" }],
    ["the file alone", { [PRETEND_SWITCHES[1]]: "x.json" }],
    ["both, with no address", { [PRETEND_SWITCHES[0]]: "1", [PRETEND_SWITCHES[1]]: "x.json" }],
    ["both, on https", { [PRETEND_SWITCHES[0]]: "1", [PRETEND_SWITCHES[1]]: "x.json", MW_SITE_URL: "https://localhost:3200" }],
    [
      "both, on a real host",
      { [PRETEND_SWITCHES[0]]: "1", [PRETEND_SWITCHES[1]]: "x.json", MW_SITE_URL: "http://main--mango-works-platform.netlify.app" },
    ],
    [
      "both, on a host that only starts with localhost",
      { [PRETEND_SWITCHES[0]]: "1", [PRETEND_SWITCHES[1]]: "x.json", MW_SITE_URL: "http://localhost.example.com" },
    ],
    ["the switch set to true", { [PRETEND_SWITCHES[0]]: "true", [PRETEND_SWITCHES[1]]: "x.json", MW_SITE_URL: "http://localhost:3200" }],
  ])("loaded with %s, fetch is Node's own", (_what, env) => {
    expect(fetchNameWith(env as Record<string, string>)).toBe('"fetch"');
  });
});
