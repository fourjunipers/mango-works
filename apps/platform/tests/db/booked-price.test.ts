/**
 * The booked price for what stays (Mark, 24 Dec 2026). A bike the customer
 * didn't change keeps the price, the season, the discount and the VAT rate
 * it was booked at, in both directions, whatever the shop has changed since;
 * the coupon and the returning-customer discount are worked out again on
 * those booked prices. A bike that only gets longer pays today's price for
 * the added time alone. The deposit asked stays as booked. A draft keeps
 * today's prices.
 *
 * Each case previews, confirms and reads the stored lines again. A vehicle
 * and weeks of its own from 7 May 2029, and a twin one day earlier. ฿300 a
 * day unless it says otherwise. Amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { additionFor, changeContext, extensionFor, repriceBooking, type ChangeContext } from "@/lib/order-changes";
import { cancelFor } from "@/lib/cancel-rental";
import {
  confirmAdd,
  confirmCancel,
  confirmCoupon,
  confirmDates,
  confirmExtend,
  type ConfirmSend,
} from "@/lib/order-edit-confirm";
import { readOrderView } from "@/lib/order-data";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sql, sqlValue, type TestTenant } from "./helpers";
import { customer, name, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

let shop: TestTenant;
const DAY = 86_400_000;
const thb = (baht: number) => Math.round(baht * 100);
const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;

const W0 = Date.parse("2029-05-07T03:00:00Z");
let weeks = 0;
const week = (n = 2) => {
  const first = weeks;
  weeks += n;
  return first;
};
const monthsOn = (at: Date, m: number) =>
  new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + m, at.getUTCDate(), 3));
const day = (n: number, d: number) => new Date(W0 + (7 * n + d) * DAY);
const twins = [
  { label: "", d: 1 },
  { label: " (its twin a day earlier)", d: 0 },
];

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
/** An owner's own save, that must work. */
async function save(fn: string, args: Record<string, unknown>): Promise<string> {
  const { data, error } = await owner().rpc(fn as never, args as never);
  if (error) throw new Error(`${fn}: ${error.code} ${error.message}`);
  return data as unknown as string;
}
async function ctxOf(orderId: string): Promise<ChangeContext> {
  const ctx = await changeContext(staff() as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}
const priced = (productId: string, baht: number, period = "day") =>
  save("save_product_pricing", {
    p_product_id: productId,
    p_settings: { pricing_method: "per_period", price_amount: thb(baht), price_period: period },
  });
/** Its own list: what 1, 2, 3… days cost, in baht, and the last price for every day after. */
const listed = (productId: string, baht: number[]) =>
  save("save_product_pricing", {
    p_product_id: productId,
    p_settings: {
      pricing_method: "tiered",
      own_list: {
        hourly: null,
        days: Array.from({ length: 30 }, (_, i) => ({
          day: i + 1,
          value: thb(baht[Math.min(i, baht.length - 1)]),
          source: "anchor",
        })),
      },
    },
  });
const settings = (s: Record<string, unknown>) =>
  save("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: { returning_enabled: false, coupons_enabled: true, ...s },
  });
const gear = () =>
  save("create_general_product", {
    p_tenant_id: shop.id,
    p_type: "gear",
    p_name: name("Helmet"),
    p_track_units: false,
    p_quantities: [{ location_id: shop.locationId, quantity: 20 }],
  });
const dateOf = (at: Date) => new Date(at.getTime() + 7 * 3_600_000).toISOString().slice(0, 10);
const season = (productId: string, bp: number, from: Date, to: Date) =>
  save("save_price_rule", {
    p_tenant_id: shop.id,
    p_rule: {
      name: `Season ${randomUUID().slice(0, 8)}`,
      starts_on: dateOf(from),
      ends_on: dateOf(to),
      repeats_yearly: false,
      adjust_bp: bp,
      product_ids: [productId],
    },
  });
const endSeason = (id: string) =>
  save("save_price_rule", { p_tenant_id: shop.id, p_rule: { id, delete: true } });
async function coupon(o: { baht?: number; percent?: number; from?: number }) {
  const code = `BKD${randomUUID().slice(0, 6)}`.toUpperCase();
  await save("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: {
      code,
      ...(o.percent ? { kind: "percent", percent_bp: o.percent * 100 } : { kind: "fixed", amount: String(thb(o.baht!)) }),
      ...(o.from ? { min_spend: String(thb(o.from)) } : {}),
      channels: ["staff"],
    },
  });
  return code;
}

