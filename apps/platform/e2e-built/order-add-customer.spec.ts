// "Add customer" on the order page, in a browser against the built app: an
// order held or saved as a draft without a customer gets one and is picked
// up; a colleague who was first, an answer that never came, two presses, a
// "Do not rent" customer, and orders that take none any more. The shop is
// made here, as the stack's owner, and taken away after.
import { randomInt, randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Locator, type Page } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { localeCookie } from "../i18n/config";
import { leavePayment } from "../e2e/take-money";
import { address, ownClientAddress } from "./steps";

const expect = baseExpect.configure({ timeout: 15_000 });

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), name: `Add customer ${run}`, slug: `add-customer-${run}` };
const BIKE = `Scoopy ${run}`;
const EMAIL = address("add-customer");
const PASSWORD = `correct horse battery staple ${run}`;
const PHONE = { width: 375, height: 812 };
const DESKTOP = { width: 1280, height: 800 };
/** Set to a folder to keep pictures of the screens, to look at them. */
const SHOTS = process.env.ADD_CUSTOMER_SHOTS;
const ANNA = "Anna Berg";
const BEN = "Ben Carter";
const FLAGGED = "Fred Flagged";
let userId = "";
let cookies: Awaited<ReturnType<ReturnType<Page["context"]>["cookies"]>> = [];

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  withLocalStackDb(async (c) => (await c.query<T>(text, values)).rows);

test.beforeAll(async () => {
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query(
      `insert into platform.tenants (id, name, slug, country, currency, locale)
       values ($1, $2, $3, 'TH', 'THB', 'th-TH')`,
      [SHOP.id, SHOP.name, SHOP.slug],
    );
    const place = await c.query<{ id: string }>(
      `insert into platform.locations (tenant_id, name, is_default, timezone)
       values ($1, 'Main', true, 'Asia/Bangkok') returning id`,
      [SHOP.id],
    );
    const product = await c.query<{ id: string }>(
      `insert into platform.products (tenant_id, name, type, vehicle_type)
       values ($1, $2, 'vehicle', 'motorbike') returning id`,
      [SHOP.id, BIKE],
    );
    for (let n = 1; n <= 20; n++)
      await c.query(
        `insert into platform.units (tenant_id, product_id, location_id, plate)
         values ($1, $2, $3, $4)`,
        [SHOP.id, product.rows[0].id, place.rows[0].id, `ADC-${run}-${n}`.toUpperCase()],
      );
    await c.query(
      `insert into platform.product_pricing
         (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period)
       values ($1, $2, 'vehicle', 'THB', 'per_period', 30000, 'day')`,
      [product.rows[0].id, SHOP.id],
    );
    for (const name of [ANNA, BEN, FLAGGED])
      await c.query(
        "insert into platform.customers (tenant_id, full_name, phone) values ($1, $2, $3)",
        [SHOP.id, name, `+6681${String(randomInt(10_000_000)).padStart(7, "0")}`],
      );
    await c.query("commit");
  });
});

