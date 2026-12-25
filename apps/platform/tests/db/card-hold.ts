/**
 * Shared by the card hold's tests (migration 20270101003960): an order whose
 * deposit is held on a card at the pretend provider, a member's wish, and
 * what stands in the steps' table.
 */
import { expect } from "vitest";
import { lookAtPage } from "@/lib/payments/look";
import { type Db, sqlValue, type TestTenant } from "./helpers";
import { addCharge, makeOrder } from "./ledger";
import { deposit, opened, refOf, type TestEngine, type World } from "./payment-engine";

export const THAI = { country: "TH", currency: "THB", locale: "th-TH", timezone: "Asia/Bangkok" };
/** NX500: the deposit asked, and what is open at the return (late day 2,100, scratch 800). */
export const HELD = 500_000;
export const OPEN = 290_000;

export type Held = { orderId: string; pageId: string; ref: string };

/** `open` on the order, and its deposit held on the customer's card. */
export async function heldOrder(engine: TestEngine, world: World, shop: TestTenant, open = OPEN): Promise<Held> {
  const orderId = await makeOrder(shop);
  await addCharge(shop, orderId, { total: open, deposit: HELD });
  const { pageId, amount } = await opened(engine, deposit(shop, orderId));
  expect(amount).toBe(HELD);
  const ref = refOf(pageId);
  world.customer.pays(ref, { method: "card" });
  expect(await lookAtPage(engine, pageId)).toMatchObject({ ok: true, state: "held" });
  return { orderId, pageId, ref };
}

export type AskedStep = Record<string, unknown> & { ok: boolean; reason?: string; step_id?: string };

export const keep = ({ orderId, pageId }: Held, amount = OPEN, shown = { held: HELD, open: OPEN }) => ({
  what: "keep",
  order_id: orderId,
  page_id: pageId,
  amount,
  shown,
});
export const letGo = ({ orderId, pageId }: Held) => ({ what: "let_go", order_id: orderId, page_id: pageId });

export async function askStep(db: Db, shop: TestTenant, request: unknown): Promise<AskedStep> {
  const { data, error } = await db.rpc("ask_hold_step" as never, { p_tenant_id: shop.id, p_request: request } as never);
  if (error) throw new Error(`${error.code} ${error.message}`);
  return data as unknown as AskedStep;
}

/** [what, amount, outcome] of each step, the oldest first. */
export const stepsOf = (orderId: string) =>
  JSON.parse(
    sqlValue(`select coalesce(jsonb_agg(jsonb_build_array(s.what, s.amount, s.outcome) order by s.asked_at), '[]')
      from platform_private.hold_steps s where s.order_id = '${orderId}';`),
  ) as [string, number, string | null][];

/** Asked for, and sent last, `minutes` ago. */
export const askedAgo = (stepId: string, minutes: number) =>
  sqlValue(`update platform_private.hold_steps set asked_at = now() - interval '${minutes} minutes',
    sent_at = case when sent_at is null then null else now() - interval '${minutes} minutes' end where id = '${stepId}';`);
export const DAY = 24 * 60 + 60;

export const mayRefund = (shop: TestTenant, may: boolean) =>
  sqlValue(`update platform.tenants set staff_can_refund = ${may} where id = '${shop.id}';`);
