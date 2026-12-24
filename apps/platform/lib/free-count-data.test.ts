import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { putBack, rangeOf } = await import("./free-count-data");

describe("rangeOf(): a tstzrange as the API sends it", () => {
  it("both ends", () =>
    expect(rangeOf('["2026-12-20 03:00:00+00","2026-12-24 03:00:00+00")')).toEqual([
      "2026-12-20T03:00:00.000Z",
      "2026-12-24T03:00:00.000Z",
    ]));
  it("another offset, with minutes", () =>
    expect(rangeOf('["2026-12-20 08:30:00.5+05:30",)')).toEqual(["2026-12-20T03:00:00.500Z", null]));
  it("no end: until someone ends it", () =>
    expect(rangeOf('["2026-12-20 03:00:00+00",)')).toEqual(["2026-12-20T03:00:00.000Z", null]));
  it("anything else is no range", () => expect(rangeOf(null)).toEqual([null, null]));
});

describe("putBack(): what an order saved short waits for is not in its own way", () => {
  const ask = { productId: "p", pickupAt: "2026-12-20T03:00:00Z", returnAt: "2026-12-22T03:00:00Z" };
  const own = (over = {}) => ({ ...ask, quantity: 1, unitId: null, ...over });
  const row = (free: number, shortage_demand: number) => ({
    free,
    shortage_demand,
    available: Math.max(free - shortage_demand, 0),
  });
  it("one came free, only this order waits: one", () => expect(putBack(ask, row(1, 1), [own()])).toBe(1));
  it("another order waits too: none left", () => expect(putBack(ask, row(1, 2), [own()])).toBe(0));
  it("none free: none", () => expect(putBack(ask, row(0, 1), [own()])).toBe(0));
  it("another model's, or other dates: not put back", () => {
    expect(putBack(ask, row(1, 1), [own({ productId: "q" })])).toBe(0);
    expect(putBack(ask, row(1, 1), [own({ pickupAt: ask.returnAt, returnAt: "2026-12-25T03:00:00Z" })])).toBe(0);
  });
  it("a service: nothing to count", () =>
    expect(putBack(ask, { available: null, free: null, shortage_demand: 0 }, [])).toBeNull());
});
