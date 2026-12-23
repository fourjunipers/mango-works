// The Cash page and the daily close in a browser (SPEC › Daily close;
// docs/phase-1b-plan.md §11, §12), at 375 and 1280 px, on the app built with
// the switch on against the local new stack. Every test has a shop of its
// own (cash-shop.ts), so none meets another's drawer. The arithmetic of
// every example is in tests/db/cash-screens.test.ts; here a person does it.
import {
  expect as baseExpect,
  test,
  type Locator,
  type Page,
} from "@playwright/test";
import { localeCookie } from "../i18n/config";
import messagesEn from "../messages/en.json" with { type: "json" };
import messages from "../messages/th.json" with { type: "json" };
import {
  CashShop,
  makePeople,
  removePeople,
  thb,
  type People,
} from "./cash-shop";

const th = messages.Cash;
const expect = baseExpect.configure({ timeout: 15_000 });

let people: People | undefined;
let shop: CashShop;
test.beforeAll(async ({ browser }, { project }) => {
  people = await makePeople(browser, project.use.baseURL!);
});
test.afterAll(async () => {
  await removePeople(people);
});
test.beforeEach(async () => {
  shop = await CashShop.make(people!);
});
test.afterEach(async () => {
  await shop?.remove();
});

const box = (page: Page, name: string | RegExp) =>
  page.getByRole("textbox", { name });
const button = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
const drawer = (page: Page) => page.getByTestId("drawer-now");
const main = (page: Page) => page.getByRole("main");

async function fits(page: Page) {
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
    "nothing runs off the side",
  ).toBeLessThanOrEqual(0);
}
async function cash(page: Page) {
  await page.goto(`/${shop.slug}/cash`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Cash drawer" }),
  ).toBeVisible();
}
async function startClose(page: Page) {
  await page.getByRole("link", { name: "Close the day" }).click();
  await expect(
    page.getByRole("heading", { level: 1, name: /^Close / }),
  ).toBeVisible();
}
/** A person reads what changed first: no press counts for half a second. */
const settled = (page: Page) => page.waitForTimeout(600);
async function collect(page: Page, baht: string, by?: string) {
  await button(page, "Collect cash").click();
  await box(page, "Amount").fill(baht);
  if (by)
    await page.getByLabel("Who took the cash").selectOption({ label: by });
}

