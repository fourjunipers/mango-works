/**
 * Charge rules, stage CR3b (issue 151): staff change the price of a late
 * charge that exists, at the SAME return time (platform.change_late_charge(),
 * migration 20261215000100; docs/platform/charge-rules-plan.md §7.4). End
 * to end on the local stack: changeLateFor() in lib/order-changes.ts makes
 * the request from real rows and the function stores it.
 *
 *   - ฿300 changed to ฿150, back up to ฿300, to ฿0 (a waiver, with a reason)
 *     and from the waiver to ฿200, paid and unpaid: the old charge voided and
 *     a new one written, or kept with a difference beside it; the recorded
 *     return time never moves; rentals.late_charged and the late charges
 *     always agree;
 *   - the most that can be typed is what the late time comes to with the
 *     booking's own discount, whatever staff changed the late charge to
 *     before (also on Edit return time, after an override);
 *   - the change-price permission (the waive permission too for ฿0), never
 *     the edit-return-time permission, never the server;
 *   - the refusals in words, two changes at once, and the races against a
 *     payment, revert_return() and edit_return_time();
 *   - N4 and N5 of Fable's review of PR 144 (store_charges(),
 *     edit_return_time()).
 *
 * Shop: Bangkok (UTC+7, no daylight saving). Amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import * as orderChanges from "@/lib/order-changes";
import {
  changeContext,
  earlyReturnFor,
  editReturnFor,
  returnFor,
  type ChangeContext,
} from "@/lib/order-changes";
import { isKnownRefusal } from "@/lib/order-refusals";
import { bookAsStaff, type StaffBooking, type StaffDb } from "@/lib/staff-booking";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { createTenant, deleteTenant, serviceClient, sql, type TestTenant } from "./helpers";
import { customer, name, vehicle, answer, pickUpEnded } from "./order-status";

vi.setConfig({ testTimeout: 90_000 });

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;
const thb = (baht: number) => baht * 100;

let shop: TestTenant;
/** ฿300 a day (฿300 × days, 1 to 30), ฿50 an hour. */
let bike: { id: string; units: string[] };
/** ฿20 a day, no hourly price. */
let helmet: string;

type Member = "owner" | "manager" | "staff" | "mechanic";
const db = (who: Member) => shop.members[who].db;

