// The new order page at /orders/<id>/sheet (one-order-page.md, piece J5), in a
// browser against the built app on the new stack, on a phone (375) and a
// desktop (1280): each state of the plan's button table with every button,
// item of the dots and word pressed once, one whole rental whose books are
// those of the same rental on today's page, a lost answer, and the phone's
// bar with a window open and with the keyboard up. What each window does is
// tested on today's page (the same windows); the rules of what is offered are
// in lib/order-sheet.test.ts.
//
// The rental costs 750 a day and the bike asks for 2,000 as a deposit.
import { randomInt, randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { expect as baseExpect, test, type Page, type Route } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { moneyWindow } from "../e2e/take-money";
import { address, ownClientAddress } from "./steps";

const expect = baseExpect.configure({ timeout: 15_000 });

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), slug: `sheet-${run}` };
const BIKE = `Click ${run}`;
const EMAIL = address("order-sheet");
const PASSWORD = `correct horse battery staple ${run}`;
const WIDTHS = [375, 1280];
/** Set to a folder to keep pictures. */
const SHOTS = process.env.SHEET_SHOTS;
/** Nobody signs in as them: the shop keeps an owner while Ploy is staff. */
const OWNER = randomUUID();
let userId = "";
let cookies: Awaited<ReturnType<ReturnType<Page["context"]>["cookies"]>> = [];

const thb = (baht: number) => baht * 100;
const rows = <T extends object>(text: string, values: unknown[] = []) =>
  withLocalStackDb(async (c) => (await c.query<T>(text, values)).rows);

test.describe.configure({ mode: "serial" });
// A press that finds nothing says so at once, not when the whole test ends.
test.use({ actionTimeout: 15_000 });

test.beforeAll(async () => {
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query(
      `insert into platform.tenants (id, name, slug, country, currency, locale)
       values ($1, 'Demo Scooters', $2, 'TH', 'THB', 'en-TH')`,
      [SHOP.id, SHOP.slug],
    );
    const place = await c.query<{ id: string }>(
      `insert into platform.locations (tenant_id, name, is_default, timezone)
       values ($1, 'Main', true, 'Asia/Bangkok') returning id`,
      [SHOP.id],
    );
    await c.query(
      `insert into platform.pricing_settings (tenant_id, currency, deposit_mode) values ($1, 'THB', 'per_product')`,
      [SHOP.id],
    );
    const product = await c.query<{ id: string }>(
      `insert into platform.products (tenant_id, name, type, vehicle_type)
       values ($1, $2, 'vehicle', 'motorbike') returning id`,
      [SHOP.id, BIKE],
    );
    for (let n = 1; n <= 40; n++)
      await c.query(
        `insert into platform.units (tenant_id, product_id, location_id, plate) values ($1, $2, $3, $4)`,
        [SHOP.id, product.rows[0].id, place.rows[0].id, `N${run.slice(0, 4)}-${n}`.toUpperCase()],
      );
    await c.query(
      `insert into platform.product_pricing
         (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period, deposit)
       values ($1, $2, 'vehicle', 'THB', 'per_period', 75000, 'day', 200000)`,
      [product.rows[0].id, SHOP.id],
    );
    await c.query("insert into platform.users (id) values ($1)", [OWNER]);
    await c.query("insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, 'owner')", [SHOP.id, OWNER]);
    await c.query("commit");
  });
});
test.afterAll(async () => {
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("set local lock_timeout = '5s'");
    // Audit rows and the ledger refuse a delete (append-only); a test's own shop may go.
    await c.query("set local session_replication_role = replica");
    await c.query("delete from platform.audit_events where tenant_id = $1", [SHOP.id]);
    await c.query("delete from platform.payments where tenant_id = $1", [SHOP.id]);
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
      await c.query(`delete from ${table} where id = any($1::uuid[])`, [[...users, OWNER]]);
    await c.query("commit");
  });
});

