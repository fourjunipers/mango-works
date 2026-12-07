/**
 * Charge rules, stage CR2: the migration (docs/platform/charge-rules-plan.md
 * §8, §9 row CR2; migration 20261214000100_platform_charge_rules).
 *
 *   - the settings: pricing_settings.day_counting and late_hourly,
 *     tenants.no_show_wait_minutes, the grace's default 0; saved only by
 *     owners and managers through save_order_settings(), audited, refused
 *     out of range;
 *   - orders.charge_rules: filled by the database from the shop's settings
 *     when the order is inserted (drafts included), never by a caller, never
 *     changed afterwards; existing orders backfilled with the default rules;
 *   - store_charges(): charge_rules_changed, the ฿0 late charge only as a
 *     waiver (on the charge's total), the difference that nets a late charge
 *     to ฿0 (waive_reason_needed, §7.4);
 *   - return_rental() and edit_return_time(): late by the order's grace, a
 *     waiver from either permission, decision H's free_booking;
 *   - the no-show wait, the overdue time, the board's and the order page's
 *     reads; charged_days() against rentalDays().
 */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { rentalDays } from "@mango/core/rental-days";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTenant,
  deleteTenant,
  type Db,
  orderWithRental,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";
import { serverPays } from "./ledger";
import {
  answer,
  cancel,
  customer,
  lateCharge,
  minutes,
  order,
  pickUp,
  returnRental,
  service,
  vehicle,
} from "./order-status";
import { editReturnTime } from "./rental-changes";

const MIGRATION = fileURLToPath(
  new URL(
    "../../../../supabase/migrations/20261214000100_platform_charge_rules.sql",
    import.meta.url,
  ),
);
const migrationText = () => readFileSync(MIGRATION, "utf8");

const DEFAULT_RULES = {
  version: 1,
  day_counting: "periods_24h",
  grace_minutes: 0,
  late_hourly: false,
};

let shop: TestTenant;
beforeAll(async () => {
  shop = await createTenant("chargerules", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
}, 120_000);
afterAll(async () => deleteTenant(shop));

const t = (d: Date) => d.toISOString();
const staff = () => shop.members.staff.db;
const owner = () => shop.members.owner.db;

function run(statement: string) {
  const done = sql(statement);
  if (done.failed) throw new Error(done.failed);
  return done.out;
}

/** The shop's settings, written straight (the save function has its own tests below). */
function setShop(values: {
  grace?: number;
  dayCounting?: string;
  lateHourly?: boolean;
  noShowWait?: number;
  changePrice?: boolean;
  waive?: boolean;
  editReturnTime?: boolean;
}) {
  const tenant: string[] = [];
  if (values.grace !== undefined)
    tenant.push(`late_return_grace_minutes = ${values.grace}`);
  if (values.noShowWait !== undefined)
    tenant.push(`no_show_wait_minutes = ${values.noShowWait}`);
  if (values.changePrice !== undefined)
    tenant.push(`staff_can_change_price = ${values.changePrice}`);
  if (values.waive !== undefined)
    tenant.push(`staff_can_waive_late_charge = ${values.waive}`);
  if (values.editReturnTime !== undefined)
    tenant.push(`staff_can_edit_return_time = ${values.editReturnTime}`);
  if (tenant.length > 0)
    run(
      `update platform.tenants set ${tenant.join(", ")} where id = '${shop.id}';`,
    );
  if (values.dayCounting !== undefined || values.lateHourly !== undefined) {
    run(`
      insert into platform.pricing_settings (tenant_id, currency, day_counting, late_hourly)
      values ('${shop.id}', 'THB', '${values.dayCounting ?? "periods_24h"}', ${values.lateHourly ?? false})
      on conflict (tenant_id) do update
      set day_counting = coalesce(${values.dayCounting === undefined ? "null" : `'${values.dayCounting}'`}, platform.pricing_settings.day_counting),
          late_hourly = coalesce(${values.lateHourly === undefined ? "null" : values.lateHourly}, platform.pricing_settings.late_hourly);`);
  }
}

/** Back to the defaults between tests. */
function resetShop() {
  setShop({
    grace: 0,
    dayCounting: "periods_24h",
    lateHourly: false,
    noShowWait: 60,
    changePrice: true,
    waive: true,
    editReturnTime: true,
  });
}

/** The shop's rules now, as a new order takes them (and its booking charge carries them). */
const shopRules = () =>
  JSON.parse(
    run(`select platform_private.shop_charge_rules('${shop.id}')::text;`),
  );

const rulesOf = (orderId: string) =>
  JSON.parse(
    run(
      `select charge_rules::text from platform.orders where id = '${orderId}';`,
    ),
  );

/** A vehicle out since ten hours ago, due back `endsIn` minutes from now (negative: late). */
async function outRental(
  endsIn: number,
  more: { charge?: number; from?: Date; to?: Date } = {},
) {
  const bike = await vehicle(shop, 1);
  const booked = await order(
    shop,
    [
      {
        product: bike.id,
        from: more.from ?? minutes(-600),
        to: more.to ?? minutes(endsIn),
        unit: bike.units[0],
      },
    ],
    { charge: more.charge ?? 1000, rules: shopRules() },
  );
  expect((await answer(pickUp(staff(), shop, booked.orderId))).ok).toBe(true);
  run(
    `update platform.rentals set picked_up_at = starts_at where order_id = '${booked.orderId}';`,
  );
  const endsAt = new Date(
    run(
      `select to_char(ends_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from platform.rentals where id = '${booked.rentalIds[0]}';`,
    ),
  );
  return { ...booked, bike, endsAt };
}

/**
 * The order's charges as "kind:total:batch>0", in the order written, and how
 * many batches they span (20261213000100: one batch per call, issue 139).
 */
function batches(orderId: string) {
  const rows = run(
    `select kind || ':' || total || ':' || (batch > 0) from platform.order_charges where order_id = '${orderId}' order by seq;`,
  ).split("\n");
  const count = Number(
    run(
      `select count(distinct batch) from platform.order_charges where order_id = '${orderId}';`,
    ),
  );
  return { rows, count };
}

/** Now, a few seconds back, so the database never sees it in the future. */
const justNow = () => new Date(Date.now() - 5_000);

describe("the settings (§3.1)", () => {
  it("columns, defaults and checks: day counting, hourly late, the no-show wait, the grace at 0 on a new shop", async () => {
    const fresh = await createTenant("chargerules-new", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    });
    try {
      expect(
        run(
          `select late_return_grace_minutes || '|' || no_show_wait_minutes from platform.tenants where id = '${fresh.id}';`,
        ),
      ).toBe("0|60");
      // The column defaults of a pricing_settings row.
      run(
        `insert into platform.pricing_settings (tenant_id, currency) values ('${fresh.id}', 'THB') on conflict (tenant_id) do nothing;`,
      );
      expect(
        run(
          `select day_counting || '|' || late_hourly from platform.pricing_settings where tenant_id = '${fresh.id}';`,
        ),
      ).toBe("periods_24h|false");
      for (const bad of [
        `update platform.pricing_settings set day_counting = 'weeks' where tenant_id = '${fresh.id}';`,
        `update platform.tenants set no_show_wait_minutes = -1 where id = '${fresh.id}';`,
        `update platform.tenants set no_show_wait_minutes = 1441 where id = '${fresh.id}';`,
        `update platform.tenants set late_return_grace_minutes = 1441 where id = '${fresh.id}';`,
      ]) {
        expect(sql(bad).failed, bad).toMatch(/violates check constraint/);
      }
    } finally {
      await deleteTenant(fresh);
    }
  }, 120_000);

  it("the migration sets every shop's grace to 0 and leaves the no-show wait at 60 (replayed, rolled back)", () => {
    const backfill = backfillSection();
    const out = run(`
      begin;
      update platform.tenants set late_return_grace_minutes = 45, no_show_wait_minutes = 60 where id = '${shop.id}';
      ${backfill}
      select late_return_grace_minutes || '|' || no_show_wait_minutes from platform.tenants where id = '${shop.id}';
      select count(*) from platform.tenants where late_return_grace_minutes <> 0;
      rollback;`);
    expect(out.split("\n").filter((l) => /^\d/.test(l))).toEqual(["0|60", "0"]);
  });

  it("save_order_settings(): owners and managers save the three keys, audited; out of range refused; staff, mechanics and drivers refused", async () => {
    resetShop();
    const save = (client: Db, settings: Record<string, unknown>) =>
      client.rpc(
        "save_order_settings" as never,
        { p_tenant_id: shop.id, p_settings: settings } as never,
      );
    const saved = await save(owner(), {
      day_counting: "calendar_days",
      late_hourly: true,
      no_show_wait_minutes: 90,
    });
    expect(saved.error).toBeNull();
    const settings = saved.data as unknown as {
      ok: boolean;
      settings: Record<string, unknown>;
    };
    expect(settings.ok).toBe(true);
    expect(settings.settings).toMatchObject({
      day_counting: "calendar_days",
      late_hourly: true,
      no_show_wait_minutes: 90,
    });
    expect(
      run(
        `select s.day_counting || '|' || s.late_hourly || '|' || t.no_show_wait_minutes from platform.tenants t join platform.pricing_settings s on s.tenant_id = t.id where t.id = '${shop.id}';`,
      ),
    ).toBe("calendar_days|true|90");
    // Audited by the tables' own triggers, with who did it.
    expect(
      run(
        `select count(*) from platform.audit_events where tenant_id = '${shop.id}' and entity = 'pricing_settings' and after ->> 'day_counting' = 'calendar_days' and actor = '${shop.members.owner.id}';`,
      ),
    ).not.toBe("0");
    expect(
      run(
        `select count(*) from platform.audit_events where tenant_id = '${shop.id}' and entity = 'tenants' and after ->> 'no_show_wait_minutes' = '90' and actor = '${shop.members.owner.id}';`,
      ),
    ).not.toBe("0");
    expect(
      (await save(shop.members.manager.db, { no_show_wait_minutes: 30 })).error,
    ).toBeNull();

    for (const [key, value] of [
      ["day_counting", "weeks"],
      ["day_counting", 1],
      ["late_hourly", "yes"],
      ["no_show_wait_minutes", -1],
      ["no_show_wait_minutes", 1441],
      ["no_show_wait_minutes", 30.5],
    ] as const) {
      const refused = await save(owner(), { [key]: value });
      expect(refused.data, `${key} = ${value}`).toEqual({
        ok: false,
        reason: "invalid_setting",
        setting: key,
      });
    }
    for (const role of ["staff", "mechanic", "driver"] as const) {
      const refused = await save(shop.members[role].db, {
        day_counting: "periods_24h",
      });
      expect(refused.error?.code, role).toBe("42501");
    }
    // Nor straight through the API (RLS): nothing changes.
    for (const role of ["staff", "mechanic", "driver"] as const) {
      await shop.members[role].db
        .from("tenants")
        .update({ no_show_wait_minutes: 5 } as never)
        .eq("id", shop.id);
      await shop.members[role].db
        .from("pricing_settings")
        .update({ day_counting: "periods_24h", late_hourly: false } as never)
        .eq("tenant_id", shop.id);
    }
    expect(
      run(
        `select s.day_counting || '|' || s.late_hourly || '|' || t.no_show_wait_minutes from platform.tenants t join platform.pricing_settings s on s.tenant_id = t.id where t.id = '${shop.id}';`,
      ),
    ).toBe("calendar_days|true|30");
    resetShop();
  });
});

