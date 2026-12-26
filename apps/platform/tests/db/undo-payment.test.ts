/**
 * platform.undo_payment() (20270101004090): staff typed 5,000 instead of 500
 * and take it back, so that the books are as if it had never been typed.
 * MONEY. documents-and-emails.md, part 2.2; each line of its "Allowed only
 * if" has its own test here, but for the cash close and the day, which are in
 * undo-payment-day.test.ts, and two at the same moment, which are in
 * undo-payment-races.test.ts.
 *
 * "As if never typed" is asked in one way everywhere: the order's whole money
 * (order_money()), what each charge holds and the deposit's sum, noted before
 * the payment and compared after the undo.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { giveOrder } from "./customer-delete";
import { person } from "./customer-merge";
import { middayZone, type Preview } from "./cash-clock";
import {
  anonClient,
  createTenant,
  type Db,
  deleteTenant,
  serviceClient,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import {
  addCharge,
  allocations,
  asStaff,
  brokenInvariants,
  ledger,
  makeOrder,
  money,
  payments,
  serverPays,
  setChargeStatus,
  taken,
} from "./ledger";
import {
  BANGKOK,
  brokenChecks,
  buyerRow,
  COMPANY,
  orderBuyer,
  orderDocuments,
  papers,
  papersList,
  papersOf,
  reissue,
  saveBuyer,
  switchOn,
} from "./papers";
import { moves, sums } from "./sales";
import { part, take, tookIt } from "./take-order-money";
import { held, undo, undoable } from "./undo-payment";

let shop: TestTenant;
let other: TestTenant;
/** Papers are on here. */
let papered: TestTenant;
/** Here too; its customers withhold tax, so its payments may have no paper. */
let withheld: TestTenant;
let staff: Db;
let owner: Db;
let manager: Db;

const thb = (baht: number) => baht * 100;

beforeAll(async () => {
  // About midday at each shop, so no test here runs near its midnight.
  const midday = { ...BANGKOK, timezone: middayZone() };
  [shop, other, papered, withheld] = await Promise.all([
    createTenant("undo", midday),
    createTenant("undo-b", midday),
    createTenant("undo-papers", midday),
    createTenant("undo-withheld", midday),
  ]);
  await switchOn(papered);
  await switchOn(withheld);
  staff = shop.members.staff.db;
  owner = shop.members.owner.db;
  manager = shop.members.manager.db;
}, 180_000);

afterAll(async () => {
  try {
    for (const tenant of [shop, other, papered, withheld])
      if (tenant) expect(brokenInvariants(tenant)).toEqual([]);
    if (papered) expect(brokenChecks(papered)).toEqual([]);
  } finally {
    await Promise.all([shop, other, papered, withheld].map((t) => deleteTenant(t)));
  }
}, 180_000);

/** A booked order that owes `total`, 7 % VAT in it, and asks `deposit`. */
async function owing(total: number, deposit = 0, tenant = shop) {
  const order = await makeOrder(tenant);
  const charge = await addCharge(tenant, order, { total, groups: [[700, total]], deposit });
  return { order, charge };
}

const pays = async (
  order: string,
  amount: number,
  more: Record<string, unknown> = {},
  tenant = shop,
) =>
  taken(
    await asStaff(tenant.members.staff.db, "record_payment", tenant, {
      order_id: order,
      amount,
      method: "cash",
      ...more,
    }),
  ).payment_id;

const deposits = async (order: string, amount: number, tenant = shop) =>
  taken(
    await asStaff(tenant.members.staff.db, "record_deposit", tenant, {
      order_id: order,
      kind: "deposit_in",
      amount,
      method: "cash",
    }),
  ).payment_id;

const depositSum = (order: string) =>
  JSON.parse(
    sqlValue(
      `select platform_private.order_deposits(tenant_id, id) from platform.orders where id = '${order}';`,
    ),
  ) as Record<string, unknown>;

/** The order's books: what must be the same before the entry and after its undo. */
const books = async (order: string, tenant = shop) => ({
  money: await money(tenant, order),
  held: held(order),
  deposits: depositSum(order),
});

