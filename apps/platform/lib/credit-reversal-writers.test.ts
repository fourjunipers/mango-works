/**
 * Pin (issue 137, Mark, 14 Dec 2026): the order page reads a `manual` line
 * above 0 on a charge of kind `difference` as a credit taken back ("Credit
 * reversed", netted into Credits: orderViewFrom(), lib/order-view-read.ts).
 * That holds only while every writer of such a line writes it as the
 * negation of a credit line. Today there are two:
 *
 *  - editCharges() (packages/booking/src/order-edits.ts): a re-price takes
 *    back each kept line by negating it; a kept credit line (below 0) comes
 *    out above 0 as `manual`. It goes to the database through
 *    store_charges(), which stores the kinds its caller sends.
 *  - platform.revert_return(): it mirrors the early return's price-change
 *    difference line by line, a credit line (below 0) as a `manual` line
 *    above 0. That difference was stored by store_charges(), which lets only
 *    a `credit` line go below 0.
 *
 * Like tests/db/charge-writers.test.ts, but read from the source (a unit
 * test, no database): every SQL function (its last definition in
 * supabase/migrations) that writes order_lines, or that stores charges and
 * names 'manual', and every TypeScript source that sets a line kind to
 * "manual", must be on the reviewed lists below. A new one fails this test
 * until it is reviewed: if it can put a `manual` line above 0 on a
 * difference that is NOT a credit taken back, the page's rule must change
 * with it.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));

type Verdict =
  | { is: "reversal"; reason: string }
  | { is: "passes_caller_kinds"; reason: string }
  | { is: "not_a_writer"; reason: string };

/** Reviewed SQL functions. Add one only after a review. */
const REVIEWED_SQL: Record<string, Verdict> = {
  "platform.revert_return": {
    is: "reversal",
    reason:
      "Mirrors the early return's price-change difference (stored by store_charges(): only a credit line is below 0) line by line, negated: a line above 0 becomes a credit, a line 0 or below (a credit) a manual line above 0, noted 'Taken back from charge …' (20261208000100).",
  },
  "platform_private.store_charges": {
    is: "passes_caller_kinds",
    reason:
      "Stores the lines its caller sends, 'manual' among the kinds it takes; a credit line is the only one below 0. What the app sends with kind manual is pinned by REVIEWED_TS.",
  },
  "platform.swap_rental_unit": {
    is: "not_a_writer",
    reason:
      "'manual' is its swap option (a manual amount, priced as the swap's period line), never a line kind; its lines come from the app through store_charges().",
  },
};

/** Reviewed TypeScript sources that set a line kind to "manual". */
const REVIEWED_TS: Record<string, Verdict> = {
  "packages/booking/src/order-edits.ts": {
    is: "reversal",
    reason:
      "editCharges(): a kept line below 0 (a credit) taken back by a difference is negated and sent as manual (issue 128, PR 136).",
  },
  "apps/platform/lib/order-view-fixtures.ts": {
    is: "not_a_writer",
    reason:
      "Page fixtures (a staff 'Scratched side panel' line); writes nothing.",
  },
};

// ------------------------------------------------------------ SQL

/** Each function's last definition in the migrations (a later drop removes it). */
function sqlFunctions(): Map<string, { file: string; body: string }> {
  const dir = join(ROOT, "supabase", "migrations");
  const files = readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
  const latest = new Map<string, { file: string; body: string }>();
  const re =
    /create\s+(?:or\s+replace\s+)?function\s+([a-z_]+\.[a-z0-9_]+)\s*\([\s\S]*?\bas\s+\$(\w*)\$([\s\S]*?)\$\2\$|drop\s+function\s+(?:if\s+exists\s+)?([a-z_]+\.[a-z0-9_]+)/gi;
  for (const file of files) {
    const sql = readFileSync(join(dir, file), "utf8");
    for (const m of sql.matchAll(re)) {
      if (m[4]) latest.delete(m[4].toLowerCase());
      else latest.set(m[1].toLowerCase(), { file, body: m[3] });
    }
  }
  return latest;
}

const writesLines = (body: string) =>
  /insert\s+into\s+platform\.order_lines\b/i.test(body) ||
  // An update that sets a line's kind (not one that only filters on it).
  /update\s+platform\.order_lines\b(?:(?!\bwhere\b)[^;])*\bset\b(?:(?!\bwhere\b)[^;])*\bkind\s*=/i.test(
    body,
  );
const storesCharges = (body: string) =>
  /platform_private\.(?:store_charges|replace_charges)\s*\(/i.test(body);
const namesManual = (body: string) => /'manual'/i.test(body);

// ------------------------------------------------------------ TypeScript

const SKIP_DIRS = new Set([
  "node_modules",
  ".next",
  "dist",
  "coverage",
  "tests",
  "e2e",
  "e2e-built",
  ".netlify",
]);

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (!SKIP_DIRS.has(name)) sources(path, out);
    } else if (
      /\.(ts|tsx)$/.test(name) &&
      !/\.test\.(ts|tsx)$/.test(name) &&
      !name.endsWith(".d.ts")
    ) {
      out.push(path);
    }
  }
  return out;
}

