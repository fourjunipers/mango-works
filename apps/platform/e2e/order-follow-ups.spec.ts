/**
 * The order follow-ups after stage 9 (migration 20261208000100), at 375 px
 * and 1280 px: a staff price change with its reason on New order (only for
 * members who may change a price), and Change bike before pickup on the
 * order page (assign_order_units(): the same model, a free bike).
 */
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect as baseExpect, test } from "@playwright/test";
import { acquireFileLock } from "./file-lock";
import { demo } from "./helpers";
import { ownVehicle, retireOwned } from "./own-fleet";
import {
  addProduct,
  BSR,
  CLICK,
  dayAfter,
  farDay,
  newCustomer,
  placeOrder,
  releaseMade,
  setWhen,
  signInAs,
  status,
} from "./orders";
import { ownerClient } from "./shop-settings";

// Each step waits on the server (pricing, the order functions).
const expect = baseExpect.configure({ timeout: 15_000 });

test.afterEach(async () => {
  try {
    await releaseMade();
  } finally {
    await retireOwned();
  }
});

const who = (prefix: string) => `${prefix} ${Math.random().toString(36).slice(2, 7)}`;

/** staff_can_change_price for BSR, under the staff-permissions lock orders.spec.ts uses too. */
async function withChangePrice<T>(on: boolean, body: () => Promise<T>): Promise<T> {
  const release = await acquireFileLock(join(tmpdir(), "mango-e2e-staff-permissions-bsr.lock"));
  const owner = await ownerClient(demo.bsrOwner, BSR);
  const set = async (value: boolean) => {
    const { error } = await owner.db.rpc("save_staff_permissions", {
      p_tenant_id: owner.tenantId,
      p_permissions: { staff_can_change_price: value },
    });
    if (error) throw error;
  };
  try {
    await set(on);
    return await body();
  } finally {
    await set(true).catch(() => {});
    release();
  }
}

test("a staff price change, its reason optional: the line at the price typed, booked, and in History", async ({
  page,
}, info) => {
  test.setTimeout(150_000);
  // Booked on a vehicle of its own (issue 114).
  const own = await ownVehicle("price change", { perDay: 350, prefix: "OFU" });
  await signInAs(page, demo.bsrOwner, `/${BSR}/new-order`);
  await newCustomer(page, who("Price change"));
  await addProduct(page, own.name);
  const day = farDay();
  await setWhen(page, "Pickup", day, "10:00");
  await setWhen(page, "Return", dayAfter(day, 2), "10:00");
  const amount = page.getByTestId("new-line-0-amount");
  await expect(amount).not.toHaveText("–");
  await page.getByTestId("new-line-0-change-price").click();
  await page.getByLabel("New price").fill("100");
  // The reason is optional (Mark, 4 Dec 2026): given on the phone, left
  // blank on the desktop; History shows the change either way.
  const reason = info.project.name === "phone" ? "Returning customer" : null;
  if (reason) await page.getByLabel("Why the price changed (optional)").fill(reason);
  await expect(amount).toHaveText(/100\.00/);
  await expect(page.getByTestId("new-total")).toHaveText(/100\.00/);
  await placeOrder(page, "Reserve");
  await expect(status(page)).toHaveText("Reserved");
  const history = page.getByTestId("history");
  await expect(history).toContainText("Price changed");
  if (reason) await expect(history).toContainText(reason);
});

test("the price fields are shown only to members who may change a price", async ({ page }) => {
  test.setTimeout(150_000);
  await withChangePrice(false, async () => {
    await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
    await addProduct(page, CLICK);
    await expect(page.getByTestId("new-line-0-amount")).not.toHaveText("–");
    await expect(page.getByTestId("new-line-0-change-price")).toHaveCount(0);
  });
  await withChangePrice(true, async () => {
    await page.goto(`/${BSR}/new-order`);
    await addProduct(page, CLICK);
    await expect(page.getByTestId("new-line-0-change-price")).toBeVisible();
  });
});

test("Change bike before pickup: another free bike of the same model, no money moved", async ({
  page,
}) => {
  test.setTimeout(150_000);
  // Three bikes of one model of its own (issue 114): spares to change to.
  const own = await ownVehicle("change bike", { units: 3, perDay: 350, prefix: "OFU" });
  await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
  await newCustomer(page, who("Change bike"));
  await addProduct(page, own.name);
  const day = farDay();
  await setWhen(page, "Pickup", day, "10:00");
  await setWhen(page, "Return", dayAfter(day, 1), "10:00");
  await placeOrder(page, "Reserve");
  await expect(status(page)).toHaveText("Reserved");
  const rental = page.locator("[data-testid^='rental-']").first();
  const summary = await page.getByTestId("payments-summary").textContent();
  await rental.getByRole("button", { name: "Change bike" }).click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByTestId("assign-current")).toContainText("Now:");
  const choice = sheet.locator("[data-testid^='assign-unit-']").first();
  const plate = (await choice.textContent())!.trim();
  await choice.getByRole("radio").check();
  await sheet.getByTestId("assign-confirm").click();
  await expect(sheet).toBeHidden();
  await expect(rental).toContainText(plate);
  // The same model costs the same: nothing charged or credited.
  await expect(page.getByTestId("payments-summary")).toHaveText(summary!);
});
