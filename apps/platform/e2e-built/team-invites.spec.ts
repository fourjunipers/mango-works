// Invitation links on the Team page, phone-sized, against the app built with
// Better Auth on: making one and joining with it, sending, withdrawing, the
// refusals, and the reminder after somebody goes or gets a lower role.
//
// A link's token is a secret, in a test's output too: none in a test's name or
// an expect(), no trace (it would hold every body), and what a failed
// test keeps of the page in words has any token taken out (afterEach).
import { randomUUID } from "node:crypto";
import {
  expect as baseExpect,
  test as baseTest,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { address, lastMail, ownClientAddress } from "./steps";

const expect = baseExpect.configure({ timeout: 15_000 });
const test = baseTest.extend({});
test.use({ trace: "off" });

const run = randomUUID().slice(0, 8);
const PASSWORD = `correct horse battery staple ${run}`;
type Shop = { id: string; name: string; slug: string };
type Person = { id: string; email: string; state: Awaited<ReturnType<BrowserContext["storageState"]>> };
const shops: string[] = [];
const people: string[] = [];
let owner: Person;
let boss: Person;

async function person(browser: Browser, baseURL: string, what: string): Promise<Person> {
  const email = address(`team-${what}`);
  const context = await browser.newContext({ baseURL });
  await ownClientAddress(context);
  const headers = { origin: baseURL };
  const data = { email, password: PASSWORD, name: `Team ${what}` };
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

/** A shop of the test's own. */
async function shopWith(...team: [Person, string][]): Promise<Shop> {
  const what = randomUUID().slice(0, 8);
  const shop = { id: randomUUID(), name: `Built team ${what}`, slug: `built-team-${what}` };
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query(
      `insert into platform.tenants (id, name, slug, country, currency, locale)
       values ($1, $2, $3, 'SG', 'SGD', 'en-SG')`,
      [shop.id, shop.name, shop.slug],
    );
    await c.query(
      `insert into platform.locations (tenant_id, name, is_default, timezone)
       values ($1, 'Main', true, 'Asia/Singapore')`,
      [shop.id],
    );
    for (const [who, role] of team)
      await c.query(
        "insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, $3::platform.platform_role)",
        [shop.id, who.id, role],
      );
    await c.query("commit");
  });
  shops.push(shop.id);
  return shop;
}

/** Links made straight in the database, as `by`; only their ids come back. */
const linksBy = (by: Person, shop: Shop, role: string, how = 1) =>
  withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: by.id, role: "authenticated" }),
    ]);
    await c.query("set local role authenticated");
    const ids: string[] = [];
    for (let n = 0; n < how; n++) {
      const { rows } = await c.query<{ id: string }>(
        `select platform.create_team_invitation(p_tenant_id => $1, p_role => $2::platform.platform_role)
           ->> 'invitation_id' as id`,
        [shop.id, role],
      );
      ids.push(rows[0].id);
    }
    await c.query("commit");
    return ids;
  });

/** How many links the shop has had, and how many of them are withdrawn. */
const counted = (shop: Shop) =>
  withLocalStackDb(async (c) =>
    (
      await c.query<{ made: number; withdrawn: number }>(
        `select count(*)::int as made, count(withdrawn_at)::int as withdrawn
         from platform.team_invitations where tenant_id = $1`,
        [shop.id],
      )
    ).rows[0],
  );
const roleOf = (shop: Shop, who: Person) =>
  withLocalStackDb(async (c) =>
    (
      await c.query<{ role: string }>(
        "select role::text from platform.memberships where tenant_id = $1 and user_id = $2",
        [shop.id, who.id],
      )
    ).rows.map((r) => r.role).join(),
  );

async function pageOf(browser: Browser, baseURL: string, who: Person, width = 375) {
  const context = await browser.newContext({
    baseURL,
    viewport: { width, height: 812 },
    storageState: who.state,
  });
  await ownClientAddress(context);
  return { context, page: await context.newPage() };
}
const openTeam = async (page: Page, shop: Shop) => {
  await page.goto(`/${shop.slug}/team`);
  await expect(page.getByRole("heading", { name: "Waiting to join" })).toBeVisible();
};

