/**
 * Customer profiles, PR 3 (migration 20270101002400_platform_customer_fast_totals):
 * platform_private.customer_order_money(), which reads the money of all of a
 * customer's orders at once, says of every order exactly what
 * platform_private.order_money_core() says of it: paid, open, credit,
 * deposit held and card holds. customer_view()'s totals are its sum.
 *
 * Two ways of checking, because either alone could be blind:
 *   - each case has its five figures written out by hand below;
 *   - judge() then compares the two functions, order by order, over every
 *     order of the shop's customers (the cases, and orders that went through
 *     a long mixed run of ledger calls).
 *
 * What the ledger's functions never write, but the rule has an answer for
 * (a payment with more placed than it has left, a reversed write-off, a
 * reversed deposit, an order in another currency), is written straight into
 * the tables by the database's owner, with the row triggers off for that one
 * transaction, in this test's own shop.
 *
 * The shop, its people and its figures are made up. No date depends on today.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTenant,
  deleteTenant,
  serviceClient,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import {
  addCharge,
  ledger,
  makeOrder,
  RECEIVED,
  serverPays,
  setChargeStatus,
  taken,
} from "./ledger";
import { read } from "./order-reads";

const service = serviceClient();
const THB = { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" };
const baht = (n: number) => n * 100;

let shop: TestTenant;
let other: TestTenant;

/** An order's money: what is compared, in this order everywhere. */
type Figures = {
  charged: number;
  paid: number;
  open: number;
  credit: number;
  deposit_held: number;
  holds_open: number;
};
const NOTHING: Figures = {
  charged: 0,
  paid: 0,
  open: 0,
  credit: 0,
  deposit_held: 0,
  holds_open: 0,
};
type Row = Figures & { order_id: string; status: string; currency: string };

async function newCustomer(tenant: TestTenant, name: string): Promise<string> {
  const made = await service
    .from("customers")
    .insert({ tenant_id: tenant.id, full_name: name } as never)
    .select("id");
  if (made.error) throw new Error(made.error.message);
  return made.data[0].id;
}

/** An order of the customer with nothing on it. */
async function orderOf(customerId: string, status = "booked"): Promise<string> {
  const id = await makeOrder(shop, status);
  await service.from("orders").update({ customer_id: customerId }).eq("id", id).throwOnError();
  return id;
}

const reverse = async (orderId: string, paymentId: string) =>
  taken(
    await ledger(service, "record_reversal", shop, {
      order_id: orderId,
      reverses_payment_id: paymentId,
      source: "provider",
      received_at: RECEIVED,
    }),
  );
const refund = async (orderId: string, paymentId: string, amount: number) =>
  taken(
    await ledger(service, "record_refund", shop, {
      order_id: orderId,
      payment_id: paymentId,
      amount,
      method: "transfer",
      source: "system",
      received_at: RECEIVED,
    }),
  );
const chargeback = async (orderId: string, paymentId: string) =>
  taken(
    await ledger(service, "record_chargeback", shop, {
      order_id: orderId,
      payment_id: paymentId,
      source: "provider",
      received_at: RECEIVED,
    }),
  );
const deposit = async (orderId: string, kind: string, amount: number, from?: string) =>
  taken(
    await ledger(service, "record_deposit", shop, {
      order_id: orderId,
      kind,
      amount,
      source: "system",
      received_at: RECEIVED,
      ...(kind === "deposit_in" || kind === "deposit_out" ? { method: "cash" } : {}),
      ...(kind === "deposit_hold" ? { method: "card" } : {}),
      ...(from ? { deposit_source_id: from } : {}),
    }),
  );
async function writeOff(orderId: string): Promise<void> {
  const { data, error } = await shop.members.owner.db.rpc("write_off_credit", {
    p_tenant_id: shop.id,
    p_order_id: orderId,
  });
  if (error) throw new Error(error.message);
  expect(data).toMatchObject({ ok: true });
}

