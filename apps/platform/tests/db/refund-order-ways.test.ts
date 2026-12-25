/**
 * platform.refund_order() (20270101003750), fourth file: which money a
 * refund may take, and by which way. MONEY.
 *
 *  - Paid too much on an order that a kept deposit paid: that money can be
 *    given back with no payment named. The lowering still never takes a kept
 *    deposit by itself.
 *  - record_refund()'s own `credit_changed` (it carries `owed`) never
 *    reaches the window in that shape.
 *  - "Credit card", the bank's terminal (`terminal`, 20270101003740): only
 *    with the terminal's payment named, never more than it has left, never
 *    spread over other payments.
 *  - An old screen: what the order costs as the window showed it is compared
 *    under the order's row, so a refund is not given twice.
 *
 * All amounts are satang.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, sql, type Db, type TestTenant } from "./helpers";
import { asStaff, brokenInvariants, makeOrder, money, payments, taken } from "./ledger";
import { BANGKOK, brokenChecks, papers, switchOn } from "./papers";
import {
  charge,
  noted,
  openParts,
  pays,
  refundCharges,
  refunded,
  refundOrder,
  request,
  threeChecks,
  totalOf,
} from "./refund-order";

const thb = (baht: number) => Math.round(baht * 100);
const VAT_7 = 700;

let shop: TestTenant;
let registered: TestTenant;
let owner: Db;

beforeAll(async () => {
  [shop, registered] = await Promise.all([
    createTenant("refund-ways", BANGKOK),
    createTenant("refund-ways-ti", BANGKOK),
  ]);
  owner = shop.members.owner.db;
  await switchOn(registered);
}, 180_000);

afterAll(async () => {
  try {
    for (const tenant of [shop, registered])
      if (tenant) expect(brokenInvariants(tenant)).toEqual([]);
    if (registered) expect(brokenChecks(registered)).toEqual([]);
  } finally {
    await Promise.all([shop, registered].map((t) => deleteTenant(t)));
  }
}, 180_000);

const seven = (baht: number) => ({
  total: thb(baht),
  groups: [[VAT_7, thb(baht)] as [number, number]],
});

/** The Click, 750, not paid. */
async function click(tenant: TestTenant = shop) {
  const order = await makeOrder(tenant);
  return { order, rental: await charge(tenant, order, seven(750)) };
}

/** A deposit in cash, and what is kept of it: the payment made from it. */
async function keeps(order: string, baht: number) {
  const deposit = taken(
    await asStaff(owner, "record_deposit", shop, {
      order_id: order,
      kind: "deposit_in",
      amount: thb(baht),
      method: "cash",
    }),
  );
  return taken(
    await asStaff(owner, "record_deposit", shop, {
      order_id: order,
      kind: "deposit_capture",
      amount: thb(baht),
      deposit_source_id: deposit.payment_id,
    }),
  ).payment_id as string;
}

/** The price of a charge goes down after it was paid: money paid too much. */
const lowerPrice = (order: string, of: string, baht: number, tenant = shop) =>
  charge(tenant, order, {
    kind: "difference",
    ...seven(-baht),
    snapshot: { difference_of: [of] },
  });

const refundRows = async (order: string) =>
  (await payments(order)).filter((p) => p.kind === "refund");
const from = (answer: { refunds?: { refunds_payment_id: string; amount: number }[] }) =>
  answer.refunds!.map((r) => [r.refunds_payment_id, r.amount]);
const says = async (order: string, tenant = shop) => {
  const m = await money(tenant, order);
  return { total: totalOf(order), paid: m.paid, open: m.open, credit: m.credit };
};