const role = (page: Page) => page.getByLabel("Role", { exact: true });
const note = (page: Page) => page.getByLabel("Note (only owners and managers see it)");
const create = (page: Page) => page.getByRole("button", { name: "Create link" });
const box = (page: Page) => page.getByLabel("Invitation link");
/** Waits for the new link and reads it. */
async function newLink(page: Page): Promise<string> {
  await expect(box(page)).toBeVisible();
  return box(page).inputValue();
}
const waiting = (page: Page) => page.locator("li[data-invitation]");
const NOT_ALLOWED = "You can't make that change.";
const MAYBE = "No answer came back. A link may have been made";
const isPost = (shop: Shop) => (url: URL) => url.pathname === `/${shop.slug}/team`;

/** Changes one field of the action's form on its way to the server. */
async function rewrite(page: Page, shop: Shop, field: string, value: string) {
  let changed = 0;
  await page.route(isPost(shop), async (route) => {
    const request = route.request();
    if (request.method() !== "POST") return route.fallback();
    const body = request.postDataBuffer()!.toString("utf8");
    const next = body.replace(
      new RegExp(`(name="[^"]*_${field}"\\r\\n\\r\\n)[^\\r]*`),
      (_, head: string) => head + value,
    );
    if (next !== body) changed += 1;
    await route.continue({ postData: Buffer.from(next, "utf8") });
  });
  return () => changed;
}

const NO_SNAPSHOT = "PLAYWRIGHT_NO_COPY_PROMPT";
const before = process.env[NO_SNAPSHOT];
test.beforeAll(async ({ browser, baseURL }) => {
  process.env[NO_SNAPSHOT] = "1";
  owner = await person(browser, baseURL!, "owner");
  boss = await person(browser, baseURL!, "manager");
});

// A failed expect() describes the whole page, the new link's box too.
test.afterEach(({}, info) => {
  for (const error of info.errors)
    for (const [key, value] of Object.entries(error))
      if (value !== undefined)
        Object.assign(error, {
          [key]: JSON.parse(JSON.stringify(value).replace(/[0-9a-f]{64}/g, "(a token)")),
        });
});

