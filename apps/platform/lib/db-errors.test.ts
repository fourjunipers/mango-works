/**
 * lib/db-errors.ts, and every table of our own error text checked against
 * the migrations (neon-move-plan.md Q4 (a), step 5.5).
 *
 * The guard: each reason in a table is raised somewhere in
 * supabase/migrations as the WHOLE message (raisedReason() compares the
 * message exactly), under exactly the codes the table lists; no raise adds
 * other text around a reason (a template or a longer literal holding it);
 * and each constraint name is in the baseline's schema, of the kind its
 * code belongs to (unique 23505, check 23514, exclusion 23P01, foreign key
 * 23503). A migration that changes a reason's code or wording fails here
 * before a screen quietly stops recognising it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BOOKING_RULES_REASONS } from "./booking-rules";
import { COUPON_SAVE_REASON_CODES } from "./coupon-save";
import { constraintNamed, raisedReason, type ConstraintCodes, type ReasonCodes } from "./db-errors";
import { EXTRAS_REASONS } from "./extras";
import { FLEET_CONSTRAINTS, FLEET_REASONS, PRODUCT_HAS_STOCK } from "./fleet";
import { PRICING_CONSTRAINTS, PRICING_REASONS, RETURNING_REASONS } from "./pricing-errors";
import { LAST_OWNER_REASONS } from "./team-errors";
import { CURRENCY_KEYS, CURRENCY_LOCKED_REASONS } from "./tenant-settings";

describe("raisedReason", () => {
  const table = { a_reason: ["P0001"], other: ["22023", "P0001"] } as const;
  it("answers the reason only for the exact message under a listed code", () => {
    expect(raisedReason({ code: "P0001", message: "a_reason" }, table)).toBe("a_reason");
    expect(raisedReason({ code: "22023", message: "other" }, table)).toBe("other");
    expect(raisedReason({ code: "22023", message: "a_reason" }, table)).toBeNull();
    expect(raisedReason({ code: "P0001", message: "a_reason " }, table)).toBeNull();
    expect(raisedReason({ code: "P0001", message: "xa_reason" }, table)).toBeNull();
    expect(raisedReason({ message: "a_reason" }, table)).toBeNull();
    expect(raisedReason(null, table)).toBeNull();
    expect(raisedReason({ code: "P0001", message: "toString" }, table)).toBeNull();
  });
});

describe("constraintNamed", () => {
  const table = { units_plate_idx: "23505", products_cc_check: "23514" } as const;
  it("answers the name only when quoted in the message under its code", () => {
    expect(constraintNamed({ code: "23505", message: 'x "units_plate_idx" y' }, table)).toBe("units_plate_idx");
    expect(constraintNamed({ code: "23514", message: 'x "products_cc_check"' }, table)).toBe("products_cc_check");
    expect(constraintNamed({ code: "23514", message: 'x "units_plate_idx"' }, table)).toBeNull();
    expect(constraintNamed({ code: "23505", message: "x units_plate_idx y" }, table)).toBeNull();
    expect(constraintNamed({ code: "23505", message: 'x "units_plate_idx_2"' }, table)).toBeNull();
    expect(constraintNamed(null, table)).toBeNull();
  });
});

// ------------------------------------------------------------------ guard

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const MIGRATIONS = join(ROOT, "supabase/migrations");

type Raise = { file: string; literal: string; code: string };

type SqlText = { file: string; sql: string };

/** The migrations, comments stripped. */
const migrations = (): SqlText[] =>
  readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith(".sql"))
    .sort()
    .map((f) => ({ file: f, sql: readFileSync(join(MIGRATIONS, f), "utf8").replace(/--[^\n]*/g, "") }));

/**
 * Every raise at the exception level in the migrations (`raise exception`,
 * and a plain `raise`, whose default level is exception), with the
 * message's reasons resolved. A bare `raise;` re-raises the error its
 * handler caught and adds no message of its own. Any other spelling
 * (`raise using message =`, `raise sqlstate`, a condition name) fails the
 * count, so the scan is taught it before it can pass.
 */
