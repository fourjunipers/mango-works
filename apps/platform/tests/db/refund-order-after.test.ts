/**
 * platform.refund_order() (20270101003750), second file. MONEY.
 *
 *  - Rows 19 to 25 of one-order-page.md 16.3: what the order's own functions
 *    do AFTER a refund (dates changed, a swap, back early, canceled,
 *    restored, a bike removed). The refund line names no bike, so none of
 *    them re-prices it: the 200 neither comes back nor goes twice.
 *  - A kept deposit is never chosen by the function.
 *  - The answer lost and sent again; a key used for other money.
 *  - Who may call.
 *  - A currency without decimals; the VAT of the order and of the papers.
 *  - A paper that can't be made never stops the money.
 *
 * Real orders here are made by create_order() and priced without VAT (the
 * order tests' helpers); the VAT cases use charges written by hand.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  anonClient,
  createTenant,
  deleteTenant,
  serviceClient,
  sql,
  type Db,
  type TestTenant,
} from "./helpers";
import {
  asStaff,
  brokenInvariants,
  defaultTaxRate,
  makeOrder,
  money,
  payments,
  taken,
} from "./ledger";
import {
  asSeen,
  cancelRental,
  changeDates,
  chargesOf,
  creditLine,
  periodLine,
  plainCharge,
  restoreOrder,
} from "./order-edits";
import {
  answer as answered,
  cancel,
  between,
  order as bookedOrder,
  pickUp,
  statusOf,
  vehicle,
} from "./order-status";
import { BANGKOK, brokenChecks, papers, switchOn, vatOf } from "./papers";
import {
  charge,
  noted,
  pays,
  refundCharges,
  refunded,
  refundOrder,
  request,
  threeChecks,
  totalOf,
  vatOfOrder,
} from "./refund-order";
import { earlyCharge, returnEarly, swapCharge, swapUnit } from "./rental-changes";

const thb = (baht: number) => Math.round(baht * 100);
const VAT_7 = 700;
/** Days from now, both ends from one reading of the clock. */
const days = (from: number, to: number) =>
  between(from * 24 * 60, to * 24 * 60);
const MONDAY = "2035-02-05T03:00:00Z";
const TUESDAY = "2035-02-06T03:00:00Z";

let shop: TestTenant;
let other: TestTenant;
let registered: TestTenant;
let owner: Db;
let staff: Db;

beforeAll(async () => {
  [shop, other, registered] = await Promise.all([
    createTenant("refund-after", BANGKOK),
    createTenant("refund-after-b", BANGKOK),
    createTenant("refund-after-ti", BANGKOK),
  ]);
  owner = shop.members.owner.db;
  staff = shop.members.staff.db;
  await switchOn(registered);
}, 180_000);

afterAll(async () => {
  try {
    for (const tenant of [shop, other, registered])
      if (tenant) {
        expect(brokenInvariants(tenant)).toEqual([]);
        // The papers' own checks, where papers are made.
        if (tenant === registered) expect(brokenChecks(tenant)).toEqual([]);
      }
  } finally {
    await Promise.all([shop, other, registered].map((t) => deleteTenant(t)));
  }
}, 180_000);

const refundRows = async (orderId: string) =>
  (await payments(orderId)).filter((p) => p.kind === "refund");

const says = async (tenant: TestTenant, orderId: string) => {
  const m = await money(tenant, orderId);
  return { total: totalOf(orderId), paid: m.paid, open: m.open, credit: m.credit };
};

/** The Click by hand: one charge of 750.00 at 7%, paid. */
async function click(tenant: TestTenant = shop, paid = thb(750)) {
  const orderId = await makeOrder(tenant);
  const rental = await charge(tenant, orderId, {
    total: thb(750),
    groups: [[VAT_7, thb(750)]],
  });
  const payment = await pays(tenant, orderId, paid);
  return { order: orderId, rental, payment };
}

/**
 * Row 1 on a real order: the Click booked for three days from `from`, 750
 * paid, 200 refunded. Total 550, paid 550.
 */
