/**
 * The app's instance, built on first use with the switch on (registry.ts).
 * No database: a pg Pool connects only when it is first asked something.
 *
 * Step 4.4's carried fixes from 4.3:
 *   a. Both pools carry an "error" listener, so an idle connection that Neon
 *      drops (a pool emits "error" for it) is logged, never thrown: with no
 *      listener, Node ends the process.
 *   c. The app's address is MW_SITE_URL, read and checked only when the
 *      instance is built (the switch on): missing or malformed throws then;
 *      with the switch off it is never read, so a bad value breaks nothing.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

const { configureSignIn } = await import("./brand-registry");
const registry = await import("./registry");

const brand = {
  appName: "Registry test",
  cookiePrefix: "mw-registry-test",
  from: "Test <sign-in@example.test>",
  emails: {
    verifyAddress: () => ({ subject: "s", text: "t", html: "h" }),
    signInLink: () => ({ subject: "s", text: "t", html: "h" }),
  },
};

const env = (over: Record<string, string | undefined> = {}) =>
  ({
    MW_BETTER_AUTH_SECRET: "x".repeat(40),
    MW_BETTER_AUTH_DATABASE_URL: "postgresql://nobody:nothing@127.0.0.1:9/none",
    MW_SITE_URL: "https://moto.example.test",
    MW_SIGN_IN_EMAIL: "capture",
    ...over,
  }) as NodeJS.ProcessEnv;

beforeEach(() => {
  registry.resetSignInForTests();
  configureSignIn(brand);
});

afterEach(async () => {
  await registry.endSignInPoolsForTests();
  vi.restoreAllMocks();
});

describe("the pools (fix a)", () => {
  it("both carry an error listener: an idle connection dropped by the server is logged with its code, not thrown", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    registry.betterAuthInstance(env());
    const pools = registry.signInPools();
    expect(pools).not.toBeNull();
    for (const pool of [pools!.pool, pools!.checkPool]) {
      expect(pool.listenerCount("error")).toBeGreaterThan(0);
      const dropped = Object.assign(new Error("terminating connection due to administrator command"), {
        code: "57P01",
      });
      expect(() => pool.emit("error", dropped)).not.toThrow();
    }
    expect(log).toHaveBeenCalledTimes(2);
    expect(String(log.mock.calls[0])).toContain("57P01");
  });
});

describe("the app's address, MW_SITE_URL (fix c)", () => {
  it("is the instance's baseURL and its one trusted origin", () => {
    const auth = registry.betterAuthInstance(env({ MW_SITE_URL: "https://moto.example.test/" }));
    expect(auth.options.baseURL).toBe("https://moto.example.test");
    expect(auth.options.trustedOrigins).toEqual(["https://moto.example.test"]);
  });

  it.each([
    ["missing", undefined],
    ["empty", ""],
    ["not an address", "moto.example.test"],
    ["another scheme", "ftp://moto.example.test"],
    ["with a path", "https://moto.example.test/app"],
    ["with a query", "https://moto.example.test/?x=1"],
  ])("refused when %s, as the instance is built", (_, value) => {
    expect(() => registry.betterAuthInstance(env({ MW_SITE_URL: value }))).toThrow(/MW_SITE_URL/);
  });

  it("not read when the brand is registered (the switch off never builds the instance)", () => {
    registry.resetSignInForTests();
    vi.stubEnv("MW_SITE_URL", "::not an address::");
    expect(() => configureSignIn(brand)).not.toThrow();
    vi.unstubAllEnvs();
  });
});
