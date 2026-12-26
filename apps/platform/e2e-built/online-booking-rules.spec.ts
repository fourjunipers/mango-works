// What online booking needs from the platform's screens (parts 1 and 2), in a
// browser against the built app: "Time between online bookings" in the
// booking rules and on a model, "This is damage cover" with a price list, the
// line "Next pickup of this bike" on New order and Extend, and a booking of
// the shop's own page that is still held, which staff can only cancel. The
// shop is made here, as the stack's owner, and taken away after.
import { randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { localeCookie } from "../i18n/config";
import { leavePayment } from "../e2e/take-money";
import { address, ownClientAddress } from "./steps";

const expect = baseExpect.configure({ timeout: 15_000 });

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), name: `Online rules ${run}`, slug: `online-rules-${run}` };
const EMAIL = address("online-rules");
const PASSWORD = `correct horse battery staple ${run}`;
const PHONE = { width: 375, height: 812 };
/** Set to a folder to keep pictures of the screens, to look at them. */
const SHOTS = process.env.ONLINE_RULES_SHOTS;
const NEW_ORDER_BIKE = `Click ${run}`;
const EXTEND_BIKE = `Scoopy ${run}`;
const HELD_BIKE = `Fino ${run}`;
const LIST = "Cover, smaller bikes";
const products: Record<string, string> = {};
let place = "";
let cookies: Awaited<ReturnType<ReturnType<Page["context"]>["cookies"]>> = [];

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  withLocalStackDb(async (c) => (await c.query<T>(text, values)).rows);

test.beforeAll(async () => {
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query(
      `insert into platform.tenants (id, name, slug, country, currency, locale)
       values ($1, $2, $3, 'TH', 'THB', 'th-TH')`,
      [SHOP.id, SHOP.name, SHOP.slug],
    );
    place = (
      await c.query<{ id: string }>(
        `insert into platform.locations (tenant_id, name, is_default, timezone)
         values ($1, 'Main', true, 'Asia/Bangkok') returning id`,
        [SHOP.id],
      )
    ).rows[0].id;
    for (const name of [NEW_ORDER_BIKE, EXTEND_BIKE, HELD_BIKE]) {
      const { rows: made } = await c.query<{ id: string }>(
        `insert into platform.products (tenant_id, name, type, vehicle_type, buffer_after_minutes)
         values ($1, $2, 'vehicle', 'motorbike', 1440) returning id`,
        [SHOP.id, name],
      );
      products[name] = made[0].id;
      await c.query(
        `insert into platform.units (tenant_id, product_id, location_id, plate) values ($1, $2, $3, $4)`,
        [SHOP.id, made[0].id, place, `OBR-${name}`.toUpperCase()],
      );
      await c.query(
        `insert into platform.product_pricing
           (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period)
         values ($1, $2, 'vehicle', 'THB', 'per_period', 30000, 'day')`,
        [made[0].id, SHOP.id],
      );
    }
    await c.query("commit");
  });
});

test.afterAll(async () => {
  await withLocalStackDb(async (c) => {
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

/** Signed in once, as an owner; later tests take the session along. */
async function signIn(page: Page) {
  await page.setViewportSize(PHONE);
  await ownClientAddress(page.context());
  if (cookies.length > 0) {
    await page.context().addCookies(cookies);
    return;
  }
  await page.goto("/login");
  await addPasswordUser({ email: EMAIL, password: PASSWORD, name: "Somchai" });
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "You're not in a shop yet" })).toBeVisible();
  await rows(
    `insert into platform.memberships (tenant_id, user_id, role)
     select $1, id, 'owner' from better_auth."user" where email = $2`,
    [SHOP.id, EMAIL],
  );
  cookies = await page.context().cookies();
}

/** Nothing wider than the phone; the whole screen as a picture when asked for. */
async function look(page: Page, name: string, whole = true) {
  const wide = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth - window.innerWidth,
    dialog: Math.max(
      0,
      ...[...document.querySelectorAll("dialog[open]")].map((d) => d.scrollWidth - d.clientWidth),
    ),
  }));
  expect(wide).toEqual({ page: Math.min(0, wide.page), dialog: 0 });
  if (!SHOTS) return;
  await page.waitForTimeout(300);
  // As tall as the page, so that the bar at the bottom covers nothing.
  if (whole)
    await page.setViewportSize({
      width: PHONE.width,
      height: await page.evaluate(() => document.documentElement.scrollHeight),
    });
  await page.screenshot({ path: `${SHOTS}/${name}.png` });
  await page.setViewportSize(PHONE);
}
/** The same address in Thai, looked at, and back to English. */
async function inThai(page: Page, name: string) {
  const { hostname } = new URL(page.url());
  await page.context().addCookies([{ name: localeCookie, value: "th", domain: hostname, path: "/" }]);
  await page.reload();
  await look(page, `${name}-th`);
  await page.context().addCookies([{ name: localeCookie, value: "en", domain: hostname, path: "/" }]);
  await page.reload();
}