let errors: string[] = [];
test.beforeEach(async ({ page }) => {
  test.setTimeout(150_000);
  errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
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
test.afterEach(() => expect(errors).toEqual([]));

/** Bangkok wall time `minutes` from now, on the half hour. */
function wall(minutes: number) {
  const at = new Date(Math.floor((Date.now() + (7 * 60 + minutes) * 60_000) / 1_800_000) * 1_800_000);
  return { date: at.toISOString().slice(0, 10), time: at.toISOString().slice(11, 16) };
}

type How = "Reserve" | "Save as draft" | "Hold";
/** Bikes for two days from now (or from another day), made on New order. */
async function make(page: Page, how: How = "Reserve", { bikes = 1, from = 0 } = {}) {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`/${SHOP.slug}/new-order`);
  await page.getByRole("button", { name: "Add a new customer" }).click();
  await page.getByLabel("Name", { exact: true }).fill("Anna Example");
  await page.getByLabel("Phone", { exact: true }).fill(`+66 81${String(randomInt(10_000_000)).padStart(7, "0")}`);
  await page.getByRole("button", { name: "Save customer" }).click();
  await expect(page.getByTestId("new-customer")).toBeVisible();
  for (let i = 0; i < bikes; i++) {
    await page.getByLabel("Search to add products").fill(BIKE);
    await page.getByRole("list", { name: "Products to add" }).getByRole("button", { name: new RegExp(BIKE) }).click();
  }
  const day = 24 * 60;
  for (const [label, at] of [
    ["Pickup", wall(from * day)],
    ["Return", wall((from + 2) * day)],
  ] as const) {
    await page.getByLabel(`${label}: Date`).first().fill(at.date);
    await page.getByLabel(`${label}: Time`).first().selectOption(at.time);
  }
  if (bikes > 1) await page.getByRole("button", { name: "Apply these dates to all" }).click();
  await expect(page.getByTestId("new-total")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: how === "Hold" ? /^Hold until / : how, exact: how !== "Hold" }).click();
  await expect(page).toHaveURL(new RegExp(`/${SHOP.slug}/orders/[0-9a-f-]{36}$`));
  return page.url().split("/").at(-1)!;
}

/** One of the database's functions, called for this shop's member as the app's server does. */
const call = (fn: string, ...args: unknown[]) =>
  withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: "authenticated" }),
    ]);
    const { rows: answered } = await c.query<{ a: { ok: boolean } }>(
      `select platform.${fn}(${[SHOP.id, ...args].map((_, i) => `$${i + 1}`).join(", ")}) a`,
      [SHOP.id, ...args],
    );
    if (!answered[0].a.ok) throw new Error(`${fn}: ${JSON.stringify(answered[0].a)}`);
    await c.query("commit");
  });
const money = (fn: "record_payment" | "record_deposit", order: string, kind: string, baht: number) =>
  call(fn, JSON.stringify({ order_id: order, amount: thb(baht), method: "cash", kind, idempotency_key: randomUUID() }));
const bikesOf = async (order: string) =>
  (await rows<{ id: string }>("select id from platform.rentals where order_id = $1 order by position, id", [order])).map((r) => r.id);
const paid = async (order: string) => {
  await money("record_payment", order, "payment", 1500);
  await money("record_deposit", order, "deposit_in", 2000);
};
const goOut = (order: string, ids?: string[]) => call("pick_up", order, ids ? JSON.stringify({ rental_ids: ids }) : null);
const comeBack = (order: string, id: string) => call("return_rental", order, id, null);
/** Damage typed by staff, as its window stores it. */
const damage = (order: string, baht: number) =>
  rows(
    `insert into platform.order_charges (tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, deposit, rate_groups, snapshot)
     values ($1, $2, 'addition', 'THB', now(), now(), $3, 0, 0, '[]'::jsonb, '{}'::jsonb)`,
    [SHOP.id, order, thb(baht)],
  );

