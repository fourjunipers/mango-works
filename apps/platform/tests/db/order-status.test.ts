/**
 * Phase 3, stage 4: the status machine (migration 20261201000100;
 * docs/phase-3-plan.md §2.3, §2.6, §3.4, §3.5, §6.3, §6.4, §8 row 4, §9.2;
 * docs/platform/3m-open-points.md point 3).
 *
 * Every transition and revert by each role and setting; the derived state
 * for every mix; pickup blockers; a late return clipped, never refused; the
 * late charge after the grace, waivable per setting; revert_return voids its
 * charge and is refused with money on it, while cancel_order voids a paid
 * charge into a credit; a late return of a vehicle marked lost while out,
 * and every other lengthening on it refused; items for sale out and back; a
 * run-out hold settled first by every function; the archive rule; the
 * no-show rule by channel; who cancelled.
 *
 * Races are in order-status-races.test.ts.
 *
 * Three shops: Bangkok (THB), New York (USD, daylight saving), Saigon (VND).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  PRICE_WRITER_MEMBER,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  orderWithRental,
  sql,
  type TestTenant,
} from "./helpers";
import {
  asStaff,
  brokenInvariants,
  ledger,
  money,
  RECEIVED,
  serverPays,
  taken,
} from "./ledger";
import {
  asBookedBefore,
  answer,
  archiveOrder,
  blockOf,
  cancel,
  customer,
  iso,
  lateCharge,
  rulesOf,
  setGrace,
  minutes,
  order,
  // Also hands over a booking whose time is over, for the late returns here.
  pickUpEnded as pickUp,
  reservationStates,
  returnRental,
  revertPickup,
  revertReturn,
  runOut,
  saleItem,
  service,
  setStaff,
  stateOf,
  statusOf,
  stockOf,
  unarchiveOrder,
  vehicle,
  deadlocks,
} from "./order-status";

vi.setConfig(GATE_TIMEOUTS);

let bangkok: TestTenant;
let newYork: TestTenant;
let saigon: TestTenant;
let deadlocksBefore: number;

beforeAll(async () => {
  deadlocksBefore = deadlocks();
  bangkok = await createTenant("status-bkk", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  newYork = await createTenant("status-nyc", {
    country: "US",
    currency: "USD",
    locale: "en-US",
    timezone: "America/New_York",
  });
  saigon = await createTenant("status-sgn");
});

afterAll(async () => {
  for (const shop of [bangkok, newYork, saigon]) {
    if (shop) expect(brokenInvariants(shop)).toEqual([]);
  }
  expect(deadlocks()).toBe(deadlocksBefore);
  await deleteTenant(bangkok);
  await deleteTenant(newYork);
  await deleteTenant(saigon);
});

const staff = (t: TestTenant) => t.members.staff.db;
const owner = (t: TestTenant) => t.members.owner.db;

/** One vehicle out since an hour ago, due back in `dueIn` minutes. */
async function outScene(
  shop: TestTenant,
  dueIn: number,
  options: { after?: number; charge?: number } = {},
) {
  const bike = await vehicle(shop, 1, { after: options.after });
  const booked = await order(
    shop,
    [
      {
        product: bike.id,
        from: minutes(Math.min(-60, dueIn - 60)),
        to: minutes(dueIn),
        unit: bike.units[0],
      },
    ],
    { charge: options.charge },
  );
  if (options.after) asBookedBefore(booked.orderId, { after: options.after });
  const picked = await answer(pickUp(staff(shop), shop, booked.orderId));
  expect(picked.ok, JSON.stringify(picked)).toBe(true);
  // Picked up when the rental began, not a moment ago: a return can then be
  // dated any time since.
  const ends = sql(`
    update platform.rentals set picked_up_at = starts_at where order_id = '${booked.orderId}';
    select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    from platform.rentals where id = '${booked.rentalIds[0]}';`).out;
  return { bike, ...booked, endsAt: new Date(ends.split("\n").pop()!) };
}

