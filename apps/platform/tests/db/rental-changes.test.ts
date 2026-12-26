/**
 * Phase 3, stage 6: rental changes and long rentals (migration
 * 20261203000100; docs/phase-3-plan.md §6.1 to §6.4, §8 row 6, §9.2 ⚑ 1;
 * products-redesign §9.19). One call at a time here; the races are in
 * rental-changes-races.test.ts.
 *
 *   extend_rental      same units lengthened, block period in step (§14),
 *                      one extension charge per period (telescoping), the
 *                      booking in the way named
 *   swap_rental_unit   old reservation returned (swapped_at), new one out,
 *                      the unused part credited inside the swap charge
 *                      whether or not it was paid (⚑ 1), refused when
 *                      overdue, breakdown into repair, deposit untouched
 *   return_early       the unused part credited (⚑ 1's rule), the freed
 *                      time bookable, revert_return undoing it
 *   edit_return_time   with and without money against the late charge;
 *                      the way out of a mistaken late return on an order
 *                      with credit (§14, review of PR 94)
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import { brokenInvariants, money, serverPays } from "./ledger";
import { chargesOf } from "./order-edits";
import {
  asBookedBefore,
  answer,
  lateCharge,
  minutes,
  order,
  // Also hands over a booking whose time is over, for the late returns here.
  pickUpEnded as pickUp,
  returnRental,
  revertReturn,
  setStaff,
  stateOf,
  vehicle,
} from "./order-status";
import {
  earlyCharge,
  editReturnTime,
  extendRental,
  extension,
  linesOf,
  rentalReservations,
  reservationRow,
  returnEarly,
  setRentalSettings,
  stockInStep,
  swapCharge,
  swapUnit,
} from "./rental-changes";

let shop: TestTenant;
const day = (n: number) => minutes(n * 24 * 60);
const staff = () => shop.members.staff.db;
const t = (d: Date) => d.toISOString();

beforeAll(async () => {
  shop = await createTenant("rental-changes");
});

afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});

/** A rental out now, booked from `from` to `to` (minutes from now). */
async function outRental(
  from: number,
  to: number,
  options: { after?: number; charge?: number; bike?: { id: string; units: string[] } } = {},
) {
  const bike = options.bike ?? (await vehicle(shop, 1, { after: options.after }));
  const b = await order(shop, [{ product: bike.id, from: minutes(from), to: minutes(to), unit: bike.units[0] }], {
    charge: options.charge ?? 3000,
  });
  if (options.after) asBookedBefore(b.orderId, { after: options.after });
  const picked = await answer(pickUp(staff(), shop, b.orderId));
  expect(picked.ok, JSON.stringify(picked)).toBe(true);
  // Picked up when the rental began, so any time since can be used.
  const ends = sql(`
    update platform.rentals set picked_up_at = starts_at where order_id = '${b.orderId}';
    select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    from platform.rentals where id = '${b.rentalIds[0]}';`).out;
  return { bike, ...b, endsAt: new Date(ends.split("\n").pop()!) };
}

const rentalEnd = (rentalId: string) =>
  sql(`select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from platform.rentals where id = '${rentalId}';`).out;
const blockEnd = (reservationId: string) =>
  sql(`select to_char(upper(period) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from platform.unit_blocks where reservation_id = '${reservationId}';`).out;
const bookedEnd = (reservationId: string) =>
  sql(`select to_char(upper(block_period) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from platform.reservations where id = '${reservationId}';`).out;

