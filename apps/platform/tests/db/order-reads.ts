/**
 * Shared by the reads' tests (Phase 3, stage 7; migration 20261204000100):
 * the eight read calls, a booking with a deposit, and scene-setting by hand.
 */
import { randomUUID } from "node:crypto";
import { type Db, serviceClient, sql, type TestTenant } from "./helpers";
import { customer, minutes } from "./order-status";
import { TIMELINE_DAYS } from "@/lib/gantt";
import {
  addCalendarDays,
  type CalendarDate,
  dateInZone,
  fromLocalInput,
} from "@/lib/shop-time";

export type Read = Record<string, unknown> & { ok: boolean; reason?: string };

/** A read called as `client`: its answer, or the error's text. */
export async function read<T extends Read = Read>(
  client: Db,
  fn: string,
  args: Record<string, unknown>,
): Promise<T> {
  const { data, error } = await client.rpc(fn as never, args as never);
  if (error) throw new Error(`${fn}: ${error.message}`);
  return data as unknown as T;
}

export type RiskReason = {
  reason: string;
  unit_id: string | null;
  since: string | null;
  other_order_id: string | null;
  short_by_minutes: number | null;
};

export type RiskItem = {
  reservation_id: string;
  rental_id: string;
  order_id: string;
  number: number | null;
  starts_at: string;
  units: { unit_id: string; plate: string | null }[];
  reasons: RiskReason[];
  customer_name?: string;
};

export const atRisk = (client: Db, tenant: TestTenant, orderId?: string) =>
  read<Read & { items: RiskItem[] }>(client, "bookings_at_risk", {
    p_tenant_id: tenant.id,
    ...(orderId ? { p_order_id: orderId } : {}),
  });

/** The reasons an order's reservations are at risk, sorted ("lost", "repair"…). */
export async function reasonsOf(
  tenant: TestTenant,
  orderId: string,
  client: Db = tenant.members.staff.db,
): Promise<string[]> {
  const answer = await atRisk(client, tenant, orderId);
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  return answer.items.flatMap((i) => i.reasons.map((r) => r.reason)).sort();
}

export type ListRow = {
  id: string;
  number: number | null;
  code: string;
  status: string;
  channel: string;
  customer_name: string | null;
  plates: string[];
  products: string[];
  total: number;
  balance: number;
  payment_status: string;
  shortage: boolean;
  at_risk: boolean;
  overdue: boolean;
  first_pickup_at: string | null;
  last_return_at: string | null;
};

export type List = Read & {
  total: number;
  page: number;
  page_size: number;
  rows: ListRow[];
};

export const orderList = (
  client: Db,
  tenant: TestTenant,
  filters: Record<string, unknown> = {},
) =>
  read<List>(client, "order_list", {
    p_tenant_id: tenant.id,
    p_filters: filters,
  });

/** The ids the list answers for these filters (one page of up to 100). */
export async function listed(
  tenant: TestTenant,
  filters: Record<string, unknown>,
  client: Db = tenant.members.staff.db,
): Promise<string[]> {
  const answer = await orderList(client, tenant, {
    page_size: 100,
    ...filters,
  });
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  return answer.rows.map((r) => r.id);
}

export type BoardItem = {
  tab: string;
  kind: string;
  reservation_id: string;
  order_id: string;
  overdue: boolean;
  at_risk: RiskReason[];
  customer_name?: string | null;
  customer_phone?: string | null;
  balance?: number;
};

export type Board = Read & {
  date: string;
  time_zone: string;
  counts: Record<string, number>;
  items: BoardItem[];
};

export const todayBoard = (
  client: Db,
  tenant: TestTenant,
  locationId: string | null = null,
) =>
  read<Board>(client, "today_board", {
    p_tenant_id: tenant.id,
    ...(locationId ? { p_location_id: locationId } : {}),
  });

export type HistoryEvent = {
  at: string;
  event: string;
  by: string | null;
  detail: Record<string, unknown>;
};

export const orderHistory = (client: Db, tenant: TestTenant, orderId: string) =>
  read<Read & { events: HistoryEvent[] }>(client, "order_history", {
    p_tenant_id: tenant.id,
    p_order_id: orderId,
  });

export type OtherOrder = {
  order_id: string;
  number: number | null;
  customer_name: string | null;
  pickup_at: string;
  return_at: string;
  stage: string;
  units: { plate: string | null }[];
};

export const productOrders = (
  client: Db,
  tenant: TestTenant,
  productId: string,
  from: Date,
  to: Date,
  exclude: string | null = null,
) =>
  read<Read & { orders: OtherOrder[] }>(client, "product_orders", {
    p_tenant_id: tenant.id,
    p_product_id: productId,
    p_from: from.toISOString(),
    p_to: to.toISOString(),
    ...(exclude ? { p_exclude_order_id: exclude } : {}),
  });

export type DepositEvent = { type: string; at: string; amount: number };
export type Deposits = {
  required: { rental_id: string; amount: number }[];
  order_required: number;
  required_total: number;
  taken: {
    id: string;
    mode: "hold" | "charge";
    amount: number;
    left: number;
    events: DepositEvent[];
  }[];
  held: number;
  holds_open: number;
};

