// Fleet care 6 (issue 337): the fleet care screens in a browser, as a
// shop's owner: a vehicle of a shop with no schedule; a product's schedule
// saved and the vehicle's list changing with it; "last done"; the vehicle's
// own schedule and back; a renewal corrected; the shop's tasks; and an
// answer that never comes.
//
// The shop is made by careShop() and taken away after. The tests follow one
// another on the one vehicle, so they run in order and stop at the first
// that fails.
import { test, type Page } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { asWritten } from "../tests/as-written";
import { careShop, day, expect, fitsThePhone as fits } from "./care-shop";

test.describe.configure({ mode: "serial" });

const { SHOP, BIKE, UNIT, open, close, role, trackCosts } = careShop("care");

let page: Page;

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  page = await open(browser, baseURL);
});
test.afterAll(close);

const service = () => page.getByRole("region", { name: "Service", exact: true });
const lines = () => service().getByTestId("service-tasks").getByRole("listitem");
const openVehicle = () => page.goto(`/${SHOP.slug}/fleet/units/${UNIT}`);
const fitsThePhone = () => fits(page);

test("a shop with no schedule: nothing is due, and the button leads to where it is set", async () => {
  await openVehicle();
  await expect(service()).toContainText(
    `Nothing is due here until a service schedule is saved for ${BIKE.name}.`,
  );
  await expect(service().getByTestId("service-tasks")).toHaveCount(0);
  await fitsThePhone();
  await service().getByRole("link", { name: "Set the service schedule" }).click();
  await expect(page.getByTestId("schedule-editor")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save schedule" })).toBeDisabled();
});

test("a schedule is saved, said in a sentence, and the vehicle's list changes", async () => {
  const editor = page.getByTestId("schedule-editor");
  await editor.getByRole("checkbox", { name: "Oil change" }).check();
  await page.getByRole("button", { name: "Save schedule" }).click();
  await expect(editor).toContainText("Enter a distance, or a number of days or months.");

  const oil = editor.getByRole("group", { name: "Oil change" });
  await oil.getByLabel("Every (km)").fill("3000");
  await oil.getByLabel("Every", { exact: true }).fill("3");
  await oil.getByLabel("Days or months").selectOption("months");
  await expect(oil.getByTestId("schedule-sentence")).toHaveText(
    "Every 3,000 km or 3 months, whichever comes first.",
  );
  await fitsThePhone();
  await page.getByRole("button", { name: "Save schedule" }).click();
  await expect(editor.getByRole("status")).toHaveText("Saved");
  await page.reload();
  await expect(oil.getByLabel("Every (km)")).toHaveValue("3000");

  await openVehicle();
  await expect(lines()).toHaveCount(1);
  await expect(lines()).toContainText("Oil change: due in 3,000 km or");
  await expect(lines()).toContainText("Counted from the start of the schedule");
});

test("last done: refused above the odometer with nothing lost, then saved, then removed", async () => {
  await lines().getByRole("button", { name: "Last done: Oil change" }).click();
  const sheet = page.getByRole("dialog", { name: "Last done: Oil change" });
  await sheet.getByLabel("Date").fill(day(-10));
  await sheet.getByLabel("Odometer then (km)").fill("20001");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet.getByRole("alert")).toContainText("odometer shows now (20,000 km)");
  await expect(sheet.getByLabel("Date")).toHaveValue(day(-10));

  await sheet.getByLabel("Odometer then (km)").fill("16660");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toBeHidden();
  await expect(lines()).toContainText("Oil change: overdue by 340 km");
  await expect(lines()).toContainText("Counted from when it was last done");

  await lines().getByRole("button", { name: "Last done: Oil change" }).click();
  await expect(sheet.getByLabel("Odometer then (km)")).toHaveValue("16660");
  await sheet.getByRole("button", { name: "Remove this entry" }).click();
  await expect(sheet).toBeHidden();
  await expect(lines()).toContainText("Oil change: due in 3,000 km or");
});

