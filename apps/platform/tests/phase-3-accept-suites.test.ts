/**
 * Phase 3's accept suite, named per spec line (docs/phase-3-plan.md §8 row
 * 12). Two lists of lines:
 *
 * - the spec's accept line for Phase 3 (docs/platform/SPEC.md › Build
 *   order), with Phase 1's clause that Phase 3 tests again "with real
 *   bookings";
 * - stage 12's own accept items (the plan's row 12).
 *
 * Every line has its named test, found here by the words it starts with in
 * the file that proves it, so a line can't lose its test unnoticed. The
 * lines are read from the documents themselves: a line added there with no
 * test here fails. It reads the files only.
 */
import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const root = new URL("../../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, root), "utf8");
const spec = read("docs/platform/SPEC.md");
const plan = read("docs/phase-3-plan.md");

/** A line of a document, and where its named test is. */
type Proof = { file: string; names: string[] };

/** The spec's Phase 3 accept line, clause by clause. */
const phase3: Record<string, Proof> = {
  "full new → returned lifecycle in Playwright": {
    file: "apps/platform/e2e/orders.spec.ts",
    names: ["Phase 3 accept: full new → returned lifecycle in Playwright"],
  },
  "drag-extend re-prices": {
    file: "apps/platform/e2e/calendar.spec.ts",
    names: [
      "Phase 3 accept: drag-extend re-prices: before pickup",
      "Phase 3 accept: drag-extend re-prices: an out rental",
    ],
  },
  "an overlap is refused with a clear message": {
    file: "apps/platform/e2e/orders.spec.ts",
    names: ["Phase 3 accept: an overlap is refused with a clear message"],
  },
};

/** The same overlap clause, also proved in the timeline and the database. */
const alsoProved: Proof[] = [
  {
    file: "apps/platform/e2e/calendar.spec.ts",
    names: ["Phase 3 accept: an overlap is refused with a clear message: a drop on a taken slot"],
  },
  {
    file: "apps/platform/tests/db/phase-3-accept.test.ts",
    names: ["Phase 3 accept: an overlap is refused with a clear message"],
  },
];

/** Phase 1's clause that Phase 3 tests again with real bookings. */
const phase1Again: Proof = {
  file: "apps/platform/tests/db/phase-3-accept.test.ts",
  names: [
    "Phase 1 accept, again with real bookings in Phase 3: selling a unit with future bookings is refused",
  ],
};

/** Stage 12's accept items (plan §8 row 12), as the row words them. */
const stage12: Record<string, Proof | { untested: string }> = {
  '"Uses per customer" on the form': {
    file: "apps/platform/e2e/stage-12.spec.ts",
    names: ['Stage 12 accept: \\"Uses per customer\\" on the form'],
  },
  "returning discount from real orders": {
    file: "apps/platform/e2e/stage-12.spec.ts",
    names: ["Stage 12 accept: returning discount from real orders"],
  },
  "Retire offered for a reserved service": {
    file: "apps/platform/e2e/stage-12.spec.ts",
    names: ["Stage 12 accept: Retire offered for a reserved service"],
  },
  "demo seed in every status": {
    file: "apps/platform/e2e/demo-seed.spec.ts",
    names: ["Stage 12 accept: demo seed in every status"],
  },
  "accept suite named per spec line": {
    file: "apps/platform/tests/phase-3-accept-suites.test.ts",
    names: ["Stage 12 accept: accept suite named per spec line"],
  },
  "help articles (Fable checks payments and refunds)": {
    file: "apps/platform/tests/help-articles.test.ts",
    names: ["Stage 12 accept: help articles for stages 11 and 12, in English and Thai"],
  },
  "doc edits (§13)": {
    file: "apps/platform/tests/phase-3-accept-suites.test.ts",
    names: ["Stage 12 accept: doc edits (§13)"],
  },
  // A step for the owner, not a behaviour: migrations go to staging only
  // when Mark says so. No test can prove it.
  "staging on Mark's word": { untested: "an owner's decision, not a behaviour" },
};

/** A section of a document, from its heading to the next heading at its level or above. */
function section(text: string, heading: string) {
  const at = text.indexOf(`\n${heading}\n`);
  expect(at, heading).toBeGreaterThan(-1);
  const level = heading.match(/^#+/)![0].length;
  const rest = text.slice(at + heading.length + 2);
  const next = rest.search(new RegExp(`\\n#{1,${level}} `));
  return next === -1 ? rest : rest.slice(0, next);
}

function provedBy({ file, names }: Proof) {
  expect(existsSync(new URL(file, root)), `${file} is missing`).toBe(true);
  const text = read(file);
  for (const name of names) expect(text, `${file} names "${name}"`).toContain(name);
}

describe("Stage 12 accept: accept suite named per spec line", () => {
  it("the spec's Phase 3 accept line is the one these tests prove, clause by clause", () => {
    const line = spec
      .split("\n")
      .find((l) => l.includes("Accept: full new → returned lifecycle in Playwright"));
    expect(line, "SPEC.md's Phase 3 accept line").toBeDefined();
    const clauses = line!
      .replace(/^\s*- Accept:\s*/, "")
      .replace(/\.\s*$/, "")
      .split(";")
      .map((c) => c.trim());
    expect(clauses.sort()).toEqual(Object.keys(phase3).sort());
  });

  it.each(Object.entries(phase3))("Phase 3: %s", (_line, proof) => provedBy(proof));

  it("Phase 3: an overlap is refused with a clear message, also on the timeline and in the database", () => {
    for (const proof of alsoProved) provedBy(proof);
  });

  it("Phase 1, again with real bookings: selling a unit with future bookings is refused", () => {
    expect(spec).toMatch(/selling a unit with future bookings is refused \(tested here with a future block on the unit, and again with real bookings in Phase 3\)/);
    provedBy(phase1Again);
  });

  it("stage 12's accept items are the plan's row 12, each with its named test or said to have none", () => {
    const row = plan.split("\n").find((l) => l.startsWith("| 12 | **Customer coupons and wrap-up**"));
    expect(row, "plan row 12").toBeDefined();
    const cells = row!.split(" | ");
    const items = cells[4]
      .split(". **Split in two")[0]
      .split(";")
      .map((i) => i.trim());
    expect(items.sort()).toEqual(Object.keys(stage12).sort());
  });

  it.each(Object.entries(stage12))("stage 12: %s", (_line, proof) => {
    if ("untested" in proof) return;
    provedBy(proof);
  });

  it("the one stage 12 item with no test is staging, the owner's step", () => {
    const untested = Object.entries(stage12)
      .filter(([, p]) => "untested" in p)
      .map(([line]) => line);
    expect(untested).toEqual(["staging on Mark's word"]);
  });
});

describe("Stage 12 accept: doc edits (§13)", () => {
  const claude = read("CLAUDE.md");
  const platformClaude = read("apps/platform/CLAUDE.md");

  it("SPEC.md's data model names the order tables, and reservations and unit_blocks in place of allocations", () => {
    const model = section(spec, "## Data model");
    for (const table of [
      "orders",
      "rentals",
      "order_charges",
      "order_lines",
      "payments",
      "payment_allocations",
      "customers",
      "reservations",
      "unit_blocks",
    ]) {
      // A table's row starts "| name |", the underscores escaped for Markdown.
      const row = `\n| ${table.replace(/_/g, "\\_")} |`;
      expect(model, table).toContain(row);
    }
    expect(model, "no allocations table").not.toMatch(/^\| allocations \|/m);
    expect(model, "no downtime table").not.toMatch(/^\| downtime \|/m);
  });

  it("SPEC.md's Orders and calendar section has the order statuses of the plan's §2.3", () => {
    const orders = section(spec, "### Orders and calendar");
    for (const status of ["`new`", "`draft`", "`requested`", "`booked`", "`archived`", "`canceled`"])
      expect(orders, status).toContain(status);
    for (const shown of ["reserved", "picked up", "returned", "mixed"])
      expect(orders, shown).toContain(shown);
  });

  it("SPEC.md's Phase 1b has \"Remove for good\"", () => {
    const at = spec.indexOf("**1b Fleet care:**");
    expect(at).toBeGreaterThan(-1);
    expect(spec.slice(at, spec.indexOf("\n", at))).toMatch(/Remove for good/);
  });

  it("root CLAUDE.md carries §4.2's lock order, and the platform's CLAUDE.md says unit_blocks, not allocations", () => {
    expect(claude).toContain("## Lock order (platform database)");
    expect(platformClaude).toContain("`unit_blocks`");
    expect(platformClaude).not.toMatch(/allocations\/downtime/);
  });

  it("PROGRESS.md has an entry per stage", () => {
    const progress = read("docs/PROGRESS.md");
    for (const stage of ["1", "2a", "2b", "3", "4", "5", "6", "7", "8", "9", "10", "11"])
      expect(progress, `stage ${stage}`).toMatch(new RegExp(`## Phase 3,? stage ${stage}\\b`));
    expect(progress).toMatch(/Phase 3 stage 12 part A/);
    expect(progress).toMatch(/Phase 3 stage 12 part B/);
  });
});
