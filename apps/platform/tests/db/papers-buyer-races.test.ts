/**
 * Papers, part 1.3 (migration 20270101003650; documents-and-emails.md §5 and
 * §8): two at the same moment. Staged with gates, never with a clock: the
 * first holds its locks open, the second is seen waiting, then the first
 * commits. The order of the locks: the order's row, the customer's, the
 * papers', the counters in the order of their letters. A deadlock would end one
 * of the two sessions with an error, and answered() throws on that.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { deleteRequest, deleteSql, giveOrder } from "./customer-delete";
import { answered, holdAfter, holdRow, inSession, json, person, runs, waits } from "./customer-merge";
import { createTenant, deleteTenant, GATE_TIMEOUTS, seenWaitingForLock, sqlValue, type TestTenant } from "./helpers";
import { addCharge, asStaff, makeOrder, taken } from "./ledger";
import {
  BANGKOK,
  brokenChecks,
  buyerRow,
  COMPANY,
  makeMissing,
  nextNumber,
  orderBuyer,
  type Paper,
  paperOf,
  papers,
  papersOf,
  saveBuyer,
  shopPapers,
  switchOn,
} from "./papers";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
let owner: string;
let manager: string;
let staff: string;

beforeAll(async () => {
  shop = await createTenant("papers-buyer-races", BANGKOK);
  await switchOn(shop);
  owner = shop.members.owner.id;
  manager = shop.members.manager.id;
  staff = shop.members.staff.id;
}, 240_000);

afterAll(async () => {
  await deleteTenant(shop);
}, 240_000);

const rental = async (total: number, customer?: string) => {
  const order = await makeOrder(shop);
  await addCharge(shop, order, { total, groups: [[700, total]] });
  giveOrder(order, customer ?? (await person(shop, { full_name: "Anna Example" })));
  return order;
};
const pay = async (order: string, amount: number) =>
  taken(await asStaff(shop.members.staff.db, "record_payment", shop, { order_id: order, amount, method: "cash" }))
    .payment_id;
const giveBack = async (order: string, amount: number) => {
  await addCharge(shop, order, { kind: "difference", total: -amount, groups: [[700, -amount]] });
  return taken(
    await asStaff(shop.members.owner.db, "record_refund", shop, { order_id: order, amount, method: "cash" }),
  ).payment_id;
};
const company = async (order: string) =>
  expect((await saveBuyer(shop.members.staff.db, shop, order, COMPANY)).data?.ok).toBe(true);
const over = (order: string) =>
  sqlValue(`update platform.orders set status = 'archived', archived_at = now() where id = '${order}';`);
const againSql = async (paper: Paper, more: Record<string, unknown> = {}) => {
  const read = await orderBuyer(shop.members.owner.db, shop, paper.order_id);
  return `platform.reissue_document('${shop.id}', '${paper.id}', ${json({ buyer: read.data!.paper_to, ...more })})`;
};
const saveSql = (order: string, customer: string) =>
  `platform.save_order_buyer('${shop.id}', '${order}', ${json({ customer_id: customer, ...COMPANY })})`;
const printSql = (id: string) => `platform.mark_printed('${shop.id}', '${id}', false)`;
const paySql = (order: string, amount: number) =>
  `platform.record_payment('${shop.id}', ${json({ order_id: order, amount, method: "cash", idempotency_key: randomUUID() })})`;
const refundSql = (order: string, amount: number) =>
  `platform.record_refund('${shop.id}', ${json({ order_id: order, amount, method: "cash", idempotency_key: randomUUID() })})`;
/** A deposit as the server reports it: staff record none on an archived order. */
const depositSql = (order: string) =>
  `platform_private.record_deposit('${shop.id}', ${json({ order_id: order, kind: "deposit_in", amount: 300000, method: "cash", source: "provider", received_at: new Date().toISOString(), idempotency_key: randomUUID() })}, false)`;
const deleting = async (id: string) => deleteSql(shop, await deleteRequest(id));

