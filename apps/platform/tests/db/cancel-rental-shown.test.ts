/**
 * Cancel rental shows the whole order's new total before it is stored
 * (lib/cancel-rental.ts), and Confirm compares every figure of it
 * (confirmCancel()). Each case previews, reads the order page, confirms and
 * reads the page again: Before and what was shown are the page's own
 * figures to the satang, the total, each bike's price, what is owed or
 * left as credit and the deposit asked.
 *
 * The examples are those of cancel-rental-preview.md. Every case has a
 * vehicle and a week of its own from 2 April 2029, and a twin one day
 * earlier. ฿300 a day. Amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { additionFor, changeContext, extensionFor, type ChangeContext } from "@/lib/order-changes";
import { cancelFor } from "@/lib/cancel-rental";
import type { ShownCancel } from "@/lib/cancel-figures";
import { confirmAdd, confirmCancel, confirmExtend, type ConfirmSend } from "@/lib/order-edit-confirm";
import { readOrderView } from "@/lib/order-data";
import { orderViewFrom } from "@/lib/order-view-read";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sqlValue, type TestTenant } from "./helpers";
import { customer, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

let shop: TestTenant;
const DAY = 86_400_000;
const thb = (baht: number) => baht * 100;

const settings = (deposit: Record<string, unknown>) =>
  shop.members.owner.db.rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: { returning_enabled: false, coupons_enabled: true, ...deposit } as never,
  });
beforeAll(async () => {
  shop = await createTenant("cancel-shown", { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" });
  const { error } = await settings({ deposit_mode: "none" });
  if (error) throw new Error(error.message);
}, 120_000);
afterAll(async () => deleteTenant(shop));

/** 10:00 Bangkok on Monday 2 April 2029, a week of its own for each case. */
const W0 = Date.parse("2029-04-02T03:00:00Z");
let weeks = 0;
const week = (n = 1) => {
  const first = weeks;
  weeks += n;
  return first;
};
const day = (n: number, d: number) => new Date(W0 + (7 * n + d) * DAY);
/** Each money example, and its twin one day earlier. */
const twins = [
  { label: "", d: 1 },
  { label: " (its twin a day earlier)", d: 0 },
];

const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;

type Answer = { ok: boolean; reason?: string } & Record<string, unknown>;

async function call(
  fn: string,
  args: Record<string, unknown>,
  db = staff(),
): Promise<Answer> {
  const { data, error } = await db.rpc(
    fn as never,
    { p_tenant_id: shop.id, ...args } as never,
  );
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as unknown as Answer;
}

/** Confirm's call to the order function, as the member (the action's orderCall()). */
const send =
  (db = staff()): ConfirmSend =>
  async (fn, args) => {
    const { data, error } = await db.rpc(fn as never, args as never);
    if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
    return data as unknown as Answer as never;
  };

async function ctxOf(orderId: string, db = staff()): Promise<ChangeContext> {
  const ctx = await changeContext(db as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}

async function priced(productId: string, settings: Record<string, unknown>) {
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: productId,
    p_settings: settings as never,
  });
  if (error) throw new Error(error.message);
}
const perDay = (productId: string, baht: number) =>
  priced(productId, {
    pricing_method: "per_period",
    price_amount: thb(baht),
    price_period: "day",
  });

/** A fixed coupon for staff bookings, with a least spend. */
async function fixedOff(amount: number, minimum: number) {
  const code = `CAN${randomUUID().slice(0, 6)}`.toUpperCase();
  const { error } = await owner().rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: { code, kind: "fixed", amount: String(amount), min_spend: String(minimum), channels: ["staff"] },
  } as never);
  if (error) throw new Error(error.message);
  return code;
}

type Line = { start: Date; end: Date };
/** Reserved for a new customer: a bike of one new product for each line, ฿300 a day. */
async function booked(lines: Line[], couponCode?: string) {
  const [own, who] = await Promise.all([vehicle(shop, lines.length + 1), customer(shop)]);
  await perDay(own.id, 300);
  const made = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: who,
    ...(couponCode ? { couponCode } : {}),
    lines: lines.map((l) => ({ productId: own.id, quantity: 1, ...l })),
    idempotencyKey: randomUUID(),
  });
  if (!made.ok) throw new Error(JSON.stringify(made));
  const rentals = sqlValue(
    `select string_agg(id::text, ',' order by position) from platform.rentals where order_id = '${made.booking_id}';`,
  ).split(",");
  return { orderId: made.booking_id, product: own.id, rentals };
}
const pay = async (orderId: string, amount: number) =>
  expect(
    await call("record_payment", {
      p_payment: { order_id: orderId, amount, method: "cash", kind: "payment", idempotency_key: randomUUID() },
    }),
  ).toMatchObject({ ok: true });

