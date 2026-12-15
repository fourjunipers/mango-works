/**
 * Phase 3, stage 3: the payments ledger (migration 20261130000100;
 * docs/phase-3-plan.md §6.4, §8 row 3).
 *
 * The ledger's rules, one order at a time: the two append-only tables, who
 * may call what, payments and their VAT, refunds, reversals, chargebacks,
 * deposits and holds, and credit applied automatically (⚑ 4). The races,
 * the lock rule and the statement triggers are in payments-races.test.ts;
 * the SQL sums against @mango/core in payments-parity.test.ts.
 *
 * Three shops: Bangkok (THB, 7%), New York (USD, daylight saving), Saigon
 * (VND, no decimals, 10%).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { CURRENCY_KEYS, isCurrencyLocked } from "@/lib/tenant-settings";
import {
  anonClient,
  createTenant,
  createUser,
  type Db,
  deleteTenant,
  deleteUser,
  serviceClient,
  sql,
  sqlBackground,
  type TestTenant,
  type TestUser,
} from "./helpers";
import {
  addCharge,
  allocations,
  asStaff,
  brokenInvariants,
  defaultTaxRate,
  ledger,
  makeOrder,
  money,
  payments,
  RECEIVED,
  serverPays,
  setChargeStatus,
  taken,
} from "./ledger";

let bangkok: TestTenant;
let newYork: TestTenant;
let saigon: TestTenant;
let outsider: TestUser;
const service = serviceClient();

const owner = (tenant: TestTenant = bangkok): Db => tenant.members.owner.db;
const staff = (tenant: TestTenant = bangkok): Db => tenant.members.staff.db;

/** Baht to satang. */
const thb = (baht: number) => Math.round(baht * 100);
const VAT_7 = 700;

const permissions = async (
  tenant: TestTenant,
  values: Record<string, boolean>,
) => {
  const { error } = await owner(tenant).rpc("save_staff_permissions", {
    p_tenant_id: tenant.id,
    p_permissions: values as never,
  });
  if (error) throw new Error(error.message);
};

/** A staff payment in cash. */
const staffPays = (
  tenant: TestTenant,
  orderId: string,
  amount: number,
  more: Record<string, unknown> = {},
) =>
  asStaff(staff(tenant), "record_payment", tenant, {
    order_id: orderId,
    amount,
    method: "cash",
    ...more,
  });

const serverRefunds = async (
  tenant: TestTenant,
  orderId: string,
  amount: number,
  more: Record<string, unknown> = {},
) =>
  ledger(service, "record_refund", tenant, {
    order_id: orderId,
    amount,
    method: "transfer",
    source: "system",
    received_at: RECEIVED,
    ...more,
  });

const serverDeposit = (
  tenant: TestTenant,
  orderId: string,
  kind: string,
  amount: number,
  more: Record<string, unknown> = {},
) =>
  ledger(service, "record_deposit", tenant, {
    order_id: orderId,
    kind,
    amount,
    source: "system",
    received_at: RECEIVED,
    ...(kind === "deposit_in" || kind === "deposit_out"
      ? { method: "cash" }
      : kind === "deposit_hold"
        ? { method: "card" }
        : {}),
    ...more,
  });

/** What each charge holds, by its id. */
const held = async (tenant: TestTenant, orderId: string) =>
  Object.fromEntries(
    (await money(tenant, orderId)).charges.map((c) => [
      c.charge_id,
      c.allocated,
    ]),
  );

beforeAll(async () => {
  [bangkok, newYork, saigon, outsider] = await Promise.all([
    createTenant("pay-bkk", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    }),
    createTenant("pay-nyc", {
      country: "US",
      currency: "USD",
      locale: "en-US",
      timezone: "America/New_York",
    }),
    createTenant("pay-sgn"),
    createUser("pay-outsider"),
  ]);
  await Promise.all([
    defaultTaxRate(bangkok, VAT_7),
    defaultTaxRate(saigon, 1000),
  ]);
}, 120_000);

afterAll(async () => {
  try {
    // Every order these tests left, in every shop, still holds the rules.
    for (const tenant of [bangkok, newYork, saigon]) {
      if (tenant) expect(brokenInvariants(tenant)).toEqual([]);
    }
  } finally {
    await Promise.all([
      deleteTenant(bangkok),
      deleteTenant(newYork),
      deleteTenant(saigon),
      deleteUser(outsider),
    ]);
  }
}, 120_000);

describe("the two tables: append-only for every role, read like prices, written by the functions only", () => {
  let orderId: string;
  let chargeId: string;
  let paymentId: string;

  beforeAll(async () => {
    orderId = await makeOrder(bangkok);
    chargeId = await addCharge(bangkok, orderId, { total: thb(1000) });
    paymentId = (await serverPays(bangkok, orderId, thb(400))).payment_id;
  });

  it("nobody signed in, and not the service role, can insert, update or delete a row directly", async () => {
    const row = {
      tenant_id: bangkok.id,
      order_id: orderId,
      kind: "payment",
      method: "cash",
      amount: 1,
      currency: "THB",
      source: "system",
      received_at: RECEIVED,
    };
    const allocation = {
      tenant_id: bangkok.id,
      order_id: orderId,
      payment_id: paymentId,
      charge_id: chargeId,
      amount: 1,
      reason: "receipt",
      rate_groups: [],
    };
    for (const [who, db] of [
      ["owner", owner()],
      ["staff", staff()],
      ["service role", service],
    ] as const) {
      const inserted = await db.from("payments").insert(row as never);
      expect(inserted.error?.code, `${who} inserts a payment`).toBe("42501");
      const allocated = await db
        .from("payment_allocations")
        .insert(allocation as never);
      expect(allocated.error?.code, `${who} inserts an allocation`).toBe(
        "42501",
      );
      for (const table of ["payments", "payment_allocations"] as const) {
        const updated = await db
          .from(table)
          .update({ amount: 2 } as never)
          .eq("order_id", orderId)
          .select("id");
        expect(updated.data ?? [], `${who} updates ${table}`).toEqual([]);
        expect(updated.error?.code, `${who} updates ${table}`).toBe("42501");
        const deleted = await db
          .from(table)
          .delete()
          .eq("order_id", orderId)
          .select("id");
        expect(deleted.data ?? [], `${who} deletes from ${table}`).toEqual([]);
        expect(deleted.error?.code, `${who} deletes from ${table}`).toBe(
          "42501",
        );
      }
    }
  });

  it("the tables' own owner is refused too: the triggers, not the grants (update, delete, truncate)", () => {
    for (const table of ["payments", "payment_allocations"]) {
      for (const statement of [
        `update platform.${table} set amount = amount + 1 where order_id = '${orderId}'`,
        `delete from platform.${table} where order_id = '${orderId}'`,
        `truncate platform.${table} cascade`,
      ]) {
        const { failed } = sql(`begin; ${statement}; rollback;`);
        expect(failed, statement).toContain("append_only");
      }
    }
    // And for the service role with the grant in hand, were it ever given.
    const { failed } = sql(`
      begin;
      grant update, delete on platform.payments to service_role;
      set local role service_role;
      update platform.payments set note = 'x' where order_id = '${orderId}';
      rollback;`);
    expect(failed).toContain("append_only");
  });

  it("the rows of the test are as they were", async () => {
    expect(await payments(orderId)).toHaveLength(1);
    expect(await allocations(orderId)).toHaveLength(1);
  });

  it("a whole shop can still be deleted, its ledger with it", async () => {
    const gone = await createTenant("pay-gone");
    const order = await makeOrder(gone);
    await addCharge(gone, order, { total: 500 });
    await serverPays(gone, order, 800);
    await deleteTenant(gone);
    const { out } = sql(
      `select count(*) from platform.payments where tenant_id = '${gone.id}';
       select count(*) from platform.payment_allocations where tenant_id = '${gone.id}';`,
    );
    expect(out).toBe("0\n0");
  });

  it("owners, managers and staff read the ledger; mechanics, drivers, a stranger, the other shop and a signed-out visitor do not", async () => {
    for (const role of ["owner", "manager", "staff"] as const) {
      for (const table of ["payments", "payment_allocations"] as const) {
        const rows = await bangkok.members[role].db
          .from(table)
          .select("id")
          .eq("order_id", orderId);
        expect(rows.data, `${role} reads ${table}`).toHaveLength(1);
      }
      expect(
        (await money(bangkok, orderId, bangkok.members[role].db)).balance,
        role,
      ).toBe(thb(600));
    }
    for (const [who, db] of [
      ["mechanic", bangkok.members.mechanic.db],
      ["driver", bangkok.members.driver.db],
      ["a stranger", outsider.db],
      ["the other shop's owner", owner(newYork)],
    ] as const) {
      for (const table of ["payments", "payment_allocations"] as const) {
        const rows = await db.from(table).select("id").eq("order_id", orderId);
        expect(rows.data ?? [], `${who} reads ${table}`).toEqual([]);
      }
      const read = await db.rpc("order_money", {
        p_tenant_id: bangkok.id,
        p_order_id: orderId,
      });
      expect(read.data, who).toEqual({ ok: false, reason: "not_allowed" });
    }
    const anon = anonClient();
    for (const table of ["payments", "payment_allocations"] as const) {
      const rows = await anon.from(table).select("id");
      expect(rows.error, table).not.toBeNull();
    }
    const read = await anon.rpc("order_money", {
      p_tenant_id: bangkok.id,
      p_order_id: orderId,
    });
    expect(read.error).not.toBeNull();
  });

  it("the ledger functions: owner, manager and staff may record; a mechanic, a driver, a stranger and the other shop's owner are answered not_allowed; a signed-out visitor can't call them; the cores have no grant", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(900) });
    for (const role of ["owner", "manager", "staff"] as const) {
      const paid = await asStaff(
        bangkok.members[role].db,
        "record_payment",
        bangkok,
        { order_id: order, amount: thb(100), method: "cash" },
      );
      expect(paid.data?.ok, role).toBe(true);
    }
    const request = { order_id: order, amount: thb(100), method: "cash" };
    for (const [who, db] of [
      ["mechanic", bangkok.members.mechanic.db],
      ["driver", bangkok.members.driver.db],
      ["a stranger", outsider.db],
      ["the other shop's owner", owner(newYork)],
    ] as const) {
      for (const fn of [
        "record_payment",
        "record_refund",
        "record_deposit",
      ] as const) {
        const called = await asStaff(db, fn, bangkok, {
          ...request,
          ...(fn === "record_deposit" ? { kind: "deposit_in" } : {}),
        });
        expect(called.data, `${who} ${fn}`).toEqual({
          ok: false,
          reason: "not_allowed",
        });
      }
      const written = await db.rpc("write_off_credit", {
        p_tenant_id: bangkok.id,
        p_order_id: order,
      });
      expect(written.data, `${who} write_off_credit`).toEqual({
        ok: false,
        reason: "not_allowed",
      });
    }
    const anon = await ledger(anonClient(), "record_payment", bangkok, request);
    expect(anon.error).not.toBeNull();
    // Chargebacks and reversals are the server's: no grant to a member.
    for (const fn of ["record_chargeback", "record_reversal"] as const) {
      const called = await ledger(owner(), fn, bangkok, { order_id: order });
      expect(called.error?.code, fn).toBe("42501");
    }
    // The cores, the routine and the sums: no grant to anyone signed in.
    const grants = sql(`
      select p.proname || ' ' || has_function_privilege('authenticated', p.oid, 'execute')
        || ' ' || has_function_privilege('anon', p.oid, 'execute')
      from pg_proc p
      where p.pronamespace = 'platform_private'::regnamespace
        and p.proname in ('record_payment', 'record_refund', 'record_deposit',
          'record_chargeback', 'record_reversal', 'write_off_credit', 'apply_order_credit',
          'order_charges_apply_credit', 'charge_split', 'charge_parts', 'payment_vat',
          'order_balance', 'payment_money', 'order_charge_money', 'ledger_append_only')
      order by 1;`).out.split("\n");
    expect(grants).toHaveLength(15);
    for (const line of grants) expect(line).toMatch(/ false false$/);
    expect(
      (await money(bangkok, order)).paid,
      "only the three members' payments were recorded",
    ).toBe(thb(300));
  });

  it("the currency is held by the payments' own key, with no cascade on update (it goes with the shop on delete); a row can't name another shop's order", async () => {
    const { out } = sql(`
      select conname || ' ' || confdeltype::text || ' ' || confupdtype::text
      from pg_constraint
      where conrelid = 'platform.payments'::regclass and contype = 'f'
      order by conname;`);
    expect(out.split("\n")).toEqual([
      "payments_capture_fkey a a",
      // Goes with the shop on delete (20261219000100); no action on update.
      "payments_currency_fkey c a",
      "payments_deposit_source_fkey a a",
      "payments_order_fkey a a",
      // Who recorded it (Neon PR 2b): a key into platform.users, no action.
      "payments_recorded_by_fkey a a",
      "payments_refunds_fkey a a",
      "payments_reverses_fkey a a",
      // The shop's own row: a whole shop goes with its ledger.
      "payments_tenant_id_fkey c a",
    ]);
    // With the shop's own trigger and the orders', charges' and lines'
    // keys out of the way, the payment's alone refuses a currency change
    // (New York: a shop with no prices, whose keys would answer first).
    const paidOrder = await makeOrder(newYork);
    await serverPays(newYork, paidOrder, 100);
    const { failed } = sql(`
      begin;
      alter table platform.tenants disable trigger user;
      alter table platform.orders drop constraint orders_currency_fkey;
      alter table platform.order_charges drop constraint order_charges_currency_fkey;
      alter table platform.order_lines drop constraint order_lines_currency_fkey;
      update platform.tenants set currency = 'EUR' where id = '${newYork.id}';
      rollback;`);
    expect(failed).toContain("payments_currency_fkey");
    // What the Settings action reads as "the currency is fixed": the keys
    // by name. The list is every key to the shop's currency there is.
    expect(
      isCurrencyLocked({ code: "23503", message: failed.split(/\r?\n/)[0] }),
    ).toBe(true);
    const keys = sql(`
      select conname from pg_constraint
      where contype = 'f' and confrelid = 'platform.tenants'::regclass
        and pg_get_constraintdef(oid) like '%(tenant_id, currency)%'
      order by conname;`).out.split(/\r?\n/);
    expect(keys).toEqual([...CURRENCY_KEYS].sort());
  });
});

