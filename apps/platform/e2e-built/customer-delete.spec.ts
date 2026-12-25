// Deleting a customer in a browser (customer profiles PR 7), at 375 and
// 1280 px, against the app built with the switch on and the local new stack:
// from the bottom of a profile to the list, and what is said when it can't
// be done or no answer comes back. The rules themselves are in
// tests/db/customer-delete-screen.test.ts; here a person does it.
import { randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Browser, type Page, type Route } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { localeCookie } from "../i18n/config";
import en from "../messages/en.json" with { type: "json" };
import th from "../messages/th.json" with { type: "json" };
import { CashShop, makePeople, removePeople, type People, type Role } from "./cash-shop";
import { ownClientAddress } from "./steps";

const expect = baseExpect.configure({ timeout: 15_000 });
const PHONE = 375;
const DESKTOP = 1280;
/** Set to a folder to keep pictures of the screens, to look at them. */
const SHOTS = process.env.DELETE_SHOTS;

let people: People | undefined;
let shop: CashShop;
type State = Awaited<ReturnType<ReturnType<Page["context"]>["storageState"]>>;
const sessions = new Map<Role, State>();

test.beforeAll(async ({ browser }, { project }) => {
  people = await makePeople(browser, project.use.baseURL!);
});
test.afterAll(async () => {
  await removePeople(people);
});
test.beforeEach(async () => {
  shop = await CashShop.make(people!);
});
test.afterEach(async () => {
  await shop?.remove();
});

/** A browser as a member, with every address it asked for and every error. */
async function open(browser: Browser, role: Role, width: number, locale: "en" | "th" = "en") {
  if (!sessions.has(role)) {
    const { page } = await shop.open(browser, role, width);
    sessions.set(role, await page.context().storageState());
    await page.context().close();
  }
  const context = await browser.newContext({
    viewport: { width, height: width === PHONE ? 812 : 800 },
    hasTouch: width === PHONE,
    storageState: sessions.get(role),
    // A worker's own requests would pass page.route() by.
    serviceWorkers: "block",
  });
  await ownClientAddress(context);
  await context.addCookies([{ name: localeCookie, value: locale, url: test.info().project.use.baseURL! }]);
  const page = await context.newPage();
  const errors: string[] = [];
  const addresses: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("request", (r) => addresses.push(decodeURIComponent(r.url())));
  return { page, errors, addresses };
}

