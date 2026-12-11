/**
 * The public key set's path (/.well-known/jwks/<version>.json, neon-move-plan
 * §8b.7) must answer 200 with no redirect: Neon counts a redirect as a failed
 * read and then refuses every key from that address (T2). The proxy is the
 * one place here that redirects (signed-out visitors go to /login), so:
 *
 * - its matcher leaves out any path with an extension, so it never runs for
 *   the file at all (checked here by compiling the matcher as a plain
 *   regular expression, which it is, anchored as Next anchors it);
 * - and if a matcher change ever let it run, `publicPaths` passes the path
 *   straight through, before the session is even looked at.
 */
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const refresh = vi.hoisted(() => ({ calls: 0 }));

vi.mock("@mango/db/auth/proxy", async () => {
  const { NextResponse } = await import("next/server");
  return {
    refreshSession: async (_req: unknown, respond: () => unknown) => {
      refresh.calls++;
      void respond;
      return { response: NextResponse.next(), signedIn: false };
    },
  };
});

const { proxy, config } = await import("../proxy");

const at = (path: string) => new NextRequest(new URL(path, "https://site.test"));

beforeEach(() => {
  refresh.calls = 0;
});

const PATHS = [
  "/.well-known/jwks/v1.json",
  "/.well-known/jwks/2026-12a.json",
  "/.well-known/jwks",
  "/.well-known/jwks/",
];

describe("the key file's path in the proxy", () => {
  it.each(PATHS)("%s passes straight through, signed out: no redirect, no session read", async (path) => {
    const res = await proxy(at(path));
    expect(res.status).toBeLessThan(300);
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    expect(refresh.calls).toBe(0);
  });

  it("a signed-out page still goes to /login (the mock works)", async () => {
    const res = await proxy(at("/some-shop/orders"));
    expect(res.status).toBeGreaterThanOrEqual(300);
    expect(res.headers.get("location")).toMatch(/\/login/);
  });

  it("the matcher never runs the proxy for a .json file under .well-known", () => {
    const matcher = new RegExp(`^${config.matcher[0]}$`);
    expect(matcher.test("/.well-known/jwks/v1.json")).toBe(false);
    expect(matcher.test("/some-shop/orders")).toBe(true);
  });
});
