// "Undo" on a payment typed wrong, in a browser on the built app at 375 and
// 1280 px: the word on the row, its one question, the order afterwards, a
// deposit, who sees it, and a page left open while the day's cash was closed.
// The rules themselves are in tests/db/undo-payment*.test.ts.
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { localeCookie } from "../i18n/config";
import en from "../messages/en.json" with { type: "json" };
import th from "../messages/th.json" with { type: "json" };
import { makePeople, removePeople, thb, type People, type Role } from "./cash-shop";
import { charge, papersOn } from "./papers-shop";
import { SalesShop } from "./sales-shop";

const expect = baseExpect.configure({ timeout: 15_000 });
const SHOTS = process.env.UNDO_SHOTS;
const u = en.OrderActions.undo;

let people: People | undefined;
let shop: SalesShop;
test.beforeAll(async ({ browser }, { project }) => {
  people = await makePeople(browser, project.use.baseURL!);
});
test.afterAll(() => removePeople(people));
test.beforeEach(async () => {
  shop = await SalesShop.make(people!);
});
test.afterEach(() => shop?.remove());

const main = (page: Page) => page.getByRole("main");
const undo = (page: Page) => main(page).getByRole("button", { name: u.undo, exact: true });
const summary = (page: Page) => page.getByTestId("payments-summary");
const wide = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
async function go(page: Page, order: string) {
  await page.goto(`/${shop.slug}/orders/${order}`);
  await expect(summary(page)).toBeVisible();
}
/** One of the ledger's functions as a member of the shop: the id of the row it wrote. */
async function by(who: Role, fn: string, asked: object, cash = true): Promise<string> {
  return withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ role: "authenticated", sub: shop.cash.people[who].id }),
    ]);
    const { rows } = await c.query<{ a: { ok: boolean; payment_id: string } }>(
      `select platform.${fn}($1, $2::jsonb) as a`,
      [shop.id, JSON.stringify({ ...(cash ? { method: "cash" } : {}), idempotency_key: randomUUID(), ...asked })],
    );
    await c.query("commit");
    if (!rows[0]!.a.ok) throw new Error(JSON.stringify(rows[0]!.a));
    return rows[0]!.a.payment_id;
  });
}
/** Money typed by a member of staff. */
const typed = (order: string, kind: "payment" | "deposit_in", baht: number, method = "cash") =>
  kind === "payment"
    ? by("staff", "record_payment", { order_id: order, amount: thb(baht), method })
    : by("staff", "record_deposit", { order_id: order, amount: thb(baht), kind });
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: join(SHOTS, `${name}.png`) });
}

