/**
 * A return dated before now (migration 20261207000100; Mark, 3 Dec 2026,
 * after the Fable review of PR 106): more than two minutes back it needs
 * staff_can_edit_return_time (owners and managers always) and a reason,
 * kept on the return's audit event and shown in the order's History. Late
 * is then judged on that time. "Now" (no time, or within two minutes) needs
 * neither.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import {
  answer,
  minutes,
  order,
  // Also hands over a booking whose time is over, for the late returns here.
  pickUpEnded as pickUp,
  returnRental,
  service,
  vehicle,
} from "./order-status";

let shop: TestTenant;
beforeAll(async () => {
  shop = await createTenant("returntime", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  // A grace of 60 minutes (the default before charge rules CR2, now 0), so
  // a return dated ten minutes past the end is on time; each order takes it.
  sql(`update platform.tenants set late_return_grace_minutes = 60 where id = '${shop.id}';`);
}, 120_000);
afterAll(async () => deleteTenant(shop));

const editReturnTime = (on: boolean) =>
  sql(
    `update platform.tenants set staff_can_edit_return_time = ${on}, staff_can_waive_late_charge = false where id = '${shop.id}';`,
  );

/** This moment by the database's clock, which judges "before now". */
const dbNow = () =>
  Number(sql(`select round(extract(epoch from clock_timestamp()) * 1000)::bigint;`).out.split(/\s+/).pop());

/** A rental picked up ten hours ago and due back ten hours from now: on time. */
async function onTimeOut() {
  const bike = await vehicle(shop, 1);
  const booked = await order(shop, [
    { product: bike.id, from: minutes(-600), to: minutes(600), unit: bike.units[0] },
  ]);
  expect((await answer(pickUp(shop.members.staff.db, shop, booked.orderId))).ok).toBe(true);
  sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${booked.orderId}';`);
  return booked;
}

/** A rental picked up ten hours ago and due back three hours ago: late now. */
async function lateOut() {
  const bike = await vehicle(shop, 1);
  const booked = await order(shop, [
    { product: bike.id, from: minutes(-600), to: minutes(-180), unit: bike.units[0] },
  ]);
  expect((await answer(pickUp(shop.members.staff.db, shop, booked.orderId))).ok).toBe(true);
  sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${booked.orderId}';`);
  return booked;
}

