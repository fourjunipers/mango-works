// The simpler order page (one-order-page.md, parts A and B), in a browser
// against the built app, on a phone (375) and a desktop (1280): Reserve
// without a window, a held order's sentence, and Cancel order with ฿750 of
// rental and ฿2,000 of deposit paid: refund, keep, decide later, and an
// answer lost between the cancel and the money. The shop is made here and
// taken away after.
import { randomInt, randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Locator, type Page } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { address, ownClientAddress } from "./steps";

const expect = baseExpect.configure({ timeout: 15_000 });

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), slug: `simple-${run}` };
const BIKE = `Honda Click ${run}`;
const EMAIL = address("simple");
const PASSWORD = `correct horse battery staple ${run}`;
const WIDTHS = [375, 1280];
/** Set to a folder to keep pictures. */
const SHOTS = process.env.ORDER_SHOTS;
/** Nobody signs in as them: a shop always keeps an owner while Ploy is staff. */
const OWNER = randomUUID();
let userId = "";
let cookies: Awaited<ReturnType<ReturnType<Page["context"]>["cookies"]>> = [];

const thb = (baht: number) => baht * 100;
const rows = <T extends object>(text: string, values: unknown[] = []) =>
  withLocalStackDb(async (c) => (await c.query<T>(text, values)).rows);
const role = (name: "owner" | "staff") =>
  rows("update platform.memberships set role = $3 where tenant_id = $1 and user_id = $2", [SHOP.id, userId, name]);
const price = (baht: number) =>
  rows("update platform.product_pricing set price_amount = $2 where tenant_id = $1", [SHOP.id, thb(baht)]);

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query(
      `insert into platform.tenants (id, name, slug, country, currency, locale)
       values ($1, 'Demo Scooters', $2, 'TH', 'THB', 'th-TH')`,
      [SHOP.id, SHOP.slug],
    );
    const place = await c.query<{ id: string }>(
      `insert into platform.locations (tenant_id, name, is_default, timezone)
       values ($1, 'Sukhumvit 22', true, 'Asia/Bangkok') returning id`,
      [SHOP.id],
    );
    const product = await c.query<{ id: string }>(
      `insert into platform.products (tenant_id, name, type, vehicle_type)
       values ($1, $2, 'vehicle', 'motorbike') returning id`,
      [SHOP.id, BIKE],
    );
    for (let n = 1; n <= 12; n++)
      await c.query(
        `insert into platform.units (tenant_id, product_id, location_id, plate) values ($1, $2, $3, $4)`,
        [SHOP.id, product.rows[0].id, place.rows[0].id, `S${run.slice(0, 4)}-${n}`.toUpperCase()],
      );
    await c.query(
      `insert into platform.product_pricing
         (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period)
       values ($1, $2, 'vehicle', 'THB', 'per_period', 25000, 'day')`,
      [product.rows[0].id, SHOP.id],
    );
    await c.query("insert into platform.users (id) values ($1)", [OWNER]);
    await c.query("insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, 'owner')", [
      SHOP.id,
      OWNER,
    ]);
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
    for (const table of ["session", "account"])
      await c.query(`delete from better_auth.${table} where "userId" = any($1::uuid[])`, [users]);
    for (const table of ['better_auth."user"', "public.profiles", "platform.users"])
      await c.query(`delete from ${table} where id = any($1::uuid[])`, [[...users, OWNER]]);
    await c.query("commit");
  });
});

test.beforeEach(async ({ page }) => {
  test.setTimeout(150_000);
  await ownClientAddress(page.context());
  if (cookies.length > 0) return page.context().addCookies(cookies);
  await page.goto("/login");
  await addPasswordUser({ email: EMAIL, password: PASSWORD, name: "Ploy" });
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "You're not in a shop yet" })).toBeVisible();
  [{ id: userId }] = await rows<{ id: string }>(`select id from better_auth."user" where email = $1`, [EMAIL]);
  await rows("insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, 'owner')", [SHOP.id, userId]);
  cookies = await page.context().cookies();
});

const button = (page: Page | Locator, name: string | RegExp) =>
  page.getByRole("button", typeof name === "string" ? { name, exact: true } : { name });
