/**
 * Phase 3 stage 9: New order and the order page, at 375 px and 1280 px
 * (docs/phase-3-plan.md §8 row 9). The full lifecycle (new → reserved →
 * picked up → returned → archived), an overlap refused in words with the
 * other order's number, add to order, a hold that runs out, the deposit
 * asked once and never owed once a hold ends, Thai at phone width, the time
 * step followed by every picker, and actions hidden when the database would
 * refuse them (and the refusal in words when reached anyway).
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { acquireFileLock } from "./file-lock";
import { typeReadings } from "./handover";
import { demo } from "./helpers";
import { ownVehicle, retireOwned } from "./own-fleet";
import {
  addProduct,
  bangkokNow,
  BSR,
  bsrId,
  CLICK,
  dayAfter,
  farDay,
  FAZZIO,
  HELMET,
  made,
  newCustomer,
  orderIdOf,
  placeOrder,
  releaseMade,
  service,
  setWhen,
  signInAs,
  status,
} from "./orders";
import { ownerClient, withShopSettings } from "./shop-settings";
import { deviceOf, SHOP_SETTINGS } from "./shop-projects";

const isPhone = (name: string) => deviceOf(name) === "phone";

// Each step waits on the server (pricing, the order functions): more than
// the 5-second default when the machine is busy.
const expect = baseExpect.configure({ timeout: 15_000 });

/** Screenshots for the PR (SHOTS_DIR set): one per screen, width and language. */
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
  // The bikes back (lifecycle and others leave nothing out on purpose,
  // but a test that stops half way would), then the test's own vehicles
  // retired (own-fleet.ts).
  try {
    await releaseMade();
  } finally {
    await retireOwned();
  }
});

const who = (prefix: string) =>
  `${prefix} ${Math.random().toString(36).slice(2, 7)}`;

/** A New order with one vehicle line, reserved for a new customer. Returns the order's URL. */
async function reserveOne(
  page: Page,
  product: string,
  when: {
    date: string;
    time: string;
    days?: number;
    returnAt?: { date: string; time: string };
  },
  unit?: string,
) {
  await page.goto(`/${BSR}/new-order`);
  await newCustomer(page, who("Stage 9"));
  await addProduct(page, product);
  await setWhen(page, "Pickup", when.date, when.time);
  const back = when.returnAt ?? {
    date: dayAfter(when.date, when.days ?? 1),
    time: when.time,
  };
  await setWhen(page, "Return", back.date, back.time);
  if (unit)
    await page
      .getByLabel("Vehicle", { exact: true })
      .selectOption({ label: unit });
  return placeOrder(page, "Reserve");
}

test("Phase 3 accept: full new → returned lifecycle in Playwright: new → reserved → picked up → returned → archived", async ({
  page,
}, info) => {
  test.setTimeout(150_000);
  await signInAs(page, demo.bsrOwner, `/${BSR}/new-order`);
  await expect(
    page.getByRole("heading", { level: 1, name: "New order" }),
  ).toBeVisible();
  // The channel is a read-only badge, not a choice (§9.1).
  await expect(page.getByTestId("order-channel")).toHaveText("Counter");
  await shot(page, "new-order-en", info.project.name);

  // Picked up now: the booking starts at the current step (already begun),
  // back two hours later. On a vehicle of its own (issue 114), made per
  // attempt: a retry inside the same half hour never finds the last
  // attempt's return on the bike, and no other test can book it.
  const own = await ownVehicle("lifecycle", { perDay: 350, prefix: "ORD" });
  await reserveOne(
    page,
    own.name,
    { ...bangkokNow(30), returnAt: bangkokNow(30, 120) },
    own.plates[0],
  );
  await expect(status(page)).toHaveText("Reserved");
  await expect(page.getByTestId("order-channel")).toHaveText("Counter");
  await shot(page, "order-reserved-en", info.project.name);

  await page.getByTestId("main-action").click();
  const sheet = page.getByRole("dialog");
  // A deposit asked at pickup is kept apart; this test takes none.
  const deposit = sheet.getByRole("checkbox", { name: /Take the deposit now/ });
  if (await deposit.isVisible()) await deposit.uncheck();
  await typeReadings(sheet);
  await sheet.getByRole("button", { name: "Pick up" }).click();
  await expect(status(page)).toHaveText("Picked up");

  await page.getByTestId("main-action").click();
  await expect(page.getByTestId("late-preview")).toContainText(/On time/);
  await typeReadings(page.getByRole("dialog"));
  await page.getByTestId("return-confirm").click();
  await expect(status(page)).toHaveText("Returned");

  // What is owed is paid, then the order can be archived.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Take payment" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Record" })
    .click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await page.getByTestId("main-action").click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Archive" })
    .click();
  await expect(status(page)).toHaveText("Archived");
  // The History says each step.
  const history = page.getByTestId("history");
  for (const step of [
    "Reserved",
    "Picked up",
    "Returned",
    "Payment",
    "Archived",
  ])
    await expect(history).toContainText(step);
  await shot(page, "order-archived-en", info.project.name);
});

