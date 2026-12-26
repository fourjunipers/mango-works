/**
 * Phase 3, stage 6: the review of PR 102 (Fable, 1 Dec 2026) and Mark's
 * money rules of the same day, one call at a time.
 *
 *   MUST 2   extend_rental after an extra was returned on its own
 *   MUST 3   edit_return_time: a refund off the late charge never leaves a
 *            difference behind
 *   MUST 4   "no charge" is a charge of 0, for an early return and a swap
 *   Mark 5   a swap on a long rental re-prices the later periods
 *   SHOULD 8 one rule for money on the late charge (credit_applied is not)
 *   SHOULD 9 swap_rental_unit answers refund_due
 *   SHOULD 11 the test gaps: extras through extend, swap and early return;
 *            revert after an edit that moved money; credit lines refused
 *            before the return and above 0; write-offs larger than the
 *            order's money
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { laterMonthsOf } from "@mango/booking/rental-changes";
import { readStoredCharges } from "@/lib/order-data";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import { brokenInvariants, money, serverPays } from "./ledger";
import { chargesOf, creditLine, plainCharge, saveOrder } from "./order-edits";
import {
  answer,
  cancel,
  lateCharge,
  minutes,
  order,
  // Also hands over a booking whose time is over, for the late returns here.
  pickUpEnded as pickUp,
  returnRental,
  revertReturn,
  setStaff,
  vehicle,
} from "./order-status";
import {
  charge,
  creditOf,
  earlyCharge,
  editReturnTime,
  extendRental,
  extension,
  gear,
  linesOf,
  longRental,
  periodOf,
  rentalReservations,
  returnEarly,
  swapCharge,
  swapUnit,
} from "./rental-changes";

/** The order's charge rules the differences carry: the default rules (issue 252). */
const ORDER_RULES = {
  version: 1,
  day_counting: "periods_24h",
  grace_minutes: 0,
  late_hourly: false,
} as const;

let shop: TestTenant;
const day = (n: number) => minutes(n * 24 * 60);
const staff = () => shop.members.staff.db;
const t = (d: Date) => d.toISOString();

beforeAll(async () => {
  shop = await createTenant("rental-review");
});
afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});

/** A vehicle and a helmet with it, both out since they began. */
async function withExtra(from: number, to: number, charged = 3000) {
  const bike = await vehicle(shop);
  const helmet = await gear(shop);
  // The clock is read once: the helmet must end with its bike to the
  // millisecond. Two minutes(to) calls a millisecond apart gave the helmet
  // a later end, and extend_rental then rightly left it out (CI run 350).
  const starts = minutes(from);
  const ends = minutes(to);
  const b = await order(
    shop,
    [
      {
        product: bike.id,
        from: starts,
        to: ends,
        unit: bike.units[0],
      },
      {
        product: helmet,
        from: starts,
        to: ends,
        parent: 0,
        type: "gear",
      },
    ],
    { charge: charged },
  );
  expect((await answer(pickUp(staff(), shop, b.orderId))).ok).toBe(true);
  const ids = sql(`
    update platform.rentals set picked_up_at = starts_at where order_id = '${b.orderId}';
    select (select id::text from platform.rentals where order_id = '${b.orderId}' and parent_rental_id is null)
      || ',' || (select id::text from platform.rentals where order_id = '${b.orderId}' and parent_rental_id is not null)
      || ',' || (select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from platform.rentals where order_id = '${b.orderId}' and parent_rental_id is null);`)
    .out.split("\n")
    .pop()!
    .split(",");
  // The scene the tests mean: the helmet ends with its bike.
  expect(
    sql(
      `select count(distinct ends_at) from platform.rentals where order_id = '${b.orderId}';`,
    ).out,
  ).toBe("1");
  return {
    bike,
    helmet,
    orderId: b.orderId,
    main: ids[0],
    extra: ids[1],
    endsAt: new Date(ids[2]),
  };
}