beforeAll(async () => {
  shop = await createTenant("booked-price", { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" });
  await settings({ deposit_mode: "none" });
}, 120_000);
afterAll(async () => deleteTenant(shop));

type Order = { id: string; product: string; rentals: string[] };
type Line = { start: Date; end: Date; parent?: number; productId?: string; quantity?: number };
async function booked(
  lines: Line[],
  o: { product?: string; as?: "draft" | "hold"; code?: string; setUp?: (productId: string) => Promise<unknown> } = {},
): Promise<Order> {
  const product = o.product ?? (await vehicle(shop, lines.length + 2)).id;
  if (o.setUp) await o.setUp(product);
  else if (!o.product) await priced(product, 300);
  const made = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    ...(o.code ? { couponCode: o.code } : {}),
    ...(o.as === "draft" ? { draft: true } : o.as === "hold" ? { hold: true } : {}),
    lines: lines.map((l) => ({ productId: product, quantity: 1, ...l })),
    idempotencyKey: randomUUID(),
  } as never);
  if (!made.ok) throw new Error(JSON.stringify(made));
  const rentals = sqlValue(
    `select string_agg(id::text, ',' order by position) from platform.rentals where order_id = '${made.booking_id}';`,
  ).split(",");
  return { id: made.booking_id, product, rentals };
}
const pay = async (o: Order, amount: number) =>
  expect(
    await call("record_payment", {
      p_payment: { order_id: o.id, amount, method: "cash", kind: "payment", idempotency_key: randomUUID() },
    }),
  ).toMatchObject({ ok: true });
/** What a rental's lines come to on the charges that stand, after their discounts, in baht. */
const costs = (o: Order, i: number) =>
  Number(
    sqlValue(`select coalesce(sum(l.amount), 0) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id
      where c.order_id = '${o.id}' and c.status <> 'void' and l.rental_id = '${o.rentals[i]}';`),
  ) / 100;
const total = (o: Order) =>
  Number(sqlValue(`select coalesce(sum(total), 0) from platform.order_charges where order_id = '${o.id}' and status <> 'void';`)) / 100;
async function deposit(o: Order) {
  const read = await readOrderView(shop.id, o.id, staff() as never);
  if (!read.ok) throw new Error(JSON.stringify(read));
  return read.deposits.required_total / 100;
}
async function cancel(o: Order, i: number) {
  const built = await cancelFor(await ctxOf(o.id), o.rentals[i]);
  if (!built.ok) throw new Error(JSON.stringify(built));
  const done = await confirmCancel(await ctxOf(o.id), o.rentals[i], built.shown, send);
  expect(done.answer, JSON.stringify(done.answer)).toMatchObject({ ok: true });
  expect(built.shown.total, "New total is what the order then comes to").toBe(thb(total(o)));
  expect(built.shown.deposit.after, "and its deposit").toBe(thb(await deposit(o)));
  return built.shown;
}
async function move(o: Order, i: number, start: Date, end: Date) {
  const dates = new Map([[o.rentals[i], { start, end }]]);
  const built = await repriceBooking(await ctxOf(o.id), { dates });
  if (!built.ok) throw new Error(JSON.stringify(built));
  const { pricedAs, total: now, was } = built.repriced;
  const shown = { pricedAs, total: now, was, couponOff: false };
  const done = await confirmDates(await ctxOf(o.id), dates, new Map(), shown, send);
  expect(done.answer, JSON.stringify(done.answer)).toMatchObject({ ok: true });
  expect(now, "the total shown is what the order then comes to").toBe(thb(total(o)));
}
async function putOn(o: Order, code: string) {
  const built = await repriceBooking(await ctxOf(o.id), { couponCode: code });
  if (!built.ok) throw new Error(JSON.stringify(built));
  const { pricedAs, total: now, was, coupon: c } = built.repriced;
  return confirmCoupon(await ctxOf(o.id), code, { pricedAs, total: now, was, applied: Boolean(c) }, send);
}
async function added(o: Order, line: Line) {
  const lines = [{ productId: o.product, quantity: 1, start: line.start, end: line.end }];
  const built = await additionFor(await ctxOf(o.id), shop.locationId, lines);
  if (!built.ok) throw new Error(JSON.stringify(built));
  const shown = { total: built.total, deposit: built.deposit };
  expect(
    await confirmAdd(await ctxOf(o.id), shop.locationId, lines, shown as never, randomUUID(), send as never),
  ).toMatchObject({ answer: { ok: true } });
  o.rentals.push(
    sqlValue(`select id from platform.rentals where order_id = '${o.id}' order by position desc limit 1;`),
  );
}
/** VAT 7% or 10% on top of the prices, or in them, as the shop's own rate. */
const vat = async (rateBp: number, inclusive: boolean) => {
  const profile = await save("save_tax_profile", {
    p_tenant_id: shop.id,
    p_profile: { name: name(`VAT ${rateBp}`), rate_bp: rateBp },
  });
  await settings({ tax_inclusive: inclusive, default_tax_profile_id: profile });
};
const noVat = () => settings({ tax_inclusive: true, default_tax_profile_id: null });

