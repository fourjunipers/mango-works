/**
 * Shared by the sales tests (merge 1 of the sales plan, migration
 * 20270101003000_platform_sales_moves): what platform_private.sales_moves()
 * says of a shop, and ledger rows on a day the test chooses.
 *
 * All amounts are satang. Every ledger row is written by the ledger's own
 * functions, called as the server (which may date a row). A write-off and a
 * cancel are always dated now by the database, so dated() moves the rows an
 * act wrote to the day the test wants, as the database's owner with the row
 * triggers off, in the test's own shop.
 */
import { expect } from "vitest";
import {
  createTenant,
  type Db,
  serviceClient,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { type Answer, ledger, taken } from "./ledger";

export const THB = {
  country: "TH",
  currency: "THB",
  locale: "th-TH",
  timezone: "Asia/Bangkok",
};
export const satang = (baht: number) => Math.round(baht * 100);

export type Move = {
  payment_id: string;
  order_id: string;
  day: string;
  location_id: string;
  at: string;
  entered_at: string;
  line: string;
  method: string | null;
  sales: number;
  deposits: number;
  credit_kept: number;
  tax_withheld: number;
  vat: number;
  who: string | null;
};

const literal = (value: string | null | undefined) =>
  value == null ? "null" : `'${value}'`;

/** sales_moves() as it is called, for a shop's id. */
export const movesCall = (
  tenantId: string,
  from = "-infinity",
  to = "infinity",
  location: string | null = null,
) =>
  `platform_private.sales_moves('${tenantId}', '${from}', '${to}', ${literal(location)})`;

export function moves(
  tenant: TestTenant,
  from?: string,
  to?: string,
  location?: string | null,
): Move[] {
  return JSON.parse(
    sqlValue(
      `select coalesce(jsonb_agg(to_jsonb(m) order by m.at, m.entered_at, m.payment_id), '[]')
       from ${movesCall(tenant.id, from, to, location)} m;`,
    ),
  ) as Move[];
}

export type Figures = {
  sales: number;
  deposits: number;
  credit_kept: number;
  tax_withheld: number;
  vat: number;
};
const COLUMNS = [
  "sales",
  "deposits",
  "credit_kept",
  "tax_withheld",
  "vat",
] as const;

/** The five columns added up. */
export function sums(rows: Move[]): Figures {
  const out = {
    sales: 0,
    deposits: 0,
    credit_kept: 0,
    tax_withheld: 0,
    vat: 0,
  };
  for (const row of rows) for (const c of COLUMNS) out[c] += row[c];
  return out;
}

/** An order's figures day by day, those that are not 0; a day of zeros is {}. */
export function byDay(rows: Move[]): Record<string, Partial<Figures>> {
  const out: Record<string, Partial<Figures>> = {};
  for (const day of [...new Set(rows.map((r) => r.day))].sort()) {
    const all = sums(rows.filter((r) => r.day === day));
    out[day] = Object.fromEntries(
      COLUMNS.filter((c) => all[c] !== 0).map((c) => [c, all[c]]),
    );
  }
  return out;
}

/** Midday in Bangkok, on a day written as 2025-12-22. */
export const noon = (day: string) => `${day}T12:00:00+07:00`;

const server = serviceClient();

/** What the server records, dated `at`. */
export const asServer = {
  pay: async (
    tenant: TestTenant,
    order_id: string,
    amount: number,
    at: string,
    more: Record<string, unknown> = {},
  ) =>
    taken(
      await ledger(server, "record_payment", tenant, {
        order_id,
        amount,
        method: "cash",
        source: "system",
        received_at: at,
        ...more,
      }),
    ).payment_id,
  refund: async (
    tenant: TestTenant,
    order_id: string,
    amount: number,
    at: string,
    more: Record<string, unknown> = {},
  ) =>
    taken(
      await ledger(server, "record_refund", tenant, {
        order_id,
        amount,
        method: "cash",
        source: "system",
        received_at: at,
        ...more,
      }),
    ).payment_id,
  /** deposit_in, deposit_out, deposit_hold, deposit_release, deposit_capture. */
  deposit: async (
    tenant: TestTenant,
    order_id: string,
    kind: string,
    amount: number,
    at: string,
    more: Record<string, unknown> = {},
  ): Promise<Answer & { payment_id: string }> =>
    taken(
      await ledger(server, "record_deposit", tenant, {
        order_id,
        kind,
        amount,
        source: "system",
        received_at: at,
        ...(["deposit_in", "deposit_out"].includes(kind)
          ? { method: "cash" }
          : {}),
        ...(kind === "deposit_hold" ? { method: "card" } : {}),
        ...more,
      }),
    ),
  chargeback: async (
    tenant: TestTenant,
    order_id: string,
    payment_id: string,
    at: string,
    more: Record<string, unknown> = {},
  ) =>
    taken(
      await ledger(server, "record_chargeback", tenant, {
        order_id,
        payment_id,
        source: "provider",
        received_at: at,
        ...more,
      }),
    ).payment_id,
  reverse: async (
    tenant: TestTenant,
    order_id: string,
    reverses_payment_id: string,
    at: string,
  ) =>
    taken(
      await ledger(server, "record_reversal", tenant, {
        order_id,
        reverses_payment_id,
        source: "provider",
        received_at: at,
      }),
    ).payment_id,
};

/** SQL as the database's owner with the row triggers and keys off. */
export function byHand(statements: string): void {
  sqlValue(`
    begin;
    set local session_replication_role = replica;
    ${statements}
    commit;`);
}

/** Runs `act`, then dates every ledger row it wrote on the order `at`. */
export async function dated<T>(
  orderId: string,
  at: string,
  act: () => Promise<T>,
): Promise<T> {
  const before = sqlValue(
    `select coalesce(string_agg(quote_literal(id), ','), 'null') from platform.payments where order_id = '${orderId}';`,
  );
  const answer = await act();
  byHand(
    `update platform.payments set received_at = '${at}'
     where order_id = '${orderId}' and (id in (${before})) is not true;`,
  );
  return answer;
}

type OrderFunction =
  | "write_off_credit"
  | "cancel_order"
  | "restore_order"
  | "unreserve_order"
  | "reserve_order";

/** An order call as the owner; it must be taken. */
export async function ownerDoes(
  tenant: TestTenant,
  fn: OrderFunction,
  orderId: string,
): Promise<void> {
  const { data, error } = await tenant.members.owner.db.rpc(
    fn as never,
    { p_tenant_id: tenant.id, p_order_id: orderId } as never,
  );
  if (error) throw new Error(`${fn}: ${error.message}`);
  expect(data, fn).toMatchObject({ ok: true });
}

export const salesShop = (label: string) => createTenant(label, THB);

/** Another location of the shop. */
export const addLocation = (
  tenant: TestTenant,
  name: string,
  timezone: string,
): string =>
  sqlValue(
    `insert into platform.locations (tenant_id, name, timezone)
     values ('${tenant.id}', '${name}', '${timezone}') returning id;`,
  ).split("\n")[0];

/** A rental of the order at a place: what decides where its money belongs. */
export function rentalAt(
  tenant: TestTenant,
  orderId: string,
  locationId: string,
  position = 0,
): void {
  byHand(`
    insert into platform.rentals (tenant_id, order_id, product_id, product_type, location_id,
      quantity, starts_at, ends_at, status, position)
    values ('${tenant.id}', '${orderId}', gen_random_uuid(), 'vehicle', '${locationId}', 1,
      '2025-12-01T03:00:00Z', '2025-12-02T03:00:00Z', 'booked', ${position});`);
}

export type Totals = {
  from: string;
  to: string;
  rows: number;
  sales: number;
  vat: number;
  before_vat: number;
  orders_paid: number;
  deposits: number;
  credit_kept: number;
  tax_withheld: number;
};
export type Summary = {
  ok: true;
  currency: string;
  filters: {
    location_id: string | null;
    method: string | null;
    recorded_by: string | null;
  };
  filtered: boolean;
  totals: Totals;
  compare: Totals;
  change: number;
  by_method: {
    method: string;
    received: number;
    refunded: number;
    undone: number;
    net: number;
  }[];
  kept: { from_deposits: number; from_holds: number };
  bank: { taken_back: number; returned: number; net: number };
  deposits: {
    taken: number;
    given_back: number;
    undone: number;
    returned: number;
    kept: number;
    by_method: { method: string; taken: number; given_back: number; undone: number }[];
  };
  by_day: { day: string; rows: number; sales: number; vat: number }[];
  by_month: { month: string; rows: number; sales: number; vat: number }[];
};

/** Two periods as the app will send them. */
export const dates = (
  from: string,
  to: string,
  compareFrom: string,
  compareTo: string,
) => ({
  from,
  to,
  compare_from: compareFrom,
  compare_to: compareTo,
});

/** sales_summary() through the API, as one of the shop's people. */
export async function summary(
  tenant: TestTenant,
  filters: Record<string, unknown>,
  client: Db = tenant.members.owner.db,
) {
  const { data, error } = await client.rpc(
    "sales_summary" as never,
    { p_tenant_id: tenant.id, p_filters: filters } as never,
  );
  return {
    data: data as unknown as Summary,
    error: error as { code: string; message: string } | null,
  };
}

/** The same; it must have answered. */
export async function summed(
  tenant: TestTenant,
  filters: Record<string, unknown>,
  client?: Db,
): Promise<Summary> {
  const { data, error } = await summary(tenant, filters, client);
  if (error) throw new Error(`${error.code} ${error.message}`);
  expect(data).toMatchObject({ ok: true });
  return data;
}

export type SalesRow = Figures & {
  payment_id: string;
  order_id: string;
  order_number: number;
  customer_id: string | null;
  customer_name: string | null;
  at: string;
  day: string;
  location_id: string;
  location_name: string;
  timezone: string;
  entered_at: string;
  entered_day: string;
  line: string;
  method: string | null;
  is_sale: boolean;
  amount: number;
  before_vat: number;
  recorded_by: string | null;
  recorded_by_name: string | null;
  extra_charges: { reason: string; amount: number }[];
};
export type Cursor = { at: string; id: string };

/** One page of sales_rows() through the API, as the owner. */
export async function salesRows(
  tenant: TestTenant,
  filters: Record<string, unknown>,
  cursor: Cursor | null = null,
  limit = 50,
) {
  const { data, error } = await tenant.members.owner.db.rpc(
    "sales_rows" as never,
    {
      p_tenant_id: tenant.id,
      p_filters: filters,
      p_cursor: cursor,
      p_limit: limit,
    } as never,
  );
  if (error) throw new Error(`${error.code} ${error.message}`);
  expect(data).toMatchObject({ ok: true });
  return data as unknown as { ok: true; rows: SalesRow[]; next: Cursor | null };
}

/** Every page, one after another, as the CSV reads them. */
export async function rowsOf(
  tenant: TestTenant,
  filters: Record<string, unknown>,
  limit = 1000,
): Promise<{ rows: SalesRow[]; pages: number }> {
  const rows: SalesRow[] = [];
  let next: Cursor | null = null;
  let pages = 0;
  do {
    const page = await salesRows(tenant, filters, next, limit);
    rows.push(...page.rows);
    next = page.next;
    if (++pages > 1000) throw new Error("The pages do not end");
  } while (next);
  return { rows, pages };
}

export type Owed = {
  order_id: string;
  order_number: number;
  status: string;
  customer_id: string | null;
  customer_name: string | null;
  location_id: string;
  location_name: string;
  due_now: number;
  due_since: string | null;
  due_later: number;
  next_due: string | null;
  credit: number;
  deposits_held: number;
};
type OwedSums = Record<
  "due_now" | "due_later" | "credit" | "deposits_held",
  number
>;
export type MoneyOwed = {
  ok: boolean;
  reason?: string;
  currency: string;
  as_of: string;
  filters: { location_id: string | null };
  totals: OwedSums;
  orders: OwedSums;
  page: number;
  page_size: number;
  total: number;
  rows: Owed[];
};

/** A report's function as a member calls it, through the API. */
export async function report<T>(
  db: Db,
  fn: string,
  tenant: TestTenant,
  p_filters: unknown,
) {
  return (await db.rpc(
    fn as never,
    { p_tenant_id: tenant.id, p_filters } as never,
  )) as unknown as {
    data: (T & { ok: boolean; reason?: string }) | null;
    error: { code: string; message: string } | null;
  };
}

/** money_owed() as the owner. */
export async function moneyOwed(
  tenant: TestTenant,
  filters: Record<string, unknown> = {},
): Promise<MoneyOwed> {
  const { data, error } = await report<MoneyOwed>(
    tenant.members.owner.db,
    "money_owed",
    tenant,
    filters,
  );
  if (error) throw new Error(`${error.code} ${error.message}`);
  expect(data).toMatchObject({ ok: true });
  return data!;
}
