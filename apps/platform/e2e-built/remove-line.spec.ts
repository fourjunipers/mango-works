// The X at the end of a line on the order page (one-order-page.md, part I),
// in a browser against the built app, on a phone (375) and a desktop (1280):
// the rows of 19.3 with Click ฿750 and CB500X ฿3,300, deposits ฿2,000 and
// ฿5,000. The shop is made here and taken away after.
import { randomInt, randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Page, type Route } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { address, ownClientAddress } from "./steps";

const expect = baseExpect.configure({ timeout: 15_000 });

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), slug: `line-${run}` };
const CLICK = `Honda Click ${run}`;
const CB = `Honda CB500X ${run}`;
const HELMET = `Helmet ${run}`;
/** Free with the Click. */
const FREE = `Free helmet ${run}`;
const EMAIL = address("line");
const PASSWORD = `correct horse battery staple ${run}`;
const WIDTHS = [375, 1280];
/** Set to a folder to keep pictures. */
const SHOTS = process.env.LINE_SHOTS;
let userId = "";
let cookies: Awaited<ReturnType<ReturnType<Page["context"]>["cookies"]>> = [];

const thb = (baht: number) => baht * 100;
const rows = <T extends object>(text: string, values: unknown[] = []) =>
  withLocalStackDb(async (c) => (await c.query<T>(text, values)).rows);

// A button that isn't there is said within seconds.
test.use({ actionTimeout: 20_000 });

test.beforeAll(async () => {
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query(
      `insert into platform.tenants (id, name, slug, country, currency, locale)
       values ($1, 'Demo Scooters', $2, 'TH', 'THB', 'th-TH')`,
      [SHOP.id, SHOP.slug],
    );
    const place = await c.query<{ id: string }>(
      `insert into platform.locations (tenant_id, name, is_default, timezone)
       values ($1, 'Sukhumvit 22', true, 'Asia/Bangkok') returning id`,
      [SHOP.id],
    );
    // Three days: ฿750, ฿3,300 and ฿150 for one helmet.
    const ids = new Map<string, string>();
    for (const [name, type, day, deposit] of [
      [CLICK, "vehicle", 250, 2000],
      [CB, "vehicle", 1100, 5000],
      [HELMET, "gear", 50, null],
      [FREE, "gear", 50, null],
    ] as const) {
      const [{ id }] = (
        await c.query<{ id: string }>(
          `insert into platform.products (tenant_id, name, type, vehicle_type)
           values ($1, $2, $3, $4) returning id`,
          [SHOP.id, name, type, type === "vehicle" ? "motorbike" : null],
        )
      ).rows;
      ids.set(name, id);
      for (let n = 1; n <= 24; n++)
        await c.query(
          `insert into platform.units (tenant_id, product_id, location_id, product_type, ${type === "vehicle" ? "plate" : "label"})
           values ($1, $2, $3, $4, $5)`,
          [SHOP.id, id, place.rows[0].id, type, `${name[7]}${run.slice(0, 4)}-${n}`.toUpperCase()],
        );
      await c.query(
        `insert into platform.product_pricing
           (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period, deposit)
         values ($1, $2, $3, 'THB', 'per_period', $4, 'day', $5)`,
        [id, SHOP.id, type, thb(day), deposit === null ? null : thb(deposit)],
      );
    }
    await c.query(
      `insert into platform.product_extras (tenant_id, product_id, extra_product_id, extra_product_type, included_quantity)
       values ($1, $2, $3, 'gear', 1)`,
      [SHOP.id, ids.get(CLICK), ids.get(FREE)],
    );
    await c.query(
      `insert into platform.pricing_settings (tenant_id, currency, deposit_mode, deposit_amount)
       values ($1, 'THB', 'per_product', $2)
       on conflict (tenant_id) do update
         set deposit_mode = excluded.deposit_mode, deposit_amount = excluded.deposit_amount`,
      [SHOP.id, thb(2000)],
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
    await c.query("delete from platform.tenants where id = $1", [SHOP.id]);
    const users = (
      await c.query<{ id: string }>(`select id from better_auth."user" where email = $1`, [EMAIL])
    ).rows.map((r) => r.id);
    await c.query(
      `delete from better_auth.verification where identifier like '%' || $1 || '%' or value like '%' || $1 || '%'`,
      [EMAIL],
    );
    for (const table of ["session", "account"])
      await c.query(`delete from better_auth.${table} where "userId" = any($1::uuid[])`, [users]);
    for (const table of ['better_auth."user"', "public.profiles", "platform.users"])
      await c.query(`delete from ${table} where id = any($1::uuid[])`, [users]);
    await c.query("commit");
  });
});

