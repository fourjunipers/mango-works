/**
 * What the ledger's functions refuse and flag (20270101003300):
 *   - an archived order takes no refund and no deposit from staff; what the
 *     server reports is recorded, the order unarchived and flagged;
 *   - an idempotency key is a repeat only of the same money (amount, method,
 *     the deposit it is about); a split refund counts with all its rows;
 *   - staff record no money on a hold that has run out; what the server
 *     reports there is recorded and flagged.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createTenant, deleteTenant, serviceClient, sql, type TestTenant } from "./helpers";
import {
  addCharge,
  asStaff,
  brokenInvariants,
  type Called,
  ledger,
  makeOrder,
  money,
  payments,
  RECEIVED,
  serverPays,
  setChargeStatus,
  taken,
} from "./ledger";
import { minutes, order, runOut, statusOf, vehicle } from "./order-status";

const service = serviceClient();
let shop: TestTenant;

beforeAll(async () => {
  shop = await createTenant("ledger-refusals");
});

afterAll(async () => {
  expect(brokenInvariants(shop)).toEqual([]);
  await deleteTenant(shop);
});

type Request = Record<string, unknown>;
type Fn = "record_payment" | "record_refund" | "record_deposit";
const staff = (fn: Fn, request: Request) =>
  asStaff(shop.members.owner.db, fn, shop, { method: "cash", ...request });
const server = (fn: Fn, request: Request) =>
  ledger(service, fn, shop, {
    method: "transfer",
    source: "provider",
    received_at: RECEIVED,
    ...request,
  });

const row = (orderId: string) =>
  JSON.parse(
    sql(`select jsonb_build_object('status', o.status, 'archived', o.archived_at is not null,
      'after_archive', o.payment_after_archive_at is not null, 'after_hold', o.money_after_hold_at is not null,
      'payments', (select count(*) from platform.payments p where p.order_id = o.id))
      from platform.orders o where o.id = '${orderId}';`).out,
  ) as Record<string, unknown>;

const archive = (orderId: string) => {
  const done = sql(
    `update platform.orders set status = 'archived', archived_at = now() where id = '${orderId}';`,
  );
  if (done.failed) throw new Error(done.failed);
};

const reused = (called: Called) => {
  expect(called.data).toBeNull();
  expect(called.error).toMatchObject({ code: "22023", message: "key_reused" });
};

/** Paid 3,000, a deposit of 1,000 held. */
async function settled() {
  const orderId = await makeOrder(shop);
  await addCharge(shop, orderId, { total: 3000 });
  const paid = await serverPays(shop, orderId, 3000);
  const deposit = taken(
    await server("record_deposit", { order_id: orderId, kind: "deposit_in", amount: 1000 }),
  );
  return { orderId, paid: paid.payment_id, deposit: deposit.payment_id };
}

