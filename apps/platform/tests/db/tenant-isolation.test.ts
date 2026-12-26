/**
 * Tenant isolation (docs/platform/SPEC.md › Review decisions › Isolation
 * tests). For every tenant-scoped table:
 *  - a fixture row exists for each of two tenants (a missing one fails);
 *  - no member of tenant A, in any role, can read, insert, update or delete
 *    tenant B's rows, or move its own rows into tenant B;
 *  - a row can't point at another tenant's parent, even for the service role.
 *
 * The table list comes from the database (platform_rls_report), so a new table
 * with a tenant_id fails here until it has a fixture, a payload and a change.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { roles } from "@/lib/roles";
import {
  allocationFor,
  anonClient,
  createCatalogEntry,
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  hours,
  modelSpec,
  period,
  removeCatalogEntry,
  serviceClient,
  sqlValue,
  type Db,
  type TestTenant,
  type TestUser,
} from "./helpers";
import { exactlyOne } from "@mango/db/rows";
import { km, reserved } from "./checkout";
import { tried } from "./fleet-care";
import { addStaffCharge } from "./staff-charges";
import { full, save } from "./agreement-terms";

type Row = Record<string, unknown>;
type Fixture = TestTenant & {
  modelId: string;
  unitId: string;
  renewalId: string;
  /** A payment on the order, for the payments ledger. */
  paymentId: string;
  /** Cash close 1: an expense, and a close that counted it. */
  expenseId: string;
  closeId: string;
  /** An item for sale, for the stock ledger. */
  itemId: string;
  /** Pricing (stage D4): a shared price list, a tax profile and a season. */
  templateId: string;
  taxProfileId: string;
  ruleId: string;
  couponId: string;
  /** Fleet care 4: two of the shop's built-in tasks and a "last done" job. */
  oilTaskId: string;
  brakesTaskId: string;
  careJobId: string;
  /** Check-out PR 1: a second vehicle handed over on an order of its own. */
  checkedOut: { unitId: string; orderId: string; rentalId: string; reservationId: string; staffChargeId: string };
  /** A service, offered with every vehicle (Phase 2, stage 5). */
  serviceId: string;
  /** Orders (Phase 3, stage 2a): a customer, an order, its rental and charge. */
  customerId: string;
  orderId: string;
  rentalId: string;
  chargeId: string;
  invitationId: string;
};

let a: Fixture;
let b: Fixture;
let outsider: TestUser;
let catalogId: string;
let tables: {
  table_name: string;
  rls_enabled: boolean;
  policy_count: number;
}[];

/** The table name comes from the database, so the typed client can't know it. */
const from = (db: Db, table: string) => db.from(table as "units");
const tenantColumn = (table: string) =>
  table === "tenants" ? "id" : "tenant_id";

/**
 * Tables that nobody signed in is granted at all (the order counter, the
 * papers' counters, the team invitations, read through their functions
 * alone): a
 * member's read is refused outright, which shows them nothing.
 */
const closedToMembers = new Set([
  "order_counters",
  "team_invitations",
  "document_counters",
  // File storage, part 1 (20270101003600): read through their functions alone.
  "files",
  "file_access_log",
  // Signed agreements (20270101003720): the server is granted nothing either.
  "agreements",
]);