export const orderDeposits = (
  client: Db,
  tenant: TestTenant,
  orderId: string,
) =>
  read<Read & Deposits>(client, "order_deposits", {
    p_tenant_id: tenant.id,
    p_order_id: orderId,
  });

export const orderView = (client: Db, tenant: TestTenant, orderId: string) =>
  read(client, "order_view", { p_tenant_id: tenant.id, p_order_id: orderId });

export const timeline = (
  client: Db,
  tenant: TestTenant,
  from: Date,
  to: Date,
  locationId: string | null = null,
) =>
  read(client, "timeline", {
    p_tenant_id: tenant.id,
    p_from: from.toISOString(),
    p_to: to.toISOString(),
    ...(locationId ? { p_location_id: locationId } : {}),
  });

/**
 * The calendar's default timeline window, worked out as its page does
 * (app/[tenant]/calendar/page.tsx): from the start of today in the shop's
 * time zone, TIMELINE_DAYS days across. The test shops are in
 * Asia/Ho_Chi_Minh (helpers.ts createTenant()).
 */
export function todaysView(
  timeZone = "Asia/Ho_Chi_Minh",
  now = new Date(),
): { from: Date; to: Date } {
  const startOf = (d: CalendarDate) => {
    const day = `${d.year}-${String(d.month).padStart(2, "0")}-${String(d.day).padStart(2, "0")}`;
    return fromLocalInput(`${day}T00:00`, timeZone)!;
  };
  const today = dateInZone(now, timeZone);
  return {
    from: startOf(today),
    to: startOf(addCalendarDays(today, TIMELINE_DAYS)),
  };
}

/** Every key anywhere in a JSON value. */
export function keysIn(value: unknown, into = new Set<string>()): Set<string> {
  if (Array.isArray(value)) value.forEach((v) => keysIn(v, into));
  else if (value && typeof value === "object")
    for (const [k, v] of Object.entries(value)) {
      into.add(k);
      keysIn(v, into);
    }
  return into;
}

/** A unit's status, set by hand (one unit per transaction, as units_guard asks). */
export function setUnitStatus(unitId: string, status: string) {
  const done = sql(
    `update platform.units set status = '${status}' where id = '${unitId}';`,
  );
  if (done.failed) throw new Error(done.failed);
}

/**
 * A reserved vehicle booking by staff with a deposit of `deposit` on its
 * one rental (the per-vehicle mode: on the line and on the charge), and a
 * rental charge of `amount`.
 */
export async function bookWithDeposit(
  tenant: TestTenant,
  productId: string,
  from: Date,
  to: Date,
  amount: number,
  deposit: number,
): Promise<{ orderId: string; rentalId: string; chargeId: string }> {
  const customerId = await customer(tenant);
  const { data, error } = await tenant.members.staff.db.rpc("create_order", {
    p_tenant_id: tenant.id,
    p_order: {
      channel: "walk_in",
      mode: "staff",
      action: "reserve",
      customer_id: customerId,
      lines: [
        {
          product_id: productId,
          location_id: tenant.locationId,
          starts_at: from.toISOString(),
          ends_at: to.toISOString(),
          quantity: 1,
        },
      ],
      charges: [
        {
          kind: "booking",
          priced_at: new Date().toISOString(),
          total: amount,
          tax_total: 0,
          deposit,
          rate_groups: [],
          snapshot: { non_taxable: amount },
          lines: [
            {
              rental: 0,
              kind: "period",
              product_id: productId,
              product_type: "vehicle",
              period_start: from.toISOString(),
              period_end: to.toISOString(),
              amount,
              deposit,
            },
          ],
        },
      ],
    } as never,
  });
  if (error) throw new Error(error.message);
  const answer = data as unknown as {
    ok: boolean;
    order_id: string;
    lines: { rental_id: string }[];
  };
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  const charge = sql(
    `select id from platform.order_charges where order_id = '${answer.order_id}';`,
  ).out;
  return {
    orderId: answer.order_id,
    rentalId: answer.lines[0].rental_id,
    chargeId: charge,
  };
}

/** A deposit row recorded as the server (holds and releases are the provider's). */
export async function serverDeposit(
  tenant: TestTenant,
  orderId: string,
  kind: string,
  amount: number,
  more: Record<string, unknown> = {},
) {
  const { data, error } = await serviceClient().rpc("record_deposit", {
    p_tenant_id: tenant.id,
    p_deposit: {
      order_id: orderId,
      kind,
      amount,
      source: "provider",
      provider: "test",
      provider_ref: randomUUID(),
      received_at: minutes(0).toISOString(),
      ...(["deposit_hold", "deposit_in", "deposit_out"].includes(kind)
        ? { method: "card" }
        : {}),
      ...more,
    } as never,
  });
  if (error) throw new Error(error.message);
  const answer = data as unknown as {
    ok: boolean;
    payment_id: string;
    capture_id?: string;
  };
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  return answer.capture_id ?? answer.payment_id;
}
