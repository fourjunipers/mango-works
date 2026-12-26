// New order in a browser against the built app (one-order-page.md, parts C
// and F): the free count in the search and on every line, who has the bike,
// Reserve grey or "1 short", what a draft and an order saved short say, a
// colleague who was first, and the pencil at a line's price. The shop is made
// here, as the stack's owner, and taken away after.
import { randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { localeCookie } from "../i18n/config";
import { address, ownClientAddress } from "./steps";

const expect = baseExpect.configure({ timeout: 15_000 });

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), name: `New order ${run}`, slug: `new-order-${run}` };
/** Models of the shop, by name; `bikes` in use, a price a day or a month. */
const CLICK = "Honda Click 125";
const FAZZIO = "Yamaha Fazzio";
const PCX = "Honda PCX";
const NMAX = "Yamaha NMAX";
const EMAIL = address("new-order");
const PASSWORD = `correct horse battery staple ${run}`;
const PHONE = { width: 375, height: 812 };
const DESKTOP = { width: 1280, height: 800 };
/** Set to a folder to keep pictures of the screens, to look at them. */
const SHOTS = process.env.NEW_ORDER_SHOTS;
let userId = "";
let cookies: Awaited<ReturnType<ReturnType<Page["context"]>["cookies"]>> = [];

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  withLocalStackDb(async (c) => (await c.query<T>(text, values)).rows);

const ids: Record<string, string> = {};
let placeId = "";
async function addBikes(model: string, plates: string[], status = "active") {
  for (const plate of plates)
    await rows(
      `insert into platform.units (tenant_id, product_id, location_id, plate, status)
       values ($1, $2, $3, $4, $5)`,
      [SHOP.id, ids[model], placeId, `${plate}-${run}`.toUpperCase(), status],
    );
}

test.beforeAll(async () => {
  // The shop and its place in one transaction: a shop needs its place.
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query(
      `insert into platform.tenants (id, name, slug, country, currency, locale, hold_minutes)
       values ($1, $2, $3, 'TH', 'THB', 'th-TH', 60)`,
      [SHOP.id, SHOP.name, SHOP.slug],
    );
    const place = await c.query<{ id: string }>(
      `insert into platform.locations (tenant_id, name, is_default, timezone)
       values ($1, 'Main', true, 'Asia/Bangkok') returning id`,
      [SHOP.id],
    );
    placeId = place.rows[0].id;
    await c.query("commit");
  });
  for (const [model, amount, period] of [
    [CLICK, 25000, "day"],
    [FAZZIO, 30000, "day"],
    [PCX, 40000, "day"],
    [NMAX, 600000, "month"],
  ] as const) {
    const [{ id }] = await rows<{ id: string }>(
      `insert into platform.products (tenant_id, name, type, vehicle_type)
       values ($1, $2, 'vehicle', 'motorbike') returning id`,
      [SHOP.id, model],
    );
    ids[model] = id;
    await rows(
      `insert into platform.product_pricing
         (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period)
       values ($1, $2, 'vehicle', 'THB', 'per_period', $3, $4)`,
      [id, SHOP.id, amount, period],
    );
  }
  await addBikes(CLICK, ["CL1", "CL2"]);
  await addBikes(FAZZIO, ["FZ1"]);
  await addBikes(PCX, ["PX1"], "maintenance");
  await addBikes(NMAX, ["NX1"]);
  await rows(
    "insert into platform.customers (tenant_id, full_name, phone) values ($1, 'Anna Berg', '+66812345678')",
    [SHOP.id],
  );
});

test.afterAll(async () => {
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("set local lock_timeout = '5s'");
    // Audit rows refuse a delete (append-only); a test's own shop may go.
    await c.query("set local session_replication_role = replica");
    await c.query("delete from platform.audit_events where tenant_id = $1", [SHOP.id]);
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

async function signIn(page: Page) {
  await ownClientAddress(page.context());
  if (cookies.length > 0) {
    await page.context().addCookies(cookies);
    return;
  }
  await page.goto("/login");
  await addPasswordUser({ email: EMAIL, password: PASSWORD, name: "Somchai" });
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

/** Nothing wider than the screen, nor than the open dialog. */
async function fits(page: Page) {
  const wide = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth - window.innerWidth,
    dialog: Math.max(
      0,
      ...[...document.querySelectorAll("dialog[open]")].map((d) => d.scrollWidth - d.clientWidth),
    ),
  }));
  expect(wide).toEqual({ page: Math.min(0, wide.page), dialog: 0 });
}
/** The screen at both widths, kept as pictures when asked for. */
async function look(page: Page, name: string, lang = "en") {
  const was = page.viewportSize()!;
  for (const size of [DESKTOP, PHONE]) {
    await page.setViewportSize(size);
    await fits(page);
    if (!SHOTS) continue;
    // As tall as the page, so that the menu bar covers nothing.
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width: size.width, height: Math.max(size.height, height) });
    await page.waitForTimeout(300);
    await page.screenshot({ path: `${SHOTS}/${name}-${lang}-${size.width}.png` });
  }
  await page.setViewportSize(was);
}

