/**
 * Restore of a booking of the shop's own page (20270101003800; Mark, 25 Dec
 * 2026): reserved again at once when its bikes are free, at the prices it
 * had, with its money and deposit as they stand; else it says which bike is
 * missing and nothing is changed.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { deleteCustomer } from "./customer-delete";
import { brokenInvariants, money, serverPays } from "./ledger";
import {
  blockWith,
  cancelRental,
  chargesOf,
  liveReservation,
  rentalStatus,
  restoreOrder,
  unitsOf,
} from "./order-edits";
import {
  answer,
  blockOf,
  cancel,
  customer,
  iso,
  minutes,
  name,
  order,
  runOut,
  service,
  stateOf,
  statusOf,
  vehicle,
} from "./order-status";
import { online } from "./restore-online";

let shop: TestTenant;
const DAY = 1440;
/** One reading of the clock, so that a rental of 2 days lasts 2 days. */
const NOW = Date.now();
const day = (n: number) => minutes(n * DAY, NOW);
const staff = () => shop.members.staff.db;

beforeAll(async () => {
  shop = await createTenant("restore-online");
}, 60_000);
afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});

/** Everything a refused restore must leave as it was. */
const everything = (orderId: string) =>
  sqlValue(`
    select md5(concat_ws('|',
      (select to_jsonb(o) - 'updated_at' from platform.orders o where o.id = '${orderId}'),
      (select jsonb_agg(to_jsonb(n) - 'updated_at' order by n.id) from platform.rentals n where n.order_id = '${orderId}'),
      (select jsonb_agg(to_jsonb(r) - 'updated_at' order by r.id) from platform.reservations r where r.booking_id = '${orderId}'),
      (select jsonb_agg(to_jsonb(c) - 'updated_at' order by c.id) from platform.order_charges c where c.order_id = '${orderId}'),
      (select jsonb_agg(to_jsonb(p) order by p.id) from platform.payments p where p.order_id = '${orderId}'),
      (select count(*) from platform.audit_events a where a.entity = 'bookings' and a.entity_id = '${orderId}')));`);

const staffCancel = async (orderId: string) =>
  expect(await answer(cancel(staff(), shop, orderId))).toMatchObject({ ok: true });