describe("extend_rental (§6.1)", () => {
  it("lengthens the same unit's block in place, the booked block period in step, with an extension charge due at the old end", async () => {
    const r = await outRental(-120, 5 * 24 * 60, { after: 60 });
    const newEnd = day(8);
    const done = await answer(
      extendRental(staff(), shop, r.orderId, r.rentalIds[0], {
        ends_at: t(newEnd),
        was_ends_at: t(r.endsAt),
        charges: extension(r.bike.id, r.endsAt, newEnd, 600),
      }),
    );
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true, state: "picked_up" });
    expect(rentalEnd(r.rentalIds[0])).toBe(t(newEnd));
    const after = t(new Date(newEnd.getTime() + 60 * 60_000));
    expect(blockEnd(r.reservationIds[0])).toBe(after);
    expect(bookedEnd(r.reservationIds[0])).toBe(after);
    expect(stockInStep(r.orderId)).toBe(true);
    const charges = chargesOf(r.orderId);
    expect(charges.map((c) => [c.kind, c.total])).toEqual([
      ["booking", 3000],
      ["extension", 600],
    ]);
    expect(
      sql(`select (due_at = '${t(r.endsAt)}'::timestamptz)::text from platform.order_charges where order_id = '${r.orderId}' and kind = 'extension';`).out,
    ).toBe("true");
    // §14 (stage 4): a return and its revert put the block back to the
    // extended end, not the old one.
    await answer(returnRental(staff(), shop, r.orderId, r.rentalIds[0]));
    setStaff(shop, "staff_can_revert", true);
    expect(await answer(revertReturn(staff(), shop, r.orderId, r.rentalIds[0]))).toMatchObject({ ok: true });
    setStaff(shop, "staff_can_revert", false);
    expect(blockEnd(r.reservationIds[0])).toBe(after);
  });

  it("refused unit_taken naming the booking of the next days; nothing changed; up to its buffer it fits", async () => {
    const r = await outRental(-120, 3 * 24 * 60, { after: 60 });
    // The clock read once: the end sent and the charge's end must be one
    // instant (two reads failed here with invalid_charge, the PR 102 flake).
    const nextStart = day(4);
    const next = await order(shop, [{ product: r.bike.id, from: nextStart, to: day(5), unit: r.bike.units[0] }]);
    const number = sql(`select number from platform.orders where id = '${next.orderId}';`).out;
    const refused = await answer(
      extendRental(staff(), shop, r.orderId, r.rentalIds[0], {
        ends_at: t(nextStart),
        was_ends_at: t(r.endsAt),
        charges: extension(r.bike.id, r.endsAt, nextStart, 300),
      }),
    );
    expect(refused).toMatchObject({
      ok: false,
      reason: "unit_taken",
      order_id: next.orderId,
      order_number: Number(number),
      downtime: false,
    });
    expect(rentalEnd(r.rentalIds[0])).toBe(t(r.endsAt));
    expect(chargesOf(r.orderId)).toHaveLength(1);
    // Ending well before the next booking (its before-buffer and this
    // rental's after-buffer between them) fits.
    const fits = new Date(nextStart.getTime() - 6 * 60 * 60_000);
    expect(
      await answer(
        extendRental(staff(), shop, r.orderId, r.rentalIds[0], {
          ends_at: t(fits),
          was_ends_at: t(r.endsAt),
          charges: extension(r.bike.id, r.endsAt, fits, 250),
        }),
      ),
    ).toMatchObject({ ok: true });
  });

  it("month periods telescope: one extension charge per period, each due at its start; a gap or the wrong due is refused", async () => {
    const r = await outRental(-120, 20 * 24 * 60);
    const cut = day(50);
    const newEnd = day(80);
    const gap = extension(r.bike.id, r.endsAt, newEnd, 3000, [cut]);
    gap[1] = { ...gap[1], lines: [{ ...gap[1].lines[0], period_start: t(day(51)) }], due_at: t(day(51)) };
    const bad = await extendRental(staff(), shop, r.orderId, r.rentalIds[0], {
      ends_at: t(newEnd),
      was_ends_at: t(r.endsAt),
      charges: gap,
    });
    expect(bad.error?.message).toBe("invalid_charge");
    // Due at the right time, but its line starts a day late: refused too.
    const late = extension(r.bike.id, r.endsAt, newEnd, 3000, [cut]);
    late[1] = { ...late[1], lines: [{ ...late[1].lines[0], period_start: t(day(51)) }] };
    expect(
      (
        await extendRental(staff(), shop, r.orderId, r.rentalIds[0], {
          ends_at: t(newEnd),
          was_ends_at: t(r.endsAt),
          charges: late,
        })
      ).error?.message,
    ).toBe("invalid_charge");
    const done = await answer(
      extendRental(staff(), shop, r.orderId, r.rentalIds[0], {
        ends_at: t(newEnd),
        was_ends_at: t(r.endsAt),
        charges: extension(r.bike.id, r.endsAt, newEnd, 3000, [cut]),
      }),
    );
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
    expect(
      sql(`select string_agg(to_char(due_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), ',' order by due_at) from platform.order_charges where order_id = '${r.orderId}' and kind = 'extension';`).out,
    ).toBe([t(r.endsAt), t(cut)].join(","));
    // Not yet due, the second is still paid from credit first (⚑ 4): here
    // nothing is paid, so all three are open.
    expect((await money(shop, r.orderId)).open).toBe(9000);
  });

  it("not_later, a stale end (try_again), a returned rental (not_extendable), and a mechanic (not_allowed)", async () => {
    const r = await outRental(-120, 600);
    const ask = (ends: Date, was: Date) =>
      extendRental(staff(), shop, r.orderId, r.rentalIds[0], {
        ends_at: t(ends),
        was_ends_at: t(was),
        charges: extension(r.bike.id, was, ends, 100),
      });
    expect(await answer(ask(r.endsAt, r.endsAt))).toMatchObject({ reason: "not_later" });
    expect(await answer(ask(minutes(900), minutes(700)))).toMatchObject({ reason: "try_again" });
    // The clock read once: the end sent and the charge's end are one instant
    // (two reads can straddle a second or a day; the PR 102 flake).
    const later = minutes(900);
    const mechanic = await answer(
      extendRental(shop.members.mechanic.db, shop, r.orderId, r.rentalIds[0], {
        ends_at: t(later),
        was_ends_at: t(r.endsAt),
        charges: extension(r.bike.id, r.endsAt, later, 100),
      }),
    );
    expect(mechanic).toMatchObject({ ok: false, reason: "not_allowed" });
    await answer(returnRental(staff(), shop, r.orderId, r.rentalIds[0]));
    expect(await answer(ask(minutes(900), r.endsAt))).toMatchObject({ reason: "not_extendable" });
  });

  it("a unit marked lost while out can't be extended (unit_not_in_fleet); nothing changed", async () => {
    const r = await outRental(-120, 600);
    expect(sql(`update platform.units set status = 'lost' where id = '${r.bike.units[0]}';`).failed).toBe("");
    // The clock read once (the PR 102 flake: two reads, one for the end sent
    // and one for the charge's end, could fall either side of a second).
    const later = minutes(900);
    const refused = await answer(
      extendRental(staff(), shop, r.orderId, r.rentalIds[0], {
        ends_at: t(later),
        was_ends_at: t(r.endsAt),
        charges: extension(r.bike.id, r.endsAt, later, 100),
      }),
    );
    expect(refused).toMatchObject({ ok: false, reason: "unit_not_in_fleet" });
    expect(rentalEnd(r.rentalIds[0])).toBe(t(r.endsAt));
    expect(chargesOf(r.orderId)).toHaveLength(1);
  });
});