test.afterAll(async () => {
  if (before === undefined) delete process.env[NO_SNAPSHOT];
  else process.env[NO_SNAPSHOT] = before;
  await withLocalStackDb(async (c) => {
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

test("make a link on the Team page, copy it, and join with it", async ({ browser, baseURL }) => {
  const shop = await shopWith([owner, "owner"]);
  const { context, page } = await pageOf(browser, baseURL!, owner);
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await openTeam(page, shop);
  await expect(page.getByText("No open links.")).toBeVisible();
  await page.getByRole("link", { name: "Invite someone" }).click();
  await role(page).selectOption("mechanic");
  await note(page).fill("Somchai, new mechanic");
  await create(page).click();
  const link = await newLink(page);
  await expect(page.getByText(/^This link works once, until \w+day \d+ \w+\. Send it only to/)).toBeVisible();
  await expect(note(page)).toHaveValue("");
  await expect(waiting(page)).toHaveCount(1);
  await expect(waiting(page)).toContainText("Somchai, new mechanic");
  await expect(waiting(page)).toContainText(/Mechanic · until \w+day/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);

  await page.getByRole("button", { name: "Copy link" }).click();
  await expect(page.getByRole("button", { name: "Copied" })).toBeVisible();
  expect((await page.evaluate(() => navigator.clipboard.readText())) === link, "the copied text is the link").toBe(true);
  expect(link.startsWith(`${baseURL}/join?openExternalBrowser=1#`)).toBe(true);

  // The person, on their own phone.
  const joiner = await person(browser, baseURL!, "joiner");
  const theirs = await pageOf(browser, baseURL!, joiner);
  const opened = await theirs.page.goto(link).then(() => true, () => false);
  expect(opened, "the link's page opened").toBe(true);
  await expect(theirs.page.getByRole("heading", { name: `Join ${shop.name} as Mechanic` })).toBeVisible();
  await theirs.page.getByRole("button", { name: "Join", exact: true }).click();
  await expect(theirs.page).toHaveURL(new RegExp(`/${shop.slug}/`));
  expect(await roleOf(shop, joiner)).toBe("mechanic");
  await theirs.context.close();

  // Used behind this page's back: withdrawing says who joined.
  await waiting(page).getByRole("button", { name: "Withdraw" }).click();
  await expect(page.getByText("Team joiner has already joined with this link.")).toBeVisible();
  await expect(waiting(page)).toHaveCount(0);
  await expect(page.getByText("Joined with a link: Team joiner, Somchai, new mechanic")).toBeVisible();
  await context.close();
});

test("the link is shown once, and its token is in no address, header, log or store", async ({ browser, baseURL }) => {
  const shop = await shopWith([owner, "owner"]);
  const { context, page } = await pageOf(browser, baseURL!, owner);
  const seen: Promise<string>[] = [];
  const logged: string[] = [];
  context.on("request", (r) =>
    seen.push(
      r.allHeaders().then(
        (h) => [r.url(), JSON.stringify(h), r.postDataBuffer()?.toString("latin1")].join("\n"),
        // The page closed under it: its address and body are still known.
        () => [r.url(), r.postDataBuffer()?.toString("latin1")].join("\n"),
      ),
    ),
  );
  page.on("console", (m) => logged.push(m.text()));
  await page.addInitScript(() => {
    const w = window as unknown as { shared: string[] };
    w.shared = [];
    Object.defineProperty(navigator, "share", {
      configurable: true,
      value: async (data: ShareData) => void w.shared.push(JSON.stringify(Object.keys(data)), data.text ?? ""),
    });
  });
  await openTeam(page, shop);
  await create(page).click();
  const link = await newLink(page);
  const token = link.split("#")[1];
  await page.getByRole("button", { name: "Send in LINE" }).click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { shared: string[] }).shared.length)).toBe(2);
  const [keys, text] = await page.evaluate(() => (window as unknown as { shared: string[] }).shared);
  expect(keys).toBe('["text"]');
  expect(text === `${shop.name}: open this link to join the team.\n${link}`, "LINE is given the whole link").toBe(true);

  // Another one, so that the next action is seen not to send the first back.
  await create(page).click();
  await expect.poll(async () => (await newLink(page)) !== link).toBe(true);
  await expect(waiting(page)).toHaveCount(2);
  const has = () =>
    page.evaluate(
      (t) => ({
        address: location.href.includes(t),
        state: JSON.stringify(history.state ?? null).includes(t),
        stores: [localStorage, sessionStorage].some((s) => JSON.stringify({ ...s }).includes(t)),
        cookie: document.cookie.includes(t),
      }),
      token,
    );
  expect(await has()).toEqual({ address: false, state: false, stores: false, cookie: false });
  expect((await Promise.all(seen)).some((r) => r.includes(token)), "in a request").toBe(false);
  expect(logged.some((l) => l.includes(token)), "in the console").toBe(false);

  await page.reload();
  await expect(waiting(page)).toHaveCount(2);
  await expect(box(page)).toHaveCount(0);
  expect((await page.content()).includes(token), "on the page after a reload").toBe(false);
  await context.close();
});

test("no share list: copy only; copying refused: says how; Close hides the link", async ({ browser, baseURL }) => {
  const shop = await shopWith([owner, "owner"]);
  const { context, page } = await pageOf(browser, baseURL!, owner);
  await page.addInitScript(() => {
    Object.defineProperty(navigator, "share", { configurable: true, value: undefined });
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: () => Promise.reject(new Error("refused")) },
    });
  });
  await openTeam(page, shop);
  await create(page).click();
  await newLink(page);
  await expect(page.getByRole("button", { name: "Send in LINE" })).toHaveCount(0);
  await expect(page.getByText("Copy the link, then paste it into a LINE chat.")).toBeVisible();
  await page.getByRole("button", { name: "Copy link" }).click();
  await expect(page.getByText("The link couldn't be copied. Press and hold it to copy it yourself.")).toBeVisible();
  await page.getByRole("button", { name: "Close" }).click();
  await expect(box(page)).toHaveCount(0);
  await context.close();
});

