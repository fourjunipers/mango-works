import { expect as baseExpect, test, type Page, type Request } from "@playwright/test";
import { demo, mainNav } from "./helpers";
import {
  addProduct,
  BSR,
  dayAfter,
  farDay,
  placeOrder,
  releaseMade,
  service,
  setWhen,
  signInAs,
} from "./orders";
import { ownVehicle, retireOwned } from "./own-fleet";

/**
 * Customer profiles, the screens
 * (PR 2 of the plan), at 375 and 1280 px. Every customer changed here is made by the test
 * itself; the seed's own (Anna Demo) is only opened.
 */

// Each step waits on the server: more than the 5-second default when the
// machine is busy.
const expect = baseExpect.configure({ timeout: 15_000 });

const isPhone = (project: string) => project.startsWith("phone");
const LIST = `/${BSR}/customers`;

/** A name and a phone no other test or run uses. */
function person(what: string) {
  const digits = `${Date.now()}`.slice(-5) + `${Math.floor(Math.random() * 1000)}`.padStart(3, "0");
  return { name: `${what} ${digits} Demo`, phone: `+66 8${digits}`, digits };
}

const fits = (page: Page) =>
  page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth <= 1);

/**
 * What must hold on every page a test opens: no console error, and nothing
 * that was typed in any address the browser asked for.
 */
function watch(page: Page) {
  const errors: string[] = [];
  const addresses: string[] = [];
  page.on("console", (message) => {
    if (message.type() === "error") errors.push(message.text());
  });
  page.on("pageerror", (error) => errors.push(String(error)));
  page.on("request", (request) => addresses.push(decodeURIComponent(request.url())));
  return {
    clean(typed: string[]) {
      expect(errors).toEqual([]);
      for (const text of typed)
        expect(addresses.filter((address) => address.includes(text))).toEqual([]);
    },
  };
}

const reason = (page: Page, value: string) =>
  page.locator(`[data-testid="customer-refusal"][data-reason="${value}"]`);

/**
 * Opens a page and waits until its form answers: one filled in or sent
 * before the page's script is ready is reloaded empty by the browser.
 */
async function openLive(page: Page, url: string, id: string) {
  await page.goto(url);
  await page.waitForFunction((field) => {
    const input = document.getElementById(field);
    return !!input && Object.keys(input).some((key) => key.startsWith("__reactProps"));
  }, id);
}
const openAdd = (page: Page) => openLive(page, `${LIST}/new`, "full_name");
const openNewOrder = (page: Page) => openLive(page, `/${BSR}/new-order`, "customer-search");

/** Adds a customer through the form and waits for the profile. */
async function addCustomer(page: Page, who: { name: string; phone: string }) {
  await openAdd(page);
  await page.getByLabel("Name", { exact: true }).fill(who.name);
  await page.getByLabel("Phone", { exact: true }).fill(who.phone);
  await page.getByRole("button", { name: "Save customer" }).click();
  await expect(page.getByRole("heading", { level: 1, name: who.name })).toBeVisible();
  return page.url();
}

