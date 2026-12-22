/**
 * Deposit follow-ups after the Fable reviews of PR 102, 103 and 105
 * (migration 20261206000100_platform_deposit_fixes), each written red first:
 *
 *   1  order_money_core()'s deposit_required leaves a cancelled rental's
 *      deposit out (Mark, 2 Dec 2026; the same rule as order_deposits), and
 *      every reader of the deposit behaves with one rental cancelled: the
 *      other bike still asks for its own at pickup, nothing becomes
 *      refundable or archivable that should not
 *   2  a deposit taken is never dropped from the page when no rental asks
 *      for one any more (its rental, or the whole order, cancelled)
 *   3  a deposit_in or deposit_hold that a reversal undid is not held, not
 *      taken, and nothing can be drawn on it
 *   4  a deposit on a line that names no rental is the order's own (§6.4:
 *      a deposit is a rental's or the order's), and nothing is asked once
 *      every rental is cancelled
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { depositOwed, depositStatus } from "@/lib/order-view";
import { orderViewFrom } from "@/lib/order-view-read";
import { createTenant, deleteTenant, sql, type TestTenant } from "./helpers";
import {
  addCharge,
  asStaff,
  brokenInvariants,
  makeOrder,
  money,
  serverPays,
  taken,
} from "./ledger";
import {
  asSeen,
  cancelRental,
  chargesOf,
  creditLine,
  plainCharge,
} from "./order-edits";
import {
  answer,
  between,
  archiveOrder,
  cancel,
  customer,
  minutes,
  pickUp,
  returnRental,
  statusOf,
  vehicle,
} from "./order-status";
import { archiveSettled } from "./order-jobs";
import { orderDeposits, orderView, serverDeposit } from "./order-reads";

const staff = (t: TestTenant) => t.members.staff.db;
const iso = (d: Date) => d.toISOString();
const DAY = 86_400_000;

let shop: TestTenant;
beforeAll(async () => {
  shop = await createTenant("deposit-fixes", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
}, 60_000);
afterAll(async () => {
  if (shop) expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});

type Made = { orderId: string; rentalIds: string[]; bikeId: string };

/**
 * A reserved staff order of one bike per entry of `deposits` (each its own
 * unit, 50,000 a rental, that line's deposit), from `from` to `to` minutes
 * from now. `orderLine`: a fee line naming no rental, with its own deposit.
 */
