/**
 * Issue 264 item 2 (Mark, 17 Dec 2026, option b): swapChargeOf() keeps its
 * quote's own charge rules at the top of the charge, so store_charges()
 * compares them with the order's (orders.charge_rules) under the order's
 * lock. Its two callers, Swap (swapFor()) and Return early's special-price
 * difference (earlyReturnFor() with "recalculate"), both price with the
 * order's rules.
 *
 * D1-D5 (pins): the real callers on rule sets charge-rules-snapshots.test.ts
 * does not cover for them (a grace alone for Swap and for a swap's paid
 * later months; calendar days for the special-price difference) go
 * through, each charge with the order's rules.
 *
 * D6-D7 (pins): a quote priced by other rules than the order's is refused
 * by the database (charge_rules_changed), nothing written. The change
 * context is given calendar days on an hourly order, as a caller that
 * priced with the shop's rules of today might.
 *
 * End to end on the local stack: priced from real rows, stored by
 * swap_rental_unit() and return_early(). One shop per rule set, every case
 * its own vehicles, each booking placed from the database's clock (T,
 * clock_timestamp(), read after the case's setup), never a random day. No
 * VAT, no deposit, Remainder at full price, the rest kept as credit.
 * Bangkok (UTC+7, no daylight saving). Amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { rulesFromStored } from "@mango/booking/charge-rules";
import { changeContext, earlyReturnFor, swapFor, type ChangeContext } from "@/lib/order-changes";
import { bookAsStaff, type StaffBooking, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sql, type TestTenant } from "./helpers";
import { customer, vehicle, answer as answered, pickUpEnded } from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

const SEC = 1_000;
const MIN = 60 * SEC;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const BANGKOK = 7 * HOUR;
const thb = (baht: number) => baht * 100;

type Rules = { day_counting: "periods_24h" | "calendar_days"; grace_minutes: number; late_hourly: boolean };
const stored = (r: Rules) => ({ version: 1 as const, ...r });
const HOURLY: Rules = { day_counting: "periods_24h", grace_minutes: 0, late_hourly: true };
const CALENDAR: Rules = { day_counting: "calendar_days", grace_minutes: 0, late_hourly: false };
const GRACE: Rules = { day_counting: "periods_24h", grace_minutes: 30, late_hourly: false };

function run(statement: string) {
  const done = sql(statement);
  if (done.failed) throw new Error(done.failed);
  return done.out;
}

const shops: Record<"hourly" | "calendar" | "grace", TestTenant> = {} as never;
type Shop = keyof typeof shops;

beforeAll(async () => {
  for (const [key, rules] of [
    ["hourly", HOURLY],
    ["calendar", CALENDAR],
    ["grace", GRACE],
  ] as const) {
    const shop = await createTenant(`rules264-${key}`, {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    });
    shops[key] = shop;
    run(`
      update platform.tenants set late_return_grace_minutes = ${rules.grace_minutes}, staff_can_change_price = true
      where id = '${shop.id}';
      insert into platform.pricing_settings (tenant_id, currency, day_counting, late_hourly, deposit_mode)
      values ('${shop.id}', 'THB', '${rules.day_counting}', ${rules.late_hourly}, 'none')
      on conflict (tenant_id) do update
      set day_counting = excluded.day_counting, late_hourly = excluded.late_hourly, deposit_mode = 'none';`);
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

/** Every charge row of the order, void or not: "nothing written" compares it before and after. */
const allCharges = (orderId: string) =>
  run(`select coalesce(json_agg(c.id::text || ' ' || c.status order by c.seq), '[]') from platform.order_charges c where c.order_id = '${orderId}';`);
/** The units the rental's reservations hold, with each block's period: a swap would change them. */
const unitOf = (rentalId: string) =>
  run(
    `select coalesce(string_agg(b.unit_id::text || ' ' || b.period::text, ',' order by b.id), '') from platform.unit_blocks b
     join platform.reservations r on r.id = b.reservation_id where r.rental_id = '${rentalId}';`,
  );

/**
 * The rental's whole row as one md5 worked out in SQL (status, ends_at,
 * returned_at and every other column): "nothing written" compares it before
 * and after, as a small value, never a dump of the row.
 */
const rentalRow = (rentalId: string) =>
  run(`select md5(n::text) from platform.rentals n where n.id = '${rentalId}';`);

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

const freeUnit = (product: string, from: Date, to: Date) =>
  run(
    `select u.id from platform.units u where u.product_id = '${product}' and u.status = 'active' and not exists (select 1 from platform.unit_blocks b where b.unit_id = u.id and b.period && tstzrange('${from.toISOString()}', '${to.toISOString()}')) order by u.id limit 1;`,
  );

