/**
 * Issue 252: Return early and Swap on an order whose charge rules are not
 * the default. store_charges() compares the charge_rules at the top of each
 * charge's snapshot with the order's own (orders.charge_rules) and reads a
 * missing value as the default rules; earlyReturnChargeOf() and
 * swapChargeOf() sent none, so such an order was refused
 * charge_rules_changed, with nothing written.
 *
 * End to end on the local stack: earlyReturnFor() and swapFor() priced from
 * real rows, stored by return_early() and swap_rental_unit(). Each rule set
 * has its own shop, every case its own vehicles, each booking placed from
 * the database's clock (T, clock_timestamp(), read after the case's setup),
 * never a random day. No VAT, no deposit, Remainder at full price.
 *
 * Shops: Bangkok (UTC+7, no daylight saving). Amounts are THB minor units.
 *  - default: 24-hour periods, no grace, no hourly late charge;
 *  - hourly: 24-hour periods, hourly late charges;
 *  - calendar: calendar days;
 *  - grace: a 30-minute grace alone;
 *  - switch: its rules changed between the booking and the change.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { changeContext, earlyReturnFor, returnFor, swapFor, type ChangeContext } from "@/lib/order-changes";
import { bookAsStaff, type StaffBooking, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sql, type TestTenant } from "./helpers";
import { customer, vehicle } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

const SEC = 1_000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const BANGKOK = 7 * HOUR;
const thb = (baht: number) => baht * 100;

type Rules = { day_counting: "periods_24h" | "calendar_days"; grace_minutes: number; late_hourly: boolean };
const stored = (r: Rules) => ({ version: 1, ...r });
const DEFAULT: Rules = { day_counting: "periods_24h", grace_minutes: 0, late_hourly: false };
const HOURLY: Rules = { day_counting: "periods_24h", grace_minutes: 0, late_hourly: true };
const CALENDAR: Rules = { day_counting: "calendar_days", grace_minutes: 0, late_hourly: false };
const GRACE: Rules = { day_counting: "periods_24h", grace_minutes: 30, late_hourly: false };

function run(statement: string) {
  const done = sql(statement);
  if (done.failed) throw new Error(done.failed);
  return done.out;
}

const shops: Record<"default" | "hourly" | "calendar" | "grace" | "switch", TestTenant> = {} as never;
type Shop = keyof typeof shops;

function setRules(shop: TestTenant, rules: Rules) {
  run(`
    update platform.tenants set late_return_grace_minutes = ${rules.grace_minutes}, staff_can_change_price = true
    where id = '${shop.id}';
    insert into platform.pricing_settings (tenant_id, currency, day_counting, late_hourly, deposit_mode)
    values ('${shop.id}', 'THB', '${rules.day_counting}', ${rules.late_hourly}, 'none')
    on conflict (tenant_id) do update
    set day_counting = excluded.day_counting, late_hourly = excluded.late_hourly, deposit_mode = 'none';`);
}

beforeAll(async () => {
  for (const [key, rules] of [
    ["default", DEFAULT],
    ["hourly", HOURLY],
    ["calendar", CALENDAR],
    ["grace", GRACE],
    ["switch", DEFAULT],
  ] as const) {
    const shop = await createTenant(`rules252-${key}`, {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    });
    shops[key] = shop;
    setRules(shop, rules);
    const { data, error } = await shop.members.owner.db.rpc("save_order_settings", {
      p_tenant_id: shop.id,
      p_settings: {
        swap_options: ["remainder", "prorated", "no_charge", "manual"],
        swap_default: "remainder",
        swap_keep_discount: false,
        leftover_options: ["credit", "refund", "no_charge"],
        leftover_default: "credit",
      } as never,
    });
    if (error || !(data as { ok?: boolean } | null)?.ok) throw new Error(error?.message ?? JSON.stringify(data));
  }
}, 300_000);
afterAll(async () => {
  for (const shop of Object.values(shops)) if (shop) await deleteTenant(shop);
});

const owner = (s: Shop) => shops[s].members.owner.db;

/** The database's clock now (T). */
const dbNow = () => new Date(run(`select to_char(clock_timestamp() at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"');`));
/** The time a change is priced and recorded at: T less a margin, as nowSent() does. */
const pricedAt = () => new Date(dbNow().getTime() - 30 * SEC);
/** Bangkok's midnight at or before `t`. */
const bangkokMidnight = (t: number) => Math.floor((t + BANGKOK) / DAY) * DAY - BANGKOK;

