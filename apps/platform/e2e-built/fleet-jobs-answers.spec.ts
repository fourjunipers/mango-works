// Fleet care 6 (issue 337): a vehicle's job forms and Details when things
// happen in between: a save on its way, an answer that is lost, a shop's
// switch turned off, and an odometer that a job moved under an open page.
//
// The shop is made by careShop() and taken away after. Every test has a
// vehicle of its own at 20,000 km, reached by its link from the Fleet list:
// a page opened that way keeps what its boxes first showed, where a full
// load of the page does not.
import { randomUUID } from "node:crypto";
import { test, type Page } from "@playwright/test";
import { withLocalStackDb } from "@mango/db/testing/stack-db";
import { careShop, expect, fitsThePhone } from "./care-shop";

const { SHOP, UNIT, open, close, role } = careShop("answers");

let page: Page;
let unit: string;
/** What the browser itself asked ("The reading is lower…"). */
let asked: string[];

const sql = <T>(query: string, ...values: unknown[]) =>
  withLocalStackDb(async (c) => (await c.query(query, values)).rows as T[]);

test.beforeAll(async ({ browser, baseURL }) => {
  test.setTimeout(120_000);
  page = await open(browser, baseURL);
  page.on("dialog", (dialog) => void asked.push(dialog.message()));
});
test.afterAll(close);

