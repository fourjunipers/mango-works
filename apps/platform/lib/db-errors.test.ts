/**
 * lib/db-errors.ts, and every table of our own error text checked against
 * the migrations (neon-move-plan.md Q4 (a), step 5.5).
 *
 * The guard: each reason in a table is raised somewhere in
 * supabase/migrations as the WHOLE message (raisedReason() compares the
 * message exactly), under exactly the codes the table lists; no raise adds
 * other text around a reason (a template or a longer literal holding it);
 * and each constraint name is in the schema, the baseline's or a later
 * migration's, of the kind its code belongs to (unique 23505, check 23514,
 * exclusion 23P01, foreign key 23503), and not dropped again since. A migration that changes a reason's code or wording fails here
 * before a screen quietly stops recognising it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { BOOKING_RULES_REASONS } from "./booking-rules";
import { CARE_REASONS } from "./care-save";
import { JOB_REASONS } from "./job-save";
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

/** The baseline's schema, then every migration it does not already hold. */
function schemaTexts(): string[] {
  const { superseded } = JSON.parse(readFileSync(join(ROOT, "supabase/baseline/baseline.json"), "utf8")) as {
    superseded: { version: string }[];
  };
  const held = new Set(superseded.map((m) => m.version));
  return [
    readFileSync(join(ROOT, "supabase/baseline/schema.sql"), "utf8").replace(/--[^\n]*/g, ""),
    ...migrations()
      .filter(({ file }) => !held.has(file.split("_")[0]))
      .map(({ sql }) => sql),
  ];
}

/**
 * The code a constraint or unique index raises under, as `texts` (in the
 * order they run) leave it: null when none of that name is created, or when
 * the last thing done to it, or to its table, is a drop or a rename. A
 * constraint lost with a dropped column is not seen.
 */
function constraintKind(texts: string[], name: string): string | null {
  const sql = texts.join("\n");
  const own = `(?:"?\\w+"?\\.)?"?${name}"?(?!\\w)`;
  const events: { at: number; code: string | null }[] = [];
  const find = (pattern: string, code: string | null) => {
    for (const m of sql.matchAll(new RegExp(pattern, "gi"))) events.push({ at: m.index, code });
  };
  find(`\\bunique\\s+index\\s+(?:concurrently\\s+)?(?:if\\s+not\\s+exists\\s+)?${own}\\s`, "23505");
  find(`\\bconstraint\\s+${own}\\s+unique\\b`, "23505");
  find(`\\bconstraint\\s+${own}\\s+check\\b`, "23514");
  find(`\\bconstraint\\s+${own}\\s+exclude\\b`, "23P01");
  find(`\\bconstraint\\s+${own}\\s+foreign\\s+key\\b`, "23503");
  const created = events.reduce<number>((last, e) => Math.max(last, e.at), -1);
  if (created < 0) return null;
  find(`\\bdrop\\s+constraint\\s+(?:if\\s+exists\\s+)?${own}`, null);
  find(`\\bdrop\\s+index\\s+(?:concurrently\\s+)?(?:if\\s+exists\\s+)?${own}`, null);
  find(`\\brename\\s+constraint\\s+${own}`, null);
  find(`\\balter\\s+index\\s+(?:if\\s+exists\\s+)?${own}\\s+rename\\b`, null);
  // Its table: the one an index names after it, else the one being made or
  // altered where it was last created.
  const table =
    /^unique\s+index\s[^;(]*?\son\s+(?:only\s+)?([\w."]+)/i.exec(sql.slice(created))?.[1] ??
    [
      ...sql
        .slice(0, created)
        .matchAll(/\b(?:create\s+table\s+(?:if\s+not\s+exists\s+)?|alter\s+table\s+(?:if\s+exists\s+)?(?:only\s+)?)([\w."]+)/gi),
    ].at(-1)?.[1];
  if (table)
    find(`\\bdrop\\s+table\\s+(?:if\\s+exists\\s+)?${table.replace(/"/g, "").replace(/\./g, "\\.")}(?![\\w.])`, null);
  return events.sort((a, b) => a.at - b.at).at(-1)!.code;
}

describe("constraintKind: created, of the right kind, and still there", () => {
  const made = `create table platform.a (id uuid, constraint a_key foreign key (id) references platform.b (id));`;

  it("each kind is read under its code, in the baseline's spelling and in a migration's", () => {
    for (const [sql, code] of [
      [made, "23503"],
      [`ALTER TABLE ONLY platform.a\n    ADD CONSTRAINT a_key FOREIGN KEY (id) REFERENCES platform.b(id);`, "23503"],
      [`alter table platform.a add constraint a_key check (n > 0);`, "23514"],
      [`alter table platform.a add constraint a_key unique (n);`, "23505"],
      [`create unique index a_key on platform.a (n);`, "23505"],
      [`alter table platform.a add constraint a_key exclude using gist (n with =);`, "23P01"],
    ] as const)
      expect(constraintKind([sql], "a_key"), sql).toBe(code);
  });

  // Its own limit: it reads every migration.
  it("a made-up name is not there, in the real schema either; nor is a plain index, a longer name or one only mentioned", () => {
    expect(constraintKind(schemaTexts(), "made_up_currency_fkey")).toBeNull();
    for (const sql of [
      `create index a_key on platform.a (n);`,
      made.replace("a_key", "a_key_2"),
      made.replace("a_key", "x_a_key"),
      `select 'a_key';`,
      `alter table platform.a drop constraint a_key;`,
    ])
      expect(constraintKind([sql], "a_key"), sql).toBeNull();
  }, 30_000);

  it("dropped or renamed by a later migration, or gone with its table, it is not there; dropped and made again it is", () => {
    for (const later of [
      `alter table platform.a drop constraint a_key;`,
      `alter table platform.a drop constraint if exists a_key, add constraint b_key check (true);`,
      `alter table platform.a rename constraint a_key to c_key;`,
      `drop table platform.a;`,
    ])
      expect(constraintKind([made, later], "a_key"), later).toBeNull();
    const index = `create unique index a_key on platform.a (n);`;
    for (const later of [`drop index platform.a_key;`, `alter index platform.a_key rename to c_key;`, `drop table platform.a;`])
      expect(constraintKind([index, later], "a_key"), later).toBeNull();
    expect(constraintKind([made, `drop table platform.ab;`], "a_key")).toBe("23503");
    expect(constraintKind([made, `alter table platform.a drop constraint a_key_2;`], "a_key")).toBe("23503");
    expect(
      constraintKind([made, `alter table platform.a drop constraint a_key, add constraint a_key check (true);`], "a_key"),
    ).toBe("23514");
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
  "care-save CARE_REASONS": CARE_REASONS,
  "job-save JOB_REASONS": JOB_REASONS,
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

  const schema = schemaTexts();
  for (const [table, names] of Object.entries(constraintTables))
    it(`${table}: each name is in the baseline or a migration after it, of the kind its code belongs to`, () => {
      for (const [name, code] of Object.entries(names)) expect(constraintKind(schema, name), name).toBe(code);
    });
});
