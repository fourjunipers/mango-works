/** The one check of the actions that change who has access or what a role may do. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  fresh: "yes" as "yes" | "none" | "old" | "down" | "broken",
}));
const asked = vi.hoisted(() => ({ minutes: [] as number[] }));
vi.mock("@mango/db/auth/server", () => {
  class FreshSessionRequired extends Error {}
  class SignInUnavailable extends Error {}
  class RecentSignInRequired extends Error {}
  return {
    FreshSessionRequired,
    RecentSignInRequired,
    requireRecentSignIn: async (minutes: number) => {
      asked.minutes.push(minutes);
      if (state.fresh === "none") throw new FreshSessionRequired();
      if (state.fresh === "old") throw new RecentSignInRequired();
      if (state.fresh === "down") throw new SignInUnavailable();
      if (state.fresh === "broken") throw new Error("connection lost");
      return { id: "u-1", email: null };
    },
    SignInUnavailable,
    requireFreshSession: async () => {
      if (state.fresh === "none") throw new FreshSessionRequired();
      if (state.fresh === "down") throw new SignInUnavailable();
      if (state.fresh === "broken") throw new Error("connection lost");
      return { id: "u-1", email: null };
    },
  };
});

const { mustSignInAgain, mustSignInRecently } = await import("./fresh-session");

beforeEach(() => {
  state.fresh = "yes";
});

describe("mustSignInAgain()", () => {
  it("a fresh session goes on; none means sign in again", async () => {
    expect(await mustSignInAgain()).toBe(false);
    state.fresh = "none";
    expect(await mustSignInAgain()).toBe(true);
  });

  it("a provider that is down is neither answer, and still says stop", async () => {
    state.fresh = "down";
    expect(await mustSignInAgain()).toBe("unavailable");
  });

  it("any other failure is thrown, never read as either answer", async () => {
    state.fresh = "broken";
    await expect(mustSignInAgain()).rejects.toThrow("connection lost");
  });
});

describe("mustSignInRecently()", () => {
  it("asks for a sign-in of the last 10 minutes, and keeps its answers apart", async () => {
    expect(await mustSignInRecently()).toBe(false);
    expect(asked.minutes).toEqual([10]);
    state.fresh = "old";
    expect(await mustSignInRecently()).toBe("old");
    state.fresh = "none";
    expect(await mustSignInRecently()).toBe("none");
    state.fresh = "down";
    expect(await mustSignInRecently()).toBe("unavailable");
    state.fresh = "broken";
    await expect(mustSignInRecently()).rejects.toThrow("connection lost");
  });
});
