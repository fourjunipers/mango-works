/**
 * Issue 258 (PR 255's follow-ups): the Return dialog's late-charge fields,
 * through the dialog's own wiring rather than a copy of it in a unit test.
 *
 * - Item 1 (issue 253 c, Mark, 15 Dec 2026): late ฿50, "Change the late
 *   charge" ticked and ฿30 typed, then an on-time time picked: Confirm sends
 *   no override and saves the return as if the box was never ticked; back at
 *   a late time, the ฿30 typed is saved.
 * - Item 2: the same for "Waive the late charge" with a reason typed. The
 *   server drops a waive reason on an on-time return, so the database can't
 *   tell; the test reads the waive reason from the dialog's own request to
 *   returnRental() (its fifth argument).
 * - Item 3: with VAT added on top, a Confirm refused because the VAT rate
 *   changed prices the "with VAT" line again too, and the second Confirm
 *   saves the typed amount with the new VAT.
 * - Issue 270 item 2: a "with VAT" line whose answer is lost offers Price
 *   again; Confirm waits until it is priced and sends that figure.
 * - Issue 270: the same for the plain preview: its lost answer offers Price
 *   again, which asks it again; Confirm sends what that answer priced.
 *
 * Vehicles of each test's own (own-fleet.ts), booked two days ending three
 * hours ago. Item 3 changes the shop's tax setting, and items 1 and 2 read
 * figures priced by it (issue 270 item 4), so every test here carries the
 * SHOP_SETTINGS tag and runs inside withShopSettings(). Waits are on figures,
 * never on P changing (P is clamped, PR 249). Database reads use the service
 * key, so these are skipped against a deploy preview.
 */
import { expect as baseExpect, test, type Page, type Request } from "@playwright/test";
import { exactlyOne } from "@mango/db/rows";
import { typeReadings } from "./handover";
import { demo } from "./helpers";
import { ownVehicle, retireOwned, type OwnVehicle } from "./own-fleet";
import {
  addProduct,
  bangkokNow,
  BSR,
  newCustomer,
  orderIdOf,
  placeOrder,
  releaseMade,
  service,
  setWhen,
  signInAs,
  status,
} from "./orders";
import { ownerClient, readSettings, withShopSettings } from "./shop-settings";
import { SHOP_SETTINGS } from "./shop-projects";

const expect = baseExpect.configure({ timeout: 15_000 });

test.skip(!!process.env.PLAYWRIGHT_BASE_URL, "reads the database with the service key");

test.afterEach(async () => {
  try {
    await releaseMade();
  } finally {
    await retireOwned();
  }
});

/** Bangkok wall time `plusMinutes` from now, on a 30-minute step. */
const wall = (plusMinutes: number) => bangkokNow(30, plusMinutes);
/**
 * The "late again" return time: 30 to 60 minutes before now (still late, the
 * booking ended three hours ago), so always dated before now by far more
 * than the two minutes the dialog and the database allow (issue 306). Not
 * wall(0): that floors to the half hour, which is under two minutes before
 * now for the first two minutes of each half hour, and the dialog (its
 * page's clock) and the database (its clock at Confirm) can then disagree.
 */
const LATE_AGAIN_MINUTES = -30;
const instantOf = (w: { date: string; time: string }) => new Date(`${w.date}T${w.time}:00+07:00`);

/**
 * A rental on a vehicle of its own, two days ending three hours ago (late
 * now, past the grace), picked up through the screens. Returns its order's
 * id and its booked end.
 */
