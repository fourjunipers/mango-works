// New order on the order page's sheet (one-order-page.md, K1), against the
// built app on the new stack, on a phone (375) and a desktop (1280): a walk-in
// with a new customer up to the payment window, plates and dates per line,
// Hold and draft, and Reserve grey with its reason. The state and the server
// actions are New order's own (new-order.spec.ts tests them on the form).
//
// The rental costs 750 a day and the bike asks for 2,000 as a deposit; there are 3 bikes.
import { randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { moneyWindow } from "../e2e/take-money";
import { address, ownClientAddress } from "./steps";

const expect = baseExpect.configure({ timeout: 15_000 });

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), name: `Sheet ${run}`, slug: `sheet-${run}` };
const CLICK = `Click ${run}`;
const EMAIL = address("new-order-sheet");
const PASSWORD = `correct horse battery staple ${run}`;
let userId = "";
let cookies: Awaited<ReturnType<ReturnType<Page["context"]>["cookies"]>> = [];

const db = withLocalStackDb;
const rows = <T extends object>(text: string, values: unknown[] = []) =>
  db(async (c) => (await c.query<T>(text, values)).rows);

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await db(async (c) => {
    await c.query("begin");
    await c.query(
      `insert into platform.tenants (id, name, slug, country, currency, locale)
       values ($1, $2, $3, 'TH', 'THB', 'en-TH')`,
      [SHOP.id, SHOP.name, SHOP.slug],
    );
    const place = await c.query<{ id: string }>(
      `insert into platform.locations (tenant_id, name, is_default, timezone)
       values ($1, 'Main', true, 'Asia/Bangkok') returning id`,
      [SHOP.id],
    );
    // "Per vehicle": each bike has a deposit of its own.
    await c.query(
      `insert into platform.pricing_settings (tenant_id, currency, deposit_mode)
       values ($1, 'THB', 'per_product')`,
      [SHOP.id],
    );
    const product = await c.query<{ id: string }>(
      `insert into platform.products (tenant_id, name, type, vehicle_type)
       values ($1, $2, 'vehicle', 'motorbike') returning id`,
      [SHOP.id, CLICK],
    );
    for (let n = 1; n <= 3; n++)
      await c.query(
        `insert into platform.units (tenant_id, product_id, location_id, plate)
         values ($1, $2, $3, $4)`,
        [SHOP.id, product.rows[0].id, place.rows[0].id, `SH-${run}-${n}`.toUpperCase()],
      );
    await c.query(
      `insert into platform.product_pricing
         (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period, deposit)
       values ($1, $2, 'vehicle', 'THB', 'per_period', 75000, 'day', 200000)`,
      [product.rows[0].id, SHOP.id],
    );
    await c.query("commit");
  });
});

