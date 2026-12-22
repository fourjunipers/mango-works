/**
 * A rental of an exact number of days must take its start and its end from
 * one reading of the clock. Two readings can fall a millisecond apart: the
 * rental is then that much longer and is charged another day (every started
 * 24 hours). It failed PR 347's CI in coupon-swap.test.ts.
 *
 * This reads the database tests' source, with no database, and finds two
 * separate readings a whole number of days apart written on one line, in one
 * object or in one call. It follows constants and one-expression helpers
 * (minutes(), hours(), a file's own day()). An unknown such as a parameter
 * stands for a number that is never a whole one, so `day(n)` and `day(n + 1)`
 * are a day apart and `day(n)` and `day(m)` are not.
 *
 * To fix a new one: between(from, to) in tests/db/order-status.ts, or one
 * `const now = Date.now()` handed to both minutes() calls.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const DB = fileURLToPath(new URL("./db", import.meta.url));
const DAY = 86_400_000;

/**
 * The pairs there are already, at most this many a file. None changes a
 * charged day, a status or a total: with every reading of the clock forced a
 * millisecond after the last, all these files still pass (22 Dec 2026). Never
 * raise a number: write one reading.
 */
const LEFT: Record<string, number> = {
  // Orders and holds with a fixed amount or none: nothing counts their days.
  "board-wording.test.ts": 2,
  "order-display-333.test.ts": 5,
  "order-follow-ups.test.ts": 3,
  "order-jobs-holds.test.ts": 4,
  "order-jobs-races.test.ts": 1,
  "order-reads.test.ts": 14,
  "phase-3-accept.test.ts": 2,
  "rental-changes-races.test.ts": 4,
  "rental-changes-review.test.ts": 1,
  "rental-changes.test.ts": 9,
  "swap-manual-price.test.ts": 1,
  // Blocks on a unit: only whether they lie ahead or behind.
  "fleet-care-tables.test.ts": 1,
  "fleet-rework.test.ts": 2,
  "fleet.test.ts": 2,
  "gear-stock-rework.test.ts": 2,
  "products-stage-b.test.ts": 2,
  "unit-lock-rules.test.ts": 2,
};

/** What a failure says, to somebody who has never seen this test. */
const howToFix = (found: Record<string, string[]>) =>
  [
    "Two separate readings of the clock, a whole number of days apart.",
    "They can fall a millisecond apart, and the rental is then charged one more day.",
    "",
    ...Object.entries(found).flatMap(([name, pairs]) => [
      `apps/platform/tests/db/${name}: ${pairs.length} found, ${LEFT[name] ?? 0} allowed. By line:`,
      ...pairs.map((pair) => `  line ${pair}`),
    ]),
    "",
    "What to do: take both ends from one reading of the clock. Either",
    "  between(from, to), in minutes from now, from tests/db/order-status.ts; or",
    "  const now = Date.now(), then minutes(a, now) and minutes(b, now).",
    "If some are allowed in that file, the new one is the pair you wrote.",
    "Never raise a number in LEFT (tests/clock-readings.test.ts), and never add a file to it to pass.",
  ].join("\n");

/** A number of ms, from `reading` of the clock when it has one. */
type Value = { ms: number; reading: ts.Node | null };
type Known = Map<string, Value>;

const parse = (name: string, text: string) =>
  ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true);
const files = new Map<string, ts.SourceFile>();
function load(path: string) {
  const file = files.get(path) ?? parse(path, readFileSync(path, "utf8"));
  files.set(path, file);
  return file;
}

const isFunction = (n: ts.Node) =>
  ts.isArrowFunction(n) ||
  ts.isFunctionExpression(n) ||
  ts.isFunctionDeclaration(n);

/** An unknown's stand-in: the same for the same words, never a whole number. */
function unknown(words: string): Value {
  let hash = 7;
  for (const c of words) hash = (hash * 31 + c.charCodeAt(0)) % 99_991;
  return { ms: Math.sqrt(hash * hash + 2), reading: null };
}

