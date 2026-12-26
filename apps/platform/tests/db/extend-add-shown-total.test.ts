/**
 * Issue 234: Extend and Add products send back the figures their preview
 * showed, and Confirm refuses total_changed, with nothing sent, when it
 * prices the edit otherwise now.
 *
 * Each dialog shows a preview (lib/order-changes.ts extensionFor() and
 * additionFor(), as previewExtension() and previewAddition() call them);
 * Confirm builds the edit again from what the database holds now
 * (lib/order-edit-confirm.ts confirmExtend() and confirmAdd(), the code
 * the actions run) and compares, to the satang: for Extend each added
 * period and the total; for Add products the total and the deposit. The
 * dialog previews again; the next Confirm is staff's.
 *
 * Every case has a vehicle of its own and a week of its own from Monday 7
 * January 2030 (no random days), and a twin one day earlier. ฿300 a day,
 * no deposit unless a case sets one. Amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  additionFor,
  changeContext,
  extensionFor,
  type ChangeContext,
  type NewLine,
} from "@/lib/order-changes";
import {
  confirmAdd,
  confirmExtend,
  type ConfirmSend,
  type Confirmed,
  type ShownAdd,
  type ShownExtend,
} from "@/lib/order-edit-confirm";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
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

const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;

async function settings(values: Record<string, unknown>) {
  const { error } = await owner().rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: values as never,
  });
  if (error) throw new Error(error.message);
}
const NO_DEPOSIT = { deposit_mode: "none" };

beforeAll(async () => {
  shop = await createTenant("shown-extend-add", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  await settings(NO_DEPOSIT);
}, 120_000);
afterAll(async () => deleteTenant(shop));

// ------------------------------------------------------------------ days

/** 10:00 Bangkok on Monday 7 January 2030. */
const W0 = Date.parse("2030-01-07T03:00:00Z");
let weeks = 0;
const week = () => weeks++;
/** Day `d` of week `n`, 10:00 Bangkok. */
const day = (n: number, d: number) => new Date(W0 + (7 * n + d) * DAY);
const twins = [
  { label: "", d: 1 },
  { label: " (its twin a day earlier)", d: 0 },
];

// ------------------------------------------------------------------ prices and products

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

/** A one-bike vehicle of its own at ฿300 a day. */
async function ownBike() {
  const own = await vehicle(shop, 1);
  await perDay(own.id, 300);
  return own.id;
}

/** A season of `bp` on one product over Bangkok dates `from` to `to`. */
async function seasonOn(
  productId: string,
  bp: number,
  from: string,
  to: string,
) {
  const { error } = await owner().rpc("save_price_rule", {
    p_tenant_id: shop.id,
    p_rule: {
      name: `Season ${randomUUID().slice(0, 8)}`,
      starts_on: from,
      ends_on: to,
      repeats_yearly: false,
      adjust_bp: bp,
      product_ids: [productId],
    } as never,
  });
  if (error) throw new Error(error.message);
}

// ------------------------------------------------------------------ orders

type Answer = { ok: boolean; reason?: string } & Record<string, unknown>;

const send =
  (db = staff()): ConfirmSend =>
  async (fn, args) => {
    const { data, error } = await db.rpc(fn as never, args as never);
    if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
    return data as unknown as Answer as never;
  };

async function ctxOf(orderId: string): Promise<ChangeContext> {
  const ctx = await changeContext(staff() as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}

type Made = {
  orderId: string;
  rentalId: string;
  start: Date;
  end: Date;
  product: string;
};

/** One bike of its own from `start` to `end`, booked (reserved) or kept a draft. */
async function made(
  start: Date,
  end: Date,
  status: "booked" | "draft",
): Promise<Made> {
  const [product, who] = await Promise.all([ownBike(), customer(shop)]);
  const saved = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: who,
    ...(status === "draft" ? { draft: true } : {}),
    lines: [{ productId: product, quantity: 1, start, end }],
    idempotencyKey: randomUUID(),
  });
  if (!saved.ok) throw new Error(`book: ${JSON.stringify(saved)}`);
  const orderId = saved.booking_id;
  const rentalId = sqlValue(
    `select id::text from platform.rentals where order_id = '${orderId}';`,
  );
  return { orderId, rentalId, start, end, product };
}

const orderTotal = (orderId: string) =>
  Number(
    sqlValue(
      `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status = 'open';`,
    ),
  );

