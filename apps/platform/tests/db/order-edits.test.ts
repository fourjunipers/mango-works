/**
 * Phase 3, stage 5: order edits, add to order, coupon swap (migration
 * 20261202000100; docs/phase-3-plan.md §8 row 5, §5.2, §6.3, §6.4, and the
 * §14 items given to stage 5). The races are in order-edits-races.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTenant,
  deleteTenant,
  sql,
  type TestTenant,
} from "./helpers";
import { brokenInvariants, money, serverPays } from "./ledger";
import {
  addToOrder,
  asSeen,
  blockWith,
  cancelRental,
  changeDates,
  chargesOf,
  confirmOrder,
  creditLine,
  holdOrder,
  liveReservation,
  periodLine,
  plainCharge,
  rentalStatus,
  restoreOrder,
  saveOrder,
  swapCoupon,
  unitsOf,
  unreserveOrder,
} from "./order-edits";
import {
  answer,
  cancel,
  customer,
  minutes,
  name,
  order,
  pickUp,
  reservationStates,
  returnRental,
  revertReturn,
  runOut,
  service,
  setStaff,
  stateOf,
  statusOf,
  vehicle,
} from "./order-status";

let shop: TestTenant;
const day = (n: number) => minutes(n * 24 * 60);

beforeAll(async () => {
  shop = await createTenant("order-edits");
});

afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});

/** A coupon saved by the owner, with "Accept coupons" on. */
async function coupon(over: Record<string, unknown> = {}) {
  const on = await shop.members.owner.db.rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: { coupons_enabled: true } as never,
  });
  if (on.error) throw new Error(on.error.message);
  const { data, error } = await shop.members.owner.db.rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: {
      code: name("CPN").replace(/[^A-Za-z0-9]/g, "").toUpperCase(),
      kind: "percent",
      percent_bp: 1000,
      channels: ["staff", "booking_page", "marketplace"],
      ...over,
    },
  } as never);
  if (error) throw new Error(error.message);
  return (data as unknown as { id: string }).id;
}

const liveUses = (couponId: string) =>
  sql(
    `select count(*) from platform.coupon_redemptions where coupon_id = '${couponId}' and released_at is null;`,
  ).out;

describe("store_charges (§14): difference charges and credits", () => {
  it("a credit's rate groups are negative and add up to its total with what is not taxable; anything else is refused", async () => {
    const bike = await vehicle(shop);
    const b = await order(shop, [{ product: bike.id, from: day(3), to: day(4) }], {
      charge: 1000,
    });
    await serverPays(shop, b.orderId, 1000);
    const base = {
      kind: "difference",
      priced_at: new Date().toISOString(),
      lines: [creditLine(0, bike.id, 535)],
    };
    const send = (charge: Record<string, unknown>) =>
      saveOrder(shop.members.staff.db, shop, b.orderId, { charges: [charge] });
    // −535: −107 at 7% (net −100, VAT −7) and −428 not taxable.
    const good = {
      ...base,
      total: -535,
      tax_total: -7,
      rate_groups: [{ rate_bp: 700, gross: -107, net: -100, vat: -7 }],
      snapshot: { non_taxable: -428 },
      lines: [{ ...creditLine(0, bike.id, 535), tax_amount: -7 }],
    };
    for (const bad of [
      // A group of the wrong sign.
      { ...good, rate_groups: [{ rate_bp: 700, gross: 107, net: 100, vat: 7 }], tax_total: 7 },
      // A part with the other sign inside a group.
      { ...good, rate_groups: [{ rate_bp: 700, gross: -107, net: -114, vat: 7 }], tax_total: 7 },
      // A group against the credit's sign, balanced by another so the sums and
      // the VAT's sign still hold: only the group's own check refuses it.
      {
        ...good,
        rate_groups: [
          { rate_bp: 700, gross: -214, net: -200, vat: -14 },
          { rate_bp: 1000, gross: 107, net: 100, vat: 7 },
        ],
      },
      // A group whose parts pull apart while every sum still holds.
      {
        ...good,
        rate_groups: [
          { rate_bp: 700, gross: -107, net: -114, vat: 7 },
          { rate_bp: 1000, gross: -14, net: 0, vat: -14 },
        ],
        snapshot: { non_taxable: -414 },
      },
      // What is not taxable of the other sign.
      { ...good, total: 321, snapshot: { non_taxable: 428 } },
      // A deposit on a difference.
      { ...good, deposit: 100 },
      // A difference of nothing.
      { ...base, total: 0, tax_total: 0, rate_groups: [], snapshot: { non_taxable: 0 }, lines: [] },
    ]) {
      const { error } = await send(bad);
      expect(error?.message, JSON.stringify(bad)).toBe("invalid_charge");
    }
    // A credit line on a charge that is not a difference.
    const { error } = await send({
      ...plainCharge("booking", [periodLine(0, bike.id, day(3), day(4), 100)]),
      lines: [creditLine(0, bike.id, 0)],
      total: 0,
      snapshot: { non_taxable: 0 },
    });
    expect(error?.message).toBe("invalid_charge");
    expect(await answer(send(good))).toMatchObject({ ok: true });
    const credit = chargesOf(b.orderId).find((c) => c.kind === "difference")!;
    expect(credit.total).toBe(-535);
    // Nothing open beside it: it is the order's credit.
    expect((await money(shop, b.orderId)).credit).toBe(535);
  });
});