const preview = async (tenant: TestTenant) => {
  const { data, error } = await tenant.members.staff.db.rpc(
    "cash_close_preview" as never,
    { p_tenant_id: tenant.id, p_location_id: tenant.locationId } as never,
  );
  if (error) throw new Error(error.message);
  return data as unknown as Preview;
};
/** What the drawer has more than at the last close, by the preview's own figures. */
const drawer = async (tenant: TestTenant) => {
  const f = (await preview(tenant)).figures;
  return (
    f.cash_in - f.cash_refunds - f.cash_paid_out - f.cash_collected +
    f.deposit_cash_in - f.deposit_cash_out
  );
};
const salesOf = (tenant: TestTenant, order: string) =>
  sums(moves(tenant).filter((m) => m.order_id === order));
const NOTHING = { sales: 0, deposits: 0, credit_kept: 0, tax_withheld: 0, vat: 0 };

const refusal = (reason: string) => ({ data: { ok: false, reason }, error: null });

describe("5,000 typed for 500", () => {
  it("the order, its charges, the drawer and the day's sales are as before it; then 500 is typed and all is right", async () => {
    const { order, charge } = await owing(thb(7500));
    const before = await books(order);
    const inDrawer = await drawer(shop);
    const wrong = await pays(order, thb(5000));
    expect((await money(shop, order)).balance).toBe(thb(2500));
    expect(await drawer(shop)).toBe(inDrawer + thb(5000));

    const answer = taken(await undo(owner, shop, wrong));
    expect(answer).toMatchObject({
      ok: true,
      order_id: order,
      kind: "refund",
      amount: thb(5000),
      balance: thb(7500),
    });
    expect(await books(order)).toEqual(before);
    expect(await drawer(shop)).toBe(inDrawer);
    expect(salesOf(shop, order)).toEqual(NOTHING);

    await pays(order, thb(500));
    expect(await money(shop, order)).toMatchObject({ balance: thb(7000), paid: thb(500), credit: 0 });
    expect(held(order)).toEqual({ [charge]: thb(500) });
    expect(await drawer(shop)).toBe(inDrawer + thb(500));
    expect(salesOf(shop, order)).toMatchObject({ sales: thb(500), vat: 3271 });
  });

  it("the row it writes: the payment's whole amount, way and VAT, naming it, by whom and when; its allocations are the payment's own, turned round", async () => {
    // Two rates and a part with none, and amounts that do not split evenly.
    const order = await makeOrder(shop);
    await addCharge(shop, order, { total: 10_001, groups: [[700, 3333], [0, 1111]] });
    await addCharge(shop, order, { total: 7_777, groups: [[700, 7777]] });
    const wrong = await pays(order, 15_555, { method: "transfer" });
    const at = Date.now();
    const made = taken(await undo(manager, shop, wrong)).payment_id;
    const rows = await payments(order);
    const paid = rows.find((r) => r.id === wrong)!;
    const back = rows.find((r) => r.id === made)!;
    expect(rows).toHaveLength(2);
    expect(back).toMatchObject({
      kind: "refund",
      method: "transfer",
      amount: 15_555,
      source: "staff",
      typed_wrong: true,
      refunds_payment_id: wrong,
      recorded_by: shop.members.manager.id,
      rate_groups: paid.rate_groups,
    });
    expect(Math.abs(Date.parse(back.received_at) - at)).toBeLessThan(60_000);
    const by = (id: string, all: Awaited<ReturnType<typeof allocations>>) =>
      all
        .filter((a) => a.payment_id === id)
        .map((a) => [a.charge_id, a.amount, ...a.rate_groups.map((g) => [g.rate_bp, Number(g.gross)]).sort()])
        .sort();
    const all = await allocations(order);
    const turned = (v: unknown): unknown =>
      Array.isArray(v) ? v.map((x, i) => (i === 1 && typeof x === "number" ? -x : turned(x))) : v;
    expect(by(made, all)).toEqual((by(wrong, all).map(turned) as unknown[]).sort());
    expect(all.filter((a) => a.payment_id === made).map((a) => a.reason)).toEqual(["refund", "refund"]);
  });

  it("a later payment on the order stays whole, and what is open again is what was open without the wrong one", async () => {
    const { order, charge } = await owing(thb(6000));
    const wrong = await pays(order, thb(5000));
    await pays(order, thb(700));
    taken(await undo(owner, shop, wrong));
    expect(await money(shop, order)).toMatchObject({ balance: thb(5300), paid: thb(700), credit: 0 });
    expect(held(order)).toEqual({ [charge]: thb(700) });
  });

  it("never gives back another payment's credit: a credit the order had before is where it was", async () => {
    const { order, charge } = await owing(thb(1000));
    await pays(order, thb(1000));
    // 300 less to pay: a credit of the first payment's, set against the next charge.
    await addCharge(shop, order, {
      kind: "difference",
      total: -thb(300),
      groups: [[700, -thb(300)]],
      snapshot: { difference_of: [charge] },
    });
    await addCharge(shop, order, { total: thb(5300), groups: [[700, thb(5300)]] });
    const before = await books(order);
    expect(before.money.balance).toBe(thb(5000));
    const wrong = await pays(order, thb(5000));
    taken(await undo(owner, shop, wrong));
    expect(await books(order)).toEqual(before);
    expect((await payments(order)).filter((p) => p.kind === "refund")).toEqual([
      expect.objectContaining({ refunds_payment_id: wrong, amount: thb(5000) }),
    ]);
  });

  it("after the charges went with a cancel, the money sits on none: it is taken back and nothing is owed or in credit", async () => {
    const { order, charge } = await owing(thb(5000));
    const wrong = await pays(order, thb(5000));
    await setChargeStatus(charge, "void");
    expect(await money(shop, order)).toMatchObject({ balance: -thb(5000), credit: thb(5000) });
    const made = taken(await undo(owner, shop, wrong)).payment_id;
    expect(await money(shop, order)).toMatchObject({ balance: 0, credit: 0, paid: 0 });
    expect((await allocations(order)).filter((a) => a.payment_id === made)).toEqual([]);
    expect(salesOf(shop, order)).toEqual(NOTHING);
  });

  it("a price lowered after it, nothing of the credit used: undone, and the lower price is owed", async () => {
    const { order, charge } = await owing(thb(1000));
    const wrong = await pays(order, thb(600));
    await addCharge(shop, order, {
      kind: "difference",
      total: -thb(300),
      groups: [[700, -thb(300)]],
      snapshot: { difference_of: [charge] },
    });
    expect((await money(shop, order)).balance).toBe(thb(100));
    taken(await undo(owner, shop, wrong));
    expect(await money(shop, order)).toMatchObject({ balance: thb(700), credit: 0 });
  });
});

