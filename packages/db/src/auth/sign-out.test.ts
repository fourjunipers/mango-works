/**
 * Signing out with Supabase (the switch off), on the real @supabase/ssr
 * client with the network faked. `ok` says the session is known to be over;
 * errors are told apart by code, and an unknown one is not ok. This site's
 * own session cookies are cleared either way, split ones too.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Written = { name: string; value: string; options: Record<string, unknown> };
const web = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  written: [] as Written[],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    // As Next.js's store: what this request has set already is there too.
    getAll: () =>
      [
        ...new Map([
          ...web.cookies,
          ...web.written.map((c) => [c.name, c.value] as const),
        ]),
      ].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string, options: Record<string, unknown>) =>
      web.written.push({ name, value, options }),
  }),
}));

const { signOut } = await import("./server");

const KEY = "sb-projectref-auth-token";
const EMAIL = "someone@example.test";
const fetchMock = vi.fn<typeof fetch>();
let errors: ReturnType<typeof vi.spyOn>;

/** As Supabase Auth answers: with its API version, which `code` goes with. */
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: {
      "content-type": "application/json",
      "x-supabase-api-version": "2024-01-01",
    },
  });
const asked = () => fetchMock.mock.calls.map(([url]) => new URL(String(url)).pathname);

/** A session as @supabase/ssr stores it, in one cookie or split. */
function signedIn({ expired = false, split = false } = {}) {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const expires_at = Math.floor(Date.now() / 1000) + (expired ? -60 : 3600);
  const session = {
    access_token: `${part({ alg: "HS256", typ: "JWT" })}.${part({ sub: "u1", exp: expires_at })}.c2ln`,
    refresh_token: "refresh-token-value",
    token_type: "bearer",
    expires_in: 3600,
    expires_at,
    user: { id: "u1", email: EMAIL },
  };
  const value = `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
  if (!split) web.cookies.set(KEY, value);
  else {
    const half = Math.ceil(value.length / 2);
    web.cookies.set(`${KEY}.0`, value.slice(0, half));
    web.cookies.set(`${KEY}.1`, value.slice(half));
  }
  return session;
}

/** What the browser is left with: the last write of each name wins. */
function left() {
  const jar = new Map(web.cookies);
  for (const { name, value, options } of web.written)
    if (options.maxAge === 0) jar.delete(name);
    else jar.set(name, value);
  return [...jar.keys()];
}

/** Supabase's client waits between its own retries: let that time pass. */
async function run() {
  const answer = signOut();
  await vi.advanceTimersByTimeAsync(60_000);
  return answer;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://projectref.supabase.example");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubGlobal("fetch", fetchMock);
  fetchMock.mockReset();
  web.cookies.clear();
  web.written = [];
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the session is over", () => {
  it.each([false, true])("Auth ended it (split cookies: %s): ok, cookies cleared", async (split) => {
    signedIn({ split });
    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
    expect(await run()).toEqual({ ok: true });
    expect(asked()).toEqual(["/auth/v1/logout"]);
    expect(left()).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
  });

  it("no session: ok, Auth not asked", async () => {
    expect(await run()).toEqual({ ok: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  // session_not_found arrives as supabase-js's own "no session" error,
  // without a code: the library itself takes it as signed out.
  it.each(["refresh_token_not_found", "session_not_found", "session_expired"])(
    "it had ended already (%s): ok, cookies cleared",
    async (code) => {
      signedIn({ expired: true });
      fetchMock.mockImplementation(async () => json(400, { code, msg: "x" }));
      expect(await run()).toEqual({ ok: true });
      expect(asked()).toEqual(["/auth/v1/token"]);
      expect(left()).toEqual([]);
      expect(errors).not.toHaveBeenCalled();
    },
  );
});

describe("not known to be over: not ok, and the cookies are cleared", () => {
  it.each([false, true])("Auth answers an error (split cookies: %s)", async (split) => {
    signedIn({ split });
    fetchMock.mockImplementation(async () => json(500, { code: "unexpected_failure", msg: "x" }));
    expect(await run()).toEqual({ ok: false });
    expect(left()).toEqual([]);
  });

  it("the network is down", async () => {
    signedIn();
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    expect(await run()).toEqual({ ok: false });
    expect(left()).toEqual([]);
  });

  it.each([false, true])(
    "run out, and the network is down when it is renewed (split cookies: %s)",
    async (split) => {
      signedIn({ expired: true, split });
      fetchMock.mockRejectedValue(new TypeError("fetch failed"));
      expect(await run()).toEqual({ ok: false });
      expect(new Set(asked())).toEqual(new Set(["/auth/v1/token"]));
      expect(left()).toEqual([]);
    },
  );

  it.each([
    ["an unknown code", "something_new"],
    ["a token already used (another tab may hold the next one)", "refresh_token_already_used"],
  ])("%s, whatever its words", async (_, code) => {
    signedIn({ expired: true });
    fetchMock.mockImplementation(async () => json(400, { code, msg: "Session not found" }));
    expect(await run()).toEqual({ ok: false });
    expect(left()).toEqual([]);
  });

  it("a cookie renewed during the request is cleared too", async () => {
    const { access_token } = signedIn();
    signedIn({ expired: true });
    fetchMock.mockImplementation(async (url) =>
      String(url).includes("/token")
        ? json(200, {
            access_token,
            refresh_token: "renewed",
            token_type: "bearer",
            expires_in: 3600,
            // Long enough to be split where the old one was not.
            user: { id: "u1", email: EMAIL, app_metadata: { x: "x".repeat(6000) } },
          })
        : json(429, { code: "over_request_rate_limit", msg: "x" }),
    );
    expect(await run()).toEqual({ ok: false });
    expect(asked()).toEqual(["/auth/v1/token", "/auth/v1/logout"]);
    expect(left()).toEqual([]);
  });

  it("the client can't be made", async () => {
    signedIn();
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "");
    expect(await run()).toEqual({ ok: false });
    expect(left()).toEqual([]);
  });

  it("the log line holds a code only: no token, no email", async () => {
    const session = signedIn();
    fetchMock.mockImplementation(async () =>
      json(429, { code: "over_request_rate_limit", msg: `failed for ${EMAIL}` }),
    );
    await run();
    expect(errors.mock.calls).toEqual([
      ["auth: sign-out not confirmed (over_request_rate_limit)"],
    ]);
    const line = String(errors.mock.calls[0][0]);
    for (const secret of [session.access_token, session.refresh_token, EMAIL])
      expect(line).not.toContain(secret);
  });

  it("a code that isn't a plain identifier is logged as unknown", async () => {
    signedIn();
    fetchMock.mockImplementation(async () => json(400, { code: `x ${EMAIL}`, msg: "x" }));
    await run();
    expect(errors.mock.calls).toEqual([["auth: sign-out not confirmed (unknown)"]]);
  });
});

describe("which cookies are cleared", () => {
  const OTHERS = [
    "sb-otherproject-auth-token",
    "sb-otherproject-auth-token.0",
    `${KEY}.x`,
    `${KEY}s`,
    `x${KEY}`,
    "mw-platform.session_token",
    "moto-mangos.session_token",
    "locale",
  ];

  it("this project's session cookies only, as @supabase/ssr set them", async () => {
    signedIn({ expired: true, split: true });
    for (const name of OTHERS) web.cookies.set(name, "v");
    fetchMock.mockRejectedValue(new TypeError("fetch failed"));
    await run();
    expect(left()).toEqual(OTHERS);
    expect(web.written.map((c) => c.name).sort()).toEqual([`${KEY}.0`, `${KEY}.1`]);
    for (const { value, options } of web.written) {
      expect(value).toBe("");
      expect(options).toEqual({ path: "/", sameSite: "lax", httpOnly: false, secure: true, maxAge: 0 });
    }
  });
});

/**
 * `thisDeviceOnly` ("Use another account" on an invitation): Supabase's
 * scope "local". Without it Auth ends the person's sessions everywhere, as
 * before.
 */
describe("this device only", () => {
  const scopes = () =>
    fetchMock.mock.calls
      .map(([url]) => new URL(String(url)))
      .filter((url) => url.pathname === "/auth/v1/logout")
      .map((url) => url.searchParams.get("scope"));
  const runLocal = async () => {
    const answer = signOut({ thisDeviceOnly: true });
    await vi.advanceTimersByTimeAsync(60_000);
    return answer;
  };

  it("asks Auth to end this session alone; every other sign-out asks for all", async () => {
    fetchMock.mockImplementation(async () => new Response(null, { status: 204 }));
    signedIn();
    expect(await runLocal()).toEqual({ ok: true });
    expect(left()).toEqual([]);
    expect(scopes()).toEqual(["local"]);

    web.written = [];
    signedIn();
    expect(await run()).toEqual({ ok: true });
    expect(scopes()).toEqual(["local", "global"]);
  });

  it("not confirmed: not ok, and the cookies are cleared, as before", async () => {
    signedIn();
    fetchMock.mockImplementation(async () => json(500, { code: "unexpected_failure", msg: "x" }));
    expect(await runLocal()).toEqual({ ok: false });
    expect(left()).toEqual([]);
  });
});