describe("orders.charge_rules: fixed when the order is created (§7.1)", () => {
  it("filled from the shop's settings, drafts included; a settings change leaves orders made before it as they were", async () => {
    resetShop();
    setShop({ grace: 30, dayCounting: "calendar_days", lateHourly: true });
    const bike = await vehicle(shop, 2);
    const booked = await order(
      shop,
      [
        {
          product: bike.id,
          from: minutes(600),
          to: minutes(1200),
          unit: bike.units[0],
        },
      ],
      { rules: shopRules() },
    );
    const draft = await order(
      shop,
      [{ product: bike.id, from: minutes(2000), to: minutes(2600) }],
      { action: "draft", rules: shopRules() },
    );
    const made = {
      version: 1,
      day_counting: "calendar_days",
      grace_minutes: 30,
      late_hourly: true,
    };
    expect(rulesOf(booked.orderId)).toEqual(made);
    expect(rulesOf(draft.orderId)).toEqual(made);
    // The shop changes its rules: the two orders keep theirs; a new one takes the new.
    resetShop();
    expect(rulesOf(booked.orderId)).toEqual(made);
    expect(rulesOf(draft.orderId)).toEqual(made);
    const later = await order(shop, [
      {
        product: bike.id,
        from: minutes(3000),
        to: minutes(3600),
        unit: bike.units[1],
      },
    ]);
    expect(rulesOf(later.orderId)).toEqual(DEFAULT_RULES);
  });

  it("a caller can't set them: an insert's rules are replaced by the shop's", async () => {
    resetShop();
    const bike = await vehicle(shop, 1);
    const { orderId } = await orderWithRental(shop.id, {
      product_id: bike.id,
      location_id: shop.locationId,
      starts_at: minutes(60).toISOString(),
      ends_at: minutes(600).toISOString(),
    });
    expect(rulesOf(orderId)).toEqual(DEFAULT_RULES);
    const sent = await service
      .from("orders")
      .insert({
        tenant_id: shop.id,
        code: "QWERTY",
        number: 1_500_000_000 + Math.floor(Math.random() * 1_000_000),
        status: "booked",
        channel: "walk_in",
        mode: "staff",
        currency: "THB",
        charge_rules: {
          version: 1,
          day_counting: "calendar_days",
          grace_minutes: 600,
          late_hourly: true,
        },
      } as never)
      .select("id");
    expect(sent.error).toBeNull();
    expect(rulesOf((sent.data as { id: string }[])[0].id)).toEqual(
      DEFAULT_RULES,
    );
  });

  it("never changed afterwards: refused for the service role, and for a plain update by the table's owner while the trigger is on (charge_rules_fixed)", async () => {
    resetShop();
    const bike = await vehicle(shop, 1);
    const booked = await order(shop, [
      {
        product: bike.id,
        from: minutes(600),
        to: minutes(1200),
        unit: bike.units[0],
      },
    ]);
    const changed = await service
      .from("orders")
      .update({
        charge_rules: { ...DEFAULT_RULES, grace_minutes: 60 },
      } as never)
      .eq("id", booked.orderId);
    expect(changed.error?.message).toContain("charge_rules_fixed");
    expect(
      sql(
        `update platform.orders set charge_rules = charge_rules || '{"late_hourly": true}' where id = '${booked.orderId}';`,
      ).failed,
    ).toContain("charge_rules_fixed");
    // Any other change to the order still goes through.
    expect(
      sql(
        `update platform.orders set notes = 'x' where id = '${booked.orderId}';`,
      ).failed,
    ).toBe("");
    expect(rulesOf(booked.orderId)).toEqual(DEFAULT_RULES);
  });

  it("the shape is checked: version 1 and the three keys, their types and ranges", () => {
    const id = run(
      `select id from platform.orders where tenant_id = '${shop.id}' limit 1;`,
    );
    for (const bad of [
      `{"version": 2, "day_counting": "periods_24h", "grace_minutes": 0, "late_hourly": false}`,
      `{"version": 1, "day_counting": "weeks", "grace_minutes": 0, "late_hourly": false}`,
      `{"version": 1, "day_counting": "periods_24h", "grace_minutes": 1441, "late_hourly": false}`,
      `{"version": 1, "day_counting": "periods_24h", "grace_minutes": 1.5, "late_hourly": false}`,
      `{"version": 1, "day_counting": "periods_24h", "grace_minutes": 0, "late_hourly": "no"}`,
      `{"version": 1, "day_counting": "periods_24h", "grace_minutes": 0}`,
      `{"version": 1, "day_counting": "periods_24h", "grace_minutes": 0, "late_hourly": false, "x": 1}`,
      `[]`,
    ]) {
      const failed = sql(`
        begin;
        alter table platform.orders disable trigger user;
        update platform.orders set charge_rules = '${bad}' where id = '${id}';
        rollback;`).failed;
      expect(failed, bad).toMatch(/orders_charge_rules_check/);
    }
  });

  it("the backfill: an existing order and an existing draft get the default rules, never the shop's settings (replayed, rolled back)", async () => {
    resetShop();
    const bike = await vehicle(shop, 2);
    const booked = await order(shop, [
      {
        product: bike.id,
        from: minutes(600),
        to: minutes(1200),
        unit: bike.units[0],
      },
    ]);
    const draft = await order(
      shop,
      [{ product: bike.id, from: minutes(2000), to: minutes(2600) }],
      { action: "draft" },
    );
    const out = run(`
      begin;
      -- The shop on other rules, and the two orders as if they had another
      -- set before the migration ran.
      update platform.tenants set late_return_grace_minutes = 90 where id = '${shop.id}';
      update platform.pricing_settings set day_counting = 'calendar_days', late_hourly = true where tenant_id = '${shop.id}';
      alter table platform.orders disable trigger user;
      update platform.orders set charge_rules = '{"version": 1, "day_counting": "calendar_days", "grace_minutes": 90, "late_hourly": true}'
        where id in ('${booked.orderId}', '${draft.orderId}');
      alter table platform.orders enable trigger user;
      ${backfillSection()}
      select string_agg(charge_rules::text, '|' order by status) from platform.orders
        where id in ('${booked.orderId}', '${draft.orderId}');
      rollback;`);
    const line = out.split("\n").find((l) => l.startsWith("{"))!;
    expect(line.split("|").map((s) => JSON.parse(s))).toEqual([
      DEFAULT_RULES,
      DEFAULT_RULES,
    ]);
  });
});