describe("swap_rental_unit (§6.2, products-redesign §9.19)", () => {
  async function scene(options: { charge?: number } = {}) {
    const a = await vehicle(shop);
    const bb = await vehicle(shop);
    const r = await outRental(-24 * 60, 10 * 24 * 60, { bike: a, charge: options.charge });
    return { a, b: bb, r };
  }

  it("the old reservation is returned at the swap time, the new one out on the new bike; the unused part is a credit line inside the swap charge", async () => {
    const { a, b, r } = await scene();
    const at = new Date(Date.now() - 1000);
    const done = await answer(
      swapUnit(staff(), shop, r.orderId, r.rentalIds[0], {
        unit_id: b.units[0],
        was_unit_id: a.units[0],
        at: t(at),
        charge: swapCharge(b.id, a.id, at, r.endsAt, 1800, 1500),
      }),
    );
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true, state: "picked_up", unit_id: b.units[0] });
    expect(reservationRow(r.reservationIds[0])).toMatch(/^returned\|.+\|/);
    expect(rentalReservations(r.rentalIds[0])).toBe(`returned:${a.units[0]},out:${b.units[0]}`);
    expect(blockEnd(r.reservationIds[0])).toBe(t(at));
    expect(stockInStep(r.orderId)).toBe(true);
    // The lines add up to the charge: the new period, the credit beside it.
    expect(linesOf(r.orderId)).toBe("period 3000 closed,period 1800,credit -1500");
    expect(chargesOf(r.orderId).map((c) => [c.kind, c.total])).toEqual([
      ["booking", 3000],
      ["swap", 300],
    ]);
    expect(brokenInvariants(shop)).toEqual([]);
  });

  it("⚑ 1: the unused part is credited whether or not it was paid; a cheaper bike's credit pays the open booking first", async () => {
    // Unpaid: the credit charge is set against the booking at once.
    const unpaid = await scene();
    const at = new Date(Date.now() - 1000);
    expect(
      await answer(
        swapUnit(staff(), shop, unpaid.r.orderId, unpaid.r.rentalIds[0], {
          unit_id: unpaid.b.units[0],
          was_unit_id: unpaid.a.units[0],
          at: t(at),
          charge: swapCharge(unpaid.b.id, unpaid.a.id, at, unpaid.r.endsAt, 1000, 1500),
        }),
      ),
    ).toMatchObject({ ok: true });
    const m1 = await money(shop, unpaid.r.orderId);
    expect([m1.balance, m1.open, m1.credit]).toEqual([2500, 2500, 0]);
    // Paid first: the same total, the 500 left as credit.
    const paid = await scene();
    await serverPays(shop, paid.r.orderId, 3000);
    const at2 = new Date(Date.now() - 1000);
    expect(
      await answer(
        swapUnit(staff(), shop, paid.r.orderId, paid.r.rentalIds[0], {
          unit_id: paid.b.units[0],
          was_unit_id: paid.a.units[0],
          at: t(at2),
          charge: swapCharge(paid.b.id, paid.a.id, at2, paid.r.endsAt, 1000, 1500),
        }),
      ),
    ).toMatchObject({ ok: true });
    const m2 = await money(shop, paid.r.orderId);
    expect([m2.balance, m2.open, m2.credit]).toEqual([-500, 0, 500]);
    expect(brokenInvariants(shop)).toEqual([]);
  });

  it("refused on an overdue rental (return it first), and on one not out", async () => {
    const a = await vehicle(shop);
    const b = await vehicle(shop);
    const late = await outRental(-600, -30, { bike: a });
    const at = new Date(Date.now() - 1000);
    expect(
      await answer(
        swapUnit(staff(), shop, late.orderId, late.rentalIds[0], {
          unit_id: b.units[0],
          was_unit_id: a.units[0],
          at: t(at),
          charge: swapCharge(b.id, a.id, at, new Date(at.getTime() + 3_600_000), 100, 0),
        }),
      ),
    ).toMatchObject({ ok: false, reason: "rental_overdue" });
    expect(rentalReservations(late.rentalIds[0])).toBe(`out:${a.units[0]}`);
    const c = await vehicle(shop);
    const reservedEnd = day(21); // read once: the booking's end and the charge's
    const reserved = await order(shop, [{ product: c.id, from: day(20), to: reservedEnd, unit: c.units[0] }]);
    expect(
      await answer(
        swapUnit(staff(), shop, reserved.orderId, reserved.rentalIds[0], {
          unit_id: b.units[0],
          was_unit_id: c.units[0],
          at: t(at),
          charge: swapCharge(b.id, c.id, at, reservedEnd, 100, 0),
        }),
      ),
    ).toMatchObject({ ok: false, reason: "not_out" });
  });

  it("a new bike that is taken, the same bike, one on the order at a touching time, or an option the shop does not allow: refused, the old bike kept", async () => {
    const { a, b, r } = await scene();
    const at = new Date(Date.now() - 1000);
    const ask = (unit: string, snapshot?: Record<string, unknown>) =>
      swapUnit(staff(), shop, r.orderId, r.rentalIds[0], {
        unit_id: unit,
        was_unit_id: a.units[0],
        at: t(at),
        charge: swapCharge(b.id, a.id, at, r.endsAt, 1800, 1500, snapshot),
      });
    const busy = await order(shop, [{ product: b.id, from: day(2), to: day(3), unit: b.units[0] }]);
    expect(await answer(ask(b.units[0]))).toMatchObject({ ok: false, reason: "unit_taken" });
    expect(await answer(ask(a.units[0]))).toMatchObject({ ok: false, reason: "same_unit" });
    expect(rentalReservations(r.rentalIds[0])).toBe(`out:${a.units[0]}`);
    sql(`update platform.reservations set state = 'cancelled' where booking_id = '${busy.orderId}'; delete from platform.unit_blocks where reservation_id in (select id from platform.reservations where booking_id = '${busy.orderId}');`);
    setRentalSettings(shop, { swapOptions: ["remainder"], swapDefault: "remainder" });
    expect(await answer(ask(b.units[0], { option: "prorated" }))).toMatchObject({ ok: false, reason: "not_allowed" });
    setRentalSettings(shop, { swapOptions: ["remainder", "prorated", "no_charge", "manual"] });
    // A manual amount needs its reason.
    expect((await ask(b.units[0], { option: "manual" })).error?.message).toBe("invalid_charge");
    expect(await answer(ask(b.units[0], { option: "manual", manual_reason: "Customer's fault" }))).toMatchObject({ ok: true });
  });

  it("a unit on the order at a touching time is unit_twice", async () => {
    const a = await vehicle(shop);
    const b = await vehicle(shop);
    const start = minutes(-600);
    const end = day(3);
    const two = await order(shop, [
      { product: a.id, from: start, to: end, unit: a.units[0] },
      { product: b.id, from: end, to: day(4), unit: b.units[0] },
    ]);
    await answer(pickUp(staff(), shop, two.orderId, { rental_ids: [two.rentalIds[0]] }));
    sql(`update platform.rentals set picked_up_at = starts_at where id = '${two.rentalIds[0]}';`);
    const at = new Date(Date.now() - 1000);
    expect(
      await answer(
        swapUnit(staff(), shop, two.orderId, two.rentalIds[0], {
          unit_id: b.units[0],
          was_unit_id: a.units[0],
          at: t(at),
          charge: swapCharge(b.id, a.id, at, end, 100, 0),
        }),
      ),
    ).toMatchObject({ ok: false, reason: "unit_twice" });
  });

  it("a breakdown swap puts the old bike into repair in the same step", async () => {
    const { a, b, r } = await scene();
    const at = new Date(Date.now() - 1000);
    expect(
      await answer(
        swapUnit(staff(), shop, r.orderId, r.rentalIds[0], {
          unit_id: b.units[0],
          was_unit_id: a.units[0],
          at: t(at),
          repair: true,
          charge: swapCharge(b.id, a.id, at, r.endsAt, 1500, 1500, { option: "no_charge" }),
        }),
      ),
    ).toMatchObject({ ok: true });
    expect(sql(`select status from platform.units where id = '${a.units[0]}';`).out).toBe("maintenance");
  });

  it("the deposit is never moved: a swap charge with a deposit is refused; the order's deposit stays the booking's", async () => {
    const { a, b, r } = await scene();
    const at = new Date(Date.now() - 1000);
    const withDeposit = { ...swapCharge(b.id, a.id, at, r.endsAt, 1800, 1500), deposit: 500 };
    const bad = await swapUnit(staff(), shop, r.orderId, r.rentalIds[0], {
      unit_id: b.units[0],
      was_unit_id: a.units[0],
      at: t(at),
      charge: withDeposit,
    });
    expect(bad.error?.message).toBe("invalid_charge");
    expect(rentalReservations(r.rentalIds[0])).toBe(`out:${a.units[0]}`);
  });

  it("§14: a return and its revert after a swap put only the new reservation back out; the swapped one stays returned", async () => {
    const { a, b, r } = await scene();
    const at = new Date(Date.now() - 1000);
    const swapped = await answer(
      swapUnit(staff(), shop, r.orderId, r.rentalIds[0], {
        unit_id: b.units[0],
        was_unit_id: a.units[0],
        at: t(at),
        charge: swapCharge(b.id, a.id, at, r.endsAt, 1800, 1500),
      }),
    );
    expect(swapped.ok).toBe(true);
    await answer(returnRental(staff(), shop, r.orderId, r.rentalIds[0]));
    expect(rentalReservations(r.rentalIds[0])).toBe(`returned:${a.units[0]},returned:${b.units[0]}`);
    setStaff(shop, "staff_can_revert", true);
    expect(await answer(revertReturn(staff(), shop, r.orderId, r.rentalIds[0]))).toMatchObject({ ok: true });
    setStaff(shop, "staff_can_revert", false);
    expect(rentalReservations(r.rentalIds[0])).toBe(`returned:${a.units[0]},out:${b.units[0]}`);
    expect(blockEnd(r.reservationIds[0])).toBe(t(at));
    expect(stockInStep(r.orderId)).toBe(true);
  });
});

