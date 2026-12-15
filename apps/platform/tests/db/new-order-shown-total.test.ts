/**
 * Issue 153: New order's Save sends the figures it showed, and
 * bookAsStaff() refuses total_changed, with nothing booked, when it prices
 * the booking otherwise now.
 *
 * New order prices the draft as priceDraft() does (planStaffBooking(),
 * then pricedDraftOf()); Save sends that PricedDraft with the order
 * (placeOrder(), which always gives it) and bookAsStaff() compares it,
 * every field (samePricedDraft(); Mark, 15 Dec 2026, D3), with its own
 * price before create_order(). The screen prices again; the next Save is
 * staff's.
 *
 * Every case has a vehicle of its own and a week of its own from Monday 4
 * March 2030 (no random days), and a twin one day earlier. ฿300 a day, no
 * deposit unless a case sets one. Amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { pricedDraftOf, type PricedDraft } from "@/lib/new-order-draft";
import {
  bookAsStaff,
  planStaffBooking,
  type StaffBooking,
  type StaffDb,
} from "@/lib/staff-booking";
import {
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { customer, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

let shop: TestTenant;
const DAY = 86_400_000;
const thb = (baht: number) => baht * 100;

const staff = () => shop.members.staff.db as unknown as StaffDb;
const owner = () => shop.members.owner.db;

async function settings(values: Record<string, unknown>) {
  const { error } = await owner().rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: values as never,
  });
  if (error) throw new Error(error.message);
}
const NO_DEPOSIT = { deposit_mode: "none", coupons_enabled: true };

beforeAll(async () => {
  shop = await createTenant("shown-new-order", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  await settings(NO_DEPOSIT);
}, 120_000);
afterAll(async () => deleteTenant(shop));

/** 10:00 Bangkok on Monday 4 March 2030. */
const W0 = Date.parse("2030-03-04T03:00:00Z");
let weeks = 0;
const week = () => weeks++;
const day = (n: number, d: number) => new Date(W0 + (7 * n + d) * DAY);
const twins = [
  { label: "", d: 1 },
  { label: " (its twin a day earlier)", d: 0 },
];

const perDay = async (productId: string, baht: number) => {
  const { error } = await owner().rpc("save_product_pricing", {
    p_product_id: productId,
    p_settings: {
      pricing_method: "per_period",
      price_amount: thb(baht),
      price_period: "day",
    } as never,
  });
  if (error) throw new Error(error.message);
};

