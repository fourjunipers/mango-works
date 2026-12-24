// Fleet care 7 (issue 337): which vehicles need work now, in a browser: the
// due list on Maintenance and its own page, a mechanic's bike card with its
// four buttons, a sticker, the Dashboard's services and the Fleet list's
// marker; then the same pages with 150 vehicles of 6 tasks each, timed.
//
// The shop is made by careShop() and taken away after. The tests follow one
// another on the one vehicle, so they run in order and stop at the first
// that fails.
import { test, type Page } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { careShop, day, expect, fitsThePhone } from "./care-shop";

test.describe.configure({ mode: "serial" });

const { SHOP, BIKE, UNIT, open, close, role } = careShop("due");
const PLATE = `CARE-${SHOP.slug.slice(-8)}`.toUpperCase();
const FAILED = "The services due couldn't be read.";

let page: Page;

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  page = await open(browser, baseURL);
});
test.afterAll(close);

const go = (path: string) => page.goto(`/${SHOP.slug}/${path}`);
const onMaintenance = () => page.getByTestId("due-services");
const lines = () => page.getByTestId("due-lines").getByRole("listitem");
const due = () => page.getByRole("region", { name: "What is due", exact: true });
const button = (name: string) =>
  page.getByTestId("card-actions").getByRole("button", { name, exact: true });
const wide = () => page.setViewportSize({ width: 1280, height: 900 });
const phone = () => page.setViewportSize({ width: 375, height: 812 });
const db = (query: string, values: unknown[] = []) =>
  withLocalStackDb((c) => c.query(query, values));

test("a shop with no schedule is told that nothing can show as due", async () => {
  await go("maintenance");
  await expect(onMaintenance()).toContainText("No vehicle in use has a service task switched on");
  await fitsThePhone(page);
});

test("one line per vehicle on a phone, a table on a computer", async () => {
  // Oil every 3,000 km, last done 3,340 km ago; brakes every 30 days, 27 ago.
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query(
      `insert into platform.service_schedules (tenant_id, task_id, product_id, enabled, every_km, every_days, starts_at)
       select tenant_id, id, $2, true, case code when 'oil' then 3000 end, case code when 'brakes' then 30 end,
         now() - interval '90 days'
       from platform.service_tasks where tenant_id = $1 and code in ('oil', 'brakes')`,
      [SHOP.id, BIKE.id],
    );
    await c.query(
      `with j as (
         insert into platform.maintenance_jobs (tenant_id, unit_id, status, done_on, closed_at, odometer_km)
         select $1, $2, 'done', (now() at time zone 'Asia/Singapore')::date - 27, now(), 16660
         returning id)
       insert into platform.maintenance_job_tasks (tenant_id, job_id, unit_id, task_id)
       select $1, j.id, $2, t.id from j, platform.service_tasks t
       where t.tenant_id = $1 and t.code in ('oil', 'brakes')`,
      [SHOP.id, UNIT],
    );
    await c.query("commit");
  });
  await go("maintenance");
  await expect(lines()).toHaveCount(1);
  await expect(lines()).toContainText(PLATE);
  await expect(lines()).toContainText(/Oil change: overdue by 340 km.*Brakes: due in 3 days/);
  await fitsThePhone(page);
  await onMaintenance().getByRole("link", { name: "Open the full list" }).click();
  await expect(page).toHaveURL(/\/maintenance\/due$/);
  await expect(page.getByTestId("due-table")).toBeHidden();
  await expect(lines()).toHaveCount(1);
  await fitsThePhone(page);
  await wide();
  await expect(page.getByTestId("due-lines")).toBeHidden();
  await expect(page.getByTestId("due-vehicle")).toHaveCount(1);
  await expect(page.getByTestId("due-vehicle").getByRole("row")).toHaveCount(2);
  await phone();
});

test("a filter narrows the list, is in the address, and is cleared; the search stays", async () => {
  await go(`maintenance?plate=${PLATE}`);
  await onMaintenance().getByText("Filters (0)").click();
  await onMaintenance().getByLabel("State").selectOption("Due soon");
  await onMaintenance().getByLabel("Task").selectOption("Oil change");
  await onMaintenance().getByRole("button", { name: "Apply" }).click();
  await expect(onMaintenance()).toContainText("No vehicle matches these filters.");
  await expect(page).toHaveURL(/plate=.*state=due_soon/);
  await expect(page.getByRole("region", { name: "Find a vehicle" }).getByRole("link", { name: PLATE })).toBeVisible();
  await onMaintenance().getByRole("link", { name: "Clear filters" }).click();
  await expect(lines()).toHaveCount(1);
  await expect(page).toHaveURL(new RegExp(`maintenance\\?plate=${PLATE}$`));
  await fitsThePhone(page);
});

