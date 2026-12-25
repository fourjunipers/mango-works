/**
 * Settings, product and pricing reads past the API's 1,000 rows (issue 229,
 * part 2 group A). The API answers at most 1,000 rows (`max_rows`, on both
 * stacks) and says nothing about the rest, an embedded list included: each
 * of these used to stop there. The ones a save, a price or a refusal builds
 * from read by key (keysetPages()) and are sorted afterwards; the rest page
 * in the database's order (allPages()). Each sorted read is checked against
 * the database's own order, ties included.
 *
 * One shop of its own, built by SQL with this file's tag:
 *
 * - 1,011 live vehicles (1,005 numbered, 6 with names whose order a sort
 *   could get wrong) and 1,005 tracked gear products, one unit each;
 * - 1,005 more locations, 1,005 closures at the default one (fixed days,
 *   one a day from 1 January 2031);
 * - a pricing row for every product, on one tax profile; 1,005 more tax
 *   profiles and 1,005 shared price lists;
 * - 1,005 coupons, one of them for 500 products (save_coupon()'s most);
 *   1,005 seasons (fixed days from 1 January 2031), one of them for 1,005
 *   products;
 * - 1,005 of the platform-wide catalog's requests, one linked to each
 *   numbered vehicle, removed at the end.
 *
 * The round trips save a season, a coupon and lists of extras unchanged
 * through the form's own functions. Only the season's can pass 1,000: a
 * coupon holds at most 500 products (save_coupon()) and a list at most 100
 * extras (save_product_extras()), so those two are pins. Booking rules can't
 * be saved for more than 500 vehicles or 200 locations at all
 * (save_booking_rules()): pinned as refused whole.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { getFleet, getLocationClosures, getProductStock } from "@/lib/fleet-data";
import { getBookingRules } from "@/lib/booking-rules-data";
import { saveBookingRules, type BookingRulesDb } from "@/lib/booking-rules-save";
import { ruleField, filledIn, ruleText } from "@/lib/booking-rules";
import { getCoupon, getCouponProducts, getCoupons } from "@/lib/coupons-data";
import { couponDraft, couponPayload } from "@/lib/coupon-form";
import { saveCoupon, type CouponSaveDb } from "@/lib/coupon-save";
import { getExtrasScreen } from "@/lib/extras-data";
import { draftsOf } from "@/lib/extras";
import { saveExtrasList, type ExtrasDb } from "@/lib/extras-save";
import { getPriceCheckProducts } from "@/lib/new-order-data";
import {
  getSeason,
  getSeasonProducts,
  getSeasons,
  getTaxProfileUses,
  productsUsingProfile,
} from "@/lib/settings-data";
import { seasonDraft, seasonPayload } from "@/lib/seasons";
import { getSeasonAudit, getTaxProfileNames, getTemplateNames } from "@/lib/pricing-data";
import { getProductsWithoutHourly } from "@/lib/charge-rules-data";
import {
  createTenant,
  deleteTenant,
  sql,
  sqlValue,
  type TestTenant,
} from "./helpers";

vi.setConfig({ testTimeout: 60_000 });

// The reads run as the signed-in user (createClient()): here the shop's
// owner, who may read prices and the audit log.
const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => state.client,
}));

const N = 1005;
const tag = randomUUID().slice(0, 8);
const make = `ZZ Settings ${tag}`;
/** Names whose order a careless sort gets wrong: case, an accent, digits. */
const MIXED = ["LS mix Zebra", "LS mix apple", "LS mix Äpfel", "LS mix Banana", "LS mix 10", "LS mix 9"];
let shop: TestTenant;
let profile: string;
let bigCoupon: string;
let bigSeason: string;

function run(statements: string) {
  const { failed } = sql(statements);
  if (failed) throw new Error(`psql failed: ${failed.trim()}`);
}

/** One column of a statement's rows, in the statement's order. */
function column(query: string): string[] {
  const out = sqlValue(`${query};`);
  return out === "" ? [] : out.split("\n").map((line) => line.trim());
}

