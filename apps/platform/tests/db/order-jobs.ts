/**
 * Shared by the jobs tests (Phase 3, stage 8; migration
 * 20261205000100_platform_order_jobs): the jobs run as the database runs
 * them (the superuser, as pg_cron does), one shop at a time, and the scenes
 * they act on.
 *
 * The local stack schedules the same jobs with pg_cron, every few minutes,
 * for every shop. So a test never counts on being the only runner: times it
 * cares about are in 2035 (pg_cron's now() never reaches them), the queue's
 * one-runner lock is asked for again when a scheduled run holds it, and
 * close-job tests check the order, not the job's counts alone.
 */
import { exactlyOne } from "@mango/db/rows";
import { serviceClient, sql, type TestTenant } from "./helpers";
import {
  answer,
  minutes,
  name,
  order,
  pickUp,
  vehicle,
  type Booked,
} from "./order-status";

export const service = serviceClient();

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A timestamptz literal. */
export const ts = (d: Date) => `'${d.toISOString()}'::timestamptz`;

function json<T>(statement: string): T {
  const { out, failed } = sql(statement);
  if (failed) throw new Error(failed);
  // One value: the last statement's. json_agg() spreads an array over
  // several lines, so a multi-line answer is read whole.
  const last = out.split("\n").pop()!;
  try {
    return JSON.parse(last) as T;
  } catch {
    return JSON.parse(out) as T;
  }
}

export type QueueAnswer = {
  ran: boolean;
  reason?: string;
  end_of_rental?: number;
  overdue_staff?: number;
  overdue_customer?: number;
};

/** queue_due_messages(p_now) for one shop, asked again while pg_cron's run holds the lock. */
export async function queueDue(
  tenant: TestTenant,
  now: Date,
): Promise<QueueAnswer> {
  for (let i = 0; ; i++) {
    const done = json<QueueAnswer>(
      `select platform_private.queue_due_messages(${ts(now)}, '${tenant.id}');`,
    );
    if (done.ran || i >= 50) return done;
    await pause(100);
  }
}

export type CloseAnswer = { closed: number; skipped: number; waiting: number };

export const closeHolds = (tenant: TestTenant) =>
  json<CloseAnswer>(
    `select platform_private.close_expired_holds_on_orders(500, '${tenant.id}');`,
  );

export type ArchiveAnswer = {
  archived: number;
  skipped: number;
  not_ready: number;
  refused: Record<string, number>;
};

export const archiveSettled = (tenant: TestTenant, now: Date) =>
  json<ArchiveAnswer>(
    `select platform_private.archive_settled_orders(${ts(now)}, 500, '${tenant.id}');`,
  );

/** The hold sweep, as pg_cron runs it, for one shop. */
export const sweep = (tenant: TestTenant) => {
  const done = sql(
    `select platform_private.release_expired_holds(now(), '${tenant.id}');`,
  );
  if (done.failed) throw new Error(done.failed);
};

export type OutboxRow = {
  id: number;
  kind: string;
  channel: string;
  recipient: string;
  customer_id: string | null;
  dedupe_key: string;
  payload: Record<string, unknown>;
  status: string;
  held_reason: string | null;
  due_at: string;
  stale_after: string | null;
  attempts: number;
  next_attempt_at: string | null;
  last_error: string | null;
};

/** The shop's outbox rows, oldest first. */
export function outbox(tenant: TestTenant, kind?: string): OutboxRow[] {
  return json<OutboxRow[] | null>(`
    select coalesce(json_agg(x order by x.id), '[]') from (
      select id, kind, channel, recipient, customer_id, dedupe_key, payload, status,
        held_reason, due_at, stale_after, attempts, next_attempt_at, last_error
      from platform.notification_outbox
      where tenant_id = '${tenant.id}' ${kind ? `and kind = '${kind}'` : ""}
    ) x;`)!;
}

/** A customer, with an email address and a language when given. */
export async function customerWith(
  tenant: TestTenant,
  values: { email?: string | null; language?: string | null } = {},
): Promise<string> {
  const made = await exactlyOne(
    service
      .from("customers")
      .insert({
        tenant_id: tenant.id,
        full_name: name("Customer"),
        email: values.email === undefined ? null : values.email,
        language: values.language ?? null,
      })
      .select("id"),
  );
  if (made.error) throw new Error(made.error.message);
  return made.data.id;
}

export type OutRental = Booked & { plate: string; productName: string };

/**
 * One vehicle picked up now, its rental then given the booked end `endsAt`
 * (the rentals' end is what the jobs read; the block is left as booked).
 */
export async function outUntil(
  tenant: TestTenant,
  endsAt: Date,
  customerId: string | null,
  charge?: number,
): Promise<OutRental> {
  const bike = await vehicle(tenant);
  const booked = await order(
    tenant,
    [
      {
        product: bike.id,
        from: minutes(-30),
        to: minutes(60),
        unit: bike.units[0],
      },
    ],
    {
      // A pickup needs a customer: null means one with no address.
      customer: customerId ?? (await customerWith(tenant, { email: null })),
      ...(charge !== undefined ? { charge } : {}),
    },
  );
  const picked = await answer(
    pickUp(tenant.members.staff.db, tenant, booked.orderId),
  );
  if (!picked.ok) throw new Error(JSON.stringify(picked));
  const facts = sql(`
    update platform.rentals set ends_at = ${ts(endsAt)} where id = '${booked.rentalIds[0]}';
    select u.plate || '|' || p.name from platform.units u join platform.products p on p.id = u.product_id
    where u.id = '${bike.units[0]}';`);
  if (facts.failed) throw new Error(facts.failed);
  const [plate, productName] = facts.out.split("\n").pop()!.split("|");
  return { ...booked, plate: plate!, productName: productName! };
}

/** Sets shop columns directly (as the database's owner). */
export function setShop(tenant: TestTenant, set: string) {
  const done = sql(
    `update platform.tenants set ${set} where id = '${tenant.id}';`,
  );
  if (done.failed) throw new Error(done.failed);
}

/** The audit actions written for an order, in order. */
export const auditActions = (orderId: string) =>
  sql(
    `select coalesce(string_agg(action, ',' order by at, id), '') from platform.audit_events where entity = 'bookings' and entity_id = '${orderId}';`,
  ).out;

/** A plain picture of an order's reservations and blocks, to compare before and after. */
export const stockPicture = (orderId: string) =>
  sql(`
    select coalesce(string_agg(r.id || ':' || r.state || ':' || r.updated_at || ':' ||
      (select count(*) from platform.unit_blocks b where b.reservation_id = r.id), ',' order by r.id), '')
    from platform.reservations r where r.booking_id = '${orderId}';`).out;