test("Phase 3 accept: an overlap is refused with a clear message: in words, with the other order's number", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
  const day = farDay();
  // An order for the bike, not sent yet: it is free, and Reserve is offered.
  await newCustomer(page, who("Overlap"));
  await addProduct(page, FAZZIO);
  await setWhen(page, "Pickup", dayAfter(day, 2), "10:00");
  await setWhen(page, "Return", dayAfter(day, 4), "10:00");
  await page
    .getByLabel("Vehicle", { exact: true })
    .selectOption({ label: "DEMO-015" });
  await expect(page.getByTestId("new-total")).toBeVisible();
  const reserve = page.getByTestId("new-reserve");
  await expect(page.getByTestId("line-free")).toHaveAttribute("data-short", "false");
  await expect(reserve).toBeEnabled();

  // A colleague takes the same bike first, overlapping by a day.
  const colleague = await page.context().newPage();
  await colleague.goto(`/${BSR}/new-order`);
  const first = await reserveOne(
    colleague,
    FAZZIO,
    { date: day, time: "10:00", days: 3 },
    "DEMO-015",
  );
  const number = (await colleague
    .getByRole("heading", { level: 1 })
    .textContent())!.replace(/\D/g, "");
  expect(number).not.toBe("");
  await colleague.close();

  await reserve.click();
  const refusal = page.getByTestId("refusal");
  await expect(refusal).toHaveText(
    new RegExp(
      `^This vehicle is booked from .+ to .+ \\(order #${number}\\)\\.$`,
    ),
  );
  // Where the member is looking, also at 375 px (review of PR 106, R3).
  await expect(refusal).toBeInViewport();
  await expect(refusal).toBeFocused();
  await expect(page).toHaveURL(/\/new-order$/);
  expect(first).toContain("/orders/");
  // The line is counted again: who has the bike, and no Reserve to press.
  await expect(page.getByTestId("line-free")).toContainText(`#${number} has it until`);
  await expect(reserve).toBeDisabled();
});

test("add to order: gear on a reserved order gets its own charge", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
  const day = farDay();
  await reserveOne(page, CLICK, { date: day, time: "09:00", days: 2 });
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Add products" }).click();
  const sheet = page.getByTestId("change-add_products");
  await sheet.getByLabel("Search to add products").fill(HELMET);
  await sheet
    .getByRole("list", { name: "Products" })
    .getByRole("button", { name: new RegExp(HELMET) })
    .click();
  await expect(sheet.getByTestId("add-preview")).toBeVisible();
  await sheet.getByTestId("add-confirm").click();
  await expect(sheet).toBeHidden();
  await expect(page.getByRole("region", { name: "Lines" })).toContainText(
    HELMET,
  );
  await expect(page.getByRole("region", { name: "Charges" })).toContainText(
    "Added",
  );
});

test("a hold that runs out: the page says so and the order turns draft", async ({
  page,
}) => {
  const db = service();
  test.setTimeout(120_000);
  await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
  await addProduct(page, CLICK);
  const holdDay = farDay();
  await setWhen(page, "Pickup", holdDay, "11:00");
  await setWhen(page, "Return", dayAfter(holdDay), "11:00");
  const url = await placeOrder(page, /^Hold until/);
  await expect(status(page)).toHaveText("Held");
  await expect(page.getByTestId("order-meta")).toContainText("Held until");

  // The hold runs out (as if its minutes had passed).
  const orderId = orderIdOf(url);
  const past = new Date(Date.now() - 60_000).toISOString();
  for (const table of ["orders", "reservations"] as const) {
    const { error } = await db
      .from(table)
      .update({ hold_expires_at: past })
      .eq(table === "orders" ? "id" : "booking_id", orderId);
    if (error) throw error;
  }
  await page.reload();
  await expect(page.getByTestId("hold-ran-out")).toBeVisible();
  await page.getByTestId("main-action").click(); // Confirm
  await expect(page.getByTestId("refusal")).toHaveAttribute(
    "data-reason",
    "hold_expired",
  );
  await expect(page.getByTestId("refusal")).toContainText("The hold ran out");
  await expect(status(page)).toHaveText("Draft");
  await expect(page.getByTestId("main-action")).toHaveText("Reserve");
});

