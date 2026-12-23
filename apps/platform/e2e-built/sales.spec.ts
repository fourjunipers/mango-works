// The reports in a browser (sales plan of 23 Dec 2026, merge 2), at 375 and
// 1280 px, on the app built with the switch on against the local new stack.
// The figures of the shop are worked out by hand in sales-shop.ts.
import { readFileSync } from "node:fs";
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { localeCookie } from "../i18n/config";
import en from "../messages/en.json" with { type: "json" };
import th from "../messages/th.json" with { type: "json" };
import { makePeople, removePeople, type People, type Role } from "./cash-shop";
import { failing, SalesShop } from "./sales-shop";

const expect = baseExpect.configure({ timeout: 15_000 });
const t = en.Reports;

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
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const heading = (page: Page, name: string) => page.getByRole("heading", { name, exact: true });

/** No sideways scroll, and everything to press in the page is 44 px tall. */
async function fits(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    "nothing runs off the side",
  ).toBeLessThanOrEqual(0);
  expect(
    await main(page).evaluate((el) =>
      [...el.querySelectorAll<HTMLElement>("a, button, summary, input:not([type=hidden]), select")]
        .filter((e) => e.checkVisibility() && e.getBoundingClientRect().height < 43.5)
        .map((e) => `${e.tagName} ${e.textContent?.slice(0, 30)} ${e.getBoundingClientRect().height}`),
    ),
    "44 px targets",
  ).toEqual([]);
}
const go = (page: Page, path = "sales") => page.goto(`/${shop.slug}/reports/${path}`);

