// The customer's page in a browser against the built app: Give to customer,
// fill in, sign with a finger, thank you, Staff: continue, Check and save,
// and everything that can go wrong in between. Leaving stores nothing; a
// lost answer is never called "not signed". Every name and text is invented.
//
// The shop is made here, as the stack's owner, and taken away after. The
// first test sees it without terms; before every other one it has them.
import { randomInt, randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { addPasswordUser } from "@mango/db/testing/password-user";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { localeCookie } from "../i18n/config";
import { leavePayment } from "../e2e/take-money";
import { address, ownClientAddress } from "./steps";

const expect = baseExpect.configure({ timeout: 15_000 });

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), name: `Sign ${run}`, slug: `sign-${run}` };
const BIKE = `Click ${run}`;
const EMAIL = address("agreement-sign");
const PASSWORD = `correct horse battery staple ${run}`;
const TABLET = { width: 820, height: 1180 };
/** Set to a folder to keep pictures of every screen, in both languages. */
const SHOTS = process.env.SIGN_SHOTS;
let page: Page;
let userId = "";

const rows = <T extends object>(text: string, values: unknown[] = []) =>
  withLocalStackDb(async (c) => (await c.query<T>(text, values)).rows);
/** One of the shop's own functions, called as its owner. */
async function asOwner<T extends { ok: boolean }>(call: string, values: unknown[]): Promise<T> {
  return withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', $1, true)", [
      JSON.stringify({ sub: userId, role: "authenticated" }),
    ]);
    const { rows: answered } = await c.query<{ a: T }>(`select ${call} a`, values);
    if (!answered[0].a.ok) throw new Error(JSON.stringify(answered[0].a));
    await c.query("commit");
    return answered[0].a;
  });
}

const TERMS = {
  en: {
    terms: "# Article 1: Fuel\n\nThe scooter goes out full and comes back **full**.\n\n1. No beach riding.\n2. Two people at most.\n\n# Article 5: Cover\n\nCover costs 100 a day. The excess is 3,000.",
    ticks: ["I have a valid licence for this scooter.", "Everybody who rides wears a helmet."],
    question: { ask: "Damage and theft cover, see Article 5", yes: "Yes, I want it", no: "No, I don't want it" },
    notice: "We keep your name, phone and address for this rental.\n\nWe use them for nothing else, and give them to nobody but the police or an insurer when we must.\n\nAsk us at any time what we keep about you, or ask us to delete it.\n\nThe shop's owner answers for it.",
  },
  th: {
    terms: "# ข้อ 1: น้ำมัน\n\nรถออกไปน้ำมันเต็มถัง และคืน**เต็มถัง**\n\n1. ห้ามขับบนชายหาด\n2. นั่งได้ไม่เกินสองคน\n\n# ข้อ 5: ความคุ้มครอง\n\nความคุ้มครองวันละ 100 ส่วนที่ต้องจ่ายเอง 3,000",
    ticks: ["ฉันมีใบขับขี่ที่ใช้ได้สำหรับรถคันนี้", "ทุกคนที่ขับหรือซ้อนจะสวมหมวกกันน็อก"],
    question: { ask: "ความคุ้มครองความเสียหายและการโจรกรรม ดูข้อ 5", yes: "รับ", no: "ไม่รับ" },
    notice: "เราเก็บชื่อ โทรศัพท์ และที่อยู่ของคุณไว้สำหรับการเช่านี้เท่านั้น",
  },
};
let version = 0;
async function saveTerms(texts: object) {
  await asOwner("platform.save_agreement_terms(p_tenant_id => $1, p_base => $2, p_texts => $3)", [SHOP.id, version, JSON.stringify(texts)]);
  version++;
}

type Person = { id: string; name: string; phone: string };
/** A customer whose record already says what the page will be signed with. */
async function person(name = "Anna Berg"): Promise<Person> {
  const phone = `+6681${String(randomInt(10_000_000)).padStart(7, "0")}`;
  const [{ id }] = await rows<{ id: string }>(
    `insert into platform.customers (tenant_id, full_name, phone, nationality, email, local_address)
     values ($1, $2, $3, 'SE', 'anna@example.test', 'Beach Hotel') returning id`,
    [SHOP.id, name, phone],
  );
  return { id, name, phone };
}

