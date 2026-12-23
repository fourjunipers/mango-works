// Fleet care 6 (issue 337): a vehicle's maintenance jobs in a browser: a job
// that is done logged in the shortest form, the odometer's question, an
// answer that never comes, a job that blocks the vehicle started, changed,
// closed and voided, and the shop's two cost switches.
//
// The shop is made by careShop() and taken away after. The tests follow one
// another on the one vehicle, so they run in order and stop at the first
// that fails.
import { test, type Page } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { careShop, expect, fitsThePhone } from "./care-shop";

test.describe.configure({ mode: "serial" });

const { SHOP, UNIT, open, close, role } = careShop("jobs");

let page: Page;

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  page = await open(browser, baseURL);
});
test.afterAll(close);

const openVehicle = () => page.goto(`/${SHOP.slug}/fleet/units/${UNIT}`);
const section = () => page.getByRole("region", { name: "Maintenance", exact: true });
const log = () => section().getByTestId("job-log").getByRole("listitem");
const running = () => section().getByTestId("open-jobs").getByRole("listitem");
const press = (name: string | RegExp) => section().getByRole("button", { name }).click();
const sheet = (name: string) => page.getByRole("dialog", { name });
const tick = (name: string, task: string) =>
  sheet(name).getByRole("checkbox", { name: task, exact: true }).check();
const one = <T>(query: string) =>
  withLocalStackDb(async (c) => (await c.query(query, [UNIT])).rows[0] as T);
const blocks = () =>
  one<{ all: string | null }>(
    "select string_agg(period::text, ' ' order by period) as all from platform.unit_blocks where unit_id = $1",
  );
const count = async () =>
  Number(
    (await one<{ n: string }>("select count(*) as n from platform.maintenance_jobs where unit_id = $1")).n,
  );

test("log a job: what is missing is said, then tasks, the day and the reading are enough", async () => {
  await openVehicle();
  await expect(section()).toContainText("No jobs yet.");
  await press("Log a job");
  const form = sheet("Log a job that is done");
  await form.getByRole("button", { name: "Save job" }).click();
  await expect(form).toContainText("Tick a task, or write a note.");
  await expect(form).toContainText("Enter a distance, such as 13000.");
  await expect(form.getByRole("group", { name: "What was done" })).toBeFocused();
  await expect(form.getByLabel("Day", { exact: true })).toHaveValue(/^\d{4}-\d\d-\d\d$/);
  await expect(form.getByLabel("Who did it")).toBeHidden();

  await tick("Log a job that is done", "Oil change");
  await form.getByLabel("Odometer that day (km)").fill("20,100");
  await fitsThePhone(page);
  await form.getByRole("button", { name: "Save job" }).click();
  await expect(form).toBeHidden();
  await expect(log()).toHaveCount(1);
  await expect(log()).toContainText("Oil change");
  await expect(log()).toContainText("at 20,100 km");
  await fitsThePhone(page);
});

test("a reading below the odometer is asked about; the answer saves it, and what was typed stays till then", async () => {
  await press("Log a job");
  const form = sheet("Log a job that is done");
  await tick("Log a job that is done", "Brakes");
  await form.getByLabel("Odometer that day (km)").fill("20050");
  await form.getByLabel("Note").fill("Front pads");
  await form.getByRole("button", { name: "Save job" }).click();
  await expect(form.getByRole("alert")).toContainText("The odometer already shows 20,100 km, more than 20,050 km.");
  await expect(form.getByRole("alert")).toBeFocused();
  await expect(form.getByLabel("Note")).toHaveValue("Front pads");
  await expect(form.getByRole("checkbox", { name: "Brakes" })).toBeChecked();
  await fitsThePhone(page);
  // The question is about what was sent: a new reading takes it away.
  await form.getByLabel("Odometer that day (km)").fill("20060");
  await expect(form.getByRole("alert")).toHaveCount(0);
  await form.getByRole("button", { name: "Save job" }).click();
  await form.getByRole("button", { name: "It was done earlier today" }).click();
  await expect(form).toBeHidden();
  await expect(log().filter({ hasText: "Front pads" })).toContainText("at 20,060 km");
  expect(await one("select current_odometer_km::int as km from platform.units where id = $1")).toEqual({ km: 20_100 });
});

