/**
 * Fleet care 3: a renewal at check-out is a warning, never a block. A vehicle
 * of the test's own (own-fleet.ts) has a compulsory insurance that expired 3
 * days ago; the pickup dialog lists it under "Before handing over" and Pick up
 * still goes through. Runs in the `phone` (375 px) and `desktop` (1280 px)
 * projects: it changes no shop-wide setting, so it is not tagged
 * @shop-settings. Database writes use the owner's own session, as the screens
 * do (record_renewal).
 */
import { expect as baseExpect, test } from "@playwright/test";
import { typeReadings } from "./handover";
import { demo } from "./helpers";
import { ownVehicle, retireOwned } from "./own-fleet";
import {
  addProduct,
  bangkokNow,
  BSR,
  dayAfter,
  newCustomer,
  placeOrder,
  releaseMade,
  service,
  setWhen,
  signInAs,
  status,
} from "./orders";
import { ownerClient } from "./shop-settings";

const expect = baseExpect.configure({ timeout: 15_000 });

test.afterEach(async () => {
  try {
    await releaseMade();
  } finally {
    await retireOwned();
  }
});

test("a pickup with expired insurance shows the warning and still confirms", async ({
  page,
}) => {
  test.setTimeout(180_000);
  service();
  const vehicle = await ownVehicle("renewal warning", { prefix: "RNW" });
  const { db, tenantId } = await ownerClient(demo.bsrOwner, BSR);
  const expired = dayAfter(bangkokNow(30).date, -3);
  const recorded = await db.rpc("record_renewal", {
    p_tenant_id: tenantId,
    p_renewal: {
      unit_id: vehicle.unitIds[0],
      kind: "compulsory_insurance",
      expires_at: expired,
    },
  } as never);
  if (recorded.error) throw recorded.error;

  await signInAs(page, demo.bsrOwner, `/${BSR}/orders`);
  await page.goto(`/${BSR}/new-order`);
  await newCustomer(page, `Renewal ${Math.random().toString(36).slice(2, 7)}`);
  await addProduct(page, vehicle.name);
  const from = bangkokNow(30);
  await setWhen(page, "Pickup", from.date, from.time);
  await setWhen(page, "Return", dayAfter(from.date, 2), from.time);
  await page
    .getByLabel("Vehicle", { exact: true })
    .selectOption({ label: vehicle.plates[0] });
  await placeOrder(page, "Reserve");
  await expect(status(page)).toHaveText("Reserved");

  await page.getByTestId("main-action").click();
  const dialog = page.getByRole("dialog");
  const box = dialog.getByTestId("handover-warnings");
  await expect(box).toBeVisible();
  await expect(box).toContainText("Before handing over");
  await expect(box).toContainText(vehicle.plates[0]);
  await expect(box).toContainText("Insurance (compulsory)");
  await expect(box).toContainText("Expired 3 days ago");

  // A warning, not a block.
  const deposit = dialog.getByRole("checkbox", { name: /Take the deposit now/ });
  if (await deposit.isVisible()) await deposit.uncheck();
  await typeReadings(dialog);
  const confirm = dialog.getByRole("button", { name: "Pick up" });
  await expect(confirm).toBeEnabled();
  await confirm.click();
  await expect(status(page)).toHaveText("Picked up");
});
