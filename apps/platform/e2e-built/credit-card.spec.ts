// "Credit card", the bank's terminal on the counter, at 375 and 1280 px, on
// the app built with the switch on against the local new stack: 3,600 taken
// on the terminal, 500 of it given back there, and where the two then stand.
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { localeCookie } from "../i18n/config";
import en from "../messages/en.json" with { type: "json" };
import th from "../messages/th.json" with { type: "json" };
import { makePeople, removePeople, thb, type People } from "./cash-shop";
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
const words = en.OrderActions.money;
const card = en.OrderPage.payments.method.terminal;
const thai = th.OrderPage.payments.method.terminal;

async function look(page: Page, name: string) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    "nothing runs off the side",
  ).toBeLessThanOrEqual(0);
  if (process.env.MW_SHOTS) await page.screenshot({ path: `${process.env.MW_SHOTS}/${name}.png`, fullPage: true });
}
async function openOrder(page: Page, id: string) {
  await page.goto(`/${shop.slug}/orders/${id}`);
  await expect(main(page).getByRole("heading", { level: 1 })).toBeVisible();
}
async function more(page: Page, item: string) {
  await page.getByRole("button", { name: en.OrderPage.header.more, exact: true }).click();
  await page.getByRole("menuitem", { name: item }).click();
}
const rows = async (order: string) =>
  (
    await shop.run(
      "select kind, method, amount::int as amount, refunds_payment_id is not null as named from platform.payments where order_id = $1 order by created_at, kind",
      [order],
    )
  ).rows;

for (const width of [375, 1280])
  test(`${width} px: 3,600 by Credit card, 500 given back on the terminal, and where it stands`, async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const order = await shop.order("Carla Card");
    await shop.charge(order.id, 3600, 0);
    const { page, errors } = await shop.open(browser, "owner", width);
    const dialog = page.getByRole("dialog");
    const way = (name: string) => dialog.getByText(name, { exact: true });

    // Taken.
    await openOrder(page, order.id);
    await more(page, en.OrderPage.more.take_payment);
    await expect(dialog.getByLabel(words.amount, { exact: true })).toHaveValue(/^3,?600/);
    await way(card).click();
    await look(page, `pay-${width}`);
    await dialog.getByRole("button", { name: words.record, exact: true }).click();
    await expect.poll(() => rows(order.id)).toEqual([
      { kind: "payment", method: "terminal", amount: thb(3600), named: false },
    ]);

    // The order costs 500 less: the refund window starts on the card.
    await shop.run(
      `insert into platform.order_charges (tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, deposit, rate_groups, snapshot)
       values ($1, $2, 'difference', 'THB', now(), now(), $3, 0, 0, '[]'::jsonb, '{}'::jsonb)`,
      [shop.id, order.id, -thb(500)],
    );
    await openOrder(page, order.id);
    await more(page, en.OrderPage.more.refund);
    await expect(dialog.getByTestId("refund-terminal-first")).toHaveText(words.terminalFirst);
    await expect(dialog.getByLabel(words.refundOf).locator("option:checked")).toContainText(card);
    await look(page, `refund-${width}`);
    // No payment named: the terminal can't be used. Cash can.
    const confirm = dialog.getByRole("button", { name: words.refundConfirm, exact: true });
    await dialog.getByLabel(words.refundOf).selectOption("");
    if (await dialog.getByTestId("refund-terminal-first").count()) await expect(confirm).toBeDisabled();
    await way(en.OrderPage.payments.method.cash).click();
    await expect(dialog.getByTestId("refund-terminal-first")).toHaveCount(0);
    await expect(confirm).toBeEnabled();
    await way(card).click();
    await expect(dialog.getByLabel(words.refundOf).locator("option:checked")).toContainText(card);
    await confirm.click();
    await expect.poll(() => rows(order.id)).toEqual([
      { kind: "payment", method: "terminal", amount: thb(3600), named: false },
      { kind: "refund", method: "terminal", amount: thb(500), named: true },
    ]);

    // The payments and History of the order.
    await openOrder(page, order.id);
    await expect(main(page)).toContainText(`3,600.00 · ${card}`);
    await expect(main(page)).toContainText(`500.00 · ${card}`);
    await look(page, `order-${width}`);

    // Not in the drawer: under the other takings.
    await page.goto(`/${shop.slug}/cash`);
    await expect(main(page)).toContainText(new RegExp(`${en.Cash.method.terminal}\\s*Received ฿3,600(\\.00)? · Refunded ฿500`));
    await look(page, `cash-${width}`);

    // Sales: its line, its filter, its file, and "Select dates".
    await page.goto(`/${shop.slug}/reports/sales?method=terminal`);
    await expect(page.getByTestId("sales-total-amount")).toHaveText("฿3,100.00");
    await expect(page.getByTestId("report-filtered")).toContainText(card);
    await expect(page.getByTestId("sales-row")).toHaveCount(2);
    await expect(page.getByText("Select dates", { exact: true })).toBeVisible();
    await look(page, `sales-${width}`);

    // In Thai.
    await page.context().addCookies([{ name: localeCookie, value: "th", url: new URL("/", page.url()).href }]);
    await page.reload();
    await expect(page.getByTestId("report-filtered")).toContainText(thai);
    await expect(page.getByText("เลือกวันที่", { exact: true })).toBeVisible();
    await look(page, `sales-th-${width}`);
    await openOrder(page, order.id);
    await expect(main(page)).toContainText(`3,600.00 · ${thai}`);
    await look(page, `order-th-${width}`);
    expect(errors).toEqual([]);
  });