describe("a payment: placed oldest due first, its VAT once on its total", () => {
  it("VAT is worked out once per rate group on the payment's total, half up: prices with VAT included (THB), added on top (USD), no decimals (VND)", async () => {
    // Bangkok, VAT included: ฿3,000 is ฿196.26 of VAT.
    const a = await makeOrder(bangkok);
    await addCharge(bangkok, a, {
      total: thb(3000),
      groups: [[VAT_7, thb(3000)]],
    });
    const paidA = await serverPays(bangkok, a, thb(3000));
    // New York, 8.87% on top: $100.00 net is a $108.87 charge.
    const b = await makeOrder(newYork);
    await addCharge(newYork, b, { total: 10_887, groups: [[887, 10_887]] });
    const paidB = await serverPays(newYork, b, 10_887);
    // Saigon, 10% included, no decimals: ₫1,000,000 is ₫90,909 of VAT.
    const c = await makeOrder(saigon);
    await addCharge(saigon, c, {
      total: 1_000_000,
      groups: [[1000, 1_000_000]],
    });
    const paidC = await serverPays(saigon, c, 1_000_000);

    const groupsOf = async (order: string, id: string) =>
      (await payments(order)).find((p) => p.id === id)!.rate_groups;
    expect(await groupsOf(a, paidA.payment_id)).toEqual([
      { rate_bp: 700, gross: "300000", net: "280374", vat: "19626" },
    ]);
    expect(await groupsOf(b, paidB.payment_id)).toEqual([
      { rate_bp: 887, gross: "10887", net: "10000", vat: "887" },
    ]);
    expect(await groupsOf(c, paidC.payment_id)).toEqual([
      { rate_bp: 1000, gross: "1000000", net: "909091", vat: "90909" },
    ]);
  });

  it("one payment covering three month charges gives one VAT figure per group, not a sum of three", async () => {
    const order = await makeOrder(bangkok);
    for (const [kind, month] of [
      ["booking", "01"],
      ["period", "02"],
      ["period", "03"],
    ]) {
      await addCharge(bangkok, order, {
        kind,
        total: thb(3000),
        groups: [[VAT_7, thb(3000)]],
        due_at: `2035-${month}-01T03:00:00Z`,
      });
    }
    const paid = await serverPays(bangkok, order, thb(9000));
    const rows = await payments(order);
    expect(rows).toHaveLength(1);
    // ฿9,000 × 7 ÷ 107 = ฿588.785 → ฿588.79. Charge by charge it would be
    // 3 × ฿196.26 = ฿588.78.
    expect(rows[0].rate_groups).toEqual([
      { rate_bp: 700, gross: "900000", net: "841121", vat: "58879" },
    ]);
    expect(paid.placed).toBe(thb(9000));
    expect((await allocations(order)).map((x) => x.amount)).toEqual([
      thb(3000),
      thb(3000),
      thb(3000),
    ]);
    expect((await money(bangkok, order)).balance).toBe(0);
  });

  it("a charge's allocations add up exactly to its total, rate group by rate group, however the payments fall", async () => {
    const order = await makeOrder(bangkok);
    const charge = await addCharge(bangkok, order, {
      total: 100_003,
      groups: [
        [700, 60_001],
        [1000, 30_001],
      ],
    });
    // Eleven uneven payments, then the rest.
    let left = 100_003;
    for (const amount of [
      1, 7, 13, 999, 3_333, 17, 20_001, 5, 31_415, 11, 9_999,
    ]) {
      await serverPays(bangkok, order, amount);
      left -= amount;
    }
    await serverPays(bangkok, order, left);
    const rows = await allocations(order);
    expect(rows).toHaveLength(12);
    const byRate = new Map<number | null, number>();
    for (const row of rows) {
      expect(
        row.rate_groups.reduce((sum, g) => sum + Number(g.gross), 0),
        "each row's groups add up to it",
      ).toBe(row.amount);
      for (const g of row.rate_groups)
        byRate.set(g.rate_bp, (byRate.get(g.rate_bp) ?? 0) + Number(g.gross));
    }
    expect(Object.fromEntries(byRate)).toEqual({
      700: 60_001,
      1000: 30_001,
      null: 10_001,
    });
    const read = await money(bangkok, order);
    expect(read.charges).toMatchObject([
      { charge_id: charge, allocated: 100_003, open: 0, settled: true },
    ]);
    // Each payment's own VAT differs from the charge's by rounding only:
    // at most one minor unit per rate group per payment (plan §12).
    for (const row of await payments(order)) {
      for (const g of row.rate_groups!) {
        if (g.rate_bp === null) continue;
        const exact = (Number(g.gross) * g.rate_bp) / (10_000 + g.rate_bp);
        expect(Math.abs(Number(g.vat) - exact)).toBeLessThanOrEqual(0.5);
      }
    }
  });

  it("an idempotent payment: the same key answers the first row, once; a key of another order is refused", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(1000) });
    const key = randomUUID();
    const first = taken(
      await staffPays(bangkok, order, thb(400), { idempotency_key: key }),
    );
    const again = taken(
      await staffPays(bangkok, order, thb(400), { idempotency_key: key }),
    );
    expect(again.payment_id).toBe(first.payment_id);
    expect(again.repeat).toBe(true);
    expect(first.repeat).toBeUndefined();
    expect(await payments(order)).toHaveLength(1);
    expect((await money(bangkok, order)).balance).toBe(thb(600));
    // A repeat after the order was paid up is still the first answer, not
    // "overpayment".
    taken(await staffPays(bangkok, order, thb(600)));
    expect(
      taken(await staffPays(bangkok, order, thb(400), { idempotency_key: key }))
        .payment_id,
    ).toBe(first.payment_id);

    const other = await makeOrder(bangkok);
    await addCharge(bangkok, other, { total: thb(1000) });
    const reused = await staffPays(bangkok, other, thb(400), {
      idempotency_key: key,
    });
    expect(reused.error?.message).toBe("key_reused");
    expect(await payments(other)).toHaveLength(0);
  });

  it("an overpayment is refused for staff, who give change in cash; the exact amount open is taken", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(1000) });
    const over = await staffPays(bangkok, order, thb(1000) + 1);
    expect(over.data).toEqual({
      ok: false,
      reason: "overpayment",
      open: thb(1000),
    });
    expect(await payments(order)).toHaveLength(0);
    taken(await staffPays(bangkok, order, thb(400)));
    expect((await staffPays(bangkok, order, thb(600) + 1)).data).toMatchObject({
      reason: "overpayment",
      open: thb(600),
    });
    taken(await staffPays(bangkok, order, thb(600)));
    expect((await staffPays(bangkok, order, 1)).data).toMatchObject({
      reason: "overpayment",
      open: 0,
    });
    expect((await money(bangkok, order)).balance).toBe(0);
  });

  it("the refusal binds the staff wrapper only: the core records a provider row larger than the balance and leaves the excess as credit", async () => {
    const order = await makeOrder(bangkok);
    const charge = await addCharge(bangkok, order, {
      total: thb(1000),
      groups: [[VAT_7, thb(1000)]],
    });
    const paid = taken(
      await ledger(service, "record_payment", bangkok, {
        order_id: order,
        amount: thb(1500),
        method: "promptpay",
        source: "provider",
        provider: "stripe",
        provider_ref: `pi_${randomUUID()}`,
        received_at: RECEIVED,
      }),
    );
    expect(paid).toMatchObject({ placed: thb(1000), balance: -thb(500) });
    const read = await money(bangkok, order);
    expect(read).toMatchObject({ balance: -thb(500), credit: thb(500) });
    expect(read.open).toBe(0);
    expect(await held(bangkok, order)).toEqual({ [charge]: thb(1000) });
    // The rest is taxed at the shop's default profile's rate (7%): the
    // whole ฿1,500 is one group on the payment's tax invoice.
    expect((await payments(order))[0].rate_groups).toEqual([
      { rate_bp: 700, gross: "150000", net: "140187", vat: "9813" },
    ]);
  });

  it("a provider payment for an archived order is recorded: the order is unarchived and flagged; staff are refused there; a canceled order keeps its status and shows the credit", async () => {
    const archived = await makeOrder(bangkok, "archived");
    expect((await staffPays(bangkok, archived, thb(100))).data).toEqual({
      ok: false,
      reason: "order_archived",
    });
    const before = Date.now();
    await serverPays(bangkok, archived, thb(700), { source: "provider" });
    const row = await service
      .from("orders")
      .select("status, archived_at, payment_after_archive_at")
      .eq("id", archived);
    expect(row.data![0]).toMatchObject({ status: "booked", archived_at: null });
    expect(
      Date.parse(row.data![0].payment_after_archive_at!),
    ).toBeGreaterThanOrEqual(before - 5_000);
    expect(await money(bangkok, archived)).toMatchObject({
      balance: -thb(700),
      credit: thb(700),
    });

    const canceled = await makeOrder(bangkok, "canceled");
    await serverPays(bangkok, canceled, thb(300), { source: "provider" });
    const kept = await service
      .from("orders")
      .select("status, payment_after_archive_at")
      .eq("id", canceled);
    expect(kept.data![0]).toEqual({
      status: "canceled",
      payment_after_archive_at: null,
    });
    expect((await money(bangkok, canceled)).credit).toBe(thb(300));
  });

  it("a provider row's received_at is the time passed in, never now; without one it is refused; staff entry is dated now, and not in the future", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(5000) });
    const paid = await serverPays(bangkok, order, thb(100), {
      source: "provider",
      received_at: "2031-03-04T05:06:07Z",
    });
    const missing = await ledger(service, "record_payment", bangkok, {
      order_id: order,
      amount: thb(100),
      method: "transfer",
      source: "provider",
    });
    expect(missing.error?.message).toBe("invalid_request");
    const before = Date.now();
    const byStaff = taken(await staffPays(bangkok, order, thb(100)));
    const future = await staffPays(bangkok, order, thb(100), {
      received_at: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(future.error?.message).toBe("invalid_request");
    const rows = await payments(order);
    expect(rows).toHaveLength(2);
    const provider = rows.find((r) => r.id === paid.payment_id)!;
    expect(Date.parse(provider.received_at)).toBe(
      Date.parse("2031-03-04T05:06:07Z"),
    );
    expect(provider).toMatchObject({ source: "provider", recorded_by: null });
    const cash = rows.find((r) => r.id === byStaff.payment_id)!;
    expect(cash).toMatchObject({
      source: "staff",
      recorded_by: bangkok.members.staff.id,
      method: "cash",
    });
    expect(Date.parse(cash.received_at)).toBeGreaterThanOrEqual(before - 5_000);
    expect(Date.parse(cash.received_at)).toBeLessThanOrEqual(
      Date.now() + 5_000,
    );
  });

  it("staff can't write a provider's row, a card or PromptPay payment, or a withholding; anything unknown is refused", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(5000) });
    for (const more of [
      { source: "provider" },
      { provider: "stripe", provider_ref: "pi_1" },
      { method: "card" },
      { method: "promptpay" },
      { method: "deposit" },
      { kind: "withholding" },
      { surprise: true },
      { amount: 0 },
      { amount: -5 },
      { amount: 1.5 },
    ]) {
      const called = await staffPays(bangkok, order, thb(100), more);
      expect(called.error?.message, JSON.stringify(more)).toBe(
        "invalid_request",
      );
    }
    expect(await payments(order)).toHaveLength(0);
    // The server may record a withholding: placed like a payment, not money
    // on a tax invoice of its own.
    const withheld = await serverPays(bangkok, order, thb(150), {
      kind: "withholding",
      method: null,
    });
    const row = (await payments(order))[0];
    expect(row).toMatchObject({
      id: withheld.payment_id,
      kind: "withholding",
      rate_groups: null,
    });
    expect((await money(bangkok, order)).balance).toBe(thb(4850));
  });
});