test("an answer that never comes: it may have been saved, and pressing again saves it once", async () => {
  const before = await count();
  await press("Log a job");
  const form = sheet("Log a job that is done");
  await form.getByLabel("Note").fill("Washed");
  await form.getByLabel("Odometer that day (km)").fill("20100");
  let lost = 0;
  await page.route("**/fleet/units/**", async (route) => {
    if (route.request().method() !== "POST" || lost++) return route.fallback();
    // It reaches the server and is saved; only its answer is lost.
    await route.fetch();
    await route.abort();
  });
  await form.getByRole("button", { name: "Save job" }).click();
  await expect(form.getByRole("alert")).toContainText("No answer came back, so it may have been saved.");
  await expect(form.getByLabel("Note")).toHaveValue("Washed");
  expect(await count()).toBe(before + 1);
  await form.getByRole("button", { name: "Save job" }).click();
  await expect(form).toBeHidden();
  expect(await count()).toBe(before + 1);
  await page.unroute("**/fleet/units/**");
  await expect(log().filter({ hasText: "Washed" })).toHaveCount(1);
});

test("a job blocks the vehicle; a second one is told what is in the way and keeps what was typed", async () => {
  await press("Start a job");
  const form = sheet("Start a job");
  await tick("Start a job", "Belt");
  await form.getByRole("checkbox", { name: "Block this vehicle, so it can't be rented" }).check();
  await expect(form.getByRole("radio", { name: "Until I mark the job done" })).toBeChecked();
  await form.getByRole("button", { name: "Start job" }).click();
  await expect(form).toBeHidden();
  await expect(running()).toHaveCount(1);
  await expect(running()).toContainText("Blocks this vehicle until the job is done.");
  expect((await blocks()).all).toMatch(/,\)$/);

  await press("Start a job");
  await tick("Start a job", "Battery");
  await form.getByRole("checkbox", { name: "Block this vehicle, so it can't be rented" }).check();
  await form.getByRole("radio", { name: "Until a day and time" }).check();
  await form.getByRole("button", { name: "Start job" }).click();
  await expect(form).toContainText("Choose a day and a time.");
  await form.getByLabel("Blocked until", { exact: true }).last().fill("2099-01-02T10:30");
  await fitsThePhone(page);
  await form.getByRole("button", { name: "Start job" }).click();
  await expect(form.getByRole("alert")).toContainText("Another maintenance job blocks this vehicle from");
  await expect(form.getByRole("checkbox", { name: "Battery", exact: true })).toBeChecked();
  await page.keyboard.press("Escape");
  await expect(running()).toHaveCount(1);
});

test("changing the note leaves the block as it is; changing the block changes it", async () => {
  const was = (await blocks()).all;
  await press("Edit: Belt");
  const form = sheet("Edit this job");
  await form.getByLabel("Note").fill("Waiting for the belt");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form).toBeHidden();
  await expect(running()).toContainText("Waiting for the belt");
  expect((await blocks()).all).toBe(was);

  await press("Edit: Belt");
  await form.getByRole("radio", { name: "Until a day and time" }).check();
  await form.getByLabel("Blocked until", { exact: true }).last().fill("2099-01-02T10:30");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form).toBeHidden();
  await expect(running()).toContainText("Blocks this vehicle until Jan 2, 2099, 10:30");
  // 10:30 at the vehicle's place, Singapore.
  expect((await blocks()).all).toContain("2099-01-02 02:30:00+00");
});

test("an old form does not put back what someone else changed", async () => {
  await press("Edit: Belt");
  const form = sheet("Edit this job");
  await form.getByLabel("Note").fill("Mine");
  await withLocalStackDb((c) =>
    c.query("update platform.maintenance_jobs set notes = 'Theirs' where unit_id = $1 and status = 'open'", [UNIT]),
  );
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form.getByRole("alert")).toContainText("This job has changed since you opened it.");
  await expect(form.getByLabel("Note")).toHaveValue("Mine");
  await page.reload();
  await expect(running()).toContainText("Theirs");
});