/** An out rental picked up when it began. */
async function outRental(
  from: number,
  to: number,
  bike?: { id: string; units: string[] },
  charged = 3000,
) {
  const v = bike ?? (await vehicle(shop));
  const b = await order(
    shop,
    [{ product: v.id, from: minutes(from), to: minutes(to), unit: v.units[0] }],
    {
      charge: charged,
    },
  );
  await answer(pickUp(staff(), shop, b.orderId));
  const ends = sql(`
    update platform.rentals set picked_up_at = starts_at where order_id = '${b.orderId}';
    select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') from platform.rentals where id = '${b.rentalIds[0]}';`).out;
  return { bike: v, ...b, endsAt: new Date(ends.split("\n").pop()!) };
}

const endOf = (rentalId: string) =>
  sql(
    `select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from platform.rentals where id = '${rentalId}';`,
  ).out;

describe("extras (MUST 2, SHOULD 11)", () => {
  it("MUST 2: an extra returned on its own stays as it is; the vehicle is extended", async () => {
    const s = await withExtra(-120, 3 * 24 * 60);
    expect(
      (await answer(returnRental(staff(), shop, s.orderId, s.extra))).ok,
    ).toBe(true);
    const to = day(5);
    const done = await answer(
      extendRental(staff(), shop, s.orderId, s.main, {
        ends_at: t(to),
        was_ends_at: t(s.endsAt),
        charges: extension(s.bike.id, s.endsAt, to, 500),
      }),
    );
    expect(done, JSON.stringify(done)).toMatchObject({
      ok: true,
      rental_ids: [s.main],
    });
    expect(endOf(s.main)).toBe(t(to));
    expect(endOf(s.extra)).toBe(t(s.endsAt));
  });

  it("an extra still out is extended with its vehicle, its block too", async () => {
    const s = await withExtra(-120, 3 * 24 * 60);
    const to = day(4);
    const done = await answer(
      extendRental(staff(), shop, s.orderId, s.main, {
        ends_at: t(to),
        was_ends_at: t(s.endsAt),
        charges: extension(s.bike.id, s.endsAt, to, 400),
      }),
    );
    expect(done).toMatchObject({ ok: true, rental_ids: [s.main, s.extra] });
    expect(endOf(s.extra)).toBe(t(to));
    expect(
      sql(
        `select count(*) from platform.reservations r where r.rental_id = '${s.extra}' and r.state = 'out' and r.ends_at = '${t(to)}'::timestamptz;`,
      ).out,
    ).toBe("1");
  });

  it("a swap re-parents the extra's reservation to the new bike's", async () => {
    const s = await withExtra(-24 * 60, 10 * 24 * 60);
    const b = await vehicle(shop);
    const at = new Date(Date.now() - 1000);
    const done = await answer(
      swapUnit(staff(), shop, s.orderId, s.main, {
        unit_id: b.units[0],
        was_unit_id: s.bike.units[0],
        at: t(at),
        charge: swapCharge(b.id, s.bike.id, at, s.endsAt, 1500, 1500, {
          option: "no_charge",
        }),
      }),
    );
    expect(done.ok, JSON.stringify(done)).toBe(true);
    expect(
      sql(
        `select (r.parent_id = '${done.reservation_id}')::text from platform.reservations r where r.rental_id = '${s.extra}' and r.state = 'out';`,
      ).out,
    ).toBe("true");
  });

  it("an early return closes the extra's lines too", async () => {
    const s = await withExtra(-24 * 60, 10 * 24 * 60);
    const at = new Date(Date.now() - 1000);
    expect(
      await answer(
        returnEarly(staff(), shop, s.orderId, s.main, {
          returned_at: t(at),
          charge: earlyCharge(s.bike.id, at, s.endsAt, 2000),
        }),
      ),
    ).toMatchObject({ ok: true });
    expect(
      sql(
        `select string_agg((closed_at = '${t(at)}'::timestamptz)::text, ',') from platform.order_lines where order_id = '${s.orderId}' and kind in ('period', 'extra');`,
      ).out,
    ).toBe("true,true");
  });
});

