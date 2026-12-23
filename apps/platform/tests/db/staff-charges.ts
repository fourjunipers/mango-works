/**
 * Shared by the staff-charge tests (migration
 * 20270101002950_platform_staff_charges): the three calls, a rental out or
 * back with its deposit held, and what a staff charge looks like as stored.
 */
import { randomUUID } from "node:crypto";
import { type Db, sql, sqlValue, type TestTenant } from "./helpers";
import { type Answer, asStaff, brokenInvariants, money, taken } from "./ledger";
import {
  answer,
  between,
  type Booked,
  order,
  pickUp,
  returnRental,
  vehicle,
} from "./order-status";

export type Called = {
  data: Answer | null;
  error: { code?: string; message?: string; details?: string | null; hint?: string | null } | null;
};

async function rpc(client: Db, fn: string, tenant: TestTenant, request: unknown): Promise<Called> {
  const { data, error } = await client.rpc(fn as never, {
    p_tenant_id: tenant.id,
    p_request: request,
  } as never);
  return { data: data as Answer | null, error };
}

/** add_staff_charge(), with a key of its own unless the test sends one. */
export const addStaffCharge = (client: Db, tenant: TestTenant, request: Record<string, unknown>) =>
  rpc(client, "add_staff_charge", tenant, { idempotency_key: randomUUID(), ...request });

/**
 * add_unit_charge(): the way in that names the bike and the hand-over the
 * screen showed. Unless the test sends one, the bike's hand-over now.
 */
export const addUnitCharge = (client: Db, tenant: TestTenant, request: Record<string, unknown>) =>
  rpc(client, "add_unit_charge", tenant, {
    idempotency_key: randomUUID(),
    ...("handover_id" in request ? {} : { handover_id: handoverOf(tenant, request.unit_id) }),
    ...request,
  });

/** The bike's hand-over now, as the database finds it; an id that is nowhere when it has none. */
export const handoverOf = (tenant: TestTenant, unitId: unknown) =>
  sqlValue(
    `select reservation_id from platform_private.unit_handover('${tenant.id}', '${unitId}');`,
  ) || randomUUID();

/** unit_charge_target(): what the mechanic's screen shows of the bike. */
export async function unitChargeTarget(client: Db, tenant: TestTenant, unitId: string) {
  const { data, error } = await client.rpc("unit_charge_target" as never, {
    p_tenant_id: tenant.id,
    p_unit_id: unitId,
  } as never);
  if (error) throw new Error(`${error.code} ${error.message}`);
  return data as unknown as {
    ok: boolean;
    reason?: string;
    state?: "out" | "returned";
    since?: string;
    handover_id?: string;
  };
}

export const voidStaffCharge = (
  client: Db,
  tenant: TestTenant,
  chargeId: string,
  reason: unknown = "Typed on the wrong bike",
) => rpc(client, "void_staff_charge", tenant, { charge_id: chargeId, reason });

/** The request exactly as given (no key added). */
export const rawCall = rpc;

export type Out = Booked & {
  productId: string;
  unitId: string;
  rentalId: string;
  start: Date;
  end: Date;
};

/**
 * One bike of its own out since an hour ago for a day, its booking charge
 * `charge`, `paid` of it paid in cash and `deposit` taken in cash.
 */
export async function outBike(
  tenant: TestTenant,
  options: { charge?: number; paid?: number; deposit?: number; pickedUp?: boolean } = {},
): Promise<Out & { depositId: string | null }> {
  const bike = await vehicle(tenant);
  const { start, end } = between(-60, 23 * 60);
  const booked = await order(
    tenant,
    [{ product: bike.id, from: start, to: end, unit: bike.units[0] }],
    options.charge !== undefined ? { charge: options.charge } : {},
  );
  const staff = tenant.members.staff.db;
  if (options.paid) await pay(tenant, booked.orderId, options.paid);
  let depositId: string | null = null;
  if (options.deposit)
    depositId = taken(
      await asStaff(staff, "record_deposit", tenant, {
        order_id: booked.orderId,
        kind: "deposit_in",
        amount: options.deposit,
        method: "cash",
      }),
    ).payment_id;
  if (options.pickedUp !== false) must(await answer(pickUp(staff, tenant, booked.orderId)));
  return {
    ...booked,
    productId: bike.id,
    unitId: bike.units[0],
    rentalId: booked.rentalIds[0],
    start,
    end,
    depositId,
  };
}

