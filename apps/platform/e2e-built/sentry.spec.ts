// What the browser may send to Sentry (lib/sentry-options.ts), against the
// app built with Sentry on and pointed at a collector in this file, on
// 127.0.0.1: nothing leaves the machine. Each test opens a shop's Me page
// with a value after # (and one in the query), makes an error, and first
// waits for that error's own event, so none passes with Sentry off.
import { randomBytes, randomUUID } from "node:crypto";
import http from "node:http";
import { expect as baseExpect, test as baseTest, type Page } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { address, lastMail, ownClientAddress } from "./steps";

const expect = baseExpect.configure({ timeout: 15_000 });

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), name: `Built sentry ${run}`, slug: `built-sentry-${run}` };
const EMAIL = address("sentry");
const PASSWORD = `correct horse battery staple ${run}`;
const ME = `/${SHOP.slug}/me`;

type Crumb = { category?: string; message?: string; data?: Record<string, unknown> };
type BrowserEvent = {
  sdk?: { settings?: { infer_ip?: string } };
  request?: { url?: string; headers?: Record<string, string> };
  exception?: { values?: { value?: string; stacktrace?: { frames?: { filename?: string }[] } }[] };
  breadcrumbs?: Crumb[];
};

let collector: http.Server;
/** Every envelope sent, as text. */
const sent: string[] = [];

type State = Awaited<ReturnType<import("@playwright/test").BrowserContext["storageState"]>>;
let signedIn: State;

/** Each test starts signed in, with the browser's own client address. */
const test = baseTest.extend({
  storageState: async ({}, provide) => provide(signedIn),
});

baseTest.beforeAll(async ({ browser, baseURL }) => {
  collector = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (d: Buffer) => chunks.push(d));
    req.on("end", () => {
      sent.push(Buffer.concat(chunks).toString("utf8"));
      res.writeHead(200, { "access-control-allow-origin": "*", "content-type": "application/json" });
      res.end("{}");
    });
  });
  await new Promise<void>((resolve, reject) => {
    collector.once("error", reject);
    collector.listen(Number(process.env.E2E_BUILT_COLLECTOR_PORT), "127.0.0.1", resolve);
  });

  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query(
      `insert into platform.tenants (id, name, slug, country, currency, locale)
       values ($1, $2, $3, 'SG', 'SGD', 'en-SG')`,
      [SHOP.id, SHOP.name, SHOP.slug],
    );
    await c.query(
      `insert into platform.locations (tenant_id, name, is_default, timezone)
       values ($1, 'Main', true, 'Asia/Singapore')`,
      [SHOP.id],
    );
    await c.query("commit");
  });

  // A staff member: signed up, verified and signed in through the app.
  const context = await browser.newContext({ baseURL });
  await ownClientAddress(context);
  const headers = { origin: baseURL! };
  const data = { email: EMAIL, password: PASSWORD, name: "Built Staff" };
  expect((await context.request.post("/auth/api/sign-up/email", { headers, data })).status()).toBe(200);
  await context.request.get((await lastMail(EMAIL)).url);
  expect((await context.request.post("/auth/api/sign-in/email", { headers, data })).status()).toBe(200);
  await withLocalStackDb((c) =>
    c.query(
      `insert into platform.memberships (tenant_id, user_id, role)
       select $1, id, 'staff' from better_auth."user" where email = $2`,
      [SHOP.id, EMAIL],
    ),
  );
  signedIn = await context.storageState();
  await context.close();
});