async function outLate(page: Page, vehicle: OwnVehicle) {
  await page.goto(`/${BSR}/new-order`);
  await newCustomer(page, `Late ${Math.random().toString(36).slice(2, 7)}`);
  await addProduct(page, vehicle.name);
  const end = wall(-180);
  const start = wall(-(2 * 24 * 60 + 180));
  await setWhen(page, "Pickup", start.date, start.time);
  await setWhen(page, "Return", end.date, end.time);
  await page.getByLabel("Vehicle", { exact: true }).selectOption({ label: vehicle.plates[0] });
  const url = await placeOrder(page, "Reserve");
  await expect(status(page)).toHaveText("Reserved");
  await page.getByTestId("main-action").click();
  const deposit = page.getByRole("dialog").getByRole("checkbox", { name: /Take the deposit now/ });
  if (await deposit.isVisible()) await deposit.uncheck();
  await typeReadings(page.getByRole("dialog"));
  await page.getByRole("dialog").getByRole("button", { name: "Pick up" }).click();
  await expect(status(page)).toHaveText("Picked up");
  // Picked up at the booked start, as e2e/orders.spec.ts does: a return
  // time before the booked end must not be before the pickup.
  const moved = await service()
    .from("rentals")
    .update({ picked_up_at: instantOf(start).toISOString() })
    .eq("order_id", orderIdOf(url));
  if (moved.error) throw moved.error;
  await page.reload();
  await expect(status(page)).toHaveText("Picked up");
  return { orderId: orderIdOf(url), end };
}

/** The arguments of each returnRental() the page sends (a server action of ten). */
function returnCalls(page: Page): unknown[][] {
  const calls: unknown[][] = [];
  page.on("request", (r: Request) => {
    const args = actionArgs(r);
    if (args?.length === 10) calls.push(args);
  });
  return calls;
}
const WAIVE_REASON = 4;
const OVERRIDE = 6;
const SHOWN = 8;

/** What the database recorded for the order's rental: its return and its late charges. */
async function saved(orderId: string) {
  const db = service();
  const rental = await exactlyOne(db.from("rentals").select("returned_at").eq("order_id", orderId));
  if (rental.error) throw rental.error;
  const late = await db
    .from("order_charges")
    .select("total, status")
    .eq("order_id", orderId)
    .eq("kind", "late_return")
    .neq("status", "void");
  if (late.error) throw late.error;
  return {
    returnedAt: rental.data.returned_at ? new Date(rental.data.returned_at as string) : null,
    late: late.data.map((c) => ({ total: Number(c.total), status: c.status as string })),
  };
}

/** Picks a return time in the dialog; one before now asks why. */
async function pickReturn(page: Page, at: { date: string; time: string }) {
  await setWhen(page, "Returned at", at.date, at.time);
}

/** Opens Return on the order page; the preview late at ฿50. */
async function openReturnLate(page: Page) {
  await page.getByRole("button", { name: "Return", exact: true }).first().click();
  const sheet = page.getByTestId("change-return");
  const preview = sheet.getByTestId("late-preview");
  await expect(preview).toContainText(/Late: the grace ran out/);
  await expect(preview).toContainText(/\b50\.00\b/);
  await typeReadings(sheet);
  return { sheet, preview };
}