const sheet = (page: Page) => page.getByRole("dialog");
const main = (page: Page) => page.getByTestId("main-action");
async function open(page: Page, order: string, width: number, more = "") {
  await page.setViewportSize({ width, height: 812 });
  await page.goto(`/${SHOP.slug}/orders/${order}/sheet${more}`);
  await expect(page.getByTestId("order-sheet")).toBeVisible();
}
/** What the dots offer now, in their order. */
async function dots(page: Page) {
  const button = page.getByRole("button", { name: "More actions", exact: true });
  if ((await button.count()) === 0) return [];
  await button.click();
  await expect(page.getByRole("menu")).toBeVisible();
  const items = await page
    .getByRole("menuitem")
    .evaluateAll((all) => all.map((i) => i.getAttribute("data-testid")!.replace("menu-", "")));
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menu")).toBeHidden();
  return items;
}
/** Nothing wider than the screen or the open window; a picture when asked. */
async function look(page: Page, name: string) {
  const wide = await page.evaluate(() => [
    document.documentElement.scrollWidth - window.innerWidth,
    ...[...document.querySelectorAll("dialog[open]")].map((d) => d.scrollWidth - d.clientWidth),
  ]);
  expect(Math.max(...wide), name).toBeLessThanOrEqual(0);
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  await page.waitForTimeout(300);
  const file = `${SHOTS}/${name}-${page.viewportSize()!.width}.png`;
  await page.screenshot({ path: file, fullPage: (await sheet(page).count()) === 0 });
}
/** The press opened one window, and Escape closes it with nothing stored. */
async function opensOne(page: Page, what: string) {
  await expect(sheet(page), what).toHaveCount(1);
  await expect(sheet(page).getByRole("heading").first(), what).toBeVisible();
  await look(page, what);
  await page.keyboard.press("Escape");
  await expect(sheet(page), what).toHaveCount(0);
}

type State = {
  name: string;
  pill: string;
  make: (page: Page) => Promise<string>;
  main: string | null;
  /** The main button acts at once: not pressed here, but in the tests below. */
  acts?: true;
  dots: string[];
  /** Words on the first bike's line. */
  words?: string[];
};
const out = async (page: Page, money = true) => {
  const order = await make(page);
  if (money) await paid(order);
  await goOut(order);
  return order;
};
const back = async (page: Page) => {
  const order = await out(page);
  await comeBack(order, (await bikesOf(order))[0]);
  return order;
};
const STATES: State[] = [
  { name: "draft", pill: "Draft", make: (p) => make(p, "Save as draft"), main: "reserve", acts: true, dots: ["hold", "cancel_order"] },
  { name: "held", pill: "Held", make: (p) => make(p, "Hold"), main: "confirm", acts: true, dots: ["cancel_order"] },
  { name: "reserved", pill: "Reserved", make: (p) => make(p), main: "pick_up", dots: ["unreserve", "cancel_order"] },
  { name: "out-paid", pill: "Picked up", make: (p) => out(p), main: "return", dots: ["return_early", "revert", "take_payment", "refund"] },
  { name: "out-money-due", pill: "Picked up", make: (p) => out(p, false), main: "take_payment", dots: ["return", "return_early", "revert"] },
  { name: "returned-deposit", pill: "Returned", make: back, main: "give_back", dots: ["revert", "refund"] },
  {
    name: "returned-damage", pill: "Returned", main: "keep_deposit", dots: ["revert", "refund"],
    make: async (p) => {
      const order = await back(p);
      await damage(order, 300);
      return order;
    },
  },
  {
    name: "returned-done", pill: "Returned", main: null, dots: ["revert", "archive", "refund"],
    make: async (p) => {
      const order = await make(p);
      await money("record_payment", order, "payment", 1500);
      await goOut(order);
      await comeBack(order, (await bikesOf(order))[0]);
      return order;
    },
  },
  {
    name: "two-bikes-one-out", pill: "1 out, 1 reserved", main: "take_payment", dots: ["revert"],
    make: async (p) => {
      const order = await make(p, "Reserve", { bikes: 2 });
      await goOut(order, [(await bikesOf(order))[0]]);
      return order;
    },
  },
  {
    name: "canceled-paid", pill: "Canceled", main: "refund", dots: ["restore"],
    make: async (p) => {
      const order = await make(p);
      await money("record_payment", order, "payment", 1500);
      await call("cancel_order", order, "customer", "customer_request");
      return order;
    },
  },
  {
    name: "canceled", pill: "Canceled", main: null, dots: ["restore"],
    make: async (p) => {
      const order = await make(p);
      await call("cancel_order", order, "customer", "customer_request");
      return order;
    },
  },
  {
    name: "archived", pill: "Archived", main: null, dots: ["unarchive"],
    make: async (p) => {
      const order = await make(p);
      await money("record_payment", order, "payment", 1500);
      await goOut(order);
      await comeBack(order, (await bikesOf(order))[0]);
      await call("archive_order", order);
      return order;
    },
  },
];

