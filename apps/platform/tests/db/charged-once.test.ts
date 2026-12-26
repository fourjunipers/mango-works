/**
 * Each day of each bike is charged once, whatever is changed on the order
 * afterwards (Mark, 24 Dec 2026). A bike that was handed over and then
 * extended or swapped keeps its booked lines as they were booked; what the
 * extension or the swap charged stays beside them, and is never counted a
 * second time when another bike on the order is canceled or moved.
 *
 * Each case runs with nothing paid, with a part paid and with all of it
 * paid: a charge with money on it stays and gets a difference beside it,
 * one without is written again. Bike A is ฿300 a day, handed over an hour
 * ago; bike B is reserved for later. Amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  additionFor,
  changeContext,
  earlyReturnFor,
  extensionFor,
  repriceBooking,
  swapFor,
  swapUnitsFor,
  type ChangeContext,
} from "@/lib/order-changes";
import { cancelFor } from "@/lib/cancel-rental";
import { nowSent } from "@/lib/order-change-rules";
import { confirmAdd, confirmCancel, confirmDates, confirmExtend, type ConfirmSend } from "@/lib/order-edit-confirm";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sql, sqlValue, type TestTenant } from "./helpers";
import { customer, name, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

let shop: TestTenant;
let helmet: string;
const DAY = 86_400_000;
const thb = (baht: number) => baht * 100;
const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;

type Answer = { ok: boolean; reason?: string } & Record<string, unknown>;
async function call(fn: string, args: Record<string, unknown>, db = staff()): Promise<Answer> {
  const { data, error } = await db.rpc(fn as never, { p_tenant_id: shop.id, ...args } as never);
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as unknown as Answer;
}
const send: ConfirmSend = async (fn, args) => {
  const { data, error } = await staff().rpc(fn as never, args as never);
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as never;
};
async function ctxOf(orderId: string): Promise<ChangeContext> {
  const ctx = await changeContext(staff() as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}
async function price(productId: string, baht: number, period = "day") {
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: productId,
    p_settings: { pricing_method: "per_period", price_amount: thb(baht), price_period: period } as never,
  });
  if (error) throw new Error(error.message);
}

beforeAll(async () => {
  shop = await createTenant("charged-once", { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" });
  const { error } = await owner().rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: { returning_enabled: false, deposit_mode: "none" } as never,
  });
  if (error) throw new Error(error.message);
  const made = await owner().rpc("create_general_product", {
    p_tenant_id: shop.id,
    p_type: "gear",
    p_name: name("Helmet"),
    p_track_units: false,
    p_quantities: [{ location_id: shop.locationId, quantity: 100 }],
  } as never);
  if (made.error) throw new Error(made.error.message);
  helmet = made.data as unknown as string;
  await price(helmet, 50);
}, 120_000);
afterAll(async () => deleteTenant(shop));

type Order = { id: string; a: string; b: string; helmet?: string; product: string; start: Date; end: Date; bStart: Date; bEnd: Date };

/** A handed over an hour ago (with a helmet if asked), B in 100 days for 3 days; `paid` baht on the order. */
async function order(o: { paid: number | "all"; days?: number; month?: boolean; helmet?: boolean }): Promise<Order> {
  const own = await vehicle(shop, 4);
  await price(own.id, o.month ? 9000 : 300, o.month ? "month" : "day");
  const now = Date.now();
  const start = new Date(now - 3_600_000);
  const end = new Date(start.getTime() + (o.days ?? 3) * DAY);
  const bStart = new Date(now + 100 * DAY);
  const bEnd = new Date(bStart.getTime() + 3 * DAY);
  const made = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    lines: [
      { productId: own.id, quantity: 1, start, end },
      { productId: own.id, quantity: 1, start: bStart, end: bEnd },
      ...(o.helmet ? [{ productId: helmet, quantity: 1, start, end, parent: 0 }] : []),
    ],
    idempotencyKey: randomUUID(),
  } as never);
  if (!made.ok) throw new Error(JSON.stringify(made));
  const [a, b, gear] = made.lines.flatMap((l: { rental_ids: string[] }) => l.rental_ids);
  expect(await call("pick_up", { p_order_id: made.booking_id, p_request: { rental_ids: [a] } })).toMatchObject({ ok: true });
  sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${made.booking_id}' and picked_up_at is not null;`);
  const owed = Number(sqlValue(`select sum(total) from platform.order_charges where order_id = '${made.booking_id}' and status <> 'void';`));
  if (o.paid)
    expect(
      await call("record_payment", {
        p_payment: { order_id: made.booking_id, amount: o.paid === "all" ? owed : thb(o.paid), method: "cash", kind: "payment", idempotency_key: randomUUID() },
      }),
    ).toMatchObject({ ok: true });
  return { id: made.booking_id, a, b, helmet: gear, product: own.id, start, end, bStart, bEnd };
}

