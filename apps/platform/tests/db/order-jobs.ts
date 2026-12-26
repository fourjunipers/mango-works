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
import { gear } from "./rental-changes";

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

export type OutOrder = {
  orderId: string;
  /** The vehicles' rentals, in the order the bikes were made. */
  rentalIds: string[];
  /** The helmet's rental (an extra of the first bike), when asked for. */
  extraId?: string;
};

/**
 * One order of `count` vehicles (and, with `extra`, a helmet with the
 * first), all picked up now, each vehicle's rental then given the booked
 * end `endsAt` (the helmet's too: an extra ends with its vehicle).
 */
export async function outOrder(
  tenant: TestTenant,
  count: number,
  endsAt: Date,
  customerId: string | null,
  options: { extra?: boolean } = {},
): Promise<OutOrder> {
  const bikes = [];
  for (let i = 0; i < count; i++) bikes.push(await vehicle(tenant));
  const helmet = options.extra ? await gear(tenant) : null;
  const from = minutes(-30);
  const to = minutes(60);
  const booked = await order(
    tenant,
    [
      ...bikes.map((b) => ({ product: b.id, from, to, unit: b.units[0] })),
      ...(helmet
        ? [{ product: helmet, from, to, parent: 0, type: "gear" as const }]
        : []),
    ],
    { customer: customerId ?? (await customerWith(tenant, { email: null })) },
  );
  const picked = await answer(
    pickUp(tenant.members.staff.db, tenant, booked.orderId),
  );
  if (!picked.ok) throw new Error(JSON.stringify(picked));
  const done = sql(
    `update platform.rentals set ends_at = ${ts(endsAt)} where order_id = '${booked.orderId}';`,
  );
  if (done.failed) throw new Error(done.failed);
  return {
    orderId: booked.orderId,
    rentalIds: booked.rentalIds.slice(0, count),
    ...(helmet ? { extraId: booked.rentalIds[count] } : {}),
  };
}

/** A rental given back without a return call: its reservations returned. */
export function markReturned(rentalId: string) {
  const done = sql(
    `update platform.reservations set state = 'returned' where rental_id = '${rentalId}';`,
  );
  if (done.failed) throw new Error(done.failed);
}

/** The rental ids an outbox row lists, sorted. */
export const listed = (row: OutboxRow) =>
  ((row.payload.rentals as { rental_id: string }[] | undefined) ?? [])
    .map((r) => r.rental_id)
    .sort();

/**
 * Runs `fn` with one of the local stack's pg_cron jobs paused, and starts
 * it again after (even when `fn` throws). For a test that must say which
 * call settles an order: the stack runs the close job every five minutes,
 * and one firing between a test's set-up and its call would settle the
 * order first. Production keeps every job running; this only fixes when
 * the scheduled run may come in a test. Does nothing where pg_cron is not
 * installed.
 */
export async function withJobPaused<T>(
  jobname: string,
  fn: () => Promise<T>,
): Promise<T> {
  const toggle = (active: boolean) => {
    const done = sql(`
      do $$
      begin
        if to_regclass('cron.job') is not null then
          perform cron.alter_job(j.jobid, active => ${active})
          from cron.job j where j.jobname = '${jobname}';
        end if;
      end $$;`);
    if (done.failed) throw new Error(done.failed);
  };
  toggle(false);
  try {
    return await fn();
  } finally {
    toggle(true);
  }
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

/**
 * The queue job, and then Send pressed for every late rental there is at
 * `now` whose customer has an address: what the job itself did until
 * 20270101004070. For tests of the outbox that need a customer's message at a
 * time of their own; a real press is in order-mails.test.ts.
 */
export async function queueAndPress(
  tenant: TestTenant,
  now: Date,
): Promise<QueueAnswer> {
  const done = await queueDue(tenant, now);
  if (!done.ran) return done;
  const pressed = json<Pick<QueueAnswer, "end_of_rental" | "overdue_customer">>(`
    with pressed as (
      insert into platform.notification_outbox
        (tenant_id, kind, dedupe_key, payload, recipient, customer_id, due_at, stale_after)
      select '${tenant.id}', l.kind, l.key, l.payload, 'customer', c.id, ${ts(now)}, l.stale_after
      from platform_private.late_mails_core('${tenant.id}', null, ${ts(now)}) l
      join platform.orders o on o.id = l.order_id
      join platform.customers c on c.id = o.customer_id
      where c.email is not null and c.archived_at is null
      order by l.order_id, l.key
      on conflict (tenant_id, dedupe_key) do nothing
      returning kind)
    select json_build_object('end_of_rental', count(*) filter (where kind = 'end_of_rental'),
      'overdue_customer', count(*) filter (where kind = 'overdue_customer')) from pressed;`);
  return { ...done, ...pressed };
}
