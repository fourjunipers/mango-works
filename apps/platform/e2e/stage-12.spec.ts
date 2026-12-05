/**
 * Phase 3 stage 12, customer coupons (part A), at 375 px and 1280 px, in
 * English and Thai:
 *
 *   - "Uses per customer" on the coupon form: saved, shown again, cleared,
 *     and said in History.
 *   - The returning-customer discount on New order, from the customer's
 *     real orders: a customer with a returned rental gets it, shown in the
 *     totals; a new customer does not.
 *   - A service on an order can't be deleted: the refusal says so and
 *     offers "Retire instead"; retired, it can be brought back.
 *
 * Coupons and services can't be deleted, so each carries a stamp; coupons
 * are archived at the end, services left retired. BSR's pricing settings
 * are held and put back (e2e/shop-settings.ts). SHOTS_DIR set: screenshots
 * for the PR.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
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
import { ownerClient, withShopSettings } from "./shop-settings";

const RESULTS_TH = "สินค้าที่เพิ่มได้";

const stamp = () =>
  `${Date.now().toString(36)}${Math.floor(Math.random() * 1e3)}`.toUpperCase();

/**
 * A screenshot for the PR. With `focus`, the screen as seen with that part
 * scrolled to the middle (a whole-page shot puts the phone's fixed tab bar
 * over it); otherwise the whole page. Taken once the page has settled.
 */
async function shot(
  page: Page,
  name: string,
  project: string,
  focus?: Locator,
) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.waitForLoadState("networkidle");
  if (focus) {
    await expect(focus).toBeVisible();
    await focus.evaluate((el) => el.scrollIntoView({ block: "center" }));
  }
  await page.screenshot({
    path: join(dir, `${name}-${project}.png`),
    fullPage: !focus,
  });
}

async function noSidewaysScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - window.innerWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function thai(page: Page) {
  await page
    .context()
    .addCookies([
      { name: "mw_locale", value: "th", url: new URL(page.url()).origin },
    ]);
}

/** Accepts the next confirm() only. */
const acceptNext = (page: Page) =>
  page.once("dialog", (dialog) => void dialog.accept());

test.afterEach(async () => {
  await releaseMade();
});

test("Uses per customer: saved on the coupon form, shown again, cleared, and in History; in Thai", async ({
  page,
}, info) => {
  test.setTimeout(150_000);
  const code = `UPC${stamp()}`;
  await signInAs(page, demo.bsrOwner, `/${BSR}/settings/coupons/new`);
  const owner = await ownerClient(demo.bsrOwner, BSR);
  try {
    await page.getByLabel("Code", { exact: true }).fill(code);
    await page.getByLabel("Percentage off").fill("10");
    await page.getByLabel("Uses per customer").fill("0");
    await page.getByRole("button", { name: "Create coupon" }).click();
    await expect(
      page.getByText(
        "Enter a whole number from 1, or leave it empty for no limit.",
      ),
    ).toBeVisible();
    await page.getByLabel("Uses per customer").fill("1");
    await expect(
      page.getByText(/A booking with no customer can’t use it/),
    ).toBeVisible();
    await page.getByRole("button", { name: "Create coupon" }).click();
    await expect(page.getByText("Coupon saved.")).toBeVisible();
    await expect(page.getByLabel("Uses per customer")).toHaveValue("1");
    await noSidewaysScroll(page);
    await shot(page, "coupon-uses-per-customer-en", info.project.name);

    // Stored as typed.
    const stored = await owner.db
      .from("coupons")
      .select("max_uses_per_customer")
      .eq("tenant_id", owner.tenantId)
      .eq("code", code);
    expect(stored.data).toEqual([{ max_uses_per_customer: 1 }]);

    // Changed by an edit, then cleared: each said in History. A new coupon
    // is one "created" line, which does not say the limit, so the test
    // changes it and clears it to see both History lines.
    await page.getByLabel("Uses per customer").fill("2");
    await page.getByRole("button", { name: "Save coupon" }).click();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Uses per customer")).toHaveValue("2");
    await page.getByLabel("Uses per customer").fill("");
    await page.getByRole("button", { name: "Save coupon" }).click();
    await expect(page.getByText("Saved", { exact: true })).toBeVisible();
    await page.reload();
    await expect(page.getByLabel("Uses per customer")).toHaveValue("");
    await expect(
      page.getByText(`set the uses per customer of ${code} to no limit`),
    ).toBeVisible();
    await expect(
      page.getByText(`set the uses per customer of ${code} to 2`),
    ).toBeVisible();

    // Thai.
    await thai(page);
    await page.reload();
    await expect(page.getByLabel("จำนวนครั้งต่อลูกค้า")).toBeVisible();
    await noSidewaysScroll(page);
    await shot(page, "coupon-uses-per-customer-th", info.project.name);
  } finally {
    const live = await owner.db
      .from("coupons")
      .select("id")
      .eq("tenant_id", owner.tenantId)
      .eq("code", code)
      .is("archived_at", null);
    for (const { id } of live.data ?? [])
      await owner.db.rpc("save_coupon", {
        p_tenant_id: owner.tenantId,
        p_coupon: { id, archived: true },
      });
  }
});

