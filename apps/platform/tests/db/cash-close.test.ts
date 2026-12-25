/**
 * Cash close 1: the tables, the one definition of "a cash movement", and
 * cash paid out (migration 20270101001500_platform_cash_close_tables).
 *
 *  - platform_private.cash_moves() says which ledger rows and expenses move
 *    cash, into which of five buckets, on which day and at which location.
 *    Revenue (cash_in, cash_refunds) and deposits (deposit_cash_in,
 *    deposit_cash_out) never mix. A reversal and a withholding move nothing.
 *  - A movement's day is decided in one place,
 *    platform_private.cash_business_date(): the calendar date of its time
 *    in the location's zone.
 *  - Cash paid out is recorded by owner, manager and staff and voided by
 *    owner or manager only, once, until a close has counted it.
 *  - The three tables are append-only but for one change each, for every
 *    role, the service role and the database's owner.
 *
 * The close itself is in cash-close-money.test.ts. A case here that needs a
 * movement counted goes through close_cash() and reopen_cash_close(). Only
 * the cases that hold a table to its own rules write a close or an item by
 * hand, as the database's owner: the functions would never send such a row.
 *
 * Its own shops; every ledger row is dated on fixed days in January 2027
 * (Asia/Bangkok, UTC+7) or on the fixed days named in the case.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  createTenant,
  deleteTenant,
  orderWithRental,
  serviceClient,
  sql,
  sqlAs,
  sqlValue,
  type Db,
  type TestTenant,
} from "./helpers";
import { addCharge, ledger, makeOrder, taken } from "./ledger";
import {
  closeRequest,
  jan,
  middayZone,
  onFixedDay,
  type CloseAnswer,
  type Preview,
} from "./cash-clock";
import { exactlyOne } from "@mango/db/rows";

// The Settings action as one shop's owner: its session and its client are
// set by the case. Everything else in it is the real thing.
const signedIn = vi.hoisted(() => ({
  db: null as unknown,
  membership: null as unknown,
}));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => signedIn.db,
}));
vi.mock("@/lib/session", () => ({
  requireMembership: async () => ({ membership: signedIn.membership }),
}));
vi.mock("next/cache", () => ({ revalidatePath: () => {} }));

let bangkok: TestTenant;
let other: TestTenant;
const service = serviceClient();
const tag = Math.random().toString(36).slice(2, 8);

/** Baht to satang. */
const thb = (baht: number) => Math.round(baht * 100);

const BANGKOK = {
  country: "TH",
  currency: "THB",
  locale: "th-TH",
  timezone: "Asia/Bangkok",
};

beforeAll(async () => {
  [bangkok, other] = await Promise.all([
    createTenant(`cash-${tag}`, BANGKOK),
    createTenant(`cash-b-${tag}`, BANGKOK),
  ]);
}, 180_000);

afterAll(async () => {
  await Promise.all([bangkok, other].map(deleteTenant));
}, 180_000);

// ------------------------------------------------------------------ helpers

type Move = {
  source: string;
  id: string;
  business_date: string;
  bucket: string;
  amount: number;
  at: string;
  entered_at: string;
  order_id: string | null;
  who: string | null;
};

/**
 * cash_moves() of a location, as the database's owner (it is granted to
 * nobody): every movement unless `uncounted`, and only those entered at or
 * after `since` (an SQL expression) when one is given.
 */
function moves(
  tenant: TestTenant,
  locationId = tenant.locationId,
  uncounted = false,
  since = "null",
): Move[] {
  const out = sqlValue(
    `select coalesce(json_agg(m order by m.at, m.id), '[]'::json)
     from platform_private.cash_moves('${tenant.id}', '${locationId}', ${uncounted}, ${since}) m;`,
  );
  return JSON.parse(out) as Move[];
}

/** The same, for the rows of these orders only: [bucket, amount] in time order. */
const movesOf = (tenant: TestTenant, orders: string[], locationId?: string) =>
  moves(tenant, locationId)
    .filter((m) => m.order_id !== null && orders.includes(m.order_id))
    .map((m) => [m.bucket, m.amount] as const);

/** The server's ledger call, dated. */
const server = async (
  fn: "record_payment" | "record_refund" | "record_deposit",
  tenant: TestTenant,
  request: Record<string, unknown>,
) =>
  taken(
    await ledger(service, fn, tenant, {
      source: "system",
      received_at: "2027-01-04T03:00:00Z",
      ...request,
    }),
  );

type ExpenseAnswer = {
  ok: boolean;
  reason?: string;
  repeat?: boolean;
  expense_id?: string;
  at?: string;
  business_date?: string;
};

/** record_cash_expense() as `db`, with a key unless the case sends its own. */
async function record(
  db: Db,
  expense: Record<string, unknown>,
  tenant: TestTenant = bangkok,
) {
  const { data, error } = await db.rpc("record_cash_expense", {
    p_tenant_id: tenant.id,
    p_expense: {
      location_id: tenant.locationId,
      amount: thb(250),
      category: "fuel",
      description: "Fuel for the delivery bike",
      idempotency_key: randomUUID(),
      ...expense,
    },
  });
  return { answer: data as ExpenseAnswer | null, error };
}

/** The same, expecting it saved. */
async function recorded(db: Db, expense: Record<string, unknown> = {}) {
  const { answer, error } = await record(db, expense);
  expect(error).toBeNull();
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  return answer as ExpenseAnswer & { expense_id: string };
}

async function voidExpense(
  db: Db,
  expenseId: string,
  reason: string | null = "Typed twice",
  tenant: TestTenant = bangkok,
) {
  const { data, error } = await db.rpc("void_cash_expense", {
    p_tenant_id: tenant.id,
    p_expense_id: expenseId,
    p_reason: reason as string,
  });
  return {
    answer: data as { ok: boolean; reason?: string } | null,
    error,
  };
}

const expenseRow = async (id: string) => {
  const { data, error } = await exactlyOne(
    service.from("cash_expenses").select("*").eq("id", id),
  );
  if (error) throw error;
  return data;
};

/**
 * A close row written by hand as the database's owner, with figures that
 * satisfy the table's checks unless the case overrides them. Answers its id,
 * or the error psql gave.
 */
function insertClose(
  tenant: TestTenant,
  values: Record<string, string | number | null> = {},
): { id: string; failed: string } {
  const id = randomUUID();
  const row: Record<string, string | number | null> = {
    id,
    tenant_id: tenant.id,
    location_id: tenant.locationId,
    business_date: "2027-01-04",
    timezone: "Asia/Bangkok",
    currency: tenant.currency,
    opening_float: 0,
    cash_in: 0,
    cash_refunds: 0,
    cash_paid_out: 0,
    deposit_cash_in: 0,
    deposit_cash_out: 0,
    expected_cash: 0,
    counted_cash: 0,
    difference: 0,
    closed_by: tenant.members.owner.id,
    at: "2027-01-04T13:00:00Z",
    idempotency_key: randomUUID(),
    ...values,
  };
  const columns = Object.keys(row);
  const literal = (v: string | number | null) =>
    v === null
      ? "null"
      : typeof v === "number"
        ? String(v)
        : `'${v.replaceAll("'", "''")}'`;
  const { failed } = sql(
    `insert into platform.cash_closes (${columns.join(", ")})
     values (${columns.map((c) => literal(row[c])).join(", ")});`,
  );
  return { id, failed };
}

let closedPlaces = 0;
/**
 * A new location of `bangkok` where it is about midday, with 250 paid out,
 * closed by its owner through the API on the real clock.
 */