function one(query: string): string {
  const [value] = column(query);
  if (value === undefined) throw new Error(`no row: ${query}`);
  return value;
}

const own = () => `tenant_id = '${shop.id}'`;

beforeAll(async () => {
  shop = await createTenant("large-settings", {
    country: "TH",
    currency: "THB",
    locale: "th-TH",
    timezone: "Asia/Bangkok",
  });
  state.client = shop.members.owner.db;
  const mixed = MIXED.map((name) => `('${name}')`).join(", ");
  run(`
    insert into public.bike_catalog (make, model, type, transmission, cc, status, requested_by_tenant_id)
      select '${make}', 'Request ' || lpad(g::text, 4, '0'), 'city_scooter', 'automatic', 125, 'requested', '${shop.id}'
      from generate_series(1, ${N}) g;
  `);
  // Rows only: the tables' own triggers (audit, counts, the catalog copy)
  // aren't what is read here, apart from the seasons' audit below.
  run(`
    begin;
    set local session_replication_role = replica;
    insert into platform.products (tenant_id, name, type, tracking, vehicle_type, catalog_id)
      select '${shop.id}', 'LS vehicle ' || lpad(g::text, 4, '0'), 'vehicle', 'unit', 'motorbike', c.id
      from generate_series(1, ${N}) g
      join public.bike_catalog c on c.make = '${make}' and c.model = 'Request ' || lpad(g::text, 4, '0');
    insert into platform.products (tenant_id, name, type, tracking, vehicle_type)
      select '${shop.id}', name, 'vehicle', 'unit', 'motorbike' from (values ${mixed}) v (name);
    insert into platform.products (tenant_id, name, type, tracking)
      select '${shop.id}', 'LS gear ' || lpad(g::text, 4, '0'), 'gear', 'unit'
      from generate_series(1, ${N}) g;
    insert into platform.units (tenant_id, product_id, product_type, location_id, status)
      select '${shop.id}', id, 'gear', '${shop.locationId}', 'active'
      from platform.products where ${own()} and type = 'gear';
    insert into platform.locations (tenant_id, name, timezone)
      select '${shop.id}', 'LS place ' || lpad(g::text, 4, '0'), 'Asia/Bangkok'
      from generate_series(1, ${N}) g;
    insert into platform.location_closures (tenant_id, location_id, start_date, end_date, note)
      select '${shop.id}', '${shop.locationId}', date '2031-01-01' + g, date '2031-01-01' + g, 'LS ' || g
      from generate_series(0, ${N - 1}) g;
    insert into platform.tax_profiles (tenant_id, name, rate_bp)
      select '${shop.id}', 'LS tax ' || lpad(g::text, 4, '0'), 700 from generate_series(0, ${N}) g;
    insert into platform.product_pricing (tenant_id, product_id, product_type, currency, pricing_method,
        price_amount, price_period, tax_profile_id)
      select '${shop.id}', p.id, p.type, 'THB', 'per_period', 10000, 'day', t.id
      from platform.products p
      join platform.tax_profiles t on t.tenant_id = p.tenant_id and t.name = 'LS tax 0000'
      where p.tenant_id = '${shop.id}';
    insert into platform.price_templates (tenant_id, name, currency, kind)
      select '${shop.id}', 'LS list ' || g, 'THB', 'amounts' from generate_series(1, ${N}) g;
    insert into platform.coupons (tenant_id, currency, code, kind, percent_bp, channels)
      select '${shop.id}', 'THB', 'LS' || upper(substr(md5('${tag}' || g), 1, 10)), 'percent', 500, '{staff}'
      from generate_series(1, ${N}) g;
    insert into platform.coupon_products (tenant_id, coupon_id, product_id)
      select '${shop.id}', c.id, p.id
      from (select id from platform.coupons where ${own()} order by code limit 1) c
      cross join (select id from platform.products where ${own()} and type = 'gear' order by id limit 500) p;
    update platform.coupons set all_products = false
      where id = (select id from platform.coupons where ${own()} order by code limit 1);
    commit;
  `);
  // The seasons with their own triggers: their audit rows are read.
  run(`
    insert into platform.price_rules (tenant_id, name, starts_on, ends_on, adjust_bp, all_products)
      select '${shop.id}', 'LS season ' || lpad(g::text, 4, '0'),
        date '2031-01-01' + g, date '2031-01-01' + g, 1000, g <> 0
      from generate_series(0, ${N - 1}) g;
  `);
  run(`
    begin;
    set local session_replication_role = replica;
    insert into platform.price_rule_products (tenant_id, rule_id, product_id)
      select '${shop.id}', r.id, p.id
      from (select id from platform.price_rules where ${own()} and not all_products) r
      cross join (select id from platform.products where ${own()} and type = 'gear') p;
    commit;
  `);
  profile = one(`select id::text from platform.tax_profiles where ${own()} and name = 'LS tax 0000'`);
  bigCoupon = one(`select id::text from platform.coupons where ${own()} and not all_products`);
  bigSeason = one(`select id::text from platform.price_rules where ${own()} and not all_products`);
}, 300_000);

