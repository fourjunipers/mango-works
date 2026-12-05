/**
 * Phase 3 stage 11: the unit timeline (Gantt) and the month calendar, at
 * 1280 px (drags) and 375 px (read-only). Every drag goes through the
 * order page's own dialog: Change bike (assign_order_units()) and Swap
 * (swap_rental_unit()) for a move, Extend (extend_rental()) and Change dates
 * (change_rental_dates(), with the special-price choice when shorter) for
 * the end. A drop on a taken slot is refused in words and the bar stays.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { expect as baseExpect, test, type Locator, type Page } from "@playwright/test";
import { acquireFileLock } from "./file-lock";
import { demo } from "./helpers";
import {
  addProduct,
  bangkokNow,
  BSR,
  CLICK,
  dayAfter,
  farDay,
  FAZZIO,
  FAZZIO_NOW_LOCK,
  made,
  newCustomer,
  orderIdOf,
  placeOrder,
  releaseMade,
  setWhen,
  signInAs,
  status,
} from "./orders";
import { ownerClient } from "./shop-settings";
import { exactlyOne } from "@mango/db/rows";
import { dateInZone, fromLocalInput } from "../lib/shop-time";

const expect = baseExpect.configure({ timeout: 15_000 });
const isPhone = (name: string) => name === "phone";

test.afterEach(async () => {
  await releaseMade();
});

const who = (prefix: string) => `${prefix} ${Math.random().toString(36).slice(2, 7)}`;

/** Screenshots for the PR (SHOTS_DIR set). */
async function shot(page: Page, name: string, project: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  mkdirSync(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${name}-${project}.png`), fullPage: true });
}

type Booking = { url: string; orderId: string; rentalId: string; number: string };

/**
 * A reserved order through New order: one vehicle on a named bike, with a
 * staff price change when `price` is given. On the order page afterwards.
 */
async function book(
  page: Page,
  o: {
    product: string;
    plate: string;
    from: { date: string; time: string };
    to: { date: string; time: string };
    price?: string;
  },
): Promise<Booking> {
  await page.goto(`/${BSR}/new-order`);
  await newCustomer(page, who("Calendar"));
  await addProduct(page, o.product);
  await setWhen(page, "Pickup", o.from.date, o.from.time);
  await setWhen(page, "Return", o.to.date, o.to.time);
  await page.getByLabel("Vehicle", { exact: true }).selectOption({ label: o.plate });
  if (o.price) {
    await expect(page.getByTestId("new-line-0-amount")).not.toHaveText("–");
    await page.getByTestId("new-line-0-change-price").click();
    await page.getByLabel("New price").fill(o.price);
    await expect(page.getByTestId("new-line-0-amount")).toHaveText(new RegExp(o.price));
  }
  const url = await placeOrder(page, "Reserve");
  await expect(status(page)).toHaveText("Reserved");
  const ids = await page
    .locator("[data-testid^='rental-']")
    .evaluateAll((els) =>
      els
        .map((e) => e.getAttribute("data-testid")!.slice("rental-".length))
        .filter((id) => /^[0-9a-f-]{36}$/.test(id)),
    );
  const number = (await page.getByRole("heading", { level: 1 }).textContent())!.replace(
    /\D/g,
    "",
  );
  return { url, orderId: orderIdOf(url), rentalId: ids[0], number };
}

/**
 * The timeline from `day`. On a desktop it waits until the page is live
 * (it starts read-only and says so until it knows the screen is wide).
 */
async function timelineFrom(page: Page, day: string | null, wide = true) {
  await page.goto(`/${BSR}/calendar?view=timeline${day ? `&from=${day}` : ""}`);
  if (wide)
    await expect(page.getByTestId("gantt-mode")).toContainText("Drag a booking");
}

const bar = (page: Page, rentalId: string) => page.getByTestId(`bar-${rentalId}`);
const row = (page: Page, plate: string) => page.getByTestId(`row-${plate}`);

/** Scrolls so that both elements are on screen (rows can be far apart). */
async function bothInView(page: Page, a: Locator, b: Locator) {
  await expect(a).toBeVisible();
  await expect(b).toBeVisible();
  const [ra, rb] = [await a.boundingBox(), await b.boundingBox()];
  if (!ra || !rb) throw new Error("not on the page");
  const top = Math.min(ra.y, rb.y);
  const bottom = Math.max(ra.y + ra.height, rb.y + rb.height);
  await page.evaluate((y) => window.scrollBy(0, y), (top + bottom) / 2 - 400);
}

/** Presses on `handle`, moves by (dx, dy) in steps, lets go. */
async function dragBy(page: Page, handle: Locator, dx: number, dy: number) {
  await expect(handle).toBeVisible();
  const box = (await handle.boundingBox())!;
  const x = box.x + box.width / 2;
  const y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + dx / 2, y + dy / 2, { steps: 6 });
  await page.mouse.move(x + dx, y + dy, { steps: 6 });
  await page.mouse.up();
}

/** Drags a booking onto another vehicle's row. */
async function dragToRow(page: Page, rentalId: string, plate: string) {
  const b = bar(page, rentalId);
  const target = row(page, plate);
  await bothInView(page, b, target);
  const from = (await b.boundingBox())!;
  const to = (await target.boundingBox())!;
  // By the bar's body, left of its end handle (10 px at the right edge).
  const x = from.x + Math.max(3, (from.width - 10) / 2);
  const y = from.y + from.height / 2;
  const dy = to.y + to.height / 2 - y;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y + dy / 2, { steps: 6 });
  await page.mouse.move(x, y + dy, { steps: 6 });
  await page.mouse.up();
}

/** The width of one day on the timeline, in pixels (two weeks across). */
async function dayPx(page: Page, plate: string) {
  const el = row(page, plate).locator("[data-track]");
  await expect(el).toBeVisible();
  const track = (await el.boundingBox())!;
  return track.width / 14;
}

/** Drags a booking's end by `ms` (positive: later). */
async function dragEnd(page: Page, rentalId: string, plate: string, ms: number) {
  const px = ((await dayPx(page, plate)) * ms) / 86_400_000;
  await page.getByTestId(`bar-end-${rentalId}`).scrollIntoViewIfNeeded();
  await dragBy(page, page.getByTestId(`bar-end-${rentalId}`), px, 0);
}

/** Gives BSR's Honda ADV 160 a day price, as the owner (the demo leaves it unpriced). */
async function priceAdv(perDay: number) {
  const owner = await ownerClient(demo.bsrOwner, BSR);
  const product = await owner.db
    .from("products")
    .select("id")
    .eq("tenant_id", owner.tenantId)
    .eq("name", "Honda ADV 160");
  if (product.error || product.data.length !== 1) throw product.error ?? new Error("Honda ADV 160");
  const priced = await owner.db.rpc("save_product_pricing", {
    p_product_id: product.data[0].id,
    p_settings: { pricing_method: "per_period", price_amount: perDay * 100, price_period: "day" },
  } as never);
  if (priced.error) throw priced.error;
}

test.describe("on a desktop", () => {
  test.beforeEach(({}, info) => {
    test.skip(isPhone(info.project.name), "drags are desktop only; the phone test checks that");
  });

  test("reassign by drag, same price: Change bike before pickup, Back leaves it, confirm moves it", async ({
    page,
  }, info) => {
    test.setTimeout(150_000);
    await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
    const day = farDay();
    const a = await book(page, {
      product: CLICK,
      plate: "DEMO-006",
      from: { date: day, time: "10:00" },
      to: { date: dayAfter(day, 2), time: "10:00" },
    });
    await timelineFrom(page, day);
    await expect(page.getByTestId("gantt-mode")).toContainText("Drag a booking");
    await expect(bar(page, a.rentalId)).toHaveAttribute("data-draggable", "true");
    await expect(row(page, "DEMO-006").getByTestId(`bar-${a.rentalId}`)).toBeVisible();
    await shot(page, "calendar-timeline", info.project.name);

    // Another model before pickup: refused in words, nothing opened.
    await dragToRow(page, a.rentalId, "DEMO-015");
    await expect(page.getByTestId("gantt-refusal")).toHaveText(
      `Not moved (#${a.number}): Before pickup a booking moves only to a vehicle of the same model. To change the model, change the order on its page.`,
    );
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(row(page, "DEMO-006").getByTestId(`bar-${a.rentalId}`)).toBeVisible();

    // The same model: the order page's Change bike, the bike dropped on chosen.
    await dragToRow(page, a.rentalId, "DEMO-007");
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByTestId("change-assign_unit")).toBeVisible();
    await expect(sheet.getByTestId("assign-current")).toContainText("DEMO-006");
    const chosen = sheet.locator("[data-testid^='assign-unit-']", { hasText: "DEMO-007" });
    await expect(chosen.getByRole("radio")).toBeChecked();
    await expect(sheet).toContainText("The same model costs the same: nothing is charged or credited.");
    // Back: nothing changed on screen.
    await sheet.getByRole("button", { name: "Back" }).click();
    await expect(sheet).toBeHidden();
    await expect(row(page, "DEMO-006").getByTestId(`bar-${a.rentalId}`)).toBeVisible();

    await dragToRow(page, a.rentalId, "DEMO-007");
    await sheet.getByTestId("assign-confirm").click();
    await expect(sheet).toBeHidden();
    await expect(row(page, "DEMO-007").getByTestId(`bar-${a.rentalId}`)).toBeVisible();
    await expect(row(page, "DEMO-006").getByTestId(`bar-${a.rentalId}`)).toHaveCount(0);
  });

  test("a drop on a taken slot is refused in words naming the booking in the way, and the bar stays", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
    const day = farDay();
    const a = await book(page, {
      product: CLICK,
      plate: "DEMO-006",
      from: { date: day, time: "10:00" },
      to: { date: dayAfter(day, 2), time: "10:00" },
    });
    const b = await book(page, {
      product: CLICK,
      plate: "DEMO-007",
      from: { date: dayAfter(day, 1), time: "10:00" },
      to: { date: dayAfter(day, 3), time: "10:00" },
    });
    await timelineFrom(page, day);
    await dragToRow(page, a.rentalId, "DEMO-007");
    const refusal = page.getByTestId("gantt-refusal");
    await expect(refusal).toHaveAttribute("data-reason", "taken");
    await expect(refusal).toHaveText(
      new RegExp(
        `^Not moved \\(#${a.number}\\): This vehicle is booked from .+ to .+ \\(order #${b.number}\\)\\.$`,
      ),
    );
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(row(page, "DEMO-006").getByTestId(`bar-${a.rentalId}`)).toBeVisible();

    // The end dragged into the next booking on the same bike: refused too,
    // naming it, and the end stays where it was.
    const c = await book(page, {
      product: CLICK,
      plate: "DEMO-006",
      from: { date: dayAfter(day, 3), time: "10:00" },
      to: { date: dayAfter(day, 4), time: "10:00" },
    });
    await timelineFrom(page, day);
    const end = await bar(page, a.rentalId).getAttribute("data-ends");
    await dragEnd(page, a.rentalId, "DEMO-006", 1.5 * 86_400_000);
    await expect(refusal).toHaveText(
      new RegExp(
        `^Not moved \\(#${a.number}\\): This vehicle is booked from .+ to .+ \\(order #${c.number}\\)\\.$`,
      ),
    );
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(bar(page, a.rentalId)).toHaveAttribute("data-ends", end!);
  });

  test("extend by drag before pickup: Change dates re-prices, a special price carries onto the longer rental", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await signInAs(page, demo.bsrOwner, `/${BSR}/new-order`);
    const day = farDay();
    // Two days of Click at ฿350 = ฿700, changed to ฿500 (28.57% off).
    const a = await book(page, {
      product: CLICK,
      plate: "DEMO-008",
      from: { date: day, time: "10:00" },
      to: { date: dayAfter(day, 2), time: "10:00" },
      price: "500",
    });
    await timelineFrom(page, day);
    const before = await bar(page, a.rentalId).getAttribute("data-ends");
    // One release on the end handle asks for the order once: the handle's
    // pointer-up must not reach the bar's too (orderForChange(slug, id)).
    const orderId = orderIdOf(a.url);
    let asked = 0;
    page.on("request", (r) => {
      if (r.method() === "POST" && r.headers()["next-action"] && r.postData() === JSON.stringify([BSR, orderId]))
        asked++;
    });

    await dragEnd(page, a.rentalId, "DEMO-008", 86_400_000);
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByTestId("change-change_dates")).toBeVisible();
    await page.waitForTimeout(1_000);
    expect(asked).toBe(1);
    // Longer: no special-price question, the same % carried: 3 × 350 × 5/7 = 750.
    const preview = sheet.getByTestId("dates-preview");
    await expect(preview).toContainText("500.00");
    await expect(preview).toContainText("750.00");
    await expect(sheet.getByTestId("special-price")).toHaveCount(0);
    // Back first: the booking is as it was.
    await sheet.getByRole("button", { name: "Back" }).click();
    await expect(sheet).toBeHidden();
    await expect(bar(page, a.rentalId)).toHaveAttribute("data-ends", before!);

    await dragEnd(page, a.rentalId, "DEMO-008", 86_400_000);
    await expect(sheet.getByTestId("dates-preview")).toContainText("750.00");
    await sheet.getByTestId("dates-confirm").click();
    await expect(sheet).toBeHidden();
    await expect(bar(page, a.rentalId)).not.toHaveAttribute("data-ends", before!);
    expect(
      Date.parse((await bar(page, a.rentalId).getAttribute("data-ends"))!) - Date.parse(before!),
    ).toBe(86_400_000);
    // The order page gives the same number.
    await page.goto(a.url);
    await expect(page.locator(`[data-testid='rental-${a.rentalId}']`)).toContainText("750.00");
  });

  test("shorten by drag before pickup: the special-price dialog offers its three choices, recalculate first", async ({
    page,
  }) => {
    test.setTimeout(150_000);
    await signInAs(page, demo.bsrOwner, `/${BSR}/new-order`);
    const day = farDay();
    const a = await book(page, {
      product: CLICK,
      plate: "DEMO-006",
      from: { date: day, time: "10:00" },
      to: { date: dayAfter(day, 3), time: "10:00" },
      price: "600",
    });
    await timelineFrom(page, day);
    const before = await bar(page, a.rentalId).getAttribute("data-ends");
    await dragEnd(page, a.rentalId, "DEMO-006", -86_400_000);
    const sheet = page.getByRole("dialog");
    await expect(sheet.getByTestId("change-change_dates")).toBeVisible();
    const special = sheet.getByTestId("special-price");
    await expect(special).toContainText("This rental has a special price");
    const choices = special.getByRole("radio");
    await expect(choices).toHaveCount(3);
    await expect(
      special.getByRole("radio", { name: "Recalculate at the standard price for the days used" }),
    ).toBeChecked();
    await expect(
      special.getByRole("radio", { name: "Keep the special price (the same % off) for the days used" }),
    ).not.toBeChecked();
    await expect(special.getByRole("radio", { name: "Set a new price" })).not.toBeChecked();
    // Recalculated: two days at the standard ฿350.
    await expect(sheet.getByTestId("dates-preview")).toContainText("700.00");
    // Cancel: unchanged.
    await sheet.getByRole("button", { name: "Back" }).click();
    await expect(sheet).toBeHidden();
    await expect(bar(page, a.rentalId)).toHaveAttribute("data-ends", before!);
  });

  test("an out rental: extend by drag with its price, then reassign by drag to another model (a swap at a different price)", async ({
    page,
  }) => {
    test.setTimeout(4 * 60_000);
    // BSR's one Fazzio, from now: under the lock orders.spec.ts takes too.
    const release = await acquireFileLock(join(tmpdir(), FAZZIO_NOW_LOCK));
    try {
      await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
      const a = await book(page, {
        product: FAZZIO,
        plate: "DEMO-015",
        // Picked up now (as orders.spec.ts's pickups): from the current
        // half hour, back two hours later.
        from: bangkokNow(30),
        to: bangkokNow(30, 120),
      });
      await page.getByTestId("main-action").click();
      const deposit = page.getByRole("dialog").getByRole("checkbox", { name: /Take the deposit now/ });
      if (await deposit.isVisible()) await deposit.uncheck();
      await page.getByRole("dialog").getByRole("button", { name: "Pick up" }).click();
      await expect(status(page)).toHaveText("Picked up");

      await timelineFrom(page, null);
      await expect(bar(page, a.rentalId)).toHaveAttribute("data-state", "out");
      const before = (await bar(page, a.rentalId).getAttribute("data-ends"))!;

      // Out and shorter: refused in words (a return, on the order page).
      await dragEnd(page, a.rentalId, "DEMO-015", -3 * 3_600_000);
      await expect(page.getByTestId("gantt-refusal")).toHaveAttribute("data-reason", "out_shorter");
      await expect(page.getByRole("dialog")).toHaveCount(0);

      // Out and a day later: the order page's Extend, priced before saving
      // (a few hours more inside the same rental day would add nothing).
      const sheet = page.getByRole("dialog");
      await dragEnd(page, a.rentalId, "DEMO-015", 24 * 3_600_000);
      await expect(sheet.getByTestId("change-extend")).toBeVisible();
      await expect(sheet.getByTestId("extend-preview")).toContainText(/Extension\D*[1-9][\d,]*\.\d\d/);
      await sheet.getByTestId("extend-confirm").click();
      await expect(sheet).toBeHidden();
      await expect(bar(page, a.rentalId)).not.toHaveAttribute("data-ends", before);
      const end = Date.parse((await bar(page, a.rentalId).getAttribute("data-ends"))!);
      expect(end).toBeGreaterThan(Date.parse(before));
      await shot(page, "calendar-timeline-today", "desktop");

      // An ADV free from now to past the new end: a swap to another model,
      // with a charged day left, so re-priced (a swap inside the last
      // charged day is "same price": nothing left to charge). Not a Click:
      // orders.spec.ts books every Click from now. The demo gives the ADV no
      // price; it gets one here (no other test books it).
      await priceAdv(400);
      const now = Date.now();
      let free: string | null = null;
      for (const plate of ["DEMO-005", "DEMO-004"]) {
        const spans = await row(page, plate)
          .locator("[data-starts]")
          .evaluateAll((els) =>
            els.map((e) => [Date.parse(e.getAttribute("data-starts")!), Date.parse(e.getAttribute("data-ends")!)]),
          );
        if (spans.every(([s, e]) => e <= now || s >= end + 3 * 3_600_000)) {
          free = plate;
          break;
        }
      }
      // Never skipped: no other test books an ADV, so a busy one is a fault.
      expect(free, "an ADV free from now to past the new end, to swap to").not.toBeNull();
      await dragToRow(page, a.rentalId, free!);
      await expect(sheet.getByTestId("change-swap")).toBeVisible();
      // The bike dropped on is the one chosen.
      await expect(sheet.getByRole("radio", { checked: true })).toHaveCount(1);
      await expect(sheet.getByRole("radio", { name: new RegExp(free!) })).toBeChecked();
      await expect(sheet.getByTestId("swap-preview")).toBeVisible();
      // Fazzio ฿250 a day to ADV ฿400: re-priced, not "same price".
      await expect(sheet.getByTestId("swap-same-price")).toHaveCount(0);
      // Back first: still on the Fazzio.
      await sheet.getByRole("button", { name: "Back" }).click();
      await expect(sheet).toBeHidden();
      await expect(row(page, "DEMO-015").getByTestId(`bar-${a.rentalId}`)).toBeVisible();

      await dragToRow(page, a.rentalId, free!);
      await expect(sheet.getByTestId("swap-preview")).toBeVisible();
      await sheet.getByTestId("swap-confirm").click();
      await expect(sheet).toBeHidden();
      await expect(row(page, free!).getByTestId(`bar-${a.rentalId}`)).toBeVisible();
      // For the CI log: the swap ran (it is never skipped).
      console.log(`calendar out-rental: swapped rental ${a.rentalId} onto ${free}`);
    } finally {
      await releaseMade();
      release();
    }
  });
});