/** The migration's backfill statements (between its markers). */
function backfillSection(): string {
  const text = migrationText();
  const start = text.indexOf("-- backfill: start");
  const end = text.indexOf("-- backfill: end");
  if (start < 0 || end < start)
    throw new Error("No backfill section in the migration");
  return text.slice(start, end);
}

describe("store_charges(): the order's rules (§7.3)", () => {
  it("a priced charge with no rules, or other rules, on an order with non-default rules is refused (charge_rules_changed); the order's rules are taken", async () => {
    resetShop();
    setShop({ dayCounting: "calendar_days" });
    const r = await outRental(-180);
    resetShop();
    const rules = rulesOf(r.orderId);
    expect(rules.day_counting).toBe("calendar_days");
    const at = justNow();
    const late = lateCharge(
      [{ index: 0, productId: r.bike.id, endsAt: r.endsAt }],
      at,
      300,
    );
    const ask = (snapshot: Record<string, unknown>) =>
      answer(
        returnRental(staff(), shop, r.orderId, r.rentalIds[0], {
          returned_at: t(at),
          late_charge: { ...late, snapshot: { ...late.snapshot, ...snapshot } },
        }),
      );
    expect(await ask({})).toMatchObject({
      ok: false,
      reason: "charge_rules_changed",
    });
    expect(await ask({ charge_rules: DEFAULT_RULES })).toMatchObject({
      ok: false,
      reason: "charge_rules_changed",
    });
    expect(await ask({ charge_rules: rules })).toMatchObject({
      ok: true,
      late: true,
    });
  });

  it("a booking quoted before the shop changed its rules is refused when it lands (the dry run reads the shop's rules)", async () => {
    resetShop();
    setShop({ grace: 15 });
    const bike = await vehicle(shop, 1);
    const from = minutes(600);
    const to = minutes(1200);
    const { data, error } = await staff().rpc(
      "create_order" as never,
      {
        p_tenant_id: shop.id,
        p_order: {
          channel: "walk_in",
          mode: "staff",
          action: "reserve",
          customer_id: await customer(shop),
          lines: [
            {
              product_id: bike.id,
              location_id: shop.locationId,
              quantity: 1,
              starts_at: t(from),
              ends_at: t(to),
            },
          ],
          charges: [
            {
              kind: "booking",
              priced_at: new Date().toISOString(),
              total: 500,
              tax_total: 0,
              rate_groups: [],
              snapshot: { non_taxable: 500, charge_rules: DEFAULT_RULES },
              lines: [
                {
                  rental: 0,
                  kind: "period",
                  product_id: bike.id,
                  product_type: "vehicle",
                  period_start: t(from),
                  period_end: t(to),
                  amount: 500,
                },
              ],
            },
          ],
        },
      } as never,
    );
    expect(JSON.stringify({ data, error })).toContain("charge_rules_changed");
    resetShop();
  });
});