test.afterAll(async () => {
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
    await c.query(
      `delete from better_auth.verification where identifier like '%' || $1 || '%' or value like '%' || $1 || '%'`,
      [EMAIL],
    );
    await c.query(`delete from better_auth.session where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth.account where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [users]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [users]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [users]);
    await c.query("commit");
  });
});

/** Signed in once, as an owner (who may set "Do not rent"); later tests take the session along. */
async function signIn(page: Page) {
  await ownClientAddress(page.context());
  if (cookies.length > 0) {
    await page.context().addCookies(cookies);
    return;
  }
  await page.goto("/login");
  await addPasswordUser({ email: EMAIL, password: PASSWORD, name: "Somchai" });
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "You're not in a shop yet" })).toBeVisible();
  [{ id: userId }] = await rows<{ id: string }>(
    `select id from better_auth."user" where email = $1`,
    [EMAIL],
  );
  await rows("insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, 'owner')", [
    SHOP.id,
    userId,
  ]);
  cookies = await page.context().cookies();
}

/** Bangkok wall time `minutes` from now, on the half hour. */
function wall(minutes: number) {
  const at = new Date(Math.floor((Date.now() + (7 * 60 + minutes) * 60_000) / 1_800_000) * 1_800_000);
  return { date: at.toISOString().slice(0, 10), time: at.toISOString().slice(11, 16) };
}

/** An order for one bike, two days at ฿300, made on New order without a customer. */
async function without(page: Page, how: "hold" | "draft") {
  await page.goto(`/${SHOP.slug}/new-order`);
  await page.getByLabel("Search to add products").fill(BIKE);
  await page
    .getByRole("list", { name: "Products to add" })
    .getByRole("button", { name: new RegExp(BIKE) })
    .click();
  for (const [label, at] of [
    ["Pickup", wall(0)],
    ["Return", wall(2 * 24 * 60)],
  ] as const) {
    await page.getByLabel(`${label}: Date`).first().fill(at.date);
    await page.getByLabel(`${label}: Time`).first().selectOption(at.time);
  }
  await expect(page.getByTestId("new-total")).toContainText("600", { timeout: 20_000 });
  await page
    .getByRole("button", { name: how === "hold" ? /^Hold until / : "Save as draft" })
    .click();
  await expect(page).toHaveURL(new RegExp(`/${SHOP.slug}/orders/[0-9a-f-]{36}$`));
  // The payment window opens by itself for a pickup that is now.
  await leavePayment(page);
  await expect(page.getByTestId("order-status")).toHaveText(how === "hold" ? "Held" : "Draft");
  return page.url().split("/").at(-1)!;
}

const customerOn = async (orderId: string) =>
  (
    await rows<{ name: string | null }>(
      `select c.full_name name from platform.orders o
         left join platform.customers c on c.id = o.customer_id where o.id = $1`,
      [orderId],
    )
  )[0].name;
/** How often a customer was put on the order. */
const addedTimes = async (orderId: string) =>
  (
    await rows<{ n: number }>(
      `select count(*)::int n from platform.audit_events
        where entity = 'bookings' and entity_id = $1 and action = 'save'`,
      [orderId],
    )
  )[0].n;

const sheet = (page: Page) => page.getByRole("dialog", { name: "Add customer" });
const addButton = (page: Page) => page.getByTestId("add-customer");
async function pick(within: Locator, name: string) {
  await within.getByLabel("Find a customer").fill(name);
  await within.getByRole("button", { name: new RegExp(name) }).click();
  await expect(within.getByTestId("new-customer")).toHaveText(name);
}
const send = (within: Locator) => within.getByTestId("add-to-order");

/** Nothing wider than the screen, nor than the open dialog. */
async function fits(page: Page) {
  const wide = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth - window.innerWidth,
    dialog: Math.max(
      0,
      ...[...document.querySelectorAll("dialog[open]")].map((d) => d.scrollWidth - d.clientWidth),
    ),
  }));
  expect(wide).toEqual({ page: Math.min(0, wide.page), dialog: 0 });
}
/** The screen at both widths, kept as pictures when asked for. */
async function look(page: Page, name: string, lang = "en") {
  const was = page.viewportSize()!;
  for (const size of [DESKTOP, PHONE]) {
    await page.setViewportSize(size);
    await fits(page);
    if (!SHOTS) continue;
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/${name}-${lang}-${size.width}.png` });
  }
  await page.setViewportSize(was);
}

async function pickUp(page: Page) {
  await page.getByTestId("main-action").click();
  const dialog = page.getByRole("dialog", { name: "Pick up" });
  await expect(dialog.getByTestId("handover-check")).toHaveAttribute("data-phase", "ready");
  await dialog.getByTestId("odometer").fill("1000");
  await dialog.locator('button[type="submit"]').click();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
}

