/**
 * Phase 3, stage 7: the fixes and test gaps from the Fable review of PR 103
 * (2 Dec 2026), each written red first against head 3ae0bcc.
 *
 *   1  today_board has no day argument: every tab is judged against now
 *   2  a cancelled rental's deposit is no longer required (Mark, 2 Dec 2026)
 *   3  phone digits are matched only when the search looks like a phone
 *   the mutation survivors: a void charge in a row's total, a voided
 *   charge's deposit, a reversed deposit return, the board's days in the
 *   shop's time zone, another order's payments in history and the order
 *   view, completed_rentals, a missed pickup in "late"
 *   6  a hold that ran out (not swept yet) is no pickup, no risk, no other
 *      order on the hover card
 *   7  order_history carries change_dates', extend's and swap's details
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { orderViewFrom } from "@/lib/order-view-read";
import {
  createTenant,
  deleteTenant,
  serviceClient,
  sql,
  type TestTenant,
} from "./helpers";
import {
  addCharge,
  asStaff,
  makeOrder,
  serverPays,
  setChargeStatus,
  taken,
} from "./ledger";
import {
  asSeen,
  cancelRental,
  changeDates,
  chargesOf,
  creditLine,
  plainCharge,
} from "./order-edits";
import {
  answer,
  between,
  cancel,
  customer,
  minutes,
  order,
  pickUp,
  returnRental,
  runOut,
  vehicle,
} from "./order-status";
import {
  extendRental,
  extension,
  swapCharge,
  swapUnit,
} from "./rental-changes";
import {
  atRisk,
  bookWithDeposit,
  listed,
  orderDeposits,
  orderHistory,
  orderList,
  orderView,
  productOrders,
  read,
  setUnitStatus,
  todayBoard,
} from "./order-reads";

const staff = (t: TestTenant) => t.members.staff.db;
const iso = (d: Date) => d.toISOString();

let shop: TestTenant;
beforeAll(async () => {
  shop = await createTenant("reads-review", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
}, 60_000);
afterAll(async () => {
  await deleteTenant(shop);
});

// ------------------------------------------------------------------ fix 1

describe("fix 1: today_board is judged against now, with no day argument", () => {
  it("the function takes no day: a call naming one is refused", async () => {
    const { error } = await staff(shop).rpc(
      "today_board" as never,
      {
        p_tenant_id: shop.id,
        p_on: "2030-01-01",
      } as never,
    );
    expect(error, "p_on is gone").not.toBeNull();
    expect(
      sql(
        `select pg_get_function_identity_arguments(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'platform' and p.proname = 'today_board';`,
      ).out,
    ).toBe("p_tenant_id uuid, p_location_id uuid");
  });

  it("days are cut at the shop's midnight, not UTC's (Bangkok, +7)", async () => {
    const bikes = await vehicle(shop, 3);
    const tz = "Asia/Bangkok";
    // Tomorrow 00:30 and 23:30 there, and the day after at 00:30: in UTC
    // the first is still "today" (17:30 the day before).
    const local = (days: number, time: string) =>
      new Date(
        sql(
          `select to_char(((((now() at time zone '${tz}')::date + ${days}) + time '${time}') at time zone '${tz}') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"');`,
        ).out,
      );
    const ids: string[] = [];
    for (const [i, from] of [
      local(1, "00:30"),
      local(1, "23:30"),
      local(2, "00:30"),
    ].entries())
      ids.push(
        (
          await order(shop, [
            {
              product: bikes.id,
              from,
              to: new Date(from.getTime() + 3_600_000),
              unit: bikes.units[i],
            },
          ])
        ).orderId,
      );
    const board = await todayBoard(staff(shop), shop);
    expect(
      ids.map((id) => board.items.find((i) => i.order_id === id)?.tab),
    ).toEqual(["tomorrow", "tomorrow", "upcoming"]);
  });

  it("a pickup missed before today is late; one still ahead never is", async () => {
    const bikes = await vehicle(shop, 2);
    const missed = await order(shop, [
      {
        product: bikes.id,
        from: minutes(-60 * 30),
        to: minutes(60 * 10),
        unit: bikes.units[0],
      },
    ]);
    const ahead = await order(shop, [
      {
        product: bikes.id,
        from: minutes(60 * 30),
        to: minutes(60 * 40),
        unit: bikes.units[1],
      },
    ]);
    const board = await todayBoard(staff(shop), shop);
    const item = (id: string) => board.items.find((i) => i.order_id === id)!;
    expect([item(missed.orderId).tab, item(missed.orderId).kind]).toEqual([
      "late",
      "pickup",
    ]);
    expect(item(ahead.orderId).tab).not.toBe("late");
    expect(board.counts.late).toBeGreaterThanOrEqual(1);
  });
});

// ------------------------------------------------------------------ fix 2

describe("fix 2: a cancelled rental's deposit is not required (Mark, 2 Dec 2026)", () => {
  it("two bikes at 20,000 deposit each, paid, one cancelled: only the other asks, 20,000; the page shows one deposit", async () => {
    const bike = await vehicle(shop, 2);
    const who = await customer(shop);
    // One reading of the clock: the page counts the rental's days.
    const { start: from, end: to } = between(60 * 300, 60 * 324);
    const line = (rental: number) => ({
      rental,
      kind: "period",
      product_id: bike.id,
      product_type: "vehicle",
      period_start: iso(from),
      period_end: iso(to),
      amount: 50_000,
      deposit: 20_000,
    });
    const { data, error } = await staff(shop).rpc("create_order", {
      p_tenant_id: shop.id,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "reserve",
        customer_id: who,
        lines: [0, 1].map((i) => ({
          product_id: bike.id,
          location_id: shop.locationId,
          starts_at: iso(from),
          ends_at: iso(to),
          quantity: 1,
          unit_ids: [bike.units[i]],
        })),
        charges: [
          {
            kind: "booking",
            priced_at: iso(new Date()),
            total: 100_000,
            tax_total: 0,
            deposit: 40_000,
            rate_groups: [],
            snapshot: { non_taxable: 100_000 },
            lines: [line(0), line(1)],
          },
        ],
      } as never,
    });
    if (error) throw new Error(error.message);
    const made = data as unknown as {
      ok: boolean;
      order_id: string;
      lines: { rental_id: string }[];
    };
    expect(made.ok).toBe(true);
    await serverPays(shop, made.order_id, 100_000);
    const [booking] = chargesOf(made.order_id);
    const done = await cancelRental(
      staff(shop),
      shop,
      made.order_id,
      made.lines[1].rental_id,
      {
        priced_as: "booked",
        replace: [asSeen(booking)],
        charges: [plainCharge("difference", [creditLine(1, bike.id, 50_000)])],
      },
    );
    expect(done.error).toBeNull();
    expect((done.data as { ok: boolean }).ok, JSON.stringify(done.data)).toBe(
      true,
    );
    const d = await orderDeposits(staff(shop), shop, made.order_id);
    expect(d.required).toEqual([
      { rental_id: made.lines[0].rental_id, amount: 20_000 },
    ]);
    expect(d.required_total).toBe(20_000);
    expect(d.order_required).toBe(0);
    const page = orderViewFrom(
      (await orderView(staff(shop), shop, made.order_id)) as never,
      new Date(),
    );
    expect(page.deposits.map((x) => [x.rentalId, x.amount])).toEqual([
      [made.lines[0].rental_id, 20_000],
    ]);
    expect(page.totals.deposit).toBe(20_000);
  });

  it("a voided charge's deposit is not required (its lines' and its own)", async () => {
    const bike = await vehicle(shop, 1);
    const s = await bookWithDeposit(
      shop,
      bike.id,
      minutes(60 * 400),
      minutes(60 * 420),
      30_000,
      10_000,
    );
    await setChargeStatus(s.chargeId, "void");
    await addCharge(shop, s.orderId, { total: 30_000 });
    const d = await orderDeposits(staff(shop), shop, s.orderId);
    expect(d.required).toEqual([]);
    expect(d.required_total).toBe(0);
    // A charge-level deposit, voided, no more than its lines'.
    const o = await makeOrder(shop);
    const c = await addCharge(shop, o, { total: 1_000, deposit: 5_000 });
    expect((await orderDeposits(staff(shop), shop, o)).required_total).toBe(
      5_000,
    );
    await setChargeStatus(c, "void");
    expect((await orderDeposits(staff(shop), shop, o)).required_total).toBe(0);
  });

  it("a deposit return that a reversal undid is not shown: the deposit is held again", async () => {
    const bike = await vehicle(shop, 1);
    const s = await bookWithDeposit(
      shop,
      bike.id,
      minutes(60 * 500),
      minutes(60 * 520),
      30_000,
      10_000,
    );
    const cash = taken(
      await asStaff(staff(shop), "record_deposit", shop, {
        order_id: s.orderId,
        kind: "deposit_in",
        amount: 10_000,
        method: "cash",
        received_at: iso(minutes(-20)),
      }),
    ).payment_id;
    const out = taken(
      await asStaff(staff(shop), "record_deposit", shop, {
        order_id: s.orderId,
        kind: "deposit_out",
        amount: 10_000,
        method: "transfer",
        deposit_source_id: cash,
        received_at: iso(minutes(-10)),
      }),
    ).payment_id;
    expect((await orderDeposits(staff(shop), shop, s.orderId)).held).toBe(0);
    const { data, error } = await serviceClient().rpc("record_reversal", {
      p_tenant_id: shop.id,
      p_reversal: {
        order_id: s.orderId,
        reverses_payment_id: out,
        source: "provider",
        provider: "test",
        provider_ref: `rev-${out}`,
        received_at: iso(minutes(-5)),
      },
    } as never);
    expect(error, error?.message).toBeNull();
    expect((data as { ok: boolean }).ok, JSON.stringify(data)).toBe(true);
    const d = await orderDeposits(staff(shop), shop, s.orderId);
    expect(d.taken[0].events.map((e) => e.type)).toEqual(["charged"]);
    expect(d.held).toBe(10_000);
  });
});

// ------------------------------------------------------------------ fix 3

describe("fix 3: phone digits only when the search looks like a phone", () => {
  let orderId: string;
  beforeAll(async () => {
    const bikes = await vehicle(shop, 1);
    const who = await customer(shop);
    sql(
      `update platform.customers set full_name = 'Review Phonetest', phone = '+66 81 234 5125' where id = '${who}';`,
    );
    orderId = (
      await order(
        shop,
        [
          {
            product: bikes.id,
            from: minutes(60 * 600),
            to: minutes(60 * 610),
            unit: bikes.units[0],
          },
        ],
        {
          customer: who,
        },
      )
    ).orderId;
  });

  it("a model name with digits is not a phone", async () => {
    for (const q of ["Honda 125", "Click 125i"])
      expect(await listed(shop, { q }), q).not.toContain(orderId);
  });

  it("a phone written any usual way is", async () => {
    for (const q of ["081 234 5125", "+66812345125", "5125", "(081) 234-5125"])
      expect(await listed(shop, { q }), q).toContain(orderId);
  });
});

// ------------------------------------------------------------------ survivors

describe("the reads' own sums and filters (mutation survivors)", () => {
  it("a void charge is not in a list row's total", async () => {
    const o = await makeOrder(shop);
    const open = await addCharge(shop, o, { total: 7_000 });
    const gone = await addCharge(shop, o, { total: 3_000 });
    await setChargeStatus(gone, "void");
    void open;
    const n = sql(`select number from platform.orders where id = '${o}';`).out;
    const row = (await orderList(staff(shop), shop, { q: `#${n}` })).rows[0];
    expect(row.id).toBe(o);
    expect([row.total, row.balance, row.payment_status]).toEqual([
      7_000,
      7_000,
      "unpaid",
    ]);
  });

  it("order_history and order_view show only their own order's payments", async () => {
    const a = await makeOrder(shop);
    const b = await makeOrder(shop);
    await addCharge(shop, a, { total: 1_111 });
    await addCharge(shop, b, { total: 2_222 });
    await serverPays(shop, a, 1_111);
    await serverPays(shop, b, 2_222);
    const pays = async (id: string) =>
      (await orderHistory(staff(shop), shop, id)).events
        .filter((e) => e.event === "payment")
        .map((e) => e.detail.amount);
    expect(await pays(a)).toEqual([1_111]);
    expect(await pays(b)).toEqual([2_222]);
    const viewPays = async (id: string) =>
      (
        (await orderView(staff(shop), shop, id)).payments as {
          amount: number;
        }[]
      ).map((p) => p.amount);
    expect(await viewPays(a)).toEqual([1_111]);
    expect(await viewPays(b)).toEqual([2_222]);
  });

  it("completed_rentals: orders with a returned vehicle rental, cancelled orders left out", async () => {
    const bikes = await vehicle(shop, 3);
    const who = await customer(shop);
    const count = () =>
      Number(
        sql(
          `select platform_private.completed_rentals('${shop.id}', '${who}');`,
        ).out,
      );
    expect(count()).toBe(0);
    // Returned: counts.
    const done = await order(
      shop,
      [
        {
          product: bikes.id,
          from: minutes(-120),
          to: minutes(60),
          unit: bikes.units[0],
        },
      ],
      {
        customer: who,
      },
    );
    await answer(pickUp(staff(shop), shop, done.orderId));
    expect(count(), "out, not returned yet").toBe(0);
    await answer(
      returnRental(staff(shop), shop, done.orderId, done.rentalIds[0]),
    );
    expect(count()).toBe(1);
    // Reserved only: no.
    await order(
      shop,
      [
        {
          product: bikes.id,
          from: minutes(60 * 700),
          to: minutes(60 * 710),
          unit: bikes.units[1],
        },
      ],
      {
        customer: who,
      },
    );
    expect(count()).toBe(1);
    // A cancelled order with a returned rental (cancelled by hand after): no.
    const second = await order(
      shop,
      [
        {
          product: bikes.id,
          from: minutes(-120),
          to: minutes(60),
          unit: bikes.units[2],
        },
      ],
      {
        customer: who,
      },
    );
    await answer(pickUp(staff(shop), shop, second.orderId));
    await answer(
      returnRental(staff(shop), shop, second.orderId, second.rentalIds[0]),
    );
    expect(count()).toBe(2);
    sql(
      `update platform.orders set status = 'canceled', canceled_at = now(), cancelled_by = 'shop', cancel_reason = 'other' where id = '${second.orderId}';`,
    );
    expect(count()).toBe(1);
    // Another customer's: not theirs. And the order page says the same.
    const view = (await orderView(
      staff(shop),
      shop,
      done.orderId,
    )) as unknown as { customer: { completed_rentals: number } };
    expect(view.customer.completed_rentals).toBe(1);
  });
});

// ------------------------------------------------------------------ minor 6

describe("a hold that ran out, not swept yet (minor 6)", () => {
  it("is no pickup on the board, no booking at risk and no other order on the hover card", async () => {
    const bikes = await vehicle(shop, 1);
    const held = await order(
      shop,
      [
        {
          product: bikes.id,
          from: minutes(60),
          to: minutes(180),
          unit: bikes.units[0],
        },
      ],
      {
        action: "hold",
      },
    );
    setUnitStatus(bikes.units[0], "maintenance");
    const onBoard = async () =>
      (await todayBoard(staff(shop), shop)).items.some(
        (i) => i.order_id === held.orderId,
      );
    const risky = async () =>
      (await atRisk(staff(shop), shop, held.orderId)).items.length > 0;
    const hover = async () =>
      (
        await productOrders(
          staff(shop),
          shop,
          bikes.id,
          minutes(0),
          minutes(600),
        )
      ).orders.some((o) => o.order_id === held.orderId);
    expect([await onBoard(), await risky(), await hover()]).toEqual([
      true,
      true,
      true,
    ]);
    runOut(held.orderId);
    expect([await onBoard(), await risky(), await hover()]).toEqual([
      false,
      false,
      false,
    ]);
    setUnitStatus(bikes.units[0], "active");
  });
});

// ------------------------------------------------------------------ minor 7

describe("order_history carries the details of a date change, an extension and a swap (minor 7)", () => {
  it("change_dates: old and new dates; extend: the old and new end; swap: the old and new bike", async () => {
    const bikes = await vehicle(shop, 2);
    const from = minutes(60 * 800);
    const to = minutes(60 * 810);
    const b = await order(shop, [
      { product: bikes.id, from, to, unit: bikes.units[0] },
    ]);
    const newFrom = minutes(60 * 801);
    const newTo = minutes(60 * 812);
    const moved = await answer(
      changeDates(staff(shop), shop, b.orderId, {
        priced_as: "booked",
        rentals: [
          {
            rental_id: b.rentalIds[0],
            starts_at: iso(newFrom),
            ends_at: iso(newTo),
          },
        ],
      }),
    );
    expect(moved.ok, JSON.stringify(moved)).toBe(true);

    // An out rental: extended, then swapped.
    const out = await order(shop, [
      {
        product: bikes.id,
        from: minutes(-120),
        to: minutes(60 * 5),
        unit: bikes.units[1],
      },
    ]);
    await answer(pickUp(staff(shop), shop, out.orderId));
    sql(
      `update platform.rentals set picked_up_at = starts_at where order_id = '${out.orderId}';`,
    );
    const was = new Date(
      sql(
        `select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from platform.rentals where id = '${out.rentalIds[0]}';`,
      ).out,
    );
    const longer = new Date(was.getTime() + 3 * 3_600_000);
    const ext = await answer(
      extendRental(staff(shop), shop, out.orderId, out.rentalIds[0], {
        ends_at: iso(longer),
        was_ends_at: iso(was),
        charges: extension(bikes.id, was, longer, 500),
      }),
    );
    expect(ext.ok, JSON.stringify(ext)).toBe(true);
    const other = await vehicle(shop, 1);
    const at = minutes(-2);
    const sw = await answer(
      swapUnit(staff(shop), shop, out.orderId, out.rentalIds[0], {
        unit_id: other.units[0],
        was_unit_id: bikes.units[1],
        at: iso(at),
        charge: swapCharge(other.id, bikes.id, at, longer, 0, 0),
      }),
    );
    expect(sw.ok, JSON.stringify(sw)).toBe(true);

    const h1 = await orderHistory(staff(shop), shop, b.orderId);
    const dates = h1.events.find((e) => e.event === "change_dates")!;
    expect(dates.detail.rentals).toEqual([
      {
        rental_id: b.rentalIds[0],
        starts_at: expect.any(String),
        ends_at: expect.any(String),
        was_starts_at: expect.any(String),
        was_ends_at: expect.any(String),
      },
    ]);
    const r0 = (dates.detail.rentals as Record<string, string>[])[0];
    expect([
      Date.parse(r0.was_starts_at),
      Date.parse(r0.starts_at),
      Date.parse(r0.ends_at),
    ]).toEqual([from.getTime(), newFrom.getTime(), newTo.getTime()]);

    const h2 = await orderHistory(staff(shop), shop, out.orderId);
    const e = h2.events.find((x) => x.event === "extend")!;
    expect([
      Date.parse(e.detail.was_ends_at as string),
      Date.parse(e.detail.ends_at as string),
    ]).toEqual([was.getTime(), longer.getTime()]);
    const s = h2.events.find((x) => x.event === "swap")!;
    const plate = (u: string) =>
      sql(`select plate from platform.units where id = '${u}';`).out;
    expect(s.detail).toMatchObject({
      from_plate: plate(bikes.units[1]),
      to_plate: plate(other.units[0]),
      from_product: expect.any(String),
      to_product: expect.any(String),
    });
    expect(Date.parse(s.detail.at as string)).toBe(at.getTime());
    // Still nothing raw: no unit or reservation ids, no charge ids.
    for (const key of [
      "from_unit_id",
      "to_unit_id",
      "from_reservation_id",
      "charge_id",
      "closed_line_ids",
    ])
      expect(s.detail, key).not.toHaveProperty(key);
  });
});

// keep the imports honest
void cancel;
void read;