/** The day `n` days from today, by Bangkok's calendar. */
const day = (n: number) =>
  new Date(Date.now() + 7 * 3_600_000 + n * 86_400_000).toISOString().slice(0, 10);

const search = (page: Page) => page.getByLabel("Search to add products");
const found = (page: Page, model: string) =>
  page.getByRole("list", { name: "Products to add" }).getByRole("button", { name: new RegExp(model) });
async function add(page: Page, model: string) {
  await search(page).fill(model);
  await found(page, model).click();
}
async function dates(page: Page, from: number, to: number, line = 0) {
  for (const [label, n] of [
    ["Pickup", from],
    ["Return", to],
  ] as const) {
    await page.getByLabel(`${label}: Date`).nth(line).fill(day(n));
    await page.getByLabel(`${label}: Time`).nth(line).selectOption("10:00");
  }
}
async function start(page: Page, model: string, from: number, to: number) {
  await page.goto(`/${SHOP.slug}/new-order`);
  await page.getByLabel("Find a customer").fill("Anna");
  await page.getByRole("button", { name: /Anna Berg/ }).click();
  await add(page, model);
  await dates(page, from, to);
}
const line = (page: Page, i: number) => page.getByTestId(`new-line-${i}`);
const free = (page: Page, i: number) => line(page, i).getByTestId("line-free");
const button = (page: Page, how: "reserve" | "hold" | "draft") => page.getByTestId(`new-${how}`);
async function save(page: Page, how: "reserve" | "hold" | "draft") {
  await button(page, how).click();
  await expect(page).toHaveURL(new RegExp(`/${SHOP.slug}/orders/[0-9a-f-]{36}$`), { timeout: 20_000 });
  return (await page.getByRole("heading", { level: 1 }).textContent())!.replace(/\D/g, "");
}
const overbooking = (on: boolean) =>
  rows("update platform.tenants set allow_overbooking = $2 where id = $1", [SHOP.id, on]);

test("the count: green and red in the search, the second line short, who has it, in repair; Reserve grey, a draft possible", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await signIn(page);
  await start(page, FAZZIO, 20, 23);
  await expect(free(page, 0)).toHaveText("1 free");
  await expect(button(page, "hold")).toHaveText(/^Hold until \d\d:\d\d$|^Hold until \w+, /);
  const number = await save(page, "reserve");

  await start(page, CLICK, 21, 24);
  await expect(free(page, 0)).toHaveText("2 free");
  await add(page, CLICK);
  await expect(free(page, 1)).toHaveText("1 free");
  // The search takes off what the order holds already, and is read for its dates.
  await search(page).fill("a");
  await expect(found(page, CLICK).getByText("0 free")).toHaveClass(/text-destructive/);
  await expect(found(page, FAZZIO).getByText("0 free")).toHaveClass(/text-destructive/);
  await expect(found(page, NMAX).getByText("1 free")).toHaveClass(/text-leaf/);
  await look(page, "1-search");
  await add(page, CLICK);
  await expect(free(page, 2)).toHaveText(
    "None free for these dates. The last one is on another line of this order.",
  );
  await expect(button(page, "reserve")).toBeDisabled();
  await expect(button(page, "hold")).toBeDisabled();
  await line(page, 2).getByRole("button", { name: `Remove ${CLICK}` }).click();
  await expect(button(page, "reserve")).toBeEnabled();

  await add(page, FAZZIO);
  await expect(free(page, 2)).toHaveText(
    new RegExp(`^None free for these dates\\. #${number} has it until .+, 10:00\\.$`),
  );
  await add(page, PCX);
  await expect(free(page, 3)).toHaveText(`None free for these dates. PX1-${run.toUpperCase()} is in repair.`);
  await expect(button(page, "reserve")).toBeDisabled();
  await expect(button(page, "draft")).toBeEnabled();
  await look(page, "2-none-free");
  // Other dates: free again.
  await dates(page, 24, 26, 2);
  await expect(free(page, 2)).toHaveText("1 free");
});

