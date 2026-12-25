/**
 * Neon step 5.8: /auth/refresh, on Node. The proxy (on the Edge, cookies
 * only) sends a page navigation here when the session cookie is there but
 * the cookie cache is missing, run out or doesn't check. This reads the
 * session from the database (getFreshSessionUser, which sets the new cache
 * cookie) and sends the browser on to `next`, a same-origin path only.
 * Signed out: to /login, never back to `next`, so there is no loop.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "../../../messages/en.json";
import th from "../../../messages/th.json";

const session = vi.hoisted(() => ({
  user: null as null | { id: string; email: string | null },
  fail: false,
  error: null as unknown,
  calls: 0,
}));

vi.mock("@mango/db/auth/server", () => ({
  getFreshSessionUser: async () => {
    session.calls++;
    if (session.fail) throw session.error ?? new Error("database down");
    return session.user;
  },
}));

const { GET } = await import("./route");

const ORIGIN = "http://localhost:3000";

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
  session.error = null;
  session.calls = 0;
});

describe("/auth/refresh", () => {
  it("signed in: the session is read fresh, then on to next", async () => {
    const { location } = await refresh("/bsr/orders?x=1#top");
    expect(session.calls).toBe(1);
    expect(location.pathname + location.search + location.hash).toBe("/bsr/orders?x=1#top");
  });

  it("allowed next values", async () => {
    for (const [next, to] of [
      ["/", "/"],
      ["/bsr", "/bsr"],
      ["/bsr/orders?status=open&x=1", "/bsr/orders?status=open&x=1"],
      ["/bsr/a/../orders", "/bsr/orders"],
      ["/caf%C3%A9", "/caf%C3%A9"],
    ]) {
      const { location } = await refresh(next);
      expect(location.pathname + location.search, next).toBe(to);
    }
  });

  it.each([
    ["missing", null],
    ["empty", ""],
    ["relative", "bsr/orders"],
    ["two slashes", "//evil.example/x"],
    ["slash, backslash", "/\\evil.example/x"],
    ["backslash, slash", "\\/evil.example"],
    ["two backslashes", "\\\\evil.example"],
    ["a scheme", "https://evil.example/x"],
    ["a script scheme", "javascript:alert(1)"],
    ["a scheme without slashes", "http:evil.example"],
    ["a backslash inside", "/bsr\\orders"],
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
    const { location } = await refresh("/bsr/orders?x=1");
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("next")).toBe("/bsr/orders?x=1");
  });

  it("signed out with a refused next: /login, and next is not carried", async () => {
    session.user = null;
    for (const next of ["//evil.example", "https://evil.example", "/\\evil"]) {
      const { location } = await refresh(next);
      expect(location.pathname).toBe("/login");
      expect(location.searchParams.get("next")).toBeNull();
    }
  });

  it("signed out, next is the start page: /login with no next (as the proxy sends it)", async () => {
    session.user = null;
    const { location } = await refresh("/");
    expect(location.pathname + location.search).toBe("/login");
  });

});

/**
 * The session read fails (the database, the network, a timeout: anything
 * getFreshSessionUser() throws): 503 with "Sign-in didn't finish" in the
 * staff language, never "signed out". No redirect, no cookie set or cleared,
 * no mw-refreshed marker, so nothing is given and nothing loops: the next
 * try is the visitor's own.
 */