async function closedPlace() {
  const { db } = bangkok.members.owner;
  const made = await exactlyOne(
    service
      .from("locations")
      .insert({
        tenant_id: bangkok.id,
        name: `Closed ${tag} ${++closedPlaces}`,
        timezone: middayZone(),
      })
      .select("id"),
  );
  if (made.error) throw made.error;
  const locationId = made.data.id as string;
  const spent = await recorded(db, { location_id: locationId });
  const shown = await db.rpc("cash_close_preview", {
    p_tenant_id: bangkok.id,
    p_location_id: locationId,
  });
  expect(shown.error).toBeNull();
  const closed = await db.rpc("close_cash", {
    p_tenant_id: bangkok.id,
    p_close: closeRequest(
      shown.data as unknown as Preview,
      locationId,
      thb(750),
      { opening_float: thb(1000) },
    ) as never,
  });
  expect(closed.error).toBeNull();
  const answer = closed.data as unknown as CloseAnswer;
  expect(answer, JSON.stringify(answer)).toMatchObject({ ok: true });
  const item = await exactlyOne(
    service
      .from("cash_close_items")
      .select("id, expense_id")
      .eq("close_id", answer.close_id),
  );
  expect(item.data?.expense_id).toBe(spent.expense_id);
  return { id: answer.close_id, itemId: item.data!.id as string };
}

/** An item written by hand as the database's owner. */
function insertItem(
  tenant: TestTenant,
  closeId: string,
  values: Record<string, string | number | boolean | null>,
): { id: string; failed: string } {
  const id = randomUUID();
  const row: Record<string, string | number | boolean | null> = {
    id,
    tenant_id: tenant.id,
    close_id: closeId,
    business_date: "2027-01-04",
    late: false,
    ...values,
  };
  const columns = Object.keys(row);
  const literal = (v: string | number | boolean | null) =>
    v === null ? "null" : typeof v === "string" ? `'${v}'` : String(v);
  const { failed } = sql(
    `insert into platform.cash_close_items (${columns.join(", ")})
     values (${columns.map((c) => literal(row[c])).join(", ")});`,
  );
  return { id, failed };
}

// --------------------------------------------------------------- what counts

describe("which rows move cash (platform_private.cash_moves)", () => {
  it("a cash payment is cash in; a transfer payment moves nothing; a cash refund is a cash refund whatever its payment's method; a transfer refund of a cash payment moves nothing (E1, E5)", async () => {
    const order = await makeOrder(bangkok);
    const cash = await server("record_payment", bangkok, {
      order_id: order,
      amount: thb(900),
      method: "cash",
    });
    const transfer = await server("record_payment", bangkok, {
      order_id: order,
      amount: thb(2000),
      method: "transfer",
    });
    await server("record_refund", bangkok, {
      order_id: order,
      amount: thb(300),
      method: "cash",
      payment_id: cash.payment_id,
      received_at: "2027-01-04T04:00:00Z",
    });
    await server("record_refund", bangkok, {
      order_id: order,
      amount: thb(200),
      method: "cash",
      payment_id: transfer.payment_id,
      received_at: "2027-01-04T05:00:00Z",
    });
    await server("record_refund", bangkok, {
      order_id: order,
      amount: thb(100),
      method: "transfer",
      payment_id: cash.payment_id,
      received_at: "2027-01-04T06:00:00Z",
    });
    expect(movesOf(bangkok, [order])).toEqual([
      ["cash_in", thb(900)],
      ["cash_refunds", -thb(300)],
      ["cash_refunds", -thb(200)],
    ]);
    // The twin: were the transfer counted as cash, cash in would be 2,900.
    const cashIn = moves(bangkok)
      .filter((m) => m.order_id === order && m.bucket === "cash_in")
      .reduce((sum, m) => sum + m.amount, 0);
    expect(cashIn).toBe(thb(900));
  });

  it("a cash deposit taken and a cash deposit given back are on their own two lines and never in cash in; a kept deposit (the capture and its payment with method deposit) and a deposit by transfer move nothing (E2)", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { kind: "late_return", total: thb(500) });
    const deposit = await server("record_deposit", bangkok, {
      order_id: order,
      kind: "deposit_in",
      amount: thb(3000),
      method: "cash",
    });
    const kept = await server("record_deposit", bangkok, {
      order_id: order,
      kind: "deposit_capture",
      amount: thb(500),
      deposit_source_id: deposit.payment_id,
      received_at: "2027-01-04T04:00:00Z",
    });
    expect(kept.capture_id).toBeTruthy();
    await server("record_deposit", bangkok, {
      order_id: order,
      kind: "deposit_out",
      amount: thb(1500),
      method: "cash",
      deposit_source_id: deposit.payment_id,
      received_at: "2027-01-04T05:00:00Z",
    });
    const byTransfer = await server("record_deposit", bangkok, {
      order_id: order,
      kind: "deposit_in",
      amount: thb(1000),
      method: "transfer",
      received_at: "2027-01-04T06:00:00Z",
    });
    await server("record_deposit", bangkok, {
      order_id: order,
      kind: "deposit_out",
      amount: thb(1000),
      method: "transfer",
      deposit_source_id: byTransfer.payment_id,
      received_at: "2027-01-04T07:00:00Z",
    });
    // The ledger has the capture's payment, with method deposit.
    const rows = await service
      .from("payments")
      .select("kind, method")
      .eq("order_id", order);
    expect(rows.error).toBeNull();
    expect(rows.data!.map((r) => `${r.kind} ${r.method}`).sort()).toEqual(
      [
        "deposit_capture null",
        "deposit_in cash",
        "deposit_in transfer",
        "deposit_out cash",
        "deposit_out transfer",
        "payment deposit",
      ].sort(),
    );
    expect(movesOf(bangkok, [order])).toEqual([
      ["deposit_cash_in", thb(3000)],
      ["deposit_cash_out", -thb(1500)],
    ]);
  });

  it("a refund the ledger wrote as several rows is several movements that add up to the refund", async () => {
    const order = await makeOrder(bangkok);
    await server("record_payment", bangkok, {
      order_id: order,
      amount: thb(400),
      method: "cash",
    });
    await server("record_payment", bangkok, {
      order_id: order,
      amount: thb(600),
      method: "cash",
      received_at: "2027-01-04T03:30:00Z",
    });
    // No payment named: the refund is spread over the order's payments.
    const refund = await server("record_refund", bangkok, {
      order_id: order,
      amount: thb(700),
      method: "cash",
      received_at: "2027-01-04T05:00:00Z",
    });
    const refunds = moves(bangkok).filter(
      (m) => m.order_id === order && m.bucket === "cash_refunds",
    );
    expect(refunds.map((m) => m.id).sort()).toEqual(
      [...(refund.payment_ids ?? [refund.payment_id])].sort(),
    );
    expect(refunds.reduce((sum, m) => sum + m.amount, 0)).toBe(-thb(700));
  });

  it("a server-written reversal of a cash refund, and of a cash deposit given back, moves no cash figure: the refund and the return stay as they were and no row is added (P16)", async () => {
    const order = await makeOrder(bangkok);
    const paid = await server("record_payment", bangkok, {
      order_id: order,
      amount: thb(1000),
      method: "cash",
    });
    const refund = await server("record_refund", bangkok, {
      order_id: order,
      amount: thb(400),
      method: "cash",
      payment_id: paid.payment_id,
      received_at: "2027-01-04T04:00:00Z",
    });
    const deposit = await server("record_deposit", bangkok, {
      order_id: order,
      kind: "deposit_in",
      amount: thb(2000),
      method: "cash",
      received_at: "2027-01-04T05:00:00Z",
    });
    const back = await server("record_deposit", bangkok, {
      order_id: order,
      kind: "deposit_out",
      amount: thb(2000),
      method: "cash",
      deposit_source_id: deposit.payment_id,
      received_at: "2027-01-04T06:00:00Z",
    });
    const before = movesOf(bangkok, [order]);
    expect(before).toEqual([
      ["cash_in", thb(1000)],
      ["cash_refunds", -thb(400)],
      ["deposit_cash_in", thb(2000)],
      ["deposit_cash_out", -thb(2000)],
    ]);
    for (const reversed of [refund.payment_id, back.payment_id]) {
      taken(
        await ledger(service, "record_reversal", bangkok, {
          order_id: order,
          reverses_payment_id: reversed,
          source: "provider",
          received_at: "2027-01-05T03:00:00Z",
        }),
      );
    }
    expect(movesOf(bangkok, [order])).toEqual(before);
  });

  it("a withholding moves no cash, with method cash too: it is a certificate, not money (P18)", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(5000) });
    for (const method of ["cash", null]) {
      await server("record_payment", bangkok, {
        order_id: order,
        kind: "withholding",
        amount: thb(150),
        method,
      });
    }
    const kinds = await service
      .from("payments")
      .select("kind, method")
      .eq("order_id", order)
      .eq("kind", "withholding");
    expect(kinds.data!.map((r) => r.method).sort()).toEqual(["cash", null]);
    expect(movesOf(bangkok, [order])).toEqual([]);
  });

  it("a server-written deposit_hold with method cash moves nothing: a hold is not money in the drawer", async () => {
    const order = await makeOrder(bangkok);
    await server("record_deposit", bangkok, {
      order_id: order,
      kind: "deposit_hold",
      amount: thb(5000),
      method: "cash",
    });
    const rows = await service
      .from("payments")
      .select("kind, method")
      .eq("order_id", order);
    expect(rows.data).toEqual([{ kind: "deposit_hold", method: "cash" }]);
    expect(movesOf(bangkok, [order])).toEqual([]);
  });

  it("the kinds and methods the list was written against: a new kind or method fails here until cash_moves() is reviewed (P14)", () => {
    const [kinds, methods] = sqlValue(`
      select pg_get_constraintdef(c.oid) from pg_constraint c
      where c.conrelid = 'platform.payments'::regclass and c.conname = 'payments_kind_check';
      select pg_get_constraintdef(c.oid) from pg_constraint c
      where c.conrelid = 'platform.payments'::regclass and c.conname = 'payments_method_check';
    `).split("\n");
    expect(kinds).toBe(
      "CHECK ((kind = ANY (ARRAY['payment'::text, 'refund'::text, 'withholding'::text, 'reversal'::text, 'chargeback'::text, 'credit_write_off'::text, 'credit_applied'::text, 'deposit_in'::text, 'deposit_out'::text, 'deposit_hold'::text, 'deposit_release'::text, 'deposit_capture'::text])))",
    );
    expect(methods).toBe(
      "CHECK ((method = ANY (ARRAY['cash'::text, 'transfer'::text, 'card'::text, 'promptpay'::text, 'terminal'::text, 'deposit'::text, 'other'::text])))",
    );
  });
});