/** A Remainder swap at `at` to a free unit of `to`, the rest kept as credit: built, then sent through swap_rental_unit(). */
async function swapBuilt(ctx: ChangeContext, o: Order, to: string, at: Date) {
  const built = await swapFor(ctx, o.rentalIds[0], at, {
    unitId: freeUnit(to, at, o.end),
    option: "remainder",
    leftover: "credit",
    repair: false,
  });
  if (!built.ok) throw new Error(JSON.stringify(built));
  return built;
}
async function sendSwap(s: Shop, o: Order, request: Record<string, unknown>, at: Date) {
  return call(s, "swap_rental_unit", {
    p_order_id: o.orderId,
    p_rental_id: o.rentalIds[0],
    p_request: { ...request, priced_at: at.toISOString() },
  });
}

/** 4 days at ฿300 on 24-hour periods, `day` days in (day 2: 47h30m since the pickup), swapped or returned at `at`. */
async function fourDays(s: Shop, day: 1 | 2, priceChange?: number) {
  const bike = await perDay(s, 300);
  const at = pricedAt();
  const start = new Date(at.getTime() - (day * DAY - 30 * MIN));
  const o = await booked(s, bike, start, new Date(start.getTime() + 4 * DAY), priceChange);
  expect(live(o.orderId, "booking").map((c) => c.total)).toEqual([priceChange ?? thb(1200)]);
  return { o, at };
}

/**
 * How long after Bangkok's midnight `at` must be (issue 308 a). The booking
 * starts at that midnight (day 1) or the one before (day 2) and is picked up
 * at its start; the return is sent at `at`, which pricedAt() takes 30 s
 * behind the database's clock before the set-up (a vehicle, the booking, its
 * pickup) runs. Read from the code, nothing in return_early() fails for an
 * `at` just after midnight: before_pickup needs `at` not before the pickup,
 * the block's end is clamped to 1 second after its start, and the 2-minute
 * back-dating allowance is waived when priced_at is sent, all met by any `at`
 * from midnight on. The window is the margin the set-up was written with:
 * `at` and the start never meet on the edge (the pickup and the return
 * seconds apart), and 2 minutes is the database's own allowance for clocks
 * (`v_now - interval '2 minutes'`). Inside it the case would test the edge,
 * not the rules, so it never runs there: it waits.
 */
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

/** A special price of ฿1,000 over 4 calendar dates (list ฿1,200, from 00:00 on date D to 01:00 on D+3), at `at` on date `day`. */
async function fourCalendarDaysSpecial(day: 1 | 2) {
  const bike = await perDay("calendar", 300);
  const { at, midnight } = await pricedOutsideMidnightWindow();
  const start = new Date(midnight - (day - 1) * DAY);
  const o = await booked("calendar", bike, start, new Date(start.getTime() + 3 * DAY + HOUR), thb(1000));
  expect(live(o.orderId, "booking").map((c) => c.total)).toEqual([thb(1000)]);
  return { o, at };
}

