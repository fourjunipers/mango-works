// Step 4.3 (neon-move-plan.md §8b.9 row 4.3): the sign-in helper with the
// switch on, against the new stack, at the helper's level. A real Better
// Auth instance (packages/db's configuration, a test brand, the capturing
// mail transport) connects as better_auth_login to the stack's own database;
// next/headers is a cookie jar; the browser entry's fetch is routed to the
// instance's handler, as a browser on the app's origin would send it. The
// Data API call uses a token from our signer (@mango/db/signer), fed by the
// helper's getSessionUser(), against the stack's PostgREST.
import { randomBytes, randomUUID } from "node:crypto";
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
import { SCHEMA_FINGERPRINT_SQL, waitForRestReady } from "../testing/stack.mts";
import { addPasswordUser } from "../testing/password-user.ts";
import { migrate, restAdminUrl, restUrl, stackUrl, withClient } from "./helpers.mts";

// ---------------------------------------------------------------- the jar

const jar = new Map<string, string>();
const BASE = "http://platform.test";

/** Every request from an address of its own: the limits on tries count by it (tries.ts). */
const byte = () => Math.floor(Math.random() * 256);
const anAddress = () => `10.${byte()}.${byte()}.${byte()}`;

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers({
      origin: BASE,
      cookie: [...jar].map(([n, v]) => `${n}=${v}`).join("; "),
    }),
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

/** Keeps a response's cookies, as a browser does. */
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

/** Key A of the stack's set, for the signer (stack/.env, make-keys.mts). */
function stackPrivateKey(): string {
  const file = process.env.MW_STACK_KEYS_FILE ?? join(import.meta.dirname, ".env");
  const line = readFileSync(file, "utf8")
    .split(/\r?\n/)
    .find((l) => l.startsWith("MW_STACK_JWT_PRIVATE_KEY='"));
  if (!line) throw new Error("No stack key: start the stack with npm run stack:up -w @mango/db");
  return line.slice("MW_STACK_JWT_PRIVATE_KEY='".length, -1);
}

