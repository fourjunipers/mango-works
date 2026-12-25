// Check-out PR 2: what staff enter about a vehicle's odometer and fuel when
// it is handed over and when it comes back, in a browser against the built
// app on the new stack: the pickup and Return dialogs and the order page's
// Check-out / Check-in block (check-out PR 3: Swap, Return early, Correct
// reading, and the calendar's late refusals too), on a phone (375) and a desktop (1280), in
// English and in Thai, with one vehicle and with three.
//
// What another member does while a dialog is open (a new reading, a busy
// row, the shop's unit, a price) is done here through the database, as the
// stack's owner. The shop is made here and taken away after.
import { randomInt, randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Locator, type Page, type Request, type Route } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { address, ownClientAddress } from "./steps";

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
    for (let n = 1; n <= 45; n++)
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

/** Signed in once; later tests take the session along. */
async function signIn(page: Page) {
  await ownClientAddress(page.context());
  if (cookies.length > 0) {
    await page.context().addCookies(cookies);
    return;
  }
  await page.goto("/login");
  await addPasswordUser({ email: EMAIL, password: PASSWORD, name: "Hana Staff" });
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
  // A phone of its own: a saved one would ask which customer is meant.
  const phone = `+65 81${String(randomInt(1_000_000)).padStart(6, "0")}`;
  await page.getByLabel("Phone", { exact: true }).fill(phone);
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

/** Nothing wider than the screen, nor than the open dialog, which cuts off or scrolls what is. */
async function fits(page: Page) {
  const wide = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth - window.innerWidth,
    dialog: Math.max(
      0,
      ...[...document.querySelectorAll("dialog[open]")].flatMap((d) => [
        d.scrollWidth - d.clientWidth,
        d.getBoundingClientRect().right - window.innerWidth,
      ]),
    ),
  }));
  expect(wide.page).toBeLessThanOrEqual(0);
  expect(wide.dialog).toBeLessThanOrEqual(0);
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
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize(PHONE);
  await signIn(page);
  const orderId = await reserve(page, 1, 0, 24 * 60);
  const [{ unit_id: unit }] = await vehicles(orderId);
  await readMeanwhile(unit, 12_000);

  const dialog = await openPickup(page);
  await expect(dialog.getByText("Last reading 12,000 km")).toBeVisible();
  await expect(dialog.getByTestId("odometer")).toHaveValue("");
  await expect(pickUpButton(dialog)).toBeDisabled();

  // Fuel: not touched; a press let go over it is no touch; a tap on Empty is;
  // it can be cleared.
  await dialog.getByText("Check-out", { exact: true }).hover();
  await page.mouse.down();
  await dialog.getByTestId("fuel").hover();
  await page.mouse.up();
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
    "Are you sure? 11,900 km is lower than the current reading (12,000 km).",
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

test("a reserved rental's Change vehicle shows no check fields", async ({ page }) => {
  await signIn(page);
  await reserve(page, 1, 0, 24 * 60);
  await page.getByRole("button", { name: /^(Change|Assign) / }).first().click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expect(dialog.getByTestId("handover-check")).toHaveCount(0);
  await expect(dialog).not.toContainText(/odometer|fuel|check-out/i);
});

test("a late return: a changed price is shown before it can be confirmed; a lower reading is confirmed at the same time and charge", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await signIn(page);
  const orderId = await reserve(page, 1, -(2 * 24 * 60 + 180), -180);
  const [{ unit_id: unit }] = await vehicles(orderId);
  await readMeanwhile(unit, 500);
  const pickup = await openPickup(page);
  await pickup.getByTestId("odometer").fill("500");
  await pickUpButton(pickup).click();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");

  await page.getByTestId("main-action").click();
  const dialog = page.getByRole("dialog");
  const late = dialog.getByTestId("late-preview");
  await expect(late).toContainText(/Late: the grace ran out/);
  await expect(late).toContainText("40.00");
  await dialog.getByTestId("odometer").fill("600");
  await setFuel(dialog, 2);

  // Someone else reads 700 km, and the price goes up. "Now" is priced 30
  // seconds back, and a return dated before the vehicle's latest reading
  // asks nothing: so the new price must be worked out after that reading.
  await readMeanwhile(unit, 700);
  await rows("update platform.product_pricing set price_amount = 5000 where product_id = $1", [
    productId,
  ]);
  await page.waitForTimeout(31_000);

  // The new figure is shown, and nothing is written until staff confirm it.
  await dialog.getByTestId("return-confirm").click();
  await expect(dialog.getByTestId("refusal")).toHaveAttribute("data-reason", "total_changed");
  await expect(late).toContainText("50.00");
  await expect(dialog.getByTestId("odometer")).toHaveValue("600");
  await expect(dialog.getByTestId("return-confirm")).toBeEnabled();
  const shown = (await late.getAttribute("data-priced-at"))!;

  // Confirmed: the database asks about the reading, and writes nothing.
  await dialog.getByTestId("return-confirm").click();
  await expect(dialog.getByTestId("lower-reading")).toContainText("(700 km)");
  await expect(dialog.getByTestId("refusal")).toHaveCount(0);
  await expect(dialog.getByTestId("return-confirm")).toBeDisabled();
  expect((await inspections(orderId)).map((i) => i.kind)).toEqual(["out"]);
  await expect(dialog.getByTestId("fuel-level")).toHaveText("2/8");

  // Yes: the same time and the same charge as shown before the question.
  await expect(late).toHaveAttribute("data-priced-at", shown);
  await expect(late).toContainText("50.00");
  await dialog.getByTestId("lower-reading").getByRole("checkbox").check();
  await dialog.getByTestId("return-confirm").click();
  await expect(page.getByTestId("order-status")).toHaveText("Returned");
  expect(
    await rows(
      `select total::int total, (select returned_at from platform.rentals where order_id = $1) at
         from platform.order_charges where order_id = $1 and kind = 'late_return' and status <> 'void'`,
      [orderId],
    ),
  ).toEqual([{ total: 5000, at: new Date(shown) }]);
  expect(await odometer(unit)).toBe(600);
  await rows("update platform.product_pricing set price_amount = 4000 where product_id = $1", [
    productId,
  ]);
});