describe("guards on order_charges (§14, review of PR 88)", () => {
  it("a charge's total never changes after it is stored, for any role, the owner of the table too", async () => {
    const bike = await vehicle(shop);
    const b = await order(shop, [{ product: bike.id, from: day(5), to: day(6) }], {
      charge: 700,
    });
    const tried = sql(`update platform.order_charges set total = 1 where id = '${b.chargeId}';`);
    expect(tried.failed).toContain("charge_fixed");
    expect(sql(`update platform.order_charges set tax_total = 0, snapshot = '{}' where id = '${b.chargeId}';`).failed).toContain("charge_fixed");
    // Its status may change (a void, an un-void).
    expect(sql(`update platform.order_charges set status = 'void' where id = '${b.chargeId}';`).failed).toBe("");
    expect(sql(`select voided_at is not null from platform.order_charges where id = '${b.chargeId}';`).out).toBe("t");
    expect(sql(`update platform.order_charges set status = 'open' where id = '${b.chargeId}';`).failed).toBe("");
    expect(sql(`select voided_at is null from platform.order_charges where id = '${b.chargeId}';`).out).toBe("t");
  });

  it("a credit charge that a refund settled can't be voided; one nobody touched can", async () => {
    const bike = await vehicle(shop);
    const b = await order(shop, [{ product: bike.id, from: day(7), to: day(8) }], {
      charge: 1000,
    });
    const paid = await serverPays(shop, b.orderId, 1000);
    const credit = plainCharge("difference", [creditLine(0, bike.id, 300)]);
    await answer(saveOrder(shop.members.staff.db, shop, b.orderId, { charges: [credit] }));
    const creditId = chargesOf(b.orderId).find((c) => c.total < 0)!.id;
    // The credit is left (nothing is open): a refund settles it.
    const refund = await service.rpc("record_refund", {
      p_tenant_id: shop.id,
      p_refund: {
        order_id: b.orderId,
        amount: 300,
        method: "transfer",
        source: "system",
        payment_id: paid.payment_id,
        charge_id: creditId,
        received_at: new Date().toISOString(),
      },
    } as never);
    expect(refund.error).toBeNull();
    expect((refund.data as unknown as { ok: boolean }).ok).toBe(true);
    const tried = sql(`update platform.order_charges set status = 'void' where id = '${creditId}';`);
    expect(tried.failed).toContain("credit_refunded");
    expect(brokenInvariants(shop)).toEqual([]);

    // Another credit charge, untouched: voided like any charge.
    await answer(
      saveOrder(shop.members.staff.db, shop, b.orderId, {
        charges: [plainCharge("difference", [creditLine(0, bike.id, 50)])],
      }),
    );
    const other = chargesOf(b.orderId).find((c) => c.total === -50)!;
    expect(sql(`update platform.order_charges set status = 'void' where id = '${other.id}';`).failed).toBe("");
  });
});