/** Everything Extend or Add products could have written. */
function written(orderId: string): string {
  return sqlValue(`select json_build_object(
    'charges', (select coalesce(json_agg(json_build_object('id', c.id, 'status', c.status, 'total', c.total, 'deposit', c.deposit) order by c.id), '[]')
      from platform.order_charges c where c.order_id = '${orderId}'),
    'rentals', (select coalesce(json_agg(json_build_object('id', n.id, 'ends_at', n.ends_at) order by n.id), '[]')
      from platform.rentals n where n.order_id = '${orderId}'),
    'reservations', (select coalesce(json_agg(json_build_object('id', r.id, 'state', r.state, 'block', r.block_period) order by r.id), '[]')
      from platform.reservations r where r.booking_id = '${orderId}'),
    'blocks', (select coalesce(json_agg(json_build_object('id', b.id, 'period', b.period) order by b.id), '[]')
      from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id where r.booking_id = '${orderId}'),
    'audit', (select count(*) from platform.audit_events a where a.entity_id = '${orderId}')
  )::text;`);
}

/** Refused before anything was sent, nothing written. */
async function refusedUnwritten(o: Made, confirm: () => Promise<Confirmed>) {
  const before = { rows: written(o.orderId), total: orderTotal(o.orderId) };
  const confirmed = await confirm();
  expect({ confirmed, total: orderTotal(o.orderId) }).toEqual({
    confirmed: { sent: false, answer: { ok: false, reason: "total_changed" } },
    total: before.total,
  });
  expect(written(o.orderId)).toBe(before.rows);
}

/** Sent and taken: the order's open charges come to `total`. */
function landed(o: Made, confirmed: Confirmed, total: number) {
  expect(confirmed, JSON.stringify(confirmed)).toMatchObject({
    sent: true,
    answer: { ok: true },
  });
  expect(orderTotal(o.orderId)).toBe(total);
}

// ------------------------------------------------------------------ Extend

/** What the Extend dialog shows, and sends back on Confirm. */
async function previewExtend(o: Made, end: Date): Promise<ShownExtend> {
  const built = await extensionFor(await ctxOf(o.orderId), o.rentalId, end);
  if (!built.ok) throw new Error(JSON.stringify(built));
  return {
    periods: built.preview.periods.map((p) => p.total),
    total: built.preview.total,
  };
}
const confirmShownExtend = async (o: Made, end: Date, shown: ShownExtend) =>
  confirmExtend(await ctxOf(o.orderId), o.rentalId, end, shown, send());

describe("Extend: Confirm commits only the figures it showed", () => {
  // X0: nothing changed between the preview and Confirm.
  for (const t of twins) {
    const n = week();
    it(`X0: booked 2 days (฿600), extended a day, shown ฿300; nothing changed: ฿900 commits${t.label}`, async () => {
      const o = await made(day(n, t.d), day(n, t.d + 2), "booked");
      const end = day(n, t.d + 3);
      const shown = await previewExtend(o, end);
      expect(shown).toEqual({ periods: [thb(300)], total: thb(300) });
      landed(o, await confirmShownExtend(o, end, shown), thb(900));
    });
  }

  // X1: the list price changed before Confirm.
  for (const t of twins) {
    const n = week();
    it(`X1: booked 2 days, extended a day, shown ฿300; the list price goes to ฿350: total_changed, nothing written; previewed again ฿350, it commits${t.label}`, async () => {
      const o = await made(day(n, t.d), day(n, t.d + 2), "booked");
      const end = day(n, t.d + 3);
      const shown = await previewExtend(o, end);
      expect(shown.total).toBe(thb(300));
      await perDay(o.product, 350);
      await refusedUnwritten(o, () => confirmShownExtend(o, end, shown));
      const again = await previewExtend(o, end);
      expect(again.total).not.toBe(shown.total);
      landed(
        o,
        await confirmShownExtend(o, end, again),
        thb(600) + again.total,
      );
    });
  }

  // X2: a season on the added day only, saved before Confirm.
  for (const t of twins) {
    const n = week();
    it(`X2: booked 2 days, extended a day, shown ฿300; a +50% season on the added day: total_changed, nothing written; previewed again, it commits${t.label}`, async () => {
      const o = await made(day(n, t.d), day(n, t.d + 2), "booked");
      const end = day(n, t.d + 3);
      const shown = await previewExtend(o, end);
      const added = new Date(day(n, t.d + 2).getTime() + 7 * 3_600_000)
        .toISOString()
        .slice(0, 10);
      await seasonOn(o.product, 5000, added, added);
      await refusedUnwritten(o, () => confirmShownExtend(o, end, shown));
      const again = await previewExtend(o, end);
      expect(again.total).toBeGreaterThan(shown.total);
      landed(
        o,
        await confirmShownExtend(o, end, again),
        thb(600) + again.total,
      );
    });
  }
});

