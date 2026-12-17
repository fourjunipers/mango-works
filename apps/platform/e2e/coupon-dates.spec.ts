/**
 * Issue 243: Change dates says when the draft's coupon comes off because the
 * returning-customer discount is bigger, and Confirm saves it that way; and
 * issue 119: Reserve of a draft does the same; issue 299: a booked order's
 * coupon that the new dates break comes off, said in the preview. At the
 * project's width (375 px on phone).
 *
 * A vehicle and a customer of its own; the shop's pricing settings are
 * changed and put back (e2e/shop-settings.ts). Set up through the API and
 * the screens; skipped against a deploy preview (no service key).
 */
import { expect, test } from "@playwright/test";
import { demo } from "./helpers";
import { ownVehicle, retireOwned } from "./own-fleet";
import { ownerClient, withShopSettings } from "./shop-settings";
import { SHOP_SETTINGS } from "./shop-projects";
import {
  addProduct,
  BSR,
  dayAfter,
  farDay,
  placeOrder,
  releaseMade,
  service,
  setWhen,
  signInAs,
} from "./orders";

test.afterEach(async () => {
  try {
    await releaseMade();
  } finally {
    await retireOwned();
  }
});

type OwnerDb = Awaited<ReturnType<typeof ownerClient>>["db"];

async function ok<T>(what: string, call: PromiseLike<{ data: unknown; error: unknown }>): Promise<T> {
  const { data, error } = await call;
  if (error || !(data as { ok?: boolean } | null)?.ok)
    throw new Error(`${what}: ${JSON.stringify(error ?? data)}`);
  return data as T;
}

async function settings(db: OwnerDb, tenantId: string, values: Record<string, unknown>) {
  const { error } = await db.rpc("save_pricing_settings", {
    p_tenant_id: tenantId,
    p_settings: { deposit_mode: "none", coupons_enabled: true, ...values },
  } as never);
  if (error) throw error;
}

/** A new customer with one rental booked from now, picked up and returned (stage-12's way). */
async function returnedCustomer(db: OwnerDb, tenantId: string, name: string, productId: string, unitId: string) {
  const unit = await db.from("units").select("location_id").eq("tenant_id", tenantId).eq("id", unitId);
  if (unit.error || unit.data.length !== 1) throw unit.error ?? new Error("no unit");
  const customer = await ok<{ id: string }>(
    "save_customer",
    db.rpc("save_customer", { p_tenant_id: tenantId, p_customer: { full_name: name } }),
  );
  const from = Date.now() - 60_000;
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
            location_id: unit.data[0].location_id,
            starts_at: new Date(from).toISOString(),
            ends_at: new Date(from + 2 * 60 * 60_000).toISOString(),
            quantity: 1,
            unit_ids: [unitId],
          },
        ],
      },
    } as never),
  );
  await ok("pick_up", db.rpc("pick_up", { p_tenant_id: tenantId, p_order_id: booked.order_id, p_request: null } as never));
  await ok(
    "return_rental",
    db.rpc("return_rental", {
      p_tenant_id: tenantId,
      p_order_id: booked.order_id,
      p_rental_id: booked.lines[0].rental_id,
      p_request: null,
    } as never),
  );
}