describe("issue 264 item 2 pins: the real callers carry the order's rules (green before and after)", () => {
  for (const [id, day, total] of [
    ["D1", 2, 400],
    ["D2", 1, 600],
  ] as const)
    it(`${id}: a 30-minute grace alone: Swap ฿300 → ฿500 on day ${day}: ฿${total}, the order's rules on the swap charge`, async () => {
      const p500 = await perDay("grace", 500);
      const { o, at } = await fourDays("grace", day);
      const built = await swapBuilt(await ctxOf("grace", o.orderId), o, p500, at);
      expect(built.preview.total).toBe(thb(total));
      const answer = await sendSwap("grace", o, built.request, at);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(live(o.orderId, "swap")).toEqual([{ total: thb(total), rules: stored(GRACE) }]);
    });

  // ฿1,200 changed to ฿1,000, recalculated for the dates used: the credit is
  // ฿1,000 × the unused share; the difference (swapChargeOf()) bills the
  // dates used at list less what was charged for them.
  for (const [id, day, credit, difference] of [
    ["D3", 2, 500, 100],
    ["D4", 1, 750, 50],
  ] as const)
    it(`${id}: calendar days, a special price of ฿1,000, recalculated on date ${day}: credit ฿${credit}, difference +฿${difference}, both with the order's rules`, async () => {
      const { o, at } = await fourCalendarDaysSpecial(day);
      const built = await earlyReturnFor(await ctxOf("calendar", o.orderId), o.rentalIds[0], at, "credit", "recalculate");
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.preview.credit).toBe(thb(credit));
      expect(built.preview.difference).toBe(thb(difference));
      const answer = await call("calendar", "return_early", {
        p_order_id: o.orderId,
        p_rental_id: o.rentalIds[0],
        p_request: { ...built.request, priced_at: at.toISOString() },
      });
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(live(o.orderId, "early_return")).toEqual([{ total: -thb(credit), rules: stored(CALENDAR) }]);
      expect(live(o.orderId, "difference")).toEqual([{ total: thb(difference), rules: stored(CALENDAR) }]);
    }, 300_000); // room for the wait for Bangkok's midnight window to pass (issue 308 a)

  // 45 days at ฿300 (billed by the month), all paid (฿13,500), swapped by
  // Remainder to a ฿500 bike on day 11: 11 days at ฿300 and 34 at ฿500 is
  // ฿20,300 in all; the day-10 twin ฿20,500. Month 2 is paid, so it stays
  // with a difference beside it.
  it("D5: a 30-minute grace alone, billed by the month: swapped on day 11 (฿20,300 in all) and on day 10 (฿20,500), month 2's difference with the order's rules", async () => {
    for (const [day, total] of [
      [11, 20_300],
      [10, 20_500],
    ] as const) {
      const [old, dear] = [await perDay("grace", 300), await perDay("grace", 500)];
      const at = pricedAt();
      const start = new Date(at.getTime() - ((day - 1) * DAY + HOUR));
      const o = await booked("grace", old, start, new Date(start.getTime() + 45 * DAY));
      await payAll("grace", o.orderId);
      expect(liveTotal(o.orderId)).toBe(thb(13_500));
      const built = await swapBuilt(await ctxOf("grace", o.orderId), o, dear, at);
      const answer = await sendSwap("grace", o, built.request, at);
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(liveTotal(o.orderId), `day ${day}`).toBe(thb(total));
      const differences = live(o.orderId, "difference");
      expect(differences.length).toBeGreaterThan(0);
      for (const d of differences) expect(d.rules, "the difference's charge_rules").toEqual(stored(GRACE));
      expect(live(o.orderId, "swap").map((c) => c.rules)).toEqual([stored(GRACE)]);
    }
  });
});

describe("issue 264 item 2 pins: a quote priced by other rules than the order's is refused by the database", () => {
  /** The order's change context, priced as if by calendar days (the order is on hourly late charges). */
  const otherRules = async (orderId: string): Promise<ChangeContext> => ({
    ...(await ctxOf("hourly", orderId)),
    rules: rulesFromStored(stored(CALENDAR)),
  });

  it("D6: Swap ฿300 → ฿500 on day 2 priced by calendar days on an hourly order: charge_rules_changed, nothing written", async () => {
    const p500 = await perDay("hourly", 500);
    const { o, at } = await fourDays("hourly", 2);
    const before = { charges: allCharges(o.orderId), unit: unitOf(o.rentalIds[0]), rental: rentalRow(o.rentalIds[0]) };
    const built = await swapBuilt(await otherRules(o.orderId), o, p500, at);
    expect((built.request.charge as { snapshot: { charge_rules: unknown } }).snapshot.charge_rules).toEqual(
      stored(CALENDAR),
    );
    const answer = await sendSwap("hourly", o, built.request, at);
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: false, reason: "charge_rules_changed" });
    expect({ charges: allCharges(o.orderId), unit: unitOf(o.rentalIds[0]), rental: rentalRow(o.rentalIds[0]) }).toEqual(before);
  });

  it("D7: Return early's special-price difference (฿1,000, recalculated on day 2) priced by calendar days on an hourly order, the credit with the order's rules: charge_rules_changed, nothing written", async () => {
    const { o, at } = await fourDays("hourly", 2, thb(1000));
    const before = { charges: allCharges(o.orderId), unit: unitOf(o.rentalIds[0]), rental: rentalRow(o.rentalIds[0]) };
    const built = await earlyReturnFor(await otherRules(o.orderId), o.rentalIds[0], at, "credit", "recalculate");
    if (!built.ok) throw new Error(JSON.stringify(built));
    const credit = built.request.charge as unknown as { snapshot: Record<string, unknown> };
    const [difference] = built.request.charges as unknown as { snapshot: Record<string, unknown> }[];
    expect(difference.snapshot.charge_rules).toEqual(stored(CALENDAR));
    const answer = await call("hourly", "return_early", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: {
        ...built.request,
        priced_at: at.toISOString(),
        // Only the difference (swapChargeOf()) carries the other rules.
        charge: { ...credit, snapshot: { ...credit.snapshot, charge_rules: stored(HOURLY) } },
      },
    });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: false, reason: "charge_rules_changed" });
    expect({ charges: allCharges(o.orderId), unit: unitOf(o.rentalIds[0]), rental: rentalRow(o.rentalIds[0]) }).toEqual(before);
  });
});
