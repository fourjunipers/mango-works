/**
 * Papers, part 1.2 (migration 20270101003220; documents-and-emails.md §5):
 * "Two people at once: the second waits for the first one's commit, which is
 * short, then gets the next number." 50 payments at once give 50 numbers in
 * a row: no gap, no double, none missing.
 *
 * And two calls on ONE order, where the one that began first gets the
 * order's row last. A row's created_at is when its transaction began, so
 * those two stand in the ledger the wrong way round; a paper must say what
 * is true when its number is given. Staged with gates, never with a clock.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  holding,
  seenWaitingForLock,
  sqlBackground,
  type TestTenant,
} from "./helpers";
import {
  addCharge,
  type Answer,
  asStaff,
  brokenInvariants,
  makeOrder,
  money,
  payments,
  RECEIVED,
  serverPays,
  setChargeStatus,
} from "./ledger";
import {
  BANGKOK,
  brokenChecks,
  paperOf,
  papers,
  papersList,
  shopPapers,
  switchOn,
} from "./papers";

vi.setConfig(GATE_TIMEOUTS);
let shop: TestTenant;
const N = 50;

beforeAll(async () => {
  shop = await createTenant("papers-races", BANGKOK);
  await switchOn(shop);
}, 120_000);

afterAll(async () => {
  await deleteTenant(shop);
});

describe("numbers under load", () => {
  it("50 payments at once, on 50 orders, give the tax invoices 1 to 50", async () => {
    const orders: string[] = [];
    for (let i = 0; i < N; i++) {
      const order = await makeOrder(shop);
      await addCharge(shop, order, { total: 10700, groups: [[700, 10700]] });
      orders.push(order);
    }
    const staff = [shop.members.owner, shop.members.manager, shop.members.staff];
    const called = await Promise.all(
      orders.map((order, i) =>
        asStaff(staff[i % 3].db, "record_payment", shop, {
          order_id: order,
          amount: 10700,
          method: "cash",
        }),
      ),
    );
    expect(called.filter((c) => c.error || !c.data?.ok)).toEqual([]);
    const made = await shopPapers(shop);
    expect(made.length).toBe(N);
    expect(made.map((p) => p.number).sort((a, b) => a - b)).toEqual(
      Array.from({ length: N }, (_, i) => i + 1),
    );
    expect(new Set(made.map((p) => p.payment_id))).toEqual(
      new Set(called.map((c) => c.data!.payment_id)),
    );
    expect((await papersList(shop.members.owner.db, shop)).missing).toEqual([]);
    expect(brokenChecks(shop)).toEqual([]);
  }, 180_000);

  it("a refund over two payments, one with a tax invoice and one with a receipt, takes a credit note and a refund receipt in one step, while the same goes on in another order", async () => {
    const make = async () => {
      const order = await makeOrder(shop);
      await addCharge(shop, order, { total: 50000, groups: [[700, 50000]] });
      const taxed = await asStaff(shop.members.staff.db, "record_payment", shop, {
        order_id: order,
        amount: 50000,
        method: "cash",
      });
      await addCharge(shop, order, { kind: "addition", total: 30000 });
      const plain = await asStaff(shop.members.staff.db, "record_payment", shop, {
        order_id: order,
        amount: 30000,
        method: "cash",
      });
      expect(taxed.data?.ok && plain.data?.ok).toBe(true);
      // Both go: the order is canceled, the money sits on no charge.
      await addCharge(shop, order, {
        kind: "difference",
        total: -50000,
        groups: [[700, -50000]],
      });
      await addCharge(shop, order, { kind: "difference", total: -30000 });
      return order;
    };
    const orders = [await make(), await make(), await make(), await make()];
    const before = (await shopPapers(shop)).length;
    const called = await Promise.all(
      orders.map((order) =>
        asStaff(shop.members.owner.db, "record_refund", shop, {
          order_id: order,
          amount: 80000,
          method: "cash",
        }),
      ),
    );
    expect(called.filter((c) => c.error || !c.data?.ok)).toEqual([]);
    const made = (await shopPapers(shop)).slice(before);
    expect(made.map((p) => p.kind).sort()).toEqual([
      "CN", "CN", "CN", "CN", "RF", "RF", "RF", "RF",
    ]);
    expect((await papersList(shop.members.owner.db, shop)).missing).toEqual([]);
    expect(brokenChecks(shop)).toEqual([]);
  }, 180_000);
});

/** A ledger call as the server, as SQL text. */
const call = (fn: string, order: string, request: Record<string, unknown>) =>
  `platform.${fn}('${shop.id}', '${JSON.stringify({
    order_id: order,
    source: "system",
    received_at: RECEIVED,
    ...request,
  })}'::jsonb)`;
const back = (order: string, from: string, amount: number) =>
  call("record_deposit", order, {
    kind: "deposit_out",
    method: "cash",
    amount,
    deposit_source_id: from,
  });

