import "server-only";
import { createClient } from "@mango/db/platform-server";
import type { StoredCharge } from "@mango/booking/order-edits";
import type { OtherOrderView, RentalStage } from "./order-view";
import type { OrderViewRead } from "./order-view-read";
import type { OverlapCandidate } from "./order-refusals";
import type { PriceLine } from "./line-price-change";
import type { LedgerRow } from "./order-page";
import { keysetPages } from "@mango/db/paged";
import { compareKey } from "./row-order";
import type { Renewal } from "./renewals";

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

/**
 * Why a canceled order was canceled, in the shop's own words. Read from the
 * order's row, under its row policy: no function hands it out. A database
 * from before the column (42703) has none.
 */
export async function readCancelNote(
  tenantId: string,
  orderId: string,
  db?: Client,
): Promise<string | null> {
  const supabase = await clientOf(db);
  const { data, error } = await supabase
    .from("orders")
    .select("cancel_note")
    .eq("tenant_id", tenantId)
    .eq("id", orderId);
  if (error?.code === "42703") return null;
  if (error) throw error;
  return data[0]?.cancel_note ?? null;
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
 *
 * Charges and lines are read by key, to the end (issue 229): an edit prices
 * from them, so a read that stopped early throws rather than leaving a
 * charge or a line out. Sorted afterwards as the database sorted them:
 * charges by created_at, lines by position, each then by id.
 */
export async function readStoredCharges(
  tenantId: string,
  orderId: string,
  db?: Client,
): Promise<
  (Omit<StoredCharge, "lines"> & {
    lines: PriceLine[];
    kind: string;
    /** The call that wrote it (order_charges.batch). */
    batch: number;
    deposit: number;
    due_at: string | null;
    created_at: string;
    snapshot: unknown;
  })[]
> {
  const supabase = await clientOf(db);
  const [charges, lines, money] = await Promise.all([
    keysetPages((after, size) => {
      const page = supabase
        .from("order_charges")
        .select(
          "id, kind, status, total, tax_total, deposit, rate_groups, due_at, created_at, batch, snapshot",
          { count: "exact" },
        )
        .eq("tenant_id", tenantId)
        .eq("order_id", orderId)
        .eq("status", "open")
        .order("id")
        .limit(size);
      return after === null ? page : page.gt("id", after);
    }).then((rows) =>
      rows.sort((a, b) => compareKey(a.created_at, b.created_at) || compareKey(a.id, b.id)),
    ),
    keysetPages((after, size) => {
      const page = supabase
        .from("order_lines")
        .select(
          "id, position, charge_id, rental_id, kind, product_id, product_type, period_start, period_end, quantity, included_quantity, charged_quantity, list_price, season_total, discount_total, amount, tax_rate_bp, tax_profile_id, tax_profile_name, tax_inclusive, tax_amount, deposit, snapshot, note, closed_at, price_change_num, price_change_den, override_reason",
          { count: "exact" },
        )
        .eq("tenant_id", tenantId)
        .eq("order_id", orderId)
        .order("id")
        .limit(size);
      return after === null ? page : page.gt("id", after);
    }).then((rows) => rows.sort((a, b) => a.position - b.position || compareKey(a.id, b.id))),
    supabase.rpc("order_money", { p_tenant_id: tenantId, p_order_id: orderId }),
  ]);
  if (money.error) throw money.error;
  const allocated = new Map(
    (
      (money.data as unknown as { charges?: { charge_id: string; allocated: number }[] })
        .charges ?? []
    ).map((c) => [c.charge_id, c.allocated]),
  );
  return charges.map((c) => ({
    id: c.id,
    kind: c.kind,
    batch: Number(c.batch),
    due_at: c.due_at,
    created_at: c.created_at,
    snapshot: c.snapshot,
    deposit: Number(c.deposit),
    total: c.total,
    tax_total: c.tax_total,
    rate_groups: (c.rate_groups ?? []) as StoredCharge["rate_groups"],
    allocated: allocated.get(c.id) ?? 0,
    lines: lines
      .filter((l) => l.charge_id === c.id)
      .map((l) => {
        // Its charge and the order of the read are not the line's.
        const { charge_id, position, ...line } = l;
        void charge_id;
        void position;
        return line;
      }),
  }));
}

/**
 * The order's payments and deposit rows the order page needs: payments for
 * its list, deposits in and what was given back or kept, for what is left of
 * each deposit (depositSourcesOf()). By key, to the end (issue 229): what is
 * left of a deposit is worked out from them, so a read that stopped early
 * throws rather than showing money that isn't there. In the order they were
 * received, then by id.
 */
export async function readOrderLedger(
  tenantId: string,
  orderId: string,
): Promise<LedgerRow[]> {
  const supabase = await createClient();
  const rows = await keysetPages((after, size) => {
    const page = supabase
      .from("payments")
      .select(
        "id, kind, method, amount, deposit_source_id, refunds_payment_id, received_at, typed_wrong",
        { count: "exact" },
      )
      .eq("tenant_id", tenantId)
      .eq("order_id", orderId)
      .in("kind", ["payment", "refund", "deposit_in", "deposit_out", "deposit_capture"])
      .order("id")
      .limit(size);
    return after === null ? page : page.gt("id", after);
  });
  return (rows as LedgerRow[]).sort(
    (a, b) => compareKey(a.received_at, b.received_at) || compareKey(a.id, b.id),
  );
}

/**
 * The tax and insurance records of these vehicles, for the pickup dialog's
 * "Before handing over" warnings (fleet care 3). By key, to the end (issue
 * 229): a record read short could hide the current one and the warning with
 * it. The caller picks the current record of each kind (handoverWarnings()).
 */
export async function readUnitRenewals(
  tenantId: string,
  unitIds: string[],
): Promise<Renewal[]> {
  if (unitIds.length === 0) return [];
  const supabase = await createClient();
  const rows = await keysetPages((after, size) => {
    const page = supabase
      .from("unit_renewals")
      .select("id, unit_id, kind, provider, reference_no, starts_at, expires_at", {
        count: "exact",
      })
      .eq("tenant_id", tenantId)
      .in("unit_id", unitIds)
      .order("id")
      .limit(size);
    return after === null ? page : page.gt("id", after);
  });
  return rows as Renewal[];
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
