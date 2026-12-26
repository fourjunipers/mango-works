// A shop's papers in a browser (documents-and-emails.md part 2.1), at 375
// and 1280 px, on the app built with the switch on against the local new
// stack: the number right after "Take payment", "Paper missing" and its
// button, the Papers page and its CSV against the Sales page, Settings ›
// Papers with its one-way switch, and the customer's delete warning.
import { mkdirSync, readFileSync } from "node:fs";
import { createServer, request as ask } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { expect as baseExpect, test, type Browser, type Page } from "@playwright/test";
import { localeCookie } from "../i18n/config";
import en from "../messages/en.json" with { type: "json" };
import { makePeople, removePeople, thb, type People, type Role } from "./cash-shop";
import { buyer, charge, deposit, openSwitch, papersOn, pay, refund, SELLER } from "./papers-shop";
import { SalesShop } from "./sales-shop";
import { takeMoney } from "../e2e/take-money";

const expect = baseExpect.configure({ timeout: 15_000 });
const PHONE = 375;
const DESKTOP = 1280;
/** Set to a folder to keep pictures of the screens. */
const SHOTS = process.env.PAPERS_SHOTS;
const t = en.Papers;
const s = en.Settings.papers;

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

/** What Chrome says when a press on our own page opens a tab. */
const PRESS = { "sec-fetch-site": "same-origin", "sec-fetch-dest": "document" };

const main = (page: Page) => page.getByRole("main");
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const open = (browser: Browser, role: Role, width: number) => shop.open(browser, role, width);
async function go(page: Page, path: string) {
  await page.goto(`/${shop.slug}/${path}`);
  await expect(main(page).getByRole("heading", { level: 1 })).toBeVisible();
}
/** A page that isn't there for this member: its answer has begun by then, so the page says it, not the status. */
async function missing(page: Page, path: string) {
  await page.goto(`/${shop.slug}/${path}`);
  await expect(page.getByRole("heading", { name: en.NotFound.title })).toBeVisible();
}
const wide = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
/** No sideways scroll, and everything to press in `where` is 44 px tall. */
async function fits(page: Page, where = "main") {
  expect(await wide(page), "nothing runs off the side").toBeLessThanOrEqual(0);
  expect(
    await page.locator(where).first().evaluate((el) =>
      [...el.querySelectorAll<HTMLElement>("a, button, input:not([type=hidden]):not([type=checkbox]), select")]
        .filter((e) => e.checkVisibility() && e.getBoundingClientRect().height < 43.5)
        .map((e) => `${e.tagName} ${e.textContent?.slice(0, 30)}`),
    ),
    "44 px targets",
  ).toEqual([]);
}
/** The same screen in both languages and widths, when pictures are wanted. */
async function picture(page: Page, name: string) {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  const was = page.viewportSize()!;
  const url = test.info().project.use.baseURL!;
  for (const locale of ["en", "th"] as const) {
    await page.context().addCookies([{ name: localeCookie, value: locale, url }]);
    for (const width of [PHONE, DESKTOP]) {
      await page.setViewportSize({ width, height: 812 });
      await page.reload();
      await expect(main(page).getByRole("heading", { level: 1 })).toBeVisible();
      expect(await wide(page), `${name} ${locale} ${width}`).toBeLessThanOrEqual(0);
      await page.screenshot({ path: join(SHOTS, `${name}-${locale}-${width}.png`), fullPage: true });
    }
  }
  await page.context().addCookies([{ name: localeCookie, value: "en", url }]);
  await page.setViewportSize(was);
  await page.reload();
}
const one = <T,>(sql: string, values: unknown[] = []) =>
  shop.run(sql, values).then((r) => (r as unknown as { rows: { v: T }[] }).rows[0]!.v);
const codeOf = (payment: string) =>
  one<string>("select code as v from platform.documents where payment_id = $1", [payment]);

