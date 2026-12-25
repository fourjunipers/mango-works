/**
 * Papers, part 1.3 (migration 20270101003230; documents-and-emails.md §8):
 * what "Delete customer" erases from an order's buyer and from its papers,
 * and what the law makes the shop keep; the same through two merges, and
 * when the order has gone to somebody else since.
 *
 * Every detail is made up and holds a mark, so that a search finds any left.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parsePaper } from "../../lib/papers/check";
import { drawPaper } from "../../lib/papers/draw";
import { deleteCustomer, giveBackDeposit, giveOrder, takeDeposit } from "./customer-delete";
import { mergeInto, person } from "./customer-merge";
import { createTenant, deleteTenant, sqlValue, type TestTenant } from "./helpers";
import { addCharge, asStaff, makeOrder, taken } from "./ledger";
import {
  BANGKOK,
  brokenChecks,
  buyerRow,
  COMPANY,
  makeMissing,
  orderBuyer,
  orderDocuments,
  type Paper,
  paperOf,
  papers,
  papersList,
  reissue,
  saveBuyer,
  switchOn,
} from "./papers";

let shop: TestTenant;

beforeAll(async () => {
  shop = await createTenant("papers-erased", BANGKOK);
  await switchOn(shop);
}, 240_000);

afterAll(async () => {
  await deleteTenant(shop);
}, 240_000);

const MARKED = { ...COMPANY, name: "Kept Example Ltd.", address: "Room 40404, Example Road" };
const pay = async (order: string, amount: number) =>
  taken(
    await asStaff(shop.members.staff.db, "record_payment", shop, { order_id: order, amount, method: "cash" }),
  ).payment_id;
const giveBack = async (order: string, amount: number) => {
  await addCharge(shop, order, { kind: "difference", total: -amount, groups: [[700, -amount]] });
  return taken(
    await asStaff(shop.members.owner.db, "record_refund", shop, { order_id: order, amount, method: "cash" }),
  ).payment_id;
};
const save = async (order: string, buyer: Record<string, unknown> = MARKED) =>
  expect((await saveBuyer(shop.members.staff.db, shop, order, buyer)).data).toMatchObject({ ok: true });
/** The order is over: the customer can be deleted. */
const over = (order: string) =>
  sqlValue(`update platform.orders set status = 'archived', archived_at = now() where id = '${order}';`);
const remove = async (id: string) => expect(await deleteCustomer(shop, id)).toMatchObject({ ok: true });

/** An order with the company, ฿1,500.00 paid, ฿500.00 back, a deposit taken and returned; then done. */
async function whole(customer: string) {
  const order = await makeOrder(shop);
  await addCharge(shop, order, { total: 150000, groups: [[700, 150000]] });
  giveOrder(order, customer);
  await save(order);
  await pay(order, 150000);
  await giveBack(order, 50000);
  const deposit = await takeDeposit(shop, order, 300000);
  await giveBackDeposit(shop, order, deposit, 300000);
  over(order);
  const made = await papers(order);
  expect(made.map((p) => p.kind).sort()).toEqual(["CN", "DP", "DR", "TI"]);
  return { order, made };
}
/** Chapter 8's table: tax papers whole, slips with the name only. */
async function checkErased(order: string, made: Paper[]) {
  const now = await papers(order);
  expect(now.length).toBe(made.length);
  for (const was of made) {
    const is = now.find((p) => p.id === was.id)! as Paper & { erased_at: string | null };
    if (["DP", "DR"].includes(was.kind)) {
      expect(is.erased_at).not.toBeNull();
      expect(is.content).toEqual({
        ...was.content,
        buyer: { ...was.content.buyer, address: null, tax_id: null, branch: null, passport_encrypted: null },
      });
      expect(is.content.buyer.name).toBe(MARKED.name);
    } else expect(is).toEqual(was);
  }
}

