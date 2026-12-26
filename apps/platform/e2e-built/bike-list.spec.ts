// The list from which staff pick a bike, in a browser against the built app
// (one-order-page.md, section 20): on an order before pickup and on New
// order, on a phone (375 px) and a computer (1280 px). The shop, its bikes and
// what keeps them are made here, as the stack's owner, and taken away after.
import { expect as baseExpect, test, type Browser, type Locator, type Page } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { localeCookie } from "../i18n/config";
import { CashShop, makePeople, removePeople, type People } from "./cash-shop";

const expect = baseExpect.configure({ timeout: 15_000 });
/** Set to a folder to keep pictures of the screens, to look at them. */
const SHOTS = process.env.BIKE_LIST_SHOTS;
const WIDTHS = [375, 1280];
const CLICK = "Honda Click 125";
const CUSTOMER = "Anna Berg";

let people: People;
let shop: CashShop;
let customerId = "";
test.beforeAll(async ({ browser }, info) => {
  people = await makePeople(browser, info.project.use.baseURL!);
});
test.afterAll(() => removePeople(people));
test.beforeEach(async () => {
  shop = await CashShop.make(people);
  [{ id: customerId }] = await rows<{ id: string }>(
    "insert into platform.customers (tenant_id, full_name, phone) values ($1, $2, '+66812345678') returning id",
    [shop.id, CUSTOMER],
  );
});
test.afterEach(() => shop.remove());

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  withLocalStackDb(async (c) => (await c.query<T>(text, values)).rows);

type Model = { id: string; bikes: Record<string, string> };
async function model(name: string, plates: string[]): Promise<Model> {
  const [{ id }] = await rows<{ id: string }>(
    `insert into platform.products (tenant_id, name, type, vehicle_type)
     values ($1, $2, 'vehicle', 'motorbike') returning id`,
    [shop.id, name],
  );
  await rows(
    `insert into platform.product_pricing
       (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period)
     values ($1, $2, 'vehicle', 'THB', 'per_period', 25000, 'day')`,
    [id, shop.id],
  );
  const made: Model = { id, bikes: {} };
  for (const plate of plates) await addBike(made, plate);
  return made;
}
async function addBike(to: Model, plate: string) {
  const [{ id }] = await rows<{ id: string }>(
    `insert into platform.units (tenant_id, product_id, location_id, plate, status)
     values ($1, $2, $3, $4, 'active') returning id`,
    [shop.id, to.id, shop.place, plate],
  );
  to.bikes[plate] = id;
}
const status = (unit: string, to: string) =>
  rows("update platform.units set status = $2 where id = $1", [unit, to]);

/** 10:00 at the shop, `n` days from today. */
const at = async (n: number) =>
  (
    await rows<{ t: Date }>(
      "select (($1 || ' 10:00')::timestamp at time zone timezone) t from platform.locations where id = $2",
      [shop.day(-n), shop.place],
    )
  )[0].t.toISOString();

/** Calls an order function as Nok, of staff. */
async function asStaff<T extends object>(sql: string, values: unknown[]) {
  return withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ role: "authenticated", sub: people.staff.id }),
    ]);
    const { a } = (await c.query<{ a: T & { ok: boolean } }>(`select ${sql} a`, values)).rows[0];
    await c.query("commit");
    expect(a, JSON.stringify(a)).toMatchObject({ ok: true });
    return a;
  });
}
/** An order for 10:00 to 10:00, on a named bike or on any. */
async function booked(of: Model, from: number, to: number, plate?: string) {
  const { order_id: id } = await asStaff<{ order_id: string }>("platform.create_order($1, $2::jsonb)", [
    shop.id,
    JSON.stringify({
      channel: "walk_in",
      mode: "staff",
      action: "reserve",
      customer_id: customerId,
      lines: [
        {
          product_id: of.id,
          location_id: shop.place,
          starts_at: await at(from),
          ends_at: await at(to),
          quantity: 1,
          ...(plate ? { unit_ids: [of.bikes[plate]] } : {}),
        },
      ],
    }),
  ]);
  const [{ number }] = await rows<{ number: number }>("select number from platform.orders where id = $1", [id]);
  return { id, number: Number(number) };
}