describe("paid too much on an order that a kept deposit paid", () => {
  /** The Click never paid, 750 kept from the deposit, then 90 cheaper. */
  async function paidByDeposit() {
    const c = await click();
    const kept = await keeps(c.order, 750);
    await lowerPrice(c.order, c.rental, 90);
    expect(await says(c.order)).toEqual({
      total: thb(660), paid: thb(750), open: 0, credit: thb(90),
    });
    return { ...c, kept };
  }

  it("the 90 is given back, no payment named, and no line is stored", async () => {
    const s = await paidByDeposit();
    const before = noted(shop, s.order);
    const answer = refunded(await refundOrder(owner, shop, request(s.order, thb(90), 0)));
    expect(from(answer)).toEqual([[s.kept, thb(90)]]);
    expect([answer.lowered, answer.credit_refunded, answer.charge_id]).toEqual([
      0, thb(90), null,
    ]);
    expect(await says(s.order)).toEqual({
      total: thb(660), paid: thb(660), open: 0, credit: 0,
    });
    threeChecks(shop, s.order, before, thb(90), 0);
  });

  it("more than the 90: the lowering would take the kept deposit; at most 90, nothing stored", async () => {
    const s = await paidByDeposit();
    const called = await refundOrder(owner, shop, request(s.order, thb(200), thb(110)));
    expect(called.data).toEqual({
      ok: false, reason: "refund_exceeds_payment", left: thb(90),
    });
    expect(await refundRows(s.order)).toEqual([]);
  });

  it("the kept deposit named: 200 comes off it, 90 paid too much and 110 lower", async () => {
    const s = await paidByDeposit();
    const before = noted(shop, s.order);
    const answer = refunded(
      await refundOrder(
        owner, shop, request(s.order, thb(200), thb(110), { payment_id: s.kept }),
      ),
    );
    expect(from(answer)).toEqual([[s.kept, thb(200)]]);
    expect(await says(s.order)).toEqual({
      total: thb(550), paid: thb(550), open: 0, credit: 0,
    });
    threeChecks(shop, s.order, before, thb(200), thb(110));
  });

  /** Rental 750 in cash, scratch 1,500 from the deposit, scratch 100 cheaper. */
  async function scratchCheaper() {
    const c = await click();
    const cash = await pays(shop, c.order, thb(750));
    const scratch = await charge(shop, c.order, { kind: "addition", ...seven(1500) });
    const kept = await keeps(c.order, 1500);
    await lowerPrice(c.order, scratch, 100);
    return { ...c, cash, scratch, kept };
  }

  it("beside a payment in cash: 100 paid too much off the kept deposit, 200 lower off the cash", async () => {
    const s = await scratchCheaper();
    const before = noted(shop, s.order);
    const answer = refunded(
      await refundOrder(owner, shop, request(s.order, thb(300), thb(200))),
    );
    expect(from(answer)).toEqual([
      [s.kept, thb(100)],
      [s.cash, thb(200)],
    ]);
    const [line] = await refundCharges(s.order);
    expect(line.snapshot.refund!.lines.map((l) => l.charge_id)).toEqual([s.rental]);
    threeChecks(shop, s.order, before, thb(300), thb(200));
  });

  it("the most that can be given back there is 850: the cash and the 100, not a satang more", async () => {
    const s = await scratchCheaper();
    expect(
      (await refundOrder(owner, shop, request(s.order, thb(850) + 1, thb(750) + 1))).data,
    ).toEqual({ ok: false, reason: "refund_exceeds_payment", left: thb(850) });
    expect(await refundRows(s.order)).toEqual([]);
    const before = noted(shop, s.order);
    refunded(await refundOrder(owner, shop, request(s.order, thb(850), thb(750))));
    threeChecks(shop, s.order, before, thb(850), thb(750));
  });
});

describe("record_refund()'s own credit_changed", () => {
  it("is answered as open_changed, without its 'owed', and nothing is stored", async () => {
    const c = await click();
    await pays(shop, c.order, thb(750));
    const asked = JSON.stringify(request(c.order, thb(200), thb(200)));
    // The core stands in for the moment it disagrees: in a transaction of
    // its own that is undone, so nobody else ever sees it.
    const ran = sql(`
      begin;
      create or replace function platform_private.record_refund(p_tenant_id uuid, p_refund jsonb, p_staff boolean)
      returns jsonb language sql security definer set search_path = '' set lock_timeout = '6s'
      as $f$ select '{"ok": false, "reason": "credit_changed", "owed": 12300}'::jsonb $f$;
      select set_config('request.jwt.claims',
        '${JSON.stringify({ sub: shop.members.owner.id, role: "authenticated" })}', true);
      set local role authenticated;
      select 'answer ' || platform.refund_order('${shop.id}', '${asked}'::jsonb)::text;
      rollback;`);
    expect(ran.failed).toBe("");
    const line = ran.out.split("\n").find((l) => l.startsWith("answer "))!;
    expect(JSON.parse(line.slice("answer ".length))).toEqual({
      ok: false,
      reason: "open_changed",
    });
    expect(await refundRows(c.order)).toEqual([]);
  });
});