/** ฿ paid of the whole: none, a part, all. */
const payments = [
  { label: "nothing paid", part: 0 },
  { label: "a part paid", part: 0.4 },
  { label: "all paid", part: 1 },
];
const payPart = async (o: Order, part: number) => {
  if (part) await pay(o, Math.round(thb(total(o)) * part));
};

describe("a bike is canceled: the one that stays keeps its booked price", () => {
  for (const t of twins)
    for (const p of payments) {
      const label = `, ${p.label}${t.label}`;

      it(`2b: 10 days at ฿300, the price goes to ฿350 or to ฿250: A stays ฿3,000${label}`, async () => {
        for (const now of [350, 250]) {
          const n = week();
          const o = await booked([
            { start: day(n, t.d), end: day(n, t.d + 10) },
            { start: day(n, t.d), end: day(n, t.d + 1) },
          ]);
          await payPart(o, p.part);
          await priced(o.product, now);
          expect(await cancel(o, 1)).toMatchObject({ before: thb(3300), total: thb(3000), changed: [] });
          expect(costs(o, 0)).toBe(3000);
        }
      });

      it(`the other way round: A canceled, B's day stays ฿300${label}`, async () => {
        const n = week();
        const o = await booked([
          { start: day(n, t.d), end: day(n, t.d + 10) },
          { start: day(n, t.d), end: day(n, t.d + 1) },
        ]);
        await payPart(o, p.part);
        await priced(o.product, 350);
        expect(await cancel(o, 0)).toMatchObject({ total: thb(300), changed: [] });
        expect(costs(o, 1)).toBe(300);
      });

      it(`2a and the price rise: the ฿200 coupon comes off the booked price, A ฿800 to ฿900${label}`, async () => {
        const n = week();
        const d = { start: day(n, t.d), end: day(n, t.d + 3) };
        const o = await booked([d, d], { code: await coupon({ baht: 200, from: 1500 }) });
        await payPart(o, p.part);
        await priced(o.product, 350);
        expect(await cancel(o, 1)).toMatchObject({
          before: thb(1600),
          total: thb(900),
          couponOff: "off",
          changed: [{ rentalId: o.rentals[0], before: thb(800), after: thb(900), why: ["coupon_off"] }],
        });
      });

      it(`a +20% season made after the booking stays out; one there at booking stays in after it is gone${label}`, async () => {
        const n = week();
        const d = { start: day(n, t.d), end: day(n, t.d + 3) };
        const o = await booked([d, d]);
        await payPart(o, p.part);
        await season(o.product, 2000, d.start, d.end);
        expect(await cancel(o, 1)).toMatchObject({ total: thb(900), changed: [] });

        let was = "";
        const inIt = await booked([d, d], {
          setUp: async (id) => {
            await priced(id, 300);
            was = await season(id, 2000, d.start, d.end);
          },
        });
        expect(total(inIt)).toBe(2160);
        await payPart(inIt, p.part);
        await endSeason(was);
        expect(await cancel(inIt, 1)).toMatchObject({ total: thb(1080), changed: [] });
      });

      it(`monthly, 3 months at ฿9,000, now ฿9,500: A stays ฿27,000${label}`, async () => {
        const n = week(14);
        const d = { start: day(n, t.d), end: monthsOn(day(n, t.d), 3) };
        const o = await booked([d, d], { setUp: (id) => priced(id, 9000, "month") });
        await payPart(o, p.part);
        await priced(o.product, 9500, "month");
        expect(await cancel(o, 1)).toMatchObject({ total: thb(27000), changed: [] });
        expect(costs(o, 0)).toBe(27000);
      });

      it(`A made shorter at ฿350 keeps that price at the next change${label}`, async () => {
        const n = week();
        const d = { start: day(n, t.d), end: day(n, t.d + 4) };
        const o = await booked([d, d]);
        await payPart(o, p.part);
        await priced(o.product, 350);
        await move(o, 0, d.start, day(n, t.d + 3));
        expect([costs(o, 0), costs(o, 1)], "B's dates didn't move").toEqual([1050, 1200]);
        await priced(o.product, 400);
        expect(await cancel(o, 1)).toMatchObject({ total: thb(1050), changed: [] });
      });

      it(`A's two helmets, one free: ฿50 a day stays, the free one stays free${label}`, async () => {
        const n = week();
        const d = { start: day(n, t.d), end: day(n, t.d + 3) };
        const helmet = await gear();
        await priced(helmet, 50);
        const o = await booked([d, d, { ...d, productId: helmet, quantity: 2, parent: 0 }], {
          setUp: async (id) => {
            await priced(id, 300);
            await save("save_product_extras", {
              p_tenant_id: shop.id,
              p_product_id: id,
              p_extras: [{ extra_product_id: helmet, included_quantity: 1 }],
            });
          },
        });
        expect([costs(o, 0), costs(o, 1), costs(o, 2)]).toEqual([900, 900, 150]);
        await payPart(o, p.part);
        await priced(helmet, 80);
        await priced(o.product, 350);
        expect(await cancel(o, 1)).toMatchObject({ total: thb(1050), changed: [] });
        expect([costs(o, 0), costs(o, 2)]).toEqual([900, 150]);
      });

      it(`VAT 7% at booking, 10% now, in the price or on top: A keeps its 7%${label}`, async () => {
        for (const inclusive of [true, false]) {
          const n = week();
          const d = { start: day(n, t.d), end: day(n, t.d + 3) };
          try {
            await vat(700, inclusive);
            const o = await booked([d, d]);
            await payPart(o, p.part);
            await vat(1000, inclusive);
            const left = inclusive ? 900 : 963;
            expect(await cancel(o, 1)).toMatchObject({ total: thb(left), changed: [] });
            expect(
              sqlValue(`select string_agg(distinct l.tax_rate_bp::text, ',') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id
                where c.order_id = '${o.id}' and c.status <> 'void' and l.kind = 'period';`),
            ).toBe("700");
          } finally {
            await noVat();
          }
        }
      });

      it(`฿0 lines: a helmet included at booking stays ฿0 and a paid one ฿150, whatever is included now${label}`, async () => {
        const n = week();
        const d = { start: day(n, t.d), end: day(n, t.d + 3) };
        const [free, paid] = [await gear(), await gear()];
        await priced(free, 50);
        await priced(paid, 50);
        const included = (bike: string, helmet: string) =>
          save("save_product_extras", {
            p_tenant_id: shop.id,
            p_product_id: bike,
            p_extras: [{ extra_product_id: helmet, included_quantity: 1 }],
          });
        const o = await booked(
          [d, d, { ...d, productId: free, parent: 0 }, { ...d, productId: paid, parent: 0 }],
          {
            setUp: async (id) => {
              await priced(id, 300);
              await included(id, free);
            },
          },
        );
        expect(total(o)).toBe(1950);
        await payPart(o, p.part);
        await included(o.product, paid);
        expect(await cancel(o, 1)).toMatchObject({ total: thb(1050), changed: [] });
        expect([costs(o, 0), costs(o, 2), costs(o, 3)]).toEqual([900, 0, 150]);
      });

      it(`the bike has no price any more: A stays ฿900; a day longer can't be priced${label}`, async () => {
        const n = week();
        const d = { start: day(n, t.d), end: day(n, t.d + 3) };
        for (const how of ["price taken off", "never set", "never set, 10% off"]) {
          const off = how.endsWith("off") && how.startsWith("never");
          const o = await booked([d, d], off ? { code: await coupon({ percent: 10 }) } : {});
          await payPart(o, p.part);
          if (how.startsWith("never")) sql(`delete from platform.product_pricing where product_id = '${o.product}';`);
          else await save("save_product_pricing", { p_product_id: o.product, p_settings: { pricing_method: null } });
          const dates = new Map([[o.rentals[0], { start: d.start, end: day(n, t.d + 4) }]]);
          expect(await repriceBooking(await ctxOf(o.id), { dates })).toMatchObject({ ok: false, reason: "cant_be_priced" });
          expect(await cancel(o, 1), how).toMatchObject({ total: thb(off ? 810 : 900), changed: [] });
        }
      });

      it(`booked free with a 100% coupon: ฿0 stays ฿0 when the price goes up${label}`, async () => {
        const n = week();
        const d = { start: day(n, t.d), end: day(n, t.d + 3) };
        const o = await booked([d, d], { code: await coupon({ percent: 100 }) });
        expect(total(o)).toBe(0);
        await priced(o.product, 350);
        expect(await cancel(o, 1)).toMatchObject({ before: 0, total: 0, changed: [] });
        expect(costs(o, 0)).toBe(0);
      });

      it(`two cancels in a row, the price moving before each: A stays ฿900; B booked again costs today's price${label}`, async () => {
        const n = week();
        const d = { start: day(n, t.d), end: day(n, t.d + 3) };
        const o = await booked([d, d, d]);
        await payPart(o, p.part);
        await priced(o.product, 350);
        expect(await cancel(o, 2)).toMatchObject({ total: thb(1800), changed: [] });
        await priced(o.product, 400);
        expect(await cancel(o, 1)).toMatchObject({ total: thb(900), changed: [] });
        await added(o, d);
        expect([costs(o, 0), costs(o, 3), total(o)]).toEqual([900, 1200, 2100]);
        await priced(o.product, 450);
        expect(await cancel(o, 3), "and canceled again").toMatchObject({ total: thb(900), changed: [] });
      });
    }
});