test("the shop's unit changes under the open dialog: said, the box empty in the new unit, never converted", async ({
  page,
}) => {
  await signIn(page);
  const orderId = await reserve(page, 1, 0, 24 * 60);
  await readMeanwhile((await vehicles(orderId))[0].unit_id, 900);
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

test("one vehicle and three, 375 and 1280, English and Thai: every screen fits; three vehicles are handed over one after the other, each with its own answer", async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(240_000);
  await signIn(page);
  const speak = async (locale: "en" | "th") => {
    await context.addCookies([{ name: "mw_locale", value: locale, url: baseURL! }]);
    await page.reload();
    await page.setViewportSize(DESKTOP);
  };
  for (const count of [1, 3]) {
    await speak("en");
    const orderId = await reserve(page, count, 0, 24 * 60);
    const units = await vehicles(orderId);
    expect(units).toHaveLength(count);
    for (const { unit_id } of units) await readMeanwhile(unit_id, 5_000);

    for (const locale of ["th", "en"] as const) {
      await speak(locale);
      const dialog = await openPickup(page);
      // The page hands over one vehicle at a time: its fields, no other's.
      await expect(dialog.getByTestId("odometer")).toHaveCount(1);
      await look(page, `pickup-empty-${count}-${locale}`);
      await dialog.getByTestId("odometer").fill("4900");
      await setFuel(dialog, 6);
      await expect(dialog.getByTestId("lower-reading")).toBeVisible();
      await look(page, `pickup-filled-${count}-${locale}`);
    }
    // The first: a lower reading. The second: none. The third: fuel not touched.
    for (let i = 0; i < count; i++) {
      const dialog = i === 0 ? page.getByRole("dialog") : await openPickup(page);
      if (i === 0) await dialog.getByTestId("lower-reading").getByRole("checkbox").check();
      if (i === 1) {
        await dialog.getByTestId("no-reading").check();
        await dialog.getByTestId("no-reading-reason").fill("odometer broken");
      }
      if (i === 2) await dialog.getByTestId("odometer").fill("5100");
      await pickUpButton(dialog).click();
      await expect(dialog).toBeHidden();
      await expect(page.getByTestId("handover-block")).toHaveCount(i + 1);
    }
    await expect(page.getByTestId("order-status")).toHaveText("Picked up");
    expect(await inspections(orderId)).toEqual(
      [
        { kind: "out", km: 4_900, fuel: 6, reason: null },
        { kind: "out", km: null, fuel: null, reason: "odometer broken" },
        { kind: "out", km: 5_100, fuel: null, reason: null },
      ].slice(0, count),
    );

    for (const locale of ["th", "en"] as const) {
      await speak(locale);
      await page.getByTestId("main-action").click();
      const back = page.getByRole("dialog");
      await expect(back.getByTestId("handover-check")).toHaveAttribute("data-phase", "ready");
      await back.getByTestId("odometer").fill("5250.5");
      await setFuel(back, 3);
      await look(page, `return-${count}-${locale}`);
    }
    const back = page.getByRole("dialog");
    if (count === 3) {
      await back.getByTestId("no-reading").check();
      await back.getByTestId("no-reading-reason").fill("odometer broken");
      await expect(back.getByTestId("comparison")).toContainText("No check-in reading");
    }
    await back.getByTestId("return-confirm").click();
    await expect(back).toBeHidden();
    await expect(page.getByTestId("driven")).toContainText(
      count === 1 ? "350.5 km" : "Can't be worked out",
    );
    for (const locale of ["th", "en"] as const) {
      await speak(locale);
      await expect(page.getByTestId("handover-block")).toHaveCount(count);
      await look(page, `order-page-${count}-${locale}`);
    }
  }
});

/** The pickup's and the return's own Confirm, among the page's requests. */
const isConfirm = (r: Request) =>
  r.method() === "POST" && (r.postData() ?? "").includes('"confirmLower"');
/** What becomes of each Confirm the page sends, one after the other; then all go through. */
async function onConfirms(page: Page, ...each: ((route: Route) => Promise<void>)[]) {
  await page.route("**/orders/**", async (route) => {
    const next = isConfirm(route.request()) ? each.shift() : undefined;
    if (next) await next(route);
    else await route.fallback();
  });
}
/** The connection drops before the shop's system hears of it. */
const neverSent = (route: Route) => route.abort("failed");
/** The shop's system does it, and the answer is lost on the way. */
const answerLost = async (route: Route) => {
  await route.fetch();
  await route.abort("failed");
};
/** On its way until `go()`, then `then`. */
function onItsWay(then: (route: Route) => Promise<void> = (r) => r.continue()) {
  let go = () => {};
  const wait = new Promise<void>((done) => (go = done));
  return {
    go: () => go(),
    handle: async (route: Route) => {
      await wait;
      await then(route);
    },
  };
}
const close = async (page: Page) => {
  await page.getByRole("dialog").getByRole("button", { name: "Close" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();
};
/** A deposit of 30.00 asked on every new order; null: none. */
const depositAsked = (amount: number | null) =>
  rows(
    `insert into platform.pricing_settings (tenant_id, currency, deposit_mode, deposit_amount)
     values ($1, 'SGD', $2, $3)
     on conflict (tenant_id) do update
       set deposit_mode = excluded.deposit_mode, deposit_amount = excluded.deposit_amount`,
    [SHOP.id, amount === null ? "none" : "fixed_per_order", amount],
  );
const depositsTaken = async (orderId: string) =>
  (
    await rows<{ amount: number }>(
      "select amount::int amount from platform.payments where order_id = $1 and kind = 'deposit_in'",
      [orderId],
    )
  ).map((p) => p.amount);
const NOT_RECORDED = /The deposit is NOT recorded/;

test("fuel: the word is no touch, Clear leaves the focus on the slider, and a finger that scrolls the page sets nothing", async ({
  browser,
  page: signedIn,
  baseURL,
}) => {
  await signIn(signedIn);
  const context = await browser.newContext({
    baseURL,
    hasTouch: true,
    isMobile: true,
    viewport: { width: 375, height: 560 },
  });
  await context.addCookies(cookies);
  const page = await context.newPage();
  await ownClientAddress(context);
  const orderId = await reserve(page, 1, 0, 24 * 60);
  const [{ unit_id: unit }] = await vehicles(orderId);
  await readMeanwhile(unit, 3_000);
  const cdp = await context.newCDPSession(page);
  const finger = async (from: { x: number; y: number }, to: { x: number; y: number }) => {
    const at = (x: number, y: number) => ({ touchPoints: [{ x, y }] });
    await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", ...at(from.x, from.y) });
    for (let i = 1; i <= 12; i++) {
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchMove",
        ...at(from.x + ((to.x - from.x) * i) / 12, from.y + ((to.y - from.y) * i) / 12),
      });
      await page.waitForTimeout(16);
    }
    await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
    await page.waitForTimeout(400);
  };

  const check = async (dialog: Locator) => {
    const level = dialog.getByTestId("fuel-level");
    const slider = dialog.getByTestId("fuel");
    await dialog.getByText("Fuel", { exact: true }).first().tap();
    await expect(level).toHaveText("Not touched yet");

    // From the middle of the slider, up: the dialog scrolls, no level is set.
    await slider.evaluate((el) => el.scrollIntoView({ block: "end" }));
    await page.waitForTimeout(200);
    const box = (await slider.boundingBox())!;
    const middle = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    const before = await dialog.evaluate((d) => d.scrollTop);
    await finger(middle, { x: middle.x + 6, y: middle.y - 180 });
    expect(await dialog.evaluate((d) => d.scrollTop)).toBeGreaterThan(before + 60);
    await expect(level).toHaveText("Not touched yet");

    // On the slider itself: a slide and a tap both count, Empty too.
    await slider.evaluate((el) => el.scrollIntoView({ block: "center" }));
    const now = (await slider.boundingBox())!;
    const y = now.y + now.height / 2;
    await finger({ x: now.x + 8, y }, { x: now.x + now.width - 8, y });
    await expect(level).toHaveText("Full");
    await dialog.getByTestId("fuel-clear").tap();
    await expect(level).toHaveText("Not touched yet");
    await expect(slider).toBeFocused();
    await slider.tap({ position: { x: 8, y: 22 } });
    await expect(level).toHaveText("Empty");
    await dialog.getByTestId("fuel-clear").tap();
  };

  const dialog = await openPickup(page);
  await check(dialog);
  await dialog.getByTestId("odometer").fill("3000");
  await pickUpButton(dialog).tap();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
  expect(await inspections(orderId)).toMatchObject([{ fuel: null }]);
  await page.getByTestId("main-action").tap();
  await expect(dialog.getByTestId("handover-check")).toHaveAttribute("data-phase", "ready");
  await check(dialog);
  await context.close();
});

test("a pickup with no answer: the dialog stays with everything typed and says the deposit is not recorded; the next press records it once", async ({
  page,
}) => {
  await signIn(page);
  await depositAsked(3_000);
  const orderId = await reserve(page, 1, 0, 24 * 60);
  const [{ unit_id: unit }] = await vehicles(orderId);
  await readMeanwhile(unit, 2_000);
  await onConfirms(page, neverSent);
  const dialog = await openPickup(page);
  await dialog.getByTestId("odometer").fill("2010");
  await setFuel(dialog, 5);
  await dialog.getByLabel("Amount").fill("25");
  await expect(dialog).not.toContainText(NOT_RECORDED);
  await pickUpButton(dialog).click();
  await expect(dialog.getByTestId("refusal")).toHaveAttribute("data-reason", "no_answer");
  await expect(dialog).toContainText(NOT_RECORDED);
  await expect(dialog.getByTestId("odometer")).toHaveValue("2010");
  await expect(dialog.getByTestId("fuel-level")).toHaveText("5/8");
  await expect(dialog.getByLabel("Amount")).toHaveValue("25");
  expect(await depositsTaken(orderId)).toEqual([]);
  await fits(page);

  await pickUpButton(dialog).click();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
  await expect.poll(() => depositsTaken(orderId)).toEqual([2_500]);
  expect(await inspections(orderId)).toMatchObject([{ km: 2_010, fuel: 5 }]);
});

test("the vehicle went out and the answer was lost: the second press is refused in the dialog, and the deposit is still not recorded, never sent by itself", async ({
  page,
}) => {
  await signIn(page);
  await depositAsked(3_000);
  const orderId = await reserve(page, 1, 0, 24 * 60);
  const [{ unit_id: unit }] = await vehicles(orderId);
  await readMeanwhile(unit, 2_000);
  await onConfirms(page, answerLost);
  const dialog = await openPickup(page);
  await dialog.getByTestId("odometer").fill("2020");
  await pickUpButton(dialog).click();
  await expect(dialog.getByTestId("refusal")).toHaveAttribute("data-reason", "no_answer");
  // The page behind may stay as it was until the next answer. What was typed is still there.
  await expect(dialog.getByTestId("odometer")).toHaveValue("2020");
  await expect(dialog.getByLabel("Amount")).toHaveValue(/^30/);
  await expect(dialog).not.toContainText("No deposit is asked for");
  await look(page, "pickup-lost");
  await pickUpButton(dialog).click();
  await expect(dialog.getByTestId("refusal")).toHaveAttribute("data-reason", "nothing_to_pick_up");
  await expect(dialog).toContainText(NOT_RECORDED);
  // An answer came: the page has been read again.
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
  await page.waitForTimeout(1_000);
  expect(await depositsTaken(orderId)).toEqual([]);
  expect(await inspections(orderId)).toHaveLength(1);
  await depositAsked(null);
});

test("the vehicle went out, the answer was lost and the sheet closed: the page says it is out", async ({
  page,
}) => {
  await signIn(page);
  await depositAsked(null);
  const orderId = await reserve(page, 1, 0, 24 * 60);
  const [{ unit_id: unit }] = await vehicles(orderId);
  await readMeanwhile(unit, 2_000);
  await onConfirms(page, answerLost);
  const dialog = await openPickup(page);
  await dialog.getByTestId("odometer").fill("2020");
  await pickUpButton(dialog).click();
  await expect(dialog.getByTestId("refusal")).toHaveAttribute("data-reason", "no_answer");
  await dialog.getByRole("button", { name: "Back" }).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
  expect(await inspections(orderId)).toHaveLength(1);
});

test("a deposit given back in part, the answer lost and the sheet opened again before the page was read: what is still held comes in by itself", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await depositAsked(3_000);
  const orderId = await reserve(page, 1, 0, 24 * 60);
  await depositAsked(null);
  await meanwhile("record_deposit", { order_id: orderId, kind: "deposit_in", amount: 3_000 });
  await page.reload();
  const dialog = page.getByRole("dialog");
  const settle = page.getByRole("button", { name: "Give back or keep" });
  const amount = dialog.getByLabel("Amount");
  let lost = false;
  let go = () => {};
  let slow: Promise<void> | null = null;
  await page.route("**/orders/**", async (route) => {
    const request = route.request();
    if (request.method() !== "POST") {
      await slow;
      return route.fallback();
    }
    if (lost || !request.postData()?.includes('"idempotencyKey"')) return route.fallback();
    lost = true;
    await answerLost(route);
  });
  await settle.click();
  await amount.fill("10");
  await dialog.getByRole("button", { name: "Give back", exact: true }).click();
  await expect(dialog.getByTestId("lost-answer")).toBeVisible();
  slow = new Promise<void>((done) => (go = done));
  await dialog.getByRole("button", { name: "Back" }).click();
  await settle.click();
  await dialog.getByTestId("lost-new").click();
  await expect(amount).toHaveValue("30.00");
  go();
  await expect(amount).toHaveValue("20.00");
});

test("picked up, and the deposit's answer lost: its own dialog opens with the same amount, and sent again it is there once", async ({
  page,
}) => {
  await signIn(page);
  await depositAsked(3_000);
  const orderId = await reserve(page, 1, 0, 24 * 60);
  await depositAsked(null);
  const [{ unit_id: unit }] = await vehicles(orderId);
  await readMeanwhile(unit, 2_000);
  const sent: string[] = [];
  await page.route("**/orders/**", async (route) => {
    const body = route.request().postData() ?? "";
    if (route.request().method() !== "POST" || !body.includes('"idempotencyKey"'))
      return route.fallback();
    sent.push(body);
    await (sent.length === 1 ? answerLost(route) : route.continue());
  });
  const dialog = await openPickup(page);
  await dialog.getByTestId("odometer").fill("2010");
  await dialog.getByLabel("Amount").fill("25");
  await pickUpButton(dialog).click();
  await expect(dialog.getByTestId("lost-answer")).toContainText("Pressing again never saves it twice.");
  await expect(dialog.getByRole("heading", { name: "Take deposit" })).toBeVisible();
  await expect(dialog.locator("input, select, textarea")).toHaveCount(0);
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
  expect(await depositsTaken(orderId)).toEqual([2_500]);
  await fits(page);
  await dialog.getByRole("button", { name: "Send it again" }).click();
  await expect(dialog).toBeHidden();
  expect(sent).toHaveLength(2);
  expect(sent[1]).toBe(sent[0]);
  expect(await depositsTaken(orderId)).toEqual([2_500]);
});