test(
  "Change dates says the coupon comes off a draft when the returning discount is bigger, and saves it",
  { tag: SHOP_SETTINGS },
  async ({ page }) => {
    service();
    await withShopSettings(demo.bsrOwner, BSR, async () => {
      const { db, tenantId } = await ownerClient(demo.bsrOwner, BSR);
      // ฿300 a day; a ฿90 coupon of its own.
      const own = await ownVehicle("coupon dates", { perDay: 300, prefix: "CPD" });
      const stamp = Math.random().toString(36).slice(2, 7).toUpperCase();
      const name = `Coupon dates ${stamp}`;
      const code = `CPD${stamp}`;
      await settings(db, tenantId, { returning_enabled: false });
      const coupon = await db.rpc("save_coupon", {
        p_tenant_id: tenantId,
        p_coupon: { code, kind: "fixed", amount: "9000", channels: ["staff"] },
      } as never);
      if (coupon.error) throw coupon.error;
      try {
        await returnedCustomer(db, tenantId, name, own.productId, own.unitIds[0]);

        // The draft, made while the discount is off: ฿900 less the coupon.
        const day = farDay();
        await signInAs(page, demo.bsrOwner, `/${BSR}/new-order`);
        await page.getByLabel("Find a customer").fill(name);
        await page.getByRole("button", { name: new RegExp(name) }).click();
        await addProduct(page, own.name);
        await setWhen(page, "Pickup", day, "10:00");
        await setWhen(page, "Return", dayAfter(day, 3), "10:00");
        await page.getByLabel("Coupon code").fill(code);
        await expect(page.getByTestId("new-total")).toHaveText(/810\.00/, { timeout: 20_000 });
        const url = await placeOrder(page, "Save as draft");

        // 15% (฿135) now beats the ฿90 coupon.
        await settings(db, tenantId, {
          returning_enabled: true,
          returning_percent_bp: 1500,
          returning_rentals_needed: 1,
        });
        await page.goto(url);
        await page.getByRole("button", { name: "Change dates" }).first().click();
        const sheet = page.getByTestId("change-change_dates");
        const next = dayAfter(day, 1);
        await setWhen(page, "Pickup", next, "10:00");
        await setWhen(page, "Return", dayAfter(next, 3), "10:00");
        const preview = sheet.getByTestId("dates-preview");
        await expect(preview).toContainText("765.00");
        await expect(preview).toContainText(
          "The coupon comes off this order: the returning-customer discount is bigger.",
        );
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        ).toBeLessThanOrEqual(0);
        await sheet.getByTestId("dates-confirm").click();
        await expect(sheet).toBeHidden();

        const orderId = url.split("/").at(-1)!;
        const stored = await service().from("orders").select("coupon_id, coupon_amount").eq("id", orderId);
        if (stored.error) throw stored.error;
        expect(stored.data).toEqual([{ coupon_id: null, coupon_amount: null }]);
      } finally {
        const id = (coupon.data as unknown as { id: string }).id;
        const archived = await db.rpc("save_coupon", {
          p_tenant_id: tenantId,
          p_coupon: { id, archived: true },
        } as never);
        if (archived.error) throw archived.error;
      }
    });
  },
);

// Issue 267: a draft's own coupon that no longer applies (here switched off
// after the draft was saved) is refused at the Change dates preview, with
// words that say to take it off first, no figure and no Confirm.
test(
  "Change dates on a draft whose coupon no longer applies says to take the coupon off first, and offers no Confirm",
  { tag: SHOP_SETTINGS },
  async ({ page }) => {
    service();
    await withShopSettings(demo.bsrOwner, BSR, async () => {
      const { db, tenantId } = await ownerClient(demo.bsrOwner, BSR);
      // ฿300 a day; a ฿90 coupon of its own.
      const own = await ownVehicle("coupon spent", { perDay: 300, prefix: "CPS" });
      const stamp = Math.random().toString(36).slice(2, 7).toUpperCase();
      const name = `Coupon spent ${stamp}`;
      const code = `CPS${stamp}`;
      await settings(db, tenantId, { returning_enabled: false });
      const coupon = await db.rpc("save_coupon", {
        p_tenant_id: tenantId,
        p_coupon: { code, kind: "fixed", amount: "9000", channels: ["staff"] },
      } as never);
      if (coupon.error) throw coupon.error;
      const id = (coupon.data as unknown as { id: string }).id;
      try {
        await ok("save_customer", db.rpc("save_customer", { p_tenant_id: tenantId, p_customer: { full_name: name } }));

        // The draft: ฿900 less the coupon.
        const day = farDay();
        await signInAs(page, demo.bsrOwner, `/${BSR}/new-order`);
        await page.getByLabel("Find a customer").fill(name);
        await page.getByRole("button", { name: new RegExp(name) }).click();
        await addProduct(page, own.name);
        await setWhen(page, "Pickup", day, "10:00");
        await setWhen(page, "Return", dayAfter(day, 3), "10:00");
        await page.getByLabel("Coupon code").fill(code);
        await expect(page.getByTestId("new-total")).toHaveText(/810\.00/, { timeout: 20_000 });
        const url = await placeOrder(page, "Save as draft");

        // The coupon switched off in Settings › Coupons.
        const off = await db.rpc("save_coupon", { p_tenant_id: tenantId, p_coupon: { id, active: false } } as never);
        if (off.error) throw off.error;
        await page.goto(url);
        await page.getByRole("button", { name: "Change dates" }).first().click();
        const sheet = page.getByTestId("change-change_dates");
        const next = dayAfter(day, 1);
        await setWhen(page, "Pickup", next, "10:00");
        await setWhen(page, "Return", dayAfter(next, 3), "10:00");
        await expect(sheet.getByTestId("refusal")).toHaveText(
          "The coupon no longer applies to this order. Take it off with Change coupon, then change the dates.",
        );
        await expect(sheet.getByTestId("dates-preview")).toHaveCount(0);
        await expect(sheet.getByTestId("dates-confirm")).toBeDisabled();
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        ).toBeLessThanOrEqual(0);

        const orderId = url.split("/").at(-1)!;
        const stored = await service().from("orders").select("coupon_id").eq("id", orderId);
        if (stored.error) throw stored.error;
        expect(stored.data).toEqual([{ coupon_id: id }]);
      } finally {
        const archived = await db.rpc("save_coupon", {
          p_tenant_id: tenantId,
          p_coupon: { id, archived: true },
        } as never);
        if (archived.error) throw archived.error;
      }
    });
  },
);

