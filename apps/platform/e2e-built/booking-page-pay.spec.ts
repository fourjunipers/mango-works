// Paying when booking on a shop's own page, in a browser against the built app
// at 375 px: the shop chooses a percentage in Settings; pay and come back;
// "Back"; still checking, which turns by itself; too late; a second visit;
// back without having paid; the page switched off meanwhile; a price that moved.
// The app runs with the pretend provider, whose page is nowhere: the browser's
// way there is answered here, and money arrives through the database's own door,
// as our server writes a provider's answer.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Browser, type Page } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { localeCookie } from "../i18n/config";
import { address, ownClientAddress } from "./steps";

const expect = baseExpect.configure({ timeout: 20_000 });
test.describe.configure({ mode: "serial" });

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), name: `Booking pay ${run}`, slug: `booking-pay-${run}` };
const EMAIL = address("booking-pay");
const PASSWORD = `correct horse battery staple ${run}`;
const PHONE = { width: 375, height: 812 };
const PAYMENTS_SECRET = process.env.E2E_BUILT_PAYMENTS_SECRET!;
const ACCOUNT = `acct_${randomBytes(8).toString("hex")}`;
/** Set to a folder to keep pictures of every face, at 375 and 1280 px. */
const SHOTS = process.env.BOOKING_PAY_SHOTS;
const CLICK = "Honda Click 125";
const LAST = "Yamaha Fino, the last one";
const products: Record<string, string> = {};

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  withLocalStackDb(async (c) => (await c.query<T>(text, values)).rows);
test.beforeAll(async () => {
  const secret = process.env.MW_BUILT_APP_BOOKING_SECRET!;
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query(
      `insert into platform_private.server_secrets (name, slot, secret_hash) values ('booking', 2, $1)
       on conflict (name, slot) do update set secret_hash = excluded.secret_hash`,
      [createHash("sha256").update(secret).digest()],
    );
    await c.query(
      `insert into platform_private.server_secrets (name, slot, secret_hash) values ('payments', 2, $1)
       on conflict (name, slot) do update set secret_hash = excluded.secret_hash`,
      [createHash("sha256").update(PAYMENTS_SECRET).digest()],
    );
    await c.query(
      `insert into platform.tenants (id, name, slug, country, currency, locale)
       values ($1, $2, $3, 'TH', 'THB', 'th-TH')`,
      [SHOP.id, SHOP.name, SHOP.slug],
    );
    await c.query(
      `insert into platform.pricing_settings (tenant_id, currency, deposit_mode) values ($1, 'THB', 'per_product')`,
      [SHOP.id],
    );
    const place = (
      await c.query<{ id: string }>(
        `insert into platform.locations (tenant_id, name, is_default, timezone, address, phone, whatsapp)
         values ($1, 'Main', true, 'Asia/Bangkok', '1 Test Road, Bangkok', '+6620000000', '+66800000000') returning id`,
        [SHOP.id],
      )
    ).rows[0].id;
    await c.query(
      `insert into platform.location_hours (tenant_id, location_id, weekday, open, close)
       select $1, $2, d, '09:00', '18:00' from generate_series(0, 6) d`,
      [SHOP.id, place],
    );
    const product = async (name: string, type: string, amount: number, period: string | null, more: { units?: number; cover?: boolean; deposit?: number } = {}) => {
      const id = (
        await c.query<{ id: string }>(
          `insert into platform.products (tenant_id, name, type, vehicle_type, bookable_online, damage_cover, tracking)
           values ($1, $2, $3, $4, $5, $6, $7) returning id`,
          [SHOP.id, name, type, type === "vehicle" ? "motorbike" : null, type === "vehicle", more.cover ?? false, type === "vehicle" ? "unit" : "none"],
        )
      ).rows[0].id;
      products[name] = id;
      for (let n = 0; n < (more.units ?? 0); n++)
        await c.query(`insert into platform.units (tenant_id, product_id, location_id, plate) values ($1, $2, $3, $4)`, [
          SHOP.id, id, place, `BP${n}-${name.slice(0, 8)}`.toUpperCase(),
        ]);
      await c.query(
        `insert into platform.product_pricing (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period, deposit)
         values ($1, $2, $3, 'THB', $4, $5, $6, $7)`,
        [id, SHOP.id, type, period ? "per_period" : "fixed", amount, period, more.deposit ?? null],
      );
      return id;
    };
    await product(CLICK, "vehicle", 26_000, "day", { units: 6, deposit: 200_000 });
    await product(LAST, "vehicle", 30_000, "day", { units: 1, deposit: 200_000 });
    await product("Honda PCX 160", "vehicle", 40_000, "day");
    for (const [name, amount, cover] of [["Damage cover", 10_000, true], ["Bring it to my hotel", 20_000, false]] as const) {
      const extra = await product(name, "service", amount, null, { cover });
      await c.query(
        `insert into platform.product_extras (tenant_id, product_id, extra_product_id, extra_product_type, included_quantity, max_quantity)
         values ($1, $2, $3, 'service', 0, 1)`,
        [SHOP.id, products[CLICK], extra],
      );
    }
    // The owner's tick "Ask where to bring it": only then is there a box for the hotel.
    await c.query("update platform.products set asks_where_to = true where id = $1", [products["Bring it to my hotel"]]);
    await c.query("update platform.tenants set buffer_after_minutes = 0 where id = $1", [SHOP.id]);
    await c.query("update platform.locations set min_notice_hours = 1 where id = $1", [place]);
    await c.query(
      `insert into platform.online_booking_settings (tenant_id, enabled, cancel_text)
       values ($1, true, 'What you paid online is not given back when you cancel.')`,
      [SHOP.id],
    );
    await c.query("commit");
  });
});

