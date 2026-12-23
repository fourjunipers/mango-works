// Fleet care 6 (issue 337): the fleet care screens in a browser, as a
// shop's owner: a vehicle of a shop with no schedule; a product's schedule
// saved and the vehicle's list changing with it; "last done"; the vehicle's
// own schedule and back; a renewal corrected; the shop's tasks; and an
// answer that never comes.
//
// The shop is made here, as the stack's owner (no seed in this job): a
// place, one motorbike with one unit at 20,000 km, and one road tax record.
// Every row is taken away after. The tests follow one another on the one
// vehicle, so they run in order and stop at the first that fails.
import { randomUUID } from "node:crypto";
import { expect as baseExpect, test, type Page } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { address, lastMail, ownClientAddress } from "./steps";

// Each step waits on the server.
const expect = baseExpect.configure({ timeout: 15_000 });
test.describe.configure({ mode: "serial" });

const run = randomUUID().slice(0, 8);
const SHOP = { id: randomUUID(), name: `Built care ${run}`, slug: `built-care-${run}` };
const BIKE = { id: randomUUID(), name: `Care bike ${run}` };
const UNIT = randomUUID();
const EMAIL = address("care");
const PASSWORD = `correct horse battery staple ${run}`;
const DAY = 86_400_000;
const day = (n: number) => new Date(Date.now() + n * DAY).toISOString().slice(0, 10);

let page: Page;

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  await withLocalStackDb(async (c) => {
    await c.query("begin");
    await c.query(
      `insert into platform.tenants (id, name, slug, country, currency, locale)
       values ($1, $2, $3, 'SG', 'SGD', 'en-SG')`,
      [SHOP.id, SHOP.name, SHOP.slug],
    );
    const place = await c.query<{ id: string }>(
      `insert into platform.locations (tenant_id, name, is_default, timezone)
       values ($1, 'Main', true, 'Asia/Singapore') returning id`,
      [SHOP.id],
    );
    await c.query(
      `insert into platform.products (id, tenant_id, name, type, vehicle_type)
       values ($1, $2, $3, 'vehicle', 'motorbike')`,
      [BIKE.id, SHOP.id, BIKE.name],
    );
    await c.query(
      `insert into platform.units (id, tenant_id, product_id, location_id, plate, current_odometer_km)
       values ($1, $2, $3, $4, $5, 20000)`,
      [UNIT, SHOP.id, BIKE.id, place.rows[0].id, `CARE-${run}`.toUpperCase()],
    );
    await c.query("commit");
  });

  // The owner: signed up, verified and signed in through the app (its
  // platform user is made then), then given the membership.
  const context = await browser.newContext({
    baseURL,
    viewport: { width: 375, height: 812 },
  });
  await ownClientAddress(context);
  page = await context.newPage();
  page.setDefaultTimeout(15_000);
  // Every confirmation is answered yes.
  page.on("dialog", (dialog) => void dialog.accept());
  await page.goto("/login");
  const up = await page.request.post("/auth/api/sign-up/email", {
    headers: { origin: baseURL! },
    data: { email: EMAIL, password: PASSWORD, name: "Built Owner" },
  });
  expect(up.status()).toBe(200);
  await page.goto((await lastMail(EMAIL)).url);
  await page.goto("/login");
  await page.getByLabel("Email").fill(EMAIL);
  await page.getByLabel("Password").fill(PASSWORD);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "You're not in a shop yet" })).toBeVisible();
  await withLocalStackDb(async (c) => {
    await c.query(
      `insert into platform.memberships (tenant_id, user_id, role)
       select $1, id, 'owner' from better_auth."user" where email = $2`,
      [SHOP.id, EMAIL],
    );
    // Recorded as the owner: the database takes the recorder from the session.
    await c.query("begin");
    await c.query(
      `select set_config('request.jwt.claims', json_build_object('sub', id, 'role', 'authenticated')::text, true)
       from better_auth."user" where email = $1`,
      [EMAIL],
    );
    await c.query(
      `insert into platform.unit_renewals (tenant_id, unit_id, kind, provider, expires_at)
       values ($1, $2, 'road_tax', 'Wrong office', $3)`,
      [SHOP.id, UNIT, day(200)],
    );
    await c.query("commit");
  });
});

test.afterAll(async () => {
  await page?.context().close();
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
    await c.query(`delete from better_auth.verification where identifier like '%' || $1 || '%' or value like '%' || $1 || '%'`, [EMAIL]);
    await c.query(`delete from better_auth.session where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth.account where "userId" = any($1::uuid[])`, [users]);
    await c.query(`delete from better_auth."user" where id = any($1::uuid[])`, [users]);
    await c.query("delete from public.profiles where id = any($1::uuid[])", [users]);
    await c.query("delete from platform.users where id = any($1::uuid[])", [users]);
    await c.query("commit");
  });
});

const service = () => page.getByRole("region", { name: "Service", exact: true });
const lines = () => service().getByTestId("service-tasks").getByRole("listitem");
const openVehicle = () => page.goto(`/${SHOP.slug}/fleet/units/${UNIT}`);
/** Nothing is wider than the phone: the page, nor an open sheet, which scrolls by itself. */
const fitsThePhone = async () =>
  expect(
    await page.evaluate(() =>
      Math.max(
        ...[document.documentElement, ...document.querySelectorAll("dialog[open]")].map(
          (box) => box.scrollWidth,
        ),
      ),
    ),
  ).toBeLessThanOrEqual(375);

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
  await expect(sheet.getByRole("alert")).toContainText("odometer now (20,000 km)");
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
  const cost = /80\.50?|8050/;
  // The owner's holds the cost saved just now: the probe finds it when it is there.
  expect(await sent()).toMatch(cost);
  const role = (to: string) =>
    withLocalStackDb(async (c) => {
      await c.query("begin");
      // The shop's only owner: the rule that keeps one is set aside here.
      await c.query("set local session_replication_role = replica");
      await c.query("update platform.memberships set role = $2 where tenant_id = $1", [SHOP.id, to]);
      await c.query("commit");
    });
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