test("closed while it was sending: a refusal and a lost answer show at the top of the page, for a pickup and for a return", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await depositAsked(3_000);
  const orderId = await reserve(page, 1, 0, 24 * 60);
  await depositAsked(null);
  const [{ unit_id: unit }] = await vehicles(orderId);
  await readMeanwhile(unit, 2_000);
  const refusal = page.getByTestId("refusal");
  const busy = onItsWay();
  const lost = onItsWay(neverSent);
  const lostBack = onItsWay(neverSent);
  const busyBack = onItsWay();
  const pass = (route: Route) => route.continue();
  await onConfirms(page, busy.handle, lost.handle, pass, busyBack.handle, lostBack.handle);

  /** Lets it go while someone else holds the vehicle's row: try_again. */
  const whileBusy = (go: () => void) =>
    db(async (c) => {
      await c.query("begin");
      await c.query("select 1 from platform.units where id = $1 for update", [unit]);
      go();
      await expect(refusal).toHaveAttribute("data-reason", "try_again");
      await c.query("rollback");
    });
  const press = async () => {
    const dialog = await openPickup(page);
    await dialog.getByTestId("odometer").fill("2030");
    await pickUpButton(dialog).click();
    return dialog;
  };
  await press();
  await close(page);
  await whileBusy(busy.go);
  await expect(refusal).toBeVisible();
  await expect(page.getByText(NOT_RECORDED)).toHaveCount(0);

  await press();
  await close(page);
  lost.go();
  await expect(refusal).toHaveAttribute("data-reason", "no_answer");
  await expect(refusal).toBeVisible();
  await expect(page.getByText(NOT_RECORDED)).toBeVisible();

  const dialog = await press();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
  await expect(refusal).toHaveCount(0);

  const back = async () => {
    await page.getByTestId("main-action").click();
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByTestId("handover-check")).toHaveAttribute("data-phase", "ready");
    await sheet.getByTestId("odometer").fill("2040");
    await sheet.getByTestId("return-confirm").click();
    await close(page);
  };
  await back();
  await whileBusy(busyBack.go);
  await expect(refusal).toBeVisible();
  await back();
  lostBack.go();
  await expect(refusal).toHaveAttribute("data-reason", "no_answer");
  await expect(refusal).toBeVisible();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
});

test("Cancel rental waits while a pickup is on its way, and closes only when it was sent", async ({
  page,
}) => {
  await signIn(page);
  const orderId = await reserve(page, 2, 0, 24 * 60);
  for (const { unit_id } of await vehicles(orderId)) await readMeanwhile(unit_id, 2_000);
  const slow = onItsWay();
  await onConfirms(page, slow.handle);
  const dialog = await openPickup(page);
  await dialog.getByTestId("odometer").fill("2050");
  await pickUpButton(dialog).click();
  await close(page);

  await page.getByRole("button", { name: "Cancel rental", exact: true }).last().click();
  const cancel = dialog.getByTestId("cancel-rental-confirm");
  // Its figures are asked for once the pickup is answered.
  await expect(dialog.getByRole("status")).toHaveText("Working out the new total…");
  await expect(cancel).toBeDisabled();
  // A press all the same: nothing is sent, and the dialog says so by staying.
  await cancel.evaluate((b: HTMLButtonElement) => b.click());
  await expect(dialog).toBeVisible();
  slow.go();
  await expect(cancel).toBeEnabled();
  await cancel.click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(async () =>
      (
        await rows<{ status: string }>(
          "select status from platform.rentals where order_id = $1 order by status",
          [orderId],
        )
      ).map((r) => r.status),
    )
    .toContain("canceled");
});

test("a late return asked about its reading first, then the charge changes: the new figure is shown and confirmed by staff, the yes kept", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await signIn(page);
  const orderId = await reserve(page, 1, -(2 * 24 * 60 + 180), -180);
  const [{ unit_id: unit }] = await vehicles(orderId);
  await readMeanwhile(unit, 500);
  const pickup = await openPickup(page);
  await pickup.getByTestId("odometer").fill("500");
  await pickUpButton(pickup).click();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
  await readMeanwhile(unit, 510);
  // "Now" is priced 30 seconds back: after that reading, so it is asked about.
  await page.waitForTimeout(31_000);

  await page.getByTestId("main-action").click();
  const dialog = page.getByRole("dialog");
  const late = dialog.getByTestId("late-preview");
  await expect(late).toContainText("40.00");
  await dialog.getByTestId("odometer").fill("505");
  await expect(dialog.getByTestId("lower-reading")).toContainText("(510 km)");
  await dialog.getByTestId("lower-reading").getByRole("checkbox").check();
  await rows("update platform.product_pricing set price_amount = 5000 where product_id = $1", [
    productId,
  ]);
  await dialog.getByTestId("return-confirm").click();
  await expect(dialog.getByTestId("refusal")).toHaveAttribute("data-reason", "total_changed");
  await expect(late).toContainText("50.00");
  expect((await inspections(orderId)).map((i) => i.kind)).toEqual(["out"]);
  await expect(dialog.getByTestId("odometer")).toHaveValue("505");
  await expect(dialog.getByTestId("lower-reading").getByRole("checkbox")).toBeChecked();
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
  expect(await odometer(unit)).toBe(505);
  await rows("update platform.product_pricing set price_amount = 4000 where product_id = $1", [
    productId,
  ]);
});

/** The page's own top: what a closed dialog's answer left there. */
const READING_WORDS =
  "Nothing was saved: an odometer reading needs a look. Open the dialog again and check it.";
const takePayment = async (page: Page) => {
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Take payment" }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByRole("heading", { name: "Take payment" })).toBeVisible();
  return dialog;
};

test("fuel: where a tap doesn't move the handle, it takes the stop under the finger, Empty only at its end", async ({
  page,
}) => {
  await signIn(page);
  await reserve(page, 1, 0, 24 * 60);
  const dialog = await openPickup(page);
  const slider = dialog.getByTestId("fuel");
  const level = dialog.getByTestId("fuel-level");
  // As Safari on an iPhone may: the press arrives, the handle stays.
  await slider.evaluate((el) => {
    for (const type of ["mousedown", "touchstart"])
      el.addEventListener(type, (e) => e.preventDefault());
  });
  const box = (await slider.boundingBox())!;
  const tap = (x: number) => slider.click({ position: { x, y: box.height / 2 } });
  await tap(box.width / 2);
  await expect(level).toHaveText("4/8");
  await tap(box.width - 4);
  await expect(level).toHaveText("Full");
  await dialog.getByTestId("fuel-clear").click();
  await tap(4);
  await expect(level).toHaveText("Empty");
});

test("fuel: a key pressed after a scroll that began on the slider counts", async ({
  page,
}) => {
  await signIn(page);
  await reserve(page, 1, 0, 24 * 60);
  const dialog = await openPickup(page);
  const slider = dialog.getByTestId("fuel");
  const level = dialog.getByTestId("fuel-level");
  await setFuel(dialog, 0);
  await expect(level).toHaveText("Empty");
  // The browser takes the gesture over, and no touchend follows.
  await slider.dispatchEvent("pointercancel");
  await slider.focus();
  await slider.press("ArrowRight");
  await expect(level).toHaveText("1/8");
});

test("an answer closes only its own dialog: a payment being typed stays open, whatever the pickup's answer", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await depositAsked(null);
  const orderId = await reserve(page, 1, 0, 24 * 60);
  await readMeanwhile((await vehicles(orderId))[0].unit_id, 2_000);
  const lost = onItsWay(neverSent);
  const good = onItsWay();
  await onConfirms(page, lost.handle, good.handle);
  for (const [answer, reason] of [
    [lost, "no_answer"],
    [good, null],
  ] as const) {
    const dialog = await openPickup(page);
    await dialog.getByTestId("odometer").fill("2010");
    await pickUpButton(dialog).click();
    await close(page);
    const payment = await takePayment(page);
    await payment.getByLabel("Amount").fill("12.34");
    answer.go();
    if (reason)
      await expect(page.getByTestId("refusal")).toHaveAttribute("data-reason", reason);
    else await expect(page.getByTestId("handover-block")).toHaveCount(1);
    await expect(payment.getByLabel("Amount")).toHaveValue("12.34");
    await close(page);
  }
});

test("a Return's answer closes only its own dialog: another change opened meanwhile stays", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await depositAsked(null);
  const orderId = await reserve(page, 2, 0, 24 * 60);
  for (const { unit_id } of await vehicles(orderId)) await readMeanwhile(unit_id, 2_000);
  const sheet = await openPickup(page);
  await sheet.getByTestId("odometer").fill("2010");
  await pickUpButton(sheet).click();
  await expect(page.getByTestId("handover-block")).toHaveCount(1);
  const back = onItsWay();
  await onConfirms(page, back.handle);
  await page.getByRole("button", { name: "Return", exact: true }).first().click();
  await expect(sheet.getByTestId("handover-check")).toHaveAttribute("data-phase", "ready");
  await sheet.getByTestId("odometer").fill("2040");
  await sheet.getByTestId("return-confirm").click();
  await close(page);
  await page.getByRole("button", { name: "Change dates" }).first().click();
  await expect(page.getByTestId("change-change_dates")).toBeVisible();
  back.go();
  await expect.poll(async () => (await inspections(orderId)).map((i) => i.kind)).toEqual(["out", "in"]);
  await page.waitForTimeout(1_500);
  await expect(page.getByTestId("change-change_dates")).toBeVisible();
});

test("a refusal that came after closing: in words, kept by a payment, gone when the pickup is sent again", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await depositAsked(null);
  const orderId = await reserve(page, 1, 0, 24 * 60);
  const [{ unit_id: unit }] = await vehicles(orderId);
  await readMeanwhile(unit, 2_000);
  const slow = onItsWay();
  await onConfirms(page, slow.handle);
  const dialog = await openPickup(page);
  await dialog.getByTestId("odometer").fill("2010");
  await pickUpButton(dialog).click();
  await close(page);
  await readMeanwhile(unit, 2_500);
  slow.go();
  const refusal = page.getByTestId("refusal");
  await expect(refusal).toHaveAttribute("data-reason", "lower_reading");
  await expect(refusal).toHaveText(READING_WORDS);

  const payment = await takePayment(page);
  await payment.getByLabel("Amount").fill("10");
  await payment.locator('button[type="submit"]').click();
  await expect(payment).toBeHidden();
  await expect(refusal).toHaveText(READING_WORDS);

  await openPickup(page);
  await dialog.getByTestId("odometer").fill("2600");
  await pickUpButton(dialog).click();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
  await expect(refusal).toHaveCount(0);
});