for (const width of [375, 1280])
  test.describe(`${width} px`, () => {
    test("Sales: the figures by hand, the day before, a filter, the list", async ({ browser }) => {
      await shop.today();
      const { page, errors } = await shop.open(browser, "owner", width);
      await go(page, "");
      await expect(page).toHaveURL(/\/reports\/sales$/);
      await expect(page.getByTestId("sales-total-amount")).toHaveText("฿4,173.00");
      const text = main(page);
      await expect(text).toContainText(/VAT in it\s*฿273\.00/);
      await expect(text).toContainText(/Before VAT\s*฿3,900\.00/);
      await expect(text).toContainText(/Orders that paid\s*3/);
      await expect(page.getByTestId("sales-compare")).toContainText("+฿3,638.00 (+680%)");
      await expect(page.getByTestId("report-period")).toContainText("not finished");
      await expect(text).toContainText(/Kept from deposits\s*฿1,284\.00/);
      await expect(page.getByTestId("sales-row")).toHaveCount(6);
      await expect(page.getByTestId("sales-sums")).toContainText(/Sales\s*฿4,173\.00\s*Deposits\s*฿1,716\.00/);
      await expect(text).toContainText("This day has not been closed.");
      await expect(text).toContainText("It is counted only if the first close is made today.");
      await fits(page);
      expect(await main(page).locator("table").count()).toBe(0);

      // Yesterday's row was typed today.
      await page.getByText(t.period.own, { exact: true }).click();
      await page.getByLabel(t.period.from).fill(shop.day(1));
      await page.getByLabel(t.period.to).fill(shop.day(1));
      await button(page, t.period.show).click();
      await expect(page.getByTestId("sales-total-amount")).toHaveText("฿535.00");
      await expect(page.getByTestId("sales-row")).toContainText("Entered ");
      await fits(page);

      // Dates the wrong way round: said, with the focus on it, no figure.
      await page.getByLabel(t.period.from).fill(shop.day(0));
      await button(page, t.period.show).click();
      await expect(main(page).getByRole("alert")).toHaveText(t.period.problem.order);
      await expect(main(page).getByRole("alert")).toBeFocused();
      await expect(main(page)).not.toContainText("฿");
      await fits(page);

      // Cash only: the filter is said, the cash comparison goes.
      await page.getByRole("link", { name: t.period.today, exact: true }).click();
      await expect(page.getByTestId("sales-total-amount")).toHaveText("฿4,173.00");
      await expect(heading(page, t.cash.title)).toBeVisible();
      await button(page, t.filters.open).click();
      await page.getByLabel(t.filters.method, { exact: true }).selectOption("cash");
      await page.getByRole("dialog").getByRole("button", { name: t.filters.apply }).click();
      await expect(page.getByTestId("sales-total-amount")).toHaveText("฿749.00");
      await expect(page.getByTestId("report-filtered")).toContainText("Filtered: Cash.");
      await expect(heading(page, t.cash.title)).toHaveCount(0);
      await fits(page);

      // A row opens its order.
      await page.getByTestId("sales-row").first().getByRole("link").click();
      await expect(page).toHaveURL(/\/orders\/[0-9a-f-]{36}$/);
      expect(errors).toEqual([]);
    });

    test("a day that was closed agrees with its close", async ({ browser }) => {
      await shop.cash.paid(900);
      await shop.cash.paid(1500);
      const { page, errors } = await shop.open(browser, "owner", width);
      await page.goto(`/${shop.slug}/cash/close`);
      await page.getByRole("textbox", { name: "Opening float" }).fill("1000");
      await page.getByRole("textbox", { name: "Cash counted in the drawer" }).fill("3400");
      await expect(page.getByTestId("difference")).toHaveText("No difference");
      await button(page, "Close the day").click();
      await expect(page).toHaveURL(/\/cash\/closes\/[0-9a-f-]{36}$/);
      await go(page);
      const side = page.getByTestId("cash-check-sales");
      await expect(side).toContainText(/This report\s*฿2,400\.00\s*The cash close\s*฿2,400\.00\s*Difference\s*฿0\.00/);
      await expect(side).toContainText(t.cash.same);
      // Paid after the close: a difference, in a sentence, with its order.
      await shop.cash.paid(700);
      await go(page);
      await expect(side).toContainText(/Difference\s*฿700\.00/);
      await expect(side).toContainText("฿700.00 is not counted yet. The next close counts it.");
      await side.getByText("Show 1 payment").click();
      await expect(side.getByRole("link", { name: /^Order #/ })).toBeVisible();
      await fits(page);
      // A close whose own figure no row explains: no comparison, no figure.
      await shop.closeSaysMore(1);
      await go(page);
      const box = page.getByRole("region", { name: t.cash.title });
      await expect(box).toContainText(t.problem.remainder);
      await expect(box).not.toContainText("฿");
      await expect(page.getByTestId("sales-total-amount")).toHaveText("฿3,100.00");
      expect(errors).toEqual([]);
    });

    test("a read that fails says so, and trying again brings the figures and the focus", async ({ browser }) => {
      await shop.today();
      const { page } = await shop.open(browser, "manager", width);
      await failing("platform.sales_summary(uuid, jsonb)", async (mend) => {
        await go(page);
        const total = page.getByRole("region", { name: t.sales.total, exact: true });
        await expect(total).toContainText(t.problem.failed);
        await expect(total).not.toContainText("฿");
        await expect(main(page)).not.toContainText("฿0.00");
        // The list is a read of its own and stands.
        await expect(page.getByTestId("sales-row")).toHaveCount(6);
        await expect(main(page)).toContainText(t.list.noSums);
        await fits(page);
        await button(page, t.tryAgain).press("Enter");
        await expect(button(page, t.tryAgain)).toBeFocused();
        await expect(total).toContainText(t.problem.failed);
        await mend();
        await button(page, t.tryAgain).press("Enter");
        await expect(page.getByTestId("sales-total-amount")).toHaveText("฿4,173.00");
        await expect(page.locator("#sales-total")).toBeFocused();
      });
    });

    test("2,345 rows: 50 more at a time, and the CSV is whole or refused", async ({ browser }) => {
      await shop.many(2_345);
      const { page, errors } = await shop.open(browser, "owner", width);
      await go(page);
      await expect(page.getByTestId("sales-total-amount")).toHaveText("฿250,915.00");
      await expect(page.getByTestId("sales-row")).toHaveCount(50);
      await expect(main(page)).toContainText("50 of 2,345 shown");
      await button(page, t.list.more).click();
      await expect(page.getByTestId("sales-row")).toHaveCount(100);
      await expect(page.getByTestId("sales-row").nth(50).getByRole("link")).toBeFocused();
      const started = Date.now();
      const [file] = await Promise.all([page.waitForEvent("download"), button(page, t.csv.button).click()]);
      const path = await file.path();
      console.log(`CSV of 2,345 rows at ${width} px: ${Date.now() - started} ms`);
      expect(file.suggestedFilename()).toBe(`sales-${shop.day()}-to-${shop.day()}.csv`);
      const lines = readFileSync(path, "utf8").trimEnd().split("\r\n");
      expect(lines).toHaveLength(2_346);
      expect(lines[0]).toBe(`\uFEFF${Object.values(t.csv.columns).join(",")}`);
      expect(lines.slice(1).reduce((n, l) => n + Number(l.split(",")[7]) * 100, 0)).toBe(25_091_500);
      await expect(main(page)).toContainText("The file is complete: 2,345 rows.");
      await fits(page);
      // The rows can't be read: nothing is saved, and it says so.
      await failing("platform.sales_rows(uuid, jsonb, jsonb, integer)", async () => {
        let saved = 0;
        page.on("download", () => saved++);
        await button(page, t.csv.button).click();
        const alert = main(page).getByRole("alert");
        await expect(alert).toHaveText(t.csv.failed);
        await expect(alert).toBeFocused();
        expect(saved).toBe(0);
      });
      expect(errors.filter((e) => !e.includes("503"))).toEqual([]);
    });

    test("several locations: the filter, the comparison's own choice", async ({ browser }) => {
      await shop.cash.secondPlace("Kata");
      const { rows } = await shop.run("select id from platform.locations where tenant_id = $1 and name = 'Kata'", [shop.id]);
      const { ben, anna } = await shop.today();
      await shop.rentedAt(ben.id, rows[0].id as string);
      await shop.rentedAt(anna.id, rows[0].id as string);
      const { page, errors } = await shop.open(browser, "owner", width);
      await go(page);
      const side = page.getByTestId("cash-check-sales");
      // Patong first: Anna's cash is Kata's.
      await expect(side).toContainText(/This report\s*฿0\.00/);
      await main(page).getByRole("navigation", { name: t.cash.place }).getByRole("link", { name: "Kata" }).click();
      await expect(side).toContainText(/This report\s*฿749\.00/);
      await expect(page.getByTestId("sales-total-amount")).toHaveText("฿4,173.00");
      await fits(page);
      await button(page, t.filters.open).click();
      await page.getByLabel(t.filters.place, { exact: true }).selectOption({ label: "Kata" });
      await page.getByRole("dialog").getByRole("button", { name: t.filters.apply }).click();
      await expect(page.getByTestId("sales-total-amount")).toHaveText("฿2,889.00");
      await expect(page.getByTestId("report-filtered")).toContainText("Filtered: Kata.");
      await expect(side).toContainText(/This report\s*฿749\.00/);
      await go(page, `sales?place=${shop.id}`);
      await expect(main(page)).toContainText(t.problem.not_found);
      await expect(main(page)).not.toContainText("฿");
      await go(page, "sales?method=gold");
      await expect(main(page)).toContainText(t.problem.filter);
      await expect(main(page)).not.toContainText("฿");
      expect(errors).toEqual([]);
    });

    test("Money owed and Cash paid out", async ({ browser }) => {
      await shop.today();
      const owing = await shop.order("Owe Orn");
      await shop.charge(owing.id, 570, -3);
      await shop.charge(owing.id, 5500, 9);
      await shop.charge(owing.id, 5500, 40);
      await shop.expense("fuel", 240);
      await shop.expense("parts", 1150.5);
      await shop.expense("other", 99.5, 1);
      const { page, errors } = await shop.open(browser, "manager", width);
      await go(page, "owed");
      await expect(page.getByTestId("owed-deposits_held")).toContainText(/฿1,716\.00\s*1 order/);
      await expect(page.getByTestId("owed-due_now")).toContainText(/฿570\.00\s*1 order/);
      await expect(page.getByTestId("owed-due_later")).toContainText(/฿11,000\.00\s*1 order/);
      await expect(page.getByTestId("owed-row").first()).toContainText(/Owe Orn.*Due now · since .*฿570\.00/);
      await expect(page.getByTestId("owed-as-of")).toContainText("As of ");
      await expect(main(page)).toContainText(t.owed.holds);
      await fits(page);
      await go(page, "owed?page=9");
      await expect(main(page)).toContainText(t.owed.noneHere);
      await fits(page);
      await page.getByRole("link", { name: t.tabs["cash-out"], exact: true }).click();
      await expect(page.getByTestId("cash-out-amount")).toHaveText("฿1,390.50");
      await expect(main(page)).toContainText(/Parts 1 entry\s*฿1,150\.50/);
      await expect(main(page)).toContainText(/Repair 0 entries\s*฿0\.00/);
      await go(page, `cash-out?period=own&from=${shop.day(1)}&to=${shop.day(0)}`);
      await expect(page.getByTestId("cash-out-amount")).toHaveText("฿1,490.00");
      await fits(page);
      expect(errors).toEqual([]);
    });

    test("in Thai, and the way in", async ({ browser }) => {
      await shop.today();
      const { page, errors } = await shop.open(browser, "owner", width);
      await page.context().addCookies([{ name: localeCookie, value: "th", url: page.url() }]);
      await page.goto(`/${shop.slug}/${width < 1024 ? "me" : "dashboard"}`);
      await page.getByRole("link", { name: th.Reports.menu, exact: true }).click();
      await expect(page).toHaveURL(/\/reports\/sales$/);
      await expect(page.getByTestId("sales-total-amount")).toHaveText("฿4,173.00");
      await fits(page);
      for (const report of ["owed", "cash-out"] as const) {
        await page.getByRole("link", { name: th.Reports.tabs[report], exact: true }).click();
        await expect(page).toHaveURL(new RegExp(`/reports/${report}`));
        await fits(page);
      }
      expect(errors).toEqual([]);
    });

    test("staff, a mechanic, a driver, a removed member and another shop are refused by the server", async ({ browser }) => {
      await shop.today();
      const other = await SalesShop.make(people!);
      try {
        const csv = `reports/sales/export?period=own&from=${shop.day()}&to=${shop.day()}`;
        // A page has begun to answer (200) by the time it is refused: the
        // app's loading state is above it. So its whole answer is read.
        const refused = async (page: Page, who: string) => {
          for (const path of ["reports", "reports/sales", "reports/owed", "reports/cash-out"]) {
            const answer = await page.request.get(`/${shop.slug}/${path}`);
            const body = await answer.text();
            expect(body, `${who} ${path}`).toContain("NEXT_HTTP_ERROR_FALLBACK;404");
            expect(body, `${who} ${path}`).not.toMatch(/4,?173|Anna Smith|report-period|owed-total|cash-out-total/);
            await page.goto(`/${shop.slug}/${path}`);
            await expect(page.getByRole("heading", { name: en.NotFound.title })).toBeVisible();
          }
          const file = await page.request.get(`/${shop.slug}/${csv}`, { maxRedirects: 0 });
          expect(file.status(), `${who} CSV`).toBe(404);
          expect(await file.text(), `${who} CSV`).not.toMatch(/4,?173|Patong/);
        };
        for (const role of ["staff", "mechanic", "driver"] as Role[]) {
          const { page } = await shop.open(browser, role, width);
          for (const at of ["dashboard", "me"]) {
            await page.goto(`/${shop.slug}/${at}`);
            await expect(main(page)).toBeVisible();
            await expect(page.locator('a[href*="/reports"]')).toHaveCount(0);
          }
          await refused(page, role);
          await page.context().close();
        }
        const { page } = await shop.open(browser, "manager", width);
        await go(page);
        await expect(page.getByTestId("sales-total-amount")).toHaveText("฿4,173.00");
        await shop.run("delete from platform.memberships where tenant_id = $1 and role = 'manager'", [shop.id]);
        // The page still open: its next request finds the door shut.
        await button(page, t.csv.button).click();
        await expect(main(page).getByRole("alert")).toHaveText(t.csv.not_allowed);
        await refused(page, "removed manager, member of another shop");
      } finally {
        await other.remove();
      }
    });
  });

test("signed out: the CSV's address gives the sign-in page and no file", async ({ page }) => {
  const answer = await page.request.get(
    `/${shop.slug}/reports/sales/export?period=own&from=${shop.day()}&to=${shop.day()}`,
  );
  expect(answer.headers()["content-type"]).toContain("text/html");
  expect(answer.url()).toContain("/login");
});
