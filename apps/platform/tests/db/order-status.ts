/**
 * Shared by the status-machine tests (Phase 3, stage 4; migration
 * 20261201000100): products, orders that span now, and the transition calls.
 */
import { exactlyOne } from "@mango/db/rows";
import { type Db, serviceClient, sql, type TestTenant } from "./helpers";

export const service = serviceClient();
const tag = Math.random().toString(36).slice(2, 8);
let counter = 0;
export const name = (what: string) => `${what} ${tag} ${++counter}`;

/** Now (or `from`, in ms) plus n minutes. */
export const minutes = (n: number, from: number = Date.now()) => new Date(from + n * 60_000);

/**
 * A start and an end, `from` and `to` minutes from now, both from one reading
 * of the clock. Two minutes() calls can fall a millisecond apart: a booking
 * of exactly 2 days then lasts 2 days and 1 ms, is billed 3 days (every
 * started 24 hours), and a return 3 hours late falls inside the third day,
 * with nothing to charge (the flake in Fable's review of PR 141, B2).
 */
export function between(from: number, to: number): { start: Date; end: Date } {
  const now = Date.now();
  return { start: minutes(from, now), end: minutes(to, now) };
}

/**
 * An order as it was booked before 20270101003640: its bookings then stored
 * the free time around the rental ("before" and "after", in minutes) on the
 * reservation and on the bike's block, and keep it until they end. Since
 * then a booking stores its own time only, so a test about a longer stored
 * block writes one here.
 */
export function asBookedBefore(orderId: string, stored: { before?: number; after?: number }) {
  const wider = (column: string) =>
    `tstzrange(lower(${column}) - interval '${stored.before ?? 0} minutes', upper(${column}) + interval '${stored.after ?? 0} minutes', '[)')`;
  const done = sql(`
    begin;
    update platform.reservations set block_period = ${wider("block_period")} where booking_id = '${orderId}';
    update platform.unit_blocks b set period = ${wider("b.period")}
      from platform.reservations r where r.id = b.reservation_id and r.booking_id = '${orderId}';
    commit;`);
  if (done.failed) throw new Error(`asBookedBefore: ${done.failed}`);
}

export type Answer = Record<string, unknown> & {
  ok: boolean;
  reason?: string;
  state?: string;
  charge_id?: string | null;
  clipped_unit_ids?: string[];
  blockers?: {
    rental_id: string | null;
    unit_id: string | null;
    reason: string;
  }[];
};

/** A vehicle product with `count` units at the shop's place. */
export async function vehicle(
  tenant: TestTenant,
  count = 1,
  buffers: { before?: number; after?: number } = {},
) {
  const product = await exactlyOne(
    service
      .from("products")
      .insert({
        tenant_id: tenant.id,
        name: name("Scooter"),
        vehicle_type: "motorbike",
        buffer_before_minutes: buffers.before ?? null,
        buffer_after_minutes: buffers.after ?? null,
      })
      .select("id")
      .throwOnError(),
  );
  // At most 1,000 a request, each checked: the API answers a read with at
  // most 1,000 rows, so a larger insert could hand back fewer ids than it
  // made (issue 221).
  const ids: string[] = [];
  for (let made = 0; made < count; made += 1000) {
    const rows = Array.from({ length: Math.min(1000, count - made) }, () => ({
      tenant_id: tenant.id,
      product_id: product.data!.id,
      location_id: tenant.locationId,
      plate: `ST-${tag}-${++counter}`,
    }));
    const units = await service
      .from("units")
      .insert(rows)
      .select("id")
      .throwOnError();
    if (units.data!.length !== rows.length)
      throw new Error("vehicle(): fewer ids than units made");
    ids.push(...units.data!.map((u) => u.id));
  }
  return { id: product.data!.id, units: ids.sort() };
}

/** An item for sale with `stock` on hand at the shop's place. */
export async function saleItem(tenant: TestTenant, stock: number) {
  const { data, error } = await tenant.members.owner.db.rpc(
    "create_general_product",
    {
      p_tenant_id: tenant.id,
      p_type: "sale_item",
      p_name: name("Oil"),
      p_track_units: false,
      p_quantities: [{ location_id: tenant.locationId, quantity: stock }],
    } as never,
  );
  if (error) throw new Error(error.message);
  return data as unknown as string;
}

