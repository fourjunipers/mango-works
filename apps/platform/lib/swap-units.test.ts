/**
 * The swap picker's rules for "free" (issue 126): the same as
 * swap_rental_unit()'s (20261213000100, unit_free_except()): the new bike's
 * block runs from the swap to the old reservation's block end, its own
 * after-buffer included, half-open; and a unit still out on an overdue
 * rental is never free.
 */
import { describe, expect, it } from "vitest";
import { blocksInTheWay, freeForSwap, onOrderTouching, rangeUpper, swapWindow } from "./swap-units";

const AT = new Date("2031-03-10T03:00:00.000Z");

describe("rangeUpper: a tstzrange as PostgREST gives it", () => {
  it("reads a quoted upper bound", () => {
    expect(rangeUpper('["2031-03-01 03:00:00+00","2031-03-20 05:00:00+00")')?.toISOString()).toBe(
      "2031-03-20T05:00:00.000Z",
    );
  });
  it("reads an unquoted one, any offset", () => {
    expect(rangeUpper("[2031-03-01T10:00:00+07:00,2031-03-20T12:00:00+07:00)")?.toISOString()).toBe(
      "2031-03-20T05:00:00.000Z",
    );
  });
  it("an unbounded upper is null", () => {
    expect(rangeUpper('["2031-03-01 03:00:00+00",)')).toBeNull();
    expect(rangeUpper('["2031-03-01 03:00:00+00",infinity)')).toBeNull();
  });
  it("anything else is refused", () => {
    expect(() => rangeUpper("empty")).toThrow(RangeError);
    expect(() => rangeUpper('["2031-03-01 03:00:00+00","not a time")')).toThrow(RangeError);
  });
});

describe("swapWindow: the new bike's block, as swap_rental_unit() writes it", () => {
  it("runs to the old reservation's block end, after-buffer included (ends 03:00, buffer 2 h)", () => {
    const w = swapWindow(AT, '["2031-03-01 03:00:00+00","2031-03-20 05:00:00+00")');
    expect(w.overlaps).toBe("[2031-03-10T03:00:00.000Z,2031-03-20T05:00:00.000Z)");
  });
  it("is half-open: with no buffer, a booking starting at the rental's end is not in the way", () => {
    const w = swapWindow(AT, '["2031-03-01 03:00:00+00","2031-03-20 03:00:00+00")');
    expect(w.overlaps).toBe("[2031-03-10T03:00:00.000Z,2031-03-20T03:00:00.000Z)");
  });
  it("an unbounded block end leaves the window open", () => {
    expect(swapWindow(AT, '["2031-03-01 03:00:00+00",)').overlaps).toBe("[2031-03-10T03:00:00.000Z,)");
  });
});

describe("freeForSwap", () => {
  const units = [{ id: "u1" }, { id: "u2" }, { id: "u3" }, { id: "u4" }];
  it("leaves out the bike out now, a unit with a block in the window, and a unit still out on an overdue rental", () => {
    expect(
      freeForSwap(units, { out: "u1", busy: ["u2"], overdue: ["u3"] }).map((u) => u.id),
    ).toEqual(["u4"]);
  });
  it("keeps every other unit, in order", () => {
    expect(freeForSwap(units, { out: "u1", busy: [], overdue: [] }).map((u) => u.id)).toEqual([
      "u2",
      "u3",
      "u4",
    ]);
  });
});

// Issue 247 item 5 (Mark, 16 Dec 2026): the two picker edges.
describe("onOrderTouching: a unit on this order at a time that overlaps or touches the new one (unit_twice)", () => {
  const ENDS = new Date("2031-03-20T03:00:00.000Z");
  const NOW = new Date("2031-03-10T02:00:00.000Z");
  const row = (unit: string, id: string, starts: string, ends: string, state = "reserved", hold?: string) => ({
    unit_id: unit,
    reservation: { id, state, starts_at: starts, ends_at: ends, hold_expires_at: hold ?? null },
  });
  const ask = (rows: ReturnType<typeof row>[]) =>
    onOrderTouching(rows, { at: AT, endsAt: ENDS, except: "out", now: NOW });

  it("a second rental of the order on bike X starting exactly at this rental's end: on the order (touching)", () => {
    expect(ask([row("x", "r2", "2031-03-20T03:00:00.000Z", "2031-03-22T03:00:00.000Z")])).toEqual(["x"]);
  });
  it("one ending exactly at the swap: touching too", () => {
    expect(ask([row("x", "r2", "2031-03-08T03:00:00.000Z", "2031-03-10T03:00:00.000Z")])).toEqual(["x"]);
  });
  it("one starting a second after the end: not on the order at that time", () => {
    expect(ask([row("x", "r2", "2031-03-20T03:00:01.000Z", "2031-03-22T03:00:00.000Z")])).toEqual([]);
  });
  it("the swapped reservation itself is left out", () => {
    expect(ask([row("x", "out", "2031-03-01T03:00:00.000Z", "2031-03-20T03:00:00.000Z", "out")])).toEqual([]);
  });
  it("a hold of the order that has run out is left out, as unit_on_order() leaves it out", () => {
    expect(
      ask([row("x", "r2", "2031-03-12T03:00:00.000Z", "2031-03-14T03:00:00.000Z", "held", "2031-03-10T01:00:00.000Z")]),
    ).toEqual([]);
    expect(
      ask([row("x", "r2", "2031-03-12T03:00:00.000Z", "2031-03-14T03:00:00.000Z", "held", "2031-03-10T03:00:00.000Z")]),
    ).toEqual(["x"]);
  });
});

describe("blocksInTheWay: what unit_free_except() counts as busy", () => {
  const NOW = new Date("2031-03-10T02:00:00.000Z");
  it("a hold block whose hold has run out is not in the way; one still running is, and so is any other block", () => {
    expect(
      blocksInTheWay(
        [
          { unit_id: "a", kind: "hold", reservation: { state: "held", hold_expires_at: "2031-03-10T02:00:00.000Z" } },
          { unit_id: "b", kind: "hold", reservation: { state: "held", hold_expires_at: "2031-03-10T02:00:01.000Z" } },
          { unit_id: "c", kind: "allocation", reservation: { state: "reserved", hold_expires_at: null } },
          { unit_id: "d", kind: "downtime", reservation: null },
        ],
        NOW,
      ),
    ).toEqual(["b", "c", "d"]);
  });
});

describe("freeForSwap with the order's own units (issue 247)", () => {
  it("leaves out a unit on the order at a touching time", () => {
    expect(
      freeForSwap([{ id: "u1" }, { id: "u2" }, { id: "u3" }], { out: "u1", busy: [], overdue: [], twice: ["u2"] }).map(
        (u) => u.id,
      ),
    ).toEqual(["u3"]);
  });
});
