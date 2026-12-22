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