// Issue 299 (Mark, 17 Dec 2026, Q5: B + C): a booked order's coupon whose
// own rules the new dates break (here a 3-day minimum, made 2 days) comes
// off, said in the preview, and Confirm saves the order without it.
test(
  "Change dates on a booked order says the coupon comes off when the new dates break its rules, and saves it",
  { tag: SHOP_SETTINGS },
  async ({ page }) => {
    service();
    await withShopSettings(demo.bsrOwner, BSR, async () => {
      const { db, tenantId } = await ownerClient(demo.bsrOwner, BSR);
      // ฿300 a day; a ฿90 coupon of its own, for 3 days or more.
      const own = await ownVehicle("coupon dropped", { perDay: 300, prefix: "CPX" });
      const stamp = Math.random().toString(36).slice(2, 7).toUpperCase();
      const name = `Coupon dropped ${stamp}`;
      const code = `CPX${stamp}`;
      await settings(db, tenantId, { returning_enabled: false });
      const coupon = await db.rpc("save_coupon", {
        p_tenant_id: tenantId,
        p_coupon: { code, kind: "fixed", amount: "9000", channels: ["staff"], min_days: 3 },
      } as never);
      if (coupon.error) throw coupon.error;
      const id = (coupon.data as unknown as { id: string }).id;
      try {
        await ok("save_customer", db.rpc("save_customer", { p_tenant_id: tenantId, p_customer: { full_name: name } }));

        // Booked: ฿900 less the coupon.
        const day = farDay();
        await signInAs(page, demo.bsrOwner, `/${BSR}/new-order`);
        await page.getByLabel("Find a customer").fill(name);
        await page.getByRole("button", { name: new RegExp(name) }).click();
        await addProduct(page, own.name);
        await setWhen(page, "Pickup", day, "10:00");
        await setWhen(page, "Return", dayAfter(day, 3), "10:00");
        await page.getByLabel("Coupon code").fill(code);
        await expect(page.getByTestId("new-total")).toHaveText(/810\.00/, { timeout: 20_000 });
        const url = await placeOrder(page, "Reserve");

        // Made 2 days: the 3-day minimum is broken, the coupon comes off.
        await page.goto(url);
        await page.getByRole("button", { name: "Change dates" }).first().click();
        const sheet = page.getByTestId("change-change_dates");
        await setWhen(page, "Return", dayAfter(day, 2), "10:00");
        const preview = sheet.getByTestId("dates-preview");
        await expect(preview).toContainText("810.00");
        await expect(preview).toContainText("600.00");
        await expect(sheet.getByTestId("dates-coupon-dropped")).toHaveText(
          "The coupon comes off this order: it doesn’t apply to the new dates (its minimum days or spend, pickup dates, or what it covers).",
        );
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        ).toBeLessThanOrEqual(0);
        await sheet.getByTestId("dates-confirm").click();
        await expect(sheet).toBeHidden();

        const orderId = url.split("/").at(-1)!;
        const stored = await service().from("orders").select("coupon_id, coupon_amount").eq("id", orderId);
        if (stored.error) throw stored.error;
        expect(stored.data).toEqual([{ coupon_id: null, coupon_amount: null }]);
      } finally {
        const archived = await db.rpc("save_coupon", {
          p_tenant_id: tenantId,
          p_coupon: { id, archived: true },
        } as never);
        if (archived.error) throw archived.error;
      }
    });
  },
);

