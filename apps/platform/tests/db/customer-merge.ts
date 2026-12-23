/**
 * Shared by the customer-merge tests (customer profiles, PR 4; migration
 * 20270101002700): the call, a customer, a coupon, a session of its own for
 * a race, and what a shop's money rows are, byte for byte.
 */
import {
  closedGate,
  type Db,
  holding,
  seenWaitingForLock,
  sqlBackground,
  sqlValue,
  stillHolding,
  type TestTenant,
} from "./helpers";
import { name, service } from "./order-status";

export const THAILAND = {
  country: "TH",
  currency: "THB",
  locale: "th-TH",
  timezone: "Asia/Bangkok",
};
export const baht = (n: number) => n * 100;

export type Fields = Record<string, unknown>;
export type Row = Fields & { id: string; updated_at: string };
export type Merged = Fields & { ok: boolean; reason?: string };
export type Called = {
  data: Merged | null;
  error: { code?: string; message?: string } | null;
};

/** A customer written by the server. */
export async function person(shop: TestTenant, fields: Fields = {}): Promise<string> {
  const made = await service
    .from("customers")
    .insert({ tenant_id: shop.id, full_name: name("Person"), ...fields } as never)
    .select("id");
  if (made.error) throw new Error(made.error.message);
  return (made.data as unknown as { id: string }[])[0].id;
}

export async function rowOf(id: string): Promise<Row> {
  const found = await service.from("customers").select("*").eq("id", id);
  if (found.error) throw new Error(found.error.message);
  return found.data[0] as unknown as Row;
}

/** The request the screen sends: both rows' updated_at as they are now. */
export async function mergeRequest(keep: string, merge: string, more: Fields = {}): Promise<Fields> {
  return {
    keep_id: keep,
    merge_id: merge,
    keep_updated_at: (await rowOf(keep)).updated_at,
    merge_updated_at: (await rowOf(merge)).updated_at,
    accept_lost: true,
    ...more,
  };
}

export async function callMerge(db: Db, shop: TestTenant, request: unknown): Promise<Called> {
  const { data, error } = await db.rpc(
    "merge_customers" as never,
    { p_tenant_id: shop.id, p_request: request } as never,
  );
  return { data: data as Merged | null, error };
}

/** Merges `merge` into `keep`, as the owner, and answers. */
export async function mergeInto(
  shop: TestTenant,
  keep: string,
  merge: string,
  more: Fields = {},
  db: Db = shop.members.owner.db,
): Promise<Merged> {
  const called = await callMerge(db, shop, await mergeRequest(keep, merge, more));
  if (called.error) throw new Error(`${called.error.code} ${called.error.message}`);
  return called.data!;
}

// ------------------------------------------------------------------- coupons

export async function acceptCoupons(shop: TestTenant) {
  const { error } = await shop.members.owner.db.rpc("save_pricing_settings", {
    p_tenant_id: shop.id,
    p_settings: { coupons_enabled: true } as never,
  });
  if (error) throw new Error(error.message);
}

let codes = 0;
/** ฿300 off, once for each customer unless `over` says otherwise. */
export async function onceEach(shop: TestTenant, over: Fields = {}): Promise<string> {
  const { data, error } = await shop.members.owner.db.rpc("save_coupon", {
    p_tenant_id: shop.id,
    p_coupon: {
      code: `MERGE${Math.random().toString(36).slice(2, 7).toUpperCase()}${++codes}`,
      kind: "fixed",
      amount: String(baht(300)),
      max_uses_per_customer: 1,
      ...over,
    } as never,
  });
  if (error) throw new Error(error.message);
  return (data as unknown as { id: string }).id;
}

/** The live and released uses that name a customer: "coupon booking live|released". */
export const usesOf = (customerId: string) =>
  sqlValue(
    `select coalesce(string_agg(booking_id || case when released_at is null then ' live' else ' released' end, ',' order by booking_id, id), '') from platform.coupon_redemptions where customer_id = '${customerId}';`,
  );

/** The customer an order names. */
export const customerOf = (orderId: string) =>
  sqlValue(`select coalesce(customer_id::text, '') from platform.orders where id = '${orderId}';`);