test("a draft with a plate chosen is saved, says it holds nothing, counts live, and Reserve names the order in the way", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await signIn(page);
  await start(page, FAZZIO, 30, 33);
  await line(page, 0).getByTestId("choose-bike").click();
  await page.getByRole("dialog").getByRole("button", { name: `FZ1-${run.toUpperCase()}` }).click();
  await expect(line(page, 0).getByTestId("choose-bike")).toHaveText(`FZ1-${run.toUpperCase()}`);
  await expect(page.getByText("so the vehicle you chose isn't kept")).toBeVisible();
  await save(page, "draft");
  const draft = page.url();
  await expect(page.getByTestId("draft-holds-nothing")).toBeVisible();
  await expect(page.getByTestId("line-free")).toHaveText("1 free");
  await look(page, "3-draft");

  await start(page, FAZZIO, 31, 34);
  const number = await save(page, "reserve");
  await page.goto(draft);
  await expect(page.getByTestId("line-free")).toContainText(`#${number} has it until`);
  await page.getByTestId("main-action").click();
  // Reserved at once, with no window: the refusal stands on the page.
  await expect(page.getByTestId("refusal").first()).toContainText(`(order #${number})`);
  await look(page, "4-draft-refused");
});

test("a colleague was first: refused in words, and the line is counted again", async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page);
  await start(page, FAZZIO, 40, 42);
  await expect(button(page, "reserve")).toBeEnabled();
  const other = await page.context().newPage();
  await start(other, FAZZIO, 41, 43);
  const number = await save(other, "reserve");
  await other.close();
  await button(page, "reserve").click();
  await expect(page.getByTestId("refusal")).toContainText(`(order #${number})`);
  await expect(page.getByTestId("refusal")).toBeFocused();
  await expect(free(page, 0)).toContainText(`#${number} has it until`);
  await expect(button(page, "reserve")).toBeDisabled();
});

// Before the shop buys its second Fazzio, below.
test("short, then a bike comes free: counted again by itself, and at a click on the window; what was typed stays", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await signIn(page);
  await start(page, FAZZIO, 80, 82);
  await save(page, "reserve");
  const order = page.url().split("/").pop();
  /** The colleague's order moves to another week, or back. */
  const move = (days: number) =>
    withLocalStackDb(async (c) => {
      await c.query("begin");
      await c.query("set local session_replication_role = replica");
      await c.query(
        `update platform.reservations set starts_at = starts_at + $2 * interval '1 day', ends_at = ends_at + $2 * interval '1 day',
           block_period = tstzrange(lower(block_period) + $2 * interval '1 day', upper(block_period) + $2 * interval '1 day', '[)')
         where booking_id = $1`,
        [order, days],
      );
      await c.query(
        `update platform.unit_blocks b set period = r.block_period
         from platform.reservations r where r.id = b.reservation_id and r.booking_id = $1`,
        [order],
      );
      await c.query("commit");
    });
  await start(page, FAZZIO, 80, 82);
  await page.locator("#new-notes").fill("Hotel Sea View");
  await expect(free(page, 0)).toContainText("None free");
  await expect(button(page, "reserve")).toBeDisabled();
  await page.getByTestId("new-line-0-price").click();
  await page.getByLabel("Price a day").fill("27");
  await move(7);
  // Nobody touches the page.
  await expect(free(page, 0)).toHaveText("1 free", { timeout: 40_000 });
  await expect(page.getByLabel("Price a day")).toHaveValue("27");
  await expect(page.getByLabel("Price a day")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.locator("#new-notes")).toHaveValue("Hotel Sea View");
  await expect(button(page, "reserve")).toBeEnabled();

  await move(-7);
  await start(page, FAZZIO, 80, 82);
  await expect(free(page, 0)).toContainText("None free");
  await move(7);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(free(page, 0)).toHaveText("1 free", { timeout: 5_000 });
  await expect(button(page, "reserve")).toBeEnabled();
});

test("overbooking on: Reserve says 1 short; the red line stays on the order until a bike is set", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await signIn(page);
  await start(page, FAZZIO, 50, 52);
  const number = await save(page, "reserve");
  await overbooking(true);
  try {
    await start(page, FAZZIO, 50, 52);
    await expect(button(page, "reserve")).toHaveText("Reserve, 1 short");
    await look(page, "5-one-short");
    await save(page, "reserve");
    const short = page.getByTestId("still-short");
    await expect(short).toHaveText("Still 1 short.");
    await expect(page.getByTestId("line-free")).toContainText(`#${number} has it until`);
    await page.reload();
    await expect(short).toBeVisible();
    await look(page, "6-saved-short");
    // The shop buys one more: it can be set, and the red line goes.
    await addBikes(FAZZIO, ["FZ2"]);
    await page.reload();
    await expect(page.getByText("1 free now: set it with “Assign a bike”.")).toBeVisible();
    await page.getByRole("button", { name: "Assign a bike" }).click();
    const dialog = page.getByRole("dialog");
    await dialog.locator("[data-testid^='assign-unit-']").first().click();
    await expect(dialog).toBeHidden();
    await expect(short).toHaveCount(0);
  } finally {
    await overbooking(false);
  }
});