describe("refunds, reversals and chargebacks (decisions 34, 35)", () => {
  it("a refund names its payment and never exceeds it; its reversing allocations make the charge unsettled; its VAT is that of what it reverses", async () => {
    const order = await makeOrder(bangkok);
    const charge = await addCharge(bangkok, order, {
      total: thb(3000),
      groups: [[VAT_7, thb(3000)]],
    });
    const first = await serverPays(bangkok, order, thb(1000));
    const second = await serverPays(bangkok, order, thb(2000));
    expect((await money(bangkok, order)).charges[0].settled).toBe(true);

    // More than the payment named: refused, whatever the order holds.
    const tooMuch = await serverRefunds(bangkok, order, thb(1000) + 1, {
      payment_id: first.payment_id,
    });
    expect(tooMuch.data).toEqual({
      ok: false,
      reason: "refund_exceeds_payment",
      left: thb(1000),
    });
    // Not a payment of this order.
    const other = await makeOrder(bangkok);
    const elsewhere = await serverPays(bangkok, other, thb(50));
    expect(
      (
        await serverRefunds(bangkok, order, thb(10), {
          payment_id: elsewhere.payment_id,
        })
      ).data,
    ).toEqual({ ok: false, reason: "invalid_payment" });

    const refund = taken(
      await serverRefunds(bangkok, order, thb(3000 / 5), {
        payment_id: second.payment_id,
      }),
    );
    const row = (await payments(order)).find(
      (p) => p.id === refund.payment_id,
    )!;
    expect(row).toMatchObject({
      kind: "refund",
      refunds_payment_id: second.payment_id,
      amount: thb(600),
      // ฿600 × 7 ÷ 107 = ฿39.25.
      rate_groups: [
        { rate_bp: 700, gross: "60000", net: "56075", vat: "3925" },
      ],
    });
    const reversing = (await allocations(order)).filter(
      (a) => a.payment_id === refund.payment_id,
    );
    expect(reversing).toMatchObject([
      {
        charge_id: charge,
        amount: -thb(600),
        reason: "refund",
        rate_groups: [{ rate_bp: 700, gross: "-60000" }],
      },
    ]);
    const read = await money(bangkok, order);
    expect(read).toMatchObject({ balance: thb(600), open: thb(600) });
    expect(read.charges[0]).toMatchObject({
      settled: false,
      allocated: thb(2400),
    });
    // What is left of the second payment is ฿1,400.
    expect(
      (
        await serverRefunds(bangkok, order, thb(1400) + 1, {
          payment_id: second.payment_id,
        })
      ).data,
    ).toMatchObject({ reason: "refund_exceeds_payment", left: thb(1400) });
  });

  it("a cash refund with no payment named finds one; a card or PromptPay refund must name its payment", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(900) });
    const small = await serverPays(bangkok, order, thb(300));
    const large = await serverPays(bangkok, order, thb(600));
    // ฿500 fits only the larger payment.
    const refund = taken(
      await serverRefunds(bangkok, order, thb(500), { method: "cash" }),
    );
    const row = (await payments(order)).find(
      (p) => p.id === refund.payment_id,
    )!;
    expect(row.refunds_payment_id).toBe(large.payment_id);
    // No single payment has ฿400 left (300 and 100).
    expect(
      (await serverRefunds(bangkok, order, thb(400), { method: "cash" })).data,
    ).toEqual({ ok: false, reason: "refund_exceeds_payment" });
    for (const method of ["card", "promptpay"]) {
      const called = await serverRefunds(bangkok, order, thb(100), { method });
      expect(called.error?.message, method).toBe("invalid_request");
    }
    taken(
      await serverRefunds(bangkok, order, thb(100), {
        method: "card",
        payment_id: small.payment_id,
      }),
    );
    expect((await money(bangkok, order)).balance).toBe(thb(600));
  });

  it("an idempotent refund: the same key answers the first refund, once", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(900) });
    await serverPays(bangkok, order, thb(900));
    const key = randomUUID();
    const first = taken(
      await serverRefunds(bangkok, order, thb(200), { idempotency_key: key }),
    );
    const again = taken(
      await serverRefunds(bangkok, order, thb(200), { idempotency_key: key }),
    );
    expect(again).toMatchObject({
      payment_id: first.payment_id,
      repeat: true,
    });
    expect(
      (await payments(order)).filter((p) => p.kind === "refund"),
    ).toHaveLength(1);
    expect((await money(bangkok, order)).balance).toBe(thb(200));
    // A payment's key is not a refund's.
    const payKey = randomUUID();
    await serverPays(bangkok, order, thb(100), { idempotency_key: payKey });
    const mixed = await serverRefunds(bangkok, order, thb(50), {
      idempotency_key: payKey,
    });
    expect(mixed.error?.message).toBe("key_reused");
  });

  it("refund per setting: staff are refused while staff_can_refund is off and taken once it is on; owners and managers always; the core, called as the server, never asks", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(2000) });
    const paid = await serverPays(bangkok, order, thb(2000));
    const refund = (db: Db) =>
      asStaff(db, "record_refund", bangkok, {
        order_id: order,
        amount: thb(100),
        method: "cash",
        payment_id: paid.payment_id,
      });
    await permissions(bangkok, { staff_can_refund: false });
    expect((await refund(staff())).data).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect((await refund(owner())).data?.ok).toBe(true);
    expect((await refund(bangkok.members.manager.db)).data?.ok).toBe(true);
    // The server's call goes straight to the core.
    taken(
      await serverRefunds(bangkok, order, thb(100), {
        payment_id: paid.payment_id,
      }),
    );
    await permissions(bangkok, { staff_can_refund: true });
    const byStaff = taken(await refund(staff()));
    await permissions(bangkok, { staff_can_refund: false });
    expect((await refund(staff())).data?.reason).toBe("not_allowed");
    const rows = (await payments(order)).filter((p) => p.kind === "refund");
    expect(rows).toHaveLength(4);
    expect(rows.find((r) => r.id === byStaff.payment_id)).toMatchObject({
      source: "staff",
      recorded_by: bangkok.members.staff.id,
    });
    expect((await money(bangkok, order)).balance).toBe(thb(400));
  });

  it("a reversal of a refund puts the money back and the charge is settled again; a reversal is made once", async () => {
    const order = await makeOrder(bangkok);
    const charge = await addCharge(bangkok, order, { total: thb(1000) });
    const paid = await serverPays(bangkok, order, thb(1000));
    const refund = taken(
      await serverRefunds(bangkok, order, thb(400), {
        payment_id: paid.payment_id,
      }),
    );
    expect(await money(bangkok, order)).toMatchObject({
      balance: thb(400),
      open: thb(400),
    });
    const reversal = taken(
      await ledger(service, "record_reversal", bangkok, {
        order_id: order,
        reverses_payment_id: refund.payment_id,
        source: "provider",
        received_at: RECEIVED,
      }),
    );
    expect(reversal).toMatchObject({ kind: "reversal", amount: thb(400) });
    const read = await money(bangkok, order);
    expect(read).toMatchObject({ balance: 0, open: 0, credit: 0 });
    expect(read.charges[0]).toMatchObject({
      charge_id: charge,
      settled: true,
      allocated: thb(1000),
    });
    // The money went back to its payment and was applied again from there.
    const rows = await allocations(order);
    expect(rows.map((r) => [r.payment_id, r.amount, r.reason])).toEqual([
      [paid.payment_id, thb(1000), "receipt"],
      [refund.payment_id, -thb(400), "refund"],
      [paid.payment_id, thb(400), "credit"],
    ]);
    const again = await ledger(service, "record_reversal", bangkok, {
      order_id: order,
      reverses_payment_id: refund.payment_id,
      source: "provider",
      received_at: RECEIVED,
    });
    expect(again.data).toEqual({ ok: false, reason: "already_reversed" });
    // A payment can't be reversed (that is a refund or a chargeback).
    const wrong = await ledger(service, "record_reversal", bangkok, {
      order_id: order,
      reverses_payment_id: paid.payment_id,
      source: "provider",
      received_at: RECEIVED,
    });
    expect(wrong.data).toEqual({ ok: false, reason: "invalid_payment" });
  });

  it("a chargeback takes the payment back: its charge is open, the balance rises, and the order has an open chargeback; its reversal settles the charge again", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, {
      total: thb(1000),
      groups: [[VAT_7, thb(1000)]],
    });
    const paid = await serverPays(bangkok, order, thb(1000));
    const chargeback = taken(
      await ledger(service, "record_chargeback", bangkok, {
        order_id: order,
        payment_id: paid.payment_id,
        source: "provider",
        provider: "stripe",
        provider_ref: `dp_${randomUUID()}`,
        received_at: RECEIVED,
      }),
    );
    expect(chargeback).toMatchObject({
      kind: "chargeback",
      amount: thb(1000),
      placed: -thb(1000),
      balance: thb(1000),
    });
    let read = await money(bangkok, order);
    expect(read).toMatchObject({
      balance: thb(1000),
      open: thb(1000),
      open_chargeback: true,
    });
    expect(read.charges[0].settled).toBe(false);
    expect(
      (await payments(order)).find((p) => p.id === chargeback.payment_id),
    ).toMatchObject({
      reverses_payment_id: paid.payment_id,
      rate_groups: [
        { rate_bp: 700, gross: "100000", net: "93458", vat: "6542" },
      ],
    });
    // One chargeback per payment.
    const twice = await ledger(service, "record_chargeback", bangkok, {
      order_id: order,
      payment_id: paid.payment_id,
      source: "provider",
      received_at: RECEIVED,
    });
    expect(twice.data).toEqual({ ok: false, reason: "already_charged_back" });

    taken(
      await ledger(service, "record_reversal", bangkok, {
        order_id: order,
        reverses_payment_id: chargeback.payment_id,
        source: "provider",
        received_at: RECEIVED,
      }),
    );
    read = await money(bangkok, order);
    expect(read).toMatchObject({
      balance: 0,
      open: 0,
      open_chargeback: false,
    });
    expect(read.charges[0].settled).toBe(true);
  });
});

