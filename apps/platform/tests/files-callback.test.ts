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
  jar: new Map<string, string>(),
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
vi.mock("@/lib/session", () => ({ getUser: async () => session.user, getMemberships: async () => [] }));
vi.mock("@/lib/files/requests", () => ({
  notHere: () => new Response(null, { status: 404 }),
  memberDb: async () => ({}),
  serverDb: () => ({}),
}));
vi.mock("@/lib/files/config", () => ({
  CALLBACK_PATH: "/api/storage/google/callback",
  filesConfig: () => ({ siteUrl: "https://site.test" }),
}));
vi.mock("@/lib/files/connect", () => ({
  CONNECT_COOKIE: "mw-files-connect",
  finishConnection: async () => {
    session.finished += 1;
    return { ok: true, tenantId: "t", slug: "shop" };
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
  Object.assign(session, { signedIn: false, refresh: false, user: null, finished: 0, checks: 0 });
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
    expect(res.headers.get("set-cookie")).toMatch(/^mw-files-connect=; Path=\/api\/storage\/google\/callback; Max-Age=0; HttpOnly; SameSite=Lax/);
    expect(session.finished).toBe(0);
    expect(session.checks).toBe(0);
    const all = [...res.headers.entries()].flat().join(" ") + (await res.text());
    for (const secret of [CODE, encodeURIComponent(CODE), STATE, "code=", "state=", "next="]) expect(all).not.toContain(secret);
  });

  it("signed in: the connection is finished as before, and the address it answers with carries one word", async () => {
    session.user = { id: "u", email: "owner@shop.test" };
    const res = await GET(new Request(`https://site.test${BACK}`));
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("https://site.test/shop?files=connected");
    expect(session.finished).toBe(1);
  });
});
