/**
 * An order that was canceled and restored comes back with its money
 * (20270101003830): what was kept at the cancel counts as paid again, in the
 * ledger's own way (a "reversal" of each write-off), nothing is deleted; a
 * refund that was given stays given. The deposit's side is in
 * deposit-rule.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, serviceClient, sqlValue, type TestTenant } from "./helpers";
import { addCharge, asStaff, brokenInvariants, money, payments, serverPays, taken } from "./ledger";
import { restoreOrder } from "./order-edits";
import { orderDeposits, orderHistory, orderView, serverDeposit } from "./order-reads";
import { answer, cancel, customer, minutes, order, statusOf, vehicle } from "./order-status";
import {
  level,
  linesOf,
  onlineHold,
  openAccount,
  paid,
  standing,
  startPage,
  withPaymentsSecret,
} from "./payment-books";
import { online } from "./restore-online";
import { byHand, dated, moves, noon, ownerDoes, satang, THB } from "./sales";

let shop: TestTenant;
const DAY = 1440;
const NOW = Date.now();
const day = (n: number) => minutes(n * DAY, NOW);
const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;
const B = satang(1);

withPaymentsSecret();
beforeAll(async () => {
  shop = await createTenant("restore-money", THB);
  openAccount(shop);
}, 60_000);
afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});

/** An online booking of 1,000, paid. */
async function paidOnline(total = 1000 * B, pays = total) {
  const bike = await vehicle(shop);
  const o = await online(shop, [{ product: bike.id, from: day(5), to: day(7) }], { charge: total });
  await serverPays(shop, o.orderId, pays);
  return { ...o, bike };
}
const staffCancel = async (id: string) =>
  expect(await answer(cancel(staff(), shop, id))).toMatchObject({ ok: true });
const keepMoney = (id: string) => ownerDoes(shop, "write_off_credit", id);
const staffRestore = async (id: string) =>
  expect(await answer(restoreOrder(staff(), shop, id))).toMatchObject({ ok: true });
const refund = async (id: string, amount: number) =>
  taken(await asStaff(owner(), "record_refund", shop, { order_id: id, amount, method: "cash" }));
const kinds = async (id: string) =>
  (await payments(id)).filter((p) => p.kind !== "credit_applied").map((p) => [p.kind, p.amount]);

describe("kept at the cancel", () => {
  it("1,000 paid, canceled, kept, restored: 1,000 is paid and nothing is open; the ledger keeps every row", async () => {
    const o = await paidOnline();
    await staffCancel(o.orderId);
    await keepMoney(o.orderId);
    expect(await money(shop, o.orderId)).toMatchObject({ paid: 0, credit: 0, open: 0, balance: 0 });
    const before = await payments(o.orderId);

    await staffRestore(o.orderId);
    expect(await money(shop, o.orderId)).toMatchObject({
      paid: 1000 * B,
      open: 0,
      credit: 0,
      balance: 0,
    });
    const after = await payments(o.orderId);
    expect(after.slice(0, before.length)).toEqual(before);
    const [back, ...more] = after.slice(before.length);
    expect(more).toEqual([]);
    expect(back).toMatchObject({
      kind: "reversal",
      amount: 1000 * B,
      method: null,
      source: "staff",
      recorded_by: shop.members.staff.id,
      reverses_payment_id: before.find((p) => p.kind === "credit_write_off")!.id,
    });
    // It gets no paper, and none is missing for it.
    expect(sqlValue(`select platform_private.paper_due('${shop.id}', '${back.id}');`)).toMatch(
      /^(none|before_switch)$/,
    );
    const read = await orderView(staff(), shop, o.orderId);
    expect(JSON.stringify(read)).toContain('"kind":"reversal"');
    const history = JSON.stringify(await orderHistory(staff(), shop, o.orderId));
    expect(history).toContain('"event":"reversal"');
    // Its money can be given back like any other payment's.
    await refund(o.orderId, 1000 * B);
    expect(await money(shop, o.orderId)).toMatchObject({ paid: 0 });
  });

  it("a part given back and the rest kept: the kept part is paid, the refund stays given", async () => {
    const o = await paidOnline();
    await staffCancel(o.orderId);
    await refund(o.orderId, 400 * B);
    await keepMoney(o.orderId);
    await staffRestore(o.orderId);
    expect(await money(shop, o.orderId)).toMatchObject({ paid: 600 * B, open: 400 * B, credit: 0 });
  });

  it("all given back: nothing changes, 0 paid and all of it open", async () => {
    const o = await paidOnline();
    await staffCancel(o.orderId);
    await refund(o.orderId, 1000 * B);
    await staffRestore(o.orderId);
    expect(await money(shop, o.orderId)).toMatchObject({ paid: 0, open: 1000 * B, credit: 0 });
    expect(await kinds(o.orderId)).toEqual([
      ["payment", 1000 * B],
      ["refund", 1000 * B],
    ]);
  });

  it("what was kept before the cancel stays kept: a tip of 100, and a credit written off", async () => {
    const tip = await paidOnline(1000 * B, 1100 * B);
    await keepMoney(tip.orderId);
    await staffCancel(tip.orderId);
    await keepMoney(tip.orderId);
    await staffRestore(tip.orderId);
    expect(await money(shop, tip.orderId)).toMatchObject({ paid: 1000 * B, open: 0, credit: 0 });

    const less = await paidOnline();
    await addCharge(shop, less.orderId, { kind: "difference", total: -200 * B });
    await keepMoney(less.orderId);
    const was = await money(shop, less.orderId);
    await staffCancel(less.orderId);
    await keepMoney(less.orderId);
    await staffRestore(less.orderId);
    expect(await money(shop, less.orderId)).toMatchObject({
      paid: was.paid,
      open: 0,
      credit: 0,
      balance: was.balance,
    });
  });

  it("canceled and kept twice, restored twice: paid once", async () => {
    const o = await paidOnline();
    for (let n = 0; n < 2; n++) {
      await staffCancel(o.orderId);
      await keepMoney(o.orderId);
      await staffRestore(o.orderId);
      expect(await money(shop, o.orderId)).toMatchObject({ paid: 1000 * B, open: 0, credit: 0 });
    }
  });

  it("a restore that is refused leaves it kept", async () => {
    const o = await paidOnline();
    await staffCancel(o.orderId);
    await keepMoney(o.orderId);
    await order(shop, [{ product: o.bike.id, from: day(5), to: day(7) }]);
    const before = await payments(o.orderId);
    expect(await answer(restoreOrder(staff(), shop, o.orderId))).toMatchObject({
      ok: false,
      reason: "unavailable",
    });
    expect(await payments(o.orderId)).toEqual(before);
  });

  it("a counter order comes back as a draft with its money too", async () => {
    const bike = await vehicle(shop);
    const o = await order(shop, [{ product: bike.id, from: day(5), to: day(7) }], {
      customer: await customer(shop),
    });
    await addCharge(shop, o.orderId, { total: 800 * B });
    await serverPays(shop, o.orderId, 800 * B);
    await staffCancel(o.orderId);
    await keepMoney(o.orderId);
    await staffRestore(o.orderId);
    expect(statusOf(o.orderId)).toBe("draft");
    expect(await money(shop, o.orderId)).toMatchObject({ paid: 800 * B, open: 0, credit: 0 });
    await ownerDoes(shop, "reserve_order", o.orderId);
  });

  it("restored by the server: the row is the system's", async () => {
    const o = await paidOnline();
    await staffCancel(o.orderId);
    await keepMoney(o.orderId);
    expect(await answer(restoreOrder(serviceClient(), shop, o.orderId))).toMatchObject({ ok: true });
    expect((await payments(o.orderId)).at(-1)).toMatchObject({
      kind: "reversal",
      source: "system",
      recorded_by: null,
    });
  });
});