/** How many orders name a customer. */
export const ordersOf = (customerId: string) =>
  Number(sqlValue(`select count(*) from platform.orders where customer_id = '${customerId}';`));

/**
 * The shop's money, byte for byte: the md5 of every payment, allocation,
 * charge and charge line as text, updated_at and all.
 */
export const moneyRows = (shop: TestTenant) =>
  sqlValue(
    ["payments", "payment_allocations", "order_charges", "order_lines"]
      .map(
        (t) =>
          `select '${t} ' || count(*) || ' ' || coalesce(md5(string_agg(x::text, E'\\n' order by x::text collate "C")), '') from platform.${t} x where tenant_id = '${shop.id}';`,
      )
      .join("\n"),
  );

// --------------------------------------------------------------------- races

export type Ran = { out: string; failed: string };
export const json = (value: unknown) => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`;

export const mergeSql = (shop: TestTenant, request: Fields) =>
  `platform.merge_customers('${shop.id}', ${json(request)})`;

/**
 * `call` as a member (or, with null, as the database itself) in a session of
 * its own. `marker` is found in its statement; `hold` runs after the call,
 * inside the transaction: a gate's wait keeps every lock in hand.
 */
export function inSession(
  userId: string | null,
  call: string,
  marker: string,
  hold = "",
): Promise<Ran> {
  const claims = JSON.stringify({ sub: userId, role: "authenticated" });
  return sqlBackground(
    [
      "begin;",
      userId ? `select set_config('request.jwt.claims', '${claims}', true);` : "",
      // A function's call, or a statement written out.
      /^(delete|select) /.test(call)
        ? `${call} /* ${marker} */;`
        : `select ${call}::text /* ${marker} */;`,
      hold,
      "commit;",
    ].join("\n"),
  );
}

/** What the session's function answered. */
export function answered(ran: Ran): Merged {
  if (ran.failed) throw new Error(`The session failed: ${ran.failed}`);
  for (const line of ran.out.split("\n").reverse()) {
    if (!line.startsWith("{")) continue;
    const parsed = JSON.parse(line) as Merged;
    if (!("sub" in parsed)) return parsed;
  }
  throw new Error(`No answer in: ${ran.out}`);
}

let races = 0;
const race = Math.random().toString(36).slice(2, 8);

/**
 * `call` in a session of its own, done and held at a gate with its
 * transaction open and every lock in hand. `finish` checks it is still
 * there, lets it commit, and gives back what it ran.
 */
export async function holdAfter(userId: string | null, call: string, then = "") {
  const id = `cm-${race}-${++races}`;
  const gate = await closedGate();
  const run = inSession(userId, call, `${id}-first`, `${then}\n${gate.wait(`${id}-gate`)}`);
  await holding(`${id}-gate`, run);
  return {
    async finish(): Promise<Ran> {
      await stillHolding(`${id}-gate`);
      await gate.open();
      return run;
    },
  };
}

/** `call`, and `then` after it, in a session of its own, seen waiting for a lock at `call`. */
export async function waits(userId: string | null, call: string, then = "") {
  const marker = `cm-${race}-${++races}-second`;
  const run = inSession(userId, call, marker, then);
  await seenWaitingForLock(marker);
  return { run, marker };
}

/**
 * `call` in a session of its own, which must end without waiting for
 * anybody: a wait would last until the function's 6-second lock timeout,
 * and the merge would then answer the same try_again.
 */
export async function runs(userId: string | null, call: string): Promise<Ran> {
  const started = performance.now();
  const ran = await inSession(userId, call, `cm-${race}-${++races}-free`);
  const took = performance.now() - started;
  if (took > 5_000) throw new Error(`It waited: ${Math.round(took)} ms, ${ran.failed || ran.out}`);
  return ran;
}

/** A row held by a third session until `release`. */
export async function holdRow(statement: string) {
  const id = `cm-${race}-${++races}-row`;
  const gate = await closedGate();
  const run = sqlBackground(["begin;", statement, gate.wait(id), "commit;"].join("\n"));
  await holding(id, run);
  return {
    async release() {
      await stillHolding(id);
      await gate.open();
      const { failed } = await run;
      if (failed) throw new Error(failed);
    },
  };
}
