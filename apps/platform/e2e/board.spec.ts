/**
 * Phase 3 stage 10's browser tests (docs/phase-3-plan.md §8 row 10): the
 * Today board, the order list and Settings › Orders, at 375 and 1280 px,
 * in English and Thai. Orders are made through New order; the clean-up
 * gives every bike back (e2e/orders.ts releaseMade()).
 *
 * Bikes no other browser test books, one per width so the two widths never
 * meet: Yamaha Aerox 155 (DEMO-011, DEMO-012) for the board, Honda NX500
 * (DEMO-017, DEMO-018) for the permissions, Honda Giorno (DEMO-016) and
 * Honda CB500X (DEMO-019) for the search. The demo gives them no price; the
 * tests give them one, as the shop's owner would.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { acquireFileLock } from "./file-lock";
import { demo } from "./helpers";
import {
  addProduct,
  bangkokNow,
  BSR,
  CLICK,
  dayAfter,
  farDay,
  newCustomer,
  placeOrder,
  releaseMade,
  service,
  setWhen,
  signInAs,
  status,
} from "./orders";
import { ownerClient } from "./shop-settings";

const isPhone = (name: string) => name === "phone";
const expect = baseExpect.configure({ timeout: 15_000 });

async function shot(page: Page, name: string, project: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({
    path: join(dir, `${name}-${project}.png`),
    fullPage: true,
  });
}

test.afterEach(async ({ page }, info) => {
  if (info.status !== info.expectedStatus && process.env.SHOTS_DIR) {
    const name = info.title.replace(/[^a-z0-9]+/gi, "-").slice(0, 40);
    await page
      .screenshot({
        path: join(
          process.env.SHOTS_DIR,
          `fail-${name}-${info.project.name}.png`,
        ),
      })
      .catch(() => {});
  }
  await releaseMade();
});

const who = (prefix: string) =>
  `${prefix} ${Math.random().toString(36).slice(2, 7)}`;

/** Gives a product a day price as the owner (save_product_pricing). */
async function price(name: string, perDay: number) {
  const owner = await ownerClient(demo.bsrOwner, BSR);
  const product = await owner.db
    .from("products")
    .select("id")
    .eq("tenant_id", owner.tenantId)
    .eq("name", name);
  if (product.error || product.data.length !== 1)
    throw product.error ?? new Error(name);
  const priced = await owner.db.rpc("save_product_pricing", {
    p_product_id: product.data[0].id,
    p_settings: {
      pricing_method: "per_period",
      price_amount: perDay * 100,
      price_period: "day",
    },
  } as never);
  if (priced.error) throw priced.error;
}

/** A New order with one vehicle on a named plate, reserved. Returns its URL. */
async function reserve(
  page: Page,
  product: string,
  plate: string,
  pickup: { date: string; time: string },
  back: { date: string; time: string },
  customer = who("Board"),
) {
  await page.goto(`/${BSR}/new-order`);
  await newCustomer(page, customer);
  await addProduct(page, product);
  await setWhen(page, "Pickup", pickup.date, pickup.time);
  await setWhen(page, "Return", back.date, back.time);
  await page
    .getByLabel("Vehicle", { exact: true })
    .selectOption({ label: plate });
  return placeOrder(page, "Reserve");
}

async function pickUp(page: Page) {
  await page.getByTestId("main-action").click();
  const deposit = page
    .getByRole("dialog")
    .getByRole("checkbox", { name: /Take the deposit now/ });
  if (await deposit.isVisible()) await deposit.uncheck();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Pick up" })
    .click();
  await expect(status(page)).toHaveText("Picked up");
}

/** The order number on an order page. */
async function numberOf(page: Page): Promise<number> {
  const text = await page.getByRole("heading", { level: 1 }).innerText();
  const match = /#(\d+)/.exec(text);
  if (!match) throw new Error(`no order number in "${text}"`);
  return Number(match[1]);
}

const noSideScroll = (page: Page) =>
  page.evaluate(
    () => document.documentElement.scrollWidth <= window.innerWidth + 1,
  );