/** An answer that must be ok. */
export function must<T extends { ok: boolean }>(got: T): T {
  if (!got.ok) throw new Error(JSON.stringify(got));
  return got;
}

/** A call that must have been taken, its answer. */
export function done(called: Called): Answer {
  if (called.error) throw new Error(`${called.error.code} ${called.error.message}`);
  return must(called.data!);
}

export async function bringBack(tenant: TestTenant, o: { orderId: string; rentalId: string }) {
  must(await answer(returnRental(tenant.members.staff.db, tenant, o.orderId, o.rentalId)));
}

export async function pay(tenant: TestTenant, orderId: string, amount: number) {
  return taken(
    await asStaff(tenant.members.staff.db, "record_payment", tenant, {
      order_id: orderId,
      amount,
      method: "cash",
    }),
  );
}

export const keepDeposit = (
  tenant: TestTenant,
  orderId: string,
  depositId: string,
  amount: number,
) =>
  asStaff(tenant.members.staff.db, "record_deposit", tenant, {
    order_id: orderId,
    kind: "deposit_capture",
    amount,
    deposit_source_id: depositId,
  });

export const giveDepositBack = (
  tenant: TestTenant,
  orderId: string,
  depositId: string,
  amount: number,
) =>
  asStaff(tenant.members.staff.db, "record_deposit", tenant, {
    order_id: orderId,
    kind: "deposit_out",
    amount,
    method: "cash",
    deposit_source_id: depositId,
  });

/** What is open, held and in credit on the order, in minor units. */
export async function sums(tenant: TestTenant, orderId: string) {
  const m = await money(tenant, orderId);
  return { open: m.open, held: m.deposit_held, credit: m.credit, balance: m.balance };
}

/** One staff charge as stored: the charge, its lines and its own row. */
export function stored(chargeId: string) {
  return JSON.parse(
    sqlValue(`
      select jsonb_build_object(
        'kind', c.kind, 'status', c.status, 'total', c.total, 'tax_total', c.tax_total,
        'deposit', c.deposit, 'due_at', c.due_at, 'rate_groups', c.rate_groups, 'currency', c.currency,
        'lines', (select jsonb_agg(jsonb_build_object('kind', l.kind, 'rental_id', l.rental_id,
            'amount', l.amount, 'tax_amount', l.tax_amount, 'tax_rate_bp', l.tax_rate_bp,
            'product_id', l.product_id, 'note', l.note, 'period_start', l.period_start))
          from platform.order_lines l where l.charge_id = c.id),
        'row', (select to_jsonb(s) from platform.staff_charges s where s.charge_id = c.id))
      from platform.order_charges c where c.id = '${chargeId}';`),
  ) as {
    kind: string;
    status: string;
    total: number;
    tax_total: number;
    deposit: number;
    due_at: string | null;
    rate_groups: unknown[];
    currency: string;
    lines: Record<string, unknown>[];
    row: Record<string, unknown>;
  };
}

/** The order's staff charges: "status total", oldest first. */
export const staffChargesOf = (orderId: string) =>
  sqlValue(
    `select coalesce(string_agg(status || ' ' || total, ',' order by seq), '') from platform.order_charges where order_id = '${orderId}' and kind = 'staff_charge';`,
  );

/** The invariants of the ledger, as lines: [] when all hold. */
export const broken = (tenant: TestTenant) => brokenInvariants(tenant);

export const run = (statement: string) => {
  const got = sql(statement);
  if (got.failed) throw new Error(got.failed);
  return got.out;
};