/** Where a name is declared: this file, or the test helper it comes from. */
const scopes = new Map<ts.Node, Map<string, ts.Node | null>>();
function declared(name: string, from: ts.Node): ts.Node | null {
  let scope = from;
  while (scope.parent && !ts.isBlock(scope) && !ts.isFunctionLike(scope))
    scope = scope.parent;
  const known = scopes.get(scope) ?? new Map<string, ts.Node | null>();
  scopes.set(scope, known);
  if (!known.has(name)) known.set(name, lookUp(name, scope));
  return known.get(name)!;
}
function lookUp(name: string, from: ts.Node): ts.Node | null {
  for (let n = from; n; n = n.parent) {
    if (ts.isFunctionLike(n))
      for (const p of n.parameters) if (p.name.getText() === name) return p;
    if (!ts.isBlock(n) && !ts.isSourceFile(n)) continue;
    for (const s of n.statements) {
      if (ts.isFunctionDeclaration(s) && s.name?.text === name) return s;
      if (ts.isVariableStatement(s))
        for (const d of s.declarationList.declarations)
          if (d.name.getText() === name) return d;
      if (!ts.isImportDeclaration(s)) continue;
      const names = s.importClause?.namedBindings;
      if (!names || !ts.isNamedImports(names)) continue;
      const mine = names.elements.find((e) => e.name.text === name);
      if (!mine) continue;
      const source = (s.moduleSpecifier as ts.StringLiteral).text;
      const path = resolve(dirname(n.getSourceFile().fileName), `${source}.ts`);
      return source.startsWith(".") && existsSync(path)
        ? declared((mine.propertyName ?? mine.name).text, load(path))
        : null;
    }
  }
  return null;
}

/** The one expression a helper answers with, or null for a longer one. */
function answerOf(fn: ts.FunctionLikeDeclaration): ts.Expression | null {
  if (!fn.body) return null;
  if (!ts.isBlock(fn.body)) return fn.body;
  const [only, ...more] = fn.body.statements;
  return only && !more.length && ts.isReturnStatement(only)
    ? (only.expression ?? null)
    : null;
}

/** A constant's value, worked out once. */
const constants = new Map<ts.Node, Value | null>();
function constantOf(d: ts.VariableDeclaration, depth: number): Value | null {
  if (!constants.has(d))
    constants.set(
      d,
      d.initializer ? valueOf(d.initializer, new Map(), null, depth) : null,
    );
  return constants.get(d)!;
}

/** `call`: the helper call being followed; its reading is a new one each time. */
function valueOf(
  e: ts.Expression,
  known: Known = new Map(),
  call: ts.Node | null = null,
  depth = 0,
): Value | null {
  if (depth > 20) return null;
  const of = (x: ts.Expression) => valueOf(x, known, call, depth + 1);
  if (
    ts.isParenthesizedExpression(e) ||
    ts.isAsExpression(e) ||
    ts.isNonNullExpression(e)
  )
    return of(e.expression);
  if (ts.isNumericLiteral(e)) return { ms: Number(e.text), reading: null };
  if (
    ts.isPrefixUnaryExpression(e) &&
    e.operator === ts.SyntaxKind.MinusToken
  ) {
    const v = of(e.operand);
    return v && !v.reading ? { ms: -v.ms, reading: null } : null;
  }
  if (ts.isBinaryExpression(e)) {
    const [a, b] = [of(e.left), of(e.right)];
    if (!a || !b) return null;
    const op = e.operatorToken.kind;
    if (op === ts.SyntaxKind.PlusToken && !(a.reading && b.reading))
      return { ms: a.ms + b.ms, reading: a.reading ?? b.reading };
    if (b.reading) return null;
    if (op === ts.SyntaxKind.MinusToken)
      return { ms: a.ms - b.ms, reading: a.reading };
    if (a.reading) return null;
    if (op === ts.SyntaxKind.AsteriskToken)
      return { ms: a.ms * b.ms, reading: null };
    if (op === ts.SyntaxKind.SlashToken)
      return { ms: a.ms / b.ms, reading: null };
    return null;
  }
  if (ts.isNewExpression(e) && e.expression.getText() === "Date") {
    if (!e.arguments?.length) return { ms: 0, reading: call ?? e };
    return e.arguments.length === 1 ? of(e.arguments[0]) : null;
  }
  if (ts.isPropertyAccessExpression(e)) return unknown(e.getText());
  if (ts.isIdentifier(e)) {
    const given = known.get(e.text);
    if (given) return given;
    const d = declared(e.text, e);
    return (
      (d && ts.isVariableDeclaration(d) ? constantOf(d, depth + 1) : null) ??
      unknown(e.text)
    );
  }
  if (!ts.isCallExpression(e)) return null;
  const callee = e.expression;
  if (callee.getText() === "Date.now") return { ms: 0, reading: call ?? e };
  if (ts.isPropertyAccessExpression(callee))
    return ["getTime", "toISOString"].includes(callee.name.text)
      ? of(callee.expression)
      : null;
  if (!ts.isIdentifier(callee)) return null;
  const d = declared(callee.text, callee);
  const fn = d && ts.isVariableDeclaration(d) ? d.initializer : d;
  if (!fn || !isFunction(fn)) return null;
  const body = answerOf(fn as ts.FunctionLikeDeclaration);
  if (!body) return null;
  const inside: Known = new Map();
  for (const [i, p] of (
    fn as ts.FunctionLikeDeclaration
  ).parameters.entries()) {
    const sent = e.arguments[i];
    const value = sent
      ? of(sent)
      : p.initializer
        ? valueOf(p.initializer, inside, call ?? e, depth + 1)
        : null;
    inside.set(p.name.getText(), value ?? unknown(p.name.getText()));
  }
  return valueOf(body, inside, call ?? e, depth + 1);
}

