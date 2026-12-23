/**
 * Phase 3, stage 5: the order edits' races, with true concurrency
 * (docs/phase-3-plan.md §8 row 5, §10 items 3, 5 and 9; §5.2). Each round
 * releases the calls at the same instant from a gate, in Bangkok (THB), New
 * York (USD, daylight saving) and Saigon (VND). Every round: an outcome the
 * rules allow, nothing half-written, the deadlock count unchanged, and the
 * ledger's invariants holding.
 *
 *   1. The gate test (M3): save_order adding a rental against pick_up of
 *      the same order: one waits, the other try_again, or both clean.
 *   2. change_rental_dates against pick_up, return_rental, the hold sweep
 *      and a payment.
 *   3. cancel_rental against pick_up, return_rental, the hold sweep and a
 *      payment.
 *   4. Coupon swaps (§5.2): A → B against B → A; A → B against a booking
 *      taking B's last use.
 *   5. cancel_order's no-show against a date change (§14, stage 4): never a
 *      no-show recorded on a pickup moved into the future.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  orderSql,
  orderWithRental,
  sql,
  sqlBackground,
  type TestTenant,
  until,
} from "./helpers";
import { brokenInvariants, serverPays } from "./ledger";
import { asSeen, blockWith, chargesOf, rentalStatus } from "./order-edits";
import {
  answer,
  type Answer,
  customer,
  deadlocks,
  minutes,
  name,
  order,
  pickUp,
  reservationStates,
  runOut,
  statusOf,
  vehicle,
} from "./order-status";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 600_000 });

const ROUNDS = 3;
let shops: TestTenant[] = [];
let deadlocksBefore: number;

beforeAll(async () => {
  deadlocksBefore = deadlocks();
  shops = [
    await createTenant("edit-races-bkk", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    }),
    await createTenant("edit-races-nyc", {
      country: "US",
      currency: "USD",
      locale: "en-US",
      timezone: "America/New_York",
    }),
    await createTenant("edit-races-sgn"),
  ];
});

afterAll(async () => {
  for (const shop of shops) expect(brokenInvariants(shop)).toEqual([]);
  expect(deadlocks()).toBe(deadlocksBefore);
  for (const shop of shops) await deleteTenant(shop);
});

/** A call; `statement` runs in its place when given (a plain SQL statement). */
type Call = { as: string | "service_role" | "none"; call: string; statement?: string };

const claims = (as: Call["as"]) =>
  as === "service_role"
    ? '{"role":"service_role"}'
    : as === "none"
      ? null
      : JSON.stringify({ sub: as, role: "authenticated" });

/** The calls, each in its own session, released together from a gate. */
async function race(calls: Call[]) {
  const gate = await closedGate();
  const marker = `edit-race-${randomUUID().slice(0, 8)}`;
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

const json = (value: unknown) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;

const line = (shop: TestTenant, product: string, from: Date, to: Date) => ({
  product_id: product,
  location_id: shop.locationId,
  starts_at: from.toISOString(),
  ends_at: to.toISOString(),
  quantity: 1,
});

/** The ways a loser may answer: cleanly, with nothing written. */
const CLEAN = new Set([
  "try_again",
  "not_booked",
  "not_editable",
  "not_cancellable",
  "nothing_to_pick_up",
  "not_out",
  "charges_changed",
  "hold_expired",
  "coupon_used_up",
]);

function settled(raced: { answer: Answer | null; failed: string }[]) {
  for (const r of raced) {
    expect(r.failed).toBe("");
    expect(r.answer, JSON.stringify(raced)).not.toBeNull();
    if (!r.answer!.ok) expect(CLEAN.has(r.answer!.reason!), JSON.stringify(raced)).toBe(true);
  }
}

describe("the gate test (M3, §10 item 5): save_order adding a rental against pick_up of the same order", () => {
  it("one waits; the other answers try_again, or both are taken; never a rental half added or half out", async () => {
    let both = 0;
    let retried = 0;
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS * 2; round++) {
        const bike = await vehicle(shop, 2);
        const b = await order(shop, [
          { product: bike.id, from: minutes(-30), to: minutes(600), unit: bike.units[0] },
        ]);
        const calls: Call[] = [
          {
            as: shop.members.staff.id,
            call: `platform.save_order('${shop.id}', '${b.orderId}', ${json({
              lines: [line(shop, bike.id, minutes(-20), minutes(600))],
            })})`,
          },
          {
            as: shop.members.manager.id,
            call: `platform.pick_up('${shop.id}', '${b.orderId}')`,
          },
        ];
        const ordered = round % 2 === 0 ? calls : [...calls].reverse();
        const raced = await race(ordered);
        settled(raced);
        const [saved, picked] = round % 2 === 0 ? raced : [...raced].reverse();
        // The addition never loses: it only waits for the pickup.
        expect(saved.answer!.ok, JSON.stringify(raced)).toBe(true);
        const states = reservationStates(b.orderId).split(",").sort().join(",");
        if (picked.answer!.ok) {
          both++;
          // The pickup took what was there when it held the order's row:
          // the first bike only, or both bikes.
          expect(["out,reserved", "out,out"]).toContain(states);
        } else {
          retried++;
          expect(picked.answer!.reason).toBe("try_again");
          expect(states).toBe("reserved,reserved");
          // Sent again, it takes both.
          expect(await answer(pickUp(shop.members.manager.db, shop, b.orderId))).toMatchObject({ ok: true });
          expect(reservationStates(b.orderId)).toBe("out,out");
        }
      }
    }
    // Which interleaving a round got is not steered; both are checked above.
    expect(both + retried).toBe(shops.length * ROUNDS * 2);
  });
});