test("the Today board: tabs with counts, Late highlighted, a late return and a booking at risk", async ({
  page,
}, info) => {
  test.setTimeout(4 * 60_000);
  const plate = isPhone(info.project.name) ? "DEMO-011" : "DEMO-012";
  await price("Yamaha Aerox 155 (2nd Gen)", 300);
  await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);

  // The bike booked from tomorrow, then the two days before now on the
  // same bike, due back three hours ago and picked up: a late return past
  // the hour's grace, and tomorrow's booking at risk (its bike still out,
  // overdue), as a shop's next booking is made before a bike goes late.
  const today = bangkokNow(30).date;
  await reserve(
    page,
    "Yamaha Aerox",
    plate,
    { date: dayAfter(today), time: "10:00" },
    { date: dayAfter(today, 2), time: "10:00" },
  );
  const riskNumber = await numberOf(page);
  const lateUrl = await reserve(
    page,
    "Yamaha Aerox",
    plate,
    bangkokNow(30, -(2 * 24 * 60 + 180)),
    bangkokNow(30, -180),
  );
  const lateNumber = await numberOf(page);
  await pickUp(page);

  await page.goto(`/${BSR}/dashboard`);
  const tabs = page.getByRole("tablist", { name: "When" });
  for (const name of ["Today", "Tomorrow", "Upcoming", "Late"])
    await expect(
      tabs.getByRole("tab", { name: new RegExp(name) }),
    ).toBeVisible();
  // Late is highlighted while it has something in it.
  const late = tabs.getByRole("tab", { name: /Late/ });
  await expect(late.locator("[data-alert]")).toBeVisible();
  expect(
    Number(await late.locator("[data-alert]").innerText()),
  ).toBeGreaterThan(0);

  // Bookings at risk, above the tabs, with the reason.
  const risk = page.getByTestId("board-at-risk");
  await expect(risk).toContainText("vehicle still out on an overdue rental");

  // Tomorrow: the booking, flagged.
  await tabs.getByRole("tab", { name: /Tomorrow/ }).click();
  const tomorrowItem = page
    .getByRole("tabpanel")
    .getByTestId("board-item")
    .filter({ hasText: `order #${riskNumber}` });
  await expect(tomorrowItem).toContainText(plate);
  await expect(tomorrowItem).toContainText("At risk");
  await expect(tomorrowItem).toContainText("Pickup 10:00");

  // Late: the late return, with how late, opening its order.
  await late.click();
  await expect(page).toHaveURL(/view=late/);
  const lateItem = page
    .getByRole("tabpanel")
    .getByRole("region", { name: /Overdue vehicles/ })
    .getByTestId("board-item")
    .filter({ hasText: `order #${lateNumber}` });
  await expect(lateItem).toContainText(plate);
  await expect(lateItem).toContainText(/late today|day late|days late/);
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, "board-late", info.project.name);
  await lateItem.getByRole("link").click();
  await expect(page).toHaveURL(lateUrl);

  // The list's at-risk filter finds the booking (the board's link).
  await page.goto(`/${BSR}/dashboard`);
  await page
    .getByRole("link", { name: "See all bookings at risk in Orders" })
    .click();
  await expect(page).toHaveURL(/atRisk=1/);
  await expect(
    page.getByTestId("order-row").filter({ hasText: `#${riskNumber}` }),
  ).toBeVisible();
});