const tsSources = () =>
  [...sources(join(ROOT, "apps")), ...sources(join(ROOT, "packages"))].map(
    (p) => ({
      file: relative(ROOT, p).split(sep).join("/"),
      text: readFileSync(p, "utf8"),
    }),
  );

// ------------------------------------------------------------ the pin

describe("pin: writers of a manual line above 0 on a difference charge (issue 137)", () => {
  const functions = sqlFunctions();

  it("finds the migrations' functions", () => {
    expect(functions.size).toBeGreaterThan(100);
    expect(functions.has("platform.revert_return")).toBe(true);
  });

  it("every SQL function that writes order_lines, or stores charges and names 'manual', is reviewed", () => {
    const found = [...functions]
      .filter(
        ([, f]) =>
          writesLines(f.body) || (storesCharges(f.body) && namesManual(f.body)),
      )
      .map(([name]) => name)
      .sort();
    expect(found).toEqual(Object.keys(REVIEWED_SQL).sort());
  });

  it("revert_return() still writes a manual line only as a credit line negated", () => {
    const body = functions.get("platform.revert_return")!.body;
    expect(body).toMatch(
      /case when l\.amount > 0 then 'credit' else 'manual' end/,
    );
    expect(body).toMatch(/-l\.amount,/);
    expect(body).toMatch(/'Taken back from charge ' \|\| v_diff\.id/);
  });

  it("store_charges() still lets only a credit line go below 0", () => {
    const body = functions.get("platform_private.store_charges")!.body;
    expect(body).toMatch(/if v_line ->> 'kind' = 'credit' then/);
    expect(body).toMatch(
      /v_amount := platform_private\.json_whole\(v_line, 'amount', 'invalid_charge'\)/,
    );
  });

  // Its own limit: it reads every source file of the repo.
  it('every TypeScript source that sets a line kind to "manual" is reviewed', () => {
    const found = tsSources()
      // `kind: "manual"`, `kind = "manual"`, `kind: x ? "manual" : …`; not a comparison (`===`).
      .filter((s) =>
        /\bkind\b\s*(?::|=(?!=))[^,;\n]*["'`]manual["'`]/.test(s.text),
      )
      .map((s) => s.file)
      .sort();
    expect(found).toEqual(Object.keys(REVIEWED_TS).sort());
  }, 60_000);

  it("editCharges() still sends manual only for a kept line below 0", () => {
    const src = readFileSync(
      join(ROOT, "packages/booking/src/order-edits.ts"),
      "utf8",
    );
    expect(src).toMatch(
      /const recharged = big\(line\.amount\) < ZERO \|\| big\(line\.tax_amount\) < ZERO;/,
    );
    expect(src).toMatch(/kind: recharged \? "manual" : "credit",/);
    expect(src).toMatch(/amount: \(-big\(line\.amount\)\)\.toString\(\),/);
  });

  // Its own limit: it reads every source file of the repo.
  it("no TypeScript source writes order_lines directly", () => {
    const direct = tsSources()
      .filter((s) =>
        /\.from\(\s*["'`]order_lines["'`]\s*\)\s*\.(?:insert|update|upsert)\s*\(/.test(
          s.text,
        ),
      )
      .map((s) => s.file);
    expect(direct).toEqual([]);
  }, 60_000);
});