test.beforeEach(async ({ page }) => {
  test.setTimeout(180_000);
  await ownClientAddress(page.context());
  if (cookies.length > 0) return page.context().addCookies(cookies);
  await page.goto("/login");
  await addPasswordUser({ email: EMAIL, password: PASSWORD, name: "Ploy" });
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "You're not in a shop yet" })).toBeVisible();
  [{ id: userId }] = await rows<{ id: string }>(`select id from better_auth."user" where email = $1`, [EMAIL]);
  await rows("insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, 'owner')", [SHOP.id, userId]);
  cookies = await page.context().cookies();
});

const sheet = (page: Page) => page.getByRole("dialog");
const dayFromNow = (days: number) =>
  new Date(Date.now() + 7 * 3_600_000 + days * 86_400_000).toISOString().slice(0, 10);

/** Three days of these products on New order; `press` says what it becomes. */
async function make(page: Page, products: string[], { press = "Reserve", helmets = 1, from = 3 } = {}) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/${SHOP.slug}/new-order`);
  await page.getByRole("button", { name: "Add a new customer" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Anna Berg");
  await page.getByLabel("Phone", { exact: true }).fill(`+66 81${String(randomInt(10_000_000)).padStart(7, "0")}`);
  await page.getByRole("button", { name: "Save customer" }).click();
  await expect(page.getByTestId("new-customer")).toBeVisible();
  for (const name of products) {
    await page.getByLabel("Search to add products").fill(name);
    await page.getByRole("list", { name: "Products to add" }).getByRole("button", { name: new RegExp(name) }).click();
  }
  if (helmets > 1) await page.getByLabel("Quantity", { exact: true }).fill(String(helmets));
  const bikes = products.filter((p) => p !== HELMET && p !== FREE).length;
  await page.getByLabel("Pickup: Date").first().fill(dayFromNow(from));
  await page.getByLabel("Pickup: Time").first().selectOption("10:00");
  await page.getByLabel("Return: Date").first().fill(dayFromNow(from + 3));
  await page.getByLabel("Return: Time").first().selectOption("10:00");
  if (products.length > 1) await page.getByRole("button", { name: "Apply these dates to all" }).click();
  await expect(page.getByTestId("new-total")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: press, exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/${SHOP.slug}/orders/[0-9a-f-]{36}$`));
  await expect(page.locator('[data-testid^="rental-"][data-stage]')).toHaveCount(bikes);
  return page.url().split("/").at(-1)!;
}

type Role = "authenticated" | "platform_server" | "service_role";
/**
 * A database call as this shop's member, as another screen would send it; the
 * app's server sends a typed charge in the member's name, and holds are its own.
 */
const call = (fn: string, args: unknown[], role: Role = "authenticated") =>
  withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify(role === "service_role" ? { role } : { sub: userId, role: "authenticated" }),
    ]);
    await c.query(`set local role ${role}`);
    const { rows: answered } = await c.query<{ a: { ok: boolean } }>(
      `select platform.${fn}(${args.map((_, i) => `$${i + 1}`).join(", ")}) a`,
      args,
    );
    if (!answered[0].a.ok) throw new Error(JSON.stringify(answered[0].a));
    await c.query("commit");
  });