for (const width of [375, 1280])
  test(`${width} px: a manager undoes 5,000 typed for 500; the order owes again what it owed, and History says who`, async ({ browser }) => {
    const anna = await shop.order("Anna Smith");
    await charge(shop, anna.id, 7500);
    const { page, errors } = await shop.open(browser, "manager", width);
    await go(page, anna.id);
    const before = await summary(page).textContent();
    await typed(anna.id, "payment", 5000);
    await go(page, anna.id);
    await expect(undo(page)).toHaveCount(1);
    if (width === 375) expect((await undo(page).boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await shot(page, `row-${width}`);
    await undo(page).click();
    const ask = page.getByRole("dialog");
    await expect(ask.getByRole("heading")).toHaveText(/^Take back THB\s5,000\.00, cash, \d\d:\d\d\?$/);
    await shot(page, `ask-${width}`);
    // Back sends nothing.
    await ask.getByRole("button", { name: en.OrderActions.back }).click();
    await expect(ask).toHaveCount(0);
    await undo(page).click();
    await ask.getByRole("button", { name: u.undo, exact: true }).click();
    await expect(main(page)).toContainText(en.OrderPage.payments.undone);
    await expect(ask).toHaveCount(0);
    await expect(undo(page)).toHaveCount(0);
    expect(await summary(page).textContent()).toBe(before);
    await expect(page.getByTestId("history")).toContainText(en.OrderActions.history.paymentUndone);
    expect(await wide(page), "nothing runs off the side").toBeLessThanOrEqual(0);
    await shot(page, `after-${width}`);
    await page.context().addCookies([
      { name: localeCookie, value: "th", url: test.info().project.use.baseURL! },
    ]);
    await page.reload();
    await expect(summary(page)).toBeVisible();
    expect(await wide(page), "nor in Thai").toBeLessThanOrEqual(0);
    await shot(page, `after-th-${width}`);
    expect(errors).toEqual([]);
  });

for (const width of [375, 1280])
  test(`${width} px: a credit card payment with a paper: the window says what staff still do by hand`, async ({ browser }) => {
    await papersOn(shop);
    const anna = await shop.order("Anna Smith");
    await charge(shop, anna.id, 7500);
    await typed(anna.id, "payment", 5000, "terminal");
    const { page, errors } = await shop.open(browser, "manager", width);
    await go(page, anna.id);
    await undo(page).click();
    const ask = page.getByRole("dialog");
    await expect(ask).toContainText(u.bank);
    await expect(ask).toContainText(u.paper);
    expect(await wide(page), "nothing runs off the side").toBeLessThanOrEqual(0);
    await shot(page, `ask-card-${width}`);
    await ask.getByRole("button", { name: en.OrderActions.back }).click();
    await page.context().addCookies([
      { name: localeCookie, value: "th", url: test.info().project.use.baseURL! },
    ]);
    await page.reload();
    await main(page).getByRole("button", { name: th.OrderActions.undo.undo, exact: true }).click();
    await expect(ask).toContainText(th.OrderActions.undo.bank);
    await expect(ask).toContainText(th.OrderActions.undo.paper);
    expect(await wide(page), "nor in Thai").toBeLessThanOrEqual(0);
    await shot(page, `ask-card-th-${width}`);
    expect(errors).toEqual([]);
  });

test("the Cash page, the close and Sales name an undo by its own name", async ({ browser }) => {
  const anna = await shop.order("Anna Smith");
  await charge(shop, anna.id, 7500);
  await by("owner", "undo_payment", { payment_id: await typed(anna.id, "payment", 5000) }, false);
  await by("owner", "undo_payment", { payment_id: await typed(anna.id, "deposit_in", 2000) }, false);
  const { page, errors } = await shop.open(browser, "owner", 375);
  for (const [path, name, lines] of [
    ["cash", "cash", en.Cash.lines],
    ["cash/close", "close", en.Cash.lines],
    ["reports/sales", "sales", en.Reports.line],
  ] as const) {
    await page.goto(`/${shop.slug}/${path}`);
    await expect(main(page)).toContainText(lines.payment_undone);
    await expect(main(page)).toContainText(lines.deposit_undone);
    expect(await wide(page), path).toBeLessThanOrEqual(0);
    await page.getByText(lines.deposit_undone).first().scrollIntoViewIfNeeded();
    await shot(page, `undone-${name}`);
  }
  expect(errors).toEqual([]);
});

test("a deposit is undone in its own card; staff see no Undo", async ({ browser }) => {
  const anna = await shop.order("Anna Smith");
  await charge(shop, anna.id, 1000);
  await typed(anna.id, "deposit_in", 2000);
  const staff = await shop.open(browser, "staff", 375);
  await go(staff.page, anna.id);
  await expect(undo(staff.page)).toHaveCount(0);
  const { page } = await shop.open(browser, "owner", 375);
  await go(page, anna.id);
  await page.getByTestId("deposits-undoable").getByRole("button", { name: u.undo }).click();
  const ask = page.getByRole("dialog");
  await expect(ask.getByRole("heading")).toHaveText(/^Take back the deposit THB\s2,000\.00, cash, /);
  await ask.getByRole("button", { name: u.undo, exact: true }).click();
  await expect(page.getByTestId("history")).toContainText(en.OrderActions.history.depositUndone);
  await expect(page.getByTestId("deposits-undoable")).toHaveCount(0);
});

test("a page left open: a refund came meanwhile, and the page says why it can't be undone", async ({ browser }) => {
  const anna = await shop.order("Anna Smith");
  await charge(shop, anna.id, 5000);
  const paid = await typed(anna.id, "payment", 5000);
  const { page } = await shop.open(browser, "owner", 375);
  await go(page, anna.id);
  await by("manager", "record_refund", { order_id: anna.id, amount: thb(100), payment_id: paid, owed_again: thb(100) });
  await undo(page).click();
  await page.getByRole("dialog").getByRole("button", { name: u.undo, exact: true }).click();
  await expect(page.getByTestId("refusal")).toHaveAttribute("data-reason", "undo_has_refund");
  await expect(page.getByTestId("refusal")).toHaveText(en.OrderActions.refusal.undo_has_refund);
  await expect(undo(page)).toHaveCount(0);
});
