/**
 * Issue 206 (Mark, 14 Dec 2026): Prorated counts the season on every path.
 * Moved out of charge-rules-callers.test.ts (PR 218) to keep its CI shard
 * short; the setup below is that file's, cut to what these tests use. End to
 * end on the local stack: swapFor() priced from real rows, the swap stored
 * by swap_rental_unit(), Extend, the late charge and an early return read
 * after it. Its own shop, bikes and seasons; each booking at a fixed offset
 * from now.
 *
 * Shop: Bangkok (UTC+7, no daylight saving). Amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  changeContext,
  earlyReturnFor,
  extensionFor,
  lateChargeFor,
  swapFor,
  type ChangeContext,
} from "@/lib/order-changes";
import { nowSent } from "@/lib/order-change-rules";
import { bookAsStaff, type StaffBooking, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import { customer, name, vehicle, answer, pickUpEnded } from "./order-status";

vi.setConfig({ testTimeout: 90_000 });

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const BANGKOK = 7 * HOUR;
const thb = (baht: number) => baht * 100;

let shop: TestTenant;

type Member = "owner" | "staff";
const db = (who: Member) => shop.members[who].db;

beforeAll(async () => {
  shop = await createTenant("prorated206", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
}, 120_000);
afterAll(async () => deleteTenant(shop));

function run(statement: string) {
  const done = sql(statement);
  if (done.failed) throw new Error(done.failed);
  return done.out;
}

/** The shop's settings, written straight (save_order_settings() has its own tests in CR2). */
function setShop(values: {
  grace?: number;
  dayCounting?: "periods_24h" | "calendar_days";
  lateHourly?: boolean;
  changePrice?: boolean;
  waive?: boolean;
}) {
  const tenant: string[] = [];
  if (values.grace !== undefined) tenant.push(`late_return_grace_minutes = ${values.grace}`);
  if (values.changePrice !== undefined) tenant.push(`staff_can_change_price = ${values.changePrice}`);
  if (values.waive !== undefined) tenant.push(`staff_can_waive_late_charge = ${values.waive}`);
  if (tenant.length > 0)
    run(`update platform.tenants set ${tenant.join(", ")} where id = '${shop.id}';`);
  if (values.dayCounting !== undefined || values.lateHourly !== undefined) {
    run(`
      insert into platform.pricing_settings (tenant_id, currency, day_counting, late_hourly)
      values ('${shop.id}', 'THB', '${values.dayCounting ?? "periods_24h"}', ${values.lateHourly ?? false})
      on conflict (tenant_id) do update
      set day_counting = coalesce(${values.dayCounting === undefined ? "null" : `'${values.dayCounting}'`}, platform.pricing_settings.day_counting),
          late_hourly = coalesce(${values.lateHourly === undefined ? "null" : values.lateHourly}, platform.pricing_settings.late_hourly);`);
  }
}

beforeEach(() => {
  setShop({
    grace: 0,
    dayCounting: "periods_24h",
    lateHourly: false,
    changePrice: true,
    waive: true,
  });
  run(`
    insert into platform.pricing_settings (tenant_id, currency, deposit_mode)
    values ('${shop.id}', 'THB', 'none')
    on conflict (tenant_id) do update set deposit_mode = 'none';`);
  run(`update platform.tenants set staff_can_edit_return_time = true where id = '${shop.id}';`);
});

type Line = { product: string; start: Date; end: Date; quantity?: number; parent?: number };

/** An order at the counter, priced and stored as New order does. */
async function book(
  lines: Line[],
  more: {
    by?: Member;
    discountBp?: number;
    discountAmount?: number;
    priceChange?: number;
  } = {},
) {
  const booking: StaffBooking = {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    lines: lines.map((l) => ({
      productId: l.product,
      start: l.start,
      end: l.end,
      quantity: l.quantity ?? 1,
      ...(l.parent === undefined ? {} : { parent: l.parent }),
    })),
    ...(more.discountBp || more.discountAmount
      ? {
          discounts: [
            {
              id: "staff",
              source: "staff" as const,
              lines: ["0"],
              ...(more.discountBp
                ? { percentBp: more.discountBp }
                : { amount: BigInt(more.discountAmount!) }),
            },
          ],
        }
      : {}),
    ...(more.priceChange !== undefined
      ? { priceChanges: [{ line: 0, amount: BigInt(more.priceChange), reason: "Regular" }] }
      : {}),
    idempotencyKey: randomUUID(),
  };
  const answer = await bookAsStaff(db(more.by ?? "owner") as unknown as StaffDb, shop.id, booking);
  if (!answer.ok) throw new Error(`book: ${JSON.stringify(answer)}`);
  return {
    orderId: answer.booking_id,
    rentalIds: answer.lines.flatMap((l) => l.rental_ids),
  };
}

