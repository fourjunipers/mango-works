// Merging two customers in a browser (customer profiles PR 6), at 375 and
// 1280 px, against the app built with the switch on and the local new stack:
// from "Possible duplicates" on a profile to the kept profile, and what is
// said when it can't be done or no answer comes back. The rules themselves
// are in tests/db/customer-merge-screen.test.ts; here a person does it.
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
const SHOTS = process.env.MERGE_SHOTS;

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
async function customer(fields: Fields): Promise<string> {
  const id = randomUUID();
  const all: Fields = { id, tenant_id: shop.id, ...fields };
  const names = Object.keys(all);
  await withLocalStackDb((c) =>
    c.query(
      `insert into platform.customers (${names.join(", ")}) values (${names.map((_, i) => `$${i + 1}`).join(", ")})`,
      Object.values(all),
    ),
  );
  return id;
}
let numbers = 0;
const orderOf = (customerId: string, status = "booked") =>
  withLocalStackDb((c) => {
    const n = ++numbers;
    return c.query(
      `insert into platform.orders (tenant_id, number, code, status, channel, mode, currency, customer_id)
       values ($1, $2, $3, $4, 'walk_in', 'staff', 'THB', $5)`,
      [shop.id, n, `${"ABCDEFGH"[n % 8]}${"ABCDEFGH"[(n >> 3) % 8]}MERG`, status, customerId],
    );
  });
const one = async <T>(sql: string, values: unknown[]): Promise<T> =>
  withLocalStackDb(async (c) => (await c.query<{ v: T }>(sql, values)).rows[0].v);
const mergedInto = (id: string) =>
  one<string | null>("select merged_into_id v from platform.customers where id = $1", [id]);
const merges = (id: string) =>
  one<number>(
    "select count(*)::int v from platform.audit_events where entity_id = $1 and action = 'merge'",
    [id],
  );

const mergePath = (from: string, other: string) => `/${shop.slug}/customers/${from}/merge/${other}`;
const side = (page: Page, name: string) => page.getByRole("radio", { name, exact: true });
const tick = (page: Page) => page.getByRole("checkbox");
const press = (page: Page) => page.getByRole("button", { name: "Merge", exact: true });
const refusal = (page: Page) => page.getByTestId("merge-refusal");
const lost = (page: Page) => page.getByTestId("merge-lost");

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

const john = { full_name: "John Smith", phone: "+66811111111", email: "john@demo.test" };
const jon = { full_name: "Jon Smith", phone: "+66891112222", email: "JOHN@demo.test" };