type Fields = Record<string, unknown>;
const insert = async (table: string, fields: Fields): Promise<string> => {
  const all: Fields = { id: randomUUID(), tenant_id: shop.id, ...fields };
  const names = Object.keys(all);
  await withLocalStackDb((c) =>
    c.query(
      `insert into platform.${table} (${names.join(", ")}) values (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
      Object.values(all),
    ),
  );
  return all.id as string;
};
const customer = (fields: Fields = ann) => insert("customers", fields);
let numbers = 0;
const orderOf = (customer_id: string, status = "archived") => {
  const n = ++numbers;
  return insert("orders", {
    number: n, code: `${"ABCDEFGH"[n % 8]}${"ABCDEFGH"[(n >> 3) % 8]}LEFT`, status, channel: "walk_in", mode: "staff", currency: "THB", customer_id,
  });
};
/** Money on an order that no charge asked for: a credit, or a deposit. */
const paid = (order_id: string, amount: number, kind = "payment") =>
  insert("payments", { order_id, kind, method: "cash", amount: amount * 100, currency: "THB", source: "staff", recorded_by: people!.staff.id, received_at: new Date(),
    ...(kind === "deposit_in" ? { deposit_covers: amount * 100 } : {}) });
/** What an order asks for. */
const charge = (order_id: string, amount: number, batch = 1) =>
  insert("order_charges", { order_id, kind: "booking", currency: "THB", priced_at: new Date(), total: amount * 100, tax_total: 0, snapshot: {}, batch });
const one = async <T>(sql: string, values: unknown[]): Promise<T> =>
  withLocalStackDb(async (c) => (await c.query<{ v: T }>(sql, values)).rows[0].v);
const isDeleted = (id: string) => one<boolean>("select anonymised_at is not null v from platform.customers where id = $1", [id]);
const deletes = (id: string) =>
  one<number>("select count(*)::int v from platform.audit_events where entity_id = $1 and action = 'anonymise'", [id]);

const profile = (id: string) => `/${shop.slug}/customers/${id}`;
const deletePath = (id: string) => `${profile(id)}/delete`;
const understand = (page: Page) => page.getByRole("checkbox", { name: "I understand that this can't be undone" });
const anyway = (page: Page) => page.getByRole("checkbox", { name: "Delete anyway" });
const press = (page: Page) => page.getByRole("button", { name: "Delete customer", exact: true });
const refusal = (page: Page) => page.getByTestId("delete-refusal");
const gone = (page: Page) => page.getByTestId("customer-deleted");
const who = (page: Page) => page.getByTestId("delete-who");
const flag = (id: string) =>
  withLocalStackDb((c) =>
    c.query("update platform.customers set do_not_rent = true, do_not_rent_reason = 'Unpaid damage', do_not_rent_at = now() where id = $1", [id]),
  );
/** Every press of the page that reached for the server. */
function sent(page: Page) {
  const posts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST") posts.push(r.url());
  });
  return posts;
}

async function fits(page: Page) {
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    "nothing runs off the side",
  ).toBeLessThanOrEqual(0);
}
/** Every control of the page itself is at least 44 px tall to a finger. */
async function fingers(page: Page) {
  const small = await page.getByRole("main").evaluate((main) =>
    [...main.querySelectorAll<HTMLElement>("a, button, label")]
      .filter((el) => el.offsetParent !== null && el.getBoundingClientRect().height < 43.5)
      .map((el) => `${el.textContent} ${el.getBoundingClientRect().height}`),
  );
  expect(small).toEqual([]);
}
async function look(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png`, fullPage: true });
}
/** The next press gets no answer; `arrives`: the server did get it. */
async function loseTheAnswer(page: Page, arrives: boolean) {
  const drop = async (route: Route) => {
    if (route.request().method() !== "POST") return route.fallback();
    if (arrives) await route.fetch();
    await route.abort();
  };
  await page.route("**/customers/**", drop);
  await press(page).click();
  await expect(refusal(page)).toHaveAttribute("data-reason", "no_answer");
  await page.unroute("**/customers/**", drop);
}
/** Runs `sql` in a transaction that stays open until it is released. */
async function hold(sql: string, values: unknown[] = []) {
  let release = () => {};
  const gate = new Promise<void>((done) => (release = done));
  let held = () => {};
  const ready = new Promise<void>((done) => (held = done));
  const over = withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query(sql, values);
    held();
    await gate;
    await c.query("rollback");
  });
  await Promise.race([ready, over]);
  return async () => {
    release();
    await over;
  };
}

const ann = { full_name: "Ann Demo", phone: "+66811111111", email: "ann@demo.test" };
const flagged = { do_not_rent: true, do_not_rent_reason: "Unpaid damage", do_not_rent_at: new Date() };

