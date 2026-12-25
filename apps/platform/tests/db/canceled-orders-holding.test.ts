/**
 * platform.canceled_orders_holding(): the canceled orders that still have a
 * deposit held or credit left, for the Dashboard (migration
 * 20270101003660_platform_money_fixes). Its figures are money_owed()'s, for
 * canceled orders alone: the parity test holds the two together.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { deleteTenant, serviceClient, sqlValue, type Db, type TestTenant } from "./helpers";
import { addCharge, makeOrder } from "./ledger";
import { asServer, byHand, moneyOwed, noon, ownerDoes, salesShop, satang } from "./sales";

type Holding = {
  ok: boolean;
  reason?: string;
  currency: string;
  count: number;
  totals: { credit: number; deposits_held: number };
  rows: {
    order_id: string;
    order_number: number;
    customer_name: string | null;
    credit: number;
    deposits_held: number;
  }[];
};

const DAY = noon("2026-05-04");
const shops: TestTenant[] = [];
let shop: TestTenant;
let other: TestTenant;

const newShop = async (label: string) => {
  const made = await salesShop(label);
  shops.push(made);
  return made;
};
const ask = async (db: Db, tenant: TestTenant) =>
  (await db.rpc("canceled_orders_holding" as never, { p_tenant_id: tenant.id } as never)) as unknown as {
    data: Holding | null;
    error: { code: string } | null;
  };
async function holding(tenant: TestTenant): Promise<Holding> {
  const { data, error } = await ask(tenant.members.owner.db, tenant);
  expect(error).toBeNull();
  expect(data).toMatchObject({ ok: true });
  return data!;
}
const plain = (h: Holding) => h.rows.map((r) => [r.order_id, r.credit / 100, r.deposits_held / 100]);
const cancel = (tenant: TestTenant, order: string) => ownerDoes(tenant, "cancel_order", order);

beforeAll(async () => {
  [shop, other] = await Promise.all([newShop("holding"), newShop("holding-b")]);
}, 60_000);
afterAll(() => Promise.all(shops.map(deleteTenant)));

describe("which orders", () => {
  it("a deposit of 5,000.00 on a canceled order is listed with its number and customer; given back, it is gone", async () => {
    const customer = await serviceClient()
      .from("customers")
      .insert({ tenant_id: shop.id, full_name: "Dao Deposit" } as never)
      .select("id");
    const order = await makeOrder(shop);
    await serviceClient().from("orders").update({ customer_id: customer.data![0].id }).eq("id", order).throwOnError();
    const { payment_id } = await asServer.deposit(shop, order, "deposit_in", satang(5000), DAY);
    expect(await holding(shop)).toMatchObject({ count: 0, rows: [], totals: { credit: 0, deposits_held: 0 } });
    await cancel(shop, order);
    const number = Number(sqlValue(`select number from platform.orders where id = '${order}';`));
    expect(await holding(shop)).toMatchObject({
      currency: "THB",
      count: 1,
      totals: { credit: 0, deposits_held: satang(5000) },
      rows: [
        { order_id: order, order_number: number, customer_name: "Dao Deposit", credit: 0, deposits_held: satang(5000) },
      ],
    });
    await asServer.deposit(shop, order, "deposit_out", satang(5000), DAY, { deposit_source_id: payment_id });
    expect(await holding(shop)).toMatchObject({ count: 0, rows: [] });
  });

  it("3,000.00 paid and canceled is credit of 3,000.00; written off, it is gone; a canceled order that never had money is not there", async () => {
    const order = await makeOrder(shop);
    await addCharge(shop, order, { total: satang(3000) });
    await asServer.pay(shop, order, satang(3000), DAY);
    await cancel(shop, order);
    const nothing = await makeOrder(shop);
    await addCharge(shop, nothing, { total: satang(800) });
    await cancel(shop, nothing);
    expect(plain(await holding(shop))).toEqual([[order, 3000, 0]]);
    await ownerDoes(shop, "write_off_credit", order);
    expect(await holding(shop)).toMatchObject({ count: 0, rows: [] });
  });
});

describe("who may ask", () => {
  it.each(["owner", "manager"] as const)("the %s: yes", async (role) => {
    expect((await ask(shop.members[role].db, shop)).data).toMatchObject({ ok: true });
  });
  it.each(["staff", "mechanic", "driver"] as const)("the %s: not_allowed", async (role) => {
    expect((await ask(shop.members[role].db, shop)).data).toEqual({ ok: false, reason: "not_allowed" });
  });
  it("another shop's owner: not_allowed; the server: no right to call it", async () => {
    expect((await ask(other.members.owner.db, shop)).data).toEqual({ ok: false, reason: "not_allowed" });
    expect((await ask(serviceClient(), shop)).error).toMatchObject({ code: "42501" });
  });
});

describe("the figures are money_owed()'s", () => {
  it("a mixed shop: its rows are the report's rows of canceled orders with credit or a deposit; the newest 20 come first, and the count and totals are of all", async () => {
    const mixed = await newShop("holding-mixed");
    const made: string[] = [];
    for (let i = 0; i < 24; i++) {
      const order = await makeOrder(mixed);
      made.push(order);
      if (i % 2) await addCharge(mixed, order, { total: satang(500 + i) });
      const paid = await asServer.pay(mixed, order, satang(700 + i), DAY);
      const deposit = await asServer.deposit(mixed, order, "deposit_in", satang(1000), DAY);
      if (i % 3 === 0) {
        const refund = await asServer.refund(mixed, order, satang(100), DAY);
        if (i % 6 === 0) await asServer.reverse(mixed, order, refund, DAY);
      }
      if (i % 4 === 0)
        await asServer.deposit(mixed, order, "deposit_out", satang(400), DAY, { deposit_source_id: deposit.payment_id });
      if (i % 5 === 0)
        await asServer.deposit(mixed, order, "deposit_capture", satang(300), DAY, {
          deposit_source_id: deposit.payment_id,
        });
      if (i === 7) await asServer.chargeback(mixed, order, paid, DAY);
      // Two stay booked, and are in the report alone.
      if (i < 22) await cancel(mixed, order);
    }
    // A fee kept on a canceled order, and a charge below zero.
    await addCharge(mixed, made[1], { total: satang(50) });
    await addCharge(mixed, made[2], { kind: "early_return", total: -satang(60) });

    const owed = (await moneyOwed(mixed)).rows.filter(
      (r) => r.status === "canceled" && (r.credit !== 0 || r.deposits_held !== 0),
    );
    const got = await holding(mixed);
    const key = (r: { order_number: number; order_id: string; credit: number; deposits_held: number }) => [
      r.order_number,
      r.order_id,
      r.credit,
      r.deposits_held,
    ];
    const newest = [...owed].sort((a, b) => b.order_number - a.order_number);
    expect(newest.length).toBeGreaterThan(20);
    expect(got.count).toBe(newest.length);
    expect(got.rows.map(key)).toEqual(newest.slice(0, 20).map(key));
    expect(got.totals).toEqual({
      credit: owed.reduce((sum, r) => sum + r.credit, 0),
      deposits_held: owed.reduce((sum, r) => sum + r.deposits_held, 0),
    });
    // The mix has both, and more than one kind of row went into them.
    expect(got.totals.credit).toBeGreaterThan(0);
    expect(new Set(owed.map((r) => r.deposits_held)).size).toBeGreaterThan(2);
  }, 120_000);
});

describe("speed: 20,000 orders, 2,000 of them canceled with a payment", () => {
  it("answers in under 100 ms", async () => {
    const big = await newShop("holding-speed");
    byHand(`
      insert into platform.orders (tenant_id, number, code, status, channel, mode, currency)
      select '${big.id}', g + 1,
        (select string_agg(substr('ABCDEFGHJKLMNPQRSTUVWXYZ23456789', 1 + ((g >> (5 * k)) & 31), 1), '' order by k)
         from generate_series(0, 5) k),
        case when g % 10 < 2 then 'canceled' else 'booked' end, 'walk_in', 'staff', 'THB'
      from generate_series(0, 19999) g;
      insert into platform.payments (tenant_id, order_id, kind, method, amount, currency, source, received_at, deposit_covers)
      select o.tenant_id, o.id, case when (o.number / 10) % 4 = 0 then 'deposit_in' else 'payment' end,
        'cash', 107000, 'THB', 'system', now(),
        case when (o.number / 10) % 4 = 0 then 107000 end
      from platform.orders o
      where o.tenant_id = '${big.id}' and (o.status = 'booked' or o.number % 10 = 1);`);
    sqlValue("analyze platform.orders; analyze platform.payments;");
    const claims = JSON.stringify({ sub: big.members.owner.id, role: "authenticated" });
    const lines = sqlValue(`
      select set_config('request.jwt.claims', '${claims}', false);
      ${`select 'ms ' || extract(epoch from (clock_timestamp() - a.t0)) * 1000 || ' ' || b.n
         from (select clock_timestamp() as t0 offset 0) a,
           lateral (select platform.canceled_orders_holding('${big.id}') ->> 'count' as n
             where a.t0 is not null offset 0) b;`.repeat(9)}`)
      .split("\n")
      .filter((line) => line.startsWith("ms "))
      .map((line) => line.split(" "));
    expect(lines).toHaveLength(9);
    for (const [, , count] of lines) expect(count).toBe("2000");
    const median = lines.map(([, ms]) => Number(ms)).sort((a, b) => a - b)[4];
    console.log(`canceled_orders_holding(): median ${median.toFixed(1)} ms`);
    expect(median).toBeLessThan(100);
  }, 120_000);
});
