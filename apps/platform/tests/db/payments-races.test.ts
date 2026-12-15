/**
 * Phase 3, stage 3: the payments ledger under true concurrency, and the
 * statement triggers that apply credit (migration 20261130000100;
 * docs/phase-3-plan.md §6.4 "Credit", §8 row 3, §10 item 10).
 *
 * The races are on gates, never on a clock: every call of a round is a
 * database session of its own, waiting at one gate before it calls; the
 * gate opens when all of them are there, so they reach the order's row at
 * the same instant, in whatever order the database lets them through. Each
 * round ends with exact amounts, the invariants of §6.4 "Credit" and an
 * unchanged deadlock count. Three shops: Bangkok (THB), New York (USD,
 * daylight saving), Saigon (VND).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  closedGate,
  createTenant,
  deleteTenant,
  GATE_TIMEOUTS,
  serviceClient,
  sql,
  sqlBackground,
  type TestTenant,
  until,
} from "./helpers";
import {
  addCharge,
  allocations,
  type Answer,
  brokenInvariants,
  deadlocks,
  ledger,
  makeOrder,
  money,
  payments,
  RECEIVED,
  serverPays,
  setChargeStatus,
  taken,
} from "./ledger";

vi.setConfig(GATE_TIMEOUTS);
/** A round opens up to 22 sessions, each a `docker exec`. */
const RACE_TIMEOUT = 240_000;

let bangkok: TestTenant;
let newYork: TestTenant;
let saigon: TestTenant;
const service = serviceClient();
let deadlocksBefore: number;

/** Each shop with an amount that is a round figure in its currency. */
const shops = () =>
  [
    { shop: bangkok, unit: 10_000, rate: 700 },
    { shop: newYork, unit: 2_500, rate: 887 },
    { shop: saigon, unit: 50_000, rate: 1000 },
  ] as const;

beforeAll(async () => {
  [bangkok, newYork, saigon] = await Promise.all([
    createTenant("race-bkk", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    }),
    createTenant("race-nyc", {
      country: "US",
      currency: "USD",
      locale: "en-US",
      timezone: "America/New_York",
    }),
    createTenant("race-sgn"),
  ]);
  deadlocksBefore = deadlocks();
}, 120_000);

afterAll(async () => {
  try {
    for (const tenant of [bangkok, newYork, saigon]) {
      if (tenant) expect(brokenInvariants(tenant)).toEqual([]);
    }
    expect(deadlocks()).toBe(deadlocksBefore);
  } finally {
    await Promise.all([
      deleteTenant(bangkok),
      deleteTenant(newYork),
      deleteTenant(saigon),
    ]);
  }
}, 120_000);

const json = (value: unknown) => JSON.stringify(value).replaceAll("'", "''");

/** A ledger call as the server, as SQL text. */
const serverCall = (
  fn: string,
  tenant: TestTenant,
  request: Record<string, unknown>,
) => `platform.${fn}('${tenant.id}', '${json(request)}'::jsonb)`;

const payment = (
  tenant: TestTenant,
  orderId: string,
  amount: number,
  more: Record<string, unknown> = {},
) =>
  serverCall("record_payment", tenant, {
    order_id: orderId,
    amount,
    method: "promptpay",
    source: "provider",
    provider: "stripe",
    provider_ref: `pi_${randomUUID()}`,
    received_at: RECEIVED,
    ...more,
  });

type Raced = { answer: Answer | null; out: string; failed: string };

/**
 * Runs each statement in a session of its own, all released at the same
 * instant: each waits at one gate, as the server (service role), and the
 * gate opens once every one of them is there. A statement is either a
 * function call (its answer is read) or, with `raw`, SQL to run as it is.
 */