async function perDay(s: Shop, baht: number) {
  const made = await vehicle(shops[s], 1);
  const priced = await owner(s).rpc("save_product_pricing", {
    p_product_id: made.id,
    p_settings: { pricing_method: "per_period", price_amount: thb(baht), price_period: "day" } as never,
  });
  if (priced.error) throw new Error(priced.error.message);
  return made.id;
}

async function call(s: Shop, fn: string, args: Record<string, unknown>) {
  const { data, error } = await owner(s).rpc(fn as never, { p_tenant_id: shops[s].id, ...args } as never);
  if (error) return { ok: false, reason: error.message, code: error.code } as Record<string, unknown>;
  return data as unknown as Record<string, unknown>;
}

async function ctxOf(s: Shop, orderId: string): Promise<ChangeContext> {
  const ctx = await changeContext(owner(s) as never, shops[s].id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}

/** Booked at the counter for `product` from `start` to `end`, picked up as if at its start. */
async function booked(s: Shop, product: string, start: Date, end: Date, priceChange?: number) {
  const booking: StaffBooking = {
    channel: "walk_in",
    locationId: shops[s].locationId,
    customerId: await customer(shops[s]),
    lines: [{ productId: product, start, end, quantity: 1 }],
    ...(priceChange !== undefined
      ? { priceChanges: [{ line: 0, amount: BigInt(priceChange), reason: "Regular" }] }
      : {}),
    idempotencyKey: randomUUID(),
  };
  const answer = await bookAsStaff(owner(s) as unknown as StaffDb, shops[s].id, booking);
  if (!answer.ok) throw new Error(`book: ${JSON.stringify(answer)}`);
  const o = { orderId: answer.booking_id, rentalIds: answer.lines.flatMap((l) => l.rental_ids), start, end };
  const picked = await call(s, "pick_up", { p_order_id: o.orderId });
  expect(picked, `pick up ${JSON.stringify(picked)}`).toMatchObject({ ok: true });
  run(`update platform.rentals set picked_up_at = starts_at where order_id = '${o.orderId}';`);
  return o;
}
type Order = Awaited<ReturnType<typeof booked>>;

const live = (orderId: string, kind: string) =>
  JSON.parse(
    run(
      `select coalesce(json_agg(json_build_object('total', c.total, 'rules', c.snapshot -> 'charge_rules') order by c.seq), '[]')
       from platform.order_charges c where c.order_id = '${orderId}' and c.kind = '${kind}' and c.status <> 'void';`,
    ),
  ) as { total: number; rules: unknown }[];
const orderRules = (orderId: string) =>
  JSON.parse(run(`select charge_rules::text from platform.orders where id = '${orderId}';`));

/** Return early at `at` (credit by default), sent through return_early(). */
async function returnEarly(s: Shop, o: Order, at: Date, leftover: "credit" | "refund" | "no_charge" = "credit") {
  const built = await earlyReturnFor(await ctxOf(s, o.orderId), o.rentalIds[0], at, leftover);
  if (!built.ok) throw new Error(JSON.stringify(built));
  const answer = await call(s, "return_early", {
    p_order_id: o.orderId,
    p_rental_id: o.rentalIds[0],
    p_request: { ...built.request, priced_at: at.toISOString() },
  });
  return { built, answer };
}

const freeUnit = (product: string, from: Date, to: Date) =>
  run(
    `select u.id from platform.units u where u.product_id = '${product}' and u.status = 'active' and not exists (select 1 from platform.unit_blocks b where b.unit_id = u.id and b.period && tstzrange('${from.toISOString()}', '${to.toISOString()}')) order by u.id limit 1;`,
  );

/** A Remainder swap at `at` to a free unit of `to`, the rest kept as credit, sent through swap_rental_unit(). */
async function swap(s: Shop, o: Order, to: string, at: Date) {
  const built = await swapFor(await ctxOf(s, o.orderId), o.rentalIds[0], at, {
    unitId: freeUnit(to, at, o.end),
    option: "remainder",
    leftover: "credit",
    repair: false,
  });
  if (!built.ok) throw new Error(JSON.stringify(built));
  const answer = await call(s, "swap_rental_unit", {
    p_order_id: o.orderId,
    p_rental_id: o.rentalIds[0],
    p_request: { ...built.request, priced_at: at.toISOString() },
  });
  return { built, answer };
}

/** 4 days at ฿300 on 24-hour periods, `day` days in (day 2: 47h30m since the pickup), returned or swapped at `at`. */
async function fourDays(s: Shop, day: 1 | 2) {
  const bike = await perDay(s, 300);
  const at = pricedAt();
  const start = new Date(at.getTime() - (day * DAY - 30 * MIN));
  const o = await booked(s, bike, start, new Date(start.getTime() + 4 * DAY));
  expect(live(o.orderId, "booking").map((c) => c.total)).toEqual([thb(1200)]);
  return { o, at };
}

/**
 * 4 calendar days at ฿300 (from 00:00 on date D to 01:00 on D+3, ฿1,200),
 * returned or swapped at `at`, on D+1 (day 2) or on D (day 1).
 */
async function fourCalendarDays(day: 1 | 2) {
  const bike = await perDay("calendar", 300);
  const at = pricedAt();
  const midnight = bangkokMidnight(at.getTime());
  if (at.getTime() - midnight < 2 * MIN) throw new Error("Too close to Bangkok's midnight: run the case again");
  const start = new Date(midnight - (day - 1) * DAY);
  const o = await booked("calendar", bike, start, new Date(start.getTime() + 3 * DAY + HOUR));
  expect(live(o.orderId, "booking").map((c) => c.total)).toEqual([thb(1200)]);
  return { o, at };
}

// ---------------------------------------------------------------- red first

describe("issue 252: Return early on an order with non-default rules (red before the fix)", () => {
  for (const [day, credit] of [
    [2, 600],
    [1, 900],
  ] as const)
    it(`hourly late charges: ฿300 × 4 days, returned on day ${day}: credit ฿${credit}, the order's rules on the charge`, async () => {
      const { o, at } = await fourDays("hourly", day);
      const { built, answer } = await returnEarly("hourly", o, at);
      expect(built.preview.credit).toBe(thb(credit));
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(live(o.orderId, "early_return")).toEqual([{ total: -thb(credit), rules: stored(HOURLY) }]);
    });

  it("hourly late charges: no charge, a charge of ฿0 with no lines, the order's rules on it", async () => {
    const { o, at } = await fourDays("hourly", 2);
    const { answer } = await returnEarly("hourly", o, at, "no_charge");
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(live(o.orderId, "early_return")).toEqual([{ total: 0, rules: stored(HOURLY) }]);
  });

  for (const [day, credit] of [
    [2, 600],
    [1, 900],
  ] as const)
    it(`calendar days: ฿1,200 over 4 dates, returned on date ${day}: credit ฿${credit}`, async () => {
      const { o, at } = await fourCalendarDays(day);
      const { built, answer } = await returnEarly("calendar", o, at);
      expect(built.preview.credit).toBe(thb(credit));
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(live(o.orderId, "early_return")).toEqual([{ total: -thb(credit), rules: stored(CALENDAR) }]);
    });

  it("a 30-minute grace alone: returned on day 2: credit ฿600", async () => {
    const { o, at } = await fourDays("grace", 2);
    const { answer } = await returnEarly("grace", o, at);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(live(o.orderId, "early_return")).toEqual([{ total: -thb(600), rules: stored(GRACE) }]);
  });

  // A special price (฿1,200 changed to ฿1,000), recalculated for the days
  // used: the credit is ฿1,000 × the unused share; the difference bills the
  // days used at list less what was charged for them. Built by
  // swapChargeOf(), sent as a difference.
  for (const [day, credit, difference] of [
    [2, 500, 100],
    [1, 750, 50],
  ] as const)
    it(`hourly late charges, a special price of ฿1,000, recalculated on day ${day}: credit ฿${credit}, difference +฿${difference}`, async () => {
      const bike = await perDay("hourly", 300);
      const at = pricedAt();
      const start = new Date(at.getTime() - (day * DAY - 30 * MIN));
      const o = await booked("hourly", bike, start, new Date(start.getTime() + 4 * DAY), thb(1000));
      expect(live(o.orderId, "booking").map((c) => c.total)).toEqual([thb(1000)]);
      const built = await earlyReturnFor(await ctxOf("hourly", o.orderId), o.rentalIds[0], at, "credit", "recalculate");
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.preview.difference).toBe(thb(difference));
      const answer = await call("hourly", "return_early", {
        p_order_id: o.orderId,
        p_rental_id: o.rentalIds[0],
        p_request: { ...built.request, priced_at: at.toISOString() },
      });
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(live(o.orderId, "early_return")).toEqual([{ total: -thb(credit), rules: stored(HOURLY) }]);
      expect(live(o.orderId, "difference")).toEqual([{ total: thb(difference), rules: stored(HOURLY) }]);
    });

  it("booked under hourly late charges, the shop back on the default rules since: the ORDER's rules are sent, and taken", async () => {
    setRules(shops.switch, HOURLY);
    const bike = await perDay("switch", 300);
    const at = pricedAt();
    const start = new Date(at.getTime() - (2 * DAY - 30 * MIN));
    const o = await booked("switch", bike, start, new Date(start.getTime() + 4 * DAY));
    setRules(shops.switch, DEFAULT);
    try {
      expect(orderRules(o.orderId)).toEqual(stored(HOURLY));
      const { answer } = await returnEarly("switch", o, at);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(live(o.orderId, "early_return")).toEqual([{ total: -thb(600), rules: stored(HOURLY) }]);
    } finally {
      setRules(shops.switch, DEFAULT);
    }
  });
});