test("the deposit: asked once on a three-month rental, never owed once a hold ends", { tag: SHOP_SETTINGS }, async ({
  page,
}) => {
  const db = service();
  test.setTimeout(6 * 60_000);
  await withShopSettings(demo.bsrOwner, BSR, async () => {
    const owner = await ownerClient(demo.bsrOwner, BSR);
    const saved = await owner.db.rpc("save_pricing_settings", {
      p_tenant_id: owner.tenantId,
      p_settings: { deposit_mode: "fixed_per_order", deposit_amount: "300000" },
    });
    if (saved.error) throw saved.error;

    await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
    // A three-month rental: one booking charge and the later months.
    const day = farDay();
    await page.goto(`/${BSR}/new-order`);
    await newCustomer(page, who("Long"));
    await addProduct(page, CLICK);
    await setWhen(page, "Pickup", day, "10:00");
    await setWhen(page, "Return", dayAfter(day, 90), "10:00");
    await expect(page.getByTestId("new-schedule")).toContainText("Month 3");
    await expect(page.getByTestId("new-deposit")).toBeVisible();
    const url = await placeOrder(page, "Reserve");

    const charges = page.getByRole("region", { name: "Charges" });
    await expect(charges).toContainText("Month 3");
    const deposits = page
      .getByRole("region", { name: "Security deposit" })
      .getByRole("listitem");
    await expect(deposits).toHaveCount(1);
    await expect(deposits.first()).toHaveAttribute(
      "data-status",
      "requiredAtPickup",
    );
    // The deposit is never in the total or what is due.
    await expect(
      page.getByRole("region", { name: "Payments" }),
    ).not.toContainText("3,000.00");

    // A card hold (the provider's row), then let go: never owed.
    const orderId = orderIdOf(url);
    const tenant = await bsrId(db);
    const held = await db.rpc("record_deposit", {
      p_tenant_id: tenant,
      p_deposit: {
        order_id: orderId,
        kind: "deposit_hold",
        amount: 300000,
        method: "card",
        source: "system",
        received_at: new Date(Date.now() - 120_000).toISOString(),
      },
    });
    if (held.error || !(held.data as { ok: boolean }).ok)
      throw new Error(JSON.stringify(held.error ?? held.data));
    const released = await db.rpc("record_deposit", {
      p_tenant_id: tenant,
      p_deposit: {
        order_id: orderId,
        kind: "deposit_release",
        amount: 300000,
        source: "system",
        deposit_source_id: (held.data as { payment_id: string }).payment_id,
        received_at: new Date(Date.now() - 60_000).toISOString(),
      },
    });
    if (released.error || !(released.data as { ok: boolean }).ok)
      throw new Error(JSON.stringify(released.error ?? released.data));
    await page.reload();
    await expect(deposits.first()).toHaveAttribute("data-owed", "false");
    await expect(deposits.first()).toHaveAttribute(
      "data-status",
      /expired|released/,
    );
    await expect(deposits).toHaveCount(1);

    // A deposit per vehicle: a cancelled rental's deposit is not asked for.
    const perVehicle = await owner.db.rpc("save_pricing_settings", {
      p_tenant_id: owner.tenantId,
      p_settings: { deposit_mode: "per_product", deposit_amount: "200000" },
    });
    if (perVehicle.error) throw perVehicle.error;
    const two = farDay();
    await page.goto(`/${BSR}/new-order`);
    await newCustomer(page, who("Two bikes"));
    await addProduct(page, CLICK);
    await addProduct(page, CLICK);
    await setWhen(page, "Pickup", two, "10:00");
    await setWhen(page, "Return", dayAfter(two, 2), "10:00");
    await page
      .getByRole("button", { name: "Apply these dates to all" })
      .click();
    await placeOrder(page, "Reserve");
    await expect(deposits).toHaveCount(2);
    await page.getByRole("button", { name: "Cancel rental" }).first().click();
    const cancel = page.getByRole("dialog");
    // The deposit asked changes, so the dialog says it before Confirm.
    await expect(cancel.getByTestId("cancel-deposit")).toContainText("→");
    await cancel.getByRole("button", { name: "Cancel rental" }).click();
    await expect(page.getByTestId("refusal")).toHaveCount(0);
    await expect(deposits).toHaveCount(1);
    await expect(deposits.first()).toHaveAttribute(
      "data-status",
      "requiredAtPickup",
    );
  });
});

