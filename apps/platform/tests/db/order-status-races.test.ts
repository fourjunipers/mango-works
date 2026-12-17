/**
 * Phase 3, stage 4: the status machine's races, with true concurrency
 * (docs/phase-3-plan.md §8 row 4, §10 items 7 to 9). Each round releases
 * the calls at the same instant from a gate, in Bangkok (THB), New York
 * (USD, daylight saving) and Saigon (VND). Every round: exactly one outcome,
 * nothing half-written, the deadlock count unchanged, and the ledger's
 * invariants holding.
 *
 *   1. pick_up against cancel_order;
 *   2. return_rental against revert_pickup;
 *   3. revert_return against a new booking of the time the return freed;
 *   4. the hold sweep against confirm_order, and against pick_up, at the
 *      expiry instant (settled once);
 *   5. pick_up against assign_order_units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  sql,
  sqlBackground,
  type TestTenant,
  until,
} from "./helpers";
import { brokenInvariants } from "./ledger";
import {
  answer,
  type Answer,
  blockOf,
  deadlocks,
  minutes,
  name,
  order,
  pickUp,
  reservationStates,
  returnRental,
  runOut,
  saleItem,
  service,
  setStaff,
  stockOf,
  statusOf,
  vehicle,
} from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 300_000 });

const ROUNDS = 4;
let shops: TestTenant[] = [];
let deadlocksBefore: number;

beforeAll(async () => {
  deadlocksBefore = deadlocks();
  shops = [
    await createTenant("races-bkk", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    }),
    await createTenant("races-nyc", {
      country: "US",
      currency: "USD",
      locale: "en-US",
      timezone: "America/New_York",
    }),
    await createTenant("races-sgn"),
  ];
  for (const shop of shops) setStaff(shop, "staff_can_revert", true);
});

afterAll(async () => {
  for (const shop of shops) expect(brokenInvariants(shop)).toEqual([]);
  expect(deadlocks()).toBe(deadlocksBefore);
  for (const shop of shops) await deleteTenant(shop);
});

type Call = { as: string | "service_role" | "none"; call: string };

const claims = (as: Call["as"]) =>
  as === "service_role"
    ? '{"role":"service_role"}'
    : as === "none"
      ? null
      : JSON.stringify({ sub: as, role: "authenticated" });

/**
 * The calls, each in its own session, released together from a gate. Each
 * answer is the function's JSON (or null, with the session's error).
 */
async function race(calls: Call[]) {
  const gate = await closedGate();
  const marker = `status-race-${randomUUID().slice(0, 8)}`;
  const sessions = calls.map(({ as, call }) => {
    const c = claims(as);
    return sqlBackground(`
      begin;
      ${c ? `select set_config('request.jwt.claims', '${c}', true);` : ""}
      ${gate.wait(marker)}
      select ${call}::text;
      commit;`);
  });
  await until(
    `select case when count(*) = ${calls.length} then 'all' else '' end
     from pg_stat_activity
     where state = 'active' and query like '%${marker}%' and pid <> pg_backend_pid();`,
    120_000,
  );
  await gate.open();
  return (await Promise.all(sessions)).map(({ out, failed }) => {
    const line = out
      .split("\n")
      .reverse()
      .find((l) => l.startsWith("{"));
    return { answer: line ? (JSON.parse(line) as Answer) : null, failed };
  });
}

const okCount = (raced: { answer: Answer | null }[]) =>
  raced.filter((r) => r.answer?.ok === true).length;

describe("pick_up against cancel_order", () => {
  it("one wins; the other is answered cleanly; never both, never a half", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop);
        const b = await order(shop, [
          {
            product: bike.id,
            from: minutes(-30),
            to: minutes(300),
            unit: bike.units[0],
          },
        ]);
        const calls: Call[] = [
          {
            as: shop.members.staff.id,
            call: `platform.pick_up('${shop.id}', '${b.orderId}')`,
          },
          {
            as: shop.members.manager.id,
            call: `platform.cancel_order('${shop.id}', '${b.orderId}', 'customer', 'customer_request')`,
          },
        ];
        const ordered = round % 2 === 0 ? calls : [...calls].reverse();
        const raced = await race(ordered);
        for (const r of raced) expect(r.failed).toBe("");
        expect(okCount(raced), JSON.stringify(raced)).toBe(1);
        const [picked, cancelled] =
          round % 2 === 0 ? raced : [...raced].reverse();
        if (picked.answer!.ok) {
          expect(cancelled.answer!.reason).toBe("not_cancellable");
          expect(statusOf(b.orderId)).toBe("booked");
          expect(reservationStates(b.orderId)).toBe("out");
        } else {
          expect(picked.answer!.reason).toBe("not_booked");
          expect(statusOf(b.orderId)).toBe("canceled");
          expect(reservationStates(b.orderId)).toBe("cancelled");
        }
      }
    }
    // Which call wins is not steered (the gate releases both at once, and
    // the order they are sent in alternates): each round checks the outcome
    // it got, whichever that was. That both outcomes occur is not asserted.
  });
});

