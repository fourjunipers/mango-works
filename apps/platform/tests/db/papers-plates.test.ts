/**
 * Papers: a paper names the vehicles that its charge was for (migration
 * 20270101003230, platform_private.charge_plates() and charge_lines()).
 *
 * The fault, found on 24 Dec 2026: two bikes of one model, both paid, one
 * canceled. The credit note printed the plate of the bike that STAYS, and an
 * invoice for both that was made late printed only that plate too. A cancel
 * deletes the bike's blocks, and the plate was read from the blocks left.
 *
 * Traced: a cancel, a swap, an early return and a late paper, each with two
 * bikes of one model and of two. The figures were right and stay so.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parsePaper } from "@/lib/papers/check";
import { drawPaper } from "@/lib/papers/draw";
import { changeContext, repriceBooking } from "@/lib/order-changes";
import { bookAsStaff, type StaffDb } from "@/lib/staff-booking";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sqlValue, type TestTenant } from "./helpers";
import { addCharge, asStaff, taken } from "./ledger";
import { answer, between, blockOf, cancel, customer, minutes, name, order, pickUp, runOut, vehicle } from "./order-status";
import { BANGKOK, brokenChecks, figures, makeMissing, type Paper, paperOf, papersOf, switchOn } from "./papers";
import { charge, creditOf, extendRental, extension, returnEarly, swapCharge, swapUnit } from "./rental-changes";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 180_000 });

let shop: TestTenant;
const DAY = 86_400_000;
const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;

beforeAll(async () => {
  shop = await createTenant("papers-plates", BANGKOK);
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    const { data, error } = await owner().rpc(fn as never, args as never);
    if (error) throw new Error(`${fn}: ${error.message}`);
    return data;
  };
  const profile = await rpc("save_tax_profile", {
    p_tenant_id: shop.id, p_profile: { name: name("VAT 700"), rate_bp: 700 },
  });
  await rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: { returning_enabled: false, deposit_mode: "none", tax_inclusive: true, default_tax_profile_id: profile },
  });
  await switchOn(shop);
}, 240_000);
afterAll(async () => {
  try {
    expect(brokenChecks(shop)).toEqual([]);
  } finally {
    await deleteTenant(shop);
  }
}, 240_000);

let plates = 0;
/** A model with `units` bikes, each with a plate of its own, ฿300 a day. */
async function model(units = 1) {
  const bike = await vehicle(shop, units);
  for (const id of bike.units)
    sqlValue(`update platform.units set plate = '${(++plates % 9) + 1}กข ${1000 + plates}' where id = '${id}';`);
  const { error } = await owner().rpc("save_product_pricing" as never, {
    p_product_id: bike.id,
    p_settings: { pricing_method: "per_period", price_amount: 30000, price_period: "day" },
  } as never);
  if (error) throw new Error(error.message);
  return bike;
}
const plateOf = (unit: string) => sqlValue(`select plate from platform.units where id = '${unit}';`);
const nameOf = (product: string) => sqlValue(`select name from platform.products where id = '${product}';`);
/** The plate of the bike a rental has now. */
const plateNow = (rental: string) =>
  sqlValue(`select u.plate from platform.reservations r join platform.unit_blocks b on b.reservation_id = r.id
    join platform.units u on u.id = b.unit_id where r.rental_id = '${rental}' and r.swapped_at is null;`);
const pay = async (id: string, amount: number) =>
  taken(await asStaff(staff(), "record_payment", shop, { order_id: id, amount, method: "cash" })).payment_id;
const refund = async (id: string, amount: number) =>
  taken(await asStaff(owner(), "record_refund", shop, { order_id: id, amount, method: "cash" })).payment_id;
/** The one line of a payment's paper, as it is parsed and drawn. */
async function line(payment: string) {
  const paper: Paper = await paperOf(payment);
  const { data, error } = await staff().rpc(
    "document_view" as never, { p_tenant_id: shop.id, p_document_id: paper.id } as never,
  );
  if (error) throw new Error(error.message);
  const seen = parsePaper((data as unknown as { paper: unknown }).paper);
  await drawPaper(seen, { copy: false, test: true });
  expect(seen.content.lines.length).toBe(1);
  return seen.content.lines[0];
}
/** No paper can be made while the buyer's name can't be printed. */
const hold = (id: string) =>
  sqlValue(`insert into platform.order_buyers (tenant_id, order_id, name, customer_id)
    select tenant_id, id, 'Иван', customer_id from platform.orders where id = '${id}';`);