describe("the ways of paying, and one press for two", () => {
  it("credit card (the bank's terminal): undone, by the same way", async () => {
    const { order } = await owing(thb(5000));
    const before = await books(order);
    const wrong = await pays(order, thb(5000), { method: "terminal" });
    const made = taken(await undo(owner, shop, wrong)).payment_id;
    expect((await payments(order)).find((p) => p.id === made)).toMatchObject({
      method: "terminal",
      refunds_payment_id: wrong,
    });
    expect(await books(order)).toEqual(before);
  });

  it("a deposit typed wrong: undone, it covers nothing and is asked for again; the drawer and the deposits held are as before", async () => {
    const { order } = await owing(thb(1000), thb(2000));
    const before = await books(order);
    const inDrawer = await drawer(shop);
    expect(before.deposits).toMatchObject({ due: thb(2000), taken: [] });
    const wrong = await deposits(order, thb(2000));
    expect(depositSum(order)).toMatchObject({ due: 0, held: thb(2000) });
    const made = taken(await undo(owner, shop, wrong)).payment_id;
    expect((await payments(order)).find((p) => p.id === made)).toMatchObject({
      kind: "deposit_out",
      typed_wrong: true,
      deposit_source_id: wrong,
      method: "cash",
      amount: thb(2000),
      recorded_by: shop.members.owner.id,
    });
    expect(await books(order)).toEqual(before);
    expect(await drawer(shop)).toBe(inDrawer);
    expect(salesOf(shop, order)).toEqual(NOTHING);
    // Typed right now, it covers what is asked.
    await deposits(order, thb(2000));
    expect(depositSum(order)).toMatchObject({ due: 0, held: thb(2000), covered: thb(2000) });
  });

  it("a rental and its deposit in one press: each is undone by itself, the other stays", async () => {
    const { order } = await owing(thb(1000), thb(2000));
    const before = await books(order);
    const pressed = tookIt(
      await take(staff, shop, {
        order_id: order,
        method: "cash",
        rental: part(thb(1000)),
        deposit: part(thb(2000)),
      }),
    );
    taken(await undo(owner, shop, pressed.rental!.payment_id));
    expect(await money(shop, order)).toMatchObject({ balance: thb(1000), deposit_held: thb(2000) });
    expect(depositSum(order)).toMatchObject({ due: 0 });
    taken(await undo(owner, shop, pressed.deposit!.payment_id));
    expect(await books(order)).toEqual(before);
  });
});