test("the server refuses every role this person may not give, and keeps what was typed", async ({ browser, baseURL }) => {
  const shop = await shopWith([owner, "owner"], [boss, "manager"]);
  for (const [who, wanted] of [
    [owner, "owner"],
    [boss, "owner"],
    [boss, "manager"],
  ] as const) {
    const { context, page } = await pageOf(browser, baseURL!, who);
    await openTeam(page, shop);
    const changed = await rewrite(page, shop, "role", wanted);
    await note(page).fill("kept");
    await role(page).selectOption("driver");
    await create(page).click();
    await expect(page.getByText(NOT_ALLOWED)).toBeVisible();
    expect(changed()).toBe(1);
    await expect(note(page)).toHaveValue("kept");
    await expect(role(page)).toHaveValue("driver");
    await context.close();
  }
  expect(await counted(shop)).toEqual({ made: 0, withdrawn: 0 });
});

test("staff, mechanic and driver: no page, and the server makes and withdraws nothing for them", async ({ browser, baseURL }) => {
  const who = await person(browser, baseURL!, "lowered");
  const shop = await shopWith([owner, "owner"], [who, "manager"]);
  await linksBy(owner, shop, "staff");
  for (const lower of ["staff", "mechanic", "driver"]) {
    for (const press of ["Create link", "Withdraw"]) {
      const as = (to: string) =>
        withLocalStackDb((c) =>
          c.query(
            "update platform.memberships set role = $3::platform.platform_role where tenant_id = $1 and user_id = $2",
            [shop.id, who.id, to],
          ),
        );
      await as("manager");
      const { context, page } = await pageOf(browser, baseURL!, who);
      await openTeam(page, shop);
      await as(lower);
      const answered = page.waitForResponse((r) => r.request().method() === "POST" && isPost(shop)(new URL(r.url())));
      await page.getByRole("button", { name: press }).click();
      await answered;
      await page.goto(`/${shop.slug}/team`);
      await expect(page.getByRole("heading", { name: "Waiting to join" })).toHaveCount(0);
      expect(await counted(shop), `${lower}: ${press}`).toEqual({ made: 1, withdrawn: 0 });
      await context.close();
    }
  }
});

test("another shop: no link is made there, none of its links withdrawn or replaced", async ({ browser, baseURL }) => {
  const stranger = await person(browser, baseURL!, "stranger");
  const mine = await shopWith([stranger, "owner"]);
  const theirs = await shopWith([owner, "owner"]);
  const [target] = await linksBy(owner, theirs, "staff");
  await linksBy(stranger, mine, "staff");
  for (const [field, value, press] of [
    ["slug", theirs.slug, "Create link"],
    ["invitation", target, "Withdraw"],
    ["replaces", target, "Make a new link"],
  ]) {
    const { context, page } = await pageOf(browser, baseURL!, stranger);
    await openTeam(page, mine);
    const changed = await rewrite(page, mine, field, value);
    const answered = page.waitForResponse((r) => r.request().method() === "POST");
    await page.getByRole("button", { name: press }).click();
    await answered;
    expect(changed(), field).toBe(1);
    if (field === "invitation") await expect(page.getByText(NOT_ALLOWED)).toBeVisible();
    if (field === "replaces")
      await expect(page.getByText("This link is no longer open, so no new link was made.")).toBeVisible();
    await expect(box(page)).toHaveCount(0);
    await context.close();
  }
  expect(await counted(theirs)).toEqual({ made: 1, withdrawn: 0 });
  expect(await counted(mine)).toEqual({ made: 1, withdrawn: 0 });
});

