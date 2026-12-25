/**
 * Neon step 5.8 (Mark's option B, 13 Dec 2026): with the switch on, the
 * proxy reads cookies only. Netlify runs proxy.ts as an Edge Function
 * (Deno), where nobody has proved pg works, so nothing here may reach the
 * database: pg, the Better Auth instance and its registry are mocked to fail
 * the test if they are so much as loaded.
 *
 *   - a valid, fresh cookie cache with its session cookie: signed in;
 *   - no session cookie: signed out (the app sends the visitor to /login);
 *   - a session cookie whose cache is missing, expired, or doesn't check
 *     (any tampering, another brand's prefix or secret, PR 188's trailing
 *     "=" or white space): a GET page navigation is sent through
 *     /auth/refresh on Node; anything else (any other method, a Server
 *     Action, an RSC fetch or prefetch) passes through with no redirect;
 *   - /auth/* is never read at all.
 *
 * The cookies are made here the way Better Auth 1.7.28 makes them (the
 * compact cache of setCookieCache, better-call's signed session cookie).
 * The built-apps browser test checks the same against the app's real ones.
 */
import { createHmac } from "node:crypto";
import { NextRequest, NextResponse } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Its own limit: the first test here loads the sign-in library.
vi.setConfig({ testTimeout: 30_000 });

const touched = vi.hoisted(() => [] as string[]);

vi.mock("pg", () => {
  touched.push("pg");
  throw new Error("the proxy loaded pg");
});
vi.mock("./registry", () => {
  touched.push("registry");
  throw new Error("the proxy loaded the Better Auth registry");
});
vi.mock("./instance", () => {
  touched.push("instance");
  throw new Error("the proxy loaded the Better Auth instance");
});
vi.mock("../../direct/index", () => {
  touched.push("direct");
  throw new Error("the proxy loaded @mango/db/direct");
});

const { refreshSession } = await import("../proxy");
const { configureSignIn } = await import("./brand-registry");
const { resetBrandForTests } = await import("./brand-registry");

// Test values only, made up here (never a real secret).
const SECRET = "proxy-path-test-secret-0123456789abcdef";
const OTHER_SECRET = "another-app-test-secret-0123456789abcdef";
const PREFIX = "mw-platform";
const SITE = "http://localhost:3000";
const TOKEN = "SessTok3nForTheProxyPathTest0001";

const brand = (cookiePrefix: string) => ({
  appName: "Test",
  cookiePrefix,
  from: "Test <a@example.test>",
  emails: {
    verifyAddress: () => ({ subject: "s", html: "h", text: "t" }),
    signInLink: () => ({ subject: "s", html: "h", text: "t" }),
  },
});

const b64url = (s: string | Buffer) => Buffer.from(s).toString("base64url");

/** better-call's signed cookie: encodeURIComponent(value + "." + base64 HMAC). */
function sessionCookie(token = TOKEN, secret = SECRET) {
  const signature = createHmac("sha256", secret).update(token).digest("base64");
  return encodeURIComponent(`${token}.${signature}`);
}

type CacheOptions = {
  secret?: string;
  token?: string;
  /** When the cache runs out (ms since 1970). Default: in 5 minutes. */
  expiresAt?: number;
  /** When the session itself runs out. Default: in 7 days. */
  sessionExpiresAt?: number;
  /** Changes the signature text after signing. */
  signature?: (s: string) => string;
  version?: string;
};

/** Better Auth's compact cache (setCookieCache, strategy "compact"). */
function cacheCookie(options: CacheOptions = {}) {
  const now = Date.now();
  const sessionData = {
    session: {
      id: "s-1",
      token: options.token ?? TOKEN,
      userId: "u-1",
      expiresAt: new Date(
        options.sessionExpiresAt ?? now + 7 * 86_400_000,
      ).toISOString(),
      createdAt: new Date(now - 60_000).toISOString(),
      updatedAt: new Date(now - 60_000).toISOString(),
      ipAddress: "",
      userAgent: "",
    },
    user: {
      id: "u-1",
      email: "a@example.test",
      emailVerified: true,
      name: "A",
      image: null,
      createdAt: new Date(now - 86_400_000).toISOString(),
      updatedAt: new Date(now - 86_400_000).toISOString(),
    },
    updatedAt: now,
    version: options.version ?? "1",
  };
  const expiresAt = options.expiresAt ?? now + 300_000;
  let signature = createHmac("sha256", options.secret ?? SECRET)
    .update(JSON.stringify({ ...sessionData, expiresAt }))
    .digest("base64url");
  if (options.signature) signature = options.signature(signature);
  return b64url(JSON.stringify({ session: sessionData, expiresAt, signature }));
}

