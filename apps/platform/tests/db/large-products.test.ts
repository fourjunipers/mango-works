/**
 * Reads that grow with products and with the platform-wide catalog, past the
 * API's 1,000 rows (issue 229, part 2). The API answers at most 1,000 rows
 * (`max_rows`, on both stacks) and says nothing about the rest: each of
 * these used to stop there. They now read page by page (@mango/db/paged), or
 * look up the one row they need.
 *
 * One shop of its own, built by SQL (no dates, so no days to keep apart):
 *
 * - 1,005 vehicles, each with one model-year band;
 * - 1,005 services;
 * - 1,005 active tax profiles and 1,005 shared price lists;
 * - in the platform-wide catalog, 1,005 approved presets and 1,005 requests
 *   from this shop, all named with this file's tag and removed at the end.
 *
 * The admin queue is read by a platform admin made for this file. The last
 * block pins what max_rows does to an embedded list.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  getCatalog,
  getGeneralProducts,
  getImportTargets,
  getProductOrder,
  getYearBands,
} from "@/lib/fleet-data";
import { getCatalogRequests } from "@/lib/admin-catalog-data";
import { productNames } from "@/lib/extras-names";
import { activeTaxProfileIds, sharedListKinds } from "@/lib/pricing-lookups";
import {
  createTenant,
  createUser,
  deleteTenant,
  deleteUser,
  sql,
  sqlValue,
  type TestTenant,
  type TestUser,
} from "./helpers";

vi.setConfig({ testTimeout: 60_000 });

// The reads run as the signed-in user (createClient()): here the shop's
// owner.
const state = vi.hoisted(() => ({ client: null as unknown }));
vi.mock("@mango/db/platform-server", () => ({
  createClient: async () => state.client,
}));

const N = 1005;
const tag = randomUUID().slice(0, 8);
const make = `ZZ Large ${tag}`;
let shop: TestTenant;
let admin: TestUser;

function run(statements: string) {
  const { failed } = sql(statements);
  if (failed) throw new Error(`psql failed: ${failed.trim()}`);
}

/** Ids from one SQL statement's rows. */
function ids(query: string): string[] {
  return sqlValue(`select string_agg(id::text, ',' order by id) from (${query}) q;`)
    .split(/[\s,]+/)
    .filter((s) => /^[0-9a-f-]{36}$/.test(s));
}

beforeAll(async () => {
  [shop, admin] = await Promise.all([
    createTenant("large-products", {
      country: "TH",
      currency: "THB",
      locale: "th-TH",
      timezone: "Asia/Bangkok",
    }),
    createUser("large-products-admin"),
  ]);
  state.client = shop.members.owner.db;
  run(`insert into platform.platform_admins (user_id) values ('${admin.id}');`);
  // Rows only: the tables' own triggers (audit, counts) aren't what is read.
  run(`
    begin;
    set local session_replication_role = replica;
    insert into platform.products (tenant_id, name, vehicle_type, type)
      select '${shop.id}', 'Large scooter ' || lpad(g::text, 4, '0'), 'motorbike', 'vehicle'
      from generate_series(1, ${N}) g;
    insert into platform.products (tenant_id, name, type, tracking)
      select '${shop.id}', 'Large service ' || lpad(g::text, 4, '0'), 'service', 'none'
      from generate_series(1, ${N}) g;
    insert into platform.product_year_bands (tenant_id, product_id, year_from, year_to)
      select '${shop.id}', id, 2020, 2022
      from platform.products where tenant_id = '${shop.id}' and type = 'vehicle';
    insert into platform.tax_profiles (tenant_id, name, rate_bp)
      select '${shop.id}', 'Large tax ' || g, 700 from generate_series(1, ${N}) g;
    insert into platform.price_templates (tenant_id, name, currency, kind)
      select '${shop.id}', 'Large list ' || g, 'THB',
        case when g % 2 = 0 then 'amounts' else 'multipliers' end
      from generate_series(1, ${N}) g;
    commit;
  `);
  run(`
    insert into public.bike_catalog (make, model, type, transmission, cc, status)
      select '${make}', 'Preset ' || lpad(g::text, 4, '0'), 'city_scooter', 'automatic', 125, 'approved'
      from generate_series(1, ${N}) g;
    insert into public.bike_catalog (make, model, type, transmission, cc, status, requested_by_tenant_id)
      select '${make}', 'Request ' || lpad(g::text, 4, '0'), 'city_scooter', 'automatic', 125, 'requested', '${shop.id}'
      from generate_series(1, ${N}) g;
  `);
}, 180_000);

afterAll(async () => {
  sql(`delete from public.bike_catalog where make = '${make}';
       delete from platform.platform_admins where user_id = '${admin?.id}';`);
  await deleteUser(admin);
  await deleteTenant(shop);
}, 180_000);