async function atOnce(
  statements: (string | { raw: string })[],
): Promise<Raced[]> {
  const gate = await closedGate();
  const marker = `start-${randomUUID().slice(0, 8)}`;
  const sessions = statements.map((statement) =>
    sqlBackground(`
      begin;
      select set_config('request.jwt.claims', '{"role":"service_role"}', true);
      ${gate.wait(marker)}
      ${typeof statement === "string" ? `select ${statement}::text;` : statement.raw}
      commit;`),
  );
  await until(
    `select case when count(*) = ${statements.length} then 'all' else '' end
     from pg_stat_activity
     where state = 'active' and query like '%${marker}%' and pid <> pg_backend_pid();`,
    120_000,
  );
  await gate.open();
  return (await Promise.all(sessions)).map(({ out, failed }) => {
    const line = out
      .split("\n")
      .reverse()
      .find((l) => l.startsWith("{") && l.includes('"ok"'));
    return { answer: line ? (JSON.parse(line) as Answer) : null, out, failed };
  });
}

const allOk = (raced: Raced[]) => {
  for (const [index, { answer, failed }] of raced.entries()) {
    expect(failed, `call ${index}`).toBe("");
    expect(answer?.ok, `call ${index}: ${JSON.stringify(answer)}`).toBe(true);
  }
};

describe("20 parallel payments, a refund and a cancel on one order, in any order", () => {
  /**
   * An order owing 20 units plus the 3 already paid, in two charges. The
   * calls: 20 payments of one unit, a refund of the 3, a cancel.
   */
  const scene = async (shop: TestTenant, unit: number, rate: number) => {
    const order = await makeOrder(shop);
    await addCharge(shop, order, {
      total: 12 * unit,
      groups: [[rate, 12 * unit]],
    });
    await addCharge(shop, order, {
      kind: "period",
      total: 11 * unit,
      groups: [[rate, 10 * unit]],
      due_at: "2036-01-01T00:00:00Z",
    });
    const first = await serverPays(shop, order, 3 * unit);
    return { order, first: first.payment_id };
  };

  const settled = async (
    shop: TestTenant,
    order: string,
    unit: number,
    first: string,
  ) => {
    // The cancel voided both charges; every payment is on the ledger; the
    // refund took the 3 back: the customer's credit is exactly the 20.
    const read = await money(shop, order);
    expect(read).toMatchObject({
      balance: -20 * unit,
      credit: 20 * unit,
      open: 0,
      paid: 20 * unit,
    });
    expect(read.charges.map((c) => [c.status, c.allocated])).toEqual([
      ["void", 0],
      ["void", 0],
    ]);
    const rows = await payments(order);
    expect(rows.filter((r) => r.kind === "payment")).toHaveLength(21);
    const refunds = rows.filter((r) => r.kind === "refund");
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({
      refunds_payment_id: first,
      amount: 3 * unit,
    });
    expect(rows.filter((r) => !["payment", "refund"].includes(r.kind))).toEqual(
      [],
    );
    const status = await service
      .from("orders")
      .select("status")
      .eq("id", order);
    expect(status.data![0].status).toBe("canceled");
    expect(brokenInvariants(shop)).toEqual([]);
  };

  it(
    "released at the same instant, each a session of its own: every call is taken, the balance is exact, 0 deadlocks (each shop)",
    async () => {
      for (const { shop, unit, rate } of shops()) {
        const { order, first } = await scene(shop, unit, rate);
        const raced = await atOnce([
          ...Array.from({ length: 20 }, () => payment(shop, order, unit)),
          serverCall("record_refund", shop, {
            order_id: order,
            amount: 3 * unit,
            method: "transfer",
            payment_id: first,
            source: "system",
            received_at: RECEIVED,
          }),
          `platform.cancel_order('${shop.id}', '${order}')`,
        ]);
        allOk(raced);
        await settled(shop, order, unit, first);
        expect(deadlocks()).toBe(deadlocksBefore);
      }
    },
    RACE_TIMEOUT,
  );

  it(
    "through the API, as many at once as it lets through: five rounds a shop, the same exact end",
    async () => {
      for (const { shop, unit, rate } of shops()) {
        for (let round = 0; round < 5; round++) {
          const { order, first } = await scene(shop, unit, rate);
          const calls = [
            ...Array.from({ length: 20 }, () =>
              ledger(service, "record_payment", shop, {
                order_id: order,
                amount: unit,
                method: "transfer",
                source: "system",
                received_at: RECEIVED,
              }),
            ),
            ledger(service, "record_refund", shop, {
              order_id: order,
              amount: 3 * unit,
              method: "transfer",
              payment_id: first,
              source: "system",
              received_at: RECEIVED,
            }),
            service
              .rpc("cancel_order", { p_tenant_id: shop.id, p_order_id: order })
              .then(({ data, error }) => ({ data: data as Answer, error })),
          ];
          // Shuffled, so that the cancel and the refund are not always sent
          // last.
          const sent = calls
            .map((call, index) => ({ call, key: (index * 7 + round * 5) % 22 }))
            .sort((x, y) => x.key - y.key)
            .map(({ call }) => call);
          for (const done of await Promise.all(sent)) {
            expect(done.error, JSON.stringify(done.error)).toBeNull();
            expect(done.data?.ok, JSON.stringify(done.data)).toBe(true);
          }
          await settled(shop, order, unit, first);
        }
      }
      expect(deadlocks()).toBe(deadlocksBefore);
    },
    RACE_TIMEOUT,
  );
});