test("the Dashboard has it once, under Late; the Fleet list marks it", async () => {
  await go("dashboard?view=late");
  const item = page.getByRole("tabpanel").getByTestId("board-item").filter({ hasText: PLATE });
  await expect(item).toHaveCount(1);
  await expect(item).toContainText("Oil change: overdue by 340 km");
  await expect(page.getByRole("tab", { name: /^Late/ })).toContainText("1");
  await fitsThePhone(page);
  await go("fleet");
  await expect(page.getByRole("main").getByTestId("service-mark")).toHaveText(/Overdue$/);
  await fitsThePhone(page);
});

test("a mechanic's search and a sticker open the bike card; a driver's sticker the vehicle page", async () => {
  await role("mechanic");
  await go(`maintenance?plate=${PLATE}`);
  await page.getByRole("region", { name: "Find a vehicle" }).getByRole("link", { name: PLATE }).click();
  await expect(page).toHaveURL(new RegExp(`/maintenance/units/${UNIT}$`));
  await expect(page.getByRole("heading", { level: 1, name: PLATE })).toBeVisible();
  await expect(due()).toContainText(/Oil change: overdue by 340 km.*Brakes: due in 3 days/);
  await fitsThePhone(page);
  for (const name of ["Update odometer", "Log a job", "Record a renewal", "In / out of maintenance"])
    expect((await button(name).boundingBox())!.height).toBeGreaterThanOrEqual(44);

  const token = (await db("select qr_token from platform.units where id = $1", [UNIT])).rows[0].qr_token;
  await page.goto(`/q/${token}`);
  await expect(page).toHaveURL(new RegExp(`/maintenance/units/${UNIT}$`));
  await role("driver");
  await page.goto(`/q/${token}`);
  await expect(page).toHaveURL(new RegExp(`/fleet/units/${UNIT}$`));
  await go(`maintenance/units/${UNIT}`);
  await expect(page).toHaveURL(/\/dashboard$/);
  await role("mechanic");
});

test("the four buttons: each saves, closes and changes the card", async () => {
  await go(`maintenance/units/${UNIT}`);
  await button("Update odometer").click();
  const odometer = page.getByRole("dialog", { name: "Update odometer" });
  await odometer.getByLabel("Odometer (km)").fill("20100");
  await fitsThePhone(page);
  await odometer.getByRole("button", { name: "Save" }).click();
  await expect(odometer).toBeHidden();
  await expect(due()).toContainText("overdue by 440 km");

  await button("In / out of maintenance").click();
  const status = page.getByRole("dialog", { name: "In / out of maintenance" });
  await expect(status.getByRole("radio")).toHaveCount(2);
  await status.getByRole("radio", { name: /^Maintenance/ }).check();
  await status.getByRole("button", { name: "Save" }).click();
  await expect(status).toBeHidden();
  await expect
    .poll(async () => (await db("select status from platform.units where id = $1", [UNIT])).rows[0].status)
    .toBe("maintenance");
  // Beside the plate, on the card itself.
  await expect(page.getByRole("heading", { level: 1, name: PLATE }).locator("..").getByText("Maintenance", { exact: true })).toBeVisible();

  await button("Record a renewal").click();
  const renewal = page.getByRole("dialog", { name: "Record a renewal" });
  await renewal.getByLabel("Kind").selectOption("compulsory_insurance");
  await renewal.getByLabel("Expiry date").fill(day(-3));
  await expect(renewal.getByLabel("Cost (SGD)")).toHaveCount(0);
  await renewal.getByRole("button", { name: "Add record" }).click();
  await expect(renewal).toBeHidden();
  await expect(page.getByRole("region", { name: "Tax and insurance", exact: true })).toContainText(/Expired \d days? ago/);

  // The overdue task is ticked; the one only due soon is the person's choice.
  await button("Log a job").click();
  const job = page.getByRole("dialog", { name: "Log a job that is done" });
  await expect(job.getByRole("checkbox", { name: "Oil change" })).toBeChecked();
  await expect(job.getByRole("checkbox", { name: "Brakes" })).not.toBeChecked();
  await expect(job).toContainText("Take the tick off any you did not do");
  await fitsThePhone(page);
  await job.getByLabel("Odometer that day (km)").fill("20100");
  await job.getByRole("button", { name: "Save job" }).click();
  await expect(job).toBeHidden();
  await expect(due()).not.toContainText("overdue");
  await expect(due()).toContainText("Brakes: due in 3 days");
  await fitsThePhone(page);

  // The list it came from is new too, with no reload.
  await page.getByRole("link", { name: "Maintenance", exact: true }).first().click();
  await expect(lines()).toHaveCount(1);
  await expect(lines()).not.toContainText("Oil change");
  // With a vehicle in maintenance listed under the search.
  await expect(page.getByRole("region", { name: "Find a vehicle" }).getByRole("link", { name: PLATE })).toBeVisible();
  await fitsThePhone(page);
  await role("owner");
});

