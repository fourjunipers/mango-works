// Money whose answer is lost on the way, on the order page and in the Cash
// page's forms (lib/lost-answer.ts): the dialog shows what was sent, sends
// the very same again, and the books hold it once. The connection is cut
// here after the shop's system has done the work, or before it hears of it.
import { randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Locator, type Page, type Route } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { CashShop, makePeople, removePeople, thb, type People } from "./cash-shop";
import { moneyWindow, openMoney, pressMoney } from "../e2e/take-money";

const expect = baseExpect.configure({ timeout: 15_000 });
const WORDS =
  "No answer came back. It may have been saved already. Pressing again never saves it twice.";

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

const rows = <T extends object>(text: string, values: unknown[]) =>
  withLocalStackDb(async (c) => (await c.query<T>(text, values)).rows);

/** A booked order that owes this much, on a charge of its own. */
async function owing(baht: number) {
  const { order } = await shop.paid(100);
  await rows(
    `insert into platform.order_charges (tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, snapshot)
     values ($1, $2, 'booking', 'THB', now(), now(), $3, 0, '{}')`,
    [shop.id, order, thb(baht + 100)],
  );
  return order;
}
/** ฿1,000 paid the rental, ฿500 an added item; the rental then costs ฿400 less: the credit is the first payment's. */
async function creditOfTheFirst() {
  const { order, payment } = await shop.paid(1000);
  const charge = async (kind: string, baht: number, snapshot = "{}") =>
    (
      await rows<{ id: string }>(
        `insert into platform.order_charges (tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, snapshot)
         values ($1, $2, $3, 'THB', now(), now(), $4, 0, $5) returning id`,
        [shop.id, order, kind, thb(baht), snapshot],
      )
    )[0].id;
  const rental = await charge("booking", 1000);
  await charge("addition", 500);
  const [{ answer }] = await rows<{ answer: { payment_id: string } }>(
    "select platform_private.record_payment($1, $2, false) answer",
    [
      shop.id,
      { order_id: order, kind: "payment", amount: thb(500), method: "cash", source: "system", received_at: new Date().toISOString() },
    ],
  );
  await charge("difference", -400, JSON.stringify({ difference_of: [rental] }));
  return { order, first: payment, second: answer.payment_id };
}
const refundOf = (order: string) =>
  rows<{ amount: number; of: string }>(
    "select amount::int amount, refunds_payment_id of from platform.payments where order_id = $1 and kind = 'refund'",
    [order],
  );
/** ฿300 back, of the payment that did not pay for it. */
async function refundTheOther(page: Page, second: string) {
  await button(page, "Refund").first().click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Amount").fill("300");
  await dialog.locator("#refund-payment").selectOption(second);
  await button(dialog, "Record refund").click();
  return dialog;
}

/** The order's ledger rows since the ฿100 it was made with. */
const booked = (order: string) =>
  rows<{ kind: string; amount: number; key: string }>(
    `select kind, amount::int amount, idempotency_key key from platform.payments
      where order_id = $1 and idempotency_key is not null order by received_at, id`,
    [order],
  );
const amounts = async (order: string) => (await booked(order)).map((p) => [p.kind, p.amount]);

/** The shop's system does it, and the answer is lost on the way. */
const answerLost = async (route: Route) => {
  await route.fetch();
  await route.abort("failed");
};
/** The connection drops before the shop's system hears of it. */
const neverSent = (route: Route) => route.abort("failed");
/** On its way until `go()`, then `then`. */
function onItsWay(then: (route: Route) => Promise<void>) {
  let go = () => {};
  const wait = new Promise<void>((done) => (go = done));
  return {
    go: () => go(),
    handle: async (route: Route) => {
      await wait;
      await then(route);
    },
  };
}
/** What becomes of each press that sends money, one after the other; then all go through. */
async function onMoney(page: Page, ...each: ((route: Route) => Promise<void>)[]) {
  const sent: string[] = [];
  await page.route("**/orders/**", async (route) => {
    const body = route.request().postData() ?? "";
    if (route.request().method() !== "POST" || !body.includes('"idempotencyKey"'))
      return route.fallback();
    sent.push(body);
    await (each.shift() ?? ((r: Route) => r.continue()))(route);
  });
  return sent;
}