/**
 * A bike no other browser test books (fleet.spec only opens these pages),
 * one plate per width; the demo gives it no price, so the test gives it one.
 */
const ADV = "Honda ADV 160";

type OwnerDb = Awaited<ReturnType<typeof ownerClient>>["db"];

const ok = async <T>(
  what: string,
  call: PromiseLike<{ data: unknown; error: unknown }>,
): Promise<T> => {
  const { data, error } = await call;
  if (error || !(data as { ok?: boolean } | null)?.ok)
    throw new Error(`${what}: ${JSON.stringify(error ?? data)}`);
  return data as T;
};

/**
 * A new customer with one completed rental of `plate`: booked as BSR's
 * owner through the order functions from now (or from just after the
 * bike's last block, to the second) for two hours, picked up and returned.
 * Made through the database, not the screens, because a returned booking
 * keeps its block up to the moment it came back, and New order's picker
 * moves in 15-minute steps: a re-run straight after another would find no
 * free step for "now". Picking up and returning on the screens is
 * orders.spec's. Returns the customer's id.
 */
async function customerWithReturnedRental(
  db: OwnerDb,
  tenantId: string,
  name: string,
  productId: string,
  plate: string,
): Promise<string> {
  const unit = await db
    .from("units")
    .select("id, location_id")
    .eq("tenant_id", tenantId)
    .eq("plate", plate);
  if (unit.error || unit.data.length !== 1)
    throw unit.error ?? new Error(plate);
  const { id: unitId, location_id: locationId } = unit.data[0];
  const blocks = await db
    .from("unit_blocks")
    .select("period")
    .eq("unit_id", unitId);
  if (blocks.error) throw blocks.error;
  const ends = blocks.data.map(({ period }) =>
    Date.parse(
      String(period)
        .slice(1, -1)
        .split(",")[1]
        .replaceAll('"', "")
        .replace(" ", "T")
        .replace(/([+-]\d\d)$/, "$1:00"),
    ),
  );
  const now = Date.now();
  const last = Math.max(0, ...ends.filter((t) => t <= now));
  const from = Math.max(now - 60_000, last + 1_000);
  if (from > now)
    await new Promise((done) => setTimeout(done, from - now + 1_000));
  const customer = await ok<{ id: string }>(
    "save_customer",
    db.rpc("save_customer", {
      p_tenant_id: tenantId,
      p_customer: { full_name: name },
    }),
  );
  const booked = await ok<{ order_id: string; lines: { rental_id: string }[] }>(
    "create_order",
    db.rpc("create_order", {
      p_tenant_id: tenantId,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "reserve",
        customer_id: customer.id,
        lines: [
          {
            product_id: productId,
            location_id: locationId,
            starts_at: new Date(from).toISOString(),
            ends_at: new Date(from + 2 * 60 * 60_000).toISOString(),
            quantity: 1,
            unit_ids: [unitId],
          },
        ],
      },
    } as never),
  );
  await ok(
    "pick_up",
    db.rpc("pick_up", {
      p_tenant_id: tenantId,
      p_order_id: booked.order_id,
      p_request: null,
    } as never),
  );
  await ok(
    "return_rental",
    db.rpc("return_rental", {
      p_tenant_id: tenantId,
      p_order_id: booked.order_id,
      p_rental_id: booked.lines[0].rental_id,
      p_request: null,
    } as never),
  );
  return customer.id;
}

