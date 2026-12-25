/**
 * Phase 3 stage 10's browser tests (docs/phase-3-plan.md §8 row 10): the
 * Today board, the order list and Settings › Orders, at 375 and 1280 px,
 * in English and Thai. Orders are made through New order; the clean-up
 * gives every bike back (e2e/orders.ts releaseMade()).
 *
 * Bikes no other browser test books, one per width so the two widths never
 * meet: Yamaha Aerox 155 (DEMO-011, DEMO-012) for the board, Honda NX500
 * (DEMO-017, DEMO-018) for the permissions, Honda Giorno (DEMO-016) for the
 * phone's search, Honda CB500X (DEMO-019) for the swaps. The demo gives them
 * no price; the tests give them one, as the shop's owner would. The desktop's
 * search books a vehicle of its own, so that only the swaps, under their
 * lock, price the CB500X (issue 215).
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { acquireFileLock } from "./file-lock";
import { typeReadings } from "./handover";
import { demo } from "./helpers";
import {
  addProduct,
  bangkokNow,
  BSR,
  CLICK,
  dayAfter,
  farDay,
  newCustomer,
  orderIdOf,
  placeOrder,
  releaseMade,
  service,
  setWhen,
  signInAs,
  status,
} from "./orders";
import { ownVehicle, retireOwned } from "./own-fleet";
import { ownerClient } from "./shop-settings";
import { deviceOf, SHOP_SETTINGS } from "./shop-projects";

const isPhone = (name: string) => deviceOf(name) === "phone";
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
  try {
    await releaseMade();
  } finally {
    await retireOwned();
  }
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
  await typeReadings(page.getByRole("dialog"));
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Pick up" })
    .click();
  await expect(status(page)).toHaveText("Picked up");
}

/**
 * Gives the board test's orders back as the owner: the pickup undone, then
 * the order cancelled. A booking still ahead leaves nothing; one already
 * started keeps the part of its block that has passed (by design), which
 * is why the test's late hour is chosen at random.
 */
async function giveBack(urls: (string | undefined)[]) {
  const owner = await ownerClient(demo.bsrOwner, BSR);
  for (const url of urls) {
    if (!url) continue;
    const order = orderIdOf(url);
    const undone = await owner.db.rpc("revert_pickup", {
      p_tenant_id: owner.tenantId,
      p_order_id: order,
    } as never);
    if (undone.error) throw undone.error;
    const cancelled = await owner.db.rpc("cancel_order", {
      p_tenant_id: owner.tenantId,
      p_order_id: order,
      p_cancelled_by: "shop",
      p_cancel_reason: "shop_request",
    } as never);
    if (cancelled.error) throw cancelled.error;
  }
}

/** A bike's blocks, as instants (ms), with its id. Read with the service key (local or CI). */
async function takenOf(plate: string) {
  const db = service();
  const unit = await db.from("units").select("id").eq("plate", plate);
  if (unit.error || unit.data.length !== 1)
    throw unit.error ?? new Error(plate);
  const blocks = await db
    .from("unit_blocks")
    .select("period")
    .eq("unit_id", unit.data[0].id);
  if (blocks.error) throw blocks.error;
  const taken = blocks.data.map(({ period }) => {
    const [from, to] = String(period)
      .slice(1, -1)
      .split(",")
      .map((t) =>
        // "2026-12-02 01:00:00+00": Date.parse wants "T" and "+00:00".
        Date.parse(
          t
            .replaceAll('"', "")
            .replace(" ", "T")
            .replace(/([+-]\d\d)$/, "$1:00"),
        ),
      );
    return { from, to };
  });
  return { id: unit.data[0].id as string, taken };
}

const free = (
  taken: { from: number; to: number }[],
  start: number,
  end: number,
) => taken.every((b) => b.to <= start || b.from >= end);

/** A Bangkok wall-clock time as an instant (ms). */
const bangkok = ({ date, time }: { date: string; time: string }) =>
  Date.parse(`${date}T${time}:00+07:00`);

/**
 * Minutes ago that a free hour on the bike ends: the latest end, 3 hours
 * ago or earlier on the half hour, with no block of the bike in the hour
 * before it.
 */