const HOUR = 60;
/** Bangkok wall time `minutes` from now, on the half hour. */
function wall(minutes: number) {
  const at = new Date(Math.floor((Date.now() + (7 * 60 + minutes) * 60_000) / 1_800_000) * 1_800_000);
  return {
    date: at.toISOString().slice(0, 10),
    time: at.toISOString().slice(11, 16),
    iso: new Date(at.getTime() - 7 * 3_600_000).toISOString(),
    words: `${new Intl.DateTimeFormat("en", { timeZone: "UTC", weekday: "long" }).format(at)} ${at.toISOString().slice(11, 16)}`,
  };
}

/** An order made by the server, as the booking code makes one. */
async function booked(product: string, from: string, to: string, how: { channel: string; mode: string; action: string }) {
  return withLocalStackDb(async (c) => {
    await c.query("begin");
    const claims = how.channel === "booking_page"
      ? { role: "service_role" }
      : { role: "authenticated", sub: (await c.query<{ id: string }>(`select id from better_auth."user" where email = $1`, [EMAIL])).rows[0].id };
    await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(claims)]);
    const { rows: answer } = await c.query<{ a: { ok: boolean; order_id: string } }>(
      "select platform.create_order($1, $2::jsonb) a",
      [
        SHOP.id,
        JSON.stringify({
          ...how,
          lines: [{ product_id: products[product], location_id: place, starts_at: from, ends_at: to, quantity: 1 }],
        }),
      ],
    );
    await c.query("commit");
    expect(answer[0].a, JSON.stringify(answer[0].a)).toMatchObject({ ok: true });
    return answer[0].a.order_id;
  });
}

const status = async (orderId: string) =>
  (await rows<{ status: string }>("select status from platform.orders where id = $1", [orderId]))[0].status;

test("online booking: one time between, 24 filled in and said to count once saved; 0 is kept; empty is refused", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  await page.goto(`/${SHOP.slug}/settings/online-booking`);
  const between = page.getByLabel("Time between online bookings (hours)");
  const notice = page.getByLabel("Minimum notice (hours)");
  await expect(between).toHaveValue("24");
  await expect(notice).toHaveValue("24");
  await expect(page.getByText("Filled in for you. It counts once you press Save.")).toHaveCount(2);
  await expect(page.getByText(/Time free (before|after)/)).toHaveCount(0);
  await look(page, "1-online-booking");
  await inThai(page, "1-online-booking");

  const save = page.getByRole("button", { name: "Save", exact: true });
  await save.click();
  await expect(page.getByRole("status")).toHaveText("Saved");
  await page.reload();
  await expect(between).toHaveValue("24");
  await expect(page.getByText("Filled in for you.")).toHaveCount(0);

  await between.fill("0");
  await notice.fill("0");
  await save.click();
  await expect(page.getByRole("status")).toHaveText("Saved");
  await page.reload();
  await expect(between).toHaveValue("0");
  await expect(notice).toHaveValue("0");
  expect(
    await rows(
      "select buffer_after_minutes a, buffer_before_minutes b from platform.tenants where id = $1",
      [SHOP.id],
    ),
  ).toEqual([{ a: 0, b: null }]);

  // Empty: the browser's own "fill this in" is taken off to see the app's answer.
  await page.locator("form").evaluateAll((all) => all.forEach((f) => ((f as HTMLFormElement).noValidate = true)));
  await between.fill("");
  await save.click();
  await expect(page.getByText("Enter the hours, or 0 for no time between.")).toBeVisible();
});