beforeAll(async () => {
  shop = await createTenant("cr3bchange", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  bike = await vehicle(shop, 60);
  const priced = await db("owner").rpc("save_product_pricing", {
    p_product_id: bike.id,
    p_settings: {
      pricing_method: "tiered",
      own_list: {
        hourly: thb(50),
        days: Array.from({ length: 30 }, (_, i) => ({
          day: i + 1,
          value: thb(300) * (i + 1),
          source: "manual",
        })),
      },
    } as never,
  });
  if (priced.error) throw new Error(priced.error.message);
  const made = await db("owner").rpc("create_general_product", {
    p_tenant_id: shop.id,
    p_type: "gear",
    p_name: name("Helmet"),
    p_track_units: false,
    p_quantities: [{ location_id: shop.locationId, quantity: 200 }],
  } as never);
  if (made.error) throw new Error(made.error.message);
  helmet = made.data as unknown as string;
  const helmetPriced = await db("owner").rpc("save_product_pricing", {
    p_product_id: helmet,
    p_settings: { pricing_method: "per_period", price_amount: thb(20), price_period: "day" } as never,
  });
  if (helmetPriced.error) throw new Error(helmetPriced.error.message);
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

/** record_payment()'s answer as it is (a race may refuse it). */
async function payment(orderId: string, amount: number) {
  return call(
    "record_payment",
    {
      p_payment: {
        order_id: orderId,
        amount,
        method: "cash",
        kind: "payment",
        idempotency_key: randomUUID(),
      },
    },
    "owner",
  );
}

async function pay(orderId: string, amount: number) {
  expect(await payment(orderId, amount), "payment").toMatchObject({ ok: true });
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
const live = (orderId: string) => charges(orderId).filter((c) => c.status !== "void");
const lateTotal = (orderId: string) =>
  live(orderId)
    .filter((c) => c.kind === "late_return" || c.kind === "difference")
    .reduce((sum, c) => sum + Number(c.total), 0);
const lateCharge = (orderId: string) => live(orderId).find((c) => c.kind === "late_return");

/** The return's audit event (the latest of `action`). */
function lastEvent(orderId: string, action: "return" | "edit_return_time") {
  return JSON.parse(
    run(
      `select after::text from platform.audit_events where entity_id = '${orderId}' and action = '${action}' order by at desc, id desc limit 1;`,
    ),
  ) as Record<string, unknown>;
}

/**
 * A booking of `days` days whose end was `late` ms before a return a minute
 * ago: the pickup, the booked end and the return, from one reading of the
 * clock.
 */
function lateTimes(late: number, days = 2) {
  const back = Date.now() - MIN;
  const end = back - late;
  return { start: new Date(end - days * DAY), end: new Date(end), back: new Date(back) };
}

/** Return at `back` through the Return dialog's builder, as `who`; the answer and what was sent. */
async function returnAt(
  orderId: string,
  rentalId: string,
  back: Date,
  who: Member = "staff",
  more: { waive?: string; override?: { amount: number; reason: string } } = {},
) {
  const built = await returnFor(
    await ctxOf(orderId, who),
    rentalId,
    back,
    more.waive ?? null,
    // A return dated earlier than two minutes ago needs a reason.
    "Back earlier",
    new Date(),
    more.override ?? null,
  );
  if (!built.ok) return { built, answer: null };
  const answer = await call(
    "return_rental",
    { p_order_id: orderId, p_rental_id: rentalId, p_request: built.request },
    who,
  );
  return { built, answer };
}

async function editReturnAt(
  orderId: string,
  rentalId: string,
  back: Date,
  who: Member = "staff",
  more: { waive?: string; override?: { amount: number; reason: string } } = {},
) {
  const built = await editReturnFor(
    await ctxOf(orderId, who),
    rentalId,
    back,
    "Corrected",
    more.waive ?? null,
    more.override ?? null,
  );
  if (!built.ok) return { built, answer: null };
  const answer = await call(
    "edit_return_time",
    { p_order_id: orderId, p_rental_id: rentalId, p_request: built.request },
    who,
  );
  return { built, answer };
}

// ---------------------------------------------------------------------------
// What this file adds to the helpers above.

type LateChange = { amount: number; reason: string };
type ChangeBuilt =
  | {
      ok: true;
      preview: {
        /** What the return's late charges come to now. */
        current: number;
        /** The most that can be typed (before VAT where the shop adds it on top). */
        max: number;
        /** What the amount typed comes to (with VAT). */
        amount: number | null;
        difference: number | null;
        taxAdded?: boolean;
      };
      request: Record<string, unknown> | null;
    }
  | { ok: false; reason: string };

/** changeLateFor(), looked up when called: before it exists each test fails on its own. */
const changeLateFor = (ctx: ChangeContext, rentalId: string, change: LateChange | null) =>
  (
    orderChanges as unknown as {
      changeLateFor: (c: ChangeContext, r: string, o: LateChange | null) => Promise<ChangeBuilt>;
    }
  ).changeLateFor(ctx, rentalId, change);

/** The late charge changed to `amount` through the builder and change_late_charge(), as `who`. */
async function changeLate(
  orderId: string,
  rentalId: string,
  amount: number,
  reason = "",
  who: Member = "owner",
) {
  const built = await changeLateFor(await ctxOf(orderId, who), rentalId, { amount, reason });
  if (!built.ok || !built.request) return { built, answer: null };
  const answer = await call(
    "change_late_charge",
    { p_order_id: orderId, p_rental_id: rentalId, p_request: built.request },
    who,
  );
  return { built, answer };
}

/** A request built by the owner, sent by `who` (for members who can't open the order). */
async function sendAs(who: Member, orderId: string, rentalId: string, request: Record<string, unknown>) {
  return call("change_late_charge", { p_order_id: orderId, p_rental_id: rentalId, p_request: request }, who);
}

type RentalRow = { returned_at: string | null; late_charged: number | null; return_charge_id: string | null };
const rental = (rentalId: string) =>
  JSON.parse(
    run(
      `select json_build_object('returned_at', returned_at, 'late_charged', late_charged, 'return_charge_id', return_charge_id)::text from platform.rentals where id = '${rentalId}';`,
    ),
  ) as RentalRow;

/**
 * rentals.late_charged and the late charges agree: the return's late charge
 * (when it is not void) and the live differences add up to `amount`, and
 * late_charged, once it is set, says the same.
 */
function expectLate(orderId: string, rentalId: string, amount: number) {
  expect(lateTotal(orderId), "the late charges").toBe(amount);
  const r = rental(rentalId);
  if (r.late_charged !== null) expect(r.late_charged, "rentals.late_charged").toBe(amount);
  else {
    const own = charges(orderId).find((c) => c.id === r.return_charge_id);
    expect(own && own.status !== "void" ? Number(own.total) : 0, "the return's charge").toBe(amount);
  }
}

async function money(orderId: string) {
  const { data, error } = await db("owner").rpc("order_view", { p_tenant_id: shop.id, p_order_id: orderId });
  if (error) throw new Error(error.message);
  return (data as unknown as { money: { balance: number; credit: number } }).money;
}

const count = (orderId: string) =>
  Number(run(`select count(*) from platform.order_charges where order_id = '${orderId}';`));

function lastChange(orderId: string) {
  return JSON.parse(
    run(
      `select coalesce((select after::text from platform.audit_events where entity_id = '${orderId}' and action = 'change_late_charge' order by at desc, id desc limit 1), 'null');`,
    ),
  ) as Record<string, unknown> | null;
}

/**
 * Two days (฿600), returned one day late (30 minutes past the booked end):
 * a late charge of ฿300 (or what the booking's discount leaves of it),
 * with everything owed paid when `paid`.
 */
async function lateReturned(
  paid: boolean,
  more: Parameters<typeof book>[1] & { helmet?: boolean } = {},
) {
  const t = lateTimes(30 * MIN);
  const lines: Line[] = [{ product: bike.id, start: t.start, end: t.end }];
  if (more.helmet) lines.push({ product: helmet, start: t.start, end: t.end, parent: 0 });
  const o = await book(lines, more);
  await pickUp(o.orderId);
  const first = await returnAt(o.orderId, o.rentalIds[0], t.back, "owner");
  expect(first.answer, JSON.stringify(first)).toMatchObject({ ok: true });
  if (paid) await pay(o.orderId, (await money(o.orderId)).balance);
  return { o, t, rentalId: o.rentalIds[0] };
}

const PAID = [false, true] as const;
const said = (paid: boolean) => (paid ? "paid" : "unpaid");

// ---------------------------------------------------------------------------

describe("a late charge changed at the same return time (issue 151, plan §7.4)", () => {
  for (const paid of PAID)
    it(`฿300 changed to ฿150 with a reason (${said(paid)}): the return time stays, the charges and late_charged agree`, async () => {
      const { o, rentalId } = await lateReturned(paid);
      expectLate(o.orderId, rentalId, thb(300));
      const before = rental(rentalId);
      const first = lateCharge(o.orderId)!;
      const { built, answer } = await changeLate(o.orderId, rentalId, thb(150), "Agreed at the counter");
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.preview).toMatchObject({ current: thb(300), max: thb(300), amount: thb(150) });
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      const after = rental(rentalId);
      expect(after.returned_at).toBe(before.returned_at);
      expectLate(o.orderId, rentalId, thb(150));
      if (paid) {
        // The paid charge stays; a difference of −฿150 beside it; ฿150 in credit.
        expect(lateCharge(o.orderId)).toMatchObject({ id: first.id, total: thb(300) });
        expect(live(o.orderId).filter((c) => c.kind === "difference").map((c) => c.total)).toEqual([-thb(150)]);
        expect(await money(o.orderId)).toMatchObject({ balance: -thb(150), credit: thb(150) });
        expect(after.late_charged).toBe(thb(150));
      } else {
        // The old charge voided, the new one in its place.
        expect(charges(o.orderId).find((c) => c.id === first.id)?.status).toBe("void");
        expect(lateCharge(o.orderId)).toMatchObject({ total: thb(150) });
        expect(lateCharge(o.orderId)!.id).toBe(after.return_charge_id);
        expect(live(o.orderId).filter((c) => c.kind === "difference")).toEqual([]);
        expect((await money(o.orderId)).balance).toBe(thb(600 + 150));
      }
      expect(lastChange(o.orderId)).toMatchObject({
        reason: "Agreed at the counter",
        was_amount: thb(300),
        amount: thb(150),
        waived: false,
        with_money: paid,
      });
      // The reason is on the changed line too, with who changed it.
      expect(
        run(
          `select string_agg(distinct override_reason, ',') from platform.order_lines where order_id = '${o.orderId}' and override_by = '${shop.members.owner.id}' and price_change_num is not null;`,
        ),
      ).toBe("Agreed at the counter");
    });

  for (const paid of PAID)
    it(`down, back up, to ฿0 and up from the waiver (${said(paid)}): ฿150, ฿300, never ฿301, ฿0 with a reason, ฿200`, async () => {
      const { o, rentalId } = await lateReturned(paid);
      const returned = rental(rentalId).returned_at;
      const down = await changeLate(o.orderId, rentalId, thb(150));
      expect(down.answer, JSON.stringify(down)).toMatchObject({ ok: true });
      expectLate(o.orderId, rentalId, thb(150));

      // Back up to what the late time comes to: the earlier change is no limit.
      const above = await changeLate(o.orderId, rentalId, thb(301));
      expect(above.built).toMatchObject({ ok: false, reason: "price_too_high" });
      const up = await changeLate(o.orderId, rentalId, thb(300), "Back to the full day");
      if (!up.built.ok) throw new Error(JSON.stringify(up.built));
      expect(up.built.preview).toMatchObject({ current: thb(150), max: thb(300) });
      expect(up.answer, JSON.stringify(up)).toMatchObject({ ok: true });
      expectLate(o.orderId, rentalId, thb(300));

      // ฿0 is a waiver: a reason is needed, and it is stored.
      const blank = await changeLate(o.orderId, rentalId, 0, "  ");
      expect(blank.built).toMatchObject({ ok: false, reason: "waive_reason_needed" });
      const waived = await changeLate(o.orderId, rentalId, 0, "Our mistake");
      expect(waived.answer, JSON.stringify(waived)).toMatchObject({ ok: true });
      expectLate(o.orderId, rentalId, 0);
      const keys = { waived: true, reason: "Our mistake" };
      if (paid) {
        const last = live(o.orderId).filter((c) => c.kind === "difference").at(-1)!;
        expect(last.snapshot).toMatchObject(keys);
      } else expect(lateCharge(o.orderId)).toMatchObject({ total: 0, snapshot: keys });
      expect(lastChange(o.orderId)).toMatchObject({ waived: true, waive_reason: "Our mistake", amount: 0 });

      // A waived charge can be set to ฿200 (and to no more than ฿300).
      const over = await changeLate(o.orderId, rentalId, thb(301));
      expect(over.built).toMatchObject({ ok: false, reason: "price_too_high" });
      const again = await changeLate(o.orderId, rentalId, thb(200));
      if (!again.built.ok) throw new Error(JSON.stringify(again.built));
      expect(again.built.preview).toMatchObject({ current: 0, max: thb(300) });
      expect(again.answer, JSON.stringify(again)).toMatchObject({ ok: true });
      expectLate(o.orderId, rentalId, thb(200));
      expect(rental(rentalId).returned_at).toBe(returned);
      const m = await money(o.orderId);
      if (paid) expect(m).toMatchObject({ balance: -thb(100), credit: thb(100) });
      else expect(m.balance).toBe(thb(600 + 200));
    });

  for (const paid of PAID)
    it(`a ratio discount (20% off: a late day is ฿240) is the limit (${said(paid)}): ฿100, then ฿240, never ฿241`, async () => {
      const { o, rentalId } = await lateReturned(paid, { discountBp: 2000 });
      expectLate(o.orderId, rentalId, thb(240));
      const down = await changeLate(o.orderId, rentalId, thb(100));
      expect(down.answer, JSON.stringify(down)).toMatchObject({ ok: true });
      expectLate(o.orderId, rentalId, thb(100));
      const above = await changeLate(o.orderId, rentalId, thb(241));
      expect(above.built).toMatchObject({ ok: false, reason: "price_too_high" });
      const up = await changeLate(o.orderId, rentalId, thb(240));
      if (!up.built.ok) throw new Error(JSON.stringify(up.built));
      expect(up.built.preview.max).toBe(thb(240));
      expect(up.answer, JSON.stringify(up)).toMatchObject({ ok: true });
      expectLate(o.orderId, rentalId, thb(240));
    });

  for (const paid of PAID)
    it(`a carried price change (฿600 changed to ฿450: a late day is ฿225) is the limit (${said(paid)}): ฿100, then ฿225, never ฿226`, async () => {
      const { o, rentalId } = await lateReturned(paid, { priceChange: thb(450) });
      expectLate(o.orderId, rentalId, thb(225));
      const down = await changeLate(o.orderId, rentalId, thb(100));
      expect(down.answer, JSON.stringify(down)).toMatchObject({ ok: true });
      expectLate(o.orderId, rentalId, thb(100));
      const above = await changeLate(o.orderId, rentalId, thb(226));
      expect(above.built).toMatchObject({ ok: false, reason: "price_too_high" });
      const up = await changeLate(o.orderId, rentalId, thb(225));
      if (!up.built.ok) throw new Error(JSON.stringify(up.built));
      expect(up.built.preview.max).toBe(thb(225));
      expect(up.answer, JSON.stringify(up)).toMatchObject({ ok: true });
      expectLate(o.orderId, rentalId, thb(225));
    });

  for (const paid of PAID)
    it(`with an extra (bike ฿300 + helmet ฿20): ฿320 changed to ฿160 and back (${said(paid)})`, async () => {
      const { o, rentalId } = await lateReturned(paid, { helmet: true });
      expectLate(o.orderId, rentalId, thb(320));
      const down = await changeLate(o.orderId, rentalId, thb(160), "Half");
      expect(down.answer, JSON.stringify(down)).toMatchObject({ ok: true });
      expectLate(o.orderId, rentalId, thb(160));
      // The helmet returned with the bike has the same return's amount.
      expect(rental(o.rentalIds[1]).late_charged).toBe(rental(rentalId).late_charged);
      const up = await changeLate(o.orderId, rentalId, thb(320));
      expect(up.answer, JSON.stringify(up)).toMatchObject({ ok: true });
      expectLate(o.orderId, rentalId, thb(320));
      const above = await changeLate(o.orderId, rentalId, thb(321));
      expect(above.built).toMatchObject({ ok: false, reason: "price_too_high" });
    });

  it("the amount it already is answers unchanged, nothing written", async () => {
    const { o, rentalId } = await lateReturned(false);
    const n = count(o.orderId);
    const same = await changeLate(o.orderId, rentalId, thb(300));
    expect(same.built).toMatchObject({ ok: false, reason: "unchanged" });
    expect(count(o.orderId)).toBe(n);
  });
});

describe("VAT added on top: the amount typed is before VAT, and the total is shown (as CR3, B1)", () => {
  let profile: string;
  beforeAll(async () => {
    const made = await db("owner").rpc("save_tax_profile", {
      p_tenant_id: shop.id,
      p_profile: { name: "VAT 7%", rate_bp: 700 },
    } as never);
    if (made.error) throw new Error(made.error.message);
    profile = made.data as unknown as string;
  });
  async function vatOnTop(on: boolean) {
    const { error } = await db("owner").rpc("save_pricing_settings", {
      p_tenant_id: shop.id,
      p_settings: (on
        ? { tax_inclusive: false, default_tax_profile_id: profile }
        : { tax_inclusive: true, default_tax_profile_id: null }) as never,
    });
    if (error) throw new Error(error.message);
  }

  for (const paid of PAID)
    it(`฿321 with VAT (฿300 before it): ฿150 typed stores ฿160.50, ฿300 typed is ฿321 again, ฿310 is too high (${said(paid)})`, async () => {
      await vatOnTop(true);
      try {
        const { o, rentalId } = await lateReturned(paid);
        expectLate(o.orderId, rentalId, 32100);
        const shown = await changeLateFor(await ctxOf(o.orderId, "owner"), rentalId, null);
        if (!shown.ok) throw new Error(JSON.stringify(shown));
        expect(shown.preview).toMatchObject({ current: 32100, max: thb(300), taxAdded: true });
        const down = await changeLate(o.orderId, rentalId, thb(150), "Half");
        if (!down.built.ok) throw new Error(JSON.stringify(down.built));
        expect(down.built.preview).toMatchObject({ amount: 16050, taxAdded: true });
        expect(down.answer, JSON.stringify(down)).toMatchObject({ ok: true });
        expectLate(o.orderId, rentalId, 16050);
        const above = await changeLate(o.orderId, rentalId, thb(310));
        expect(above.built).toMatchObject({ ok: false, reason: "price_too_high" });
        const up = await changeLate(o.orderId, rentalId, thb(300));
        expect(up.answer, JSON.stringify(up)).toMatchObject({ ok: true });
        expectLate(o.orderId, rentalId, 32100);
      } finally {
        await vatOnTop(false);
      }
    });
});

describe("Edit return time after a changed late charge", () => {
  for (const paid of PAID)
    it(`nothing typed: the earlier change is carried (฿300 cut to ฿200, corrected to two days: ฿400) (${said(paid)})`, async () => {
      const t = lateTimes(DAY + 30 * MIN);
      const o = await book([{ product: bike.id, start: t.start, end: t.end }]);
      await pickUp(o.orderId);
      const first = await returnAt(o.orderId, o.rentalIds[0], new Date(t.end.getTime() + 30 * MIN), "owner");
      expect(first.answer, JSON.stringify(first)).toMatchObject({ ok: true });
      if (paid) await pay(o.orderId, thb(600 + 300));
      const cut = await changeLate(o.orderId, o.rentalIds[0], thb(200));
      expect(cut.answer, JSON.stringify(cut)).toMatchObject({ ok: true });
      const edited = await editReturnAt(o.orderId, o.rentalIds[0], t.back, "owner");
      if (!edited.built.ok) throw new Error(JSON.stringify(edited.built));
      expect(edited.built.preview.amount).toBe(thb(400));
      expect(edited.answer, JSON.stringify(edited)).toMatchObject({ ok: true });
      expectLate(o.orderId, o.rentalIds[0], thb(400));
    });

  for (const paid of PAID)
    it(`an amount typed is limited by the late time, not by the earlier change: ฿150 on Return, two days typed ฿500, never ฿601 (${said(paid)})`, async () => {
      const t = lateTimes(DAY + 30 * MIN);
      const o = await book([{ product: bike.id, start: t.start, end: t.end }]);
      await pickUp(o.orderId);
      const first = await returnAt(o.orderId, o.rentalIds[0], new Date(t.end.getTime() + 30 * MIN), "owner", {
        override: { amount: thb(150), reason: "Half a day" },
      });
      expect(first.answer, JSON.stringify(first)).toMatchObject({ ok: true });
      if (paid) await pay(o.orderId, thb(600 + 150));
      const above = await editReturnAt(o.orderId, o.rentalIds[0], t.back, "owner", {
        override: { amount: thb(601), reason: "More" },
      });
      expect(above.built).toMatchObject({ ok: false, reason: "price_too_high" });
      const typed = await editReturnAt(o.orderId, o.rentalIds[0], t.back, "owner", {
        override: { amount: thb(500), reason: "Two days, less 100" },
      });
      if (!typed.built.ok) throw new Error(JSON.stringify(typed.built));
      expect(typed.answer, JSON.stringify(typed)).toMatchObject({ ok: true });
      expectLate(o.orderId, o.rentalIds[0], thb(500));
    });
});

describe("who may change a late charge: the change-price permission, the waive permission for ฿0, never the server", () => {
  beforeEach(() => {
    // The edit-return-time permission is not needed for any of these.
    run(`update platform.tenants set staff_can_edit_return_time = false where id = '${shop.id}';`);
  });

  for (const who of ["owner", "manager"] as const)
    it(`${who}: always, whatever the staff permissions say`, async () => {
      setShop({ changePrice: false, waive: false });
      const { o, rentalId } = await lateReturned(false);
      const down = await changeLate(o.orderId, rentalId, thb(150), "", who);
      expect(down.answer, JSON.stringify(down)).toMatchObject({ ok: true });
      const waived = await changeLate(o.orderId, rentalId, 0, "Goodwill", who);
      expect(waived.answer, JSON.stringify(waived)).toMatchObject({ ok: true });
      expectLate(o.orderId, rentalId, 0);
    });

  const cases: { changePrice: boolean; waive: boolean; amount: boolean; zero: boolean }[] = [
    { changePrice: true, waive: true, amount: true, zero: true },
    { changePrice: true, waive: false, amount: true, zero: true },
    { changePrice: false, waive: true, amount: false, zero: true },
    { changePrice: false, waive: false, amount: false, zero: false },
  ];
  for (const c of cases)
    it(`staff, change price ${c.changePrice ? "on" : "off"}, waive ${c.waive ? "on" : "off"}, edit return time off: ฿150 ${c.amount ? "taken" : "refused"}, ฿0 ${c.zero ? "taken" : "refused"}`, async () => {
      const { o, rentalId } = await lateReturned(false);
      // Built by the owner, so what is refused is the call, not the build.
      const amount = await changeLateFor(await ctxOf(o.orderId, "owner"), rentalId, { amount: thb(150), reason: "" });
      const zero = await changeLateFor(await ctxOf(o.orderId, "owner"), rentalId, { amount: 0, reason: "Goodwill" });
      if (!amount.ok || !zero.ok) throw new Error(JSON.stringify([amount, zero]));
      setShop({ changePrice: c.changePrice, waive: c.waive });
      const n = count(o.orderId);
      const sentAmount = await sendAs("staff", o.orderId, rentalId, amount.request!);
      if (c.amount) {
        expect(sentAmount, JSON.stringify(sentAmount)).toMatchObject({ ok: true });
        expectLate(o.orderId, rentalId, thb(150));
        return;
      }
      expect(sentAmount).toMatchObject({ ok: false, reason: "not_allowed" });
      expect(count(o.orderId)).toBe(n);
      expectLate(o.orderId, rentalId, thb(300));
      const sentZero = await sendAs("staff", o.orderId, rentalId, zero.request!);
      if (c.zero) expect(sentZero, JSON.stringify(sentZero)).toMatchObject({ ok: true });
      else expect(sentZero).toMatchObject({ ok: false, reason: "not_allowed" });
      expectLate(o.orderId, rentalId, c.zero ? 0 : thb(300));
    });

  it("staff with the change-price permission and not the waive one: ฿0 is taken as a waiver (decision E)", async () => {
    setShop({ changePrice: true, waive: false });
    const { o, rentalId } = await lateReturned(false);
    const waived = await changeLate(o.orderId, rentalId, 0, "Goodwill", "staff");
    expect(waived.answer, JSON.stringify(waived)).toMatchObject({ ok: true });
    expectLate(o.orderId, rentalId, 0);
  });

  it("a mechanic, another shop's owner and the server: refused, nothing written", async () => {
    const { o, rentalId } = await lateReturned(false);
    const built = await changeLateFor(await ctxOf(o.orderId, "owner"), rentalId, { amount: thb(150), reason: "" });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const n = count(o.orderId);
    expect(await sendAs("mechanic", o.orderId, rentalId, built.request!)).toMatchObject({
      ok: false,
      reason: "not_allowed",
    });
    const other = await createTenant("cr3bother", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    });
    try {
      const args = { p_order_id: o.orderId, p_rental_id: rentalId, p_request: built.request };
      // In this shop they are no member; in their own shop the order is not.
      const here = await other.members.owner.db.rpc(
        "change_late_charge" as never,
        { p_tenant_id: shop.id, ...args } as never,
      );
      expect(here.error, here.error?.message).toBeNull();
      expect(here.data).toMatchObject({ ok: false, reason: "not_allowed" });
      const there = await other.members.owner.db.rpc(
        "change_late_charge" as never,
        { p_tenant_id: other.id, ...args } as never,
      );
      expect(there.error, there.error?.message).toBeNull();
      expect(there.data).toMatchObject({ ok: false, reason: "not_found" });
      // The server has no grant on it (as on edit_return_time()).
      const server = await serviceClient().rpc(
        "change_late_charge" as never,
        { p_tenant_id: shop.id, ...args } as never,
      );
      expect(server.error?.code).toBe("42501");
    } finally {
      await deleteTenant(other);
    }
    expect(count(o.orderId)).toBe(n);
    expectLate(o.orderId, rentalId, thb(300));
  });
});

describe("nothing to change, and the refusals in words", () => {
  const worded = (reason: string) => {
    expect(isKnownRefusal(reason), `${reason} is a known refusal`).toBe(true);
    for (const messages of [en, th]) {
      const words = (messages.OrderActions.refusal as Record<string, string>)[reason];
      expect(words, `${reason} has words`).toBeTruthy();
    }
  };

  it("a return that isn't late: nothing to change (not_late), from the builder and from the database", async () => {
    setShop({ grace: 60 });
    const t = lateTimes(20 * MIN);
    const o = await book([{ product: bike.id, start: t.start, end: t.end }]);
    await pickUp(o.orderId);
    const first = await returnAt(o.orderId, o.rentalIds[0], t.back, "owner");
    expect(first.answer, JSON.stringify(first)).toMatchObject({ ok: true });
    const built = await changeLateFor(await ctxOf(o.orderId, "owner"), o.rentalIds[0], { amount: thb(100), reason: "" });
    expect(built).toMatchObject({ ok: false, reason: "not_late" });
    worded("not_late");
    const sent = await sendAs("owner", o.orderId, o.rentalIds[0], {
      was_returned_at: rental(o.rentalIds[0]).returned_at,
      was_amount: 0,
      waive_reason: "No charge",
    });
    expect(sent).toMatchObject({ ok: false, reason: "not_late" });
  });

  it("late, but the late time prices at ฿0 (decision G, inside a day already paid): nothing to change", async () => {
    // Due 6 hours into the second day (2 days charged), back an hour before that day ends.
    const back = Date.now() - MIN;
    const start = back - 2 * DAY + HOUR;
    const end = start + DAY + 6 * HOUR;
    const o = await book([{ product: bike.id, start: new Date(start), end: new Date(end) }]);
    await pickUp(o.orderId);
    const first = await returnAt(o.orderId, o.rentalIds[0], new Date(back), "owner");
    if (!first.built.ok) throw new Error(JSON.stringify(first.built));
    expect(first.built.request).toMatchObject({ no_late_charge: true });
    expect(first.answer, JSON.stringify(first)).toMatchObject({ ok: true });
    const built = await changeLateFor(await ctxOf(o.orderId, "owner"), o.rentalIds[0], { amount: thb(100), reason: "" });
    expect(built).toMatchObject({ ok: false, reason: "no_late_charge_to_change" });
    worded("no_late_charge_to_change");
    const shown = await changeLateFor(await ctxOf(o.orderId, "owner"), o.rentalIds[0], null);
    expect(shown).toMatchObject({ ok: false, reason: "no_late_charge_to_change" });
  });

  it("an early return: refused in words (early_return)", async () => {
    const start = Date.now() - HOUR;
    const o = await book([{ product: bike.id, start: new Date(start), end: new Date(start + 3 * DAY) }]);
    await pickUp(o.orderId);
    const early = await earlyReturnFor(
      await ctxOf(o.orderId, "owner"),
      o.rentalIds[0],
      new Date(Date.now() - MIN),
      "credit",
    );
    if (!early.ok) throw new Error(JSON.stringify(early));
    expect(
      await call(
        "return_early",
        { p_order_id: o.orderId, p_rental_id: o.rentalIds[0], p_request: early.request },
        "owner",
      ),
    ).toMatchObject({ ok: true });
    const built = await changeLateFor(await ctxOf(o.orderId, "owner"), o.rentalIds[0], { amount: thb(100), reason: "" });
    expect(built).toMatchObject({ ok: false, reason: "early_return" });
    const sent = await sendAs("owner", o.orderId, o.rentalIds[0], {
      was_returned_at: rental(o.rentalIds[0]).returned_at,
      was_amount: 0,
      waive_reason: "No charge",
    });
    expect(sent).toMatchObject({ ok: false, reason: "early_return" });
    worded("early_return");
  });

  it("a reverted return: the change built before it is refused (not_returned), nothing written", async () => {
    const { o, rentalId } = await lateReturned(false);
    const built = await changeLateFor(await ctxOf(o.orderId, "owner"), rentalId, { amount: thb(150), reason: "" });
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(await call("revert_return", { p_order_id: o.orderId, p_rental_id: rentalId }, "owner")).toMatchObject({
      ok: true,
    });
    const n = count(o.orderId);
    expect(await sendAs("owner", o.orderId, rentalId, built.request!)).toMatchObject({
      ok: false,
      reason: "not_returned",
    });
    worded("not_returned");
    expect(count(o.orderId)).toBe(n);
    const again = await changeLateFor(await ctxOf(o.orderId, "owner"), rentalId, { amount: thb(150), reason: "" });
    expect(again).toMatchObject({ ok: false, reason: "not_returned" });
  });

  it("an archived order and a cancelled one: refused in words (not_booked), nothing written", async () => {
    const { o, rentalId } = await lateReturned(true);
    const built = await changeLateFor(await ctxOf(o.orderId, "owner"), rentalId, { amount: thb(150), reason: "" });
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(await call("archive_order", { p_order_id: o.orderId }, "owner")).toMatchObject({ ok: true });
    const n = count(o.orderId);
    expect(await sendAs("owner", o.orderId, rentalId, built.request!)).toMatchObject({
      ok: false,
      reason: "not_booked",
    });
    expect(count(o.orderId)).toBe(n);
    worded("not_booked");
    // A cancelled order (an order with a returned rental can't be cancelled
    // through the app: the status is set straight, with the triggers off).
    const c = await lateReturned(false);
    const request = await changeLateFor(await ctxOf(c.o.orderId, "owner"), c.rentalId, { amount: thb(150), reason: "" });
    if (!request.ok) throw new Error(JSON.stringify(request));
    run(`
      begin;
      set local session_replication_role = replica;
      update platform.orders set status = 'canceled' where id = '${c.o.orderId}';
      commit;`);
    expect(await sendAs("owner", c.o.orderId, c.rentalId, request.request!)).toMatchObject({
      ok: false,
      reason: "not_booked",
    });
    expectLate(c.o.orderId, c.rentalId, thb(300));
  });
});

describe("the same change twice, two at once, and the races", () => {
  for (const paid of PAID)
    it(`the same change sent twice (${said(paid)}): the second is try_again, written once`, async () => {
      const { o, rentalId } = await lateReturned(paid);
      const built = await changeLateFor(await ctxOf(o.orderId, "owner"), rentalId, { amount: thb(150), reason: "" });
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(await sendAs("owner", o.orderId, rentalId, built.request!)).toMatchObject({ ok: true });
      const n = count(o.orderId);
      expect(await sendAs("owner", o.orderId, rentalId, built.request!)).toMatchObject({
        ok: false,
        reason: "try_again",
      });
      expect(count(o.orderId)).toBe(n);
      expectLate(o.orderId, rentalId, thb(150));
    });

  for (const paid of PAID)
    it(`two people at once (${said(paid)}): one is taken, the other try_again`, async () => {
      const { o, rentalId } = await lateReturned(paid);
      const a = await changeLateFor(await ctxOf(o.orderId, "owner"), rentalId, { amount: thb(150), reason: "A" });
      const b = await changeLateFor(await ctxOf(o.orderId, "staff"), rentalId, { amount: thb(200), reason: "B" });
      if (!a.ok || !b.ok) throw new Error(JSON.stringify([a, b]));
      const [first, second] = await Promise.all([
        sendAs("owner", o.orderId, rentalId, a.request!),
        sendAs("staff", o.orderId, rentalId, b.request!),
      ]);
      expect([first.ok, second.ok].filter(Boolean), JSON.stringify([first, second])).toHaveLength(1);
      expect(first.ok ? second : first).toMatchObject({ ok: false, reason: "try_again" });
      expectLate(o.orderId, rentalId, first.ok ? thb(150) : thb(200));
    });

  it("against a payment: built unpaid, paid meanwhile: refused (difference_needed), nothing written; built again it is a difference", async () => {
    const { o, rentalId } = await lateReturned(false);
    const built = await changeLateFor(await ctxOf(o.orderId, "owner"), rentalId, { amount: thb(150), reason: "" });
    if (!built.ok) throw new Error(JSON.stringify(built));
    await pay(o.orderId, thb(900));
    const n = count(o.orderId);
    expect(await sendAs("owner", o.orderId, rentalId, built.request!)).toMatchObject({
      ok: false,
      reason: "difference_needed",
    });
    expect(count(o.orderId)).toBe(n);
    expectLate(o.orderId, rentalId, thb(300));
    const again = await changeLate(o.orderId, rentalId, thb(150));
    expect(again.answer, JSON.stringify(again)).toMatchObject({ ok: true });
    expectLate(o.orderId, rentalId, thb(150));
    expect(await money(o.orderId)).toMatchObject({ credit: thb(150) });
  });

  it("against a payment at the same moment: whichever lands first, the late charges and late_charged agree and no money is lost", async () => {
    const { o, rentalId } = await lateReturned(false);
    const built = await changeLateFor(await ctxOf(o.orderId, "owner"), rentalId, { amount: thb(150), reason: "" });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const [changed, paid] = await Promise.all([
      sendAs("owner", o.orderId, rentalId, built.request!),
      payment(o.orderId, thb(900)),
    ]);
    if (changed.ok) {
      // The change took the order's row first: ฿750 is owed now, so the
      // ฿900 payment is refused whole (more than is open) and nothing is paid.
      expect(paid, JSON.stringify(paid)).toMatchObject({ ok: false, open: thb(750) });
      expectLate(o.orderId, rentalId, thb(150));
      expect(await money(o.orderId)).toMatchObject({ balance: thb(750), credit: 0 });
    } else {
      // The payment first: the change, built with no money on the late
      // charge, is refused and nothing of it is stored.
      expect(paid, JSON.stringify(paid)).toMatchObject({ ok: true });
      expect(["difference_needed", "try_again"]).toContain(changed.reason);
      expectLate(o.orderId, rentalId, thb(300));
      expect(await money(o.orderId)).toMatchObject({ balance: 0, credit: 0 });
    }
  });

  it("against revert_return at the same moment: a reverted return is left with no late charge", async () => {
    const { o, rentalId } = await lateReturned(false);
    const built = await changeLateFor(await ctxOf(o.orderId, "owner"), rentalId, { amount: thb(150), reason: "" });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const [changed, first] = await Promise.all([
      sendAs("owner", o.orderId, rentalId, built.request!),
      call("revert_return", { p_order_id: o.orderId, p_rental_id: rentalId }, "owner"),
    ]);
    // A revert that read the return before the change landed is told to
    // try again (its late charge is another one now); sent again, it goes.
    let reverted = first;
    if (!reverted.ok) {
      expect(reverted, JSON.stringify(reverted)).toMatchObject({ ok: false, reason: "try_again" });
      expect(changed, JSON.stringify(changed)).toMatchObject({ ok: true });
      reverted = await call("revert_return", { p_order_id: o.orderId, p_rental_id: rentalId }, "owner");
    }
    expect(reverted, JSON.stringify(reverted)).toMatchObject({ ok: true });
    if (!changed.ok) expect(["not_returned", "try_again"]).toContain(changed.reason);
    expect(rental(rentalId).returned_at).toBeNull();
    expect(lateTotal(o.orderId)).toBe(0);
    expect((await money(o.orderId)).balance).toBe(thb(600));
  });

  for (const paid of PAID)
    it(`against edit_return_time (${said(paid)}): each built before the other landed is refused or applied whole, never half`, async () => {
      // The time edited first: the change built on the old time is try_again.
      const one = await lateReturned(paid);
      const change = await changeLateFor(await ctxOf(one.o.orderId, "owner"), one.rentalId, {
        amount: thb(150),
        reason: "",
      });
      if (!change.ok) throw new Error(JSON.stringify(change));
      const moved = await editReturnAt(one.o.orderId, one.rentalId, new Date(one.t.back.getTime() - 10 * MIN), "owner");
      expect(moved.answer, JSON.stringify(moved)).toMatchObject({ ok: true });
      expect(await sendAs("owner", one.o.orderId, one.rentalId, change.request!)).toMatchObject({
        ok: false,
        reason: "try_again",
      });
      expectLate(one.o.orderId, one.rentalId, thb(300));

      // The charge changed first: an edit built on the old charge, to a time that is not late.
      const two = await lateReturned(paid);
      const edit = await editReturnFor(
        await ctxOf(two.o.orderId, "owner"),
        two.rentalId,
        new Date(two.t.end.getTime() - MIN),
        "Corrected",
        null,
      );
      if (!edit.ok) throw new Error(JSON.stringify(edit));
      const changed = await changeLate(two.o.orderId, two.rentalId, thb(150));
      expect(changed.answer, JSON.stringify(changed)).toMatchObject({ ok: true });
      const answer = await call(
        "edit_return_time",
        { p_order_id: two.o.orderId, p_rental_id: two.rentalId, p_request: edit.request },
        "owner",
      );
      if (paid) {
        // Its difference was worked out against ฿300: refused, nothing written.
        expect(answer).toMatchObject({ ok: false, reason: "difference_needed" });
        expectLate(two.o.orderId, two.rentalId, thb(150));
      } else {
        // Unpaid: the changed charge is voided, as any late charge would be.
        expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
        expectLate(two.o.orderId, two.rentalId, 0);
      }
    });

  for (const paid of PAID)
    it(`against edit_return_time at the same moment (${said(paid)}): the late charges and late_charged agree`, async () => {
      const { o, t, rentalId } = await lateReturned(paid);
      const change = await changeLateFor(await ctxOf(o.orderId, "owner"), rentalId, { amount: thb(150), reason: "" });
      const edit = await editReturnFor(
        await ctxOf(o.orderId, "owner"),
        rentalId,
        new Date(t.back.getTime() - 10 * MIN),
        "Corrected",
        null,
      );
      if (!change.ok || !edit.ok) throw new Error(JSON.stringify([change, edit]));
      const [changed, edited] = await Promise.all([
        sendAs("owner", o.orderId, rentalId, change.request!),
        call("edit_return_time", { p_order_id: o.orderId, p_rental_id: rentalId, p_request: edit.request }, "owner"),
      ]);
      expect(changed.ok || edited.ok, JSON.stringify([changed, edited])).toBe(true);
      // The edit keeps ฿300 (the same late day); the change makes it ฿150.
      const total = lateTotal(o.orderId);
      expect([thb(150), thb(300)]).toContain(total);
      expectLate(o.orderId, rentalId, total);
    });
});

describe("N4: a difference whose lines all lack a period is not beside the late charge (store_charges())", () => {
  /** store_charges() called straight, in a transaction that is rolled back. */
  function store(orderId: string, rentalId: string, snapshot: Record<string, unknown>) {
    const charge = {
      kind: "difference",
      priced_at: new Date().toISOString(),
      total: String(-thb(300)),
      tax_total: "0",
      rate_groups: [],
      snapshot: { non_taxable: String(-thb(300)), ...snapshot },
      lines: [{ rental: 0, kind: "credit", amount: String(-thb(300)), note: "Goodwill" }],
    };
    return sql(`
      begin;
      select platform_private.store_charges(
        '${shop.id}', '${orderId}', 'THB', '${JSON.stringify([charge]).replace(/'/g, "''")}'::jsonb,
        array['${rentalId}']::uuid[], 1, true, array['difference']);
      select count(*) from platform.order_charges where order_id = '${orderId}' and kind = 'difference';
      rollback;`);
  }

  it("a goodwill credit of −฿300 with no period, on a rental whose ฿300 late charge is paid: stored as it is, no waiver asked for", async () => {
    const { o, rentalId } = await lateReturned(true);
    const done = store(o.orderId, rentalId, {});
    expect(done.failed, done.failed).toBe("");
    // psql's last line is the ROLLBACK; the count is the one before it.
    const rows = done.out.split("\n").map((l) => l.trim()).filter((l) => l !== "" && l !== "ROLLBACK");
    expect(rows.at(-1)).toBe("1");
  });

  it("the same credit sent with the waiver's keys is refused: it is not the late charge's waiver", async () => {
    const { o, rentalId } = await lateReturned(true);
    const done = store(o.orderId, rentalId, { waived: true, reason: "Goodwill" });
    expect(done.failed).toMatch(/invalid_charge/);
  });

  it("the guard still holds for a real late difference: the app's −฿300 without the keys is waive_reason_needed", async () => {
    const { o, rentalId } = await lateReturned(true);
    const built = await changeLateFor(await ctxOf(o.orderId, "owner"), rentalId, { amount: 0, reason: "Our mistake" });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const difference = built.request!.difference as { snapshot: Record<string, unknown> };
    expect(difference.snapshot).toMatchObject({ waived: true, reason: "Our mistake" });
    const bare = {
      ...built.request,
      difference: {
        ...difference,
        snapshot: Object.fromEntries(
          Object.entries(difference.snapshot).filter(([k]) => k !== "waived" && k !== "reason"),
        ),
      },
    };
    expect(await sendAs("owner", o.orderId, rentalId, bare)).toMatchObject({
      ok: false,
      reason: "waive_reason_needed",
    });
    expectLate(o.orderId, rentalId, thb(300));
  });
});

describe("N5: a waiver through Edit return time when the late charges already net to ฿0 is stored on a charge", () => {
  it("late ฿300 paid, corrected to a time inside a day already paid (−฿300), then to a day late with the waiver 'Our mistake': a ฿0 record beside the late charge keeps the reason", async () => {
    // Due 6 hours into the second day (2 days charged, paid to the end of
    // that day); first returned 30 minutes into the third day.
    const back = Date.now() - MIN;
    const start = back - 2 * DAY - 30 * MIN;
    const end = start + DAY + 6 * HOUR;
    const o = await book([{ product: bike.id, start: new Date(start), end: new Date(end) }]);
    await pickUp(o.orderId);
    const first = await returnAt(o.orderId, o.rentalIds[0], new Date(back), "owner");
    expect(first.answer, JSON.stringify(first)).toMatchObject({ ok: true });
    expect(lateCharge(o.orderId)?.total).toBe(thb(300));
    await pay(o.orderId, thb(600 + 300));
    const late = lateCharge(o.orderId)!;
    // Inside the second day: late, nothing to pay.
    const inside = await editReturnAt(o.orderId, o.rentalIds[0], new Date(start + 2 * DAY - HOUR), "owner");
    if (!inside.built.ok) throw new Error(JSON.stringify(inside.built));
    expect(inside.built.request).toMatchObject({ no_late_charge: true });
    expect(inside.answer, JSON.stringify(inside)).toMatchObject({ ok: true });
    expectLate(o.orderId, o.rentalIds[0], 0);
    const credit = (await money(o.orderId)).credit;
    // A day late again, waived.
    const waived = await editReturnAt(o.orderId, o.rentalIds[0], new Date(back), "owner", { waive: "Our mistake" });
    if (!waived.built.ok) throw new Error(JSON.stringify(waived.built));
    expect(waived.built.request.difference).toBeUndefined();
    expect(waived.answer, JSON.stringify(waived)).toMatchObject({ ok: true });
    const record = live(o.orderId).filter(
      (c) => c.kind === "difference" && Number(c.total) === 0 && c.snapshot.waived === true,
    );
    expect(record).toHaveLength(1);
    expect(record[0].snapshot).toMatchObject({ waived: true, reason: "Our mistake", waiver_of: [late.id] });
    expect(lastEvent(o.orderId, "edit_return_time")).toMatchObject({
      waived: true,
      waive_reason: "Our mistake",
      charge_id: record[0].id,
    });
    // It is no money: the late charges, the credit and the order's view are as they were.
    expectLate(o.orderId, o.rentalIds[0], 0);
    expect((await money(o.orderId)).credit).toBe(credit);
  });
});

// ---------------------------------------------------------------------------
// Fable's review of PR 160 (at 17958ac), blocking: a bike that is not first
// on its order. The database stores a return's difference against the
// return's own rentals (the one named first, then its extras), so the lines
// taken back must be numbered by that group, never by the whole order.

describe("a bike that is not first on its order, with money on its late charge (review of PR 160)", () => {
  /** What one rental's late charges come to: late_charged, else its return's charge when not void. */
  function lateOf(orderId: string, rentalId: string) {
    const r = rental(rentalId);
    if (r.late_charged !== null) return r.late_charged;
    const own = charges(orderId).find((c) => c.id === r.return_charge_id);
    return own && own.status !== "void" ? Number(own.total) : 0;
  }

  /** The rentals the lines of the order's latest difference charge are stored against. */
  function lastDifferenceRentals(orderId: string) {
    return JSON.parse(
      run(
        `select coalesce(json_agg(distinct l.rental_id), '[]')::text from platform.order_lines l
         where l.charge_id = (select c.id from platform.order_charges c
           where c.order_id = '${orderId}' and c.kind = 'difference' order by c.seq desc limit 1);`,
      ),
    ) as string[];
  }

  /**
   * One order, two bikes at ฿300 a day for two days (and a ฿20-a-day helmet
   * on the second when asked), each returned a day late, everything paid.
   */
  async function twoBikes(more: { helmet?: boolean } = {}) {
    const t = lateTimes(30 * MIN);
    const lines: Line[] = [
      { product: bike.id, start: t.start, end: t.end },
      { product: bike.id, start: t.start, end: t.end },
    ];
    if (more.helmet) lines.push({ product: helmet, start: t.start, end: t.end, parent: 1 });
    const o = await book(lines);
    await pickUp(o.orderId);
    for (const id of o.rentalIds.slice(0, 2)) {
      const back = await returnAt(o.orderId, id, t.back, "owner");
      expect(back.answer, JSON.stringify(back)).toMatchObject({ ok: true });
    }
    await pay(o.orderId, (await money(o.orderId)).balance);
    const [first, second] = o.rentalIds;
    expect(lateOf(o.orderId, first)).toBe(thb(300));
    expect(lateOf(o.orderId, second)).toBe(more.helmet ? thb(320) : thb(300));
    return { o, t, first, second };
  }

  it("the second bike's ฿300 changed to ฿150: a difference of −฿150 on that bike, ฿150 credit, the first bike untouched", async () => {
    const { o, first, second } = await twoBikes();
    const { built, answer } = await changeLate(o.orderId, second, thb(150), "Agreed");
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview).toMatchObject({ current: thb(300), amount: thb(150), difference: -thb(150) });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateOf(o.orderId, second)).toBe(thb(150));
    expect(lateOf(o.orderId, first)).toBe(thb(300));
    expect(lastDifferenceRentals(o.orderId)).toEqual([second]);
    expect(await money(o.orderId)).toMatchObject({ credit: thb(150) });
  });

  it("the second bike's return time edited to on time, with money on its late charge: −฿300 on that bike, ฿300 credit", async () => {
    const { o, t, first, second } = await twoBikes();
    const { built, answer } = await editReturnAt(o.orderId, second, new Date(t.end.getTime() - MIN), "owner");
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateOf(o.orderId, second)).toBe(0);
    expect(lateOf(o.orderId, first)).toBe(thb(300));
    expect(lastDifferenceRentals(o.orderId)).toEqual([second]);
    expect(await money(o.orderId)).toMatchObject({ credit: thb(300) });
  });

  it("bike, bike and a helmet on the second bike: its ฿320 changed to ฿160, the lines on the bike and its helmet", async () => {
    const { o, first, second } = await twoBikes({ helmet: true });
    const { built, answer } = await changeLate(o.orderId, second, thb(160));
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview).toMatchObject({ current: thb(320), max: thb(320), amount: thb(160) });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateOf(o.orderId, second)).toBe(thb(160));
    expect(lateOf(o.orderId, first)).toBe(thb(300));
    expect(lastDifferenceRentals(o.orderId).sort()).toEqual([second, o.rentalIds[2]].sort());
    expect(await money(o.orderId)).toMatchObject({ credit: thb(160) });
  });

  it("a second change on the second bike: ฿150, then ฿200 (฿100 credit)", async () => {
    const { o, first, second } = await twoBikes();
    const one = await changeLate(o.orderId, second, thb(150));
    expect(one.answer, JSON.stringify(one)).toMatchObject({ ok: true });
    const two = await changeLate(o.orderId, second, thb(200));
    expect(two.answer, JSON.stringify(two)).toMatchObject({ ok: true });
    expect(lateOf(o.orderId, second)).toBe(thb(200));
    expect(lateOf(o.orderId, first)).toBe(thb(300));
    expect(lastDifferenceRentals(o.orderId)).toEqual([second]);
    expect(await money(o.orderId)).toMatchObject({ credit: thb(100) });
  });

  it("a waiver on the second bike: ฿0 with its reason on the difference, ฿300 credit", async () => {
    const { o, first, second } = await twoBikes();
    const { built, answer } = await changeLate(o.orderId, second, 0, "Our mistake");
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(lateOf(o.orderId, second)).toBe(0);
    expect(lateOf(o.orderId, first)).toBe(thb(300));
    expect(live(o.orderId).filter((c) => c.kind === "difference").at(-1)?.snapshot).toMatchObject({
      waived: true,
      reason: "Our mistake",
    });
    expect(lastDifferenceRentals(o.orderId)).toEqual([second]);
    expect(await money(o.orderId)).toMatchObject({ credit: thb(300) });
  });
});