describe("by credit card: the bank's terminal", () => {
  const paidBy = async (order: string, baht: number, method: string, tenant = shop) =>
    taken(
      await asStaff(tenant.members.owner.db, "record_payment", tenant, {
        order_id: order,
        amount: thb(baht),
        method,
      }),
    ).payment_id as string;
  const byCard = (order: string, baht: number, lowers: number, payment?: string) =>
    request(order, thb(baht), thb(lowers), {
      method: "terminal",
      ...(payment ? { payment_id: payment } : {}),
    });

  it("200 of 750 back on the card that paid: the order is 200 lower, with its credit note", async () => {
    const c = await click(registered);
    const card = await paidBy(c.order, 750, "terminal", registered);
    const before = noted(registered, c.order);
    const sent = byCard(c.order, 200, 200, card);
    const db = registered.members.owner.db;
    const answer = refunded(await refundOrder(db, registered, sent));
    expect(answer.refunds!.map((r) => [r.refunds_payment_id, r.amount, r.method])).toEqual([
      [card, thb(200), "terminal"],
    ]);
    expect(await says(c.order, registered)).toEqual({
      total: thb(550), paid: thb(550), open: 0, credit: 0,
    });
    threeChecks(registered, c.order, before, thb(200), thb(200));
    expect((await papers(c.order)).map((p) => p.kind).sort()).toEqual(["CN", "TI"]);
    // Sent again: the first answer. The same key by another way: refused.
    expect(refunded(await refundOrder(db, registered, sent)).repeat).toBe(true);
    expect(
      (await refundOrder(db, registered, { ...sent, method: "cash" })).data,
    ).toEqual({ ok: false, reason: "key_reused" });
    expect(await refundRows(c.order)).toHaveLength(1);
  });

  it("no payment named: raised, nothing stored", async () => {
    const c = await click();
    await paidBy(c.order, 750, "terminal");
    const called = await refundOrder(owner, shop, byCard(c.order, 200, 200));
    expect(called.error?.code).toBe("22023");
    expect(await refundRows(c.order)).toEqual([]);
  });

  it.each(["cash", "transfer", "other"])(
    "a payment that came by %s: invalid_payment, nothing stored",
    async (method) => {
      const c = await click();
      const other = await paidBy(c.order, 750, method);
      expect(
        (await refundOrder(owner, shop, byCard(c.order, 200, 200, other))).data,
      ).toEqual({ ok: false, reason: "invalid_payment" });
      expect(await refundRows(c.order)).toEqual([]);
    },
  );

  it("a kept deposit is no card payment either", async () => {
    const c = await click();
    const kept = await keeps(c.order, 750);
    expect(
      (await refundOrder(owner, shop, byCard(c.order, 200, 200, kept))).data,
    ).toEqual({ ok: false, reason: "invalid_payment" });
  });

  it("450 in cash and 300 by card, 500 back by card: at most the card's 300, never spread", async () => {
    const c = await click();
    await paidBy(c.order, 450, "cash");
    const card = await paidBy(c.order, 300, "terminal");
    expect(
      (await refundOrder(owner, shop, byCard(c.order, 500, 500, card))).data,
    ).toEqual({ ok: false, reason: "refund_exceeds_payment", left: thb(300) });
    expect(await refundRows(c.order)).toEqual([]);
    const before = noted(shop, c.order);
    expect(
      from(refunded(await refundOrder(owner, shop, byCard(c.order, 300, 300, card)))),
    ).toEqual([[card, thb(300)]]);
    threeChecks(shop, c.order, before, thb(300), thb(300));
    // What is left of it now is nothing.
    expect(
      (await refundOrder(owner, shop, byCard(c.order, 1, 1, card))).data,
    ).toEqual({ ok: false, reason: "refund_exceeds_payment", left: 0 });
  });

  it("two cards: only the one named", async () => {
    const c = await click();
    const first = await paidBy(c.order, 450, "terminal");
    await paidBy(c.order, 300, "terminal");
    const before = noted(shop, c.order);
    expect(
      from(refunded(await refundOrder(owner, shop, byCard(c.order, 400, 400, first)))),
    ).toEqual([[first, thb(400)]]);
    threeChecks(shop, c.order, before, thb(400), thb(400));
  });

  it("paid too much on that card: 90 paid too much and 110 lower, one row on the card", async () => {
    const c = await click();
    const card = await paidBy(c.order, 750, "terminal");
    await lowerPrice(c.order, c.rental, 90);
    const before = noted(shop, c.order);
    const answer = refunded(
      await refundOrder(owner, shop, byCard(c.order, 200, 110, card)),
    );
    expect(from(answer)).toEqual([[card, thb(200)]]);
    expect([answer.lowered, answer.credit_refunded]).toEqual([thb(110), thb(90)]);
    threeChecks(shop, c.order, before, thb(200), thb(110));
  });

  it("paid too much in cash, the card named: refused with a reason of its own, nothing stored; once the cash is given back it goes", async () => {
    const c = await click();
    const card = await paidBy(c.order, 750, "terminal");
    // 100 in cash that pays nothing (the server records any amount).
    const cash = await pays(shop, c.order, thb(100));
    for (const [back, lowers] of [[50, 0], [200, 100]]) {
      expect(
        (await refundOrder(owner, shop, byCard(c.order, back, lowers, card))).data,
      ).toEqual({ ok: false, reason: "terminal_credit_elsewhere", credit: thb(100) });
    }
    expect([await refundRows(c.order), await refundCharges(c.order)]).toEqual([[], []]);
    expect(openParts(c.order)).toEqual([]);

    expect(
      from(refunded(await refundOrder(owner, shop, request(c.order, thb(100), 0)))),
    ).toEqual([[cash, thb(100)]]);
    const before = noted(shop, c.order);
    refunded(await refundOrder(owner, shop, byCard(c.order, 200, 200, card)));
    threeChecks(shop, c.order, before, thb(200), thb(200));
  });

  it("paid too much on what the cash paid, the card named: the same refusal", async () => {
    const c = await click();
    await paidBy(c.order, 750, "cash");
    const helmet = await charge(shop, c.order, { kind: "addition", ...seven(750) });
    const card = await paidBy(c.order, 750, "terminal");
    expect(helmet).not.toBe(c.rental);
    await lowerPrice(c.order, c.rental, 90);
    expect(
      (await refundOrder(owner, shop, byCard(c.order, 90, 0, card))).data,
    ).toEqual({ ok: false, reason: "terminal_credit_elsewhere", credit: thb(90) });
    expect(await refundRows(c.order)).toEqual([]);
  });

  it("money taken by card may be given back in cash, as ever", async () => {
    const c = await click();
    const card = await paidBy(c.order, 750, "terminal");
    const before = noted(shop, c.order);
    const answer = refunded(
      await refundOrder(owner, shop, request(c.order, thb(200), thb(200))),
    );
    expect(answer.refunds!.map((r) => [r.refunds_payment_id, r.method])).toEqual([
      [card, "cash"],
    ]);
    threeChecks(shop, c.order, before, thb(200), thb(200));
  });
});