test("no answer came back: a link may have been made, what was typed stays, and the list shows it", async ({ browser, baseURL }) => {
  const shop = await shopWith([owner, "owner"]);
  const { context, page } = await pageOf(browser, baseURL!, owner);
  await openTeam(page, shop);
  const lost = isPost(shop);
  await page.route(lost, async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort();
  });
  await note(page).fill("Nok");
  await role(page).selectOption("driver");
  await create(page).click();
  await expect(page.getByText(MAYBE)).toBeVisible();
  await expect(note(page)).toHaveValue("Nok");
  await expect(role(page)).toHaveValue("driver");
  await expect(waiting(page)).toHaveCount(1);
  await page.unroute(lost);

  // Nobody has that link: a new one takes its place, for the same person.
  await waiting(page).getByRole("button", { name: "Make a new link" }).click();
  await newLink(page);
  await expect(page.getByText(MAYBE)).toHaveCount(0);
  await expect(waiting(page)).toHaveCount(1);
  await expect(waiting(page)).toContainText("Nok");
  await expect(waiting(page)).toContainText("Driver");
  expect(await counted(shop)).toEqual({ made: 2, withdrawn: 1 });

  // Withdrawn: gone from the list, and the link shown goes with it.
  await waiting(page).getByRole("button", { name: "Withdraw" }).click();
  await expect(page.getByText("The link is withdrawn.")).toBeVisible();
  await expect(waiting(page)).toHaveCount(0);
  await expect(box(page)).toHaveCount(0);
  await context.close();
});

test("20 open links: says so and keeps what was typed; one withdrawn makes room", async ({ browser, baseURL }) => {
  const shop = await shopWith([owner, "owner"]);
  await linksBy(owner, shop, "staff", 20);
  const { context, page } = await pageOf(browser, baseURL!, owner);
  await openTeam(page, shop);
  await note(page).fill("one more");
  await create(page).click();
  await expect(page.getByText("This shop has 20 open links. Withdraw one first, or ask an owner.")).toBeVisible();
  await expect(note(page)).toHaveValue("one more");
  await waiting(page).first().getByRole("button", { name: "Withdraw" }).click();
  await expect(waiting(page)).toHaveCount(19);
  await create(page).click();
  await newLink(page);
  await context.close();
});

test("the session ended elsewhere: sign in on the page, nothing made or lost, then Create link", async ({ browser, baseURL }) => {
  const who = await person(browser, baseURL!, "ended");
  const shop = await shopWith([who, "owner"]);
  const { context, page } = await pageOf(browser, baseURL!, who);
  await openTeam(page, shop);
  await withLocalStackDb((c) => c.query(`delete from better_auth.session where "userId" = $1`, [who.id]));
  await note(page).fill("still here");
  await role(page).selectOption("manager");
  await create(page).click();
  await expect(page.getByText("Please sign in again.")).toBeVisible();
  expect(await counted(shop)).toEqual({ made: 0, withdrawn: 0 });
  await page.getByLabel("Email", { exact: true }).fill(who.email);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByText("Please sign in again.")).toHaveCount(0);
  await expect(note(page)).toHaveValue("still here");
  await expect(role(page)).toHaveValue("manager");
  await create(page).click();
  await newLink(page);
  await expect(waiting(page)).toContainText("still here");
  await context.close();
});

