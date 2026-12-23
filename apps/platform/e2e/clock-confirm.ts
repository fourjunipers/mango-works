import { expect, type Locator, type Page } from "@playwright/test";
import { exactlyOne } from "@mango/db/rows";
import { typeReadings } from "./handover";
import { demo } from "./helpers";
import { ownVehicle, type OwnVehicle } from "./own-fleet";
import { ownerClient } from "./shop-settings";
import {
  addProduct,
  bangkokNow,
  BSR,
  dayAfter,
  made,
  newCustomer,
  orderIdOf,
  placeOrder,
  service,
  setWhen,
  status,
} from "./orders";

/**
 * Helpers for clock-confirm.spec.ts (issue 234 part 2, rule R-B): Swap,
 * Return and Return early confirm the figures shown, priced at the time the
 * preview priced at (P), and record the change at P. Each test books
 * vehicles of its own (own-fleet.ts) from now and changes no shop-wide
 * setting. The database reads use the service key (local and CI only).
 */

/** A rental on a vehicle of its own, booked from now for `days` and picked up through the screens. */
export async function outFromNow(
  page: Page,
  label: string,
  options: { perDay: number; days: number },
): Promise<{ url: string; orderId: string; vehicle: OwnVehicle }> {
  const vehicle = await ownVehicle(label, { perDay: options.perDay, prefix: "CLK" });
  await page.goto(`/${BSR}/new-order`);
  await newCustomer(page, `Clock ${Math.random().toString(36).slice(2, 7)}`);
  await addProduct(page, vehicle.name);
  const from = bangkokNow(30);
  await setWhen(page, "Pickup", from.date, from.time);
  await setWhen(page, "Return", dayAfter(from.date, options.days), from.time);
  await page.getByLabel("Vehicle", { exact: true }).selectOption({ label: vehicle.plates[0] });
  const url = await placeOrder(page, "Reserve");
  await expect(status(page)).toHaveText("Reserved");
  await page.getByTestId("main-action").click();
  const deposit = page.getByRole("dialog").getByRole("checkbox", { name: /Take the deposit now/ });
  if (await deposit.isVisible()) await deposit.uncheck();
  await typeReadings(page.getByRole("dialog"));
  await page.getByRole("dialog").getByRole("button", { name: "Pick up" }).click();
  await expect(status(page)).toHaveText("Picked up");
  return { url, orderId: orderIdOf(url), vehicle };
}

/** Opens a rental action (the buttons beside the vehicle) on the order page. */
export async function rentalAction(page: Page, name: "Return" | "Return early" | "Swap vehicle") {
  await page.getByRole("button", { name, exact: true }).first().click();
  return page.getByRole("dialog");
}

/** The time the dialog's preview priced at (P), as its preview carries it. */
export async function pricedAtOf(preview: Locator): Promise<Date> {
  await expect(preview).toHaveAttribute("data-priced-at", /\d{4}-\d\d-\d\dT/);
  return new Date((await preview.getAttribute("data-priced-at"))!);
}

/** What the database recorded for the order's (first) rental. */
export async function recorded(orderId: string) {
  const db = service();
  const rental = await exactlyOne(db.from("rentals").select("id, returned_at").eq("order_id", orderId).order("id").limit(1));
  if (rental.error) throw rental.error;
  const swapped = await db
    .from("reservations")
    .select("swapped_at")
    .eq("booking_id", orderId)
    .not("swapped_at", "is", null);
  if (swapped.error) throw swapped.error;
  const charges = await db
    .from("order_charges")
    .select("kind, total, status")
    .eq("order_id", orderId)
    .neq("status", "void");
  if (charges.error) throw charges.error;
  return {
    returnedAt: rental.data.returned_at ? new Date(rental.data.returned_at as string) : null,
    swappedAt: swapped.data.length ? new Date(swapped.data[0].swapped_at as string) : null,
    total: charges.data.reduce((sum, c) => sum + Number(c.total), 0),
    kinds: charges.data.map((c) => c.kind as string),
  };
}

/** Sets a vehicle of the test's own to a new price by the day, as its owner could. */
export async function reprice(vehicle: OwnVehicle, perDay: number) {
  const { db } = await ownerClient(demo.bsrOwner, BSR);
  const priced = await db.rpc("save_product_pricing", {
    p_product_id: vehicle.productId,
    p_settings: { pricing_method: "per_period", price_amount: perDay * 100, price_period: "day" },
  } as never);
  if (priced.error) throw priced.error;
}

export { made };