test("a job logged, changed and closed is confirmed on the card, and an open job's task starts unticked", async () => {
  // 3,000 km later the oil is overdue again, and an open job has it.
  await role("mechanic");
  await db(
    `with j as (
       insert into platform.maintenance_jobs (tenant_id, unit_id, status) values ($1, $2, 'open') returning id)
     insert into platform.maintenance_job_tasks (tenant_id, job_id, unit_id, task_id)
     select $1, j.id, $2, t.id from j, platform.service_tasks t where t.tenant_id = $1 and t.code = 'oil'`,
    [SHOP.id, UNIT],
  );
  await go(`maintenance/units/${UNIT}`);
  const jobs = page.getByRole("region", { name: "Open jobs", exact: true });
  const saved = page.getByRole("main").getByText("Saved", { exact: true }).filter({ visible: true });
  await button("Update odometer").click();
  const odometer = page.getByRole("dialog", { name: "Update odometer" });
  await odometer.getByLabel("Odometer (km)").fill("23200");
  await odometer.getByRole("button", { name: "Save" }).click();
  await expect(odometer).toBeHidden();
  await expect(due()).toContainText("Oil change: overdue by 100 km");
  await expect(saved).toHaveCount(1);

  // The next form takes the earlier "Saved" away, and closing it unsaved brings none back.
  await button("Log a job").click();
  const log = page.getByRole("dialog", { name: "Log a job that is done" });
  await expect(saved).toHaveCount(0);
  await expect(log.getByRole("checkbox", { name: "Oil change" })).not.toBeChecked();
  await expect(log).toContainText("on an open job is not ticked");
  await fitsThePhone(page);
  await log.getByRole("button", { name: "Close" }).click();
  await expect(log).toBeHidden();
  await expect(saved).toHaveCount(0);
  await button("Log a job").click();
  await log.getByRole("checkbox", { name: "Belt" }).check();
  await log.getByLabel("Odometer that day (km)").fill("23200");
  await log.getByRole("button", { name: "Save job" }).click();
  await expect(log).toBeHidden();
  await expect(saved).toHaveCount(1);
  await expect(button("Log a job")).toBeFocused();

  // Changed: the same word, beside the open jobs.
  await jobs.getByRole("button", { name: /^Edit/ }).click();
  const edit = page.getByRole("dialog", { name: "Edit this job" });
  await expect(saved).toHaveCount(0);
  // Nothing changed is nothing saved.
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toBeHidden();
  await expect(saved).toHaveCount(0);
  await jobs.getByRole("button", { name: /^Edit/ }).click();
  await edit.getByLabel(/^Note/).fill("Waiting for oil");
  await edit.getByRole("button", { name: "Save" }).click();
  await expect(edit).toBeHidden();
  await expect(jobs).toContainText("Waiting for oil");
  await expect(jobs.getByText("Saved", { exact: true })).toBeVisible();
  await expect(jobs.getByRole("button", { name: /^Edit/ })).toBeFocused();

  // Closed: its button is gone, so the focus is on the part's heading.
  await jobs.getByRole("button", { name: /^Mark done/ }).click();
  await expect(saved).toHaveCount(0);
  const done = page.getByRole("dialog", { name: "Mark this job done" });
  await done.getByLabel("Odometer that day (km)").fill("23200");
  await done.getByRole("button", { name: "Mark done" }).click();
  await expect(jobs).toContainText("No open jobs.");
  await expect(jobs.getByText("Saved", { exact: true })).toBeVisible();
  await expect(jobs.getByRole("heading", { name: "Open jobs" })).toBeFocused();
  await expect(due()).not.toContainText("overdue");
  await fitsThePhone(page);
  await role("owner");
});

test("when only the open jobs can't be read, the card opens, says so, and its job form ticks nothing", async () => {
  await db("revoke execute on function platform.open_jobs(uuid, uuid[]) from authenticated");
  try {
    await go(`maintenance/units/${UNIT}`);
    await expect(due()).toContainText("Brakes: due in 3 days");
    await expect(page.getByRole("region", { name: "Open jobs", exact: true })).toContainText("The open jobs couldn't be read.");
    await expect(page.getByText("No open jobs.")).toHaveCount(0);
    await button("Log a job").click();
    const log = page.getByRole("dialog", { name: "Log a job that is done" });
    await expect(log).toContainText("no task is ticked");
    await expect(log.getByRole("checkbox", { checked: true })).toHaveCount(0);
    await fitsThePhone(page);
  } finally {
    await db("grant execute on function platform.open_jobs(uuid, uuid[]) to authenticated");
  }
});