const brand = {
  appName: "Sign-in test",
  baseURL: BASE,
  cookiePrefix: "mw-test",
  from: "Sign-in test <sign-in@example.test>",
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
/** Holds the session-create hook at its end while set (the race tests). */
let pause: Promise<void> | null = null;
let atPause: (() => void) | null = null;

// The modules under test, loaded after the environment is set.
let helper: typeof import("../src/auth/server.ts");
let browser: typeof import("../src/auth/browser.ts");
let signer: typeof import("../src/signer/index.ts");
let mail: typeof import("../src/auth/better-auth/mail.ts");
let auth: import("../src/auth/better-auth/instance.ts").BetterAuthInstance;

const made: string[] = [];
const tag = randomUUID().slice(0, 8);
const emailFor = (what: string) => `s43-${what}-${tag}@example.test`;
const PASSWORD = "correct horse battery staple";

beforeAll(async () => {
  await migrate(stackUrl());
  // PostgREST must have this schema cache before the Data API is called. When
  // this file is the first to migrate a fresh database (as in CI), PostgREST
  // is still in its reconnect back-off from finding no schema `platform`, and
  // answers 503 PGRST002 for a few seconds after the reload message. Wait as
  // roles.stack's reloaded() does: until its cache matches the database.
  const expected = await withClient(stackUrl(), async (c) => {
    await c.query("notify pgrst, 'reload schema'");
    return (await c.query<{ x: string }>(SCHEMA_FINGERPRINT_SQL)).rows.map((r) => r.x);
  });
  await waitForRestReady({ adminUrl: restAdminUrl(), expected });
  vi.stubEnv("NEXT_PUBLIC_MW_SIGN_IN", "better-auth");
  vi.stubEnv("MW_SIGN_IN_EMAIL", "capture");
  vi.stubEnv("MW_JWT_PRIVATE_KEY", stackPrivateKey());

  const { createInstance } = await import("../src/auth/better-auth/instance.ts");
  const registry = await import("../src/auth/better-auth/registry.ts");
  mail = await import("../src/auth/better-auth/mail.ts");
  pool = new pg.Pool({ connectionString: login, max: 5 });
  checkPool = new pg.Pool({ connectionString: login, max: 2 });
  auth = createInstance(brand, {
    pool,
    checkPool,
    secret: randomBytes(32).toString("hex"),
    mail: mail.captureTransport(),
    afterSessionCheck: async () => {
      if (pause) {
        atPause?.();
        await pause;
      }
    },
  });
  registry.useInstanceForTests(auth);
  helper = await import("../src/auth/server.ts");
  browser = await import("../src/auth/browser.ts");
  signer = await import("../src/signer/index.ts");

  // The browser entry's fetch: same-origin paths go to the instance, with
  // the jar's cookies and the app's Origin; anything else is a real call.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    if (!url.startsWith("/")) return realFetch(input, init);
    const headers = new Headers(init?.headers);
    headers.set("origin", BASE);
    headers.set("x-nf-client-connection-ip", anAddress());
    headers.set("cookie", [...jar].map(([n, v]) => `${n}=${v}`).join("; "));
    const response = await auth.handler(
      new Request(BASE + url, { ...init, headers }),
    );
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
  pause = null;
  atPause = null;
});

// ---------------------------------------------------------------- steps

const owner = <T extends pg.QueryResultRow>(text: string, values: unknown[] = []) =>
  withClient(stackUrl(), async (c) => (await c.query<T>(text, values)).rows);

/** An account that brought its password (no route makes one); verified unless told otherwise. */
async function passwordUser(what: string, { emailVerified = true, password = PASSWORD } = {}) {
  const email = emailFor(what);
  const id = await addPasswordUser({ email, password, emailVerified });
  made.push(id);
  return { email, id };
}

const sessionRows = async (userId: string) =>
  Number(
    (await owner<{ n: string }>(`select count(*) as n from better_auth."session" where "userId" = $1`, [userId]))[0].n,
  );

const ourRow = async (id: string) =>
  (await owner<{ email: string | null; disabled: boolean }>(
    "select email, disabled_at is not null as disabled from platform.users where id = $1",
    [id],
  ))[0] ?? null;

const profileEmail = async (id: string) =>
  (await owner<{ email: string | null }>("select email from public.profiles where id = $1", [id]))[0]?.email;

/** A PostgREST call as the signed-in user, with our signer's token. */
async function myProfiles() {
  const session = await helper.getSessionUser();
  if (!session) throw new Error("not signed in");
  const response = await realFetch(`${restUrl()}/profiles?select=id,email`, {
    headers: { Authorization: `Bearer ${signer.userToken(session)}` },
  });
  const body = await response.text();
  // PostgREST's code and message in the failure output, not just the status.
  expect({ status: response.status, body: response.status === 200 ? "" : body }).toEqual({
    status: 200,
    body: "",
  });
  return JSON.parse(body) as { id: string; email: string | null }[];
}

// ---------------------------------------------------------------- tests

describe("sign in with a password, then the Data API as that user", () => {
  it("verified, signed in through the helper: getSessionUser is the user, and RLS sees that user through PostgREST", async () => {
    const a = await passwordUser("rls-a");
    const b = await passwordUser("rls-b");

    expect(await browser.signInWithPassword({ email: a.email, password: PASSWORD })).toEqual({ ok: true });
    expect(await helper.getSessionUser()).toEqual({ id: a.id, email: a.email });
    expect(await myProfiles()).toEqual([{ id: a.id, email: a.email }]);
    expect(await ourRow(a.id)).toEqual({ email: a.email, disabled: false });

    jar.clear();
    expect(await browser.signInWithPassword({ email: b.email, password: PASSWORD })).toEqual({ ok: true });
    expect(await myProfiles()).toEqual([{ id: b.id, email: b.email }]);
  });

  it("a wrong password is refused", async () => {
    const a = await passwordUser("wrong");
    expect(await browser.signInWithPassword({ email: a.email, password: "not it at all" })).toEqual({ ok: false });
    expect(await helper.getSessionUser()).toBeNull();
  });

  it("an unverified address cannot sign in", async () => {
    const { email, id } = await passwordUser("unverified", { emailVerified: false });
    expect(await browser.signInWithPassword({ email, password: PASSWORD })).toEqual({ ok: false });
    expect(await sessionRows(id)).toBe(0);
    expect(await helper.getSessionUser()).toBeNull();
  });

  it("a changed password is stored as Better Auth's scrypt, never a bcrypt hash", async () => {
    const { email, id } = await passwordUser("scrypt");
    expect(await browser.signInWithPassword({ email, password: PASSWORD })).toEqual({ ok: true });
    const changed = await fetch(`/auth/api/change-password`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ currentPassword: PASSWORD, newPassword: "another good password" }),
    });
    expect(changed.status).toBe(200);
    const [row] = await owner<{ password: string }>(
      `select password from better_auth.account where "userId" = $1 and "providerId" = 'credential'`,
      [id],
    );
    expect(row.password.startsWith("$2")).toBe(false);
    expect(row.password).toMatch(/^[0-9a-f]+:[0-9a-f]+$/);
  });
});