describe("the deposit asked stays as booked", () => {
  for (const t of twins)
    for (const p of payments)
      it(`฿2,000 a bike, now ฿3,000: A is asked ฿2,000; one for the order and 20% stay too, ${p.label}${t.label}`, async () => {
        const n = week();
        const d = { start: day(n, t.d), end: day(n, t.d + 3) };
        try {
          // A percentage is asked once, on the booking's charge: with money on
          // that charge it stays as it was asked (deposits_required()).
          for (const c of [
            { was: { deposit_mode: "per_product", deposit_amount: String(thb(2000)) }, asked: [4000, 2000] },
            { was: { deposit_mode: "fixed_per_order", deposit_amount: String(thb(2500)) }, asked: [2500, 2500] },
            { was: { deposit_mode: "percent_of_order", deposit_percent_bp: 2000 }, asked: [360, p.part ? 360 : 180] },
          ]) {
            await settings(c.was);
            const o = await booked([d, d]);
            await payPart(o, p.part);
            await settings({ deposit_mode: "per_product", deposit_amount: String(thb(3000)) });
            const shown = await cancel(o, 1);
            expect([shown.deposit.before / 100, shown.deposit.after / 100], c.was.deposit_mode).toEqual(c.asked);
          }
        } finally {
          await settings({ deposit_mode: "none" });
        }
      });
});