describe("credit applied under concurrency", () => {
  it(
    "the 20-payment race with a charge added mid-way: whenever the charge lands, every unit ends on a charge and nothing is left over",
    async () => {
      for (const { shop, unit, rate } of shops()) {
        const order = await makeOrder(shop);
        await addCharge(shop, order, {
          total: 10 * unit,
          groups: [[rate, 10 * unit]],
        });
        const raced = await atOnce([
          ...Array.from({ length: 20 }, () => payment(shop, order, unit)),
          // A writer that holds no order row: the service role's own
          // insert. The trigger applies whatever credit is there.
          {
            raw: `insert into platform.order_charges
              (tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total,
                rate_groups, snapshot)
              values ('${shop.id}', '${order}', 'extension', '${shop.currency}', now(),
                '2036-01-01T00:00:00Z', ${10 * unit},
                0, '[{"rate_bp": ${rate}, "gross": "${10 * unit}"}]', '{}');`,
          },
        ]);
        for (const { failed } of raced) expect(failed).toBe("");
        for (const { answer } of raced.slice(0, 20))
          expect(answer?.ok, JSON.stringify(answer)).toBe(true);
        const read = await money(shop, order);
        expect(read).toMatchObject({
          balance: 0,
          open: 0,
          credit: 0,
          paid: 20 * unit,
        });
        expect(
          read.charges.map((c) => [c.kind, c.allocated, c.settled]),
        ).toEqual([
          ["booking", 10 * unit, true],
          ["extension", 10 * unit, true],
        ]);
        // One row per unit of money that reached a charge: nothing was
        // applied twice, whichever of the 21 writers applied it.
        const rows = await allocations(order);
        expect(rows.reduce((sum, r) => sum + r.amount, 0)).toBe(20 * unit);
        expect(rows.every((r) => r.amount > 0)).toBe(true);
        expect(await payments(order)).toHaveLength(20);
        expect(brokenInvariants(shop)).toEqual([]);
        expect(deadlocks()).toBe(deadlocksBefore);
      }
    },
    RACE_TIMEOUT,
  );

  it(
    "a new charge, a payment and a refund on one order at once: ten rounds, the same exact end in every order of arrival",
    async () => {
      for (let round = 0; round < 10; round++) {
        const { shop, unit } = shops()[round % 3];
        const order = await makeOrder(shop);
        await addCharge(shop, order, { total: 10 * unit });
        await serverPays(shop, order, 10 * unit);
        const extra = await serverPays(shop, order, 5 * unit, {
          source: "provider",
        });
        const raced = await atOnce([
          {
            raw: `insert into platform.order_charges
              (tenant_id, order_id, kind, currency, priced_at, total, tax_total, snapshot)
              values ('${shop.id}', '${order}', 'addition', '${shop.currency}', now(),
                ${8 * unit}, 0, '{}');`,
          },
          payment(shop, order, 3 * unit),
          serverCall("record_refund", shop, {
            order_id: order,
            amount: 2 * unit,
            method: "transfer",
            payment_id: extra.payment_id,
            source: "system",
            received_at: RECEIVED,
          }),
        ]);
        for (const { failed } of raced)
          expect(failed, `round ${round}`).toBe("");
        allOk(raced.slice(1));
        // 18 charged; 10 + 5 + 3 − 2 = 16 paid: 2 owed, no credit.
        const read = await money(shop, order);
        expect(read, `round ${round}`).toMatchObject({
          balance: 2 * unit,
          open: 2 * unit,
          credit: 0,
          paid: 16 * unit,
        });
        expect(brokenInvariants(shop)).toEqual([]);
      }
      expect(deadlocks()).toBe(deadlocksBefore);
    },
    RACE_TIMEOUT,
  );
});

