/**
 * The first way's (Supabase) session cookies carry Secure, except on plain
 * http (a build on this machine), wherever they are written: the server, the
 * proxy, the browser, and the clearing of a sign-out that could not be
 * confirmed. One rule for all of them (secure-cookie.ts). Everything else about them is
 * @supabase/ssr's own. The library is the real one; only its fetch is ours.
 */
import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Its own limit: the first test here loads the module and all it imports.
vi.setConfig({ testTimeout: 30_000 });

const web = vi.hoisted(() => ({
  proto: null as string | null,
  sent: new Map<string, string>(),
  written: [] as { name: string; value: string; options: Record<string, unknown> }[],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(web.proto ? { "x-forwarded-proto": web.proto } : {}),
  cookies: async () => ({
    getAll: () => [...web.sent].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string, options: Record<string, unknown>) =>
      web.written.push({ name, value, options }),
  }),
}));

// The real client, but a new one for each test (it keeps one per page).
vi.mock("@supabase/ssr", async (importOriginal) => {
  const ssr = await importOriginal<typeof import("@supabase/ssr")>();
  return {
    ...ssr,
    createBrowserClient: (url: string, key: string, options: object) =>
      ssr.createBrowserClient(url, key, { ...options, isSingleton: false }),
  };
});

const KEY = "sb-projectref-auth-token";
const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");

function session(secondsLeft: number) {
  const expires_at = Math.floor(Date.now() / 1000) + secondsLeft;
  return {
    access_token: `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: "u1", exp: expires_at })}.c2ln`,
    refresh_token: "refresh",
    token_type: "bearer",
    expires_in: secondsLeft,
    expires_at,
    user: { id: "u1", email: "a@b.test", email_confirmed_at: "2026-12-01T00:00:00Z" },
  };
}
const stored = (secondsLeft: number) => `base64-${part(session(secondsLeft))}`;
const answer = (status: number, body: unknown) => async () =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://projectref.supabase.example");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubGlobal("fetch", vi.fn(answer(200, session(3600))));
  web.proto = null;
  web.sent.clear();
  web.written = [];
  vi.resetModules();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const CASES = [
  ["https", true],
  ["https,http", true],
  ["http", false],
  ["HTTP", false],
  // Nobody named a protocol: Secure.
  [null, true],
  ["", true],
] as const;

describe("the one rule", () => {
  it.each([
    ["https", "http:", true],
    ["http", "https:", false],
    ["http, https", "https:", false],
    [undefined, "https:", true],
    [undefined, "http:", false],
    ["", "http:", false],
    [undefined, null, true],
    [undefined, undefined, true],
  ])("x-forwarded-proto %s, the page's own protocol %s: Secure %s", async (forwarded, protocol, secure) => {
    const { secureCookie } = await import("./secure-cookie");
    const headers = new Headers(forwarded === undefined ? {} : { "x-forwarded-proto": forwarded });
    expect(secureCookie({ headers, protocol })).toEqual(secure ? { secure: true } : {});
  });
});

describe.each([
  ["https", true],
  ["http", false],
] as const)("a route's own response, over %s", (proto, secure) => {
  it("its Set-Cookie lines carry the flags, at a sign-in and at a sign-out that can't be confirmed", async () => {
    web.proto = proto;
    const lines = () => {
      const response = new NextResponse();
      for (const { name, value, options } of web.written) response.cookies.set(name, value, options);
      return response.headers.getSetCookie().filter((l) => l.startsWith(KEY));
    };
    const flags = (line: string) => {
      expect(/;\s*secure(;|$)/i.test(line)).toBe(secure);
      expect(line).toMatch(/;\s*samesite=lax(;|$)/i);
      expect(line).toMatch(/;\s*path=\/(;|$)/i);
      expect(line).not.toMatch(/httponly/i);
    };
    const { completeEmailLink, signOut } = await import("./server");
    await completeEmailLink(new URLSearchParams("token_hash=h&type=email"));
    expect(lines().length).toBeGreaterThan(0);
    lines().forEach(flags);

    web.written = [];
    web.sent.set(KEY, stored(3600));
    vi.stubGlobal("fetch", vi.fn(answer(400, { code: "over_request_rate_limit", msg: "x" })));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await signOut()).ok).toBe(false);
    expect(lines().length).toBeGreaterThan(0);
    lines().forEach(flags);
  });
});

