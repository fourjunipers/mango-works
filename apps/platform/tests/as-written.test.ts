/**
 * A test that proves "X isn't in there" by looking for a few digits or
 * letters fails for no reason once a random id, a hash or a time holds them:
 * "777" in an order's id, "987" in a locked number (both in one week of
 * December 2026). Each such failure cost an hour.
 *
 * This reads the source of every test in the repo, with no database, and
 * finds a needle that an id or a time can hold: up to 7 characters, all of
 * them 0-9, a-f or a full stop, looked for anywhere. To write it so that
 * only the real thing is found: asWritten() in tests/as-written.ts.
 *
 * It can't see every spelling: a needle that comes from a function or
 * another file, or one inside SQL, is for the reviewer.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { asWritten } from "./as-written";

const REPO = fileURLToPath(new URL("../../..", import.meta.url));

/**
 * The ones there are, at most this many a file: each reads a text with
 * nothing random in it, so it can't fail by chance (read one by one, 25 Dec
 * 2026). Never raise a number and never add a file: asWritten() always works.
 */
const LEFT: Record<string, number> = {
  // A log line made of fixed words and a code; the needle is "abc".
  "apps/marketplace/app/auth/refresh/route.test.ts": 2,
  "apps/platform/app/auth/refresh/route.test.ts": 2,
  // Logs, calls and answers of made-up rows; the locked number, the only
  // random part, is taken out first.
  "apps/platform/app/[tenant]/customers/passport-number.test.ts": 4,
  "apps/platform/lib/sales-data.test.ts": 4,
  // One part drawn from fixed figures, and a CSV of its one line of titles.
  "apps/platform/components/customer/customer.test.tsx": 1,
  "apps/platform/components/order/handover-checks.test.tsx": 1,
  "apps/platform/e2e-built/handover.spec.ts": 1,
  "apps/platform/e2e-built/sales.spec.ts": 2,
  "apps/platform/e2e/fleet.spec.ts": 1,
  // A list's names, a fixed day's words, a fixed message.
  "apps/platform/lib/fleet-list.test.ts": 1,
  "apps/platform/lib/order-list.test.ts": 2,
  "packages/db/src/direct/direct.test.ts": 1,
  // A function's source and a photo made of fixed bytes.
  "apps/platform/tests/db/unit-lock-rules.test.ts": 1,
  "apps/platform/lib/files/shrink.test.ts": 1,
};

/** What a failure says, to somebody who has never seen this test. */
const howToFix = (found: Record<string, string[]>) =>
  [
    "A test looks for a few digits or letters that a random id, a hash or a time can hold.",
    "It will fail one day for no reason.",
    "",
    ...Object.entries(found).flatMap(([name, needles]) => [
      `${name}: ${needles.length} found, ${LEFT[name] ?? 0} allowed. By line:`,
      ...needles.map((needle) => `  line ${needle}`),
    ]),
    "",
    "What to do: look for it as it would be written, with every way to write it:",
    '  expect(text).not.toMatch(asWritten("777", "777.00", "77700"));',
    "asWritten() is in apps/platform/tests/as-written.ts.",
    "Never raise a number in LEFT (apps/platform/tests/as-written.test.ts), and never add a file to it to pass.",
  ].join("\n");