/** Bangkok wall time `minutes` from now, on the half hour. */
function wall(minutes: number) {
  const at = new Date(Math.floor((Date.now() + (7 * 60 + minutes) * 60_000) / 1_800_000) * 1_800_000);
  return { date: at.toISOString().slice(0, 10), time: at.toISOString().slice(11, 16) };
}
/** An order for one bike, two days, made on New order; then its customer. */
async function newOrder(customer: Person | null, how: "hold" | "draft" = "hold"): Promise<string> {
  await page.goto(`/${SHOP.slug}/new-order`);
  await page.getByLabel("Search to add products").fill(BIKE);
  await page.getByRole("list", { name: "Products to add" }).getByRole("button", { name: new RegExp(BIKE) }).click();
  for (const [label, at] of [["Pickup", wall(0)], ["Return", wall(2 * 24 * 60)]] as const) {
    await page.getByLabel(`${label}: Date`).first().fill(at.date);
    await page.getByLabel(`${label}: Time`).first().selectOption(at.time);
  }
  await expect(page.getByTestId("new-total")).toContainText("600", { timeout: 20_000 });
  await page.getByRole("button", { name: how === "hold" ? /^Hold until / : "Save as draft" }).click();
  await expect(page).toHaveURL(new RegExp(`/${SHOP.slug}/orders/[0-9a-f-]{36}$`));
  // The payment window opens by itself for a pickup that is now.
  await leavePayment(page);
  const id = page.url().split("/").at(-1)!;
  if (customer) {
    await asOwner("platform.save_order(p_tenant_id => $1, p_order_id => $2, p_request => $3)", [
      SHOP.id, id, JSON.stringify({ customer_id: customer.id }),
    ]);
    await page.reload();
  }
  return id;
}

const orderAddress = (id: string) => `/${SHOP.slug}/orders/${id}`;
const card = () => page.getByTestId("agreement-card");
const sheet = () => page.getByTestId("agreement-page");
const signButton = () => page.getByTestId("agreement-sign");
const said = () => page.getByTestId("agreement-said");
const end = () => page.getByTestId("agreement-end");
const box = (at: string) => page.locator(`#at-${at}`);
const signedOn = async (orderId: string) =>
  (await rows<{ n: number }>("select count(*)::int n from platform.agreements where order_id = $1", [orderId]))[0].n;

async function give(id: string) {
  if (!page.url().endsWith(orderAddress(id))) await page.goto(orderAddress(id));
  await card().getByTestId("give-agreement").click();
  await expect(page).toHaveURL(new RegExp(`${orderAddress(id)}/agreement$`));
  await expect(signButton()).toBeVisible();
}
/** With one finger, two strokes. */
async function draw() {
  await page.getByTestId("open-signature").click();
  const field = page.getByTestId("signature-field");
  const at = (await field.boundingBox())!;
  for (const line of [[[0.2, 0.6], [0.3, 0.2], [0.4, 0.8], [0.5, 0.3], [0.6, 0.6]], [[0.65, 0.5], [0.8, 0.45]]]) {
    await page.mouse.move(at.x + at.width * line[0][0], at.y + at.height * line[0][1]);
    await page.mouse.down();
    for (const [x, y] of line.slice(1)) await page.mouse.move(at.x + at.width * x, at.y + at.height * y, { steps: 6 });
    await page.mouse.up();
  }
  await page.getByTestId("signature-dialog").getByRole("button").nth(1).click();
  await expect(page.getByTestId("signature-dialog")).toHaveCount(0);
}
async function answerAll(cover: "yes" | "no" = "no") {
  await box("read").check();
  await box("tick0").check();
  await box("tick1").check();
  await page.getByRole("radio").nth(cover === "yes" ? 0 : 1).check();
}
const drawn = () => page.getByTestId("open-signature").locator("path");
async function emptied() {
  for (const at of ["read", "tick0", "tick1"]) await expect(box(at)).not.toBeChecked();
  for (const n of [0, 1]) await expect(page.getByRole("radio").nth(n)).not.toBeChecked();
  await expect(drawn()).toHaveCount(0);
}

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query(
      `insert into platform.tenants (id, name, slug, country, currency, locale) values ($1, $2, $3, 'TH', 'THB', 'th-TH')`,
      [SHOP.id, SHOP.name, SHOP.slug],
    );
    const place = await c.query<{ id: string }>(
      `insert into platform.locations (tenant_id, name, is_default, timezone, address)
       values ($1, 'Main shop', true, 'Asia/Bangkok', '1 Beach Road, Koh Tao') returning id`,
      [SHOP.id],
    );
    const product = await c.query<{ id: string }>(
      `insert into platform.products (tenant_id, name, type, vehicle_type) values ($1, $2, 'vehicle', 'motorbike') returning id`,
      [SHOP.id, BIKE],
    );
    for (let n = 1; n <= 30; n++)
      await c.query(`insert into platform.units (tenant_id, product_id, location_id, plate) values ($1, $2, $3, $4)`, [
        SHOP.id, product.rows[0].id, place.rows[0].id, `SGN-${run}-${n}`.toUpperCase(),
      ]);
    await c.query(
      `insert into platform.product_pricing
         (product_id, tenant_id, product_type, currency, pricing_method, price_amount, price_period)
       values ($1, $2, 'vehicle', 'THB', 'per_period', 30000, 'day')`,
      [product.rows[0].id, SHOP.id],
    );
    await c.query("commit");
  });
  const context = await browser.newContext({ baseURL, viewport: TABLET });
  await ownClientAddress(context);
  page = await context.newPage();
  page.setDefaultTimeout(15_000);
  await page.goto("/login");
  await addPasswordUser({ email: EMAIL, password: PASSWORD, name: "Somchai" });
  await signIn(page);
  await expect(page.getByRole("heading", { name: "You're not in a shop yet" })).toBeVisible();
  [{ id: userId }] = await rows<{ id: string }>(`select id from better_auth."user" where email = $1`, [EMAIL]);
  await rows("insert into platform.memberships (tenant_id, user_id, role) values ($1, $2, 'owner')", [SHOP.id, userId]);
});
async function signIn(on: Page) {
  await on.getByLabel("Email").fill(EMAIL);
  await on.getByLabel("Password").fill(PASSWORD);
  await on.getByRole("button", { name: "Sign in", exact: true }).click();
}