describe("edit_return_time (MUST 3, SHOULD 8, SHOULD 11)", () => {
  const difference = (productId: string, amount: number) =>
    charge("difference", [
      amount > 0
        ? {
            rental: 0,
            kind: "period",
            product_id: productId,
            product_type: "vehicle",
            amount,
          }
        : {
            rental: 0,
            kind: "credit",
            product_id: productId,
            product_type: "vehicle",
            amount,
          },
    ]);

  it("MUST 3: late 500 paid, edited later (+150), the 500 refunded off the late charge, edited to on time: nothing owed for lateness", async () => {
    const r = await outRental(-600, -240, undefined, 1000);
    await serverPays(shop, r.orderId, 1000);
    const at = new Date(Date.now() - 60_000);
    const back = await answer(
      returnRental(staff(), shop, r.orderId, r.rentalIds[0], {
        returned_at: t(at),
        late_charge: lateCharge(
          [{ index: 0, productId: r.bike.id, endsAt: r.endsAt }],
          at,
          500,
        ),
      }),
    );
    const late = await serverPays(shop, r.orderId, 500);
    const later = new Date(at.getTime() + 30_000);
    expect(
      await answer(
        editReturnTime(staff(), shop, r.orderId, r.rentalIds[0], {
          returned_at: t(later),
          was_returned_at: t(at),
          reason: "later",
          late_charge: lateCharge(
            [{ index: 0, productId: r.bike.id, endsAt: r.endsAt }],
            later,
            650,
          ),
          difference: difference(r.bike.id, 150),
        }),
      ),
    ).toMatchObject({ ok: true, with_money: true });
    const refund = await shop.members.owner.db.rpc("record_refund", {
      p_tenant_id: shop.id,
      p_refund: {
        order_id: r.orderId,
        amount: 500,
        method: "cash",
        payment_id: late.payment_id,
        charge_id: back.charge_id,
        idempotency_key: crypto.randomUUID(),
      },
    } as never);
    expect(
      (refund.data as unknown as { ok: boolean }).ok,
      JSON.stringify(refund),
    ).toBe(true);
    // Before the booked end: on time with no grace (charge rules CR2).
    const onTime = new Date(r.endsAt.getTime() - 30 * 60_000);
    const ask = (diff?: unknown) =>
      editReturnTime(staff(), shop, r.orderId, r.rentalIds[0], {
        returned_at: t(onTime),
        was_returned_at: t(later),
        reason: "on time after all",
        ...(diff ? { difference: diff } : {}),
      });
    // The difference path, whatever the late charge holds now.
    expect(await answer(ask())).toMatchObject({
      ok: false,
      reason: "difference_needed",
      amount: -650,
    });
    expect(await answer(ask(difference(r.bike.id, -650)))).toMatchObject({
      ok: true,
      with_money: true,
    });
    const m = await money(shop, r.orderId);
    expect([m.balance, m.open, m.credit]).toEqual([0, 0, 0]);
    // SHOULD 11: a return edited with money moved can't be reverted.
    setStaff(shop, "staff_can_revert", true);
    expect(
      await answer(revertReturn(staff(), shop, r.orderId, r.rentalIds[0])),
    ).toMatchObject({
      ok: false,
      reason: "charge_has_money",
    });
    setStaff(shop, "staff_can_revert", false);
    expect(brokenInvariants(shop)).toEqual([]);
  });

  it("SHOULD 8: a late charge paid only by a credit charge holds no money: the edit voids it, and the return can still be reverted", async () => {
    const r = await outRental(-600, -240, undefined, 1000);
    await serverPays(shop, r.orderId, 1000);
    // A credit charge of 500 on the order, then the late charge takes it.
    expect(
      (
        await answer(
          saveOrder(staff(), shop, r.orderId, {
            charges: [
              plainCharge("difference", [creditLine(0, r.bike.id, 500)]),
            ],
          }),
        )
      ).ok,
    ).toBe(true);
    const at = new Date(Date.now() - 60_000);
    await answer(
      returnRental(staff(), shop, r.orderId, r.rentalIds[0], {
        returned_at: t(at),
        late_charge: lateCharge(
          [{ index: 0, productId: r.bike.id, endsAt: r.endsAt }],
          at,
          500,
        ),
      }),
    );
    expect((await money(shop, r.orderId)).credit).toBe(0);
    // Before the booked end: on time with no grace (charge rules CR2).
    const onTime = new Date(r.endsAt.getTime() - 30 * 60_000);
    expect(
      await answer(
        editReturnTime(staff(), shop, r.orderId, r.rentalIds[0], {
          returned_at: t(onTime),
          was_returned_at: t(at),
          reason: "mistake",
        }),
      ),
    ).toMatchObject({ ok: true, with_money: false });
    expect((await money(shop, r.orderId)).credit).toBe(500);
    setStaff(shop, "staff_can_revert", true);
    expect(
      await answer(revertReturn(staff(), shop, r.orderId, r.rentalIds[0])),
    ).toMatchObject({ ok: true });
    setStaff(shop, "staff_can_revert", false);
    expect(brokenInvariants(shop)).toEqual([]);
  });
});

