// Step 4.4 (neon-move-plan.md §8b.9 row 4.4; point 10, trial T4 as a test):
// two Better Auth instances, the platform's and Moto Mangos', built by the
// same packages/db code with their own brands, cookies and pools, on one set
// of tables (schema better_auth) in the stack's own database, as
// better_auth_login.
//
//   - A sign-up in each app makes one user each.
//   - The same person in both apps is one user: one Better Auth user, one
//     platform.users row, one profile; sign-ups of one address in both at
//     once make one user too.
//   - Moto Mangos' session-create after-hook sets the admin role
//     (platform_private.sync_admin_role(), migration 20261223000100); the
//     platform's instance has no such hook.
//   - The hook never fails a sign-in: with the function made to fail for
//     real (better_auth_login's EXECUTE taken away for the call), the
//     sign-in still succeeds, and the log line has the error's code and
//     never the email.
import { randomBytes, randomUUID } from "node:crypto";
import pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { migrate, stackUrl, withClient } from "./helpers.mts";

vi.mock("server-only", () => ({}));

const login = (() => {
  const u = new URL(stackUrl());
  u.username = "better_auth_login";
  u.password = process.env.MW_STACK_BETTER_AUTH_PASSWORD ?? "better-auth-local";
  return u.toString();
})();

const tag = randomUUID().slice(0, 8);
const emailFor = (what: string) => `s44-${what}-${tag}@example.test`;
const PASSWORD = "correct horse battery staple";

/** Moto Mangos' ADMIN_EMAILS for this file. */
const listed = new Set<string>();

type App = {
  name: string;
  base: string;
  prefix: string;
  instance: import("../src/auth/better-auth/instance.ts").BetterAuthInstance;
  pools: pg.Pool[];
};

let mail: typeof import("../src/auth/better-auth/mail.ts");
let platform: App;
let moto: App;
const made = new Set<string>();

const emails = (appName: string) => ({
  verifyAddress: ({ url }: { url: string }) => ({
    subject: `${appName}: confirm`,
    text: url,
    html: `<a href="${url}">Confirm</a>`,
  }),
  signInLink: ({ url }: { url: string }) => ({
    subject: `${appName}: sign in`,
    text: url,
    html: `<a href="${url}">Sign in</a>`,
  }),
});

beforeAll(async () => {
  await migrate(stackUrl());
  const { createInstance } = await import("../src/auth/better-auth/instance.ts");
  mail = await import("../src/auth/better-auth/mail.ts");
  const transport = mail.captureTransport();
  const build = (
    name: string,
    base: string,
    prefix: string,
    adminRoleSync?: { isListed: (email: string | null) => boolean },
  ): App => {
    const pool = new pg.Pool({ connectionString: login, max: 5 });
    const checkPool = new pg.Pool({ connectionString: login, max: 2 });
    const instance = createInstance(
      {
        appName: name,
        baseURL: base,
        cookiePrefix: prefix,
        from: `${name} <sign-in@example.test>`,
        emails: emails(name),
        ...(adminRoleSync && { adminRoleSync }),
      },
      { pool, checkPool, secret: randomBytes(32).toString("hex"), mail: transport },
    );
    return { name, base, prefix, instance, pools: [pool, checkPool] };
  };
  platform = build("Mango Works", "http://platform.test", "mw-platform");
  moto = build("Moto Mangos", "http://moto.test", "moto-mangos", {
    isListed: (email) => !!email && listed.has(email.toLowerCase()),
  });
}, 180_000);

afterAll(async () => {
  for (const app of [platform, moto]) for (const p of app?.pools ?? []) await p.end();
  await withClient(stackUrl(), async (c) => {
    const ids = (
      await c.query<{ id: string }>(`select id from better_auth."user" where email like $1`, [`%-${tag}@example.test`])
    ).rows.map((r) => r.id);
    for (const id of made) if (!ids.includes(id)) ids.push(id);
    await c.query("begin");
    await c.query(`delete from better_auth.verification where value like '%' || $1 || '%'`, [tag]);
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [ids]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [ids]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [ids]);
    await c.query("commit");
  });
}, 60_000);