/**
 * `waits` begins its transaction first; `goes` begins later, gets the
 * order's row first and commits only when `waits` is seen waiting for it.
 * Answers both, and checks that the ledger has them the wrong way round.
 */
async function crossed(waits: string, goes: string) {
  const id = randomUUID().slice(0, 8);
  const [begun, held] = [await closedGate(), await closedGate()];
  const session = (body: string) =>
    sqlBackground(`
      begin;
      select set_config('request.jwt.claims', '{"role":"service_role"}', true);
      ${body}
      commit;`);
  const one = session(
    `${begun.wait(`begun-${id}`)} select ${waits}::text /* waits-${id} */;`,
  );
  await holding(`begun-${id}`, one);
  const two = session(`select ${goes}::text; ${held.wait(`held-${id}`)}`);
  await holding(`held-${id}`, two);
  await begun.open();
  await seenWaitingForLock(`waits-${id}`);
  await held.open();
  const [a, b] = (await Promise.all([one, two])).map(({ out, failed }) => {
    expect(failed).toBe("");
    const line = out.split("\n").find((l) => l.startsWith("{") && l.includes('"ok"'));
    return JSON.parse(line!) as Answer;
  });
  return { waited: a, went: b };
}

describe("two calls on one order: the one that began first gets the order's row last", () => {
  const deposit = async (order: string, amount: number) =>
    (
      await asStaff(shop.members.staff.db, "record_deposit", shop, {
        order_id: order,
        kind: "deposit_in",
        method: "cash",
        amount,
      })
    ).data!.payment_id as string;
  const slip = async (answer: Answer) => {
    expect(answer.ok).toBe(true);
    const { number, content } = await paperOf(answer.payment_id as string);
    return {
      number,
      total: content.lines[0].amount,
      taken: content.deposit_return?.taken,
      kept: content.deposit_return?.kept.map((k) => k.amount),
      earlier: content.deposit_return?.returned_earlier,
      held: content.deposit_held_after,
    };
  };
  const heldNow = async (order: string) =>
    ((await money(shop, order)) as unknown as { deposit_held: number }).deposit_held;
  /** The staging did what it says: the later call began first. */
  const wrongWayRound = async (order: string, first: Answer, last: Answer) => {
    const at = async (a: Answer) =>
      (await payments(order)).find((p) => p.id === a.payment_id) as unknown as {
        created_at: string;
      };
    expect(Date.parse((await at(first)).created_at)).toBeGreaterThan(
      Date.parse((await at(last)).created_at),
    );
  };
  /**
   * Orders the two checks name rightly: a return reversed after its slip was
   * made (marking that slip is not built yet), and a chargeback, which makes
   * no paper.
   */
  const known: string[] = [];
  const settled = async (order: string) => {
    const missing = (await papersList(shop.members.owner.db, shop)).missing!;
    expect(missing.filter((m) => m.order_id === order)).toEqual([]);
    expect(brokenChecks(shop).filter((l) => !known.some((o) => l.includes(o)))).toEqual([]);
    expect(brokenInvariants(shop)).toEqual([]);
  };

  it("two returns of one deposit: 3,000.00 held, 500.00 goes back while 1,000.00 waits. The slips say 2,500.00 and then 1,500.00 held", async () => {
    const order = await makeOrder(shop);
    const from = await deposit(order, 300000);
    const { waited, went } = await crossed(back(order, from, 100000), back(order, from, 50000));
    await wrongWayRound(order, went, waited);
    const [first, second] = [await slip(went), await slip(waited)];
    expect(second.number).toBe(first.number + 1);
    expect([first, second]).toEqual([
      { number: first.number, total: 50000, taken: 300000, kept: [], earlier: 0, held: 250000 },
      { number: second.number, total: 100000, taken: 300000, kept: [], earlier: 50000, held: 150000 },
    ]);
    expect(await heldNow(order)).toBe(150000);
    await settled(order);
  });

  it("a second deposit is taken while a return waits: the return's slip names both slips and says 2,500.00 held", async () => {
    const order = await makeOrder(shop);
    const from = await deposit(order, 300000);
    const { waited, went } = await crossed(
      back(order, from, 100000),
      call("record_deposit", order, { kind: "deposit_in", method: "cash", amount: 50000 }),
    );
    await wrongWayRound(order, went, waited);
    expect(await slip(went)).toMatchObject({ held: 350000 });
    expect(await slip(waited)).toMatchObject({ taken: 350000, earlier: 0, held: 250000 });
    const { content } = await paperOf(waited.payment_id as string);
    expect(content.deposit_slip_numbers!.map((d) => d.amount)).toEqual([300000, 50000]);
    expect(await heldNow(order)).toBe(250000);
    await settled(order);
  });

  it("money is kept while a return waits: the return's slip says what was kept", async () => {
    const order = await makeOrder(shop);
    await addCharge(shop, order, { total: 120000 });
    const from = await deposit(order, 300000);
    const { waited, went } = await crossed(
      back(order, from, 100000),
      call("record_deposit", order, {
        kind: "deposit_capture",
        amount: 120000,
        deposit_source_id: from,
      }),
    );
    expect(went.ok).toBe(true);
    await wrongWayRound(order, went, waited);
    expect(await slip(waited)).toMatchObject({
      taken: 300000,
      kept: [120000],
      earlier: 0,
      held: 80000,
    });
    expect(await heldNow(order)).toBe(80000);
    await settled(order);
  });

  it("an earlier return is reversed while the next one waits: it is counted back", async () => {
    const order = await makeOrder(shop);
    known.push(order);
    const from = await deposit(order, 300000);
    const before = (
      await asStaff(shop.members.staff.db, "record_deposit", shop, {
        order_id: order,
        kind: "deposit_out",
        method: "cash",
        amount: 100000,
        deposit_source_id: from,
      })
    ).data!;
    const { waited, went } = await crossed(
      back(order, from, 200000),
      call("record_reversal", order, { reverses_payment_id: before.payment_id }),
    );
    expect(went.ok).toBe(true);
    await wrongWayRound(order, went, waited);
    expect(await slip(waited)).toMatchObject({ taken: 300000, earlier: 0, held: 100000 });
    expect(await heldNow(order)).toBe(100000);
  });

  /** ฿300.00 at 7% paid (net 280.37, VAT 19.63), its charge voided: all of it credit. */
  const credit = async () => {
    const order = await makeOrder(shop);
    const charge = await addCharge(shop, order, { total: 30000, groups: [[700, 30000]] });
    const paid = await serverPays(shop, order, 30000);
    await setChargeStatus(charge, "void");
    return { order, paid: paid.payment_id };
  };
  const refund = (order: string, amount: number) =>
    call("record_refund", order, { method: "transfer", amount });
  /** The VAT of the rows that took from the invoice. */
  const vatOut = async (order: string) =>
    (await payments(order))
      .filter((p) => ["refund", "chargeback", "credit_write_off"].includes(p.kind))
      .flatMap((p) => (p as unknown as { rate_groups: { vat: string }[] }).rate_groups)
      .reduce((sum, g) => sum + Number(g.vat), 0);

  it("two refunds of one invoice: the second note starts from the first and the VAT adds up to the invoice's", async () => {
    const { order } = await credit();
    const { waited, went } = await crossed(refund(order, 20000), refund(order, 10000));
    await wrongWayRound(order, went, waited);
    const [first, second] = [
      await paperOf(went.payment_id as string),
      await paperOf(waited.payment_id as string),
    ];
    expect(second.number).toBe(first.number + 1);
    expect(first.content.corrects!.figures).toMatchObject({ original: 28037 });
    expect(second.content.corrects!.earlier).toEqual([first.code]);
    expect(second.content.corrects!.figures).toMatchObject({
      original: first.content.corrects!.figures!.right,
      right: 0,
    });
    expect(await vatOut(order)).toBe(1963);
    await settled(order);
  });

  it("a refund waits for a chargeback: its note takes what the chargeback left of the VAT", async () => {
    const { order, paid } = await credit();
    known.push(order);
    const { waited, went } = await crossed(
      refund(order, 20000),
      call("record_chargeback", order, { payment_id: paid, amount: 10000 }),
    );
    expect(went.ok).toBe(true);
    await wrongWayRound(order, went, waited);
    const note = await paperOf(waited.payment_id as string);
    expect(note.content.corrects!.invoice_left).toEqual([
      { rate_bp: 700, net: 28037 - 9346, vat: 1963 - 654 },
    ]);
    expect(await vatOut(order)).toBe(1963);
  });

  it("a refund waits for a write-off of the same credit: refused, no note, no number, nothing missing; the other way round, the note stands and the write-off takes the rest", async () => {
    const off = (order: string) =>
      `platform.write_off_credit('${shop.id}'::uuid, '${order}'::uuid)`;
    const gone = (await credit()).order;
    const refused = await crossed(refund(gone, 10000), off(gone));
    expect(refused.went.ok).toBe(true);
    expect(refused.waited.ok).toBe(false);
    expect((await papers(gone)).map((p) => p.kind)).toEqual(["TI"]);
    await settled(gone);

    const some = (await credit()).order;
    const both = await crossed(off(some), refund(some, 10000));
    expect(both.waited).toMatchObject({ ok: true, amount: 20000 });
    const note = await paperOf(both.went.payment_id as string);
    expect(note.content.corrects!.figures).toEqual({
      original: 28037,
      difference: 9346,
      right: 18691,
    });
    await settled(some);
  });
});
