/**
 * The platform app, built and served against the local new stack with the
 * switch on (Neon move step 5.2; neon-move-plan.md §7.5, "Stage 5 build
 * outline", row 5.2): its real `npm run build` and `next start`, sign-in
 * through Better Auth's tables, data through PostgREST
 * (testing/built-app.mts).
 *
 * A session from getSessionUser() in the built app is accepted by
 * userToken(): a user signs up through the app, verifies through the mail
 * the app's capturing transport kept, signs in through the app, and loads
 * the start page, which reads through platform-server. The page shows the
 * shops of that user's memberships, which RLS lets through only with the
 * user's own token, and nothing of another shop.
 *
 * A signed-out request reads nothing: every platform page that reads data
 * is behind sign-in (proxy.ts sends a signed-out visitor to /login).
 *
 * Heavy (a production build): not in the unit run. npm run
 * test:built-apps -w @mango/db, with the stack up and every migration
 * loaded; CI runs it in its own job.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type http from "node:http";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  bringUpApp,
  freePort,
  startPassThroughProxy,
  type RunningApp,
} from "../testing/built-app.mts";
import { withStackDb } from "../testing/stack.mts";
import { Jar, fakeProvidersInBuild, steps } from "../testing/built-sign-in-steps.mts";
import { pgInServerEntry } from "../testing/proxy-bundle.mts";

const run = randomUUID().slice(0, 8);
const shop = (k: string) => ({
  id: randomUUID(),
  name: `Built ${k} ${run}`,
  slug: `built-${k}-${run}`,
});
const A1 = shop("a1");
const A2 = shop("a2");
const B = shop("b");
const OTHER_USER = randomUUID();
const EMAIL = `built-platform-${run}@example.test`;
const PASSWORD = randomBytes(18).toString("base64url");

let proxy: http.Server;
let app: RunningApp;
let userId = "";

/** The app's own sign-in cookies from an answer, as one Cookie header. */
const cookiesOf = (answer: Response) =>
  answer.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");

async function post(path: string, body: unknown, cookie = "") {
  return fetch(`${app.origin}${path}`, {
    method: "POST",
    redirect: "manual",
    headers: {
      "content-type": "application/json",
      origin: app.origin,
      ...(cookie ? { cookie } : {}),
    },
    body: JSON.stringify(body),
  });
}

async function page(path: string, cookie = "") {
  const answer = await fetch(`${app.origin}${path}`, {
    redirect: "manual",
    headers: cookie ? { cookie } : {},
  });
  return { status: answer.status, location: answer.headers.get("location"), html: await answer.text() };
}

beforeAll(async () => {
  proxy = await startPassThroughProxy();
  const port = Number(process.env.MW_BUILT_PLATFORM_PORT ?? (await freePort()));
  app = await bringUpApp("platform", port, {
    build: process.env.MW_BUILT_SKIP_BUILD !== "1",
    // Google and LINE offered and faked inside next start (step 4.7).
    fakeProviders: true,
  });

  // Three shops, made as the database's owner. B has a member of its own,
  // so there are other rows for RLS to keep out.
  await withStackDb(async (c) => {
    await c.query("begin");
    for (const s of [A1, A2, B]) {
      await c.query(
        `insert into platform.tenants (id, name, slug, country, currency, locale)
         values ($1, $2, $3, 'PT', 'EUR', 'pt-PT')`,
        [s.id, s.name, s.slug],
      );
      await c.query(
        `insert into platform.locations (tenant_id, name, is_default, timezone)
         values ($1, 'Main', true, 'Europe/Lisbon')`,
        [s.id],
      );
    }
    await c.query("insert into platform.users (id, email) values ($1, $2)", [
      OTHER_USER,
      `built-platform-other-${run}@example.test`,
    ]);
    await c.query(
      "insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, 'owner')",
      [B.id, OTHER_USER],
    );
    await c.query("commit");
  });
}, 900_000);