async function afterRowOne(from = 30, length = 3, price = thb(750)) {
  const bike = await vehicle(shop, 2);
  const booked = days(from, from + length);
  const b = await bookedOrder(
    shop,
    [{ product: bike.id, from: booked.start, to: booked.end, unit: bike.units[0] }],
    { charge: price },
  );
  await pays(shop, b.orderId, price);
  refunded(
    await refundOrder(owner, shop, request(b.orderId, thb(200), thb(200))),
  );
  expect(await says(shop, b.orderId)).toEqual({
    total: price - thb(200),
    paid: price - thb(200),
    open: 0,
    credit: 0,
  });
  return { bike, booked, ...b };
}

/** The refund line is live and is what it was. */
const lineStands = async (orderId: string) => {
  const [line, ...more] = await refundCharges(orderId);
  expect(more).toEqual([]);
  expect([line.status, line.total]).toEqual(["open", -thb(200)]);
};

describe("16.3, rows 19 to 25: after row 1", () => {
  it("row 19: one day more: 250 more to pay, total 800", async () => {
    const b = await afterRowOne(30);
    // The same start, one day more.
    const longer = {
      start: b.booked.start,
      end: new Date(b.booked.end.getTime() + 24 * 60 * 60_000),
    };
    const booking = chargesOf(b.orderId).find((c) => c.kind === "booking")!;
    expect(booking.allocated).toBe(thb(750));
    expect(
      await answered(
        changeDates(staff, shop, b.orderId, {
          priced_as: "booked",
          rentals: [
            {
              rental_id: b.rentalIds[0],
              starts_at: longer.start.toISOString(),
              ends_at: longer.end.toISOString(),
            },
          ],
          replace: [asSeen(booking)],
          charges: [
            plainCharge("difference", [
              periodLine(0, b.bike.id, longer.start, longer.end, thb(1000)),
              creditLine(0, b.bike.id, thb(750)),
            ]),
          ],
        }),
      ),
    ).toMatchObject({ ok: true });
    expect(await says(shop, b.orderId)).toEqual({
      total: thb(800),
      paid: thb(550),
      open: thb(250),
      credit: 0,
    });
    await lineStands(b.orderId);
  });

  it("row 20: one day less: paid too much 250, total 300", async () => {
    const b = await afterRowOne(40);
    // The same start, one day less.
    const shorter = {
      start: b.booked.start,
      end: new Date(b.booked.end.getTime() - 24 * 60 * 60_000),
    };
    const booking = chargesOf(b.orderId).find((c) => c.kind === "booking")!;
    expect(
      await answered(
        changeDates(staff, shop, b.orderId, {
          priced_as: "booked",
          rentals: [
            {
              rental_id: b.rentalIds[0],
              starts_at: shorter.start.toISOString(),
              ends_at: shorter.end.toISOString(),
            },
          ],
          replace: [asSeen(booking)],
          charges: [
            plainCharge("difference", [
              periodLine(0, b.bike.id, shorter.start, shorter.end, thb(500)),
              creditLine(0, b.bike.id, thb(750)),
            ]),
          ],
        }),
      ),
    ).toMatchObject({ ok: true });
    expect(await says(shop, b.orderId)).toEqual({
      total: thb(300),
      paid: thb(550),
      open: 0,
      credit: thb(250),
    });
    await lineStands(b.orderId);
  });

  /** A rental out now: booked from `from` to `to` days from now, paid. */
  async function out(from: number, to: number, price: number) {
    const bike = await vehicle(shop, 1);
    const booked = days(from, to);
    const b = await bookedOrder(
      shop,
      [{ product: bike.id, from: booked.start, to: booked.end, unit: bike.units[0] }],
      { charge: price },
    );
    expect(await answered(pickUp(staff, shop, b.orderId))).toMatchObject({
      ok: true,
    });
    const ends = sql(`
      update platform.rentals set picked_up_at = starts_at where order_id = '${b.orderId}';
      select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')
      from platform.rentals where id = '${b.rentalIds[0]}';`).out;
    await pays(shop, b.orderId, price);
    return { bike, ...b, endsAt: new Date(ends.split("\n").pop()!) };
  }

  it("row 21: swap to the CB500X: priced from the Click's own lines, as ever; the 200 stays off", async () => {
    const r = await out(-1, 2, thb(750));
    refunded(
      await refundOrder(owner, shop, request(r.orderId, thb(200), thb(200))),
    );
    const cb = await vehicle(shop, 1);
    const at = new Date(Date.now() - 1000);
    // The CB500X for the two days left 2,200; the Click's two unused days 500.
    const done = await answered(
      swapUnit(staff, shop, r.orderId, r.rentalIds[0], {
        unit_id: cb.units[0],
        was_unit_id: r.bike.units[0],
        at: at.toISOString(),
        charge: swapCharge(cb.id, r.bike.id, at, r.endsAt, thb(2200), thb(500)),
      }),
    );
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
    expect(await says(shop, r.orderId)).toEqual({
      total: thb(550) + thb(1700),
      paid: thb(550),
      open: thb(1700),
      credit: 0,
    });
    await lineStands(r.orderId);
  });

  it("row 22: 5 days 1,250 paid, 200 refunded, back after 3: paid too much 500; given back in all 700, kept 550", async () => {
    const r = await out(-3, 2, thb(1250));
    refunded(
      await refundOrder(owner, shop, request(r.orderId, thb(200), thb(200))),
    );
    const at = new Date(Date.now() - 1000);
    const done = await answered(
      returnEarly(staff, shop, r.orderId, r.rentalIds[0], {
        returned_at: at.toISOString(),
        charge: earlyCharge(r.bike.id, at, r.endsAt, thb(500), "refund"),
      }),
    );
    // The unused days are worth what they were: the refund changed nothing.
    expect(done, JSON.stringify(done)).toMatchObject({
      ok: true,
      refund_due: thb(500),
    });
    expect(await says(shop, r.orderId)).toEqual({
      total: thb(550),
      paid: thb(1050),
      open: 0,
      credit: thb(500),
    });
    const before = noted(shop, r.orderId);
    const back = refunded(
      await refundOrder(owner, shop, request(r.orderId, thb(500), 0)),
    );
    expect(back).toMatchObject({
      lowered: 0,
      credit_refunded: thb(500),
      total: thb(550),
      paid: thb(550),
      credit: 0,
      open: 0,
    });
    expect(
      (await refundRows(r.orderId)).reduce((sum, row) => sum + row.amount, 0),
    ).toBe(thb(700));
    threeChecks(shop, r.orderId, before, thb(500), 0);
    await lineStands(r.orderId);
  });

  it("rows 23 and 24: canceled: paid too much 550, not 750; restored: total 550, paid 550", async () => {
    const b = await afterRowOne(50);
    expect(
      await answered(cancel(staff, shop, b.orderId, "customer", "customer_request")),
    ).toMatchObject({ ok: true });
    expect(statusOf(b.orderId)).toBe("canceled");
    expect(await says(shop, b.orderId)).toEqual({
      total: 0,
      paid: thb(550),
      open: 0,
      credit: thb(550),
    });
    // Every charge is void, the refund line too.
    expect(chargesOf(b.orderId).map((c) => [c.kind, c.status, c.allocated])).toEqual([
      ["booking", "void", 0],
      ["difference", "void", 0],
    ]);

    expect(await answered(restoreOrder(staff, shop, b.orderId))).toMatchObject({
      ok: true,
    });
    expect(await says(shop, b.orderId)).toEqual({
      total: thb(550),
      paid: thb(550),
      open: 0,
      credit: 0,
    });
    await lineStands(b.orderId);
  });

  it("row 25: two bikes, one removed with its X: its part is paid too much; the 200 stays off", async () => {
    const bike = await vehicle(shop, 2);
    const both = days(60, 63);
    const b = await bookedOrder(
      shop,
      [
        { product: bike.id, from: both.start, to: both.end },
        { product: bike.id, from: both.start, to: both.end },
      ],
      { charge: thb(750) },
    );
    await pays(shop, b.orderId, thb(1500));
    const first = refunded(
      await refundOrder(owner, shop, request(b.orderId, thb(200), thb(200))),
    );
    // Kept per bike: half each.
    const [line] = await refundCharges(b.orderId);
    expect(first.charge_id).toBe(line.id);
    expect(
      line.snapshot.refund!.rentals.map((r) => [r.rental_id, r.amount]).sort(),
    ).toEqual(b.rentalIds.map((id) => [id, thb(100)]).sort());

    const booking = chargesOf(b.orderId).find((c) => c.kind === "booking")!;
    const done = await answered(
      cancelRental(staff, shop, b.orderId, b.rentalIds[1], {
        priced_as: "booked",
        replace: [asSeen(booking)],
        charges: [plainCharge("difference", [creditLine(1, bike.id, thb(750))])],
      }),
    );
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true });
    expect(await says(shop, b.orderId)).toEqual({
      total: thb(550),
      paid: thb(1300),
      open: 0,
      credit: thb(750),
    });
    await lineStands(b.orderId);
  });
});