/** One fixture row in every tenant-scoped table, for one tenant. */
async function addFixtures(tenant: TestTenant): Promise<Fixture> {
  const service = serviceClient();
  const ok = <T>(result: { data: T; error: unknown }) => {
    if (result.error) throw result.error;
    return result.data;
  };
  // tenants, memberships and locations come from createTenant.
  ok(
    await service.from("location_hours").insert({
      tenant_id: tenant.id,
      location_id: tenant.locationId,
      weekday: 1,
      open: "10:00",
      close: "18:00",
    }),
  );
  ok(
    await service.from("location_closures").insert({
      tenant_id: tenant.id,
      location_id: tenant.locationId,
      start_date: "2027-04-13",
      end_date: "2027-04-15",
    }),
  );
  const model = ok(
    await exactlyOne(
      service
        .from("products")
        .insert({
          tenant_id: tenant.id,
          catalog_id: catalogId,
          ...modelSpec,
          name: "Fixture",
        })
        .select("id"),
    ),
  )!;
  const unit = ok(
    await exactlyOne(
      service
        .from("units")
        .insert({
          tenant_id: tenant.id,
          product_id: model.id,
          location_id: tenant.locationId,
          plate: "FIX-1",
        })
        .select("id"),
    ),
  )!;
  ok(
    await service.from("unit_financials").insert({
      tenant_id: tenant.id,
      unit_id: unit.id,
      currency: tenant.currency,
      purchase_price: 1000,
    }),
  );
  ok(
    await service.from("unit_blocks").insert({
      tenant_id: tenant.id,
      unit_id: unit.id,
      kind: "downtime",
      period: period(hours(1), hours(2)),
    }),
  );
  ok(
    await service.from("product_year_bands").insert({
      tenant_id: tenant.id,
      product_id: model.id,
      year_from: 2020,
      year_to: 2023,
    }),
  );
  // A booking (Phase 2, stage 1): its reservation and the block it holds.
  ok(
    await service
      .from("unit_blocks")
      .insert(await allocationFor(tenant.id, unit.id, hours(30), hours(31))),
  );
  // As the owner: a renewal with no signed-in user is refused.
  const renewal = ok(
    await exactlyOne(
      tenant.members.owner.db
        .from("unit_renewals")
        .insert({
          tenant_id: tenant.id,
          unit_id: unit.id,
          kind: "road_tax",
          expires_at: "2027-01-31",
        })
        .select("id"),
    ),
  )!;
  ok(
    await service.from("unit_renewal_costs").insert({
      tenant_id: tenant.id,
      renewal_id: renewal.id,
      currency: tenant.currency,
      cost: 1000,
    }),
  );
  ok(
    await service.from("notification_outbox").insert({
      tenant_id: tenant.id,
      kind: "renewal_digest",
      dedupe_key: "fixture",
      payload: { month: "2027-01", items: [] },
    }),
  );
  const item = ok(
    await exactlyOne(
      service
        .from("products")
        .insert({
          tenant_id: tenant.id,
          type: "sale_item",
          tracking: "consumable",
          name: "Fixture item",
        })
        .select("id"),
    ),
  )!;
  ok(
    await service.from("stock_movements").insert({
      tenant_id: tenant.id,
      product_id: item.id,
      location_id: tenant.locationId,
      kind: "received",
      quantity: 10,
    }),
  );
  // The model's Moto Mangos listing (off: the model is on no approved entry
  // that matters here, and the row is what is being guarded).
  ok(
    await service.from("product_listings").insert({
      tenant_id: tenant.id,
      product_id: model.id,
      lead_time_hours: 12,
    }),
  );
  // Pricing (stage D4): a tax profile, the shop's settings, a shared price
  // list with its 30 days, the model priced from it, and a season naming it.
  const taxProfile = ok(
    await exactlyOne(
      service
        .from("tax_profiles")
        .insert({ tenant_id: tenant.id, name: "Fixture VAT", rate_bp: 700 })
        .select("id"),
    ),
  )!;
  ok(
    await service.from("pricing_settings").insert({
      tenant_id: tenant.id,
      currency: tenant.currency,
      default_tax_profile_id: taxProfile.id,
    }),
  );
  // The booking page's settings: the server role reads them and never writes.
  sqlValue(`insert into platform.online_booking_settings (tenant_id, cancel_text)
    values ('${tenant.id}', 'Fixture');`);
  // The model's photo: written by platform.save_product_photo() alone.
  sqlValue(`insert into platform.product_photos (product_id, tenant_id, small, large)
    values ('${model.id}', '${tenant.id}', '\\xffd8ff', '\\xffd8ff');`);
  const template = ok(
    await exactlyOne(
      service
        .from("price_templates")
        .insert({
          tenant_id: tenant.id,
          name: "Fixture list",
          currency: tenant.currency,
          kind: "amounts",
        })
        .select("id"),
    ),
  )!;
  ok(
    await service.from("price_template_days").insert(
      Array.from({ length: 30 }, (_, i) => ({
        tenant_id: tenant.id,
        template_id: template.id,
        day: i + 1,
        value: 1000 * (i + 1),
        source: "manual",
      })),
    ),
  );
  ok(
    await service.from("product_pricing").insert({
      tenant_id: tenant.id,
      product_id: model.id,
      product_type: "vehicle",
      currency: tenant.currency,
      pricing_method: "tiered",
      price_template_id: template.id,
      template_kind: "amounts",
      deposit: 100,
    }),
  );
  const rule = ok(
    await exactlyOne(
      service
        .from("price_rules")
        .insert({
          tenant_id: tenant.id,
          name: "Fixture season",
          starts_on: "2027-04-01",
          ends_on: "2027-09-30",
          adjust_bp: -2000,
        })
        .select("id"),
    ),
  )!;
  ok(
    await service.from("price_rule_products").insert({
      tenant_id: tenant.id,
      rule_id: rule.id,
      product_id: model.id,
    }),
  );
  // Extras (Phase 2, stage 5): a service offered with every vehicle.
  const extra = ok(
    await exactlyOne(
      service
        .from("products")
        .insert({
          tenant_id: tenant.id,
          type: "service",
          tracking: "none",
          name: "Fixture delivery",
        })
        .select("id"),
    ),
  )!;
  ok(
    await service.from("product_extras").insert({
      tenant_id: tenant.id,
      extra_product_id: extra.id,
      extra_product_type: "service",
      included_quantity: 1,
    }),
  );
  // Coupons (Phase 2, stage 8): a coupon for one product, used once.
  const coupon = ok(
    await exactlyOne(
      service
        .from("coupons")
        .insert({
          tenant_id: tenant.id,
          currency: tenant.currency,
          code: "FIXTURE10",
          kind: "percent",
          percent_bp: 1000,
          all_products: false,
        })
        .select("id"),
    ),
  )!;
  ok(
    await service.from("coupon_products").insert({
      tenant_id: tenant.id,
      coupon_id: coupon.id,
      product_id: model.id,
    }),
  );
  // Orders (Phase 3, stage 2a): a customer, a draft order with one rental,
  // its charge and the charge's line. order_counters got its row when the
  // shop was made. Since stage 2b an order has its number when it is
  // committed and a rental its position.
  const customer = ok(
    await exactlyOne(
      service
        .from("customers")
        .insert({
          tenant_id: tenant.id,
          full_name: "Fixture Customer",
          phone: "+66810000000",
          email: "fixture@example.test",
        })
        .select("id"),
    ),
  )!;
  const order = ok(
    await exactlyOne(
      service
        .from("orders")
        .insert({
          tenant_id: tenant.id,
          code: "FXTRA2",
          number: 900_001,
          customer_id: customer.id,
          status: "draft",
          channel: "walk_in",
          mode: "staff",
          currency: tenant.currency,
        })
        .select("id"),
    ),
  )!;
  const rental = ok(
    await exactlyOne(
      service
        .from("rentals")
        .insert({
          tenant_id: tenant.id,
          order_id: order.id,
          product_id: model.id,
          product_type: "vehicle",
          location_id: tenant.locationId,
          quantity: 1,
          starts_at: "2027-05-01T03:00:00Z",
          ends_at: "2027-05-03T03:00:00Z",
          status: "draft",
          position: 0,
        })
        .select("id"),
    ),
  )!;
  // The coupon's use (Phase 2, stage 8), as create_order() writes it: the
  // order is its booking, the order's customer is whose use it is.
  ok(
    await service.from("coupon_redemptions").insert({
      tenant_id: tenant.id,
      coupon_id: coupon.id,
      booking_id: order.id,
      customer_id: customer.id,
      amount: 100,
    }),
  );
  const charge = ok(
    await exactlyOne(
      service
        .from("order_charges")
        .insert({
          tenant_id: tenant.id,
          order_id: order.id,
          kind: "booking",
          currency: tenant.currency,
          priced_at: "2027-04-01T03:00:00Z",
          total: 2000,
          tax_total: 0,
          snapshot: {},
        })
        .select("id"),
    ),
  )!;
  ok(
    await service.from("order_lines").insert({
      tenant_id: tenant.id,
      order_id: order.id,
      charge_id: charge.id,
      rental_id: rental.id,
      kind: "period",
      product_id: model.id,
      product_type: "vehicle",
      amount: 2000,
      currency: tenant.currency,
      position: 0,
    }),
  );
  // The ledger (Phase 3, stage 3) is written only by its functions: a
  // payment, placed on the charge above, is a payments row and an
  // allocation.
  const paid = await service.rpc("record_payment", {
    p_tenant_id: tenant.id,
    p_payment: {
      order_id: order.id,
      amount: 500,
      method: "cash",
      source: "system",
      received_at: "2027-04-01T04:00:00Z",
    },
  });
  if (paid.error) throw new Error(paid.error.message);
  const payment = paid.data as { ok: boolean; payment_id: string };
  if (!payment.ok) throw new Error(JSON.stringify(payment));
  // Cash close 1: an expense through its function, as the shop's owner. The
  // close and its item are written by hand as the database's owner, because
  // close_cash() comes with cash close 2 and nothing else may write them.
  const spent = await tenant.members.owner.db.rpc("record_cash_expense", {
    p_tenant_id: tenant.id,
    p_expense: {
      location_id: tenant.locationId,
      amount: 250,
      category: "fuel",
      description: "Fuel",
      idempotency_key: randomUUID(),
    },
  });
  if (spent.error) throw new Error(spent.error.message);
  const expense = spent.data as { ok: boolean; expense_id: string };
  if (!expense.ok) throw new Error(JSON.stringify(expense));
  const collected = await tenant.members.owner.db.rpc(
    "record_cash_collection",
    {
      p_tenant_id: tenant.id,
      p_collection: {
        location_id: tenant.locationId,
        amount: 80,
        idempotency_key: randomUUID(),
      },
    },
  );
  if (collected.error) throw new Error(collected.error.message);
  if (!(collected.data as { ok: boolean }).ok)
    throw new Error(JSON.stringify(collected.data));
  const closeId = randomUUID();
  sqlValue(`
    insert into platform.cash_closes (
      id, tenant_id, location_id, business_date, timezone, currency, opening_float,
      cash_in, cash_refunds, cash_paid_out, deposit_cash_in, deposit_cash_out,
      expected_cash, counted_cash, difference, closed_by, at, idempotency_key)
    values (
      '${closeId}', '${tenant.id}', '${tenant.locationId}', '2027-04-01', 'UTC',
      '${tenant.currency}', 250, 0, 0, 250, 0, 0, 0, 0, 0,
      '${tenant.members.owner.id}', '2027-04-01T12:00:00Z', gen_random_uuid());
    insert into platform.cash_close_items (
      tenant_id, close_id, expense_id, business_date, bucket, amount, late)
    values (
      '${tenant.id}', '${closeId}', '${expense.expense_id}', '2027-04-01',
      'cash_paid_out', -250, false);`);
  // Fleet care 4. service_tasks: the eight built-in tasks every shop is born
  // with. The other three tables are written only by their functions: a
  // schedule row for the vehicle, and a "last done" entry (a job and its
  // one task row).
  const careTasks = ok(
    await service
      .from("service_tasks")
      .select("id, code")
      .eq("tenant_id", tenant.id)
      .in("code", ["oil", "brakes"]),
  )!;
  const oilTaskId = careTasks.find((t) => t.code === "oil")!.id;
  const brakesTaskId = careTasks.find((t) => t.code === "brakes")!.id;
  const scheduled = await service.rpc("save_service_schedule", {
    p_tenant_id: tenant.id,
    p_schedule: {
      unit_id: unit.id,
      tasks: [{ task_id: oilTaskId, enabled: true, every_km: 3000 }],
    },
  });
  if (scheduled.error) throw new Error(scheduled.error.message);
  const lastDone = await service.rpc("set_last_done", {
    p_tenant_id: tenant.id,
    p_unit_id: unit.id,
    p_task_id: oilTaskId,
    p_done_on: "2026-03-01",
    p_km: 0,
  });
  if (lastDone.error) throw new Error(lastDone.error.message);
  const careJob = lastDone.data as { ok: boolean; job_id: string };
  if (!careJob.ok) throw new Error(JSON.stringify(careJob));
  // Fleet care 5a: the job's costs, as the database's owner (nobody is
  // granted a write; 5b's job functions will write them).
  sqlValue(`
    insert into platform.maintenance_job_costs (job_id, tenant_id, currency, parts_cost)
    values ('${careJob.job_id}', '${tenant.id}', '${tenant.currency}', 65000);`);
  // Team invites 1: a link, through its function (the only writer).
  const invited = await tenant.members.owner.db.rpc("create_team_invitation", {
    p_tenant_id: tenant.id,
    p_role: "staff",
  });
  if (invited.error) throw new Error(invited.error.message);
  const invitationId = (invited.data as { invitation_id: string }).invitation_id;
  // File storage, part 1 (20270101003600): a file's row and one line of its
  // access log, as the database's owner (nobody is granted a write; part 2's
  // functions will write them).
  const fileId = sqlValue(`
    insert into platform.files (tenant_id, record_kind, record_id, file_type, mime, state,
      drive_file_id, root_folder_id, folder_id, last_send_at, created_by, created_at, ready_at, size, sha256)
    values ('${tenant.id}', 'customer', gen_random_uuid(), 'passport', 'image/jpeg', 'ready',
      'fixture-drive-id', 'fixture-root', 'fixture-folder', now(), '${tenant.members.owner.id}', now(), now(), 1000, repeat('0f', 32))
    returning id;`).split("\n")[0];
  sqlValue(`
    insert into platform.file_access_log (tenant_id, file_id, user_id, action)
    values ('${tenant.id}', '${fileId}', '${tenant.members.owner.id}', 'opened');`);
  // Payment books (20270101003760): a red line about a page, as the
  // database's owner (only the routine writes them).
  sqlValue(`
    with account as (
      insert into platform_private.payment_accounts (tenant_id, provider, account, live)
      values ('${tenant.id}', 'pretend', 'fixture-${tenant.id}', false) returning id),
    page as (
      insert into platform_private.payment_pages (
        tenant_id, account_id, order_id, kind, amount, currency, closes_at)
      select '${tenant.id}', id, '${order.id}', 'payment', 100, '${tenant.currency}', now()
      from account returning id)
    insert into platform.payment_red_lines (tenant_id, order_id, page_id, what, amount, currency)
    select '${tenant.id}', '${order.id}', id, 'wrong_amount', 100, '${tenant.currency}' from page;`);
  // The agreement: a version, through its function (the only writer).
  const agreed = await save(tenant.members.owner.db, tenant.id, 0, { en: full });
  if (!("ok" in agreed && agreed.ok)) throw new Error(JSON.stringify(agreed));
  // A signed one: signing it is agreement-sign.test.ts's; here it is only a row.
  sqlValue(`
    insert into platform.agreements (tenant_id, order_id, customer_id, version_id, language, way, drawing,
      content, content_hash, answer, name, nationality, phone, strokes, random, personal_hash,
      page_key, given_by, signed_at, differs)
    select '${tenant.id}', o.id, gen_random_uuid(), v.id, 'en', 'device', 2,
      '{}', sha256('x'), 'no', 'Fixture', 'SE', '+66812345678', '[[1, 1]]', 'x', sha256('y'),
      gen_random_uuid(), '${tenant.members.owner.id}', now(), '{}'
    from platform.orders o join platform.agreement_versions v on v.tenant_id = o.tenant_id
    where o.tenant_id = '${tenant.id}' order by o.created_at, o.id limit 1;`);
  // Check-out PR 1. inspections is written only by the hand-overs: a second
  // vehicle, reserved for a customer and picked up with a reading.
  const second = ok(
    await exactlyOne(
      service
        .from("units")
        .insert({
          tenant_id: tenant.id,
          product_id: model.id,
          location_id: tenant.locationId,
          plate: "FIXTURE-OUT",
        })
        .select("id"),
    ),
  )!;
  const out = await reserved(tenant, [{ product: model.id, unit: second.id }]);
  const handed = await service.rpc("pick_up", {
    p_tenant_id: tenant.id,
    p_order_id: out.orderId,
    p_request: {
      checks: [{ rental_id: out.rentalIds[0]!, ...km(10, { fuel: 8 }) }],
    },
  });
  if (handed.error) throw new Error(handed.error.message);
  if (!(handed.data as { ok: boolean }).ok)
    throw new Error(JSON.stringify(handed.data));
  // Papers 1.2. Written only by their functions; papers stay off in these
  // shops (no on_since), so the trigger on payments does nothing here.
  sqlValue(`
    insert into platform.document_settings (tenant_id, legal_name)
    values ('${tenant.id}', 'Isolation Ltd.');
    insert into platform.document_counters (tenant_id, kind, year, next_number)
    values ('${tenant.id}', 'TI', 2027, 2);
    insert into platform.order_buyers (tenant_id, order_id, customer_id, name)
    values ('${tenant.id}', '${order.id}', '${customer.id}', 'Isolation Buyer');
    insert into platform.documents (
      tenant_id, order_id, customer_id, payment_id, kind, year, number, code, doc_date,
      issued_at, currency, currency_exponent, total, content, template_version)
    values (
      '${tenant.id}', '${order.id}', '${customer.id}', '${payment.payment_id}', 'TI', 2027, 1,
      'TI-2027-00001', '2027-04-01', '2027-04-01T03:00:00Z', '${tenant.currency}',
      platform_private.currency_exponent('${tenant.currency}'), 500,
      '{}'::jsonb, 1);`);
  // An extra charge typed on that vehicle, through its function (the only
  // writer): 20270101002950.
  const typed = await addStaffCharge(tenant.members.owner.db, tenant, {
    order_id: out.orderId,
    unit_id: second.id,
    reason: "other",
    note: "Fixture",
    amount: 100,
  });
  if (typed.error) throw new Error(typed.error.message);
  if (!typed.data?.ok) throw new Error(JSON.stringify(typed.data));
  // audit_events: written by the triggers on the rows above.
  return {
    ...tenant,
    oilTaskId,
    brakesTaskId,
    careJobId: careJob.job_id,
    checkedOut: {
      unitId: second.id,
      orderId: out.orderId,
      rentalId: out.rentalIds[0]!,
      reservationId: out.reservationIds[0]!,
      staffChargeId: String(typed.data.charge_id),
    },
    modelId: model.id,
    unitId: unit.id,
    renewalId: renewal.id,
    expenseId: expense.expense_id,
    closeId,
    itemId: item.id,
    templateId: template.id,
    taxProfileId: taxProfile.id,
    ruleId: rule.id,
    couponId: coupon.id,
    serviceId: extra.id,
    customerId: customer.id,
    orderId: order.id,
    rentalId: rental.id,
    chargeId: charge.id,
    paymentId: payment.payment_id,
    invitationId,
  };
}

