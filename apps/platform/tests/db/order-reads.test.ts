/**
 * Phase 3, stage 7: the reads (migration 20261204000100; docs/phase-3-plan.md
 * §2.6, §3.9, §6.4 "The deposit on an order", §8 row 7, §9.1, §14). One shop
 * per describe block; who may read what is in order-reads-access.test.ts,
 * the response times in order-reads-speed.test.ts.
 *
 *   bookings_at_risk   repair, lost (also lost while out, future blocks kept),
 *                      overdue, clipped turnaround, an extra left elsewhere;
 *                      none once the booking is out
 *   order_deposits     held, released, expired, charged, refunded, kept (and
 *                      kept in part), with dates; never in the balance
 *   order_list         every filter, search by number, code, customer,
 *                      phone and plate, paging and sorting; its derived
 *                      state and balance equal order_state() and
 *                      order_balance() on every order
 *   today_board        the tabs and counts; writes nothing
 *   order_history      plain events, no contact field, for staff
 *   product_orders     a product's other orders over dates (hover card)
 *   order_view         everything the page shows, mapped onto OrderView
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { orderViewFrom } from "@/lib/order-view-read";
import { depositStatus } from "@/lib/order-view";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import { asStaff, money, serverPays, taken } from "./ledger";
import {
  asBookedBefore,
  answer,
  between,
  archiveOrder,
  cancel,
  customer,
  minutes,
  order,
  // Also hands over a booking whose time is over, for the late returns here.
  pickUpEnded as pickUp,
  returnRental,
  service,
  vehicle,
} from "./order-status";
import {
  charge,
  editReturnTime,
  longRental,
  periodOf,
  swapCharge,
  swapUnit,
} from "./rental-changes";
import { chargesOf } from "./order-edits";
import {
  atRisk,
  bookWithDeposit,
  keysIn,
  listed,
  orderDeposits,
  orderHistory,
  orderList,
  orderView,
  productOrders,
  reasonsOf,
  serverDeposit,
  setUnitStatus,
  timeline,
  todayBoard,
  todaysView,
} from "./order-reads";
import { asServer } from "./sales";
import { dueOf } from "../due-of";

const staff = (t: TestTenant) => t.members.staff.db;
const owner = (t: TestTenant) => t.members.owner.db;

// ------------------------------------------------------------------ at risk

describe("bookings_at_risk: each reason (§2.6)", () => {
  let shop: TestTenant;
  beforeAll(async () => {
    shop = await createTenant("reads-risk");
  });
  afterAll(async () => {
    await deleteTenant(shop);
  });

  it("a unit in repair keeps its booking, flagged repair; back to active, no longer", async () => {
    const bike = await vehicle(shop, 1);
    const b = await order(shop, [
      {
        product: bike.id,
        from: minutes(60 * 24),
        to: minutes(60 * 48),
        unit: bike.units[0],
      },
    ]);
    expect(await reasonsOf(shop, b.orderId)).toEqual([]);
    setUnitStatus(bike.units[0], "maintenance");
    expect(await reasonsOf(shop, b.orderId)).toEqual(["repair"]);
    const item = (await atRisk(staff(shop), shop, b.orderId)).items[0];
    expect(item.reservation_id).toBe(b.reservationIds[0]);
    expect(item.units.map((u) => u.unit_id)).toEqual([bike.units[0]]);
    expect(item.reasons[0].unit_id).toBe(bike.units[0]);
    setUnitStatus(bike.units[0], "active");
    expect(await reasonsOf(shop, b.orderId)).toEqual([]);
  });

  it("a unit marked lost keeps its future blocks and shows them at risk", async () => {
    const bike = await vehicle(shop, 1);
    const b = await order(shop, [
      {
        product: bike.id,
        from: minutes(60 * 24),
        to: minutes(60 * 30),
        unit: bike.units[0],
      },
    ]);
    setUnitStatus(bike.units[0], "lost");
    expect(
      sql(
        `select count(*) from platform.unit_blocks where reservation_id = '${b.reservationIds[0]}';`,
      ).out,
    ).toBe("1");
    expect(await reasonsOf(shop, b.orderId)).toEqual(["lost"]);
  });

  it("lost while out: the out rental stays open and is not 'at risk'; the next booking on it is", async () => {
    const bike = await vehicle(shop, 1);
    const out = await order(shop, [
      {
        product: bike.id,
        from: minutes(-60),
        to: minutes(120),
        unit: bike.units[0],
      },
    ]);
    await answer(pickUp(staff(shop), shop, out.orderId));
    const next = await order(shop, [
      {
        product: bike.id,
        from: minutes(60 * 24),
        to: minutes(60 * 26),
        unit: bike.units[0],
      },
    ]);
    setUnitStatus(bike.units[0], "lost");
    expect(
      sql(
        `select state from platform.reservations where id = '${out.reservationIds[0]}';`,
      ).out,
    ).toBe("out");
    expect(await reasonsOf(shop, out.orderId)).toEqual([]);
    expect(await reasonsOf(shop, next.orderId)).toEqual(["lost"]);
    // The order page says the unit is lost on the out rental.
    const view = await orderView(staff(shop), shop, out.orderId);
    const rental = (view.rentals as { units: { status: string }[] }[])[0];
    expect(rental.units[0].status).toBe("lost");
  });

  it("overdue: the unit is still out on a rental whose end has passed", async () => {
    const bike = await vehicle(shop, 1, { after: 60 });
    const late = await order(shop, [
      {
        product: bike.id,
        from: minutes(-240),
        to: minutes(-120),
        unit: bike.units[0],
      },
    ]);
    asBookedBefore(late.orderId, { after: 60 });
    const next = await order(shop, [
      {
        product: bike.id,
        from: minutes(30),
        to: minutes(300),
        unit: bike.units[0],
      },
    ]);
    await answer(pickUp(staff(shop), shop, late.orderId));
    const item = (await atRisk(staff(shop), shop, next.orderId)).items;
    expect(item.flatMap((i) => i.reasons.map((r) => r.reason))).toEqual([
      "overdue",
    ]);
    expect(item[0].reasons[0].other_order_id).toBe(late.orderId);
    expect(Date.parse(item[0].reasons[0].since!)).toBeLessThan(Date.now());
    // The late rental is overdue, not at risk itself.
    expect(await reasonsOf(shop, late.orderId)).toEqual([]);
  });

  it("the at-risk read shows a clipped turnaround after a late return; not once the next booking is out", async () => {
    const bike = await vehicle(shop, 1, { after: 60 });
    const late = await order(shop, [
      {
        product: bike.id,
        from: minutes(-240),
        to: minutes(-120),
        unit: bike.units[0],
      },
    ]);
    asBookedBefore(late.orderId, { after: 60 });
    // The next booking's block starts 30 minutes from now: a return now,
    // plus the 60-minute buffer, is clipped there by 30 minutes.
    const next = await order(shop, [
      {
        product: bike.id,
        from: minutes(30),
        to: minutes(300),
        unit: bike.units[0],
      },
    ]);
    await answer(pickUp(staff(shop), shop, late.orderId));
    expect(await reasonsOf(shop, next.orderId)).toEqual(["overdue"]);
    const back = await answer(
      returnRental(staff(shop), shop, late.orderId, late.rentalIds[0], {
        waive_reason: "Our fault",
      }),
    );
    expect(back.clipped_unit_ids).toEqual([bike.units[0]]);
    const items = (await atRisk(staff(shop), shop, next.orderId)).items;
    expect(items.flatMap((i) => i.reasons.map((r) => r.reason))).toEqual([
      "turnaround_short",
    ]);
    const reason = items[0].reasons[0];
    expect(reason.other_order_id).toBe(late.orderId);
    expect(reason.short_by_minutes).toBeGreaterThanOrEqual(29);
    expect(reason.short_by_minutes).toBeLessThanOrEqual(31);
    // On the board and the list too.
    expect(await listed(shop, { at_risk: true })).toContain(next.orderId);
  });

  it("a return on time, buffer whole, is no clip; a booking that leaves room is not at risk", async () => {
    const bike = await vehicle(shop, 1, { after: 30 });
    const first = await order(shop, [
      {
        product: bike.id,
        from: minutes(-120),
        to: minutes(60),
        unit: bike.units[0],
      },
    ]);
    asBookedBefore(first.orderId, { after: 30 });
    await answer(pickUp(staff(shop), shop, first.orderId));
    // Back to back: the next block starts where the first's buffer ends.
    const next = await order(shop, [
      {
        product: bike.id,
        from: minutes(90),
        to: minutes(300),
        unit: bike.units[0],
      },
    ]);
    await answer(
      returnRental(staff(shop), shop, first.orderId, first.rentalIds[0]),
    );
    expect(await reasonsOf(shop, next.orderId)).toEqual([]);
  });

  it("an extra whose vehicle's booking is now at another place: extra_elsewhere", async () => {
    const other = sql(
      `insert into platform.locations (tenant_id, name, timezone) values ('${shop.id}', 'Second place', 'Asia/Ho_Chi_Minh') returning id;`,
    ).out.split("\n")[0];
    const bike = await vehicle(shop, 1);
    const helmet = await gear(shop, 2);
    const b = await order(shop, [
      {
        product: bike.id,
        from: minutes(60 * 24),
        to: minutes(60 * 30),
        unit: bike.units[0],
      },
      {
        product: helmet,
        from: minutes(60 * 24),
        to: minutes(60 * 30),
        parent: 0,
      },
    ]);
    expect(await reasonsOf(shop, b.orderId)).toEqual([]);
    // Set by hand: the vehicle's reservation now names the other place
    // (as move_unit() would leave it once the bike moved there).
    sql(
      `update platform.reservations set location_id = '${other}' where id = '${b.reservationIds[0]}';`,
    );
    expect(await reasonsOf(shop, b.orderId)).toEqual(["extra_elsewhere"]);
  });

  it("a canceled order is never at risk", async () => {
    const bike = await vehicle(shop, 1);
    const b = await order(shop, [
      {
        product: bike.id,
        from: minutes(60 * 24),
        to: minutes(60 * 30),
        unit: bike.units[0],
      },
    ]);
    setUnitStatus(bike.units[0], "maintenance");
    expect(await reasonsOf(shop, b.orderId)).toEqual(["repair"]);
    await answer(
      cancel(staff(shop), shop, b.orderId, "customer", "customer_request"),
    );
    expect(await reasonsOf(shop, b.orderId)).toEqual([]);
    setUnitStatus(bike.units[0], "active");
  });
});

async function gear(shop: TestTenant, count: number): Promise<string> {
  const product = await service
    .from("products")
    .insert({
      tenant_id: shop.id,
      name: `Helmet ${Math.random()}`,
      type: "gear",
      tracking: "unit",
    } as never)
    .select("id")
    .throwOnError();
  const id = (product.data as { id: string }[])[0].id;
  await service
    .from("units")
    .insert(
      Array.from({ length: count }, (_, i) => ({
        tenant_id: shop.id,
        product_id: id,
        product_type: "gear",
        location_id: shop.locationId,
        label: `H${i}-${Math.random().toString(36).slice(2, 6)}`,
      })) as never,
    )
    .throwOnError();
  return id;
}

// ------------------------------------------------------------------ deposits

describe("order_deposits: the deposit's own status (decision 37)", () => {
  let shop: TestTenant;
  beforeAll(async () => {
    shop = await createTenant("reads-deposit");
  });
  afterAll(async () => {
    await deleteTenant(shop);
  });

  const scene = async () => {
    const bike = await vehicle(shop, 1);
    // One reading of the clock: the page counts the rental's days.
    const { start, end } = between(60 * 24, 60 * 72);
    return bookWithDeposit(
      shop,
      bike.id,
      start,
      end,
      90_000,
      50_000,
    );
  };
  const deposits = async (orderId: string) => {
    const d = await orderDeposits(staff(shop), shop, orderId);
    expect(d.ok, JSON.stringify(d)).toBe(true);
    return d;
  };
  const events = (d: Awaited<ReturnType<typeof deposits>>) =>
    d.taken.flatMap((t) => t.events.map((e) => `${e.type} ${e.amount}`));

  it("required once per rental, before anything is taken", async () => {
    const s = await scene();
    const d = await deposits(s.orderId);
    expect(d.required).toEqual([{ rental_id: s.rentalId, amount: 50_000 }]);
    expect(d.required_total).toBe(50_000);
    expect(d.order_required).toBe(0);
    expect(d.taken).toEqual([]);
  });

  it("held, then released; and held, then expired (a release the system recorded)", async () => {
    const a = await scene();
    const hold = await serverDeposit(shop, a.orderId, "deposit_hold", 50_000);
    expect(events(await deposits(a.orderId))).toEqual(["held 50000"]);
    await serverDeposit(shop, a.orderId, "deposit_release", 50_000, {
      deposit_source_id: hold,
    });
    const released = await deposits(a.orderId);
    expect(events(released)).toEqual(["held 50000", "released 50000"]);
    expect(released.taken[0].mode).toBe("hold");
    expect(released.taken[0].left).toBe(0);
    expect(released.holds_open).toBe(0);

    const b = await scene();
    const hold2 = await serverDeposit(shop, b.orderId, "deposit_hold", 50_000);
    await serverDeposit(shop, b.orderId, "deposit_release", 50_000, {
      deposit_source_id: hold2,
      source: "system",
      provider: null,
      provider_ref: null,
    });
    expect(events(await deposits(b.orderId))).toEqual([
      "held 50000",
      "expired 50000",
    ]);
  });

  it("charged, then refunded; charged, then kept; charged, then kept in part", async () => {
    const a = await scene();
    const cash = taken(
      await asStaff(staff(shop), "record_deposit", shop, {
        order_id: a.orderId,
        kind: "deposit_in",
        amount: 50_000,
        method: "cash",
      }),
    ).payment_id;
    const charged = await deposits(a.orderId);
    expect(events(charged)).toEqual(["charged 50000"]);
    expect(charged.held).toBe(50_000);
    taken(
      await asStaff(staff(shop), "record_deposit", shop, {
        order_id: a.orderId,
        kind: "deposit_out",
        amount: 50_000,
        method: "cash",
        deposit_source_id: cash,
      }),
    );
    const refunded = await deposits(a.orderId);
    expect(events(refunded)).toEqual(["charged 50000", "refunded 50000"]);
    expect(refunded.held).toBe(0);

    const b = await scene();
    const cash2 = taken(
      await asStaff(staff(shop), "record_deposit", shop, {
        order_id: b.orderId,
        kind: "deposit_in",
        amount: 50_000,
        method: "cash",
      }),
    ).payment_id;
    // Kept: 20,000 of it pays the open rental charge; 30,000 goes back.
    taken(
      await asStaff(staff(shop), "record_deposit", shop, {
        order_id: b.orderId,
        kind: "deposit_capture",
        amount: 20_000,
        deposit_source_id: cash2,
      }),
    );
    taken(
      await asStaff(staff(shop), "record_deposit", shop, {
        order_id: b.orderId,
        kind: "deposit_out",
        amount: 30_000,
        method: "cash",
        deposit_source_id: cash2,
      }),
    );
    const part = await deposits(b.orderId);
    expect(events(part)).toEqual([
      "charged 50000",
      "kept 20000",
      "refunded 30000",
    ]);
    // The page's rule reads it as kept in part.
    const status = depositStatus({
      rentalId: b.rentalId,
      productName: "x",
      plate: null,
      rentalStage: "reserved",
      amount: 50_000,
      mode: "charge",
      events: part.taken[0].events.map((e) => ({
        type: e.type as never,
        at: e.at,
        amount: e.amount,
      })),
      topUp: null,
      longRental: false,
      toHandBack: 0,
    });
    expect(status).toMatchObject({
      key: "keptPart",
      kept: 20_000,
      refunded: 30_000,
      owed: false,
    });
    // Each event carries its date.
    for (const e of part.taken[0].events)
      expect(Number.isNaN(Date.parse(e.at))).toBe(false);
  });

  it("never in the balance or the amount owed: a deposit taken leaves balance, open, list and badge as they were", async () => {
    const s = await scene();
    const before = await money(shop, s.orderId);
    const listBefore = (
      await orderList(staff(shop), shop, { q: `#${numberOf(s.orderId)}` })
    ).rows[0];
    taken(
      await asStaff(staff(shop), "record_deposit", shop, {
        order_id: s.orderId,
        kind: "deposit_in",
        amount: 50_000,
        method: "cash",
        // Times sent, not taken from either clock: the page orders the
        // events by them, and this PC's clock and the database's differ.
        received_at: minutes(-20).toISOString(),
      }),
    );
    await serverDeposit(shop, s.orderId, "deposit_hold", 10_000, {
      received_at: minutes(-10).toISOString(),
    });
    const after = await money(shop, s.orderId);
    expect(after.balance).toBe(before.balance);
    expect(after.open).toBe(before.open);
    expect(after.balance).toBe(90_000);
    const listAfter = (
      await orderList(staff(shop), shop, { q: `#${numberOf(s.orderId)}` })
    ).rows[0];
    expect(listAfter.balance).toBe(listBefore.balance);
    expect(listAfter.payment_status).toBe("unpaid");
    const view = await orderView(staff(shop), shop, s.orderId);
    expect((view.money as { balance: number }).balance).toBe(90_000);
    // And the mapped page: due now plus due later is the balance, the
    // deposit is apart from both.
    const page = orderViewFrom(view as never, new Date());
    expect(dueOf(page).dueNow + dueOf(page).dueLater).toBe(90_000);
    expect(page.totals.total).toBe(90_000);
    expect(page.totals.deposit).toBe(50_000);
    expect(page.deposits[0].events.map((e) => e.type)).toEqual([
      "charged",
      "held",
    ]);
  });

  it("a three-month rental asks for its deposit once", async () => {
    const bike = await vehicle(shop, 1);
    const s = await bookWithDeposit(
      shop,
      bike.id,
      minutes(60 * 24),
      minutes(60 * 24 * 91),
      300_000,
      40_000,
    );
    // Two later month charges, written by hand as period charges carry no deposit.
    for (const n of [1, 2]) {
      const done = sql(`
        insert into platform.order_charges (tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, deposit, snapshot)
        values ('${shop.id}', '${s.orderId}', 'period', '${shop.currency}', now(), now() + interval '${30 * n} days', 100000, 0, 0, '{}');`);
      expect(done.failed).toBe("");
    }
    const d = await deposits(s.orderId);
    expect(d.required_total).toBe(40_000);
    expect(d.required).toEqual([{ rental_id: s.rentalId, amount: 40_000 }]);
  });
});

const numberOf = (orderId: string) =>
  Number(
    sql(`select number from platform.orders where id = '${orderId}';`).out,
  );

// ------------------------------------------------------------------ order list

describe("order_list: filters, search, paging, per role", () => {
  // The listed customer's phone, as stored (issue 282: the whole number is
  // what the row must not carry; its last four digits can turn up inside a
  // timestamp's microseconds).
  const PHONE = "+66 81 234 5678";
  let shop: TestTenant;
  const ids: Record<string, string> = {};
  let plate = "";
  beforeAll(async () => {
    shop = await createTenant("reads-list");
    const bikes = await vehicle(shop, 6);
    plate = sql(
      `select plate from platform.units where id = '${bikes.units[0]}';`,
    ).out;
    const at = (h: number) => minutes(h * 60);
    // reserved, unpaid; a customer with a phone
    const phoned = await customer(shop);
    sql(
      `update platform.customers set full_name = 'Somchai Listtest', phone = '${PHONE}' where id = '${phoned}';`,
    );
    ids.reserved = (
      await order(
        shop,
        [{ product: bikes.id, from: at(48), to: at(72), unit: bikes.units[0] }],
        {
          charge: 10_000,
          customer: phoned,
        },
      )
    ).orderId;
    // picked up, paid
    ids.out = (
      await order(
        shop,
        [{ product: bikes.id, from: at(-2), to: at(30), unit: bikes.units[1] }],
        {
          charge: 20_000,
        },
      )
    ).orderId;
    await answer(pickUp(staff(shop), shop, ids.out));
    await serverPays(shop, ids.out, 20_000);
    // overdue (out, end passed), partly paid
    ids.overdue = (
      await order(
        shop,
        [{ product: bikes.id, from: at(-6), to: at(-3), unit: bikes.units[2] }],
        {
          charge: 30_000,
        },
      )
    ).orderId;
    await answer(pickUp(staff(shop), shop, ids.overdue));
    await serverPays(shop, ids.overdue, 10_000);
    // at risk: the unit goes into repair
    ids.risk = (
      await order(
        shop,
        [
          {
            product: bikes.id,
            from: at(96),
            to: at(120),
            unit: bikes.units[3],
          },
        ],
        {
          charge: 5_000,
        },
      )
    ).orderId;
    setUnitStatus(bikes.units[3], "maintenance");
    // canceled after a payment: credit
    ids.canceled = (
      await order(
        shop,
        [
          {
            product: bikes.id,
            from: at(200),
            to: at(220),
            unit: bikes.units[4],
          },
        ],
        {
          charge: 7_000,
        },
      )
    ).orderId;
    await serverPays(shop, ids.canceled, 7_000);
    await answer(
      cancel(staff(shop), shop, ids.canceled, "customer", "customer_request"),
    );
    // a draft (nothing charged)
    ids.draft = (
      await order(shop, [{ product: bikes.id, from: at(300), to: at(320) }], {
        action: "draft",
      })
    ).orderId;
    // a held order
    ids.held = (
      await order(
        shop,
        [
          {
            product: bikes.id,
            from: at(400),
            to: at(420),
            unit: bikes.units[5],
          },
        ],
        {
          action: "hold",
        },
      )
    ).orderId;
    // a shortage: overbooking on, the product's one unit taken at that time
    sql(
      `update platform.tenants set allow_overbooking = true where id = '${shop.id}';`,
    );
    const single = await vehicle(shop, 1);
    await order(
      shop,
      [{ product: single.id, from: at(48), to: at(72), unit: single.units[0] }],
      {
        customer: null,
      },
    );
    ids.shortage = (
      await order(shop, [{ product: single.id, from: at(48), to: at(72) }], {
        charge: 1_000,
      })
    ).orderId;
    // mixed: one vehicle out, one still reserved
    ids.mixed = (
      await order(
        shop,
        [
          {
            product: single.id,
            from: at(-1),
            to: at(20),
            unit: single.units[0],
          },
          {
            product: bikes.id,
            from: at(600),
            to: at(620),
            unit: bikes.units[0],
          },
        ],
        { charge: 2_000 },
      )
    ).orderId;
    const mixedRentals = sql(
      `select string_agg(id::text, ',' order by position) from platform.rentals where order_id = '${ids.mixed}';`,
    ).out.split(",");
    await answer(
      pickUp(staff(shop), shop, ids.mixed, { rental_ids: [mixedRentals[0]] }),
    );
    // A deposit taken on the paid order: never in its balance or badge.
    taken(
      await asStaff(staff(shop), "record_deposit", shop, {
        order_id: ids.out,
        kind: "deposit_in",
        amount: 50_000,
        method: "cash",
      }),
    );
    // A Moto Mangos order, by hand, for the channel filter.
    ids.marketplace = (
      await order(shop, [
        { product: bikes.id, from: at(500), to: at(520), unit: bikes.units[5] },
      ])
    ).orderId;
    sql(
      `update platform.orders set channel = 'marketplace' where id = '${ids.marketplace}';`,
    );
  });
  afterAll(async () => {
    await deleteTenant(shop);
  });

  it("every order's state and balance in the list equal order_state() and order_balance()", () => {
    const diff = sql(`
      select count(*) from platform_private.order_states('${shop.id}') s
      where s.state is distinct from platform_private.order_state('${shop.id}', s.order_id);
      select count(*) from platform_private.order_balances('${shop.id}') b
      where b.balance is distinct from platform_private.order_balance('${shop.id}', b.order_id);
      select count(*) from platform_private.order_states('${shop.id}');`).out.split(
      "\n",
    );
    expect(diff.slice(0, 2)).toEqual(["0", "0"]);
    expect(Number(diff[2])).toBeGreaterThanOrEqual(9);
  });

  it("status", async () => {
    expect(await listed(shop, { statuses: ["picked_up"] })).toEqual(
      expect.arrayContaining([ids.out, ids.overdue]),
    );
    expect(await listed(shop, { statuses: ["canceled"] })).toEqual([
      ids.canceled,
    ]);
    expect(await listed(shop, { statuses: ["mixed"] })).toEqual([ids.mixed]);
    expect(await listed(shop, { statuses: ["draft"] })).toEqual([ids.draft]);
    expect(await listed(shop, { statuses: ["held"] })).toEqual([ids.held]);
    const reserved = await listed(shop, { statuses: ["reserved"] });
    expect(reserved).toContain(ids.reserved);
    expect(reserved).not.toContain(ids.out);
  });

  it("payment status", async () => {
    expect(await listed(shop, { payment_statuses: ["paid"] })).toEqual([
      ids.out,
    ]);
    expect(await listed(shop, { payment_statuses: ["partly_paid"] })).toEqual([
      ids.overdue,
    ]);
    expect(await listed(shop, { payment_statuses: ["credit"] })).toEqual([
      ids.canceled,
    ]);
    expect(await listed(shop, { payment_statuses: ["unpaid"] })).toEqual(
      expect.arrayContaining([ids.reserved, ids.risk]),
    );
    expect(await listed(shop, { payment_statuses: ["none"] })).toEqual(
      expect.arrayContaining([ids.draft, ids.held, ids.marketplace]),
    );
  });

  it("shortage, at risk, overdue, channel", async () => {
    expect(await listed(shop, { shortage: true })).toEqual([ids.shortage]);
    expect(await listed(shop, { at_risk: true })).toEqual([ids.risk]);
    // The row's own flags, without a filter (worked out for the page's rows).
    const all = await orderList(staff(shop), shop, { page_size: 100 });
    const flags = (id: string) => all.rows.find((r) => r.id === id)!;
    expect(flags(ids.risk).at_risk).toBe(true);
    expect(flags(ids.reserved).at_risk).toBe(false);
    expect(flags(ids.overdue).overdue).toBe(true);
    expect(flags(ids.shortage).shortage).toBe(true);
    expect(await listed(shop, { overdue: true })).toEqual([ids.overdue]);
    expect(await listed(shop, { channels: ["marketplace"] })).toEqual([
      ids.marketplace,
    ]);
    expect(await listed(shop, { overdue: false })).not.toContain(ids.overdue);
  });

  it("dates: orders whose rentals overlap [from, to)", async () => {
    const found = await listed(shop, {
      from: minutes(60 * 190).toISOString(),
      to: minutes(60 * 330).toISOString(),
    });
    expect(found.sort()).toEqual([ids.canceled, ids.draft, ids.mixed].sort());
  });

  it("search by order number, code, customer name, phone and plate", async () => {
    const n = numberOf(ids.reserved);
    // "#" and a number: that order only; a bare number also matches
    // plates, names and phones that contain it.
    expect(await listed(shop, { q: `#${n}` })).toEqual([ids.reserved]);
    expect(await listed(shop, { q: String(n) })).toContain(ids.reserved);
    const code = sql(
      `select code from platform.orders where id = '${ids.reserved}';`,
    ).out;
    expect(await listed(shop, { q: code.toLowerCase() })).toEqual([
      ids.reserved,
    ]);
    expect(await listed(shop, { q: "somchai list" })).toEqual([ids.reserved]);
    // A leading national 0 matches the number stored without it.
    expect(await listed(shop, { q: "081234" })).toEqual([ids.reserved]);
    expect(await listed(shop, { q: "999234" })).toEqual([]);
    expect(await listed(shop, { q: "2345678" })).toEqual([ids.reserved]);
    expect(await listed(shop, { q: plate.slice(-6) })).toContain(ids.reserved);
    // A LIKE wildcard is matched as itself.
    expect(await listed(shop, { q: "%" })).toEqual([]);
  });

  it("pages and sorts; the row says nothing of the customer but the name", async () => {
    const first = await orderList(staff(shop), shop, {
      page_size: 3,
      sort: "pickup",
      direction: "asc",
    });
    const second = await orderList(staff(shop), shop, {
      page: 2,
      page_size: 3,
      sort: "pickup",
      direction: "asc",
    });
    expect(first.total).toBe(second.total);
    expect(first.rows).toHaveLength(3);
    const both = [...first.rows, ...second.rows];
    expect(new Set(both.map((r) => r.id)).size).toBe(both.length);
    const picks = both.map((r) => Date.parse(r.first_pickup_at!));
    expect([...picks].sort((a, b) => a - b)).toEqual(picks);
    const keys = keysIn(first);
    for (const key of ["customer_phone", "phone", "email", "line_id"])
      expect(keys.has(key)).toBe(false);
    const row = JSON.stringify(
      await orderList(staff(shop), shop, { q: "Somchai" }),
    );
    expect(row).toContain("Somchai Listtest");
    // The full number, as stored and as digits only: never a part of it
    // that a time or an id could hold by chance.
    expect(row).not.toContain(PHONE);
    expect(row).not.toContain(PHONE.replace(/\D/g, ""));
  });

  it("refuses a filter it does not know, or of the wrong shape", async () => {
    for (const filters of [
      { nope: 1 },
      { statuses: ["lost"] },
      { page_size: 500 },
      { sort: "customer" },
      { shortage: "maybe" },
      { from: "2035-01-02T00:00:00Z", to: "2035-01-01T00:00:00Z" },
    ]) {
      const { error } = await staff(shop).rpc(
        "order_list" as never,
        {
          p_tenant_id: shop.id,
          p_filters: filters,
        } as never,
      );
      expect(error?.code, JSON.stringify(filters)).toBe("22023");
    }
  });
});

// ------------------------------------------------------------------ today board

describe("today_board", () => {
  let shop: TestTenant;
  beforeAll(async () => {
    shop = await createTenant("reads-board", {
      country: "US",
      currency: "USD",
      locale: "en-US",
      timezone: "America/New_York",
    });
  });
  afterAll(async () => {
    await deleteTenant(shop);
  });

  it("today, tomorrow, upcoming and late, with counts, in the shop's time zone", async () => {
    const bikes = await vehicle(shop, 4);
    const tz = "America/New_York";
    const today = sql(`select (now() at time zone '${tz}')::date;`).out;
    const late = await order(shop, [
      {
        product: bikes.id,
        from: minutes(-300),
        to: minutes(-120),
        unit: bikes.units[0],
      },
    ]);
    await answer(pickUp(staff(shop), shop, late.orderId));
    const tomorrowNoon = new Date(
      sql(
        `select to_char((('${today}'::date + 1) + time '12:00') at time zone '${tz}' at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');`,
      ).out,
    );
    const tomorrow = await order(shop, [
      {
        product: bikes.id,
        from: tomorrowNoon,
        to: new Date(tomorrowNoon.getTime() + 3_600_000),
        unit: bikes.units[1],
      },
    ]);
    const upcoming = await order(shop, [
      {
        product: bikes.id,
        from: minutes(60 * 24 * 4),
        to: minutes(60 * 24 * 5),
        unit: bikes.units[2],
      },
    ]);
    const far = await order(shop, [
      {
        product: bikes.id,
        from: minutes(60 * 24 * 20),
        to: minutes(60 * 24 * 21),
        unit: bikes.units[3],
      },
    ]);
    const board = await todayBoard(staff(shop), shop);
    expect(board.ok).toBe(true);
    expect(board.time_zone).toBe(tz);
    expect(board.date).toBe(today);
    const tab = (orderId: string) =>
      board.items
        .filter((i) => i.order_id === orderId)
        .map((i) => `${i.tab} ${i.kind}`);
    expect(tab(late.orderId)).toEqual(["late return"]);
    expect(tab(tomorrow.orderId)).toEqual(["tomorrow pickup"]);
    expect(tab(upcoming.orderId)).toEqual(["upcoming pickup"]);
    expect(tab(far.orderId)).toEqual([]);
    expect(board.counts.late).toBe(1);
    expect(board.items.find((i) => i.order_id === late.orderId)?.overdue).toBe(
      true,
    );
    // Staff get the customer's name and the balance; a mechanic does not.
    expect(board.items[0]).toHaveProperty("customer_name");
    const mech = await todayBoard(shop.members.mechanic.db, shop);
    expect(mech.ok).toBe(true);
    expect(mech.items.map((i) => i.order_id).sort()).toEqual(
      board.items.map((i) => i.order_id).sort(),
    );
    const keys = keysIn(mech);
    for (const key of ["customer_name", "customer_phone", "balance"])
      expect(keys.has(key)).toBe(false);
  });

  it("writes nothing: no row inserted, updated or deleted anywhere, no audit row, and every read is stable", async () => {
    const bikes = await vehicle(shop, 1);
    await order(shop, [
      {
        product: bikes.id,
        from: minutes(60),
        to: minutes(180),
        unit: bikes.units[0],
      },
    ]);
    const claims = JSON.stringify({
      sub: shop.members.staff.id,
      role: "authenticated",
    });
    const out = sql(`
      begin;
      select set_config('request.jwt.claims', '${claims}', true);
      create temp table before_stats on commit drop as
        select relid, n_tup_ins, n_tup_upd, n_tup_del from pg_stat_xact_user_tables;
      select count(*) from platform.audit_events where tenant_id = '${shop.id}';
      set local role authenticated;
      select (platform.today_board('${shop.id}') ->> 'ok');
      select (platform.today_board('${shop.id}', '${shop.locationId}') ->> 'ok');
      reset role;
      select count(*) from platform.audit_events where tenant_id = '${shop.id}';
      select count(*) from pg_stat_xact_user_tables s join before_stats b using (relid)
      where s.n_tup_ins <> b.n_tup_ins or s.n_tup_upd <> b.n_tup_upd or s.n_tup_del <> b.n_tup_del;
      commit;`);
    expect(out.failed).toBe("");
    const lines = out.out
      .split("\n")
      .filter((l) => /^(\d+|true|false)$/.test(l));
    expect(lines[1]).toBe("true");
    expect(lines[2]).toBe("true");
    expect(lines[3]).toBe(lines[0]);
    expect(lines[4]).toBe("0");
    expect(
      sql(`select string_agg(p.proname || ' ' || p.provolatile::text, ',' order by p.proname)
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'platform' and p.proname in ('today_board', 'order_list', 'order_view', 'order_history',
          'bookings_at_risk', 'order_deposits', 'product_orders', 'timeline');`)
        .out,
    ).toBe(
      "bookings_at_risk s,order_deposits s,order_history s,order_list s,order_view s,product_orders s,timeline s,today_board s",
    );
  });
});

// ------------------------------------------------------------------ history

describe("order_history: plain events for staff without audit access (S10)", () => {
  let shop: TestTenant;
  beforeAll(async () => {
    shop = await createTenant("reads-history");
  });
  afterAll(async () => {
    await deleteTenant(shop);
  });

  it("who did what: made, picked up, paid, returned, return time edited with its reason, price changed; no contact field", async () => {
    const bike = await vehicle(shop, 1);
    const who = await customer(shop);
    sql(
      `update platform.customers set phone = '+66 99 111 2222', email = 'hidden@example.test', line_id = 'secretline' where id = '${who}';`,
    );
    const b = await order(
      shop,
      [
        {
          product: bike.id,
          from: minutes(-180),
          to: minutes(-120),
          unit: bike.units[0],
        },
      ],
      {
        charge: 15_000,
        customer: who,
      },
    );
    sql(
      `update platform.order_lines set override_reason = 'Returning customer', override_by = '${shop.members.manager.id}', list_price = 18000, price_change_num = 3000, price_change_den = 18000 where order_id = '${b.orderId}';`,
    );
    await answer(pickUp(staff(shop), shop, b.orderId));
    // Picked up when the rental began, so a return can be dated any time since.
    sql(
      `update platform.rentals set picked_up_at = starts_at where order_id = '${b.orderId}';`,
    );
    taken(
      await asStaff(staff(shop), "record_payment", shop, {
        order_id: b.orderId,
        amount: 15_000,
        method: "cash",
      }),
    );
    await answer(
      returnRental(staff(shop), shop, b.orderId, b.rentalIds[0], {
        waive_reason: "Regular",
      }),
    );
    const returned = sql(
      `select to_char(returned_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from platform.rentals where id = '${b.rentalIds[0]}';`,
    ).out;
    const edited = await answer(
      editReturnTime(staff(shop), shop, b.orderId, b.rentalIds[0], {
        // Before the booked end (two hours ago): not late, with the order's
        // grace of 0 (charge rules CR2).
        returned_at: minutes(-125).toISOString(),
        was_returned_at: returned,
        reason: "Typed the wrong time",
      }),
    );
    expect(edited.ok, JSON.stringify(edited)).toBe(true);

    const history = await orderHistory(staff(shop), shop, b.orderId);
    expect(history.ok).toBe(true);
    const names = history.events.map((e) => e.event);
    for (const e of [
      "reserve",
      "pick_up",
      "payment",
      "return",
      "edit_return_time",
      "price_changed",
    ])
      expect(names, e).toContain(e);
    const edit = history.events.find((e) => e.event === "edit_return_time")!;
    expect(edit.detail.reason).toBe("Typed the wrong time");
    expect(edit.by).toBe(
      sql(
        `select name from public.profiles where id = '${shop.members.staff.id}';`,
      ).out,
    );
    const price = history.events.find((e) => e.event === "price_changed")!;
    expect(price.detail).toMatchObject({
      reason: "Returning customer",
      list_price: 18000,
      amount: 15000,
    });
    const pay = history.events.find((e) => e.event === "payment")!;
    expect(pay.detail).toMatchObject({ amount: 15000, method: "cash" });
    // In time order.
    const times = history.events.map((e) => Date.parse(e.at));
    expect([...times].sort((x, y) => x - y)).toEqual(times);
    // Never a contact, never a raw audit row.
    const text = JSON.stringify(history);
    for (const secret of ["99 111", "hidden@example", "secretline"])
      expect(text).not.toContain(secret);
    for (const key of [
      "before",
      "after",
      "actor",
      "entity",
      "phone",
      "email",
      "line_id",
    ])
      expect(keysIn(history).has(key), key).toBe(false);
    // Staff themselves cannot read the audit rows.
    const direct = await staff(shop)
      .from("audit_events" as never)
      .select("*")
      .limit(1);
    expect(direct.error !== null || (direct.data ?? []).length === 0).toBe(
      true,
    );
  });
});

// ------------------------------------------------------------------ hover card

describe("product_orders: a product's other orders over given dates (§9.1)", () => {
  let shop: TestTenant;
  beforeAll(async () => {
    shop = await createTenant("reads-hover");
  });
  afterAll(async () => {
    await deleteTenant(shop);
  });

  it("the live orders of the product overlapping the dates, but this one; not canceled, not outside", async () => {
    const bikes = await vehicle(shop, 3);
    const mine = await order(shop, [
      {
        product: bikes.id,
        from: minutes(60 * 24),
        to: minutes(60 * 48),
        unit: bikes.units[0],
      },
    ]);
    const overlap = await order(shop, [
      {
        product: bikes.id,
        from: minutes(60 * 30),
        to: minutes(60 * 60),
        unit: bikes.units[1],
      },
    ]);
    const outside = await order(shop, [
      {
        product: bikes.id,
        from: minutes(60 * 100),
        to: minutes(60 * 120),
        unit: bikes.units[1],
      },
    ]);
    const canceled = await order(shop, [
      {
        product: bikes.id,
        from: minutes(60 * 30),
        to: minutes(60 * 40),
        unit: bikes.units[2],
      },
    ]);
    await answer(
      cancel(
        staff(shop),
        shop,
        canceled.orderId,
        "customer",
        "customer_request",
      ),
    );
    const answerOf = await productOrders(
      staff(shop),
      shop,
      bikes.id,
      minutes(60 * 24),
      minutes(60 * 48),
      mine.orderId,
    );
    expect(answerOf.ok).toBe(true);
    expect(answerOf.orders.map((o) => o.order_id)).toEqual([overlap.orderId]);
    const row = answerOf.orders[0];
    expect(row.stage).toBe("reserved");
    expect(row.customer_name).toMatch(/^Customer /);
    expect(row.units[0].plate).toMatch(/^ST-/);
    expect(row.number).toBe(numberOf(overlap.orderId));
    void outside;
    // Without excluding: both of the dates' orders.
    const all = await productOrders(
      staff(shop),
      shop,
      bikes.id,
      minutes(60 * 24),
      minutes(60 * 48),
    );
    expect(all.orders.map((o) => o.order_id).sort()).toEqual(
      [mine.orderId, overlap.orderId].sort(),
    );
  });
});

// ------------------------------------------------------------------ order view

describe("order_view: what the order page shows (OrderView)", () => {
  let shop: TestTenant;
  beforeAll(async () => {
    shop = await createTenant("reads-view");
  });
  afterAll(async () => {
    await deleteTenant(shop);
  });

  it("maps onto OrderView: status, rentals with plates and flags, charges, payments, totals, deposit apart", async () => {
    const bike = await vehicle(shop, 2);
    const s = await bookWithDeposit(
      shop,
      bike.id,
      minutes(-60),
      minutes(60 * 24),
      80_000,
      30_000,
    );
    await answer(pickUp(staff(shop), shop, s.orderId));
    taken(
      await asStaff(staff(shop), "record_payment", shop, {
        order_id: s.orderId,
        amount: 50_000,
        method: "cash",
      }),
    );
    taken(
      await asStaff(staff(shop), "record_deposit", shop, {
        order_id: s.orderId,
        kind: "deposit_in",
        amount: 30_000,
        method: "cash",
      }),
    );
    const raw = await orderView(staff(shop), shop, s.orderId);
    expect(raw.ok, JSON.stringify(raw)).toBe(true);
    const view = orderViewFrom(raw as never, new Date());
    expect(view.status).toBe("picked_up");
    expect(view.number).toBe(numberOf(s.orderId));
    expect(view.timeZone).toBe("Asia/Ho_Chi_Minh");
    expect(view.rentals).toHaveLength(1);
    expect(view.rentals[0].stage).toBe("out");
    expect(view.rentals[0].plate).toMatch(/^ST-/);
    expect(view.rentals[0].overdue).toBe(false);
    expect(view.rentals[0].lines[0].amount).toBe(80_000);
    expect(view.charges[0]).toMatchObject({ kind: "booking", total: 80_000 });
    expect(view.charges[0].status).toMatchObject({ kind: "due", left: 30_000 });
    expect(view.payments.paid).toBe(50_000);
    expect(dueOf(view).dueNow + dueOf(view).dueLater).toBe(30_000);
    expect(view.payments.entries.map((e) => e.amount)).toEqual([50_000]);
    expect(view.totals.total).toBe(80_000);
    expect(view.totals.deposit).toBe(30_000);
    expect(view.deposits).toHaveLength(1);
    expect(depositStatus(view.deposits[0])).toMatchObject({
      key: "charged",
      owed: false,
    });
    expect(view.customer?.name).toMatch(/^Customer /);
    expect(view.main?.action).toBe("return");
    expect(view.more.map((m) => m.action)).toContain("take_payment");
    // Paid in part: there is nothing to refund, for an owner either
    // (Mark, 25 Dec 2026; before, it was offered once something was paid).
    const menu = async (member: ReturnType<typeof owner>) =>
      orderViewFrom((await orderView(member, shop, s.orderId)) as never, new Date()).more.map(
        (m) => m.action,
      );
    expect(await menu(owner(shop))).not.toContain("refund");
    expect(await menu(owner(shop))).not.toContain("archive");
    // ฿100 paid too much: an owner may refund it; staff can't by default.
    await asServer.pay(shop, s.orderId, 40_000, new Date().toISOString());
    expect(await menu(owner(shop))).toContain("refund");
    expect(await menu(staff(shop))).not.toContain("refund");
  });

  const moreOf = async (orderId: string) => {
    const view = orderViewFrom(
      (await orderView(staff(shop), shop, orderId)) as never,
      new Date(),
    );
    return { status: view.status, more: view.more.map((m) => m.action) };
  };
  const booked = async (action: "reserve" | "draft", from: number) => {
    const bike = await vehicle(shop, 1);
    const rental = {
      product: bike.id,
      from: minutes(from),
      to: minutes(from + 60 * 6),
      unit: action === "reserve" ? bike.units[0] : undefined,
    };
    return order(shop, [rental], { action });
  };

  it("a draft offers Take payment under More actions (#129)", async () => {
    const draft = await moreOf((await booked("draft", 60 * 24)).orderId);
    expect(draft.status).toBe("draft");
    expect(draft.more).toContain("take_payment");
  });

  it("a canceled order doesn't offer Take payment", async () => {
    const { orderId } = await booked("reserve", 60 * 24);
    await answer(
      cancel(staff(shop), shop, orderId, "customer", "customer_request"),
    );
    const canceled = await moreOf(orderId);
    expect(canceled.status).toBe("canceled");
    expect(canceled.more).not.toContain("take_payment");
  });

  it("an archived order doesn't offer Take payment", async () => {
    const s = await booked("reserve", -60);
    await answer(pickUp(staff(shop), shop, s.orderId));
    await answer(
      returnRental(staff(shop), shop, s.orderId, s.rentalIds[0]),
    );
    // Archiving is the owner's or a manager's.
    await answer(archiveOrder(owner(shop), shop, s.orderId));
    const archived = await moreOf(s.orderId);
    expect(archived.status).toBe("archived");
    expect(archived.more).not.toContain("take_payment");
  });
});

// The timeline is exercised for roles in order-reads-access.test.ts; here,
// the shape once.
describe("timeline", () => {
  let shop: TestTenant;
  beforeAll(async () => {
    shop = await createTenant("reads-timeline");
  });
  afterAll(async () => {
    await deleteTenant(shop);
  });

  it("units with their blocks over the range, an overdue bar flagged, the unassigned lane", async () => {
    const bike = await vehicle(shop, 1);
    const late = await order(shop, [
      {
        product: bike.id,
        from: minutes(-300),
        to: minutes(-60),
        unit: bike.units[0],
      },
    ]);
    await answer(pickUp(staff(shop), shop, late.orderId));
    const t = (await timeline(
      staff(shop),
      shop,
      minutes(-600),
      minutes(600),
    )) as {
      ok: boolean;
      units: {
        unit_id: string;
        blocks: { order_id: string; overdue: boolean }[];
      }[];
      unassigned: unknown[];
    };
    expect(t.ok).toBe(true);
    const unit = t.units.find((u) => u.unit_id === bike.units[0])!;
    expect(unit.blocks).toHaveLength(1);
    expect(unit.blocks[0]).toMatchObject({
      order_id: late.orderId,
      overdue: true,
    });
    expect(t.unassigned).toEqual([]);
  });
});

// A rental still out and overdue since before the window starts (stage 11
// follow-up, migration 20261210000100): its block ended before the window,
// yet the calendar draws it from its start to now (gantt.ts drawnEnd()), so
// timeline() returns it too. Nothing else is added.
type TimelineBlock = {
  block_id: string;
  reservation_id: string | null;
  order_id: string | null;
  rental_id: string | null;
  state: string | null;
  overdue: boolean;
  starts_at: string;
  ends_at: string;
  customer_name?: string | null;
};
type TimelineAnswer = {
  ok: boolean;
  units: { unit_id: string; blocks: TimelineBlock[] }[];
  unassigned: unknown[];
};

describe("timeline: a rental still out, overdue since before the window", () => {
  let shop: TestTenant;
  beforeAll(async () => {
    shop = await createTenant("reads-timeline-late");
  });
  afterAll(async () => {
    await deleteTenant(shop);
  });

  /** Booked to end `hoursBefore` hours before today's view starts, two days long. */
  const before = (hoursBefore: number) => {
    const to = new Date(todaysView().from.getTime() - hoursBefore * 3_600_000);
    return { from: new Date(to.getTime() - 48 * 3_600_000), to };
  };

  it("due back yesterday and still out: on today's default view, flagged overdue, with its booked times", async () => {
    const bike = await vehicle(shop, 1);
    const when = before(6);
    const late = await order(shop, [
      { product: bike.id, ...when, unit: bike.units[0] },
    ]);
    await answer(pickUp(staff(shop), shop, late.orderId));
    const view = todaysView();
    // Its block ends before the window: only the new rule brings it in.
    const blockEnd = sql(
      `select upper(period) < '${view.from.toISOString()}'::timestamptz
       from platform.unit_blocks where reservation_id = '${late.reservationIds[0]}';`,
    ).out;
    expect(blockEnd).toBe("t");

    const t = (await timeline(
      staff(shop),
      shop,
      view.from,
      view.to,
    )) as unknown as TimelineAnswer;
    expect(t.ok).toBe(true);
    const unit = t.units.find((u) => u.unit_id === bike.units[0])!;
    expect(unit.blocks).toHaveLength(1);
    expect(unit.blocks[0]).toMatchObject({
      reservation_id: late.reservationIds[0],
      order_id: late.orderId,
      rental_id: late.rentalIds[0],
      state: "out",
      overdue: true,
    });
    expect(unit.blocks[0].customer_name).toBeTruthy();
    expect(Date.parse(unit.blocks[0].starts_at)).toBeLessThanOrEqual(
      when.from.getTime(),
    );
    expect(Date.parse(unit.blocks[0].ends_at)).toBeLessThan(
      view.from.getTime(),
    );
    // Once, not twice, and nothing in the unassigned lane.
    expect(t.unassigned).toEqual([]);
    // The same with a place: the shop's own.
    const placed = (await timeline(
      staff(shop),
      shop,
      view.from,
      view.to,
      shop.locationId,
    )) as unknown as TimelineAnswer;
    expect(
      placed.units.find((u) => u.unit_id === bike.units[0])!.blocks,
    ).toHaveLength(1);
  });

  it("due back exactly at the window's start (00:00 today, no buffer) and still out: on today's view (Fable review of PR 117)", async () => {
    const bike = await vehicle(shop, 1, { before: 0, after: 0 });
    const view = todaysView();
    const late = await order(shop, [
      {
        product: bike.id,
        from: new Date(view.from.getTime() - 48 * 3_600_000),
        to: view.from,
        unit: bike.units[0],
      },
    ]);
    await answer(pickUp(staff(shop), shop, late.orderId));
    // No buffer: the block ends exactly where the half-open window starts,
    // so it does not overlap it.
    expect(
      sql(
        `select upper(period) = '${view.from.toISOString()}'::timestamptz
         from platform.unit_blocks where reservation_id = '${late.reservationIds[0]}';`,
      ).out,
    ).toBe("t");
    const t = (await timeline(
      staff(shop),
      shop,
      view.from,
      view.to,
    )) as unknown as TimelineAnswer;
    const blocks = t.units.find((u) => u.unit_id === bike.units[0])!.blocks;
    expect(blocks.map((b) => [b.order_id, b.state, b.overdue])).toEqual([
      [late.orderId, "out", true],
    ]);
  });

  it("due back at the window's start with an after-buffer into the window: there once, not twice", async () => {
    const bike = await vehicle(shop, 1, { before: 0, after: 60 });
    const view = todaysView();
    const late = await order(shop, [
      {
        product: bike.id,
        from: new Date(view.from.getTime() - 48 * 3_600_000),
        to: view.from,
        unit: bike.units[0],
      },
    ]);
    asBookedBefore(late.orderId, { after: 60 });
    await answer(pickUp(staff(shop), shop, late.orderId));
    // The buffer takes its block into the window, so it is in both of the
    // read's branches (the window's, and the overdue rentals').
    expect(
      sql(
        `select upper(period) > '${view.from.toISOString()}'::timestamptz
         from platform.unit_blocks where reservation_id = '${late.reservationIds[0]}';`,
      ).out,
    ).toBe("t");
    const t = (await timeline(
      staff(shop),
      shop,
      view.from,
      view.to,
    )) as unknown as TimelineAnswer;
    const blocks = t.units.find((u) => u.unit_id === bike.units[0])!.blocks;
    expect(blocks.map((b) => [b.order_id, b.state, b.overdue])).toEqual([
      [late.orderId, "out", true],
    ]);
  });

  it("returned rentals, cancelled orders and missed pickups booked before the window are never added", async () => {
    const bike = await vehicle(shop, 4);
    const [outU, backU, cancelU, missU] = bike.units;
    const when = before(30);
    const stillOut = await order(shop, [
      { product: bike.id, ...when, unit: outU },
    ]);
    await answer(pickUp(staff(shop), shop, stillOut.orderId));
    const back = await order(shop, [
      { product: bike.id, ...when, unit: backU },
    ]);
    await answer(pickUp(staff(shop), shop, back.orderId));
    const returned = await answer(
      returnRental(owner(shop), shop, back.orderId, back.rentalIds[0], {
        waive_reason: "Our fault",
      }),
    );
    expect(returned.ok, JSON.stringify(returned)).toBe(true);
    const gone = await order(shop, [
      { product: bike.id, ...when, unit: cancelU },
    ]);
    const cancelled = await answer(
      cancel(staff(shop), shop, gone.orderId, "customer", "customer_request"),
    );
    expect(cancelled.ok, JSON.stringify(cancelled)).toBe(true);
    const missed = await order(shop, [
      { product: bike.id, ...when, unit: missU },
    ]);

    // A window that starts after the return's block (now plus its buffer):
    // three days on, two weeks across. Only the rental still out is there.
    const from = minutes(60 * 24 * 3);
    const to = minutes(60 * 24 * 17);
    const t = (await timeline(
      owner(shop),
      shop,
      from,
      to,
    )) as unknown as TimelineAnswer;
    const blocksOf = (unit: string) =>
      t.units.find((u) => u.unit_id === unit)!.blocks;
    expect(blocksOf(outU).map((b) => [b.order_id, b.state, b.overdue])).toEqual(
      [[stillOut.orderId, "out", true]],
    );
    expect(blocksOf(backU)).toEqual([]);
    expect(blocksOf(cancelU)).toEqual([]);
    expect(blocksOf(missU)).toEqual([]);
    const text = JSON.stringify(t);
    for (const id of [back.orderId, gone.orderId, missed.orderId])
      expect(text).not.toContain(id);
    expect(t.unassigned).toEqual([]);

    // A window over before the rental began: it is not booked to end
    // before that window starts, so it is not there.
    const earlier = (await timeline(
      owner(shop),
      shop,
      minutes(-60 * 24 * 30),
      minutes(-60 * 24 * 20),
    )) as unknown as TimelineAnswer;
    expect(JSON.stringify(earlier)).not.toContain(stillOut.orderId);
  });
});

