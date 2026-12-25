/**
 * Cancel order as the order page sends it (one-order-page.md, part B): only
 * the order, no who and no why; then the money, by a call of its own. ฿750 of
 * rental and ฿2,000 of deposit are paid: the deposit is never credit, Keep
 * the money leaves the sales as they were, Refund takes them off that day.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteTenant, sqlValue, type TestTenant } from "./helpers";
import { addCharge, defaultTaxRate, makeOrder } from "./ledger";
import { asServer, byDay, dated, moves, noon, ownerDoes, salesShop, satang, sums } from "./sales";

let shop: TestTenant;
beforeAll(async () => {
  shop = await salesShop("cancel-money");
  await defaultTaxRate(shop, 700);
}, 60_000);
afterAll(() => deleteTenant(shop));

const PAID = "2025-12-22";
const CANCELED = "2025-12-28";
const paidDay = { sales: 75000, vat: 4907, deposits: 200000 };

/** ฿750 and the ฿2,000 deposit paid on the 22nd, canceled on the 28th. */
async function canceledOrder() {
  const order = await makeOrder(shop);
  await addCharge(shop, order, { kind: "booking", total: satang(750), groups: [[700, satang(750)]] });
  await asServer.pay(shop, order, satang(750), noon(PAID));
  await asServer.deposit(shop, order, "deposit_in", satang(2000), noon(PAID));
  await dated(order, noon(CANCELED), () => ownerDoes(shop, "cancel_order", order));
  return order;
}
const of = (order: string) => moves(shop).filter((m) => m.order_id === order);
const money = async (order: string) => {
  const { data, error } = await shop.members.owner.db.rpc("order_money", {
    p_tenant_id: shop.id,
    p_order_id: order,
  });
  if (error) throw error;
  const { credit, paid, deposit_held } = data as Record<string, number>;
  return { credit, paid, deposit_held };
};

describe("canceled with ฿750 of rental and ฿2,000 of deposit paid", () => {
  it("nothing sent for who and why: the database fills in its own", async () => {
    const order = await canceledOrder();
    expect(
      sqlValue(`select status || ' ' || cancelled_by || ' ' || cancel_reason from platform.orders where id = '${order}';`),
    ).toBe("canceled shop shop_request");
  });

  it("paid too much is ฿750; the deposit of ฿2,000 is not in it, and the cancel moves no money", async () => {
    const order = await canceledOrder();
    expect(await money(order)).toEqual({ credit: 75000, paid: 75000, deposit_held: 200000 });
    expect(byDay(of(order))).toEqual({ [PAID]: paidDay });
  });

  it("Keep the money: nothing is paid too much any more, the sales are what they were, the deposit stays", async () => {
    const order = await canceledOrder();
    const before = sums(of(order));
    await dated(order, noon(CANCELED), () => ownerDoes(shop, "write_off_credit", order));
    expect(await money(order)).toEqual({ credit: 0, paid: 0, deposit_held: 200000 });
    expect(byDay(of(order))).toEqual({ [PAID]: paidDay, [CANCELED]: { credit_kept: 75000 } });
    expect(sums(of(order))).toEqual({ ...before, credit_kept: 75000 });
  });

  it("Refund: the ฿750 leaves the sales on the day it goes back, the deposit stays", async () => {
    const order = await canceledOrder();
    await asServer.refund(shop, order, satang(750), noon(CANCELED));
    expect(await money(order)).toEqual({ credit: 0, paid: 0, deposit_held: 200000 });
    expect(byDay(of(order))).toEqual({ [PAID]: paidDay, [CANCELED]: { sales: -75000, vat: -4907 } });
  });
});
