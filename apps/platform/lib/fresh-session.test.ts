/** The one check of the actions that change who has access or what a role may do. */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  fresh: "yes" as "yes" | "none" | "down" | "broken",
}));
vi.mock("@mango/db/auth/server", () => {
  class FreshSessionRequired extends Error {}
  class SignInUnavailable extends Error {}
  return {
    FreshSessionRequired,
    SignInUnavailable,
    requireFreshSession: async () => {
      if (state.fresh === "none") throw new FreshSessionRequired();
      if (state.fresh === "down") throw new SignInUnavailable();
      if (state.fresh === "broken") throw new Error("connection lost");
      return { id: "u-1", email: null };
    },
  };
});

const { mustSignInAgain } = await import("./fresh-session");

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
