// Step 4.5 (neon-move-plan.md §8b.9 row 4.5): Google and LINE through the
// sign-in helper with the switch on, against the new stack. A real Better
// Auth instance (packages/db's configuration, with Google and LINE secrets
// made up for the test) connects as better_auth_login to the stack's own
// database. Google's and LINE's token endpoints are fakes: the test's fetch
// answers them with an ID token the test makes (LINE's signed HS256 with the
// channel secret, as LINE signs one), and refuses any other outside call, so
// nothing here reaches Google or LINE.
//
// What it pins:
//   - each provider's callback address is under the app's /auth/api, and
//     Moto Mangos' bot_prompt reaches LINE's authorize address
//     (additionalParams);
//   - a LINE ID token with a wrong signature signs nobody in (our HS256
//     check);
//   - every LINE user gets the .invalid placeholder in Better Auth's table
//     and null in ours, also when LINE names an email, and no mail is sent
//     to it;
//   - accounts are joined by email only when the provider says the email is
//     verified, never for LINE, and only when the existing user's email is
//     verified too (Fable's note A);
//   - an address ending in .invalid is refused at email sign-up, the email
//     link, password reset and a change of email, and no mail goes to one
//     (Fable's note B);
//   - a LINE user who has a real email keeps it on the next LINE sign-in;
//   - accounts are made by email link, Google and LINE only; a proven address
//     ends every password and session made before the proof; change of email
//     is off; the providers' tokens are not stored.
import { createHmac, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { addPasswordUser } from "../testing/password-user.ts";
import { migrate, stackUrl, withClient } from "./helpers.mts";

// ---------------------------------------------------------------- the jar

const jar = new Map<string, string>();
const BASE = "http://platform.test";

/** Every request from an address of its own: the limits on tries count by it (tries.ts). */
const byte = () => Math.floor(Math.random() * 256);
const anAddress = () => `10.${byte()}.${byte()}.${byte()}`;
const cookieHeader = () => [...jar].map(([n, v]) => `${n}=${v}`).join("; ");

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () => new Headers({ origin: BASE, cookie: cookieHeader() }),
  cookies: async () => ({
    get: (name: string) =>
      jar.has(name) ? { name, value: jar.get(name)! } : undefined,
    getAll: () => [...jar].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string, options?: { maxAge?: number }) => {
      if (options?.maxAge === 0 || value === "") jar.delete(name);
      else jar.set(name, value);
    },
  }),
}));

function keepCookies(response: Response) {
  for (const line of response.headers.getSetCookie()) {
    const [pair, ...attributes] = line.split(";");
    const at = pair.indexOf("=");
    const name = pair.slice(0, at).trim();
    const value = pair.slice(at + 1).trim();
    const gone = attributes.some((a) => /^\s*max-age=0\s*$/i.test(a));
    if (gone || value === "") jar.delete(name);
    else jar.set(name, value);
  }
}

// ---------------------------------------------------------------- fakes

const GOOGLE = { clientId: "google-client.test", clientSecret: "google-secret-for-tests" };
const LINE = { channelId: "2000000001", channelSecret: "line-channel-secret-for-tests" };
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const LINE_TOKEN = "https://api.line.me/oauth2/v2.1/token";

const b64url = (value: string) => Buffer.from(value).toString("base64url");
const now = () => Math.floor(Date.now() / 1000);

/** What the fake token endpoints hand back next, per provider. */
const nextIdToken: { google?: string; line?: string } = {};
const outsideCalls: string[] = [];

function googleIdToken(claims: { sub: string; email: string; email_verified?: unknown }) {
  // Better Auth's Google provider decodes the token it gets from Google's
  // token endpoint over TLS; it does not check this signature.
  const header = b64url(JSON.stringify({ alg: "RS256", kid: "test", typ: "JWT" }));
  const payload = b64url(
    JSON.stringify({
      iss: "https://accounts.google.com",
      aud: GOOGLE.clientId,
      exp: now() + 3600,
      iat: now(),
      name: "Google Person",
      ...claims,
    }),
  );
  return `${header}.${payload}.c2lnbmF0dXJl`;
}

function lineIdToken(claims: Record<string, unknown>, secret = LINE.channelSecret) {
  const header = b64url(JSON.stringify({ typ: "JWT", alg: "HS256" }));
  const payload = b64url(
    JSON.stringify({
      iss: "https://access.line.me",
      aud: LINE.channelId,
      exp: now() + 3600,
      iat: now(),
      amr: ["linesso"],
      name: "LINE Person",
      ...claims,
    }),
  );
  const sig = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

function tokenResponse(idToken: string | undefined) {
  if (!idToken) return new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 });
  return new Response(
    JSON.stringify({
      access_token: `at-${randomUUID()}`,
      token_type: "Bearer",
      expires_in: 3600,
      scope: "openid profile email",
      id_token: idToken,
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

// ---------------------------------------------------------------- setup

const realFetch = globalThis.fetch;
const login = (() => {
  const u = new URL(stackUrl());
  u.username = "better_auth_login";
  u.password = process.env.MW_STACK_BETTER_AUTH_PASSWORD ?? "better-auth-local";
  return u.toString();
})();

function stackPrivateKey(): string {
  const file = process.env.MW_STACK_KEYS_FILE ?? join(import.meta.dirname, ".env");
  const line = readFileSync(file, "utf8")
    .split(/\r?\n/)
    .find((l) => l.startsWith("MW_STACK_JWT_PRIVATE_KEY='"));
  if (!line) throw new Error("No stack key: start the stack with npm run stack:up -w @mango/db");
  return line.slice("MW_STACK_JWT_PRIVATE_KEY='".length, -1);
}

const brand = {
  appName: "Social sign-in test",
  baseURL: BASE,
  cookiePrefix: "mw-social-test",
  from: "Social test <sign-in@example.test>",
  emails: {
    verifyAddress: ({ url }: { url: string }) => ({
      subject: "Confirm your address",
      text: url,
      html: `<a href="${url}">Confirm</a>`,
    }),
    signInLink: ({ url }: { url: string }) => ({
      subject: "Your sign-in link",
      text: url,
      html: `<a href="${url}">Sign in</a>`,
    }),
  },
};

let pool: pg.Pool;
let checkPool: pg.Pool;
let helper: typeof import("../src/auth/server.ts");
let browser: typeof import("../src/auth/browser.ts");
let mail: typeof import("../src/auth/better-auth/mail.ts");
let auth: import("../src/auth/better-auth/instance.ts").BetterAuthInstance;

const tag = randomUUID().replaceAll("-", "").slice(0, 10);
const emailFor = (what: string) => `s45-${what}-${tag}@example.test`;
/** A LINE sub for this run: U + letters and digits, as LINE's are. */
const subFor = (what: string) => `U${tag}${what.replaceAll(/[^a-z0-9]/gi, "")}`;
const PASSWORD = "correct horse battery staple";
const assigned: string[] = [];
/** The instance's secret: the tests below sign change-of-email links with it. */
const SECRET = randomBytes(32).toString("hex");

beforeAll(async () => {
  await migrate(stackUrl());
  vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
  vi.stubEnv("MW_SIGN_IN_EMAIL", "capture");
  vi.stubEnv("MW_JWT_PRIVATE_KEY", stackPrivateKey());
  vi.stubGlobal("window", { location: { assign: (url: string) => assigned.push(url) } });

  const { createInstance } = await import("../src/auth/better-auth/instance.ts");
  const registry = await import("../src/auth/better-auth/registry.ts");
  mail = await import("../src/auth/better-auth/mail.ts");
  pool = new pg.Pool({ connectionString: login, max: 5 });
  checkPool = new pg.Pool({ connectionString: login, max: 2 });
  auth = createInstance(brand, {
    pool,
    checkPool,
    secret: SECRET,
    mail: mail.captureTransport(),
    providers: { google: GOOGLE, line: LINE },
  });
  registry.useInstanceForTests(auth);
  helper = await import("../src/auth/server.ts");
  browser = await import("../src/auth/browser.ts");

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    if (url.startsWith("/")) {
      const headers = new Headers(init?.headers);
      headers.set("origin", BASE);
      headers.set("x-nf-client-connection-ip", anAddress());
      headers.set("cookie", cookieHeader());
      const response = await auth.handler(new Request(BASE + url, { ...init, headers }));
      keepCookies(response);
      return response;
    }
    if (url === GOOGLE_TOKEN) return tokenResponse(nextIdToken.google);
    if (url === LINE_TOKEN) return tokenResponse(nextIdToken.line);
    if (url.startsWith("http://127.0.0.1") || url.startsWith("http://localhost"))
      return realFetch(input, init);
    // Nothing else leaves the test (no profile endpoint, no LINE verify).
    outsideCalls.push(url);
    return new Response("refused by the test", { status: 599 });
  }) as typeof fetch;
}, 180_000);

afterAll(async () => {
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  await pool?.end();
  await checkPool?.end();
  await withClient(stackUrl(), async (c) => {
    await c.query("begin");
    const { rows } = await c.query<{ id: string }>(
      `select id from better_auth."user" where email like '%' || $1 || '%'
       union select "userId" from better_auth.account where "accountId" like '%' || $1 || '%'`,
      [tag],
    );
    const ids = rows.map((r) => r.id);
    await c.query(`delete from better_auth.verification where value like '%' || $1 || '%' or identifier like '%' || $1 || '%'`, [tag]);
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [ids]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [ids]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [ids]);
    await c.query("commit");
  });
}, 60_000);

