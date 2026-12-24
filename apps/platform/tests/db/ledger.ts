/**
 * Shared by the payments-ledger tests (Phase 3, stage 3): an order and its
 * charges written by hand with the service role, the ledger calls, what an
 * order's money comes to, and the invariants of docs/phase-3-plan.md §6.4
 * "Credit, applied automatically".
 */
import { randomUUID } from "node:crypto";
import { type Db, serviceClient, sql, type TestTenant } from "./helpers";

export type Answer = Record<string, unknown> & {
  ok: boolean;
  reason?: string;
  payment_id?: string;
  /** A refund: every row it wrote, the first being payment_id (issue 131). */
  payment_ids?: string[];
  /** credit_changed: what the refund would take off paid charges (issue 130). */
  owed?: number;
  capture_id?: string;
  amount?: number;
  placed?: number;
  balance?: number;
  open?: number;
  left?: number;
  repeat?: boolean;
};

export type Called = {
  data: Answer | null;
  error: { code?: string; message?: string } | null;
};

const CODE_LETTERS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

/** An order with nothing on it, written by hand. */
export async function makeOrder(
  tenant: TestTenant,
  status = "booked",
): Promise<string> {
  const made = await serviceClient()
    .from("orders")
    .insert({
      tenant_id: tenant.id,
      code: Array.from(
        { length: 6 },
        () => CODE_LETTERS[Math.floor(Math.random() * CODE_LETTERS.length)],
      ).join(""),
      number: 1_000_000_000 + Math.floor(Math.random() * 1_000_000_000),
      status,
      channel: "walk_in",
      mode: "staff",
      currency: tenant.currency,
      ...(status === "archived"
        ? { archived_at: new Date().toISOString() }
        : {}),
    })
    .select("id");
  if (made.error) throw new Error(made.error.message);
  return made.data[0].id;
}

/** A rate group of a charge: [rate in basis points, gross]. */
export type Group = [rateBp: number, gross: number];

export type ChargeInput = {
  kind?: string;
  total: number;
  /** Its taxed parts; the rest of the total is not taxable. */
  groups?: Group[];
  due_at?: string | null;
  deposit?: number;
  /** What the charge's snapshot holds, for example `difference_of`. */
  snapshot?: Record<string, unknown>;
};

const chargeRow = (
  tenant: TestTenant,
  orderId: string,
  charge: ChargeInput,
) => ({
  tenant_id: tenant.id,
  order_id: orderId,
  kind: charge.kind ?? "booking",
  currency: tenant.currency,
  priced_at: "2035-01-01T00:00:00Z",
  due_at: charge.due_at ?? null,
  total: charge.total,
  tax_total: 0,
  deposit: charge.deposit ?? 0,
  rate_groups: (charge.groups ?? []).map(([rate_bp, gross]) => ({
    rate_bp,
    gross: String(gross),
  })),
  snapshot: charge.snapshot ?? {},
});

/**
 * A charge on the order, written by the service role: one statement, so the
 * credit trigger runs as it does for any writer.
 */
export async function addCharge(
  tenant: TestTenant,
  orderId: string,
  charge: ChargeInput,
): Promise<string> {
  const made = await serviceClient()
    .from("order_charges")
    .insert(chargeRow(tenant, orderId, charge) as never)
    .select("id");
  if (made.error) throw new Error(made.error.message);
  return made.data[0].id;
}

export async function setChargeStatus(
  chargeId: string,
  status: "open" | "void",
): Promise<void> {
  const { error } = await serviceClient()
    .from("order_charges")
    .update({ status })
    .eq("id", chargeId);
  if (error) throw new Error(error.message);
}

type LedgerFunction =
  | "record_payment"
  | "record_refund"
  | "record_deposit"
  | "record_chargeback"
  | "record_reversal";

const PARAMETER: Record<LedgerFunction, string> = {
  record_payment: "p_payment",
  record_refund: "p_refund",
  record_deposit: "p_deposit",
  record_chargeback: "p_chargeback",
  record_reversal: "p_reversal",
};

