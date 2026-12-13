/**
 * Moto Mangos, built and served against the local new stack with the switch
 * on (Neon move step 5.2; neon-move-plan.md §7.5, "Stage 5 build outline",
 * row 5.2): its real `npm run build` and `next start`, its data through
 * PostgREST (testing/built-app.mts).
 *
 * A signed-out page reads public data with the anon token: a shop page,
 * read on the request (a shop made after the app started), shows a live
 * shop and nothing of a draft one, which RLS keeps from anon; the home page
 * shows the stations (the baseline's reference rows) from station_list().
 *
 * Step 4.7 adds Moto Mangos signed in, and stage 4's "done when" with the
 * switch on: every sign-in method (Google and LINE faked inside next start),
 * email verification required, LINE's wrong signature, the spike's third
 * forgery and rule 1 (a change-of-email link only in the requester's
 * session).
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
const LIVE = { id: randomUUID(), name: `Built live shop ${run}`, slug: `built-live-${run}` };
const DRAFT = { id: randomUUID(), name: `Built draft shop ${run}`, slug: `built-draft-${run}` };

let proxy: http.Server;
let app: RunningApp;
let station = "";

async function page(path: string) {
  const answer = await fetch(`${app.origin}${path}`, { redirect: "manual" });
  return { status: answer.status, html: await answer.text() };
}

beforeAll(async () => {
  proxy = await startPassThroughProxy();
  const port = Number(process.env.MW_BUILT_MARKETPLACE_PORT ?? (await freePort()));
  app = await bringUpApp("marketplace", port, {
    build: process.env.MW_BUILT_SKIP_BUILD !== "1",
    // Google and LINE offered and faked inside next start (step 4.7).
    fakeProviders: true,
  });
  await withStackDb(async (c) => {
    await c.query(
      `insert into public.shops (id, name, slug, status)
       values ($1, $2, $3, 'live'), ($4, $5, $6, 'draft')`,
      [LIVE.id, LIVE.name, LIVE.slug, DRAFT.id, DRAFT.name, DRAFT.slug],
    );
    const { rows } = await c.query<{ name: string }>(
      "select name_en as name from public.stations order by name_en limit 1",
    );
    station = rows[0].name;
  });
}, 900_000);

afterAll(async () => {
  await app?.stop();
  proxy?.close();
  await withStackDb((c) =>
    c.query("delete from public.shops where id = any($1::uuid[])", [[LIVE.id, DRAFT.id]]),
  );
  // The users step 4.7's tests made (their addresses and LINE subs carry the run).
  await withStackDb(async (c) => {
    await c.query("begin");
    const { rows } = await c.query<{ id: string }>(
      `select id from better_auth."user" where email like '%' || $1 || '%'
       union select "userId" from better_auth.account where "accountId" like '%' || $1 || '%'`,
      [run],
    );
    const ids = rows.map((r) => r.id);
    await c.query(`delete from better_auth.verification where value like '%' || $1 || '%' or identifier like '%' || $1 || '%'`, [run]);
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [ids]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [ids]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [ids]);
    await c.query("commit");
  });
});

describe("Moto Mangos, built with the switch on, against the new stack, signed out", () => {
  it("a shop page reads the live shop with the anon token, on the request", async () => {
    const shop = await page(`/shops/${LIVE.slug}`);
    expect(shop.status).toBe(200);
    expect(shop.html.includes(LIVE.name), "the page names " + LIVE.name).toBe(true);
  });

  it("a draft shop, which RLS keeps from anon, is not shown", async () => {
    const shop = await page(`/shops/${DRAFT.slug}`);
    expect(shop.html.includes(DRAFT.name), "the page names " + DRAFT.name).toBe(false);
  });

  it("the home page shows the stations, read with the anon token", async () => {
    const home = await page("/");
    expect(home.status).toBe(200);
    expect(home.html.includes(station), "the page names " + station).toBe(true);
  });
});

// Neon step 4.7: Moto Mangos signed in, and stage 4's "done when" with the
// switch on (neon-move-plan.md §7.5 row 4; §8b.9 row 4.7).
describe("4.7: Moto Mangos, built with the switch on: signed in, and stage 4's done-when", () => {
  const { post, get, lastMail, providerSignIn } = steps(() => app);
  const PASSWORD = randomBytes(18).toString("base64url");
  const email = (what: string) => `built-m47-${what}-${run}@example.test`;
  const sub = (what: string) => `U${run.replaceAll("-", "")}${what}`;
  const sessionCookie = "moto-mangos.session_token";

  /** An email-link sign-in, as the login form makes it, in `jar`. */
  async function emailLink(address: string, jar: Jar) {
    const asked = await post("/auth/api/sign-in/magic-link", { email: address, callbackURL: "/auth/confirm" }, jar);
    expect(asked.status, await asked.clone().text()).toBe(200);
    const confirm = await get(lastMail(address).url, jar);
    expect(confirm.status).toBeGreaterThanOrEqual(300);
    expect(confirm.status).toBeLessThan(400);
    expect(new URL(confirm.location!, app.origin).searchParams.get("error")).toBeNull();
    expect(jar.names()).toContain(sessionCookie);
  }

  const userIdOf = async (address: string) =>
    (await withStackDb((c) =>
      c.query<{ id: string }>(`select id from better_auth."user" where email = $1`, [address]),
    )).rows[0]?.id;

  it("the fake providers are in no file of the build's output", () => {
    if (process.env.MW_BUILT_SKIP_BUILD === "1") return;
    expect(fakeProvidersInBuild("marketplace")).toEqual([]);
  });

  // Neon step 5.8: Netlify runs proxy.ts on the Edge (Deno). The built proxy
  // loads no pg and no adapter, by name or by its trace; Better Auth's own
  // route (on Node) does, by each of the two, which shows each half of the
  // check reads the build. The finder lists the trace's package files (under
  // node_modules) and the entry's own files that load pg by name (never
  // under node_modules), so the halves are told apart by that.
  it("the built proxy contains no pg; the Better Auth route does, in its trace and by name", () => {
    const next = join(import.meta.dirname, "../../../apps/marketplace/.next");
    expect(pgInServerEntry(next, "middleware")).toEqual([]);
    const route = pgInServerEntry(next, "app/auth/api/[...all]/route");
    const traced = route.filter((p) => /(^|\/)node_modules\//.test(p));
    const byName = route.filter((p) => !/(^|\/)node_modules\//.test(p));
    expect(traced.length, "the route's trace lists pg's files").toBeGreaterThan(0);
    expect(byName.length, "a file of the route loads pg by name").toBeGreaterThan(0);
  });

  it("signed in by email link: the account page reads the user's own profile through the data path", async () => {
    const jar = new Jar();
    const address = email("link");
    await emailLink(address, jar);
    const account = await get("/account", jar);
    expect(account.status, account.location ?? "").toBe(200);
    expect(account.html.includes(address), "the page shows " + address).toBe(true);
    // Signed out, the same page sends the visitor to sign in.
    const out = await get("/account");
    expect(out.status).toBe(307);
    expect(new URL(out.location!, app.origin).pathname).toBe("/login");
  });

  it("Google: a new user signs in through the app's callback and reaches the account page", async () => {
    const jar = new Jar();
    const address = email("google");
    const r = await providerSignIn("google", { sub: sub("g"), email: address, email_verified: true }, jar);
    expect(r.to.pathname).toBe("/auth/callback");
    expect(r.to.searchParams.get("error")).toBeNull();
    expect(jar.names()).toContain(sessionCookie);
    const account = await get("/account", jar);
    expect(account.status, account.location ?? "").toBe(200);
    expect(account.html.includes(address), "the page shows " + address).toBe(true);
  });

  it("LINE: a new user with no email signs in and reaches the account page", async () => {
    const jar = new Jar();
    const r = await providerSignIn("line", { sub: sub("l") }, jar);
    expect(r.to.searchParams.get("error")).toBeNull();
    expect(jar.names()).toContain(sessionCookie);
    const account = await get("/account", jar);
    expect(account.status, account.location ?? "").toBe(200);
  });

  it("LINE: an ID token with a wrong signature signs nobody in", async () => {
    const jar = new Jar();
    const wrong = sub("bad");
    const r = await providerSignIn("line", { sub: wrong, wrongSignature: true }, jar);
    expect(r.to.searchParams.get("error")).not.toBeNull();
    expect(jar.names()).not.toContain(sessionCookie);
    const { rows } = await withStackDb((c) =>
      c.query(`select 1 from better_auth.account where "providerId" = 'line' and "accountId" = $1`, [wrong]),
    );
    expect(rows).toEqual([]);
  });

  it("email verification is required: an email-and-password sign-up through the app's route can't sign in, or reach the account page, before the link is followed", async () => {
    const jar = new Jar();
    const address = email("unverified");
    const up = await post("/auth/api/sign-up/email", { email: address, password: PASSWORD, name: "M47" }, jar);
    expect(up.status).toBe(200);
    expect(jar.names()).not.toContain(sessionCookie);
    expect((await post("/auth/api/sign-in/email", { email: address, password: PASSWORD }, jar)).status).toBe(403);
    expect(jar.names()).not.toContain(sessionCookie);
    const account = await get("/account", jar);
    expect(account.status).toBe(307);
    await get(lastMail(address).url);
    expect((await post("/auth/api/sign-in/email", { email: address, password: PASSWORD }, jar)).status).toBe(200);
  });

  it("the spike's third forgery: an update-user request carrying a role changes no role", async () => {
    const jar = new Jar();
    const address = email("forgery");
    await emailLink(address, jar);
    const id = (await userIdOf(address))!;
    const role = () =>
      withStackDb((c) => c.query<{ role: string }>("select role from public.profiles where id = $1", [id]));
    const before = (await role()).rows;
    await post("/auth/api/update-user", { role: "service_role", name: "Forged" }, jar);
    expect((await role()).rows).toEqual(before);
    const account = await get("/account", jar);
    expect(account.status, account.location ?? "").toBe(200);
    expect(account.html.includes(address), "the page shows " + address).toBe(true);
  });

  it("rule 1: a change-of-email link followed signed out, or as someone else, is refused; in the requester's session it works", async () => {
    const jar = new Jar();
    const sub1 = sub("chg");
    await providerSignIn("line", { sub: sub1 }, jar);
    const { rows } = await withStackDb((c) =>
      c.query<{ userId: string }>(
        `select "userId" from better_auth.account where "providerId" = 'line' and "accountId" = $1`,
        [sub1],
      ),
    );
    const id = rows[0].userId;
    const target = email("change-target");
    expect((await post("/auth/api/change-email", { newEmail: target, callbackURL: "/account" }, jar)).status).toBe(200);
    const link = lastMail(target).url;

    const out = await get(link);
    expect(out.location).toBe(`${app.origin}/login?error=email-change`);
    expect(await userIdOf(target)).toBeUndefined();

    const other = new Jar();
    await emailLink(email("change-other"), other);
    expect((await get(link, other)).location).toBe(`${app.origin}/login?error=email-change`);
    expect(await userIdOf(target)).toBeUndefined();

    const own = await get(link, jar);
    expect(own.status).toBe(302);
    expect(await userIdOf(target)).toBe(id);
  });

  it("rule 2: a Google-only user's verification link works only in that user's own session", async () => {
    const jar = new Jar();
    const address = email("r2");
    const r = await providerSignIn("google", { sub: `g-${run}-r2`, email: address, email_verified: false }, jar);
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
      (await post("/auth/api/send-verification-email", { email: address, callbackURL: "/account" }, jar)).status,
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
