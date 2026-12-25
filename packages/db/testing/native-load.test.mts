/**
 * Each app's vitest.db.config.mts imports `@mango/db/testing`, and Vite leaves
 * a workspace package outside its config bundle, so Node loads it with its own
 * ESM loader: every relative import under it must name its file in full
 * (`./x.ts`, never `./x`). PR 177's first CI run failed all four app database
 * jobs at config load on `../auth/checked` (from src/signer/core.ts), which
 * the Vite-run tests here could not see. This loads the entry as those
 * configs do, in plain Node, from each app's folder.
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const REPO = join(import.meta.dirname, "../../..");

describe("@mango/db/testing loads in plain Node, as the apps' database configs load it", () => {
  // Its own limit: it starts a Node of its own.
  it.each(["platform", "marketplace"])("from apps/%s", (app) => {
    const r = spawnSync(
      process.execPath,
      [
        "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON",
        "--input-type=module",
        "-e",
        'const m = await import("@mango/db/testing"); console.log(typeof m.newStackEnv, typeof m.onNewStack);',
      ],
      { cwd: join(REPO, "apps", app), encoding: "utf8" },
    );
    expect(r.stderr.split("\n").find((l) => /Error/.test(l)) ?? "").toBe("");
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toBe("function function");
  }, 30_000);
});
