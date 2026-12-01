/**
 * Shared by the rental-change tests (Phase 3, stage 6; migration
 * 20261203000100): the four calls and the charges they take, in
 * store_charges()'s shape, not taxable (the sums are the ledger's tests').
 */
import { type Db, sql, type TestTenant } from "./helpers";
import { type Answer } from "./order-status";

async function rpc(client: Db, fn: string, args: Record<string, unknown>) {
  const { data, error } = await client.rpc(fn as never, args as never);
  return { data: data as Answer | null, error };
}

const call =
  (fn: string) =>
  (
    client: Db,
    tenant: TestTenant,
    orderId: string,
    rentalId: string,
    request: Record<string, unknown>,
  ) =>
    rpc(client, fn, {
      p_tenant_id: tenant.id,
      p_order_id: orderId,
      p_rental_id: rentalId,
      p_request: request,
    });

export const extendRental = call("extend_rental");
export const swapUnit = call("swap_rental_unit");
export const returnEarly = call("return_early");
export const editReturnTime = call("edit_return_time");

const t = (d: Date) => d.toISOString();

/** A charge as the functions take it (store_charges()'s shape). */
export type ChargeShape = {
  kind: string;
  priced_at: string;
  total: number;
  tax_total: number;
  rate_groups: unknown[];
  snapshot: Record<string, unknown>;
  lines: Record<string, unknown>[];
  due_at?: string;
  deposit?: number;
};

/** A charge of `kind` with these lines, its total their sum. */
export function charge(
  kind: string,
  lines: Record<string, unknown>[],
  more: Record<string, unknown> = {},
  snapshot: Record<string, unknown> = {},
): ChargeShape {
  const total = lines.reduce((s, l) => s + Number(l.amount), 0);
  return {
    kind,
    priced_at: new Date().toISOString(),
    total,
    tax_total: 0,
    rate_groups: [],
    snapshot: { non_taxable: total, ...snapshot },
    lines,
    ...more,
  };
}

/** A period (or extra) line of rental `rental` from `from` to `to`. */
export const periodOf = (
  rental: number,
  productId: string,
  from: Date,
  to: Date,
  amount: number,
  kind = "period",
) => ({
  rental,
  kind,
  product_id: productId,
  product_type: kind === "period" ? "vehicle" : "gear",
  period_start: t(from),
  period_end: t(to),
  amount,
});

/** A credit line (0 or below) of rental `rental`. */
export const creditOf = (
  rental: number,
  productId: string,
  from: Date,
  to: Date,
  amount: number,
) => ({
  rental,
  kind: "credit",
  product_id: productId,
  product_type: "vehicle",
  period_start: t(from),
  period_end: t(to),
  amount: -Math.abs(amount),
});

/**
 * Extension charges for [from, to), split at `cuts` (each its own charge,
 * due at its start), `each` per charge.
 */
export function extension(
  productId: string,
  from: Date,
  to: Date,
  each: number,
  cuts: Date[] = [],
) {
  const points = [from, ...cuts, to];
  return points.slice(0, -1).map((start, i) =>
    charge("extension", [periodOf(0, productId, start, points[i + 1], each)], {
      due_at: t(start),
    }),
  );
}

/**
 * A swap charge: the new bike's period line from `at` to `periodEnd`, the
 * old bike's unused part as a credit line beside it; `snapshot` is the
 * staff's choice, stored under the snapshot's "rental_change".
 */
export function swapCharge(
  newProduct: string,
  oldProduct: string,
  at: Date,
  periodEnd: Date,
  newAmount: number,
  credit: number,
  snapshot: Record<string, unknown> = { option: "remainder" },
) {
  const lines: Record<string, unknown>[] = [periodOf(0, newProduct, at, periodEnd, newAmount)];
  if (credit !== 0) lines.push(creditOf(0, oldProduct, at, periodEnd, credit));
  const total = newAmount - Math.abs(credit);
  return charge("swap", lines, {}, {
    rental_change: { ...(total < 0 ? { leftover: "credit" } : {}), ...snapshot },
  });
}

/** An early-return charge: the unused part credited, `leftover` its fate. */
export function earlyCharge(
  productId: string,
  at: Date,
  periodEnd: Date,
  credit: number,
  leftover = "credit",
) {
  return charge(
    "early_return",
    credit === 0 ? [] : [creditOf(0, productId, at, periodEnd, credit)],
    {},
    { rental_change: { leftover } },
  );
}

/** The shop's swap and early-return settings (no writer before migration 9). */
export function setRentalSettings(
  tenant: TestTenant,
  settings: {
    swapOptions?: string[];
    swapDefault?: string;
    leftoverOptions?: string[];
    leftoverDefault?: string;
  },
) {
  const set: string[] = [];
  if (settings.swapOptions)
    set.push(`swap_options = array[${settings.swapOptions.map((o) => `'${o}'`).join(",")}]`);
  if (settings.swapDefault) set.push(`swap_default = '${settings.swapDefault}'`);
  if (settings.leftoverOptions)
    set.push(
      `leftover_options = array[${settings.leftoverOptions.map((o) => `'${o}'`).join(",")}]`,
    );
  if (settings.leftoverDefault) set.push(`leftover_default = '${settings.leftoverDefault}'`);
  // A shop that never saved its pricing settings has no row yet.
  const done = sql(`
    insert into platform.pricing_settings (tenant_id, currency)
    select t.id, t.currency from platform.tenants t where t.id = '${tenant.id}'
    on conflict (tenant_id) do nothing;
    update platform.pricing_settings set ${set.join(", ")} where tenant_id = '${tenant.id}';`);
  if (done.failed) throw new Error(done.failed);
}