test("a model: its own time between, or blank for the shop's", async ({ page }) => {
  await signIn(page);
  await page.goto(`/${SHOP.slug}/products/${products[HELD_BIKE]}`);
  const between = page.getByLabel("Time between online bookings (hours)");
  await expect(between).toHaveValue("24");
  await expect(page.getByText(/Buffer (before|after)/)).toHaveCount(0);
  await look(page, "2-model");
  await inThai(page, "2-model");
  await page.getByText("Scooter", { exact: true }).click(); // a category is needed to save
  for (const [typed, stored] of [
    ["", null],
    ["1.5", 90],
  ] as const) {
    await between.fill(typed);
    await page.getByRole("button", { name: "Save", exact: true }).first().click();
    await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible();
    await page.reload();
    await expect(between).toHaveValue(typed);
    expect(
      (await rows<{ m: number | null }>("select buffer_after_minutes m from platform.products where id = $1", [products[HELD_BIKE]]))[0].m,
    ).toBe(stored);
  }
});

test("a service is ticked as damage cover and put on a price list", async ({ page }) => {
  test.setTimeout(120_000);
  await signIn(page);
  // 50 a day, 100 a week, 200 a month: the days the plan names.
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    const sub = (await c.query<{ id: string }>(`select id from better_auth."user" where email = $1`, [EMAIL])).rows[0].id;
    await c.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ role: "authenticated", sub })]);
    const steps = (day: number) => (day === 1 ? 5000 : day <= 7 ? 10_000 : day === 8 ? 15_000 : 20_000);
    await c.query("select platform.save_price_template($1, $2::jsonb)", [
      SHOP.id,
      JSON.stringify({
        name: LIST,
        kind: "amounts",
        days: Array.from({ length: 30 }, (_, i) => ({ day: i + 1, value: steps(i + 1), source: "manual" })),
      }),
    ]);
    await c.query("commit");
  });
  const [{ id }] = await rows<{ id: string }>(
    "insert into platform.products (tenant_id, name, type, tracking) values ($1, 'Damage cover', 'service', 'none') returning id",
    [SHOP.id],
  );
  await page.goto(`/${SHOP.slug}/products/${id}`);
  const tick = page.getByLabel("This is damage cover");
  await expect(tick).not.toBeChecked();
  await tick.check();
  await page.getByRole("button", { name: "Save", exact: true }).first().click();
  await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible();
  await page.reload();
  await expect(tick).toBeChecked();
  await look(page, "3-damage-cover");
  await inThai(page, "3-damage-cover");

  await page.getByRole("link", { name: "Pricing" }).or(page.getByRole("tab", { name: "Pricing" })).first().click();
  await page.getByLabel("By rental length").check();
  await page.getByLabel("Use a shared price list").check();
  await page.getByLabel("Price list", { exact: true }).selectOption({ label: await page.locator("option", { hasText: LIST }).first().innerText() });
  await page.getByRole("button", { name: "Save prices" }).click();
  await expect(page.getByText("Saved", { exact: true }).first()).toBeVisible();
  await look(page, "4-cover-price-list");
  expect(
    await rows("select pricing_method m, price_template_id is not null l from platform.product_pricing where product_id = $1", [id]),
  ).toEqual([{ m: "tiered", l: true }]);
});

