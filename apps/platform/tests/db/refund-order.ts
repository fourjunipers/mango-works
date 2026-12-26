/**
 * Shared by the tests of platform.refund_order() (20270101003750;
 * one-order-page.md section 16, part R): the call, an order made by hand,
 * and the three checks every refund ends with.
 *
 * All amounts are satang.
 */
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import { type Db, serviceClient, sqlValue, type TestTenant } from "./helpers";
import { type Answer, type Group, ledger, RECEIVED, taken } from "./ledger";
import { moves, sums } from "./sales";

export type RefundRow = {
  payment_id: string;
  refunds_payment_id: string;
  amount: number;
  method: string;
  vat: number;
  /** The paper the row is due: 'CN', 'RF', or in small letters why none. */
  paper_due: string;
  /** Null in a first answer: papers are made when the transaction ends. */
  paper: { id: string; kind: string; code: string } | null;
};

export type RefundAnswer = Answer & {
  lowered?: number;
  credit_refunded?: number;
  charge_id?: string | null;
  refunds?: RefundRow[];
  total?: number;
  paid?: number;
  credit?: number;
  /** credit_changed: what the lowering is. */
  lowers?: number;
};

export type RefundCalled = {
  data: RefundAnswer | null;
  error: { code?: string; message?: string } | null;
};

export async function refundOrder(
  client: Db,
  tenant: TestTenant,
  request: unknown,
): Promise<RefundCalled> {
  const { data, error } = await client.rpc(
    "refund_order" as never,
    { p_tenant_id: tenant.id, p_request: request } as never,
  );
  return { data: data as RefundAnswer | null, error };
}

/**
 * The window's request: cash, a key of its own, and what the order costs and
 * what is paid too much as the window shows them: read now, when the request
 * is made. An old screen is a request made before something else happened.
 */
export const request = (
  orderId: string,
  amount: number,
  lowers: number,
  more: Record<string, unknown> = {},
) => ({
  order_id: orderId,
  amount,
  method: "cash",
  total: totalOf(orderId),
  credit: creditOf(orderId),
  lowers,
  idempotency_key: randomUUID(),
  ...more,
});

/** A call that must have been taken: its answer. */
export function refunded(called: RefundCalled): RefundAnswer {
  if (called.error) throw new Error(called.error.message);
  if (!called.data?.ok)
    throw new Error(`Refused: ${JSON.stringify(called.data)}`);
  return called.data;
}

/** VAT inside a gross amount, half up: the ledger's formula. */
export const vatIn = (gross: number, rateBp: number) =>
  rateBp === 0
    ? 0
    : Math.floor((2 * gross * rateBp + (10000 + rateBp)) / (2 * (10000 + rateBp)));

export type ChargeMade = {
  kind?: string;
  total: number;
  groups?: Group[];
  due_at?: string | null;
  snapshot?: Record<string, unknown>;
};

/**
 * A charge written by hand, with the VAT its rate groups hold (the ledger
 * helper's addCharge() stores none), so the order's VAT can be compared.
 */
export async function charge(
  tenant: TestTenant,
  orderId: string,
  made: ChargeMade,
): Promise<string> {
  const groups = made.groups ?? [];
  const sign = made.total < 0 ? -1 : 1;
  const stored = await serviceClient()
    .from("order_charges")
    .insert({
      tenant_id: tenant.id,
      order_id: orderId,
      kind: made.kind ?? "booking",
      currency: tenant.currency,
      priced_at: "2035-01-01T00:00:00Z",
      due_at: made.due_at ?? null,
      total: made.total,
      tax_total: groups.reduce(
        (sum, [rate, gross]) => sum + sign * vatIn(Math.abs(gross), rate),
        0,
      ),
      deposit: 0,
      rate_groups: groups.map(([rate_bp, gross]) => {
        const vat = sign * vatIn(Math.abs(gross), rate_bp);
        return { rate_bp, gross, net: gross - vat, vat };
      }),
      snapshot: made.snapshot ?? {},
    } as never)
    .select("id");
  if (stored.error) throw new Error(stored.error.message);
  return stored.data[0].id;
}

/** The server's payment in cash at a time the test chooses. */
export async function pays(
  tenant: TestTenant,
  orderId: string,
  amount: number,
  receivedAt: string = RECEIVED,
): Promise<string> {
  return taken(
    await ledger(serviceClient(), "record_payment", tenant, {
      order_id: orderId,
      amount,
      method: "cash",
      source: "system",
      received_at: receivedAt,
    }),
  ).payment_id;
}

export type OpenPart = { charge_id: string; rate_bp: number | null; open: number };

/**
 * What is open on the order, charge by charge and rate by rate: every charge
 * that is owed, with what each of its rate groups still has open. Read from
 * the ledger's own sums, not from the function under test.
 */
