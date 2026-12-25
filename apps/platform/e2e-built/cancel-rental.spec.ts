// The window behind the X at the end of a line shows the whole order's new
// total before anything is stored
// (components/order/cancel-rental.tsx), in a browser against the built app:
// the examples of its plan in baht, on a phone (375) and a desktop (1280),
// in English and in Thai; a payment that lands while the dialog is open; an
// answer lost on the way; and a preview that can't be made. Money is on the
// order, or its coupon comes off: without either the line goes at once
// (remove-line.spec.ts). The shop is made here and taken away after.
import { randomInt, randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Page, type Route } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { address, ownClientAddress } from "./steps";

const expect = baseExpect.configure({ timeout: 15_000 });

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), name: `Cancel ${run}`, slug: `cancel-${run}` };
const CLICK = `Honda Click ${run}`;
const PCX = `Yamaha NMAX ${run}`;
const COUPON = `STAY${run}`.toUpperCase();
const EMAIL = address("cancel");
const PASSWORD = `correct horse battery staple ${run}`;
const PHONE = { width: 375, height: 812 };
const DESKTOP = { width: 1280, height: 800 };
/** Set to a folder to keep pictures of the dialog, to look at them. */
const SHOTS = process.env.CANCEL_SHOTS;
let userId = "";
let cookies: Awaited<ReturnType<ReturnType<Page["context"]>["cookies"]>> = [];

const thb = (baht: number) => baht * 100;
const rows = <T extends object>(text: string, values: unknown[] = []) =>
  withLocalStackDb(async (c) => (await c.query<T>(text, values)).rows);
const setPrice = (baht: number) =>
  rows("update platform.product_pricing set price_amount = $2 where tenant_id = $1", [SHOP.id, thb(baht)]);

test.describe.configure({ mode: "serial" });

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
    for (const bike of [CLICK, PCX]) {
      const product = await c.query<{ id: string }>(
        `insert into platform.products (tenant_id, name, type, vehicle_type)
         values ($1, $2, 'vehicle', 'motorbike') returning id`,
        [SHOP.id, bike],
      );
      for (let n = 1; n <= 12; n++)
        await c.query(
          `insert into platform.units (tenant_id, product_id, location_id, plate) values ($1, $2, $3, $4)`,
          [SHOP.id, product.rows[0].id, place.rows[0].id, `${bike[0]}${run.slice(0, 4)}-${n}`.toUpperCase()],
        );
      await c.query(
        `insert into platform.product_pricing
           (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period)
         values ($1, $2, 'vehicle', 'THB', 'per_period', 30000, 'day')`,
        [product.rows[0].id, SHOP.id],
      );
    }
    await c.query(
      `insert into platform.pricing_settings (tenant_id, currency, coupons_enabled) values ($1, 'THB', true)
       on conflict (tenant_id) do update set coupons_enabled = true`,
      [SHOP.id],
    );
    await c.query(
      `insert into platform.coupons (tenant_id, currency, code, kind, amount, min_spend, channels)
       values ($1, 'THB', $2, 'fixed', 20000, 150000, '{staff}')`,
      [SHOP.id, COUPON],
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

/** Signed in once; later tests take the session along. */
async function signIn(page: Page) {
  await ownClientAddress(page.context());
  if (cookies.length > 0) return page.context().addCookies(cookies);
  await page.goto("/login");
  await addPasswordUser({ email: EMAIL, password: PASSWORD, name: "Cam Staff" });
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "You're not in a shop yet" })).toBeVisible();
  [{ id: userId }] = await rows<{ id: string }>(`select id from better_auth."user" where email = $1`, [EMAIL]);
  await rows("insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, 'owner')", [
    SHOP.id,
    userId,
  ]);
  cookies = await page.context().cookies();
}

