/**
 * The switch (step 4.3): unset or "supabase" is today's behaviour exactly,
 * and nothing of Better Auth is loaded; "better-auth" hands every helper
 * function to Better Auth; any other value is refused. The Supabase calls
 * themselves are pinned by server.test.ts, browser.test.ts and
 * proxy.test.ts, which run with the switch unset.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const loaded = vi.hoisted(() => ({ server: 0, proxy: 0 }));
const synced = vi.hoisted(() => [] as [string, boolean][]);
const supabase = vi.hoisted(() => ({
  getClaims: vi.fn(),
  getUser: vi.fn(),
  signInWithPassword: vi.fn(),
  signInWithOtp: vi.fn(),
  signOut: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ getAll: () => [], set: () => {} }),
  headers: async () => new Headers(),
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: supabase }),
  createBrowserClient: () => ({ auth: supabase }),
}));
vi.mock("./better-auth/server-paths", () => {
  loaded.server++;
  const user = { id: "ba-user", email: "ba@b.test" };
  return {
    getSessionUser: async () => user,
    getFreshSessionUser: async () => null,
    completeProviderSignIn: async () => ({ ok: true, user: null }),
    completeEmailLink: async () => ({ ok: true, user: null }),
    signOut: async () => {},
    syncAdminRole: async (id: string, listed: boolean) => {
      synced.push([id, listed]);
    },
  };
});
vi.mock("./better-auth/proxy-path", () => {
  loaded.proxy++;
  return { proxyVerdict: async () => "signed-in" };
});

const { signInProvider } = await import("./switch");
const server = await import("./server");
const browser = await import("./browser");
const proxy = await import("./proxy");

const fetchMock = vi.fn();

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  for (const fn of Object.values(supabase)) fn.mockReset();
  supabase.getClaims.mockResolvedValue({ data: { claims: { sub: "sb-user" } } });
  supabase.getUser.mockResolvedValue({
    data: { user: { id: "sb-user", email: "sb@b.test" } },
    error: null,
  });
  supabase.signInWithPassword.mockResolvedValue({ error: null });
  supabase.signInWithOtp.mockResolvedValue({ error: null });
  supabase.signOut.mockResolvedValue({ error: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("signInProvider", () => {
  it("unset, empty or supabase: Supabase", () => {
    expect(signInProvider(undefined)).toBe("supabase");
    expect(signInProvider("")).toBe("supabase");
    expect(signInProvider("supabase")).toBe("supabase");
  });

  it("better-auth: Better Auth", () => {
    expect(signInProvider("better-auth")).toBe("better-auth");
  });

  it("anything else is refused, not read as either", () => {
    for (const value of ["Better-Auth", "true", "1", "neon", " supabase"])
      expect(() => signInProvider(value)).toThrow(/NEXT_PUBLIC_MW_SIGN_IN/);
  });
});

describe("the switch off (unset)", () => {
  it("every server function is Supabase's, and Better Auth's module is never loaded", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
    expect(await server.getSessionUser()).toEqual({ id: "sb-user", email: null });
    expect(await server.getFreshSessionUser()).toEqual({ id: "sb-user", email: "sb@b.test" });
    expect(supabase.getUser).toHaveBeenCalledOnce();
    expect(await server.completeProviderSignIn(new URLSearchParams())).toEqual({ ok: false, user: null });
    expect(await server.completeEmailLink(new URLSearchParams())).toEqual({ ok: false, user: null });
    await server.signOut();
    expect(supabase.signOut).toHaveBeenCalledOnce();
    expect(loaded.server).toBe(0);
  });

  it("the browser functions call Supabase and never fetch Better Auth's route", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
    expect(await browser.signInWithPassword({ email: "a@b.test", password: "p" })).toEqual({ ok: true });
    expect(await browser.sendSignInLink({ email: "a@b.test", redirectTo: "http://x.test/auth/confirm" })).toEqual({ ok: true });
    expect(supabase.signInWithPassword).toHaveBeenCalledOnce();
    expect(supabase.signInWithOtp).toHaveBeenCalledOnce();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("the proxy uses Supabase and never loads Better Auth's check", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
    const request = {
      cookies: { getAll: () => [], set: () => {} },
      headers: new Headers(),
      nextUrl: new URL("https://app.example.test/"),
    };
    const response = { cookies: { set: () => {} }, headers: new Headers() };
    const out = await proxy.refreshSession(request as never, () => response as never);
    expect(out.signedIn).toBe(true);
    expect(loaded.proxy).toBe(0);
  });

  it("syncAdminRole is refused (Supabase keeps the service client's path) and loads nothing of Better Auth", async () => {
    await expect(server.syncAdminRole("u-1", false)).rejects.toThrow(/switch/);
    expect(loaded.server).toBe(0);
  });

  it("a fresh session is refused when Supabase Auth has none", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
    supabase.getUser.mockResolvedValue({ data: { user: null }, error: { status: 401 } });
    await expect(server.requireFreshSession()).rejects.toThrow(server.FreshSessionRequired);
  });
});

describe("the switch on (better-auth)", () => {
  it("the server functions hand over to Better Auth, and Supabase is not asked", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
    expect(await server.getSessionUser()).toEqual({ id: "ba-user", email: "ba@b.test" });
    expect(await server.getFreshSessionUser()).toBeNull();
    await expect(server.requireFreshSession()).rejects.toThrow(server.FreshSessionRequired);
    expect(supabase.getClaims).not.toHaveBeenCalled();
    expect(supabase.getUser).not.toHaveBeenCalled();
    expect(loaded.server).toBe(1);
  });

  it("the browser functions post to the app's own /auth/api, and never call Supabase", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
    fetchMock.mockResolvedValue(new Response("{}", { status: 200 }));
    expect(await browser.signInWithPassword({ email: "a@b.test", password: "p" })).toEqual({ ok: true });
    expect(await browser.sendSignInLink({ email: "a@b.test", redirectTo: "http://x.test/auth/confirm?next=%2F" })).toEqual({ ok: true });
    expect(fetchMock.mock.calls.map(([url, init]) => [url, init.method, JSON.parse(init.body)])).toEqual([
      ["/auth/api/sign-in/email", "POST", { email: "a@b.test", password: "p" }],
      [
        "/auth/api/sign-in/magic-link",
        "POST",
        {
          email: "a@b.test",
          callbackURL: "http://x.test/auth/confirm?next=%2F",
          newUserCallbackURL: "http://x.test/auth/confirm?next=%2F",
        },
      ],
    ]);
    expect(supabase.signInWithPassword).not.toHaveBeenCalled();
    expect(supabase.signInWithOtp).not.toHaveBeenCalled();
  });

  it("a provider sign-in comes back to the app's /auth/callback, a new user too (C4 item 4)", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
    vi.stubGlobal("window", { location: { assign: vi.fn() } });
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ url: "https://idp.test/x" }), { status: 200 }));
    await browser.signInWithProvider("google", { redirectTo: "http://x.test/auth/callback?next=%2Fa" });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
      provider: "google",
      callbackURL: "http://x.test/auth/callback?next=%2Fa",
      newUserCallbackURL: "http://x.test/auth/callback?next=%2Fa",
      errorCallbackURL: "http://x.test/auth/callback?next=%2Fa",
      disableRedirect: true,
    });
  });

  it("syncAdminRole hands over to Better Auth (requireAdmin's removal, step 4.4)", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
    synced.length = 0;
    await server.syncAdminRole("u-1", false);
    expect(synced).toEqual([["u-1", false]]);
  });

  it("the proxy hands over to Better Auth's check", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
    const request = { nextUrl: new URL("http://x.test/bsr"), method: "GET", headers: new Headers() };
    const out = await proxy.refreshSession(request as never, () => ({}) as never);
    expect(out.signedIn).toBe(true);
    expect(loaded.proxy).toBe(1);
    expect(supabase.getClaims).not.toHaveBeenCalled();
  });
});
