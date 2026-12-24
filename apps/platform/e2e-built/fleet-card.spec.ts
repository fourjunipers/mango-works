// Fleet care 6 and 7 together (issue 337): the bike card's forms when things
// happen in between, as fleet-jobs-answers.spec.ts has them for the vehicle's
// page: an odometer that moved under an open card, a new odometer at 0, a
// reading above it for a past day, an answer that is lost. What was saved is
// said beside the button used, and the focus is never lost.
//
// The shop is made by careShop() and taken away after. Every test has a
// vehicle of its own.
import { randomUUID } from "node:crypto";
import { test, type Page } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { careShop, day, expect, fitsThePhone } from "./care-shop";

const { SHOP, BIKE, UNIT, open, close } = careShop("card");
const LOST = "No answer came back, so it may have been saved.";

let page: Page;
let unit: string;
/** What the browser itself asked. */
let asked: string[];

const sql = <T>(query: string, ...values: unknown[]) =>
  withLocalStackDb(async (c) => (await c.query(query, values)).rows as T[]);

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  page = await open(browser, baseURL);
  page.on("dialog", (dialog) => void asked.push(dialog.message()));
});
test.afterAll(close);
test.beforeEach(() => {
  asked = [];
});
test.afterEach(async () => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

const show = () => page.goto(`/${SHOP.slug}/maintenance/units/${unit}`);
/** A vehicle of its own at `km`, its card open. */
async function vehicle(km = 20_000) {
  unit = randomUUID();
  await sql(
    `insert into platform.units (id, tenant_id, product_id, location_id, plate, current_odometer_km)
     select $1, $2, $3, u.location_id, $4, $5 from platform.units u where u.id = $6`,
    unit, SHOP.id, BIKE.id, `K-${unit.slice(0, 8)}`.toUpperCase(), km, UNIT,
  );
  await show();
}
/** An open job on it, with a note. */
const openJob = () =>
  sql("insert into platform.maintenance_jobs (tenant_id, unit_id, status, notes) values ($1, $2, 'open', 'Chain')", SHOP.id, unit);
const changed = (now: string, typed: string) =>
  `The odometer was changed meanwhile: it shows ${now} km now. Save ${typed} km anyway?`;
/** Somebody else's reading, which the open card doesn't know of. */
const elsewhere = (km: number) =>
  sql(
    `select platform.record_odometer($1, $2, $3, p_confirm_lower => true)
     from (select set_config('request.jwt.claims', '{"role":"service_role"}', true) offset 0) claims`,
    SHOP.id, unit, km,
  );
const km = async () =>
  Number((await sql<{ km: string }>("select current_odometer_km as km from platform.units where id = $1", unit))[0]!.km);

const button = (name: string) =>
  page.getByTestId("card-actions").getByRole("button", { name, exact: true });
const sheet = (name: string) => page.getByRole("dialog", { name });
const jobs = () => page.getByRole("region", { name: "Open jobs", exact: true });
const saved = () => page.getByRole("main").getByText("Saved", { exact: true }).filter({ visible: true });
const header = () => page.getByRole("heading", { level: 1 }).locator("..");
const odometer = async (typed: string) => {
  await button("Update odometer").click();
  await sheet("Update odometer").getByLabel("Odometer (km)").fill(typed);
  await sheet("Update odometer").getByRole("button", { name: "Save" }).click();
};

/** The next save's answer: held until it is let go, or never given. */
async function nextAnswer(lost: boolean) {
  let letGo!: () => void;
  let sent!: () => void;
  const gate = new Promise<void>((done) => (letGo = done));
  const onItsWay = new Promise<void>((done) => (sent = done));
  let first = true;
  await page.route("**/maintenance/units/**", async (route) => {
    if (route.request().method() !== "POST" || !first) return route.fallback();
    first = false;
    const response = await route.fetch();
    sent();
    if (lost) return route.abort();
    await gate;
    await route.fulfill({ response });
  });
  return { letGo, onItsWay };
}

test("the odometer rose while the card was open: it asks with the value of now, and saves after the yes", async () => {
  await vehicle();
  await elsewhere(25_000);
  await odometer("21000");
  await expect(sheet("Update odometer")).toBeHidden();
  expect(asked).toEqual([changed("25000", "21000")]);
  await expect(saved()).toHaveCount(1);
  await expect(header()).toContainText("21,000 km");
  expect(await km()).toBe(21_000);
});

test("a new odometer at 0 while the card was open, and a higher number typed: asked, never saved in silence; the number of now asks nothing", async () => {
  await vehicle(30_500);
  await elsewhere(0);
  await odometer("30600");
  await expect(sheet("Update odometer")).toBeHidden();
  expect(asked).toEqual([changed("0", "30600")]);
  await expect(saved()).toHaveCount(1);
  expect(await km()).toBe(30_600);

  // Another new odometer: the number it shows is typed on the outdated card.
  asked = [];
  await elsewhere(0);
  await odometer("0");
  // Lower than what this card shows: the page's own question, and no second one.
  await expect(sheet("Update odometer")).toBeHidden();
  expect(asked).toHaveLength(1);
  expect(asked[0]).toContain("0 km is lower than the current reading (30600 km)");
  expect(await km()).toBe(0);
});

test("a new odometer at 0 on a bike with 30,500 km: yes, and the card counts the distance from there", async () => {
  await vehicle(30_500);
  await sql(
    `insert into platform.service_schedules (tenant_id, unit_id, task_id, enabled, every_km, starts_at)
     select $1, $2, id, true, 3000, now() from platform.service_tasks where tenant_id = $1 and code = 'oil'`,
    SHOP.id, unit,
  );
  await show();
  await odometer("0");
  await expect(sheet("Update odometer")).toBeHidden();
  expect(asked).toHaveLength(1);
  await expect(header()).toContainText(" 0 km");
  await page.getByText("1 task not due yet").click();
  const oil = page.getByTestId("card-later");
  await expect(oil).toContainText("Oil change: due in 3,000 km");
  await expect(oil).toContainText("Distance counts from 0 km since the odometer was changed.");
  await fitsThePhone(page);
});

test("a job for a past day above the odometer: asked, then saved with its own reading; the odometer stays", async () => {
  await vehicle();
  await elsewhere(20_000);
  await button("Log a job").click();
  const form = sheet("Log a job that is done");
  await form.getByLabel("Note").fill("Chain");
  await form.getByLabel("Day", { exact: true }).fill(day(-7));
  await form.getByLabel("Odometer that day (km)").fill("30000");
  await form.getByRole("button", { name: "Save job" }).click();
  const alert = form.getByRole("alert");
  await expect(alert).toContainText("The odometer stays at 20,000 km.");
  await fitsThePhone(page);
  await alert.getByRole("button", { name: "Save it with 30,000 km" }).click();
  await expect(form).toBeHidden();
  await expect(saved()).toHaveCount(1);
  await expect(button("Log a job")).toBeFocused();
  expect(await km()).toBe(20_000);
  expect(await sql("select odometer_km::int as km from platform.maintenance_jobs where unit_id = $1", unit)).toEqual([{ km: 30_000 }]);
});

test("a save on its way: the sheet stays open and nothing says Saved until it is", async () => {
  await vehicle();
  await button("Log a job").click();
  const form = sheet("Log a job that is done");
  await form.getByLabel("Note").fill("Chain");
  await form.getByLabel("Odometer that day (km)").fill("20000");
  const { letGo, onItsWay } = await nextAnswer(false);
  await form.getByLabel("Odometer that day (km)").press("Enter");
  await onItsWay;
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await expect(form).toBeVisible();
  await expect(saved()).toHaveCount(0);
  letGo();
  await expect(form).toBeHidden();
  await expect(saved()).toHaveCount(1);
  await expect(button("Log a job")).toBeFocused();
});

test("a lost answer, then the same again: saved once, and Saved stays", async () => {
  await vehicle();
  await button("Log a job").click();
  const form = sheet("Log a job that is done");
  await form.getByLabel("Note").fill("Chain");
  await form.getByLabel("Odometer that day (km)").fill("20000");
  await nextAnswer(true);
  await form.getByRole("button", { name: "Save job" }).click();
  await expect(form.getByRole("alert")).toContainText(LOST);
  await expect(saved()).toHaveCount(0);
  await form.getByRole("button", { name: "Save job" }).click();
  await expect(form).toBeHidden();
  await expect(saved()).toHaveCount(1);
  await expect(button("Log a job")).toBeFocused();
  expect(await sql("select 1 from platform.maintenance_jobs where unit_id = $1", unit)).toHaveLength(1);
});

test("closing a job, its answer lost and the sheet closed: the job is gone, nothing says Saved, the focus is on the heading", async () => {
  await vehicle();
  await openJob();
  await show();
  await jobs().getByRole("button", { name: /^Mark done/ }).click();
  const form = sheet("Mark this job done");
  await form.getByLabel("Odometer that day (km)").fill("20000");
  await nextAnswer(true);
  await form.getByRole("button", { name: "Mark done" }).click();
  await expect(form.getByRole("alert")).toContainText(LOST);
  await form.getByRole("button", { name: "Close", exact: true }).click();
  await expect(jobs()).toContainText("No open jobs.");
  await expect(jobs().getByRole("heading", { name: "Open jobs" })).toBeFocused();
  await expect(saved()).toHaveCount(0);
});

test("voiding a job on the card says Saved, and the focus is on the heading", async () => {
  await vehicle();
  await openJob();
  await show();
  await jobs().getByRole("button", { name: /^Void/ }).click();
  const form = sheet("Void this job");
  await form.getByLabel("Why is it voided?").fill("Wrong bike");
  await form.getByRole("button", { name: "Void job" }).click();
  await expect(jobs()).toContainText("No open jobs.");
  await expect(jobs().getByText("Saved", { exact: true })).toBeVisible();
  await expect(jobs().getByRole("heading", { name: "Open jobs" })).toBeFocused();
});

test("the vehicle's page opens when its open jobs can't be read, says so, and a job can still be logged", async () => {
  await vehicle();
  await sql("revoke execute on function platform.open_jobs(uuid, uuid[]) from authenticated");
  try {
    await page.goto(`/${SHOP.slug}/fleet/units/${unit}`);
    const section = page.getByRole("region", { name: "Maintenance", exact: true });
    await expect(section).toContainText("The jobs couldn't be read. That does not mean there are none.");
    await expect(section).not.toContainText("No jobs yet.");
    await fitsThePhone(page);
    await section.getByRole("button", { name: "Log a job" }).click();
    await expect(sheet("Log a job that is done")).toBeVisible();
  } finally {
    await sql("grant execute on function platform.open_jobs(uuid, uuid[]) to authenticated");
  }
});