const dayFromNow = (days: number) =>
  new Date(Date.now() + 7 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

/** Click for `first` days and NMAX for `second`, reserved on New order; its page. */
async function reserve(page: Page, first: number, second: number, coupon = false) {
  await page.goto(`/${SHOP.slug}/new-order`);
  await page.getByRole("button", { name: "Add a new customer" }).click();
  await page.getByLabel("Name", { exact: true }).fill(`Rider ${randomUUID().slice(0, 5)}`);
  await page
    .getByLabel("Phone", { exact: true })
    .fill(`+66 81${String(randomInt(10_000_000)).padStart(7, "0")}`);
  await page.getByRole("button", { name: "Save customer" }).click();
  await expect(page.getByTestId("new-customer")).toBeVisible();
  for (const bike of [CLICK, PCX]) {
    await page.getByLabel("Search to add products").fill(bike);
    await page
      .getByRole("list", { name: "Products to add" })
      .getByRole("button", { name: new RegExp(bike) })
      .click();
  }
  for (const [i, days] of [first, second].entries()) {
    await page.getByLabel("Pickup: Date").nth(i).fill(dayFromNow(3));
    await page.getByLabel("Pickup: Time").nth(i).selectOption("10:00");
    await page.getByLabel("Return: Date").nth(i).fill(dayFromNow(3 + days));
    await page.getByLabel("Return: Time").nth(i).selectOption("10:00");
  }
  if (coupon) {
    await page.getByLabel("Coupon code").fill(COUPON);
    await expect(page.getByText("Coupon applied:")).toBeVisible();
  }
  await expect(page.getByTestId("new-total")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Reserve" }).click();
  await expect(page).toHaveURL(new RegExp(`/${SHOP.slug}/orders/[0-9a-f-]{36}$`));
  await expect(page.getByTestId("order-status")).toHaveText("Reserved");
  return page.url().split("/").at(-1)!;
}

/** A payment taken elsewhere: record_payment(), as this shop's owner. */
const paid = (orderId: string, baht: number) =>
  withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: "authenticated" }),
    ]);
    await c.query("set local role authenticated");
    const { rows: answered } = await c.query<{ a: { ok: boolean } }>(
      "select platform.record_payment($1, $2::jsonb) a",
      [
        SHOP.id,
        JSON.stringify({ order_id: orderId, amount: thb(baht), method: "cash", kind: "payment", idempotency_key: randomUUID() }),
      ],
    );
    if (!answered[0].a.ok) throw new Error(JSON.stringify(answered[0].a));
    await c.query("commit");
  });

/** The rentals' states and the order's total, as stored. */
const stored = async (orderId: string) => {
  const [r] = await rows<{ states: string[]; total: number; events: number }>(
    `select (select array_agg(status order by position) from platform.rentals where order_id = $1) states,
            (select sum(total)::int from platform.order_charges where order_id = $1 and status = 'open') total,
            (select count(*)::int from platform.audit_events where tenant_id = $2) events`,
    [orderId, SHOP.id],
  );
  return r;
};

const sheet = (page: Page) => page.getByRole("dialog");
const confirm = (page: Page) => sheet(page).getByTestId("cancel-rental-confirm");
/** The X of each bike that has one. */
const crosses = (page: Page) => page.locator('[data-testid^="line-remove-"]');
/** The X of the second bike, pressed; the window's figures not waited for. */
const open = (page: Page) => crosses(page).last().click();