describe.each(CASES)("the server, x-forwarded-proto %s", (proto, secure) => {
  it(`a sign-in sets the session cookie ${secure ? "with" : "without"} Secure, the rest as before`, async () => {
    web.proto = proto;
    const { completeEmailLink } = await import("./server");
    expect((await completeEmailLink(new URLSearchParams("token_hash=h&type=email"))).ok).toBe(true);
    const set = web.written.filter((c) => c.name.startsWith(KEY) && c.value);
    expect(set.length).toBeGreaterThan(0);
    for (const { options } of set) {
      expect(!!options.secure).toBe(secure);
      expect(options).toMatchObject({ path: "/", sameSite: "lax", httpOnly: false });
    }
  });

  it("a sign-out that can't be confirmed clears them the same way", async () => {
    web.proto = proto;
    web.sent.set(KEY, stored(3600));
    vi.stubGlobal("fetch", vi.fn(answer(400, { code: "over_request_rate_limit", msg: "x" })));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const { signOut } = await import("./server");
    expect((await signOut()).ok).toBe(false);
    const cleared = web.written.filter((c) => c.name === KEY).at(-1)!;
    expect(cleared.value).toBe("");
    expect(!!cleared.options.secure).toBe(secure);
  });

  it("the platform's own client too", async () => {
    web.proto = proto;
    const { createClient } = await import("../platform-server");
    const client = await createClient();
    await client.auth.verifyOtp({ type: "email", token_hash: "h" });
    const set = web.written.filter((c) => c.name.startsWith(KEY) && c.value);
    expect(set.length).toBeGreaterThan(0);
    for (const { options } of set) expect(!!options.secure).toBe(secure);
  });
});

describe.each([
  ["https://app.example.test/x", undefined, true],
  ["http://localhost:3000/x", undefined, false],
  // Behind a host that ends TLS before the app.
  ["http://localhost:3000/x", "https", true],
  ["https://app.example.test/x", "http", false],
])("the proxy, a page at %s (x-forwarded-proto %s)", (url, proto, secure) => {
  it(`a renewed session is set ${secure ? "with" : "without"} Secure`, async () => {
    const { refreshSession } = await import("./proxy");
    const request = new NextRequest(url, {
      headers: { cookie: `${KEY}=${stored(-60)}`, ...(proto && { "x-forwarded-proto": proto }) },
    });
    const { response } = await refreshSession(request, () => NextResponse.next());
    const set = response.headers.getSetCookie().filter((c) => c.startsWith(KEY));
    expect(set.length).toBeGreaterThan(0);
    for (const line of set) {
      expect(/;\s*secure/i.test(line)).toBe(secure);
      expect(line).not.toMatch(/httponly/i);
    }
  });
});

describe.each([
  ["https:", true],
  ["http:", false],
])("the browser, a page over %s", (protocol, secure) => {
  it(`a password sign-in sets the cookie ${secure ? "with" : "without"} Secure`, async () => {
    const lines: string[] = [];
    const location = { protocol, href: `${protocol}//app.example.test/login`, search: "", hash: "" };
    const document = {
      get cookie() {
        return "";
      },
      set cookie(line: string) {
        lines.push(line);
      },
      visibilityState: "hidden",
      addEventListener: () => undefined,
    };
    vi.stubGlobal("document", document);
    vi.stubGlobal("window", {
      document,
      location,
      addEventListener: () => undefined,
      removeEventListener: () => undefined,
    });
    const { signInWithPassword } = await import("./browser");
    expect(await signInWithPassword({ email: "a@b.test", password: "pw" })).toEqual({ ok: true });
    const set = lines.filter((l) => l.startsWith(KEY) && !/max-age=0/i.test(l));
    expect(set.length).toBeGreaterThan(0);
    for (const line of set) expect(/;\s*secure/i.test(line)).toBe(secure);
  });
});
