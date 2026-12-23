import { describe, expect, it } from "vitest";
import { papersAreLive, sampleRouteIsOn } from "./live";

describe("TEST across every paper outside live", () => {
  it("only the exact word switches it off", () => {
    expect(papersAreLive({ PAPERS_ENVIRONMENT: "live" })).toBe(true);
    for (const value of [
      undefined,
      "",
      "LIVE",
      "true",
      "on",
      "production",
      "staging",
      " live ",
    ])
      expect(papersAreLive({ PAPERS_ENVIRONMENT: value })).toBe(false);
  });
  it("the sample route is off unless asked for, and always off on live", () => {
    expect(sampleRouteIsOn({})).toBe(false);
    expect(sampleRouteIsOn({ PAPERS_SAMPLE_ROUTE: "on" })).toBe(true);
    expect(
      sampleRouteIsOn({
        PAPERS_SAMPLE_ROUTE: "on",
        PAPERS_ENVIRONMENT: "live",
      }),
    ).toBe(false);
  });
});
