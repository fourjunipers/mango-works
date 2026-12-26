/**
 * Order follow-ups (migration 20261208000100_platform_order_follow_ups):
 *
 *  1. A staff price change (§9.2 answer 8; its reason optional, Mark, 4 Dec
 *     2026): store_charges() takes a line marked price_changed only from a
 *     member staff_may(…, 'change_price') answers yes for, keeps the caller
 *     as override_by and the reason, when one is given (1 to 500
 *     characters), as override_reason. History shows it, with or without
 *     a reason.
 *  2. edit_return_time() takes "no_late_charge" as return_rental() does
 *     (Mark, 4 Dec 2026).
 *  3. swap_rental_unit()'s new-bike stale view (Fable review of PR 107: M3,
 *     M4, and the survivors s5 and s6 of the lookup it replaces).
 *  4. The order page's deposit, read from the database and mapped
 *     (orderViewFrom), the reviewer's probes B, C and D of PR 107: S2, M1,
 *     M2 (no migration: the mapper's fix, red first in its unit tests and
 *     here).
 *
 * Each test was written before the migration and seen red without it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { depositOwed, depositStatus } from "@/lib/order-view";
import { orderViewFrom } from "@/lib/order-view-read";
import {
  createTenant,
  deleteTenant,
  type Db,
  sql,
  type TestTenant,
} from "./helpers";
import { addCharge, asStaff, makeOrder, money, serverPays, taken } from "./ledger";
import { asSeen, cancelRental, chargesOf, creditLine, plainCharge } from "./order-edits";
import { orderHistory, orderView } from "./order-reads";
import {
  answer,
  between,
  customer,
  lateCharge,
  minutes,
  order,
  // Also hands over a booking whose time is over, for the late returns here.
  pickUpEnded as pickUp,
  returnRental,
  service,
  vehicle,
} from "./order-status";
import {
  editReturnTime,
  extendRental,
  extension,
  rentalReservations,
  stockInStep,
  swapCharge,
  swapUnit,
} from "./rental-changes";

vi.setConfig({ testTimeout: 120_000 });

let shop: TestTenant;
beforeAll(async () => {
  shop = await createTenant("follow-ups", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
}, 120_000);
afterAll(async () => deleteTenant(shop));

const setting = (column: string, on: boolean) => {
  const done = sql(
    `update platform.tenants set ${column} = ${on} where id = '${shop.id}';`,
  );
  if (done.failed) throw new Error(done.failed);
};

/** The shop's orders, lines and charges: what a refused call must leave as it was. */
const written = () =>
  sql(`
    select (select count(*) from platform.orders where tenant_id = '${shop.id}')
      || '|' || (select count(*) from platform.order_lines where tenant_id = '${shop.id}')
      || '|' || (select count(*) from platform.order_charges where tenant_id = '${shop.id}')
      || '|' || (select count(*) from platform.reservations where tenant_id = '${shop.id}');`)
    .out;

// ------------------------------------------------------------------ 1

/**
 * create_order() with one bike whose period line was changed by hand from
 * 1,000.00 to 800.00; `change` is merged into the line (`changed()`: a
 * price change, with a reason or none; null: no price change).
 */
async function bookChanged(
  client: Db,
  change: Record<string, unknown> | null,
  how: { channel: string; mode: string } = { channel: "walk_in", mode: "staff" },
) {
  const bike = await vehicle(shop, 1);
  const from = minutes(60 * 24 * 10);
  const to = minutes(60 * 24 * 11);
  const line: Record<string, unknown> = {
    rental: 0,
    kind: "period",
    product_id: bike.id,
    product_type: "vehicle",
    period_start: from.toISOString(),
    period_end: to.toISOString(),
    list_price: 100_000,
    amount: 80_000,
    ...(change ?? {}),
  };
  return client.rpc("create_order", {
    p_tenant_id: shop.id,
    p_order: {
      ...how,
      action: "reserve",
      customer_id: await customer(shop),
      lines: [
        {
          product_id: bike.id,
          location_id: shop.locationId,
          starts_at: from.toISOString(),
          ends_at: to.toISOString(),
          quantity: 1,
        },
      ],
      charges: [
        {
          kind: "booking",
          priced_at: new Date().toISOString(),
          total: 80_000,
          tax_total: 0,
          rate_groups: [],
          snapshot: { non_taxable: 80_000 },
          lines: [line],
        },
      ],
    } as never,
  });
}

