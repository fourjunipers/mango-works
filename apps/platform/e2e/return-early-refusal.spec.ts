/**
 * Issue 259 item 2, in the browser: Return early on a rental whose period
 * lines carry two tax rates. "Recalculate" (the default) can't be priced
 * yet (item 1, Mark's rule decided 16 Dec 2026, not built), so the preview
 * is refused in words, not "No answer came back". The special-price choice
 * still shows, "Keep the special price" previews, and its Confirm saves.
 *
 * A vehicle of the test's own (own-fleet.ts) at ฿300 a day, taxed through
 * tax profiles of the test's own (no shop-wide setting changes; prices
 * include VAT, as the demo shop's do): booked 2 days from 25 hours ago at a
 * special ฿400 at 5%, the vehicle moved to 7%, extended 2 days (฿400, the
 * same third off, at 7%), and returned early at the end of day 1. Kept:
 * day 2's ฿200 and the extension's ฿400 are credited. Waits are on figures
 * and words, never on P. Database reads use the service key, so this is
 * skipped against a deploy preview.
 */
import { expect as baseExpect, test } from "@playwright/test";
import { typeReadings } from "./handover";
import { demo } from "./helpers";
import { ownVehicle, retireOwned, type OwnVehicle } from "./own-fleet";
import {
  addProduct,
  bangkokNow,
  BSR,
  dayAfter,
  newCustomer,
  orderIdOf,
  placeOrder,
  releaseMade,
  service,
  setWhen,
  signInAs,
  status,
} from "./orders";
import { ownerClient } from "./shop-settings";
import { recorded, rentalAction } from "./clock-confirm";

const expect = baseExpect.configure({ timeout: 15_000 });

test.afterEach(async () => {
  try {
    await releaseMade();
  } finally {
    await retireOwned();
  }
});

const instantOf = (w: { date: string; time: string }) => new Date(`${w.date}T${w.time}:00+07:00`);

/**
 * One of BSR's tax profiles by its fixed name, made if it isn't there (its
 * rate never changes; profiles are never deleted). Both widths may make it
 * at once: a second make that fails reads the first's.
 */
async function taxProfile(name: string, rateBp: number): Promise<string> {
  const { db, tenantId } = await ownerClient(demo.bsrOwner, BSR);
  const find = async () => {
    const found = await db.from("tax_profiles").select("id, rate_bp").eq("tenant_id", tenantId).eq("name", name);
    if (found.error) throw found.error;
    return found.data[0] as { id: string; rate_bp: number } | undefined;
  };
  const row = await find();
  if (row) {
    expect(row.rate_bp, name).toBe(rateBp);
    return row.id;
  }
  const made = await db.rpc("save_tax_profile", { p_tenant_id: tenantId, p_profile: { name, rate_bp: rateBp } });
  if (!made.error) return made.data as string;
  const again = await find();
  if (!again) throw made.error;
  return again.id;
}

/** The vehicle at `perDay` a day, taxed at `profileId`, as its owner could. */
async function taxedAt(vehicle: OwnVehicle, perDay: number, profileId: string) {
  const { db } = await ownerClient(demo.bsrOwner, BSR);
  const saved = await db.rpc("save_product_pricing", {
    p_product_id: vehicle.productId,
    p_settings: {
      pricing_method: "per_period",
      price_amount: perDay * 100,
      price_period: "day",
      taxable: true,
      tax_profile_id: profileId,
    },
  } as never);
  if (saved.error) throw saved.error;
}

