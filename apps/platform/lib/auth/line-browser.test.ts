import { afterEach, describe, expect, it, vi } from "vitest";
import { insideLine, signInChoices } from "./line-browser";

const LINE_ANDROID =
  "Mozilla/5.0 (Linux; Android 14; SM-A546E Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.71 Mobile Safari/537.36 Line/14.2.0/IAB";
const LINE_IPHONE =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.2.0";
const CHROME =
  "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";
const SAFARI =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";

describe("insideLine", () => {
  it.each([
    ["LINE on Android", LINE_ANDROID, true],
    ["LINE on an iPhone", LINE_IPHONE, true],
    ["Chrome", CHROME, false],
    ["Safari", SAFARI, false],
    ["another app whose name ends the same", `${CHROME} Online/3.1 Airline/2.0`, false],
    ["none", null, false],
    ["an empty one", "", false],
  ])("%s", (_, userAgent, inside) => {
    expect(insideLine(userAgent)).toBe(inside);
  });
});

describe("signInChoices", () => {
  afterEach(() => vi.unstubAllEnvs());
  const choices = (providers: string, userAgent: string | null) => {
    vi.stubEnv("NEXT_PUBLIC_AUTH_PROVIDERS", providers);
    return signInChoices(userAgent);
  };

  it("inside LINE: no Google, and the page says why", () => {
    for (const userAgent of [LINE_ANDROID, LINE_IPHONE])
      expect(choices("line,google", userAgent)).toEqual({ providers: ["line"], googleLeftOut: true });
  });

  it("Google not switched on: nothing to say", () => {
    expect(choices("line", LINE_ANDROID)).toEqual({ providers: ["line"], googleLeftOut: false });
    expect(choices("", LINE_ANDROID)).toEqual({ providers: [], googleLeftOut: false });
  });

  it("any other browser: as before", () => {
    for (const userAgent of [CHROME, SAFARI, null])
      expect(choices("line,google", userAgent)).toEqual({ providers: ["line", "google"], googleLeftOut: false });
  });
});