/** A fixed coupon for staff bookings. */
async function fixedOff(amount: number) {
  const code = `N153${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
  const coupon = (value: number, id?: string) => ({
    ...(id ? { id } : {}),
    code,
    kind: "fixed",
    amount: String(value),
    channels: ["staff"],
    with_returning_discount: false,
  });
  const { data, error } = await owner().rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: coupon(amount),
  } as never);
  if (error) throw new Error(error.message);
  const id = (data as unknown as { id: string }).id;
  return {
    code,
    /** The owner changes its amount (Settings › Coupons). */
    async now(value: number) {
      const saved = await owner().rpc("save_coupon", {
        p_tenant_id: shop.id,
        p_coupon: coupon(value, id),
      } as never);
      if (saved.error) throw new Error(saved.error.message);
    },
  };
}

type Draft = { booking: StaffBooking; product: string; who: string };

/** Two days on a bike of its own at ฿300 a day, for a new customer, as New order's draft holds it. */
async function draftOf(
  n: number,
  d: number,
  more: Partial<StaffBooking> = {},
): Promise<Draft> {
  const bike = await vehicle(shop, 1);
  await perDay(bike.id, 300);
  const who = await customer(shop);
  return {
    product: bike.id,
    who,
    booking: {
      channel: "walk_in",
      locationId: shop.locationId,
      customerId: who,
      lines: [
        {
          productId: bike.id,
          quantity: 1,
          start: day(n, d),
          end: day(n, d + 2),
        },
      ],
      idempotencyKey: randomUUID(),
      ...more,
    },
  };
}

/** What New order shows: priceDraft()'s PricedDraft. */
async function priced(draft: Draft): Promise<PricedDraft> {
  const planned = await planStaffBooking(staff(), shop.id, draft.booking);
  if (!planned.ok) throw new Error(JSON.stringify(planned));
  return pricedDraftOf(planned, draft.booking);
}

/** Save with the figures shown: placeOrder()'s call. */
const save = (draft: Draft, shown: PricedDraft) =>
  bookAsStaff(staff(), shop.id, {
    ...draft.booking,
    idempotencyKey: randomUUID(),
    shown,
  });

const ordersOf = (who: string) =>
  Number(
    sqlValue(
      `select count(*) from platform.orders where customer_id = '${who}';`,
    ),
  );
const totalOf = (orderId: string) =>
  Number(
    sqlValue(
      `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status = 'open';`,
    ),
  );

/** Refused before create_order(): no order for the customer. */
async function refusedUnbooked(draft: Draft, shown: PricedDraft) {
  expect(await save(draft, shown)).toEqual({
    ok: false,
    reason: "total_changed",
  });
  expect(ordersOf(draft.who)).toBe(0);
}

async function booked(draft: Draft, shown: PricedDraft) {
  const answer = await save(draft, shown);
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  expect(ordersOf(draft.who)).toBe(1);
  expect(totalOf(answer.booking_id)).toBe(shown.total);
}

describe("New order: Save books only the figures it showed", () => {
  for (const draft of [false, true]) {
    const how = draft ? "Save as draft" : "Reserve";
    // N0: nothing changed.
    for (const t of twins) {
      const n = week();
      it(`N0 (${how}): 2 days shown ฿600; nothing changed: booked at ฿600${t.label}`, async () => {
        const d = await draftOf(n, t.d, draft ? { draft: true } : {});
        const shown = await priced(d);
        expect(shown.total).toBe(thb(600));
        await booked(d, shown);
      });
    }

    // N1: the list price changed before Save.
    for (const t of twins) {
      const n = week();
      it(`N1 (${how}): 2 days shown ฿600; the list price goes to ฿350: total_changed, nothing booked; priced again ฿700, it books${t.label}`, async () => {
        const d = await draftOf(n, t.d, draft ? { draft: true } : {});
        const shown = await priced(d);
        await perDay(d.product, 350);
        await refusedUnbooked(d, shown);
        const again = await priced(d);
        expect(again.total).toBe(thb(700));
        await booked(d, again);
      });
    }
  }

  // N2: the coupon's amount changed before Save.
  for (const t of twins) {
    const n = week();
    it(`N2: 2 days with a ฿100 coupon shown ฿500; the coupon becomes ฿150: total_changed, nothing booked; priced again ฿450, it books${t.label}`, async () => {
      const coupon = await fixedOff(thb(100));
      const d = await draftOf(n, t.d, { couponCode: coupon.code });
      const shown = await priced(d);
      expect([shown.total, shown.coupon]).toEqual([
        thb(500),
        { applied: true, amount: thb(100) },
      ]);
      await coupon.now(thb(150));
      await refusedUnbooked(d, shown);
      const again = await priced(d);
      expect(again.total).toBe(thb(450));
      await booked(d, again);
    });
  }

  // N3: only the deposit changed before Save, the total the same.
  for (const t of twins) {
    const n = week();
    it(`N3: per-vehicle deposit ฿2,000, shown ฿600 with ฿2,000; the deposit goes to ฿3,000: total_changed, nothing booked; priced again, it books${t.label}`, async () => {
      await settings({ deposit_mode: "per_product", deposit_amount: "200000" });
      try {
        const d = await draftOf(n, t.d);
        const shown = await priced(d);
        expect([shown.total, shown.deposit]).toEqual([thb(600), thb(2000)]);
        await settings({
          deposit_mode: "per_product",
          deposit_amount: "300000",
        });
        await refusedUnbooked(d, shown);
        const again = await priced(d);
        expect([again.total, again.deposit]).toEqual([thb(600), thb(3000)]);
        await booked(d, again);
      } finally {
        await settings(NO_DEPOSIT);
      }
    });
  }
});
