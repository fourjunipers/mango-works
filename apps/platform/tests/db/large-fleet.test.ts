/**
 * A shop with more than 1,000 units (issue 221). The API answers at most
 * 1,000 rows (`max_rows`, on both stacks) and says nothing about the rest:
 * these reads used to stop there. Each now reads page by page (allPages(),
 * @mango/db/paged), and the Fleet's "available" and the New order form's units
 * are read for vehicles only, on the server.
 *
 * One shop, its own vehicles, built by SQL with fixed offsets from now:
 *
 * - vehicle A: 1,050 units, plates LF-…-0001 to -1050. 1,049 are at the
 *   shop's first place (no notice) and in repair from an hour ago to a day
 *   ahead; the last, inserted alone and last, is A's only unit at a second
 *   place that asks for 48 hours' notice;
 * - vehicle B: 60 units, plates ZZ-…, after every one of A's by plate;
 * - tracked gear G: 1,100 units at the first place, 1,050 in repair now;
 * - tax and insurance: one road tax and one compulsory insurance on every
 *   vehicle (2,220 rows), expiring from 100 days ahead, except B's last
 *   plate, whose road tax lapsed two years ago and was never renewed;
 * - 1,001 coupons, so 1,001 coupon rows in the audit log.
 *
 * A second shop asks the test helper vehicle() for 1,001 units.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  getBlockedUnitIds,
  getFleet,
  getFleetRenewals,
  getGearUnits,
  getImportTargets,
} from "@/lib/fleet-data";
import { getShopNoticeHours } from "@/lib/booking-rules-data";
import { getNewOrderUnits } from "@/lib/new-order-data";
import { getCouponAudit } from "@/lib/coupons-data";
import { buildFleetList, defaultFleetList } from "@/lib/fleet-list";
import { planImport } from "@/lib/fleet-import";
import { parseCsv } from "@/lib/csv";
import { createTenant, deleteTenant, sql, sqlValue, type TestTenant } from "./helpers";
import { vehicle } from "./order-status";

vi.setConfig({ testTimeout: 60_000 });

// The reads run as the signed-in user (createClient()): here the shop's
// owner, who may read money and the audit log.
const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => state.client,
}));

let shop: TestTenant;
let other: TestTenant;
let a: string;
let b: string;
let gear: string;
let second: string;
let lapsed: string;
const tag = randomUUID().slice(0, 8);

function run(statements: string) {
  const { failed } = sql(statements);
  if (failed) throw new Error(`psql failed: ${failed.trim()}`);
}

beforeAll(async () => {
  [shop, other] = await Promise.all([
    createTenant("large-fleet", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    }),
    createTenant("large-fleet-helper", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    }),
  ]);
  state.client = shop.members.owner.db;
  // Products through the helper (with no units), units by SQL.
  a = (await vehicle(shop, 0)).id;
  b = (await vehicle(shop, 0)).id;
  const made = await shop.members.owner.db.rpc("create_general_product", {
    p_tenant_id: shop.id,
    p_type: "gear",
    p_name: `Helmet ${tag}`,
    p_track_units: true,
    p_quantities: [{ location_id: shop.locationId, quantity: 1 }],
  } as never);
  if (made.error) throw new Error(made.error.message);
  gear = made.data as unknown as string;

  second = sqlValue(
    `update platform.locations set min_notice_hours = null where id = '${shop.locationId}';
     insert into platform.locations (tenant_id, name, timezone, min_notice_hours)
     values ('${shop.id}', 'Second place ${tag}', 'Asia/Bangkok', 48)
     returning id;`,
  )
    .split("\n")
    .map((line) => line.trim())
    .find((line) => /^[0-9a-f-]{36}$/.test(line))!;
  run(
    `insert into platform.units (tenant_id, product_id, location_id, plate)
     select '${shop.id}', '${a}', '${shop.locationId}', 'LF-${tag}-' || lpad(g::text, 4, '0')
     from generate_series(1, 1049) g;`,
  );
  // Alone, and last: A's one unit at the place with 48 hours' notice.
  run(
    `insert into platform.units (tenant_id, product_id, location_id, plate)
     values ('${shop.id}', '${a}', '${second}', 'LF-${tag}-1050');`,
  );
  run(
    `insert into platform.units (tenant_id, product_id, location_id, plate)
     select '${shop.id}', '${b}', '${shop.locationId}', 'ZZ-${tag}-' || lpad(g::text, 4, '0')
     from generate_series(1, 60) g;`,
  );
  run(
    `insert into platform.units (tenant_id, product_id, product_type, location_id)
     select '${shop.id}', '${gear}', 'gear', '${shop.locationId}'
     from generate_series(1, 1099) g;`,
  );

  const now = Date.now();
  const from = new Date(now - 3_600_000).toISOString();
  const to = new Date(now + 86_400_000).toISOString();
  run(
    `insert into platform.unit_blocks (tenant_id, unit_id, kind, period)
     select '${shop.id}', id, 'downtime', tstzrange('${from}', '${to}')
     from platform.units where product_id = '${a}' and location_id = '${shop.locationId}';`,
  );
  run(
    `insert into platform.unit_blocks (tenant_id, unit_id, kind, period)
     select '${shop.id}', id, 'downtime', tstzrange('${from}', '${to}')
     from platform.units where product_id = '${gear}' order by id limit 1050;`,
  );

  const last = `ZZ-${tag}-0060`;
  // Recorded by the owner: the table's trigger names the caller.
  const asOwner = `select set_config('request.jwt.claims', '{"sub":"${shop.members.owner.id}"}', true);`;
  run(
    `begin; ${asOwner}
     insert into platform.unit_renewals (tenant_id, unit_id, kind, expires_at, recorded_by)
     select '${shop.id}', u.id, k.kind, current_date + 100 + (row_number() over (order by u.id) % 200)::int,
       '${shop.members.owner.id}'
     from platform.units u
     cross join (values ('road_tax'), ('compulsory_insurance')) as k (kind)
     where u.tenant_id = '${shop.id}' and u.product_type = 'vehicle'
       and not (u.plate = '${last}' and k.kind = 'road_tax');
     commit;`,
  );
  lapsed = sqlValue(
    `begin; ${asOwner}
     insert into platform.unit_renewals (tenant_id, unit_id, kind, expires_at, recorded_by)
     select '${shop.id}', id, 'road_tax', current_date - 730, '${shop.members.owner.id}'
     from platform.units where tenant_id = '${shop.id}' and plate = '${last}'
     returning id;
     commit;`,
  )
    .split("\n")
    .map((line) => line.trim())
    .find((line) => /^[0-9a-f-]{36}$/.test(line))!;

  run(
    `insert into platform.coupons (tenant_id, currency, code, kind, percent_bp)
     select '${shop.id}', 'THB', 'LF' || upper(substr(md5('${tag}' || g), 1, 10)), 'percent', 500
     from generate_series(1, 1001) g;`,
  );
}, 300_000);

afterAll(async () => {
  await deleteTenant(shop);
  await deleteTenant(other);
});

describe("a shop with more than 1,000 units (issue 221)", () => {
  it("the Fleet has every vehicle: 1,050 of A and 60 of B", async () => {
    const fleet = await getFleet(shop.id);
    const units = (id: string) => fleet.find((p) => p.id === id)!.units;
    expect(units(a)).toHaveLength(1050);
    expect(units(b)).toHaveLength(60);
    expect(new Set(units(a).map((u) => u.id)).size).toBe(1050);
  });

  it("the vehicles held right now: the 1,049 of A in repair, and no gear", async () => {
    const blocked = await getBlockedUnitIds(shop.id, new Date());
    const expected = sqlValue(
      `select string_agg(id::text, ',' order by id) from platform.units
       where product_id = '${a}' and location_id = '${shop.locationId}';`,
    ).split(",");
    expect(blocked.size).toBe(1049);
    expect([...blocked].sort()).toEqual(expected);
  });

  it("the Fleet list shows 1 of A's 1,050 available and all 60 of B's", async () => {
    const [fleet, blocked] = await Promise.all([
      getFleet(shop.id),
      getBlockedUnitIds(shop.id, new Date()),
    ]);
    const built = buildFleetList(
      fleet.map((p) => ({
        id: p.id,
        name: p.name,
        kind: p.vehicle_type,
        categories: p.categories,
        retired: p.retired_at !== null,
        units: p.units,
      })),
      blocked,
      defaultFleetList,
    );
    const row = (id: string) => built.rows.find((r) => r.id === id)!;
    expect([row(a).vehicles, row(a).available]).toEqual([1050, 1]);
    expect([row(b).vehicles, row(b).available]).toEqual([60, 60]);
  });

  it("every tax and insurance record, the lapsed one included", async () => {
    const renewals = await getFleetRenewals(shop.id);
    expect(renewals).toHaveLength(2220);
    expect(renewals.some((r) => r.id === lapsed)).toBe(true);
  });

  it("the gear product has its 1,100 units, 1,050 of them in repair", async () => {
    const units = await getGearUnits(shop.id, gear);
    expect(units).toHaveLength(1100);
    expect(units.filter((u) => u.inRepair)).toHaveLength(1050);
    expect(units.filter((u) => u.held)).toHaveLength(1050);
  });

  it("Moto Mangos notice for A is the 48 hours of the place of its 1,050th unit", async () => {
    expect(await getShopNoticeHours(shop.id, a)).toBe(48);
  });

  it("New order offers every vehicle, 1,110, and no gear", async () => {
    const units = await getNewOrderUnits(shop.id);
    expect(units).toHaveLength(1110);
    expect(units.every((u) => u.product_id === a || u.product_id === b)).toBe(true);
    expect(units.some((u) => u.plate === `ZZ-${tag}-0060`)).toBe(true);
  });

  it("an import is checked against every plate: B's last plate is caught on line 2", async () => {
    const targets = await getImportTargets(shop.id);
    expect(targets.plates).toHaveLength(1110);
    const plan = planImport(parseCsv(`product,plate\nNew scooter,ZZ-${tag}-0060\n`), {
      currency: "THB",
      distanceUnit: "km",
      locations: [{ id: shop.locationId, name: "Main", isDefault: true }],
      products: targets.products,
      plates: targets.plates,
      newId: randomUUID,
    });
    expect(plan.errors.filter((e) => e.column === "plate")).toEqual([
      { line: 2, column: "plate", code: "plateExists", value: `ZZ-${tag}-0060` },
    ]);
  });

  it("an import whose checks cannot be read is refused, not saved unchecked", async () => {
    const failing = {
      from: () => {
        const chain: Record<string, unknown> = {};
        const answer = { data: null, error: { message: "read failed" }, count: null };
        for (const name of ["select", "eq", "not", "order", "range"])
          chain[name] = () => chain;
        chain.then = (resolve: (v: unknown) => unknown) => resolve(answer);
        return chain;
      },
    };
    state.client = failing;
    try {
      await expect(getImportTargets(shop.id)).rejects.toThrow();
    } finally {
      state.client = shop.members.owner.db;
    }
  });

  it("the coupons' history has all 1,001 coupons", async () => {
    const audit = await getCouponAudit(shop.id);
    expect(audit).toHaveLength(1001);
  });
});

describe("the vehicle() test helper", () => {
  it("returns every id when asked for 1,001 units", async () => {
    const made = await vehicle(other, 1001);
    const ids = sqlValue(
      `select string_agg(id::text, ',' order by id) from platform.units where product_id = '${made.id}';`,
    ).split(",");
    expect(made.units).toHaveLength(1001);
    expect(made.units).toEqual(ids);
  });
});
