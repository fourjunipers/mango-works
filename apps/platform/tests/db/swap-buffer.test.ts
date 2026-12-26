/**
 * Issue 126: the swap picker (swapUnitsFor()) offers only what
 * swap_rental_unit() then takes. The database gives the new bike the block
 * [the swap, the old reservation's block end), half-open (20261213000100),
 * and refuses a unit still out on an overdue rental (unit_free_except()).
 * Since 20270101003640 a booking stores its own time only: the time between
 * online bookings binds no staff, so a swap may run up to the other bike's
 * next pickup. A rental booked before that keeps the longer block it stored
 * (the first case writes one by hand). Each case has its own vehicle (two
 * units) and its own order times.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { changeContext, swapFor, swapUnitsFor, type ChangeContext } from "@/lib/order-changes";
import { nowSent } from "@/lib/order-change-rules";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { customer, minutes, vehicle, pickUpEnded } from "./order-status";

vi.setConfig({ testTimeout: 60_000 });

const DAY = 86_400_000;
let shop: TestTenant;
const staff = () => shop.members.staff.db;

beforeAll(async () => {
  shop = await createTenant("swapbuffer", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  const { error } = await shop.members.owner.db.rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: { deposit_mode: "none", coupons_enabled: false } as never,
  });
  if (error) throw new Error(error.message);
}, 120_000);
afterAll(async () => deleteTenant(shop));

/** A vehicle of two units at ฿300 a day, with an after-buffer of `after` minutes. */
async function twoBikes(after: number | null) {
  const own = await vehicle(shop, 2, after === null ? {} : { after });
  const { error } = await shop.members.owner.db.rpc("save_product_pricing", {
    p_product_id: own.id,
    p_settings: { pricing_method: "per_period", price_amount: 30_000, price_period: "day" } as never,
  });
  if (error) throw new Error(error.message);
  return own;
}

async function book(productId: string, start: Date, end: Date, quantity = 1) {
  const answer = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    lines: [{ productId, start, end, quantity }],
    idempotencyKey: randomUUID(),
  });
  if (!answer.ok) throw new Error(`book: ${JSON.stringify(answer)}`);
  return { orderId: answer.booking_id, rentalIds: answer.lines.flatMap((l) => l.rental_ids) };
}

async function pickUp(orderId: string) {
  // Through pickUpEnded(): its booked time may be over.
  const { data, error } = await pickUpEnded(staff(), shop, orderId);
  if (error) throw new Error(error.message);
  expect(data).toMatchObject({ ok: true });
  sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${orderId}';`);
}