function scanRaises(texts: SqlText[] = migrations()) {
  const whole = new Map<string, Set<string>>(); // message → codes
  const others: Raise[] = []; // templates and literals, as written
  const helpers = new Map<string, string>(); // function raising its p_error → code
  const unresolved = new Set<string>();
  const add = (message: string, code: string) =>
    whole.set(message, (whole.get(message) ?? new Set()).add(code));

  for (const { file, sql } of texts) {
    const total = (sql.match(/\braise\b(?!\s+(?:notice|warning|info|log|debug)\b)/gi) ?? []).length;
    let seen = (sql.match(/\braise\s*;/gi) ?? []).length;
    for (const m of sql.matchAll(/\braise\s+(?:exception\s+)?'((?:[^']|'')*)'([^;]*);/gi)) {
      seen++;
      const literal = m[1].replace(/''/g, "'");
      const code = /errcode\s*=\s*'(\w+)'/i.exec(m[2])?.[1] ?? "P0001";
      if (literal !== "%") {
        if (literal.includes("%")) others.push({ file, literal, code });
        else add(literal, code);
        continue;
      }
      const args = m[2].split(/\busing\b/i)[0];
      const literals = [...args.matchAll(/'((?:[^']|'')*)'/g)].map((x) => x[1].replace(/''/g, "'"));
      if (literals.length) {
        for (const l of literals)
          if (l.includes("%")) others.push({ file, literal: l, code });
          else add(l, code);
        continue;
      }
      const fn = [...sql.slice(0, m.index).matchAll(/create\s+(?:or\s+replace\s+)?function\s+([\w.]+)\s*\(/gi)].at(-1)?.[1];
      if (fn && /^\s*,\s*p_error\s*$/.test(args)) helpers.set(fn, code);
      else unresolved.add(`${fn}: ${args.trim()}`);
    }
    expect(seen, `${file}: a raise the scan can't read`).toBe(total);
  }

  // A helper raises the reason its caller passes as the last argument.
  for (const [fn, code] of helpers)
    for (const { sql } of texts) {
      const name = fn.replace(/\./g, "\\.");
      for (const m of sql.matchAll(new RegExp(`${name}\\s*\\(`, "gi"))) {
        let depth = 1;
        let i = m.index + m[0].length;
        const start = i;
        while (depth && i < sql.length) {
          if (sql[i] === "(") depth++;
          else if (sql[i] === ")") depth--;
          else if (sql[i] === "'") i = sql.indexOf("'", i + 1);
          i++;
        }
        const call = sql.slice(start, i - 1);
        const last = [...call.matchAll(/'((?:[^']|'')*)'/g)].at(-1)?.[1];
        if (last && /,\s*'[^']*'\s*$/.test(call)) add(last, code);
      }
    }
  return { whole, others, unresolved };
}

const scan = scanRaises();

// The Opus review of 755e395: in PL/pgSQL a plain `raise` is an exception
// too (exception is its default level), so the scan counts every raise
// that is not notice, warning, info, log or debug.
describe("the scan counts every raise at the exception level", () => {
  const fixture = (sql: string) => [{ file: "fixture.sql", sql }];

  it("a plain raise of a reason is read, with its code", () => {
    const s = scanRaises(fixture(`begin raise 'price_list_falls' using errcode = '22023'; end`));
    expect([...(s.whole.get("price_list_falls") ?? [])]).toEqual(["22023"]);
    const p = scanRaises(fixture(`begin raise 'a_plain_reason'; end`));
    expect([...(p.whole.get("a_plain_reason") ?? [])]).toEqual(["P0001"]);
  });

  it("a raise the scan can't read fails it, in any spelling", () => {
    for (const sql of [
      `begin raise using message = 'price_list_falls'; end`,
      `begin raise sqlstate '22023' using message = 'price_list_falls'; end`,
      `begin raise division_by_zero; end`,
      `begin RAISE\n  USING message = 'x'; end`,
    ])
      expect(() => scanRaises(fixture(sql)), sql).toThrow();
  });

  it("the other levels, and a re-raise in a handler, are not reasons", () => {
    const s = scanRaises(
      fixture(
        `begin raise notice 'n %', 1; raise warning 'w'; raise info 'i'; raise log 'l'; raise debug 'd'; ` +
          `exception when others then raise; end`,
      ),
    );
    expect([...s.whole.keys()]).toEqual([]);
  });
});