/** A staff price change on a line, with its reason when one is given (Mark, 4 Dec 2026: optional). */
const changed = (reason?: unknown) => ({
  price_changed: true,
  // 1,000.00 to 800.00: a fifth off (the ratio a re-price carries).
  price_change_num: 20_000,
  price_change_den: 100_000,
  ...(reason === undefined ? {} : { override_reason: reason }),
});

const orderOf = (data: unknown) => (data as { order_id: string }).order_id;
const overrideOf = (orderId: string) =>
  sql(
    `select coalesce(override_reason, '-') || '|' || coalesce(override_by::text, '-') || '|' || list_price || '|' || amount
     from platform.order_lines where order_id = '${orderId}';`,
  ).out;
const priceChangeIn = async (orderId: string) =>
  (await orderHistory(shop.members.owner.db, shop, orderId)).events.find(
    (e) => e.event === "price_changed",
  );

describe("1. a staff price change, its reason optional (store_charges; Mark, 4 Dec 2026)", () => {
  it("staff who may change a price, with a reason: the line keeps the reason and who changed it, and History shows both", async () => {
    setting("staff_can_change_price", true);
    const made = await bookChanged(shop.members.staff.db, changed("  Returning customer  "));
    expect(made.error, made.error?.message).toBeNull();
    const orderId = orderOf(made.data);
    expect(overrideOf(orderId)).toBe(`Returning customer|${shop.members.staff.id}|100000|80000`);
    const change = await priceChangeIn(orderId);
    expect(change?.detail).toMatchObject({
      reason: "Returning customer",
      list_price: 100_000,
      amount: 80_000,
    });
    expect(change!.by).toBe(
      sql(`select name from public.profiles where id = '${shop.members.staff.id}';`).out,
    );
  });

  it("with no reason, or a blank one: taken, override_reason null, override_by the caller, and History shows the change without a reason", async () => {
    setting("staff_can_change_price", true);
    for (const reason of [undefined, null, "", "   "]) {
      const made = await bookChanged(shop.members.staff.db, changed(reason));
      expect(made.error, `${JSON.stringify(reason)}: ${made.error?.message}`).toBeNull();
      const orderId = orderOf(made.data);
      expect(overrideOf(orderId), JSON.stringify(reason)).toBe(
        `-|${shop.members.staff.id}|100000|80000`,
      );
      const change = await priceChangeIn(orderId);
      expect(change, JSON.stringify(reason)).toBeDefined();
      expect(change!.detail).toMatchObject({ list_price: 100_000, amount: 80_000 });
      expect(change!.detail).not.toHaveProperty("reason");
      // The page's read marks it too.
      const view = (await orderView(shop.members.staff.db, shop, orderId)) as unknown as {
        lines: { price_changed: boolean; override_reason: string | null }[];
      };
      expect(view.lines.map((l) => [l.price_changed, l.override_reason])).toEqual([[true, null]]);
    }
  });

  it("staff with staff_can_change_price off: price_change_not_allowed, nothing written, with or without a reason; owners and managers whatever the setting", async () => {
    setting("staff_can_change_price", false);
    try {
      const before = written();
      for (const change of [changed("Price match"), changed()]) {
        const refused = await bookChanged(shop.members.staff.db, change);
        expect(refused.error?.message).toBe("price_change_not_allowed");
        expect(refused.error?.code).toBe("P0001");
      }
      expect(written()).toBe(before);
      for (const role of ["owner", "manager"] as const) {
        const made = await bookChanged(shop.members[role].db, changed("Long stay"));
        expect(made.error, `${role}: ${made.error?.message}`).toBeNull();
        expect(overrideOf(orderOf(made.data))).toBe(
          `Long stay|${shop.members[role].id}|100000|80000`,
        );
      }
    } finally {
      setting("staff_can_change_price", true);
    }
  });

  it("order_view's may.change_price is what store_charges takes: false for the server, true for the owner (review of PR 110)", async () => {
    const made = await bookChanged(shop.members.owner.db, changed());
    const orderId = orderOf(made.data);
    const may = async (client: Db) =>
      ((await orderView(client, shop, orderId)) as unknown as { may: { change_price: boolean } }).may
        .change_price;
    expect(await may(service)).toBe(false);
    expect(await may(shop.members.owner.db)).toBe(true);
  });

  it("the server (no role) may not change a price: price_change_not_allowed, nothing written", async () => {
    const before = written();
    // An online order, as bookOnline() makes one.
    const refused = await bookChanged(service, changed(), {
      channel: "booking_page",
      mode: "instant",
    });
    expect(refused.error?.message, JSON.stringify(refused.data)).toBe("price_change_not_allowed");
    expect(written()).toBe(before);
  });

  it("refused as invalid_charge, nothing written: a reason over 500 characters or not text; a reason with no price change; price_changed anything but true", async () => {
    const before = written();
    for (const change of [
      changed("x".repeat(501)),
      changed(42),
      changed(true),
      { override_reason: "A reason, no change" },
      // With a ratio, so only the marker itself is wrong.
      { price_changed: "yes", price_change_num: 1, price_change_den: 5 },
      { price_changed: 1, price_change_num: 1, price_change_den: 5 },
      { price_changed: false, override_reason: "x" },
    ]) {
      const refused = await bookChanged(shop.members.owner.db, change);
      expect(refused.error?.message, JSON.stringify(change).slice(0, 60)).toBe("invalid_charge");
    }
    expect(written()).toBe(before);
    const longest = await bookChanged(shop.members.staff.db, changed("y".repeat(500)));
    expect(longest.error, longest.error?.message).toBeNull();
    expect(overrideOf(orderOf(longest.data)).split("|")[0]).toHaveLength(500);
    // No change at all: nothing kept, and History has no price change.
    for (const change of [null, { price_changed: null }]) {
      const plain = await bookChanged(shop.members.staff.db, change);
      expect(plain.error, plain.error?.message).toBeNull();
      expect(overrideOf(orderOf(plain.data))).toBe("-|-|100000|80000");
      expect(await priceChangeIn(orderOf(plain.data))).toBeUndefined();
    }
  });

  it("every charge writer goes through it: an extension line changed by staff who may not is refused, nothing written", async () => {
    setting("staff_can_change_price", false);
    try {
      const bike = await vehicle(shop, 1);
      const b = await order(
        shop,
        [{ product: bike.id, from: minutes(-60), to: minutes(24 * 60), unit: bike.units[0] }],
        { charge: 3000 },
      );
      expect((await answer(pickUp(shop.members.staff.db, shop, b.orderId))).ok).toBe(true);
      const endsAt = new Date(
        sql(
          `select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from platform.rentals where id = '${b.rentalIds[0]}';`,
        ).out,
      );
      const newEnd = new Date(endsAt.getTime() + 86_400_000);
      const [charge] = extension(bike.id, endsAt, newEnd, 500);
      charge.lines[0].price_changed = true;
      charge.lines[0].price_change_num = 1;
      charge.lines[0].price_change_den = 5;
      const before = written();
      const refused = await extendRental(shop.members.staff.db, shop, b.orderId, b.rentalIds[0], {
        ends_at: newEnd.toISOString(),
        was_ends_at: endsAt.toISOString(),
        charges: [charge],
      });
      expect(refused.error?.message).toBe("price_change_not_allowed");
      expect(written()).toBe(before);
      // Without the change it is an extension like any other.
      delete charge.lines[0].price_changed;
      delete charge.lines[0].price_change_num;
      delete charge.lines[0].price_change_den;
      const taken = await answer(
        extendRental(shop.members.staff.db, shop, b.orderId, b.rentalIds[0], {
          ends_at: newEnd.toISOString(),
          was_ends_at: endsAt.toISOString(),
          charges: [charge],
        }),
      );
      expect(taken, JSON.stringify(taken)).toMatchObject({ ok: true });
    } finally {
      setting("staff_can_change_price", true);
    }
  });
});

