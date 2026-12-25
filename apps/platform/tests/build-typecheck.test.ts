/**
 * What `next build` type-checks (25 Dec 2026). Netlify's build has about 2 GB
 * for it, and with every test in it the check needed 2.5: the deploy failed
 * with "JavaScript heap out of memory". So the build checks what the site
 * ships (tsconfig.build.json, 1.3 GB), and `npm run typecheck`, which CI runs,
 * goes on checking every file (tsconfig.json).
 */
import { existsSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";
import { describe, expect, it, vi } from "vitest";

vi.mock("next-intl/plugin", () => ({ default: () => (config: unknown) => config }));

const root = join(import.meta.dirname, "..");
const filesOf = (config: string) => {
  const path = join(root, config);
  if (!existsSync(path)) return null;
  const read = ts.readConfigFile(path, ts.sys.readFile);
  return ts.parseJsonConfigFileContent(read.config, ts.sys, root).fileNames.map((f) => relative(root, f).replaceAll("\\", "/"));
};
const notShipped = (file: string) => /\.test\.m?tsx?$/.test(file) || /^(tests|e2e|e2e-built|scripts)\//.test(file);

describe("the build's type check", () => {
  it("next build uses it, and it holds no test, no browser test and no script", async () => {
    const { default: config } = (await import("../next.config")) as { default: { typescript?: { tsconfigPath?: string; ignoreBuildErrors?: boolean } } };
    expect(config.typescript).toEqual({ tsconfigPath: "tsconfig.build.json" });
    expect(filesOf("tsconfig.build.json")!.filter(notShipped)).toEqual([]);
  }, 30_000);

  it("everything else that npm run typecheck covers is in it, but the test runners' own settings", () => {
    const build = new Set(filesOf("tsconfig.build.json"));
    const left = filesOf("tsconfig.json")!.filter((f) => !build.has(f) && !notShipped(f) && !f.startsWith(".next/"));
    expect(left.sort()).toEqual(["playwright.built.config.ts", "playwright.config.ts", "vitest.config.mts", "vitest.db.config.mts", "vitest.papers.config.mts"]);
    // And the full one still holds the tests.
    expect(filesOf("tsconfig.json")).toContain("tests/build-typecheck.test.ts");
  }, 30_000);
});
