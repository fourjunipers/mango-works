/**
 * requireFreshSession() with Better Auth on, over the real session read
 * (better-auth/server-paths.ts), Better Auth itself faked. Three answers and
 * never a fourth: no session is FreshSessionRequired; an APIError (a failed
 * database read arrives as one) is SignInUnavailable, never "signed out";
 * anything else, a wrong setting above all, is thrown as it is, so a broken
 * site never looks like a short outage.
 */
import { APIError } from "better-auth/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ getSession: vi.fn(), signOut: vi.fn() }));
const made = vi.hoisted(() => ({ error: null as Error | null }));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ getAll: () => [], set: () => {} }),
}));
vi.mock("./better-auth/registry", () => ({
  betterAuthInstance: () => {
    if (made.error) throw made.error;
    return { api: auth };
  },
  signInPools: () => null,
}));
vi.mock("./better-auth/role-sync", () => ({ syncAdminRoleNow: async () => {} }));

const server = await import("./server");

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
  made.error = null;
  auth.getSession.mockReset();
  auth.signOut.mockReset();
});
afterEach(() => vi.unstubAllEnvs());

describe("requireFreshSession, Better Auth", () => {
  it("a session: the user", async () => {
    auth.getSession.mockResolvedValue({
      response: { user: { id: "u1", email: "a@b.test" } },
      headers: new Headers(),
    });
    await expect(server.requireFreshSession()).resolves.toEqual({ id: "u1", email: "a@b.test" });
  });

  it("no session, and one deleted during its daily refresh: a fresh session is required", async () => {
    auth.getSession.mockResolvedValue({ response: null, headers: new Headers() });
    await expect(server.requireFreshSession()).rejects.toThrow(server.FreshSessionRequired);
    auth.getSession.mockRejectedValue(
      APIError.from("UNAUTHORIZED", { code: "FAILED_TO_GET_SESSION", message: "x" }),
    );
    await expect(server.requireFreshSession()).rejects.toThrow(server.FreshSessionRequired);
  });

  it.each([
    [
      "the database read failed",
      () =>
        APIError.from("INTERNAL_SERVER_ERROR", { code: "FAILED_TO_GET_SESSION", message: "x" }),
    ],
    ["UNAUTHORIZED with another code", () => new APIError("UNAUTHORIZED", { message: "x" })],
  ])("an APIError (%s): unavailable, never a missing session", async (_, error) => {
    auth.getSession.mockImplementation(async () => {
      throw error();
    });
    await expect(server.requireFreshSession()).rejects.toBeInstanceOf(server.SignInUnavailable);
    // The other reader of a fresh session is as it was: it throws the error itself.
    await expect(server.getFreshSessionUser()).rejects.toBeInstanceOf(APIError);
  });

  it("a wrong setting is still thrown as it is", async () => {
    made.error = new Error("BETTER_AUTH_SECRET is not set");
    await expect(server.requireFreshSession()).rejects.toBe(made.error);
  });

  it("any other failure is still thrown as it is", async () => {
    const error = new Error("connect ECONNREFUSED 127.0.0.1:1");
    auth.getSession.mockRejectedValue(error);
    await expect(server.requireFreshSession()).rejects.toBe(error);
  });
});

describe("requireRecentSignIn, Better Auth", () => {
  const now = Date.now();
  const ago = (minutes: number) => new Date(now - minutes * 60_000);
  const session = (createdAt: unknown) =>
    auth.getSession.mockResolvedValue({
      response: {
        user: { id: "u1", email: "a@b.test" },
        // Renewed a minute ago, whenever it began.
        session: { createdAt, updatedAt: ago(1) },
      },
      headers: new Headers(),
    });

  it("a session begun 9 minutes ago: the user, read past the cookie cache", async () => {
    session(ago(9));
    await expect(server.requireRecentSignIn(10)).resolves.toEqual({ id: "u1", email: "a@b.test" });
    expect(auth.getSession.mock.calls.every(([o]) => o.query.disableCookieCache === true)).toBe(
      true,
    );
  });

  it.each([
    ["11 minutes ago", ago(11)],
    ["yesterday, renewed a minute ago", ago(1440)],
    ["at no time it can say", undefined],
    ["at a time that can't be read", "soon"],
    ["at a time that lies ahead", ago(-5)],
  ])("begun %s: not recent", async (_, createdAt) => {
    session(createdAt);
    await expect(server.requireRecentSignIn(10)).rejects.toThrow(server.RecentSignInRequired);
  });

  it("no session, a failed read and a wrong setting are what requireFreshSession() says", async () => {
    auth.getSession.mockResolvedValue({ response: null, headers: new Headers() });
    await expect(server.requireRecentSignIn(10)).rejects.toThrow(server.FreshSessionRequired);
    auth.getSession.mockRejectedValue(new APIError("INTERNAL_SERVER_ERROR", { message: "x" }));
    await expect(server.requireRecentSignIn(10)).rejects.toThrow(server.SignInUnavailable);
    made.error = new Error("BETTER_AUTH_SECRET is not set");
    await expect(server.requireRecentSignIn(10)).rejects.toBe(made.error);
  });
});

describe("signOut, Better Auth", () => {
  it("this device only is what it does anyway: the same call either way", async () => {
    auth.signOut.mockResolvedValue({ headers: new Headers() });
    auth.getSession.mockResolvedValue(null);
    await expect(server.signOut()).resolves.toEqual({ ok: true });
    await expect(server.signOut({ thisDeviceOnly: true })).resolves.toEqual({ ok: true });
    const [[first], [second]] = auth.signOut.mock.calls;
    expect(Object.keys(second)).toEqual(Object.keys(first));
  });
});