describe("change_rental_dates against the status machine, the sweep and a payment", () => {
  it("against pick_up of the same rental: the date change or the pickup, never a moved rental that is out", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop, 2);
        const b = await order(shop, [
          { product: bike.id, from: minutes(-30), to: minutes(600), unit: bike.units[0] },
        ]);
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: `platform.change_rental_dates('${shop.id}', '${b.orderId}', ${json({
              priced_as: "booked",
              rentals: [{ rental_id: b.rentalIds[0], starts_at: minutes(-30).toISOString(), ends_at: minutes(900).toISOString() }],
            })})`,
          },
          { as: shop.members.manager.id, call: `platform.pick_up('${shop.id}', '${b.orderId}')` },
        ]);
        settled(raced);
        const [changed, picked] = raced;
        expect(picked.answer!.ok, JSON.stringify(raced)).toBe(true);
        expect(reservationStates(b.orderId)).toBe("out");
        if (!changed.answer!.ok) expect(["not_editable", "try_again"]).toContain(changed.answer!.reason);
        // The block is the reservation's, whichever won.
        expect(
          sql(`select count(*) from platform.unit_blocks b join platform.reservations r on r.id = b.reservation_id where r.booking_id = '${b.orderId}' and b.period <> r.block_period and upper(b.period) <> upper(r.block_period);`).out,
        ).toBe("0");
      }
    }
  });

  it("against return_rental of another rental of the order: both taken, or the date change sent again", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop, 2);
        const b = await order(shop, [
          { product: bike.id, from: minutes(-30), to: minutes(600), unit: bike.units[0] },
          { product: bike.id, from: minutes(300), to: minutes(900), unit: bike.units[1] },
        ]);
        await answer(pickUp(shop.members.staff.db, shop, b.orderId, { rental_ids: [b.rentalIds[0]] }));
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: `platform.change_rental_dates('${shop.id}', '${b.orderId}', ${json({
              priced_as: "booked",
              rentals: [{ rental_id: b.rentalIds[1], starts_at: minutes(400).toISOString(), ends_at: minutes(1000).toISOString() }],
            })})`,
          },
          { as: shop.members.manager.id, call: `platform.return_rental('${shop.id}', '${b.orderId}', '${b.rentalIds[0]}')` },
        ]);
        settled(raced);
        expect(raced[1].answer!.ok, JSON.stringify(raced)).toBe(true);
        if (!raced[0].answer!.ok) expect(raced[0].answer!.reason).toBe("try_again");
        expect(reservationStates(b.orderId).split(",").sort().join(",")).toBe("reserved,returned");
      }
    }
  });

  it("against the hold sweep at the expiry instant: settled once; the change answers hold_expired or lands before", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop, 2);
        const b = await order(shop, [{ product: bike.id, from: minutes(2000), to: minutes(2600) }], {
          action: "hold",
        });
        runOut(b.orderId);
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: `platform.change_rental_dates('${shop.id}', '${b.orderId}', ${json({
              priced_as: "booked",
              rentals: [{ rental_id: b.rentalIds[0], starts_at: minutes(2000).toISOString(), ends_at: minutes(3000).toISOString() }],
            })})`,
          },
          { as: "none", call: `(select platform.release_expired_holds())` },
        ]);
        expect(raced.map((r) => r.failed)).toEqual(["", ""]);
        expect(raced[0].answer, JSON.stringify(raced)).toMatchObject({ ok: false, reason: "hold_expired" });
        expect(statusOf(b.orderId)).toBe("draft");
        expect(reservationStates(b.orderId)).toBe("expired");
        expect(sql(`select count(*) from platform.audit_events where entity = 'bookings' and entity_id = '${b.orderId}' and action = 'hold_expired';`).out).toBe("1");
      }
    }
  });

  it("against a payment on the charge it re-prices: charges_changed, or the payment lands on the new charge; never a paid charge voided", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop);
        const from = minutes(3000);
        const b = await order(shop, [{ product: bike.id, from, to: minutes(3600) }], { charge: 1000 });
        const [seen] = chargesOf(b.orderId);
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: `platform.change_rental_dates('${shop.id}', '${b.orderId}', ${json({
              priced_as: "booked",
              rentals: [{ rental_id: b.rentalIds[0], starts_at: from.toISOString(), ends_at: minutes(4200).toISOString() }],
              replace: [asSeen(seen)],
              charges: [
                {
                  kind: "booking",
                  priced_at: new Date().toISOString(),
                  total: 1500,
                  tax_total: 0,
                  rate_groups: [],
                  snapshot: { non_taxable: 1500 },
                  lines: [{ rental: 0, kind: "period", product_id: bike.id, product_type: "vehicle", amount: 1500 }],
                },
              ],
            })})`,
          },
          {
            as: "service_role",
            call: `platform.record_payment('${shop.id}', ${json({
              order_id: b.orderId, amount: 600, method: "transfer", source: "system",
              received_at: new Date().toISOString(),
            })})`,
          },
        ]);
        settled(raced);
        expect(raced[1].answer!.ok, JSON.stringify(raced)).toBe(true);
        const charges = chargesOf(b.orderId);
        // No void charge holds money; the money is on an open charge.
        for (const c of charges) if (c.status === "void") expect(c.allocated).toBe(0);
        expect(charges.filter((c) => c.status === "open").reduce((s, c) => s + c.allocated, 0)).toBe(600);
        if (raced[0].answer!.ok) {
          expect(charges.map((c) => [c.status, c.total])).toEqual([["void", 1000], ["open", 1500]]);
        } else {
          expect(raced[0].answer!.reason).toBe("charges_changed");
          expect(charges.map((c) => [c.status, c.total])).toEqual([["open", 1000]]);
        }
        expect(brokenInvariants(shop)).toEqual([]);
      }
    }
  });
});