test("the deposit's line goes once the order shows the deposit as taken; the refusal beside it stays", async ({
  page,
}) => {
  await signIn(page);
  await depositAsked(3_000);
  const orderId = await reserve(page, 1, 0, 24 * 60);
  await depositAsked(null);
  const [{ unit_id: unit }] = await vehicles(orderId);
  await readMeanwhile(unit, 2_000);
  const lost = onItsWay(answerLost);
  await onConfirms(page, lost.handle);
  const dialog = await openPickup(page);
  await dialog.getByTestId("odometer").fill("2010");
  await pickUpButton(dialog).click();
  await close(page);
  lost.go();
  await expect(page.getByTestId("refusal")).toHaveAttribute("data-reason", "no_answer");
  await expect(page.getByText(NOT_RECORDED)).toBeVisible();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");

  await page.getByRole("button", { name: "Take deposit" }).click();
  await dialog.locator('button[type="submit"]').click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => depositsTaken(orderId)).toEqual([3_000]);
  await expect(page.getByText(NOT_RECORDED)).toHaveCount(0);
  await expect(page.getByTestId("refusal")).toHaveAttribute("data-reason", "no_answer");
});

test("a lost answer with no deposit ticked: the second press is refused at the top of the page, nothing said of a deposit", async ({
  page,
}) => {
  await signIn(page);
  await depositAsked(3_000);
  const orderId = await reserve(page, 1, 0, 24 * 60);
  await depositAsked(null);
  const [{ unit_id: unit }] = await vehicles(orderId);
  await readMeanwhile(unit, 2_000);
  await onConfirms(page, answerLost);
  const dialog = await openPickup(page);
  await dialog.getByTestId("odometer").fill("2010");
  await dialog.getByRole("checkbox", { name: /Take the deposit now/ }).uncheck();
  await pickUpButton(dialog).click();
  await expect(dialog.getByTestId("refusal")).toHaveAttribute("data-reason", "no_answer");
  await expect(dialog).not.toContainText(NOT_RECORDED);
  await pickUpButton(dialog).click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
  await expect(page.getByTestId("refusal")).toHaveAttribute("data-reason", "nothing_to_pick_up");
  await expect(page.getByText(NOT_RECORDED)).toHaveCount(0);
  expect(await depositsTaken(orderId)).toEqual([]);
});

// ------------------------------------------------------------ check-out PR 3

/** A vehicle picked up at `km`; its order, rental, vehicle and plate. */
async function out(page: Page, km: number, days = 1) {
  const orderId = await reserve(page, 1, 0, days * 24 * 60);
  const [{ rental_id: rentalId, unit_id: unit }] = await vehicles(orderId);
  await readMeanwhile(unit, km);
  const dialog = await openPickup(page);
  await dialog.getByTestId("odometer").fill(String(km));
  await setFuel(dialog, 8);
  await pickUpButton(dialog).click();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
  return { orderId, rentalId, unit, plate: await plateOf(unit) };
}
const plateOf = async (unit: string) =>
  (await rows<{ plate: string }>("select plate from platform.units where id = $1", [unit]))[0].plate;
/**
 * Someone else's reading, dated at the order's pickup (of two at one time the
 * later written counts): before the time a swap or a return just after it is
 * priced and recorded at. A later one asks nothing: the hand-over's is then
 * the older reading.
 */
const readAtPickup = (orderId: string, unitId: string, km: number) =>
  db(async (c) => {
    const { rows: got } = await c.query<{ a: { ok: boolean } }>(
      `select platform_private.write_odometer(
                p_tenant_id => $1, p_unit_id => $2, p_km => $3, p_source => 'manual',
                p_at => (select max(picked_up_at) from platform.rentals where order_id = $4),
                p_confirm_lower => true) a`,
      [SHOP.id, unitId, km, orderId],
    );
    if (!got[0].a.ok) throw new Error(JSON.stringify(got[0].a));
  });
/** Vehicles free for a swap now, as the shop has them. */
const spare = (count: number) =>
  rows<{ id: string; plate: string }>(
    `select u.id, u.plate from platform.units u
      where u.tenant_id = $1 and u.status = 'active'
        and not exists (select 1 from platform.unit_blocks b where b.unit_id = u.id)
      order by u.plate limit $2`,
    [SHOP.id, count],
  );
const totalOf = async (orderId: string) =>
  (
    await rows<{ total: string }>(
      "select coalesce(sum(total), 0)::text total from platform.order_charges where order_id = $1",
      [orderId],
    )
  )[0].total;
async function openChange(page: Page, name: "Return early" | "Swap vehicle") {
  await page.getByRole("button", { name, exact: true }).first().click();
  return page.getByRole("dialog");
}
const speakTo = (page: Page, baseURL: string) => async (locale: "en" | "th") => {
  await page.context().addCookies([{ name: "mw_locale", value: locale, url: baseURL }]);
  await page.reload();
};
/** Holds the vehicle's row while `during` runs. */
const whileHeld = (unit: string, during: () => Promise<void>) =>
  db(async (c) => {
    await c.query("begin");
    await c.query("select 1 from platform.units where id = $1 for update", [unit]);
    await during();
    await c.query("rollback");
  });

test("Swap on a phone: each reading beside its own vehicle, another vehicle starts empty, a lower reading is asked of the right one, a busy row keeps everything typed", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize(PHONE);
  await signIn(page);
  const speak = speakTo(page, baseURL!);
  const o = await out(page, 12_000, 2);
  const [first, second] = await spare(2);
  await readAtPickup(o.orderId, first.id, 5_000);
  await readAtPickup(o.orderId, second.id, 700);

  const sheet = await openChange(page, "Swap vehicle");
  const confirm = sheet.getByTestId("swap-confirm");
  const back = sheet.getByTestId("swap-coming-back");
  const going = sheet.getByTestId("swap-going-out");
  const pick = (plate: string) => sheet.getByRole("radio", { name: new RegExp(`${plate}$`) }).check();
  // No vehicle chosen yet: nothing to read.
  await expect(sheet.getByRole("radio").first()).toBeVisible();
  await expect(sheet.getByTestId("handover-check")).toHaveCount(0);

  await pick(first.plate);
  await expect(back.getByTestId("handover-vehicle")).toContainText(o.plate);
  await expect(going.getByTestId("handover-vehicle")).toContainText(first.plate);
  await expect(back).toContainText("Coming back");
  await expect(back).toContainText("Last reading 12,000 km");
  await expect(going).toContainText("Going out");
  await expect(going).toContainText("Last reading 5,000 km");
  await expect(sheet.getByTestId("swap-preview")).toBeVisible();

  // One of the two is not enough, whichever it is.
  await back.getByTestId("odometer").fill("12100");
  await setFuel(back, 6);
  await expect(back.getByTestId("comparison")).toContainText(/Driven\s*100 km/);
  await expect(confirm).toBeDisabled();
  await going.getByTestId("odometer").fill("4900");
  await expect(going.getByTestId("lower-reading")).toContainText("(5,000 km)");
  await expect(back.getByTestId("lower-reading")).toHaveCount(0);
  await expect(confirm).toBeDisabled();

  // Another vehicle: its own last reading, an empty box; the other side stays.
  await pick(second.plate);
  await expect(going.getByTestId("handover-vehicle")).toContainText(second.plate);
  await expect(going).toContainText("Last reading 700 km");
  await expect(going.getByTestId("odometer")).toHaveValue("");
  await expect(back.getByTestId("odometer")).toHaveValue("12100");
  await going.getByTestId("odometer").fill("710");
  await setFuel(going, 4);
  await expect(confirm).toBeEnabled();
  await fits(page);
  await shot(page, "swap-en");

  // The new one's reading moved meanwhile: asked there, and only there.
  await readAtPickup(o.orderId, second.id, 750);
  await confirm.click();
  await expect(going.getByTestId("lower-reading")).toContainText("(750 km)");
  await expect(back.getByTestId("lower-reading")).toHaveCount(0);
  await expect(sheet.getByTestId("refusal")).toHaveCount(0);
  await expect(confirm).toBeDisabled();
  await going.getByTestId("lower-reading").getByRole("checkbox").check();

  // The old one's row is held by someone: try again, everything typed kept.
  await whileHeld(o.unit, async () => {
    await confirm.click();
    await expect(sheet.getByTestId("refusal")).toHaveAttribute("data-reason", "try_again");
  });
  await expect(back.getByTestId("odometer")).toHaveValue("12100");
  await expect(back.getByTestId("fuel-level")).toHaveText("6/8");
  await expect(going.getByTestId("odometer")).toHaveValue("710");
  await expect(going.getByTestId("fuel-level")).toHaveText("4/8");
  await expect(going.getByTestId("lower-reading").getByRole("checkbox")).toBeChecked();
  expect(await inspections(o.orderId)).toHaveLength(1);
  await confirm.click();
  await expect(sheet).toBeHidden();

  expect(await inspections(o.orderId)).toEqual([
    { kind: "out", km: 12_000, fuel: 8, reason: null },
    { kind: "in", km: 12_100, fuel: 6, reason: null },
    { kind: "out", km: 710, fuel: 4, reason: null },
  ]);
  expect([await odometer(o.unit), await odometer(second.id)]).toEqual([12_100, 710]);
  const block = page.getByTestId("handover-block");
  await expect(block).toContainText(o.plate);
  await expect(block).toContainText(second.plate);
  await expect(block.getByTestId("driven")).toHaveText(/100 km/);
  await fits(page);

  await speak("th");
  await page.getByRole("button", { name: "เปลี่ยนรถ", exact: true }).first().click();
  await sheet.getByRole("radio").first().check();
  await expect(back).toContainText("รถที่รับคืน");
  await expect(going).toContainText("รถที่ส่งมอบ");
  await expect(going).toContainText("(km)");
  await expect(going.getByTestId("handover-check")).toHaveAttribute("data-phase", "ready");
  await fits(page);
  await shot(page, "swap-th");
  await speak("en");
});