/** A new, valid row for `t` in each table: what an attacker would try to add. */
const payloads: Record<string, (t: Fixture, userId: string) => Row> = {
  tenants: () => ({
    name: "Sneaky",
    slug: `sneaky-${Date.now()}`,
    country: "TH",
    currency: "THB",
    locale: "th",
  }),
  memberships: (t, userId) => ({
    tenant_id: t.id,
    user_id: userId,
    role: "owner",
  }),
  locations: (t) => ({
    tenant_id: t.id,
    name: "Sneaky branch",
    timezone: "Asia/Tokyo",
  }),
  location_hours: (t) => ({
    tenant_id: t.id,
    location_id: t.locationId,
    weekday: 2,
    open: "09:00",
    close: "17:00",
  }),
  location_closures: (t) => ({
    tenant_id: t.id,
    location_id: t.locationId,
    start_date: "2028-01-01",
    end_date: "2028-01-02",
  }),
  products: (t) => ({
    tenant_id: t.id,
    catalog_id: catalogId,
    ...modelSpec,
    name: "Sneaky",
  }),
  units: (t) => ({
    tenant_id: t.id,
    product_id: t.modelId,
    location_id: t.locationId,
    plate: "SNEAKY-1",
  }),
  unit_financials: (t) => ({
    tenant_id: t.id,
    unit_id: t.unitId,
    currency: t.currency,
    sale_price: 1,
  }),
  unit_blocks: (t) => ({
    tenant_id: t.id,
    unit_id: t.unitId,
    kind: "downtime",
    period: period(hours(50), hours(51)),
  }),
  product_year_bands: (t) => ({
    tenant_id: t.id,
    product_id: t.modelId,
    year_from: 2000,
    year_to: 2005,
  }),
  unit_renewals: (t) => ({
    tenant_id: t.id,
    unit_id: t.unitId,
    kind: "compulsory_insurance",
    expires_at: "2027-06-30",
  }),
  unit_renewal_costs: (t) => ({
    tenant_id: t.id,
    renewal_id: t.renewalId,
    currency: t.currency,
    cost: 1,
  }),
  notification_outbox: (t) => ({
    tenant_id: t.id,
    kind: "renewal_digest",
    dedupe_key: "forged",
    payload: {},
  }),
  cash_expenses: (t, userId) => ({
    tenant_id: t.id,
    location_id: t.locationId,
    business_date: "2027-04-02",
    amount: 100,
    currency: t.currency,
    category: "other",
    description: "Forged",
    paid_by: userId,
    recorded_by: userId,
    at: "2027-04-02T03:00:00Z",
    idempotency_key: randomUUID(),
  }),
  cash_collections: (t, userId) => ({
    tenant_id: t.id,
    location_id: t.locationId,
    amount: 100,
    currency: t.currency,
    collected_by: userId,
    recorded_by: userId,
    at: "2027-04-02T03:00:00Z",
    idempotency_key: randomUUID(),
  }),
  cash_closes: (t, userId) => ({
    tenant_id: t.id,
    location_id: t.locationId,
    business_date: "2027-04-02",
    timezone: "UTC",
    currency: t.currency,
    opening_float: 0,
    cash_in: 0,
    cash_refunds: 0,
    cash_paid_out: 0,
    deposit_cash_in: 0,
    deposit_cash_out: 0,
    expected_cash: 0,
    counted_cash: 0,
    difference: 0,
    closed_by: userId,
    at: "2027-04-02T12:00:00Z",
    idempotency_key: randomUUID(),
  }),
  cash_close_items: (t) => ({
    tenant_id: t.id,
    close_id: t.closeId,
    payment_id: t.paymentId,
    business_date: "2027-04-01",
    bucket: "cash_in",
    amount: 500,
    late: false,
  }),
  // Fleet care 4: nobody is granted a write on these four.
  service_tasks: (t) => ({ tenant_id: t.id, name: "Forged", position: 99 }),
  service_schedules: (t) => ({
    tenant_id: t.id,
    task_id: t.brakesTaskId,
    product_id: t.modelId,
    every_km: 1000,
    starts_at: "2026-01-01T03:00:00Z",
  }),
  maintenance_jobs: (t) => ({ tenant_id: t.id, unit_id: t.unitId }),
  maintenance_job_tasks: (t) => ({
    tenant_id: t.id,
    job_id: t.careJobId,
    unit_id: t.unitId,
    task_id: t.brakesTaskId,
  }),
  maintenance_job_costs: (t) => ({
    job_id: t.careJobId,
    tenant_id: t.id,
    currency: t.currency,
    parts_cost: 1,
  }),
  // Check-out PR 1: nobody is granted a write here either.
  inspections: (t) => ({
    tenant_id: t.id,
    order_id: t.checkedOut.orderId,
    rental_id: t.checkedOut.rentalId,
    reservation_id: t.checkedOut.reservationId,
    unit_id: t.checkedOut.unitId,
    kind: "in",
    via: "return",
    at: "2026-01-01T03:00:00Z",
  }),
  // Extra charges (20270101002950): nor here.
  staff_charges: (t, userId) => ({
    charge_id: t.checkedOut.staffChargeId,
    tenant_id: t.id,
    order_id: t.checkedOut.orderId,
    rental_id: t.checkedOut.rentalId,
    unit_id: t.checkedOut.unitId,
    reason: "damage",
    created_by: userId,
    created_at: "2026-01-01T03:00:00Z",
    idempotency_key: randomUUID(),
  }),
  // The fixture row is the first reading the unit's insert wrote.
  odometer_readings: (t) => ({
    tenant_id: t.id,
    unit_id: t.unitId,
    km: 1,
    source: "manual",
    at: "2026-01-01T03:00:00Z",
  }),
  stock_movements: (t) => ({
    tenant_id: t.id,
    product_id: t.itemId,
    location_id: t.locationId,
    kind: "received",
    quantity: 5,
  }),
  product_listings: (t) => ({
    tenant_id: t.id,
    product_id: t.itemId,
    lead_time_hours: 1,
  }),
  product_photos: (t) => ({
    tenant_id: t.id,
    product_id: t.modelId,
    small: "\\xffd8ff",
    large: "\\xffd8ff",
  }),
  // A reservation is a rental of its own order (stage 2b): the shop's own.
  reservations: (t) => ({
    tenant_id: t.id,
    booking_id: t.orderId,
    rental_id: t.rentalId,
    product_id: t.modelId,
    product_type: "vehicle",
    location_id: t.locationId,
    starts_at: "2027-03-01T03:00:00Z",
    ends_at: "2027-03-02T03:00:00Z",
    block_period: "[2027-03-01T03:00:00Z,2027-03-02T03:00:00Z)",
    quantity: 1,
    channel: "walk_in",
    mode: "staff",
    state: "reserved",
  }),
  tax_profiles: (t) => ({ tenant_id: t.id, name: "Forged", rate_bp: 700 }),
  pricing_settings: (t) => ({ tenant_id: t.id, currency: t.currency }),
  online_booking_settings: (t) => ({ tenant_id: t.id, enabled: true }),
  price_templates: (t) => ({
    tenant_id: t.id,
    name: "Forged",
    currency: t.currency,
    kind: "amounts",
  }),
  price_template_days: (t) => ({
    tenant_id: t.id,
    template_id: t.templateId,
    day: 1,
    value: 1,
    source: "manual",
  }),
  product_pricing: (t) => ({
    tenant_id: t.id,
    product_id: t.itemId,
    product_type: "sale_item",
    currency: t.currency,
    pricing_method: "fixed",
    price_amount: 1,
  }),
  price_rules: (t) => ({
    tenant_id: t.id,
    name: "Forged",
    starts_on: "2027-01-01",
    ends_on: "2027-01-31",
    adjust_bp: -5000,
  }),
  price_rule_products: (t) => ({
    tenant_id: t.id,
    rule_id: t.ruleId,
    product_id: t.itemId,
  }),
  product_extras: (t) => ({
    tenant_id: t.id,
    product_id: t.modelId,
    product_type: "vehicle",
    extra_product_id: t.serviceId,
    extra_product_type: "service",
    included_quantity: 5,
  }),
  coupons: (t) => ({
    tenant_id: t.id,
    currency: t.currency,
    code: "FORGED100",
    kind: "percent",
    percent_bp: 10000,
  }),
  coupon_products: (t) => ({
    tenant_id: t.id,
    coupon_id: t.couponId,
    product_id: t.itemId,
  }),
  coupon_redemptions: (t) => ({
    tenant_id: t.id,
    coupon_id: t.couponId,
    booking_id: "00000000-0000-4000-8000-0000000000c2",
    customer_id: t.customerId,
    amount: 1,
  }),
  customers: (t) => ({ tenant_id: t.id, full_name: "Forged Customer" }),
  orders: (t) => ({
    tenant_id: t.id,
    code: "FRGD22",
    number: 900_002,
    status: "draft",
    channel: "walk_in",
    mode: "staff",
    currency: t.currency,
  }),
  rentals: (t) => ({
    tenant_id: t.id,
    order_id: t.orderId,
    product_id: t.modelId,
    product_type: "vehicle",
    location_id: t.locationId,
    quantity: 1,
    starts_at: "2027-06-01T03:00:00Z",
    ends_at: "2027-06-02T03:00:00Z",
    status: "draft",
    position: 1,
  }),
  order_charges: (t) => ({
    tenant_id: t.id,
    order_id: t.orderId,
    kind: "difference",
    currency: t.currency,
    priced_at: "2027-04-02T03:00:00Z",
    total: -2000,
    tax_total: 0,
    snapshot: {},
  }),
  order_lines: (t) => ({
    tenant_id: t.id,
    order_id: t.orderId,
    charge_id: t.chargeId,
    kind: "credit",
    amount: -2000,
    currency: t.currency,
    position: 1,
  }),
  payments: (t) => ({
    tenant_id: t.id,
    order_id: t.orderId,
    kind: "payment",
    method: "cash",
    amount: 100,
    currency: t.currency,
    source: "system",
    received_at: "2027-04-02T03:00:00Z",
  }),
  payment_allocations: (t) => ({
    tenant_id: t.id,
    order_id: t.orderId,
    payment_id: t.paymentId,
    charge_id: t.chargeId,
    amount: 100,
    reason: "receipt",
    rate_groups: [],
  }),
  order_counters: (t) => ({ tenant_id: t.id, next_number: 99 }),
  // The agreement's texts: nobody is granted a write.
  agreement_versions: (t, userId) => ({
    tenant_id: t.id,
    version: 2,
    format: 1,
    texts: { en: full },
    hash: `\\x${"ab".repeat(32)}`,
    created_by: userId,
  }),
  // Signed agreements: nobody is granted anything on the table.
  agreements: (t, userId) => ({ tenant_id: t.id, order_id: t.orderId, given_by: userId, name: "Forged" }),
  document_settings: (t) => ({ tenant_id: t.id, legal_name: "Forged Ltd." }),
  document_counters: (t) => ({
    tenant_id: t.id,
    kind: "RC",
    year: 2027,
    next_number: 99,
  }),
  documents: (t) => ({
    tenant_id: t.id,
    order_id: t.orderId,
    payment_id: t.paymentId,
    kind: "RC",
    year: 2027,
    number: 99,
    code: "RC-2027-00099",
    doc_date: "2027-04-02",
    issued_at: "2027-04-02T03:00:00Z",
    currency: t.currency,
    total: 100,
    content: {},
    template_version: 1,
  }),
  order_buyers: (t) => ({
    tenant_id: t.id,
    order_id: t.checkedOut.orderId,
    name: "Forged Buyer",
  }),
  team_invitations: (t, userId) => ({
    tenant_id: t.id,
    role: "manager",
    token_hash: `\\x${"ab".repeat(32)}`,
    created_by: userId,
    created_membership_id: t.members.owner.membershipId,
    created_at: "2027-04-02T03:00:00Z",
    last_day: "2027-04-05",
    expires_at: "2027-04-06T00:00:00Z",
  }),
  // File storage, part 1.
  files: (t, userId) => ({
    tenant_id: t.id,
    record_kind: "customer",
    record_id: t.customerId,
    file_type: "passport",
    mime: "image/jpeg",
    state: "ready",
    drive_file_id: "stolen-drive-id",
    last_send_at: "2027-04-02T03:00:00Z",
    created_by: userId,
    created_at: "2027-04-02T03:00:00Z",
    ready_at: "2027-04-02T03:00:00Z",
    size: 1000,
    sha256: "0f".repeat(32),
  }),
  file_access_log: (t, userId) => ({
    tenant_id: t.id,
    file_id: "00000000-0000-4000-8000-000000000001",
    user_id: userId,
    action: "opened",
  }),
  payment_red_lines: (t) => ({
    tenant_id: t.id,
    order_id: t.orderId,
    page_id: "00000000-0000-4000-8000-000000000001",
    what: "wrong_amount",
    currency: "THB",
  }),
  audit_events: (t) => ({
    tenant_id: t.id,
    entity: "units",
    entity_id: t.unitId,
    action: "forged",
  }),
};

