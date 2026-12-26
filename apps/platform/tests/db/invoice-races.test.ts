/**
 * The invoice (part 2.4; migration 20270101003820): two at the same moment,
 * and a real rental. Staged with gates, never with a clock: the first holds its
 * locks open, the second is seen waiting, then the first commits.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { deleteRequest, deleteSql, giveOrder, pickedUp } from "./customer-delete";
import { answered, holdAfter, holdRow, json, person, waits } from "./customer-merge";
import { createTenant, deleteTenant, GATE_TIMEOUTS, sqlValue, type TestTenant } from "./helpers";
import { billed, invoices, issueInvoice, shown } from "./invoices";
import { addCharge, makeOrder } from "./ledger";
import { BANGKOK, brokenChecks, COMPANY, saveBuyer, switchOn } from "./papers";

vi.setConfig(GATE_TIMEOUTS);

let shop: TestTenant;
beforeAll(async () => {
  shop = await createTenant("invoice-races", BANGKOK);
  await switchOn(shop);
}, 240_000);
afterAll(async () => {
  if (shop) expect(brokenChecks(shop)).toEqual([]);
  await deleteTenant(shop);
}, 240_000);

async function rental(customer?: string) {
  const id = await makeOrder(shop);
  await addCharge(shop, id, { total: 150000, groups: [[700, 150000]] });
  giveOrder(id, customer ?? (await person(shop)));
  return id;
}
const make = (id: string) => `platform.issue_invoice('${shop.id}', '${id}')`;
const staff = () => shop.members.staff;

it("two press at the same moment: one invoice, one number", async () => {
  const id = await rental();
  const first = await holdAfter(staff().id, make(id));
  const second = await waits(shop.members.owner.id, make(id));
  const one = answered(await first.finish());
  const two = answered(await second.run);
  expect(one).toMatchObject({ ok: true, repeat: false });
  expect(two).toMatchObject({ ok: true, repeat: true, code: one.code });
  expect(await invoices(id)).toHaveLength(1);
});

it("a payment first: the bill waits for it and asks only for the rest", async () => {
  const id = await rental();
  const paying = await holdAfter(
    staff().id,
    `platform.record_payment('${shop.id}', ${json({ order_id: id, amount: 50000, method: "cash", idempotency_key: randomUUID() })})`,
  );
  const bill = await waits(staff().id, make(id));
  expect(answered(await paying.finish()).ok).toBe(true);
  expect(answered(await bill.run)).toMatchObject({ ok: true, total: 100000 });
  const [inv] = await invoices(id);
  // The tax invoice of that payment is on it: it was made in the same step.
  expect(inv!.content.bill.papers.map((p) => p.total)).toEqual([50000]);
});

it("two orders at the same moment take two numbers with no gap", async () => {
  const [a, b] = [await rental(), await rental()];
  const first = await holdAfter(staff().id, make(a));
  const second = await waits(staff().id, make(b));
  await first.finish();
  await second.run;
  const [[one], [two]] = [await invoices(a), await invoices(b)];
  expect(two!.number).toBe(one!.number + 1);
});

it("a delete of the customer under way: the bill waits for it, and is made only because it was refused", async () => {
  const customer = await person(shop);
  const id = await rental(customer);
  expect((await saveBuyer(staff().db, shop, id, COMPANY)).data?.ok).toBe(true);
  sqlValue(`update platform.orders set status = 'archived', archived_at = now() where id = '${id}';`);
  const deleting = await holdAfter(shop.members.owner.id, deleteSql(shop, await deleteRequest(customer)));
  const bill = await waits(staff().id, make(id));
  // Money is open, so there is something to bill, so nobody is deleted.
  expect(answered(await deleting.finish())).toMatchObject({ ok: false, reason: "money_open" });
  expect(answered(await bill.run)).toMatchObject({ ok: true, repeat: false });
});

it("an owner deletes a customer who still owes money: the bill that waited is not made", async () => {
  const customer = await person(shop);
  const id = await rental(customer);
  expect((await saveBuyer(staff().db, shop, id, COMPANY)).data?.ok).toBe(true);
  sqlValue(`update platform.orders set status = 'archived', archived_at = now() where id = '${id}';`);
  const request = await deleteRequest(customer, { acknowledge_money: true });
  const deleting = await holdAfter(shop.members.owner.id, deleteSql(shop, request));
  const bill = await waits(staff().id, make(id));
  expect(answered(await deleting.finish()).ok).toBe(true);
  expect(answered(await bill.run)).toEqual({ ok: false, reason: "customer_anonymised" });
  expect(await invoices(id)).toEqual([]);
});

it("the bill first: the delete that waited erases the address on it", async () => {
  const customer = await person(shop);
  const id = await rental(customer);
  expect((await saveBuyer(staff().db, shop, id, COMPANY)).data?.ok).toBe(true);
  sqlValue(`update platform.orders set status = 'archived', archived_at = now() where id = '${id}';`);
  const billing = await holdAfter(staff().id, make(id));
  const request = await deleteRequest(customer, { acknowledge_money: true });
  const deleting = await waits(shop.members.owner.id, deleteSql(shop, request));
  expect(answered(await billing.finish()).ok).toBe(true);
  expect(answered(await deleting.run).ok).toBe(true);
  const [inv] = await invoices(id);
  expect(inv!.erased_at).not.toBeNull();
  expect(inv!.content.buyer).toMatchObject({ name: COMPANY.name, address: null, tax_id: null, branch: null });
  // Erasing is no change of the order; and nobody is left to send a new one to.
  expect(await shown(staff().db, shop, id)).toMatchObject({
    may_make: false, why_not: "customer_anonymised", invoices: [{ state: "current" }],
  });
});

it("an order that stays busy: after 6 seconds it gives up, with nothing made", async () => {
  const id = await rental();
  const row = await holdRow(`select 1 from platform.orders where id = '${id}' for no key update;`);
  const { error } = await issueInvoice(staff().db, shop, id);
  expect(["55P03", "57014"]).toContain(error?.code);
  await row.release();
  expect(await invoices(id)).toEqual([]);
});

it("a real rental: its bike, plate and times are on it; the model's new name is no change of the order", async () => {
  const out = await pickedUp(shop, await person(shop), 90000);
  const inv = await billed(staff().db, shop, out.orderId);
  const [line] = inv.content.lines;
  expect(line).toMatchObject({ charge: "rental", amount: 90000 });
  for (const field of ["title", "plate", "starts", "ends"] as const) expect(line![field], field).toBeTruthy();
  sqlValue(`
    update platform.products set name = 'Renamed bike' where id in (
      select product_id from platform.rentals where order_id = '${out.orderId}');`);
  expect((await shown(staff().db, shop, out.orderId)).invoices[0]!.state).toBe("current");
});

it("the day on it is the day at the order's place", async () => {
  // The first and the last zone of the world never share a day for long.
  for (const timezone of ["Pacific/Kiritimati", "Pacific/Pago_Pago"]) {
    const far = await createTenant("invoice-far", { country: "KI", currency: "AUD", locale: "en-AU", timezone });
    try {
      await switchOn(far, { registered: false });
      const id = await makeOrder(far);
      giveOrder(id, await person(far));
      await addCharge(far, id, { total: 5000 });
      const inv = await billed(far.members.staff.db, far, id);
      const day = new Intl.DateTimeFormat("en-CA", { timeZone: timezone }).format(new Date());
      expect(inv).toMatchObject({ doc_date: day, year: Number(day.slice(0, 4)), currency: "AUD" });
      expect(inv.content).toMatchObject({ language: "en", bill: { due_on: day } });
    } finally {
      await deleteTenant(far);
    }
  }
});
