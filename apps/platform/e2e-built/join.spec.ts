// The invitation page (/join) in a phone-sized browser, against the app
// built with Better Auth on: opening a link, signing in, joining, every way
// back to the page, and that the link's token is nowhere it should not be.
//
// The token is a secret, in a test's output too. So: none in a test's name or
// an expect(), openLink() drops Playwright's own words (they quote the
// address), and no trace is kept (it would hold every address and body).
import { randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import {
  expect as baseExpect,
  test as baseTest,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { address, lastMail, lineSub, ownClientAddress, playProvider, refuseProvider } from "./steps";

const expect = baseExpect.configure({ timeout: 15_000 });
const test = baseTest.extend({});
test.use({ viewport: { width: 375, height: 812 }, hasTouch: true, trace: "off" });

const run = randomUUID().slice(0, 8);
const shop = (what: string) => ({
  id: randomUUID(),
  name: `Built join ${what} ${run}`,
  slug: `built-join-${what}-${run}`,
});
const ONE = shop("one");
const TWO = shop("two");
const PASSWORD = `correct horse battery staple ${run}`;
type Person = { id: string; email: string; state: Awaited<ReturnType<BrowserContext["storageState"]>> };
let owner: Person;
const people: string[] = [];

/** Someone with an email and a password, signed up, verified and signed in through the app. */
async function person(browser: Browser, baseURL: string, what: string): Promise<Person> {
  const email = address(`join-${what}`);
  const context = await browser.newContext({ baseURL });
  await ownClientAddress(context);
  const headers = { origin: baseURL };
  const data = { email, password: PASSWORD, name: `Built ${what}` };
  expect((await context.request.post("/auth/api/sign-up/email", { headers, data })).status()).toBe(200);
  await context.request.get((await lastMail(email)).url);
  expect((await context.request.post("/auth/api/sign-in/email", { headers, data })).status()).toBe(200);
  const state = await context.storageState();
  await context.close();
  const id = await withLocalStackDb(async (c) =>
    (await c.query<{ id: string }>(`select id from better_auth."user" where email = $1`, [email])).rows[0].id,
  );
  people.push(id);
  return { id, email, state };
}

/** A link as the shop's owner makes it: the token, to be told to nobody. */
async function link(to: { id: string }, role = "staff"): Promise<string> {
  return withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: owner.id, role: "authenticated" }),
    ]);
    await c.query("set local role authenticated");
    const { rows } = await c.query<{ made: { ok: boolean; token: string } }>(
      "select platform.create_team_invitation(p_tenant_id => $1, p_role => $2::platform.platform_role) as made",
      [to.id, role],
    );
    await c.query("commit");
    if (!rows[0].made.ok) throw new Error("no link was made");
    return rows[0].made.token;
  });
}

const roleOf = (shopId: string, userId: string) =>
  withLocalStackDb(async (c) =>
    (
      await c.query<{ role: string }>(
        "select role::text from platform.memberships where tenant_id = $1 and user_id = $2",
        [shopId, userId],
      )
    ).rows.map((r) => r.role).join(),
  );

/** Taps the link, as in a chat, on a page of this site. */
async function tapLink(page: Page, token: string) {
  await page.goto("/offline.html");
  await page.evaluate((t) => {
    const a = document.createElement("a");
    a.href = `/join?openExternalBrowser=1#${t}`;
    document.body.append(a);
    a.click();
  }, token);
}

/** Opens the link as LINE sends it. */
async function openLink(page: Page, token: string) {
  const failed = await page
    .goto(`/join?openExternalBrowser=1#${token}`)
    .then(() => false, () => true);
  if (failed) throw new Error("the link's page did not open");
}

const nowOpen = (page: Page, to: { name: string }, role = "Staff") =>
  expect(page.getByRole("heading", { name: `Join ${to.name} as ${role}` })).toBeVisible();