// --------------------------------------------------------- where and when

describe("where a movement belongs and which day it is", () => {
  it("an order with no rental is the default location's, a canceled order's cash counts, and an order's cash follows its first rental's location (P20)", async () => {
    const second = await exactlyOne(
      service
        .from("locations")
        .insert({
          tenant_id: bangkok.id,
          name: `Branch ${tag}`,
          timezone: "Asia/Bangkok",
        })
        .select("id"),
    );
    expect(second.error).toBeNull();
    const branch = second.data!.id as string;
    const model = await exactlyOne(
      service
        .from("products")
        .insert({
          tenant_id: bangkok.id,
          name: `Cash ${tag}`,
          vehicle_type: "motorbike",
        })
        .select("id"),
    );
    expect(model.error).toBeNull();

    const bare = await makeOrder(bangkok);
    const canceled = await makeOrder(bangkok, "canceled");
    const atBranch = await orderWithRental(bangkok.id, {
      product_id: model.data!.id as string,
      location_id: branch,
      starts_at: "2027-02-01T03:00:00Z",
      ends_at: "2027-02-02T03:00:00Z",
    });
    for (const order of [bare, canceled, atBranch.orderId]) {
      await server("record_payment", bangkok, {
        order_id: order,
        amount: thb(700),
        method: "cash",
      });
    }
    expect(
      sqlValue(
        `select platform_private.cash_location('${bangkok.id}', '${bare}')
           || ' ' || platform_private.cash_location('${bangkok.id}', '${atBranch.orderId}');`,
      ),
    ).toBe(`${bangkok.locationId} ${branch}`);
    const all = [bare, canceled, atBranch.orderId];
    expect(movesOf(bangkok, all)).toEqual([
      ["cash_in", thb(700)],
      ["cash_in", thb(700)],
    ]);
    expect(
      moves(bangkok)
        .filter((m) => all.includes(m.order_id ?? ""))
        .map((m) => m.order_id)
        .sort(),
    ).toEqual([bare, canceled].sort());
    expect(movesOf(bangkok, all, branch)).toEqual([["cash_in", thb(700)]]);
  });

  it("the day ends at midnight at the location: 23:59 Thursday and 00:01 Friday in Bangkok are two days (E4), to the microsecond", async () => {
    const order = await makeOrder(bangkok);
    for (const received_at of [
      "2027-01-07T16:59:00Z",
      "2027-01-07T16:59:59.999999Z",
      "2027-01-07T17:00:00Z",
      "2027-01-07T17:01:00Z",
    ]) {
      await server("record_payment", bangkok, {
        order_id: order,
        amount: thb(500),
        method: "cash",
        received_at,
      });
    }
    expect(
      moves(bangkok)
        .filter((m) => m.order_id === order)
        .map((m) => m.business_date),
    ).toEqual(["2027-01-07", "2027-01-07", "2027-01-08", "2027-01-08"]);
  });

  it("cash_business_date() is the calendar date in the zone given, with no fixed offset: New York in winter, its 23-hour and 25-hour days, and a day whose clock change skips midnight (P4)", () => {
    const dates = (rows: [at: string, zone: string][]) =>
      sqlValue(
        rows
          .map(
            ([at, zone]) =>
              `select platform_private.cash_business_date('${at}', '${zone}');`,
          )
          .join("\n"),
      ).split("\n");
    expect(
      dates([
        // Winter, UTC-5: the day turns at 05:00 UTC.
        ["2025-01-15T04:59:59.999999Z", "America/New_York"],
        ["2025-01-15T05:00:00Z", "America/New_York"],
        // 9 Mar 2025 has 23 hours: it starts at 05:00 UTC and ends at 04:00 UTC.
        ["2025-03-09T04:59:59.999999Z", "America/New_York"],
        ["2025-03-09T05:00:00Z", "America/New_York"],
        ["2025-03-10T03:59:59.999999Z", "America/New_York"],
        ["2025-03-10T04:00:00Z", "America/New_York"],
        // 2 Nov 2025 has 25 hours: 04:00 UTC to 05:00 UTC the next day.
        ["2025-11-02T03:59:59.999999Z", "America/New_York"],
        ["2025-11-02T04:00:00Z", "America/New_York"],
        ["2025-11-03T04:59:59.999999Z", "America/New_York"],
        ["2025-11-03T05:00:00Z", "America/New_York"],
        // São Paulo, 4 Nov 2018: 00:00 did not exist (the clock went from
        // 23:59:59 to 01:00). Each instant still has one date, none lost.
        ["2018-11-04T02:59:59.999999Z", "America/Sao_Paulo"],
        ["2018-11-04T03:00:00Z", "America/Sao_Paulo"],
        ["2018-11-05T01:59:59.999999Z", "America/Sao_Paulo"],
        ["2018-11-05T02:00:00Z", "America/Sao_Paulo"],
      ]),
    ).toEqual([
      "2025-01-14",
      "2025-01-15",
      "2025-03-08",
      "2025-03-09",
      "2025-03-09",
      "2025-03-10",
      "2025-11-01",
      "2025-11-02",
      "2025-11-02",
      "2025-11-03",
      "2018-11-03",
      "2018-11-04",
      "2018-11-04",
      "2018-11-05",
    ]);
  });

  it("cash_business_date() is stable, not immutable: the time zone data can change", () => {
    expect(
      sqlValue(
        `select p.provolatile from pg_proc p
         where p.oid = 'platform_private.cash_business_date(timestamptz, text)'::regprocedure;`,
      ),
    ).toBe("s");
  });

  it("a row sent with a time in the past keeps that time as its own, and entered_at is when it was written; a row dated ahead of when it was written has entered_at equal to its own time: the later of the two, either way", async () => {
    const order = await makeOrder(bangkok);
    // 1 Dec 2026 is before the day this test was written, so it is always
    // in the past; 1 Feb 2035 is ahead for as long as this test is run.
    const past = "2026-12-01T05:00:00.000Z";
    const ahead = "2035-02-01T03:00:00.000Z";
    expect(Date.now()).toBeGreaterThan(new Date(past).getTime());
    expect(Date.now()).toBeLessThan(new Date(ahead).getTime());
    for (const received_at of [past, ahead]) {
      await server("record_payment", bangkok, {
        order_id: order,
        amount: thb(500),
        method: "cash",
        received_at,
      });
    }
    const [early, late] = moves(bangkok).filter((m) => m.order_id === order);
    const createdAt = async (id: string) => {
      const row = await exactlyOne(
        service.from("payments").select("created_at").eq("id", id),
      );
      expect(row.error).toBeNull();
      return new Date(row.data!.created_at).getTime();
    };
    expect(early.business_date).toBe("2026-12-01");
    expect(new Date(early.at).toISOString()).toBe(past);
    expect(new Date(early.entered_at).getTime()).toBe(
      await createdAt(early.id),
    );
    expect(new Date(early.entered_at).getTime()).toBeGreaterThan(
      new Date(early.at).getTime(),
    );
    expect(late.business_date).toBe("2035-02-01");
    expect(new Date(late.at).toISOString()).toBe(ahead);
    expect(new Date(late.entered_at).toISOString()).toBe(ahead);
    expect(new Date(late.entered_at).getTime()).toBeGreaterThan(
      await createdAt(late.id),
    );
  });

  it("p_since is a bound on entered_at: it keeps a row whose own time is before it but which was written after it, drops a row with both before it, and keeps a row dated at or after it", async () => {
    const order = await makeOrder(bangkok);
    const backDated = await server("record_payment", bangkok, {
      order_id: order,
      amount: thb(500),
      method: "cash",
      received_at: "2026-12-01T05:00:00Z",
    });
    const ahead = await server("record_payment", bangkok, {
      order_id: order,
      amount: thb(700),
      method: "cash",
      received_at: "2035-02-01T03:00:00Z",
    });
    const spent = await recorded(bangkok.members.owner.db);
    const mine = [backDated.payment_id, ahead.payment_id, spent.expense_id];
    const since = (bound: string) =>
      moves(bangkok, bangkok.locationId, false, bound)
        .filter((m) => mine.includes(m.id))
        .map((m) => m.id)
        .sort();
    // No bound: all three.
    expect(since("null")).toEqual([...mine].sort());
    // After the back-dated row's own time, before it was written: kept.
    expect(since("'2026-12-15T00:00:00Z'::timestamptz")).toEqual(
      [...mine].sort(),
    );
    // An hour from now by the database's clock: the back-dated row and the
    // expense were both dated and written before it; the row dated 2035 stays.
    expect(since("clock_timestamp() + interval '1 hour'")).toEqual([
      ahead.payment_id,
    ]);
    // Exactly the row's own time: at or after, so kept.
    expect(since("'2035-02-01T03:00:00Z'::timestamptz")).toEqual([
      ahead.payment_id,
    ]);
    expect(since("'2035-02-01T03:00:00.000001Z'::timestamptz")).toEqual([]);
  });

  it("p_uncounted leaves out a movement a live close has counted, payment or expense, and brings it back when its item is no longer live; with false it is always in", async () => {
    await onFixedDay(bangkok, jan(22, "10:00"), async (day) => {
      const paid = await day.paid(thb(100), jan(22, "10:00"));
      const spent = await day.spent(thb(250));
      await day.clock(jan(22, "20:00"));
      const { answer } = await day.close(thb(850), {
        opening_float: thb(1000),
      });
      expect(answer.ok).toBe(true);
      const free = await day.paid(thb(200), jan(22, "20:30"));
      const mine = [paid, free, spent];
      const seen = async (uncounted: boolean) =>
        (
          await day.run(
            `select string_agg(m.id::text, ' ' order by m.id::text)
             from platform_private.cash_moves('${bangkok.id}', '${bangkok.locationId}', ${uncounted}, null) m
             where m.id in ('${mine.join("', '")}');`,
          )
        ).split(" ");
      expect(await seen(true)).toEqual([free]);
      expect(await seen(false)).toEqual([...mine].sort());
      expect((await day.reopen(answer.close_id)).ok).toBe(true);
      expect(await seen(true)).toEqual([...mine].sort());
      expect(await seen(false)).toEqual([...mine].sort());
    });
  });
});