async function freePastHour(plate: string): Promise<number> {
  const { taken } = await takenOf(plate);
  const at = (minutesAgo: number) => bangkok(bangkokNow(30, -minutesAgo));
  for (let ago = 180; ago < 14 * 24 * 60; ago += 30)
    if (free(taken, at(ago + 60), at(ago))) return ago;
  throw new Error(`no free past hour on ${plate}`);
}

/** The first of these bikes free over [from, to) (Bangkok wall clock), with its id. */
async function freeBike(
  plates: string[],
  from: { date: string; time: string },
  to: { date: string; time: string },
): Promise<{ plate: string; id: string }> {
  for (const plate of plates) {
    const { id, taken } = await takenOf(plate);
    if (free(taken, bangkok(from), bangkok(to))) return { plate, id };
  }
  throw new Error(`none of ${plates.join(", ")} is free`);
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

  // The bike booked from tomorrow, then an hour in the past on the same
  // bike, picked up: a late return past the hour's grace, and tomorrow's
  // booking at risk (its bike still out, overdue), as a shop's next booking
  // is made before a bike goes late. The past hour is the latest one the
  // bike has free, 3 hours ago or more: a cancelled booking keeps the part
  // of its block that has passed, so a second run on one day (a retry in
  // CI) needs another hour.
  const today = bangkokNow(30).date;
  const endsAgo = await freePastHour(plate);
  const urls: (string | undefined)[] = [];
  try {
    urls.push(
      await reserve(
        page,
        "Yamaha Aerox",
        plate,
        { date: dayAfter(today), time: "10:00" },
        { date: dayAfter(today, 2), time: "10:00" },
      ),
    );
    const riskNumber = await numberOf(page);
    const lateUrl = await reserve(
      page,
      "Yamaha Aerox",
      plate,
      bangkokNow(30, -(endsAgo + 60)),
      bangkokNow(30, -endsAgo),
    );
    urls.push(lateUrl);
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
  } finally {
    await giveBack(urls);
  }
});