describe("point 3: a kept deposit is never chosen by itself", () => {
  /** Rental 750 paid in cash; 1,500 of a 2,000 deposit kept for a scratch. */
  async function scratched() {
    const { order: orderId, rental, payment } = await click();
    const scratch = await charge(shop, orderId, {
      kind: "addition",
      total: thb(1500),
      groups: [[VAT_7, thb(1500)]],
    });
    const deposit = taken(
      await asStaff(owner, "record_deposit", shop, {
        order_id: orderId,
        kind: "deposit_in",
        amount: thb(2000),
        method: "cash",
      }),
    );
    const kept = taken(
      await asStaff(owner, "record_deposit", shop, {
        order_id: orderId,
        kind: "deposit_capture",
        amount: thb(1500),
        deposit_source_id: deposit.payment_id,
      }),
    );
    return { order: orderId, rental, scratch, payment, kept: kept.payment_id };
  }

  it("200 given back: it comes off the rental's payment and the rental; the scratch and its money are not touched", async () => {
    const s = await scratched();
    const before = noted(shop, s.order);
    const answer = refunded(
      await refundOrder(owner, shop, request(s.order, thb(200), thb(200))),
    );
    expect(answer.refunds!.map((r) => [r.refunds_payment_id, r.amount])).toEqual([
      [s.payment, thb(200)],
    ]);
    const [line] = await refundCharges(s.order);
    expect(line.snapshot.refund!.lines.map((l) => l.charge_id)).toEqual([s.rental]);
    const m = await money(shop, s.order);
    expect(m.charges.find((c) => c.charge_id === s.scratch)).toMatchObject({
      allocated: thb(1500),
      open: 0,
    });
    threeChecks(shop, s.order, before, thb(200), thb(200));
  });

  it("more than the rental's payment has, no payment named: refused with what the rental's payment has left", async () => {
    const s = await scratched();
    const called = await refundOrder(owner, shop, request(s.order, thb(800), thb(800)));
    expect(called.data).toEqual({
      ok: false,
      reason: "refund_exceeds_payment",
      left: thb(750),
    });
    expect(await refundRows(s.order)).toEqual([]);
  });

  it("the kept deposit is named: the money that was a deposit is given back, off the scratch", async () => {
    const s = await scratched();
    const before = noted(shop, s.order);
    const answer = refunded(
      await refundOrder(
        owner,
        shop,
        request(s.order, thb(300), thb(300), { payment_id: s.kept }),
      ),
    );
    expect(answer.refunds!.map((r) => [r.refunds_payment_id, r.amount])).toEqual([
      [s.kept, thb(300)],
    ]);
    const [line] = await refundCharges(s.order);
    expect(line.snapshot.refund!.lines.map((l) => l.charge_id)).toEqual([s.scratch]);
    threeChecks(shop, s.order, before, thb(300), thb(300));
  });

  it("the kept deposit named for more than it has: the rest comes off the rental's payment, never the other way round", async () => {
    const s = await scratched();
    const before = noted(shop, s.order);
    const answer = refunded(
      await refundOrder(
        owner,
        shop,
        request(s.order, thb(1600), thb(1600), { payment_id: s.kept }),
      ),
    );
    expect(answer.refunds!.map((r) => [r.refunds_payment_id, r.amount])).toEqual([
      [s.kept, thb(1500)],
      [s.payment, thb(100)],
    ]);
    threeChecks(shop, s.order, before, thb(1600), thb(1600));
  });

  it("a payment of another order: invalid_payment", async () => {
    const a = await click();
    const b = await click();
    const called = await refundOrder(
      owner,
      shop,
      request(a.order, thb(200), thb(200), { payment_id: b.payment }),
    );
    expect(called.data).toEqual({ ok: false, reason: "invalid_payment" });
  });
});