describe("no charge is 0 (MUST 4), refund_due (SHOULD 9), credit lines (SHOULD 11)", () => {
  it("MUST 4: an early return labelled no charge with a credit is refused", async () => {
    const r = await outRental(-24 * 60, 10 * 24 * 60);
    const at = new Date(Date.now() - 1000);
    const bad = await returnEarly(staff(), shop, r.orderId, r.rentalIds[0], {
      returned_at: t(at),
      charge: earlyCharge(r.bike.id, at, r.endsAt, 2700, "no_charge"),
    });
    expect(bad.error?.message).toBe("invalid_charge");
    expect(rentalReservations(r.rentalIds[0])).toBe(`out:${r.bike.units[0]}`);
  });

  it("MUST 4: a swap to a cheaper bike labelled no charge with a credit is refused; credit and refund are taken", async () => {
    const a = await vehicle(shop);
    const b = await vehicle(shop);
    const s = await outRental(-24 * 60, 10 * 24 * 60, a);
    await serverPays(shop, s.orderId, 3000);
    const at = new Date(Date.now() - 1000);
    const ask = (leftover: string) =>
      swapUnit(staff(), shop, s.orderId, s.rentalIds[0], {
        unit_id: b.units[0],
        was_unit_id: a.units[0],
        at: t(at),
        charge: swapCharge(b.id, a.id, at, s.endsAt, 1000, 1500, {
          option: "remainder",
          leftover,
        }),
      });
    expect((await ask("no_charge")).error?.message).toBe("invalid_charge");
    // No charge on a dearer bike (a charge above 0) is refused too: no
    // charge means 0.
    expect(
      (
        await swapUnit(staff(), shop, s.orderId, s.rentalIds[0], {
          unit_id: b.units[0],
          was_unit_id: a.units[0],
          at: t(at),
          charge: swapCharge(b.id, a.id, at, s.endsAt, 1800, 1500, {
            option: "remainder",
            leftover: "no_charge",
          }),
        })
      ).error?.message,
    ).toBe("invalid_charge");
    // SHOULD 9: a refund leaves refund_due, as an early return does.
    expect(await answer(ask("refund"))).toMatchObject({
      ok: true,
      refund_due: 500,
    });
    expect((await money(shop, s.orderId)).credit).toBe(500);
  });

  it("an early-return credit line from before the return, and a credit line above 0, are refused", async () => {
    const r = await outRental(-24 * 60, 10 * 24 * 60);
    const at = new Date(Date.now() - 1000);
    const early = charge(
      "early_return",
      [
        creditOf(
          0,
          r.bike.id,
          new Date(at.getTime() - 3_600_000),
          r.endsAt,
          100,
        ),
      ],
      {},
      {
        rental_change: { leftover: "credit" },
      },
    );
    expect(
      (
        await returnEarly(staff(), shop, r.orderId, r.rentalIds[0], {
          returned_at: t(at),
          charge: early,
        })
      ).error?.message,
    ).toBe("invalid_charge");
    const above = charge(
      "early_return",
      [{ ...creditOf(0, r.bike.id, at, r.endsAt, 100), amount: 100 }],
      {},
      {
        rental_change: { leftover: "credit" },
      },
    );
    expect(
      (
        await returnEarly(staff(), shop, r.orderId, r.rentalIds[0], {
          returned_at: t(at),
          charge: above,
        })
      ).error?.message,
    ).toBe("invalid_charge");
    expect(rentalReservations(r.rentalIds[0])).toBe(`out:${r.bike.units[0]}`);
  });
});