for (const [width, role] of [[PHONE, "manager"], [DESKTOP, "owner"]] as const)
  test(`${width} px, ${role}: from Possible duplicates to the kept profile, both ways looked at first`, async ({ browser }) => {
    const keep = await customer(john);
    const gone = await customer({ ...jon, line_id: "jon.line", notes: "Tall" });
    await orderOf(gone);
    const { page, errors, addresses } = await open(browser, role, width);
    await page.goto(`/${shop.slug}/customers/${keep}`);
    const duplicates = page.getByTestId("duplicates");
    await expect(duplicates).toContainText("Jon Smith");
    // Seen, not only there: the text is in the page while it still streams in.
    await expect(duplicates.getByRole("link", { name: "Merge", exact: true })).toBeVisible();
    await fits(page);
    await look(page, `profile-${width}-en`);
    await duplicates.getByRole("link", { name: "Merge", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Merge two customers" })).toBeVisible();
    expect(new URL(page.url()).pathname + new URL(page.url()).search).toBe(mergePath(keep, gone));

    // The one they came from stays; the other's name and phone are lost, not
    // the email, which differs only in capitals.
    await expect(side(page, "John Smith")).toBeChecked();
    await expect(page.getByTestId("merge-orders")).toHaveText("1 order moves. No amount changes.");
    await expect(lost(page)).toHaveText("Name: Jon Smith.Phone: +66891112222. These will be lost.");
    await expect(page.getByTestId("merge-plan")).toContainText("Filled in from the other customer: LINE ID.");
    await expect(page.getByText("This can't be undone.")).toBeVisible();
    await fits(page);
    await fingers(page);

    // The other way round, everything below is the other way round too, and
    // a tick given for one way is not a tick for the other.
    await tick(page).check();
    await side(page, "Jon Smith").check();
    await expect(page.getByTestId("merge-orders")).toHaveText("No orders move.");
    await expect(lost(page)).toHaveText("Name: John Smith.Phone: +66811111111. These will be lost.");
    await expect(tick(page)).not.toBeChecked();
    await side(page, "John Smith").check();

    // Not ticked for this list now: nothing is sent.
    await tick(page).uncheck();
    await press(page).click();
    await expect(page.getByText("Tick this first")).toBeVisible();
    await expect(tick(page)).toBeFocused();
    expect(await mergedInto(gone)).toBeNull();

    await tick(page).check();
    await press(page).click();
    await expect(page.getByTestId("customer-merged")).toHaveText("Merged. 1 order was moved here.");
    await expect(page.getByRole("heading", { level: 1, name: "John Smith" })).toBeVisible();
    await expect(page.getByTestId("customer-changes")).toContainText("Merged with another customer: 1 order moved");
    await expect(page.getByRole("main")).toContainText("jon.line");
    await expect(page.getByTestId("duplicates")).toHaveCount(0);
    expect(new URL(page.url()).search).toBe(`?merged=${gone}`);
    await fits(page);
    await look(page, `merged-${width}-en`);
    expect(await mergedInto(gone)).toBe(keep);

    // Back leads to the profile, not to a merge that is done.
    await page.goBack();
    await expect(page.getByRole("heading", { level: 1, name: "John Smith" })).toBeVisible();
    expect(errors).toEqual([]);
    for (const typed of ["Smith", "demo.test", "1112222", "jon.line", "Tall"])
      expect(addresses.filter((a) => a.includes(typed))).toEqual([]);
  });

test("the other one stays; nothing lost needs no tick; two quick presses merge once; a made-up address says nothing", async ({ browser }) => {
  const from = await customer(john);
  const other = await customer(john);
  await orderOf(from);
  await orderOf(from, "draft");
  const { page, errors } = await open(browser, "owner", PHONE);
  await page.goto(mergePath(from, other));
  await expect(tick(page)).toHaveCount(0);
  await page.getByRole("radio").nth(1).check();
  await expect(page.getByTestId("merge-orders")).toHaveText("2 orders move. No amount changes.");
  await press(page).dblclick();
  await expect(page.getByTestId("customer-merged")).toHaveText("Merged. 2 orders were moved here.");
  expect(new URL(page.url()).pathname).toBe(`/${shop.slug}/customers/${other}`);
  expect([await mergedInto(from), await merges(other)]).toEqual([other, 1]);
  await page.goto(`/${shop.slug}/customers/${other}?merged=${randomUUID()}`);
  await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
  await expect(page.getByTestId("customer-merged")).toHaveCount(0);
  // The page of a merge that is done leads to the one they became.
  await page.goto(mergePath(from, other));
  await expect(refusal(page)).toHaveAttribute("data-reason", "merged_here");
  await page.getByRole("link", { name: "Open that customer" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "John Smith" })).toBeVisible();
  expect(errors).toEqual([]);
});

test("staff have no Merge button, and the address refuses them; another shop's customer is not found", async ({ browser }) => {
  const keep = await customer(john);
  const gone = await customer(jon);
  const staff = await open(browser, "staff", PHONE);
  await staff.page.goto(`/${shop.slug}/customers/${keep}`);
  await expect(staff.page.getByRole("heading", { level: 1, name: "John Smith" })).toBeVisible();
  await expect(staff.page.getByRole("link", { name: "Merge", exact: true })).toHaveCount(0);
  await staff.page.goto(mergePath(keep, gone));
  await expect(refusal(staff.page)).toHaveAttribute("data-reason", "not_allowed");
  await expect(staff.page.getByRole("main")).not.toContainText("Smith");

  const mine = shop;
  const second = await CashShop.make(people!);
  try {
    shop = second;
    const theirs = await customer({ full_name: "Other Shop" });
    shop = mine;
    const owner = await open(browser, "owner", PHONE);
    await owner.page.goto(mergePath(keep, theirs));
    await expect(refusal(owner.page)).toHaveAttribute("data-reason", "not_found");
    await expect(owner.page.getByRole("main")).not.toContainText("Other Shop");
  } finally {
    shop = mine;
    await second.remove();
  }
});

test("a lost answer: it may have been merged; pressed again it is done. A press that never arrived merges then", async ({ browser }) => {
  for (const arrives of [true, false]) {
    const keep = await customer(john);
    const gone = await customer(jon);
    const { page } = await open(browser, "manager", PHONE);
    await page.goto(mergePath(keep, gone));
    await tick(page).check();
    const drop = async (route: Route) => {
      if (route.request().method() !== "POST") return route.fallback();
      if (arrives) await route.fetch();
      await route.abort();
    };
    await page.route("**/customers/**", drop);
    await press(page).click();
    await expect(refusal(page)).toHaveAttribute("data-reason", "no_answer");
    await expect(refusal(page)).toContainText("may have been merged");
    await expect(refusal(page).locator("..")).toBeFocused();
    expect(await mergedInto(gone)).toBe(arrives ? keep : null);
    // Nothing chosen is lost, and the profile opens beside it.
    await expect(tick(page)).toBeChecked();
    await expect(page.getByRole("link", { name: /^Open John Smith/ })).toHaveAttribute("target", "_blank");
    await fits(page);
    await page.unroute("**/customers/**", drop);
    await press(page).click();
    await expect(page.getByTestId("customer-merged")).toHaveText("Merged. There were no orders to move.");
    expect([await mergedInto(gone), await merges(keep)]).toEqual([keep, 1]);
    await page.context().close();
  }
});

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
/** Runs `sql` in a transaction that stays open until release(). */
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

test("a lost answer, then a busy row: still \"may have been merged\", never \"nothing was merged\"", async ({ browser }) => {
  const [keep, gone] = [await customer(john), await customer(jon)];
  const { page } = await open(browser, "manager", PHONE);
  await page.goto(mergePath(keep, gone));
  await tick(page).check();
  await loseTheAnswer(page, false);
  const release = await hold("select 1 from platform.customers where id = $1 for update", [gone]);
  try {
    await press(page).click();
    // The database waits six seconds for the row.
    await expect(refusal(page)).toHaveAttribute("data-reason", "try_again");
    await expect(refusal(page)).toContainText("may have been merged: look at the profile before you try again");
    await expect(refusal(page)).not.toContainText("Nothing was merged");
    await expect(refusal(page).locator("..")).toBeFocused();
    await expect(page.getByRole("link", { name: /^Open John Smith/ })).toBeVisible();
    await fits(page);
    await look(page, "unsure");
  } finally {
    await release();
  }
  await press(page).click();
  await expect(page.getByTestId("customer-merged")).toBeVisible();
  expect([await mergedInto(gone), await merges(keep)]).toEqual([keep, 1]);
});

test("a lost answer, the choice changed, Merge pressed: one already when it went through, merged the new way when not", async ({ browser }) => {
  for (const arrives of [true, false]) {
    const [keep, gone] = [await customer(john), await customer(jon)];
    const { page } = await open(browser, "manager", PHONE);
    await page.goto(mergePath(keep, gone));
    await tick(page).check();
    await loseTheAnswer(page, arrives);
    await side(page, "Jon Smith").check();
    // As true as before the choice was changed.
    await expect(refusal(page)).toContainText("may have been merged");
    await expect(tick(page)).not.toBeChecked();
    await press(page).click();
    await expect(page.getByText("Tick this first")).toBeVisible();
    await expect(refusal(page)).toContainText("may have been merged");
    await tick(page).check();
    await press(page).click();
    if (arrives) {
      await expect(refusal(page)).toHaveAttribute("data-reason", "merged_here");
      await page.getByRole("link", { name: "Open that customer" }).click();
      await expect(page.getByRole("heading", { level: 1, name: "John Smith" })).toBeVisible();
      expect([await mergedInto(gone), await mergedInto(keep), await merges(keep)]).toEqual([keep, null, 1]);
    } else {
      await expect(page.getByTestId("customer-merged")).toBeVisible();
      expect([await mergedInto(keep), await mergedInto(gone), await merges(gone)]).toEqual([gone, null, 1]);
    }
    await page.context().close();
  }
});

test("the page can't be read: said so, with nothing of a merge; Reload shows what is so, the focus on the choice", async ({ browser }) => {
  const [keep, gone] = [await customer(john), await customer(jon)];
  const { page } = await open(browser, "owner", PHONE);
  const table = "lock table platform.customers in access exclusive mode";
  // The database gives up on the read after eight seconds.
  let release = await hold(table);
  try {
    await page.goto(mergePath(keep, gone));
    await expect(refusal(page)).toHaveText("These two customers couldn't be read. Try again.");
    await expect(page.getByRole("main")).not.toContainText("Nothing was merged");
    await fits(page);
    await look(page, "read-failed");
  } finally {
    await release();
  }
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(side(page, "John Smith")).toBeFocused();
  await expect(side(page, "John Smith")).toBeChecked();
  // Merged, the answer lost, and the page opened again while it can't be read.
  await tick(page).check();
  await loseTheAnswer(page, true);
  expect(await mergedInto(gone)).toBe(keep);
  release = await hold(table);
  try {
    await page.reload();
    await expect(refusal(page)).toHaveText("These two customers couldn't be read. Try again.");
  } finally {
    await release();
  }
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(refusal(page)).toHaveAttribute("data-reason", "merged_here");
});

test("a choice tapped before the page is live, or left by a reload: what is shown as chosen is what stays", async ({ browser }) => {
  const [keep, gone] = [await customer(john), await customer(jon)];
  const { page } = await open(browser, "manager", PHONE);
  let live = () => {};
  const gate = new Promise<void>((done) => (live = done));
  await page.route(/\/_next\/static\/.*\.js/, async (route) => {
    await gate;
    await route.fallback();
  });
  const agree = async (kept: string, merged: string) => {
    await expect(page.getByTestId("merge-plan")).toContainText(`${merged} is merged into ${kept}.`);
    await expect(side(page, kept)).toBeChecked();
    await expect(side(page, merged)).not.toBeChecked();
  };
  await page.goto(mergePath(keep, gone), { waitUntil: "commit" });
  await expect(side(page, "Jon Smith")).toBeVisible();
  await page.getByTestId("merge-side").nth(1).click({ force: true });
  await tick(page).click({ force: true });
  const early = [await side(page, "Jon Smith").isDisabled(), await tick(page).isDisabled(), await press(page).isDisabled()];
  live();
  await page.waitForLoadState("networkidle");
  await agree("John Smith", "Jon Smith");
  await expect(tick(page)).not.toBeChecked();
  expect(early).toEqual([true, true, true]);
  // Live: a tap counts. After a reload the page starts afresh, whole.
  await side(page, "Jon Smith").check();
  await agree("Jon Smith", "John Smith");
  await tick(page).check();
  await page.reload();
  await page.waitForLoadState("networkidle");
  await expect(press(page)).toBeEnabled();
  await agree("John Smith", "Jon Smith");
  await expect(tick(page)).not.toBeChecked();
});

for (const locale of ["en", "th"] as const)
  test(`two customers with the same name: which is which, on the cards, in the sentence and in the links, ${locale}`, async ({ browser }) => {
    const ann = { full_name: "Ann Demo", notes: "x".repeat(2000) };
    const keep = await customer({ ...ann, phone: "+66811111111" });
    const gone = await customer({ ...ann, phone: "+66891112222", marketplace_account_id: people!.staff.id });
    const { page, errors } = await open(browser, "manager", PHONE, locale);
    await page.goto(mergePath(keep, gone));
    const words = locale === "en" ? en : th;
    const cards = page.getByTestId("merge-side");
    await expect(cards.nth(0)).toContainText(words.Customers.merge.stays);
    await expect(cards.nth(1)).toContainText(words.Customers.merge.goes);
    await expect(page.getByTestId("merge-plan")).toContainText(words.Customers.merge.account);
    const [first, second] = ["Ann Demo (+66811111111)", "Ann Demo (+66891112222)"];
    const sentence = page.getByTestId("merge-becomes");
    await expect(sentence).toHaveText(locale === "en" ? `${second} is merged into ${first}.` : `รวม ${second} เข้ากับ ${first}`);
    await cards.nth(1).click();
    await expect(cards.nth(1)).toContainText(words.Customers.merge.stays);
    await expect(sentence).toHaveText(locale === "en" ? `${first} is merged into ${second}.` : `รวม ${first} เข้ากับ ${second}`);
    await expect(page.getByTestId("merge-plan")).not.toContainText(words.Customers.merge.account);
    await tick(page).check();
    await page.getByRole("button", { name: words.Customers.merge.button, exact: true }).click();
    await expect(refusal(page)).toHaveAttribute("data-reason", "notes_too_long");
    for (const who of [first, second]) await expect(page.getByRole("link", { name: who })).toBeVisible();
    await fits(page);
    await fingers(page);
    await look(page, `same-name-${locale}`);
    expect(errors).toEqual([]);
  });

test("changed since: Reload shows it, the choice stays and the tick is asked for again", async ({ browser }) => {
  const from = await customer(john);
  const other = await customer(jon);
  const { page } = await open(browser, "manager", PHONE);
  await page.goto(mergePath(from, other));
  await side(page, "Jon Smith").check();
  await tick(page).check();
  await withLocalStackDb((c) =>
    c.query("update platform.customers set phone = '+66800000009', do_not_rent = true, do_not_rent_reason = 'Unpaid damage', do_not_rent_at = now() where id = $1", [from]),
  );
  await press(page).click();
  await expect(refusal(page)).toHaveAttribute("data-reason", "stale");
  await expect(refusal(page).locator("..")).toBeFocused();
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(lost(page)).toContainText("+66800000009");
  await expect(side(page, "Jon Smith")).toBeChecked();
  await expect(side(page, "Jon Smith")).toBeFocused();
  await expect(tick(page)).not.toBeChecked();
  await expect(page.getByTestId("merge-flag")).toHaveText("The kept customer will be marked Do not rent: Unpaid damage");
  await tick(page).check();
  await press(page).click();
  await expect(page.getByTestId("customer-merged")).toBeVisible();
  await expect(page.getByTestId("flag-notice")).toContainText("Unpaid damage");
});

test("changed since, with nothing lost and so no tick: Reload with Enter, then Enter again merges nothing; the button does", async ({ browser }) => {
  const keep = await customer(john);
  const gone = await customer({ full_name: "John Smith" });
  const { page } = await open(browser, "owner", PHONE);
  await page.goto(mergePath(keep, gone));
  await expect(press(page)).toBeEnabled();
  await expect(tick(page)).toHaveCount(0);
  await withLocalStackDb((c) =>
    c.query("update platform.customers set do_not_rent = true, do_not_rent_reason = 'Unpaid damage', do_not_rent_at = now() where id = $1", [gone]),
  );
  await press(page).click();
  await expect(refusal(page)).toHaveAttribute("data-reason", "stale");
  const posts: string[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST") posts.push(r.url());
  });
  await page.getByRole("button", { name: "Reload" }).press("Enter");
  await expect(page.getByTestId("merge-flag")).toContainText("Unpaid damage");
  await expect(page.getByRole("radio").first()).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await page.waitForTimeout(1_000);
  expect([posts, await mergedInto(gone)]).toEqual([[], null]);
  await expect(page.getByTestId("merge-flag")).toBeVisible();
  await press(page).click();
  await expect(page).toHaveURL(new RegExp(`/customers/${keep}\\?merged=${gone}$`));
  expect([await mergedInto(gone), await merges(keep)]).toEqual([keep, 1]);
});