export const stockOf = (productId: string) =>
  Number(
    sql(
      `select coalesce(sum(quantity), 0) from platform.stock_movements where product_id = '${productId}';`,
    ).out,
  );

export async function customer(tenant: TestTenant) {
  const row = await service
    .from("customers")
    .insert({ tenant_id: tenant.id, full_name: name("Customer") })
    .select("id");
  if (row.error) throw new Error(row.error.message);
  return row.data[0].id as string;
}

export type Rental = {
  product: string;
  from: Date;
  to: Date;
  unit?: string;
  quantity?: number;
  parent?: number;
  /** The product's type when it is not a vehicle (a charge line names it). */
  type?: "gear" | "service";
};

export type Booked = {
  orderId: string;
  rentalIds: string[];
  reservationIds: string[];
  unitIds: string[][];
  chargeId?: string;
};

/**
 * An order made by staff at the counter (walk_in), reserved unless `action`
 * says otherwise. `charge`: a booking charge of that much per rental, with
 * an item for sale on it when `sale` is given.
 */
export async function order(
  tenant: TestTenant,
  rentals: Rental[],
  options: {
    action?: "reserve" | "hold" | "draft";
    customer?: string | null;
    charge?: number;
    sale?: { product: string; quantity: number; amount: number };
    client?: Db;
    /** The charge rules the booking charge was priced with (charge rules CR2). */
    rules?: Record<string, unknown>;
  } = {},
): Promise<Booked> {
  const lines = rentals.map((r) => ({
    product_id: r.product,
    location_id: tenant.locationId,
    starts_at: r.from.toISOString(),
    ends_at: r.to.toISOString(),
    quantity: r.quantity ?? 1,
    ...(r.unit ? { unit_ids: [r.unit] } : {}),
    ...(r.parent !== undefined ? { parent: r.parent } : {}),
  }));
  const chargeLines: Record<string, unknown>[] = [];
  let total = 0;
  if (options.charge !== undefined) {
    rentals.forEach((r, index) => {
      chargeLines.push({
        rental: index,
        kind: r.parent !== undefined ? "extra" : "period",
        product_id: r.product,
        product_type: r.type ?? "vehicle",
        period_start: r.from.toISOString(),
        period_end: r.to.toISOString(),
        amount: options.charge,
      });
      total += options.charge!;
    });
  }
  if (options.sale) {
    chargeLines.push({
      kind: "sale_item",
      product_id: options.sale.product,
      product_type: "sale_item",
      quantity: options.sale.quantity,
      amount: options.sale.amount,
    });
    total += options.sale.amount;
  }
  const charges =
    chargeLines.length > 0
      ? [
          {
            kind: "booking",
            priced_at: new Date().toISOString(),
            total,
            tax_total: 0,
            rate_groups: [],
            snapshot: {
              non_taxable: total,
              ...(options.rules ? { charge_rules: options.rules } : {}),
            },
            lines: chargeLines,
          },
        ]
      : undefined;
  const customerId =
    options.customer === undefined ? await customer(tenant) : options.customer;
  const { data, error } = await (options.client ?? tenant.members.staff.db).rpc(
    "create_order",
    {
      p_tenant_id: tenant.id,
      p_order: {
        channel: "walk_in",
        mode: "staff",
        action: options.action ?? "reserve",
        ...(customerId ? { customer_id: customerId } : {}),
        lines,
        ...(charges ? { charges } : {}),
      } as never,
    },
  );
  if (error) throw new Error(error.message);
  const answer = data as unknown as {
    ok: boolean;
    order_id: string;
    lines: { rental_id: string; reservation_id: string; unit_ids: string[] }[];
  };
  if (!answer.ok) throw new Error(`create_order: ${JSON.stringify(answer)}`);
  const charge = await service
    .from("order_charges")
    .select("id")
    .eq("order_id", answer.order_id);
  return {
    orderId: answer.order_id,
    rentalIds: answer.lines.map((l) => l.rental_id),
    reservationIds: answer.lines.map((l) => l.reservation_id),
    unitIds: answer.lines.map((l) => l.unit_ids),
    chargeId: charge.data?.[0]?.id,
  };
}