const sheet = (page: Page) => page.getByRole("dialog");
const dayFromNow = (days: number) =>
  new Date(Date.now() + 7 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

/** Three days of the bike on New order, ฿750; `press` says what it becomes. */
async function make(page: Page, press: string | RegExp) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/${SHOP.slug}/new-order`);
  await button(page, "Add a new customer").click();
  await page.getByLabel("Name", { exact: true }).fill("Anna Berg");
  await page.getByLabel("Phone", { exact: true }).fill(`+66 81${String(randomInt(10_000_000)).padStart(7, "0")}`);
  await button(page, "Save customer").click();
  await expect(page.getByTestId("new-customer")).toBeVisible();
  await page.getByLabel("Search to add products").fill(BIKE);
  await page.getByRole("list", { name: "Products to add" }).getByRole("button", { name: new RegExp(BIKE) }).click();
  await page.getByLabel("Pickup: Date").first().fill(dayFromNow(3));
  await page.getByLabel("Pickup: Time").first().selectOption("10:00");
  await page.getByLabel("Return: Date").first().fill(dayFromNow(6));
  await page.getByLabel("Return: Time").first().selectOption("10:00");
  await expect(page.getByTestId("new-total")).toBeVisible({ timeout: 20_000 });
  await button(page, press).click();
  await expect(page).toHaveURL(new RegExp(`/${SHOP.slug}/orders/[0-9a-f-]{36}$`));
  return page.url().split("/").at(-1)!;
}

/** A ledger call as this shop's member, as another screen would send it. */
const ledger = (fn: "record_payment" | "record_deposit", order: string, kind: string, baht: number) =>
  withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: "authenticated" }),
    ]);
    await c.query("set local role authenticated");
    const { rows: answered } = await c.query<{ a: { ok: boolean } }>(`select platform.${fn}($1, $2::jsonb) a`, [
      SHOP.id,
      JSON.stringify({ order_id: order, amount: thb(baht), method: "cash", kind, idempotency_key: randomUUID() }),
    ]);
    if (!answered[0].a.ok) throw new Error(JSON.stringify(answered[0].a));
    await c.query("commit");
  });

/** Reserved, with ฿750 of rental and, if asked, ฿2,000 of deposit paid. */
async function paidOrder(page: Page, deposit: boolean) {
  const order = await make(page, "Reserve");
  await expect(page.getByTestId("order-status")).toHaveText("Reserved");
  await ledger("record_payment", order, "payment", 750);
  if (deposit) await ledger("record_deposit", order, "deposit_in", 2000);
  return order;
}
async function openCancel(page: Page) {
  await button(page, /^(More actions|การทำงานอื่น)$/).click();
  await page.getByRole("menuitem", { name: /^(Cancel order|ยกเลิกออเดอร์)$/ }).click();
  await expect(sheet(page)).toBeVisible();
}
const books = async (order: string) =>
  (
    await rows<{ kind: string; amount: number }>(
      `select kind, amount::int amount from platform.payments where order_id = $1
        and kind not in ('payment', 'deposit_in') order by received_at, id`,
      [order],
    )
  ).map((p) => [p.kind, p.amount]);
const status = async (order: string) =>
  (await rows<{ status: string }>("select status from platform.orders where id = $1", [order]))[0].status;

/** Nothing wider than the screen; a picture of it when asked. */
async function look(page: Page, name: string) {
  const wide = await page.evaluate(() => {
    const open = document.querySelector("dialog[open]");
    return [
      document.documentElement.scrollWidth - window.innerWidth,
      open ? open.scrollWidth - open.clientWidth : 0,
    ];
  });
  expect(Math.max(...wide), name).toBeLessThanOrEqual(0);
  if (!SHOTS) return;
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/${name}-${page.viewportSize()!.width}.png` });
}

test("Reserve: at once at the price shown; one line and the new price when it changed", async ({ page }) => {
  const same = await make(page, "Save as draft");
  await expect(page.getByTestId("order-status")).toHaveText("Draft");
  await page.getByTestId("main-action").click();
  await expect(page.getByTestId("order-status")).toHaveText("Reserved");
  expect(await status(same)).toBe("booked");

  const dearer = await make(page, "Save as draft");
  await price(300);
  try {
    await page.getByTestId("main-action").click();
    await expect(sheet(page)).toContainText(/The price is now .*900\.00 \(was .*750\.00\)/);
    expect(await status(dearer)).toBe("draft");
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 812 });
      await look(page, "reserve-price-changed");
    }
    await button(page, /^Reserve for .*900\.00$/).click();
    await expect(page.getByTestId("order-status")).toHaveText("Reserved");
  } finally {
    await price(250);
  }
});