test("the returning-customer discount on New order comes from the customer's real orders; in Thai", async ({
  page,
}, info) => {
  await withShopSettings(demo.bsrOwner, BSR, async () => {
    const owner = await ownerClient(demo.bsrOwner, BSR);
    const adv = await owner.db
      .from("products")
      .select("id")
      .eq("tenant_id", owner.tenantId)
      .eq("name", ADV);
    if (adv.error || adv.data.length !== 1) throw adv.error ?? new Error(ADV);
    const priced = await owner.db.rpc("save_product_pricing", {
      p_product_id: adv.data[0].id,
      p_settings: {
        pricing_method: "per_period",
        price_amount: 30_000,
        price_period: "day",
      },
    } as never);
    if (priced.error) throw priced.error;
    const plate = info.project.name === "phone" ? "DEMO-004" : "DEMO-005";
    const saved = await owner.db.rpc("save_pricing_settings", {
      p_tenant_id: owner.tenantId,
      p_settings: {
        returning_enabled: true,
        returning_percent_bp: 1000,
        returning_rentals_needed: 1,
      },
    });
    if (saved.error) throw saved.error;
    const name = `Returning ${stamp()}`;

    // A new customer: no returning-customer discount on New order.
    await signInAs(page, demo.bsrOwner, `/${BSR}/new-order`);
    await newCustomer(page, `New ${stamp()}`);
    await addProduct(page, ADV);
    const day = farDay();
    await setWhen(page, "Pickup", day, "10:00");
    await setWhen(page, "Return", dayAfter(day, 2), "10:00");
    // Two days at ฿300 (the price this test sets), nothing off.
    await expect(page.getByTestId("new-total")).toHaveText(/600\.00/, {
      timeout: 20_000,
    });
    await expect(page.getByTestId("new-returning")).toHaveCount(0);

    // A customer with one rental picked up and returned.
    await customerWithReturnedRental(
      owner.db,
      owner.tenantId,
      name,
      adv.data[0].id,
      plate,
    );

    // The next order for them: 10% off, in the totals.
    await page.goto(`/${BSR}/new-order`);
    await page.getByLabel("Find a customer").fill(name);
    await page.getByRole("button", { name: new RegExp(name) }).click();
    await expect(page.getByTestId("new-customer")).toHaveText(name);
    await addProduct(page, ADV);
    await setWhen(page, "Pickup", day, "10:00");
    await setWhen(page, "Return", dayAfter(day, 2), "10:00");
    await expect(page.getByTestId("new-returning")).toBeVisible({
      timeout: 20_000,
    });
    await expect(
      page.getByText("Includes the returning-customer discount"),
    ).toBeVisible();
    // 10% of ฿600 is said, and is already off the total: ฿540.
    await expect(page.getByTestId("new-returning")).toHaveText(/^−.*60\.00$/);
    await expect(page.getByTestId("new-total")).toHaveText(/540\.00/);
    await noSidewaysScroll(page);
    await shot(
      page,
      "new-order-returning-en",
      info.project.name,
      page.getByTestId("new-returning"),
    );

    // The same in Thai, from the start.
    await thai(page);
    await page.goto(`/${BSR}/new-order`);
    await page.getByLabel("ค้นหาลูกค้า").fill(name);
    await page.getByRole("button", { name: new RegExp(name) }).click();
    await page.getByLabel("ค้นหาเพื่อเพิ่มสินค้า").fill(ADV);
    await page
      .getByRole("list", { name: RESULTS_TH })
      .getByRole("button", { name: new RegExp(ADV) })
      .click();
    const words = { date: "วันที่", time: "เวลา" };
    await setWhen(page, "รับรถ", day, "10:00", 0, words);
    await setWhen(page, "คืนรถ", dayAfter(day, 2), "10:00", 0, words);
    await expect(page.getByTestId("new-returning")).toBeVisible({
      timeout: 20_000,
    });
    await expect(page.getByText("รวมส่วนลดลูกค้าเก่าแล้ว")).toBeVisible();
    await expect(page.getByTestId("new-returning")).toHaveText(/^−.*60\.00$/);
    await expect(page.getByTestId("new-total")).toHaveText(/540\.00/);
    await noSidewaysScroll(page);
    await shot(
      page,
      "new-order-returning-th",
      info.project.name,
      page.getByTestId("new-returning"),
    );
  });
});

