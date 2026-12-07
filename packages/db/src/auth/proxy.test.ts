/**
 * The proxy side of the sign-in helper: refresh the session cookie before a
 * page renders and say whether anyone is signed in. Holds today's cookie
 * hand-over exactly (request cookies, a fresh response, its cookies and the
 * cache headers Supabase asks for) and that the check stays local.
 */
import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

type CookieToSet = { name: string; value: string; options: object };
type Adapter = {
  getAll: () => { name: string; value: string }[];
  setAll: (cookies: CookieToSet[], headers?: Record<string, string>) => void;
};

const state = vi.hoisted(() => ({
  claims: null as null | Record<string, unknown>,
  refresh: null as null | {
    cookies: CookieToSet[];
    headers: Record<string, string>;
  },
  args: [] as unknown[][],
  getUser: vi.fn(),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    url: string,
    key: string,
    options: { cookies: Adapter },
  ) => {
    state.args.push([url, key]);
    return {
      auth: {
        getUser: state.getUser,
        getClaims: async () => {
          // As supabase-js does: a refreshed token is written back first.
          if (state.refresh)
            options.cookies.setAll(
              state.refresh.cookies,
              state.refresh.headers,
            );
          return { data: state.claims ? { claims: state.claims } : null };
        },
      },
    };
  },
}));

const { refreshSession } = await import("./proxy");

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  state.claims = { sub: "u1" };
  state.refresh = null;
  state.args = [];
  state.getUser.mockReset();
});

function request() {
  const req = new NextRequest("http://localhost/bsr/orders?x=1");
  req.cookies.set("sb-test-auth-token", "old");
  return req;
}

describe("refreshSession", () => {
  it("says signed in when the token has claims, and gives respond()'s answer", async () => {
    const req = request();
    const first = NextResponse.next();
    const respond = vi.fn(() => first);
    const { response, signedIn } = await refreshSession(req, respond);
    expect(signedIn).toBe(true);
    expect(response).toBe(first);
    expect(respond).toHaveBeenCalledOnce();
    expect(state.getUser).not.toHaveBeenCalled();
    expect(state.args).toEqual([["http://127.0.0.1:54321", "anon-key"]]);
  });

  it("says signed out with no claims", async () => {
    state.claims = null;
    const { signedIn } = await refreshSession(request(), () =>
      NextResponse.next(),
    );
    expect(signedIn).toBe(false);
  });

  it("hands a refreshed token to the request and to a fresh response, with Supabase's headers", async () => {
    state.refresh = {
      cookies: [
        {
          name: "sb-test-auth-token",
          value: "new",
          options: { path: "/", sameSite: "lax", httpOnly: false },
        },
      ],
      headers: { "Cache-Control": "private, no-cache, no-store" },
    };
    const req = request();
    const responses: NextResponse[] = [];
    const seen: (string | undefined)[] = [];
    const { response } = await refreshSession(req, () => {
      // What the request carries when the response is made.
      seen.push(req.cookies.get("sb-test-auth-token")?.value);
      const r = NextResponse.next();
      responses.push(r);
      return r;
    });
    expect(seen).toEqual(["old", "new"]);
    expect(response).toBe(responses[1]);
    expect(response.cookies.get("sb-test-auth-token")).toMatchObject({
      value: "new",
      path: "/",
      sameSite: "lax",
    });
    expect(response.headers.get("cache-control")).toBe(
      "private, no-cache, no-store",
    );
  });
});
