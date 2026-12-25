import { describe, expect, it } from "vitest";
import { pretendMayRunHere, refusePretendOnRealSite } from "./site";

describe("the pretend provider never runs where the real one is meant", () => {
  it.each(["local", "test", "preview", "staging"])("runs in %s", (place) => {
    expect(pretendMayRunHere({ PAYMENTS_ENVIRONMENT: place })).toBe(true);
  });

  it.each([
    ["nothing set: a forgotten setting", {}],
    ["empty", { PAYMENTS_ENVIRONMENT: "" }],
    ["live", { PAYMENTS_ENVIRONMENT: "live" }],
    ["a word nobody knows", { PAYMENTS_ENVIRONMENT: "production" }],
    ["nearly right", { PAYMENTS_ENVIRONMENT: "Test " }],
    [
      "called staging, but its papers are real",
      { PAYMENTS_ENVIRONMENT: "staging", PAPERS_ENVIRONMENT: "live" },
    ],
    ...[
      '"rk_live_MadeUp"',
      "'sk_live_MadeUp'",
      "  rk_live_MadeUp",
      "Bearer rk_live_MadeUp",
      '{"key":"rk_live_MadeUp"}',
    ].map((value) => [
      `a real key written as ${value}`,
      { PAYMENTS_ENVIRONMENT: "staging", ANY_NAME: value },
    ]),
    ...["sk", "rk", "pk"].map((kind) => [
      `called staging, but a real ${kind} key lies there`,
      { PAYMENTS_ENVIRONMENT: "staging", ANY_NAME: `${kind}_live_MadeUp` },
    ]),
  ] as [string, Record<string, string>][])("not: %s", (_, env) => {
    expect(pretendMayRunHere(env)).toBe(false);
    expect(() => refusePretendOnRealSite(env)).toThrow(
      expect.objectContaining({ code: "pretend_not_here" }),
    );
  });

  it("a test key is no reason to refuse", () => {
    expect(
      pretendMayRunHere({
        PAYMENTS_ENVIRONMENT: "staging",
        ANY_NAME: "rk_test_MadeUp",
      }),
    ).toBe(true);
  });

  it("the refusal shows no setting's value", () => {
    const key = "rk_live_MadeUp";
    try {
      refusePretendOnRealSite({ PAYMENTS_ENVIRONMENT: "staging", K: key });
      expect.unreachable();
    } catch (error) {
      expect(String(error)).not.toContain(key);
    }
  });
});
