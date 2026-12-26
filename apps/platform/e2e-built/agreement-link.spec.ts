// The agreement by link in a browser against the built app, on a phone's
// 375 px: staff send a link from the order, a customer without a sign-in
// opens it, reads, fills in and signs; staff see another name in red, and
// withdraw and erase. The secret stands in no address and no request's
// address after it was opened. Every name and text is invented.
//
// The shop is made here, as the stack's owner, and taken away after. The
// server's secret is made up by playwright.built.config.ts; its SHA-256
// stands in slot 2 while this file runs.
import { randomInt, randomUUID } from "node:crypto";
import { join } from "node:path";
import { expect as baseExpect, test, type Browser, type BrowserContext, type Page } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { address, ownClientAddress } from "./steps";

const expect = baseExpect.configure({ timeout: 15_000 });
const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), name: `Link ${run}`, slug: `link-${run}` };
const BIKE = `Click ${run}`;
const EMAIL = address("agreement-link");
const PASSWORD = `correct horse battery staple ${run}`;
const PHONE = { width: 375, height: 812 };
/** Set to a folder to keep pictures of the screens. */
const SHOTS = process.env.LINK_SHOTS;
const ORDERED = "Anna Example";

let origin = "";
let staff: Page;
let userId = "";
let place = "";
let product = "";
const phones: BrowserContext[] = [];

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  withLocalStackDb(async (c) => (await c.query<T>(text, values)).rows);
async function asOwner<T extends { ok: boolean }>(call: string, values: unknown[]): Promise<T> {
  return withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ sub: userId, role: "authenticated" })]);
    const { rows: answered } = await c.query<{ a: T }>(`select ${call} a`, values);
    if (!answered[0].a.ok) throw new Error(JSON.stringify(answered[0].a));
    await c.query("commit");
    return answered[0].a;
  });
}
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: join(SHOTS, `${name}.png`), fullPage: true });
};

const TERMS = {
  en: {
    terms: "# Article 1: Fuel\n\nThe scooter goes out full and comes back **full**.\n\n# Article 5: Cover\n\nCover costs 100 a day.",
    ticks: ["I have a valid licence for this scooter."],
    question: { ask: "Damage and theft cover, see Article 5", yes: "Yes, I want it", no: "No, I don't want it" },
    notice: "We keep your name, phone and address for this rental.",
  },
};