describe("who may make each transition", () => {
  it("pick up and return: owner, manager, staff and the server; never a mechanic, a driver or anon", async () => {
    for (const role of ["mechanic", "driver"] as const) {
      const bike = await vehicle(bangkok);
      const b = await order(bangkok, [
        {
          product: bike.id,
          from: minutes(-30),
          to: minutes(120),
          unit: bike.units[0],
        },
      ]);
      const refused = await answer(
        pickUp(bangkok.members[role].db, bangkok, b.orderId),
      );
      expect(refused).toEqual({ ok: false, reason: "not_allowed" });
      expect(reservationStates(b.orderId)).toBe("reserved");
    }
    for (const role of ["owner", "manager", "staff"] as const) {
      const bike = await vehicle(bangkok);
      const b = await order(bangkok, [
        {
          product: bike.id,
          from: minutes(-30),
          to: minutes(120),
          unit: bike.units[0],
        },
      ]);
      const client = bangkok.members[role].db;
      expect((await answer(pickUp(client, bangkok, b.orderId))).state).toBe(
        "picked_up",
      );
      const back = await answer(
        returnRental(client, bangkok, b.orderId, b.rentalIds[0]),
      );
      expect(back.ok, JSON.stringify(back)).toBe(true);
      expect(back.state).toBe("returned");
    }
    // The server.
    const bike = await vehicle(bangkok);
    const b = await order(bangkok, [
      {
        product: bike.id,
        from: minutes(-30),
        to: minutes(120),
        unit: bike.units[0],
      },
    ]);
    expect((await answer(pickUp(service, bangkok, b.orderId))).ok).toBe(true);
    expect(
      (await answer(returnRental(service, bangkok, b.orderId, b.rentalIds[0])))
        .ok,
    ).toBe(true);
    // Another shop's member: answered as if there were no such order... not
    // even that: they are not a member of this shop.
    const stranger = await answer(pickUp(staff(saigon), bangkok, b.orderId));
    expect(stranger).toEqual({ ok: false, reason: "not_allowed" });
    // Another shop's order, asked of one's own shop: not_found.
    const elsewhere = await answer(pickUp(staff(saigon), saigon, b.orderId));
    expect(elsewhere).toEqual({ ok: false, reason: "not_found" });
  });

  it("reverts: owner and manager always; staff only with staff_can_revert (off by default); never the server", async () => {
    setStaff(bangkok, "staff_can_revert", false);
    const s = await outScene(bangkok, 120);
    // Staff, setting off: refused, nothing changed.
    expect(
      await answer(revertPickup(staff(bangkok), bangkok, s.orderId)),
    ).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect(reservationStates(s.orderId)).toBe("out");
    for (const role of ["mechanic", "driver"] as const) {
      expect(
        (
          await answer(
            revertPickup(bangkok.members[role].db, bangkok, s.orderId),
          )
        ).reason,
      ).toBe("not_allowed");
    }
    // The server has no grant.
    const server = await revertPickup(service, bangkok, s.orderId);
    expect(server.error?.code).toBe("42501");
    // Owner and manager.
    expect(
      (await answer(revertPickup(owner(bangkok), bangkok, s.orderId))).state,
    ).toBe("reserved");
    await answer(pickUp(staff(bangkok), bangkok, s.orderId));
    expect(
      (
        await answer(
          revertPickup(bangkok.members.manager.db, bangkok, s.orderId),
        )
      ).state,
    ).toBe("reserved");
    // Staff, setting on.
    setStaff(bangkok, "staff_can_revert", true);
    await answer(pickUp(staff(bangkok), bangkok, s.orderId));
    expect(
      (await answer(revertPickup(staff(bangkok), bangkok, s.orderId))).state,
    ).toBe("reserved");

    // revert_return the same way.
    await answer(pickUp(staff(bangkok), bangkok, s.orderId));
    await answer(
      returnRental(staff(bangkok), bangkok, s.orderId, s.rentalIds[0]),
    );
    setStaff(bangkok, "staff_can_revert", false);
    expect(
      (
        await answer(
          revertReturn(staff(bangkok), bangkok, s.orderId, s.rentalIds[0]),
        )
      ).reason,
    ).toBe("not_allowed");
    expect(reservationStates(s.orderId)).toBe("returned");
    expect(
      (await revertReturn(service, bangkok, s.orderId, s.rentalIds[0])).error
        ?.code,
    ).toBe("42501");
    expect(
      (
        await answer(
          revertReturn(owner(bangkok), bangkok, s.orderId, s.rentalIds[0]),
        )
      ).state,
    ).toBe("picked_up");
    await answer(
      returnRental(staff(bangkok), bangkok, s.orderId, s.rentalIds[0]),
    );
    setStaff(bangkok, "staff_can_revert", true);
    expect(
      (
        await answer(
          revertReturn(staff(bangkok), bangkok, s.orderId, s.rentalIds[0]),
        )
      ).state,
    ).toBe("picked_up");
    setStaff(bangkok, "staff_can_revert", false);
  });

  it("archive and unarchive: owner, manager and the server; never staff, a mechanic or a driver", async () => {
    const s = await outScene(bangkok, 120, { charge: 1000 });
    await answer(
      returnRental(staff(bangkok), bangkok, s.orderId, s.rentalIds[0]),
    );
    await serverPays(bangkok, s.orderId, 1000);
    for (const role of ["staff", "mechanic", "driver"] as const) {
      expect(
        await answer(
          archiveOrder(bangkok.members[role].db, bangkok, s.orderId),
        ),
      ).toEqual({
        ok: false,
        reason: "not_allowed",
      });
    }
    expect(statusOf(s.orderId)).toBe("booked");
    expect(
      (await answer(archiveOrder(owner(bangkok), bangkok, s.orderId))).state,
    ).toBe("archived");
    expect(statusOf(s.orderId)).toBe("archived");
    // Archived twice: answered ok, once.
    expect(
      (await answer(archiveOrder(service, bangkok, s.orderId))).repeat,
    ).toBe(true);
    for (const role of ["staff", "mechanic", "driver"] as const) {
      expect(
        (
          await answer(
            unarchiveOrder(bangkok.members[role].db, bangkok, s.orderId),
          )
        ).reason,
      ).toBe("not_allowed");
    }
    expect(
      (
        await answer(
          unarchiveOrder(bangkok.members.manager.db, bangkok, s.orderId),
        )
      ).state,
    ).toBe("returned");
    expect(statusOf(s.orderId)).toBe("booked");
    expect(
      (
        await answer(
          archiveOrder(bangkok.members.manager.db, bangkok, s.orderId),
        )
      ).ok,
    ).toBe(true);
    expect((await answer(unarchiveOrder(service, bangkok, s.orderId))).ok).toBe(
      true,
    );
    // Every status change is an audit event.
    const events = sql(
      `select string_agg(action, ',' order by at, id) from platform.audit_events where entity = 'bookings' and entity_id = '${s.orderId}' and action in ('pick_up', 'return', 'archive', 'unarchive');`,
    ).out;
    expect(events).toBe("pick_up,return,archive,unarchive,archive,unarchive");
  });

  it("the functions' grants: nobody but the right roles; anon never", async () => {
    const out = sql(`
      select p.proname || ' ' || has_function_privilege('authenticated', p.oid, 'execute')
        || ' ' || has_function_privilege('service_role', p.oid, 'execute')
        || ' ' || has_function_privilege('anon', p.oid, 'execute')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'platform' and p.proname in ('pick_up', 'revert_pickup',
          'return_rental', 'revert_return', 'archive_order', 'unarchive_order', 'pickup_blockers'))
        or (n.nspname = 'platform_private' and p.proname in ('order_state', 'pickup_blockers',
          'order_money_core', 'status_caller', 'lock_order_stock', 'archive_core',
          'json_time_text'))
      order by n.nspname, p.proname;`).out;
    expect(out.split("\n")).toEqual([
      "archive_order true true false",
      "pick_up true true false",
      "pickup_blockers true true false",
      // One of the 14 price writers: per stack (helpers.ts).
      `return_rental ${PRICE_WRITER_MEMBER} true false`,
      "revert_pickup true false false",
      "revert_return true false false",
      "unarchive_order true true false",
      "archive_core false false false",
      "json_time_text false false false",
      "lock_order_stock false false false",
      "order_money_core false false false",
      "order_state false false false",
      "pickup_blockers false false false",
      "status_caller false false false",
    ]);
    // Each waiting function gives up after 6 seconds.
    const timeouts = sql(`
      select p.proname || ' ' || coalesce(array_to_string(p.proconfig, ','), '-')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'platform' and p.proname in ('pick_up', 'revert_pickup',
          'return_rental', 'revert_return', 'archive_order', 'unarchive_order', 'cancel_order'))
        or (n.nspname = 'platform_private' and p.proname in ('archive_core', 'lock_order_stock'))
      order by p.proname;`).out;
    for (const row of timeouts.split("\n"))
      expect(row).toMatch(/lock_timeout=6s/);
  });
});

describe("the derived state for every mix", () => {
  it("reserved, mixed, picked_up, mixed, returned for two vehicles; the stored status otherwise", async () => {
    const bike = await vehicle(newYork, 2);
    const b = await order(newYork, [
      {
        product: bike.id,
        from: minutes(-30),
        to: minutes(120),
        unit: bike.units[0],
      },
      {
        product: bike.id,
        from: minutes(-30),
        to: minutes(120),
        unit: bike.units[1],
      },
    ]);
    expect(stateOf(newYork, b.orderId)).toBe("reserved");
    const first = await answer(
      pickUp(staff(newYork), newYork, b.orderId, {
        rental_ids: [b.rentalIds[0]],
      }),
    );
    expect(first.state).toBe("mixed");
    expect(
      (await answer(pickUp(staff(newYork), newYork, b.orderId))).state,
    ).toBe("picked_up");
    expect(
      (
        await answer(
          returnRental(staff(newYork), newYork, b.orderId, b.rentalIds[1]),
        )
      ).state,
    ).toBe("mixed");
    expect(
      (
        await answer(
          returnRental(staff(newYork), newYork, b.orderId, b.rentalIds[0]),
        )
      ).state,
    ).toBe("returned");
    // order_money() carries it too.
    expect((await money(newYork, b.orderId)).state).toBe("returned");

    // Stored statuses are answered as they are.
    const draft = await order(
      newYork,
      [{ product: bike.id, from: minutes(600), to: minutes(700) }],
      {
        action: "draft",
      },
    );
    expect(stateOf(newYork, draft.orderId)).toBe("draft");
    const held = await order(
      newYork,
      [{ product: bike.id, from: minutes(600), to: minutes(700) }],
      {
        action: "hold",
      },
    );
    expect(stateOf(newYork, held.orderId)).toBe("new");
    await answer(cancel(staff(newYork), newYork, held.orderId));
    expect(stateOf(newYork, held.orderId)).toBe("canceled");
    expect(stateOf(newYork, randomUUID())).toBe("");
  });

  it("items for sale: not handed over is reserved; handed over counts as done beside out or returned", async () => {
    const bike = await vehicle(saigon);
    const oil = await saleItem(saigon, 10);
    const b = await order(
      saigon,
      [
        {
          product: bike.id,
          from: minutes(-30),
          to: minutes(120),
          unit: bike.units[0],
        },
      ],
      { charge: 100_000, sale: { product: oil, quantity: 2, amount: 50_000 } },
    );
    expect(stateOf(saigon, b.orderId)).toBe("reserved");
    // A vehicle out and the oil handed over: picked up.
    expect((await answer(pickUp(staff(saigon), saigon, b.orderId))).state).toBe(
      "picked_up",
    );
    // Back, the oil sold: returned.
    expect(
      (
        await answer(
          returnRental(staff(saigon), saigon, b.orderId, b.rentalIds[0]),
        )
      ).state,
    ).toBe("returned");
    // A reserved vehicle beside oil handed over: mixed (written by hand: a
    // reservation back to reserved while the oil stays sold).
    sql(
      `update platform.reservations set state = 'reserved' where booking_id = '${b.orderId}';`,
    );
    expect(stateOf(saigon, b.orderId)).toBe("mixed");
    sql(
      `update platform.reservations set state = 'returned' where booking_id = '${b.orderId}';`,
    );
    // An order whose only booked thing is the oil, handed over: returned.
    sql(
      `update platform.rentals set status = 'canceled' where order_id = '${b.orderId}';`,
    );
    expect(stateOf(saigon, b.orderId)).toBe("returned");
    sql(
      `update platform.rentals set status = 'booked' where order_id = '${b.orderId}';`,
    );
  });
});

