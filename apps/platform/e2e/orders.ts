import { leavePayment } from "./take-money";
import { expect, test, type BrowserContext, type Page } from "@playwright/test";
import { signIn } from "./helpers";
import { serviceDb } from "./shop-settings";

/**
 * Helpers for the stage 9 order screens' browser tests (New order and the
 * order page). Orders are made through the screens; the set-ups no screen
 * or function offers a member (a hold run out, a provider's deposit rows,
 * giving test orders back) use the service key, which local runs and CI have. Tests that need it are
 * skipped against a deploy preview.
 */

export const BSR = "bsr";
/**
 * Priced demo products (scripts/seed.mts). Which spec may book them is in
 * fleet-claims.ts (orders.spec.ts, on far days); a test that books "from
 * now" uses a vehicle of its own (own-fleet.ts).
 */
export const CLICK = "Honda Click 160";
export const FAZZIO = "Yamaha Fazzio";
export const HELMET = "Demo helmet";

export function service() {
  const db = serviceDb();
  test.skip(!db, "needs the service key (local or CI)");
  return db!;
}

export async function bsrId(
  db: NonNullable<ReturnType<typeof serviceDb>>,
): Promise<string> {
  const { data, error } = await db.from("tenants").select("id").eq("slug", BSR);
  if (error || data.length !== 1) throw new Error("no BSR shop");
  return data[0].id;
}

/**
 * A day far enough ahead that no other test or earlier run books it: a
 * random day 3 to 9 years out, so parallel workers and re-runs on the same
 * database don't meet. Returned as a local date "YYYY-MM-DD".
 */
export function farDay(): string {
  const days = 1100 + Math.floor(Math.random() * 2200);
  return new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
}

/** The next day after a "YYYY-MM-DD". */
export const dayAfter = (day: string, n = 1) =>
  new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000)
    .toISOString()
    .slice(0, 10);

/**
 * The current time on the shop's (Bangkok's) clock, floored to the step:
 * "HH:mm". The order tests use 30 minutes, a time every picker lists while
 * the time-step test has the shop on 15 or 30.
 */
export function bangkokNow(
  stepMinutes = 15,
  plusMinutes = 0,
): { date: string; time: string } {
  const local = new Date(Date.now() + (7 * 60 + plusMinutes) * 60_000);
  const minutes = local.getUTCHours() * 60 + local.getUTCMinutes();
  const floored = Math.floor(minutes / stepMinutes) * stepMinutes;
  return {
    date: local.toISOString().slice(0, 10),
    time: `${String(Math.floor(floored / 60)).padStart(2, "0")}:${String(floored % 60).padStart(2, "0")}`,
  };
}

/** Sets a line's pickup or return on New order (or a dialog) by its picker. */
export async function setWhen(
  page: Page,
  label: string,
  date: string,
  time: string,
  nth = 0,
  words = { date: "Date", time: "Time" },
) {
  await page.getByLabel(`${label}: ${words.date}`).nth(nth).fill(date);
  await page.getByLabel(`${label}: ${words.time}`).nth(nth).selectOption(time);
}

/** The free bike with this plate in the open list of bikes: the button that takes it. */
export const freeBike = (page: Page, plate: string) =>
  page
    .getByRole("dialog")
    .getByTestId("bike-row")
    .filter({ has: page.getByText(plate, { exact: true }) })
    .getByRole("button");

/** Chooses the bike of New order's (first) vehicle line by its plate, from the list. */
export async function chooseBike(page: Page, plate: string) {
  const choice = page.getByTestId("choose-bike").first();
  await choice.click();
  await freeBike(page, plate).click();
  await expect(page.getByRole("dialog")).toBeHidden();
  await expect(choice).toHaveText(plate);
}

/** Adds a product on New order through "Search to add products". */
export async function addProduct(page: Page, name: string) {
  await page.getByLabel("Search to add products").fill(name);
  await page
    .getByRole("list", { name: "Products to add" })
    .getByRole("button", { name: new RegExp(name) })
    .click();
}

/**
 * Adds a new customer on New order. The phone is the same each time, so once
 * it is saved, Save shows the choices first: this one is added as new.
 */