// ------------------------------------------------------------ cash paid out

describe("cash paid out", () => {
  it("staff record one: dated now at the location, paid by themselves unless said, in the audit with who, and a cash_paid_out movement of minus its amount (E6)", async () => {
    const staff = bangkok.members.staff;
    const before = Date.now();
    const answer = await recorded(staff.db, {
      amount: thb(250),
      category: "fuel",
      description: "Fuel",
    });
    expect(answer.repeat).toBe(false);
    const row = await expenseRow(answer.expense_id);
    expect(row).toMatchObject({
      tenant_id: bangkok.id,
      location_id: bangkok.locationId,
      amount: thb(250),
      currency: "THB",
      category: "fuel",
      description: "Fuel",
      paid_by: staff.id,
      recorded_by: staff.id,
      voided_at: null,
      voided_by: null,
      void_reason: null,
    });
    const at = new Date(row.at).getTime();
    expect(at).toBeGreaterThanOrEqual(before - 5_000);
    expect(at).toBeLessThanOrEqual(Date.now() + 5_000);
    // Its day is the date of `at` in Bangkok.
    expect(row.business_date).toBe(
      sqlValue(
        `select platform_private.cash_business_date('${row.at}', 'Asia/Bangkok');`,
      ),
    );
    const move = moves(bangkok).find((m) => m.id === answer.expense_id);
    expect(move).toMatchObject({
      source: "expense",
      bucket: "cash_paid_out",
      amount: -thb(250),
      order_id: null,
      who: staff.id,
      business_date: row.business_date,
    });
    const audit = await service
      .from("audit_events")
      .select("action, actor")
      .eq("entity", "cash_expenses")
      .eq("entity_id", answer.expense_id);
    expect(audit.data).toEqual([{ action: "insert", actor: staff.id }]);
  });

  it("paid by another member of the team is kept; someone who is not a member is invalid_payer; a location of another shop is not_found; nothing is written", async () => {
    const manager = bangkok.members.manager;
    const ok = await recorded(manager.db, {
      paid_by: bangkok.members.driver.id,
    });
    expect((await expenseRow(ok.expense_id)).paid_by).toBe(
      bangkok.members.driver.id,
    );
    const count = () =>
      sqlValue(
        `select count(*) from platform.cash_expenses where tenant_id = '${bangkok.id}';`,
      );
    const before = count();
    expect(
      (await record(manager.db, { paid_by: other.members.owner.id })).answer,
    ).toEqual({ ok: false, reason: "invalid_payer" });
    expect(
      (await record(manager.db, { location_id: other.locationId })).answer,
    ).toEqual({ ok: false, reason: "not_found" });
    expect(count()).toBe(before);
  });

  it("owner, manager and staff may record; a mechanic, a driver, another shop's owner and the server are not_allowed or have no right to call", async () => {
    for (const role of ["owner", "manager", "staff"] as const) {
      await recorded(bangkok.members[role].db);
    }
    for (const db of [
      bangkok.members.mechanic.db,
      bangkok.members.driver.db,
      other.members.owner.db,
    ]) {
      expect((await record(db, {})).answer).toEqual({
        ok: false,
        reason: "not_allowed",
      });
    }
    const asServer = await record(service, {});
    expect(asServer.answer).toBeNull();
    expect(asServer.error?.code).toBe("42501");
  });

  it("the request is read by its JSON types before anything else: each wrong shape is invalid_request (22023) with nothing written", async () => {
    const db = bangkok.members.owner.db;
    const count = () =>
      sqlValue(
        `select count(*) from platform.cash_expenses where tenant_id = '${bangkok.id}';`,
      );
    const before = count();
    const wrong: Record<string, unknown>[] = [
      { amount: 0 },
      { amount: -5 },
      { amount: 1.5 },
      { amount: "abc" },
      { amount: true },
      { amount: null },
      { location_id: null },
      { location_id: 7 },
      { location_id: "not-a-uuid" },
      { category: "lunch" },
      { category: 3 },
      { category: null },
      { description: "" },
      { description: "   " },
      { description: "x".repeat(501) },
      { description: 12 },
      { paid_by: true },
      { idempotency_key: 12 },
      { idempotency_key: "nope" },
      { at: "2027-01-01T00:00:00Z" },
      { business_date: "2027-01-01" },
      { voided_at: "2027-01-01T00:00:00Z" },
    ];
    for (const more of wrong) {
      const { answer, error } = await record(db, more);
      expect(answer, JSON.stringify(more)).toBeNull();
      expect(error?.code, JSON.stringify(more)).toBe("22023");
      expect(error?.message, JSON.stringify(more)).toBe("invalid_request");
    }
    for (const notAnObject of [[], "x", 5, null]) {
      const { error } = await db.rpc("record_cash_expense", {
        p_tenant_id: bangkok.id,
        p_expense: notAnObject as never,
      });
      expect(error?.code, JSON.stringify(notAnObject)).toBe("22023");
    }
    expect(count()).toBe(before);
  });

  it("no key is idempotency_key_required; the same key with the same request answers the first row (one row); the same key with anything different is key_reused", async () => {
    const db = bangkok.members.staff.db;
    expect((await record(db, { idempotency_key: null })).answer).toEqual({
      ok: false,
      reason: "idempotency_key_required",
    });
    const key = randomUUID();
    const request = {
      idempotency_key: key,
      amount: thb(250),
      category: "parts",
      description: "Brake pads",
    };
    const first = await recorded(db, request);
    const again = await recorded(db, request);
    expect(again).toMatchObject({
      repeat: true,
      expense_id: first.expense_id,
      at: first.at,
    });
    for (const different of [
      { amount: thb(2500) },
      { category: "fuel" },
      { description: "Brake pad" },
      { paid_by: bangkok.members.owner.id },
    ]) {
      expect(
        (await record(db, { ...request, ...different })).answer,
        JSON.stringify(different),
      ).toEqual({ ok: false, reason: "key_reused" });
    }
    // Another member with the same key and request: not the same request.
    expect((await record(bangkok.members.owner.db, request)).answer).toEqual({
      ok: false,
      reason: "key_reused",
    });
    expect(
      sqlValue(
        `select count(*) from platform.cash_expenses where idempotency_key = '${key}';`,
      ),
    ).toBe("1");
  });

  it("only the owner or a manager voids one, with a reason: the staff member who recorded it is not_allowed; voided, it moves no cash and is audited; a second void is already_voided (E6, P6)", async () => {
    const staff = bangkok.members.staff;
    const manager = bangkok.members.manager;
    const made = await recorded(staff.db, { amount: thb(180) });
    for (const db of [
      staff.db,
      bangkok.members.mechanic.db,
      bangkok.members.driver.db,
      other.members.owner.db,
    ]) {
      expect((await voidExpense(db, made.expense_id)).answer).toEqual({
        ok: false,
        reason: "not_allowed",
      });
    }
    for (const reason of [null, "", "   "]) {
      expect(
        (await voidExpense(manager.db, made.expense_id, reason)).answer,
      ).toEqual({ ok: false, reason: "reason_needed" });
    }
    expect(
      (await voidExpense(manager.db, made.expense_id, "x".repeat(501))).error
        ?.code,
    ).toBe("22023");
    expect((await voidExpense(manager.db, randomUUID())).answer).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(moves(bangkok).some((m) => m.id === made.expense_id)).toBe(true);

    const done = await voidExpense(manager.db, made.expense_id, "Typed twice");
    expect(done.error).toBeNull();
    expect(done.answer).toMatchObject({ ok: true });
    const row = await expenseRow(made.expense_id);
    expect(row).toMatchObject({
      voided_by: manager.id,
      void_reason: "Typed twice",
      amount: thb(180),
    });
    expect(row.voided_at).not.toBeNull();
    expect(moves(bangkok).some((m) => m.id === made.expense_id)).toBe(false);
    const audit = await service
      .from("audit_events")
      .select("action, actor")
      .eq("entity", "cash_expenses")
      .eq("entity_id", made.expense_id)
      .order("id");
    expect(audit.data).toEqual([
      { action: "insert", actor: staff.id },
      { action: "update", actor: manager.id },
    ]);
    expect(
      (await voidExpense(bangkok.members.owner.db, made.expense_id)).answer,
    ).toEqual({ ok: false, reason: "already_voided" });
  });

  it("an expense a live close has counted is expense_closed; once that item is no longer live it can be voided, and then it counts in nothing", async () => {
    await onFixedDay(bangkok, jan(20, "10:00"), async (day) => {
      const spent = await day.spent(thb(250));
      await day.clock(jan(20, "20:00"));
      const { answer } = await day.close(thb(750), {
        opening_float: thb(1000),
      });
      expect(answer.ok).toBe(true);
      expect(await day.voidExpense(spent)).toEqual({
        ok: false,
        reason: "expense_closed",
      });
      expect(
        await day.run(
          `select voided_at is null from platform.cash_expenses where id = '${spent}';`,
        ),
      ).toBe("t");
      expect((await day.reopen(answer.close_id)).ok).toBe(true);
      expect((await day.voidExpense(spent)).ok).toBe(true);
      expect((await day.preview()).figures.cash_paid_out).toBe(0);
    });
  });

  it("an expense is its own location's movement and no other's; a location with one can't be deleted: the key refuses (23503), and the location is still there (P23)", async () => {
    const made = await exactlyOne(
      service
        .from("locations")
        .insert({
          tenant_id: bangkok.id,
          name: `Kiosk ${tag}`,
          timezone: "Asia/Bangkok",
        })
        .select("id"),
    );
    expect(made.error).toBeNull();
    const kiosk = made.data!.id as string;
    const spent = await recorded(bangkok.members.owner.db, {
      location_id: kiosk,
    });
    // The kiosk's drawer paid it: it is in the kiosk's movements and never in
    // the main shop's.
    expect(moves(bangkok, kiosk).map((m) => [m.id, m.amount])).toEqual([
      [spent.expense_id, -thb(250)],
    ]);
    expect(moves(bangkok).map((m) => m.id)).not.toContain(spent.expense_id);
    const gone = await bangkok.members.owner.db
      .from("locations")
      .delete()
      .eq("id", kiosk)
      .select("id");
    expect(gone.error?.code).toBe("23503");
    const still = await service.from("locations").select("id").eq("id", kiosk);
    expect(still.data).toHaveLength(1);
  });
});