test("Thai at phone width", async ({ page, context }, info) => {
  test.skip(!isPhone(info.project.name), "phone width only");
  test.setTimeout(120_000);
  await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
  await context.addCookies([
    { name: "mw_locale", value: "th", url: new URL(page.url()).origin },
  ]);
  await page.goto(`/${BSR}/new-order`);
  await expect(
    page.getByRole("heading", { level: 1, name: "สร้างคำสั่งซื้อ" }),
  ).toBeVisible();
  await shot(page, "new-order-th", info.project.name);
  await page.getByRole("button", { name: "เพิ่มลูกค้าใหม่" }).click();
  await page.getByLabel("ชื่อ", { exact: true }).fill(who("ลูกค้า"));
  await page.getByRole("button", { name: "บันทึกลูกค้า" }).click();
  await page.getByLabel("ค้นหาเพื่อเพิ่มสินค้า").fill(CLICK);
  await page
    .getByRole("list", { name: "สินค้าที่เพิ่มได้" })
    .getByRole("button", { name: new RegExp(CLICK) })
    .click();
  const day = farDay();
  const thai = { date: "วันที่", time: "เวลา" };
  await setWhen(page, "รับรถ", day, "10:00", 0, thai);
  await setWhen(page, "คืนรถ", dayAfter(day, 2), "10:00", 0, thai);
  // Through placeOrder(): it waits for the price to settle and presses once
  // more after a total_changed whose figures changed (PR 244's merge run).
  await placeOrder(page, /^จอง$/);
  await expect(status(page)).toHaveText("จองแล้ว");
  // Nothing wider than the phone.
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth > window.innerWidth + 1,
  );
  expect(wide).toBe(false);
  await shot(page, "order-reserved-th", info.project.name);
});

test("every date-and-time picker follows the shop's time step", async ({
  page,
}) => {
  test.setTimeout(3 * 60_000);
  const release = await acquireFileLock(
    join(tmpdir(), "mango-e2e-time-step-bsr.lock"),
  );
  // Set as the owner through save_order_settings() (stage 8), the function
  // Settings › Orders will call: no service key, so it runs on a preview too.
  const owner = await ownerClient(demo.bsrOwner, BSR);
  const set = async (minutes: number) => {
    const { data, error } = await owner.db.rpc("save_order_settings", {
      p_tenant_id: owner.tenantId,
      p_settings: { time_step_minutes: minutes },
    });
    if (error) throw error;
    if (!(data as { ok: boolean }).ok) throw new Error(JSON.stringify(data));
  };
  try {
    await set(30);
    await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
    await addProduct(page, CLICK);
    const times = page.getByLabel("Pickup: Time");
    await expect(times).toHaveAttribute("data-step", "30");
    const options = await times.locator("option").allTextContents();
    expect(options).toContain("10:30");
    expect(options).not.toContain("10:15");
    // The order page's pickers (Change dates) follow it too.
    const stepDay = farDay();
    await setWhen(page, "Pickup", stepDay, "10:30");
    await setWhen(page, "Return", dayAfter(stepDay), "10:30");
    await newCustomer(page, who("Step"));
    await placeOrder(page, "Reserve");
    await page.getByRole("button", { name: "Change dates" }).first().click();
    await expect(
      page
        .getByTestId("change-change_dates")
        .getByLabel("Pickup: Time")
        .first(),
    ).toHaveAttribute("data-step", "30");
  } finally {
    try {
      await set(15);
    } finally {
      release();
    }
  }
});

