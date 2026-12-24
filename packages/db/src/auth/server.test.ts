/**
 * The server side of the sign-in helper: who is signed in, finishing a
 * provider or email-link sign-in, and signing out. Holds today's Supabase
 * calls exactly, and that the session check stays local (getClaims, never
 * getUser: no call to Auth per request with asymmetric keys).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  getClaims: vi.fn(),
  getUser: vi.fn(),
  getSession: vi.fn(),
  exchangeCodeForSession: vi.fn(),
  verifyOtp: vi.fn(),
  signOut: vi.fn(),
  updateUser: vi.fn(),
}));
const jar = vi.hoisted(() => ({
  set: [] as { name: string; value: string }[],
}));
const created = vi.hoisted(() => ({
  args: [] as [string, string, { cookies: Record<string, unknown> }][],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({
    getAll: () => [{ name: "sb-test-auth-token", value: "v" }],
    set: (name: string, value: string) => jar.set.push({ name, value }),
  }),
}));
vi.mock("@supabase/ssr", () => ({
  createServerClient: (...args: never) => {
    created.args.push(args);
    return { auth };
  },
}));

const { getSessionUser, completeProviderSignIn, completeEmailLink, signOut } =
  await import("./server");
const server = await import("./server");
const {
  AuthApiError,
  AuthRetryableFetchError,
  AuthSessionMissingError,
  AuthUnknownError,
} = await import("@supabase/supabase-js");

const supabaseUser = {
  id: "u1",
  email: "a@b.test",
  email_confirmed_at: "2026-12-01T00:00:00Z",
  last_sign_in_at: "2026-12-20T00:00:00Z",
};

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://127.0.0.1:54321");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  created.args = [];
  jar.set = [];
  for (const fn of Object.values(auth)) fn.mockReset();
  auth.getClaims.mockResolvedValue({
    data: { claims: { sub: "u1", email: "a@b.test" } },
    error: null,
  });
  auth.exchangeCodeForSession.mockResolvedValue({
    data: { user: supabaseUser },
    error: null,
  });
  auth.verifyOtp.mockResolvedValue({
    data: { user: supabaseUser },
    error: null,
  });
  auth.signOut.mockResolvedValue({ error: null });
  auth.updateUser.mockResolvedValue({ data: {}, error: null });
});

describe("getSessionUser", () => {
  it("reads the user from the token's claims, locally", async () => {
    await expect(getSessionUser()).resolves.toEqual({
      id: "u1",
      email: "a@b.test",
    });
    expect(auth.getClaims).toHaveBeenCalledExactlyOnceWith();
    expect(auth.getUser).not.toHaveBeenCalled();
    expect(auth.getSession).not.toHaveBeenCalled();
  });

  it("is null when signed out", async () => {
    auth.getClaims.mockResolvedValue({ data: null, error: null });
    await expect(getSessionUser()).resolves.toBeNull();
  });

  it("is null for claims without a subject", async () => {
    auth.getClaims.mockResolvedValue({ data: { claims: {} }, error: null });
    await expect(getSessionUser()).resolves.toBeNull();
  });

  it("gives a null email when the token has none (a LINE user)", async () => {
    auth.getClaims.mockResolvedValue({
      data: { claims: { sub: "u2" } },
      error: null,
    });
    await expect(getSessionUser()).resolves.toEqual({ id: "u2", email: null });
  });

  it("hands out a checked session the signer accepts, frozen (§8b.3 point 2)", async () => {
    const { isCheckedSession } = await import("./checked");
    const user = await getSessionUser();
    expect(isCheckedSession(user)).toBe(true);
    expect(Object.isFrozen(user)).toBe(true);
    expect(isCheckedSession({ ...user })).toBe(false);
  });

  it("uses the server client with the request's cookies", async () => {
    await getSessionUser();
    const [[url, key, options]] = created.args;
    expect([url, key]).toEqual(["http://127.0.0.1:54321", "anon-key"]);
    const getAll = options.cookies.getAll as () => unknown;
    expect(getAll()).toEqual([{ name: "sb-test-auth-token", value: "v" }]);
  });
});

describe("requireFreshSession", () => {
  const answers = (error: unknown) =>
    auth.getUser.mockResolvedValue({ data: { user: null }, error });

  it("gives the user Supabase Auth names", async () => {
    auth.getUser.mockResolvedValue({ data: { user: supabaseUser }, error: null });
    await expect(server.requireFreshSession()).resolves.toEqual({
      id: "u1",
      email: "a@b.test",
    });
  });

  it.each([
    ["no session", new AuthSessionMissingError()],
    ["a refused token", new AuthApiError("bad jwt", 403, "bad_jwt")],
    ["an ended session", new AuthApiError("expired", 401, "session_expired")],
    ["no user and no error", null],
  ])("%s: a fresh session is required", async (_, error) => {
    answers(error);
    await expect(server.requireFreshSession()).rejects.toThrow(
      server.FreshSessionRequired,
    );
  });

  it.each([
    ["can't be reached", new AuthRetryableFetchError("fetch failed", 0)],
    ["answers 503", new AuthRetryableFetchError("unavailable", 503)],
    ["answers 500", new AuthRetryableFetchError("error", 500)],
    ["answers a 5xx of another kind", new AuthApiError("error", 598, undefined)],
    [
      "answers 429",
      new AuthApiError("too many", 429, "over_request_rate_limit"),
    ],
    [
      "answers what can't be read (a proxy's page, say)",
      new AuthUnknownError("not JSON", new SyntaxError("Unexpected token")),
    ],
  ])("Auth %s: unavailable, never a missing session", async (_, error) => {
    answers(error);
    await expect(server.requireFreshSession()).rejects.toMatchObject({
      name: "SignInUnavailable",
    });
    // The other reader of a fresh session is as it was.
    await expect(server.getFreshSessionUser()).resolves.toBeNull();
  });
});

describe("requireRecentSignIn", () => {
  const now = new Date("2026-12-25T10:00:00Z");
  const ago = (minutes: number) => now.getTime() / 1000 - minutes * 60;
  /** The checked token: signed in at `amr`, itself made a minute ago. */
  const token = (amr: unknown, sub = "u1") =>
    auth.getClaims.mockResolvedValue({
      data: { claims: { sub, email: "a@b.test", iat: ago(1), amr } },
      error: null,
    });

  beforeEach(() => {
    vi.useFakeTimers({ now, toFake: ["Date"] });
    auth.getUser.mockResolvedValue({ data: { user: supabaseUser }, error: null });
  });
  afterEach(() => vi.useRealTimers());

  it("signed in 9 minutes ago: the user", async () => {
    token([{ method: "password", timestamp: ago(9) }]);
    await expect(server.requireRecentSignIn(10)).resolves.toEqual({
      id: "u1",
      email: "a@b.test",
    });
  });

  it("signed in twice in one session: the later one counts", async () => {
    token([
      { method: "password", timestamp: ago(600) },
      { method: "otp", timestamp: ago(2) },
    ]);
    await expect(server.requireRecentSignIn(10)).resolves.toMatchObject({ id: "u1" });
  });

  it.each([
    ["11 minutes ago", [{ method: "password", timestamp: ago(11) }]],
    [
      "yesterday, and the token renewed a minute ago",
      [
        { method: "oauth", timestamp: ago(1440) },
        { method: "token_refresh", timestamp: ago(1) },
      ],
    ],
    ["with no time in the token", undefined],
    ["with an empty list", []],
    ["with a time that is no number", [{ method: "password", timestamp: "now" }]],
    ["with a list of names only", ["password"]],
    ["with a time that lies ahead", [{ method: "password", timestamp: ago(-5) }]],
  ])("signed in %s: not recent", async (_, amr) => {
    token(amr);
    await expect(server.requireRecentSignIn(10)).rejects.toThrow(server.RecentSignInRequired);
  });

  it("the token names another user than Supabase Auth does, or can't be read: not recent", async () => {
    token([{ method: "password", timestamp: ago(1) }], "u2");
    await expect(server.requireRecentSignIn(10)).rejects.toThrow(server.RecentSignInRequired);
    auth.getClaims.mockResolvedValue({ data: null, error: new Error("x") });
    await expect(server.requireRecentSignIn(10)).rejects.toThrow(server.RecentSignInRequired);
  });

  it("no session, and Auth down, are what requireFreshSession() says", async () => {
    token([{ method: "password", timestamp: ago(1) }]);
    auth.getUser.mockResolvedValue({ data: { user: null }, error: new AuthSessionMissingError() });
    await expect(server.requireRecentSignIn(10)).rejects.toThrow(server.FreshSessionRequired);
    auth.getUser.mockResolvedValue({
      data: { user: null },
      error: new AuthRetryableFetchError("fetch failed", 0),
    });
    await expect(server.requireRecentSignIn(10)).rejects.toThrow(server.SignInUnavailable);
  });
});

