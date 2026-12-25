/**
 * Shared by the tests of platform.take_order_money() (20270101003690): the
 * call itself, and what an order's ledger holds afterwards.
 */
import { randomUUID } from "node:crypto";
import type { Db, TestTenant } from "./helpers";
import { type Answer, payments } from "./ledger";

/** A core's own answer, as take_order_money() hands it on. */
export type PartAnswer = Answer & { payment_id: string };

export type MoneyAnswer = {
  ok: boolean;
  reason?: string;
  /** A refusal: the part it is about. */
  part?: "rental" | "deposit";
  /** key_reused: this very part is stored already, the other one is not. */
  stored?: boolean;
  open?: number;
  order_id?: string;
  balance?: number;
  repeat?: boolean;
  rental?: PartAnswer;
  deposit?: PartAnswer;
};

export type MoneyCalled = {
  data: MoneyAnswer | null;
  error: { code?: string; message?: string } | null;
};

export type Part = { amount?: unknown; idempotency_key?: unknown };

/** One part with a key of its own, as a window makes it. */
export const part = (amount: number, key: string = randomUUID()) => ({
  amount,
  idempotency_key: key,
});

export async function take(
  client: Db,
  tenant: TestTenant,
  request: unknown,
): Promise<MoneyCalled> {
  const { data, error } = await client.rpc(
    "take_order_money" as never,
    { p_tenant_id: tenant.id, p_request: request } as never,
  );
  return { data: data as MoneyAnswer | null, error };
}

/** A call that must have been taken: its answer. */
export function tookIt(called: MoneyCalled): MoneyAnswer {
  if (called.error) throw new Error(called.error.message);
  if (!called.data?.ok)
    throw new Error(`Refused: ${JSON.stringify(called.data)}`);
  return called.data;
}

/** The order's ledger rows, "kind method amount" each, sorted. */
export const rowsOf = async (orderId: string) =>
  (await payments(orderId))
    .map((p) => `${p.kind} ${p.method ?? "-"} ${p.amount}`)
    .sort();