function request(
  path: string,
  cookies: Record<string, string>,
  init: { method?: string; headers?: Record<string, string> } = {},
) {
  const cookie = Object.entries(cookies)
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  return new NextRequest(`${SITE}${path}`, {
    method: init.method ?? "GET",
    // A browser's page navigation, unless the test says otherwise.
    headers: {
      ...(cookie ? { cookie } : {}),
      "sec-fetch-mode": "navigate",
      "sec-fetch-dest": "document",
      ...init.headers,
    },
  });
}

const signedInCookies = (cache = cacheCookie(), prefix = PREFIX) => ({
  [`${prefix}.session_token`]: sessionCookie(),
  [`${prefix}.session_data`]: cache,
});

async function check(req: NextRequest) {
  const first = NextResponse.next();
  const out = await refreshSession(req, () => first);
  return { ...out, first };
}

beforeEach(() => {
  vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
  vi.stubEnv("MW_BETTER_AUTH_SECRET", SECRET);
  vi.stubEnv("MW_SITE_URL", SITE);
  // Would be read only if the instance were built (it must not be).
  vi.stubEnv(
    "MW_BETTER_AUTH_DATABASE_URL",
    "postgres://nobody@127.0.0.1:1/none",
  );
  resetBrandForTests();
  configureSignIn(brand(PREFIX));
});

afterEach(() => {
  // Nothing of the database was loaded, whatever the test did.
  expect(touched).toEqual([]);
  vi.unstubAllEnvs();
});

/** What a stale or failed cache gives: refresh for a page, pass otherwise. */
async function expectRefreshForPage(cookies: Record<string, string>) {
  const page = await check(request("/bsr/orders?x=1", cookies));
  expect(page.signedIn).toBe(true);
  expect(page.refresh).not.toBeNull();
  expect(page.refresh!.status).toBe(307);
  const to = new URL(page.refresh!.headers.get("location")!);
  expect(to.origin).toBe(SITE);
  expect(to.pathname).toBe("/auth/refresh");
  expect(to.searchParams.get("next")).toBe("/bsr/orders?x=1");
  expect(page.refresh!.headers.get("cache-control")).toBe("no-store");
  // A navigation a service worker passes on (Chrome: dest "empty") is a page too.
  const viaWorker = await check(
    request("/bsr/orders?x=1", cookies, {
      headers: { "sec-fetch-dest": "empty" },
    }),
  );
  expect(viaWorker.refresh?.headers.get("location")).toBe(
    page.refresh!.headers.get("location"),
  );

  for (const [method, headers] of [
    ["POST", {}],
    ["HEAD", {}],
    ["GET", { rsc: "1" }],
    ["GET", { "next-router-prefetch": "1" }],
    ["POST", { "next-action": "abc123" }],
    ["GET", { "next-action": "abc123" }],
    // What Next 16 hands the proxy for a router fetch or prefetch: the RSC
    // headers and _rsc stripped (next/dist/server/web/adapter.js), the
    // browser's Fetch Metadata kept.
    ["GET", { "sec-fetch-mode": "cors", "sec-fetch-dest": "empty" }],
    ["GET", { "sec-fetch-mode": "no-cors", "sec-fetch-dest": "empty" }],
    // No Fetch Metadata at all (not a browser we can read): never redirected.
    ["GET", { "sec-fetch-mode": "", "sec-fetch-dest": "" }],
  ] as const) {
    const other = await check(
      request("/bsr/orders", cookies, { method, headers }),
    );
    expect(other.signedIn, `${method} ${JSON.stringify(headers)}`).toBe(true);
    expect(other.refresh, `${method} ${JSON.stringify(headers)}`).toBeNull();
    expect(other.response).toBe(other.first);
  }
}

