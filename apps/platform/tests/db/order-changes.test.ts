/**
 * The order page's priced changes against the database (Phase 3 stage 9,
 * after the Fable review of PR 106): each builder in lib/order-changes.ts
 * makes its request from real rows, the order function stores it, and the
 * stored money is what the builder said, with money on the charges and
 * without. Orders are made as the screens make them (bookAsStaff, as a
 * signed-in staff member). Amounts are THB minor units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  additionFor,
  changeContext,
  earlyReturnFor,
  editReturnFor,
  extensionFor,
  lateChargeFor,
  repriceBooking,
  nowFor,
  returnFor,
  tookReturningDiscountAtBooking,
  swapFor,
  swapUnitsFor,
  type ChangeContext,
  type PriceChoice,
} from "@/lib/order-changes";
import { nowSent } from "@/lib/order-change-rules";
import { readOrderBikes } from "@/lib/bike-list-read";
import { isKnownRefusal, refusalWords } from "@/lib/order-refusals";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { bookAsStaff, planStaffBooking, type StaffDb } from "@/lib/staff-booking";
import { orderViewFrom } from "@/lib/order-view-read";
import { readStoredCharges } from "@/lib/order-data";
import {
  closedGate,
  createTenant,
  deleteTenant,
  holding,
  randomDayAhead,
  seenWaitingForLock,
  sql,
  sqlBackground,
  type TestTenant,
} from "./helpers";
import { between, customer, minutes, name, vehicle, withoutPriceCopy } from "./order-status";

// Each case books, picks up and pays through the API: slow on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

let shop: TestTenant;
let bike: { id: string; units: string[] };
let helmet: string;
const DAY = 86_400_000;
const thb = (baht: number) => baht * 100;

beforeAll(async () => {
  shop = await createTenant("changes", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  bike = await vehicle(shop, 40);
  await price(bike.id, thb(300));
  const made = await shop.members.owner.db.rpc("create_general_product", {
    p_tenant_id: shop.id,
    p_type: "gear",
    p_name: name("Helmet"),
    p_track_units: false,
    p_quantities: [{ location_id: shop.locationId, quantity: 50 }],
  } as never);
  if (made.error) throw new Error(made.error.message);
  helmet = made.data as unknown as string;
  await price(helmet, thb(50));
}, 120_000);
afterAll(async () => deleteTenant(shop));

async function price(productId: string, perDay: number) {
  const { error } = await shop.members.owner.db.rpc("save_product_pricing", {
    p_product_id: productId,
    p_settings: {
      pricing_method: "per_period",
      price_amount: perDay,
      price_period: "day",
    } as never,
  });
  if (error) throw new Error(error.message);
}

/** A fixed start (10:00 in Bangkok) for the cases that ask for later days. */
const OWN_DAY = new Date("2029-03-10T03:00:00.000Z");

/**
 * A vehicle at ฿300 a day which nothing else books, for a case that asks for
 * more time of a unit it holds (issue 225): on the shared `bike`, another of
 * the file's bookings could hold that unit on the later days.
 */
async function freshBike(units = 1) {
  const own = await vehicle(shop, units);
  await price(own.id, thb(300));
  return own.id;
}

async function settings(values: Record<string, unknown>) {
  const { error } = await shop.members.owner.db.rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: values as never,
  });
  if (error) throw new Error(error.message);
}

const staff = () => shop.members.staff.db;

type Line = {
  product: string;
  start: Date;
  end: Date;
  quantity?: number;
  parent?: number;
};

/** An order at the counter, priced and stored as New order does. */
async function book(
  lines: Line[],
  more: { discountBp?: number; customerId?: string | null; couponCode?: string } = {},
) {
  const answer = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId:
      more.customerId === undefined ? await customer(shop) : more.customerId,
    lines: lines.map((l) => ({
      productId: l.product,
      start: l.start,
      end: l.end,
      quantity: l.quantity ?? 1,
      ...(l.parent === undefined ? {} : { parent: l.parent }),
    })),
    ...(more.couponCode ? { couponCode: more.couponCode } : {}),
    ...(more.discountBp
      ? {
          discounts: [
            {
              id: "staff",
              source: "staff" as const,
              lines: "all" as const,
              percentBp: more.discountBp,
            },
          ],
        }
      : {}),
    idempotencyKey: randomUUID(),
  });
  if (!answer.ok) throw new Error(`book: ${JSON.stringify(answer)}`);
  return {
    orderId: answer.booking_id,
    rentalIds: answer.lines.flatMap((l) => l.rental_ids),
  };
}

async function ctxOf(
  orderId: string,
  db: TestTenant["members"]["staff"]["db"] = staff(),
): Promise<ChangeContext> {
  const ctx = await changeContext(db as never, shop.id, orderId);
  if (!("db" in ctx)) throw new Error(`context: ${JSON.stringify(ctx)}`);
  return ctx;
}

async function call(
  fn: string,
  args: Record<string, unknown>,
  db: TestTenant["members"]["staff"]["db"] = staff(),
) {
  const { data, error } = await db.rpc(fn as never, {
    p_tenant_id: shop.id,
    ...args,
  } as never);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as unknown as { ok: boolean; reason?: string } & Record<
    string,
    unknown
  >;
}

async function pay(orderId: string, amount: number) {
  const done = await call("record_payment", {
    p_payment: {
      order_id: orderId,
      amount,
      method: "cash",
      kind: "payment",
      idempotency_key: randomUUID(),
    },
  });
  expect(done, "payment").toMatchObject({ ok: true });
}

/** Picked up, as if at the booked start (a return or a swap is dated after it). */
async function pickUp(orderId: string) {
  const picked = await call("pick_up", { p_order_id: orderId });
  expect(picked, `pick up ${JSON.stringify(picked)}`).toMatchObject({
    ok: true,
  });
  sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${orderId}';`);
}

type ChargeRow = {
  kind: string;
  status: string;
  total: number;
  deposit: number;
};

function charges(orderId: string): ChargeRow[] {
  const out = sql(
    `select coalesce(json_agg(json_build_object('kind', kind, 'status', status, 'total', total, 'deposit', deposit) order by created_at, id), '[]') from platform.order_charges where order_id = '${orderId}';`,
  ).out;
  return JSON.parse(out) as ChargeRow[];
}

const open = (orderId: string) =>
  charges(orderId).filter((c) => c.status === "open");

async function money(orderId: string) {
  const { data, error } = await staff().rpc("order_view", {
    p_tenant_id: shop.id,
    p_order_id: orderId,
  });
  if (error) throw new Error(error.message);
  const v = data as unknown as {
    money: { balance: number; credit: number };
    deposits: { required_total: number };
  };
  return { ...v.money, deposit: v.deposits.required_total };
}

/** A whole day ahead at 10:00 Bangkok, `n` days from now plus a random offset (no clashes between tests). */
function ahead(n: number) {
  const day = new Date(randomDayAhead()).toISOString().slice(0, 10);
  return new Date(Date.parse(`${day}T03:00:00Z`) + n * DAY);
}

async function addProducts(
  orderId: string,
  added: { productId: string; quantity: number; start: Date; end: Date }[],
) {
  const ctx = await ctxOf(orderId);
  const built = await additionFor(ctx, shop.locationId, added);
  if (!built.ok) throw new Error(JSON.stringify(built));
  const answer = await call("add_to_order", {
    p_order_id: orderId,
    p_request: { lines: built.lines, charges: [built.charge] },
  });
  expect(answer, "add_to_order").toMatchObject({ ok: true });
  return built;
}

describe("add products: the deposit is asked once (review R1, Mark 3 Dec 2026)", () => {
  const twoDays = () => {
    const start = ahead(0);
    return { start, end: new Date(start.getTime() + 2 * DAY) };
  };

  it("a fixed amount per order: an addition asks nothing more, gear or a vehicle", async () => {
    await settings({ deposit_mode: "fixed_per_order", deposit_amount: "300000" });
    const when = twoDays();
    const o = await book([{ product: bike.id, ...when }]);
    expect(charges(o.orderId).map((c) => c.deposit)).toEqual([thb(3000)]);
    await addProducts(o.orderId, [{ productId: helmet, quantity: 1, ...when }]);
    await addProducts(o.orderId, [{ productId: bike.id, quantity: 1, ...when }]);
    expect(charges(o.orderId).map((c) => [c.kind, c.deposit])).toEqual([
      ["booking", thb(3000)],
      ["addition", 0],
      ["addition", 0],
    ]);
    expect((await money(o.orderId)).deposit).toBe(thb(3000));
  });

  it("per vehicle: an added vehicle asks its own deposit, gear nothing", async () => {
    await settings({ deposit_mode: "per_product", deposit_amount: "200000" });
    const when = twoDays();
    const o = await book([{ product: bike.id, ...when }]);
    await addProducts(o.orderId, [{ productId: helmet, quantity: 2, ...when }]);
    await addProducts(o.orderId, [{ productId: bike.id, quantity: 1, ...when }]);
    expect(charges(o.orderId).map((c) => [c.kind, c.deposit])).toEqual([
      ["booking", thb(2000)],
      ["addition", 0],
      ["addition", thb(2000)],
    ]);
    expect((await money(o.orderId)).deposit).toBe(thb(4000));
  });

  it("a percentage: the added vehicles' price only, nothing for gear", async () => {
    await settings({ deposit_mode: "percent_of_order", deposit_percent_bp: 1000 });
    const when = twoDays();
    const o = await book([{ product: bike.id, ...when }]);
    expect(charges(o.orderId)[0].deposit).toBe(thb(60));
    await addProducts(o.orderId, [{ productId: helmet, quantity: 1, ...when }]);
    // A vehicle and a helmet: 10% of the vehicle's ฿600 only.
    await addProducts(o.orderId, [
      { productId: bike.id, quantity: 1, ...when },
      { productId: helmet, quantity: 1, ...when },
    ]);
    expect(charges(o.orderId).map((c) => [c.kind, c.deposit])).toEqual([
      ["booking", thb(60)],
      ["addition", 0],
      ["addition", thb(60)],
    ]);
  });

  it("re-pricing an added rental (its dates) asks no deposit again, fixed per order", async () => {
    await settings({ deposit_mode: "fixed_per_order", deposit_amount: "300000" });
    const own = await freshBike(2);
    const when = { start: OWN_DAY, end: new Date(OWN_DAY.getTime() + 2 * DAY) };
    const o = await book([{ product: own, ...when }]);
    await addProducts(o.orderId, [{ productId: own, quantity: 1, ...when }]);
    const ctx = await ctxOf(o.orderId);
    const added = ctx.rentals[1].id;
    const end = new Date(when.end.getTime() + DAY);
    const built = await repriceBooking(ctx, {
      dates: new Map([[added, { start: when.start, end }]]),
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call("change_rental_dates", {
      p_order_id: o.orderId,
      p_request: {
        rentals: [
          { rental_id: added, starts_at: when.start.toISOString(), ends_at: end.toISOString() },
        ],
        replace: built.repriced.replace,
        priced_as: built.repriced.pricedAs,
        charges: built.repriced.charges,
      },
    });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    expect(open(o.orderId).reduce((s, c) => s + c.deposit, 0)).toBe(thb(3000));
    expect((await money(o.orderId)).deposit).toBe(thb(3000));
  });

  it("the addition's own total is stored, beside a booking already paid", async () => {
    await settings({ deposit_mode: "none" });
    const when = twoDays();
    const o = await book([{ product: bike.id, ...when }]);
    await pay(o.orderId, thb(600));
    const built = await addProducts(o.orderId, [
      { productId: helmet, quantity: 2, ...when },
    ]);
    // Two helmets for two days at ฿50.
    expect(built.total).toBe(thb(200));
    expect(open(o.orderId).map((c) => [c.kind, c.total])).toEqual([
      ["booking", thb(600)],
      ["addition", thb(200)],
    ]);
    expect((await money(o.orderId)).balance).toBe(thb(200));
  });
});

describe("the late charge of a return", () => {
  async function lateRental(paid: boolean) {
    await settings({ deposit_mode: "none" });
    const o = await book([
      { product: bike.id, ...between(-2 * 24 * 60 - 180, -180) },
    ]);
    await pickUp(o.orderId);
    if (paid) await pay(o.orderId, thb(600));
    return o;
  }

  for (const paid of [false, true])
    it(`three hours late is late (${paid ? "booking paid" : "unpaid"}): the charge priced is the charge stored`, async () => {
      const o = await lateRental(paid);
      const at = minutes(-1);
      const built = await lateChargeFor(await ctxOf(o.orderId), o.rentalIds[0], at);
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.preview.late).toBe(true);
      expect(built.preview.amount).toBeGreaterThan(0);
      const answer = await call("return_rental", {
        p_order_id: o.orderId,
        p_rental_id: o.rentalIds[0],
        p_request: { returned_at: at.toISOString(), late_charge: built.charge },
      });
      expect(answer).toMatchObject({ ok: true });
      const late = open(o.orderId).find((c) => c.kind === "late_return");
      expect(late?.total).toBe(built.preview.amount);
      expect((await money(o.orderId)).balance).toBe(
        (paid ? 0 : thb(600)) + built.preview.amount!,
      );
    });

  it("at the booked end is not late (no grace, the default since charge rules CR2), and no charge is built", async () => {
    const { start, end } = between(-2 * 24 * 60 - 30, -30);
    const o = await book([{ product: bike.id, start, end }]);
    await pickUp(o.orderId);
    const built = await lateChargeFor(await ctxOf(o.orderId), o.rentalIds[0], end);
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview.late).toBe(false);
    expect(built.charge).toBeNull();
  });
});

describe("extend", () => {
  for (const paid of [false, true])
    it(`keeps the last period's discount (${paid ? "booking paid" : "unpaid"})`, async () => {
      await settings({ deposit_mode: "none" });
      const own = await freshBike();
      const start = OWN_DAY;
      const end = new Date(start.getTime() + 2 * DAY);
      // 20% off the booking: ฿600 → ฿480.
      const o = await book([{ product: own, start, end }], { discountBp: 2000 });
      expect(charges(o.orderId)[0].total).toBe(thb(480));
      if (paid) await pay(o.orderId, thb(480));
      const newEnd = new Date(end.getTime() + DAY);
      const built = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], newEnd);
      if (!built.ok) throw new Error(JSON.stringify(built));
      // One more day at ฿300, 20% off kept: ฿240.
      expect(built.preview.total).toBe(thb(240));
      const answer = await call("extend_rental", {
        p_order_id: o.orderId,
        p_rental_id: o.rentalIds[0],
        p_request: built.request,
      });
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(open(o.orderId).map((c) => [c.kind, c.total])).toEqual([
        ["booking", thb(480)],
        ["extension", thb(240)],
      ]);
      expect((await money(o.orderId)).balance).toBe(paid ? thb(240) : thb(720));
    });
});

describe("return early", () => {
  for (const paid of [false, true])
    it(`credits the unused part once (${paid ? "booking paid" : "unpaid"})`, async () => {
      await settings({ deposit_mode: "none" });
      // Three days from an hour ago (฿900); back now: one day used.
      const start = minutes(-60);
      const o = await book([
        { product: bike.id, start, end: new Date(start.getTime() + 3 * DAY) },
      ]);
      await pickUp(o.orderId);
      if (paid) await pay(o.orderId, thb(900));
      const at = minutes(-1);
      const built = await earlyReturnFor(await ctxOf(o.orderId), o.rentalIds[0], at, "credit");
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.preview.credit).toBe(thb(600));
      const answer = await call("return_early", {
        p_order_id: o.orderId,
        p_rental_id: o.rentalIds[0],
        p_request: built.request,
      });
      expect(answer).toMatchObject({ ok: true });
      const credit = charges(o.orderId).find((c) => c.kind === "early_return");
      expect(credit?.total).toBe(-thb(600));
      expect((await money(o.orderId)).balance).toBe(paid ? -thb(600) : thb(300));
    });

  // Fable's review of PR 136: a price back where it was (A→B→A). Two days
  // (฿600) paid, a third day added (a ฿300 difference) and paid, then taken
  // off again (a −฿300 difference): the three period lines of the two-day
  // period are the booking's, the first difference's credit taking it back,
  // and the second difference's new line. That newest line is billed: a
  // credit on an EARLIER charge (the first difference's −฿600) does not take
  // it back. Before, every line counted as taken back and Return early
  // credited ฿0.
  it("after the price came back (2 days, 3 days, 2 days again, each paid): Return early credits the unused day (฿300), not ฿0", async () => {
    await settings({ deposit_mode: "none" });
    const start = minutes(-60);
    const twoDays = new Date(start.getTime() + 2 * DAY);
    const threeDays = new Date(start.getTime() + 3 * DAY);
    const o = await book([{ product: await freshBike(), start, end: twoDays }]);
    await pay(o.orderId, thb(600));
    const moveEnd = async (end: Date) => {
      const built = await repriceBooking(await ctxOf(o.orderId), {
        dates: new Map([[o.rentalIds[0], { start, end }]]),
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      const answer = await call("change_rental_dates", {
        p_order_id: o.orderId,
        p_request: {
          rentals: [{ rental_id: o.rentalIds[0], starts_at: start.toISOString(), ends_at: end.toISOString() }],
          replace: built.repriced.replace,
          priced_as: built.repriced.pricedAs,
          charges: built.repriced.charges,
        },
      });
      expect(answer, `change_rental_dates ${JSON.stringify(answer)}`).toMatchObject({ ok: true });
    };
    await moveEnd(threeDays);
    await pay(o.orderId, thb(300));
    await moveEnd(twoDays);
    expect(open(o.orderId).map((c) => [c.kind, c.total])).toEqual([
      ["booking", thb(600)],
      ["difference", thb(300)],
      ["difference", -thb(300)],
    ]);
    await pickUp(o.orderId);

    const built = await earlyReturnFor(await ctxOf(o.orderId), o.rentalIds[0], minutes(-1), "credit");
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview.credit).toBe(thb(300));
    const answer = await call("return_early", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: built.request,
    });
    expect(answer, `return_early ${JSON.stringify(answer)}`).toMatchObject({ ok: true });
    expect(charges(o.orderId).find((c) => c.kind === "early_return")?.total).toBe(-thb(300));
    // ฿900 paid for one day used (฿300): ฿600 to give back.
    expect((await money(o.orderId)).balance).toBe(-thb(600));
  });
});

describe("edit the return time", () => {
  async function returnedLate(paidLate: boolean) {
    await settings({ deposit_mode: "none" });
    const o = await book([
      { product: bike.id, ...between(-2 * 24 * 60 - 300, -300) },
    ]);
    await pickUp(o.orderId);
    const at = minutes(-1);
    const built = await lateChargeFor(await ctxOf(o.orderId), o.rentalIds[0], at);
    if (!built.ok || !built.charge) throw new Error(JSON.stringify(built));
    const back = await call("return_rental", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: { returned_at: at.toISOString(), late_charge: built.charge },
    });
    expect(back).toMatchObject({ ok: true });
    if (paidLate) await pay(o.orderId, thb(600) + built.preview.amount!);
    return o;
  }

  it("without money on the late charge: voided and nothing late in its place", async () => {
    const o = await returnedLate(false);
    // A minute before the booked end: on time with no grace (charge rules CR2).
    const onTime = minutes(-300 - 1);
    const built = await editReturnFor(await ctxOf(o.orderId), o.rentalIds[0], onTime, "Came back on time", null);
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview.late).toBe(false);
    const answer = await call("edit_return_time", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: built.request,
    });
    expect(answer).toMatchObject({ ok: true });
    expect(open(o.orderId).map((c) => c.kind)).toEqual(["booking"]);
  });

  it("with money on the late charge: kept, a credit beside it", async () => {
    const o = await returnedLate(true);
    const lateBefore = open(o.orderId).find((c) => c.kind === "late_return")!;
    const built = await editReturnFor(
      await ctxOf(o.orderId),
      o.rentalIds[0],
      minutes(-300 - 1),
      "Came back on time",
      null,
    );
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call("edit_return_time", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: built.request,
    });
    expect(answer).toMatchObject({ ok: true });
    const kinds = open(o.orderId).map((c) => [c.kind, c.total]);
    expect(kinds).toContainEqual(["late_return", lateBefore.total]);
    expect(kinds).toContainEqual(["difference", -lateBefore.total]);
    expect((await money(o.orderId)).balance).toBe(-lateBefore.total);
  });
});

