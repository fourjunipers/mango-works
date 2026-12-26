// The payment window (one-order-page plan, section 17), in a browser against
// the built app on the new stack, on a phone (375) and a desktop (1280):
// rental and deposit in one press, split payments, what is said when the
// order changed or no answer came, and the pickup, which takes no money.
// The rules are in lib/take-money.test.ts and the database's own tests;
// here it is what a person sees and what lands in the books.
//
// The rental costs 750 a day and the bike asks for 2,000 as a deposit.
import { randomInt, randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Page, type Route } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { localeCookie } from "../i18n/config";
import th from "../messages/th.json" with { type: "json" };
import { leavePayment, moneyWindow, openMoney, pressMoney } from "../e2e/take-money";
import { address, ownClientAddress } from "./steps";

const expect = baseExpect.configure({ timeout: 15_000 });

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), name: `Counter ${run}`, slug: `counter-${run}` };
const CLICK = `Click ${run}`;
const EMAIL = address("payment-window");
const PASSWORD = `correct horse battery staple ${run}`;
let userId = "";
let cookies: Awaited<ReturnType<ReturnType<Page["context"]>["cookies"]>> = [];

const db = withLocalStackDb;
const rows = <T extends object>(text: string, values: unknown[] = []) =>
  db(async (c) => (await c.query<T>(text, values)).rows);

/** Money as the page writes it for an English reader ("THB 2,000.00"). */
const M = (baht: number) =>
  new Intl.NumberFormat("en", { style: "currency", currency: "THB" }).format(baht);

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await db(async (c) => {
    await c.query("begin");
    await c.query(
      `insert into platform.tenants (id, name, slug, country, currency, locale)
       values ($1, $2, $3, 'TH', 'THB', 'en-TH')`,
      [SHOP.id, SHOP.name, SHOP.slug],
    );
    const place = await c.query<{ id: string }>(
      `insert into platform.locations (tenant_id, name, is_default, timezone)
       values ($1, 'Main', true, 'Asia/Bangkok') returning id`,
      [SHOP.id],
    );
    // "Per vehicle": each bike has a deposit of its own.
    await c.query(
      `insert into platform.pricing_settings (tenant_id, currency, deposit_mode)
       values ($1, 'THB', 'per_product')`,
      [SHOP.id],
    );
    const product = await c.query<{ id: string }>(
      `insert into platform.products (tenant_id, name, type, vehicle_type)
       values ($1, $2, 'vehicle', 'motorbike') returning id`,
      [SHOP.id, CLICK],
    );
    for (let n = 1; n <= 40; n++)
      await c.query(
        `insert into platform.units (tenant_id, product_id, location_id, plate)
         values ($1, $2, $3, $4)`,
        [SHOP.id, product.rows[0].id, place.rows[0].id, `PAY-${run}-${n}`.toUpperCase()],
      );
    await c.query(
      `insert into platform.product_pricing
         (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period, deposit)
       values ($1, $2, 'vehicle', 'THB', 'per_period', 75000, 'day', 200000)`,
      [product.rows[0].id, SHOP.id],
    );
    await c.query("commit");
  });
});

