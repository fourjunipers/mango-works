/**
 * Signing out as the server does it: the real proxy, then the real route
 * with the cookies the proxy handed on, both on the real Supabase client
 * (only the network is faked). The proxy passes /auth/signout straight
 * through, so the route is the one that asks Auth, and its answer is what
 * the person is told.
 */
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Written = { name: string; value: string; options: { maxAge?: number } };
const web = vi.hoisted(() => ({
  sent: new Map<string, string>(),
  written: [] as Written[],
}));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => {
    const now = new Map(web.sent);
    for (const { name, value } of web.written) now.set(name, value);
    return {
      getAll: () => [...now].map(([name, value]) => ({ name, value })),
      set: (name: string, value: string, options: Written["options"]) =>
        web.written.push({ name, value, options }),
    };
  },
}));

const { proxy } = await import("../proxy");
const { POST } = await import("../app/auth/signout/route");

const KEY = "sb-projectref-auth-token";
const fetchMock = vi.fn<typeof fetch>();
let errors: ReturnType<typeof vi.spyOn>;

const part = (o: object) =>
  Buffer.from(JSON.stringify(o)).toString("base64url");

function session(name: string, seconds: number) {
  const exp = Math.floor(Date.now() / 1000) + seconds;
  return {
    access_token: `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: "u1", exp })}.${part({ name })}`,
    refresh_token: `refresh-${name}`,
    token_type: "bearer",
    expires_in: seconds,
    expires_at: exp,
    user: { id: "u1", email: "someone@example.test" },
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "x-supabase-api-version": "2024-01-01",
    },
  });

/** Supabase Auth: `renew` answers a token renewal; a sign-out succeeds. */
function auth(renew: () => Response) {
  fetchMock.mockImplementation(async (url) => {
    const { pathname } = new URL(String(url));
    if (pathname === "/auth/v1/token") return renew();
    if (pathname === "/auth/v1/logout")
      return new Response(null, { status: 204 });
    if (pathname === "/auth/v1/user") return json(200, { id: "u1" });
    throw new Error(`not expected: ${pathname}`);
  });
}
const asked = () =>
  fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname);

const request = (path: string, method: string, stored: object) =>
  new NextRequest(`https://site.test${path}`, {
    method,
    headers: { cookie: `${KEY}=base64-${part(stored)}` },
  });

/** The proxy, then the route with what the proxy passed on. */
async function signOut(stored: object) {
  const req = request("/auth/signout", "POST", stored);
  const passed = await proxy(req);
  expect(passed.headers.get("location")).toBeNull();
  // A proxy that changed the request's cookies says so in this header.
  const cookie =
    passed.headers.get("x-middleware-request-cookie") ??
    req.headers.get("cookie") ??
    "";
  web.sent = new Map(
    cookie
      .split("; ")
      .filter(Boolean)
      .map((c) => [c.slice(0, c.indexOf("=")), c.slice(c.indexOf("=") + 1)]),
  );
  const response = await POST(req);
  expect(response.status).toBe(303);
  return response.headers.get("location");
}

/** The session cookies the browser is left with. */
function left() {
  const jar = new Set(web.sent.keys());
  for (const { name, options } of web.written)
    if (options.maxAge === 0) jar.delete(name);
    else jar.add(name);
  return [...jar];
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://projectref.supabase.example");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  web.sent = new Map();
  web.written = [];
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("POST /auth/signout, through the proxy", () => {
  it.each([
    [429, "over_request_rate_limit"],
    [400, "refresh_token_already_used"],
  ])(
    "the session has run out and its renewal is refused (%i %s): not confirmed, and said so",
    async (status, code) => {
      auth(() => json(status, { code, msg: "x" }));
      expect(await signOut(session("old", -60))).toBe(
        "https://site.test/login?error=signout",
      );
      const lines = errors.mock.calls.filter(([line]: unknown[]) =>
        String(line).startsWith("auth: sign-out"),
      );
      expect(lines).toEqual([[`auth: sign-out not confirmed (${code})`]]);
      expect(left()).toEqual([]);
    },
  );

  it("a live session: ended at Auth, ok", async () => {
    auth(() => json(500, {}));
    expect(await signOut(session("live", 3600))).toBe(
      "https://site.test/login",
    );
    expect(asked()).toContain("/auth/v1/logout");
    expect(left()).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
  });

  it("the session has run out and renews: ended at Auth, ok", async () => {
    auth(() => json(200, session("new", 3600)));
    expect(await signOut(session("old", -60))).toBe("https://site.test/login");
    expect(asked()).toEqual(
      expect.arrayContaining(["/auth/v1/token", "/auth/v1/logout"]),
    );
    expect(left()).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
  });
});

describe("what the proxy reads the session for", () => {
  it("not /auth/signout: passed straight through, its cookies untouched", async () => {
    auth(() => json(200, session("new", 3600)));
    const passed = await proxy(
      request("/auth/signout", "POST", session("old", -60)),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(passed.headers.get("location")).toBeNull();
    expect(passed.headers.getSetCookie()).toEqual([]);
  });

  it.each([
    "/auth",
    "/auth/callback",
    "/auth/confirm",
    "/auth/refresh",
    "/auth/api/get-session",
    "/auth/signout/more",
    "/auth/signouts",
    "/login",
    "/bsr/orders",
  ])("%s, as before: the session is read and renewed", async (path) => {
    auth(() => json(200, session("new", 3600)));
    const passed = await proxy(request(path, "GET", session("old", -60)));
    expect(asked()).toContain("/auth/v1/token");
    expect(passed.headers.getSetCookie().join()).toContain(KEY);
  });
});