describe("a password stored as a bcrypt hash made elsewhere", () => {
  it("a user whose stored hash is GoTrue's bcrypt signs in with that password, and not with another", async () => {
    const { GOTRUE_HASH, GOTRUE_PASSWORD } = await import("../src/auth/better-auth/gotrue-hash.fixture.ts");
    const a = await passwordUser("gotrue");
    await owner(
      `update better_auth.account set password = $2 where "userId" = $1 and "providerId" = 'credential'`,
      [a.id, GOTRUE_HASH],
    );
    expect(await browser.signInWithPassword({ email: a.email, password: PASSWORD })).toEqual({ ok: false });
    expect(await browser.signInWithPassword({ email: a.email, password: GOTRUE_PASSWORD })).toEqual({ ok: true });
    expect(await helper.getSessionUser()).toEqual({ id: a.id, email: a.email });
  });
});

describe("the email link", () => {
  it("is mailed to the app's /auth/confirm with a token, and finishes there through the helper", async () => {
    const a = await passwordUser("link");
    expect(
      await browser.sendSignInLink({ email: a.email, redirectTo: `${BASE}/auth/confirm?next=%2Fshop` }),
    ).toEqual({ ok: true });
    const sent = mail.capturedMail().filter((m) => m.to === a.email).at(-1)!;
    const link = new URL(sent.url);
    expect(link.origin + link.pathname).toBe(`${BASE}/auth/confirm`);
    expect(link.searchParams.get("next")).toBe("/shop");
    const outcome = await helper.completeEmailLink(link.searchParams);
    expect(outcome).toEqual({ ok: true, user: { id: a.id, email: a.email, emailVerified: true } });
    expect(await helper.getSessionUser()).toEqual({ id: a.id, email: a.email });
    // Used once only.
    jar.clear();
    expect(await helper.completeEmailLink(link.searchParams)).toEqual({ ok: false, user: null });
  });

  it("a link to another origin is refused", async () => {
    const a = await passwordUser("elsewhere");
    expect(
      await browser.sendSignInLink({ email: a.email, redirectTo: "https://evil.test/auth/confirm" }),
    ).toEqual({ ok: false });
    expect(mail.capturedMail().filter((m) => m.to === a.email && m.subject.includes("sign-in"))).toEqual([]);
  });
});

describe("an email-link sign-up", () => {
  it("makes a Better Auth user named \"\", whose profile name is null (as Supabase leaves it)", async () => {
    const email = emailFor("link-new");
    expect(
      await browser.sendSignInLink({ email, redirectTo: `${BASE}/auth/confirm` }),
    ).toEqual({ ok: true });
    const sent = mail.capturedMail().filter((m) => m.to === email).at(-1)!;
    const outcome = await helper.completeEmailLink(new URL(sent.url).searchParams);
    expect(outcome.ok).toBe(true);
    const [user] = await owner<{ id: string; name: string }>(
      `select id, name from better_auth."user" where email = $1`,
      [email],
    );
    made.push(user.id);
    expect(user.name).toBe("");
    const [profile] = await owner<{ name: string | null; email: string | null }>(
      "select name, email from public.profiles where id = $1",
      [user.id],
    );
    expect(profile).toEqual({ name: null, email });
  });
});