test("mark done: the block ends, and the job moves to the log", async () => {
  await press("Mark done: Belt");
  const form = sheet("Mark this job done");
  await expect(form).toContainText("The block on this vehicle ends now.");
  await expect(form.getByRole("checkbox", { name: "Belt" })).toBeChecked();
  await form.getByLabel("Odometer that day (km)").fill("20200");
  await fitsThePhone(page);
  await form.getByRole("button", { name: "Mark done" }).click();
  await expect(form).toBeHidden();
  await expect(section().getByTestId("open-jobs")).toHaveCount(0);
  await expect(log().first()).toContainText("at 20,200 km");
  expect(
    await one("select count(*)::int as n from platform.unit_blocks where unit_id = $1 and (upper_inf(period) or upper(period) > now())"),
  ).toEqual({ n: 0 });
});

test("void needs a reason, and the job stays in the log, marked", async () => {
  await press("Void: Brakes");
  const form = sheet("Void this job");
  await form.getByRole("button", { name: "Void job" }).click();
  await expect(form).toContainText("Write why, in up to 500 characters.");
  await form.getByLabel("Why is it voided?").fill("Wrong bike");
  await form.getByRole("button", { name: "Void job" }).click();
  await expect(form).toBeHidden();
  const line = log().filter({ hasText: "Front pads" });
  await expect(line).toContainText("Voided: Wrong bike");
  await expect(line.getByRole("button")).toHaveCount(0);
});

test("costs: no box while the shop does not track them; staff see them only with the second switch; drivers no job at all", async () => {
  const costs = page.getByTestId("job-costs");
  const flip = async (name: string, on: boolean) => {
    await page.goto(`/${SHOP.slug}/settings/fleet-care`);
    await costs.getByRole("checkbox", { name }).setChecked(on);
    await expect(costs.getByRole("status")).toHaveText("Saved");
    await fitsThePhone(page);
  };
  await flip("Track what jobs cost", false);
  await expect(costs.getByRole("checkbox")).toHaveCount(1);
  await openVehicle();
  await press("Edit: Belt");
  await expect(sheet("Edit this job").getByLabel("Who did it")).toHaveCount(1);
  await expect(sheet("Edit this job").getByLabel("Parts (SGD)")).toHaveCount(0);
  await flip("Track what jobs cost", true);
  await expect(costs.getByRole("checkbox")).toHaveCount(2);

  await openVehicle();
  await press("Edit: Belt");
  const form = sheet("Edit this job");
  await form.getByText("Who did it, and costs").click();
  await form.getByLabel("Parts (SGD)").fill("12.345");
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form).toContainText("Enter an amount, such as 250.");
  await expect(form.getByLabel("Parts (SGD)")).toBeFocused();
  await form.getByLabel("Parts (SGD)").fill("71.35");
  await form.getByLabel("Who did it").selectOption({ label: "A garage" });
  await form.getByLabel("Name of the garage").fill("Ah Seng");
  await fitsThePhone(page);
  await form.getByRole("button", { name: "Save changes" }).click();
  await expect(form).toBeHidden();
  await expect(log().first()).toContainText("Parts SGD 71.35");
  await expect(log().first()).toContainText("Done by a garage: Ah Seng");

  // On the page as words, and in what the forms are given by its key: a bare
  // number could be part of an id.
  const cost = [/SGD\s71\.35/, /parts\\?":7135/];
  const sent = async () =>
    (await page.request.get(`/${SHOP.slug}/fleet/units/${UNIT}`)).text();
  for (const way of cost) expect(await sent()).toMatch(way);
  await role("staff");
  try {
    expect(await sent()).toContain("Ah Seng");
    for (const way of cost) expect(await sent()).not.toMatch(way);
    await openVehicle();
    await expect(section().getByRole("button", { name: /^Void/ })).toHaveCount(0);
    await role("driver");
    await openVehicle();
    await expect(page.getByRole("region", { name: "Details" })).toBeVisible();
    await expect(section()).toHaveCount(0);
    await role("owner");
    await flip("Staff can see job costs", true);
    await role("staff");
    for (const way of cost) expect(await sent()).toMatch(way);
  } finally {
    await role("owner");
  }
  await flip("Track what jobs cost", false);
  for (const way of cost) expect(await sent()).not.toMatch(way);
});