/** A ledger function, called as `client`. */
export async function ledger(
  client: Db,
  fn: LedgerFunction,
  tenant: TestTenant,
  request: Record<string, unknown>,
): Promise<Called> {
  const { data, error } = await client.rpc(
    fn as never,
    { p_tenant_id: tenant.id, [PARAMETER[fn]]: request } as never,
  );
  return { data: data as Answer | null, error };
}

/**
 * A staff call: a signed-in member's payment, refund or deposit must carry
 * an idempotency key, so one is added unless the test sends its own.
 */
export function asStaff(
  client: Db,
  fn: LedgerFunction,
  tenant: TestTenant,
  request: Record<string, unknown>,
): Promise<Called> {
  return ledger(client, fn, tenant, {
    idempotency_key: randomUUID(),
    ...request,
  });
}

export const RECEIVED = "2035-02-01T03:00:00Z";

/** A call that must have been taken: its answer. */
export function taken(called: Called): Answer & { payment_id: string } {
  if (called.error) throw new Error(called.error.message);
  if (!called.data?.ok)
    throw new Error(`Refused: ${JSON.stringify(called.data)}`);
  return called.data as Answer & { payment_id: string };
}

/** The server's payment: always recorded. */
export async function serverPays(
  tenant: TestTenant,
  orderId: string,
  amount: number,
  more: Record<string, unknown> = {},
) {
  return taken(
    await ledger(serviceClient(), "record_payment", tenant, {
      order_id: orderId,
      amount,
      method: "transfer",
      source: "system",
      received_at: RECEIVED,
      ...more,
    }),
  );
}

export type Money = {
  ok: true;
  balance: number;
  open: number;
  credit: number;
  paid: number;
  deposit_required: number;
  deposit_held: number;
  holds_open: number;
  open_chargeback: boolean;
  /** The order's derived state (order_state(), stage 4). */
  state?: string;
  charges: {
    charge_id: string;
    kind: string;
    status: string;
    total: number;
    allocated: number;
    open: number;
    settled: boolean;
    from_credit: number;
  }[];
};

export async function money(
  tenant: TestTenant,
  orderId: string,
  client: Db = serviceClient(),
): Promise<Money> {
  const { data, error } = await client.rpc("order_money", {
    p_tenant_id: tenant.id,
    p_order_id: orderId,
  });
  if (error) throw new Error(error.message);
  return data as unknown as Money;
}

export type AllocationRow = {
  payment_id: string;
  charge_id: string;
  amount: number;
  reason: string;
  rate_groups: { rate_bp: number | null; gross: string }[];
};

export async function allocations(orderId: string): Promise<AllocationRow[]> {
  const { data, error } = await serviceClient()
    .from("payment_allocations")
    .select("payment_id, charge_id, amount, reason, rate_groups, created_at")
    .eq("order_id", orderId)
    .order("created_at")
    .order("amount");
  if (error) throw new Error(error.message);
  return data as unknown as AllocationRow[];
}

export type PaymentRow = {
  id: string;
  kind: string;
  method: string | null;
  amount: number;
  source: string;
  recorded_by: string | null;
  received_at: string;
  refunds_payment_id: string | null;
  reverses_payment_id: string | null;
  deposit_source_id: string | null;
  capture_id: string | null;
  rate_groups:
    | { rate_bp: number | null; gross: string; net: string; vat: string }[]
    | null;
  /** A refund whose VAT follows its payment's invoice (papers 1.R). */
  vat_from_invoice?: boolean;
};

export async function payments(orderId: string): Promise<PaymentRow[]> {
  const { data, error } = await serviceClient()
    .from("payments")
    .select("*")
    .eq("order_id", orderId)
    .order("created_at")
    .order("id");
  if (error) throw new Error(error.message);
  return data as unknown as PaymentRow[];
}

/**
 * The invariants of §6.4 "Credit", over every order of the shop. Answers
 * what is broken, one line each: nothing, when all hold.
 */