beforeEach(() => {
  jar.clear();
  mail.clearCapturedMail();
  assigned.length = 0;
  outsideCalls.length = 0;
  delete nextIdToken.google;
  delete nextIdToken.line;
});

// ---------------------------------------------------------------- steps

const owner = <T extends pg.QueryResultRow>(text: string, values: unknown[] = []) =>
  withClient(stackUrl(), async (c) => (await c.query<T>(text, values)).rows);

const post = (path: string, body: unknown) =>
  fetch(`/auth/api${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

/**
 * A provider sign-in from the browser helper to the callback, as the
 * browser makes it: the helper posts and goes to the provider; the provider
 * comes back to Better Auth's callback with a code; Better Auth exchanges it
 * (the fake endpoint answers with `idToken`) and sends the browser on.
 */
async function providerSignIn(
  provider: "google" | "line",
  idToken: string,
  queryParams?: Record<string, string>,
) {
  nextIdToken[provider] = idToken;
  await browser.signInWithProvider(provider, {
    redirectTo: "/auth/callback",
    ...(queryParams && { queryParams }),
  });
  const authorize = new URL(assigned.at(-1)!);
  const state = authorize.searchParams.get("state");
  const callback = await fetch(
    `/auth/api/callback/${provider}?code=code-${randomUUID()}&state=${encodeURIComponent(state ?? "")}`,
  );
  const location = new URL(callback.headers.get("location") ?? "", BASE);
  return { authorize, status: callback.status, location };
}

/** A /verify-email token as Better Auth signs one (HS256, one hour). */
function signedToken(claims: Record<string, unknown>, secret = SECRET) {
  const header = b64url(JSON.stringify({ alg: "HS256" }));
  const payload = b64url(JSON.stringify({ iat: now(), exp: now() + 3600, ...claims }));
  const sig = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

/**
 * The change-of-email link Better Auth would mail to `target`: the route that
 * asks for one is off, and the rules for following one stay.
 */
const changeLink = (u: { id: string; email: string }, target: string) =>
  `${BASE}/auth/api/verify-email?token=${signedToken({
    email: u.email,
    updateTo: target,
    userId: u.id,
    requestType: "change-email-verification",
  })}&callbackURL=%2F`;

/** Opens a link signed out (a fresh browser), or with the jar's cookies (`inSession`). */
const openLink = (url: string, { inSession = false } = {}) =>
  auth.handler(new Request(url, { headers: { origin: BASE, cookie: inSession ? cookieHeader() : "" } }));

/**
 * Follows the last mail to `to`: signed out by default (a fresh browser), or
 * with the jar's cookies (`inSession`: the device that is signed in).
 */
async function followMail(to: string, { inSession = false } = {}) {
  const sent = mail.capturedMail().filter((m) => m.to === to).at(-1);
  if (!sent) throw new Error(`no mail to ${to}`);
  const saved = new Map(jar);
  if (!inSession) jar.clear();
  const response = await auth.handler(
    new Request(sent.url, { headers: { origin: BASE, cookie: cookieHeader() } }),
  );
  jar.clear();
  for (const [k, v] of saved) jar.set(k, v);
  return response;
}

/** A verified account that brought its password (no route makes one). */
async function verifiedUser(what: string) {
  const email = emailFor(what);
  return { email, id: await addPasswordUser({ email, password: PASSWORD }) };
}

const baUser = async (id: string) =>
  (await owner<{ email: string; emailVerified: boolean }>(
    `select email, "emailVerified" from better_auth."user" where id = $1`,
    [id],
  ))[0];

const accountsOf = async (id: string) =>
  (await owner<{ providerId: string }>(
    `select "providerId" from better_auth.account where "userId" = $1 order by "providerId" collate "C"`,
    [id],
  )).map((r) => r.providerId);

const userOfAccount = async (providerId: string, accountId: string) =>
  (await owner<{ userId: string }>(
    `select "userId" from better_auth.account where "providerId" = $1 and "accountId" = $2`,
    [providerId, accountId],
  ))[0]?.userId ?? null;

const sessionCount = async (id: string) =>
  Number((await owner<{ n: string }>(`select count(*) as n from better_auth."session" where "userId" = $1`, [id]))[0].n);

const ours = async (id: string) =>
  (await owner<{ email: string | null }>("select email from platform.users where id = $1", [id]))[0] ?? null;

const profileEmail = async (id: string) =>
  (await owner<{ email: string | null }>("select email from public.profiles where id = $1", [id]))[0]?.email;

/**
 * A signed-in user whose only account is Google and whose address is not
 * proven. No sign-in makes one; the row is changed by hand for the rules that
 * are to hold all the same.
 */
async function unprovenGoogleUser(sub: string, email: string) {
  const { location } = await providerSignIn("google", googleIdToken({ sub, email, email_verified: true }));
  expect(location.searchParams.get("error")).toBeNull();
  const id = (await userOfAccount("google", sub))!;
  await owner(`update better_auth."user" set "emailVerified" = false where id = $1`, [id]);
  // The cookie cache still says what was true before.
  for (const name of [...jar.keys()]) if (name.includes("session_data")) jar.delete(name);
  return id;
}

const signedIn = () => helper.completeProviderSignIn(new URLSearchParams());

const mailTo = () => mail.capturedMail().map((m) => m.to);

// ---------------------------------------------------------------- tests

describe("the instance's joining rule, as configured", () => {
  it("joins by email only when the provider says verified (no provider trusted by name), the existing email verified too, the same email, no profile copy", () => {
    expect(auth.options.account?.accountLinking).toEqual({
      enabled: true,
      trustedProviders: [],
      requireLocalEmailVerified: true,
      allowDifferentEmails: false,
      updateUserInfoOnLink: false,
    });
  });
});

describe("the callback addresses and LINE's bot_prompt", () => {
  it("Google: Better Auth's callback under the app's /auth/api", async () => {
    await browser.signInWithProvider("google", { redirectTo: "/auth/callback" });
    const authorize = new URL(assigned.at(-1)!);
    expect(authorize.origin + authorize.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(authorize.searchParams.get("redirect_uri")).toBe(`${BASE}/auth/api/callback/google`);
    expect(authorize.searchParams.get("client_id")).toBe(GOOGLE.clientId);
  });

  it("LINE: Better Auth's callback under the app's /auth/api; bot_prompt=aggressive when sent (Moto Mangos), none when not", async () => {
    await browser.signInWithProvider("line", {
      redirectTo: "/auth/callback",
      queryParams: { bot_prompt: "aggressive" },
    });
    const withPrompt = new URL(assigned.at(-1)!);
    expect(withPrompt.origin + withPrompt.pathname).toBe("https://access.line.me/oauth2/v2.1/authorize");
    expect(withPrompt.searchParams.get("redirect_uri")).toBe(`${BASE}/auth/api/callback/line`);
    expect(withPrompt.searchParams.get("client_id")).toBe(LINE.channelId);
    expect(withPrompt.searchParams.get("bot_prompt")).toBe("aggressive");

    await browser.signInWithProvider("line", { redirectTo: "/auth/callback" });
    expect(new URL(assigned.at(-1)!).searchParams.has("bot_prompt")).toBe(false);
  });

  it("no provider ID-token sign-in route: a posted ID token is refused for both", async () => {
    for (const provider of ["google", "line"]) {
      const res = await post("/sign-in/social", {
        provider,
        idToken: { token: provider === "line" ? lineIdToken({ sub: subFor("idt") }) : "x.y.z" },
      });
      // Refused as "not supported" (disableIdTokenSignIn), not as an
      // unknown provider, and with no call to LINE's verify endpoint.
      expect({ status: res.status, code: ((await res.json()) as { code?: string }).code }).toEqual({
        status: 404,
        code: "ID_TOKEN_NOT_SUPPORTED",
      });
    }
    expect(outsideCalls).toEqual([]);
  });
});

describe("Google", () => {
  it("a new user with a verified email: signed in, the email verified in Better Auth's table and ours", async () => {
    const email = emailFor("g-new");
    const sub = `g-${tag}-new`;
    const { location } = await providerSignIn("google", googleIdToken({ sub, email, email_verified: true }));
    expect(location.pathname).toBe("/auth/callback");
    expect(location.searchParams.get("error")).toBeNull();
    const id = await userOfAccount("google", sub);
    expect(id).not.toBeNull();
    expect(await baUser(id!)).toEqual({ email, emailVerified: true });
    expect(await signedIn()).toEqual({ ok: true, user: { id, email, emailVerified: true } });
    expect(await ours(id!)).toEqual({ email });
    expect(outsideCalls).toEqual([]);
  });

  it("joined to an existing verified user when Google says the email is verified", async () => {
    const a = await verifiedUser("g-join");
    const sub = `g-${tag}-join`;
    const { location } = await providerSignIn("google", googleIdToken({ sub, email: a.email, email_verified: true }));
    expect(location.searchParams.get("error")).toBeNull();
    expect(await userOfAccount("google", sub)).toBe(a.id);
    expect(await accountsOf(a.id)).toEqual(["credential", "google"]);
    expect((await signedIn()).user?.id).toBe(a.id);
  });

  // Refused the same way whatever is said, and whoever holds the address:
  // the callback carries an error, which each app shows as its general one.
  describe.each([
    ["false", false],
    ['the text "true"', "true"],
    ["1", 1],
    ["nothing", undefined],
  ])("a sign-in where Google's email_verified is %s is refused, and nothing is written", (said, value) => {
    const what = `g-not-${String(value)}`;
    const refused = (location: URL) => {
      expect(location.pathname).toBe("/auth/callback");
      expect(location.searchParams.get("error")).toBe("unable_to_get_user_info");
    };

    it("a new person: no user, no account, no session, no mail", async () => {
      const email = emailFor(`${what}-new`);
      const sub = `g-${tag}-${what}-new`;
      const { location } = await providerSignIn("google", googleIdToken({ sub, email, email_verified: value }));
      refused(location);
      expect(await owner(`select id from better_auth."user" where email = $1`, [email])).toEqual([]);
      expect(await userOfAccount("google", sub)).toBeNull();
      expect(await signedIn()).toEqual({ ok: false, user: null });
      expect(mailTo()).toEqual([]);
    });

    it("a person whose address is there already: left exactly as they are", async () => {
      const a = await verifiedUser(`${what}-old`);
      const sub = `g-${tag}-${what}-old`;
      const { location } = await providerSignIn("google", googleIdToken({ sub, email: a.email, email_verified: value }));
      refused(location);
      expect(await userOfAccount("google", sub)).toBeNull();
      expect(await accountsOf(a.id)).toEqual(["credential"]);
      expect(await sessionCount(a.id)).toBe(0);
      expect(await baUser(a.id)).toEqual({ email: a.email, emailVerified: true });
      expect(await signedIn()).toEqual({ ok: false, user: null });
    });

    it("a person who signed in with this Google account before: no new session", async () => {
      const email = emailFor(`${what}-again`);
      const sub = `g-${tag}-${what}-again`;
      await providerSignIn("google", googleIdToken({ sub, email, email_verified: true }));
      const id = (await userOfAccount("google", sub))!;
      jar.clear();
      refused((await providerSignIn("google", googleIdToken({ sub, email, email_verified: value }))).location);
      expect(await sessionCount(id)).toBe(1);
      expect(await baUser(id)).toEqual({ email, emailVerified: true });
      expect(await signedIn()).toEqual({ ok: false, user: null });
    });
  });
});

describe("LINE", () => {
  it("a LINE user with no email: the .invalid placeholder in Better Auth's table, null in ours and the profile, never verified, and no mail sent", async () => {
    const sub = subFor("noemail");
    const { location } = await providerSignIn("line", lineIdToken({ sub }));
    expect(location.pathname).toBe("/auth/callback");
    expect(location.searchParams.get("error")).toBeNull();
    const id = await userOfAccount("line", sub);
    expect(id).not.toBeNull();
    expect(await baUser(id!)).toEqual({ email: `${sub.toLowerCase()}@line.invalid`, emailVerified: false });
    expect(await ours(id!)).toEqual({ email: null });
    expect(await profileEmail(id!)).toBeNull();
    expect(await signedIn()).toEqual({ ok: true, user: { id, email: null, emailVerified: false } });
    expect(await helper.getSessionUser()).toEqual({ id, email: null });
    expect(mailTo()).toEqual([]);
    expect(outsideCalls).toEqual([]);
  });

  it("a LINE user with an email: the placeholder all the same, and null in ours", async () => {
    const sub = subFor("withemail");
    const email = emailFor("line-with");
    const { location } = await providerSignIn("line", lineIdToken({ sub, email, email_verified: true }));
    expect(location.searchParams.get("error")).toBeNull();
    const id = await userOfAccount("line", sub);
    expect(await baUser(id!)).toEqual({ email: `${sub.toLowerCase()}@line.invalid`, emailVerified: false });
    expect(await ours(id!)).toEqual({ email: null });
    expect(await profileEmail(id!)).toBeNull();
    expect(mailTo()).toEqual([]);
  });

  it("a wrong signature signs nobody in: no user, no account, no session", async () => {
    const sub = subFor("wrongsig");
    const { location } = await providerSignIn(
      "line",
      lineIdToken({ sub, email: emailFor("wrongsig") }, "not-the-channel-secret"),
    );
    expect(location.pathname).toBe("/auth/callback");
    expect(location.searchParams.get("error")).toBe("unable_to_get_user_info");
    expect(await userOfAccount("line", sub)).toBeNull();
    expect(await owner(`select id from better_auth."user" where email = $1`, [emailFor("wrongsig")])).toEqual([]);
    expect(await signedIn()).toEqual({ ok: false, user: null });
    expect(outsideCalls).toEqual([]);
  });

  it("never joined by email, even to a verified user with the same address: a user of its own", async () => {
    const a = await verifiedUser("l-join");
    const sub = subFor("ljoin");
    const before = await sessionCount(a.id);
    const { location } = await providerSignIn("line", lineIdToken({ sub, email: a.email, email_verified: true }));
    expect(location.searchParams.get("error")).toBeNull();
    const id = await userOfAccount("line", sub);
    expect(id).not.toBe(a.id);
    expect(await accountsOf(a.id)).toEqual(["credential"]);
    expect(await sessionCount(a.id)).toBe(before);
    expect((await signedIn()).user).toEqual({ id, email: null, emailVerified: false });
  });
});

// Fable's note A on PR 177 (plan row 4.5, added 11 Dec 2026): a join by
// email needs the EXISTING user's email verified too. Better Auth 1.7.28
// already refuses this by default (accountLinking.requireLocalEmailVerified
// defaults to true, oauth2/link-account.mjs); the instance sets it anyway.
describe("joining needs the existing user's email verified too (Fable's note A)", () => {
  it("a LINE sign-in that named address e: a later Google sign-in with verified e is another person", async () => {
    const e = emailFor("a-line");
    const lineSub = subFor("aline");
    await providerSignIn("line", lineIdToken({ sub: lineSub, email: e }));
    const earlier = await userOfAccount("line", lineSub);

    jar.clear();
    const googleSub = `g-${tag}-aline`;
    const { location } = await providerSignIn("google", googleIdToken({ sub: googleSub, email: e, email_verified: true }));
    expect(location.searchParams.get("error")).toBeNull();
    const google = await userOfAccount("google", googleSub);
    expect(google).not.toBe(earlier);
    expect(await accountsOf(earlier!)).toEqual(["line"]);
    expect(await sessionCount(earlier!)).toBe(1);
    expect(await signedIn()).toEqual({ ok: true, user: { id: google, email: e, emailVerified: true } });
  });

  it("a LINE account that holds an unproven address: Google's verified sign-in lands in neither, and LINE is left as it is", async () => {
    // No sign-in makes such an account; one written there by hand is guarded.
    const e = emailFor("a-held");
    const lineSub = subFor("aheld");
    await providerSignIn("line", lineIdToken({ sub: lineSub }));
    const earlier = (await userOfAccount("line", lineSub))!;
    await owner(`update better_auth."user" set email = $2 where id = $1`, [earlier, e]);

    jar.clear();
    const googleSub = `g-${tag}-aheld`;
    const { location } = await providerSignIn("google", googleIdToken({ sub: googleSub, email: e, email_verified: true }));
    expect(location.searchParams.get("error")).toBe("account_not_linked");
    expect(await userOfAccount("google", googleSub)).toBeNull();
    expect(await accountsOf(earlier)).toEqual(["line"]);
    expect(await sessionCount(earlier)).toBe(1);
    expect(await signedIn()).toEqual({ ok: false, user: null });
  });
});

// Fable's note B on PR 177: an address ending in .invalid is refused at
// email sign-up, the email link, password reset and a change of email, and
// no mail is ever sent to one.
describe("an address ending in .invalid is refused, and never mailed (Fable's note B)", () => {
  const placeholder = () => `${subFor("b").toLowerCase()}@line.invalid`;
  const refusal = async (res: Response) => ({
    status: res.status,
    code: ((await res.json().catch(() => ({}))) as { code?: string }).code,
  });

  it("at email sign-up", async () => {
    const res = await post("/sign-up/email", { email: placeholder(), password: PASSWORD, name: "X" });
    expect(await refusal(res)).toEqual({ status: 400, code: "placeholder_email" });
    expect(await owner(`select id from better_auth."user" where email = $1`, [placeholder()])).toEqual([]);
    expect(mailTo()).toEqual([]);
  });

  it("at the email link", async () => {
    const res = await post("/sign-in/magic-link", {
      email: "Someone@Example.INVALID",
      callbackURL: "/auth/confirm",
    });
    expect(await refusal(res)).toEqual({ status: 400, code: "placeholder_email" });
    expect(mailTo()).toEqual([]);
  });

  it("at password reset", async () => {
    const res = await post("/request-password-reset", { email: placeholder(), redirectTo: "/" });
    expect(await refusal(res)).toEqual({ status: 400, code: "placeholder_email" });
    expect(mailTo()).toEqual([]);
  });

  it("at a change of email", async () => {
    const a = await verifiedUser("b-change");
    mail.clearCapturedMail();
    expect(await browser.signInWithPassword({ email: a.email, password: PASSWORD })).toEqual({ ok: true });
    const res = await post("/change-email", { newEmail: placeholder(), callbackURL: "/" });
    expect(await refusal(res)).toEqual({ status: 400, code: "placeholder_email" });
    expect(await baUser(a.id)).toEqual({ email: a.email, emailVerified: true });
    expect(mailTo()).toEqual([]);
  });

  it("at a resend of the verification email (a LINE user's own placeholder)", async () => {
    const sub = subFor("bresend");
    await providerSignIn("line", lineIdToken({ sub }));
    const res = await post("/send-verification-email", { email: `${sub.toLowerCase()}@line.invalid` });
    expect(await refusal(res)).toEqual({ status: 400, code: "placeholder_email" });
    expect(mailTo()).toEqual([]);
  });

  it("the transport itself refuses a placeholder recipient, whatever route asked", async () => {
    const sent: string[] = [];
    const guarded = mail.refusePlaceholderRecipients({
      async send(m) {
        sent.push(m.to);
      },
    });
    const one = { subject: "s", text: "t", html: "h", from: "a@example.test" };
    await expect(guarded.send({ ...one, to: placeholder() }, "u")).rejects.toThrow(/placeholder/);
    await expect(guarded.send({ ...one, to: "X@INVALID" }, "u")).rejects.toThrow(/placeholder/);
    await guarded.send({ ...one, to: "real@example.test" }, "u");
    expect(sent).toEqual(["real@example.test"]);
  });
});

describe("a LINE user who has set a real email keeps it", () => {
  it("their next LINE sign-in (with no email, or another one) never puts the placeholder back", async () => {
    const sub = subFor("keeps");
    await providerSignIn("line", lineIdToken({ sub }));
    const id = (await userOfAccount("line", sub))!;
    expect((await baUser(id)).email).toBe(`${sub.toLowerCase()}@line.invalid`);

    // The user's address becomes a real, verified one.
    const real = emailFor("keeps-real");
    const ctx = await auth.$context;
    await ctx.internalAdapter.updateUser(id, { email: real, emailVerified: true });

    // The next LINE sign-in, still with no email: the same user, the real
    // address kept, in Better Auth's table and (at the session insert) ours.
    jar.clear();
    const again = await providerSignIn("line", lineIdToken({ sub }));
    expect(again.location.searchParams.get("error")).toBeNull();
    expect(await userOfAccount("line", sub)).toBe(id);
    expect(await baUser(id)).toEqual({ email: real, emailVerified: true });
    expect(await ours(id)).toEqual({ email: real });
    expect(await profileEmail(id)).toBe(real);
    expect(await signedIn()).toEqual({ ok: true, user: { id, email: real, emailVerified: true } });

    // And with LINE now giving another address: still the real one.
    jar.clear();
    await providerSignIn("line", lineIdToken({ sub, email: emailFor("keeps-other") }));
    expect(await baUser(id)).toEqual({ email: real, emailVerified: true });
    expect(await ours(id)).toEqual({ email: real });
  });
});

// Better Auth 1.7.28 writes a change of email with the user's OLD
// emailVerified, so for a user whose address was never verified (a LINE
// user's placeholder) the instance's user-update hook marks the new address
// verified, but only for /verify-email with a change-email-verification
// token it checks again itself (instance.ts, provenByChangeLink). Any other
// link that would change the address unverified is still refused.
describe("only a real change-of-email link changes a LINE user's placeholder", () => {
  const signed = signedToken;

  async function lineUser(what: string) {
    const sub = subFor(what);
    await providerSignIn("line", lineIdToken({ sub }));
    const id = (await userOfAccount("line", sub))!;
    return { id, placeholder: `${sub.toLowerCase()}@line.invalid` };
  }

  // Followed in the LINE user's own session (rule 1 refuses any other first,
  // so these reach the user-update hook they test).
  const follow = (token: string) =>
    auth.handler(
      new Request(`${BASE}/auth/api/verify-email?token=${token}`, {
        headers: { origin: BASE, cookie: cookieHeader() },
      }),
    );

  it("a legacy link (no requestType), signed with the instance's secret: refused, the placeholder kept", async () => {
    const u = await lineUser("legacy");
    const res = await follow(signed({ email: u.placeholder, updateTo: emailFor("legacy"), userId: u.id }));
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await baUser(u.id)).toEqual({ email: u.placeholder, emailVerified: false });
  });

  it("a change link signed with another secret: refused before the route (to the login page), the placeholder kept", async () => {
    const u = await lineUser("forged");
    const res = await follow(
      signed(
        { email: u.placeholder, updateTo: emailFor("forged"), userId: u.id, requestType: "change-email-verification" },
        "not-the-instance-secret",
      ),
    );
    // Fable's review of 93aeb59: a token our own check can't verify is
    // refused by the hook, never handed to Better Auth.
    expect(res.status).toBe(302);
    expect(new URL(res.headers.get("location") ?? "", BASE).searchParams.get("error")).toBe("email-change");
    expect(await baUser(u.id)).toEqual({ email: u.placeholder, emailVerified: false });
  });

  it("a real change link, changed to a placeholder target: refused", async () => {
    const u = await lineUser("toplaceholder");
    const res = await follow(
      signed({ email: u.placeholder, updateTo: "other@line.invalid", userId: u.id, requestType: "change-email-verification" }),
    );
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(await baUser(u.id)).toEqual({ email: u.placeholder, emailVerified: false });
  });

  it("an update outside /verify-email that leaves the new address unverified: still refused", async () => {
    const u = await lineUser("direct");
    const ctx = await auth.$context;
    await expect(
      ctx.internalAdapter.updateUser(u.id, { email: emailFor("direct"), emailVerified: false }),
    ).rejects.toMatchObject({ body: { code: "email_not_verified" } });
    expect(await baUser(u.id)).toEqual({ email: u.placeholder, emailVerified: false });
  });
});

// Neon step 4.7, Mark's rule 1 (12 Dec 2026; Fable's 4.5 note B): a
// change-of-email link is accepted only in a signed-in session of the user
// who asked for the change (the token's userId). Followed signed out, or in
// another user's session, it is refused: nothing changes, and the browser is
// sent to the app's /login?error=email-change, which says to open the link on
// the device signed in to that account, or to ask again. Before, Better Auth
// 1.7.28 refused another user's session but accepted none: the owner of the
// new address, following the mail signed out, made the requester's account
// that verified address (an admin, on Moto Mangos, if it is listed).
describe("a change-of-email link works only in the requester's own session (rule 1)", () => {
  async function lineUserAsking(what: string) {
    const sub = subFor(what);
    await providerSignIn("line", lineIdToken({ sub }));
    const id = (await userOfAccount("line", sub))!;
    const target = emailFor(`${what}-target`);
    const placeholder = `${sub.toLowerCase()}@line.invalid`;
    return { id, target, placeholder, link: changeLink({ id, email: placeholder }, target) };
  }

  const refusedToLogin = (res: Response) => {
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location") ?? "", BASE);
    expect(to.origin + to.pathname).toBe(`${BASE}/login`);
    expect(to.searchParams.get("error")).toBe("email-change");
    // Refused before Better Auth's route runs: no cookie at all, not even
    // the signed-in user's own cache refreshed.
    expect(res.headers.getSetCookie()).toEqual([]);
  };

  it("followed signed out (the owner of the new address on another device): refused, the requester unchanged", async () => {
    const a = await lineUserAsking("r1out");
    const res = await openLink(a.link);
    refusedToLogin(res);
    expect(await baUser(a.id)).toEqual({ email: a.placeholder, emailVerified: false });
    expect(await owner(`select 1 from better_auth."user" where email = $1`, [a.target])).toEqual([]);
  });

  it("followed in another user's session: refused, both unchanged", async () => {
    const a = await lineUserAsking("r1other");
    jar.clear();
    const b = await verifiedUser("r1other-b");
    const signedInB = await post("/sign-in/email", { email: b.email, password: PASSWORD });
    expect(signedInB.status).toBe(200);
    const res = await openLink(a.link, { inSession: true });
    refusedToLogin(res);
    expect(await baUser(a.id)).toEqual({ email: a.placeholder, emailVerified: false });
    expect(await baUser(b.id)).toEqual({ email: b.email, emailVerified: true });
  });

  it("followed in the requester's own session: the address changes, verified", async () => {
    const a = await lineUserAsking("r1own");
    const res = await openLink(a.link, { inSession: true });
    expect(res.status).toBeLessThan(400);
    expect(await baUser(a.id)).toEqual({ email: a.target, emailVerified: true });
  });

  it("a user with a password (verified): signed out refused, own session accepted", async () => {
    const u = await verifiedUser("r1pw");
    expect((await post("/sign-in/email", { email: u.email, password: PASSWORD })).status).toBe(200);
    const target = emailFor("r1pw-target");
    const link = changeLink(u, target);
    refusedToLogin(await openLink(link));
    expect(await baUser(u.id)).toEqual({ email: u.email, emailVerified: true });
    expect((await openLink(link, { inSession: true })).status).toBeLessThan(400);
    expect(await baUser(u.id)).toEqual({ email: target, emailVerified: true });
  });
});

describe("a verification link of a user with no password works only in that user's own session (rule 2)", () => {
  // Rule 2 (Mark, 12 Dec 2026): a Google account that claims an unproven
  // address gets it verified only by its own holder. The owner of that
  // address, following the mail signed out or signed in as someone else,
  // must not verify it for that account (a later verified Google sign-in
  // with the address would then join it).
  const refused = (res: Response) => {
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location") ?? "", BASE);
    expect(to.origin + to.pathname).toBe(`${BASE}/login`);
    expect(to.searchParams.get("error")).toBe("email-change");
    expect(res.headers.getSetCookie()).toEqual([]);
  };

  async function googleUserWithMail(what: string) {
    jar.clear();
    const email = emailFor(what);
    const sub = `g-${tag}-${what}`;
    const id = await unprovenGoogleUser(sub, email);
    expect(await baUser(id)).toEqual({ email, emailVerified: false });
    expect(await accountsOf(id)).toEqual(["google"]);
    const asked = await post("/send-verification-email", { email, callbackURL: "/" });
    expect(asked.status).toBe(200);
    expect(mailTo().filter((t) => t === email).length).toBeGreaterThan(0);
    return { id, email };
  }

  it("a google-only user's link, opened signed out: refused, the address still unverified", async () => {
    const u = await googleUserWithMail("r2out");
    refused(await followMail(u.email));
    expect(await baUser(u.id)).toEqual({ email: u.email, emailVerified: false });
  });

  it("a google-only user's link, opened in another user's session: refused, both unchanged", async () => {
    const u = await googleUserWithMail("r2other");
    jar.clear();
    const b = await verifiedUser("r2other-b");
    expect((await post("/sign-in/email", { email: b.email, password: PASSWORD })).status).toBe(200);
    refused(await followMail(u.email, { inSession: true }));
    expect(await baUser(u.id)).toEqual({ email: u.email, emailVerified: false });
    expect(await baUser(b.id)).toEqual({ email: b.email, emailVerified: true });
  });

  it("a google-only user's link, opened in that user's own session: accepted, the address verified, Google kept, the earlier sessions ended", async () => {
    const u = await googleUserWithMail("r2own");
    const res = await followMail(u.email, { inSession: true });
    expect(res.status).toBeLessThan(400);
    expect(res.headers.get("location") ?? "").not.toContain("error=");
    expect(await baUser(u.id)).toEqual({ email: u.email, emailVerified: true });
    expect(await accountsOf(u.id)).toEqual(["google"]);
    expect(await sessionCount(u.id)).toBe(0);
  });

  it("an unverified email-and-password user still can't sign in", async () => {
    jar.clear();
    const email = emailFor("r2unverified");
    await addPasswordUser({ email, password: PASSWORD, emailVerified: false });
    const res = await post("/sign-in/email", { email, password: PASSWORD });
    expect(res.status).toBe(403);
    expect(res.headers.getSetCookie().filter((c) => !/max-age=0/i.test(c))).toEqual([]);
  });
});

// Fable's review of 93aeb59 (Mark's fix, 12 Dec 2026): our check read the
// token as strict base64url, but Better Auth verifies it with jose, which on
// Node decodes through atob: a "=" after the signature, or whitespace inside
// it, still verifies there. Our check returned null, the hook handed the
// link on, and Better Auth accepted it, so rules 1 and 2 could be stepped
// round by altering the link. Now a /verify-email token our own check can't
// verify (missing, not one string, not three strict base64url parts, not
// HS256, a bad signature, expired, claims that don't parse) is refused by
// the hook, as rule 1 refuses: before the route runs, nothing changes, no
// cookie is set, and the browser goes to /login?error=email-change.
describe("a /verify-email token our own check can't verify is refused before Better Auth sees it", () => {
  const refused = (res: Response) => {
    expect(res.status).toBe(302);
    const to = new URL(res.headers.get("location") ?? "", BASE);
    expect(to.origin + to.pathname).toBe(`${BASE}/login`);
    expect(to.searchParams.get("error")).toBe("email-change");
    expect(res.headers.getSetCookie()).toEqual([]);
  };

  const signed = signedToken;

  const lastLink = (to: string) => {
    const sent = mail.capturedMail().filter((m) => m.to === to).at(-1);
    if (!sent) throw new Error(`no mail to ${to}`);
    return sent.url;
  };

  /** The mailed link with its token replaced by `alter(token)` (already URL-encoded). */
  const altered = (url: string, alter: (token: string) => string) => {
    const token = new URL(url).searchParams.get("token")!;
    expect(url).toContain(`token=${token}`);
    return url.replace(`token=${token}`, `token=${alter(token)}`);
  };

  const withEquals = (token: string) => `${token}%3D`;
  const withSpaceInSignature = (token: string) => {
    const [h, p, sig] = token.split(".");
    const half = Math.floor(sig.length / 2);
    return `${h}.${p}.${sig.slice(0, half)}%20${sig.slice(half)}`;
  };

  const open = openLink;

  /** A verified email-and-password user, signed in, who asked to change to a new address. */
  async function passwordUserAsking(what: string) {
    jar.clear();
    const u = await verifiedUser(what);
    expect((await post("/sign-in/email", { email: u.email, password: PASSWORD })).status).toBe(200);
    const target = emailFor(`${what}-target`);
    return { ...u, target, link: changeLink(u, target) };
  }

  async function unchanged(u: { id: string; email: string; target: string }) {
    expect(await baUser(u.id)).toEqual({ email: u.email, emailVerified: true });
    expect(await owner(`select 1 from better_auth."user" where email = $1`, [u.target])).toEqual([]);
  }

  it("rule 1: a real change link with \"=\" added to the token, opened signed out: refused, the address unchanged", async () => {
    const u = await passwordUserAsking("alteq");
    const res = await open(altered(u.link, withEquals));
    await unchanged(u);
    refused(res);
  });

  it("rule 1: a real change link with a space inside the signature, opened signed out: refused, the address unchanged", async () => {
    const u = await passwordUserAsking("altsp");
    const res = await open(altered(u.link, withSpaceInSignature));
    await unchanged(u);
    refused(res);
  });

  it("rule 1: a real change link with \"=\" added, opened in another user's session: refused, both unchanged", async () => {
    const u = await passwordUserAsking("altother");
    jar.clear();
    const b = await verifiedUser("altother-b");
    expect((await post("/sign-in/email", { email: b.email, password: PASSWORD })).status).toBe(200);
    const res = await open(altered(u.link, withEquals), { inSession: true });
    await unchanged(u);
    expect(await baUser(b.id)).toEqual({ email: b.email, emailVerified: true });
    refused(res);
  });

  it("rule 2: a google-only user's verification link with \"=\" added, opened signed out: refused, still unverified", async () => {
    jar.clear();
    const email = emailFor("altgoogle");
    const sub = `g-${tag}-altgoogle`;
    const id = await unprovenGoogleUser(sub, email);
    expect(await accountsOf(id)).toEqual(["google"]);
    expect((await post("/send-verification-email", { email, callbackURL: "/" })).status).toBe(200);
    const res = await open(altered(lastLink(email), withEquals));
    expect(await baUser(id)).toEqual({ email, emailVerified: false });
    refused(res);
  });

  it("an expired change link, opened in the requester's own session: refused, nothing changed", async () => {
    const u = await passwordUserAsking("expired");
    const token = signed({
      email: u.email,
      updateTo: u.target,
      userId: u.id,
      requestType: "change-email-verification",
      exp: now() - 60,
    });
    refused(await open(`${BASE}/auth/api/verify-email?token=${token}&callbackURL=%2F`, { inSession: true }));
    await unchanged(u);
  });

  it("a change link with a bad signature, opened in the requester's own session: refused, nothing changed", async () => {
    const u = await passwordUserAsking("badsig");
    const token = signed(
      { email: u.email, updateTo: u.target, userId: u.id, requestType: "change-email-verification", exp: now() + 3600 },
      "not-the-instance-secret",
    );
    refused(await open(`${BASE}/auth/api/verify-email?token=${token}&callbackURL=%2F`, { inSession: true }));
    await unchanged(u);
  });

  it("token=a&token=b (the real token twice), opened in the requester's own session: refused, nothing changed", async () => {
    const u = await passwordUserAsking("twice");
    const link = u.link;
    const token = new URL(link).searchParams.get("token")!;
    refused(await open(link.replace(`token=${token}`, `token=${token}&token=${token}`), { inSession: true }));
    await unchanged(u);
  });

  it("no token at all, signed out: refused", async () => {
    jar.clear();
    refused(await open(`${BASE}/auth/api/verify-email?callbackURL=%2F`));
  });

  it("the requester's own session with the link unaltered still changes the address (the accepted case)", async () => {
    const u = await passwordUserAsking("altown");
    const res = await open(u.link, { inSession: true });
    expect(res.status).toBeLessThan(400);
    expect(res.headers.get("location") ?? "").not.toContain("error=");
    expect(await baUser(u.id)).toEqual({ email: u.target, emailVerified: true });
  });
});

// ------------------------------------------------ who makes an account, and how

const verificationLinkTo = async (email: string) => {
  mail.clearCapturedMail();
  expect((await post("/send-verification-email", { email, callbackURL: "/" })).status).toBe(200);
  expect(mailTo()).toEqual([email]);
};

const passwordSignIn = async (email: string, password = PASSWORD) => {
  const saved = new Map(jar);
  jar.clear();
  const { status } = await post("/sign-in/email", { email, password });
  jar.clear();
  for (const [k, v] of saved) jar.set(k, v);
  return status;
};

async function emailLinkSignIn(email: string) {
  jar.clear();
  mail.clearCapturedMail();
  expect(await browser.sendSignInLink({ email, redirectTo: `${BASE}/auth/confirm` })).toEqual({ ok: true });
  const sent = mail.capturedMail().filter((m) => m.to === email).at(-1)!;
  return helper.completeEmailLink(new URL(sent.url).searchParams);
}

describe("accounts are made by email link, Google and LINE only", () => {
  it("email sign-up is refused: no user, no mail", async () => {
    const email = emailFor("closed");
    const res = await post("/sign-up/email", { email, password: PASSWORD, name: "X" });
    expect({ status: res.status, code: ((await res.json()) as { code?: string }).code }).toEqual({
      status: 400,
      code: "EMAIL_PASSWORD_SIGN_UP_DISABLED",
    });
    expect(await owner(`select id from better_auth."user" where email = $1`, [email])).toEqual([]);
    expect(mailTo()).toEqual([]);
  });

  it("no route gives a user without a password a first one", async () => {
    const email = emailFor("nofirst");
    const signedInUser = await emailLinkSignIn(email);
    const id = signedInUser.user!.id;
    const newPassword = "a first password";
    for (const [path, body] of [
      ["/set-password", { newPassword }],
      ["/change-password", { currentPassword: PASSWORD, newPassword }],
      ["/request-password-reset", { email, redirectTo: "/" }],
      ["/reset-password", { token: "made-up", newPassword }],
      ["/reset-password?token=made-up", { newPassword }],
      ["/link-social", { provider: "credential", callbackURL: "/" }],
      ["/update-user", { password: newPassword }],
      ["/sign-up/email", { email, password: newPassword, name: "X" }],
    ] as const) {
      await post(path, body);
      expect(await accountsOf(id), path).toEqual([]);
    }
    expect(await owner(`select 1 from better_auth.verification where identifier like 'reset-password%' and value = $1`, [id])).toEqual([]);
    expect(await passwordSignIn(email, newPassword)).toBe(401);
  });

  it("an account that brought its password signs in with it, and an email link leaves the password alone", async () => {
    const email = emailFor("brought");
    const id = await addPasswordUser({ email, password: PASSWORD });
    expect(await passwordSignIn(email)).toBe(200);
    expect((await emailLinkSignIn(email)).user?.id).toBe(id);
    expect(await passwordSignIn(email)).toBe(200);
  });
});

describe("a proven address ends every password and session made before the proof", () => {
  async function unproven(what: string) {
    const email = emailFor(what);
    const id = await addPasswordUser({ email, password: PASSWORD, emailVerified: false });
    await owner(
      `insert into better_auth."session" ("userId", token, "expiresAt", "createdAt", "updatedAt")
       values ($1, $2, now() + interval '1 day', now(), now())`,
      [id, `tok-${randomUUID()}`],
    );
    expect(await sessionCount(id)).toBe(1);
    return { email, id };
  }

  it("the verification link: the address is verified, the password and the session are gone, an email link signs in", async () => {
    const u = await unproven("proof-link");
    await verificationLinkTo(u.email);
    expect((await followMail(u.email)).status).toBeLessThan(400);
    expect(await baUser(u.id)).toEqual({ email: u.email, emailVerified: true });
    expect(await accountsOf(u.id)).toEqual([]);
    expect(await sessionCount(u.id)).toBe(0);
    expect(await passwordSignIn(u.email)).toBe(401);
    expect((await emailLinkSignIn(u.email)).user?.id).toBe(u.id);
  });

  it("the first Google sign-in with the verified address: signed in, and only Google is left", async () => {
    const u = await unproven("proof-google");
    const sub = `g-${tag}-proof`;
    const { location } = await providerSignIn("google", googleIdToken({ sub, email: u.email, email_verified: true }));
    expect(location.searchParams.get("error")).toBeNull();
    expect((await signedIn()).user).toEqual({ id: u.id, email: u.email, emailVerified: true });
    expect(await userOfAccount("google", sub)).toBe(u.id);
    expect(await accountsOf(u.id)).toEqual(["google"]);
    expect(await sessionCount(u.id)).toBe(1);
    expect(await passwordSignIn(u.email)).toBe(401);
  });

  it("an email link: signed in, and the password and the earlier session are gone", async () => {
    const u = await unproven("proof-email");
    expect((await emailLinkSignIn(u.email)).user?.id).toBe(u.id);
    expect(await accountsOf(u.id)).toEqual([]);
    expect(await sessionCount(u.id)).toBe(1);
    expect(await passwordSignIn(u.email)).toBe(401);
  });

  it("Google not saying the address is verified proves nothing: refused, all as before", async () => {
    const u = await unproven("proof-not");
    const sub = `g-${tag}-proofnot`;
    const { location } = await providerSignIn("google", googleIdToken({ sub, email: u.email, email_verified: false }));
    expect(location.searchParams.get("error")).toBe("unable_to_get_user_info");
    expect(await baUser(u.id)).toEqual({ email: u.email, emailVerified: false });
    expect(await accountsOf(u.id)).toEqual(["credential"]);
    expect(await sessionCount(u.id)).toBe(1);
  });

  it("a proven account keeps its password and sessions when Google joins it", async () => {
    const a = await verifiedUser("proof-kept");
    expect(await passwordSignIn(a.email)).toBe(200);
    await providerSignIn("google", googleIdToken({ sub: `g-${tag}-kept`, email: a.email, email_verified: true }));
    expect(await accountsOf(a.id)).toEqual(["credential", "google"]);
    expect(await sessionCount(a.id)).toBe(2);
    expect(await passwordSignIn(a.email)).toBe(200);
  });
});

describe("linking Google while signed in", () => {
  /** /link-social from the jar's session, then Google's answer, as the browser makes it. */
  async function linkGoogle(sub: string, email: string) {
    nextIdToken.google = googleIdToken({ sub, email, email_verified: true });
    const res = await post("/link-social", { provider: "google", callbackURL: "/account", errorCallbackURL: "/account" });
    expect(res.status).toBe(200);
    const state = new URL(((await res.json()) as { url: string }).url).searchParams.get("state")!;
    const callback = await fetch(
      `/auth/api/callback/google?code=code-${randomUUID()}&state=${encodeURIComponent(state)}`,
    );
    return new URL(callback.headers.get("location") ?? "", BASE);
  }

  it("a person whose own address is not proven: linked, still signed in, the password kept", async () => {
    const a = await verifiedUser("link-own");
    expect((await post("/sign-in/email", { email: a.email, password: PASSWORD })).status).toBe(200);
    await owner(`update better_auth."user" set "emailVerified" = false where id = $1`, [a.id]);
    const location = await linkGoogle(`g-${tag}-linkown`, a.email);
    expect(location.searchParams.get("error")).toBeNull();
    expect(await sessionCount(a.id)).toBe(1);
    expect((await helper.getFreshSessionUser())?.id).toBe(a.id);
    expect(await accountsOf(a.id)).toEqual(["credential", "google"]);
  });

  it("a Google account with another person's address: refused, and neither person changes", async () => {
    const a = await verifiedUser("link-me");
    const other = emailFor("link-other");
    const otherId = await addPasswordUser({ email: other, password: PASSWORD, emailVerified: false });
    expect((await post("/sign-in/email", { email: a.email, password: PASSWORD })).status).toBe(200);
    const location = await linkGoogle(`g-${tag}-linkother`, other);
    expect(location.searchParams.get("error")).toBe("email_does_not_match");
    expect(await sessionCount(a.id)).toBe(1);
    expect(await accountsOf(a.id)).toEqual(["credential"]);
    expect(await accountsOf(otherId)).toEqual(["credential"]);
    expect(await baUser(otherId)).toEqual({ email: other, emailVerified: false });
  });

  it("a person whose address is proven: linked, still signed in", async () => {
    const a = await verifiedUser("link-proven");
    expect((await post("/sign-in/email", { email: a.email, password: PASSWORD })).status).toBe(200);
    expect((await linkGoogle(`g-${tag}-linkproven`, a.email)).searchParams.get("error")).toBeNull();
    expect(await sessionCount(a.id)).toBe(1);
    expect(await accountsOf(a.id)).toEqual(["credential", "google"]);
  });
});

describe("two sign-ins for one address at the same moment", () => {
  /** A Google sign-in in a browser of its own, stopped just before Google's answer comes back. */
  async function googleReady(sub: string, email: string) {
    jar.clear();
    await browser.signInWithProvider("google", { redirectTo: "/auth/callback" });
    const state = new URL(assigned.at(-1)!).searchParams.get("state")!;
    const cookie = cookieHeader();
    nextIdToken.google = googleIdToken({ sub, email, email_verified: true });
    return () =>
      auth.handler(
        new Request(
          `${BASE}/auth/api/callback/google?code=code-${randomUUID()}&state=${encodeURIComponent(state)}`,
          { headers: { origin: BASE, cookie } },
        ),
      );
  }
  /** An email link asked for, stopped just before it is followed. */
  async function emailLinkReady(email: string) {
    jar.clear();
    mail.clearCapturedMail();
    expect(await browser.sendSignInLink({ email, redirectTo: `${BASE}/auth/confirm` })).toEqual({ ok: true });
    const token = new URL(mail.capturedMail().at(-1)!.url).searchParams.get("token")!;
    return () => auth.handler(new Request(`${BASE}/auth/api/magic-link/verify?token=${token}&callbackURL=%2F`));
  }
  const usersWith = (email: string) =>
    owner<{ id: string; emailVerified: boolean }>(
      `select id, "emailVerified" from better_auth."user" where email = $1`,
      [email],
    );
  const entered = (r: Response) =>
    r.status === 302 &&
    !new URL(r.headers.get("location")!, BASE).searchParams.has("error") &&
    r.headers.getSetCookie().some((c) => c.includes("session_token=") && !/max-age=0/i.test(c));

  const PAIRS = ["Google twice", "an email link twice", "Google and an email link"] as const;
  const ready = async (pair: (typeof PAIRS)[number], email: string, sub: string) => {
    if (pair === "Google twice") return [await googleReady(sub, email), await googleReady(sub, email)];
    if (pair === "an email link twice") return [await emailLinkReady(email), await emailLinkReady(email)];
    return [await googleReady(sub, email), await emailLinkReady(email)];
  };

  it.each(PAIRS)("%s, an address held but not proven: one user, proven, and nothing from before the proof", async (pair) => {
    const what = `race-old-${PAIRS.indexOf(pair)}`;
    const email = emailFor(what);
    const id = await addPasswordUser({ email, password: PASSWORD, emailVerified: false });
    const earlier = `tok-${randomUUID()}`;
    await owner(
      `insert into better_auth."session" ("userId", token, "expiresAt", "createdAt", "updatedAt")
       values ($1, $2, now() + interval '1 day', now(), now())`,
      [id, earlier],
    );
    const both = await ready(pair, email, `g-${tag}-${what}`);
    const answers = await Promise.all(both.map((go) => go()));
    expect(await usersWith(email)).toEqual([{ id, emailVerified: true }]);
    expect(await accountsOf(id)).not.toContain("credential");
    expect(await owner(`select 1 from better_auth."session" where token = $1`, [earlier])).toEqual([]);
    expect(await passwordSignIn(email)).toBe(401);
    // Whoever was let in has a session, and nobody else.
    expect(answers.filter(entered).length).toBeGreaterThan(0);
    expect(await sessionCount(id)).toBeLessThanOrEqual(answers.filter(entered).length);
  });

  it.each(PAIRS)("%s, a new address: one user, proven", async (pair) => {
    const what = `race-new-${PAIRS.indexOf(pair)}`;
    const email = emailFor(what);
    const both = await ready(pair, email, `g-${tag}-${what}`);
    const answers = await Promise.allSettled(both.map((go) => go()));
    const users = await usersWith(email);
    expect(users).toEqual([{ id: users[0]?.id, emailVerified: true }]);
    const inside = answers.filter((a) => a.status === "fulfilled" && entered(a.value)).length;
    expect(inside).toBeGreaterThan(0);
    expect(await sessionCount(users[0].id)).toBe(inside);
  });
});

describe("a failure between ending the old access and marking the address proven leaves less access, never more", () => {
  const boom = () => Promise.reject(new Error("the database went away"));
  async function heldUnproven(what: string) {
    const email = emailFor(what);
    const id = await addPasswordUser({ email, password: PASSWORD, emailVerified: false });
    await owner(
      `insert into better_auth."session" ("userId", token, "expiresAt", "createdAt", "updatedAt")
       values ($1, $2, now() + interval '1 day', now(), now())`,
      [id, `tok-${randomUUID()}`],
    );
    return { email, id };
  }
  /** Follows the proof with the last step (marking the address) failing. */
  async function withMarkingFailing(proof: () => Promise<unknown>) {
    const { internalAdapter } = await auth.$context;
    const byId = vi.spyOn(internalAdapter, "updateUser").mockImplementation(boom);
    const byEmail = vi.spyOn(internalAdapter, "updateUserByEmail").mockImplementation(boom);
    try {
      await proof().catch(() => undefined);
      expect(byId.mock.calls.length + byEmail.mock.calls.length).toBeGreaterThan(0);
    } finally {
      byId.mockRestore();
      byEmail.mockRestore();
    }
  }

  it.each(["Google", "the email link", "the verification link"] as const)("%s", async (way) => {
    const what = `fail-${way.replaceAll(" ", "")}`;
    const u = await heldUnproven(what.toLowerCase());
    const sub = `g-${tag}-${what}`;
    const google = () => providerSignIn("google", googleIdToken({ sub, email: u.email, email_verified: true }));
    if (way === "the verification link") await verificationLinkTo(u.email);
    await withMarkingFailing(
      way === "Google" ? google : way === "the email link" ? () => emailLinkSignIn(u.email) : () => followMail(u.email),
    );
    expect(await baUser(u.id)).toEqual({ email: u.email, emailVerified: false });
    expect(await accountsOf(u.id)).toEqual([]);
    expect(await sessionCount(u.id)).toBe(0);
    expect(await helper.getFreshSessionUser()).toBeNull();
    expect(await passwordSignIn(u.email)).toBe(401);

    // And the owner comes in afterwards, as the same user.
    jar.clear();
    expect((await google()).location.searchParams.get("error")).toBeNull();
    expect((await signedIn()).user).toEqual({ id: u.id, email: u.email, emailVerified: true });
  });
});

describe("a verification link opened again once the address is proven", () => {
  it("ends nothing: the accounts and sessions made since stay", async () => {
    const email = emailFor("again");
    const id = await addPasswordUser({ email, password: PASSWORD, emailVerified: false });
    await verificationLinkTo(email);
    const link = mail.capturedMail().at(-1)!.url;
    expect((await openLink(link)).status).toBeLessThan(400);
    expect(await baUser(id)).toEqual({ email, emailVerified: true });

    const { location } = await providerSignIn("google", googleIdToken({ sub: `g-${tag}-again`, email, email_verified: true }));
    expect(location.searchParams.get("error")).toBeNull();
    expect(await sessionCount(id)).toBe(1);

    // In their own session, and signed out.
    expect((await openLink(link, { inSession: true })).status).toBeLessThan(400);
    await openLink(link);
    expect(await accountsOf(id)).toEqual(["google"]);
    expect(await sessionCount(id)).toBe(1);
    expect((await helper.getFreshSessionUser())?.id).toBe(id);
    expect(await baUser(id)).toEqual({ email, emailVerified: true });
  });

  it("ends nothing of an account that brought a password and has signed in since", async () => {
    const email = emailFor("again-pw");
    const id = await addPasswordUser({ email, password: PASSWORD, emailVerified: false });
    await verificationLinkTo(email);
    const link = mail.capturedMail().at(-1)!.url;
    await owner(`update better_auth."user" set "emailVerified" = true where id = $1`, [id]);
    expect(await passwordSignIn(email)).toBe(200);
    expect((await openLink(link)).status).toBeLessThan(400);
    expect(await accountsOf(id)).toEqual(["credential"]);
    expect(await sessionCount(id)).toBe(1);
  });
});

describe("the session cookies on the response itself", () => {
  it.each([
    ["https://platform.test", true],
    ["http://platform.test", false],
  ])("a password sign-in at %s", async (site, https) => {
    const { createInstance } = await import("../src/auth/better-auth/instance.ts");
    const there = createInstance(
      { ...brand, baseURL: site },
      { pool, checkPool, secret: SECRET, mail: mail.captureTransport() },
    );
    const a = await verifiedUser(`cookie-${https ? "s" : "p"}`);
    const res = await there.handler(
      new Request(`${site}/auth/api/sign-in/email`, {
        method: "POST",
        headers: { origin: site, "content-type": "application/json", "x-nf-client-connection-ip": anAddress() },
        body: JSON.stringify({ email: a.email, password: PASSWORD }),
      }),
    );
    expect(res.status).toBe(200);
    const lines = res.headers.getSetCookie().filter((c) => /session_(token|data)/.test(c.split("=")[0]));
    expect(lines.map((c) => c.split("=")[0]).sort()).toEqual(
      ["session_data", "session_token"].map((n) => `${https ? "__Secure-" : ""}${brand.cookiePrefix}.${n}`),
    );
    for (const line of lines) {
      expect(/;\s*secure(;|$)/i.test(line)).toBe(https);
      expect(line).toMatch(/;\s*httponly(;|$)/i);
      expect(line).toMatch(/;\s*samesite=lax(;|$)/i);
      expect(line).toMatch(/;\s*path=\/(;|$)/i);
      expect(line).not.toMatch(/;\s*domain=/i);
    }
  });
});

describe("change of email is off", () => {
  it("the route refuses, nothing changes, and no mail is sent", async () => {
    const a = await verifiedUser("change-off");
    expect((await post("/sign-in/email", { email: a.email, password: PASSWORD })).status).toBe(200);
    const res = await post("/change-email", { newEmail: emailFor("change-off-new"), callbackURL: "/" });
    expect({ status: res.status, code: ((await res.json()) as { code?: string }).code }).toEqual({
      status: 400,
      code: "CHANGE_EMAIL_DISABLED",
    });
    expect(await baUser(a.id)).toEqual({ email: a.email, emailVerified: true });
    expect(mailTo()).toEqual([]);
  });
});

describe("a LINE account keeps its LINE sign-in", () => {
  it("LINE naming an address, an email link for that address, then LINE again: two people, LINE the same user", async () => {
    const sub = subFor("twopeople");
    const email = emailFor("two-people");
    await providerSignIn("line", lineIdToken({ sub, email, email_verified: true }));
    const lineId = (await userOfAccount("line", sub))!;
    expect(await baUser(lineId)).toEqual({ email: `${sub.toLowerCase()}@line.invalid`, emailVerified: false });
    expect(await ours(lineId)).toEqual({ email: null });

    const byMail = await emailLinkSignIn(email);
    expect(byMail.user).toMatchObject({ email, emailVerified: true });
    expect(byMail.user!.id).not.toBe(lineId);
    expect(await accountsOf(lineId)).toEqual(["line"]);
    expect(await sessionCount(lineId)).toBe(1);

    jar.clear();
    const again = await providerSignIn("line", lineIdToken({ sub, email, email_verified: true }));
    expect(again.location.searchParams.get("error")).toBeNull();
    expect((await signedIn()).user).toEqual({ id: lineId, email: null, emailVerified: false });
    expect(await userOfAccount("line", sub)).toBe(lineId);
    expect(await ours(byMail.user!.id)).toEqual({ email });
  });
});

describe("the providers' tokens are not stored", () => {
  const tokensOf = (provider: string, accountId: string) =>
    owner(
      `select "accessToken", "refreshToken", "idToken", "accessTokenExpiresAt", "refreshTokenExpiresAt"
         from better_auth.account where "providerId" = $1 and "accountId" = $2`,
      [provider, accountId],
    );
  const none = {
    accessToken: null,
    refreshToken: null,
    idToken: null,
    accessTokenExpiresAt: null,
    refreshTokenExpiresAt: null,
  };

  for (const provider of ["google", "line"] as const)
    it(`${provider}: none at the first sign-in, none at the next, and a row that held them is cleared`, async () => {
      const sub = provider === "line" ? subFor("tokens") : `g-${tag}-tokens`;
      const idToken = () =>
        provider === "line"
          ? lineIdToken({ sub })
          : googleIdToken({ sub, email: emailFor("tokens"), email_verified: true });
      await providerSignIn(provider, idToken());
      expect(await tokensOf(provider, sub)).toEqual([none]);
      await owner(
        `update better_auth.account set "accessToken" = 'old', "refreshToken" = 'old', "idToken" = 'old',
           "accessTokenExpiresAt" = now(), "refreshTokenExpiresAt" = now() where "accountId" = $1`,
        [sub],
      );
      jar.clear();
      const { location } = await providerSignIn(provider, idToken());
      expect(location.searchParams.get("error")).toBeNull();
      expect(await tokensOf(provider, sub)).toEqual([none]);
    });

  it("joined to an existing account: none either", async () => {
    const a = await verifiedUser("tokens-join");
    const sub = `g-${tag}-tokensjoin`;
    await providerSignIn("google", googleIdToken({ sub, email: a.email, email_verified: true }));
    expect(await userOfAccount("google", sub)).toBe(a.id);
    expect(await tokensOf("google", sub)).toEqual([none]);
  });
});