/** What a rental's lines come to on the charges that stand, in baht. */
const costs = (o: Order, rentalId: string) =>
  Number(
    sqlValue(`select coalesce(sum(l.amount), 0) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id
      where c.order_id = '${o.id}' and c.status <> 'void' and l.rental_id = '${rentalId}';`),
  ) / 100;
const total = (o: Order) =>
  Number(sqlValue(`select coalesce(sum(total), 0) from platform.order_charges where order_id = '${o.id}' and status <> 'void';`)) / 100;

async function extend(o: Order, days: number) {
  const end = new Date(o.end.getTime() + days * DAY);
  const built = await extensionFor(await ctxOf(o.id), o.a, end);
  if (!built.ok) throw new Error(JSON.stringify(built));
  const shown = { total: built.preview.total, periods: built.preview.periods.map((p) => p.total) };
  expect(await confirmExtend(await ctxOf(o.id), o.a, end, shown, send)).toMatchObject({ answer: { ok: true } });
}
async function cancel(o: Order, rentalId: string) {
  const built = await cancelFor(await ctxOf(o.id), rentalId);
  if (!built.ok) throw new Error(JSON.stringify(built));
  const done = await confirmCancel(await ctxOf(o.id), rentalId, built.shown, send);
  expect(done.answer, JSON.stringify(done.answer)).toMatchObject({ ok: true });
  expect(built.shown.total, "New total is what the order then comes to").toBe(thb(total(o)));
  return built.shown;
}
async function move(o: Order, rentalIds: string[], start: Date, end: Date) {
  const dates = new Map(rentalIds.map((id) => [id, { start, end }]));
  const built = await repriceBooking(await ctxOf(o.id), { dates });
  if (!built.ok) throw new Error(JSON.stringify(built));
  const { pricedAs, total: now, was } = built.repriced;
  expect(
    await confirmDates(await ctxOf(o.id), dates, new Map(), { pricedAs, total: now, was, couponOff: false }, send),
  ).toMatchObject({ answer: { ok: true } });
}
async function swap(o: Order, productId: string) {
  const at = nowSent();
  const ctx = await ctxOf(o.id);
  const unit = (await swapUnitsFor(ctx, o.a, at)).find((u) => u.productId === productId)!;
  const built = await swapFor(ctx, o.a, at, { unitId: unit.unitId, option: "remainder", leftover: "credit", repair: false });
  if (!built.ok) throw new Error(JSON.stringify(built));
  expect(await call("swap_rental_unit", { p_order_id: o.id, p_rental_id: o.a, p_request: built.request })).toMatchObject({ ok: true });
}
async function returnEarly(o: Order) {
  const built = await earlyReturnFor(await ctxOf(o.id), o.a, nowSent(), "credit");
  if (!built.ok) throw new Error(JSON.stringify(built));
  expect(await call("return_early", { p_order_id: o.id, p_rental_id: o.a, p_request: built.request })).toMatchObject({ ok: true });
}
/** The pickup undone, by the owner. */
const undoPickup = async (o: Order) =>
  expect(await call("revert_pickup", { p_order_id: o.id, p_rental_ids: [o.a] }, owner())).toMatchObject({ ok: true });