test("actions the database would refuse are hidden, and its refusal is said if reached anyway", async ({
  page,
}) => {
  const db = service();
  test.setTimeout(4 * 60_000);
  const release = await acquireFileLock(
    join(tmpdir(), "mango-e2e-staff-permissions-bsr.lock"),
  );
  // From now, on a vehicle of its own (issue 114).
  const own = await ownVehicle("permissions", { perDay: 350, prefix: "ORD" });
  const owner = await ownerClient(demo.bsrOwner, BSR);
  const permit = async (revert: boolean, editReturnTime = true) => {
    const { error } = await owner.db.rpc("save_staff_permissions", {
      p_tenant_id: owner.tenantId,
      p_permissions: {
        staff_can_revert: revert,
        staff_can_edit_return_time: editReturnTime,
      },
    });
    if (error) throw error;
  };
  try {
    await permit(false, false);
    await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
    // From three hours ago (so a return dated an hour ago is after the pickup).
    const url = await reserveOne(
      page,
      own.name,
      { ...bangkokNow(30, -180), returnAt: bangkokNow(30, 120) },
      own.plates[0],
    );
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
    const moved = await db
      .from("rentals")
      .update({
        picked_up_at: new Date(Date.now() - 170 * 60_000).toISOString(),
      })
      .eq("order_id", orderIdOf(url));
    if (moved.error) throw moved.error;

    // Staff: no revert, refund or write-off while the settings are off; no archive ever.
    await page.getByRole("button", { name: "More actions" }).click();
    const menu = page.getByRole("menu");
    await expect(
      menu.getByRole("menuitem", { name: "Take payment" }),
    ).toBeVisible();
    for (const hidden of [
      "Undo the last step",
      "Refund credit",
      "Write off credit",
      "Archive",
    ])
      await expect(menu.getByRole("menuitem", { name: hidden })).toHaveCount(0);
    await page.keyboard.press("Escape");

    // Switched on, the page offers it; switched off again under the open
    // page, the database refuses and the page says why.
    await permit(true, false);
    await page.reload();
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Undo the last step" }).click();
    await permit(false, false);
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Undo" })
      .click();
    await expect(page.getByTestId("refusal")).toHaveAttribute(
      "data-reason",
      "not_allowed",
    );
    await expect(page.getByTestId("refusal")).toHaveText(
      "Your role or the shop's staff permissions don't allow this.",
    );
    await expect(status(page)).toHaveText("Picked up");

    // The Return dialog (migration 20261207000100): without permission to
    // edit a return time, "now" only; with it, a time before now asks why.
    await page.getByTestId("main-action").click();
    const sheet = page.getByTestId("change-return");
    await expect(sheet.getByTestId("return-now")).toBeVisible();
    await expect(sheet.getByLabel("Returned at: Date")).toHaveCount(0);
    await page
      .getByRole("dialog")
      .getByRole("button", { name: "Back" })
      .click();
    await permit(false, true);
    await page.reload();
    await page.getByTestId("main-action").click();
    const earlier = bangkokNow(30, -60);
    await sheet.getByLabel("Returned at: Date").fill(earlier.date);
    await sheet.getByLabel("Returned at: Time").selectOption(earlier.time);
    const reason = sheet.getByLabel("Why it is dated before now");
    await expect(reason).toBeVisible();
    await typeReadings(sheet);
    await expect(sheet.getByTestId("return-confirm")).toBeDisabled();
    await reason.fill("Came back an hour ago, entered late");
    await sheet.getByTestId("return-confirm").click();
    await expect(status(page)).toHaveText("Returned");
    await expect(page.getByTestId("history")).toContainText(
      "Came back an hour ago, entered late",
    );
  } finally {
    await permit(false, true);
    release();
  }
});

test("a late return 'now' by staff who may not edit a return time is taken, with its late charge (re-check of PR 106)", async ({
  page,
}) => {
  test.setTimeout(3 * 60_000);
  const release = await acquireFileLock(
    join(tmpdir(), "mango-e2e-staff-permissions-bsr.lock"),
  );
  const owner = await ownerClient(demo.bsrOwner, BSR);
  const permit = async (editReturnTime: boolean) => {
    const { error } = await owner.db.rpc("save_staff_permissions", {
      p_tenant_id: owner.tenantId,
      p_permissions: { staff_can_edit_return_time: editReturnTime },
    });
    if (error) throw error;
  };
  try {
    await permit(false);
    // A vehicle of its own at ฿400 a day (issue 114): booked in the past
    // and returned now, which would leave a seed bike busy for a retry.
    const own = await ownVehicle("late now", { perDay: 400, prefix: "ORD" });
    await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
    // Two days, due back three hours ago: late now, past the hour's grace,
    // and the late time costs more than the days paid for (a booking of a
    // few hours is billed a whole day, so three hours late would cost
    // nothing more, which the database refuses as a late charge: recorded
    // in docs/PROGRESS.md for Mark).
    const url = await reserveOne(
      page,
      own.name,
      { ...bangkokNow(30, -(2 * 24 * 60 + 180)), returnAt: bangkokNow(30, -180) },
      own.plates[0],
    );
    await page.getByTestId("main-action").click();
    const deposit = page
      .getByRole("dialog")
      .getByRole("checkbox", { name: /Take the deposit now/ });
    if (await deposit.isVisible()) await deposit.uncheck();
    await typeReadings(page.getByRole("dialog"));
    await page.getByRole("dialog").getByRole("button", { name: "Pick up" }).click();
    await expect(status(page)).toHaveText("Picked up");

    // "Now" only, late, the charge shown; Return takes it as it is.
    await page.getByTestId("main-action").click();
    const sheet = page.getByTestId("change-return");
    await expect(sheet.getByTestId("return-now")).toBeVisible();
    await expect(sheet.getByTestId("late-preview")).toContainText(/Late: the grace ran out/);
    await typeReadings(sheet);
    await sheet.getByTestId("return-confirm").click();
    // Returned, or a refusal: if refused, the failure says it in words.
    await expect(
      status(page).filter({ hasText: "Returned" }).or(page.getByTestId("refusal")),
    ).toBeVisible();
    expect(await page.getByTestId("refusal").allInnerTexts()).toEqual([]);
    await expect(status(page)).toHaveText("Returned");
    const late = await service()
      .from("order_charges")
      .select("kind, status, total")
      .eq("order_id", orderIdOf(url))
      .eq("kind", "late_return");
    if (late.error) throw late.error;
    expect(late.data).toHaveLength(1);
    expect(late.data?.[0]).toMatchObject({ status: "open" });
    expect(Number(late.data?.[0].total)).toBeGreaterThan(0);
  } finally {
    await permit(true);
    release();
  }
});

