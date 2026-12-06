import { describe, expect, it } from "vitest";
import { changesToCarry, isTakenBack, markCarried, type ChangedLine } from "./price-change-carry";

// The change in force, as the app reads it (review of PR 110 at c1d3396, S1;
// Mark, 4 Dec 2026): a rental's most recently written period line on a live
// charge, leaving out a line a later credit took back whole. If that line
// has no change, there is none.
const line = (over: Partial<ChangedLine>): ChangedLine => ({
  rental_id: "r1",
  charge_id: "c1",
  kind: "period",
  period_start: "2026-12-01T00:00:00Z",
  period_end: "2026-12-05T00:00:00Z",
  amount: 60_000,
  price_change_num: null,
  price_change_den: null,
  created_at: "2026-12-01T10:00:00Z",
  id: "a",
  live: true,
  ...over,
  // Charges written in the order of their ids (c1, c2, ...) unless a test says.
  charge_seq: over.charge_seq ?? Number((over.charge_id ?? "c1").slice(1)),
});
const changed = (over: Partial<ChangedLine>) => line({ price_change_num: 1, price_change_den: 2, ...over });
const carryOf = (lines: ChangedLine[], charges = ["c1", "c2"]) => changesToCarry(lines, charges, (r) => `line-${r}`);

describe("changesToCarry", () => {
  it("carries the change on the rental's latest line", () => {
    expect(carryOf([changed({})]).get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(2) });
  });

  it("a later line with no change (not taken back) means no change in force, even beside an older changed line", () => {
    const lines = [
      changed({ charge_id: "c1", id: "a", created_at: "2026-12-01T10:00:00Z" }),
      line({ charge_id: "c2", id: "b", created_at: "2026-12-02T10:00:00Z", amount: 90_000 }),
    ];
    expect(carryOf(lines).size).toBe(0);
  });

  it("of two changes, the later one is in force", () => {
    const lines = [
      changed({ charge_id: "c1", id: "a", created_at: "2026-12-01T10:00:00Z" }),
      changed({ charge_id: "c2", id: "b", created_at: "2026-12-02T10:00:00Z", price_change_num: 1, price_change_den: 4 }),
    ];
    expect(carryOf(lines).get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(4) });
  });

  it("a later line taken back whole by a live credit is left out: the change before it is in force again", () => {
    const lines = [
      changed({ charge_id: "c1", id: "a", created_at: "2026-12-01T10:00:00Z" }),
      line({ charge_id: "c2", id: "b", created_at: "2026-12-02T10:00:00Z", amount: 90_000 }),
      line({ charge_id: "c3", id: "c", kind: "credit", created_at: "2026-12-03T10:00:00Z", amount: -90_000 }),
    ];
    expect(carryOf(lines).get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(2) });
  });

  // Review of PR 110 (last round): a credit line takes back part of an
  // earlier charge; it is not a price, so it never decides the change in
  // force, nor is it marked as carrying one.
  it("a credit line is not a price line: a later partial credit on the rental leaves the change in force", () => {
    const lines = [
      changed({ charge_id: "c1", id: "a", created_at: "2026-12-01T10:00:00Z" }),
      // Later than the changed line, on a charge being re-priced, and not
      // taking it back whole (a different amount).
      line({ charge_id: "c2", id: "b", kind: "credit", created_at: "2026-12-02T10:00:00Z", amount: -10_000 }),
    ];
    expect(carryOf(lines).get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(2) });
  });

  it("a credit line is not a price line: one with a ratio on it carries nothing", () => {
    const lines = [changed({ kind: "credit", amount: -60_000 })];
    expect(carryOf(lines).size).toBe(0);
  });

  it("markCarried leaves a credit line unmarked", () => {
    const credit: Record<string, unknown> = { kind: "credit", amount: "-10000", snapshot: { id: "l1" } };
    const period: Record<string, unknown> = { kind: "period", amount: "45000", snapshot: { id: "l1" } };
    markCarried([credit, period], new Map([["l1", BigInt(15_000)]]));
    expect(credit).not.toHaveProperty("price_change_carried");
    expect(credit).not.toHaveProperty("price_change_off");
    expect(period).toMatchObject({ price_change_carried: true, price_change_off: "15000" });
  });

  it("a line on a void charge is left out", () => {
    const lines = [
      changed({ charge_id: "c1", id: "a", created_at: "2026-12-01T10:00:00Z" }),
      line({ charge_id: "c2", id: "b", created_at: "2026-12-02T10:00:00Z", live: false }),
    ];
    expect(carryOf(lines).get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(2) });
  });
});