describe("issue 252: Swap on an order with non-default rules (red before the fix)", () => {
  let p500: { hourly: string[]; calendar: string[] };
  let p200: string[];
  beforeAll(async () => {
    p500 = { hourly: [], calendar: [] };
    for (let i = 0; i < 3; i += 1) p500.hourly.push(await perDay("hourly", 500));
    for (let i = 0; i < 2; i += 1) p500.calendar.push(await perDay("calendar", 500));
    p200 = [await perDay("hourly", 200), await perDay("hourly", 200)];
  });

  for (const [day, total, n] of [
    [2, 400, 0],
    [1, 600, 1],
  ] as const)
    it(`hourly late charges: ฿300 → ฿500 with ${5 - day - 1} days left: ฿${total} (the new days less the unused part)`, async () => {
      const { o, at } = await fourDays("hourly", day);
      const { built, answer } = await swap("hourly", o, p500.hourly[n], at);
      expect(built.preview.total).toBe(thb(total));
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(live(o.orderId, "swap")).toEqual([{ total: thb(total), rules: stored(HOURLY) }]);
    });

  for (const [day, total, n] of [
    [2, -200, 0],
    [1, -300, 1],
  ] as const)
    it(`hourly late charges: ฿300 → ฿200 on day ${day}, the rest kept as credit: a credit charge of ฿${-total}`, async () => {
      const { o, at } = await fourDays("hourly", day);
      const { answer } = await swap("hourly", o, p200[n], at);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(live(o.orderId, "swap")).toEqual([{ total: thb(total), rules: stored(HOURLY) }]);
    });

  for (const [day, total, n] of [
    [2, 400, 0],
    [1, 600, 1],
  ] as const)
    it(`calendar days: ฿300 → ฿500 on date ${day}: ฿${total}`, async () => {
      const { o, at } = await fourCalendarDays(day);
      const { built, answer } = await swap("calendar", o, p500.calendar[n], at);
      expect(built.preview.total).toBe(thb(total));
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(live(o.orderId, "swap")).toEqual([{ total: thb(total), rules: stored(CALENDAR) }]);
    });
});

