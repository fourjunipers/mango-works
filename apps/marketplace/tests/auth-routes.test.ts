/**
 * /auth/callback and /auth/confirm (step 4.4; C4 item 4). They stay on the
 * path with Better Auth (the callbackURL and newUserCallbackURL of every
 * sign-in). With the switch off they run syncRoleAfterSignIn() exactly as
 * today; with it on they do not, because the session-create after-hook has
 * already set the role (and their service client points at Supabase).
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  outcome: { ok: true, user: { id: "u1", email: "boss@moto.test", emailVerified: true } } as {
    ok: boolean;
    user: null | { id: string; email: string; emailVerified: boolean };
  },
  synced: [] as unknown[],
}));

vi.mock("server-only", () => ({}));
vi.mock("@mango/db/auth/server", () => ({
  completeProviderSignIn: async () => state.outcome,
  completeEmailLink: async () => state.outcome,
}));
vi.mock("@/lib/auth/sync-role", () => ({
  syncRoleAfterSignIn: async (user: unknown) => {
    state.synced.push(user);
  },
}));

const callback = await import("../app/auth/callback/route");
const confirm = await import("../app/auth/confirm/route");

const at = (path: string) => new NextRequest(new URL(path, "https://moto.test"));

beforeEach(() => {
  state.outcome = { ok: true, user: { id: "u1", email: "boss@moto.test", emailVerified: true } };
  state.synced = [];
  vi.unstubAllEnvs();
});

describe.each([
  ["/auth/callback", () => callback.GET, "?code=c&next=%2Faccount", "signin"],
  ["/auth/confirm", () => confirm.GET, "?token=t&next=%2Faccount", "link"],
])("%s", (path, route, query, error) => {
  it("switch off: syncs the role, then sends the user on (as today)", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
    const res = await route()(at(path + query));
    expect(state.synced).toEqual([state.outcome.user]);
    expect(res.headers.get("location")).toBe("https://moto.test/account");
  });

  it("switch on: sends the user on and leaves the role to the session hook", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
    const res = await route()(at(path + query));
    expect(state.synced).toEqual([]);
    expect(res.headers.get("location")).toBe("https://moto.test/account");
  });

  it.each(["", "better-auth"])("a failed sign-in goes back to /login, nothing synced (switch %j)", async (value) => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", value);
    state.outcome = { ok: false, user: null };
    const res = await route()(at(path + query));
    expect(state.synced).toEqual([]);
    const location = new URL(res.headers.get("location")!);
    expect(location.pathname).toBe("/login");
    expect(location.searchParams.get("error")).toBe(error);
  });
});