test("a late return with nothing more to pay is taken late, no charge, by staff who may not waive (Mark, 3 Dec 2026)", async ({
  page,
}) => {
  test.setTimeout(3 * 60_000);
  const release = await acquireFileLock(
    join(tmpdir(), "mango-e2e-staff-permissions-bsr.lock"),
  );
  const owner = await ownerClient(demo.bsrOwner, BSR);
  const permit = async (waive: boolean) => {
    const { error } = await owner.db.rpc("save_staff_permissions", {
      p_tenant_id: owner.tenantId,
      p_permissions: { staff_can_waive_late_charge: waive },
    });
    if (error) throw error;
  };
  try {
    await permit(false);
    // A vehicle of its own at ฿300 a day (issue 114).
    const own = await ownVehicle("late paid", { perDay: 300, prefix: "ORD" });
    await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
    // Three hours, due back two hours ago: late (past the hour's grace),
    // yet the whole day billed covers it.
    const url = await reserveOne(
      page,
      own.name,
      { ...bangkokNow(30, -300), returnAt: bangkokNow(30, -120) },
      own.plates[0],
    );
    await page.getByTestId("main-action").click();
    const deposit = page
      .getByRole("dialog")
      .getByRole("checkbox", { name: /Take the deposit now/ });
    if (await deposit.isVisible()) await deposit.uncheck();
    await typeReadings(page.getByRole("dialog"));
    await page.getByRole("dialog").getByRole("button", { name: "Pick up" }).click();
    await expect(status(page)).toHaveText("Picked up");

    await page.getByTestId("main-action").click();
    const sheet = page.getByTestId("change-return");
    await expect(sheet.getByTestId("late-preview")).toContainText(/Late: the grace ran out/);
    await expect(sheet.getByTestId("late-nothing-to-pay")).toHaveText(
      "Late, but nothing more to pay: the time is already paid for.",
    );
    await expect(sheet.getByRole("checkbox", { name: /Waive/ })).toHaveCount(0);
    await typeReadings(sheet);
    await sheet.getByTestId("return-confirm").click();
    await expect(
      status(page).filter({ hasText: "Returned" }).or(page.getByTestId("refusal")),
    ).toBeVisible();
    expect(await page.getByTestId("refusal").allInnerTexts()).toEqual([]);
    await expect(status(page)).toHaveText("Returned");
    await expect(page.getByTestId("history")).toContainText("Returned late, nothing to pay");
    const late = await service()
      .from("order_charges")
      .select("id")
      .eq("order_id", orderIdOf(url))
      .eq("kind", "late_return");
    if (late.error) throw late.error;
    expect(late.data).toEqual([]);
  } finally {
    await permit(true);
    release();
  }
});