/** The shop's system does it, and then the whole connection is gone. */
const thenOffline = (page: Page) => async (route: Route) => {
  await route.fetch();
  await page.context().setOffline(true);
  await route.abort("internetdisconnected");
};
/** From now on a read of the order waits until the function returned is called. */
async function slowReading(page: Page) {
  let go = () => {};
  const wait = new Promise<void>((done) => (go = done));
  await page.route("**/orders/**", async (route) => {
    if (route.request().method() !== "POST") await wait;
    await route.fallback();
  });
  return () => go();
}
/** Long enough for a page that reads itself again to have been left. */
async function stillHere(page: Page, address: string) {
  await page.waitForTimeout(2_500);
  expect(page.url()).toBe(address);
}

const button = (within: Page | Locator, name: string | RegExp) =>
  within.getByRole("button", typeof name === "string" ? { name, exact: true } : { name });
const lostIn = async (page: Page) => {
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("lost-answer")).toContainText(WORDS);
  // Nothing of it can be changed.
  await expect(dialog.locator("input, select, textarea")).toHaveCount(0);
  return dialog;
};
async function openOrder(page: Page, order: string) {
  await page.goto(`/${shop.slug}/orders/${order}`);
  await expect(page.getByTestId("order-status")).toBeVisible();
}
/** Opens the window and presses; what becomes of it is the test's. */
async function pay(page: Page, baht: string) {
  await openMoney(page);
  await pressMoney(page, { rental: baht });
}
/** The amount of the money window of this kind. */
const amountOf = (page: Page, kind: "payment" | "refund" | "deposit") =>
  kind === "payment" ? moneyWindow(page).rental : page.getByRole("dialog").getByLabel("Amount");
const pressOf = (page: Page, kind: "payment" | "refund" | "deposit") =>
  kind === "payment"
    ? moneyWindow(page).take
    : button(page.getByRole("dialog"), kind === "refund" ? "Record refund" : "Give back");