describe("add_to_order (decision 20, M6)", () => {
  it("on a reserved order: the new rental is reserved, its charge an addition, nothing else touched", async () => {
    const bike = await vehicle(shop, 2);
    const b = await order(shop, [{ product: bike.id, from: day(10), to: day(11), unit: bike.units[0] }], {
      charge: 500,
    });
    const added = await answer(
      addToOrder(shop.members.staff.db, shop, b.orderId, {
        lines: [
          {
            product_id: bike.id,
            location_id: shop.locationId,
            starts_at: day(10).toISOString(),
            ends_at: day(11).toISOString(),
            quantity: 1,
          },
        ],
        charges: [plainCharge("addition", [periodLine(1, bike.id, day(10), day(11), 450)])],
      }),
    );
    expect(added).toMatchObject({ ok: true, state: "reserved", status: "booked" });
    const lines = added.lines as { rental_id: string; unit_ids: string[] }[];
    expect(lines).toHaveLength(2);
    expect(lines[1].unit_ids).toEqual([bike.units[1]]);
    expect(reservationStates(b.orderId)).toBe("reserved,reserved");
    expect(chargesOf(b.orderId).map((c) => [c.kind, c.status, c.total])).toEqual([
      ["booking", "open", 500],
      ["addition", "open", 450],
    ]);
    expect(
      sql(`select position from platform.rentals where id = '${lines[1].rental_id}';`).out,
    ).toBe("1");
  });

  it("on a picked-up order: the order reads mixed until the new rental goes out too", async () => {
    const bike = await vehicle(shop, 2);
    const b = await order(shop, [{ product: bike.id, from: minutes(-10), to: day(2), unit: bike.units[0] }]);
    await answer(pickUp(shop.members.staff.db, shop, b.orderId));
    const added = await answer(
      addToOrder(shop.members.staff.db, shop, b.orderId, {
        lines: [
          {
            product_id: bike.id,
            location_id: shop.locationId,
            starts_at: minutes(-5).toISOString(),
            ends_at: day(2).toISOString(),
            quantity: 1,
          },
        ],
      }),
    );
    expect(added).toMatchObject({ ok: true, state: "mixed" });
    await answer(pickUp(shop.members.staff.db, shop, b.orderId));
    expect(stateOf(shop, b.orderId)).toBe("picked_up");
  });

  it("refuses an order that is not booked, a booking charge, and a run past 200 lines", async () => {
    const bike = await vehicle(shop);
    const draft = await order(shop, [{ product: bike.id, from: day(12), to: day(13) }], {
      action: "draft",
    });
    expect(
      await answer(addToOrder(shop.members.staff.db, shop, draft.orderId, { lines: [] })),
    ).toMatchObject({ ok: false, reason: "not_booked" });
    const b = await order(shop, [{ product: bike.id, from: day(14), to: day(15) }]);
    const { error } = await addToOrder(shop.members.staff.db, shop, b.orderId, {
      lines: [],
      charges: [plainCharge("booking", [])],
    });
    expect(error?.message).toBe("invalid_charge");
    // 200 at most on an order, however many calls made it (§14: the cap
    // revisited with add_to_order).
    const service200 = sql(
      `update platform.rentals set position = position where order_id = '${b.orderId}';`,
    );
    expect(service200.failed).toBe("");
    const many = await vehicle(shop, 200);
    const lines = (n: number) =>
      Array.from({ length: n }, () => ({
        product_id: many.id,
        location_id: shop.locationId,
        starts_at: day(16).toISOString(),
        ends_at: day(17).toISOString(),
        quantity: 1,
      }));
    expect(
      await answer(addToOrder(shop.members.staff.db, shop, b.orderId, { lines: lines(199) })),
    ).toMatchObject({ ok: true });
    expect(
      await answer(addToOrder(shop.members.staff.db, shop, b.orderId, { lines: lines(1) })),
    ).toMatchObject({ ok: false, reason: "too_many_lines" });
  });
});