describe("store_charges(): ฿0 late charges, judged on totals (§7.4)", () => {
  /** store_charges()'s dry run as the shop's owner (claims set; run by the superuser). */
  function dryRun(orderId: string, charge: unknown, kinds = "late_return") {
    const claims = JSON.stringify({
      sub: shop.members.owner.id,
      role: "authenticated",
    });
    return sql(`
      begin;
      select set_config('request.jwt.claims', '${claims}', true);
      select platform_private.store_charges(
        '${shop.id}', '${orderId}', 'THB', '${JSON.stringify([charge]).replace(/'/g, "''")}'::jsonb,
        null, 200, false, array['${kinds}']);
      rollback;`).failed;
  }
  let orderId: string;
  let bikeId: string;
  const from = new Date("2026-12-01T03:00:00Z");
  const to = new Date("2026-12-02T03:00:00Z");
  beforeAll(async () => {
    resetShop();
    const bike = await vehicle(shop, 1);
    bikeId = bike.id;
    orderId = (
      await order(shop, [
        {
          product: bike.id,
          from: minutes(600),
          to: minutes(1200),
          unit: bike.units[0],
        },
      ])
    ).orderId;
  });
  const line = (
    rental: number,
    amount: number,
    more: Record<string, unknown> = {},
  ) => ({
    rental,
    kind: rental === 0 ? "period" : "extra",
    product_id: bikeId,
    product_type: rental === 0 ? "vehicle" : "gear",
    period_start: t(from),
    period_end: t(to),
    amount,
    ...more,
  });
  const late = (
    lines: Record<string, unknown>[],
    snapshot: Record<string, unknown> = {},
  ) => {
    const total = lines.reduce((s, l) => s + Number(l.amount), 0);
    return {
      kind: "late_return",
      priced_at: t(to),
      total,
      tax_total: 0,
      rate_groups: [],
      snapshot: { non_taxable: total, ...snapshot },
      lines,
    };
  };

  it("a late_return charge with a total of 0 only in the waiver shape, with a reason", () => {
    expect(dryRun(orderId, late([]))).toMatch(/invalid_charge/);
    expect(dryRun(orderId, late([line(0, 0)]))).toMatch(/invalid_charge/);
    expect(
      dryRun(
        orderId,
        late([line(0, 0)], { waived: true, reason: "Our mistake" }),
      ),
    ).toMatch(/invalid_charge/);
    expect(dryRun(orderId, late([], { waived: true }))).toMatch(
      /invalid_charge/,
    );
    expect(dryRun(orderId, late([], { waived: true, reason: "   " }))).toMatch(
      /invalid_charge/,
    );
    expect(
      dryRun(orderId, late([], { waived: true, reason: "x".repeat(501) })),
    ).toMatch(/invalid_charge/);
    expect(
      dryRun(orderId, late([], { waived: false, reason: "Our mistake" })),
    ).toMatch(/invalid_charge/);
    expect(
      dryRun(orderId, late([], { waived: true, reason: "Our mistake" })),
    ).toBe("");
  });

  it("a free line is not a waiver (bike +฿300, helmet ฿0); one line changed to ฿0 with the total above 0 is an ordinary price change (helmet ฿20)", () => {
    expect(dryRun(orderId, late([line(0, 300), line(1, 0)]))).toBe("");
    expect(
      dryRun(
        orderId,
        late([
          line(0, 0, {
            price_changed: true,
            price_change_num: 1,
            price_change_den: 1,
            list_price: 300,
            discount_total: 300,
          }),
          line(1, 20),
        ]),
      ),
    ).toBe("");
    // The waiver's keys on a priced late charge are refused.
    expect(
      dryRun(orderId, late([line(0, 300)], { waived: true, reason: "x" })),
    ).toMatch(/invalid_charge/);
  });

  it("§7.4: a carried change just under 100% never rounds a late amount to ฿0: 99.99% off ฿20 leaves ฿0.01", () => {
    // The carry's rounding (priceChangeOff(), 'never a free period'): the
    // staff discount is at most the price less one minor unit unless the
    // change is all of it. So the late charge is an ordinary ฿0.01, never a
    // ฿0 that would need a waiver or H's flag.
    const rentalId = run(
      `select id from platform.rentals where order_id = '${orderId}' and position = 0;`,
    );
    const rules = JSON.stringify({
      [rentalId]: {
        num: 9999,
        den: 10000,
        by: shop.members.owner.id,
        reason: null,
        shorter: false,
      },
    });
    const carried = (amount: number, off: number) =>
      sql(`
        begin;
        select set_config('platform.price_change_rules', '${rules}', true);
        select platform_private.store_charges(
          '${shop.id}', '${orderId}', 'THB',
          '${JSON.stringify([late([line(0, amount, { price_change_carried: true, price_change_off: off })])])}'::jsonb,
          array['${rentalId}']::uuid[], 1, false, array['late_return']);
        rollback;`).failed;
    expect(carried(1, 1999)).toBe("");
    expect(carried(0, 2000)).toMatch(/invalid_charge/);
  });
});