const joinButton = (page: Page) => page.getByRole("button", { name: "Join", exact: true });
const another = (page: Page) => page.getByRole("button", { name: "Use another account" });
const line = (page: Page) => page.getByRole("button", { name: "Continue with LINE" });
const google = (page: Page) => page.getByRole("button", { name: "Continue with Google" });
const CANT = "We couldn't sign you in that way. If you already use this app, sign in the same way as before.";
const AGAIN = "Open the invitation link again from your chat.";

async function withPassword(page: Page, who: Person) {
  await page.getByLabel("Email").fill(who.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
}

/** A browser of `who`'s own, phone-sized. */
async function browserOf(browser: Browser, baseURL: string, who?: Person) {
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 375, height: 812 },
    storageState: who?.state,
  });
  await ownClientAddress(context);
  return context;
}

test.beforeAll(async ({ browser, baseURL }) => {
  owner = await person(browser, baseURL!, "owner");
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    for (const s of [ONE, TWO]) {
      await c.query(
        `insert into platform.tenants (id, name, slug, country, currency, locale)
         values ($1, $2, $3, 'SG', 'SGD', 'en-SG')`,
        [s.id, s.name, s.slug],
      );
      await c.query(
        `insert into platform.locations (tenant_id, name, is_default, timezone)
         values ($1, 'Main', true, 'Asia/Singapore')`,
        [s.id],
      );
      await c.query(
        "insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, 'owner')",
        [s.id, owner.id],
      );
    }
    await c.query("commit");
  });
});

test.afterAll(async () => {
  await withLocalStackDb(async (c) => {
    const shops = [ONE.id, TWO.id];
    await c.query("begin");
    await c.query("set local lock_timeout = '5s'");
    // Audit rows refuse a delete (append-only); a test's own shops may go.
    await c.query("set local session_replication_role = replica");
    await c.query("delete from platform.audit_events where tenant_id = any($1::uuid[])", [shops]);
    await c.query("set local session_replication_role = origin");
    await c.query("delete from platform.tenants where id = any($1::uuid[])", [shops]);
    await c.query(`delete from better_auth.session where "userId" = any($1::uuid[])`, [people]);
    await c.query(`delete from better_auth.account where "userId" = any($1::uuid[])`, [people]);
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [people]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [people]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [people]);
    await c.query("commit");
  });
});

test.beforeEach(async ({ context }) => ownClientAddress(context));

