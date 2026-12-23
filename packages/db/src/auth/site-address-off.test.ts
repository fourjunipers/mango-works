/**
 * MW_SITE_URL is one setting for sign-in and for the platform's stickers, so
 * a site may have it while the sign-in switch is off. Then it changes
 * nothing in sign-in: every server function, the proxy's answer and every
 * cookie are the same with it unset, set and set wrongly, and nothing of
 * Better Auth is loaded.
 */
import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type CookieToSet = { name: string; value: string; options: object };
type Adapter = { setAll: (c: CookieToSet[], h?: Record<string, string>) => void };

const seen = vi.hoisted(() => ({
  calls: [] as unknown[],
  cookies: [] as unknown[],
  loaded: 0,
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    getAll: () => [{ name: "sb-test-auth-token", value: "old" }],
    set: (...args: unknown[]) => seen.cookies.push(["set", ...args]),
    delete: (...args: unknown[]) => seen.cookies.push(["delete", ...args]),
  }),
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: (url: string, key: string, options: { cookies: Adapter }) => {
    const user = { id: "u1", email: "a@b.test", email_confirmed_at: "2026-12-01T00:00:00Z" };
    const cookie = (value: string, maxAge: number) =>
      options.cookies.setAll(
        [{ name: "sb-test-auth-token", value, options: { path: "/", sameSite: "lax", maxAge } }],
        { "Cache-Control": "private, no-store" },
      );
    const call = <T>(name: string, answer: T, write?: () => void) =>
      async (...args: unknown[]) => {
        seen.calls.push([url, key, name, ...args]);
        write?.();
        return answer;
      };
    return {
      auth: {
        getClaims: call("getClaims", { data: { claims: { sub: "u1", email: "a@b.test" } } }, () => cookie("new", 100)),
        getUser: call("getUser", { data: { user }, error: null }),
        exchangeCodeForSession: call("exchange", { data: { user }, error: null }, () => cookie("new", 100)),
        verifyOtp: call("verifyOtp", { data: { user }, error: null }, () => cookie("new", 100)),
        signOut: call("signOut", { error: null }, () => cookie("", 0)),
      },
    };
  },
}));
vi.mock("./better-auth/server-paths", () => {
  seen.loaded++;
  return {};
});
vi.mock("./better-auth/proxy-path", () => {
  seen.loaded++;
  return {};
});

const server = await import("./server");
const { refreshSession } = await import("./proxy");

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

async function everything() {
  seen.calls = [];
  seen.cookies = [];
  const answers = [
    await server.getSessionUser(),
    await server.getFreshSessionUser(),
    await server.completeProviderSignIn(new URLSearchParams("code=c1")),
    await server.completeEmailLink(new URLSearchParams("token_hash=h1&type=email")),
    await server.signOut(),
  ];
  const request = new NextRequest("https://platform.example.test/bsr/orders?x=1", {
    headers: { cookie: "sb-test-auth-token=old", "sec-fetch-mode": "navigate" },
  });
  const proxied = await refreshSession(request, () => NextResponse.next());
  return {
    answers,
    calls: seen.calls,
    cookies: seen.cookies,
    proxy: {
      signedIn: proxied.signedIn,
      refresh: proxied.refresh,
      status: proxied.response.status,
      headers: [...proxied.response.headers],
      setCookie: proxied.response.headers.getSetCookie(),
    },
  };
}

describe.each(["", "supabase"])("the sign-in switch off (%j)", (value) => {
  it.each([
    "https://platform.example.test",
    "http://localhost:3200",
    "::not an address::",
  ])("MW_SITE_URL=%s changes nothing in sign-in, the proxy or the cookies", async (address) => {
    // A cookie's Expires is read off the clock: hold the date still, or the two
    // answers differ when the second changes between them.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", value);
    vi.stubEnv("MW_SITE_URL", undefined);
    const unset = await everything();
    expect(unset.calls.length).toBeGreaterThan(5);
    expect(unset.cookies.length).toBeGreaterThan(2);
    expect(unset.proxy.setCookie).toHaveLength(1);

    vi.stubEnv("MW_SITE_URL", address);
    expect(await everything()).toEqual(unset);
    expect(seen.loaded).toBe(0);
  });
});