describe("its paper", () => {
  it("the tax invoice is canceled by whoever undid it, no credit note is made, nothing is missing, and the next invoice gets the next number", async () => {
    const { order } = await owing(thb(5000), 0, papered);
    const wrong = await pays(order, thb(5000), {}, papered);
    const [invoice] = await papersOf(wrong);
    expect(invoice).toMatchObject({ kind: "TI", status: "issued" });
    const made = taken(await undo(papered.members.manager.db, papered, wrong)).payment_id;
    expect(await papers(order)).toEqual([
      expect.objectContaining({
        id: invoice.id,
        code: invoice.code,
        status: "canceled",
        canceled_by: papered.members.manager.id,
        canceled_at: expect.any(String),
        content: invoice.content,
      }),
    ]);
    const read = await orderDocuments(papered.members.owner.db, papered, order);
    expect(read.payments).toEqual([
      expect.objectContaining({ payment_id: wrong, paper: "undone" }),
      expect.objectContaining({ payment_id: made, paper: "none" }),
    ]);
    expect((await papersList(papered.members.owner.db, papered)).missing).toEqual([]);
    const right = await pays(order, thb(500), {}, papered);
    expect(await papersOf(right)).toEqual([
      expect.objectContaining({ kind: "TI", status: "issued", number: invoice.number + 1 }),
    ]);
  });

  it("a deposit's slip is canceled, no return slip is made, nothing is missing, and the next slip counts the right deposit alone", async () => {
    const { order } = await owing(thb(1000), thb(2000), papered);
    const wrong = await deposits(order, thb(5000), papered);
    const made = taken(await undo(papered.members.owner.db, papered, wrong)).payment_id;
    expect((await papers(order)).map((p) => [p.kind, p.status])).toEqual([["DP", "canceled"]]);
    const read = await orderDocuments(papered.members.owner.db, papered, order);
    expect(read.payments).toEqual([
      expect.objectContaining({ payment_id: wrong, paper: "undone" }),
      expect.objectContaining({ payment_id: made, paper: "none" }),
    ]);
    expect((await papersList(papered.members.owner.db, papered)).missing).toEqual([]);
    const right = await deposits(order, thb(2000), papered);
    const [slip] = await papersOf(right);
    expect(slip.content.deposit_held_after).toBe(thb(2000));
    // And the slip of giving it back names that one slip.
    const back = taken(
      await asStaff(papered.members.staff.db, "record_deposit", papered, {
        order_id: order,
        kind: "deposit_out",
        amount: thb(2000),
        method: "cash",
        deposit_source_id: right,
      }),
    ).payment_id;
    const [returned] = await papersOf(back);
    expect(returned.content).toMatchObject({
      deposit_slip_numbers: [{ number: slip.code, amount: thb(2000) }],
      deposit_held_after: 0,
      deposit_return: { taken: thb(2000), returned_earlier: 0 },
    });
  });

  it("the window is told that there is one: a live paper, a deposit's slip too", async () => {
    const { order } = await owing(thb(5000), thb(2000), papered);
    const paid = await pays(order, thb(5000), {}, papered);
    const deposit = await deposits(order, thb(2000), papered);
    expect((await undoable(papered.members.owner.db, papered, order)).payments).toEqual([
      expect.objectContaining({ payment_id: paid, has_paper: true }),
      expect.objectContaining({ payment_id: deposit, has_paper: true }),
    ]);
  });

  it("a paper made again: the live one is canceled, both numbers stay used", async () => {
    const { order } = await owing(thb(5000), 0, papered);
    const wrong = await pays(order, thb(5000), {}, papered);
    const [first] = await papersOf(wrong);
    taken(await saveBuyer(papered.members.owner.db, papered, order, COMPANY));
    taken(await reissue(papered.members.owner.db, papered, first));
    taken(await undo(papered.members.owner.db, papered, wrong));
    expect((await papersOf(wrong)).map((p) => p.status)).toEqual(["canceled", "canceled"]);
  });
});