describe("deposits and holds: never in the balance (decisions 36, 37, 42)", () => {
  it("a deposit taken and returned changes the deposit held and never the balance or what is open", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(1000), deposit: thb(3000) });
    const taken_ = taken(
      await asStaff(staff(), "record_deposit", bangkok, {
        order_id: order,
        kind: "deposit_in",
        amount: thb(3000),
        method: "cash",
      }),
    );
    let read = await money(bangkok, order);
    expect(read).toMatchObject({
      balance: thb(1000),
      open: thb(1000),
      credit: 0,
      paid: 0,
      deposit_required: thb(3000),
      deposit_held: thb(3000),
    });
    // A deposit is never applied to a charge.
    expect(await allocations(order)).toEqual([]);
    // More than was taken can't be returned.
    const tooMuch = await asStaff(staff(), "record_deposit", bangkok, {
      order_id: order,
      kind: "deposit_out",
      amount: thb(3000) + 1,
      method: "cash",
      deposit_source_id: taken_.payment_id,
    });
    expect(tooMuch.data).toEqual({
      ok: false,
      reason: "deposit_exceeded",
      left: thb(3000),
    });
    const back = taken(
      await asStaff(staff(), "record_deposit", bangkok, {
        order_id: order,
        kind: "deposit_out",
        amount: thb(3000),
        method: "cash",
        deposit_source_id: taken_.payment_id,
      }),
    );
    read = await money(bangkok, order);
    expect(read).toMatchObject({
      balance: thb(1000),
      deposit_held: 0,
      paid: 0,
    });
    // The bank failed the return: its reversal puts the deposit back, and
    // the balance is as it was.
    taken(
      await ledger(service, "record_reversal", bangkok, {
        order_id: order,
        reverses_payment_id: back.payment_id,
        source: "system",
        received_at: RECEIVED,
      }),
    );
    expect(await money(bangkok, order)).toMatchObject({
      balance: thb(1000),
      deposit_held: thb(3000),
    });
  });

  it("a kept cash deposit becomes a deposit_capture plus a payment allocated to the charge: the balance and the deposit held each fall by the amount", async () => {
    const order = await makeOrder(bangkok);
    const charge = await addCharge(bangkok, order, {
      kind: "late_return",
      total: thb(800),
      groups: [[VAT_7, thb(800)]],
    });
    const deposit = taken(
      await asStaff(staff(), "record_deposit", bangkok, {
        order_id: order,
        kind: "deposit_in",
        amount: thb(3000),
        method: "cash",
      }),
    );
    // Staff can't keep more than is open on the order.
    const over = await asStaff(staff(), "record_deposit", bangkok, {
      order_id: order,
      kind: "deposit_capture",
      amount: thb(800) + 1,
      deposit_source_id: deposit.payment_id,
    });
    expect(over.data).toEqual({
      ok: false,
      reason: "overpayment",
      open: thb(800),
    });
    const kept = taken(
      await asStaff(staff(), "record_deposit", bangkok, {
        order_id: order,
        kind: "deposit_capture",
        amount: thb(500),
        deposit_source_id: deposit.payment_id,
      }),
    );
    const rows = await payments(order);
    const capture = rows.find((r) => r.id === kept.capture_id)!;
    const payment = rows.find((r) => r.id === kept.payment_id)!;
    expect(capture).toMatchObject({
      kind: "deposit_capture",
      amount: thb(500),
      deposit_source_id: deposit.payment_id,
      method: null,
    });
    expect(payment).toMatchObject({
      kind: "payment",
      method: "deposit",
      capture_id: capture.id,
      amount: thb(500),
      // Its own tax invoice and VAT, the same as any payment.
      rate_groups: [
        { rate_bp: 700, gross: "50000", net: "46729", vat: "3271" },
      ],
    });
    expect(await allocations(order)).toMatchObject([
      {
        payment_id: payment.id,
        charge_id: charge,
        amount: thb(500),
        reason: "receipt",
      },
    ]);
    expect(await money(bangkok, order)).toMatchObject({
      balance: thb(300),
      open: thb(300),
      paid: thb(500),
      deposit_held: thb(2500),
    });
    // The rest can be returned, and no more.
    const back = await asStaff(staff(), "record_deposit", bangkok, {
      order_id: order,
      kind: "deposit_out",
      amount: thb(2500) + 1,
      method: "cash",
      deposit_source_id: deposit.payment_id,
    });
    expect(back.data).toMatchObject({
      reason: "deposit_exceeded",
      left: thb(2500),
    });
  });

  it("a card hold is not money: holds and releases never touch the balance or the deposit held; staff can't write them; a hold is never returned and money never released", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(1000) });
    for (const kind of ["deposit_hold", "deposit_release"]) {
      const called = await asStaff(staff(), "record_deposit", bangkok, {
        order_id: order,
        kind,
        amount: thb(100),
        method: "cash",
      });
      expect(called.error?.message, kind).toBe("invalid_request");
    }
    const hold = taken(
      await serverDeposit(bangkok, order, "deposit_hold", thb(5000), {
        source: "provider",
      }),
    );
    const cash = taken(
      await serverDeposit(bangkok, order, "deposit_in", thb(2000)),
    );
    expect(await money(bangkok, order)).toMatchObject({
      balance: thb(1000),
      deposit_held: thb(2000),
      holds_open: thb(5000),
      paid: 0,
    });
    // The platform never converts one into the other (decision 37).
    expect(
      (
        await serverDeposit(bangkok, order, "deposit_out", thb(100), {
          deposit_source_id: hold.payment_id,
        })
      ).data,
    ).toEqual({ ok: false, reason: "invalid_deposit" });
    expect(
      (
        await serverDeposit(bangkok, order, "deposit_release", thb(100), {
          deposit_source_id: cash.payment_id,
        })
      ).data,
    ).toEqual({ ok: false, reason: "invalid_deposit" });
    taken(
      await serverDeposit(bangkok, order, "deposit_release", thb(5000), {
        deposit_source_id: hold.payment_id,
      }),
    );
    expect(await money(bangkok, order)).toMatchObject({
      balance: thb(1000),
      deposit_held: thb(2000),
      holds_open: 0,
      paid: 0,
    });
  });

  it("after any sequence of captures and releases a hold's captures and releases never exceed it, and equal it once it is used up", async () => {
    // A small generator with a fixed seed: the same sequences every run.
    let seed = 20261130;
    const random = (below: number) => {
      seed = (seed * 48_271) % 2_147_483_647;
      return seed % Math.floor(below);
    };
    for (let round = 0; round < 6; round++) {
      const order = await makeOrder(saigon);
      await addCharge(saigon, order, { total: 10_000_000 });
      const size = 100_000 + random(900_000);
      const hold = taken(
        await serverDeposit(saigon, order, "deposit_hold", size),
      );
      let used = 0;
      let captured = 0;
      for (let step = 0; step < 8; step++) {
        const kind = random(2) === 0 ? "deposit_capture" : "deposit_release";
        const amount = 1 + random(size / 3);
        const called = await serverDeposit(saigon, order, kind, amount, {
          deposit_source_id: hold.payment_id,
        });
        if (used + amount > size) {
          expect(called.data, `${round}.${step}`).toEqual({
            ok: false,
            reason: "deposit_exceeded",
            left: size - used,
          });
        } else {
          expect(called.data?.ok, `${round}.${step}`).toBe(true);
          used += amount;
          if (kind === "deposit_capture") captured += amount;
        }
        const read = await money(saigon, order);
        expect(read.holds_open, `${round}.${step}`).toBe(size - used);
        // A capture is money (its payment); a release is nothing.
        expect(read.paid, `${round}.${step}`).toBe(captured);
        expect(read.balance).toBe(10_000_000 - captured);
        expect(read.deposit_held).toBe(0);
      }
      // Let the rest go: hold = captures + releases.
      if (used < size) {
        taken(
          await serverDeposit(saigon, order, "deposit_release", size - used, {
            deposit_source_id: hold.payment_id,
          }),
        );
      }
      const { out } = sql(`
        select (select amount from platform.payments where id = '${hold.payment_id}')
          - coalesce(sum(amount), 0)
        from platform.payments where deposit_source_id = '${hold.payment_id}';`);
      expect(out).toBe("0");
      expect((await money(saigon, order)).holds_open).toBe(0);
    }
  });

  it("deposit_needs_tax_invoice() in both modes: none (the default) leaves a deposit row without VAT; on receipt gives a deposit_in and a deposit_out their rate groups; never a hold, a release or a capture", async () => {
    const answers = (tenant: TestTenant) =>
      sql(`
        select k || ' ' || platform_private.deposit_needs_tax_invoice('${tenant.id}', k)
        from unnest(array['deposit_in', 'deposit_out', 'deposit_hold', 'deposit_release',
          'deposit_capture', 'payment']) k;`).out.split("\n");
    expect(
      sql(
        `select deposit_vat_mode from platform.tenants where id = '${saigon.id}';`,
      ).out,
    ).toBe("none");
    expect(answers(saigon)).toEqual([
      "deposit_in false",
      "deposit_out false",
      "deposit_hold false",
      "deposit_release false",
      "deposit_capture false",
      "payment false",
    ]);
    const order = await makeOrder(saigon);
    const plain = taken(
      await serverDeposit(saigon, order, "deposit_in", 2_000_000),
    );
    expect((await payments(order))[0].rate_groups).toBeNull();

    // The setting is not shown to shops: there is no screen and no
    // function for it, and no member can write it.
    for (const db of [owner(saigon), staff(saigon)]) {
      const written = await db
        .from("tenants")
        .update({ deposit_vat_mode: "on_receipt" } as never)
        .eq("id", saigon.id)
        .select("id");
      expect(written.data ?? []).toEqual([]);
    }
    const { failed } = sql(
      `update platform.tenants set deposit_vat_mode = 'on_receipt' where id = '${saigon.id}';`,
    );
    expect(failed).toBe("");
    try {
      expect(answers(saigon)).toEqual([
        "deposit_in true",
        "deposit_out true",
        "deposit_hold false",
        "deposit_release false",
        "deposit_capture false",
        "payment false",
      ]);
      const taxed = taken(
        await serverDeposit(saigon, order, "deposit_in", 1_100_000),
      );
      const out = taken(
        await serverDeposit(saigon, order, "deposit_out", 550_000, {
          deposit_source_id: taxed.payment_id,
        }),
      );
      const hold = taken(
        await serverDeposit(saigon, order, "deposit_hold", 700_000),
      );
      const rows = await payments(order);
      const groups = (id: string) => rows.find((r) => r.id === id)!.rate_groups;
      // 10%, the shop's default profile.
      expect(groups(taxed.payment_id)).toEqual([
        { rate_bp: 1000, gross: "1100000", net: "1000000", vat: "100000" },
      ]);
      expect(groups(out.payment_id)).toEqual([
        { rate_bp: 1000, gross: "550000", net: "500000", vat: "50000" },
      ]);
      expect(groups(hold.payment_id)).toBeNull();
      // Rows written under the other mode are as they were.
      expect(groups(plain.payment_id)).toBeNull();
    } finally {
      sql(
        `update platform.tenants set deposit_vat_mode = 'none' where id = '${saigon.id}';`,
      );
    }
  });

  it("a three-month rental asks for its deposit on the first charge only: a month's charge can't carry one, and the order's deposit is the booking's", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, {
      kind: "booking",
      total: thb(3000),
      deposit: thb(5000),
      due_at: "2035-01-01T03:00:00Z",
    });
    for (const month of ["02", "03"]) {
      await addCharge(bangkok, order, {
        kind: "period",
        total: thb(3000),
        due_at: `2035-${month}-01T03:00:00Z`,
      });
    }
    for (const kind of ["period", "extension", "late_return", "swap"]) {
      const refused = await service.from("order_charges").insert({
        tenant_id: bangkok.id,
        order_id: order,
        kind,
        currency: "THB",
        priced_at: "2035-01-01T00:00:00Z",
        total: thb(3000),
        tax_total: 0,
        deposit: thb(5000),
        snapshot: {},
      });
      expect(refused.error?.message, kind).toContain(
        "order_charges_deposit_kind_check",
      );
    }
    const read = await money(bangkok, order);
    expect(read).toMatchObject({
      balance: thb(9000),
      deposit_required: thb(5000),
      deposit_held: 0,
    });
    // Taking it changes nothing that is owed.
    taken(
      await asStaff(staff(), "record_deposit", bangkok, {
        order_id: order,
        kind: "deposit_in",
        amount: thb(5000),
        method: "cash",
      }),
    );
    expect(await money(bangkok, order)).toMatchObject({
      balance: thb(9000),
      open: thb(9000),
      deposit_required: thb(5000),
      deposit_held: thb(5000),
    });
  });
});

