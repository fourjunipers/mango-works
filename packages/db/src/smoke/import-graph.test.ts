// The Neon-branch checks can't be run from the live page (neon-move-plan.md,
// stage 5 build outline, row 5.6). They write (a throwaway shop, a held
// lock), so they live in src/smoke/branch-only.ts, which:
// - is not in @mango/db's exports, so no app can import it by name;
// - is reached from nowhere the platform's checks page or the live list
//   imports (followed file by file, relative paths, @/ and @mango/db/*);
// - is named in no file but the runner's and the stack test's.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const DB = resolve(import.meta.dirname, "../..");
const REPO = resolve(DB, "../..");
const PLATFORM = join(REPO, "apps/platform");
const CHECKS_PAGE = join(PLATFORM, "app/admin/checks");
const BRANCH_ONLY = join(DB, "src/smoke/branch-only.ts");
const EXPORTS: Record<string, string> = JSON.parse(
  readFileSync(join(DB, "package.json"), "utf8"),
).exports;

const SOURCE = /\.(m|c)?[jt]sx?$/;
const IMPORTS =
  /(?:import|export)\s[^;]*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|import\s+["']([^"']+)["']/g;

const asPath = (p: string) => p.replace(/\\/g, "/").toLowerCase();

function files(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap((name) => {
    if (name === "node_modules" || name === ".next" || name.startsWith("."))
      return [];
    const p = join(dir, name);
    return statSync(p).isDirectory() ? files(p) : SOURCE.test(p) ? [p] : [];
  });
}

/** A module source as a file, or null for a package outside the repo. */
function resolveSource(from: string, source: string): string | null {
  let base: string | null = null;
  if (source.startsWith(".")) base = resolve(dirname(from), source);
  else if (source.startsWith("@/") && asPath(from).startsWith(asPath(PLATFORM)))
    base = join(PLATFORM, source.slice(2));
  else if (source === "@mango/db" || source.startsWith("@mango/db/")) {
    const target = EXPORTS[`.${source.slice("@mango/db".length)}`];
    if (!target) throw new Error(`${source} is not one of @mango/db's exports`);
    return join(DB, target);
  }
  if (!base) return null;
  for (const ext of ["", ".ts", ".tsx", ".mts", "/index.ts", "/index.tsx"])
    if (existsSync(base + ext) && statSync(base + ext).isFile())
      return base + ext;
  return null;
}

/** Every repo file reachable from `roots` by static or dynamic import. */
function reachable(roots: string[]): Set<string> {
  const seen = new Set<string>();
  const stack = [...roots];
  while (stack.length) {
    const file = stack.pop()!;
    if (seen.has(asPath(file))) continue;
    seen.add(asPath(file));
    const text = readFileSync(file, "utf8");
    for (const m of text.matchAll(IMPORTS)) {
      const next = resolveSource(file, m[1] ?? m[2] ?? m[3]);
      if (next) stack.push(next);
    }
  }
  return seen;
}

describe("the Neon-branch checks are unreachable from the live page", () => {
  it("branch-only.ts exists, and is not in @mango/db's exports", () => {
    expect(existsSync(BRANCH_ONLY)).toBe(true);
    for (const target of Object.values(EXPORTS))
      expect(target).not.toMatch(/smoke\/branch-only/);
  });

  it("the platform's checks page and the live list reach the live list, never branch-only.ts", () => {
    const roots = [...files(CHECKS_PAGE), join(DB, "src/smoke/live.ts")];
    expect(files(CHECKS_PAGE).length).toBeGreaterThan(0);
    const seen = reachable(roots);
    expect(seen.has(asPath(join(DB, "src/smoke/live.ts")))).toBe(true);
    expect(seen.has(asPath(BRANCH_ONLY))).toBe(false);
  });

  // Its own limit: it reads every source file of the repo.
  it("only the runner and the stack test name branch-only", () => {
    const allowed = [
      "packages/db/smoke/runner.neon.test.mts",
      "packages/db/stack/smoke.stack.test.mts",
      "packages/db/src/smoke/import-graph.test.ts",
    ];
    const naming = [
      ...files(join(REPO, "apps")),
      ...files(join(REPO, "packages")),
    ]
      .filter((f) => /branch-only/.test(readFileSync(f, "utf8")))
      .map((f) => relative(REPO, f).replace(/\\/g, "/"))
      .sort();
    expect(naming).toEqual(allowed.sort());
  }, 60_000);
});