describe("an archived order", () => {
  it("takes no refund and no deposit, in or out or kept, from staff: order_archived, no row", async () => {
    const s = await settled();
    archive(s.orderId);
    const before = row(s.orderId);
    for (const [fn, request] of [
      ["record_refund", { amount: 1000, owed_again: 1000 }],
      ["record_refund", { amount: 1000, payment_id: s.paid }],
      ["record_deposit", { kind: "deposit_in", amount: 500 }],
      ["record_deposit", { kind: "deposit_out", amount: 1000, deposit_source_id: s.deposit }],
      ["record_deposit", { kind: "deposit_capture", amount: 1000, deposit_source_id: s.deposit, method: null }],
    ] as [Fn, Request][]) {
      expect((await staff(fn, { order_id: s.orderId, ...request })).data, JSON.stringify(request)).toEqual({
        ok: false,
        reason: "order_archived",
      });
      expect(row(s.orderId)).toEqual(before);
    }
  });

  it("takes them from the server: recorded, the order booked again and flagged", async () => {
    for (const make of [
      (s: Awaited<ReturnType<typeof settled>>) => ["record_refund", { amount: 1000, payment_id: s.paid }],
      () => ["record_deposit", { kind: "deposit_in", amount: 500 }],
      (s: Awaited<ReturnType<typeof settled>>) => [
        "record_deposit",
        { kind: "deposit_out", amount: 1000, deposit_source_id: s.deposit },
      ],
    ] as ((s: Awaited<ReturnType<typeof settled>>) => [Fn, Request])[]) {
      const s = await settled();
      archive(s.orderId);
      const [fn, request] = make(s);
      taken(await server(fn, { order_id: s.orderId, ...request }));
      expect(row(s.orderId)).toMatchObject({
        status: "booked",
        archived: false,
        after_archive: true,
        payments: 3,
      });
    }
  });

  it("stays archived when the server's own refund or deposit is refused", async () => {
    const s = await settled();
    archive(s.orderId);
    const refund = await server("record_refund", { order_id: s.orderId, amount: 3001, payment_id: s.paid });
    expect(refund.data?.reason).toBe("refund_exceeds_payment");
    const out = await server("record_deposit", {
      order_id: s.orderId,
      kind: "deposit_out",
      amount: 1001,
      deposit_source_id: s.deposit,
    });
    expect(out.data?.reason).toBe("deposit_exceeded");
    expect(row(s.orderId)).toMatchObject({ status: "archived", after_archive: false, payments: 2 });
  });

  it("answers a repeat of what was saved before it was archived", async () => {
    const s = await settled();
    const refund = { order_id: s.orderId, amount: 1000, payment_id: s.paid, idempotency_key: randomUUID() };
    const back = {
      order_id: s.orderId,
      kind: "deposit_out",
      amount: 1000,
      deposit_source_id: s.deposit,
      idempotency_key: randomUUID(),
    };
    const first = taken(await staff("record_refund", refund));
    const given = taken(await staff("record_deposit", back));
    archive(s.orderId);
    expect((await staff("record_refund", refund)).data).toMatchObject({
      ok: true,
      repeat: true,
      payment_id: first.payment_id,
    });
    expect((await staff("record_deposit", back)).data).toMatchObject({
      ok: true,
      repeat: true,
      payment_id: given.payment_id,
    });
    expect(row(s.orderId)).toMatchObject({ status: "archived", payments: 4 });
  });
});