async function flag(page: Page, why: string) {
  await page.getByRole("button", { name: "Set Do not rent" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Reason").fill(why);
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByTestId("flag-notice")).toContainText(why);
}

test.afterEach(async () => {
  try {
    await releaseMade();
  } finally {
    await retireOwned();
  }
});

test("a customer is found by phone, typed another way, and Back finds the search as it was left", async ({
  page,
}) => {
  const seen = watch(page);
  await signInAs(page, demo.bsrStaff, LIST);
  const search = page.getByLabel("Search customers").first();
  // The seed has +66 81 000 0001: the national number finds it.
  await search.fill("081 000 0001");
  const anna = page.getByTestId("customer-row").filter({ hasText: "Anna Demo" });
  await expect(anna).toHaveCount(1);
  await expect(page.getByTestId("customer-row")).toHaveCount(1);
  await expect(page.getByTestId("customer-count")).toHaveText("1 customer");
  expect(await fits(page)).toBe(true);
  await anna.getByRole("link").click();
  await expect(page.getByRole("heading", { level: 1, name: "Anna Demo" })).toBeVisible();
  await page.goBack();
  await expect(search).toHaveValue("081 000 0001");
  await expect(page.getByTestId("customer-row")).toHaveCount(1);
  expect(new URL(page.url()).search).toBe("");
  seen.clean(["0001"]);
});

test("adding a customer shows a possible duplicate, and \"Add as a new customer\" still saves", async ({ page }) => {
  const seen = watch(page);
  const first = person("First");
  await signInAs(page, demo.bsrStaff, LIST);
  await addCustomer(page, first);

  await page.goto(LIST);
  await page.getByRole("link", { name: "Add customer" }).click();
  await page.getByLabel("Name", { exact: true }).fill(`Second ${first.digits} Demo`);
  // The same number as it is said in Thailand.
  await page.getByLabel("Phone", { exact: true }).fill(`08${first.digits}`);
  const hint = page.getByTestId("existing-customers");
  await expect(hint).toContainText(first.name);
  await expect(hint).toContainText("Same phone");
  await expect(hint.getByRole("link")).toHaveAttribute("target", "_blank");
  await expect(hint.getByRole("button", { name: `Use ${first.name}`, exact: true })).toBeVisible();
  await expect(hint.getByRole("button", { name: "Add as a new customer" })).toBeVisible();
  // The rest by keyboard: a tag with Enter, then Enter saves.
  await page.getByLabel("Tags").focus();
  await page.keyboard.type("Long stay");
  await page.keyboard.press("Enter");
  await expect(page.getByTestId("form-tags")).toContainText("Long stay");
  expect(await fits(page)).toBe(true);
  // Enter does not save past the choices: it goes to them.
  await page.keyboard.press("Enter");
  await expect(hint).toBeFocused();
  const asNew = hint.getByRole("button", { name: "Add as a new customer" });
  // The choices take no press for the first half second.
  await expect(asNew).toBeEnabled();
  await asNew.press("Enter");
  await expect(
    page.getByRole("heading", { level: 1, name: `Second ${first.digits} Demo` }),
  ).toBeVisible();
  await expect(page.getByTestId("customer-chips")).toContainText("Long stay");
  seen.clean([first.digits, "Long stay"]);
});

test("editing: a copy saved elsewhere is reloaded under what was typed, a lost connection keeps it, and text stays text", async ({
  page,
  context,
}) => {
  test.setTimeout(90_000);
  const who = person("Edit");
  await signInAs(page, demo.bsrManager, LIST);
  const profile = await addCustomer(page, who);
  await page.getByRole("link", { name: "Edit" }).click();
  const markup = `<img src=x onerror=alert(1)> <b>bold</b>`;
  await page.getByLabel("Notes").fill(markup);

  // Someone else changes the address meanwhile.
  const other = await context.newPage();
  await openLive(other, `${profile}/edit`, "full_name");
  await other.getByLabel("Local address").fill("Hotel Demo, room 5");
  await other.getByRole("button", { name: "Save customer" }).click();
  await expect(other.getByText("Hotel Demo, room 5").first()).toBeVisible();
  await other.close();

  await page.getByRole("button", { name: "Save customer" }).click();
  await expect(reason(page, "stale")).toBeVisible();
  await expect(page.getByLabel("Notes")).toHaveValue(markup);
  await page.getByRole("button", { name: "Reload" }).click();
  await expect(page.getByLabel("Local address")).toHaveValue("Hotel Demo, room 5");
  await expect(page.getByLabel("Notes")).toHaveValue(markup);

  // The connection drops as it is sent.
  await page.route("**/customers/**", (route) =>
    route.request().method() === "POST" ? route.abort() : route.continue(),
  );
  await page.getByRole("button", { name: "Save customer" }).click();
  await expect(reason(page, "no_answer")).toBeVisible();
  await expect(page.getByLabel("Notes")).toHaveValue(markup);
  expect(await fits(page)).toBe(true);
  await page.unroute("**/customers/**");

  await page.getByRole("button", { name: "Save customer" }).click();
  await expect(page).toHaveURL(profile);
  // Both changes are there, and the note is text.
  await expect(page.getByText("Hotel Demo, room 5").first()).toBeVisible();
  await expect(page.getByText(markup).first()).toBeVisible();
  await expect(page.locator("main img[src=x]")).toHaveCount(0);
});

test("Do not rent: a manager sets it with a reason, staff see it and can't change it, a manager clears it", async ({
  page,
  browser,
}) => {
  test.setTimeout(90_000);
  const seen = watch(page);
  const who = person("Flag");
  await signInAs(page, demo.bsrManager, LIST);
  const profile = await addCustomer(page, who);
  // No reason: nothing is sent.
  await page.getByRole("button", { name: "Set Do not rent" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Save", exact: true }).click();
  await expect(dialog.getByText("Write a reason.")).toBeVisible();
  await expect(dialog.getByLabel("Reason")).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  const why = `Bent the front wheel ${who.digits}`;
  await flag(page, why);
  expect(await fits(page)).toBe(true);

  const staff = await (await browser.newContext({ viewport: page.viewportSize() })).newPage();
  await signInAs(staff, demo.bsrStaff, new URL(profile).pathname);
  await expect(staff.getByTestId("flag-notice")).toContainText(why);
  await expect(staff.getByRole("link", { name: "Edit" })).toBeVisible();
  await expect(staff.getByRole("button", { name: /Do not rent|Change reason/ })).toHaveCount(0);
  await staff.context().close();

  await page.goto(LIST);
  await page.getByRole("button", { name: "Do not rent" }).click();
  await page.getByLabel("Search customers").first().fill(who.digits);
  const row = page.getByTestId("customer-row");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Do not rent");
  await row.getByRole("link").click();
  await page.getByRole("button", { name: "Clear Do not rent" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Clear Do not rent" }).click();
  await expect(page.getByTestId("flag-notice")).toHaveCount(0);
  // The reason stays in the changes.
  await expect(page.getByTestId("customer-changes")).toContainText(why);
  seen.clean([who.digits]);
});

test("an order opens from the profile, and its customer card opens the profile", async ({ page }) => {
  const seen = watch(page);
  await signInAs(page, demo.bsrStaff, LIST);
  await page.getByLabel("Search customers").first().fill("Anna Demo");
  await page.getByTestId("customer-row").filter({ hasText: "Anna Demo" }).getByRole("link").click();
  await expect(page.getByTestId("totals-THB")).toHaveCount(1);
  const order = page.getByTestId("customer-orders").getByTestId("order-row").first();
  const number = await order.getAttribute("data-number");
  await order.getByRole("link").first().click();
  await expect(page.getByRole("heading", { level: 1 })).toContainText(number!);
  await page.getByRole("link", { name: "Anna Demo" }).click();
  await expect(page.getByRole("heading", { level: 1, name: "Anna Demo" })).toBeVisible();
  expect(await fits(page)).toBe(true);
  seen.clean(["Anna"]);
});

test("New order with a flagged customer: warned with the reason, reserved all the same, and the order page shows it", async ({
  page,
}) => {
  service(); // skipped against a deploy preview: the vehicle is made through the API
  test.setTimeout(120_000);
  const seen = watch(page);
  const who = person("Warned");
  const why = `Kept the bike two days ${who.digits}`;
  const own = await ownVehicle("flagged customer", { prefix: "CUS" });
  await signInAs(page, demo.bsrManager, LIST);
  await addCustomer(page, who);
  await flag(page, why);

  await openNewOrder(page);
  await page.getByLabel("Find a customer").fill(`08${who.digits}`);
  const hit = page.locator("#customer-results").getByRole("button", { name: new RegExp(who.name) });
  await expect(hit).toContainText("Do not rent");
  await hit.click();
  const warning = page.getByTestId("do-not-rent");
  await expect(warning).toHaveAttribute("role", "alert");
  await expect(warning).toContainText(why);
  await expect(warning).toContainText("You can still make the order.");
  await addProduct(page, own.name);
  const day = farDay();
  await setWhen(page, "Pickup", day, "10:00");
  await setWhen(page, "Return", dayAfter(day), "10:00");
  expect(await fits(page)).toBe(true);
  await placeOrder(page, "Reserve");
  await expect(page.getByTestId("order-status")).toHaveText("Reserved");
  await expect(page.getByTestId("do-not-rent")).toContainText(why);
  expect(await fits(page)).toBe(true);
  seen.clean([who.digits]);
});

test("New order's quick add shows a possible duplicate: one tap uses them, warning and all; saving a new one still works", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const seen = watch(page);
  const who = person("Known");
  const why = `Lost the key twice ${who.digits}`;
  await signInAs(page, demo.bsrManager, LIST);
  await addCustomer(page, who);
  await flag(page, why);

  const quickAdd = async (name: string) => {
    await openNewOrder(page);
    await page.getByRole("button", { name: "Add a new customer" }).click();
    await page.getByLabel("Name", { exact: true }).fill(name);
    await page.getByLabel("Phone", { exact: true }).fill(`08${who.digits}`);
  };
  const hint = page.getByTestId("existing-customers");
  const save = page.getByRole("button", { name: "Save customer" });
  const picked = page.getByTestId("new-customer");

  await quickAdd(`Other ${who.digits} Demo`);
  // The hint must not move Save under a finger.
  const before = await save.boundingBox();
  await expect(hint).toContainText(who.name);
  await expect(hint).toContainText("Same phone");
  await expect(hint).toContainText("Do not rent");
  expect(await save.boundingBox()).toEqual(before);
  expect(await fits(page)).toBe(true);
  // Once the phone is another, the hint for the old one is gone.
  await page.getByLabel("Phone", { exact: true }).fill("");
  await expect(hint).toHaveCount(0);
  await page.getByLabel("Phone", { exact: true }).fill(`08${who.digits}`);
  // By keyboard: Save, Cancel, then the customer's button.
  const use = hint.getByRole("button", { name: `Use ${who.name}`, exact: true });
  await expect(use).toBeVisible();
  await save.focus();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await expect(use).toBeFocused();
  // The choices take no press for the first half second.
  await expect(use).toBeEnabled();
  await page.keyboard.press("Enter");
  await expect(picked).toHaveText(who.name);
  await expect(page.getByTestId("do-not-rent")).toContainText(why);

  // A hint, never a block: the same number is saved as a new customer.
  await quickAdd(`Other ${who.digits} Demo`);
  await hint.getByRole("button", { name: "Add as a new customer" }).click();
  await expect(picked).toHaveText(`Other ${who.digits} Demo`);
  seen.clean([who.digits]);
});

test("the same phone: these details go only where there is nothing yet, shown first, from New order and from Customers", async ({
  page,
  context,
}) => {
  test.setTimeout(120_000);
  const seen = watch(page);
  const who = person("Saved");
  await signInAs(page, demo.bsrStaff, LIST);
  const profile = await addCustomer(page, who);
  const hint = page.getByTestId("existing-customers");
  const adds = hint.getByTestId("will-be-added");
  const add = hint.getByRole("button", { name: `Use ${who.name} and add these details` });
  const mail = `saved${who.digits}@demo.test`;

  // New order: there is no email yet, so it is added; the name typed is not.
  await openNewOrder(page);
  await page.getByRole("button", { name: "Add a new customer" }).click();
  await page.getByLabel("Name", { exact: true }).fill(`Typed ${who.digits}`);
  await page.getByLabel("Phone", { exact: true }).fill(`08${who.digits}`);
  await expect(hint).toContainText(who.name);
  await expect(add).toHaveCount(0);
  await page.getByLabel("Email", { exact: true }).fill(mail);
  await expect(adds).toContainText(mail);
  await expect(adds).not.toContainText("Typed");
  expect(await fits(page)).toBe(true);
  await add.click();
  await expect(page.getByTestId("new-customer")).toHaveText(who.name);
  await expect(page.getByText(mail)).toBeVisible();

  // Customers: they have an email now, so another one is not offered.
  await openAdd(page);
  await page.getByLabel("Name", { exact: true }).fill(`Typed ${who.digits}`);
  await page.getByLabel("Phone", { exact: true }).fill(`08${who.digits}`);
  await page.getByLabel("Email", { exact: true }).fill(`other${who.digits}@demo.test`);
  await page.getByLabel("LINE ID").fill(`line${who.digits}`);
  await page.getByLabel("Notes").fill("Likes the blue one");
  await expect(adds).toContainText(`line${who.digits}`);
  await expect(adds).toContainText("Likes the blue one");
  await expect(adds).not.toContainText("other");

  // Someone writes a note on them meanwhile: nothing is saved over it.
  const other = await context.newPage();
  await openLive(other, `${profile}/edit`, "full_name");
  await other.getByLabel("Notes").fill("Their own note");
  await other.getByRole("button", { name: "Save customer" }).click();
  await expect(other.getByText("Their own note").first()).toBeVisible();
  await other.close();
  await add.click();
  await expect(reason(page, "stale")).toBeVisible();
  await expect(page.getByLabel("LINE ID")).toHaveValue(`line${who.digits}`);
  // Read again: the note is no longer one of the details.
  await expect(adds).toContainText(`line${who.digits}`);
  await expect(adds).not.toContainText("blue");
  expect(await fits(page)).toBe(true);
  await add.click();
  await expect(page).toHaveURL(profile);
  const main = page.getByRole("main");
  await expect(page.getByRole("heading", { level: 1, name: who.name })).toBeVisible();
  await expect(main).toContainText(`line${who.digits}`);
  await expect(main).toContainText(mail);
  await expect(main).toContainText("Their own note");
  await expect(main).not.toContainText("blue");
  await expect(main).not.toContainText(`other${who.digits}`);
  seen.clean([who.digits]);
});

test("on Customers, Save offers the choices first when they were not on screen yet; the same name alone does not stop it", async ({
  page,
}) => {
  const who = person("Quick");
  await signInAs(page, demo.bsrStaff, LIST);
  const profile = await addCustomer(page, who);
  const hint = page.getByTestId("existing-customers");
  const type = async (name: string, phone: string) => {
    await openAdd(page);
    await page.getByLabel("Name", { exact: true }).fill(name);
    if (phone) await page.getByLabel("Phone", { exact: true }).fill(phone);
    // At once: before the check that runs while typing.
    await page.getByRole("button", { name: "Save customer" }).click();
  };
  await type(`Other ${who.digits} Demo`, `08${who.digits}`);
  await expect(hint).toContainText(who.name);
  await expect(page).toHaveURL(/\/customers\/new$/);
  await hint.getByRole("button", { name: `Use ${who.name}`, exact: true }).click();
  await expect(page).toHaveURL(profile);
  await type(who.name, "");
  await expect(page.getByRole("heading", { level: 1, name: who.name })).toBeVisible();
  expect(page.url()).not.toBe(profile);
});

/** New order's quick add, typed and saved at once: before the check that runs while typing. */
async function saveAtOnce(page: Page, name: string, phone: string) {
  await openNewOrder(page);
  await page.getByRole("button", { name: "Add a new customer" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Phone", { exact: true }).fill(phone);
  await page.getByRole("button", { name: "Save customer" }).click();
}

/** The customers a search on Customers finds. */
async function found(page: Page, q: string, count: string) {
  await page.goto(LIST);
  await page.getByRole("searchbox", { name: "Search customers" }).fill(q);
  await page.keyboard.press("Enter");
  await expect(page.getByText(count, { exact: true })).toBeVisible();
}

test("New order: a known phone saved at once gives the choices, and no second customer", async ({ page }) => {
  test.setTimeout(90_000);
  const seen = watch(page);
  const who = person("Once");
  await signInAs(page, demo.bsrStaff, LIST);
  await addCustomer(page, who);
  const hint = page.getByTestId("existing-customers");
  const picked = page.getByTestId("new-customer");

  await saveAtOnce(page, `Other ${who.digits} Demo`, `08${who.digits}`);
  await expect(hint).toContainText(who.name);
  await expect(hint.getByRole("button", { name: `Use ${who.name}`, exact: true })).toBeVisible();
  await expect(hint.getByRole("button", { name: "Add as a new customer" })).toBeVisible();
  // The keyboard and a screen reader are taken to them.
  await expect(hint).toBeFocused();
  await expect(picked).toHaveCount(0);
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(`Other ${who.digits} Demo`);
  expect(await fits(page)).toBe(true);
  // The typed name has the same digits: a second one would be found too.
  await found(page, who.digits, "1 customer");

  // Added as new on purpose: then there are two.
  await saveAtOnce(page, `Other ${who.digits} Demo`, `08${who.digits}`);
  await hint.getByRole("button", { name: "Add as a new customer" }).click();
  await expect(picked).toHaveText(`Other ${who.digits} Demo`);
  await found(page, who.digits, "2 customers");
  seen.clean([who.digits]);
});

for (const place of ["New order", "Customers"] as const)
  test(`${place}: when the check before Save fails or takes too long, it says so, keeps what was typed and saves nothing`, async ({
    page,
    context,
  }) => {
    test.setTimeout(120_000);
    const who = person("Unsure");
    const phone = `08${who.digits}`;
    await signInAs(page, demo.bsrStaff, LIST);
    const again = page.getByRole("alert").filter({ hasText: "Please try again" });
    const save = page.getByRole("button", { name: "Save customer" });
    for (const how of ["fails", "takes too long"]) {
      await (place === "New order" ? openNewOrder(page) : openAdd(page));
      if (place === "New order") await page.getByRole("button", { name: "Add a new customer" }).click();
      await page.route("**/*", async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        if (how === "fails") return route.abort();
        // No answer, until unroute() below lets it go.
      });
      await page.getByLabel("Name", { exact: true }).fill(who.name);
      await page.getByLabel("Phone", { exact: true }).fill(phone);
      await save.click();
      await expect(again).toBeVisible();
      await expect(page.getByLabel("Name", { exact: true })).toHaveValue(who.name);
      await expect(page.getByLabel("Phone", { exact: true })).toHaveValue(phone);
      await expect(save).toBeEnabled();
      expect(await fits(page)).toBe(true);
      await page.unroute("**/*");
    }
    const other = await context.newPage();
    await found(other, who.digits, "No customer matches.");
    // The connection is back: the same press saves, once.
    await save.click();
    await expect(
      place === "New order"
        ? page.getByTestId("new-customer")
        : page.getByRole("heading", { level: 1 }),
    ).toHaveText(who.name);
    await found(other, who.digits, "1 customer");
  });

const places = ["New order", "Customers"] as const;
type Place = (typeof places)[number];

/** The form a customer is added with, open and filled in. */
async function fillIn(page: Page, place: Place, name: string, phone: string) {
  await (place === "New order" ? openNewOrder(page) : openAdd(page));
  if (place === "New order") await page.getByRole("button", { name: "Add a new customer" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  if (phone) await page.getByLabel("Phone", { exact: true }).fill(phone);
}

/**
 * The last line of a test that holds or loses answers: what is still on its
 * way (the check while typing, say) ends first. One cut off by the end of its
 * test fails the whole run, outside any test.
 */
const letThemEnd = (page: Page) => page.unrouteAll({ behavior: "wait" });

/** A server action that sends `text`. */
const sends = (request: Request, text: string) =>
  request.method() === "POST" && (request.postData() ?? "").includes(text);

/**
 * Holds every server action (or those that send `text`) until `go()`; the
 * test says when each answer comes. `answers` is what the page was given, in
 * order. End with letThemEnd().
 */
async function hold(page: Page, text = "") {
  let go = () => {};
  const gate = new Promise<void>((open) => (go = open));
  const answers: string[] = [];
  await page.route("**/*", async (route) => {
    if (!sends(route.request(), text)) return route.fallback();
    await gate;
    const response = await route.fetch();
    answers.push(await response.text());
    await route.fulfill({ response });
  });
  return { go, answers };
}

/** What one server action did is kept, but its answer never comes back. End with letThemEnd(). */
const loseAnswers = (page: Page) =>
  page.route("**/*", async (route) => {
    if (route.request().method() !== "POST") return route.fallback();
    await route.fetch();
    await route.abort();
  });

/** The customer was added: picked on New order, their profile on Customers. */
const added = (page: Page, place: Place, name: string) =>
  place === "New order"
    ? expect(page.getByTestId("new-customer")).toHaveText(name)
    : expect(page.getByRole("heading", { level: 1, name })).toBeVisible();

for (const place of places) {
  test(`${place}: Save with the choices on screen saves nothing and goes to them`, async ({ page, context }) => {
    test.setTimeout(90_000);
    const who = person("Shown");
    await signInAs(page, demo.bsrStaff, LIST);
    await addCustomer(page, who);
    const hint = page.getByTestId("existing-customers");
    const save = page.getByRole("button", { name: "Save customer" });
    await fillIn(page, place, `Other ${who.digits} Demo`, `08${who.digits}`);
    await expect(hint).toContainText(who.name);
    const other = await context.newPage();
    // Twice: the second press is no more a choice than the first.
    for (let press = 0; press < 2; press++) {
      await save.click();
      await expect(hint).toBeFocused();
      await expect(hint.getByText("Choose one:")).toBeInViewport();
      await save.focus();
    }
    await found(other, who.digits, "1 customer");
    await hint.getByRole("button", { name: "Add as a new customer" }).click();
    await added(page, place, `Other ${who.digits} Demo`);
    await found(other, who.digits, "2 customers");
  });

  for (const second of ["Save customer", "Add as a new customer", "Use"])
    test(`${place}: a double tap whose second tap lands on "${second}" as the choices appear does nothing`, async ({
      page,
      context,
    }) => {
      test.setTimeout(90_000);
      const who = person("Twice");
      await signInAs(page, demo.bsrStaff, LIST);
      await addCustomer(page, who);
      const hint = page.getByTestId("existing-customers");
      const held = await hold(page);
      await fillIn(page, place, `Other ${who.digits} Demo`, `08${who.digits}`);
      await page.getByRole("button", { name: "Save customer" }).click();
      // The second tap: in the first frame that shows the choices.
      const tap = page.evaluate(
        (name) =>
          new Promise<void>((done) => {
            const look = () => {
              const button = [...document.querySelectorAll("button")].find(
                (b) => b.textContent!.trim() === name && !b.disabled,
              );
              if (!document.getElementById("existing-customers") || !button) {
                requestAnimationFrame(look);
                return;
              }
              button.click();
              done();
            };
            look();
          }),
        second === "Use" ? `Use ${who.name}` : second,
      );
      held.go();
      await tap;
      await expect(hint).toBeFocused();
      await expect(page.getByRole("button", { name: "Save customer" })).toBeEnabled();
      const other = await context.newPage();
      await found(other, who.digits, "1 customer");
      await expect(hint).toBeVisible();
      await expect(page.getByTestId("new-customer")).toHaveCount(0);
      // A moment later the same choice is taken.
      await hint.getByRole("button", { name: `Use ${who.name}`, exact: true }).click();
      await added(page, place, who.name);
      await letThemEnd(page);
    });

  test(`${place}: Cancel is off while a save is on its way`, async ({ page }) => {
    const who = person("Sent");
    await signInAs(page, demo.bsrStaff, LIST);
    const held = await hold(page);
    await fillIn(page, place, who.name, "");
    await page.getByRole("button", { name: "Save customer" }).click();
    await expect(page.getByRole("button", { name: "Cancel" })).toBeDisabled();
    held.go();
    await added(page, place, who.name);
    await letThemEnd(page);
  });

  for (const how of ["with only a name", "as new"] as const)
    test(`${place}: a customer saved ${how} whose answer is lost: it says so before it can be sent again`, async ({
      page,
      context,
    }) => {
      test.setTimeout(90_000);
      const who = person("Lost");
      await signInAs(page, demo.bsrStaff, LIST);
      if (how === "as new") await addCustomer(page, who);
      await fillIn(page, place, `Other ${who.digits} Demo`, how === "as new" ? `08${who.digits}` : "");
      const add = page.getByTestId("existing-customers").getByRole("button", { name: "Add as a new customer" });
      if (how === "as new") await expect(add).toBeVisible();
      await loseAnswers(page);
      await (how === "as new" ? add : page.getByRole("button", { name: "Save customer" })).click();
      const said = page.getByRole("alert").filter({ hasText: "It may have been saved: check before sending it again" });
      await expect(said).toBeFocused();
      await expect(said).toBeInViewport();
      await expect(page.getByLabel("Name", { exact: true })).toHaveValue(`Other ${who.digits} Demo`);
      expect(await fits(page)).toBe(true);
      // It was saved, once.
      const other = await context.newPage();
      await found(other, who.digits, how === "as new" ? "2 customers" : "1 customer");
      await letThemEnd(page);
    });

  test(`${place}: an answer to the typing check after "Please try again" shows no choices`, async ({ page }) => {
    test.setTimeout(90_000);
    const who = person("Late");
    await signInAs(page, demo.bsrStaff, LIST);
    await addCustomer(page, who);
    const hint = page.getByTestId("existing-customers");
    const save = page.getByRole("button", { name: "Save customer" });
    // Only the checks send the phone: New order asks for other things too.
    const phone = `08${who.digits}`;
    const held = await hold(page, phone);
    const typing = page.waitForRequest((request) => sends(request, phone));
    await fillIn(page, place, `Other ${who.digits} Demo`, phone);
    const sent = await typing;
    await save.click();
    const again = page.getByRole("alert").filter({ hasText: "Please try again" });
    await expect(again).toBeVisible();
    // The page sends one action at a time: the check before Save, waiting in
    // line, goes out only when the page has read the late answer.
    const next = page.waitForRequest((request) => sends(request, phone) && request !== sent);
    held.go();
    await next;
    expect(held.answers[0]).toContain(who.name);
    await page.waitForTimeout(1500);
    await expect(hint).toHaveCount(0);
    await expect(again).toBeVisible();
    await save.click();
    await expect(hint).toContainText(who.name);
    await letThemEnd(page);
  });
}

test("New order: a check cancelled on its way never replaces the customer picked meanwhile", async ({ page }) => {
  const who = person("Dropped");
  await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
  await page.getByLabel("Find a customer").fill("Anna Demo");
  const anna = page.locator("#customer-results").getByRole("button").first();
  await expect(anna).toContainText("Anna Demo");
  await page.getByRole("button", { name: "Add a new customer" }).click();
  const held = await hold(page);
  await page.getByLabel("Name", { exact: true }).fill(who.name);
  await page.getByLabel("Phone", { exact: true }).fill(who.phone);
  await page.getByRole("button", { name: "Save customer" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await anna.click();
  const picked = page.getByTestId("new-customer");
  await expect(picked).toHaveText("Anna Demo");
  held.go();
  await page.waitForTimeout(1500);
  await expect(picked).toHaveText("Anna Demo");
  await letThemEnd(page);
  await found(page, who.digits, "No customer matches.");
});

test("New order: a check cancelled on its way saves nothing when the form is opened again", async ({ page }) => {
  const who = person("Reopened");
  await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
  // What was searched for is the name the form opens with, both times.
  await page.getByLabel("Find a customer").fill(who.name);
  const open = page.getByRole("button", { name: "Add a new customer" });
  await open.click();
  const held = await hold(page);
  await page.getByLabel("Phone", { exact: true }).fill(who.phone);
  await page.getByRole("button", { name: "Save customer" }).click();
  await page.getByRole("button", { name: "Cancel" }).click();
  await open.click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveValue(who.name);
  held.go();
  await page.waitForTimeout(1500);
  await expect(page.getByTestId("new-customer")).toHaveCount(0);
  await expect(page.getByLabel("Phone", { exact: true })).toHaveValue(who.phone);
  await letThemEnd(page);
  await found(page, who.digits, "No customer matches.");
});

test("an archived customer is in the Do not rent list, which says so, and can't be used on New order", async ({
  page,
}) => {
  const seen = watch(page);
  const who = person("Archived");
  await signInAs(page, demo.bsrManager, LIST);
  await addCustomer(page, who);
  await flag(page, `Never paid ${who.digits}`);
  await page.getByRole("button", { name: "Archive customer" }).click();
  await expect(page.getByRole("button", { name: "Bring customer back" })).toBeVisible();

  await page.goto(LIST);
  const note = page.getByText("Archived customers are shown here too.");
  await expect(note).toHaveCount(0);
  await page.getByRole("button", { name: "Do not rent" }).click();
  await expect(note).toBeVisible();
  await page.getByLabel("Search customers").first().fill(who.digits);
  const row = page.getByTestId("customer-row");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Do not rent");
  await expect(row).toContainText("Archived");
  expect(await fits(page)).toBe(true);

  await openNewOrder(page);
  await page.getByRole("button", { name: "Add a new customer" }).click();
  await page.getByLabel("Name", { exact: true }).fill(who.name);
  const hint = page.getByTestId("existing-customers");
  await expect(hint).toContainText("Archived");
  await expect(hint.getByRole("button")).toHaveCount(0);
  await expect(hint.getByRole("link", { name: new RegExp(who.name) })).toHaveAttribute(
    "href",
    /\/customers\//,
  );
  expect(await fits(page)).toBe(true);
  seen.clean([who.digits]);
});

for (const [role, email] of [
  ["owner", demo.bsrOwner],
  ["manager", demo.bsrManager],
  ["staff", demo.bsrStaff],
] as const)
  test(`${role}: Customers opens from the menu`, async ({ page }, info) => {
    const phone = isPhone(info.project.name);
    await signInAs(page, email, phone ? `/${BSR}/me` : `/${BSR}`);
    const place = phone ? page.getByRole("main") : mainNav(page, false);
    await place.getByRole("link", { name: "Customers", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Customers" })).toBeVisible();
    await expect(page.getByTestId("customer-list")).toBeVisible();
  });

for (const [role, email] of [
  ["mechanic", demo.bsrMechanic],
  ["driver", demo.bsrDriver],
] as const)
  test(`${role}: no Customers in the menu, and every address refuses`, async ({ page }) => {
    await signInAs(page, email, `/${BSR}/me`);
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    await expect(page.locator(`a[href*="${LIST}"]`)).toHaveCount(0);
    const nobody = "00000000-0000-4000-8000-000000000000";
    for (const path of ["", "/new", `/${nobody}`, `/${nobody}/edit`]) {
      await page.goto(`${LIST}${path}`);
      await expect(page.getByTestId("customers-closed")).toHaveAttribute(
        "data-reason",
        "not_allowed",
      );
      await expect(page.getByLabel("Search customers")).toHaveCount(0);
      await expect(page.getByTestId("customer-form")).toHaveCount(0);
    }
  });

test("in Thai the list, a profile, the form and the flag fit the screen", async ({
  page,
  context,
}) => {
  const seen = watch(page);
  const who = person("Thai");
  await signInAs(page, demo.bsrManager, LIST);
  const profile = await addCustomer(page, who);
  await flag(page, "คืนรถช้าสองวัน ไม่ยอมจ่ายค่าปรับ");
  await context.addCookies([
    { name: "mw_locale", value: "th", url: new URL(page.url()).origin },
  ]);
  for (const address of [LIST, `${LIST}/new`, `${profile}/edit`, profile]) {
    await page.goto(address);
    await expect(page.locator("html")).toHaveAttribute("lang", "th");
    await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
    // No English words left, and no message key shown.
    await expect(page.getByRole("main")).not.toContainText(/Customers\.|Do not rent|Save customer/);
    expect(await fits(page), address).toBe(true);
  }
  await page.getByRole("button", { name: "แก้เหตุผล" }).click();
  await expect(page.getByRole("dialog").getByLabel("เหตุผล")).toBeVisible();
  expect(await fits(page)).toBe(true);
  seen.clean([]);
});
