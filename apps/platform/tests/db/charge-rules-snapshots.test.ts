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
 * Part 2: the difference charges an edit sends beside a charge that holds
 * money (differencesOf() and its users, withFlagKept()) carry the order's
 * rules too: change dates, cancel a rental, change the late charge, edit
 * the return time, a swap's paid later months, the ฿0 flag-only difference.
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
import {
  additionFor,
  changeContext,
  changeLateFor,
  earlyReturnFor,
  editReturnFor,
  repriceBooking,
  returnFor,
  swapFor,
  type ChangeContext,
} from "@/lib/order-changes";
import { bookAsStaff, type StaffBooking, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sql, type TestTenant } from "./helpers";
import { answer as answered, customer, pickUpEnded, vehicle } from "./order-status";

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
  // Through pickUpEnded(): its booked time may be over.
  const picked = await answered(pickUpEnded(owner(s), shops[s], o.orderId));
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

// Issue 308 (a): the same wait as charge-rules-guards.test.ts, which explains
// the window (its pricedOutsideMidnightWindow()); no throw inside it.
const MIDNIGHT_WINDOW = 2 * MIN;
/** The longest a case waits for the window to pass: the window and pricedAt()'s 30 s, with room. */
const MIDNIGHT_WAIT_MAX = MIDNIGHT_WINDOW + 60 * SEC;
const sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/**
 * A time to price at and Bangkok's midnight at or before it, at least
 * `window` after that midnight. When the database's clock puts `at` inside
 * the window, wait for it to pass (re-reading the database's clock, never
 * this machine's) and take `at` again. Still inside after `waitMax`: throws,
 * so a wrong case never runs.
 */
async function pricedOutsideMidnightWindow(window = MIDNIGHT_WINDOW, waitMax = MIDNIGHT_WAIT_MAX) {
  const began = Date.now();
  for (;;) {
    const at = pricedAt();
    const midnight = bangkokMidnight(at.getTime());
    const short = window - (at.getTime() - midnight);
    if (short <= 0) return { at, midnight };
    if (Date.now() - began + short > waitMax)
      throw new Error("Too close to Bangkok's midnight and still inside the window after waiting");
    await sleep(Math.min(short + SEC, 10 * SEC));
  }
}

/**
 * 4 calendar days at ฿300 (from 00:00 on date D to 01:00 on D+3, ฿1,200),
 * returned or swapped at `at`, on D+1 (day 2) or on D (day 1).
 */
async function fourCalendarDays(day: 1 | 2) {
  const bike = await perDay("calendar", 300);
  const { at, midnight } = await pricedOutsideMidnightWindow();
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
    }, 300_000); // room for the wait for Bangkok's midnight window (issue 308 a)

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
    }, 300_000); // room for the wait for Bangkok's midnight window (issue 308 a)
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

// ================================================================ Part 2: the difference charges

/** A ฿300-a-day bike that charges ฿50 an hour for a late part-day (on a shop charging late hours by the hour). */
async function hourlyBike(s: Shop) {
  const made = await vehicle(shops[s], 1);
  const priced = await owner(s).rpc("save_product_pricing", {
    p_product_id: made.id,
    p_settings: {
      pricing_method: "tiered",
      own_list: {
        hourly: thb(50),
        days: Array.from({ length: 30 }, (_, i) => ({ day: i + 1, value: thb(300) * (i + 1), source: "manual" })),
      },
    } as never,
  });
  if (priced.error) throw new Error(priced.error.message);
  return made.id;
}

/** Booked at the counter, not picked up (a booking ahead). */
async function bookAhead(
  s: Shop,
  lines: { product: string; start: Date; end: Date }[],
  more: { customerId?: string; couponCode?: string } = {},
) {
  const answer = await bookAsStaff(owner(s) as unknown as StaffDb, shops[s].id, {
    channel: "walk_in",
    locationId: shops[s].locationId,
    customerId: more.customerId ?? (await customer(shops[s])),
    lines: lines.map((l) => ({ productId: l.product, start: l.start, end: l.end, quantity: 1 })),
    ...(more.couponCode ? { couponCode: more.couponCode } : {}),
    idempotencyKey: randomUUID(),
  });
  if (!answer.ok) throw new Error(`book: ${JSON.stringify(answer)}`);
  return { orderId: answer.booking_id, rentalIds: answer.lines.flatMap((l) => l.rental_ids) };
}

const owed = (orderId: string) =>
  Number(
    run(
      `select coalesce(sum(c.total), 0) - coalesce((select sum(a.amount) from platform.payment_allocations a join platform.order_charges c2 on c2.id = a.charge_id where c2.order_id = '${orderId}' and c2.status <> 'void'), 0)
       from platform.order_charges c where c.order_id = '${orderId}' and c.status <> 'void';`,
    ),
  );