describe("credit, applied automatically (⚑ 4)", () => {
  it("a charge added to an order with credit is paid from it with no call: marked from credit, with no new payment row and the original payment's rate groups unchanged", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, {
      total: thb(1000),
      groups: [[VAT_7, thb(1000)]],
    });
    const paid = await serverPays(bangkok, order, thb(2500), {
      source: "provider",
    });
    const before = await payments(order);
    expect(before).toHaveLength(1);
    const groupsBefore = sql(
      `select rate_groups::text, xmin from platform.payments where id = '${paid.payment_id}';`,
    ).out;

    // A direct insert by the service role: nothing but the insert.
    const next = await addCharge(bangkok, order, {
      kind: "extension",
      total: thb(1200),
      groups: [[VAT_7, thb(1200)]],
    });
    const rows = await allocations(order);
    expect(rows.map((r) => [r.payment_id, r.amount, r.reason])).toEqual([
      [paid.payment_id, thb(1000), "receipt"],
      [paid.payment_id, thb(1200), "credit"],
    ]);
    expect(rows[1]).toMatchObject({
      charge_id: next,
      rate_groups: [{ rate_bp: 700, gross: "120000" }],
    });
    // No new payment row; the first is the same row, byte for byte.
    expect(await payments(order)).toEqual(before);
    expect(
      sql(
        `select rate_groups::text, xmin from platform.payments where id = '${paid.payment_id}';`,
      ).out,
    ).toBe(groupsBefore);
    const read = await money(bangkok, order);
    expect(read).toMatchObject({
      balance: -thb(300),
      open: 0,
      credit: thb(300),
    });
    expect(read.charges.find((c) => c.charge_id === next)).toMatchObject({
      settled: true,
      from_credit: thb(1200),
    });
    // A larger one takes what is left and stays part paid.
    const third = await addCharge(bangkok, order, {
      kind: "addition",
      total: thb(1000),
    });
    const after = await money(bangkok, order);
    expect(after).toMatchObject({
      balance: thb(700),
      open: thb(700),
      credit: 0,
    });
    expect(after.charges.find((c) => c.charge_id === third)).toMatchObject({
      settled: false,
      allocated: thb(300),
      from_credit: thb(300),
    });
    expect(await payments(order)).toEqual(before);
  });

  it("oldest due first, due or not yet due: a booking, two periods, an extension and an addition; then created_at, then kind, then id", async () => {
    const order = await makeOrder(bangkok);
    // Made out of order on purpose. The booking has no due_at: it is due
    // when it was made (now); the others are years ahead.
    const period2 = await addCharge(bangkok, order, {
      kind: "period",
      total: 100,
      due_at: "2036-03-01T03:00:00Z",
    });
    const extension = await addCharge(bangkok, order, {
      kind: "extension",
      total: 100,
      due_at: "2036-04-01T03:00:00Z",
    });
    const booking = await addCharge(bangkok, order, {
      kind: "booking",
      total: 100,
    });
    const period1 = await addCharge(bangkok, order, {
      kind: "period",
      total: 100,
      due_at: "2036-02-01T03:00:00Z",
    });
    const addition = await addCharge(bangkok, order, {
      kind: "addition",
      total: 100,
      due_at: "2036-03-15T03:00:00Z",
    });
    const expected = [booking, period1, period2, addition, extension];
    for (let n = 1; n <= 5; n++) {
      await serverPays(bangkok, order, 100);
      const read = await money(bangkok, order);
      expect(
        read.charges.filter((c) => c.settled).map((c) => c.charge_id),
        `after payment ${n}`,
      ).toEqual(expected.slice(0, n));
    }

    // Tie-breaks. Three charges due at the same moment, written in one
    // statement so that created_at is the same too: the kind decides
    // (booking, period, extension, addition, the rest).
    const tied = await makeOrder(bangkok);
    const due = "2036-06-01T03:00:00Z";
    const row = (kind: string) =>
      `('${bangkok.id}', '${tied}', '${kind}', 'THB', now(), '${due}', 100, 0, '{}')`;
    const made = sql(`
      insert into platform.order_charges
        (tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, snapshot)
      values ${row("late_return")}, ${row("addition")}, ${row("period")}, ${row("extension")},
        ${row("period")}
      returning id || ' ' || kind;`);
    expect(made.failed).toBe("");
    const ids = made.out
      .split("\n")
      .filter((l) => l.includes(" "))
      .map((l) => l.split(" ") as [string, string]);
    const ofKind = (kind: string) =>
      ids
        .filter(([, k]) => k === kind)
        .map(([id]) => id)
        .sort();
    const order2 = [
      ...ofKind("period"), // two of a kind: by id
      ...ofKind("extension"),
      ...ofKind("addition"),
      ...ofKind("late_return"),
    ];
    // An earlier created_at wins over the kind, at the same due time.
    const earlier = sql(`
      insert into platform.order_charges
        (tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, snapshot,
          created_at)
      values ('${bangkok.id}', '${tied}', 'late_return', 'THB', now(), '${due}', 100, 0, '{}',
        now() - interval '1 hour')
      returning id;`).out.split("\n")[0];
    const sequence = [earlier, ...order2];
    for (let n = 1; n <= sequence.length; n++) {
      await serverPays(bangkok, tied, 100);
      const read = await money(bangkok, tied);
      expect(
        read.charges.filter((c) => c.settled).map((c) => c.charge_id),
        `tie-break ${n}`,
      ).toEqual(sequence.slice(0, n));
    }
  });

  it("never across orders: credit on one order of a customer leaves the open charge of another untouched, and an allocation that joins two orders is refused by the keys", async () => {
    const customer = await service
      .from("customers")
      .insert({ tenant_id: bangkok.id, full_name: "Two orders" })
      .select("id");
    const withCredit = await makeOrder(bangkok);
    const owing = await makeOrder(bangkok);
    await service
      .from("orders")
      .update({ customer_id: customer.data![0].id })
      .in("id", [withCredit, owing]);
    const paid = await serverPays(bangkok, withCredit, thb(900));
    const charge = await addCharge(bangkok, owing, { total: thb(500) });
    // Something happens on each order: nothing crosses.
    await addCharge(bangkok, owing, { kind: "addition", total: thb(100) });
    await serverPays(bangkok, withCredit, thb(50));
    expect(await money(bangkok, withCredit)).toMatchObject({
      balance: -thb(950),
      credit: thb(950),
    });
    expect(await money(bangkok, owing)).toMatchObject({
      balance: thb(600),
      open: thb(600),
      paid: 0,
    });
    expect(await allocations(owing)).toEqual([]);
    expect(await allocations(withCredit)).toEqual([]);

    // As the tables' owner, past every grant: the keys refuse a row that
    // joins a payment of one order to a charge of another, either way.
    for (const orderOfRow of [withCredit, owing]) {
      const { failed } = sql(`
        insert into platform.payment_allocations
          (tenant_id, order_id, payment_id, charge_id, amount, reason, rate_groups)
        values ('${bangkok.id}', '${orderOfRow}', '${paid.payment_id}', '${charge}', 100,
          'credit', '[]');`);
      expect(failed).toMatch(/payment_allocations_(payment|charge)_fkey/);
    }
    // And a refund can't name a payment of another order.
    const { failed } = sql(`
      insert into platform.payments
        (tenant_id, order_id, kind, method, amount, currency, refunds_payment_id, source,
          received_at)
      values ('${bangkok.id}', '${owing}', 'refund', 'cash', 100, 'THB', '${paid.payment_id}',
        'system', now());`);
    expect(failed).toContain("payments_refunds_fkey");
  });

  it("cancelling an order with payments voids its charges and leaves the payments as credit; nothing is applied (decision 18)", async () => {
    const order = await makeOrder(bangkok);
    const first = await addCharge(bangkok, order, {
      total: thb(1000),
      groups: [[VAT_7, thb(1000)]],
    });
    await addCharge(bangkok, order, {
      kind: "period",
      total: thb(1000),
      due_at: "2036-01-01T00:00:00Z",
    });
    const paid = await serverPays(bangkok, order, thb(1400));
    const cancelled = await staff().rpc("cancel_order", {
      p_tenant_id: bangkok.id,
      p_order_id: order,
    });
    expect(cancelled.data).toMatchObject({ ok: true });
    const read = await money(bangkok, order);
    expect(read).toMatchObject({
      balance: -thb(1400),
      credit: thb(1400),
      open: 0,
      paid: thb(1400),
    });
    expect(read.charges.map((c) => [c.status, c.allocated])).toEqual([
      ["void", 0],
      ["void", 0],
    ]);
    // The void released the money in rows, on the payment it came from.
    expect(
      (await allocations(order))
        .map((r) => [
          r.payment_id === paid.payment_id,
          r.charge_id === first ? "first" : "second",
          r.amount,
          r.reason,
        ])
        .sort((x, y) => Number(x[2]) - Number(y[2])),
    ).toEqual([
      [true, "first", -thb(1000), "void"],
      [true, "second", -thb(400), "void"],
      [true, "second", thb(400), "receipt"],
      [true, "first", thb(1000), "receipt"],
    ]);
    expect(await payments(order)).toHaveLength(1);
  });

  it("a part void pays the order's other open charges; un-voiding pays the charge again, and leaves it open when the credit was refunded in between; a void charge's allocations add up to 0", async () => {
    const order = await makeOrder(bangkok);
    const first = await addCharge(bangkok, order, { total: thb(1000) });
    const second = await addCharge(bangkok, order, {
      kind: "period",
      total: thb(800),
      due_at: "2036-01-01T00:00:00Z",
    });
    const paid = await serverPays(bangkok, order, thb(1000));
    expect(await held(bangkok, order)).toEqual({
      [first]: thb(1000),
      [second]: 0,
    });

    await setChargeStatus(first, "void");
    // The freed ฿1,000 pays the ฿800 that is open; ฿200 is credit.
    expect(await held(bangkok, order)).toEqual({
      [first]: 0,
      [second]: thb(800),
    });
    expect(await money(bangkok, order)).toMatchObject({
      balance: -thb(200),
      credit: thb(200),
      open: 0,
    });

    await setChargeStatus(first, "open");
    // It starts from 0 and takes the ฿200 that is still unplaced.
    expect(await held(bangkok, order)).toEqual({
      [first]: thb(200),
      [second]: thb(800),
    });
    expect(await money(bangkok, order)).toMatchObject({
      balance: thb(800),
      open: thb(800),
      credit: 0,
    });

    // Void again, refund the credit, un-void: the charge is simply open.
    await setChargeStatus(first, "void");
    expect((await money(bangkok, order)).credit).toBe(thb(200));
    taken(
      await serverRefunds(bangkok, order, thb(200), {
        payment_id: paid.payment_id,
      }),
    );
    expect(await money(bangkok, order)).toMatchObject({
      balance: 0,
      credit: 0,
    });
    await setChargeStatus(first, "open");
    expect(await held(bangkok, order)).toEqual({
      [first]: 0,
      [second]: thb(800),
    });
    expect(await money(bangkok, order)).toMatchObject({
      balance: thb(1000),
      open: thb(1000),
      credit: 0,
    });
    // Every row is still there; the void charge's rows added up to 0 each
    // time it was void (the invariants at the end of the file check it for
    // every order).
    expect(await payments(order)).toHaveLength(2);
    expect(brokenInvariants(bangkok)).toEqual([]);
  });

  it("the accountant's swap, with unplaced money: a ฿1,800 charge, ฿1,500 from credit, and the ฿300 payment's VAT is ฿19.63", async () => {
    const order = await makeOrder(bangkok);
    const old = await addCharge(bangkok, order, {
      total: thb(3000),
      groups: [[VAT_7, thb(3000)]],
    });
    const first = await serverPays(bangkok, order, thb(3000));
    // The old period's unused part comes back (here: the charge is voided
    // and replaced by what was used), leaving ฿1,500 of credit.
    await setChargeStatus(old, "void");
    await addCharge(bangkok, order, {
      kind: "difference",
      total: thb(1500),
      groups: [[VAT_7, thb(1500)]],
    });
    expect((await money(bangkok, order)).credit).toBe(thb(1500));
    const swap = await addCharge(bangkok, order, {
      kind: "swap",
      total: thb(1800),
      groups: [[VAT_7, thb(1800)]],
    });
    let read = await money(bangkok, order);
    expect(read).toMatchObject({ balance: thb(300), open: thb(300) });
    expect(read.charges.find((c) => c.charge_id === swap)).toMatchObject({
      from_credit: thb(1500),
      open: thb(300),
    });
    // Staff can take exactly what is left, and its invoice is on that.
    const rest = taken(
      await asStaff(staff(), "record_payment", bangkok, {
        order_id: order,
        amount: thb(300),
        method: "cash",
      }),
    );
    const rows = await payments(order);
    expect(rows.find((r) => r.id === rest.payment_id)!.rate_groups).toEqual([
      { rate_bp: 700, gross: "30000", net: "28037", vat: "1963" },
    ]);
    // The first invoice is not touched: ฿196.26 on the ฿3,000. Across both
    // it is ฿215.89, the VAT on the ฿3,300 paid in all.
    expect(rows.find((r) => r.id === first.payment_id)!.rate_groups).toEqual([
      { rate_bp: 700, gross: "300000", net: "280374", vat: "19626" },
    ]);
    expect(rows).toHaveLength(2);
    read = await money(bangkok, order);
    expect(read).toMatchObject({ balance: 0, open: 0, credit: 0 });
  });

  it("the accountant's swap, with a credit charge: −฿1,500 set against the ฿1,800 charge by a credit_applied row that adds up to 0 and is in no sum; the ฿300 payment's VAT is ฿19.63", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, {
      total: thb(3000),
      groups: [[VAT_7, thb(3000)]],
    });
    await serverPays(bangkok, order, thb(3000));
    // With nothing open, a credit charge stays as the order's credit.
    const credit = await addCharge(bangkok, order, {
      kind: "difference",
      total: -thb(1500),
      groups: [[VAT_7, -thb(1500)]],
    });
    let read = await money(bangkok, order);
    expect(read).toMatchObject({
      balance: -thb(1500),
      credit: thb(1500),
      open: 0,
      paid: thb(3000),
    });
    expect(await payments(order)).toHaveLength(1);

    const swap = await addCharge(bangkok, order, {
      kind: "swap",
      total: thb(1800),
      groups: [[VAT_7, thb(1800)]],
    });
    const rows = await payments(order);
    expect(rows).toHaveLength(2);
    const applied = rows[1];
    expect(applied).toMatchObject({
      kind: "credit_applied",
      amount: thb(1500),
      method: null,
      source: "system",
      recorded_by: null,
      rate_groups: null,
    });
    expect(
      (await allocations(order))
        .filter((a) => a.payment_id === applied.id)
        .map((a) => [a.charge_id, a.amount, a.reason, a.rate_groups]),
    ).toEqual([
      [credit, -thb(1500), "transfer", [{ rate_bp: 700, gross: "-150000" }]],
      [swap, thb(1500), "transfer", [{ rate_bp: 700, gross: "150000" }]],
    ]);
    // Not money: paid is still the ฿3,000, and ฿300 is owed.
    read = await money(bangkok, order);
    expect(read).toMatchObject({
      balance: thb(300),
      open: thb(300),
      credit: 0,
      paid: thb(3000),
    });
    expect(read.charges.find((c) => c.charge_id === credit)).toMatchObject({
      settled: true,
      allocated: -thb(1500),
    });
    const rest = taken(
      await asStaff(staff(), "record_payment", bangkok, {
        order_id: order,
        amount: thb(300),
        method: "cash",
      }),
    );
    expect(
      (await payments(order)).find((r) => r.id === rest.payment_id)!
        .rate_groups,
    ).toEqual([{ rate_bp: 700, gross: "30000", net: "28037", vat: "1963" }]);
    expect(await money(bangkok, order)).toMatchObject({ balance: 0, open: 0 });
  });

  it("a credit charge on an order nobody has paid yet lowers what is owed at once; voiding either side undoes the credit_applied row", async () => {
    const order = await makeOrder(bangkok);
    const charge = await addCharge(bangkok, order, { total: thb(1000) });
    const credit = await addCharge(bangkok, order, {
      kind: "difference",
      total: -thb(300),
    });
    expect(await money(bangkok, order)).toMatchObject({
      balance: thb(700),
      open: thb(700),
      credit: 0,
      paid: 0,
    });
    // Staff can pay ฿700 and no more.
    expect((await staffPays(bangkok, order, thb(700) + 1)).data).toMatchObject({
      reason: "overpayment",
      open: thb(700),
    });
    // The credit charge is voided: the ฿300 it gave is taken back.
    await setChargeStatus(credit, "void");
    let read = await money(bangkok, order);
    expect(read).toMatchObject({ balance: thb(1000), open: thb(1000) });
    expect(await held(bangkok, order)).toEqual({ [charge]: 0, [credit]: 0 });
    const rows = await payments(order);
    expect(rows.map((r) => r.kind)).toEqual([
      "credit_applied",
      "credit_applied",
    ]);
    expect(rows[1].reverses_payment_id).toBe(rows[0].id);
    // Back again: applied again, by a new row.
    await setChargeStatus(credit, "open");
    read = await money(bangkok, order);
    expect(read).toMatchObject({ balance: thb(700), open: thb(700) });
    expect(await payments(order)).toHaveLength(3);
    // The charge it paid is voided: the credit charge is the order's credit.
    await setChargeStatus(charge, "void");
    read = await money(bangkok, order);
    expect(read).toMatchObject({
      balance: -thb(300),
      credit: thb(300),
      open: 0,
    });
    expect(await held(bangkok, order)).toEqual({ [charge]: 0, [credit]: 0 });
  });

  it("a credit charge with nothing open stays as credit, and a refund settles it, naming the payment the money goes back from", async () => {
    const order = await makeOrder(bangkok);
    const charge = await addCharge(bangkok, order, {
      total: thb(1000),
      groups: [[VAT_7, thb(1000)]],
    });
    const paid = await serverPays(bangkok, order, thb(1000));
    const credit = await addCharge(bangkok, order, {
      kind: "early_return",
      total: -thb(400),
      groups: [[VAT_7, -thb(400)]],
    });
    expect(await money(bangkok, order)).toMatchObject({
      balance: -thb(400),
      credit: thb(400),
    });
    const refund = taken(
      await serverRefunds(bangkok, order, thb(400), { method: "cash" }),
    );
    const row = (await payments(order)).find(
      (p) => p.id === refund.payment_id,
    )!;
    expect(row).toMatchObject({
      refunds_payment_id: paid.payment_id,
      // The credit note carries the VAT of what it reverses.
      rate_groups: [
        { rate_bp: 700, gross: "40000", net: "37383", vat: "2617" },
      ],
    });
    expect(
      (await allocations(order)).filter((a) => a.payment_id === row.id),
    ).toMatchObject([
      { charge_id: credit, amount: -thb(400), reason: "refund" },
    ]);
    const read = await money(bangkok, order);
    expect(read).toMatchObject({
      balance: 0,
      credit: 0,
      open: 0,
      paid: thb(600),
    });
    expect(await held(bangkok, order)).toEqual({
      [charge]: thb(1000),
      [credit]: -thb(400),
    });
    // Nothing is left to refund but the money on the settled charge.
    expect(
      (
        await serverRefunds(bangkok, order, thb(600) + 1, {
          payment_id: paid.payment_id,
        })
      ).data,
    ).toMatchObject({ reason: "refund_exceeds_payment", left: thb(600) });
  });

  it("a provider overpayment's rest is taxed at the default profile's rate and pays the next charge", async () => {
    // Saigon: 10% by default; the charge here is at 8%.
    const order = await makeOrder(saigon);
    await addCharge(saigon, order, {
      total: 1_080_000,
      groups: [[800, 1_080_000]],
    });
    const paid = await serverPays(saigon, order, 2_180_000, {
      source: "provider",
    });
    expect((await payments(order))[0].rate_groups).toEqual([
      // What the charge took, at its rate.
      { rate_bp: 800, gross: "1080000", net: "1000000", vat: "80000" },
      // The rest, at the default rate.
      { rate_bp: 1000, gross: "1100000", net: "1000000", vat: "100000" },
    ]);
    const next = await addCharge(saigon, order, {
      kind: "extension",
      total: 1_100_000,
      groups: [[1000, 1_100_000]],
    });
    expect(await allocations(order)).toMatchObject([
      { amount: 1_080_000, reason: "receipt" },
      {
        payment_id: paid.payment_id,
        charge_id: next,
        amount: 1_100_000,
        reason: "credit",
        rate_groups: [{ rate_bp: 1000, gross: "1100000" }],
      },
    ]);
    expect(await money(saigon, order)).toMatchObject({ balance: 0, credit: 0 });
    // Same rate in and out: the payment's invoice and where its money sits
    // agree, group by group.
    expect(
      sql(
        `select platform_private.payment_free_parts('${paid.payment_id}')::text;`,
      ).out,
    ).toBe("[]");

    // New York has no default profile: the rest is not taxed.
    const other = await makeOrder(newYork);
    await serverPays(newYork, other, 5_000, { source: "provider" });
    expect((await payments(other))[0].rate_groups).toEqual([
      { rate_bp: null, gross: "5000", net: "5000", vat: "0" },
    ]);
  });

  it("a refund of credit names a payment with unplaced money and is refused above what is left of it; its credit note carries that payment's VAT share", async () => {
    const order = await makeOrder(bangkok);
    const charge = await addCharge(bangkok, order, {
      total: thb(1000),
      groups: [[VAT_7, thb(1000)]],
    });
    const paid = await serverPays(bangkok, order, thb(1000));
    await setChargeStatus(charge, "void");
    expect((await money(bangkok, order)).credit).toBe(thb(1000));
    expect(
      (
        await serverRefunds(bangkok, order, thb(1000) + 1, {
          payment_id: paid.payment_id,
        })
      ).data,
    ).toMatchObject({ reason: "refund_exceeds_payment", left: thb(1000) });
    const refund = taken(
      await serverRefunds(bangkok, order, thb(250), {
        payment_id: paid.payment_id,
      }),
    );
    const row = (await payments(order)).find(
      (p) => p.id === refund.payment_id,
    )!;
    expect(row).toMatchObject({
      refunds_payment_id: paid.payment_id,
      // ฿250 of money taxed at 7% on its payment's invoice.
      rate_groups: [
        { rate_bp: 700, gross: "25000", net: "23364", vat: "1636" },
      ],
    });
    // No charge holds it: no allocation.
    expect(
      (await allocations(order)).filter((a) => a.payment_id === row.id),
    ).toEqual([]);
    expect(await money(bangkok, order)).toMatchObject({
      balance: -thb(750),
      credit: thb(750),
    });
    expect(
      (
        await serverRefunds(bangkok, order, thb(750) + 1, {
          payment_id: paid.payment_id,
        })
      ).data,
    ).toMatchObject({ reason: "refund_exceeds_payment", left: thb(750) });
  });

  it("a refund that would reopen a charge while the order has credit elsewhere is refused: refund the credit first", async () => {
    const order = await makeOrder(bangkok);
    const charge = await addCharge(bangkok, order, { total: thb(1000) });
    const onCharge = await serverPays(bangkok, order, thb(1000));
    const extra = await serverPays(bangkok, order, thb(300), {
      source: "provider",
    });
    expect((await money(bangkok, order)).credit).toBe(thb(300));
    const refused = await serverRefunds(bangkok, order, thb(200), {
      payment_id: onCharge.payment_id,
    });
    expect(refused.data).toEqual({ ok: false, reason: "refund_credit_first" });
    expect(await held(bangkok, order)).toEqual({ [charge]: thb(1000) });
    expect(await payments(order)).toHaveLength(2);
    // The credit first; then the charge's money can go back.
    taken(
      await serverRefunds(bangkok, order, thb(300), {
        payment_id: extra.payment_id,
      }),
    );
    taken(
      await serverRefunds(bangkok, order, thb(200), {
        payment_id: onCharge.payment_id,
        charge_id: charge,
      }),
    );
    expect(await money(bangkok, order)).toMatchObject({
      balance: thb(200),
      open: thb(200),
      credit: 0,
    });
  });

  it("a chargeback after the credit was applied reopens the charge the credit paid; its reversal pays it again", async () => {
    const order = await makeOrder(bangkok);
    const first = await addCharge(bangkok, order, { total: thb(1000) });
    const paid = await serverPays(bangkok, order, thb(1700), {
      source: "provider",
    });
    const second = await addCharge(bangkok, order, {
      kind: "extension",
      total: thb(500),
    });
    // ฿1,000 on the first, ฿500 of its credit on the second, ฿200 unplaced.
    expect(await held(bangkok, order)).toEqual({
      [first]: thb(1000),
      [second]: thb(500),
    });
    const chargeback = taken(
      await ledger(service, "record_chargeback", bangkok, {
        order_id: order,
        payment_id: paid.payment_id,
        source: "provider",
        received_at: RECEIVED,
      }),
    );
    expect(chargeback.amount).toBe(thb(1700));
    let read = await money(bangkok, order);
    expect(read).toMatchObject({
      balance: thb(1500),
      open: thb(1500),
      credit: 0,
      open_chargeback: true,
    });
    expect(await held(bangkok, order)).toEqual({ [first]: 0, [second]: 0 });
    // The reversing allocations sit where the money was, also on the charge
    // the credit paid.
    expect(
      (await allocations(order))
        .filter((a) => a.payment_id === chargeback.payment_id)
        .map((a) => [a.charge_id, a.amount]),
    ).toEqual([
      [first, -thb(1000)],
      [second, -thb(500)],
    ]);

    taken(
      await ledger(service, "record_reversal", bangkok, {
        order_id: order,
        reverses_payment_id: chargeback.payment_id,
        source: "provider",
        received_at: RECEIVED,
      }),
    );
    read = await money(bangkok, order);
    expect(read).toMatchObject({
      balance: -thb(200),
      open: 0,
      credit: thb(200),
      open_chargeback: false,
    });
    expect(await held(bangkok, order)).toEqual({
      [first]: thb(1000),
      [second]: thb(500),
    });
  });

  it("a reversed refund's money is applied again, to whatever is open now", async () => {
    const order = await makeOrder(bangkok);
    const first = await addCharge(bangkok, order, { total: thb(1000) });
    const paid = await serverPays(bangkok, order, thb(1000));
    const refund = taken(
      await serverRefunds(bangkok, order, thb(1000), {
        payment_id: paid.payment_id,
      }),
    );
    // Meanwhile the charge is paid by other money, and a new one is added.
    await serverPays(bangkok, order, thb(1000));
    const second = await addCharge(bangkok, order, {
      kind: "addition",
      total: thb(600),
    });
    taken(
      await ledger(service, "record_reversal", bangkok, {
        order_id: order,
        reverses_payment_id: refund.payment_id,
        source: "provider",
        received_at: RECEIVED,
      }),
    );
    // Not back onto the first charge (it is full): onto the second, and
    // the rest is credit.
    expect(await held(bangkok, order)).toEqual({
      [first]: thb(1000),
      [second]: thb(600),
    });
    expect(await money(bangkok, order)).toMatchObject({
      balance: -thb(400),
      credit: thb(400),
      open: 0,
    });
  });

  it("write-off, per setting: both kinds of credit, the balance back to 0; refused while a charge is open (there is no credit then)", async () => {
    const order = await makeOrder(bangkok);
    const charge = await addCharge(bangkok, order, {
      total: thb(1000),
      groups: [[VAT_7, thb(1000)]],
    });
    const paid = await serverPays(bangkok, order, thb(600));
    const writeOff = (db: Db, note: string | null = null) =>
      db.rpc("write_off_credit", {
        p_tenant_id: bangkok.id,
        p_order_id: order,
        ...(note === null ? {} : { p_note: note }),
      });
    // A charge is open: the money is on it, nothing is credit.
    expect((await writeOff(owner())).data).toEqual({
      ok: false,
      reason: "no_credit",
    });
    // Unplaced money (the charge is voided) and a credit charge.
    await setChargeStatus(charge, "void");
    const credit = await addCharge(bangkok, order, {
      kind: "difference",
      total: -thb(150),
    });
    expect(await money(bangkok, order)).toMatchObject({
      balance: -thb(750),
      credit: thb(750),
    });

    await permissions(bangkok, { staff_can_write_off_credit: false });
    expect((await writeOff(staff())).data).toEqual({
      ok: false,
      reason: "not_allowed",
    });
    expect(await payments(order)).toHaveLength(1);
    await permissions(bangkok, { staff_can_write_off_credit: true });
    const written = await writeOff(staff(), "Customer left the country");
    await permissions(bangkok, { staff_can_write_off_credit: false });
    expect(written.data).toMatchObject({
      ok: true,
      amount: thb(750),
      balance: 0,
    });
    const rows = (await payments(order)).filter(
      (p) => p.kind === "credit_write_off",
    );
    expect(rows).toHaveLength(2);
    const ofMoney = rows.find((r) => r.refunds_payment_id !== null)!;
    const ofCharge = rows.find((r) => r.refunds_payment_id === null)!;
    expect(ofMoney).toMatchObject({
      amount: thb(600),
      refunds_payment_id: paid.payment_id,
      source: "staff",
      recorded_by: bangkok.members.staff.id,
      rate_groups: [
        { rate_bp: 700, gross: "60000", net: "56075", vat: "3925" },
      ],
    });
    expect(ofCharge).toMatchObject({ amount: thb(150), rate_groups: null });
    expect(
      (await allocations(order)).filter((a) => a.payment_id === ofCharge.id),
    ).toMatchObject([
      { charge_id: credit, amount: -thb(150), reason: "write_off" },
    ]);
    expect(await money(bangkok, order)).toMatchObject({
      balance: 0,
      credit: 0,
      open: 0,
    });
    // Nothing left: a second call writes nothing.
    expect((await writeOff(owner())).data).toEqual({
      ok: false,
      reason: "no_credit",
    });
    expect(await payments(order)).toHaveLength(3);
    // Owners and managers always may; the server too.
    for (const db of [owner(), bangkok.members.manager.db, service]) {
      const other = await makeOrder(bangkok);
      await serverPays(bangkok, other, thb(10));
      const done = await db.rpc("write_off_credit", {
        p_tenant_id: bangkok.id,
        p_order_id: other,
      });
      expect(done.data).toMatchObject({ ok: true, amount: thb(10) });
    }
  });

  it("a deposit is never credit and is never paid from credit: a deposit on an order with an open charge is not applied, and credit never counts toward a deposit", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(1000), deposit: thb(3000) });
    taken(
      await asStaff(staff(), "record_deposit", bangkok, {
        order_id: order,
        kind: "deposit_in",
        amount: thb(3000),
        method: "cash",
      }),
    );
    // A new charge: the deposit stays where it is.
    await addCharge(bangkok, order, { kind: "addition", total: thb(200) });
    expect(await allocations(order)).toEqual([]);
    expect(await money(bangkok, order)).toMatchObject({
      balance: thb(1200),
      open: thb(1200),
      credit: 0,
      deposit_held: thb(3000),
    });
    // Credit on another order with a deposit still to take: the credit is
    // credit, the deposit is still not held.
    const other = await makeOrder(bangkok);
    const charge = await addCharge(bangkok, other, {
      total: thb(500),
      deposit: thb(3000),
    });
    await serverPays(bangkok, other, thb(4000), { source: "provider" });
    expect(await money(bangkok, other)).toMatchObject({
      balance: -thb(3500),
      credit: thb(3500),
      deposit_required: thb(3000),
      deposit_held: 0,
    });
    expect(await held(bangkok, other)).toEqual({ [charge]: thb(500) });
    // A write-off never touches a deposit either.
    const done = await owner().rpc("write_off_credit", {
      p_tenant_id: bangkok.id,
      p_order_id: order,
    });
    expect(done.data).toEqual({ ok: false, reason: "no_credit" });
    expect((await money(bangkok, order)).deposit_held).toBe(thb(3000));
  });

  it("what archiving will ask (stage 4): the read says when an order has credit or an open chargeback, and when it is settled", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(1000) });
    const paid = await serverPays(bangkok, order, thb(1000));
    expect(await money(bangkok, order)).toMatchObject({
      balance: 0,
      credit: 0,
      open: 0,
      open_chargeback: false,
    });
    const extra = await serverPays(bangkok, order, thb(5), {
      source: "provider",
    });
    expect(await money(bangkok, order)).toMatchObject({
      balance: -thb(5),
      credit: thb(5),
      open_chargeback: false,
    });
    taken(
      await serverRefunds(bangkok, order, thb(5), {
        payment_id: extra.payment_id,
      }),
    );
    taken(
      await ledger(service, "record_chargeback", bangkok, {
        order_id: order,
        payment_id: paid.payment_id,
        source: "provider",
        received_at: RECEIVED,
      }),
    );
    expect(await money(bangkok, order)).toMatchObject({
      balance: thb(1000),
      credit: 0,
      open_chargeback: true,
    });
    // Unknown order, or another shop's: the same answer.
    for (const [tenant, id] of [
      [bangkok, randomUUID()],
      [newYork, order],
    ] as const) {
      const read = await service.rpc("order_money", {
        p_tenant_id: tenant.id,
        p_order_id: id,
      });
      expect(read.data).toEqual({ ok: false, reason: "not_found" });
    }
  });

  it("an order of another shop is not found by any ledger call", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(1000) });
    const paid = await serverPays(bangkok, order, thb(100));
    for (const [fn, request] of [
      ["record_payment", { amount: 1, method: "cash" }],
      ["record_refund", { amount: 1, method: "cash" }],
      ["record_deposit", { amount: 1, method: "cash", kind: "deposit_in" }],
      ["record_chargeback", { payment_id: paid.payment_id }],
      ["record_reversal", { reverses_payment_id: paid.payment_id }],
    ] as const) {
      const called = await ledger(service, fn, newYork, {
        order_id: order,
        source: "system",
        received_at: RECEIVED,
        ...request,
      });
      expect(called.data, fn).toEqual({ ok: false, reason: "not_found" });
    }
    const written = await service.rpc("write_off_credit", {
      p_tenant_id: newYork.id,
      p_order_id: order,
    });
    expect(written.data).toEqual({ ok: false, reason: "not_found" });
    expect(await payments(order)).toHaveLength(1);
  });
});