async function book(
  deposits: number[],
  from = 60 * 300,
  to = 60 * 324,
  orderLine: { amount: number; deposit: number } | null = null,
): Promise<Made> {
  const bike = await vehicle(shop, deposits.length);
  const who = await customer(shop);
  // One reading of the clock: the page counts the rental's days.
  const { start, end } = between(from, to);
  const lines: Record<string, unknown>[] = deposits.map((deposit, rental) => ({
    rental,
    kind: "period",
    product_id: bike.id,
    product_type: "vehicle",
    period_start: iso(start),
    period_end: iso(end),
    amount: 50_000,
    deposit,
  }));
  if (orderLine)
    lines.push({
      kind: "fee",
      amount: orderLine.amount,
      deposit: orderLine.deposit,
    });
  const total = 50_000 * deposits.length + (orderLine?.amount ?? 0);
  const { data, error } = await staff(shop).rpc("create_order", {
    p_tenant_id: shop.id,
    p_order: {
      channel: "walk_in",
      mode: "staff",
      action: "reserve",
      customer_id: who,
      lines: deposits.map((_, i) => ({
        product_id: bike.id,
        location_id: shop.locationId,
        starts_at: iso(start),
        ends_at: iso(end),
        quantity: 1,
        unit_ids: [bike.units[i]],
      })),
      charges: [
        {
          kind: "booking",
          priced_at: iso(new Date()),
          total,
          tax_total: 0,
          deposit:
            deposits.reduce((s, d) => s + d, 0) + (orderLine?.deposit ?? 0),
          rate_groups: [],
          snapshot: { non_taxable: total },
          lines,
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
  if (!made.ok) throw new Error(JSON.stringify(made));
  return {
    orderId: made.order_id,
    rentalIds: made.lines.map((l) => l.rental_id),
    bikeId: bike.id,
  };
}

/** Cancels rental `index` of a paid one-charge order (its money credited). */
async function cancelOne(m: Made, index: number) {
  const [booking] = chargesOf(m.orderId);
  const done = await cancelRental(
    staff(shop),
    shop,
    m.orderId,
    m.rentalIds[index],
    {
      priced_as: "booked",
      replace: [asSeen(booking)],
      charges: [
        plainCharge("difference", [creditLine(index, m.bikeId, 50_000)]),
      ],
    },
  );
  expect(done.error, done.error?.message).toBeNull();
  expect((done.data as { ok: boolean }).ok, JSON.stringify(done.data)).toBe(
    true,
  );
}

const cashDeposit = async (orderId: string, amount: number, at: Date) =>
  taken(
    await asStaff(staff(shop), "record_deposit", shop, {
      order_id: orderId,
      kind: "deposit_in",
      amount,
      method: "cash",
      received_at: iso(at),
    }),
  ).payment_id;

const page = async (orderId: string) =>
  orderViewFrom(
    (await orderView(staff(shop), shop, orderId)) as never,
    new Date(),
  );

// ------------------------------------------------------------------ 1

describe("1: order_money_core()'s deposit_required leaves a cancelled rental's deposit out", () => {
  it("two bikes at 20,000 each, paid, one cancelled: 20,000 required, the same as order_deposits", async () => {
    const m = await book([20_000, 20_000]);
    await serverPays(shop, m.orderId, 100_000);
    expect((await money(shop, m.orderId)).deposit_required).toBe(40_000);
    await cancelOne(m, 1);
    const sums = await money(shop, m.orderId);
    const d = await orderDeposits(staff(shop), shop, m.orderId);
    expect(sums.deposit_required).toBe(20_000);
    expect(sums.deposit_required).toBe(d.required_total);
    // The deposit is never in the money: the cancelled bike's 50,000 is credit.
    expect(sums.credit).toBe(50_000);
  });

  it("the other bike still asks for its own deposit at pickup; taken, held; nothing refundable beyond it; archive refused until it is returned", async () => {
    const m = await book([20_000, 20_000], -120, 24 * 60);
    await serverPays(shop, m.orderId, 100_000);
    await cancelOne(m, 1);

    // Before pickup: the other bike's 20,000 is owed at pickup, nothing else.
    let view = await page(m.orderId);
    expect(view.deposits.map((x) => [x.rentalId, x.amount])).toEqual([
      [m.rentalIds[0], 20_000],
    ]);
    expect(depositStatus(view.deposits[0])).toEqual({
      key: "requiredAtPickup",
      owed: true,
    });
    expect(depositOwed(view.deposits)).toBe(true);

    // Taken at pickup: 20,000 held, the required amount unchanged.
    const cash = await cashDeposit(m.orderId, 20_000, minutes(-5));
    expect((await answer(pickUp(staff(shop), shop, m.orderId))).ok).toBe(true);
    let sums = await money(shop, m.orderId);
    expect([sums.deposit_required, sums.deposit_held]).toEqual([
      20_000, 20_000,
    ]);
    view = await page(m.orderId);
    expect(depositOwed(view.deposits)).toBe(false);

    // No more than what is held can be handed back (the cancelled bike's
    // 20,000 was never taken, so it is not there to refund).
    const tooMuch = await asStaff(staff(shop), "record_deposit", shop, {
      order_id: m.orderId,
      kind: "deposit_out",
      amount: 20_001,
      method: "cash",
      deposit_source_id: cash,
      received_at: iso(minutes(-1)),
    });
    expect(tooMuch.data).toMatchObject({
      ok: false,
      reason: "deposit_exceeded",
      left: 20_000,
    });

    // Returned, with the deposit still held: no archive, by hand or by the job.
    expect(
      (await answer(returnRental(staff(shop), shop, m.orderId, m.rentalIds[0])))
        .ok,
    ).toBe(true);
    // The cancelled bike's credit is refunded, so only the deposit is left.
    taken(
      await asStaff(shop.members.owner.db, "record_refund", shop, {
        order_id: m.orderId,
        amount: 50_000,
        method: "cash",
        received_at: iso(minutes(0)),
      }),
    );
    sums = await money(shop, m.orderId);
    expect([sums.credit, sums.balance, sums.deposit_held]).toEqual([
      0, 0, 20_000,
    ]);
    expect(
      await answer(archiveOrder(shop.members.owner.db, shop, m.orderId)),
    ).toMatchObject({ ok: false, reason: "deposit_held" });
    archiveSettled(shop, new Date(Date.now() + 30 * DAY));
    expect(statusOf(m.orderId)).toBe("booked");

    // Handed back: archived.
    taken(
      await asStaff(staff(shop), "record_deposit", shop, {
        order_id: m.orderId,
        kind: "deposit_out",
        amount: 20_000,
        method: "cash",
        deposit_source_id: cash,
        received_at: iso(minutes(0)),
      }),
    );
    expect(
      await answer(archiveOrder(shop.members.owner.db, shop, m.orderId)),
    ).toMatchObject({ ok: true });
  });

  it("the whole order cancelled with a deposit held: nothing required, the deposit still held to hand back", async () => {
    const m = await book([20_000, 20_000]);
    await cashDeposit(m.orderId, 20_000, minutes(-5));
    expect(
      await answer(
        cancel(staff(shop), shop, m.orderId, "customer", "customer_request"),
      ),
    ).toMatchObject({ ok: true });
    const sums = await money(shop, m.orderId);
    expect([sums.deposit_required, sums.deposit_held]).toEqual([0, 20_000]);
    const d = await orderDeposits(staff(shop), shop, m.orderId);
    expect([d.required_total, d.held]).toEqual([0, 20_000]);
    // Item 2: the page still shows it, never as owed.
    const view = await page(m.orderId);
    expect(view.deposits.map((x) => [x.amount, x.mode])).toEqual([
      [20_000, "charge"],
    ]);
    expect(depositStatus(view.deposits[0])).toMatchObject({ key: "charged" });
    expect(depositOwed(view.deposits)).toBe(false);
  });
});

// ------------------------------------------------------------------ 2

describe("2: a deposit taken stays on the page when no rental asks for one", () => {
  it("two bikes, one with a 20,000 cash deposit, taken, then that rental cancelled: one deposit, 20,000 to hand back", async () => {
    const m = await book([20_000, 0]);
    await serverPays(shop, m.orderId, 100_000);
    const at = minutes(-5);
    await cashDeposit(m.orderId, 20_000, at);
    await cancelOne(m, 0);
    const d = await orderDeposits(staff(shop), shop, m.orderId);
    expect(d.required).toEqual([]);
    expect([d.held, d.taken.length]).toEqual([20_000, 1]);
    const view = await page(m.orderId);
    expect(view.deposits).toHaveLength(1);
    expect(view.deposits[0]).toMatchObject({
      amount: 20_000,
      mode: "charge",
      events: [{ type: "charged", amount: 20_000 }],
    });
    expect(depositOwed(view.deposits)).toBe(false);
    expect(view.totals.deposit).toBe(0);
  });
});

// ------------------------------------------------------------------ 3

/** A reversal of `paymentId` written by hand: no function writes one today. */
function reverseByHand(orderId: string, paymentId: string, amount: number) {
  const done = sql(`
    insert into platform.payments (
      tenant_id, order_id, kind, amount, currency, reverses_payment_id,
      provider, provider_ref, source, received_at)
    values ('${shop.id}', '${orderId}', 'reversal', ${amount}, 'THB',
      '${paymentId}', 'test', 'rev-${paymentId}', 'provider', now());`);
  if (done.failed) throw new Error(done.failed);
}

describe("3: a deposit that a reversal undid is not held or taken (review of PR 103, N7)", () => {
  // record_reversal() takes a refund, a chargeback or a deposit return
  // only; a deposit_in or deposit_hold undone (a transfer that bounced, a
  // provider's hold taken back) has no writer before Phase 7, so the row is
  // written by hand. The reads and the ledger must still not count it.
  it("a deposit_in reversed: not in taken, held 0 in both reads, nothing can be returned from it; the page asks for the deposit again", async () => {
    const m = await book([10_000]);
    const cash = await cashDeposit(m.orderId, 10_000, minutes(-5));
    expect((await money(shop, m.orderId)).deposit_held).toBe(10_000);
    reverseByHand(m.orderId, cash, 10_000);

    const d = await orderDeposits(staff(shop), shop, m.orderId);
    expect(d.taken).toEqual([]);
    expect(d.held).toBe(0);
    expect((await money(shop, m.orderId)).deposit_held).toBe(0);
    const back = await asStaff(staff(shop), "record_deposit", shop, {
      order_id: m.orderId,
      kind: "deposit_out",
      amount: 1,
      method: "cash",
      deposit_source_id: cash,
      received_at: iso(minutes(0)),
    });
    expect(back.data).toMatchObject({
      ok: false,
      reason: "deposit_exceeded",
      left: 0,
    });
    const view = await page(m.orderId);
    expect(view.deposits).toHaveLength(1);
    expect(view.deposits[0].events).toEqual([]);
    expect(depositStatus(view.deposits[0])).toEqual({
      key: "requiredAtPickup",
      owed: true,
    });
  });

  it("a deposit_hold reversed: not in taken, holds_open 0 in both reads, nothing can be released from it", async () => {
    const m = await book([10_000]);
    const hold = await serverDeposit(shop, m.orderId, "deposit_hold", 10_000);
    expect((await money(shop, m.orderId)).holds_open).toBe(10_000);
    reverseByHand(m.orderId, hold, 10_000);
    const d = await orderDeposits(staff(shop), shop, m.orderId);
    expect([d.taken.length, d.holds_open]).toEqual([0, 0]);
    expect((await money(shop, m.orderId)).holds_open).toBe(0);
    const release = sql(`
      select platform_private.deposit_left('${hold}');`).out;
    expect(release).toBe("0");
    const view = await page(m.orderId);
    expect(view.deposits[0].events).toEqual([]);
  });
});

// ------------------------------------------------------------------ 4

describe("4: a deposit on a line with no rental is the order's own (§6.4)", () => {
  it("a bike's 20,000 and a fee line's 5,000: the bike asks 20,000, the order 5,000; 25,000 in both reads and on the page", async () => {
    const m = await book([20_000], 60 * 300, 60 * 324, {
      amount: 1_000,
      deposit: 5_000,
    });
    const d = await orderDeposits(staff(shop), shop, m.orderId);
    expect(d.required).toEqual([{ rental_id: m.rentalIds[0], amount: 20_000 }]);
    expect([d.order_required, d.required_total]).toEqual([5_000, 25_000]);
    expect((await money(shop, m.orderId)).deposit_required).toBe(25_000);
    const view = await page(m.orderId);
    expect(view.deposits.map((x) => x.amount)).toEqual([20_000, 5_000]);
    expect(view.totals.deposit).toBe(25_000);
  });

  it("the order's own deposit is asked while a rental is live; with every rental cancelled, nothing", async () => {
    const m = await book([0, 0], 60 * 300, 60 * 324, {
      amount: 1_000,
      deposit: 5_000,
    });
    await serverPays(shop, m.orderId, 101_000);
    await cancelOne(m, 0);
    expect((await money(shop, m.orderId)).deposit_required).toBe(5_000);
    expect(
      (await orderDeposits(staff(shop), shop, m.orderId)).order_required,
    ).toBe(5_000);
    expect(
      await answer(
        cancel(staff(shop), shop, m.orderId, "customer", "customer_request"),
      ),
    ).toMatchObject({ ok: true });
    const d = await orderDeposits(staff(shop), shop, m.orderId);
    expect([d.order_required, d.required_total]).toEqual([0, 0]);
    expect((await money(shop, m.orderId)).deposit_required).toBe(0);
  });

  // "Every rental cancelled" means the order had rentals: an order with none
  // at all (a sale, a charge added by hand) still asks for its own deposit.
  it("an order with no rental at all: its charge's 5,000 deposit is asked, in both reads", async () => {
    const o = await makeOrder(shop);
    await addCharge(shop, o, { total: 1_000, deposit: 5_000 });
    const d = await orderDeposits(staff(shop), shop, o);
    expect([d.order_required, d.required_total]).toEqual([5_000, 5_000]);
    expect((await money(shop, o)).deposit_required).toBe(5_000);
  });
});