/** Everything owed paid in cash. */
async function payAll(s: Shop, orderId: string) {
  const amount = owed(orderId);
  if (amount <= 0) return;
  const done = await call(s, "record_payment", {
    p_payment: { order_id: orderId, amount, method: "cash", kind: "payment", idempotency_key: randomUUID() },
  });
  expect(done, `payment ${JSON.stringify(done)}`).toMatchObject({ ok: true });
}

/** The sum of the order's live charges: what the customer is charged in all. */
const liveTotal = (orderId: string) =>
  Number(run(`select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status <> 'void';`));

/** The rules each live difference carries, for a shop's own rules (red before the fix on a non-default shop). */
function differencesCarry(s: Shop, orderId: string) {
  const rules = s === "hourly" ? HOURLY : DEFAULT;
  for (const d of live(orderId, "difference")) expect(d.rules, "the difference's charge_rules").toEqual(stored(rules));
}

// Each kind on the hourly shop (red before the fix: charge_rules_changed)
// and on the default shop (a pin: the same figures, green before and after).
// The rules on the stored difference are checked on the hourly shop only:
// on the default shop they were missing before the fix, which is no refusal.
const SHOPS = [
  ["hourly", "red before the fix"],
  ["default", "pin"],
] as const;

describe("issue 252 part 2: change dates on a paid order", () => {
  for (const [s, what] of SHOPS)
    for (const [from, to, difference] of [
      [4, 5, 300],
      [3, 4, 300],
      [4, 3, -300],
    ] as const)
      it(`${s} (${what}): ฿300 × ${from} days paid (฿${300 * from}), changed to ${to} days: a difference of ${difference > 0 ? "+" : "−"}฿${Math.abs(difference)}`, async () => {
        const bike = await perDay(s, 300);
        const start = new Date(dbNow().getTime() + 2 * DAY);
        const o = await bookAhead(s, [{ product: bike, start, end: new Date(start.getTime() + from * DAY) }]);
        await payAll(s, o.orderId);
        const end = new Date(start.getTime() + to * DAY);
        const built = await repriceBooking(await ctxOf(s, o.orderId), { dates: new Map([[o.rentalIds[0], { start, end }]]) });
        if (!built.ok) throw new Error(JSON.stringify(built));
        const answer = await call(s, "change_rental_dates", {
          p_order_id: o.orderId,
          p_request: {
            rentals: [{ rental_id: o.rentalIds[0], starts_at: start.toISOString(), ends_at: end.toISOString() }],
            replace: built.repriced.replace,
            priced_as: built.repriced.pricedAs,
            charges: built.repriced.charges,
          },
        });
        expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
        expect(live(o.orderId, "difference").map((c) => c.total)).toEqual([thb(difference)]);
        expect(liveTotal(o.orderId)).toBe(thb(300 * to));
        if (s === "hourly") differencesCarry(s, o.orderId);
      });
});

describe("issue 252 part 2: cancel a rental whose charge is paid (no quote left: editCharges() with nothing next)", () => {
  for (const [s, what] of SHOPS)
    for (const days of [4, 3])
      it(`${s} (${what}): ฿300 × ${days} days paid, a second bike added, the first cancelled: a difference of −฿${300 * days}`, async () => {
        const [first, second] = [await perDay(s, 300), await perDay(s, 300)];
        const start = new Date(dbNow().getTime() + 2 * DAY);
        const end = new Date(start.getTime() + days * DAY);
        const o = await bookAhead(s, [{ product: first, start, end }]);
        await payAll(s, o.orderId);
        const added = await additionFor(await ctxOf(s, o.orderId), shops[s].locationId, [
          { productId: second, quantity: 1, start, end },
        ]);
        if (!added.ok) throw new Error(JSON.stringify(added));
        expect(
          await call(s, "add_to_order", { p_order_id: o.orderId, p_request: { lines: added.lines, charges: [added.charge] } }),
        ).toMatchObject({ ok: true });
        const built = await repriceBooking(await ctxOf(s, o.orderId), { cancel: [o.rentalIds[0]] });
        if (!built.ok) throw new Error(JSON.stringify(built));
        const answer = await call(s, "cancel_rental", {
          p_order_id: o.orderId,
          p_rental_id: o.rentalIds[0],
          p_request: { replace: built.repriced.replace, priced_as: built.repriced.pricedAs, charges: built.repriced.charges },
        });
        expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
        expect(live(o.orderId, "difference").map((c) => c.total)).toEqual([-thb(300 * days)]);
        if (s === "hourly") differencesCarry(s, o.orderId);
      });
});