test("Change late charge: a returned late rental's late charge is halved, the return time stays (CR3b, issue 151)", async ({
  page,
}) => {
  test.setTimeout(3 * 60_000);
  // A vehicle of its own at ฿400 a day (issue 114), booked in the past for
  // two days and due back three hours ago: returned now, it is late.
  const own = await ownVehicle("late change", { perDay: 400, prefix: "ORD" });
  // The owner: may always change a price, whatever the staff permissions
  // another test is changing meanwhile.
  await signInAs(page, demo.bsrOwner, `/${BSR}/new-order`);
  const url = await reserveOne(
    page,
    own.name,
    { ...bangkokNow(30, -(2 * 24 * 60 + 180)), returnAt: bangkokNow(30, -180) },
    own.plates[0],
  );
  await page.getByTestId("main-action").click();
  const deposit = page
    .getByRole("dialog")
    .getByRole("checkbox", { name: /Take the deposit now/ });
  if (await deposit.isVisible()) await deposit.uncheck();
  await typeReadings(page.getByRole("dialog"));
  await page.getByRole("dialog").getByRole("button", { name: "Pick up" }).click();
  await expect(status(page)).toHaveText("Picked up");
  await page.getByTestId("main-action").click();
  await typeReadings(page.getByTestId("change-return"));
  await page.getByTestId("change-return").getByTestId("return-confirm").click();
  await expect(status(page)).toHaveText("Returned");

  const lateCharges = async () => {
    const { data, error } = await service()
      .from("order_charges")
      .select("status, total")
      .eq("order_id", orderIdOf(url))
      .eq("kind", "late_return")
      .eq("status", "open");
    if (error) throw error;
    return data.map((c) => Number(c.total));
  };
  const returnedAt = async () => {
    const { data, error } = await service()
      .from("rentals")
      .select("returned_at")
      .eq("order_id", orderIdOf(url))
      .is("parent_rental_id", null);
    if (error) throw error;
    return data.map((r) => r.returned_at);
  };
  const [was] = await lateCharges();
  expect(was).toBeGreaterThan(0);
  const at = await returnedAt();
  // Half of it, in baht (the amount typed is in the currency's major unit).
  const half = Math.floor(was / 200);

  await page.getByRole("button", { name: "Change late charge", exact: true }).click();
  const sheet = page.getByTestId("change-change_late_charge");
  await expect(sheet).toContainText("The recorded return time stays as it is.");
  await expect(sheet.getByTestId("change-late-now")).toContainText("Late charge now");
  await expect(sheet.getByTestId("change-late-now")).toContainText("The most it can be");
  // Nothing typed: nothing to save.
  await expect(sheet.getByTestId("change-late-confirm")).toBeDisabled();
  await sheet.getByLabel("New late charge").fill(String(half));
  await sheet.getByLabel("Why it is changed (optional)").fill("Agreed at the counter");
  await expect(sheet.getByTestId("change-late-preview")).toContainText("New late charge");
  // The dialog fits the screen (375 px on the phone project).
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
  ).toBeLessThanOrEqual(1);
  await sheet.getByTestId("change-late-confirm").click();
  await expect(
    page.getByTestId("history").filter({ hasText: "Late charge changed" }).or(page.getByTestId("refusal")),
  ).toBeVisible();
  expect(await page.getByTestId("refusal").allInnerTexts()).toEqual([]);
  await expect(page.getByTestId("history")).toContainText("Agreed at the counter");
  expect(await lateCharges()).toEqual([half * 100]);
  expect(await returnedAt()).toEqual(at);
});

test("mechanics and drivers can't open an order or New order", async ({
  page,
}) => {
  await signInAs(
    page,
    demo.bsrDriver,
    `/${BSR}/orders/00000000-0000-4000-8000-000000000000`,
  );
  await expect(page.getByTestId("order-refused")).toHaveText(
    "Your role can't see orders. Ask an owner or a manager.",
  );
  await page.goto(`/${BSR}/new-order`);
  await expect(page).not.toHaveURL(/\/new-order$/);
  await page.goto(`/${BSR}/price-check`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Price check" }),
  ).toBeVisible();
});

// ------------------------------------------------------------ after the Fable review of PR 106

/** A New order with one Click for two days from a far day, a new customer. */
async function draftOne(page: Page, day = farDay()) {
  await page.goto(`/${BSR}/new-order`);
  await newCustomer(page, who("Review"));
  await addProduct(page, CLICK);
  await setWhen(page, "Pickup", day, "10:00");
  await setWhen(page, "Return", dayAfter(day, 2), "10:00");
  await expect(page.getByTestId("new-total")).toBeVisible();
}

test("a fixed deposit per order is asked once, also after products are added (R1)", { tag: SHOP_SETTINGS }, async ({
  page,
}, info) => {
  test.skip(isPhone(info.project.name), "once is enough");
  const db = service();
  test.setTimeout(6 * 60_000);
  await withShopSettings(demo.bsrOwner, BSR, async () => {
    const owner = await ownerClient(demo.bsrOwner, BSR);
    const saved = await owner.db.rpc("save_pricing_settings", {
      p_tenant_id: owner.tenantId,
      p_settings: { deposit_mode: "fixed_per_order", deposit_amount: "300000" },
    });
    if (saved.error) throw saved.error;
    await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
    await draftOne(page);
    const orderId = orderIdOf(await placeOrder(page, "Reserve"));
    await page.getByRole("button", { name: "More actions" }).click();
    await page.getByRole("menuitem", { name: "Add products" }).click();
    const sheet = page.getByTestId("change-add_products");
    await sheet.getByLabel("Search to add products").fill(HELMET);
    await sheet
      .getByRole("list", { name: "Products" })
      .getByRole("button", { name: new RegExp(HELMET) })
      .click();
    await sheet.getByTestId("add-confirm").click();
    await expect(sheet).toBeHidden();
    const { data, error } = await db
      .from("order_charges")
      .select("deposit")
      .eq("order_id", orderId);
    if (error) throw error;
    expect(data.reduce((sum, c) => sum + Number(c.deposit), 0)).toBe(300000);
    await expect(
      page
        .getByRole("region", { name: "Security deposit" })
        .getByRole("listitem"),
    ).toHaveCount(1);
  });
});