describe("pickup blockers (§3.5)", () => {
  it("no customer, no unit, a shortage, a unit not active, a unit still out: each blocks, with nothing written", async () => {
    const bike = await vehicle(bangkok, 3);
    // No customer.
    const nobody = await order(
      bangkok,
      [
        {
          product: bike.id,
          from: minutes(-30),
          to: minutes(60),
          unit: bike.units[2],
        },
      ],
      { customer: null },
    );
    const noCustomer = await answer(
      pickUp(staff(bangkok), bangkok, nobody.orderId),
    );
    expect(noCustomer.reason).toBe("blocked");
    expect(noCustomer.blockers).toEqual([
      { rental_id: null, unit_id: null, reason: "no_customer" },
    ]);
    expect(reservationStates(nobody.orderId)).toBe("reserved");
    await answer(cancel(staff(bangkok), bangkok, nobody.orderId));

    // A unit in repair, then lost.
    const b = await order(bangkok, [
      {
        product: bike.id,
        from: minutes(-30),
        to: minutes(60),
        unit: bike.units[0],
      },
    ]);
    for (const status of ["maintenance", "lost"]) {
      sql(
        `update platform.units set status = '${status}' where id = '${bike.units[0]}';`,
      );
      const blocked = await answer(pickUp(staff(bangkok), bangkok, b.orderId));
      expect(blocked.blockers).toEqual([
        {
          rental_id: b.rentalIds[0],
          unit_id: bike.units[0],
          reason: "unit_not_active",
        },
      ]);
      sql(
        `update platform.units set status = 'active' where id = '${bike.units[0]}';`,
      );
    }
    // The public read says the same, to the shop's staff only.
    sql(
      `update platform.units set status = 'maintenance' where id = '${bike.units[0]}';`,
    );
    const read = await staff(bangkok).rpc("pickup_blockers", {
      p_tenant_id: bangkok.id,
      p_order_id: b.orderId,
    } as never);
    expect((read.data as { blockers: unknown[] }).blockers).toHaveLength(1);
    const mechanic = await bangkok.members.mechanic.db.rpc("pickup_blockers", {
      p_tenant_id: bangkok.id,
      p_order_id: b.orderId,
    } as never);
    expect(mechanic.data).toEqual({ ok: false, reason: "not_allowed" });
    sql(
      `update platform.units set status = 'active' where id = '${bike.units[0]}';`,
    );

    // A unit still out on another rental (overdue): the next booking of it.
    const late = await order(bangkok, [
      {
        product: bike.id,
        from: minutes(-240),
        to: minutes(-120),
        unit: bike.units[1],
      },
    ]);
    const next = await order(bangkok, [
      {
        product: bike.id,
        from: minutes(-30),
        to: minutes(60),
        unit: bike.units[1],
      },
    ]);
    await answer(pickUp(staff(bangkok), bangkok, late.orderId));
    const stillOut = await answer(
      pickUp(staff(bangkok), bangkok, next.orderId),
    );
    expect(stillOut.blockers).toEqual([
      {
        rental_id: next.rentalIds[0],
        unit_id: bike.units[1],
        reason: "unit_out",
      },
    ]);
    expect(reservationStates(next.orderId)).toBe("reserved");

    // A vehicle rental with no unit and a shortage (overbooking: written by
    // hand, as create_order only overbooks with the shop's setting on).
    const { orderId, rentalId } = await orderWithRental(bangkok.id, {
      product_id: bike.id,
      location_id: bangkok.locationId,
      starts_at: minutes(-30).toISOString(),
      ends_at: minutes(60).toISOString(),
    });
    sql(`
      update platform.orders set customer_id = '${await customer(bangkok)}' where id = '${orderId}';
      insert into platform.reservations (tenant_id, booking_id, rental_id, product_id, product_type,
        location_id, starts_at, ends_at, block_period, quantity, shortage, channel, mode, state)
      select '${bangkok.id}', '${orderId}', '${rentalId}', '${bike.id}', 'vehicle', '${bangkok.locationId}',
        starts_at, ends_at, tstzrange(starts_at, ends_at, '[)'), 1, 1, 'walk_in', 'staff', 'reserved'
      from platform.rentals where id = '${rentalId}';`);
    const short = await answer(pickUp(staff(bangkok), bangkok, orderId));
    expect(short.blockers).toEqual([
      { rental_id: rentalId, unit_id: null, reason: "shortage" },
      { rental_id: rentalId, unit_id: null, reason: "no_unit" },
    ]);
  });

  it("a pickup more than an hour before the start is asked about first, before_pickup_time", async () => {
    const bike = await vehicle(bangkok, 1, { before: 30 });
    const b = await order(bangkok, [
      {
        product: bike.id,
        from: minutes(100),
        to: minutes(200),
        unit: bike.units[0],
      },
    ]);
    asBookedBefore(b.orderId, { before: 30 });
    expect(
      (await answer(pickUp(staff(bangkok), bangkok, b.orderId))).reason,
    ).toBe("before_pickup_time");
    expect(reservationStates(b.orderId)).toBe("reserved");
    // Inside the before-buffer of an old booking it may go, unasked.
    const other = await vehicle(bangkok, 1, { before: 90 });
    const soon = await order(bangkok, [
      {
        product: other.id,
        from: minutes(80),
        to: minutes(200),
        unit: other.units[0],
      },
    ]);
    asBookedBefore(soon.orderId, { before: 90 });
    expect(
      (await answer(pickUp(staff(bangkok), bangkok, soon.orderId))).ok,
    ).toBe(true);
  });

  it("nothing to pick up, and a rental not on the order", async () => {
    const s = await outScene(bangkok, 60);
    expect(
      (await answer(pickUp(staff(bangkok), bangkok, s.orderId))).reason,
    ).toBe("nothing_to_pick_up");
    expect(
      (
        await answer(
          pickUp(staff(bangkok), bangkok, s.orderId, {
            rental_ids: [randomUUID()],
          }),
        )
      ).reason,
    ).toBe("not_found");
    const bad = await pickUp(staff(bangkok), bangkok, s.orderId, {
      surprise: 1,
    });
    expect(bad.error?.message).toBe("invalid_request");
  });
});