const money = (fn: "record_payment" | "record_deposit", order: string, kind: string, baht: number) =>
  call(fn, [
    SHOP.id,
    JSON.stringify({ order_id: order, amount: thb(baht), method: "cash", kind, idempotency_key: randomUUID() }),
  ]);

/** What is stored: each line's state, what the open charges come to, and which products hold a bike or a helmet from now on. */
async function stored(order: string) {
  const [r] = await rows<{ states: string[]; total: number; holding: string[] | null }>(
    `select (select array_agg(p.name || ': ' || n.status order by n.position)
               from platform.rentals n join platform.products p on p.id = n.product_id where n.order_id = $1) states,
            (select sum(total)::int from platform.order_charges where order_id = $1 and status = 'open') total,
            (select array_agg(p.name order by p.name)
               from platform.unit_blocks b
               join platform.reservations v on v.id = b.reservation_id
               join platform.products p on p.id = v.product_id
              where v.booking_id = $1 and (upper_inf(b.period) or upper(b.period) > now())) holding`,
    [order],
  );
  return { ...r, total: r.total / 100, holding: r.holding ?? [] };
}

const x = (page: Page, name: string) =>
  page.getByRole("button", { name: new RegExp(`^(Remove|ลบ) ${name}`) });
const bike = (page: Page, name: string) => page.locator('[data-testid^="rental-"][data-stage]', { hasText: name });
/** The price lines under a bike. */
const prices = (page: Page, name: string) => bike(page, name).locator('[data-testid^="line-"]:not([data-testid^="line-remove"])');
const charges = (page: Page) => page.getByRole("region", { name: "Charges" });
const total = (page: Page) => page.getByRole("region", { name: "Totals" });
const due = (page: Page) => page.getByRole("region", { name: "Payments" });
/** The server actions the page sends: the first after an X works the figures out, the second removes. */
function posts(page: Page) {
  let sent = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.url().includes("/orders/")) sent++;
  });
  return () => sent;
}