/** One bike for every row of the list, asked about for 10 to 13 days from now. */
async function fleet() {
  const click = await model(CLICK, [
    "1AB-101", "1AB-102", "1AB-103", "2CD-201", "2CD-202", "2CD-203", "2CD-204",
  ]);
  const other = await booked(click, 11, 12, "2CD-201");
  const late = await booked(click, -3, -1, "2CD-202");
  // Handed over while its time ran: its end is ahead for the pickup alone.
  const ended = "update platform.rentals set ends_at = ends_at + $2::interval where order_id = $1";
  await rows(ended, [late.id, "30 days"]);
  await asStaff("platform.pick_up($1, $2, null)", [shop.id, late.id]);
  await rows(ended, [late.id, "-30 days"]);
  await status(click.bikes["2CD-203"], "maintenance");
  await rows(
    "insert into platform.unit_blocks (tenant_id, unit_id, kind, period) values ($1, $2, 'downtime', tstzrange($3, $4, '[)'))",
    [shop.id, click.bikes["2CD-204"], await at(9), await at(11)],
  );
  const mine = await booked(click, 10, 13, "1AB-101");
  return { click, other, late, mine };
}

const sheet = (page: Page) => page.getByRole("dialog");
const row = (page: Page, plate: string) =>
  sheet(page).getByTestId("bike-row").filter({ has: page.getByText(plate, { exact: true }) });
const bike = (page: Page, plate: string) => row(page, plate).getByRole("button");
const plates = async (page: Page) =>
  sheet(page)
    .getByTestId("bike-row")
    .locator(".font-mono")
    .allTextContents();
const choice = (within: Page | Locator) => within.getByTestId("choose-bike");

async function openOrder(browser: Browser, width: number, orderId: string) {
  const { page, errors } = await shop.open(browser, "staff", width);
  await page.goto(`/${shop.slug}/orders/${orderId}`);
  return { page, errors };
}
/** The list, read. */
async function openList(page: Page) {
  await choice(page).click();
  await expect(sheet(page).getByTestId("bike-list")).toHaveAttribute("aria-busy", "false");
}

/** Nothing wider than the screen, nor than the window; and a picture when asked for. */
async function look(page: Page, name: string) {
  const wide = await page.evaluate(() => ({
    page: Math.max(0, document.documentElement.scrollWidth - window.innerWidth),
    dialog: Math.max(
      0,
      ...[...document.querySelectorAll("dialog[open]")].map((d) => d.scrollWidth - d.clientWidth),
    ),
  }));
  expect(wide).toEqual({ page: 0, dialog: 0 });
  if (!SHOTS) return;
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/${name}-${page.viewportSize()!.width}.png` });
}
/** The same address in Thai, and back. */
async function inThai(page: Page, show: () => Promise<void>) {
  await page.context().addCookies([{ name: localeCookie, value: "th", url: new URL(page.url()).origin }]);
  await page.reload();
  await show();
  await page.context().clearCookies({ name: localeCookie });
  await page.reload();
}

for (const width of WIDTHS)
  test(`on an order at ${width} px: the plate opens the list, every row with its reason, the search, one press sets the bike`, async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    const { other, late, mine } = await fleet();
    const { page, errors } = await openOrder(browser, width, mine.id);
    await expect(choice(page)).toHaveText("1AB-101");
    await expect(page.getByRole("button", { name: "Change bike", exact: true })).toHaveCount(0);
    await look(page, "01-order");
    await openList(page);

    // Free ones first, the order's own among them with the tick.
    const inOrder = await plates(page);
    expect(inOrder.slice(0, 3).sort()).toEqual(["1AB-101", "1AB-102", "1AB-103"]);
    expect(inOrder.slice(3).sort()).toEqual(["2CD-201", "2CD-202", "2CD-203", "2CD-204"]);
    await expect(row(page, "1AB-101").getByTestId("bike-tick")).toBeVisible();
    await expect(sheet(page).getByTestId("bike-tick")).toHaveCount(1);
    await expect(row(page, "1AB-101")).toHaveText(/on this order$/);
    await expect(row(page, "1AB-102")).toHaveText(/free$/);
    await expect(row(page, "2CD-201")).toHaveText(new RegExp(`on #${other.number} until .+10:00$`));
    await expect(row(page, "2CD-202")).toHaveText(new RegExp(`out on #${late.number}, due back .+ late$`));
    await expect(row(page, "2CD-202").getByText("late", { exact: true })).toHaveClass(/text-destructive/);
    await expect(row(page, "2CD-203")).toHaveText(/in the workshop$/);
    await expect(row(page, "2CD-204")).toHaveText(/in the workshop until .+$/);
    for (const plate of inOrder.slice(3)) await expect(bike(page, plate)).toHaveCount(0);
    await expect(row(page, "2CD-201").getByRole("link", { name: `Order #${other.number}` })).toHaveAttribute(
      "href",
      `/${shop.slug}/orders/${other.id}`,
    );
    await expect(sheet(page)).not.toContainText(CUSTOMER);
    await expect(sheet(page).getByTestId("bike-first")).toHaveCount(0);
    // A finger high, each of them.
    for (const box of await sheet(page).getByTestId("bike-row").all())
      expect((await box.boundingBox())!.height).toBeGreaterThanOrEqual(44);
    await look(page, "02-order-list");

    // The search stands still while the list gets shorter.
    const search = sheet(page).getByLabel("Search by plate");
    const before = (await search.boundingBox())!.y;
    await search.fill("2cd 201");
    await expect(sheet(page).getByTestId("bike-row")).toHaveCount(1);
    await expect(row(page, "2CD-201")).toBeVisible();
    expect((await search.boundingBox())!.y).toBeCloseTo(before, 0);
    // Behind no phone keyboard: it stands in the upper part of the screen.
    if (width === 375) expect(before).toBeLessThan(812 / 3);
    await look(page, "03-search");
    await search.fill("zzz");
    await expect(sheet(page)).toContainText("No bike with this plate.");
    await search.fill("");

    // One press, no second button.
    await bike(page, "1AB-102").click();
    await expect(sheet(page)).toBeHidden();
    await expect(choice(page)).toHaveText("1AB-102");
    await page.reload();
    await expect(choice(page)).toHaveText("1AB-102");
    await inThai(page, async () => {
      await openList(page);
      await look(page, "04-order-list-thai");
    });
    expect(errors).toEqual([]);
    await page.context().close();
  });