test("when the read fails every page still opens and says so", async () => {
  await db("revoke execute on function platform.service_basis(uuid, uuid[]) from authenticated");
  try {
    for (const path of ["maintenance", "maintenance/due", "fleet", "dashboard", "dashboard?view=late", `maintenance/units/${UNIT}`]) {
      await go(path);
      await expect(page.getByRole("main").getByText(FAILED).filter({ visible: true }).first(), path).toBeVisible();
      await expect(page.getByText("No service is overdue"), path).toHaveCount(0);
      await expect(page.getByText("Nothing is due now."), path).toHaveCount(0);
    }
  } finally {
    await db("grant execute on function platform.service_basis(uuid, uuid[]) to authenticated");
  }
  await go("maintenance");
  await expect(lines()).toHaveCount(1);
});

test("150 vehicles of 6 tasks each: all on the list's own page, 50 on Maintenance", async () => {
  const PAGES = ["maintenance/due", "maintenance", "dashboard", "fleet"];
  /** The middle of 9 answers, whole, in ms. */
  const timed = async () => {
    const found: Record<string, number> = {};
    for (const path of PAGES) {
      const times: number[] = [];
      for (let i = 0; i < 9; i++) {
        const from = performance.now();
        const answer = await page.request.get(`/${SHOP.slug}/${path}`);
        await answer.body();
        times.push(Math.round(performance.now() - from));
        expect(answer.status(), path).toBe(200);
      }
      found[path] = times.sort((a, b) => a - b)[4];
    }
    return found;
  };
  const one = await timed();
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    // The row triggers are off for the load, which only this shop is in.
    await c.query("set local session_replication_role = replica");
    await c.query("delete from platform.service_schedules where tenant_id = $1", [SHOP.id]);
    await c.query(
      `insert into platform.service_schedules (tenant_id, task_id, product_id, enabled, every_km, every_days, starts_at)
       select tenant_id, id, $2, true, 3000, 90, now() - interval '300 days'
       from platform.service_tasks where tenant_id = $1 and position <= 6`,
      [SHOP.id, BIKE.id],
    );
    await c.query(
      `insert into platform.units (tenant_id, product_id, location_id, plate, product_type, status, current_odometer_km, created_at)
       select $1, $2, l.id, 'MANY ' || lpad(n::text, 3, '0'), 'vehicle', 'active', 21000, now() - interval '400 days'
       from generate_series(1, 149) n, platform.locations l where l.tenant_id = $1`,
      [SHOP.id, BIKE.id],
    );
    await c.query(
      `insert into platform.odometer_readings (tenant_id, unit_id, km, source, at)
       select $1, u.id, 1000 + k * 500, case k when 0 then 'first' else 'manual' end, now() - interval '400 days' + k * interval '9 days'
       from platform.units u, generate_series(0, 40) k where u.tenant_id = $1 and u.plate like 'MANY %' order by k`,
      [SHOP.id],
    );
    await c.query(
      `with j as (
         insert into platform.maintenance_jobs (tenant_id, unit_id, status, opened_at, done_on, closed_at, odometer_km, done_by_kind)
         select $1, u.id, 'done', d, d::date, d, 1000 + k * 500, 'in_house'
         from platform.units u, generate_series(1, 32) k, lateral (select now() - interval '390 days' + k * interval '9 days' as d) x
         where u.tenant_id = $1 and u.plate like 'MANY %'
         returning id, unit_id, done_on, odometer_km)
       insert into platform.maintenance_job_tasks (tenant_id, job_id, unit_id, task_id, done_on, done_km)
       select $1, j.id, j.unit_id, t.id, j.done_on, j.odometer_km
       from j join platform.service_tasks t on t.tenant_id = $1 and t.position between 1 and 3`,
      [SHOP.id],
    );
    await c.query("commit");
    for (const table of ["units", "odometer_readings", "maintenance_jobs", "maintenance_job_tasks", "service_schedules"])
      await c.query(`analyze platform.${table}`);
  });
  const many = await timed();
  console.log(
    ["whole answer, median of 9 (ms): 1 vehicle, 150 vehicles of 6 tasks", ...PAGES.map((path) => `  ${path}: ${one[path]}, ${many[path]}`)].join("\n"),
  );
  await go("maintenance/due");
  await expect(lines()).toHaveCount(150);
  await fitsThePhone(page);
  await go("maintenance");
  await expect(lines()).toHaveCount(50);
  await expect(onMaintenance()).toContainText("150 vehicles");
  await expect(onMaintenance()).toContainText("Showing the first 50.");
  // Far above what was measured: this holds that nothing reads per vehicle.
  for (const path of PAGES) expect(many[path], path).toBeLessThan(3_000);
});