for (const back of ["on time", "late again"] as const) {
  test(`Return: late ฿50, ฿30 typed, an on-time time picked${back === "late again" ? ", then a late time" : ""}: ${
    back === "on time" ? "saved as if never ticked" : "฿30 saved"
  } (issue 253 c, 258 item 1)`, { tag: SHOP_SETTINGS }, async ({ page }) => {
    // BSR's price settings decide the late charge's figures and labels
    // (VAT in the price or on top): held for the test (issue 270 item 4).
    await withShopSettings(demo.bsrOwner, BSR, async () => {
      service();
      await signInAs(page, demo.bsrOwner, `/${BSR}/orders`);
      const o = await outLate(page, await ownVehicle("late typed", { perDay: 50, prefix: "LTD" }));
      const sent = returnCalls(page);
      const { sheet, preview } = await openReturnLate(page);

      await sheet.getByRole("checkbox", { name: "Change the late charge" }).check();
      await sheet.getByLabel("New late charge", { exact: true }).fill("30");
      await sheet.getByLabel("Why it is changed", { exact: true }).fill("Regular");

      // An hour before the booked end: on time, the amount fields gone.
      const onTime = wall(-240);
      await pickReturn(page, onTime);
      await expect(preview).toContainText(/On time/);
      await expect(sheet.getByLabel("New late charge", { exact: true })).toHaveCount(0);
      await sheet.getByLabel("Why it is dated before now").fill("Came back then");

      let at = onTime;
      if (back === "late again") {
        // Late again, ฿50 computed, ฿30 still typed. Half an hour back, never
        // "now": a time within two minutes of the dialog's clock is not
        // dated before now, and where that line falls moves between the
        // dialog's clock and the database's (issue 306).
        at = wall(LATE_AGAIN_MINUTES);
        await pickReturn(page, at);
        await expect(preview).toContainText(/\b50\.00\b/);
        await expect(sheet.getByLabel("New late charge", { exact: true })).toHaveValue("30");
      }
      await sheet.getByTestId("return-confirm").click();
      await expect(status(page).filter({ hasText: "Returned" }).or(page.getByTestId("refusal"))).toBeVisible();
      expect(await page.getByTestId("refusal").allInnerTexts()).toEqual([]);
      await expect(status(page)).toHaveText("Returned");

      expect(sent).toHaveLength(1);
      const after = await saved(o.orderId);
      expect(after.returnedAt).toEqual(instantOf(at));
      if (back === "on time") {
        expect(sent[0][OVERRIDE]).toBeNull();
        expect((sent[0][SHOWN] as { typed: unknown }).typed).toBeNull();
        expect(after.late).toEqual([]);
      } else {
        expect(sent[0][OVERRIDE]).toMatchObject({ amount: 3000 });
        expect(after.late).toEqual([{ total: 3000, status: "open" }]);
      }
    });
  });
}

for (const back of ["on time", "late again"] as const) {
  test(`Return: late ฿50, Waive ticked with a reason, an on-time time picked${back === "late again" ? ", then a late time" : ""}: ${
    back === "on time" ? "no waiver sent" : "waived"
  } (issue 253, 258 item 2)`, { tag: SHOP_SETTINGS }, async ({ page }) => {
    // BSR's price settings decide the late charge's figures and labels
    // (VAT in the price or on top): held for the test (issue 270 item 4).
    await withShopSettings(demo.bsrOwner, BSR, async () => {
      service();
      await signInAs(page, demo.bsrOwner, `/${BSR}/orders`);
      const o = await outLate(page, await ownVehicle("late waive", { perDay: 50, prefix: "LTW" }));
      const sent = returnCalls(page);
      const { sheet, preview } = await openReturnLate(page);

      await sheet.getByRole("checkbox", { name: "Waive the late charge" }).check();
      await sheet.getByLabel("Why it is waived").fill("Regular");

      const onTime = wall(-240);
      await pickReturn(page, onTime);
      await expect(preview).toContainText(/On time/);
      await expect(sheet.getByRole("checkbox", { name: "Waive the late charge" })).toHaveCount(0);
      await sheet.getByLabel("Why it is dated before now").fill("Came back then");

      let at = onTime;
      if (back === "late again") {
        at = wall(LATE_AGAIN_MINUTES);
        await pickReturn(page, at);
        await expect(preview).toContainText(/Late: the grace ran out/);
        await expect(sheet.getByRole("checkbox", { name: "Waive the late charge" })).toBeChecked();
        await expect(sheet.getByLabel("Why it is waived")).toHaveValue("Regular");
      }
      await sheet.getByTestId("return-confirm").click();
      await expect(status(page).filter({ hasText: "Returned" }).or(page.getByTestId("refusal"))).toBeVisible();
      expect(await page.getByTestId("refusal").allInnerTexts()).toEqual([]);
      await expect(status(page)).toHaveText("Returned");

      expect(sent).toHaveLength(1);
      const after = await saved(o.orderId);
      expect(after.returnedAt).toEqual(instantOf(at));
      // On time: no late charge. Waived: the late charge kept at ฿0.
      expect(after.late).toEqual(back === "on time" ? [] : [{ total: 0, status: "open" }]);
      // What tells: the waive reason the dialog sent (the server drops one on an on-time return).
      expect(sent[0][WAIVE_REASON]).toBe(back === "on time" ? null : "Regular");
    });
  });
}