export function brokenInvariants(tenant: TestTenant): string[] {
  const t = `'${tenant.id}'`;
  const { out, failed } = sql(`
    with ch as (
      select c.id, c.order_id, c.status, c.total,
        coalesce((
          select sum(a.amount) from platform.payment_allocations a where a.charge_id = c.id
        ), 0) as allocated
      from platform.order_charges c
      where c.tenant_id = ${t}
    ),
    o as (
      select x.id,
        coalesce((
          select sum(m.open) from platform_private.order_charge_money(${t}, x.id) m
          where m.status <> 'void' and m.total > 0 and m.open > 0), 0) as open,
        coalesce((
          select sum(-m.open) from platform_private.order_charge_money(${t}, x.id) m
          where m.status <> 'void' and m.total < 0 and m.open < 0), 0)
        + coalesce((
          select sum(m.free) from platform_private.payment_money(${t}, x.id) m
          where m.free > 0), 0) as credit,
        platform_private.order_balance(${t}, x.id) as balance
      from platform.orders x
      where x.tenant_id = ${t}
    )
    select 'a charge holds more than its total: ' || id from ch
    where status <> 'void'
      and ((total >= 0 and (allocated < 0 or allocated > total))
        or (total < 0 and (allocated > 0 or allocated < total)))
    union all
    select 'a void charge holds money: ' || id from ch
    where status = 'void' and allocated <> 0
    union all
    select 'a payment has more placed than it has left: ' || m.payment_id
    from platform.orders x, platform_private.payment_money(${t}, x.id) m
    where x.tenant_id = ${t} and m.free < 0
    union all
    select 'a credit_applied row does not add up to 0: ' || p.id
    from platform.payments p
    where p.tenant_id = ${t} and p.kind = 'credit_applied'
      and (select coalesce(sum(a.amount), 0) from platform.payment_allocations a
        where a.payment_id = p.id) <> 0
    union all
    select 'credit beside an open charge: ' || id || ' open ' || open || ' credit ' || credit
    from o where open > 0 and credit > 0
    union all
    select 'the balance is not open less credit: ' || id from o
    where balance <> open - credit
    union all
    select 'a rate group holds more than its gross: ' || c.id
    from ch c, platform_private.charge_parts(c.id) p
    where c.status <> 'void'
      and ((p.gross >= 0 and (p.placed < 0 or p.placed > p.gross))
        or (p.gross < 0 and (p.placed > 0 or p.placed < p.gross)))
    union all
    select 'an allocation''s rate groups do not add up to it: ' || a.id
    from platform.payment_allocations a
    where a.tenant_id = ${t}
      and (select coalesce(sum((e.value ->> 'gross')::bigint), 0)
        from jsonb_array_elements(a.rate_groups) e(value)) <> a.amount
    union all
    select 'a row''s rate groups do not add up to it: ' || p.id
    from platform.payments p
    where p.tenant_id = ${t} and p.rate_groups is not null
      and (select coalesce(sum((e.value ->> 'gross')::bigint), 0)
        from jsonb_array_elements(p.rate_groups) e(value)) <> p.amount
    union all
    select 'a row''s VAT and net do not add up to its gross: ' || p.id
    from platform.payments p, jsonb_array_elements(p.rate_groups) e(value)
    where p.tenant_id = ${t} and p.rate_groups is not null
      and (e.value ->> 'net')::bigint + (e.value ->> 'vat')::bigint
        <> (e.value ->> 'gross')::bigint;
  `);
  if (failed) throw new Error(failed);
  return out === "" ? [] : out.split("\n");
}

/** The database's count of deadlocks, flushed. */
export const deadlocks = () =>
  Number(
    sql(
      `select pg_stat_force_next_flush(); select deadlocks from pg_stat_database where datname = current_database();`,
    )
      .out.split("\n")
      .pop(),
  );

/** A tax profile, made the shop's default: the rate of money on no charge. */
export async function defaultTaxRate(
  tenant: TestTenant,
  rateBp: number,
): Promise<void> {
  const service = serviceClient();
  const profile = await service
    .from("tax_profiles")
    .insert({ tenant_id: tenant.id, name: `VAT ${rateBp}`, rate_bp: rateBp })
    .select("id");
  if (profile.error) throw new Error(profile.error.message);
  const settings = await service.from("pricing_settings").upsert({
    tenant_id: tenant.id,
    currency: tenant.currency,
    default_tax_profile_id: profile.data[0].id,
  });
  if (settings.error) throw new Error(settings.error.message);
}