describe("return_rental against revert_pickup", () => {
  it("one wins; the loser answers not_out or try_again; the rental is either returned or reserved, never both", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop);
        const b = await order(shop, [
          {
            product: bike.id,
            from: minutes(-30),
            to: minutes(300),
            unit: bike.units[0],
          },
        ]);
        await answer(pickUp(shop.members.staff.db, shop, b.orderId));
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: `platform.return_rental('${shop.id}', '${b.orderId}', '${b.rentalIds[0]}')`,
          },
          {
            as: shop.members.owner.id,
            call: `platform.revert_pickup('${shop.id}', '${b.orderId}')`,
          },
        ]);
        for (const r of raced) expect(r.failed).toBe("");
        expect(okCount(raced), JSON.stringify(raced)).toBe(1);
        const [back, reverted] = raced;
        // The loser was chosen its rentals before the winner's lock: it
        // answers not_out, or try_again when it read them before the winner
        // committed (sent again, it answers not_out).
        if (back.answer!.ok) {
          expect(["not_out", "try_again"]).toContain(reverted.answer!.reason);
          expect(reservationStates(b.orderId)).toBe("returned");
          expect(
            sql(
              `select picked_up_at is not null from platform.rentals where id = '${b.rentalIds[0]}';`,
            ).out,
          ).toBe("t");
        } else {
          expect(["not_out", "try_again"]).toContain(back.answer!.reason);
          expect(
            sql(
              `select returned_at is null and return_id is null from platform.rentals where id = '${b.rentalIds[0]}';`,
            ).out,
          ).toBe("t");
          expect(reservationStates(b.orderId)).toBe("reserved");
          expect(
            sql(
              `select picked_up_at is null from platform.rentals where id = '${b.rentalIds[0]}';`,
            ).out,
          ).toBe("t");
        }
      }
    }
  });
});

describe("revert_return against a new booking of the time the return freed", () => {
  it("one wins: the bike is out again and the booking refused, or booked and the revert refused unit_taken", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop);
        const b = await order(shop, [
          {
            product: bike.id,
            from: minutes(-30),
            to: minutes(600),
            unit: bike.units[0],
          },
        ]);
        await answer(pickUp(shop.members.staff.db, shop, b.orderId));
        await answer(
          returnRental(shop.members.staff.db, shop, b.orderId, b.rentalIds[0]),
        );
        const booking = JSON.stringify({
          channel: "walk_in",
          mode: "staff",
          action: "reserve",
          lines: [
            {
              product_id: bike.id,
              location_id: shop.locationId,
              starts_at: minutes(120).toISOString(),
              ends_at: minutes(240).toISOString(),
              quantity: 1,
              unit_ids: [bike.units[0]],
            },
          ],
        });
        const raced = await race([
          {
            as: shop.members.owner.id,
            call: `platform.revert_return('${shop.id}', '${b.orderId}', '${b.rentalIds[0]}')`,
          },
          {
            as: shop.members.staff.id,
            call: `platform.create_order('${shop.id}', '${booking}'::jsonb)`,
          },
        ]);
        for (const r of raced) expect(r.failed).toBe("");
        expect(okCount(raced), JSON.stringify(raced)).toBe(1);
        const [reverted, booked] = raced;
        if (reverted.answer!.ok) {
          expect(booked.answer!.reason).toBe("unit_taken");
          expect(reservationStates(b.orderId)).toBe("out");
        } else {
          expect(reverted.answer!.reason).toBe("unit_taken");
          expect(reservationStates(b.orderId)).toBe("returned");
        }
      }
    }
  });
});