/** One of BSR's tax profiles by its fixed name, made or brought back at `rateBp` (profiles are never deleted). */
async function taxProfile(name: string, rateBp: number): Promise<string> {
  const { db, tenantId } = await ownerClient(demo.bsrOwner, BSR);
  const found = await db.from("tax_profiles").select("id, rate_bp, archived_at").eq("tenant_id", tenantId).eq("name", name);
  if (found.error) throw found.error;
  const row = found.data[0] as { id: string; rate_bp: number; archived_at: string | null } | undefined;
  if (!row) {
    const made = await db.rpc("save_tax_profile", { p_tenant_id: tenantId, p_profile: { name, rate_bp: rateBp } });
    if (made.error) throw made.error;
    return made.data as string;
  }
  if (row.rate_bp !== rateBp || row.archived_at !== null) {
    const kept = await db.rpc("save_tax_profile", {
      p_tenant_id: tenantId,
      p_profile: { id: row.id, rate_bp: rateBp, archived: false },
    });
    if (kept.error) throw kept.error;
  }
  return row.id;
}

/** The vehicle priced at `perDay` a day, taxed at `profileId`, as its owner could. */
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

/** BSR adds VAT on top, its other settings as they are (inside withShopSettings(), which puts them back). */
async function vatOnTop() {
  const { db, tenantId } = await ownerClient(demo.bsrOwner, BSR);
  const before = await readSettings(db, tenantId);
  const onTop = await db.rpc("save_pricing_settings", {
    p_tenant_id: tenantId,
    p_settings: {
      rounding_step: before?.rounding_step ?? null,
      tax_inclusive: false,
      coupons_enabled: before?.coupons_enabled ?? false,
      default_tax_profile_id: before?.default_tax_profile_id ?? null,
      deposit_mode: before?.deposit_mode ?? "none",
      deposit_percent_bp: before?.deposit_percent_bp ?? null,
      deposit_amount: before?.deposit_amount ?? null,
      returning_enabled: before?.returning_enabled ?? false,
      returning_percent_bp: before?.returning_percent_bp ?? null,
      returning_rentals_needed: before?.returning_rentals_needed ?? 1,
    },
  });
  if (onTop.error) throw onTop.error;
}

/** A server action's arguments, when its body is plain JSON. */
function actionArgs(r: Request): unknown[] | null {
  if (r.method() !== "POST" || !r.headers()["next-action"]) return null;
  try {
    const args = JSON.parse(r.postData() ?? "");
    return Array.isArray(args) && args[0] === BSR ? args : null;
  } catch {
    return null;
  }
}
/** previewReturn(slug, order, rental, at) and, with staff's amount, (…, typed). */
const isPreview = (r: Request) => actionArgs(r)?.length === 4;
const isWithTaxPreview = (r: Request) => {
  const a = actionArgs(r);
  return a?.length === 5 && typeof a[4] === "number";
};

