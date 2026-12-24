/**
 * The app adds nothing (sales plan, section 5, "No figure in two places"):
 * every amount on the reports' screens is one the database answered. This
 * reads the source of the screens and refuses arithmetic of any kind, so a
 * figure the page adds up itself fails here, whatever its name.
 *
 * What is let through is listed by file, with how many and why.
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const APP = fileURLToPath(new URL("..", import.meta.url)).replaceAll("\\", "/").replace(/\/$/, "");

const under = (dir: string) =>
  readdirSync(`${APP}/${dir}`, { recursive: true, encoding: "utf8" }).map((f) => `${dir}/${f.replaceAll("\\", "/")}`);

const files = [
  ...under("components/reports"),
  ...under("app/[tenant]/reports"),
  ...under("lib").filter((f) => /^lib\/(report|sales)-/.test(f)),
].filter((f) => /\.tsx?$/.test(f) && !/\.test\.tsx?$|fixtures\.ts$/.test(f));

/** Reviewed arithmetic: how many places at most. Never money but in the CSV's own check. */
const ALLOWED: Record<string, { max: number; why: string }> = {
  "lib/sales-period.ts": { max: 14, why: "steps calendar dates" },
  "lib/report-format.ts": { max: 1, why: "the change as a share of what it was before" },
  "lib/report-query.ts": { max: 3, why: "page numbers of Money owed" },
  "lib/sales-csv.ts": { max: 1, why: "adds the rows only to hold them against the summary" },
};

const OPERATORS = new Set([
  ts.SyntaxKind.PlusToken,
  ts.SyntaxKind.MinusToken,
  ts.SyntaxKind.AsteriskToken,
  ts.SyntaxKind.SlashToken,
  ts.SyntaxKind.PercentToken,
  ts.SyntaxKind.AsteriskAsteriskToken,
  ts.SyntaxKind.PlusEqualsToken,
  ts.SyntaxKind.MinusEqualsToken,
  ts.SyntaxKind.AsteriskEqualsToken,
  ts.SyntaxKind.SlashEqualsToken,
]);

export function arithmetic(source: string, name = "probe.tsx"): string[] {
  const file = ts.createSourceFile(name, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const found: string[] = [];
  const say = (node: ts.Node) =>
    found.push(`${file.getLineAndCharacterOfPosition(node.getStart()).line + 1}: ${node.getText().slice(0, 80)}`);
  const walk = (node: ts.Node) => {
    if (ts.isBinaryExpression(node) && OPERATORS.has(node.operatorToken.kind)) say(node);
    else if (
      (ts.isPrefixUnaryExpression(node) || ts.isPostfixUnaryExpression(node)) &&
      [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(node.operator)
    )
      say(node);
    else if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      /^(reduce|reduceRight|sumPrecise)$/.test(node.expression.name.text)
    )
      say(node);
    ts.forEachChild(node, walk);
  };
  walk(file);
  return found;
}

describe("the check itself", () => {
  it.each([
    "const a = row.sales + row.deposits;",
    "let s = 0; for (const r of rows) s += r.amount;",
    "const a = rows.reduce((n, r) => n, 0);",
    "const a = page - close;",
    "n++;",
    "const x = <b>{a.net + a.kept}</b>;",
  ])("refuses %s", (code) => expect(arithmetic(code)).not.toEqual([]));
  it("lets through comparing, choosing and writing", () => {
    expect(arithmetic("const a = x < 0 ? `−${x}` : y === 0; const b = -1; const c = rows.map((r) => r.sales);")).toEqual([]);
  });
});

describe("the reports' screens", () => {
  it("there are screens to read", () => {
    for (const known of [
      "components/reports/sales-figures.tsx",
      "components/reports/sales-list.tsx",
      "app/[tenant]/reports/sales/page.tsx",
      "app/[tenant]/reports/sales/export/route.ts",
      "lib/sales-data.ts",
    ])
      expect(files).toContain(known);
  });
  it.each(files)("%s adds up nothing", (file) => {
    const found = arithmetic(readFileSync(`${APP}/${file}`, "utf8"), file);
    expect(found.length, found.join("\n")).toBeLessThanOrEqual(ALLOWED[file]?.max ?? 0);
  });
  it("the CSV's sum is used for nothing but the comparison", () => {
    const code = readFileSync(`${APP}/lib/sales-csv.ts`, "utf8");
    expect(code.match(/\bsum\b/g)).toHaveLength(3);
    expect(code).toContain("if (sum !== totals[column]) return");
  });
  it("no screen reads the ledger itself, or shows test data", () => {
    for (const file of files) {
      const code = readFileSync(`${APP}/${file}`, "utf8");
      expect(code, file).not.toMatch(/from\(\s*["'](payments|payment_allocations|order_charges|cash_\w+)["']/);
      expect(code, file).not.toContain("sales-fixtures");
    }
  });
});
