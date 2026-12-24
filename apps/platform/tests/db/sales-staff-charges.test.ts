/**
 * Extra charges typed by staff (20270101002950) in the sales reports: the
 * summary, the list, the CSV and Money owed, each to the satang, and the
 * comparison with the cash close.
 *
 * The figures are pins: a sale is money that moved, sales_moves() reads no
 * charge, and they passed on the first day. What was red is the name: a row
 * says what extra charge its money went to (20270101003030).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import en from "../../messages/en.json";
import th from "../../messages/th.json";
import { exportSales, salesCsv } from "../../lib/sales-csv";
import { asReportDb } from "../../lib/sales-data";
import { parseCsvRecords } from "../../lib/csv";
import { jan, onFixedDay, type FixedDay } from "./cash-clock";
import { deleteTenant, GATE_TIMEOUTS, type TestTenant } from "./helpers";
import { answer, archiveOrder, unarchiveOrder } from "./order-status";
import { asServer, dates, moneyOwed, noon, rowsOf, salesShop, satang, summed } from "./sales";
import { addStaffCharge, addUnitCharge, bringBack, broken, done, must, outBike, voidStaffCharge } from "./staff-charges";

vi.setConfig({ ...GATE_TIMEOUTS, testTimeout: 120_000 });

let shop: TestTenant;
let drawer: TestTenant;
beforeAll(async () => {
  [shop, drawer] = await Promise.all([salesShop("sales-extra"), salesShop("sales-extra-cash")]);
}, 120_000);
afterAll(() => Promise.all([deleteTenant(shop), deleteTenant(drawer)]));

type Bike = Awaited<ReturnType<typeof outBike>>;
/** A bike out and back, its booking of 1,500.00 on `day`, paid in cash that day unless said. */
async function rented(day: string, paid = 1500, of = shop): Promise<Bike> {
  const bike = await outBike(of, { charge: satang(1500) });
  await bringBack(of, bike);
  if (paid) await asServer.pay(of, bike.orderId, satang(paid), noon(day));
  return bike;
}
const charge = async (bike: Bike, reason = "damage", baht = 800, of = shop) =>
  done(
    await addStaffCharge(of.members.staff.db, of, {
      order_id: bike.orderId, unit_id: bike.unitId, reason, amount: satang(baht),
      ...(reason === "other" && { note: "Private words" }),
    }),
  ).charge_id as string;

const on = (day: string) => dates(day, day, "2025-11-01", "2025-11-01");
const totals = async (day: string) => {
  const { totals: t } = await summed(shop, on(day));
  return { rows: t.rows, sales: t.sales, vat: t.vat, before_vat: t.before_vat, deposits: t.deposits };
};
/** The day's rows of one order, oldest first: line, amount, what extra charge. */
const list = async (day: string, bike: Bike) =>
  (await rowsOf(shop, on(day))).rows
    .filter((r) => r.order_id === bike.orderId)
    .reverse()
    .map((r) => [r.line, r.amount, (r as unknown as { extra_charges: unknown }).extra_charges]);
const file = async (day: string, m: typeof en = en) => {
  const got = await exportSales(asReportDb(shop.members.owner.db), shop.id, on(day));
  if (got.kind !== "ready") throw new Error(got.kind);
  const text = salesCsv(got.rows, got.currency, {
    columns: Object.values(m.Reports.csv.columns),
    line: (line) => m.Reports.line[line],
    method: (method) => m.Reports.method[method],
    extra: m.OrderPage.chargeName.staff_charge,
    reason: (reason) => m.StaffCharges.reason[reason],
  });
  expect(text).not.toContain("Private words");
  // What it was, sales, deposits, VAT, before VAT; oldest first.
  return parseCsvRecords(text).slice(1).map(({ fields: f }) => [f[5], f[7], f[8], f[11], f[12]]).reverse();
};
const owes = async (bike: Bike) => {
  const row = (await moneyOwed(shop, { page_size: 1000 })).rows.find((r) => r.order_id === bike.orderId);
  return row ? { due: row.due_now, credit: row.credit, held: row.deposits_held } : null;
};
const nothing = { rows: 0, sales: 0, vat: 0, before_vat: 0, deposits: 0 };
const sale = (baht: number) => ({ rows: 1, sales: satang(baht), vat: 0, before_vat: satang(baht), deposits: 0 });
const extra = (reason: string, baht: number) => ({ reason, amount: satang(baht) });