describe("a paper made again", () => {
  it("TRACE 4. ฿15,000.00 with a credit note of ฿500.00, two people at once: one new invoice and one new note; the second is told the new number", async () => {
    const order = await rental(1500000);
    const invoice = await paperOf(await pay(order, 1500000));
    await giveBack(order, 50000);
    await company(order);
    const next = nextNumber(shop, "TI", invoice.year)!;
    const call = await againSql(invoice);
    const first = await holdAfter(owner, call);
    const second = await waits(manager, call);
    const made = answered(await first.finish());
    expect(made).toMatchObject({ ok: true });
    expect(answered(await second.run)).toEqual({
      ok: false, reason: "replaced", document_id: made.document_id, code: made.code,
    });
    expect((await papers(order)).map((p) => `${p.kind} ${p.status} ${p.total}`).sort()).toEqual([
      "CN canceled 50000", "CN issued 50000", "TI canceled 1500000", "TI issued 1500000",
    ]);
    expect(nextNumber(shop, "TI", invoice.year)).toBe(next + 1);
    expect(brokenChecks(shop)).toEqual([]);
  });

  it("TRACE 5a. The customer is deleted in between, the delete first: making again waits, then is refused; the old papers stand", async () => {
    const anna = await person(shop, { full_name: "Anna Example" });
    const order = await rental(1500000, anna);
    const invoice = await paperOf(await pay(order, 1500000));
    await company(order);
    over(order);
    const call = await againSql(invoice);
    const first = await holdAfter(owner, await deleting(anna));
    const second = await waits(manager, call);
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toEqual({ ok: false, reason: "customer_anonymised" });
    expect(await papers(order)).toEqual([invoice]);
    expect(buyerRow(order)).toBe("");
  });

  it("TRACE 5b. Making again first: the delete waits, then erases the buyer; both papers stay whole", async () => {
    const anna = await person(shop, { full_name: "Anna Example" });
    const order = await rental(1500000, anna);
    const invoice = await paperOf(await pay(order, 1500000));
    await company(order);
    over(order);
    const remove = await deleting(anna);
    const first = await holdAfter(owner, await againSql(invoice));
    const second = await waits(owner, remove);
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run).ok).toBe(true);
    expect((await papers(order)).map((p) => [p.status, p.content.buyer.name])).toEqual([
      ["canceled", "Anna Example"], ["issued", COMPANY.name],
    ]);
    expect(buyerRow(order)).toBe("");
  });

  it("the old paper's customer is deleted while the order is Ben's by now: whichever is first, no typed reason is left", async () => {
    for (const deleteFirst of [true, false]) {
      const [anna, ben] = [await person(shop, { full_name: "Anna Example" }), await person(shop, { full_name: "Ben Example" })];
      const order = await rental(100000, anna);
      const invoice = await paperOf(await pay(order, 100000));
      giveOrder(order, ben);
      over(order);
      const remove = await deleting(anna);
      const again = await againSql(invoice, { reason: "Typed for Anna" });
      const first = deleteFirst ? await holdAfter(owner, remove) : await holdAfter(manager, again);
      const second = deleteFirst ? await waits(manager, again) : await waits(owner, remove);
      expect(answered(await first.finish()).ok).toBe(true);
      expect(answered(await second.run).ok).toBe(true);
      expect((await papers(order)).map((p) => p.status).sort()).toEqual(["canceled", "issued"]);
      expect(sqlValue(`select count(*) from platform.documents where order_id = '${order}' and cancel_reason is not null;`)).toBe("0");
    }
  });

  it("a refund at the same moment. Making again first: the refund waits, and its note names the new invoice", async () => {
    const order = await rental(100000);
    const invoice = await paperOf(await pay(order, 100000));
    await addCharge(shop, order, { kind: "difference", total: -30000, groups: [[700, -30000]] });
    await company(order);
    const first = await holdAfter(manager, await againSql(invoice));
    const second = await waits(owner, refundSql(order, 30000));
    const made = answered(await first.finish());
    expect((made.documents as unknown[]).length).toBe(1);
    const note = await paperOf(answered(await second.run).payment_id as string);
    expect(note).toMatchObject({ kind: "CN", status: "issued", corrects_document_id: made.document_id });
    expect(note.content.corrects!.number).toBe(made.code);
    expect(note.content.buyer.name).toBe(COMPANY.name);
    expect(brokenChecks(shop)).toEqual([]);
  });

  it("a refund at the same moment. The refund first: making again waits, and the refund's note is made again with the invoice", async () => {
    const order = await rental(100000);
    const invoice = await paperOf(await pay(order, 100000));
    await addCharge(shop, order, { kind: "difference", total: -30000, groups: [[700, -30000]] });
    await company(order);
    // The note is made at the end of the refund's transaction: before the gate.
    const first = await holdAfter(owner, refundSql(order, 30000), "set constraints all immediate;");
    const second = await waits(manager, await againSql(invoice));
    const back = answered(await first.finish()).payment_id as string;
    const made = answered(await second.run);
    expect((made.documents as { kind: string }[]).map((d) => d.kind)).toEqual(["TI", "CN"]);
    const notes = await papersOf(back);
    expect(notes.map((p) => p.status).sort()).toEqual(["canceled", "issued"]);
    const note = notes.find((p) => p.status === "issued")!;
    expect(note.corrects_document_id).toBe(made.document_id);
    expect(note.content.corrects!.number).toBe(made.code);
    expect(brokenChecks(shop)).toEqual([]);
  });

  it("the order's row comes first: with it held by somebody, no paper, customer or counter is locked", async () => {
    const order = await rental(100000);
    const invoice = await paperOf(await pay(order, 100000));
    await company(order);
    const held = await holdRow(`select 1 from platform.orders where id = '${order}' for no key update;`);
    const second = await waits(manager, await againSql(invoice));
    for (const row of [
      `select 1 from platform.documents where id = '${invoice.id}' for update nowait`,
      `select 1 from platform.customers where id = '${invoice.customer_id}' for update nowait`,
      `select 1 from platform.document_counters where tenant_id = '${shop.id}' for update nowait`,
    ])
      expect((await runs(null, row)).failed).toBe("");
    await held.release();
    expect(answered(await second.run).ok).toBe(true);
  });

  it("two series: the counters in the order of their letters. With the note's counter held, the invoice's is not taken yet", async () => {
    const order = await rental(100000);
    const invoice = await paperOf(await pay(order, 100000));
    await giveBack(order, 30000);
    await company(order);
    const counter = (kind: string, how: string) =>
      `select 1 from platform.document_counters where tenant_id = '${shop.id}' and kind = '${kind}' for update ${how}`;
    const held = await holdRow(`${counter("CN", "")};`);
    const second = await waits(manager, await againSql(invoice));
    expect((await runs(null, counter("TI", "nowait"))).failed).toBe("");
    await held.release();
    expect(answered(await second.run).ok).toBe(true);
  });

  it("20 made again while 20 payments come in: the numbers are the next 40 invoices' and the next 10 notes', each once, and each is told its own", async () => {
    const old: Paper[] = [];
    const fresh: string[] = [];
    for (let i = 0; i < 20; i++) {
      const order = await rental(100000);
      old.push(await paperOf(await pay(order, 100000)));
      if (i % 2) await giveBack(order, 30000);
      await company(order);
      fresh.push(await rental(50000));
    }
    const calls = await Promise.all(old.map((paper) => againSql(paper)));
    const { year } = old[0];
    const next = { TI: nextNumber(shop, "TI", year)!, CN: nextNumber(shop, "CN", year)! };
    const known = new Set((await shopPapers(shop)).map((p) => p.id));
    const ran = await Promise.all([
      ...calls.map((call) => runs(manager, call)),
      ...fresh.map((order) => runs(staff, paySql(order, 50000))),
    ]);
    for (const one of ran) expect(answered(one).ok).toBe(true);
    const made = (await shopPapers(shop)).filter((p) => !known.has(p.id));
    const numbers = (kind: string) =>
      made.filter((p) => p.kind === kind).map((p) => p.number).sort((a, b) => a - b);
    const from = (first: number, count: number) => Array.from({ length: count }, (_, i) => first + i);
    expect(numbers("TI")).toEqual(from(next.TI, 40));
    expect(numbers("CN")).toEqual(from(next.CN, 10));
    expect(made.length).toBe(50);
    // The code is the number's, and each call was told the ones of its own papers.
    for (const p of made)
      expect(p.code).toBe(`${p.kind}-${year}-${String(p.number).padStart(5, "0")}`);
    old.forEach((was, i) => {
      const told = answered(ran[i]) as unknown as { code: string; documents: { document_id: string; code: string }[] };
      expect(told.documents.length).toBe(i % 2 ? 2 : 1);
      for (const d of told.documents) expect(made.find((p) => p.id === d.document_id)?.code).toBe(d.code);
      expect(made.find((p) => p.replaces_document_id === was.id)?.code).toBe(told.code);
    });
    expect(brokenChecks(shop)).toEqual([]);
  }, 180_000);
});

