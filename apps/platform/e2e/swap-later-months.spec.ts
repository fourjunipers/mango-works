/**
 * Issue 301 (Mark, 17 Dec 2026, Q2 and Q4), in the browser: the Swap dialog
 * on a long rental shows what the later months add, signed, and a bold
 * Total (the swap charge plus the later months), and Confirm saves exactly
 * that. Before, a swap to a bike of the same list price with a season over
 * month 2 showed "Swap charge ฿0" and a sentence with no figure.
 *
 * Vehicles of the test's own (own-fleet.ts), booked from now; a season on
 * the new vehicle alone, deleted at the end; no shop-wide setting is
 * changed. Database reads use the service key, so this is skipped against a
 * deploy preview. It waits on figures, never on the preview's time.
 */
import { expect as baseExpect, test } from "@playwright/test";
import { demo } from "./helpers";
import { ownVehicle, retireOwned } from "./own-fleet";
import { bangkokNow, dayAfter, releaseMade, service, signInAs, BSR } from "./orders";
import { ownerClient } from "./shop-settings";
import { outFromNow, recorded, rentalAction } from "./clock-confirm";

const expect = baseExpect.configure({ timeout: 15_000 });

let season: { id: string; tenantId: string } | null = null;

// Every step runs, whatever an earlier one threw, and every error is
// reported: the orders first (the bikes back), then the season, then the
// vehicles (PR 304's review: a throw in finally hid the others).
test.afterEach(async () => {
  const errors: string[] = [];
  const step = async (what: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (e) {
      errors.push(`${what}: ${e instanceof Error ? e.message : JSON.stringify(e)}`);
    }
  };
  await step("releaseMade()", releaseMade);
  await step("delete the season", async () => {
    if (!season) return;
    const { tenantId, id } = season;
    season = null;
    const { db } = await ownerClient(demo.bsrOwner, BSR);
    const { error } = await db.rpc("save_price_rule", {
      p_tenant_id: tenantId,
      p_rule: { id, delete: true },
    } as never);
    if (error) throw new Error(`${error.code ?? ""} ${error.message}`);
  });
  await step("retireOwned()", retireOwned);
  if (errors.length > 0) throw new Error(`teardown: ${errors.join("; ")}`);
});

test("Swap on a 45-day rental to a bike of the same list price with +20% on 3 days of month 2: the later month +฿180 and Total ฿180 shown, and saved", async ({
  page,
}) => {
  test.setTimeout(150_000);
  service();
  await signInAs(page, demo.bsrOwner, `/${BSR}/orders`);
  const to = await ownVehicle("later swap to", { perDay: 300, prefix: "LTR" });
  // Days 41 to 43 of the rental (the pickup's date is day 1): inside month
  // 2 whatever the month's length (month 1 ends by day 32, the rental on
  // day 45). +20% of ฿300 on 3 days: ฿180.
  const today = bangkokNow(30).date;
  const { db, tenantId } = await ownerClient(demo.bsrOwner, BSR);
  const { data, error } = await db.rpc("save_price_rule", {
    p_tenant_id: tenantId,
    p_rule: {
      name: `E2E later ${Math.random().toString(36).slice(2, 7)}`,
      starts_on: dayAfter(today, 40),
      ends_on: dayAfter(today, 42),
      repeats_yearly: false,
      adjust_bp: 2000,
      product_ids: [to.productId],
    },
  } as never);
  if (error) throw error;
  season = { id: data as unknown as string, tenantId };
  const o = await outFromNow(page, "later swap", { perDay: 300, days: 45 });
  const booked = (await recorded(o.orderId)).total;
  // 45 days at ฿300: month 1's booking and month 2's period charge.
  expect(booked).toBe(45 * 30_000);

  const sheet = await rentalAction(page, "Swap vehicle");
  await sheet.getByRole("radio", { name: new RegExp(to.plates[0]) }).check();
  const preview = sheet.getByTestId("swap-preview");
  await expect(preview.getByTestId("swap-later-total")).toContainText(/The later month, priced again/);
  await expect(preview.getByTestId("swap-later-total")).toContainText(/\b180\b/);
  await expect(preview.getByTestId("swap-grand-total")).toContainText(/Total/);
  await expect(preview.getByTestId("swap-grand-total")).toContainText(/\b180\b/);
  // Month 1's days left cost the same on both bikes: the swap charge is ฿0.
  // Its value exactly ฿0: a currency sign at most, no other figure, no sign.
  const charge = preview.getByTestId("swap-charge");
  await expect(charge.locator("span").first()).toHaveText("Swap charge");
  await expect(charge.locator("span").nth(1)).toHaveText(/^[^\d+\-\u2212]*0(\.00)?$/);

  await sheet.getByTestId("swap-confirm").click();
  await expect(sheet).toBeHidden();
  const after = await recorded(o.orderId);
  expect(after.swappedAt).not.toBeNull();
  expect(after.total).toBe(booked + 18_000);
});
