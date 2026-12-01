/**
 * Shared by the order-edit tests (Phase 3, stage 5; migration
 * 20261202000100): the edit calls, charges in store_charges()' shape, and
 * what an order's charges and blocks are.
 */
import type { Db, TestTenant } from "./helpers";
import { sql } from "./helpers";
import type { Answer } from "./order-status";
import { service } from "./order-status";

async function rpc(client: Db, fn: string, args: Record<string, unknown>) {
  const { data, error } = await client.rpc(fn as never, args as never);
  return { data: data as Answer | null, error };
}

export const addToOrder = (
  client: Db,
  tenant: TestTenant,
  orderId: string,
  request: Record<string, unknown>,
) =>
  rpc(client, "add_to_order", {
    p_tenant_id: tenant.id,
    p_order_id: orderId,
    p_request: request,
  });

export const saveOrder = (
  client: Db,
  tenant: TestTenant,
  orderId: string,
  request: Record<string, unknown>,
) =>
  rpc(client, "save_order", {
    p_tenant_id: tenant.id,
    p_order_id: orderId,
    p_request: request,
  });

export const changeDates = (
  client: Db,
  tenant: TestTenant,
  orderId: string,
  request: Record<string, unknown>,
) =>
  rpc(client, "change_rental_dates", {
    p_tenant_id: tenant.id,
    p_order_id: orderId,
    p_request: request,
  });

export const cancelRental = (
  client: Db,
  tenant: TestTenant,
  orderId: string,
  rentalId: string,
  request: Record<string, unknown> | null = null,
) =>
  rpc(client, "cancel_rental", {
    p_tenant_id: tenant.id,
    p_order_id: orderId,
    p_rental_id: rentalId,
    p_request: request,
  });

export const unreserveOrder = (client: Db, tenant: TestTenant, orderId: string) =>
  rpc(client, "unreserve_order", { p_tenant_id: tenant.id, p_order_id: orderId });

export const restoreOrder = (client: Db, tenant: TestTenant, orderId: string) =>
  rpc(client, "restore_order", { p_tenant_id: tenant.id, p_order_id: orderId });

export const swapCoupon = (
  client: Db,
  tenant: TestTenant,
  orderId: string,
  request: Record<string, unknown>,
) =>
  rpc(client, "swap_order_coupon", {
    p_tenant_id: tenant.id,
    p_order_id: orderId,
    p_request: request,
  });

export const holdOrder = (client: Db, tenant: TestTenant, orderId: string) =>
  rpc(client, "hold_order", { p_tenant_id: tenant.id, p_order_id: orderId });

export const confirmOrder = (client: Db, tenant: TestTenant, orderId: string) =>
  rpc(client, "confirm_order", { p_tenant_id: tenant.id, p_order_id: orderId });

/** A vehicle period line of `amount`, not taxable, on the rental at `rental`. */
export const periodLine = (
  rental: number,
  productId: string,
  from: Date,
  to: Date,
  amount: number,
) => ({
  rental,
  kind: "period",
  product_id: productId,
  product_type: "vehicle",
  period_start: from.toISOString(),
  period_end: to.toISOString(),
  amount,
});

/** What a difference takes back of an earlier line: below 0. */
export const creditLine = (rental: number, productId: string, amount: number) => ({
  rental,
  kind: "credit",
  product_id: productId,
  product_type: "vehicle",
  amount: -Math.abs(amount),
});

/** A charge with nothing taxable, its lines adding up to it. */
export function plainCharge(kind: string, lines: { amount: number }[]) {
  const total = lines.reduce((sum, l) => sum + l.amount, 0);
  return {
    kind,
    priced_at: new Date().toISOString(),
    total,
    tax_total: 0,
    rate_groups: [],
    snapshot: { non_taxable: total },
    lines,
  };
}

export type ChargeRow = {
  id: string;
  kind: string;
  status: string;
  total: number;
  allocated: number;
};

/** The order's charges, oldest first, with what is allocated to each. */
export function chargesOf(orderId: string): ChargeRow[] {
  const out = sql(`
    select coalesce(jsonb_agg(jsonb_build_object(
      'id', c.id, 'kind', c.kind, 'status', c.status, 'total', c.total,
      'allocated', coalesce((select sum(a.amount) from platform.payment_allocations a where a.charge_id = c.id), 0))
      order by c.created_at, c.id), '[]'::jsonb)
    from platform.order_charges c where c.order_id = '${orderId}';`).out;
  return JSON.parse(out) as ChargeRow[];
}

/** A replace entry for a charge as it stands now. */
export const asSeen = (charge: ChargeRow) => ({
  charge_id: charge.id,
  allocated: charge.allocated,
});

/** The units holding a reservation's blocks, sorted. */
export const unitsOf = (reservationId: string) =>
  sql(
    `select coalesce(string_agg(unit_id::text, ',' order by unit_id), '') from platform.unit_blocks where reservation_id = '${reservationId}';`,
  ).out;

/** A rental's live reservation. */
export const liveReservation = (rentalId: string) =>
  sql(
    `select id from platform.reservations where rental_id = '${rentalId}' and state in ('held', 'reserved', 'out') order by created_at desc limit 1;`,
  ).out;

export const rentalStatus = (rentalId: string) =>
  sql(`select status from platform.rentals where id = '${rentalId}';`).out;

/** A booking of `unitId` by another order, from `from` to `to` (staff). */
export async function blockWith(
  tenant: TestTenant,
  productId: string,
  unitId: string,
  from: Date,
  to: Date,
) {
  const { data, error } = await tenant.members.staff.db.rpc("create_order", {
    p_tenant_id: tenant.id,
    p_order: {
      channel: "walk_in",
      mode: "staff",
      action: "reserve",
      lines: [
        {
          product_id: productId,
          location_id: tenant.locationId,
          starts_at: from.toISOString(),
          ends_at: to.toISOString(),
          quantity: 1,
          unit_ids: [unitId],
        },
      ],
    } as never,
  });
  if (error) throw new Error(error.message);
  const answer = data as unknown as { ok: boolean; order_id: string };
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  return answer.order_id;
}

export { service };