test("at the counter, 375 px: after Take payment the paper's number stands there with Show and Print, and they open it", async ({ browser }) => {
  await papersOn(shop);
  const anna = await shop.order("Anna Smith");
  await charge(shop, anna.id, 1070);
  const { page, errors } = await open(browser, "staff", PHONE);
  await go(page, `orders/${anna.id}`);
  await expect(page.getByTestId("new-papers")).toHaveCount(0);
  await takeMoney(page, [{ rental: "shown" }]);

  const fresh = page.getByTestId("new-papers");
  await expect(fresh).toContainText(/TI-\d{4}-00001/);
  await expect(fresh).toBeInViewport();
  await expect(fresh).not.toContainText("VAT");
  await expect(fresh).toContainText(t.kind.TI);
  await expect(fresh).toContainText("1,070.00");
  const code = (await fresh.textContent())!.match(/TI-\d{4}-\d{5}/)![0];
  await expect(fresh.getByRole("link", { name: `Print ${code}` })).toBeVisible();
  await fits(page, "[data-testid=new-papers]");
  if (SHOTS) {
    mkdirSync(SHOTS, { recursive: true });
    await page.screenshot({ path: join(SHOTS, "1-after-take-payment-en-375.png") });
  }

  // Under the payment too, once the page is opened again; nothing is new then.
  await page.reload();
  const line = page.getByTestId("payment-paper");
  await expect(line).toHaveCount(1);
  await expect(line).toContainText(code);
  await expect(fresh).toHaveCount(0);
  await fits(page, "[data-testid=payment-paper]");

  for (const [name, query] of [["Show", ""], ["Print", "?print=1"]] as const) {
    const href = (await line.getByRole("link", { name: `${name} ${code}` }).getAttribute("href"))!;
    expect(href.endsWith(`/pdf${query}`)).toBe(true);
    const sent = await page.request.get(href, { headers: PRESS });
    expect(sent.status()).toBe(200);
    expect(sent.headers()["content-type"]).toBe("application/pdf");
    expect(sent.headers()["cache-control"]).toContain("no-store");
    expect(sent.headers()["content-disposition"]).toBe(`inline; filename="${code}.pdf"`);
    expect((await sent.body()).subarray(0, 5).toString()).toBe("%PDF-");
  }
  // The paper's total is the payment's.
  expect(await one("select total::text as v from platform.documents where code = $1 and tenant_id = $2", [code, shop.id])).toBe(String(thb(1070)));
  expect(errors).toEqual([]);
});

test("refunds and deposits have their papers' numbers; a payment from before the switch says nothing on the list", async ({ browser }) => {
  const anna = await shop.order("Anna Smith");
  await charge(shop, anna.id, 535);
  await pay(shop, anna.id, 535);
  await papersOn(shop);
  await charge(shop, anna.id, 1070);
  const paid = await pay(shop, anna.id, 1070);
  const held = await deposit(shop, anna.id, 3000);
  const { page } = await open(browser, "staff", PHONE);
  await go(page, `orders/${anna.id}`);
  await expect(main(page)).toContainText(await codeOf(paid));
  await expect(page.getByTestId("deposit-papers")).toContainText(await codeOf(held));
  await expect(main(page)).not.toContainText(t.beforeSwitch);
  await expect(main(page)).not.toContainText(t.missing);
  await picture(page, "2-order");
});

