// Restore of a booking of the shop's page, and a pickup before the booked
// start (20270101004030), in a browser against the built app on the new
// stack: on a phone (375) and a desktop, in English and in Thai. The shop is
// made here and taken away after.
import { randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { localeCookie } from "../i18n/config";
import { address, ownClientAddress } from "./steps";

// Each step waits on the server (pricing, the order functions).
const expect = baseExpect.configure({ timeout: 15_000 });

const run = randomUUID().slice(0, 8);
const SHOP = {
  id: randomUUID(),
  name: `Restore ${run}`,
  slug: `restore-${run}`,
};
const BIKE = `Restore bike ${run}`;
const EMAIL = address("restore");
const PASSWORD = `correct horse battery staple ${run}`;
const PHONE = { width: 375, height: 812 };
const DESKTOP = { width: 1280, height: 800 };
/** Set to a folder to keep pictures of the screens, to look at them. */
const SHOTS = process.env.RESTORE_SHOTS;
let productId = "";
let placeId = "";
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
    placeId = place.rows[0].id;
    for (let n = 1; n <= 6; n++)
      await c.query(
        `insert into platform.units (tenant_id, product_id, location_id, plate)
         values ($1, $2, $3, $4)`,
        [SHOP.id, productId, place.rows[0].id, `RST-${run}-${n}`.toUpperCase()],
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
    await c.query("delete from platform.audit_events where tenant_id = $1", [
      SHOP.id,
    ]);
    await c.query("set local session_replication_role = origin");
    await c.query("delete from platform.tenants where id = $1", [SHOP.id]);
    const users = (
      await c.query<{ id: string }>(
        `select id from better_auth."user" where email = $1`,
        [EMAIL],
      )
    ).rows.map((r) => r.id);
    await c.query(
      `delete from better_auth.verification where identifier like '%' || $1 || '%' or value like '%' || $1 || '%'`,
      [EMAIL],
    );
    await c.query(
      `delete from better_auth.session where "userId" = any($1::uuid[])`,
      [users],
    );
    await c.query(
      `delete from better_auth.account where "userId" = any($1::uuid[])`,
      [users],
    );
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [
      users,
    ]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [
      users,
    ]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [
      users,
    ]);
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
  await addPasswordUser({
    email: EMAIL,
    password: PASSWORD,
    name: "Rita Staff",
  });
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "You're not in a shop yet" }),
  ).toBeVisible();
  [{ id: userId }] = await rows<{ id: string }>(
    `select id from better_auth."user" where email = $1`,
    [EMAIL],
  );
  await rows(
    "insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, 'owner')",
    [SHOP.id, userId],
  );
  cookies = await page.context().cookies();
}

/** A call of a database function, as the server or as this shop's owner. */
const call = <T>(as: "server" | "owner", text: string, values: unknown[]) =>
  db(async (c) => {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify(
        as === "server"
          ? { role: "service_role" }
          : { sub: userId, role: "authenticated" },
      ),
    ]);
    const { rows: answered } = await c.query<{ a: T & { ok: boolean } }>(
      text,
      values,
    );
    if (!answered[0].a.ok) throw new Error(JSON.stringify(answered[0].a));
    await c.query("commit");
    return answered[0].a;
  });

/** An order of one bike with a customer, `from` and `to` minutes from now. */
async function booked(
  channel: "booking_page" | "walk_in",
  from: number,
  to: number,
  /** What it costs, in satang; nothing: no charge. */
  charge = 0,
) {
  const now = Date.now();
  const [customer] = await rows<{ id: string }>(
    "insert into platform.customers (tenant_id, full_name) values ($1, $2) returning id",
    [SHOP.id, `Rider ${randomUUID().slice(0, 5)}`],
  );
  const online = channel === "booking_page";
  const made = await call<{ order_id: string }>(
    online ? "server" : "owner",
    "select platform.create_order($1, $2::jsonb) a",
    [
      SHOP.id,
      JSON.stringify({
        channel,
        mode: online ? "instant" : "staff",
        action: "reserve",
        customer_id: customer.id,
        lines: [
          {
            product_id: productId,
            location_id: placeId,
            starts_at: new Date(now + from * 60_000).toISOString(),
            ends_at: new Date(now + to * 60_000).toISOString(),
            quantity: 1,
          },
        ],
        charges: charge
          ? [
              {
                kind: "booking",
                priced_at: new Date(now).toISOString(),
                total: charge,
                tax_total: 0,
                rate_groups: [],
                snapshot: { non_taxable: charge },
                lines: [
                  {
                    rental: 0,
                    kind: "period",
                    product_id: productId,
                    product_type: "vehicle",
                    period_start: new Date(now + from * 60_000).toISOString(),
                    period_end: new Date(now + to * 60_000).toISOString(),
                    amount: charge,
                  },
                ],
              },
            ]
          : [],
      }),
    ],
  );
  return made.order_id;
}
const status = async (orderId: string) =>
  (
    await rows<{ status: string }>(
      "select status from platform.orders where id = $1",
      [orderId],
    )
  )[0].status;