test.afterAll(async () => {
  await db(async (c) => {
    await c.query("begin");
    await c.query("set local lock_timeout = '5s'");
    // Audit rows and the ledger refuse a delete (append-only); a test's own shop may go.
    await c.query("set local session_replication_role = replica");
    await c.query("delete from platform.audit_events where tenant_id = $1", [SHOP.id]);
    await c.query("delete from platform.payments where tenant_id = $1", [SHOP.id]);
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

/** Signed in once as the shop's owner; later tests take the session along. */
async function signIn(page: Page) {
  await ownClientAddress(page.context());
  if (cookies.length > 0) {
    await page.context().addCookies(cookies);
    return;
  }
  await page.goto("/login");
  await addPasswordUser({ email: EMAIL, password: PASSWORD, name: "Ploy Owner" });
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

/** The day `n` days from today, by Bangkok's calendar. */
const day = (n: number) =>
  new Date(Date.now() + 7 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);
const PHONE = { width: 375, height: 812 };
const button = (page: Page, how: "reserve" | "hold" | "draft") => page.getByTestId(`new-${how}`);
const plate = (n: number) => `SH-${run}-${n}`.toUpperCase();

async function open(page: Page) {
  await page.goto(`/${SHOP.slug}/orders/new/sheet`);
  await expect(page.getByTestId("order-status")).toHaveText("Not saved");
  await expect(button(page, "reserve")).toBeDisabled();
}
async function add(page: Page) {
  await page.getByLabel("Search to add products").fill(CLICK);
  await page
    .getByRole("list", { name: "Products to add" })
    .getByRole("button", { name: new RegExp(CLICK) })
    .click();
}
async function dates(page: Page, from: number, to: number, nth = 0) {
  for (const [label, n] of [["Pickup", from], ["Return", to]] as const) {
    await page.getByLabel(`${label}: Date`).nth(nth).fill(day(n));
    await page.getByLabel(`${label}: Time`).nth(nth).selectOption("10:00");
  }
}
async function saved(page: Page) {
  await expect(page).toHaveURL(new RegExp(`/${SHOP.slug}/orders/[0-9a-f-]{36}$`), { timeout: 20_000 });
  return page.url().split("/").at(-1)!;
}
const fits = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);

test("a walk-in: a new customer, one bike for three days, and the payment window opens by itself", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await open(page);
  await expect(page.getByTestId("main-why")).toHaveText("Needs a customer and a product.");
  // The cursor stands ready; the name typed there is the new customer's.
  await expect(page.locator("#customer-search")).toBeFocused();
  await page.keyboard.type("Carla Example");
  await page.getByRole("button", { name: "Add a new customer" }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Carla Example");
  await expect(page.getByLabel("Phone", { exact: true })).toBeFocused();
  await page.keyboard.type("+66810000001");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("new-customer")).toHaveText("Carla Example");
  await expect(page.locator("#product-search")).toBeFocused();
  await expect(page.getByTestId("free-plates")).toContainText(plate(1));
  await page.keyboard.type(CLICK);
  await page.keyboard.press("Enter");
  // Three days from the pickup shown: late in the evening that is tomorrow's.
  const from = Date.parse(await page.getByLabel("Pickup: Date").inputValue());
  await page
    .getByLabel("Return: Date")
    .fill(new Date(from + 3 * 86_400_000).toISOString().slice(0, 10));
  await expect(page.getByTestId("sheet-total")).toHaveText("฿4,250");
  await expect(button(page, "reserve")).toBeEnabled();
  await fits(page);
  await button(page, "reserve").click();
  const order = await saved(page);
  const { dialog, rental, deposit } = moneyWindow(page);
  await expect(dialog).toBeVisible();
  await expect(rental).toHaveValue(/^2,?250/);
  await expect(deposit).toHaveValue(/^2,?000/);
  const [{ status }] = await rows<{ status: string }>(
    "select status from platform.orders where id = $1",
    [order],
  );
  expect(status).toBe("reserved");
});

test("on a phone: a plate, a second bike with its own dates, then Hold; and a draft without a customer", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await signIn(page);
  await open(page);
  await dates(page, 20, 22);
  await add(page);
  const first = page.getByTestId("new-line-0");
  await first.getByTestId("choose-bike").click();
  await page.getByRole("dialog").getByRole("button", { name: plate(2) }).click();
  await expect(first.getByTestId("choose-bike")).toHaveText(plate(2));
  await add(page);
  await page.getByTestId("new-line-1-dates").click();
  await page.getByTestId("new-line-1").getByLabel("Return: Date").fill(day(24));
  // The order's dates move: the first bike follows, the second keeps its own.
  await dates(page, 20, 23);
  await expect(page.getByTestId("new-line-0-amount")).toHaveText("฿2,250");
  await expect(page.getByTestId("new-line-1-amount")).toHaveText("฿3,000");
  // Also when the order's were the same for a while; one word takes it back.
  await dates(page, 20, 24);
  await dates(page, 20, 23);
  await expect(page.getByTestId("new-line-1-amount")).toHaveText("฿3,000");
  await page.getByTestId("new-line-1-order-dates").click();
  await expect(page.getByTestId("new-line-1-amount")).toHaveText("฿2,250");
  await expect(page.getByTestId("main-why")).toHaveText("A customer is needed to reserve.");
  await expect(button(page, "hold")).toBeEnabled();
  await fits(page);
  await button(page, "hold").click();
  await saved(page);
  await expect(page.getByTestId("order-status")).toHaveText("Held");

  await open(page);
  await dates(page, 30, 31);
  await add(page);
  await expect(button(page, "draft")).toBeEnabled();
  await button(page, "draft").click();
  await saved(page);
  await expect(page.getByTestId("order-status")).toHaveText("Draft");
});

test("a booking for a later day: only the deposit is to pay, before saving and after, and no payment window opens", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await open(page);
  await dates(page, 50, 53);
  await add(page);
  await page.getByLabel("Find a customer").fill("Carla");
  await page.getByRole("button", { name: /Carla Example/ }).click();
  await expect(page.getByTestId("new-total")).toHaveText("฿2,250");
  await expect(page.getByTestId("sheet-total")).toHaveText("฿2,000");
  await expect(button(page, "reserve")).toBeEnabled();
  await button(page, "reserve").click();
  const order = await saved(page);
  await expect(page.getByTestId("order-status")).toBeVisible();
  await expect(moneyWindow(page).dialog).toBeHidden();
  const [{ due }] = await rows<{ due: string }>(
    "select platform_private.order_deposits($1, $2) ->> 'due' as due",
    [SHOP.id, order],
  );
  expect(due).toBe("200000");
});

for (const [name, path, day0] of [
  ["the sheet", "orders/new/sheet", 60],
  ["today's form", "new-order", 70],
] as const)
  test(`${name}: the hold's answer is lost, then Save as draft: the one order, held`, async ({ page }) => {
    test.setTimeout(120_000);
    await signIn(page);
    await page.goto(`/${SHOP.slug}/${path}`);
    await expect(button(page, "reserve")).toBeDisabled();
    await add(page);
    await dates(page, day0, day0 + 1);
    await expect(button(page, "hold")).toBeEnabled();
    const orders = async () =>
      (await rows<{ n: number }>("select count(*)::int n from platform.orders where tenant_id = $1", [SHOP.id]))[0].n;
    const before = await orders();
    let cut = true;
    await page.route(`**/${path}`, async (route) => {
      const request = route.request();
      if (!cut || request.method() !== "POST" || !request.postData()?.includes('"hold"')) return route.fallback();
      cut = false;
      await route.fetch();
      await route.abort("connectionreset");
    });
    await button(page, "hold").click();
    await expect(page.getByTestId("refusal")).toContainText("No answer came back");
    await expect(button(page, "draft")).toBeEnabled();
    await button(page, "draft").click();
    await saved(page);
    await expect(page.getByTestId("order-status")).toHaveText("Held");
    expect(await orders()).toBe(before + 1);
  });

test("too few free: Reserve and Hold are grey and say so, a draft is possible; a driver doesn't get the page", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await open(page);
  await dates(page, 40, 42);
  for (let i = 0; i < 4; i++) await add(page);
  await expect(page.getByTestId("new-line-3").getByTestId("line-free")).toContainText("None free");
  await expect(button(page, "hold")).toBeDisabled();
  await expect(button(page, "draft")).toBeEnabled();
  await page.getByLabel("Find a customer").fill("Carla");
  await page.getByRole("button", { name: /Carla Example/ }).click();
  await expect(page.getByTestId("main-why")).toHaveText("Not enough free: see the red line.");
  await expect(button(page, "reserve")).toBeDisabled();
  await page.getByTestId("new-line-3").getByRole("button", { name: `Remove ${CLICK}` }).click();
  await expect(button(page, "reserve")).toBeEnabled();

  await rows("update platform.memberships set role = 'driver' where tenant_id = $1", [SHOP.id]);
  await page.goto(`/${SHOP.slug}/orders/new/sheet`);
  await expect(page).not.toHaveURL(/orders\/new\/sheet$/);
});