describe("the hold sweep at the expiry instant (settled once)", () => {
  it.each(["confirm_order", "pick_up"] as const)(
    "against %s: the order becomes a draft once, its blocks gone, the call refused cleanly",
    async (fn) => {
      for (const shop of shops) {
        for (let round = 0; round < ROUNDS; round++) {
          const bike = await vehicle(shop);
          const held = await order(
            shop,
            [
              {
                product: bike.id,
                from: minutes(-30),
                to: minutes(300),
                unit: bike.units[0],
              },
            ],
            { action: "hold" },
          );
          runOut(held.orderId);
          const raced = await race([
            // The sweep's own code, for this shop only: the cron's
            // platform.release_expired_holds() sweeps every shop and, with no
            // lock timeout, would wait behind other test files' gates.
            {
              as: "none",
              call: `platform_private.release_expired_holds(now(), '${shop.id}')`,
            },
            {
              as: shop.members.staff.id,
              call: `platform.${fn}('${shop.id}', '${held.orderId}')`,
            },
          ]);
          for (const r of raced) expect(r.failed).toBe("");
          const call = raced[1].answer!;
          expect(call.ok).toBe(false);
          expect(call.reason).toBe(
            fn === "confirm_order" ? "hold_expired" : "not_booked",
          );
          expect(statusOf(held.orderId)).toBe("draft");
          expect(reservationStates(held.orderId)).toBe("expired");
          expect(blockOf(held.reservationIds[0])).toBe("");
          // Settled once: one hold_expired event for the order.
          expect(
            sql(
              `select count(*) from platform.audit_events where entity = 'bookings' and entity_id = '${held.orderId}' and action = 'hold_expired';`,
            ).out,
          ).toBe("1");
        }
      }
    },
  );
});

describe("pick_up against assign_order_units", () => {
  it("the bike that goes out is the one the order holds when the pickup takes its locks", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop, 2);
        const b = await order(shop, [
          {
            product: bike.id,
            from: minutes(-30),
            to: minutes(300),
            unit: bike.units[0],
          },
        ]);
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: `platform.pick_up('${shop.id}', '${b.orderId}')`,
          },
          {
            as: shop.members.manager.id,
            call: `platform.assign_order_units('${shop.id}', '${b.orderId}', '${b.rentalIds[0]}', array['${bike.units[1]}']::uuid[])`,
          },
        ]);
        for (const r of raced) expect(r.failed).toBe("");
        const [picked, assigned] = raced;
        expect(picked.answer!.ok, JSON.stringify(raced)).toBe(true);
        expect(reservationStates(b.orderId)).toBe("out");
        const unit = sql(
          `select unit_id from platform.unit_blocks where reservation_id = '${b.reservationIds[0]}';`,
        ).out;
        if (assigned.answer!.ok) expect(unit).toBe(bike.units[1]);
        else {
          expect(assigned.answer!.reason).toBe("not_assignable");
          expect(unit).toBe(bike.units[0]);
        }
      }
    }
  });
});

/** Each rental's reservation state, in the order of the rentals given. */
const byRental = (rentalIds: string[]) =>
  rentalIds
    .map(
      (id) =>
        sql(
          `select state from platform.reservations where rental_id = '${id}';`,
        ).out,
    )
    .join(",");

/** The order's 'sold' movements: "place quantity", one per line. */
const soldRows = (orderId: string) =>
  sql(`
    select string_agg(m.location_id || ' ' || m.quantity, ',' order by m.created_at, m.id)
    from platform.stock_movements m
    join platform.order_lines l on l.id = m.order_line_id
    where l.order_id = '${orderId}' and m.kind = 'sold';`).out;

/**
 * An item for sale with `stock` on hand at each of the given places, so a
 * pickup that runs after the move still has stock where the unit now is.
 */
async function saleItemAt(shop: TestTenant, places: string[], stock: number) {
  const { data, error } = await shop.members.owner.db.rpc(
    "create_general_product",
    {
      p_tenant_id: shop.id,
      p_type: "sale_item",
      p_name: name("Oil"),
      p_track_units: false,
      p_quantities: places.map((location_id) => ({
        location_id,
        quantity: stock,
      })),
    } as never,
  );
  if (error) throw new Error(error.message);
  return data as unknown as string;
}