describe("return_early (§6.3)", () => {
  it("the block ends at the return, the periods it leaves are closed, the unused part credited; unpaid it pays the booking first", async () => {
    const r = await outRental(-24 * 60, 10 * 24 * 60);
    const at = new Date(Date.now() - 1000);
    const done = await answer(
      returnEarly(staff(), shop, r.orderId, r.rentalIds[0], {
        returned_at: t(at),
        charge: earlyCharge(r.bike.id, at, r.endsAt, 2700),
      }),
    );
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true, state: "returned", refund_due: 0 });
    expect(blockEnd(r.reservationIds[0])).toBe(t(at));
    expect(linesOf(r.orderId)).toBe("period 3000 closed,credit -2700");
    const m = await money(shop, r.orderId);
    expect([m.balance, m.open, m.credit]).toEqual([300, 300, 0]);
    // The freed time can be booked at once.
    const next = await order(shop, [{ product: r.bike.id, from: day(2), to: day(3), unit: r.bike.units[0] }]);
    expect(next.orderId).toBeTruthy();
    expect(brokenInvariants(shop)).toEqual([]);
  });

  it("paid: the unused part is the customer's credit; refund_due when the shop's choice is refund", async () => {
    const r = await outRental(-24 * 60, 10 * 24 * 60);
    await serverPays(shop, r.orderId, 3000);
    const at = new Date(Date.now() - 1000);
    const done = await answer(
      returnEarly(staff(), shop, r.orderId, r.rentalIds[0], {
        returned_at: t(at),
        charge: earlyCharge(r.bike.id, at, r.endsAt, 2700, "refund"),
      }),
    );
    expect(done).toMatchObject({ ok: true, refund_due: 2700 });
    expect((await money(shop, r.orderId)).credit).toBe(2700);
  });

  it("no_charge: a charge of 0; a leftover the shop does not allow, a charge above 0, or a return after the end are refused", async () => {
    const r = await outRental(-24 * 60, 10 * 24 * 60);
    const at = new Date(Date.now() - 1000);
    setRentalSettings(shop, { leftoverOptions: ["credit"], leftoverDefault: "credit" });
    expect(
      await answer(
        returnEarly(staff(), shop, r.orderId, r.rentalIds[0], {
          returned_at: t(at),
          charge: earlyCharge(r.bike.id, at, r.endsAt, 0, "no_charge"),
        }),
      ),
    ).toMatchObject({ ok: false, reason: "not_allowed" });
    setRentalSettings(shop, { leftoverOptions: ["credit", "refund", "no_charge"] });
    const positive = earlyCharge(r.bike.id, at, r.endsAt, 100);
    positive.lines = [{ ...positive.lines[0], amount: 100 }];
    positive.total = 100;
    positive.snapshot = { ...positive.snapshot, non_taxable: 100 };
    expect(
      (await returnEarly(staff(), shop, r.orderId, r.rentalIds[0], { returned_at: t(at), charge: positive }))
        .error?.message,
    ).toBe("invalid_charge");
    expect(
      await answer(
        returnEarly(staff(), shop, r.orderId, r.rentalIds[0], {
          returned_at: t(at),
          charge: earlyCharge(r.bike.id, at, r.endsAt, 0, "no_charge"),
        }),
      ),
    ).toMatchObject({ ok: true });
    expect((await money(shop, r.orderId)).open).toBe(3000);
    const ended = await outRental(-600, -30);
    expect(
      await answer(
        returnEarly(staff(), shop, ended.orderId, ended.rentalIds[0], {
          charge: earlyCharge(ended.bike.id, new Date(), ended.endsAt, 0, "no_charge"),
        }),
      ),
    ).toMatchObject({ ok: false, reason: "not_early" });
  });

  it("revert_return undoes it: periods open again, the credit charge voided (its credit set against the unpaid booking given back), the block back", async () => {
    const r = await outRental(-24 * 60, 10 * 24 * 60);
    const at = new Date(Date.now() - 1000);
    const booked = blockEnd(r.reservationIds[0]);
    await answer(
      returnEarly(staff(), shop, r.orderId, r.rentalIds[0], {
        returned_at: t(at),
        charge: earlyCharge(r.bike.id, at, r.endsAt, 2700),
      }),
    );
    setStaff(shop, "staff_can_revert", true);
    const reverted = await answer(revertReturn(staff(), shop, r.orderId, r.rentalIds[0]));
    setStaff(shop, "staff_can_revert", false);
    expect(reverted, JSON.stringify(reverted)).toMatchObject({ ok: true, state: "picked_up" });
    expect(linesOf(r.orderId)).toBe("period 3000,credit -2700");
    expect(chargesOf(r.orderId).map((c) => [c.kind, c.status])).toEqual([
      ["booking", "open"],
      ["early_return", "void"],
    ]);
    expect(blockEnd(r.reservationIds[0])).toBe(booked);
    expect((await money(shop, r.orderId)).open).toBe(3000);
    expect(brokenInvariants(shop)).toEqual([]);
  });
});