/** Rows no function writes, by the database's owner with the row triggers off. */
function byHand(statements: string): void {
  const done = sql(`
    begin;
    set local session_replication_role = replica;
    ${statements}
    commit;`);
  if (done.failed) throw new Error(done.failed);
}
const chargeByHand = (id: string, orderId: string, total: number, currency = "THB") => `
  insert into platform.order_charges
    (id, tenant_id, order_id, kind, currency, priced_at, total, tax_total, deposit, snapshot, status, batch)
  values ('${id}', '${shop.id}', '${orderId}', 'booking', '${currency}', '${RECEIVED}', ${total}, 0, 0, '{}', 'open', 1);`;
const paymentByHand = (
  id: string,
  orderId: string,
  kind: string,
  amount: number,
  more: Record<string, string> = {},
  currency = "THB",
) => `
  insert into platform.payments
    (id, tenant_id, order_id, kind, amount, currency, source, received_at, deposit_covers${Object.keys(more).map((k) => `, ${k}`).join("")})
  values ('${id}', '${shop.id}', '${orderId}', '${kind}', ${amount}, '${currency}', 'system', '${RECEIVED}', ${kind === "deposit_in" || kind === "deposit_hold" ? amount : "null"}${Object.values(more).map((v) => `, '${v}'`).join("")});`;
const placeByHand = (orderId: string, paymentId: string, chargeId: string, amount: number, reason = "receipt") => `
  insert into platform.payment_allocations (tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups)
  values ('${shop.id}', '${orderId}', '${paymentId}', '${chargeId}', ${amount}, '${reason}', '[]');`;

/** customer_order_money()'s rows, by order id. */
function moneyOf(tenant: TestTenant, customerId: string): Map<string, Row> {
  const out = sqlValue(
    `select coalesce(jsonb_agg(to_jsonb(m)), '[]')
     from platform_private.customer_order_money('${tenant.id}', '${customerId}') m;`,
  );
  const rows = JSON.parse(out) as Row[];
  const byOrder = new Map(rows.map((r) => [r.order_id, r]));
  // One row per order, never two.
  expect(byOrder.size).toBe(rows.length);
  return byOrder;
}

/**
 * Every order of the shop's customers, as the two functions say it. Answers
 * the orders compared and a line for each figure that differs. A row only
 * one of the two has is a difference.
 */
function judge(tenant: TestTenant): { orders: number; differences: string[] } {
  const out = sqlValue(`
    with ours as (
      select c.id as customer_id, m.*
      from platform.customers c
      cross join lateral platform_private.customer_order_money(c.tenant_id, c.id) m
      where c.tenant_id = '${tenant.id}'
    ),
    theirs as (
      select o.id as order_id, o.customer_id, o.status, o.currency,
        platform_private.order_money_core(o.tenant_id, o.id) as money,
        (select coalesce(sum(c.total), 0) from platform.order_charges c
          where c.order_id = o.id and c.status <> 'void') as charged
      from platform.orders o
      where o.tenant_id = '${tenant.id}' and o.customer_id is not null
    ),
    compared as (
      select coalesce(o.order_id, t.order_id) as order_id, f.name, f.ours, f.theirs
      from ours o
      full join theirs t on t.order_id = o.order_id and t.customer_id = o.customer_id
      cross join lateral (values
        ('status', o.status, t.status),
        ('currency', o.currency, t.currency),
        ('charged', o.charged::text, t.charged::text),
        ('paid', o.paid::text, t.money ->> 'paid'),
        ('open', o.open::text, t.money ->> 'open'),
        ('credit', o.credit::text, t.money ->> 'credit'),
        ('deposit_held', o.deposit_held::text, t.money ->> 'deposit_held'),
        ('holds_open', o.holds_open::text, t.money ->> 'holds_open')
      ) as f(name, ours, theirs)
    )
    select jsonb_build_object(
      'orders', (select count(*) from theirs),
      'differences', coalesce((
        select jsonb_agg(order_id || ' ' || name || ': ' || coalesce(ours, 'none')
          || ', order_money_core() ' || coalesce(theirs, 'none'))
        from compared where ours is distinct from theirs), '[]'));`);
  return JSON.parse(out) as { orders: number; differences: string[] };
}