test("on a phone both views only read: no handles, no dragging; a tap opens the order", async ({
  page,
}, info) => {
  test.skip(!isPhone(info.project.name), "the phone width");
  test.setTimeout(150_000);
  await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
  const day = farDay();
  const a = await book(page, {
    product: CLICK,
    plate: "DEMO-007",
    from: { date: day, time: "10:00" },
    to: { date: dayAfter(day, 2), time: "10:00" },
  });
  await timelineFrom(page, day, false);
  await expect(page.getByTestId("gantt-mode")).toContainText(
    "On a phone the calendar only shows bookings",
  );
  await expect(bar(page, a.rentalId)).toHaveAttribute("data-draggable", "false");
  await expect(page.locator("[data-draggable='true']")).toHaveCount(0);
  await expect(page.locator("[data-testid^='bar-end-']")).toHaveCount(0);
  await shot(page, "calendar-timeline", info.project.name);

  // A drag does nothing: no dialog, no refusal, the bar where it was.
  await bar(page, a.rentalId).scrollIntoViewIfNeeded();
  const box = (await bar(page, a.rentalId).boundingBox())!;
  await page.mouse.move(box.x + 5, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 5, box.y + box.height / 2 + 60, { steps: 6 });
  await page.mouse.up();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByTestId("gantt-refusal")).toHaveCount(0);

  // The month: a list of days on a phone, the pickup and the return in words.
  await page.goto(`/${BSR}/calendar?view=month&month=${day.slice(0, 7)}`);
  await expect(page.getByTestId("month-list")).toBeVisible();
  await expect(page.getByTestId("month-grid")).toBeHidden();
  const pickupDay = page.getByTestId(`list-day-${day}`);
  await expect(pickupDay).toContainText(`Pickup 10:00 #${a.number}`);
  await shot(page, "calendar-month", info.project.name);

  // A tap opens the order.
  await timelineFrom(page, day, false);
  await bar(page, a.rentalId).tap();
  await expect(page).toHaveURL(new RegExp(`/${BSR}/orders/${a.orderId}$`));
  made.push(a.orderId);
});