test("more would be lost than the page showed: both are read again, it is shown, and asked about again", async ({ browser }) => {
  // One letter in two cases that the browser knows and the database (an
  // older Unicode) does not: the same email here, two emails there.
  const keep = await customer({ ...john, email: "\uA7DA@demo.test" });
  const gone = await customer({ ...jon, email: "\uA7DB@demo.test" });
  const { page } = await open(browser, "manager", PHONE);
  await page.goto(mergePath(keep, gone));
  await expect(lost(page)).not.toContainText("Email");
  await tick(page).check();
  await press(page).click();
  await expect(refusal(page)).toHaveAttribute("data-reason", "details_lost");
  await expect(refusal(page).locator("..")).toBeFocused();
  await expect(lost(page)).toContainText("Email: \uA7DB@demo.test.");
  await expect(tick(page)).not.toBeChecked();
  expect(await mergedInto(gone)).toBeNull();
  await tick(page).check();
  await press(page).click();
  await expect(page.getByTestId("customer-merged")).toBeVisible();
});

test("two that can't be merged: each reason in its own words, with nothing chosen lost", async ({ browser }) => {
  const { page } = await open(browser, "owner", PHONE);
  const flag = (reason: string) => ({ do_not_rent: true, do_not_rent_reason: reason, do_not_rent_at: new Date() });
  const tags = (n: string) => ({ tags: Array.from({ length: 11 }, (_, i) => `${n}${i}`) });
  for (const [reason, x, y, links] of [
    ["two_accounts", { marketplace_account_id: people!.staff.id }, { marketplace_account_id: people!.driver.id }, 0],
    ["notes_too_long", { notes: "x".repeat(2000) }, { notes: "y".repeat(2000) }, 2],
    ["too_many_tags", tags("a"), tags("b"), 2],
    ["reason_too_long", flag("x".repeat(250)), flag("y".repeat(250)), 2],
  ] as const) {
    const [keep, gone] = [await customer({ ...john, ...x }), await customer({ ...jon, ...y })];
    await page.goto(mergePath(keep, gone));
    await side(page, "Jon Smith").check();
    await tick(page).check();
    await press(page).click();
    await expect(refusal(page)).toHaveAttribute("data-reason", reason);
    await expect(refusal(page).locator("..")).toBeFocused();
    await expect(page.getByRole("link", { name: /^Open Joh?n Smith/ })).toHaveCount(links);
    if (reason === "two_accounts") await expect(refusal(page)).not.toContainText(/try again/i);
    await expect(side(page, "Jon Smith")).toBeChecked();
    await expect(tick(page)).toBeChecked();
    await fits(page);
    await look(page, `refused-${reason}`);
    expect(await mergedInto(gone)).toBeNull();
  }
});