describe("a write-off larger than the order's money (SHOULD 11)", () => {
  it("the cancel leaves that credit charge open, the books agree, and the customer's credit is the money paid", async () => {
    const bike = await vehicle(shop);
    const b = await order(
      shop,
      [{ product: bike.id, from: day(300), to: day(301) }],
      { charge: 1000 },
    );
    await serverPays(shop, b.orderId, 1000);
    await answer(
      saveOrder(staff(), shop, b.orderId, {
        charges: [plainCharge("difference", [creditLine(0, bike.id, 1500)])],
      }),
    );
    const written = await shop.members.owner.db.rpc("write_off_credit", {
      p_tenant_id: shop.id,
      p_order_id: b.orderId,
      p_note: "kept",
    } as never);
    expect(
      (written.data as unknown as { ok: boolean }).ok,
      JSON.stringify(written),
    ).toBe(true);
    expect(
      (
        await answer(
          cancel(staff(), shop, b.orderId, "customer", "customer_request"),
        )
      ).ok,
    ).toBe(true);
    expect(chargesOf(b.orderId).map((c) => [c.status, c.total])).toEqual([
      ["void", 1000],
      ["open", -1500],
    ]);
    const m = await money(shop, b.orderId);
    expect([m.balance, m.open, m.credit]).toEqual([-1000, 0, 1000]);
    expect(brokenInvariants(shop)).toEqual([]);
  });
});

