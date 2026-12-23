// Check-out PR 2: what staff enter about a vehicle's odometer and fuel when
// it is handed over and when it comes back, in a browser against the built
// app on the new stack: the pickup and Return dialogs and the order page's
// Check-out / Check-in block, on a phone (375) and a desktop (1280), in
// English and in Thai, with one vehicle and with three.
//
// What another member does while a dialog is open (a new reading, a busy
// row, the shop's unit, a price) is done here through the database, as the
// stack's owner. The shop is made here and taken away after.
import { randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Locator, type Page } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { address, lastMail, ownClientAddress } from "./steps";

// Each step waits on the server (pricing, the order functions).
const expect = baseExpect.configure({ timeout: 15_000 });

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), name: `Handover ${run}`, slug: `handover-${run}` };
const BIKE = `Handover bike ${run}`;
const EMAIL = address("handover");
const PASSWORD = `correct horse battery staple ${run}`;
const PHONE = { width: 375, height: 812 };
const DESKTOP = { width: 1280, height: 800 };
/** Set to a folder to keep pictures of the screens, to look at them. */
const SHOTS = process.env.HANDOVER_SHOTS;
let productId = "";
let userId = "";
let cookies: Awaited<ReturnType<ReturnType<Page["context"]>["cookies"]>> = [];

const db = withLocalStackDb;
const rows = <T extends object>(text: string, values: unknown[] = []) =>
  db(async (c) => (await c.query<T>(text, values)).rows);

test.describe.configure({ mode: "serial" });

test.beforeAll(async () => {
  await db(async (c) => {
    await c.query("begin");
    await c.query(
      `insert into platform.tenants (id, name, slug, country, currency, locale)
       values ($1, $2, $3, 'SG', 'SGD', 'en-SG')`,
      [SHOP.id, SHOP.name, SHOP.slug],
    );
    const place = await c.query<{ id: string }>(
      `insert into platform.locations (tenant_id, name, is_default, timezone)
       values ($1, 'Main', true, 'Asia/Singapore') returning id`,
      [SHOP.id],
    );
    const product = await c.query<{ id: string }>(
      `insert into platform.products (tenant_id, name, type, vehicle_type)
       values ($1, $2, 'vehicle', 'motorbike') returning id`,
      [SHOP.id, BIKE],
    );
    productId = product.rows[0].id;
    for (let n = 1; n <= 12; n++)
      await c.query(
        `insert into platform.units (tenant_id, product_id, location_id, plate)
         values ($1, $2, $3, $4)`,
        [SHOP.id, productId, place.rows[0].id, `HND-${run}-${n}`.toUpperCase()],
      );
    await c.query(
      `insert into platform.product_pricing
         (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period)
       values ($1, $2, 'vehicle', 'SGD', 'per_period', 4000, 'day')`,
      [productId, SHOP.id],
    );
    await c.query("commit");
  });
});

