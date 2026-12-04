import { describe, expect, it } from "vitest";
import { changesToCarry, markCarried, type ChangedLine } from "./price-change-carry";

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