// Better Auth 1.7.28: an email-link proof on a user whose address is not
// verified runs revokeUnprovenAccountAccess (plugins/magic-link/index.mjs,
// db/revoke-unproven-account-access.mjs): every account and session of the
// unproven user is deleted, then the address is marked verified.
describe("an email link on an unverified account ends its password", () => {
  it("an account with a password whose address e is not verified; e's owner signs in by email link; the first password no longer works", async () => {
    const earlier = "an earlier password";
    const { email, id } = await passwordUser("link-proof", { emailVerified: false, password: earlier });
    expect(await browser.signInWithPassword({ email, password: earlier })).toEqual({ ok: false });

    // The owner of e asks for a link and follows it.
    jar.clear();
    expect(
      await browser.sendSignInLink({ email, redirectTo: `${BASE}/auth/confirm` }),
    ).toEqual({ ok: true });
    const sent = mail.capturedMail().filter((m) => m.to === email).at(-1)!;
    const outcome = await helper.completeEmailLink(new URL(sent.url).searchParams);
    expect(outcome).toEqual({ ok: true, user: { id, email, emailVerified: true } });
    expect(await helper.getSessionUser()).toEqual({ id, email });

    // The earlier password account is gone: it no longer signs in, now
    // that the address is verified.
    expect(
      await owner(`select 1 from better_auth.account where "userId" = $1 and "providerId" = 'credential'`, [id]),
    ).toEqual([]);
    const ownerCookies = new Map(jar);
    jar.clear();
    expect(await browser.signInWithPassword({ email, password: earlier })).toEqual({ ok: false });
    expect(await sessionRows(id)).toBe(1);

    // The owner's session still works, and our row and the profile carry e.
    jar.clear();
    for (const [k, v] of ownerCookies) jar.set(k, v);
    expect(await helper.getSessionUser()).toEqual({ id, email });
    expect(await ourRow(id)).toEqual({ email, disabled: false });
    expect(await profileEmail(id)).toBe(email);
    expect(await myProfiles()).toEqual([{ id, email }]);
  });
});

describe("a disabled user gets no session (D3, L2)", () => {
  it("is refused at session create with 403 user_disabled, and no session row is left", async () => {
    const a = await passwordUser("disabled");
    expect(await browser.signInWithPassword({ email: a.email, password: PASSWORD })).toEqual({ ok: true });
    await owner("select platform_private.disable_user($1)", [a.id]);
    expect(await sessionRows(a.id)).toBe(0);

    jar.clear();
    const response = await fetch(`/auth/api/sign-in/email`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: a.email, password: PASSWORD }),
    });
    expect(response.status).toBe(403);
    expect(((await response.json()) as { code?: string }).code).toBe("user_disabled");
    expect(await sessionRows(a.id)).toBe(0);
    expect(await helper.getSessionUser()).toBeNull();
  });

  it("a disable that runs between the hook and the session insert leaves no session row", async () => {
    const a = await passwordUser("race-disable");
    // The first sign-in links the user; the second is the one raced.
    expect(await browser.signInWithPassword({ email: a.email, password: PASSWORD })).toEqual({ ok: true });
    jar.clear();
    await owner(`delete from better_auth."session" where "userId" = $1`, [a.id]);

    let release!: () => void;
    pause = new Promise<void>((r) => (release = r));
    const reached = new Promise<void>((r) => (atPause = r));
    const signIn = browser.signInWithPassword({ email: a.email, password: PASSWORD });
    await reached;
    // The hook has passed; disable the user to the end, then let the insert go.
    await owner("select platform_private.disable_user($1)", [a.id]);
    release();
    expect(await signIn).toEqual({ ok: false });
    expect(await sessionRows(a.id)).toBe(0);
  });

  it("a wipe concurrent with a sign-in leaves no session and no deadlock", async () => {
    const a = await passwordUser("race-wipe");
    expect(await browser.signInWithPassword({ email: a.email, password: PASSWORD })).toEqual({ ok: true });
    jar.clear();
    await owner(`delete from better_auth."session" where "userId" = $1`, [a.id]);

    let release!: () => void;
    pause = new Promise<void>((r) => (release = r));
    const reached = new Promise<void>((r) => (atPause = r));
    const signIn = browser.signInWithPassword({ email: a.email, password: PASSWORD });
    await reached;
    // The wipe takes the user's row and holds it, uncommitted; the sign-in's
    // insert then waits for it, and is refused once the wipe commits.
    const wiper = new pg.Client({ connectionString: stackUrl() });
    await wiper.connect();
    try {
      await wiper.query("begin");
      await wiper.query("select platform_private.wipe_user($1)", [a.id]);
      release();
      await new Promise((r) => setTimeout(r, 500));
      await wiper.query("commit");
    } finally {
      await wiper.end();
    }
    expect(await signIn).toEqual({ ok: false });
    expect(await sessionRows(a.id)).toBe(0);
    expect(await owner(`select id from better_auth."user" where id = $1`, [a.id])).toEqual([]);
  });
});