describe("allowed only if", () => {
  it("an owner or a manager: staff, a mechanic, a driver, another shop's owner and nobody signed in are refused, and nothing is written", async () => {
    const { order } = await owing(thb(5000));
    const wrong = await pays(order, thb(5000));
    for (const role of ["staff", "mechanic", "driver"] as const)
      expect(await undo(shop.members[role].db, shop, wrong)).toEqual(refusal("not_allowed"));
    expect(await undo(other.members.owner.db, shop, wrong)).toEqual(refusal("not_allowed"));
    expect(await undo(other.members.owner.db, other, wrong)).toEqual(refusal("not_found"));
    expect((await undo(anonClient(), shop, wrong)).error?.code).toBe("42501");
    expect((await undo(serviceClient(), shop, wrong)).error?.code).toBe("42501");
    expect(await payments(order)).toHaveLength(1);
  });

  it("nothing was refunded from it, in part or whole", async () => {
    const { order } = await owing(thb(5000));
    const wrong = await pays(order, thb(5000));
    taken(
      await asStaff(owner, "record_refund", shop, {
        order_id: order,
        amount: thb(100),
        method: "cash",
        payment_id: wrong,
        owed_again: thb(100),
      }),
    );
    expect(await undo(owner, shop, wrong)).toEqual(refusal("undo_has_refund"));
  });

  it("nothing was written off from it", async () => {
    const { order, charge } = await owing(thb(5000));
    const wrong = await pays(order, thb(5000));
    await setChargeStatus(charge, "void");
    const kept = await owner.rpc("write_off_credit", { p_tenant_id: shop.id, p_order_id: order });
    expect(kept.data).toMatchObject({ ok: true });
    expect(await undo(owner, shop, wrong)).toEqual(refusal("undo_has_refund"));
  });

  it("nothing was charged back from it, also when that was reversed since", async () => {
    const { order } = await owing(thb(5000));
    const wrong = await pays(order, thb(5000));
    const server = serviceClient();
    const charged = taken(
      await ledger(server, "record_chargeback", shop, {
        order_id: order,
        payment_id: wrong,
        source: "provider",
        provider: "test",
        provider_ref: `undo-dp-${randomUUID()}`,
        received_at: new Date().toISOString(),
      }),
    );
    expect(await undo(owner, shop, wrong)).toEqual(refusal("undo_has_refund"));
    taken(
      await ledger(server, "record_reversal", shop, {
        order_id: order,
        reverses_payment_id: charged.payment_id,
        source: "provider",
        provider: "test",
        provider_ref: `undo-dpr-${randomUUID()}`,
        received_at: new Date().toISOString(),
      }),
    );
    expect(await undo(owner, shop, wrong)).toEqual(refusal("undo_has_refund"));
  });

  it("not a payment made from a kept deposit, and not that deposit", async () => {
    const { order } = await owing(thb(1000), thb(2000));
    const source = await deposits(order, thb(2000));
    const kept = taken(
      await asStaff(staff, "record_deposit", shop, {
        order_id: order,
        kind: "deposit_capture",
        amount: thb(500),
        deposit_source_id: source,
      }),
    );
    expect(await undo(owner, shop, kept.payment_id)).toEqual(refusal("undo_from_deposit"));
    expect(await undo(owner, shop, source)).toEqual(refusal("undo_deposit_used"));
  });

  it("not a deposit some of which was given back", async () => {
    const { order } = await owing(thb(1000), thb(2000));
    const source = await deposits(order, thb(2000));
    taken(
      await asStaff(staff, "record_deposit", shop, {
        order_id: order,
        kind: "deposit_out",
        amount: thb(100),
        method: "cash",
        deposit_source_id: source,
      }),
    );
    expect(await undo(owner, shop, source)).toEqual(refusal("undo_deposit_used"));
  });

  it("not a payment a provider or the server confirmed", async () => {
    const { order } = await owing(thb(5000));
    const now = { received_at: new Date().toISOString() };
    const system = await serverPays(shop, order, thb(1000), now);
    const provider = await serverPays(shop, order, thb(1000), {
      ...now,
      method: "card",
      source: "provider",
      provider: "test",
      provider_ref: `undo-${randomUUID()}`,
    });
    expect(await undo(owner, shop, system.payment_id)).toEqual(refusal("undo_provider"));
    expect(await undo(owner, shop, provider.payment_id)).toEqual(refusal("undo_provider"));
  });

  it("the order is not archived", async () => {
    const { order } = await owing(thb(5000));
    const wrong = await pays(order, thb(5000));
    sqlValue(
      `update platform.orders set status = 'archived', archived_at = now() where id = '${order}';`,
    );
    expect(await undo(owner, shop, wrong)).toEqual(refusal("order_archived"));
  });

  it("its money was not moved to another charge", async () => {
    const { order, charge } = await owing(thb(5000));
    const wrong = await pays(order, thb(5000));
    await setChargeStatus(charge, "void");
    await addCharge(shop, order, { total: thb(800), groups: [[700, thb(800)]] });
    expect(await undo(owner, shop, wrong)).toEqual(refusal("undo_credit_used"));
  });

  it("a credit on what it paid was not set against another charge", async () => {
    const { order, charge } = await owing(thb(5000));
    const wrong = await pays(order, thb(5000));
    await addCharge(shop, order, {
      kind: "difference",
      total: -thb(300),
      groups: [[700, -thb(300)]],
      snapshot: { difference_of: [charge] },
    });
    // The credit is there and used by nothing: it may be undone.
    expect((await undoable(owner, shop, order)).payments).toHaveLength(1);
    await addCharge(shop, order, { total: thb(200), groups: [[700, thb(200)]] });
    expect(await undo(owner, shop, wrong)).toEqual(refusal("undo_credit_used"));
  });

  it("a refund has no undo, nor has a deposit given back, nor an undo itself", async () => {
    const { order } = await owing(thb(5000), thb(2000));
    const paid = await pays(order, thb(5000));
    const back = taken(
      await asStaff(owner, "record_refund", shop, {
        order_id: order,
        amount: thb(100),
        method: "cash",
        payment_id: paid,
        owed_again: thb(100),
      }),
    ).payment_id;
    expect(await undo(owner, shop, back)).toEqual(refusal("undo_not_possible"));
    const source = await deposits(order, thb(2000));
    const undone = taken(await undo(owner, shop, source)).payment_id;
    expect(await undo(owner, shop, undone)).toEqual(refusal("undo_not_possible"));
  });
});