async function ctxOf(orderId: string, who: Member = "staff"): Promise<ChangeContext> {
  const ctx = await changeContext(db(who) as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}

async function call(fn: string, args: Record<string, unknown>, who: Member = "staff") {
  const { data, error } = await db(who).rpc(fn as never, { p_tenant_id: shop.id, ...args } as never);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as unknown as { ok: boolean; reason?: string } & Record<string, unknown>;
}

/** Picked up, as if at the booked start. */
async function pickUp(orderId: string) {
  // Through pickUpEnded(): its booked time may be over.
  const picked = await answer(pickUpEnded(shop.members.owner.db, shop, orderId));
  expect(picked, `pick up ${JSON.stringify(picked)}`).toMatchObject({ ok: true });
  run(`update platform.rentals set picked_up_at = starts_at where order_id = '${orderId}';`);
}

type ChargeRow = { id: string; kind: string; status: string; total: number; snapshot: Record<string, unknown> };
function charges(orderId: string): ChargeRow[] {
  return JSON.parse(
    run(
      `select coalesce(json_agg(json_build_object('id', id, 'kind', kind, 'status', status, 'total', total, 'snapshot', snapshot) order by seq), '[]') from platform.order_charges where order_id = '${orderId}';`,
    ),
  ) as ChargeRow[];
}

describe("issue 206: Prorated counts the season on every path", () => {
  async function perDay(baht: number, units: number) {
    const made = await vehicle(shop, units);
    const priced = await db("owner").rpc("save_product_pricing", {
      p_product_id: made.id,
      p_settings: { pricing_method: "per_period", price_amount: thb(baht), price_period: "day" } as never,
    });
    if (priced.error) throw new Error(priced.error.message);
    return made;
  }

  beforeAll(async () => {
    const { data, error } = await db("owner").rpc("save_order_settings", {
      p_tenant_id: shop.id,
      p_settings: {
        swap_options: ["remainder", "prorated", "no_charge", "manual"],
        swap_default: "remainder",
        swap_keep_discount: false,
      } as never,
    });
    if (error || !(data as { ok?: boolean } | null)?.ok) throw new Error(error?.message ?? JSON.stringify(data));
  });

  const freeUnit = (product: string, from: Date, to: Date) =>
    run(
      `select u.id from platform.units u where u.product_id = '${product}' and u.status = 'active' and not exists (select 1 from platform.unit_blocks b where b.unit_id = u.id and b.period && tstzrange('${from.toISOString()}', '${to.toISOString()}')) order by u.id limit 1;`,
    );

  /**
   * `more.product` for two days (or `more.days`; `discountBp` off), picked up
   * an hour ago (or at `more.start`), swapped now (or at `more.at`) to `to`.
   */
  async function swappedTo(
    to: string,
    option: "remainder" | "prorated" | "no_charge" | "manual",
    more: {
      manualExtra?: number;
      discountBp?: number;
      priceChange?: number;
      /** Days booked (2 by default). */
      days?: number;
      /** When it was picked up (an hour ago by default) and when the swap is. */
      start?: Date;
      at?: Date;
      /** The booked product. */
      product: string;
    },
  ) {
    const start = more.start ?? new Date(Date.now() - HOUR);
    const end = new Date(start.getTime() + (more.days ?? 2) * DAY);
    const o = await book([{ product: more.product, start, end }], {
      discountBp: more.discountBp,
      priceChange: more.priceChange,
    });
    await pickUp(o.orderId);
    const when = more.at ?? nowSent();
    const built = await swapFor(await ctxOf(o.orderId, "owner"), o.rentalIds[0], when, {
      unitId: freeUnit(to, when, end),
      option,
      ...(option === "manual" ? { manualExtra: more.manualExtra ?? 0, manualReason: "Agreed" } : {}),
      leftover: "credit",
      repair: false,
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call(
      "swap_rental_unit",
      { p_order_id: o.orderId, p_rental_id: o.rentalIds[0], p_request: built.request },
      "owner",
    );
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    return { o, start, end, preview: built.preview };
  }

  const swapCharges = (orderId: string) => charges(orderId).filter((c) => c.kind === "swap").length;

  async function addedDay(o: { orderId: string; rentalIds: string[] }, end: Date) {
    const built = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(end.getTime() + DAY));
    if (!built.ok) throw new Error(JSON.stringify(built));
    return built.preview.total;
  }

  async function lateDay(o: { orderId: string; rentalIds: string[] }, end: Date) {
    const built = await lateChargeFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(end.getTime() + 30 * MIN));
    if (!built.ok) throw new Error(JSON.stringify(built));
    return built.preview.amount;
  }

  type SwapOptionName = "remainder" | "prorated" | "no_charge" | "manual";
  /** This block's swap settings (all four options, Remainder, the discount not kept), `more` changed. */
  async function swapSettings(
    more: { swap_options?: SwapOptionName[]; swap_default?: SwapOptionName; swap_keep_discount?: boolean } = {},
  ) {
    const { data, error } = await db("owner").rpc("save_order_settings", {
      p_tenant_id: shop.id,
      p_settings: {
        swap_options: ["remainder", "prorated", "no_charge", "manual"],
        swap_default: "remainder",
        swap_keep_discount: false,
        ...more,
      } as never,
    });
    if (error || !(data as { ok?: boolean } | null)?.ok) throw new Error(error?.message ?? JSON.stringify(data));
  }

  /** A swap of the rental now (or at `at`) to a free unit of `to`; the preview and the new line's amount. */
  async function swapNow(
    first: { o: { orderId: string; rentalIds: string[] }; end: Date },
    to: string,
    option: "remainder" | "prorated" | "no_charge" | "manual",
    more: { manualExtra?: number; at?: Date } = {},
  ) {
    const when = more.at ?? nowSent();
    const built = await swapFor(await ctxOf(first.o.orderId, "owner"), first.o.rentalIds[0], when, {
      unitId: freeUnit(to, when, first.end),
      option,
      ...(option === "manual" ? { manualExtra: more.manualExtra ?? 0, manualReason: "Agreed" } : {}),
      leftover: "credit",
      repair: false,
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call(
      "swap_rental_unit",
      { p_order_id: first.o.orderId, p_rental_id: first.o.rentalIds[0], p_request: built.request },
      "owner",
    );
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    const line = Number(
      run(
        `select l.amount from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${first.o.orderId}' and c.kind = 'swap' and l.kind = 'period' and l.period_start = '${when.toISOString()}';`,
      ),
    );
    return { preview: built.preview, line };
  }


  let p300: { id: string; units: string[] };
  let p500: { id: string; units: string[] };
  let cheap: { id: string; units: string[] };
  let oldUp: { id: string; units: string[] };
  let oldDown: { id: string; units: string[] };
  let newUp: { id: string; units: string[] };
  let newDown: { id: string; units: string[] };
  let cheapUp: { id: string; units: string[] };
  /** Minor units of an amount in baht with satang (thb() of a decimal can carry float noise). */
  const sat = (baht: number) => Math.round(baht * 100);
  /** Bangkok's calendar date of `t`, n days on. */
  const dateOf = (t: number, n: number) => new Date(t + BANGKOK + n * DAY).toISOString().slice(0, 10);

  async function seasonOn(productId: string, bp: number, from: string, to: string) {
    const { error } = await db("owner").rpc("save_price_rule", {
      p_tenant_id: shop.id,
      p_rule: {
        name: name("Season"),
        starts_on: from,
        ends_on: to,
        repeats_yearly: false,
        adjust_bp: bp,
        product_ids: [productId],
      } as never,
    });
    if (error) throw new Error(error.message);
  }

  /** A new ฿`baht`-a-day bike with a one-year-only season of `bp` from `from` to `to` (Bangkok dates). */
  async function seasoned(baht: number, units: number, bp: number, from = dateOf(Date.now(), -5), to = dateOf(Date.now(), 12)) {
    const made = await perDay(baht, units);
    await seasonOn(made.id, bp, from, to);
    return made;
  }

  beforeAll(async () => {
    // Each season covers every rental below, its Extends and a day late.
    p300 = await perDay(300, 64);
    p500 = await perDay(500, 34);
    cheap = await perDay(200, 4);
    oldUp = await seasoned(300, 28, 2000);
    oldDown = await seasoned(300, 10, -2000);
    newUp = await seasoned(500, 36, 2000);
    newDown = await seasoned(500, 16, -2000);
    cheapUp = await seasoned(200, 8, 2000);
  });

  /** The one swap charge's period line (an order with one swap). */
  const swapLine = (orderId: string) =>
    Number(
      run(
        `select l.amount from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${orderId}' and c.kind = 'swap' and l.kind = 'period';`,
      ),
    );

  /** A 3-day booking of `from`, `discountBp` off, picked up `day` - 1 days and an hour ago, swapped now to `to`. */
  const onDay = (day: 1 | 2 | 3, from: string, to: string, discountBp?: number, option: "prorated" | "remainder" = "prorated") =>
    swappedTo(to, option, {
      days: 3,
      product: from,
      start: new Date(Date.now() - (day - 1) * DAY - HOUR),
      discountBp,
    });

  // The grid: a 3-day booking swapped by Prorated on day 2 (one day left),
  // its day-1 twin (two days left) and the last charged day (day 3, whose
  // later days carry the day-2 twin's figure). `u2`/`u1` are the swap's own
  // unused part on day 2 and day 1, the same as before #206 on every row.
  // `later` is Extend 1 day and a day late after day 2, day 1 and day 3, and
  // the dialog's later day on day 3. Each row runs with the shop keeping the
  // customer's discount and not: Prorated is never discounted, so both are
  // the same. "pin" rows are what they were before #206.
  const n = (x: () => { id: string }) => () => x().id;
  for (const [what, from, to, discountBp, d2, d1, later, u2, u1] of [
    ["+20% on the new bike, no discount (not ฿500, ฿1,000; ฿516.67)", n(() => p300), n(() => newUp), 0, 600, 1200, 600, 300, 600],
    ["+20% on the new bike, 10% off (not ฿470, ฿940; ฿491.67)", n(() => p300), n(() => newUp), 1000, 570, 1140, 575, 270, 540],
    ["−20% on the new bike, no discount (a pin: capped at the line's price)", n(() => p300), n(() => newDown), 0, 400, 800, 400, 300, 600],
    ["−20% on the new bike, 10% off (not ฿400, ฿800; ฿400)", n(() => p300), n(() => newDown), 1000, 370, 740, 362.5, 270, 540],
    ["+20% on the old bike, no discount (a pin: capped at the line's price)", n(() => oldUp), n(() => p500), 0, 500, 1000, 500, 360, 720],
    ["+20% on the old bike, 10% off (not ฿500, ฿1,000; ฿500)", n(() => oldUp), n(() => p500), 1000, 464, 928, 464, 324, 648],
    ["−20% on the old bike, no discount (not ฿440, ฿880; ฿440)", n(() => oldDown), n(() => p500), 0, 500, 1000, 500, 240, 480],
    ["+20% on both bikes, no discount (not ฿560, ฿1,120; ฿566.67)", n(() => oldUp), n(() => newUp), 0, 600, 1200, 600, 360, 720],
    ["+20% on both bikes, 10% off (not ฿524, ฿1,048; ฿536.67)", n(() => oldUp), n(() => newUp), 1000, 564, 1128, 570, 324, 648],
    ["no season, no discount (a pin)", n(() => p300), n(() => p500), 0, 500, 1000, 500, 300, 600],
    ["no season, 10% off (a pin)", n(() => p300), n(() => p500), 1000, 470, 940, 470, 270, 540],
  ] as const) {
    for (const keep of [false, true]) {
      it(`Prorated, ${what}, keep ${keep ? "on" : "off"}: day 2 ฿${d2}, the day-1 twin ฿${d1}, unused ฿${u2} and ฿${u1} (unchanged); Extend, a day late and day 3's later day ฿${later}`, async () => {
        await swapSettings({ swap_keep_discount: keep });
        try {
          const two = await onDay(2, from(), to(), discountBp || undefined);
          expect(two.preview.lastChargedDay).toBeUndefined();
          expect(two.preview.unusedCredit).toBe(sat(u2));
          expect(swapLine(two.o.orderId)).toBe(sat(d2));
          expect(await addedDay(two.o, two.end)).toBe(sat(later));
          expect(await lateDay(two.o, two.end)).toBe(sat(later));
          const one = await onDay(1, from(), to(), discountBp || undefined);
          expect(one.preview.unusedCredit).toBe(sat(u1));
          expect(swapLine(one.o.orderId)).toBe(sat(d1));
          expect(await addedDay(one.o, one.end)).toBe(sat(later));
          const last = await onDay(3, from(), to(), discountBp || undefined);
          expect(last.preview.lastChargedDay).toBe(true);
          expect(last.preview.total).toBe(0);
          expect(last.preview.unusedCredit).toBe(0);
          expect(last.preview.laterDays?.find((d) => d.option === "prorated")?.day).toBe(sat(later));
          expect(await addedDay(last.o, last.end)).toBe(sat(later));
          expect(await lateDay(last.o, last.end)).toBe(sat(later));
        } finally {
          await swapSettings();
        }
      });
    }
  }

  // A cheaper bike in a season: the ฿200 bike at +20% (฿240). What the old
  // bike's unused part leaves over is kept as credit (the swap charge's
  // total, below 0): ฿60 on day 2 (not ฿100), ฿120 on day 1 (not ฿200).
  it("Prorated to the +20% ฿200 bike, no discount: day 2 ฿240 (not ฿200), ฿60 kept as credit (not ฿100); the day-1 twin ฿480 (not ฿400), ฿120 kept (not ฿200); unused ฿300 and ฿600 (unchanged); Extend and day 3's later day ฿240 (not ฿206.67)", async () => {
    const two = await onDay(2, p300.id, cheapUp.id);
    expect(two.preview.unusedCredit).toBe(sat(300));
    expect(swapLine(two.o.orderId)).toBe(sat(240));
    expect(two.preview.total).toBe(-sat(60));
    expect(await addedDay(two.o, two.end)).toBe(sat(240));
    const one = await onDay(1, p300.id, cheapUp.id);
    expect(one.preview.unusedCredit).toBe(sat(600));
    expect(swapLine(one.o.orderId)).toBe(sat(480));
    expect(one.preview.total).toBe(-sat(120));
    expect(await addedDay(one.o, one.end)).toBe(sat(240));
    const last = await onDay(3, p300.id, cheapUp.id);
    expect(last.preview.laterDays?.find((d) => d.option === "prorated")?.day).toBe(sat(240));
    expect(await addedDay(last.o, last.end)).toBe(sat(240));
  });

  // Decision 1: a period only partly in season counts the season on the
  // days left alone. A +20% season on the new bike's day 3 alone (its
  // calendar date; each charged day belongs to the day it starts on):
  // day 2 has day 3 left, wholly in season (฿600); day 1 has days 2 and 3
  // left, one in season (฿500 + ฿600); day 3's later days carry the day-2
  // twin's. Extend's day 4 is out of season: ฿500 on all three.
  for (const [day, line, before, beforeLater] of [
    [2, 600, 500, 416.67],
    [1, 1100, 1000, 454.55],
    [3, 0, 0, 416.67],
  ] as const) {
    it(`partly in season: +20% on the new bike's day 3 alone, no discount, Prorated on day ${day}: ${day === 3 ? "the last charged day, its later day" : `the line ฿${line} (not ฿${before})`}; Extend 1 day ฿500 (not ฿${beforeLater})`, async () => {
      const start = new Date(Date.now() - (day - 1) * DAY - HOUR);
      const partly = await perDay(500, 2);
      await seasonOn(partly.id, 2000, dateOf(start.getTime(), 2), dateOf(start.getTime(), 2));
      const s = await swappedTo(partly.id, "prorated", { days: 3, start, product: p300.id });
      expect(s.preview.unusedCredit).toBe(day === 3 ? 0 : sat(day === 2 ? 300 : 600));
      if (day === 3) {
        expect(s.preview.lastChargedDay).toBe(true);
        expect(s.preview.laterDays?.find((d) => d.option === "prorated")?.day).toBe(sat(500));
      } else expect(swapLine(s.o.orderId)).toBe(sat(line));
      expect(await addedDay(s.o, s.end)).toBe(sat(500));
    });
  }

  // A pin for (C): a season on a day already used counts nothing. A +20%
  // season on the new bike's day 1 alone: day 2 has day 3 left, day 1 has
  // days 2 and 3 left, none in season.
  for (const [day, line] of [
    [2, 500],
    [1, 1000],
  ] as const) {
    it(`a pin: +20% on the new bike's day 1 alone (a day used), Prorated on day ${day}: the line ฿${line}; Extend 1 day ฿500`, async () => {
      const start = new Date(Date.now() - (day - 1) * DAY - HOUR);
      const used = await perDay(500, 2);
      await seasonOn(used.id, 2000, dateOf(start.getTime(), 0), dateOf(start.getTime(), 0));
      const s = await swappedTo(used.id, "prorated", { days: 3, start, product: p300.id });
      expect(swapLine(s.o.orderId)).toBe(sat(line));
      expect(await addedDay(s.o, s.end)).toBe(sat(500));
    });
  }

  // The 1-day branch (a 1-day rental swapped on its only day, the last
  // charged day): it already counted the season. Pins, the same as the
  // 3-day rows above once those count it too: the paths agree.
  for (const [what, from, to, discountBp, later] of [
    ["+20% on the new bike, no discount", n(() => p300), n(() => newUp), 0, 600],
    ["+20% on the new bike, 10% off", n(() => p300), n(() => newUp), 1000, 575],
    ["−20% on the new bike, 10% off", n(() => p300), n(() => newDown), 1000, 362.5],
    ["−20% on the old bike, no discount", n(() => oldDown), n(() => p500), 0, 500],
    ["+20% on both bikes, 10% off", n(() => oldUp), n(() => newUp), 1000, 570],
  ] as const) {
    for (const keep of [false, true]) {
      it(`a pin: a 1-day rental, ${what}, keep ${keep ? "on" : "off"}, Prorated on its only day: the dialog, Extend 1 day and a day late ฿${later}`, async () => {
        await swapSettings({ swap_keep_discount: keep });
        try {
          const one = await swappedTo(to(), "prorated", { days: 1, product: from(), discountBp: discountBp || undefined });
          expect(one.preview.lastChargedDay).toBe(true);
          expect(one.preview.total).toBe(0);
          expect(one.preview.laterDays?.find((d) => d.option === "prorated")?.day).toBe(sat(later));
          expect(await addedDay(one.o, one.end)).toBe(sat(later));
          expect(await lateDay(one.o, one.end)).toBe(sat(later));
        } finally {
          await swapSettings();
        }
      });
    }
  }

  // Inside and after the booked period: Extend twice after a day-2 swap,
  // each sent. A Prorated line records no ratio, so the first Extend reads
  // the line (฿570 of ฿600) and records it; the second takes it again.
  it("+20% on the new bike, 10% off, Prorated on day 2 (฿570), then Extend twice, each sent: ฿575, ฿575 (not ฿491.67, ฿491.67)", async () => {
    const two = await onDay(2, p300.id, newUp.id, 1000);
    expect(swapLine(two.o.orderId)).toBe(sat(570));
    const totals: number[] = [];
    let at = { o: two.o, end: two.end };
    for (let i = 0; i < 2; i++) {
      const to = new Date(at.end.getTime() + DAY);
      const built = await extensionFor(await ctxOf(at.o.orderId), at.o.rentalIds[0], to);
      if (!built.ok) throw new Error(JSON.stringify(built));
      const answer = await call(
        "extend_rental",
        { p_order_id: at.o.orderId, p_rental_id: at.o.rentalIds[0], p_request: built.request },
        "owner",
      );
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      totals.push(built.preview.total);
      at = { o: at.o, end: to };
    }
    expect(totals).toEqual([sat(575), sat(575)]);
  });

  /** A 3-day booking of the ฿300 bike, picked up a day and an hour ago, swapped by Prorated to the +20% ฿500 bike an hour after the pickup (day 1). */
  async function proratedOnDayOne(discountBp?: number) {
    const start = new Date(Date.now() - DAY - HOUR);
    const first = await swappedTo(newUp.id, "prorated", { days: 3, start, product: p300.id, discountBp, at: new Date(start.getTime() + HOUR) });
    expect(first.preview.unusedCredit).toBe(sat(discountBp ? 540 : 600));
    return first;
  }

  // Decision 2: the swap's own unused part stays; a reader after the swap
  // that takes the Prorated line as its charged amount moves with the line.
  it("decision 2: Prorated on day 1 to the +20% bike (the line ฿1,200, not ฿1,000), then an early return on day 2: a credit of ฿600 (not ฿500)", async () => {
    const first = await proratedOnDayOne();
    expect(swapLine(first.o.orderId)).toBe(sat(1200));
    const built = await earlyReturnFor(await ctxOf(first.o.orderId, "owner"), first.o.rentalIds[0], nowSent(), "credit");
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview.credit).toBe(sat(600));
  });

  // A second swap, by Remainder, after a day-1 Prorated swap (10% off: the
  // line ฿1,140 of ฿1,200, not ฿940): its unused part is the line × the
  // unused half, ฿570 (not ฿470); with the discount kept the ฿200 bike's
  // day is ฿200 × 95% = ฿190 (not ฿156.67); not kept, ฿200 either way.
  for (const [keep, line, before] of [
    [true, 190, 156.67],
    [false, 200, 200],
  ] as const) {
    it(`Prorated on day 1 to the +20% bike at 10% off (฿1,140), then Remainder to the ฿200 bike on day 2, keep ${keep ? "on" : "off"}: unused ฿570 (not ฿470), the line ฿${line}${line === before ? " (a pin)" : ` (not ฿${before})`}`, async () => {
      await swapSettings({ swap_keep_discount: keep });
      try {
        const first = await proratedOnDayOne(1000);
        expect(swapLine(first.o.orderId)).toBe(sat(1140));
        const second = await swapNow(first, cheap.id, "remainder");
        expect(second.preview.unusedCredit).toBe(sat(570));
        expect(second.line).toBe(sat(line));
      } finally {
        await swapSettings();
      }
    });
  }

  // A month-long booking at a monthly rate (the owner's swap example's
  // lists: A ฿3,000 a month, B ฿3,500), 30 days priced by the list (its day
  // 30 is the monthly price), swapped on day 16 by Prorated to B, whose +20%
  // season covers days 25 to 30 (6 of the 14 days left). The figure:
  // unused 3,000 × (3,000 − 1,690) ÷ 3,000 = ฿1,310; the list difference
  // (3,500 − 3,000) × 14 ÷ 30 = ฿233.33; B's season on the days left, its
  // continuation 3,500 − 1,930 = ฿1,570 × 20% × 6 ÷ 14 = ฿134.57: ฿1,677.90
  // (not ฿1,543.33). Extend to two months from the pickup (B's month,
  // ฿3,500, out of season) at the line's ratio of ฿1,704.57: ฿3,445.24 (not
  // ฿3,168.93). The day-15 twin: unused ฿1,410, ฿250, season 1,690 × 20% ×
  // 6 ÷ 15 = ฿135.20: ฿1,795.20 (not ฿1,660); Extend ฿3,442.47 (not ฿3,183.21).
  const LIST_A = [300, 400, 500, 600, 700, 800, 900, 990, 1070, 1160, 1240, 1330, 1410, 1500, 1590, 1690, 1780, 1880, 1970, 2060, 2160, 2250, 2340, 2440, 2530, 2630, 2720, 2810, 2910, 3000];
  const LIST_B = [350, 460, 570, 680, 780, 890, 1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700, 1810, 1930, 2040, 2150, 2260, 2380, 2490, 2600, 2710, 2830, 2940, 3050, 3160, 3280, 3390, 3500];
  async function listBike(days: readonly number[], units: number) {
    const made = await vehicle(shop, units);
    const priced = await db("owner").rpc("save_product_pricing", {
      p_product_id: made.id,
      p_settings: {
        pricing_method: "tiered",
        own_list: { days: days.map((v, i) => ({ day: i + 1, value: thb(v), source: "manual" })) },
      } as never,
    });
    if (priced.error) throw new Error(priced.error.message);
    return made;
  }
  for (const [day, unused, line, before, extend, extendBefore] of [
    [16, 1310, 1677.9, 1543.33, 3445.24, 3168.93],
    [15, 1410, 1795.2, 1660, 3442.47, 3183.21],
  ] as const) {
    it(`a month at a monthly rate, Prorated on day ${day}${day === 15 ? " (the day-earlier twin)" : ""} to B with +20% on days 25 to 30: unused ฿${unused} (unchanged), the line ฿${line} (not ฿${before}); Extend to the second month ฿${extend} (not ฿${extendBefore})`, async () => {
      // The pickup on day 1 to 28 of its month (Bangkok), so the date two
      // months on always exists: 15 days and an hour ago, moved back up to
      // 3 days more; the swap a fixed time after it, on day 16 (or 15).
      const near = new Date(Date.now() - 15 * DAY - HOUR);
      const back = Math.max(0, new Date(near.getTime() + BANGKOK).getUTCDate() - 28);
      const start = new Date(near.getTime() - back * DAY);
      const a = await listBike(LIST_A, 1);
      const b = await listBike(LIST_B, 1);
      await seasonOn(b.id, 2000, dateOf(start.getTime(), 24), dateOf(start.getTime(), 29));
      const s = await swappedTo(b.id, "prorated", {
        days: 30,
        start,
        product: a.id,
        at: new Date(start.getTime() + (day - 1) * DAY + HOUR),
      });
      expect(s.preview.unusedCredit).toBe(sat(unused));
      expect(swapLine(s.o.orderId)).toBe(sat(line));
      const wall = new Date(start.getTime() + BANGKOK);
      const twoMonths = new Date(
        Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth() + 2, wall.getUTCDate(), wall.getUTCHours(), wall.getUTCMinutes(), wall.getUTCSeconds(), wall.getUTCMilliseconds()) - BANGKOK,
      );
      expect(new Date(twoMonths.getTime() + BANGKOK).getUTCDate()).toBe(wall.getUTCDate());
      const built = await extensionFor(await ctxOf(s.o.orderId), s.o.rentalIds[0], twoMonths);
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.preview.total).toBe(sat(extend));
    });
  }

  // The shop doesn't offer Prorated: a pin, nothing changes. The last
  // charged day's dialog has no Prorated row, and a Prorated swap sent is
  // refused by the database (not_allowed), nothing written.
  it("a pin: a shop offering Remainder and No charge only: day 3's dialog shows no Prorated row; a Prorated swap on day 2 is refused not_allowed", async () => {
    await swapSettings({ swap_options: ["remainder", "no_charge"], swap_default: "remainder" });
    try {
      const last = await onDay(3, p300.id, newUp.id, undefined, "remainder");
      expect(last.preview.laterDays?.map((d) => d.option)).toEqual(["remainder", "no_charge"]);
      const start = new Date(Date.now() - DAY - HOUR);
      const end = new Date(start.getTime() + 3 * DAY);
      const o = await book([{ product: p300.id, start, end }]);
      await pickUp(o.orderId);
      const when = nowSent();
      const built = await swapFor(await ctxOf(o.orderId, "owner"), o.rentalIds[0], when, {
        unitId: freeUnit(newUp.id, when, end),
        option: "prorated",
        leftover: "credit",
        repair: false,
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      const answer = await call(
        "swap_rental_unit",
        { p_order_id: o.orderId, p_rental_id: o.rentalIds[0], p_request: built.request },
        "owner",
      );
      expect(answer).toMatchObject({ ok: false, reason: "not_allowed" });
      expect(swapCharges(o.orderId)).toBe(0);
    } finally {
      await swapSettings();
    }
  });

  // Addition f: the old bike's season is read from its quote over the days
  // left. That quote is made only where the old bike has prices (the
  // period exists), from the same price rows, so it cannot fail with real
  // rows; swapFor() refuses (cant_be_priced) if it ever does, as the 1-day
  // branch's oldPlain. The reachable neighbour, a pin: the old bike made
  // unpriceable after the pickup, Prorated on day 2 is priced as before #206.
  it("a pin: the old bike unpriceable after the pickup, Prorated on day 2 to the +20% bike: as before (nothing carried, ฿0)", async () => {
    const own = await perDay(300, 1);
    const start = new Date(Date.now() - DAY - HOUR);
    const end = new Date(start.getTime() + 3 * DAY);
    const o = await book([{ product: own.id, start, end }]);
    await pickUp(o.orderId);
    const { data, error } = await db("owner").rpc("save_product_pricing", {
      p_product_id: own.id,
      p_settings: { pricing_method: null } as never,
    });
    if (error) throw new Error(error.message);
    expect(data, JSON.stringify(data)).not.toMatchObject({ ok: false });
    const when = nowSent();
    const built = await swapFor(await ctxOf(o.orderId, "owner"), o.rentalIds[0], when, {
      unitId: freeUnit(newUp.id, when, end),
      option: "prorated",
      leftover: "credit",
      repair: false,
    });
    expect(built).toMatchObject({ ok: true, preview: { unusedCredit: 0, newCharged: 0 } });
  });
});
