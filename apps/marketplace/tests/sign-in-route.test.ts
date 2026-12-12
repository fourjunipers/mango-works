/**
 * Moto Mangos' own Better Auth instance (step 4.4; C4 items 1, 2 and 4):
 * Better Auth's route at /auth/api passes the proxy signed out, answers 404
 * with the switch off; the brand has its own cookie prefix, its own emails in
 * English and Thai, no address (MW_SITE_URL, read when the instance is built)
 * and the admin role sync, whose rule is the app's own isAdminEmail().
 */
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
vi.mock("@mango/db/auth/proxy", () => ({
  refreshSession: async (_: unknown, respond: () => unknown) => ({
    response: respond(),
    signedIn: false,
  }),
}));

const { proxy } = await import("../proxy");
const route = await import("../app/auth/api/[...all]/route");
const { motoMangosSignIn } = await import("../lib/auth/sign-in");

const at = (path: string, method = "GET") =>
  new NextRequest(new URL(path, "https://moto.test"), { method });

afterEach(() => vi.unstubAllEnvs());

describe("Better Auth's route in the proxy", () => {
  it.each([
    ["/auth/api/sign-in/magic-link", "POST"],
    ["/auth/api/magic-link/verify", "GET"],
    ["/auth/api/callback/google", "GET"],
    ["/auth/api/callback/line", "GET"],
    ["/auth/api/get-session", "GET"],
  ])("%s (%s) is let through signed out: no redirect, no language prefix", async (path, method) => {
    const res = await proxy(at(path, method));
    expect(res.headers.get("location")).toBeNull();
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
    expect(res.status).toBeLessThan(300);
  });
});

describe("the route with the switch off", () => {
  it("answers 404 to GET and POST", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
    expect((await route.GET(at("/auth/api/get-session"))).status).toBe(404);
    expect((await route.POST(at("/auth/api/sign-in/magic-link", "POST"))).status).toBe(404);
  });
});

describe("Moto Mangos' brand", () => {
  it("its own cookie prefix (not the platform's), a sender, and both emails in English and Thai", () => {
    expect(motoMangosSignIn.cookiePrefix).toBe("moto-mangos");
    expect(motoMangosSignIn.appName).toBe("Moto Mangos");
    expect(motoMangosSignIn.from).toContain("@");
    const url = "https://moto.test/auth/confirm?token=t";
    const en = motoMangosSignIn.emails.signInLink({ url, request: new Request(url, { headers: { "accept-language": "en" } }) });
    const th = motoMangosSignIn.emails.signInLink({ url, request: new Request(url, { headers: { cookie: "locale=th" } }) });
    expect(en.subject).toBe("Your Moto Mangos sign-in link");
    expect(th.subject).toBe("ลิงก์เข้าสู่ระบบ Moto Mangos ของคุณ");
    for (const mail of [en, th]) {
      expect(mail.text).toContain(url);
      expect(mail.html).toContain('href="https://moto.test/auth/confirm?token=t"');
    }
    expect(motoMangosSignIn.emails.verifyAddress({ url }).subject).toBe("Confirm your email address");
  });

  it("no address of its own: a bad MW_SITE_URL breaks nothing with the switch off", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
    vi.stubEnv("MW_SITE_URL", "::not an address::");
    const fresh = await import("../lib/auth/sign-in");
    expect("baseURL" in fresh.motoMangosSignIn).toBe(false);
  });

  it("the admin role sync asks ADMIN_EMAILS at each sign-in, through the app's own isAdminEmail()", () => {
    const { isListed } = motoMangosSignIn.adminRoleSync;
    vi.stubEnv("ADMIN_EMAILS", "Boss@Moto.test, second@moto.test");
    expect(isListed("boss@moto.test")).toBe(true);
    expect(isListed(" SECOND@moto.test ")).toBe(true);
    expect(isListed("rider@moto.test")).toBe(false);
    expect(isListed(null)).toBe(false);
    vi.stubEnv("ADMIN_EMAILS", "");
    expect(isListed("boss@moto.test")).toBe(false);
  });
});

// Step 4.5, carried from Fable's review of 4.4: EMAIL_FROM is checked only
// when the instance is built (packages/db checkBrand), never at module load.
// The brand is registered when the proxy, instrumentation and the route load,
// so with the switch off a sender with no @ must break none of them, nor any
// page behind the proxy.
describe("a bad EMAIL_FROM with the switch off (step 4.5)", () => {
  it("the proxy, instrumentation and the route load, and pages answer", async () => {
    vi.resetModules();
    (globalThis as { __mwSignInBrand?: unknown }).__mwSignInBrand = undefined;
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
    vi.stubEnv("EMAIL_FROM", "Moto Mangos with no address");
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    const fresh = await import("../proxy");
    const instrumentation = await import("../instrumentation");
    await expect(instrumentation.register()).resolves.toBeUndefined();
    const freshRoute = await import("../app/auth/api/[...all]/route");
    const { motoMangosSignIn: brand } = await import("../lib/auth/sign-in");
    expect(brand.from).toBe("Moto Mangos with no address");
    for (const path of ["/", "/en", "/th/login", "/en/account", "/admin"]) {
      const res = await fresh.proxy(at(path));
      expect(res.status).toBeLessThan(500);
    }
    expect((await freshRoute.GET(at("/auth/api/get-session"))).status).toBe(404);
  });
});