type Case = {
  name: string;
  /** Puts the case on an empty booked order. */
  make: (orderId: string) => Promise<void>;
  /** The figures that are not 0. */
  expected: Partial<Figures>;
};

const CASES: Case[] = [
  { name: "an order with no money", make: async () => {}, expected: {} },
  {
    name: "part paid",
    make: async (o) => {
      await addCharge(shop, o, { total: baht(1700) });
      await serverPays(shop, o, baht(1000));
    },
    expected: { charged: baht(1700), paid: baht(1000), open: baht(700) },
  },
  {
    name: "a refund: the charge is open again by it",
    make: async (o) => {
      await addCharge(shop, o, { total: baht(1000) });
      const paid = await serverPays(shop, o, baht(1000));
      await refund(o, paid.payment_id, baht(300));
    },
    expected: { charged: baht(1000), paid: baht(700), open: baht(300) },
  },
  {
    name: "a reversed refund",
    make: async (o) => {
      await addCharge(shop, o, { total: baht(1000) });
      const paid = await serverPays(shop, o, baht(1000));
      await reverse(o, (await refund(o, paid.payment_id, baht(300))).payment_id);
    },
    expected: { charged: baht(1000), paid: baht(1000) },
  },
  {
    // What the refund took off the charge still counts in what is placed:
    // without it the credit would read ฿700.
    name: "฿1,000 paid, a ฿300 refund reversed, the charge voided later: ฿1,000 credit",
    make: async (o) => {
      const charge = await addCharge(shop, o, { total: baht(1000) });
      const paid = await serverPays(shop, o, baht(1000));
      await reverse(o, (await refund(o, paid.payment_id, baht(300))).payment_id);
      await setChargeStatus(charge, "void");
    },
    expected: { paid: baht(1000), credit: baht(1000) },
  },
  {
    name: "a payment's credit written off",
    make: async (o) => {
      await addCharge(shop, o, { total: baht(1200) });
      await serverPays(shop, o, baht(1500));
      await writeOff(o);
    },
    expected: { charged: baht(1200), paid: baht(1200) },
  },
  {
    name: "a credit charge written off: the shop kept the money, so paid is lower by it",
    make: async (o) => {
      await addCharge(shop, o, { total: baht(1000) });
      await serverPays(shop, o, baht(1000));
      await addCharge(shop, o, { kind: "difference", total: -baht(400) });
      await writeOff(o);
    },
    expected: { charged: baht(600), paid: baht(600) },
  },
  {
    name: "a chargeback",
    make: async (o) => {
      await addCharge(shop, o, { total: baht(1000) });
      await chargeback(o, (await serverPays(shop, o, baht(1000))).payment_id);
    },
    expected: { charged: baht(1000), open: baht(1000) },
  },
  {
    name: "a reversed chargeback",
    make: async (o) => {
      await addCharge(shop, o, { total: baht(1000) });
      const back = await chargeback(o, (await serverPays(shop, o, baht(1000))).payment_id);
      await reverse(o, back.payment_id);
    },
    expected: { charged: baht(1000), paid: baht(1000) },
  },
  {
    name: "a reversed chargeback, the charge voided later",
    make: async (o) => {
      const charge = await addCharge(shop, o, { total: baht(1000) });
      const back = await chargeback(o, (await serverPays(shop, o, baht(1000))).payment_id);
      await reverse(o, back.payment_id);
      await setChargeStatus(charge, "void");
    },
    expected: { paid: baht(1000), credit: baht(1000) },
  },
  {
    name: "a credit charge partly used: ฿1,500 of credit, ฿900 set against a swap",
    make: async (o) => {
      await addCharge(shop, o, { total: baht(3000) });
      await serverPays(shop, o, baht(3000));
      await addCharge(shop, o, { kind: "difference", total: -baht(1500) });
      await addCharge(shop, o, { kind: "swap", total: baht(900) });
    },
    expected: { charged: baht(2400), paid: baht(3000), credit: baht(600) },
  },
  {
    name: "canceled with money on it: its charge voided, the money is credit",
    make: async (o) => {
      const charge = await addCharge(shop, o, { total: baht(3000) });
      await serverPays(shop, o, baht(1000));
      await setChargeStatus(charge, "void");
      await service.from("orders").update({ status: "canceled" }).eq("id", o).throwOnError();
    },
    expected: { paid: baht(1000), credit: baht(1000) },
  },
  {
    name: "a withholding beside a payment: both pay the charge",
    make: async (o) => {
      await addCharge(shop, o, { total: baht(1000) });
      await serverPays(shop, o, baht(950));
      await serverPays(shop, o, baht(30), { kind: "withholding", method: undefined });
    },
    expected: { charged: baht(1000), paid: baht(980), open: baht(20) },
  },
  {
    name: "a deposit held: not paid, not credit",
    make: async (o) => {
      await addCharge(shop, o, { total: baht(1000), deposit: baht(3000) });
      await deposit(o, "deposit_in", baht(3000));
    },
    expected: { charged: baht(1000), open: baht(1000), deposit_held: baht(3000) },
  },
  {
    name: "a deposit part given back, that return reversed, and part given back again",
    make: async (o) => {
      const held = await deposit(o, "deposit_in", baht(3000));
      const back = await deposit(o, "deposit_out", baht(2000), held.payment_id);
      await reverse(o, back.payment_id);
      await deposit(o, "deposit_out", baht(500), held.payment_id);
    },
    expected: { deposit_held: baht(2500) },
  },
  {
    name: "a deposit part kept for a charge",
    make: async (o) => {
      await addCharge(shop, o, { kind: "late_return", total: baht(800) });
      const held = await deposit(o, "deposit_in", baht(3000));
      await deposit(o, "deposit_capture", baht(500), held.payment_id);
    },
    expected: { charged: baht(800), paid: baht(500), open: baht(300), deposit_held: baht(2500) },
  },
  {
    name: "a card hold part released, beside a deposit",
    make: async (o) => {
      const hold = await deposit(o, "deposit_hold", baht(5000));
      await deposit(o, "deposit_release", baht(1500), hold.payment_id);
      await deposit(o, "deposit_in", baht(200));
    },
    expected: { deposit_held: baht(200), holds_open: baht(3500) },
  },
  {
    name: "a charge that only carries a flag, and a voided charge",
    make: async (o) => {
      await addCharge(shop, o, { kind: "difference", total: 0 });
      await setChargeStatus(await addCharge(shop, o, { total: baht(4000) }), "void");
      await addCharge(shop, o, { kind: "addition", total: baht(250) });
    },
    expected: { charged: baht(250), open: baht(250) },
  },
  {
    // ฿1,200 placed from a ฿1,000 payment: ฿200 below 0. It takes nothing
    // off the ฿500 left over on the other payment.
    name: "a payment with money left over beside one that is overdrawn",
    make: async (o) => {
      const [charge, over, left] = [randomUUID(), randomUUID(), randomUUID()];
      byHand(
        chargeByHand(charge, o, baht(1200)) +
          paymentByHand(over, o, "payment", baht(1000), { method: "cash" }) +
          paymentByHand(left, o, "payment", baht(500), { method: "cash" }) +
          placeByHand(o, over, charge, baht(1200)),
      );
    },
    expected: { charged: baht(1200), paid: baht(1500), credit: baht(500) },
  },
  {
    name: "write-offs reversed, one of a payment and one of a credit charge",
    make: async (o) => {
      const [paid, ofPayment, ofCharge] = [randomUUID(), randomUUID(), randomUUID()];
      byHand(
        paymentByHand(paid, o, "payment", baht(900), { method: "cash" }) +
          paymentByHand(ofPayment, o, "credit_write_off", baht(300), { refunds_payment_id: paid }) +
          paymentByHand(randomUUID(), o, "reversal", baht(300), { reverses_payment_id: ofPayment }) +
          paymentByHand(ofCharge, o, "credit_write_off", baht(100)) +
          paymentByHand(randomUUID(), o, "reversal", baht(100), { reverses_payment_id: ofCharge }),
      );
    },
    expected: { paid: baht(900), credit: baht(900) },
  },
  {
    name: "a deposit reversed after part of it was given back: none is held",
    make: async (o) => {
      const held = randomUUID();
      byHand(
        paymentByHand(held, o, "deposit_in", baht(3000), { method: "cash" }) +
          paymentByHand(randomUUID(), o, "deposit_out", baht(1000), {
            method: "cash",
            deposit_source_id: held,
          }) +
          paymentByHand(randomUUID(), o, "reversal", baht(3000), { reverses_payment_id: held }),
      );
    },
    expected: {},
  },
  {
    // order_money_core() takes only refunds, write-offs and chargebacks off a
    // payment: a reversal that names the payment itself changes nothing.
    name: "a payment with a reversal naming it, no charge: still paid, and all of it credit",
    make: async (o) => {
      const paid = randomUUID();
      byHand(
        paymentByHand(paid, o, "payment", baht(1000), { method: "cash" }) +
          paymentByHand(randomUUID(), o, "reversal", baht(1000), { reverses_payment_id: paid }),
      );
    },
    expected: { paid: baht(1000), credit: baht(1000) },
  },
  {
    // ฿200 below 0 on a charge that asks for money: not open, and not credit.
    name: "a charge with more placed on it than its total",
    make: async (o) => {
      const [charge, paid] = [randomUUID(), randomUUID()];
      byHand(
        chargeByHand(charge, o, baht(1000)) +
          paymentByHand(paid, o, "payment", baht(1200), { method: "cash" }) +
          placeByHand(o, paid, charge, baht(1200)),
      );
    },
    expected: { charged: baht(1000), paid: baht(1200) },
  },
];