async function rpc(client: Db, fn: string, args: Record<string, unknown>) {
  const { data, error } = await client.rpc(fn as never, args as never);
  return { data: data as Answer | null, error };
}

/** A call that must reach the database and answer: its answer. */
export async function answer(
  called: Promise<{ data: Answer | null; error: { message: string } | null }>,
): Promise<Answer> {
  const { data, error } = await called;
  if (error) throw new Error(error.message);
  return data!;
}

export const pickUp = (
  client: Db,
  tenant: TestTenant,
  orderId: string,
  request: Record<string, unknown> | null = null,
) =>
  rpc(client, "pick_up", {
    p_tenant_id: tenant.id,
    p_order_id: orderId,
    p_request: request,
  });

/**
 * A pickup of an order whose booked time is over, for tests about late
 * returns: pick_up() hands no such rental over. As the database's owner, the
 * rentals' ends go an hour ahead for the length of the call and come back to
 * the microsecond; everything the call wrote stays as it wrote it.
 */
export async function pickUpEnded(
  client: Db,
  tenant: TestTenant,
  orderId: string,
  request: Record<string, unknown> | null = null,
) {
  const owner = (statement: string) => {
    const done = sql(`begin; set local session_replication_role = replica; ${statement} commit;`);
    if (done.failed) throw new Error(`pickUpEnded: ${done.failed}`);
  };
  const ends = JSON.parse(
    sql(
      `select coalesce(json_agg(json_build_object('id', id, 'at', to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'))), '[]') from platform.rentals where order_id = '${orderId}' and ends_at <= now() + interval '1 minute';`,
    ).out,
  ) as { id: string; at: string }[];
  if (ends.length > 0)
    owner(
      `update platform.rentals set ends_at = now() + interval '1 hour' where id in (${ends.map((e) => `'${e.id}'`).join(", ")});`,
    );
  try {
    return await pickUp(client, tenant, orderId, request);
  } finally {
    if (ends.length > 0)
      owner(
        ends.map((e) => `update platform.rentals set ends_at = '${e.at}' where id = '${e.id}';`).join(" "),
      );
  }
}

export const revertPickup = (
  client: Db,
  tenant: TestTenant,
  orderId: string,
  rentalIds: string[] | null = null,
) =>
  rpc(client, "revert_pickup", {
    p_tenant_id: tenant.id,
    p_order_id: orderId,
    p_rental_ids: rentalIds,
  });

export const returnRental = (
  client: Db,
  tenant: TestTenant,
  orderId: string,
  rentalId: string,
  request: Record<string, unknown> | null = null,
) =>
  rpc(client, "return_rental", {
    p_tenant_id: tenant.id,
    p_order_id: orderId,
    p_rental_id: rentalId,
    p_request: request,
  });

export const revertReturn = (
  client: Db,
  tenant: TestTenant,
  orderId: string,
  rentalId: string,
) =>
  rpc(client, "revert_return", {
    p_tenant_id: tenant.id,
    p_order_id: orderId,
    p_rental_id: rentalId,
  });

export const archiveOrder = (client: Db, tenant: TestTenant, orderId: string) =>
  rpc(client, "archive_order", { p_tenant_id: tenant.id, p_order_id: orderId });

export const unarchiveOrder = (
  client: Db,
  tenant: TestTenant,
  orderId: string,
) =>
  rpc(client, "unarchive_order", {
    p_tenant_id: tenant.id,
    p_order_id: orderId,
  });

export const cancel = (
  client: Db,
  tenant: TestTenant,
  orderId: string,
  by: string | null = null,
  reason: string | null = null,
) =>
  rpc(client, "cancel_order", {
    p_tenant_id: tenant.id,
    p_order_id: orderId,
    ...(by ? { p_cancelled_by: by } : {}),
    ...(reason ? { p_cancel_reason: reason } : {}),
  });

/** The order's derived state (platform_private.order_state). */
export const stateOf = (tenant: TestTenant, orderId: string) =>
  sql(`select platform_private.order_state('${tenant.id}', '${orderId}');`).out;