describe("save_order", () => {
  it("adds a rental to a held order: held to the order's own expiry", async () => {
    const bike = await vehicle(shop, 2);
    const b = await order(shop, [{ product: bike.id, from: day(20), to: day(21) }], {
      action: "hold",
    });
    const expires = sql(`select hold_expires_at from platform.orders where id = '${b.orderId}';`).out;
    expect(
      await answer(
        saveOrder(shop.members.staff.db, shop, b.orderId, {
          lines: [
            {
              product_id: bike.id,
              location_id: shop.locationId,
              starts_at: day(20).toISOString(),
              ends_at: day(21).toISOString(),
              quantity: 1,
            },
          ],
        }),
      ),
    ).toMatchObject({ ok: true, status: "new" });
    expect(reservationStates(b.orderId)).toBe("held,held");
    expect(
      sql(`select count(distinct hold_expires_at) || ' ' || min(hold_expires_at) from platform.reservations where booking_id = '${b.orderId}';`).out,
    ).toBe(`1 ${expires}`);
  });

  it("on a held order whose hold ran out: answers hold_expired, and the settlement is kept", async () => {
    const bike = await vehicle(shop, 2);
    const b = await order(shop, [{ product: bike.id, from: day(22), to: day(23) }], {
      action: "hold",
    });
    runOut(b.orderId);
    expect(
      await answer(
        saveOrder(shop.members.staff.db, shop, b.orderId, {
          lines: [
            {
              product_id: bike.id,
              location_id: shop.locationId,
              starts_at: day(22).toISOString(),
              ends_at: day(23).toISOString(),
              quantity: 1,
            },
          ],
        }),
      ),
    ).toMatchObject({ ok: false, reason: "hold_expired" });
    expect(statusOf(b.orderId)).toBe("draft");
    expect(reservationStates(b.orderId)).toBe("expired");
    expect(sql(`select count(*) from platform.rentals where order_id = '${b.orderId}';`).out).toBe("1");
  });

  it("a draft: lines added as drafts, no stock taken", async () => {
    const bike = await vehicle(shop);
    const b = await order(shop, [{ product: bike.id, from: day(24), to: day(25) }], {
      action: "draft",
    });
    expect(
      await answer(
        saveOrder(shop.members.staff.db, shop, b.orderId, {
          lines: [
            {
              product_id: bike.id,
              location_id: shop.locationId,
              starts_at: day(24).toISOString(),
              ends_at: day(25).toISOString(),
              quantity: 1,
            },
          ],
        }),
      ),
    ).toMatchObject({ ok: true, status: "draft" });
    expect(reservationStates(b.orderId)).toBe("");
    expect(
      sql(`select string_agg(status, ',') from platform.rentals where order_id = '${b.orderId}';`).out,
    ).toBe("draft,draft");
  });

  it("a new customer: the held order's coupon use moves with it, under the coupon's limit per customer", async () => {
    const limited = await coupon({ max_uses_per_customer: 1 });
    const bike = await vehicle(shop, 2);
    const first = await customer(shop);
    const second = await customer(shop);
    // The second customer has used the coupon already.
    const { data } = await shop.members.staff.db.rpc("create_order", {
      p_tenant_id: shop.id,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "reserve",
        customer_id: second,
        coupon: { coupon_id: limited, amount: 10 },
        lines: [
          {
            product_id: bike.id,
            location_id: shop.locationId,
            starts_at: day(26).toISOString(),
            ends_at: day(27).toISOString(),
            quantity: 1,
          },
        ],
      } as never,
    });
    expect((data as unknown as { ok: boolean }).ok).toBe(true);
    const { data: held } = await shop.members.staff.db.rpc("create_order", {
      p_tenant_id: shop.id,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "hold",
        customer_id: first,
        coupon: { coupon_id: limited, amount: 10 },
        lines: [
          {
            product_id: bike.id,
            location_id: shop.locationId,
            starts_at: day(26).toISOString(),
            ends_at: day(27).toISOString(),
            quantity: 1,
          },
        ],
      } as never,
    });
    const orderId = (held as unknown as { order_id: string }).order_id;
    expect(
      await answer(saveOrder(shop.members.staff.db, shop, orderId, { customer_id: second })),
    ).toMatchObject({ ok: false, reason: "coupon_used_up" });
    expect(
      await answer(saveOrder(shop.members.staff.db, shop, orderId, { customer_id: null })),
    ).toMatchObject({ ok: false, reason: "customer_needed" });
    const third = await customer(shop);
    expect(
      await answer(
        saveOrder(shop.members.staff.db, shop, orderId, { customer_id: third, notes: "Room 12" }),
      ),
    ).toMatchObject({ ok: true });
    expect(
      sql(`select customer_id from platform.coupon_redemptions where booking_id = '${orderId}' and released_at is null;`).out,
    ).toBe(third);
  });
});

