/**
 * A price difference is stored once (20270101003660, replace_charges()): an
 * edit that replaces a charge with money names every live difference stored
 * beside it. Two edits built from one read of a paid order: the first is
 * stored, the second is answered charges_changed with nothing written.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import { brokenInvariants, money, serverPays } from "./ledger";
import {
  addToOrder,
  asSeen,
  cancelRental,
  changeDates,
  type ChargeRow,
  chargesOf,
  creditLine,
  periodLine,
  plainCharge,
  saveOrder,
  swapCoupon,
} from "./order-edits";
import {
  type Answer,
  answer,
  type Booked,
  customer,
  minutes,
  name,
  order,
  pickUp,
  vehicle,
} from "./order-status";

let shop: TestTenant;
// One reading of the clock for the whole file: a rental's two ends never fall
// a millisecond apart (order-status.ts, between()).
const now = Date.now();
const day = (n: number) => minutes(n * 24 * 60, now);

beforeAll(async () => {
  shop = await createTenant("difference-once");
});

afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});

/** A difference as the app stores it: beside the charges with money it names. */
const beside = (
  seen: readonly ChargeRow[],
  lines: { amount: number }[],
) => {
  const charge = plainCharge("difference", lines);
  return {
    ...charge,
    snapshot: {
      ...charge.snapshot,
      difference_of: seen.filter((c) => c.allocated !== 0).map((c) => c.id),
    },
  };
};

const live = (orderId: string) =>
  chargesOf(orderId).filter((c) => c.status !== "void");

/** Everything an edit writes, as one comparable text. */
const kept = (orderId: string) =>
  sql(`select jsonb_build_object(
    'order', (select to_jsonb(o) - 'updated_at' from platform.orders o where o.id = '${orderId}'),
    'rentals', (select jsonb_agg(to_jsonb(n) order by n.id) from platform.rentals n where n.order_id = '${orderId}'),
    'charges', (select jsonb_agg(to_jsonb(c) order by c.id) from platform.order_charges c where c.order_id = '${orderId}'),
    'lines', (select count(*) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where c.order_id = '${orderId}'),
    'uses', (select jsonb_agg(to_jsonb(x) order by x.id) from platform.coupon_redemptions x where x.booking_id = '${orderId}'))::text;`)
    .out;

/** The first press is stored; the second, from the same read, is refused whole. */
async function twice(orderId: string, press: () => Promise<Answer>) {
  expect(await press()).toMatchObject({ ok: true });
  const after = kept(orderId);
  expect(await press()).toMatchObject({ ok: false, reason: "charges_changed" });
  expect(kept(orderId)).toBe(after);
}

async function paidOrder(
  from: number,
  bikes = 1,
  amount = 1500,
  action: "reserve" | "hold" = "reserve",
): Promise<Booked & { bike: string }> {
  const bike = await vehicle(shop, bikes + 1);
  const b = await order(
    shop,
    Array.from({ length: bikes }, (_, i) => ({
      product: bike.id,
      from: day(from),
      to: day(from + 5),
      unit: bike.units[i],
    })),
    { charge: amount, action },
  );
  await serverPays(shop, b.orderId, amount * bikes);
  return { ...b, bike: bike.id };
}

const longer = (
  b: Booked & { bike: string },
  from: number,
  days: number,
  price: number,
  seen: readonly ChargeRow[],
  replaced: readonly ChargeRow[] = seen,
) => {
  const paid = seen
    .filter((c) => c.allocated !== 0)
    .reduce((sum, c) => sum + c.total, 0);
  return changeDates(shop.members.staff.db, shop, b.orderId, {
    priced_as: "booked",
    rentals: [
      {
        rental_id: b.rentalIds[0],
        starts_at: day(from).toISOString(),
        ends_at: day(from + days).toISOString(),
      },
    ],
    replace: replaced.map(asSeen),
    charges: [
      beside(seen, [
        periodLine(0, b.bike, day(from), day(from + days), price),
        creditLine(0, b.bike, paid),
      ]),
    ],
  });
};

