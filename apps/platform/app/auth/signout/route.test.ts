/**
 * Signing out: /login once the session is known to be over. When it isn't,
 * the login page with its message, never as if all went well.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const signOut = vi.hoisted(() => vi.fn());
vi.mock("@mango/db/auth/server", () => ({ signOut }));

const { POST } = await import("./route");

const post = () =>
  POST(new NextRequest("https://site.test/auth/signout", { method: "POST" }));

beforeEach(() => signOut.mockReset());

describe("POST /auth/signout", () => {
  it("signed out: /login, with GET", async () => {
    signOut.mockResolvedValue({ ok: true });
    const response = await post();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe("https://site.test/login");
    expect(signOut).toHaveBeenCalledOnce();
  });

  it("not confirmed: the login page says so", async () => {
    signOut.mockResolvedValue({ ok: false });
    const response = await post();
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(
      "https://site.test/login?error=signout",
    );
  });
});

/** The shop's shared computer: the next person must not meet an invitation. */
describe("the invitation's cookie", () => {
  const joinCookieSet = async (ok: boolean, body?: URLSearchParams) => {
    signOut.mockResolvedValue({ ok });
    const response = await POST(
      new NextRequest("https://site.test/auth/signout", { method: "POST", body }),
    );
    return response.headers.getSetCookie().filter((c) => c.startsWith("mw-join-token="));
  };

  it.each([true, false])("an ordinary sign-out (confirmed: %s) deletes it, where it was set", async (ok) => {
    const set = await joinCookieSet(ok);
    expect(set).toHaveLength(1);
    expect(set[0]).toMatch(/^mw-join-token=;/);
    expect(set[0]).toContain("Path=/join;");
    expect(set[0]).toContain("Expires=Thu, 01 Jan 1970");
  });

  it.each([true, false])("Use another account (confirmed: %s) keeps it", async (ok) => {
    expect(await joinCookieSet(ok, new URLSearchParams({ then: "join" }))).toEqual([]);
  });
});

/**
 * "Use another account" on an invitation sends `then=join`: a fixed choice,
 * never an address.
 */
describe("POST /auth/signout with a form", () => {
  const send = async (fields: Record<string, string>) => {
    const body = new URLSearchParams(fields);
    const response = await POST(
      new NextRequest("https://site.test/auth/signout", { method: "POST", body }),
    );
    expect(response.status).toBe(303);
    return response.headers.get("location");
  };

  it("then=join, signed out: back to the invitation, this device only", async () => {
    signOut.mockResolvedValue({ ok: true });
    expect(await send({ then: "join" })).toBe("https://site.test/join?switch=1");
    expect(signOut).toHaveBeenCalledExactlyOnceWith({ thisDeviceOnly: true });
  });

  it("then=join, not confirmed: the invitation's page says so", async () => {
    signOut.mockResolvedValue({ ok: false });
    expect(await send({ then: "join" })).toBe("https://site.test/join?error=signout");
  });

  it.each(["", "/join", "Join", "login", "https://evil.example", "//evil.example", "join "])(
    "then=%j is ignored: the login page, and signed out everywhere, as before",
    async (then) => {
      signOut.mockResolvedValue({ ok: true });
      expect(await send({ then })).toBe("https://site.test/login");
      expect(signOut).toHaveBeenCalledExactlyOnceWith();
    },
  );

  it("the plain Sign out button's empty form: as before", async () => {
    signOut.mockResolvedValue({ ok: true });
    expect(await send({})).toBe("https://site.test/login");
    expect(signOut).toHaveBeenCalledExactlyOnceWith();
  });
});
