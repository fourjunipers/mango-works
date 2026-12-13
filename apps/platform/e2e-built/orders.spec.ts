// Neon step 5.7 (neon-move-plan.md, "Stage 5 build outline", row 5.7; row
// 5's "done when"): the order screens in a browser, against the app built
// with the switch on (NEXT_PUBLIC_MW_SIGN_IN=better-auth), which 4.7 left
// out because a staff order call was refused 42501 until 5.3. A staff
// member signs in and opens the orders list, makes an order on New order
// (create_order, one of the 14 price writers, through platform_server),
// opens it from the list, and cancels one of its two rentals
// (cancel_rental, another of the 14, through platform_server).
//
// The shop is made here, as the stack's owner (no seed in this job): a
// place, one motorbike with two units, priced by the day. Every row it
// made is taken away after.
import { randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { address, lastMail, ownClientAddress } from "./steps";

// Each step waits on the server (pricing, the order functions).
const expect = baseExpect.configure({ timeout: 15_000 });

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), name: `Built orders ${run}`, slug: `built-orders-${run}` };
const BIKE = `Built bike ${run}`;
const EMAIL = address("orders");
const PASSWORD = `correct horse battery staple ${run}`;
let userId = "";

/** A day 3 to 9 years out, so a re-run on the same stack never meets it. */
const farDay = () =>
  new Date(Date.now() + (1100 + Math.floor(Math.random() * 2200)) * 86_400_000)
    .toISOString()
    .slice(0, 10);
const dayAfter = (day: string, n: number) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

test.beforeAll(async () => {
  await withLocalStackDb(async (c) => {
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
    for (const n of [1, 2])
      await c.query(
        `insert into platform.units (tenant_id, product_id, location_id, plate)
         values ($1, $2, $3, $4)`,
        [SHOP.id, product.rows[0].id, place.rows[0].id, `BLT-${run}-${n}`.toUpperCase()],
      );
    await c.query(
      `insert into platform.product_pricing
         (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period)
       values ($1, $2, 'vehicle', 'SGD', 'per_period', 4000, 'day')`,
      [product.rows[0].id, SHOP.id],
    );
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
    // With the triggers back on, so the shop's rows go with it.
    await c.query("delete from platform.tenants where id = $1", [SHOP.id]);
    const users = (
      await c.query<{ id: string }>(`select id from better_auth."user" where email = $1`, [EMAIL])
    ).rows.map((r) => r.id);
    await c.query(`delete from better_auth.verification where identifier like '%' || $1 || '%' or value like '%' || $1 || '%'`, [EMAIL]);
    await c.query(`delete from better_auth.session where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth.account where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [users]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [users]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [users]);
    await c.query("commit");
  });
});

/**
 * A staff member of the shop: signed up, verified and signed in through the
 * app (its platform user is made then), then given the membership.
 */
async function signInAsStaff(page: Page, origin: string) {
  await page.goto("/login");
  const up = await page.request.post("/auth/api/sign-up/email", {
    headers: { origin },
    data: { email: EMAIL, password: PASSWORD, name: "Built Staff" },
  });
  expect(up.status()).toBe(200);
  await page.goto((await lastMail(EMAIL)).url);
  await page.goto("/login");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "You're not in a shop yet" })).toBeVisible();
  userId = await withLocalStackDb(async (c) => {
    const { rows } = await c.query<{ id: string }>(
      `select id from better_auth."user" where email = $1`,
      [EMAIL],
    );
    await c.query(
      "insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, 'staff')",
      [SHOP.id, rows[0].id],
    );
    return rows[0].id;
  });
}

test("staff: the orders list, a new order, opened from the list, a rental cancelled (create_order and cancel_rental through platform_server)", async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(120_000);
  await ownClientAddress(context);
  await signInAsStaff(page, baseURL!);

  // The orders list, read through the user's own token: none yet.
  await page.goto(`/${SHOP.slug}/orders`);
  await expect(page.getByRole("heading", { level: 1, name: "Orders" })).toBeVisible();
  await expect(page.getByTestId("order-count")).toHaveText("No orders");

  // New order: a customer, the bike twice, the same dates; Reserve sends
  // create_order as platform_server (5.3).
  await page.getByRole("main").getByRole("link", { name: "New order" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "New order" })).toBeVisible();
  await page.getByRole("button", { name: "Add a new customer" }).click();
  await page.getByLabel("Name", { exact: true }).fill(`Built customer ${run}`);
  await page.getByLabel("Phone", { exact: true }).fill("+65 8123 4567");
  await page.getByRole("button", { name: "Save customer" }).click();
  await expect(page.getByTestId("new-customer")).toHaveText(`Built customer ${run}`);
  for (let i = 0; i < 2; i++) {
    await page.getByLabel("Search to add products").fill(BIKE);
    await page
      .getByRole("list", { name: "Products to add" })
      .getByRole("button", { name: new RegExp(BIKE) })
      .click();
  }
  const day = farDay();
  await page.getByLabel("Pickup: Date").first().fill(day);
  await page.getByLabel("Pickup: Time").first().selectOption("10:00");
  await page.getByLabel("Return: Date").first().fill(dayAfter(day, 2));
  await page.getByLabel("Return: Time").first().selectOption("10:00");
  await page.getByRole("button", { name: "Apply these dates to all" }).click();
  await expect(page.getByTestId("new-total")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: "Reserve" }).click();
  await expect(page).toHaveURL(new RegExp(`/${SHOP.slug}/orders/[0-9a-f-]{36}$`));
  const orderId = page.url().split("/").at(-1)!;
  await expect(page.getByTestId("order-status")).toHaveText("Reserved");

  // Opened again from the list.
  await page.goto(`/${SHOP.slug}/orders`);
  await expect(page.getByTestId("order-row")).toHaveCount(1);
  await page.getByTestId("order-row").getByRole("link").first().click();
  await expect(page).toHaveURL(new RegExp(`/orders/${orderId}$`));
  await expect(page.getByTestId("order-status")).toHaveText("Reserved");

  // One rental cancelled: cancel_rental, re-pricing the order's charges,
  // as platform_server.
  await page.getByRole("button", { name: "Cancel rental" }).first().click();
  const cancel = page.getByRole("dialog");
  await cancel.getByRole("radio", { name: "Customer request" }).check();
  await cancel.getByRole("radio", { name: "Customer", exact: true }).check();
  await cancel.getByRole("button", { name: "Cancel rental" }).click();
  await expect(page.getByRole("dialog")).toBeHidden();

  // What the database holds: the order made by this staff member (its
  // created_by is the platform_server token's sub), one of its two rentals
  // cancelled. The dialog closes before the action answers: wait for it.
  const states = () =>
    withLocalStackDb(async (c) =>
      (
        await c.query<{ state: string }>(
          "select state from platform.reservations where booking_id = $1 order by state",
          [orderId],
        )
      ).rows.map((r) => r.state),
    );
  await expect.poll(states, { timeout: 15_000 }).toEqual(["cancelled", "reserved"]);
  await expect(page.getByTestId("refusal")).toHaveCount(0);
  const order = await withLocalStackDb(async (c) =>
    (
      await c.query<{ created_by: string | null }>(
        "select created_by from platform.orders where id = $1 and tenant_id = $2",
        [orderId, SHOP.id],
      )
    ).rows,
  );
  expect(order).toEqual([{ created_by: userId }]);
});
