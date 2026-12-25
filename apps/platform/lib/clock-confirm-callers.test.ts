import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Issue 234 part 2, rule R-B (Mark, 15 Dec 2026, Q4): the database takes
 * `priced_at` as optional, so the app on release keeps billing; leaving it
 * out goes back to the old rule (priced and recorded at Confirm's own
 * time). So the new app must send it on every "now" Return, Return early
 * and Swap, the swap's resend after charges_changed included. That holds
 * while lib/order-edit-confirm.ts (confirmReturn(), confirmEarly(),
 * confirmSwap(), each pinned in change-actions.test.ts to send priced_at)
 * is the one place that sends return_rental, return_early or
 * swap_rental_unit. This fails when another sender appears in apps/ or
 * packages/, so it is decided (priced at P, or reviewed) before it lands.
 */
const ROOT = join(__dirname, "..", "..", "..");
const SKIP = new Set(["node_modules", ".next", "e2e", "tests", "dist", "coverage"]);
const isTest = (name: string) => /\.(test|spec)\.tsx?$/.test(name);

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

/** A call that sends one of the three by name: orderCall(db, "…"), send("…"), .rpc("…"). */
const SENDS =
  /\b(?:orderCall|send|rpc|call)\s*\(\s*(?:[\w.]+\s*,\s*)?["'](?:return_rental|return_early|swap_rental_unit)["']/;

describe("who sends return_rental, return_early and swap_rental_unit outside the tests", () => {
  // Its own limit: it reads every source file of the repo.
  it("lib/order-edit-confirm.ts alone, which sends priced_at = P on every now-priced call (R-B, Q4)", () => {
    const senders = ["apps", "packages"]
      .flatMap((top) => sources(join(ROOT, top)))
      .filter((file) => SENDS.test(withoutComments(readFileSync(file, "utf8"))))
      .map((file) => relative(ROOT, file).split(sep).join("/"));
    expect(senders).toEqual([
      "apps/platform/lib/order-edit-confirm.ts",
      // Reviewed: the demo seed gives its rentals back with an empty request
      // (return_rental, `{}`): nothing priced, the database records its own
      // time. Not a staff screen; it never sends a price.
      "apps/platform/scripts/seed.mts",
    ]);
  }, 60_000);
});