describe("a key used again", () => {
  it("a payment: the same money is a repeat; another amount or method is key_reused, and one row stands", async () => {
    const orderId = await makeOrder(shop);
    await addCharge(shop, orderId, { total: 5000 });
    const request = { order_id: orderId, amount: 500, idempotency_key: randomUUID() };
    const first = taken(await staff("record_payment", request));
    expect((await staff("record_payment", request)).data).toEqual({ ...first, repeat: true });
    reused(await staff("record_payment", { ...request, amount: 700 }));
    reused(await staff("record_payment", { ...request, method: "transfer" }));
    expect((await payments(orderId)).map((p) => p.amount)).toEqual([500]);
  });

  it("a refund of one row: the same", async () => {
    const s = await settled();
    const request = { order_id: s.orderId, amount: 1000, idempotency_key: randomUUID() };
    const first = taken(await staff("record_refund", request));
    expect((await staff("record_refund", request)).data).toMatchObject({ repeat: true, payment_id: first.payment_id });
    reused(await staff("record_refund", { ...request, amount: 900 }));
    reused(await staff("record_refund", { ...request, method: "transfer" }));
    expect(row(s.orderId).payments).toBe(3);
  });

  it("a deposit in, given back and kept: another amount, method or deposit is key_reused", async () => {
    const s = await settled();
    await addCharge(shop, s.orderId, { total: 400 });
    const other = taken(await staff("record_deposit", { order_id: s.orderId, kind: "deposit_in", amount: 1000 }));
    for (const [request, changes] of [
      [{ kind: "deposit_in", amount: 300 }, [{ amount: 301 }, { method: "transfer" }]],
      [
        { kind: "deposit_out", amount: 100, deposit_source_id: s.deposit },
        [{ amount: 101 }, { method: "transfer" }, { deposit_source_id: other.payment_id }],
      ],
      [
        { kind: "deposit_capture", amount: 200, deposit_source_id: s.deposit, method: null },
        [{ amount: 201 }, { deposit_source_id: other.payment_id }],
      ],
    ] as [Request, Request[]][]) {
      const sent = { order_id: s.orderId, idempotency_key: randomUUID(), ...request };
      const first = taken(await staff("record_deposit", sent));
      const after = row(s.orderId);
      expect((await staff("record_deposit", sent)).data).toMatchObject({ repeat: true, payment_id: first.payment_id });
      for (const change of changes) reused(await staff("record_deposit", { ...sent, ...change }));
      expect(row(s.orderId)).toEqual(after);
    }
  });

  it("a refund split over two payments: the same sum is a repeat, the first row's own amount or another sum is not", async () => {
    const orderId = await makeOrder(shop);
    const charge = await addCharge(shop, orderId, { total: 600 });
    await serverPays(shop, orderId, 300);
    await serverPays(shop, orderId, 300);
    await setChargeStatus(charge, "void");
    const request = { order_id: orderId, amount: 500, idempotency_key: randomUUID() };
    const first = taken(await staff("record_refund", request));
    expect(first.payment_ids).toHaveLength(2);
    expect((await staff("record_refund", request)).data).toEqual({ ...first, repeat: true });
    const rows = (await payments(orderId)).filter((p) => p.kind === "refund");
    for (const amount of [...rows.map((p) => p.amount), 400, 600])
      reused(await staff("record_refund", { ...request, amount }));
    expect((await payments(orderId)).filter((p) => p.kind === "refund")).toHaveLength(2);
  });

  it("the server's chargeback and reversal: the same is a repeat, another amount is not; a provider's reference answers as before", async () => {
    const orderId = await makeOrder(shop);
    await addCharge(shop, orderId, { total: 900 });
    const ref = { provider: "stripe", provider_ref: `pi_${randomUUID()}` };
    const paid = taken(await server("record_payment", { order_id: orderId, amount: 900, ...ref }));
    expect((await server("record_payment", { order_id: orderId, amount: 800, ...ref })).data).toMatchObject({
      repeat: true,
      payment_id: paid.payment_id,
    });
    const chargeback = {
      order_id: orderId,
      payment_id: paid.payment_id,
      amount: 500,
      source: "provider",
      received_at: RECEIVED,
      idempotency_key: randomUUID(),
    };
    const back = taken(await ledger(service, "record_chargeback", shop, chargeback));
    expect((await ledger(service, "record_chargeback", shop, chargeback)).data).toMatchObject({ repeat: true });
    reused(await ledger(service, "record_chargeback", shop, { ...chargeback, amount: 400 }));
    const reversal = {
      order_id: orderId,
      reverses_payment_id: back.payment_id,
      source: "provider",
      received_at: RECEIVED,
      idempotency_key: randomUUID(),
    };
    taken(await ledger(service, "record_reversal", shop, reversal));
    expect((await ledger(service, "record_reversal", shop, reversal)).data).toMatchObject({ repeat: true });
  });
});