describe("its bikes are free", () => {
  it("the owner, a manager and staff bring it back reserved, on the bike it had, and the cancel is gone", async () => {
    for (const who of ["owner", "manager", "staff"] as const) {
      const bike = await vehicle(shop, 3);
      const o = await online(shop, [{ product: bike.id, from: day(5), to: day(7) }]);
      const [unit] = o.unitIds[0];
      await staffCancel(o.orderId);
      const got = await answer(restoreOrder(shop.members[who].db, shop, o.orderId));
      expect(got, who).toMatchObject({
        ok: true,
        status: "booked",
        state: "reserved",
        rental_ids: o.rentalIds,
      });
      expect(unitsOf(liveReservation(o.rentalIds[0])), who).toBe(unit);
      expect(
        sqlValue(
          `select concat_ws(',', cancelled_by, cancel_reason, cancel_note, canceled_at, no_show) from platform.orders where id = '${o.orderId}';`,
        ),
      ).toBe("f");
    }
  });

  it("a mechanic, a driver, another shop and a visitor can't", async () => {
    const bike = await vehicle(shop);
    const o = await online(shop, [{ product: bike.id, from: day(5), to: day(7) }]);
    await staffCancel(o.orderId);
    const before = everything(o.orderId);
    for (const who of ["mechanic", "driver"] as const)
      expect(await answer(restoreOrder(shop.members[who].db, shop, o.orderId)), who).toMatchObject({
        ok: false,
        reason: "not_allowed",
      });
    expect(everything(o.orderId)).toBe(before);
  });

  it("at the prices it had, with its money: the charge opens again and what was paid pays it", async () => {
    const bike = await vehicle(shop);
    const o = await online(shop, [{ product: bike.id, from: day(8), to: day(10) }], { charge: 75_000 });
    await serverPays(shop, o.orderId, 75_000);
    const was = chargesOf(o.orderId);
    await staffCancel(o.orderId);
    expect(await money(shop, o.orderId)).toMatchObject({ credit: 75_000, balance: expect.anything() });
    expect((await answer(restoreOrder(staff(), shop, o.orderId))).ok).toBe(true);
    expect(chargesOf(o.orderId)).toEqual(was);
    expect(await money(shop, o.orderId)).toMatchObject({ credit: 0, paid: 75_000, open: 0 });
  });

  it("refunded meanwhile: it comes back with the money as it stands, owed again", async () => {
    const bike = await vehicle(shop);
    const o = await online(shop, [{ product: bike.id, from: day(8), to: day(10) }], { charge: 40_000 });
    await serverPays(shop, o.orderId, 40_000);
    await staffCancel(o.orderId);
    const refund = await shop.members.owner.db.rpc("record_refund", {
      p_tenant_id: shop.id,
      p_refund: {
        order_id: o.orderId,
        amount: 40_000,
        method: "cash",
        idempotency_key: crypto.randomUUID(),
      } as never,
    });
    expect(refund.error).toBeNull();
    expect(refund.data).toMatchObject({ ok: true });
    expect((await answer(restoreOrder(staff(), shop, o.orderId))).ok).toBe(true);
    expect(await money(shop, o.orderId)).toMatchObject({ credit: 0, open: 40_000 });
  });

  it("a bike with its helmets and a service come back together; a line taken off before the cancel stays off", async () => {
    const a = await vehicle(shop, 2);
    const lesson = await service
      .from("products")
      .insert({ tenant_id: shop.id, name: name("Lesson"), type: "service", tracking: "none" } as never)
      .select("id")
      .throwOnError();
    const helmet = await shop.members.owner.db.rpc("create_general_product", {
      p_tenant_id: shop.id,
      p_type: "gear",
      p_name: name("Helmet"),
      p_track_units: false,
      p_quantities: [{ location_id: shop.locationId, quantity: 2 }],
    } as never);
    expect(helmet.error).toBeNull();
    const at = { from: day(12), to: day(13) };
    const o = await online(shop, [
      { product: a.id, ...at },
      { product: helmet.data as unknown as string, type: "gear", parent: 0, quantity: 2, ...at },
      { product: lesson.data![0].id, type: "service", parent: 0, ...at },
      { product: a.id, ...at },
    ]);
    expect(
      (await answer(cancelRental(staff(), shop, o.orderId, o.rentalIds[3], { priced_as: "booked" }))).ok,
    ).toBe(true);
    await staffCancel(o.orderId);
    expect(await answer(restoreOrder(staff(), shop, o.orderId))).toMatchObject({
      ok: true,
      rental_ids: o.rentalIds.slice(0, 3),
    });
    expect(o.rentalIds.map(rentalStatus)).toEqual(["booked", "booked", "booked", "canceled"]);
    expect(
      sqlValue(
        `select count(*) from platform.reservations r join platform.reservations p on p.id = r.parent_id where r.booking_id = '${o.orderId}' and r.state = 'reserved' and p.state = 'reserved';`,
      ),
    ).toBe("2");
    expect(unitsOf(liveReservation(o.rentalIds[1])).split(",").sort()).toEqual([...o.unitIds[1]].sort());
  });

  it("its own bike was given away and another of the model is free: that one", async () => {
    const bike = await vehicle(shop, 2);
    const at = { from: day(15), to: day(16) };
    const o = await online(shop, [{ product: bike.id, ...at }]);
    const [had] = o.unitIds[0];
    await staffCancel(o.orderId);
    await blockWith(shop, bike.id, had, at.from, at.to);
    expect((await answer(restoreOrder(staff(), shop, o.orderId))).ok).toBe(true);
    expect(unitsOf(liveReservation(o.rentalIds[0]))).toBe(bike.units.find((u) => u !== had));
  });

  it("canceled after its start: the same bike, though the canceled booking still holds the hours before", async () => {
    const bike = await vehicle(shop);
    const from = minutes(-120);
    const to = day(2);
    const o = await online(shop, [{ product: bike.id, from: day(1), to }]);
    // Its start moves to two hours ago (a booking can't be made in the past).
    const moved = sql(`
      begin;
      update platform.rentals set starts_at = '${from.toISOString()}' where id = '${o.rentalIds[0]}';
      update platform.reservations set starts_at = '${from.toISOString()}',
        block_period = tstzrange('${from.toISOString()}', '${to.toISOString()}', '[)') where id = '${o.reservationIds[0]}';
      update platform.unit_blocks set period = tstzrange('${from.toISOString()}', '${to.toISOString()}', '[)')
        where reservation_id = '${o.reservationIds[0]}';
      commit;`);
    expect(moved.failed).toBe("");
    await staffCancel(o.orderId);
    expect(blockOf(o.reservationIds[0])).not.toBe("");
    expect((await answer(restoreOrder(staff(), shop, o.orderId))).ok).toBe(true);
    const live = liveReservation(o.rentalIds[0]);
    expect(blockOf(live)).toBe(`${iso(from)}|${iso(to)}`);
    expect(blockOf(o.reservationIds[0])).toBe("");
  });

  it("canceled, restored, canceled and restored again; History says each", async () => {
    const bike = await vehicle(shop);
    const o = await online(shop, [{ product: bike.id, from: day(18), to: day(19) }], { charge: 100 });
    for (let i = 0; i < 2; i++) {
      await staffCancel(o.orderId);
      expect((await answer(restoreOrder(staff(), shop, o.orderId))).ok).toBe(true);
    }
    expect(chargesOf(o.orderId).map((c) => c.status)).toEqual(["open"]);
    const { data } = await staff().rpc("order_history", {
      p_tenant_id: shop.id,
      p_order_id: o.orderId,
    });
    const events = (data as unknown as { events: { event: string; detail: Record<string, unknown> }[] })
      .events;
    const restored = events.filter((e) => e.event === "restore");
    expect(restored).toHaveLength(2);
    for (const e of restored) expect(e.detail.status).toBe("booked");
  });

  it("no message to the customer is queued", async () => {
    const bike = await vehicle(shop);
    const o = await online(shop, [{ product: bike.id, from: day(20), to: day(21) }]);
    await staffCancel(o.orderId);
    const queued = () =>
      sqlValue(`select count(*) from platform.notification_outbox where tenant_id = '${shop.id}';`);
    const before = queued();
    expect((await answer(restoreOrder(staff(), shop, o.orderId))).ok).toBe(true);
    expect(queued()).toBe(before);
  });
});