test.afterAll(async () => {
  await db(async (c) => {
    await c.query("begin");
    await c.query("set local lock_timeout = '5s'");
    // Audit rows refuse a delete (append-only); a test's own shop may go.
    await c.query("set local session_replication_role = replica");
    await c.query("delete from platform.audit_events where tenant_id = $1", [SHOP.id]);
    await c.query("set local session_replication_role = origin");
    await c.query("delete from platform.tenants where id = $1", [SHOP.id]);
    const users = (
      await c.query<{ id: string }>(`select id from better_auth."user" where email = $1`, [EMAIL])
    ).rows.map((r) => r.id);
    await c.query(
      `delete from better_auth.verification where identifier like '%' || $1 || '%' or value like '%' || $1 || '%'`,
      [EMAIL],
    );
    await c.query(`delete from better_auth.session where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth.account where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [users]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [users]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [users]);
    await c.query("commit");
  });
});

/** Signed up, verified and signed in once; later tests take the session along. */
async function signIn(page: Page, origin: string) {
  await ownClientAddress(page.context());
  if (cookies.length > 0) {
    await page.context().addCookies(cookies);
    return;
  }
  await page.goto("/login");
  const up = await page.request.post("/auth/api/sign-up/email", {
    headers: { origin },
    data: { email: EMAIL, password: PASSWORD, name: "Hana Staff" },
  });
  expect(up.status()).toBe(200);
  await page.goto((await lastMail(EMAIL)).url);
  await page.goto("/login");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "You're not in a shop yet" })).toBeVisible();
  [{ id: userId }] = await rows<{ id: string }>(
    `select id from better_auth."user" where email = $1`,
    [EMAIL],
  );
  await rows("insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, 'owner')", [
    SHOP.id,
    userId,
  ]);
  cookies = await page.context().cookies();
}

/** Singapore wall time `minutes` from now, on the half hour. */
function wall(minutes: number) {
  const at = new Date(Math.floor((Date.now() + (8 * 60 + minutes) * 60_000) / 1_800_000) * 1_800_000);
  return { date: at.toISOString().slice(0, 10), time: at.toISOString().slice(11, 16) };
}

/** An order for `bikes` motorbikes made on New order; back on its page. */
async function reserve(page: Page, bikes: number, from: number, to: number) {
  await page.goto(`/${SHOP.slug}/new-order`);
  await page.getByRole("button", { name: "Add a new customer" }).click();
  await page.getByLabel("Name", { exact: true }).fill(`Rider ${randomUUID().slice(0, 5)}`);
  await page.getByLabel("Phone", { exact: true }).fill("+65 8123 4567");
  await page.getByRole("button", { name: "Save customer" }).click();
  await expect(page.getByTestId("new-customer")).toBeVisible();
  for (let i = 0; i < bikes; i++) {
    await page.getByLabel("Search to add products").fill(BIKE);
    await page
      .getByRole("list", { name: "Products to add" })
      .getByRole("button", { name: new RegExp(BIKE) })
      .click();
  }
  for (const [label, at] of [
    ["Pickup", wall(from)],
    ["Return", wall(to)],
  ] as const) {
    await page.getByLabel(`${label}: Date`).first().fill(at.date);
    await page.getByLabel(`${label}: Time`).first().selectOption(at.time);
  }
  if (bikes > 1) await page.getByRole("button", { name: "Apply these dates to all" }).click();
  await expect(page.getByTestId("new-total")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Reserve" }).click();
  await expect(page).toHaveURL(new RegExp(`/${SHOP.slug}/orders/[0-9a-f-]{36}$`));
  await expect(page.getByTestId("order-status")).toHaveText("Reserved");
  return page.url().split("/").at(-1)!;
}

/** Each rental's vehicle on the order now, by rental id. */
const vehicles = (orderId: string) =>
  rows<{ rental_id: string; unit_id: string }>(
    `select r.rental_id, b.unit_id from platform.reservations r
       join platform.unit_blocks b on b.reservation_id = r.id
      where r.booking_id = $1 and r.swapped_at is null order by r.rental_id`,
    [orderId],
  );
const inspections = (orderId: string) =>
  rows<{ kind: string; km: number | null; fuel: number | null; reason: string | null }>(
    `select kind, odometer_km::float8 km, fuel_eighths fuel, no_reading_reason reason
       from platform.inspections where order_id = $1 and voided_at is null order by seq`,
    [orderId],
  );
const odometer = async (unitId: string) =>
  (
    await rows<{ km: number }>(
      "select current_odometer_km::float8 km from platform.units where id = $1",
      [unitId],
    )
  )[0].km;

/** Someone else types a reading meanwhile: record_odometer(), as this shop's owner. */
const readMeanwhile = (unitId: string, km: number) =>
  db(async (c) => {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: "authenticated" }),
    ]);
    await c.query("set local role authenticated");
    const { rows: answered } = await c.query<{ a: { ok: boolean } }>(
      "select platform.record_odometer(p_tenant_id => $1, p_unit_id => $2, p_km => $3, p_confirm_lower => true) a",
      [SHOP.id, unitId, km],
    );
    if (!answered[0].a.ok) throw new Error(JSON.stringify(answered[0].a));
    await c.query("commit");
  });

async function openPickup(page: Page) {
  await page.getByTestId("main-action").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByTestId("handover-check")).toHaveAttribute("data-phase", "ready");
  return dialog;
}
const pickUpButton = (dialog: Locator) => dialog.locator('button[type="submit"]');

/** Nothing wider than the screen. */
async function fits(page: Page) {
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(wide).toBeLessThanOrEqual(0);
}
async function shot(page: Page, name: string) {
  if (!SHOTS) return;
  await page.waitForTimeout(300);
  // The dialogs scroll inside: a tall window shows all of one.
  const size = page.viewportSize()!;
  await page.setViewportSize({ width: size.width, height: 2000 });
  await page.screenshot({ path: `${SHOTS}/${name}-${size.width}.png` });
  await page.setViewportSize(size);
}
/** The same screen in both languages and widths. */
async function look(page: Page, name: string) {
  for (const size of [DESKTOP, PHONE]) {
    await page.setViewportSize(size);
    await fits(page);
    await shot(page, name);
  }
}
const setFuel = async (box: Locator, level: number) => {
  await box.getByTestId("fuel").focus();
  await box.getByTestId("fuel").press("Home");
  for (let i = 0; i < level; i++) await box.getByTestId("fuel").press("ArrowRight");
};

test("a phone: Confirm waits for the reading, fuel can be cleared, a lower reading and a busy row keep everything typed, a double tap hands over once; then the return", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize(PHONE);
  await signIn(page, baseURL!);
  const orderId = await reserve(page, 1, 0, 24 * 60);
  const [{ unit_id: unit }] = await vehicles(orderId);
  await readMeanwhile(unit, 12_000);

  const dialog = await openPickup(page);
  await expect(dialog.getByText("Last reading 12,000 km")).toBeVisible();
  await expect(dialog.getByTestId("odometer")).toHaveValue("");
  await expect(pickUpButton(dialog)).toBeDisabled();

  // Fuel: not touched; a tap on Empty is a touch; it can be cleared.
  await expect(dialog.getByTestId("fuel-level")).toHaveText("Not touched yet");
  await dialog.getByTestId("fuel").click({ position: { x: 8, y: 22 } });
  await expect(dialog.getByTestId("fuel-level")).toHaveText("Empty");
  await dialog.getByTestId("fuel-clear").click();
  await expect(dialog.getByTestId("fuel-level")).toHaveText("Not touched yet");
  await setFuel(dialog, 8);
  await expect(dialog.getByTestId("fuel-level")).toHaveText("Full");
  await expect(pickUpButton(dialog)).toBeDisabled();

  // No reading: a reason is needed.
  await dialog.getByTestId("no-reading").check();
  await expect(dialog.getByTestId("odometer")).toHaveCount(0);
  await expect(pickUpButton(dialog)).toBeDisabled();
  await dialog.getByTestId("no-reading-reason").fill("odometer broken");
  await expect(pickUpButton(dialog)).toBeEnabled();
  await dialog.getByTestId("no-reading").uncheck();

  // Lower than the current reading: asked before Confirm.
  await dialog.getByTestId("odometer").fill("11900");
  await expect(dialog.getByTestId("lower-reading")).toContainText(
    "Are you sure? This is lower than the current reading (12,000 km).",
  );
  await expect(pickUpButton(dialog)).toBeDisabled();
  await dialog.getByTestId("odometer").fill("12050");
  await expect(dialog.getByTestId("lower-reading")).toHaveCount(0);

  // The reading moved while the dialog was open: nothing written, asked.
  await readMeanwhile(unit, 12_100);
  await pickUpButton(dialog).click();
  await expect(dialog.getByTestId("lower-reading")).toContainText("(12,100 km)");
  await expect(dialog.getByTestId("odometer")).toHaveValue("12050");
  await expect(dialog.getByTestId("fuel-level")).toHaveText("Full");
  expect(await inspections(orderId)).toEqual([]);
  await dialog.getByTestId("lower-reading").getByRole("checkbox").check();

  // The vehicle's row is held by someone: try again, everything typed kept.
  await db(async (c) => {
    await c.query("begin");
    await c.query("select 1 from platform.units where id = $1 for update", [unit]);
    await pickUpButton(dialog).click();
    await expect(dialog.getByTestId("refusal")).toHaveAttribute("data-reason", "try_again");
    await c.query("rollback");
  });
  await expect(dialog.getByTestId("odometer")).toHaveValue("12050");
  await expect(dialog.getByTestId("fuel-level")).toHaveText("Full");
  await expect(dialog.getByTestId("lower-reading").getByRole("checkbox")).toBeChecked();
  await expect(pickUpButton(dialog)).toBeEnabled();

  // Two taps in one go: one request.
  let sent = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && (r.postData() ?? "").includes('"confirmLower":true')) sent++;
  });
  await pickUpButton(dialog).evaluate((b: HTMLButtonElement) => {
    b.click();
    b.click();
  });
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
  expect(sent).toBe(1);
  expect(await inspections(orderId)).toEqual([{ kind: "out", km: 12_050, fuel: 8, reason: null }]);
  expect(await odometer(unit)).toBe(12_050);

  const block = page.getByTestId("handover-block");
  await expect(block).toContainText("12,050 km");
  await expect(block).toContainText("Fuel Full");
  await expect(block).toContainText("Hana Staff");
  await expect(block).not.toContainText("Driven");

  // Return early and Swap are not asked yet: no sign of a check there.
  for (const name of ["Return early", "Swap vehicle"]) {
    await page.getByRole("button", { name, exact: true }).first().click();
    const other = page.getByRole("dialog");
    await expect(other).toBeVisible();
    await expect(other.getByTestId("handover-check")).toHaveCount(0);
    await expect(other).not.toContainText(/odometer|fuel|check-in/i);
    await other.getByRole("button", { name: "Back" }).click();
    await expect(other).toBeHidden();
  }

  await page.getByTestId("main-action").click();
  const back = page.getByRole("dialog");
  await expect(back.getByTestId("handover-check")).toHaveAttribute("data-phase", "ready");
  await expect(back.getByTestId("late-preview")).toContainText("On time");
  await expect(back.getByTestId("return-confirm")).toBeDisabled();
  await back.getByTestId("odometer").fill("12400");
  await setFuel(back, 6);
  await expect(back.getByTestId("comparison")).toContainText(/Driven\s*350 km/);
  await expect(back.getByTestId("comparison")).toContainText("2/8 lower");
  await back.getByTestId("return-confirm").click();
  await expect(page.getByTestId("order-status")).toHaveText("Returned");
  await expect(block.getByTestId("driven")).toContainText("350 km");
  await expect(block).toContainText("Fuel 6/8");
  await fits(page);
});

test("a reserved rental's Change vehicle shows no check fields", async ({ page, baseURL }) => {
  await signIn(page, baseURL!);
  await reserve(page, 1, 0, 24 * 60);
  await page.getByRole("button", { name: /^(Change|Assign) / }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("handover-check")).toHaveCount(0);
  await expect(dialog).not.toContainText(/odometer|fuel|check-out/i);
});

test("a late return: lower, confirmed at the same time and charge; a changed price is shown before it can be confirmed", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(150_000);
  await signIn(page, baseURL!);
  const orderId = await reserve(page, 1, -(2 * 24 * 60 + 180), -180);
  const [{ unit_id: unit }] = await vehicles(orderId);
  const pickup = await openPickup(page);
  await pickup.getByTestId("odometer").fill("500");
  await pickUpButton(pickup).click();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");

  await page.getByTestId("main-action").click();
  const dialog = page.getByRole("dialog");
  const late = dialog.getByTestId("late-preview");
  await expect(late).toContainText(/Late: the grace ran out/);
  await expect(late).toContainText("40.00");
  const P = (await late.getAttribute("data-priced-at"))!;
  await dialog.getByTestId("odometer").fill("600");
  await readMeanwhile(unit, 700);
  await dialog.getByTestId("return-confirm").click();
  await expect(dialog.getByTestId("lower-reading")).toContainText("(700 km)");
  await expect(late).toHaveAttribute("data-priced-at", P);
  await expect(late).toContainText("40.00");
  await dialog.getByTestId("lower-reading").getByRole("checkbox").check();

  // The price goes up before the yes is sent: the new figure is shown and
  // nothing is written until staff confirm that one.
  await rows("update platform.product_pricing set price_amount = 5000 where product_id = $1", [
    productId,
  ]);
  await dialog.getByTestId("return-confirm").click();
  await expect(dialog.getByTestId("refusal")).toHaveAttribute("data-reason", "total_changed");
  await expect(late).toContainText("50.00");
  expect((await inspections(orderId)).map((i) => i.kind)).toEqual(["out"]);
  await expect(dialog.getByTestId("odometer")).toHaveValue("600");
  const shown = (await late.getAttribute("data-priced-at"))!;
  await dialog.getByTestId("return-confirm").click();
  await expect(page.getByTestId("order-status")).toHaveText("Returned");
  expect(
    await rows(
      `select total::int total, (select returned_at from platform.rentals where order_id = $1) at
         from platform.order_charges where order_id = $1 and kind = 'late_return' and status <> 'void'`,
      [orderId],
    ),
  ).toEqual([{ total: 5000, at: new Date(shown) }]);
  await rows("update platform.product_pricing set price_amount = 4000 where product_id = $1", [
    productId,
  ]);
});

test("the shop's unit changes under the open dialog: said, the box empty in the new unit, never converted", async ({
  page,
  baseURL,
}) => {
  await signIn(page, baseURL!);
  const orderId = await reserve(page, 1, 0, 24 * 60);
  const dialog = await openPickup(page);
  await dialog.getByTestId("odometer").fill("1000");
  await setFuel(dialog, 4);
  await rows("update platform.tenants set distance_unit = 'mi' where id = $1", [SHOP.id]);
  await pickUpButton(dialog).click();
  await expect(dialog.getByTestId("unit-changed")).toContainText("changed from km to mi");
  await expect(dialog.getByLabel("Odometer (mi)")).toHaveValue("");
  await expect(dialog.getByTestId("fuel-level")).toHaveText("4/8");
  await expect(pickUpButton(dialog)).toBeDisabled();
  await dialog.getByTestId("odometer").fill("1000");
  await pickUpButton(dialog).click();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
  expect(await inspections(orderId)).toMatchObject([{ km: 1609.3, fuel: 4 }]);
  await rows("update platform.tenants set distance_unit = 'km' where id = $1", [SHOP.id]);
});

test("one vehicle and three, 375 and 1280, English and Thai: every screen fits, and three vehicles' lower readings are asked one after the other", async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(240_000);
  await signIn(page, baseURL!);
  const speak = async (locale: "en" | "th") => {
    await context.addCookies([{ name: "mw_locale", value: locale, url: baseURL! }]);
    await page.reload();
  };
  for (const count of [1, 3]) {
    await speak("en");
    await page.setViewportSize(DESKTOP);
    const orderId = await reserve(page, count, 0, 24 * 60);
    const units = await vehicles(orderId);
    expect(units).toHaveLength(count);
    for (const { unit_id } of units) await readMeanwhile(unit_id, 5_000);

    const fill = async (dialog: Locator) => {
      const each = dialog.getByTestId(/^handover-check-/);
      await expect(each).toHaveCount(count);
      for (let i = 0; i < count; i++) {
        const box = each.nth(i);
        if (i === 1) {
          await box.getByTestId("no-reading").check();
          await box.getByTestId("no-reading-reason").fill("odometer broken");
        } else await box.getByTestId("odometer").fill(i === 0 ? "4900" : "5100");
        if (i !== 2) await setFuel(box, 6);
      }
    };
    for (const locale of ["th", "en"] as const) {
      await speak(locale);
      await page.setViewportSize(DESKTOP);
      const dialog = await openPickup(page);
      await look(page, `pickup-empty-${count}-${locale}`);
      await fill(dialog);
      await expect(dialog.getByTestId("lower-reading")).toHaveCount(1);
      await look(page, `pickup-filled-${count}-${locale}`);
    }

    const dialog = page.getByRole("dialog");
    await dialog.getByTestId("lower-reading").getByRole("checkbox").check();
    if (count === 3) {
      // Two vehicles were read meanwhile: the database names one at a time.
      const each = dialog.getByTestId(/^handover-check-/);
      await each.nth(1).getByTestId("no-reading").uncheck();
      await each.nth(1).getByTestId("odometer").fill("5200");
      const ids = await each.evaluateAll((all) =>
        all.map((e) => e.getAttribute("data-testid")!.replace("handover-check-", "")),
      );
      const unitOf = new Map(units.map((u) => [u.rental_id, u.unit_id]));
      await readMeanwhile(unitOf.get(ids[1])!, 5_300);
      await readMeanwhile(unitOf.get(ids[2])!, 5_300);
      for (const asked of [2, 3]) {
        await pickUpButton(dialog).click();
        await expect(dialog.getByTestId("lower-reading")).toHaveCount(asked);
        expect(await inspections(orderId)).toEqual([]);
        const open = dialog.getByTestId("lower-reading").getByRole("checkbox", { checked: false });
        await expect(open).toHaveCount(1);
        await open.check();
      }
    }
    await pickUpButton(dialog).click();
    await expect(page.getByTestId("order-status")).toHaveText("Picked up");
    expect(await inspections(orderId)).toHaveLength(count);
    if (count === 1) {
      for (const locale of ["th", "en"] as const) {
        await speak(locale);
        await page.setViewportSize(DESKTOP);
        await page.getByTestId("main-action").click();
        const back = page.getByRole("dialog");
        await expect(back.getByTestId("handover-check")).toHaveAttribute("data-phase", "ready");
        await back.getByTestId("odometer").fill("5250.5");
        await setFuel(back, 3);
        await look(page, `return-${count}-${locale}`);
      }
      await page.getByRole("dialog").getByTestId("return-confirm").click();
      await expect(page.getByTestId("order-status")).toHaveText("Returned");
    } else {
      // One of the three back with no reading.
      await page.getByRole("button", { name: "Return", exact: true }).first().click();
      const back = page.getByRole("dialog");
      await back.getByTestId("no-reading").check();
      await back.getByTestId("no-reading-reason").fill("odometer broken");
      await expect(back.getByTestId("comparison")).toContainText("No check-in reading");
      await back.getByTestId("return-confirm").click();
      await expect(back).toBeHidden();
      await expect(page.getByTestId("driven")).toContainText("Can't be worked out");
    }
    for (const locale of ["th", "en"] as const) {
      await speak(locale);
      await expect(page.getByTestId("handover-block")).toHaveCount(count);
      await look(page, `order-page-${count}-${locale}`);
    }
  }
});
