/**
 * A tenant's fourteen currency keys go with the shop on delete (ten since
 * migration 20261219000100_platform_currency_keys_cascade, the cash close's
 * two since 20270101001500, cash collected's since 20270101001900, the job
 * costs' since 20270101002100). Runs on both stacks.
 *
 * Fourteen tables point at platform.tenants twice: by tenant_id, which deletes
 * their rows with the tenant (on delete cascade), and by (tenant_id,
 * currency), which for the first ten until that migration refused the delete while a row was
 * left (no action). Postgres runs a parent's foreign-key checks as triggers
 * in trigger-name order, and those names follow the order the constraints
 * were created in. The Supabase replay creates them in migration order, so
 * the cascade ran first and the check then found nothing; the new stack's
 * baseline (a pg_dump) creates them by name, so the check ran first and
 * refused (found by PR 2e). Any dump and restore can change that order, so
 * the order is never relied on: no child table may have both a key that
 * deletes or empties its rows and a key that refuses, to the same parent.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTenant,
  deleteTenant,
  orderWithRental,
  serviceClient,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { addCharge, serverPays } from "./ledger";
import { vehicle } from "./order-status";

/** The fourteen, with the key each has to platform.tenants(id, currency). */
const CURRENCY_KEYS = [
  ["cash_closes", "cash_closes_currency_fkey"],
  ["cash_collections", "cash_collections_currency_fkey"],
  ["cash_expenses", "cash_expenses_currency_fkey"],
  ["coupons", "coupons_currency_fkey"],
  ["maintenance_job_costs", "maintenance_job_costs_currency_fkey"],
  ["order_charges", "order_charges_currency_fkey"],
  ["order_lines", "order_lines_currency_fkey"],
  ["orders", "orders_currency_fkey"],
  ["payments", "payments_currency_fkey"],
  ["price_templates", "price_templates_tenant_id_currency_fkey"],
  ["pricing_settings", "pricing_settings_tenant_id_currency_fkey"],
  ["product_pricing", "product_pricing_tenant_id_currency_fkey"],
  ["unit_financials", "unit_financials_tenant_id_currency_fkey"],
  ["unit_renewal_costs", "unit_renewal_costs_tenant_id_currency_fkey"],
] as const;

describe("foreign keys whose outcome depends on the order Postgres runs them", () => {
  it("no child table in public, platform or platform_private has both a key that deletes or empties its rows (cascade, set null, set default) and one that refuses (no action, restrict) to the same parent", () => {
    // One line per such pair of tables, naming the refusing keys.
    const out = sqlValue(`
      select coalesce(string_agg(child || ' -> ' || parent || ': ' || refusing, E'\\n' order by child, parent), '')
      from (
        select c.conrelid::regclass::text as child,
               c.confrelid::regclass::text as parent,
               string_agg(c.conname, ', ' order by c.conname)
                 filter (where c.confdeltype in ('a', 'r')) as refusing
        from pg_constraint c
        join pg_class k on k.oid = c.conrelid
        where c.contype = 'f'
          and k.relnamespace::regnamespace::text in ('public', 'platform', 'platform_private')
        group by 1, 2
        having bool_or(c.confdeltype in ('c', 'n', 'd'))
           and bool_or(c.confdeltype in ('a', 'r'))
      ) pairs;`);
    expect(out).toBe("");
  });
});