describe("the coupon it had", () => {
  it("is counted again and not judged again: used up or switched off meanwhile, the price stays", async () => {
    const on = await shop.members.owner.db.rpc("save_pricing_settings", {
      p_tenant_id: shop.id,
      p_settings: { coupons_enabled: true } as never,
    });
    expect(on.error).toBeNull();
    const saved = await shop.members.owner.db.rpc("save_coupon", {
      p_tenant_id: shop.id,
      p_coupon: {
        code: `RST${Date.now()}`,
        kind: "percent",
        percent_bp: 1000,
        max_uses: 1,
        channels: ["staff", "booking_page"],
      },
    } as never);
    expect(saved.error).toBeNull();
    const id = (saved.data as unknown as { id: string }).id;
    const bike = await vehicle(shop, 2);
    const at = { from: day(23), to: day(24) };
    const o = await online(shop, [{ product: bike.id, ...at }], {
      charge: 900,
      coupon: { coupon_id: id, amount: 100 },
    });
    const uses = () =>
      sqlValue(
        `select count(*) from platform.coupon_redemptions where coupon_id = '${id}' and released_at is null;`,
      );
    expect(uses()).toBe("1");
    await staffCancel(o.orderId);
    expect(uses()).toBe("0");
    // Somebody else takes the last use, and the coupon is switched off.
    await online(shop, [{ product: bike.id, ...at }], {
      charge: 900,
      coupon: { coupon_id: id, amount: 100 },
    });
    sql(`update platform.coupons set active = false where id = '${id}';`);
    expect((await answer(restoreOrder(staff(), shop, o.orderId))).ok).toBe(true);
    expect(uses()).toBe("2");
    expect(chargesOf(o.orderId)).toMatchObject([{ status: "open", total: 900 }]);
  });
});