for (const width of [PHONE, DESKTOP])
  test(`${width} px: from the bottom of the profile to the list; the deleted customer's address and order say what is so`, async ({ browser }) => {
    const id = await customer({ ...ann, ...flagged, line_id: "ann.line", notes: "Tall", nationality: "SE", tags: ["vip"] });
    const other = await customer({ full_name: "Bob Demo" });
    const orderId = await orderOf(id);
    const { page, errors, addresses } = await open(browser, "owner", width);
    await page.goto(profile(id));
    const way = page.getByRole("link", { name: "Delete customer", exact: true });
    await expect(way).toBeVisible();
    // Quiet, and the last thing on the page, after Archive.
    expect(
      await page.getByRole("main").evaluate((main) => [...main.querySelectorAll("a, button")].slice(-2).map((el) => el.textContent)),
    ).toEqual(["Archive customer", "Delete customer"]);
    await fits(page);
    await look(page, `profile-${width}`);
    await way.click();
    await expect(page.getByRole("heading", { level: 1, name: "Delete customer" })).toBeVisible();
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(deletePath(id));
    const main = page.getByRole("main");
    await expect(main).toContainText("Ann Demo");
    await expect(main).toContainText("1 order names this customer.");
    await expect(page.getByTestId("delete-flag")).toContainText("won't be warned about this customer again");
    await fits(page);
    await fingers(page);

    // Not ticked: nothing is sent, and the tick has the focus.
    await press(page).click();
    await expect(page.getByText("Tick this first")).toBeVisible();
    await expect(understand(page)).toBeFocused();
    expect(await isDeleted(id)).toBe(false);

    await understand(page).check();
    await press(page).dblclick();
    await expect(gone(page)).toHaveText("The customer was deleted.");
    await expect(page.getByRole("heading", { level: 1, name: "Customers" })).toBeVisible();
    const at = new URL(page.url());
    expect(at.pathname + at.search).toBe(`/${shop.slug}/customers?deleted=${id}`);
    await expect(page.getByTestId("customer-row")).toHaveCount(1);
    await expect(page.getByTestId("customer-list")).toContainText("Bob Demo");
    await fits(page);
    await look(page, `list-${width}`);
    expect([await isDeleted(id), await deletes(id), await isDeleted(other)]).toEqual([true, 1, false]);

    // Back leads to the profile's address, not to a delete that is done.
    await page.goBack();
    await expect(page.getByTestId("customers-closed")).toHaveText("This customer was deleted.");
    await page.goto(deletePath(id));
    await expect(refusal(page)).toHaveAttribute("data-reason", "anonymised");
    await expect(page.getByRole("checkbox")).toHaveCount(0);
    // The order still names him, and its link leads to true words.
    await page.goto(`/${shop.slug}/orders/${orderId}`);
    await expect(page.getByRole("main")).toContainText("Ann Demo");
    await expect(page.getByRole("main")).not.toContainText("+66811111111");
    await look(page, `order-${width}`);
    await page.locator(`a[href="${profile(id)}"]`).first().click();
    await expect(page.getByTestId("customers-closed")).toHaveText("This customer was deleted.");
    expect(errors).toEqual([]);
    for (const typed of ["Ann", "demo.test", "11111111", "ann.line", "Tall", "Unpaid", "vip"])
      expect(addresses.filter((a) => a.replaceAll(id, "").includes(typed))).toEqual([]);
  });