/** The order page's own figures. */
async function page(orderId: string) {
  const read = await readOrderView(shop.id, orderId, staff() as never);
  if (!read.ok) throw new Error(JSON.stringify(read));
  const view = orderViewFrom(read, new Date());
  return {
    total: view.totals.total,
    balance: read.money.open - read.money.credit,
    deposit: read.deposits.required_total,
    bikes: new Map(view.rentals.map((r) => [r.id, r.total])),
  };
}
const preview = async (orderId: string, rentalId: string) => cancelFor(await ctxOf(orderId), rentalId);
const confirm = async (orderId: string, rentalId: string, shown: ShownCancel) =>
  confirmCancel(await ctxOf(orderId), rentalId, shown, send());
/** The order's rows an edit could have written. */
const stored = (orderId: string) =>
  sqlValue(`select (select json_agg(json_build_array(c.id, c.status, c.total) order by c.id) from platform.order_charges c where c.order_id = '${orderId}')::text
    || (select json_agg(json_build_array(n.id, n.status) order by n.id) from platform.rentals n where n.order_id = '${orderId}')::text
    || (select count(*) from platform.audit_events a where a.entity_id = '${orderId}')::text;`);

/** Shown, confirmed and stored: every figure shown is the page's, before and after. */
async function proved(orderId: string, rentalId: string) {
  const before = await page(orderId);
  const got = await preview(orderId, rentalId);
  if (!got.ok) throw new Error(JSON.stringify(got));
  const { shown } = got;
  expect(shown.before, "Before is the page's total").toBe(before.total);
  expect(shown.deposit.before, "the deposit asked before").toBe(before.deposit);
  expect(await confirm(orderId, rentalId, shown)).toMatchObject({ sent: true, answer: { ok: true } });
  const after = await page(orderId);
  expect(after.total, "New total is the page's total").toBe(shown.total);
  expect(after.balance, "owed or credit").toBe(shown.balance);
  expect(after.deposit, "the deposit asked after").toBe(shown.deposit.after);
  const moved = [...after.bikes]
    .filter(([id, total]) => id !== rentalId && total !== before.bikes.get(id))
    .map(([id, total]) => [id, before.bikes.get(id), total]);
  expect(shown.changed.map((c) => [c.rentalId, c.before, c.after]).sort(), "each bike's price").toEqual(moved.sort());
  return shown;
}

/** Extend, as its dialog confirms it. */
async function extended(orderId: string, rentalId: string, end: Date) {
  const ext = await extensionFor(await ctxOf(orderId), rentalId, end);
  if (!ext.ok) throw new Error(JSON.stringify(ext));
  expect(
    await confirmExtend(await ctxOf(orderId), rentalId, end,
      { total: ext.preview.total, periods: ext.preview.periods.map((p) => p.total) }, send()),
  ).toMatchObject({ answer: { ok: true } });
}

