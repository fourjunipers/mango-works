/**
 * Signing out with Better Auth, on the real library (in-memory tables).
 * `ok` says the session is known to be over: read back from the tables,
 * never from the cookie cache. Anything else is not ok, and this app's own
 * session cookies are cleared either way.
 */
import { betterAuth, type BetterAuthOptions } from "better-auth";
import { APIError } from "better-auth/api";
import { memoryAdapter } from "better-auth/adapters/memory";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { configureSignIn, resetBrandForTests } from "./brand-registry";

type Written = { name: string; value: string; options: Record<string, unknown> };
const web = vi.hoisted(() => ({
  cookies: new Map<string, string>(),
  written: [] as Written[],
}));
const current = vi.hoisted(() => ({ auth: null as unknown }));

vi.mock("next/headers", () => ({
  headers: async () =>
    new Headers({ cookie: [...web.cookies].map(([k, v]) => `${k}=${v}`).join("; ") }),
  cookies: async () => ({
    // As Next.js's store: what this request has set already is there too.
    getAll: () =>
      [
        ...new Map([
          ...web.cookies,
          ...web.written.map((c) => [c.name, c.value] as const),
        ]),
      ].map(([name, value]) => ({ name, value })),
    set: (name: string, value: string, options: Record<string, unknown>) =>
      web.written.push({ name, value, options }),
  }),
}));
vi.mock("./registry", () => ({
  betterAuthInstance: () => {
    if (!current.auth) throw new Error("the instance can't be built");
    return current.auth;
  },
  signInPools: () => null,
}));
vi.mock("./role-sync", () => ({ syncAdminRoleNow: async () => {} }));

const { signOut } = await import("./server-paths");

const EMAIL = "someone@example.test";
type Row = Record<string, unknown>;
let tables: Record<string, Row[]>;
const down = { delete: false, read: false };
let errors: ReturnType<typeof vi.spyOn>;

function build(baseURL: string) {
  tables = { user: [], session: [], account: [], verification: [] };
  const base = memoryAdapter(tables);
  return betterAuth({
    baseURL,
    secret: "x".repeat(40),
    logger: { disabled: true },
    emailAndPassword: { enabled: true },
    advanced: { cookiePrefix: "mw-platform" },
    session: { cookieCache: { enabled: true, maxAge: 300 } },
    database: (options: BetterAuthOptions) => {
      const real = base(options);
      const fail = () => {
        throw Object.assign(new Error(`connect refused for ${EMAIL}`), { code: "ECONNREFUSED" });
      };
      return {
        ...real,
        delete: (x) => (down.delete ? fail() : real.delete(x)),
        deleteMany: (x) => (down.delete ? fail() : real.deleteMany(x)),
        findOne: (x) => (down.read ? fail() : real.findOne(x)),
        findMany: (x) => (down.read ? fail() : real.findMany(x)),
      } as typeof real;
    },
  });
}

async function signIn(baseURL = "http://localhost:3200") {
  const auth = build(baseURL);
  current.auth = auth;
  const answer = await auth.api.signUpEmail({
    body: { email: EMAIL, password: "a-test-password", name: "a" },
    returnHeaders: true,
  });
  web.cookies.clear();
  for (const line of answer.headers.getSetCookie()) {
    const pair = line.split(";")[0];
    web.cookies.set(pair.slice(0, pair.indexOf("=")), pair.slice(pair.indexOf("=") + 1));
  }
  expect(tables.session).toHaveLength(1);
  expect([...web.cookies.keys()].some((n) => n.endsWith("session_data"))).toBe(true);
  return auth;
}

/** What the browser is left with: the last write of each name wins. */
function left() {
  const jar = new Map(web.cookies);
  for (const { name, value, options } of web.written)
    if (options.maxAge === 0) jar.delete(name);
    else jar.set(name, value);
  return [...jar.keys()];
}