describe("change_rental_dates (§8 row 5: keeps units when free)", () => {
  it("keeps the unit when it is free at the new time", async () => {
    const bike = await vehicle(shop, 2);
    const b = await order(shop, [{ product: bike.id, from: day(30), to: day(31), unit: bike.units[0] }]);
    const ends = day(33);
    const changed = await answer(
      changeDates(shop.members.staff.db, shop, b.orderId, {
        rentals: [
          { rental_id: b.rentalIds[0], starts_at: day(30).toISOString(), ends_at: ends.toISOString() },
        ],
      }),
    );
    expect(changed).toMatchObject({ ok: true, units_changed: 0, state: "reserved" });
    expect(unitsOf(b.reservationIds[0])).toBe(bike.units[0]);
    expect(
      sql(`select ends_at = '${ends.toISOString()}'::timestamptz from platform.rentals where id = '${b.rentalIds[0]}';`).out,
    ).toBe("t");
  });

  it("takes another unit when its own is booked at the new time; unavailable when none is free", async () => {
    const bike = await vehicle(shop, 2);
    const [mine, other] = bike.units;
    const b = await order(shop, [{ product: bike.id, from: day(40), to: day(41), unit: mine }]);
    await blockWith(shop, bike.id, mine, day(42), day(43));
    expect(
      await answer(
        changeDates(shop.members.staff.db, shop, b.orderId, {
          rentals: [
            { rental_id: b.rentalIds[0], starts_at: day(42).toISOString(), ends_at: day(43).toISOString() },
          ],
        }),
      ),
    ).toMatchObject({ ok: true, units_changed: 1 });
    expect(unitsOf(b.reservationIds[0])).toBe(other);
    await blockWith(shop, bike.id, mine, day(44), day(45));
    await blockWith(shop, bike.id, other, day(45), day(46));
    expect(
      await answer(
        changeDates(shop.members.staff.db, shop, b.orderId, {
          rentals: [
            { rental_id: b.rentalIds[0], starts_at: day(44).toISOString(), ends_at: day(46).toISOString() },
          ],
        }),
      ),
    ).toMatchObject({ ok: false, reason: "unavailable", rental_id: b.rentalIds[0] });
    // Nothing moved.
    expect(unitsOf(b.reservationIds[0])).toBe(other);
  });

  it("a rental that is out is not changed here (an extension is stage 6's)", async () => {
    const bike = await vehicle(shop);
    const b = await order(shop, [{ product: bike.id, from: minutes(-10), to: day(1) }]);
    await answer(pickUp(shop.members.staff.db, shop, b.orderId));
    expect(
      await answer(
        changeDates(shop.members.staff.db, shop, b.orderId, {
          rentals: [{ rental_id: b.rentalIds[0], starts_at: minutes(-10).toISOString(), ends_at: day(2).toISOString() }],
        }),
      ),
    ).toMatchObject({ ok: false, reason: "not_editable" });
  });

  it("an unpaid charge is voided and replaced; a paid one stays, with the difference beside it (chargeDifference, S5)", async () => {
    const bike = await vehicle(shop);
    const unpaid = await order(shop, [{ product: bike.id, from: day(50), to: day(51) }], { charge: 1000 });
    const [booking] = chargesOf(unpaid.orderId);
    expect(
      await answer(
        changeDates(shop.members.staff.db, shop, unpaid.orderId, {
          rentals: [{ rental_id: unpaid.rentalIds[0], starts_at: day(50).toISOString(), ends_at: day(52).toISOString() }],
          replace: [asSeen(booking)],
          charges: [plainCharge("booking", [periodLine(0, bike.id, day(50), day(52), 1800)])],
        }),
      ),
    ).toMatchObject({ ok: true });
    expect(chargesOf(unpaid.orderId).map((c) => [c.kind, c.status, c.total])).toEqual([
      ["booking", "void", 1000],
      ["booking", "open", 1800],
    ]);

    const paid = await order(shop, [{ product: bike.id, from: day(53), to: day(55) }], { charge: 1800 });
    await serverPays(shop, paid.orderId, 1800);
    const [kept] = chargesOf(paid.orderId);
    // Shorter: a credit of 800, which nothing open takes: the order's credit.
    expect(
      await answer(
        changeDates(shop.members.staff.db, shop, paid.orderId, {
          rentals: [{ rental_id: paid.rentalIds[0], starts_at: day(53).toISOString(), ends_at: day(54).toISOString() }],
          replace: [asSeen(kept)],
          charges: [
            plainCharge("difference", [
              periodLine(0, bike.id, day(53), day(54), 1000),
              creditLine(0, bike.id, 1800),
            ]),
          ],
        }),
      ),
    ).toMatchObject({ ok: true });
    expect(chargesOf(paid.orderId).map((c) => [c.kind, c.status, c.total, c.allocated])).toEqual([
      ["booking", "open", 1800, 1800],
      ["difference", "open", -800, 0],
    ]);
    const m = await money(shop, paid.orderId);
    expect([m.balance, m.credit, m.open]).toEqual([-800, 800, 0]);
    // Longer again. The credit of 800 holds no money, so it is voided with
    // the re-pricing; the paid booking stays, and the difference is the new
    // price less it: 2,200 − 1,800 = 400, open.
    const now = chargesOf(paid.orderId);
    expect(
      await answer(
        changeDates(shop.members.staff.db, shop, paid.orderId, {
          rentals: [{ rental_id: paid.rentalIds[0], starts_at: day(53).toISOString(), ends_at: day(56).toISOString() }],
          replace: now.map(asSeen),
          charges: [
            plainCharge("difference", [
              periodLine(0, bike.id, day(53), day(56), 2200),
              creditLine(0, bike.id, 1800),
            ]),
          ],
        }),
      ),
    ).toMatchObject({ ok: true });
    const after = await money(shop, paid.orderId);
    expect([after.balance, after.credit, after.open]).toEqual([400, 0, 400]);
    expect(brokenInvariants(shop)).toEqual([]);
  });

  it("charges_changed when the money on a replaced charge is not what the caller saw", async () => {
    const bike = await vehicle(shop);
    const ends = day(61);
    const b = await order(shop, [{ product: bike.id, from: day(60), to: ends }], { charge: 1000 });
    const [seen] = chargesOf(b.orderId);
    await serverPays(shop, b.orderId, 400);
    expect(
      await answer(
        changeDates(shop.members.staff.db, shop, b.orderId, {
          rentals: [{ rental_id: b.rentalIds[0], starts_at: day(60).toISOString(), ends_at: day(62).toISOString() }],
          replace: [asSeen(seen)],
          charges: [plainCharge("booking", [periodLine(0, bike.id, day(60), day(62), 1800)])],
        }),
      ),
    ).toMatchObject({ ok: false, reason: "charges_changed" });
    // Nothing written: the dates and the charge are as they were.
    expect(
      sql(`select ends_at = '${ends.toISOString()}'::timestamptz from platform.rentals where id = '${b.rentalIds[0]}';`).out,
    ).toBe("t");
    expect(chargesOf(b.orderId).map((c) => c.status)).toEqual(["open"]);
  });

  it("a draft's dates change with no stock", async () => {
    const bike = await vehicle(shop);
    const b = await order(shop, [{ product: bike.id, from: day(63), to: day(64) }], { action: "draft" });
    expect(
      await answer(
        changeDates(shop.members.staff.db, shop, b.orderId, {
          rentals: [{ rental_id: b.rentalIds[0], starts_at: day(65).toISOString(), ends_at: day(66).toISOString() }],
        }),
      ),
    ).toMatchObject({ ok: true, status: "draft" });
  });
});