for (const width of [375, 1280])
  test(`${width} px: a credit of the cash payment is never noted by Credit card, and the way never changes by itself`, async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const order = await shop.order("Mia Mixed");
    // The rental, which the cash pays, and something more, which the card pays.
    await shop.charge(order.id, 3000, 0);
    await shop.charge(order.id, 600, 0);
    const { page, errors } = await shop.open(browser, "owner", width);
    const dialog = page.getByRole("dialog");
    const way = (name: string) => dialog.getByRole("radio", { name, exact: true });
    const cash = en.OrderPage.payments.method.cash;

    // 3,000 in cash, then 600 by Credit card.
    for (const [baht, name] of [[3000, cash], [600, card]] as const) {
      const before = (await rows(order.id)).length;
      await openOrder(page, order.id);
      await more(page, en.OrderPage.more.take_payment);
      await dialog.getByLabel(words.amount, { exact: true }).fill(String(baht));
      await way(name).check();
      await dialog.getByRole("button", { name: words.record, exact: true }).click();
      await expect.poll(async () => (await rows(order.id)).length).toBe(before + 1);
    }
    // The rental costs 500 less: a credit of the charge the cash paid.
    await shop.run(
      `insert into platform.order_charges (tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, deposit, rate_groups, snapshot)
       values ($1, $2, 'difference', 'THB', now(), now(), $3, 0, 0, '[]'::jsonb,
         jsonb_build_object('difference_of', (select jsonb_agg(c.id) from platform.order_charges c where c.order_id = $2 and c.total = $4)))`,
      [shop.id, order.id, -thb(500), thb(3000)],
    );
    await openOrder(page, order.id);
    await more(page, en.OrderPage.more.refund);
    await expect(way(card)).toBeChecked();
    const list = dialog.getByLabel(words.refundOf);
    await expect(list.locator("option:checked")).toHaveText(/^THB\s600\.00 left of THB\s600\.00 · Credit card/);
    await expect(list.locator("option", { hasText: "3,000" })).toHaveText(/^THB\s3,000\.00 left of THB\s3,000\.00 · Cash/);

    // The credit is the cash payment's: said, and nothing is switched.
    const confirm = dialog.getByRole("button", { name: words.refundConfirm, exact: true });
    await confirm.click();
    const notice = dialog.getByTestId("refund-not-by-card");
    await expect(notice).toHaveText(
      "What was paid too much belongs to a payment made in cash. Credit card can't be noted for it: give it back in cash or by transfer.",
    );
    await expect(way(card)).toBeChecked();
    await look(page, `mixed-${width}`);
    // The same, chosen from the list: the way stays, and it can't be sent.
    await list.selectOption({ index: await list.locator("option").evaluateAll((all) => all.findIndex((o) => /3,000/.test(o.textContent ?? ""))) });
    await expect(way(card)).toBeChecked();
    await expect(confirm).toBeDisabled();
    expect((await rows(order.id)).filter((r) => r.kind === "refund")).toEqual([]);

    // Staff choose transfer themselves, and give back a part: the page offers
    // a refund only while something is still paid too much.
    await dialog.getByLabel(words.amount, { exact: true }).fill("200");
    await way(en.OrderPage.payments.method.transfer).check();
    await expect(notice).toHaveCount(0);
    await confirm.click();
    await expect
      .poll(async () => (await rows(order.id)).filter((r) => r.kind === "refund"))
      .toEqual([{ kind: "refund", method: "transfer", amount: thb(200), named: true }]);
    await openOrder(page, order.id);
    await more(page, en.OrderPage.more.refund);
    await expect(list.locator("option", { hasText: "3,000" })).toHaveText(/^THB\s2,800\.00 left of THB\s3,000\.00 · Cash/);
    expect(errors).toEqual([]);
  });
