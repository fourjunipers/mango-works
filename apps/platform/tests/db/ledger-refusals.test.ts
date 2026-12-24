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
      'after_archive', o.payment_after_archive_at is not null, 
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