test("Return with VAT on top: after a Confirm refused because the VAT rate changed, the old 'with VAT' figure is not shown or sent while the line is priced again; the second Confirm saves ฿30 with the new VAT (258 item 3)", { tag: SHOP_SETTINGS }, async ({
  page,
}) => {
  service();
  await withShopSettings(demo.bsrOwner, BSR, async () => {
    await vatOnTop();
    const seven = await taxProfile("E2E late VAT 7", 700);
    const ten = await taxProfile("E2E late VAT 10", 1000);
    const vehicle = await ownVehicle("late vat", { perDay: 50, prefix: "LTV" });
    await taxedAt(vehicle, 50, seven);

    await signInAs(page, demo.bsrOwner, `/${BSR}/orders`);
    const o = await outLate(page, vehicle);
    // The "with VAT" line's pricing, held back while `held` is set, until
    // the test has made its reads (issue 270 item 1: released by the test,
    // never by a timer a slow runner could outlast).
    let held: Promise<void> | null = null;
    let release = () => {};
    await page.route("**/*", async (route) => {
      const wait = held;
      if (wait && isWithTaxPreview(route.request())) await wait;
      await route.fallback();
    });
    const sent = returnCalls(page);
    await page.getByRole("button", { name: "Return", exact: true }).first().click();
    const sheet = page.getByTestId("change-return");
    await typeReadings(sheet);
    await expect(sheet.getByTestId("late-preview")).toContainText(/Late: the grace ran out/);
    await sheet.getByRole("checkbox", { name: "Change the late charge" }).check();
    // ฿50 before VAT, the amount typed against it.
    const beforeVat = sheet.getByText("Late charge before VAT");
    await expect(beforeVat).toBeVisible();
    await sheet.getByLabel("New late charge, before VAT", { exact: true }).fill("30");
    const withTax = sheet.getByTestId("late-with-tax");
    await expect(withTax).toContainText(/32\.10/);

    // The VAT rate changes under the open dialog: 10% now.
    await taxedAt(vehicle, 50, ten);
    held = new Promise<void>((r) => (release = r));
    const repriced = page.waitForResponse((r) => isPreview(r.request()));
    await sheet.getByTestId("return-confirm").click();
    await expect(sheet.getByRole("alert")).toContainText(/The price changed after it was shown/);
    expect((await saved(o.orderId)).returnedAt).toBeNull();
    // The preview has priced again (its answer in, the fields back) while
    // the "with VAT" line is still being priced: the old figure must not be
    // shown, and Confirm must wait for the new one (read once, not retried).
    await repriced;
    try {
      await expect(beforeVat).toBeVisible();
      expect(await withTax.allInnerTexts()).toEqual([]);
      expect(await sheet.getByTestId("return-confirm").isDisabled()).toBe(true);
    } finally {
      held = null;
      release();
    }

    await expect(withTax).toContainText(/33\.00/);
    await sheet.getByTestId("return-confirm").click();
    await expect(status(page).filter({ hasText: "Returned" }).or(page.getByTestId("refusal"))).toBeVisible();
    await expect(status(page)).toHaveText("Returned");
    expect(sent).toHaveLength(2);
    expect((sent[0][SHOWN] as { typed: unknown }).typed).toBe(3210);
    expect((sent[1][SHOWN] as { typed: unknown }).typed).toBe(3300);
    const after = await saved(o.orderId);
    expect(after.late).toEqual([{ total: 3300, status: "open" }]);
  });
});