describe("the reports", () => {
  it("Sales: the money counts on the day it was paid; Credit kept +1,000 on the day of the cancel, -1,000 on the day of the restore; the drawer doesn't move", async () => {
    const o = await paidOnline();
    byHand(`update platform.payments set received_at = '${noon("2026-03-02")}' where order_id = '${o.orderId}';`);
    await dated(o.orderId, noon("2026-03-03"), async () => {
      await staffCancel(o.orderId);
      await keepMoney(o.orderId);
    });
    await dated(o.orderId, noon("2026-03-05"), () => staffRestore(o.orderId));
    const mine = moves(shop, "2026-03-01", "2026-03-06").filter((m) => m.order_id === o.orderId);
    expect(mine.map((m) => [m.day, m.line, m.sales, m.credit_kept, m.vat])).toEqual([
      ["2026-03-02", "payment", 1000 * B, 0, 0],
      ["2026-03-03", "credit_written_off", 0, 1000 * B, 0],
      ["2026-03-05", "write_off_reversed", 0, -1000 * B, 0],
    ]);
    expect(
      sqlValue(
        `select count(*) from platform_private.cash_moves('${shop.id}', '${shop.locationId}', false, null) where order_id = '${o.orderId}';`,
      ),
    ).toBe("0");
  });
});

describe("the deposit of an online booking", () => {
  it("a card hold let go at the cancel is asked again after the restore, also when the news comes later", async () => {
    for (const late of [false, true]) {
      const o = await paidOnline();
      byHand(`update platform.order_charges set deposit = ${3000 * B} where order_id = '${o.orderId}';`);
      const held = await serverDeposit(shop, o.orderId, "deposit_hold", 3000 * B);
      const letGoAt = async (received_at: string) =>
        serverDeposit(shop, o.orderId, "deposit_release", 3000 * B, {
          deposit_source_id: held,
          received_at,
        });
      await staffCancel(o.orderId);
      const then = sqlValue(`select clock_timestamp();`);
      if (!late) await letGoAt(new Date().toISOString());
      await staffRestore(o.orderId);
      if (late) await letGoAt(new Date(then).toISOString());
      expect(await orderDeposits(staff(), shop, o.orderId), `late: ${late}`).toMatchObject({
        required_total: 3000 * B,
        covered: 0,
        due: 3000 * B,
      });
    }
  });
});

describe("the warning 'paid, order canceled'", () => {
  /** Canceled by a person while held, then paid on the open page. */
  async function paidAfterCancel() {
    const { orderId } = await onlineHold(shop);
    const page = await startPage(shop, orderId);
    await staffCancel(orderId);
    await level(page, standing(page, { payments: [paid(105000)] }));
    expect(linesOf(orderId)).toMatchObject([{ what: "order_canceled", settled: false }]);
    return orderId;
  }
  it("is settled by the restore, by who pressed it, with 'Restored'", async () => {
    const id = await paidAfterCancel();
    await staffRestore(id);
    expect(linesOf(id)).toMatchObject([{ what: "order_canceled", settled: true }]);
    expect(
      sqlValue(
        `select concat_ws('|', settled_by, note) from platform.payment_red_lines where order_id = '${id}';`,
      ),
    ).toBe(`${shop.members.staff.id}|Restored`);
  });
  it("stays when its money was given back", async () => {
    const id = await paidAfterCancel();
    await refund(id, 105000);
    await staffRestore(id);
    expect(linesOf(id)).toMatchObject([{ what: "order_canceled", settled: false }]);
  });
});