/** A harmless change an attacker would try on another tenant's rows. */
const changes: Record<string, Row> = {
  tenants: { name: "Hijacked" },
  memberships: { role: "owner" },
  locations: { name: "Hijacked" },
  location_hours: { open: "00:01" },
  location_closures: { note: "Hijacked" },
  products: { name: "Hijacked" },
  units: { notes: "Hijacked" },
  unit_financials: { sold_to: "Hijacked" },
  unit_blocks: { note: "Hijacked" },
  product_year_bands: { year_to: 2099 },
  unit_renewals: { provider: "Hijacked" },
  unit_renewal_costs: { cost: 999 },
  notification_outbox: { status: "cancelled" },
  cash_expenses: { amount: 1 },
  cash_closes: { counted_cash: 999 },
  cash_collections: { amount: 1 },
  cash_close_items: { amount: 1 },
  odometer_readings: { note: "Hijacked" },
  inspections: { fuel_eighths: 1 },
  staff_charges: { note: "Hijacked" },
  service_tasks: { name: "Hijacked" },
  service_schedules: { every_km: 1 },
  maintenance_jobs: { notes: "Hijacked" },
  maintenance_job_tasks: { note: "Hijacked" },
  maintenance_job_costs: { parts_cost: 1 },
  stock_movements: { note: "Hijacked" },
  product_listings: { lead_time_hours: 99 },
  product_photos: { small: "\\xffd8ff00" },
  reservations: { state: "cancelled" },
  tax_profiles: { rate_bp: 0 },
  pricing_settings: { coupons_enabled: true },
  online_booking_settings: { enabled: true },
  price_templates: { name: "Hijacked" },
  price_template_days: { value: 1 },
  product_pricing: { deposit: 0 },
  price_rules: { adjust_bp: -9999 },
  price_rule_products: { rule_id: "00000000-0000-4000-8000-000000000000" },
  payments: { amount: 1 },
  payment_allocations: { amount: 1 },
  product_extras: { included_quantity: 99 },
  coupons: { percent_bp: 10000 },
  coupon_products: { coupon_id: "00000000-0000-4000-8000-000000000000" },
  coupon_redemptions: { released_at: "2027-01-01T00:00:00Z" },
  customers: { full_name: "Hijacked" },
  orders: { status: "canceled" },
  rentals: { status: "canceled" },
  order_charges: { status: "void" },
  order_lines: { amount: 0 },
  order_counters: { next_number: 999 },
  document_settings: { legal_name: "Hijacked" },
  document_counters: { next_number: 999 },
  documents: { total: 1 },
  order_buyers: { name: "Hijacked" },
  team_invitations: { role: "manager" },
  // File storage, part 1.
  files: { state: "deleted" },
  file_access_log: { action: "deleted" },
  agreement_versions: { texts: {} },
  payment_red_lines: { note: "Hijacked" },
  agreements: { name: "Hijacked" },
  audit_events: { action: "hijacked" },
};