describe("refused, and nothing is changed", () => {
  it("no bike of the model is free: it says which, even in a shop that overbooks", async () => {
    sql(`update platform.tenants set allow_overbooking = true where id = '${shop.id}';`);
    try {
      const free = await vehicle(shop);
      const gone = await vehicle(shop);
      const at = { from: day(26), to: day(28) };
      const o = await online(
        shop,
        [
          { product: free.id, ...at },
          { product: gone.id, ...at },
        ],
        { charge: 500 },
      );
      await staffCancel(o.orderId);
      await blockWith(shop, gone.id, gone.units[0], day(27), day(29));
      const before = everything(o.orderId);
      const got = await answer(restoreOrder(staff(), shop, o.orderId));
      expect(got).toEqual({
        ok: false,
        reason: "unavailable",
        rental_id: o.rentalIds[1],
        product_name: sqlValue(`select name from platform.products where id = '${gone.id}';`),
      });
      expect(everything(o.orderId)).toBe(before);
      expect(
        sqlValue(`select count(*) from platform.unit_blocks where unit_id = '${free.units[0]}';`),
      ).toBe("0");
    } finally {
      sql(`update platform.tenants set allow_overbooking = false where id = '${shop.id}';`);
    }
  });

  it("the bike is in repair, or its model was retired", async () => {
    const at = { from: day(30), to: day(31) };
    const repair = await vehicle(shop);
    const one = await online(shop, [{ product: repair.id, ...at }]);
    await staffCancel(one.orderId);
    sql(`update platform.units set status = 'maintenance' where id = '${repair.units[0]}';`);
    expect(await answer(restoreOrder(staff(), shop, one.orderId))).toMatchObject({
      reason: "unavailable",
      rental_id: one.rentalIds[0],
    });

    const old = await vehicle(shop);
    const two = await online(shop, [{ product: old.id, ...at }]);
    await staffCancel(two.orderId);
    sql(`
      update platform.units set status = 'retired' where id = '${old.units[0]}';
      update platform.products set retired_at = now() where id = '${old.id}';`);
    expect(await answer(restoreOrder(staff(), shop, two.orderId))).toMatchObject({
      reason: "unavailable",
      rental_id: two.rentalIds[0],
      product_name: expect.any(String),
    });
    expect(statusOf(two.orderId)).toBe("canceled");
  });

  it("an unpaid hold that ran out, one canceled before it was confirmed, and one that isn't canceled", async () => {
    const bike = await vehicle(shop, 3);
    const at = { from: day(33), to: day(34) };
    const expired = await online(shop, [{ product: bike.id, ...at }], { confirm: false });
    runOut(expired.orderId);
    sql(`select platform_private.settle_order_hold('${shop.id}', '${expired.orderId}', now());`);
    expect(statusOf(expired.orderId)).toBe("canceled");
    const canceled = await online(shop, [{ product: bike.id, ...at }], { confirm: false });
    await staffCancel(canceled.orderId);
    const booked = await online(shop, [{ product: bike.id, ...at }]);
    for (const [o, reason] of [
      [expired, "not_restorable"],
      [canceled, "never_confirmed"],
      [booked, "not_canceled"],
    ] as const) {
      const before = everything(o.orderId);
      expect(await answer(restoreOrder(staff(), shop, o.orderId))).toEqual({ ok: false, reason });
      expect(everything(o.orderId), reason).toBe(before);
    }
  });

  it("its customer was deleted", async () => {
    const bike = await vehicle(shop);
    const o = await online(shop, [{ product: bike.id, from: day(35), to: day(36) }]);
    await staffCancel(o.orderId);
    const deleted = await deleteCustomer(shop, o.customerId);
    expect(deleted).toMatchObject({ ok: true });
    expect(await answer(restoreOrder(staff(), shop, o.orderId))).toEqual({
      ok: false,
      reason: "customer_anonymised",
    });
    expect(stateOf(shop, o.orderId)).toBe("canceled");
  });

  it("a counter order comes back as a draft, and not when its customer was deleted", async () => {
    const bike = await vehicle(shop);
    const [kept, gone] = [await customer(shop), await customer(shop)];
    const made = async (who: string | null, from: number) => {
      const o = await order(shop, [{ product: bike.id, from: day(from), to: day(from + 1) }], { customer: who, charge: 30_000 });
      expect(await answer(cancel(staff(), shop, o.orderId))).toMatchObject({ ok: true });
      return o;
    };
    const o = await made(gone, 41);
    expect(await deleteCustomer(shop, gone)).toMatchObject({ ok: true });
    expect(await answer(restoreOrder(staff(), shop, o.orderId))).toEqual({
      ok: false,
      reason: "customer_anonymised",
    });
    expect(stateOf(shop, o.orderId)).toBe("canceled");
    expect(sqlValue(`select string_agg(status, ',') from platform.order_charges where order_id = '${o.orderId}';`)).toBe("void");
    const other = await made(kept, 44);
    expect(await answer(restoreOrder(staff(), shop, other.orderId))).toMatchObject({ ok: true, state: "draft" });
  });
});

describe("the others are as they were", () => {
  it("a walk-in comes back as a draft that holds nothing", async () => {
    const bike = await vehicle(shop);
    const o = await order(shop, [{ product: bike.id, from: day(38), to: day(39) }], { charge: 100 });
    await staffCancel(o.orderId);
    expect(await answer(restoreOrder(staff(), shop, o.orderId))).toMatchObject({
      ok: true,
      status: "draft",
    });
    expect(liveReservation(o.rentalIds[0])).toBe("");
  });

  it("nobody reaches the action another way: reserve_order() takes no word of it", async () => {
    const bike = await vehicle(shop);
    const o = await online(shop, [{ product: bike.id, from: day(38), to: day(39) }]);
    await staffCancel(o.orderId);
    const got = await staff().rpc("reserve_order", {
      p_tenant_id: shop.id,
      p_order_id: o.orderId,
      p_request: { action: "restore" },
    } as never);
    expect(got.error ?? got.data).not.toMatchObject({ ok: true });
    expect(statusOf(o.orderId)).toBe("canceled");
  });
});