const LOOKS = ["toContain", "toMatch", "toContainText", "toHaveText", "toHaveTextContent"];
const ASKS = ["includes", "test", "match", "search", "indexOf"];
const NONE = /\.(toHaveCount\(0\)|toBeHidden\(|not\.toBeVisible\(|not\.toBeAttached\()/;

/** Can an id, a hash or a time hold it? */
const byChance = (needle: string) =>
  /^[0-9a-f.]{1,7}$/i.test(needle) && /[0-9a-f]/i.test(needle);

/** A pattern's alternatives as the shortest text each finds; "~" for what is no plain letter. */
function alternatives(pattern: string): string[] {
  // Bounded on its left: it is looked for as it is written.
  if (pattern.includes("(?<!")) return [];
  return pattern.split("|").map((one) =>
    one
      .replace(/\\b|[()^$]/g, "")
      .replace(/\\d/g, "0")
      .replace(/\\\./g, ".")
      .replace(/\\./g, "~")
      .replace(/[^0-9a-f]\?/gi, "")
      .replaceAll("?", ""),
  );
}

/** The plain texts a needle stands for: itself, a constant of the file, a list's items. */
function textsOf(e: ts.Expression, consts: Map<string, ts.Expression>, depth = 0): string[] {
  if (depth > 5) return [];
  const of = (x: ts.Expression) => textsOf(x, consts, depth + 1);
  if (ts.isStringLiteralLike(e)) return [e.text];
  if (ts.isRegularExpressionLiteral(e))
    return alternatives(e.text.slice(1, e.text.lastIndexOf("/")));
  if (ts.isAsExpression(e) || ts.isParenthesizedExpression(e)) return of(e.expression);
  if (ts.isArrayLiteralExpression(e)) return e.elements.flatMap(of);
  if (ts.isIdentifier(e)) return consts.has(e.text) ? of(consts.get(e.text)!) : [];
  return [];
}

/** The needles of one test file that can be there by chance, as "line: needle". */
function needlesIn(name: string, text: string): string[] {
  const file = ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
  const consts = new Map<string, ts.Expression>();
  const collect = (n: ts.Node): void => {
    if (ts.isVariableDeclaration(n) && ts.isIdentifier(n.name) && n.initializer)
      consts.set(n.name.text, n.initializer);
    if (ts.isForOfStatement(n) && ts.isVariableDeclarationList(n.initializer)) {
      const [one] = n.initializer.declarations;
      if (ts.isIdentifier(one.name)) consts.set(one.name.text, n.expression);
    }
    ts.forEachChild(n, collect);
  };
  collect(file);

  const found: string[] = [];
  /** The whole statement's words from `n` on: how the answer is judged. */
  const judged = (n: ts.Node) => {
    let top = n;
    while (top.parent && !ts.isStatement(top.parent) && !ts.isFunctionLike(top.parent)) top = top.parent;
    return file.text.slice(n.end, top.end);
  };
  const visit = (n: ts.Node): void => {
    ts.forEachChild(n, visit);
    if (!ts.isCallExpression(n) || !ts.isPropertyAccessExpression(n.expression)) return;
    const { name: called, expression: on } = n.expression;
    let needle: ts.Expression | undefined;
    if (LOOKS.includes(called.text) && ts.isPropertyAccessExpression(on) && on.name.text === "not")
      needle = n.arguments[0];
    else if (called.text === "getByText" && NONE.test(judged(n))) needle = n.arguments[0];
    else if (ASKS.includes(called.text)) {
      const answer = /^[^;]*?\)\s*\.((?:not\.)?to\w+\([^;]*)/.exec(judged(n))?.[1];
      const there = /^(toBe\(true\)|toBeTruthy|not\.toBe(Null|\(false\)|\(-1\)|Falsy))/;
      if (answer && !there.test(answer)) needle = called.text === "test" ? on : n.arguments[0];
    }
    if (!needle) return;
    const some = textsOf(needle, consts).filter(byChance);
    if (some.length)
      found.push(
        `${file.getLineAndCharacterOfPosition(called.getStart()).line + 1}: ${some.join(", ")}`,
      );
  };
  visit(file);
  return found;
}

const TESTS = /(\.(test|spec|papers)\.(ts|tsx|mts)|\/(tests|e2e|e2e-built|testing)\/.*\.(ts|tsx|mts))$/;

describe("a few digits or letters an id or a time can hold", () => {
  it("no test in the repo looks for new ones to prove that something isn't there", () => {
    const names = execFileSync("git", ["ls-files", "-co", "--exclude-standard", "apps", "packages"], {
      cwd: REPO,
      encoding: "utf8",
      maxBuffer: 1e8,
    })
      .split("\n")
      .filter((name) => TESTS.test(name) && !name.endsWith("tests/as-written.test.ts"));
    expect(names.length).toBeGreaterThan(500);
    const found: Record<string, string[]> = {};
    for (const name of names) {
      const needles = needlesIn(name, readFileSync(`${REPO}/${name}`, "utf8"));
      if (needles.length > (LEFT[name] ?? 0)) found[name] = needles;
    }
    if (Object.keys(found).length) expect.fail(howToFix(found));
    // Reads and parses every test of the repo.
  }, 60_000);

  it.each([
    ["digits", 'expect(text).not.toContain("777");'],
    ["letters an id has", 'expect(text).not.toContain("abc");'],
    ["a pattern", "expect(text).not.toMatch(/secret|987/);"],
    ["an optional comma", "expect(text).not.toMatch(/4,?173/);"],
    ["word ends, which a UUID and a time have too", "expect(text).not.toMatch(/\\b4173\\b/);"],
    ["a constant", 'const cost = /80\\.50?|8050/;\nexpect(html).not.toMatch(cost);'],
    ["a list", 'for (const mark of ["51011", "x y"]) expect(rows).not.toContain(mark);'],
    ["includes()", 'expect(text.includes("777")).toBe(false);'],
    ["test()", 'expect(/713\\.5/.test(page)).toBe(role !== "staff");'],
    ["a browser's text", 'await expect(page.getByText("250")).toHaveCount(0);'],
    ["a browser's element", 'await expect(sheet).not.toContainText("80");'],
  ])("finds one written as %s", (_, text) => {
    expect(needlesIn("example.test.ts", text)).toHaveLength(1);
  });

  it.each([
    ["asWritten()", 'expect(text).not.toMatch(asWritten("777"));'],
    ["its own bounds", "const AMOUNT = /(?<![\\w.-])(?:777|77,?700)(?![\\w-])/;\nexpect(text).not.toMatch(AMOUNT);"],
    ["words", 'expect(text).not.toContain("Anna");'],
    ["a time of day", 'expect(options).not.toContain("10:15");'],
    ["8 characters and more", 'expect(text).not.toContain("66811111");'],
    ["one that must be there", 'expect(text).toContain("777");'],
    ["one that must be there, by includes()", 'expect(text.includes("777")).toBe(true);'],
    ["a browser's text that shows", 'await expect(page.getByText("250")).toBeVisible();'],
  ])("leaves %s alone", (_, text) => {
    expect(needlesIn("example.test.ts", text)).toEqual([]);
  });
});

describe("asWritten()", () => {
  const amount = asWritten("777", "777.00", "77700", "77,700");
  it.each(["฿777", "THB 777.00", "777 baht.", '"owed": 77700}', '\\"owed\\":77700,', "77,700", ">777.00<", "a777 777"])(
    "finds the amount in %s",
    (text) => expect(text).toMatch(amount),
  );
  it.each([
    "/orders/1777a0c2-0777-4777-8777-777123456777",
    "10:00:00.777+00",
    "10:00:00.777001",
    "chunks/0b777f.js",
    "1777",
    "7770",
  ])("leaves %s alone", (text) => expect(text).not.toMatch(amount));

  it("a figure as long as a UUID's part is not found beside a hyphen; one of another length is", () => {
    expect("0b0b0b0b-4173-4173-8173-0b0b0b0b0b0b").not.toMatch(asWritten("4173"));
    expect("line-40404").toMatch(asWritten("40404"));
    // Every way the customer-delete tests hide a mark in a customer (marked()).
    for (const detail of ["+66 81 40404", "668140404", "40404@example.test", '["tag 40404", "vip"]', "Room 40404"])
      expect(detail).toMatch(asWritten("40404", "668140404"));
  });

  it("takes every way as it stands, not as a pattern", () => {
    expect("713x50").not.toMatch(asWritten("713.50"));
    expect("+66 81 (0)").toMatch(asWritten("81 (0)"));
  });
});
