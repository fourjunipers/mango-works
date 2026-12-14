/**
 * Better Auth's route (step 4.3; C4 item 1): mounted at /auth/api (its
 * basePath), under the proxy's `auth` public path, so a signed-out
 * visitor's sign-in request reaches it rather than being sent to /login.
 * With the switch off it answers 404. The platform's brand is registered
 * by the modules that need it (instrumentation, proxy, the route).
 */
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@mango/db/auth/proxy", async () => {
  const { NextResponse } = await import("next/server");
  return {
    refreshSession: async () => ({ response: NextResponse.next(), signedIn: false }),
  };
});
vi.mock("server-only", () => ({}));

const { proxy } = await import("../proxy");
const route = await import("../app/auth/api/[...all]/route");
const { platformSignIn } = await import("../lib/auth/sign-in");

const at = (path: string, method = "GET") =>
  new NextRequest(new URL(path, "https://site.test"), { method });

afterEach(() => vi.unstubAllEnvs());

describe("Better Auth's route in the proxy", () => {
  it.each([
    ["/auth/api/sign-in/email", "POST"],
    ["/auth/api/sign-in/magic-link", "POST"],
    ["/auth/api/verify-email", "GET"],
    ["/auth/api/callback/google", "GET"],
    ["/auth/api/callback/line", "GET"],
  ])("%s (%s) is let through signed out: no redirect to /login", async (path, method) => {
    const res = await proxy(at(path, method));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBeLessThan(300);
  });
});

describe("the route with the switch off", () => {
  it("answers 404 to GET and POST", async () => {
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
    expect((await route.GET(at("/auth/api/get-session"))).status).toBe(404);
    expect((await route.POST(at("/auth/api/sign-in/email", "POST"))).status).toBe(404);
  });
});

describe("the platform's brand", () => {
  it("its own cookie prefix, an origin, a sender, and both emails in English and Thai", async () => {
    expect(platformSignIn.cookiePrefix).toBe("mw-platform");
    const url = "https://site.test/auth/confirm?token=t";
    const en = platformSignIn.emails.signInLink({ url, request: new Request(url, { headers: { "accept-language": "en" } }) });
    const th = platformSignIn.emails.signInLink({ url, request: new Request(url, { headers: { cookie: "mw_locale=th" } }) });
    expect(en.subject).toBe("Your Mango Works sign-in link");
    expect(th.subject).toBe("ลิงก์เข้าสู่ระบบ Mango Works ของคุณ");
    for (const mail of [en, th]) {
      expect(mail.text).toContain(url);
      expect(mail.html).toContain('href="https://site.test/auth/confirm?token=t"');
    }
    expect(platformSignIn.emails.verifyAddress({ url }).subject).toBe("Confirm your email address");
  });
});

describe("the address (step 4.4, carried fix c)", () => {
  it("is not the brand's: the instance reads MW_SITE_URL when it is built (switch on), so a bad value breaks nothing with the switch off", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
    vi.stubEnv("MW_SITE_URL", "::not an address::");
    vi.stubEnv("CONTEXT", "");
    vi.stubEnv("DEPLOY_PRIME_URL", "");
    const fresh = await import("../lib/auth/sign-in");
    expect("baseURL" in fresh.platformSignIn).toBe(false);
  });

  it("no admin role sync on the platform's instance (Moto Mangos only)", () => {
    expect("adminRoleSync" in platformSignIn).toBe(false);
  });
});

// Step 4.5, carried from Fable's review of 4.4: EMAIL_FROM is checked only
// when the instance is built (packages/db checkBrand), never at module load.
// The brand is registered when the proxy, instrumentation and the route load,
// so with the switch off a sender with no @ must break none of them, nor any
// page behind the proxy.
describe("a bad EMAIL_FROM with the switch off (step 4.5)", () => {
  // #236: the first cold import of @sentry/nextjs, through ../instrumentation (about 1.2-1.5 s alone, more under load).
  it("the proxy, instrumentation and the route load, and pages answer", { timeout: 30_000 }, async () => {
    vi.resetModules();
    (globalThis as { __mwSignInBrand?: unknown }).__mwSignInBrand = undefined;
    vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "");
    vi.stubEnv("EMAIL_FROM", "Mango Works with no address");
    vi.stubEnv("NEXT_RUNTIME", "nodejs");
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "");
    const fresh = await import("../proxy");
    const instrumentation = await import("../instrumentation");
    await expect(instrumentation.register()).resolves.toBeUndefined();
    const freshRoute = await import("../app/auth/api/[...all]/route");
    const { platformSignIn: brand } = await import("../lib/auth/sign-in");
    expect(brand.from).toBe("Mango Works with no address");
    for (const path of ["/", "/login", "/dashboard", "/settings"]) {
      const res = await fresh.proxy(at(path));
      expect(res.status).toBeLessThan(500);
    }
    expect((await freshRoute.GET(at("/auth/api/get-session"))).status).toBe(404);
  });
});
