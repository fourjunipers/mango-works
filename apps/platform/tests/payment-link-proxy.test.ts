/** A payment link opens without signing in: exactly /pay/link/<64 hex> and /pay/link/back. */
import { NextRequest, NextResponse } from "next/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("@mango/db/auth/proxy", () => ({
  refreshSession: async (_request: unknown, respond: () => NextResponse) => ({
    response: respond(), signedIn: false, refresh: NextResponse.redirect("https://site.test/auth/refresh"),
  }),
}));
const { proxy } = await import("../proxy");
const at = async (path: string) =>
  (await proxy(new NextRequest(new URL(path, "https://site.test")))).headers.get("location");
const SECRET = "0a".repeat(32);

describe("the payment link's address in the proxy", () => {
  it.each([`/pay/link/${SECRET}`, "/pay/link/back", `/pay/link/${SECRET}?try_again`])("%s: open to everybody", async (path) => {
    expect(await at(path)).toBeNull();
  });
  it.each([
    "/pay", "/pay/link", "/pay/other", "/pay/link/back/x", `/pay/link/${SECRET}/x`, `/pay/link/${SECRET}0`,
    `/pay/link/${SECRET.slice(1)}`, `/pay/link/${SECRET.toUpperCase()}`, `/x/pay/link/${SECRET}`,
  ])("%s: sign in", async (path) => {
    expect(await at(path)).toMatch(/\/(login|auth\/refresh)/);
  });
});