describe("a charge of 800.00", () => {
  it("paid in cash: owed until then, a sale without VAT that day, named", async () => {
    const bike = await rented("2025-12-01");
    expect(await owes(bike)).toBeNull();
    await charge(bike);
    expect(await owes(bike)).toEqual({ due: satang(800), credit: 0, held: 0 });
    expect(await totals("2025-12-02")).toEqual(nothing);
    await asServer.pay(shop, bike.orderId, satang(800), noon("2025-12-02"));
    expect(await totals("2025-12-02")).toEqual(sale(800));
    expect(await list("2025-12-02", bike)).toEqual([["payment", satang(800), [extra("damage", 800)]]]);
    expect(await list("2025-12-01", bike)).toEqual([["payment", satang(1500), []]]);
    expect(await file("2025-12-02")).toEqual([["Payment · Extra charge (Damage)", "800.00", "0.00", "0.00", "800.00"]]);
    expect(await file("2025-12-02", th as typeof en)).toEqual([
      [`${th.Reports.line.payment} · ${th.OrderPage.chargeName.staff_charge} (${th.StaffCharges.reason.damage})`, "800.00", "0.00", "0.00", "800.00"],
    ]);
    expect(await owes(bike)).toBeNull();
  });

  it("kept from a deposit of 3,000.00: a sale on the day it is kept, not the day it was taken", async () => {
    const bike = await rented("2025-12-03");
    const { payment_id } = await asServer.deposit(shop, bike.orderId, "deposit_in", satang(3000), noon("2025-12-04"));
    await charge(bike, "lost_item");
    expect(await owes(bike)).toEqual({ due: satang(800), credit: 0, held: satang(3000) });
    await asServer.deposit(shop, bike.orderId, "deposit_capture", satang(800), noon("2025-12-05"), { deposit_source_id: payment_id });
    expect(await totals("2025-12-04")).toEqual({ ...nothing, rows: 1, deposits: satang(3000) });
    expect(await totals("2025-12-05")).toEqual({ ...sale(800), rows: 2, deposits: satang(-800) });
    expect((await summed(shop, on("2025-12-05"))).kept).toEqual({ from_deposits: satang(800), from_holds: 0 });
    const rows = await list("2025-12-05", bike);
    expect(rows).toHaveLength(2);
    expect(rows).toEqual(expect.arrayContaining([
      ["kept_from_deposit", satang(800), [extra("lost_item", 800)]],
      ["deposit_kept", satang(-800), []],
    ]));
    expect(await file("2025-12-05")).toEqual(expect.arrayContaining([
      [`${en.Reports.line.kept_from_deposit} · Extra charge (Lost item)`, "800.00", "0.00", "0.00", "800.00"],
      [en.Reports.line.deposit_kept, "0.00", "-800.00", "0.00", "0.00"],
    ]));
    expect(await owes(bike)).toEqual({ due: 0, credit: 0, held: satang(2200) });
  });

  it("paid by an overpayment on the order: no new sale, it was one on the day it came in; the row says how much of it", async () => {
    const bike = await rented("2025-12-06", 2300);
    expect(await owes(bike)).toEqual({ due: 0, credit: satang(800), held: 0 });
    const before = { day: await totals("2025-12-06"), all: (await summed(shop, dates("2025-12-06", "2026-11-30", "2025-11-01", "2025-11-01"))).totals.sales };
    expect(before.day.sales).toBe(satang(2300));
    await charge(bike, "fuel");
    expect(await totals("2025-12-06")).toEqual(before.day);
    expect((await summed(shop, dates("2025-12-06", "2026-11-30", "2025-11-01", "2025-11-01"))).totals.sales).toBe(before.all);
    expect(await list("2025-12-06", bike)).toEqual([["payment", satang(2300), [extra("fuel", 800)]]]);
    expect((await file("2025-12-06"))[0].slice(0, 2)).toEqual(["Payment · Extra charge (Fuel 800.00)", "2300.00"]);
    expect(await owes(bike)).toBeNull();
  });

  it("added and removed again unpaid: owed in between, never a sale", async () => {
    const bike = await rented("2025-12-07");
    const id = await charge(bike);
    expect(await owes(bike)).toEqual({ due: satang(800), credit: 0, held: 0 });
    done(await voidStaffCharge(shop.members.staff.db, shop, id));
    expect(await owes(bike)).toBeNull();
    expect(await totals("2025-12-07")).toMatchObject({ rows: 1, sales: satang(1500) });
    expect(await list("2025-12-07", bike)).toEqual([["payment", satang(1500), []]]);
  });

  it("added by a mechanic: owed and paid as any other", async () => {
    const bike = await rented("2025-12-08");
    done(await addUnitCharge(shop.members.mechanic.db, shop, { unit_id: bike.unitId, reason: "cleaning", amount: satang(800) }));
    expect(await owes(bike)).toEqual({ due: satang(800), credit: 0, held: 0 });
    await asServer.pay(shop, bike.orderId, satang(800), noon("2025-12-09"), { method: "transfer" });
    expect(await totals("2025-12-09")).toEqual(sale(800));
    expect(await list("2025-12-09", bike)).toEqual([["payment", satang(800), [extra("cleaning", 800)]]]);
    expect(await owes(bike)).toBeNull();
  });

  it("on an archived order: refused and no figure moves; reopened, charged, paid and archived again, the sale stays", async () => {
    const bike = await rented("2025-12-10");
    const owner = shop.members.owner.db;
    must(await answer(archiveOrder(owner, shop, bike.orderId)));
    const refused = await addStaffCharge(owner, shop, { order_id: bike.orderId, unit_id: bike.unitId, reason: "damage", amount: satang(800) });
    expect(refused.data).toEqual({ ok: false, reason: "order_archived" });
    expect(await owes(bike)).toBeNull();
    expect(await totals("2025-12-10")).toMatchObject({ rows: 1, sales: satang(1500) });

    must(await answer(unarchiveOrder(owner, shop, bike.orderId)));
    await charge(bike, "other");
    await asServer.pay(shop, bike.orderId, satang(800), noon("2025-12-11"));
    must(await answer(archiveOrder(owner, shop, bike.orderId)));
    expect(await totals("2025-12-11")).toEqual(sale(800));
    expect(await list("2025-12-11", bike)).toEqual([["payment", satang(800), [extra("other", 800)]]]);
    expect(await file("2025-12-11")).toEqual([["Payment · Extra charge (Other)", "800.00", "0.00", "0.00", "800.00"]]);
    expect(await owes(bike)).toBeNull();
  });
});