describe("cancel_rental (§2.3, §5.3, §6.4)", () => {
  it("one bike of two: its stock is given back, its paid share becomes a credit that pays the order's open charge", async () => {
    const bike = await vehicle(shop, 3);
    const b = await order(
      shop,
      [
        { product: bike.id, from: day(70), to: day(71), unit: bike.units[0] },
        { product: bike.id, from: day(70), to: day(71), unit: bike.units[1] },
      ],
      { charge: 500 },
    );
    await serverPays(shop, b.orderId, 1000);
    // Something else still open on the order: an addition.
    await answer(
      addToOrder(shop.members.staff.db, shop, b.orderId, {
        lines: [
          {
            product_id: bike.id,
            location_id: shop.locationId,
            starts_at: day(72).toISOString(),
            ends_at: day(73).toISOString(),
            quantity: 1,
          },
        ],
        charges: [plainCharge("addition", [periodLine(2, bike.id, day(72), day(73), 300)])],
      }),
    );
    const [booking] = chargesOf(b.orderId);
    const done = await answer(
      cancelRental(shop.members.staff.db, shop, b.orderId, b.rentalIds[1], {
        replace: [asSeen(booking)],
        charges: [plainCharge("difference", [creditLine(1, bike.id, 500)])],
      }),
    );
    expect(done).toMatchObject({ ok: true, state: "reserved" });
    expect(rentalStatus(b.rentalIds[1])).toBe("canceled");
    expect(rentalStatus(b.rentalIds[0])).toBe("booked");
    expect(unitsOf(b.reservationIds[1])).toBe("");
    expect(sql(`select state from platform.reservations where id = '${b.reservationIds[1]}';`).out).toBe("cancelled");
    // The credit of 500 paid the addition (300): 200 is left as credit.
    const m = await money(shop, b.orderId);
    expect([m.balance, m.open, m.credit]).toEqual([-200, 0, 200]);
    expect(m.charges.find((c) => c.kind === "addition")!.settled).toBe(true);
    expect(brokenInvariants(shop)).toEqual([]);
  });

  it("the last rental is not cancelled here: last_rental (cancel the order)", async () => {
    const bike = await vehicle(shop);
    const b = await order(shop, [{ product: bike.id, from: day(74), to: day(75) }]);
    expect(
      await answer(cancelRental(shop.members.staff.db, shop, b.orderId, b.rentalIds[0])),
    ).toMatchObject({ ok: false, reason: "last_rental" });
  });

  it("the coupon is re-decided on what is left: a new amount, or none (its use given back)", async () => {
    const c = await coupon({ kind: "percent", percent_bp: 1000 });
    const bike = await vehicle(shop, 3);
    const lines = [0, 1, 2].map(() => ({
      product_id: bike.id,
      location_id: shop.locationId,
      starts_at: day(76).toISOString(),
      ends_at: day(77).toISOString(),
      quantity: 1,
    }));
    const { data } = await shop.members.staff.db.rpc("create_order", {
      p_tenant_id: shop.id,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "reserve",
        customer_id: await customer(shop),
        coupon: { coupon_id: c, amount: 30 },
        lines,
      } as never,
    });
    const made = data as unknown as { order_id: string; lines: { rental_id: string }[] };
    expect(
      await answer(
        cancelRental(shop.members.staff.db, shop, made.order_id, made.lines[2].rental_id, {
          coupon_amount: 20,
        }),
      ),
    ).toMatchObject({ ok: true });
    expect(
      sql(`select amount from platform.coupon_redemptions where booking_id = '${made.order_id}' and released_at is null;`).out,
    ).toBe("20");
    expect(sql(`select coupon_amount from platform.orders where id = '${made.order_id}';`).out).toBe("20");
    expect(
      await answer(
        cancelRental(shop.members.staff.db, shop, made.order_id, made.lines[1].rental_id, {
          coupon_amount: null,
        }),
      ),
    ).toMatchObject({ ok: true });
    expect(liveUses(c)).toBe("0");
    expect(sql(`select coalesce(coupon_id::text, 'none') from platform.orders where id = '${made.order_id}';`).out).toBe("none");
  });

  it("revert_return reads the rental's status under the order's row (stage 4 fix 8): a returned rental is not cancelled, and the return is reverted after", async () => {
    setStaff(shop, "staff_can_revert", true);
    const bike = await vehicle(shop, 2);
    const b = await order(shop, [
      { product: bike.id, from: minutes(-20), to: day(1), unit: bike.units[0] },
      { product: bike.id, from: minutes(-20), to: day(1), unit: bike.units[1] },
    ]);
    await answer(pickUp(shop.members.staff.db, shop, b.orderId));
    await answer(returnRental(shop.members.staff.db, shop, b.orderId, b.rentalIds[0]));
    expect(
      await answer(cancelRental(shop.members.staff.db, shop, b.orderId, b.rentalIds[0])),
    ).toMatchObject({ ok: false, reason: "not_cancellable" });
    expect(
      await answer(revertReturn(shop.members.staff.db, shop, b.orderId, b.rentalIds[0])),
    ).toMatchObject({ ok: true });
    setStaff(shop, "staff_can_revert", false);
  });
});