describe("a provider row recorded twice at once (the webhook and the page's return call)", () => {
  it(
    "gives one row: both calls are answered with it, one of them as a repeat (five rounds a shop, on a gate)",
    async () => {
      for (const { shop, unit } of shops()) {
        for (let round = 0; round < 5; round++) {
          const order = await makeOrder(shop);
          await addCharge(shop, order, { total: 4 * unit });
          const request = {
            provider_ref: `pi_${randomUUID()}`,
            received_at: "2031-05-06T07:08:09Z",
          };
          const raced = await atOnce([
            payment(shop, order, 3 * unit, request),
            payment(shop, order, 3 * unit, request),
          ]);
          allOk(raced);
          const [a, b] = raced.map((r) => r.answer!);
          expect(a.payment_id).toBe(b.payment_id);
          expect([a.repeat === true, b.repeat === true].sort()).toEqual([
            false,
            true,
          ]);
          const rows = await payments(order);
          expect(rows).toHaveLength(1);
          expect(Date.parse(rows[0].received_at)).toBe(
            Date.parse("2031-05-06T07:08:09Z"),
          );
          expect(await money(shop, order)).toMatchObject({
            balance: unit,
            paid: 3 * unit,
          });
        }
      }
      expect(deadlocks()).toBe(deadlocksBefore);
    },
    RACE_TIMEOUT,
  );

  it("and through the API, three callers at once, ten rounds: one row", async () => {
    for (let round = 0; round < 10; round++) {
      const { shop, unit } = shops()[round % 3];
      const order = await makeOrder(shop);
      await addCharge(shop, order, { total: 4 * unit });
      const request = {
        order_id: order,
        amount: 2 * unit,
        method: "card",
        source: "provider",
        provider: "stripe",
        provider_ref: `pi_${randomUUID()}`,
        received_at: RECEIVED,
      };
      const done = await Promise.all(
        [1, 2, 3].map(() => ledger(service, "record_payment", shop, request)),
      );
      const ids = new Set(done.map((d) => taken(d).payment_id));
      expect(ids.size).toBe(1);
      expect(done.filter((d) => d.data?.repeat === true)).toHaveLength(2);
      expect(await payments(order)).toHaveLength(1);
    }
  });

  it("the same provider reference for another kind of row is another row; for another order it is not recorded twice", async () => {
    const { shop, unit } = shops()[0];
    const order = await makeOrder(shop);
    await addCharge(shop, order, { total: 4 * unit });
    const ref = `pi_${randomUUID()}`;
    const paid = taken(
      await ledger(service, "record_payment", shop, {
        order_id: order,
        amount: 2 * unit,
        method: "card",
        source: "provider",
        provider: "stripe",
        provider_ref: ref,
        received_at: RECEIVED,
      }),
    );
    // A refund with the same reference: (provider, provider_ref, kind).
    const refund = taken(
      await ledger(service, "record_refund", shop, {
        order_id: order,
        amount: unit,
        method: "card",
        payment_id: paid.payment_id,
        source: "provider",
        provider: "stripe",
        provider_ref: ref,
        received_at: RECEIVED,
      }),
    );
    expect(refund.payment_id).not.toBe(paid.payment_id);
    // The same payment reported against another order: the first row
    // stands, and nothing is written on the other.
    const other = await makeOrder(shop);
    const elsewhere = await ledger(service, "record_payment", shop, {
      order_id: other,
      amount: 2 * unit,
      method: "card",
      source: "provider",
      provider: "stripe",
      provider_ref: ref,
      received_at: RECEIVED,
    });
    expect(elsewhere.data).toMatchObject({
      ok: true,
      repeat: true,
      payment_id: paid.payment_id,
      order_id: order,
    });
    expect(await payments(other)).toEqual([]);
  });
});