/**
 * A day at ฿300, its end `lateHours` hours (and 30 seconds) before T,
 * returned at T: on the hourly shop ฿50 an hour late, on the default shop
 * a whole day (฿300). Everything owed then paid.
 */
async function lateAndPaid(s: Shop, lateHours: number, returnedLate = lateHours) {
  const bike = await hourlyBike(s);
  const at = pricedAt();
  const end = new Date(at.getTime() - lateHours * HOUR);
  const o = await booked(s, bike, new Date(end.getTime() - DAY), end);
  const back = new Date(end.getTime() + returnedLate * HOUR);
  const built = await returnFor(await ctxOf(s, o.orderId), o.rentalIds[0], back, null, "Back earlier", dbNow());
  if (!built.ok) throw new Error(JSON.stringify(built));
  const answer = await call(s, "return_rental", { p_order_id: o.orderId, p_rental_id: o.rentalIds[0], p_request: built.request });
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  await payAll(s, o.orderId);
  return { o, at };
}

describe("issue 252 part 2: change the late charge with money on it", () => {
  // Hourly: 2 hours late is ฿100 (1 hour, ฿50: the hour-earlier twin);
  // default: a whole day, ฿300.
  for (const [s, what, hours, was, typed] of [
    ["hourly", "red before the fix", 2, 100, 60],
    ["hourly", "red before the fix", 1, 50, 30],
    ["default", "pin", 2, 300, 60],
  ] as const) {
    it(`${s} (${what}): ${hours} h late, ฿${was} paid, changed to ฿${typed}: a difference of −฿${was - typed}`, async () => {
      const { o } = await lateAndPaid(s, hours);
      expect(live(o.orderId, "late_return").map((c) => c.total)).toEqual([thb(was)]);
      const built = await changeLateFor(await ctxOf(s, o.orderId), o.rentalIds[0], { amount: thb(typed), reason: "Agreed" });
      if (!built.ok || !built.request) throw new Error(JSON.stringify(built));
      const answer = await call(s, "change_late_charge", { p_order_id: o.orderId, p_rental_id: o.rentalIds[0], p_request: built.request });
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(live(o.orderId, "difference").map((c) => c.total)).toEqual([-thb(was - typed)]);
      if (s === "hourly") differencesCarry(s, o.orderId);
    });

    it(`${s} (${what}): ${hours} h late, ฿${was} paid, waived: a difference of −฿${was} with the waiver's reason`, async () => {
      const { o } = await lateAndPaid(s, hours);
      const built = await changeLateFor(await ctxOf(s, o.orderId), o.rentalIds[0], { amount: 0, reason: "Our mistake" });
      if (!built.ok || !built.request) throw new Error(JSON.stringify(built));
      const answer = await call(s, "change_late_charge", { p_order_id: o.orderId, p_rental_id: o.rentalIds[0], p_request: built.request });
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(live(o.orderId, "difference").map((c) => c.total)).toEqual([-thb(was)]);
      if (s === "hourly") differencesCarry(s, o.orderId);
    });
  }
});

describe("issue 252 part 2: edit the return time with money on the late charge", () => {
  // Hourly: back 2 h late (฿100, paid), edited to 3 h (฿150): +฿50; its
  // twin 1 h (฿50) to 2 h (฿100): +฿50. Default: back 1 h late (a day,
  // ฿300, paid), edited to 25 h (two days, ฿600): +฿300.
  for (const [s, what, first, edited, difference] of [
    ["hourly", "red before the fix", 2, 3, 50],
    ["hourly", "red before the fix", 1, 2, 50],
    ["default", "pin", 1, 25, 300],
  ] as const)
    it(`${s} (${what}): back ${first} h late, paid, edited to ${edited} h late: a difference of +฿${difference}`, async () => {
      const { o, at } = await lateAndPaid(s, edited, first);
      const built = await editReturnFor(await ctxOf(s, o.orderId), o.rentalIds[0], at, "Corrected", null);
      if (!built.ok) throw new Error(JSON.stringify(built));
      const answer = await call(s, "edit_return_time", { p_order_id: o.orderId, p_rental_id: o.rentalIds[0], p_request: built.request });
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(live(o.orderId, "difference").map((c) => c.total)).toEqual([thb(difference)]);
      if (s === "hourly") differencesCarry(s, o.orderId);
    });
});