/** The same numbers every run (mulberry32): a failure can be run again. */
function numbers(seed: number) {
  let a = seed;
  return (below: number) => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) % below;
  };
}

type Total = {
  currency: string;
  orders: number;
  charged: number;
  paid: number;
  owed: number;
  credit: number;
};
const totals = async (tenant: TestTenant, customerId: string) =>
  (
    await read<{ ok: boolean; totals?: Total[] }>(tenant.members.owner.db, "customer_view", {
      p_tenant_id: tenant.id,
      p_customer_id: customerId,
    })
  ).totals;

/** What the totals were before this change: one order_money_core() call per order, drafts left out. */
const totalsByOrder = (tenant: TestTenant, customerId: string): Total[] =>
  JSON.parse(
    sqlValue(`
      select coalesce(jsonb_agg(to_jsonb(t) order by t.currency), '[]') from (
        select o.currency, count(*) as orders,
          sum((select coalesce(sum(c.total), 0) from platform.order_charges c
            where c.order_id = o.id and c.status <> 'void')) as charged,
          sum((m.money ->> 'paid')::bigint) as paid,
          sum((m.money ->> 'open')::bigint) as owed,
          sum((m.money ->> 'credit')::bigint) as credit
        from platform.orders o
        cross join lateral (
          select platform_private.order_money_core(o.tenant_id, o.id) as money offset 0) m
        where o.tenant_id = '${tenant.id}' and o.customer_id = '${customerId}'
          and o.status <> 'draft'
        group by o.currency) t;`),
  ) as Total[];