describe("edit_return_time (§6.3, decision 7)", () => {
  /** A rental returned 3 hours late with a late charge of 500. */
  async function lateReturn(options: { paid?: number } = {}) {
    const r = await outRental(-600, -240, { charge: 1000 });
    if (options.paid) await serverPays(shop, r.orderId, options.paid);
    const at = new Date(Date.now() - 60_000);
    const back = await answer(
      returnRental(staff(), shop, r.orderId, r.rentalIds[0], {
        returned_at: t(at),
        late_charge: lateCharge([{ index: 0, productId: r.bike.id, endsAt: r.endsAt }], at, 500),
      }),
    );
    expect(back, JSON.stringify(back)).toMatchObject({ ok: true, late: true });
    return { ...r, at, lateId: back.charge_id as string };
  }

  it("without money on the late charge: voided and replaced (here by none: the new time is not late)", async () => {
    const r = await lateReturn();
    // At the booked end: on time at the default grace of 0 (charge rules CR2).
    const onTime = new Date(r.endsAt.getTime());
    const done = await answer(
      editReturnTime(staff(), shop, r.orderId, r.rentalIds[0], {
        returned_at: t(onTime),
        was_returned_at: t(r.at),
        reason: "Wrong time typed",
      }),
    );
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true, late: false, with_money: false });
    expect(chargesOf(r.orderId).map((c) => [c.kind, c.status])).toEqual([
      ["booking", "open"],
      ["late_return", "void"],
    ]);
    expect(sql(`select return_charge_id is null from platform.rentals where id = '${r.rentalIds[0]}';`).out).toBe("t");
    // Never moves a block.
    expect(blockEnd(r.reservationIds[0])).not.toBe(t(onTime));
    expect(
      sql(`select count(*) from platform.audit_events where entity_id = '${r.orderId}' and action = 'edit_return_time' and after ->> 'reason' = 'Wrong time typed';`).out,
    ).toBe("1");
  });

  it("later, without money: the new late charge replaces the old as the return's charge", async () => {
    const r = await lateReturn();
    const later = new Date(r.at.getTime() + 30_000);
    const done = await answer(
      editReturnTime(staff(), shop, r.orderId, r.rentalIds[0], {
        returned_at: t(later),
        was_returned_at: t(r.at),
        reason: "Came back later",
        late_charge: lateCharge([{ index: 0, productId: r.bike.id, endsAt: r.endsAt }], later, 550),
      }),
    );
    expect(done).toMatchObject({ ok: true, late: true });
    expect(chargesOf(r.orderId).map((c) => [c.kind, c.status, c.total])).toEqual([
      ["booking", "open", 1000],
      ["late_return", "void", 500],
      ["late_return", "open", 550],
    ]);
    expect(sql(`select return_charge_id::text from platform.rentals where id = '${r.rentalIds[0]}';`).out).toBe(done.charge_id);
  });

  it("§14: a mistaken late return on an order with credit: the credit went onto the late charge, revert is refused, the time edit gives it back as a difference", async () => {
    // Paid 1500 on a 1000 booking through the server: 500 credit, which the
    // late charge takes as soon as it is stored.
    const r = await lateReturn({ paid: 1500 });
    expect((await money(shop, r.orderId)).credit).toBe(0);
    setStaff(shop, "staff_can_revert", true);
    expect(await answer(revertReturn(staff(), shop, r.orderId, r.rentalIds[0]))).toMatchObject({
      ok: false,
      reason: "charge_has_money",
    });
    setStaff(shop, "staff_can_revert", false);
    // At the booked end: on time at the default grace of 0 (charge rules CR2).
    const onTime = new Date(r.endsAt.getTime());
    const ask = (difference?: unknown) =>
      editReturnTime(staff(), shop, r.orderId, r.rentalIds[0], {
        returned_at: t(onTime),
        was_returned_at: t(r.at),
        reason: "Mistaken late return",
        ...(difference ? { difference } : {}),
      });
    expect(await answer(ask())).toMatchObject({ ok: false, reason: "difference_needed", amount: -500 });
    const difference = {
      kind: "difference",
      priced_at: new Date().toISOString(),
      total: -500,
      tax_total: 0,
      rate_groups: [],
      snapshot: { non_taxable: -500 },
      lines: [{ rental: 0, kind: "credit", product_id: r.bike.id, product_type: "vehicle", amount: -500 }],
    };
    // A difference of another amount than the change is refused the same way.
    expect(
      await answer(ask({ ...difference, total: -400, snapshot: { non_taxable: -400 }, lines: [{ ...difference.lines[0], amount: -400 }] })),
    ).toMatchObject({ ok: false, reason: "difference_needed", amount: -500 });
    expect(await answer(ask(difference))).toMatchObject({ ok: true, with_money: true });
    const m = await money(shop, r.orderId);
    expect([m.balance, m.open, m.credit]).toEqual([-500, 0, 500]);
    // The paid late charge is never edited or voided.
    expect(chargesOf(r.orderId).map((c) => [c.kind, c.status, c.total])).toEqual([
      ["booking", "open", 1000],
      ["late_return", "open", 500],
      ["difference", "open", -500],
    ]);
    // A second edit is a difference from what the return now comes to (0).
    const back = new Date(r.at.getTime() + 10_000);
    expect(
      await answer(
        editReturnTime(staff(), shop, r.orderId, r.rentalIds[0], {
          returned_at: t(back),
          was_returned_at: t(onTime),
          reason: "It was late after all",
          late_charge: lateCharge([{ index: 0, productId: r.bike.id, endsAt: r.endsAt }], back, 500),
        }),
      ),
    ).toMatchObject({ ok: false, reason: "difference_needed", amount: 500 });
    expect(brokenInvariants(shop)).toEqual([]);
  });

  it("who and when: the setting off, the server, a future time, an archived or stale return are refused", async () => {
    const r = await lateReturn();
    const ask = (client = staff(), at = new Date(r.endsAt.getTime() + 10 * 60_000), was = r.at) =>
      editReturnTime(client, shop, r.orderId, r.rentalIds[0], {
        returned_at: t(at),
        was_returned_at: t(was),
        reason: "x",
      });
    sql(`update platform.tenants set staff_can_edit_return_time = false where id = '${shop.id}';`);
    expect(await answer(ask())).toMatchObject({ reason: "not_allowed" });
    sql(`update platform.tenants set staff_can_edit_return_time = true where id = '${shop.id}';`);
    // A correction is a person's: the server has no grant at all.
    const { serviceClient } = await import("./helpers");
    expect((await ask(serviceClient())).error?.message).toContain("permission denied");
    expect(await answer(ask(shop.members.mechanic.db))).toMatchObject({ reason: "not_allowed" });
    expect(await answer(ask(staff(), minutes(10)))).toMatchObject({ reason: "in_the_future" });
    expect(await answer(ask(staff(), undefined, minutes(-500)))).toMatchObject({ reason: "try_again" });
    expect(await answer(ask(staff(), r.at))).toMatchObject({ reason: "unchanged" });
    sql(`update platform.orders set status = 'archived' where id = '${r.orderId}';`);
    expect(await answer(ask())).toMatchObject({ reason: "not_booked" });
    sql(`update platform.orders set status = 'booked' where id = '${r.orderId}';`);
  });
});

