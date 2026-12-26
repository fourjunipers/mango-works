/**
 * Issue 220 (Mark, 14 Dec 2026, option B): the unused part credited for the
 * old bike is split by each day's real price, season included (list +
 * season), not by its list price alone, so a season on only some days of
 * the period stays on those days, as the Prorated difference (issue 206)
 * takes it. End to end on the local stack: swapFor() and earlyReturnFor()
 * priced from real rows, the swap stored by swap_rental_unit() and the
 * return by return_early(), and Extend and a second swap read after them.
 *
 * Its own shop; every case its own old bike (and seasons on its own
 * dates), each booking at a fixed offset from now, never a random day.
 * Mark's example: an old ฿300-a-day bike booked for 3 days, swapped by
 * Prorated to a ฿500 bike with no season, no discount.
 *
 * Shop: Bangkok (UTC+7, no daylight saving). Amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { changeContext, earlyReturnFor, extensionFor, swapFor, type ChangeContext } from "@/lib/order-changes";
import { nowSent } from "@/lib/order-change-rules";
import { bookAsStaff, type StaffBooking, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import { answer, customer, name, pickUpEnded, vehicle } from "./order-status";

vi.setConfig({ testTimeout: 90_000 });

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const BANGKOK = 7 * HOUR;
const thb = (baht: number) => baht * 100;
/** Minor units of an amount in baht with satang. */
const sat = (baht: number) => Math.round(baht * 100);
/** Bangkok's calendar date of `t`, n days on. */
const dateOf = (t: number, n: number) => new Date(t + BANGKOK + n * DAY).toISOString().slice(0, 10);

let shop: TestTenant;
type Member = "owner" | "staff";
const db = (who: Member) => shop.members[who].db;