test("the keyboard alone: open, type a plate, arrow down, Enter; the focus is back on the plate", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { mine } = await fleet();
  const { page } = await openOrder(browser, 1280, mine.id);
  await expect(choice(page)).toHaveText("1AB-101");
  // A key pressed before the page's code is there is lost (a click is kept).
  await page.waitForLoadState("networkidle");
  await choice(page).focus();
  await page.keyboard.press("Enter");
  await expect(sheet(page).getByLabel("Search by plate")).toBeFocused();
  await page.keyboard.type("103");
  await expect(sheet(page).getByTestId("bike-row")).toHaveCount(1);
  await page.keyboard.press("ArrowDown");
  await expect(bike(page, "1AB-103")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(sheet(page)).toBeHidden();
  await expect(choice(page)).toHaveText("1AB-103");
  await expect(choice(page)).toBeFocused();
  // Escape leaves everything as it was.
  await page.keyboard.press("Enter");
  await expect(sheet(page).getByTestId("bike-row")).toHaveCount(7);
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toBeHidden();
  await expect(choice(page)).toHaveText("1AB-103");
  await page.context().close();
});

for (const width of WIDTHS)
  test(`a line without a bike at ${width} px: "Assign a bike", and the best free one on top`, async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const click = await model(CLICK, ["1AB-101"]);
    await booked(click, 10, 13);
    await rows("update platform.tenants set allow_overbooking = true where id = $1", [shop.id]);
    const short = await booked(click, 10, 13);
    const { page } = await openOrder(browser, width, short.id);
    await expect(choice(page)).toHaveText("Assign a bike");
    await openList(page);
    await expect(sheet(page)).toContainText("None is free for these dates.");
    await expect(sheet(page).getByTestId("bike-first")).toHaveCount(0);
    await look(page, "05-none-free");
    await page.keyboard.press("Escape");
    await addBike(click, "1AB-102");
    await openList(page);
    await expect(sheet(page).getByRole("list", { name: "Bikes" }).getByRole("button").first()).toHaveText(
      "The best free one",
    );
    await look(page, "06-assign-a-bike");
    await sheet(page).getByTestId("bike-first").click();
    await expect(sheet(page)).toBeHidden();
    await expect(choice(page)).toHaveText("1AB-102");
    await page.context().close();
  });