describe("issue 252: a long rental billed by the month, hourly late charges (red before the fix)", () => {
  /** 40 days at ฿300 from `day` − 1 days and 12 hours before T: day `day` now. */
  async function forty(day: number) {
    const bike = await perDay("hourly", 300);
    const at = pricedAt();
    const start = new Date(at.getTime() - ((day - 1) * DAY + 12 * HOUR));
    const o = await booked("hourly", bike, start, new Date(start.getTime() + 40 * DAY));
    // Month 1's days (m), from its period line: the booking bills m × ฿300.
    const firstEnd = Date.parse(
      run(
        `select to_char(min(l.period_end) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from platform.order_lines l
         join platform.order_charges c on c.id = l.charge_id where c.order_id = '${o.orderId}' and c.kind = 'booking' and l.kind = 'period';`,
      ),
    );
    const m = Math.round((firstEnd - start.getTime()) / DAY);
    expect(m).toBeGreaterThanOrEqual(28);
    expect(live(o.orderId, "booking").map((c) => c.total)).toEqual([thb(300 * m)]);
    return { o, at, m };
  }

  for (const [day, credit] of [
    [20, 6000],
    [19, 6300],
  ] as const)
    it(`returned on day ${day}: credit ฿${credit.toLocaleString("en")} (month 1's unused days and month 2 whole)`, async () => {
      const { o, at } = await forty(day);
      const { built, answer } = await returnEarly("hourly", o, at);
      expect(built.preview.credit).toBe(thb(credit));
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(live(o.orderId, "early_return")).toEqual([{ total: -thb(credit), rules: stored(HOURLY) }]);
    });

  for (const day of [20, 19])
    it(`swapped on day ${day} to ฿500, month 2 unpaid: the swap (m − ${day}) × ฿200, month 2 re-issued at (40 − m) × ฿500`, async () => {
      const p500 = await perDay("hourly", 500);
      const { o, at, m } = await forty(day);
      const { answer } = await swap("hourly", o, p500, at);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(live(o.orderId, "swap")).toEqual([{ total: thb((m - day) * 200), rules: stored(HOURLY) }]);
      expect(live(o.orderId, "period")).toEqual([{ total: thb((40 - m) * 500), rules: stored(HOURLY) }]);
    });
});

