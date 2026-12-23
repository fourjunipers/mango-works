/**
 * Neon step 4.7: the fake Google and LINE token endpoints
 * (testing/built-app-providers.mjs) can't reach a site. A fake token endpoint
 * in a deployed app would be a sign-in bypass: anyone could sign in as
 * anyone, by Google or LINE.
 *
 * Here: no file in the repo names the preload or its switch but the harness
 * that loads it into `next start` (testing/built-app.mts, and the CLI beside
 * it), the tests that check it, and the docs. So no app or package source,
 * no script, no package.json and no netlify.toml imports it or sets it in
 * NODE_OPTIONS. Its other half, that neither app's build output contains it,
 * is checked after each real build (packages/db/built/*.built.test.mts).
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { FAKE_PROVIDER_NAMES, buildOutputNaming, filesNaming } from "./fake-providers-names.mts";

const REPO = join(import.meta.dirname, "../../..");

/** Files allowed to name them. */
const ALLOWED = new Set([
  "packages/db/testing/built-app-providers.mjs",
  "packages/db/testing/built-app.mts",
  "packages/db/testing/built-app-up.mts",
  "packages/db/testing/fake-providers-names.mts",
  "packages/db/testing/built-sign-in-steps.mts",
  "packages/db/testing/fake-providers-guard.test.mts",
  "packages/db/built/platform.built.test.mts",
  "packages/db/built/marketplace.built.test.mts",
]);
const allowed = (path: string) =>
  ALLOWED.has(path) ||
  path.startsWith("docs/") ||
  // The apps' browser tests of sign-in against the built apps, which send
  // the browser back with a fake code (never loaded by the app itself).
  /^apps\/(platform|marketplace)\/e2e-built\//.test(path) ||
  /^apps\/(platform|marketplace)\/playwright\.built\.config\.ts$/.test(path);

const tracked = () =>
  execFileSync("git", ["ls-files", "--cached", "--others", "--exclude-standard"], {
    cwd: REPO,
    encoding: "utf8",
  })
    .split("\n")
    .filter(Boolean);

describe("the fake providers' preload can't reach a site", () => {
  const folders: string[] = [];
  const tempFolder = (prefix: string) => {
    const folder = mkdtempSync(join(tmpdir(), prefix));
    folders.push(folder);
    return folder;
  };
  afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  // Reads every file in the repo: past the default 5 s on a busy laptop.
  it("no file in the repo names it, or its switch, but the harness, its tests and the docs", { timeout: 30_000 }, () => {
    const naming = filesNaming(REPO, tracked());
    expect(naming.filter((p) => !allowed(p))).toEqual([]);
    // And the harness does load it (or this test would pass for nothing).
    expect(naming).toContain("packages/db/testing/built-app.mts");
  });

  it("the check finds a file that imports it (a fixture)", () => {
    const root = tempFolder("mw-guard-");
    mkdirSync(join(root, "apps", "platform"), { recursive: true });
    writeFileSync(
      join(root, "apps", "platform", "instrumentation.ts"),
      `import "../../packages/db/testing/${FAKE_PROVIDER_NAMES[0]}.mjs";\n`,
    );
    writeFileSync(join(root, "apps", "platform", "netlify.toml"), `NODE_OPTIONS = "--import x"\n`);
    const files = ["apps/platform/instrumentation.ts", "apps/platform/netlify.toml"];
    expect(filesNaming(root, files)).toEqual([
      "apps/platform/instrumentation.ts",
    ]);
  });

  it("the build-output check finds a chunk that names it (a fixture)", () => {
    const next = tempFolder("mw-guard-next-");
    mkdirSync(join(next, "server", "chunks"), { recursive: true });
    writeFileSync(join(next, "server", "chunks", "a.js"), "console.log(1)");
    writeFileSync(join(next, "server", "chunks", "b.js"), `x="${FAKE_PROVIDER_NAMES[2]}abc"`);
    expect(buildOutputNaming(next)).toEqual(["server/chunks/b.js"]);
  });
});