// ------------------------------------------------------------------ PR 102's long-rental swap

describe("the reads after a swap re-issues a long rental's later months (PR 102)", () => {
  let shop: TestTenant;
  beforeAll(async () => {
    shop = await createTenant("reads-reissue");
  });
  afterAll(async () => {
    await deleteTenant(shop);
  });

  it("order_view: voided months and their re-issues keep their numbers, the swap's period has none; timeline: both bikes", async () => {
    const span = 30 * 24 * 60 * 60_000;
    const old = await vehicle(shop);
    const dear = await vehicle(shop);
    const start = new Date(Date.now() - 10 * 86_400_000);
    const bounds = [0, 1, 2, 3].map(
      (i) => new Date(start.getTime() + i * span),
    );
    const r = await longRental(
      shop,
      old.id,
      old.units[0],
      bounds,
      [3000, 3000, 3000],
    );
    const [, m2, m3] = r.chargeIds;
    // Well in the past: the database refuses a swap after its own now, and
    // this PC's clock may run ahead of it.
    const at = minutes(-2);
    const seen = chargesOf(r.orderId)
      .filter((c) => [m2, m3].includes(c.id))
      .map((c) => ({ charge_id: c.id, allocated: c.allocated }));
    const period = (from: Date, to: Date) =>
      charge("period", [periodOf(0, dear.id, from, to, 6000)], {
        due_at: from.toISOString(),
      });
    const done = await answer(
      swapUnit(staff(shop), shop, r.orderId, r.rentalId, {
        unit_id: dear.units[0],
        was_unit_id: old.units[0],
        at: at.toISOString(),
        charge: swapCharge(dear.id, old.id, at, bounds[1], 4000, 2000),
        replace: seen,
        charges: [period(bounds[1], bounds[2]), period(bounds[2], bounds[3])],
      }),
    );
    expect(done.ok, JSON.stringify(done)).toBe(true);

    const view = orderViewFrom(
      (await orderView(staff(shop), shop, r.orderId)) as never,
      new Date(),
    );
    const names = view.charges.map(
      (c) =>
        `${c.kind} ${c.status.kind} ${c.name.kind === "month" ? c.name.n : c.name.kind}`,
    );
    expect(names.sort()).toEqual(
      [
        "booking due 1",
        "period void 2",
        "period void 3",
        "period due 2",
        "period due 3",
        "swap due swap",
      ].sort(),
    );
    const periods = view.rentals[0].lines
      .filter((l) => l.kind === "period")
      .map(
        (l) =>
          `${l.period?.n ?? "-"} ${l.void ? "void" : "live"} ${l.otherVehicle ? "other" : "own"}`,
      );
    // The mark is on the old bike's lines since issue 333 (Mark, 20 Dec
    // 2026): the rental is named by its current bike, the new one.
    // The voided months are not among the lines while the bike has one in
    // force (Mark, 25 Dec 2026): Charges, above, keeps them with their numbers.
    expect(periods.sort()).toEqual(
      [
        "1 live other",
        "2 live own",
        "3 live own",
        "- live own",
      ].sort(),
    );
    // Totals leave the voided months out; the plate is the new bike's.
    expect(view.totals.total).toBe(3000 + 2000 + 6000 + 6000);
    expect(view.rentals[0].plate).toBe(
      sql(`select plate from platform.units where id = '${dear.units[0]}';`)
        .out,
    );

    // The timeline: the old bike's block ends at the swap (plus its
    // buffer), the new bike's runs on; both name the order.
    const tl = (await timeline(
      staff(shop),
      shop,
      minutes(-60 * 24 * 12),
      minutes(60 * 24 * 80),
    )) as unknown as {
      units: {
        unit_id: string;
        blocks: { order_id: string; state: string; ends_at: string }[];
      }[];
    };
    const blocksOf = (unit: string) =>
      tl.units.find((u) => u.unit_id === unit)!.blocks;
    expect(blocksOf(old.units[0]).map((b) => [b.order_id, b.state])).toEqual([
      [r.orderId, "returned"],
    ]);
    expect(Date.parse(blocksOf(old.units[0])[0].ends_at)).toBeLessThan(
      Date.now() + 86_400_000,
    );
    expect(blocksOf(dear.units[0]).map((b) => [b.order_id, b.state])).toEqual([
      [r.orderId, "out"],
    ]);
  });
});