// ------------------------------------------------------------------ Add products

/** What Add products shows, and sends back on Confirm. */
async function previewAdd(o: Made, added: NewLine[]): Promise<ShownAdd> {
  const built = await additionFor(
    await ctxOf(o.orderId),
    shop.locationId,
    added,
  );
  if (!built.ok) throw new Error(JSON.stringify(built));
  return { total: built.total, deposit: built.deposit };
}
const confirmShownAdd = async (o: Made, added: NewLine[], shown: ShownAdd) =>
  confirmAdd(await ctxOf(o.orderId), shop.locationId, added, shown, randomUUID(), send());

describe("Add products: Confirm commits only the figures it showed", () => {
  const STATUSES = ["booked", "draft"] as const;

  // A0: nothing changed (add_to_order for a booked order, save_order for a draft).
  for (const status of STATUSES)
    for (const t of twins) {
      const n = week();
      it(`A0 (${status}): a second bike for the order's 2 days, shown ฿600; nothing changed: ฿1,200 commits${t.label}`, async () => {
        const o = await made(day(n, t.d), day(n, t.d + 2), status);
        const added = [
          {
            productId: await ownBike(),
            quantity: 1,
            start: o.start,
            end: o.end,
          },
        ];
        const shown = await previewAdd(o, added);
        expect(shown).toEqual({ total: thb(600), deposit: 0 });
        landed(o, await confirmShownAdd(o, added, shown), thb(1200));
      });
    }

  // A1: the added bike's list price changed before Confirm.
  for (const status of STATUSES)
    for (const t of twins) {
      const n = week();
      it(`A1 (${status}): a second bike shown ฿600; its list price goes to ฿350: total_changed, nothing written; previewed again ฿700, it commits${t.label}`, async () => {
        const o = await made(day(n, t.d), day(n, t.d + 2), status);
        const bike = await ownBike();
        const added = [
          { productId: bike, quantity: 1, start: o.start, end: o.end },
        ];
        const shown = await previewAdd(o, added);
        await perDay(bike, 350);
        await refusedUnwritten(o, () => confirmShownAdd(o, added, shown));
        const again = await previewAdd(o, added);
        expect(again).toEqual({ total: thb(700), deposit: 0 });
        landed(o, await confirmShownAdd(o, added, again), thb(1300));
      });
    }

  // A2: the deposit changed before Confirm, the total the same.
  for (const t of twins) {
    const n = week();
    it(`A2: per-vehicle deposit ฿2,000; a second bike shown ฿600 with ฿2,000; the deposit goes to ฿3,000: total_changed, nothing written; previewed again, ฿3,000 commits${t.label}`, async () => {
      await settings({ deposit_mode: "per_product", deposit_amount: "200000" });
      try {
        const o = await made(day(n, t.d), day(n, t.d + 2), "booked");
        const added = [
          {
            productId: await ownBike(),
            quantity: 1,
            start: o.start,
            end: o.end,
          },
        ];
        const shown = await previewAdd(o, added);
        expect(shown).toEqual({ total: thb(600), deposit: thb(2000) });
        await settings({
          deposit_mode: "per_product",
          deposit_amount: "300000",
        });
        await refusedUnwritten(o, () => confirmShownAdd(o, added, shown));
        const again = await previewAdd(o, added);
        expect(again).toEqual({ total: thb(600), deposit: thb(3000) });
        landed(o, await confirmShownAdd(o, added, again), thb(1200));
      } finally {
        await settings(NO_DEPOSIT);
      }
    });
  }

  // A6 (a service priced ฿0) is not here: save_product_pricing() refuses a
  // price of 0 (price_zero), so no product can be priced ฿0 (Mark, 15 Dec
  // 2026: drop it and say so).
});