test("a manager and staff have no way to it, and the address refuses them; another shop's customer is not found; a made-up address says nothing", async ({ browser }) => {
  const id = await customer();
  for (const role of ["manager", "staff"] as const) {
    const { page } = await open(browser, role, PHONE);
    await page.goto(profile(id));
    await expect(page.getByRole("button", { name: "Archive customer" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Delete customer" })).toHaveCount(0);
    await page.goto(deletePath(id));
    await expect(refusal(page)).toHaveAttribute("data-reason", "not_allowed");
    await expect(page.getByRole("main")).not.toContainText("Ann");
    await page.context().close();
  }
  const mine = shop;
  const second = await CashShop.make(people!);
  try {
    shop = second;
    const theirs = await customer({ full_name: "Other Shop" });
    shop = mine;
    const { page } = await open(browser, "owner", PHONE);
    await page.goto(deletePath(theirs));
    await expect(refusal(page)).toHaveAttribute("data-reason", "not_found");
    await expect(page.getByRole("main")).not.toContainText("Other Shop");
    await page.goto(`/${shop.slug}/customers?deleted=${id}`);
    await expect(page.getByTestId("customer-list")).toContainText("Ann Demo");
    await expect(gone(page)).toHaveCount(0);
  } finally {
    shop = mine;
    await second.remove();
  }
});

test("open orders, then a deposit: said with links and what to do; settled in another tab, the same page goes on, the tick kept", async ({ browser }) => {
  const id = await customer();
  const [draft, back] = [await orderOf(id, "draft"), await orderOf(id)];
  await paid(back, 3000, "deposit_in");
  const { page, errors } = await open(browser, "owner", PHONE);
  await page.goto(deletePath(id));
  await understand(page).check();
  await press(page).click();
  await expect(refusal(page)).toHaveAttribute("data-reason", "has_open_orders");
  await expect(refusal(page).locator("..")).toBeFocused();
  await expect(refusal(page)).toContainText("1 order is still open");
  const link = page.locator(`a[href="/${shop.slug}/orders/${draft}"]`);
  await expect(link).toContainText("Draft");
  await expect(link).toHaveAttribute("target", "_blank");
  await expect(understand(page)).toBeChecked();
  await fits(page);
  await fingers(page);
  await look(page, "open-orders");
  await withLocalStackDb((c) => c.query("update platform.orders set status = 'canceled', canceled_at = now() where id = $1", [draft]));
  await press(page).click();
  await expect(refusal(page)).toHaveAttribute("data-reason", "deposit_held");
  await expect(page.locator(`a[href="/${shop.slug}/orders/${back}"]`)).toContainText("THB 3,000.00");
  await expect(anyway(page)).toHaveCount(0);
  await fits(page);
  await look(page, "deposit");
  expect(await isDeleted(id)).toBe(false);
  expect(errors).toEqual([]);
});

test("money: a second tick for exactly what is shown; changed between, it is shown and asked about again", async ({ browser }) => {
  const id = await customer();
  const orderId = await orderOf(id);
  await paid(orderId, 500);
  const { page, errors } = await open(browser, "owner", PHONE);
  await page.goto(deletePath(id));
  await understand(page).check();
  await press(page).click();
  await expect(refusal(page)).toHaveAttribute("data-reason", "money_open");
  await expect(refusal(page).locator("..")).toBeFocused();
  const money = page.getByTestId("delete-money");
  await expect(money).toContainText("THB 500.00 in credit");
  await expect(anyway(page)).not.toBeChecked();
  // Not ticked: asked again, nothing done.
  await press(page).click();
  await expect(refusal(page)).toHaveAttribute("data-reason", "money_open");
  expect(await isDeleted(id)).toBe(false);
  await anyway(page).check();
  await fits(page);
  await fingers(page);
  await look(page, "money");
  await paid(orderId, 200);
  await press(page).click();
  await expect(money).toContainText("THB 700.00 in credit");
  await expect(refusal(page)).toContainText("not what was shown before");
  await expect(refusal(page).locator("..")).toBeFocused();
  await expect(anyway(page)).not.toBeChecked();
  await expect(understand(page)).toBeChecked();
  expect(await isDeleted(id)).toBe(false);
  await anyway(page).check();
  await press(page).click();
  await expect(gone(page)).toBeVisible();
  expect(await isDeleted(id)).toBe(true);
  expect(errors).toEqual([]);
});

test("a lost answer: may have been deleted; pressed again it is done. One that never arrived deletes then", async ({ browser }) => {
  for (const arrives of [true, false]) {
    const id = await customer();
    const { page } = await open(browser, "owner", PHONE);
    await page.goto(deletePath(id));
    await understand(page).check();
    await loseTheAnswer(page, arrives);
    await expect(refusal(page)).toContainText("may have been deleted: look at the customer before you try again");
    await expect(refusal(page).locator("..")).toBeFocused();
    await expect(page.getByRole("main")).not.toContainText(/nothing was deleted/i);
    await expect(understand(page)).toBeChecked();
    await expect(page.locator(`a[href="${profile(id)}"][target="_blank"]`)).toBeVisible();
    expect(await isDeleted(id)).toBe(arrives);
    await fits(page);
    await look(page, "no-answer");
    await press(page).click();
    await expect(gone(page)).toBeVisible();
    expect([await isDeleted(id), await deletes(id)]).toEqual([true, 1]);
    await page.context().close();
  }
});

test("a lost answer, then a reload: what is so; and a lost answer, then a busy row: still may have been deleted", async ({ browser }) => {
  const id = await customer();
  const { page } = await open(browser, "owner", PHONE);
  await page.goto(deletePath(id));
  await understand(page).check();
  await loseTheAnswer(page, false);
  const release = await hold("select 1 from platform.customers where id = $1 for update", [id]);
  try {
    await press(page).click();
    // The database waits six seconds for the row.
    await expect(refusal(page)).toHaveAttribute("data-reason", "try_again");
    await expect(refusal(page)).toContainText("may have been deleted");
    await expect(refusal(page)).not.toContainText("Nothing was deleted");
  } finally {
    await release();
  }
  await page.reload();
  await expect(press(page)).toBeEnabled();
  await expect(understand(page)).not.toBeChecked();
  await understand(page).check();
  await loseTheAnswer(page, true);
  await page.reload();
  await expect(refusal(page)).toHaveText("This customer was deleted already.");
});

test("the page can't be read: said so, with nothing of a delete; Reload shows what is so, the focus on the customer, nothing ticked", async ({ browser }) => {
  const id = await customer();
  const { page } = await open(browser, "owner", PHONE);
  // The database gives up on the read after eight seconds.
  const release = await hold("lock table platform.customers in access exclusive mode");
  try {
    await page.goto(deletePath(id));
    await expect(refusal(page)).toHaveText("This customer couldn't be read. Try again.");
    await fits(page);
    await look(page, "read-failed");
  } finally {
    await release();
  }
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(who(page)).toBeFocused();
  await expect(who(page)).toContainText("Ann Demo");
  await expect(understand(page)).not.toBeChecked();
});

test("a tap before the page is live does nothing, and what is shown as ticked is what is so", async ({ browser }) => {
  const id = await customer();
  const { page } = await open(browser, "owner", PHONE);
  let live = () => {};
  const gate = new Promise<void>((done) => (live = done));
  await page.route(/\/_next\/static\/.*\.js/, async (route) => {
    await gate;
    await route.fallback();
  });
  await page.goto(deletePath(id), { waitUntil: "commit" });
  await expect(understand(page)).toBeVisible();
  await understand(page).click({ force: true });
  await press(page).click({ force: true });
  const early = [await understand(page).isDisabled(), await press(page).isDisabled()];
  live();
  await expect(press(page)).toBeEnabled();
  await expect(understand(page)).not.toBeChecked();
  expect([early, new URL(page.url()).search, await isDeleted(id)]).toEqual([[true, true], "", false]);
});

test("changed since: Reload shows it, and it is ticked again; merged meanwhile: the customer to open; the role taken away", async ({ browser }) => {
  const id = await customer();
  const { page } = await open(browser, "owner", PHONE);
  await page.goto(deletePath(id));
  await understand(page).check();
  await flag(id);
  await press(page).click();
  await expect(refusal(page)).toHaveAttribute("data-reason", "stale");
  await expect(refusal(page)).toContainText("Look at them again");
  await expect(refusal(page).locator("..")).toBeFocused();
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(page.getByTestId("delete-flag")).toBeVisible();
  await expect(who(page)).toBeFocused();
  await expect(understand(page)).not.toBeChecked();
  await understand(page).check();

  // Not the owner any more: another owner takes the place first.
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("select 1 from platform.tenants where id = $1 for no key update", [shop.id]);
    await c.query("update platform.memberships set role = 'owner' where tenant_id = $1 and user_id = $2", [shop.id, people!.manager.id]);
    await c.query("update platform.memberships set role = 'manager' where tenant_id = $1 and user_id = $2", [shop.id, people!.owner.id]);
    await c.query("commit");
  });
  await press(page).click();
  await expect(refusal(page)).toHaveAttribute("data-reason", "not_allowed");
  expect(await isDeleted(id)).toBe(false);
  await withLocalStackDb((c) => c.query("update platform.memberships set role = 'owner' where tenant_id = $1", [shop.id]));

  const kept = await customer({ full_name: "Kept Demo" });
  await withLocalStackDb((c) =>
    c.query("update platform.customers set merged_into_id = $2, merged_at = now(), phone = null, email = null, do_not_rent = false, do_not_rent_reason = null, do_not_rent_at = null, archived_at = now() where id = $1", [id, kept]),
  );
  await press(page).click();
  await expect(refusal(page)).toHaveAttribute("data-reason", "merged");
  await page.getByRole("link", { name: "Open that customer" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Kept Demo" })).toBeVisible();
});

for (const width of [PHONE, DESKTOP])
  test(`${width} px: changed since, then Reload, Enter twice and a click where Reload stood: nothing is deleted, and it asks for the tick`, async ({ browser }) => {
    const id = await customer();
    await paid(await orderOf(id), 500);
    const { page } = await open(browser, "owner", width);
    await page.goto(deletePath(id));
    await understand(page).check();
    // Both ticks are given when somebody marks the customer.
    await press(page).click();
    await anyway(page).check();
    await flag(id);
    await press(page).click();
    await expect(refusal(page)).toHaveAttribute("data-reason", "stale");
    const reload = page.getByRole("button", { name: "Reload" });
    await reload.scrollIntoViewIfNeeded();
    const at = (await reload.boundingBox())!;
    const again = () => page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    const posts = sent(page);
    await reload.press("Enter");
    await again();
    await expect(page.getByTestId("delete-flag")).toBeVisible();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await again();
    await page.waitForTimeout(1_000);
    expect([posts, await isDeleted(id)]).toEqual([[], false]);
    await expect(understand(page)).not.toBeChecked();
    await expect(page.getByTestId("delete-money")).toHaveCount(0);
    await press(page).click();
    await expect(page.getByText("Tick this first")).toBeVisible();
    expect([posts, await isDeleted(id)]).toEqual([[], false]);
  });

test("after Reload the focus is on the customer, with the name, the orders and the warning in it", async ({ browser }) => {
  const id = await customer();
  await orderOf(id);
  const { page } = await open(browser, "owner", PHONE);
  await page.goto(deletePath(id));
  await understand(page).check();
  await flag(id);
  await press(page).click();
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(who(page)).toBeFocused();
  for (const said of ["Ann Demo", "1 order names this customer.", "won't be warned about this customer again"])
    await expect(who(page)).toContainText(said);
  await expect(who(page).getByText("Ann Demo", { exact: true })).toBeInViewport();
  // Not behind the bar at the top.
  expect(await who(page).evaluate((el) => {
    const { x, y } = el.querySelector("p")!.getBoundingClientRect();
    return el.contains(document.elementFromPoint(x + 4, y + 8));
  })).toBe(true);
  await look(page, "reloaded");
});

test("Archive instead refused for an old copy: its Reload takes the tick away too", async ({ browser }) => {
  const id = await customer();
  const { page } = await open(browser, "owner", PHONE);
  await page.goto(deletePath(id));
  await understand(page).check();
  await flag(id);
  await page.getByRole("button", { name: "Archive instead" }).click();
  await expect(page.getByTestId("customer-refusal")).toHaveAttribute("data-reason", "stale");
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(page.getByTestId("delete-flag")).toBeVisible();
  await expect(understand(page)).not.toBeChecked();
  await expect(who(page)).toBeFocused();
  await expect(page.getByTestId("customer-refusal")).toHaveCount(0);
  await press(page).click();
  await expect(page.getByText("Tick this first")).toBeVisible();
  expect(await isDeleted(id)).toBe(false);
});

test("Enter in a tick sends nothing: only the button does", async ({ browser }) => {
  const id = await customer();
  await paid(await orderOf(id), 500);
  const { page } = await open(browser, "owner", PHONE);
  await page.goto(deletePath(id));
  await understand(page).check();
  const posts = sent(page);
  await understand(page).press("Enter");
  await page.waitForTimeout(500);
  expect(posts).toEqual([]);
  await press(page).click();
  await anyway(page).check();
  expect(posts).toHaveLength(1);
  for (const tick of [anyway(page), understand(page)]) await tick.press("Enter");
  await page.waitForTimeout(1_000);
  expect([posts.length, await isDeleted(id)]).toEqual([1, false]);
  await expect(anyway(page)).toBeChecked();
  // The button by keyboard still does.
  await press(page).press("Enter");
  await expect(gone(page)).toBeVisible();
});

test("500 owed and ticked, then 700, then 500 again: Delete anyway is empty", async ({ browser }) => {
  const id = await customer();
  const orderId = await orderOf(id);
  await charge(orderId, 500);
  const { page } = await open(browser, "owner", PHONE);
  await page.goto(deletePath(id));
  await understand(page).check();
  await press(page).click();
  const money = page.getByTestId("delete-money");
  await expect(money).toContainText("THB 500.00 owed");
  await anyway(page).check();
  const more = await charge(orderId, 200, 2);
  await press(page).click();
  await expect(money).toContainText("THB 700.00 owed");
  await expect(anyway(page)).not.toBeChecked();
  await withLocalStackDb((c) => c.query("update platform.order_charges set status = 'void' where id = $1", [more]));
  await press(page).click();
  await expect(money).toContainText("THB 500.00 owed");
  await expect(anyway(page)).not.toBeChecked();
  await press(page).click();
  await expect(refusal(page)).toHaveAttribute("data-reason", "money_open");
  expect(await isDeleted(id)).toBe(false);
});

test("a lost answer, then Archive instead: it says deleted when the delete had arrived, and archives when it hadn't", async ({ browser }) => {
  for (const arrives of [true, false]) {
    const id = await customer();
    const { page } = await open(browser, "owner", PHONE);
    await page.goto(deletePath(id));
    await understand(page).check();
    await loseTheAnswer(page, arrives);
    await page.getByRole("button", { name: "Archive instead" }).click();
    if (arrives) {
      await expect(page.getByTestId("customer-refusal")).toHaveText("This customer was deleted and can't be changed. Nothing was saved.");
      await expect(page.getByRole("main")).not.toContainText(/nothing was deleted/i);
      await press(page).click();
      await expect(gone(page)).toBeVisible();
    } else {
      await expect(page.getByRole("heading", { level: 1, name: "Ann Demo" })).toBeVisible();
      await expect(page.getByTestId("customer-chips")).toContainText("Archived");
    }
    expect([await isDeleted(id), await deletes(id)]).toEqual([arrives, arrives ? 1 : 0]);
    await page.context().close();
  }
});

test("while Archive runs, nothing can be ticked or deleted, until the profile is there", async ({ browser }) => {
  const id = await customer();
  const { page } = await open(browser, "owner", PHONE);
  await page.goto(deletePath(id));
  await understand(page).check();
  let go = () => {};
  const gate = new Promise<void>((done) => (go = done));
  await page.route("**/customers/**", async (route) => {
    if (route.request().method() === "POST") await gate;
    await route.fallback();
  });
  await page.getByRole("button", { name: "Archive instead" }).click();
  await expect(press(page)).toBeDisabled();
  await expect(understand(page)).toBeDisabled();
  go();
  await expect(page.getByRole("heading", { level: 1, name: "Ann Demo" })).toBeVisible();
  expect(await isDeleted(id)).toBe(false);
});

test("Archive instead: archived, nothing erased, back on the profile; not offered for one who is archived", async ({ browser }) => {
  const id = await customer();
  const { page, errors } = await open(browser, "owner", PHONE);
  await page.goto(deletePath(id));
  await page.getByRole("button", { name: "Archive instead" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Ann Demo" })).toBeVisible();
  await expect(page.getByTestId("customer-chips")).toContainText("Archived");
  await expect(page.getByRole("main")).toContainText("+66811111111");
  expect(await isDeleted(id)).toBe(false);
  await page.goto(deletePath(id));
  await expect(press(page)).toBeEnabled();
  await expect(page.getByRole("button", { name: "Archive instead" })).toHaveCount(0);
  expect(errors).toEqual([]);
});

for (const locale of ["en", "th"] as const)
  for (const width of [PHONE, DESKTOP])
    test(`everything there is to say at once, ${width} px, ${locale}`, async ({ browser }) => {
      const words = (locale === "en" ? en : th).Customers.delete;
      const id = await customer({ ...ann, ...flagged, full_name: "Jonathan-Christopher Featherstonehaugh-Smith-Demonstration" });
      for (const amount of [500, 1_234_567]) await paid(await orderOf(id), amount);
      const { page, errors } = await open(browser, "owner", width, locale);
      await page.goto(deletePath(id));
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(words.title);
      await look(page, `delete-${width}-${locale}`);
      await page.getByRole("checkbox", { name: words.tick }).check();
      await page.getByRole("button", { name: words.button, exact: true }).click();
      await expect(refusal(page)).toHaveAttribute("data-reason", "money_open");
      await page.getByRole("checkbox", { name: words.anyway }).check();
      await fits(page);
      await fingers(page);
      await look(page, `delete-money-${width}-${locale}`);
      expect(errors).toEqual([]);
    });
