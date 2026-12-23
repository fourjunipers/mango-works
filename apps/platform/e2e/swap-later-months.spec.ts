/**
 * Issue 301 (Mark, 17 Dec 2026, Q2 and Q4), in the browser: the Swap dialog
 * on a long rental shows what the later months add, signed, and a bold
 * Total (the swap charge plus the later months), and Confirm saves exactly
 * that. Before, a swap to a bike of the same list price with a season over
 * month 2 showed "Swap charge ฿0" and a sentence with no figure.
 *
 * Vehicles of the test's own (own-fleet.ts), booked from now; a season on
 * the new vehicle alone, deleted at the end; no shop-wide setting is
 * changed. Database reads use the service key, so this is skipped against a
 * deploy preview. It waits on figures, never on the preview's time.
 */
import { expect as baseExpect, test } from "@playwright/test";
import { demo } from "./helpers";
import { ownVehicle, retireOwned, type OwnVehicle } from "./own-fleet";
import { bangkokNow, dayAfter, releaseMade, service, signInAs, BSR } from "./orders";
import { ownerClient } from "./shop-settings";
import { outFromNow, recorded, rentalAction } from "./clock-confirm";
import { typeReadings } from "./handover";

const expect = baseExpect.configure({ timeout: 15_000 });

let season: { id: string; tenantId: string } | null = null;
/** The test's vehicles and order, for the teardown's read when retireOwned() fails. */
let seen: { to: OwnVehicle; from?: OwnVehicle; orderId?: string } | null = null;

/**
 * PR 304's review: when retireOwned() fails, what holds the swapped-to
 * vehicle's units: every block, its reservation (state, ends_at,
 * block_period), the buffers in force (the vehicles' own, else the
 * shop's), and the rental's return. Read only, with the service client.
 * The database's now() can't be read without a function of its own; the
 * runner's clock is given instead (the local stack runs on the same host),
 * and returned_at is the database's clock at the return.
 */
async function blocksOf(v: NonNullable<typeof seen>): Promise<string> {
  const db = service();
  const at = new Date().toISOString();
  const blocks = await db
    .from("unit_blocks")
    .select("id, unit_id, kind, period, reservation_id")
    .in("unit_id", v.to.unitIds);
  if (blocks.error) return `blocks: ${blocks.error.message}`;
  const resIds = [...new Set(blocks.data.map((b) => b.reservation_id).filter((x): x is string => !!x))];
  const res = resIds.length
    ? await db.from("reservations").select("id, booking_id, state, starts_at, ends_at, block_period, swapped_at").in("id", resIds)
    : { data: [], error: null };
  const products = await db
    .from("products")
    .select("id, name, buffer_before_minutes, buffer_after_minutes")
    .in("id", [v.to.productId, ...(v.from ? [v.from.productId] : [])]);
  const shop = await db.from("tenants").select("buffer_before_minutes, buffer_after_minutes").eq("slug", BSR);
  const rentals = v.orderId
    ? await db.from("rentals").select("id, picked_up_at, returned_at, ends_at").eq("order_id", v.orderId)
    : { data: [], error: null };
  return JSON.stringify({
    runnerNow: at,
    blocks: blocks.data,
    reservations: res.error ? res.error.message : res.data,
    products: products.error ? products.error.message : products.data,
    shopBuffers: shop.error ? shop.error.message : shop.data,
    rentals: rentals.error ? rentals.error.message : rentals.data,
  });
}

/** A block's end (a tstzrange's upper bound as PostgREST sends it), or null when it has none. */
function blockEnd(period: unknown): number | null {
  const upper = /,\s*"?([^")\]]*)"?[)\]]$/.exec(String(period ?? ""))?.[1]?.trim();
  if (!upper) return null;
  const at = Date.parse(upper.replace(" ", "T").replace(/([+-]\d\d)$/, "$1:00"));
  return Number.isNaN(at) ? null : at;
}

/** A block ending more than this far ahead is a real problem: retireOwned() fails and says what holds it. */
const SHORT_BLOCK_MS = 10_000;

/**
 * Issue 305 (run 50096221120): a return within a second of the swap's
 * recorded start (the swap clamped to the pickup + 1 ms) leaves the
 * swapped-to bike a block of one second, return_rental()'s minimum
 * (greatest(the return + buffer, the block's start + 1 second)), and a
 * retire before it ends is refused unit_has_future_blocks. So when the
 * latest end of any block on the test's vehicles' units is ahead by no more
 * than SHORT_BLOCK_MS, wait until a second past it. Read only, with the
 * service client.
 */
