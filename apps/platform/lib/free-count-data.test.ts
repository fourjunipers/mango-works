import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const { rangeOf } = await import("./free-count-data");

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