test("a mechanic sees the board with no customer, each item opening its bike", async ({
  page,
}, info) => {
  test.skip(isPhone(info.project.name), "one width is enough");
  await signInAs(page, demo.bsrMechanic, `/${BSR}/dashboard`);
  await expect(page.getByRole("tablist", { name: "When" })).toBeVisible();
  // The demo's bookings are on the board; none of them shows a phone.
  await expect(page.getByText("+66")).toHaveCount(0);
  const links = page.getByTestId("board-item").getByRole("link");
  for (const href of await links.evaluateAll((as) =>
    as.map((a) => a.getAttribute("href")),
  ))
    expect(href).not.toMatch(/\/orders\//);
  await expect(
    page.getByRole("link", { name: /See all bookings at risk/ }),
  ).toHaveCount(0);
});

test("the order list: search by plate, phone and number, filters and paging links", async ({
  page,
}, info) => {
  test.setTimeout(3 * 60_000);
  // The full name to price it; its start to find it on New order.
  const [product, full] = isPhone(info.project.name)
    ? ["Honda Giorno", "Honda Giorno"]
    : ["Honda CB500X", "Honda CB500X (2022-2023)"];
  const plate = isPhone(info.project.name) ? "DEMO-016" : "DEMO-019";
  await price(full, 500);
  await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
  const day = farDay();
  const customer = who("Search");
  await reserve(
    page,
    product,
    plate,
    { date: day, time: "10:00" },
    { date: dayAfter(day, 2), time: "10:00" },
    customer,
  );
  const number = await numberOf(page);

  await page.goto(`/${BSR}/orders`);
  const search = page.getByRole("searchbox", { name: "Find an order" });
  const row = page.getByTestId("order-row").filter({ hasText: `#${number}` });

  // By plate.
  await search.fill(plate);
  await search.press("Enter");
  await expect(page).toHaveURL(new RegExp(`q=${plate}`));
  await expect(row).toContainText(customer);
  await expect(row).toContainText(plate);
  await expect(row).toContainText("Reserved");

  // By phone, typed as a local number (newCustomer gives +66 81 234 5678):
  // newest first, so this order is on the first page.
  await search.fill("081-234-5678");
  await search.press("Enter");
  await expect(row).toBeVisible();

  // "#number": that order only.
  await search.fill(`#${number}`);
  await search.press("Enter");
  await expect(page.getByTestId("order-row")).toHaveCount(1);
  await expect(row).toBeVisible();
  await expect(
    page.getByRole("heading", { name: /1 order for/ }),
  ).toBeVisible();

  // A quick filter keeps the search; "Overdue" has no reserved order.
  await page.getByRole("link", { name: "Overdue", exact: true }).click();
  await expect(page).toHaveURL(/filter=overdue/);
  await expect(page.getByTestId("order-row")).toHaveCount(0);
  await expect(page.getByText(/No orders match/)).toBeVisible();
  await page.getByRole("link", { name: "Upcoming", exact: true }).click();
  await expect(row).toBeVisible();

  // The full filters: Status "Picked up" leaves it out; "Reserved" and
  // the counter keep it.
  await page.getByText("More filters").click();
  const filters = page.getByTestId("full-filters");
  await filters.getByLabel("Picked up").check();
  await filters.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/status=picked_up/);
  await expect(row).toHaveCount(0);
  await filters.getByLabel("Picked up").uncheck();
  await filters.getByLabel("Reserved").check();
  await filters.getByLabel("Counter").check();
  await filters.getByLabel("Rentals from").fill(day);
  await filters.getByRole("button", { name: "Apply filters" }).click();
  await expect(page).toHaveURL(/status=reserved/);
  await expect(page).toHaveURL(/channel=walk_in/);
  await expect(row).toBeVisible();
  await expect(page.getByText("More filters (3 on)")).toBeVisible();
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, "order-list", info.project.name);

  // Paging: a page past the end says nothing matches, with a way back.
  await page.goto(`/${BSR}/orders?page=500`);
  await expect(page.getByText(/No orders match/)).toBeVisible();
  await page.goto(`/${BSR}/orders`);
  const total = Number(
    /(\d+)/.exec(
      await page.getByRole("heading", { name: /orders?$/ }).innerText(),
    )?.[1] ?? 0,
  );
  if (total > 25) {
    await page.getByRole("link", { name: "Next" }).click();
    await expect(page).toHaveURL(/page=2/);
    await expect(page.getByText(/Page 2 of/)).toBeVisible();
    await page.getByRole("link", { name: "Previous" }).click();
    await expect(page.getByText(/Page 1 of/)).toBeVisible();
  }

  // Clicking a row opens the order.
  await page.goto(`/${BSR}/orders?q=%23${number}`);
  await row.getByRole("link").click();
  await expect(page).toHaveURL(/\/bsr\/orders\/[0-9a-f-]{36}$/);
});

