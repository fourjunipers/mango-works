import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { demo } from "./helpers";
import {
  addProduct,
  BSR,
  farDay,
  dayAfter,
  newCustomer,
  placeOrder,
  releaseMade,
  setWhen,
  signInAs,
} from "./orders";
import { ownVehicle, retireOwned } from "./own-fleet";
import { ownerClient, withShopSettings } from "./shop-settings";
import { SHOP_SETTINGS } from "./shop-projects";

/**
 * Charge rules CR4 (docs/platform/charge-rules-plan.md §3.3): the Charge
 * rules card on Settings › Pricing and tax, the no-show wait on Settings ›
 * Orders, and the order page's rule line, at both widths (the phone and
 * desktop projects) and in English and Thai.
 *
 * The rules are BSR's own settings, shared by every test: these tests hold
 * the shop's pricing settings lock (withShopSettings) and put the three
 * rules and the no-show wait back as they were, pass or fail. They book
 * a vehicle of their own (own-fleet.ts), so no other test meets it.
 */

type Rules = { day_counting: string; late_return_grace_minutes: number; late_hourly: boolean };

async function rulesNow(): Promise<Rules & { no_show_wait_minutes: number }> {
  const { db, tenantId } = await ownerClient(demo.bsrOwner, BSR);
  const [s, t] = await Promise.all([
    db.from("pricing_settings").select("day_counting, late_hourly").eq("tenant_id", tenantId),
    db.from("tenants").select("late_return_grace_minutes, no_show_wait_minutes").eq("id", tenantId),
  ]);
  if (s.error) throw s.error;
  if (t.error) throw t.error;
  return {
    day_counting: (s.data[0]?.day_counting as string | undefined) ?? "periods_24h",
    late_hourly: (s.data[0]?.late_hourly as boolean | undefined) ?? false,
    late_return_grace_minutes: t.data[0].late_return_grace_minutes as number,
    no_show_wait_minutes: t.data[0].no_show_wait_minutes as number,
  };
}

/** Puts the rules and the no-show wait back, as the owner, through the screen's function. */
async function putBack(was: Awaited<ReturnType<typeof rulesNow>>) {
  const { db, tenantId } = await ownerClient(demo.bsrOwner, BSR);
  const { data, error } = await db.rpc("save_order_settings", {
    p_tenant_id: tenantId,
    p_settings: was,
  } as never);
  if (error) throw error;
  expect((data as { ok?: boolean }).ok).toBe(true);
}

const noSideScroll = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth <= 1);

/** With SHOTS_DIR set, a picture of `testId` (the sticky header and nav hidden), for review. */
async function shot(page: Page, name: string, project: string, testId = "charge-rules-card") {
  if (!process.env.SHOTS_DIR) return;
  const target = page.getByTestId(testId);
  await target.scrollIntoViewIfNeeded();
  await (testId === "charge-rules-card" ? target : page).screenshot({
    path: join(process.env.SHOTS_DIR, `${name}-${project}.png`),
    style: "header, nav, [class*='fixed'], [class*='sticky'] { visibility: hidden !important; }",
  });
}

const who = (prefix: string) => `${prefix} ${Math.random().toString(36).slice(2, 7)}`;

async function bookTwoDays(page: Page, product: string) {
  const day = farDay();
  await page.goto(`/${BSR}/new-order`);
  await newCustomer(page, who("CR4"));
  await addProduct(page, product);
  await setWhen(page, "Pickup", day, "10:00");
  await setWhen(page, "Return", dayAfter(day, 2), "10:00");
  return placeOrder(page, "Reserve");
}

test.afterEach(async () => {
  try {
    await releaseMade();
  } finally {
    await retireOwned();
  }
});