/** Nothing wider than the screen; a picture of it when asked. */
async function look(page: Page, name: string) {
  const wide = await page.evaluate(() => {
    const open = document.querySelector("dialog[open]");
    return [document.documentElement.scrollWidth - window.innerWidth, open ? open.scrollWidth - open.clientWidth : 0];
  });
  expect(Math.max(...wide), name).toBeLessThanOrEqual(0);
  if (!SHOTS) return;
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${SHOTS}/${name}-${page.viewportSize()!.width}.png`, fullPage: true });
}
/** The order at this width, read anew. */
async function at(page: Page, width: number) {
  await page.setViewportSize({ width, height: width < 768 ? 812 : 800 });
  await page.reload();
  await expect(page.getByRole("region", { name: "Lines" })).toBeVisible();
}

for (const width of WIDTHS) {
  test(`row 1 at ${width}: nothing paid, one click and the Click is gone, its bike is free again`, async ({ page }) => {
    const order = await make(page, [CLICK, CB]);
    expect((await stored(order)).holding).toEqual([CB, CLICK]);
    await at(page, width);
    await look(page, "row-1-before");
    const button = x(page, CLICK);
    await expect(button).toHaveAccessibleName(/^Remove Honda Click \w+ \S+-\d+$/);
    const box = (await button.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
    const sent = posts(page);
    // The keyboard: found, pressed, and the note takes the focus after it.
    await button.focus();
    await page.keyboard.press("Enter");
    await expect(page.getByTestId("line-removed")).toHaveText(`${CLICK} removed.`);
    await expect(page.getByTestId("line-removed")).toBeFocused();
    await expect(sheet(page)).toHaveCount(0);
    await expect(bike(page, CLICK)).toHaveCount(0);
    await expect(bike(page, CB)).toHaveCount(1);
    await expect(page.getByTestId("refusal")).toHaveCount(0);
    expect(sent()).toBe(2);
    await look(page, "row-1-after");
    await expect(total(page)).toContainText("3,300.00");
    await expect(total(page)).toContainText("5,000.00");
    await expect(due(page)).toContainText("3,300.00");
    expect(await stored(order)).toEqual({
      states: [`${CLICK}: canceled`, `${CB}: booked`],
      total: 3300,
      holding: [CB],
    });
    // The note is there for a few seconds. History keeps it.
    await expect(page.getByTestId("line-removed")).toHaveText("");
    await expect(page.getByTestId("history")).toContainText("Removed from the order");
    // Row 9: the only bike left has no X; the whole order is canceled from the dots.
    await expect(x(page, CB)).toHaveCount(0);
    // One line of ฿3,300, not the old one struck through beside it: that is under Charges.
    await expect(prices(page, CB)).toHaveCount(1);
    await expect(prices(page, CB)).toContainText("3,300.00");
    await expect(prices(page, CB)).not.toContainText("Canceled");
    await expect(charges(page)).toContainText(/Canceled.*4,050\.00.*3,300\.00/);
    // Other dates, another price: four days for ฿4,400, and still one line.
    await page.getByRole("button", { name: "Change dates", exact: true }).click();
    await sheet(page).getByLabel("Return: Date").first().fill(dayFromNow(7));
    await sheet(page).getByTestId("dates-confirm").click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(prices(page, CB)).toContainText("4,400.00");
    await expect(prices(page, CB)).toHaveCount(1);
    await expect(charges(page)).toContainText(/Canceled.*3,300\.00.*4,400\.00/);
    await expect(total(page)).toContainText("4,400.00");
    expect((await stored(order)).total).toBe(4400);
  });

  test(`rows 2 and 3 at ${width}: with money on the order the window comes, and Remove stores it`, async ({ page }) => {
    for (const [row, paid, says, after] of [
      ["row-2", 4050, /750\.00 will then be paid too much/, /Paid too much.*750\.00/],
      ["row-3", 1000, /2,300\.00 is still owed/, /2,300\.00/],
    ] as const) {
      const order = await make(page, [CLICK, CB]);
      await money("record_payment", order, "payment", paid);
      await at(page, width);
      await x(page, CLICK).click();
      await expect(sheet(page)).toContainText(`Remove ${CLICK}`);
      await expect(sheet(page)).toContainText(says);
      expect((await stored(order)).states).toEqual([`${CLICK}: booked`, `${CB}: booked`]);
      await look(page, `${row}-window`);
      await sheet(page).getByRole("button", { name: "Remove", exact: true }).click();
      await expect(sheet(page)).toHaveCount(0);
      await expect(bike(page, CLICK)).toHaveCount(0);
      await expect(total(page)).toContainText("3,300.00");
      await expect(due(page)).toContainText(after);
      await look(page, `${row}-after`);
      if (row === "row-2")
        for (const name of ["Refund", "Keep the money"])
          await expect(due(page).getByRole("button", { name, exact: true })).toBeVisible();
      expect(await stored(order)).toMatchObject({ total: 3300, holding: [CB] });
    }
  });

  test(`row 7 at ${width}: two helmets on one line go by themselves, the bike stays; the only bike has no X (row 9)`, async ({
    page,
  }) => {
    const order = await make(page, [CLICK, HELMET], { helmets: 2 });
    expect((await stored(order)).total).toBe(1050);
    await at(page, width);
    await expect(x(page, CLICK)).toHaveCount(0);
    await look(page, "row-7-before");
    await expect(x(page, HELMET)).toHaveAccessibleName(`Remove ${HELMET}`);
    await x(page, HELMET).click();
    await expect(page.getByTestId("line-removed")).toHaveText(`${HELMET} removed.`);
    await expect(sheet(page)).toHaveCount(0);
    await expect(x(page, HELMET)).toHaveCount(0);
    await expect(bike(page, CLICK)).toHaveCount(1);
    await expect(bike(page, CLICK)).not.toContainText(HELMET);
    await expect(due(page)).toContainText("750.00");
    await look(page, "row-7-after");
    expect(await stored(order)).toEqual({
      states: [`${CLICK}: booked`, `${HELMET}: canceled`],
      total: 750,
      holding: [CLICK],
    });
    // Row 9: what takes the only bike off is Cancel order, in the dots.
    await page.getByRole("button", { name: "More actions" }).click();
    await expect(page.getByRole("menuitem", { name: "Cancel order" })).toBeVisible();
    await look(page, "row-9-dots");
  });

  test(`row 10 at ${width}: the Click is out and has no X; the CB500X beside it goes at once`, async ({ page }) => {
    const order = await make(page, [CLICK, CB], { from: -1 });
    const [{ id }] = await rows<{ id: string }>(
      `select n.id from platform.rentals n join platform.products p on p.id = n.product_id
        where n.order_id = $1 and p.name = $2`,
      [order, CLICK],
    );
    await call("pick_up", [SHOP.id, order, JSON.stringify({ rental_ids: [id] })]);
    await at(page, width);
    await expect(bike(page, CLICK)).toHaveAttribute("data-stage", "out");
    await expect(x(page, CLICK)).toHaveCount(0);
    await look(page, "row-10-before");
    await x(page, CB).click();
    await expect(page.getByTestId("line-removed")).toHaveText(`${CB} removed.`);
    await expect(sheet(page)).toHaveCount(0);
    await expect(bike(page, CB)).toHaveCount(0);
    await expect(x(page, CLICK)).toHaveCount(0);
    await expect(due(page)).toContainText("750.00");
    expect(await stored(order)).toEqual({
      states: [`${CLICK}: booked`, `${CB}: canceled`],
      total: 750,
      holding: [CLICK],
    });
  });

  test(`row 13 at ${width}: the answer is lost and said so; pressed again it is simply gone`, async ({ page }) => {
    const order = await make(page, [CLICK, CB]);
    await at(page, width);
    // The figures come; the removal is stored and its answer lost, and the
    // connection stays away, so the page still shows the line.
    let sent = 0;
    let go = () => {};
    const wait = new Promise<void>((done) => (go = done));
    await page.route("**/orders/**", async (route: Route) => {
      if (route.request().method() !== "POST") return route.abort("failed");
      if (++sent === 1) return route.fallback();
      await wait;
      await route.fetch();
      await route.abort("failed");
    });
    await x(page, CLICK).click();
    // On its way: grey, and a second press sends nothing.
    await expect(bike(page, CLICK)).toHaveAttribute("aria-busy", "true");
    await expect(x(page, CLICK)).toHaveAttribute("aria-disabled", "true");
    await expect.poll(() => sent).toBe(2);
    await x(page, CLICK).evaluate((b: HTMLButtonElement) => b.click());
    await x(page, CB).evaluate((b: HTMLButtonElement) => b.click());
    await look(page, "row-13-on-its-way");
    go();
    const refusal = page.getByTestId("refusal");
    await expect(refusal).toHaveAttribute("data-reason", "no_answer");
    await expect(refusal).toContainText("We couldn't tell whether it was saved");
    expect(sent).toBe(2);
    const was = await stored(order);
    expect(was).toEqual({ states: [`${CLICK}: canceled`, `${CB}: booked`], total: 3300, holding: [CB] });
    await expect(bike(page, CLICK)).not.toHaveAttribute("aria-busy", "true");
    await look(page, "row-13-lost");
    await page.unroute("**/orders/**");
    await x(page, CLICK).click();
    await expect(bike(page, CLICK)).toHaveCount(0);
    await expect(refusal).toHaveCount(0);
    await expect(page.getByTestId("line-removed")).toHaveText(`${CLICK} removed.`);
    await expect(due(page)).toContainText("3,300.00");
    expect(await stored(order)).toEqual(was);
  });
}

test("the answer is lost and the connection there: the page reads the order again by itself", async ({ page }) => {
  const order = await make(page, [CLICK, CB]);
  let sent = 0;
  await page.route("**/orders/**", async (route: Route) => {
    if (route.request().method() !== "POST" || ++sent !== 2) return route.fallback();
    await route.fetch();
    await route.abort("failed");
  });
  await x(page, CLICK).click();
  await expect(page.getByTestId("refusal")).toContainText("We couldn't tell whether it was saved");
  await expect(bike(page, CLICK)).toHaveCount(0);
  expect((await stored(order)).total).toBe(3300);
});

test("row 5: deposits of ฿7,000 taken: the window says what is asked, and nothing is given back by itself", async ({
  page,
}) => {
  const order = await make(page, [CLICK, CB]);
  await money("record_deposit", order, "deposit_in", 7000);
  await page.reload();
  await x(page, CLICK).click();
  await expect(sheet(page).getByTestId("cancel-deposit")).toContainText(/7,000\.00 → .*5,000\.00/);
  await expect(sheet(page)).toContainText(
    /2,000\.00 of the deposit goes back to the customer\. Give it back under Security deposit\./,
  );
  await look(page, "row-5-window");
  await sheet(page).getByRole("button", { name: "Remove", exact: true }).click();
  await expect(bike(page, CLICK)).toHaveCount(0);
  await expect(page.getByTestId("deposit-to-hand-back")).toContainText("2,000.00");
  expect(await rows("select kind from platform.payments where order_id = $1", [order])).toEqual([{ kind: "deposit_in" }]);
});

test("rows 12 and 14: a draft's line goes at once; money that comes in between opens the window with the new figures", async ({
  page,
}) => {
  const draft = await make(page, [CLICK, CB], { press: "Save as draft" });
  await x(page, CLICK).click();
  await expect(page.getByTestId("line-removed")).toHaveText(`${CLICK} removed.`);
  await expect(sheet(page)).toHaveCount(0);
  expect(await stored(draft)).toMatchObject({ total: 3300 });

  const order = await make(page, [CLICK, CB]);
  let sent = 0;
  await page.route("**/orders/**", async (route: Route) => {
    if (route.request().method() === "POST" && ++sent === 2) await money("record_payment", order, "payment", 1000);
    await route.fallback();
  });
  await x(page, CLICK).click();
  await expect(sheet(page)).toContainText(/2,300\.00 is still owed/);
  expect((await stored(order)).states).toEqual([`${CLICK}: booked`, `${CB}: booked`]);
});

test("in Thai, the button and the note", async ({ page }) => {
  await make(page, [CLICK, CB]);
  await page.context().addCookies([{ name: "mw_locale", value: "th", url: page.url() }]);
  await page.reload();
  await x(page, CLICK).click();
  await expect(page.getByTestId("line-removed")).toHaveText(`ลบ ${CLICK} แล้ว`);
});

test("row 6: one card hold of ฿7,000 for both: it stays open, and ฿5,000 is still asked", async ({ page }) => {
  const order = await make(page, [CLICK, CB]);
  const hold = { order_id: order, amount: thb(7000), kind: "deposit_hold", method: "card", source: "system", received_at: new Date().toISOString() };
  await call("record_deposit", [SHOP.id, JSON.stringify(hold)], "service_role");
  await page.reload();
  await x(page, CLICK).click();
  await expect(sheet(page)).toContainText(/The card hold stays open\. .*5,000\.00 is still asked\./);
  await expect(sheet(page)).not.toContainText("has to be released");
  await expect(sheet(page)).not.toContainText("goes back to the customer");
  await look(page, "row-6-window");
});

test("an extra charge of ฿500 typed for the Click, its pickup undone: the window says it stays, then it is under Other lines", async ({
  page,
}) => {
  const order = await make(page, [CLICK, CB], { from: -1 });
  const [{ id, unit }] = await rows<{ id: string; unit: string }>(
    `select n.id, b.unit_id unit from platform.rentals n join platform.products p on p.id = n.product_id
       join platform.reservations v on v.rental_id = n.id join platform.unit_blocks b on b.reservation_id = v.id
      where n.order_id = $1 and p.name = $2`,
    [order, CLICK],
  );
  await call("pick_up", [SHOP.id, order, JSON.stringify({ rental_ids: [id] })]);
  await call("add_staff_charge", [
    SHOP.id,
    JSON.stringify({ order_id: order, unit_id: unit, amount: thb(500), reason: "damage", note: "Scratched mirror", idempotency_key: randomUUID() }),
  ], "platform_server");
  await call("revert_pickup", [SHOP.id, order]);
  await page.reload();
  await x(page, CLICK).click();
  await expect(sheet(page)).toContainText(/An extra charge of .*500\.00 for it stays\. You can remove it under Charges\./);
  await look(page, "staff-charge-window");
  await sheet(page).getByRole("button", { name: "Remove", exact: true }).click();
  await expect(bike(page, CLICK)).toHaveCount(0);
  await expect(total(page)).toContainText("3,800.00");
  await expect(page.getByLabel("Other lines")).toContainText(/Damage.*500\.00/);
  await expect(charges(page)).toContainText("Scratched mirror");
  await expect(charges(page).getByRole("button", { name: "Remove this charge" })).toBeVisible();
  await look(page, "staff-charge-after");
});

test("a helmet that is free with the Click has its X, and goes at once", async ({ page }) => {
  const order = await make(page, [CLICK, FREE]);
  expect((await stored(order)).total).toBe(750);
  await x(page, FREE).click();
  await expect(page.getByTestId("line-removed")).toHaveText(`${FREE} removed.`);
  await expect(sheet(page)).toHaveCount(0);
  await expect(bike(page, CLICK)).not.toContainText(FREE);
  expect(await stored(order)).toEqual({ states: [`${CLICK}: booked`, `${FREE}: canceled`], total: 750, holding: [CLICK] });
});

for (const width of WIDTHS)
  test(`${width} px: Add products, the answer lost: the window keeps what was sent, the next press adds nothing twice`, async ({
    page,
  }) => {
    const order = await make(page, [CLICK]);
    await at(page, width);
    // The press itself: a figure and one key at the end, not a preview.
    const PRESS = /"deposit":\d+\},"([0-9a-f-]{36})"\]$/;
    const keys: string[] = [];
    await page.route("**/orders/**", async (route: Route) => {
      const key = PRESS.exec(route.request().postData() ?? "")?.[1];
      if (route.request().method() !== "POST" || !key) return route.fallback();
      keys.push(key);
      if (keys.length > 1) return route.continue();
      // The shop's system does it, and the answer is lost on the way.
      await route.fetch();
      await route.abort("failed");
    });
    const open = async () => {
      await page.getByRole("button", { name: "More actions" }).click();
      await page.getByRole("menuitem", { name: "Add products" }).click();
    };
    await open();
    const add = page.getByTestId("change-add_products");
    await add.getByLabel("Search to add products").fill(HELMET);
    await add.getByRole("list", { name: "Products" }).getByRole("button", { name: new RegExp(HELMET) }).click();
    await expect(add.getByTestId("add-preview")).toBeVisible();
    await add.getByTestId("add-confirm").click();
    await expect(add).toContainText("Pressing again never adds them twice.");
    await expect(add.getByTestId("add-locked")).toBeVisible();
    await expect(add.getByLabel("Search to add products")).toBeDisabled();
    await look(page, "add-lost");
    // Closed and opened again, it is still that press.
    await add.getByRole("button", { name: "Back", exact: true }).click();
    await open();
    await expect(add.getByTestId("add-locked")).toBeVisible();
    await add.getByTestId("add-confirm").click();
    await expect(add).toBeHidden();
    expect(keys).toHaveLength(2);
    expect(keys[1]).toBe(keys[0]);
    expect((await stored(order)).states).toEqual([`${CLICK}: booked`, `${HELMET}: booked`]);
    // The next press is a new one.
    await open();
    await expect(add.getByTestId("add-locked")).toHaveCount(0);
    await expect(add.getByLabel("Search to add products")).toBeEnabled();
  });