// ------------------------------------------------------------------ 2

const returnedAt = (rentalId: string) =>
  sql(
    `select to_char(returned_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from platform.rentals where id = '${rentalId}';`,
  ).out;

const returnRow = (rentalId: string) =>
  sql(
    `select coalesce(return_charge_id::text, '-') || '|' || coalesce(late_charged::text, '-') from platform.rentals where id = '${rentalId}';`,
  ).out;

/**
 * Picked up ten hours ago, due back three hours ago (late from then: the
 * order's grace is 0, the default since charge rules CR2), returned an hour
 * ago, late,
 * with nothing to pay (no_late_charge), by staff who may not waive.
 */
async function returnedFree() {
  const bike = await vehicle(shop, 1);
  const b = await order(shop, [
    { product: bike.id, from: minutes(-600), to: minutes(-180), unit: bike.units[0] },
  ]);
  expect((await answer(pickUp(shop.members.staff.db, shop, b.orderId))).ok).toBe(true);
  sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${b.orderId}';`);
  const done = await answer(
    returnRental(shop.members.owner.db, shop, b.orderId, b.rentalIds[0], {
      returned_at: minutes(-60).toISOString(),
      reason: "Back an hour ago",
      no_late_charge: true,
    }),
  );
  expect(done, JSON.stringify(done)).toMatchObject({ ok: true, late: true });
  return { ...b, product: bike.id };
}

