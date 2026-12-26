// The payment link in a browser against the built app, at 375 and 1280 px:
// staff make it, the customer opens it without signing in, presses Pay, and
// the staff's window turns green; withdrawn, replaced, nothing to pay.
// The app runs with the pretend provider: its page has no address in the real
// world, so the press is stopped there and "paid" is written by the owner.
import { createHash, randomBytes } from "node:crypto";
import { expect as baseExpect, test, type Browser, type Page } from "@playwright/test";
import { makePeople, removePeople, type People, type Role } from "./cash-shop";
import { charge } from "./papers-shop";
import { SalesShop } from "./sales-shop";

const expect = baseExpect.configure({ timeout: 15_000 });
const WIDTHS = [375, 1280];
/** Set to a folder to keep pictures of the screens, to look at them. */
const SHOTS = process.env.PAYMENT_LINK_SHOTS;
const SECRET = process.env.E2E_BUILT_PAYMENTS_SECRET!;
let people: People | undefined;
let shop: SalesShop;

test.beforeAll(async ({ browser }, { project }) => {
  people = await makePeople(browser, project.use.baseURL!);
});
test.beforeEach(async () => {
  shop = await SalesShop.make(people!);
  await shop.run(
    `insert into platform_private.server_secrets (name, slot, secret_hash) values ('payments', 2, decode($1, 'hex'))
     on conflict (name, slot) do update set secret_hash = excluded.secret_hash`,
    [createHash("sha256").update(SECRET).digest("hex")],
  );
});
test.afterEach(async () => {
  await shop.run("delete from platform_private.server_secrets where name = 'payments' and slot = 2");
  await shop.remove();
});
test.afterAll(async () => {
  await removePeople(people);
});

const account = () =>
  shop.run("select platform_private.set_payment_account($1, 'pretend', $2, false)", [shop.id, `acct_${randomBytes(8).toString("hex")}`]);
async function anOrder(baht = 10_500) {
  const { id } = await shop.order("Anna Berg");
  await charge(shop, id, baht);
  return id;
}
async function openOrder(browser: Browser, orderId: string, width: number, role: Role = "staff", locale?: "th") {
  const { page } = await shop.open(browser, role, width);
  if (locale) await page.context().addCookies([{ name: "mw_locale", value: locale, url: page.url() }]);
  await page.goto(`/${shop.slug}/orders/${orderId}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  return page;
}
const box = (page: Page) => page.getByTestId("payment-link");
const customerSees = (page: Page) => page.getByTestId("pay-link");
const addressOf = async (orderId: string) => {
  const { rows } = await shop.run(
    "select secret from platform_private.payment_links where order_id = $1 order by made_at desc limit 1", [orderId]);
  return `/pay/link/${(rows[0] as { secret: string }).secret}`;
};
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${page.viewportSize()!.width}.png`, scale: "device" });
};
/** Nothing is wider than the screen, and everything to press is 44 px high. */
async function fits(page: Page, inside = box(page)) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  for (const button of await inside.getByRole("button").all())
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
}
/** Paid at the provider, as our server writes it: the money on the order, then the page. */
async function paid(orderId: string, pageId: string, baht: number) {
  await shop.run(
    `select platform_private.record_payment($1, jsonb_build_object('order_id', $2::uuid, 'amount', $3::bigint,
      'method', 'transfer', 'source', 'provider', 'received_at', now()), false)`, [shop.id, orderId, baht * 100]);
  await shop.run(
    "update platform_private.payment_pages set state = 'paid', paid_ref = 'pretend_paid', paid_heard_at = now() where id = $1", [pageId]);
}
/** The customer's own phone: signed in nowhere. */
async function phone(browser: Browser, path: string, base: string) {
  const context = await browser.newContext({ viewport: { width: 375, height: 740 }, locale: "en-US" });
  const page = await context.newPage();
  await page.goto(new URL(path, base).href);
  return page;
}

