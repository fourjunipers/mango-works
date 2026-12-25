/**
 * Back from Google or LINE. A sign-in that worked goes on to `next`. One that
 * was cancelled, failed or refused goes to the login page, or, when the
 * person came from an invitation, back to /join: one address for every
 * reason, so the page can't say more than "we couldn't sign you in that way".
 * It ends in an empty #: without one the browser keeps the #error=… that
 * Supabase Auth came back with, and /join would take that for a link.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const completeProviderSignIn = vi.hoisted(() => vi.fn());
vi.mock("@mango/db/auth/server", () => ({ completeProviderSignIn }));

const { GET } = await import("./route");

const back = async (query: Record<string, string>) =>
  (
    await GET(
      new NextRequest(`https://site.test/auth/callback?${new URLSearchParams(query)}`),
    )
  ).headers.get("location");

beforeEach(() => completeProviderSignIn.mockReset());

describe("GET /auth/callback", () => {
  it.each(["/join", "/bsr/orders"])("signed in: goes on to %s", async (next) => {
    completeProviderSignIn.mockResolvedValue({ ok: true, user: null });
    expect(await back({ code: "c", next })).toBe(`https://site.test${next}`);
  });

  it.each([
    ["cancelled", { error: "access_denied" }],
    ["an account it will not join", { error: "account_not_linked" }],
    ["no code", {}],
    ["a code that is refused", { code: "c" }],
  ])("from an invitation, %s: back to it, with the same address", async (_, query) => {
    completeProviderSignIn.mockResolvedValue({ ok: false, user: null });
    expect(await back({ ...query, next: "/join" })).toBe("https://site.test/join?error=signin#");
  });

  it("signing in again (again=1), a failed try: the login page, which shows the form while signed in", async () => {
    completeProviderSignIn.mockResolvedValue({ ok: false, user: null });
    expect(await back({ error: "access_denied", again: "1", next: "/bsr/team" })).toBe(
      "https://site.test/login?error=signin&next=%2Fbsr%2Fteam&again=1",
    );
    expect(await back({ again: "yes", next: "/bsr/team" })).toBe(
      "https://site.test/login?error=signin&next=%2Fbsr%2Fteam",
    );
  });

  it.each([
    ["/bsr/orders", "%2Fbsr%2Forders"],
    ["/joiner", "%2Fjoiner"],
    ["/join/x", "%2Fjoin%2Fx"],
    ["https://evil.example/join", "%2F"],
  ])("not signed in, next %s: the login page, as before", async (next, kept) => {
    completeProviderSignIn.mockResolvedValue({ ok: false, user: null });
    expect(await back({ next })).toBe(`https://site.test/login?error=signin&next=${kept}`);
  });
});