test("Return early on a phone: the comparison, a reading that moved meanwhile asked at the same time and credit, nothing typed lost", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize(PHONE);
  await signIn(page);
  const o = await out(page, 3_000, 3);
  const sheet = await openChange(page, "Return early");
  const confirm = sheet.getByTestId("early-confirm");
  await expect(sheet.getByTestId("early-preview")).toBeVisible();
  await expect(sheet).toContainText("Last reading 3,000 km");
  await expect(confirm).toBeDisabled();
  await sheet.getByTestId("odometer").fill("3080");
  await setFuel(sheet, 5);
  await expect(sheet.getByTestId("comparison")).toContainText(/Driven\s*80 km/);
  await expect(sheet.getByTestId("comparison")).toContainText("3/8 lower");
  await expect(confirm).toBeEnabled();
  await fits(page);
  await shot(page, "early-en");

  const P = await sheet.getByTestId("early-preview").getAttribute("data-priced-at");
  await readAtPickup(o.orderId, o.unit, 3_100);
  await confirm.click();
  await expect(sheet.getByTestId("lower-reading")).toContainText("(3,100 km)");
  await expect(sheet.getByTestId("odometer")).toHaveValue("3080");
  await expect(sheet.getByTestId("fuel-level")).toHaveText("5/8");
  expect(await inspections(o.orderId)).toHaveLength(1);
  await sheet.getByTestId("lower-reading").getByRole("checkbox").check();
  await expect(sheet.getByTestId("early-preview")).toHaveAttribute("data-priced-at", P!);
  await confirm.click();
  await expect(page.getByTestId("order-status")).toHaveText("Returned");
  expect(await inspections(o.orderId)).toEqual([
    { kind: "out", km: 3_000, fuel: 8, reason: null },
    { kind: "in", km: 3_080, fuel: 5, reason: null },
  ]);
  const [{ at }] = await rows<{ at: Date }>(
    "select returned_at at from platform.rentals where order_id = $1",
    [o.orderId],
  );
  expect(at).toEqual(new Date(P!));
  await expect(page.getByTestId("driven")).toContainText("80 km");
  await fits(page);
});

test("Correct reading on a phone: the record's own values, a lower one asked about, the block says who corrected it, the log keeps the wrong one, no price moves; staff have no button", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize(PHONE);
  await signIn(page);
  const speak = speakTo(page, baseURL!);
  // Typed with a nought too many.
  const o = await out(page, 80_000);
  const total = await totalOf(o.orderId);
  const button = page.getByTestId("correct-reading");
  await expect(button).toHaveCount(1);
  await button.click();
  const sheet = page.getByRole("dialog");
  const form = sheet.getByTestId("correct-dialog");
  const save = form.locator('button[type="submit"]');
  await expect(form.getByTestId("handover-vehicle")).toContainText(o.plate);
  await expect(form.getByTestId("odometer")).toHaveValue("80000");
  await expect(form.getByTestId("fuel-level")).toHaveText("Full");
  await expect(save).toBeDisabled();
  // "No reading" leaves the wrong odometer on the vehicle, and says so.
  const stays = form.getByTestId("odometer-stays");
  await expect(stays).toHaveCount(0);
  await form.getByTestId("no-reading").check();
  await expect(stays).toHaveText(
    "This doesn't change the vehicle's odometer, now 80,000 km. To put it right, type the right reading instead.",
  );
  await fits(page);
  await shot(page, "correct-none-en");
  await form.getByTestId("no-reading").uncheck();
  await expect(stays).toHaveCount(0);
  await expect(form.getByTestId("odometer")).toHaveValue("80000");
  await form.getByTestId("odometer").fill("8000");
  await expect(form.getByTestId("lower-reading")).toContainText("(80,000 km)");
  await expect(save).toBeDisabled();
  await form.getByTestId("lower-reading").getByRole("checkbox").check();
  await fits(page);
  await shot(page, "correct-en");

  await whileHeld(o.unit, async () => {
    await save.click();
    await expect(sheet.getByTestId("refusal")).toHaveAttribute("data-reason", "try_again");
  });
  await expect(form.getByTestId("odometer")).toHaveValue("8000");
  await expect(form.getByTestId("lower-reading").getByRole("checkbox")).toBeChecked();
  await save.click();
  await expect(sheet).toBeHidden();
  const block = page.getByTestId("handover-block");
  await expect(block).toContainText("8,000 km");
  await expect(block).toContainText("Corrected by Hana Staff");
  expect(await inspections(o.orderId)).toEqual([{ kind: "out", km: 8_000, fuel: 8, reason: null }]);
  expect(await odometer(o.unit)).toBe(8_000);
  expect(
    await rows(
      `select source, km::float8 km, superseded_by is not null superseded
         from platform.odometer_readings where unit_id = $1 and km = 8000
        union all
       select source, km::float8, superseded_by is not null
         from platform.odometer_readings where unit_id = $1 and km = 80000 and source = 'check_out'`,
      [o.unit],
    ),
  ).toEqual([
    { source: "check_out", km: 8_000, superseded: false },
    { source: "check_out", km: 80_000, superseded: true },
  ]);
  expect(await totalOf(o.orderId)).toBe(total);

  await speak("th");
  await expect(button).toHaveText("แก้ไขเลขไมล์");
  await button.click();
  await expect(form.getByTestId("odometer")).toHaveValue("8000");
  await fits(page);
  await shot(page, "correct-th");
  await form.getByTestId("no-reading").check();
  await expect(stays).toContainText("ซึ่งตอนนี้คือ 8,000 km");
  await fits(page);
  await shot(page, "correct-none-th");
  await speak("en");

  // The shop's one owner for a moment is none: its guard is passed by.
  const be = (role: string) =>
    db(async (c) => {
      await c.query("begin");
      await c.query("set local session_replication_role = replica");
      await c.query("update platform.memberships set role = $3 where tenant_id = $1 and user_id = $2", [
        SHOP.id,
        userId,
        role,
      ]);
      await c.query("commit");
    });
  await be("staff");
  try {
    await page.reload();
    await expect(block).toContainText("8,000 km");
    await expect(button).toHaveCount(0);
  } finally {
    await be("owner");
  }
});

/** The tick of "lower than the current reading", named with its figure. */
const sayYes = async (side: Locator, current: string) => {
  const asked = side.getByTestId("lower-reading");
  await expect(asked).toContainText(`(${current} km)`);
  await expect(asked.getByRole("checkbox")).not.toBeChecked();
  await asked.getByRole("checkbox").check();
};

test("a yes is about one figure, in Swap (each vehicle its own), Return early and Correct reading: at another one by now it asks again", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await page.setViewportSize(PHONE);
  await signIn(page);

  // Swap: both ticked, then both moved.
  let o = await out(page, 12_000, 2);
  const [next] = await spare(1);
  await readAtPickup(o.orderId, next.id, 5_000);
  let sheet = await openChange(page, "Swap vehicle");
  const back = sheet.getByTestId("swap-coming-back");
  const going = sheet.getByTestId("swap-going-out");
  await sheet.getByRole("radio", { name: new RegExp(`${next.plate}$`) }).check();
  await expect(sheet.getByTestId("swap-preview")).toBeVisible();
  await back.getByTestId("odometer").fill("11900");
  await sayYes(back, "12,000");
  await going.getByTestId("odometer").fill("4900");
  await sayYes(going, "5,000");
  await readAtPickup(o.orderId, o.unit, 12_050);
  await readAtPickup(o.orderId, next.id, 5_100);
  await sheet.getByTestId("swap-confirm").click();
  await expect(back.getByTestId("lower-reading")).toContainText("(12,050 km)");
  expect([await odometer(o.unit), await odometer(next.id)]).toEqual([12_050, 5_100]);
  await expect(going.getByTestId("lower-reading").getByRole("checkbox")).toBeChecked();
  await sayYes(back, "12,050");
  await sheet.getByTestId("swap-confirm").click();
  await expect(going.getByTestId("lower-reading")).toContainText("(5,100 km)");
  await expect(back.getByTestId("lower-reading").getByRole("checkbox")).toBeChecked();
  expect(await inspections(o.orderId)).toHaveLength(1);
  await sayYes(going, "5,100");
  await sheet.getByTestId("swap-confirm").click();
  await expect(sheet).toBeHidden();
  expect([await odometer(o.unit), await odometer(next.id)]).toEqual([11_900, 4_900]);

  // Return early.
  o = await out(page, 3_000, 3);
  sheet = await openChange(page, "Return early");
  await expect(sheet.getByTestId("early-preview")).toBeVisible();
  await sheet.getByTestId("odometer").fill("2900");
  await sayYes(sheet, "3,000");
  await readAtPickup(o.orderId, o.unit, 3_100);
  await sheet.getByTestId("early-confirm").click();
  await expect(sheet.getByTestId("lower-reading")).toContainText("(3,100 km)");
  expect(await odometer(o.unit)).toBe(3_100);
  await sayYes(sheet, "3,100");
  await sheet.getByTestId("early-confirm").click();
  await expect(page.getByTestId("order-status")).toHaveText("Returned");
  expect(await odometer(o.unit)).toBe(2_900);

  // Correct reading.
  o = await out(page, 80_000);
  await page.getByTestId("correct-reading").click();
  sheet = page.getByRole("dialog");
  const form = sheet.getByTestId("correct-dialog");
  const save = form.locator('button[type="submit"]');
  await form.getByTestId("odometer").fill("8000");
  await sayYes(form, "80,000");
  await readAtPickup(o.orderId, o.unit, 80_500);
  await save.click();
  await expect(form.getByTestId("lower-reading")).toContainText("(80,500 km)");
  expect(await odometer(o.unit)).toBe(80_500);
  await sayYes(form, "80,500");
  await save.click();
  await expect(sheet).toBeHidden();
  expect(await odometer(o.unit)).toBe(8_000);
});