describe("2. edit_return_time with no_late_charge (Mark, 4 Dec 2026)", () => {
  it("a late return with nothing to pay corrected to another late time with nothing to pay: taken by staff who may not waive, still no charge", async () => {
    setting("staff_can_edit_return_time", true);
    setting("staff_can_waive_late_charge", false);
    const b = await returnedFree();
    const charges = chargesOf(b.orderId).length;
    const was = returnedAt(b.rentalIds[0]);
    const to = minutes(-90);
    const edited = await answer(
      editReturnTime(shop.members.staff.db, shop, b.orderId, b.rentalIds[0], {
        returned_at: to.toISOString(),
        was_returned_at: was,
        reason: "Typed the wrong time",
        no_late_charge: true,
      }),
    );
    expect(edited, JSON.stringify(edited)).toMatchObject({ ok: true, late: true, charge_id: null });
    expect(Date.parse(returnedAt(b.rentalIds[0]))).toBe(to.getTime());
    expect(returnRow(b.rentalIds[0])).toBe("-|-");
    expect(chargesOf(b.orderId)).toHaveLength(charges);
    // Without it, the same edit still needs a charge.
    const again = await answer(
      editReturnTime(shop.members.staff.db, shop, b.orderId, b.rentalIds[0], {
        returned_at: minutes(-80).toISOString(),
        was_returned_at: returnedAt(b.rentalIds[0]),
        reason: "Typed the wrong time again",
      }),
    );
    expect(again.reason).toBe("late_charge_needed");
  });

  it("a late charge without money, edited to a late time with nothing to pay: the charge is voided and none takes its place", async () => {
    setting("staff_can_edit_return_time", true);
    const bike = await vehicle(shop, 1);
    const b = await order(shop, [
      { product: bike.id, from: minutes(-600), to: minutes(-300), unit: bike.units[0] },
    ]);
    expect((await answer(pickUp(shop.members.staff.db, shop, b.orderId))).ok).toBe(true);
    sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${b.orderId}';`);
    const endsAt = new Date(
      sql(
        `select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from platform.rentals where id = '${b.rentalIds[0]}';`,
      ).out,
    );
    const at = minutes(-30);
    const returned = await answer(
      returnRental(shop.members.owner.db, shop, b.orderId, b.rentalIds[0], {
        returned_at: at.toISOString(),
        reason: "Back half an hour ago",
        late_charge: lateCharge([{ index: 0, productId: bike.id, endsAt }], at, 1500),
      }),
    );
    expect(returned, JSON.stringify(returned)).toMatchObject({ ok: true, late: true });
    const lateId = returned.charge_id as string;
    const edited = await answer(
      editReturnTime(shop.members.staff.db, shop, b.orderId, b.rentalIds[0], {
        returned_at: minutes(-200).toISOString(),
        was_returned_at: returnedAt(b.rentalIds[0]),
        reason: "Came back earlier, a few hours late",
        no_late_charge: true,
      }),
    );
    expect(edited, JSON.stringify(edited)).toMatchObject({ ok: true, late: true, charge_id: null });
    expect(chargesOf(b.orderId).find((c) => c.id === lateId)?.status).toBe("void");
    expect(returnRow(b.rentalIds[0])).toBe("-|-");
  });

  it("the same guards as return_rental: true only, never beside a charge or a waiver (invalid_request); a time that is not late is not_late", async () => {
    setting("staff_can_edit_return_time", true);
    setting("staff_can_waive_late_charge", true);
    try {
      const b = await returnedFree();
      const was = returnedAt(b.rentalIds[0]);
      const late = minutes(-90);
      const base = { returned_at: late.toISOString(), was_returned_at: was, reason: "Wrong time" };
      for (const extra of [
        // null is not "absent": exactly true or no key (review of PR 110).
        { no_late_charge: null },
        { no_late_charge: false },
        { no_late_charge: "yes" },
        { no_late_charge: 1 },
        { no_late_charge: true, waive_reason: "Regular" },
        {
          no_late_charge: true,
          late_charge: lateCharge(
            [{ index: 0, productId: b.product, endsAt: minutes(-180) }],
            late,
            1500,
          ),
        },
      ]) {
        const sent = await editReturnTime(shop.members.staff.db, shop, b.orderId, b.rentalIds[0], {
          ...base,
          ...extra,
        });
        expect(sent.error?.message, JSON.stringify(extra).slice(0, 60)).toBe("invalid_request");
      }
      // Due back three hours ago, with no grace (charge rules CR2): five
      // minutes before then is in time.
      const onTime = await answer(
        editReturnTime(shop.members.staff.db, shop, b.orderId, b.rentalIds[0], {
          returned_at: minutes(-185).toISOString(),
          was_returned_at: was,
          reason: "Came back in time",
          no_late_charge: true,
        }),
      );
      expect(onTime).toEqual({ ok: false, reason: "not_late" });
      expect(returnedAt(b.rentalIds[0])).toBe(was);
    } finally {
      setting("staff_can_waive_late_charge", false);
    }
  });
});

