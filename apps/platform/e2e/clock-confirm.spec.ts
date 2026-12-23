/**
 * Issue 234 part 2, rule R-B (Mark, 15 Dec 2026), in the browser: Swap,
 * Return and Return early show the time they priced at (P), and Confirm
 * saves the figures shown, recorded at P (never at the moment Confirm is
 * pressed). A figure that moved for another reason meanwhile is refused
 * total_changed, the dialog prices again and the second Confirm saves the
 * new figures. P going stale (30 minutes) is the app's and the database's
 * unit and database tests: the server's clock can't be moved from here.
 *
 * Vehicles of each test's own (own-fleet.ts), booked from now; no
 * shop-wide setting is changed. Database reads use the service key, so
 * these are skipped against a deploy preview.
 */
import { expect as baseExpect, test } from "@playwright/test";
import { typeReadings } from "./handover";
import { demo } from "./helpers";
import { ownVehicle, retireOwned } from "./own-fleet";
import { releaseMade, service, signInAs, status, BSR } from "./orders";
import { outFromNow, pricedAtOf, recorded, rentalAction, reprice } from "./clock-confirm";

const expect = baseExpect.configure({ timeout: 15_000 });

// Both steps run, whatever the first threw, and every error is reported
// (PR 304's review: a throw in finally hid the first).
test.afterEach(async () => {
  const errors: string[] = [];
  for (const [what, run] of [
    ["releaseMade()", releaseMade],
    ["retireOwned()", retireOwned],
  ] as const) {
    try {
      await run();
    } catch (e) {
      errors.push(`${what}: ${e instanceof Error ? e.message : JSON.stringify(e)}`);
    }
  }
  if (errors.length > 0) throw new Error(`teardown: ${errors.join("; ")}`);
});

/** The dialog stays open for this long before Confirm, so P and Confirm's own time differ plainly. */
const WAIT_MS = 5_000;

test("R-B: Return now is recorded at the time its preview priced at, not when Confirm is pressed", async ({ page }) => {
  test.setTimeout(150_000);
  service();
  await signInAs(page, demo.bsrOwner, `/${BSR}/orders`);
  const o = await outFromNow(page, "clock return", { perDay: 300, days: 2 });
  const sheet = await rentalAction(page, "Return");
  await expect(sheet.getByTestId("late-preview")).toContainText(/On time/);
  const P = await pricedAtOf(sheet.getByTestId("late-preview"));
  await typeReadings(sheet);
  await page.waitForTimeout(WAIT_MS);
  const pressed = Date.now();
  await sheet.getByTestId("return-confirm").click();
  await expect(status(page)).toHaveText("Returned");
  const after = await recorded(o.orderId);
  expect(after.returnedAt).toEqual(P);
  expect(after.returnedAt!.getTime()).toBeLessThan(pressed - WAIT_MS + 1_000);
});

test("R-B: Return early saves the credit shown, recorded at P", async ({ page }) => {
  test.setTimeout(150_000);
  service();
  await signInAs(page, demo.bsrOwner, `/${BSR}/orders`);
  const o = await outFromNow(page, "clock early", { perDay: 300, days: 3 });
  const sheet = await rentalAction(page, "Return early");
  const preview = sheet.getByTestId("early-preview");
  await expect(preview).toContainText(/\d/);
  await typeReadings(sheet);
  const P = await pricedAtOf(preview);
  await page.waitForTimeout(WAIT_MS);
  await sheet.getByTestId("early-confirm").click();
  await expect(sheet).toBeHidden();
  const after = await recorded(o.orderId);
  expect(after.returnedAt).toEqual(P);
  expect(after.kinds).toContain("early_return");
  // Two days of three unused at ฿300: ฿900 less ฿600.
  expect(after.total).toBe(30000);
});

test("R-B: a swap whose new bike's price changed after the preview is refused total_changed, priced again, and the second Confirm saves the new figures at its P", async ({
  page,
}) => {
  test.setTimeout(150_000);
  service();
  await signInAs(page, demo.bsrOwner, `/${BSR}/orders`);
  const to = await ownVehicle("clock swap to", { perDay: 500, prefix: "CLK" });
  const o = await outFromNow(page, "clock swap", { perDay: 300, days: 3 });
  const sheet = await rentalAction(page, "Swap vehicle");
  await sheet.getByRole("radio", { name: new RegExp(to.plates[0]) }).check();
  const preview = sheet.getByTestId("swap-preview");
  // The swap charge's row: two days left at ฿500 less ฿600 unused is ฿400.
  const charge = preview.locator("div").filter({ hasText: /^Swap charge/ });
  await expect(charge).toContainText(/\b400\b/);
  const first = await pricedAtOf(preview);
  await typeReadings(sheet);
  await reprice(to, 600);
  await sheet.getByTestId("swap-confirm").click();
  await expect(sheet.getByRole("alert")).toContainText(/The price changed after it was shown/);
  expect((await recorded(o.orderId)).swappedAt).toBeNull();
  // The dialog prices again and shows the new figures: two days at ฿600
  // less ฿600 unused is ฿600. Its P may equal the first: within 30 s of the
  // pickup, nowFor() places P just after the pickup on both previews.
  await expect(charge).toContainText(/\b600\b/);
  const second = await pricedAtOf(preview);
  expect(second.getTime()).toBeGreaterThanOrEqual(first.getTime());
  await sheet.getByTestId("swap-confirm").click();
  await expect(sheet).toBeHidden();
  const after = await recorded(o.orderId);
  expect(after.swappedAt).toEqual(second);
  // Three days: ฿900 booked, then the two days left at ฿600 for ฿300's: ฿600 more.
  expect(after.total).toBe(150000);
});
