/** The bike list (one-order-page.md, section 20): its rows, its search, and what the form adds. */
import { describe, expect, it } from "vitest";
import { bikeRows, findPlates, keptOf, unitsOnOtherLines, type Bike } from "./bike-list";

const bike = (unitId: string, over: Partial<Bike> = {}): Bike => ({
  unitId,
  name: unitId.toUpperCase(),
  current: false,
  free: true,
  kept: null,
  ...over,
});
const order = { what: "order" as const, orderId: "o1", number: 1038, until: "2026-12-24T03:00:00Z" };
const line = (unitId: string | null, from: number, to: number) => ({
  unitId,
  pickupAt: new Date(Date.UTC(2027, 0, from)).toISOString(),
  returnAt: new Date(Date.UTC(2027, 0, to)).toISOString(),
});

describe("the rows", () => {
  it("as the database gave them: free first, then the others with their reason", () => {
    const rows = bikeRows([bike("a", { current: true }), bike("b"), bike("c", { free: false, kept: order })]);
    expect(rows.map((r) => [r.unitId, r.ticked, r.free, r.kept?.what ?? null])).toEqual([
      ["a", true, true, null],
      ["b", false, true, null],
      ["c", false, false, "order"],
    ]);
  });
  it("New order: the bike chosen has the tick, also when it is kept", () => {
    const rows = bikeRows([bike("a"), bike("b", { free: false, kept: order })], { chosen: "b" });
    expect(rows.map((r) => r.ticked)).toEqual([false, true]);
  });
  it("a bike of another line of the form: grey, below the free ones; the database's own reason stays", () => {
    const rows = bikeRows([bike("a"), bike("b"), bike("c", { free: false, kept: order })], {
      onOtherLines: new Set(["a", "c"]),
    });
    expect(rows.map((r) => [r.unitId, r.free, r.kept?.what ?? null])).toEqual([
      ["b", true, null],
      ["a", false, "other_line"],
      ["c", false, "order"],
    ]);
  });
});

describe("the search for the plate", () => {
  const rows = bikeRows([bike("1ab-123"), bike("2cd 456"), bike("x", { name: null }), bike("1กข-99")]);
  const found = (q: string) => findPlates(rows, q).map((r) => r.unitId);
  it("any part, small or capital, with or without dash and space", () => {
    expect(found("ab")).toEqual(["1ab-123"]);
    expect(found("1AB123")).toEqual(["1ab-123"]);
    expect(found("2cd-4")).toEqual(["2cd 456"]);
    expect(found("กข9")).toEqual(["1กข-99"]);
  });
  it("nothing typed: every bike; no such plate: none", () => {
    expect(found("  ")).toHaveLength(4);
    expect(found("-")).toHaveLength(4);
    expect(found("zz")).toEqual([]);
  });
});

describe("the same bike on two lines of the form", () => {
  it("at overlapping or touching times, seen from both; apart: not", () => {
    const lines = [line("a", 1, 3), line(null, 3, 5), line("a", 6, 8)];
    expect([...unitsOnOtherLines(lines, 1)]).toEqual(["a"]); // touches the first
    expect([...unitsOnOtherLines(lines, 0)]).toEqual([]);
    expect([...unitsOnOtherLines([line("a", 1, 4), line("a", 2, 3)], 0)]).toEqual(["a"]);
    expect([...unitsOnOtherLines([line("a", 1, 4), line("a", 2, 3)], 1)]).toEqual(["a"]);
  });
  it("a return before its pickup counts for nothing", () => {
    expect([...unitsOnOtherLines([line("a", 5, 2), line(null, 1, 9)], 1)]).toEqual([]);
  });
});

describe("why a chosen bike can't be had", () => {
  const bikes = [bike("a"), bike("b", { free: false, kept: order })];
  const none = new Set<string>();
  it("free: nothing; kept: by what; on another line; not in the list any more", () => {
    expect(keptOf(bikes, "a", none)).toBeNull();
    expect(keptOf(bikes, "b", none)).toEqual(order);
    expect(keptOf(bikes, "a", new Set(["a"]))).toEqual({ what: "other_line" });
    expect(keptOf(bikes, "z", none)).toEqual({ what: "transfer" });
    expect(keptOf(bikes, null, none)).toBeNull();
  });
});