let everything: string;
const orderByCase = new Map<string, string>();

beforeAll(async () => {
  [shop, other] = await Promise.all([createTenant("cust-tot", THB), createTenant("cust-tot-b", THB)]);
  everything = await newCustomer(shop, "Every Case Eve");
  for (const c of CASES) {
    const id = await orderOf(everything);
    orderByCase.set(c.name, id);
    await c.make(id);
  }
}, 240_000);

afterAll(async () => {
  await Promise.all([deleteTenant(shop), deleteTenant(other)]);
}, 120_000);

describe("customer_order_money() says of each order what order_money_core() says", () => {
  it.each(CASES)("$name", ({ name, expected }) => {
    const id = orderByCase.get(name)!;
    expect(moneyOf(shop, everything).get(id)).toEqual({
      order_id: id,
      status: name.startsWith("canceled") ? "canceled" : "booked",
      currency: "THB",
      ...NOTHING,
      ...expected,
    });
    // The figures written above are order_money_core()'s too.
    const core = JSON.parse(
      sqlValue(`select platform_private.order_money_core('${shop.id}', '${id}');`),
    ) as Figures;
    const { paid, open, credit, deposit_held, holds_open } = { ...NOTHING, ...expected };
    expect(core).toMatchObject({ paid, open, credit, deposit_held, holds_open });
  });

  it("every order of the shop's customers, all five figures, after 240 mixed ledger calls on 12 more orders too", async () => {
    const who = await newCustomer(shop, "Long Run Lek");
    let done = 0;
    await Promise.all(
      Array.from({ length: 12 }, async (_, n) => {
        const pick = numbers(1000 + n);
        const id = await orderOf(who);
        const charges: string[] = [];
        const paid: string[] = [];
        const gone: string[] = [];
        const held: string[] = [];
        const one = (xs: string[]) => xs[pick(xs.length)];
        for (let step = 0; step < 20; step++) {
          const amount = baht(1 + pick(20) * 50);
          const act = step < 2 ? step : pick(10);
          // A refusal (nothing left to refund, already reversed) is part of the run.
          const send = async (fn: Parameters<typeof ledger>[1], request: Record<string, unknown>) => {
            const { data, error } = await ledger(service, fn, shop, {
              order_id: id,
              source: "system",
              received_at: RECEIVED,
              ...request,
            });
            if (error) throw new Error(`${fn}: ${error.message}`);
            if (data?.ok) done++;
            return data?.ok ? data.payment_id : undefined;
          };
          const keep = (xs: string[], made: string | undefined) => made && xs.push(made);
          if (act === 0) charges.push(await addCharge(shop, id, { total: amount }));
          else if (act === 1 || act === 2) keep(paid, await send("record_payment", { amount, method: "transfer" }));
          else if (act === 3) charges.push(await addCharge(shop, id, { kind: "difference", total: -amount }));
          else if (act === 4 && paid.length)
            keep(gone, await send("record_refund", { amount: baht(1 + pick(5) * 20), method: "transfer", payment_id: one(paid) }));
          else if (act === 5 && paid.length) keep(gone, await send("record_chargeback", { payment_id: one(paid) }));
          else if ((act === 6 || act === 7) && gone.length) await send("record_reversal", { reverses_payment_id: one(gone) });
          else if (act === 8) await setChargeStatus(one(charges)!, pick(3) === 0 ? "open" : "void");
          else if (held.length && pick(2) === 0)
            keep(gone, await send("record_deposit", { kind: "deposit_out", amount: baht(50), method: "cash", deposit_source_id: one(held) }));
          else keep(held, await send("record_deposit", { kind: "deposit_in", amount, method: "cash" }));
        }
      }),
    );
    // The run did something: not a row of refusals, and money of every kind is left.
    expect(done).toBeGreaterThan(60);
    const rows = [...moneyOf(shop, who).values()];
    expect(rows).toHaveLength(12);
    for (const figure of ["paid", "open", "credit", "deposit_held"] as const)
      expect(rows.some((r) => r[figure] > 0), figure).toBe(true);

    const judged = judge(shop);
    expect(judged.differences).toEqual([]);
    expect(judged.orders).toBeGreaterThanOrEqual(CASES.length + 12);
  }, 120_000);

  it("a draft has its row, with its status; an order without a customer and another customer's order are in nobody else's; a customer with no order has none", async () => {
    const who = await newCustomer(shop, "Draft Dao");
    const nobody = await newCustomer(shop, "Nothing Nok");
    const draft = await orderOf(who, "draft");
    await addCharge(shop, draft, { total: baht(3000) });
    const loose = await makeOrder(shop);
    await addCharge(shop, loose, { total: baht(100) });
    expect([...moneyOf(shop, who).values()]).toEqual([
      { order_id: draft, status: "draft", currency: "THB", ...NOTHING, charged: baht(3000), open: baht(3000) },
    ]);
    expect(moneyOf(shop, nobody).size).toBe(0);
    expect(moneyOf(shop, everything).has(draft)).toBe(false);
    expect(moneyOf(shop, everything).has(loose)).toBe(false);
  });

  it("another shop's customer: nothing, whichever of the two shops is named", async () => {
    const theirs = await newCustomer(other, "Other Shop Orn");
    const id = await makeOrder(other);
    await service.from("orders").update({ customer_id: theirs }).eq("id", id).throwOnError();
    expect(moneyOf(other, theirs).size).toBe(1);
    expect(moneyOf(shop, theirs).size).toBe(0);
    expect(moneyOf(other, everything).size).toBe(0);
  });
});