/** An order's charges (ids, amounts, status) and coupon state, as one comparable text. */
function keptRows(orderId: string): string {
  return sql(`select json_build_object(
    'charges', (select coalesce(json_agg(json_build_object('id', c.id, 'status', c.status, 'total', c.total, 'tax_total', c.tax_total) order by c.id), '[]')
      from platform.order_charges c where c.order_id = '${orderId}'),
    'uses', (select coalesce(json_agg(json_build_object('id', x.id, 'coupon_id', x.coupon_id, 'amount', x.amount, 'released', x.released_at) order by x.id), '[]')
      from platform.coupon_redemptions x where x.booking_id = '${orderId}'),
    'order', (select json_build_object('coupon_id', o.coupon_id, 'coupon_amount', o.coupon_amount)
      from platform.orders o where o.id = '${orderId}')
  )::text;`).out;
}

/** The order's History as the order page reads it (order_history()). */
async function historyEvents(shop: TestTenant, orderId: string): Promise<{ event: string }[]> {
  const { data, error } = await shop.members.staff.db.rpc("order_history", {
    p_tenant_id: shop.id,
    p_order_id: orderId,
  } as never);
  if (error) throw new Error(error.message);
  const answer = data as unknown as { ok: boolean; events: { event: string }[] };
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  return answer.events;
}