describe("unreserve_order and restore_order (§2.3, §6.4: un-void)", () => {
  it("unreserve: blocks released, rentals drafts, the coupon's use given back and taken again by reserve_order", async () => {
    const c = await coupon();
    const bike = await vehicle(shop);
    const { data } = await shop.members.staff.db.rpc("create_order", {
      p_tenant_id: shop.id,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "reserve",
        customer_id: await customer(shop),
        coupon: { coupon_id: c, amount: 10 },
        lines: [
          {
            product_id: bike.id,
            location_id: shop.locationId,
            starts_at: day(80).toISOString(),
            ends_at: day(81).toISOString(),
            quantity: 1,
          },
        ],
      } as never,
    });
    const orderId = (data as unknown as { order_id: string }).order_id;
    expect(await answer(unreserveOrder(shop.members.staff.db, shop, orderId))).toMatchObject({
      ok: true,
      status: "draft",
    });
    expect(reservationStates(orderId)).toBe("cancelled");
    expect(liveUses(c)).toBe("0");
    const again = await shop.members.staff.db.rpc("reserve_order", {
      p_tenant_id: shop.id,
      p_order_id: orderId,
    } as never);
    expect((again.data as unknown as { ok: boolean }).ok).toBe(true);
    expect(liveUses(c)).toBe("1");
    // The server can't (drafts are staff's): no grant.
    expect((await unreserveOrder(service, shop, orderId)).error?.message).toContain(
      "permission denied",
    );
  });

  it("restore: what the cancel took comes back, and only that; its charges are paid again from the credit; who and why cleared together", async () => {
    const bike = await vehicle(shop, 3);
    const b = await order(
      shop,
      [
        { product: bike.id, from: day(84), to: day(85) },
        { product: bike.id, from: day(84), to: day(85) },
        { product: bike.id, from: day(84), to: day(85) },
      ],
      { charge: 400 },
    );
    // One rental cancelled first, on its own: it stays cancelled.
    await answer(cancelRental(shop.members.staff.db, shop, b.orderId, b.rentalIds[2]));
    await serverPays(shop, b.orderId, 1200);
    await answer(cancel(shop.members.staff.db, shop, b.orderId, "customer", "no_show"));
    expect((await money(shop, b.orderId)).credit).toBe(1200);
    const restored = await answer(restoreOrder(shop.members.staff.db, shop, b.orderId));
    expect(restored).toMatchObject({ ok: true, status: "draft" });
    expect(
      sql(`select status || ' ' || coalesce(cancelled_by, '-') || ' ' || coalesce(cancel_reason, '-') || ' ' || no_show from platform.orders where id = '${b.orderId}';`).out,
    ).toBe("draft - - false");
    expect([0, 1, 2].map((i) => rentalStatus(b.rentalIds[i]))).toEqual(["draft", "draft", "canceled"]);
    const m = await money(shop, b.orderId);
    expect([m.balance, m.open, m.credit]).toEqual([0, 0, 0]);
    expect(brokenInvariants(shop)).toEqual([]);
    expect(await answer(restoreOrder(shop.members.staff.db, shop, b.orderId))).toMatchObject({
      ok: false,
      reason: "not_canceled",
    });
  });
});

