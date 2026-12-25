// The deposit rule on today's order page (one-order-page plan, section 13.5;
// migration 20270101003740), in a browser against the built app on the new
// stack, on a phone (375) and a desktop (1280), in English and in Thai: the
// deposit's sum (its word, the amount still to pay, the grey line, "Give
// back"), the pencil's window and its line in History. The numbers
// themselves are the database's (tests/db/deposit-rule.test.ts holds every
// row of 13.4); here it is what a person sees.
//
// The shop is made here and taken away after. A deposit is put into the
// ledger through the database, as the stack's owner: the payment window is
// not this file's.
import { randomInt, randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { localeCookie } from "../i18n/config";
import en from "../messages/en.json" with { type: "json" };
import th from "../messages/th.json" with { type: "json" };
import { address, ownClientAddress } from "./steps";

const expect = baseExpect.configure({ timeout: 15_000 });

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), name: `Deposit ${run}`, slug: `deposit-${run}` };
const CLICK = `Click ${run}`;
const EMAIL = address("deposit");
const PASSWORD = `correct horse battery staple ${run}`;
const words = en.OrderPage.depositRule;
const thai = th.OrderPage.depositRule;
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
    for (let n = 1; n <= 12; n++)
      await c.query(
        `insert into platform.units (tenant_id, product_id, location_id, plate)
         values ($1, $2, $3, $4)`,
        [SHOP.id, product.rows[0].id, place.rows[0].id, `DEP-${run}-${n}`.toUpperCase()],
      );
    await c.query(
      `insert into platform.product_pricing
         (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period, deposit)
       values ($1, $2, 'vehicle', 'THB', 'per_period', 30000, 'day', 200000)`,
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

/** An order for one Click made on New order; back on its page. */
async function reserve(page: Page) {
  await page.goto(`/${SHOP.slug}/new-order`);
  await page.getByRole("button", { name: "Add a new customer" }).click();
  await page.getByLabel("Name", { exact: true }).fill(`Rider ${randomUUID().slice(0, 5)}`);
  await page.getByLabel("Phone", { exact: true }).fill(`+66 81${String(randomInt(10_000_000)).padStart(7, "0")}`);
  await page.getByRole("button", { name: "Save customer" }).click();
  await expect(page.getByTestId("new-customer")).toBeVisible();
  await page.getByLabel("Search to add products").fill(CLICK);
  await page
    .getByRole("list", { name: "Products to add" })
    .getByRole("button", { name: new RegExp(CLICK) })
    .click();
  for (const [label, at] of [
    ["Pickup", wall(24 * 60)],
    ["Return", wall(48 * 60)],
  ] as const) {
    await page.getByLabel(`${label}: Date`).first().fill(at.date);
    await page.getByLabel(`${label}: Time`).first().selectOption(at.time);
  }
  await expect(page.getByTestId("new-total")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Reserve" }).click();
  await expect(page).toHaveURL(new RegExp(`/${SHOP.slug}/orders/[0-9a-f-]{36}$`));
  return page.url().split("/").at(-1)!;
}

/** ฿ taken as a deposit in cash, which covered so much of what was asked. */
const taken = (orderId: string, baht: number, covers: number) =>
  db(async (c) => {
    await c.query("begin");
    await c.query("set local session_replication_role = replica");
    await c.query(
      `insert into platform.payments (id, tenant_id, order_id, kind, method, amount, currency, source,
         recorded_by, received_at, deposit_covers)
       values (gen_random_uuid(), $1, $2, 'deposit_in', 'cash', $3, 'THB', 'staff', $4, now(), $5)`,
      [SHOP.id, orderId, baht * 100, userId, covers * 100],
    );
    await c.query("commit");
  });

/** The Click's own deposit, as the shop's product says it. */
const clickDeposit = (baht: number) =>
  rows(
    `update platform.product_pricing g set deposit = $2 from platform.products p
     where p.id = g.product_id and p.tenant_id = $1 and p.name = $3 returning g.product_id`,
    [SHOP.id, baht * 100, CLICK],
  );

/** Set to a folder to keep pictures of the screens, to look at them. */
const SHOTS = process.env.DEPOSIT_SHOTS;
const shot = async (page: Page, name: string) => {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${page.viewportSize()!.width}.png`, fullPage: false });
};
const noSideways = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
const sum = (page: Page) => page.getByTestId("deposit-sum");
const word = (page: Page) => page.getByTestId("deposit-word");
const toPay = (page: Page) => page.getByTestId("deposit-to-pay");

/** The pencil's window, opened; an own amount typed when one is given. */
async function pencil(page: Page, choice: string, amount?: string) {
  await page.getByTestId("deposit-pencil").click();
  const window = page.getByRole("dialog");
  await expect(window.getByRole("radio", { name: choice, exact: true })).toBeVisible();
  await window.getByRole("radio", { name: choice, exact: true }).check();
  if (amount !== undefined) await window.locator("#deposit-own-amount").fill(amount);
  return window;
}
const save = async (page: Page, label = words.pencil.save) => {
  await page.getByRole("dialog").getByRole("button", { name: label, exact: true }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
};

for (const width of [375, 1280])
  test(`${width} px: the sum, the pencil's three choices, History, and Thai`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.setViewportSize({ width, height: width === 375 ? 812 : 800 });
    await signIn(page);
    const orderId = await reserve(page);

    // Nothing taken yet: all of the Click's ฿2,000 is to pay; no grey line.
    await expect(sum(page)).toBeVisible();
    await expect(word(page)).toHaveText(words.word.notYetReceived);
    await expect(toPay(page)).toHaveText(`${M(2000)}`);
    await expect(page.getByTestId("deposit-asked")).toHaveCount(0);
    const button = (await page.getByTestId("deposit-pencil").boundingBox())!;
    expect(Math.min(button.width, button.height)).toBeGreaterThanOrEqual(43.5);
    await noSideways(page);

    // The pencil: an own amount of ฿1,000, said before it is stored.
    let window = await pencil(page, words.pencil.own, "1000");
    await expect(window.getByRole("radio")).toHaveCount(3);
    await expect(window).toContainText(words.pencil.ownHint);
    await expect(window.getByTestId("pencil-deposit")).toHaveText(`Deposit ${M(1000)} to pay.`);
    await noSideways(page);
    await save(page);
    await expect(toPay(page)).toHaveText(`${M(1000)}`);
    await expect(page.getByTestId("deposit-own")).toHaveText(words.ownAmount);
    await expect(page.getByTestId("history").locator('[data-event="set_deposit"]').first()).toContainText(
      `Deposit set to ${M(1000)}`,
    );
    expect(
      await rows("select deposit_mode from platform.orders where id = $1", [orderId]),
    ).toEqual([{ deposit_mode: "own" }]);

    // ฿1,000 is taken: paid, nothing to pay, and the grey line.
    await taken(orderId, 1000, 1000);
    await page.reload();
    await expect(word(page)).toHaveText(words.word.paid);
    await expect(toPay(page)).toHaveText(`${M(0)}`);
    await expect(page.getByTestId("deposit-asked")).toContainText(`Asked ${M(1000)} · ${M(1000)} taken`);

    // Raised to ฿4,000: what was taken once is never due again, the rest is.
    window = await pencil(page, words.pencil.own, "4000");
    await shot(page, "pencil");
    await expect(window.getByTestId("pencil-deposit")).toHaveText(
      `Deposit ${M(4000)}, ${M(1000)} taken: ${M(3000)} more to pay.`,
    );
    await save(page);
    await expect(word(page)).toHaveText(`${M(3000)} more for the ${CLICK}`);
    await expect(toPay(page)).toHaveText(`${M(3000)}`);
    await expect(page.getByTestId("deposit-asked")).toContainText(`Asked ${M(4000)} · ${M(1000)} taken`);
    await sum(page).scrollIntoViewIfNeeded();
    await shot(page, "sum");
    await noSideways(page);

    // In Thai: the sum and the window.
    await page.context().addCookies([{ name: localeCookie, value: "th", url: page.url() }]);
    await page.reload();
    await expect(sum(page)).toContainText(thai.toPay);
    await expect(word(page)).toContainText("ต้องรับเพิ่ม");
    await expect(page.getByTestId("deposit-own")).toHaveText(thai.ownAmount);
    await expect(page.getByTestId("history").locator('[data-event="set_deposit"]').first()).toContainText(
      "ตั้งเงินมัดจำเป็น",
    );
    window = await pencil(page, thai.pencil.none);
    await expect(window).toContainText(thai.pencil.noneHint);
    await expect(window).toContainText(thai.pencil.bikes);
    await noSideways(page);
    await save(page, thai.pencil.save);

    // No deposit: nothing is asked; what the shop holds is offered back as a word.
    await page.context().addCookies([{ name: localeCookie, value: "en", url: page.url() }]);
    await page.reload();
    await expect(word(page)).toHaveText(words.word.paidWithShop);
    await expect(toPay(page)).toHaveText(`${M(0)}`);
    await expect(page.getByTestId("deposit-give-back")).toHaveText(`Give back ${M(1000)}`);
    await expect(page.getByTestId("history").locator('[data-event="set_deposit"]').first()).toHaveText(
      new RegExp(en.OrderActions.history.depositSetNone),
    );
    await noSideways(page);

    // "As set for the bikes": each bike's own deposit of today, said and then
    // stored as said, not what the order's lines say from when it was booked.
    await clickDeposit(5000);
    try {
      window = await pencil(page, words.pencil.bikes);
      await expect(window.getByTestId("pencil-deposit")).toHaveText(
        `Deposit ${M(5000)}, ${M(1000)} taken: ${M(4000)} more to pay.`,
      );
      await noSideways(page);
      await save(page);
      await expect(toPay(page)).toHaveText(`${M(4000)}`);
      expect(
        await rows("select deposit_asked::int from platform.rentals where order_id = $1", [orderId]),
      ).toEqual([{ deposit_asked: 500000 }]);
    } finally {
      await clickDeposit(2000);
    }
    expect(errors).toEqual([]);
  });