beforeEach(() => {
  mail.clearCapturedMail();
  listed.clear();
});

const owner = async <T extends pg.QueryResultRow>(text: string, values: unknown[] = []) =>
  withClient(stackUrl(), async (c) => (await c.query<T>(text, values)).rows);

/** A request to an app's instance, as a browser on that app's origin sends it. */
async function call(app: App, path: string, body?: unknown) {
  const response = await app.instance.handler(
    new Request(app.base + "/auth/api" + path, {
      method: body === undefined ? "GET" : "POST",
      headers: { origin: app.base, "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    }),
  );
  const cookies = response.headers.getSetCookie().map((line) => line.split("=")[0]);
  const json = (await response.json().catch(() => null)) as {
    user?: { id: string };
    token?: string | null;
  } | null;
  return { status: response.status, json, cookies };
}

const signUp = (app: App, email: string) =>
  call(app, "/sign-up/email", { email, password: PASSWORD, name: "Two Apps" });

const signIn = (app: App, email: string) =>
  call(app, "/sign-in/email", { email, password: PASSWORD });

/** Follows the last verification link mailed to an address through the app that sent it. */
async function verify(app: App, email: string) {
  const sent = mail.capturedMail().filter((m) => m.to === email).at(-1);
  if (!sent) throw new Error(`no mail to ${email}`);
  expect(new URL(sent.url).origin).toBe(app.base);
  const response = await app.instance.handler(new Request(sent.url, { headers: { origin: app.base } }));
  expect(response.status).toBeLessThan(400);
}

async function rowsFor(email: string) {
  const [counts] = await owner<{ ba: string; ours: string; profiles: string }>(
    `select (select count(*) from better_auth."user" where email = $1) as ba,
            (select count(*) from platform.users where email = $1) as ours,
            (select count(*) from public.profiles where email = $1) as profiles`,
    [email],
  );
  return { ba: Number(counts.ba), ours: Number(counts.ours), profiles: Number(counts.profiles) };
}

const roleOf = async (id: string) =>
  (await owner<{ role: string }>("select role from public.profiles where id = $1", [id]))[0]?.role;

async function verifiedIn(app: App, what: string) {
  const email = emailFor(what);
  const up = await signUp(app, email);
  expect(up.status).toBe(200);
  await verify(app, email);
  const [row] = await owner<{ id: string }>(`select id from better_auth."user" where email = $1`, [email]);
  made.add(row.id);
  return { email, id: row.id };
}

describe("two apps, one set of tables (point 10, T4)", () => {
  it("a sign-up in each app makes one user each, and each app's session cookie has its own name", async () => {
    const a = await verifiedIn(platform, "each-platform");
    const b = await verifiedIn(moto, "each-moto");
    expect(a.id).not.toBe(b.id);

    // Our row and the profile are made by the link, at the first session.
    const inPlatform = await signIn(platform, a.email);
    const inMoto = await signIn(moto, b.email);
    expect([inPlatform.status, inMoto.status]).toEqual([200, 200]);
    for (const email of [a.email, b.email]) expect(await rowsFor(email)).toEqual({ ba: 1, ours: 1, profiles: 1 });
    expect(inPlatform.cookies.some((c) => c.startsWith("mw-platform."))).toBe(true);
    expect(inPlatform.cookies.some((c) => c.startsWith("moto-mangos."))).toBe(false);
    expect(inMoto.cookies.some((c) => c.startsWith("moto-mangos."))).toBe(true);
    expect(inMoto.cookies.some((c) => c.startsWith("mw-platform."))).toBe(false);
  });

  it("the same person signing up in both apps is one user: one Better Auth user, one users row, one profile, the same id in each app", async () => {
    const person = await verifiedIn(platform, "same");
    const again = await signUp(moto, person.email);
    expect(again.json?.token ?? null).toBeNull();
    expect((await rowsFor(person.email)).ba).toBe(1);

    const inPlatform = await signIn(platform, person.email);
    const inMoto = await signIn(moto, person.email);
    expect(inPlatform.json?.user?.id).toBe(person.id);
    expect(inMoto.json?.user?.id).toBe(person.id);
    expect(await rowsFor(person.email)).toEqual({ ba: 1, ours: 1, profiles: 1 });
    const sessions = await owner<{ n: string }>(
      `select count(*) as n from better_auth."session" where "userId" = $1`,
      [person.id],
    );
    expect(Number(sessions[0].n)).toBe(2);
  });

  it("the same address signing up in both apps at once makes one user", async () => {
    const email = emailFor("at-once");
    const answers = await Promise.all([signUp(platform, email), signUp(moto, email)]);
    expect(answers.some((a) => a.status === 200)).toBe(true);
    expect(await rowsFor(email)).toEqual({ ba: 1, ours: 0, profiles: 0 });
    const [row] = await owner<{ id: string }>(`select id from better_auth."user" where email = $1`, [email]);
    made.add(row.id);
  });
});

describe("the admin role at sign-in (step 4.4): Moto Mangos' hook only", () => {
  it("a listed, verified person becomes admin when signing in to Moto Mangos; signing in to the platform leaves the role alone", async () => {
    const person = await verifiedIn(moto, "admin");
    listed.add(person.email);

    expect((await signIn(platform, person.email)).status).toBe(200);
    expect(await roleOf(person.id)).toBe("customer");

    expect((await signIn(moto, person.email)).status).toBe(200);
    expect(await roleOf(person.id)).toBe("admin");

    listed.clear();
    expect((await signIn(platform, person.email)).status).toBe(200);
    expect(await roleOf(person.id)).toBe("admin");

    expect((await signIn(moto, person.email)).status).toBe(200);
    expect(await roleOf(person.id)).toBe("customer");
  });

  it("a sign-up's first session gets the role too (the hook runs after the link has committed)", async () => {
    const email = emailFor("first");
    listed.add(email);
    const up = await signUp(moto, email);
    expect(up.status).toBe(200);
    await verify(moto, email);
    const first = await signIn(moto, email);
    expect(first.status).toBe(200);
    made.add(first.json!.user!.id);
    expect(await roleOf(first.json!.user!.id)).toBe("admin");
  });

  it("never fails the sign-in when the function fails: the sign-in succeeds, the log has the code and not the email, the role is unchanged", async () => {
    const person = await verifiedIn(moto, "fails");
    // A first session makes the profile (not listed yet: stays customer).
    expect((await signIn(moto, person.email)).status).toBe(200);
    listed.add(person.email);
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    // A real failure of the function alone: better_auth_login loses EXECUTE
    // for the call (42501). Holding the profile's row would not do: the
    // session insert's own link (link_user) takes that row too and would
    // fail the session first. The stack's files run one at a time.
    const grant = (verb: "revoke" | "grant") =>
      owner(
        `${verb} execute on function platform_private.sync_admin_role(uuid, boolean) ${verb === "revoke" ? "from" : "to"} better_auth_login`,
      );
    await grant("revoke");
    let answer: Awaited<ReturnType<typeof signIn>>;
    try {
      answer = await signIn(moto, person.email);
    } finally {
      await grant("grant");
    }
    const lines = log.mock.calls.map((c) => c.map(String).join(" "));
    log.mockRestore();
    expect(answer.status).toBe(200);
    expect(answer.json?.user?.id).toBe(person.id);
    expect(lines).toEqual(["sign-in: admin role sync failed (42501)"]);
    expect(lines.join("\n")).not.toContain(person.email);
    expect(await roleOf(person.id)).toBe("customer");
    // With the grant back, the next sign-in sets it.
    expect((await signIn(moto, person.email)).status).toBe(200);
    expect(await roleOf(person.id)).toBe("admin");
  }, 60_000);
});
