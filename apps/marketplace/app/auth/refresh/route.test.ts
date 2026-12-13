/**
 * Neon step 5.8: /auth/refresh, on Node. The proxy (on the Edge, cookies
 * only) sends a page navigation here when the session cookie is there but
 * the cookie cache is missing, run out or doesn't check. This reads the
 * session from the database (getFreshSessionUser, which sets the new cache
 * cookie) and sends the browser on to `next`, a same-origin path only.
 * Signed out: to the sign-in page of next's language, never back to
 * `next`, so there is no loop.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({
  user: null as null | { id: string; email: string | null },
  fail: false,
  calls: 0,
}));

vi.mock("@mango/db/auth/server", () => ({
  getFreshSessionUser: async () => {
    session.calls++;
    if (session.fail) throw new Error("database down");
    return session.user;
  },
}));

const { GET } = await import("./route");

const ORIGIN = "http://localhost:3001";

async function refresh(next: string | null) {
  const url = new URL("/auth/refresh", ORIGIN);
  if (next !== null) url.searchParams.set("next", next);
  const answer = await GET(new NextRequest(url));
  expect(answer.headers.get("cache-control")).toBe("no-store");
  const location = new URL(answer.headers.get("location")!);
  expect(location.origin).toBe(ORIGIN);
  return { status: answer.status, location };
}

beforeEach(() => {
  session.user = { id: "u-1", email: "a@example.test" };
  session.fail = false;
  session.calls = 0;
});

describe("/auth/refresh", () => {
  it("signed in: the session is read fresh, then on to next", async () => {
    const { location } = await refresh("/account?tab=1#top");
    expect(session.calls).toBe(1);
    expect(location.pathname + location.search + location.hash).toBe("/account?tab=1#top");
  });

  it("allowed next values", async () => {
    for (const [next, to] of [
      ["/", "/"],
      ["/account", "/account"],
      ["/th/account", "/th/account"],
      ["/vendor/bookings?x=1", "/vendor/bookings?x=1"],
      ["/a/../account", "/account"],
    ]) {
      const { location } = await refresh(next);
      expect(location.pathname + location.search, next).toBe(to);
    }
  });

  it.each([
    ["missing", null],
    ["empty", ""],
    ["relative", "account"],
    ["two slashes", "//evil.example/x"],
    ["slash, backslash", "/\\evil.example/x"],
    ["backslash, slash", "\\/evil.example"],
    ["two backslashes", "\\\\evil.example"],
    ["a scheme", "https://evil.example/x"],
    ["a script scheme", "javascript:alert(1)"],
    ["a scheme without slashes", "http:evil.example"],
    ["a backslash inside", "/account\\x"],
    ["a tab", "/\t/evil.example"],
    ["a line feed", "/\n/evil.example"],
    ["a carriage return", "/x\r"],
    ["a NUL", "/x\u0000"],
    ["DEL", "/x\u007f"],
    ["white space then two slashes", " //evil.example"],
    ["dot segments to two slashes", "/.//evil.example/"],
    ["dot-dot to two slashes", "/x/..//evil.example/"],
  ])("refuses next %s: sent to /", async (_, next) => {
    const { location } = await refresh(next);
    expect(location.pathname + location.search).toBe("/");
  });

  it("signed out: to /login with next kept (checked), never back to next", async () => {
    session.user = null;
    const { location } = await refresh("/account?tab=1");
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("next")).toBe("/account?tab=1");
  });

  it("signed out on a Thai page: the Thai sign-in page", async () => {
    session.user = null;
    const { location } = await refresh("/th/account");
    expect(location.pathname).toBe("/th/login");
    expect(location.searchParams.get("next")).toBe("/th/account");
  });

  it("signed out on a dashboard: /login", async () => {
    session.user = null;
    const { location } = await refresh("/admin/ranking");
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("next")).toBe("/admin/ranking");
  });

  it("signed out with a refused next: /login, and next is not carried", async () => {
    session.user = null;
    for (const next of ["//evil.example", "https://evil.example", "/\\evil"]) {
      const { location } = await refresh(next);
      expect(location.pathname).toBe("/login");
      expect(location.searchParams.get("next")).toBeNull();
    }
  });

  it("the session read fails: treated as signed out, to /login", async () => {
    session.fail = true;
    const { location } = await refresh("/account");
    expect(location.pathname).toBe("/login");
  });
});

/**
 * The refresh hop is bounded (coordinator's fix to PR 194): with a session
 * found, the route sets mw-refreshed for 30 seconds, so a proxy that can
 * never check the cache Node sets lets the page through on the next visit
 * instead of sending it here again until the browser gives up.
 */
describe("/auth/refresh: the mw-refreshed marker", () => {
  afterEach(() => vi.unstubAllEnvs());

  async function markerOf(next = "/x") {
    const url = new URL("/auth/refresh", ORIGIN);
    url.searchParams.set("next", next);
    const answer = await GET(new NextRequest(url));
    const set = answer.headers.getSetCookie().filter((c) => c.startsWith("mw-refreshed="));
    expect(set.length).toBeLessThanOrEqual(1);
    if (!set[0]) return null;
    const [pair, ...rest] = set[0].split(";").map((s) => s.trim());
    const attributes = new Map(
      rest.map((a) => {
        const [k, v = ""] = a.split("=");
        return [k!.toLowerCase(), v] as const;
      }),
    );
    return { pair, attributes };
  }

  it("signed in on an http site: mw-refreshed=1, Max-Age 30, Path /, HttpOnly, SameSite Lax, not Secure", async () => {
    vi.stubEnv("MW_SITE_URL", ORIGIN);
    const marker = await markerOf();
    expect(marker?.pair).toBe("mw-refreshed=1");
    expect(marker!.attributes.get("max-age")).toBe("30");
    expect(marker!.attributes.get("path")).toBe("/");
    expect(marker!.attributes.has("httponly")).toBe(true);
    expect(marker!.attributes.get("samesite")?.toLowerCase()).toBe("lax");
    expect(marker!.attributes.has("secure")).toBe(false);
  });

  it("signed in on an https MW_SITE_URL: Secure as well", async () => {
    vi.stubEnv("MW_SITE_URL", "https://www.example.test");
    const marker = await markerOf();
    expect(marker?.pair).toBe("mw-refreshed=1");
    expect(marker!.attributes.has("secure")).toBe(true);
    expect(marker!.attributes.get("max-age")).toBe("30");
  });

  it("signed out, or the session read fails: no marker", async () => {
    vi.stubEnv("MW_SITE_URL", ORIGIN);
    session.user = null;
    expect(await markerOf()).toBeNull();
    session.user = { id: "u-1", email: "a@example.test" };
    session.fail = true;
    expect(await markerOf()).toBeNull();
  });
});
