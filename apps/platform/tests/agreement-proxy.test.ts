/**
 * Sign's address in the proxy: exactly /api/agreement/sign passes, after the
 * session was refreshed, with the renewed cookies. Its route answers a
 * signed-out browser itself, in JSON. Everything beside it goes to sign-in.
 */
import { NextRequest, NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const session = vi.hoisted(() => ({ signedIn: false, refresh: false, calls: 0 }));
vi.mock("@mango/db/auth/proxy", () => ({
  refreshSession: async (_request: unknown, respond: () => NextResponse) => {
    session.calls++;
    const response = respond();
    response.cookies.set("session", "renewed");
    return { response, signedIn: session.signedIn, refresh: session.refresh ? NextResponse.redirect("https://site.test/auth/refresh") : null };
  },
}));
const { proxy, config } = await import("../proxy");
const at = (path: string) => proxy(new NextRequest(new URL(path, "https://site.test"), { method: "POST" }));

beforeEach(() => Object.assign(session, { signedIn: false, refresh: false, calls: 0 }));

describe("/api/agreement/sign", () => {
  it.each([[false, false], [true, false], [true, true]])("passes (signed in %s, refresh due %s), refreshed first, the new cookies with it", async (signedIn, refresh) => {
    Object.assign(session, { signedIn, refresh });
    const answer = await at("/api/agreement/sign");
    expect(answer.status).toBe(200);
    expect(answer.headers.get("location")).toBeNull();
    expect(session.calls).toBe(1);
    expect(answer.headers.get("set-cookie")).toContain("session=renewed");
  });
  it.each([
    "/api/agreement/sign/x", "/api/agreement/sign/", "/API/agreement/sign", "/api/agreement/Sign", "/api/agreement/signs", "/api/agreement",
    "/api/agreement/%73ign", "/x/api/agreement/sign", "/shop/orders/1/agreement", "/shop/orders",
  ])("%s goes to sign-in", async (path) => {
    expect((await at(path)).headers.get("location")).toMatch(/\/login/);
  });
  it("the proxy runs for it at all", () => {
    expect(new RegExp(`^${config.matcher[0]}$`).test("/api/agreement/sign")).toBe(true);
  });
});

describe("the agreement by link", () => {
  it.each(["/agreement", "/agreement/read", "/agreement/sign"])("%s opens without a sign-in", async (path) => {
    const answer = await at(path);
    expect([answer.status, answer.headers.get("location")]).toEqual([200, null]);
  });
  it.each(["/agreements", "/agreementx", "/shop/agreement", "/shop/orders/1/agreement"])("%s goes to sign-in", async (path) => {
    expect((await at(path)).headers.get("location")).toMatch(/\/login/);
  });
});