// ------------------------------------------------------------------ 3

/** A bike out since yesterday for ten days, with a second bike to swap to. */
async function swapScene() {
  const a = await vehicle(shop);
  const b = await vehicle(shop);
  const r = await order(
    shop,
    [{ product: a.id, from: minutes(-24 * 60), to: minutes(10 * 24 * 60), unit: a.units[0] }],
    { charge: 3000 },
  );
  expect((await answer(pickUp(shop.members.staff.db, shop, r.orderId))).ok).toBe(true);
  const ends = sql(`
    update platform.rentals set picked_up_at = starts_at where order_id = '${r.orderId}';
    select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
    from platform.rentals where id = '${r.rentalIds[0]}';`).out;
  return { a, b, r, endsAt: new Date(ends.split("\n").pop()!) };
}

async function move(unit: string, product: string) {
  const moved = await shop.members.owner.db.rpc("move_unit", {
    p_tenant_id: shop.id,
    p_unit_id: unit,
    p_product_id: product,
    p_location_id: shop.locationId,
  });
  expect(moved.error).toBeNull();
  expect(moved.data, JSON.stringify(moved.data)).toMatchObject({ ok: true });
}

/** The unit's audited updates dated `minutes` back, as if they were made then (test only). */
function ageAudit(unit: string, back: number) {
  const done = sql(`
    begin;
    set local session_replication_role = replica;
    update platform.audit_events set at = at - interval '${back} minutes'
    where entity = 'units' and entity_id = '${unit}' and action = 'update';
    commit;`);
  if (done.failed) throw new Error(done.failed);
}