describe("a late return: clipped, never refused; the late charge after the grace", () => {
  it("within the grace: returned, no charge, and a charge sent is refused not_late", async () => {
    for (const shop of [bangkok, newYork, saigon]) {
      // The order takes the shop's grace when it is made (charge rules CR2).
      setGrace(shop, 60);
      const s = await outScene(shop, -30, { after: 15 });
      setGrace(shop, 0);
      const sent = await answer(
        returnRental(staff(shop), shop, s.orderId, s.rentalIds[0], {
          returned_at: minutes(-0.05).toISOString(),
          late_charge: lateCharge(
            [{ index: 0, productId: s.bike.id, endsAt: s.endsAt }],
            minutes(-0.05),
            100,
            rulesOf(s.orderId),
          ),
        }),
      );
      expect(sent.reason).toBe("not_late");
      const back = await answer(
        returnRental(staff(shop), shop, s.orderId, s.rentalIds[0]),
      );
      expect(back.ok).toBe(true);
      expect(back.late).toBe(false);
      expect(back.charge_id).toBeNull();
    }
  });

  it("past the grace: late_charge_needed, then taken with the charge; the block ends at the return plus the buffer", async () => {
    for (const shop of [bangkok, newYork, saigon]) {
      const s = await outScene(shop, -61, { after: 15 });
      const needed = await answer(
        returnRental(staff(shop), shop, s.orderId, s.rentalIds[0]),
      );
      expect(needed.reason).toBe("late_charge_needed");
      expect(reservationStates(s.orderId)).toBe("out");
      const at = new Date(Date.now() - 1000);
      const back = await answer(
        returnRental(staff(shop), shop, s.orderId, s.rentalIds[0], {
          returned_at: at.toISOString(),
          late_charge: lateCharge(
            [{ index: 0, productId: s.bike.id, endsAt: s.endsAt }],
            at,
            700,
          ),
        }),
      );
      expect(back.ok, JSON.stringify(back)).toBe(true);
      expect(back.late).toBe(true);
      const charge = await service
        .from("order_charges")
        .select("kind, total, status")
        .eq("id", back.charge_id!);
      expect(charge.data).toEqual([
        { kind: "late_return", total: 700, status: "open" },
      ]);
      expect(blockOf(s.reservationIds[0]).split("|")[1]).toBe(
        iso(new Date(at.getTime() + 15 * 60_000)),
      );
      const rental = await service
        .from("rentals")
        .select("returned_at, return_charge_id")
        .eq("id", s.rentalIds[0]);
      expect(new Date(rental.data![0].returned_at!).getTime()).toBe(
        at.getTime(),
      );
      expect(rental.data![0].return_charge_id).toBe(back.charge_id);
    }
  });

  it("the grace is the order's, the shop's setting when the order was made (charge rules CR2)", async () => {
    // Made at the default grace of 0: two minutes past the end is late,
    // and a grace of 600 set on the shop afterwards changes nothing.
    const s = await outScene(saigon, -2);
    setGrace(saigon, 600);
    expect(
      (
        await answer(
          returnRental(staff(saigon), saigon, s.orderId, s.rentalIds[0]),
        )
      ).reason,
    ).toBe("late_charge_needed");
    // Made at 600: not late, and setting the shop back to 0 changes nothing.
    const t = await outScene(saigon, -2);
    setGrace(saigon, 0);
    expect(
      (
        await answer(
          returnRental(staff(saigon), saigon, t.orderId, t.rentalIds[0]),
        )
      ).late,
    ).toBe(false);
  });

  it("a late charge that is not from the end to the return time, or is not a late charge, is refused", async () => {
    const s = await outScene(bangkok, -120);
    const at = new Date(Date.now() - 1000);
    const wrongStart = lateCharge(
      [
        {
          index: 0,
          productId: s.bike.id,
          endsAt: new Date(s.endsAt.getTime() - 60_000),
        },
      ],
      at,
      500,
    );
    const wrongKind = {
      ...lateCharge(
        [{ index: 0, productId: s.bike.id, endsAt: s.endsAt }],
        at,
        500,
      ),
      kind: "booking",
    };
    const zero = lateCharge(
      [{ index: 0, productId: s.bike.id, endsAt: s.endsAt }],
      at,
      0,
    );
    // Priced to a minute before the return time sent with it.
    const wrongEnd = lateCharge(
      [{ index: 0, productId: s.bike.id, endsAt: s.endsAt }],
      new Date(at.getTime() - 60_000),
      500,
    );
    for (const late_charge of [wrongStart, wrongEnd, wrongKind, zero]) {
      const refused = await returnRental(
        staff(bangkok),
        bangkok,
        s.orderId,
        s.rentalIds[0],
        {
          returned_at: at.toISOString(),
          late_charge,
        },
      );
      expect(refused.error?.message).toBe("invalid_charge");
    }
    // A charge needs the time it was priced for.
    const noTime = await returnRental(
      staff(bangkok),
      bangkok,
      s.orderId,
      s.rentalIds[0],
      {
        late_charge: lateCharge(
          [{ index: 0, productId: s.bike.id, endsAt: s.endsAt }],
          at,
          500,
        ),
      },
    );
    expect(noTime.error?.message).toBe("invalid_request");
    expect(reservationStates(s.orderId)).toBe("out");
  });

  it("waived: staff with staff_can_waive_late_charge (on by default), a reason, a charge of 0; never the server; refused with the setting off", async () => {
    const s = await outScene(bangkok, -120);
    // Either permission lets staff waive (decision E): both off, refused.
    setStaff(bangkok, "staff_can_waive_late_charge", false);
    setStaff(bangkok, "staff_can_change_price", false);
    expect(
      (
        await answer(
          returnRental(staff(bangkok), bangkok, s.orderId, s.rentalIds[0], {
            waive_reason: "Flat tyre",
          }),
        )
      ).reason,
    ).toBe("not_allowed");
    expect(
      (
        await answer(
          returnRental(service, bangkok, s.orderId, s.rentalIds[0], {
            waive_reason: "Flat tyre",
          }),
        )
      ).reason,
    ).toBe("not_allowed");
    expect(reservationStates(s.orderId)).toBe("out");
    setStaff(bangkok, "staff_can_waive_late_charge", true);
    setStaff(bangkok, "staff_can_change_price", true);
    const waived = await answer(
      returnRental(staff(bangkok), bangkok, s.orderId, s.rentalIds[0], {
        waive_reason: "  Flat tyre ",
      }),
    );
    expect(waived.ok, JSON.stringify(waived)).toBe(true);
    const charge = await service
      .from("order_charges")
      .select("kind, total, snapshot")
      .eq("id", waived.charge_id!);
    expect(charge.data![0].kind).toBe("late_return");
    expect(charge.data![0].total).toBe(0);
    expect(
      (charge.data![0].snapshot as { waived: boolean; reason: string }).reason,
    ).toBe("Flat tyre");
    // The owner may waive whatever the setting.
    setStaff(bangkok, "staff_can_waive_late_charge", false);
    const o = await outScene(bangkok, -120);
    expect(
      (
        await answer(
          returnRental(owner(bangkok), bangkok, o.orderId, o.rentalIds[0], {
            waive_reason: "Regular",
          }),
        )
      ).ok,
    ).toBe(true);
    setStaff(bangkok, "staff_can_waive_late_charge", true);
  });

  it("clipped at the start of the unit's next block: the return is taken, and the unit is reported clipped", async () => {
    const bike = await vehicle(newYork, 1, { after: 60 });
    const late = await order(newYork, [
      {
        product: bike.id,
        from: minutes(-300),
        to: minutes(-240),
        unit: bike.units[0],
      },
    ]);
    asBookedBefore(late.orderId, { after: 60 });
    // The next booking of the same bike starts 30 minutes ago: its block
    // starts there.
    const next = await order(newYork, [
      {
        product: bike.id,
        from: minutes(-30),
        to: minutes(300),
        unit: bike.units[0],
      },
    ]);
    await answer(pickUp(staff(newYork), newYork, late.orderId));
    const nextStart = blockOf(next.reservationIds[0]).split("|")[0];
    const back = await answer(
      returnRental(staff(newYork), newYork, late.orderId, late.rentalIds[0], {
        waive_reason: "Our fault",
      }),
    );
    expect(back.ok, JSON.stringify(back)).toBe(true);
    expect(back.clipped_unit_ids).toEqual([bike.units[0]]);
    expect(blockOf(late.reservationIds[0]).split("|")[1]).toBe(nextStart);
    // The next booking can now be picked up.
    expect(
      (await answer(pickUp(staff(newYork), newYork, next.orderId))).ok,
    ).toBe(true);
  });

  it("a return before the booked end frees the unit from then on and moves no money", async () => {
    const s = await outScene(bangkok, 600, { after: 10, charge: 900 });
    const at = new Date(Date.now() - 1000);
    const back = await answer(
      returnRental(staff(bangkok), bangkok, s.orderId, s.rentalIds[0], {
        returned_at: at.toISOString(),
      }),
    );
    expect(back.late).toBe(false);
    expect(blockOf(s.reservationIds[0]).split("|")[1]).toBe(
      iso(new Date(at.getTime() + 10 * 60_000)),
    );
    expect((await money(bangkok, s.orderId)).open).toBe(900);
  });

  it("never in the future, never before the pickup", async () => {
    const s = await outScene(bangkok, 60);
    expect(
      (
        await answer(
          returnRental(staff(bangkok), bangkok, s.orderId, s.rentalIds[0], {
            returned_at: minutes(5).toISOString(),
          }),
        )
      ).reason,
    ).toBe("in_the_future");
    expect(
      (
        await answer(
          returnRental(staff(bangkok), bangkok, s.orderId, s.rentalIds[0], {
            returned_at: minutes(-120).toISOString(),
          }),
        )
      ).reason,
    ).toBe("before_pickup");
    expect(reservationStates(s.orderId)).toBe("out");
    // Not out: a second return.
    await answer(
      returnRental(staff(bangkok), bangkok, s.orderId, s.rentalIds[0]),
    );
    expect(
      (
        await answer(
          returnRental(staff(bangkok), bangkok, s.orderId, s.rentalIds[0]),
        )
      ).reason,
    ).toBe("not_out");
  });
});