test("New order and Extend: staff read when the bike goes out again, and go on", async ({ page }) => {
  test.setTimeout(150_000);
  await signIn(page);
  // The next pickup is 30 hours from now; this rental ends 6 hours before it.
  const next = wall(30 * HOUR);
  await booked(NEW_ORDER_BIKE, next.iso, wall(54 * HOUR).iso, { channel: "walk_in", mode: "staff", action: "reserve" });
  await page.goto(`/${SHOP.slug}/new-order`);
  await page.getByLabel("Search to add products").fill(NEW_ORDER_BIKE);
  await page
    .getByRole("list", { name: "Products to add" })
    .getByRole("button", { name: new RegExp(NEW_ORDER_BIKE) })
    .click();
  for (const [label, at] of [
    ["Pickup", wall(0)],
    ["Return", wall(24 * HOUR)],
  ] as const) {
    await page.getByLabel(`${label}: Date`).first().fill(at.date);
    await page.getByLabel(`${label}: Time`).first().selectOption(at.time);
  }
  await expect(page.getByTestId("next-pickup")).toHaveText(`Next pickup of this bike: ${next.words}.`);
  await expect(page.getByTestId("new-total")).toContainText("300", { timeout: 20_000 });
  await look(page, "5-new-order-next-pickup");
  await page.getByRole("button", { name: "Save as draft" }).click();
  await expect(page).toHaveURL(new RegExp(`/${SHOP.slug}/orders/[0-9a-f-]{36}$`));
  // The payment window opens by itself for a pickup that is now.
  await leavePayment(page);

  // Out until tomorrow, extended to 6 hours before the next pickup.
  const out = await booked(EXTEND_BIKE, wall(-2 * HOUR).iso, wall(20 * HOUR).iso, { channel: "walk_in", mode: "staff", action: "reserve" });
  await booked(EXTEND_BIKE, next.iso, wall(54 * HOUR).iso, { channel: "walk_in", mode: "staff", action: "reserve" });
  await withLocalStackDb(async (c) => {
    // A customer, so that it can be picked up.
    await c.query("begin");
    await c.query(
      `with made as (insert into platform.customers (tenant_id, full_name, phone) values ($1, 'Anna Berg', '+66811234567') returning id)
       update platform.orders set customer_id = (select id from made) where id = $2`,
      [SHOP.id, out],
    );
    await c.query("commit");
  });
  await page.goto(`/${SHOP.slug}/orders/${out}`);
  await page.getByTestId("main-action").click();
  const pickUp = page.getByRole("dialog", { name: "Pick up" });
  await expect(pickUp.getByTestId("handover-check")).toHaveAttribute("data-phase", "ready");
  await pickUp.getByTestId("odometer").fill("1000");
  await pickUp.locator('button[type="submit"]').click();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
  await page.getByRole("button", { name: "Extend rental" }).first().click();
  const extend = page.getByRole("dialog", { name: /^Extend/ });
  const end = wall(24 * HOUR);
  await extend.getByLabel(/Date$/).fill(end.date);
  await extend.getByLabel(/Time$/).selectOption(end.time);
  await expect(extend.getByTestId("next-pickup")).toHaveText(`Next pickup of this bike: ${next.words}.`);
  await look(page, "6-extend-next-pickup", false);
  await extend.getByRole("button", { name: "Extend", exact: true }).click();
  await expect(extend).toBeHidden();
  expect(
    (await rows<{ e: Date }>("select ends_at e from platform.rentals where order_id = $1", [out]))[0].e.toISOString(),
  ).toBe(end.iso);
});

test("a booking from the shop's own page that is still held: staff can cancel it and nothing else, and the page says why", async ({
  page,
}) => {
  test.setTimeout(120_000);
  await signIn(page);
  const how = { channel: "booking_page", mode: "instant", action: "hold" };
  const held = await booked(HELD_BIKE, wall(72 * HOUR).iso, wall(96 * HOUR).iso, how);
  await page.goto(`/${SHOP.slug}/orders/${held}`);
  await expect(page.getByTestId("order-status")).toHaveText("Held");
  await expect(page.getByTestId("main-action")).toHaveCount(0);
  await expect(page.getByTestId("online-hold")).toHaveText(
    "A customer is still making this booking online. Until it is confirmed you can only cancel it.",
  );
  await expect(page.getByTestId("add-customer")).toHaveCount(0);
  for (const name of ["Change dates", "change bike", "Assign a bike", "Cancel rental", "Add products", "Take payment", "Change coupon"])
    await expect(page.getByRole("button", { name })).toHaveCount(0);
  await look(page, "7-held-online-booking");
  await inThai(page, "7-held-online-booking");
  await page.getByRole("button", { name: /^More/ }).first().click();
  await page.getByRole("menuitem", { name: "Cancel order" }).or(page.getByRole("button", { name: "Cancel order" })).first().click();
  const cancel = page.getByRole("dialog");
  await look(page, "8-held-online-booking-cancel", false);
  await cancel.getByRole("button", { name: "Cancel order", exact: true }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Canceled");
  expect(await status(held)).toBe("canceled");

  // Confirmed: like any other order.
  const confirmed = await booked(HELD_BIKE, wall(72 * HOUR).iso, wall(96 * HOUR).iso, { ...how, action: "reserve" });
  await page.goto(`/${SHOP.slug}/orders/${confirmed}`);
  await expect(page.getByTestId("order-status")).toHaveText("Reserved");
  await expect(page.getByTestId("online-hold")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Take payment" }).first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Change dates" }).first()).toBeVisible();
  await expect(page.getByTestId("add-customer")).toBeVisible();
  await look(page, "9-confirmed-online-booking");
});