/** An order for one bike from in three hours on, for a new customer called ORDERED. */
async function newOrder(): Promise<string> {
  const [{ id }] = await rows<{ id: string }>(
    `insert into platform.customers (tenant_id, full_name, phone, nationality, email) values ($1, $2, $3, 'SE', 'anna@example.test') returning id`,
    [SHOP.id, ORDERED, `+6681${String(randomInt(10_000_000)).padStart(7, "0")}`],
  );
  const from = Date.now() + 3 * 3_600_000;
  const made = await asOwner<{ ok: boolean; order_id: string }>("platform.create_order(p_tenant_id => $1, p_order => $2)", [
    SHOP.id,
    JSON.stringify({
      channel: "walk_in", mode: "staff", action: "reserve", customer_id: id,
      lines: [{ product_id: product, location_id: place, quantity: 1, starts_at: new Date(from).toISOString(), ends_at: new Date(from + 2 * 86_400_000).toISOString() }],
    }),
  ]);
  return made.order_id;
}
const card = () => staff.getByTestId("agreement-card");
const openOrder = (id: string) => staff.goto(`/${SHOP.slug}/orders/${id}`);
/** Staff press Send; the link, as it stands there to be copied. */
async function send(): Promise<string> {
  await card().getByTestId("send-agreement").click();
  const link = await card().getByLabel("Link", { exact: true }).inputValue();
  expect(link).toMatch(new RegExp(`^${origin}/agreement#[0-9a-f]{64}$`));
  return link;
}
/** Somebody's phone: a browser of its own, never signed in. */
async function phone(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ baseURL: origin, viewport: PHONE, isMobile: true, hasTouch: true });
  phones.push(context);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  return page;
}
async function open(page: Page, link: string) {
  await page.goto(link);
  await expect(page.getByTestId("agreement-link")).toHaveAttribute("data-state", "open");
}
async function read(page: Page) {
  await page.getByRole("link", { name: "Open your agreement" }).click();
  await expect(page.getByTestId("agreement-sign")).toBeVisible();
}
const box = (page: Page, at: string) => page.locator(`#at-${at}`);
async function fill(page: Page, name: string) {
  await box(page, "read").check();
  await box(page, "name").fill(name);
  await box(page, "nationality").selectOption("NO");
  await box(page, "phone").fill("+4791234567");
  await box(page, "tick0").check();
  await page.getByRole("radio").nth(1).check();
  await page.getByTestId("open-signature").click();
  const at = (await page.getByTestId("signature-field").boundingBox())!;
  await page.mouse.move(at.x + at.width * 0.2, at.y + at.height * 0.6);
  await page.mouse.down();
  for (const [x, y] of [[0.35, 0.2], [0.5, 0.8], [0.7, 0.3], [0.8, 0.6]]) await page.mouse.move(at.x + at.width * x, at.y + at.height * y, { steps: 6 });
  await page.mouse.up();
  await page.getByTestId("signature-dialog").getByRole("button").nth(1).click();
  await expect(page.getByTestId("signature-dialog")).toHaveCount(0);
}
const press = (page: Page) => page.getByTestId("agreement-sign").click();
const end = (page: Page) => page.getByTestId("agreement-end");
const signedOn = async (orderId: string) =>
  (await rows<{ n: number }>("select count(*)::int n from platform.agreements where order_id = $1", [orderId]))[0].n;

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  origin = baseURL!;
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query(
      `insert into platform_private.server_secrets (name, slot, secret_hash) values ('agreement', 2, extensions.digest($1::text, 'sha256'))
       on conflict (name, slot) do update set secret_hash = excluded.secret_hash`,
      [process.env.AGREEMENT_DB_SECRET],
    );
    await c.query(
      `insert into platform.tenants (id, name, slug, country, currency, locale) values ($1, $2, $3, 'TH', 'THB', 'th-TH')`,
      [SHOP.id, SHOP.name, SHOP.slug],
    );
    [{ id: place }] = (await c.query<{ id: string }>(
      `insert into platform.locations (tenant_id, name, is_default, timezone, address)
       values ($1, 'Main shop', true, 'Asia/Bangkok', '1 Beach Road, Koh Tao') returning id`,
      [SHOP.id],
    )).rows;
    [{ id: product }] = (await c.query<{ id: string }>(
      `insert into platform.products (tenant_id, name, type, vehicle_type) values ($1, $2, 'vehicle', 'motorbike') returning id`,
      [SHOP.id, BIKE],
    )).rows;
    for (let n = 1; n <= 8; n++)
      await c.query(`insert into platform.units (tenant_id, product_id, location_id, plate) values ($1, $2, $3, $4)`, [
        SHOP.id, product, place, `LNK-${run}-${n}`.toUpperCase(),
      ]);
    await c.query(
      `insert into platform.product_pricing
         (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period)
       values ($1, $2, 'vehicle', 'THB', 'per_period', 30000, 'day')`,
      [product, SHOP.id],
    );
    await c.query("commit");
  });
  const context = await browser.newContext({ baseURL, viewport: PHONE });
  await ownClientAddress(context);
  staff = await context.newPage();
  staff.setDefaultTimeout(15_000);
  await staff.goto("/login");
  await addPasswordUser({ email: EMAIL, password: PASSWORD, name: "Somchai" });
  await staff.getByLabel("Email").fill(EMAIL);
  await staff.getByLabel("Password").fill(PASSWORD);
  await staff.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(staff.getByRole("heading", { name: "You're not in a shop yet" })).toBeVisible();
  [{ id: userId }] = await rows<{ id: string }>(`select id from better_auth."user" where email = $1`, [EMAIL]);
  await rows("insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, 'owner')", [SHOP.id, userId]);
  await asOwner("platform.save_agreement_terms(p_tenant_id => $1, p_base => $2, p_texts => $3)", [SHOP.id, 0, JSON.stringify(TERMS)]);
});