test("the pencil: Enter saves, Esc undoes, a higher price is taken, one over eleven times is refused at the field, the price stays when the dates change", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await signIn(page);
  await start(page, CLICK, 60, 63);
  const amount = page.getByTestId("new-line-0-amount");
  const price = page.getByTestId("new-line-0-price");
  await expect(price).toContainText(/3 days × .*250\.00/);
  await price.click();
  const field = page.getByLabel("Price a day");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("250.00");
  await field.fill("220");
  await field.press("Escape");
  await expect(price).toContainText("250.00");
  await expect(price).toBeFocused();

  await price.click();
  await field.fill("300");
  await field.press("Enter");
  await expect(amount).toContainText("900.00");
  await expect(line(page, 0)).toContainText(/List price .*250\.00 a day/);
  await price.click();
  await field.fill("2800");
  await field.press("Enter");
  await expect(line(page, 0).getByRole("alert")).toHaveText(
    /^That is more than eleven times the price\. At most .*2,750\.00 a day\.$/,
  );
  await expect(button(page, "reserve")).toBeDisabled();
  await look(page, "7-higher-refused");
  await field.fill("220");
  await look(page, "8-typing-a-price");
  await field.press("Enter");
  await expect(amount).toContainText("660.00");
  await expect(line(page, 0)).toContainText(/List price .*250\.00 a day/);
  await look(page, "9-price-changed");

  // Two days more: the price a day stays.
  await dates(page, 60, 65);
  await expect(amount).toContainText("1,100.00");
  // Leaving the field saves too; the list price takes the change off.
  await price.click();
  await field.fill("200");
  await page.locator("#new-notes").click();
  await expect(amount).toContainText("1,000.00");
  await page.getByTestId("new-line-0-price-undo").click();
  await expect(amount).toContainText("1,250.00");
  await price.click();
  await field.fill("200");
  await field.press("Enter");
  await expect(page.getByTestId("new-total")).toContainText("1,000.00");
  await save(page, "reserve");
  await expect(page.getByTestId("history")).toContainText("Price changed");
});

test("a refused price holds Reserve back for its own line; a price that no longer fits names its line and keeps its pencil", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await signIn(page);
  await start(page, CLICK, 90, 93);
  const price = page.getByTestId("new-line-0-price");
  await price.click();
  await page.getByLabel("Price a day").fill("2800");
  await page.keyboard.press("Enter");
  await expect(line(page, 0).getByRole("alert")).toBeVisible();
  await add(page, NMAX);
  await expect(free(page, 1)).toHaveText("1 free");
  await expect(page.getByTestId("new-line-1-price")).toBeVisible();
  await expect(line(page, 0).getByRole("alert")).toBeVisible();
  await expect(button(page, "reserve")).toBeDisabled();
  await page.getByLabel("Price a day").fill("240");
  await page.keyboard.press("Enter");
  await expect(button(page, "reserve")).toBeEnabled();

  const priced = (amount: number, period: string) =>
    rows("update platform.product_pricing set price_amount = $2, price_period = $3 where product_id = $1", [
      ids[CLICK],
      amount,
      period,
    ]);
  try {
    await priced(2000, "day");
    await dates(page, 90, 94);
    const refused = page.getByTestId("price-refused");
    await expect(refused).toHaveText(
      /^Line 1, Honda Click 125: That is more than eleven times the price\. At most .*220\.00 a day\.$/,
    );
    await look(page, "11-price-no-longer-fits");
    await priced(600000, "month");
    await dates(page, 90, 95);
    await expect(refused).toHaveText(
      "Line 1, Honda Click 125: This price was per day; the rental is now per month.",
    );
    await price.click();
    await page.getByLabel("Price a month").fill("5000");
    await page.keyboard.press("Enter");
    await expect(refused).toHaveCount(0);
    await expect(page.getByTestId("new-line-0-amount")).toContainText("5,000.00");
    await expect(button(page, "reserve")).toBeEnabled();
  } finally {
    await priced(25000, "day");
  }
});