// ------------------------------------------------------------------- guards

describe("the three tables are append-only but for one change each (P15)", () => {
  it("cash_expenses: no column changes but the three void columns, once and together; no delete; no truncate; for the database's owner too", async () => {
    const made = await recorded(bangkok.members.owner.db);
    const id = made.expense_id;
    for (const statement of [
      `update platform.cash_expenses set amount = 1 where id = '${id}';`,
      `update platform.cash_expenses set description = 'Hijacked' where id = '${id}';`,
      `update platform.cash_expenses set at = now() where id = '${id}';`,
      `update platform.cash_expenses set voided_at = now(), voided_by = '${bangkok.members.owner.id}', void_reason = 'x', amount = 1 where id = '${id}';`,
      `delete from platform.cash_expenses where id = '${id}';`,
      "truncate platform.cash_expenses cascade;",
    ]) {
      expect(sql(statement).failed, statement).toContain("append_only");
    }
    // A void with one of the three missing breaks the table's own check.
    expect(
      sql(
        `update platform.cash_expenses set voided_at = now() where id = '${id}';`,
      ).failed,
    ).toContain("cash_expenses_void_together");
    expect(
      sql(
        `update platform.cash_expenses set voided_at = now(), voided_by = '${bangkok.members.owner.id}', void_reason = 'By hand' where id = '${id}';`,
      ).failed,
    ).toBe("");
    for (const statement of [
      `update platform.cash_expenses set void_reason = 'Again' where id = '${id}';`,
      `update platform.cash_expenses set voided_at = null, voided_by = null, void_reason = null where id = '${id}';`,
    ]) {
      expect(sql(statement).failed, statement).toContain("append_only");
    }
  });

  it("cash_closes: closed to reopened once, with who, when and why, and nothing else; cash_close_items: live to not live once, and nothing else", async () => {
    const owner = bangkok.members.owner.id;
    const close = await closedPlace();
    const item = { id: close.itemId };
    const reopen = `status = 'reopened', reopened_at = now(), reopened_by = '${owner}', reopen_reason = 'Recount'`;
    for (const statement of [
      `update platform.cash_closes set counted_cash = 5, difference = 5, note = 'x' where id = '${close.id}';`,
      `update platform.cash_closes set note = 'Hijacked' where id = '${close.id}';`,
      `update platform.cash_closes set ${reopen}, cash_removed_before = 0, opening_float = 1, expected_cash = 1, difference = -1, note = 'x' where id = '${close.id}';`,
      `delete from platform.cash_closes where id = '${close.id}';`,
      "truncate platform.cash_closes cascade;",
      `update platform.cash_close_items set amount = 1 where id = '${item.id}';`,
      `update platform.cash_close_items set late = true where id = '${item.id}';`,
      `delete from platform.cash_close_items where id = '${item.id}';`,
      "truncate platform.cash_close_items;",
    ]) {
      expect(sql(statement).failed, statement).toContain("append_only");
    }
    // Reopened without its three columns: the table's own check.
    expect(
      sql(
        `update platform.cash_closes set status = 'reopened' where id = '${close.id}';`,
      ).failed,
    ).toContain("cash_closes_reopen_together");
    expect(
      sql(`update platform.cash_closes set ${reopen} where id = '${close.id}';`)
        .failed,
    ).toBe("");
    expect(
      sql(
        `update platform.cash_close_items set live = false where id = '${item.id}';`,
      ).failed,
    ).toBe("");
    for (const statement of [
      `update platform.cash_closes set status = 'closed', reopened_at = null, reopened_by = null, reopen_reason = null where id = '${close.id}';`,
      `update platform.cash_closes set reopen_reason = 'Again' where id = '${close.id}';`,
      `update platform.cash_close_items set live = true where id = '${item.id}';`,
    ]) {
      expect(sql(statement).failed, statement).toContain("append_only");
    }
  });

  it("no API role writes any of the three directly: members and the server are refused an insert, an update and a delete (42501)", async () => {
    const made = await recorded(bangkok.members.owner.db);
    for (const db of [bangkok.members.owner.db, service]) {
      for (const table of [
        "cash_expenses",
        "cash_closes",
        "cash_close_items",
      ] as const) {
        const inserted = await db
          .from(table)
          .insert({ tenant_id: bangkok.id } as never);
        expect(inserted.error?.code, `insert ${table}`).toBe("42501");
        const deleted = await db
          .from(table)
          .delete()
          .eq("tenant_id", bangkok.id);
        expect(deleted.error?.code, `delete ${table}`).toBe("42501");
      }
      const updated = await db
        .from("cash_expenses")
        .update({ amount: 1 })
        .eq("id", made.expense_id);
      expect(updated.error?.code).toBe("42501");
    }
    expect((await expenseRow(made.expense_id)).amount).toBe(thb(250));
  });
});