describe("the same press again", () => {
  it("one key: one row, and the first answer again; another key: undone already", async () => {
    const { order } = await owing(thb(5000));
    const wrong = await pays(order, thb(5000));
    const key = randomUUID();
    const first = taken(await undo(owner, shop, wrong, key));
    expect(await undo(owner, shop, wrong, key)).toEqual({
      data: { ...first, repeat: true },
      error: null,
    });
    expect(await undo(manager, shop, wrong)).toEqual(refusal("undo_already"));
    expect(await payments(order)).toHaveLength(2);
  });

  it("a key of another entry is refused, one is needed, and nothing else may be sent", async () => {
    const { order } = await owing(thb(5000));
    const key = randomUUID();
    const wrong = await pays(order, thb(1000), { idempotency_key: key });
    const second = await pays(order, thb(1000));
    expect(await undo(owner, shop, second, key)).toEqual(refusal("key_reused"));
    expect(await undo(owner, shop, wrong, key)).toEqual(refusal("key_reused"));
    expect(await undo(owner, shop, wrong, null)).toEqual(refusal("idempotency_key_required"));
    const odd = await owner.rpc(
      "undo_payment" as never,
      {
        p_tenant_id: shop.id,
        p_request: { payment_id: wrong, idempotency_key: randomUUID(), amount: 1 },
      } as never,
    );
    expect(odd.error).toMatchObject({ code: "22023", message: "invalid_request" });
    expect(await payments(order)).toHaveLength(2);
  });
});