describe("return_rental() and edit_return_time() (§2.3, §7.4)", () => {
  it("late is judged by the order's grace, not the shop's after a change", async () => {
    resetShop();
    setShop({ grace: 240 });
    const forgiven = await outRental(-180);
    setShop({ grace: 0 });
    // 3 hours late, within the order's 4-hour grace: no charge is needed.
    expect(
      await answer(
        returnRental(staff(), shop, forgiven.orderId, forgiven.rentalIds[0]),
      ),
    ).toMatchObject({ ok: true, late: false });

    const strict = await outRental(-180);
    setShop({ grace: 240 });
    expect(
      await answer(
        returnRental(staff(), shop, strict.orderId, strict.rentalIds[0]),
      ),
    ).toMatchObject({
      ok: false,
      reason: "late_charge_needed",
      late_from: expect.any(String),
    });
    expect(
      new Date(
        (
          await answer(
            returnRental(staff(), shop, strict.orderId, strict.rentalIds[0]),
          )
        ).late_from as string,
      ).getTime(),
    ).toBe(strict.endsAt.getTime());
    resetShop();
  });

  it("edit_return_time() inside the order's non-zero grace: not late, no charge needed, even after the shop's grace goes to 0 (review of PR 144)", async () => {
    resetShop();
    setShop({ grace: 60 });
    const r = await outRental(-58);
    setShop({ grace: 0 });
    // Back 58 minutes late, inside the order's 60-minute grace.
    expect(
      await answer(
        returnRental(staff(), shop, r.orderId, r.rentalIds[0], {
          returned_at: t(justNow()),
        }),
      ),
    ).toMatchObject({ ok: true, late: false });
    const was = run(
      `select to_char(returned_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') from platform.rentals where id = '${r.rentalIds[0]}';`,
    );
    // Corrected to 50 minutes after the end: still inside the order's grace.
    expect(
      await answer(
        editReturnTime(staff(), shop, r.orderId, r.rentalIds[0], {
          returned_at: t(new Date(r.endsAt.getTime() + 50 * 60_000)),
          was_returned_at: was,
          reason: "Typed the wrong time",
        }),
      ),
    ).toMatchObject({ ok: true, late: false });
    expect(
      run(
        `select count(*) from platform.order_charges where order_id = '${r.orderId}' and kind in ('late_return', 'difference');`,
      ),
    ).toBe("0");
    resetShop();
  });

  it("a waiver from the change-price permission or the waive permission, refused with neither (decision E)", async () => {
    for (const [changePrice, waive, ok] of [
      [true, false, true],
      [false, true, true],
      [false, false, false],
    ] as const) {
      resetShop();
      setShop({ changePrice, waive });
      const r = await outRental(-180);
      const done = await answer(
        returnRental(staff(), shop, r.orderId, r.rentalIds[0], {
          returned_at: t(justNow()),
          waive_reason: "Customer stuck in traffic",
        }),
      );
      expect(done, `change ${changePrice}, waive ${waive}`).toMatchObject(
        ok ? { ok: true, late: true } : { ok: false, reason: "not_allowed" },
      );
      // The waiver's ฿0 late charge gets a batch of its own (after PR 141).
      if (ok)
        expect(batches(r.orderId)).toEqual({
          rows: ["booking:1000:true", "late_return:0:true"],
          count: 2,
        });
    }
    // edit_return_time() the same.
    resetShop();
    setShop({ changePrice: true, waive: false });
    const r = await outRental(-180);
    const at = justNow();
    expect(
      await answer(
        returnRental(staff(), shop, r.orderId, r.rentalIds[0], {
          returned_at: t(at),
          late_charge: lateCharge(
            [{ index: 0, productId: r.bike.id, endsAt: r.endsAt }],
            at,
            300,
          ),
        }),
      ),
    ).toMatchObject({ ok: true });
    const later = new Date(at.getTime() - 60_000);
    expect(
      await answer(
        editReturnTime(staff(), shop, r.orderId, r.rentalIds[0], {
          returned_at: t(later),
          was_returned_at: t(at),
          reason: "Typed wrong",
          waive_reason: "Our mistake",
        }),
      ),
    ).toMatchObject({ ok: true, late: true });
    setShop({ changePrice: false, waive: false });
    expect(
      await answer(
        editReturnTime(staff(), shop, r.orderId, r.rentalIds[0], {
          returned_at: t(at),
          was_returned_at: t(later),
          reason: "Typed wrong again",
          waive_reason: "Our mistake",
        }),
      ),
    ).toMatchObject({ ok: false, reason: "not_allowed" });
    resetShop();
  });

  it("decision H: free_booking accepted with a 100% price change in force, by staff with neither permission; refused without one", async () => {
    resetShop();
    const bike = await vehicle(shop, 1);
    const from = minutes(-600);
    const to = minutes(-180);
    const { data, error } = await staff().rpc(
      "create_order" as never,
      {
        p_tenant_id: shop.id,
        p_order: {
          channel: "walk_in",
          mode: "staff",
          action: "reserve",
          customer_id: await customer(shop),
          lines: [
            {
              product_id: bike.id,
              location_id: shop.locationId,
              quantity: 1,
              starts_at: t(from),
              ends_at: t(to),
              unit_ids: [bike.units[0]],
            },
          ],
          charges: [
            {
              kind: "booking",
              priced_at: new Date().toISOString(),
              total: 0,
              tax_total: 0,
              rate_groups: [],
              snapshot: { non_taxable: 0 },
              lines: [
                {
                  rental: 0,
                  kind: "period",
                  product_id: bike.id,
                  product_type: "vehicle",
                  period_start: t(from),
                  period_end: t(to),
                  list_price: 1000,
                  discount_total: 1000,
                  amount: 0,
                  price_changed: true,
                  price_change_num: 1,
                  price_change_den: 1,
                  override_reason: "Friend of the shop",
                },
              ],
            },
          ],
        },
      } as never,
    );
    expect(error).toBeNull();
    const made = data as unknown as {
      ok: boolean;
      order_id: string;
      lines: { rental_id: string }[];
    };
    expect(made.ok, JSON.stringify(made)).toBe(true);
    expect((await answer(pickUp(staff(), shop, made.order_id))).ok).toBe(true);
    run(
      `update platform.rentals set picked_up_at = starts_at where order_id = '${made.order_id}';`,
    );
    setShop({ changePrice: false, waive: false });
    const done = await answer(
      returnRental(staff(), shop, made.order_id, made.lines[0].rental_id, {
        returned_at: t(justNow()),
        no_late_charge: true,
        free_booking: true,
      }),
    );
    expect(done).toMatchObject({ ok: true, late: true, charge_id: null });
    expect(
      run(
        `select after ->> 'free_booking' from platform.audit_events where entity_id = '${made.order_id}' and action = 'return';`,
      ),
    ).toBe("true");

    // Without a 100% change in force: invalid_request.
    const plain = await outRental(-180);
    const refused = await returnRental(
      staff(),
      shop,
      plain.orderId,
      plain.rentalIds[0],
      {
        returned_at: t(justNow()),
        no_late_charge: true,
        free_booking: true,
      },
    );
    expect(refused.error?.message).toContain("invalid_request");
    // Only beside no_late_charge.
    const alone = await returnRental(
      staff(),
      shop,
      plain.orderId,
      plain.rentalIds[0],
      {
        returned_at: t(justNow()),
        free_booking: true,
      },
    );
    expect(alone.error?.message).toContain("invalid_request");
    resetShop();
  });

  it("a carried staff price change is accepted on the late lines (the call sets the rental's price-change rules)", async () => {
    resetShop();
    const bike = await vehicle(shop, 1);
    const from = minutes(-600);
    const to = minutes(-180);
    const { data } = await staff().rpc(
      "create_order" as never,
      {
        p_tenant_id: shop.id,
        p_order: {
          channel: "walk_in",
          mode: "staff",
          action: "reserve",
          customer_id: await customer(shop),
          lines: [
            {
              product_id: bike.id,
              location_id: shop.locationId,
              quantity: 1,
              starts_at: t(from),
              ends_at: t(to),
              unit_ids: [bike.units[0]],
            },
          ],
          charges: [
            {
              kind: "booking",
              priced_at: new Date().toISOString(),
              total: 750,
              tax_total: 0,
              rate_groups: [],
              snapshot: { non_taxable: 750 },
              lines: [
                {
                  rental: 0,
                  kind: "period",
                  product_id: bike.id,
                  product_type: "vehicle",
                  period_start: t(from),
                  period_end: t(to),
                  list_price: 1000,
                  discount_total: 250,
                  amount: 750,
                  price_changed: true,
                  price_change_num: 1,
                  price_change_den: 4,
                },
              ],
            },
          ],
        },
      } as never,
    );
    const made = data as unknown as {
      order_id: string;
      lines: { rental_id: string }[];
    };
    expect((await answer(pickUp(staff(), shop, made.order_id))).ok).toBe(true);
    run(
      `update platform.rentals set picked_up_at = starts_at where order_id = '${made.order_id}';`,
    );
    // Staff who may not change a price: the change carried (300, 75 off).
    setShop({ changePrice: false });
    const at = justNow();
    const carried = lateCharge(
      [{ index: 0, productId: bike.id, endsAt: to }],
      at,
      225,
    );
    carried.lines[0] = {
      ...carried.lines[0],
      price_change_carried: true,
      price_change_off: 75,
    } as never;
    const done = await answer(
      returnRental(staff(), shop, made.order_id, made.lines[0].rental_id, {
        returned_at: t(at),
        late_charge: carried,
      }),
    );
    expect(done, JSON.stringify(done)).toMatchObject({ ok: true, late: true });
    expect(
      run(
        `select price_change_carried || '|' || price_change_num || '/' || price_change_den from platform.order_lines where charge_id = '${done.charge_id}';`,
      ),
    ).toBe("true|1/4");
    resetShop();
  });
});