/** A no-charge swap to `unit`, its new period priced as `product`, at `pricedAt`. */
function swapTo(
  s: Awaited<ReturnType<typeof swapScene>>,
  unit: string,
  product: string,
  pricedAt = new Date(),
) {
  const at = new Date(Date.now() - 1000);
  const charge = swapCharge(product, s.a.id, at, s.endsAt, 0, 1500, { option: "no_charge" });
  charge.priced_at = pricedAt.toISOString();
  return swapUnit(shop.members.staff.db, shop, s.r.orderId, s.r.rentalIds[0], {
    unit_id: unit,
    was_unit_id: s.a.units[0],
    at: at.toISOString(),
    charge,
  });
}

describe("3. swap_rental_unit: the new bike's stale view (review of PR 107)", () => {
  it("M3: the new bike's unit moved twice (B to C to D) after the swap was priced as B: try_again, nothing written; priced again as D, taken", async () => {
    const s = await swapScene();
    const mid = await vehicle(shop, 0);
    const last = await vehicle(shop, 0);
    const pricedAt = new Date();
    await move(s.b.units[0], mid.id);
    await move(s.b.units[0], last.id);
    const charges = chargesOf(s.r.orderId).length;
    const stale = await swapTo(s, s.b.units[0], s.b.id, pricedAt);
    expect(stale.error, stale.error?.message).toBeNull();
    expect(stale.data).toEqual({ ok: false, reason: "try_again" });
    expect(rentalReservations(s.r.rentalIds[0])).toBe(`out:${s.a.units[0]}`);
    expect(chargesOf(s.r.orderId)).toHaveLength(charges);
    expect(stockInStep(s.r.orderId)).toBe(true);
    // Priced as C, the product between: stale too (it held C in the window).
    expect((await swapTo(s, s.b.units[0], mid.id, pricedAt)).data).toEqual({
      ok: false,
      reason: "try_again",
    });
    const again = await answer(swapTo(s, s.b.units[0], last.id));
    expect(again, JSON.stringify(again)).toMatchObject({ ok: true });
  });

  it("M4: a product the unit left long before the swap was priced is the caller's mistake: invalid_charge, not try_again on every retry", async () => {
    const s = await swapScene();
    const now = await vehicle(shop, 0);
    await move(s.b.units[0], now.id);
    // The move an hour before the swap was priced.
    ageAudit(s.b.units[0], 60);
    const charges = chargesOf(s.r.orderId).length;
    for (let retry = 0; retry < 2; retry++) {
      const wrong = await swapTo(s, s.b.units[0], s.b.id);
      expect(wrong.error?.message, JSON.stringify(wrong.data)).toBe("invalid_charge");
    }
    expect(chargesOf(s.r.orderId)).toHaveLength(charges);
    // A move inside the window (three minutes back is outside it, one
    // minute back inside: the window opens two minutes before priced_at).
    const back = await vehicle(shop, 0);
    await move(s.b.units[0], back.id);
    ageAudit(s.b.units[0], 3);
    expect((await swapTo(s, s.b.units[0], now.id)).error?.message).toBe("invalid_charge");
    const later = await vehicle(shop, 0);
    await move(s.b.units[0], later.id);
    ageAudit(s.b.units[0], 1);
    // back was left one minute before priced_at: inside the window.
    expect((await swapTo(s, s.b.units[0], back.id)).data).toEqual({
      ok: false,
      reason: "try_again",
    });
  });

  it("1: a price change on a credit line (what a swap takes back) is invalid_charge, even from the owner", async () => {
    const s = await swapScene();
    const at = new Date(Date.now() - 1000);
    const charge = swapCharge(s.b.id, s.a.id, at, s.endsAt, 1500, 1500, { option: "remainder" });
    // A whole change otherwise (with its ratio): only the kind is wrong.
    charge.lines[1].price_changed = true;
    charge.lines[1].price_change_num = 1;
    charge.lines[1].price_change_den = 4;
    const sent = await swapUnit(shop.members.owner.db, shop, s.r.orderId, s.r.rentalIds[0], {
      unit_id: s.b.units[0],
      was_unit_id: s.a.units[0],
      at: at.toISOString(),
      charge,
    });
    expect(sent.error?.message, JSON.stringify(sent.data)).toBe("invalid_charge");
    // Without it the same swap is taken.
    delete charge.lines[1].price_changed;
    delete charge.lines[1].price_change_num;
    delete charge.lines[1].price_change_den;
    expect(
      await answer(
        swapUnit(shop.members.owner.db, shop, s.r.orderId, s.r.rentalIds[0], {
          unit_id: s.b.units[0],
          was_unit_id: s.a.units[0],
          at: at.toISOString(),
          charge,
        }),
      ),
    ).toMatchObject({ ok: true });
  });

  it("s5: an update that changed no product after the move (the unit into maintenance and back) does not hide the move", async () => {
    const s = await swapScene();
    const other = await vehicle(shop, 0);
    const pricedAt = new Date();
    await move(s.b.units[0], other.id);
    for (const status of ["maintenance", "active"]) {
      const done = sql(`update platform.units set status = '${status}' where id = '${s.b.units[0]}';`);
      expect(done.failed).toBe("");
    }
    expect((await swapTo(s, s.b.units[0], s.b.id, pricedAt)).data).toEqual({
      ok: false,
      reason: "try_again",
    });
    // A product the unit was never on, with those updates there: still a mistake.
    const never = await vehicle(shop, 0);
    expect((await swapTo(s, s.b.units[0], never.id, pricedAt)).error?.message).toBe(
      "invalid_charge",
    );
  });
});