beforeAll(async () => {
  shop = await createTenant("unused220", {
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

beforeEach(() => {
  run(`update platform.tenants set late_return_grace_minutes = 0, staff_can_change_price = true where id = '${shop.id}';`);
  run(`
    insert into platform.pricing_settings (tenant_id, currency, day_counting, late_hourly, deposit_mode)
    values ('${shop.id}', 'THB', 'periods_24h', false, 'none')
    on conflict (tenant_id) do update
    set day_counting = 'periods_24h', late_hourly = false, deposit_mode = 'none';`);
});

type SwapOptionName = "remainder" | "prorated" | "no_charge" | "manual";
async function swapSettings(more: { swap_keep_discount?: boolean } = {}) {
  const { data, error } = await db("owner").rpc("save_order_settings", {
    p_tenant_id: shop.id,
    p_settings: {
      swap_options: ["remainder", "prorated", "no_charge", "manual"],
      swap_default: "remainder",
      swap_keep_discount: false,
      leftover_options: ["credit", "refund", "no_charge"],
      leftover_default: "credit",
      ...more,
    } as never,
  });
  if (error || !(data as { ok?: boolean } | null)?.ok) throw new Error(error?.message ?? JSON.stringify(data));
}

/** An order at the counter of one line, priced and stored as New order does. */
async function book(product: string, start: Date, end: Date, discountBp?: number) {
  const booking: StaffBooking = {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    lines: [{ productId: product, start, end, quantity: 1 }],
    ...(discountBp
      ? { discounts: [{ id: "staff", source: "staff" as const, lines: ["0"], percentBp: discountBp }] }
      : {}),
    idempotencyKey: randomUUID(),
  };
  const answer = await bookAsStaff(db("owner") as unknown as StaffDb, shop.id, booking);
  if (!answer.ok) throw new Error(`book: ${JSON.stringify(answer)}`);
  return { orderId: answer.booking_id, rentalIds: answer.lines.flatMap((l) => l.rental_ids) };
}
type Order = Awaited<ReturnType<typeof book>>;

async function ctxOf(orderId: string): Promise<ChangeContext> {
  const ctx = await changeContext(db("owner") as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}

async function call(fn: string, args: Record<string, unknown>) {
  const { data, error } = await db("owner").rpc(fn as never, { p_tenant_id: shop.id, ...args } as never);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as unknown as { ok: boolean; reason?: string } & Record<string, unknown>;
}

/** Picked up, as if at the booked start. */
async function pickUp(orderId: string) {
  // Through pickUpEnded(): its booked time may be over.
  const picked = await answer(pickUpEnded(db("owner"), shop, orderId));
  expect(picked, `pick up ${JSON.stringify(picked)}`).toMatchObject({ ok: true });
  run(`update platform.rentals set picked_up_at = starts_at where order_id = '${orderId}';`);
}

async function perDay(baht: number, units: number) {
  const made = await vehicle(shop, units);
  const priced = await db("owner").rpc("save_product_pricing", {
    p_product_id: made.id,
    p_settings: { pricing_method: "per_period", price_amount: thb(baht), price_period: "day" } as never,
  });
  if (priced.error) throw new Error(priced.error.message);
  return made;
}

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

/** A ฿300-a-day bike of its own, with `bp` on the given days of `start` (0 is day 1). */
async function oldBike(start: Date, bp: number | null, days: number[]) {
  const made = await perDay(300, 1);
  if (bp !== null) for (const d of days) await seasonOn(made.id, bp, dateOf(start.getTime(), d), dateOf(start.getTime(), d));
  return made;
}

const freeUnit = (product: string, from: Date, to: Date) =>
  run(
    `select u.id from platform.units u where u.product_id = '${product}' and u.status = 'active' and not exists (select 1 from platform.unit_blocks b where b.unit_id = u.id and b.period && tstzrange('${from.toISOString()}', '${to.toISOString()}')) order by u.id limit 1;`,
  );

/** A swap of the order's rental at `when` (now by default) to a free unit of `to`, sent. */
async function swapOf(o: Order, end: Date, to: string, option: SwapOptionName, when: Date = nowSent()) {
  const built = await swapFor(await ctxOf(o.orderId), o.rentalIds[0], when, {
    unitId: freeUnit(to, when, end),
    option,
    leftover: "credit",
    repair: false,
  });
  if (!built.ok) throw new Error(JSON.stringify(built));
  const answer = await call("swap_rental_unit", { p_order_id: o.orderId, p_rental_id: o.rentalIds[0], p_request: built.request });
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  const line = Number(
    run(
      `select l.amount from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${o.orderId}' and c.kind = 'swap' and l.kind = 'period' and l.period_start = '${when.toISOString()}';`,
    ),
  );
  return { preview: built.preview, line };
}

/** Extend 1 day: what the dialog prices it at. */
async function addedDay(o: Order, end: Date) {
  const built = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(end.getTime() + DAY));
  if (!built.ok) throw new Error(JSON.stringify(built));
  return built.preview.total;
}

async function earlyCredit(o: Order, send = false) {
  const built = await earlyReturnFor(await ctxOf(o.orderId), o.rentalIds[0], nowSent(), "credit");
  if (!built.ok) throw new Error(JSON.stringify(built));
  if (send) {
    const answer = await call("return_early", { p_order_id: o.orderId, p_rental_id: o.rentalIds[0], p_request: built.request });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    const total = Number(
      run(`select total from platform.order_charges where order_id = '${o.orderId}' and kind = 'early_return' and status <> 'void';`),
    );
    expect(total).toBe(-built.preview.credit);
  }
  return built.preview.credit;
}

/** A 3-day booking of `product`, picked up `day` − 1 days and an hour ago (so it is day `day` now). */
async function booked3(day: 1 | 2 | 3, product: (start: Date) => Promise<{ id: string }>, discountBp?: number) {
  const start = new Date(Date.now() - (day - 1) * DAY - HOUR);
  const end = new Date(start.getTime() + 3 * DAY);
  const bike = await product(start);
  const o = await book(bike.id, start, end, discountBp);
  await pickUp(o.orderId);
  return { o, start, end };
}

const up3 = (start: Date) => oldBike(start, 2000, [2]);
const down3 = (start: Date) => oldBike(start, -2000, [2]);

describe("issue 220: the unused part split by each day's real price", () => {
  let p500: { id: string };
  let cheap: { id: string };
  beforeAll(async () => {
    await swapSettings();
    p500 = await perDay(500, 30);
    cheap = await perDay(200, 4);
  });

  // Mark's examples, Prorated on day 2 (day 3 left).
  for (const [what, bike, unused, line, total, extend] of [
    ["+20% on day 3 (charged ฿960): unused ฿360 (not ฿320), the line ฿500 (not ฿460), extra ฿140, Extend ฿500 (not ฿460)", up3, 360, 500, 140, 500],
    ["−20% on day 3 (charged ฿840): unused ฿240 (not ฿280), the line ฿500 (not ฿540 capped to ฿500), extra ฿260 (not ฿220), Extend ฿500", down3, 240, 500, 260, 500],
  ] as const) {
    it(`Prorated on day 2, old ${what}`, async () => {
      const b = await booked3(2, bike);
      const s = await swapOf(b.o, b.end, p500.id, "prorated");
      expect(s.preview.unusedCredit).toBe(sat(unused));
      expect(s.line).toBe(sat(line));
      expect(s.preview.total).toBe(sat(total));
      expect(await addedDay(b.o, b.end)).toBe(sat(extend));
    });
  }

  // The day-earlier twins, Prorated on day 1 (days 2 and 3 left).
  for (const [what, bike, unused, line, total, extend] of [
    ["+20% on day 3: unused ฿660 (not ฿640), the line ฿1,000 (not ฿980), Extend ฿500 (not ฿490)", up3, 660, 1000, 340, 500],
    ["−20% on day 3: unused ฿540 (not ฿560), the line ฿1,000 (not ฿1,020 capped), extra ฿460 (not ฿440), Extend ฿500", down3, 540, 1000, 460, 500],
  ] as const) {
    it(`Prorated on day 1, old ${what}`, async () => {
      const b = await booked3(1, bike);
      const s = await swapOf(b.o, b.end, p500.id, "prorated");
      expect(s.preview.unusedCredit).toBe(sat(unused));
      expect(s.line).toBe(sat(line));
      expect(s.preview.total).toBe(sat(total));
      expect(await addedDay(b.o, b.end)).toBe(sat(extend));
    });
  }

  // The last charged day (day 3): its later days carry the day-2 twin's.
  for (const [what, bike, later] of [
    ["+20% on day 3: the dialog's and Extend's later day ฿500 (not ฿460)", up3, 500],
    ["−20% on day 3 (a pin: ฿540 was capped to ฿500): ฿500", down3, 500],
  ] as const) {
    it(`Prorated on the last charged day, old ${what}`, async () => {
      const b = await booked3(3, bike);
      const s = await swapOf(b.o, b.end, p500.id, "prorated");
      expect(s.preview.lastChargedDay).toBe(true);
      expect(s.preview.unusedCredit).toBe(0);
      expect(s.preview.laterDays?.find((d) => d.option === "prorated")?.day).toBe(sat(later));
      expect(await addedDay(b.o, b.end)).toBe(sat(later));
    });
  }

  it("10% off, old +20% on day 3, Prorated on day 2: the line and Extend ฿464 (not ฿428); the no-season twin ฿470 (a pin)", async () => {
    const b = await booked3(2, up3, 1000);
    const s = await swapOf(b.o, b.end, p500.id, "prorated");
    expect(s.preview.unusedCredit).toBe(sat(324));
    expect(s.line).toBe(sat(464));
    expect(await addedDay(b.o, b.end)).toBe(sat(464));
    const plain = await booked3(2, (start) => oldBike(start, null, []), 1000);
    const t = await swapOf(plain.o, plain.end, p500.id, "prorated");
    expect(t.line).toBe(sat(470));
    expect(await addedDay(plain.o, plain.end)).toBe(sat(470));
  });

  it("a pin: 100% off, old +20% on day 3, Prorated on day 2: nothing credited, the line the difference alone, ฿140", async () => {
    const b = await booked3(2, up3, 10000);
    const s = await swapOf(b.o, b.end, p500.id, "prorated");
    expect(s.preview.unusedCredit).toBe(0);
    expect(s.line).toBe(sat(140));
  });

  it("a pin: no season, Prorated on day 2: unused ฿300, the line ฿500", async () => {
    const b = await booked3(2, (start) => oldBike(start, null, []));
    const s = await swapOf(b.o, b.end, p500.id, "prorated");
    expect(s.preview.unusedCredit).toBe(sat(300));
    expect(s.line).toBe(sat(500));
  });

  it("old +20% on day 1 (a day used), Prorated on day 2: unused ฿300 (not ฿320), the line ฿500 (not ฿520 capped), extra ฿200 (not ฿180)", async () => {
    const b = await booked3(2, (start) => oldBike(start, 2000, [0]));
    const s = await swapOf(b.o, b.end, p500.id, "prorated");
    expect(s.preview.unusedCredit).toBe(sat(300));
    expect(s.line).toBe(sat(500));
    expect(s.preview.total).toBe(sat(200));
  });

  it("a pin: old +20% on all 3 days (charged ฿1,080), Prorated on day 2: unused ฿360, the line ฿500", async () => {
    const b = await booked3(2, (start) => oldBike(start, 2000, [0, 1, 2]));
    const s = await swapOf(b.o, b.end, p500.id, "prorated");
    expect(s.preview.unusedCredit).toBe(sat(360));
    expect(s.line).toBe(sat(500));
  });

  // Remainder and No charge on day 2, old +20% on day 3: their own figures
  // stay; what is set against them is the new unused part.
  it("Remainder, the discount not kept: ฿500, the swap charge ฿140 (not ฿180)", async () => {
    const b = await booked3(2, up3);
    const s = await swapOf(b.o, b.end, p500.id, "remainder");
    expect(s.line).toBe(sat(500));
    expect(s.preview.total).toBe(sat(140));
  });

  it("Remainder, the discount kept, 10% off: ฿450, the swap charge ฿126 (not ฿162)", async () => {
    await swapSettings({ swap_keep_discount: true });
    try {
      const b = await booked3(2, up3, 1000);
      const s = await swapOf(b.o, b.end, p500.id, "remainder");
      expect(s.line).toBe(sat(450));
      expect(s.preview.total).toBe(sat(126));
    } finally {
      await swapSettings();
    }
  });

  it("No charge: the line ฿360 (not ฿320), nothing to pay", async () => {
    const b = await booked3(2, up3);
    const s = await swapOf(b.o, b.end, p500.id, "no_charge");
    expect(s.line).toBe(sat(360));
    expect(s.preview.total).toBe(0);
  });

  // Early return, no swap.
  for (const [day, what, bike, credit] of [
    [2, "+20% on day 3: ฿360 (not ฿320), sent", up3, 360],
    [2, "−20% on day 3: ฿240 (not ฿280)", down3, 240],
    [1, "+20% on day 3: ฿660 (not ฿640)", up3, 660],
    [1, "−20% on day 3: ฿540 (not ฿560)", down3, 540],
  ] as const) {
    it(`early return on day ${day}, old ${what}`, async () => {
      const b = await booked3(day, bike);
      expect(await earlyCredit(b.o, what.endsWith("sent"))).toBe(sat(credit));
    });
  }

  it("a pin: early return on day 2, no season: ฿300", async () => {
    const b = await booked3(2, (start) => oldBike(start, null, []));
    expect(await earlyCredit(b.o)).toBe(sat(300));
  });

  // A second swap: Prorated on day 1 to a ฿500 bike with +20% on day 3
  // alone, the old bike +20% on day 3 too: the line ฿660 + (400 + 100 − 60)
  // = ฿1,100 (not ฿640 + 440 = ฿1,080). Then Remainder on day 2 to the ฿200
  // bike, the discount kept: its unused part 1,100 × 600 ÷ 1,100 = ฿600 (not
  // 1,080 × 500 ÷ 1,000 = ฿540), the ratio it keeps 1,100 of 1,100: ฿200
  // (not ฿196.36).
  it("a second swap after a day-1 Prorated: unused ฿600 (not ฿540), the kept day ฿200 (not ฿196.36)", async () => {
    await swapSettings({ swap_keep_discount: true });
    try {
      const start = new Date(Date.now() - DAY - HOUR);
      const end = new Date(start.getTime() + 3 * DAY);
      const old = await oldBike(start, 2000, [2]);
      const partly = await perDay(500, 1);
      await seasonOn(partly.id, 2000, dateOf(start.getTime(), 2), dateOf(start.getTime(), 2));
      const o = await book(old.id, start, end);
      await pickUp(o.orderId);
      const first = await swapOf(o, end, partly.id, "prorated", new Date(start.getTime() + HOUR));
      expect(first.preview.unusedCredit).toBe(sat(660));
      expect(first.line).toBe(sat(1100));
      const second = await swapOf(o, end, cheap.id, "remainder");
      expect(second.preview.unusedCredit).toBe(sat(600));
      expect(second.line).toBe(sat(200));
    } finally {
      await swapSettings();
    }
  });

  // Inside a later billed period: an Extend's line. Booked 3 days, extended
  // 2 (days 4 and 5: list ฿600, +20% on day 5: ฿660), swapped by Prorated on
  // day 4: unused 660 × 360 ÷ 660 = ฿360 (not 660 × 300 ÷ 600 = ฿330); the
  // line 360 + (1,000 − 600) × 1 ÷ 2 − 60 = ฿500 (not ฿470).
  it("in an Extend's period, old +20% on day 5, Prorated on day 4: unused ฿360 (not ฿330), the line ฿500 (not ฿470)", async () => {
    const start = new Date(Date.now() - 3 * DAY - HOUR);
    const booked = new Date(start.getTime() + 3 * DAY);
    const end = new Date(start.getTime() + 5 * DAY);
    const old = await oldBike(start, 2000, [4]);
    const o = await book(old.id, start, booked);
    await pickUp(o.orderId);
    const ext = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], end);
    if (!ext.ok) throw new Error(JSON.stringify(ext));
    expect(ext.preview.total).toBe(sat(660));
    const sent = await call("extend_rental", { p_order_id: o.orderId, p_rental_id: o.rentalIds[0], p_request: ext.request });
    expect(sent, JSON.stringify(sent)).toMatchObject({ ok: true });
    const s = await swapOf(o, end, p500.id, "prorated");
    expect(s.preview.unusedCredit).toBe(sat(360));
    expect(s.line).toBe(sat(500));
  });

  // Inside a later billed period: month 2 of a long rental, at ฿100 a day.
  // Month 2 starts 14 days and an hour ago, moved back up to 3 days more so
  // its date exists a month either side (15 to 18 charged days used: k),
  // +20% on its last 5 days: the month ฿100 × M + ฿100, the days left ฿100 ×
  // (M − k) + ฿100, so the unused part is that, whatever the month's length
  // M (it was (100 × M + 100) × (M − k) ÷ M).
  async function monthTwo() {
    const near = new Date(Date.now() - 14 * DAY - HOUR);
    // Day 1 to 28 of its month (Bangkok), so a month on and back always exists.
    const back = Math.max(0, new Date(near.getTime() + BANGKOK).getUTCDate() - 28);
    const second = new Date(near.getTime() - back * DAY);
    const months = (t: Date, n: number) => {
      const wall = new Date(t.getTime() + BANGKOK);
      return new Date(
        Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth() + n, wall.getUTCDate(), wall.getUTCHours(), wall.getUTCMinutes(), wall.getUTCSeconds(), wall.getUTCMilliseconds()) - BANGKOK,
      );
    };
    const start = months(second, -1);
    const end = months(second, 1);
    const m = Math.round((end.getTime() - second.getTime()) / DAY);
    const used = Math.ceil((Date.now() - second.getTime()) / DAY);
    const bike = await perDay(100, 1);
    await seasonOn(bike.id, 2000, dateOf(second.getTime(), m - 5), dateOf(second.getTime(), m - 1));
    const o = await book(bike.id, start, end);
    await pickUp(o.orderId);
    return { o, end, m, used, expected: sat(100 * (m - used) + 100) };
  }

  it("month 2 of a long rental, +20% on its last 5 days, Prorated: unused ฿100 × the days left + ฿100", async () => {
    const t = await monthTwo();
    expect(t.used).toBeGreaterThanOrEqual(15);
    expect(t.used).toBeLessThanOrEqual(18);
    const s = await swapOf(t.o, t.end, p500.id, "prorated");
    expect(s.preview.unusedCredit).toBe(t.expected);
  });

  it("month 2 of a long rental, +20% on its last 5 days, an early return: ฿100 × the days left + ฿100", async () => {
    const t = await monthTwo();
    expect(await earlyCredit(t.o)).toBe(t.expected);
  });
});