test("Reserve: the owner raised the deposit, the price is the same: the window names it and nothing is stored before", async ({ page }) => {
  const deposit = (baht: number | null) =>
    baht === null
      ? rows("delete from platform.pricing_settings where tenant_id = $1", [SHOP.id])
      : rows(
          `insert into platform.pricing_settings (tenant_id, currency, deposit_mode, deposit_amount) values ($1, 'THB', 'fixed_per_order', $2)
           on conflict (tenant_id) do update set deposit_mode = excluded.deposit_mode, deposit_amount = excluded.deposit_amount`,
          [SHOP.id, thb(baht)],
        );
  await deposit(2000);
  try {
    const order = await make(page, "Save as draft");
    await expect(page.getByTestId("order-status")).toHaveText("Draft");
    await deposit(3000);
    await page.getByTestId("main-action").click();
    await expect(sheet(page)).toContainText(/The deposit is now .*3,000\.00 \(was .*2,000\.00\)/);
    await expect(sheet(page)).not.toContainText("The price is now");
    expect(await status(order)).toBe("draft");
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 812 });
      await look(page, "reserve-deposit-changed");
    }
    await button(page, /^Reserve for .*750\.00$/).click();
    await expect(page.getByTestId("order-status")).toHaveText("Reserved");
  } finally {
    await deposit(null);
  }
});

test("a held order says until when and what comes after", async ({ page }) => {
  const order = await make(page, /^Hold until/);
  await expect(page.getByTestId("held-until")).toContainText("this becomes a draft.");
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 812 });
    await look(page, "held");
  }
  await expect(page.getByTestId("deposit-pencil")).toBeVisible();
  await rows("update platform.orders set channel = 'booking_page' where id = $1", [order]);
  await page.reload();
  await expect(page.getByTestId("held-until")).toContainText("this order is canceled.");
  // Not paid yet: its deposit is the customer's to pay as the page showed it.
  await expect(page.getByTestId("deposit-sum")).toBeVisible();
  await expect(page.getByTestId("deposit-pencil")).toHaveCount(0);
  await expect(page.getByTestId("order-code")).toBeVisible();
});

for (const width of WIDTHS)
  test(`${width} px: refund is chosen; the refund's window and then the deposit's open by themselves`, async ({ page }) => {
    const order = await paidOrder(page, true);
    await page.setViewportSize({ width, height: 812 });
    for (const locale of ["th", "en"]) {
      await page.context().addCookies([{ name: "mw_locale", value: locale, url: page.url() }]);
      await page.reload();
      await openCancel(page);
      await look(page, `cancel-${locale}`);
    }
    await expect(sheet(page)).toContainText("750.00 is paid on this order:");
    await expect(sheet(page)).toContainText(/The deposit of .*2,000\.00 is still with the shop\./);
    await expect(sheet(page).getByRole("radio", { name: /^Refund/ })).toBeChecked();
    await sheet(page).getByLabel("Reason, if you want to give one").fill("Flight moved");
    await button(page, "Cancel order").click();

    await expect(sheet(page)).toContainText(/Paid too much: .*750\.00\./);
    expect(await status(order)).toBe("canceled");
    expect(await books(order)).toEqual([]);
    await expect(sheet(page).getByLabel("Amount")).toHaveValue(/^750(\.00)?$/);
    await look(page, "cancel-then-refund");
    await button(page, "Record refund").click();

    await expect(sheet(page)).toContainText(/2,000\.00 held since/);
    await expect(sheet(page).getByLabel("Amount")).toHaveValue(/^2,?000(\.00)?$/);
    await look(page, "cancel-then-deposit");
    await button(page, "Give back").click();
    await expect(sheet(page)).toBeHidden();
    await expect(page.getByTestId("canceled-deposit")).toHaveCount(0);
    await expect(page.getByTestId("paid-too-much")).toHaveCount(0);
    expect(await books(order)).toEqual([["refund", thb(750)], ["deposit_out", thb(2000)]]);
    await expect(page.getByTestId("cancel-note")).toHaveText("Reason: Flight moved");
    await expect(page.getByTestId("history")).toContainText('"Flight moved"');
    await look(page, "canceled-with-reason");
  });