test("Make an invoice: staff, 375 px; the order changes, says so, and a new one is made; paid, nothing is open", async ({ browser }) => {
  await papersOn(shop);
  const anna = await shop.order("Anna Smith");
  await charge(shop, anna.id, 1500);
  await pay(shop, anna.id, 500);
  const { page, errors } = await open(browser, "staff", PHONE);
  await go(page, `orders/${anna.id}`);
  const box = page.getByTestId("order-invoices");
  await fits(page, "[data-testid=order-invoices]");
  await button(page, t.invoice.button).click();
  const newest = page.getByTestId("newest-invoice");
  await expect(newest).toContainText(/INV-\d{4}-00001/);
  await expect(newest).toContainText("1,000.00");
  // It fits the order: another press would make the same one.
  await expect(box.getByRole("button")).toHaveCount(0);
  await fits(page, "[data-testid=order-invoices]");
  await picture(page, "7-order-invoice");
  const pdf = async (name: string | RegExp) => {
    const href = (await box.getByRole("link", { name }).first().getAttribute("href"))!;
    const sent = await page.request.get(href, { headers: PRESS });
    expect(sent.status()).toBe(200);
    expect((await sent.body()).subarray(0, 5).toString()).toBe("%PDF-");
    return sent.headers()["content-disposition"];
  };
  expect(await pdf(/^Show INV-/)).toMatch(/INV-\d{4}-00001\.pdf/);
  expect(await pdf(new RegExp(`^${t.invoice.summary}`))).toMatch(/order-\d+\.pdf/);

  await charge(shop, anna.id, 200, "addition");
  await page.reload();
  await expect(newest).toContainText(t.invoice.changed);
  await picture(page, "8-order-invoice-changed");
  await button(page, t.invoice.again).click();
  await expect(newest).toContainText(/INV-\d{4}-00002/);
  await expect(newest).toContainText("1,200.00");
  await expect(newest).not.toContainText(t.invoice.changed);
  await box.getByText("1 older invoice").click();
  await expect(box.getByRole("listitem")).toContainText(/INV-\d{4}-00001/);
  await expect(box.getByRole("listitem")).toContainText("1,000.00");

  await pay(shop, anna.id, 1200);
  await page.reload();
  await expect(newest).toContainText(t.invoice.settled);
  await expect(box.getByRole("button")).toHaveCount(0);
  expect(await one("select count(*)::int as v from platform.documents where tenant_id = $1 and kind = 'INV'", [shop.id])).toBe(2);
  expect(errors).toEqual([]);
});

test("a shop without papers sees nothing new on the order", async ({ browser }) => {
  const anna = await shop.order("Anna Smith");
  await charge(shop, anna.id, 1070);
  await pay(shop, anna.id, 1070);
  const { page } = await open(browser, "staff", PHONE);
  await go(page, `orders/${anna.id}`);
  await expect(page.getByTestId("payments-summary")).toBeVisible();
  await expect(page.locator("[data-testid=payment-paper], [data-testid=new-papers], [data-testid=deposit-papers], [data-testid=order-invoices]")).toHaveCount(0);
});

test("Paper missing: staff are told why it can't be made, and make it once the name is right", async ({ browser }) => {
  await papersOn(shop);
  const ivan = await shop.order("Ivan");
  await buyer(shop, ivan.id, "Иван");
  await charge(shop, ivan.id, 1070);
  const payment = await pay(shop, ivan.id, 1070);
  const { page } = await open(browser, "staff", PHONE);
  await go(page, `orders/${ivan.id}`);
  const line = page.getByTestId("payment-paper");
  await expect(line).toContainText(t.missing);
  await picture(page, "3-order-paper-missing");
  await button(page, t.make.button).click();
  await expect(line.getByRole("alert")).toHaveText(t.make.refused.name_unprintable);
  await fits(page, "[data-testid=payment-paper]");
  await buyer(shop, ivan.id, "Ivan");
  await button(page, t.make.button).click();
  await expect(line).toContainText(/TI-\d{4}-00001/);
  await expect(line).toContainText(await codeOf(payment));
  await expect(line.getByRole("link", { name: /^Print/ })).toBeVisible();
});

