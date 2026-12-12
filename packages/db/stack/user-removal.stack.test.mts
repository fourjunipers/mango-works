// Step 4.6 (neon-move-plan.md §8b.9 row 4.6; D4, §8a point 4 L2): the
// user-removal script's disable and wipe (packages/db/users/remove.mts,
// platform_private.disable_user() and wipe_user() as they stand) against a
// real Better Auth instance on the new stack, with the sign-in helper's
// switch on, as sign-in.stack.test.mts sets it up.
//
// The cookie cache (COOKIE_CACHE_SECONDS, 5 minutes) is passed with a fake
// clock (only Date is faked; timers stay real for pg), never a sleep: Better
// Auth judges the cache by Date.now() (api/routes/session.mjs).
//
// Plus point 5 of the step: a session read whose database read fails must
// fail the request, never answer null (which a page would take as anon).
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { SCHEMA_FINGERPRINT_SQL, waitForRestReady } from "../testing/stack.mts";
import { migrate, restAdminUrl, restUrl, stackUrl, withClient } from "./helpers.mts";

// ---------------------------------------------------------------- the jar

const jar = new Map<string, string>();
const BASE = "http://platform.test";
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
  appName: "User removal test",
  baseURL: BASE,
  cookiePrefix: "mw-test",
  from: "User removal test <sign-in@example.test>",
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

const secret = randomBytes(32).toString("hex");
let pool: pg.Pool;
let checkPool: pg.Pool;

let helper: typeof import("../src/auth/server.ts");
let browser: typeof import("../src/auth/browser.ts");
let signer: typeof import("../src/signer/index.ts");
let mail: typeof import("../src/auth/better-auth/mail.ts");
let registry: typeof import("../src/auth/better-auth/registry.ts");
let instance: typeof import("../src/auth/better-auth/instance.ts");
let removal: typeof import("../users/remove.mts");
let auth: import("../src/auth/better-auth/instance.ts").BetterAuthInstance;

const made: string[] = [];
const tag = randomUUID().slice(0, 8);
const emailFor = (what: string) => `s46-${what}-${tag}@example.test`;
const PASSWORD = "correct horse battery staple";

beforeAll(async () => {
  await migrate(stackUrl());
  const expected = await withClient(stackUrl(), async (c) => {
    await c.query("notify pgrst, 'reload schema'");
    return (await c.query<{ x: string }>(SCHEMA_FINGERPRINT_SQL)).rows.map((r) => r.x);
  });
  await waitForRestReady({ adminUrl: restAdminUrl(), expected });
  vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
  vi.stubEnv("MW_SIGN_IN_EMAIL", "capture");
  vi.stubEnv("MW_JWT_PRIVATE_KEY", stackPrivateKey());

  instance = await import("../src/auth/better-auth/instance.ts");
  registry = await import("../src/auth/better-auth/registry.ts");
  mail = await import("../src/auth/better-auth/mail.ts");
  removal = await import("../users/remove.mts");
  pool = new pg.Pool({ connectionString: login, max: 5 });
  checkPool = new pg.Pool({ connectionString: login, max: 2 });
  auth = instance.createInstance(brand, {
    pool,
    checkPool,
    secret,
    mail: mail.captureTransport(),
  });
  registry.useInstanceForTests(auth);
  helper = await import("../src/auth/server.ts");
  browser = await import("../src/auth/browser.ts");
  signer = await import("../src/signer/index.ts");

  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (!url.startsWith("/")) return realFetch(input, init);
    const headers = new Headers(init?.headers);
    headers.set("origin", BASE);
    headers.set("cookie", cookieHeader());
    const response = await auth.handler(new Request(BASE + url, { ...init, headers }));
    keepCookies(response);
    return response;
  }) as typeof fetch;
}, 180_000);

afterAll(async () => {
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
  await pool?.end();
  await checkPool?.end();
  if (made.length)
    await withClient(stackUrl(), async (c) => {
      await c.query("begin");
      await c.query(`delete from better_auth.verification where value like '%' || $1 || '%'`, [tag]);
      await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [made]);
      await c.query("delete from public.profiles where id = any($1::uuid[])", [made]);
      await c.query("delete from platform.users where id = any($1::uuid[])", [made]);
      await c.query("commit");
    });
}, 60_000);

beforeEach(() => {
  jar.clear();
  mail.clearCapturedMail();
});

afterEach(() => {
  vi.useRealTimers();
  registry.useInstanceForTests(auth);
});