for (const { label, paid } of [
  { label: "nothing paid", paid: 0 },
  { label: "a part paid", paid: 700 },
  { label: "all paid", paid: "all" as const },
])
  describe(`each day is charged once, ${label}`, () => {
    it("A extended by a day, then B canceled: A stays ฿1,200, and nothing is named as changed", async () => {
      const o = await order({ paid });
      await extend(o, 1);
      expect(await cancel(o, o.b)).toMatchObject({ before: thb(2100), total: thb(1200), changed: [] });
      expect(costs(o, o.a)).toBe(1200);
      await extend(o, 2);
      expect(costs(o, o.a), "one more day").toBe(1500);
      await returnEarly(o);
      expect(costs(o, o.a), "the day used").toBe(300);
    });

    it("A extended by a day, then B made a day longer: A ฿1,200, B ฿1,200", async () => {
      const o = await order({ paid });
      await extend(o, 1);
      await move(o, [o.b], o.bStart, new Date(o.bEnd.getTime() + DAY));
      expect([costs(o, o.a), costs(o, o.b)]).toEqual([1200, 1200]);
    });

    it("A extended by a day, its pickup undone, then A made 5 days: ฿1,500; or canceled: nothing", async () => {
      const o = await order({ paid });
      await extend(o, 1);
      await undoPickup(o);
      await move(o, [o.a], o.start, new Date(o.end.getTime() + 2 * DAY));
      expect([costs(o, o.a), costs(o, o.b), total(o)]).toEqual([1500, 900, 2400]);
      await cancel(o, o.a);
      expect([costs(o, o.a), total(o)]).toEqual([0, 900]);
    });

    it("A extended by a day, its pickup undone, then A canceled: its added day goes too", async () => {
      const o = await order({ paid });
      await extend(o, 1);
      await undoPickup(o);
      await cancel(o, o.a);
      expect([costs(o, o.a), total(o)]).toEqual([0, 900]);
    });

    it("A extended by a day, then C added: A stays ฿1,200", async () => {
      const o = await order({ paid });
      await extend(o, 1);
      const line = [{ productId: o.product, quantity: 1, start: o.bStart, end: o.bEnd }];
      const added = await additionFor(await ctxOf(o.id), shop.locationId, line as never);
      if (!added.ok) throw new Error(JSON.stringify(added));
      const shown = { total: added.total, deposit: added.deposit };
      expect(await confirmAdd(await ctxOf(o.id), shop.locationId, line as never, shown as never, randomUUID(), send as never)).toMatchObject({
        answer: { ok: true },
      });
      expect([costs(o, o.a), total(o)]).toEqual([1200, 3000]);
    });

    it("A swapped to a ฿500 bike and extended by a day, then B canceled: A ฿1,800, and an early return credits what it would have", async () => {
      const dear = await vehicle(shop, 2);
      await price(dear.id, 500);
      const [o, twin] = [await order({ paid }), await order({ paid })];
      for (const each of [o, twin]) {
        await swap(each, dear.id);
        await extend(each, 1);
        expect(costs(each, each.a)).toBe(1800);
      }
      await cancel(o, o.b);
      expect(costs(o, o.a)).toBe(1800);
      await returnEarly(o);
      await returnEarly(twin);
      expect(costs(o, o.a)).toBe(costs(twin, twin.a));
    });

    it("A returned early, then B canceled: A stays ฿300", async () => {
      const o = await order({ paid });
      await returnEarly(o);
      await cancel(o, o.b);
      expect([costs(o, o.a), total(o)]).toEqual([300, 300]);
    });

    it("A two months at ฿9,000 and extended by 30 days, then B canceled: A stays ฿27,000", async () => {
      const o = await order({ paid, month: true, days: 60 });
      await extend(o, 30);
      const was = costs(o, o.a);
      await cancel(o, o.b);
      expect([was, costs(o, o.a), total(o)]).toEqual([27000, 27000, 27000]);
    });

    it("A two months, swapped to a ฿12,000 bike in the first, then B canceled: A stays ฿21,000", async () => {
      const dear = await vehicle(shop, 1);
      await price(dear.id, 12000, "month");
      const o = await order({ paid, month: true, days: 60 });
      await swap(o, dear.id);
      const was = costs(o, o.a);
      await cancel(o, o.b);
      expect([was, costs(o, o.a), total(o)]).toEqual([21000, 21000, 21000]);
    });

    it("A and its ฿50 helmet extended by a day, then B canceled: ฿1,200 and ฿200", async () => {
      const o = await order({ paid, helmet: true });
      await extend(o, 1);
      expect(costs(o, o.helmet!), "the helmet goes along").toBe(200);
      await cancel(o, o.b);
      expect([costs(o, o.a), costs(o, o.helmet!), total(o)]).toEqual([1200, 200, 1400]);
    });

    it("the shop's price goes up while A is out and extended, then B canceled: A stays ฿1,200", async () => {
      const o = await order({ paid });
      await extend(o, 1);
      await price(o.product, 350);
      expect(await cancel(o, o.b)).toMatchObject({ total: thb(1200), changed: [] });
      expect(costs(o, o.a)).toBe(1200);
    });

    it("A swapped, its pickup undone: it can be neither canceled nor moved, so its swap is never counted again", async () => {
      const dear = await vehicle(shop, 1);
      await price(dear.id, 500);
      const o = await order({ paid });
      await swap(o, dear.id);
      const was = costs(o, o.a);
      await undoPickup(o);
      const built = await cancelFor(await ctxOf(o.id), o.a);
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(await confirmCancel(await ctxOf(o.id), o.a, built.shown, send)).toMatchObject({
        answer: { ok: false, reason: "not_cancellable" },
      });
      const dates = new Map([[o.a, { start: o.start, end: new Date(o.end.getTime() + DAY) }]]);
      const moved = await repriceBooking(await ctxOf(o.id), { dates });
      if (!moved.ok) throw new Error(JSON.stringify(moved));
      const { pricedAs, total: now, was: before } = moved.repriced;
      expect(
        await confirmDates(await ctxOf(o.id), dates, new Map(), { pricedAs, total: now, was: before, couponOff: false }, send),
      ).toMatchObject({ answer: { ok: false, reason: "not_editable" } });
      expect(costs(o, o.a)).toBe(was);
    });
  });