describe("sent again, and a key used for other money", () => {
  /** Row 10: paid 300 then 450, 500 back: two refund rows. */
  async function twoPayments() {
    const orderId = await makeOrder(shop);
    await charge(shop, orderId, { total: thb(750), groups: [[VAT_7, thb(750)]] });
    await pays(shop, orderId, thb(300), MONDAY);
    await pays(shop, orderId, thb(450), TUESDAY);
    return orderId;
  }

  it("two payments were used, the answer is lost: sent again it is the first answer, and still two rows and one line", async () => {
    const orderId = await twoPayments();
    const before = noted(shop, orderId);
    const sent = request(orderId, thb(500), thb(500));
    const first = refunded(await refundOrder(owner, shop, sent));
    expect(first.payment_ids).toHaveLength(2);
    const again = refunded(await refundOrder(owner, shop, sent));
    expect(again).toEqual({ ...first, repeat: true });
    // Written in one transaction, so at one time: by amount.
    expect(
      (await refundRows(orderId)).map((r) => r.amount).sort((a, b) => b - a),
    ).toEqual([thb(450), thb(50)]);
    expect(await refundCharges(orderId)).toHaveLength(1);
    threeChecks(shop, orderId, before, thb(500), thb(500));
  });

  it("paid too much and two payments: one call for the credit, one for each payment; sent again, the first answer", async () => {
    const orderId = await twoPayments();
    await pays(shop, orderId, thb(100), TUESDAY);
    expect((await money(shop, orderId)).credit).toBe(thb(100));
    const before = noted(shop, orderId);
    const sent = request(orderId, thb(600), thb(500));
    const first = refunded(await refundOrder(owner, shop, sent));
    expect(first).toMatchObject({
      amount: thb(600),
      lowered: thb(500),
      credit_refunded: thb(100),
      total: thb(250),
      paid: thb(250),
      credit: 0,
      open: 0,
    });
    expect(refunded(await refundOrder(owner, shop, sent))).toEqual({
      ...first,
      repeat: true,
    });
    threeChecks(shop, orderId, before, thb(600), thb(500));
  });

  it("the same key with another amount, another way, on another order, or the key of a payment: key_reused, nothing more stored", async () => {
    const { order: orderId } = await click();
    const sent = request(orderId, thb(200), thb(200));
    refunded(await refundOrder(owner, shop, sent));
    const before = noted(shop, orderId);
    for (const changed of [
      { amount: thb(100), lowers: thb(100) },
      { method: "transfer" },
      { order_id: (await click()).order },
    ]) {
      const called = await refundOrder(owner, shop, { ...sent, ...changed });
      expect(called.error).toBeNull();
      expect(called.data).toEqual({ ok: false, reason: "key_reused" });
    }
    const paymentKey = randomUUID();
    taken(
      await asStaff(owner, "record_payment", shop, {
        order_id: (await click(shop, thb(100))).order,
        amount: thb(50),
        method: "cash",
        idempotency_key: paymentKey,
      }),
    );
    expect(
      (
        await refundOrder(
          owner,
          shop,
          request(orderId, thb(100), thb(100), { idempotency_key: paymentKey }),
        )
      ).data,
    ).toEqual({ ok: false, reason: "key_reused" });
    expect(await refundRows(orderId)).toHaveLength(1);
    threeChecks(shop, orderId, before, 0, 0);
  });

  it("no key: idempotency_key_required", async () => {
    const { order: orderId } = await click();
    const keyless: Record<string, unknown> = request(orderId, thb(200), thb(200));
    delete keyless.idempotency_key;
    expect((await refundOrder(owner, shop, keyless)).data).toEqual({
      ok: false,
      reason: "idempotency_key_required",
    });
  });
});