// ---------------------------------------------------------------- steps

const owner = <T extends pg.QueryResultRow>(text: string, values: unknown[] = []) =>
  withClient(stackUrl(), async (c) => (await c.query<T>(text, values)).rows);

async function signUp(email: string, password = PASSWORD) {
  const response = await fetch(`/auth/api/sign-up/email`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password, name: "Test Person" }),
  });
  const [row] = await owner<{ id: string }>(`select id from better_auth."user" where email = $1`, [email]);
  if (row) made.push(row.id);
  return { response, id: row?.id };
}

async function followMail(to: string) {
  const sent = mail.capturedMail().filter((m) => m.to === to).at(-1);
  if (!sent) throw new Error(`no mail to ${to}`);
  return auth.handler(new Request(sent.url, { headers: { origin: BASE } }));
}

/** A verified user, signed in by password: the jar holds their session and its cache. */
async function signedIn(what: string) {
  const email = emailFor(what);
  const { id } = await signUp(email);
  expect((await followMail(email)).status).toBeLessThan(400);
  expect(await browser.signInWithPassword({ email, password: PASSWORD })).toEqual({ ok: true });
  expect(await helper.getSessionUser()).toEqual({ id: id!, email });
  return { email, id: id! };
}

/** The removal script's own function, on the stack's owner connection. */
const remove = (action: "disable" | "wipe", id: string) =>
  withClient(stackUrl(), (c) => removal.removeUser(c, action, id));

const sessionRows = async (userId: string) =>
  Number(
    (await owner<{ n: string }>(`select count(*) as n from better_auth."session" where "userId" = $1`, [userId]))[0].n,
  );

const ourRow = async (id: string) =>
  (await owner<{ email: string | null; disabled: boolean }>(
    "select email, disabled_at is not null as disabled from platform.users where id = $1",
    [id],
  ))[0] ?? null;

/** Moves the clock past the cookie cache's age, from now: Date only. */
function pastTheCookieCache() {
  const later = Date.now() + (instance.COOKIE_CACHE_SECONDS + 1) * 1000;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(later);
}

/** A change of email: a sensitive route, which reads the session from the database. */
const changeEmail = (to: string) =>
  auth.handler(
    new Request(`${BASE}/auth/api/change-email`, {
      method: "POST",
      headers: { origin: BASE, "content-type": "application/json", cookie: cookieHeader() },
      body: JSON.stringify({ newEmail: to, callbackURL: "/" }),
    }),
  );