describe("a change of email takes effect only when the new address is verified", () => {
  it("our row and the profile get a new, verified address at the next session insert", async () => {
    const a = await passwordUser("change");
    const next = emailFor("changed");
    expect(await browser.signInWithPassword({ email: a.email, password: PASSWORD })).toEqual({ ok: true });
    const ctx = await auth.$context;
    await ctx.internalAdapter.updateUser(a.id, { email: next, emailVerified: true });
    expect(await ourRow(a.id)).toEqual({ email: a.email, disabled: false });
    expect(await profileEmail(a.id)).toBe(a.email);

    // The next session insert carries it to our row and the profile.
    jar.clear();
    expect(await browser.signInWithPassword({ email: next, password: PASSWORD })).toEqual({ ok: true });
    expect(await ourRow(a.id)).toEqual({ email: next, disabled: false });
    expect(await profileEmail(a.id)).toBe(next);
  });

  it("an update that would change the email without verifying it is refused", async () => {
    const a = await passwordUser("noverify");
    const ctx = await auth.$context;
    await expect(
      ctx.internalAdapter.updateUser(a.id, { email: emailFor("sneaky") }),
    ).rejects.toMatchObject({ body: { code: "email_not_verified" } });
    expect((await owner<{ email: string }>(`select email from better_auth."user" where id = $1`, [a.id]))[0].email).toBe(a.email);
  });
});

describe("the fresh session (K6, §8b.5)", () => {
  it("skips the 5-minute cookie cache: a deleted session is still seen through the cache, never by the fresh call", async () => {
    const a = await passwordUser("fresh");
    expect(await browser.signInWithPassword({ email: a.email, password: PASSWORD })).toEqual({ ok: true });
    expect(await helper.getFreshSessionUser()).toEqual({ id: a.id, email: a.email });
    await owner(`delete from better_auth."session" where "userId" = $1`, [a.id]);
    expect(await helper.getSessionUser()).toEqual({ id: a.id, email: a.email });
    expect(await helper.getFreshSessionUser()).toBeNull();
    await expect(helper.requireFreshSession()).rejects.toThrow(helper.FreshSessionRequired);
  });

  it("a recent sign-in: the session's beginning in the database, which a renewal does not move; signing in again begins a new one", async () => {
    const a = await passwordUser("recent");
    const signIn = () => browser.signInWithPassword({ email: a.email, password: PASSWORD });
    const begun = (ago: string) =>
      owner(`update better_auth."session" set "createdAt" = now() - $2::interval where "userId" = $1`, [a.id, ago]);
    expect(await signIn()).toEqual({ ok: true });
    expect(await helper.requireRecentSignIn(10)).toEqual({ id: a.id, email: a.email });
    await begun("9 minutes");
    expect(await helper.requireRecentSignIn(10)).toEqual({ id: a.id, email: a.email });
    // Begun two days ago and due for its daily renewal: renewed, and still not recent.
    await begun("2 days");
    await owner(
      `update better_auth."session" set "updatedAt" = now() - interval '2 days', "expiresAt" = now() + interval '5 days' where "userId" = $1`,
      [a.id],
    );
    await expect(helper.requireRecentSignIn(10)).rejects.toThrow(helper.RecentSignInRequired);
    const [renewed] = await owner<{ yes: boolean }>(
      `select "updatedAt" > now() - interval '1 minute' as yes from better_auth."session" where "userId" = $1`,
      [a.id],
    );
    expect(renewed.yes).toBe(true);
    await expect(helper.requireRecentSignIn(10)).rejects.toThrow(helper.RecentSignInRequired);
    expect(await signIn()).toEqual({ ok: true });
    expect(await helper.requireRecentSignIn(10)).toEqual({ id: a.id, email: a.email });
  });
});

describe("what the instance does not offer", () => {
  it("no deleteUser, no password reset, no token route", async () => {
    const a = await passwordUser("offers");
    expect(await browser.signInWithPassword({ email: a.email, password: PASSWORD })).toEqual({ ok: true });
    const post = (path: string, body: unknown) =>
      fetch(`/auth/api${path}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
    expect((await post("/delete-user", {})).ok).toBe(false);
    expect(await sessionRows(a.id)).toBeGreaterThan(0);
    expect((await post("/request-password-reset", { email: a.email })).ok).toBe(false);
    expect((await fetch(`/auth/api/token`, { method: "GET" })).status).toBe(404);
    expect((await fetch(`/auth/api/jwks`, { method: "GET" })).status).toBe(404);
  });
});