test.afterAll(async () => {
  await staff?.context().close();
  for (const one of phones) await one.close();
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("set local lock_timeout = '5s'");
    await c.query("delete from platform_private.server_secrets where name = 'agreement' and slot = 2");
    // Audit rows and signed agreements refuse a delete; a test's own shop may go.
    await c.query("set local session_replication_role = replica");
    await c.query("delete from platform.audit_events where tenant_id = $1", [SHOP.id]);
    await c.query("delete from platform_private.agreement_links where tenant_id = $1", [SHOP.id]);
    await c.query("delete from platform.agreements where tenant_id = $1", [SHOP.id]);
    await c.query("set local session_replication_role = origin");
    await c.query("delete from platform.tenants where id = $1", [SHOP.id]);
    await c.query(`delete from better_auth.verification where identifier like '%' || $1 || '%' or value like '%' || $1 || '%'`, [EMAIL]);
    const users = [userId].filter(Boolean);
    await c.query(`delete from better_auth.session where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth.account where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [users]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [users]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [users]);
    await c.query("commit");
  });
});

test("sent, opened without a sign-in, signed under another name: red on the order; then withdrawn and erased", async ({ browser }) => {
  test.setTimeout(150_000);
  const id = await newOrder();
  await openOrder(id);
  const link = await send();
  await expect(card().getByTestId("agreement-link-standing")).toContainText("The link works until");
  await shot(staff, "1-order-link-made");
  const secret = link.split("#")[1];

  const page = await phone(browser);
  const asked: string[] = [];
  page.on("request", (r) => void asked.push(`${r.url()} ${r.headers()["referer"] ?? ""}`));
  await open(page, link);
  expect(page.url()).toBe(`${origin}/agreement`);
  await expect(page.getByRole("heading")).toHaveText(SHOP.name);
  await shot(page, "2-start");
  const opened = await page.reload();
  expect(opened!.headers()).toMatchObject({ "referrer-policy": "same-origin", "x-robots-tag": "noindex, nofollow" });
  expect(opened!.headers()["cache-control"]).toContain("no-store");
  const cookie = (await page.context().cookies(`${origin}/agreement`)).find((c) => c.value === secret);
  expect(cookie).toMatchObject({ httpOnly: true, sameSite: "Lax", path: "/agreement" });

  await read(page);
  expect(page.url()).toBe(`${origin}/agreement/read`);
  for (const at of ["name", "nationality", "phone", "email", "address"]) await expect(box(page, at)).toHaveValue("");
  const html = await page.content();
  for (const word of [ORDERED, "anna@example.test", id, SHOP.id, secret]) expect(html.includes(word), "in the page").toBe(false);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(PHONE.width);
  await shot(page, "3-page");
  await fill(page, "Ben Example");
  await shot(page, "4-filled");
  await press(page);
  await expect(end(page)).toContainText("Signed. Thank you");
  await shot(page, "5-signed");
  await page.goto(link);
  await expect(page.getByTestId("agreement-link")).toContainText("Signed. Thank you");
  expect(asked.filter((url) => url.includes(secret)), "requests with the secret in their address").toEqual([]);

  await openOrder(id);
  const red = card().getByTestId("signed-by");
  await expect(red).toHaveText(`Name on the order: ${ORDERED}. Signed by Ben Example To check`);
  await expect(red).toHaveClass(/text-destructive/);
  await shot(staff, "6-order-other-name");
  await card().getByRole("button", { name: "Withdraw and erase" }).click();
  await shot(staff, "7-erase-asks");
  await card().getByRole("button", { name: "Erase", exact: true }).click();
  await expect(card()).toContainText("Not signed yet");
  await expect(card()).toContainText(/Withdrawn .* by Somchai/);
  await expect(card()).not.toContainText("Ben Example");
  await shot(staff, "8-order-erased");
  await page.goto(link);
  await expect(page.getByTestId("agreement-link")).toContainText("This page is over");
  await shot(page, "9-over");
});

test("withdrawn while the customer reads: nothing is signed; a cut and an unknown link say what to do", async ({ browser }) => {
  test.setTimeout(120_000);
  const id = await newOrder();
  await openOrder(id);
  const link = await send();
  const page = await phone(browser);
  await open(page, link);
  await read(page);
  await fill(page, ORDERED);
  await card().getByRole("button", { name: "Withdraw", exact: true }).click();
  await expect(card().getByTestId("agreement-link-standing")).toHaveText("The link was withdrawn.");
  await expect(card().getByTestId("agreement-link-made")).toHaveCount(0);
  await press(page);
  await expect(end(page)).toContainText("This page is over");
  expect(await signedOn(id)).toBe(0);
  await page.goto(link.slice(0, -10));
  await expect(page.getByText("This link isn't complete. Open it again from the shop's message.")).toBeVisible();
  await page.goto("about:blank");
  await page.goto(`${origin}/agreement#${"0".repeat(64)}`);
  await expect(page.getByTestId("agreement-link")).toContainText("This page is over");
  await (await phone(browser)).goto("/agreement");
  await expect(phones.at(-1)!.pages()[0].getByText("Open the link again from the shop's message.")).toBeVisible();
});

test("another link opened in the same browser: the first page signs nothing and keeps what was typed; its own link opened again, it signs", async ({ browser }) => {
  test.setTimeout(120_000);
  const [one, two] = [await newOrder(), await newOrder()];
  await openOrder(one);
  const first = await send();
  await openOrder(two);
  const second = await send();
  const page = await phone(browser);
  await open(page, first);
  await read(page);
  await fill(page, ORDERED);
  const tab = await page.context().newPage();
  await open(tab, second);
  await press(page);
  await expect(page.getByTestId("agreement-said")).toContainText("Open the link again from the shop's message.");
  await expect(box(page, "name")).toHaveValue(ORDERED);
  expect([await signedOn(one), await signedOn(two)]).toEqual([0, 0]);
  await tab.goto("about:blank");
  await open(tab, first);
  await press(page);
  await expect(end(page)).toContainText("Signed. Thank you");
  expect([await signedOn(one), await signedOn(two)]).toEqual([1, 0]);
  await openOrder(one);
  await expect(card().getByTestId("signed-by")).toHaveText(`Signed by ${ORDERED} To check`);
});

test("the answer is lost: never called not signed, and sent again it is signed once; the order changed: it is read again", async ({ browser }) => {
  test.setTimeout(120_000);
  const id = await newOrder();
  await openOrder(id);
  const page = await phone(browser);
  await open(page, await send());
  await read(page);
  // The order changes while the customer reads.
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("set local session_replication_role = replica");
    await c.query("update platform.rentals set ends_at = ends_at + interval '1 hour' where order_id = $1", [id]);
    await c.query("commit");
  });
  await fill(page, ORDERED);
  await press(page);
  await expect(end(page)).toContainText("The shop changed this booking.");
  await expect(end(page)).toContainText("Nothing was signed.");
  await shot(page, "10-changed");
  await page.getByRole("button", { name: "Read it again" }).click();
  await expect(page.getByTestId("agreement-sign")).toBeVisible();
  await fill(page, ORDERED);
  await page.route("**/agreement/sign", async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await press(page);
  await expect(page.getByTestId("agreement-said")).toHaveAttribute("data-said", "unknown");
  await expect(page.getByTestId("agreement-said")).not.toContainText("Nothing was signed");
  await press(page);
  await expect(end(page)).toContainText("Signed. Thank you");
  expect(await signedOn(id)).toBe(1);
});