describe("two edits from one read of a paid order: the second is charges_changed", () => {
  it("change of dates: 1,500 paid, 1,900 for seven days, and the order asks 1,900 once", async () => {
    const b = await paidOrder(3);
    const seen = live(b.orderId);
    await twice(b.orderId, () => answer(longer(b, 3, 7, 1900, seen)));
    expect(live(b.orderId).map((c) => c.total)).toEqual([1500, 400]);
    expect((await money(shop, b.orderId)).balance).toBe(400);
  });

  it("the same when the first difference has been paid meanwhile, and when it is a credit", async () => {
    const b = await paidOrder(13);
    const seen = live(b.orderId);
    expect(await answer(longer(b, 13, 7, 1900, seen))).toMatchObject({ ok: true });
    await serverPays(shop, b.orderId, 400);
    expect(await answer(longer(b, 13, 7, 1900, seen))).toMatchObject({ ok: false, reason: "charges_changed" });
    const c = await paidOrder(13);
    const read = live(c.orderId);
    await twice(c.orderId, () => answer(longer(c, 13, 3, 900, read)));
    expect((await money(shop, c.orderId)).credit).toBe(600);
  });

  it("change of coupon", async () => {
    const on = await shop.members.owner.db.rpc("save_pricing_settings", {
      p_tenant_id: shop.id,
      p_settings: { coupons_enabled: true } as never,
    });
    expect(on.error).toBeNull();
    const made = await shop.members.owner.db.rpc("save_coupon", {
      p_tenant_id: shop.id,
      p_coupon: {
        code: name("ONCE").replace(/[^A-Za-z0-9]/g, "").toUpperCase(),
        kind: "percent",
        percent_bp: 1000,
        channels: ["staff", "booking_page", "marketplace"],
      },
    } as never);
    expect(made.error).toBeNull();
    const couponId = (made.data as unknown as { id: string }).id;
    const b = await paidOrder(23, 1, 1500, "hold");
    const seen = live(b.orderId);
    await twice(b.orderId, () =>
      answer(
        swapCoupon(shop.members.staff.db, shop, b.orderId, {
          coupon: { coupon_id: couponId, amount: 150 },
          priced_as: "booked",
          replace: seen.map(asSeen),
          charges: [
            beside(seen, [
              periodLine(0, b.bike, day(23), day(28), 1350),
              creditLine(0, b.bike, 1500),
            ]),
          ],
        }),
      ),
    );
    expect((await money(shop, b.orderId)).credit).toBe(150);
  });

  it("cancel of one rental, after a change that was priced from the same read", async () => {
    const b = await paidOrder(33, 3);
    const seen = live(b.orderId);
    const drop = (index: number) =>
      answer(
        cancelRental(shop.members.staff.db, shop, b.orderId, b.rentalIds[index], {
          priced_as: "booked",
          replace: seen.map(asSeen),
          charges: [beside(seen, [creditLine(index, b.bike, 1500)])],
        }),
      );
    expect(await drop(2)).toMatchObject({ ok: true });
    const after = kept(b.orderId);
    expect(await drop(1)).toMatchObject({ ok: false, reason: "charges_changed" });
    expect(kept(b.orderId)).toBe(after);
    expect((await money(shop, b.orderId)).credit).toBe(1500);
  });

  it("change of customer (save_order)", async () => {
    const b = await paidOrder(43);
    const seen = live(b.orderId);
    const other = await customer(shop);
    await twice(b.orderId, () =>
      answer(
        saveOrder(shop.members.staff.db, shop, b.orderId, {
          customer_id: other,
          replace: seen.map(asSeen),
          charges: [beside(seen, [creditLine(0, b.bike, 100)])],
        }),
      ),
    );
    expect((await money(shop, b.orderId)).credit).toBe(100);
  });

  it("an added rental that replaces charges", async () => {
    const b = await paidOrder(53, 1);
    await vehicle(shop);
    const seen = live(b.orderId);
    const more = await vehicle(shop, 3);
    await twice(b.orderId, () =>
      answer(
        addToOrder(shop.members.staff.db, shop, b.orderId, {
          lines: [
            {
              product_id: more.id,
              location_id: shop.locationId,
              starts_at: day(53).toISOString(),
              ends_at: day(58).toISOString(),
              quantity: 1,
            },
          ],
          replace: seen.map(asSeen),
          charges: [beside(seen, [periodLine(1, more.id, day(53), day(58), 700)])],
        }),
      ),
    );
    expect((await money(shop, b.orderId)).balance).toBe(700);
  });
});