test("the vehicle's own schedule, and back to the product's", async () => {
  await lines().getByRole("button", { name: "Use this vehicle's own schedule" }).click();
  const sheet = page.getByRole("dialog", { name: "This vehicle's schedule: Oil change" });
  await expect(sheet.getByLabel("Every (km)")).toHaveValue("3000");
  await sheet.getByLabel("Every (km)").fill("1500");
  await sheet.getByLabel("Every", { exact: true }).fill("");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(sheet).toBeHidden();
  await expect(lines()).toContainText("Every 1,500 km. This vehicle's own schedule.");
  await expect(lines()).toContainText("Oil change: due in 1,500 km");

  await lines().getByRole("button", { name: "Change this vehicle's schedule" }).click();
  await sheet.getByRole("button", { name: "Back to the product's schedule" }).click();
  await expect(sheet).toBeHidden();
  await expect(lines()).toContainText("Every 3,000 km or 3 months, whichever comes first.");
  await expect(lines()).not.toContainText("own schedule.");
});

test("a renewal is corrected; an answer that never comes says it may have been saved and keeps what was typed", async () => {
  await trackCosts(true);
  await openVehicle();
  const renewals = page.getByRole("region", { name: "Tax and insurance", exact: true });
  await renewals.getByText("1 record").click();
  await expect(renewals).toContainText("Wrong office");
  await renewals.getByRole("button", { name: /^Correct: Road tax/ }).click();
  const sheet = page.getByRole("dialog", { name: "Correct this record" });
  await sheet.getByLabel("Provider").fill("Right office");
  await sheet.getByLabel("Expiry date").fill(day(300));
  await sheet.getByLabel("Cost (SGD)").fill("80.50");
  await fitsThePhone();

  await page.route("**/fleet/units/**", (route) =>
    route.request().method() === "POST" ? route.abort() : route.fallback(),
  );
  await sheet.getByRole("button", { name: "Save correction" }).click();
  await expect(sheet.getByRole("alert")).toContainText("it may have been saved");
  await expect(sheet.getByLabel("Provider")).toHaveValue("Right office");
  await page.unroute("**/fleet/units/**");

  await sheet.getByRole("button", { name: "Save correction" }).click();
  await expect(sheet).toBeHidden();
  await expect(renewals).toContainText("Right office");
  await expect(renewals).toContainText("80.50");
  await expect(renewals).not.toContainText("Wrong office");
});

test("a staff member's vehicle page holds no cost, neither on screen nor in what the server sends", async () => {
  const sent = async () => (await page.request.get(`/${SHOP.slug}/fleet/units/${UNIT}`)).text();
  // On the screen, and in what the forms are given; never inside an id or a file's hash.
  const cost = asWritten("80.50", "80.5", "8050");
  // The owner's holds the cost saved just now: the probe finds it when it is there.
  expect(await sent()).toMatch(cost);
  await role("staff");
  try {
    const html = await sent();
    expect(html).toContain("Right office");
    expect(html).not.toMatch(cost);
    await openVehicle();
    const renewals = page.getByRole("region", { name: "Tax and insurance", exact: true });
    await renewals.getByText("1 record").click();
    await renewals.getByRole("button", { name: /^Correct: Road tax/ }).click();
    const sheet = page.getByRole("dialog", { name: "Correct this record" });
    await expect(sheet.getByLabel("Provider")).toHaveValue("Right office");
    await expect(sheet.getByLabel("Cost (SGD)")).toHaveCount(0);
  } finally {
    await role("owner");
  }
});