/** Every row of every table that belongs to `tenant`, as the service role sees it. */
async function snapshot(tenant: TestTenant): Promise<Record<string, Row[]>> {
  const service = serviceClient();
  const result: Record<string, Row[]> = {};
  for (const { table_name } of tables) {
    // Not even the server reads signed agreements: as the database's owner.
    if (table_name === "agreements") {
      result[table_name] = JSON.parse(
        sqlValue(`select coalesce(jsonb_agg(to_jsonb(a) order by a.id), '[]') from platform.agreements a where a.tenant_id = '${tenant.id}';`),
      );
      continue;
    }
    const { data, error } = await from(service, table_name)
      .select("*")
      .eq(tenantColumn(table_name), tenant.id);
    if (error) throw new Error(`${table_name}: ${error.message}`);
    result[table_name] = (data as Row[]).sort((x, y) =>
      JSON.stringify(x).localeCompare(JSON.stringify(y)),
    );
  }
  return result;
}

async function visibleTenantIds(db: Db, table: string): Promise<string[]> {
  const column = tenantColumn(table);
  const { data, error } = await from(db, table).select(column);
  // Not granted at all: refused, so nothing is seen.
  if (error && closedToMembers.has(table) && error.code === "42501") return [];
  if (error) throw new Error(`${table}: ${error.message}`);
  return (data as unknown as Row[]).map((row) => String(row[column]));
}

beforeAll(async () => {
  catalogId = await createCatalogEntry("iso");
  const [tenantA, tenantB, user] = await Promise.all([
    createTenant("iso-a"),
    createTenant("iso-b"),
    createUser("iso-outsider"),
  ]);
  outsider = user;
  [a, b] = await Promise.all([addFixtures(tenantA), addFixtures(tenantB)]);
  const { data, error } = await serviceClient().rpc("platform_rls_report");
  if (error) throw error;
  tables = data;
}, 120_000);

afterAll(async () => {
  await Promise.all([deleteTenant(a), deleteTenant(b), deleteUser(outsider)]);
  await removeCatalogEntry(catalogId);
});