/** The open dialog in both widths and languages, nothing wider than the screen. */
async function look(page: Page, orderId: string, name: string) {
  for (const locale of ["en", "th"]) {
    await page.context().addCookies([{ name: "mw_locale", value: locale, url: page.url() }]);
    await page.goto(`/${SHOP.slug}/orders/${orderId}`);
    await open(page);
    await expect(confirm(page)).toBeEnabled();
    for (const size of [DESKTOP, PHONE]) {
      await page.setViewportSize(size);
      const wide = await sheet(page).evaluate((d) => ({
        page: document.documentElement.scrollWidth - window.innerWidth,
        dialog: d.scrollWidth - d.clientWidth,
      }));
      expect(wide.page, `${name} ${locale} ${size.width}`).toBeLessThanOrEqual(0);
      expect(wide.dialog, `${name} ${locale} ${size.width}`).toBeLessThanOrEqual(0);
      if (!SHOTS) continue;
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${SHOTS}/${name}-${locale}-${size.width}.png` });
    }
  }
  await page.context().addCookies([{ name: "mw_locale", value: "en", url: page.url() }]);
  await page.goto(`/${SHOP.slug}/orders/${orderId}`);
}
/** Confirmed: the dialog closes and the order is stored with this total. */
async function canceled(page: Page, orderId: string, baht: number) {
  await confirm(page).click();
  await expect(sheet(page)).toBeHidden();
  await expect(page.getByTestId("refusal")).toHaveCount(0);
  expect(await stored(orderId)).toMatchObject({ states: ["booked", "canceled"], total: thb(baht) });
}

test("nothing else changes: ฿1,800 becomes ฿900, shown before it is stored", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const orderId = await reserve(page, 3, 3);
  await paid(orderId, 100);
  await look(page, orderId, "example-1");
  const was = await stored(orderId);
  await open(page);
  await expect(sheet(page).getByTestId("cancel-before")).toContainText("1,800.00");
  await expect(sheet(page).getByTestId("cancel-total")).toContainText("900.00");
  await expect(sheet(page).getByTestId("cancel-owed")).toContainText("800.00 is still owed");
  await expect(sheet(page).getByTestId("cancel-changed")).toHaveCount(0);
  // Shown, and nothing stored; Back leaves it so.
  await sheet(page).getByRole("button", { name: "Back" }).click();
  expect(await stored(orderId)).toEqual(was);
  await open(page);
  await canceled(page, orderId, 900);
});

test("a coupon that comes off: ฿1,600 becomes ฿900, the bike that stays ฿800 to ฿900", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const orderId = await reserve(page, 3, 3, true);
  await look(page, orderId, "example-2a");
  await open(page);
  const changed = sheet(page).getByTestId("cancel-changed");
  await expect(changed).toContainText(CLICK);
  await expect(changed).toContainText(/800\.00 → .*900\.00/);
  await expect(changed).toContainText("The coupon no longer applies.");
  await expect(sheet(page).getByTestId("cancel-coupon-off")).toBeVisible();
  await canceled(page, orderId, 900);
});

test("a price that changed since the booking: the bike that stays keeps its booked price", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const orderId = await reserve(page, 10, 1);
  await paid(orderId, 100);
  await setPrice(350);
  try {
    await look(page, orderId, "example-2b");
    await open(page);
    await expect(sheet(page).getByTestId("cancel-before")).toContainText("3,300.00");
    await expect(sheet(page).getByTestId("cancel-total")).toContainText("3,000.00");
    await expect(sheet(page).getByTestId("cancel-dearer")).toHaveCount(0);
    await expect(sheet(page).getByTestId("cancel-changed")).toHaveCount(0);
    await canceled(page, orderId, 3000);
  } finally {
    await setPrice(300);
  }
});

test("a payment lands while the dialog is open: refused, the new figures shown, then ฿100 stays as credit", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  const orderId = await reserve(page, 3, 3, true);
  await open(page);
  await expect(sheet(page).getByTestId("cancel-owed")).toContainText("900.00 is still owed");
  await paid(orderId, 1000);
  await confirm(page).click();
  await expect(sheet(page).getByTestId("refusal")).toHaveAttribute("data-reason", "total_changed");
  await expect(sheet(page).getByTestId("cancel-credit")).toContainText("100.00 will then be paid too much");
  expect((await stored(orderId)).states).toEqual(["booked", "booked"]);
  await look(page, orderId, "example-3");
  await open(page);
  await canceled(page, orderId, 900);
});

test("the answer is lost: pressed again, it says the rental is canceled already and stores nothing more", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  const orderId = await reserve(page, 3, 3);
  await paid(orderId, 100);
  await page.reload();
  await open(page);
  await expect(confirm(page)).toBeEnabled();
  let lost = false;
  await page.route("**/orders/**", async (route: Route) => {
    if (route.request().method() !== "POST" || lost) return route.fallback();
    lost = true;
    await route.fetch();
    await route.abort("failed");
  });
  await confirm(page).click();
  const refusal = sheet(page).getByTestId("refusal");
  await expect(refusal).toHaveAttribute("data-reason", "no_answer");
  const was = await stored(orderId);
  expect(was).toMatchObject({ states: ["booked", "canceled"], total: thb(900) });
  await confirm(page).click();
  await expect(refusal).toHaveAttribute("data-reason", "rental_canceled");
  await expect(refusal).toContainText("This rental is canceled already.");
  await expect(confirm(page)).toBeDisabled();
  expect(await stored(orderId)).toEqual(was);
  // The page behind it has read the order again: one bike is left, and the
  // only bike has no X (Cancel order does that).
  await sheet(page).getByRole("button", { name: "Back" }).click();
  await expect(crosses(page)).toHaveCount(0);
  expect(await stored(orderId)).toEqual(was);
});

test("the figures can't be worked out: Price again, and no Confirm until they are there; a bike with no price any more keeps its booked ฿900", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const orderId = await reserve(page, 3, 3);
  await paid(orderId, 100);
  await page.reload();
  const again = sheet(page).getByTestId("price-again");
  // The X hears that there is something to ask; the window's own figures get no answer.
  let asked = 0;
  await page.route("**/orders/**", (route) =>
    route.request().method() === "POST" && ++asked > 1 ? route.abort("failed") : route.fallback(),
  );
  await open(page);
  await expect(sheet(page).getByTestId("refusal")).toContainText("Nothing is removed.");
  await expect(confirm(page)).toBeDisabled();
  await page.unroute("**/orders/**");
  // The bike that stays has no price any more: it keeps the booked one.
  const [{ price }] = await rows<{ price: object }>(
    `delete from platform.product_pricing x using platform.products p
      where p.id = x.product_id and p.name = $1 returning to_jsonb(x) price`,
    [CLICK],
  );
  try {
    await again.click();
    await expect(sheet(page).getByTestId("cancel-total")).toContainText("900.00");
    await expect(sheet(page).getByTestId("refusal")).toHaveCount(0);
  } finally {
    await rows(
      "insert into platform.product_pricing select * from jsonb_populate_record(null::platform.product_pricing, $1::jsonb)",
      [JSON.stringify(price)],
    );
  }
  await canceled(page, orderId, 900);
});

/** The next press is stored, and its answer lost. */
async function answerLost(page: Page) {
  let lost = false;
  await page.route("**/orders/**", async (route: Route) => {
    if (route.request().method() !== "POST" || lost) return route.fallback();
    lost = true;
    await route.fetch();
    await route.abort("failed");
  });
}
const back = (page: Page) => sheet(page).getByRole("button", { name: "Back" }).click();

test("the answer is lost and the sheet closed: the page shows the rental canceled, and Take payment asks what is owed now", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  const orderId = await reserve(page, 3, 3);
  await paid(orderId, 100);
  await page.reload();
  await open(page);
  await expect(confirm(page)).toBeEnabled();
  await answerLost(page);
  await confirm(page).click();
  await expect(sheet(page).getByTestId("refusal")).toHaveAttribute("data-reason", "no_answer");
  expect(await stored(orderId)).toMatchObject({ states: ["booked", "canceled"], total: thb(900) });
  await back(page);
  await expect(crosses(page)).toHaveCount(0);
  await page.getByRole("button", { name: "Take payment", exact: true }).first().click();
  await expect(sheet(page).getByLabel("Amount")).toHaveValue(/^800(\.00)?$/);
});

test("Change dates, the answer lost and the sheet closed: the page shows the new price", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  const orderId = await reserve(page, 3, 3);
  await page.getByRole("button", { name: "Change dates", exact: true }).first().click();
  await sheet(page).getByLabel("Return: Date").first().fill(dayFromNow(7));
  const save = sheet(page).getByTestId("dates-confirm");
  await expect(save).toBeEnabled();
  await answerLost(page);
  await save.click();
  await expect(sheet(page).getByTestId("refusal")).toHaveAttribute("data-reason", "no_answer");
  const { total } = await stored(orderId);
  expect(total).toBeGreaterThan(thb(1800));
  await back(page);
  await page.getByRole("button", { name: "Take payment", exact: true }).first().click();
  await expect(sheet(page).getByLabel("Amount")).toHaveValue(new RegExp(`^${total / 100}(\\.00)?$`));
});
