// A shop that doesn't track costs, as every new shop is: its owner goes
// through the screens of a vehicle, its jobs, its renewals, what is due and
// Settings on a phone, opens every form there, and no word and no box names a
// cost. A cost saved before stays saved when its renewal is corrected.
import { test, type Page } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { careShop, expect, fitsThePhone } from "./care-shop";

test.describe.configure({ mode: "serial" });

const { SHOP, UNIT, open, close } = careShop("nocost");
let page: Page;

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  page = await open(browser, baseURL);
  await withLocalStackDb(async (c) => {
    await c.query(
      `insert into platform.unit_renewal_costs (renewal_id, tenant_id, currency, cost)
       select id, tenant_id, 'SGD', 64500 from platform.unit_renewals where unit_id = $1`,
      [UNIT],
    );
  });
});
test.afterAll(close);

/** Every word of the page, folded parts and labels included; not its scripts. */
const words = () =>
  page.evaluate(() => {
    const body = document.body.cloneNode(true) as HTMLElement;
    body.querySelectorAll("script, style, template").forEach((el) => el.remove());
    const said = [...body.querySelectorAll("*")].flatMap((el) =>
      ["aria-label", "placeholder", "title", "name"].map((a) => el.getAttribute(a) ?? ""),
    );
    return [body.textContent, ...said].join(" ");
  });
const namesNoCost = async (also = ["parts", "labour"]) => {
  const all = await words();
  const cost = ["costs?", "fix_cost", "cost_shown", ...also].join("|");
  expect(all).not.toMatch(/SGD\s?645/);
  expect(all).not.toMatch(new RegExp(`.{0,40}\\b(${cost})\\b.{0,40}`, "i"));
  await fitsThePhone(page);
};
const go = async (path: string) => {
  await page.goto(`/${SHOP.slug}/${path}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
};
const button = (name: string | RegExp) => page.getByRole("button", { name }).first().click();
const sheet = (name: string) => page.getByRole("dialog", { name });

test("the vehicle's page: a job logged, started and edited, a renewal added and corrected", async () => {
  await go(`fleet/units/${UNIT}`);
  await page.getByText("1 record").click();
  await namesNoCost();
  for (const [press, title] of [
    ["Log a job", "Log a job that is done"],
    ["Start a job", "Start a job"],
  ] as const) {
    await button(press);
    await sheet(title).getByText("Who did it", { exact: true }).first().click();
    await namesNoCost();
    await page.keyboard.press("Escape");
  }
  await button("Log a job");
  await sheet("Log a job that is done").getByLabel("Note").fill("Chain");
  await sheet("Log a job that is done").getByLabel("Odometer that day (km)").fill("20100");
  await button("Save job");
  await button(/^Edit/);
  await expect(sheet("Edit this job")).toBeVisible();
  await namesNoCost();
  await page.keyboard.press("Escape");

  await go(`fleet/units/${UNIT}`);
  await page.getByText("1 record").click();
  await button(/^Correct: Road tax/);
  const correct = sheet("Correct this record");
  await namesNoCost();
  await correct.getByLabel("Provider").fill("Right office");
  await correct.getByRole("button", { name: "Save correction" }).click();
  await expect(correct).toBeHidden();
  await expect(page.getByText("Right office")).toBeVisible();
  await namesNoCost();
  const saved = await withLocalStackDb(
    async (c) => (await c.query("select cost::int from platform.unit_renewal_costs where tenant_id = $1", [SHOP.id])).rows,
  );
  expect(saved).toEqual([{ cost: 64_500 }]);
});

test("the bike card and its forms", async () => {
  await go(`maintenance/units/${UNIT}`);
  await namesNoCost();
  for (const [press, title] of [
    ["Record a renewal", "Record a renewal"],
    ["Log a job", "Log a job that is done"],
  ] as const) {
    await button(press);
    await expect(sheet(title)).toBeVisible();
    await namesNoCost();
    await page.keyboard.press("Escape");
  }
});

for (const path of [
  "maintenance",
  "fleet",
  "dashboard?view=upcoming",
  "settings/fleet-care",
  "reports/cash-out",
])
  test(`${path}`, async () => {
    await go(path);
    // The Cash report has "Parts" as one of the things the drawer paid for.
    await namesNoCost(path === "reports/cash-out" ? [] : undefined);
  });