describe("the plan's examples: what is shown is what the page then says", () => {
  for (const t of twins) {
    const three = (n: number) => ({ start: day(n, t.d), end: day(n, t.d + 3) });

    it(`1: two bikes, 3 days: ฿1,800 becomes ฿900${t.label}`, async () => {
      const d = three(week());
      const o = await booked([d, d]);
      expect(await proved(o.orderId, o.rentals[1])).toMatchObject({
        before: thb(1800), total: thb(900), balance: thb(900), changed: [], couponOff: null,
      });
    });

    it(`2a: a ฿200 coupon from ฿1,500 comes off: ฿1,600 becomes ฿900, the bike that stays ฿800 to ฿900${t.label}`, async () => {
      const d = three(week());
      const o = await booked([d, d], await fixedOff(thb(200), thb(1500)));
      expect(await proved(o.orderId, o.rentals[1])).toMatchObject({
        before: thb(1600), total: thb(900), couponOff: "off",
        changed: [{ rentalId: o.rentals[0], before: thb(800), after: thb(900), why: ["coupon_off"] }],
      });
    });

    it(`2b: the price went from ฿300 to ฿350: ฿3,300 becomes ฿3,500${t.label}`, async () => {
      const n = week(2);
      const o = await booked([
        { start: day(n, t.d), end: day(n, t.d + 10) },
        { start: day(n, t.d), end: day(n, t.d + 1) },
      ]);
      await perDay(o.product, 350);
      expect(await proved(o.orderId, o.rentals[1])).toMatchObject({
        before: thb(3300), total: thb(3500),
        changed: [{ rentalId: o.rentals[0], before: thb(3000), after: thb(3500), why: ["price"] }],
      });
    });

    it(`3: 2a with ฿1,000 paid leaves ฿100 credit, with ฿500 paid ฿400 owed${t.label}`, async () => {
      for (const [paid, balance] of [[1000, -100], [500, 400]]) {
        const d = three(week());
        const o = await booked([d, d], await fixedOff(thb(200), thb(1500)));
        await pay(o.orderId, thb(paid));
        expect(await proved(o.orderId, o.rentals[1])).toMatchObject({
          before: thb(1600), total: thb(900), balance: thb(balance),
          changed: [{ rentalId: o.rentals[0], before: thb(800), after: thb(900), why: ["coupon_off"] }],
        });
      }
    });

    it(`trap 1: a bike added later and extended, and an extra charge, are on both sides; then a second cancel${t.label}`, async () => {
      const d = three(week(2));
      const o = await booked([d, d, d]);
      const line = [{ productId: o.product, quantity: 1, start: d.start, end: d.end }];
      const add = await additionFor(await ctxOf(o.orderId), shop.locationId, line as never);
      if (!add.ok) throw new Error(JSON.stringify(add));
      expect(
        await confirmAdd(await ctxOf(o.orderId), shop.locationId, line as never, { total: add.total, deposit: add.deposit }, send()),
      ).toMatchObject({ answer: { ok: true } });
      const added = sqlValue(
        `select id from platform.rentals where order_id = '${o.orderId}' order by position desc limit 1;`,
      );
      await extended(o.orderId, added, new Date(d.end.getTime() + DAY));
      // An odd amount: to the satang.
      await pay(o.orderId, 123_45);
      sqlValue(`with c as (insert into platform.order_charges (tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, snapshot)
          values ('${shop.id}', '${o.orderId}', 'staff_charge', 'THB', now(), now(), 7777, 0, '{}') returning id)
        select id from c;`);
      const total = thb(2700 + 900 + 300) + 7777;
      expect(await proved(o.orderId, o.rentals[2])).toMatchObject({ before: total, total: total - thb(900), changed: [] });
      // Again on the same order, its charges now with money and differences.
      await pay(o.orderId, thb(1000));
      expect(await proved(o.orderId, o.rentals[1])).toMatchObject({ before: total - thb(900), total: total - thb(1800), changed: [] });
    });

    // As repriceBooking() works today (it was so before the dialog): the
    // booking is priced to the new end and the extension charge stays. The
    // dialog says it before anything is stored. When that is cured, this
    // case becomes ฿1,200 with nothing changed.
    it(`a booked bike extended by a day stays: the day is counted again, and the dialog says so before Confirm${t.label}`, async () => {
      const d = three(week(2));
      const o = await booked([d, d]);
      await extended(o.orderId, o.rentals[0], new Date(d.end.getTime() + DAY));
      expect(await proved(o.orderId, o.rentals[1])).toMatchObject({
        before: thb(2100), total: thb(1500),
        changed: [{ rentalId: o.rentals[0], before: thb(1200), after: thb(1500), why: ["extended"] }],
      });
    });

    it(`trap 2: ฿500 paid after the figures were shown: total_changed, nothing stored; the new figures go through${t.label}`, async () => {
      const d = three(week());
      const o = await booked([d, d]);
      const got = await preview(o.orderId, o.rentals[1]);
      if (!got.ok) throw new Error(JSON.stringify(got));
      expect(got.shown.balance).toBe(thb(900));
      await pay(o.orderId, thb(500));
      const was = stored(o.orderId);
      expect(await confirm(o.orderId, o.rentals[1], got.shown)).toEqual({
        sent: false, answer: { ok: false, reason: "total_changed" },
      });
      expect(stored(o.orderId)).toBe(was);
      expect(await proved(o.orderId, o.rentals[1])).toMatchObject({ balance: thb(400) });
    });

    it(`trap 3: Confirm twice with the same figures (the first answer lost): the second says it is canceled already and stores nothing${t.label}`, async () => {
      const d = three(week());
      const o = await booked([d, d]);
      const shown = await proved(o.orderId, o.rentals[1]);
      const was = stored(o.orderId);
      expect(await confirm(o.orderId, o.rentals[1], shown)).toEqual({
        sent: false, answer: { ok: false, reason: "rental_canceled" },
      });
      expect(stored(o.orderId)).toBe(was);
      // And the bike that is left can't be canceled here.
      expect(await preview(o.orderId, o.rentals[0])).toEqual({ ok: false, reason: "last_rental" });
    });

    it(`the deposit: ฿2,000 a bike, asked ฿4,000 then ฿2,000, unpaid and paid; one for the order stays${t.label}`, async () => {
      try {
        for (const paid of [0, 1800]) {
          expect((await settings({ deposit_mode: "per_product", deposit_amount: String(thb(2000)) })).error).toBeNull();
          const d = three(week());
          const o = await booked([d, d]);
          if (paid) await pay(o.orderId, thb(paid));
          expect((await proved(o.orderId, o.rentals[1])).deposit).toEqual({ before: thb(4000), after: thb(2000) });
        }
        expect((await settings({ deposit_mode: "fixed_per_order", deposit_amount: String(thb(3000)) })).error).toBeNull();
        const d = three(week());
        const o = await booked([d, d]);
        expect((await proved(o.orderId, o.rentals[1])).deposit).toEqual({ before: thb(3000), after: thb(3000) });
      } finally {
        await settings({ deposit_mode: "none" });
      }
    });
  }
});