describe("the ledger is audited", () => {
  it("every payments row is recorded with who wrote it", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(1000) });
    const paid = taken(await staffPays(bangkok, order, thb(100)));
    // The audit row is written in the payment's own transaction.
    const done = await sqlBackground(
      `select actor || ' ' || action || ' ' || (after ->> 'amount')
       from platform.audit_events
       where tenant_id = '${bangkok.id}' and entity = 'payments'
         and entity_id = '${paid.payment_id}';`,
    );
    expect(done.out).toBe(`${bangkok.members.staff.id} insert ${thb(100)}`);
  });
});

describe("after the review of PR 88 (30 Nov 2026)", () => {
  /**
   * Three charges whose due order is the reverse of both the order they
   * were made in and their kind's rank: the booking is made first and due
   * last, the extension made last and due first.
   */
  const reversed = [
    { kind: "booking", due: "2036-03-01T00:00:00Z", made: "3 hours" },
    { kind: "period", due: "2036-02-01T00:00:00Z", made: "2 hours" },
    { kind: "extension", due: "2036-01-01T00:00:00Z", made: "1 hour" },
  ];

  it("oldest due first where credit is applied: charges whose due order is the reverse of created_at and of kind, paid from unplaced money by the insert trigger and by an un-void", async () => {
    // (a) The insert trigger: the money is there first, the three charges
    // arrive in one statement.
    const order = await makeOrder(bangkok);
    await serverPays(bangkok, order, 150, { source: "provider" });
    const made = sql(`
      insert into platform.order_charges
        (tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, snapshot,
          created_at)
      values ${reversed
        .map(
          (c) =>
            `('${bangkok.id}', '${order}', '${c.kind}', 'THB', now(), '${c.due}', 100, 0, '{}',
              now() - interval '${c.made}')`,
        )
        .join(", ")};`);
    expect(made.failed).toBe("");
    const byKind = async (id: string) =>
      Object.fromEntries(
        (await money(bangkok, id)).charges.map((c) => [c.kind, c.allocated]),
      );
    // The extension is due first: it is paid in full, then the period.
    expect(await byKind(order)).toEqual({
      extension: 100,
      period: 50,
      booking: 0,
    });
    expect((await allocations(order)).map((a) => a.reason).sort()).toEqual([
      "credit",
      "credit",
    ]);

    // (b) An un-void: the same three charges, voided with nothing on them,
    // money received meanwhile, all three back in one statement.
    const other = await makeOrder(bangkok);
    for (const c of reversed) {
      await addCharge(bangkok, other, {
        kind: c.kind,
        total: 100,
        due_at: c.due,
      });
    }
    const voided = sql(
      `update platform.order_charges set status = 'void' where order_id = '${other}';`,
    );
    expect(voided.failed).toBe("");
    await serverPays(bangkok, other, 150, { source: "provider" });
    expect((await money(bangkok, other)).credit).toBe(150);
    const back = sql(
      `update platform.order_charges set status = 'open' where order_id = '${other}';`,
    );
    expect(back.failed).toBe("");
    expect(await byKind(other)).toEqual({
      extension: 100,
      period: 50,
      booking: 0,
    });
    // And a payment's own placement takes them in the same order.
    await serverPays(bangkok, other, 60);
    expect(await byKind(other)).toEqual({
      extension: 100,
      period: 100,
      booking: 10,
    });
  });

  it("the order charges are taken in is written once: record_payment() and apply_order_credit() both read open_charges()", () => {
    const { out } = sql(`
      select n.nspname || '.' || p.proname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private')
        and p.prosrc ~ 'order by m\\.due'
      order by 1;`);
    // open_charges() is the order money is placed in; order_money() only
    // lists an order's charges for a screen (its sums live in
    // order_money_core() since stage 4, 20261201000100).
    expect(out.split(/\r?\n/)).toEqual([
      "platform_private.open_charges",
      "platform_private.order_money_core",
    ]);
    const readers = sql(`
      select p.proname
      from pg_proc p
      where p.pronamespace = 'platform_private'::regnamespace
        and p.prosrc ~ 'platform_private\\.open_charges\\('
      order by 1;`).out.split(/\r?\n/);
    expect(readers).toEqual(["apply_order_credit", "record_payment"]);
  });

  it("payment_vat() rounds a negative tie away from 0, as core does: −105 at 100% is −53", () => {
    const vat = (gross: number, rate: number) =>
      sql(
        `select platform_private.payment_vat('[{"rate_bp": ${rate}, "gross": "${gross}"}]'::jsonb) -> 0 ->> 'vat';`,
      ).out;
    expect(vat(105, 10000)).toBe("53");
    expect(vat(-105, 10000)).toBe("-53");
    expect(vat(-107, 10000)).toBe("-54");
    expect(vat(-104, 10000)).toBe("-52");
    // A refund reverses exactly what its payment's invoice charged.
    expect(vat(-300000, 700)).toBe("-19626");
    expect(
      sql(
        `select platform_private.payment_vat('[{"rate_bp": 10000, "gross": "-105"}, {"rate_bp": 700, "gross": "105"}]'::jsonb)::text;`,
      ).out,
    ).toBe(
      '[{"net": "98", "vat": "7", "gross": "105", "rate_bp": 700}, {"net": "-52", "vat": "-53", "gross": "-105", "rate_bp": 10000}]',
    );
  });

  const archive = async (order: string) => {
    const { error } = await service
      .from("orders")
      .update({ status: "archived", archived_at: new Date().toISOString() })
      .eq("id", order);
    if (error) throw new Error(error.message);
  };
  const statusOf = async (order: string) =>
    (
      await service
        .from("orders")
        .select("status, archived_at, payment_after_archive_at")
        .eq("id", order)
    ).data![0];

  it("a chargeback on an archived, paid order: the order is unarchived and flagged, with its open chargeback", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(1000) });
    const paid = await serverPays(bangkok, order, thb(1000));
    await archive(order);
    expect(await statusOf(order)).toMatchObject({
      status: "archived",
      payment_after_archive_at: null,
    });
    const before = Date.now();
    taken(
      await ledger(service, "record_chargeback", bangkok, {
        order_id: order,
        payment_id: paid.payment_id,
        source: "provider",
        received_at: RECEIVED,
      }),
    );
    const after = await statusOf(order);
    expect(after).toMatchObject({ status: "booked", archived_at: null });
    expect(Date.parse(after.payment_after_archive_at!)).toBeGreaterThanOrEqual(
      before - 5_000,
    );
    expect(await money(bangkok, order)).toMatchObject({
      balance: thb(1000),
      open_chargeback: true,
    });
    // A chargeback that is refused leaves an archived order as it was.
    const other = await makeOrder(bangkok);
    await addCharge(bangkok, other, { total: thb(500) });
    const second = await serverPays(bangkok, other, thb(500));
    await archive(other);
    const refused = await ledger(service, "record_chargeback", bangkok, {
      order_id: other,
      payment_id: second.payment_id,
      amount: thb(500) + 1,
      source: "provider",
      received_at: RECEIVED,
    });
    expect(refused.data?.reason).toBe("chargeback_exceeds_payment");
    expect(await statusOf(other)).toMatchObject({
      status: "archived",
      payment_after_archive_at: null,
    });
  });

  it("a reversed refund on an archived order: the money is credit again, and the order is unarchived and flagged", async () => {
    const order = await makeOrder(bangkok);
    const charge = await addCharge(bangkok, order, { total: thb(800) });
    const paid = await serverPays(bangkok, order, thb(800));
    // The charge is voided and the money refunded: nothing owed, no credit.
    await setChargeStatus(charge, "void");
    const refund = taken(
      await serverRefunds(bangkok, order, thb(800), {
        payment_id: paid.payment_id,
      }),
    );
    expect(await money(bangkok, order)).toMatchObject({
      balance: 0,
      credit: 0,
    });
    await archive(order);
    // The bank failed the refund.
    taken(
      await ledger(service, "record_reversal", bangkok, {
        order_id: order,
        reverses_payment_id: refund.payment_id,
        source: "provider",
        received_at: RECEIVED,
      }),
    );
    const after = await statusOf(order);
    expect(after).toMatchObject({ status: "booked", archived_at: null });
    expect(after.payment_after_archive_at).not.toBeNull();
    expect(await money(bangkok, order)).toMatchObject({
      balance: -thb(800),
      credit: thb(800),
    });
    // A reversal that is refused (made twice) changes nothing more.
    await archive(order);
    const again = await ledger(service, "record_reversal", bangkok, {
      order_id: order,
      reverses_payment_id: refund.payment_id,
      source: "provider",
      received_at: RECEIVED,
    });
    expect(again.data).toEqual({ ok: false, reason: "already_reversed" });
    expect((await statusOf(order)).status).toBe("archived");
  });

  it("provider rows are unique per shop: the same provider, reference and kind in two shops records both", async () => {
    const reference = `pi_${randomUUID()}`;
    const rows: string[] = [];
    for (const shop of [bangkok, newYork]) {
      const order = await makeOrder(shop);
      const paid = taken(
        await ledger(service, "record_payment", shop, {
          order_id: order,
          amount: 500,
          method: "card",
          source: "provider",
          provider: "stripe",
          provider_ref: reference,
          received_at: RECEIVED,
        }),
      );
      expect(paid.repeat).toBeUndefined();
      expect(await payments(order)).toHaveLength(1);
      rows.push(paid.payment_id);
    }
    expect(new Set(rows).size).toBe(2);
    expect(
      sql(`select pg_get_indexdef('platform.payments_provider_key'::regclass);`)
        .out,
    ).toContain("(tenant_id, provider, provider_ref, kind)");
  });

  it("staff payments, refunds and deposits need an idempotency key: a call without one is refused; two identical calls with one key give one row", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(1000) });
    const paid = await serverPays(bangkok, order, thb(400));
    await permissions(bangkok, { staff_can_refund: true });
    try {
      const calls = [
        ["record_payment", { amount: thb(100), method: "cash" }],
        [
          "record_refund",
          { amount: thb(50), method: "cash", payment_id: paid.payment_id },
        ],
        [
          "record_deposit",
          { kind: "deposit_in", amount: thb(300), method: "cash" },
        ],
      ] as const;
      for (const who of [staff(), owner(), bangkok.members.manager.db]) {
        for (const [fn, request] of calls) {
          // No key, an empty one, or one that is not a uuid.
          const none = await ledger(who, fn, bangkok, {
            order_id: order,
            ...request,
          });
          expect(none.data, fn).toEqual({
            ok: false,
            reason: "idempotency_key_required",
          });
          const empty = await ledger(who, fn, bangkok, {
            order_id: order,
            ...request,
            idempotency_key: null,
          });
          expect(empty.data?.reason, fn).toBe("idempotency_key_required");
          const wrong = await ledger(who, fn, bangkok, {
            order_id: order,
            ...request,
            idempotency_key: "again",
          });
          expect(wrong.error?.message, fn).toBe("invalid_request");
        }
      }
      // Nothing was written by any of them.
      expect(await payments(order)).toHaveLength(1);

      for (const [fn, request] of calls) {
        const key = randomUUID();
        const send = () =>
          ledger(staff(), fn, bangkok, {
            order_id: order,
            ...request,
            idempotency_key: key,
          });
        // The double click: both at once. And the retry, afterwards.
        const [a, b] = await Promise.all([send(), send()]);
        const c = await send();
        const ids = new Set([a, b, c].map((x) => taken(x).payment_id));
        expect(ids.size, fn).toBe(1);
        expect(
          [a, b, c].filter((x) => x.data?.repeat === true),
          fn,
        ).toHaveLength(2);
      }
      // One payment, one refund, one deposit, and the server's payment.
      expect((await payments(order)).map((p) => p.kind).sort()).toEqual([
        "deposit_in",
        "payment",
        "payment",
        "refund",
      ]);
      expect(await money(bangkok, order)).toMatchObject({
        balance: thb(550),
        deposit_held: thb(300),
      });
      // The server's rows need none, as before.
      taken(
        await ledger(service, "record_payment", bangkok, {
          order_id: order,
          amount: thb(10),
          method: "transfer",
          source: "system",
          received_at: RECEIVED,
        }),
      );
    } finally {
      await permissions(bangkok, { staff_can_refund: false });
    }
  });
});

