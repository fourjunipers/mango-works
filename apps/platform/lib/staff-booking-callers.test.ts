import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Issue 153 (Mark, 15 Dec 2026, D4): bookAsStaff() compares the figures
 * New order showed only when it is given them (`shown`, optional, so the
 * database tests book as before), and placeOrder() always gives them. That
 * holds only while placeOrder() is the one app caller outside the tests: a
 * new caller would book a counter order at a price nobody was shown. This
 * fails when another file in apps/ or packages/ names bookAsStaff at all
 * (a call, an import, an alias `bookAsStaff as b`, a namespace use
 * `ns.bookAsStaff`), .mts scripts included (issue 245 item 2), so it is
 * decided (given `shown`, or reviewed) before it lands.
 *
 * reserveAsStaff() (issue 245 item 3, Mark: C1) sends create_order with no
 * price worked out here and has no caller outside the tests: one that
 * appears fails here, so it is reviewed before it lands.
 */
const ROOT = join(__dirname, "..", "..", "..");
const SKIP = new Set(["node_modules", ".next", "e2e", "tests", "dist", "coverage"]);
const isTest = (name: string) => /\.(test|spec)\.(tsx?|mts)$/.test(name);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return SKIP.has(entry.name) ? [] : sources(path);
    return /\.(tsx?|mts)$/.test(entry.name) && !isTest(entry.name) ? [path] : [];
  });
}

/** The code without its block and line comments. */
const withoutComments = (code: string) =>
  code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

/** Every file outside the tests whose code (not its comments) names `name`. */
const naming = (name: string) =>
  ["apps", "packages"]
    .flatMap((top) => sources(join(ROOT, top)))
    .filter((file) =>
      new RegExp(`\\b${name}\\b`).test(withoutComments(readFileSync(file, "utf8"))),
    )
    .map((file) => relative(ROOT, file).split(sep).join("/"));

describe("bookAsStaff()'s callers outside the tests", () => {
  // Its own limit: it reads every source file of the repo.
  it("placeOrder() alone (app/[tenant]/new-order/actions.ts), beside its definition and the reviewed demo seed", () => {
    expect(naming("bookAsStaff")).toEqual([
      "apps/platform/app/[tenant]/new-order/actions.ts",
      // Defines it.
      "apps/platform/lib/staff-booking.ts",
      // Reviewed (issue 245 item 2, Mark: B1): the demo seed books its
      // counter orders with bookAsStaff() and no `shown`. Nobody is shown a
      // price there, so there is nothing to compare; not a staff screen.
      "apps/platform/scripts/seed.mts",
    ]);
  }, 60_000);
});

describe("reserveAsStaff()'s callers outside the tests", () => {
  // Its own limit: it reads every source file of the repo.
  it("none: only its definition names it", () => {
    expect(naming("reserveAsStaff")).toEqual(["apps/platform/lib/staff-booking.ts"]);
  }, 60_000);
});