describe("a hold that has run out", () => {
  async function held(paid = false) {
    const bike = await vehicle(shop);
    const b = await order(shop, [{ product: bike.id, from: minutes(2000), to: minutes(3000) }], {
      action: "hold",
      charge: 3000,
    });
    if (paid) await serverPays(shop, b.orderId, 100);
    return b.orderId;
  }

  it("staff: no payment and no deposit is recorded, hold_expired, nothing written and the hold not settled", async () => {
    const orderId = await held();
    runOut(orderId);
    const before = row(orderId);
    for (const [fn, request] of [
      ["record_payment", { amount: 3000 }],
      ["record_deposit", { kind: "deposit_in", amount: 1000 }],
    ] as [Fn, Request][]) {
      expect((await staff(fn, { order_id: orderId, ...request })).data).toEqual({
        ok: false,
        reason: "hold_expired",
      });
      expect(row(orderId)).toEqual(before);
    }
    expect(statusOf(orderId)).toBe("new");
  });

  it("one second before the end both are accepted, with no flag", async () => {
    const orderId = await held();
    // Enough for the two calls; the clock itself is what is judged.
    sql(`update platform.orders set hold_expires_at = clock_timestamp() + interval '20 seconds' where id = '${orderId}';`);
    expect(taken(await staff("record_payment", { order_id: orderId, amount: 3000 }))).not.toHaveProperty("after_hold");
    taken(await staff("record_deposit", { order_id: orderId, kind: "deposit_in", amount: 1000 }));
    expect(row(orderId)).toMatchObject({ status: "new", after_hold: false, payments: 2 });
    const exact = sql(`
      begin;
      update platform.orders set hold_expires_at = clock_timestamp() + interval '1 second' where id = '${orderId}';
      select set_config('request.jwt.claims', '{"sub":"${shop.members.owner.id}","role":"authenticated"}', true);
      select platform_private.record_deposit('${shop.id}', jsonb_build_object('order_id', '${orderId}',
        'kind', 'deposit_in', 'amount', 5, 'method', 'cash'), true) ->> 'ok';
      select pg_sleep(1);
      select platform_private.record_deposit('${shop.id}', jsonb_build_object('order_id', '${orderId}',
        'kind', 'deposit_in', 'amount', 5, 'method', 'cash'), true) ->> 'reason';
      rollback;`);
    expect(exact.failed).toBe("");
    expect(exact.out.split("\n").filter((l) => l === "true" || l === "hold_expired")).toEqual(["true", "hold_expired"]);
  });

  it("the server's payment and deposit are recorded, answered after_hold and flagged on the order", async () => {
    for (const [fn, request] of [
      ["record_payment", { amount: 3000 }],
      ["record_deposit", { kind: "deposit_in", amount: 1000 }],
      ["record_deposit", { kind: "deposit_hold", amount: 1000 }],
    ] as [Fn, Request][]) {
      const orderId = await held();
      runOut(orderId);
      expect(taken(await server(fn, { order_id: orderId, ...request }))).toMatchObject({ after_hold: true });
      expect(row(orderId)).toMatchObject({ status: "new", after_hold: true, payments: 1 });
      const view = await shop.members.staff.db.rpc("order_view", {
        p_tenant_id: shop.id,
        p_order_id: orderId,
      });
      expect(
        Date.parse((view.data as unknown as { order: { money_after_hold_at: string } }).order.money_after_hold_at),
      ).toBeGreaterThan(0);
    }
  });

  it("the server's payment on an order canceled as expired meanwhile: recorded and flagged; canceled otherwise: no flag", async () => {
    for (const [reason, flagged] of [
      ["expired", true],
      ["The customer called", false],
    ] as const) {
      const orderId = await makeOrder(shop, "canceled");
      sql(`update platform.orders set canceled_at = now(), cancelled_by = 'system', cancel_reason = '${reason}' where id = '${orderId}';`);
      const answer = taken(await server("record_payment", { order_id: orderId, amount: 700 }));
      expect(answer.after_hold ?? false).toBe(flagged);
      expect(row(orderId)).toMatchObject({ status: "canceled", after_hold: flagged, payments: 1 });
      expect((await money(shop, orderId)).credit).toBe(700);
    }
  });

  it("a deposit taken before the end is kept, or given back, after it", async () => {
    const orderId = await held();
    const deposit = taken(await staff("record_deposit", { order_id: orderId, kind: "deposit_in", amount: 1000 }));
    runOut(orderId);
    taken(
      await staff("record_deposit", {
        order_id: orderId,
        kind: "deposit_capture",
        amount: 600,
        deposit_source_id: deposit.payment_id,
        method: null,
      }),
    );
    expect((await payments(orderId)).map((p) => [p.kind, p.amount]).sort()).toEqual([
      ["deposit_capture", 600],
      ["deposit_in", 1000],
      ["payment", 600],
    ]);
    taken(
      await staff("record_deposit", {
        order_id: orderId,
        kind: "deposit_out",
        amount: 400,
        deposit_source_id: deposit.payment_id,
      }),
    );
    expect(row(orderId)).toMatchObject({ after_hold: false, payments: 4 });
  });

  it("a repeat of a payment saved before the end gets its first answer", async () => {
    const orderId = await held();
    const request = { order_id: orderId, amount: 3000, idempotency_key: randomUUID() };
    const first = taken(await staff("record_payment", request));
    runOut(orderId);
    expect((await staff("record_payment", request)).data).toEqual({ ...first, repeat: true });
  });

  it("a draft and a booked order take money as before", async () => {
    for (const action of ["draft", "reserve"] as const) {
      const bike = await vehicle(shop);
      const b = await order(shop, [{ product: bike.id, from: minutes(2000), to: minutes(3000) }], {
        action,
        charge: 3000,
      });
      taken(await staff("record_payment", { order_id: b.orderId, amount: 3000 }));
      expect(row(b.orderId)).toMatchObject({ after_hold: false, payments: 1 });
    }
  });
});