/** A vehicle of a product of its own, opened by its link in the Fleet list, searched for: a long list is folded. */
async function vehicle(km = 20_000) {
  unit = randomUUID();
  const plate = `V-${unit.slice(0, 8)}`.toUpperCase();
  await sql(
    `with product as (
       insert into platform.products (tenant_id, name, type, vehicle_type)
       values ($1, $2, 'vehicle', 'motorbike') returning id)
     insert into platform.units (id, tenant_id, product_id, location_id, plate, current_odometer_km)
     select $3, $1, product.id, u.location_id, $4, $5 from product, platform.units u where u.id = $6`,
    SHOP.id, `Bike ${plate}`, unit, plate, km, UNIT,
  );
  await page.goto(`/${SHOP.slug}/fleet?q=${plate}`);
  await page.locator(`a[href$="/fleet/units/${unit}"]`).first().click();
  await expect(page.getByRole("heading", { name: plate, level: 1 })).toBeVisible();
}
test.beforeEach(async () => {
  asked = [];
  await vehicle();
});
test.afterEach(async () => {
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

const section = () => page.getByRole("region", { name: "Maintenance", exact: true });
const details = () => page.getByRole("region", { name: "Details", exact: true });
const log = () => section().getByTestId("job-log").getByRole("listitem");
const press = (name: string | RegExp) => section().getByRole("button", { name }).click();
const sheet = (name: string) => page.getByRole("dialog", { name });
const LOG = "Log a job that is done";
const reading = (name = LOG) => sheet(name).getByLabel("Odometer that day (km)");
const km = async () =>
  Number((await sql<{ km: string }>("select current_odometer_km as km from platform.units where id = $1", unit))[0]!.km);
const jobs = () =>
  sql<{ id: string; status: string; parts: number | null }>(
    `select j.id, j.status, c.parts_cost::int as parts from platform.maintenance_jobs j
     left join platform.maintenance_job_costs c on c.job_id = j.id where j.unit_id = $1`, unit);

/** Opens "Log a job" with a note and a reading typed. */
async function logForm(note: string, typed: string) {
  await press("Log a job");
  await sheet(LOG).getByLabel("Note").fill(note);
  await reading().fill(typed);
}
const save = () => sheet(LOG).getByRole("button", { name: "Save job" }).click();

/** The next save's answer waits until it is let go. */
async function hold() {
  let letGo!: () => void;
  let sent!: () => void;
  const gate = new Promise<void>((done) => (letGo = done));
  const onItsWay = new Promise<void>((done) => (sent = done));
  let first = true;
  await page.route("**/fleet/units/**", async (route) => {
    if (route.request().method() !== "POST" || !first) return route.fallback();
    first = false;
    const response = await route.fetch();
    sent();
    await gate;
    await route.fulfill({ response });
  });
  return { letGo, onItsWay };
}
/** The next save reaches the server; its answer never comes back. */
async function loseAnswer() {
  let first = true;
  await page.route("**/fleet/units/**", async (route) => {
    if (route.request().method() !== "POST" || !first) return route.fallback();
    first = false;
    await route.fetch();
    await route.abort();
  });
}
const LOST = "No answer came back, so it may have been saved.";

const changeColour = async () => {
  await details().getByLabel("Colour").fill("Red");
  await details().getByRole("button", { name: "Save", exact: true }).click();
  await expect(details().getByRole("status")).toHaveText("Saved");
  expect(await sql("select colour from platform.units where id = $1", unit)).toEqual([{ colour: "Red" }]);
};

test("a job sets a wrong odometer right; Details saved after it leaves the odometer alone", async () => {
  await vehicle(31_000);
  await logForm("Chain", "13100");
  await save();
  await sheet(LOG).getByRole("button", { name: "The odometer was wrong" }).click();
  await expect(log()).toHaveCount(1);
  expect(await km()).toBe(13_100);
  await expect(details().getByLabel("Odometer (km)")).toHaveValue("13100");
  await changeColour();
  expect(await km()).toBe(13_100);
  expect(asked).toEqual([]);
});

test("a job moves the odometer up; Details saved after it asks nothing and leaves it", async () => {
  await logForm("Chain", "20100");
  await save();
  await expect(log()).toHaveCount(1);
  await changeColour();
  expect(asked).toEqual([]);
  expect(await km()).toBe(20_100);
});

test("the staff's odometer box shows what a job made of it", async () => {
  await role("staff");
  try {
    await vehicle();
    await logForm("Chain", "20100");
    await save();
    await expect(log()).toHaveCount(1);
    await expect(page.getByRole("textbox", { name: "Odometer (km)", exact: true })).toHaveValue("20100");
  } finally {
    await role("owner");
  }
});

test("while a save is on its way nothing typed changes the form, and the question's button saves the reading it names", async () => {
  await logForm("Chain", "19950");
  const { letGo, onItsWay } = await hold();
  await reading().press("Enter");
  await onItsWay;
  await reading().press("ControlOrMeta+a");
  await reading().pressSequentially("201");
  await expect(reading()).toBeFocused();
  await expect(reading()).toHaveValue("19950");
  letGo();
  await expect(sheet(LOG).getByRole("alert")).toContainText("The odometer already shows 20,000 km, more than 19,950 km.");
  await sheet(LOG).getByRole("button", { name: "The odometer was wrong" }).click();
  await expect(log()).toContainText("at 19,950 km");
  expect(await km()).toBe(19_950);
});

test("a sheet stays open while its save is on its way: the refusal is always seen", async () => {
  await press("Start a job");
  const form = sheet("Start a job");
  await form.getByLabel("Note").fill("Chain");
  await form.getByRole("checkbox", { name: "Block this vehicle, so it can't be rented" }).check();
  await sql(
    `insert into platform.unit_blocks (tenant_id, unit_id, kind, period)
     values ($1, $2, 'downtime', tstzrange(now(), null, '[)'))`, SHOP.id, unit);
  const { letGo, onItsWay } = await hold();
  await form.getByRole("button", { name: "Start job" }).click();
  await onItsWay;
  await form.getByRole("button", { name: "Close", exact: true }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await page.mouse.click(187, 20);
  await expect(form).toBeVisible();
  await expect(form.getByLabel("Note")).toHaveValue("Chain");
  letGo();
  await expect(form.getByRole("alert")).toContainText("This vehicle has downtime from");
  // Answered: it closes again.
  await page.keyboard.press("Escape");
  await expect(form).toBeHidden();
});

test("the void sheet stays open too while its save is on its way", async () => {
  await logForm("Chain", "20000");
  await save();
  await press(/^Void/);
  const form = sheet("Void this job");
  await form.getByLabel("Why is it voided?").fill("Wrong bike");
  const { letGo, onItsWay } = await hold();
  await form.getByRole("button", { name: "Void job" }).click();
  await onItsWay;
  await page.keyboard.press("Escape");
  await page.keyboard.press("Escape");
  await form.getByRole("button", { name: "Close", exact: true }).click();
  await expect(form).toBeVisible();
  letGo();
  await expect(form).toBeHidden();
  await expect(log()).toContainText("Voided: Wrong bike");
});

test("a lost answer and the sheet closed: the list shows the job that was saved", async () => {
  await logForm("Washed", "20000");
  await loseAnswer();
  await save();
  await expect(sheet(LOG).getByRole("alert")).toContainText(LOST);
  await expect(log()).toHaveCount(0);
  await page.keyboard.press("Escape");
  await expect(log()).toHaveCount(1);
  await expect(log()).toContainText("Washed");
});

test("a lost answer when voiding, and the sheet closed: the list shows it voided", async () => {
  await logForm("Washed", "20000");
  await save();
  await press(/^Void/);
  const form = sheet("Void this job");
  await form.getByLabel("Why is it voided?").fill("Wrong bike");
  await loseAnswer();
  await form.getByRole("button", { name: "Void job" }).click();
  await expect(form.getByRole("alert")).toContainText(LOST);
  await form.getByRole("button", { name: "Close", exact: true }).click();
  await expect(log()).toContainText("Voided: Wrong bike");
});

test("the answer to a question is lost: pressing Save again saves it once, with the answer given", async () => {
  await logForm("Chain", "19950");
  await save();
  await expect(sheet(LOG).getByRole("alert")).toContainText("Which is it?");
  await loseAnswer();
  await sheet(LOG).getByRole("button", { name: "The odometer was wrong" }).click();
  await expect(sheet(LOG).getByRole("alert")).toContainText(LOST);
  await save();
  await expect(sheet(LOG)).toBeHidden();
  expect(await jobs()).toHaveLength(1);
  expect(await km()).toBe(19_950);
});

test("a cost taken out after a lost answer is not kept in silence", async () => {
  await logForm("Chain", "20000");
  const form = sheet(LOG);
  await form.getByText("Who did it, and costs").click();
  await form.getByLabel("Parts (SGD)").fill("500");
  await loseAnswer();
  await save();
  await expect(form.getByRole("alert")).toContainText(LOST);
  await form.getByLabel("Parts (SGD)").fill("");
  await save();
  await expect(form.getByRole("alert")).toHaveText(
    "This job was saved already. Anything you changed here since was not saved. Reload the page to see the job, then edit it.",
  );
  expect(await jobs()).toMatchObject([{ parts: 50_000 }]);
});

test("the shop stops tracking costs while one is being changed: the rest is saved without it", async () => {
  await logForm("Chain", "20000");
  const first = sheet(LOG);
  await first.getByText("Who did it, and costs").click();
  await first.getByLabel("Parts (SGD)").fill("500");
  await save();
  await expect(log()).toContainText("Parts SGD 500.00");
  await press(/^Edit/);
  const form = sheet("Edit this job");
  await form.getByLabel("Note").fill("Chain and cable");
  await form.getByLabel("Parts (SGD)").fill("600");
  await sql("update platform.tenants set track_maintenance_costs = false where id = $1", SHOP.id);
  try {
    await form.getByRole("button", { name: "Save changes" }).click();
    await expect(form.getByRole("alert")).toHaveText(
      "This shop no longer tracks what jobs cost. Nothing was saved. Save again to save the job without costs.",
    );
    await expect(form.getByLabel("Parts (SGD)")).toHaveCount(0);
    await form.getByRole("button", { name: "Save changes" }).click();
    await expect(form).toBeHidden();
    await expect(log()).toContainText("Chain and cable");
  } finally {
    await sql("update platform.tenants set track_maintenance_costs = true where id = $1", SHOP.id);
  }
  // The cost that was there is kept as it was.
  expect(await jobs()).toMatchObject([{ parts: 50_000 }]);
});

test("a block that ended says so, and nothing about renting", async () => {
  await press("Start a job");
  const form = sheet("Start a job");
  await form.getByLabel("Note").fill("Chain");
  await form.getByRole("checkbox", { name: "Block this vehicle, so it can't be rented" }).check();
  await form.getByRole("button", { name: "Start job" }).click();
  await expect(form).toBeHidden();
  await sql(
    "update platform.unit_blocks set period = tstzrange(now() - interval '2 hours', now() - interval '1 hour', '[)') where unit_id = $1", unit);
  await page.reload();
  const line = section().getByTestId("open-jobs").getByRole("listitem");
  await expect(line).toContainText("This job's block on this vehicle ended ");
  await expect(line).not.toContainText("can be rented");
});

test("a finished job's day: staff are told whom to ask, an owner how to do it", async () => {
  await logForm("Chain", "20000");
  await save();
  await press(/^Edit/);
  await expect(sheet("Edit this job")).toContainText("To change the day or the odometer, void this job and log it again.");
  await role("staff");
  try {
    await page.reload();
    await press(/^Edit/);
    await expect(sheet("Edit this job")).toContainText(
      "To change the day or the odometer, ask an owner or a manager to void this job.",
    );
    await expect(sheet("Edit this job")).not.toContainText("log it again");
  } finally {
    await role("owner");
  }
});

test("several problems: the first box from the top takes the focus", async () => {
  await logForm("x".repeat(2001), "");
  await save();
  await expect(sheet(LOG)).toContainText("Keep the note to 2,000 characters.");
  await expect(reading()).toBeFocused();
});

test("long names without a space stay inside a phone's width", async () => {
  await sql(
    "insert into platform.service_tasks (tenant_id, name, position) values ($1, $2, 900)", SHOP.id, "W".repeat(60));
  await page.reload();
  await press("Log a job");
  const form = sheet(LOG);
  await form.getByRole("checkbox", { name: "W".repeat(60) }).check();
  await reading().fill("20000");
  await form.getByText("Who did it, and costs").click();
  await form.getByLabel("Who did it").selectOption({ label: "A garage" });
  await form.getByLabel("Name of the garage").fill("G".repeat(120));
  await save();
  await expect(log()).toContainText("G".repeat(120));
  await fitsThePhone(page);
  expect(await log().evaluate((line) => line.scrollWidth - line.clientWidth)).toBeLessThanOrEqual(0);
  await press(/^Void/);
  await expect(sheet("Void this job")).toBeVisible();
  await fitsThePhone(page);
  expect(
    await sheet("Void this job").evaluate((box) =>
      Math.max(...[...box.querySelectorAll("p")].map((line) => line.scrollWidth - line.clientWidth)),
    ),
  ).toBeLessThanOrEqual(0);
});

// ------------------------------------------- any number, asked about once
test("a past job above the odometer while a later reading is there: asked, then saved with its own reading; the odometer stays", async () => {
  await section().getByRole("button", { name: "Log a job" }).waitFor();
  await sql(
    `insert into platform.odometer_readings (tenant_id, unit_id, km, source, at)
     values ($1, $2, 20000, 'manual', now())`, SHOP.id, unit);
  await logForm("Chain", "30000");
  const day = new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10);
  await sheet(LOG).getByLabel("Day", { exact: true }).fill(day);
  await save();
  const alert = sheet(LOG).getByRole("alert");
  await expect(alert).toContainText("30,000 km is more than the odometer shows now, 20,000 km.");
  await expect(alert).toContainText("The odometer stays at 20,000 km.");
  await fitsThePhone(page);
  await alert.getByRole("button", { name: "Save it with 30,000 km" }).click();
  await expect(log()).toHaveCount(1);
  await expect(log()).toContainText("30,000 km");
  expect(await km()).toBe(20_000);
});

test("last done above the odometer: asked, then saved; a changed box takes the question away", async () => {
  await sql(
    `insert into platform.service_schedules (tenant_id, unit_id, task_id, enabled, every_km, starts_at)
     select $1, $2, id, true, 3000, now() from platform.service_tasks where tenant_id = $1 and code = 'oil'`,
    SHOP.id, unit);
  await page.reload();
  await page.getByRole("button", { name: "Last done: Oil change" }).click();
  const form = sheet("Last done: Oil change");
  const typed = form.getByLabel("Odometer then (km)");
  await form.getByLabel("Date").fill("2026-03-01");
  await typed.fill("25001");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  const alert = form.getByRole("alert");
  await expect(alert).toContainText(
    "25,001 km is more than the odometer shows now (20,000 km). Save it anyway?",
  );
  await expect(alert).not.toContainText("counts from");
  await typed.fill("25000");
  await expect(alert).toBeHidden();
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(alert).toContainText("25,000 km is more than");
  await fitsThePhone(page);
  await alert.getByRole("button", { name: "Save it anyway" }).click();
  await expect(form).toBeHidden();
  await expect(page.getByTestId("service-tasks")).toContainText("at 25,000 km");
  expect(await km()).toBe(20_000);
});

// ------------------------------------- Details follows what others changed
test("somebody changes the plate, Status is saved, then the colour: the new plate stays, and a colour typed before is still there", async () => {
  const plate = `N-${unit.slice(0, 8)}`.toUpperCase();
  await details().getByLabel("Colour").fill("Green");
  await sql("update platform.units set plate = $2, notes = 'New note' where id = $1", unit, plate);
  const status = page.getByRole("region", { name: "Status", exact: true });
  await status.getByRole("radio", { name: /maintenance/i }).check();
  await status.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByRole("heading", { name: plate, level: 1 })).toBeVisible();
  // A box nobody touched follows the record; the one typed in is kept.
  await expect(details().getByLabel("Plate", { exact: true })).toHaveValue(plate);
  await expect(details().getByLabel("Notes")).toHaveValue("New note");
  await expect(details().getByLabel("Colour")).toHaveValue("Green");
  await changeColour();
  expect(await sql("select plate, notes from platform.units where id = $1", unit)).toEqual([
    { plate, notes: "New note" },
  ]);
});

/** Somebody else's reading, a lower one with the yes, which the open page doesn't know of. */
const elsewhere = (value: number) =>
  sql(
    `select platform.record_odometer($1, $2, $3, p_confirm_lower => true)
     from (select set_config('request.jwt.claims', '{"role":"service_role"}', true) offset 0) claims`,
    SHOP.id, unit, value,
  );
const lower = (now: string, typed: string) =>
  `Are you sure? ${typed} km is lower than the current reading (${now} km).`;
const changed = (now: string, typed: string) =>
  `The odometer was changed meanwhile: it shows ${now} km now. Save ${typed} km anyway?`;
const saveDetails = () => details().getByRole("button", { name: "Save", exact: true }).click();
const colour = async () =>
  (await sql<{ colour: string | null }>("select colour from platform.units where id = $1", unit))[0]!.colour;
/** The next question is answered no, and kept as the page's title. */
const answerNo = () =>
  page.evaluate(() => {
    // Once: the browser's own question is back for the next.
    const browsers = window.confirm;
    window.confirm = (text) => {
      window.confirm = browsers;
      document.title = text ?? "";
      return false;
    };
  });

test("the odometer rose while Details was open: a number now below it asks with the value of now, keeps what was typed, and saves after the yes", async () => {
  await details().getByLabel("Colour").fill("Blue");
  await details().getByLabel(/^Odometer/).fill("21000");
  await elsewhere(25_000);
  await details().getByRole("button", { name: "Save", exact: true }).click();
  await expect(details().getByRole("status")).toHaveText("Saved");
  expect(asked).toEqual([changed("25000", "21000")]);
  expect(await km()).toBe(21_000);
  expect(await sql("select colour from platform.units where id = $1", unit)).toEqual([{ colour: "Blue" }]);
  await expect(details().getByLabel(/^Odometer/)).toHaveValue("21000");
});

test("the same question answered no: nothing is saved, everything typed is still there, and Save asks again", async () => {
  await details().getByLabel("Colour").fill("Blue");
  await details().getByLabel(/^Odometer/).fill("21000");
  await elsewhere(25_000);
  await answerNo();
  await details().getByRole("button", { name: "Save", exact: true }).click();
  await expect(page).toHaveTitle(changed("25000", "21000"));
  await expect(details().getByText(/lower than the reading on record now \(25000 km\)/)).toBeVisible();
  await expect(details().getByLabel("Colour")).toHaveValue("Blue");
  await expect(details().getByLabel(/^Odometer/)).toHaveValue("21000");
  expect(await km()).toBe(25_000);
  expect(await sql("select colour from platform.units where id = $1", unit)).toEqual([{ colour: null }]);
  // Yes this time.
  await details().getByRole("button", { name: "Save", exact: true }).click();
  await expect(details().getByRole("status")).toHaveText("Saved");
  expect(asked).toEqual([changed("25000", "21000")]);
  expect(await km()).toBe(21_000);
});

test("the odometer rose while the staff's box was open: it asks with the value of now and saves after the yes", async () => {
  await role("staff");
  try {
    await vehicle();
    await elsewhere(25_000);
    const box = page.getByRole("region", { name: "Odometer", exact: true });
    await box.getByLabel(/^Odometer/).fill("21000");
    await box.getByRole("button", { name: "Save", exact: true }).click();
    await expect(box.getByRole("status")).toHaveText("Saved");
    expect(asked).toEqual([changed("25000", "21000")]);
    expect(await km()).toBe(21_000);
  } finally {
    await role("owner");
  }
});

for (const [what, readings, typed, now] of [
  ["a new odometer at 0", [0], "20100", "0"],
  ["31,000 corrected to 13,000", [31_000, 13_000], "31100", "13000"],
] as const)
  test(`${what} while the staff's box was open with a higher number typed: asked; a no keeps it, a yes saves the number`, async () => {
    await role("staff");
    try {
      await vehicle();
      for (const value of readings) await elsewhere(value);
      const box = page.getByRole("region", { name: "Odometer", exact: true });
      const saveBox = () => box.getByRole("button", { name: "Save", exact: true }).click();
      await box.getByLabel(/^Odometer/).fill(typed);
      await answerNo();
      await saveBox();
      await expect(page).toHaveTitle(changed(now, typed));
      await expect(box.getByText(`it shows ${now} km now. Nothing was saved.`)).toBeVisible();
      await expect(box.getByLabel(/^Odometer/)).toHaveValue(typed);
      expect(await km()).toBe(Number(now));
      await saveBox();
      await expect(box.getByRole("status")).toHaveText("Saved");
      expect(asked).toEqual([changed(now, typed)]);
      expect(await km()).toBe(Number(typed));
    } finally {
      await role("owner");
    }
  });

test("only the odometer rose while a colour was typed: saved, and the reading stays; the notes changed too: refused, and they stay", async () => {
  await details().getByLabel("Colour").fill("Blue");
  await elsewhere(25_000);
  await details().getByRole("button", { name: "Save", exact: true }).click();
  await expect(details().getByRole("status")).toHaveText("Saved");
  expect(await km()).toBe(25_000);

  await details().getByLabel("Colour").fill("Green");
  await elsewhere(26_000);
  await sql("update platform.units set notes = 'New note' where id = $1", unit);
  await details().getByRole("button", { name: "Save", exact: true }).click();
  await expect(details().getByText(/changed by someone else while this form was open/)).toBeVisible();
  expect(asked).toEqual([]);
  expect(await sql("select colour, notes from platform.units where id = $1", unit)).toEqual([
    { colour: "Blue", notes: "New note" },
  ]);
});

for (const [what, readings, typed, now] of [
  ["a new odometer at 0", [0], "20100", "0"],
  ["31,000 corrected to 13,000", [31_000, 13_000], "31100", "13000"],
] as const)
  test(`${what} while Details was open with a higher number typed: asked; a no keeps it, a yes saves the number`, async () => {
    await details().getByLabel("Colour").fill("Blue");
    await details().getByLabel(/^Odometer/).fill(typed);
    for (const value of readings) await elsewhere(value);
    await answerNo();
    await saveDetails();
    await expect(page).toHaveTitle(changed(now, typed));
    await expect(details().getByText(`it shows ${now} km now. Nothing was saved.`)).toBeVisible();
    expect(await km()).toBe(Number(now));
    expect(await colour()).toBeNull();
    await expect(details().getByLabel(/^Odometer/)).toHaveValue(typed);
    await expect(details().getByLabel("Colour")).toHaveValue("Blue");
    await saveDetails();
    await expect(details().getByRole("status")).toHaveText("Saved");
    expect(asked).toEqual([changed(now, typed)]);
    expect(await km()).toBe(Number(typed));
    expect(await colour()).toBe("Blue");
  });

test("the number typed in Details is the one the odometer shows by now: saved, nothing asked", async () => {
  await details().getByLabel("Colour").fill("Blue");
  await details().getByLabel(/^Odometer/).fill("25000");
  await elsewhere(25_000);
  await saveDetails();
  await expect(details().getByRole("status")).toHaveText("Saved");
  expect(asked).toEqual([]);
  expect(await km()).toBe(25_000);
  expect(await colour()).toBe("Blue");
});

test("a yes to the late question after a colleague changed the colour: refused, and that colour stays", async () => {
  await details().getByLabel(/^Odometer/).fill("20100");
  await elsewhere(0);
  // The colleague's save lands while the question is on the screen.
  await page.exposeFunction(`colleague_${unit.slice(0, 8)}`, () =>
    sql("update platform.units set colour = 'Green' where id = $1", unit));
  await page.evaluate((name) => {
    const browsers = window.confirm;
    window.confirm = (text) => {
      window.confirm = browsers;
      document.title = text ?? "";
      (window as unknown as { landed: Promise<unknown> }).landed =
        (window as unknown as Record<string, () => Promise<unknown>>)[name]!();
      return true;
    };
  }, `colleague_${unit.slice(0, 8)}`);
  // The yes goes out once the colour is there.
  let saves = 0;
  await page.route("**/fleet/units/**", async (route) => {
    if (route.request().method() === "POST" && ++saves === 2)
      await expect.poll(colour).toBe("Green");
    await route.fallback();
  });
  await saveDetails();
  await expect(details().getByText(/changed by someone else while this form was open/)).toBeVisible();
  await expect(page).toHaveTitle(changed("0", "20100"));
  expect(saves).toBe(2);
  expect(await colour()).toBe("Green");
  expect(await km()).toBe(0);
});

test("while Details is saving its boxes can't be changed; after Enter the focus is in the same box again", async () => {
  const reading = details().getByLabel(/^Odometer/);
  await reading.fill("20100");
  const { letGo, onItsWay } = await hold();
  await reading.press("Enter");
  await onItsWay;
  await reading.press("ControlOrMeta+a");
  await reading.pressSequentially("999");
  await expect(reading).toHaveValue("20100");
  await expect(details().getByLabel("Colour")).not.toBeEditable();
  await expect(details().getByLabel("Notes")).not.toBeEditable();
  await expect(details().getByLabel("Location")).toBeDisabled();
  letGo();
  await expect(details().getByRole("status")).toHaveText("Saved");
  await expect(reading).toBeFocused();
  await expect(reading).toBeEditable();
  expect(await km()).toBe(20_100);
  // And in a box of text.
  const box = details().getByLabel("Colour");
  await box.fill("Blue");
  await box.press("Enter");
  await expect.poll(colour).toBe("Blue");
  await expect(details().getByRole("status")).toHaveText("Saved");
  await expect(box).toBeFocused();
});

test("Enter in Odometer, then with the keyboard to Status and a save there: the focus doesn't jump back to Odometer", async () => {
  const reading = details().getByLabel(/^Odometer/);
  await reading.fill("20100");
  await reading.press("Enter");
  await expect(details().getByRole("status")).toHaveText("Saved");
  await expect(reading).toBeFocused();
  const status = page.getByRole("region", { name: "Status", exact: true });
  const [here, there] = await Promise.all([reading.boundingBox(), status.boundingBox()]);
  const inStatus = () => status.evaluate((box) => box.contains(document.activeElement));
  for (let i = 0; i < 80 && !(await inStatus()); i++)
    await page.keyboard.press(there!.y < here!.y ? "Shift+Tab" : "Tab");
  expect(await inStatus()).toBe(true);
  await status.getByRole("radio", { checked: true }).focus();
  await page.keyboard.press("ArrowDown");
  const button = status.getByRole("button", { name: "Save", exact: true });
  for (let i = 0; i < 6 && !(await button.evaluate((b) => b === document.activeElement)); i++)
    await page.keyboard.press("Tab");
  await expect(button).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(status.getByRole("status")).toHaveText("Saved");
  // The page is drawn anew with what was saved, and Details with it.
  await expect
    .poll(async () => (await sql<{ status: string }>("select status from platform.units where id = $1", unit))[0]!.status)
    .toBe("maintenance");
  await page.waitForLoadState("networkidle");
  await expect(reading).not.toBeFocused();
});

test("the location and Plate pending changed too, saved through the late question: both arrive", async () => {
  const [place] = await sql<{ id: string }>(
    `insert into platform.locations (tenant_id, name, is_default, timezone)
     values ($1, $2, false, 'Asia/Singapore') returning id`, SHOP.id, `Airport ${unit.slice(0, 4)}`);
  await page.reload();
  await details().getByLabel(/^Odometer/).fill("20100");
  await details().getByLabel("Location").selectOption(place!.id);
  // A vehicle that has a plate is never "pending" (unitSchema).
  await details().getByLabel("Plate", { exact: true }).fill("");
  await details().getByLabel(/^Plate pending/).check();
  await elsewhere(0);
  await saveDetails();
  await expect(details().getByRole("status")).toHaveText("Saved");
  expect(asked).toEqual([changed("0", "20100")]);
  expect(await km()).toBe(20_100);
  expect(await sql("select location_id, plate_pending from platform.units where id = $1", unit)).toEqual([
    { location_id: place!.id, plate_pending: true },
  ]);
});

test("in miles, 100.0 km shows as 62.1: typed again there, in Details and in the staff's box, it asks nothing and the reading stays", async () => {
  const readings = async () =>
    (await sql<{ n: number }>("select count(*)::int as n from platform.odometer_readings where unit_id = $1", unit))[0]!.n;
  await sql("update platform.tenants set distance_unit = 'mi' where id = $1", SHOP.id);
  try {
    await vehicle(80.5);
    await details().getByLabel("Colour").fill("Blue");
    await details().getByLabel(/^Odometer/).fill("62.1");
    await elsewhere(100);
    const before = await readings();
    await saveDetails();
    await expect(details().getByRole("status")).toHaveText("Saved");
    expect(await colour()).toBe("Blue");
    expect([await km(), await readings()]).toEqual([100, before]);

    await role("staff");
    await vehicle(80.5);
    await elsewhere(100);
    const mine = await readings();
    const box = page.getByRole("region", { name: "Odometer", exact: true });
    await box.getByLabel(/^Odometer/).fill("62.1");
    await box.getByRole("button", { name: "Save", exact: true }).click();
    await expect(box.getByRole("status")).toHaveText("Saved");
    await expect(box.getByLabel(/^Odometer/)).toHaveValue("62.1");
    expect(asked).toEqual([]);
    expect([await km(), await readings()]).toEqual([100, mine]);
  } finally {
    await role("owner");
    await sql("update platform.tenants set distance_unit = 'km' where id = $1", SHOP.id);
  }
});

test("the box can't be changed before the late question comes: the number asked about is the one saved", async () => {
  const reading = details().getByLabel(/^Odometer/);
  await reading.fill("21000");
  await elsewhere(25_000);
  const { letGo, onItsWay } = await hold();
  await reading.press("Enter");
  await onItsWay;
  await reading.press("ControlOrMeta+a");
  await reading.pressSequentially("22000");
  letGo();
  await expect(details().getByRole("status")).toHaveText("Saved");
  expect(asked).toEqual([changed("25000", "21000")]);
  expect(await km()).toBe(21_000);
});

test("the staff's box: a yes about 20,000 when the odometer shows 25,000 by now asks again, and its box can't be changed meanwhile", async () => {
  await role("staff");
  try {
    await vehicle();
    await elsewhere(25_000);
    const box = page.getByRole("region", { name: "Odometer", exact: true });
    const reading = box.getByLabel(/^Odometer/);
    await reading.fill("19000");
    const { letGo, onItsWay } = await hold();
    await reading.press("Enter");
    await onItsWay;
    await reading.press("ControlOrMeta+a");
    await reading.pressSequentially("18000");
    await expect(reading).toHaveValue("19000");
    expect(await km()).toBe(25_000);
    letGo();
    await expect(box.getByRole("status")).toHaveText("Saved");
    expect(asked).toEqual([lower("20000", "19000"), changed("25000", "19000")]);
    expect(await km()).toBe(19_000);
    await expect(reading).toBeFocused();
  } finally {
    await role("owner");
  }
});

test("a job's answer about 20,000 when the odometer shows 20,300 by now asks again", async () => {
  await logForm("Chain", "19950");
  await save();
  const alert = sheet(LOG).getByRole("alert");
  await expect(alert).toContainText("The odometer already shows 20,000 km, more than 19,950 km.");
  await elsewhere(20_300);
  await sheet(LOG).getByRole("button", { name: "The odometer was wrong" }).click();
  await expect(alert).toContainText("The odometer already shows 20,300 km, more than 19,950 km.");
  expect(await km()).toBe(20_300);
  await sheet(LOG).getByRole("button", { name: "The odometer was wrong" }).click();
  await expect(log()).toHaveCount(1);
  expect(await km()).toBe(19_950);
});

test("last done above a new odometer: the question says nothing of the count, and the page then counts from the new one", async () => {
  await vehicle(30_000);
  await sql(
    `insert into platform.service_schedules (tenant_id, unit_id, task_id, enabled, every_km, starts_at)
     select $1, $2, id, true, 3000, now() from platform.service_tasks where tenant_id = $1 and code = 'oil'`,
    SHOP.id, unit);
  await elsewhere(50);
  await page.reload();
  await page.getByRole("button", { name: "Last done: Oil change" }).click();
  const form = sheet("Last done: Oil change");
  await form.getByLabel("Date").fill("2026-03-01");
  await form.getByLabel("Odometer then (km)").fill("30100");
  await form.getByRole("button", { name: "Save", exact: true }).click();
  await expect(form.getByRole("alert").locator("p")).toHaveText(
    "30,100 km is more than the odometer shows now (50 km). Save it anyway?",
  );
  await form.getByRole("button", { name: "Save it anyway" }).click();
  await expect(form).toBeHidden();
  const line = page.getByTestId("service-tasks");
  await expect(line).toContainText("Distance counts from 50 km since the odometer was changed.");
  await expect(line).toContainText("due in 3,000 km");
  expect(await km()).toBe(50);
});