describe("cancel_rental against the status machine, the sweep and a payment", () => {
  it("against pick_up: the rental is cancelled or out, never both; the other bike goes out either way", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop, 2);
        const b = await order(shop, [
          { product: bike.id, from: minutes(-30), to: minutes(600), unit: bike.units[0] },
          { product: bike.id, from: minutes(-30), to: minutes(600), unit: bike.units[1] },
        ]);
        const raced = await race([
          { as: shop.members.staff.id, call: `platform.cancel_rental('${shop.id}', '${b.orderId}', '${b.rentalIds[1]}', ${json({ priced_as: "booked" })})` },
          { as: shop.members.manager.id, call: `platform.pick_up('${shop.id}', '${b.orderId}')` },
        ]);
        settled(raced);
        const [cancelled, picked] = raced;
        if (!picked.answer!.ok) {
          expect(picked.answer!.reason).toBe("try_again");
          await answer(pickUp(shop.members.manager.db, shop, b.orderId));
        }
        const second = reservationStates(b.orderId);
        if (cancelled.answer!.ok) {
          expect(rentalStatus(b.rentalIds[1])).toBe("canceled");
          expect(second.split(",").sort().join(",")).toBe("cancelled,out");
          // Its block had started: clipped at the cancel, as cancel_order does.
          expect(
            sql(`select bool_and(upper(period) <= now()) from platform.unit_blocks where reservation_id = '${b.reservationIds[1]}';`).out,
          ).toBe("t");
        } else {
          expect(cancelled.answer!.reason).toBe("not_cancellable");
          expect(second).toBe("out,out");
        }
      }
    }
  });

  it("against return_rental of the other bike: both taken, or the cancel sent again", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop, 2);
        const b = await order(shop, [
          { product: bike.id, from: minutes(-30), to: minutes(600), unit: bike.units[0] },
          { product: bike.id, from: minutes(300), to: minutes(900), unit: bike.units[1] },
        ]);
        await answer(pickUp(shop.members.staff.db, shop, b.orderId, { rental_ids: [b.rentalIds[0]] }));
        const raced = await race([
          { as: shop.members.staff.id, call: `platform.cancel_rental('${shop.id}', '${b.orderId}', '${b.rentalIds[1]}', ${json({ priced_as: "booked" })})` },
          { as: shop.members.manager.id, call: `platform.return_rental('${shop.id}', '${b.orderId}', '${b.rentalIds[0]}')` },
        ]);
        settled(raced);
        expect(raced[1].answer!.ok).toBe(true);
        if (!raced[0].answer!.ok) expect(raced[0].answer!.reason).toBe("try_again");
        else
          expect(reservationStates(b.orderId).split(",").sort().join(",")).toBe(
            "cancelled,returned",
          );
      }
    }
  });

  it("against the hold sweep at the expiry instant: settled once; the cancel answers hold_expired, the settlement kept (issue 133)", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop, 2);
        const b = await order(
          shop,
          [
            { product: bike.id, from: minutes(2000), to: minutes(2600) },
            { product: bike.id, from: minutes(2000), to: minutes(2600) },
          ],
          { action: "hold" },
        );
        // What the refused cancel must leave as it was (Mark, issue 133).
        // Read before the hold runs out: from then on the Supabase stack's
        // own minute job may settle it at any moment (issue 336).
        const kept = keptRows(b.orderId);
        const events = await historyEvents(shop, b.orderId);
        runOut(b.orderId);
        const raced = await race([
          { as: shop.members.staff.id, call: `platform.cancel_rental('${shop.id}', '${b.orderId}', '${b.rentalIds[1]}', ${json({ priced_as: "booked" })})` },
          { as: "none", call: `(select platform.release_expired_holds())` },
        ]);
        expect(raced.map((r) => r.failed)).toEqual(["", ""]);
        // Issue 133 (Mark, decision 4): a hold that runs out inside the call
        // is settled and kept, and the cancel answers hold_expired, as
        // swap_order_coupon() does; it was priced for a held order.
        expect(raced[0].answer, JSON.stringify(raced)).toMatchObject({ ok: false, reason: "hold_expired" });
        expect(statusOf(b.orderId)).toBe("draft");
        expect(rentalStatus(b.rentalIds[1])).toBe("draft");
        expect(rentalStatus(b.rentalIds[0])).toBe("draft");
        expect(sql(`select count(*) from platform.audit_events where entity = 'bookings' and entity_id = '${b.orderId}' and action = 'hold_expired';`).out).toBe("1");
        // Nothing else written: the charges (ids, amounts, status) and the
        // coupon state as they were, and History has the settlement's own
        // entries and nothing more: "expire" for the held reservations
        // (written by the sweep or by settle_order_hold(), whichever came
        // first) and "hold_expired" for the order, one of each.
        expect(keptRows(b.orderId)).toBe(kept);
        const after = await historyEvents(shop, b.orderId);
        expect(after.slice(0, events.length)).toEqual(events);
        expect(after.slice(events.length).map((e) => e.event).sort()).toEqual(["expire", "hold_expired"]);
      }
    }
  });

  it("against a payment: the credit it leaves is applied, or charges_changed; the invariants hold", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop, 2);
        const b = await order(
          shop,
          [
            { product: bike.id, from: minutes(3000), to: minutes(3600) },
            { product: bike.id, from: minutes(3000), to: minutes(3600) },
          ],
          { charge: 500 },
        );
        await serverPays(shop, b.orderId, 1000);
        const [seen] = chargesOf(b.orderId);
        const raced = await race([
          {
            as: shop.members.staff.id,
            call: `platform.cancel_rental('${shop.id}', '${b.orderId}', '${b.rentalIds[1]}', ${json({
              priced_as: "booked",
              replace: [asSeen(seen)],
              charges: [
                {
                  kind: "difference",
                  priced_at: new Date().toISOString(),
                  total: -500,
                  tax_total: 0,
                  rate_groups: [],
                  snapshot: { non_taxable: -500 },
                  lines: [{ rental: 1, kind: "credit", product_id: bike.id, product_type: "vehicle", amount: -500 }],
                },
              ],
            })})`,
          },
          {
            as: "service_role",
            call: `platform.record_refund('${shop.id}', ${json({
              order_id: b.orderId, amount: 200, method: "transfer", source: "system",
              received_at: new Date().toISOString(),
            })})`,
          },
        ]);
        expect(raced.map((r) => r.failed)).toEqual(["", ""]);
        const [cancelled] = raced;
        if (!cancelled.answer!.ok) expect(cancelled.answer!.reason).toBe("charges_changed");
        expect(brokenInvariants(shop)).toEqual([]);
      }
    }
  });
});

