// A shop's own booking page (/book/<shop>) and Settings › Online booking, in a
// browser against the built app: the way through at 375 px, two phones and
// one last bike, a lost answer, a price that moves, and a marked word typed
// into every field that must be in no address, no log and no stranger's
// answer. The shop is made here, as the stack's owner, and taken away after.
import { createHash, randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Browser, type Page } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { localeCookie } from "../i18n/config";
import { address, ownClientAddress } from "./steps";

const expect = baseExpect.configure({ timeout: 15_000 });
test.describe.configure({ mode: "serial" });

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), name: `Booking page ${run}`, slug: `booking-page-${run}` };
const EMAIL = address("booking-page");
const PASSWORD = `correct horse battery staple ${run}`;
const PHONE = { width: 375, height: 812 };
/** Set to a folder to keep pictures of every screen, at 375 and 1280 px. */
const SHOTS = process.env.BOOKING_PAGE_SHOTS;
const CLICK = "Honda Click 125";
const LAST = "Yamaha Fino, the last one";
const CANCEL = "Cancel free of charge until 24 hours before pickup: write to us.";
const WORD = "quittenbrot";
const products: Record<string, string> = {};
/** The owner, signed in by the first test. */
let signedIn: Awaited<ReturnType<ReturnType<Page["context"]>["storageState"]>>;

/**
 * An invented drawing of a bike, on nobody's photo and like no maker's, with
 * the grain of a phone's photo so that it weighs what a photo weighs.
 */
async function drawing(browser: Browser, colour: string) {
  const page = await browser.newPage({ viewport: { width: 1600, height: 1200 } });
  await page.setContent(`<body style="margin:0"><svg width="1600" height="1200" viewBox="0 0 400 300">
    <filter id="g"><feTurbulence baseFrequency="0.9" numOctaves="3" seed="4"/><feColorMatrix values="0 0 0 0 .5 0 0 0 0 .5 0 0 0 0 .5 0 0 0 .35 0"/></filter>
    <filter id="l"><feTurbulence baseFrequency="0.05" numOctaves="4" seed="9"/><feColorMatrix values="0 0 0 0 .2 .4 0 0 0 .3 0 0 0 0 .15 0 0 0 .8 0"/></filter>
    <rect width="400" height="300" fill="#bcd6e6"/><rect y="90" width="400" height="110" filter="url(#l)"/>
    <rect y="200" width="400" height="100" fill="#a89f94"/>
    <g fill="none" stroke="#222" stroke-width="11"><circle cx="110" cy="205" r="36"/><circle cx="290" cy="205" r="36"/></g>
    <g fill="#999"><circle cx="110" cy="205" r="13"/><circle cx="290" cy="205" r="13"/></g>
    <path d="M110 205 L150 150 L235 150 L262 100 L290 205" fill="none" stroke="#444" stroke-width="8"/>
    <path d="M85 160 Q120 125 175 148 L225 150 Q240 110 262 95 L276 150 Q262 200 215 205 L150 205 Q140 170 85 160Z" fill="${colour}"/>
    <path d="M100 138 Q150 118 200 138 L196 150 L108 150Z" fill="#2b2b2b"/><path d="M245 88 L285 82" stroke="#222" stroke-width="7"/><circle cx="279" cy="112" r="10" fill="#fff8d8"/>
    <rect width="400" height="300" filter="url(#g)"/></svg>`);
  const picture = await page.screenshot({ type: "png" });
  await page.close();
  return picture;
}

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  withLocalStackDb(async (c) => (await c.query<T>(text, values)).rows);
const orders = async () =>
  (await rows<{ n: number }>("select count(*)::int n from platform.orders where tenant_id = $1", [SHOP.id]))[0].n;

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
    await product(CLICK, "vehicle", 26_000, "day", { units: 9, deposit: 200_000 });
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
    await c.query("commit");
  });
});