describe("completeProviderSignIn", () => {
  it("exchanges the PKCE code and gives the user", async () => {
    await expect(
      completeProviderSignIn(new URLSearchParams("code=abc&next=%2Fx")),
    ).resolves.toEqual({
      ok: true,
      user: { id: "u1", email: "a@b.test", emailVerified: true },
    });
    expect(auth.exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith("abc");
  });

  it("fails with no code, without asking Auth", async () => {
    await expect(
      completeProviderSignIn(new URLSearchParams("next=%2Fx")),
    ).resolves.toEqual({ ok: false, user: null });
    expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
  });

  it("fails when Auth refuses the code", async () => {
    auth.exchangeCodeForSession.mockResolvedValue({
      data: { user: null },
      error: { code: "bad_code_verifier" },
    });
    await expect(
      completeProviderSignIn(new URLSearchParams("code=abc")),
    ).resolves.toEqual({ ok: false, user: null });
  });

  it("marks an unconfirmed email as not verified", async () => {
    auth.exchangeCodeForSession.mockResolvedValue({
      data: { user: { id: "u3", email: "c@d.test", email_confirmed_at: null } },
      error: null,
    });
    await expect(
      completeProviderSignIn(new URLSearchParams("code=abc")),
    ).resolves.toEqual({
      ok: true,
      user: { id: "u3", email: "c@d.test", emailVerified: false },
    });
  });

  it("gives a null email for a user with none", async () => {
    auth.exchangeCodeForSession.mockResolvedValue({
      data: { user: { id: "u4" } },
      error: null,
    });
    await expect(
      completeProviderSignIn(new URLSearchParams("code=abc")),
    ).resolves.toEqual({
      ok: true,
      user: { id: "u4", email: null, emailVerified: false },
    });
  });
});

describe("completeEmailLink", () => {
  it.each(["email", "magiclink"])(
    "verifies a token_hash link of type %s on the server",
    async (type) => {
      await expect(
        completeEmailLink(
          new URLSearchParams(`token_hash=h1&type=${type}&code=ignored`),
        ),
      ).resolves.toEqual({
        ok: true,
        user: { id: "u1", email: "a@b.test", emailVerified: true },
      });
      expect(auth.verifyOtp).toHaveBeenCalledExactlyOnceWith({
        type,
        token_hash: "h1",
      });
      expect(auth.exchangeCodeForSession).not.toHaveBeenCalled();
    },
  );

  it.each(["recovery", "invite", "email_change", "signup", "sms", ""])(
    "never asks Auth to verify a link of type %j",
    async (type) => {
      await expect(
        completeEmailLink(new URLSearchParams(`token_hash=h1&type=${type}`)),
      ).resolves.toEqual({ ok: false, user: null });
      expect(auth.verifyOtp).not.toHaveBeenCalled();
    },
  );

  it("falls back to a PKCE code (Supabase's default email)", async () => {
    await expect(
      completeEmailLink(new URLSearchParams("code=c1")),
    ).resolves.toMatchObject({ ok: true });
    expect(auth.exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith("c1");
  });

  it("uses the code when the token_hash's type is refused", async () => {
    await completeEmailLink(
      new URLSearchParams("token_hash=h1&type=recovery&code=c1"),
    );
    expect(auth.verifyOtp).not.toHaveBeenCalled();
    expect(auth.exchangeCodeForSession).toHaveBeenCalledExactlyOnceWith("c1");
  });

  it("fails when Auth refuses the link", async () => {
    auth.verifyOtp.mockResolvedValue({
      data: { user: null },
      error: { code: "otp_expired" },
    });
    await expect(
      completeEmailLink(new URLSearchParams("token_hash=h1&type=email")),
    ).resolves.toEqual({ ok: false, user: null });
  });

  it("is ok with no user when Auth answers no error and no user", async () => {
    // As today: the platform goes on (it looks at the error only), Moto
    // Mangos does not (it needs the user to set its role).
    auth.verifyOtp.mockResolvedValue({ data: { user: null }, error: null });
    await expect(
      completeEmailLink(new URLSearchParams("token_hash=h1&type=email")),
    ).resolves.toEqual({ ok: true, user: null });
  });

  it("fails with nothing to verify", async () => {
    await expect(
      completeEmailLink(new URLSearchParams("next=%2F")),
    ).resolves.toEqual({ ok: false, user: null });
  });
});

describe("completeEmailLink: the first confirmation of an address", () => {
  const CONFIRMED = "2026-12-20T10:00:00.000Z";
  const signedInAt = (at: unknown, confirmed: unknown = CONFIRMED) => {
    const answer = {
      data: { user: { ...supabaseUser, email_confirmed_at: confirmed, last_sign_in_at: at } },
      error: null,
    };
    auth.verifyOtp.mockResolvedValue(answer);
    auth.exchangeCodeForSession.mockResolvedValue(answer);
  };
  const open = (link = "token_hash=h1&type=email") =>
    completeEmailLink(new URLSearchParams(link));

  it.each([
    ["at the same moment", CONFIRMED],
    ["10 seconds later", "2026-12-20T10:00:10.000Z"],
    ["a little before", "2026-12-20T09:59:58.000Z"],
  ])("signed in %s: the account's password becomes one nobody knows, before the person goes on", async (_, at) => {
    signedInAt(at);
    await expect(open()).resolves.toMatchObject({ ok: true, user: { id: "u1" } });
    await expect(open("code=c1")).resolves.toMatchObject({ ok: true });
    const set = auth.updateUser.mock.calls.map(([change]) => change as { password: string });
    expect(set).toHaveLength(2);
    for (const change of set) {
      expect(Object.keys(change)).toEqual(["password"]);
      expect(change.password).toHaveLength(48);
      // Whatever kinds of characters the project asks for.
      for (const kind of [/[a-z]/, /[A-Z]/, /[0-9]/, /[^A-Za-z0-9]/])
        expect(change.password).toMatch(kind);
    }
    expect(set[0].password).not.toBe(set[1].password);
    expect(auth.signOut).not.toHaveBeenCalled();
  });

  it.each([
    ["no time of the sign-in", undefined, CONFIRMED],
    ["no time of the confirmation", CONFIRMED, null],
    ["a time that can't be read", "yesterday", CONFIRMED],
  ])("%s: counts as the first", async (_, at, confirmed) => {
    signedInAt(at, confirmed);
    await expect(open()).resolves.toMatchObject({ ok: true });
    expect(auth.updateUser).toHaveBeenCalledTimes(1);
  });

  it.each(["2026-12-20T10:00:10.001Z", "2026-12-21T10:00:00Z"])(
    "confirmed earlier (signed in at %s): the password stays",
    async (at) => {
      signedInAt(at);
      await expect(open()).resolves.toMatchObject({ ok: true });
      expect(auth.updateUser).not.toHaveBeenCalled();
    },
  );

  it("one refusal: asked once more, then the person goes on", async () => {
    signedInAt(CONFIRMED);
    auth.updateUser.mockResolvedValueOnce({ data: {}, error: { status: 500 } });
    await expect(open()).resolves.toMatchObject({ ok: true });
    expect(auth.updateUser).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["refused", () => auth.updateUser.mockResolvedValue({ data: {}, error: { status: 422 } })],
    ["out of reach", () => auth.updateUser.mockRejectedValue(new Error("fetch failed"))],
  ])("%s: signed out, and the link counts as failed", async (_, fail) => {
    signedInAt(CONFIRMED);
    fail();
    await expect(open()).resolves.toEqual({ ok: false, user: null });
    expect(auth.signOut).toHaveBeenCalledTimes(1);
  });

  it("a link that signs nobody in changes nothing", async () => {
    auth.verifyOtp.mockResolvedValue({ data: { user: null }, error: { code: "otp_expired" } });
    await open();
    expect(auth.updateUser).not.toHaveBeenCalled();
  });
});

describe("signOut", () => {
  it("signs out through Auth", async () => {
    await expect(signOut()).resolves.toEqual({ ok: true });
    expect(auth.signOut).toHaveBeenCalledExactlyOnceWith();
  });

  it("this device only: Auth is asked to end this session alone", async () => {
    await expect(signOut({ thisDeviceOnly: true })).resolves.toEqual({ ok: true });
    expect(auth.signOut).toHaveBeenCalledExactlyOnceWith({ scope: "local" });
  });
});