for (const width of WIDTHS)
  test(`${width}: made, opened again, pressed by the customer, paid`, async ({ browser, baseURL }) => {
    await account();
    const orderId = await anOrder();
    const page = await openOrder(browser, orderId, width);
    await page.getByRole("button", { name: "Payment link" }).click();
    await expect(box(page)).toContainText("10,500.00");
    await fits(page);
    await shot(page, "1-choose");
    await box(page).getByLabel("A percentage").check();
    await box(page).getByLabel("Percent of the order").fill("50");
    await expect(box(page)).toContainText("5,250.00");
    await shot(page, "2-percentage");
    await box(page).getByRole("radio", { name: "Another amount" }).check();
    await box(page).getByLabel("Amount (THB)").fill("10,501");
    await expect(box(page)).toContainText("Between 0 and");
    await expect(box(page).getByRole("button", { name: "Make the link" })).toBeDisabled();
    await box(page).getByLabel("Everything that is open").check();
    await box(page).getByRole("button", { name: "Make the link" }).click();
    await expect(box(page).getByRole("img", { name: "QR code of the payment link" })).toBeVisible();
    await expect(box(page)).toContainText(/Until .+, or until it is paid/);
    await fits(page);
    await shot(page, "3-link");
    const address = await addressOf(orderId);

    // Closed and opened again: the same link.
    await page.keyboard.press("Escape");
    await expect(box(page)).toHaveCount(0);
    await page.getByRole("button", { name: "Payment link" }).click();
    await expect(box(page).getByRole("img", { name: "QR code of the payment link" })).toBeVisible();
    expect(await addressOf(orderId)).toBe(address);

    // The customer, without signing in: name, amount, Pay. Opening opens no page.
    const customer = await phone(browser, address, baseURL!);
    await expect(customerSees(customer)).toContainText("10,500.00");
    const pages = async () =>
      (await shop.run("select id from platform_private.payment_pages where order_id = $1", [orderId])).rows as { id: string }[];
    expect(await pages()).toEqual([]);
    await expect(customer.locator("body")).not.toContainText("Anna");
    await fits(customer, customerSees(customer));
    await shot(customer, `4-customer-of-${width}`);
    await customer.route("https://pretend.invalid/**", (route) => route.fulfill({ contentType: "text/html", body: "the provider's page" }));
    await customer.getByRole("button", { name: "Pay" }).click();
    await customer.waitForURL("https://pretend.invalid/**");
    const opened = await pages();
    expect(opened).toHaveLength(1);

    await paid(orderId, opened[0].id, 10_500);
    await expect(box(page)).toHaveAttribute("data-face", "paid");
    await fits(page);
    await shot(page, "5-paid");
    // It stays until staff close it; then the order shows the money, and nothing is left to ask for.
    await box(page).getByRole("button", { name: "Done" }).click();
    await expect(page.getByRole("button", { name: "Payment link" })).toHaveCount(0);
    await customer.goto(new URL("/pay/link/back", baseURL!).href);
    await expect(customer.locator("main")).toContainText("Paid. Thank you.");
    await shot(customer, `6-customer-paid-of-${width}`);
    await customer.context().close();
  });