// ------------------------------------------------------ the tables' own rules

describe("what the close tables refuse by themselves", () => {
  it("the figures must add up: expected is the float plus the six figures (deposits on their own two lines), the difference is counted less expected, and expected may be below 0 (E7, E11)", () => {
    // E7: float 7,200; cash in 1,200; refunds 400; paid out 250; counted 7,730.
    const e7 = {
      business_date: "2027-01-08",
      opening_float: thb(7200),
      cash_in: thb(1200),
      cash_refunds: thb(400),
      cash_paid_out: thb(250),
      expected_cash: thb(7750),
      counted_cash: thb(7730),
      difference: -thb(20),
      note: "Wrong change given",
    };
    expect(insertClose(other, e7).failed).toBe("");
    // Deposits: 5,100 + 600 + 3,000 - 1,500 = 7,200 (E2).
    expect(
      insertClose(other, {
        business_date: "2027-01-05",
        opening_float: thb(5100),
        cash_in: thb(600),
        deposit_cash_in: thb(3000),
        deposit_cash_out: thb(1500),
        expected_cash: thb(7200),
        counted_cash: thb(7200),
      }).failed,
    ).toBe("");
    // Cash collected comes off: 2,000 + 13,000 - 8,000 = 7,000.
    const collected = {
      business_date: "2027-01-06",
      opening_float: thb(2000),
      cash_in: thb(13000),
      cash_collected: thb(8000),
      expected_cash: thb(7000),
      counted_cash: thb(7000),
    };
    expect(insertClose(other, collected).failed).toBe("");
    // E11: a refund of 300.50 from an empty drawer.
    expect(
      insertClose(other, {
        business_date: "2027-01-11",
        cash_refunds: 30050,
        expected_cash: -30050,
        counted_cash: 0,
        difference: 30050,
        note: "Refund paid from the owner's pocket",
      }).failed,
    ).toBe("");
    const refused: [Record<string, number | string | null>, string][] = [
      // Expected one baht out, the difference kept true to it.
      [
        { ...e7, expected_cash: thb(7751), difference: -thb(21) },
        "cash_closes_expected_check",
      ],
      // Deposits netted into expected the wrong way round.
      [
        {
          business_date: "2027-01-12",
          deposit_cash_in: thb(3000),
          expected_cash: -thb(3000),
          counted_cash: 0,
          difference: thb(3000),
          note: "x",
        },
        "cash_closes_expected_check",
      ],
      // Cash collected left out of the sum, and added to it.
      ...[thb(15000), thb(23000)].map(
        (sum): [Record<string, number | string | null>, string] => [
          { ...collected, expected_cash: sum, counted_cash: sum },
          "cash_closes_expected_check",
        ],
      ),
      [{ ...e7, difference: thb(20) }, "cash_closes_difference_check"],
      [{ ...e7, note: null }, "cash_closes_note_needed"],
      [{ ...e7, cash_refunds: -1 }, "cash_closes_cash_refunds_check"],
      // A count below 0 is named by the cash-taken-out check first (taken
      // out is at least 0 and never more than the count).
      [{ ...e7, counted_cash: -1 }, "cash_closes_cash_removed_check"],
    ];
    for (const [values, constraint] of refused) {
      expect(
        insertClose(other, { ...values, business_date: "2027-01-13" }).failed,
        JSON.stringify(values),
      ).toContain(constraint);
    }
  });

  it("each of the seven figures is 0 or more by its own check, with every sum kept true to it", () => {
    for (const [figure, sign] of [
      ["opening_float", 1],
      ["cash_in", 1],
      ["cash_refunds", -1],
      ["cash_paid_out", -1],
      ["cash_collected", -1],
      ["deposit_cash_in", 1],
      ["deposit_cash_out", -1],
    ] as const) {
      const expected = sign * -1;
      expect(
        insertClose(other, {
          business_date: "2027-01-14",
          [figure]: -1,
          expected_cash: expected,
          counted_cash: 1,
          difference: 1 - expected,
          note: "x",
        }).failed,
        figure,
      ).toContain(`"cash_closes_${figure}_check"`);
    }
  });

  it("cash taken out is never more than the count and never less than what a reopened close had already taken out, which is kept on the row and is 0 unless said", () => {
    const friday = {
      business_date: "2027-01-15",
      opening_float: thb(7750),
      cash_in: thb(300),
      expected_cash: thb(8050),
      counted_cash: thb(8030),
      difference: -thb(20),
      note: "Wrong change given",
    };
    // 2,030 in the drawer + 6,000 already at the bank = 8,030 counted.
    const kept = insertClose(other, {
      ...friday,
      cash_removed: thb(6000),
      cash_removed_before: thb(6000),
    });
    expect(kept.failed).toBe("");
    expect(
      sqlValue(
        `select cash_removed_before || ' ' || counted_cash - cash_removed
         from platform.cash_closes where id = '${kept.id}';`,
      ),
    ).toBe(`${thb(6000)} ${thb(2030)}`);
    const plain = insertClose(other, {
      ...friday,
      business_date: "2027-01-16",
      cash_removed: thb(500),
    });
    expect(plain.failed).toBe("");
    expect(
      sqlValue(
        `select cash_removed_before from platform.cash_closes where id = '${plain.id}';`,
      ),
    ).toBe("0");
    const tooMuchOrTooLittle: Record<string, number>[] = [
      { cash_removed: thb(8030) + 1 },
      { cash_removed: thb(5999), cash_removed_before: thb(6000) },
      { cash_removed: -1 },
    ];
    for (const values of tooMuchOrTooLittle) {
      expect(
        insertClose(other, {
          ...friday,
          business_date: "2027-01-17",
          ...values,
        }).failed,
        JSON.stringify(values),
      ).toContain("cash_closes_cash_removed_check");
    }
    expect(
      insertClose(other, {
        ...friday,
        business_date: "2027-01-17",
        cash_removed_before: -1,
      }).failed,
    ).toContain("cash_closes_cash_removed_before_check");
  });

  it("one live close per location and day: a second is refused (23505), a reopened one beside a live one is fine", () => {
    const owner = other.members.owner.id;
    const first = insertClose(other, { business_date: "2027-01-25" });
    expect(first.failed).toBe("");
    expect(
      insertClose(other, { business_date: "2027-01-25" }).failed,
    ).toContain("cash_closes_one_live");
    expect(
      sql(
        `update platform.cash_closes set status = 'reopened', reopened_at = now(), reopened_by = '${owner}', reopen_reason = 'Recount' where id = '${first.id}';`,
      ).failed,
    ).toBe("");
    expect(insertClose(other, { business_date: "2027-01-25" }).failed).toBe("");
  });

  it("an item names a payment, an expense or a collection: exactly one, the one its bucket is for, with the sign its bucket has; each is in one live close at most, in any location", async () => {
    const close = insertClose(other, { business_date: "2027-01-26" });
    const second = insertClose(other, { business_date: "2027-01-27" });
    expect(close.failed + second.failed).toBe("");
    const order = await makeOrder(other);
    const paid = await server("record_payment", other, {
      order_id: order,
      amount: thb(100),
      method: "cash",
    });
    const made = await record(
      other.members.owner.db,
      { location_id: other.locationId },
      other,
    );
    const expense = made.answer!.expense_id!;
    const taking = await other.members.owner.db.rpc("record_cash_collection", {
      p_tenant_id: other.id,
      p_collection: {
        location_id: other.locationId,
        amount: thb(80),
        idempotency_key: randomUUID(),
      },
    });
    expect(taking.error).toBeNull();
    const collection = (taking.data as { collection_id: string }).collection_id;
    const payment_id = paid.payment_id;
    const refused: [Record<string, string | number | null>, string][] = [
      [
        {
          payment_id: paid.payment_id,
          expense_id: expense,
          bucket: "cash_in",
          amount: 1,
        },
        "cash_close_items_one_source",
      ],
      // The other two pairs, and all three at once (a chain of <> lets three
      // through). The first source is the bucket's own, so only this check
      // can refuse them.
      [
        { payment_id, collection_id: collection, bucket: "cash_in", amount: 1 },
        "cash_close_items_one_source",
      ],
      [
        {
          expense_id: expense,
          collection_id: collection,
          bucket: "cash_paid_out",
          amount: -1,
        },
        "cash_close_items_one_source",
      ],
      [
        {
          payment_id,
          expense_id: expense,
          collection_id: collection,
          bucket: "cash_in",
          amount: 1,
        },
        "cash_close_items_one_source",
      ],
      // A collection's bucket is a collection's alone, and it takes cash out.
      [
        { expense_id: expense, bucket: "cash_collected", amount: -1 },
        "cash_close_items_bucket_source",
      ],
      [
        { payment_id, bucket: "cash_collected", amount: -1 },
        "cash_close_items_bucket_source",
      ],
      [
        { collection_id: collection, bucket: "cash_collected", amount: 1 },
        "cash_close_items_bucket_source",
      ],
      [
        { collection_id: collection, bucket: "cash_paid_out", amount: -1 },
        "cash_close_items_bucket_source",
      ],
      [
        { collection_id: collection, bucket: "cash_in", amount: 1 },
        "cash_close_items_bucket_source",
      ],
      // A collection there is not.
      [
        { collection_id: randomUUID(), bucket: "cash_collected", amount: -1 },
        "cash_close_items_collection_fkey",
      ],
      // Neither: the bucket's own check names it first (a bucket needs its
      // source), so one_source is pinned by the case above.
      [{ bucket: "cash_in", amount: 1 }, "cash_close_items_bucket_source"],
      [
        { payment_id: paid.payment_id, bucket: "cash_in", amount: -1 },
        "cash_close_items_bucket_source",
      ],
      [
        { payment_id: paid.payment_id, bucket: "cash_refunds", amount: 1 },
        "cash_close_items_bucket_source",
      ],
      [
        { payment_id: paid.payment_id, bucket: "deposit_cash_out", amount: 1 },
        "cash_close_items_bucket_source",
      ],
      [
        { payment_id: paid.payment_id, bucket: "cash_paid_out", amount: -1 },
        "cash_close_items_bucket_source",
      ],
      [
        { expense_id: expense, bucket: "cash_in", amount: 1 },
        "cash_close_items_bucket_source",
      ],
      [
        { expense_id: expense, bucket: "cash_paid_out", amount: 1 },
        "cash_close_items_bucket_source",
      ],
      [
        { payment_id: paid.payment_id, bucket: "tips", amount: 1 },
        "cash_close_items_bucket_check",
      ],
    ];
    for (const [values, constraint] of refused) {
      expect(
        insertItem(other, close.id, values).failed,
        JSON.stringify(values),
      ).toContain(constraint);
    }
    const payment = {
      payment_id: paid.payment_id,
      bucket: "cash_in",
      amount: thb(100),
    };
    const paidOut = {
      expense_id: expense,
      bucket: "cash_paid_out",
      amount: -thb(250),
    };
    const takenOut = {
      collection_id: collection,
      bucket: "cash_collected",
      amount: -thb(80),
    };
    const first = insertItem(other, close.id, payment);
    expect(first.failed).toBe("");
    expect(insertItem(other, close.id, paidOut).failed).toBe("");
    expect(insertItem(other, close.id, takenOut).failed).toBe("");
    expect(insertItem(other, second.id, payment).failed).toContain(
      "cash_close_items_payment_live",
    );
    expect(insertItem(other, second.id, paidOut).failed).toContain(
      "cash_close_items_expense_live",
    );
    expect(insertItem(other, second.id, takenOut).failed).toContain(
      "cash_close_items_collection_live",
    );
    // No longer live in the first close: the second may count it.
    expect(
      sql(
        `update platform.cash_close_items set live = false where id = '${first.id}';`,
      ).failed,
    ).toBe("");
    expect(insertItem(other, second.id, payment).failed).toBe("");
  });
});