test("one day: the papers and the sales say the same, each on its own screen, and so does the bookkeeper's file", async ({ browser }) => {
  await papersOn(shop);
  const anna = await shop.order("Anna Smith");
  const ben = await shop.order("Ben Meyer");
  const walkIn = await shop.order(null);
  await charge(shop, anna.id, 1070);
  await pay(shop, anna.id, 1070);
  await charge(shop, anna.id, -321, "difference");
  await refund(shop, anna.id, 321);
  await charge(shop, ben.id, 2140);
  await pay(shop, ben.id, 2140, "transfer");
  await deposit(shop, ben.id, 3000);
  await charge(shop, walkIn.id, 535.5);
  await pay(shop, walkIn.id, 535.5);
  // 1,070.00 + 2,140.00 + 535.50 - 321.00
  const sales = "3,424.50";

  const { page, errors } = await open(browser, "manager", DESKTOP);
  await go(page, "reports/sales");
  await expect(page.getByTestId("sales-total-amount")).toContainText(sales);

  const today = shop.day();
  await go(page, `papers?from=${today}&to=${today}`);
  const rows = page.getByTestId("paper-row");
  await expect(rows).toHaveCount(5);
  const minor = (text: string) => Number(text.replace(/[^\d.−-]/g, "").replace("−", "-").replace(".", ""));
  const seen = await rows.evaluateAll((all) =>
    all.map((row) => ({ code: row.textContent!.match(/[A-Z]+(?=-\d{4}-)/)![0], total: row.querySelector("[data-testid=paper-total]")!.textContent! })),
  );
  const sum = (kinds: string[]) => seen.filter((r) => kinds.includes(r.code)).reduce((n, r) => n + minor(r.total), 0);
  expect(sum(["TI", "RC", "CN", "RF"])).toBe(minor(sales));
  expect(sum(["DP", "DR"])).toBe(thb(3000));

  const [file] = await Promise.all([page.waitForEvent("download"), button(page, en.Reports.csv.button).click()]);
  expect(file.suggestedFilename()).toBe(`papers-from-${today}-to-${today}.csv`);
  const lines = readFileSync((await file.path())!, "utf8").trim().split("\r\n").slice(1).map((l) => l.split(","));
  const column = (i: number) => lines.reduce((n, l) => n + Math.round(Number(l[i]) * 100), 0);
  expect(lines).toHaveLength(5);
  expect(column(5)).toBe(minor(sales));
  expect(column(8)).toBe(thb(3000));
  // The VAT is the Sales page's too.
  const vat = await one<string>(
    "select sum((g.v ->> 'vat')::bigint * case p.kind when 'refund' then -1 else 1 end)::text as v from platform.payments p, jsonb_array_elements(p.rate_groups) g(v) where p.tenant_id = $1",
    [shop.id],
  );
  expect(column(7)).toBe(Number(vat));
  expect(errors).toEqual([]);
});

test("the Papers page: missing ones first with their button; by kind; not there for staff; 375 px", async ({ browser }) => {
  await papersOn(shop);
  const anna = await shop.order("Anna Smith-Weatherington of the Long Family Name");
  const ivan = await shop.order("Ivan");
  await charge(shop, anna.id, 1070);
  await pay(shop, anna.id, 1070);
  await deposit(shop, anna.id, 3000);
  await buyer(shop, ivan.id, "Иван");
  await charge(shop, ivan.id, 535);
  await pay(shop, ivan.id, 535);

  const { page } = await open(browser, "manager", PHONE);
  await go(page, "me");
  await main(page).getByRole("link", { name: t.title, exact: true }).click();
  await expect(page.getByTestId("missing-paper")).toHaveCount(1);
  await expect(page.getByTestId("paper-row")).toHaveCount(2);
  const top = async (id: string) => (await page.getByTestId(id).first().boundingBox())!.y;
  expect(await top("missing-paper")).toBeLessThan(await top("paper-row"));
  await fits(page);
  await picture(page, "4-papers");
  await page.getByLabel(t.filter.kind).selectOption("DP");
  await button(page, t.filter.apply).click();
  await expect(page.getByTestId("paper-row")).toHaveCount(1);
  await expect(page.getByTestId("paper-row")).toContainText("DP-");
  await buyer(shop, ivan.id, "Ivan");
  await button(page, t.make.button).click();
  await expect(page.getByTestId("missing-paper")).toHaveCount(0);

  const staff = await open(browser, "staff", PHONE);
  expect((await staff.page.request.get(`/${shop.slug}/papers/export`)).status()).toBe(404);
  for (const path of ["papers", "settings/papers"]) await missing(staff.page, path);
});