const reasonTables: Record<string, ReasonCodes> = {
  "tenant-settings CURRENCY_LOCKED_REASONS": CURRENCY_LOCKED_REASONS,
  "team-errors LAST_OWNER_REASONS": LAST_OWNER_REASONS,
  "pricing-errors PRICING_REASONS": PRICING_REASONS,
  "pricing-errors RETURNING_REASONS": RETURNING_REASONS,
  "extras EXTRAS_REASONS": EXTRAS_REASONS,
  "booking-rules BOOKING_RULES_REASONS": BOOKING_RULES_REASONS,
  "coupon-save COUPON_SAVE_REASON_CODES": COUPON_SAVE_REASON_CODES,
  "fleet FLEET_REASONS": FLEET_REASONS,
  "fleet PRODUCT_HAS_STOCK": PRODUCT_HAS_STOCK,
};

const constraintTables: Record<string, ConstraintCodes> = {
  "tenant-settings CURRENCY_KEYS": Object.fromEntries(CURRENCY_KEYS.map((k) => [k, "23503"])),
  "pricing-errors PRICING_CONSTRAINTS": PRICING_CONSTRAINTS,
  "fleet FLEET_CONSTRAINTS": FLEET_CONSTRAINTS,
};

describe("the tables against the migrations", () => {
  it("the scan resolves every dynamic raise but swap_rental_unit's own (order refusals, read through order-calls.ts)", () => {
    expect([...scan.unresolved].every((u) => u.startsWith("platform.swap_rental_unit:")), [...scan.unresolved].join("\n")).toBe(true);
  });

  for (const [table, reasons] of Object.entries(reasonTables))
    it(`${table}: each reason is raised as the whole message, under exactly the listed codes`, () => {
      for (const [reason, codes] of Object.entries(reasons)) {
        const raised = scan.whole.get(reason);
        expect(raised, `${reason} is never raised as the whole message`).toBeDefined();
        expect([...raised!].sort(), reason).toEqual([...codes].sort());
      }
    });

  for (const [table, reasons] of Object.entries(reasonTables))
    it(`${table}: no raise adds other text around a reason`, () => {
      const token = (r: string) =>
        new RegExp(`(^|[^A-Za-z0-9_])${r.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^A-Za-z0-9_]|$)`);
      for (const reason of Object.keys(reasons)) {
        const around = [
          ...scan.others.map((o) => `${o.file}: ${o.literal}`).filter((o) => token(reason).test(o.split(": ").slice(1).join(": "))),
          ...[...scan.whole.keys()].filter((m) => m !== reason && token(reason).test(m)),
        ];
        expect(around, reason).toEqual([]);
      }
    });

  const baseline = readFileSync(join(ROOT, "supabase/baseline/schema.sql"), "utf8");
  const kind = (name: string) => {
    if (new RegExp(`UNIQUE INDEX "?${name}"? `, "i").test(baseline) || new RegExp(`CONSTRAINT "?${name}"? UNIQUE`, "i").test(baseline)) return "23505";
    if (new RegExp(`CONSTRAINT "?${name}"? CHECK`, "i").test(baseline)) return "23514";
    if (new RegExp(`CONSTRAINT "?${name}"? EXCLUDE`, "i").test(baseline)) return "23P01";
    if (new RegExp(`CONSTRAINT "?${name}"? FOREIGN KEY`, "i").test(baseline)) return "23503";
    return null;
  };
  for (const [table, names] of Object.entries(constraintTables))
    it(`${table}: each name is in the baseline, of the kind its code belongs to`, () => {
      for (const [name, code] of Object.entries(names)) expect(kind(name), name).toBe(code);
    });
});