describe("coupon swaps (§5.2)", () => {
  async function coupon(shop: TestTenant, over: Record<string, unknown> = {}) {
    await shop.members.owner.db.rpc("save_pricing_settings", {
      p_tenant_id: shop.id,
      p_settings: { coupons_enabled: true } as never,
    });
    const { data, error } = await shop.members.owner.db.rpc("save_coupon", {
      p_tenant_id: shop.id,
      p_coupon: {
        code: name("SW").replace(/[^A-Za-z0-9]/g, "").toUpperCase(),
        kind: "percent",
        percent_bp: 1000,
        channels: ["staff", "booking_page", "marketplace"],
        ...over,
      },
    } as never);
    if (error) throw new Error(error.message);
    return (data as unknown as { id: string }).id;
  }

  async function held(shop: TestTenant, couponId: string) {
    const bike = await vehicle(shop);
    const { data, error } = await shop.members.staff.db.rpc("create_order", {
      p_tenant_id: shop.id,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "hold",
        customer_id: await customer(shop),
        coupon: { coupon_id: couponId, amount: 10 },
        lines: [line(shop, bike.id, minutes(5000), minutes(5600))],
      } as never,
    });
    if (error) throw new Error(error.message);
    return (data as unknown as { order_id: string }).order_id;
  }

  const live = (couponId: string) =>
    Number(sql(`select count(*) from platform.coupon_redemptions where coupon_id = '${couponId}' and released_at is null;`).out);

  it("A → B against B → A (each coupon one use): 0 deadlocks, never two uses of one coupon", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const a = await coupon(shop, { max_uses: 1 });
        const bc = await coupon(shop, { max_uses: 1 });
        const first = await held(shop, a);
        const second = await held(shop, bc);
        const raced = await race([
          { as: shop.members.staff.id, call: `platform.swap_order_coupon('${shop.id}', '${first}', ${json({ coupon: { coupon_id: bc, amount: 10 }, priced_as: "booked" })})` },
          { as: shop.members.manager.id, call: `platform.swap_order_coupon('${shop.id}', '${second}', ${json({ coupon: { coupon_id: a, amount: 10 }, priced_as: "booked" })})` },
        ]);
        settled(raced);
        expect(live(a)).toBe(1);
        expect(live(bc)).toBe(1);
      }
    }
  });

  it("A → B against a booking taking B's last use: one of them gets it", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const a = await coupon(shop);
        const bc = await coupon(shop, { max_uses: 1 });
        const swapping = await held(shop, a);
        const bike = await vehicle(shop);
        const raced = await race([
          { as: shop.members.staff.id, call: `platform.swap_order_coupon('${shop.id}', '${swapping}', ${json({ coupon: { coupon_id: bc, amount: 10 }, priced_as: "booked" })})` },
          {
            as: shop.members.manager.id,
            call: orderSql(shop.id, {
              channel: "walk_in",
              mode: "staff",
              customer_id: await customer(shop),
              lines: [line(shop, bike.id, minutes(5000), minutes(5600))],
              coupon: { coupon_id: bc, amount: 10 },
            } as never),
          },
        ]);
        for (const r of raced) expect(r.failed).toBe("");
        expect(raced.filter((r) => r.answer?.ok).length, JSON.stringify(raced)).toBe(1);
        expect(live(bc)).toBe(1);
        // The loser's old state: the swap kept A's use when it lost.
        if (!raced[0].answer!.ok) expect(live(a)).toBe(1);
        else expect(live(a)).toBe(0);
      }
    }
  });
});