test("a refund for a look: under the missing ones, with its order, its credit note and why; 375 px", async ({ browser }) => {
  await papersOn(shop);
  const anna = await shop.order("Anna Smith");
  await charge(shop, anna.id, 1500);
  await pay(shop, anna.id, 1500);
  // A helmet without VAT is taken off again: the only invoice has VAT.
  await charge(shop, anna.id, -500, "difference", false);
  const note = await codeOf(await refund(shop, anna.id, 500));
  const { page } = await open(browser, "manager", PHONE);
  await go(page, "papers");
  const row = page.getByTestId("look-refund");
  await expect(page.getByTestId("papers-look")).toContainText(t.lookList.help);
  await expect(row).toContainText(note);
  await expect(row).toContainText("500.00");
  await expect(row.locator(`a[href="/${shop.slug}/orders/${anna.id}"]`)).toBeVisible();
  await expect(row.getByRole("link", { name: `Show ${note}` })).toBeVisible();
  await fits(page);
  await picture(page, "8-refund-for-a-look");
});

test("another shop's paper is not found, nor is any for a mechanic", async ({ browser }) => {
  await papersOn(shop);
  const anna = await shop.order("Anna Smith");
  await charge(shop, anna.id, 1070);
  const payment = await pay(shop, anna.id, 1070);
  const id = await one<string>("select id as v from platform.documents where payment_id = $1", [payment]);
  const other = await SalesShop.make(people!);
  try {
    const { page } = await open(browser, "owner", DESKTOP);
    const theirs = await page.request.get(`/${other.slug}/papers/${id}/pdf`);
    expect([theirs.status(), await theirs.text()]).toEqual([404, t.pdf.notFound]);
    expect((await page.request.get(`/${shop.slug}/papers/${id}/pdf`)).status()).toBe(200);
    const mechanic = await open(browser, "mechanic", DESKTOP);
    expect((await mechanic.page.request.get(`/${shop.slug}/papers/${id}/pdf`)).status()).toBe(404);
  } finally {
    await other.remove();
  }
});