describe("a swap on a long rental re-prices the later periods (Mark, 1 Dec 2026)", () => {
  const span = 30 * 24 * 60 * 60_000;
  /** Three monthly periods, ฿3,000 each, the first having begun `daysIn` days ago. */
  async function threeMonths(daysIn: number) {
    const old = await vehicle(shop);
    const dear = await vehicle(shop);
    const start = new Date(Date.now() - daysIn * 86_400_000);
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
    return { old, dear, bounds, ...r };
  }
  const swap = (
    s: Awaited<ReturnType<typeof threeMonths>>,
    periodEnd: Date,
    more: Record<string, unknown>,
  ) => {
    const at = new Date(Date.now() - 1000);
    return swapUnit(staff(), shop, s.orderId, s.rentalId, {
      unit_id: s.dear.units[0],
      was_unit_id: s.old.units[0],
      at: t(at),
      charge: swapCharge(s.dear.id, s.old.id, at, periodEnd, 4000, 2000),
      ...more,
    });
  };
  const newPeriod = (productId: string, from: Date, to: Date, amount: number) =>
    charge("period", [periodOf(0, productId, from, to, amount)], {
      due_at: t(from),
    });
  const seen = (orderId: string, ids: string[]) =>
    chargesOf(orderId)
      .filter((c) => ids.includes(c.id))
      .map((c) => ({ charge_id: c.id, allocated: c.allocated }));

  it("day 10 of month 1: months 2 and 3 (no money on them) are voided and re-issued at the new bike's ฿6,000", async () => {
    const s = await threeMonths(10);
    const [, m2, m3] = s.chargeIds;
    // Named wrongly, or not re-issued: refused, nothing changed.
    expect(
      await answer(swap(s, s.bounds[1], { replace: seen(s.orderId, [m2]) })),
    ).toMatchObject({
      reason: "charges_changed",
    });
    expect(
      await answer(
        swap(s, s.bounds[1], { replace: seen(s.orderId, [m2, m3]) }),
      ),
    ).toMatchObject({
      reason: "later_periods_needed",
    });
    const done = await answer(
      swap(s, s.bounds[1], {
        replace: seen(s.orderId, [m2, m3]),
        charges: [
          newPeriod(s.dear.id, s.bounds[1], s.bounds[2], 6000),
          newPeriod(s.dear.id, s.bounds[2], s.bounds[3], 6000),
        ],
      }),
    );
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
    expect(
      chargesOf(s.orderId)
        .map((c) => [c.kind, c.status, c.total].join(" "))
        .sort(),
    ).toEqual(
      [
        "booking open 3000",
        "period void 3000",
        "period void 3000",
        "swap open 2000",
        "period open 6000",
        "period open 6000",
      ].sort(),
    );
    expect(
      sql(
        `select string_agg(product_id::text, ',' order by due_at) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${s.orderId}' and c.kind = 'period' and c.status = 'open';`,
      ).out,
    ).toBe(`${s.dear.id},${s.dear.id}`);
    expect(brokenInvariants(shop)).toEqual([]);
  });

  it("in month 2 of 3: month 2 split per ⚑ 1, month 3 re-issued", async () => {
    const s = await threeMonths(40);
    const [, , m3] = s.chargeIds;
    const done = await answer(
      swap(s, s.bounds[2], {
        replace: seen(s.orderId, [m3]),
        charges: [newPeriod(s.dear.id, s.bounds[2], s.bounds[3], 6000)],
      }),
    );
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
    expect(linesOf(s.orderId).split(",").sort()).toEqual(
      [
        "period 3000",
        "period 3000 closed",
        "period 3000",
        "period 4000",
        "credit -2000",
        "period 6000",
      ].sort(),
    );
    expect(
      sql(`select status from platform.order_charges where id = '${m3}';`).out,
    ).toBe("void");
    expect(
      chargesOf(s.orderId).filter((c) => c.status === "void"),
    ).toHaveLength(1);
  });

  /**
   * The later months as the app sends them (laterMonthsOf(), issue 143):
   * each month's difference bills the new bike's line and takes back the
   * old line exactly.
   */
  async function laterMonths(s: Awaited<ReturnType<typeof threeMonths>>, amount: number) {
    const stored = await readStoredCharges(shop.id, s.orderId, staff() as never);
    const from = s.bounds[1];
    return laterMonthsOf({
      charges: stored.filter((c) =>
        c.lines.some(
          (l) =>
            l.rental_id === s.rentalId &&
            l.period_start !== null &&
            Date.parse(l.period_start) >= from.getTime(),
        ),
      ),
      own: [s.rentalId],
      from: t(from),
      months: [1, 2].map((i) => ({
        start: t(s.bounds[i]),
        end: t(s.bounds[i + 1]),
        // The order's rules, as every quote snapshotQuote() makes carries them (issue 264).
        next: ((quoted) => ({ ...quoted, snapshot: { ...quoted.snapshot, charge_rules: ORDER_RULES } }))(
          newPeriod(s.dear.id, s.bounds[i], s.bounds[i + 1], amount),
        ) as never,
      })),
      rentalIndex: () => 0,
      pricedAt: new Date().toISOString(),
      chargeRules: ORDER_RULES,
    });
  }

  it("with money paid on month 3: the paid charge is kept (its line closed) and a difference stands beside it", async () => {
    const s = await threeMonths(10);
    const [, m2, m3] = s.chargeIds;
    await serverPays(shop, s.orderId, 9000);
    const later = await laterMonths(s, 6000);
    expect(later.replace.map((r) => r.charge_id).sort()).toEqual([m2, m3].sort());
    const done = await answer(
      swap(s, s.bounds[1], {
        replace: seen(s.orderId, [m2, m3]),
        charges: later.charges,
      }),
    );
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
    const charges = chargesOf(s.orderId);
    expect(
      charges
        .filter((c) => c.kind === "period")
        .map((c) => [c.status, c.allocated]),
    ).toEqual([
      ["open", 3000],
      ["open", 3000],
    ]);
    expect(
      charges.filter((c) => c.kind === "difference").map((c) => c.total),
    ).toEqual([3000, 3000]);
    expect(
      sql(
        `select count(*) from platform.order_lines l where l.charge_id in ('${m2}', '${m3}') and l.closed_at is not null;`,
      ).out,
    ).toBe("2");
    expect(brokenInvariants(shop)).toEqual([]);
  });

  it("a pin (issue 143): the old hand-built shape, each month's difference one ฿3,000 period line with nothing taken back, is refused charges_changed with nothing written", async () => {
    const s = await threeMonths(10);
    const [, m2, m3] = s.chargeIds;
    await serverPays(shop, s.orderId, 9000);
    const before = { charges: chargesOf(s.orderId), lines: linesOf(s.orderId) };
    const refused = await answer(
      swap(s, s.bounds[1], {
        replace: seen(s.orderId, [m2, m3]),
        charges: [
          charge("difference", [
            periodOf(0, s.dear.id, s.bounds[1], s.bounds[2], 3000),
          ]),
          charge("difference", [
            periodOf(0, s.dear.id, s.bounds[2], s.bounds[3], 3000),
          ]),
        ],
      }),
    );
    expect(refused).toMatchObject({ reason: "charges_changed" });
    expect({ charges: chargesOf(s.orderId), lines: linesOf(s.orderId) }).toEqual(before);
    expect(brokenInvariants(shop)).toEqual([]);
  });
});