describe("a difference that nets a late charge holding money to ฿0 (§7.4, Fable's draft 7 finding 1)", () => {
  /** Returned 3 hours late with a ฿300 late charge, all paid. */
  async function paidLateReturn() {
    resetShop();
    const r = await outRental(-180);
    const at = justNow();
    const back = await answer(
      returnRental(staff(), shop, r.orderId, r.rentalIds[0], {
        returned_at: t(at),
        late_charge: lateCharge(
          [{ index: 0, productId: r.bike.id, endsAt: r.endsAt }],
          at,
          300,
        ),
      }),
    );
    expect(back.ok).toBe(true);
    await serverPays(shop, r.orderId, 1300);
    return { ...r, at };
  }
  const difference = (
    r: { bike: { id: string }; endsAt: Date; at: Date },
    snapshot: Record<string, unknown> = {},
  ) => ({
    kind: "difference",
    priced_at: new Date().toISOString(),
    total: -300,
    tax_total: 0,
    rate_groups: [],
    snapshot: { non_taxable: -300, ...snapshot },
    lines: [
      {
        rental: 0,
        kind: "credit",
        product_id: r.bike.id,
        product_type: "vehicle",
        period_start: t(r.endsAt),
        period_end: t(r.at),
        amount: -300,
      },
    ],
  });
  const waiver = { waived: true, reason: "Our mistake" };
  /** What a refusal says: the reason answered, or the error raised. */
  async function refusal(called: ReturnType<typeof editReturnTime>) {
    const { data, error } = await called;
    return error ? error.message : (data?.reason ?? (data?.ok ? "ok" : "?"));
  }

  it("the not-late correction (Wed 13:00 → Wed 09:50) needs no waiver, and refuses its keys", async () => {
    const r = await paidLateReturn();
    const ask = (snapshot: Record<string, unknown>) =>
      editReturnTime(staff(), shop, r.orderId, r.rentalIds[0], {
        returned_at: t(new Date(r.endsAt.getTime() - 10 * 60_000)),
        was_returned_at: t(r.at),
        reason: "It was on time",
        difference: difference(r, snapshot),
      });
    expect(await refusal(ask(waiver))).toContain("invalid_charge");
    expect(await answer(ask({}))).toMatchObject({
      ok: true,
      late: false,
      with_money: true,
    });
  });

  it("the no_late_charge correction (late, inside a day already paid) needs no waiver, and refuses its keys", async () => {
    const r = await paidLateReturn();
    const ask = (snapshot: Record<string, unknown>) =>
      editReturnTime(staff(), shop, r.orderId, r.rentalIds[0], {
        returned_at: t(new Date(r.endsAt.getTime() + 30 * 60_000)),
        was_returned_at: t(r.at),
        reason: "Back earlier than typed",
        no_late_charge: true,
        difference: difference(r, snapshot),
      });
    expect(await refusal(ask(waiver))).toContain("invalid_charge");
    expect(await answer(ask({}))).toMatchObject({
      ok: true,
      late: true,
      with_money: true,
    });
  });

  it("a waiver netting it to ฿0 needs waived and a reason on the difference (waive_reason_needed); with them it is taken", async () => {
    const r = await paidLateReturn();
    const ask = (snapshot: Record<string, unknown>) =>
      editReturnTime(staff(), shop, r.orderId, r.rentalIds[0], {
        returned_at: t(new Date(r.at.getTime() - 60_000)),
        was_returned_at: t(r.at),
        reason: "Waived after a call",
        waive_reason: "Our mistake",
        difference: difference(r, snapshot),
      });
    expect(await answer(ask({}))).toMatchObject({
      ok: false,
      reason: "waive_reason_needed",
    });
    expect(await refusal(ask({ waived: true }))).toContain("invalid_charge");
    expect(await answer(ask(waiver))).toMatchObject({
      ok: true,
      late: true,
      with_money: true,
    });
    expect(
      run(
        `select snapshot ->> 'reason' from platform.order_charges where order_id = '${r.orderId}' and kind = 'difference';`,
      ),
    ).toBe("Our mistake");
  });

  it("a second difference beside the late charge: the first (-฿100) counts, so the second (-฿200) nets it to ฿0 and needs the waiver (review of PR 144)", async () => {
    const r = await paidLateReturn();
    const part = (
      amount: number,
      at: Date,
      snapshot: Record<string, unknown> = {},
    ) => ({
      ...difference({ ...r, at }, snapshot),
      total: amount,
      snapshot: { non_taxable: amount, ...snapshot },
      lines: [{ ...difference({ ...r, at }).lines[0], amount }],
    });
    const first = new Date(r.at.getTime() - 60_000);
    expect(
      await answer(
        editReturnTime(staff(), shop, r.orderId, r.rentalIds[0], {
          returned_at: t(first),
          was_returned_at: t(r.at),
          reason: "Back a little earlier",
          late_charge: lateCharge(
            [{ index: 0, productId: r.bike.id, endsAt: r.endsAt }],
            first,
            200,
          ),
          difference: part(-100, first),
        }),
      ),
    ).toMatchObject({ ok: true, late: true, with_money: true });
    const second = new Date(r.at.getTime() - 120_000);
    const ask = (snapshot: Record<string, unknown>) =>
      editReturnTime(staff(), shop, r.orderId, r.rentalIds[0], {
        returned_at: t(second),
        was_returned_at: t(first),
        reason: "Waived after a call",
        waive_reason: "Our mistake",
        difference: part(-200, second, snapshot),
      });
    // ฿300 - ฿100 - ฿200 = ฿0: a waiver, which needs its keys.
    expect(await answer(ask({}))).toMatchObject({
      ok: false,
      reason: "waive_reason_needed",
    });
    expect(await answer(ask(waiver))).toMatchObject({
      ok: true,
      late: true,
      with_money: true,
    });
    expect(
      run(
        `select string_agg(total::text, ',' order by seq) from platform.order_charges where order_id = '${r.orderId}' and kind in ('late_return', 'difference') and status <> 'void';`,
      ),
    ).toBe("300,-100,-200");
    // Each call's charges in a batch of their own (after PR 141): the
    // booking, the return's late charge, then each edit's charges.
    const written = batches(r.orderId);
    expect(written.rows.every((row) => row.endsWith(":true"))).toBe(true);
    expect(written.rows).toContain("difference:-200:true");
    expect(written.count).toBeGreaterThanOrEqual(4);
  });

  it("the waiver's keys on a difference that doesn't net the late charges to ฿0 are refused", async () => {
    const r = await paidLateReturn();
    const later = new Date(r.at.getTime() - 60_000);
    const half = {
      ...difference(r, waiver),
      total: -100,
      snapshot: { non_taxable: -100, ...waiver },
      lines: [{ ...difference(r).lines[0], amount: -100 }],
    };
    expect(
      await refusal(
        editReturnTime(staff(), shop, r.orderId, r.rentalIds[0], {
          returned_at: t(later),
          was_returned_at: t(r.at),
          reason: "Back a little earlier",
          late_charge: lateCharge(
            [{ index: 0, productId: r.bike.id, endsAt: r.endsAt }],
            later,
            200,
          ),
          difference: half,
        }),
      ),
    ).toContain("invalid_charge");
  });
});