test("Settings › Papers: the owner saves the details, sees the sample, is asked once more, and it is not open yet", async ({ browser }) => {
  const { page, errors } = await open(browser, "owner", PHONE);
  await go(page, "papers");
  await expect(page.getByTestId("papers-off")).toContainText(t.off);
  await page.getByRole("link", { name: t.toSettings }).click();
  await expect(main(page)).toContainText(s.switch.once);
  await expect(main(page)).toContainText(s.switch.first);

  await page.getByLabel(s.details.legalName).fill("Иван");
  await button(page, s.save).click();
  await expect(main(page)).toContainText(s.errors.unprintable);
  await page.getByLabel(s.details.legalName).fill(SELLER.legal_name);
  await page.getByLabel(s.details.address).fill(SELLER.address);
  await page.getByLabel(s.details.vat).check();
  await button(page, s.save).click();
  await expect(page.getByTestId("switch-papers")).toContainText(s.switch.firstTaxId);
  await page.getByLabel(s.details.taxId).fill(SELLER.tax_id);
  await page.getByLabel(s.details.branch).selectOption("branch");
  await page.getByLabel(s.details.branchNumber).fill("00001");
  await page.getByLabel(`${t.kind.TI} (TI)`).fill("43");
  await button(page, s.save).click();
  await expect(main(page)).toContainText(en.Common.saved);
  // A switch without the sample seen isn't offered.
  await expect(button(page, s.switch.button)).toBeDisabled();
  await fits(page);
  await picture(page, "5-settings");

  const sample = page.getByRole("link", { name: s.switch.sample });
  const pdf = await page.request.get((await sample.getAttribute("href"))!);
  expect([pdf.status(), pdf.headers()["content-type"]]).toEqual([200, "application/pdf"]);
  await sample.evaluate((a) => a.addEventListener("click", (e) => e.preventDefault()));
  // A press alone opens nothing: the sample has to come back drawn.
  await page.route("**/papers/sample/pdf?**", (r) => r.fulfill({ status: 503, contentType: "text/plain", body: "Not now." }));
  await sample.click();
  await expect(page.getByTestId("switch-papers").getByRole("alert")).toHaveText("Not now.");
  await expect(button(page, s.switch.button)).toBeDisabled();
  await page.unroute("**/papers/sample/pdf?**");
  await sample.click();
  await button(page, s.switch.button).click();
  const ask = page.getByRole("dialog");
  await expect(ask).toContainText(s.switch.ask);
  if (SHOTS) await page.screenshot({ path: join(SHOTS, "6-settings-ask-en-375.png") });
  await ask.getByRole("button", { name: s.switch.yes }).click();
  await expect(main(page).getByRole("alert")).toHaveText(s.switch.refused.papers_not_open);
  expect(await one("select on_since as v from platform.document_settings where tenant_id = $1", [shop.id])).toBeNull();

  // Once Mango Works has opened the shop, the same presses switch it on.
  await openSwitch(shop);
  await button(page, s.switch.button).click();
  await ask.getByRole("button", { name: s.switch.yes }).click();
  await expect(page.getByTestId("papers-on")).toBeVisible();
  await expect(page.getByTestId("switch-papers")).toHaveCount(0);
  const anna = await shop.order("Anna Smith");
  await charge(shop, anna.id, 1070);
  expect(await codeOf(await pay(shop, anna.id, 1070))).toMatch(/^TI-\d{4}-00043$/);
  // The one refusal made up above.
  expect(errors).toEqual([expect.stringContaining("503")]);

  const manager = await open(browser, "manager", PHONE);
  await missing(manager.page, "settings/papers");
  await go(manager.page, "settings/orders");
  await expect(manager.page.locator(`a[href="/${shop.slug}/settings/papers"]`)).toHaveCount(0);
});

test("Settings › Papers on two pages: the one opened earlier saves nothing over the other, and what was typed stays", async ({ browser }) => {
  const a = (await open(browser, "owner", PHONE)).page;
  await go(a, "settings/papers");
  await a.getByLabel(s.details.legalName).fill("A Co., Ltd.");
  await a.getByLabel(s.details.taxId).fill("111");
  await button(a, s.save).click();
  await expect(main(a)).toContainText(en.Common.saved);
  const b = (await open(browser, "owner", PHONE)).page;
  await go(b, "settings/papers");
  const now = () => one<string>("select tax_id as v from platform.document_settings where tenant_id = $1", [shop.id]);

  // A goes on in the same page, after a save of their own.
  await a.getByLabel(s.details.taxId).fill("222");
  await button(a, s.save).click();
  await expect.poll(now).toBe("222");
  const first = b.getByLabel(`${t.kind.TI} (TI)`);
  await first.fill("43");
  await button(b, s.save).click();
  await expect(main(b).getByRole("alert")).toHaveText(s.errors.changed);
  await expect(first).toHaveValue("43");
  expect(await now()).toBe("222");
  await fits(b);
});