test("the month calendar on a desktop: pickups and returns per day", async ({ page }, info) => {
  test.skip(isPhone(info.project.name), "the phone test covers its day list");
  test.setTimeout(150_000);
  await signInAs(page, demo.bsrStaff, `/${BSR}/new-order`);
  const day = farDay();
  const a = await book(page, {
    product: CLICK,
    plate: "DEMO-008",
    from: { date: day, time: "10:00" },
    to: { date: dayAfter(day, 1), time: "12:00" },
  });
  await page.goto(`/${BSR}/calendar?view=month&month=${day.slice(0, 7)}`);
  await expect(page.getByTestId("month-grid")).toBeVisible();
  await expect(page.getByTestId(`day-${day}`)).toContainText(`Pickup 10:00 #${a.number}`);
  const back = dayAfter(day, 1);
  if (back.slice(0, 7) === day.slice(0, 7))
    await expect(page.getByTestId(`day-${back}`)).toContainText(`Return 12:00 #${a.number}`);
  await shot(page, "calendar-month", info.project.name);
});

/**
 * A rental still out and overdue since before the window (follow-up to
 * stage 11, migration 20261210000100): due back yesterday, it is on today's
 * default view, drawn from the window's start to the "now" line, at both
 * widths. Its block ended before the window, so before that migration
 * timeline() did not return it. The test makes its own vehicle and order as
 * BSR's owner through the API (a booking in the past can't be made on New
 * order), one per width so the two never meet, and removes what it can.
 *
 * Its vehicle's row comes and goes on everyone's timeline, so it must not
 * move another test's drag. The real protection is the Fazzio lock: the
 * out-rental test above holds it while it drags the Fazzio near the foot of
 * the timeline, so the two never run at once. The name only helps: rows go
 * by the product's sort_position (none first, nulls last), then its name;
 * a new product has no sort_position, so "Zz …" puts its row after the
 * seed's models (which have none either) but not after any product someone
 * gave a position.
 */