for (const state of STATES)
  test(`${state.name}: the button, the dots and every word, each opens its one window`, async ({ page }) => {
    const order = await state.make(page);
    const before = await booksOf(order);
    for (const width of WIDTHS) {
      await open(page, order, width);
      await expect(page.getByTestId("order-status")).toHaveText(state.pill);
      if (state.main) await expect(main(page)).toHaveAttribute("data-action", state.main);
      else await expect(main(page)).toHaveCount(0);
      const items = await dots(page);
      expect(items.filter((i) => i !== "coupon")).toEqual(state.dots);
      await look(page, state.name);

      if (state.main && !state.acts) {
        await main(page).click();
        await opensOne(page, `${state.name}--${state.main}`);
      }
      for (const item of items) {
        await page.getByRole("button", { name: "More actions", exact: true }).click();
        await page.getByTestId(`menu-${item}`).click();
        await opensOne(page, `${state.name}--dots-${item}`);
      }
      const words = await page
        .locator(
          '[data-testid^="rental-"] button[data-testid^="rental-"], [data-testid="choose-bike"], [data-testid^="sheet-"]:is(button), [data-testid="deposit-pencil"], [data-testid="deposit-give-back"], [data-testid="new-totals"] button:not([data-testid])',
        )
        .all();
      for (const [n, word] of words.entries()) {
        await word.click();
        await opensOne(page, `${state.name}--word-${n + 1}`);
      }
    }
    // Looked at only: nothing was stored by opening and closing.
    expect(await booksOf(order)).toEqual(before);
  });

/** Everything this order left behind: money, charges, bikes, state. */
async function booksOf(order: string) {
  const [state] = await rows<{ status: string; rentals: string[] }>(
    `select o.status, (select array_agg(n.status order by n.position, n.id) from platform.rentals n where n.order_id = o.id) rentals
       from platform.orders o where o.id = $1`,
    [order],
  );
  const payments = await rows<{ kind: string; method: string | null; baht: number; covers: number | null; note: string | null }>(
    `select kind, method, amount::int / 100 baht, deposit_covers::int / 100 covers, note from platform.payments
      where order_id = $1 order by created_at, kind`,
    [order],
  );
  const charges = await rows<{ kind: string; baht: number; status: string }>(
    "select kind, total::int / 100 baht, status from platform.order_charges where order_id = $1 order by created_at, kind",
    [order],
  );
  const allocations = await rows<{ kind: string; baht: number; reason: string }>(
    `select c.kind, a.amount::int / 100 baht, a.reason from platform.payment_allocations a
       join platform.order_charges c on c.id = a.charge_id where a.order_id = $1 order by a.created_at, c.kind, a.amount`,
    [order],
  );
  const history = await rows<{ action: string }>(
    "select action from platform.audit_events where tenant_id = $1 and entity_id = $2 order by id",
    [SHOP.id, order],
  );
  return { ...state, payments, charges, allocations, history: history.map((h) => h.action) };
}

