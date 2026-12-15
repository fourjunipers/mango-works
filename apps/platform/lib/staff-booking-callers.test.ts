import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Issue 153 (Mark, 15 Dec 2026, D4): bookAsStaff() compares the figures
 * New order showed only when it is given them (`shown`, optional, so the
 * database tests book as before), and placeOrder() always gives them. That
 * holds only while placeOrder() is the one caller outside the tests: a new
 * caller would book a counter order at a price nobody was shown. This
 * fails when one appears in apps/ or packages/, so it is decided (given
 * `shown`, or reviewed) before it lands.
 */
const ROOT = join(__dirname, "..", "..", "..");
const SKIP = new Set(["node_modules", ".next", "e2e", "tests", "dist", "coverage"]);
const isTest = (name: string) => /\.(test|spec)\.tsx?$/.test(name);

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return SKIP.has(entry.name) ? [] : sources(path);
    return /\.tsx?$/.test(entry.name) && !isTest(entry.name) ? [path] : [];
  });
}

/** The code without its block and line comments. */
const withoutComments = (code: string) =>
  code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

describe("bookAsStaff()'s callers outside the tests", () => {
  it("are placeOrder() alone (app/[tenant]/new-order/actions.ts)", () => {
    const callers = ["apps", "packages"]
      .flatMap((top) => sources(join(ROOT, top)))
      .filter((file) =>
        // A call in the code, not its definition (`export async function
        // bookAsStaff(`) and not a comment that names it ("bookAsStaff() fills it in").
        /(?<!function\s)\bbookAsStaff\s*\(/.test(withoutComments(readFileSync(file, "utf8"))),
      )
      .map((file) => relative(ROOT, file).split(sep).join("/"));
    expect(callers).toEqual(["apps/platform/app/[tenant]/new-order/actions.ts"]);
  });
});