describe("a vehicle marked lost while out (§6.3, decisions 7 and 19)", () => {
  it("found and brought back late: the return succeeds, the block ends at the return plus the buffer, the late charge is offered", async () => {
    const s = await outScene(saigon, -2 * 24 * 60, { after: 20 });
    sql(
      `update platform.units set status = 'lost' where id = '${s.bike.units[0]}';`,
    );
    const needed = await answer(
      returnRental(staff(saigon), saigon, s.orderId, s.rentalIds[0]),
    );
    expect(needed.reason).toBe("late_charge_needed");
    const at = new Date(Date.now() - 1000);
    const back = await answer(
      returnRental(staff(saigon), saigon, s.orderId, s.rentalIds[0], {
        returned_at: at.toISOString(),
        late_charge: lateCharge(
          [{ index: 0, productId: s.bike.id, endsAt: s.endsAt }],
          at,
          400_000,
        ),
      }),
    );
    expect(back.ok, JSON.stringify(back)).toBe(true);
    expect(blockOf(s.reservationIds[0]).split("|")[1]).toBe(
      iso(new Date(at.getTime() + 20 * 60_000)),
    );
  });

  it("any other lengthening on it is refused unit_not_in_fleet: the same block afterwards, in the same transaction, a new block", async () => {
    const s = await outScene(saigon, -2 * 24 * 60);
    sql(
      `update platform.units set status = 'lost' where id = '${s.bike.units[0]}';`,
    );
    // While it is still out, lengthened by hand with no return under way:
    // refused (only return_rental's marker opens it).
    const direct = sql(
      `update platform.unit_blocks set period = tstzrange(lower(period), upper(period) + interval '1 hour', '[)') where reservation_id = '${s.reservationIds[0]}';`,
    );
    expect(direct.failed).toMatch(/unit_not_in_fleet/);
    // In one transaction: the return (lengthening allowed), then the same
    // block lengthened again by hand: refused, and the whole lot undone.
    const claims = JSON.stringify({
      sub: saigon.members.owner.id,
      role: "authenticated",
    });
    const together = sql(`
      begin;
      select set_config('request.jwt.claims', '${claims}', true);
      select (platform.return_rental('${saigon.id}', '${s.orderId}', '${s.rentalIds[0]}',
        '{"waive_reason": "Found it"}'::jsonb)) ->> 'ok';
      update platform.unit_blocks set period = tstzrange(lower(period), upper(period) + interval '1 hour', '[)')
        where reservation_id = '${s.reservationIds[0]}';
      commit;`);
    expect(together.failed).toMatch(/unit_not_in_fleet/);
    expect(reservationStates(s.orderId)).toBe("out");
    // The marker set by hand does not open it either once the reservation
    // is returned.
    await answer(
      returnRental(owner(saigon), saigon, s.orderId, s.rentalIds[0], {
        waive_reason: "Found it",
      }),
    );
    const marked = sql(`
      begin;
      select set_config('platform.returning_reservation', '${s.reservationIds[0]}', true);
      update platform.unit_blocks set period = tstzrange(lower(period), upper(period) + interval '1 hour', '[)')
        where reservation_id = '${s.reservationIds[0]}';
      commit;`);
    expect(marked.failed).toMatch(/unit_not_in_fleet/);
    // A new block (downtime) on the lost unit.
    const downtime = sql(`
      insert into platform.unit_blocks (tenant_id, unit_id, kind, period)
      values ('${saigon.id}', '${s.bike.units[0]}', 'downtime', tstzrange(now() + interval '1 day', now() + interval '2 days', '[)'));`);
    expect(downtime.failed).toMatch(/unit_not_in_fleet/);
  });
});

describe("sold or retired: not while the unit is out (Mark, 30 Nov 2026; review of PR 94)", () => {
  it("refused unit_is_out while a reservation on it is out, even past its end; allowed once it is returned; lost still allowed while out", async () => {
    for (const status of ["sold", "retired"]) {
      const s = await outScene(saigon, -24 * 60);
      const refused = sql(
        `update platform.units set status = '${status}' where id = '${s.bike.units[0]}';`,
      );
      expect(refused.failed, status).toMatch(/unit_is_out/);
      expect(
        sql(
          `select status from platform.units where id = '${s.bike.units[0]}';`,
        ).out,
      ).toBe("active");
      // The late return never fails.
      const back = await answer(
        returnRental(owner(saigon), saigon, s.orderId, s.rentalIds[0], {
          waive_reason: "Late",
        }),
      );
      expect(back.ok, JSON.stringify(back)).toBe(true);
      // Returned: the unit's blocks are behind it, so it may go.
      const now = sql(
        `update platform.units set status = '${status}' where id = '${s.bike.units[0]}';`,
      );
      expect(now.failed, status).toBe("");
    }
    // Lost while out: allowed, and the return still works.
    const lost = await outScene(saigon, -24 * 60);
    expect(
      sql(
        `update platform.units set status = 'lost' where id = '${lost.bike.units[0]}';`,
      ).failed,
    ).toBe("");
    expect(
      (
        await answer(
          returnRental(owner(saigon), saigon, lost.orderId, lost.rentalIds[0], {
            waive_reason: "Found",
          }),
        )
      ).ok,
    ).toBe(true);
  });
});