beforeEach(() => {
  resetBrandForTests();
  configureSignIn({ appName: "T", cookiePrefix: "mw-platform", from: "a@b.test", emails: {} } as never);
  current.auth = null;
  web.cookies.clear();
  web.written = [];
  down.delete = down.read = false;
  errors = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe("the session is over", () => {
  it("signed out: ok, the row gone, the cookies cleared", async () => {
    await signIn();
    expect(await signOut()).toEqual({ ok: true });
    expect(tables.session).toEqual([]);
    expect(left()).toEqual([]);
    expect(errors).not.toHaveBeenCalled();
  });

  it("gone from the database but still in the cookie cache: ok", async () => {
    const auth = await signIn();
    tables.session.length = 0;
    // The cache alone still answers with the user.
    const { headers } = await import("next/headers");
    expect((await auth.api.getSession({ headers: await headers() }))?.user.email).toBe(EMAIL);
    expect(await signOut()).toEqual({ ok: true });
    expect(left()).toEqual([]);
  });

  it("no session at all: ok", async () => {
    await signIn();
    web.cookies.clear();
    expect(await signOut()).toEqual({ ok: true });
  });
});

describe("not known to be over: not ok, and the cookies are cleared", () => {
  it("still in the database (the delete failed)", async () => {
    await signIn();
    down.delete = true;
    expect(await signOut()).toEqual({ ok: false });
    expect(tables.session).toHaveLength(1);
    expect(left()).toEqual([]);
  });

  it("the read-back fails", async () => {
    await signIn();
    down.read = true;
    down.delete = true;
    expect(await signOut()).toEqual({ ok: false });
    expect(left()).toEqual([]);
  });

  it("the library's sign-out throws", async () => {
    const auth = await signIn();
    current.auth = {
      api: {
        getSession: auth.api.getSession,
        signOut: async () => {
          throw new APIError("INTERNAL_SERVER_ERROR", { code: "SOMETHING_NEW", message: "No session" });
        },
      },
    };
    expect(await signOut()).toEqual({ ok: false });
    expect(left()).toEqual([]);
  });

  it("the read-back throws another code, whatever its words: not ok", async () => {
    const auth = await signIn();
    current.auth = {
      api: {
        signOut: auth.api.signOut,
        getSession: async () => {
          throw APIError.from("UNAUTHORIZED", { code: "SOMETHING_NEW", message: "Session not found" });
        },
      },
    };
    expect(await signOut()).toEqual({ ok: false });
    expect(left()).toEqual([]);
  });

  it("the read-back is refused with any error: not ok", async () => {
    const auth = await signIn();
    current.auth = {
      api: {
        signOut: auth.api.signOut,
        getSession: async () => {
          throw APIError.from("UNAUTHORIZED", { code: "FAILED_TO_GET_SESSION", message: "x" });
        },
      },
    };
    expect(await signOut()).toEqual({ ok: false });
    expect(left()).toEqual([]);
  });

  it("a cookie renewed during the request is cleared too", async () => {
    await signIn();
    current.auth = {
      api: {
        signOut: async () => ({
          headers: new Headers([
            ["set-cookie", "mw-platform.session_data.0=new; Path=/; HttpOnly; SameSite=Lax"],
            ["set-cookie", "mw-platform.session_data.1=new; Path=/; HttpOnly; SameSite=Lax"],
          ]),
        }),
        getSession: async () => ({ user: { id: "u1" } }),
      },
    };
    expect(await signOut()).toEqual({ ok: false });
    // They really were set, by this request alone.
    expect(web.written.filter((c) => c.value === "new")).toHaveLength(2);
    expect([...web.cookies.keys()].some((n) => /\.\d$/.test(n))).toBe(false);
    expect(left()).toEqual([]);
  });

  it("the read-back renews nothing: a session due for renewal keeps its end", async () => {
    await signIn();
    // 7 days long, renewed after 1: with 2 left it is due.
    const end = new Date(Date.now() + 2 * 24 * 3600_000);
    tables.session[0].expiresAt = end;
    down.delete = true;
    expect(await signOut()).toEqual({ ok: false });
    expect(tables.session[0].expiresAt).toEqual(end);
    expect(web.written.every((c) => c.value === "")).toBe(true);
  });

  it("the instance can't be built", async () => {
    await signIn();
    current.auth = null;
    expect(await signOut()).toEqual({ ok: false });
    expect(left()).toEqual([]);
  });

  it("the log line holds a code only: no token, no email", async () => {
    await signIn();
    const token = String(tables.session[0].token);
    down.delete = down.read = true;
    await signOut();
    expect(errors).toHaveBeenCalledOnce();
    const [line, ...rest] = errors.mock.calls[0] as unknown[];
    expect(rest).toEqual([]);
    expect(line).toMatch(/^auth: sign-out not confirmed \([A-Za-z0-9_]{1,40}\)$/);
    expect(line).not.toContain(token);
    expect(line).not.toContain(EMAIL);
  });
});

describe("which cookies are cleared when the library couldn't", () => {
  const OWN = [
    "mw-platform.session_token",
    "mw-platform.session_data",
    "mw-platform.session_data.0",
    "mw-platform.session_data.1",
    "mw-platform.dont_remember",
  ];
  const SECURE = OWN.map((name) => `__Secure-${name}`);
  const OTHERS = [
    "moto-mangos.session_token",
    "__Secure-moto-mangos.session_token",
    "moto-mangos.session_data.0",
    "xmw-platform.session_token",
    "mw-platform.session_data.x",
    "mw-platform.session_tokens",
    "mw-platformxsession_token",
    "sb-test-auth-token",
    "mw-refreshed",
    "locale",
  ];

  it("this app's session cookies: split ones and the __Secure- names; nothing else", async () => {
    for (const name of [...OWN, ...SECURE, ...OTHERS]) web.cookies.set(name, "v");
    expect(await signOut()).toEqual({ ok: false });
    expect(web.written.map((c) => c.name).sort()).toEqual([...OWN, ...SECURE].sort());
    expect(left()).toEqual(OTHERS);
  });

  it.each(["http://localhost:3200", "https://platform.example.test"])(
    "with the path and attributes Better Auth sets them with (%s)",
    async (baseURL) => {
      const auth = await signIn(baseURL);
      const { authCookies } = await (auth as unknown as {
        $context: Promise<{
          authCookies: Record<string, { name: string; attributes: Record<string, unknown> }>;
        }>;
      }).$context;
      current.auth = null;
      await signOut();
      expect(web.written.map((c) => c.name).sort()).toEqual([...web.cookies.keys()].sort());
      for (const cookie of [authCookies.sessionToken, authCookies.sessionData]) {
        const cleared = web.written.find((c) => c.name === cookie.name);
        expect(cleared?.value).toBe("");
        expect(cleared?.options).toEqual({ ...cookie.attributes, maxAge: 0 });
      }
    },
  );
});