describe("swap", () => {
  for (const paid of [false, true])
    // Mark, 4 Dec 2026, decision 3: a bike of the same price only changes
    // the vehicle; no swap charge at all, every charge as it was.
    it(`to another bike of the same kind costs nothing more: no charge at all (${paid ? "booking paid" : "unpaid"})`, async () => {
      await settings({ deposit_mode: "none" });
      // Two bikes of their own, as returnedOnce() books (issue 114): in a
      // full run of the suite, a bike of the file's shared 40-unit `bike`
      // that the swap options judged free at one moment was answered
      // `unit_taken` by the swap, which needs it for the rest of the rental.
      // With a vehicle no other case books, the other bike is free for all
      // of it, whatever earlier cases left on `bike`.
      const own = await vehicle(shop, 2);
      await price(own.id, thb(300));
      const start = minutes(-60);
      const o = await book([
        { product: own.id, start, end: new Date(start.getTime() + 3 * DAY) },
      ]);
      await pickUp(o.orderId);
      if (paid) await pay(o.orderId, thb(900));
      const ctx = await ctxOf(o.orderId);
      // The bike the swap dialog offers (free, active, same place): the
      // vehicle's other one.
      const offered = await swapUnitsFor(ctx, o.rentalIds[0], minutes(-1));
      const mine = offered.filter((u) => u.productId === own.id);
      expect(mine.map((u) => u.unitId)).toHaveLength(1);
      const other = mine[0].unitId;
      const built = await swapFor(ctx, o.rentalIds[0], minutes(-1), {
        unitId: other,
        option: "remainder",
        leftover: "credit",
        repair: false,
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.request).toMatchObject({ same_price: true });
      const before = charges(o.orderId);
      const answer = await call("swap_rental_unit", {
        p_order_id: o.orderId,
        p_rental_id: o.rentalIds[0],
        p_request: built.request,
      });
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(charges(o.orderId)).toEqual(before);
      expect((await money(o.orderId)).balance).toBe(paid ? 0 : thb(900));
    });
});

/** The swap options the shop offers (Settings › Orders, stage 8's writer). */
async function swapOptions(options: string[]) {
  const { data, error } = await shop.members.owner.db.rpc("save_order_settings", {
    p_tenant_id: shop.id,
    p_settings: { swap_options: options, swap_default: "remainder" } as never,
  });
  if (error || !(data as { ok?: boolean } | null)?.ok)
    throw new Error(error?.message ?? JSON.stringify(data));
}

describe("a manual swap price without staff_can_change_price (PR 107's refusal, in words here)", () => {
  it("is refused price_change_not_allowed, which the order page says in English and Thai", async () => {
    await settings({ deposit_mode: "none" });
    await swapOptions(["remainder", "manual"]);
    sql(`update platform.tenants set staff_can_change_price = false where id = '${shop.id}';`);
    try {
      const start = minutes(-60);
      const o = await book([{ product: bike.id, start, end: new Date(start.getTime() + 3 * DAY) }]);
      await pickUp(o.orderId);
      // A dearer bike: a swap to the same price writes no charge (decision 3).
      const dearer = await vehicle(shop, 1);
      await price(dearer.id, thb(500));
      const ctx = await ctxOf(o.orderId);
      const at = nowSent();
      const offered = await swapUnitsFor(ctx, o.rentalIds[0], at);
      const built = await swapFor(ctx, o.rentalIds[0], at, {
        unitId: offered.find((u) => u.productId === dearer.id)!.unitId,
        option: "manual",
        manualExtra: thb(100),
        manualReason: "Agreed at the counter",
        leftover: "credit",
        repair: false,
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      const answer = await call("swap_rental_unit", {
        p_order_id: o.orderId,
        p_rental_id: o.rentalIds[0],
        p_request: built.request,
      });
      expect(answer).toEqual({ ok: false, reason: "price_change_not_allowed" });
      expect(isKnownRefusal(answer.reason!)).toBe(true);
      const words = refusalWords(answer as { ok: false; reason: string }, {
        time: (iso) => iso,
        money: (m) => String(m),
      });
      expect(words.key).toBe("price_change_not_allowed");
      expect(en.OrderActions.refusal.price_change_not_allowed).toMatch(/permission to change prices/);
      expect(th.OrderActions.refusal.price_change_not_allowed).toMatch(/สิทธิ์เปลี่ยนราคา/);
      expect(charges(o.orderId).some((c) => c.kind === "swap")).toBe(false);
    } finally {
      sql(`update platform.tenants set staff_can_change_price = true where id = '${shop.id}';`);
      await swapOptions(["remainder"]);
    }
  });
});

describe("re-pricing a booking (change dates)", () => {
  async function longer(paid: boolean) {
    await settings({ deposit_mode: "none" });
    const own = await freshBike();
    const start = OWN_DAY;
    const end = new Date(start.getTime() + 2 * DAY);
    const o = await book([{ product: own, start, end }]);
    if (paid) await pay(o.orderId, thb(600));
    const ctx = await ctxOf(o.orderId);
    const newEnd = new Date(end.getTime() + DAY);
    const built = await repriceBooking(ctx, {
      dates: new Map([[o.rentalIds[0], { start, end: newEnd }]]),
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call("change_rental_dates", {
      p_order_id: o.orderId,
      p_request: {
        rentals: [
          { rental_id: o.rentalIds[0], starts_at: start.toISOString(), ends_at: newEnd.toISOString() },
        ],
        replace: built.repriced.replace,
        priced_as: built.repriced.pricedAs,
        charges: built.repriced.charges,
      },
    });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    return o;
  }

  it("unpaid: the charge is voided and issued again at the new price", async () => {
    const o = await longer(false);
    expect(open(o.orderId).map((c) => [c.kind, c.total])).toEqual([
      ["booking", thb(900)],
    ]);
  });

  it("paid: the charge with money stays, the difference beside it, to the satang", async () => {
    const o = await longer(true);
    expect(open(o.orderId).map((c) => [c.kind, c.total])).toEqual([
      ["booking", thb(600)],
      ["difference", thb(300)],
    ]);
    expect((await money(o.orderId)).balance).toBe(thb(300));
  });
});

/**
 * Stage 12 (Mark, 5 Dec 2026): a booking's returning-customer discount
 * comes from the customer's real orders when it is made, and a re-price
 * keeps it as the stored booking charge had it: never added afterwards,
 * never taken away.
 */
describe("the returning-customer discount on a re-price (stage 12)", () => {
  // The vehicles made here, put into maintenance once these cases are done.
  // Kept from before issue 134, when swapUnitsFor() sent every active unit
  // of the place in one address and this file's later swap cases would
  // otherwise have pushed it past the API's limit ("URI too long"). The
  // swap list now reads by the place on the server, page by page
  // (large-location.test.ts); this still keeps the later swap lists short.
  const madeHere: string[] = [];
  afterAll(() => {
    if (madeHere.length === 0) return;
    expect(
      sql(
        `update platform.units set status = 'maintenance' where tenant_id = '${shop.id}' and product_id in (${madeHere.map((id) => `'${id}'`).join(", ")});`,
      ).failed,
    ).toBe("");
  });
  const returning = {
    deposit_mode: "none",
    returning_enabled: true,
    returning_percent_bp: 1000,
    returning_rentals_needed: 1,
  };

  /**
   * A rental of `who`'s picked up and returned on an order of its own, on a
   * one-bike vehicle of its own: its block stays up to the return, and the
   * shared `bike` is booked around now by later cases of this file.
   */
  async function returnedOnce(who: string) {
    const own = await vehicle(shop, 1);
    madeHere.push(own.id);
    await price(own.id, thb(300));
    const past = await book(
      [{ product: own.id, start: minutes(-24 * 60), end: minutes(120) }],
      { customerId: who },
    );
    await pickUp(past.orderId);
    expect(
      await call("return_rental", {
        p_order_id: past.orderId,
        p_rental_id: past.rentalIds[0],
        p_request: {},
      }),
    ).toMatchObject({ ok: true });
    return past;
  }

  /** The returning-customer discount each built charge's snapshot took. */
  const returningTaken = (built: { charges: unknown[] }) =>
    built.charges.flatMap((c) =>
      (
        (c as { snapshot?: { discounts?: { source: string; total: string }[] } })
          .snapshot?.discounts ?? []
      )
        .filter((d) => d.source === "returning_customer")
        .map((d) => Number(d.total)),
    );

  /** Moved a day later, the same length: the builder's answer. */
  async function movedADay(orderId: string, rentalId: string, start: Date) {
    const later = new Date(start.getTime() + DAY);
    const built = await repriceBooking(await ctxOf(orderId), {
      dates: new Map([
        [rentalId, { start: later, end: new Date(later.getTime() + 2 * DAY) }],
      ]),
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    return built.repriced;
  }

  it("booked by a returning customer: the booking takes the discount from their real orders, and a re-price keeps it", async () => {
    await settings(returning);
    try {
      const who = await customer(shop);
      await returnedOnce(who);
      const own = await ownBike();
      const start = OWN_DAY;
      const o = await book(
        [{ product: own, start, end: new Date(start.getTime() + 2 * DAY) }],
        { customerId: who },
      );
      // Two days at ฿300, 10% off.
      expect(charges(o.orderId)[0].total).toBe(thb(540));
      const repriced = await movedADay(o.orderId, o.rentalIds[0], start);
      expect(repriced.total).toBe(thb(540));
      expect(returningTaken(repriced)).toEqual([thb(60)]);
    } finally {
      await settings({ returning_enabled: false });
    }
  });

  it("booked with no discount; the customer returns another rental before the re-price: none appears", async () => {
    await settings(returning);
    try {
      const who = await customer(shop);
      const own = await ownBike();
      const start = OWN_DAY;
      const o = await book(
        [{ product: own, start, end: new Date(start.getTime() + 2 * DAY) }],
        { customerId: who },
      );
      expect(charges(o.orderId)[0].total).toBe(thb(600));
      await returnedOnce(who);
      const ctx = await ctxOf(o.orderId);
      expect(ctx.read.customer?.completed_rentals).toBe(1);
      const repriced = await movedADay(o.orderId, o.rentalIds[0], start);
      expect(repriced.total).toBe(thb(600));
      expect(returningTaken(repriced)).toEqual([]);
    } finally {
      await settings({ returning_enabled: false });
    }
  });

  it("booked with no discount; this order's own rental is returned, then the order is re-priced: none appears", async () => {
    await settings(returning);
    try {
      const who = await customer(shop);
      const own = await freshBike(2);
      const start = OWN_DAY;
      // One booking charge for two rentals: one now, handed over and
      // returned; one later, the one moved.
      const o = await book(
        [
          { product: own, start: minutes(-24 * 60), end: minutes(120) },
          { product: own, start, end: new Date(start.getTime() + 2 * DAY) },
        ],
        { customerId: who },
      );
      const stored = open(o.orderId);
      expect(stored.map((c) => c.kind)).toEqual(["booking"]);
      expect(
        await call("pick_up", {
          p_order_id: o.orderId,
          p_request: { rental_ids: [o.rentalIds[0]] },
        }),
      ).toMatchObject({ ok: true });
      sql(`update platform.rentals set picked_up_at = starts_at where id = '${o.rentalIds[0]}';`);
      expect(
        await call("return_rental", {
          p_order_id: o.orderId,
          p_rental_id: o.rentalIds[0],
          p_request: {},
        }),
      ).toMatchObject({ ok: true });
      // The order itself now counts as a completed rental.
      const ctx = await ctxOf(o.orderId);
      expect(ctx.read.customer?.completed_rentals).toBe(1);
      const repriced = await movedADay(o.orderId, o.rentalIds[1], start);
      expect(returningTaken(repriced)).toEqual([]);
      // The same lengths at the same prices: what was stored.
      expect(repriced.total).toBe(stored[0].total);
    } finally {
      await settings({ returning_enabled: false });
    }
  });

  // ------------------------------------- review of PR 116: Mark's rule (5 Dec 2026)
  //
  // The bigger discount wins at booking, and that result is fixed for the
  // life of the order. Additions get the returning-customer discount only
  // if the booking itself took it; a re-price never adds or removes it,
  // including when a coupon is removed afterwards.

  const twoDaysFrom = (start: Date) => ({ start, end: new Date(start.getTime() + 2 * DAY) });
  /** A vehicle of its own at ฿100 a day: two days are the ฿200 addition. */
  async function small() {
    const own = await vehicle(shop, 2);
    madeHere.push(own.id);
    await price(own.id, thb(100));
    return own.id;
  }
  /** A ฿100 coupon for staff bookings, not combined with the returning discount. */
  async function hundredOff() {
    const code = `HUNDRED${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
    const saved = await shop.members.owner.db.rpc("save_coupon", {
      p_tenant_id: shop.id,
      p_coupon: {
        code,
        kind: "fixed",
        amount: String(thb(100)),
        channels: ["staff"],
        with_returning_discount: false,
      },
    } as never);
    if (saved.error) throw new Error(saved.error.message);
    return code;
  }
  /** A held booking at the counter, as New order holds one. */
  async function hold(who: string, lines: Line[], couponCode?: string) {
    const held = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
      channel: "walk_in",
      locationId: shop.locationId,
      customerId: who,
      hold: true,
      ...(couponCode ? { couponCode } : {}),
      lines: lines.map((l) => ({ productId: l.product, quantity: 1, start: l.start, end: l.end })),
      idempotencyKey: randomUUID(),
    });
    if (!held.ok) throw new Error(`hold: ${JSON.stringify(held)}`);
    return held.booking_id;
  }
  /** Products added to a held order: save_order() with additionFor()'s lines and charge. */
  async function addToHeld(
    orderId: string,
    added: { productId: string; quantity: number; start: Date; end: Date }[],
  ) {
    const built = await additionFor(await ctxOf(orderId), shop.locationId, added);
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call("save_order", {
      p_order_id: orderId,
      p_request: { lines: built.lines, charges: [built.charge] },
    });
    expect(answer, "save_order").toMatchObject({ ok: true });
    return built;
  }
  /** The coupon taken off the held order, re-priced as staff do it. */
  async function removeCoupon(orderId: string) {
    const built = await repriceBooking(await ctxOf(orderId), { couponCode: "" });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call("swap_order_coupon", {
      p_order_id: orderId,
      p_request: {
        coupon: built.repriced.coupon ?? null,
        replace: built.repriced.replace,
        priced_as: built.repriced.pricedAs,
        charges: built.repriced.charges,
      },
    });
    expect(answer, "swap_order_coupon").toMatchObject({ ok: true });
    return built.repriced;
  }
  const orderTotal = (orderId: string) => open(orderId).reduce((sum, c) => sum + c.total, 0);
  const coupons = { ...returning, coupons_enabled: true };

  it("case 1: a returning customer books ฿600 with a ฿100 coupon: the coupon wins (฿500), and a ฿200 addition is charged in full (฿700)", async () => {
    await settings(coupons);
    try {
      const [code, extra, who] = await Promise.all([hundredOff(), small(), customer(shop)]);
      await returnedOnce(who);
      const when = twoDaysFrom(ahead(0));
      const orderId = await hold(who, [{ product: bike.id, ...when }], code);
      expect(orderTotal(orderId)).toBe(thb(500));
      const added = await addToHeld(orderId, [{ productId: extra, quantity: 1, ...when }]);
      expect(added.total).toBe(thb(200));
      expect(returningTaken({ charges: [added.charge] })).toEqual([]);
      expect(orderTotal(orderId)).toBe(thb(700));
    } finally {
      await settings({ returning_enabled: false, coupons_enabled: false });
    }
  });

  it("case 2: the same order, the coupon removed and re-priced: ฿800, with no returning discount", async () => {
    await settings(coupons);
    try {
      const [code, extra, who] = await Promise.all([hundredOff(), small(), customer(shop)]);
      await returnedOnce(who);
      const when = twoDaysFrom(ahead(0));
      const orderId = await hold(who, [{ product: bike.id, ...when }], code);
      await addToHeld(orderId, [{ productId: extra, quantity: 1, ...when }]);
      expect(orderTotal(orderId)).toBe(thb(700));
      const repriced = await removeCoupon(orderId);
      expect(returningTaken(repriced)).toEqual([]);
      expect(orderTotal(orderId)).toBe(thb(800));
    } finally {
      await settings({ returning_enabled: false, coupons_enabled: false });
    }
  });

  it("case 3: a returning customer books ฿600 with no coupon (−฿60); a ฿200 addition gets 10% off (฿180); a later re-price keeps both", async () => {
    await settings(returning);
    try {
      const [extra, who] = await Promise.all([small(), customer(shop)]);
      await returnedOnce(who);
      const own = await ownBike();
      const when = twoDaysFrom(OWN_DAY);
      const o = await book([{ product: own, ...when }], { customerId: who });
      expect(charges(o.orderId)[0].total).toBe(thb(540));
      const added = await addProducts(o.orderId, [{ productId: extra, quantity: 1, ...when }]);
      expect(added.total).toBe(thb(180));
      expect(returningTaken({ charges: [added.charge] })).toEqual([thb(20)]);
      // Each re-priced a day later, the same length: the same prices.
      const booked = await movedADay(o.orderId, o.rentalIds[0], when.start);
      expect(booked.total).toBe(thb(540));
      expect(returningTaken(booked)).toEqual([thb(60)]);
      const addedRental = (await ctxOf(o.orderId)).rentals.find((r) => !o.rentalIds.includes(r.id))!;
      const again = await movedADay(o.orderId, addedRental.id, when.start);
      expect(again.total).toBe(thb(180));
      expect(returningTaken(again)).toEqual([thb(20)]);
    } finally {
      await settings({ returning_enabled: false });
    }
  });

  it("case 4: a new customer: no returning discount on the booking or on additions, before or after a re-price", async () => {
    await settings(returning);
    try {
      const [extra, who] = await Promise.all([small(), customer(shop)]);
      const own = await ownBike();
      const when = twoDaysFrom(OWN_DAY);
      const o = await book([{ product: own, ...when }], { customerId: who });
      expect(charges(o.orderId)[0].total).toBe(thb(600));
      const added = await addProducts(o.orderId, [{ productId: extra, quantity: 1, ...when }]);
      expect(added.total).toBe(thb(200));
      // Returning by now: neither the booking nor the addition changes.
      await returnedOnce(who);
      const booked = await movedADay(o.orderId, o.rentalIds[0], when.start);
      expect(booked.total).toBe(thb(600));
      expect(returningTaken(booked)).toEqual([]);
      const addedRental = (await ctxOf(o.orderId)).rentals.find((r) => !o.rentalIds.includes(r.id))!;
      const again = await movedADay(o.orderId, addedRental.id, when.start);
      expect(again.total).toBe(thb(200));
      expect(returningTaken(again)).toEqual([]);
      const later = await addProducts(o.orderId, [{ productId: extra, quantity: 1, ...when }]);
      expect(later.total).toBe(thb(200));
    } finally {
      await settings({ returning_enabled: false });
    }
  });

  // Case 5 (Mark, 5 Dec 2026, option A): a booking that took the returning
  // discount keeps it; a coupon that can't be combined with it is refused
  // afterwards, with nothing written.

  /** A coupon's id, by its code. */
  const couponId = (code: string) =>
    sql(`select id from platform.coupons where tenant_id = '${shop.id}' and code = '${code}';`).out.trim();
  /** What swap_order_coupon() could have written: the order's coupon, its uses, its charges (voided ones too). */
  const couponState = (orderId: string) => ({
    coupon: sql(`select coalesce(coupon_id::text, '') from platform.orders where id = '${orderId}';`).out.trim(),
    uses: Number(
      sql(`select count(*) from platform.coupon_redemptions where booking_id = '${orderId}';`).out,
    ),
    charges: charges(orderId),
  });

  it("case 5: a returning customer books ฿600 with no coupon (−฿60, ฿540); a ฿100 coupon added afterwards is refused, nothing is written, and a re-price still gives −฿60", async () => {
    await settings(coupons);
    try {
      const [code, who] = await Promise.all([hundredOff(), customer(shop)]);
      await returnedOnce(who);
      const orderId = await hold(who, [{ product: bike.id, ...twoDaysFrom(ahead(0)) }]);
      expect(orderTotal(orderId)).toBe(thb(540));
      const before = couponState(orderId);

      // Staff: the order page's re-price names the refusal before any call.
      const built = await repriceBooking(await ctxOf(orderId), { couponCode: code });
      expect(built).toEqual({ ok: false, reason: "coupon_not_combinable_with_returning" });
      expect(isKnownRefusal("coupon_not_combinable_with_returning")).toBe(true);
      expect(
        refusalWords(
          { ok: false, reason: "coupon_not_combinable_with_returning" },
          { time: (iso) => iso, money: (m) => String(m) },
        ).key,
      ).toBe("coupon_not_combinable_with_returning");
      const words = (m: { OrderActions: { refusal: object } }) =>
        (m.OrderActions.refusal as Record<string, string | undefined>).coupon_not_combinable_with_returning;
      expect(words(en)).toMatch(/returning-customer discount/);
      expect(words(th)).toMatch(/ส่วนลดลูกค้าเก่า/);

      // The database on its own: the coupon sent with a valid re-price.
      const kept = await repriceBooking(await ctxOf(orderId), { couponCode: "" });
      if (!kept.ok) throw new Error(JSON.stringify(kept));
      const answer = await call("swap_order_coupon", {
        p_order_id: orderId,
        p_request: {
          coupon: { coupon_id: couponId(code), amount: String(thb(100)) },
          replace: kept.repriced.replace,
          priced_as: kept.repriced.pricedAs,
          charges: kept.repriced.charges,
        },
      });
      expect(answer).toEqual({ ok: false, reason: "coupon_not_combinable_with_returning" });
      expect(couponState(orderId)).toEqual(before);
      expect(orderTotal(orderId)).toBe(thb(540));

      // A later re-price still gives the returning discount.
      const repriced = await removeCoupon(orderId);
      expect(returningTaken(repriced)).toEqual([thb(60)]);
      expect(orderTotal(orderId)).toBe(thb(540));
    } finally {
      await settings({ returning_enabled: false, coupons_enabled: false });
    }
  });

  // Drafts (Mark, 5 Dec 2026): a draft is not a booking yet, so case 5's
  // refusal doesn't apply to it. When a draft with a coupon becomes a
  // booking for a returning customer, the bigger discount wins at that
  // point and the booking charge's returning_discount_at_booking matches.
  // A confirmation of today's behaviour: no draft code was changed. "That
  // point" is when the draft is saved: Reserve keeps the saved decision.

  /** A fixed coupon for staff bookings, not combined with the returning discount. */
  async function fixedOff(amount: number) {
    const code = `OFF${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
    const saved = await shop.members.owner.db.rpc("save_coupon", {
      p_tenant_id: shop.id,
      p_coupon: {
        code,
        kind: "fixed",
        amount: String(amount),
        channels: ["staff"],
        with_returning_discount: false,
      },
    } as never);
    if (saved.error) throw new Error(saved.error.message);
    return code;
  }
  /** A draft saved at the counter with a coupon, as New order saves one. */
  async function draftWith(who: string, line: Line, couponCode?: string) {
    const saved = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
      channel: "walk_in",
      locationId: shop.locationId,
      customerId: who,
      draft: true,
      ...(couponCode ? { couponCode } : {}),
      lines: [{ productId: line.product, quantity: 1, start: line.start, end: line.end }],
      idempotencyKey: randomUUID(),
    });
    if (!saved.ok) throw new Error(`draft: ${JSON.stringify(saved)}`);
    return saved.booking_id;
  }
  /**
   * The draft reserved with no new price, as release's app reserves it
   * (reserve_order() with no request). The order page now prices the
   * draft again first (issue 119, tests/db/reserve-discounts.test.ts).
   */
  async function reserveDraftOf(orderId: string) {
    const reserved = await call("reserve_order", { p_order_id: orderId });
    expect(reserved, `reserve_order ${JSON.stringify(reserved)}`).toMatchObject({
      ok: true,
    });
  }
  /** returning_discount_at_booking on the open booking charge(s). */
  const flagOf = (orderId: string) =>
    JSON.parse(
      sql(
        `select coalesce(json_agg(snapshot -> 'returning_discount_at_booking'), '[]') from platform.order_charges where order_id = '${orderId}' and kind = 'booking' and status = 'open';`,
      ).out,
    ) as unknown[];

  it("a draft with a ฿100 coupon for a returning customer, then reserved: the coupon wins (฿500) and the booking records it did not take the returning discount", async () => {
    await settings(coupons);
    try {
      const [code, who] = await Promise.all([fixedOff(thb(100)), customer(shop)]);
      await returnedOnce(who);
      const orderId = await draftWith(who, { product: bike.id, ...twoDaysFrom(ahead(0)) }, code);
      await reserveDraftOf(orderId);
      expect(orderTotal(orderId)).toBe(thb(500));
      expect(flagOf(orderId)).toEqual([false]);
    } finally {
      await settings({ returning_enabled: false, coupons_enabled: false });
    }
  });

  it("a draft with a ฿50 coupon for a returning customer, then reserved: the returning discount wins (−฿60, ฿540) and the booking records it", async () => {
    await settings(coupons);
    try {
      const [code, who] = await Promise.all([fixedOff(thb(50)), customer(shop)]);
      await returnedOnce(who);
      const orderId = await draftWith(who, { product: bike.id, ...twoDaysFrom(ahead(0)) }, code);
      await reserveDraftOf(orderId);
      expect(orderTotal(orderId)).toBe(thb(540));
      expect(flagOf(orderId)).toEqual([true]);
    } finally {
      await settings({ returning_enabled: false, coupons_enabled: false });
    }
  });

  // Release's app against this database (issue 119, Mark 17 Dec 2026,
  // Q6): reserve_order() with no new key keeps the draft's saved decision,
  // as before. The order page now prices the draft again at Reserve and
  // Hold, and this draft is reserved at ฿540 with the coupon off there
  // (tests/db/reserve-discounts.test.ts).
  it("release's app: a draft with a ฿50 coupon saved before the customer returned a rental, reserved after with no new price: the draft's saved decision stands (the coupon, ฿550)", async () => {
    await settings(coupons);
    try {
      const [code, who] = await Promise.all([fixedOff(thb(50)), customer(shop)]);
      const orderId = await draftWith(who, { product: bike.id, ...twoDaysFrom(ahead(0)) }, code);
      // Saved for a new customer: the coupon is the only discount.
      expect(orderTotal(orderId)).toBe(thb(550));
      expect(flagOf(orderId)).toEqual([false]);
      await returnedOnce(who);
      await reserveDraftOf(orderId);
      expect(orderTotal(orderId)).toBe(thb(550));
      expect(flagOf(orderId)).toEqual([false]);
    } finally {
      await settings({ returning_enabled: false, coupons_enabled: false });
    }
  });

  // Drafts are re-decided on every re-price (Mark, 5 Dec 2026, re-check of
  // PR 116, finding 1, option 2): while the order is a draft, each re-price
  // decides the bigger discount again from the customer's completed rentals
  // at that moment, and stores returning_discount_at_booking from that
  // decision. Once it is booked, the flag is fixed and re-prices carry it.

  /** A one-bike vehicle of its own at ฿300 a day: two days are ฿600. */
  async function ownBike() {
    const own = await vehicle(shop, 1);
    madeHere.push(own.id);
    await price(own.id, thb(300));
    return own.id;
  }
  /** A coupon put on the draft (or taken off: ""), re-priced as staff do it. */
  async function swapCoupon(orderId: string, code: string) {
    const built = await repriceBooking(await ctxOf(orderId), { couponCode: code });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call("swap_order_coupon", {
      p_order_id: orderId,
      p_request: {
        coupon: built.repriced.coupon ?? null,
        replace: built.repriced.replace,
        priced_as: built.repriced.pricedAs,
        charges: built.repriced.charges,
      },
    });
    expect(answer, "swap_order_coupon").toMatchObject({ ok: true });
    return built.repriced;
  }
  /** The SQL reader case 5 asks: did the booking take the returning discount? */
  const tookInSql = (orderId: string) =>
    sql(`select platform_private.took_returning_discount('${shop.id}', '${orderId}');`).out.trim();

  it("draft re-decided (a): a returning customer's draft with no coupon (−฿60, ฿540); a ฿100 coupon added on the draft wins (฿500, flag false); after Reserve that is fixed", async () => {
    await settings(coupons);
    try {
      const [code, second, extra, own, who] = await Promise.all([
        fixedOff(thb(100)),
        fixedOff(thb(100)),
        small(),
        ownBike(),
        customer(shop),
      ]);
      await returnedOnce(who);
      const when = twoDaysFrom(ahead(0));
      const orderId = await draftWith(who, { product: own, ...when });
      expect(orderTotal(orderId)).toBe(thb(540));
      expect(flagOf(orderId)).toEqual([true]);

      const put = await swapCoupon(orderId, code);
      expect(returningTaken(put)).toEqual([]);
      expect(orderTotal(orderId)).toBe(thb(500));
      expect(flagOf(orderId)).toEqual([false]);

      await reserveDraftOf(orderId);
      expect(orderTotal(orderId)).toBe(thb(500));
      expect(flagOf(orderId)).toEqual([false]);
      expect(tookInSql(orderId)).toBe("f");

      // A ฿200 addition at full price.
      const added = await addToHeld(orderId, [{ productId: extra, quantity: 1, ...when }]);
      expect(added.total).toBe(thb(200));
      expect(returningTaken({ charges: [added.charge] })).toEqual([]);

      // The coupon taken off and re-priced: no returning discount (฿600 + ฿200).
      const off = await repriceBooking(await ctxOf(orderId), { couponCode: "" });
      if (!off.ok) throw new Error(JSON.stringify(off));
      expect(returningTaken(off.repriced)).toEqual([]);
      expect(off.repriced.total).toBe(thb(800));

      // A second coupon that can't be combined: not refused for the
      // returning discount (the booking did not take it).
      const again = await repriceBooking(await ctxOf(orderId), { couponCode: second });
      expect(again).toMatchObject({ ok: true });
      if (!again.ok) throw new Error(JSON.stringify(again));
      expect(again.repriced.total).toBe(thb(700));
    } finally {
      await settings({ returning_enabled: false, coupons_enabled: false });
    }
  });

  it("draft re-decided (b): a returning customer's draft with a ฿100 coupon (฿500); the coupon taken off while still a draft: −฿60 comes back (฿540, flag true)", async () => {
    await settings(coupons);
    try {
      const [code, own, who] = await Promise.all([fixedOff(thb(100)), ownBike(), customer(shop)]);
      await returnedOnce(who);
      const orderId = await draftWith(who, { product: own, ...twoDaysFrom(ahead(0)) }, code);
      expect(orderTotal(orderId)).toBe(thb(500));
      expect(flagOf(orderId)).toEqual([false]);

      const off = await swapCoupon(orderId, "");
      expect(returningTaken(off)).toEqual([thb(60)]);
      expect(orderTotal(orderId)).toBe(thb(540));
      expect(flagOf(orderId)).toEqual([true]);

      await reserveDraftOf(orderId);
      expect(orderTotal(orderId)).toBe(thb(540));
      expect(flagOf(orderId)).toEqual([true]);
    } finally {
      await settings({ returning_enabled: false, coupons_enabled: false });
    }
  });

  // (A ฿50 coupon on the draft instead: the date change is refused
  // coupon_not_valid, stage 5's rule for a coupon a date change leaves
  // applying to nothing; the returning discount now beats it.)
  it("draft re-decided (c): a new customer's draft with no coupon (฿600); the customer returns a rental, then the draft's dates change: the returning discount applies (฿540, flag true)", async () => {
    await settings(coupons);
    try {
      const [own, who] = await Promise.all([ownBike(), customer(shop)]);
      const when = twoDaysFrom(ahead(0));
      const orderId = await draftWith(who, { product: own, ...when });
      expect(orderTotal(orderId)).toBe(thb(600));
      expect(flagOf(orderId)).toEqual([false]);
      await returnedOnce(who);

      // A day later, the same length.
      const rentalId = (await ctxOf(orderId)).rentals[0].id;
      const start = new Date(when.start.getTime() + DAY);
      const end = new Date(start.getTime() + 2 * DAY);
      const built = await repriceBooking(await ctxOf(orderId), {
        dates: new Map([[rentalId, { start, end }]]),
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(returningTaken(built.repriced)).toEqual([thb(60)]);
      const answer = await call("change_rental_dates", {
        p_order_id: orderId,
        p_request: {
          rentals: [{ rental_id: rentalId, starts_at: start.toISOString(), ends_at: end.toISOString() }],
          replace: built.repriced.replace,
          priced_as: built.repriced.pricedAs,
          charges: built.repriced.charges,
          ...(built.repriced.couponAmount !== undefined
            ? { coupon_amount: built.repriced.couponAmount }
            : {}),
        },
      });
      expect(answer, `change_rental_dates ${JSON.stringify(answer)}`).toMatchObject({ ok: true });
      expect(orderTotal(orderId)).toBe(thb(540));
      expect(flagOf(orderId)).toEqual([true]);

      await reserveDraftOf(orderId);
      expect(orderTotal(orderId)).toBe(thb(540));
      expect(flagOf(orderId)).toEqual([true]);
    } finally {
      await settings({ returning_enabled: false, coupons_enabled: false });
    }
  });
  // Re-check of PR 116, finding 2 (Mark, 5 Dec 2026): an addition charge
  // carries the same returning_discount_at_booking, so the flag outlives a
  // booking charge voided when every rental on it is cancelled. Both
  // readers (tookReturningDiscountAtBooking() and
  // platform_private.took_returning_discount()) read open additions too.
  it("the booking took −฿60 and a ฿200 addition got 10%; every rental on the booking charge cancelled: the added rental's date change keeps its 10% (฿180)", async () => {
    await settings(returning);
    try {
      const [extra, own, who] = await Promise.all([small(), ownBike(), customer(shop)]);
      await returnedOnce(who);
      const when = twoDaysFrom(ahead(0));
      const o = await book([{ product: own, ...when }], { customerId: who });
      expect(charges(o.orderId)[0].total).toBe(thb(540));
      const added = await addProducts(o.orderId, [{ productId: extra, quantity: 1, ...when }]);
      expect(added.total).toBe(thb(180));

      // Cancel the booking's one rental: its charge is voided.
      const cancelled = await repriceBooking(await ctxOf(o.orderId), { cancel: [o.rentalIds[0]] });
      if (!cancelled.ok) throw new Error(JSON.stringify(cancelled));
      expect(
        await call("cancel_rental", {
          p_order_id: o.orderId,
          p_rental_id: o.rentalIds[0],
          p_request: { replace: cancelled.repriced.replace, charges: cancelled.repriced.charges, priced_as: cancelled.repriced.pricedAs },
        }),
      ).toMatchObject({ ok: true });
      expect(open(o.orderId).map((c) => [c.kind, c.total])).toEqual([["addition", thb(180)]]);
      expect(tookInSql(o.orderId)).toBe("t");

      // The added rental a day later, the same length: still 10% off.
      const addedRental = (await ctxOf(o.orderId)).rentals.find((r) => !o.rentalIds.includes(r.id))!;
      const start = new Date(when.start.getTime() + DAY);
      const end = new Date(start.getTime() + 2 * DAY);
      const built = await repriceBooking(await ctxOf(o.orderId), {
        dates: new Map([[addedRental.id, { start, end }]]),
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.repriced.total).toBe(thb(180));
      expect(returningTaken(built.repriced)).toEqual([thb(20)]);
      const answer = await call("change_rental_dates", {
        p_order_id: o.orderId,
        p_request: {
          rentals: [{ rental_id: addedRental.id, starts_at: start.toISOString(), ends_at: end.toISOString() }],
          replace: built.repriced.replace,
          priced_as: built.repriced.pricedAs,
          charges: built.repriced.charges,
        },
      });
      expect(answer, `change_rental_dates ${JSON.stringify(answer)}`).toMatchObject({ ok: true });
      expect(orderTotal(o.orderId)).toBe(thb(180));
      expect(tookInSql(o.orderId)).toBe("t");
    } finally {
      await settings({ returning_enabled: false });
    }
  });

  // Issue 122 (Fable's re-check of PR 116): a draft that holds a payment
  // (a paid booking unreserved, or a staff hold that ran out after a
  // payment) keeps its paid charge with its old snapshot when re-priced,
  // and the re-decided flag goes on the difference beside it. Both readers
  // must see that decision after Reserve.

  /** The app's reader, as additionFor() and repriceBooking() ask it. */
  const tookInApp = async (orderId: string) =>
    tookReturningDiscountAtBooking(
      await readStoredCharges(shop.id, orderId, staff() as never),
    );
  /** A booked order made a draft again, as the order page's Unreserve does it. */
  async function unreserve(orderId: string) {
    expect(await call("unreserve_order", { p_order_id: orderId }), "unreserve_order").toMatchObject({
      ok: true,
    });
  }
  /** A rental's dates changed, as the order page sends it. */
  async function moveTo(orderId: string, rentalId: string, start: Date) {
    const end = new Date(start.getTime() + 2 * DAY);
    const built = await repriceBooking(await ctxOf(orderId), {
      dates: new Map([[rentalId, { start, end }]]),
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call("change_rental_dates", {
      p_order_id: orderId,
      p_request: {
        rentals: [{ rental_id: rentalId, starts_at: start.toISOString(), ends_at: end.toISOString() }],
        replace: built.repriced.replace,
        priced_as: built.repriced.pricedAs,
        charges: built.repriced.charges,
        ...(built.repriced.couponAmount !== undefined
          ? { coupon_amount: built.repriced.couponAmount }
          : {}),
      },
    });
    expect(answer, `change_rental_dates ${JSON.stringify(answer)}`).toMatchObject({ ok: true });
    return built.repriced;
  }
  /** The returning-customer discount the built charges took, a difference's from its quote. */
  const returningIn = (built: { charges: unknown[] }) =>
    returningTaken({
      charges: built.charges.map((c) => {
        const charge = c as { kind?: string; snapshot?: { quote?: unknown } };
        return charge.kind === "difference" ? { snapshot: charge.snapshot?.quote } : c;
      }),
    }).reduce((sum, n) => sum + n, 0);

  it("issue 122, stuck true: a returning customer's booking took −฿60 and was paid (฿540), unreserved; a ฿100 coupon on the draft wins (฿500); after Reserve both readers say false", async () => {
    await settings(coupons);
    try {
      const [code, extra, own, who] = await Promise.all([
        fixedOff(thb(100)),
        small(),
        ownBike(),
        customer(shop),
      ]);
      await returnedOnce(who);
      const when = twoDaysFrom(ahead(0));
      const o = await book([{ product: own, ...when }], { customerId: who });
      expect(orderTotal(o.orderId)).toBe(thb(540));
      expect(flagOf(o.orderId)).toEqual([true]);
      await pay(o.orderId, thb(540));
      await unreserve(o.orderId);

      const put = await swapCoupon(o.orderId, code);
      expect(returningIn(put)).toBe(0);
      // The paid booking charge stays; a −฿40 difference beside it.
      expect(open(o.orderId).map((c) => [c.kind, c.total])).toEqual([
        ["booking", thb(540)],
        ["difference", -thb(40)],
      ]);
      expect(orderTotal(o.orderId)).toBe(thb(500));

      await reserveDraftOf(o.orderId);
      expect(tookInSql(o.orderId)).toBe("f");
      expect(await tookInApp(o.orderId)).toBe(false);

      // A ฿200 addition at full price.
      const added = await addToHeld(o.orderId, [{ productId: extra, quantity: 1, ...when }]);
      expect(added.total).toBe(thb(200));
      // Case 5 reads the same two readers: swap_order_coupon() the SQL one,
      // couponChangeRefusal() the app's (both false above). A later
      // re-price of this order is issue 128's test, below.
    } finally {
      await settings({ returning_enabled: false, coupons_enabled: false });
    }
  });

  // Issue 128: a −฿40 difference like the one above holds money once its
  // credit is used (a later charge, or a refund: apply_order_credit() sets
  // it against the open charge, record_refund() pays it out). Every later
  // re-price then keeps it and works its difference from it too, and
  // chargeDifference() refused that credit as "more than the total", so
  // staff could not change the order at all.
  /** The kinds and amounts of the lines on the order's newest open difference. */
  const newestDifferenceLines = (orderId: string) =>
    JSON.parse(
      sql(
        `select coalesce(json_agg(json_build_array(l.kind, l.amount) order by l.position, l.id), '[]') from platform.order_lines l where l.charge_id = (select c.id from platform.order_charges c where c.order_id = '${orderId}' and c.kind = 'difference' and c.status = 'open' order by c.created_at desc, c.id desc limit 1);`,
      ).out,
    ) as [string, number][];
  /** What is allocated to each open charge, in charge order. */
  const allocatedOn = (orderId: string) =>
    JSON.parse(
      sql(
        `select coalesce(json_agg(json_build_array(c.kind, c.total, coalesce((select sum(a.amount) from platform.payment_allocations a where a.charge_id = c.id), 0)) order by c.created_at, c.id), '[]') from platform.order_charges c where c.order_id = '${orderId}' and c.status = 'open';`,
      ).out,
    ) as [string, number, number][];
  /** A paid ฿540 booking unreserved, a ฿100 coupon put on the draft: ฿540 and −฿40 open. */
  async function paidWithCredit() {
    const [code, own, who] = await Promise.all([fixedOff(thb(100)), ownBike(), customer(shop)]);
    await returnedOnce(who);
    const when = twoDaysFrom(ahead(0));
    const o = await book([{ product: own, ...when }], { customerId: who });
    await pay(o.orderId, thb(540));
    await unreserve(o.orderId);
    await swapCoupon(o.orderId, code);
    expect(open(o.orderId).map((c) => [c.kind, c.total])).toEqual([
      ["booking", thb(540)],
      ["difference", -thb(40)],
    ]);
    return { ...o, when };
  }

  it("issue 128: ฿540 paid, a −฿40 difference (the coupon won on the draft), Reserve, a ฿200 addition uses the ฿40; a date change to 3 days then re-prices the booking to ฿800", async () => {
    await settings(coupons);
    try {
      const o = await paidWithCredit();
      await reserveDraftOf(o.orderId);
      const extra = await small();
      const added = await addToHeld(o.orderId, [{ productId: extra, quantity: 1, ...o.when }]);
      expect(added.total).toBe(thb(200));
      // The credit is used on the addition: the −฿40 now holds money.
      expect(allocatedOn(o.orderId)).toEqual([
        ["booking", thb(540), thb(540)],
        ["difference", -thb(40), -thb(40)],
        ["addition", thb(200), thb(40)],
      ]);

      // Three days (฿900, the coupon's ฿100 off): ฿800 for the booking.
      const rentalId = o.rentalIds[0];
      const longer = new Date(o.when.start.getTime() + 3 * DAY);
      const built = await repriceBooking(await ctxOf(o.orderId), {
        dates: new Map([[rentalId, { start: o.when.start, end: longer }]]),
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      const answer = await call("change_rental_dates", {
        p_order_id: o.orderId,
        p_request: {
          rentals: [{ rental_id: rentalId, starts_at: o.when.start.toISOString(), ends_at: longer.toISOString() }],
          replace: built.repriced.replace,
          priced_as: built.repriced.pricedAs,
          charges: built.repriced.charges,
          ...(built.repriced.couponAmount !== undefined ? { coupon_amount: built.repriced.couponAmount } : {}),
        },
      });
      expect(answer, `change_rental_dates ${JSON.stringify(answer)}`).toMatchObject({ ok: true });
      expect(open(o.orderId).map((c) => [c.kind, c.total])).toEqual([
        ["booking", thb(540)],
        ["difference", -thb(40)],
        ["addition", thb(200)],
        ["difference", thb(300)],
      ]);
      // The new quote, both kept charges taken back, and the −฿40's own
      // credit line taken back as a line above 0 (manual, as
      // revert_return() takes back a credit line).
      expect(newestDifferenceLines(o.orderId)).toEqual([
        ["period", thb(800)],
        ["credit", -thb(540)],
        ["credit", -thb(500)],
        ["manual", thb(540)],
      ]);
      expect(orderTotal(o.orderId)).toBe(thb(1000));
      expect((await money(o.orderId)).balance).toBe(thb(460));
    } finally {
      await settings({ returning_enabled: false, coupons_enabled: false });
    }
  });

  it("issue 128 on the draft: the same ฿540 and −฿40, the ฿40 refunded; the coupon taken off again gives the returning discount back (฿540): a ฿40 difference beside the kept −฿40", async () => {
    await settings(coupons);
    try {
      const o = await paidWithCredit();
      expect(
        await call(
          "record_refund",
          {
            p_refund: {
              order_id: o.orderId,
              amount: thb(40),
              method: "cash",
              received_at: new Date().toISOString(),
              idempotency_key: randomUUID(),
            },
          },
          shop.members.owner.db,
        ),
        "record_refund",
      ).toMatchObject({ ok: true });
      expect(allocatedOn(o.orderId)).toEqual([
        ["booking", thb(540), thb(540)],
        ["difference", -thb(40), -thb(40)],
      ]);

      const off = await repriceBooking(await ctxOf(o.orderId), { couponCode: "" });
      if (!off.ok) throw new Error(JSON.stringify(off));
      expect(off.repriced.total).toBe(thb(540));
      const answer = await call("swap_order_coupon", {
        p_order_id: o.orderId,
        p_request: { coupon: null, replace: off.repriced.replace, charges: off.repriced.charges, priced_as: off.repriced.pricedAs },
      });
      expect(answer, `swap_order_coupon ${JSON.stringify(answer)}`).toMatchObject({ ok: true });
      expect(open(o.orderId).map((c) => [c.kind, c.total])).toEqual([
        ["booking", thb(540)],
        ["difference", -thb(40)],
        ["difference", thb(40)],
      ]);
      expect(newestDifferenceLines(o.orderId)).toEqual([
        ["period", thb(540)],
        ["credit", -thb(540)],
        ["credit", -thb(500)],
        ["manual", thb(540)],
      ]);
      expect(orderTotal(o.orderId)).toBe(thb(540));
      // ฿540 paid, ฿40 refunded: the ฿40 is owed again.
      expect((await money(o.orderId)).balance).toBe(thb(40));
      expect(tookInSql(o.orderId)).toBe("t");
    } finally {
      await settings({ returning_enabled: false, coupons_enabled: false });
    }
  });

  // Stuck false, then Reserve (an addition, the app's case 5) or Hold
  // (case 5 in the database too: swap_order_coupon() changes a coupon only
  // on a held or draft order, and answers not_editable on a booked one
  // before it reaches case 5; Fable's review of PR 132, minor note).
  for (const then of ["reserve", "hold"] as const)
    it(`issue 122, stuck false: a new customer's booking (฿600) paid and unreserved; the customer returns a rental, the draft's dates change: −฿60 (฿540); after ${then === "reserve" ? "Reserve" : "Hold"} both readers say true, and a coupon that can't combine is refused`, async () => {
      await settings(coupons);
      try {
        const [extra, own, who] = await Promise.all([small(), ownBike(), customer(shop)]);
        const when = twoDaysFrom(ahead(0));
        const o = await book([{ product: own, ...when }], { customerId: who });
        expect(orderTotal(o.orderId)).toBe(thb(600));
        expect(flagOf(o.orderId)).toEqual([false]);
        await pay(o.orderId, thb(600));
        await returnedOnce(who);
        await unreserve(o.orderId);

        const moved = await moveTo(o.orderId, o.rentalIds[0], new Date(when.start.getTime() + DAY));
        expect(returningIn(moved)).toBe(thb(60));
        expect(open(o.orderId).map((c) => [c.kind, c.total])).toEqual([
          ["booking", thb(600)],
          ["difference", -thb(60)],
        ]);

        if (then === "reserve") await reserveDraftOf(o.orderId);
        else
          expect(await call("hold_order", { p_order_id: o.orderId }), "hold_order").toMatchObject({
            ok: true,
          });
        expect(tookInSql(o.orderId)).toBe("t");
        expect(await tookInApp(o.orderId)).toBe(true);

        // Case 5: the app's re-price refuses a coupon that can't combine.
        const code = await hundredOff();
        expect(await repriceBooking(await ctxOf(o.orderId), { couponCode: code })).toEqual({
          ok: false,
          reason: "coupon_not_combinable_with_returning",
        });
        // The database on its own, sent no charges: a re-price of this
        // order would trip #128 (the kept −฿60 difference), and both
        // refusals come before the charges are read.
        const swapped = await call("swap_order_coupon", {
          p_order_id: o.orderId,
          p_request: {
            coupon: { coupon_id: couponId(code), amount: String(thb(100)) },
            replace: [],
            priced_as: "booked",
            charges: [],
          },
        });
        expect(swapped).toEqual({
          ok: false,
          reason: then === "hold" ? "coupon_not_combinable_with_returning" : "not_editable",
        });
        expect(couponState(o.orderId).coupon).toBe("");

        if (then === "reserve") {
          // A ฿200 addition gets 10% (฿180).
          const added = await addToHeld(o.orderId, [{ productId: extra, quantity: 1, ...when }]);
          expect(added.total).toBe(thb(180));
        }
      } finally {
        await settings({ returning_enabled: false, coupons_enabled: false });
      }
    });

  // Issue 122 follow-up: a date change on a draft with two charges (a
  // booking charge and an addition). The whole draft is re-priced at
  // today's prices and one decision stands on both rentals: without money
  // the addition is folded into one new booking charge; with money on the
  // booking charge the difference carries the decision.
  async function bookedWithAddition(paid: boolean) {
    const [extra, own, who] = await Promise.all([small(), ownBike(), customer(shop)]);
    const when = twoDaysFrom(ahead(0));
    const o = await book([{ product: own, ...when }], { customerId: who });
    await addProducts(o.orderId, [{ productId: extra, quantity: 1, ...when }]);
    expect(open(o.orderId).map((c) => [c.kind, c.total])).toEqual([
      ["booking", thb(600)],
      ["addition", thb(200)],
    ]);
    if (paid) await pay(o.orderId, thb(600));
    await returnedOnce(who);
    await unreserve(o.orderId);
    const added = (await ctxOf(o.orderId)).rentals.find((r) => !o.rentalIds.includes(r.id))!;
    return { orderId: o.orderId, added: added.id, when };
  }

  it("issue 122 follow-up: a draft with a booking charge and an addition, nothing paid; the added rental's dates change: one booking charge, 10% off both (฿720), flag true", async () => {
    await settings(returning);
    try {
      const d = await bookedWithAddition(false);
      const moved = await moveTo(d.orderId, d.added, new Date(d.when.start.getTime() + DAY));
      expect(returningIn(moved)).toBe(thb(80));
      expect(open(d.orderId).map((c) => [c.kind, c.total])).toEqual([["booking", thb(720)]]);
      expect(flagOf(d.orderId)).toEqual([true]);
      await reserveDraftOf(d.orderId);
      expect(tookInSql(d.orderId)).toBe("t");
      expect(await tookInApp(d.orderId)).toBe(true);
    } finally {
      await settings({ returning_enabled: false });
    }
  });

  it("issue 122 follow-up: the same with the booking charge paid (฿600): it stays, the addition is voided, a ฿120 difference brings it to ฿720, and both readers say true", async () => {
    await settings(returning);
    try {
      const d = await bookedWithAddition(true);
      const moved = await moveTo(d.orderId, d.added, new Date(d.when.start.getTime() + DAY));
      expect(returningIn(moved)).toBe(thb(80));
      expect(open(d.orderId).map((c) => [c.kind, c.total])).toEqual([
        ["booking", thb(600)],
        ["difference", thb(120)],
      ]);
      await reserveDraftOf(d.orderId);
      expect(tookInSql(d.orderId)).toBe("t");
      expect(await tookInApp(d.orderId)).toBe(true);
    } finally {
      await settings({ returning_enabled: false });
    }
  });

  // Issue 122, the tie on a paid draft (Mark, 5 Dec 2026, option b): when
  // the coupon and the returning-customer discount are worth exactly the
  // same, a draft holding a payment keeps the decision already paid (the
  // coupon stays, the flag stays as booked). A paid charge keeps its old
  // snapshot and an unchanged total writes no difference, so the other
  // decision would have nowhere to be kept. An unpaid draft keeps the
  // coupon too on a change of dates (issue 243, Mark, 16 Dec 2026: on a tie
  // nothing changes silently).
  async function bookedWithTiedCoupon(paid: boolean) {
    const [code, own, who] = await Promise.all([fixedOff(thb(60)), ownBike(), customer(shop)]);
    const when = twoDaysFrom(ahead(0));
    // A new customer: the ฿60 coupon is the only discount (฿540).
    const o = await book([{ product: own, ...when }], { customerId: who, couponCode: code });
    expect(orderTotal(o.orderId)).toBe(thb(540));
    expect(flagOf(o.orderId)).toEqual([false]);
    if (paid) await pay(o.orderId, thb(540));
    await returnedOnce(who);
    await unreserve(o.orderId);
    const later = new Date(when.start.getTime() + DAY);
    const built = await repriceBooking(await ctxOf(o.orderId), {
      dates: new Map([[o.rentalIds[0], { start: later, end: new Date(later.getTime() + 2 * DAY) }]]),
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    return { orderId: o.orderId, rentalId: o.rentalIds[0], later, built: built.repriced, code };
  }

  it("issue 122 tie, paid draft: booked with a ฿60 coupon (฿540) and paid; the customer becomes returning (10% is also ฿60); a date change keeps the coupon and the flag as booked", async () => {
    await settings(coupons);
    try {
      const d = await bookedWithTiedCoupon(true);
      expect(returningIn(d.built)).toBe(0);
      expect(d.built.couponAmount).toBe(String(thb(60)));
      expect(d.built.total).toBe(thb(540));
      const answer = await call("change_rental_dates", {
        p_order_id: d.orderId,
        p_request: {
          rentals: [
            {
              rental_id: d.rentalId,
              starts_at: d.later.toISOString(),
              ends_at: new Date(d.later.getTime() + 2 * DAY).toISOString(),
            },
          ],
          replace: d.built.replace,
          priced_as: d.built.pricedAs,
          charges: d.built.charges,
          coupon_amount: d.built.couponAmount,
        },
      });
      expect(answer, `change_rental_dates ${JSON.stringify(answer)}`).toMatchObject({ ok: true });
      expect(couponState(d.orderId).coupon).toBe(couponId(d.code));
      expect(orderTotal(d.orderId)).toBe(thb(540));
      await reserveDraftOf(d.orderId);
      expect(tookInSql(d.orderId)).toBe("f");
      expect(await tookInApp(d.orderId)).toBe(false);
    } finally {
      await settings({ returning_enabled: false, coupons_enabled: false });
    }
  });

  it("issue 122 tie, unpaid draft: the same with nothing paid; the coupon stays (issue 243)", async () => {
    await settings(coupons);
    try {
      const d = await bookedWithTiedCoupon(false);
      expect(returningIn(d.built)).toBe(0);
      expect(d.built.couponAmount).toBe(String(thb(60)));
      expect(d.built.total).toBe(thb(540));
    } finally {
      await settings({ returning_enabled: false, coupons_enabled: false });
    }
  });

  // Issue 122, the same total (Fable's review of PR 132; Mark, 6 Dec 2026:
  // store the decision). A paid draft's re-price that changes the
  // returning-discount decision but leaves the total as it was writes no
  // money difference, so the decision is stored on a difference of ฿0
  // that carries the flag (returning_discount_at_booking at the top of its
  // snapshot): never a line, never owed, read only by the two readers.

  /** The open ฿0 differences of an order: their ids and flags. */
  const flagCharges = (orderId: string) =>
    JSON.parse(
      sql(
        `select coalesce(json_agg(json_build_object('id', id, 'took', snapshot -> 'returning_discount_at_booking') order by created_at, id), '[]') from platform.order_charges where order_id = '${orderId}' and kind = 'difference' and total = 0 and status = 'open';`,
      ).out,
    ) as { id: string; took: unknown }[];
  /** The difference charges a re-price built, as [total, flag]. */
  const builtDifferences = (built: { charges: unknown[] }) =>
    built.charges
      .map((c) => c as { kind: string; total: string; snapshot: { returning_discount_at_booking?: unknown } })
      .filter((c) => c.kind === "difference")
      .map((c) => [Number(c.total), c.snapshot.returning_discount_at_booking]);

  /**
   * Fable's case: a new customer books ฿600 with a ฿60 coupon (฿540) and
   * pays; the customer then returns a rental (returning: 10% is ฿60 too);
   * the order is unreserved and staff take the coupon off: the returning
   * discount gives ฿540 again.
   */
  async function paidCouponThenReturning(when: { start: Date; end: Date }) {
    const [code, own, who] = await Promise.all([fixedOff(thb(60)), ownBike(), customer(shop)]);
    const o = await book([{ product: own, ...when }], { customerId: who, couponCode: code });
    expect(orderTotal(o.orderId)).toBe(thb(540));
    expect(flagOf(o.orderId)).toEqual([false]);
    await pay(o.orderId, thb(540));
    await returnedOnce(who);
    await unreserve(o.orderId);
    const removed = await swapCoupon(o.orderId, "");
    return { ...o, removed };
  }

  it("issue 122, the same total (Fable's review of PR 132): booked with a ฿60 coupon (฿540) and paid; the customer becomes returning; the coupon taken off the draft gives −฿60 (฿540): a ฿0 difference keeps the decision; after Reserve both readers say true, a ฿200 addition costs ฿180 and a date change keeps the discount", async () => {
    await settings(coupons);
    try {
      const extra = await small();
      const when = twoDaysFrom(ahead(0));
      const d = await paidCouponThenReturning(when);
      expect(d.removed.total).toBe(thb(540));
      expect(builtDifferences(d.removed)).toEqual([[0, true]]);
      expect(couponState(d.orderId).coupon).toBe("");
      expect(open(d.orderId).map((c) => [c.kind, c.total])).toEqual([
        ["booking", thb(540)],
        ["difference", 0],
      ]);
      expect(orderTotal(d.orderId)).toBe(thb(540));

      await reserveDraftOf(d.orderId);
      expect(tookInSql(d.orderId)).toBe("t");
      expect(await tookInApp(d.orderId)).toBe(true);

      // A ฿200 addition gets 10% (฿180).
      const added = await addToHeld(d.orderId, [{ productId: extra, quantity: 1, ...when }]);
      expect(added.total).toBe(thb(180));
      // A date change on the booked order keeps the discount: ฿540, no +฿60.
      const moved = await moveTo(d.orderId, d.rentalIds[0], new Date(when.start.getTime() + DAY));
      expect(moved.total).toBe(thb(540));
      expect(builtDifferences(moved)).toEqual([]);
      expect(orderTotal(d.orderId)).toBe(thb(720));
      expect(flagCharges(d.orderId).map((c) => c.took)).toEqual([true]);
      expect(tookInSql(d.orderId)).toBe("t");
      expect(await tookInApp(d.orderId)).toBe(true);
    } finally {
      await settings({ returning_enabled: false, coupons_enabled: false });
    }
  });

  it("issue 122, the same total, the mirror: a returning customer books ฿600 with no coupon (−฿60, ฿540) and pays; the return that made them returning is reverted; a ฿60 coupon put on the draft gives ฿540: a ฿0 difference; after Reserve both readers say false and a ฿200 addition is charged in full", async () => {
    await settings(coupons);
    try {
      const [code, extra, own, who] = await Promise.all([
        fixedOff(thb(60)),
        small(),
        ownBike(),
        customer(shop),
      ]);
      const past = await returnedOnce(who);
      const when = twoDaysFrom(ahead(0));
      const o = await book([{ product: own, ...when }], { customerId: who });
      expect(orderTotal(o.orderId)).toBe(thb(540));
      expect(flagOf(o.orderId)).toEqual([true]);
      await pay(o.orderId, thb(540));
      await unreserve(o.orderId);
      expect(
        await call(
          "revert_return",
          { p_order_id: past.orderId, p_rental_id: past.rentalIds[0] },
          shop.members.owner.db,
        ),
        "revert_return",
      ).toMatchObject({ ok: true });

      const put = await swapCoupon(o.orderId, code);
      expect(put.coupon).toEqual({ coupon_id: couponId(code), amount: String(thb(60)) });
      expect(put.total).toBe(thb(540));
      expect(builtDifferences(put)).toEqual([[0, false]]);
      expect(open(o.orderId).map((c) => [c.kind, c.total])).toEqual([
        ["booking", thb(540)],
        ["difference", 0],
      ]);

      await reserveDraftOf(o.orderId);
      expect(tookInSql(o.orderId)).toBe("f");
      expect(await tookInApp(o.orderId)).toBe(false);
      const added = await addToHeld(o.orderId, [{ productId: extra, quantity: 1, ...when }]);
      expect(added.total).toBe(thb(200));
    } finally {
      await settings({ returning_enabled: false, coupons_enabled: false });
    }
  });

  it("the ฿0 difference is never a line, a payment or owed: the order view, the money, credit, a refund, Pick up, Return and Archive all leave it alone", async () => {
    await settings(coupons);
    try {
      // Tomorrow; picked up and returned now (below), then archived.
      const start = minutes(24 * 60);
      const d = await paidCouponThenReturning({ start, end: new Date(start.getTime() + 2 * DAY) });
      const flags = flagCharges(d.orderId);
      expect(flags.map((c) => c.took)).toEqual([true]);
      const flagId = flags[0].id;
      type View = {
        charges: { id: string }[];
        lines: { charge_id: string }[];
        money: {
          balance: number;
          open: number;
          credit: number;
          charges: { charge_id: string }[];
        };
      };
      const view = async () => {
        const { data, error } = await staff().rpc("order_view", {
          p_tenant_id: shop.id,
          p_order_id: d.orderId,
        });
        if (error) throw new Error(error.message);
        return data as unknown as View;
      };
      const unseen = (v: View) => {
        expect(v.charges.map((c) => c.id)).not.toContain(flagId);
        expect(v.lines.map((l) => l.charge_id)).not.toContain(flagId);
        expect(v.money.charges.map((c) => c.charge_id)).not.toContain(flagId);
        const page = orderViewFrom(v as never, new Date());
        expect(page.charges.map((c) => c.id)).not.toContain(flagId);
      };

      let v = await view();
      unseen(v);
      expect([v.money.balance, v.money.open, v.money.credit]).toEqual([0, 0, 0]);
      expect(v.charges.map((c) => c.id)).toHaveLength(1);

      // The draft made one day: ฿270, a −฿270 difference beside the paid
      // ฿540. Its credit is never placed on the ฿0 difference; refunded.
      const end = new Date(start.getTime() + DAY);
      const shorter = await repriceBooking(await ctxOf(d.orderId), {
        dates: new Map([[d.rentalIds[0], { start, end }]]),
      });
      if (!shorter.ok) throw new Error(JSON.stringify(shorter));
      expect(builtDifferences(shorter.repriced)).toEqual([[-thb(270), true]]);
      expect(
        await call("change_rental_dates", {
          p_order_id: d.orderId,
          p_request: {
            rentals: [
              { rental_id: d.rentalIds[0], starts_at: start.toISOString(), ends_at: end.toISOString() },
            ],
            replace: shorter.repriced.replace,
            priced_as: shorter.repriced.pricedAs,
            charges: shorter.repriced.charges,
          },
        }),
        "change_rental_dates",
      ).toMatchObject({ ok: true });
      v = await view();
      unseen(v);
      expect([v.money.balance, v.money.open, v.money.credit]).toEqual([-thb(270), 0, thb(270)]);
      expect(
        await call(
          "record_refund",
          {
            p_refund: {
              order_id: d.orderId,
              amount: thb(270),
              method: "cash",
              received_at: new Date().toISOString(),
              idempotency_key: randomUUID(),
            },
          },
          shop.members.owner.db,
        ),
        "record_refund",
      ).toMatchObject({ ok: true });
      v = await view();
      expect([v.money.balance, v.money.open, v.money.credit]).toEqual([0, 0, 0]);

      // Reserve, pick up, return, archive: nothing owed, nothing to refund.
      await reserveDraftOf(d.orderId);
      // A draft that has started can't be reserved, nor a rental picked up
      // before its start: the reserved order is moved 26 hours earlier (it
      // started 2 hours ago), on its own one-bike vehicle, as the database's
      // superuser with the guards off for those statements.
      const shift = (column: string) =>
        `${column} = tstzrange(lower(${column}) - interval '26 hours', upper(${column}) - interval '26 hours', '[)')`;
      expect(
        sql(
          [
            "begin;",
            "set local session_replication_role = replica;",
            `update platform.unit_blocks b set ${shift("period")} from platform.reservations r where r.id = b.reservation_id and r.booking_id = '${d.orderId}';`,
            `update platform.reservations set starts_at = starts_at - interval '26 hours', ends_at = ends_at - interval '26 hours', ${shift("block_period")} where booking_id = '${d.orderId}';`,
            `update platform.rentals set starts_at = starts_at - interval '26 hours', ends_at = ends_at - interval '26 hours' where order_id = '${d.orderId}';`,
            "commit;",
          ].join("\n"),
        ).failed,
      ).toBe("");
      await pickUp(d.orderId);
      expect(
        await call("return_rental", {
          p_order_id: d.orderId,
          p_rental_id: d.rentalIds[0],
          p_request: {},
        }),
        "return_rental",
      ).toMatchObject({ ok: true });
      v = await view();
      unseen(v);
      expect(v.money.open).toBe(0);
      if (v.money.credit > 0)
        expect(
          await call(
            "record_refund",
            {
              p_refund: {
                order_id: d.orderId,
                amount: v.money.credit,
                method: "cash",
                received_at: new Date().toISOString(),
              },
            },
            shop.members.owner.db,
          ),
        ).toMatchObject({ ok: true });
      expect(
        await call("archive_order", { p_order_id: d.orderId }, shop.members.owner.db),
        "archive_order",
      ).toMatchObject({ ok: true });

      // Still open, still ฿0, never a payment's.
      expect(
        sql(
          `select status || ' ' || total || ' ' || (select count(*) from platform.payment_allocations a where a.charge_id = c.id) from platform.order_charges c where c.id = '${flagId}';`,
        ).out.trim(),
      ).toBe("open 0 0");
      expect(tookInSql(d.orderId)).toBe("t");
    } finally {
      await settings({ returning_enabled: false, coupons_enabled: false });
    }
  });

  // Issue 122 nit: repriceBooking() took "is it a draft" from the context
  // (read when the page loaded) and everything else from its own orders
  // read. Here the two disagree: the context is read while the order is a
  // draft, then the order is reserved. The re-price must go by the order
  // as it is now (booked: the flag is fixed), not by the context.
  it("issue 122 nit: a draft's context read, then the order reserved: the re-price treats it as booked (no returning discount added, ฿600)", async () => {
    await settings(returning);
    try {
      const [own, who] = await Promise.all([ownBike(), customer(shop)]);
      const when = twoDaysFrom(ahead(0));
      const orderId = await draftWith(who, { product: own, ...when });
      expect(flagOf(orderId)).toEqual([false]);
      await returnedOnce(who);
      const stale = await ctxOf(orderId);
      expect(stale.read.order?.status).toBe("draft");
      await reserveDraftOf(orderId);

      const start = new Date(when.start.getTime() + DAY);
      const built = await repriceBooking(stale, {
        dates: new Map([[stale.rentals[0].id, { start, end: new Date(start.getTime() + 2 * DAY) }]]),
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(returningIn(built.repriced)).toBe(0);
      expect(built.repriced.total).toBe(thb(600));
    } finally {
      await settings({ returning_enabled: false });
    }
  });
});

describe("a staff booking over 30 days", () => {
  it("stores the booking charge and each later month", async () => {
    await settings({ deposit_mode: "none" });
    const start = ahead(0);
    const o = await book([
      { product: bike.id, start, end: new Date(start.getTime() + 75 * DAY) },
    ]);
    expect(charges(o.orderId).map((c) => c.kind).sort()).toEqual([
      "booking",
      "period",
      "period",
    ]);
    // ฿300 a day for 75 days, all of it on the charges.
    expect(charges(o.orderId).reduce((s, c) => s + c.total, 0)).toBe(thb(22_500));
  });
});

// ------------------------------------------------------------ re-check of PR 106 (3 Dec 2026)

describe("a return 'now', as the Return dialog sends it (re-check of PR 106)", () => {
  // Bikes of its own: earlier cases leave bikes of `bike` out and overdue.
  let own: { id: string; units: string[] };
  beforeAll(async () => {
    own = await vehicle(shop, 12);
    await price(own.id, thb(300));
  }, 120_000);
  const permissions = (on: boolean) =>
    sql(
      `update platform.tenants set staff_can_edit_return_time = ${on}, staff_can_waive_late_charge = false where id = '${shop.id}';`,
    );

  /** What returnRental() in change-actions.ts sends for "now", as `role`. */
  async function sendNow(role: "staff" | "owner", orderId: string, rentalId: string) {
    const db = shop.members[role].db;
    // Issue 234 R-B: "now" is the time priced (P), passed in as the dialog's preview had it.
    const ctx = await ctxOf(orderId, db);
    const built = await returnFor(ctx, rentalId, "now", null, null, nowFor(ctx, rentalId));
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call(
      "return_rental",
      { p_order_id: orderId, p_rental_id: rentalId, p_request: built.request },
      db,
    );
    return { built, answer };
  }

  for (const role of ["staff", "owner"] as const)
    it(`late, by ${role === "staff" ? "staff who may not edit a return time" : "the owner"}: taken, with the late charge priced`, async () => {
      permissions(false);
      await settings({ deposit_mode: "none" });
      const o = await book([
        { product: own.id, ...between(-2 * 24 * 60 - 180, -180) },
      ]);
      await pickUp(o.orderId);
      const { built, answer } = await sendNow(role, o.orderId, o.rentalIds[0]);
      expect(built.request.returned_at, "the time priced is sent").toBeDefined();
      expect(built.request.reason, "now carries no reason").toBeUndefined();
      expect(answer).toMatchObject({ ok: true, late: true });
      const late = open(o.orderId).find((c) => c.kind === "late_return");
      expect(built.preview.amount).toBeGreaterThan(0);
      expect(late?.total).toBe(built.preview.amount);
    });

  it("late, picked up a moment ago: 'now' is never sent before the pickup", async () => {
    permissions(false);
    await settings({ deposit_mode: "none" });
    const o = await book([
      { product: own.id, ...between(-2 * 24 * 60 - 180, -180) },
    ]);
    // Picked up just now (its own time, not moved back to the booked start).
    expect(await call("pick_up", { p_order_id: o.orderId }), "pick up").toMatchObject({ ok: true });
    const { built, answer } = await sendNow("staff", o.orderId, o.rentalIds[0]);
    expect(answer).toMatchObject({ ok: true, late: true });
    const pickedUp = sql(
      `select to_char(picked_up_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from platform.rentals where id = '${o.rentalIds[0]}';`,
    ).out.split(/\s+/).pop()!;
    expect(Date.parse(String(built.request.returned_at))).toBeGreaterThanOrEqual(Date.parse(pickedUp));
  });

  it("on time, in the margin before the grace runs out: the time priced is sent and taken, not late", async () => {
    permissions(false);
    await settings({ deposit_mode: "none" });
    // Due back 25 seconds from now: with no grace (the default since charge
    // rules CR2) it runs out 25 seconds after booking, inside the 30-second
    // margin.
    const o = await book([
      {
        product: own.id,
        start: minutes(-2 * 24 * 60),
        end: new Date(Date.now() + 25_000),
      },
    ]);
    await pickUp(o.orderId);
    const { built, answer } = await sendNow("staff", o.orderId, o.rentalIds[0]);
    expect(built.preview.late).toBe(false);
    expect(built.request.returned_at, "the time priced is sent").toBeDefined();
    expect(answer).toMatchObject({ ok: true, late: false });
    expect(open(o.orderId).map((c) => c.kind)).toEqual(["booking"]);
  });

  // Mark, 3 Dec 2026: a late return whose late time prices at ฿0 (a few
  // hours booked are billed a whole day) is late with no charge stored.
  /** The return's History entry (order_history), as the order page reads it. */
  async function returnEntry(orderId: string, db = staff()) {
    const { data, error } = await db.rpc("order_history", {
      p_tenant_id: shop.id,
      p_order_id: orderId,
    });
    if (error) throw new Error(error.message);
    return (data as unknown as {
      events: { event: string; detail: Record<string, unknown> }[];
    }).events.find((e) => e.event === "return");
  }

  for (const role of ["staff", "owner"] as const)
    it(`late with nothing to pay, by ${role === "staff" ? "staff who may not waive" : "the owner"}: taken, late, no charge stored, History says so`, async () => {
      permissions(false);
      await settings({ deposit_mode: "none" });
      // Three hours booked (billed a whole day), back two hours late.
      const o = await book([{ product: own.id, start: minutes(-300), end: minutes(-120) }]);
      await pickUp(o.orderId);
      const { built, answer } = await sendNow(role, o.orderId, o.rentalIds[0]);
      expect(built.preview).toMatchObject({ late: true, amount: 0 });
      expect(built.request).toMatchObject({ no_late_charge: true });
      expect(built.request).not.toHaveProperty("late_charge");
      expect(built.request).not.toHaveProperty("waive_reason");
      expect(answer).toMatchObject({ ok: true, late: true, charge_id: null });
      expect(charges(o.orderId).map((c) => c.kind)).toEqual(["booking"]);
      const late = sql(
        `select coalesce(late_charged::text, 'null') from platform.rentals where id = '${o.rentalIds[0]}';`,
      ).out.split(/\s+/).pop();
      expect(late).toBe("null");
      expect((await returnEntry(o.orderId))?.detail).toMatchObject({
        late: true,
        with_money: false,
      });
    });

  // Mark, 4 Dec 2026: edit_return_time() takes no_late_charge too, so a
  // return recorded late with nothing to pay can be corrected to another
  // late time with nothing to pay, without a waiver.
  it("edit return time from late with nothing to pay to another late time with nothing to pay: no_late_charge sent, taken by staff who may not waive", async () => {
    permissions(true);
    await settings({ deposit_mode: "none" });
    // Three hours booked (billed a whole day), back two hours late.
    const o = await book([{ product: own.id, start: minutes(-300), end: minutes(-120) }]);
    await pickUp(o.orderId);
    expect((await sendNow("staff", o.orderId, o.rentalIds[0])).answer).toMatchObject({
      ok: true,
      late: true,
    });
    const ctx = await ctxOf(o.orderId, staff());
    // 70 minutes after the end: late (no grace), still in the day paid.
    const built = await editReturnFor(ctx, o.rentalIds[0], minutes(-50), "Typed the wrong time", null);
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview).toMatchObject({ late: true, amount: 0, difference: null });
    expect(built.request).toMatchObject({ no_late_charge: true });
    expect(built.request).not.toHaveProperty("late_charge");
    expect(built.request).not.toHaveProperty("waive_reason");
    const answer = await call("edit_return_time", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: built.request,
    });
    expect(answer).toMatchObject({ ok: true, late: true, charge_id: null });
    expect(charges(o.orderId).map((c) => c.kind)).toEqual(["booking"]);
    permissions(false);
  });

  for (const role of ["staff", "owner"] as const)
    it(`late with something to pay, by ${role}: no charge and no waiver is still late_charge_needed`, async () => {
      permissions(false);
      await settings({ deposit_mode: "none" });
      const o = await book([
        { product: own.id, ...between(-2 * 24 * 60 - 180, -180) },
      ]);
      await pickUp(o.orderId);
      const ctx = await ctxOf(o.orderId);
      const built = await returnFor(ctx, o.rentalIds[0], "now", null, null, nowFor(ctx, o.rentalIds[0]));
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.preview.amount).toBeGreaterThan(0);
      expect(built.request).not.toHaveProperty("no_late_charge");
      const answer = await call(
        "return_rental",
        {
          p_order_id: o.orderId,
          p_rental_id: o.rentalIds[0],
          p_request: { returned_at: built.request.returned_at },
        },
        shop.members[role].db,
      );
      expect(answer).toMatchObject({ ok: false, reason: "late_charge_needed" });
    });
});

describe("thin spots the re-check of PR 106 found", () => {
  let odd: { id: string; units: string[] };
  let scooter: { id: string; units: string[] };
  beforeAll(async () => {
    // ฿333.33 a day: a percentage rounds differently month by month than
    // over the whole booking.
    odd = await vehicle(shop, 10);
    await price(odd.id, 33_333);
    scooter = await vehicle(shop, 10);
    await price(scooter.id, thb(500));
  }, 120_000);

  async function percentCoupon(percentBp: number) {
    await settings({ coupons_enabled: true, deposit_mode: "none" });
    const code = `RECHECK${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
    const { error } = await shop.members.owner.db.rpc("save_coupon", {
      p_tenant_id: shop.id,
      p_coupon: { code, kind: "percent", percent_bp: percentBp, channels: ["staff"] },
    } as never);
    if (error) throw new Error(error.message);
    return code;
  }

  const total = (orderId: string) => open(orderId).reduce((s, c) => s + c.total, 0);
  const couponTaken = (orderId: string) =>
    Number(
      sql(
        `select coalesce(sum(amount), 0) from platform.coupon_redemptions where booking_id = '${orderId}' and released_at is null;`,
      ).out.split(/\s+/).pop(),
    );
  async function payAll(orderId: string) {
    await pay(orderId, (await money(orderId)).balance);
    expect((await money(orderId)).balance).toBe(0);
  }

  it("a long paid booking with a percentage coupon, re-priced: what a booking of the new dates stores, to the satang", async () => {
    const code = await percentCoupon(1500);
    const start = ahead(0);
    const o = await book([{ product: odd.id, start, end: new Date(start.getTime() + 75 * DAY) }], {
      couponCode: code,
    });
    await payAll(o.orderId);
    const newEnd = new Date(start.getTime() + 76 * DAY);
    const built = await repriceBooking(await ctxOf(o.orderId), {
      dates: new Map([[o.rentalIds[0], { start, end: newEnd }]]),
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call("change_rental_dates", {
      p_order_id: o.orderId,
      p_request: {
        rentals: [
          { rental_id: o.rentalIds[0], starts_at: start.toISOString(), ends_at: newEnd.toISOString() },
        ],
        replace: built.repriced.replace,
        priced_as: built.repriced.pricedAs,
        charges: built.repriced.charges,
        ...(built.repriced.couponAmount !== undefined
          ? { coupon_amount: built.repriced.couponAmount }
          : {}),
      },
    });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    // The same booking made fresh (the same dates, so the same calendar
    // months), on another bike of the kind.
    const fresh = await book([{ product: odd.id, start, end: newEnd }], { couponCode: code });
    expect(total(o.orderId)).toBe(total(fresh.orderId));
    expect(couponTaken(o.orderId)).toBe(couponTaken(fresh.orderId));
    expect(couponTaken(o.orderId)).toBeGreaterThan(0);
    // Paid: the month charges stay and the difference is all that is owed.
    expect(open(o.orderId).filter((c) => c.kind === "difference").length).toBeGreaterThan(0);
    // What was paid was the old total: the balance is the new total less it.
    expect((await money(o.orderId)).balance).toBe(total(o.orderId) - built.repriced.was);
  });

  it("a long paid booking with a percentage coupon, re-priced as it stands: no stray minor unit", async () => {
    const code = await percentCoupon(1500);
    const start = ahead(0);
    const o = await book([{ product: odd.id, start, end: new Date(start.getTime() + 75 * DAY) }], {
      couponCode: code,
    });
    await payAll(o.orderId);
    // Its own dates again: the same months, the same price.
    const built = await repriceBooking(await ctxOf(o.orderId), {
      dates: new Map([[o.rentalIds[0], { start, end: new Date(start.getTime() + 75 * DAY) }]]),
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.repriced.total).toBe(built.repriced.was);
    // Nothing to add or give back: no difference charge at all.
    expect(built.repriced.charges).toEqual([]);
  });

  for (const paid of [false, true])
    it(`a swap to a dearer kind re-issues the later months at its price (75 days, ${paid ? "paid" : "unpaid"})`, async () => {
      await settings({ deposit_mode: "none", coupons_enabled: false });
      const start = minutes(-60);
      const o = await book([{ product: bike.id, start, end: new Date(start.getTime() + 75 * DAY) }]);
      await pickUp(o.orderId);
      if (paid) await payAll(o.orderId);
      // The later months (calendar months from the start) at ฿300 a day.
      const before = open(o.orderId).filter((c) => c.kind === "period");
      const days = before.reduce((s, c) => s + c.total, 0) / thb(300);
      expect(before.length).toBe(2);
      const at = nowSent();
      const ctx = await ctxOf(o.orderId);
      const offered = await swapUnitsFor(ctx, o.rentalIds[0], at);
      const other = offered.find((u) => u.productId === scooter.id)!.unitId;
      const built = await swapFor(ctx, o.rentalIds[0], at, {
        unitId: other,
        option: "remainder",
        leftover: "credit",
        repair: false,
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.preview.laterMonths).toBe(2);
      const answer = await call("swap_rental_unit", {
        p_order_id: o.orderId,
        p_rental_id: o.rentalIds[0],
        p_request: built.request,
      });
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      // The same days at ฿500 a day (paid: the old months kept, the
      // difference beside them).
      const later = open(o.orderId).filter((c) => !["booking", "swap"].includes(c.kind));
      expect(later.reduce((s, c) => s + c.total, 0)).toBe(thb(500) * days);
    });

  for (const paid of [false, true])
    it(`cancelling one of two rentals prices only the one left (${paid ? "paid" : "unpaid"})`, async () => {
      await settings({ deposit_mode: "none", coupons_enabled: false });
      const start = ahead(0);
      const end = new Date(start.getTime() + 2 * DAY);
      const o = await book([
        { product: bike.id, start, end },
        { product: scooter.id, start, end },
      ]);
      // ฿300 + ฿500 a day for two days.
      expect(total(o.orderId)).toBe(thb(1600));
      if (paid) await payAll(o.orderId);
      const cancelled = o.rentalIds[1];
      const built = await repriceBooking(await ctxOf(o.orderId), { cancel: [cancelled] });
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.repriced.total).toBe(thb(600));
      const answer = await call("cancel_rental", {
        p_order_id: o.orderId,
        p_rental_id: cancelled,
        p_request: {
          replace: built.repriced.replace,
          priced_as: built.repriced.pricedAs,
          charges: built.repriced.charges,
          ...(built.repriced.couponAmount !== undefined
            ? { coupon_amount: built.repriced.couponAmount }
            : {}),
        },
      });
      expect(answer).toMatchObject({ ok: true });
      expect(total(o.orderId)).toBe(thb(600));
      expect((await money(o.orderId)).balance).toBe(paid ? -thb(1000) : thb(600));
    });
});

// A staff price change on New order (§9.2 answer 8, recorded 2 Dec 2026;
// migration 20261208000100): planStaffBooking() brings the line to the
// price typed by a staff discount, and store_charges() keeps the reason and
// who on every stored line it took something from.
describe("a staff price change on New order (bookAsStaff, as the screen books)", () => {
  type StoredLine = {
    rental_id: string | null;
    amount: number;
    list_price: number | null;
    override_reason: string | null;
    override_by: string | null;
  };
  const linesOf = (orderId: string): StoredLine[] =>
    JSON.parse(
      sql(
        `select coalesce(json_agg(json_build_object('rental_id', l.rental_id, 'amount', l.amount, 'list_price', l.list_price, 'override_reason', l.override_reason, 'override_by', l.override_by) order by c.kind <> 'booking', c.due_at, l.position), '[]')
         from platform.order_lines l join platform.order_charges c on c.id = l.charge_id
         where l.order_id = '${orderId}' and l.kind in ('period', 'extra');`,
      ).out,
    ) as StoredLine[];

  async function bookChanged(
    lines: Line[],
    priceChanges: { line: number; amount: number; reason: string }[],
    db = staff(),
  ) {
    return bookAsStaff(db as unknown as StaffDb, shop.id, {
      channel: "walk_in",
      locationId: shop.locationId,
      customerId: await customer(shop),
      lines: lines.map((l) => ({
        productId: l.product,
        start: l.start,
        end: l.end,
        quantity: l.quantity ?? 1,
      })),
      priceChanges: priceChanges.map((c) => ({ ...c, amount: BigInt(c.amount) })),
      idempotencyKey: randomUUID(),
    });
  }

  it("one bike, two days at ฿300 changed to ฿450: stored at ฿450, list ฿600 kept, the reason and who on the line, in History", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const start = ahead(2);
    const booked = await bookChanged(
      [{ product: bike.id, start, end: new Date(start.getTime() + 2 * DAY) }],
      [{ line: 0, amount: thb(450), reason: " Price match " }],
    );
    if (!booked.ok) throw new Error(JSON.stringify(booked));
    expect(linesOf(booked.booking_id)).toEqual([
      {
        rental_id: booked.lines[0].rental_ids[0],
        amount: thb(450),
        list_price: thb(600),
        override_reason: "Price match",
        override_by: shop.members.staff.id,
      },
    ]);
    expect(open(booked.booking_id).map((c) => c.total)).toEqual([thb(450)]);
    const { data } = await staff().rpc("order_history", {
      p_tenant_id: shop.id,
      p_order_id: booked.booking_id,
    });
    const change = (data as unknown as { events: { event: string; detail: Record<string, unknown> }[] }).events.find(
      (e) => e.event === "price_changed",
    );
    expect(change?.detail).toMatchObject({ reason: "Price match", list_price: thb(600), amount: thb(450) });
  });

  it("with no reason (optional, Mark 4 Dec 2026): stored at the price typed, who changed it kept, no reason; History shows the change", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const start = ahead(3);
    const booked = await bookChanged(
      [{ product: bike.id, start, end: new Date(start.getTime() + DAY) }],
      [{ line: 0, amount: thb(250), reason: "  " }],
    );
    if (!booked.ok) throw new Error(JSON.stringify(booked));
    expect(linesOf(booked.booking_id)[0]).toMatchObject({
      amount: thb(250),
      list_price: thb(300),
      override_reason: null,
      override_by: shop.members.staff.id,
    });
    const { data } = await staff().rpc("order_history", {
      p_tenant_id: shop.id,
      p_order_id: booked.booking_id,
    });
    const change = (data as unknown as { events: { event: string; detail: Record<string, unknown> }[] }).events.find(
      (e) => e.event === "price_changed",
    );
    expect(change?.detail).toMatchObject({ list_price: thb(300), amount: thb(250) });
    expect(change?.detail).not.toHaveProperty("reason");
  });

  it("a line of two bikes: both stored lines carry the reason and come to the price typed", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const start = ahead(4);
    const booked = await bookChanged(
      [{ product: bike.id, start, end: new Date(start.getTime() + DAY), quantity: 2 }],
      [{ line: 0, amount: thb(500), reason: "Two for the price" }],
    );
    if (!booked.ok) throw new Error(JSON.stringify(booked));
    const lines = linesOf(booked.booking_id);
    expect(lines).toHaveLength(2);
    expect(lines.reduce((s, l) => s + l.amount, 0)).toBe(thb(500));
    expect(lines.every((l) => l.override_reason === "Two for the price")).toBe(true);
  });

  it("a 45-day rental (a booking charge and a later month): its months add up to the price typed, the lines it lowered carry the reason", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const start = ahead(6);
    const booked = await bookChanged(
      [{ product: bike.id, start, end: new Date(start.getTime() + 45 * DAY) }],
      [{ line: 0, amount: thb(10_000), reason: "Long stay" }],
    );
    if (!booked.ok) throw new Error(JSON.stringify(booked));
    const kinds = open(booked.booking_id).map((c) => c.kind);
    expect(kinds.sort()).toEqual(["booking", "period"]);
    const lines = linesOf(booked.booking_id);
    expect(lines.reduce((s, l) => s + l.amount, 0)).toBe(thb(10_000));
    expect(open(booked.booking_id).reduce((s, c) => s + c.total, 0)).toBe(thb(10_000));
    // ฿13,500 at list: the first month (30 or 31 days, ฿9,000 or more) is
    // lowered first, so it carries the reason.
    expect(lines[0].override_reason).toBe("Long stay");
    for (const l of lines)
      if (l.override_reason !== null) expect(l.override_by).toBe(shop.members.staff.id);
  });

  it("a price above what the line comes to is a price change too (one-order-page plan, 14.5), up to eleven times it; the same price is none", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const start = ahead(8);
    const lines = [{ product: bike.id, start, end: new Date(start.getTime() + DAY) }];
    const more = await bookChanged(lines, [{ line: 0, amount: thb(301), reason: "More" }]);
    if (!more.ok) throw new Error(JSON.stringify(more));
    expect(linesOf(more.booking_id)[0]).toMatchObject({ amount: thb(301), list_price: thb(300), override_reason: "More" });
    expect(await bookChanged(lines, [{ line: 0, amount: thb(3_300) + 1, reason: "More" }])).toMatchObject({
      ok: false,
      reason: "price_over_limit",
      line: 0,
      // The prices the line was worked out from: New order's pencil stays open on them.
      units: [expect.objectContaining({ per: "day", list: thb(300), count: 1 })],
    });
    const same = await bookChanged(lines, [{ line: 0, amount: thb(300), reason: "Same" }]);
    if (!same.ok) throw new Error(JSON.stringify(same));
    expect(linesOf(same.booking_id)[0]).toMatchObject({ amount: thb(300), override_reason: null });
  });

  it("staff with staff_can_change_price off, past the screen's check: the database refuses it (price_change_not_allowed), nothing booked", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    sql(`update platform.tenants set staff_can_change_price = false where id = '${shop.id}';`);
    try {
      const start = ahead(10);
      const before = sql(`select count(*) from platform.orders where tenant_id = '${shop.id}';`).out;
      await expect(
        bookChanged(
          [{ product: bike.id, start, end: new Date(start.getTime() + DAY) }],
          [{ line: 0, amount: thb(200), reason: "Friend" }],
        ),
      ).rejects.toThrow("price_change_not_allowed");
      expect(sql(`select count(*) from platform.orders where tenant_id = '${shop.id}';`).out).toBe(before);
    } finally {
      sql(`update platform.tenants set staff_can_change_price = true where id = '${shop.id}';`);
    }
  });
});

// Review of PR 106 (recorded for this follow-up): a paid re-price is
// compared with the charges as stored, each rounded on its own
// (mergedCharge()), never with one quote of the whole booking. The coupon
// case killed that mutation; this one is VAT added on top, which rounds per
// month too: ฿300.50 a day makes every month of an odd number of days end
// in half a satang of VAT (31 × 30,050 × 7% = 65,208.5), each rounded up,
// while the whole booking rounds its half once.
describe("a paid re-price with VAT on top (review of PR 106)", () => {
  it("a long paid booking re-priced as it stands: no stray minor unit", async () => {
    const profile = await shop.members.owner.db.rpc("save_tax_profile", {
      p_tenant_id: shop.id,
      p_profile: { name: "VAT 7%", rate_bp: 700 },
    } as never);
    if (profile.error) throw new Error(profile.error.message);
    await settings({
      deposit_mode: "none",
      coupons_enabled: false,
      tax_inclusive: false,
      default_tax_profile_id: profile.data,
    });
    try {
      const halfSatang = await vehicle(shop, 2);
      await price(halfSatang.id, 30_050);
      // 10:00 in Bangkok on 10 March 2027 to 21 June: months of 31, 30, 31
      // and 11 days, three of them odd.
      const start = new Date("2027-03-10T03:00:00.000Z");
      const end = new Date("2027-06-21T03:00:00.000Z");
      const o = await book([{ product: halfSatang.id, start, end }]);
      expect(open(o.orderId).map((c) => c.kind).sort()).toEqual(["booking", "period", "period", "period"]);
      await pay(o.orderId, (await money(o.orderId)).balance);
      expect((await money(o.orderId)).balance).toBe(0);
      const built = await repriceBooking(await ctxOf(o.orderId), {
        dates: new Map([[o.rentalIds[0], { start, end }]]),
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.repriced.total).toBe(built.repriced.was);
      expect(built.repriced.charges).toEqual([]);
    } finally {
      await settings({ tax_inclusive: true, default_tax_profile_id: null });
    }
  });
});

// Assign or change the bike before pickup (the order follow-ups;
// lib/bike-list-read.ts and assign_order_units()): the same product, a free
// bike, no money moved.
describe("assign or change the bike before pickup", () => {
  let model: { id: string; units: string[] };
  let other: { id: string; units: string[] };
  beforeAll(async () => {
    model = await vehicle(shop, 4);
    await price(model.id, thb(300));
    other = await vehicle(shop, 1);
    await price(other.id, thb(300));
  }, 120_000);

  const blockUnit = (rentalId: string) =>
    sql(
      `select b.unit_id from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id
       where r.rental_id = '${rentalId}' and r.state in ('held', 'reserved', 'out');`,
    ).out;

  it("offers the free bikes of the same model at the place (not one booked over the dates), and changes the bike with no money moved", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const start = ahead(20);
    const end = new Date(start.getTime() + 2 * DAY);
    const mine = await book([{ product: model.id, start, end }]);
    const theirs = await book([{ product: model.id, start, end: new Date(start.getTime() + DAY) }]);
    const ctx = await ctxOf(mine.orderId);
    const list = await readOrderBikes(ctx.db, shop.id, { id: mine.rentalIds[0] });
    if (!list.ok) throw new Error(JSON.stringify(list));
    const holding = blockUnit(mine.rentalIds[0]);
    const busy = blockUnit(theirs.rentalIds[0]);
    expect(list.bikes.find((b) => b.current)?.unitId).toBe(holding);
    const offered = list.bikes.filter((b) => b.free && !b.current).map((b) => b.unitId);
    expect(offered).toHaveLength(2);
    expect(offered).not.toContain(holding);
    expect(offered).not.toContain(busy);
    for (const id of offered) expect(model.units).toContain(id);
    const before = charges(mine.orderId);
    const answer = await call("assign_order_units", {
      p_order_id: mine.orderId,
      p_rental_id: mine.rentalIds[0],
      p_unit_ids: [offered[0]],
    });
    expect(answer).toMatchObject({ ok: true });
    expect(blockUnit(mine.rentalIds[0])).toBe(offered[0]);
    expect(charges(mine.orderId)).toEqual(before);
    // The bike another booking holds: unit_taken. Another model's: unit_not_found.
    const taken = await call("assign_order_units", {
      p_order_id: mine.orderId,
      p_rental_id: mine.rentalIds[0],
      p_unit_ids: [busy],
    });
    expect(taken).toMatchObject({ ok: false, reason: "unit_taken" });
    const { error } = await staff().rpc("assign_order_units", {
      p_tenant_id: shop.id,
      p_order_id: mine.orderId,
      p_rental_id: mine.rentalIds[0],
      p_unit_ids: [other.units[0]],
    } as never);
    expect(error?.message).toBe("unit_not_found");
    expect(blockUnit(mine.rentalIds[0])).toBe(offered[0]);
  });

  it("a rental out with its bike is not assignable here (a swap is)", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const o = await book([{ product: model.id, start: minutes(-60), end: minutes(24 * 60) }]);
    await pickUp(o.orderId);
    expect(await readOrderBikes((await ctxOf(o.orderId)).db, shop.id, { id: o.rentalIds[0] })).toEqual({
      ok: false,
      reason: "not_assignable",
    });
  });
});

// A staff price change survives a re-price as the same percentage off
// (Mark, 4 Dec 2026; review of PR 110, S1): ฿600 changed to ฿450 is 25%
// off, and a date change or another rental's cancel re-prices the line at
// 25% off its new price, still a price change (carried), kept by whoever
// made it. Staff without staff_can_change_price may carry it, never create
// one or change its percentage, by any path.
describe("a price change kept through a re-price (S1)", () => {
  type Carried = {
    rental_id: string;
    amount: number;
    override_by: string | null;
    override_reason: string | null;
    price_change_num: number | null;
    price_change_den: number | null;
    price_change_carried: boolean;
  };
  /** The period and extra lines on the order's open charges. */
  const openLines = (orderId: string): Carried[] =>
    JSON.parse(
      sql(
        `select coalesce(json_agg(json_build_object('rental_id', l.rental_id, 'amount', l.amount, 'override_by', l.override_by, 'override_reason', l.override_reason, 'price_change_num', l.price_change_num, 'price_change_den', l.price_change_den, 'price_change_carried', l.price_change_carried) order by c.kind <> 'booking', c.due_at, l.position), '[]')
         from platform.order_lines l join platform.order_charges c on c.id = l.charge_id
         where l.order_id = '${orderId}' and c.status = 'open' and l.kind in ('period', 'extra');`,
      ).out,
    ) as Carried[];
  const changePrice = (on: boolean) =>
    sql(`update platform.tenants set staff_can_change_price = ${on} where id = '${shop.id}';`);

  /** Booked by the owner, line `line` changed to `amount` (with why). */
  async function bookChangedByOwner(
    lines: Line[],
    change: { line: number; amount: number; reason?: string },
    couponCode?: string,
  ) {
    const answer = await bookAsStaff(shop.members.owner.db as unknown as StaffDb, shop.id, {
      channel: "walk_in",
      locationId: shop.locationId,
      customerId: await customer(shop),
      lines: lines.map((l) => ({
        productId: l.product,
        start: l.start,
        end: l.end,
        quantity: l.quantity ?? 1,
      })),
      ...(couponCode ? { couponCode } : {}),
      priceChanges: [
        { line: change.line, amount: BigInt(change.amount), reason: change.reason ?? "" },
      ],
      idempotencyKey: randomUUID(),
    });
    if (!answer.ok) throw new Error(`book: ${JSON.stringify(answer)}`);
    return { orderId: answer.booking_id, rentalIds: answer.lines.flatMap((l) => l.rental_ids) };
  }

  /** change_rental_dates as staff (who may not change a price), as the Change dates dialog sends it. */
  async function moveAsStaff(
    orderId: string,
    rentalId: string,
    start: Date,
    end: Date,
    edit?: (req: Record<string, unknown>) => void,
    choice?: PriceChoice,
    db = staff(),
  ) {
    const built = await repriceBooking(await ctxOf(orderId, db), {
      dates: new Map([[rentalId, { start, end }]]),
      ...(choice ? { priceChoice: new Map([[rentalId, choice]]) } : {}),
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const request: Record<string, unknown> = {
      rentals: [{ rental_id: rentalId, starts_at: start.toISOString(), ends_at: end.toISOString() }],
      replace: built.repriced.replace,
      priced_as: built.repriced.pricedAs,
      charges: built.repriced.charges,
      ...(built.repriced.couponAmount !== undefined ? { coupon_amount: built.repriced.couponAmount } : {}),
    };
    edit?.(request);
    const { data, error } = await db.rpc("change_rental_dates", {
      p_tenant_id: shop.id,
      p_order_id: orderId,
      p_request: request,
    } as never);
    return { built, data: data as unknown as { ok: boolean; reason?: string } | null, error };
  }

  beforeAll(() => changePrice(false));
  afterAll(() => changePrice(true));

  it("Proof 1: one bike, two days, ฿600 changed to ฿450 by the owner; staff move it a day, the same length: still ฿450, a price change kept, nothing lost; History says so", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const start = OWN_DAY;
    const o = await bookChangedByOwner(
      [{ product: await freshBike(), start, end: new Date(start.getTime() + 2 * DAY) }],
      { line: 0, amount: thb(450), reason: "Returning customer" },
    );
    expect(openLines(o.orderId)[0]).toMatchObject({ amount: thb(450), price_change_carried: false });
    const moved = await moveAsStaff(
      o.orderId,
      o.rentalIds[0],
      new Date(start.getTime() + DAY),
      new Date(start.getTime() + 3 * DAY),
    );
    expect(moved.error, moved.error?.message).toBeNull();
    expect(moved.data, JSON.stringify(moved.data)).toMatchObject({ ok: true });
    const [line] = openLines(o.orderId);
    expect(line).toMatchObject({
      rental_id: o.rentalIds[0],
      amount: thb(450),
      override_by: shop.members.owner.id,
      override_reason: "Returning customer",
      price_change_carried: true,
    });
    expect(open(o.orderId).reduce((s, c) => s + c.total, 0)).toBe(thb(450));
    const { data } = await staff().rpc("order_history", { p_tenant_id: shop.id, p_order_id: o.orderId });
    const events = (data as unknown as { events: { event: string; detail: Record<string, unknown> }[] })
      .events;
    const kept = events.find((e) => e.event === "price_change_kept");
    // The change itself is listed once (the owner's); the re-price only kept it.
    expect(events.filter((e) => e.event === "price_changed")).toHaveLength(1);
    // Said once for the re-price, by whoever made it (the staff member).
    expect(kept?.detail).toMatchObject({ percent_bp: 2500 });
    expect(events.filter((e) => e.event === "price_change_kept")).toHaveLength(1);
  });

  // Fable's review of PR 136: the change in force after the price came back
  // (A→B→A), in the app (changesToCarry()) and in the database
  // (price_change_rules_for()) alike. Before, both counted every line as
  // taken back: the app dropped the owner's change on the next re-price and
  // the database had no change to check a carried one against.
  it("after the price came back (2 days at ฿450 paid, 3 days paid, 2 days again with the ฿225 refunded, the change kept): 3 days again carries the owner's 25% off, and the database takes it", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const start = OWN_DAY;
    const twoDays = new Date(start.getTime() + 2 * DAY);
    const o = await bookChangedByOwner(
      [{ product: await freshBike(), start, end: twoDays }],
      { line: 0, amount: thb(450), reason: "Returning customer" },
    );
    await pay(o.orderId, thb(450));
    const longer = await moveAsStaff(o.orderId, o.rentalIds[0], start, new Date(start.getTime() + 3 * DAY));
    expect(longer.error, longer.error?.message).toBeNull();
    expect(longer.data, JSON.stringify(longer.data)).toMatchObject({ ok: true });
    await pay(o.orderId, thb(225));
    const back = await moveAsStaff(o.orderId, o.rentalIds[0], start, twoDays, undefined, "keep");
    expect(back.error, back.error?.message).toBeNull();
    expect(back.data, JSON.stringify(back.data)).toMatchObject({ ok: true });
    expect(open(o.orderId).map((c) => [c.kind, c.total])).toEqual([
      ["booking", thb(450)],
      ["difference", thb(225)],
      ["difference", -thb(225)],
    ]);
    // The ฿225 given back: the −฿225 now holds money, so the next re-price
    // keeps all three charges and the database reads the change in force
    // from their lines (without money it would be voided first).
    expect(
      await call(
        "record_refund",
        {
          p_refund: {
            order_id: o.orderId,
            amount: thb(225),
            method: "cash",
            received_at: new Date().toISOString(),
            idempotency_key: randomUUID(),
          },
        },
        shop.members.owner.db,
      ),
      "record_refund",
    ).toMatchObject({ ok: true });

    // Three days again (฿900): the app carries the owner's 25% off (฿675,
    // a ฿225 difference with a carried line), and the database takes it:
    // price_change_rules_for() finds the same change in force. Before, the
    // app dropped it (฿900, a ฿450 difference, no permission asked).
    const moved = await moveAsStaff(o.orderId, o.rentalIds[0], start, new Date(start.getTime() + 3 * DAY));
    expect(moved.error, moved.error?.message).toBeNull();
    expect(moved.data, JSON.stringify(moved.data)).toMatchObject({ ok: true });
    expect(open(o.orderId).reduce((s, c) => s + c.total, 0)).toBe(thb(675));
    const newest = JSON.parse(
      sql(
        `select json_build_object('total', c.total, 'amount', l.amount, 'carried', l.price_change_carried, 'by', l.override_by, 'reason', l.override_reason)
         from platform.order_charges c join platform.order_lines l on l.charge_id = c.id and l.kind = 'period'
         where c.order_id = '${o.orderId}' and c.status = 'open' order by c.seq desc limit 1;`,
      ).out,
    );
    expect(newest).toEqual({
      total: thb(225),
      amount: thb(675),
      carried: true,
      by: shop.members.owner.id,
      reason: "Returning customer",
    });
  });

  it("Proof 2: two bikes, one changed to ฿450; staff cancel the other: the changed one stays 25% off", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const start = ahead(31);
    const end = new Date(start.getTime() + 2 * DAY);
    const o = await bookChangedByOwner(
      [
        { product: bike.id, start, end },
        { product: bike.id, start, end },
      ],
      { line: 0, amount: thb(450) },
    );
    const built = await repriceBooking(await ctxOf(o.orderId), { cancel: [o.rentalIds[1]] });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call("cancel_rental", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[1],
      p_request: { replace: built.repriced.replace, charges: built.repriced.charges, priced_as: built.repriced.pricedAs },
    });
    expect(answer).toMatchObject({ ok: true });
    expect(openLines(o.orderId)).toEqual([
      expect.objectContaining({
        rental_id: o.rentalIds[0],
        amount: thb(450),
        override_by: shop.members.owner.id,
        override_reason: null,
        price_change_carried: true,
      }),
    ]);
  });

  it("a longer date change scales the price at 25% off (four days, ฿1,200 → ฿900)", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const start = OWN_DAY;
    const o = await bookChangedByOwner(
      [{ product: await freshBike(), start, end: new Date(start.getTime() + 2 * DAY) }],
      { line: 0, amount: thb(450) },
    );
    const moved = await moveAsStaff(o.orderId, o.rentalIds[0], start, new Date(start.getTime() + 4 * DAY));
    expect(moved.data, JSON.stringify(moved.data)).toMatchObject({ ok: true });
    expect(openLines(o.orderId)[0]).toMatchObject({ amount: thb(900), price_change_carried: true });
  });

  it("a 45-day rental changed by a third, moved by staff: every month 1/3 off its new price, each marked", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const start = OWN_DAY;
    const end = new Date(start.getTime() + 45 * DAY);
    const o = await bookChangedByOwner([{ product: await freshBike(), start, end }], { line: 0, amount: thb(9000) });
    // ฿13,500 at list, ฿9,000 typed: 4,500/13,500 off.
    const moved = await moveAsStaff(o.orderId, o.rentalIds[0], new Date(start.getTime() + DAY), new Date(end.getTime() + DAY));
    expect(moved.data, JSON.stringify(moved)).toMatchObject({ ok: true });
    const lines = openLines(o.orderId);
    expect(lines.length).toBeGreaterThanOrEqual(2);
    for (const l of lines) expect(l).toMatchObject({ price_change_carried: true, override_by: shop.members.owner.id });
    expect(lines.reduce((s, l) => s + l.amount, 0)).toBe(thb(9000));
  });

  it("a swap to another model re-issues a changed long rental's later months at the new bike's list price, nothing carried (one-order-page plan, 14.9), by staff who may not change a price", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const dearer = await vehicle(shop, 2);
    await price(dearer.id, thb(500));
    const start = minutes(-60);
    const end = new Date(start.getTime() + 75 * DAY);
    // 75 days at ฿300 (฿22,500) changed to ฿5,000: ฿17,500 off, more than
    // the first month holds, so a later month holds part of the change
    // (an amount change is placed month by month, as on New order). Until
    // 20270101003770 a swap to another model carried it: 7/9 off.
    const o = await bookChangedByOwner([{ product: bike.id, start, end }], {
      line: 0,
      amount: thb(5_000),
    });
    await pickUp(o.orderId);
    const at = nowSent();
    const ctx = await ctxOf(o.orderId);
    const other = (await swapUnitsFor(ctx, o.rentalIds[0], at)).find(
      (u) => u.productId === dearer.id,
    )!.unitId;
    const built = await swapFor(ctx, o.rentalIds[0], at, {
      unitId: other,
      option: "remainder",
      leftover: "credit",
      repair: false,
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call("swap_rental_unit", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: built.request,
    });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    const later = JSON.parse(
      sql(
        `select coalesce(json_agg(json_build_object('amount', l.amount, 'days', round(extract(epoch from l.period_end - l.period_start) / 86400), 'by', l.override_by, 'carried', l.price_change_carried)), '[]')
         from platform.order_lines l join platform.order_charges c on c.id = l.charge_id
         where l.order_id = '${o.orderId}' and c.status = 'open' and c.kind = 'period' and l.kind = 'period';`,
      ).out,
    ) as { amount: number; days: number; by: string | null; carried: boolean }[];
    expect(later.length).toBeGreaterThanOrEqual(2);
    for (const l of later)
      expect(l).toMatchObject({ amount: thb(500) * l.days, by: null, carried: false });
  });

  // ---- Mark's decisions, 4 Dec 2026 (re-check of PR 110) ----

  /** What every charge of the order that is not void comes to. */
  const live = (orderId: string) =>
    Number(
      sql(
        `select coalesce(sum(total), 0) from platform.order_charges where order_id = '${orderId}' and status <> 'void';`,
      ).out.split(/\s+/).pop(),
    );
  /** What `product` comes to at list from `start` to `end` (nothing booked). */
  async function listFor(product: string, start: Date, end: Date) {
    const plan = await planStaffBooking(staff() as unknown as StaffDb, shop.id, {
      channel: "walk_in",
      locationId: shop.locationId,
      customerId: null,
      lines: [{ productId: product, start, end, quantity: 1 }],
    });
    if (!plan.ok) throw new Error(JSON.stringify(plan));
    return plan.priced.reduce((sum, c) => sum + Number(c.quote.totals.total), 0);
  }
  /** The reviewer's rental: 75 days at ฿300 (฿22,500) changed to ฿5,000 by the owner. */
  async function reviewersRental(start: Date, product = bike.id) {
    const end = new Date(start.getTime() + 75 * DAY);
    const o = await bookChangedByOwner([{ product, start, end }], {
      line: 0,
      amount: thb(5_000),
      reason: "Long stay",
    });
    return { ...o, start, end, product };
  }
  /** return_early as `db`, as the Return early dialog sends it. */
  async function returnEarlyAs(
    orderId: string,
    rentalId: string,
    choice: PriceChoice | undefined,
    db = staff(),
  ) {
    const built = await earlyReturnFor(await ctxOf(orderId, db), rentalId, nowSent(), "credit", choice);
    if (!built.ok) throw new Error(JSON.stringify(built));
    const { data, error } = await db.rpc("return_early", {
      p_tenant_id: shop.id,
      p_order_id: orderId,
      p_rental_id: rentalId,
      p_request: built.request,
    } as never);
    return { built, data: data as unknown as { ok: boolean; reason?: string } | null, error };
  }

  it("decision 1: ฿22,500 → ฿5,000 is billed month by month at the same 77.78% off (the last month taking the rounding), and shown as one line", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const o = await reviewersRental(ahead(60));
    const months = openLines(o.orderId);
    expect(months.length).toBe(3);
    expect(months.reduce((s, l) => s + l.amount, 0)).toBe(thb(5_000));
    // Each month but the last pays 2/9 of its list (rounded half up); none is free; larger first.
    const lists = JSON.parse(
      sql(
        `select json_agg(l.list_price order by c.kind <> 'booking', c.due_at) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.order_id = '${o.orderId}' and l.kind = 'period';`,
      ).out,
    ) as number[];
    for (let i = 0; i < months.length - 1; i++)
      expect(months[i].amount).toBe(lists[i] - Math.round((lists[i] * 17_500) / 22_500));
    for (const m of months) expect(m.amount).toBeGreaterThan(0);
    expect(months[0].amount).toBeGreaterThanOrEqual(months[2].amount);
    // The order page: one line for the whole rental.
    const { data } = await staff().rpc("order_view", { p_tenant_id: shop.id, p_order_id: o.orderId });
    const view = orderViewFrom(data as never, new Date());
    const periods = view.rentals[0].lines.filter((l) => l.kind === "period");
    expect(periods).toHaveLength(1);
    expect(periods[0]).toMatchObject({ amount: thb(5_000), listPrice: thb(22_500) });
  });

  for (const [choice, label] of [
    ["recalculate", "(1) recalculated: the days used at the standard price"],
    ["keep", "(2) kept: the days used at the same 77.78% off"],
  ] as const)
    it(`decision 2, returned early after a month by staff without change_price, ${label}`, async () => {
      await settings({ deposit_mode: "none", coupons_enabled: false, leftover_options: undefined });
      const o = await reviewersRental(minutes(-31 * 24 * 60));
      await pickUp(o.orderId);
      const at = nowSent();
      const usedList = await listFor(bike.id, o.start, at);
      const back = await returnEarlyAs(o.orderId, o.rentalIds[0], choice);
      expect(back.error, back.error?.message).toBeNull();
      expect(back.data, JSON.stringify(back.data)).toMatchObject({ ok: true });
      if (choice === "recalculate") expect(live(o.orderId)).toBe(usedList);
      else expect(Math.abs(live(o.orderId) - (usedList * 5_000) / 22_500)).toBeLessThanOrEqual(3);
      const { data } = await staff().rpc("order_history", { p_tenant_id: shop.id, p_order_id: o.orderId });
      const events = (data as unknown as { events: { event: string; by: string | null }[] }).events;
      const said = events.find(
        (e) => e.event === (choice === "recalculate" ? "price_change_dropped" : "price_change_kept"),
      );
      expect(said?.by, JSON.stringify(events.map((e) => e.event))).toBe(
        sql(`select name from public.profiles where id = '${shop.members.staff.id}';`).out,
      );
    });

  it("decision 2 (3): a new price for the days used by the owner is taken; staff without change_price are refused, by the dialog's request or a direct call", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const o = await reviewersRental(minutes(-31 * 24 * 60));
    await pickUp(o.orderId);
    const refused = await returnEarlyAs(o.orderId, o.rentalIds[0], { amount: thb(4_000), reason: "" });
    expect(refused.error?.message ?? refused.data?.reason).toBe("price_change_not_allowed");
    // No choice at all: asked for one.
    const built = await earlyReturnFor(await ctxOf(o.orderId), o.rentalIds[0], nowSent(), "credit");
    if (!built.ok) throw new Error(JSON.stringify(built));
    const { price_change: _, charges: __, ...bare } = built.request;
    void _;
    void __;
    const asked = await staff().rpc("return_early", {
      p_tenant_id: shop.id,
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: bare,
    } as never);
    expect((asked.data as unknown as { reason?: string }).reason).toBe("price_change_choice_needed");
    const owner = await returnEarlyAs(
      o.orderId,
      o.rentalIds[0],
      { amount: thb(4_000), reason: "Regular" },
      shop.members.owner.db,
    );
    expect(owner.data, JSON.stringify(owner)).toMatchObject({ ok: true });
    expect(live(o.orderId)).toBe(thb(4_000));
  });

  it("decision 2, a shortening date change (75 to 40 days, before pickup): recalculate by default, keep, or a new price (owner only)", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const shorter = async (choice: PriceChoice | undefined, db = staff()) => {
      const o = await reviewersRental(ahead(70));
      const end = new Date(o.start.getTime() + 40 * DAY);
      const moved = await moveAsStaff(o.orderId, o.rentalIds[0], o.start, end, undefined, choice, db);
      return { o, end, moved };
    };
    const recalc = await shorter(undefined);
    expect(recalc.moved.data, JSON.stringify(recalc.moved)).toMatchObject({ ok: true });
    expect(recalc.moved.built.repriced.special?.[0]).toMatchObject({ amount: thb(5_000), days: 75, percentBp: 7778 });
    const list40 = await listFor(bike.id, recalc.o.start, recalc.end);
    expect(live(recalc.o.orderId)).toBe(list40);
    expect(openLines(recalc.o.orderId).every((l) => l.override_by === null)).toBe(true);
    const keep = await shorter("keep");
    expect(keep.moved.data).toMatchObject({ ok: true });
    expect(Math.abs(live(keep.o.orderId) - (list40 * 5_000) / 22_500)).toBeLessThanOrEqual(3);
    const staffNew = await shorter({ amount: thb(3_000), reason: "" });
    expect(staffNew.moved.error?.message ?? staffNew.moved.data?.reason).toBe("price_change_not_allowed");
    const ownerNew = await shorter({ amount: thb(3_000), reason: "New deal" }, shop.members.owner.db);
    expect(ownerNew.moved.data).toMatchObject({ ok: true });
    expect(live(ownerNew.o.orderId)).toBe(thb(3_000));
  });

  it("decision 2, longer: an extension carries the same % off without asking (2 days ฿600 → ฿450, one more day ฿225)", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const start = minutes(-60);
    const o = await bookChangedByOwner(
      [{ product: await freshBike(), start, end: new Date(start.getTime() + 2 * DAY) }],
      { line: 0, amount: thb(450) },
    );
    await pickUp(o.orderId);
    const built = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(start.getTime() + 3 * DAY));
    if (!built.ok) throw new Error(JSON.stringify(built));
    expect(built.preview.total).toBe(thb(225));
    const answer = await call("extend_rental", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: built.request,
    });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    const ext = openLines(o.orderId).filter((l) => l.price_change_carried);
    expect(ext).toHaveLength(1);
    expect(ext[0]).toMatchObject({ amount: thb(225), override_by: shop.members.owner.id });
    // An extension that drops it (sent at list) is refused for staff.
    const plainExt = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(start.getTime() + 4 * DAY));
    if (!plainExt.ok) throw new Error(JSON.stringify(plainExt));
    for (const c of plainExt.request.charges as unknown as { lines: Record<string, unknown>[] }[])
      for (const l of c.lines) {
        delete l.price_change_carried;
        delete l.price_change_off;
      }
    const dropped = await staff().rpc("extend_rental", {
      p_tenant_id: shop.id,
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: plainExt.request,
    } as never);
    expect(dropped.error?.message ?? (dropped.data as unknown as { reason?: string }).reason).toMatch(
      /price_change_not_allowed|invalid_charge/,
    );
  });

  for (const when of ["on day 1", "mid-rental"] as const)
    it(`decision 3: a swap to another bike of the same model ${when} changes only the vehicle; every charge and the ฿5,000 stay (another model at the same price no longer: typed-price-swap.test.ts)`, async () => {
      await settings({ deposit_mode: "none", coupons_enabled: false });
      const twin = { id: await freshBike(2) };
      const o = await reviewersRental(when === "on day 1" ? minutes(-60) : minutes(-31 * 24 * 60), twin.id);
      await pickUp(o.orderId);
      const before = sql(
        `select json_agg(json_build_object('id', id, 'total', total, 'status', status) order by id) from platform.order_charges where order_id = '${o.orderId}';`,
      ).out;
      const at = nowSent();
      const ctx = await ctxOf(o.orderId);
      const other = (await swapUnitsFor(ctx, o.rentalIds[0], at)).find((u) => u.productId === twin.id)!.unitId;
      const built = await swapFor(ctx, o.rentalIds[0], at, {
        unitId: other,
        option: "remainder",
        leftover: "credit",
        repair: false,
      });
      if (!built.ok) throw new Error(JSON.stringify(built));
      expect(built.preview.samePrice).toBe(true);
      expect(built.request).toMatchObject({ same_price: true });
      expect(built.request).not.toHaveProperty("charge");
      const answer = await call("swap_rental_unit", {
        p_order_id: o.orderId,
        p_rental_id: o.rentalIds[0],
        p_request: built.request,
      });
      expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
      expect(
        sql(
          `select json_agg(json_build_object('id', id, 'total', total, 'status', status) order by id) from platform.order_charges where order_id = '${o.orderId}';`,
        ).out,
      ).toBe(before);
      expect(live(o.orderId)).toBe(thb(5_000));
    });

  for (const [kind, perDay] of [
    ["dearer", 500],
    ["cheaper", 200],
  ] as const)
    for (const keepDiscount of [true, false])
      it(`decision 4, changed by the one-order-page plan (14.9): a ${kind} swap to another model carries nothing: the swap charge and the later months at its list price (keep-discount ${keepDiscount ? "on" : "off"})`, async () => {
        await settings({ deposit_mode: "none", coupons_enabled: false });
        sql(
          `update platform.pricing_settings set swap_keep_discount = ${keepDiscount} where tenant_id = '${shop.id}';`,
        );
        const other = await vehicle(shop, 1);
        await price(other.id, thb(perDay));
        const o = await reviewersRental(minutes(-60));
        await pickUp(o.orderId);
        const at = nowSent();
        const ctx = await ctxOf(o.orderId);
        const unit = (await swapUnitsFor(ctx, o.rentalIds[0], at)).find((u) => u.productId === other.id)!.unitId;
        const built = await swapFor(ctx, o.rentalIds[0], at, {
          unitId: unit,
          option: "remainder",
          leftover: "credit",
          repair: false,
        });
        if (!built.ok) throw new Error(JSON.stringify(built));
        expect(built.preview.samePrice).toBeFalsy();
        const answer = await call("swap_rental_unit", {
          p_order_id: o.orderId,
          p_rental_id: o.rentalIds[0],
          p_request: built.request,
        });
        expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
        const fresh = JSON.parse(
          sql(
            `select coalesce(json_agg(json_build_object('kind', c.kind, 'amount', l.amount, 'list', l.list_price, 'by', l.override_by, 'carried', l.price_change_carried)), '[]') from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.order_id = '${o.orderId}' and c.status <> 'void' and l.kind = 'period' and l.product_id = '${other.id}';`,
          ).out,
        ) as { kind: string; amount: number; list: number; by: string | null; carried: boolean }[];
        expect(fresh.some((l) => l.kind === "swap")).toBe(true);
        expect(fresh.filter((l) => l.kind === "period").length).toBeGreaterThanOrEqual(1);
        for (const l of fresh) {
          expect(l).toMatchObject({ amount: l.list, by: null, carried: false });
          expect(l.amount).toBeGreaterThan(0);
        }
        // One line in History that the price ended, not one per charge.
        const said = (action: string) =>
          Number(
            sql(
              `select count(*) from platform.audit_events where entity_id = '${o.orderId}' and action = '${action}';`,
            ).out,
          );
        expect([said("price_change_dropped"), said("price_change_kept")]).toEqual([1, 0]);
      });

  it("minors: an owner can't carry a change dropped earlier; two changes on one rental, the latest is carried; a carried line with its own ratio, or new and carried at once, is refused", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    // Dropped (shortened, recalculated), then "kept" by the owner by hand.
    const o = await reviewersRental(OWN_DAY, await freshBike());
    const end40 = new Date(o.start.getTime() + 40 * DAY);
    const shortened = await moveAsStaff(o.orderId, o.rentalIds[0], o.start, end40);
    expect(shortened.data, JSON.stringify(shortened)).toMatchObject({ ok: true });
    const forged = await moveAsStaff(
      o.orderId,
      o.rentalIds[0],
      o.start,
      new Date(o.start.getTime() + 41 * DAY),
      (req) => {
        const l = (req.charges as { lines: Record<string, unknown>[] }[])[0].lines[0];
        l.price_change_carried = true;
        l.price_change_off = "0";
      },
      undefined,
      shop.members.owner.db,
    );
    expect(forged.error?.message ?? forged.data?.reason).toBe("invalid_charge");
    // Two changes: 25% by the owner at booking, then 50% by the owner on a
    // shortening date change; staff then move it: 50% carried.
    const start = OWN_DAY;
    const two = await bookChangedByOwner(
      [{ product: await freshBike(), start, end: new Date(start.getTime() + 4 * DAY) }],
      { line: 0, amount: thb(900) },
    );
    expect(
      (
        await moveAsStaff(two.orderId, two.rentalIds[0], start, new Date(start.getTime() + 2 * DAY), undefined, {
          amount: thb(300),
          reason: "Half",
        }, shop.members.owner.db)
      ).data,
    ).toMatchObject({ ok: true });
    const moved = await moveAsStaff(
      two.orderId,
      two.rentalIds[0],
      new Date(start.getTime() + DAY),
      new Date(start.getTime() + 3 * DAY),
    );
    expect(moved.data, JSON.stringify(moved)).toMatchObject({ ok: true });
    expect(openLines(two.orderId)[0]).toMatchObject({ amount: thb(300), price_change_carried: true });
    // A carried line with a ratio of its own, or marked new and carried.
    for (const extra of [
      { price_change_num: 1, price_change_den: 2 },
      { price_changed: true, price_change_num: 1, price_change_den: 2 },
    ]) {
      const sent = await moveAsStaff(
        two.orderId,
        two.rentalIds[0],
        new Date(start.getTime() + 2 * DAY),
        new Date(start.getTime() + 4 * DAY),
        (req) => Object.assign((req.charges as { lines: Record<string, unknown>[] }[])[0].lines[0], extra),
        undefined,
        shop.members.owner.db,
      );
      expect(sent.error?.message, JSON.stringify(extra)).toBe("invalid_charge");
    }
  });

  it("decision 4, a short rental (no later months), changed by the one-order-page plan (14.9): a dearer swap to another model is at its list price", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const dearer = await vehicle(shop, 1);
    await price(dearer.id, thb(500));
    const start = minutes(-60);
    const o = await bookChangedByOwner(
      [{ product: bike.id, start, end: new Date(start.getTime() + 3 * DAY) }],
      { line: 0, amount: thb(675) },
    );
    await pickUp(o.orderId);
    const at = nowSent();
    const ctx = await ctxOf(o.orderId);
    const unit = (await swapUnitsFor(ctx, o.rentalIds[0], at)).find((u) => u.productId === dearer.id)!.unitId;
    const built = await swapFor(ctx, o.rentalIds[0], at, {
      unitId: unit,
      option: "remainder",
      leftover: "credit",
      repair: false,
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call("swap_rental_unit", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: built.request,
    });
    expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
    const swapLine = JSON.parse(
      sql(
        `select json_build_object('amount', l.amount, 'carried', l.price_change_carried, 'by', l.override_by) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.order_id = '${o.orderId}' and c.kind = 'swap' and l.kind = 'period';`,
      ).out,
    ) as { amount: number; carried: boolean; by: string | null };
    expect(swapLine).toEqual({ amount: thb(1_000), carried: false, by: null });
  });

  it("two changes on the charges a re-price replaces (a paid charge kept, the newer change beside it): the latest is carried", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const start = OWN_DAY;
    const o = await bookChangedByOwner(
      [{ product: await freshBike(), start, end: new Date(start.getTime() + 4 * DAY) }],
      { line: 0, amount: thb(900) },
    );
    await pay(o.orderId, thb(900));
    // The owner sets a new price on a shorter rental: the paid charge stays,
    // a difference beside it holds the newer change (50% off).
    expect(
      (
        await moveAsStaff(
          o.orderId,
          o.rentalIds[0],
          start,
          new Date(start.getTime() + 2 * DAY),
          undefined,
          { amount: thb(300), reason: "Half" },
          shop.members.owner.db,
        )
      ).data,
    ).toMatchObject({ ok: true });
    // Staff move it a day: both charges replaced; 50% carried, not 25%.
    const moved = await moveAsStaff(
      o.orderId,
      o.rentalIds[0],
      new Date(start.getTime() + DAY),
      new Date(start.getTime() + 3 * DAY),
    );
    expect(moved.data, JSON.stringify(moved)).toMatchObject({ ok: true });
    expect(live(o.orderId)).toBe(thb(300));
  });

  // ---- Re-check of PR 110 at c1d3396 (Mark's decisions of 4 Dec 2026) ----

  /** History's events, newest last. */
  async function historyOf(orderId: string) {
    const { data } = await staff().rpc("order_history", { p_tenant_id: shop.id, p_order_id: orderId });
    return (data as unknown as { events: { event: string; by: string | null; detail: Record<string, unknown> }[] })
      .events;
  }
  const revertReturn = (orderId: string, rentalId: string, db = shop.members.owner.db) =>
    db.rpc("revert_return", { p_tenant_id: shop.id, p_order_id: orderId, p_rental_id: rentalId } as never);

  it("S1: a dropped special price stays dropped (paid booking): the extension at list, nothing kept, and Return early offers no special price, its credit no more than what is billed", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const start = minutes(-60);
    // Owner: 4 days, ฿1,200 changed to ฿600, paid.
    const o = await bookChangedByOwner(
      [{ product: await freshBike(), start, end: new Date(start.getTime() + 4 * DAY) }],
      { line: 0, amount: thb(600) },
    );
    await pay(o.orderId, thb(600));
    // Staff shorten to 3 days, Recalculate: ฿900.
    const shortened = await moveAsStaff(o.orderId, o.rentalIds[0], start, new Date(start.getTime() + 3 * DAY));
    expect(shortened.data, JSON.stringify(shortened)).toMatchObject({ ok: true });
    expect(live(o.orderId)).toBe(thb(900));
    expect((await historyOf(o.orderId)).some((e) => e.event === "price_change_dropped")).toBe(true);
    await pickUp(o.orderId);
    // Staff extend a day: ฿300 at list, no change carried, nothing "kept".
    const ext = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(start.getTime() + 4 * DAY));
    if (!ext.ok) throw new Error(JSON.stringify(ext));
    expect(ext.preview.total).toBe(thb(300));
    const extended = await call("extend_rental", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: ext.request,
    });
    expect(extended, JSON.stringify(extended)).toMatchObject({ ok: true });
    expect(openLines(o.orderId).some((l) => l.price_change_carried)).toBe(false);
    expect((await historyOf(o.orderId)).some((e) => e.event === "price_change_kept")).toBe(false);
    // Return early: no special price to ask about; the credit is the unused
    // part of what is billed (฿1,200 now), never more than ฿900 (a day used).
    const early = await earlyReturnFor(await ctxOf(o.orderId), o.rentalIds[0], nowSent(), "credit");
    if (!early.ok) throw new Error(JSON.stringify(early));
    expect(early.preview.special).toBeUndefined();
    expect(live(o.orderId)).toBe(thb(1_200));
    expect(early.preview.credit).toBeLessThanOrEqual(thb(900));
  });

  for (const choice of ["recalculate", "new", "keep"] as const)
    it(`S2: reverting an early return (${choice}) restores the special price whole: ฿5,000, three months at 77.78% off`, async () => {
      await settings({ deposit_mode: "none", coupons_enabled: false });
      const o = await reviewersRental(minutes(-31 * 24 * 60), await freshBike());
      await pickUp(o.orderId);
      const before = openLines(o.orderId).map((l) => l.amount);
      const back = await returnEarlyAs(
        o.orderId,
        o.rentalIds[0],
        choice === "new" ? { amount: thb(4_000), reason: "" } : choice,
        shop.members.owner.db,
      );
      expect(back.data, JSON.stringify(back)).toMatchObject({ ok: true });
      if (choice === "recalculate") expect(live(o.orderId)).toBe(await listFor(o.product, o.start, new Date(back.built.request.returned_at)));
      const reverted = await revertReturn(o.orderId, o.rentalIds[0]);
      expect(reverted.error, reverted.error?.message).toBeNull();
      expect(reverted.data, JSON.stringify(reverted.data)).toMatchObject({ ok: true });
      expect(live(o.orderId)).toBe(thb(5_000));
      expect(openLines(o.orderId).map((l) => l.amount)).toEqual(before);
      if (choice !== "keep")
        expect((await historyOf(o.orderId)).some((e) => e.event === "price_change_restored")).toBe(true);
      // The change is in force again: an extension by staff carries it.
      const ext = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(o.end.getTime() + DAY));
      if (!ext.ok) throw new Error(JSON.stringify(ext));
      const extended = await call("extend_rental", {
        p_order_id: o.orderId,
        p_rental_id: o.rentalIds[0],
        p_request: ext.request,
      });
      expect(extended, JSON.stringify(extended)).toMatchObject({ ok: true });
      expect(openLines(o.orderId).some((l) => l.price_change_carried)).toBe(true);
    });

  it("S2 with money on the difference: the revert leaves it and credits it back beside it; the order comes to ฿5,000", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const o = await reviewersRental(minutes(-31 * 24 * 60), await freshBike());
    await pickUp(o.orderId);
    const back = await returnEarlyAs(o.orderId, o.rentalIds[0], "recalculate");
    expect(back.data).toMatchObject({ ok: true });
    await pay(o.orderId, live(o.orderId));
    const reverted = await revertReturn(o.orderId, o.rentalIds[0]);
    expect(reverted.data, JSON.stringify(reverted)).toMatchObject({ ok: true });
    expect(live(o.orderId)).toBe(thb(5_000));
    expect((await money(o.orderId)).balance).toBeLessThan(0);
    // The difference's dropped line is taken back whole: the change is in
    // force again, and an extension by staff carries it.
    const ext = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(o.end.getTime() + DAY));
    if (!ext.ok) throw new Error(JSON.stringify(ext));
    const extended = await call("extend_rental", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: ext.request,
    });
    expect(extended, JSON.stringify(extended)).toMatchObject({ ok: true });
    expect(openLines(o.orderId).some((l) => l.price_change_carried)).toBe(true);
  });

  // ---- Last review of PR 110: what revert_return() touches (test gaps) ----

  type ChargeJson = { id: string; status: string; total: number; snapshot: Record<string, unknown> } & Record<
    string,
    unknown
  >;
  /** The order's difference charges, whole rows, oldest first. */
  const differences = (orderId: string): ChargeJson[] =>
    JSON.parse(
      sql(
        `select coalesce(json_agg(to_jsonb(c) order by c.created_at, c.id), '[]') from platform.order_charges c where c.order_id = '${orderId}' and c.kind = 'difference';`,
      ).out,
    ) as ChargeJson[];
  /** An early return's difference (written by return_early(): "price_change" in its snapshot). */
  const earlyDifferences = (orderId: string) => differences(orderId).filter((c) => "price_change" in c.snapshot);
  /** Credits revert_return() wrote, by the charge each takes back. */
  const takenBackBy = (orderId: string, chargeId: string) =>
    differences(orderId).filter(
      (c) => c.snapshot.taken_back_by === "revert_return" && JSON.stringify(c.snapshot.difference_of) === JSON.stringify([chargeId]),
    );
  /** A charge's lines, whole rows, in order. */
  const linesOf = (chargeId: string) =>
    JSON.parse(
      sql(
        `select coalesce(json_agg(to_jsonb(l) order by l.position, l.id), '[]') from platform.order_lines l where l.charge_id = '${chargeId}';`,
      ).out,
    ) as Record<string, unknown>[];
  /** A charge's allocations, whole rows. */
  const allocationsOf = (chargeId: string) =>
    JSON.parse(
      sql(
        `select coalesce(json_agg(to_jsonb(a) order by a.id), '[]') from platform.payment_allocations a where a.charge_id = '${chargeId}';`,
      ).out,
    ) as Record<string, unknown>[];
  /** revert_return()'s "price_change_restored" audit entries (the charges each took back), oldest first. */
  const restoredCharges = (orderId: string) =>
    JSON.parse(
      sql(
        `select coalesce(json_agg(a.after -> 'charges' order by a.at, a.id), '[]') from platform.audit_events a where a.entity = 'bookings' and a.entity_id = '${orderId}' and a.action = 'price_change_restored';`,
      ).out,
    ) as { charge_id: string; voided: boolean; credit_charge_id?: string }[][];
  /** Money on a charge (a credit set against it is not money, as revert_return() counts it). */
  const moneyOn = (chargeId: string) =>
    Number(
      sql(
        `select coalesce(sum(a.amount), 0) from platform.payment_allocations a join platform.payments f on f.id = a.payment_id and f.kind <> 'credit_applied' where a.charge_id = '${chargeId}';`,
      ).out.split(/\s+/).pop(),
    );

  it("revert_return takes back only THIS return's difference: two rentals on one order, each returned early, a revert of the first leaves the second's difference as it was", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const start = minutes(-31 * 24 * 60);
    const end = new Date(start.getTime() + 75 * DAY);
    // Two bikes on one order, each ฿22,500 changed to ฿5,000 by the owner.
    const booked = await bookAsStaff(shop.members.owner.db as unknown as StaffDb, shop.id, {
      channel: "walk_in",
      locationId: shop.locationId,
      customerId: await customer(shop),
      lines: [
        { productId: bike.id, start, end, quantity: 1 },
        { productId: bike.id, start, end, quantity: 1 },
      ],
      priceChanges: [
        { line: 0, amount: BigInt(thb(5_000)), reason: "Long stay" },
        { line: 1, amount: BigInt(thb(5_000)), reason: "Long stay" },
      ],
      idempotencyKey: randomUUID(),
    });
    if (!booked.ok) throw new Error(`book: ${JSON.stringify(booked)}`);
    const orderId = booked.booking_id;
    const [first, second] = booked.lines.flatMap((l) => l.rental_ids);
    expect(live(orderId)).toBe(thb(10_000));
    await pickUp(orderId);
    // Two returns, one per rental, each recalculating: two differences.
    for (const rentalId of [first, second]) {
      const back = await returnEarlyAs(orderId, rentalId, "recalculate");
      expect(back.data, JSON.stringify(back)).toMatchObject({ ok: true });
    }
    const [mine, theirs] = earlyDifferences(orderId);
    expect(earlyDifferences(orderId)).toHaveLength(2);
    // Each difference is the return's own: its lines name its rental only.
    expect(new Set(linesOf(mine.id).map((l) => l.rental_id))).toEqual(new Set([first]));
    expect(new Set(linesOf(theirs.id).map((l) => l.rental_id))).toEqual(new Set([second]));
    const theirsBefore = { row: theirs, lines: linesOf(theirs.id), allocations: allocationsOf(theirs.id) };
    const liveBefore = live(orderId);

    // Revert the first rental's return.
    const reverted = await revertReturn(orderId, first);
    expect(reverted.data, JSON.stringify(reverted)).toMatchObject({ ok: true });
    // Its own difference is voided (no money on it); the other's is untouched
    // (row, lines and allocations as they were), and no credit was written.
    const after = differences(orderId);
    expect(after.find((c) => c.id === mine.id)?.status).toBe("void");
    expect(after.find((c) => c.id === theirs.id)).toEqual(theirsBefore.row);
    expect(linesOf(theirs.id)).toEqual(theirsBefore.lines);
    expect(allocationsOf(theirs.id)).toEqual(theirsBefore.allocations);
    expect(after.filter((c) => c.snapshot.taken_back_by === "revert_return")).toEqual([]);
    // History says it once, and the audit names the first's difference only.
    expect((await historyOf(orderId)).filter((e) => e.event === "price_change_restored")).toHaveLength(1);
    expect(restoredCharges(orderId)).toEqual([[{ charge_id: mine.id, voided: true }]]);
    // The money moved is the first's difference only (its return's own
    // charge voided too; the second return is left whole).
    expect(live(orderId)).not.toBe(liveBefore);
    const secondReturn = JSON.parse(
      sql(
        `select json_build_object('return_id', return_id, 'return_charge_id', return_charge_id) from platform.rentals where id = '${second}';`,
      ).out,
    ) as { return_id: string | null; return_charge_id: string | null };
    expect(secondReturn.return_id).not.toBeNull();
    expect(
      sql(`select status from platform.order_charges where id = '${secondReturn.return_charge_id}';`).out,
    ).toBe("open");

    // Then the second's: its own difference goes; the order is whole again.
    const revertedToo = await revertReturn(orderId, second);
    expect(revertedToo.data, JSON.stringify(revertedToo)).toMatchObject({ ok: true });
    expect(differences(orderId).find((c) => c.id === theirs.id)?.status).toBe("void");
    expect(live(orderId)).toBe(thb(10_000));
  });

  it("revert_return takes back only THIS return's difference: an earlier return's paid difference (and its credit) on the same rental is not touched or counted again", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const o = await reviewersRental(minutes(-31 * 24 * 60));
    await pickUp(o.orderId);
    // Return 1, recalculate, paid; reverted: its difference stays, a credit beside it.
    expect((await returnEarlyAs(o.orderId, o.rentalIds[0], "recalculate")).data).toMatchObject({ ok: true });
    await pay(o.orderId, live(o.orderId));
    const [earlier] = earlyDifferences(o.orderId);
    expect(moneyOn(earlier.id)).toBeGreaterThan(0);
    expect((await revertReturn(o.orderId, o.rentalIds[0])).data).toMatchObject({ ok: true });
    const [credit] = takenBackBy(o.orderId, earlier.id);
    expect(credit).toBeDefined();
    const before = {
      earlier: differences(o.orderId).find((c) => c.id === earlier.id),
      earlierLines: linesOf(earlier.id),
      earlierAllocations: allocationsOf(earlier.id),
      credit: differences(o.orderId).find((c) => c.id === credit.id),
      creditLines: linesOf(credit.id),
    };
    expect(live(o.orderId)).toBe(thb(5_000));

    // Return 2 on the same rental, recalculate: a second difference.
    expect((await returnEarlyAs(o.orderId, o.rentalIds[0], "recalculate")).data).toMatchObject({ ok: true });
    const later = earlyDifferences(o.orderId).find((c) => c.id !== earlier.id && c.status !== "void")!;
    expect(later).toBeDefined();
    // Revert 2: the later difference holds no money of its own (the
    // credit set against it is not money), so it is voided...
    expect(moneyOn(later.id)).toBe(0);
    const reverted = await revertReturn(o.orderId, o.rentalIds[0]);
    expect(reverted.data, JSON.stringify(reverted)).toMatchObject({ ok: true });
    expect(differences(o.orderId).find((c) => c.id === later.id)?.status).toBe("void");
    expect(takenBackBy(o.orderId, later.id)).toEqual([]);
    // ...and the earlier difference and its credit are as they were: not
    // voided, not credited a second time, lines and money unchanged.
    expect(differences(o.orderId).find((c) => c.id === earlier.id)).toEqual(before.earlier);
    expect(linesOf(earlier.id)).toEqual(before.earlierLines);
    expect(allocationsOf(earlier.id)).toEqual(before.earlierAllocations);
    expect(takenBackBy(o.orderId, earlier.id)).toHaveLength(1);
    expect(differences(o.orderId).find((c) => c.id === credit.id)).toEqual(before.credit);
    expect(linesOf(credit.id)).toEqual(before.creditLines);
    // The second revert's audit names the later difference only.
    expect(restoredCharges(o.orderId)).toEqual([
      [{ charge_id: earlier.id, voided: false, credit_charge_id: credit.id }],
      [{ charge_id: later.id, voided: true }],
    ]);
    expect(live(o.orderId)).toBe(thb(5_000));
  });

  it("revert_return with a paid difference: the paid charge stays as it was (not edited, deleted, voided or reduced) and a credit beside it mirrors it line by line", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const o = await reviewersRental(minutes(-31 * 24 * 60));
    await pickUp(o.orderId);
    expect((await returnEarlyAs(o.orderId, o.rentalIds[0], "recalculate")).data).toMatchObject({ ok: true });
    await pay(o.orderId, live(o.orderId));
    const [paid] = earlyDifferences(o.orderId);
    const paidMoney = moneyOn(paid.id);
    expect(paidMoney).toBeGreaterThan(0);
    const before = { row: paid, lines: linesOf(paid.id), allocations: allocationsOf(paid.id) };

    const reverted = await revertReturn(o.orderId, o.rentalIds[0]);
    expect(reverted.data, JSON.stringify(reverted)).toMatchObject({ ok: true });

    // The paid charge: the same row (status, total, VAT, snapshot, every
    // column), the same lines, the same allocations; its money stays on it.
    expect(differences(o.orderId).find((c) => c.id === paid.id)).toEqual(before.row);
    expect(before.row.status).toBe("open");
    expect(linesOf(paid.id)).toEqual(before.lines);
    expect(allocationsOf(paid.id)).toEqual(before.allocations);
    expect(moneyOn(paid.id)).toBe(paidMoney);
    // One credit beside it: the paid charge's total and VAT negated, its
    // lines mirrored (each line's period and amount, negated).
    const credits = takenBackBy(o.orderId, paid.id);
    expect(credits).toHaveLength(1);
    const [credit] = credits;
    // (0 - x, not -x: -0 is not 0 to toEqual.)
    expect(credit).toMatchObject({ status: "open", total: 0 - paid.total, tax_total: 0 - (paid.tax_total as number) });
    const mirrored = linesOf(credit.id).map((l) => [l.rental_id, l.period_start, l.period_end, l.amount]);
    expect(mirrored).toEqual(before.lines.map((l) => [l.rental_id, l.period_start, l.period_end, 0 - (l.amount as number)]));
    expect(live(o.orderId)).toBe(thb(5_000));
  });

  it("'Shorter' is fewer rental days: a 2-day rental moved a minute (end earlier, or start later) asks nothing and keeps the change", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    for (const shift of ["end", "start"] as const) {
      const start = ahead(100 + (shift === "end" ? 0 : 3));
      const end = new Date(start.getTime() + 2 * DAY);
      const o = await bookChangedByOwner([{ product: bike.id, start, end }], { line: 0, amount: thb(450) });
      // The database's own rule: a minute shorter is not fewer days, so staff
      // may not drop the change on it (sent at list, marked dropped).
      const dropped = await moveAsStaff(
        o.orderId,
        o.rentalIds[0],
        shift === "start" ? new Date(start.getTime() + 60_000) : start,
        shift === "end" ? new Date(end.getTime() - 60_000) : end,
        (req) => {
          const charge = (req.charges as Record<string, unknown>[])[0] as {
            total: string;
            snapshot: Record<string, unknown>;
            lines: Record<string, unknown>[];
          };
          expect(charge.lines, shift).toHaveLength(1);
          const l = charge.lines[0];
          const list = String(Number(l.amount) + Number(l.price_change_off));
          delete l.price_change_carried;
          delete l.price_change_off;
          l.price_change_dropped = true;
          l.amount = list;
          charge.total = list;
          charge.snapshot = { non_taxable: list };
        },
      );
      expect(dropped.error?.message ?? dropped.data?.reason, shift).toBe("price_change_not_allowed");
      const moved = await moveAsStaff(
        o.orderId,
        o.rentalIds[0],
        shift === "start" ? new Date(start.getTime() + 60_000) : start,
        shift === "end" ? new Date(end.getTime() - 60_000) : end,
      );
      expect(moved.data, `${shift}: ${JSON.stringify(moved)}`).toMatchObject({ ok: true });
      expect(moved.built.repriced.special, shift).toBeUndefined();
      expect(openLines(o.orderId)[0], shift).toMatchObject({ amount: thb(450), price_change_carried: true });
    }
  });

  it("survivor: a kept line is never the whole price (฿0.49 a day, 2 days changed to ฿0.01, extended a day: the day costs ฿0.01)", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const cheap = await vehicle(shop, 1);
    await price(cheap.id, 49);
    const start = minutes(-60);
    const o = await bookChangedByOwner(
      [{ product: cheap.id, start, end: new Date(start.getTime() + 2 * DAY) }],
      { line: 0, amount: 1 },
    );
    await pickUp(o.orderId);
    const ext = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(start.getTime() + 3 * DAY));
    if (!ext.ok) throw new Error(JSON.stringify(ext));
    const extended = await call("extend_rental", {
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: ext.request,
    });
    expect(extended, JSON.stringify(extended)).toMatchObject({ ok: true });
    expect(openLines(o.orderId).find((l) => l.price_change_carried)?.amount).toBe(1);
  });

  it("survivors: a recalculate line must be marked dropped; same_price sent with a charge is refused", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const own = await freshBike(2);
    const o = await reviewersRental(minutes(-31 * 24 * 60), own);
    await pickUp(o.orderId);
    const built = await earlyReturnFor(await ctxOf(o.orderId), o.rentalIds[0], nowSent(), "credit", "recalculate");
    if (!built.ok) throw new Error(JSON.stringify(built));
    for (const l of built.request.charges![0].lines as Record<string, unknown>[]) delete l.price_change_dropped;
    const unmarked = await staff().rpc("return_early", {
      p_tenant_id: shop.id,
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: built.request,
    } as never);
    expect(unmarked.error?.message).toBe("invalid_charge");
    // The same model: to another one a typed price is priced again (14.9).
    const at = nowSent();
    const ctx = await ctxOf(o.orderId);
    const unit = (await swapUnitsFor(ctx, o.rentalIds[0], at)).find((u) => u.productId === own)!.unitId;
    const same = await swapFor(ctx, o.rentalIds[0], at, { unitId: unit, option: "remainder", leftover: "credit", repair: false });
    if (!same.ok) throw new Error(JSON.stringify(same));
    const withCharge = await staff().rpc("swap_rental_unit", {
      p_tenant_id: shop.id,
      p_order_id: o.orderId,
      p_rental_id: o.rentalIds[0],
      p_request: { ...same.request, charge: { kind: "swap" } },
    } as never);
    expect(withCharge.error?.message).toBe("invalid_request");
  });

  for (const fn of ["extend_rental", "swap_rental_unit"] as const)
    it(`L1: ${fn} reads the change in force again under the order's row: changed meanwhile, try_again, nothing written`, async () => {
      await settings({ deposit_mode: "none", coupons_enabled: false });
      const dearer = await vehicle(shop, 1);
      await price(dearer.id, thb(500));
      const start = minutes(-60);
      const end = new Date(start.getTime() + 2 * DAY);
      const own = await freshBike();
      const o = await bookChangedByOwner([{ product: own, start, end }], { line: 0, amount: thb(450) });
      await pickUp(o.orderId);
      const ctx = await ctxOf(o.orderId);
      let request: Record<string, unknown>;
      if (fn === "extend_rental") {
        const ext = await extensionFor(ctx, o.rentalIds[0], new Date(end.getTime() + DAY));
        if (!ext.ok) throw new Error(JSON.stringify(ext));
        request = ext.request as unknown as Record<string, unknown>;
      } else {
        const at = nowSent();
        const unit = (await swapUnitsFor(ctx, o.rentalIds[0], at)).find((u) => u.productId === dearer.id)!.unitId;
        const sw = await swapFor(ctx, o.rentalIds[0], at, { unitId: unit, option: "remainder", leftover: "credit", repair: false });
        if (!sw.ok) throw new Error(JSON.stringify(sw));
        request = sw.request;
      }
      const charges = sql(`select count(*) from platform.order_charges where order_id = '${o.orderId}';`).out;
      // Another call holds the order's row and writes a later line of the
      // rental with no change (a re-price that dropped it), then lets go.
      const gate = await closedGate();
      const marker = `l1-${randomUUID().slice(0, 8)}`;
      const held = sqlBackground(`
        begin;
        select 1 from platform.orders where id = '${o.orderId}' for no key update;
        with c as (
          insert into platform.order_charges (tenant_id, order_id, kind, currency, priced_at, total, tax_total, deposit, rate_groups, snapshot)
          values ('${shop.id}', '${o.orderId}', 'difference', 'THB', now(), 100, 0, 0, '[]', '{"non_taxable": 100}')
          returning id)
        insert into platform.order_lines (tenant_id, order_id, charge_id, rental_id, kind, product_id, product_type, period_start, period_end, amount, currency, position)
        select '${shop.id}', '${o.orderId}', c.id, '${o.rentalIds[0]}', 'period', '${own}', 'vehicle', '${start.toISOString()}', '${end.toISOString()}', 100, 'THB', 0 from c;
        ${gate.wait(marker)}
        commit;`);
      await holding(marker, held);
      // Sent now (a supabase-js call runs only once it is awaited or then'd).
      const sent = Promise.resolve(
        staff().rpc(fn, {
          p_tenant_id: shop.id,
          p_order_id: o.orderId,
          p_rental_id: o.rentalIds[0],
          p_request: request,
        } as never),
      );
      // PostgREST's statement is long: the function's name may fall past
      // what pg_stat_activity keeps; its wrapper does not.
      await seenWaitingForLock("pgrst_source");
      await gate.open();
      expect((await held).failed).toBe("");
      const answer = await sent;
      expect(answer.error, answer.error?.message).toBeNull();
      expect(answer.data, JSON.stringify(answer.data)).toEqual({ ok: false, reason: "try_again" });
      // Only the held session's charge was written.
      expect(Number(sql(`select count(*) from platform.order_charges where order_id = '${o.orderId}';`).out)).toBe(
        Number(charges) + 1,
      );
    });

  it("staff can't drop, raise or lower the percentage by any path: no marker, a new change, or a carried discount off by one", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const start = OWN_DAY;
    const o = await bookChangedByOwner(
      [{ product: await freshBike(), start, end: new Date(start.getTime() + 2 * DAY) }],
      { line: 0, amount: thb(450) },
    );
    const to = [new Date(start.getTime() + DAY), new Date(start.getTime() + 3 * DAY)] as const;
    const lineOf = (req: Record<string, unknown>) =>
      (req.charges as { lines: Record<string, unknown>[] }[])[0].lines[0];
    // Dropped: the line at its list price, no marker.
    const dropped = await moveAsStaff(o.orderId, o.rentalIds[0], to[0], to[1], (req) => {
      const charge = (req.charges as Record<string, unknown>[])[0] as {
        total: string;
        snapshot: Record<string, unknown>;
        lines: Record<string, unknown>[];
      };
      const l = charge.lines[0];
      delete l.price_change_carried;
      delete l.price_change_off;
      l.amount = String(thb(600));
      charge.total = String(thb(600));
      charge.snapshot = { non_taxable: String(thb(600)) };
      (charge as Record<string, unknown>).rate_groups = [];
      delete charge.snapshot.totals;
    });
    expect(dropped.error?.message ?? dropped.data?.reason).toBe("price_change_not_allowed");
    // "Dropped" on a move of the same length (not shorter): staff may drop a
    // change only when the rental gets shorter (decision 2).
    const droppedSame = await moveAsStaff(o.orderId, o.rentalIds[0], to[0], to[1], (req) => {
      const charge = (req.charges as Record<string, unknown>[])[0] as {
        total: string;
        snapshot: Record<string, unknown>;
        lines: Record<string, unknown>[];
      };
      const l = charge.lines[0];
      delete l.price_change_carried;
      delete l.price_change_off;
      l.price_change_dropped = true;
      l.amount = String(thb(600));
      charge.total = String(thb(600));
      charge.snapshot = { non_taxable: String(thb(600)) };
    });
    expect(droppedSame.error?.message ?? droppedSame.data?.reason).toBe("price_change_not_allowed");
    // Raised to a new change of its own.
    const raised = await moveAsStaff(o.orderId, o.rentalIds[0], to[0], to[1], (req) => {
      const l = lineOf(req);
      delete l.price_change_carried;
      delete l.price_change_off;
      l.price_changed = true;
      l.price_change_num = 1;
      l.price_change_den = 2;
    });
    expect(raised.error?.message ?? raised.data?.reason).toBe("price_change_not_allowed");
    // The carried discount said one satang more than 25% of the line's price.
    const off = await moveAsStaff(o.orderId, o.rentalIds[0], to[0], to[1], (req) => {
      const l = lineOf(req);
      l.price_change_off = String(Number(l.price_change_off) + 1);
    });
    expect(off.error?.message).toBe("invalid_charge");
    // A carried change on a rental that has none: invalid_charge.
    const plainStart = OWN_DAY;
    const plain = await book([{ product: await freshBike(), start: plainStart, end: new Date(plainStart.getTime() + DAY) }]);
    const forged = await moveAsStaff(plain.orderId, plain.rentalIds[0], new Date(plainStart.getTime() + DAY), new Date(plainStart.getTime() + 2 * DAY), (req) => {
      const l = lineOf(req);
      l.price_change_carried = true;
      l.price_change_off = "0";
    });
    // Nothing to keep on that rental: refused whoever sends it (the review
    // of PR 110's minor: no change can be "kept" that isn't there).
    expect(forged.error?.message ?? forged.data?.reason).toBe("invalid_charge");
    // Nothing of these was written: the change is as the owner made it.
    expect(openLines(o.orderId)[0]).toMatchObject({ amount: thb(450), price_change_carried: false });
  });

  it("coupons on top of a changed price: a 10% coupon, then ฿540 changed to ฿405; moved by staff, still ฿405", async () => {
    await settings({ coupons_enabled: true, deposit_mode: "none" });
    const code = `KEEP${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
    const made = await shop.members.owner.db.rpc("save_coupon", {
      p_tenant_id: shop.id,
      p_coupon: { code, kind: "percent", percent_bp: 1000, channels: ["staff"] },
    } as never);
    if (made.error) throw new Error(made.error.message);
    const start = OWN_DAY;
    const o = await bookChangedByOwner(
      [{ product: await freshBike(), start, end: new Date(start.getTime() + 2 * DAY) }],
      { line: 0, amount: thb(405) },
      code,
    );
    const moved = await moveAsStaff(o.orderId, o.rentalIds[0], new Date(start.getTime() + DAY), new Date(start.getTime() + 3 * DAY));
    expect(moved.data, JSON.stringify(moved)).toMatchObject({ ok: true });
    expect(openLines(o.orderId)[0]).toMatchObject({ amount: thb(405), price_change_carried: true });
    await settings({ coupons_enabled: false });
  });

  for (const taxInclusive of [false, true])
    it(`VAT ${taxInclusive ? "included" : "on top"}: moved by staff, the line 25% off its new price and the charge's VAT as stored charges are`, async () => {
      const profile = await shop.members.owner.db.rpc("save_tax_profile", {
        p_tenant_id: shop.id,
        p_profile: { name: `VAT 7% ${taxInclusive}`, rate_bp: 700 },
      } as never);
      if (profile.error) throw new Error(profile.error.message);
      await settings({
        deposit_mode: "none",
        coupons_enabled: false,
        tax_inclusive: taxInclusive,
        default_tax_profile_id: profile.data,
      });
      try {
        const start = OWN_DAY;
        const o = await bookChangedByOwner(
          [{ product: await freshBike(), start, end: new Date(start.getTime() + 2 * DAY) }],
          { line: 0, amount: thb(450) },
        );
        const moved = await moveAsStaff(o.orderId, o.rentalIds[0], start, new Date(start.getTime() + 3 * DAY));
        expect(moved.data, JSON.stringify(moved)).toMatchObject({ ok: true });
        // Three days at ฿300 is ฿900 (net on top, gross included): 25% off.
        expect(openLines(o.orderId)[0]).toMatchObject({ amount: thb(675), price_change_carried: true });
      } finally {
        await settings({ tax_inclusive: true, default_tax_profile_id: null });
      }
    });
});

// Issues 138 and 139: which period line is billed, read the same way by the
// app (billedLines(), lastPeriodOf(), changesToCarry()) and the database
// (swap_rental_unit()'s pick, price_change_rules_for()).
describe("the billed period line (issues 138, 139)", () => {
  type PeriodLine = {
    id: string;
    kind: string;
    seq: number;
    amount: number;
    period_end: string;
    closed: boolean;
  };
  /** The rental's period lines on live charges, in the order their charges were written. */
  const periodLines = (rentalId: string): PeriodLine[] =>
    JSON.parse(
      sql(
        `select coalesce(json_agg(json_build_object('id', l.id, 'kind', c.kind, 'seq', c.seq, 'amount', l.amount, 'period_end', l.period_end, 'closed', l.closed_at is not null) order by c.seq, l.position), '[]')
         from platform.order_lines l join platform.order_charges c on c.id = l.charge_id
         where l.rental_id = '${rentalId}' and l.kind = 'period' and c.status <> 'void';`,
      ).out,
    ) as PeriodLine[];
  /**
   * Gives a line an id that sorts before every other (00000000-...), with
   * the table's triggers off: nothing points at a period line's id. The
   * swap's pick broke ties by l.id; this makes the tie fall one way.
   */
  const lowest = (lineId: string) =>
    sql(
      `set session_replication_role = replica; update platform.order_lines set id = ('00000000' || substr(gen_random_uuid()::text, 9))::uuid where id = '${lineId}' returning id;`,
    ).out.split("\n").find((l) => /^0{8}-/.test(l))!;

  /** change_rental_dates as the Change dates dialog sends it. */
  async function moveTo(orderId: string, rentalId: string, start: Date, end: Date, db = staff()) {
    const built = await repriceBooking(await ctxOf(orderId, db), {
      dates: new Map([[rentalId, { start, end }]]),
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const answer = await call(
      "change_rental_dates",
      {
        p_order_id: orderId,
        p_request: {
          rentals: [{ rental_id: rentalId, starts_at: start.toISOString(), ends_at: end.toISOString() }],
          replace: built.repriced.replace,
          priced_as: built.repriced.pricedAs,
          charges: built.repriced.charges,
          ...(built.repriced.couponAmount !== undefined ? { coupon_amount: built.repriced.couponAmount } : {}),
        },
      },
      db,
    );
    expect(answer, `change_rental_dates ${JSON.stringify(answer)}`).toMatchObject({ ok: true });
  }

  /** Swaps the rental to `unitId` now, as the Swap dialog sends it. */
  async function swapTo(orderId: string, rentalId: string, unitId: string) {
    const at = nowSent();
    const built = await swapFor(await ctxOf(orderId), rentalId, at, {
      unitId,
      option: "remainder",
      leftover: "credit",
      repair: false,
    });
    if (!built.ok) throw new Error(JSON.stringify(built));
    const { data, error } = await staff().rpc("swap_rental_unit", {
      p_tenant_id: shop.id,
      p_order_id: orderId,
      p_rental_id: rentalId,
      p_request: built.request,
    } as never);
    return { built, data: data as unknown as { ok: boolean; reason?: string } | null, error };
  }

  // Issue 138: swap_rental_unit() picked "the billed period" as the open
  // period line holding the swap time, newest period start first, then by
  // line id: with no taken-back check. A re-price beside a paid charge
  // leaves two open lines of one period, the paid charge's (taken back by
  // the difference's credit) and the difference's new line; the pick fell
  // to the line ids, random UUIDs. On the superseded line the swap closed
  // it and left the billed one running beside the new bike's period.
  for (const tie of ["superseded", "billed"] as const)
    it(`issue 138: a paid booking re-priced (฿600 to ฿800, the same dates), then swapped to a dearer bike: the billed line is closed, the superseded one left (the ${tie} line has the lower id)`, async () => {
      await settings({ deposit_mode: "none", coupons_enabled: false });
      const own = await vehicle(shop, 1);
      const dear = await vehicle(shop, 1);
      await price(own.id, thb(300));
      await price(dear.id, thb(500));
      const start = minutes(-60);
      const end = new Date(start.getTime() + 2 * DAY);
      const o = await book([{ product: own.id, start, end }]);
      await pay(o.orderId, thb(600));
      // A→B: the bike's price goes up and the order is re-priced (its own
      // dates again): the paid ฿600 stays, a ฿200 difference beside it.
      await price(own.id, thb(400));
      withoutPriceCopy(o.orderId);
      await moveTo(o.orderId, o.rentalIds[0], start, end);
      expect(open(o.orderId).map((c) => [c.kind, c.total])).toEqual([
        ["booking", thb(600)],
        ["difference", thb(200)],
      ]);
      await pickUp(o.orderId);
      // Both period lines open, of the same period: the booking's (taken
      // back by the difference's credit) and the difference's (billed).
      let [superseded, billed] = periodLines(o.rentalIds[0]);
      expect([superseded.kind, superseded.amount, superseded.closed]).toEqual(["booking", thb(600), false]);
      expect([billed.kind, billed.amount, billed.closed]).toEqual(["difference", thb(800), false]);
      expect(billed.period_end).toBe(superseded.period_end);
      if (tie === "superseded") superseded = { ...superseded, id: lowest(superseded.id) };
      else billed = { ...billed, id: lowest(billed.id) };

      const swapped = await swapTo(o.orderId, o.rentalIds[0], dear.units[0]);
      expect(swapped.error, swapped.error?.message).toBeNull();
      expect(swapped.data, JSON.stringify(swapped.data)).toMatchObject({ ok: true });
      // The database closed the line the app priced the swap from
      // (billedLines()): the difference's; the superseded line is left.
      const after = new Map(periodLines(o.rentalIds[0]).map((l) => [l.id, l]));
      expect(after.get(billed.id)?.closed).toBe(true);
      expect(after.get(superseded.id)?.closed).toBe(false);
    });

  // PR 136's case (A→B→A, each step paid), then a swap: three open lines of
  // the rental hold the swap time, two of them of the same two-day period
  // (the booking's, taken back, and the newest, billed).
  it("issue 138: 2 days, 3 days, 2 days again (each paid), then swapped to a dearer bike: the newest line is closed, whatever the ids", async () => {
    await settings({ deposit_mode: "none", coupons_enabled: false });
    const own = await vehicle(shop, 1);
    const dear = await vehicle(shop, 1);
    await price(own.id, thb(300));
    await price(dear.id, thb(500));
    const start = minutes(-60);
    const twoDays = new Date(start.getTime() + 2 * DAY);
    const o = await book([{ product: own.id, start, end: twoDays }]);
    await pay(o.orderId, thb(600));
    await moveTo(o.orderId, o.rentalIds[0], start, new Date(start.getTime() + 3 * DAY));
    await pay(o.orderId, thb(300));
    await moveTo(o.orderId, o.rentalIds[0], start, twoDays);
    await pickUp(o.orderId);
    const lines = periodLines(o.rentalIds[0]);
    expect(lines.map((l) => [l.kind, l.amount, l.closed])).toEqual([
      ["booking", thb(600), false],
      ["difference", thb(900), false],
      ["difference", thb(600), false],
    ]);
    const first = lowest(lines[0].id);
    const newest = lines[2].id;

    const swapped = await swapTo(o.orderId, o.rentalIds[0], dear.units[0]);
    expect(swapped.error, swapped.error?.message).toBeNull();
    expect(swapped.data, JSON.stringify(swapped.data)).toMatchObject({ ok: true });
    const after = new Map(periodLines(o.rentalIds[0]).map((l) => [l.id, l]));
    expect(after.get(newest)?.closed).toBe(true);
    expect(after.get(first)?.closed).toBe(false);
    expect(after.get(lines[1].id)?.closed).toBe(false);
  });

  // Issue 139: the bike's tax changes (7% in its price, then not taxable)
  // and the order is re-priced at the same price. The 7% group goes down
  // and what is not taxable goes up by the same amount, so the one call
  // writes two differences: the new line on the first (up), the credit
  // taking back the old line on the second (down). That credit matched the
  // new line too (the same rental, period and amount, on a later charge),
  // so nothing was billed.
  describe("issue 139: a re-price that writes two differences", () => {
    let profile: string;
    beforeAll(async () => {
      const made = await shop.members.owner.db.rpc("save_tax_profile", {
        p_tenant_id: shop.id,
        p_profile: { name: `VAT 7% ${randomUUID()}`, rate_bp: 700 },
      } as never);
      if (made.error) throw new Error(made.error.message);
      profile = made.data as unknown as string;
    });
    const vat = () =>
      settings({
        deposit_mode: "none",
        coupons_enabled: false,
        tax_inclusive: true,
        default_tax_profile_id: profile,
      });
    const noVat = () => settings({ tax_inclusive: true, default_tax_profile_id: null });
    async function untaxed(productId: string) {
      const { error } = await shop.members.owner.db.rpc("save_product_pricing", {
        p_product_id: productId,
        p_settings: { taxable: false } as never,
      });
      if (error) throw new Error(error.message);
    }
    /** The kinds and totals of the order's open charges, and each one's VAT. */
    const openWithVat = (orderId: string) =>
      JSON.parse(
        sql(
          `select coalesce(json_agg(json_build_array(kind, total, tax_total) order by seq), '[]') from platform.order_charges where order_id = '${orderId}' and status = 'open';`,
        ).out,
      ) as [string, number, number][];

    /** Each open charge's seq and batch, in the order they were written. */
    const batches = (orderId: string) =>
      JSON.parse(
        sql(
          `select coalesce(json_agg(json_build_object('seq', seq, 'batch', batch) order by seq), '[]') from platform.order_charges where order_id = '${orderId}' and status = 'open';`,
        ).out,
      ) as { seq: number; batch: number }[];

    it("a charge's batch is the database's: a batch sent is overwritten, and neither seq nor batch can be changed, by the owner either", async () => {
      await settings({ deposit_mode: "none", coupons_enabled: false });
      const own = await vehicle(shop, 1);
      await price(own.id, thb(300));
      const start = ahead(10);
      const o = await book([{ product: own.id, start, end: new Date(start.getTime() + DAY) }]);
      const [charge] = batches(o.orderId);
      expect(charge.batch).toBe(charge.seq);
      const id = sql(`select id from platform.order_charges where order_id = '${o.orderId}';`).out.trim();
      // Sent with an insert: overwritten (a charge copied, as the database's
      // owner, in one transaction of its own).
      const copied = sql(
        `insert into platform.order_charges (tenant_id, order_id, kind, currency, priced_at, total, tax_total, snapshot, batch)
         select tenant_id, order_id, 'difference', currency, priced_at, 0, 0, '{}'::jsonb, 1 from platform.order_charges where id = '${id}'
         returning seq = batch;`,
      );
      expect(copied.failed, copied.failed).toBe("");
      expect(copied.out.trim().split(/\r?\n/)[0]).toBe("t");
      const batch = sql(`update platform.order_charges set batch = batch + 1 where id = '${id}';`);
      expect(batch.failed).toContain("charge_fixed");
      // seq is an identity column the database fills; with that taken off
      // (rolled back), the guard still refuses a change.
      const seq = sql(
        `begin; alter table platform.order_charges alter column seq drop identity; update platform.order_charges set seq = seq + 1000000 where id = '${id}'; rollback;`,
      );
      expect(seq.failed).toContain("charge_fixed");
      expect(batches(o.orderId)[0]).toEqual(charge);
    });

    // Fable's review of PR 141, N4: the batch is per transaction and order,
    // not per function, and a rolled-back savepoint takes its batch with it.
    // Guards: they pass as soon as they are written.
    /** A booked day ahead, its extension by a day and a second bike added, both built before any is sent. */
    async function twoWriters() {
      await settings({ deposit_mode: "none", coupons_enabled: false });
      const own = await vehicle(shop, 2);
      await price(own.id, thb(300));
      const start = ahead(20);
      const end = new Date(start.getTime() + DAY);
      const o = await book([{ product: own.id, start, end }]);
      const ext = await extensionFor(await ctxOf(o.orderId), o.rentalIds[0], new Date(end.getTime() + DAY));
      if (!ext.ok) throw new Error(JSON.stringify(ext));
      const add = await additionFor(await ctxOf(o.orderId), shop.locationId, [
        { productId: own.id, quantity: 1, start, end },
      ]);
      if (!add.ok) throw new Error(JSON.stringify(add));
      const asStaff = `select set_config('request.jwt.claims', '${JSON.stringify({ sub: shop.members.staff.id, role: "authenticated" })}', true); set local role authenticated;`;
      const extend = `select platform.extend_rental(p_tenant_id => '${shop.id}', p_order_id => '${o.orderId}', p_rental_id => '${o.rentalIds[0]}', p_request => $j$${JSON.stringify(ext.request)}$j$::jsonb) ->> 'ok';`;
      const addTo = `select platform.add_to_order(p_tenant_id => '${shop.id}', p_order_id => '${o.orderId}', p_request => $j$${JSON.stringify({ lines: add.lines, charges: [add.charge] })}$j$::jsonb) ->> 'ok';`;
      return { o, asStaff, extend, addTo };
    }
    /** Each charge of the order (void ones too): kind, seq and batch, in the order written. */
    const written = (orderId: string) =>
      JSON.parse(
        sql(
          `select coalesce(json_agg(json_build_object('kind', kind, 'seq', seq, 'batch', batch) order by seq), '[]') from platform.order_charges where order_id = '${orderId}';`,
        ).out,
      ) as { kind: string; seq: number; batch: number }[];

    it("two different charge writers in one transaction, for one order: their charges share one batch, the first one's seq", async () => {
      const { o, asStaff, extend, addTo } = await twoWriters();
      const done = sql(["begin;", asStaff, extend, addTo, "commit;"].join("\n"));
      expect(done.failed, done.failed).toBe("");
      expect(done.out.split(/\r?\n/).filter((l) => l === "true" || l === "false")).toEqual(["true", "true"]);
      const all = written(o.orderId);
      expect(all, JSON.stringify(all)).toHaveLength(3);
      const [booking, extension, addition] = all;
      expect([booking.kind, extension.kind]).toEqual(["booking", "extension"]);
      expect(extension.batch).toBe(extension.seq);
      expect(addition.batch).toBe(extension.seq);
      expect(booking.batch).toBeLessThan(extension.batch);
    });

    it("a charge writer rolled back to a savepoint takes its batch with it: the next writer in the transaction starts a batch of its own", async () => {
      const { o, asStaff, extend, addTo } = await twoWriters();
      const before = written(o.orderId);
      const done = sql(
        ["begin;", asStaff, "savepoint s;", extend, "rollback to savepoint s;", addTo, "commit;"].join("\n"),
      );
      expect(done.failed, done.failed).toBe("");
      expect(done.out.split(/\r?\n/).filter((l) => l === "true" || l === "false")).toEqual(["true", "true"]);
      const after = written(o.orderId);
      // The extension is gone with its savepoint; the addition's charge is
      // the only new one, in a batch of its own (its own seq), never the
      // seq the rolled-back extension's charge was given.
      expect(after).toHaveLength(before.length + 1);
      const added = after[after.length - 1];
      expect(added.seq).toBeGreaterThan(before[before.length - 1].seq + 1);
      expect(added.batch).toBe(added.seq);
    });

    it("2 days paid with 7% in the price, then not taxable and re-priced (two differences): Return early credits the unused day (฿300), not ฿0", async () => {
      await vat();
      try {
        const own = await vehicle(shop, 1);
        await price(own.id, thb(300));
        const start = minutes(-60);
        const end = new Date(start.getTime() + 2 * DAY);
        const o = await book([{ product: own.id, start, end }]);
        await pay(o.orderId, thb(600));
        await untaxed(own.id);
        withoutPriceCopy(o.orderId);
        await moveTo(o.orderId, o.rentalIds[0], start, end);
        // One call, two differences: up (not taxable, the new line) and
        // down (7%, the old line taken back).
        expect(openWithVat(o.orderId)).toEqual([
          ["booking", thb(600), 3925],
          ["difference", thb(600), 0],
          ["difference", -thb(600), -3925],
        ]);
        // The two differences are one call's: one batch, the seq of the
        // first, after the booking's.
        const [booking, up, down] = batches(o.orderId);
        expect(up.batch).toBe(up.seq);
        expect(down.batch).toBe(up.seq);
        expect(down.seq).toBeGreaterThan(up.seq);
        expect(booking.batch).toBeLessThan(up.batch);
        await pickUp(o.orderId);

        const built = await earlyReturnFor(await ctxOf(o.orderId), o.rentalIds[0], minutes(-1), "credit");
        if (!built.ok) throw new Error(JSON.stringify(built));
        expect(built.preview.credit).toBe(thb(300));
        const answer = await call("return_early", {
          p_order_id: o.orderId,
          p_rental_id: o.rentalIds[0],
          p_request: built.request,
        });
        expect(answer, `return_early ${JSON.stringify(answer)}`).toMatchObject({ ok: true });
        expect(charges(o.orderId).find((c) => c.kind === "early_return")?.total).toBe(-thb(300));
      } finally {
        await noVat();
      }
    });

    it("the owner's ฿450 special price, paid, then not taxable and re-priced (two differences): a later move by staff still carries it (฿450), and the database takes it", async () => {
      sql(`update platform.tenants set staff_can_change_price = false where id = '${shop.id}';`);
      await vat();
      try {
        const own = await vehicle(shop, 1);
        await price(own.id, thb(300));
        const start = ahead(30);
        const end = new Date(start.getTime() + 2 * DAY);
        const answer = await bookAsStaff(shop.members.owner.db as unknown as StaffDb, shop.id, {
          channel: "walk_in",
          locationId: shop.locationId,
          customerId: await customer(shop),
          lines: [{ productId: own.id, start, end, quantity: 1 }],
          priceChanges: [{ line: 0, amount: BigInt(thb(450)), reason: "Regular" }],
          idempotencyKey: randomUUID(),
        });
        if (!answer.ok) throw new Error(`book: ${JSON.stringify(answer)}`);
        const orderId = answer.booking_id;
        const rentalId = answer.lines.flatMap((l) => l.rental_ids)[0];
        await pay(orderId, thb(450));
        await untaxed(own.id);
        withoutPriceCopy(orderId);
        await moveTo(orderId, rentalId, start, end);
        expect(openWithVat(orderId).map(([k, t]) => [k, t])).toEqual([
          ["booking", thb(450)],
          ["difference", thb(450)],
          ["difference", -thb(450)],
        ]);
        // A day later, the same length, by staff (who may not change a
        // price): the special price is carried, not dropped to ฿600.
        await moveTo(orderId, rentalId, new Date(start.getTime() + DAY), new Date(end.getTime() + DAY));
        const total = open(orderId).reduce((sum, c) => sum + c.total, 0);
        expect(total).toBe(thb(450));
        const newest = periodLines(rentalId).at(-1)!;
        expect(newest.amount).toBe(thb(450));
      } finally {
        await noVat();
        sql(`update platform.tenants set staff_can_change_price = true where id = '${shop.id}';`);
      }
    });
  });
});