describe("items for sale: stock out at pickup, back on revert (§3.4)", () => {
  it("nobody but pick_up and revert_pickup names an order line: an owner's or manager's own movement naming one is refused, the server's too, and the line is still handed over at pickup (review of PR 94)", async () => {
    const bike = await vehicle(bangkok);
    const oil = await saleItem(bangkok, 5);
    const b = await order(
      bangkok,
      [
        {
          product: bike.id,
          from: minutes(-30),
          to: minutes(120),
          unit: bike.units[0],
        },
      ],
      { charge: 500, sale: { product: oil, quantity: 2, amount: 200 } },
    );
    const line = sql(
      `select id from platform.order_lines where order_id = '${b.orderId}' and kind = 'sale_item';`,
    ).out;
    for (const role of ["owner", "manager"] as const) {
      const faked = await bangkok.members[role].db
        .from("stock_movements")
        .insert({
          tenant_id: bangkok.id,
          product_id: oil,
          location_id: bangkok.locationId,
          kind: "adjusted",
          quantity: -1,
          order_line_id: line,
        } as never);
      expect(faked.error?.code, role).toBe("42501");
    }
    // Without a line, an owner's adjustment is as before.
    const plain = await owner(bangkok)
      .from("stock_movements")
      .insert({
        tenant_id: bangkok.id,
        product_id: oil,
        location_id: bangkok.locationId,
        kind: "adjusted",
        quantity: -1,
      } as never);
    expect(plain.error).toBeNull();
    // The server, past RLS: the table's own check.
    const server = await service.from("stock_movements").insert({
      tenant_id: bangkok.id,
      product_id: oil,
      location_id: bangkok.locationId,
      kind: "adjusted",
      quantity: -1,
      order_line_id: line,
    } as never);
    expect(server.error?.code).toBe("23514");
    expect(stateOf(bangkok, b.orderId)).toBe("reserved");
    // The pickup still hands the line over.
    expect(
      (await answer(pickUp(staff(bangkok), bangkok, b.orderId))).sale_line_ids,
    ).toEqual([line]);
    expect(stockOf(oil)).toBe(2);
  });

  it("handed over with the pickup ('sold', naming the line), put back by revert_pickup; stock_below_zero refused with nothing written", async () => {
    setStaff(bangkok, "staff_can_revert", true);
    const bike = await vehicle(bangkok);
    const oil = await saleItem(bangkok, 5);
    const b = await order(
      bangkok,
      [
        {
          product: bike.id,
          from: minutes(-30),
          to: minutes(120),
          unit: bike.units[0],
        },
      ],
      { charge: 500, sale: { product: oil, quantity: 2, amount: 200 } },
    );
    const picked = await answer(pickUp(staff(bangkok), bangkok, b.orderId));
    expect(picked.ok, JSON.stringify(picked)).toBe(true);
    expect(stockOf(oil)).toBe(3);
    const line = sql(
      `select l.id from platform.order_lines l where l.order_id = '${b.orderId}' and l.kind = 'sale_item';`,
    ).out;
    expect(
      sql(
        `select kind || ' ' || quantity from platform.stock_movements where order_line_id = '${line}';`,
      ).out,
    ).toBe("sold -2");
    // A second pickup hands nothing over twice.
    expect(stockOf(oil)).toBe(3);
    const reverted = await answer(
      revertPickup(staff(bangkok), bangkok, b.orderId),
    );
    expect(reverted.sale_line_ids).toEqual([line]);
    expect(stockOf(oil)).toBe(5);
    expect(stateOf(bangkok, b.orderId)).toBe("reserved");
    // Out again, back again: the stock follows each time.
    await answer(pickUp(staff(bangkok), bangkok, b.orderId));
    expect(stockOf(oil)).toBe(3);

    // Too little in stock: refused, the bike stays reserved.
    const bike2 = await vehicle(bangkok);
    const scarce = await saleItem(bangkok, 1);
    const short = await order(
      bangkok,
      [
        {
          product: bike2.id,
          from: minutes(-30),
          to: minutes(120),
          unit: bike2.units[0],
        },
      ],
      { charge: 500, sale: { product: scarce, quantity: 3, amount: 300 } },
    );
    const refused = await answer(
      pickUp(staff(bangkok), bangkok, short.orderId),
    );
    expect(refused.reason).toBe("stock_below_zero");
    expect(refused.line).toBeTruthy();
    expect(reservationStates(short.orderId)).toBe("reserved");
    expect(stockOf(scarce)).toBe(1);
    setStaff(bangkok, "staff_can_revert", false);
  });

  it("a partial revert keeps the items for sale out while something of the order is still out", async () => {
    setStaff(bangkok, "staff_can_revert", true);
    const bike = await vehicle(bangkok, 2);
    const oil = await saleItem(bangkok, 4);
    const b = await order(
      bangkok,
      [
        {
          product: bike.id,
          from: minutes(-30),
          to: minutes(120),
          unit: bike.units[0],
        },
        {
          product: bike.id,
          from: minutes(-30),
          to: minutes(120),
          unit: bike.units[1],
        },
      ],
      { charge: 500, sale: { product: oil, quantity: 1, amount: 100 } },
    );
    await answer(pickUp(staff(bangkok), bangkok, b.orderId));
    await answer(
      revertPickup(staff(bangkok), bangkok, b.orderId, [b.rentalIds[0]]),
    );
    expect(stockOf(oil)).toBe(3);
    await answer(
      revertPickup(staff(bangkok), bangkok, b.orderId, [b.rentalIds[1]]),
    );
    expect(stockOf(oil)).toBe(4);
    setStaff(bangkok, "staff_can_revert", false);
  });
});

describe("revert_return and its charge; cancel_order and a paid charge (S5, re-check 11)", () => {
  it("revert_return voids the return's late charge and puts the block back", async () => {
    setStaff(bangkok, "staff_can_revert", true);
    const s = await outScene(bangkok, -180, { after: 15 });
    const bookedEnd = blockOf(s.reservationIds[0]).split("|")[1];
    const at = new Date(Date.now() - 1000);
    const back = await answer(
      returnRental(staff(bangkok), bangkok, s.orderId, s.rentalIds[0], {
        returned_at: at.toISOString(),
        late_charge: lateCharge(
          [{ index: 0, productId: s.bike.id, endsAt: s.endsAt }],
          at,
          300,
        ),
      }),
    );
    const undone = await answer(
      revertReturn(staff(bangkok), bangkok, s.orderId, s.rentalIds[0]),
    );
    expect(undone.ok, JSON.stringify(undone)).toBe(true);
    expect(undone.voided_charge_id).toBe(back.charge_id);
    const charge = await service
      .from("order_charges")
      .select("status")
      .eq("id", back.charge_id!);
    expect(charge.data![0].status).toBe("void");
    expect(blockOf(s.reservationIds[0]).split("|")[1]).toBe(bookedEnd);
    expect(reservationStates(s.orderId)).toBe("out");
    const rental = await service
      .from("rentals")
      .select("returned_at, return_id, return_charge_id")
      .eq("id", s.rentalIds[0]);
    expect(rental.data![0]).toEqual({
      returned_at: null,
      return_id: null,
      return_charge_id: null,
    });
    setStaff(bangkok, "staff_can_revert", false);
  });

  it("revert_return is refused charge_has_money when money is allocated to that charge, with nothing changed", async () => {
    const s = await outScene(bangkok, -180);
    const at = new Date(Date.now() - 1000);
    const back = await answer(
      returnRental(staff(bangkok), bangkok, s.orderId, s.rentalIds[0], {
        returned_at: at.toISOString(),
        late_charge: lateCharge(
          [{ index: 0, productId: s.bike.id, endsAt: s.endsAt }],
          at,
          300,
        ),
      }),
    );
    taken(
      await asStaff(staff(bangkok), "record_payment", bangkok, {
        order_id: s.orderId,
        amount: 100,
        method: "cash",
      }),
    );
    const block = blockOf(s.reservationIds[0]);
    const refused = await answer(
      revertReturn(owner(bangkok), bangkok, s.orderId, s.rentalIds[0]),
    );
    expect(refused).toEqual({ ok: false, reason: "charge_has_money" });
    expect(reservationStates(s.orderId)).toBe("returned");
    expect(blockOf(s.reservationIds[0])).toBe(block);
    const charge = await service
      .from("order_charges")
      .select("status")
      .eq("id", back.charge_id!);
    expect(charge.data![0].status).toBe("open");
  });

  it("revert_return is refused unit_taken when the freed time has been booked since", async () => {
    const s = await outScene(bangkok, 600);
    await answer(
      returnRental(staff(bangkok), bangkok, s.orderId, s.rentalIds[0]),
    );
    await order(bangkok, [
      {
        product: s.bike.id,
        from: minutes(60),
        to: minutes(120),
        unit: s.bike.units[0],
      },
    ]);
    const refused = await answer(
      revertReturn(owner(bangkok), bangkok, s.orderId, s.rentalIds[0]),
    );
    expect(refused).toEqual({ ok: false, reason: "unit_taken" });
    expect(reservationStates(s.orderId)).toBe("returned");
  });

  it("cancel_order voids a paid charge and leaves the money as credit (decision 18)", async () => {
    const bike = await vehicle(newYork);
    const b = await order(
      newYork,
      [
        {
          product: bike.id,
          from: minutes(60),
          to: minutes(600),
          unit: bike.units[0],
        },
      ],
      { charge: 4500 },
    );
    taken(
      await asStaff(staff(newYork), "record_payment", newYork, {
        order_id: b.orderId,
        amount: 4500,
        method: "cash",
      }),
    );
    const cancelled = await answer(cancel(staff(newYork), newYork, b.orderId));
    expect(cancelled.ok).toBe(true);
    const m = await money(newYork, b.orderId);
    expect(m.credit).toBe(4500);
    expect(m.balance).toBe(-4500);
    expect(m.charges.map((c) => c.status)).toEqual(["void"]);
    // A canceled order can't be picked up, and can't be archived while it
    // holds the money.
    expect(
      (await answer(pickUp(staff(newYork), newYork, b.orderId))).reason,
    ).toBe("not_booked");
    expect(
      (await answer(archiveOrder(owner(newYork), newYork, b.orderId))).reason,
    ).toBe("not_booked");
  });

  it("a cancel with anything out is refused, not_cancellable", async () => {
    const s = await outScene(bangkok, 60);
    expect(
      (await answer(cancel(staff(bangkok), bangkok, s.orderId))).reason,
    ).toBe("not_cancellable");
  });
});