describe("re-check of PR 102: a swap on a long rental bills each month once", () => {
  const span = 30 * 24 * 60 * 60_000;
  async function three(paid: number) {
    const old = await vehicle(shop);
    const other = await vehicle(shop);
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
    if (paid) await serverPays(shop, r.orderId, paid);
    return { old, other, bounds, ...r };
  }
  const seen = (orderId: string, ids: string[]) =>
    chargesOf(orderId)
      .filter((c) => ids.includes(c.id))
      .map((c) => ({ charge_id: c.id, allocated: c.allocated }));
  const month = (productId: string, from: Date, to: Date, amount: number) =>
    charge("period", [periodOf(0, productId, from, to, amount)], {
      due_at: t(from),
    });
  const swapIn = (
    s: Awaited<ReturnType<typeof three>>,
    newAmount: number,
    credit: number,
    later: number,
    more: Record<string, unknown> = {},
    leftover?: string,
  ) => {
    const at = new Date(Date.now() - 1000);
    const [, m2, m3] = s.chargeIds;
    return swapUnit(staff(), shop, s.orderId, s.rentalId, {
      unit_id: s.other.units[0],
      was_unit_id: s.old.units[0],
      at: t(at),
      charge: swapCharge(
        s.other.id,
        s.old.id,
        at,
        s.bounds[1],
        newAmount,
        credit,
        leftover ? { option: "remainder", leftover } : { option: "remainder" },
      ),
      replace: seen(s.orderId, [m2, m3]),
      charges: [
        month(s.other.id, s.bounds[1], s.bounds[2], later),
        month(s.other.id, s.bounds[2], s.bounds[3], later),
      ],
      ...more,
    });
  };
  const owed = async (orderId: string) => {
    const m = await money(shop, orderId);
    return m.balance;
  };

  for (const [what, paid, leftover, expected] of [
    ["a cheaper bike, month 1 paid: owes ฿3,500", 3000, "credit", 3500],
    [
      "a cheaper bike, month 1 paid, the rest refunded: owes ฿3,500",
      3000,
      "refund",
      3500,
    ],
    ["a cheaper bike, nothing paid: owes ฿6,500", 0, "credit", 6500],
  ] as const) {
    it(what, async () => {
      const s = await three(paid);
      const done = await answer(swapIn(s, 1000, 1500, 2000, {}, leftover));
      expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
      expect(await owed(s.orderId)).toBe(expected);
      // The old months 2 and 3 are void; only the new ones bill them.
      expect(
        chargesOf(s.orderId)
          .filter((c) => c.kind === "period" && c.status === "open")
          .map((c) => c.total),
      ).toEqual([2000, 2000]);
      expect(brokenInvariants(shop)).toEqual([]);
    });
  }

  it("a dearer bike, month 1 paid: owes ฿14,000 (3,000 + 2,000 + 6,000 + 6,000 less 3,000)", async () => {
    const s = await three(3000);
    expect(await answer(swapIn(s, 4000, 2000, 6000))).toMatchObject({
      ok: true,
    });
    expect(await owed(s.orderId)).toBe(14000);
    expect(brokenInvariants(shop)).toEqual([]);
  });

  it("replace is held to the money on each charge: read, a payment lands, then the swap: charges_changed, nothing changed", async () => {
    const s = await three(0);
    const [, m2, m3] = s.chargeIds;
    const stale = seen(s.orderId, [m2, m3]);
    await serverPays(shop, s.orderId, 6000);
    const refused = await answer(
      swapIn(s, 4000, 2000, 6000, { replace: stale }),
    );
    expect(refused).toMatchObject({ ok: false, reason: "charges_changed" });
    expect(rentalReservations(s.rentalId)).toBe(`out:${s.old.units[0]}`);
    expect(chargesOf(s.orderId).map((c) => c.status)).toEqual([
      "open",
      "open",
      "open",
    ]);
  });

  it("a new period charge not due at its start is refused", async () => {
    const s = await three(0);
    const late = {
      ...month(s.other.id, s.bounds[1], s.bounds[2], 6000),
      due_at: t(new Date(s.bounds[1].getTime() + 86_400_000)),
    };
    const bad = await swapIn(s, 4000, 2000, 6000, {
      charges: [late, month(s.other.id, s.bounds[2], s.bounds[3], 6000)],
    });
    expect(bad.error?.message).toBe("invalid_charge");
    expect(rentalReservations(s.rentalId)).toBe(`out:${s.old.units[0]}`);
  });

  it("charges with no later period to replace are refused (a short rental)", async () => {
    const a = await vehicle(shop);
    const b = await vehicle(shop);
    const start = new Date(Date.now() - 86_400_000);
    const bounds = [start, new Date(start.getTime() + 10 * 86_400_000)];
    const r = await longRental(shop, a.id, a.units[0], bounds, [3000]);
    const at = new Date(Date.now() - 1000);
    const extraFrom = new Date(bounds[1].getTime() + 86_400_000);
    const refused = await answer(
      swapUnit(staff(), shop, r.orderId, r.rentalId, {
        unit_id: b.units[0],
        was_unit_id: a.units[0],
        at: t(at),
        charge: swapCharge(b.id, a.id, at, bounds[1], 1800, 1500),
        replace: [],
        charges: [
          month(
            b.id,
            extraFrom,
            new Date(extraFrom.getTime() + 86_400_000),
            9999,
          ),
        ],
      }),
    );
    expect(refused).toMatchObject({ ok: false, reason: "no_later_periods" });
    expect(chargesOf(r.orderId)).toHaveLength(1);
  });

  it("a credit line above 0 is refused by store_charges (a swap whose other checks pass)", async () => {
    const a = await vehicle(shop);
    const b = await vehicle(shop);
    const r = await outRental(-24 * 60, 10 * 24 * 60, a);
    const at = new Date(Date.now() - 1000);
    const lines = [
      periodOf(0, b.id, at, r.endsAt, 1800),
      { ...creditOf(0, a.id, at, r.endsAt, 100), amount: 100 },
    ];
    const bad = await swapUnit(staff(), shop, r.orderId, r.rentalIds[0], {
      unit_id: b.units[0],
      was_unit_id: a.units[0],
      at: t(at),
      charge: charge(
        "swap",
        lines,
        {},
        { rental_change: { option: "remainder" } },
      ),
    });
    expect(bad.error?.message).toBe("invalid_charge");
    expect(rentalReservations(r.rentalIds[0])).toBe(`out:${a.units[0]}`);
  });
});
