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
  it("the sample route needs both: asked for, and an environment that says by name that it is not live", () => {
    const on = (PAPERS_ENVIRONMENT?: string, PAPERS_SAMPLE_ROUTE = "on") =>
      sampleRouteIsOn({ PAPERS_SAMPLE_ROUTE, PAPERS_ENVIRONMENT });
    for (const name of ["local", "test", "preview", "staging"]) {
      expect(on(name), name).toBe(true);
      expect(on(name, ""), name).toBe(false);
    }
    for (const name of [
      undefined,
      "",
      " ",
      "live",
      "LIVE",
      " live ",
      "production",
      "Staging",
      "not live",
    ])
      expect(on(name), String(name)).toBe(false);
  });
});