/** The user writes their own profile through PostgREST with our signer's token. */
const writeOwnProfile = (token: string, id: string) =>
  realFetch(`${restUrl()}/profiles?id=eq.${id}`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${token}`,
      "content-type": "application/json",
      Prefer: "return=representation",
    },
    body: JSON.stringify({ name: "Written after removal" }),
  });

async function passwordSignIn(email: string) {
  jar.clear();
  return fetch(`/auth/api/sign-in/email`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ email, password: PASSWORD }),
  });
}

async function emailLinkSignIn(email: string) {
  jar.clear();
  mail.clearCapturedMail();
  expect(await browser.sendSignInLink({ email, redirectTo: `${BASE}/auth/confirm` })).toEqual({ ok: true });
  const sent = mail.capturedMail().filter((m) => m.to === email).at(-1)!;
  return helper.completeEmailLink(new URL(sent.url).searchParams);
}

// ---------------------------------------------------------------- tests

describe("a disabled user (the removal script's disable)", () => {
  it("their existing session is refused within the cookie cache's age; the fresh read, a sensitive route and the database refuse it at once", async () => {
    const a = await signedIn("disable-session");
    const session = (await helper.getSessionUser())!;
    // A token signed in a request just before the disable.
    const token = signer.userToken(session);

    expect(await remove("disable", a.id)).toEqual({ ok: true, action: "disable", id: a.id });
    expect(await ourRow(a.id)).toEqual({ email: a.email, disabled: true });
    expect(await sessionRows(a.id)).toBe(0);
    const cookies = new Map(jar);

    // At once: everything that asks the database.
    expect(await helper.getFreshSessionUser()).toBeNull();
    jar.clear();
    for (const [k, v] of cookies) jar.set(k, v);
    await expect(helper.requireFreshSession()).rejects.toThrow(helper.FreshSessionRequired);
    jar.clear();
    for (const [k, v] of cookies) jar.set(k, v);
    expect((await changeEmail(emailFor("disable-new"))).status).toBe(401);
    const written = await writeOwnProfile(token, a.id);
    expect(written.status).toBe(403);
    expect(((await written.json()) as { code?: string }).code).toBe("42501");

    // The cookie cache alone may still name them, never past its age.
    jar.clear();
    for (const [k, v] of cookies) jar.set(k, v);
    expect(await helper.getSessionUser()).toEqual({ id: a.id, email: a.email });
    pastTheCookieCache();
    expect(await helper.getSessionUser()).toBeNull();
  });

  it("their next sign-in is refused, by password (403 user_disabled) and by email link, and no session row is made", async () => {
    const a = await signedIn("disable-next");
    expect(await remove("disable", a.id)).toEqual({ ok: true, action: "disable", id: a.id });

    const response = await passwordSignIn(a.email);
    expect(response.status).toBe(403);
    expect(((await response.json()) as { code?: string }).code).toBe("user_disabled");
    expect(await helper.getSessionUser()).toBeNull();

    expect((await emailLinkSignIn(a.email)).ok).toBe(false);
    expect(await helper.getSessionUser()).toBeNull();
    expect(await sessionRows(a.id)).toBe(0);
    // Disabled, never deleted.
    expect(await ourRow(a.id)).toEqual({ email: a.email, disabled: true });
  });
});

describe("a wiped user (the removal script's wipe)", () => {
  it("their personal details are gone, their row is kept, and their next sign-in is refused", async () => {
    const a = await signedIn("wipe");
    await owner(
      "update public.profiles set whatsapp = '+66800000000', line_user_id = 'U-test' where id = $1",
      [a.id],
    );
    const cookies = new Map(jar);

    expect(await remove("wipe", a.id)).toEqual({ ok: true, action: "wipe", id: a.id });

    // The row stays, with no email and disabled; the profile's details are gone.
    expect(await ourRow(a.id)).toEqual({ email: null, disabled: true });
    expect(
      await owner("select name, email, whatsapp, line_user_id from public.profiles where id = $1", [a.id]),
    ).toEqual([{ name: null, email: null, whatsapp: null, line_user_id: null }]);
    // Better Auth's user (and so its accounts and sessions) is gone.
    expect(await owner(`select 1 from better_auth."user" where id = $1`, [a.id])).toEqual([]);
    expect(await sessionRows(a.id)).toBe(0);

    // The session they had: refused by the fresh read at once, and by the
    // cache past its age.
    for (const [k, v] of cookies) jar.set(k, v);
    expect(await helper.getFreshSessionUser()).toBeNull();
    jar.clear();
    for (const [k, v] of cookies) jar.set(k, v);
    pastTheCookieCache();
    expect(await helper.getSessionUser()).toBeNull();
    vi.useRealTimers();

    // The next sign-in by password is refused.
    const response = await passwordSignIn(a.email);
    expect(response.status).toBe(401);
    expect(await helper.getSessionUser()).toBeNull();

    // An email link to the old address makes a new user (L3), never the old id.
    const outcome = await emailLinkSignIn(a.email);
    if (outcome.user) made.push(outcome.user.id);
    expect(outcome.user?.id).not.toBe(a.id);
    expect(await sessionRows(a.id)).toBe(0);
    expect(await ourRow(a.id)).toEqual({ email: null, disabled: true });
  });
});

describe("point 5: a session read whose database read fails", () => {
  it("throws, through the helper, both fresh and once the cache has run out: the request fails and never runs as anon", async () => {
    const a = await signedIn("db-down");
    // The same app (same secret, so the same cookies) whose database is gone.
    const unreachable = new pg.Pool({
      connectionString: "postgresql://better_auth_login:x@127.0.0.1:1/postgres",
      max: 1,
      connectionTimeoutMillis: 2_000,
    });
    try {
      const down = instance.createInstance(brand, {
        pool: unreachable,
        checkPool: unreachable,
        secret,
        mail: mail.captureTransport(),
      });
      registry.useInstanceForTests(down);
      const cookies = new Map(jar);
      await expect(helper.getFreshSessionUser()).rejects.toThrow();
      jar.clear();
      for (const [k, v] of cookies) jar.set(k, v);
      pastTheCookieCache();
      await expect(helper.getSessionUser()).rejects.toThrow();
    } finally {
      vi.useRealTimers();
      registry.useInstanceForTests(auth);
      await unreachable.end();
    }
    // And back on the working instance, the same cookies are the user again.
    expect(await sessionRows(a.id)).toBe(1);
  });
});