for (const locale of ["en", "th"] as const)
  for (const width of [PHONE, DESKTOP])
    test(`everything there is to say at once, ${width} px, ${locale}`, async ({ browser }) => {
      const long = "Baan Suan Demo Resort, building 4, room 1204, Soi Demonstration 12/3";
      const keep = await customer({
        ...john, nationality: "GB", language: "en", local_address: long,
        do_not_rent: true, do_not_rent_reason: "Unpaid damage", do_not_rent_at: new Date(), notes: "Tall", tags: ["vip"],
      });
      const gone = await customer({
        ...jon, full_name: "Jonathan-Christopher Featherstonehaugh-Smith-Demonstration", nationality: "DE", language: "de",
        local_address: "Hotel Demo, room 5", line_id: "jon.line", notes: "Short", tags: ["long stay"],
        do_not_rent: true, do_not_rent_reason: "Kept the bike two days", do_not_rent_at: new Date(), archived_at: new Date(),
      });
      await orderOf(gone);
      const { page, errors } = await open(browser, "manager", width, locale);
      await page.goto(mergePath(keep, gone));
      await expect(lost(page)).toContainText("Hotel Demo, room 5");
      await expect(page.getByTestId("merge-flag")).toContainText("Unpaid damage / Kept the bike two days");
      await expect(page.locator("html")).toHaveAttribute("lang", locale);
      if (locale === "th") await expect(page.getByRole("heading", { level: 1 })).toHaveText(th.Customers.merge.title);
      await fits(page);
      await fingers(page);
      await look(page, `merge-${width}-${locale}`);
      expect(errors).toEqual([]);
    });