test("deleting a customer warns of a missing tax paper, and says what issued ones keep", async ({ browser }) => {
  await papersOn(shop);
  const ivan = await shop.order("Ivan");
  await buyer(shop, ivan.id, "Иван");
  await charge(shop, ivan.id, 1070);
  await pay(shop, ivan.id, 1070);
  const customer = await one<string>("select customer_id as v from platform.orders where id = $1", [ivan.id]);
  const { page } = await open(browser, "owner", PHONE);
  await go(page, `customers/${customer}/delete`);
  const warning = page.getByTestId("delete-papers");
  await expect(warning).toContainText("1 tax paper is still missing. Make it first.");
  await expect(page.getByTestId("delete-papers-stay")).toHaveText(en.Customers.delete.papers.stay);
  await fits(page, "[data-testid=delete-papers]");
  await picture(page, "7-delete-customer");
  await buyer(shop, ivan.id, "Ivan");
  await warning.getByRole("link", { name: t.title }).or(warning.getByRole("link", { name: en.Customers.delete.papers.open })).first().click();
  await button(page, t.make.button).click();
  await expect(page.getByTestId("missing-paper")).toHaveCount(0);
  await go(page, `customers/${customer}/delete`);
  await expect(warning).toHaveCount(0);
});

test("Paper to: who the next paper is made out to, and a company's name saved for it; a driver has no such page", async ({ browser }) => {
  const anna = await shop.order("Anna Smith");
  const { page } = await open(browser, "staff", PHONE);
  await go(page, `papers/to/${anna.id}`);
  await expect(page.getByTestId("paper-to")).toHaveText("Anna Smith");
  await fits(page);
  await page.getByLabel(t.to.form.name, { exact: true }).fill("Smith Trading Co., Ltd.");
  await button(page, t.to.form.save).click();
  await expect(page.getByTestId("paper-to")).toHaveText("Smith Trading Co., Ltd.");
  expect(await one("select name as v from platform.order_buyers where order_id = $1", [anna.id])).toBe("Smith Trading Co., Ltd.");
  await missing((await open(browser, "driver", PHONE)).page, `papers/to/${anna.id}`);
});

test("one press of Print asks for the paper once, as our own page; two quick clicks too; HEAD is refused", async ({ browser }) => {
  await papersOn(shop);
  const anna = await shop.order("Anna Smith");
  await charge(shop, anna.id, 1070);
  await pay(shop, anna.id, 1070);
  const { page } = await open(browser, "staff", DESKTOP);
  // Counted at the server's door: the browser's own list also names what
  // Chrome's viewer reads from the browser itself.
  const asked: string[] = [];
  const app = new URL(test.info().project.use.baseURL!);
  const door = createServer((q, a) => {
    if (q.url!.includes("/pdf")) asked.push(`${q.method} ${new URL(q.url!, app).search}`);
    const on = ask(new URL(q.url!, app), { method: q.method, headers: { ...q.headers, host: app.host } }, (r) => {
      a.writeHead(r.statusCode!, r.headers);
      r.pipe(a);
    });
    on.on("error", () => a.destroy());
    q.pipe(on);
  });
  await new Promise<void>((up) => door.listen(0, up));
  await page.goto(`http://localhost:${(door.address() as AddressInfo).port}/${shop.slug}/orders/${anna.id}`);
  const print = page.getByTestId("payment-paper").getByRole("link", { name: /^Print/ });
  const href = (await print.getAttribute("href"))!;
  for (const press of ["click", "dblclick"] as const) {
    asked.length = 0;
    const tab = page.context().waitForEvent("page");
    await print[press]();
    await tab;
    await page.waitForTimeout(2_000);
    expect(asked, press).toEqual(["GET ?print=1"]);
    await page.bringToFront();
  }
  door.closeAllConnections();
  door.close();
  expect((await page.request.head(href)).status()).toBe(405);
  expect((await page.request.get(href, { headers: { "sec-purpose": "prefetch" } })).status()).toBe(204);
  // "Print me" is in the paper of a press, not in one asked for from elsewhere.
  const asksToPrint = async (site: string) =>
    (await (await page.request.get(href, { headers: { ...PRESS, "sec-fetch-site": site } })).body()).toString("latin1").includes("/OpenAction");
  expect([await asksToPrint("same-origin"), await asksToPrint("cross-site"), await asksToPrint("none")]).toEqual([true, false, false]);
});