test("withdrawn, a new one ends the old one, and nothing to pay", async ({ browser, baseURL }) => {
  await account();
  const orderId = await anOrder();
  const page = await openOrder(browser, orderId, 375);
  await page.getByRole("button", { name: "Payment link" }).click();
  await box(page).getByRole("button", { name: "Make the link" }).click();
  await expect(box(page).getByRole("img", { name: "QR code of the payment link" })).toBeVisible();
  const first = await addressOf(orderId);
  await box(page).getByRole("button", { name: "Another amount" }).click();
  await expect(box(page)).toContainText("The link you sent before stops working.");
  await box(page).getByRole("radio", { name: "Another amount" }).check();
  await box(page).getByLabel("Amount (THB)").fill("4,000");
  await box(page).getByRole("button", { name: "Make the link" }).click();
  await expect(box(page).getByRole("img", { name: "QR code of the payment link" })).toBeVisible();
  const second = await addressOf(orderId);
  expect(second).not.toBe(first);
  const customer = await phone(browser, first, baseURL!);
  await expect(customerSees(customer)).toContainText("Ask the shop for a new link.");
  await expect(customer.getByRole("button")).toHaveCount(0);
  await shot(customer, "7-customer-over");

  await box(page).getByRole("button", { name: "Withdraw" }).click();
  await expect(box(page)).toContainText("can't pay with this link any more");
  await shot(page, "8-withdraw");
  await box(page).getByRole("button", { name: "Withdraw" }).click();
  await expect(box(page)).toContainText("This link has ended.");
  await customer.goto(new URL(second, baseURL!).href);
  await expect(customerSees(customer)).toContainText("Ask the shop for a new link.");

  await box(page).getByRole("button", { name: "New link" }).click();
  await box(page).getByRole("button", { name: "Make the link" }).click();
  await expect(box(page).getByRole("img", { name: "QR code of the payment link" })).toBeVisible();
  await shop.run("select platform.cancel_order($1, $2)", [shop.id, orderId]).catch(() => undefined);
  await shop.run("update platform.orders set status = 'canceled' where id = $1 and status <> 'canceled'", [orderId]);
  await customer.goto(new URL(await addressOf(orderId), baseURL!).href);
  await expect(customerSees(customer)).toContainText("Nothing to pay.");
  await shot(customer, "9-customer-nothing");
  await customer.context().close();
});

test("more added while the customer pays: a part arrived, and the rest is asked; pressed too often: in a minute", async ({ browser, baseURL }) => {
  await account();
  const orderId = await anOrder(5_000);
  const page = await openOrder(browser, orderId, 375);
  await page.getByRole("button", { name: "Payment link" }).click();
  await box(page).getByRole("button", { name: "Make the link" }).click();
  await expect(box(page).getByRole("img", { name: "QR code of the payment link" })).toBeVisible();
  const address = await addressOf(orderId);
  const customer = await phone(browser, address, baseURL!);
  await customer.route("https://pretend.invalid/**", (route) => route.fulfill({ contentType: "text/html", body: "the provider's page" }));
  await customer.getByRole("button", { name: "Pay" }).click();
  await customer.waitForURL("https://pretend.invalid/**");
  await charge(shop, orderId, 100);
  const { rows } = await shop.run("select id from platform_private.payment_pages where order_id = $1", [orderId]);
  await paid(orderId, (rows[0] as { id: string }).id, 5_000);
  await customer.goto(new URL("/pay/link/back", baseURL!).href);
  await expect(customerSees(customer)).toContainText("Your payment has arrived. This is still open:");
  await expect(customerSees(customer)).toContainText("100.00");
  await fits(customer, customerSees(customer));
  await shot(customer, "11-customer-part-paid");

  await shop.run(
    "select public.payment_link_look($1, $2, 'pay', repeat('a', 64)) from generate_series(1, 10)", [SECRET, address.split("/").at(-1)]);
  await customer.getByRole("button", { name: "Pay" }).click();
  await expect(customerSees(customer)).toContainText("Try again in a minute.");
  await fits(customer, customerSees(customer));
  await shot(customer, "12-customer-wait");
  await customer.context().close();
});

test("no payment account: nothing shows; Thai", async ({ browser }) => {
  const orderId = await anOrder();
  const page = await openOrder(browser, orderId, 375);
  await expect(page.getByRole("button", { name: "Take payment" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Payment link" })).toHaveCount(0);
  await account();
  const thai = await openOrder(browser, orderId, 375, "staff", "th");
  await thai.getByRole("button", { name: "ลิงก์ชำระเงิน" }).click();
  await expect(box(thai)).toContainText("ยอดค้างชำระทั้งหมด");
  await fits(thai);
  await shot(thai, "10-thai");
});