describe("issue 252 part 2: a swap's paid later months", () => {
  // 45 days at ฿300, all paid (฿13,500), swapped by Remainder to a ฿500
  // bike on day 11: 11 days at ฿300 and 34 at ฿500 is ฿20,300 in all (the
  // month length does not change it); the day-10 twin ฿20,500. Month 2 is
  // paid, so it stays with a difference beside it.
  for (const [s, what] of SHOPS)
    for (const [day, total] of [
      [11, 20_300],
      [10, 20_500],
    ] as const)
      it(`${s} (${what}): swapped on day ${day}: ฿${total.toLocaleString("en")} in all, month 2's difference with the order's rules`, async () => {
        const [old, dear] = [await perDay(s, 300), await perDay(s, 500)];
        const at = pricedAt();
        const start = new Date(at.getTime() - ((day - 1) * DAY + HOUR));
        const o = await booked(s, old, start, new Date(start.getTime() + 45 * DAY));
        await payAll(s, o.orderId);
        expect(liveTotal(o.orderId)).toBe(thb(13_500));
        const { answer } = await swap(s, o, dear, at);
        expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
        expect(liveTotal(o.orderId)).toBe(thb(total));
        expect(live(o.orderId, "difference").length).toBeGreaterThan(0);
        if (s === "hourly") differencesCarry(s, o.orderId);
      });
});

describe("issue 252 part 2: the ฿0 difference that only keeps the returning-discount decision (issue 122)", () => {
  async function saveSettings(s: Shop, values: Record<string, unknown>) {
    const { error } = await owner(s).rpc("save_pricing_settings", { p_tenant_id: shops[s].id, p_settings: values as never });
    if (error) throw new Error(error.message);
  }

  /** `who` picks up and returns a rental of their own: a returning customer from then on. */
  async function returnedOnce(s: Shop, who: string) {
    const own = await perDay(s, 300);
    const now = dbNow();
    const past = await bookAhead(s, [{ product: own, start: new Date(now.getTime() - DAY), end: new Date(now.getTime() + 2 * HOUR) }], {
      customerId: who,
    });
    expect(await call(s, "pick_up", { p_order_id: past.orderId })).toMatchObject({ ok: true });
    run(`update platform.rentals set picked_up_at = starts_at where order_id = '${past.orderId}';`);
    expect(await call(s, "return_rental", { p_order_id: past.orderId, p_rental_id: past.rentalIds[0], p_request: {} })).toMatchObject({ ok: true });
  }

  // ฿300 × days with a coupon of 10% of it (fixed), paid; the customer then
  // becomes returning (10%, the same amount) and the coupon is taken off the
  // draft: the total stays, so only a ฿0 difference keeps the decision.
  for (const [s, what] of SHOPS)
    for (const days of [2, 1])
      it(`${s} (${what}): ฿${300 * days} with a ฿${30 * days} coupon, paid ฿${270 * days}; returning, the coupon taken off: ฿${270 * days} again, a ฿0 difference`, async () => {
        await saveSettings(s, {
          deposit_mode: "none",
          returning_enabled: true,
          returning_percent_bp: 1000,
          returning_rentals_needed: 1,
          coupons_enabled: true,
        });
        setRules(shops[s], s === "hourly" ? HOURLY : DEFAULT);
        try {
          const code = `R252${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
          const saved = await owner(s).rpc("save_coupon", {
            p_tenant_id: shops[s].id,
            p_coupon: { code, kind: "fixed", amount: String(thb(30 * days)), channels: ["staff"], with_returning_discount: false },
          } as never);
          if (saved.error) throw new Error(saved.error.message);
          const who = await customer(shops[s]);
          const bike = await perDay(s, 300);
          const start = new Date(dbNow().getTime() + 3 * DAY);
          const o = await bookAhead(s, [{ product: bike, start, end: new Date(start.getTime() + days * DAY) }], {
            customerId: who,
            couponCode: code,
          });
          expect(orderRules(o.orderId)).toEqual(stored(s === "hourly" ? HOURLY : DEFAULT));
          expect(liveTotal(o.orderId)).toBe(thb(270 * days));
          await payAll(s, o.orderId);
          await returnedOnce(s, who);
          expect(await call(s, "unreserve_order", { p_order_id: o.orderId })).toMatchObject({ ok: true });
          const built = await repriceBooking(await ctxOf(s, o.orderId), { couponCode: "" });
          if (!built.ok) throw new Error(JSON.stringify(built));
          const answer = await call(s, "swap_order_coupon", {
            p_order_id: o.orderId,
            p_request: {
              coupon: built.repriced.coupon ?? null,
              replace: built.repriced.replace,
              priced_as: built.repriced.pricedAs,
              charges: built.repriced.charges,
            },
          });
          expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
          expect(live(o.orderId, "difference").map((c) => c.total)).toEqual([0]);
          expect(liveTotal(o.orderId)).toBe(thb(270 * days));
          if (s === "hourly") differencesCarry(s, o.orderId);
        } finally {
          await saveSettings(s, { returning_enabled: false, coupons_enabled: false });
          setRules(shops[s], s === "hourly" ? HOURLY : DEFAULT);
        }
      });
});