afterAll(async () => {
  await deleteTenant(shop);
  sql(`delete from public.bike_catalog where make = '${make}';`);
}, 180_000);

describe("reads that build a save, past 1,000 (issue 229)", () => {
  it("getBookingRules: every live vehicle and every location, in the database's order", async () => {
    const read = await getBookingRules(shop.id);
    expect(read.vehicles.map((v) => v.id)).toEqual(
      column(`select id::text from platform.products
              where ${own()} and type = 'vehicle' and retired_at is null order by name, id`),
    );
    expect(read.locations.map((l) => l.id)).toEqual(
      column(`select id::text from platform.locations where ${own()}
              order by is_default desc, name, id`),
    );
    expect(read.vehicles).toHaveLength(N + MIXED.length);
    expect(read.locations).toHaveLength(N + 1);
  });

  // save_booking_rules() takes at most 500 vehicles and 200 locations: a
  // shop with more can't save Booking rules, before this change or after it
  // (refused whole, nothing written; for issue 251). A pin.
  it("Booking rules for 1,011 vehicles and 1,006 locations: the save is refused whole, nothing written (pin)", async () => {
    const read = await getBookingRules(shop.id);
    const lastVehicle = read.vehicles.at(-1)!;
    const form = new Map<string, string>([
      ["allow_overbooking", read.shop.allow_overbooking ? "on" : ""],
      ["hold_minutes", String(read.shop.hold_minutes)],
      ["buffer_after_hours", filledIn.timeBetween(read.shop.buffer_after_minutes).text],
    ]);
    for (const l of read.locations)
      for (const rule of ["booking_cutoff_minutes", "min_days_advance", "min_days_walkin"] as const)
        form.set(ruleField.location(l.id, rule), ruleText.whole(l[rule]));
    for (const l of read.locations)
      form.set(ruleField.location(l.id, "min_notice_hours"), filledIn.notice(l.min_notice_hours).text);
    for (const v of read.vehicles)
      for (const rule of ["min_days_advance", "min_days_walkin"] as const)
        form.set(ruleField.vehicle(v.id, rule), ruleText.whole(v[rule]));
    form.set(ruleField.vehicle(lastVehicle.id, "min_days_advance"), "7");
    const answer = await saveBookingRules(
      shop.members.owner.db as unknown as BookingRulesDb,
      shop.id,
      (name) => form.get(name) ?? "",
      read,
    );
    expect(answer).toEqual({ ok: false, errors: { form: "bookingRulesInvalid" } });
    expect(one(`select coalesce(min_days_advance::text, 'none') from platform.products where id = '${lastVehicle.id}'`)).toBe("none");
  });

  it("getCouponProducts: every product, by name in the database's order", async () => {
    const products = await getCouponProducts(shop.id);
    expect(products.map((p) => p.id)).toEqual(
      column(`select id::text from platform.products where ${own()} order by name, id`),
    );
  });

  // save_coupon() takes at most 500 products, so a coupon's links never pass
  // 1,000: a pin.
  it("a coupon for 500 products, saved unchanged through its form, keeps all 500 (pin)", async () => {
    const record = (await getCoupon(shop.id, bigCoupon))!;
    expect(record.product_ids).toHaveLength(500);
    const sent = couponPayload(couponDraft(record), shop.currency, record.id);
    if (!sent.ok) throw new Error(JSON.stringify(sent.errors));
    const answer = await saveCoupon(
      shop.members.owner.db as unknown as CouponSaveDb,
      shop.id,
      sent.payload,
    );
    expect(answer.ok).toBe(true);
    expect(one(`select count(*)::text from platform.coupon_products where coupon_id = '${bigCoupon}'`)).toBe("500");
  });

  it("getSeasonProducts: every product, by name in the database's order", async () => {
    const products = await getSeasonProducts(shop.id);
    expect(products.map((p) => p.id)).toEqual(
      column(`select id::text from platform.products where ${own()} order by name, id`),
    );
  });

  it("a season for 1,005 products, saved unchanged through its form, keeps all 1,005", async () => {
    const row = (await getSeason(shop.id, bigSeason))!;
    expect(row.product_ids).toHaveLength(N);
    const sent = seasonPayload(seasonDraft(row), row.id);
    if (!sent.ok) throw new Error(JSON.stringify(sent.errors));
    const { error } = await shop.members.owner.db.rpc("save_price_rule", {
      p_tenant_id: shop.id,
      p_rule: sent.payload as never,
    });
    expect(error).toBeNull();
    expect(one(`select count(*)::text from platform.price_rule_products where rule_id = '${bigSeason}'`)).toBe(String(N));
  });

  it("getExtrasScreen: every gear product, priced, by name in the database's order", async () => {
    const vehicle = one(`select id::text from platform.products where ${own()} and name = 'LS vehicle 0001'`);
    const screen = await getExtrasScreen(shop.id, vehicle, true);
    expect([...screen.products.keys()]).toEqual(
      column(`select id::text from platform.products
              where ${own()} and type in ('gear', 'service') order by name, id`),
    );
    expect([...screen.products.values()].every((p) => p.priced === true)).toBe(true);
  });

  // A list holds at most 100 extras (save_product_extras(), EXTRAS_PER_LIST),
  // so one vehicle's screen reads at most 200 rows: this can't pass 1,000.
  // A pin: a full list and a full shop list, saved unchanged, stay as they are.
  it("full lists of extras, saved unchanged through the form, stay as they are (pin)", async () => {
    const vehicle = one(`select id::text from platform.products where ${own()} and name = 'LS vehicle 0002'`);
    const gear = column(`select id::text from platform.products where ${own()} and type = 'gear' order by name limit 200`);
    const list = (ids: string[]) =>
      JSON.stringify({
        lines: ids.map((id) => ({ extraProductId: id, included: "1", most: "" })),
        notOffered: [],
      });
    const owner = shop.members.owner.db as unknown as ExtrasDb;
    expect(await saveExtrasList(owner, shop.id, null, list(gear.slice(0, 100)))).toEqual({ ok: true });
    expect(await saveExtrasList(owner, shop.id, vehicle, list(gear.slice(100, 200)))).toEqual({ ok: true });
    const before = sqlValue(`select string_agg(coalesce(product_id::text, '-') || extra_product_id || sort_position,
      ',' order by product_id nulls first, extra_product_id) from platform.product_extras where ${own()};`);
    const screen = await getExtrasScreen(shop.id, vehicle, true);
    expect(screen.own).toHaveLength(100);
    expect(screen.shopWide).toHaveLength(100);
    expect(await saveExtrasList(owner, shop.id, vehicle, JSON.stringify(draftsOf(screen.own)))).toEqual({ ok: true });
    expect(await saveExtrasList(owner, shop.id, null, JSON.stringify(draftsOf(screen.shopWide)))).toEqual({ ok: true });
    expect(
      sqlValue(`select string_agg(coalesce(product_id::text, '-') || extra_product_id || sort_position,
        ',' order by product_id nulls first, extra_product_id) from platform.product_extras where ${own()};`),
    ).toBe(before);
  });

  it("getPriceCheckProducts: every live vehicle and gear, by kind then name in the database's order", async () => {
    const products = await getPriceCheckProducts(shop.id);
    expect(products.map((p) => p.id)).toEqual(
      column(`select id::text from platform.products
              where ${own()} and type in ('vehicle', 'gear', 'service') and retired_at is null
              order by type desc, name, id`),
    );
  });

  it("productsUsingProfile: every product on the tax profile", async () => {
    const using = await productsUsingProfile(shop.id, profile);
    expect(using).toHaveLength(2 * N + MIXED.length);
  });
});

