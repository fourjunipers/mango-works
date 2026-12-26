/** Shared by the tests of platform.undo_payment() (20270101004090). */
import { randomUUID } from "node:crypto";
import { type Db, sqlValue, type TestTenant } from "./helpers";
import type { Answer, Called } from "./ledger";

export async function undo(
  client: Db,
  tenant: TestTenant,
  paymentId: string,
  key: string | null = randomUUID(),
): Promise<Called> {
  const { data, error } = await client.rpc(
    "undo_payment" as never,
    {
      p_tenant_id: tenant.id,
      p_request: { payment_id: paymentId, ...(key ? { idempotency_key: key } : {}) },
    } as never,
  );
  return { data: data as Answer | null, error };
}

export type Undoable = {
  ok: boolean;
  reason?: string;
  payments?: {
    payment_id: string;
    kind: string;
    method: string;
    amount: number;
    received_at: string;
    has_paper: boolean;
  }[];
};

export async function undoable(client: Db, tenant: TestTenant, orderId: string) {
  const { data, error } = await client.rpc(
    "undoable_payments" as never,
    { p_tenant_id: tenant.id, p_order_id: orderId } as never,
  );
  if (error) throw new Error(error.message);
  return data as unknown as Undoable;
}

/** What each charge of the order holds, by the ledger's own rows; those at 0 left out. */
export const held = (orderId: string) =>
  JSON.parse(
    sqlValue(`
      select coalesce(jsonb_object_agg(x.charge_id, x.amount), '{}') from (
        select charge_id, sum(amount) as amount from platform.payment_allocations
        where order_id = '${orderId}' group by charge_id having sum(amount) <> 0) x;`),
  ) as Record<string, number>;