describe("cancel_order's no-show against a date change (§14, stage 4)", () => {
  it("never a no-show recorded on a Moto Mangos order whose pickup moved into the future", async () => {
    for (const shop of shops) {
      for (let round = 0; round < ROUNDS; round++) {
        const bike = await vehicle(shop);
        const made = await orderWithRental(
          shop.id,
          {
            product_id: bike.id,
            location_id: shop.locationId,
            starts_at: minutes(-90).toISOString(),
            ends_at: minutes(600).toISOString(),
          },
          { channel: "marketplace", mode: "instant" },
        );
        const raced = await race([
          {
            as: "service_role",
            call: `platform.cancel_order('${shop.id}', '${made.orderId}', 'customer', 'no_show')`,
          },
          {
            as: "service_role",
            call: `platform.change_rental_dates('${shop.id}', '${made.orderId}', ${json({
              priced_as: "booked",
              rentals: [{ rental_id: made.rentalId, starts_at: minutes(240).toISOString(), ends_at: minutes(900).toISOString() }],
            })})`,
          },
        ]);
        expect(raced.map((r) => r.failed)).toEqual(["", ""]);
        const [cancelled, changed] = raced;
        const status = statusOf(made.orderId);
        if (cancelled.answer!.ok) {
          // The cancel held the order's row first: the date change found it
          // cancelled, and the pickup is where the no-show was judged.
          expect(status).toBe("canceled");
          expect(changed.answer!.ok).toBe(false);
          expect(
            sql(`select starts_at < now() from platform.rentals where id = '${made.rentalId}';`).out,
          ).toBe("t");
        } else {
          expect(["too_early_for_no_show", "try_again"]).toContain(cancelled.answer!.reason);
          expect(changed.answer!.ok).toBe(true);
          expect(status).toBe("booked");
        }
      }
    }
  });
});

/**
 * One call commits while the other, having read the order without a lock,
 * waits for the first one's locks: the order it read is gone by the time it
 * holds the order's row. A race leaves that window to chance; this holds it
 * open, so the re-read under the row is what decides.
 */
async function behind(first: Call, second: Call) {
  const gate = await closedGate();
  const held = `edit-held-${randomUUID().slice(0, 8)}`;
  const waiting = `edit-waiting-${randomUUID().slice(0, 8)}`;
  const run = ({ as, call, statement }: Call, marker: string, wait: boolean) => {
    const c = claims(as);
    return sqlBackground(`
      begin;
      ${c ? `select set_config('request.jwt.claims', '${c}', true);` : ""}
      ${statement ?? `select ${call}::text`} /* ${marker} */;
      ${wait ? gate.wait(held) : ""}
      commit;`);
  };
  const firstDone = run(first, held, true);
  // The first call is done and waits at the gate, its locks held.
  await until(
    `select 'at gate' from pg_stat_activity
     where state = 'active' and query like '%pg_advisory_xact_lock_shared%${held}%' and pid <> pg_backend_pid();`,
    120_000,
  );
  const secondDone = run(second, waiting, false);
  // The second has read the order and waits for the first one's locks.
  await until(
    `select 'waiting' from pg_stat_activity
     where wait_event_type = 'Lock' and query like '%${waiting}%' and pid <> pg_backend_pid();`,
    120_000,
  );
  await gate.open();
  return (await Promise.all([firstDone, secondDone])).map(({ out, failed }) => {
    const line = out
      .split("\n")
      .reverse()
      .find((l) => l.startsWith("{"));
    return { answer: line ? (JSON.parse(line) as Answer) : null, failed };
  });
}