baseTest.afterAll(async () => {
  await new Promise((r) => collector.close(r));
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("set local lock_timeout = '5s'");
    // Audit rows refuse a delete (append-only); a test's own shop may go.
    await c.query("set local session_replication_role = replica");
    await c.query("delete from platform.audit_events where tenant_id = $1", [SHOP.id]);
    await c.query("set local session_replication_role = origin");
    await c.query("delete from platform.tenants where id = $1", [SHOP.id]);
    const users = (
      await c.query<{ id: string }>(`select id from better_auth."user" where email = $1`, [EMAIL])
    ).rows.map((r) => r.id);
    await c.query(`delete from better_auth.verification where identifier like '%' || $1 || '%' or value like '%' || $1 || '%'`, [EMAIL]);
    await c.query(`delete from better_auth.session where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth.account where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [users]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [users]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [users]);
    await c.query("commit");
  });
});

/**
 * Opens the Me page with two values after # and one in the query. `part` is
 * 64 hex characters, which are filtered wherever they are; `marker` is not,
 * so it goes only if the address is cut.
 */
async function openMe(page: Page) {
  sent.length = 0;
  const part = randomBytes(32).toString("hex");
  const marker = `marker${randomBytes(9).toString("hex")}`;
  const code = `code${randomBytes(9).toString("hex")}`;
  await page.goto(`${ME}?code=${code}#${part}-${marker}`);
  await expect(page.getByRole("button", { name: "English" })).toBeVisible();
  return { part, marker, code };
}

/** The language changed: a server action, sent to the page's address. */
async function changeLanguage(page: Page) {
  const thai = page.getByRole("button", { name: "ไทย" });
  await thai.click();
  await expect(thai).toHaveAttribute("aria-pressed", "true");
}

const throwLater = (page: Page, message: string) =>
  page.evaluate((m) => {
    setTimeout(() => {
      throw new Error(m);
    }, 0);
  }, message);

/** The event whose error text holds `message`, once it has arrived. */
async function eventWith(message: string): Promise<BrowserEvent> {
  const find = () =>
    sent
      .flatMap((envelope) => envelope.split("\n").filter(Boolean))
      .map((line) => JSON.parse(line) as BrowserEvent)
      .find((e) => e.exception?.values?.some((v) => v.value?.includes(message)));
  await expect.poll(() => Boolean(find()), { message: "an event was captured" }).toBe(true);
  return find()!;
}

/** None of the values is anywhere in anything sent. */
function nowhere({ part, marker, code }: { part: string; marker: string; code: string }) {
  const all = sent.join("\n");
  expect(all.includes(part), "the value after # was sent").toBe(false);
  expect(all.includes(marker), "the marker after # was sent").toBe(false);
  expect(all.includes(code), "the query was sent").toBe(false);
}

const crumbs = (event: BrowserEvent, category: string) =>
  (event.breadcrumbs ?? []).filter((b) => b.category === category);

const filenames = (event: BrowserEvent) =>
  (event.exception?.values ?? []).flatMap((v) => v.stacktrace?.frames ?? []).map((f) => f.filename ?? "");

test("a language change, then an error: the address's # part and query are nowhere", async ({ page }) => {
  const values = await openMe(page);
  await changeLanguage(page);
  const message = `forced ${randomUUID()}`;
  await throwLater(page, message);
  const event = await eventWith(message);
  const actions = crumbs(event, "fetch").filter((b) => b.data?.method === "POST");
  expect(actions, "the server action's breadcrumb").toHaveLength(1);
  expect(new URL(String(actions[0].data?.url), "http://x.test").pathname).toBe(ME);
  expect(String(actions[0].data?.url)).not.toMatch(/[?#]/);
  expect(new URL(event.request!.url!).pathname).toBe(ME);
  expect(event.request!.url).not.toMatch(/[?#]/);
  nowhere(values);
});

test("the address cleared with replaceState first: the page change's breadcrumb is clean", async ({ page }) => {
  const values = await openMe(page);
  await page.evaluate(() => history.replaceState(null, "", location.pathname));
  await changeLanguage(page);
  const message = `forced ${randomUUID()}`;
  await throwLater(page, message);
  const event = await eventWith(message);
  const changes = crumbs(event, "navigation");
  expect(changes.map((b) => b.data?.to), "the page change's breadcrumb").toContain(ME);
  for (const { data } of changes) {
    expect(String(data?.from)).not.toMatch(/[?#]/);
    expect(String(data?.to)).not.toMatch(/[?#]/);
  }
  nowhere(values);
});

test("an error with no file name: the frame's file name is clean", async ({ page }) => {
  const values = await openMe(page);
  const message = `no file ${randomUUID()}`;
  await page.evaluate((m) => window.dispatchEvent(new ErrorEvent("error", { message: m })), message);
  const event = await eventWith(message);
  // Sentry puts the page's own address there.
  expect(filenames(event)).toEqual([`app://${ME}`]);
  nowhere(values);
});

test("an error whose text quotes the page's address: clean", async ({ page }) => {
  const values = await openMe(page);
  // The browser's own words for an address of another site.
  await page.evaluate(() => {
    setTimeout(() => history.replaceState(null, "", "https://other.example.test/"), 0);
  });
  const event = await eventWith("replaceState");
  const text = event.exception!.values![0].value!;
  expect(text, "the text quotes the page's address").toContain(ME);
  expect(text).not.toMatch(/[?#]/);
  nowhere(values);
});

test("Sentry is told not to work out the visitor's IP address", async ({ page }) => {
  await openMe(page);
  const message = `forced ${randomUUID()}`;
  await throwLater(page, message);
  expect((await eventWith(message)).sdk?.settings?.infer_ip).toBe("never");
});