async function waitOutShortBlocks(v: NonNullable<typeof seen>): Promise<void> {
  const unitIds = [...v.to.unitIds, ...(v.from?.unitIds ?? [])];
  if (unitIds.length === 0) return;
  const { data, error } = await service().from("unit_blocks").select("period").in("unit_id", unitIds);
  if (error) throw new Error(`read the blocks: ${error.message}`);
  const ends = data.map((b) => blockEnd(b.period)).filter((x): x is number => x !== null);
  if (ends.length === 0) return;
  const ahead = Math.max(...ends) - Date.now();
  if (ahead <= 0 || ahead > SHORT_BLOCK_MS) return;
  await new Promise((done) => setTimeout(done, ahead + 1_000));
}

// Every step runs, whatever an earlier one threw, and every error is
// reported: the orders first (the bikes back), then the season, then the
// vehicles (PR 304's review: a throw in finally hid the others).
test.afterEach(async () => {
  const errors: string[] = [];
  const step = async (what: string, run: () => Promise<void>) => {
    try {
      await run();
    } catch (e) {
      errors.push(`${what}: ${e instanceof Error ? e.message : JSON.stringify(e)}`);
    }
  };
  await step("releaseMade()", releaseMade);
  await step("delete the season", async () => {
    if (!season) return;
    const { tenantId, id } = season;
    season = null;
    const { db } = await ownerClient(demo.bsrOwner, BSR);
    const { error } = await db.rpc("save_price_rule", {
      p_tenant_id: tenantId,
      p_rule: { id, delete: true },
    } as never);
    if (error) throw new Error(`${error.code ?? ""} ${error.message}`);
  });
  const v = seen;
  seen = null;
  await step("wait out a block ending within seconds", async () => {
    if (v) await waitOutShortBlocks(v);
  });
  await step("retireOwned()", async () => {
    try {
      await retireOwned();
    } catch (e) {
      const read = v ? await blocksOf(v).catch((x: unknown) => `read failed: ${String(x)}`) : "no vehicle seen";
      throw new Error(`${e instanceof Error ? e.message : String(e)}; what holds it: ${read}`);
    }
  });
  if (errors.length > 0) throw new Error(`teardown: ${errors.join("; ")}`);
});

test("Swap on a 45-day rental to a bike of the same list price with +20% on 3 days of month 2: the later month +฿180 and Total ฿180 shown, and saved", async ({
  page,
}) => {
  test.setTimeout(150_000);
  service();
  await signInAs(page, demo.bsrOwner, `/${BSR}/orders`);
  const to = await ownVehicle("later swap to", { perDay: 300, prefix: "LTR" });
  seen = { to };
  // Days 41 to 43 of the rental (the pickup's date is day 1): inside month
  // 2 whatever the month's length (month 1 ends by day 32, the rental on
  // day 45). +20% of ฿300 on 3 days: ฿180.
  const today = bangkokNow(30).date;
  const { db, tenantId } = await ownerClient(demo.bsrOwner, BSR);
  const { data, error } = await db.rpc("save_price_rule", {
    p_tenant_id: tenantId,
    p_rule: {
      name: `E2E later ${Math.random().toString(36).slice(2, 7)}`,
      starts_on: dayAfter(today, 40),
      ends_on: dayAfter(today, 42),
      repeats_yearly: false,
      adjust_bp: 2000,
      product_ids: [to.productId],
    },
  } as never);
  if (error) throw error;
  season = { id: data as unknown as string, tenantId };
  const o = await outFromNow(page, "later swap", { perDay: 300, days: 45 });
  seen = { to, from: o.vehicle, orderId: o.orderId };
  const booked = (await recorded(o.orderId)).total;
  // 45 days at ฿300: month 1's booking and month 2's period charge.
  expect(booked).toBe(45 * 30_000);

  const sheet = await rentalAction(page, "Swap vehicle");
  await sheet.getByRole("radio", { name: new RegExp(to.plates[0]) }).check();
  const preview = sheet.getByTestId("swap-preview");
  await expect(preview.getByTestId("swap-later-total")).toContainText(/The later month, priced again/);
  await expect(preview.getByTestId("swap-later-total")).toContainText(/\b180\b/);
  await expect(preview.getByTestId("swap-grand-total")).toContainText(/Total/);
  await expect(preview.getByTestId("swap-grand-total")).toContainText(/\b180\b/);
  // Month 1's days left cost the same on both bikes: the swap charge is ฿0.
  // Its value exactly ฿0: a currency sign at most, no other figure, no sign.
  const charge = preview.getByTestId("swap-charge");
  await expect(charge.locator("span").first()).toHaveText("Swap charge");
  await expect(charge.locator("span").nth(1)).toHaveText(/^[^\d+\-\u2212]*0(\.00)?$/);

  await typeReadings(sheet);
  await sheet.getByTestId("swap-confirm").click();
  await expect(sheet).toBeHidden();
  const after = await recorded(o.orderId);
  expect(after.swappedAt).not.toBeNull();
  expect(after.total).toBe(booked + 18_000);
});