/** The test's one member: a shop must keep an owner, so its check is off for this change alone. */
const role = (to: "owner" | "staff") =>
  withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("set local session_replication_role = replica");
    await c.query("update platform.memberships set role = $2 where tenant_id = $1", [SHOP.id, to]);
    await c.query("commit");
  });

test("the pencil on a monthly rental asks for the price a month; without the right there is none", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await signIn(page);
  await start(page, NMAX, 70, 75);
  const price = page.getByTestId("new-line-0-price");
  await expect(price).toContainText(/1 month × .*6,000\.00/);
  await price.click();
  await page.getByLabel("Price a month").fill("5500");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("new-line-0-amount")).toContainText("5,500.00");

  await rows("update platform.tenants set staff_can_change_price = false where id = $1", [SHOP.id]);
  await role("staff");
  try {
    await start(page, CLICK, 70, 72);
    await expect(line(page, 0)).toContainText(/2 days × .*250\.00/);
    await expect(price).toHaveCount(0);
  } finally {
    await role("owner");
  }
});

// The pencil on a saved order (one-order-page.md, 14.4).
const saved = (page: Page) => page.locator('[data-testid^="pencil-line-"]').first();
const says = (page: Page) => page.getByTestId("pencil-says");

test("a saved order: the sentence before Enter, Esc undoes, lower and higher, and what is paid too much", async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page);
  await start(page, CLICK, 110, 113);
  await save(page, "reserve");
  await saved(page).click();
  const field = page.getByLabel("Price a day");
  await expect(field).toBeFocused();
  await expect(field).toHaveValue("250.00");
  await field.fill("220");
  await expect(says(page)).toHaveText(/^.*90\.00 less to pay$/);
  await look(page, "11-saved-typing");
  await field.press("Escape");
  await expect(saved(page)).toContainText("250.00");
  await saved(page).click();
  await field.fill("220");
  // Enter stores what the sentence says, so it is there first.
  await expect(says(page)).toHaveText(/^.*90\.00 less to pay$/);
  await field.press("Enter");
  await expect(saved(page)).toContainText("220.00", { timeout: 20_000 });
  await expect(page.getByText(/List price .*250\.00 a day/).first()).toBeVisible();

  // Paid ฿660: ฿300 a day is ฿240 more, ฿200 a day is ฿60 too much.
  await page.getByRole("button", { name: "Take payment", exact: true }).first().click();
  await page.getByRole("button", { name: "Record", exact: true }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await saved(page).click();
  await field.fill("300");
  await expect(says(page)).toHaveText(/^.*240\.00 more to pay$/);
  await field.fill("200");
  await expect(says(page)).toHaveText(/^.*60\.00 too much paid$/);
  await look(page, "12-saved-paid");
  await field.press("Enter");
  await expect(saved(page)).toContainText("200.00", { timeout: 20_000 });
  await expect(page.getByTestId("history")).toContainText("Price of Honda Click 125");
  await look(page, "13-saved-after");
});

test("a saved monthly rental: From now on, or This month alone", async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page);
  await start(page, NMAX, 120, 215);
  await save(page, "reserve");
  await saved(page).click();
  const field = page.getByLabel("Price a month");
  await expect(page.getByRole("radio")).toHaveCount(2);
  await expect(page.getByRole("radio", { name: "From now on" })).toBeChecked();
  await page.getByRole("radio", { name: "This month" }).check();
  await field.fill("5500");
  await expect(says(page)).toHaveText(/^.*500\.00 less to pay$/);
  await look(page, "14-saved-month");
  await field.press("Enter");
  await expect(saved(page)).toContainText("5,500.00", { timeout: 20_000 });
  await expect(page.getByTestId("history")).toContainText("for this month only");
});

test("in Thai", async ({ page, baseURL }) => {
  test.setTimeout(150_000);
  await signIn(page);
  await page.context().addCookies([{ name: localeCookie, value: "th", url: baseURL! }]);
  await page.goto(`/${SHOP.slug}/new-order`);
  await page.locator("#product-search").fill("Fazzio");
  await page.locator("#product-results button").first().click();
  await page.locator("#product-search").fill("PCX");
  await page.locator("#product-results button").first().click();
  await expect(free(page, 0)).toHaveText(/^ว่าง \d$/);
  await expect(free(page, 1)).toContainText("ไม่มีว่างในช่วงวันนี้");
  await expect(button(page, "hold")).toHaveText(/^กันรถไว้ถึง /);
  await page.getByTestId("new-line-0-price").click();
  await expect(page.getByLabel("ราคาต่อวัน")).toBeFocused();
  await look(page, "10-new-order", "th");
});
