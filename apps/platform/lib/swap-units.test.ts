/**
 * The swap picker's rules for "free" (issue 126): the same as
 * swap_rental_unit()'s (20261213000100, unit_free_except()): the new bike's
 * block runs from the swap to the old reservation's block end, its own
 * after-buffer included, half-open; and a unit still out on an overdue
 * rental is never free.
 */
import { describe, expect, it } from "vitest";
import { freeForSwap, rangeUpper, swapWindow } from "./swap-units";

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
