/**
 * Shared by the tests of platform.take_order_money() (20270101003690): the
 * call itself, and what an order's ledger holds afterwards.
 */
import { randomUUID } from "node:crypto";
import { type Db, sql, type TestTenant } from "./helpers";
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
  /** figures_changed: the two numbers as they are now. */
  rental_open?: number;
  deposit_due?: number;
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

/** What a payment window shows, and sends along as `shown`. */
export type Shown = { rental_open: number; deposit_due: number };

/** The two numbers as they are now: what a window opened at this moment shows. */
export function figuresOf(orderId: string): Shown {
  const { out, failed } = sql(`
    select 'figures ' || jsonb_build_object(
      'rental_open', greatest(coalesce((m ->> 'balance')::bigint, 0), 0),
      'deposit_due', coalesce((m ->> 'deposit_due')::bigint, 0))::text
    from (select platform_private.order_money_core(o.tenant_id, o.id) m
      from platform.orders o where o.id = '${orderId}') x;`);
  if (failed) throw new Error(failed);
  const line = out.split("\n").find((l) => l.startsWith("figures "));
  return line
    ? (JSON.parse(line.slice("figures ".length)) as Shown)
    : { rental_open: 0, deposit_due: 0 };
}

/**
 * The call. A request that does not name `shown` gets the numbers of this
 * moment, as from a window just opened; `shown: undefined` sends none.
 */
export async function take(
  client: Db,
  tenant: TestTenant,
  request: unknown,
): Promise<MoneyCalled> {
  const asked = request as { order_id?: string } | null;
  const body =
    typeof asked?.order_id === "string" && !("shown" in asked)
      ? { ...asked, shown: figuresOf(asked.order_id) }
      : request;
  const { data, error } = await client.rpc(
    "take_order_money" as never,
    { p_tenant_id: tenant.id, p_request: body } as never,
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