test("the calendar: a Swap and an Extend refused after their dialog was closed say so above the timeline, until sent again", async ({
  page,
}) => {
  test.setTimeout(180_000);
  await signIn(page);
  await page.setViewportSize({ width: 1280, height: 1000 });
  const o = await out(page, 9_000, 3);
  const [free] = await spare(1);
  const freeKm = (await odometer(free.id)) + 10;
  await page.goto(`/${SHOP.slug}/calendar?view=timeline`);
  await expect(page.getByTestId("gantt-mode")).toContainText("Drag a booking");
  const bar = page.getByTestId(`bar-${o.rentalId}`);
  const sheet = page.getByRole("dialog");
  const late = page.getByTestId("gantt-late-refusal");

  /** Presses on (x, y), moves by (dx, dy), lets go. */
  const drag = async (x: number, y: number, dx: number, dy: number) => {
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 6 });
    await page.mouse.move(x + dx, y + dy, { steps: 6 });
    await page.mouse.up();
  };
  const swapTo = async () => {
    // Both rows on screen: a window as tall as the page.
    const target = page.getByTestId(`row-${free.plate}`);
    await target.scrollIntoViewIfNeeded();
    const from = (await bar.boundingBox())!;
    const to = (await target.boundingBox())!;
    const y = from.y + from.height / 2;
    await drag(from.x + (from.width - 10) / 2, y, 0, to.y + to.height / 2 - y);
    await expect(sheet.getByTestId("change-swap")).toBeVisible();
    await expect(sheet.getByTestId("swap-preview")).toBeVisible();
    await sheet.getByTestId("swap-coming-back").getByTestId("odometer").fill("9100");
    await sheet.getByTestId("swap-going-out").getByTestId("odometer").fill(String(freeKm));
  };
  // Every Confirm from here waits for its go().
  const gates: ReturnType<typeof onItsWay>[] = [];
  let hold = false;
  await page.route("**/calendar**", async (route) => {
    if (hold && route.request().method() === "POST") {
      hold = false;
      await gates.at(-1)!.handle(route);
    } else await route.fallback();
  });
  const sendAndClose = async (confirm: string, then?: (route: Route) => Promise<void>) => {
    gates.push(onItsWay(then));
    await expect(sheet.getByTestId(confirm)).toBeEnabled();
    await page.waitForTimeout(500);
    hold = true;
    await sheet.getByTestId(confirm).click();
    await expect.poll(() => hold).toBe(false);
    await close(page);
    return gates.at(-1)!;
  };
  await page.setViewportSize({ width: 1280, height: 3200 });

  await swapTo();
  const swap = await sendAndClose("swap-confirm");
  await whileHeld(o.unit, async () => {
    swap.go();
    await expect(late.getByTestId("refusal")).toHaveAttribute("data-reason", "try_again");
  });
  await expect(late).toContainText(/The change to #\d+ was not made:/);
  expect(await inspections(o.orderId)).toHaveLength(1);

  // An Extend whose answer never came: said too, beside the swap's.
  const extend = async () => {
    const end = (await page.getByTestId(`bar-end-${o.rentalId}`).boundingBox())!;
    const track = (await page
      .locator("[data-track]")
      .filter({ has: page.getByTestId(`bar-end-${o.rentalId}`) })
      .boundingBox())!;
    await drag(end.x + end.width / 2, end.y + end.height / 2, track.width / 14, 0);
    await expect(sheet.getByTestId("change-extend")).toBeVisible();
    return sendAndClose("extend-confirm", neverSent);
  };
  (await extend()).go();
  await expect(late).toHaveCount(2);
  await expect(late.nth(1).getByTestId("refusal")).toHaveAttribute("data-reason", "no_answer");

  // The swap sent again takes its own refusal away, and is made.
  await swapTo();
  await sheet.getByTestId("swap-confirm").click();
  await expect(sheet).toBeHidden();
  await expect(late).toHaveCount(1);
  await expect(late.getByTestId("refusal")).toHaveAttribute("data-reason", "no_answer");
  await expect(page.getByTestId(`row-${free.plate}`).getByTestId(`bar-${o.rentalId}`)).toBeVisible();
  expect((await inspections(o.orderId)).map((i) => [i.kind, i.km])).toEqual([
    ["out", 9_000],
    ["in", 9_100],
    ["out", freeKm],
  ]);

  // Two refusals of one change: the second was sent before the first was
  // answered. Each is its own, and each has its own close button.
  const first = await extend();
  // Actions wait for each other; a link pressed meanwhile lets the next one go.
  await page.getByRole("link", { name: "Today", exact: true }).click();
  const second = await extend();
  await expect(late).toHaveCount(0);
  first.go();
  await expect(late).toHaveCount(1);
  second.go();
  await expect(late).toHaveCount(2);
  const closeLate = late.getByRole("button", { name: /^Close: the change to #\d+ was not made$/ });
  await expect(closeLate).toHaveCount(2);
  await closeLate.first().click();
  await expect(late).toHaveCount(1);
  await expect(late.getByTestId("refusal")).toHaveAttribute("data-reason", "no_answer");
  await closeLate.click();
  await expect(late).toHaveCount(0);
});

/** Each extra charge of the order, as the database has it, oldest first. */
const extraCharges = (orderId: string) =>
  rows<{ status: string; total: number; reason: string; note: string | null }>(
    `select c.status, c.total::int total, s.reason, s.note
       from platform.staff_charges s join platform.order_charges c on c.id = s.charge_id
      where s.order_id = $1 order by c.seq`,
    [orderId],
  );

test("an extra charge on a phone: only the button saves, a lost answer pressed again is one charge, kept from the deposit; another one removed with its reason; undoing the return says they stay", async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(180_000);
  await signIn(page);
  await page.setViewportSize(PHONE);
  await depositAsked(3_000);
  const orderId = await reserve(page, 1, 0, 24 * 60);
  const [{ unit_id: unit }] = await vehicles(orderId);
  await readMeanwhile(unit, 2_000);
  const charges = page.getByRole("region", { name: "Charges" });
  const addButton = charges.getByRole("button", { name: "Add a charge" });
  // Nothing has gone out yet: nothing to charge for.
  await expect(charges).toBeVisible();
  await expect(addButton).toHaveCount(0);
  const pickup = await openPickup(page);
  await pickup.getByTestId("odometer").fill("2010");
  await pickUpButton(pickup).click();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
  await expect.poll(() => depositsTaken(orderId)).toEqual([3_000]);

  const sheet = page.getByRole("dialog");
  const save = sheet.getByRole("button", { name: "Save charge" });
  await addButton.click();
  await expect(sheet.getByText("This is added to what the customer owes.")).toBeVisible();
  // The only vehicle is chosen already.
  await expect(sheet.locator('input[name="charge-vehicle"]')).toBeChecked();
  await sheet.getByLabel("Other").check();
  await sheet.getByLabel("Amount (SGD)").fill("8.50");
  await expect(save).toBeDisabled();
  await sheet.getByLabel("Note (needed for Other)").fill("Left mirror");
  await expect(save).toBeEnabled();
  await sheet.getByLabel("Amount (SGD)").press("Enter");
  await page.waitForTimeout(500);
  expect(await extraCharges(orderId)).toEqual([]);
  for (const box of [save, sheet.getByRole("button", { name: "Back" })])
    expect((await box.boundingBox())!.height).toBeGreaterThanOrEqual(44);

  // Saved, but the answer is lost: said, nothing typed lost, and no second charge.
  let lose = true;
  await page.route("**/orders/**", async (route) => {
    if (lose && route.request().method() === "POST") {
      lose = false;
      await answerLost(route);
    } else await route.fallback();
  });
  await save.click();
  await expect(sheet.getByTestId("refusal")).toHaveAttribute("data-reason", "no_answer");
  await expect(sheet.getByTestId("refusal")).toContainText("look at the order");
  await expect(sheet.getByTestId("refusal")).toBeFocused();
  await expect(sheet.getByLabel("Amount (SGD)")).toHaveValue("8.50");
  await expect(sheet.getByLabel("Note (needed for Other)")).toHaveValue("Left mirror");
  await look(page, "charge-lost");
  await page.setViewportSize(PHONE);
  await save.click();
  await expect(sheet).toBeHidden();
  const kept = { status: "open", total: 850, reason: "other", note: "Left mirror" };
  expect(await extraCharges(orderId)).toEqual([kept]);
  await expect(charges).toContainText("Left mirror");
  await expect(charges).toContainText("Added by Hana Staff");
  await expect(page.getByTestId("history")).toContainText("Extra charge added");

  // Kept from the deposit, by the dialog that keeps it today. What is kept
  // pays the order's open charges, the oldest first: the rental is paid before.
  await page.getByRole("button", { name: "Take payment" }).click();
  await sheet.getByLabel("Amount").fill("40");
  await sheet.getByRole("button", { name: "Record" }).click();
  await expect(sheet).toBeHidden();
  await charges.getByRole("button", { name: "Keep it from the deposit" }).click();
  await expect(sheet.getByLabel("Keep it (in part or whole)")).toBeChecked();
  await expect(sheet.getByLabel("Amount")).toHaveValue("8.50");
  await sheet.getByRole("button", { name: "Keep", exact: true }).click();
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId("due-now")).toContainText("0.00");
  await expect(charges).toContainText("an owner or a manager gives the money back first");
  await expect(charges.getByRole("button", { name: "Remove this charge" })).toHaveCount(0);

  // A second one, typed by mistake.
  await addButton.click();
  await sheet.getByLabel("Fuel").check();
  await sheet.getByLabel("Amount (SGD)").fill("5");
  await save.click();
  await expect(sheet).toBeHidden();
  await expect(page.getByTestId("due-now")).toContainText("5.00");
  await charges.getByRole("button", { name: "Remove this charge" }).click();
  const remove = sheet.getByRole("button", { name: "Remove charge" });
  await expect(remove).toBeDisabled();
  await sheet.getByLabel("Why is it removed?").fill("Tank was full");
  await look(page, "charge-remove");
  await page.setViewportSize(PHONE);
  await remove.click();
  await expect(sheet).toBeHidden();
  await expect(charges.getByTestId("charge-removed")).toContainText("Tank was full");
  await expect(page.getByTestId("due-now")).toContainText("0.00");
  expect(await extraCharges(orderId)).toEqual([
    kept,
    { status: "void", total: 500, reason: "fuel", note: null },
  ]);

  // Undoing the last step says that the charge stays.
  await page.getByRole("button", { name: "More actions" }).click();
  await page.getByRole("menuitem", { name: "Undo the last step" }).click();
  await expect(sheet.getByTestId("revert-charges-stay")).toBeVisible();
  await close(page);

  for (const locale of ["th", "en"] as const) {
    await context.addCookies([{ name: "mw_locale", value: locale, url: baseURL! }]);
    await page.reload();
    await look(page, `charges-${locale}`);
    await charges
      .or(page.getByRole("region", { name: "รายการเรียกเก็บ" }))
      .getByRole("button", { name: locale === "en" ? "Add a charge" : "เพิ่มค่าใช้จ่าย" })
      .click();
    await expect(page.getByTestId("add-charge")).toBeVisible();
    await look(page, `charge-add-${locale}`);
  }
});

