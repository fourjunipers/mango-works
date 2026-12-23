import { expect, type Locator } from "@playwright/test";

/**
 * The one step a pickup and a return ask since check-out PR 2: each
 * vehicle's odometer. Types the "Last reading" the dialog shows, so nothing
 * is asked about and the vehicle's reading stays what it was. Waits for the
 * last readings first (Confirm waits for them too).
 */
export async function typeReadings(dialog: Locator) {
  const fields = dialog.getByTestId("handover-check");
  await expect(fields).toHaveAttribute("data-phase", "ready");
  const vehicles = fields.getByTestId(/^handover-check-/);
  const count = await vehicles.count();
  expect(count).toBeGreaterThan(0);
  for (let i = 0; i < count; i++) {
    const vehicle = vehicles.nth(i);
    const last = await vehicle.getByText(/^Last reading /).innerText();
    await vehicle.getByTestId("odometer").fill(last.replace(/[^\d.]/g, ""));
  }
}