// ------------------------------------------------------------------ 4

type Made = { orderId: string; rentalIds: string[]; bikeId: string };

/** One bike per entry of `lineDeposits`, 50,000 a rental; `fee`: a line naming no rental. */
async function bookDeposits(
  lineDeposits: number[],
  fee?: { amount: number; deposit: number },
): Promise<Made> {
  const bike = await vehicle(shop, lineDeposits.length);
  // One reading of the clock: the page counts the rental's days.
  const { start, end } = between(60 * 300, 60 * 324);
  const lines: Record<string, unknown>[] = lineDeposits.map((deposit, rental) => ({
    rental,
    kind: "period",
    product_id: bike.id,
    product_type: "vehicle",
    period_start: start.toISOString(),
    period_end: end.toISOString(),
    amount: 50_000,
    deposit,
  }));
  if (fee) lines.push({ kind: "fee", amount: fee.amount, deposit: fee.deposit });
  const total = 50_000 * lineDeposits.length + (fee?.amount ?? 0);
  const { data, error } = await shop.members.staff.db.rpc("create_order", {
    p_tenant_id: shop.id,
    p_order: {
      channel: "walk_in",
      mode: "staff",
      action: "reserve",
      customer_id: await customer(shop),
      lines: lineDeposits.map((_, i) => ({
        product_id: bike.id,
        location_id: shop.locationId,
        starts_at: start.toISOString(),
        ends_at: end.toISOString(),
        quantity: 1,
        unit_ids: [bike.units[i]],
      })),
      charges: [
        {
          kind: "booking",
          priced_at: new Date().toISOString(),
          total,
          tax_total: 0,
          deposit: lineDeposits.reduce((s, d) => s + d, 0) + (fee?.deposit ?? 0),
          rate_groups: [],
          snapshot: { non_taxable: total },
          lines,
        },
      ],
    } as never,
  });
  if (error) throw new Error(error.message);
  const made = data as unknown as { ok: boolean; order_id: string; lines: { rental_id: string }[] };
  if (!made.ok) throw new Error(JSON.stringify(made));
  return { orderId: made.order_id, rentalIds: made.lines.map((l) => l.rental_id), bikeId: bike.id };
}