/** From New order to the deposit given back and the order archived, by pressing only. */
async function wholeRental(page: Page, width: number, on: "sheet" | "today") {
  const order = await make(page, "Save as draft");
  const at = `/${SHOP.slug}/orders/${order}${on === "sheet" ? "/sheet" : ""}`;
  await page.setViewportSize({ width, height: 812 });
  await page.goto(at);
  const shot = (name: string) => (on === "sheet" ? look(page, `whole-${name}`) : Promise.resolve());

  // Reserve: the payment window opens by itself for a pickup that is now.
  await main(page).click();
  const { dialog, rental, deposit, take, way } = moneyWindow(page);
  await expect(rental).toHaveValue(/^1500(\.00)?$/);
  await expect(deposit).toHaveValue(/^2000(\.00)?$/);
  await shot("1-pay");
  await way("Cash").check();
  await take.click();
  await expect(dialog).toBeHidden();
  await expect(page.getByTestId("order-status")).toHaveText("Reserved");

  if (on === "sheet") await expect(main(page)).toHaveAttribute("data-action", "pick_up");
  await main(page).click();
  await expect(sheet(page).getByTestId("handover-check")).toHaveAttribute("data-phase", "ready");
  await sheet(page).getByTestId("odometer").fill("1000");
  await shot("2-pick-up");
  await sheet(page).locator('button[type="submit"]').click();
  await expect(page.getByTestId("order-status")).toHaveText("Picked up");
  await expect(sheet(page)).toHaveCount(0);

  await main(page).click();
  await expect(sheet(page).getByTestId("handover-check")).toHaveAttribute("data-phase", "ready");
  await sheet(page).getByTestId("odometer").fill("1080");
  await shot("3-return");
  await sheet(page).getByRole("button", { name: "Return", exact: true }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Returned");
  await expect(sheet(page)).toHaveCount(0);

  await page.getByRole("button", { name: "Add a charge" }).click();
  await sheet(page).getByLabel("Fuel").check();
  await sheet(page).getByLabel("Amount (THB)").fill("300");
  await sheet(page).getByRole("button", { name: "Save charge" }).click();
  await expect(sheet(page)).toHaveCount(0);

  if (on === "sheet") {
    await expect(main(page)).toHaveAttribute("data-action", "keep_deposit");
    await main(page).click();
    // The window does what was pressed: there is nothing else to choose in it.
    await expect(sheet(page).getByRole("radio", { name: "Give it back" })).toHaveCount(0);
  } else await page.getByRole("button", { name: "Keep it from the deposit" }).first().click();
  await expect(sheet(page).getByLabel("Amount")).toHaveValue(/^300(\.00)?$/);
  await shot("4-keep");
  await sheet(page).getByRole("button", { name: "Keep", exact: true }).click();
  await expect(sheet(page)).toHaveCount(0);

  if (on === "sheet") {
    await expect(main(page)).toHaveAttribute("data-action", "give_back");
    await expect(main(page)).toHaveText(/^Give back .*1,700(\.00)?$/);
    await main(page).click();
    await expect(sheet(page).getByRole("radio", { name: /^Keep it/ })).toHaveCount(0);
  } else {
    await page.getByRole("button", { name: "Give back or keep", exact: true }).first().click();
    await sheet(page).getByRole("radio", { name: "Give it back" }).check();
  }
  await expect(sheet(page).getByLabel("Amount")).toHaveValue(/^1,?700(\.00)?$/);
  await shot("5-give-back");
  await sheet(page).getByRole("button", { name: "Give back", exact: true }).click();
  await expect(sheet(page)).toHaveCount(0);

  if (on === "sheet") {
    await expect(main(page)).toHaveCount(0);
    await page.getByRole("button", { name: "More actions", exact: true }).click();
    await page.getByTestId("menu-archive").click();
  } else await main(page).click();
  await sheet(page).getByRole("button", { name: /^Archive/ }).click();
  await expect(page.getByTestId("order-status")).toHaveText("Archived");
  await shot("6-archived");
  if (on === "sheet") expect(new URL(page.url()).pathname).toBe(at);
  return booksOf(order);
}

for (const width of WIDTHS)
  test(`${width} px: one whole rental, and the books are those of the same rental on today's page`, async ({ page }) => {
    test.setTimeout(240_000);
    const here = await wholeRental(page, width, "sheet");
    expect(here.payments.map((p) => `${p.kind} ${p.baht} ${p.method}`)).toEqual([
      "deposit_in 2000 cash",
      "payment 1500 cash",
      "deposit_capture 300 null",
      "payment 300 deposit",
      "deposit_out 1700 cash",
    ]);
    expect(here.status).toBe("archived");
    expect(here).toEqual(await wholeRental(page, width, "today"));
  });

const answerLost = async (route: Route) => {
  await route.fetch();
  await route.abort("failed");
};

test("a deposit given back whose answer is lost: kept by the page, sent again unchanged, given back once", async ({ page }) => {
  const order = await back(page);
  await open(page, order, 375);
  const sent: string[] = [];
  await page.route("**/orders/**", async (route) => {
    const body = route.request().postData() ?? "";
    if (route.request().method() !== "POST" || !body.includes("deposit_out")) return route.fallback();
    sent.push(body);
    if (sent.length === 1) return answerLost(route);
    return route.fallback();
  });
  await main(page).click();
  await sheet(page).getByRole("button", { name: "Give back", exact: true }).click();
  await expect(sheet(page).getByTestId("lost-answer")).toBeVisible();
  await look(page, "lost-give-back");
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId("lost-notice")).toBeVisible();
  await look(page, "lost-give-back-closed");
  await page.getByTestId("lost-notice").getByRole("button").click();
  await expect(sheet(page).getByTestId("lost-answer")).toBeVisible();
  await sheet(page).getByRole("button", { name: "Send it again", exact: true }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId("lost-notice")).toHaveCount(0);
  expect(sent).toHaveLength(2);
  const key = (body: string) => body.match(/"idempotencyKey":"([0-9a-f-]{36})"/)![1];
  expect(key(sent[1])).toBe(key(sent[0]));
  const { payments } = await booksOf(order);
  expect(payments.filter((p) => p.kind === "deposit_out").map((p) => p.baht)).toEqual([2000]);
});