test.describe("joining", () => {
  test("a new LINE user with no email: the link, LINE, Join, and into the shop", async ({ page }) => {
    const asked = await playProvider(page, "line", { sub: lineSub("join") });
    await openLink(page, await link(ONE));
    await expect(page.getByText("Sign in to see this invitation.")).toBeVisible();
    await expect(page.getByText(ONE.name)).toHaveCount(0);
    await line(page).click();
    await nowOpen(page, ONE);
    await expect(page).toHaveURL(/\/join$/);
    expect(asked[0].searchParams.get("prompt")).toBeNull();
    await joinButton(page).click();
    await expect(page).toHaveURL(new RegExp(`/${ONE.slug}/`));
  });

  test("signed in already: straight to the invitation; the role is the link's; the link works once", async ({ browser, baseURL }) => {
    const who = await person(browser, baseURL!, "manager");
    const token = await link(ONE, "manager");
    const context = await browserOf(browser, baseURL!, who);
    const page = await context.newPage();
    await openLink(page, token);
    await nowOpen(page, ONE, "Manager");
    await expect(page.getByText("You're signed in as Built manager.")).toBeVisible();
    // Nothing is wider than the phone.
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    // Looking spends nothing.
    expect(await roleOf(ONE.id, who.id)).toBe("");
    await joinButton(page).click();
    await expect(page).toHaveURL(new RegExp(`/${ONE.slug}/`));
    expect(await roleOf(ONE.id, who.id)).toBe("manager");
    expect((await context.cookies()).map((c) => c.name)).not.toContain("mw-join-token");

    // The same link again: they are in the shop; someone else: it is used.
    await openLink(page, token);
    await expect(page.getByText("You're already in this shop.")).toBeVisible();
    await page.getByRole("link", { name: "Open", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/${ONE.slug}/`));
    await context.close();
    const other = await browserOf(browser, baseURL!, await person(browser, baseURL!, "late"));
    const late = await other.newPage();
    await openLink(late, token);
    await expect(late.getByText("This link has already been used. Ask the shop for a new one.")).toBeVisible();
    await expect(late.getByText(ONE.name)).toHaveCount(0);
    await other.close();
  });

  test("with the password on the page itself, then Join", async ({ page, browser, baseURL }) => {
    const who = await person(browser, baseURL!, "password");
    await openLink(page, await link(ONE, "driver"));
    await withPassword(page, who);
    await nowOpen(page, ONE, "Driver");
    await joinButton(page).click();
    await expect(page).toHaveURL(new RegExp(`/${ONE.slug}/`));
    expect(await roleOf(ONE.id, who.id)).toBe("driver");
  });

  test("two shops in two tabs: the older tab joins nothing and shows the invitation there is now", async ({ browser, baseURL }) => {
    const who = await person(browser, baseURL!, "tabs");
    const context = await browserOf(browser, baseURL!, who);
    const first = await context.newPage();
    await openLink(first, await link(ONE));
    await nowOpen(first, ONE);
    const second = await context.newPage();
    await openLink(second, await link(TWO, "mechanic"));
    await nowOpen(second, TWO, "Mechanic");
    await joinButton(first).click();
    await expect(first.getByText("The invitation on this page has changed. Check it, then press Join.")).toBeVisible();
    await nowOpen(first, TWO, "Mechanic");
    expect(await roleOf(ONE.id, who.id)).toBe("");
    expect(await roleOf(TWO.id, who.id)).toBe("");
    await joinButton(first).click();
    await expect(first).toHaveURL(new RegExp(`/${TWO.slug}/`));
    expect(await roleOf(TWO.id, who.id)).toBe("mechanic");
    await context.close();
  });

  test("another link opened in the same tab, only the part after # new: the new invitation", async ({ browser, baseURL }) => {
    const context = await browserOf(browser, baseURL!, await person(browser, baseURL!, "sametab"));
    const page = await context.newPage();
    await openLink(page, await link(ONE));
    await nowOpen(page, ONE);
    const token = await link(TWO);
    await page.evaluate((t) => {
      location.hash = t;
    }, token);
    await nowOpen(page, TWO);
    await expect(page).toHaveURL(/\/join$/);
    await context.close();
  });

  test("Back after joining: Join does nothing but ask for the link again", async ({ browser, baseURL }) => {
    const context = await browserOf(browser, baseURL!, await person(browser, baseURL!, "back"));
    const page = await context.newPage();
    await openLink(page, await link(ONE));
    await joinButton(page).click();
    await expect(page).toHaveURL(new RegExp(`/${ONE.slug}/`));
    await page.goBack();
    // The page may be the kept one, with its old button, or a new one.
    await expect(joinButton(page).or(page.getByText(AGAIN))).toBeVisible();
    if (await joinButton(page).isVisible()) await joinButton(page).click();
    await expect(page.getByText(AGAIN)).toBeVisible();
    await context.close();
  });

  test("someone disabled who still has a session: refused, and the link is not spent", async ({ browser, baseURL }) => {
    const who = await person(browser, baseURL!, "disabled");
    const token = await link(ONE);
    const context = await browserOf(browser, baseURL!, who);
    const page = await context.newPage();
    await openLink(page, token);
    await nowOpen(page, ONE);
    await withLocalStackDb((c) => c.query("update platform.users set disabled_at = now() where id = $1", [who.id]));
    await joinButton(page).click();
    await expect(page.getByText("This account can't join a shop.")).toBeVisible();
    expect(await roleOf(ONE.id, who.id)).toBe("");
    await context.close();
    const other = await browserOf(browser, baseURL!, await person(browser, baseURL!, "after"));
    const next = await other.newPage();
    await openLink(next, token);
    await nowOpen(next, ONE);
    await other.close();
  });

  test("the session ended elsewhere: sign in again on the page, then Join", async ({ browser, baseURL }) => {
    const who = await person(browser, baseURL!, "ended");
    const context = await browserOf(browser, baseURL!, who);
    const page = await context.newPage();
    await openLink(page, await link(ONE));
    await nowOpen(page, ONE);
    await withLocalStackDb((c) => c.query(`delete from better_auth.session where "userId" = $1`, [who.id]));
    await joinButton(page).click();
    await expect(page.getByText("Please sign in again.")).toBeVisible();
    expect(await roleOf(ONE.id, who.id)).toBe("");
    await withPassword(page, who);
    await nowOpen(page, ONE);
    await joinButton(page).click();
    await expect(page).toHaveURL(new RegExp(`/${ONE.slug}/`));
    await context.close();
  });
});

test.describe("inside LINE's own browser", () => {
  const LINE = {
    Android:
      "Mozilla/5.0 (Linux; Android 14; SM-A546E Build/UP1A.231005.007; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/126.0.6478.71 Mobile Safari/537.36 Line/14.2.0/IAB",
    iPhone:
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Safari Line/14.2.0",
  };
  const ON_JOIN =
    "You're inside LINE, where Google sign-in doesn't work. To use Google, copy the invitation link from the chat and open it in your browser, such as Chrome or Safari.";
  const ON_LOGIN =
    "You're inside LINE, where Google sign-in doesn't work. To use Google, open this site in your browser, such as Chrome or Safari.";
  const inside = (page: Page) => page.getByText("You're inside LINE");
  const lineContext = async (browser: Browser, baseURL: string, userAgent?: string) => {
    const context = await browser.newContext({ baseURL, userAgent, viewport: { width: 375, height: 812 } });
    await ownClientAddress(context);
    return context;
  };

  test("/join and /login: no Google button, and one line that says why; any other browser as before", async ({ browser, baseURL }) => {
    const token = await link(ONE);
    for (const userAgent of [LINE.Android, LINE.iPhone, undefined]) {
      const context = await lineContext(browser, baseURL!, userAgent);
      const page = await context.newPage();
      for (const [open, words] of [
        [() => openLink(page, token), ON_JOIN],
        [() => page.goto("/login").then(() => {}), ON_LOGIN],
      ] as const) {
        await open();
        await expect(line(page)).toBeEnabled();
        await expect(page.getByLabel("Password")).toBeVisible();
        await expect(page.getByRole("button", { name: "Email me a sign-in link instead" })).toBeVisible();
        await expect(google(page)).toHaveCount(userAgent ? 0 : 1);
        await expect(inside(page)).toHaveCount(userAgent ? 1 : 0);
        if (userAgent) await expect(page.getByText(words, { exact: true })).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
      }
      await context.close();
    }
  });

  test("the emailed sign-in link opens in another browser, without the invitation: says to open the link again", async ({ browser, baseURL }) => {
    const who = await person(browser, baseURL!, "mailed");
    const token = await link(ONE);
    const inLine = await lineContext(browser, baseURL!, LINE.Android);
    const page = await inLine.newPage();
    await openLink(page, token);
    await page.getByRole("button", { name: "Email me a sign-in link instead" }).click();
    await page.getByLabel("Email").fill(who.email);
    await page.getByRole("button", { name: "Email me a link" }).click();
    await expect(page.getByText("Check your email for a sign-in link. It works for one hour.")).toBeVisible();
    const mail = await lastMail(who.email);
    await inLine.close();
    const other = await lineContext(browser, baseURL!);
    const there = await other.newPage();
    const opened = await there.goto(mail.url).then(() => true, () => false);
    expect(opened, "the emailed link opened").toBe(true);
    await expect(there).toHaveURL(/\/join$/);
    await expect(there.getByText(AGAIN)).toBeVisible();
    expect(await roleOf(ONE.id, who.id)).toBe("");
    await other.close();
  });
});

test.describe("every way back to /join", () => {
  test("cancelled, and a LINE email that belongs to a Google account: the same address and the same words", async ({ page, browser, baseURL }) => {
    const email = address("join-match");
    const other = await browserOf(browser, baseURL!);
    const first = await other.newPage();
    await playProvider(first, "google", { sub: lineSub("jg"), email, email_verified: true });
    await first.goto("/login");
    await google(first).click();
    await expect(first.getByText("You're not in a shop yet")).toBeVisible();
    await other.close();

    await openLink(page, await link(ONE));
    const stop = await refuseProvider(page, "line");
    await line(page).click();
    await expect(page.getByText(CANT)).toBeVisible();
    await expect(page).toHaveURL(/\/join\?error=signin#?$/);
    const cancelled = await page.locator("main").innerText();
    await stop();

    await playProvider(page, "line", { sub: lineSub("jm"), email });
    await line(page).click();
    await page.waitForURL(/\/auth\/|\/join/);
    await expect(page.getByText(CANT)).toBeVisible();
    await expect(page).toHaveURL(/\/join\?error=signin#?$/);
    expect(await page.locator("main").innerText()).toBe(cancelled);

    // The same way as before works, and the invitation is still there.
    await playProvider(page, "google", { sub: lineSub("jg2"), email: address("join-fresh"), email_verified: true });
    await google(page).click();
    await nowOpen(page, ONE);
    await expect(page).toHaveURL(/\/join$/);
  });

  test("Use another account: this device only; Google shows its account list, LINE gets nothing extra", async ({ browser, baseURL }) => {
    const who = await person(browser, baseURL!, "wrong");
    const elsewhere = await browserOf(browser, baseURL!);
    const away = await elsewhere.newPage();
    await away.goto("/login");
    await withPassword(away, who);
    await expect(away.getByText("You're not in a shop yet")).toBeVisible();

    const context = await browserOf(browser, baseURL!, who);
    const page = await context.newPage();
    await openLink(page, await link(ONE));
    await nowOpen(page, ONE);
    await another(page).click();
    await expect(page).toHaveURL(/\/join\?switch=1$/);
    await expect(page.getByText("Sign in to see this invitation.")).toBeVisible();
    await expect(page.getByText(ONE.name)).toHaveCount(0);

    const stop = await refuseProvider(page, "line");
    const lineAsked = stop.asked;
    await line(page).click();
    await expect(page.getByText(CANT)).toBeVisible();
    expect(lineAsked[0].searchParams.get("prompt")).toBeNull();
    await stop();

    await page.goto("/join?switch=1");
    const asked = await playProvider(page, "google", { sub: lineSub("jw"), email: address("join-right"), email_verified: true });
    await google(page).click();
    await nowOpen(page, ONE);
    await expect(page).toHaveURL(/\/join$/);
    expect(asked[0].searchParams.get("prompt")).toBe("select_account");
    await joinButton(page).click();
    await expect(page).toHaveURL(new RegExp(`/${ONE.slug}/`));
    expect(await roleOf(ONE.id, who.id)).toBe("");

    // The other device is still signed in: read from the database, not a cache.
    const left = await withLocalStackDb((c) =>
      c.query(`select 1 from better_auth.session where "userId" = $1`, [who.id]),
    );
    expect(left.rowCount).toBeGreaterThan(0);
    await away.reload();
    await expect(away.getByText("You're not in a shop yet")).toBeVisible();
    await context.close();
    await elsewhere.close();
  });
});

test.describe("keeping the link", () => {
  test("the sign-in buttons are off until the token is kept; if that fails, Try again", async ({ page }) => {
    let letGo = () => {};
    const held = new Promise<void>((resolve) => (letGo = resolve));
    let tries = 0;
    await page.route(/\/join(\?|#|$)/, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      tries += 1;
      if (tries > 1) return route.fallback();
      await held;
      await route.abort();
    });
    await openLink(page, await link(ONE));
    await expect.poll(() => tries).toBe(1);
    await expect(line(page)).toBeDisabled();
    await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeDisabled();
    letGo();
    await expect(page.getByText("We couldn't open the invitation. Try again.")).toBeVisible();
    // Not cleared: the address still has the only copy.
    expect(await page.evaluate(() => location.hash.length)).toBe(65);
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(line(page)).toBeEnabled();
    await expect(page).toHaveURL(/\/join$/);
  });

  test("the browser refuses the cookie: open the link again", async ({ context, page }) => {
    await page.route(/\/join(\?|#|$)/, async (route) => {
      if (route.request().method() !== "POST") return route.fallback();
      const response = await route.fetch();
      // Playwright's own fetch has just put the cookie in the browser.
      await context.clearCookies({ name: "mw-join-token" });
      const headers = Object.fromEntries(
        Object.entries(response.headers()).filter(([name]) => name !== "set-cookie"),
      );
      await route.fulfill({ response, headers });
    });
    await openLink(page, await link(ONE));
    await expect(page.getByText(AGAIN)).toBeVisible();
    await expect(line(page)).toHaveCount(0);
  });

  test("no link at all, and one that was cut short", async ({ page }) => {
    await page.goto("/join");
    await expect(page.getByText(AGAIN)).toBeVisible();
    await openLink(page, await link(ONE));
    await expect(line(page)).toBeEnabled();
    await page.goto("/login");
    await openLink(page, "abc123");
    await expect(page.getByText("This link no longer works. Ask the shop for a new one.")).toBeVisible();
    // Not the earlier invitation in its place, on a reload either.
    await page.reload();
    await expect(page.getByText(AGAIN)).toBeVisible();
  });

  test("JavaScript off: says to turn it on", async ({ browser, baseURL }) => {
    const context = await browser.newContext({ baseURL, javaScriptEnabled: false });
    const page = await context.newPage();
    await openLink(page, await link(ONE));
    await expect(line(page)).toBeDisabled();
    // Playwright's "off" leaves <noscript> undrawn, so its words are read from
    // the page the server sent.
    const html = await (await context.request.get("/join")).text();
    expect(html.match(/<noscript>([\s\S]*?)<\/noscript>/)?.[1]).toContain("Turn on JavaScript to open this invitation.");
    await context.close();
  });

  test("in Thai", async ({ context, page, baseURL }) => {
    await context.addCookies([{ name: "mw_locale", value: "th", url: baseURL! }]);
    await openLink(page, await link(ONE));
    await expect(page.getByText("เข้าสู่ระบบเพื่อดูคำเชิญนี้")).toBeVisible();
  });
});

test.describe("the token is nowhere it should not be", () => {
  test("the address, the history, and every request's address, headers and body", async ({ browser, baseURL }) => {
    const who = await person(browser, baseURL!, "address");
    const token = await link(ONE);
    const context = await browserOf(browser, baseURL!, who);
    const requests: Promise<{ url: string; method: string; headers: Record<string, string>; body: string }>[] = [];
    context.on("request", (r) =>
      requests.push(
        (async () => ({
          url: r.url(),
          method: r.method(),
          headers: await r.allHeaders(),
          body: r.postDataBuffer()?.toString("latin1") ?? "",
        }))(),
      ),
    );
    // Every 10 ms from the first script on, page after page: does the address
    // have a # part?
    const seen: boolean[] = [];
    await context.exposeFunction("sawHash", (has: boolean) => seen.push(has));
    await context.addInitScript(() => {
      const w = window as unknown as { sawHash: (has: boolean) => void };
      setInterval(() => w.sawHash(location.hash.length > 1), 10);
    });
    const page = await context.newPage();
    const has = async () =>
      page.evaluate((t) => {
        const stores = [localStorage, sessionStorage].map((s) => JSON.stringify({ ...s }));
        return {
          address: location.href.includes(t),
          state: JSON.stringify(history.state ?? null).includes(t),
          stores: stores.some((s) => s.includes(t)),
          cookie: document.cookie.includes(t),
          page: document.documentElement.outerHTML.includes(t),
          referrer: document.referrer.includes(t),
        };
      }, token);
    const nowhere = { address: false, state: false, stores: false, cookie: false, page: false, referrer: false };

    await tapLink(page, token);
    await nowOpen(page, ONE);
    await expect(page).toHaveURL(/\/join$/);
    // Start-up is over: it was there, it went, and it did not come back.
    await page.waitForTimeout(2_000);
    expect(seen, "it was watched while it was there").toContain(true);
    const after = seen.slice(seen.indexOf(true));
    expect(after.lastIndexOf(true) < after.indexOf(false), "the # part came back").toBe(true);
    expect(await has()).toEqual(nowhere);

    await page.reload();
    await nowOpen(page, ONE);
    await page.waitForTimeout(500);
    expect(await has()).toEqual(nowhere);

    // Away and Back, by a page load and by the app's own navigation.
    await page.goto("/login?error=signout");
    await page.goBack();
    await nowOpen(page, ONE);
    await page.waitForTimeout(500);
    expect(await has()).toEqual(nowhere);

    const cdp = await context.newCDPSession(page);
    const { entries } = await cdp.send("Page.getNavigationHistory");
    // userTypedURL: what Chrome keeps of the address an entry was opened with.
    expect(entries.length).toBeGreaterThan(1);
    expect(entries.some((e) => (e.url + e.userTypedURL).includes(token)), "in the tab's history").toBe(false);

    await joinButton(page).click();
    await expect(page).toHaveURL(new RegExp(`/${ONE.slug}/`));
    expect(await has()).toEqual(nowhere);

    const all = await Promise.all(requests);
    // A request's own record may keep the # part; what goes out never does.
    const wire = (url: string) => url.split("#", 1)[0];
    expect(all.some((r) => wire(r.url).includes(token)), "in a request's address").toBe(false);
    const inHeaders = all.flatMap((r) =>
      Object.entries(r.headers).filter(([, v]) => v.includes(token)).map(([name]) => `${name} ${new URL(r.url).pathname}`),
    );
    // Only its own cookie, and only to /join.
    expect([...new Set(inHeaders)]).toEqual(["cookie /join"]);
    const inBody = all.filter((r) => r.body.includes(token));
    expect(inBody.map((r) => `${r.method} ${new URL(r.url).pathname}`)).toEqual(["POST /join"]);
    await context.close();
  });

  test.describe("what Sentry is sent", () => {
    let collector: http.Server;
    const sent: string[] = [];
    test.beforeAll(async () => {
      collector = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on("data", (d: Buffer) => chunks.push(d));
        req.on("end", () => {
          sent.push(Buffer.concat(chunks).toString("utf8"));
          // The browser's own client address (ownClientAddress) makes it ask first.
          res.writeHead(200, {
            "access-control-allow-origin": "*",
            "access-control-allow-headers": "*",
            "content-type": "application/json",
          });
          res.end("{}");
        });
      });
      await new Promise<void>((resolve, reject) => {
        collector.once("error", reject);
        collector.listen(Number(process.env.E2E_BUILT_COLLECTOR_PORT), "127.0.0.1", resolve);
      });
    });
    test.afterAll(() => new Promise((r) => collector.close(r)));

    /** Forces an error by `how`, waits for its own event, and gives that. */
    async function errorSent(page: Page, how: (words: string) => void, words = `forced ${randomUUID()}`) {
      await page.evaluate(how, words);
      const find = () => sent.find((e) => e.includes(words));
      await expect.poll(() => Boolean(find()), { message: "an event was sent" }).toBe(true);
      return find()!;
    }
    const throwLater = (m: string) => {
      setTimeout(() => {
        throw new Error(m);
      }, 0);
    };
    const nowhere = (token: string) =>
      expect(sent.join("\n").includes(token), "the token was sent to Sentry").toBe(false);

    test("an error while the token is still in the address: thrown, with no file name, and quoting the address", async ({ page }) => {
      sent.length = 0;
      await page.route(/\/join(\?|#|$)/, (route) =>
        route.request().method() === "POST" ? route.abort() : route.fallback(),
      );
      const token = await link(ONE);
      await openLink(page, token);
      await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
      expect(await page.evaluate(() => location.hash.length)).toBe(65);
      await errorSent(page, throwLater);
      await errorSent(page, (m) => window.dispatchEvent(new ErrorEvent("error", { message: m })));
      // The browser's own words for an address of another site quote the page's.
      await page.evaluate(() => {
        setTimeout(() => history.replaceState(null, "", "https://other.example.test/"), 0);
      });
      await expect.poll(() => sent.some((e) => e.includes("other.example.test"))).toBe(true);
      nowhere(token);
    });

    test("an error once it was kept and the page opened again", async ({ page }) => {
      sent.length = 0;
      const token = await link(ONE);
      await openLink(page, token);
      await expect(line(page)).toBeEnabled();
      await expect(page).toHaveURL(/\/join$/);
      await errorSent(page, throwLater);
      nowhere(token);
    });

    test("an error after a link cut short was cleared: the action's and the page change's records are clean", async ({ page }) => {
      sent.length = 0;
      // One short of a token, so no rule about 64 characters hides it.
      const token = (await link(ONE)).slice(1);
      await openLink(page, token);
      await expect(page.getByText("This link no longer works. Ask the shop for a new one.")).toBeVisible();
      await expect(page).toHaveURL(/\/join$/);
      const event = await errorSent(page, throwLater);
      // Both are in it, so the check is of something.
      expect(event).toContain('"category":"fetch"');
      expect(event).toContain('"category":"navigation"');
      expect(event).not.toMatch(/openExternalBrowser/);
      nowhere(token);
    });
  });
});

// A made-up token of the right shape that no shop ever made.
test("/join/anything, signed out: not found or the sign-in page, nothing of a shop", async ({ page }) => {
  for (const path of ["anything", "dashboard", "settings/orders", "team"]) {
    const answer = await page.request.get(`/join/${path}`, { maxRedirects: 0 });
    const html = await answer.text();
    expect(html, path).not.toContain(ONE.name);
    // No such page in any shop, so it is not found; a real one asks for a sign-in.
    if (path === "anything") {
      expect(answer.status()).toBe(404);
      continue;
    }
    await page.goto(`/join/${path}`);
    await expect(page, path).toHaveURL(/\/login(\?|$)/);
    await expect(line(page)).toBeVisible();
  }
});

test("an ordinary sign-out takes the invitation with it; the next person on this device sees none", async ({ browser, baseURL }) => {
  const who = await person(browser, baseURL!, "shared");
  const context = await browserOf(browser, baseURL!, who);
  const page = await context.newPage();
  await openLink(page, await link(ONE));
  await nowOpen(page, ONE);
  const kept = async () => (await context.cookies()).some((c) => c.name === "mw-join-token");
  expect(await kept()).toBe(true);
  await page.goto("/");
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL(/\/login$/);
  expect(await kept()).toBe(false);
  await page.goto("/join");
  await expect(page.getByText(AGAIN)).toBeVisible();
  await context.close();
});

test("an unknown link: no longer works", async ({ browser, baseURL }) => {
  const context = await browserOf(browser, baseURL!, await person(browser, baseURL!, "unknown"));
  const page = await context.newPage();
  await openLink(page, randomBytes(32).toString("hex"));
  await expect(page.getByText("This link no longer works. Ask the shop for a new one.")).toBeVisible();
  await context.close();
});