describe("a coupon put on later comes off the booked price", () => {
  for (const t of twins) {
    it(`held at ฿3,000, the price now ฿350: 10% off is ฿300, ฿2,700; no coupon once it is booked${t.label}`, async () => {
      const n = week();
      const o = await booked([{ start: day(n, t.d), end: day(n, t.d + 10) }], { as: "hold" });
      await priced(o.product, 350);
      const code = await coupon({ percent: 10 });
      expect(await putOn(o, code)).toMatchObject({ answer: { ok: true } });
      expect(total(o)).toBe(2700);

      const sure = await booked([{ start: day(n, t.d), end: day(n, t.d + 10) }]);
      expect(await putOn(sure, code)).toMatchObject({ answer: { ok: false, reason: "not_editable" } });
      expect(total(sure)).toBe(3000);
    });

    it(`a draft keeps today's price: ฿3,500, with 10% off ฿3,150${t.label}`, async () => {
      const n = week();
      const o = await booked([{ start: day(n, t.d), end: day(n, t.d + 10) }], { as: "draft" });
      await priced(o.product, 350);
      expect(await putOn(o, await coupon({ percent: 10 }))).toMatchObject({ answer: { ok: true } });
      expect(total(o)).toBe(3150);
    });
  }
});

describe("Change dates before the pickup", () => {
  for (const t of twins)
    for (const p of payments) {
      const label = `, ${p.label}${t.label}`;

      it(`10 days at ฿300 made 11, now ฿350 (or ฿250): ฿3,350 (฿3,250); another bike keeps its price${label}`, async () => {
        for (const now of [350, 250]) {
          const n = week();
          const d = { start: day(n, t.d), end: day(n, t.d + 10) };
          const o = await booked([d, d]);
          await payPart(o, p.part);
          await priced(o.product, now);
          await move(o, 0, d.start, day(n, t.d + 11));
          expect([costs(o, 0), costs(o, 1)]).toEqual([3000 + now, 3000]);
          await priced(o.product, 400);
          await move(o, 0, d.start, day(n, t.d + 12));
          expect(costs(o, 0), "and one more, now ฿400").toBe(3400 + now);
          expect(await cancel(o, 1)).toMatchObject({ total: thb(3400 + now), changed: [] });
        }
      });

      it(`moved or shorter goes by today's price: ฿3,500 and ฿3,150${label}`, async () => {
        const n = week();
        const d = { start: day(n, t.d), end: day(n, t.d + 10) };
        const o = await booked([d]);
        await payPart(o, p.part);
        await priced(o.product, 350);
        await move(o, 0, day(n, t.d + 1), day(n, t.d + 11));
        expect(costs(o, 0)).toBe(3500);
        await move(o, 0, day(n, t.d + 1), day(n, t.d + 10));
        expect(costs(o, 0)).toBe(3150);
      });

      it(`3 months at ฿9,000 made 4, now ฿9,500: only the added month is ฿9,500${label}`, async () => {
        const n = week(20);
        const start = day(n, t.d);
        const o = await booked([{ start, end: monthsOn(start, 3) }], { setUp: (id) => priced(id, 9000, "month") });
        expect(costs(o, 0)).toBe(27000);
        await payPart(o, p.part);
        await priced(o.product, 9500, "month");
        await move(o, 0, start, monthsOn(start, 4));
        expect(costs(o, 0)).toBe(36500);
      });
    }
});