describe("every tenant table", () => {
  it("is found by the report", () => {
    expect(tables.map((t) => t.table_name)).toEqual([
      "agreement_versions",
      "agreements",
      "audit_events",
      "cash_close_items",
      "cash_closes",
      "cash_collections",
      "cash_expenses",
      "coupon_products",
      "coupon_redemptions",
      "coupons",
      "customers",
      "document_counters",
      "document_settings",
      "documents",
      "file_access_log",
      "files",
      "inspections",
      "location_closures",
      "location_hours",
      "locations",
      "maintenance_job_costs",
      "maintenance_job_tasks",
      "maintenance_jobs",
      "memberships",
      "notification_outbox",
      "odometer_readings",
      "online_booking_settings",
      "order_buyers",
      "order_charges",
      "order_counters",
      "order_lines",
      "orders",
      "payment_allocations",
      "payment_red_lines",
      "payments",
      "price_rule_products",
      "price_rules",
      "price_template_days",
      "price_templates",
      "pricing_settings",
      "product_extras",
      "product_listings",
      "product_photos",
      "product_pricing",
      "product_year_bands",
      "products",
      "rentals",
      "reservations",
      "service_schedules",
      "service_tasks",
      "staff_charges",
      "stock_movements",
      "tax_profiles",
      "team_invitations",
      "tenants",
      "unit_blocks",
      "unit_financials",
      "unit_renewal_costs",
      "unit_renewals",
      "units",
    ]);
  });

  it("has RLS switched on and at least one policy", () => {
    for (const t of tables) {
      expect.soft(t.rls_enabled, `${t.table_name}: RLS`).toBe(true);
      expect
        .soft(t.policy_count, `${t.table_name}: policies`)
        .toBeGreaterThan(0);
    }
  });

  it("is never readable without RLS: every platform table, with or without a tenant_id", async () => {
    const { data, error } = await serviceClient().rpc(
      "platform_exposure_report",
    );
    expect(error).toBeNull();
    // Every tenant table, plus the ones with no tenant_id (platform_admins).
    expect(data!.map((r) => r.relation)).toEqual(
      expect.arrayContaining([
        ...tables.map((t) => t.table_name),
        "platform_admins",
      ]),
    );
    for (const r of data!) {
      // A view would run as its owner and skip RLS unless written with care,
      // so none may exist until one is added here with its own test.
      expect.soft(r.kind, `${r.relation}: kind`).toBe("table");
      expect.soft(r.rls_enabled, `${r.relation}: RLS`).toBe(true);
      // The one exception: platform.users (Neon PR 2b, D2) has RLS on, no
      // policy and no right for any API role, the service role included,
      // so there is nothing for a policy to filter (users-table.test.ts).
      if (r.relation === "users")
        expect.soft(r.policy_count, "users: policies").toBe(0);
      else
        expect
          .soft(r.policy_count, `${r.relation}: policies`)
          .toBeGreaterThan(0);
      expect
        .soft(r.anon_has_any_privilege, `${r.relation}: anon grant`)
        .toBe(false);
      expect
        .soft(r.authenticated_can_truncate, `${r.relation}: truncate`)
        .toBe(false);
    }
  });

  it("gives a new table nothing automatically: only the service role is in the schema's default grants", async () => {
    const { data, error } = await serviceClient().rpc("platform_schema_access");
    expect(error).toBeNull();
    expect(data).toEqual([
      { anon_usage: false, default_grantees: ["service_role"] },
    ]);
  });

  it("has no policy that lets a role see every row", async () => {
    const { data, error } = await serviceClient().rpc("platform_open_policies");
    expect(error).toBeNull();
    expect(data).toEqual([]);
  });

  it("has a fixture row for each tenant, a payload and a change to try", async () => {
    for (const tenant of [a, b]) {
      const rows = await snapshot(tenant);
      for (const { table_name } of tables) {
        expect
          .soft(rows[table_name].length, `${table_name}: fixture row`)
          .toBeGreaterThan(0);
      }
    }
    for (const { table_name } of tables) {
      expect.soft(payloads[table_name], `${table_name}: payload`).toBeDefined();
      expect.soft(changes[table_name], `${table_name}: change`).toBeDefined();
    }
  });
});

describe("reading", () => {
  it("shows no row of tenant B to any member of tenant A, whatever their role", async () => {
    for (const role of roles) {
      for (const { table_name } of tables) {
        const ids = await visibleTenantIds(a.members[role].db, table_name);
        expect(ids, `${role} reading ${table_name}`).not.toContain(b.id);
      }
    }
  });

  it("works the other way round too", async () => {
    for (const role of roles) {
      for (const { table_name } of tables) {
        const ids = await visibleTenantIds(b.members[role].db, table_name);
        expect(ids, `${role} reading ${table_name}`).not.toContain(a.id);
      }
    }
  });

  it("shows nothing to a signed-in user with no membership", async () => {
    for (const { table_name } of tables) {
      expect(await visibleTenantIds(outsider.db, table_name)).toEqual([]);
    }
  });

  it("gives signed-out visitors no access to the schema at all", async () => {
    const anon = anonClient();
    for (const { table_name } of tables) {
      const { data, error } = await from(anon, table_name).select("*").limit(1);
      expect(data ?? []).toEqual([]);
      expect(error, table_name).not.toBeNull();
    }
  });

  it("still shows members their own tenant", async () => {
    const db = a.members.staff.db;
    expect(await visibleTenantIds(db, "tenants")).toEqual([a.id]);
    const team = await visibleTenantIds(db, "memberships");
    expect(team).toHaveLength(roles.length);
    for (const table of [
      "locations",
      "products",
      "units",
      "unit_blocks",
      // Staff read orders, rentals, customers, and the money on them.
      "customers",
      "orders",
      "rentals",
      "order_charges",
      "order_lines",
      "payments",
      "payment_allocations",
    ]) {
      // Rows of this tenant only (products has two fixture rows since the
      // stock ledger needed an item for sale).
      expect([...new Set(await visibleTenantIds(db, table))], table).toEqual([
        a.id,
      ]);
    }
  });

  it("finds nothing when asked for tenant B's rows by id", async () => {
    const db = a.members.owner.db;
    const unit = await db.from("units").select("*").eq("id", b.unitId);
    expect(unit.data).toEqual([]);
    const money = await db
      .from("unit_financials")
      .select("*")
      .eq("unit_id", b.unitId);
    expect(money.data).toEqual([]);
    const token = await exactlyOne(
      serviceClient().from("units").select("qr_token").eq("id", b.unitId),
    );
    const byToken = await db
      .from("units")
      .select("id")
      .eq("qr_token", token.data!.qr_token);
    expect(byToken.data).toEqual([]);
  });
});

describe("writing across tenants", () => {
  let before: Record<string, Row[]>;
  let ownBefore: Record<string, Row[]>;
  const attackers = () => [
    ...roles.map((role) => ({ who: `A's ${role}`, user: a.members[role] })),
    { who: "an outsider", user: outsider },
  ];

  beforeAll(async () => {
    [before, ownBefore] = await Promise.all([snapshot(b), snapshot(a)]);
  });

  it("refuses inserts into tenant B", async () => {
    for (const { who, user } of attackers()) {
      for (const { table_name } of tables) {
        const { data, error } = await from(user.db, table_name)
          .insert(payloads[table_name](b, user.id) as never)
          .select("*");
        expect(error, `${who} inserting into ${table_name}`).not.toBeNull();
        expect(data ?? []).toEqual([]);
      }
    }
  });

  it("refuses updates of tenant B's rows", async () => {
    for (const { who, user } of attackers()) {
      for (const { table_name } of tables) {
        const { data } = await from(user.db, table_name)
          .update(changes[table_name] as never)
          .eq(tenantColumn(table_name), b.id)
          .select("*");
        // Either refused outright, or no row matched.
        expect(data ?? [], `${who} updating ${table_name}`).toEqual([]);
      }
    }
  });

  it("refuses deletes of tenant B's rows", async () => {
    for (const { who, user } of attackers()) {
      for (const { table_name } of tables) {
        const { data } = await from(user.db, table_name)
          .delete()
          .eq(tenantColumn(table_name), b.id)
          .select("*");
        expect(data ?? [], `${who} deleting from ${table_name}`).toEqual([]);
      }
    }
  });

  it("refuses moving tenant A's own rows into tenant B", async () => {
    for (const role of roles) {
      for (const { table_name } of tables) {
        if (table_name === "tenants") continue;
        const { data } = await from(a.members[role].db, table_name)
          .update({ tenant_id: b.id } as never)
          .eq("tenant_id", a.id)
          .select("*");
        expect(data ?? [], `${role} moving ${table_name}`).toEqual([]);
      }
    }
  });

  it("left every row of tenant B exactly as it was, and tenant A's too", async () => {
    expect(await snapshot(b)).toEqual(before);
    expect(await snapshot(a)).toEqual(ownBefore);
  });
});

