// The online payments on an order, in a browser against the built app, at
// 375 and 1280 px: still checking, "Check now", waiting, held, paid; a red
// line settled with a note; what staff don't see; an answer that never came.
// The app runs with the pretend provider. The rows are written through the
// database's own doors, or as the stack's owner.
import { createHash, randomBytes } from "node:crypto";
import { expect as baseExpect, test, type Browser, type Page } from "@playwright/test";
import { makePeople, removePeople, thb, type People, type Role } from "./cash-shop";
import { charge } from "./papers-shop";
import { SalesShop } from "./sales-shop";

const expect = baseExpect.configure({ timeout: 15_000 });
const WIDTHS = [375, 1280];
/** Set to a folder to keep pictures of the screens, to look at them. */
const SHOTS = process.env.ORDER_PAYMENTS_SHOTS;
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
  await shop.run("select platform_private.set_payment_account($1, 'pretend', $2, false)", [
    shop.id,
    `acct_${randomBytes(8).toString("hex")}`,
  ]);
});
test.afterEach(async () => {
  await shop.run("delete from platform_private.server_secrets where name = 'payments' and slot = 2");
  await shop.remove();
});
test.afterAll(async () => {
  await removePeople(people);
});

/** An order over 10,500.00, and our row of a page for all of it, whose answer was lost. */
async function orderWithPage() {
  const { id: orderId } = await shop.order("Anna Berg");
  await charge(shop, orderId, 10_500);
  const { rows } = await shop.run("select public.open_payment_page($1, $2, $3, $4::jsonb) as a", [
    SECRET,
    shop.id,
    orderId,
    JSON.stringify({
      kind: "payment",
      part: "open",
      sent: {
        methods: ["card"],
        title: "Booking K7Q4AB",
        return_to: "https://shop.example/done",
        back_to: "https://shop.example/back",
        locale: "en",
      },
    }),
  ]);
  const answer = (rows[0] as { a: { ok: boolean; step: string; page: { page_id: string } } }).a;
  expect(answer).toMatchObject({ ok: true, step: "new" });
  return { orderId, pageId: answer.page.page_id };
}

async function openOrder(browser: Browser, role: Role, orderId: string, width = 1280, locale?: "th") {
  const { page } = await shop.open(browser, role, width);
  if (locale) await page.context().addCookies([{ name: "mw_locale", value: locale, url: page.url() }]);
  await page.goto(`/${shop.slug}/orders/${orderId}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  return page;
}
const box = (page: Page) => page.getByTestId("order-payments");
const setState = (pageId: string, state: string, kind = "payment") =>
  shop.run(
    `update platform_private.payment_pages set state = $2, kind = $3, asked_at = coalesce(asked_at, now()),
       provider_ref = coalesce(provider_ref, id::text) where id = $1`,
    [pageId, state, kind],
  );
const redLine = async (orderId: string, pageId: string, what: string, baht: number) => {
  const { rows } = await shop.run(
    `insert into platform.payment_red_lines (tenant_id, order_id, page_id, what, ref, amount, currency)
     values ($1, $2, $3, $4, $5, $6, 'THB') returning id`,
    [shop.id, orderId, pageId, what, randomBytes(6).toString("hex"), thb(baht)],
  );
  return (rows[0] as { id: string }).id;
};
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${page.viewportSize()!.width}.png` });
};
/** Nothing is wider than the screen, and everything to press is 44 px high. */
async function fits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
  for (const button of await box(page).getByRole("button").all())
    expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
}