describe("one payment, more than one charge", () => {
  it("1,000.00 for damage 800.00 and fuel 200.00 names both; given back and removed, both rows still say what they were", async () => {
    const bike = await rented("2025-12-12");
    const [damage] = [await charge(bike), await charge(bike, "fuel", 200)];
    const paid = await asServer.pay(shop, bike.orderId, satang(1000), noon("2025-12-13"));
    expect(await list("2025-12-13", bike)).toEqual([["payment", satang(1000), [extra("damage", 800), extra("fuel", 200)]]]);
    expect((await file("2025-12-13"))[0][0]).toBe("Payment · Extra charge (Damage 800.00, Fuel 200.00)");
    await asServer.refund(shop, bike.orderId, satang(1000), noon("2025-12-14"), { payment_id: paid });
    expect(await totals("2025-12-14")).toEqual(sale(-1000));
    const back = await list("2025-12-14", bike);
    expect(back).toEqual([["refund", satang(-1000), [extra("damage", -800), extra("fuel", -200)]]]);
    done(await voidStaffCharge(shop.members.staff.db, shop, damage));
    expect(await list("2025-12-14", bike)).toEqual(back);
    expect(await list("2025-12-13", bike)).toHaveLength(1);
  });
});

it("the ledger's own rules hold after all of it", () => expect(broken(shop)).toEqual([]));

describe("the cash close, on a day with a charge paid in cash and one kept from a deposit", () => {
  type Check = {
    ok: boolean;
    sales: { page: number; close: number; difference: number };
    deposits: { page: number; close: number; difference: number };
    sentences: unknown[];
  };
  /** The ledger's own functions, dated on the fixed day as a server's row is. */
  const record = async (day: FixedDay, call: string, request: Record<string, unknown>, tail: string) => {
    const out = await day.run(
      `select platform_private.${call}('${drawer.id}', '${JSON.stringify({ source: "system", ...request })}'::jsonb, ${tail});`,
    );
    const got = JSON.parse(out.split("\n").find((l) => l.startsWith("{"))!) as { ok: boolean; payment_id: string };
    expect(got.ok, out).toBe(true);
    return got.payment_id;
  };

  it("both say 800.00 of sales in cash and 3,000.00 of deposits; the 500.00 kept is in neither drawer figure, and is a sale", async () => {
    const [cash, kept] = [await rented("2025-12-01", 1500, drawer), await rented("2025-12-01", 1500, drawer)];
    await charge(cash, "damage", 800, drawer);
    await charge(kept, "lost_item", 500, drawer);
    await onFixedDay(drawer, jan(4), async (day) => {
      const at = (time: string) => jan(4, time);
      await record(day, "record_payment", { order_id: cash.orderId, amount: satang(800), method: "cash", received_at: at("10:00") }, "false, null");
      const held = await record(day, "record_deposit", { order_id: kept.orderId, kind: "deposit_in", amount: satang(3000), method: "cash", received_at: at("11:00") }, "false");
      await record(day, "record_deposit", { order_id: kept.orderId, kind: "deposit_capture", amount: satang(500), deposit_source_id: held, received_at: at("12:00") }, "false");
      await day.clock(jan(4, "19:00"));
      const { answer: closed } = await day.close(satang(3800), { opening_float: 0 });
      expect(closed.ok, JSON.stringify(closed)).toBe(true);
      const { answer: check, raised } = await day.call<Check>("owner", `platform.sales_cash_check('${drawer.id}', '${drawer.locationId}', '2038-01-04')`);
      expect(raised).toBeNull();
      expect(check).toMatchObject({
        ok: true,
        sales: { page: satang(800), close: satang(800), difference: 0 },
        deposits: { page: satang(3000), close: satang(3000), difference: 0 },
        sentences: [],
      });
      const row = await day.row(closed.close_id as string);
      expect(row).toMatchObject({ difference: 0 });
      const { answer: page } = await day.call<{ totals: Record<string, number>; kept: unknown }>(
        "owner",
        `platform.sales_summary('${drawer.id}', '${JSON.stringify(dates("2038-01-04", "2038-01-04", "2038-01-03", "2038-01-03"))}')`,
      );
      expect(page!.totals).toMatchObject({ sales: satang(1300), deposits: satang(2500) });
      expect(page!.kept).toEqual({ from_deposits: satang(500), from_holds: 0 });
    });
  });
});