describe("who may call", () => {
  const setRefund = (on: boolean) => {
    const done = sql(
      `update platform.tenants set staff_can_refund = ${on} where id = '${shop.id}';`,
    );
    if (done.failed) throw new Error(done.failed);
  };

  it("staff who may not refund, a mechanic, a driver and another shop's owner: not_allowed; the server has no way in at all; nothing stored", async () => {
    const { order: orderId } = await click();
    setRefund(false);
    for (const client of [
      shop.members.staff.db,
      shop.members.mechanic.db,
      shop.members.driver.db,
      other.members.owner.db,
    ]) {
      const called = await refundOrder(
        client,
        shop,
        request(orderId, thb(200), thb(200)),
      );
      expect(called.error).toBeNull();
      expect(called.data).toEqual({ ok: false, reason: "not_allowed" });
    }
    // The server is granted nothing: a refund is a person's act.
    const server = await refundOrder(
      serviceClient(),
      shop,
      request(orderId, thb(200), thb(200)),
    );
    expect(server.data).toBeNull();
    expect(server.error?.code).toBe("42501");
    expect(await refundRows(orderId)).toEqual([]);
  });

  it("nobody signed in: no way in at all", async () => {
    const { order: orderId } = await click();
    const called = await refundOrder(
      anonClient(),
      shop,
      request(orderId, thb(200), thb(200)),
    );
    expect(called.data).toBeNull();
    expect(called.error).not.toBeNull();
    expect(await refundRows(orderId)).toEqual([]);
  });

  it("another shop's order, asked for under one's own shop: not_found", async () => {
    const { order: theirs } = await click(other);
    const called = await refundOrder(owner, shop, request(theirs, thb(200), thb(200)));
    expect(called.data).toEqual({ ok: false, reason: "not_found" });
    expect(await refundRows(theirs)).toEqual([]);
  });

  it("staff, once the shop lets staff refund; a manager always", async () => {
    setRefund(true);
    try {
      for (const client of [shop.members.staff, shop.members.manager]) {
        const { order: orderId } = await click();
        refunded(
          await refundOrder(client.db, shop, request(orderId, thb(200), thb(200))),
        );
        expect((await refundRows(orderId)).map((r) => r.recorded_by)).toEqual([
          client.id,
        ]);
      }
    } finally {
      setRefund(false);
    }
  });

  it("an archived order: order_archived", async () => {
    const { order: orderId } = await click();
    await serviceClient()
      .from("orders")
      .update({ status: "archived", archived_at: new Date().toISOString() })
      .eq("id", orderId)
      .throwOnError();
    expect(
      (await refundOrder(owner, shop, request(orderId, thb(200), thb(200)))).data,
    ).toEqual({ ok: false, reason: "order_archived" });
    expect(await refundRows(orderId)).toEqual([]);
  });

  it("a request our own code could not have sent is raised: a key it does not know, a card, no lowering, a time ahead", async () => {
    const { order: orderId } = await click();
    for (const bad of [
      { surprise: true },
      { method: "card" },
      { lowers: null },
      { total: null },
      { credit: null },
      { amount: 0 },
      { received_at: new Date(Date.now() + 3_600_000).toISOString() },
      { source: "provider" },
    ]) {
      const called = await refundOrder(owner, shop, {
        ...request(orderId, thb(200), thb(200)),
        ...bad,
      });
      expect(called.error?.code, JSON.stringify(bad)).toBe("22023");
    }
    expect(await refundRows(orderId)).toEqual([]);
  });

  it("a reason and a time are on the refund row", async () => {
    const { order: orderId } = await click();
    const at = new Date(Date.now() - 3_600_000).toISOString();
    refunded(
      await refundOrder(
        owner,
        shop,
        request(orderId, thb(200), thb(200), {
          note: "Unhappy with the bike",
          received_at: at,
          method: "transfer",
        }),
      ),
    );
    const [row] = (await refundRows(orderId)) as unknown as {
      note: string;
      received_at: string;
      method: string;
    }[];
    expect([row.note, Date.parse(row.received_at), row.method]).toEqual([
      "Unhappy with the bike",
      Date.parse(at),
      "transfer",
    ]);
  });
});