// ------------------------------------------------------------ the currency

describe("a cash row fixes the shop's currency (platform.currency_locked)", () => {
  const locked = async (tenant: TestTenant) => {
    const { data, error } = await tenant.members.owner.db.rpc(
      "currency_locked",
      { p_tenant_id: tenant.id },
    );
    expect(error).toBeNull();
    return data;
  };
  /** Settings › Save, by the shop's owner, with another currency. */
  const saveCurrency = async (tenant: TestTenant, currency: string) => {
    signedIn.db = tenant.members.owner.db;
    signedIn.membership = { role: "owner", tenant: { id: tenant.id } };
    const { saveSettings } = await import("@/app/[tenant]/settings/actions");
    const form = new FormData();
    for (const [name, value] of Object.entries({
      slug: "cash",
      name: "Cash only",
      country: "TH",
      currency,
      distance_unit: "km",
      locale: "th-TH",
    }))
      form.set(name, value);
    return saveSettings({}, form);
  };
  const currencyOf = (tenant: TestTenant) =>
    sqlValue(
      `select currency from platform.tenants where id = '${tenant.id}';`,
    );

  it("a shop with neither answers false; with one cash expense and nothing else it answers true, and Settings says the currency is fixed", async () => {
    const fresh = await createTenant(`cash-cur-e-${tag}`, BANGKOK);
    try {
      expect(await locked(fresh)).toBe(false);
      const { answer, error } = await record(fresh.members.owner.db, {}, fresh);
      expect(error).toBeNull();
      expect(answer).toMatchObject({ ok: true });
      expect(await locked(fresh)).toBe(true);
      // Refused by the expense's own key (23503), read by the action.
      expect(await saveCurrency(fresh, "EUR")).toEqual({
        errors: { currency: "currencyLocked" },
      });
      expect(currencyOf(fresh)).toBe("THB");
      // The same form with the shop's own currency saves.
      expect(await saveCurrency(fresh, "THB")).toEqual({ ok: true });
    } finally {
      await deleteTenant(fresh);
    }
  });

  it("a shop with one cash collection and nothing else answers true, and Settings says the same", async () => {
    const fresh = await createTenant(`cash-cur-k-${tag}`, BANGKOK);
    try {
      expect(await locked(fresh)).toBe(false);
      const { data, error } = await fresh.members.owner.db.rpc(
        "record_cash_collection",
        {
          p_tenant_id: fresh.id,
          p_collection: {
            location_id: fresh.locationId,
            amount: thb(100),
            idempotency_key: randomUUID(),
          },
        },
      );
      expect(error).toBeNull();
      expect(data).toMatchObject({ ok: true });
      expect(await locked(fresh)).toBe(true);
      expect(await saveCurrency(fresh, "EUR")).toEqual({
        errors: { currency: "currencyLocked" },
      });
      expect(currencyOf(fresh)).toBe("THB");
    } finally {
      await deleteTenant(fresh);
    }
  });

  it("a shop with one close and nothing else answers true, and Settings says the same", async () => {
    const fresh = await createTenant(`cash-cur-c-${tag}`, BANGKOK);
    try {
      expect(await locked(fresh)).toBe(false);
      expect(insertClose(fresh).failed).toBe("");
      expect(await locked(fresh)).toBe(true);
      expect(await saveCurrency(fresh, "EUR")).toEqual({
        errors: { currency: "currencyLocked" },
      });
      expect(currencyOf(fresh)).toBe("THB");
    } finally {
      await deleteTenant(fresh);
    }
  });
});