export function openParts(orderId: string): OpenPart[] {
  return JSON.parse(
    sqlValue(`
      select coalesce(jsonb_agg(
        jsonb_build_object('charge_id', c.id, 'rate_bp', p.rate_bp, 'open', p.gross - p.placed)
        order by c.id, p.rate_bp nulls last), '[]')
      from platform.order_charges c
      cross join lateral platform_private.charge_parts(c.id) p
      where c.order_id = '${orderId}' and c.status <> 'void' and c.total > 0
        and p.gross - p.placed <> 0;
    `),
  ) as OpenPart[];
}

/** What the order costs: its charges that are not void. */
export const totalOf = (orderId: string) =>
  Number(
    sqlValue(`
      select coalesce(sum(c.total), 0) from platform.order_charges c
      where c.order_id = '${orderId}' and c.status <> 'void';
    `),
  );

/** What is paid too much on the order, as order_money() says it. */
export const creditOf = (orderId: string) =>
  Number(
    sqlValue(`
      select platform_private.order_money_core(o.tenant_id, o.id) ->> 'credit'
      from platform.orders o where o.id = '${orderId}';
    `),
  );

/** The order's VAT: its charges that are not void. */
export const vatOfOrder = (orderId: string) =>
  Number(
    sqlValue(`
      select coalesce(sum(c.tax_total), 0) from platform.order_charges c
      where c.order_id = '${orderId}' and c.status <> 'void';
    `),
  );

/** What Sales says of the order, every day added up. */
export const salesOf = (tenant: TestTenant, orderId: string) =>
  sums(moves(tenant).filter((m) => m.order_id === orderId));

export type Before = {
  open: OpenPart[];
  total: number;
  sales: number;
  vat: number;
  salesVat: number;
};

/** What the three checks compare with: read before the refund. */
export const noted = (tenant: TestTenant, orderId: string): Before => {
  const sales = salesOf(tenant, orderId);
  return {
    open: openParts(orderId),
    total: totalOf(orderId),
    sales: sales.sales,
    vat: vatOfOrder(orderId),
    salesVat: sales.vat,
  };
};

/**
 * THE THREE CHECKS of section 16.6, after a refund of `amount` that lowers
 * the order by `lowered`:
 *  1. what is open is what it was, charge by charge (and rate by rate);
 *  2. the order's total is lower by the lowering;
 *  3. Sales is lower by the amount.
 * And a fourth, where the whole refund lowers the order: the order's VAT
 * went down by the very number the papers' VAT did (Sales reads the refund
 * rows' own VAT, which the credit note prints).
 */
export function threeChecks(
  tenant: TestTenant,
  orderId: string,
  before: Before,
  amount: number,
  lowered: number,
): void {
  expect(openParts(orderId), "what is open is what it was").toEqual(before.open);
  expect(totalOf(orderId), "the total is lower by the lowering").toBe(
    before.total - lowered,
  );
  const sales = salesOf(tenant, orderId);
  expect(sales.sales, "Sales is lower by the amount").toBe(before.sales - amount);
  if (lowered === amount)
    expect(
      before.vat - vatOfOrder(orderId),
      "the order's VAT and the papers' VAT moved by the same number",
    ).toBe(before.salesVat - sales.vat);
}

export type LineRow = {
  kind: string;
  rental_id: string | null;
  product_id: string | null;
  period_start: string | null;
  period_end: string | null;
  amount: number;
  tax_amount: number;
  tax_rate_bp: number | null;
};

/** A charge's lines, in their order. */
export async function linesOf(chargeId: string): Promise<LineRow[]> {
  const { data, error } = await serviceClient()
    .from("order_lines")
    .select(
      "kind, rental_id, product_id, period_start, period_end, amount, tax_amount, tax_rate_bp",
    )
    .eq("charge_id", chargeId)
    .order("position");
  if (error) throw new Error(error.message);
  return data as unknown as LineRow[];
}

export type ChargeRow = {
  id: string;
  kind: string;
  status: string;
  total: number;
  tax_total: number;
  rate_groups: { rate_bp: number; gross: number; net: number; vat: number }[];
  snapshot: {
    non_taxable?: number;
    refund?: {
      key: string;
      payment_ids: string[];
      amount: number;
      lowered: number;
      lines: { charge_id: string; rate_bp: number | null; gross: number; vat: number }[];
      rentals: { charge_id: string; rental_id: string | null; amount: number }[];
    };
  };
};

/** The order's refund lines: its credit charges that a refund stored. */
export async function refundCharges(orderId: string): Promise<ChargeRow[]> {
  const { data, error } = await serviceClient()
    .from("order_charges")
    .select("id, kind, status, total, tax_total, rate_groups, snapshot, created_at")
    .eq("order_id", orderId)
    .eq("kind", "difference")
    .order("created_at")
    .order("id");
  if (error) throw new Error(error.message);
  return (data as unknown as ChargeRow[]).filter((c) => c.snapshot?.refund);
}