describe("reads past 1,000 products (issue 229)", () => {
  it("getProductOrder: every product, in id order", async () => {
    const order = await getProductOrder(shop.id);
    expect(order).toHaveLength(2 * N);
    const got = order.map((p) => p.id);
    expect(got).toEqual([...got].sort());
  });

  it("getGeneralProducts: every service", async () => {
    const general = await getGeneralProducts(shop.id);
    expect(general).toHaveLength(N);
    expect(general.at(-1)!.name).toBe(`Large service ${String(N).padStart(4, "0")}`);
  });

  it("getYearBands: every vehicle's band", async () => {
    expect(await getYearBands(shop.id)).toHaveLength(N);
  });

  it("getImportTargets: every vehicle model an import matches names against", async () => {
    const targets = await getImportTargets(shop.id);
    expect(targets.products).toHaveLength(N);
    expect(targets.products.map((p) => p.name)).toContain(
      `Large scooter ${String(N).padStart(4, "0")}`,
    );
  });

  it("productNames: a name for each of 2,010 products", async () => {
    const all = ids(`select id from platform.products where tenant_id = '${shop.id}'`);
    expect(all).toHaveLength(2 * N);
    const names = await productNames(shop.members.owner.db, shop.id, all);
    expect(names.size).toBe(2 * N);
  });
});

describe("one row looked up by its id, past 1,000 (issue 229)", () => {
  it("activeTaxProfileIds: a default the plain read leaves out is accepted", async () => {
    const owner = shop.members.owner.db;
    const plain = await owner
      .from("tax_profiles")
      .select("id")
      .eq("tenant_id", shop.id)
      .is("archived_at", null);
    if (plain.error) throw plain.error;
    expect(plain.data).toHaveLength(1000);
    const read = new Set(plain.data.map((p) => p.id));
    const cut = ids(`select id from platform.tax_profiles where tenant_id = '${shop.id}'`).find(
      (id) => !read.has(id),
    )!;
    expect(cut).toBeDefined();
    expect(await activeTaxProfileIds(owner, shop.id, cut)).toEqual([cut]);
  });

  it("activeTaxProfileIds: an archived, another shop's or a malformed id is none", async () => {
    const owner = shop.members.owner.db;
    const archived = sqlValue(
      `insert into platform.tax_profiles (tenant_id, name, rate_bp, archived_at)
       values ('${shop.id}', 'Large archived ${tag}', 700, now()) returning id;`,
    )
      .split(/\s+/)
      .find((s) => /^[0-9a-f-]{36}$/.test(s))!;
    expect(await activeTaxProfileIds(owner, shop.id, archived)).toEqual([]);
    expect(await activeTaxProfileIds(owner, shop.id, randomUUID())).toEqual([]);
    expect(await activeTaxProfileIds(owner, shop.id, "not-an-id")).toEqual([]);
    expect(await activeTaxProfileIds(owner, shop.id, "")).toEqual([]);
  });

  it("sharedListKinds: a list the plain read leaves out is found, with its kind", async () => {
    const owner = shop.members.owner.db;
    const plain = await owner
      .from("price_templates")
      .select("id")
      .eq("tenant_id", shop.id)
      .is("product_id", null);
    if (plain.error) throw plain.error;
    expect(plain.data).toHaveLength(1000);
    const read = new Set(plain.data.map((p) => p.id));
    const cut = ids(
      `select id from platform.price_templates where tenant_id = '${shop.id}' and product_id is null`,
    ).find((id) => !read.has(id))!;
    expect(cut).toBeDefined();
    const kind = sqlValue(`select kind from platform.price_templates where id = '${cut}';`)
      .split(/\s+/)
      .find((s) => s === "amounts" || s === "multipliers");
    expect(await sharedListKinds(owner, shop.id, cut)).toEqual(new Map([[cut, kind]]));
    expect((await sharedListKinds(owner, shop.id, "not-an-id")).size).toBe(0);
  });
});

describe("the platform-wide catalog past 1,000 (issue 229)", () => {
  it("getCatalog: every approved preset", async () => {
    const catalog = await getCatalog();
    expect(catalog.filter((c) => c.make === make)).toHaveLength(N);
  });

  it("getCatalogRequests: every waiting request, oldest first then by id, none twice", async () => {
    const requests = await getCatalogRequests(admin.db);
    const ours = requests.filter((r) => r.make === make);
    expect(ours).toHaveLength(N);
    expect(new Set(requests.map((r) => r.id)).size).toBe(requests.length);
    // created_at as the API writes it (one offset, microseconds with their
    // trailing zeros left off) sorts as text in time order.
    const out = requests.findIndex(
      (r, i) =>
        i > 0 &&
        !(
          requests[i - 1].created_at < r.created_at ||
          (requests[i - 1].created_at === r.created_at && requests[i - 1].id < r.id)
        ),
    );
    expect(out).toBe(-1);
  });
});

describe("max_rows and embedded rows (issue 229)", () => {
  // Asked by Mark on 15 Dec 2026: does max_rows cut only the top-level rows,
  // or embedded lists too? On the new stack (PostgREST 16.7) an embedded
  // list is cut at 1,000 as well, with no error. A read whose embedded list
  // can pass 1,000 must page that list on its own.
  it("an embedded list is cut at 1,000 as well, with no error (pin)", async () => {
    const { data, error } = await shop.members.owner.db
      .from("tenants")
      .select("id, products (id)")
      .eq("id", shop.id);
    if (error) throw error;
    expect(data).toHaveLength(1);
    expect(data[0].products).toHaveLength(1000);
  });
});