test("money lands on an extra charge while its removal is typed: refused in the sheet, the reason kept", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.setViewportSize(PHONE);
  await depositAsked(null);
  const o = await out(page, 4_000, 1);
  const charges = page.getByRole("region", { name: "Charges" });
  const sheet = page.getByRole("dialog");
  await charges.getByRole("button", { name: "Add a charge" }).click();
  await sheet.getByLabel("Damage").check();
  await sheet.getByLabel("Amount (SGD)").fill("20");
  await sheet.getByRole("button", { name: "Save charge" }).click();
  await expect(sheet).toBeHidden();
  await charges.getByRole("button", { name: "Remove this charge" }).click();
  await sheet.getByLabel("Why is it removed?").fill("Was there before");
  // Somebody else takes the customer's money for everything meanwhile.
  await db(async (c) => {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: "authenticated" }),
    ]);
    const open = await c.query<{ open: number }>(
      "select (platform_private.order_money_core($1, $2) ->> 'open')::int open",
      [SHOP.id, o.orderId],
    );
    await c.query("set local role authenticated");
    const { rows: answered } = await c.query<{ a: { ok: boolean } }>(
      "select platform.record_payment($1, $2::jsonb) a",
      [
        SHOP.id,
        JSON.stringify({
          order_id: o.orderId,
          amount: open.rows[0].open,
          method: "cash",
          idempotency_key: randomUUID(),
        }),
      ],
    );
    if (!answered[0].a.ok) throw new Error(JSON.stringify(answered[0].a));
    await c.query("commit");
  });
  await sheet.getByRole("button", { name: "Remove charge" }).click();
  await expect(sheet.getByTestId("refusal")).toHaveAttribute("data-reason", "has_payments");
  await expect(sheet.getByLabel("Why is it removed?")).toHaveValue("Was there before");
  expect(await extraCharges(o.orderId)).toMatchObject([{ status: "open", total: 2_000 }]);
});

/** Something somebody else of the shop does meanwhile, through its function. */
const meanwhile = (fn: "record_payment" | "record_deposit", request: Record<string, unknown>) =>
  db(async (c) => {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: "authenticated" }),
    ]);
    await c.query("set local role authenticated");
    const { rows: answered } = await c.query<{ a: { ok: boolean } }>(
      `select platform.${fn}($1, $2::jsonb) a`,
      [SHOP.id, JSON.stringify({ method: "cash", idempotency_key: randomUUID(), ...request })],
    );
    if (!answered[0].a.ok) throw new Error(JSON.stringify(answered[0].a));
    await c.query("commit");
  });
/** What is paid on each charge of the order that counts, the oldest first. */
const paidOn = (orderId: string) =>
  rows<{ kind: string; paid: number }>(
    `select c.kind, coalesce(sum(a.amount), 0)::int paid
       from platform.order_charges c
       left join platform.payment_allocations a on a.charge_id = c.id
      where c.order_id = $1 and c.status <> 'void' and c.total > 0
      group by c.id order by c.seq`,
    [orderId],
  );
async function addCharge(page: Page, what: string, amount: string) {
  const sheet = page.getByRole("dialog");
  await page.getByRole("region", { name: "Charges" }).getByRole("button", { name: "Add a charge" }).click();
  await sheet.getByLabel(what).check();
  await sheet.getByLabel("Amount (SGD)").fill(amount);
  await sheet.getByRole("button", { name: "Save charge" }).click();
}

test("keeping from the deposit with older rent open and two deposits: said before the press what is paid first, one deposit after the other", async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.setViewportSize(PHONE);
  await depositAsked(null);
  const { orderId } = await out(page, 4_000);
  for (const amount of [3_000, 2_000])
    await meanwhile("record_deposit", { order_id: orderId, kind: "deposit_in", amount });
  await page.reload();
  const sheet = page.getByRole("dialog");
  const charges = page.getByRole("region", { name: "Charges" });
  await addCharge(page, "Damage", "45");
  await expect(sheet).toBeHidden();
  const keep = charges.getByRole("button", { name: "Keep it from the deposit" });
  const first = sheet.getByText("Kept money pays the oldest open charge first.");

  // The rent (40.00) is open: the first deposit goes there, all of it.
  await keep.click();
  await expect(first).toBeVisible();
  await expect(sheet.getByLabel("Amount")).toHaveValue("30.00");
  await look(page, "keep-older-en");
  await page.setViewportSize(PHONE);
  await sheet.getByRole("button", { name: "Keep", exact: true }).click();
  await expect(sheet).toBeHidden();
  expect(await paidOn(orderId)).toEqual([
    { kind: "booking", paid: 3_000 },
    { kind: "staff_charge", paid: 0 },
  ]);

  // Then the second one: the rest of the rent, and what is left on the charge.
  await context.addCookies([{ name: "mw_locale", value: "th", url: baseURL! }]);
  await page.reload();
  await page.getByRole("button", { name: "หักจากเงินมัดจำ" }).click();
  await look(page, "keep-older-th");
  await page.setViewportSize(PHONE);
  await context.addCookies([{ name: "mw_locale", value: "en", url: baseURL! }]);
  await page.reload();
  await keep.click();
  await expect(first).toBeVisible();
  await expect(sheet.getByLabel("Amount")).toHaveValue("20.00");
  await sheet.getByRole("button", { name: "Keep", exact: true }).click();
  await expect(sheet).toBeHidden();
  expect(await paidOn(orderId)).toEqual([
    { kind: "booking", paid: 4_000 },
    { kind: "staff_charge", paid: 1_000 },
  ]);
  await expect(charges).toContainText("an owner or a manager gives the money back first");
  await expect(keep).toHaveCount(0);
});

test("an extra charge the order's own credit paid, in part or in full, is removed on the page, and its line takes the focus", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.setViewportSize(PHONE);
  await depositAsked(null);
  const { orderId } = await out(page, 4_000);
  await meanwhile("record_payment", { order_id: orderId, amount: 4_000 });
  // 5.00 in the customer's favour.
  await rows(
    `insert into platform.order_charges (tenant_id, order_id, kind, currency, priced_at, total,
       tax_total, deposit, rate_groups, snapshot)
     values ($1, $2, 'difference', 'SGD', now(), -500, 0, 0, '[]', '{"non_taxable": "-500"}')`,
    [SHOP.id, orderId],
  );
  await page.reload();
  const sheet = page.getByRole("dialog");
  const charges = page.getByRole("region", { name: "Charges" });
  for (const [amount, says] of [
    ["20", "15.00 left"],
    ["3", "from credit"],
  ]) {
    await addCharge(page, "Fuel", amount);
    await expect(sheet).toBeHidden();
    const line = charges.getByRole("listitem").filter({ hasText: `${amount}.00` }).last();
    await expect(line).toContainText(new RegExp(says, "i"));
    await expect(charges).not.toContainText("gives the money back first");
    await look(page, `charge-credit-${amount}`);
    await page.setViewportSize(PHONE);
    await line.getByRole("button", { name: "Remove this charge" }).click();
    await sheet.getByLabel("Why is it removed?").fill("Tank was full");
    await sheet.getByRole("button", { name: "Remove charge" }).click();
    await expect(sheet).toBeHidden();
    await expect(line.getByTestId("charge-removed")).toBeVisible();
    await expect(line).toBeFocused();
  }
  expect((await extraCharges(orderId)).map((c) => c.status)).toEqual(["void", "void"]);
});

test("the sheet for an extra charge closed while it sends, its answer lost: the page says to look first, and so does the next sheet", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.setViewportSize(PHONE);
  await depositAsked(null);
  const { orderId } = await out(page, 4_000);
  const sheet = page.getByRole("dialog");
  const sent = onItsWay(answerLost);
  let hold = true;
  await page.route("**/orders/**", async (route) => {
    if (hold && route.request().method() === "POST") {
      hold = false;
      await sent.handle(route);
    } else await route.fallback();
  });
  await addCharge(page, "Damage", "20");
  await expect.poll(() => hold).toBe(false);
  await close(page);
  sent.go();
  const words =
    "No answer came back. The charge may have been saved: look under Charges before you add it again.";
  await expect(page.getByTestId("refusal")).toHaveText(words);
  await expect(page.getByTestId("refusal")).toBeFocused();
  expect(await extraCharges(orderId)).toHaveLength(1);
  await look(page, "charge-closed-lost");
  await page.setViewportSize(PHONE);
  await page.getByRole("region", { name: "Charges" }).getByRole("button", { name: "Add a charge" }).click();
  await expect(sheet.getByTestId("refusal")).toHaveText(words);
  await expect(sheet).not.toContainText("Pressing again");
});

/** The signed-in person's role in the shop, changed under them. */
const role = (to: string) =>
  db(async (c) => {
    await c.query("begin");
    // The shop's only owner: the rule that keeps one is set aside here.
    await c.query("set local session_replication_role = replica");
    await c.query("update platform.memberships set role = $2 where tenant_id = $1", [SHOP.id, to]);
    await c.query("commit");
  });
const chargeButton = (page: Page) =>
  page.getByTestId("card-actions").getByRole("button", { name: "Add a charge" });
/** Every POST of the bike card, answered by `next` while it has something. */
async function cardPosts(page: Page) {
  const posts = { sent: 0, next: [] as ((route: Route) => Promise<void>)[] };
  await page.route("**/maintenance/units/**", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    posts.sent++;
    await (posts.next.shift() ?? ((r: Route) => r.fallback()))(route);
  });
  return posts;
}