for (const width of [375, 1280])
  test.describe(`${width} px`, () => {
    test("the first close ever: the float is typed, the transfer is not in the drawer", async ({
      browser,
    }) => {
      const first = await shop.paid(900);
      await shop.paid(1500);
      await shop.paid(2000, "transfer");
      await shop.refunded(first, 300);
      const { page, errors } = await shop.open(browser, "staff", width);
      await cash(page);
      await expect(main(page)).toContainText(
        "Not known before the first close",
      );
      await expect(main(page)).toContainText("Transfer");
      await fits(page);
      await startClose(page);
      // Nothing typed: the first empty box is asked for, and has the focus.
      await button(page, "Close the day").click();
      await expect(box(page, "Opening float")).toBeFocused();
      await box(page, "Opening float").fill("3000");
      await expect(main(page)).toContainText(/Expected in the drawer\s*฿5,100/);
      await box(page, "Cash counted in the drawer").fill("5100");
      await expect(page.getByTestId("difference")).toHaveText("No difference");
      await fits(page);
      await button(page, "Close the day").click();
      await expect(page).toHaveURL(/\/cash\/closes\/[0-9a-f-]{36}$/);
      await expect(page.getByTestId("close-difference")).toHaveText(
        "No difference",
      );
      await expect(main(page)).toContainText(/Cash refunds.*−฿300/);
      await fits(page);
      expect(errors).toEqual([]);
      expect(
        await shop.one(
          "select expected_cash::int v from platform.cash_closes where tenant_id = $1",
        ),
      ).toBe(thb(5100));
    });

    test("a difference needs a note, and is said in words", async ({
      browser,
    }) => {
      await shop.closedYesterday(7200);
      const paid = await shop.paid(1200);
      await shop.refunded(paid, 400);
      const { page, errors } = await shop.open(browser, "staff", width);
      await cash(page);
      await button(page, "Cash paid out").click();
      await box(page, "Amount").fill("250");
      await page.getByText("Fuel", { exact: true }).click();
      await box(page, "What was bought or paid").fill("Van fuel");
      await button(page, "Record").click();
      await expect(page.getByTestId("cash-notice")).toHaveText("Recorded.");
      await expect(drawer(page)).toHaveText("฿7,750");
      await startClose(page);
      await box(page, "Cash counted in the drawer").fill("7730");
      await expect(page.getByTestId("difference")).toHaveText("฿20 short");
      await button(page, "Close the day").click();
      await expect(main(page)).toContainText("A note is needed.");
      await expect(box(page, /^Note/)).toBeFocused();
      // Cash comes in while Nok is counting: nothing typed is lost.
      await shop.paid(50);
      await box(page, /^Note/).fill("Wrong change given");
      await button(page, "Close the day").click();
      const moved = page.getByTestId("figures-changed");
      await expect(moved).toContainText(/Cash received\s*฿1,200\s*฿1,250/);
      await expect(box(page, "Cash counted in the drawer")).toHaveValue("7730");
      await expect(page.getByTestId("difference")).toHaveText("฿70 short");
      await fits(page);
      await box(page, "Cash counted in the drawer").fill("7780");
      await settled(page);
      await button(page, "Close the day").click();
      await expect(page.getByTestId("close-difference")).toHaveText(
        "฿20 short",
      );
      await expect(main(page)).toContainText("Wrong change given");
      await expect(main(page)).toContainText(/Expected in the drawer\s*฿7,800/);
      await page.getByRole("link", { name: "Past closes" }).click();
      await expect(main(page).getByRole("listitem")).toHaveCount(2);
      await fits(page);
      expect(errors).toEqual([]);
    });

    test("collect and close: 2,000 + 9,000 − 8,000 + 4,000 = 7,000", async ({
      browser,
    }) => {
      await shop.closedYesterday(2000);
      await shop.paid(9000);
      const { page, errors } = await shop.open(browser, "staff", width);
      await cash(page);
      await expect(drawer(page)).toHaveText("฿11,000");
      await collect(page, "11001");
      await expect(page.getByRole("dialog")).toContainText(
        "More than the ฿11,000 expected in the drawer.",
      );
      await box(page, "Amount").fill("8000");
      await button(page, "Record").click();
      await expect(page.getByRole("dialog")).toContainText(
        "Choose who took it.",
      );
      await page
        .getByLabel("Who took the cash")
        .selectOption({ label: "Mark" });
      await fits(page);
      await button(page, "Record").click();
      await expect(drawer(page)).toHaveText("฿3,000");
      await shop.paid(4000);
      await button(page, "Refresh").click();
      await expect(drawer(page)).toHaveText("฿7,000");
      await page.getByText("Cash collected", { exact: false }).first().click();
      await expect(main(page)).toContainText("Taken by Mark");
      await startClose(page);
      await expect(main(page)).toContainText(/Expected in the drawer\s*฿7,000/);
      await box(page, "Cash counted in the drawer").fill("7000");
      await box(page, "Taken out now (optional)").fill("5000");
      await expect(main(page)).toContainText(
        "฿8,000 of collected cash is already recorded.",
      );
      await expect(main(page)).toContainText(/Left as the next float\s*฿2,000/);
      await button(page, "Not the same money: close the day").click();
      await expect(page.getByTestId("close-difference")).toHaveText(
        "No difference",
      );
      // After the close: is it the 5,000 again? Staff ask the owner.
      await cash(page);
      await expect(drawer(page)).toHaveText("฿2,000");
      await collect(page, "500", "Mark");
      await expect(page.getByRole("dialog")).toContainText(
        "Was it already entered as taken out at closing?",
      );
      await expect(page.getByRole("dialog")).toContainText(
        "Ask the owner or a manager to reopen today's close.",
      );
      await button(page, "Not entered yet: record it").click();
      await expect(drawer(page)).toHaveText("฿1,500");
      expect(errors).toEqual([]);
    });

    test("the owner tells two staff: the second one sees it is already there", async ({
      browser,
    }) => {
      await shop.closedYesterday(2000);
      await shop.paid(9000);
      const nok = await shop.open(browser, "staff", width);
      const ploy = await shop.open(browser, "manager", width);
      await cash(nok.page);
      await cash(ploy.page);
      const listed = nok.page.getByTestId("collected-today");
      // Nok has the form open, with nothing collected yet...
      await collect(nok.page, "8000", "Mark");
      await expect(listed).toHaveCount(0);
      await expect(nok.page.getByRole("dialog")).toContainText(
        messagesEn.Cash.form.oneEntry,
      );
      // ...when Ploy records the owner's 8,000.
      await collect(ploy.page, "8000", "Mark");
      await button(ploy.page, "Record").click();
      await expect(drawer(ploy.page)).toHaveText("฿3,000");
      await button(nok.page, "Record").click();
      await expect(nok.page.getByRole("dialog")).toContainText(
        "Cash was collected while this form was open.",
      );
      await expect(listed).toContainText(
        /฿8,000 taken by Mark \d\d:\d\d, recorded by Ploy/,
      );
      await expect(box(nok.page, "Amount")).toHaveValue("8000");
      await fits(nok.page);
      const count = () =>
        shop.one(
          "select count(*)::int v from platform.cash_collections where tenant_id = $1",
        );
      expect(await count()).toBe(1);
      // Another amount is another collection: it goes through.
      await box(nok.page, "Amount").fill("500");
      await settled(nok.page);
      await button(nok.page, "Record").click();
      await expect(drawer(nok.page)).toHaveText("฿2,500");
      expect(await count()).toBe(2);
      // Ploy's page is old by now: opening the form reads it again.
      await button(ploy.page, "Collect cash").click();
      await expect(
        ploy.page.getByTestId("collected-today").getByRole("listitem"),
      ).toHaveCount(2);
      await button(ploy.page, "Back").click();
      await button(ploy.page, "Cash paid out").click();
      await expect(ploy.page.getByRole("dialog")).toContainText(
        messagesEn.Cash.form.oneEntry,
      );
      await fits(ploy.page);
      expect([...nok.errors, ...ploy.errors]).toEqual([]);
    });

    test("paid out and voided; a second tap after no answer finds it voided", async ({
      browser,
    }) => {
      await shop.closedYesterday(2000);
      const { page } = await shop.open(browser, "owner", width);
      await cash(page);
      // The answer to the first tap is lost on the way back.
      let lost = false;
      await page.route(`**/${shop.slug}/cash*`, async (route) => {
        if (route.request().method() === "POST" && !lost) {
          lost = true;
          await route.fetch();
          return route.abort();
        }
        return route.continue();
      });
      await collect(page, "500");
      await button(page, "Record").click();
      await expect(page.getByRole("dialog")).toContainText(
        "No answer came back",
      );
      await expect(box(page, "Amount")).toHaveValue("500");
      expect(
        await shop.one(
          "select count(*)::int v from platform.cash_collections where tenant_id = $1",
        ),
      ).toBe(1);
      // Meanwhile someone else voids it.
      const other = await shop.open(browser, "manager", width);
      await cash(other.page);
      await expect(drawer(other.page)).toHaveText("฿1,500");
      await other.page
        .getByText("Cash collected", { exact: false })
        .first()
        .click();
      await button(other.page, "Void").click();
      await button(other.page, "Void it").click();
      await expect(other.page.getByRole("dialog")).toContainText(
        "Fill this in.",
      );
      await box(other.page, "Why is it voided?").fill("Put back");
      await button(other.page, "Void it").click();
      await expect(other.page.getByTestId("cash-notice")).toHaveText("Voided.");
      await expect(drawer(other.page)).toHaveText("฿2,000");

      await button(page, "Record").click();
      await expect(page.getByTestId("cash-notice")).toContainText(
        /Already recorded at \d\d:\d\d, and voided since/,
      );
      await expect(main(page)).toContainText("Voided today");
      await expect(main(page)).toContainText(/by Ploy: Put back/);
      await expect(drawer(page)).toHaveText("฿2,000");
      expect(
        await shop.one(
          "select count(*)::int v from platform.cash_collections where tenant_id = $1",
        ),
      ).toBe(1);
      await fits(page);
    });

    test("reopen and close again: what was taken out is counted once", async ({
      browser,
    }) => {
      await shop.closedYesterday(7750);
      const { page, errors } = await shop.open(browser, "owner", width);
      await page.goto(`/${shop.slug}/cash/close?place=${shop.place}`);
      await box(page, "Cash counted in the drawer").fill("7730");
      await box(page, /^Note/).fill("Wrong change given");
      await box(page, "Taken out now (optional)").fill("6000");
      await button(page, "Close the day").click();
      await expect(page.getByTestId("close-difference")).toHaveText(
        "฿20 short",
      );
      await shop.paid(300);
      await cash(page);
      await expect(main(page)).toContainText(
        /Closed \d\d:\d\d by Mark: ฿20 short/,
      );
      await expect(drawer(page)).toHaveText("฿2,030");
      await button(page, "Reopen today's close").click();
      await box(page, "Why is it reopened?").fill("Late cash");
      await button(page, "Reopen").click();
      await expect(page.getByTestId("cash-notice")).toContainText("Reopened.");
      await expect(drawer(page)).toHaveText("฿2,050");
      await startClose(page);
      await expect(box(page, "Already taken out")).toHaveValue("6000");
      await box(page, "Already taken out").fill("6001");
      await expect(main(page)).toContainText("Not more than the ฿6,000");
      await box(page, "Already taken out").fill("6000");
      await box(page, "Cash counted in the drawer").fill("2030");
      await expect(page.getByTestId("difference")).toHaveText("฿20 short");
      await box(page, /^Note/).fill("Wrong change given");
      await fits(page);
      await button(page, "Close the day").click();
      await expect(main(page)).toContainText(/Counted\s*฿8,030/);
      await expect(main(page)).toContainText(/Left as the next float\s*฿2,030/);
      await page.getByRole("link", { name: "Past closes" }).click();
      await expect(main(page)).toContainText(
        /Reopened \d\d:\d\d by Mark: Late cash/,
      );
      expect(errors).toEqual([]);
    });

    test("another float needs a note and is said in words, and a day closed meanwhile is not closed twice", async ({
      browser,
    }) => {
      await shop.closedYesterday(1900);
      const { page, errors } = await shop.open(browser, "staff", width);
      const other = await shop.open(browser, "manager", width);
      for (const p of [page, other.page]) {
        await cash(p);
        await startClose(p);
        await expect(box(p, "Opening float")).toHaveValue("1900");
      }
      // The float is changed: said in words. The till still matches its own
      // count, and the difference stays "No difference".
      await box(page, "Opening float").fill("1850");
      await expect(main(page)).toContainText(
        "The opening float is ฿50 less than the last close left. Add a note.",
      );
      await box(page, "Cash counted in the drawer").fill("1850");
      await expect(page.getByTestId("difference")).toHaveText("No difference");
      await button(page, "Close the day").click();
      await expect(main(page)).toContainText("A note is needed.");
      await expect(box(page, /^Note/)).toBeFocused();
      await fits(page);
      expect(
        await shop.one(
          "select count(*)::int v from platform.cash_closes where tenant_id = $1",
        ),
        "only yesterday's",
      ).toBe(1);
      await box(page, /^Note/).fill("Coins to the van");
      await box(other.page, "Opening float").fill("2000");
      await box(other.page, "Cash counted in the drawer").fill("2000");
      await expect(main(other.page)).toContainText(
        "The opening float is ฿100 more than the last close left. Add a note.",
      );
      await box(other.page, /^Note/).fill("Coins added");
      await button(other.page, "Close the day").click();
      await expect(other.page.getByTestId("close-difference")).toHaveText(
        "No difference",
      );
      await expect(main(other.page)).toContainText(
        "฿100 more float than the last close had left.",
      );
      await expect(main(other.page)).toContainText("Coins added");
      // Nok sends the older form: refused, with who closed it and when.
      await button(page, "Close the day").click();
      await expect(main(page)).toContainText(
        /Closed at \d\d:\d\d by Ploy\. Nothing was saved\./,
      );
      expect(
        await shop.one(
          `select count(*)::int v from platform.cash_closes
           where tenant_id = $1 and opening_float <> ${thb(1900)}`,
        ),
      ).toBe(1);
      expect(errors).toEqual([]);
      expect(other.errors).toEqual([]);
    });

    test("two quick taps close once and reopen once; then another float than the reopened close's needs a note", async ({
      browser,
    }) => {
      const { page, errors } = await shop.open(browser, "owner", width);
      let sent = 0;
      page.on("request", (r) => {
        if (r.method() === "POST" && r.headers()["next-action"]) sent++;
      });
      // Both taps land before the page can draw the button as busy.
      const tapTwice = (name: string) =>
        button(page, name).evaluate((b: HTMLElement) => {
          b.click();
          b.click();
        });
      await cash(page);
      await startClose(page);
      await box(page, "Opening float").fill("1900");
      await box(page, "Cash counted in the drawer").fill("1900");
      await tapTwice("Close the day");
      await expect(page.getByTestId("close-difference")).toBeVisible();
      await page.waitForLoadState("networkidle");
      expect.soft(sent, "one close is sent").toBe(1);
      await cash(page);
      await button(page, "Reopen today's close").click();
      await box(page, "Why is it reopened?").fill("Late cash");
      sent = 0;
      await tapTwice("Reopen");
      await expect(page.getByTestId("cash-notice")).toContainText("Reopened.");
      await page.waitForLoadState("networkidle");
      expect.soft(sent, "one reopen is sent").toBe(1);
      await startClose(page);
      await expect(box(page, "Opening float")).toHaveValue("1900");
      await box(page, "Opening float").fill("1400");
      await box(page, "Cash counted in the drawer").fill("1400");
      await expect(main(page)).toContainText(
        "The opening float is ฿500 less than the float of the close that was reopened. Add a note.",
      );
      await expect(page.getByTestId("difference")).toHaveText("No difference");
      await button(page, "Close the day").click();
      await expect(box(page, /^Note/)).toBeFocused();
      await fits(page);
      await box(page, /^Note/).fill("Owner took 500");
      await button(page, "Close the day").click();
      await expect(main(page)).toContainText("Owner took 500");
      expect(errors).toEqual([]);
    });

    test.describe("the half second after a button's meaning changed", () => {
      /**
       * Presses "label", waits for `changed`, then presses again at once,
       * by tap and by Enter, and once more after the pause. The page's clock
       * stands still meanwhile, so a slow machine is never too late.
       */
      async function late(
        page: Page,
        label: string,
        after: string,
        changed: Locator,
      ) {
        let sent = 0;
        page.on("request", (r) => {
          if (r.method() === "POST" && r.headers()["next-action"]) sent++;
        });
        await page.clock.install();
        await page.clock.pauseAt(Date.now() + 1000);
        // Not click(): it waits for a frame, and the clock stands still.
        await button(page, label).focus();
        await page.keyboard.press("Enter");
        await expect(changed).toBeVisible();
        const again = button(page, after);
        await expect(again).toBeEnabled();
        await expect(again).toBeFocused();
        const looks = await again.evaluate((b) => b.outerHTML);
        sent = 0;
        await again.evaluate((b: HTMLElement) => b.click());
        await page.keyboard.press("Enter");
        await page.waitForTimeout(700);
        expect(sent, "the late second press sends nothing").toBe(0);
        expect(await again.evaluate((b) => b.outerHTML)).toBe(looks);
        await expect(again).toBeFocused();
        await page.clock.runFor(501);
        await page.keyboard.press("Enter");
        await expect.poll(() => sent, "after the pause it is sent").toBe(1);
        await page.clock.resume();
      }
      const collections = () =>
        shop.one(
          "select count(*)::int v from platform.cash_collections where tenant_id = $1",
        );

      test("Collect cash, the day closed meanwhile", async ({ browser }) => {
        await shop.closedYesterday(2000);
        const { page, errors } = await shop.open(browser, "staff", width);
        const other = await shop.open(browser, "manager", width);
        await cash(page);
        await collect(page, "500", "Mark");
        await cash(other.page);
        await startClose(other.page);
        await box(other.page, "Cash counted in the drawer").fill("2000");
        await button(other.page, "Close the day").click();
        await expect(other.page.getByTestId("close-difference")).toBeVisible();
        await late(
          page,
          "Record",
          "Not entered yet: record it",
          page.getByText("Was it already entered as taken out at closing?"),
        );
        await expect(drawer(page)).toHaveText("฿1,500");
        expect(await collections()).toBe(1);
        expect(errors).toEqual([]);
      });

      test("Collect cash, a colleague's collection just listed", async ({
        browser,
      }) => {
        await shop.closedYesterday(9000);
        const { page, errors } = await shop.open(browser, "staff", width);
        const other = await shop.open(browser, "manager", width);
        await cash(page);
        await collect(page, "500", "Mark");
        await cash(other.page);
        await collect(other.page, "8000", "Mark");
        await button(other.page, "Record").click();
        await expect(drawer(other.page)).toHaveText("฿1,000");
        await late(
          page,
          "Record",
          "Record",
          page.getByTestId("collected-today"),
        );
        await expect(drawer(page)).toHaveText("฿500");
        expect(await collections()).toBe(2);
        expect(errors).toEqual([]);
      });

      test("the close, the figures changed and a note typed", async ({
        browser,
      }) => {
        await shop.closedYesterday(2000);
        const { page, errors } = await shop.open(browser, "staff", width);
        await cash(page);
        await startClose(page);
        await box(page, "Cash counted in the drawer").fill("1980");
        await box(page, /^Note/).fill("Wrong change given");
        await shop.paid(300);
        await late(
          page,
          "Close the day",
          "Close the day",
          page.getByTestId("figures-changed"),
        );
        await expect(page.getByTestId("close-difference")).toHaveText(
          "฿320 short",
        );
        expect(errors).toEqual([]);
      });
    });

    test("the Dashboard's card is the default location's, named once there are two", async ({
      browser,
    }) => {
      await shop.closedYesterday(7000);
      const { page, errors } = await shop.open(browser, "staff", width);
      const heading = page.getByTestId("cash-card").getByRole("heading");
      await page.goto(`/${shop.slug}/dashboard`);
      await expect(heading).toHaveText("Cash drawer");
      // Before Patong by name, but not the default.
      await shop.secondPlace("Kata");
      await page.reload();
      await expect(heading).toHaveText("Cash drawer · Patong");
      const card = page.getByTestId("cash-card");
      await expect(card).toContainText("฿7,000");
      await expect(card).not.toContainText("Kata");
      await fits(page);
      await card.getByRole("link").click();
      await expect(page).toHaveURL(new RegExp(`place=${shop.place}`));
      await expect(drawer(page)).toHaveText("฿7,000");
      expect(errors).toEqual([]);
    });

    test("in Thai and by keyboard: collect cash, then close the day", async ({
      browser,
    }) => {
      await shop.closedYesterday(2000);
      const { page, errors } = await shop.open(browser, "owner", width);
      await page
        .context()
        .addCookies([
          { name: localeCookie, value: "th", url: new URL(page.url()).origin },
        ]);
      await page.goto(`/${shop.slug}/cash`);
      await expect(drawer(page)).toHaveText("฿2,000");
      await button(page, th.actions.collect).press("Enter");
      // Enter in the amount never records; the button does.
      const amount = box(page, th.form.amount);
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.keyboard.press("Tab");
      await expect(amount).toBeFocused();
      await page.keyboard.type("500");
      await page.keyboard.press("Enter");
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(amount).toHaveValue("500");
      await fits(page);
      await button(page, th.form.record).press("Enter");
      await expect(drawer(page)).toHaveText("฿1,500");
      await page.getByRole("link", { name: th.actions.close }).press("Enter");
      await box(page, th.close.count).fill("1550");
      await expect(page.getByTestId("difference")).toHaveText("เกิน ฿50");
      await page.keyboard.press("Tab");
      await expect(box(page, th.close.note)).toBeFocused();
      await page.keyboard.type("ทอนเงินผิด");
      await fits(page);
      await button(page, th.close.submit).press("Enter");
      await expect(page.getByTestId("close-difference")).toHaveText("เกิน ฿50");
      await expect(main(page)).toContainText("ทอนเงินผิด");
      await fits(page);
      expect(errors).toEqual([]);
    });

    test("each role: owner, manager and staff have a way in, a mechanic and a driver none", async ({
      browser,
    }) => {
      await shop.closedYesterday(2000);
      for (const role of ["owner", "manager", "staff"] as const) {
        const { page, errors } = await shop.open(browser, role, width);
        await page.goto(`/${shop.slug}/dashboard`);
        const card = page.getByTestId("cash-card");
        await expect(card).toContainText("฿2,000");
        await expect(card).toContainText("Not closed yet today");
        await card.getByRole("link").click();
        await expect(drawer(page)).toHaveText("฿2,000");
        for (const name of ["Cash paid out", "Collect cash"])
          await expect(button(page, name)).toBeVisible();
        expect(errors, role).toEqual([]);
        await page.context().close();
      }
      for (const role of ["mechanic", "driver"] as const) {
        const { page } = await shop.open(browser, role, width);
        await page.goto(`/${shop.slug}/dashboard`);
        await expect(
          page.getByRole("heading", { level: 1, name: "What's coming up" }),
        ).toBeVisible();
        await expect(page.getByTestId("cash-card")).toHaveCount(0);
        await expect(page.locator('a[href*="/cash"]')).toHaveCount(0);
        for (const path of ["cash", "cash/close", "cash/closes"]) {
          await page.goto(`/${shop.slug}/${path}`);
          await expect(page).toHaveURL(/\/(dashboard|maintenance)$/);
        }
        await page.context().close();
      }
    });
  });