const WITHOUT_TERMS = "a shop without terms";
test.beforeEach(async ({}, info) => {
  if (version === 0 && !info.title.startsWith(WITHOUT_TERMS)) await saveTerms(TERMS);
});

test.afterAll(async () => {
  await page?.context().close();
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query("set local lock_timeout = '5s'");
    // Audit rows and signed agreements refuse a delete; a test's own shop may go.
    await c.query("set local session_replication_role = replica");
    await c.query("delete from platform.audit_events where tenant_id = $1", [SHOP.id]);
    await c.query("delete from platform.agreements where tenant_id = $1", [SHOP.id]);
    await c.query("set local session_replication_role = origin");
    await c.query("delete from platform.tenants where id = $1", [SHOP.id]);
    await c.query(
      `delete from better_auth.verification where identifier like '%' || $1 || '%' or value like '%' || $1 || '%'`,
      [EMAIL],
    );
    const users = [userId].filter(Boolean);
    await c.query(`delete from better_auth.session where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth.account where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [users]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [users]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [users]);
    await c.query("commit");
  });
});

test(`${WITHOUT_TERMS}: no word of an agreement on the order; with them, Give; a draft without a plate asks first`, async () => {
  test.setTimeout(90_000);
  const id = await newOrder(await person(), "draft");
  await expect(page.getByTestId("order-status")).toHaveText("Draft");
  await expect(card()).toHaveCount(0);
  await saveTerms(TERMS);
  await page.reload();
  await expect(card().getByRole("link", { name: /^Print, to sign by hand/ })).toHaveCount(2);
  await card().getByTestId("give-agreement").click();
  await expect(card()).toContainText(`No plate chosen for ${BIKE}. Give it anyway?`);
  await card().getByRole("button", { name: "Back" }).click();
  await card().getByTestId("give-agreement").click();
  await card().getByRole("button", { name: "Give anyway" }).click();
  await expect(signButton()).toBeVisible();
  expect(await signedOn(id)).toBe(0);
});

test("a Thai device and English terms: every word is English; signed, thanked, and back on the order with nothing to check", async () => {
  test.setTimeout(120_000);
  const anna = await person();
  const id = await newOrder(anna);
  const before = await rows("select to_jsonb(o) o, (select jsonb_agg(l order by l.id) from platform.order_lines l where l.order_id = o.id) l from platform.orders o where id = $1", [id]);
  await page.context().addCookies([{ name: localeCookie, value: "th", url: new URL(page.url()).origin }]);
  await give(id);
  const loaded = await page.reload();
  expect(loaded!.headers()["cache-control"]).toContain("no-store");
  await expect(page.getByRole("navigation")).toHaveCount(0);
  await expect(page.locator("a")).toHaveCount(0);
  const text = await sheet().innerText();
  expect(text.match(/[\u0E00-\u0E7F]+/g)).toEqual(["ไทย"]);
  expect(await page.title()).toMatch(/^Rental agreement/);
  expect(await sheet().getAttribute("lang")).toBe("en");

  // Sign with everything missing: it says what, and nothing is sent.
  await signButton().click();
  await expect(page.getByTestId("problem-read")).toHaveText("Please read this and tick it.");
  await expect(box("read")).toBeFocused();
  await expect(page.getByTestId("problem-cover")).toHaveText("Please answer this question.");
  await expect(page.getByTestId("problem-signature")).toHaveText("Please sign here.");

  await answerAll("yes");
  // One tap is no signature.
  await page.getByTestId("open-signature").click();
  await page.getByTestId("signature-field").click();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(page.getByTestId("signature-dialog")).toContainText("Please sign a little larger.");
  await page.getByRole("button", { name: "Clear" }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await draw();
  await expect(drawn()).toHaveCount(2);
  // A tick taken off and put back empties the signature.
  await box("tick0").uncheck();
  await expect(drawn()).toHaveCount(0);
  await box("tick0").check();
  await draw();
  await signButton().click();

  await expect(end()).toContainText("Thank you. Please give the device back.");
  await expect(page).toHaveURL(new RegExp(`${orderAddress(id)}/agreement/[0-9a-f-]{36}$`));
  const whole = await page.content();
  for (const detail of [anna.name, anna.phone, "anna@example.test", "Beach Hotel"]) expect(whole).not.toContain(detail);
  await expect(page.locator("a")).toHaveCount(0);
  await page.reload();
  await expect(end()).toContainText("Thank you. Please give the device back.");
  await expect(page.getByRole("navigation")).toHaveCount(0);
  // Back goes to where Give was pressed, never to the filled page.
  await page.goBack();
  await expect(page).toHaveURL(new RegExp(`${orderAddress(id)}$`));
  // Out of the browser's memory the page loads itself anew, so no wait for this one.
  await page.evaluate(() => void setTimeout(() => window.history.forward()));
  await expect(end()).toBeVisible();
  await expect(box("name")).toHaveCount(0);

  await page.getByTestId("staff-continue").click();
  await expect(page).toHaveURL(new RegExp(`${orderAddress(id)}$`));
  await page.context().clearCookies({ name: localeCookie });
  await page.reload();
  await expect(card()).toContainText("Signed by Anna Berg");
  await expect(card()).toContainText("Given by Somchai");
  await expect(card()).toContainText("Cover: Yes");
  await expect(card()).not.toContainText("To check");
  const after = await rows("select to_jsonb(o) o, (select jsonb_agg(l order by l.id) from platform.order_lines l where l.order_id = o.id) l from platform.orders o where id = $1", [id]);
  expect(after).toEqual(before);

  await expect(card().getByRole("link", { name: /^Show PDF/ })).toHaveAttribute("target", "_blank");
  await card().getByRole("link", { name: "Open", exact: true }).click();
  const signedPage = page.getByTestId("signed-agreement");
  const pdf = await page.request.get(`${orderAddress(id)}/agreement/${(await rows<{ id: string }>("select id from platform.agreements where order_id = $1", [id]))[0].id}/pdf`);
  expect([pdf.status(), pdf.headers()["content-type"], (await pdf.body()).subarray(0, 5).toString()]).toEqual([200, "application/pdf", "%PDF-"]);
  for (const words of ["Anna Berg", "Sweden", "Yes, I want it", "I have a valid licence for this scooter.", BIKE])
    await expect(signedPage).toContainText(words);
  await expect(signedPage.locator("svg path")).toHaveCount(2);

  // Pick up says it too.
  await page.goto(orderAddress(id));
  await page.getByTestId("main-action").click();
  await expect(page.getByTestId("order-status")).toHaveText("Reserved");
  await leavePayment(page);
  await page.getByTestId("main-action").click();
  await expect(page.getByTestId("pickup-agreement")).toContainText("Signed by Anna Berg");
  await expect(page.getByTestId("pickup-agreement")).toContainText("Cover: Yes");
});

test("leaving, reload and closing: asked only when something is typed, and nothing is stored; a page out of the browser's memory is empty", async () => {
  test.setTimeout(120_000);
  const id = await newOrder(await person());
  const asked: string[] = [];
  let answer: "stay" | "go" = "stay";
  const onDialog = (dialog: import("@playwright/test").Dialog) => {
    asked.push(dialog.type());
    void (answer === "stay" ? dialog.dismiss() : dialog.accept());
  };
  page.on("dialog", onDialog);
  try {
    await give(id);
    await page.reload();
    await page.goBack();
    await expect(card()).toBeVisible();
    await page.evaluate(() => void setTimeout(() => window.history.forward()));
    await expect(signButton()).toBeVisible();
    expect(asked, "nothing typed").toEqual([]);

    await box("name").fill("Somebody Else");
    await page.evaluate(() => window.location.reload());
    await expect.poll(() => asked).toEqual(["beforeunload"]);
    await expect(box("name")).toHaveValue("Somebody Else");
    await page.evaluate(() => window.history.back());
    await expect.poll(() => asked.length).toBe(2);
    await expect(box("name")).toHaveValue("Somebody Else");
    answer = "go";
    await page.reload();
    expect(asked).toHaveLength(3);
    await expect(box("name")).toHaveValue("Anna Berg");

    // As the browser brings a page back out of its memory.
    await box("name").fill("Somebody Else");
    await answerAll();
    const again = page.waitForEvent("load");
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await again;
    await expect(box("name")).toHaveValue("Anna Berg");
    await emptied();
    expect(asked, "no question for that").toHaveLength(3);

    // Closing a tab with something typed.
    const tab = await page.context().newPage();
    await tab.goto(`${orderAddress(id)}/agreement`);
    await tab.locator("#at-name").fill("Somebody Else");
    const question = tab.waitForEvent("dialog");
    void tab.close({ runBeforeUnload: true });
    const dialog = await question;
    expect(dialog.type()).toBe("beforeunload");
    const closed = tab.waitForEvent("close");
    await dialog.accept();
    await closed;
  } finally {
    page.off("dialog", onDialog);
  }
  expect(await signedOn(id)).toBe(0);
});

test("signed out in another tab: said, everything stays, and Sign works after signing in; a role that may not is told", async () => {
  test.setTimeout(120_000);
  const id = await newOrder(await person());
  await give(id);
  await box("address").fill("Room 12");
  await answerAll();
  await draw();
  const kept = await page.context().cookies();
  await page.context().clearCookies();
  const refused = page.waitForResponse("**/api/agreement/sign");
  await signButton().click();
  expect([(await refused).status(), await (await refused).json()]).toEqual([401, { ok: false, reason: "signed_out" }]);
  await expect(said()).toContainText("Please give the device to the staff.");
  await expect(said()).toBeFocused();
  await expect(box("address")).toHaveValue("Room 12");
  await expect(drawn()).toHaveCount(2);
  expect(await signedOn(id)).toBe(0);

  // A mechanic signs in: 403, and everything still stays.
  await page.context().addCookies(kept);
  await rows("update platform.memberships set role = 'mechanic' where tenant_id = $1 and user_id = $2", [SHOP.id, userId]).catch(async () => {
    // The last owner can't be made anything else: straight in the table, for this test alone.
    await withLocalStackDb(async (c) => {
      await c.query("begin");
      await c.query("set local session_replication_role = replica");
      await c.query("update platform.memberships set role = 'mechanic' where tenant_id = $1 and user_id = $2", [SHOP.id, userId]);
      await c.query("commit");
    });
  });
  try {
    const mechanic = page.waitForResponse("**/api/agreement/sign");
    await signButton().click();
    expect((await mechanic).status()).toBe(403);
    await expect(said()).toContainText("Nothing was signed.");
    await expect(box("address")).toHaveValue("Room 12");
  } finally {
    await rows("update platform.memberships set role = 'owner' where tenant_id = $1 and user_id = $2", [SHOP.id, userId]);
  }

  // Signed out again; this time the staff sign in in the tab the page opens.
  await page.context().clearCookies();
  await signButton().click();
  const opened = page.context().waitForEvent("page");
  await said().getByRole("button", { name: "Staff: sign in again" }).click();
  const tab = await opened;
  await signIn(tab);
  await expect(tab).not.toHaveURL(/\/login/);
  await tab.close();
  await signButton().click();
  await expect(end()).toContainText("Thank you.");
  expect(await signedOn(id)).toBe(1);
});

test("the answer is lost, then the sign-in ends: never 'not signed', closed for typing; Try again finds the first", async () => {
  test.setTimeout(120_000);
  const id = await newOrder(await person());
  await give(id);
  await answerAll();
  await draw();
  await page.route("**/api/agreement/sign", async (route) => {
    await route.fetch();
    await route.abort();
  }, { times: 1 });
  await signButton().click();
  await expect(said()).toContainText("We don't know yet whether it arrived.");
  await expect(signButton()).toHaveText("Try again");
  await expect(box("name")).toBeDisabled();
  expect(await signedOn(id)).toBe(1);

  const kept = await page.context().cookies();
  await page.context().clearCookies();
  await signButton().click();
  await expect(said()).toContainText("Please give the device to the staff.");
  await expect(said()).toContainText("We don't know yet whether it arrived.");
  await expect(sheet()).not.toContainText("Nothing was signed");
  await expect(box("name")).toBeDisabled();

  // An error page in place of our answer is not known either.
  await page.context().addCookies(kept);
  await page.route("**/api/agreement/sign", (route) =>
    route.fulfill({ status: 502, contentType: "text/html", body: "<h1>Bad gateway</h1>" }), { times: 1 });
  await signButton().click();
  await expect(said()).toHaveText("We don't know yet whether it arrived.");
  await signButton().click();
  await expect(end()).toContainText("Thank you.");
  expect(await signedOn(id)).toBe(1);
});

test("the other language and new terms: what was typed stays, the rest is empty; the new version is signed", async () => {
  test.setTimeout(120_000);
  const id = await newOrder(await person());
  await give(id);
  await box("name").fill("Anna B. Berg");
  await answerAll();
  await draw();
  await page.getByRole("button", { name: "ไทย" }).click();
  await expect(sheet()).toHaveAttribute("lang", "th");
  await expect(box("name")).toHaveValue("Anna B. Berg");
  await emptied();
  await expect(sheet()).toContainText("สวีเดน");
  await expect(page.getByTestId("agreement-today")).toHaveText(/^\d+ [\u0E00-\u0E7F]+ 25\d\d$/);
  await page.getByRole("button", { name: "English" }).click();

  await answerAll();
  await draw();
  // Saved again with not a word changed: read again all the same.
  await saveTerms({ ...TERMS, en: { ...TERMS.en, terms: `${TERMS.en.terms}\n\nNew: call us first.` } });
  await signButton().click();
  await expect(sheet()).toContainText("The shop has new terms. Please read them again.");
  await expect(page.getByTestId("agreement-terms")).toContainText("New: call us first.");
  await expect(box("name")).toHaveValue("Anna B. Berg");
  await emptied();
  expect(await signedOn(id)).toBe(0);
  await answerAll();
  await draw();
  await signButton().click();
  await expect(end()).toContainText("Thank you.");
  expect(await rows("select v.version from platform.agreements a join platform.agreement_versions v on v.id = a.version_id where a.order_id = $1", [id])).toEqual([{ version }]);
});

test("something on the booking changed while the customer read: nothing signed, back to the staff", async () => {
  test.setTimeout(90_000);
  const id = await newOrder(await person());
  await give(id);
  await answerAll();
  await draw();
  await rows("update platform.locations set name = 'Second shop' where tenant_id = $1", [SHOP.id]);
  await signButton().click();
  await expect(end()).toContainText("Something on this booking was changed. Please give the device back.");
  await expect(end()).toContainText("Nothing was signed.");
  await expect(sheet()).not.toContainText("Anna Berg");
  expect(await signedOn(id)).toBe(0);
  await page.getByTestId("staff-continue").click();
  await expect(card()).toContainText("Not signed yet");
});

test("the shop's own hold ran out: at Sign nothing is signed and the staff hear why; the order says to reserve again, with no Give", async () => {
  test.setTimeout(90_000);
  const id = await newOrder(await person());
  await give(id);
  await answerAll();
  await draw();
  await rows("update platform.orders set hold_expires_at = now() - interval '1 minute' where id = $1", [id]);
  await signButton().click();
  await expect(end()).toContainText("Nothing was signed.");
  await expect(end()).toContainText("Staff: the hold on this order has run out. Reserve the order again");
  expect(await signedOn(id)).toBe(0);
  await page.getByTestId("staff-continue").click();
  await expect(card()).toContainText("The hold on this order has run out, so nothing can be signed now. Reserve the order again");
  await expect(card().getByTestId("give-agreement")).toHaveCount(0);
  await page.goto(`${orderAddress(id)}/agreement`);
  await expect(page.getByTestId("agreement-refused")).toContainText("Reserve the order again");
});

test("opened before midnight: the page's date is the shop's day when it is signed, whatever the tablet's clock says", async ({ browser, baseURL }) => {
  const id = await newOrder(await person());
  const context = await browser.newContext({ baseURL, viewport: TABLET, storageState: await page.context().storageState() });
  try {
    const tablet = await context.newPage();
    // Only the page's clock: the sign-in and the server keep theirs.
    await tablet.clock.install({ time: new Date("2019-06-01T10:00:00Z") });
    await tablet.goto(`${orderAddress(id)}/agreement`);
    const shopDay = (days: number) =>
      new Date(Date.now() + days * 86_400_000).toLocaleDateString("en-GB", { timeZone: "Asia/Bangkok", day: "numeric", month: "long", year: "numeric" });
    await expect(tablet.getByTestId("agreement-today")).toHaveText(shopDay(0));
    await tablet.clock.runFor(1_000);
    await tablet.clock.fastForward(86_400_000);
    await expect(tablet.getByTestId("agreement-today")).toHaveText(shopDay(1));
  } finally {
    await context.close();
  }
});

test("letters the papers can't print are named at their field; a hyphen from a web page and signs that turn the writing are put right", async () => {
  test.setTimeout(90_000);
  const anna = await person();
  const id = await newOrder(anna);
  await give(id);
  await box("name").fill("Жanna");
  await answerAll();
  await draw();
  await signButton().click();
  await expect(page.getByTestId("problem-name")).toHaveText("Please don't use Ж. Write it as in the passport.");
  await expect(box("name")).toBeFocused();
  await box("name").fill("\u202eAnna Berg\u202c");
  await box("phone").fill("081\u2011234\u20115678 9999999");
  await draw();
  await signButton().click();
  await expect(end()).toContainText("Thank you.");
  const [stored] = await rows<{ a: Record<string, unknown> }>("select to_jsonb(a) a from platform.agreements a where order_id = $1", [id]);
  expect(JSON.stringify(stored.a)).toContain("081-234-5678 9999999");
  expect(JSON.stringify(stored.a)).not.toMatch(/[\u202e\u202c\u2011]/);
});

test("something differs: Check and save; the name is never ticked in advance; a colleague's change is not overwritten", async () => {
  test.setTimeout(120_000);
  const anna = await person();
  const id = await newOrder(anna);
  await give(id);
  await box("name").fill("Anna B. Berg");
  await box("phone").fill("+46701234567");
  await box("address").fill("");
  await answerAll("no");
  await draw();
  await signButton().click();
  await page.getByTestId("staff-continue").click();
  await expect(page).toHaveURL(/\/agreements\/[0-9a-f-]{36}\/check$/);
  await expect(page.getByTestId("check-cover")).toHaveText("Cover: No");
  const row = (field: string) => page.getByTestId(`check-${field}`);
  await expect(row("name")).toContainText("Another person? Make a new order for them. Don't save the name here.");
  await expect(row("name").getByRole("checkbox")).not.toBeChecked();
  await expect(row("phone").getByRole("checkbox")).toBeChecked();
  await expect(row("address").getByRole("checkbox")).not.toBeChecked();
  await expect(row("email")).toHaveCount(0);

  await rows("update platform.customers set phone = '+66899999999' where id = $1", [anna.id]);
  await page.getByTestId("check-done").click();
  await expect(page.getByRole("alert").filter({ hasText: "Somebody changed this customer meanwhile. Nothing was saved." })).toBeVisible();
  await expect(row("phone")).toContainText("+66899999999");
  await expect(row("phone")).toContainText("+46701234567");
  const now = async () => (await rows("select full_name, phone, local_address from platform.customers where id = $1", [anna.id]))[0];
  expect(await now()).toMatchObject({ phone: "+66899999999" });
  await page.goto(orderAddress(id));
  await expect(card()).toContainText("To check");
  await card().getByRole("link", { name: "Check and save" }).click();
  await page.getByTestId("check-done").click();
  await expect(page).toHaveURL(new RegExp(`${orderAddress(id)}$`));
  await expect(card()).toContainText("Signed by Anna B. Berg");
  await expect(card()).not.toContainText("To check");
  expect(await now()).toEqual({ full_name: "Anna Berg", phone: "+46701234567", local_address: "Beach Hotel" });
});

test("an order without a customer: Add customer in Give's place, then Give; the route hears only our own page", async () => {
  test.setTimeout(90_000);
  const anna = await person("Clara Novak");
  await newOrder(null);
  await expect(card()).toContainText("An agreement needs a customer.");
  await expect(card().getByTestId("give-agreement")).toHaveCount(0);
  await card().getByTestId("agreement-add-customer").click();
  const dialog = page.getByRole("dialog", { name: "Add customer" });
  await dialog.getByLabel("Find a customer").fill(anna.name);
  await dialog.getByRole("button", { name: new RegExp(anna.name) }).click();
  await dialog.getByTestId("add-to-order").click();
  await expect(card().getByTestId("give-agreement")).toBeVisible();

  const origin = new URL(page.url()).origin;
  const post = (from?: string) =>
    page.request.post("/api/agreement/sign", { data: {}, headers: from ? { origin: from } : {}, maxRedirects: 0 });
  for (const from of ["https://evil.example", undefined]) {
    const answer = await post(from);
    expect([answer.status(), await answer.json()]).toEqual([403, { ok: false, reason: "wrong_address" }]);
  }
  expect((await post(origin)).status()).toBe(400);
  const big = await page.request.post("/api/agreement/sign", { data: "x".repeat(140_000), headers: { origin, "content-type": "application/json" } });
  expect(big.status()).toBe(413);
});

test("pictures of every screen, both languages", async () => {
  test.skip(!SHOTS, "only when asked for");
  test.setTimeout(400_000);
  for (const language of ["en", "th"] as const) {
    // One language written: the page takes it, and no buttons stand at its top.
    if (language === "th") await page.context().addCookies([{ name: localeCookie, value: "th", url: new URL(page.url()).origin }]);
    const look = async (name: string, full = true) => {
      for (const size of [{ width: 375, height: 812 }, TABLET, { width: 1280, height: 800 }]) {
        await page.setViewportSize(size);
        await page.waitForTimeout(250);
        expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth), `${name} ${size.width}`).toBeLessThanOrEqual(0);
        await page.screenshot({ path: `${SHOTS}/${name}-${language}-${size.width}.png`, fullPage: full });
      }
      await page.setViewportSize(TABLET);
    };
    await page.context().clearCookies({ name: localeCookie });
    const anna = await person();
    const id = await newOrder(anna);
    await page.context().addCookies([{ name: localeCookie, value: language, url: new URL(page.url()).origin }]);
    await page.reload();
    await look("01-order-not-signed");
    await give(id);
    if (language === "th") await page.getByRole("button", { name: "ไทย" }).click();
    await look("02-page-opened");
    await signButton().click();
    await look("03-something-missing");
    await answerAll();
    await page.getByTestId("open-signature").click();
    await look("04-signature-field", false);
    await page.keyboard.press("Escape");
    await box("name").fill("Anna B. Berg");
    await box("phone").fill("+46701234567");
    await draw();
    await look("05-filled-in");
    const kept = await page.context().cookies();
    await page.context().clearCookies();
    await signButton().click();
    await expect(said()).toBeVisible();
    await look("06-signed-out");
    await page.context().addCookies(kept);
    await page.route("**/api/agreement/sign", async (route) => {
      await route.fetch();
      await route.abort();
    }, { times: 1 });
    await signButton().click();
    await expect(signButton()).toBeEnabled();
    await look("07-not-known");
    await signButton().click();
    await expect(end()).toBeVisible();
    await look("08-thank-you", false);
    await page.getByTestId("staff-continue").click();
    await expect(page.getByTestId("check-done")).toBeVisible();
    await look("09-check-and-save");
    await page.goto(orderAddress(id));
    await look("10-order-signed-to-check");
    await card().locator("a").first().click();
    await expect(page.getByTestId("signed-agreement")).toBeVisible();
    await look("11-signed-page");
    await page.goto(orderAddress(id));
    await page.getByTestId("main-action").click();
    await expect(page.getByTestId("main-action")).toBeEnabled();
    await page.waitForTimeout(1_500);
    // The payment window opened by itself, in this language.
    await page.keyboard.press("Escape");
    await page.getByTestId("main-action").click();
    await expect(page.getByTestId("pickup-agreement")).toBeVisible();
    await look("12-pickup-signed", false);
    await page.goto(`/${SHOP.slug}/settings/agreement`);
    await look("13-settings");

    await page.context().clearCookies({ name: localeCookie });
    const other = await newOrder(await person());
    await page.context().addCookies([{ name: localeCookie, value: language, url: new URL(page.url()).origin }]);
    await give(other);
    if (language === "th") await page.getByRole("button", { name: "ไทย" }).click();
    await answerAll();
    await draw();
    await rows("update platform.locations set name = name || '.' where tenant_id = $1", [SHOP.id]);
    await signButton().click();
    await expect(end()).toBeVisible();
    await look("14-booking-changed", false);
    await page.goto(orderAddress(other));
    await give(other);
    if (language === "th") await page.getByRole("button", { name: "ไทย" }).click();
    await answerAll();
    await draw();
    await saveTerms({ ...TERMS, en: { ...TERMS.en, terms: `${TERMS.en.terms}\n\nVersion ${version + 1}.` } });
    await signButton().click();
    await expect(page.locator("#agreement-said")).toBeVisible();
    await look("15-new-terms", false);
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true })));
    await page.waitForLoadState("load");

    const inLanguage = async () => {
      await page.context().addCookies([{ name: localeCookie, value: language, url: new URL(page.url()).origin }]);
      await page.reload();
      await expect(card()).toBeVisible();
    };
    await page.context().clearCookies({ name: localeCookie });
    await newOrder(null);
    await inLanguage();
    await look("16-order-without-customer");
    await page.context().clearCookies({ name: localeCookie });
    await newOrder(await person(), "draft");
    await inLanguage();
    await card().getByTestId("give-agreement").click();
    await look("17-no-plate-chosen");
    await page.context().clearCookies({ name: localeCookie });
    await newOrder(await person());
    await inLanguage();
    await page.getByTestId("main-action").click();
    await page.waitForTimeout(1_500);
    // The payment window opened by itself, in this language.
    await page.keyboard.press("Escape");
    await page.getByTestId("main-action").click();
    await expect(page.getByTestId("pickup-agreement")).toBeVisible();
    await look("18-pickup-not-signed", false);
  }
  await page.context().clearCookies({ name: localeCookie });
});