describe("a currency without decimals", () => {
  it("750 yen at 10%, 200 back: whole yen, VAT 18; total 550, paid 550", async () => {
    const tokyo = await createTenant("refund-after-jpy", {
      country: "JP",
      currency: "JPY",
      locale: "ja-JP",
      timezone: "Asia/Tokyo",
    });
    try {
      const orderId = await makeOrder(tokyo);
      await charge(tokyo, orderId, { total: 750, groups: [[1000, 750]] });
      await pays(tokyo, orderId, 750);
      const before = noted(tokyo, orderId);
      const answer = refunded(
        await refundOrder(tokyo.members.owner.db, tokyo, request(orderId, 200, 200)),
      );
      expect(answer).toMatchObject({
        amount: 200,
        lowered: 200,
        total: 550,
        paid: 550,
        open: 0,
      });
      expect(answer.refunds![0].vat).toBe(18);
      const [line] = await refundCharges(orderId);
      expect([line.total, line.tax_total]).toEqual([-200, -18]);
      threeChecks(tokyo, orderId, before, 200, 200);
      expect(brokenInvariants(tokyo)).toEqual([]);
    } finally {
      await deleteTenant(tokyo);
    }
  }, 120_000);
});

describe("the VAT of the order and of the papers is the same number", () => {
  /** The papers' VAT: tax invoices less credit notes. */
  const paperVat = async (orderId: string) =>
    (await papers(orderId)).reduce(
      (sum, p) =>
        sum + (p.kind === "TI" ? vatOf(p) : p.kind === "CN" ? -vatOf(p) : 0),
      0,
    );

  it("after each of three refunds that empty the invoice: 200, 100, then the rest", async () => {
    const { order: orderId } = await click(registered);
    const db = registered.members.owner.db;
    expect(vatOfOrder(orderId)).toBe(4907);
    for (const amount of [thb(200), thb(100), thb(450)]) {
      const before = noted(registered, orderId);
      refunded(await refundOrder(db, registered, request(orderId, amount, amount)));
      threeChecks(registered, orderId, before, amount, amount);
      expect(vatOfOrder(orderId)).toBe(await paperVat(orderId));
    }
    // Nothing left of either, to the satang.
    expect([totalOf(orderId), vatOfOrder(orderId), await paperVat(orderId)]).toEqual([
      0, 0, 0,
    ]);
    // Some forty readings of the database, one process each.
  }, 60_000);

  it("with money paid too much on the same invoice (taxed at the shop's rate): the lowering carries its share of the refund row's VAT", async () => {
    const taxed = await createTenant("refund-after-vat", BANGKOK);
    try {
      await defaultTaxRate(taxed, VAT_7);
      await switchOn(taxed);
      const { order: orderId } = await click(taxed, thb(850));
      const db = taxed.members.owner.db;
      // The invoice: 850 at 7%, VAT 55.61. The order: 750, VAT 49.07.
      expect(await paperVat(orderId)).toBe(5561);
      const answer = refunded(
        await refundOrder(db, taxed, request(orderId, thb(300), thb(200))),
      );
      // The credit note: 300 at 7%, VAT 19.63; two thirds of it lower the order.
      expect(answer.refunds![0].vat).toBe(1963);
      const [line] = await refundCharges(orderId);
      expect(line.tax_total).toBe(-1309);
      expect(vatOfOrder(orderId)).toBe(await paperVat(orderId));
      expect(brokenInvariants(taxed)).toEqual([]);
      expect(brokenChecks(taxed)).toEqual([]);
    } finally {
      await deleteTenant(taxed);
    }
  }, 120_000);
});

describe("a paper that can't be made never stops the money", () => {
  it("a shop that is not registered took VAT: no receipt and no refund receipt can be made; the refund and its line are stored all the same", async () => {
    const plain = await createTenant("refund-after-plain", BANGKOK);
    try {
      await switchOn(plain, { registered: false });
      const { order: orderId } = await click(plain);
      expect(await papers(orderId)).toEqual([]);
      const before = noted(plain, orderId);
      const answer = refunded(
        await refundOrder(
          plain.members.owner.db,
          plain,
          request(orderId, thb(200), thb(200)),
        ),
      );
      expect(answer).toMatchObject({ total: thb(550), paid: thb(550), open: 0 });
      expect(await papers(orderId)).toEqual([]);
      expect(await refundRows(orderId)).toHaveLength(1);
      expect(await refundCharges(orderId)).toHaveLength(1);
      threeChecks(plain, orderId, before, thb(200), thb(200));
    } finally {
      await deleteTenant(plain);
    }
  }, 120_000);
});
