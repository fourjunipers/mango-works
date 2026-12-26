/**
 * What the refund window says is left of a payment (refundablePayments(),
 * lib/refund-way.ts, on the rows readOrderLedger() reads) is what the
 * database counts (platform_private.payment_money(): amount less out_amount),
 * after a refund, money kept, a chargeback, and each of them reversed. MONEY.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { readOrderLedger } from "@/lib/order-data";
import { refundablePayments } from "@/lib/refund-way";
import { createTenant, deleteTenant, serviceClient, sqlValue, type TestTenant } from "./helpers";
import { asStaff, ledger, makeOrder, RECEIVED, serverPays, taken } from "./ledger";
import { BANGKOK } from "./papers";
import { charge } from "./refund-order";

// The read runs as the signed-in user: here the shop's owner.
const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => state.client,
}));

const thb = (baht: number) => baht * 100;
let shop: TestTenant;
beforeAll(async () => {
  shop = await createTenant("refund-left", BANGKOK);
  state.client = shop.members.owner.db;
}, 120_000);
afterAll(async () => {
  await deleteTenant(shop);
}, 120_000);

it("the window's sum is the database's, at every step", async () => {
  const order = await makeOrder(shop);
  await charge(shop, order, { total: thb(750), groups: [[700, thb(750)]] });
  const owner = shop.members.owner.db;
  const card = taken(
    await asStaff(owner, "record_payment", shop, { order_id: order, amount: thb(750), method: "terminal" }),
  ).payment_id;
  const online = (
    await serverPays(shop, order, thb(300), {
      method: "card",
      source: "provider",
      provider: "stripe",
      provider_ref: `pi_${randomUUID()}`,
    })
  ).payment_id;

  const same = async (cardLeft: number, onlineLeft: number) => {
    const shown = Object.fromEntries(
      refundablePayments(await readOrderLedger(shop.id, order)).map((p) => [p.id, p.left]),
    );
    const counted = JSON.parse(
      sqlValue(`select jsonb_object_agg(payment_id, amount - out_amount)
        from platform_private.payment_money('${shop.id}', '${order}') where kind = 'payment';`),
    );
    expect(shown).toEqual(counted);
    expect(shown).toEqual({ [card]: thb(cardLeft), [online]: thb(onlineLeft) });
  };
  await same(750, 300);
  await asStaff(owner, "record_refund", shop, { order_id: order, amount: thb(100), method: "cash", payment_id: online }).then(taken);
  await same(750, 200);
  // The rest paid too much is kept.
  const kept = await owner.rpc("write_off_credit", {
    p_tenant_id: shop.id,
    p_order_id: order,
  } as never);
  expect(kept.data).toMatchObject({ ok: true });
  await same(750, 0);
});

it("a chargeback takes its payment away, and its reversal gives it back", async () => {
  const order = await makeOrder(shop);
  await charge(shop, order, { total: thb(750), groups: [[700, thb(750)]] });
  const paid = (
    await serverPays(shop, order, thb(750), {
      method: "card",
      source: "provider",
      provider: "stripe",
      provider_ref: `pi_${randomUUID()}`,
    })
  ).payment_id;
  const left = async () => {
    const [shown] = refundablePayments(await readOrderLedger(shop.id, order));
    expect(shown.left).toBe(
      Number(
        sqlValue(`select amount - out_amount from platform_private.payment_money('${shop.id}', '${order}')
          where payment_id = '${paid}';`),
      ),
    );
    return shown.left;
  };
  const server = (fn: "record_chargeback" | "record_reversal", of: string) =>
    ledger(serviceClient(), fn, shop, {
      order_id: order,
      [fn === "record_reversal" ? "reverses_payment_id" : "payment_id"]: of,
      source: "provider",
      provider: "stripe",
      provider_ref: `x_${randomUUID()}`,
      received_at: RECEIVED,
    }).then(taken);
  expect(await left()).toBe(thb(750));
  const back = await server("record_chargeback", paid);
  expect(await left()).toBe(0);
  await server("record_reversal", back.payment_id);
  expect(await left()).toBe(thb(750));
});