for (const width of WIDTHS)
  test(`somebody was faster at ${width} px: refused, and the list shows who took it`, async ({ browser }) => {
    test.setTimeout(120_000);
    const { click, mine } = await fleet();
    const { page } = await openOrder(browser, width, mine.id);
    await openList(page);
    const theirs = await booked(click, 10, 13, "1AB-102");
    await bike(page, "1AB-102").click();
    await expect(sheet(page).getByText("Somebody was faster. Choose another bike.")).toBeFocused();
    await expect(row(page, "1AB-102")).toHaveText(new RegExp(`on #${theirs.number} until .+$`));
    await expect(bike(page, "1AB-102")).toHaveCount(0);
    await look(page, "07-somebody-was-faster");
    await bike(page, "1AB-103").click();
    await expect(sheet(page)).toBeHidden();
    await expect(choice(page)).toHaveText("1AB-103");
    await page.context().close();
  });

for (const saved of [true, false])
  test(`the answer to the press is lost, the bike ${saved ? "was" : "was not"} set: the window says so, and the same press again is right`, async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const { mine } = await fleet();
    const { page } = await openOrder(browser, 375, mine.id);
    await openList(page);
    let cut = true;
    await page.route("**/orders/**", async (route) => {
      if (route.request().method() !== "POST" || !cut) return route.fallback();
      cut = false;
      if (saved) await route.fetch();
      await route.abort("connectionreset");
    });
    await bike(page, "1AB-102").click();
    await expect(
      sheet(page).getByText("No answer came back. Press the bike again: that does no harm."),
    ).toBeFocused();
    await expect(bike(page, "1AB-102")).toHaveAttribute("aria-pressed", String(saved));
    if (!saved) await look(page, "08-no-answer");
    // The message is there first; the window takes the next press once the list
    // has been read again.
    await expect(sheet(page).getByTestId("bike-list")).toHaveAttribute("aria-busy", "false");
    await bike(page, "1AB-102").click();
    await expect(sheet(page)).toBeHidden();
    // The page behind says what is on the order, too.
    await expect(choice(page)).toHaveText("1AB-102");
    await page.context().close();
  });

for (const width of WIDTHS)
  test(`the order's own bike at ${width} px: in the workshop on its row; lost: the line on top`, async ({
    browser,
  }) => {
    test.setTimeout(120_000);
    const { click, mine } = await fleet();
    await status(click.bikes["1AB-101"], "maintenance");
    const { page } = await openOrder(browser, width, mine.id);
    await openList(page);
    await expect(row(page, "1AB-101")).toHaveText(/on this order · in the workshop$/);
    await look(page, "09-own-bike-in-workshop");
    await status(click.bikes["1AB-101"], "lost");
    await page.reload();
    await openList(page);
    await expect(sheet(page).getByTestId("bike-gone")).toHaveText(
      "1AB-101 is no longer in the fleet. Choose another.",
    );
    await expect(row(page, "1AB-101")).toHaveCount(0);
    await look(page, "10-own-bike-lost");
    await bike(page, "1AB-103").click();
    await expect(sheet(page)).toBeHidden();
    await expect(choice(page)).toHaveText("1AB-103");
    await page.context().close();
  });

test("New order: a colleague takes the chosen bike first; Reserve is refused and the plate says who has it", async ({
  browser,
}) => {
  test.setTimeout(120_000);
  const { click } = await fleet();
  const { page } = await shop.open(browser, "staff", 375);
  await page.goto(`/${shop.slug}/new-order`);
  await page.getByLabel("Find a customer").fill("Anna");
  await page.getByRole("button", { name: /Anna Berg/ }).click();
  await page.getByLabel("Search to add products").fill(CLICK);
  await page
    .getByRole("list", { name: "Products to add" })
    .getByRole("button", { name: new RegExp(CLICK) })
    .click();
  for (const [label, n] of [["Pickup", 20], ["Return", 22]] as const) {
    await page.getByLabel(`${label}: Date`).fill(shop.day(-n));
    await page.getByLabel(`${label}: Time`).selectOption("10:00");
  }
  await openList(page);
  await bike(page, "1AB-103").click();
  const reserve = page.getByTestId("new-reserve");
  await expect(reserve).toBeEnabled();
  await expect(page.getByTestId("line-free")).toHaveAttribute("data-short", "false");
  const theirs = await booked(click, 19, 21, "1AB-103");
  await reserve.click();
  await expect(page.getByTestId("refusal")).toContainText(`(order #${theirs.number})`);
  await expect(page.getByTestId("bike-kept")).toContainText(`on #${theirs.number} until`);
  await expect(reserve).toBeDisabled();
  await page.context().close();
});