test("drivers are told the order list is not theirs", async ({
  page,
}, info) => {
  test.skip(isPhone(info.project.name), "one width is enough");
  await signInAs(page, demo.bsrDriver, `/${BSR}/orders`);
  await expect(page.getByTestId("orders-not-allowed")).toBeVisible();
  await expect(page.getByTestId("order-row")).toHaveCount(0);
});

test("Settings › Orders: the time step saved here is followed by every picker", async ({
  page,
}, info) => {
  test.setTimeout(3 * 60_000);
  const release = await acquireFileLock(
    join(tmpdir(), "mango-e2e-time-step-bsr.lock"),
  );
  const owner = await ownerClient(demo.bsrOwner, BSR);
  const restore = async () => {
    const { error } = await owner.db.rpc("save_order_settings", {
      p_tenant_id: owner.tenantId,
      p_settings: {
        time_step_minutes: 15,
        overdue_alert_days: [1, 3, 15, 30],
        archive_after_days: 7,
      },
    });
    if (error) throw error;
  };
  try {
    await signInAs(page, demo.bsrOwner, `/${BSR}/settings/orders`);
    await expect(
      page.getByRole("heading", { level: 1, name: "Orders" }),
    ).toBeVisible();
    await expect(page.getByLabel("Alert the shop after (days)")).toHaveValue(
      "1, 3, 15, 30",
    );
    // The six staff permissions, each a box of its own.
    for (const name of [
      "Change a price",
      "Waive a late-return charge",
      "Edit a recorded return time",
      "Undo the last step of an order",
      "Refund money",
      "Write off a credit",
    ])
      await expect(page.getByRole("checkbox", { name })).toBeVisible();

    // A wrong value is said under its box, nothing saved.
    await page.getByLabel("Archive settled orders after (days)").fill("0");
    await page.getByRole("button", { name: "Save order settings" }).click();
    await expect(
      page.getByText("Enter whole days from 1 to 365."),
    ).toBeVisible();

    await page.getByLabel("Archive settled orders after (days)").fill("9");
    await page.getByLabel("Alert the shop after (days)").fill("2 5 2");
    await page
      .getByLabel("Time step for pickup and return times")
      .selectOption({ label: "Every 30 minutes" });
    await page.getByRole("button", { name: "Save order settings" }).click();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    expect(await noSideScroll(page)).toBe(true);
    await shot(page, "settings-orders", info.project.name);
    await page.reload();
    await expect(page.getByLabel("Alert the shop after (days)")).toHaveValue(
      "2, 5",
    );
    await expect(
      page.getByLabel("Archive settled orders after (days)"),
    ).toHaveValue("9");

    // New order's pickers, and a downtime's boxes, follow it.
    await page.goto(`/${BSR}/new-order`);
    await addProduct(page, CLICK);
    const times = page.getByLabel("Pickup: Time");
    await expect(times).toHaveAttribute("data-step", "30");
    expect(await times.locator("option").allTextContents()).not.toContain(
      "10:15",
    );
    const unit = await service()
      .from("units")
      .select("id")
      .eq("plate", "DEMO-019");
    if (unit.error || !unit.data[0]) throw unit.error ?? new Error("DEMO-019");
    await page.goto(`/${BSR}/fleet/units/${unit.data[0].id}`);
    await expect(page.getByLabel(/^From/)).toHaveAttribute("step", "1800");
  } finally {
    try {
      await restore();
    } finally {
      release();
    }
  }
});

