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

import { customerLocales, localePath, type CustomerLocale } from "../../../i18n/config";
import de from "../../../messages/de.json";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import fr from "../../../messages/fr.json";
import it_ from "../../../messages/it.json";
import ja from "../../../messages/ja.json";
import ko from "../../../messages/ko.json";
import ru from "../../../messages/ru.json";
import th from "../../../messages/th.json";
import zh from "../../../messages/zh.json";

const messages: Record<CustomerLocale, { Login: { errorSignin: string } }> = {
  en, th, zh, ru, de, fr, es, it: it_, ja, ko,
};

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
  session.error = null;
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

});

/**
 * The session read fails (the database, the network, a timeout: anything
 * getFreshSessionUser() throws): 503 with "Sign-in didn't complete" in the
 * visitor's language (next's locale prefix; English on the dashboards),
 * never "signed out". No redirect, no cookie set or cleared, no
 * mw-refreshed marker, so nothing is given and nothing loops.
 */
describe("/auth/refresh: the session read fails", () => {
  afterEach(() => vi.restoreAllMocks());

  async function failed(next: string) {
    session.fail = true;
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const url = new URL("/auth/refresh", ORIGIN);
    url.searchParams.set("next", next);
    const answer = await GET(new NextRequest(url));
    return { answer, body: await answer.text(), errors };
  }

  it("503, no Location, no Set-Cookie, never cached, the message shown", async () => {
    const { answer, body } = await failed("/account");
    expect(answer.status).toBe(503);
    expect(answer.headers.get("location")).toBeNull();
    expect(answer.headers.getSetCookie()).toEqual([]);
    expect(answer.headers.get("set-cookie")).toBeNull();
    expect(answer.headers.get("cache-control")).toBe("no-store");
    expect(answer.headers.get("content-type")).toMatch(/^text\/html/);
    expect(body).toContain(messages.en.Login.errorSignin);
    expect(body).toContain('lang="en"');
  });

  it("no mw-refreshed marker, even on an https site", async () => {
    vi.stubEnv("MW_SITE_URL", "https://www.example.test");
    try {
      const { answer } = await failed("/account");
      expect(answer.cookies.getAll()).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it.each(customerLocales)("a customer page in %s: that language", async (locale) => {
    const { body } = await failed(localePath(locale, "/account"));
    expect(body).toContain(messages[locale].Login.errorSignin);
    expect(body).toContain(`lang="${locale}"`);
  });

  it("the dashboards, and a refused next: English", async () => {
    for (const next of ["/admin/ranking", "/vendor/bookings", "//evil.example/th/x"]) {
      const { body } = await failed(next);
      expect(body, next).toContain(messages.en.Login.errorSignin);
      expect(body, next).toContain('lang="en"');
    }
  });

  it("logged with a checked code only, never the message", async () => {
    session.error = Object.assign(new Error("password=hunter2 token=abc"), {
      code: "ECONNREFUSED",
    });
    let r = await failed("/account");
    expect(r.errors).toHaveBeenCalledTimes(1);
    let logged = r.errors.mock.calls[0]!.join(" ");
    expect(logged).toContain("ECONNREFUSED");
    expect(logged).not.toContain("hunter2");
    expect(logged).not.toContain("abc");
    expect(r.errors.mock.calls[0]!.every((a) => typeof a === "string")).toBe(true);
    r.errors.mockRestore();

    session.error = Object.assign(new Error("x"), { code: "token=abc; x" });
    r = await failed("/account");
    logged = r.errors.mock.calls[0]!.join(" ");
    expect(logged).toContain("unknown");
    expect(logged).not.toContain("abc");
  });

  it("the page is the same whatever next is: next is not echoed", async () => {
    const { body } = await failed("/<script>alert(1)</script>");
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
