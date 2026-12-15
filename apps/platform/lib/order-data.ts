import "server-only";
import { createClient } from "@mango/db/platform-server";
import type { StoredCharge, StoredLine } from "@mango/booking/order-edits";
import type { OtherOrderView, RentalStage } from "./order-view";
import type { OrderViewRead } from "./order-view-read";
import type { OverlapCandidate } from "./order-refusals";
import type { LedgerRow } from "./order-page";

/**
 * The order page's reads (Phase 3 stage 9), as the signed-in member: stage
 * 7's order_view, order_history and product_orders, and for an edit the
 * charges it re-prices with their lines and money. Nothing here writes.
 * A read the database refuses (a mechanic or driver, another shop's order)
 * is answered with its reason, never thrown, so the page can say why.
 */

export type ReadRefused = { ok: false; reason: string };

/** The signed-in member's client; the screens pass none (their own request's). */
type Client = Awaited<ReturnType<typeof createClient>>;
const clientOf = async (db?: Client) => db ?? (await createClient());

export async function readOrderView(
  tenantId: string,
  orderId: string,
  db?: Client,
): Promise<OrderViewRead | ReadRefused> {
  const supabase = await clientOf(db);
  const { data, error } = await supabase.rpc("order_view", {
    p_tenant_id: tenantId,
    p_order_id: orderId,
  });
  if (error) {
    // A malformed id is no order of this shop.
    if (error.code === "22P02") return { ok: false, reason: "not_found" };
    throw error;
  }
  return data as unknown as OrderViewRead | ReadRefused;
}

/** One History entry (order_history): words are the page's. */
export type HistoryEvent = {
  at: string;
  event: string;
  by: string | null;
  detail: Record<string, unknown>;
};

export async function readOrderHistory(
  tenantId: string,
  orderId: string,
): Promise<HistoryEvent[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("order_history", {
    p_tenant_id: tenantId,
    p_order_id: orderId,
  });
  if (error) throw error;
  const answer = data as unknown as
    | { ok: true; events: HistoryEvent[] }
    | ReadRefused;
  return answer.ok ? answer.events : [];
}

type ProductOrderRow = OverlapCandidate & {
  customer_name: string | null;
  stage: RentalStage;
};

/** A product's live orders over the dates (the hover card; the overlap's words). */
export async function readProductOrders(
  tenantId: string,
  productId: string,
  from: string,
  to: string,
  excludeOrderId?: string | null,
): Promise<ProductOrderRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("product_orders", {
    p_tenant_id: tenantId,
    p_product_id: productId,
    p_from: from,
    p_to: to,
    ...(excludeOrderId ? { p_exclude_order_id: excludeOrderId } : {}),
  });
  if (error) throw error;
  const answer = data as unknown as
    | { ok: true; orders: ProductOrderRow[] }
    | ReadRefused;
  return answer.ok ? answer.orders : [];
}

/** The hover card's rows. */
export function otherOrdersOf(rows: readonly ProductOrderRow[]): OtherOrderView[] {
  return rows.map((r) => ({
    orderId: r.order_id,
    number: r.number,
    customerName: r.customer_name,
    plate: r.units[0]?.plate ?? null,
    pickupAt: r.pickup_at,
    returnAt: r.return_at,
    stage: r.stage,
  }));
}

/**
 * The order's charges that are not void, each with its lines and what is
 * allocated to it (order_money()), in editCharges()' shape: what an edit
 * re-prices is chosen from these, by the server, never sent by the browser.
 */
export async function readStoredCharges(
  tenantId: string,
  orderId: string,
  db?: Client,
): Promise<
  (StoredCharge & {
    kind: string;
    deposit: number;
    due_at: string | null;
    created_at: string;
    snapshot: unknown;
  })[]
> {
  const supabase = await clientOf(db);
  const [charges, lines, money] = await Promise.all([
    supabase
      .from("order_charges")
      .select(
        "id, kind, status, total, tax_total, deposit, rate_groups, due_at, created_at, snapshot",
      )
      .eq("tenant_id", tenantId)
      .eq("order_id", orderId)
      .eq("status", "open")
      .order("created_at"),
    supabase
      .from("order_lines")
      .select(
        "charge_id, rental_id, kind, product_id, product_type, period_start, period_end, quantity, amount, tax_rate_bp, tax_profile_id, tax_profile_name, tax_inclusive, tax_amount",
      )
      .eq("tenant_id", tenantId)
      .eq("order_id", orderId)
      .order("position"),
    supabase.rpc("order_money", { p_tenant_id: tenantId, p_order_id: orderId }),
  ]);
  if (charges.error) throw charges.error;
  if (lines.error) throw lines.error;
  if (money.error) throw money.error;
  const allocated = new Map(
    (
      (money.data as unknown as { charges?: { charge_id: string; allocated: number }[] })
        .charges ?? []
    ).map((c) => [c.charge_id, c.allocated]),
  );
  return charges.data.map((c) => ({
    id: c.id,
    kind: c.kind,
    due_at: c.due_at,
    created_at: c.created_at,
    snapshot: c.snapshot,
    deposit: Number(c.deposit),
    total: c.total,
    tax_total: c.tax_total,
    rate_groups: (c.rate_groups ?? []) as StoredCharge["rate_groups"],
    allocated: allocated.get(c.id) ?? 0,
    lines: lines.data
      .filter((l) => l.charge_id === c.id)
      .map((l) => {
        const { charge_id, ...line } = l;
        void charge_id;
        return line as StoredLine;
      }),
  }));
}

/**
 * The order's payments and deposit rows the order page needs: payments for
 * its list, deposits in and what was given back or kept, for what is left of
 * each deposit (depositSourcesOf()).
 */
export async function readOrderLedger(
  tenantId: string,
  orderId: string,
): Promise<LedgerRow[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("payments")
    .select("id, kind, amount, deposit_source_id, received_at")
    .eq("tenant_id", tenantId)
    .eq("order_id", orderId)
    .in("kind", ["payment", "deposit_in", "deposit_out", "deposit_capture"]);
  if (error) throw error;
  return data as LedgerRow[];
}

/** The shop's order settings a screen needs before any order exists. */
export async function readShopOrderSettings(tenantId: string): Promise<{
  timeStepMinutes: number;
  holdMinutes: number;
  /** tenants.staff_can_change_price: New order's price fields (mayChangePrice()). */
  staffCanChangePrice: boolean;
}> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("tenants")
    .select("time_step_minutes, hold_minutes, staff_can_change_price")
    .eq("id", tenantId);
  if (error) throw error;
  const row = data[0];
  return {
    timeStepMinutes: row?.time_step_minutes ?? 15,
    holdMinutes: row?.hold_minutes ?? 60,
    staffCanChangePrice: row?.staff_can_change_price ?? true,
  };
}
