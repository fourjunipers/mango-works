/**
 * Papers, part 1.2 (migration 20270101003220; documents-and-emails.md §5):
 * "Two people at once: the second waits for the first one's commit, which is
 * short, then gets the next number." 50 payments at once give 50 numbers in
 * a row: no gap, no double, none missing.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, type TestTenant } from "./helpers";
import { addCharge, asStaff, makeOrder } from "./ledger";
import {
  BANGKOK,
  brokenChecks,
  papersList,
  shopPapers,
  switchOn,
} from "./papers";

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