describe('"This customer withholds tax" after an undo', () => {
  const tick = async (order: string, withholds_tax: boolean) =>
    (await saveBuyer(withheld.members.staff.db, withheld, order, { ...COMPANY, withholds_tax })).data;
  const buyer = async (order: string) =>
    (await orderBuyer(withheld.members.staff.db, withheld, order)).data;

  it("a payment, and a deposit, with their papers: once undone it can be ticked, and unticked; the right payment then gets no paper", async () => {
    const { order } = await owing(thb(5000), thb(2000), withheld);
    for (const type of [
      () => pays(order, thb(5000), {}, withheld),
      () => deposits(order, thb(9000), withheld),
    ]) {
      const wrong = await type();
      expect(await buyer(order)).toMatchObject({ may_withhold: false, may_stop_withholding: false });
      expect(await tick(order, true)).toMatchObject({ ok: false, reason: "has_papers" });
      taken(await undo(withheld.members.owner.db, withheld, wrong));
      expect(await buyer(order)).toMatchObject({ may_withhold: true, may_stop_withholding: true });
    }
    expect(await tick(order, true)).toMatchObject({ ok: true, withholds_tax: true });
    expect(await tick(order, false)).toMatchObject({ ok: true });
    expect(await tick(order, true)).toMatchObject({ ok: true });
    const right = await pays(order, thb(500), {}, withheld);
    expect(await papersOf(right)).toEqual([]);
    expect(await buyer(order)).toMatchObject({ withholds_tax: true, may_stop_withholding: false });
    expect(await tick(order, false)).toMatchObject({ ok: false, reason: "money_taken" });
    expect((await papersList(withheld.members.owner.db, withheld)).missing).toEqual([]);
  });

  it("a real payment beside the undone one still locks it, with its paper and without", async () => {
    const { order } = await owing(thb(5000), 0, withheld);
    const wrong = await pays(order, thb(4000), {}, withheld);
    const right = await pays(order, thb(500), {}, withheld);
    taken(await undo(withheld.members.owner.db, withheld, wrong));
    expect(await buyer(order)).toMatchObject({ may_withhold: false, may_stop_withholding: false });
    expect(await tick(order, true)).toMatchObject({ ok: false, reason: "has_papers" });
    expect(await papersOf(right)).toHaveLength(1);
    // Ticked first, neither has a paper: the payment alone locks it.
    const bare = (await owing(thb(5000), 0, withheld)).order;
    expect(await tick(bare, true)).toMatchObject({ ok: true });
    const typed = await pays(bare, thb(4000), {}, withheld);
    expect(await papersOf(await pays(bare, thb(500), {}, withheld))).toEqual([]);
    taken(await undo(withheld.members.owner.db, withheld, typed));
    expect(await buyer(bare)).toMatchObject({ may_stop_withholding: false });
    expect(await tick(bare, false)).toMatchObject({ ok: false, reason: "money_taken" });
  });

  it("ticked before the payment that was undone: another customer on the order clears it whole, as before any payment", async () => {
    const [anna, ben] = [await person(withheld), await person(withheld, { full_name: "Ben Example" })];
    const { order } = await owing(thb(5000), 0, withheld);
    giveOrder(order, anna);
    expect(await tick(order, true)).toMatchObject({ ok: true });
    const wrong = await pays(order, thb(5000), {}, withheld);
    taken(await undo(withheld.members.owner.db, withheld, wrong));
    giveOrder(order, ben);
    expect(buyerRow(order)).toBe("");
    // With money really taken the tick stays.
    const other = (await owing(thb(5000), 0, withheld)).order;
    giveOrder(other, anna);
    expect(await tick(other, true)).toMatchObject({ ok: true });
    await pays(other, thb(5000), {}, withheld);
    giveOrder(other, ben);
    expect(buyerRow(other)).toMatch(/\|t\|/);
  });
});

describe("a newer deposit on the order", () => {
  it("5,000 for a deposit of 3,000, then the right one: the wrong one waits until the right one is undone, and typed again it covers what is asked", async () => {
    const { order } = await owing(thb(1000), thb(3000));
    const before = await books(order);
    const wrong = await deposits(order, thb(5000));
    const right = await deposits(order, thb(3000));
    // Both are offered, so that the press can say what to do first.
    expect((await undoable(owner, shop, order)).payments!.map((p) => p.payment_id)).toEqual([wrong, right]);
    expect(await undo(owner, shop, wrong)).toEqual(refusal("undo_newer_deposit"));
    expect(depositSum(order)).toMatchObject({ held: thb(8000) });
    taken(await undo(owner, shop, right));
    taken(await undo(owner, shop, wrong));
    expect(await books(order)).toEqual(before);
    await deposits(order, thb(3000));
    expect(depositSum(order)).toMatchObject({ due: 0, held: thb(3000), covered: thb(3000) });
  });

  it("one that was given back whole does not stand in the way; one that was kept does", async () => {
    const settle = async (order: string, source: string, kind: string) =>
      taken(
        await asStaff(staff, "record_deposit", shop, {
          order_id: order, kind, amount: thb(3000), deposit_source_id: source,
          ...(kind === "deposit_out" ? { method: "cash" } : {}),
        }),
      );
    const one = await owing(thb(1000), thb(3000));
    const wrong = await deposits(one.order, thb(5000));
    await settle(one.order, await deposits(one.order, thb(3000)), "deposit_out");
    taken(await undo(owner, shop, wrong));
    const two = await owing(thb(9000), thb(3000));
    const older = await deposits(two.order, thb(5000));
    await settle(two.order, await deposits(two.order, thb(3000)), "deposit_capture");
    expect(await undo(owner, shop, older)).toEqual(refusal("undo_newer_deposit"));
  });

  it("is said last: a deposit partly given back says that instead; and a payment never asks for it", async () => {
    const { order } = await owing(thb(1000), thb(3000));
    const paid = await pays(order, thb(500));
    const first = await deposits(order, thb(5000));
    await deposits(order, thb(3000));
    taken(await undo(owner, shop, paid));
    taken(
      await asStaff(staff, "record_deposit", shop, {
        order_id: order, kind: "deposit_out", amount: thb(100), method: "cash", deposit_source_id: first,
      }),
    );
    expect(await undo(owner, shop, first)).toEqual(refusal("undo_deposit_used"));
  });
});