afterAll(async () => {
  await app?.stop();
  proxy?.close();
  await withStackDb(async (c) => {
    await c.query("begin");
    await c.query("set local lock_timeout = '5s'");
    // Audit rows refuse a delete (append-only); a test's own shop may go.
    await c.query("set local session_replication_role = replica");
    await c.query("delete from platform.audit_events where tenant_id = any($1::uuid[])", [
      [A1.id, A2.id, B.id],
    ]);
    await c.query("set local session_replication_role = origin");
    await c.query("delete from platform.tenants where id = any($1::uuid[])", [[A1.id, A2.id, B.id]]);
    const made = await c.query<{ id: string }>(
      `select id from better_auth."user" where email like '%' || $1 || '%'
       union select "userId" from better_auth.account where "accountId" like '%' || $1 || '%'`,
      [run],
    );
    const users = [OTHER_USER, ...(userId ? [userId] : []), ...made.rows.map((r) => r.id)];
    await c.query(`delete from better_auth.verification where value like '%' || $1 || '%' or identifier like '%' || $1 || '%'`, [run]);
    await c.query(`delete from better_auth.session where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth.account where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [users]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [users]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [users]);
    await c.query("commit");
  });
});

describe("the platform app, built with the switch on, against the new stack", () => {
  let session = "";

  it("signs a user up through the app: no session before the address is verified", async () => {
    const answer = await post("/auth/api/sign-up/email", {
      email: EMAIL,
      password: PASSWORD,
      name: "Built Platform",
    });
    expect(answer.status, await answer.clone().text()).toBe(200);
    expect(cookiesOf(answer)).not.toMatch(/session_token=/);
    const { rows } = await withStackDb((c) =>
      c.query<{ id: string; verified: boolean }>(
        `select id, "emailVerified" as verified from better_auth."user" where email = $1`,
        [EMAIL],
      ),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0].verified).toBe(false);
    userId = rows[0].id;
  });

  it("verifies the address through the mail the built app kept", async () => {
    const mail = app.readMail().filter((m) => m.to === EMAIL);
    expect(mail).toHaveLength(1);
    const link = new URL(mail[0].url);
    expect(link.origin).toBe(app.origin);
    const answer = await fetch(link, { redirect: "manual" });
    expect([200, 302, 303, 307]).toContain(answer.status);
    const { rows } = await withStackDb((c) =>
      c.query<{ verified: boolean }>(
        `select "emailVerified" as verified from better_auth."user" where id = $1`,
        [userId],
      ),
    );
    expect(rows[0].verified).toBe(true);
  });

  it("signs in through the app with the password: a session cookie", async () => {
    const answer = await post("/auth/api/sign-in/email", { email: EMAIL, password: PASSWORD });
    expect(answer.status, await answer.clone().text()).toBe(200);
    session = cookiesOf(answer);
    expect(session).toMatch(/mw-platform\.session_token=/);
  });

  it("the start page, read through platform-server with the user's own token, shows the user's shops and no other", async () => {
    // Memberships in A1 and A2, given after the sign-in: the page reads them
    // on this request, through RLS, as the session's user.
    await withStackDb((c) =>
      c.query(
        `insert into platform.memberships (tenant_id, user_id, role)
         values ($1, $3, 'owner'), ($2, $3, 'staff')`,
        [A1.id, A2.id, userId],
      ),
    );
    const start = await page("/", session);
    expect(start.status, start.location ?? "").toBe(200);
    expect(start.html.includes(A1.name), "the page names " + A1.name).toBe(true);
    expect(start.html.includes(A2.name), "the page names " + A2.name).toBe(true);
    expect(start.html.includes(`/${A1.slug}/`), "the page names " + `/${A1.slug}/`).toBe(true);
    expect(start.html.includes(B.name), "the page names " + B.name).toBe(false);
    expect(start.html.includes(B.slug), "the page names " + B.slug).toBe(false);
  });

  it("another shop's pages are not found for the user; their own shop's are served", async () => {
    const own = await page(`/${A1.slug}/team`, session);
    expect(own.status, own.location ?? "").toBe(200);
    expect(own.html.includes(A1.name), "the page names " + A1.name).toBe(true);
    const other = await page(`/${B.slug}/team`, session);
    expect(other.status).toBe(404);
    expect(other.html.includes(B.name), "the page names " + B.name).toBe(false);
  });

  it("signed out, the same pages read nothing: the start page and a shop's page send the visitor to sign in", async () => {
    for (const path of ["/", `/${A1.slug}/team`]) {
      const answer = await page(path);
      expect(answer.status).toBe(307);
      expect(new URL(answer.location!, app.origin).pathname).toBe("/login");
      expect(answer.html.includes(A1.name), "the page names " + A1.name).toBe(false);
    }
    const login = await page("/login");
    expect(login.status).toBe(200);
  });
});

// Neon step 4.7: stage 4's "done when" proved again with the switch on, in
// the built app (neon-move-plan.md §7.5 row 4; §8b.9 row 4.7).
describe("4.7: the platform, built with the switch on: stage 4's done-when", () => {
  const { post, get, lastMail, providerSignIn } = steps(() => app);
  const email = (what: string) => `built-p47-${what}-${run}@example.test`;
  const sub = (what: string) => `U${run.replaceAll("-", "")}${what}`;

  const signedUpAndVerified = async (what: string, jar: Jar) => {
    const address = email(what);
    expect((await post("/auth/api/sign-up/email", { email: address, password: PASSWORD, name: "P47" })).status).toBe(200);
    await get(lastMail(address).url);
    expect((await post("/auth/api/sign-in/email", { email: address, password: PASSWORD }, jar)).status).toBe(200);
    return address;
  };

  const userIdOf = async (address: string) =>
    (await withStackDb((c) =>
      c.query<{ id: string }>(`select id from better_auth."user" where email = $1`, [address]),
    )).rows[0]?.id;

  it("the fake providers are in no file of the build's output", () => {
    if (process.env.MW_BUILT_SKIP_BUILD === "1") return;
    expect(fakeProvidersInBuild("platform")).toEqual([]);
  });

  // Neon step 5.8: Netlify runs proxy.ts on the Edge (Deno). The built proxy
  // loads no pg and no adapter, by name or by its trace; Better Auth's own
  // route (on Node) does, by each of the two, which shows each half of the
  // check reads the build. The finder lists the trace's package files (under
  // node_modules) and the entry's own files that load pg by name (never
  // under node_modules), so the halves are told apart by that.
  it("the built proxy contains no pg; the Better Auth route does, in its trace and by name", () => {
    const next = join(import.meta.dirname, "../../../apps/platform/.next");
    expect(pgInServerEntry(next, "middleware")).toEqual([]);
    const route = pgInServerEntry(next, "app/auth/api/[...all]/route");
    const traced = route.filter((p) => /(^|\/)node_modules\//.test(p));
    const byName = route.filter((p) => !/(^|\/)node_modules\//.test(p));
    expect(traced.length, "the route's trace lists pg's files").toBeGreaterThan(0);
    expect(byName.length, "a file of the route loads pg by name").toBeGreaterThan(0);
  });

  it("email verification is required: an email-and-password sign-up can't sign in, or reach a signed-in page, before the link is followed", async () => {
    const jar = new Jar();
    const address = email("unverified");
    const up = await post("/auth/api/sign-up/email", { email: address, password: PASSWORD, name: "P47" }, jar);
    expect(up.status).toBe(200);
    expect(jar.names().filter((n) => n.endsWith("session_token"))).toEqual([]);
    const signIn = await post("/auth/api/sign-in/email", { email: address, password: PASSWORD }, jar);
    expect(signIn.status).toBe(403);
    expect(jar.names().filter((n) => n.endsWith("session_token"))).toEqual([]);
    const start = await get("/", jar);
    expect(start.status).toBe(307);
    expect(new URL(start.location!, app.origin).pathname).toBe("/login");
    // Once the mailed link is followed, the same password signs in.
    await get(lastMail(address).url);
    expect((await post("/auth/api/sign-in/email", { email: address, password: PASSWORD }, jar)).status).toBe(200);
  });

  it("Google: a new user signs in through the app's callback (the provider faked)", async () => {
    const jar = new Jar();
    const r = await providerSignIn("google", { sub: sub("g"), email: email("google"), email_verified: true }, jar);
    expect(r.to.pathname).toBe("/auth/callback");
    expect(r.to.searchParams.get("error")).toBeNull();
    expect(jar.names()).toContain("mw-platform.session_token");
    const back = await get(r.to.toString(), jar);
    expect(back.status).toBe(307);
    expect(new URL(back.location!, app.origin).pathname).toBe("/");
  });

  it("LINE: a new user with no email signs in through the app's callback", async () => {
    const jar = new Jar();
    const r = await providerSignIn("line", { sub: sub("l") }, jar);
    expect(r.to.searchParams.get("error")).toBeNull();
    expect(jar.names()).toContain("mw-platform.session_token");
  });

  it("LINE: an ID token with a wrong signature signs nobody in", async () => {
    const jar = new Jar();
    const wrong = sub("bad");
    const r = await providerSignIn("line", { sub: wrong, wrongSignature: true }, jar);
    expect(r.to.searchParams.get("error")).not.toBeNull();
    expect(jar.names().filter((n) => n.endsWith("session_token"))).toEqual([]);
    const { rows } = await withStackDb((c) =>
      c.query(`select 1 from better_auth.account where "providerId" = 'line' and "accountId" = $1`, [wrong]),
    );
    expect(rows).toEqual([]);
  });

  it("the spike's third forgery: an update-user request carrying a role changes no role, and the next page still runs as the user", async () => {
    const jar = new Jar();
    const address = await signedUpAndVerified("forgery", jar);
    const id = (await userIdOf(address))!;
    await withStackDb((c) =>
      c.query("insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, 'owner')", [A1.id, id]),
    );
    const before = await withStackDb((c) =>
      c.query<{ role: string }>("select role from public.profiles where id = $1", [id]),
    );
    const forged = await post("/auth/api/update-user", { role: "service_role", name: "Forged" }, jar);
    expect(forged.status, await forged.clone().text()).toBeGreaterThanOrEqual(200);
    const { rows: columns } = await withStackDb((c) =>
      c.query(
        `select column_name from information_schema.columns
         where table_schema = 'better_auth' and table_name = 'user' and column_name = 'role'`,
      ),
    );
    expect(columns).toEqual([]);
    const after = await withStackDb((c) =>
      c.query<{ role: string }>("select role from public.profiles where id = $1", [id]),
    );
    expect(after.rows).toEqual(before.rows);
    // The pages read through platform-server with a token the signer makes:
    // still as this user, so their own shop's page is served and another
    // shop's is not found (as service_role, RLS would let B's through).
    const own = await get(`/${A1.slug}/team`, jar);
    expect(own.status, own.location ?? "").toBe(200);
    expect(own.html.includes(A1.name), "the page names " + A1.name).toBe(true);
    const other = await get(`/${B.slug}/team`, jar);
    expect(other.status).toBe(404);
    expect(other.html.includes(B.name), "the page names " + B.name).toBe(false);
  });

  it("rule 1: a change-of-email link followed signed out is refused, and the user's address is unchanged", async () => {
    const jar = new Jar();
    const address = await signedUpAndVerified("change", jar);
    const id = (await userIdOf(address))!;
    const target = email("change-target");
    expect((await post("/auth/api/change-email", { newEmail: target, callbackURL: "/" }, jar)).status).toBe(200);
    const link = lastMail(target).url;

    const out = await get(link);
    expect(out.status).toBe(302);
    expect(out.location).toBe(`${app.origin}/login?error=email-change`);
    const login = await get(out.location!);
    expect(login.status).toBe(200);
    expect(login.html).toContain("Open it there, or ask for a new link.");
    expect(await userIdOf(address)).toBe(id);
    expect(await userIdOf(target)).toBeUndefined();

    // Signed in as someone else: refused too; the page says so to them.
    const other = new Jar();
    await signedUpAndVerified("change-other", other);
    const asOther = await get(link, other);
    expect(asOther.location).toBe(`${app.origin}/login?error=email-change`);
    const shown = await get(asOther.location!, other);
    expect(shown.status).toBe(200);
    expect(await userIdOf(address)).toBe(id);

    // In the requester's own session: changed, verified.
    const own = await get(link, jar);
    expect(own.status).toBe(302);
    expect(await userIdOf(target)).toBe(id);
  });

  it("rule 2: a LINE-only user's verification link works only in that user's own session", async () => {
    const jar = new Jar();
    const address = email("r2");
    const r = await providerSignIn("line", { sub: sub("r2"), email: address }, jar);
    expect(r.location ?? "").not.toContain("error=");
    const verified = async () =>
      (
        await withStackDb((c) =>
          c.query<{ id: string; verified: boolean }>(
            `select id, "emailVerified" as verified from better_auth."user" where email = $1`,
            [address],
          ),
        )
      ).rows[0];
    const before = await verified();
    expect(before.verified).toBe(false);
    expect(
      (await post("/auth/api/send-verification-email", { email: address, callbackURL: "/" }, jar)).status,
    ).toBe(200);
    const link = lastMail(address).url;

    // Signed out (the owner of the address, on another device): refused
    // before the route, no cookie, still unverified; the page says why.
    const out = await get(link);
    expect(out.status).toBe(302);
    expect(out.location).toBe(`${app.origin}/login?error=email-change`);
    expect(out.setCookies).toEqual([]);
    expect(await verified()).toEqual(before);
    expect((await get(out.location!)).html).toContain("Open it there, or ask for a new link.");

    // Signed in as someone else: refused too.
    const other = new Jar();
    await providerSignIn("line", { sub: sub("r2other") }, other);
    const asOther = await get(link, other);
    expect(asOther.location).toBe(`${app.origin}/login?error=email-change`);
    expect(await verified()).toEqual(before);

    // In that user's own session: verified.
    const own = await get(link, jar);
    expect(own.status).toBe(302);
    expect(own.location ?? "").not.toContain("error=");
    expect(await verified()).toEqual({ id: before.id, verified: true });
  });
});