// Issues 130 and 131 (Mark, 15 Dec 2026; migration 20261229000100).
//   * 131: with no payment named ("Any payment with credit left"), a refund
//     the old pick could not place is split over the payments that hold
//     the credit, oldest first, one refund row each; anything beyond the
//     credit comes off the old pick's payment, as before. A request with a
//     provider reference is never split. A repeat with the same key finds
//     every row (the others carry md5(key || ':' || n)::uuid).
//   * 130: "owed_again", the amount staff agreed may become owed. A refund
//     that would take more off paid charges answers credit_changed, with
//     what it would take, on every path; without the key, as before.
describe("refund with Any payment across payments, and what a refund makes owed again (issues 130, 131)", () => {
  const FIRST = "2035-02-01T03:00:00Z";
  const SECOND = "2035-02-02T03:00:00Z";

  /**
   * Credit ฿200 held as ฿120 on A and ฿80 on B. c1 ฿880 (not taxable) and
   * c2 ฿200 (7%): A pays ฿1,000 (c1 ฿880, c2 ฿120), B ฿80 (c2). c2 voided:
   * A's ฿120 and B's ฿80, both taxed at 7%, are unplaced.
   */
  const spread = async () => {
    const order = await makeOrder(bangkok);
    const c1 = await addCharge(bangkok, order, { total: thb(880) });
    const c2 = await addCharge(bangkok, order, {
      total: thb(200),
      groups: [[VAT_7, thb(200)]],
    });
    const a = await serverPays(bangkok, order, thb(1000), { received_at: FIRST });
    const b = await serverPays(bangkok, order, thb(80), { received_at: SECOND });
    await setChargeStatus(c2, "void");
    expect(await money(bangkok, order)).toMatchObject({
      credit: thb(200),
      balance: -thb(200),
    });
    return { order, c1, a: a.payment_id, b: b.payment_id };
  };

  /** Charged ฿1,000, paid ฿1,200 in one payment: credit ฿200 on it. */
  const overpaid = async () => {
    const order = await makeOrder(bangkok);
    const charge = await addCharge(bangkok, order, { total: thb(1000) });
    const a = await serverPays(bangkok, order, thb(1200), {
      source: "provider",
    });
    expect((await money(bangkok, order)).credit).toBe(thb(200));
    return { order, charge, a: a.payment_id };
  };

  /** The order's refund rows: by the payment each refunds, its amount. */
  const refunded = async (order: string) =>
    Object.fromEntries(
      (await payments(order))
        .filter((p) => p.kind === "refund")
        .map((p) => [p.refunds_payment_id, p.amount]),
    );

  const refundRow = async (order: string, of: string) =>
    (await payments(order)).find(
      (p) => p.kind === "refund" && p.refunds_payment_id === of,
    )!;

  const groupsOf = (row: { rate_groups: PaymentRowGroups }) =>
    (row.rate_groups ?? [])
      .map((g) => [g.rate_bp, g.gross])
      .sort((x, y) => String(x[0]).localeCompare(String(y[0])));

  it("฿200, the whole credit: ฿120 from A and ฿80 from B, each with its own payment's VAT and no allocation; nothing owed again", async () => {
    const s = await spread();
    const key = randomUUID();
    const answer = taken(
      await serverRefunds(bangkok, s.order, thb(200), { idempotency_key: key }),
    );
    expect(await refunded(s.order)).toEqual({
      [s.a]: thb(120),
      [s.b]: thb(80),
    });
    const fromA = await refundRow(s.order, s.a);
    const fromB = await refundRow(s.order, s.b);
    expect(answer).toMatchObject({
      ok: true,
      kind: "refund",
      order_id: s.order,
      amount: thb(200),
      placed: 0,
      balance: 0,
      payment_id: fromA.id,
      payment_ids: [fromA.id, fromB.id],
    });
    expect(fromA.rate_groups).toEqual([
      { rate_bp: 700, gross: "12000", net: "11215", vat: "785" },
    ]);
    expect(fromB.rate_groups).toEqual([
      { rate_bp: 700, gross: "8000", net: "7477", vat: "523" },
    ]);
    expect(
      (await allocations(s.order)).filter((a) =>
        [fromA.id, fromB.id].includes(a.payment_id),
      ),
    ).toEqual([]);
    expect(await money(bangkok, s.order)).toMatchObject({
      balance: 0,
      open: 0,
      credit: 0,
    });
    // The first row carries the key; the second md5(key || ':2').
    expect(
      sql(`select (select p.idempotency_key from platform.payments p where p.id = '${fromA.id}') = '${key}'::uuid
        and (select p.idempotency_key from platform.payments p where p.id = '${fromB.id}') = md5('${key}' || ':2')::uuid;`).out,
    ).toBe("t");
  });

  it("฿150: ฿120 from A, then ฿30 from B, oldest first; ฿50 of credit stays on B", async () => {
    const s = await spread();
    const answer = taken(await serverRefunds(bangkok, s.order, thb(150)));
    expect(await refunded(s.order)).toEqual({
      [s.a]: thb(120),
      [s.b]: thb(30),
    });
    expect(answer).toMatchObject({ amount: thb(150), balance: -thb(50) });
    expect(answer.payment_ids).toHaveLength(2);
    expect(await money(bangkok, s.order)).toMatchObject({
      credit: thb(50),
      open: 0,
    });
  });

  it("฿80: one payment's unplaced money covers it, so one row from the oldest such payment, as before", async () => {
    const s = await spread();
    const answer = taken(await serverRefunds(bangkok, s.order, thb(80)));
    expect(await refunded(s.order)).toEqual({ [s.a]: thb(80) });
    expect(answer.payment_ids).toEqual([answer.payment_id]);
    expect((await money(bangkok, s.order)).credit).toBe(thb(120));
  });

  it("฿250, ฿50 over the credit: ฿170 from A (฿120 unplaced and ฿50 off c1) and ฿80 from B; ฿50 owed again", async () => {
    const s = await spread();
    const answer = taken(await serverRefunds(bangkok, s.order, thb(250)));
    expect(await refunded(s.order)).toEqual({
      [s.a]: thb(170),
      [s.b]: thb(80),
    });
    const fromA = await refundRow(s.order, s.a);
    expect(
      (await allocations(s.order))
        .filter((a) => a.payment_id === fromA.id)
        .map((a) => [a.charge_id, a.amount, a.reason]),
    ).toEqual([[s.c1, -thb(50), "refund"]]);
    // ฿120 taxed at 7% on A's invoice; ฿50 of c1, not taxable.
    expect(groupsOf(fromA)).toEqual([
      [700, "12000"],
      [null, "5000"],
    ]);
    expect(answer).toMatchObject({
      amount: thb(250),
      placed: -thb(50),
      balance: thb(50),
    });
    expect(await money(bangkok, s.order)).toMatchObject({
      balance: thb(50),
      open: thb(50),
      credit: 0,
    });
  });

  it("credit held only as the unplaced money of two payments, none with the whole amount left: all of it in one refund", async () => {
    const order = await makeOrder(bangkok);
    const charge = await addCharge(bangkok, order, {
      total: thb(200),
      groups: [[VAT_7, thb(200)]],
    });
    const a = await serverPays(bangkok, order, thb(120), { received_at: FIRST });
    const b = await serverPays(bangkok, order, thb(80), { received_at: SECOND });
    await setChargeStatus(charge, "void");
    taken(await serverRefunds(bangkok, order, thb(200)));
    expect(await refunded(order)).toEqual({
      [a.payment_id]: thb(120),
      [b.payment_id]: thb(80),
    });
    expect(await money(bangkok, order)).toMatchObject({
      balance: 0,
      credit: 0,
    });
  });

  it("a repeat with the same key answers the split refund's rows, once; a repeat with another amount answers the same, as a repeat of a one-row refund does", async () => {
    const s = await spread();
    const key = randomUUID();
    const first = taken(
      await serverRefunds(bangkok, s.order, thb(200), { idempotency_key: key }),
    );
    expect(first.payment_ids).toHaveLength(2);
    const again = taken(
      await serverRefunds(bangkok, s.order, thb(200), { idempotency_key: key }),
    );
    expect(again).toEqual({ ...first, repeat: true });
    const other = taken(
      await serverRefunds(bangkok, s.order, thb(150), { idempotency_key: key }),
    );
    expect(other).toEqual({ ...first, repeat: true });
    expect(Object.keys(await refunded(s.order))).toHaveLength(2);
    expect((await payments(s.order)).filter((p) => p.kind === "refund")).toHaveLength(2);

    // A one-row refund: the same.
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(900) });
    await serverPays(bangkok, order, thb(900));
    const oneKey = randomUUID();
    const one = taken(
      await serverRefunds(bangkok, order, thb(200), { idempotency_key: oneKey }),
    );
    const oneOther = taken(
      await serverRefunds(bangkok, order, thb(150), { idempotency_key: oneKey }),
    );
    expect(oneOther).toEqual({ ...one, repeat: true });
    expect((await payments(order)).filter((p) => p.kind === "refund")).toHaveLength(1);
  });

  it("with a provider reference a refund is never split: it answers refund_credit_first, as before", async () => {
    const s = await spread();
    const called = await serverRefunds(bangkok, s.order, thb(200), {
      provider: "bank",
      provider_ref: `rf_${randomUUID()}`,
    });
    expect(called.data).toEqual({ ok: false, reason: "refund_credit_first" });
    expect(await refunded(s.order)).toEqual({});
  });

  it("credit left on a withholding, which no refund takes, still answers refund_credit_first", async () => {
    const order = await makeOrder(bangkok);
    await addCharge(bangkok, order, { total: thb(900) });
    const c2 = await addCharge(bangkok, order, { total: thb(200) });
    await serverPays(bangkok, order, thb(1000), { received_at: FIRST });
    await serverPays(bangkok, order, thb(100), {
      kind: "withholding",
      method: null,
      received_at: SECOND,
    });
    await setChargeStatus(c2, "void");
    expect((await money(bangkok, order)).credit).toBe(thb(200));
    const called = await serverRefunds(bangkok, order, thb(150));
    expect(called.data).toEqual({ ok: false, reason: "refund_credit_first" });
    expect(await refunded(order)).toEqual({});
  });

  it("owed_again: a refund that would take more off paid charges than staff agreed answers credit_changed, on a named payment, on Any payment and on a split refund; at or under it, the refund is taken", async () => {
    // The issue's example, a named payment: ฿300 makes ฿100 owed again.
    const named = await overpaid();
    for (const agreed of [0, thb(50)]) {
      expect(
        (
          await serverRefunds(bangkok, named.order, thb(300), {
            payment_id: named.a,
            owed_again: agreed,
          })
        ).data,
      ).toEqual({ ok: false, reason: "credit_changed", owed: thb(100) });
    }
    expect(await refunded(named.order)).toEqual({});
    taken(
      await serverRefunds(bangkok, named.order, thb(300), {
        payment_id: named.a,
        owed_again: thb(100),
      }),
    );
    expect(await money(bangkok, named.order)).toMatchObject({
      balance: thb(100),
      open: thb(100),
      credit: 0,
    });

    // ฿200 with no warning (owed_again 0): nothing owed, taken.
    const whole = await overpaid();
    taken(
      await serverRefunds(bangkok, whole.order, thb(200), {
        payment_id: whole.a,
        owed_again: 0,
      }),
    );
    expect((await money(bangkok, whole.order)).balance).toBe(0);

    // Any payment, one payment holds the credit (not split).
    const any = await overpaid();
    expect(
      (await serverRefunds(bangkok, any.order, thb(300), { owed_again: 0 }))
        .data,
    ).toEqual({ ok: false, reason: "credit_changed", owed: thb(100) });
    taken(
      await serverRefunds(bangkok, any.order, thb(300), {
        owed_again: thb(100),
      }),
    );
    expect((await money(bangkok, any.order)).open).toBe(thb(100));

    // Any payment, split: ฿250 takes ฿50 off c1.
    const s = await spread();
    expect(
      (await serverRefunds(bangkok, s.order, thb(250), { owed_again: 0 })).data,
    ).toEqual({ ok: false, reason: "credit_changed", owed: thb(50) });
    expect(await refunded(s.order)).toEqual({});
    taken(
      await serverRefunds(bangkok, s.order, thb(250), { owed_again: thb(50) }),
    );
    expect((await money(bangkok, s.order)).open).toBe(thb(50));

    // Through the staff wrapper, as the dialog sends it.
    const byStaff = await overpaid();
    expect(
      (
        await asStaff(owner(), "record_refund", bangkok, {
          order_id: byStaff.order,
          amount: thb(300),
          method: "cash",
          owed_again: 0,
        })
      ).data,
    ).toEqual({ ok: false, reason: "credit_changed", owed: thb(100) });
    taken(
      await asStaff(owner(), "record_refund", bangkok, {
        order_id: byStaff.order,
        amount: thb(300),
        method: "cash",
        owed_again: thb(100),
      }),
    );
  });

  it("owed_again larger than the refund needs is taken; without it a refund is as before; anything but a whole number of minor units is invalid_request", async () => {
    const more = await overpaid();
    taken(
      await serverRefunds(bangkok, more.order, thb(300), {
        payment_id: more.a,
        owed_again: thb(500),
      }),
    );
    expect((await money(bangkok, more.order)).open).toBe(thb(100));

    const without = await overpaid();
    taken(
      await serverRefunds(bangkok, without.order, thb(300), {
        payment_id: without.a,
      }),
    );
    expect((await money(bangkok, without.order)).open).toBe(thb(100));

    const bad = await overpaid();
    for (const owed_again of [-1, 1.5, "x", true]) {
      const called = await serverRefunds(bangkok, bad.order, thb(300), {
        payment_id: bad.a,
        owed_again,
      });
      expect(called.error?.message, String(owed_again)).toBe("invalid_request");
    }
    expect(await refunded(bad.order)).toEqual({});
  });
});

type PaymentRowGroups =
  | { rate_bp: number | null; gross: string; net: string; vat: string }[]
  | null;