describe("pick_up against move_unit on an order with items for sale (review of PR 94)", () => {
  it("the items leave from the place the reservation is at when the pickup holds its locks", async () => {
    for (const shop of shops) {
      const branch = await service
        .from("locations")
        .insert({
          tenant_id: shop.id,
          name: `Branch ${randomUUID()}`,
          timezone: "Asia/Bangkok",
        })
        .select("id");
      if (branch.error) throw new Error(branch.error.message);
      const elsewhere = branch.data[0].id as string;
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop);
        const oil = await saleItemAt(shop, [shop.locationId, elsewhere], 10);
        const b = await order(
          shop,
          [
            {
              product: bike.id,
              from: minutes(-30),
              to: minutes(300),
              unit: bike.units[0],
            },
          ],
          { charge: 100, sale: { product: oil, quantity: 1, amount: 10 } },
        );
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: `platform.pick_up('${shop.id}', '${b.orderId}')`,
          },
          {
            as: shop.members.owner.id,
            call: `platform.move_unit('${shop.id}', '${bike.units[0]}', '${bike.id}', '${elsewhere}')`,
          },
        ]);
        for (const r of raced) expect(r.failed).toBe("");
        const picked = raced[0].answer!;
        if (!picked.ok) {
          expect(["try_again", "before_pickup_time"]).toContain(picked.reason);
          expect(soldRows(b.orderId)).toBe("");
          continue;
        }
        // Which came first, by the order of their audit events.
        const first = sql(`
          select case when min(id) filter (where action = 'pick_up') <
            coalesce(min(id) filter (where entity = 'units' or action like '%move%'), 9223372036854775807)
            then 'pick_up' else 'move' end
          from platform.audit_events where tenant_id = '${shop.id}'
            and ((entity = 'bookings' and entity_id = '${b.orderId}' and action = 'pick_up')
              or (entity = 'units' and entity_id = '${bike.units[0]}' and action = 'update'
                and after ? 'location_id'));`).out;
        const place = first === "pick_up" ? shop.locationId : elsewhere;
        expect(
          soldRows(b.orderId),
          `${shop.slug} round ${round}: ${first} first`,
        ).toBe(`${place} -1`);
      }
    }
  });
});

describe("pick_up against pick_up, and against revert_pickup (review of PR 94: the re-read under the order's row)", () => {
  it("two pickups of one order with an item for sale: the item leaves stock once", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop);
        const oil = await saleItem(shop, 10);
        const b = await order(
          shop,
          [
            {
              product: bike.id,
              from: minutes(-30),
              to: minutes(300),
              unit: bike.units[0],
            },
          ],
          { charge: 100, sale: { product: oil, quantity: 2, amount: 10 } },
        );
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: `platform.pick_up('${shop.id}', '${b.orderId}')`,
          },
          {
            as: shop.members.manager.id,
            call: `platform.pick_up('${shop.id}', '${b.orderId}')`,
          },
        ]);
        for (const r of raced) expect(r.failed).toBe("");
        expect(okCount(raced), JSON.stringify(raced)).toBe(1);
        const loser = raced.find((r) => !r.answer!.ok)!.answer!;
        expect(["try_again", "nothing_to_pick_up"]).toContain(loser.reason);
        expect(stockOf(oil)).toBe(8);
        expect(reservationStates(b.orderId)).toBe("out");
      }
    }
  });

  it("pick up everything against a revert of one rental: an ok pickup leaves nothing reserved", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop, 2);
        const b = await order(shop, [
          {
            product: bike.id,
            from: minutes(-30),
            to: minutes(300),
            unit: bike.units[0],
          },
          {
            product: bike.id,
            from: minutes(-30),
            to: minutes(300),
            unit: bike.units[1],
          },
        ]);
        await answer(
          pickUp(shop.members.staff.db, shop, b.orderId, {
            rental_ids: [b.rentalIds[0]],
          }),
        );
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: `platform.pick_up('${shop.id}', '${b.orderId}')`,
          },
          {
            as: shop.members.owner.id,
            call: `platform.revert_pickup('${shop.id}', '${b.orderId}', array['${b.rentalIds[0]}']::uuid[])`,
          },
        ]);
        for (const r of raced) expect(r.failed).toBe("");
        const [picked, reverted] = raced;
        expect(reverted.answer!.ok, JSON.stringify(raced)).toBe(true);
        const first = sql(`
          select action from platform.audit_events
          where entity = 'bookings' and entity_id = '${b.orderId}'
            and action in ('pick_up', 'revert_pickup')
          order by id desc limit 2;`)
          .out.split("\n")
          .reverse()[0];
        if (!picked.answer!.ok) {
          expect(picked.answer!.reason).toBe("try_again");
          expect(byRental(b.rentalIds)).toBe("reserved,reserved");
        } else if (first === "revert_pickup") {
          // The revert landed first: a pickup of everything that answers ok
          // took the order as it stood under its row, both rentals.
          expect(byRental(b.rentalIds), JSON.stringify(raced)).toBe("out,out");
        } else {
          // The pickup landed first (only the second rental was reserved),
          // then the revert put the first one back.
          expect(byRental(b.rentalIds), JSON.stringify(raced)).toBe(
            "reserved,out",
          );
        }
      }
    }
  });
});