test("a mechanic sees the board with no customer, each item opening its bike", async ({
  page,
  browser,
}, info) => {
  test.skip(isPhone(info.project.name), "one width is enough");
  test.setTimeout(3 * 60_000);
  // A booking tomorrow, made by staff, so the mechanic's board has an item
  // of this test's own to look at.
  await price("Honda Giorno", 500);
  const tomorrow = dayAfter(bangkokNow(30).date);
  const from = { date: tomorrow, time: "14:00" };
  const to = { date: dayAfter(tomorrow), time: "14:00" };
  const bike = await freeBike(["DEMO-016"], from, to);
  const staffContext = await browser.newContext({
    baseURL: info.project.use.baseURL,
  });
  const staffPage = await staffContext.newPage();
  try {
    await signInAs(staffPage, demo.bsrStaff, `/${BSR}/new-order`);
    const customer = who("Mechanic view");
    await reserve(staffPage, "Honda Giorno", bike.plate, from, to, customer);
    const number = await numberOf(staffPage);

    await signInAs(page, demo.bsrMechanic, `/${BSR}/dashboard`);
    await page.getByRole("tab", { name: /Tomorrow/ }).click();
    const item = page
      .getByRole("tabpanel")
      .getByTestId("board-item")
      .filter({ hasText: `order #${number}` });
    await expect(item).toContainText(bike.plate);
    await expect(item).toContainText("Pickup 14:00");
    // No customer, no phone, and the item opens the bike, not the order.
    await expect(item).not.toContainText(customer);
    await expect(item).not.toContainText("+66");
    await expect(item.getByRole("link")).toHaveAttribute(
      "href",
      `/${BSR}/fleet/units/${bike.id}`,
    );
    // A one-place shop names no place on its items.
    await expect(item).not.toContainText("BSR Bike Shop");
    await expect(page.getByText("+66")).toHaveCount(0);
    for (const href of await page
      .getByTestId("board-item")
      .getByRole("link")
      .evaluateAll((as) => as.map((a) => a.getAttribute("href"))))
      expect(href).not.toMatch(/\/orders\//);
    await expect(
      page.getByRole("link", { name: /See all bookings at risk/ }),
    ).toHaveCount(0);
  } finally {
    await staffContext.close();
  }
});

test("a swap offers 'Manual amount' to staff only with 'Change a price' on", async ({
  page,
}, info) => {
  test.skip(isPhone(info.project.name), "one width is enough");
  test.setTimeout(4 * 60_000);
  const release = await acquireFileLock(
    join(tmpdir(), "mango-e2e-staff-permissions-bsr.lock"),
  );
  // The shop's step stays 15 minutes meanwhile: the pickup is the current
  // quarter hour, so a second run on one day finds a bike free from it.
  const releaseStep = await acquireFileLock(
    join(tmpdir(), "mango-e2e-time-step-bsr.lock"),
  );
  const owner = await ownerClient(demo.bsrOwner, BSR);
  const permit = async (on: boolean) => {
    const { error } = await owner.db.rpc("save_staff_permissions", {
      p_tenant_id: owner.tenantId,
      p_permissions: { staff_can_change_price: on },
    });
    if (error) throw error;
  };
  try {
    // A bike out now is needed to swap; a cancelled one keeps its block up
    // to the moment it was given back, so any of three may be the free one.
    const bikes = [
      { plate: "DEMO-017", name: "Honda NX500", search: "Honda NX500" },
      { plate: "DEMO-018", name: "Honda NX500", search: "Honda NX500" },
      {
        plate: "DEMO-019",
        name: "Honda CB500X (2022-2023)",
        search: "Honda CB500X",
      },
    ];
    const from = bangkokNow(15);
    const to = { date: dayAfter(from.date, 2), time: "10:00" };
    const { plate } = await freeBike(
      bikes.map((b) => b.plate),
      from,
      to,
    );
    const bike = bikes.find((b) => b.plate === plate)!;
    await price(bike.name, 600);
    await permit(false);
    await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
    await reserve(page, bike.search, bike.plate, from, to);
    await pickUp(page);

    const options = async () => {
      await page.getByRole("button", { name: "Swap vehicle" }).click();
      const dialog = page.getByRole("dialog");
      const choice = dialog.getByLabel("How the new vehicle is charged");
      await expect(choice).toBeVisible();
      const texts = await choice.locator("option").allTextContents();
      await dialog.getByRole("button", { name: "Back" }).click();
      return texts;
    };
    // Off: every other choice the shop allows, but no manual amount.
    const off = await options();
    expect(off).toContain("Remainder of the period");
    expect(off).not.toContain("Manual amount");
    // On: offered.
    await permit(true);
    await page.reload();
    expect(await options()).toContain("Manual amount");
  } finally {
    try {
      await permit(true);
    } finally {
      releaseStep();
      release();
    }
  }
});

// Issue 174 (Mark, 11 and 13 Dec 2026): a swap on the last charged day (a
// 1-day rental swapped minutes after its pickup, nothing left to charge)
// offers Remainder, Prorated and No charge, Manual left out; a shop whose
// default is Manual sees Remainder pre-selected; the dialog says what a
// later day costs under each. Nothing is swapped: the order is given back.
// Tagged (issue 305 b): it sets the shop's swap default to Manual, which the
// swap dialog of calendar.spec.ts, clock-confirm.spec.ts and
// swap-later-months.spec.ts preselects, and they take no lock.
test("a swap on the last charged day: Manual left out, Remainder pre-selected for a Manual default, later days shown", { tag: SHOP_SETTINGS }, async ({
  page,
}, info) => {
  test.skip(isPhone(info.project.name), "one width is enough");
  test.setTimeout(4 * 60_000);
  // The Manual test's bikes and locks: its permission and this test's
  // default are shop settings, set back at the end.
  const release = await acquireFileLock(
    join(tmpdir(), "mango-e2e-staff-permissions-bsr.lock"),
  );
  const releaseStep = await acquireFileLock(
    join(tmpdir(), "mango-e2e-time-step-bsr.lock"),
  );
  const owner = await ownerClient(demo.bsrOwner, BSR);
  const swapDefault = async (option: string) => {
    const { data, error } = await owner.db.rpc("save_order_settings", {
      p_tenant_id: owner.tenantId,
      p_settings: {
        swap_options: ["remainder", "prorated", "no_charge", "manual"],
        swap_default: option,
      },
    });
    if (error) throw error;
    if (!(data as { ok: boolean }).ok) throw new Error(JSON.stringify(data));
  };
  let url: string | undefined;
  try {
    const nx = {
      name: "Honda NX500",
      search: "Honda NX500",
      plates: ["DEMO-017", "DEMO-018"],
      perDay: 600,
    };
    const cb = {
      name: "Honda CB500X (2022-2023)",
      search: "Honda CB500X",
      plates: ["DEMO-019"],
      perDay: 900,
    };
    const from = bangkokNow(15);
    const to = { date: dayAfter(from.date, 1), time: from.time };
    // One bike of each model free for the day: the booked one and the one to swap to.
    const freeOf = async (model: typeof nx) => {
      try {
        return (await freeBike(model.plates, from, to)).plate;
      } catch {
        return null;
      }
    };
    const nxPlate = await freeOf(nx);
    const cbPlate = await freeOf(cb);
    if (!nxPlate || !cbPlate)
      throw new Error(
        "needs a free Honda NX500 and a free Honda CB500X for the day",
      );
    await price(nx.name, nx.perDay);
    await price(cb.name, cb.perDay);
    await swapDefault("manual");
    await signInAs(page, demo.bsrOwner, `/${BSR}/new-order`);
    url = await reserve(page, nx.search, nxPlate, from, to, who("LastDay"));
    await pickUp(page);

    await page.getByRole("button", { name: "Swap vehicle" }).click();
    const dialog = page.getByRole("dialog");
    await dialog
      .locator("label")
      .filter({ hasText: cbPlate })
      .getByRole("radio")
      .check();
    await expect(dialog.getByTestId("swap-last-day")).toBeVisible();
    const choice = dialog.getByLabel("How the new vehicle is charged");
    await expect(choice).toHaveValue("remainder");
    expect(await choice.locator("option").allTextContents()).toEqual([
      "Remainder of the period",
      "Prorated difference",
      "No extra charge",
    ]);
    await expect(dialog.getByLabel("Extra the customer pays")).toHaveCount(0);
    await expect(dialog.getByTestId("swap-later-day-remainder")).toContainText(
      "900",
    );
    await expect(dialog.getByTestId("swap-later-day-prorated")).toContainText(
      "900",
    );
    await expect(dialog.getByTestId("swap-later-day-no_charge")).toContainText(
      "600",
    );
    // Another option chosen stays chosen.
    await choice.selectOption("no_charge");
    await expect(choice).toHaveValue("no_charge");
    await expect(dialog.getByTestId("swap-last-day")).toBeVisible();
    await dialog.getByRole("button", { name: "Back" }).click();
  } finally {
    try {
      await swapDefault("remainder");
      await giveBack([url]);
    } finally {
      releaseStep();
      release();
    }
  }
});

test("the order list: search by plate, phone and number, filters and paging links", async ({
  page,
}, info) => {
  test.setTimeout(3 * 60_000);
  // The desktop's vehicle is its own (issue 215): the swap tests price the
  // CB500X under their lock and read that price, so no one else may set it.
  // The phone's Giorno is priced at 500 by every test that prices it.
  let product = "Honda Giorno";
  let plate = "DEMO-016";
  if (isPhone(info.project.name)) {
    await price(product, 500);
  } else {
    const own = await ownVehicle("search", { perDay: 500, prefix: "BRD" });
    product = own.name;
    plate = own.plates[0];
  }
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
    page.getByTestId("order-count").filter({ hasText: /^1 order for/ }),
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
    /(\d+)/.exec(await page.getByTestId("order-count").innerText())?.[1] ?? 0,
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
      "Keep the money",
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
    // The Pricing tab's price check too.
    const click = await owner.db
      .from("products")
      .select("id")
      .eq("tenant_id", owner.tenantId)
      .eq("name", CLICK);
    if (click.error || !click.data[0]) throw click.error ?? new Error(CLICK);
    await page.goto(`/${BSR}/products/${click.data[0].id}?tab=pricing`);
    const boxes = page.locator('input[type="datetime-local"]');
    await expect(boxes.first()).toBeVisible();
    // "By days" shows the pickup box only; "by dates" the return too.
    const steps = await boxes.evaluateAll((els) =>
      els.map((e) => e.getAttribute("step")),
    );
    expect(steps.length).toBeGreaterThan(0);
    expect(new Set(steps)).toEqual(new Set(["1800"]));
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
  // The owner, in a browser of their own, switches "Keep the money".
  const ownerContext = await browser.newContext({
    baseURL: info.project.use.baseURL,
  });
  const ownerPage = await ownerContext.newPage();
  const setWriteOff = async (on: boolean) => {
    await ownerPage.goto(`/${BSR}/settings/orders`);
    await ownerPage
      .getByRole("checkbox", { name: "Keep the money" })
      .setChecked(on);
    await ownerPage
      .getByRole("button", { name: "Save staff permissions" })
      .click();
    await expect(ownerPage.getByText("Saved", { exact: true })).toBeVisible();
  };
  // What the database answers staff who write off this order's credit.
  const staff = await ownerClient(demo.bsrStaff, BSR);
  const writeOff = async (url: string) => {
    const { data, error } = await staff.db.rpc("write_off_credit", {
      p_tenant_id: staff.tenantId,
      p_order_id: orderIdOf(url),
    } as never);
    if (error) throw error;
    return (data as { ok: boolean; reason?: string }).reason;
  };
  let url: string | undefined;
  try {
    await signInAs(ownerPage, demo.bsrOwner, `/${BSR}/settings/orders`);
    await setWriteOff(false);
    // A booking far ahead: cancelled afterwards, it leaves nothing behind.
    const day = farDay();
    await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
    url = await reserve(
      page,
      "Honda NX500",
      plate,
      { date: day, time: "10:00" },
      { date: dayAfter(day), time: "10:00" },
    );
    // ฿1 is paid, so Cancel order asks what happens to it.
    const paid = await staff.db.rpc("record_payment", {
      p_tenant_id: staff.tenantId,
      p_payment: {
        order_id: orderIdOf(url),
        kind: "payment",
        amount: 100,
        method: "cash",
        idempotency_key: crypto.randomUUID(),
      },
    } as never);
    if (paid.error) throw paid.error;
    expect((paid.data as { ok: boolean }).ok).toBe(true);
    const window = page.getByRole("dialog");
    const keep = window.getByRole("radio", { name: /Keep the money/ });
    /** Cancel order, opened and left again: is Keep the money offered? */
    const offered = async (yes: boolean) => {
      await page.reload();
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Cancel order" }).click();
      await expect(window).toContainText("is paid on this order");
      await expect(keep).toHaveCount(yes ? 1 : 0);
      await window.getByRole("button", { name: "Back" }).click();
    };

    // Off: not offered, and the database refuses.
    await offered(false);
    expect(await writeOff(url)).toBe("not_allowed");

    // On: offered, and the database gets past the permission to the order
    // itself, where nothing is paid too much yet.
    await setWriteOff(true);
    await offered(true);
    expect(await writeOff(url)).not.toBe("not_allowed");

    // Off again: gone from the page, refused again.
    await setWriteOff(false);
    await offered(false);
    expect(await writeOff(url)).toBe("not_allowed");

    // And staff can't open Settings › Orders at all.
    await page.goto(`/${BSR}/settings/orders`);
    await expect(
      page.getByRole("heading", { name: "Page not found" }),
    ).toBeVisible();
  } finally {
    try {
      const owner = await ownerClient(demo.bsrOwner, BSR);
      // The ฿1 goes back, so the demo shop's sales stay as they were.
      if (url) {
        const back = await owner.db.rpc("record_refund", {
          p_tenant_id: owner.tenantId,
          p_refund: {
            order_id: orderIdOf(url),
            amount: 100,
            method: "cash",
            idempotency_key: crypto.randomUUID(),
            owed_again: 100,
          },
        } as never);
        if (back.error) throw back.error;
      }
      const { error } = await owner.db.rpc("save_staff_permissions", {
        p_tenant_id: owner.tenantId,
        p_permissions: { staff_can_write_off_credit: false },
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