test.afterAll(async () => {
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("set local lock_timeout = '5s'");
    await c.query("delete from platform_private.server_secrets where name in ('booking', 'payments') and slot = 2");
    // Audit rows refuse a delete (append-only); a test's own shop may go.
    await c.query("set local session_replication_role = replica");
    await c.query("delete from platform.audit_events where tenant_id = $1", [SHOP.id]);
    await c.query("set local session_replication_role = origin");
    await c.query("delete from platform.tenants where id = $1", [SHOP.id]);
    const users = (await c.query<{ id: string }>(`select id from better_auth."user" where email = $1`, [EMAIL])).rows.map((r) => r.id);
    await c.query(`delete from better_auth.session where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth.account where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [users]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [users]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [users]);
    await c.query("commit");
  });
});

/** Nothing wider than the phone; and pictures at both widths when asked for. */
async function look(page: Page, name: string) {
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);
  if (!SHOTS) return;
  for (const width of [375, 1280]) {
    await page.setViewportSize({ width, height: 812 });
    // As tall as the page, so that a bar at the bottom covers nothing.
    const height = await page.evaluate(() => document.documentElement.scrollHeight);
    await page.setViewportSize({ width, height: Math.max(812, height) });
    await page.waitForTimeout(250);
    await page.screenshot({ path: `${SHOTS}/${name}-${width}.png`, fullPage: true });
  }
  await page.setViewportSize(PHONE);
}
async function inThai(page: Page, name: string) {
  const { hostname } = new URL(page.url());
  const language = (value: string) => page.context().addCookies([{ name: localeCookie, value, domain: hostname, path: "/" }]);
  await language("th");
  await page.reload();
  await look(page, `${name}-th`);
  await language("en");
  await page.reload();
}


let homes = 100;
let calls = 0;
/** A customer's phone. The provider's page is a bare page of this test's. */
async function phone(browser: Browser) {
  const context = await browser.newContext({
    viewport: PHONE,
    locale: "en-GB",
    timezoneId: "Europe/Berlin",
    extraHTTPHeaders: { "x-nf-client-connection-ip": `198.51.100.${++homes}` },
  });
  await context.route("https://pretend.invalid/**", (route) =>
    route.fulfill({ contentType: "text/html", body: "<h1>The payment page</h1>" }),
  );
  return context.newPage();
}
const button = (page: Page, amount: string) => page.getByRole("button", { name: `Pay ${amount} and book` });
const code = (page: Page) => page.locator("[data-code]");

/** Screens 1 and 2 for five days, filled in. */
async function fill(page: Page, bike: string, extras: string[]) {
  await page.goto(`/book/${SHOP.slug}`);
  const first = await page.getByLabel("Pickup").inputValue();
  await page.getByLabel("Return").selectOption(new Date(Date.parse(first) + 5 * 86_400_000).toISOString().slice(0, 10));
  await page.getByRole("link", { name: new RegExp(`${bike} 5 days`) }).click();
  for (const extra of extras) await page.getByLabel(extra).check();
  if (extras.length > 1) await page.getByLabel("Hotel name and address").fill("Hotel Lotus");
  await page.getByLabel("Name", { exact: true }).fill("Anna Berg");
  await page.getByLabel("Phone").fill(`+49 171 ${String(Date.now()).slice(-6)}${++calls % 10}`);
  await page.getByLabel("Email").fill("anna@example.test");
}
type Sent = { id: string; order_id: string; provider_ref: string; amount: string; closes_at: string; return_to: string; back_to: string };
/** To the payment page, and what our server asked for there. */
async function pay(page: Page, amount: string): Promise<Sent> {
  await button(page, amount).click();
  await expect(page.getByRole("heading", { name: "The payment page" })).toBeVisible();
  const [sent] = await rows<Sent>(
    `select id, order_id, provider_ref, amount::text, closes_at::text, sent ->> 'return_to' as return_to, sent ->> 'back_to' as back_to
     from platform_private.payment_pages where tenant_id = $1 order by created_at desc limit 1`,
    [SHOP.id],
  );
  return sent;
}
/** The provider's answer about the page, as our server writes it. */
async function heard(sent: Sent, state: "processing" | "paid") {
  const now = new Date().toISOString();
  const amount = Number(sent.amount);
  // The pretend provider in the app knows nothing of this answer: it isn't asked for a minute.
  await rows(
    `update platform_private.booking_page_requests r set looked_at = now() + interval '1 minute'
     from platform.orders o where o.id = $1 and o.tenant_id = r.tenant_id and o.idempotency_key = r.key`,
    [sent.order_id],
  );
  await rows("select public.level_payment($1, $2, clock_timestamp(), $3::jsonb)", [
    PAYMENTS_SECRET,
    sent.id,
    JSON.stringify({
      ref: sent.provider_ref, reference: sent.id, account: ACCOUNT, live: false, kind: "payment", state,
      asked: { amount, currency: "THB" }, openedAt: now, page: { address: null, closesAt: sent.closes_at }, lastRefusal: null,
      payments: state === "paid"
        ? [{ ref: `pay_${randomUUID()}`, amount, currency: "THB", method: "promptpay", paidAt: now, fromHold: false, leftToRefund: amount, refunds: [], disputes: [] }]
        : [],
      hold: null, open: [],
    }),
  ]);
}
const statusOf = async (id: string) =>
  (await rows<{ status: string }>("select status from platform.orders where id = $1", [id]))[0].status;

test("Settings: grey without a payment account; then a percentage, and the page asks for it", async ({ page, browser }) => {
  test.setTimeout(120_000);
  await page.setViewportSize(PHONE);
  await ownClientAddress(page.context());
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
  const choices = page.getByRole("radiogroup", { name: "When booking, the customer pays" });
  const choice = (name: string) => choices.getByRole("radio", { name: new RegExp(`^${name}`) });
  await page.goto(`/${SHOP.slug}/settings/online-booking`);
  await expect(choice("Nothing")).toBeChecked();
  await expect(choice("A percentage")).toBeDisabled();
  await expect(choice("Everything")).toBeDisabled();
  await expect(choices.getByText("Card payments are not set up.")).toHaveCount(2);
  await look(page, "0-settings-not-set-up");

  await rows("select platform_private.set_payment_account($1, 'pretend', $2, false)", [SHOP.id, ACCOUNT]);
  await page.reload();
  await expect(page.getByLabel("Percent (1 to 99)")).toHaveCount(0);
  await expect(page.getByText("A booking is confirmed at once when a bike is free. You confirm nothing.")).toBeVisible();
  await choice("A percentage").check();
  await expect(page.getByText("A booking is confirmed once it is paid. You confirm nothing.")).toBeVisible();
  const percent = page.getByLabel("Percent (1 to 99)");
  await expect(percent).toHaveValue("10");
  await percent.fill("0");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Type a whole number from 1 to 99.")).toBeVisible();
  await percent.fill("10");
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.reload();
  await expect(choice("A percentage")).toBeChecked();
  await expect(percent).toHaveValue("10");
  await look(page, "0-settings");
  await inThai(page, "0-settings");

  const customer = await phone(browser);
  await fill(customer, CLICK, []);
  await expect(button(customer, "฿130")).toBeVisible();
});

test("pay, come back: booked, with what is paid and what is left; and again on a later visit", async ({ browser }) => {
  const page = await phone(browser);
  await fill(page, CLICK, ["Damage cover", "Bring it to my hotel"]);
  await expect(page.getByText("You pay on the next page. The bike is held for you while you pay.")).toBeVisible();
  await look(page, "1-details");
  const sent = await pay(page, "฿160");
  expect(sent.amount).toBe("16000");
  expect(await statusOf(sent.order_id)).toBe("new");
  await heard(sent, "paid");
  await page.goto(sent.return_to);
  await expect(page.getByRole("heading", { name: "Booked" })).toBeVisible();
  await expect(code(page)).toHaveText(/^[A-Z0-9]{6,}$/);
  const sums = page.locator("dl");
  for (const line of ["Paid now฿160", "Rental still to pay฿1,440", "Refundable deposit฿2,000", "Due at pickup฿3,440"])
    await expect(sums).toContainText(line);
  await look(page, "2-booked");
  await inThai(page, "2-booked");
  const shown = (await code(page).textContent())!;
  await page.goto(`/book/${SHOP.slug}`);
  await expect(code(page)).toHaveText(shown);
  await expect(page.locator("dl")).toContainText("Paid now฿160");
  // Nothing of the customer stays on the phone.
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }))).not.toMatch(/Anna|anna@|Lotus/);
  // The server is asked before "Booked" is said: canceled since, it isn't.
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query(`select set_config('request.jwt.claims', '{"role": "service_role"}', true)`);
    await c.query("select platform_private.cancel_reservation($1, $2, null, 'customer', 'customer_request')", [SHOP.id, sent.order_id]);
    await c.query("commit");
  });
  await page.reload();
  await expect(page.getByText("This booking was canceled.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Booked" })).toHaveCount(0);
});

test("Back: nothing is booked, the bike is free, screen 2 is filled in as it was, and the second try is a new booking", async ({ browser }) => {
  const page = await phone(browser);
  await fill(page, LAST, []);
  const first = await pay(page, "฿150");
  await page.goto(first.back_to);
  await expect(page.getByText("Nothing was paid, and nothing is booked.")).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Anna Berg");
  await expect(page.getByLabel("Email")).toHaveValue("anna@example.test");
  await expect(page.getByLabel("Phone")).toHaveValue(/^\+49 171/);
  expect(page.url()).not.toContain("stop=");
  expect(await statusOf(first.order_id)).toBe("canceled");
  await look(page, "3-not-paid");
  const second = await pay(page, "฿150");
  expect(second.order_id).not.toBe(first.order_id);
  expect(await statusOf(second.order_id)).toBe("new");
  await page.goto(second.back_to);
  await expect(page.getByText("Nothing was paid, and nothing is booked.")).toBeVisible();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue("Anna Berg");
  await inThai(page, "3-not-paid");
});

test("the bike is gone at the second try: said so, and nothing is held", async ({ browser }) => {
  const page = await phone(browser);
  await fill(page, LAST, []);
  const first = await pay(page, "฿150");
  await page.goto(first.back_to);
  await expect(button(page, "฿150")).toBeVisible();
  const other = await phone(browser);
  await fill(other, LAST, []);
  const theirs = await pay(other, "฿150");
  await button(page, "฿150").click();
  await expect(page.getByText("Just taken. Somebody was faster.")).toBeVisible();
  await look(page, "4-bike-gone");
  expect(await statusOf(theirs.order_id)).toBe("new");
  await other.goto(theirs.back_to);
  await expect(other.getByText("Nothing was paid, and nothing is booked.")).toBeVisible();
});

test("still checking turns into Booked by itself", async ({ browser }) => {
  const page = await phone(browser);
  await fill(page, CLICK, []);
  const sent = await pay(page, "฿130");
  await heard(sent, "processing");
  await page.goto(sent.return_to);
  await expect(page.getByRole("heading", { name: "We are checking your payment." })).toBeVisible();
  await expect(page.getByText("Please don't pay again.")).toBeVisible();
  await look(page, "5-checking");
  const loads: string[] = [];
  page.on("framenavigated", () => loads.push(page.url()));
  await heard(sent, "paid");
  await expect(code(page)).toBeVisible();
  expect(loads).toEqual([]);
});

test("the money came when the bike was no longer held: too late, and whom to write to", async ({ browser }) => {
  const page = await phone(browser);
  await fill(page, CLICK, []);
  const sent = await pay(page, "฿130");
  for (const text of [
    "update platform.reservations set hold_expires_at = now() - interval '1 minute' where booking_id = $1 and state = 'held'",
    "update platform.orders set hold_expires_at = now() - interval '1 minute' where id = $1",
    "update platform_private.payment_pages set held_until = now() - interval '1 minute' where order_id = $1",
  ])
    await rows(text, [sent.order_id]);
  await heard(sent, "paid");
  await page.goto(sent.return_to);
  await expect(page.getByText("Your payment of ฿130 came too late, and the bike is no longer held.")).toBeVisible();
  await expect(page.getByRole("link", { name: "WhatsApp" })).toBeVisible();
  await look(page, "6-too-late");
  await inThai(page, "6-too-late");
});

test("back without having paid: said so; Go to payment is the same page, Start again lets the bike go", async ({ browser }) => {
  const page = await phone(browser);
  await fill(page, CLICK, []);
  const sent = await pay(page, "฿130");
  await page.goto(sent.return_to);
  await expect(page.getByRole("heading", { name: "Nothing was paid yet" })).toBeVisible();
  await expect(page.getByText("Please don't pay again.")).toHaveCount(0);
  await look(page, "7-waiting");
  await inThai(page, "7-waiting");
  await page.getByRole("button", { name: "Go to payment" }).click();
  await expect(page.getByRole("heading", { name: "The payment page" })).toBeVisible();
  expect(await rows("select id from platform_private.payment_pages where order_id = $1", [sent.order_id])).toHaveLength(1);
  // A later visit says so too.
  await page.goto(`/book/${SHOP.slug}`);
  await expect(page.getByRole("heading", { name: "Nothing was paid yet" })).toBeVisible();
  await page.getByRole("button", { name: "Start again" }).click();
  await expect(page.getByText("Nothing was paid, and nothing is booked.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Nothing was paid yet" })).toHaveCount(0);
  expect(await statusOf(sent.order_id)).toBe("canceled");
});

test("the shop switches its page off meanwhile: who paid sees Booked, who didn't sees that; nobody else sees a page", async ({ browser }) => {
  const on = (value: boolean) => rows("update platform.online_booking_settings set enabled = $2 where tenant_id = $1", [SHOP.id, value]);
  const page = await phone(browser);
  await fill(page, CLICK, []);
  const paid = await pay(page, "฿130");
  const other = await phone(browser);
  await fill(other, CLICK, []);
  const left = await pay(other, "฿130");
  await on(false);
  try {
    await heard(paid, "paid");
    await page.goto(paid.return_to);
    await expect(page.getByRole("heading", { name: SHOP.name })).toBeVisible();
    await expect(code(page)).toBeVisible();
    await other.goto(left.back_to);
    await expect(other.getByText("Nothing was paid, and nothing is booked.")).toBeVisible();
    await expect(other.getByRole("link", { name: "WhatsApp" })).toBeVisible();
    await look(other, "8-page-off-not-paid");
    expect(await statusOf(left.order_id)).toBe("canceled");
    const nobody = await phone(browser);
    expect((await nobody.goto(`/book/${SHOP.slug}?paid=${randomUUID()}`))?.status()).toBe(404);
  } finally {
    await on(true);
  }
});

test("what is paid now moved while the page was open: said, nothing booked, then taken", async ({ browser }) => {
  const share = (pay: string, bp: number | null) =>
    rows("update platform.online_booking_settings set pay_now = $2, pay_share_bp = $3 where tenant_id = $1", [SHOP.id, pay, bp]);
  // The tests before this one booked ten times: with "Nothing" that is a shop's day.
  await rows("update platform_private.booking_page_requests set created_at = created_at - interval '2 days' where tenant_id = $1", [SHOP.id]);
  const orders = async () => (await rows("select id from platform.orders where tenant_id = $1", [SHOP.id])).length;
  const page = await phone(browser);
  await fill(page, CLICK, []);
  await expect(button(page, "฿130")).toBeVisible();
  const before = await orders();
  try {
    await share("share", 5000);
    await button(page, "฿130").click();
    await expect(page.getByText("The price is now ฿1,300, and you pay ฿650 of it now.")).toBeVisible();
    await expect(button(page, "฿650")).toBeVisible();
    await look(page, "9-price-moved");
    await share("nothing", null);
    await button(page, "฿650").click();
    await expect(page.getByText("The price is now ฿1,300. Nothing is booked yet. Press Book to take it.")).toBeVisible();
    expect(await orders()).toBe(before);
    await page.getByRole("button", { name: "Book", exact: true }).click();
    await expect(code(page)).toBeVisible();
    expect(await orders()).toBe(before + 1);
  } finally {
    await share("share", 1000);
  }
});

test("the shop: its orders list says when the page is full, and Settings when nobody can pay any more", async ({ page }) => {
  await page.setViewportSize(PHONE);
  await ownClientAddress(page.context());
  await page.goto("/login");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page).not.toHaveURL(/login/);
  const full = page.getByText("The booking page is full: 10 unpaid bookings");
  await page.goto(`/${SHOP.slug}/orders`);
  await expect(page.getByRole("heading", { name: "Orders" })).toBeVisible();
  await expect(full).toHaveCount(0);
  // Ten held bookings, copied from one there is: only their number matters here.
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("set local session_replication_role = replica");
    await c.query("update platform.orders set hold_expires_at = now() - interval '1 minute' where tenant_id = $1 and status = 'new'", [SHOP.id]);
    await c.query(
      `insert into platform.orders select (jsonb_populate_record(o, jsonb_build_object(
         'id', gen_random_uuid(), 'idempotency_key', gen_random_uuid(), 'status', 'new', 'number', null,
         'code', 'FULLA' || substr('ABCDEFGHJK', n, 1), 'hold_expires_at', now() + interval '30 minutes',
         'canceled_at', null, 'cancelled_by', null, 'cancel_reason', null))).*
       from platform.orders o, generate_series(1, 10) n
       where o.id = (select id from platform.orders where tenant_id = $1 and channel = 'booking_page' order by created_at limit 1)`,
      [SHOP.id],
    );
    await c.query("commit");
  });
  await page.reload();
  await expect(full).toBeVisible();
  await look(page, "10-orders-full");
  await rows("update platform.orders set hold_expires_at = now() - interval '1 minute' where tenant_id = $1 and status = 'new'", [SHOP.id]);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Orders" })).toBeVisible();
  await expect(full).toHaveCount(0);

  const ended = page.getByRole("alert").filter({ hasText: "Nobody can book on your page now" });
  await page.goto(`/${SHOP.slug}/settings/online-booking`);
  await expect(page.getByRole("radiogroup", { name: "When booking, the customer pays" })).toBeVisible();
  await expect(ended).toHaveCount(0);
  // An account can't be ended while a page is open there.
  await rows(
    `update platform_private.payment_pages
     set state = 'expired', asked_at = now(), provider_ref = coalesce(provider_ref, id::text)
     where tenant_id = $1 and (state is null or state in ('awaiting_customer', 'processing'))`,
    [SHOP.id],
  );
  await rows("update platform_private.payment_accounts set ended_at = now() where tenant_id = $1", [SHOP.id]);
  await page.reload();
  await expect(ended).toBeVisible();
  await look(page, "11-settings-account-ended");
  await inThai(page, "11-settings-account-ended");
});