test("Settings, Fleet care: a task of the shop's own, moved, renamed and archived; the warnings", async () => {
  await page.goto(`/${SHOP.slug}/settings/fleet-care`);
  const tasks = page.getByTestId("task-list").getByRole("listitem");
  await expect(tasks).toHaveCount(8);
  await page.getByLabel("Task name").fill("Chain");
  await page.getByRole("button", { name: "Add task" }).click();
  await expect(tasks).toHaveCount(9);
  await expect(tasks.nth(8)).toContainText("Chain");
  await fitsThePhone();

  await page.getByRole("button", { name: "Move up: Chain" }).click();
  await expect(tasks.nth(7)).toContainText("Chain");
  await expect(page.getByRole("status").getByText("“Chain” is now number 8 of 9.")).toBeAttached();
  await page.getByRole("button", { name: "Rename: Chain" }).click();
  const sheet = page.getByRole("dialog", { name: "Rename: Chain" });
  await sheet.getByLabel("Task name").fill("Chain and sprocket");
  await sheet.getByRole("button", { name: "Save" }).click();
  await expect(tasks.nth(7)).toContainText("Chain and sprocket");
  await page.getByRole("button", { name: "Archive: Chain and sprocket" }).click();
  await expect(tasks).toHaveCount(8);
  await expect(page.getByText("1 archived task")).toBeVisible();

  // 3,000 km to go is inside a warning of 3,500 km.
  const warnings = page.locator("form").filter({ has: page.getByLabel("Distance before it is due (km)") });
  await expect(warnings.getByRole("status")).toHaveCount(0);
  await warnings.getByLabel("Distance before it is due (km)").fill("3500");
  await warnings.getByRole("button", { name: "Save", exact: true }).click();
  await expect(warnings.getByRole("status")).toHaveText("Saved");
  await openVehicle();
  await expect(lines()).toContainText("Due soon");
});

const openSchedule = () => page.goto(`/${SHOP.slug}/products/${BIKE.id}?tab=service`);
const inEditor = (task: string) =>
  page.getByTestId("schedule-editor").getByRole("group", { name: task });
const save = () => page.getByRole("button", { name: "Save schedule" }).click();
const editorSaid = (what: "status" | "alert") =>
  page.getByTestId("schedule-editor").getByRole(what);

test("a task's own warning stays open, with the focus, while it is typed, emptied and typed again", async () => {
  await openSchedule();
  const oil = inEditor("Oil change");
  await oil.getByText("Its own warning").click();
  const box = oil.getByLabel("Warn before (km)");
  await box.click();
  await page.keyboard.type("5");
  await page.keyboard.press("Backspace");
  await expect(box).toHaveValue("");
  await expect(box).toBeVisible();
  await expect(box).toBeFocused();
  await page.keyboard.type("250");
  await expect(box).toHaveValue("250");
  // The person closes it, and it stays closed while something else is typed.
  await oil.getByText("Its own warning").click();
  await oil.getByLabel("Every (km)").fill("3100");
  await expect(box).toBeHidden();
});

test("someone else changed the task meanwhile: refused by name, what was typed stays, theirs is kept", async () => {
  await openSchedule();
  const km = inEditor("Oil change").getByLabel("Every (km)");
  await km.fill("4000");
  await withLocalStackDb((c) =>
    c.query("update platform.service_schedules set every_km = 5000 where product_id = $1", [BIKE.id]),
  );
  await save();
  await expect(editorSaid("alert")).toHaveText(
    "This has changed since you opened the page: Oil change. Not saved. Reload the page to see it.",
  );
  await expect(km).toHaveValue("4000");
  await page.reload();
  await expect(km).toHaveValue("5000");
});

test("a task archived meanwhile is named and leaves the form; the other changes stay, and a second press saves them", async () => {
  await openSchedule();
  const editor = page.getByTestId("schedule-editor");
  const km = inEditor("Oil change").getByLabel("Every (km)");
  await km.fill("4500");
  await editor.getByRole("checkbox", { name: "Brakes" }).check();
  await inEditor("Brakes").getByLabel("Every (km)").fill("6000");
  await withLocalStackDb((c) =>
    c.query(
      "update platform.service_tasks set archived_at = now() where tenant_id = $1 and code = 'brakes'",
      [SHOP.id],
    ),
  );
  await save();
  await expect(editorSaid("alert")).toContainText("Brakes was archived by someone else. Not saved.");
  await expect(editor.getByRole("checkbox", { name: "Brakes" })).toHaveCount(0);
  await expect(km).toHaveValue("4500");
  await save();
  await expect(editorSaid("status")).toHaveText("Saved");

  // The page now knows the row it saved: the next change is not "someone else's".
  await km.fill("4600");
  await expect(editorSaid("status")).toHaveCount(0);
  await save();
  await expect(editorSaid("status")).toHaveText("Saved");
  await page.reload();
  await expect(km).toHaveValue("4600");
});