describe("a return dated before now", () => {
  it("is refused to staff who may not edit a return time (the review's proof), and stays late", async () => {
    editReturnTime(false);
    const booked = await lateOut();
    const staff = shop.members.staff.db;
    const back = await answer(
      returnRental(staff, shop, booked.orderId, booked.rentalIds[0], {
        returned_at: minutes(-180).toISOString(),
        reason: "Came back on time, entered late",
      }),
    );
    expect(back).toEqual({ ok: false, reason: "back_dated_not_allowed" });
    // Now it is still late, and a charge is needed.
    const now = await answer(returnRental(staff, shop, booked.orderId, booked.rentalIds[0]));
    expect(now.reason).toBe("late_charge_needed");
  });

  it("is taken from staff who may, with a reason: late is judged on that time and the reason is in History", async () => {
    editReturnTime(true);
    const booked = await lateOut();
    const staff = shop.members.staff.db;
    const back = await answer(
      returnRental(staff, shop, booked.orderId, booked.rentalIds[0], {
        returned_at: minutes(-170).toISOString(),
        reason: "Came back on time, entered late",
      }),
    );
    expect(back).toMatchObject({ ok: true, late: false, charge_id: null });
    const history = await staff.rpc("order_history", {
      p_tenant_id: shop.id,
      p_order_id: booked.orderId,
    });
    const events = (history.data as unknown as {
      events: { event: string; detail: Record<string, unknown> }[];
    }).events;
    expect(events.find((e) => e.event === "return")?.detail).toMatchObject({
      reason: "Came back on time, entered late",
      late: false,
    });
  });

  it("needs a reason, from anyone who may", async () => {
    editReturnTime(true);
    for (const role of ["staff", "owner"] as const) {
      const booked = await lateOut();
      for (const reason of [undefined, "   "]) {
        const back = await answer(
          returnRental(shop.members[role].db, shop, booked.orderId, booked.rentalIds[0], {
            returned_at: minutes(-170).toISOString(),
            ...(reason === undefined ? {} : { reason }),
          }),
        );
        expect(back, `${role} ${JSON.stringify(reason)}`).toEqual({
          ok: false,
          reason: "reason_needed",
        });
      }
    }
  });

  it("is taken from owners and managers whatever the staff setting", async () => {
    editReturnTime(false);
    for (const role of ["owner", "manager"] as const) {
      const booked = await lateOut();
      const back = await answer(
        returnRental(shop.members[role].db, shop, booked.orderId, booked.rentalIds[0], {
          returned_at: minutes(-170).toISOString(),
          reason: "Entered late",
        }),
      );
      expect(back, role).toMatchObject({ ok: true, late: false });
    }
  });

  it("is not needed for now: no time, or one within two minutes, needs no permission and no reason", async () => {
    editReturnTime(false);
    const staff = shop.members.staff.db;
    for (const at of [null, minutes(-1)]) {
      const bike = await vehicle(shop, 1);
      const booked = await order(shop, [
        { product: bike.id, from: minutes(-600), to: minutes(600), unit: bike.units[0] },
      ]);
      expect((await answer(pickUp(staff, shop, booked.orderId))).ok).toBe(true);
      sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${booked.orderId}';`);
      const back = await answer(
        returnRental(
          staff,
          shop,
          booked.orderId,
          booked.rentalIds[0],
          at ? { returned_at: at.toISOString() } : null,
        ),
      );
      expect(back, String(at)).toMatchObject({ ok: true });
    }
  });

  it("is refused to the server, which edits no return time, reason or not (re-check of PR 106)", async () => {
    editReturnTime(true);
    const booked = await lateOut();
    const back = await answer(
      returnRental(service, shop, booked.orderId, booked.rentalIds[0], {
        returned_at: minutes(-170).toISOString(),
        reason: "Entered late",
      }),
    );
    expect(back).toEqual({ ok: false, reason: "back_dated_not_allowed" });
  });

  it("starts just past two minutes by the database's clock: inside is now, past is back-dated (re-check of PR 106)", async () => {
    editReturnTime(false);
    const staff = shop.members.staff.db;
    const past = await onTimeOut();
    const refused = await answer(
      returnRental(staff, shop, past.orderId, past.rentalIds[0], {
        returned_at: new Date(dbNow() - 125_000).toISOString(),
      }),
    );
    expect(refused).toEqual({ ok: false, reason: "back_dated_not_allowed" });
    const inside = await onTimeOut();
    const taken = await answer(
      returnRental(staff, shop, inside.orderId, inside.rentalIds[0], {
        returned_at: new Date(dbNow() - 100_000).toISOString(),
      }),
    );
    expect(taken).toMatchObject({ ok: true, late: false });
  });

  it("no_late_charge (a late time priced at ฿0, Mark 3 Dec 2026): true only, with the time priced, never with a charge or a waiver; on time it is not_late", async () => {
    editReturnTime(true);
    const booked = await lateOut();
    const at = minutes(-1).toISOString();
    for (const request of [
      // null is not "absent": exactly true or no key (review of PR 110).
      { returned_at: at, no_late_charge: null },
      { returned_at: at, no_late_charge: false },
      { returned_at: at, no_late_charge: "yes" },
      { no_late_charge: true },
      { returned_at: at, no_late_charge: true, waive_reason: "x" },
      { returned_at: at, no_late_charge: true, late_charge: { kind: "late_return" } },
    ]) {
      const sent = await returnRental(shop.members.owner.db, shop, booked.orderId, booked.rentalIds[0], request);
      expect(sent.error?.message, JSON.stringify(request)).toBe("invalid_request");
    }
    const onTime = await onTimeOut();
    expect(
      await answer(
        returnRental(shop.members.staff.db, shop, onTime.orderId, onTime.rentalIds[0], {
          returned_at: minutes(-1).toISOString(),
          no_late_charge: true,
        }),
      ),
    ).toEqual({ ok: false, reason: "not_late" });
  });

  it("refuses a reason that is not text or is too long", async () => {
    editReturnTime(true);
    const booked = await lateOut();
    for (const reason of [42, "x".repeat(501)]) {
      const sent = await returnRental(
        shop.members.owner.db,
        shop,
        booked.orderId,
        booked.rentalIds[0],
        { returned_at: minutes(-170).toISOString(), reason },
      );
      expect(sent.error?.message, String(reason).slice(0, 5)).toBe("invalid_request");
    }
  });
});