test("Charge rules card: each setting saved and kept, a new order takes them, an existing order keeps its own (CR4)", { tag: SHOP_SETTINGS }, async ({
  page,
  context,
}, info) => {
  const own = await ownVehicle("charge rules", { perDay: 300, prefix: "CR4" });
  await withShopSettings(demo.bsrOwner, BSR, async () => {
    const was = await rulesNow();
    try {
      // Start from the default rules, whatever an earlier run left.
      await putBack({ ...was, day_counting: "periods_24h", late_return_grace_minutes: 0, late_hourly: false });
      await signInAs(page, demo.bsrOwner, `/${BSR}/new-order`);

      // An order made under the default rules.
      const before = await bookTwoDays(page, own.name);
      await expect(page.getByTestId("charge-rules-line")).toHaveText("Charged by 24-hour periods");

      // The card: the default example (฿300 a day, back 3 hours late: one more day).
      await page.goto(`/${BSR}/settings/pricing`);
      const card = page.getByTestId("charge-rules-card");
      await expect(card.getByRole("heading", { name: "Charge rules" })).toBeVisible();
      await expect(card.getByTestId("charge-rules-example")).toContainText(/\b900(\.00)?$/);
      await expect(card.getByTestId("charge-rules-warning")).toHaveCount(0);
      await expect(card).toContainText("New bookings use these rules");

      // Each setting, the example following as the boxes change.
      await card.getByRole("radio", { name: /Calendar days/ }).check();
      await card.getByLabel("Grace time on returns (minutes)").fill("30");
      await card.getByRole("checkbox", { name: "Charge late returns by the hour" }).check();
      const warning = card.getByTestId("charge-rules-warning");
      await expect(warning).toContainText(/no hourly price, so a late return of (it|them) is charged the full day/);
      await expect(warning).toContainText("An hourly price also prices bookings shorter than a day by the hour.");
      // Calendar days: Mon to Wed is 3 days, and Wed 13:00 is still Wednesday.
      await expect(card.getByTestId("charge-rules-example")).toContainText(/\b900(\.00)?$/);
      await card.getByRole("radio", { name: /24-hour periods/ }).check();
      // 24-hour periods, hourly: 2 days + 3 hours at ฿50.
      await expect(card.getByTestId("charge-rules-example")).toContainText(/\b750(\.00)?$/);
      await card.getByRole("radio", { name: /Calendar days/ }).check();
      expect(await noSideScroll(page)).toBe(true);
      await card.getByRole("button", { name: "Save charge rules" }).click();
      await expect(card.getByText("Saved", { exact: true })).toBeVisible();

      // Kept after a reload, and in the card's history.
      await page.reload();
      await expect(card.getByRole("radio", { name: /Calendar days/ })).toBeChecked();
      await expect(card.getByLabel("Grace time on returns (minutes)")).toHaveValue("30");
      await expect(card.getByRole("checkbox", { name: "Charge late returns by the hour" })).toBeChecked();
      const history = page.getByTestId("charge-rules-history");
      await expect(history).toContainText("set day counting to Calendar days");
      await expect(history).toContainText("set the grace time on returns to 30 minutes");
      await expect(history).toContainText("turned on hourly charging for late returns");
      expect(await rulesNow()).toMatchObject({
        day_counting: "calendar_days",
        late_return_grace_minutes: 30,
        late_hourly: true,
      });
      await shot(page, "charge-rules-card-en", info.project.name);

      // A new order takes the new rules: 3 calendar days for Mon 10:00 to Wed 10:00.
      const after = await bookTwoDays(page, own.name);
      await expect(page.getByTestId("charge-rules-line")).toHaveText(
        "Charged by calendar days, 30 min grace time, late hours by the hour",
      );
      await shot(page, "order-rule-line-en", info.project.name, "charge-rules-line");
      expect(after).not.toBe(before);

      // The order made before keeps the rules it was made with.
      await page.goto(before);
      await expect(page.getByTestId("charge-rules-line")).toHaveText("Charged by 24-hour periods");

      // In Thai: the card's words, and a save from it.
      await context.addCookies([{ name: "mw_locale", value: "th", url: new URL(page.url()).origin }]);
      await page.goto(after);
      await expect(page.getByTestId("charge-rules-line")).toContainText("คิดค่าเช่าตามวันปฏิทิน");
      await expect(page.getByTestId("charge-rules-line")).toContainText("ผ่อนผัน 30 นาที");
      await shot(page, "order-rule-line-th", info.project.name, "charge-rules-line");
      await page.goto(`/${BSR}/settings/pricing`);
      await expect(card.getByRole("heading", { name: "กฎการคิดค่าเช่า" })).toBeVisible();
      await card.getByLabel("เวลาผ่อนผันเมื่อคืนรถ (นาที)").fill("45");
      expect(await noSideScroll(page)).toBe(true);
      await shot(page, "charge-rules-card-th", info.project.name);
      await card.getByRole("button", { name: "บันทึกกฎการคิดค่าเช่า" }).click();
      await expect.poll(async () => (await rulesNow()).late_return_grace_minutes).toBe(45);
      await page.reload();
      await expect(card.getByLabel("เวลาผ่อนผันเมื่อคืนรถ (นาที)")).toHaveValue("45");
      expect((await rulesNow()).late_return_grace_minutes).toBe(45);
      // An out-of-range grace is refused in words, nothing saved.
      await card.getByLabel("เวลาผ่อนผันเมื่อคืนรถ (นาที)").fill("1441");
      await card.getByRole("button", { name: "บันทึกกฎการคิดค่าเช่า" }).click();
      await expect(card.getByText("กรุณาใส่จำนวนนาทีเต็ม 0 ถึง 1,440")).toBeVisible();
      expect((await rulesNow()).late_return_grace_minutes).toBe(45);
      await context.addCookies([{ name: "mw_locale", value: "en", url: new URL(page.url()).origin }]);
    } finally {
      await putBack(was);
    }
  });
});