async function cancelOne(m: Made, index: number) {
  const [booking] = chargesOf(m.orderId);
  const done = await cancelRental(shop.members.staff.db, shop, m.orderId, m.rentalIds[index], {
    priced_as: "booked",
    replace: [asSeen(booking)],
    charges: [plainCharge("difference", [creditLine(index, m.bikeId, 50_000)])],
  });
  expect(done.error, done.error?.message).toBeNull();
  expect((done.data as { ok: boolean }).ok, JSON.stringify(done.data)).toBe(true);
}

const cashDeposit = async (orderId: string, amount: number) =>
  taken(
    await asStaff(shop.members.staff.db, "record_deposit", shop, {
      order_id: orderId,
      kind: "deposit_in",
      amount,
      method: "cash",
      received_at: minutes(-5).toISOString(),
    }),
  ).payment_id;

const page = async (orderId: string) =>
  orderViewFrom((await orderView(shop.members.staff.db, shop, orderId)) as never, new Date());

describe("4. the order page's deposit, from the database (review of PR 107: probes B, C, D)", () => {
  it("S2, probe B: two bikes at 20,000, 40,000 taken, one cancelled: 20,000 asked, 20,000 to hand back on the remaining entry, never owed", async () => {
    const m = await bookDeposits([20_000, 20_000]);
    await serverPays(shop, m.orderId, 100_000);
    await cashDeposit(m.orderId, 40_000);
    await cancelOne(m, 1);
    const sums = await money(shop, m.orderId);
    expect([sums.deposit_required, sums.deposit_held]).toEqual([20_000, 40_000]);
    const view = await page(m.orderId);
    expect(view.deposits).toHaveLength(1);
    expect(view.deposits[0]).toMatchObject({
      rentalId: m.rentalIds[0],
      amount: 20_000,
      toHandBack: 20_000,
    });
    expect(depositOwed(view.deposits)).toBe(false);
    expect(view.totals.deposit).toBe(20_000);
  });

  it("M1, probe C: a bike's 20,000 and the order's own 5,000, all 25,000 taken: not owed", async () => {
    const m = await bookDeposits([20_000], { amount: 1_000, deposit: 5_000 });
    const before = await page(m.orderId);
    expect(before.deposits.map((d) => d.amount)).toEqual([20_000, 5_000]);
    await cashDeposit(m.orderId, 25_000);
    const view = await page(m.orderId);
    expect(view.deposits).toHaveLength(1);
    expect(view.deposits[0]).toMatchObject({ amount: 25_000, toHandBack: 0 });
    expect(depositStatus(view.deposits[0])).toMatchObject({ key: "charged" });
    expect(depositOwed(view.deposits)).toBe(false);
  });

  it("M2, probe D: an order with no rental, its charge's 5,000 deposit: shown before and after it is taken", async () => {
    const o = await makeOrder(shop);
    await addCharge(shop, o, { total: 1_000, deposit: 5_000 });
    const before = await page(o);
    expect(before.deposits).toHaveLength(1);
    expect(before.deposits[0]).toMatchObject({ rentalId: o, productName: null, amount: 5_000 });
    expect(before.totals.deposit).toBe(5_000);
    await cashDeposit(o, 5_000);
    const after = await page(o);
    expect(after.deposits).toHaveLength(1);
    expect(depositStatus(after.deposits[0])).toMatchObject({ key: "charged" });
    expect(depositOwed(after.deposits)).toBe(false);
    expect((await money(shop, o)).deposit_held).toBe(5_000);
  });
});