test.afterAll(async () => {
  await db(async (c) => {
    await c.query("begin");
    await c.query("set local lock_timeout = '5s'");
    // Audit rows and the ledger refuse a delete (append-only); a test's own shop may go.
    await c.query("set local session_replication_role = replica");
    await c.query("delete from platform.audit_events where tenant_id = $1", [SHOP.id]);
    await c.query("delete from platform.payments where tenant_id = $1", [SHOP.id]);
    await c.query("set local session_replication_role = origin");
    await c.query("delete from platform.tenants where id = $1", [SHOP.id]);
    const users = (
      await c.query<{ id: string }>(`select id from better_auth."user" where email = $1`, [EMAIL])
    ).rows.map((r) => r.id);
    await c.query(
      `delete from better_auth.verification where identifier like '%' || $1 || '%' or value like '%' || $1 || '%'`,
      [EMAIL],
    );
    await c.query(`delete from better_auth.session where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth.account where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [users]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [users]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [users]);
    await c.query("commit");
  });
});

/** Signed in once as the shop's owner; later tests take the session along. */
async function signIn(page: Page) {
  await ownClientAddress(page.context());
  if (cookies.length > 0) {
    await page.context().addCookies(cookies);
    return;
  }
  await page.goto("/login");
  await addPasswordUser({ email: EMAIL, password: PASSWORD, name: "Ploy Owner" });
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "You're not in a shop yet" })).toBeVisible();
  [{ id: userId }] = await rows<{ id: string }>(
    `select id from better_auth."user" where email = $1`,
    [EMAIL],
  );
  await rows("insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, 'owner')", [
    SHOP.id,
    userId,
  ]);
  cookies = await page.context().cookies();
}

/** Bangkok wall time `minutes` from now, on the half hour. */
function wall(minutes: number) {
  const at = new Date(Math.floor((Date.now() + (7 * 60 + minutes) * 60_000) / 1_800_000) * 1_800_000);
  return { date: at.toISOString().slice(0, 10), time: at.toISOString().slice(11, 16) };
}

const STATUS = { reserve: "Reserved", draft: "Draft", hold: "Held" };
/** An order for one Click for a day, made on New order; pickup is now or tomorrow. */
async function reserve(page: Page, from: "now" | "tomorrow", how: keyof typeof STATUS = "reserve") {
  await page.goto(`/${SHOP.slug}/new-order`);
  await page.getByRole("button", { name: "Add a new customer" }).click();
  await page.getByLabel("Name", { exact: true }).fill(`Anna ${randomUUID().slice(0, 5)}`);
  await page.getByLabel("Phone", { exact: true }).fill(`+66 81${String(randomInt(10_000_000)).padStart(7, "0")}`);
  await page.getByRole("button", { name: "Save customer" }).click();
  await expect(page.getByTestId("new-customer")).toBeVisible();
  await page.getByLabel("Search to add products").fill(CLICK);
  await page
    .getByRole("list", { name: "Products to add" })
    .getByRole("button", { name: new RegExp(CLICK) })
    .click();
  const start = from === "now" ? 0 : 24 * 60;
  for (const [label, at] of [
    ["Pickup", wall(start)],
    ["Return", wall(start + 24 * 60)],
  ] as const) {
    await page.getByLabel(`${label}: Date`).first().fill(at.date);
    await page.getByLabel(`${label}: Time`).first().selectOption(at.time);
  }
  await expect(page.getByTestId("new-total")).toBeVisible({ timeout: 20_000 });
  const name = { reserve: "Reserve", draft: "Save as draft", hold: /^Hold until / }[how];
  await page.getByRole("button", { name }).click();
  await expect(page).toHaveURL(new RegExp(`/${SHOP.slug}/orders/[0-9a-f-]{36}$`));
  await expect(page.getByTestId("order-status")).toHaveText(STATUS[how]);
  return page.url().split("/").at(-1)!;
}
/** The order's money in the books, in baht. */
const books = async (order: string) =>
  (
    await rows<{ kind: string; method: string; amount: number }>(
      `select kind, method, amount::int amount from platform.payments
        where order_id = $1 order by created_at, kind desc`,
      [order],
    )
  ).map((p) => `${p.kind} ${p.amount / 100} ${p.method}`);
/** Somebody else takes cash for the rental meanwhile. */
const paidMeanwhile = async (order: string, baht: number) => {
  const [{ answer }] = await rows<{ answer: { ok: boolean } }>(
    "select platform_private.record_payment($1, $2, false) answer",
    [
      SHOP.id,
      { order_id: order, kind: "payment", amount: baht * 100, method: "cash", source: "system", received_at: new Date().toISOString() },
    ],
  );
  expect(answer.ok).toBe(true);
};
/** The rental costs this much less. */
const cheaper = (order: string, baht: number) =>
  rows(
    `insert into platform.order_charges (tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, snapshot)
     values ($1, $2, 'difference', 'THB', now(), now(), $3, 0,
       jsonb_build_object('difference_of', (select jsonb_agg(c.id) from platform.order_charges c where c.order_id = $2 and c.kind = 'booking')))`,
    [SHOP.id, order, -baht * 100],
  );

/** What becomes of each press, one after the other; then all go through. What was sent is kept. */
async function onPress(page: Page, ...each: ((route: Route) => Promise<void>)[]) {
  const sent: string[] = [];
  await page.route("**/orders/**", async (route) => {
    const body = route.request().postData() ?? "";
    if (route.request().method() !== "POST" || !body.includes('"depositDue"')) return route.fallback();
    sent.push(body);
    await (each.shift() ?? ((r: Route) => r.continue()))(route);
  });
  return sent;
}
/** The shop's system does it, and the answer is lost on the way. */
const answerLost = async (route: Route) => {
  await route.fetch();
  await route.abort("failed");
};
const keysOf = (body: string) => [...body.matchAll(/"key":"([0-9a-f-]{36})"/g)].map((m) => m[1]);

/** Set to a folder to keep pictures of the screens, to look at them. */
const SHOTS = process.env.PAY_SHOTS;
/** Nothing wider than the screen or the open window; a picture when asked. */
async function look(page: Page, name: string) {
  const wide = await page.evaluate(() => [
    document.documentElement.scrollWidth - window.innerWidth,
    ...[...document.querySelectorAll("dialog[open]")].map((d) => d.scrollWidth - d.clientWidth),
  ]);
  expect(Math.max(...wide), name).toBeLessThanOrEqual(0);
  if (!SHOTS) return;
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/${name}-${page.viewportSize()!.width}.png` });
}
const noneChosen = (page: Page) =>
  expect(moneyWindow(page).dialog.locator('input[type="radio"]:checked')).toHaveCount(0);

for (const width of [375, 1280])
  test.describe(`${width} px`, () => {
    let errors: string[] = [];
    test.beforeEach(async ({ page }) => {
      test.setTimeout(120_000);
      errors = [];
      page.on("pageerror", (e) => errors.push(e.message));
      await page.setViewportSize({ width, height: 812 });
      await signIn(page);
    });
    test.afterEach(() => expect(errors).toEqual([]));

    test("a walk-in: the window opens by itself with rental and deposit, one way, one press; both are there and it closes", async ({
      page,
    }) => {
      const order = await reserve(page, "now");
      const { dialog, rental, deposit, take, way } = moneyWindow(page);
      await expect(dialog).toContainText(/Order #\d+ · Anna/);
      await expect(rental).toHaveValue(/^750(\.00)?$/);
      await expect(deposit).toHaveValue(/^2000(\.00)?$/);
      await noneChosen(page);
      await expect(take).toHaveText(`Take ${M(2750)}`);
      await expect(take).toBeDisabled();
      await expect(way("Credit card")).toBeDisabled();
      await expect(dialog).toContainText("The deposit can't go on the terminal.");
      await look(page, "01-both");
      if (width === 375) {
        expect((await take.boundingBox())!.height).toBeGreaterThanOrEqual(48);
        const labels = dialog.locator("fieldset label");
        for (const label of await labels.all())
          expect((await label.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      await way("Cash").check();
      await take.click();
      await expect(dialog).toBeHidden();
      expect(await books(order)).toEqual(["payment 750 cash", "deposit_in 2000 cash"]);
      // Opened by the Reserve alone: a reload opens nothing.
      await page.reload();
      await expect(page.getByTestId("order-status")).toHaveText("Reserved");
      await expect(dialog).toBeHidden();
    });

    for (const how of ["draft", "hold"] as const)
      test(`a ${how} reserved on its page, pickup now: the window opens by itself there too, and not before`, async ({
        page,
      }) => {
        await reserve(page, "now", how);
        const { dialog, rental, deposit } = moneyWindow(page);
        await expect(dialog).toBeHidden();
        await page.getByTestId("main-action").click();
        await expect(rental).toHaveValue(/^750(\.00)?$/);
        await expect(deposit).toHaveValue(/^2000(\.00)?$/);
        await expect(page.getByTestId("order-status")).toHaveText("Reserved");
      });

    test("a draft reserved at a price that changed meanwhile: its own window first, then the payment at the new price", async ({
      page,
    }) => {
      const price = (baht: number) =>
        rows("update platform.product_pricing set price_amount = $2 where tenant_id = $1", [SHOP.id, baht * 100]);
      await reserve(page, "now", "draft");
      await price(800);
      try {
        await page.getByTestId("main-action").click();
        await page.getByRole("dialog").getByRole("button", { name: /^Reserve for .*800\.00$/ }).click();
        await expect(moneyWindow(page).rental).toHaveValue(/^800(\.00)?$/);
        await expect(page.getByTestId("order-status")).toHaveText("Reserved");
      } finally {
        await price(750);
      }
    });

    test("the rental by Credit card, then the deposit in cash: the window stays with what is left, no way chosen, new keys", async ({
      page,
    }) => {
      const order = await reserve(page, "now");
      const sent = await onPress(page);
      const { dialog, rental, deposit, take, way } = moneyWindow(page);
      await deposit.fill("");
      await expect(way("Credit card")).toBeEnabled();
      await way("Credit card").check();
      await expect(take).toHaveText(`Take ${M(750)}`);
      await look(page, "02-rental-by-card");
      // Typed again: the card can't stay chosen, and nothing can be pressed.
      await deposit.fill("2000");
      await noneChosen(page);
      await expect(take).toBeDisabled();
      await deposit.fill("");
      await way("Credit card").check();
      await take.click();
      await expect(dialog).toContainText("Rental paid");
      await expect(rental).toHaveCount(0);
      await expect(deposit).toHaveValue(/^2000(\.00)?$/);
      await noneChosen(page);
      await expect(take).toHaveText(`Take ${M(2000)} deposit`);
      await look(page, "03-deposit-left");
      await way("Cash").check();
      await take.click();
      await expect(dialog).toBeHidden();
      expect(await books(order)).toEqual(["payment 750 terminal", "deposit_in 2000 cash"]);
      expect(sent).toHaveLength(2);
      expect(new Set(sent.flatMap(keysOf)).size).toBe(2);
    });

    test("the deposit first, half the rental in cash, the rest by transfer; too much rental can't be pressed, too much deposit can", async ({
      page,
    }) => {
      const order = await reserve(page, "now");
      const { dialog, rental, deposit, take, way } = moneyWindow(page);
      await rental.fill("800");
      await way("Transfer").check();
      await expect(dialog).toContainText(`At most ${M(750)}`);
      await expect(take).toBeDisabled();
      await look(page, "04-at-most");
      await rental.fill("");
      await deposit.fill("2500");
      await expect(dialog).toContainText(`${M(500)} more than asked.`);
      await look(page, "05-more-than-asked");
      await take.click();
      await expect(dialog).toContainText(`Deposit ${M(2500)} taken`);
      await expect(rental).toHaveValue(/^750(\.00)?$/);
      await look(page, "06-rental-left");
      await rental.fill("350");
      await way("Cash").check();
      await take.click();
      await expect(rental).toHaveValue(/^400(\.00)?$/);
      await noneChosen(page);
      await way("Transfer").check();
      await dialog.getByRole("button", { name: "Add a note" }).click();
      await dialog.getByLabel("Note").fill("From her sister");
      await take.click();
      await expect(dialog).toBeHidden();
      expect(await books(order)).toEqual([
        "deposit_in 2500 transfer",
        "payment 350 cash",
        "payment 400 transfer",
      ]);
      expect(
        await rows("select note from platform.payments where order_id = $1 and note is not null", [order]),
      ).toEqual([{ note: "From her sister" }]);
    });

    test("somebody else took money meanwhile: nothing is stored, the new numbers stand there, and the next press goes", async ({
      page,
    }) => {
      const order = await reserve(page, "now");
      const { dialog, rental, deposit, take, way } = moneyWindow(page);
      await way("Cash").check();
      await paidMeanwhile(order, 300);
      await take.click();
      await expect(dialog.getByTestId("refusal")).toHaveText("Somebody else changed this order. Nothing was saved. Look at the new figures.");
      expect(await books(order)).toEqual(["payment 300 cash"]);
      await expect(rental).toHaveValue(/^450(\.00)?$/);
      await expect(deposit).toHaveValue(/^2000(\.00)?$/);
      await noneChosen(page);
      await look(page, "07-order-changed");
      await way("Cash").check();
      await take.click();
      await expect(dialog).toBeHidden();
      expect(await books(order)).toEqual(["payment 300 cash", "payment 450 cash", "deposit_in 2000 cash"]);
    });

    test("no answer to the second press of a split payment: both sums are shown, the very same is sent again, and it is there once", async ({
      page,
    }) => {
      const order = await reserve(page, "now");
      const sent = await onPress(page, (r) => r.continue(), answerLost);
      const { dialog, rental, deposit } = moneyWindow(page);
      await pressMoney(page, { rental: 350, way: "Transfer" });
      await expect(rental).toHaveValue(/^400(\.00)?$/);
      await noneChosen(page);
      await pressMoney(page, { rental: "shown", deposit: "shown" });
      const lost = dialog.getByTestId("lost-answer");
      await expect(lost).toContainText("No answer came back.");
      await expect(lost).toContainText(`Rental${M(400)}`);
      await expect(lost).toContainText(`Deposit${M(2000)}`);
      await expect(dialog.locator("input, select, textarea")).toHaveCount(0);
      await look(page, "08-no-answer");
      await dialog.getByRole("button", { name: "Send it again" }).click();
      await expect(dialog).toBeHidden();
      expect(sent).toHaveLength(3);
      expect(sent[2]).toBe(sent[1]);
      expect(await books(order)).toEqual(["payment 350 transfer", "payment 400 cash", "deposit_in 2000 cash"]);
      await expect(deposit).toHaveCount(0);
      await expect(page.getByTestId("lost-notice")).toHaveCount(0);
    });

    test("closed after a lost answer: the page says so; opened again it reads the order and finds the money there", async ({
      page,
    }) => {
      const order = await reserve(page, "now");
      await onPress(page, answerLost);
      const { dialog, deposit } = moneyWindow(page);
      await pressMoney(page, { rental: "shown" });
      await expect(dialog.getByTestId("lost-answer")).toBeVisible();
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(page.getByTestId("lost-notice")).toContainText(M(750));
      await look(page, "09-no-answer-closed");
      await page.getByTestId("lost-notice").getByRole("button").click();
      await expect(dialog).toContainText("Rental paid");
      await expect(deposit).toHaveValue(/^2000(\.00)?$/);
      await expect(page.getByTestId("lost-notice")).toHaveCount(0);
      expect(await books(order)).toEqual(["payment 750 cash"]);
    });

    test("250 paid too much, deposit 2,000 taken: one grey line, and it goes through", async ({ page }) => {
      const order = await reserve(page, "tomorrow");
      await paidMeanwhile(order, 750);
      await cheaper(order, 250);
      await page.reload();
      const { dialog, rental, deposit, take } = await openMoney(page, "deposit");
      await expect(rental).toHaveCount(0);
      await expect(dialog).toContainText(`${M(250)} paid too much is on this order. It does not pay the deposit.`);
      await expect(deposit).toHaveValue(/^2000(\.00)?$/);
      await expect(take).toHaveText(`Take ${M(2000)} deposit`);
      await look(page, "10-paid-too-much");
      await pressMoney(page, { deposit: "shown" });
      await expect(dialog).toBeHidden();
      expect(await books(order)).toEqual(["payment 750 cash", "deposit_in 2000 cash"]);
      await expect(page.getByTestId("deposit-to-pay")).toHaveText(M(0));
    });

    test("pickup is tomorrow: the rental is due later, filled in when opened by hand, and after a part of it the window stays with the rest", async ({
      page,
    }) => {
      const order = await reserve(page, "tomorrow");
      const { dialog, take, way } = moneyWindow(page);
      await expect(dialog).toBeHidden();
      const { rental, deposit } = await openMoney(page);
      await expect(rental).toHaveValue(/^750(\.00)?$/);
      await pressMoney(page, { rental: 300 });
      await expect(rental).toHaveValue(/^450(\.00)?$/);
      await expect(deposit).toHaveValue(/^2000(\.00)?$/);
      await noneChosen(page);
      await look(page, "15-part-of-a-later-rental");
      await pressMoney(page, { deposit: 500 });
      await expect(rental).toHaveValue(/^450(\.00)?$/);
      await expect(deposit).toHaveValue(/^1500(\.00)?$/);
      // Somebody else takes 100: the same rest, less that.
      await paidMeanwhile(order, 100);
      await way("Cash").check();
      await take.click();
      await expect(dialog.getByTestId("refusal")).toContainText("Somebody else changed this order.");
      await expect(rental).toHaveValue(/^350(\.00)?$/);
      await expect(deposit).toHaveValue(/^1500(\.00)?$/);
      await leavePayment(page);
      // The page's own card says the same as the window.
      await page.reload();
      await expect(page.getByTestId("due-now")).toHaveText(M(0));
      await expect(page.getByTestId("payments-summary")).toContainText(M(350));
      await openMoney(page);
      await pressMoney(page, { rental: "shown", deposit: "shown" });
      await expect(dialog).toBeHidden();
      expect(await books(order)).toEqual([
        "payment 300 cash",
        "deposit_in 500 cash",
        "payment 100 cash",
        "payment 350 cash",
        "deposit_in 1500 cash",
      ]);
    });

    test("a hold on the customer's card covers the deposit: a line, no field, and Credit card can be chosen", async ({
      page,
    }) => {
      const order = await reserve(page, "now");
      await leavePayment(page);
      const hold = { order_id: order, amount: 500_000, kind: "deposit_hold", method: "card", source: "system", received_at: new Date().toISOString() };
      const [{ answer }] = await rows<{ answer: { ok: boolean } }>(
        "select platform_private.record_deposit($1, $2, false) answer",
        [SHOP.id, hold],
      );
      expect(answer.ok).toBe(true);
      await page.reload();
      const { dialog, deposit, take, way } = await openMoney(page);
      await expect(dialog).toContainText(`Deposit ${M(5000)} held on card`);
      await expect(deposit).toHaveCount(0);
      await expect(way("Credit card")).toBeEnabled();
      await expect(take).toHaveText(`Take ${M(750)}`);
      await look(page, "16-held-on-card");
      await pressMoney(page, { rental: "shown", way: "Credit card" });
      await expect(dialog).toBeHidden();
      expect((await books(order)).sort()).toEqual(["deposit_hold 5000 card", "payment 750 terminal"]);
    });

    test("Pick up says what is not paid and refuses nothing; Take payment opens over the form and what was typed stays", async ({
      page,
    }) => {
      const order = await reserve(page, "now");
      const money = moneyWindow(page);
      await money.dialog.getByRole("button", { name: "Close", exact: true }).click();
      await page.getByTestId("main-action").click();
      const form = page.getByRole("dialog", { name: "Pick up" });
      const submit = form.locator('button[type="submit"]');
      await expect(form.getByTestId("handover-check")).toHaveAttribute("data-phase", "ready");
      await form.getByTestId("odometer").fill("1000");
      await expect(form.getByTestId("pickup-to-pay")).toContainText(`To pay ${M(2750)}`);
      await expect(submit).toHaveText(`Pick up, ${M(2750)} not paid`);
      await expect(form.getByRole("checkbox", { name: /deposit/i })).toHaveCount(0);
      await form.getByTestId("pickup-to-pay").scrollIntoViewIfNeeded();
      await look(page, "11-pickup-not-paid");
      await form.getByRole("button", { name: "Take payment" }).click();
      await expect(money.rental).toHaveValue(/^750(\.00)?$/);
      await look(page, "12-payment-over-pickup");
      await pressMoney(page, { rental: "shown" });
      await expect(money.dialog).toContainText("Rental paid");
      await money.dialog.getByRole("button", { name: "Close", exact: true }).click();
      await expect(form.getByTestId("odometer")).toHaveValue("1000");
      await expect(submit).toHaveText(`Pick up, ${M(2000)} not paid`);
      await submit.click();
      await expect(page.getByTestId("order-status")).toHaveText("Picked up");
      expect(await books(order)).toEqual(["payment 750 cash"]);
    });

    test("a canceled order takes no payment, by the button, the deposit's line or a menu", async ({ page }) => {
      const order = await reserve(page, "tomorrow");
      await rows("update platform.orders set status = 'canceled' where id = $1", [order]);
      await page.reload();
      await expect(page.getByTestId("order-status")).toHaveText("Canceled");
      for (const name of ["Take payment", "Take deposit"])
        await expect(page.getByRole("button", { name, exact: true })).toHaveCount(0);
      // Nothing is left to do with it: the menu is gone, "Take payment" with it.
      await expect(page.getByRole("button", { name: "More actions", exact: true })).toHaveCount(0);
    });

    test("in Thai: the window and the pickup", async ({ page }) => {
      const order = await reserve(page, "now");
      await page.context().addCookies([{ name: localeCookie, value: "th", url: page.url() }]);
      await page.goto(`/${SHOP.slug}/orders/${order}`);
      const t = th.OrderActions;
      await page.getByRole("button", { name: t.money.paymentTitle, exact: true }).first().click();
      const window = page.getByRole("dialog", { name: t.money.paymentTitle });
      await expect(window.locator("#take-deposit")).toHaveValue(/^2000/);
      await expect(window).toContainText(t.take.noCard);
      await look(page, "13-both-th");
      await window.getByRole("button", { name: th.Common.close, exact: true }).click();
      await page.getByTestId("main-action").click();
      const line = page.getByTestId("pickup-to-pay");
      await expect(line).toContainText(t.pickUp.takePayment);
      await line.scrollIntoViewIfNeeded();
      await look(page, "14-pickup-th");
      await page.context().addCookies([{ name: localeCookie, value: "en", url: page.url() }]);
    });
  });