describe("team invitations across tenants", () => {
  it("every role of tenant A makes, lists and withdraws nothing of tenant B, and changes no row of it", async () => {
    const before = (await snapshot(b)).team_invitations;
    for (const role of roles) {
      const db = a.members[role].db;
      const made = await db.rpc("create_team_invitation", { p_tenant_id: b.id, p_role: "driver" });
      expect(made.data, role).toEqual({ ok: false, reason: "not_allowed" });
      const listed = await db.rpc("list_team_invitations", { p_tenant_id: b.id });
      expect(listed.data, role).toEqual({ ok: false, reason: "not_allowed" });
      const withdrawn = await db.rpc("withdraw_team_invitation", { p_invitation_id: b.invitationId });
      expect(withdrawn.data, role).toEqual({ ok: false, reason: "not_found" });
    }
    expect((await snapshot(b)).team_invitations).toEqual(before);
  });
});

describe("a row can't point at another tenant's parent (service role, so this is the keys, not RLS)", () => {
  const refused = async (table: string, row: Row) => {
    const { error } = await from(serviceClient(), table).insert(row as never);
    expect(error?.code, `${table}: ${error?.message}`).toBe("23503");
  };

  it("unit → model and unit → location", async () => {
    await refused("units", {
      tenant_id: a.id,
      product_id: b.modelId,
      location_id: a.locationId,
      plate: "CROSS-1",
    });
    await refused("units", {
      tenant_id: a.id,
      product_id: a.modelId,
      location_id: b.locationId,
      plate: "CROSS-2",
    });
  });

  it("block → unit and financials → unit", async () => {
    await refused("unit_blocks", {
      tenant_id: a.id,
      unit_id: b.unitId,
      kind: "downtime",
      period: period(hours(100), hours(101)),
    });
    // B's unit already has financials; use a fresh unit of B.
    const { data: unit } = await exactlyOne(
      serviceClient()
        .from("units")
        .insert({
          tenant_id: b.id,
          product_id: b.modelId,
          location_id: b.locationId,
          plate: "CROSS-3",
        })
        .select("id"),
    );
    await refused("unit_financials", {
      tenant_id: a.id,
      unit_id: unit!.id,
      currency: a.currency,
    });
    await serviceClient().from("units").delete().eq("id", unit!.id);
  });

  it("fleet care: schedule → task, product and vehicle; job → vehicle; job task → job and task; job cost → job; reading → job (as the database's owner: nobody is granted a write there)", () => {
    const starts = "'2026-01-01T03:00:00Z'";
    for (const [statement, key] of [
      [
        `insert into platform.service_schedules (tenant_id, task_id, product_id, every_km, starts_at)
         values ('${a.id}', '${b.oilTaskId}', '${a.modelId}', 1000, ${starts})`,
        "service_schedules_task_fkey",
      ],
      [
        `insert into platform.service_schedules (tenant_id, task_id, product_id, every_km, starts_at)
         values ('${a.id}', '${a.brakesTaskId}', '${b.modelId}', 1000, ${starts})`,
        "service_schedules_product_fkey",
      ],
      [
        `insert into platform.service_schedules (tenant_id, task_id, unit_id, every_km, starts_at)
         values ('${a.id}', '${a.brakesTaskId}', '${b.unitId}', 1000, ${starts})`,
        "service_schedules_unit_fkey",
      ],
      [
        `insert into platform.maintenance_jobs (tenant_id, unit_id) values ('${a.id}', '${b.unitId}')`,
        "maintenance_jobs_unit_fkey",
      ],
      [
        `insert into platform.maintenance_job_tasks (tenant_id, job_id, unit_id, task_id)
         values ('${a.id}', '${b.careJobId}', '${a.unitId}', '${a.brakesTaskId}')`,
        "maintenance_job_tasks_job_fkey",
      ],
      [
        `insert into platform.maintenance_job_tasks (tenant_id, job_id, unit_id, task_id)
         values ('${a.id}', '${a.careJobId}', '${a.unitId}', '${b.brakesTaskId}')`,
        "maintenance_job_tasks_task_fkey",
      ],
      [
        // A job of B's with no cost yet: careJobId has its one row already.
        `with j as (
           insert into platform.maintenance_jobs (tenant_id, unit_id)
           values ('${b.id}', '${b.unitId}') returning id)
         insert into platform.maintenance_job_costs (job_id, tenant_id, currency, parts_cost)
         select id, '${a.id}', '${a.currency}', 1 from j`,
        "maintenance_job_costs_job_fkey",
      ],
      [
        `insert into platform.odometer_readings (tenant_id, unit_id, km, source, at, job_id)
         values ('${a.id}', '${a.unitId}', 1, 'service', ${starts}, '${b.careJobId}')`,
        "odometer_readings_job_fkey",
      ],
    ] as const) {
      expect(tried(statement), key).toMatch(
        new RegExp(`^23503 .*\\[${key}\\]$`),
      );
    }
  });

  it("a hand-over's record → order, rental, reservation, vehicle, reading and the record it corrects (as the database's owner: nobody is granted a write there)", () => {
    const own = a.checkedOut;
    const others = b.checkedOut;
    const ids = {
      order_id: own.orderId,
      rental_id: own.rentalId,
      reservation_id: own.reservationId,
      unit_id: own.unitId,
    };
    const insert = (more: Record<string, string>) => {
      const all: Record<string, string> = {
        tenant_id: a.id,
        ...ids,
        kind: "in",
        via: "return",
        at: "2026-01-01T03:00:00Z",
        ...more,
      };
      return tried(
        `insert into platform.inspections (${Object.keys(all).join(", ")}) values (${Object.values(
          all,
        )
          .map((v) => `'${v}'`)
          .join(", ")})`,
      );
    };
    expect(insert({})).toBe("passed");
    const theirs = JSON.parse(
      sqlValue(
        `select json_build_object('id', id, 'reading', reading_id) from platform.inspections where tenant_id = '${b.id}';`,
      ),
    ) as { id: string; reading: string };
    for (const [more, key] of [
      [{ order_id: others.orderId }, "(order|rental)"],
      [{ rental_id: others.rentalId }, "rental"],
      // A rental of the same shop, on another order.
      [{ rental_id: a.rentalId }, "rental"],
      [{ reservation_id: others.reservationId }, "reservation"],
      [{ unit_id: others.unitId }, "unit"],
      [
        {
          reading_id: theirs.reading,
          odometer_km: "10",
          odometer_typed: "10",
          odometer_unit: "km",
        },
        "reading",
      ],
      [{ corrects_id: theirs.id }, "corrects"],
    ] as [Record<string, string>, string][])
      expect(insert(more), JSON.stringify(more)).toMatch(
        new RegExp(`^23503 .*\\[inspections_${key}_fkey\\]$`),
      );
  });

  it("hours → location and closure → location", async () => {
    await refused("location_hours", {
      tenant_id: a.id,
      location_id: b.locationId,
      weekday: 3,
      open: "09:00",
      close: "17:00",
    });
    await refused("location_closures", {
      tenant_id: a.id,
      location_id: b.locationId,
      start_date: "2028-02-01",
      end_date: "2028-02-02",
    });
  });

  it("money → the tenant's own currency", async () => {
    // The fixture shops use VND. Every table that holds an amount is keyed
    // to the shop's own currency.
    await refused("price_templates", {
      tenant_id: a.id,
      name: "Wrong currency",
      currency: "USD",
      kind: "amounts",
    });
    await refused("product_pricing", {
      tenant_id: a.id,
      product_id: a.itemId,
      product_type: "sale_item",
      currency: "USD",
    });
  });

  it("orders: order → customer; rental → order, product and place; charge → order; line → a charge and a rental of its own order; reservation → rental; a coupon's use → customer; all money → the shop's currency", async () => {
    // Complete rows (a number, a position: stage 2b), so that the key is
    // the only thing wrong with each.
    const order = {
      tenant_id: a.id,
      number: 900_003,
      status: "draft",
      channel: "walk_in",
      mode: "staff",
      currency: a.currency,
    };
    await refused("orders", {
      ...order,
      code: "CRSS22",
      customer_id: b.customerId,
    });
    await refused("orders", { ...order, code: "CRSS23", currency: "USD" });
    const rental = {
      tenant_id: a.id,
      order_id: a.orderId,
      product_id: a.modelId,
      product_type: "vehicle",
      location_id: a.locationId,
      quantity: 1,
      starts_at: "2027-07-01T03:00:00Z",
      ends_at: "2027-07-02T03:00:00Z",
      status: "draft",
      position: 2,
    };
    await refused("rentals", { ...rental, order_id: b.orderId });
    await refused("rentals", { ...rental, product_id: b.modelId });
    await refused("rentals", { ...rental, location_id: b.locationId });
    // A rental can't claim a type its product doesn't have.
    await refused("rentals", { ...rental, product_type: "gear" });
    const charge = {
      tenant_id: a.id,
      order_id: a.orderId,
      kind: "difference",
      currency: a.currency,
      priced_at: "2027-04-03T03:00:00Z",
      total: 1,
      tax_total: 0,
      snapshot: {},
    };
    await refused("order_charges", { ...charge, order_id: b.orderId });
    await refused("order_charges", { ...charge, currency: "USD" });
    const line = {
      tenant_id: a.id,
      order_id: a.orderId,
      charge_id: a.chargeId,
      kind: "credit",
      amount: -1,
      currency: a.currency,
      position: 9,
    };
    await refused("order_lines", { ...line, order_id: b.orderId });
    await refused("order_lines", { ...line, charge_id: b.chargeId });
    await refused("order_lines", { ...line, rental_id: b.rentalId });
    await refused("order_lines", { ...line, currency: "USD" });
    await refused("order_lines", {
      ...line,
      product_id: b.modelId,
      product_type: "vehicle",
    });
    await refused("reservations", {
      ...payloads.reservations!(a, a.members.owner.id),
      rental_id: b.rentalId,
    });
    // Whose use a coupon's use is: a customer of the same shop (stage 2b).
    await refused("coupon_redemptions", {
      ...payloads.coupon_redemptions!(a, a.members.owner.id),
      customer_id: b.customerId,
    });
    // Within one shop: a line's charge and rental are its own order's.
    const service = serviceClient();
    const other = await exactlyOne(
      service
        .from("orders")
        .insert({ ...order, code: "THR222" })
        .select("id"),
    );
    expect(other.error).toBeNull();
    const otherId = other.data!.id;
    await refused("order_lines", { ...line, order_id: otherId });
    // A rental of the other order: a line of this order can't name it.
    const otherRental = await exactlyOne(
      service
        .from("rentals")
        .insert({ ...rental, order_id: otherId })
        .select("id"),
    );
    expect(otherRental.error).toBeNull();
    await refused("order_lines", { ...line, rental_id: otherRental.data!.id });
    await service
      .from("rentals")
      .delete()
      .eq("id", otherRental.data!.id)
      .throwOnError();
    await refused("rentals", {
      ...rental,
      order_id: otherId,
      product_id: a.serviceId,
      product_type: "service",
      parent_rental_id: a.rentalId,
    });
    await service.from("orders").delete().eq("id", otherId).throwOnError();
  });

  it("pricing → the shop's own price list, tax profile, season and products", async () => {
    await refused("product_pricing", {
      tenant_id: a.id,
      product_id: a.itemId,
      product_type: "sale_item",
      currency: a.currency,
      tax_profile_id: b.taxProfileId,
    });
    await refused("product_pricing", {
      tenant_id: a.id,
      product_id: b.itemId,
      product_type: "sale_item",
      currency: a.currency,
    });
    await refused("price_templates", {
      tenant_id: a.id,
      name: "Another shop's product",
      currency: a.currency,
      kind: "amounts",
      product_id: b.modelId,
    });
    await refused("price_rule_products", {
      tenant_id: a.id,
      rule_id: b.ruleId,
      product_id: a.modelId,
    });
    await refused("price_rule_products", {
      tenant_id: a.id,
      rule_id: a.ruleId,
      product_id: b.modelId,
    });
    // A pricing row can't claim a type its product doesn't have.
    await refused("product_pricing", {
      tenant_id: a.id,
      product_id: a.itemId,
      product_type: "vehicle",
      currency: a.currency,
    });
  });
});