test("a service on an order can't be deleted: the refusal says why and offers Retire; retired, it can be brought back; in Thai", async ({
  page,
}, info) => {
  test.setTimeout(150_000);
  const owner = await ownerClient(demo.bsrOwner, BSR);
  const name = `E2E service ${stamp()}`;
  const made = await owner.db.rpc("create_general_product", {
    p_tenant_id: owner.tenantId,
    p_type: "service",
    p_name: name,
  } as never);
  if (made.error) throw made.error;
  const id = made.data as unknown as string;
  const priced = await owner.db.rpc("save_product_pricing", {
    p_product_id: id,
    p_settings: {
      pricing_method: "per_period",
      price_amount: 5_000,
      price_period: "day",
    },
  } as never);
  if (priced.error) throw priced.error;

  // On an order: a draft at the counter is enough.
  await signInAs(page, demo.bsrOwner, `/${BSR}/new-order`);
  await addProduct(page, name);
  const day = farDay();
  await setWhen(page, "Pickup", day, "10:00");
  await setWhen(page, "Return", dayAfter(day), "10:00");
  await placeOrder(page, "Save as draft");

  // Delete: refused in words, with Retire offered.
  await page.goto(`/${BSR}/products/${id}`);
  acceptNext(page);
  await page.getByRole("button", { name: "Delete product" }).click();
  await expect(
    page.getByText(/This service is on orders, so it can't be deleted/),
  ).toBeVisible();
  await noSidewaysScroll(page);
  await shot(page, "service-retire-offered-en", info.project.name);
  acceptNext(page);
  await page.getByRole("button", { name: "Retire instead" }).click();
  await expect(page.getByTestId("product-retired")).toContainText(/Retired on/);
  const row = await owner.db
    .from("products")
    .select("retired_at")
    .eq("tenant_id", owner.tenantId)
    .eq("id", id);
  expect(row.data?.[0]?.retired_at).not.toBeNull();
  await shot(
    page,
    "service-retired-en",
    info.project.name,
    page.getByTestId("product-retired"),
  );

  // Deleting a retired one is still refused, with nothing more offered.
  acceptNext(page);
  await page.getByRole("button", { name: "Delete product" }).click();
  await expect(
    page.getByText(/This service is on orders, so it can't be deleted/),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Retire instead" }),
  ).toHaveCount(0);

  // Thai, then brought back.
  await thai(page);
  await page.reload();
  await expect(page.getByTestId("product-retired")).toContainText(
    "ปลดระวางเมื่อ",
  );
  await noSidewaysScroll(page);
  await shot(
    page,
    "service-retired-th",
    info.project.name,
    page.getByTestId("product-retired"),
  );
  await page.getByRole("button", { name: "นำกลับมาใช้" }).click();
  await expect(page.getByTestId("product-retired")).toHaveCount(0);
  acceptNext(page);
  await page.getByRole("button", { name: "ลบสินค้า" }).click();
  await expect(page.getByRole("button", { name: "ปลดระวางแทน" })).toBeVisible();
  await shot(page, "service-retire-offered-th", info.project.name);
  // Left retired: a stamped service no other test reads.
  acceptNext(page);
  await page.getByRole("button", { name: "ปลดระวางแทน" }).click();
  await expect(page.getByTestId("product-retired")).toBeVisible();
});