async function late(id: string, ...paid: string[]) {
  for (const p of paid) expect(await papersOf(p)).toEqual([]);
  sqlValue(`update platform.order_buyers set name = 'Ivan' where order_id = '${id}';`);
  for (const p of paid) expect((await makeMissing(staff(), shop, p)).data).toMatchObject({ ok: true });
}
const both = (...of: string[]) => of.join(", ");

let weeks = 0;
/** Bikes A for `days[0]` days and B for `days[1]`, of one model or of two, booked and priced by the app. */
async function booked(models: 1 | 2, days: [number, number]) {
  const start = Date.parse("2030-06-03T03:00:00Z") + 14 * weeks++ * DAY;
  const one = await model(models === 1 ? 2 : 1);
  const two = models === 1 ? one : await model();
  const made = await bookAsStaff(staff() as unknown as StaffDb, shop.id, {
    channel: "walk_in",
    locationId: shop.locationId,
    customerId: await customer(shop),
    lines: [one, two].map((bike, i) => ({
      productId: bike.id, quantity: 1, start: new Date(start), end: new Date(start + days[i] * DAY),
    })),
    idempotencyKey: randomUUID(),
  } as never);
  if (!made.ok) throw new Error(JSON.stringify(made));
  const [a, b] = sqlValue(
    `select string_agg(id::text, ',' order by position) from platform.rentals where order_id = '${made.booking_id}';`,
  ).split(",");
  return { id: made.booking_id, a, b, plateA: plateNow(a), plateB: plateNow(b), modelA: one.id, modelB: two.id };
}
async function cancelRental(id: string, rental: string) {
  const ctx = await changeContext(staff() as never, shop.id, id);
  if (!("db" in ctx)) throw new Error(JSON.stringify(ctx));
  const built = await repriceBooking(ctx, { cancel: [rental] });
  if (!built.ok) throw new Error(JSON.stringify(built));
  const { data, error } = await staff().rpc("cancel_rental" as never, {
    p_tenant_id: shop.id, p_order_id: id, p_rental_id: rental,
    p_request: { replace: built.repriced.replace, charges: built.repriced.charges, priced_as: built.repriced.pricedAs },
  } as never);
  if (error) throw new Error(error.message);
  expect(data).toMatchObject({ ok: true });
}