describe("the re-reads under the order's row, with the order changed while the call waits", () => {
  it("save_order adding a rental read the order booked; a cancel lands first: try_again, nothing added to the cancelled order", async () => {
    for (const shop of shops) {
      const bike = await vehicle(shop, 2);
      const b = await order(shop, [{ product: bike.id, from: minutes(600), to: minutes(1200), unit: bike.units[0] }]);
      const [cancelled, saved] = await behind(
        {
          as: shop.members.manager.id,
          call: `platform.cancel_order('${shop.id}', '${b.orderId}', 'customer', 'customer_request')`,
        },
        {
          as: shop.members.staff.id,
          call: `platform.save_order('${shop.id}', '${b.orderId}', ${json({
            lines: [line(shop, bike.id, minutes(600), minutes(1200))],
          })})`,
        },
      );
      expect([cancelled.failed, saved.failed]).toEqual(["", ""]);
      expect(cancelled.answer!.ok, JSON.stringify(cancelled)).toBe(true);
      expect(saved.answer, JSON.stringify(saved)).toMatchObject({ ok: false, reason: "try_again" });
      expect(statusOf(b.orderId)).toBe("canceled");
      expect(sql(`select count(*) from platform.rentals where order_id = '${b.orderId}';`).out).toBe("1");
      expect(reservationStates(b.orderId)).toBe("cancelled");
    }
  });

  it("cancel_order judged a no-show on the old pickup; a date change into the future lands first: try_again, no no-show", async () => {
    for (const shop of shops) {
      const bike = await vehicle(shop);
      const made = await orderWithRental(
        shop.id,
        {
          product_id: bike.id,
          location_id: shop.locationId,
          starts_at: minutes(-90).toISOString(),
          ends_at: minutes(600).toISOString(),
        },
        { channel: "marketplace", mode: "instant" },
      );
      const [changed, cancelled] = await behind(
        {
          as: "service_role",
          call: `platform.change_rental_dates('${shop.id}', '${made.orderId}', ${json({
            priced_as: "booked",
            rentals: [{ rental_id: made.rentalId, starts_at: minutes(240).toISOString(), ends_at: minutes(900).toISOString() }],
          })})`,
        },
        {
          as: "service_role",
          call: `platform.cancel_order('${shop.id}', '${made.orderId}', 'customer', 'no_show')`,
        },
      );
      expect([changed.failed, cancelled.failed]).toEqual(["", ""]);
      expect(changed.answer!.ok, JSON.stringify(changed)).toBe(true);
      expect(cancelled.answer, JSON.stringify(cancelled)).toMatchObject({ ok: false, reason: "try_again" });
      expect(statusOf(made.orderId)).toBe("booked");
      expect(sql(`select no_show from platform.orders where id = '${made.orderId}';`).out).toBe("f");
    }
  });
});