describe("the statement triggers on order_charges", () => {
  /** How often apply_order_credit() ran in the transaction of `statement`. */
  const calls = (statement: string) => {
    const { out, failed } = sql(`
      begin;
      set local track_functions = 'pl';
      ${statement};
      select 'calls ' || coalesce(sum(calls), 0)
      from pg_stat_xact_user_functions
      where schemaname = 'platform_private' and funcname = 'apply_order_credit';
      commit;`);
    if (failed) throw new Error(failed);
    return Number(
      out
        .split("\n")
        .find((l) => l.startsWith("calls "))!
        .slice(6),
    );
  };

  const values = (
    shop: TestTenant,
    rows: { order: string; kind: string; total: number; due: string }[],
  ) =>
    rows
      .map(
        (r) =>
          `('${shop.id}', '${r.order}', '${r.kind}', '${shop.currency}', now(), '${r.due}', ${r.total}, 0, '{}')`,
      )
      .join(", ");
  const insert = (
    shop: TestTenant,
    rows: { order: string; kind: string; total: number; due: string }[],
  ) =>
    `insert into platform.order_charges
       (tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, snapshot)
     values ${values(shop, rows)}`;

  it("one statement inserting several charges on one order applies credit once, and correctly: oldest due first across the new rows", async () => {
    const shop = bangkok;
    const order = await makeOrder(shop);
    const paid = await serverPays(shop, order, 1_000, { source: "provider" });
    const ran = calls(
      insert(shop, [
        { order, kind: "extension", total: 500, due: "2036-03-01T00:00:00Z" },
        { order, kind: "booking", total: 300, due: "2036-01-01T00:00:00Z" },
        { order, kind: "period", total: 400, due: "2036-02-01T00:00:00Z" },
      ]),
    );
    expect(ran).toBe(1);
    const read = await money(shop, order);
    expect(
      read.charges.map((c) => [c.kind, c.allocated, c.from_credit]),
    ).toEqual([
      ["booking", 300, 300],
      ["period", 400, 400],
      ["extension", 300, 300],
    ]);
    expect(read).toMatchObject({ balance: 200, open: 200, credit: 0 });
    // One allocation per charge, each from the one payment: nothing twice.
    const rows = await allocations(order);
    expect(rows.map((r) => [r.payment_id, r.amount, r.reason]).sort()).toEqual(
      [
        [paid.payment_id, 300, "credit"],
        [paid.payment_id, 300, "credit"],
        [paid.payment_id, 400, "credit"],
      ].sort(),
    );
  });

  it("one statement voiding several charges on one order releases and applies once; a change that is not a void or an un-void applies nothing", async () => {
    const shop = bangkok;
    const order = await makeOrder(shop);
    const a = await addCharge(shop, order, {
      total: 300,
      due_at: "2036-01-01T00:00:00Z",
    });
    const b = await addCharge(shop, order, {
      kind: "period",
      total: 400,
      due_at: "2036-02-01T00:00:00Z",
    });
    const c = await addCharge(shop, order, {
      kind: "period",
      total: 600,
      due_at: "2036-03-01T00:00:00Z",
    });
    await serverPays(shop, order, 700);
    // Not a status change: no call, and nothing moves. (A charge's other
    // columns can't change at all since stage 5's charge_fixed guard, so the
    // update names the status and leaves it as it is.)
    expect(
      calls(
        `update platform.order_charges set status = status
         where order_id = '${order}'`,
      ),
    ).toBe(0);
    expect(await allocations(order)).toHaveLength(2);

    const ran = calls(
      `update platform.order_charges set status = 'void' where id in ('${a}', '${b}')`,
    );
    expect(ran).toBe(1);
    const read = await money(shop, order);
    expect(
      Object.fromEntries(read.charges.map((x) => [x.charge_id, x.allocated])),
    ).toEqual({ [a]: 0, [b]: 0, [c]: 600 });
    expect(read).toMatchObject({ balance: -100, credit: 100, open: 0 });
    // Two receipts, two releases, one application: five rows, no more.
    expect(
      (await allocations(order)).map((r) => [r.amount, r.reason]).sort(),
    ).toEqual(
      [
        [300, "receipt"],
        [400, "receipt"],
        [-300, "void"],
        [-400, "void"],
        [600, "credit"],
      ].sort(),
    );
    // Both back in one statement: once again, and each is paid from what
    // is unplaced, oldest due first.
    expect(
      calls(
        `update platform.order_charges set status = 'open' where id in ('${a}', '${b}')`,
      ),
    ).toBe(1);
    const again = await money(shop, order);
    expect(
      Object.fromEntries(again.charges.map((x) => [x.charge_id, x.allocated])),
    ).toEqual({ [a]: 100, [b]: 0, [c]: 600 });
    expect(again).toMatchObject({ balance: 600, open: 600, credit: 0 });
  });

  it("a statement touching charges of two orders applies each order alone, once each: no money moves across", async () => {
    // No function does this (each works on one order); the service role's
    // own SQL can.
    const shop = bangkok;
    const withCredit = await makeOrder(shop);
    const owing = await makeOrder(shop);
    const paid = await serverPays(shop, withCredit, 1_000, {
      source: "provider",
    });
    const due = "2036-01-01T00:00:00Z";
    const ran = calls(
      insert(shop, [
        { order: owing, kind: "booking", total: 900, due },
        { order: withCredit, kind: "booking", total: 250, due },
        { order: owing, kind: "addition", total: 100, due },
      ]),
    );
    expect(ran).toBe(2);
    expect(await money(shop, owing)).toMatchObject({
      balance: 1_000,
      open: 1_000,
      credit: 0,
      paid: 0,
    });
    expect(await allocations(owing)).toEqual([]);
    expect(await money(shop, withCredit)).toMatchObject({
      balance: -750,
      credit: 750,
      open: 0,
    });
    expect(
      (await allocations(withCredit)).map((r) => [r.payment_id, r.amount]),
    ).toEqual([[paid.payment_id, 250]]);

    // A void across both orders: each one's money stays its own.
    await serverPays(shop, owing, 400);
    const voided = calls(
      `update platform.order_charges set status = 'void'
       where order_id in ('${owing}', '${withCredit}') and kind = 'booking'`,
    );
    expect(voided).toBe(2);
    // owing: the 400 left the voided charge and paid the addition (100).
    expect(await money(shop, owing)).toMatchObject({
      balance: -300,
      credit: 300,
      open: 0,
      paid: 400,
    });
    expect(await money(shop, withCredit)).toMatchObject({
      balance: -1_000,
      credit: 1_000,
      paid: 1_000,
    });
    // Not one allocation row names a payment and a charge of two orders.
    const { out } = sql(`
      select count(*)
      from platform.payment_allocations a
      join platform.payments p on p.id = a.payment_id
      join platform.order_charges c on c.id = a.charge_id
      where a.tenant_id = '${shop.id}'
        and (p.order_id <> a.order_id or c.order_id <> a.order_id);`);
    expect(out).toBe("0");
    expect(brokenInvariants(shop)).toEqual([]);
  });

  it("the triggers are for each statement, with transition tables; nothing else applies credit", () => {
    const { out } = sql(`
      select t.tgname || ' ' || t.tgtype || ' ' || coalesce(t.tgoldtable, '-') || ' '
        || coalesce(t.tgnewtable, '-') || ' ' || t.tgfoid::regproc::text
      from pg_trigger t
      where t.tgrelid = 'platform.order_charges'::regclass and t.tgname like '%credit%'
      order by 1;`);
    // tgtype: 4 = after insert, for each statement; 16 = after update.
    expect(out.split("\n")).toEqual([
      "order_charges_credit_after_insert 4 - new_rows platform_private.order_charges_apply_credit",
      "order_charges_credit_after_update 16 old_rows new_rows platform_private.order_charges_apply_credit",
    ]);
  });
});

