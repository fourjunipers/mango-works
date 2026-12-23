/**
 * The invitation page's two actions. keepLink() puts the token in its cookie;
 * joinShop() is the only thing that spends a link. The token is a secret: it
 * is made here, compared as true or false, and must be in no answer and no
 * log line.
 */
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  fresh: "yes" as "yes" | "none" | "down" | "broken",
  answer: { data: null as unknown, error: null as null | { code: string; message: string } },
  proto: "https" as string | null,
  jar: new Map<string, string>(),
  written: [] as { name: string; value: string; options: Record<string, unknown> }[],
  deleted: [] as unknown[],
  calls: [] as [string, Record<string, unknown>?][],
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers(state.proto ? { "x-forwarded-proto": state.proto } : {}),
  cookies: async () => ({
    get: (name: string) => {
      const value = state.jar.get(name);
      return value === undefined ? undefined : { name, value };
    },
    set: (name: string, value: string, options: Record<string, unknown>) =>
      state.written.push({ name, value, options }),
    delete: (what: unknown) => state.deleted.push(what),
  }),
}));
vi.mock("next/cache", () => ({ revalidatePath: (path: string) => state.calls.push([`revalidate ${path}`]) }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT ${to}`);
  },
}));
vi.mock("@mango/db/auth/server", () => {
  class FreshSessionRequired extends Error {}
  class SignInUnavailable extends Error {}
  return {
    FreshSessionRequired,
    SignInUnavailable,
    requireFreshSession: async () => {
      state.calls.push(["fresh"]);
      if (state.fresh === "none") throw new FreshSessionRequired();
      if (state.fresh === "down") throw new SignInUnavailable();
      if (state.fresh === "broken") throw new Error("a wrong setting");
      return { id: USER, email: null };
    },
  };
});
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    rpc: async (name: string, args: Record<string, unknown>) => {
      state.calls.push([name, args]);
      return state.answer;
    },
  }),
}));

const USER = "a0000000-0000-4000-8000-000000000001";
const INVITATION = "b0000000-0000-4000-8000-000000000002";
const { keepLink, joinShop } = await import("./actions");

let token: string;
let logs: ReturnType<typeof vi.spyOn>[];

const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
const pressJoin = () => joinShop(form({ invitation: INVITATION, user: USER }));
const names = () => state.calls.map(([name]) => name);

beforeEach(() => {
  token = randomBytes(32).toString("hex");
  state.fresh = "yes";
  state.proto = "https";
  state.answer = { data: { state: "joined", shop: "BSR", slug: "bsr", role: "staff" }, error: null };
  state.jar = new Map([["mw-join-token", token]]);
  state.written = [];
  state.deleted = [];
  state.calls = [];
  logs = (["log", "info", "warn", "error"] as const).map((name) =>
    vi.spyOn(console, name).mockImplementation(() => {}),
  );
});
afterEach(() => {
  const said = JSON.stringify(logs.map((spy) => spy.mock.calls));
  expect(said.includes(token), "the token is in a log line").toBe(false);
  vi.restoreAllMocks();
});

describe("keepLink", () => {
  it("keeps the token in its cookie and says only that it did", async () => {
    expect(await keepLink(form({ token }))).toEqual({ ok: true });
    expect(state.written).toHaveLength(1);
    const [{ name, value, options }] = state.written;
    expect(name).toBe("mw-join-token");
    expect(value === token).toBe(true);
    expect(options).toEqual({
      path: "/join", maxAge: 3600, httpOnly: true, sameSite: "lax", secure: true,
    });
    expect(state.calls).toEqual([]);
  });

  it("over plain http (this machine): not Secure, or the browser would drop it", async () => {
    state.proto = "http";
    await keepLink(form({ token }));
    expect(state.written[0].options.secure).toBe(false);
  });

  it.each(["cut", "", "x".repeat(64)])(
    "%j is no token: nothing kept, and an earlier invitation is dropped, never shown in its place",
    async (text) => {
      expect(await keepLink(form({ token: text }))).toEqual({ ok: false });
      expect(state.written).toEqual([]);
      expect(state.deleted).toEqual([{ name: "mw-join-token", path: "/join" }]);
    },
  );
});

describe("joinShop", () => {
  it("asks for a fresh session, then joins, drops the cookie and opens the shop", async () => {
    await expect(pressJoin()).rejects.toThrow("REDIRECT /bsr");
    expect(names()).toEqual(["fresh", "accept_team_invitation"]);
    const args = state.calls[1][1]!;
    expect(Object.keys(args).sort()).toEqual(["p_invitation_id", "p_token", "p_user_id"]);
    expect([args.p_invitation_id, args.p_user_id]).toEqual([INVITATION, USER]);
    expect(args.p_token === token).toBe(true);
    expect(state.deleted).toEqual([{ name: "mw-join-token", path: "/join" }]);
  });

  it("no cookie (Back after joining, or an hour later): open the link again, nothing asked", async () => {
    state.jar.clear();
    expect(await pressJoin()).toEqual({ problem: "openAgain" });
    expect(state.calls).toEqual([]);
  });

  it.each([
    ["none", "signInAgain"],
    ["down", "generic"],
  ] as const)("fresh session %s: %s, and the database is not asked", async (fresh, problem) => {
    state.fresh = fresh;
    expect(await pressJoin()).toEqual({ problem });
    expect(names()).toEqual(["fresh"]);
    expect(state.deleted).toEqual([]);
  });

  it("a wrong setting is thrown, never read as either", async () => {
    state.fresh = "broken";
    await expect(pressJoin()).rejects.toThrow("a wrong setting");
  });

  it("not_allowed: the session is gone, sign in again", async () => {
    state.answer.data = { state: "not_allowed" };
    expect(await pressJoin()).toEqual({ problem: "signInAgain" });
  });

  it("changed: the page is read again, so it shows the invitation there is now", async () => {
    state.answer.data = { state: "changed" };
    expect(await pressJoin()).toEqual({ problem: "changed" });
    expect(names()).toContain("revalidate /join");
    expect(state.deleted).toEqual([]);
  });

  it.each([
    [{ state: "already_member", shop: "BSR", slug: "bsr" }, { state: "already_member", you: null, shop: "BSR", slug: "bsr" }],
    [{ state: "used" }, { state: "used", you: null }],
    [{ state: "expired" }, { state: "expired", you: null }],
    [{ state: "dead" }, { state: "no_longer", you: null }],
  ])("%j: the page's own words for it", async (data, answer) => {
    state.answer.data = data;
    expect(await pressJoin()).toEqual({ answer });
  });

  it.each([
    ["42501", "user_disabled", "cannotJoin"],
    ["42501", "permission denied", "notAllowed"],
    ["55P03", "lock timeout", "generic"],
    ["57014", "statement timeout", "generic"],
    ["40P01", "deadlock detected", "generic"],
    ["23503", "foreign key", "generic"],
  ])("a database error %s %s: %s, not spent, the cookie kept", async (code, message, problem) => {
    state.answer = { data: null, error: { code, message } };
    expect(await pressJoin()).toEqual({ problem });
    expect(state.deleted).toEqual([]);
  });

  it.each([
    ["an answer it can't read", () => (state.answer.data = { state: "paused" }), { invitation: INVITATION, user: USER }],
    ["no invitation id", () => {}, { user: USER }],
    ["an id that is none", () => {}, { invitation: "1", user: USER }],
  ])("%s: please try again", async (_, set, fields) => {
    set();
    expect(await joinShop(form(fields as Record<string, string>))).toEqual({ problem: "generic" });
  });
});