// ---------------------------------------------------------------- pins

describe("issue 252 pins (green before and after the fix)", () => {
  it("the default rules: Return early on day 2, credit ฿600; on day 1, ฿900", async () => {
    for (const [day, credit] of [
      [2, 600],
      [1, 900],
    ] as const) {
      const { o, at } = await fourDays("default", day);
      const { answer } = await returnEarly("default", o, at);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(live(o.orderId, "early_return").map((c) => c.total)).toEqual([-thb(credit)]);
    }
  });

  it("the default rules: Swap ฿300 → ฿500 on day 2, ฿400; on day 1, ฿600", async () => {
    for (const [day, total] of [
      [2, 400],
      [1, 600],
    ] as const) {
      const p500 = await perDay("default", 500);
      const { o, at } = await fourDays("default", day);
      const { answer } = await swap("default", o, p500, at);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(live(o.orderId, "swap").map((c) => c.total)).toEqual([thb(total)]);
    }
  });

  it("booked on the default rules, the shop on hourly late charges since: Return early, credit ฿600", async () => {
    setRules(shops.switch, DEFAULT);
    const bike = await perDay("switch", 300);
    const at = pricedAt();
    const start = new Date(at.getTime() - (2 * DAY - 30 * MIN));
    const o = await booked("switch", bike, start, new Date(start.getTime() + 4 * DAY));
    setRules(shops.switch, HOURLY);
    try {
      const { answer } = await returnEarly("switch", o, at);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(live(o.orderId, "early_return").map((c) => c.total)).toEqual([-thb(600)]);
    } finally {
      setRules(shops.switch, DEFAULT);
    }
  });

  it("after the booked period, hourly late charges: a late Return goes through, its late charge with the order's rules", async () => {
    const bike = await perDay("hourly", 300);
    const now = dbNow();
    const end = new Date(now.getTime() - 2 * HOUR);
    const o = await booked("hourly", bike, new Date(end.getTime() - DAY), end);
    const built = await returnFor(await ctxOf("hourly", o.orderId), o.rentalIds[0], new Date(now.getTime() - 30 * SEC), null, null, now);
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call("hourly", "return_rental", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: built.request,
    });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    const late = live(o.orderId, "late_return");
    expect(late).toHaveLength(1);
    expect(late[0].total).toBeGreaterThan(0);
    expect(late[0].rules).toEqual(stored(HOURLY));
  });

  it("an early return carrying the default rules on an hourly order is still refused (charge_rules_changed), nothing written", async () => {
    const { o, at } = await fourDays("hourly", 2);
    const built = await earlyReturnFor(await ctxOf("hourly", o.orderId), o.rentalIds[0], at, "credit");
    if (!built.ok) throw new Error(JSON.stringify(built));
    const charge = built.request.charge as unknown as { snapshot: Record<string, unknown> };
    const answer = await call("hourly", "return_early", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: {
        ...built.request,
        priced_at: at.toISOString(),
        charge: { ...charge, snapshot: { ...charge.snapshot, charge_rules: stored(DEFAULT) } },
      },
    });
    expect(answer).toMatchObject({ ok: false, reason: "charge_rules_changed" });
    expect(live(o.orderId, "early_return")).toEqual([]);
  });
});