test("Return with VAT on top: a 'with VAT' line whose answer is lost offers Price again; Confirm waits for it and sends the figure then shown (issue 270 item 2)", { tag: SHOP_SETTINGS }, async ({
  page,
}) => {
  service();
  await withShopSettings(demo.bsrOwner, BSR, async () => {
    await vatOnTop();
    const seven = await taxProfile("E2E late VAT 7", 700);
    const vehicle = await ownVehicle("late vat lost", { perDay: 50, prefix: "LTL" });
    await taxedAt(vehicle, 50, seven);

    await signInAs(page, demo.bsrOwner, `/${BSR}/orders`);
    const o = await outLate(page, vehicle);
    // The first "with VAT" pricing is dropped on its way (no answer comes
    // back); every one after it goes through.
    let lose = true;
    await page.route("**/*", async (route) => {
      if (lose && isWithTaxPreview(route.request())) {
        lose = false;
        await route.abort("failed");
        return;
      }
      await route.fallback();
    });
    const sent = returnCalls(page);
    await page.getByRole("button", { name: "Return", exact: true }).first().click();
    const sheet = page.getByTestId("change-return");
    await typeReadings(sheet);
    await expect(sheet.getByTestId("late-preview")).toContainText(/Late: the grace ran out/);
    await sheet.getByRole("checkbox", { name: "Change the late charge" }).check();
    await sheet.getByLabel("New late charge, before VAT", { exact: true }).fill("30");

    // The lost answer counts as none: said in words, no "with VAT" figure,
    // Confirm off, and Price again offered.
    await expect(sheet.locator('[data-testid="refusal"][data-reason="no_answer"]')).toBeVisible();
    const withTax = sheet.getByTestId("late-with-tax");
    expect(await withTax.allInnerTexts()).toEqual([]);
    await expect(sheet.getByTestId("return-confirm")).toBeDisabled();
    expect(lose).toBe(false);

    await sheet.getByTestId("price-again").click();
    await expect(withTax).toContainText(/32\.10/);
    await expect(sheet.locator('[data-testid="refusal"][data-reason="no_answer"]')).toHaveCount(0);
    await expect(sheet.getByTestId("return-confirm")).toBeEnabled();
    await sheet.getByTestId("return-confirm").click();
    await expect(status(page).filter({ hasText: "Returned" }).or(page.getByTestId("refusal"))).toBeVisible();
    expect(await page.getByTestId("refusal").allInnerTexts()).toEqual([]);
    await expect(status(page)).toHaveText("Returned");
    // One Confirm, with the figure Price again brought.
    expect(sent).toHaveLength(1);
    expect(sent[0][OVERRIDE]).toMatchObject({ amount: 3000 });
    expect((sent[0][SHOWN] as { typed: unknown }).typed).toBe(3210);
    expect((await saved(o.orderId)).late).toEqual([{ total: 3210, status: "open" }]);
  });
});

test("Return: a plain preview whose answer is lost offers Price again; Confirm waits for it and sends what the second answer priced (issue 270)", { tag: SHOP_SETTINGS }, async ({
  page,
}) => {
  service();
  await withShopSettings(demo.bsrOwner, BSR, async () => {
    const vehicle = await ownVehicle("late plain lost", { perDay: 50, prefix: "LPL" });

    await signInAs(page, demo.bsrOwner, `/${BSR}/orders`);
    const o = await outLate(page, vehicle);
    // The first plain pricing is dropped on its way (no answer comes back);
    // every one after it goes through.
    let lose = true;
    let asked = 0;
    await page.route("**/*", async (route) => {
      if (isPreview(route.request())) {
        asked++;
        if (lose) {
          lose = false;
          await route.abort("failed");
          return;
        }
      }
      await route.fallback();
    });
    const sent = returnCalls(page);
    await page.getByRole("button", { name: "Return", exact: true }).first().click();
    const sheet = page.getByTestId("change-return");
    await typeReadings(sheet);

    // The lost answer is said in words, nothing is priced, Confirm is off,
    // and Price again is offered (it was not before).
    await expect(sheet.locator('[data-testid="refusal"][data-reason="no_answer"]')).toBeVisible();
    await expect(sheet.getByTestId("late-preview")).not.toContainText(/Late: the grace ran out/);
    await expect(sheet.getByTestId("return-confirm")).toBeDisabled();
    expect(lose).toBe(false);
    expect(asked).toBe(1);

    await sheet.getByTestId("price-again").click();
    await expect(sheet.getByTestId("late-preview")).toContainText(/Late: the grace ran out/);
    await expect(sheet.locator('[data-testid="refusal"][data-reason="no_answer"]')).toHaveCount(0);
    await expect(sheet.getByTestId("price-again")).toHaveCount(0);
    await expect(sheet.getByTestId("return-confirm")).toBeEnabled();
    expect(asked).toBe(2);
    await sheet.getByTestId("return-confirm").click();
    await expect(status(page)).toHaveText("Returned");
    expect(await page.getByTestId("refusal").allInnerTexts()).toEqual([]);
    // One Confirm, with no staff amount: what the second answer priced.
    expect(sent).toHaveLength(1);
    expect(sent[0][OVERRIDE]).toBeNull();
    expect((await saved(o.orderId)).late).toEqual([{ total: expect.any(Number), status: "open" }]);
  });
});
