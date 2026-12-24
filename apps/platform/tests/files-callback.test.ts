/**
 * The return from Google (/api/storage/google/callback) and a browser that
 * is signed out, or whose session cookie needs a refresh (the review of 24
 * Dec 2026, point 4).
 *
 * Google sends the browser back with `code` and `state` in the address. The
 * proxy used to send a signed-out browser to /login?next=<that address>, and
 * one whose cookie needs a refresh to /auth/refresh?next=<that address>: the
 * code and the state then stood in an address of ours, in the browser's
 * history and in whatever logs addresses. Now the proxy lets this one path
 * through untouched, and the route answers a signed-out browser itself: the
 * one-time cookie goes, and the browser is sent to /login with nothing
 * after it. Nothing is asked of the database or of Google.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({
  signedIn: false,
  refresh: false,
  user: null as { id: string; email: string } | null,
  finished: 0,
  checks: 0,
  /** What mustSignInAgain() answers. */
  again: false as boolean | "unavailable",
  jar: new Map<string, string>(),
  /** What finishConnection() answers. */
  outcome: { ok: true, tenantId: "t", slug: "shop" } as object,
  memberships: [] as { role: string; tenant: { slug: string } }[],
}));

vi.mock("server-only", () => ({}));
vi.mock("@mango/db/auth/proxy", async () => {
  const { NextResponse } = await import("next/server");
  return {
    refreshSession: async (request: NextRequest) => ({
      response: NextResponse.next(),
      signedIn: session.signedIn,
      refresh: session.refresh
        ? NextResponse.redirect(
            new URL(`/auth/refresh?next=${encodeURIComponent(request.nextUrl.pathname + request.nextUrl.search)}`, request.url),
          )
        : null,
    }),
  };
});
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (session.jar.has(name) ? { name, value: session.jar.get(name)! } : undefined) }),
}));
vi.mock("@/lib/session", () => ({ getUser: async () => session.user, getMemberships: async () => session.memberships }));
vi.mock("@/lib/fresh-session", () => ({ mustSignInAgain: async () => session.again }));
vi.mock("@/lib/files/requests", () => ({
  notHere: () => new Response(null, { status: 404 }),
  memberDb: async () => ({}),
  serverDb: () => ({}),
  isSlug: (value: unknown) => typeof value === "string" && /^[a-z0-9-]{1,80}$/.test(value),
}));
vi.mock("@/lib/files/config", () => ({
  CALLBACK_PATH: "/api/storage/google/callback",
  filesConfig: () => ({ siteUrl: "https://site.test" }),
}));
vi.mock("@/lib/files/connect", () => ({
  CONNECT_COOKIE: "mw-files-connect",
  CONNECT_SHOP_COOKIE: "mw-files-shop",
  finishConnection: async () => {
    session.finished += 1;
    return session.outcome;
  },
}));
vi.mock("@/lib/files/work", () => ({
  runDriveChecks: async () => {
    session.checks += 1;
    return {};
  },
}));

const { proxy } = await import("../proxy");
const { GET } = await import("../app/api/storage/google/callback/route");

const CODE = "4/0AbCdEf-made-up-code";
const STATE = "made-up-state-0123456789012345678901234567890";
const BACK = `/api/storage/google/callback?state=${STATE}&code=${encodeURIComponent(CODE)}&scope=x`;
const at = (path: string) => new NextRequest(new URL(path, "https://site.test"));

beforeEach(() => {
  Object.assign(session, { signedIn: false, refresh: false, user: null, finished: 0, checks: 0, again: false, memberships: [] });
  session.outcome = { ok: true, tenantId: "t", slug: "shop" };
  session.jar = new Map([["mw-files-connect", "binder"]]);
});

describe("the proxy and the return from Google", () => {
  it("signed out: passes through; no redirect, and so no code or state in an address of ours", async () => {
    const res = await proxy(at(BACK));
    expect(res.status).toBeLessThan(300);
    expect(res.headers.get("location")).toBeNull();
  });

  it("a session cookie that needs a refresh: passes through as well, never by way of /auth/refresh?next=", async () => {
    session.signedIn = true;
    session.refresh = true;
    const res = await proxy(at(BACK));
    expect(res.status).toBeLessThan(300);
    expect(res.headers.get("location")).toBeNull();
  });

  it("only that one path: its neighbours still go to sign in (the mock works)", async () => {
    for (const path of ["/api/storage/google", "/api/storage/google/callbacks?code=x", "/api/storage/connect", "/shop/orders"]) {
      const res = await proxy(at(path));
      expect(res.status, path).toBeGreaterThanOrEqual(300);
      expect(res.headers.get("location"), path).toMatch(/\/login/);
    }
  });
});