for (const models of [1, 2] as const)
  describe(`two bikes of ${models === 1 ? "one model" : "two models"}`, () => {
    for (const days of [[10, 3], [5, 5]] as [number, number][])
      it(`a cancel: A for ${days[0]} days and B for ${days[1]}, ฿300 a day, paid, B canceled: the invoice names both, the credit note B alone; made at once and made late`, async () => {
        const total = (days[0] + days[1]) * 30000;
        const goes = days[1] * 30000;
        for (const isLate of [false, true]) {
          const o = await booked(models, days);
          expect(o.plateA).not.toBe(o.plateB);
          if (isLate) hold(o.id);
          const paid = await pay(o.id, total);
          await cancelRental(o.id, o.b);
          const back = await refund(o.id, goes);
          if (isLate) await late(o.id, paid, back);
          const note = await line(back);
          expect(note.plate).toBe(o.plateB);
          // The name, the times and the count are B's as well.
          expect(note.title!.split(": ")[1]).toBe(nameOf(o.modelB));
          expect((Date.parse(note.ends!) - Date.parse(note.starts!)) / DAY).toBe(days[1]);
          expect(note.quantity).toBe(1);
          expect((await line(paid)).plate).toBe(both(o.plateA, o.plateB));
          expect(figures(await paperOf(paid)).total).toBe(total);
          expect(figures(await paperOf(back)).total).toBe(goes);
        }
      });

    it("the whole order canceled, the invoice made late: both", async () => {
      const o = await booked(models, [2, 2]);
      hold(o.id);
      const paid = await pay(o.id, 120000);
      expect(await answer(cancel(staff(), shop, o.id))).toMatchObject({ ok: true });
      await late(o.id, paid);
      expect((await line(paid)).plate).toBe(both(o.plateA, o.plateB));
    });

    /** Both out since yesterday, ฿3,000.00 each, on their own bikes. */
    async function out(isLate: boolean) {
      const one = await model(models === 1 ? 2 : 1);
      const two = models === 1 ? one : await model();
      const units = models === 1 ? one.units : [one.units[0], two.units[0]];
      const t = between(-24 * 60, 10 * 24 * 60);
      const made = await order(
        shop,
        [one, two].map((bike, i) => ({ product: bike.id, from: t.start, to: t.end, unit: units[i] })),
        { charge: 300000 },
      );
      if (isLate) hold(made.orderId);
      const paid = await pay(made.orderId, 600000);
      expect((await answer(pickUp(staff(), shop, made.orderId))).ok).toBe(true);
      sqlValue(`update platform.rentals set picked_up_at = starts_at where order_id = '${made.orderId}';`);
      const end = new Date(
        sqlValue(`select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from platform.rentals where id = '${made.rentalIds[0]}';`),
      );
      return { id: made.orderId, a: made.rentalIds[0], b: made.rentalIds[1], paid, end, units, model: one.id, plates: units.map(plateOf) };
    }

    it("a swap: A comes back and C goes out. The invoice from before names A and B, also when it is made late; the swap's own charge names A and C; what is charged afterwards names C", async () => {
      for (const isLate of [false, true]) {
        const o = await out(isLate);
        const c = models === 1 ? await sameModel(o.model) : await model();
        const at = new Date(Date.now() - 1000);
        const done = await answer(
          swapUnit(staff(), shop, o.id, o.a, {
            unit_id: c.units[0], was_unit_id: o.units[0], at: at.toISOString(),
            charge: swapCharge(c.id, o.model, at, o.end, 330000, 300000),
          }),
        );
        expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
        const swap = await pay(o.id, 30000);
        const newEnd = minutes(13 * 24 * 60);
        const longer = await answer(
          extendRental(staff(), shop, o.id, o.a, {
            ends_at: newEnd.toISOString(), was_ends_at: o.end.toISOString(),
            charges: extension(c.id, o.end, newEnd, 90000),
          }),
        );
        expect(longer, JSON.stringify(longer)).toMatchObject({ ok: true });
        const more = await pay(o.id, 90000);
        if (isLate) await late(o.id, o.paid, swap, more);
        const plateC = plateOf(c.units[0]);
        expect((await line(o.paid)).plate).toBe(both(...o.plates));
        expect((await line(swap)).plate).toBe(both(o.plates[0], plateC));
        expect((await line(more)).plate).toBe(plateC);
      }
    });

    it("an early return: A comes back early and money goes back: the note names A alone, the invoice both, also when they are made late", async () => {
      for (const isLate of [false, true]) {
        const o = await out(isLate);
        const at = new Date(Date.now() - 1000);
        const done = await answer(
          returnEarly(staff(), shop, o.id, o.a, {
            returned_at: at.toISOString(),
            charge: charge("early_return", [creditOf(0, o.model, at, o.end, 100000)], {}, { rental_change: { leftover: "credit" } }),
          }),
        );
        expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
        const back = await refund(o.id, 100000);
        if (isLate) await late(o.id, o.paid, back);
        expect((await line(back)).plate).toBe(o.plates[0]);
        expect((await line(o.paid)).plate).toBe(both(...o.plates));
      }
    });
  });

/** Another bike of a model that is there already. */
async function sameModel(product: string) {
  const unit = sqlValue(`insert into platform.units (tenant_id, product_id, location_id, plate)
    values ('${shop.id}', '${product}', '${shop.locationId}', '9ฮฮ ${2000 + ++plates}') returning id;`).split("\n")[0];
  return { id: product, units: [unit] };
}