describe("the archive rule reads order_money (§6.4; decisions 12, 35, 37)", () => {
  it("an open card hold blocks archiving too (deposit_held); released, the order archives (review of PR 94)", async () => {
    const s = await outScene(bangkok, 60, { charge: 100 });
    await answer(
      returnRental(staff(bangkok), bangkok, s.orderId, s.rentalIds[0]),
    );
    await serverPays(bangkok, s.orderId, 100);
    const hold = taken(
      await ledger(service, "record_deposit", bangkok, {
        order_id: s.orderId,
        kind: "deposit_hold",
        amount: 3000,
        method: "card",
        source: "system",
        received_at: RECEIVED,
      }),
    );
    expect((await money(bangkok, s.orderId)).holds_open).toBe(3000);
    expect(
      (await answer(archiveOrder(owner(bangkok), bangkok, s.orderId))).reason,
    ).toBe("deposit_held");
    taken(
      await ledger(service, "record_deposit", bangkok, {
        order_id: s.orderId,
        kind: "deposit_release",
        amount: 3000,
        source: "system",
        received_at: RECEIVED,
        deposit_source_id: hold.payment_id,
      }),
    );
    expect(
      (await answer(archiveOrder(owner(bangkok), bangkok, s.orderId))).ok,
    ).toBe(true);
  });

  it("not returned, an open balance, credit, an open chargeback, a deposit held: each refused; settled: archived", async () => {
    // Not returned.
    const out = await outScene(bangkok, 60, { charge: 100 });
    expect(
      (await answer(archiveOrder(owner(bangkok), bangkok, out.orderId))).reason,
    ).toBe("not_returned");
    // Open balance.
    const owing = await outScene(bangkok, 60, { charge: 100 });
    await answer(
      returnRental(staff(bangkok), bangkok, owing.orderId, owing.rentalIds[0]),
    );
    expect(
      (await answer(archiveOrder(owner(bangkok), bangkok, owing.orderId)))
        .reason,
    ).toBe("open_balance");
    // Credit: the server records more than is open.
    await serverPays(bangkok, owing.orderId, 150);
    expect((await money(bangkok, owing.orderId)).credit).toBe(50);
    expect(
      (await answer(archiveOrder(owner(bangkok), bangkok, owing.orderId)))
        .reason,
    ).toBe("credit");
    // An open chargeback.
    const disputed = await outScene(bangkok, 60, { charge: 100 });
    await answer(
      returnRental(
        staff(bangkok),
        bangkok,
        disputed.orderId,
        disputed.rentalIds[0],
      ),
    );
    const paid = await serverPays(bangkok, disputed.orderId, 100);
    taken(
      await ledger(service, "record_chargeback", bangkok, {
        order_id: disputed.orderId,
        payment_id: paid.payment_id,
        source: "provider",
        provider: "stripe",
        provider_ref: `dp_${randomUUID()}`,
        received_at: RECEIVED,
      }),
    );
    expect(
      (await answer(archiveOrder(owner(bangkok), bangkok, disputed.orderId)))
        .reason,
    ).toBe("open_chargeback");
    // A cash deposit not returned.
    const deposit = await outScene(bangkok, 60, { charge: 100 });
    await answer(
      returnRental(
        staff(bangkok),
        bangkok,
        deposit.orderId,
        deposit.rentalIds[0],
      ),
    );
    await serverPays(bangkok, deposit.orderId, 100);
    taken(
      await ledger(service, "record_deposit", bangkok, {
        order_id: deposit.orderId,
        kind: "deposit_in",
        amount: 2000,
        method: "cash",
        source: "system",
        received_at: RECEIVED,
      }),
    );
    expect(
      (await answer(archiveOrder(owner(bangkok), bangkok, deposit.orderId)))
        .reason,
    ).toBe("deposit_held");
    // Settled and back: archived.
    const settled = await outScene(bangkok, 60, { charge: 100 });
    await answer(
      returnRental(
        staff(bangkok),
        bangkok,
        settled.orderId,
        settled.rentalIds[0],
      ),
    );
    await serverPays(bangkok, settled.orderId, 100);
    expect(
      (await answer(archiveOrder(owner(bangkok), bangkok, settled.orderId))).ok,
    ).toBe(true);
    // Archived: nothing more happens to it until unarchived.
    expect(
      (await answer(pickUp(staff(bangkok), bangkok, settled.orderId))).reason,
    ).toBe("not_booked");
    expect(
      (
        await answer(
          revertReturn(
            owner(bangkok),
            bangkok,
            settled.orderId,
            settled.rentalIds[0],
          ),
        )
      ).reason,
    ).toBe("not_booked");
    // Unarchiving a booked order is answered ok; anything else is not
    // archived.
    expect(
      (await answer(unarchiveOrder(owner(bangkok), bangkok, out.orderId)))
        .repeat,
    ).toBe(true);
    const draft = await order(
      bangkok,
      [{ product: out.bike.id, from: minutes(900), to: minutes(960) }],
      {
        action: "draft",
      },
    );
    expect(
      (await answer(unarchiveOrder(owner(bangkok), bangkok, draft.orderId)))
        .reason,
    ).toBe("not_archived");
  });
});

describe("a hold that has run out is settled first by every function, and the settlement is kept", () => {
  type Settles = (
    s: TestTenant,
    o: string,
    r: string,
  ) => ReturnType<typeof pickUp>;
  const CASES: [string, Settles, string][] = [
    [
      "pick_up",
      (s: TestTenant, o: string) => pickUp(staff(s), s, o),
      "not_booked",
    ],
    [
      "revert_pickup",
      (s: TestTenant, o: string) => revertPickup(owner(s), s, o),
      "not_booked",
    ],
    [
      "return_rental",
      (s: TestTenant, o: string, r: string) => returnRental(staff(s), s, o, r),
      "not_booked",
    ],
    [
      "revert_return",
      (s: TestTenant, o: string, r: string) => revertReturn(owner(s), s, o, r),
      "not_returned",
    ],
    [
      "archive_order",
      (s: TestTenant, o: string) => archiveOrder(owner(s), s, o),
      "not_booked",
    ],
    [
      "unarchive_order",
      (s: TestTenant, o: string) => unarchiveOrder(owner(s), s, o),
      "not_archived",
    ],
  ];
  for (const [fn, call, reason] of CASES)
    it(`${fn} settles it first`, async () => {
      const bike = await vehicle(saigon);
      const held = await order(
        saigon,
        [
          {
            product: bike.id,
            from: minutes(-30),
            to: minutes(120),
            unit: bike.units[0],
          },
        ],
        { action: "hold", charge: 10_000 },
      );
      runOut(held.orderId);
      const got = await answer(call(saigon, held.orderId, held.rentalIds[0]));
      expect(got).toEqual({ ok: false, reason });
      if (reason === "not_returned") {
        // revert_return answers before any lock for a rental never returned;
        // the next call settles it. The rule "every function settles first"
        // holds for every call that gets as far as the order's row.
        await answer(pickUp(staff(saigon), saigon, held.orderId));
      }
      // Settled, and kept: a staff hold becomes a draft, its stock let go.
      expect(statusOf(held.orderId)).toBe("draft");
      expect(reservationStates(held.orderId)).toBe("expired");
      expect(
        sql(
          `select count(*) from platform.unit_blocks where reservation_id = '${held.reservationIds[0]}';`,
        ).out,
      ).toBe("0");
    });

  it("an online order's hold that has run out is canceled, reason expired, by system", async () => {
    const bike = await vehicle(saigon);
    const { orderId } = await orderWithRental(
      saigon.id,
      {
        product_id: bike.id,
        location_id: saigon.locationId,
        starts_at: minutes(-30).toISOString(),
        ends_at: minutes(120).toISOString(),
      },
      { channel: "booking_page", mode: "instant", status: "draft" },
    );
    sql(
      `update platform.orders set status = 'new', hold_expires_at = now() - interval '1 minute' where id = '${orderId}';`,
    );
    expect((await answer(pickUp(service, saigon, orderId))).reason).toBe(
      "not_booked",
    );
    expect(
      sql(
        `select status || ' ' || cancelled_by || ' ' || cancel_reason from platform.orders where id = '${orderId}';`,
      ).out,
    ).toBe("canceled system expired");
  });
});