describe("an old screen: the order costs something else by now", () => {
  async function paidClick(paid = 750) {
    const c = await click();
    return { ...c, payment: await pays(shop, c.order, thb(paid)) };
  }
  const changed = (lowers: number, credit: number, total: number) => ({
    ok: false,
    reason: "credit_changed",
    lowers: thb(lowers),
    credit: thb(credit),
    total: thb(total),
  });

  it("two tablets, 200 each, one after the other: the second is refused with the new numbers", async () => {
    const c = await paidClick();
    const before = noted(shop, c.order);
    const tabletA = request(c.order, thb(200), thb(200));
    const tabletB = request(c.order, thb(200), thb(200));
    refunded(await refundOrder(owner, shop, tabletB));
    expect((await refundOrder(owner, shop, tabletA)).data).toEqual(changed(200, 0, 550));
    expect(await refundRows(c.order)).toHaveLength(1);
    threeChecks(shop, c.order, before, thb(200), thb(200));
  });

  it("the answer lost, sent again unchanged: the first answer, though the order costs less now; also after another refund", async () => {
    const c = await paidClick();
    const before = noted(shop, c.order);
    const sent = request(c.order, thb(200), thb(200));
    const first = refunded(await refundOrder(owner, shop, sent));
    expect(refunded(await refundOrder(owner, shop, sent))).toEqual({
      ...first,
      repeat: true,
    });
    refunded(await refundOrder(owner, shop, request(c.order, thb(100), thb(100))));
    const later = refunded(await refundOrder(owner, shop, sent));
    expect([later.repeat, later.payment_ids, later.total]).toEqual([
      true, first.payment_ids, thb(450),
    ]);
    expect(await refundRows(c.order)).toHaveLength(2);
    threeChecks(shop, c.order, before, thb(300), thb(300));
  });

  it("only the 100 paid too much, twice: the second is refused; the total is the same, the lowering is not", async () => {
    const c = await paidClick(850);
    const before = noted(shop, c.order);
    const tabletA = request(c.order, thb(100), 0);
    const tabletB = request(c.order, thb(100), 0);
    refunded(await refundOrder(owner, shop, tabletB));
    expect((await refundOrder(owner, shop, tabletA)).data).toEqual(changed(100, 0, 750));
    expect(await refundRows(c.order)).toHaveLength(1);
    threeChecks(shop, c.order, before, thb(100), 0);
  });

  it("the price went up in between: refused with the new total; asked with that, it is given", async () => {
    const c = await paidClick();
    const old = request(c.order, thb(200), thb(200));
    const helmet = await charge(shop, c.order, { kind: "addition", ...seven(300) });
    expect((await refundOrder(owner, shop, old)).data).toEqual(changed(200, 0, 1050));
    expect(await refundRows(c.order)).toEqual([]);
    const before = noted(shop, c.order);
    refunded(await refundOrder(owner, shop, { ...old, total: thb(1050) }));
    threeChecks(shop, c.order, before, thb(200), thb(200));
    expect(openParts(c.order)).toEqual([
      { charge_id: helmet, rate_bp: VAT_7, open: thb(300) },
    ]);
  });

  it("500 paid too much, 200 on each of two tablets: the second is refused, though neither the lowering nor the total moved", async () => {
    const c = await paidClick(1250);
    const before = noted(shop, c.order);
    const tabletA = request(c.order, thb(200), 0);
    const tabletB = request(c.order, thb(200), 0);
    refunded(await refundOrder(owner, shop, tabletB));
    expect((await refundOrder(owner, shop, tabletA)).data).toEqual(changed(0, 300, 750));
    expect(await refundRows(c.order)).toHaveLength(1);
    threeChecks(shop, c.order, before, thb(200), 0);
    // Pressed again on the new numbers, it is another refund, and wanted.
    refunded(await refundOrder(owner, shop, { ...tabletA, credit: thb(300) }));
    threeChecks(shop, c.order, before, thb(400), 0);
  });

  it("200 of the 500 paid too much, the answer lost and sent again unchanged: the first answer, stored once", async () => {
    const c = await paidClick(1250);
    const before = noted(shop, c.order);
    const sent = request(c.order, thb(200), 0);
    const first = refunded(await refundOrder(owner, shop, sent));
    expect(refunded(await refundOrder(owner, shop, sent))).toEqual({
      ...first,
      repeat: true,
    });
    expect(await refundRows(c.order)).toHaveLength(1);
    threeChecks(shop, c.order, before, thb(200), 0);
  });

  it("exactly the 500 paid too much: all of it goes back, the order costs what it did", async () => {
    const c = await paidClick(1250);
    const before = noted(shop, c.order);
    const sent = request(c.order, thb(500), 0);
    expect(sent.credit).toBe(thb(500));
    expect(refunded(await refundOrder(owner, shop, sent))).toMatchObject({
      lowered: 0,
      credit_refunded: thb(500),
      charge_id: null,
      total: thb(750),
      credit: 0,
    });
    threeChecks(shop, c.order, before, thb(500), 0);
  });

  it("nothing paid too much: credit 0 is sent and it is given; credit left out, or a wrong one, is not", async () => {
    const c = await paidClick();
    const before = noted(shop, c.order);
    const sent = request(c.order, thb(200), thb(200));
    expect(sent.credit).toBe(0);
    const without: Record<string, unknown> = { ...sent };
    delete without.credit;
    expect((await refundOrder(owner, shop, without)).error?.code).toBe("22023");
    expect(
      (await refundOrder(owner, shop, { ...sent, credit: thb(100) })).data,
    ).toEqual(changed(200, 0, 750));
    expect(await refundRows(c.order)).toEqual([]);
    refunded(await refundOrder(owner, shop, sent));
    threeChecks(shop, c.order, before, thb(200), thb(200));
  });
});