test("a tampered channel and another shop's customer are refused in words, nothing booked (R4)", async ({
  page,
}, info) => {
  test.skip(isPhone(info.project.name), "once is enough");
  const db = service();
  test.setTimeout(3 * 60_000);
  await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
  const tenant = await bsrId(db);
  const since = new Date().toISOString();

  // The channel changed on the way to the server.
  await draftOne(page);
  await page.route("**/new-order", async (route) => {
    const body = route.request().postData();
    if (
      route.request().method() === "POST" &&
      body?.includes('"walk_in"') &&
      body.includes("reserve")
    )
      return route.continue({ postData: body.replace('"walk_in"', '"phone"') });
    return route.continue();
  });
  await page.getByRole("button", { name: "Reserve" }).click();
  await expect(page.getByTestId("refusal")).toHaveAttribute(
    "data-reason",
    "invalid_request",
  );
  await page.unroute("**/new-order");

  // A customer of another shop.
  const { data: foreign } = await db
    .from("customers")
    .select("id")
    .neq("tenant_id", tenant)
    .limit(1);
  let foreignId = foreign?.[0]?.id as string | undefined;
  if (!foreignId) {
    const { data: other } = await db
      .from("tenants")
      .select("id")
      .neq("id", tenant)
      .limit(1);
    const made = await db
      .from("customers")
      .insert({ tenant_id: other![0].id, full_name: "Review foreign" } as never)
      .select("id");
    if (made.error) throw made.error;
    foreignId = made.data[0].id as string;
  }
  await draftOne(page);
  await page.route("**/new-order", async (route) => {
    const body = route.request().postData();
    if (route.request().method() === "POST" && body?.includes('"reserve"'))
      return route.continue({
        postData: body.replace(
          /"customerId":"[0-9a-f-]{36}"/,
          `"customerId":"${foreignId}"`,
        ),
      });
    return route.continue();
  });
  await page.getByRole("button", { name: "Reserve" }).click();
  await expect(page.getByTestId("refusal")).toHaveAttribute(
    "data-reason",
    "customer_not_found",
  );
  await expect(page.getByTestId("refusal")).toHaveText(
    "That customer no longer exists.",
  );
  await expect(page.getByTestId("new-customer")).toBeVisible();
  await page.unroute("**/new-order");
  // Nothing was booked: no phone order since the test began, none for the
  // other shop's customer.
  const phone = await db
    .from("orders")
    .select("id")
    .eq("tenant_id", tenant)
    .eq("channel", "phone")
    .gte("created_at", since);
  expect(phone.data ?? []).toEqual([]);
  const foreignOrders = await db
    .from("orders")
    .select("id")
    .eq("customer_id", foreignId!);
  expect(foreignOrders.data ?? []).toEqual([]);
});

test("an answer lost on the way is said in words, the draft kept, and an edited draft is a new order (R5)", async ({
  page,
}, info) => {
  test.skip(isPhone(info.project.name), "once is enough");
  const db = service();
  test.setTimeout(3 * 60_000);
  await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
  await draftOne(page);
  let dropped = false;
  await page.route("**/new-order", async (route) => {
    if (
      !dropped &&
      route.request().method() === "POST" &&
      route.request().postData()?.includes('"reserve"')
    ) {
      dropped = true;
      const made = await route.fetch();
      const id = /"orderId":"([0-9a-f-]{36})"/.exec(await made.text())?.[1];
      if (id) made_.push(id);
      return route.abort("connectionreset");
    }
    return route.continue();
  });
  const made_: string[] = [];
  await page.getByRole("button", { name: "Reserve" }).click();
  await expect(page.getByTestId("refusal")).toHaveAttribute(
    "data-reason",
    "no_answer",
  );
  await expect(page.getByTestId("new-line-0")).toBeVisible();
  made.push(...made_);
  await page.unroute("**/new-order");
  // The member adds a helmet and sends again: the edited order.
  await addProduct(page, HELMET);
  await expect(page.getByTestId("new-line-1")).toBeVisible();
  const url = await placeOrder(page, "Reserve");
  const { data } = await db
    .from("rentals")
    .select("product_type")
    .eq("order_id", orderIdOf(url));
  expect((data ?? []).length).toBe(2);
});