/** A reservation's row: state, swapped_at, its block's unit and period. */
export const reservationRow = (reservationId: string) =>
  sql(
    `select r.state || '|' || coalesce(r.swapped_at::text, '') || '|' || coalesce(b.unit_id::text, '') from platform.reservations r left join platform.unit_blocks b on b.reservation_id = r.id where r.id = '${reservationId}';`,
  ).out;

/** The rental's reservations, oldest first: "state:unit". */
export const rentalReservations = (rentalId: string) =>
  sql(
    `select string_agg(r.state || ':' || coalesce(b.unit_id::text, ''), ',' order by r.created_at, r.id) from platform.reservations r left join platform.unit_blocks b on b.reservation_id = r.id where r.rental_id = '${rentalId}';`,
  ).out;

/** Whether every live reservation of the order and its block agree with its unit: product, place, and the booked block period's end. */
export const stockInStep = (orderId: string) =>
  sql(
    `select count(*) from platform.reservations r join platform.unit_blocks b on b.reservation_id = r.id join platform.units u on u.id = b.unit_id where r.booking_id = '${orderId}' and r.state in ('reserved', 'out') and (u.product_id <> r.product_id or u.location_id <> r.location_id or upper(b.period) <> upper(r.block_period));`,
  ).out === "0";

/** The order's lines: "kind amount closed?" in position order per charge. */
export const linesOf = (orderId: string) =>
  sql(
    `select string_agg(l.kind || ' ' || l.amount || case when l.closed_at is null then '' else ' closed' end, ',' order by c.created_at, l.position) from platform.order_lines l join platform.order_charges c on c.id = l.charge_id where l.order_id = '${orderId}';`,
  ).out;

/** A gear product (no units tracked) with `stock` at the shop's place. */
export async function gear(tenant: TestTenant, stock = 5) {
  const made = await tenant.members.owner.db.rpc("create_general_product", {
    p_tenant_id: tenant.id,
    p_type: "gear",
    p_name: `Helmet ${Math.random().toString(36).slice(2, 8)}`,
    p_track_units: false,
    p_quantities: [{ location_id: tenant.locationId, quantity: stock }],
  } as never);
  if (made.error) throw new Error(made.error.message);
  return made.data as unknown as string;
}

/**
 * A long rental made by staff: one vehicle on `unit` from bounds[0] to the
 * last bound, billed one charge per period (the first `booking`, the rest
 * `period`, each due at its start), `amounts[i]` each; picked up when it
 * began. Answers the order, its rental and the charges by period.
 */
export async function longRental(
  tenant: TestTenant,
  productId: string,
  unit: string,
  bounds: Date[],
  amounts: number[],
) {
  const charges = amounts.map((amount, i) => ({
    kind: i === 0 ? "booking" : "period",
    priced_at: new Date().toISOString(),
    ...(i === 0 ? {} : { due_at: bounds[i].toISOString() }),
    total: amount,
    tax_total: 0,
    rate_groups: [],
    snapshot: { non_taxable: amount },
    lines: [periodOf(0, productId, bounds[i], bounds[i + 1], amount)],
  }));
  const { data, error } = await tenant.members.staff.db.rpc("create_order" as never, {
    p_tenant_id: tenant.id,
    p_order: {
      channel: "walk_in",
      mode: "staff",
      action: "reserve",
      customer_id: await newCustomer(tenant),
      lines: [
        {
          product_id: productId,
          location_id: tenant.locationId,
          starts_at: bounds[0].toISOString(),
          ends_at: bounds[bounds.length - 1].toISOString(),
          quantity: 1,
          unit_ids: [unit],
        },
      ],
      charges,
    },
  } as never);
  if (error) throw new Error(error.message);
  const answer = data as unknown as {
    ok: boolean;
    order_id: string;
    lines: { rental_id: string; reservation_id: string }[];
  };
  if (!answer.ok) throw new Error(JSON.stringify(answer));
  const picked = await tenant.members.staff.db.rpc("pick_up" as never, {
    p_tenant_id: tenant.id,
    p_order_id: answer.order_id,
    p_request: null,
  } as never);
  if (picked.error || !(picked.data as unknown as { ok: boolean }).ok)
    throw new Error(JSON.stringify(picked.data ?? picked.error));
  sql(`update platform.rentals set picked_up_at = starts_at where order_id = '${answer.order_id}';`);
  const ids = sql(
    `select string_agg(id::text, ',' order by coalesce(due_at, created_at), id) from platform.order_charges where order_id = '${answer.order_id}';`,
  ).out.split(",");
  return {
    orderId: answer.order_id,
    rentalId: answer.lines[0].rental_id,
    reservationId: answer.lines[0].reservation_id,
    chargeIds: ids,
  };
}

async function newCustomer(tenant: TestTenant) {
  const { data, error } = await tenant.members.staff.db.rpc("save_customer" as never, {
    p_tenant_id: tenant.id,
    p_customer: { full_name: `Long ${Math.random().toString(36).slice(2, 8)}` },
  } as never);
  if (error) throw new Error(error.message);
  return (data as unknown as { id: string }).id;
}