test("a double press on Reserve books once; Cancel order, then the refund and the deposit follow by themselves", async ({ page }) => {
  const order = await make(page, "Save as draft", { from: 3 });
  await open(page, order, 375);
  await main(page).dblclick();
  await expect(page.getByTestId("order-status")).toHaveText("Reserved");
  // A double press opens Pick up at most, and never hands over.
  if (await sheet(page).count()) await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  // A draft's price is stored anew when it is reserved: one is open, once.
  const booked = await booksOf(order);
  expect(booked.charges.filter((c) => c.status === "open")).toHaveLength(1);
  expect(booked.charges).toHaveLength(2);
  const live = await rows("select 1 from platform.reservations where booking_id = $1 and state = 'reserved'", [order]);
  expect(live).toHaveLength(1);
  await paid(order);
  await page.reload();
  await page.getByRole("button", { name: "More actions", exact: true }).click();
  await page.getByTestId("menu-cancel_order").click();
  await look(page, "cancel");
  await sheet(page).getByRole("button", { name: "Cancel order", exact: true }).click();
  await sheet(page).getByRole("button", { name: /^Refund .*1,500(\.00)?$/ }).click();
  await expect(sheet(page).getByLabel("Amount")).toHaveValue(/^2,?000(\.00)?$/);
  await sheet(page).getByRole("button", { name: "Give back", exact: true }).click();
  await expect(sheet(page)).toHaveCount(0);
  await expect(page.getByTestId("order-status")).toHaveText("Canceled");
  await expect(main(page)).toHaveCount(0);
  expect((await booksOf(order)).payments.map((p) => `${p.kind} ${p.baht}`)).toEqual([
    "payment 1500",
    "deposit_in 2000",
    "refund 1500",
    "deposit_out 2000",
  ]);
});

for (const width of WIDTHS)
  test(`${width} px: a product picked in the search opens Add products with it in, and the X takes it off again`, async ({ page }) => {
    const order = await make(page, "Reserve", { from: 3 });
    await open(page, order, width);
    await page.getByLabel("Search to add products").fill(BIKE);
    const found = page.getByRole("list", { name: "Products to add" }).getByRole("button", { name: new RegExp(BIKE) });
    await expect(found).toContainText(/\d+ free/);
    await look(page, "search");
    await found.click();
    await expect(sheet(page)).toContainText(BIKE);
    await look(page, "search-picked");
    await sheet(page).getByRole("button", { name: /^Add/ }).last().click();
    await expect(sheet(page)).toHaveCount(0);
    await expect(page.locator('li[data-testid^="rental-"]')).toHaveCount(2);
    await page.getByRole("button", { name: `Remove ${BIKE}` }).first().click();
    await expect(page.getByTestId("line-removed")).toHaveText(`${BIKE} removed.`);
    await expect(page.locator('li[data-testid^="rental-"]')).toHaveCount(1);
  });