/** The pairs of a file, as "line: first | second". */
function pairsIn(file: ts.SourceFile): string[] {
  const seen: (Value & { node: ts.Node; line: number; holder: ts.Node })[] = [];
  const visit = (n: ts.Node): void => {
    const named =
      ts.isIdentifier(n) &&
      "name" in n.parent &&
      n.parent.name === n &&
      !ts.isShorthandPropertyAssignment(n.parent);
    const value =
      !named &&
      (ts.isCallExpression(n) ||
        ts.isNewExpression(n) ||
        ts.isBinaryExpression(n) ||
        ts.isIdentifier(n))
        ? valueOf(n)
        : null;
    if (!value?.reading) {
      ts.forEachChild(n, visit);
      return;
    }
    const up = n.parent;
    seen.push({
      ...value,
      node: n,
      line: file.getLineAndCharacterOfPosition(n.getStart()).line + 1,
      // The object the value is a property of, or the call it is sent to.
      holder:
        ts.isPropertyAssignment(up) || ts.isShorthandPropertyAssignment(up)
          ? up.parent
          : up,
    });
  };
  visit(file);
  return seen.flatMap((a, i) =>
    seen
      .slice(i + 1)
      .filter((b) => a.line === b.line || a.holder === b.holder)
      .filter((b) => {
        const days = (b.ms - a.ms) / DAY;
        return (
          a.reading !== b.reading &&
          Math.round(days) !== 0 &&
          Math.abs(days - Math.round(days)) < 1e-7
        );
      })
      .map((b) => `${a.line}: ${a.node.getText()} | ${b.node.getText()}`),
  );
}

const inSource = (text: string) =>
  pairsIn(parse(resolve(DB, "example.test.ts"), text)).length;

describe("two readings of the clock, a whole number of days apart", () => {
  it("no database test has a new pair", () => {
    const found: Record<string, string[]> = {};
    for (const name of readdirSync(DB).filter((f) => f.endsWith(".ts"))) {
      const pairs = pairsIn(load(resolve(DB, name)));
      if (pairs.length > (LEFT[name] ?? 0)) found[name] = pairs;
    }
    if (Object.keys(found).length) expect.fail(howToFix(found));
  }, 60_000);

  const helpers = `import { between, minutes } from "./order-status";
    import { hours } from "./helpers";
    const day = (n: number) => minutes(n * 24 * 60);`;
  it.each([
    ["one line", "const [a, b] = [minutes(-60), minutes(3 * 24 * 60 - 60)];"],
    ["one object", "book({\n from: hours(24),\n to: hours(48),\n});"],
    ["one call", "book(\n day(1),\n day(2),\n);"],
    ["Date.now()", "f(new Date(Date.now() - 5 * 86_400_000), new Date());"],
    ["constants", "const a = day(1);\nconst b = day(3);\nbook({ a, b });"],
    ["a parameter", "const f = (n: number) => [day(n), day(n + 1)];"],
  ])("finds one written as %s", (_, text) => {
    expect(inSource(`${helpers}\n${text}`)).toBe(1);
  });

  it.each([
    ["between()", "book({ ...between(0, 1440) });"],
    [
      "one reading",
      "const now = Date.now(); f(minutes(0, now), minutes(1440, now));",
    ],
    [
      "an end made from the start",
      "const a = day(1); f(a, new Date(a.getTime() + 86_400_000));",
    ],
    ["not whole days", "f(minutes(-60), minutes(24 * 60));"],
    ["the same moment", "f(day(1), day(1));"],
    ["two unknowns", "const f = (n: number, m: number) => [day(n), day(m)];"],
    ["fixed dates", 'f(new Date("2030-01-01"), new Date("2030-01-02"));'],
    [
      "two rentals of one order",
      "f([\n { to: day(1) },\n { from: day(2) },\n]);",
    ],
  ])("leaves %s alone", (_, text) => {
    expect(inSource(`${helpers}\n${text}`)).toBe(0);
  });
});
