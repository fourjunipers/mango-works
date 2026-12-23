/**
 * Making and withdrawing a link on the server: a fresh sign-in first, the
 * shop from the caller's own memberships, the role for the database to judge,
 * the token in the one answer and in nothing written down.
 */
import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  fresh: "yes" as "yes" | "none" | "down" | "broken",
  data: null as unknown,
  error: null as null | { code: string; message: string },
  site: "https://platform.example.test" as string | null,
  calls: [] as unknown[],
}));

vi.mock("@mango/db/auth/server", () => {
  class FreshSessionRequired extends Error {}
  class SignInUnavailable extends Error {}
  return {
    FreshSessionRequired,
    SignInUnavailable,
    requireFreshSession: async () => {
      state.calls.push("fresh");
      if (state.fresh === "none") throw new FreshSessionRequired();
      if (state.fresh === "down") throw new SignInUnavailable();
      if (state.fresh === "broken") throw new Error("connection lost");
    },
  };
});
vi.mock("@/lib/session", () => ({
  requireMembership: async (slug: string) => {
    state.calls.push(["membership", slug]);
    if (slug !== "shop") throw new Error("NEXT_HTTP_ERROR_FALLBACK;404");
    return { membership: { role: "staff", tenant: { id: "t-1" } } };
  },
}));
vi.mock("@/lib/qr", () => ({ siteOrigin: async () => state.site }));
vi.mock("next-intl/server", () => ({ getLocale: async () => "en" }));
vi.mock("next/cache", () => ({
  revalidatePath: (path: string) => state.calls.push(["revalidate", path]),
}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => ({
    rpc: async (name: string, args: unknown) => {
      state.calls.push([name, args]);
      return { data: state.error ? null : state.data, error: state.error };
    },
  }),
}));

const { makeLink, withdrawLink } = await import("./invitation-actions");

const id = "a0000000-0000-4000-8000-000000000001";
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
};
const wanted = { slug: "shop", role: "staff", note: "Somchai" };
const taken = { slug: "shop", invitation: id };
const both = [
  ["makeLink()", () => makeLink(form(wanted))],
  ["withdrawLink()", () => withdrawLink(form(taken))],
] as const;
const logs = ["log", "info", "warn", "error", "debug"] as const;

beforeEach(() => {
  Object.assign(state, {
    fresh: "yes",
    data: { ok: true, invitation_id: id, last_day: "2026-12-28", token: randomBytes(32).toString("hex") },
    error: null,
    site: "https://platform.example.test",
    calls: [],
  });
  for (const name of logs) vi.spyOn(console, name).mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe.each(both)("%s and the fresh sign-in", (_, press) => {
  it("none: sign in again, nothing read or changed", async () => {
    state.fresh = "none";
    expect(await press()).toEqual({ problem: "errorSignInAgain" });
    expect(state.calls).toEqual(["fresh"]);
  });
  it("the sign-in provider is down: try again, nothing read or changed", async () => {
    state.fresh = "down";
    expect(await press()).toEqual({ problem: "errorGeneric" });
    expect(state.calls).toEqual(["fresh"]);
  });
  it("any other failure is thrown, and nothing is read or changed", async () => {
    state.fresh = "broken";
    await expect(press()).rejects.toThrow("connection lost");
    expect(state.calls).toEqual(["fresh"]);
  });
});

describe("makeLink()", () => {
  it("asks for a fresh sign-in, then makes the link in the caller's shop; the token is in the answer alone", async () => {
    const { token } = state.data as { token: string };
    const answer = await makeLink(form(wanted));
    if (!("made" in answer)) throw new Error("no link was made");
    expect(answer.made.link.endsWith(`/join?openExternalBrowser=1#${token}`)).toBe(true);
    expect(state.calls).toEqual([
      "fresh",
      ["membership", "shop"],
      ["create_team_invitation", { p_tenant_id: "t-1", p_role: "staff", p_note: "Somchai", p_replaces: undefined }],
      ["revalidate", "/shop/team"],
    ]);
    for (const name of logs) expect(console[name]).not.toHaveBeenCalled();
  });

  it("in place of another link", async () => {
    await makeLink(form({ ...wanted, replaces: id }));
    expect(state.calls[2]).toEqual([
      "create_team_invitation",
      { p_tenant_id: "t-1", p_role: "staff", p_note: "Somchai", p_replaces: id },
    ]);
  });

  it.each(["owner", "manager", "staff", "mechanic", "driver"])(
    "the role %s goes to the database, whose refusal is the answer",
    async (role) => {
      state.data = { ok: false, reason: "role_not_allowed" };
      expect(await makeLink(form({ ...wanted, role }))).toEqual({ problem: "errorNotAllowed" });
      expect(state.calls[2]).toEqual(["create_team_invitation", expect.objectContaining({ p_role: role })]);
    },
  );

  it("a shop the caller isn't in: not found, before any link", async () => {
    await expect(makeLink(form({ ...wanted, slug: "other" }))).rejects.toThrow("404");
    expect(state.calls).toEqual(["fresh", ["membership", "other"]]);
  });

  it("no site address: says so, and makes no link that couldn't be shown", async () => {
    state.site = null;
    expect(await makeLink(form(wanted))).toEqual({ problem: "invite.noAddress" });
    expect(state.calls).toEqual(["fresh", ["membership", "shop"]]);
  });

  it("no answer from the database: a link may have been made, and the list is read again", async () => {
    state.error = { code: "", message: "fetch failed" };
    expect(await makeLink(form(wanted))).toEqual({ problem: "invite.maybeMade" });
    expect(state.calls.at(-1)).toEqual(["revalidate", "/shop/team"]);
  });

  it.each([[{ role: "boss" }], [{ slug: "" }], [{ replaces: "x" }]])("bad input %#: refused before anything", async (bad) => {
    expect(await makeLink(form({ ...wanted, ...bad }))).toEqual({ problem: "errorGeneric" });
    expect(state.calls).toEqual([]);
  });
});

describe("withdrawLink()", () => {
  it("asks for a fresh sign-in, then withdraws", async () => {
    state.data = { ok: true };
    expect(await withdrawLink(form(taken))).toEqual({ ok: true });
    expect(state.calls).toEqual([
      "fresh",
      ["membership", "shop"],
      ["withdraw_team_invitation", { p_invitation_id: id }],
      ["revalidate", "/shop/team"],
    ]);
  });
  it("used in the meantime: who joined", async () => {
    state.data = { ok: false, reason: "used", used_by: "Som" };
    expect(await withdrawLink(form(taken))).toEqual({ usedBy: "Som" });
  });
  it("an error: not allowed, or try again", async () => {
    state.error = { code: "42501", message: "" };
    expect(await withdrawLink(form(taken))).toEqual({ problem: "errorNotAllowed" });
    state.error = { code: "55P03", message: "" };
    expect(await withdrawLink(form(taken))).toEqual({ problem: "errorGeneric" });
  });
  it("bad input: refused before anything", async () => {
    expect(await withdrawLink(form({ ...taken, invitation: "x" }))).toEqual({ problem: "errorGeneric" });
    expect(state.calls).toEqual([]);
  });
});