describe("a deleted customer", () => {
  it("the buyer's details are gone; the tax invoice and the credit note stay whole; the slips keep the name alone, and still draw", async () => {
    const anna = await person(shop, { full_name: "Anna Example" });
    const { order, made } = await whole(anna);
    await remove(anna);
    expect(buyerRow(order)).toBe("");
    await checkErased(order, made);
    for (const { id } of made) {
      const { data, error } = await shop.members.staff.db.rpc(
        "document_view" as never,
        { p_tenant_id: shop.id, p_document_id: id } as never,
      );
      if (error) throw new Error(error.message);
      await drawPaper(parsePaper((data as unknown as { paper: unknown }).paper), { copy: false, test: true });
    }
    expect((await papersList(shop.members.owner.db, shop)).missing).toEqual([]);
    expect(brokenChecks(shop)).toEqual([]);
  });

  it("through two merges: the papers made for the first one follow", async () => {
    const [a, b, c] = [await person(shop), await person(shop), await person(shop)];
    const { order, made } = await whole(a);
    for (const [keep, merge] of [[b, a], [c, b]])
      expect((await mergeInto(shop, keep, merge)).ok).toBe(true);
    expect(buyerRow(order)).toContain("40404");
    await remove(c);
    expect(buyerRow(order)).toBe("");
    await checkErased(order, made);
  });

  it("the order went from Anna to Ben: deleting Ben leaves Anna's slip alone, deleting Anna erases it", async () => {
    const [anna, ben] = [await person(shop), await person(shop)];
    const { order, made } = await whole(anna);
    giveOrder(order, ben);
    await remove(ben);
    expect(await papers(order)).toEqual(made);
    await remove(anna);
    await checkErased(order, made);
  });

  it("a slip made before the order had a customer goes with the one it got", async () => {
    const order = await makeOrder(shop);
    await save(order);
    const deposit = await takeDeposit(shop, order, 300000);
    const slip = await paperOf(deposit);
    expect(slip).toMatchObject({ customer_id: null, content: { buyer: { address: MARKED.address } } });
    const anna = await person(shop);
    giveOrder(order, anna);
    await giveBackDeposit(shop, order, deposit, 300000);
    over(order);
    await remove(anna);
    expect((await paperOf(deposit)).content.buyer).toMatchObject({ name: MARKED.name, address: null, tax_id: null });
  });

  it("the reason typed for a paper made again goes; the canceled paper and the new one stay whole", async () => {
    const anna = await person(shop, { full_name: "Anna Example" });
    const order = await makeOrder(shop);
    await addCharge(shop, order, { total: 150000, groups: [[700, 150000]] });
    giveOrder(order, anna);
    const old = await paperOf(await pay(order, 150000));
    await save(order);
    const again = await reissue(shop.members.owner.db, shop, old, { reason: "Reason 40404" });
    expect(again.data?.ok).toBe(true);
    over(order);
    const made = await papers(order);
    await remove(anna);
    expect(sqlValue(`select count(*) from platform.documents where order_id = '${order}' and cancel_reason is not null;`)).toBe("0");
    expect((await papers(order)).map((p) => [p.id, p.status, p.content])).toEqual(
      made.map((p) => [p.id, p.status, p.content]),
    );
    // Made again after the delete: the paper is all there is.
    const issued = made.find((p) => p.status === "issued")!;
    expect((await reissue(shop.members.owner.db, shop, issued)).data).toEqual({
      ok: false, reason: "customer_anonymised",
    });
  });

  const reasonOn = (order: string) =>
    sqlValue(`select coalesce(string_agg(cancel_reason, ','), '') from platform.documents where order_id = '${order}';`);
  /** Anna's paid order goes to Ben; `again` makes Anna's paper again for Ben, with a typed reason. */
  async function passedOn(anna: string, ben: string) {
    const order = await makeOrder(shop);
    await addCharge(shop, order, { total: 150000, groups: [[700, 150000]] });
    giveOrder(order, anna);
    const old = await paperOf(await pay(order, 150000));
    giveOrder(order, ben);
    over(order);
    const again = async () =>
      expect((await reissue(shop.members.owner.db, shop, old, { reason: "Reason 40404" })).data).toMatchObject({ ok: true });
    return { order, again };
  }

  it("the order is Ben's by now, the reason stands on Anna's old paper: it is kept, and goes when Anna is deleted, through a merge too", async () => {
    const [anna, ben, cleo] = [await person(shop), await person(shop, { full_name: "Ben Example" }), await person(shop)];
    const { order, again } = await passedOn(anna, ben);
    await again();
    expect(reasonOn(order)).toBe("Reason 40404");
    expect((await mergeInto(shop, cleo, anna)).ok).toBe(true);
    await remove(cleo);
    expect(reasonOn(order)).toBe("");
  });

  it("Anna was deleted already, or was merged into somebody who was: the paper is made again for Ben, the reason is not kept", async () => {
    const [anna, dora, cleo] = [await person(shop), await person(shop), await person(shop)];
    const ben = await person(shop, { full_name: "Ben Example" });
    const [hers, merged] = [await passedOn(anna, ben), await passedOn(dora, ben)];
    await remove(anna);
    expect((await mergeInto(shop, cleo, dora)).ok).toBe(true);
    await remove(cleo);
    for (const one of [hers, merged]) {
      await one.again();
      expect(reasonOn(one.order)).toBe("");
      expect((await papers(one.order)).map((p) => p.status).sort()).toEqual(["canceled", "issued"]);
    }
  });

  it("no new details for a deleted customer, and their company is no longer read", async () => {
    const anna = await person(shop, { full_name: "Anna Example" });
    const { order } = await whole(anna);
    await remove(anna);
    const saved = await saveBuyer(shop.members.staff.db, shop, order, MARKED);
    expect(saved.data).toEqual({ ok: false, reason: "customer_anonymised" });
    expect((await orderBuyer(shop.members.staff.db, shop, order)).data).toMatchObject({
      saved: null, paper_to: { source: "customer", name: "Anna Example", address: null, tax_id: null },
    });
  });

  it('"withholds tax" stays without the details, so that no paper is listed as missing', async () => {
    const anna = await person(shop);
    const order = await makeOrder(shop);
    await addCharge(shop, order, { total: 150000, groups: [[700, 150000]] });
    giveOrder(order, anna);
    await save(order, { ...MARKED, withholds_tax: true });
    await pay(order, 150000);
    over(order);
    await remove(anna);
    expect(buyerRow(order)).toBe(`-|-|-|-|t|${anna}`);
    const seen = await orderDocuments(shop.members.staff.db, shop, order);
    expect(seen.payments!.map((p) => p.paper)).toEqual(["withholds_tax"]);
    expect((await papersList(shop.members.owner.db, shop)).missing).toEqual([]);
  });

  it("a paper still missing at the delete is made with the name only", async () => {
    const anna = await person(shop, { full_name: "Анна" });
    const order = await makeOrder(shop);
    await addCharge(shop, order, { total: 150000, groups: [[700, 150000]] });
    giveOrder(order, anna);
    const paid = await pay(order, 150000);
    expect(await papers(order)).toEqual([]);
    sqlValue(`update platform.customers set full_name = 'Anna Example' where id = '${anna}';`);
    await save(order);
    over(order);
    await remove(anna);
    expect((await makeMissing(shop.members.staff.db, shop, paid)).data?.ok).toBe(true);
    expect((await paperOf(paid)).content.buyer).toMatchObject({ name: "Anna Example", address: null, tax_id: null });
  });

  it("a refused delete erases nothing, and nobody else's papers are touched", async () => {
    const [anna, ben] = [await person(shop), await person(shop)];
    const [hers, his] = [await whole(anna), await whole(ben)];
    const open = await makeOrder(shop);
    giveOrder(open, anna);
    expect(await deleteCustomer(shop, anna)).toMatchObject({ ok: false, reason: "has_open_orders" });
    expect(await papers(hers.order)).toEqual(hers.made);
    expect(buyerRow(hers.order)).toContain("40404");
    over(open);
    await remove(anna);
    expect(await papers(his.order)).toEqual(his.made);
    expect(buyerRow(his.order)).toContain("40404");
  });

  it("the history of buyers and papers never held a detail or a reason, before or after", () => {
    expect(
      sqlValue(`select count(*) from platform.audit_events where tenant_id = '${shop.id}'
        and entity in ('documents', 'order_buyers')
        and (coalesce(before::text, '') || coalesce(after::text, '')) ~ '40404|Kept Example|${COMPANY.tax_id}';`),
    ).toBe("0");
    expect(
      sqlValue(`select count(*) > 0 from platform.audit_events where tenant_id = '${shop.id}' and entity = 'order_buyers';`),
    ).toBe("t");
  });
});
