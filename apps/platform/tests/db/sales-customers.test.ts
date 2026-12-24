/**
 * The reports after a customer is merged or deleted (customer profiles 4 and
 * 5, 20270101002700 and 20270101002900): neither writes a ledger row, so no
 * figure moves. A merged customer's sales stand under the one who was kept;
 * a deleted customer's stay, with the name.
 *
 * Pins: sales_moves() names no customer, and passed them on the first day.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { exportSales } from "../../lib/sales-csv";
import { asReportDb, moneyOwed, salesRows, salesSummary, type Read } from "../../lib/sales-data";
import { deleteCustomer, returned } from "./customer-delete";
import { mergeInto, moneyRows, person } from "./customer-merge";
import { deleteTenant, type TestTenant } from "./helpers";
import { asServer, moves, noon, salesShop, satang } from "./sales";

const filters = { from: "2025-12-01", to: "2025-12-31", compare_from: "2025-11-01", compare_to: "2025-11-30" };
let shop: TestTenant;
let kept: { id: string; order: string };
let double: { id: string; order: string };
let gone: { id: string; order: string };

const got = <T,>(read: Read<T>): T => {
  if (read.kind !== "ready") throw new Error(read.kind);
  return read.data;
};
const db = () => asReportDb(shop.members.owner.db);
const summary = async () => got(await salesSummary(db(), shop.id, filters));
const rows = async () => got(await salesRows(db(), shop.id, filters, null, 50)).rows;
const owed = async () => got(await moneyOwed(db(), shop.id, { page: 1, page_size: 50 }));
/** Whose name stands on the order's rows in the list, once each. */
const names = async (order: string) => [
  ...new Set((await rows()).filter((r) => r.order_id === order).map((r) => r.customer_name)),
];
/** A returned rental, paid and partly given back, its deposit taken and given back. */
async function customer(name: string) {
  const id = await person(shop, { full_name: name });
  const { orderId: order } = await returned(shop, id, satang(2140));
  const paid = await asServer.pay(shop, order, satang(1070), noon("2025-12-22"));
  await asServer.refund(shop, order, satang(107), noon("2025-12-23"), { refunds_payment_id: paid });
  const { payment_id: held } = await asServer.deposit(shop, order, "deposit_in", satang(3000), noon("2025-12-21"));
  await asServer.deposit(shop, order, "deposit_out", satang(3000), noon("2025-12-23"), { deposit_source_id: held });
  return { id, order };
}

beforeAll(async () => {
  shop = await salesShop("sales-customers");
  kept = await customer("Kept Kanya");
  double = await customer("Double Kanya");
  gone = await customer("Gone Greta");
}, 120_000);
afterAll(() => deleteTenant(shop));

describe("a merged customer", () => {
  it("their sales stand under the one who was kept, and no figure moves", async () => {
    const before = { summary: await summary(), moves: moves(shop), money: moneyRows(shop), owed: await owed() };
    expect(before.summary.totals.sales).toBe(satang(3 * 963));
    expect(await names(double.order)).toEqual(["Double Kanya"]);
    expect(await mergeInto(shop, kept.id, double.id)).toMatchObject({ ok: true });

    expect(await names(double.order)).toEqual(["Kept Kanya"]);
    expect(await names(kept.order)).toEqual(["Kept Kanya"]);
    expect(await summary()).toEqual(before.summary);
    expect(moves(shop)).toEqual(before.moves);
    expect(moneyRows(shop)).toBe(before.money);
    const now = await owed();
    expect(now.totals).toEqual(before.owed.totals);
    expect(now.rows.find((r) => r.order_id === double.order)?.customer_name).toBe("Kept Kanya");
  });
});

describe("a deleted customer", () => {
  it("their sales stay, with the name, in the list, Money owed and the CSV", async () => {
    const before = { summary: await summary(), rows: await rows(), owed: await owed(), money: moneyRows(shop) };
    expect(await deleteCustomer(shop, gone.id, { acknowledge_money: true })).toMatchObject({ ok: true });

    expect(await names(gone.order)).toEqual(["Gone Greta"]);
    expect(await summary()).toEqual(before.summary);
    expect(await rows()).toEqual(before.rows);
    const now = await owed();
    expect({ ...now, as_of: "" }).toEqual({ ...before.owed, as_of: "" });
    expect(moneyRows(shop)).toBe(before.money);
    const file = await exportSales(db(), shop.id, filters);
    if (file.kind !== "ready") throw new Error(file.kind);
    expect(file.rows.filter((r) => r.order_id === gone.order).map((r) => r.customer_name)).toEqual(
      Array(4).fill("Gone Greta"),
    );
  });
});