describe("swap_order_coupon (§5.2)", () => {
  async function heldWith(couponId: string | null) {
    const bike = await vehicle(shop);
    const { data, error } = await shop.members.staff.db.rpc("create_order", {
      p_tenant_id: shop.id,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: "hold",
        customer_id: await customer(shop),
        ...(couponId ? { coupon: { coupon_id: couponId, amount: 10 } } : {}),
        lines: [
          {
            product_id: bike.id,
            location_id: shop.locationId,
            starts_at: day(90).toISOString(),
            ends_at: day(91).toISOString(),
            quantity: 1,
          },
        ],
      } as never,
    });
    if (error) throw new Error(error.message);
    return (data as unknown as { order_id: string }).order_id;
  }

  it("A → B on a held order: A's use given back, B's taken; to the same coupon; to none", async () => {
    const a = await coupon();
    const bCoupon = await coupon();
    const orderId = await heldWith(a);
    expect(
      await answer(swapCoupon(shop.members.staff.db, shop, orderId, { coupon: { coupon_id: bCoupon, amount: 12 } })),
    ).toMatchObject({ ok: true });
    expect([liveUses(a), liveUses(bCoupon)]).toEqual(["0", "1"]);
    expect(
      await answer(swapCoupon(shop.members.staff.db, shop, orderId, { coupon: { coupon_id: bCoupon, amount: 15 } })),
    ).toMatchObject({ ok: true });
    expect(liveUses(bCoupon)).toBe("1");
    expect(sql(`select amount from platform.coupon_redemptions where booking_id = '${orderId}' and released_at is null;`).out).toBe("15");
    expect(await answer(swapCoupon(shop.members.staff.db, shop, orderId, { coupon: null }))).toMatchObject({ ok: true });
    expect(liveUses(bCoupon)).toBe("0");
  });

  it("to a coupon whose last use is gone: refused, the old use and charge as they were", async () => {
    const a = await coupon();
    const full = await coupon({ max_uses: 1 });
    await heldWith(full);
    const orderId = await heldWith(a);
    expect(
      await answer(swapCoupon(shop.members.staff.db, shop, orderId, { coupon: { coupon_id: full, amount: 10 } })),
    ).toMatchObject({ ok: false, reason: "coupon_used_up" });
    expect(liveUses(a)).toBe("1");
    expect(sql(`select coupon_id from platform.orders where id = '${orderId}';`).out).toBe(a);
  });

  it("while the hold runs out: hold_expired, the settlement kept", async () => {
    const a = await coupon();
    const bCoupon = await coupon();
    const orderId = await heldWith(a);
    runOut(orderId);
    expect(
      await answer(swapCoupon(shop.members.staff.db, shop, orderId, { coupon: { coupon_id: bCoupon, amount: 10 } })),
    ).toMatchObject({ ok: false, reason: "hold_expired" });
    expect(statusOf(orderId)).toBe("draft");
    expect([liveUses(a), liveUses(bCoupon)]).toEqual(["0", "0"]);
  });
});

describe("a draft held again and confirmed (repeat hold, then confirm)", () => {
  it("held, run out, held again, confirmed: one live reservation, booked", async () => {
    const bike = await vehicle(shop);
    const b = await order(shop, [{ product: bike.id, from: day(95), to: day(96) }], { action: "hold" });
    runOut(b.orderId);
    expect(await answer(holdOrder(shop.members.staff.db, shop, b.orderId))).toMatchObject({ ok: true, status: "new" });
    expect(await answer(confirmOrder(shop.members.staff.db, shop, b.orderId))).toMatchObject({ ok: true });
    expect(statusOf(b.orderId)).toBe("booked");
    expect(reservationStates(b.orderId)).toBe("expired,reserved");
    expect(liveReservation(b.rentalIds[0])).not.toBe("");
  });
});