test("issue 259: Return early across two VAT rates is refused in words, keeps the price choice, and 'Keep the special price' saves", async ({
  page,
}) => {
  test.setTimeout(180_000);
  service();
  const five = await taxProfile("E2E early VAT 5", 500);
  const seven = await taxProfile("E2E early VAT 7", 700);
  const vehicle = await ownVehicle("early vat", { perDay: 300, prefix: "EVT" });
  await taxedAt(vehicle, 300, five);
  await signInAs(page, demo.bsrOwner, `/${BSR}/orders`);

  // Two days from 25 hours ago at a special ฿400, picked up through the screens.
  const start = bangkokNow(30, -25 * 60);
  const end = { date: dayAfter(start.date, 2), time: start.time };
  await page.goto(`/${BSR}/new-order`);
  await newCustomer(page, `Early VAT ${Math.random().toString(36).slice(2, 7)}`);
  await addProduct(page, vehicle.name);
  await setWhen(page, "Pickup", start.date, start.time);
  await setWhen(page, "Return", end.date, end.time);
  await page.getByLabel("Vehicle", { exact: true }).selectOption({ label: vehicle.plates[0] });
  await expect(page.getByTestId("new-line-0-amount")).not.toHaveText("–");
  await page.getByTestId("new-line-0-price").click();
  await page.getByLabel("Price a day").fill("200");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("new-line-0-amount")).toHaveText(/400/);
  const url = await placeOrder(page, "Reserve");
  const orderId = orderIdOf(url);
  await expect(status(page)).toHaveText("Reserved");
  await page.getByTestId("main-action").click();
  const deposit = page.getByRole("dialog").getByRole("checkbox", { name: /Take the deposit now/ });
  if (await deposit.isVisible()) await deposit.uncheck();
  await typeReadings(page.getByRole("dialog"));
  await page.getByRole("dialog").getByRole("button", { name: "Pick up" }).click();
  await expect(status(page)).toHaveText("Picked up");
  // Picked up at the booked start, as late-dialog.spec.ts does: the return
  // time below must not be before the pickup.
  const moved = await service()
    .from("rentals")
    .update({ picked_up_at: instantOf(start).toISOString() })
    .eq("order_id", orderId);
  if (moved.error) throw moved.error;

  // The vehicle's VAT goes to 7%, then 2 more days: ฿600 at list, a third off.
  await taxedAt(vehicle, 300, seven);
  await page.reload();
  await expect(status(page)).toHaveText("Picked up");
  await page.getByRole("button", { name: "Extend rental", exact: true }).first().click();
  const extend = page.getByRole("dialog");
  await setWhen(page, "New return", dayAfter(start.date, 4), start.time);
  await expect(extend.getByText(/400\.00/).first()).toBeVisible();
  await extend.getByTestId("extend-confirm").click();
  await expect(extend).toBeHidden();
  expect((await recorded(orderId)).total).toBe(80000);

  // Return early at the end of day 1, recalculated (the default): refused in words.
  const sheet = await rentalAction(page, "Return early");
  await setWhen(page, "Returned at", dayAfter(start.date, 1), start.time);
  await typeReadings(sheet);
  await expect(sheet.getByRole("alert")).toContainText(
    "This return can't be recalculated: the rental's days were billed at different VAT rates. Keep the special price, or ask for help.",
  );
  await expect(sheet.getByText(/No answer came back/)).toHaveCount(0);
  await expect(sheet.getByTestId("early-confirm")).toBeDisabled();
  const special = sheet.getByTestId("special-price");
  const recalculate = special.getByRole("radio", { name: "Recalculate at the standard price for the days used" });
  await expect(recalculate).toBeChecked();

  // Keep the special price: priced as usual, ฿200 + ฿400 credited.
  await special.getByRole("radio", { name: "Keep the special price (the same % off) for the days used" }).check();
  const preview = sheet.getByTestId("early-preview");
  await expect(preview).toContainText(/600\.00/);
  await expect(sheet.getByRole("alert")).toHaveCount(0);
  await sheet.getByTestId("early-confirm").click();
  await expect(sheet).toBeHidden();

  const after = await recorded(orderId);
  expect(after.returnedAt).toEqual(instantOf({ date: dayAfter(start.date, 1), time: start.time }));
  expect(after.kinds).toContain("early_return");
  // ฿400 booked and ฿400 extended, less ฿600 credited.
  expect(after.total).toBe(20000);
});