describe("/auth/refresh: the session read fails", () => {
  afterEach(() => vi.restoreAllMocks());

  async function failed(next: string, headers: Record<string, string> = {}) {
    session.fail = true;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const url = new URL("/auth/refresh", ORIGIN);
    url.searchParams.set("next", next);
    const answer = await GET(new NextRequest(url, { headers }));
    return { answer, body: await answer.text(), errors };
  }

  it("503, no Location, no Set-Cookie, never cached, the message shown", async () => {
    const { answer, body } = await failed("/bsr/orders");
    expect(answer.status).toBe(503);
    expect(answer.headers.get("location")).toBeNull();
    expect(answer.headers.getSetCookie()).toEqual([]);
    expect(answer.headers.get("set-cookie")).toBeNull();
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(answer.headers.get("content-type")).toMatch(/^text\/html/);
    expect(body).toContain(en.Login.errorSignin);
    expect(body).toContain('lang="en"');
  });

  it("no mw-refreshed marker, even on an https site", async () => {
    vi.stubEnv("MW_SITE_URL", "https://www.example.test");
    try {
      const { answer } = await failed("/bsr");
      expect(answer.cookies.getAll()).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("in the staff language: the mw_locale cookie, else Accept-Language", async () => {
    let r = await failed("/bsr", { cookie: "mw_locale=th" });
    expect(r.body).toContain(th.Login.errorSignin);
    expect(r.body).toContain('lang="th"');
    r = await failed("/bsr", { "accept-language": "th-TH,th;q=0.9,en;q=0.5" });
    expect(r.body).toContain(th.Login.errorSignin);
    r = await failed("/bsr", { "accept-language": "de-DE" });
    expect(r.body).toContain(en.Login.errorSignin);
  });

  it("logged with a checked code only, never the message", async () => {
    session.error = Object.assign(new Error("password=hunter2 token=abc"), {
      code: "ECONNREFUSED",
    });
    let r = await failed("/bsr");
    expect(r.errors).toHaveBeenCalledTimes(1);
    let logged = r.errors.mock.calls[0]!.join(" ");
    expect(logged).toContain("ECONNREFUSED");
    expect(logged).not.toContain("hunter2");
    expect(logged).not.toContain("abc");
    expect(r.errors.mock.calls[0]!.every((a) => typeof a === "string")).toBe(true);
    r.errors.mockRestore();

    // A code that isn't a plain identifier is not logged as it came.
    session.error = Object.assign(new Error("x"), { code: "token=abc; x" });
    r = await failed("/bsr");
    logged = r.errors.mock.calls[0]!.join(" ");
    expect(logged).toContain("unknown");
    expect(logged).not.toContain("abc");
  });

  it("the page is the same whatever next is: next is not echoed", async () => {
    const { body } = await failed("/bsr/<script>alert(1)</script>");
    expect(body).not.toContain("<script>");
    expect(body).not.toContain("alert(1)");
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

/**
 * The loop case, in unit form: the app's own proxy, this route, then the
 * proxy again with the route's cookies. With no MW_BETTER_AUTH_SECRET on the
 * Edge the proxy can never check a cache, so without the marker every page
 * would loop proxy -> /auth/refresh -> page.
 */
describe("the loop case: no secret on the Edge", () => {
  afterEach(() => vi.unstubAllEnvs());

  // Its own limit: it loads the app's whole proxy.
  it("proxy -> /auth/refresh (signed in) -> proxy with the route's cookies passes on the second visit", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
    vi.stubEnv("MW_SITE_URL", ORIGIN);
    vi.stubEnv("MW_BETTER_AUTH_SECRET", "");
    const { proxy } = await import("../../../proxy");
    const session = "mw-platform.session_token=SessTok3nForTheLoopTest0001.c2ln";
    const page = (cookie: string) =>
      new NextRequest(`${ORIGIN}/bsr/orders`, {
        headers: { cookie, "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" },
      });

    const first = await proxy(page(session));
    expect(first.status).toBe(307);
    const hop = new URL(first.headers.get("location")!);
    expect(hop.pathname).toBe("/auth/refresh");

    const answer = await GET(new NextRequest(hop, { headers: { cookie: session } }));
    expect(new URL(answer.headers.get("location")!).pathname).toBe("/bsr/orders");
    const set = answer.cookies.getAll().map((c) => `${c.name}=${c.value}`);
    expect(set).toContain("mw-refreshed=1");

    const second = await proxy(page([session, ...set].join("; ")));
    expect(second.headers.get("location")).toBeNull();
    expect(second.headers.get("x-middleware-next")).toBe("1");
  }, 30_000);
});