test("a phone: held without a customer, confirmed, Pick up says what is missing; a new customer is added, the price stays, and it is picked up", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize(PHONE);
  await signIn(page);
  const orderId = await without(page, "hold");
  await expect(addButton(page)).toBeVisible();
  await look(page, "1-order-without-customer");
  await page.getByTestId("main-action").click();
  await expect(page.getByTestId("order-status")).toHaveText("Reserved");
  await leavePayment(page);

  // Pick up leads to the sheet, which says why.
  await page.getByTestId("main-action").click();
  const dialog = sheet(page);
  await expect(dialog.getByTestId("pickup-needs-customer")).toContainText("can't be picked up");
  await expect(send(dialog)).toBeDisabled();
  await look(page, "2-pick-up-asks-for-customer");

  await dialog.getByRole("button", { name: "Add a new customer" }).click();
  await dialog.getByLabel("Name", { exact: true }).fill("Clara Novak");
  await dialog.getByLabel("Phone", { exact: true }).fill("+66 89 123 4567");
  await dialog.getByRole("button", { name: "Save customer" }).click();
  await expect(dialog.getByTestId("new-customer")).toHaveText("Clara Novak");
  expect(await customerOn(orderId), "picked is not added yet").toBeNull();
  await look(page, "3-customer-picked");

  await send(dialog).click();
  await expect(dialog).toBeHidden();
  const card = page.locator("#order-customer");
  await expect(card).toContainText("Clara Novak");
  await expect(card).toBeFocused();
  await expect(addButton(page)).toHaveCount(0);
  await expect(page.getByTestId("history")).toContainText("Customer added");
  await expect(page.locator('[data-event="save"]')).toContainText("Somchai");
  await expect(page.locator("main")).toContainText("THB 600.00");
  await look(page, "4-customer-added");

  await pickUp(page);
  expect(await customerOn(orderId)).toBe("Clara Novak");
});

test("a draft: a known customer is found and added, then Reserve and pickup", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(DESKTOP);
  await signIn(page);
  await without(page, "draft");
  await addButton(page).click();
  const dialog = sheet(page);
  await expect(dialog.getByTestId("pickup-needs-customer")).toHaveCount(0);
  await pick(dialog, ANNA);
  await send(dialog).click();
  await expect(page.locator("#order-customer")).toContainText(ANNA);
  await expect(page.getByTestId("order-status")).toHaveText("Draft");
  await page.getByTestId("main-action").click();
  await expect(page.getByTestId("order-status")).toHaveText("Reserved");
  await leavePayment(page);
  await pickUp(page);
});

test("a colleague adds one while the sheet is open: refused, theirs stays, and the page shows them", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await signIn(page);
  const orderId = await without(page, "hold");
  await addButton(page).click();
  const dialog = sheet(page);
  await pick(dialog, ANNA);

  const colleague = await page.context().newPage();
  await colleague.goto(page.url());
  await addButton(colleague).click();
  await pick(sheet(colleague), BEN);
  await send(sheet(colleague)).click();
  await expect(colleague.locator("#order-customer")).toContainText(BEN);
  await colleague.close();

  await send(dialog).click();
  await expect(dialog.getByRole("alert")).toContainText(
    `This order already has a customer: ${BEN}.`,
  );
  await expect(send(dialog)).toHaveCount(0);
  await look(page, "5-colleague-was-first");
  await dialog.getByRole("button", { name: "Back" }).click();
  await expect(page.locator("#order-customer")).toContainText(BEN);
  await expect(page.locator("#order-customer")).toBeFocused();
  expect(await customerOn(orderId)).toBe(BEN);
  expect(await addedTimes(orderId)).toBe(1);
});