describe("customer_view()'s totals are the sum of it, as before", () => {
  it("every case at once: the sum of the figures above, and what one order_money_core() call per order comes to", async () => {
    const sum = { charged: 0, paid: 0, owed: 0, credit: 0 };
    for (const { expected } of CASES) {
      sum.charged += expected.charged ?? 0;
      sum.paid += expected.paid ?? 0;
      sum.owed += expected.open ?? 0;
      sum.credit += expected.credit ?? 0;
    }
    const seen = await totals(shop, everything);
    expect(seen).toEqual([{ currency: "THB", orders: CASES.length, ...sum }]);
    expect(seen).toEqual(totalsByOrder(shop, everything));
  });

  it("two currencies: a line each, in the currency's order; a draft in neither; a customer with only a draft, or with no order: no line", async () => {
    const who = await newCustomer(shop, "Two Currency Tan");
    const inBaht = await orderOf(who);
    await addCharge(shop, inBaht, { total: baht(500) });
    await serverPays(shop, inBaht, baht(200));
    // A shop has one currency, so no function makes this order.
    const inYen = await orderOf(who);
    const [charge, paid] = [randomUUID(), randomUUID()];
    byHand(
      `update platform.orders set currency = 'JPY' where id = '${inYen}';` +
        chargeByHand(charge, inYen, 9000, "JPY") +
        paymentByHand(paid, inYen, "payment", 10000, { method: "cash" }, "JPY") +
        placeByHand(inYen, paid, charge, 9000),
    );
    const draft = await orderOf(who, "draft");
    await addCharge(shop, draft, { total: baht(7000) });
    const seen = await totals(shop, who);
    expect(seen).toEqual([
      { currency: "JPY", orders: 1, charged: 9000, paid: 10000, owed: 0, credit: 1000 },
      { currency: "THB", orders: 1, charged: baht(500), paid: baht(200), owed: baht(300), credit: 0 },
    ]);
    expect(seen).toEqual(totalsByOrder(shop, who));

    const onlyDraft = await newCustomer(shop, "Only Draft Oy");
    await addCharge(shop, await orderOf(onlyDraft, "draft"), { total: baht(10) });
    expect(await totals(shop, onlyDraft)).toEqual([]);
    expect(await totals(shop, await newCustomer(shop, "No Order Nim"))).toEqual([]);
  });

  it("the totals come from it: customer_view() calls it once and order_money_core() not at all", () => {
    expect(
      sqlValue(`
        select (length(prosrc) - length(replace(prosrc, 'platform_private.customer_order_money(', '')))
            / length('platform_private.customer_order_money(') || ' ' || (prosrc like '%order_money_core%')
        from pg_proc where oid = 'platform.customer_view(uuid,uuid)'::regprocedure;`),
    ).toBe("1 false");
  });
});
