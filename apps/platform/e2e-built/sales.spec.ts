// The reports in a browser (sales plan of 23 Dec 2026, merge 2), at 375 and
// 1280 px, on the app built with the switch on against the local new stack.
// The figures of the shop are worked out by hand in sales-shop.ts.
import { readFileSync } from "node:fs";
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { localeCookie } from "../i18n/config";
import en from "../messages/en.json" with { type: "json" };
import th from "../messages/th.json" with { type: "json" };
import { asWritten } from "../tests/as-written";
import { makePeople, removePeople, type People, type Role } from "./cash-shop";
import { aroundMidnight, failing, SalesShop, slowSummary } from "./sales-shop";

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
/**
 * Opens a report and waits until it is seen. Its parts stream into a hidden
 * box first, where a test id is found and `main` has nothing yet: "not on
 * the page" would hold for that moment whatever the page says.
 */
async function go(page: Page, path = "sales") {
  await page.goto(`/${shop.slug}/reports/${path}`);
  await expect(main(page).getByRole("heading", { level: 1 })).toBeVisible();
}

/** The Dashboard as soon as it is seen: its sales may still be on their way. */
async function dashboard(page: Page) {
  await page.goto(`/${shop.slug}/dashboard`, { waitUntil: "commit" });
  await expect(main(page).getByRole("heading", { level: 1 })).toBeVisible();
}
/** The Dashboard runs off no side, and the card's targets are 44 px tall. */
async function cardFits(page: Page) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  for (const link of await page.getByTestId("sales-card").locator("a, button").all())
    expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(43.5);
}