test.afterAll(async () => {
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("set local lock_timeout = '5s'");
    await c.query("delete from platform_private.server_secrets where name = 'booking' and slot = 2");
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

/** A customer's phone: their own browser and their own internet address. */
let homes = 0;
async function phone(browser: Browser, home = ++homes) {
  const context = await browser.newContext({
    viewport: PHONE,
    locale: "en-GB",
    timezoneId: "Europe/Berlin",
    extraHTTPHeaders: { "x-nf-client-connection-ip": `198.51.100.${home}` },
    serviceWorkers: "allow",
  });
  return context.newPage();
}
const open = (page: Page) => page.goto(`/book/${SHOP.slug}`);
let calls = 0;
const newPhone = () => `+49 171 ${String(Date.now()).slice(-6)}${++calls % 10}`;
async function details(page: Page, { name = "Anna Berg", tel = newPhone(), email = "anna@example.test" } = {}) {
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Phone").fill(tel);
  await page.getByLabel("Email").fill(email);
}
const book = (page: Page) => page.getByRole("button", { name: "Book", exact: true });
const code = (page: Page) => page.locator("[data-code]");

test("Settings › Online booking: off until saved with a time between and a notice; the address; the page follows", async ({ page, browser }) => {
  test.setTimeout(120_000);
  const customer = await phone(browser);
  await open(customer);
  await expect(customer.getByRole("heading", { name: "Page not found" })).toBeVisible();
  await look(customer, "0-off");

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
  await page.goto(`/${SHOP.slug}/settings/online-booking`);
  const on = page.getByLabel("Take bookings online");
  await expect(on).not.toBeChecked();
  await expect(page.getByLabel("Address of the page")).toHaveValue(new RegExp(`/book/${SHOP.slug}$`));
  await expect(page.getByLabel("Time between online bookings (hours)")).toHaveValue("24");
  await expect(page.getByLabel("Minimum notice (hours)")).toHaveValue("24");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await page.getByRole("button", { name: "Copy" }).click();
  await expect(page.getByText("Copied.")).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toContain(`/book/${SHOP.slug}`);
  await look(page, "4-settings");
  await inThai(page, "4-settings");

  await on.check();
  await page.getByLabel("What your page says about canceling").fill(CANCEL);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByText("Saved", { exact: true })).toBeVisible();
  await page.reload();
  await expect(on).toBeChecked();
  await expect(page.getByLabel("What your page says about canceling")).toHaveValue(CANCEL);

  await open(customer);
  await expect(customer.getByRole("heading", { name: SHOP.name })).toBeVisible();
  signedIn = await page.context().storageState();
});

test("a bike's photo and \"Ask where to bring it\": the owner sets them, the customer sees them", async ({ browser }) => {
  test.setTimeout(120_000);
  const context = await browser.newContext({ storageState: signedIn, viewport: PHONE, locale: "en-GB" });
  await ownClientAddress(context);
  const owner = await context.newPage();
  const customer = await phone(browser);
  const pictures = customer.locator("img");
  const twoBikes = async () => {
    await open(customer);
    await customer.getByLabel("How many bikes").selectOption("2");
    await customer.getByRole("link", { name: new RegExp(CLICK) }).filter({ hasText: "2 bikes" }).click();
    await customer.getByLabel("Bring it to my hotel").check();
  };

  // Nothing set yet: no picture, no gap for one, and no hotel; once with each bike.
  await open(customer);
  await expect(customer.getByRole("link", { name: new RegExp(CLICK) })).toBeVisible();
  await expect(pictures).toHaveCount(0);
  await twoBikes();
  await expect(customer.getByLabel("Hotel name and address")).toHaveCount(0);
  await expect(customer.getByText("With each bike.")).toHaveCount(2);
  await expect(customer.locator("label", { hasText: "Bring it to my hotel" })).toContainText("฿400");

  await owner.goto(`/${SHOP.slug}/products/${products["Bring it to my hotel"]}`);
  const tick = owner.getByLabel("Ask where to bring it");
  await expect(tick).not.toBeChecked();
  await expect(owner.getByText("Until you tick it, the page asks for no hotel.")).toBeVisible();
  await owner.getByLabel("This is damage cover").check();
  await tick.check();
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner.getByText("Damage cover isn't brought anywhere. Tick only one of the two.")).toBeVisible();
  await owner.getByLabel("This is damage cover").uncheck();
  await tick.check();
  await owner.getByRole("button", { name: "Save", exact: true }).click();
  await expect(owner.getByText("Saved", { exact: true })).toBeVisible();
  await owner.reload();
  await expect(tick).toBeChecked();
  await look(owner, "6-tick");
  await inThai(owner, "6-tick");

  // One delivery for two bikes: 200, not 400.
  await twoBikes();
  await expect(customer.getByLabel("Hotel name and address")).toBeVisible();
  await expect(customer.locator("label", { hasText: "Bring it to my hotel" })).toContainText("Once for the whole booking.");
  await expect(customer.locator("label", { hasText: "Bring it to my hotel" })).toContainText("฿200");
  await look(customer, "2-details-two-bikes");

  // The photo.
  await owner.goto(`/${SHOP.slug}/products/${products[CLICK]}`);
  await expect(owner.getByText("No photo yet.")).toBeVisible();
  await look(owner, "5-no-photo");
  const choose = (name: string, buffer: Buffer) =>
    owner.locator('input[type="file"]').setInputFiles({ name, mimeType: "image/png", buffer });
  await choose("bike.png", Buffer.from("<html>not a photo</html>"));
  await expect(owner.getByText("That is not a photo.")).toBeVisible();
  await choose("bike.png", await drawing(browser, "#c8372d"));
  await expect(owner.getByText("Photo saved.")).toBeVisible();
  await expect(owner.getByRole("img", { name: `Photo of ${CLICK}` })).toBeVisible();
  await look(owner, "5-photo");
  await inThai(owner, "5-photo");
  const [kept] = await rows<{ small: number; large: number; version: string }>(
    "select octet_length(small) small, octet_length(large) large, version from platform.product_photos where product_id = $1",
    [products[CLICK]],
  );
  console.log(`one photo: ${kept.small} bytes in the list, ${kept.large} on the second screen`);
  expect(kept.large).toBeLessThanOrEqual(100 * 1024);

  // Its address: kept for a year, gone with the photo, and a bare 404 for all else.
  const at = (file: string, shop = SHOP.slug, version = kept.version) => `/book/${shop}/photo/${version}/${file}`;
  await open(customer);
  await expect(pictures).toHaveCount(1);
  await expect(pictures).toHaveAttribute("src", at("small.jpg"));
  const got = await customer.request.get(at("large.jpg"));
  expect(got.headers()).toMatchObject({ "content-type": "image/jpeg", "cache-control": "private, max-age=31536000, immutable", "netlify-cdn-cache-control": "public, max-age=3600" });
  expect((await got.body()).length).toBe(kept.large);
  const none = async (path: string) => {
    const answer = await customer.request.get(path);
    return [answer.status(), (await answer.body()).length, answer.headers()["cache-control"], answer.headers()["netlify-cdn-cache-control"], answer.headers()["content-type"]];
  };
  const missing = await none(at("small.jpg", "no-such-shop"));
  expect(missing.slice(0, 4)).toEqual([404, 0, "no-store", "no-store"]);
  expect(await none(at("small.jpg", SHOP.slug, "0".repeat(64)))).toEqual(missing);
  expect(await none(`${at("small.jpg")}?x=1`)).toEqual(missing);
  await rows("update platform.products set bookable_online = false where id = $1", [products[CLICK]]);
  expect(await none(at("small.jpg"))).toEqual(missing);
  await rows("update platform.products set bookable_online = true where id = $1", [products[CLICK]]);

  await customer.getByRole("link", { name: new RegExp(CLICK) }).click();
  const large = customer.getByRole("img", { name: CLICK });
  await expect(large).toHaveAttribute("src", at("large.jpg"));
  await expect.poll(() => large.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(1200);

  // Another photo has another address.
  await choose("other.png", await drawing(browser, "#2d6fc8"));
  await expect.poll(async () => (await none(at("small.jpg")))[0]).toBe(404);
  await open(customer);
  await expect(pictures).not.toHaveAttribute("src", at("small.jpg"));
  await look(customer, "1-bikes-photo");

  // Twenty bikes on a phone: what the list loads.
  const twenty = `Twenty ${run}`;
  await rows(
    `with made as (
       insert into platform.products (tenant_id, name, type, vehicle_type, bookable_online, tracking)
       select $1, $3 || ' ' || n, 'vehicle', 'motorbike', true, 'unit' from generate_series(1, 20) n returning id, name),
     priced as (
       insert into platform.product_pricing (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period)
       select id, $1, 'vehicle', 'THB', 'per_period', 25000, 'day' from made)
     insert into platform.product_photos (product_id, tenant_id, small, large)
     select m.id, $1, h.small || convert_to(m.name, 'UTF8'), h.large from made m, platform.product_photos h where h.product_id = $2`,
    [SHOP.id, products[CLICK], twenty],
  );
  const reader = await phone(browser);
  const loads: { photo: boolean; bytes: Promise<number> }[] = [];
  reader.on("requestfinished", (request) =>
    loads.push({
      photo: request.url().includes("/photo/"),
      bytes: request.sizes().then((s) => s.responseBodySize + s.responseHeadersSize, () => 0),
    }),
  );
  const weigh = async (photo: boolean) =>
    Math.round((await Promise.all(loads.filter((l) => l.photo === photo).map((l) => l.bytes))).reduce((a, b) => a + b, 0) / 1024);
  await open(reader);
  await reader.waitForLoadState("networkidle");
  const atOnce = [loads.filter((l) => l.photo).length, await weigh(true)];
  await reader.getByRole("list", { name: "Bikes" }).locator("li").last().scrollIntoViewIfNeeded();
  await expect.poll(() => loads.filter((l) => l.photo).length).toBe(21);
  const photos = await weigh(true);
  console.log(`a list of 21 photos: ${atOnce[0]} (${atOnce[1]} KB) at once, all ${photos} KB; the rest of the page ${await weigh(false)} KB`);
  expect(photos).toBeLessThanOrEqual(21 * 21);
  await look(reader, "1-twenty-bikes");
  await rows("delete from platform.products where tenant_id = $1 and name like $2 || ' %'", [SHOP.id, twenty]);

  owner.on("dialog", (dialog) => void dialog.accept());
  await owner.getByRole("button", { name: "Take the photo away" }).click();
  await expect(owner.getByText("Photo taken away.")).toBeVisible();
  await owner.goto(`/${SHOP.slug}/products/${products[CLICK]}?tab=history`);
  for (const line of ["added a photo to this product", "changed the photo of this product", "took away the photo of this product"])
    await expect(owner.getByText(line)).toBeVisible();
  await open(customer);
  await expect(pictures).toHaveCount(0);
  // For the pictures of the screens that follow.
  await owner.goto(`/${SHOP.slug}/products/${products[CLICK]}`);
  await choose("bike.png", await drawing(browser, "#c8372d"));
  await expect(owner.getByText("Photo saved.")).toBeVisible();
  await context.close();
});

test("the way through: when and which bike, extras and details, booked; nothing of it in the address, the page or the phone's store", async ({ browser }) => {
  test.setTimeout(120_000);
  const page = await phone(browser);
  const asked: string[] = [];
  page.on("request", (r) => asked.push(`${r.url()} ${JSON.stringify(r.headers())}`));
  const consoleLines: string[] = [];
  page.on("console", (line) => consoleLines.push(line.text()));
  const html = await (await open(page))!.text();
  // Only the page's own words, and never how many.
  expect(html).not.toMatch(/Mechanic|"NewOrder|available|"stock"/);
  // Nor the staff app's own "install me".
  expect(html).not.toMatch(/rel="manifest"|apple-mobile-web-app/);

  await expect(page.getByText("Not free")).toBeVisible();
  await expect(page.getByRole("link", { name: "Ask on WhatsApp" }).first()).toHaveAttribute("href", "https://wa.me/66800000000");
  // The second day: with a day of notice the first one starts later than ten
  // whenever it is past ten in Bangkok now.
  const second = await page.getByLabel("Pickup").locator("option").nth(1).getAttribute("value");
  await page.getByLabel("Pickup").selectOption(second);
  await page.getByLabel("Time").first().selectOption("10:00");
  await expect(page.getByLabel("Time").first()).toHaveValue("10:00");
  const returns = page.getByLabel("Return");
  // Five days: the pickup's day is tomorrow or later, the return five on.
  const first = await page.getByLabel("Pickup").inputValue();
  const fifth = new Date(Date.parse(first) + 5 * 86_400_000).toISOString().slice(0, 10);
  await returns.selectOption(fifth);
  await expect(page.getByRole("link", { name: `${CLICK} 5 days ฿1,300` })).toBeVisible();
  await page.getByLabel("Time").nth(1).selectOption("11:00");
  await expect(page.getByRole("link", { name: "Return by 10:00 and pay 5 days instead of 6." })).toBeVisible();
  await look(page, "1-bikes");
  await page.getByRole("link", { name: "Return by 10:00 and pay 5 days instead of 6." }).click();
  await page.getByRole("link", { name: `${CLICK} 5 days ฿1,300` }).click();

  await expect(page.getByText(CANCEL)).toBeVisible();
  await expect(page.getByText("Please bring your passport and your driving licence.")).toBeVisible();
  await expect(page.getByLabel("Hotel name and address")).toHaveCount(0);
  await page.getByLabel("Damage cover").check();
  await page.getByLabel("Bring it to my hotel").check();
  await expect(page.getByText("฿1,600")).toBeVisible();
  await expect(page.getByText("Due at pickup฿3,600")).toBeVisible();
  await look(page, "2-details");
  await book(page).click();
  await expect(page.getByText("Write the hotel's name and address.")).toBeVisible();
  await expect(page.getByLabel("Hotel name and address")).toBeFocused();
  await look(page, "2-details-missing");
  await details(page, { name: `${WORD} name`, email: `${WORD}@example.test`, tel: "0171 1234567" });
  await page.getByLabel("Hotel name and address").fill(`${WORD} hotel`);
  await book(page).click();
  await expect(page.getByText("Start with + and your country code, for example +49 171 1234567.")).toBeVisible();
  await page.getByLabel("Phone").fill(newPhone());

  // Another bike looked at in between: what was typed is still there.
  await page.getByRole("link", { name: "Other bikes and times" }).click();
  await page.getByRole("link", { name: new RegExp(CLICK) }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(`${WORD} name`);
  await page.getByLabel("Bring it to my hotel").check();
  await page.getByLabel("Damage cover").check();
  const before = await orders();
  await book(page).click();
  await expect(page.getByRole("heading", { name: "Booked" })).toBeVisible();
  await expect(code(page)).toHaveText(/^[A-Z0-9]{6,}$/);
  const shown = (await code(page).textContent())!;
  expect(await orders()).toBe(before + 1);
  const [made] = await rows<{ number: string; status: string; name: string; hotel: string }>(
    `select o.number::text, o.status, c.full_name as name, c.local_address as hotel from platform.orders o
     join platform.customers c on c.id = o.customer_id where o.tenant_id = $1 and o.code = $2`,
    [SHOP.id, shown],
  );
  expect(made).toMatchObject({ status: "booked", name: `${WORD} name`, hotel: `${WORD} hotel` });
  await expect(page.getByText("Due at pickup฿3,600")).toBeVisible();
  await look(page, "3-booked");

  // The marked word: in no address, no header, no console line, nothing kept.
  expect(asked.filter((line) => line.includes(WORD))).toEqual([]);
  expect(consoleLines.join("\n")).not.toContain(WORD);
  expect(page.url()).not.toContain(WORD);
  expect(await page.evaluate(() => JSON.stringify({ ...localStorage, ...sessionStorage }) + document.cookie)).not.toContain(WORD);
  expect(await page.evaluate(async () => (await navigator.serviceWorker.getRegistrations()).length)).toBe(0);

  // Opened again: the code once more, on top. A stranger sees nothing of it.
  await open(page);
  await expect(code(page)).toHaveText(shown);
  await look(page, "3-booked-again");
  const stranger = await phone(browser);
  const theirs = await (await open(stranger))!.text();
  expect(theirs).not.toContain(WORD);
  expect(theirs).not.toContain(shown);
  await expect(code(stranger)).toHaveCount(0);
  await inThai(stranger, "1-bikes");
  await stranger.getByRole("link", { name: new RegExp(CLICK) }).click();
  await expect(book(stranger)).toBeVisible();
  await inThai(stranger, "2-details");
});

test("two phones, one last bike: one booking; the other hears so and keeps what was typed", async ({ browser }) => {
  const [a, b] = await Promise.all([phone(browser), phone(browser)]);
  for (const page of [a, b]) {
    await open(page);
    await page.getByRole("link", { name: new RegExp(LAST) }).click();
    await details(page, { name: "Two Phones" });
  }
  const before = await orders();
  await Promise.all([book(a).click(), book(b).click()]);
  for (const page of [a, b]) await expect(code(page).or(page.getByText("Just taken."))).toBeVisible();
  expect(await orders()).toBe(before + 1);
  expect(await rows("select 1 from platform.customers where tenant_id = $1 and full_name = 'Two Phones'", [SHOP.id])).toHaveLength(1);
  const loser = (await code(a).count()) === 0 ? a : b;
  await expect(loser.getByLabel("Name", { exact: true })).toHaveValue("Two Phones");
  await look(loser, "2-just-taken");
  await loser.getByRole("link", { name: "See other bikes and times" }).click();
  await loser.getByRole("link", { name: new RegExp(CLICK) }).click();
  await expect(loser.getByLabel("Name", { exact: true })).toHaveValue("Two Phones");
});

test("a lost answer: said honestly, the boxes are locked, and Book again sends the same and finds the same booking", async ({ browser }) => {
  const page = await phone(browser);
  await open(page);
  await page.getByRole("link", { name: new RegExp(CLICK) }).click();
  await details(page);
  const before = await orders();
  const sent: (string | null)[] = [];
  await page.route(`**/book/${SHOP.slug}**`, async (route) => {
    if (route.request().method() !== "POST") return route.continue();
    sent.push(route.request().postData());
    await route.fetch();
    await route.abort();
  });
  await book(page).click();
  await expect(page.getByText("We don't know yet whether your booking arrived.")).toBeVisible();
  await look(page, "2-no-answer");
  expect(await orders()).toBe(before + 1);
  // Nothing to change, nowhere to go: one button.
  const locked = async () => {
    for (const box of ["Name", "Phone", "Email"]) await expect(page.getByLabel(box, { exact: true })).toBeDisabled();
    for (const tick of await page.getByRole("checkbox").all()) await expect(tick).toBeDisabled();
    await expect(page.getByRole("button")).toHaveCount(1);
    await expect(page.locator("main").getByRole("link")).toHaveCount(0);
  };
  await locked();
  // Lost a second time, and after Back and forward too.
  await book(page).click();
  await expect.poll(() => sent.length).toBe(2);
  await expect(page.getByText("We don't know yet whether your booking arrived.")).toBeVisible();
  expect(sent[1]).toBe(sent[0]);
  await page.goBack();
  await expect(page.getByLabel("Pickup")).toBeVisible();
  await page.goForward();
  await expect(page.getByText("We don't know yet whether your booking arrived.")).toBeVisible();
  await locked();
  await expect(page.getByLabel("Email")).toHaveValue("anna@example.test");
  await page.unroute(`**/book/${SHOP.slug}**`);
  await book(page).click();
  await expect(code(page)).toBeVisible();
  expect(await orders()).toBe(before + 1);
});

test("the price moves while the customer types: the new one is shown, nothing is booked until Book is pressed again", async ({ browser }) => {
  const page = await phone(browser);
  await open(page);
  await page.getByRole("link", { name: new RegExp(CLICK) }).click();
  await details(page);
  const before = await orders();
  await rows("update platform.product_pricing set price_amount = 28000 where product_id = $1", [products[CLICK]]);
  await book(page).click();
  await expect(page.getByText("The price is now ฿280.")).toBeVisible();
  await look(page, "2-new-price");
  expect(await orders()).toBe(before);
  await expect(page.locator("dl").getByText("฿280")).toBeVisible();
  await book(page).click();
  await expect(code(page)).toBeVisible();
  expect(await orders()).toBe(before + 1);
});

test("\"Ask where to bring it\" is ticked while the customer has the page open: Book says what is new and asks for the hotel", async ({ browser }) => {
  const tick = (on: boolean) =>
    rows("update platform.products set asks_where_to = $2 where id = $1", [products["Bring it to my hotel"], on]);
  const hotel = (page: Page) => page.getByLabel("Hotel name and address");

  // One bike: the price stays the same, and only the hotel is missing.
  await tick(false);
  const one = await phone(browser);
  await open(one);
  await one.getByRole("link", { name: new RegExp(CLICK) }).click();
  await details(one);
  await one.getByLabel("Bring it to my hotel").check();
  await expect(hotel(one)).toHaveCount(0);
  await tick(true);
  const before = await orders();
  await book(one).click();
  await expect(hotel(one)).toBeFocused();
  await expect(one.getByText("Write the hotel's name and address.")).toBeVisible();
  await expect(one.getByLabel("Bring it to my hotel")).toBeChecked();
  await expect(one.getByLabel("Name", { exact: true })).toHaveValue("Anna Berg");
  expect(await orders()).toBe(before);
  await hotel(one).fill("Hotel Lotus");
  await book(one).click();
  await expect(code(one)).toBeVisible();

  // Two bikes: 400 becomes 200. The new price and the box, both at once.
  await tick(false);
  const two = await phone(browser);
  await open(two);
  await two.getByLabel("How many bikes").selectOption("2");
  await two.getByRole("link", { name: new RegExp(CLICK) }).filter({ hasText: "2 bikes" }).click();
  await details(two);
  await two.getByLabel("Bring it to my hotel").check();
  await expect(two.locator("dl").getByText("฿960")).toBeVisible();
  await tick(true);
  await book(two).click();
  await expect(two.getByText("The price is now ฿760.")).toBeVisible();
  await expect(two.locator("dl").getByText("฿760")).toBeVisible();
  await expect(hotel(two)).toBeVisible();
  await look(two, "2-new-price-and-hotel");
  expect(await orders()).toBe(before + 1);
  await hotel(two).fill("Hotel Lotus");
  await book(two).click();
  await expect(code(two)).toBeVisible();
  expect(await orders()).toBe(before + 2);
});

test("the address typed by hand: closed hours, another shop's bike, a wrong shop", async ({ browser }) => {
  const page = await phone(browser);
  await page.goto(`/book/${SHOP.slug}?from=2020-01-01T03:00&to=x&n=9&bike=${randomUUID()}`);
  await expect(page.getByText("This bike isn't free for this time any more.")).toBeVisible();
  await expect(page.getByLabel("Pickup")).not.toHaveValue(/^2020/);
  await expect(page.getByLabel("How many bikes")).toHaveValue("1");
  expect((await page.goto("/book/no-such-shop"))!.status()).toBe(404);
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});