describe("the no-show wait, the overdue time and the reads (§2.2, §2.3, §3.1)", () => {
  const motoMangos = async (startsIn: number) =>
    (
      await orderWithRental(
        shop.id,
        {
          product_id: (await vehicle(shop)).id,
          location_id: shop.locationId,
          starts_at: minutes(startsIn).toISOString(),
          ends_at: minutes(startsIn + 600).toISOString(),
        },
        { channel: "marketplace", mode: "instant" },
      )
    ).orderId;

  it("a Moto Mangos no-show from pickup plus no_show_wait_minutes (60), a minute either side, at grace 0; the wait is the shop's", async () => {
    resetShop();
    expect(
      await answer(
        cancel(service, shop, await motoMangos(-59), "customer", "no_show"),
      ),
    ).toEqual({
      ok: false,
      reason: "too_early_for_no_show",
    });
    expect(
      (
        await answer(
          cancel(service, shop, await motoMangos(-61), "customer", "no_show"),
        )
      ).ok,
    ).toBe(true);
    setShop({ noShowWait: 0 });
    expect(
      (
        await answer(
          cancel(service, shop, await motoMangos(-1), "customer", "no_show"),
        )
      ).ok,
    ).toBe(true);
    setShop({ noShowWait: 120, grace: 0 });
    expect(
      (
        await answer(
          cancel(service, shop, await motoMangos(-90), "customer", "no_show"),
        )
      ).reason,
    ).toBe("too_early_for_no_show");
    resetShop();
  });

  it("rentals_past_end(): overdue at the booked end with grace 0, and at the order's grace, not the shop's, after a change", async () => {
    resetShop();
    const atEnd = await outRental(-30);
    setShop({ grace: 45 });
    const withGrace = await outRental(-30);
    setShop({ grace: 0 });
    const overdue = (rentalId: string) =>
      run(
        `select round(extract(epoch from overdue_at - ends_at) / 60) from platform_private.rentals_past_end(now(), '${shop.id}') where rental_id = '${rentalId}';`,
      );
    expect(overdue(atEnd.rentalIds[0])).toBe("0");
    expect(overdue(withGrace.rentalIds[0])).toBe("45");
    resetShop();
  });

  it("due Mon 23:30 with grace 0: '1 day overdue' at Tue 23:30, not before", async () => {
    resetShop();
    // The latest Monday 23:30 in Bangkok (UTC+7, no daylight saving) at least two days ago.
    const end = new Date(Date.now() - 2 * 86_400_000);
    end.setUTCHours(16, 30, 0, 0); // 23:30 in Bangkok
    while (end.getUTCDay() !== 1) end.setUTCDate(end.getUTCDate() - 1);
    const r = await outRental(0, {
      from: new Date(end.getTime() - 86_400_000),
      to: end,
    });
    const days = (now: Date) =>
      run(
        `select platform_private.days_reached(overdue_at, '${t(now)}', timezone) from platform_private.rentals_past_end('${t(now)}', '${shop.id}') where rental_id = '${r.rentalIds[0]}';`,
      );
    expect(days(new Date(end.getTime() + 86_400_000 - 60_000))).toBe("0");
    expect(days(new Date(end.getTime() + 86_400_000))).toBe("1");
  });

  it("today_board(): each return item carries its own order's grace", async () => {
    resetShop();
    const strict = await outRental(-30);
    setShop({ grace: 50 });
    const kind = await outRental(-30);
    setShop({ grace: 0 });
    const { data, error } = await staff().rpc(
      "today_board" as never,
      { p_tenant_id: shop.id } as never,
    );
    expect(error).toBeNull();
    const items = (
      data as unknown as {
        items: { rental_id: string; grace_minutes: number }[];
      }
    ).items;
    expect(
      items.find((i) => i.rental_id === strict.rentalIds[0])?.grace_minutes,
    ).toBe(0);
    expect(
      items.find((i) => i.rental_id === kind.rentalIds[0])?.grace_minutes,
    ).toBe(50);
    resetShop();
  });

  it("order_view(): the order's rules and the shop's no-show wait", async () => {
    resetShop();
    setShop({ grace: 20, noShowWait: 75 });
    const r = await outRental(600);
    resetShop();
    const { data, error } = await staff().rpc(
      "order_view" as never,
      {
        p_tenant_id: shop.id,
        p_order_id: r.orderId,
      } as never,
    );
    expect(error).toBeNull();
    const view = data as unknown as {
      order: { charge_rules: unknown };
      settings: { no_show_wait_minutes: number };
    };
    expect(view.order.charge_rules).toEqual({
      ...DEFAULT_RULES,
      grace_minutes: 20,
    });
    expect(view.settings.no_show_wait_minutes).toBe(60);
  });
});