describe("a difference left out of the list", () => {
  it("two differences beside the same charges (two tax rates, opposite ways): both named passes, either left out is refused", async () => {
    const b = await paidOrder(63, 2);
    const first = live(b.orderId);
    // One goes up and one goes down, stored by one edit; both name the same charge.
    expect(
      await answer(
        saveOrder(shop.members.staff.db, shop, b.orderId, {
          replace: first.map(asSeen),
          charges: [
            beside(first, [periodLine(0, b.bike, day(63), day(68), 300)]),
            beside(first, [creditLine(1, b.bike, 200)]),
          ],
        }),
      ),
    ).toMatchObject({ ok: true });
    const now = live(b.orderId);
    expect(now.map((c) => c.total).sort((x, y) => x - y)).toEqual([-200, 300, 3000]);
    const after = kept(b.orderId);
    for (const left of now.filter((c) => c.kind === "difference")) {
      expect(
        await answer(longer(b, 63, 6, 3400, now, now.filter((c) => c.id !== left.id))),
      ).toMatchObject({ ok: false, reason: "charges_changed" });
      expect(kept(b.orderId)).toBe(after);
    }
    expect(await answer(longer(b, 63, 6, 3400, now))).toMatchObject({ ok: true });
  });

  it("the difference a return early stored must be named by the next change of dates", async () => {
    const bike = await vehicle(shop, 3);
    const from = day(-1);
    const b = await order(
      shop,
      [
        { product: bike.id, from, to: day(4), unit: bike.units[0] },
        { product: bike.id, from: day(1), to: day(4), unit: bike.units[1] },
      ],
    );
    // The first bike at a special price: 1,000 in place of 1,250.
    expect(
      await answer(
        saveOrder(shop.members.owner.db, shop, b.orderId, {
          charges: [
            plainCharge("booking", [
              {
                ...periodLine(0, bike.id, from, day(4), 1000),
                price_changed: true,
                price_change_num: 1,
                price_change_den: 5,
                list_price: 1250,
                discount_total: 250,
              } as never,
              periodLine(1, bike.id, day(1), day(4), 1000),
            ]),
          ],
        }),
      ),
    ).toMatchObject({ ok: true });
    await serverPays(shop, b.orderId, 2000);
    expect(
      await answer(pickUp(shop.members.staff.db, shop, b.orderId, { rental_ids: [b.rentalIds[0]] })),
    ).toMatchObject({ ok: true });
    const seen = live(b.orderId);
    const back = new Date(sql("select clock_timestamp();").out);
    const early = await shop.members.owner.db.rpc("return_early", {
      p_tenant_id: shop.id,
      p_order_id: b.orderId,
      p_rental_id: b.rentalIds[0],
      p_request: {
        returned_at: back.toISOString(),
        price_change: "recalculate",
        charge: {
          ...plainCharge("early_return", []),
          snapshot: { non_taxable: 0, rental_change: { kind: "early_return", leftover: "no_charge" } },
        },
        charges: [
          beside(seen, [
            { ...periodLine(0, bike.id, from, back, 1200), price_change_dropped: true } as never,
            creditLine(0, bike.id, 1000),
          ]),
        ],
      },
    } as never);
    expect(early.error).toBeNull();
    expect(early.data).toMatchObject({ ok: true });
    const now = live(b.orderId);
    const difference = now.find((c) => c.kind === "difference")!;
    expect(difference.total).toBe(200);
    const move = (replaced: readonly ChargeRow[]) =>
      answer(
        changeDates(shop.members.staff.db, shop, b.orderId, {
          priced_as: "booked",
          rentals: [
            { rental_id: b.rentalIds[1], starts_at: day(1).toISOString(), ends_at: day(5).toISOString() },
          ],
          replace: replaced.map(asSeen),
          charges: [
            beside(seen, [
              periodLine(1, bike.id, day(1), day(5), 1300),
              creditLine(1, bike.id, 1000),
            ]),
          ],
        }),
      );
    expect(await move(seen)).toMatchObject({ ok: false, reason: "charges_changed" });
    const named = now.filter((c) => c.kind === "booking" || c.kind === "difference");
    expect(await move(named)).toMatchObject({ ok: true });
  });
});

describe("honest edits pass", () => {
  it("three changes of dates one after the other, each from a new read, one of them paid between", async () => {
    const b = await paidOrder(73);
    expect(await answer(longer(b, 73, 6, 1700, live(b.orderId)))).toMatchObject({ ok: true });
    await serverPays(shop, b.orderId, 200);
    expect(await answer(longer(b, 73, 7, 1900, live(b.orderId)))).toMatchObject({ ok: true });
    expect(await answer(longer(b, 73, 5, 1500, live(b.orderId)))).toMatchObject({ ok: true });
    expect((await money(shop, b.orderId)).balance).toBe(-200);
  });

  it("a void difference is not asked for", async () => {
    const b = await paidOrder(83);
    expect(await answer(longer(b, 83, 6, 1700, live(b.orderId)))).toMatchObject({ ok: true });
    const all = chargesOf(b.orderId);
    sql(`update platform.order_charges set status = 'void' where id = '${all.find((c) => c.kind === "difference")!.id}';`);
    expect(await answer(longer(b, 83, 7, 1900, live(b.orderId)))).toMatchObject({ ok: true });
  });
});