describe("deleting a tenant with a row in each of the fourteen tables", () => {
  let tenant: TestTenant | undefined;
  let deleted = false;

  const counts = () =>
    sqlValue(
      `select ${CURRENCY_KEYS.map(
        ([table]) =>
          `'${table}=' || (select count(*) from platform.${table} where tenant_id = '${tenant!.id}')`,
      ).join(" || ' ' || ")};`,
    );

  beforeAll(async () => {
    tenant = await createTenant("currency-keys");
    const service = serviceClient();
    const ok = <T extends { error: { message: string } | null }>(r: T) => {
      if (r.error) throw new Error(r.error.message);
      return r;
    };
    const bike = await vehicle(tenant, 1);
    const unitId = bike.units[0];
    // An order with a rental, a charge, a line and a payment.
    const { orderId, rentalId } = await orderWithRental(tenant.id, {
      product_id: bike.id,
      location_id: tenant.locationId,
      starts_at: "2035-04-01T03:00:00Z",
      ends_at: "2035-04-02T03:00:00Z",
    });
    const chargeId = await addCharge(tenant, orderId, { total: 2000 });
    ok(
      await service.from("order_lines").insert({
        tenant_id: tenant.id,
        order_id: orderId,
        charge_id: chargeId,
        rental_id: rentalId,
        kind: "period",
        product_id: bike.id,
        product_type: "vehicle",
        amount: 2000,
        currency: tenant.currency,
        position: 0,
      }),
    );
    await serverPays(tenant, orderId, 500);
    // The rest, each written once if the shop has none yet.
    ok(
      await service.from("coupons").insert({
        tenant_id: tenant.id,
        currency: tenant.currency,
        code: `CK${Date.now().toString(36).toUpperCase()}`,
        kind: "percent",
        percent_bp: 1000,
      }),
    );
    ok(
      await service.from("price_templates").insert({
        tenant_id: tenant.id,
        name: "Currency keys",
        currency: tenant.currency,
        kind: "amounts",
      }),
    );
    if (sqlValue(`select count(*) from platform.pricing_settings where tenant_id = '${tenant.id}';`) === "0")
      ok(
        await service
          .from("pricing_settings")
          .insert({ tenant_id: tenant.id, currency: tenant.currency }),
      );
    if (sqlValue(`select count(*) from platform.product_pricing where product_id = '${bike.id}';`) === "0")
      ok(
        await service.from("product_pricing").insert({
          product_id: bike.id,
          tenant_id: tenant.id,
          product_type: "vehicle",
          currency: tenant.currency,
        }),
      );
    ok(
      await service.from("unit_financials").insert({
        tenant_id: tenant.id,
        unit_id: unitId,
        currency: tenant.currency,
      }),
    );
    // A renewal needs a signed-in member (recorded_by is the caller).
    const manager = tenant.members.manager.db;
    const renewal = ok(
      await manager
        .from("unit_renewals")
        .insert({
          tenant_id: tenant.id,
          unit_id: unitId,
          kind: "road_tax",
          expires_at: "2035-09-20",
        })
        .select("id"),
    );
    ok(
      await manager.from("unit_renewal_costs").insert({
        renewal_id: renewal.data![0].id,
        tenant_id: tenant.id,
        currency: tenant.currency,
        cost: 64_500,
      }),
    );
    // Cash paid out by a member, and a close written by hand as the
    // database's owner (close_cash() comes with cash close 2).
    const spent = ok(
      await manager.rpc("record_cash_expense", {
        p_tenant_id: tenant.id,
        p_expense: {
          location_id: tenant.locationId,
          amount: 25_000,
          category: "fuel",
          description: "Fuel",
          idempotency_key: randomUUID(),
        },
      }),
    );
    expect(spent.data).toMatchObject({ ok: true });
    const taken = ok(
      await manager.rpc("record_cash_collection", {
        p_tenant_id: tenant.id,
        p_collection: {
          location_id: tenant.locationId,
          amount: 25_000,
          idempotency_key: randomUUID(),
        },
      }),
    );
    expect(taken.data).toMatchObject({ ok: true });
    const closed = sql(`
      insert into platform.cash_closes (
        tenant_id, location_id, business_date, timezone, currency, opening_float,
        cash_in, cash_refunds, cash_paid_out, deposit_cash_in, deposit_cash_out,
        expected_cash, counted_cash, difference, closed_by, at, idempotency_key)
      values ('${tenant.id}', '${tenant.locationId}', '2035-04-01', 'Asia/Bangkok',
        '${tenant.currency}', 0, 0, 0, 0, 0, 0, 0, 0, 0,
        '${tenant.members.owner.id}', '2035-04-01T13:00:00Z', gen_random_uuid());`);
    expect(closed.failed).toBe("");
    // A job with a cost, as the database's owner (fleet care 5b's functions
    // will write them).
    const cost = sql(`
      with j as (
        insert into platform.maintenance_jobs (tenant_id, unit_id)
        values ('${tenant.id}', '${unitId}') returning id)
      insert into platform.maintenance_job_costs (job_id, tenant_id, currency, parts_cost)
      select j.id, '${tenant.id}', '${tenant.currency}', 65000 from j;`);
    expect(cost.failed).toBe("");
  }, 60_000);

  afterAll(async () => {
    if (!deleted) await deleteTenant(tenant);
  });

  it("has at least one row in each of the fourteen", () => {
    for (const pair of counts().split(" ")) {
      const [table, n] = pair.split("=");
      expect(Number(n), table).toBeGreaterThan(0);
    }
  });

  it("with its audit rows still there, is refused by audit_events_tenant_id_fkey, and nothing goes", () => {
    const before = counts();
    const { failed } = sql(`
      begin;
      set local lock_timeout = '5s';
      delete from platform.tenants where id = '${tenant!.id}';
      commit;`);
    expect(failed).toContain("audit_events_tenant_id_fkey");
    expect(counts()).toBe(before);
  });

  it("as deleteTenant() does it (its audit rows first), goes with all fourteen tables' rows", async () => {
    await deleteTenant(tenant);
    deleted = true;
    expect(
      sqlValue(`select count(*) from platform.tenants where id = '${tenant!.id}';`),
    ).toBe("0");
    expect(counts()).toBe(
      CURRENCY_KEYS.map(([table]) => `${table}=0`).join(" "),
    );
  });
});