// -------------------------------------------------------------------- roles

describe("who reads (P12)", () => {
  it("owner, manager and staff read the four tables of their shop; a mechanic and a driver read no row; another shop's owner reads none of this shop's", async () => {
    await closedPlace();
    const taking = await bangkok.members.owner.db.rpc(
      "record_cash_collection",
      {
        p_tenant_id: bangkok.id,
        p_collection: {
          location_id: bangkok.locationId,
          amount: thb(80),
          idempotency_key: randomUUID(),
        },
      },
    );
    expect(taking.data).toMatchObject({ ok: true });
    const seen = async (db: Db) => {
      const counts: number[] = [];
      for (const table of [
        "cash_expenses",
        "cash_closes",
        "cash_close_items",
        "cash_collections",
      ] as const) {
        const { data, error } = await db
          .from(table)
          .select("id")
          .eq("tenant_id", bangkok.id);
        expect(error).toBeNull();
        counts.push(data!.length);
      }
      return counts;
    };
    for (const role of ["owner", "manager", "staff"] as const) {
      const counts = await seen(bangkok.members[role].db);
      for (const n of counts) expect(n, role).toBeGreaterThan(0);
    }
    for (const db of [
      bangkok.members.mechanic.db,
      bangkok.members.driver.db,
      other.members.owner.db,
    ]) {
      expect(await seen(db)).toEqual([0, 0, 0, 0]);
    }
  });

  it("cash_roles(): owner, manager and staff read, record and close; only owner and manager void and reopen; an unknown action is an empty list, never null: my_tenant_ids(null) would mean every role", () => {
    expect(
      sqlValue(
        `select coalesce(a, 'no action') || ' ' || coalesce(platform_private.cash_roles(a)::text, 'null')
         from unnest(array['read', 'record', 'close', 'void', 'reopen', 'delete', null]) a;`,
      ).split("\n"),
    ).toEqual([
      "read {owner,manager,staff}",
      "record {owner,manager,staff}",
      "close {owner,manager,staff}",
      "void {owner,manager}",
      "reopen {owner,manager}",
      "delete {}",
      "no action {}",
    ]);
  });

  it("an unknown action reads no rows through my_tenant_ids(): the shop's owner, who reads them with 'read', gets none", async () => {
    await recorded(bangkok.members.owner.db);
    const { out, failed } = sqlAs(
      bangkok.members.owner.id,
      `select a || ' ' || count(e.id)::text
         || ' ' || cardinality(platform_private.my_tenant_ids(platform_private.cash_roles(a)))
       from unnest(array['delete', 'read']) a
       left join platform.cash_expenses e
         on e.tenant_id = any (platform_private.my_tenant_ids(platform_private.cash_roles(a)))
       group by a order by a;`,
    );
    expect(failed).toBe("");
    const [unknown, read] = out
      .split("\n")
      .filter((line) => /^(delete|read) /.test(line));
    expect(unknown).toBe("delete 0 0");
    expect(read).toMatch(/^read [1-9][0-9]* 1$/);
  });
});
