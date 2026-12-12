/**
 * The checks page's server action (neon-move-plan.md, stage 5 build
 * outline, row 5.6). A server action is a POST anyone can send, so it checks
 * the platform-admin gate again before it runs anything.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  user: null as null | { id: string; email: string | undefined },
  adminRows: [] as { user_id: string }[],
  checksRun: 0,
}));

vi.mock("@/lib/session", () => ({ getUser: async () => state.user }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    from: () => ({
      select: async () => ({ data: state.adminRows, error: null }),
    }),
  }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
  redirect: (url: string) => {
    throw new Error(`REDIRECT ${url}`);
  },
}));
vi.mock("@mango/db/smoke", () => ({
  runLiveChecks: async () => {
    state.checksRun++;
    return {
      ran: true,
      results: [{ id: "no_token", pass: true, detail: "HTTP 401" }],
    };
  },
}));

const { runChecksAction } = await import("./actions");

beforeEach(() => {
  state.user = { id: "a0000000-0000-4000-8000-000000000001", email: undefined };
  state.adminRows = [{ user_id: state.user.id }];
  state.checksRun = 0;
});

describe("runChecksAction()", () => {
  it("signed out: refused, nothing run", async () => {
    state.user = null;
    await expect(runChecksAction(null)).rejects.toThrow(/^REDIRECT \/login/);
    expect(state.checksRun).toBe(0);
  });

  it("not a platform admin (a shop's staff, a Moto Mangos admin): not found, nothing run", async () => {
    state.adminRows = [];
    await expect(runChecksAction(null)).rejects.toThrow("NOT_FOUND");
    expect(state.checksRun).toBe(0);
  });

  it("a platform admin: runs the live-safe checks and answers their results", async () => {
    expect(await runChecksAction(null)).toEqual({
      ran: true,
      results: [{ id: "no_token", pass: true, detail: "HTTP 401" }],
    });
    expect(state.checksRun).toBe(1);
  });
});