const cancel = (orderId: string) =>
  call("owner", "select platform.cancel_order($1, $2) a", [SHOP.id, orderId]);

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

async function inThai(page: Page, name: string) {
  const { hostname } = new URL(page.url());
  const language = (value: string) =>
    page
      .context()
      .addCookies([{ name: localeCookie, value, domain: hostname, path: "/" }]);
  await language("th");
  await page.reload();
  await page.getByTestId("main-action").click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await look(page, `${name}-th`);
  await language("en");
  await page.reload();
}

const DAY = 24 * 60;

test("a canceled online booking: Restore reserves it again; when no bike is free it says so and nothing changes", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize(PHONE);
  await signIn(page);
  const orderId = await booked("booking_page", 20 * DAY, 21 * DAY, 100000);
  await call("server", "select platform.record_payment($1, $2::jsonb) a", [
    SHOP.id,
    JSON.stringify({
      order_id: orderId,
      amount: 100000,
      method: "transfer",
      source: "system",
      received_at: new Date().toISOString(),
    }),
  ]);
  await cancel(orderId);
  await call("owner", "select platform.write_off_credit($1, $2) a", [
    SHOP.id,
    orderId,
  ]);
  await page.goto(`/${SHOP.slug}/orders/${orderId}`);
  await expect(page.getByTestId("main-action")).toHaveText("Restore");
  await inThai(page, "1-restore");
  await page.getByTestId("main-action").click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(
    "The bikes are reserved again, at the same price.",
  );
  await expect(dialog.getByTestId("restore-kept")).toHaveText(
    /^The SGD\s1,000\.00 you kept counts as paid again\.$/,
  );
  await look(page, "1-restore");
  await page.setViewportSize(PHONE);
  await dialog.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Reserved");
  await expect(page.getByText("Restored and reserved")).toBeVisible();
  expect(await status(orderId)).toBe("booked");
  await expect(page.getByText("Kept money counts again").first()).toBeVisible();
  await look(page, "1-restored");
  await page.setViewportSize(PHONE);

  await cancel(orderId);
  for (let n = 0; n < 6; n++) await booked("walk_in", 20 * DAY, 21 * DAY);
  await page.reload();
  await page.getByTestId("main-action").click();
  await expect(dialog).toBeVisible();
  // Nothing was kept after this cancel: nothing is said of it.
  await expect(dialog.getByTestId("restore-kept")).toHaveCount(0);
  await dialog.getByRole("button", { name: "Restore", exact: true }).click();
  await expect(
    page.getByText(
      `${BIKE} isn't free for these dates any more. Nothing was changed.`,
    ),
  ).toBeVisible();
  await look(page, "2-not-free");
  expect(await status(orderId)).toBe("canceled");
});

test("a customer who comes early: asked once more than an hour before, with the way to Change dates; not asked within the hour", async ({
  page,
}) => {
  test.setTimeout(150_000);
  await page.setViewportSize(PHONE);
  await signIn(page);
  const fill = async () => {
    await page.getByTestId("main-action").click();
    const dialog = page.getByRole("dialog");
    await expect(dialog.getByTestId("handover-check")).toHaveAttribute(
      "data-phase",
      "ready",
    );
    await dialog.getByTestId("no-reading").check();
    await dialog.getByTestId("no-reading-reason").fill("odometer broken");
    await dialog.locator('button[type="submit"]').click();
    return dialog;
  };

  const later = await booked("walk_in", 180, 2 * DAY);
  await page.goto(`/${SHOP.slug}/orders/${later}`);
  let dialog = await fill();
  const question = dialog.getByTestId("pickup-early");
  await expect(question).toContainText(
    /The rental starts at .+\. Pick up now\?/,
  );
  await look(page, "3-early");
  await page.setViewportSize(PHONE);
  await question.getByRole("button", { name: "Change dates" }).click();
  await expect(question).toHaveCount(0);
  await expect(page.getByRole("dialog")).toBeVisible();
  await look(page, "4-change-dates");
  await page.setViewportSize(PHONE);
  await page.reload();

  dialog = await fill();
  await question.getByRole("button", { name: "Pick up", exact: true }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");

  const soon = await booked("walk_in", 45, 2 * DAY);
  await page.goto(`/${SHOP.slug}/orders/${soon}`);
  await fill();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
});
