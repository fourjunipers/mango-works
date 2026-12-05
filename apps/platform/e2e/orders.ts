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
/** Priced demo products (scripts/seed.mts). */
export const CLICK = "Honda Click 160";
export const FAZZIO = "Yamaha Fazzio";
export const HELMET = "Demo helmet";

/**
 * BSR has one Fazzio (DEMO-015). Tests that book it from now (not on a far
 * day) take this lock file (in the system's temp folder) so they never meet.
 */
export const FAZZIO_NOW_LOCK = "mango-e2e-bsr-fazzio-now.lock";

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

/** Adds a product on New order through "Search to add products". */
export async function addProduct(page: Page, name: string) {
  await page.getByLabel("Search to add products").fill(name);
  await page
    .getByRole("list", { name: "Products to add" })
    .getByRole("button", { name: new RegExp(name) })
    .click();
}

/** Adds a new customer on New order. */
export async function newCustomer(page: Page, name: string) {
  await page.getByRole("button", { name: "Add a new customer" }).click();
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByLabel("Phone", { exact: true }).fill("+66 81 234 5678");
  await page.getByRole("button", { name: "Save customer" }).click();
  await expect(page.getByTestId("new-customer")).toHaveText(name, {
    timeout: 15_000,
  });
}

/** Waits for New order's server price, then sends it. Returns the order page's URL. */
export async function placeOrder(
  page: Page,
  button: "Reserve" | "Save as draft" | RegExp,
) {
  await expect(page.getByTestId("new-total")).toBeVisible({ timeout: 20_000 });
  await page.getByRole("button", { name: button }).click();
  await expect(page).toHaveURL(/\/bsr\/orders\/[0-9a-f-]{36}$/, {
    timeout: 15_000,
  });
  made.push(orderIdOf(page.url()));
  return page.url();
}

export const orderIdOf = (url: string) => url.split("/").at(-1)!;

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
