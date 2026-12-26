/**
 * Shared by the tests of a price typed by staff (typed-price-swap.test.ts,
 * typed-price-higher.test.ts): the one-order-page plan's bikes, booked, picked
 * up, extended, swapped and brought back through the app's own functions.
 * Amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import {
  changeContext,
  extensionFor,
  lateChargeFor,
  swapFor,
  type ChangeContext,
  type SwapChoice,
} from "@/lib/order-changes";
import { nowSent } from "@/lib/order-change-rules";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { sql, sqlValue, type TestTenant } from "./helpers";
import { customer, minutes, name, vehicle } from "./order-status";

export const DAY = 86_400_000;
export const thb = (baht: number) => baht * 100;

export type Line = { product: string; start: Date; end: Date; parent?: number };
export type Stored = { amount: number; list: number; num: number | null; by: string | null; carried: boolean };

export function typedPrices(shop: () => TestTenant) {
  const staff = () => shop().members.staff.db;
  const owner = () => shop().members.owner.db;

  async function price(productId: string, baht: number) {
    const { error } = await owner().rpc("save_product_pricing", {
      p_product_id: productId,
      p_settings: { pricing_method: "per_period", price_amount: thb(baht), price_period: "day" } as never,
    });
    if (error) throw new Error(error.message);
  }
  async function bikeAt(baht: number, units = 1) {
    const own = await vehicle(shop(), units);
    await price(own.id, baht);
    return own;
  }
  async function helmetAt(baht: number) {
    const made = await owner().rpc("create_general_product", {
      p_tenant_id: shop().id,
      p_type: "gear",
      p_name: name("Helmet"),
      p_track_units: false,
      p_quantities: [{ location_id: shop().locationId, quantity: 10 }],
    } as never);
    if (made.error) throw new Error(made.error.message);
    const id = made.data as unknown as string;
    await price(id, baht);
    return id;
  }


  /** Booked at the counter; `typed`: a line's whole price, typed by the owner. */
  async function book(
    lines: Line[],
    opts: { typed?: { line: number; baht: number }[]; couponCode?: string } = {},
  ) {
    const answer = await bookAsStaff(owner() as unknown as StaffDb, shop().id, {
      channel: "walk_in",
      locationId: shop().locationId,
      customerId: await customer(shop()),
      lines: lines.map((l) => ({
        productId: l.product,
        start: l.start,
        end: l.end,
        quantity: 1,
        ...(l.parent === undefined ? {} : { parent: l.parent }),
      })),
      ...(opts.typed
        ? { priceChanges: opts.typed.map((c) => ({ line: c.line, amount: BigInt(thb(c.baht)), reason: "Regular" })) }
        : {}),
      ...(opts.couponCode ? { couponCode: opts.couponCode } : {}),
      idempotencyKey: randomUUID(),
    });
    if (!answer.ok) throw new Error(`book: ${JSON.stringify(answer)}`);
    return { orderId: answer.booking_id, rentalIds: answer.lines.flatMap((l) => l.rental_ids) };
  }

  async function ctxOf(orderId: string): Promise<ChangeContext> {
    const ctx = await changeContext(staff() as never, shop().id, orderId);
    if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
    return ctx;
  }

  async function call(fn: string, args: Record<string, unknown>) {
    const { data, error } = await staff().rpc(fn as never, { p_tenant_id: shop().id, ...args } as never);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return data as unknown as { ok: boolean; reason?: string } & Record<string, unknown>;
  }

  async function pickUp(orderId: string) {
    expect(await call("pick_up", { p_order_id: orderId })).toMatchObject({ ok: true });
    sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${orderId}';`);
  }

  /** 3 days from an hour ago. */
  const out3 = () => {
    const start = minutes(-60);
    return { start, end: new Date(start.getTime() + 3 * DAY) };
  };

  /** A Click (฿250) out for 3 days at ฿`each` a day, typed. */
  async function click(each: number, opts: { units?: number; couponCode?: string } = {}) {
    const bike = await bikeAt(250, opts.units ?? 1);
    const span = out3();
    const o = await book([{ product: bike.id, ...span }], {
      typed: [{ line: 0, baht: each * 3 }],
      couponCode: opts.couponCode,
    });
    await pickUp(o.orderId);
    return { ...o, ...span, bike, rental: o.rentalIds[0] };
  }

  const choiceOf = (unitId: string, option: SwapChoice["option"], more: Partial<SwapChoice> = {}): SwapChoice => ({
    unitId,
    option,
    leftover: "credit",
    repair: false,
    ...more,
  });

  async function builtSwap(orderId: string, rental: string, unitId: string, option: SwapChoice["option"] = "remainder", more: Partial<SwapChoice> = {}) {
    const built = await swapFor(await ctxOf(orderId), rental, nowSent(), choiceOf(unitId, option, more));
    if (!built.ok) throw new Error(`swapFor: ${JSON.stringify(built)}`);
    return built;
  }

  async function swap(orderId: string, rental: string, unitId: string, option?: SwapChoice["option"], more?: Partial<SwapChoice>) {
    const built = await builtSwap(orderId, rental, unitId, option, more);
    const answer = await call("swap_rental_unit", { p_order_id: orderId, p_rental_id: rental, p_request: built.request });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    return built;
  }

  /** What each rental's added days come to, as stored by Extend. */
  async function extend(orderId: string, rental: string, end: Date, days: number) {
    const built = await extensionFor(await ctxOf(orderId), rental, new Date(end.getTime() + days * DAY));
    if (!built.ok) throw new Error(`extensionFor: ${JSON.stringify(built)}`);
    const answer = await call("extend_rental", { p_order_id: orderId, p_rental_id: rental, p_request: built.request });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    return Number(
      sqlValue(
        `select coalesce(sum(l.amount), 0) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.rental_id = '${rental}' and c.kind = 'extension' and c.status <> 'void' and l.period_start >= '${end.toISOString()}';`,
      ),
    );
  }

  /** What a day late costs. */
  async function lateDay(orderId: string, rental: string, end: Date) {
    const built = await lateChargeFor(await ctxOf(orderId), rental, new Date(end.getTime() + DAY - 60_000));
    if (!built.ok) throw new Error(`lateChargeFor: ${JSON.stringify(built)}`);
    return built.preview.amount;
  }

  const linesOf = (rental: string, kind: string): Stored[] =>
    JSON.parse(
      sqlValue(
        `select coalesce(json_agg(json_build_object('amount', l.amount, 'list', l.list_price, 'num', l.price_change_num, 'by', l.override_by, 'carried', l.price_change_carried) order by l.period_start), '[]') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.rental_id = '${rental}' and l.kind in ('period', 'extra') and c.kind = '${kind}' and c.status <> 'void';`,
      ),
    );
  const written = (orderId: string) =>
    Number(sqlValue(`select count(*) from platform.order_charges where order_id = '${orderId}';`));
  const events = (orderId: string, action: string) =>
    Number(
      sqlValue(`select count(*) from platform.audit_events where entity_id = '${orderId}' and action = '${action}';`),
    );

  /** At the new bike's list price, with nothing typed on it. */
  const atList = (baht: number): Stored => ({ amount: thb(baht), list: thb(baht), num: null, by: null, carried: false });

  return { price, bikeAt, helmetAt, book, ctxOf, call, pickUp, out3, click, choiceOf, builtSwap, swap, extend, lateDay, linesOf, written, events, atList };
}