describe("never a guess", () => {
  it("a bike that nobody remembers: no plate at all, rather than the other one's", async () => {
    const o = await booked(1, [2, 2]);
    hold(o.id);
    const paid = await pay(o.id, 120000);
    await cancelRental(o.id, o.b);
    sqlValue(`delete from platform_private.reservation_units where tenant_id = '${shop.id}'
      and reservation_id in (select id from platform.reservations where rental_id = '${o.b}');`);
    await late(o.id, paid);
    expect((await line(paid)).plate).toBeNull();
  });

  it("a charge about no bike has no plate; the canceled bike is given to another booking and is still named here", async () => {
    const o = await booked(1, [2, 2]);
    hold(o.id);
    const paid = await pay(o.id, 120000);
    const unit = sqlValue(`select b.unit_id from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id where r.rental_id = '${o.b}';`);
    const [from, to] = sqlValue(`select to_char(starts_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') || ',' || to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') from platform.rentals where id = '${o.b}';`).split(",");
    await cancelRental(o.id, o.b);
    await order(shop, [{ product: o.modelB, from: new Date(from), to: new Date(to), unit }], { charge: 60000 });
    await addCharge(shop, o.id, { kind: "addition", total: 70000, groups: [[700, 70000]] });
    await late(o.id, paid);
    expect((await line(paid)).plate).toBe(both(o.plateA, o.plateB));
  });

  const remembered = (orderId: string) =>
    sqlValue(`select coalesce(string_agg(m.unit_ids::text, ' '), '') from platform_private.reservation_units m
      join platform.reservations r on r.id = m.reservation_id where r.booking_id = '${orderId}';`);

  it("only vehicles are remembered: of a bike with a helmet, the bike", async () => {
    const { data: helmet, error } = await owner().rpc("create_general_product", {
      p_tenant_id: shop.id, p_type: "gear", p_name: name("Helmet"), p_track_units: false,
      p_quantities: [{ location_id: shop.locationId, quantity: 2 }],
    } as never);
    if (error) throw new Error(error.message);
    const bike = await vehicle(shop);
    const t = between(24 * 60, 48 * 60);
    const made = await order(shop, [
      { product: bike.id, from: t.start, to: t.end },
      { product: helmet as unknown as string, from: t.start, to: t.end, type: "gear", parent: 0 },
    ], { charge: 100 });
    expect(made.unitIds.map((u) => u.length)).toEqual([1, 1]);
    expect(await answer(cancel(staff(), shop, made.orderId))).toMatchObject({ ok: true });
    expect(remembered(made.orderId)).toBe(`{${bike.units[0]}}`);
  });

  it("an order that was never more than a hold leaves nothing, canceled or run out; one that took money is remembered, and its note names the bike", async () => {
    const held = async () => {
      const bike = await model();
      const t = between(24 * 60, 48 * 60);
      return {
        plate: plateOf(bike.units[0]),
        ...(await order(shop, [{ product: bike.id, from: t.start, to: t.end }], { action: "hold", charge: 50000 })),
      };
    };
    const canceled = await held();
    expect(await answer(cancel(staff(), shop, canceled.orderId))).toMatchObject({ ok: true });
    const ranOut = await held();
    runOut(ranOut.orderId);
    sqlValue(`select platform.release_expired_holds();`);
    for (const one of [canceled, ranOut]) {
      expect(blockOf(one.reservationIds[0])).toBe("");
      expect(remembered(one.orderId)).toBe("");
    }

    const paid = await held();
    hold(paid.orderId);
    const payment = await pay(paid.orderId, 50000);
    expect(await answer(cancel(staff(), shop, paid.orderId))).toMatchObject({ ok: true });
    await late(paid.orderId, payment);
    expect((await line(payment)).plate).toBe(paid.plate);
  });

  it("nobody reads or writes what is remembered, and it goes with the shop", async () => {
    expect(
      sqlValue(`select has_table_privilege('authenticated', 'platform_private.reservation_units', 'select')
        or has_table_privilege('service_role', 'platform_private.reservation_units', 'select, insert, update, delete');`),
    ).toBe("f");
    const gone = await createTenant("papers-plates-gone", BANGKOK);
    const bike = await vehicle(gone);
    const t = between(24 * 60, 48 * 60);
    const made = await order(gone, [{ product: bike.id, from: t.start, to: t.end, unit: bike.units[0] }], { charge: 100 });
    expect(await answer(cancel(gone.members.staff.db, gone, made.orderId))).toMatchObject({ ok: true });
    const kept = () => sqlValue(`select count(*) from platform_private.reservation_units where tenant_id = '${gone.id}';`);
    expect(kept()).toBe("1");
    await deleteTenant(gone);
    expect(kept()).toBe("0");
  });
});