describe("the proxy with the switch on reads cookies only", () => {
  it("a valid, fresh cache: signed in, passed through, no refresh, nothing of the database loaded", async () => {
    const out = await check(request("/bsr/orders", signedInCookies()));
    expect(out.signedIn).toBe(true);
    expect(out.refresh).toBeNull();
    expect(out.response).toBe(out.first);
    // The proxy writes no cookie of its own.
    expect(out.response.headers.getSetCookie()).toEqual([]);
  });

  it("a valid cache in chunks (name.0, name.1) is read as Better Auth writes it", async () => {
    const cache = cacheCookie();
    const out = await check(
      request("/bsr/orders", {
        [`${PREFIX}.session_token`]: sessionCookie(),
        [`${PREFIX}.session_data.0`]: cache.slice(0, 100),
        [`${PREFIX}.session_data.1`]: cache.slice(100),
      }),
    );
    expect(out.signedIn).toBe(true);
    expect(out.refresh).toBeNull();
  });

  it("on an https site the cookies carry __Secure-, and only those count", async () => {
    vi.stubEnv("MW_SITE_URL", "https://platform.example.test");
    const secure = {
      [`__Secure-${PREFIX}.session_token`]: sessionCookie(),
      [`__Secure-${PREFIX}.session_data`]: cacheCookie(),
    };
    const ok = await check(request("/", secure));
    expect(ok.signedIn).toBe(true);
    expect(ok.refresh).toBeNull();
    // The plain names on an https site: the cache is not the one Node writes.
    await expectRefreshForPage(signedInCookies());
  });

  it("no session cookie: signed out (a cache alone is not a session)", async () => {
    const cases: Record<string, string>[] = [
      {},
      { [`${PREFIX}.session_data`]: cacheCookie() },
      { "other.session_token": sessionCookie() },
    ];
    for (const cookies of cases) {
      const out = await check(request("/bsr/orders", cookies));
      expect(out.signedIn).toBe(false);
      expect(out.refresh).toBeNull();
    }
  });

  it("a session cookie with no cache: refresh for a page, pass for the rest", async () => {
    await expectRefreshForPage({
      [`${PREFIX}.session_token`]: sessionCookie(),
    });
  });

  it("an expired cache: refresh", async () => {
    await expectRefreshForPage(
      signedInCookies(cacheCookie({ expiresAt: Date.now() - 1000 })),
    );
  });

  it("a cache whose session has run out: refresh", async () => {
    await expectRefreshForPage(
      signedInCookies(cacheCookie({ sessionExpiresAt: Date.now() - 1000 })),
    );
  });

  it("a tampered cache: refresh", async () => {
    const good = cacheCookie();
    const payload = JSON.parse(Buffer.from(good, "base64url").toString());
    payload.session.user.id = "u-2";
    await expectRefreshForPage(
      signedInCookies(b64url(JSON.stringify(payload))),
    );
    // A changed signature, its last character, or none at all.
    await expectRefreshForPage(
      signedInCookies(
        cacheCookie({
          signature: (s) => `${s[0] === "A" ? "B" : "A"}${s.slice(1)}`,
        }),
      ),
    );
    await expectRefreshForPage(
      signedInCookies(cacheCookie({ signature: () => "" })),
    );
    // Not base64, not JSON.
    await expectRefreshForPage(signedInCookies("not-a-cache"));
    await expectRefreshForPage(signedInCookies("%%%"));
  });

  it("PR 188's lesson: a trailing '=' or white space in the cache's signature never counts as signed in", async () => {
    for (const signature of [
      (s: string) => `${s}=`,
      (s: string) => `${s}==`,
      (s: string) => `${s}=junk`,
      (s: string) => `${s} `,
      (s: string) => ` ${s}`,
      (s: string) => `${s.slice(0, 20)} ${s.slice(20)}`,
      (s: string) => `${s}\n`,
      (s: string) => `${s}\t`,
    ])
      await expectRefreshForPage(signedInCookies(cacheCookie({ signature })));
  });

  it("the same lesson on the cookie's own value: a trailing '=' (raw or %3D) or white space", async () => {
    const good = cacheCookie();
    for (const cache of [
      `${good}=`,
      `${good}%3D`,
      `${good}=junk`,
      `"${good}"`,
      `${good}%20`,
    ])
      await expectRefreshForPage(signedInCookies(cache));
  });

  it("a non-canonical last character in the signature (same bytes in a lenient decoder): refresh", async () => {
    const good = cacheCookie();
    const payload = JSON.parse(Buffer.from(good, "base64url").toString());
    const sig: string = payload.signature;
    const alphabet =
      "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    const last = alphabet.indexOf(sig.at(-1)!);
    payload.signature = sig.slice(0, -1) + alphabet[last | 1];
    expect(payload.signature).not.toBe(sig);
    await expectRefreshForPage(
      signedInCookies(b64url(JSON.stringify(payload))),
    );
  });

  it("a cache from another brand's prefix, or signed with another app's secret: refresh", async () => {
    // Moto Mangos' cookies, sent to the platform: no platform session cookie.
    const other = await check(
      request("/bsr/orders", signedInCookies(cacheCookie(), "moto-mangos")),
    );
    expect(other.signedIn).toBe(false);
    // The platform's session cookie, Moto Mangos' cache beside it.
    await expectRefreshForPage({
      [`${PREFIX}.session_token`]: sessionCookie(),
      "moto-mangos.session_data": cacheCookie(),
    });
    // Our names, another app's secret.
    await expectRefreshForPage(
      signedInCookies(cacheCookie({ secret: OTHER_SECRET })),
    );
  });

  it("a cache of another session, or a session cookie not in better-call's form: refresh", async () => {
    await expectRefreshForPage(
      signedInCookies(
        cacheCookie({ token: "AnotherSessionToken0000000000001" }),
      ),
    );
    await expectRefreshForPage({
      [`${PREFIX}.session_token`]: encodeURIComponent(TOKEN),
      [`${PREFIX}.session_data`]: cacheCookie(),
    });
    // A trailing character after the session cookie's signature.
    await expectRefreshForPage({
      [`${PREFIX}.session_token`]: `${sessionCookie()}%3D`,
      [`${PREFIX}.session_data`]: cacheCookie(),
    });
  });

  it("a cache of another version: refresh", async () => {
    await expectRefreshForPage(signedInCookies(cacheCookie({ version: "2" })));
  });

  it("the same cookie twice: refresh (which one Node would read is not ours to guess)", async () => {
    const req = new NextRequest(`${SITE}/bsr/orders`, {
      headers: {
        cookie: `${PREFIX}.session_token=${sessionCookie()}; ${PREFIX}.session_data=${cacheCookie()}; ${PREFIX}.session_data=${cacheCookie()}`,
        "sec-fetch-mode": "navigate",
        "sec-fetch-dest": "document",
      },
    });
    const out = await check(req);
    expect(out.refresh).not.toBeNull();
  });

  it("with no secret, a short one or no site address the cache can't be checked: refresh, never signed in by it", async () => {
    for (const [name, value] of [
      ["MW_BETTER_AUTH_SECRET", ""],
      ["MW_BETTER_AUTH_SECRET", "short"],
      ["MW_SITE_URL", ""],
      ["MW_SITE_URL", "not an address"],
    ] as const) {
      vi.stubEnv("MW_BETTER_AUTH_SECRET", SECRET);
      vi.stubEnv("MW_SITE_URL", SITE);
      vi.stubEnv(name, value);
      const out = await check(request("/bsr/orders", signedInCookies()));
      expect(out.refresh, `${name}=${value}`).not.toBeNull();
    }
  });

  it("/auth/* is skipped: no session read, never a refresh, whatever the cookies", async () => {
    for (const path of [
      "/auth",
      "/auth/api/verify-email?token=x",
      "/auth/refresh?next=/",
      "/auth/confirm",
    ]) {
      for (const cookies of [
        {},
        signedInCookies(),
        { [`${PREFIX}.session_token`]: sessionCookie() },
      ]) {
        const first = NextResponse.next();
        const out = await refreshSession(request(path, cookies), () => first);
        expect(out.refresh).toBeNull();
        expect(out.response).toBe(first);
        expect(out.response.headers.getSetCookie()).toEqual([]);
      }
    }
  });

  it("a brand that isn't registered: signed out (nothing to read the cookies by)", async () => {
    resetBrandForTests();
    const out = await check(request("/bsr/orders", signedInCookies()));
    expect(out.signedIn).toBe(false);
    expect(out.refresh).toBeNull();
  });
});