describe("functions, as tenant A's owner and as an outsider", () => {
  const callers = () => [
    { who: "A's owner", db: a.members.owner.db },
    { who: "an outsider", db: outsider.db },
  ];

  it("can't import into tenant B", async () => {
    for (const { who, db } of callers()) {
      const { error } = await db.rpc("import_fleet", {
        p_tenant_id: b.id,
        p_models: [],
        p_units: [
          { product_id: b.modelId, location_id: b.locationId, plate: "RPC-1" },
        ],
      });
      expect(error?.code, who).toBe("42501");
    }
  });

  it("can't submit tenant B's model to the catalog, or list it", async () => {
    for (const { who, db } of callers()) {
      const { error } = await db.rpc("submit_product_to_catalog", {
        p_product_id: b.modelId,
        p_type: "city_scooter",
      });
      expect(error?.code, who).toBe("42501");
      const listed = await db.rpc("save_listing", {
        p_product_id: b.modelId,
        p_settings: { enabled: true },
      });
      expect(listed.error?.code, who).toBe("42501");
    }
  });

  it("learns nothing from the team list or the currency lock", async () => {
    for (const { who, db } of callers()) {
      const team = await db.rpc("tenant_members", { p_tenant_id: b.id });
      expect(team.data, who).toEqual([]);
      // B has money rows, so the true answer is "locked".
      const locked = await db.rpc("currency_locked", { p_tenant_id: b.id });
      expect(locked.data, who).toBe(false);
    }
  });

  it("learns nothing of tenant B's bikes or orders from the bike list, asked in B's name or in A's", async () => {
    const rental = b.checkedOut.rentalId;
    const line = {
      product_id: b.modelId,
      location_id: b.locationId,
      starts_at: "2027-08-01T03:00:00Z",
      ends_at: "2027-08-03T03:00:00Z",
    };
    for (const { who, db } of callers())
      for (const request of [{ rental_id: rental }, line]) {
        const list = await db.rpc("unit_choices", { p_tenant_id: b.id, p_request: request });
        expect(list.data, who).toEqual({ ok: false, reason: "not_allowed" });
      }
    const owner = a.members.owner.db;
    const theirs = await owner.rpc("unit_choices", { p_tenant_id: a.id, p_request: { rental_id: rental } });
    expect(theirs.data).toEqual({ ok: false, reason: "not_found" });
    const model = await owner.rpc("unit_choices", { p_tenant_id: a.id, p_request: line });
    expect(model.error?.message).toBe("product_not_found");
  });

  it("can't change or remove tenant B's members", async () => {
    const target = b.members.staff.membershipId;
    for (const { db } of callers()) {
      const change = await db.rpc("set_member_role", {
        p_membership_id: target,
        p_role: "owner",
      });
      expect(change.error?.message).toBe("Membership not found");
      const remove = await db.rpc("remove_member", { p_membership_id: target });
      expect(remove.error?.message).toBe("Membership not found");
    }
  });

  it("can't create a tenant, review the catalog or run the reports", async () => {
    for (const { who, db } of callers()) {
      const create = await db.rpc("create_tenant", {
        p_name: "Sneaky",
        p_slug: "sneaky",
        p_country: "TH",
        p_currency: "THB",
        p_locale: "th",
        p_timezone: "Asia/Bangkok",
      });
      expect(create.error?.code, who).toBe("42501");
      const review = await db.rpc("review_catalog_request", {
        p_catalog_id: catalogId,
        p_approve: true,
      });
      expect(review.error?.code, who).toBe("42501");
      expect((await db.rpc("platform_rls_report")).error?.code).toBe("42501");
      expect((await db.rpc("platform_open_policies")).error?.code).toBe(
        "42501",
      );
      expect((await db.rpc("platform_exposure_report")).error?.code).toBe(
        "42501",
      );
      expect((await db.rpc("platform_schema_access")).error?.code).toBe(
        "42501",
      );
    }
  });

  it("can't see who the platform admins are", async () => {
    for (const { db } of callers()) {
      const { data } = await db.from("platform_admins").select("*");
      expect(data).toEqual([]);
    }
  });
});