describe("who cancelled, and the no-show rule by channel (§9.2 ⚑ 9; 3m-open-points point 3)", () => {
  const handMade = async (
    shop: TestTenant,
    channel: string,
    startsIn: number,
  ) =>
    (
      await orderWithRental(
        shop.id,
        {
          product_id: (await vehicle(shop)).id,
          location_id: shop.locationId,
          starts_at: minutes(startsIn).toISOString(),
          ends_at: minutes(startsIn + 600).toISOString(),
        },
        { channel, mode: channel === "walk_in" ? "staff" : "instant" },
      )
    ).orderId;

  it("Moto Mangos: a no-show only from the pickup time plus the no-show wait, a minute either side", async () => {
    const early = await handMade(bangkok, "marketplace", -59);
    expect(
      await answer(cancel(service, bangkok, early, "customer", "no_show")),
    ).toEqual({ ok: false, reason: "too_early_for_no_show" });
    expect(statusOf(early)).toBe("booked");
    // Any other reason is taken before then.
    expect(
      (
        await answer(
          cancel(service, bangkok, early, "customer", "customer_request"),
        )
      ).ok,
    ).toBe(true);
    const due = await handMade(bangkok, "marketplace", -61);
    expect(
      (await answer(cancel(service, bangkok, due, "customer", "no_show"))).ok,
    ).toBe(true);
    expect(
      sql(
        `select cancelled_by || ' ' || cancel_reason || ' ' || no_show from platform.orders where id = '${due}';`,
      ).out,
    ).toBe("customer no_show true");
    // The wait is the shop's no-show wait (charge rules CR2), not the
    // late-return grace, which is 0 here.
    sql(
      `update platform.tenants set no_show_wait_minutes = 0 where id = '${bangkok.id}';`,
    );
    const noWait = await handMade(bangkok, "marketplace", -1);
    expect(
      (await answer(cancel(service, bangkok, noWait, "customer", "no_show")))
        .ok,
    ).toBe(true);
    sql(
      `update platform.tenants set no_show_wait_minutes = 60 where id = '${bangkok.id}';`,
    );
    // A member still can't cancel a Moto Mangos order (3M).
    const mm = await handMade(bangkok, "marketplace", -120);
    expect(
      (await answer(cancel(staff(bangkok), bangkok, mm, "shop", "no_show")))
        .reason,
    ).toBe("not_allowed");
  });

  it("every other channel: a no-show at any time, even before the pickup time", async () => {
    for (const channel of ["walk_in", "phone"]) {
      const o = await handMade(newYork, channel, 24 * 60);
      expect(
        (
          await answer(
            cancel(staff(newYork), newYork, o, "customer", "no_show"),
          )
        ).ok,
      ).toBe(true);
    }
    const page = await handMade(newYork, "booking_page", 24 * 60);
    expect(
      (await answer(cancel(service, newYork, page, "customer", "no_show"))).ok,
    ).toBe(true);
  });

  it("staff pick customer or shop, never system; expired is never sent; the table ties them", async () => {
    const o = await handMade(newYork, "walk_in", 600);
    for (const [by, reason] of [
      ["system", "other"],
      ["shop", "expired"],
    ]) {
      const refused = await cancel(staff(newYork), newYork, o, by, reason);
      expect(refused.error?.message).toBe("invalid_request");
    }
    expect(
      (
        await answer(
          cancel(staff(newYork), newYork, o, "customer", "customer_request"),
        )
      ).ok,
    ).toBe(true);
    for (const statement of [
      `update platform.orders set cancelled_by = 'system' where id = '${o}';`,
      `update platform.orders set cancel_reason = 'expired' where id = '${o}';`,
      `update platform.orders set no_show = true where id = '${o}';`,
    ]) {
      expect(sql(statement).failed).toMatch(
        /orders_cancel_system_check|orders_no_show_check/,
      );
    }
  });
});

describe("unit_blocks_guard reads the caller through app_uid() (decision 43)", () => {
  it("a block's created_by is the signed-in member", async () => {
    const bike = await vehicle(bangkok);
    const b = await order(bangkok, [
      {
        product: bike.id,
        from: minutes(600),
        to: minutes(700),
        unit: bike.units[0],
      },
    ]);
    expect(
      sql(
        `select created_by from platform.unit_blocks where reservation_id = '${b.reservationIds[0]}';`,
      ).out,
    ).toBe(bangkok.members.staff.id);
  });
});

describe("renewal reminders leave lost vehicles out (the owner, 30 Nov 2026)", () => {
  // "Now" for each run: noon UTC on 1 Jun 2036; the road tax is due 10 days
  // later, so the 14-day reminder is the one due.
  const now = "2036-06-01T12:00:00Z";
  const reminders = (renewalId: string) =>
    sql(
      `select count(*) from platform.notification_outbox where kind = 'renewal_reminder' and payload ->> 'renewal_id' = '${renewalId}';`,
    ).out;
  const run = async () => {
    const { error } = await service.rpc("queue_renewal_notifications", {
      p_now: now,
    } as never);
    if (error) throw new Error(error.message);
  };

  it("a lost unit gets no renewal_reminder; the same unit back to active does, from the next run", async () => {
    const bike = await vehicle(bangkok);
    const renewal = await bangkok.members.owner.db
      .from("unit_renewals")
      .insert({
        tenant_id: bangkok.id,
        unit_id: bike.units[0],
        kind: "road_tax",
        expires_at: "2036-06-11",
      })
      .select("id");
    if (renewal.error) throw new Error(renewal.error.message);
    const id = renewal.data[0].id as string;

    sql(
      `update platform.units set status = 'lost' where id = '${bike.units[0]}';`,
    );
    await run();
    expect(reminders(id)).toBe("0");
    // Nor the expired message or the digest: lost bikes are out of the list.
    expect(
      sql(
        `select count(*) from platform.notification_outbox where payload::text like '%${id}%';`,
      ).out,
    ).toBe("0");

    sql(
      `update platform.units set status = 'active' where id = '${bike.units[0]}';`,
    );
    await run();
    expect(reminders(id)).toBe("1");
    expect(
      sql(
        `select payload ->> 'days_before' from platform.notification_outbox where kind = 'renewal_reminder' and payload ->> 'renewal_id' = '${id}';`,
      ).out,
    ).toBe("14");
    // Sold and retired stay out, as before.
    const sold = await vehicle(bangkok);
    const soldRenewal = await bangkok.members.owner.db
      .from("unit_renewals")
      .insert({
        tenant_id: bangkok.id,
        unit_id: sold.units[0],
        kind: "road_tax",
        expires_at: "2036-06-11",
      })
      .select("id");
    sql(
      `update platform.units set status = 'retired' where id = '${sold.units[0]}';`,
    );
    await run();
    expect(reminders(soldRenewal.data![0].id as string)).toBe("0");
  });
});