describe("original and copy", () => {
  it("two people print at the same moment: one original, one copy", async () => {
    const { id } = await paperOf(await pay(await rental(100000), 100000));
    const first = await holdAfter(owner, printSql(id));
    const second = await waits(staff, printSql(id));
    const one = answered(await first.finish());
    expect(one).toMatchObject({ ok: true, print: "original" });
    expect(answered(await second.run)).toEqual({ ...one, print: "copy" });
  });

  it("printed while it is made again: the print waits, then says canceled", async () => {
    const order = await rental(100000);
    const paper = await paperOf(await pay(order, 100000));
    await company(order);
    const first = await holdAfter(owner, await againSql(paper));
    const second = await waits(staff, printSql(paper.id));
    expect(answered(await first.finish()).ok).toBe(true);
    expect(answered(await second.run)).toEqual({ ok: true, print: "canceled", first_printed_at: null });
  });
});

describe("the buyer against a delete, a payment and another customer", () => {
  it("the delete first: the save waits and is refused; the save first: the delete waits and erases it", async () => {
    const [anna, ben] = [await person(shop), await person(shop)];
    const [hers, his] = [await rental(100000, anna), await rental(100000, ben)];
    // Paid, so that nothing is owed.
    for (const order of [hers, his]) {
      await pay(order, 100000);
      over(order);
    }
    const gone = await holdAfter(owner, await deleting(anna));
    const late = await waits(staff, saveSql(hers, anna));
    expect(answered(await gone.finish()).ok).toBe(true);
    expect(answered(await late.run)).toEqual({ ok: false, reason: "customer_anonymised" });

    const remove = await deleting(ben);
    const saved = await holdAfter(staff, saveSql(his, ben));
    const then = await waits(owner, remove);
    expect(answered(await saved.finish()).ok).toBe(true);
    expect(answered(await then.run).ok).toBe(true);
    expect([buyerRow(hers), buyerRow(his)]).toEqual(["", ""]);
  });

  it("the save first, a payment at the same moment: it waits, and its paper carries the company", async () => {
    const order = await rental(100000);
    const customer = sqlValue(`select customer_id from platform.orders where id = '${order}';`);
    const first = await holdAfter(staff, saveSql(order, customer));
    const second = await waits(owner, paySql(order, 100000));
    expect(answered(await first.finish()).ok).toBe(true);
    const paid = answered(await second.run);
    expect((await paperOf(paid.payment_id as string)).content.buyer.name).toBe(COMPANY.name);
  });

  it("the order goes to Ben while a save for Anna waits: customer_changed, and nothing of Anna's is kept", async () => {
    const [anna, ben] = [await person(shop), await person(shop)];
    const order = await rental(100000, anna);
    const held = await holdRow(`update platform.orders set customer_id = '${ben}' where id = '${order}';`);
    const second = await waits(staff, saveSql(order, anna));
    await held.release();
    expect(answered(await second.run)).toEqual({ ok: false, reason: "customer_changed" });
    expect(buyerRow(order)).toBe("");
  });

  it("a deposit's slip made while the customer is deleted keeps no address", async () => {
    const anna = await person(shop, { full_name: "Anna Example" });
    const order = await rental(100000, anna);
    await pay(order, 100000);
    await company(order);
    over(order);
    const first = await holdAfter(owner, await deleting(anna));
    // The slip is made at the end of the payment's transaction and waits
    // there for the delete, for 2 seconds at most: after that it is missing,
    // and is made by hand below. Either way it reads the buyer after the delete.
    const marker = `slip-${order}`;
    const second = inSession(null, depositSql(order), `deposit-${order}`, `set constraints all immediate /* ${marker} */;`);
    await seenWaitingForLock(marker);
    expect(answered(await first.finish()).ok).toBe(true);
    const deposit = answered(await second).payment_id as string;
    if ((await papersOf(deposit)).length === 0)
      expect((await makeMissing(shop.members.staff.db, shop, deposit)).data?.ok).toBe(true);
    const slips = [await paperOf(deposit)];
    expect(slips.map((p) => p.content.buyer)).toEqual([
      expect.objectContaining({ name: "Anna Example", address: null, tax_id: null }),
    ]);
  });
});