describe("the route, for a browser that is signed out", () => {
  it("the one-time cookie goes and the browser is sent to /login with nothing after it; the database and Google are not asked", async () => {
    const res = await GET(new Request(`https://site.test${BACK}`));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://site.test/login");
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.getSetCookie()).toEqual([
      "mw-files-connect=; Path=/api/storage/google/callback; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax; Secure",
      "mw-files-shop=; Path=/api/storage/google/callback; Max-Age=0; Expires=Thu, 01 Jan 1970 00:00:00 GMT; HttpOnly; SameSite=Lax; Secure",
    ]);
    expect(session.finished).toBe(0);
    expect(session.checks).toBe(0);
    const all = [...res.headers.entries()].flat().join(" ") + (await res.text());
    for (const secret of [CODE, encodeURIComponent(CODE), STATE, "code=", "state=", "next="]) expect(all).not.toContain(secret);
  });

  it("signed in: the connection is finished as before, and the address it answers with carries one word", async () => {
    session.user = { id: "u", email: "owner@shop.test" };
    const res = await GET(new Request(`https://site.test${BACK}`));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://site.test/shop/settings/files?files=connected");
    expect(session.finished).toBe(1);
  });
});

describe("the route asks for a fresh sign-in, as the start does (the review of files-11, point 5)", () => {
  it.each([
    [true, "sign_in_again"],
    ["unavailable", "try_again"],
  ] as const)("no fresh session (%s): Google and the database are not asked, the cookies go, and the page says why", async (again, word) => {
    session.user = { id: "u", email: "owner@shop.test" };
    session.again = again;
    session.jar.set("mw-files-shop", "shop");
    session.memberships = [{ role: "owner", tenant: { slug: "shop" } }];
    const res = await GET(new Request(`https://site.test${BACK}`));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe(`https://site.test/shop/settings/files?files=${word}`);
    expect(res.headers.getSetCookie()).toHaveLength(2);
    expect([session.finished, session.checks]).toEqual([0, 0]);
  });
});

describe("the route, when the connection was not made (part 3)", () => {
  const back = async () => {
    session.user = { id: "u", email: "owner@shop.test" };
    session.outcome = { ok: false, reason: "other_account", accountEmail: "first@drive.test" };
    const res = await GET(new Request(`https://site.test${BACK}`));
    expect(res.status).toBe(303);
    expect(res.headers.getSetCookie().map((c) => c.split(";")[0])).toEqual(["mw-files-connect=", "mw-files-shop="]);
    return res.headers.get("location");
  };

  it("the outcome is shown on the Settings page of the shop Connect was pressed in, as one word and nothing else", async () => {
    session.jar.set("mw-files-shop", "shop");
    session.memberships = [{ role: "owner", tenant: { slug: "shop" } }];
    expect(await back()).toBe("https://site.test/shop/settings/files?files=other_account");
  });

  it("the shop's name in the cookie is believed only for a shop this person owns", async () => {
    session.jar.set("mw-files-shop", "shop");
    expect(await back()).toBe("https://site.test/?files=other_account");
    session.memberships = [{ role: "manager", tenant: { slug: "shop" } }, { role: "owner", tenant: { slug: "mine" } }];
    expect(await back()).toBe("https://site.test/?files=other_account");
  });

  it("a cookie that is no shop's name leads nowhere but our start page", async () => {
    session.memberships = [{ role: "owner", tenant: { slug: "shop" } }];
    for (const value of ["//evil.example", "shop/../../x", "https://evil.example", "", "SHOP", "shop?x=1"]) {
      session.jar.set("mw-files-shop", value);
      expect(await back(), value).toBe("https://site.test/?files=other_account");
    }
    session.jar.delete("mw-files-shop");
    expect(await back()).toBe("https://site.test/?files=other_account");
  });
});