/** The two date boxes hold what the page shows. */
async function boxes(page: Page, from: string, to: string) {
  await expect(page.getByLabel(t.period.from)).toHaveValue(from);
  await expect(page.getByLabel(t.period.to)).toHaveValue(to);
}
const inWords = (day: string) =>
  new Intl.DateTimeFormat("en", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" }).format(new Date(`${day}T00:00:00Z`));

/** Every request of the list's next rows waits for the answer given here. */
async function held(page: Page) {
  let waiting: ((what: "go" | "lose") => void)[] = [];
  let holding = true;
  await page.route("**/reports/sales**", async (route) => {
    if (!holding || route.request().method() !== "POST") return route.continue();
    const what = await new Promise<"go" | "lose">((done) => waiting.push(done));
    // The page may have given the request up meanwhile.
    await (what === "go" ? route.continue() : route.abort()).catch(() => {});
  });
  return {
    waits: () => expect.poll(() => waiting.length).toBeGreaterThan(0),
    end(what: "go" | "lose") {
      holding = false;
      for (const done of waiting) done(what);
      waiting = [];
    },
  };
}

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

    test("the date boxes hold the dates shown: by a link, by Back, and typed but not sent", async ({ browser }) => {
      await shop.today();
      await shop.expense("fuel", 240);
      await shop.expense("other", 99.5, 1);
      const { page, errors } = await shop.open(browser, "owner", width);
      const [now, before] = [shop.day(), shop.day(1)];
      for (const [report, days] of [["sales", main(page).getByTestId("sales-days")], ["cash-out", page.getByRole("region", { name: t.cashOut.byDay })]] as const) {
        await go(page, `${report}?period=own&from=${before}&to=${now}`);
        await boxes(page, before, now);
        await days.getByRole("link").last().click();
        await expect(page).toHaveURL(new RegExp(`from=${before}&to=${before}`));
        await boxes(page, before, before);
        await page.goBack();
        await expect(page).toHaveURL(new RegExp(`from=${before}&to=${now}`));
        await boxes(page, before, now);
        // Typed and not sent, then another range by a link, and Back.
        await page.getByLabel(t.period.from).fill(now);
        await days.getByRole("link").last().click();
        await boxes(page, before, before);
        await page.getByLabel(t.period.from).fill(shop.day(5));
        await page.goBack();
        await boxes(page, before, now);
        // Typed and sent: the browser itself keeps what was typed for Back.
        await page.getByLabel(t.period.from).fill(now);
        await button(page, t.period.show).click();
        await expect(page).toHaveURL(new RegExp(`from=${now}&to=${now}`));
        await boxes(page, now, now);
        await page.goBack();
        await expect(page).toHaveURL(new RegExp(`from=${before}&to=${now}`));
        await boxes(page, before, now);
        // A phone may bring back the whole page as it was left.
        await page.getByLabel(t.period.from).fill(now);
        await page.evaluate(() => dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
        await boxes(page, before, now);
      }
      expect(errors).toEqual([]);
    });

    test("cash only, on a day a deposit was kept: what is not known has no 0.00, and the file is the page's", async ({ browser }) => {
      const { somchai } = await shop.today();
      const { page, errors } = await shop.open(browser, "owner", width);
      await go(page, "sales?method=cash");
      await expect(page.getByTestId("sales-total-amount")).toHaveText("฿749.00");
      const all = main(page);
      await expect(page.getByTestId("report-filtered")).toContainText("deposits the shop kept");
      for (const gone of [t.deposits.kept, t.byMethod.bank, t.byMethod.fromDeposits, t.list.credit])
        await expect(all).not.toContainText(gone);
      await expect(page.getByTestId("sales-sums")).toContainText(/Deposits\s*฿3,000\.00\s*Without deposits the shop kept/);
      await fits(page);
      const [file] = await Promise.all([page.waitForEvent("download"), button(page, t.csv.button).click()]);
      expect(file.suggestedFilename()).toBe(`sales-${shop.day()}-to-${shop.day()}-filtered.csv`);
      const lines = readFileSync(await file.path(), "utf8").trimEnd().split("\r\n").slice(1).map((l) => l.split(","));
      expect(lines.map((l) => [l[6], l[7], l[8]]).sort()).toEqual([
        ["Cash", "-321.00", "0.00"],
        ["Cash", "0.00", "3000.00"],
        ["Cash", "1070.00", "0.00"],
      ]);
      expect(lines.some((l) => l[4] === String(somchai.number))).toBe(true);
      expect(errors).toEqual([]);
    });

    test("the next rows: failing, pressed twice, overtaken by a new period", async ({ browser }) => {
      await shop.many(120);
      const { page } = await shop.open(browser, "owner", width);
      await go(page);
      const rows = page.getByTestId("sales-row");
      const alert = main(page).getByRole("alert");
      await expect(rows).toHaveCount(50);
      await failing("platform.sales_rows(uuid, jsonb, jsonb, integer)", async (mend) => {
        for (let press = 0; press < 2; press++) {
          await button(page, t.list.more).click();
          await expect(alert).toHaveText(t.list.moreFailed);
          await expect(alert).toBeFocused();
          await expect(rows).toHaveCount(50);
          await button(page, t.list.more).focus();
        }
        await mend();
      });
      await button(page, t.list.more).dblclick();
      await expect(alert).toHaveCount(0);
      await expect(rows.nth(50).getByRole("link")).toBeFocused();
      expect([100, 120]).toContain(await rows.count());
      const numbers = await rows.locator("a").count();
      expect(numbers).toBe(await rows.count());

      // Asked for, then another period; the old list's request is lost.
      for (const end of ["lose", "go"] as const) {
        await go(page);
        await expect(rows).toHaveCount(50);
        const wait = await held(page);
        await button(page, t.list.more).click();
        await wait.waits();
        await page.getByRole("link", { name: t.period.week, exact: true }).click();
        await expect(page).toHaveURL(/period=week/);
        await expect(page.getByTestId("report-period")).not.toContainText(/^\w{3}, /);
        // The new list was asked for nothing yet.
        if (end === "go") await expect(button(page, t.list.more)).toBeEnabled();
        wait.end(end);
        await page.waitForTimeout(700);
        await expect(alert).toHaveCount(0);
        await expect(rows).toHaveCount(50);
        await button(page, t.list.more).click();
        await expect(rows).toHaveCount(100);
        await page.unrouteAll({ behavior: "ignoreErrors" });
      }
    });

    test("no answer in time is said, for the next rows and for the CSV", async ({ browser }) => {
      await shop.many(60);
      const { page } = await shop.open(browser, "owner", width);
      await page.clock.install();
      await go(page);
      await expect(page.getByTestId("sales-row")).toHaveCount(50);
      const wait = await held(page);
      await button(page, t.list.more).click();
      await wait.waits();
      await page.clock.fastForward(31_000);
      const alert = main(page).getByRole("alert");
      await expect(alert).toHaveText(t.list.noAnswer);
      await expect(alert).toBeFocused();
      // Pressed again while the first request still hangs.
      await page.unrouteAll({ behavior: "ignoreErrors" });
      await button(page, t.list.more).click();
      await expect(page.getByTestId("sales-row")).toHaveCount(60);
      await expect(alert).toHaveCount(0);
      wait.end("lose");
      await go(page);
      let asked = false;
      await page.route("**/sales/export**", () => {
        asked = true;
      });
      await button(page, t.csv.button).click();
      await expect.poll(() => asked).toBe(true);
      await page.clock.fastForward(61_000);
      await expect(alert).toHaveText(t.csv.noAnswer);
      await expect(alert).toBeFocused();
      await expect(button(page, t.csv.button)).toBeEnabled();
      await fits(page);
      await page.unrouteAll({ behavior: "ignoreErrors" });
    });

    test("open over midnight: 50 more and the CSV are still of the day on the screen", async ({ browser }) => {
      const { before, after } = aroundMidnight();
      await shop.zone(shop.cash.place, before.zone);
      await shop.many(120, 3);
      const { page, errors } = await shop.open(browser, "owner", width);
      await go(page);
      await expect(page.getByTestId("report-period")).toContainText(inWords(before.day));
      await expect(page.getByTestId("sales-row")).toHaveCount(50);
      await shop.zone(shop.cash.place, after.zone);
      await button(page, t.list.more).click();
      await expect(page.getByTestId("sales-row")).toHaveCount(100);
      const [file] = await Promise.all([page.waitForEvent("download"), button(page, t.csv.button).click()]);
      expect(file.suggestedFilename()).toBe(`sales-${before.day}-to-${before.day}.csv`);
      expect(readFileSync(await file.path(), "utf8").trimEnd().split("\r\n")).toHaveLength(121);
      // Opened anew it is the new day, which has nothing yet.
      await go(page);
      await expect(page.getByTestId("report-period")).toContainText(inWords(after.day));
      await expect(page.getByTestId("sales-row")).toHaveCount(0);
      expect(errors).toEqual([]);
    });

    test("today is the chosen location's own, and a day is over when it is over at all of them", async ({ browser }) => {
      const { before, after } = aroundMidnight();
      await shop.cash.secondPlace("Kata");
      const { rows } = await shop.run("select id from platform.locations where tenant_id = $1 and name = 'Kata'", [shop.id]);
      const kata = rows[0].id as string;
      await shop.zone(shop.cash.place, after.zone);
      await shop.zone(kata, before.zone);
      const { page, errors } = await shop.open(browser, "owner", width);
      const line = page.getByTestId("report-period");
      const over = `?period=own&from=${before.day}&to=${before.day}`;
      await go(page);
      await expect(line).toContainText(inWords(after.day));
      await expect(line).toContainText(t.period.unfinished.today);
      await expect(page.getByTestId("sales-compare")).toContainText(t.compare.note.elsewhere);
      for (const report of ["sales", "cash-out"]) {
        await go(page, `${report}?place=${kata}`);
        await expect(line).toContainText(inWords(before.day));
        await expect(line).toContainText(t.period.unfinished.today);
        // Yesterday here, still today at Kata.
        await go(page, report + over);
        await expect(line).toContainText(t.period.unfinished.elsewhere);
        await fits(page);
        await go(page, `${report}${over}&place=${shop.cash.place}`);
        await expect(line).toContainText(inWords(before.day));
        await expect(line).not.toContainText("not finished");
      }
      expect(errors).toEqual([]);
    });

    test("the Dashboard's sales are the page's, today and this month, and over midnight", async ({ browser }) => {
      const { before, after } = aroundMidnight();
      await shop.cash.secondPlace("Kata");
      const { rows } = await shop.run("select id from platform.locations where tenant_id = $1 and name = 'Kata'", [shop.id]);
      const kata = rows[0].id as string;
      // Two time zones: midnight has not come here yet, and has at Kata.
      await shop.zone(shop.cash.place, before.zone);
      await shop.zone(kata, after.zone);
      const { id } = await shop.order("Anna Smith");
      await shop.row({ order: id, kind: "payment", method: "cash", baht: 1070, vat: 70 });
      const there = await shop.order("Ben Meyer");
      await shop.rentedAt(there.id, kata);
      await shop.row({ order: there.id, kind: "payment", method: "card", baht: 535, vat: 35 });
      const { page, errors } = await shop.open(browser, "manager", width);
      /** What the card shows of a period is what the page it leads to shows. */
      const agrees = async (name: string, period: string, day: string) => {
        await dashboard(page);
        const link = page.getByTestId("sales-card").getByRole("link", { name });
        const figure = link.getByTestId("sales-card-amount");
        await expect(figure).toHaveText(/^฿[\d,]+\.\d\d$/);
        const shown = await figure.textContent();
        await link.click();
        await page.waitForURL(`**/reports/sales${period}`);
        await expect(page.getByTestId("sales-total-amount")).toHaveText(shown!);
        await expect(page.getByTestId("report-period")).toContainText(inWords(day));
        return shown;
      };
      expect(await agrees(t.period.today, "", before.day)).toBe("฿1,070.00");
      await agrees(t.period.month, "?period=month", before.day);
      await shop.zone(shop.cash.place, after.zone);
      // The day after: Kata's payment is of this day, the other one of the day before.
      expect(await agrees(t.period.today, "", after.day)).toMatch(/^฿(535|1,605)\.00$/);
      await agrees(t.period.month, "?period=month", after.day);
      expect(errors).toEqual([]);
    });

    test("the Dashboard doesn't wait for its sales, and says when they can't be read", async ({ browser }) => {
      await shop.today();
      const { page } = await shop.open(browser, "owner", width);
      const card = page.getByTestId("sales-card");
      const amounts = card.getByTestId("sales-card-amount");
      await slowSummary(4, async () => {
        await dashboard(page);
        await expect(page.getByRole("tablist")).toBeVisible();
        await expect(page.getByTestId("cash-card")).toBeVisible();
        // Its place is kept, with no figure, while the rest is there.
        await expect(card).toBeVisible();
        expect(await amounts.count()).toBe(0);
        const height = (await card.boundingBox())!.height;
        await expect(amounts.first()).toHaveText("฿4,173.00");
        expect(Math.abs((await card.boundingBox())!.height - height)).toBeLessThan(2);
      });
      await failing("platform.sales_summary(uuid,jsonb)", async (mend) => {
        await dashboard(page);
        await expect(card.getByRole("alert")).toHaveText([t.card.failed, t.card.failed]);
        await expect(amounts).toHaveCount(0);
        await expect(card).not.toContainText("0.00");
        await expect(page.getByRole("tablist")).toBeVisible();
        await cardFits(page);
        await mend();
        await card.getByRole("button", { name: t.tryAgain, exact: true }).click();
        await expect(amounts.first()).toHaveText("฿4,173.00");
        await expect(card.getByRole("heading")).toBeFocused();
      });
      await cardFits(page);
    });

    test("long names without a space wrap", async ({ browser }) => {
      const long = "Grand".repeat(14);
      await shop.cash.secondPlace(long);
      const { rows } = await shop.run("select id from platform.locations where tenant_id = $1 and name = $2", [shop.id, long]);
      const place = rows[0].id as string;
      const { id } = await shop.order(`${"long.address.".repeat(6)}@example.com`);
      await shop.rentedAt(id, place);
      await shop.row({ order: id, kind: "payment", method: "cash", baht: 1070, vat: 70 });
      await shop.charge(id, 5500, -1);
      await shop.expense("fuel", 240);
      const { page, errors } = await shop.open(browser, "owner", width);
      for (const path of ["sales", `sales?place=${place}`, "owed", `owed?place=${place}`, "cash-out", `cash-out?place=${place}`]) {
        await go(page, path);
        await expect(main(page)).toContainText(long);
        // By name first: which part it is.
        expect(
          await main(page).evaluate((el) =>
            [...el.querySelectorAll<HTMLElement>("*")]
              .filter((e) => e.checkVisibility() && e.getBoundingClientRect().right > window.innerWidth + 0.5)
              .map((e) => `${e.tagName} ${e.textContent?.slice(0, 40)}`),
          ),
          path,
        ).toEqual([]);
        await fits(page);
      }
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
      await go(page, `sales?drawer=${shop.id}`);
      const box = page.getByRole("region", { name: t.cash.title });
      await expect(box).toContainText(t.problem.not_found);
      await expect(box).not.toContainText("฿");
      await box.getByRole("link", { name: "Kata" }).click();
      await expect(side).toContainText(/This report\s*฿749\.00/);
      await go(page, "owed?place=x");
      await main(page).getByRole("link", { name: t.problem.clearOwed, exact: true }).click();
      await expect(page).toHaveURL(/\/reports\/owed$/);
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
        // The total on the page, in the CSV and in satang: a page's answer is
        // full of ids and files' hashes, which can hold 4173 too.
        const total = asWritten("4,173.00", "4173.00", "4,173", "4173", "417300");
        const refused = async (page: Page, who: string) => {
          for (const path of ["reports", "reports/sales", "reports/owed", "reports/cash-out"]) {
            const answer = await page.request.get(`/${shop.slug}/${path}`);
            const body = await answer.text();
            expect(body, `${who} ${path}`).toContain("NEXT_HTTP_ERROR_FALLBACK;404");
            expect(body, `${who} ${path}`).not.toMatch(total);
            expect(body, `${who} ${path}`).not.toMatch(/Anna Smith|report-period|owed-total|cash-out-total/);
            await page.goto(`/${shop.slug}/${path}`);
            await expect(page.getByRole("heading", { name: en.NotFound.title })).toBeVisible();
          }
          const file = await page.request.get(`/${shop.slug}/${csv}`, { maxRedirects: 0 });
          expect(file.status(), `${who} CSV`).toBe(404);
          const text = await file.text();
          expect(text, `${who} CSV`).not.toMatch(total);
          expect(text, `${who} CSV`).not.toContain("Patong");
        };
        for (const role of ["staff", "mechanic", "driver"] as Role[]) {
          const { page } = await shop.open(browser, role, width);
          for (const at of ["dashboard", "me"]) {
            await page.goto(`/${shop.slug}/${at}`);
            await expect(main(page)).toBeVisible();
            await expect(page.locator('a[href*="/reports"]')).toHaveCount(0);
            await expect(page.getByTestId("sales-card")).toHaveCount(0);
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

test("another shop's place and person in the CSV's address bring nothing of that shop", async ({ browser }) => {
  await shop.today();
  const other = await SalesShop.make(people!);
  try {
    const { id } = await other.order("Secret Customer");
    await other.row({ order: id, kind: "payment", method: "cash", baht: 9999, vat: 0, by: "mechanic" });
    // Only the other shop's from here on.
    await shop.run("delete from platform.memberships where tenant_id = $1 and role = 'mechanic'", [shop.id]);
    const { page } = await shop.open(browser, "owner", 1280);
    const csv = (more: string) =>
      page.request.get(`/${shop.slug}/reports/sales/export?period=own&from=${shop.day()}&to=${shop.day()}&${more}`);
    const place = await csv(`place=${other.cash.place}`);
    expect(place.status()).toBe(404);
    expect(await place.json()).toEqual({ reason: "not_found" });
    const person = await csv(`who=${people!.mechanic.id}`);
    expect(person.headers()["x-report-rows"]).toBe("0");
    const text = await person.text();
    expect(text.trimEnd().split("\r\n")).toHaveLength(1);
    expect(text).not.toContain("9999");
    const twice = await csv("method=cash&method=card");
    expect(twice.status()).toBe(400);
  } finally {
    await other.remove();
  }
});

test("signed out: the CSV's address gives the sign-in page and no file", async ({ page }) => {
  const answer = await page.request.get(
    `/${shop.slug}/reports/sales/export?period=own&from=${shop.day()}&to=${shop.day()}`,
  );
  expect(answer.headers()["content-type"]).toContain("text/html");
  expect(answer.url()).toContain("/login");
});
