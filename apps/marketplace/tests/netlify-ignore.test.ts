/**
 * Netlify's ignore command for this site (scripts/netlify-ignore.sh; exit 0
 * skips the build). A deploy that only changes the key's variables (a
 * rotation, neon-move-plan.md §8b.7) has no git change, so it must never be
 * skipped by a "nothing changed" answer. Netlify (docs, 11 Dec 2026): a build
 * hook's build is never cancelled by the ignore command; "Clear cache and
 * deploy site" runs with CACHED_COMMIT_REF equal to COMMIT_REF. These pin
 * that the script builds in both cases, and still skips a push that touches
 * nothing the site is built from.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const SCRIPT = join(import.meta.dirname, "..", "scripts", "netlify-ignore.sh");
const APP = "apps/marketplace";

let repo = "";
let base = "";
let docsOnly = "";
let appChange = "";

const git = (...args: string[]) =>
  execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim();

function commit(path: string, text: string) {
  mkdirSync(join(repo, path, ".."), { recursive: true });
  writeFileSync(join(repo, path), text);
  git("add", "-A");
  git("-c", "user.name=t", "-c", "user.email=t@t.test", "commit", "-qm", path);
  return git("rev-parse", "HEAD");
}

// Its own limit: each starts git or bash, slow to start on a busy computer.
vi.setConfig({ testTimeout: 30_000 });

beforeAll(() => {
  repo = mkdtempSync(join(tmpdir(), "mw-ignore-"));
  git("init", "-q");
  base = commit(`${APP}/page.ts`, "1");
  docsOnly = commit("docs/note.md", "docs");
  appChange = commit(`${APP}/page.ts`, "2");
}, 60_000);
afterAll(() => rmSync(repo, { recursive: true, force: true }));

/** The script's exit code: 0 skips the build, anything else builds. */
function ignore(env: Record<string, string>) {
  const r = spawnSync("bash", [SCRIPT], {
    cwd: repo,
    encoding: "utf8",
    // Only PATH and the variables under test (Next types NODE_ENV as required).
    env: { PATH: process.env.PATH ?? "", ...env } as unknown as NodeJS.ProcessEnv,
  });
  return r.status;
}

describe("netlify-ignore.sh", () => {
  it("skips a push that changes nothing the site is built from", () => {
    expect(ignore({ CACHED_COMMIT_REF: base, COMMIT_REF: docsOnly })).toBe(0);
  });

  it("builds a push that changes the app", () => {
    expect(ignore({ CACHED_COMMIT_REF: docsOnly, COMMIT_REF: appChange })).not.toBe(0);
  });

  it("builds the first build of a branch (no cached commit)", () => {
    expect(ignore({ COMMIT_REF: docsOnly })).not.toBe(0);
  });

  it("builds a redeploy of the same commit, as after Clear cache and deploy site", () => {
    expect(ignore({ CACHED_COMMIT_REF: docsOnly, COMMIT_REF: docsOnly })).not.toBe(0);
  });

  it.each(["INCOMING_HOOK_URL", "INCOMING_HOOK_TITLE", "INCOMING_HOOK_BODY"])(
    "builds a build hook's build (%s set), even with no git change",
    (name) => {
      expect(
        ignore({ CACHED_COMMIT_REF: base, COMMIT_REF: docsOnly, [name]: "rotation" }),
      ).not.toBe(0);
    },
  );
});