// Issue 119: Reserve of a draft opens a dialog that prices it again and
// decides its discounts again; the coupon the returning discount now beats
// comes off, and Confirm saves what was shown.
test(
  "Reserve shows a draft priced again (the coupon off when the returning discount is bigger), and saves it",
  { tag: SHOP_SETTINGS },
  async ({ page }) => {
    service();
    await withShopSettings(demo.bsrOwner, BSR, async () => {
      const { db, tenantId } = await ownerClient(demo.bsrOwner, BSR);
      // ฿300 a day; a ฿90 coupon of its own.
      const own = await ownVehicle("reserve discounts", { perDay: 300, prefix: "RSD" });
      const stamp = Math.random().toString(36).slice(2, 7).toUpperCase();
      const name = `Reserve discounts ${stamp}`;
      const code = `RSD${stamp}`;
      await settings(db, tenantId, { returning_enabled: false });
      const coupon = await db.rpc("save_coupon", {
        p_tenant_id: tenantId,
        p_coupon: { code, kind: "fixed", amount: "9000", channels: ["staff"] },
      } as never);
      if (coupon.error) throw coupon.error;
      try {
        await returnedCustomer(db, tenantId, name, own.productId, own.unitIds[0]);

        // The draft, made while the discount is off: ฿900 less the coupon.
        const day = farDay();
        await signInAs(page, demo.bsrOwner, `/${BSR}/new-order`);
        await page.getByLabel("Find a customer").fill(name);
        await page.getByRole("button", { name: new RegExp(name) }).click();
        await addProduct(page, own.name);
        await setWhen(page, "Pickup", day, "10:00");
        await setWhen(page, "Return", dayAfter(day, 3), "10:00");
        await page.getByLabel("Coupon code").fill(code);
        await expect(page.getByTestId("new-total")).toHaveText(/810\.00/, { timeout: 20_000 });
        const url = await placeOrder(page, "Save as draft");

        // 15% (฿135) now beats the ฿90 coupon.
        await settings(db, tenantId, {
          returning_enabled: true,
          returning_percent_bp: 1500,
          returning_rentals_needed: 1,
        });
        await page.goto(url);
        await page.getByTestId("main-action").click();
        const sheet = page.getByTestId("change-reserve");
        const preview = sheet.getByTestId("reserve-preview");
        await expect(preview).toContainText("810.00");
        await expect(preview).toContainText("765.00");
        await expect(preview).toContainText(
          "The coupon comes off this order: the returning-customer discount is bigger.",
        );
        expect(
          await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
        ).toBeLessThanOrEqual(0);
        await sheet.getByTestId("reserve-confirm").click();
        await expect(sheet).toBeHidden();
        await expect(page.getByTestId("order-status")).toHaveText("Reserved");

        const orderId = url.split("/").at(-1)!;
        const stored = await service().from("orders").select("status, coupon_id, coupon_amount").eq("id", orderId);
        if (stored.error) throw stored.error;
        expect(stored.data).toEqual([{ status: "booked", coupon_id: null, coupon_amount: null }]);
      } finally {
        const id = (coupon.data as unknown as { id: string }).id;
        const archived = await db.rpc("save_coupon", {
          p_tenant_id: tenantId,
          p_coupon: { id, archived: true },
        } as never);
        if (archived.error) throw archived.error;
      }
    });
  },
);