test("Settings › Orders: a staff permission switches the order page, and the database refuses once it is off", async ({
  page,
  browser,
}, info) => {
  test.setTimeout(4 * 60_000);
  const release = await acquireFileLock(
    join(tmpdir(), "mango-e2e-staff-permissions-bsr.lock"),
  );
  const plate = isPhone(info.project.name) ? "DEMO-017" : "DEMO-018";
  await price("Honda NX500", 600);
  // The owner, in a browser of their own.
  const ownerContext = await browser.newContext({
    baseURL: info.project.use.baseURL,
  });
  const ownerPage = await ownerContext.newPage();
  const setUndo = async (on: boolean) => {
    await ownerPage.goto(`/${BSR}/settings/orders`);
    const box = ownerPage.getByRole("checkbox", {
      name: "Undo the last step of an order",
    });
    await box.setChecked(on);
    await ownerPage
      .getByRole("button", { name: "Save staff permissions" })
      .click();
    await expect(ownerPage.getByText("Saved", { exact: true })).toBeVisible();
  };
  try {
    await signInAs(ownerPage, demo.bsrOwner, `/${BSR}/settings/orders`);
    await setUndo(false);
    await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
    await reserve(
      page,
      "Honda NX500",
      plate,
      bangkokNow(30, -60),
      bangkokNow(30, 180),
    );
    await pickUp(page);
    const more = page.getByRole("button", { name: "More actions" });
    await more.click();
    await expect(
      page
        .getByRole("menu")
        .getByRole("menuitem", { name: "Undo the last step" }),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");

    // On: the order page offers it.
    await setUndo(true);
    await page.reload();
    await more.click();
    await page.getByRole("menuitem", { name: "Undo the last step" }).click();
    // Off again under the open page: the database refuses, in words.
    await setUndo(false);
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Undo" })
      .click();
    await expect(page.getByTestId("refusal")).toHaveAttribute(
      "data-reason",
      "not_allowed",
    );
    await expect(status(page)).toHaveText("Picked up");
    // And a staff member can't open Settings › Orders at all.
    await page.goto(`/${BSR}/settings/orders`);
    await expect(
      page.getByRole("heading", { name: "Page not found" }),
    ).toBeVisible();
  } finally {
    try {
      const owner = await ownerClient(demo.bsrOwner, BSR);
      const { error } = await owner.db.rpc("save_staff_permissions", {
        p_tenant_id: owner.tenantId,
        p_permissions: { staff_can_revert: false },
      });
      if (error) throw error;
    } finally {
      await ownerContext.close();
      release();
    }
  }
});

test("Thai at phone width: the board, the list and Settings › Orders", async ({
  page,
  context,
}, info) => {
  test.skip(!isPhone(info.project.name), "phone width only");
  test.setTimeout(120_000);
  await signInAs(page, demo.bsrOwner, `/${BSR}/dashboard`);
  await context.addCookies([
    { name: "mw_locale", value: "th", url: new URL(page.url()).origin },
  ]);
  await page.goto(`/${BSR}/dashboard`);
  await expect(page.getByRole("tab", { name: /ล่าช้า/ })).toBeVisible();
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, "board-th", info.project.name);
  await page.goto(`/${BSR}/orders`);
  await expect(
    page.getByRole("searchbox", { name: "ค้นหาออเดอร์" }),
  ).toBeVisible();
  await expect(page.getByText("ตัวกรองเพิ่มเติม")).toBeVisible();
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, "order-list-th", info.project.name);
  await page.goto(`/${BSR}/settings/orders`);
  await expect(
    page.getByRole("button", { name: "บันทึกการตั้งค่าออเดอร์" }),
  ).toBeVisible();
  expect(await noSideScroll(page)).toBe(true);
  await shot(page, "settings-orders-th", info.project.name);
});

test("screenshots in English for the PR", async ({ page }, info) => {
  test.skip(!process.env.SHOTS_DIR, "only when SHOTS_DIR is set");
  await signInAs(page, demo.bsrOwner, `/${BSR}/dashboard`);
  await expect(page.getByRole("tablist", { name: "When" })).toBeVisible();
  await shot(page, "board", info.project.name);
  await page.goto(`/${BSR}/orders`);
  await expect(
    page.getByRole("searchbox", { name: "Find an order" }),
  ).toBeVisible();
  await shot(page, "orders", info.project.name);
  await page.goto(`/${BSR}/settings/orders`);
  await expect(
    page.getByRole("button", { name: "Save order settings" }),
  ).toBeVisible();
  await shot(page, "settings-orders-en", info.project.name);
});