describe("charged_days(): the SQL twin of rentalDays() (§7.3)", () => {
  it("agrees with rentalDays() on generated spans in three zones, both counting modes, across clock changes", () => {
    const zones = ["Asia/Bangkok", "Europe/London", "America/Santiago"];
    // A fixed pseudo-random sequence, so a failure can be run again.
    let seed = 20261214;
    const next = () =>
      (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    // Starts spread over the year, with clock-change weeks weighted in.
    const anchors = [
      "2026-01-10T00:00:00Z",
      "2026-03-27T00:00:00Z", // London springs forward 29 Mar
      "2026-04-03T00:00:00Z", // Santiago falls back 5 Apr
      "2026-09-04T00:00:00Z", // Santiago springs forward 6 Sep (midnight skipped)
      "2026-10-23T00:00:00Z", // London falls back 25 Oct
      "2026-12-20T00:00:00Z",
    ].map((s) => Date.parse(s));
    const spans: { zone: string; mode: string; start: Date; end: Date }[] = [];
    for (const zone of zones) {
      for (const mode of ["periods_24h", "calendar_days"]) {
        for (let i = 0; i < 60; i++) {
          const anchor = anchors[i % anchors.length];
          // Start on a whole quarter hour, sometimes exactly midnight UTC.
          const start = new Date(
            anchor + Math.floor(next() * 4 * 96) * 15 * 60_000,
          );
          const lengths = [
            15,
            60,
            23 * 60,
            24 * 60,
            24 * 60 + 15,
            47 * 60,
            72 * 60,
            35 * 24 * 60,
          ];
          const minutesLong =
            next() < 0.5
              ? lengths[Math.floor(next() * lengths.length)]
              : 1 + Math.floor(next() * 10 * 24 * 60);
          spans.push({
            zone,
            mode,
            start,
            end: new Date(start.getTime() + minutesLong * 60_000),
          });
        }
      }
    }
    // A few edges by hand: a return at local midnight, and at Santiago's skipped one.
    spans.push(
      {
        zone: "Asia/Bangkok",
        mode: "calendar_days",
        start: new Date("2026-12-07T03:00:00Z"),
        end: new Date("2026-12-07T17:00:00Z"),
      },
      {
        zone: "Asia/Bangkok",
        mode: "calendar_days",
        start: new Date("2026-12-07T03:00:00Z"),
        end: new Date("2026-12-08T17:00:00Z"),
      },
      {
        zone: "America/Santiago",
        mode: "calendar_days",
        start: new Date("2026-09-05T12:00:00Z"),
        end: new Date("2026-09-06T04:00:00Z"),
      },
    );
    const values = spans
      .map(
        (s, i) =>
          `(${i}, '${t(s.start)}'::timestamptz, '${t(s.end)}'::timestamptz, '${s.zone}', '${s.mode}')`,
      )
      .join(",\n");
    const out = sqlValue(`
      select i || '|' || coalesce(platform_private.charged_days(s, e, z, m)::text, 'null')
      from (values ${values}) v(i, s, e, z, m) order by i;`);
    const sqlDays = new Map(
      out.split("\n").map((l) => l.split("|") as [string, string]),
    );
    const mismatches = spans.flatMap((s, i) => {
      // A span that ends before it starts on the wall clock (inside the
      // hour a fall-back repeats) is refused by both: null in SQL.
      let ts: number | null = null;
      try {
        ts = rentalDays(s.start, s.end, {
          timeZone: s.zone,
          rules: { dayCounting: s.mode as "periods_24h" | "calendar_days" },
        });
      } catch {
        ts = null;
      }
      return String(ts) === sqlDays.get(String(i))
        ? []
        : [
            `${s.zone} ${s.mode} ${t(s.start)} → ${t(s.end)}: ts ${ts}, sql ${sqlDays.get(String(i))}`,
          ];
    });
    expect(mismatches).toEqual([]);
  });
});

describe("charged_days(): the edges, as explicit cases (review of PR 144)", () => {
  const days = (starts: string, ends: string, zone: string, mode: string) =>
    sql(
      `select coalesce(platform_private.charged_days('${starts}', '${ends}', '${zone}', ${mode})::text, 'null');`,
    );
  it("null for a span that doesn't run forward: the same instant, backwards, and inside London's repeated hour", () => {
    for (const mode of ["'periods_24h'", "'calendar_days'"]) {
      expect(
        days(
          "2026-12-07T03:00:00Z",
          "2026-12-07T03:00:00Z",
          "Asia/Bangkok",
          mode,
        ).out,
        mode,
      ).toBe("null");
      expect(
        days(
          "2026-12-07T03:00:00Z",
          "2026-12-06T03:00:00Z",
          "Asia/Bangkok",
          mode,
        ).out,
        mode,
      ).toBe("null");
      // 01:30 BST, then 01:10 GMT 40 minutes later: back 20 minutes on the clock.
      expect(
        days(
          "2026-10-25T00:30:00Z",
          "2026-10-25T01:10:00Z",
          "Europe/London",
          mode,
        ).out,
        mode,
      ).toBe("null");
    }
  });
  it("an unknown or missing counting mode is refused (invalid_day_counting, 22023)", () => {
    for (const mode of ["'hours'", "null"]) {
      const done = days(
        "2026-12-07T03:00:00Z",
        "2026-12-08T03:00:00Z",
        "Asia/Bangkok",
        mode,
      );
      expect(done.failed, mode).toContain("invalid_day_counting");
    }
    expect(
      days(
        "2026-12-07T03:00:00Z",
        "2026-12-08T03:00:00Z",
        "Asia/Bangkok",
        "'periods_24h'",
      ).out,
    ).toBe("1");
  });
});

describe("edit_charges(): 'fewer rental days' by the order's day counting (§7.3, review of PR 144)", () => {
  /**
   * A booking from 10:00 to 09:00 two days later, Bangkok time (47 hours:
   * 2 periods of 24 hours, 3 calendar days), with an owner's price change on
   * its line; edit_charges() asked to move its end to 23:00 the day before
   * (37 hours: still 2 periods, now 2 calendar days). The rentals it judges
   * shorter are the ones whose change rule says `shorter`, read inside the
   * call's transaction (rolled back).
   */
  async function shorterFlag(dayCounting: "periods_24h" | "calendar_days") {
    resetShop();
    setShop({ dayCounting });
    const bike = await vehicle(shop, 1);
    const day = new Date(Date.now() + 5 * 24 * 3_600_000);
    const base = Date.UTC(
      day.getUTCFullYear(),
      day.getUTCMonth(),
      day.getUTCDate(),
      3,
    );
    const from = new Date(base);
    const to = new Date(base + 47 * 3_600_000);
    const booked = await order(
      shop,
      [{ product: bike.id, from, to, unit: bike.units[0] }],
      { charge: 60000, rules: shopRules() },
    );
    // The shop goes back to 24-hour periods: the order's own counting is the one used.
    resetShop();
    const charge = run(
      `select id from platform.order_charges where order_id = '${booked.orderId}' and kind = 'booking';`,
    );
    const request = JSON.stringify({
      replace: [{ charge_id: charge, allocated: 0 }],
      rentals: [
        {
          rental_id: booked.rentalIds[0],
          starts_at: t(from),
          ends_at: t(new Date(base + 37 * 3_600_000)),
        },
      ],
      charges: [],
    });
    const out = run(`
      begin;
      update platform.order_lines
      set override_by = '${shop.members.owner.id}', override_reason = 'A deal',
          price_change_num = 15000, price_change_den = 60000
      where order_id = '${booked.orderId}' and kind = 'period';
      select 'x' from platform_private.edit_charges('${shop.id}', '${booked.orderId}',
        '${request}'::jsonb, array['period', 'difference']);
      select 'rules|' || (current_setting('platform.price_change_rules')::jsonb
        -> '${booked.rentalIds[0]}' ->> 'shorter');
      rollback;`);
    const line = out.split("\n").find((l) => l.startsWith("rules|"));
    return line?.split("|")[1];
  }
  it("calendar days: 3 days down to 2 is shorter; 24-hour periods: 2 and 2 is not", async () => {
    expect(await shorterFlag("calendar_days")).toBe("true");
    expect(await shorterFlag("periods_24h")).toBe("false");
  });
});

describe("the migration's guards", () => {
  it("each re-created function is checked by md5 against the body it replaces", () => {
    const text = migrationText();
    for (const fn of [
      "platform_private.store_charges(uuid,uuid,text,jsonb,uuid[],integer,boolean,text[])",
      "platform_private.edit_charges(uuid,uuid,jsonb,text[])",
      "platform.return_rental(uuid,uuid,uuid,jsonb)",
      "platform.edit_return_time(uuid,uuid,uuid,jsonb)",
      "platform.cancel_order(uuid,uuid,text,text)",
      "platform_private.rentals_past_end(timestamptz,uuid)",
      "platform.today_board(uuid,uuid)",
      "platform.order_view(uuid,uuid)",
      "platform.save_order_settings(uuid,jsonb)",
      "platform_private.order_settings(uuid)",
    ]) {
      expect(text, fn).toMatch(
        new RegExp(`'${fn.replace(/[().[\]]/g, "\\$&")}',\\s*'[0-9a-f]{32}'`),
      );
    }
  });
});