for (const width of WIDTHS) {
  test(`${width}: still checking, Check now, waiting, held, paid`, async ({ browser }) => {
    const { orderId, pageId } = await orderWithPage();
    const page = await openOrder(browser, "staff", orderId, width);
    await expect(box(page)).toContainText("Still checking");
    await expect(box(page)).toContainText("Please don't take it again.");
    await expect(box(page)).toContainText("10,500.00");
    await fits(page);
    await shot(page, "checking");

    // The lost page is opened again under its key, by the app itself.
    await box(page).getByRole("button", { name: "Check now" }).click();
    await expect(box(page)).toContainText("Waiting for the customer");
    await expect(box(page)).toContainText(/open until \d\d:\d\d/);
    await expect(box(page).getByRole("status")).toHaveText("Checked");
    await shot(page, "waiting");

    await setState(pageId, "held", "hold");
    await page.reload();
    await expect(box(page)).toContainText("Hold on the card");
    await expect(box(page)).toContainText("Held");
    await expect(box(page)).not.toContainText("10,500.00");
    await setState(pageId, "paid");
    await page.reload();
    await expect(box(page).locator("[data-stands=paid]")).toContainText("Paid");
    // How much arrived is the order's to say, not the page's.
    await expect(box(page)).not.toContainText("10,500.00");
    await expect(box(page)).not.toContainText("Please don't take it again.");
    await fits(page);
    await shot(page, "paid");
  });

  test(`${width}: red lines, settled by the owner with a note`, async ({ browser }) => {
    const { orderId, pageId } = await orderWithPage();
    await setState(pageId, "paid");
    const twice = await redLine(orderId, pageId, "paid_twice", 10_500);
    await redLine(orderId, pageId, "refund_failed", 300);
    const page = await openOrder(browser, "owner", orderId, width);
    const lines = page.getByTestId("payment-red-lines").getByRole("listitem");
    await expect(lines).toHaveCount(2);
    const line = lines.filter({ hasText: "The customer paid twice." });
    await expect(line).toContainText("10,500.00");
    await fits(page);
    await line.getByRole("button", { name: "Settled" }).click();
    await line.getByLabel("Note: what was done").fill("Paid back in cash");
    await fits(page);
    await shot(page, "settle");
    await line.getByRole("button", { name: "Save" }).click();
    await expect(lines).toHaveCount(1);
    await expect(lines).toContainText("A refund failed.");
    const { rows } = await shop.run("select note, settled_by from platform.payment_red_lines where id = $1", [twice]);
    expect(rows).toEqual([{ note: "Paid back in cash", settled_by: people!.owner.id }]);
  });
}

test("Thai, on a phone", async ({ browser }) => {
  const { orderId, pageId } = await orderWithPage();
  await redLine(orderId, pageId, "heard_too_late", 1_050);
  await redLine(orderId, pageId, "not_understood", 10_500);
  const page = await openOrder(browser, "owner", orderId, 375, "th");
  await expect(box(page)).toContainText("กำลังตรวจสอบ");
  await expect(box(page).getByRole("button", { name: "จัดการแล้ว" })).toHaveCount(2);
  await expect(box(page)).toContainText("อ่านคำตอบจากผู้ให้บริการชำระเงินไม่ได้");
  await fits(page);
  await shot(page, "thai");
});

for (const width of WIDTHS)
  test(`${width}: staff see the payment, not the red lines: 'Ask a manager'`, async ({ browser }) => {
    const { orderId, pageId } = await orderWithPage();
    const line = await redLine(orderId, pageId, "paid_twice", 10_500);
    const page = await openOrder(browser, "staff", orderId, width);
    await expect(box(page)).toContainText("Still checking");
    await expect(box(page)).toContainText("Ask a manager.");
    await expect(page.getByTestId("payment-red-lines")).toHaveCount(0);
    await fits(page);
    await shot(page, "staff");
    await shop.run("update platform.payment_red_lines set settled_at = now(), settled_by = $2 where id = $1", [
      line,
      people!.owner.id,
    ]);
    await page.reload();
    await expect(box(page)).toContainText("Still checking");
    await expect(box(page)).not.toContainText("Ask a manager.");
  });

test("no answer: it says so, and not to take the money again", async ({ browser }) => {
  const { orderId } = await orderWithPage();
  const page = await openOrder(browser, "staff", orderId);
  await page.route("**/orders/**", (route) => (route.request().method() === "POST" ? route.abort() : route.continue()));
  await box(page).getByRole("button", { name: "Check now" }).click();
  await expect(box(page).getByRole("alert")).toContainText("Please don't take the money again.");
  await expect(box(page)).toContainText("Still checking");
});

test("an order without a payment page shows nothing of it", async ({ browser }) => {
  const { id } = await shop.order("Ben Carter");
  await charge(shop, id, 500);
  const page = await openOrder(browser, "owner", id);
  await expect(box(page)).toHaveCount(0);
});

test("the addresses: a stranger's message is 404, the timer's work needs its password", async ({ request }) => {
  const message = await request.post("/api/payments/messages/pretend/acct_unknown", { data: { about: "x" } });
  expect(message.status()).toBe(404);
  expect((await request.post("/api/payments/messages/nobody/acct_unknown", { data: {} })).status()).toBe(404);
  expect((await request.post("/api/payments/work")).status()).toBe(401);
});