test("a bike is out, handed over after the page was opened: erasing is asked a second time, and Back keeps everything", async ({ browser }) => {
  test.setTimeout(120_000);
  const id = await newOrder();
  await openOrder(id);
  const page = await phone(browser);
  await open(page, await send());
  await read(page);
  await fill(page, "Example Anna");
  await press(page);
  await expect(end(page)).toContainText("Signed. Thank you");
  await openOrder(id);
  // The last name first is the same name.
  await expect(card().getByTestId("signed-by")).toHaveText("Signed by Example Anna To check");
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("set local session_replication_role = replica");
    await c.query("update platform.rentals set status = 'picked_up', picked_up_at = now() where order_id = $1", [id]);
    await c.query("commit");
  });
  const asks = card().locator("[data-asks]");
  const erase = async () => {
    await card().getByRole("button", { name: "Withdraw and erase" }).click();
    await asks.getByRole("button", { name: "Erase", exact: true }).click();
    await expect(asks).toHaveAttribute("data-asks", "bikeOut");
    await expect(asks).toContainText("A bike is out on this agreement. The signature and the name are gone for good. Erase it?");
  };
  const erased = async () => (await rows<{ e: boolean }>("select erased_at is not null e from platform.agreements where order_id = $1", [id]))[0].e;
  await erase();
  await shot(staff, "11-erase-bike-out");
  await asks.getByRole("button", { name: "Back" }).click();
  await expect(asks).toHaveCount(0);
  expect(await erased()).toBe(false);
  await erase();
  await asks.getByRole("button", { name: "Erase", exact: true }).click();
  await expect(card()).toContainText(/Withdrawn .* by Somchai/);
  expect(await erased()).toBe(true);
});

test("the database knows another secret: no link is made, and staff read that it isn't set up yet", async () => {
  const id = await newOrder();
  await openOrder(id);
  const hash = (text: string) =>
    rows("update platform_private.server_secrets set secret_hash = extensions.digest($1::text, 'sha256') where name = 'agreement' and slot = 2", [text]);
  await hash("another");
  try {
    await card().getByTestId("send-agreement").click();
    await expect(card()).toContainText("This isn't set up yet");
    await shot(staff, "12-not-set-up");
    expect(await rows("select 1 from platform_private.agreement_links where order_id = $1", [id])).toEqual([]);
  } finally {
    await hash(process.env.AGREEMENT_DB_SECRET!);
  }
  await send();
});