test("no answer: said so; the customer stays picked, a second press adds them once; one that was saved after all is told", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize(PHONE);
  await signIn(page);
  let mode: "through" | "lost" | "saved" = "through";
  let sent = 0;
  await page.route(/\/orders\/[0-9a-f-]{36}$/, async (route) => {
    const request = route.request();
    if (request.method() !== "POST" || !request.headers()["next-action"]) return route.fallback();
    if (request.postData()?.includes(SHOP.slug)) sent++;
    if (mode === "through") return route.fallback();
    if (mode === "saved") await route.fetch();
    return route.abort();
  });

  // Never arrived: still no customer, and the same press again is enough.
  const first = await without(page, "hold");
  await addButton(page).click();
  const dialog = sheet(page);
  await pick(dialog, ANNA);
  mode = "lost";
  await send(dialog).click();
  await expect(dialog.getByRole("alert")).toContainText("No answer came back.");
  await expect(dialog.getByTestId("new-customer")).toHaveText(ANNA);
  expect(await customerOn(first)).toBeNull();
  await look(page, "6-no-answer");
  mode = "through";
  sent = 0;
  // Two presses in the same moment.
  await send(dialog).evaluate((button: HTMLButtonElement) => {
    button.click();
    button.click();
  });
  await expect(dialog).toBeHidden();
  await expect(page.locator("#order-customer")).toContainText(ANNA);
  expect(sent).toBe(1);
  expect(await addedTimes(first)).toBe(1);

  // Saved, its answer lost: the page is read again and says so.
  const second = await without(page, "hold");
  await addButton(page).click();
  await pick(dialog, BEN);
  mode = "saved";
  await send(dialog).click();
  await expect(dialog.getByRole("alert")).toContainText(`It was saved: ${BEN} is on this order.`);
  await look(page, "7-saved-after-all");
  expect(await customerOn(second)).toBe(BEN);
  expect(await addedTimes(second)).toBe(1);
});

test("the connection gone altogether: the sheet and the customer picked stay, and the same press adds them once it is back", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  const orderId = await without(page, "hold");
  const address = page.url();
  await addButton(page).click();
  const dialog = sheet(page);
  await pick(dialog, ANNA);
  await page.context().setOffline(true);
  await send(dialog).click();
  await expect(dialog.getByRole("alert")).toContainText("No answer came back.");
  await page.waitForTimeout(2_500);
  expect(page.url()).toBe(address);
  await expect(dialog.getByTestId("new-customer")).toHaveText(ANNA);
  await page.context().setOffline(false);
  await send(dialog).click();
  await expect(dialog).toBeHidden();
  await expect(page.locator("#order-customer")).toContainText(ANNA);
  expect(await addedTimes(orderId)).toBe(1);
});

test("'Do not rent' is seen before the press and blocks nothing", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await signIn(page);
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: "authenticated" }),
    ]);
    const { rows: who } = await c.query<{ id: string }>(
      "select id from platform.customers where tenant_id = $1 and full_name = $2",
      [SHOP.id, FLAGGED],
    );
    await c.query("set local role authenticated");
    const { rows: answered } = await c.query<{ a: { ok: boolean } }>(
      "select platform.set_customer_flag(p_tenant_id => $1, p_request => $2) a",
      [
        SHOP.id,
        JSON.stringify({ customer_id: who[0].id, do_not_rent: true, reason: "Returned a bike broken" }),
      ],
    );
    if (!answered[0].a.ok) throw new Error(JSON.stringify(answered[0].a));
    await c.query("commit");
  });
  await without(page, "hold");
  await addButton(page).click();
  const dialog = sheet(page);
  await pick(dialog, FLAGGED);
  await expect(dialog.getByTestId("do-not-rent")).toContainText("Returned a bike broken");
  await look(page, "8-do-not-rent");
  await send(dialog).click();
  await expect(page.locator("#order-customer")).toContainText("Returned a bike broken");
});

test("a canceled and an archived order take no customer; Thai", async ({ page }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await signIn(page);
  const orderId = await without(page, "hold");
  await page
    .context()
    .addCookies([{ name: localeCookie, value: "th", url: new URL(page.url()).origin }]);
  await page.reload();
  await look(page, "1-order-without-customer", "th");
  await addButton(page).click();
  await expect(page.getByRole("dialog", { name: "เพิ่มลูกค้า" })).toBeVisible();
  await look(page, "2-add-customer", "th");
  await page.context().clearCookies({ name: localeCookie });
  for (const [set, status] of [
    ["status = 'canceled'", "Canceled"],
    ["status = 'archived'", "Archived"],
  ] as const) {
    // Straight in the table: only what the page then offers is looked at.
    await withLocalStackDb(async (c) => {
      await c.query("begin");
      await c.query("set local session_replication_role = replica");
      await c.query(`update platform.orders set ${set} where id = $1`, [orderId]);
      await c.query("commit");
    });
    await page.reload();
    await expect(page.getByTestId("order-status")).toHaveText(status);
    await expect(addButton(page)).toHaveCount(0);
  }
});