it("a provider's reversal never takes back an undo: the server is refused, nothing is written", async () => {
  const { order } = await owing(thb(5000), thb(2000));
  const made = [
    taken(await undo(owner, shop, await pays(order, thb(5000)))).payment_id,
    taken(await undo(owner, shop, await deposits(order, thb(2000)))).payment_id,
  ];
  const before = await books(order);
  for (const id of made)
    expect(
      await ledger(serviceClient(), "record_reversal", shop, {
        order_id: order,
        reverses_payment_id: id,
        received_at: new Date().toISOString(),
        source: "provider",
      }),
    ).toEqual(refusal("invalid_payment"));
  expect(await books(order)).toEqual(before);
});

describe("what the order page reads", () => {
  it("undoable_payments(): what can be undone now, for an owner or a manager; nobody else", async () => {
    const { order } = await owing(thb(5000), thb(2000));
    const paid = await pays(order, thb(1000));
    const deposit = await deposits(order, thb(2000));
    await serverPays(shop, order, thb(500), { received_at: new Date().toISOString() });
    const listed = await undoable(manager, shop, order);
    expect(listed.payments).toEqual([
      expect.objectContaining({ payment_id: paid, kind: "payment", method: "cash", amount: thb(1000), has_paper: false }),
      expect.objectContaining({ payment_id: deposit, kind: "deposit_in", amount: thb(2000) }),
    ]);
    taken(await undo(owner, shop, paid));
    expect((await undoable(owner, shop, order)).payments!.map((p) => p.payment_id)).toEqual([deposit]);
    expect(await undoable(staff, shop, order)).toEqual({ ok: false, reason: "not_allowed" });
    expect(await undoable(other.members.owner.db, shop, order)).toEqual({ ok: false, reason: "not_allowed" });
    expect((await undoable(other.members.owner.db, other, order)).payments).toEqual([]);
  });

  it("the History says who undid it and when; an undone deposit is not among the deposits taken", async () => {
    const { order } = await owing(thb(5000), thb(2000));
    const paid = await pays(order, thb(5000));
    const deposit = await deposits(order, thb(2000));
    taken(await undo(owner, shop, paid));
    taken(await undo(manager, shop, deposit));
    const { data } = await staff.rpc("order_history", { p_tenant_id: shop.id, p_order_id: order });
    const events = (data as unknown as { events: { event: string; by: string; detail: Record<string, unknown> }[] }).events;
    const person = (id: string) =>
      sqlValue(`select coalesce(platform_private.person_name('${id}'), 'null');`);
    const undone = events.filter((e) => e.detail.typed_wrong === true);
    expect(undone.map((e) => [e.event, e.detail.amount, e.by ?? "null"])).toEqual([
      ["refund", thb(5000), person(shop.members.owner.id)],
      ["deposit_out", thb(2000), person(shop.members.manager.id)],
    ]);
    expect(events.filter((e) => "typed_wrong" in e.detail)).toHaveLength(2);
    expect(depositSum(order)).toMatchObject({ taken: [], held: 0, due: thb(2000) });
  });

  it("the mark is for a refund and a deposit given back only, and an entry has one undo at most", async () => {
    const { order } = await owing(thb(5000));
    const paid = await pays(order, thb(5000));
    taken(await undo(owner, shop, paid));
    const copy = (columns: string, values: string) =>
      sql(`
        insert into platform.payments (tenant_id, order_id, amount, currency, source, received_at, typed_wrong, ${columns})
        select tenant_id, order_id, amount, currency, 'system', received_at, true, ${values}
        from platform.payments where id = '${paid}';`).failed;
    expect(copy("kind, method", "'payment', 'cash'")).toContain("payments_typed_wrong_check");
    expect(copy("kind, method, refunds_payment_id", "'refund', 'cash', id")).toContain("payments_one_undo");
  });
});