describe("screens past 1,000 (issue 229)", () => {
  it("getFleet: every vehicle, by name, each with its catalog request", async () => {
    const fleet = await getFleet(shop.id);
    expect(fleet.map((v) => v.id)).toEqual(
      column(`select id::text from platform.products where ${own()} and type = 'vehicle' order by name, id`),
    );
    const requested = fleet.filter((v) => v.entry_status === "requested");
    expect(requested).toHaveLength(N);
  });

  it("getProductStock: a line for each of 1,005 gear products", async () => {
    const lines = await getProductStock(shop.id);
    expect(lines).toHaveLength(N);
    expect(new Set(lines.map((l) => l.product_id)).size).toBe(N);
    expect(lines.every((l) => l.in_stock === 1)).toBe(true);
  });

  it("getTaxProfileUses: every profile, and the products on the first", async () => {
    const uses = await getTaxProfileUses(shop.id);
    expect(uses).toHaveLength(N + 1);
    expect(uses.find((u) => u.id === profile)!.products).toHaveLength(2 * N + MIXED.length);
  });

  it("getCoupons: every coupon", async () => {
    const coupons = await getCoupons(shop.id);
    expect(coupons).toHaveLength(N);
    expect(coupons.find((c) => c.id === bigCoupon)!.product_ids).toHaveLength(500);
  });

  it("getSeasons: every season, by first day, with every product of the one for 1,005", async () => {
    const seasons = await getSeasons(shop.id);
    expect(seasons.map((s) => s.id)).toEqual(
      column(`select id::text from platform.price_rules where ${own()} order by starts_on, name, id`),
    );
    expect(seasons.find((s) => s.id === bigSeason)!.product_ids).toHaveLength(N);
  });

  it("getSeason: a season past the first 1,000, by its id", async () => {
    const last = one(`select id::text from platform.price_rules where ${own()} order by starts_on desc limit 1`);
    expect((await getSeason(shop.id, last))?.id).toBe(last);
    expect(await getSeason(shop.id, randomUUID())).toBeNull();
  });

  it("getSeasonAudit: every season's audit row", async () => {
    const audit = await getSeasonAudit(shop.id);
    const created = Number(
      one(`select count(*)::text from platform.audit_events where ${own()} and entity = 'price_rules'`),
    );
    expect(created).toBeGreaterThan(1000);
    expect(audit).toHaveLength(created);
  });

  it("getTemplateNames and getTaxProfileNames: every list and every profile", async () => {
    expect((await getTemplateNames(shop.id)).size).toBe(N);
    expect((await getTaxProfileNames(shop.id)).size).toBe(N + 1);
  });

  // Its hand loop paged already; it now asks for the count too: a pin.
  it("getProductsWithoutHourly: every pricing row counted (pin)", async () => {
    expect(await getProductsWithoutHourly(shop.id)).toBe(2 * N + MIXED.length);
  });

  it("getLocationClosures: every closure, by first day", async () => {
    const closures = await getLocationClosures(shop.id, shop.locationId);
    expect(closures.map((c) => c.id)).toEqual(
      column(`select id::text from platform.location_closures
              where location_id = '${shop.locationId}' order by start_date, id`),
    );
    expect(closures).toHaveLength(N);
  });
});