for (const width of [375, 1280])
  test.describe(`${width} px`, () => {
    test("a payment saved and its answer lost: the dialog says so, the next press sends the same, and it is there once", async ({
      browser,
    }) => {
      const order = await owing(1000);
      const { page } = await shop.open(browser, "staff", width);
      await openOrder(page, order);
      const sent = await onMoney(page, answerLost);
      await pay(page, "1000");
      const dialog = await lostIn(page);
      expect(await amounts(order)).toEqual([["payment", thb(1000)]]);
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
      ).toBeLessThanOrEqual(0);
      await button(dialog, "Send it again").click();
      await expect(page.getByRole("dialog")).toBeHidden();
      expect(sent).toHaveLength(2);
      expect(sent[1]).toBe(sent[0]);
      expect(await amounts(order)).toEqual([["payment", thb(1000)]]);
      await expect(page.getByTestId("lost-notice")).toHaveCount(0);
    });

    test("closed and opened again: the lost one comes first; a new one only by its own press", async ({
      browser,
    }) => {
      const order = await owing(1500);
      const { page } = await shop.open(browser, "staff", width);
      await openOrder(page, order);
      await onMoney(page, answerLost);
      await pay(page, "1000");
      await button(await lostIn(page), "Back").click();
      await expect(page.getByTestId("lost-notice")).toBeVisible();
      await button(page, "Take payment").first().click();
      const dialog = await lostIn(page);
      await expect(dialog).toContainText(/1,000/);
      await dialog.getByTestId("lost-new").click();
      await pressMoney(page, { rental: 500 });
      await expect(page.getByRole("dialog")).toBeHidden();
      const both = await booked(order);
      expect(both.map((p) => p.amount)).toEqual([thb(1000), thb(500)]);
      expect(both[0].key).not.toBe(both[1].key);
    });

    test("closed while it is on its way: its late answer closes no other dialog", async ({
      browser,
    }) => {
      const order = await owing(1000);
      const { page } = await shop.open(browser, "staff", width);
      await openOrder(page, order);
      const late = onItsWay(neverSent);
      await onMoney(page, late.handle);
      await pay(page, "1000");
      await button(page.getByRole("dialog"), "Close").click();
      await button(page, "More actions").click();
      await page.getByRole("menuitem", { name: "Cancel order" }).click();
      late.go();
      await expect(page.getByTestId("lost-notice")).toBeAttached();
      await expect(page.getByRole("dialog")).toContainText("Cancel order");
      await expect(page.getByTestId("lost-answer")).toHaveCount(0);
      expect(await amounts(order)).toEqual([]);
    });

    test("a refund: the same rules", async ({ browser }) => {
      const { order } = await shop.paid(1000);
      const { page } = await shop.open(browser, "manager", width);
      await openOrder(page, order);
      const sent = await onMoney(page, answerLost);
      await button(page, "Refund").first().click();
      await page.getByRole("dialog").getByLabel("Amount").fill("400");
      await button(page.getByRole("dialog"), "Record refund").click();
      await button(await lostIn(page), "Send it again").click();
      await expect(page.getByRole("dialog")).toBeHidden();
      expect(sent[1]).toBe(sent[0]);
      expect(await amounts(order)).toEqual([["refund", thb(400)]]);
    });

    for (const kind of ["payment", "refund", "deposit"] as const)
      test(`a ${kind} whose key was saved with another amount: the page says so, reads the order again, and saves nothing more`, async ({
        browser,
      }) => {
        const order = kind === "payment" ? await owing(1000) : (await shop.paid(1000)).order;
        // The deposit's first press is made here: once a part is given back, its
        // card has a button again only after more is taken.
        const saved = randomUUID();
        if (kind === "deposit") {
          const deposit = async (more: object, ago: number) =>
            (
              await rows<{ answer: { ok: boolean; payment_id: string } }>(
                "select platform_private.record_deposit($1, $2, false) answer",
                [shop.id, { order_id: order, method: "cash", source: "system", received_at: new Date(Date.now() - ago * 60_000).toISOString(), ...more }],
              )
            )[0].answer;
          const taken = await deposit({ kind: "deposit_in", amount: thb(900) }, 3);
          const back = { kind: "deposit_out", amount: thb(100), deposit_source_id: taken.payment_id, idempotency_key: saved };
          expect(await deposit(back, 2)).toMatchObject({ ok: true });
          await deposit({ kind: "deposit_in", amount: thb(500) }, 1);
        }
        const { page } = await shop.open(browser, "manager", width);
        await openOrder(page, order);
        const opens = { payment: "Take payment", refund: "Refund", deposit: "Give back or keep" }[kind];
        const send = async (baht: string) => {
          await button(page, opens).first().click();
          const dialog = page.getByRole("dialog");
          await amountOf(page, kind).fill(baht);
          await pressOf(page, kind).click();
          await expect(dialog).toBeHidden();
        };
        // The second press arrives under the first one's key.
        const KEY = /("idempotencyKey":")([0-9a-f-]{36})/;
        let first: string = saved;
        const firstPress = async (route: Route) => {
          first = KEY.exec(route.request().postData()!)![2];
          await route.continue();
        };
        const sent = await onMoney(
          page,
          ...(kind === "deposit" ? [] : [firstPress]),
          async (route: Route) => {
            // Meanwhile something else is added to the order.
            await rows(
              `insert into platform.order_charges (tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, snapshot)
               values ($1, $2, 'addition', 'THB', now(), now(), $3, 0, '{}')`,
              [shop.id, order, thb(77)],
            );
            await route.continue({ postData: route.request().postData()!.replace(KEY, `$1${first}`) });
          },
        );
        if (kind !== "deposit") await send("100");
        await expect.poll(async () => (await booked(order)).length).toBe(1);
        const before = await booked(order);
        await send("200");
        await expect(
          page.getByText("This was saved already with another amount. Look at the list below."),
        ).toBeVisible();
        await expect(page.getByTestId("lost-notice")).toHaveCount(0);
        await expect(page.getByText(/77\.00/).first()).toBeVisible();
        await page.waitForTimeout(1_000);
        expect(sent).toHaveLength(kind === "deposit" ? 1 : 2);
        expect(await booked(order)).toEqual(before);
      });

    test("the connection is gone altogether: the page and what was sent stay, also with the sheet closed; back again, it is there once", async ({
      browser,
    }) => {
      const order = await owing(1000);
      const { page } = await shop.open(browser, "staff", width);
      await openOrder(page, order);
      const address = page.url();
      const sent = await onMoney(page, thenOffline(page));
      await pay(page, "500");
      await lostIn(page);
      await stillHere(page, address);
      await button(await lostIn(page), "Back").click();
      await expect(page.getByTestId("lost-notice")).toBeVisible();
      await stillHere(page, address);
      await expect(page.getByTestId("lost-notice")).toBeVisible();
      await page.context().setOffline(false);
      // The lost one is still there and comes first; only then can 500 be typed anew.
      await button(page, "Take payment").first().click();
      const dialog = await lostIn(page);
      await expect(dialog).toContainText(/500/);
      await button(dialog, "Send it again").click();
      await expect(page.getByRole("dialog")).toBeHidden();
      await expect(page.getByTestId("lost-notice")).toHaveCount(0);
      expect(sent).toHaveLength(2);
      expect(sent[1]).toBe(sent[0]);
      expect(await amounts(order)).toEqual([["payment", thb(500)]]);
      // And the page has read the order again: the other ฿500 is left.
      await expect((await openMoney(page)).rental).toHaveValue(/^500(\.00)?$/);
    });

    test("the sheet closed after a lost answer: the page reads the order again, and still keeps what was sent", async ({
      browser,
    }) => {
      const order = await owing(1000);
      const { page } = await shop.open(browser, "staff", width);
      await openOrder(page, order);
      await onMoney(page, answerLost);
      await pay(page, "400");
      await button(await lostIn(page), "Back").click();
      await expect(page.getByRole("dialog")).toBeHidden();
      await expect(page.getByTestId("lost-notice")).toBeVisible();
      await button(page, "Take payment").first().click();
      const dialog = await lostIn(page);
      await dialog.getByTestId("lost-new").click();
      await expect(moneyWindow(page).rental).toHaveValue(/^600(\.00)?$/);
    });

    for (const kind of ["payment", "refund"] as const)
      test(`a ${kind} opened before the page was read again: the new sum comes in by itself, but never over what was typed`, async ({
        browser,
      }) => {
        const opens = kind === "payment" ? "Take payment" : "Refund";
        const order = kind === "payment" ? await owing(1000) : (await shop.paid(1000)).order;
        const { page } = await shop.open(browser, "manager", width);
        await openOrder(page, order);
        await onMoney(page, answerLost, answerLost);
        const amount = amountOf(page, kind);
        /** One more sent and lost, and the sheet opened anew before the page is read. */
        const quickTap = async (baht: string, old: RegExp) => {
          await button(page, opens).first().click();
          if (await page.getByTestId("lost-new").isVisible()) await page.getByTestId("lost-new").click();
          await amount.fill(baht);
          await pressOf(page, kind).click();
          await lostIn(page);
          const read = await slowReading(page);
          await button(page.getByRole("dialog"), "Back").click();
          await button(page, opens).first().click();
          await (await lostIn(page)).getByTestId("lost-new").click();
          await expect(amount).toHaveValue(old);
          return read;
        };
        const read = await quickTap("400", /^1000(\.00)?$/);
        read();
        await expect(amount).toHaveValue(/^600(\.00)?$/);

        // Typed before the page was read: left as it is, though the page says ฿500 now.
        await button(page.getByRole("dialog"), "Back").click();
        const again = await quickTap("100", /^600(\.00)?$/);
        await amount.fill("250");
        again();
        await expect(page.getByRole("dialog")).toContainText("THB 500.00");
        await expect(amount).toHaveValue("250");
        // Emptied by hand is typed too.
        await amount.fill("");
        await page.waitForTimeout(500);
        await expect(amount).toHaveValue("");
      });

    test("cash paid out, the connection gone altogether: the form stays as typed, and the next press stores it once", async ({
      browser,
    }) => {
      await shop.closedYesterday(2000);
      const { page } = await shop.open(browser, "staff", width);
      await page.goto(`/${shop.slug}/cash`);
      const address = page.url();
      const gone = thenOffline(page);
      let cut = true;
      await page.route(`**/${shop.slug}/cash*`, async (route) => {
        if (route.request().method() !== "POST" || !cut) return route.continue();
        cut = false;
        await gone(route);
      });
      await button(page, "Cash paid out").click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("textbox", { name: "Amount" }).fill("500");
      await dialog.getByText("Fuel", { exact: true }).click();
      await dialog.getByRole("textbox", { name: "What was bought or paid" }).fill("Fuel for two bikes");
      await button(dialog, "Record").click();
      await expect(dialog).toContainText("No answer came back");
      await stillHere(page, address);
      await expect(dialog.getByRole("textbox", { name: "Amount" })).toHaveValue("500");
      await page.context().setOffline(false);
      await button(dialog, "Record").click();
      await expect(dialog).toBeHidden();
      await expect(page.getByTestId("cash-notice")).toContainText("Already recorded");
      expect(
        await rows<{ amount: number }>(
          "select amount::int amount from platform.cash_expenses where tenant_id = $1",
          [shop.id],
        ),
      ).toEqual([{ amount: thb(500) }]);
    });

    test("a refund of another payment's credit: the dialog asks, keeps what was typed, and that payment is refunded once", async ({
      browser,
    }) => {
      const { order, first, second } = await creditOfTheFirst();
      const { page } = await shop.open(browser, "manager", width);
      await openOrder(page, order);
      const sent = await onMoney(page, (r) => r.continue(), answerLost);
      const dialog = await refundTheOther(page, second);
      await expect(dialog.getByTestId("refund-other-payment")).toBeVisible();
      await expect(dialog.getByLabel("Amount")).toHaveValue("300");
      expect(await refundOf(order)).toEqual([]);
      await button(dialog, "Refund that payment").click();
      await expect(dialog.getByTestId("refund-other-payment")).toHaveCount(0);
      // The answer to the right one is lost: the same rules as ever.
      await button(dialog, "Record refund").click();
      await button(await lostIn(page), "Send it again").click();
      await expect(page.getByRole("dialog")).toBeHidden();
      expect(sent).toHaveLength(3);
      expect(sent[2]).toBe(sent[1]);
      expect(await refundOf(order)).toEqual([{ amount: thb(300), of: first }]);
    });

    test("that refund never sent, then refused on the second press: the page says why, and nothing was refunded", async ({
      browser,
    }) => {
      const { order, second } = await creditOfTheFirst();
      const { page } = await shop.open(browser, "manager", width);
      await openOrder(page, order);
      await onMoney(page, neverSent);
      await refundTheOther(page, second);
      await button(await lostIn(page), "Send it again").click();
      await expect(page.getByRole("dialog")).toBeHidden();
      await expect(page.getByText("What was paid too much belongs to another payment.")).toBeVisible();
      await expect(page.getByTestId("lost-notice")).toHaveCount(0);
      expect(await refundOf(order)).toEqual([]);
    });

    test("cash paid out: an amount typed over a lost one is refused, and the first is there once", async ({
      browser,
    }) => {
      await shop.closedYesterday(2000);
      const { page } = await shop.open(browser, "staff", width);
      await page.goto(`/${shop.slug}/cash`);
      let cut = true;
      await page.route(`**/${shop.slug}/cash*`, async (route) => {
        if (route.request().method() !== "POST" || !cut) return route.continue();
        cut = false;
        await answerLost(route);
      });
      await button(page, "Cash paid out").click();
      const dialog = page.getByRole("dialog");
      await dialog.getByRole("textbox", { name: "Amount" }).fill("1000");
      await dialog.getByText("Fuel", { exact: true }).click();
      await dialog.getByRole("textbox", { name: "What was bought or paid" }).fill(randomUUID());
      await button(dialog, "Record").click();
      await expect(dialog).toContainText("No answer came back");
      await dialog.getByRole("textbox", { name: "Amount" }).fill("500");
      await button(dialog, "Record").click();
      await expect(dialog).toContainText("was saved with other details");
      expect(
        await rows<{ amount: number }>(
          "select amount::int amount from platform.cash_expenses where tenant_id = $1",
          [shop.id],
        ),
      ).toEqual([{ amount: thb(1000) }]);
    });
  });
