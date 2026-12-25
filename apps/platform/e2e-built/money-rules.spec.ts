// What the screens offer and say about an order's money (20270101003660), at
// 375 and 1280 px, on the app built with the switch on against the local new
// stack: an archived order, a draft, a hold that has run out, and the
// Dashboard's canceled orders that still hold money.
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { localeCookie } from "../i18n/config";
import en from "../messages/en.json" with { type: "json" };
import th from "../messages/th.json" with { type: "json" };
import { makePeople, removePeople, type People } from "./cash-shop";
import { SalesShop } from "./sales-shop";

const expect = baseExpect.configure({ timeout: 15_000 });

let people: People | undefined;
let shop: SalesShop;
test.beforeAll(async ({ browser }, { project }) => {
  people = await makePeople(browser, project.use.baseURL!);
});
test.afterAll(async () => {
  await removePeople(people);
});
test.beforeEach(async () => {
  shop = await SalesShop.make(people!);
});
test.afterEach(async () => {
  await shop?.remove();
});

const main = (page: Page) => page.getByRole("main");
const words = en.OrderActions;
const noSideways = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

async function openOrder(page: Page, id: string) {
  await page.goto(`/${shop.slug}/orders/${id}`);
  await expect(main(page).getByRole("heading", { level: 1 })).toBeVisible();
}
/** What the order's menu offers; it is closed again. */
async function menu(page: Page) {
  await page.getByRole("button", { name: en.OrderPage.header.more, exact: true }).click();
  const items = page.getByRole("menuitem");
  await expect(items.first()).toBeVisible();
  const texts = await items.allTextContents();
  await page.keyboard.press("Escape");
  return texts.join(" | ");
}
async function takePayment(page: Page) {
  await page.getByRole("button", { name: en.OrderPage.header.more, exact: true }).click();
  await page.getByRole("menuitem", { name: en.OrderPage.more.take_payment }).click();
  await expect(page.getByLabel(words.money.amount, { exact: true })).toBeVisible();
}
const paid = async (order: string) =>
  Number((await shop.run("select count(*) as n from platform.payments where order_id = $1", [order])).rows[0].n);

for (const width of [375, 1280])
  test.describe(`${width} px`, () => {
    test("canceled orders that still hold money: on the owner's Dashboard, a tap opens the order; none when it is given back; never for staff", async ({
      browser,
    }) => {
      const order = await shop.order("Dao Deposit", "canceled");
      const deposit = await shop.row({ order: order.id, kind: "deposit_in", method: "cash", baht: 5000 });
      const { page, errors } = await shop.open(browser, "owner", width);
      await page.goto(`/${shop.slug}/dashboard`);
      const card = page.getByTestId("holding-card");
      await expect(card.getByRole("heading")).toHaveText(`${en.Reports.holding.title} · 1`);
      const link = card.getByRole("link");
      await expect(link).toHaveText(new RegExp(`#${order.number} · Dao Deposit\\s*฿5,000\\.00 deposit$`));
      expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
      await noSideways(page);
      await link.click();
      await page.waitForURL(`**/orders/${order.id}`);
      await shop.row({ order: order.id, kind: "deposit_out", method: "cash", baht: 5000, source: deposit });
      await page.goto(`/${shop.slug}/dashboard`);
      await expect(page.getByTestId("sales-card-amount")).toHaveCount(2);
      await expect(card).toHaveCount(0);
      expect(errors).toEqual([]);

      await shop.row({ order: order.id, kind: "deposit_in", method: "cash", baht: 100 });
      const staff = await shop.open(browser, "staff", width);
      await staff.page.goto(`/${shop.slug}/dashboard`);
      await expect(staff.page.getByTestId("cash-card")).toBeVisible();
      await staff.page.waitForLoadState("networkidle");
      await expect(staff.page.getByTestId("holding-card")).toHaveCount(0);
    });

    test("an archived order offers no refund, by the menu or the payments; a booked one does", async ({ browser }) => {
      const { page, errors } = await shop.open(browser, "owner", width);
      const refund = main(page).getByRole("button", { name: en.OrderPage.paidTooMuch.refund, exact: true });
      for (const status of ["booked", "archived"]) {
        const order = await shop.order("Ann Archive", status);
        await shop.row({ order: order.id, kind: "payment", method: "cash", baht: 900 });
        await openOrder(page, order.id);
        const offered = await menu(page);
        if (status === "booked") {
          await expect(refund).toBeVisible();
          expect(offered).toContain(en.OrderPage.more.refund);
        } else {
          await expect(refund).toHaveCount(0);
          expect(offered).not.toContain(en.OrderPage.more.refund);
          expect(offered).toContain(en.OrderPage.more.unarchive);
        }
      }
      expect(errors).toEqual([]);
    });

    test("Take payment says that a draft has no vehicle reserved, and still takes it; a booked order says nothing", async ({
      browser,
    }) => {
      const { page, errors } = await shop.open(browser, "staff", width);
      for (const status of ["draft", "booked"]) {
        const order = await shop.order("Dan Draft", status);
        await shop.charge(order.id, 500, 0);
        await openOrder(page, order.id);
        await takePayment(page);
        const notice = page.getByTestId("nothing-reserved");
        if (status === "draft") await expect(notice).toHaveText(words.money.nothingReserved);
        await page.getByLabel(words.money.amount, { exact: true }).fill("500");
        if (status === "booked") await expect(notice).toHaveCount(0);
        await noSideways(page);
        await page.getByRole("button", { name: words.money.record, exact: true }).click();
        await expect.poll(() => paid(order.id)).toBe(1);
      }
      expect(errors).toEqual([]);
    });

    test("a hold that ran out: the payment is not recorded and the words say what to do; money the server recorded there is flagged, in Thai too", async ({
      browser,
    }) => {
      const order = await shop.order("Hal Hold", "draft");
      await shop.run(
        "update platform.orders set status = 'new', hold_expires_at = now() + interval '1 hour' where id = $1",
        [order.id],
      );
      const { page, errors } = await shop.open(browser, "staff", width);
      await openOrder(page, order.id);
      await expect(page.getByTestId("money-after-hold")).toHaveCount(0);
      await takePayment(page);
      await page.getByLabel(words.money.amount, { exact: true }).fill("3000");
      await shop.run("update platform.orders set hold_expires_at = now() - interval '1 second' where id = $1", [order.id]);
      await page.getByRole("button", { name: words.money.record, exact: true }).click();
      await expect(page.getByText(words.refusal.hold_expired_money)).toBeVisible();
      expect(await paid(order.id)).toBe(0);

      await shop.run("update platform.orders set money_after_hold_at = now() where id = $1", [order.id]);
      await openOrder(page, order.id);
      await expect(page.getByTestId("money-after-hold")).toHaveText(words.hold.moneyAfter);
      await noSideways(page);
      await page.context().addCookies([{ name: localeCookie, value: "th", url: page.url() }]);
      await openOrder(page, order.id);
      await expect(page.getByTestId("money-after-hold")).toHaveText(th.OrderActions.hold.moneyAfter);
      await noSideways(page);
      expect(errors).toEqual([]);
    });
  });