/**
 * Fable's review of PR 136: a line is taken back only by a credit line on a
 * charge written AFTER the line's own charge (`charge_seq`, order_charges.seq,
 * which cannot tie). When a price comes back to an earlier value (A→B→A),
 * the credits that took back the earlier line have the same period and
 * amount as the newest line, and without that rule every line counted as
 * taken back: nothing billed, nothing carried.
 */
describe("taken back only by a later charge's credit (Fable's review of PR 136)", () => {
  type Step = { seq: number; period: number; num: number; den: number; credits: number[] };
  /** One rental, one period: each charge's period line (with its own ratio) and credit lines. */
  function chain(steps: Step[], sameTime = false): ChangedLine[] {
    return steps.flatMap((s) => {
      const at = sameTime ? "2026-12-01T10:00:00Z" : `2026-12-0${s.seq}T10:00:00Z`;
      return [
        changed({
          charge_id: `c${s.seq}`,
          charge_seq: s.seq,
          id: `p${s.seq}`,
          created_at: at,
          amount: s.period,
          price_change_num: s.num,
          price_change_den: s.den,
        }),
        ...s.credits.map((amount, i) =>
          line({
            charge_id: `c${s.seq}`,
            charge_seq: s.seq,
            id: `k${s.seq}-${i}`,
            kind: "credit",
            created_at: at,
            amount,
          }),
        ),
      ];
    });
  }
  /** The period lines still billed (what billedLines() and lastPeriodOf() keep). */
  const billed = (lines: ChangedLine[]) => {
    const credits = lines.filter((l) => l.kind === "credit");
    return lines.filter((l) => l.kind === "period" && !isTakenBack(l, credits)).map((l) => l.id);
  };
  const carried = (lines: ChangedLine[]) =>
    changesToCarry(lines, ["c1", "c2", "c3", "c4"], (r) => `line-${r}`);

  // The end state of PR 136's DB test "issue 128 on the draft": ฿540, a
  // −฿40 difference (฿500), then back to ฿540 (its manual re-charge line is
  // no price line and is not read here).
  const negative: Step[] = [
    { seq: 1, period: 54_000, num: 1, den: 10, credits: [] },
    { seq: 2, period: 50_000, num: 1, den: 5, credits: [-54_000] },
    { seq: 3, period: 54_000, num: 1, den: 4, credits: [-54_000, -50_000] },
  ];
  const negativeAgain: Step = { seq: 4, period: 50_000, num: 1, den: 3, credits: [-54_000, -50_000, -54_000] };
  // A kept positive difference: ฿540, up to ฿700 (paid), back to ฿540.
  const positive: Step[] = [
    { seq: 1, period: 54_000, num: 1, den: 10, credits: [] },
    { seq: 2, period: 70_000, num: 1, den: 5, credits: [-54_000] },
    { seq: 3, period: 54_000, num: 1, den: 4, credits: [-54_000, -70_000] },
  ];
  const positiveAgain: Step = { seq: 4, period: 70_000, num: 1, den: 3, credits: [-54_000, -70_000, -54_000] };

  for (const [name, steps, again] of [
    ["a kept negative difference", negative, negativeAgain],
    ["a kept positive difference", positive, positiveAgain],
  ] as const) {
    it(`${name}, A→B→A: the newest period line is billed, and its change is the one carried`, () => {
      const lines = chain([...steps]);
      expect(billed(lines)).toEqual(["p3"]);
      const carry = carried(lines);
      expect(carry.size).toBe(1);
      expect(carry.get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(4) });
    });

    it(`${name}, A→B→A→B: the newest period line is billed, and its change is the one carried`, () => {
      const lines = chain([...steps, again]);
      expect(billed(lines)).toEqual(["p4"]);
      const carry = carried(lines);
      expect(carry.size).toBe(1);
      expect(carry.get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(3) });
    });

    it(`${name}, A→B→A written in one instant (created_at ties): the charge order decides, not the clock`, () => {
      const lines = chain([...steps], true);
      expect(billed(lines)).toEqual(["p3"]);
      expect(carried(lines).get("line-r1")).toEqual({ num: BigInt(1), den: BigInt(4) });
    });
  }

  it("a credit on the line's own charge does not take it back, nor one on an earlier charge", () => {
    const own = line({ charge_id: "c3", charge_seq: 3, amount: 54_000 });
    const credit = (seq: number) => ({ ...own, charge_id: `c${seq}`, charge_seq: seq, amount: -54_000 });
    expect(isTakenBack(own, [credit(3)])).toBe(false);
    expect(isTakenBack(own, [credit(2)])).toBe(false);
    expect(isTakenBack(own, [credit(4)])).toBe(true);
  });
});