for (const width of WIDTHS)
  test(`New order at ${width} px: the list for the dates typed, a chosen plate turns grey with its reason, two lines on one bike`, async ({
    browser,
  }) => {
    test.setTimeout(150_000);
    const { other } = await fleet();
    const { page } = await shop.open(browser, "staff", width);
    const line = (i: number) => page.getByTestId(`new-line-${i}`);
    const reserve = page.getByTestId("new-reserve");
    const add = async () => {
      await page.getByLabel("Search to add products").fill(CLICK);
      await page
        .getByRole("list", { name: "Products to add" })
        .getByRole("button", { name: new RegExp(CLICK) })
        .click();
    };
    const dates = async (i: number, from: number, to: number) => {
      for (const [label, n] of [["Pickup", from], ["Return", to]] as const) {
        await page.getByLabel(`${label}: Date`).nth(i).fill(shop.day(-n));
        await page.getByLabel(`${label}: Time`).nth(i).selectOption("10:00");
      }
    };
    const list = async (i: number) => {
      await choice(line(i)).click();
      await expect(sheet(page).getByTestId("bike-list")).toHaveAttribute("aria-busy", "false");
    };
    await page.goto(`/${shop.slug}/new-order`);
    await page.getByLabel("Find a customer").fill("Anna");
    await page.getByRole("button", { name: /Anna Berg/ }).click();
    await add();
    await dates(0, 20, 22);
    await expect(choice(line(0))).toHaveText("Any free vehicle");
    await list(0);
    await expect(sheet(page).getByTestId("bike-first")).toHaveText("Any free vehicle");
    await expect(bike(page, "2CD-201")).toBeVisible();
    await look(page, "11-new-order-list");
    await bike(page, "2CD-201").click();
    await expect(sheet(page)).toBeHidden();
    await expect(choice(line(0))).toHaveText("2CD-201");
    await expect(choice(line(0))).toBeFocused();
    await expect(reserve).toBeEnabled();

    // Other dates: another order has it then.
    await dates(0, 10, 13);
    await expect(line(0).getByTestId("bike-kept")).toHaveText(new RegExp(`^on #${other.number} until .+10:00$`));
    await expect(choice(line(0))).toHaveClass(/text-muted-foreground/);
    await expect(reserve).toBeDisabled();
    await expect(page.getByTestId("new-hold")).toBeDisabled();
    // A draft holds no bike, so it can be saved all the same.
    await expect(page.getByTestId("new-draft")).toBeEnabled();
    await look(page, "12-new-order-plate-taken");
    await list(0);
    await expect(bike(page, "2CD-201")).toHaveCount(0);
    // The order opens beside this one: what was typed stays.
    await expect(row(page, "2CD-201").getByRole("link")).toHaveAttribute("target", "_blank");
    await bike(page, "1AB-102").click();
    await expect(line(0).getByTestId("bike-kept")).toBeEmpty();
    await expect(reserve).toBeEnabled();

    // A second line from the very moment the first ends: touching counts.
    await add();
    await dates(1, 13, 14);
    await list(1);
    await expect(row(page, "1AB-102")).toHaveText(/on another line of this order$/);
    await expect(bike(page, "1AB-102")).toHaveCount(0);
    await look(page, "13-new-order-other-line");
    await bike(page, "1AB-103").click();
    await expect(reserve).toBeEnabled();
    // The first line reaches into the second's bike by its dates alone.
    await dates(1, 20, 21);
    await list(1);
    await bike(page, "1AB-102").click();
    await expect(reserve).toBeEnabled();
    await dates(1, 13, 14);
    await expect(line(1).getByTestId("bike-kept")).toHaveText("on another line of this order");
    await expect(reserve).toBeDisabled();
    await look(page, "14-new-order-same-bike-twice");
    await dates(1, 20, 21);
    await expect(reserve).toBeEnabled();
    await reserve.click();
    await expect(page).toHaveURL(new RegExp(`/${shop.slug}/orders/[0-9a-f-]{36}$`), { timeout: 20_000 });
    await expect(choice(page).nth(0)).toHaveText("1AB-102");
    await expect(choice(page).nth(1)).toHaveText("1AB-102");
    await page.context().close();
  });