// Issue 131 (migration 20261229000100): a refund with no payment named,
// split over the payments that hold the credit, still takes only the
// order's row.
describe("a split refund, sent twice with one key, and a new charge on one order at once", () => {
  it(
    "one set of refund rows, both answers naming them (one a repeat), and the same exact end in every order of arrival (six rounds, on a gate)",
    async () => {
      for (let round = 0; round < 6; round++) {
        const { shop, unit } = shops()[round % 3];
        const order = await makeOrder(shop);
        // Credit 2 units, held as 1 on A and 1 on B.
        await addCharge(shop, order, { total: 9 * unit });
        const voided = await addCharge(shop, order, { total: 2 * unit });
        await serverPays(shop, order, 10 * unit, {
          received_at: "2035-02-01T03:00:00Z",
        });
        await serverPays(shop, order, unit, {
          received_at: "2035-02-02T03:00:00Z",
        });
        await setChargeStatus(voided, "void");
        expect((await money(shop, order)).credit, `round ${round}`).toBe(2 * unit);
        const refund = serverCall("record_refund", shop, {
          order_id: order,
          amount: 2 * unit,
          method: "transfer",
          source: "system",
          received_at: RECEIVED,
          idempotency_key: randomUUID(),
        });
        const raced = await atOnce([
          {
            raw: `insert into platform.order_charges
              (tenant_id, order_id, kind, currency, priced_at, total, tax_total, snapshot)
              values ('${shop.id}', '${order}', 'addition', '${shop.currency}', now(),
                ${8 * unit}, 0, '{}');`,
          },
          refund,
          refund,
        ]);
        for (const { failed } of raced)
          expect(failed, `round ${round}`).toBe("");
        allOk(raced.slice(1));
        const [a, b] = raced.slice(1).map((r) => r.answer!);
        expect(a.payment_ids, `round ${round}`).toEqual(b.payment_ids);
        expect([a.repeat === true, b.repeat === true].sort()).toEqual([
          false,
          true,
        ]);
        const rows = (await payments(order)).filter((p) => p.kind === "refund");
        expect(rows.map((r) => r.id).sort()).toEqual([...a.payment_ids!].sort());
        expect(rows.reduce((sum, r) => sum + r.amount, 0)).toBe(2 * unit);
        // 9 + 8 charged, 11 paid, 2 refunded: 8 owed, whichever came first.
        expect(await money(shop, order), `round ${round}`).toMatchObject({
          balance: 8 * unit,
          open: 8 * unit,
          credit: 0,
          paid: 9 * unit,
        });
        expect(brokenInvariants(shop)).toEqual([]);
      }
      expect(deadlocks()).toBe(deadlocksBefore);
    },
    RACE_TIMEOUT,
  );
});