test("a rental due back yesterday and still out is on today's view, drawn from the window's start to now", async ({
  page,
}, info) => {
  test.setTimeout(4 * 60_000);
  const release = await acquireFileLock(join(tmpdir(), FAZZIO_NOW_LOCK));
  try {
    await overdueOnToday(page, isPhone(info.project.name), info.project.name);
  } finally {
    release();
  }
});

async function overdueOnToday(page: Page, phone: boolean, project: string) {
  const id = `${Date.now().toString(36)}${Math.floor(Math.random() * 1e3)}`;
  const { db, tenantId } = await ownerClient(demo.bsrOwner, BSR);
  // The shop's time zone is its default place's (lib/session.ts).
  const place = await exactlyOne(
    db.from("locations").select("id, timezone").eq("tenant_id", tenantId).eq("is_default", true),
  );
  if (place.error) throw place.error;
  const product = await exactlyOne(
    db
      .from("products")
      .insert({ tenant_id: tenantId, name: `Zz overdue ${id}`, vehicle_type: "motorbike" })
      .select("id"),
  );
  if (product.error) throw product.error;
  const plate = `OD-${id}`.toUpperCase();
  const unit = await exactlyOne(
    db
      .from("units")
      .insert({
        tenant_id: tenantId,
        product_id: product.data.id,
        location_id: place.data.id,
        plate,
      })
      .select("id"),
  );
  if (unit.error) throw unit.error;

  // Today's view starts at midnight in the shop's zone; the rental was due
  // back six hours before that, two days long.
  const zone = place.data.timezone as string;
  const today = dateInZone(new Date(), zone);
  const pad = (n: number) => String(n).padStart(2, "0");
  const viewStart = fromLocalInput(
    `${today.year}-${pad(today.month)}-${pad(today.day)}T00:00`,
    zone,
  )!.getTime();
  const endsAt = new Date(viewStart - 6 * 3_600_000);
  const startsAt = new Date(endsAt.getTime() - 48 * 3_600_000);

  let orderId: string | null = null;
  let rentalId: string | null = null;
  let pickedUp = false;
  let passed = false;
  try {
    // A pickup needs a customer.
    const saved = await db.rpc("save_customer", {
      p_tenant_id: tenantId,
      p_customer: { full_name: who("Overdue") },
    } as never);
    expect(saved.error).toBeNull();
    const customerId = (saved.data as unknown as { ok: boolean; id: string }).id;
    const booked = await db.rpc("create_order", {
      p_tenant_id: tenantId,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "reserve",
        customer_id: customerId,
        lines: [
          {
            product_id: product.data.id,
            location_id: place.data.id,
            starts_at: startsAt.toISOString(),
            ends_at: endsAt.toISOString(),
            quantity: 1,
            unit_ids: [unit.data.id],
          },
        ],
      },
    } as never);
    expect(booked.error).toBeNull();
    const created = booked.data as unknown as {
      ok: boolean;
      order_id: string;
      lines: { rental_id: string }[];
    };
    expect(created, JSON.stringify(created)).toMatchObject({ ok: true });
    orderId = created.order_id;
    rentalId = created.lines[0].rental_id;
    const out = await db.rpc("pick_up", {
      p_tenant_id: tenantId,
      p_order_id: orderId,
      p_request: null,
    } as never);
    expect(out.error).toBeNull();
    expect(out.data, JSON.stringify(out.data)).toMatchObject({ ok: true });
    pickedUp = true;

    await signInAs(page, demo.bsrStaff, `/${BSR}/calendar?view=timeline`);
    await timelineFrom(page, null, !phone);
    const b = bar(page, rentalId);
    await expect(b).toBeVisible();
    await b.scrollIntoViewIfNeeded();
    await expect(b).toHaveAttribute("data-state", "out");
    // Its booked end stays what the bar says (yesterday); only the drawing runs on.
    expect(Date.parse((await b.getAttribute("data-ends"))!)).toBe(endsAt.getTime());
    await expect(b).toHaveAttribute("aria-label", /overdue/);
    await expect(row(page, plate).getByTestId(`bar-${rentalId}`)).toBeVisible();

    // From the window's start (it began before) to the "now" line.
    const drawn = await b.evaluate((el) => {
      const track = el.closest("[data-track]")!;
      const now = track.querySelector("[data-testid='gantt-now-line']")!;
      const r = el.getBoundingClientRect();
      return {
        left: r.left - track.getBoundingClientRect().left,
        right: r.right,
        width: r.width,
        now: now.getBoundingClientRect().left,
      };
    });
    expect(drawn.left).toBeLessThanOrEqual(1);
    // The bar is at least 1.75 rem wide: just after midnight it may run past now.
    if (drawn.width > 29) expect(Math.abs(drawn.right - drawn.now)).toBeLessThanOrEqual(3);
    else expect(drawn.right).toBeGreaterThanOrEqual(drawn.now - 3);
    await shot(page, "calendar-timeline-overdue", project);
    passed = true;
  } finally {
    // Back to reserved, then cancelled: nothing out or held is left behind.
    const left: string[] = [];
    const call = async (fn: string, args: Record<string, unknown>) => {
      const { data, error } = await db.rpc(fn as never, args as never);
      const ok = (data as unknown as { ok?: boolean } | null)?.ok;
      if (error || !ok) left.push(`${fn}: ${error?.message ?? JSON.stringify(data)}`);
    };
    if (orderId && pickedUp)
      await call("revert_pickup", { p_tenant_id: tenantId, p_order_id: orderId, p_rental_ids: null });
    if (orderId) await call("cancel_order", { p_tenant_id: tenantId, p_order_id: orderId });
    // A cancelled booking keeps its block, so the vehicle can't be deleted:
    // retired instead (the timeline leaves retired vehicles out).
    const gone = await db.from("units").delete().eq("id", unit.data.id);
    if (gone.error) {
      const retired = await db.from("units").update({ status: "retired" }).eq("id", unit.data.id);
      if (retired.error) left.push(`retire the vehicle: ${retired.error.message}`);
    }
    // A product that was ever booked can't be deleted: retired instead.
    await db
      .from("products")
      .update({ retired_at: new Date().toISOString() })
      .eq("id", product.data.id);
    // A clean-up that did not happen fails the test: a vehicle left out or
    // booked would be in every later test's way. After an earlier failure
    // that failure is the one reported, with what was left beside it.
    if (passed) expect(left, `calendar overdue: left behind: ${left.join("; ")}`).toEqual([]);
    else if (left.length > 0) console.error(`calendar overdue: left behind: ${left.join("; ")}`);
  }
}
