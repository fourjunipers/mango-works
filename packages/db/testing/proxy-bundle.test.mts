/**
 * Neon step 5.8: the build-output finder for pg (proxy-bundle.mts), on
 * fixtures shaped like Next 16's output. The real builds are checked in
 * packages/db/built/*.built.test.mts.
 */
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { pgInServerEntry } from "./proxy-bundle.mts";

function build(files: Record<string, string>, trace: string[]) {
  const next = mkdtempSync(join(tmpdir(), "mw-proxy-bundle-"));
  mkdirSync(join(next, "server", "chunks"), { recursive: true });
  for (const [path, text] of Object.entries(files)) writeFileSync(join(next, "server", path), text);
  writeFileSync(join(next, "server", "middleware.js.nft.json"), JSON.stringify({ version: 1, files: trace }));
  return next;
}

describe("pgInServerEntry", () => {
  it("a bundle with no pg: nothing found", () => {
    const next = build(
      { "middleware.js": 'R.c("server/chunks/a.js")', "chunks/a.js": 'e.x("node:crypto");x="pgadmin"' },
      ["chunks/a.js", "../../../../node_modules/next/dist/server/web/x.js"],
    );
    expect(pgInServerEntry(next, "middleware")).toEqual([]);
  });

  it("finds pg loaded by name in a chunk (Turbopack's hashed external, or require)", () => {
    for (const text of ['t=e.y("pg-587764f78a6c7a9c")', 'e.x("pg")', 'require("pg")', 'n.y("kysely-0123456789abcdef")']) {
      const next = build({ "middleware.js": "", "chunks/a.js": text }, ["chunks/a.js"]);
      expect(pgInServerEntry(next, "middleware"), text).toEqual(["chunks/a.js"]);
    }
  });

  it("finds pg and an adapter in the trace", () => {
    const next = build({ "middleware.js": "" }, [
      "../../../../node_modules/pg/lib/index.js",
      "../../../../node_modules/pg-pool/index.js",
      "../../../../node_modules/@better-auth/kysely-adapter/dist/index.mjs",
      "../../../../node_modules/pgpass-not-it/x.js",
    ]);
    expect(pgInServerEntry(next, "middleware")).toEqual([
      "../../../../node_modules/pg/lib/index.js",
      "../../../../node_modules/pg-pool/index.js",
      "../../../../node_modules/@better-auth/kysely-adapter/dist/index.mjs",
    ]);
  });

  it("text that only names pg (an instrumentation's label) is not a load", () => {
    const next = build(
      { "middleware.js": "", "chunks/a.js": '{module:{name:"pg",versionRange:">=8"}},"pg"===t?"postgresql":t' },
      ["chunks/a.js"],
    );
    expect(pgInServerEntry(next, "middleware")).toEqual([]);
  });

  it("a missing entry or trace throws", () => {
    const next = mkdtempSync(join(tmpdir(), "mw-proxy-bundle-"));
    expect(() => pgInServerEntry(next, "middleware")).toThrow(/no middleware\.js/);
  });
});
