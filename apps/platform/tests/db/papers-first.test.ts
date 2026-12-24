/**
 * Papers, part 1.2: its very first test (documents-and-emails.md §4 and §20;
 * migration 20270101003220). Run on Supabase and on the new stack.
 *
 *   "The trigger makes the paper in an inner block with its own 2-second
 *    lock timeout. If that fails, the block is undone, number included, the
 *    payment stays, and the payment is listed as 'paper missing' for owner
 *    and manager, with a button. The button makes it later with the
 *    payment's date and the next number."
 *
 * A paper is made to fail AFTER its number was taken: another session holds
 * the papers table, so the counter is raised and the paper's insert then
 * waits its 2 seconds out. And once before the number: the counter's own
 * row is held.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTenant,
  deleteTenant,
  holding,
  sqlBackground,
  type TestTenant,
} from "./helpers";
import { addCharge, asStaff, makeOrder, money, payments, taken } from "./ledger";
import {
  BANGKOK,
  brokenChecks,
  makeMissing,
  nextNumber,
  orderDocuments,
  paperOf,
  papers,
  papersList,
  papersOf,
  switchOn,
} from "./papers";

let shop: TestTenant;
const thb = (baht: number) => Math.round(baht * 100);
const VAT_7 = 700;
const year = new Date(Date.now() + 7 * 3_600_000).getUTCFullYear();

const orderOwing = async (baht: number) => {
  const order = await makeOrder(shop);
  await addCharge(shop, order, {
    total: thb(baht),
    groups: [[VAT_7, thb(baht)]],
  });
  return order;
};

const pays = (order: string, baht: number) =>
  asStaff(shop.members.staff.db, "record_payment", shop, {
    order_id: order,
    amount: thb(baht),
    method: "cash",
  });

beforeAll(async () => {
  shop = await createTenant("papers-first", BANGKOK);
  await switchOn(shop);
}, 120_000);

afterAll(async () => {
  await deleteTenant(shop);
});

describe("a paper that fails never takes the payment with it", () => {
  it("the paper fails after its number was taken: the payment is saved, the number goes back, the next paper has no gap, and the button makes the missing one with the payment's date and the next number", async () => {
    // A first, good payment: TI 1.
    const first = await orderOwing(1500);
    const one = taken(await pays(first, 1500));
    expect((await paperOf(one.payment_id)).number).toBe(1);
    expect(nextNumber(shop, "TI", year)).toBe(2);

    // Another session holds the papers table for 5 seconds.
    const marker = "pg_sleep(5.0101)";
    const holder = sqlBackground(`
      begin;
      lock table platform.documents in exclusive mode;
      select ${marker};
      commit;
    `);
    await holding(marker, holder);

    const second = await orderOwing(800);
    const started = Date.now();
    const two = await pays(second, 800);
    const took = Date.now() - started;
    // The payment is saved, 2 seconds later and before the holder let go.
    expect(two.error).toBeNull();
    expect(two.data).toMatchObject({ ok: true });
    expect(took).toBeGreaterThanOrEqual(1_900);
    expect(took).toBeLessThan(4_500);
    await holder;

    const paid = two.data!.payment_id!;
    expect((await payments(second)).map((p) => p.id)).toEqual([paid]);
    expect((await money(shop, second)).paid).toBe(thb(800));
    // No paper, and the number went back with it.
    expect(await papersOf(paid)).toEqual([]);
    expect(nextNumber(shop, "TI", year)).toBe(2);

    // Listed as missing: on the order, and on the Papers page.
    const onOrder = await orderDocuments(shop.members.staff.db, shop, second);
    expect(onOrder.payments).toEqual([
      expect.objectContaining({ payment_id: paid, paper: "missing", kind: "TI" }),
    ]);
    const list = await papersList(shop.members.manager.db, shop);
    expect(list.missing).toEqual([
      expect.objectContaining({ payment_id: paid, order_id: second, kind: "TI" }),
    ]);

    // The next good payment takes number 2: no gap.
    const third = await orderOwing(300);
    const three = taken(await pays(third, 300));
    expect((await paperOf(three.payment_id)).number).toBe(2);

    // The button: the payment's date, the next number.
    const made = await makeMissing(shop.members.manager.db, shop, paid);
    expect(made.error).toBeNull();
    expect(made.data).toMatchObject({ ok: true });
    const late = await paperOf(paid);
    expect(late).toMatchObject({ kind: "TI", number: 3, total: thb(800) });
    const row = (await payments(second))[0];
    // To the minute, at the shop's place (Bangkok, seven hours ahead).
    expect(late.content.payment.at).toBe(
      new Date(new Date(row.received_at).getTime() + 7 * 3_600_000)
        .toISOString()
        .slice(0, 16),
    );
    expect(late.doc_date).toBe(
      new Date(new Date(row.received_at).getTime() + 7 * 3_600_000)
        .toISOString()
        .slice(0, 10),
    );
    expect((await papersList(shop.members.owner.db, shop)).missing).toEqual([]);
    // Pressed again: nothing to make.
    expect((await makeMissing(shop.members.manager.db, shop, paid)).data).toEqual({
      ok: false,
      reason: "not_missing",
    });
    expect((await papers(second)).length).toBe(1);
    expect(brokenChecks(shop)).toEqual([]);
  }, 60_000);

  it("the counter's row is held by someone else: after 2 seconds the payment is saved without a paper, and nothing was counted", async () => {
    const before = nextNumber(shop, "TI", year);
    const marker = "pg_sleep(5.0202)";
    const holder = sqlBackground(`
      begin;
      select next_number from platform.document_counters
      where tenant_id = '${shop.id}' and kind = 'TI' and year = ${year} for update;
      select ${marker};
      commit;
    `);
    await holding(marker, holder);
    const order = await orderOwing(400);
    const started = Date.now();
    const called = await pays(order, 400);
    const took = Date.now() - started;
    expect(called.data).toMatchObject({ ok: true });
    expect(took).toBeGreaterThanOrEqual(1_900);
    expect(took).toBeLessThan(4_500);
    await holder;
    expect(await papersOf(called.data!.payment_id!)).toEqual([]);
    expect(nextNumber(shop, "TI", year)).toBe(before);
    taken(await makeMissing(shop.members.staff.db, shop, called.data!.payment_id!));
    expect((await paperOf(called.data!.payment_id!)).number).toBe(before);
    expect(brokenChecks(shop)).toEqual([]);
  }, 60_000);

  it("a cancel lands while the paper waits: the payment is still saved, without a paper", async () => {
    // Postgres does not run the statement timeout while a commit fires its
    // deferred triggers, so the paper's own 2 seconds are the only clock
    // there. A cancel can still land inside the paper's block (an operator,
    // or a statement that fires the trigger early, as here: it gets 1
    // second, less than the paper's 2). It must not take the payment along.
    const before = nextNumber(shop, "TI", year);
    const marker = "pg_sleep(5.0303)";
    const holder = sqlBackground(`
      begin;
      select next_number from platform.document_counters
      where tenant_id = '${shop.id}' and kind = 'TI' and year = ${year} for update;
      select ${marker};
      commit;
    `);
    await holding(marker, holder);
    const order = await orderOwing(300);
    const request = JSON.stringify({
      order_id: order,
      amount: thb(300),
      method: "transfer",
      source: "system",
      received_at: new Date().toISOString(),
    });
    const payer = await sqlBackground(`
      set statement_timeout = '1s';
      begin;
      select set_config('request.jwt.claims', '{"role":"service_role"}', true);
      select platform_private.record_payment('${shop.id}', '${request}'::jsonb, false, null)
        ->> 'ok';
      set constraints all immediate;
      commit;
    `);
    await holder;
    expect(payer.failed).toBe("");
    const rows = await payments(order);
    expect(rows.map((r) => [r.kind, r.amount])).toEqual([["payment", thb(300)]]);
    expect(await papersOf(rows[0].id)).toEqual([]);
    expect(nextNumber(shop, "TI", year)).toBe(before);
    taken(await makeMissing(shop.members.staff.db, shop, rows[0].id));
    expect((await paperOf(rows[0].id)).number).toBe(before);
    expect(brokenChecks(shop)).toEqual([]);
  }, 60_000);
});