async function ctxOf(orderId: string): Promise<ChangeContext> {
  const ctx = await changeContext(staff() as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}

/** The unit an order's rental holds. */
const unitOf = (rentalId: string) =>
  sqlValue(
    `select b.unit_id from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id where r.rental_id = '${rentalId}' and r.state in ('reserved', 'out');`,
  );

/** What the picker offers for the rental now, and what the database answers when that unit is chosen. */
async function offerAndSwap(orderId: string, rentalId: string, unitId: string) {
  const at = nowSent();
  const ctx = await ctxOf(orderId);
  const offered = (await swapUnitsFor(ctx, rentalId, at)).map((u) => u.unitId);
  const built = await swapFor(ctx, rentalId, at, {
    unitId,
    option: "remainder",
    leftover: "credit",
    repair: false,
  });
  if (!built.ok) throw new Error(`swapFor: ${JSON.stringify(built)}`);
  const { data, error } = await staff().rpc("swap_rental_unit", {
    p_tenant_id: shop.id,
    p_order_id: orderId,
    p_rental_id: rentalId,
    p_request: built.request,
  } as never);
  if (error) throw new Error(error.message);
  return { offered: offered.includes(unitId), answer: data as unknown as { ok: boolean; reason?: string } };
}

describe("issue 126: the swapped rental's own after-buffer", () => {
  /** The rental, and both bikes booked again an hour after its end; the other bike. */
  async function anHourLater() {
    const own = await twoBikes(120);
    const start = minutes(-60);
    const end = new Date(start.getTime() + 2 * DAY);
    const next = await book(own.id, new Date(end.getTime() + 60 * 60_000), new Date(end.getTime() + DAY), 2);
    const mine = await book(own.id, start, end);
    return { mine, next };
  }
  const otherOf = (nextOrder: string, held: string) =>
    sqlValue(
      `select b.unit_id from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id where r.booking_id = '${nextOrder}' and b.unit_id <> '${held}' limit 1;`,
    );

  it("a rental booked before 20270101003640, with 2 hours stored after it, and a booking on the other bike inside them: not offered (the database refuses it: unit_taken)", async () => {
    const { mine, next } = await anHourLater();
    const held = unitOf(mine.rentalIds[0]);
    // As the old booking stored it. Its own bike's next booking is taken
    // away first: the old rule never let one stand inside the 2 hours.
    sql(`
      begin;
      delete from platform.unit_blocks b using platform.reservations r
        where r.id = b.reservation_id and r.booking_id = '${next.orderId}' and b.unit_id = '${held}';
      update platform.reservations set block_period = tstzrange(lower(block_period), upper(block_period) + interval '2 hours')
        where rental_id = '${mine.rentalIds[0]}';
      update platform.unit_blocks b set period = tstzrange(lower(b.period), upper(b.period) + interval '2 hours')
        from platform.reservations r where r.id = b.reservation_id and r.rental_id = '${mine.rentalIds[0]}';
      commit;
    `);
    await pickUp(mine.orderId);
    const { offered, answer } = await offerAndSwap(mine.orderId, mine.rentalIds[0], otherOf(next.orderId, held));
    expect(answer).toMatchObject({ ok: false, reason: "unit_taken" });
    expect(offered).toBe(false);
  });

  it("a rental booked since then: the same bike is offered, and the swap goes through (staff are not bound by the time between)", async () => {
    const { mine, next } = await anHourLater();
    await pickUp(mine.orderId);
    const other = otherOf(next.orderId, unitOf(mine.rentalIds[0]));
    const { offered, answer } = await offerAndSwap(mine.orderId, mine.rentalIds[0], other);
    expect(offered).toBe(true);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  });

  it("a booking on the other bike starting after the buffer has run out: offered, and the swap goes through (a pin)", async () => {
    const own = await twoBikes(120);
    const start = minutes(-60);
    const end = new Date(start.getTime() + 2 * DAY);
    // Both bikes booked from three hours after the end, then the rental.
    const next = await book(own.id, new Date(end.getTime() + 180 * 60_000), new Date(end.getTime() + DAY), 2);
    const mine = await book(own.id, start, end);
    await pickUp(mine.orderId);
    const held = unitOf(mine.rentalIds[0]);
    const other = sqlValue(
      `select b.unit_id from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id where r.booking_id = '${next.orderId}' and b.unit_id <> '${held}' limit 1;`,
    );
    const { offered, answer } = await offerAndSwap(mine.orderId, mine.rentalIds[0], other);
    expect(offered).toBe(true);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  });

  it("no buffer, a booking on the other bike starting exactly at the rental's end: offered, and the swap goes through", async () => {
    const own = await twoBikes(null);
    const start = minutes(-60);
    const end = new Date(start.getTime() + 2 * DAY);
    const next = await book(own.id, end, new Date(end.getTime() + DAY), 2);
    const mine = await book(own.id, start, end);
    await pickUp(mine.orderId);
    const held = unitOf(mine.rentalIds[0]);
    const other = sqlValue(
      `select b.unit_id from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id where r.booking_id = '${next.orderId}' and b.unit_id <> '${held}' limit 1;`,
    );
    const { offered, answer } = await offerAndSwap(mine.orderId, mine.rentalIds[0], other);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(offered).toBe(true);
  });
});

describe("issue 126: a unit still out on an overdue rental", () => {
  it("the other bike is out on a rental that ended half an hour ago: not offered (the database refuses it: unit_taken)", async () => {
    const own = await twoBikes(null);
    const start = minutes(-60);
    const mine = await book(own.id, start, new Date(start.getTime() + 2 * DAY));
    // Three hours ago to half an hour ago: it overlaps the rental's start,
    // so it holds the other bike; picked up and not returned.
    const late = await book(own.id, minutes(-180), minutes(-30));
    await pickUp(mine.orderId);
    await pickUp(late.orderId);
    const other = unitOf(late.rentalIds[0]);
    expect(other).not.toBe(unitOf(mine.rentalIds[0]));
    const { offered, answer } = await offerAndSwap(mine.orderId, mine.rentalIds[0], other);
    expect(answer).toMatchObject({ ok: false, reason: "unit_taken" });
    expect(offered).toBe(false);
  });
});