describe("the added time is the list's longer rental less its shorter one", () => {
  // A list that gets cheaper by the day: 1 day ฿400, 3 days ฿900 (฿300
  // each), 7 days ฿1,400 (฿200 each).
  const list = [400, 700, 900, 1100, 1250, 1350, 1400];
  type Out = Order & { start: Date };
  /** Handed over an hour ago, for `long`. */
  async function handedOver(long: number, early: number, setUp: (id: string) => Promise<unknown>): Promise<Out> {
    const start = new Date(Date.now() - 3_600_000 - early * 60_000);
    const o = await booked([{ start, end: new Date(start.getTime() + long) }], { setUp });
    expect(await call("pick_up", { p_order_id: o.id })).toMatchObject({ ok: true });
    sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${o.id}';`);
    return { ...o, start };
  }
  async function extend(o: Out, long: number) {
    const end = new Date(o.start.getTime() + long);
    const built = await extensionFor(await ctxOf(o.id), o.rentals[0], end);
    if (!built.ok) throw new Error(JSON.stringify(built));
    const shown = { total: built.preview.total, periods: built.preview.periods.map((x) => x.total) };
    expect(await confirmExtend(await ctxOf(o.id), o.rentals[0], end, shown, send)).toMatchObject({ answer: { ok: true } });
  }
  for (const t of twins) {
    it(`Extend (the bike is out) and Change dates ask the same: 3 days ฿900, made 5: ฿350 more${t.label}`, async () => {
      const n = week();
      const o = await booked([{ start: day(n, t.d), end: day(n, t.d + 3) }], { setUp: (id) => listed(id, list) });
      expect(costs(o, 0)).toBe(900);
      await move(o, 0, day(n, t.d), day(n, t.d + 5));
      expect(costs(o, 0)).toBe(1250);

      const out = await handedOver(3 * DAY, t.d, (id) => listed(id, list));
      await extend(out, 5 * DAY);
      expect(costs(out, 0)).toBe(1250);
    });

    it(`Extend, the bike out: 10 days at ฿300 made 11, now ฿350: ฿3,350${t.label}`, async () => {
      const o = await handedOver(10 * DAY, t.d, (id) => priced(id, 300));
      await priced(o.product, 350);
      await extend(o, 11 * DAY);
      expect(costs(o, 0)).toBe(3350);
    });

    it(`Extend by the month: 40 days are 2 months at ฿9,000, now ฿9,500: 50 days cost nothing more, 70 days one month at ฿9,500, ฿27,500${t.label}`, async () => {
      const o = await handedOver(40 * DAY, t.d, (id) => priced(id, 9000, "month"));
      expect(costs(o, 0)).toBe(18000);
      await priced(o.product, 9500, "month");
      await extend(o, 50 * DAY);
      expect(costs(o, 0)).toBe(18000);
      await extend(o, 70 * DAY);
      expect(costs(o, 0)).toBe(27500);
    });
  }
});