/**
 * The refresh hop is bounded (coordinator's fix to PR 194): /auth/refresh
 * sets mw-refreshed (30 seconds) when it found a session. Should the proxy
 * never be able to check the cache Node sets (MW_BETTER_AUTH_SECRET missing,
 * short or another on the Edge; MW_SITE_URL's scheme giving the wrong
 * __Secure- name; the route unable to set cookies), a page with the marker
 * passes through instead of looping proxy -> /auth/refresh -> page until the
 * browser gives up. Forging the marker gains only the pass-through every
 * non-navigation already gets: the page checks on Node, RLS guards the data.
 */
describe("the mw-refreshed marker bounds the refresh hop", () => {
  const marked = (cookies: Record<string, string>) => ({
    ...cookies,
    "mw-refreshed": "1",
  });
  const noCache = () => ({ [`${PREFIX}.session_token`]: sessionCookie() });

  it("a refresh verdict on a page navigation with the marker: passed through, signed in, no refresh", async () => {
    for (const cookies of [
      noCache(),
      signedInCookies(cacheCookie({ expiresAt: Date.now() - 1_000 })),
      signedInCookies(cacheCookie({ secret: OTHER_SECRET })),
    ]) {
      const out = await check(request("/bsr/orders?x=1", marked(cookies)));
      expect(out.signedIn).toBe(true);
      expect(out.refresh).toBeNull();
      expect(out.response).toBe(out.first);
    }
  });

  it("the same without the marker: refresh, as before", async () => {
    const out = await check(request("/bsr/orders?x=1", noCache()));
    expect(out.refresh).not.toBeNull();
  });

  it("the marker with no session cookie: still signed out", async () => {
    const cases: Record<string, string>[] = [
      { "mw-refreshed": "1" },
      { [`${PREFIX}.session_data`]: cacheCookie(), "mw-refreshed": "1" },
    ];
    for (const cookies of cases) {
      const out = await check(request("/bsr/orders", cookies));
      expect(out.signedIn).toBe(false);
      expect(out.refresh).toBeNull();
    }
  });

  it("the marker on a fresh, valid cache: signed in as before", async () => {
    const out = await check(request("/bsr/orders", marked(signedInCookies())));
    expect(out.signedIn).toBe(true);
    expect(out.refresh).toBeNull();
    expect(out.response).toBe(out.first);
  });

  it("the marker under another name or the old prefix's name does not count", async () => {
    for (const name of [
      "mw-refreshed2",
      `${PREFIX}.mw-refreshed`,
      "MW-REFRESHED",
    ]) {
      const out = await check(
        request("/bsr/orders", { ...noCache(), [name]: "1" }),
      );
      expect(out.refresh, name).not.toBeNull();
    }
  });

  it("the loop case: no secret on the Edge, the route's marker ends the hop on the second visit", async () => {
    vi.stubEnv("MW_BETTER_AUTH_SECRET", "");
    // First visit: the Edge can't check the cache Node set, so a refresh.
    const first = await check(request("/bsr/orders", signedInCookies()));
    expect(first.refresh).not.toBeNull();
    // What the route answers when the session read succeeds (its helper).
    const { setRefreshedMarker } = await import("../proxy");
    const routeAnswer = NextResponse.redirect(new URL("/bsr/orders", SITE));
    setRefreshedMarker(routeAnswer);
    const set = routeAnswer.cookies.getAll().map((c) => [c.name, c.value]);
    // Second visit with the route's cookies: passed through, no second refresh.
    const second = await check(
      request("/bsr/orders", {
        ...signedInCookies(),
        ...Object.fromEntries(set),
      }),
    );
    expect(second.signedIn).toBe(true);
    expect(second.refresh).toBeNull();
  });
});