export const statusOf = (orderId: string) =>
  sql(`select status from platform.orders where id = '${orderId}';`).out;

export const reservationStates = (orderId: string) =>
  sql(
    `select string_agg(state, ',' order by created_at, id) from platform.reservations where booking_id = '${orderId}';`,
  ).out;

/** A unit's blocks of a reservation: "lower|upper". */
export const blockOf = (reservationId: string) =>
  sql(
    `select string_agg(to_char(lower(period) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') || '|' || to_char(upper(period) at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'), ',') from platform.unit_blocks where reservation_id = '${reservationId}';`,
  ).out;

export const iso = (d: Date) =>
  d.toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");

/** A late charge in store_charges()'s shape, `amount` not taxable. */
export function lateCharge(
  rentals: { index: number; productId: string; endsAt: Date }[],
  returnedAt: Date,
  amount: number,
  /** The order's charge rules (charge rules CR2); left out, the default. */
  rules?: Record<string, unknown>,
) {
  const each = Math.floor(amount / rentals.length);
  const lines = rentals.map((r, i) => ({
    rental: r.index,
    kind: i === 0 ? "period" : "extra",
    product_id: r.productId,
    product_type: i === 0 ? "vehicle" : "gear",
    period_start: r.endsAt.toISOString(),
    period_end: returnedAt.toISOString(),
    amount:
      i === rentals.length - 1 ? amount - each * (rentals.length - 1) : each,
  }));
  return {
    kind: "late_return",
    priced_at: returnedAt.toISOString(),
    total: amount,
    tax_total: 0,
    rate_groups: [],
    snapshot: {
      non_taxable: amount,
      ...(rules ? { charge_rules: rules } : {}),
    },
    lines,
  };
}

/** An order's charge rules, as stored (charge rules CR2). */
export const rulesOf = (orderId: string) =>
  JSON.parse(
    sql(`select charge_rules from platform.orders where id = '${orderId}';`)
      .out,
  ) as Record<string, unknown>;

/** A shop's late-return grace, which a new order takes (charge rules CR2). */
export const setGrace = (tenant: TestTenant, minutes: number) => {
  const done = sql(
    `update platform.tenants set late_return_grace_minutes = ${minutes} where id = '${tenant.id}';`,
  );
  if (done.failed) throw new Error(done.failed);
};

/** The charge rules of a shop with this grace, as a quote carries them: a charge of its order needs them. */
export const graceRules = (minutes: number) => ({
  version: 1,
  day_counting: "periods_24h",
  grace_minutes: minutes,
  late_hourly: false,
});

export const setStaff = (
  tenant: TestTenant,
  setting:
    | "staff_can_revert"
    | "staff_can_waive_late_charge"
    | "staff_can_change_price",
  on: boolean,
) => {
  const done = sql(
    `update platform.tenants set ${setting} = ${on} where id = '${tenant.id}';`,
  );
  if (done.failed) throw new Error(done.failed);
};

/**
 * An order's lines as old ones without a full copy of their price. A change
 * that leaves a rental's dates alone keeps its booked price by that copy
 * (Mark, 24 Dec 2026); without one it is priced on today's list, which is
 * how a test gets a re-price on the same dates, and its difference.
 */
export const withoutPriceCopy = (orderId: string) => {
  const done = sql(`update platform.order_lines set snapshot = snapshot - 'pricing' where order_id = '${orderId}' and snapshot is not null;`);
  if (done.failed) throw new Error(done.failed);
};

/** The order's hold, and its reservations', as if it ran out a minute ago. */
export const runOut = (orderId: string) => {
  const done = sql(`
    update platform.orders set hold_expires_at = now() - interval '1 minute' where id = '${orderId}';
    update platform.reservations set hold_expires_at = now() - interval '1 minute'
      where booking_id = '${orderId}' and state = 'held';`);
  if (done.failed) throw new Error(done.failed);
};

/** The database's count of deadlocks, flushed. */
export const deadlocks = () =>
  Number(
    sql(
      `select pg_stat_force_next_flush(); select deadlocks from pg_stat_database where datname = current_database();`,
    )
      .out.split("\n")
      .pop(),
  );