test("Settings › Orders: the Moto Mangos no-show wait is its own setting, saved and kept (CR4)", { tag: SHOP_SETTINGS }, async ({
  page,
  context,
}) => {
  await withShopSettings(demo.bsrOwner, BSR, async () => {
    const was = await rulesNow();
    try {
      await signInAs(page, demo.bsrOwner, `/${BSR}/settings/orders`);
      const box = page.getByLabel("Wait before a Moto Mangos no-show (minutes)");
      await expect(box).toHaveValue(String(was.no_show_wait_minutes));
      // The grace is no longer here.
      await expect(page.getByText(/Grace time/)).toHaveCount(0);
      await box.fill("45");
      await page.getByRole("button", { name: "Save order settings" }).click();
      await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible();
      await page.reload();
      await expect(box).toHaveValue("45");
      expect((await rulesNow()).no_show_wait_minutes).toBe(45);
      // The charge rules were not touched by this Save.
      expect(await rulesNow()).toMatchObject({
        day_counting: was.day_counting,
        late_return_grace_minutes: was.late_return_grace_minutes,
        late_hourly: was.late_hourly,
      });
      expect(await noSideScroll(page)).toBe(true);
      await context.addCookies([{ name: "mw_locale", value: "th", url: new URL(page.url()).origin }]);
      await page.reload();
      await expect(
        page.getByLabel("เวลารอก่อนบันทึกว่าลูกค้า Moto Mangos ไม่มารับรถ (นาที)"),
      ).toHaveValue("45");
      expect(await noSideScroll(page)).toBe(true);
      await context.addCookies([{ name: "mw_locale", value: "en", url: new URL(page.url()).origin }]);
    } finally {
      await putBack(was);
    }
  });
});

test("staff, mechanics and drivers can't open or change the Charge rules card (CR4)", async ({
  page,
}) => {
  for (const email of [demo.bsrStaff, demo.bsrMechanic, demo.bsrDriver]) {
    await page.context().clearCookies();
    await signInAs(page, email, `/${BSR}/settings/pricing`);
    await expect(page.getByTestId("charge-rules-card")).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save charge rules" })).toHaveCount(0);
  }
  // And the database refuses staff themselves (42501), whatever a screen does.
  const { db, tenantId } = await ownerClient(demo.bsrStaff, BSR);
  const { error } = await db.rpc("save_order_settings", {
    p_tenant_id: tenantId,
    p_settings: { late_return_grace_minutes: 15 },
  } as never);
  expect(error?.code).toBe("42501");
});