describe("review of PR 100: the under-lock re-checks, with the unit changed while the call waits", () => {
  const day = (base: number, n: number) => new Date(base + n * 24 * 60 * 60 * 1000);
  const units = (reservationId: string) =>
    sql(
      `select coalesce(string_agg(unit_id::text, ','), '') from platform.unit_blocks where reservation_id = '${reservationId}';`,
    ).out;

  it("fix 1: change_rental_dates chose a replacement unit; a move_unit() of it to another product lands first: try_again, the booking where it was", async () => {
    for (const shop of shops) {
      const base = minutes(0).getTime();
      const bike = await vehicle(shop, 2);
      const elsewhere = await vehicle(shop, 0);
      const [mine, other] = bike.units;
      const b = await order(shop, [
        { product: bike.id, from: day(base, 40), to: day(base, 41), unit: mine },
      ]);
      // Its own unit is booked at the new time: the replacement is the other.
      await blockWith(shop, bike.id, mine, day(base, 42), day(base, 43));
      const [moved, changed] = await behind(
        {
          as: shop.members.owner.id,
          call: `platform.move_unit('${shop.id}', '${other}', '${elsewhere.id}', '${shop.locationId}')`,
        },
        {
          as: shop.members.staff.id,
          call: `platform.change_rental_dates('${shop.id}', '${b.orderId}', ${json({
            priced_as: "booked",
            rentals: [
              {
                rental_id: b.rentalIds[0],
                starts_at: day(base, 42).toISOString(),
                ends_at: day(base, 43).toISOString(),
              },
            ],
          })})`,
        },
      );
      expect([moved.failed, changed.failed]).toEqual(["", ""]);
      expect(moved.answer, JSON.stringify(moved)).toMatchObject({ ok: true });
      expect(changed.answer, JSON.stringify(changed)).toMatchObject({
        ok: false,
        reason: "try_again",
      });
      // A reservation that holds a unit names that unit's product.
      expect(units(b.reservationIds[0])).toBe(mine);
      expect(
        sql(
          `select (r.product_id = u.product_id)::text from platform.reservations r join platform.unit_blocks k on k.reservation_id = r.id join platform.units u on u.id = k.unit_id where r.id = '${b.reservationIds[0]}';`,
        ).out,
      ).toBe("true");
    }
  });

  it("item 9: change_rental_dates chose a replacement unit; another order books it first: try_again, not the constraint's unit_taken", async () => {
    for (const shop of shops) {
      const base = minutes(0).getTime();
      const bike = await vehicle(shop, 2);
      const [mine, other] = bike.units;
      const b = await order(shop, [
        { product: bike.id, from: day(base, 50), to: day(base, 51), unit: mine },
      ]);
      await blockWith(shop, bike.id, mine, day(base, 52), day(base, 53));
      const booking = {
        channel: "walk_in",
        mode: "staff",
        action: "reserve",
        lines: [
          {
            product_id: bike.id,
            location_id: shop.locationId,
            starts_at: day(base, 52).toISOString(),
            ends_at: day(base, 53).toISOString(),
            quantity: 1,
            unit_ids: [other],
          },
        ],
      };
      const [booked, changed] = await behind(
        {
          as: shop.members.staff.id,
          call: `platform.create_order('${shop.id}', ${json(booking)})`,
        },
        {
          as: shop.members.staff.id,
          call: `platform.change_rental_dates('${shop.id}', '${b.orderId}', ${json({
            priced_as: "booked",
            rentals: [
              {
                rental_id: b.rentalIds[0],
                starts_at: day(base, 52).toISOString(),
                ends_at: day(base, 53).toISOString(),
              },
            ],
          })})`,
        },
      );
      expect([booked.failed, changed.failed]).toEqual(["", ""]);
      expect(booked.answer, JSON.stringify(booked)).toMatchObject({ ok: true });
      expect(changed.answer, JSON.stringify(changed)).toMatchObject({
        ok: false,
        reason: "try_again",
      });
      expect(units(b.reservationIds[0])).toBe(mine);
    }
  });

  it("item 9: add_to_order picked a unit; the unit is moved to another place first: not booked there", async () => {
    for (const shop of shops) {
      const base = minutes(0).getTime();
      const branch = sql(
        `with made as (insert into platform.locations (tenant_id, name, timezone) values ('${shop.id}', '${name("Branch")}', 'Asia/Bangkok') returning id) select id from made;`,
      ).out;
      const bike = await vehicle(shop, 2);
      const [mine, other] = bike.units;
      const b = await order(shop, [
        { product: bike.id, from: day(base, 60), to: day(base, 61), unit: mine },
      ]);
      // Its own unit is booked at the added time: the pick is the other.
      await blockWith(shop, bike.id, mine, day(base, 63), day(base, 64));
      const [moved, added] = await behind(
        {
          as: "none",
          call: "",
          statement: `update platform.units set location_id = '${branch}' where id = '${other}' returning 'moved'`,
        },
        {
          as: shop.members.staff.id,
          call: `platform.add_to_order('${shop.id}', '${b.orderId}', ${json({
            lines: [
              {
                product_id: bike.id,
                location_id: shop.locationId,
                starts_at: day(base, 63).toISOString(),
                ends_at: day(base, 64).toISOString(),
                quantity: 1,
              },
            ],
          })})`,
        },
      );
      expect([moved.failed, added.failed]).toEqual(["", ""]);
      expect(added.answer, JSON.stringify(added)).toMatchObject({
        ok: false,
        reason: "unavailable",
      });
      // Nothing of the order sits on a unit at another place.
      expect(
        sql(
          `select count(*) from platform.reservations r join platform.unit_blocks k on k.reservation_id = r.id join platform.units u on u.id = k.unit_id where r.booking_id = '${b.orderId}' and u.location_id <> r.location_id;`,
        ).out,
      ).toBe("0");
    }
  });
});