test("the reminder: after a removal and after a lower role, until the last link is withdrawn", async ({ browser, baseURL }) => {
  const leaver = await person(browser, baseURL!, "leaver");
  const shop = await shopWith([owner, "owner"], [boss, "manager"], [leaver, "staff"]);
  await linksBy(owner, shop, "staff");
  await linksBy(owner, shop, "manager");
  const { context, page } = await pageOf(browser, baseURL!, owner);
  page.on("dialog", (dialog) => void dialog.accept());
  await openTeam(page, shop);
  const row = (name: string) => page.locator("li", { has: page.getByLabel(`Role for ${name}`) });
  const reminder = page.getByText(/still open\. Withdraw/);

  // A higher role is no reason; a lower one is.
  await row("Team leaver").getByRole("combobox").selectOption("manager");
  await row("Team leaver").getByRole("button", { name: "Save" }).click();
  await expect(row("Team leaver").getByText("Saved")).toBeVisible();
  await expect(reminder).toHaveCount(0);
  await row("Team manager").getByRole("combobox").selectOption("staff");
  await row("Team manager").getByRole("button", { name: "Save" }).click();
  await expect(reminder).toHaveText("2 invitation links are still open. Withdraw any that Team manager may have.");

  await row("Team leaver").getByRole("button", { name: "Remove" }).click();
  await expect(reminder).toHaveText("2 invitation links are still open. Withdraw any that Team leaver may have.");
  await expect(row("Team leaver")).toHaveCount(0);
  await page.getByRole("link", { name: "See open links" }).click();
  await expect(page.getByRole("heading", { name: "Waiting to join" })).toBeInViewport();

  await waiting(page).first().getByRole("button", { name: "Withdraw" }).click();
  await expect(reminder).toHaveText("1 invitation link is still open. Withdraw it if Team leaver may have it.");
  // A link made now can't be one they have.
  await create(page).click();
  await newLink(page);
  await expect(waiting(page)).toHaveCount(2);
  await expect(reminder).toHaveText("1 invitation link is still open. Withdraw it if Team leaver may have it.");
  await waiting(page).last().getByRole("button", { name: "Withdraw" }).click();
  await expect(waiting(page)).toHaveCount(1);
  await expect(reminder).toHaveCount(0);
  await context.close();
});

test("a manager: no buttons on a manager's link, and no reminder about it", async ({ browser, baseURL }) => {
  const leaver = await person(browser, baseURL!, "second");
  const shop = await shopWith([owner, "owner"], [boss, "manager"], [leaver, "staff"]);
  await linksBy(owner, shop, "manager");
  const { context, page } = await pageOf(browser, baseURL!, boss);
  page.on("dialog", (dialog) => void dialog.accept());
  await openTeam(page, shop);
  await expect(waiting(page)).toHaveCount(1);
  await expect(waiting(page).getByRole("button")).toHaveCount(0);
  await expect(role(page).locator("option")).toHaveText(["Staff", "Mechanic", "Driver"]);
  await page.getByRole("button", { name: "Remove" }).click();
  await expect(page.getByLabel("Role for Team second")).toHaveCount(0);
  await expect(page.getByText(/still open\. Withdraw/)).toHaveCount(0);
  await context.close();
});

for (const width of [375, 1280])
  for (const locale of ["en", "th"] as const)
    test(`fits ${width} px, ${locale}`, async ({ browser, baseURL }) => {
      const leaver = await person(browser, baseURL!, `${locale}${width}`);
      const shop = await shopWith([owner, "owner"], [boss, "manager"], [leaver, "driver"]);
      await linksBy(owner, shop, "manager");
      const { context, page } = await pageOf(browser, baseURL!, owner, width);
      page.on("dialog", (dialog) => void dialog.accept());
      await context.addCookies([{ name: "mw_locale", value: locale, url: baseURL! }]);
      await page.goto(`/${shop.slug}/team`);
      const words =
        locale === "en"
          ? { remove: "Remove", create: "Create link", link: "Invitation link", see: "See open links" }
          : { remove: "นำออก", create: "สร้างลิงก์", link: "ลิงก์คำเชิญ", see: "ดูลิงก์ที่เปิดอยู่" };
      await page.getByRole("button", { name: words.remove }).last().click();
      await expect(page.getByRole("link", { name: words.see })).toBeVisible();
      await page.locator("#invite-note").fill("Somchai, a note that is as long as a note may be, all eighty characters of it ok");
      await page.getByRole("button", { name: words.create, exact: true }).click();
      await expect(page.getByLabel(words.link)).toBeVisible();
      // Never the token in a picture, or in a failed expect().
      await page.getByLabel(words.link).evaluate((el: HTMLInputElement) => (el.value = `${el.value.split("#")[0]}#…`));
      await expect(waiting(page)).toHaveCount(2);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
      if (process.env.TEAM_SHOTS) {
        await page.screenshot({ path: `${process.env.TEAM_SHOTS}/team-${width}-${locale}.png`, fullPage: true });
      }
      await context.close();
    });
