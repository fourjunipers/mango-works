/**
 * changeMember() changes who has access, so it asks for a fresh session
 * (neon-move-plan.md §8b.5): after the input is parsed, before any database
 * call. Without one, "please sign in again" and nothing changed. A new role
 * needs a sign-in of the last 10 minutes as well; a removal does not.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import th from "../../../messages/th.json";

const state = vi.hoisted(() => ({
  fresh: "yes" as "yes" | "none" | "old" | "down" | "broken",
  rpcError: null as null | { code: string; message: string },
  /** What was asked, in order. */
  calls: [] as unknown[],
}));

vi.mock("@mango/db/auth/server", () => {
  class FreshSessionRequired extends Error {}
  class SignInUnavailable extends Error {}
  class RecentSignInRequired extends Error {}
  return {
    FreshSessionRequired,
    RecentSignInRequired,
    requireRecentSignIn: async (minutes: number) => {
      state.calls.push(["recent", minutes]);
      if (state.fresh === "none") throw new FreshSessionRequired();
      if (state.fresh === "old") throw new RecentSignInRequired();
      if (state.fresh === "down") throw new SignInUnavailable();
      if (state.fresh === "broken") throw new Error("connection lost");
      return { id: "u-1", email: null };
    },
    SignInUnavailable,
    requireFreshSession: async () => {
      state.calls.push("fresh");
      if (state.fresh === "none") throw new FreshSessionRequired();
      if (state.fresh === "down") throw new SignInUnavailable();
      if (state.fresh === "broken") throw new Error("connection lost");
      return { id: "u-1", email: null };
    },
  };
});
vi.mock("@/lib/session", () => ({
  requireMembership: async (slug: string) => {
    state.calls.push(["membership", slug]);
  },
}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    rpc: async (name: string, args: unknown) => {
      state.calls.push([name, args]);
      return { error: state.rpcError };
    },
  }),
}));
vi.mock("next/cache", () => ({
  revalidatePath: (path: string) => state.calls.push(["revalidate", path]),
}));

const { changeMember } = await import("./actions");

const id = "a0000000-0000-4000-8000-000000000001";
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
const toStaff = {
  slug: "shop",
  membershipId: id,
  intent: "role",
  role: "staff",
};
const remove = { slug: "shop", membershipId: id, intent: "remove" };
/** What each asks of the sign-in, before anything else. */
const asks = (fields: { intent: string }) =>
  fields.intent === "role" ? ["recent", 10] : "fresh";

beforeEach(() => {
  state.fresh = "yes";
  state.rpcError = null;
  state.calls = [];
});

describe("changeMember()", () => {
  it.each([
    ["a new role", toStaff],
    ["a removal", remove],
  ])(
    "%s with no fresh session: sign in again, nothing read or changed",
    async (_, fields) => {
      state.fresh = "none";
      expect(await changeMember({}, form(fields))).toEqual({
        error: "errorSignInAgain",
      });
      expect(state.calls).toEqual([asks(fields)]);
    },
  );

  it.each([
    ["a new role", toStaff],
    ["a removal", remove],
  ])(
    "%s while the sign-in provider is down: please try again, nothing read or changed",
    async (_, fields) => {
      state.fresh = "down";
      expect(await changeMember({}, form(fields))).toEqual({
        error: "errorGeneric",
      });
      expect(state.calls).toEqual([asks(fields)]);
      expect(en.Team.errorGeneric).toContain("Please try again");
    },
  );

  it("a new role with a sign-in older than 10 minutes: sign in again first, nothing read or changed; a removal goes on", async () => {
    state.fresh = "old";
    expect(await changeMember({}, form(toStaff))).toEqual({
      error: "errorRecentSignIn",
    });
    expect(state.calls).toEqual([["recent", 10]]);
    expect(await changeMember({}, form(remove))).toEqual({ ok: true });
    expect(en.Team.errorRecentSignIn).toContain("10 minutes");
    expect(th.Team.errorRecentSignIn).toContain("10 นาที");
    expect(th.Team.signInAgain).not.toBe(en.Team.signInAgain);
  });

  it("the answer has words in both languages", () => {
    expect(en.Team).toHaveProperty("errorSignInAgain", "Please sign in again.");
    expect(th.Team).toHaveProperty("errorSignInAgain");
  });

  it("the fresh session is asked for first, then the change is made", async () => {
    expect(await changeMember({}, form(toStaff))).toEqual({ ok: true });
    expect(state.calls).toEqual([
      ["recent", 10],
      ["membership", "shop"],
      ["set_member_role", { p_membership_id: id, p_role: "staff" }],
      ["revalidate", "/shop"],
    ]);
    state.calls = [];
    expect(await changeMember({}, form(remove))).toEqual({ ok: true });
    expect(state.calls).toEqual([
      "fresh",
      ["membership", "shop"],
      ["remove_member", { p_membership_id: id }],
      ["revalidate", "/shop"],
    ]);
  });

  it("input that does not parse is refused before the session is asked for", async () => {
    expect(
      await changeMember({}, form({ ...toStaff, membershipId: "x" })),
    ).toEqual({ error: "errorGeneric" });
    expect(state.calls).toEqual([]);
  });

  it("any other failure of the check is not called a missing session, and changes nothing", async () => {
    state.fresh = "broken";
    await expect(changeMember({}, form(toStaff))).rejects.toThrow(
      "connection lost",
    );
    expect(state.calls).toEqual([["recent", 10]]);
  });

  it("the database's refusal still has its own words", async () => {
    state.rpcError = { code: "42501", message: "" };
    expect(await changeMember({}, form(toStaff))).toEqual({
      error: "errorNotAllowed",
    });
  });
});