test("a mechanic on the bike card: charges by the vehicle alone, sees only Saved, and can't close the sheet while it sends", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(150_000);
  await signIn(page);
  await page.setViewportSize(PHONE);
  await depositAsked(null);
  const o = await out(page, 4_000);
  await role("mechanic");
  try {
    const speak = speakTo(page, baseURL!);
    const sheet = page.getByRole("dialog");
    const save = sheet.getByRole("button", { name: "Save charge" });
    const posts = await cardPosts(page);
    await page.goto(`/${SHOP.slug}/maintenance/units/${o.unit}`);
    await expect(chargeButton(page)).toBeVisible();
    const box = (await chargeButton(page).boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    // Under the card's other actions; the job is where it was, and what is due
    // still begins on the phone's first screen.
    const job = (await page.getByRole("button", { name: "Log a job" }).boundingBox())!;
    expect(job.y + job.height).toBeLessThanOrEqual(box.y);
    const due = (await page.getByRole("heading", { name: "What is due", exact: true }).boundingBox())!;
    expect(due.y + due.height).toBeLessThan(PHONE.height);
    // Nothing is asked about the vehicle before the sheet is opened.
    await page.waitForTimeout(500);
    expect(posts.sent).toBe(0);
    await look(page, "card-en");
    await page.setViewportSize(PHONE);

    // The look-up is lost: Try again keeps the focus in its place.
    posts.next = [neverSent];
    await chargeButton(page).click();
    await expect(sheet).toContainText("Nothing was sent.");
    await sheet.getByRole("button", { name: "Try again" }).click();
    await expect(sheet.getByTestId("unit-charge-target")).toHaveAttribute("data-state", "out");
    await expect(sheet.getByTestId("unit-charge-handover")).toBeFocused();
    await look(page, "sheet-en");
    await page.setViewportSize(PHONE);

    await sheet.getByLabel("Damage").check();
    await sheet.getByLabel("Amount (SGD)").fill("80");
    const sent = onItsWay();
    posts.next = [sent.handle];
    const before = posts.sent;
    await save.click();
    await expect.poll(() => posts.sent).toBe(before + 1);
    // Escape (a phone's Back), a tap beside it, and a browser that closes it all the same.
    for (let i = 0; i < 4; i++) await page.keyboard.press("Escape");
    await page.mouse.click(180, 10);
    // A tap that lands on the page before it is open again takes the focus
    // away: closed for good, the sheet still gives it back to its button.
    await page.locator("dialog[open]").evaluate((d: HTMLDialogElement) => {
      d.close();
      (document.activeElement as HTMLElement | null)?.blur();
    });
    await page.waitForTimeout(300);
    await expect(sheet).toBeVisible();
    await expect(sheet.getByLabel("Amount (SGD)")).toHaveValue("80");
    for (const name of ["Back", "Close"])
      await expect(sheet.getByRole("button", { name })).toBeDisabled();
    await look(page, "sheet-sending-en");
    await page.setViewportSize(PHONE);
    sent.go();
    await expect(sheet.getByTestId("unit-charge-saved")).toBeFocused();
    await expect(sheet).not.toContainText("80");
    await look(page, "sheet-saved-en");
    await page.setViewportSize(PHONE);
    expect(posts.sent).toBe(before + 1);
    expect(await extraCharges(o.orderId)).toEqual([
      { status: "open", total: 8_000, reason: "damage", note: null },
    ]);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();
    await expect(chargeButton(page)).toBeFocused();

    await speak("th");
    await look(page, "card-th");
    await page.setViewportSize(PHONE);
    await page.getByTestId("card-actions").getByRole("button", { name: "เพิ่มค่าใช้จ่าย" }).click();
    await expect(sheet.getByTestId("unit-charge-target")).toBeVisible();
    await look(page, "sheet-th");
    await speak("en");
  } finally {
    await role("owner");
  }
});

test("a mechanic's sheet when the vehicle went to another rental meanwhile: nothing is saved, the new time is shown, and the next press is about that rental", async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(180_000);
  await signIn(page);
  await page.setViewportSize(PHONE);
  await depositAsked(null);
  const o = await out(page, 4_000);
  try {
    const sheet = page.getByRole("dialog");
    const save = sheet.getByRole("button", { name: "Save charge" });
    const posts = await cardPosts(page);
    await role("mechanic");
    await page.goto(`/${SHOP.slug}/maintenance/units/${o.unit}`);
    await chargeButton(page).click();
    await expect(sheet.getByTestId("unit-charge-target")).toBeVisible();
    await sheet.getByLabel("Fuel").check();
    await sheet.getByLabel("Amount (SGD)").fill("5");
    await sheet.getByLabel("Note (optional)").fill("Half a tank");

    // Meanwhile it comes back, and goes out again with somebody else.
    await role("owner");
    const staff = await context.newPage();
    await staff.goto(`/${SHOP.slug}/orders/${o.orderId}`);
    await staff.getByTestId("main-action").click();
    const back = staff.getByRole("dialog");
    await expect(back.getByTestId("handover-check")).toHaveAttribute("data-phase", "ready");
    await back.getByTestId("odometer").fill("4100");
    await setFuel(back, 8);
    await back.getByTestId("return-confirm").click();
    await expect(staff.getByTestId("order-status")).toHaveText("Returned");
    // This one comes long after its own time: the last to go out all the same.
    const second = await reserve(staff, 1, -26 * 60, -120);
    const [{ rental_id: rentalId }] = await vehicles(second);
    await db(async (c) => {
      await c.query("begin");
      await c.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: userId, role: "authenticated" }),
      ]);
      await c.query("set local role authenticated");
      const { rows: got } = await c.query<{ a: { ok: boolean } }>(
        "select platform.assign_order_units($1, $2, $3, $4::uuid[]) a",
        [SHOP.id, second, rentalId, [o.unit]],
      );
      if (!got[0].a.ok) throw new Error(JSON.stringify(got[0].a));
      await c.query("commit");
    });
    await staff.reload();
    const pickup = await openPickup(staff);
    await pickup.getByTestId("odometer").fill("4100");
    await pickUpButton(pickup).click();
    await expect(staff.getByTestId("order-status")).toHaveText("Picked up");
    await staff.close();
    await role("mechanic");

    // The new hand-over's own look-up is lost first: no "time below" then.
    posts.next = [(r) => r.fallback(), neverSent];
    await save.click();
    const refusal = sheet.getByTestId("refusal");
    await expect(refusal).toHaveAttribute("data-reason", "handover_changed");
    await expect(refusal).toContainText("Nothing was saved.");
    await expect(refusal).not.toContainText("time below");
    await expect(save).toBeDisabled();
    await sheet.getByRole("button", { name: "Try again" }).click();
    await expect(sheet.getByTestId("unit-charge-target")).toHaveAttribute("data-state", "out");
    await expect(refusal).toContainText("Look at the new time below");
    await expect(refusal).toContainText("If it was for the rental before, ask the staff.");
    await expect(sheet.getByLabel("Amount (SGD)")).toHaveValue("5");
    await expect(sheet.getByLabel("Note (optional)")).toHaveValue("Half a tank");
    await look(page, "sheet-changed-en");
    await page.setViewportSize(PHONE);
    expect(await extraCharges(o.orderId)).toEqual([]);
    expect(await extraCharges(second)).toEqual([]);
    await save.click();
    await expect(sheet.getByTestId("unit-charge-saved")).toBeVisible();
    expect(await extraCharges(o.orderId)).toEqual([]);
    expect(await extraCharges(second)).toEqual([
      { status: "open", total: 500, reason: "fuel", note: "Half a tank" },
    ]);
  } finally {
    await role("owner");
  }
});

test("the bike card: a vehicle nobody has had says so; a driver has no button, and the action refuses one", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.setViewportSize(PHONE);
  await depositAsked(null);
  const o = await out(page, 4_000);
  const [{ id: fresh }] = await rows<{ id: string }>(
    `select u.id from platform.units u where u.tenant_id = $1
        and not exists (select 1 from platform.unit_blocks b where b.unit_id = u.id) limit 1`,
    [SHOP.id],
  );
  const card = (unit: string) => page.goto(`/${SHOP.slug}/maintenance/units/${unit}`);
  const sheet = page.getByRole("dialog");
  try {
    // Those who may add one by the vehicle: each sees it.
    for (const may of ["owner", "manager", "staff", "mechanic"]) {
      await role(may);
      await card(o.unit);
      await expect(chargeButton(page), may).toBeVisible();
    }
    await card(fresh);
    await chargeButton(page).click();
    await expect(sheet.getByTestId("refusal")).toContainText("nobody to charge. Nothing was saved.");
    await look(page, "sheet-nobody-en");
    await page.setViewportSize(PHONE);

    // Typed as a mechanic, a driver by the time it is sent.
    await card(o.unit);
    await chargeButton(page).click();
    await expect(sheet.getByTestId("unit-charge-target")).toBeVisible();
    await sheet.getByLabel("Damage").check();
    await sheet.getByLabel("Amount (SGD)").fill("5");
    await role("driver");
    await sheet.getByRole("button", { name: "Save charge" }).click();
    await expect(sheet.getByTestId("refusal")).toHaveAttribute("data-reason", "not_allowed");
    expect(await extraCharges(o.orderId)).toEqual([]);
    await card(o.unit);
    await expect(page).not.toHaveURL(/maintenance/);
    await expect(page.getByRole("button", { name: "Add a charge" })).toHaveCount(0);
  } finally {
    await role("owner");
  }
});

test("staff: a return with a lower reading, asked and confirmed, then a charge on the same order; both stay as they were typed", async ({
  page,
  baseURL,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.setViewportSize(PHONE);
  await depositAsked(null);
  const o = await out(page, 12_000);
  await page.getByTestId("main-action").click();
  const sheet = page.getByRole("dialog");
  await expect(sheet.getByTestId("handover-check")).toHaveAttribute("data-phase", "ready");
  await sheet.getByTestId("odometer").fill("11900");
  await setFuel(sheet, 4);
  await sayYes(sheet, "12,000");
  // Another reading by now: the yes was not about it, so it asks again.
  await readAtPickup(o.orderId, o.unit, 12_100);
  await sheet.getByTestId("return-confirm").click();
  await expect(sheet.getByTestId("lower-reading")).toContainText("(12,100 km)");
  await sayYes(sheet, "12,100");
  await sheet.getByTestId("return-confirm").click();
  await expect(page.getByTestId("order-status")).toHaveText("Returned");
  await expect(sheet).toBeHidden();

  await addCharge(page, "Fuel", "12.50");
  await expect(sheet).toBeHidden();
  const charges = page.getByRole("region", { name: "Charges" });
  await expect(charges).toContainText("12.50");
  expect(await extraCharges(o.orderId)).toEqual([
    { status: "open", total: 1_250, reason: "fuel", note: null },
  ]);
  expect(await inspections(o.orderId)).toEqual([
    { kind: "out", km: 12_000, fuel: 8, reason: null },
    { kind: "in", km: 11_900, fuel: 4, reason: null },
  ]);
  expect(await odometer(o.unit)).toBe(11_900);
  await expect(page.getByTestId("handover-block")).toContainText("11,900 km");
  await expect(page.getByTestId("history")).toContainText("Extra charge added");
  await look(page, "return-then-charge");
});