export async function newCustomer(page: Page, name: string) {
  await page.getByRole("button", { name: "Add a new customer" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Phone", { exact: true }).fill("+66 81 234 5678");
  await page.getByRole("button", { name: "Save customer" }).click();
  const saved = page.getByTestId("new-customer");
  // Enabled: while a save is on its way the choices can't be pressed.
  const addNew = page.getByRole("button", { name: "Add as a new customer", disabled: false });
  await expect(saved.or(addNew)).toBeVisible({ timeout: 15_000 });
  if (await addNew.isVisible()) await addNew.click();
  await expect(saved).toHaveText(name, {
    timeout: 15_000,
  });
}

const ORDER_PAGE = /\/bsr\/orders\/[0-9a-f-]{36}$/;

/**
 * New order's totals block (every figure it shows) once the price for the
 * draft as it stands has arrived: no longer busy (issue 153, D5) and the
 * button on.
 */
async function settledFigures(page: Page, save: ReturnType<Page["getByRole"]>) {
  const totals = page.getByTestId("new-totals");
  await expect(totals).toHaveAttribute("aria-busy", "false", {
    timeout: 20_000,
  });
  await expect(save).toBeEnabled();
  return totals.innerText();
}

/** After a Save: the order page, or New order refusing total_changed. */
async function savedOrRefused(page: Page): Promise<"order" | "total_changed"> {
  const refused = page.locator('[data-testid="refusal"][data-reason="total_changed"]');
  let outcome: "order" | "total_changed" | null = null;
  await expect
    .poll(
      async () =>
        (outcome = ORDER_PAGE.test(page.url())
          ? "order"
          : (await refused.count()) > 0
            ? "total_changed"
            : null),
      { timeout: 15_000, message: "New order neither opened the order nor refused total_changed" },
    )
    .not.toBeNull();
  return outcome!;
}

/**
 * Waits for New order's server price, then sends it. Returns the order page's URL.
 *
 * Other tests change BSR's shop-wide settings (the deposit, in orders.spec.ts)
 * while this runs, so the price can move between the one shown and the Save,
 * which bookAsStaff() then refuses total_changed, as it should (PR 244). The
 * form prices again; if the new figures differ, this presses once more, as
 * staff would, and records it ("total_changed-retry"). If they are the same,
 * an honest Save was refused: the test fails. Never more than one extra press.
 */
export async function placeOrder(
  page: Page,
  button: "Reserve" | "Save as draft" | RegExp,
) {
  const save = page.getByRole("button", { name: button });
  const before = await settledFigures(page, save);
  await save.click();
  if ((await savedOrRefused(page)) === "total_changed") {
    // The refusal starts a new round: wait for its price to arrive.
    const after = await settledFigures(page, save);
    const figures = `before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`;
    expect(
      after,
      `an honest Save was refused total_changed: the figures shown did not change (${figures})`,
    ).not.toEqual(before);
    test.info().annotations.push({ type: "total_changed-retry", description: figures });
    await save.click();
  }
  await expect(page).toHaveURL(ORDER_PAGE, { timeout: 15_000 });
  // A pickup within the hour: the payment window opened by itself.
  await leavePayment(page);
  made.push(orderIdOf(page.url()));
  return page.url();
}

export const orderIdOf = (url: string) => url.split("/").at(-1)!;

/**
 * Runs a hand-over of a booking whose booked time is over, for tests about
 * late returns: the database hands no such rental over. The rentals' ends go
 * an hour ahead for as long as `run` takes and come back as they were; a page
 * that is open is loaded again by the caller.
 */
export async function withEndAhead(orderId: string, run: () => Promise<void>) {
  const db = service();
  const { data, error } = await db.from("rentals").select("id, ends_at").eq("order_id", orderId);
  if (error) throw error;
  const over = data.filter((r) => Date.parse(r.ends_at as string) <= Date.now() + 60_000);
  const put = async (id: string, endsAt: string) => {
    const done = await db.from("rentals").update({ ends_at: endsAt }).eq("id", id);
    if (done.error) throw done.error;
  };
  for (const r of over) await put(r.id as string, new Date(Date.now() + 3_600_000).toISOString());
  try {
    await run();
  } finally {
    for (const r of over) await put(r.id as string, r.ends_at as string);
  }
}

/** The order's status badge. */
export const status = (page: Page) => page.getByTestId("order-status");

/** Orders this worker's current test made (placeOrder), released after it. */
export const made: string[] = [];

/**
 * After a test: every order it made gives its bikes back, through the
 * order functions as the server (a rental out is returned now, anything
 * else is cancelled), so a later test or run finds them free. Needs the
 * service key; against a deploy preview nothing is released.
 *
 * It reads `reservations` itself: `rentals` with `reservations(...)`
 * embedded is ambiguous to the API (two relationships), which left this
 * releasing nothing without a word (re-check of PR 106). It fails the test
 * loudly when an order it was asked to release still holds a bike.
 */
export async function releaseMade() {
  const db = serviceDb();
  const ids = made.splice(0);
  if (!db || ids.length === 0) return;
  const tenant = await bsrId(db);
  const live = async (orderId: string) => {
    const { data, error } = await db
      .from("reservations")
      .select("rental_id, state")
      .eq("tenant_id", tenant)
      .eq("booking_id", orderId)
      .in("state", ["held", "reserved", "out"]);
    if (error) throw new Error(`releaseMade(): ${error.message}`);
    return data ?? [];
  };
  const problems: string[] = [];
  for (const orderId of ids) {
    const before = await live(orderId);
    // Returned, cancelled or a draft: nothing held.
    if (before.length === 0) continue;
    const out = new Set(before.filter((r) => r.state === "out").map((r) => r.rental_id));
    if (out.size > 0) {
      const { data: rentals, error } = await db
        .from("rentals")
        .select("id, parent_rental_id, picked_up_at")
        .eq("order_id", orderId)
        .in("id", [...out]);
      if (error) throw new Error(`releaseMade(): ${error.message}`);
      // An extra goes back with its vehicle.
      const firsts = (rentals ?? []).filter(
        (r) => r.parent_rental_id === null || !out.has(r.parent_rental_id),
      );
      for (const r of firsts) {
        const call = (request: Record<string, unknown> | null) =>
          db.rpc("return_rental", {
            p_tenant_id: tenant,
            p_order_id: orderId,
            p_rental_id: r.id,
            p_request: request as never,
          });
        let back = await call(null);
        // Late: the server can't waive, so a clean-up returns it with
        // nothing to pay. The database takes the app's word for that 0
        // (plan §14, until the Neon move): test clean-up only.
        if ((back.data as { reason?: string } | null)?.reason === "late_charge_needed") {
          const at = Math.max(
            Date.now() - 30_000,
            r.picked_up_at ? Date.parse(r.picked_up_at) + 1 : 0,
          );
          back = await call({ returned_at: new Date(at).toISOString(), no_late_charge: true });
        }
        if (back.error || !(back.data as { ok?: boolean } | null)?.ok)
          problems.push(`return ${orderId}: ${JSON.stringify(back.error ?? back.data)}`);
      }
    } else {
      const cancelled = await db.rpc("cancel_order", {
        p_tenant_id: tenant,
        p_order_id: orderId,
        p_cancelled_by: "shop",
        p_cancel_reason: "shop_request",
      });
      if (cancelled.error || !(cancelled.data as { ok?: boolean } | null)?.ok)
        problems.push(`cancel ${orderId}: ${JSON.stringify(cancelled.error ?? cancelled.data)}`);
    }
    const left = await live(orderId);
    if (left.length > 0)
      problems.push(`${orderId} still holds ${left.map((r) => r.state).join(", ")}`);
  }
  if (problems.length > 0)
    throw new Error(`releaseMade() could not release: ${problems.join("; ")}`);
}

const sessions = new Map<
  string,
  Awaited<ReturnType<BrowserContext["cookies"]>>
>();

/**
 * Signs in once per role in this worker and reuses the session's cookies
 * after that: the local auth server allows 30 sign-ins in five minutes from
 * one address, and these tests would otherwise use them up.
 */
export async function signInAs(page: Page, email: string, next: string) {
  const cookies = sessions.get(email);
  if (cookies) {
    await page.context().addCookies(cookies);
    await page.goto(next);
    if (!/\/login/.test(page.url())) return;
  }
  await signIn(page, email, next);
  sessions.set(email, await page.context().cookies());
}
