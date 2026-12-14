/**
 * The Better Auth session read (readSession, behind getSessionUser and
 * getFreshSessionUser). Signed out is null; a failure is thrown, so a caller
 * never mistakes an outage for "signed out". One thrown error is signed out
 * after all: better-auth 1.7.28 throws UNAUTHORIZED FAILED_TO_GET_SESSION
 * when the session row is deleted between its read and the daily refresh's
 * update (session.mjs:200-210). That one, matched by status and code, is
 * null; every other error still throws.
 */
import { APIError } from "better-auth/api";
import { beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({ getSession: vi.fn() }));

vi.mock("next/headers", () => ({
  headers: async () => new Headers(),
  cookies: async () => ({ set: () => {} }),
}));
vi.mock("./registry", () => ({
  betterAuthInstance: () => ({ api: auth }),
  signInPools: () => null,
}));
vi.mock("./role-sync", () => ({ syncAdminRoleNow: async () => {} }));

const { getSessionUser, getFreshSessionUser } = await import("./server-paths");

const readers = [
  ["getFreshSessionUser", getFreshSessionUser],
  ["getSessionUser", getSessionUser],
] as const;

beforeEach(() => {
  auth.getSession.mockReset();
});

describe.each(readers)("%s", (_, read) => {
  it("a session: the user", async () => {
    auth.getSession.mockResolvedValue({
      response: { user: { id: "u1", email: "a@b.test" } },
      headers: new Headers(),
    });
    expect(await read()).toEqual({ id: "u1", email: "a@b.test" });
  });

  it("no session: null", async () => {
    auth.getSession.mockResolvedValue({ response: null, headers: new Headers() });
    expect(await read()).toBeNull();
  });

  it("the row deleted during the daily refresh (UNAUTHORIZED, FAILED_TO_GET_SESSION): null", async () => {
    auth.getSession.mockRejectedValue(
      APIError.from("UNAUTHORIZED", {
        code: "FAILED_TO_GET_SESSION",
        message: "Failed to get session",
      }),
    );
    expect(await read()).toBeNull();
  });

  it("UNAUTHORIZED with another code: thrown", async () => {
    auth.getSession.mockRejectedValue(
      APIError.from("UNAUTHORIZED", { code: "SESSION_EXPIRED", message: "Failed to get session" }),
    );
    await expect(read()).rejects.toThrow();
  });

  it("UNAUTHORIZED with no code: thrown", async () => {
    auth.getSession.mockRejectedValue(new APIError("UNAUTHORIZED", { message: "x" }));
    await expect(read()).rejects.toThrow();
  });

  it("INTERNAL_SERVER_ERROR FAILED_TO_GET_SESSION (the database read failed): thrown", async () => {
    auth.getSession.mockRejectedValue(
      APIError.from(
        "INTERNAL_SERVER_ERROR",
        { code: "FAILED_TO_GET_SESSION", message: "Failed to get session" },
        { cause: new Error("connect ECONNREFUSED") },
      ),
    );
    await expect(read()).rejects.toThrow();
  });

  it("the right message text but no matching code or status: thrown", async () => {
    auth.getSession.mockRejectedValue(new Error("Failed to get session"));
    await expect(read()).rejects.toThrow();
    auth.getSession.mockRejectedValue(
      Object.assign(new Error("Failed to get session"), { status: "UNAUTHORIZED" }),
    );
    await expect(read()).rejects.toThrow();
  });

  it("a plain error: thrown", async () => {
    auth.getSession.mockRejectedValue(new Error("connect ECONNREFUSED 127.0.0.1:1"));
    await expect(read()).rejects.toThrow();
  });
});