test("Keep the money: kept, nothing paid too much is left, and no window follows", async ({ page }) => {
  const order = await paidOrder(page, false);
  await page.reload();
  await openCancel(page);
  await sheet(page).getByRole("radio", { name: /^Keep the money/ }).check();
  await button(page, "Cancel order").click();
  await expect(page.getByTestId("order-status")).toHaveText("Canceled");
  await expect.poll(() => books(order)).toEqual([["credit_write_off", thb(750)]]);
  await expect(page.getByTestId("paid-too-much")).toHaveCount(0);
  await expect(sheet(page)).toBeHidden();
  await expect(page.getByText("Money kept").first()).toBeVisible();
});

for (const reached of [false, true])
  test(`the money's answer is lost after the cancel (${reached ? "it was saved" : "it never arrived"}): the order tells the truth`, async ({
    page,
  }) => {
    const order = await paidOrder(page, true);
    await page.reload();
    await openCancel(page);
    await sheet(page).getByRole("radio", { name: /^Keep the money/ }).check();
    let posts = 0;
    await page.route("**/orders/**", async (route) => {
      if (route.request().method() !== "POST" || ++posts !== 2) return route.fallback();
      if (reached) await route.fetch();
      await route.abort("failed");
    });
    await button(page, "Cancel order").click();
    await expect(page.getByTestId("order-status")).toHaveText("Canceled");
    await expect(page.getByTestId("refusal")).toHaveAttribute("data-reason", "no_answer");
    // The deposit's window doesn't open over that: the order says it is there.
    await expect(page.getByTestId("canceled-deposit")).toContainText("2,000.00 is still with the shop");
    await expect(sheet(page)).toBeHidden();
    if (reached) {
      await expect(page.getByTestId("paid-too-much")).toHaveCount(0);
      expect(await books(order)).toEqual([["credit_write_off", thb(750)]]);
      return;
    }
    const tooMuch = page.getByTestId("paid-too-much");
    await expect(tooMuch).toContainText("750.00");
    await expect(tooMuch.getByRole("button", { name: "Refund" })).toBeVisible();
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 812 });
      await look(page, "canceled-paid-too-much");
    }
    await tooMuch.getByRole("button", { name: "Keep the money" }).click();
    await expect(sheet(page)).toContainText("Sales don't change.");
    await button(page, /^Keep .*750\.00$/).click();
    await expect(tooMuch).toHaveCount(0);
    expect(await books(order)).toEqual([["credit_write_off", thb(750)]]);
  });

test("a payment came in meanwhile: Keep the money keeps nothing, and says the new amount", async ({ page }) => {
  const order = await paidOrder(page, false);
  await page.reload();
  await openCancel(page);
  await button(page, "Cancel order").click();
  await button(sheet(page), "Back").click();
  await page.getByTestId("paid-too-much").getByRole("button", { name: "Keep the money" }).click();
  await rows(
    `insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, received_at)
     values ($1, $2, 'payment', 'cash', $3, 'THB', 'system', now())`,
    [SHOP.id, order, thb(100)],
  );
  await button(page, /^Keep .*750\.00$/).click();
  await expect(page.getByTestId("refusal")).toHaveAttribute("data-reason", "keep_changed");
  await expect(page.getByTestId("refusal")).toContainText("850.00");
  await expect(page.getByTestId("paid-too-much")).toContainText("850.00");
  expect(await books(order)).toEqual([]);
});

test("staff who may do neither: Ask a manager; it stays on the order as Paid too much", async ({ page }) => {
  const order = await paidOrder(page, false);
  await role("staff");
  try {
    await page.reload();
    await openCancel(page);
    await expect(sheet(page).getByRole("radio")).toHaveCount(0);
    await expect(sheet(page)).toContainText("Ask a manager to refund it.");
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 812 });
      await look(page, "cancel-staff");
    }
    await button(page, "Cancel order").click();
    await expect(page.getByTestId("order-status")).toHaveText("Canceled");
    const tooMuch = page.getByTestId("paid-too-much");
    await expect(tooMuch).toContainText("Ask a manager to refund it.");
    await expect(tooMuch.getByRole("button")).toHaveCount(0);
    expect(await books(order)).toEqual([]);
  } finally {
    await role("owner");
  }
});