test("375 px: the bar stays at the bottom edge with a window open and with the keyboard up, and covers no field", async ({ page }) => {
  const order = await make(page, "Reserve", { from: 3 });
  await open(page, order, 375);
  const bar = page.getByTestId("sheet-bar");
  const place = async () => {
    const box = (await bar.boundingBox())!;
    return { top: box.y, end: box.y + box.height };
  };
  const still = await place();
  expect(still.end).toBeGreaterThan(812 - 80);
  await page.mouse.wheel(0, 600);
  await page.waitForTimeout(200);
  expect(await place()).toEqual(still);
  await page.evaluate(() => window.scrollTo(0, 0));
  await main(page).click();
  await expect(sheet(page)).toHaveCount(1);
  expect(await place()).toEqual(still);
  // The window lies over the bar: a tap where the bar is doesn't reach it.
  const over = await page.evaluate(
    (y) => Boolean(document.elementFromPoint(100, y)?.closest('[data-testid="sheet-bar"]')),
    (still.top + still.end) / 2,
  );
  expect(over).toBe(false);
  await look(page, "bar-window-open");
  // The keyboard takes the lower part of the screen (a browser that resizes the page for it).
  await page.setViewportSize({ width: 375, height: 460 });
  const low = await place();
  expect(460 - low.end).toBe(812 - still.end);
  const confirm = sheet(page).locator('button[type="submit"]');
  await confirm.scrollIntoViewIfNeeded();
  await expect(confirm).toBeInViewport({ ratio: 1 });
  await page.keyboard.press("Escape");
  await expect(sheet(page)).toHaveCount(0);
  const search = page.getByLabel("Search to add products");
  await search.focus();
  await page.waitForTimeout(200);
  const field = (await search.boundingBox())!;
  expect(field.y).toBeGreaterThanOrEqual(0);
  expect(field.y + field.height).toBeLessThanOrEqual((await place()).top);
  await look(page, "bar-keyboard");
});

test("a pickup days ahead: the button, the Pick up form and its payment window name the same money", async ({ page }) => {
  // The rental is due at its pickup: at the sum only the deposit is asked today.
  const order = await make(page, "Reserve", { from: 3 });
  await open(page, order, 375);
  await expect(page.getByTestId("sheet-total")).toContainText("2,000");
  await expect(main(page)).toHaveText(/^Pick up, .*3,500(\.00)? not paid$/);
  await main(page).click();
  await expect(page.getByTestId("pickup-to-pay")).toContainText(/3,500(\.00)?/);
  await page.getByTestId("pickup-to-pay").getByRole("button", { name: "Take payment" }).click();
  const { dialog, rental, deposit, take, way } = moneyWindow(page);
  await expect(rental).toHaveValue(/^1500(\.00)?$/);
  await expect(deposit).toHaveValue(/^2000(\.00)?$/);
  await expect(take).toHaveText(/3,500\.00$/);
  await look(page, "pick-up-pay");
  await way("Cash").check();
  await take.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByTestId("pickup-to-pay")).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(main(page)).toHaveText("Pick up");
});

test("today's page has no link to this one; staff open it too, and an order that is not there says so", async ({ page }) => {
  const order = await make(page, "Reserve", { from: 3 });
  await expect(page.locator('a[href$="/sheet"]')).toHaveCount(0);
  await rows("update platform.memberships set role = 'staff' where tenant_id = $1 and user_id = $2", [SHOP.id, userId]);
  await open(page, order, 375);
  await expect(main(page)).toHaveAttribute("data-action", "pick_up");
  await page.goto(`/${SHOP.slug}/orders/${randomUUID()}/sheet`);
  await expect(page.getByTestId("order-refused")).toBeVisible();
});