describe("the credit line inside a charge (re-check of PR 79)", () => {
  it("a credit line is refused outside a difference, a swap or an early return", async () => {
    const bike = await vehicle(shop);
    const bad = await shop.members.staff.db.rpc("create_order" as never, {
      p_tenant_id: shop.id,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "draft",
        lines: [
          {
            product_id: bike.id,
            location_id: shop.locationId,
            starts_at: t(day(30)),
            ends_at: t(day(31)),
            quantity: 1,
          },
        ],
        charges: [
          {
            kind: "booking",
            priced_at: new Date().toISOString(),
            total: 500,
            tax_total: 0,
            rate_groups: [],
            snapshot: { non_taxable: 500 },
            lines: [
              { rental: 0, kind: "period", product_id: bike.id, product_type: "vehicle", amount: 800 },
              { rental: 0, kind: "credit", product_id: bike.id, product_type: "vehicle", amount: -300 },
            ],
          },
        ],
      },
    } as never);
    expect(bad.error?.message).toBe("invalid_charge");
  });
});

describe("derived state after a swap", () => {
  it("a swapped rental reads picked up, not mixed", async () => {
    const a = await vehicle(shop);
    const b = await vehicle(shop);
    const r = await outRental(-24 * 60, 10 * 24 * 60, { bike: a });
    const at = new Date(Date.now() - 1000);
    await answer(
      swapUnit(staff(), shop, r.orderId, r.rentalIds[0], {
        unit_id: b.units[0],
        was_unit_id: a.units[0],
        at: t(at),
        charge: swapCharge(b.id, a.id, at, r.endsAt, 1800, 1500),
      }),
    );
    expect(stateOf(shop, r.orderId)).toBe("picked_up");
  });
});
