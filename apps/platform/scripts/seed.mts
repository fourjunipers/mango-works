/**
 * Demo data for the platform: two shops in different countries, one user per
 * role, one user who works in both shops, a platform admin, and (Phase 1a)
 * BSR's location details plus 26 demo bikes read from scripts/demo/bsr-fleet.csv
 * through the same CSV reader and checks the import screen uses, BSR tax and
 * insurance records in every state, a third shop with 150 bikes in 5
 * models for trying the fleet list at size, (Phase 2 stage 11) BSR's
 * demo bookings: prices, extras, two coupons, bookings, a shortage and a
 * hold, and (Phase 3 stage 12) BSR's demo orders in every status on its
 * six Honda Wave 125i (seedBsrOrderStatuses()), all made through the
 * database's functions as signed-in members.
 *
 *   npm run seed -w @mango/platform            local Supabase
 *   npm run seed:staging -w @mango/platform    mango-works-staging
 *   npm run seed:new-stack -w @mango/platform  the local new stack (Neon step 4.6:
 *                                              tests/new-stack/seed.mts, with real
 *                                              Better Auth users)
 *
 * Safe to run again: it updates what's there and skips bikes already imported.
 * The plates and frame numbers are clearly fake (DEMO-…); the real fleet
 * arrives later through CSV import. Every demo user gets the password in
 * DEMO_PASSWORD (apps/platform/.env.local, never committed), but the platform
 * admin the one in DEMO_ADMIN_PASSWORD; without that there is no admin
 * (demo/admin.ts). Never runs against any other project.
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { scriptClient, scriptPlatformClient } from "@mango/db/script";
import { parseCsv } from "../lib/csv.ts";
import { planImport } from "../lib/fleet-import.ts";
import {
  addCalendarDays,
  dateInZone,
  fromLocalInput,
} from "../lib/shop-time.ts";
import { atMostOne, exactlyOne } from "@mango/db/rows";
import { checkSeedTarget } from "../lib/seed-target.ts";
import { bookAsStaff, type StaffDb } from "../lib/staff-booking.ts";
import { changeContext, repriceBooking } from "../lib/order-changes.ts";
import type { Db as OrderDb } from "../lib/order-calls.ts";
import { ADMIN_EMAIL, adminPassword, seedPlatformAdmin } from "./demo/admin.ts";

const staging = process.argv.includes("--staging");
/**
 * `--dry-run`: the checks, the clients and the first reads (the shops and the
 * demo users there are), then nothing written and no one signed in.
 */
const dryRun = process.argv.includes("--dry-run");

const url = staging
  ? process.env.STAGING_SUPABASE_URL
  : process.env.NEXT_PUBLIC_SUPABASE_URL;
const key = staging
  ? process.env.STAGING_SUPABASE_SECRET_KEY
  : process.env.SUPABASE_SERVICE_ROLE_KEY;
const password = process.env.DEMO_PASSWORD;
/**
 * The publishable (anon) key: a demo member signs in with it and then acts
 * as themself, as the app does. The secret key above is only for what only
 * the service role may do (users, memberships, the fleet import).
 */
const publishableKey = staging
  ? process.env.STAGING_ANON_KEY
  : process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;

function fail(message: string): never {
  console.error(`seed: ${message}`);
  process.exit(1);
}

if (!url || !key)
  fail(
    staging
      ? "set STAGING_SUPABASE_URL and STAGING_SUPABASE_SECRET_KEY in apps/platform/.env.local"
      : "set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in apps/platform/.env.local",
  );
if (!publishableKey)
  fail(
    staging
      ? "set STAGING_ANON_KEY in apps/platform/.env.local"
      : "set NEXT_PUBLIC_SUPABASE_ANON_KEY in apps/platform/.env.local",
  );
if (!password || password.length < 8)
  fail("set DEMO_PASSWORD (8+ characters) in apps/platform/.env.local");

const admin = adminPassword(process.env.DEMO_ADMIN_PASSWORD, password);
/** The platform admin's own password; null: the demo gets no admin. */
const adminOwn = "problem" in admin ? fail(admin.problem) : admin.password;

const target = checkSeedTarget(url, staging);
if (!target.ok) fail(target.message);

/** Platform tables. */
const db = scriptPlatformClient(url, key);
/** The shared catalog and marketplace profiles. */
const pub = scriptClient(url, key);

type Role = "owner" | "manager" | "staff" | "mechanic" | "driver";

const tenants = [
  {
    slug: "bsr",
    name: "BSR Bike Shop",
    country: "TH",
    currency: "THB",
    timezone: "Asia/Bangkok",
    locale: "th-TH",
  },
  {
    slug: "saigon-scooters",
    name: "Saigon Scooters",
    country: "VN",
    currency: "VND",
    timezone: "Asia/Ho_Chi_Minh",
    locale: "vi-VN",
  },
  // 150 bikes in 5 models, for trying the fleet list at size.
  {
    slug: "big-fleet",
    name: "Big Fleet Demo",
    country: "US",
    currency: "USD",
    timezone: "America/New_York",
    locale: "en-US",
  },
];

const users: { email: string; name: string; roles: Record<string, Role> }[] = [
  {
    email: "owner@bsr.demo.test",
    name: "Somchai (owner)",
    roles: { bsr: "owner" },
  },
  {
    email: "manager@bsr.demo.test",
    name: "Nok (manager)",
    roles: { bsr: "manager" },
  },
  {
    email: "staff@bsr.demo.test",
    name: "Ploy (staff)",
    roles: { bsr: "staff" },
  },
  {
    email: "mechanic@bsr.demo.test",
    name: "Lek (mechanic)",
    roles: { bsr: "mechanic" },
  },
  {
    email: "driver@bsr.demo.test",
    name: "Ton (driver)",
    roles: { bsr: "driver" },
  },
  {
    email: "owner@saigon.demo.test",
    name: "Linh (owner)",
    roles: { "saigon-scooters": "owner" },
  },
  {
    email: "staff@saigon.demo.test",
    name: "Minh (staff)",
    roles: { "saigon-scooters": "staff" },
  },
  {
    email: "both@demo.test",
    name: "Alex (works in both)",
    roles: { bsr: "manager", "saigon-scooters": "staff" },
  },
  {
    email: "owner@big.demo.test",
    name: "Dana (owner)",
    roles: { "big-fleet": "owner" },
  },
];

/** Catalog entries the demo fleet uses, added only where the project lacks them. */
const catalog: {
  slug: string;
  make: string;
  model: string;
  year_from: number | null;
  year_to: number | null;
  cc: number;
  type: "city_scooter" | "touring" | "adventure";
  transmission: "automatic" | "manual";
}[] = [
  [
    "honda-pcx-160-2026",
    "Honda",
    "PCX 160",
    2026,
    2026,
    160,
    "city_scooter",
    "automatic",
  ],
  [
    "honda-adv-160-2026",
    "Honda",
    "ADV 160",
    2026,
    2026,
    160,
    "city_scooter",
    "automatic",
  ],
  [
    "honda-click-160-2023-2025",
    "Honda",
    "Click 160",
    2023,
    2025,
    160,
    "city_scooter",
    "automatic",
  ],
  [
    "yamaha-nmax-2026",
    "Yamaha",
    "NMAX",
    2026,
    2026,
    155,
    "city_scooter",
    "automatic",
  ],
  [
    "yamaha-aerox-155-2024-2026",
    "Yamaha",
    "Aerox 155",
    2024,
    2026,
    155,
    "city_scooter",
    "automatic",
  ],
  [
    "honda-scoopy-2025-2026",
    "Honda",
    "Scoopy",
    2025,
    2026,
    110,
    "city_scooter",
    "automatic",
  ],
  [
    "yamaha-fazzio-2025-2026",
    "Yamaha",
    "Fazzio",
    2025,
    2026,
    125,
    "city_scooter",
    "automatic",
  ],
  [
    "honda-giorno-2025-2026",
    "Honda",
    "Giorno",
    2025,
    2026,
    125,
    "city_scooter",
    "automatic",
  ],
  [
    "honda-nx500-2025",
    "Honda",
    "NX500",
    2025,
    2025,
    471,
    "adventure",
    "manual",
  ],
  [
    "honda-cb500x-2022-2023",
    "Honda",
    "CB500X",
    2022,
    2023,
    471,
    "adventure",
    "manual",
  ],
  [
    "honda-forza-350",
    "Honda",
    "Forza 350",
    null,
    null,
    330,
    "touring",
    "automatic",
  ],
].map(([slug, make, model, year_from, year_to, cc, type, transmission]) => ({
  slug,
  make,
  model,
  year_from,
  year_to,
  cc,
  type,
  transmission,
})) as never;

/**
 * What the seed asks of the sign-in server (Neon step 4.6). By default
 * Supabase's GoTrue, exactly as before: the service role's admin calls make
 * and update the demo users, and a demo member signs in with DEMO_PASSWORD
 * through the publishable key. On the local new stack the driver
 * (tests/new-stack/seed.mts, test code: it signs the stack's tokens) passes
 * Better Auth's instead, through main().
 */
export type SeedSignIn = {
  /** Every user the sign-in server knows, by email. */
  existingUsers(): Promise<Map<string, string>>;
  /** Makes the demo user, or sets their password and name again; their id. */
  putUser(
    user: { email: string; name: string; password: string },
    existingId: string | undefined,
  ): Promise<string>;
  /** A demo member signed in with DEMO_PASSWORD, on the platform schema. */
  signedInAs(email: string): Promise<SeedClient>;
};

/** A demo member's client, as signedInAs() makes it on Supabase. */
export type SeedClient = Awaited<ReturnType<typeof supabaseSignedInAs>>;

const supabaseSignIn: SeedSignIn = {
  existingUsers,
  async putUser(user, existingId) {
    let id = existingId;
    const attributes = {
      password: user.password,
      email_confirm: true,
      user_metadata: { name: user.name },
    };
    if (id) {
      const { error } = await db.auth.admin.updateUserById(id, attributes);
      if (error) throw error;
    } else {
      const { data, error } = await db.auth.admin.createUser({
        email: user.email,
        ...attributes,
      });
      if (error) throw error;
      id = data.user.id;
    }
    return id;
  },
  signedInAs: supabaseSignedInAs,
};

/** The sign-in server this run uses: main() sets it. */
let signIn: SeedSignIn = supabaseSignIn;

async function existingUsers(): Promise<Map<string, string>> {
  const byEmail = new Map<string, string>();
  for (let page = 1; ; page++) {
    const { data, error } = await db.auth.admin.listUsers({
      page,
      perPage: 1000,
    });
    if (error) throw error;
    for (const u of data.users) if (u.email) byEmail.set(u.email, u.id);
    if (data.users.length < 1000) return byEmail;
  }
}

/** Creates the shop with its default location, or updates its settings. */
async function upsertTenant(tenant: (typeof tenants)[number]): Promise<string> {
  const { data: found, error } = await atMostOne(
    db.from("tenants").select("id").eq("slug", tenant.slug),
  );
  if (error) throw error;
  if (found) {
    const { error: updateError } = await db
      .from("tenants")
      .update({
        name: tenant.name,
        country: tenant.country,
        locale: tenant.locale,
        // Back to the demo's starting point: the browser tests read distances
        // in km, and someone trying the settings may have left it on miles.
        distance_unit: "km",
      })
      .eq("id", found.id);
    if (updateError) throw updateError;
    return found.id;
  }
  const { data: id, error: createError } = await db.rpc("create_tenant", {
    p_name: tenant.name,
    p_slug: tenant.slug,
    p_country: tenant.country,
    p_currency: tenant.currency,
    p_locale: tenant.locale,
    p_timezone: tenant.timezone,
  });
  if (createError) throw createError;
  return id;
}

/** BSR's shop details (docs/marketplace/BSR_SEED.md), hours and one yearly closure. */
async function seedBsrLocation(tenantId: string): Promise<string> {
  const { data: location, error } = await exactlyOne(
    db
      .from("locations")
      .update({
        name: "BSR Bike Shop",
        address:
          "79/37 Soi Phumichit, Rama 4, Phra Khanong, Khlong Toei, Bangkok 10110",
        phone: "+66850550247",
        whatsapp: "+66850550247",
        line_id: "bsrbikeshop",
        email: "info@bsrbikeshop.com",
      })
      .eq("tenant_id", tenantId)
      .eq("is_default", true)
      .select("id"),
  );
  if (error) throw error;

  // Mon–Fri 10:00–18:00, Sat–Sun 11:00–16:00. 0 = Sunday.
  const hours = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
    tenant_id: tenantId,
    location_id: location.id,
    weekday,
    open: weekday === 0 || weekday === 6 ? "11:00" : "10:00",
    close: weekday === 0 || weekday === 6 ? "16:00" : "18:00",
  }));
  const { error: hoursError } = await db
    .from("location_hours")
    .upsert(hours, { onConflict: "location_id,weekday" });
  if (hoursError) throw hoursError;

  const { count } = await db
    .from("location_closures")
    .select("*", { count: "exact", head: true })
    .eq("location_id", location.id);
  if (!count) {
    const { error: closureError } = await db.from("location_closures").insert({
      tenant_id: tenantId,
      location_id: location.id,
      start_date: "2027-04-13",
      end_date: "2027-04-15",
      note: "Songkran",
      repeats_yearly: true,
    });
    if (closureError) throw closureError;
  }
  return location.id;
}

type CatalogRow = {
  id: string;
  slug: string;
  make: string;
  model: string;
  year_from: number | null;
  year_to: number | null;
};

/** Makes sure the catalog entries exist, and returns every approved entry. */
async function seedCatalog(): Promise<CatalogRow[]> {
  const { data: existing, error } = await pub
    .from("bike_catalog")
    .select("slug")
    .in(
      "slug",
      catalog.map((c) => c.slug),
    );
  if (error) throw error;
  const have = new Set(existing.map((c) => c.slug));
  const missing = catalog.filter((c) => !have.has(c.slug));
  if (missing.length > 0) {
    const { error: insertError } = await pub.from("bike_catalog").insert(
      missing.map((c) => ({
        ...c,
        status: "approved",
        reviewed_at: new Date().toISOString(),
      })),
    );
    if (insertError) throw insertError;
  }
  console.log(
    `  catalog  ${catalog.length} entries (${missing.length} added, ${have.size} already there)`,
  );
  const { data: approved, error: listError } = await pub
    .from("bike_catalog")
    .select("id, slug, make, model, year_from, year_to")
    .eq("status", "approved");
  if (listError) throw listError;
  return approved;
}

/** The 20 demo bikes, through the real CSV reader and import checks. */
async function seedBsrFleet(
  tenantId: string,
  locationId: string,
  approved: CatalogRow[],
) {
  const [{ data: products }, { data: units }] = await Promise.all([
    db
      .from("products")
      .select("id, name")
      .eq("tenant_id", tenantId)
      .eq("type", "vehicle"),
    db.from("units").select("plate, frame_number").eq("tenant_id", tenantId),
  ]);
  const table = parseCsv(
    readFileSync(new URL("./demo/bsr-fleet.csv", import.meta.url), "utf8"),
  );
  // Running again: leave out the bikes already there (matched by frame number).
  const frames = new Set((units ?? []).map((u) => u.frame_number));
  table.rows = table.rows.filter((r) => !frames.has(r.values.frame_number));
  if (table.rows.length === 0) {
    console.log(`  fleet  ${frames.size} demo bikes already imported`);
    return;
  }

  const plan = planImport(table, {
    currency: "THB",
    distanceUnit: "km",
    locations: [{ id: locationId, name: "BSR Bike Shop", isDefault: true }],
    products: products ?? [],
    plates: (units ?? []).flatMap((u) => (u.plate ? [u.plate] : [])),
    newId: randomUUID,
  });
  if (plan.errors.length > 0) {
    console.error(plan.errors);
    fail("scripts/demo/bsr-fleet.csv has errors");
  }

  // import_fleet runs as a signed-in owner or manager; the seed has no session,
  // so it saves the same plan with the service role.
  if (plan.products.length > 0) {
    const { error } = await db.from("products").insert(
      plan.products.map((product) => {
        // The demo shop's products are all on the Moto Mangos list: each is
        // put on the entry its name starts with (the one whose years cover
        // its first vehicle), as a shop would by picking it on the product's
        // Moto Mangos panel. The database then fills in the list's details.
        const year = plan.units.find(
          (u) => u.product_id === product.id,
        )?.model_year;
        const entries = approved.filter((c) =>
          product.name
            .toLowerCase()
            .startsWith(`${c.make} ${c.model}`.toLowerCase()),
        );
        const entry =
          entries.find(
            (c) =>
              year != null &&
              c.year_from !== null &&
              year >= c.year_from &&
              year <= (c.year_to ?? c.year_from),
          ) ?? entries[0];
        return {
          ...product,
          tenant_id: tenantId,
          catalog_id: entry?.id ?? null,
        };
      }) as never,
    );
    if (error) throw error;
  }
  for (const unit of plan.units) {
    const { purchase_date, purchase_price, purchased_from, ...row } = unit;
    const { data, error } = await exactlyOne(
      db
        .from("units")
        .insert({ ...row, tenant_id: tenantId })
        .select("id"),
    );
    if (error) throw error;
    const { error: moneyError } = await db.from("unit_financials").insert({
      tenant_id: tenantId,
      unit_id: data.id,
      currency: "THB",
      purchase_date,
      purchase_price,
      purchased_from,
    });
    if (moneyError) throw moneyError;
  }
  console.log(
    `  fleet  ${plan.units.length} demo bikes in ${plan.products.length} new products (fake DEMO- plates)`,
  );
}

/** A date `days` from today, as YYYY-MM-DD. */
const dayFromNow = (days: number) =>
  new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);

/**
 * Tax and insurance records that show every state on the day the seed runs:
 * insurance expiring in 30 days (the spec's acceptance check), one in 5 days,
 * road tax that expired 3 days ago, and some comfortably in the future.
 * Added once: skipped when the shop already has any.
 */
async function seedBsrRenewals(tenantId: string) {
  const { count } = await db
    .from("unit_renewals")
    .select("*", { count: "exact", head: true })
    .eq("tenant_id", tenantId);
  if (count) {
    console.log(`  renewals  ${count} already there`);
    return;
  }
  const { data: units, error } = await db
    .from("units")
    .select("id, plate")
    .eq("tenant_id", tenantId)
    .in("plate", ["DEMO-001", "DEMO-002", "DEMO-003", "DEMO-004"]);
  if (error) throw error;
  const id = (plate: string) => units.find((u) => u.plate === plate)?.id;
  const records: [string, string, number, number][] = [
    // plate, kind, expires in days, cost in baht
    ["DEMO-001", "compulsory_insurance", 30, 645],
    ["DEMO-001", "road_tax", 200, 100],
    ["DEMO-002", "road_tax", -3, 100],
    ["DEMO-002", "compulsory_insurance", 120, 645],
    ["DEMO-003", "compulsory_insurance", 5, 645],
    ["DEMO-003", "road_tax", 300, 100],
    ["DEMO-004", "compulsory_insurance", 250, 645],
    ["DEMO-004", "road_tax", 250, 100],
  ];
  // A renewal is always somebody's record: the database sets recorded_by
  // from the signed-in caller and refuses a caller with no user, the service
  // role included (20261119000100). So the demo records are written as the
  // shop's demo owner, through record_renewal(), which saves a renewal and
  // its cost together.
  const owner = await signIn.signedInAs("owner@bsr.demo.test");
  let added = 0;
  for (const [plate, kind, days, cost] of records) {
    const unitId = id(plate);
    if (!unitId) continue;
    const { error: renewalError } = await owner.rpc("record_renewal", {
      p_tenant_id: tenantId,
      p_renewal: {
        unit_id: unitId,
        kind,
        provider: "Demo provider (not a real policy)",
        reference_no: `DEMO-${plate.slice(-3)}-${kind === "road_tax" ? "T" : "I"}`,
        starts_at: dayFromNow(days - 365),
        expires_at: dayFromNow(days),
        cost: String(cost * 100),
      },
    });
    if (renewalError) throw renewalError;
    added++;
  }
  await owner.auth.signOut();
  console.log(`  renewals  ${added} demo tax and insurance records`);
}

/**
 * Phase 2 stage 11: BSR's demo bookings, so New order's price check and a
 * unit's page show real figures. Everything goes through the database's
 * own functions as a signed-in member of the shop, never a direct write as
 * the service role (create_order() and save_coupon() refuse that, and they are
 * what the screens use):
 *
 *   the owner   create_general_product (a helmet, a delivery), the prices
 *               (save_product_pricing), the extras offered with a scooter
 *               (save_product_extras), "Accept coupons" on
 *               (save_pricing_settings), two coupons (save_coupon), and the
 *               booking rules: overbooking on, a 60-minute hold
 *               (save_booking_rules);
 *   staff       bookings at the counter (create_order(), walk-in): a scooter and
 *               two helmets, every bike of the smallest model and one more
 *               (a shortage, since overbooking is on), and a hold.
 *
 * Safe to run again: the products, prices, extras and coupons are made only
 * when missing; the bookings only when BSR has none; the hold whenever no
 * hold is live, since a hold runs out within the hour (re-run the seed just
 * before trying holds).
 */
/** A demo member signed in through the publishable key, on the platform schema. */
async function supabaseSignedInAs(email: string) {
  const client = scriptPlatformClient(url!, publishableKey!);
  const { error } = await client.auth.signInWithPassword({
    email,
    password: password!,
  });
  if (error) throw error;
  return client;
}

async function seedBsrBookings(tenantId: string, locationId: string) {
  const owner = await signIn.signedInAs("owner@bsr.demo.test");
  const staff = await signIn.signedInAs("staff@bsr.demo.test");
  const must = <T,>(
    answer: { data: T; error: { message: string } | null },
    what: string,
  ): T => {
    if (answer.error) fail(`${what}: ${answer.error.message}`);
    return answer.data;
  };

  // The two scooters: the model with the most bikes, and the one with the fewest.
  // Vehicles only: rental gear keeps its stock as unit rows too.
  const vehicles = must(
    await owner
      .from("products")
      .select("id, name")
      .eq("tenant_id", tenantId)
      .eq("type", "vehicle")
      .is("retired_at", null),
    "vehicles",
  )!;
  const nameOf = new Map(
    vehicles.map((v) => [v.id as string, v.name as string]),
  );
  // The Wave is the order-status demo's own (seedBsrOrderStatuses()):
  // never one of these two, whatever its count.
  const vehicleIds = new Set(
    [...nameOf.keys()].filter((id) => nameOf.get(id) !== STATUS_MODEL),
  );
  const units = must(
    await owner
      .from("units")
      .select("product_id")
      .eq("tenant_id", tenantId)
      .eq("location_id", locationId)
      .eq("status", "active"),
    "units",
  )!;
  const perModel = new Map<string, number>();
  for (const u of units)
    if (vehicleIds.has(u.product_id))
      perModel.set(u.product_id, (perModel.get(u.product_id) ?? 0) + 1);
  const models = [...perModel.entries()].sort(
    // Ties by name, so a fresh database always picks the same two.
    (a, b) =>
      b[1] - a[1] ||
      (nameOf.get(a[0]) ?? "").localeCompare(nameOf.get(b[0]) ?? ""),
  );
  if (models.length < 2)
    fail("BSR needs two models with bikes; seed the fleet first");
  const [busy, busyCount] = models[0];
  const [small, smallCount] = models[models.length - 1];

  // A helmet (rental gear, 10 of them) and a delivery (a service).
  const general = async (
    type: "gear" | "service",
    name: string,
    quantity: number,
  ): Promise<string> => {
    const found = must(
      await atMostOne(
        owner
          .from("products")
          .select("id")
          .eq("tenant_id", tenantId)
          .eq("name", name)
          .is("retired_at", null),
      ),
      `find ${name}`,
    );
    if (found) return found.id as string;
    return must(
      await owner.rpc("create_general_product", {
        p_tenant_id: tenantId,
        p_type: type,
        p_name: name,
        p_track_units: false,
        p_quantities:
          type === "gear" ? [{ location_id: locationId, quantity }] : [],
      }),
      `create ${name}`,
    ) as string;
  };
  const helmet = await general("gear", "Demo helmet", 10);
  const delivery = await general("service", "Demo hotel delivery", 0);

  // Prices, where a product has none: by the day, in minor units of the
  // shop's currency.
  const priced = must(
    await owner
      .from("product_pricing")
      .select("product_id, pricing_method")
      .eq("tenant_id", tenantId)
      .in("product_id", [busy, small, helmet, delivery]),
    "prices",
  )!;
  const hasPrice = (id: string) =>
    priced.some((p) => p.product_id === id && p.pricing_method !== null);
  const day = (amount: string) => ({
    pricing_method: "per_period",
    price_amount: amount,
    price_period: "day",
  });
  const prices: [string, Record<string, unknown>][] = [
    [busy, day("35000")],
    [small, day("25000")],
    [helmet, day("5000")],
    [delivery, { pricing_method: "fixed", price_amount: "20000" }],
  ];
  let newPrices = 0;
  for (const [id, settings] of prices) {
    if (hasPrice(id)) continue;
    must(
      await owner.rpc("save_product_pricing", {
        p_product_id: id,
        p_settings: settings,
      }),
      "save_product_pricing",
    );
    newPrices++;
  }

  // The extras offered with the busiest scooter: one helmet included, two
  // at most per scooter; the delivery.
  const extras = must(
    await owner
      .from("product_extras")
      .select("extra_product_id")
      .eq("tenant_id", tenantId)
      .eq("product_id", busy),
    "extras",
  )!;
  if (extras.length === 0)
    must(
      await owner.rpc("save_product_extras", {
        p_tenant_id: tenantId,
        p_product_id: busy,
        p_extras: [
          { extra_product_id: helmet, included_quantity: 1, max_quantity: 2 },
          { extra_product_id: delivery, included_quantity: 0, max_quantity: 1 },
        ],
      }),
      "save_product_extras",
    );

  // Coupons accepted, and two coupons: one for the counter and the booking
  // page, one for Moto Mangos alone.
  must(
    await owner.rpc("save_pricing_settings", {
      p_tenant_id: tenantId,
      p_settings: { coupons_enabled: true },
    }),
    "save_pricing_settings",
  );
  const coupons = must(
    await owner
      .from("coupons")
      .select("code")
      .eq("tenant_id", tenantId)
      .in("code", ["WELCOME10", "MOTO200"]),
    "coupons",
  )!;
  const couponCodes = new Set(coupons.map((c) => c.code as string));
  const newCoupons = [
    {
      code: "WELCOME10",
      name: "Demo: 10% at the counter and on the booking page",
      kind: "percent",
      percent_bp: 1000,
      channels: ["staff", "booking_page"],
    },
    {
      code: "MOTO200",
      name: "Demo: 200 off on Moto Mangos only",
      kind: "fixed",
      amount: "20000",
      min_days: 2,
      channels: ["marketplace"],
    },
  ].filter((c) => !couponCodes.has(c.code));
  for (const coupon of newCoupons)
    must(
      await owner.rpc("save_coupon", {
        p_tenant_id: tenantId,
        p_coupon: coupon,
      }),
      "save_coupon",
    );

  // Overbooking on (so a shortage can be shown), and a 60-minute hold.
  must(
    await owner.rpc("save_booking_rules", {
      p_tenant_id: tenantId,
      p_rules: { shop: { allow_overbooking: true, hold_minutes: 60 } },
    }),
    "save_booking_rules",
  );

  // Bookings at the counter, made by staff, from a few days out, at 12:00
  // on the location's own clock (inside its hours every day of the week).
  const where = must(
    await exactlyOne(
      owner.from("locations").select("timezone").eq("id", locationId),
    ),
    "location",
  )!;
  const zone = where.timezone as string;
  const today = dateInZone(new Date(), zone);
  const dayFrom = (n: number) => {
    const d = addCalendarDays(today, n);
    const pad = (v: number) => String(v).padStart(2, "0");
    const at = fromLocalInput(
      `${d.year}-${pad(d.month)}-${pad(d.day)}T12:00`,
      zone,
    );
    if (!at) fail(`no 12:00 on day ${n} in ${zone}`);
    return at.toISOString();
  };
  const reserve = async (
    lines: { product_id: string; quantity: number; from: number; to: number }[],
    hold = false,
  ) => {
    // Every booking is an order (Phase 3). A vehicle line is one bike, so
    // N scooters are N lines; gear keeps its quantity.
    const answer = must(
      await staff.rpc("create_order", {
        p_tenant_id: tenantId,
        p_order: {
          channel: "walk_in",
          mode: "staff",
          action: hold ? "hold" : "reserve",
          lines: lines.flatMap((l) => {
            const line = {
              product_id: l.product_id,
              location_id: locationId,
              starts_at: dayFrom(l.from),
              ends_at: dayFrom(l.to),
            };
            return l.product_id === helmet
              ? [{ ...line, quantity: l.quantity }]
              : Array.from({ length: l.quantity }, () => ({
                  ...line,
                  quantity: 1,
                }));
          }),
        },
      }),
      "create_order",
    ) as { ok: boolean; reason?: string };
    if (!answer.ok) fail(`create_order: ${answer.reason}`);
  };
  const existing = must(
    await owner
      .from("reservations")
      .select("state, hold_expires_at")
      .eq("tenant_id", tenantId)
      .in("state", ["held", "reserved"]),
    "reservations",
  )!;
  let booked = 0;
  if (!existing.some((r) => r.state === "reserved")) {
    // Two scooters and two helmets, in three days for three days.
    await reserve([
      { product_id: busy, quantity: Math.min(2, busyCount), from: 3, to: 6 },
      { product_id: helmet, quantity: 2, from: 3, to: 6 },
    ]);
    // Every bike of the smallest model next week, then one more: a shortage.
    await reserve([
      { product_id: small, quantity: smallCount, from: 7, to: 9 },
    ]);
    await reserve([{ product_id: small, quantity: 1, from: 7, to: 9 }]);
    booked = 3;
  }
  const holdLive = existing.some(
    (r) =>
      r.state === "held" &&
      r.hold_expires_at !== null &&
      new Date(r.hold_expires_at as string).getTime() > Date.now(),
  );
  if (!holdLive)
    await reserve([{ product_id: busy, quantity: 1, from: 10, to: 12 }], true);

  await owner.auth.signOut();
  await staff.auth.signOut();
  console.log(
    `  bookings  ${booked ? `${booked} demo bookings (one short)` : "bookings already there"}, ${holdLive ? "a hold already live" : "a new 60-minute hold"}, ${newPrices} prices, ${newCoupons.length} coupons (WELCOME10, MOTO200)`,
  );
}

/**
 * A big demo shop for trying the fleet list at size: 150 bikes in 5 models,
 * model years 2014 to 2026 with three year bands per model, two locations and
 * a mix of statuses. Fake BIG- plates. Added once.
 */
async function seedBigFleet(tenantId: string, approved: CatalogRow[]) {
  const { count } = await db
    .from("units")
    .select("*", { count: "exact", head: true })
    .eq("tenant_id", tenantId);
  if ((count ?? 0) >= 150) {
    console.log(`  big fleet  ${count} bikes already there`);
    return;
  }
  if (count)
    fail("the big demo shop is half-seeded; delete its bikes and run again");

  const { data: main, error } = await exactlyOne(
    db
      .from("locations")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("is_default", true),
  );
  if (error) throw error;
  const { data: airport, error: airportError } = await exactlyOne(
    db
      .from("locations")
      .upsert(
        {
          tenant_id: tenantId,
          name: "Airport desk",
          timezone: "America/New_York",
        },
        { onConflict: "tenant_id,id" },
      )
      .select("id"),
  );
  if (airportError) throw airportError;

  const slugs = [
    "honda-pcx-160-2026",
    "honda-click-160-2023-2025",
    "honda-scoopy-2025-2026",
    "yamaha-nmax-2026",
    "yamaha-aerox-155-2024-2026",
  ];
  const colours = ["White", "Black", "Red", "Blue", "Grey"];
  const models: { id: string; name: string }[] = [];
  for (const slug of slugs) {
    const entry = approved.find((c) => c.slug === slug);
    if (!entry) fail(`catalog entry ${slug} is missing`);
    const { data, error: modelError } = await exactlyOne(
      db
        .from("products")
        .insert({
          tenant_id: tenantId,
          catalog_id: entry.id,
          make: entry.make,
          model: entry.model,
          vehicle_type: "motorbike",
          name: `${entry.make} ${entry.model}`,
        })
        .select("id, name"),
    );
    if (modelError) throw modelError;
    models.push(data);
    const { error: bandError } = await db.from("product_year_bands").insert(
      [
        [2014, 2019],
        [2020, 2023],
        [2024, 2026],
      ].map(([year_from, year_to]) => ({
        tenant_id: tenantId,
        product_id: data.id,
        year_from,
        year_to,
      })),
    );
    if (bandError) throw bandError;
  }

  const rows = Array.from({ length: 150 }, (_, i) => {
    const n = i + 1;
    return {
      tenant_id: tenantId,
      product_id: models[i % 5].id,
      location_id: n % 4 === 0 ? airport.id : main.id,
      plate: `BIG-${String(n).padStart(3, "0")}`,
      frame_number: `BIGFRAME${String(n).padStart(4, "0")}`,
      colour: colours[n % colours.length],
      // A few with no model year, to show the "unknown year" band.
      model_year: n % 17 === 0 ? null : 2014 + (n % 13),
      current_odometer_km: n * 311,
      status:
        n % 29 === 0 ? "retired" : n % 11 === 0 ? "maintenance" : "active",
    };
  });
  const { error: unitError } = await db.from("units").insert(rows);
  if (unitError) throw unitError;
  console.log("  big fleet  150 demo bikes in 5 models (fake BIG- plates)");
}

/** The model the order-status demo books, and no browser test (e2e/fleet-claims.ts). */
const STATUS_MODEL = "Honda Wave 125i";

/**
 * Phase 3 stage 12: BSR's demo orders in every status, on its six Honda
 * Wave 125i (DEMO-021 to DEMO-026), which nothing else books: the other
 * demo bookings pick two other models, and no browser test may use the
 * Wave (e2e/fleet-claims.ts). Through the app's own booking code
 * (bookAsStaff(), so every order is priced with its booking charge) and
 * the order functions, as BSR's staff and owner; never a direct write.
 *
 *   Order (stored · shown)        Customer          What
 *   booked · reserved             Anna Demo         days 4-6, coupon WELCOME10 (10% off)
 *   draft                         Ben Demo          days 14-16, holds nothing
 *   new · held                    Chai Demo         days 20-22, held for the shop's hold time
 *   booked · picked up            Dao Demo          from an hour ago for two days, out
 *   booked · picked up, overdue   Eve Demo          three days ago to yesterday, still out
 *   booked · returned             Fern Demo         picked up and brought back early today
 *   booked · reserved             Fern Demo         days 24-26: 10% returning-customer discount
 *   archived                      Gus Demo          returned, paid in cash, archived
 *   canceled                      Hana Demo         days 12-13, cancelled at the shop's request
 *   booked · mixed                Ivan Demo         one bike out now, one reserved for days 8-10
 *   booked, one rental canceled   Jon Demo          two bikes days 30-32, one taken off
 *
 * The returning-customer discount is switched on (10% after one completed
 * rental) so Fern's second order shows it; WELCOME10 is the counter's coupon
 * from seedBsrBookings(). Not seeded: `requested` (a Moto Mangos request,
 * Phase 3M) and an online hold cancelled as `expired` (online channels only).
 *
 * Safe to run again: the orders are made once (when no rental books the
 * Wave yet). A hold runs out within the hour; on a later run, when Chai's
 * order is no longer held, it is held again (hold_order(): a draft can be
 * held again), so the demo always has one live hold after a run.
 */
async function seedBsrOrderStatuses(tenantId: string, locationId: string) {
  const owner = await signIn.signedInAs("owner@bsr.demo.test");
  const staff = await signIn.signedInAs("staff@bsr.demo.test");
  const must = <T,>(
    answer: { data: T; error: { message: string } | null },
    what: string,
  ): T => {
    if (answer.error) fail(`${what}: ${answer.error.message}`);
    return answer.data;
  };
  const ok = <T extends Record<string, unknown>>(
    data: unknown,
    what: string,
  ): T => {
    const answer = data as { ok?: boolean; reason?: string } | null;
    if (!answer?.ok) fail(`${what}: ${JSON.stringify(answer)}`);
    return answer as T;
  };
  const call = async <T extends Record<string, unknown>>(
    client: typeof staff,
    fn: string,
    args: Record<string, unknown>,
  ): Promise<T> =>
    ok<T>(
      must(
        await client.rpc(
          fn as never,
          { p_tenant_id: tenantId, ...args } as never,
        ),
        fn,
      ),
      fn,
    );

  const wave = must(
    await atMostOne(
      owner
        .from("products")
        .select("id")
        .eq("tenant_id", tenantId)
        .eq("name", STATUS_MODEL)
        .is("retired_at", null),
    ),
    STATUS_MODEL,
  );
  if (!wave) fail(`${STATUS_MODEL} missing: seed the fleet first`);
  const productId = wave.id as string;

  // A price by the day where it has none, and the returning-customer
  // discount on: 10% once a customer has one completed rental.
  const priced = must(
    await owner
      .from("product_pricing")
      .select("pricing_method")
      .eq("tenant_id", tenantId)
      .eq("product_id", productId),
    "Wave price",
  )!;
  if (!priced.some((p) => p.pricing_method !== null))
    must(
      await owner.rpc("save_product_pricing", {
        p_product_id: productId,
        p_settings: {
          pricing_method: "per_period",
          price_amount: "20000",
          price_period: "day",
        },
      }),
      "save_product_pricing",
    );
  must(
    await owner.rpc("save_pricing_settings", {
      p_tenant_id: tenantId,
      p_settings: {
        returning_enabled: true,
        returning_percent_bp: 1000,
        returning_rentals_needed: 1,
      },
    }),
    "save_pricing_settings",
  );

  // Times on the location's clock: days at 10:00, and "now" to the minute.
  const where = must(
    await exactlyOne(
      owner.from("locations").select("timezone").eq("id", locationId),
    ),
    "location",
  )!;
  const zone = where.timezone as string;
  const today = dateInZone(new Date(), zone);
  const day = (n: number) => {
    const d = addCalendarDays(today, n);
    const pad = (v: number) => String(v).padStart(2, "0");
    const at = fromLocalInput(
      `${d.year}-${pad(d.month)}-${pad(d.day)}T10:00`,
      zone,
    );
    if (!at) fail(`no 10:00 on day ${n} in ${zone}`);
    return at;
  };
  const minute = 60_000;
  const nowish = Math.floor(Date.now() / minute) * minute;
  const fromNow = (minutes: number) => new Date(nowish + minutes * minute);

  const customer = async (name: string, phone: string) =>
    (
      await call<{ id: string }>(staff, "save_customer", {
        p_customer: { full_name: name, phone },
      })
    ).id;
  // Orders out now each name their own bike, so no two pickups meet on
  // one; later ones let the database choose.
  const waveUnits = must(
    await owner
      .from("units")
      .select("id, plate")
      .eq("tenant_id", tenantId)
      .eq("product_id", productId)
      .order("plate"),
    "Wave units",
  )!;
  const bike = (plate: string) => {
    const unit = waveUnits.find((u) => u.plate === plate);
    if (!unit) fail(`${plate} missing`);
    return unit.id as string;
  };
  type Line = { start: Date; end: Date; plate?: string };
  const book = async (
    who: string,
    lines: Line[],
    options: { hold?: boolean; draft?: boolean; coupon?: string } = {},
  ) => {
    const answer = await bookAsStaff(staff as unknown as StaffDb, tenantId, {
      channel: "walk_in",
      customerId: who,
      locationId,
      hold: options.hold,
      draft: options.draft,
      couponCode: options.coupon ?? null,
      lines: lines.map((l) => ({
        productId,
        start: l.start,
        end: l.end,
        quantity: 1,
        ...(l.plate ? { unitIds: [bike(l.plate)] } : {}),
      })),
    });
    if (!answer.ok) fail(`demo order: ${JSON.stringify(answer)}`);
    return answer;
  };
  const pickUp = (orderId: string, rentalIds?: string[]) =>
    call(staff, "pick_up", {
      p_order_id: orderId,
      p_request: rentalIds ? { rental_ids: rentalIds } : null,
    });
  const giveBack = (orderId: string, rentalId: string) =>
    call(staff, "return_rental", {
      p_order_id: orderId,
      p_rental_id: rentalId,
      p_request: {},
    });

  const holdLive = async (orderId: string) => {
    const order = must(
      await exactlyOne(
        owner
          .from("orders")
          .select("status, hold_expires_at")
          .eq("id", orderId),
      ),
      "held order",
    )!;
    return (
      order.status === "new" &&
      order.hold_expires_at !== null &&
      Date.parse(order.hold_expires_at as string) > Date.now()
    );
  };

  const already = must(
    await owner
      .from("rentals")
      .select("order_id, orders!inner(customer_id, customers!inner(full_name))")
      .eq("tenant_id", tenantId)
      .eq("product_id", productId)
      .eq("orders.customers.full_name", "Chai Demo")
      .limit(1),
    "demo orders",
  )!;
  const anyWave = must(
    await owner
      .from("rentals")
      .select("id")
      .eq("tenant_id", tenantId)
      .eq("product_id", productId)
      .limit(1),
    "Wave rentals",
  )!;
  if (anyWave.length > 0) {
    // Made on an earlier run: only the hold, held again when it ran out.
    const heldOrder = already[0]?.order_id as string | undefined;
    let note = "already there";
    if (heldOrder && !(await holdLive(heldOrder))) {
      const answer = must(
        await staff.rpc("hold_order", {
          p_tenant_id: tenantId,
          p_order_id: heldOrder,
        }),
        "hold_order",
      ) as { ok: boolean; reason?: string };
      note = answer.ok
        ? "already there, Chai's hold made again"
        : `already there (hold again: ${answer.reason})`;
    }
    await owner.auth.signOut();
    await staff.auth.signOut();
    console.log(`  orders  demo orders in every status ${note}`);
    return;
  }

  // booked · reserved, with the counter's coupon.
  const anna = await customer("Anna Demo", "+66 81 000 0001");
  await book(anna, [{ start: day(4), end: day(6) }], { coupon: "WELCOME10" });
  // draft: lines kept, nothing held.
  const ben = await customer("Ben Demo", "+66 81 000 0002");
  await book(ben, [{ start: day(14), end: day(16) }], { draft: true });
  // new · held for the shop's hold time.
  const chai = await customer("Chai Demo", "+66 81 000 0003");
  await book(chai, [{ start: day(20), end: day(22) }], { hold: true });
  // booked · picked up: out now, back in two days.
  const dao = await customer("Dao Demo", "+66 81 000 0004");
  const out = await book(dao, [
    { start: fromNow(-60), end: fromNow(2 * 24 * 60), plate: "DEMO-021" },
  ]);
  await pickUp(out.booking_id);
  // booked · picked up and overdue: due back yesterday, still out.
  const eve = await customer("Eve Demo", "+66 81 000 0005");
  const late = await book(eve, [
    { start: day(-3), end: day(-1), plate: "DEMO-022" },
  ]);
  // Handed over while its time still ran: the database hands over no booking
  // that is over, so the end stands ahead for this one call.
  const eves = late.lines[0].rental_ids[0];
  const endAt = async (end: Date) => {
    const { error } = await db.from("rentals").update({ ends_at: end.toISOString() }).eq("id", eves);
    if (error) throw error;
  };
  await endAt(fromNow(60));
  await pickUp(late.booking_id);
  await endAt(day(-1));
  // booked · returned: brought back early today.
  const fern = await customer("Fern Demo", "+66 81 000 0006");
  const back = await book(fern, [
    { start: fromNow(-180), end: fromNow(180), plate: "DEMO-023" },
  ]);
  await pickUp(back.booking_id);
  await giveBack(back.booking_id, back.lines[0].rental_ids[0]);
  // Fern again: one completed rental, so 10% off as a returning customer.
  const again = await book(fern, [{ start: day(24), end: day(26) }]);
  // No coupon on it: its only discount is the returning customer's.
  if (again.quote.totals.discount <= BigInt(0))
    fail("Fern's second order took no returning-customer discount");
  // archived: returned, paid, archived.
  const gus = await customer("Gus Demo", "+66 81 000 0007");
  const done = await book(gus, [
    { start: fromNow(-150), end: fromNow(150), plate: "DEMO-024" },
  ]);
  await pickUp(done.booking_id);
  await giveBack(done.booking_id, done.lines[0].rental_ids[0]);
  const view = await call<{ money: { balance: number } }>(staff, "order_view", {
    p_order_id: done.booking_id,
  });
  if (view.money.balance > 0)
    await call(staff, "record_payment", {
      p_payment: {
        order_id: done.booking_id,
        amount: view.money.balance,
        method: "cash",
        kind: "payment",
        idempotency_key: randomUUID(),
      },
    });
  await call(owner, "archive_order", { p_order_id: done.booking_id });
  // canceled at the shop's request.
  const hana = await customer("Hana Demo", "+66 81 000 0008");
  const gone = await book(hana, [{ start: day(12), end: day(13) }]);
  await call(staff, "cancel_order", {
    p_order_id: gone.booking_id,
    p_cancelled_by: "customer",
    p_cancel_reason: "customer_request",
  });
  // booked · mixed: one bike out, one reserved later.
  const ivan = await customer("Ivan Demo", "+66 81 000 0009");
  const mixed = await book(ivan, [
    { start: fromNow(-120), end: fromNow(24 * 60), plate: "DEMO-025" },
    { start: day(8), end: day(10) },
  ]);
  await pickUp(mixed.booking_id, mixed.lines[0].rental_ids);
  // A booked order with one of its two rentals canceled.
  const jon = await customer("Jon Demo", "+66 81 000 0010");
  const two = await book(jon, [
    { start: day(30), end: day(32) },
    { start: day(30), end: day(32) },
  ]);
  // As the order page's Cancel does: the booking re-priced on what is left.
  const ctx = await changeContext(
    staff as unknown as OrderDb,
    tenantId,
    two.booking_id,
  );
  if (!("rentals" in ctx)) fail(`Jon's order: ${JSON.stringify(ctx)}`);
  const cancelled = two.lines[1].rental_ids[0];
  const built = await repriceBooking(ctx, { cancel: [cancelled] });
  if (!built.ok) fail(`Jon's re-price: ${JSON.stringify(built)}`);
  const { replace, charges, couponAmount } = built.repriced;
  await call(staff, "cancel_rental", {
    p_order_id: two.booking_id,
    p_rental_id: cancelled,
    p_request: {
      replace,
      charges,
      ...(couponAmount !== undefined ? { coupon_amount: couponAmount } : {}),
      priced_as: built.repriced.pricedAs,
    },
  });

  await owner.auth.signOut();
  await staff.auth.signOut();
  console.log(
    `  orders  11 demo orders in every status on the ${STATUS_MODEL} (reserved with WELCOME10, draft, held, picked up, overdue, returned, returning discount, archived, cancelled, mixed, one rental cancelled)`,
  );
}

export async function main(using: SeedSignIn = supabaseSignIn) {
  signIn = using;
  console.log(
    `${dryRun ? "Dry run, nothing written" : "Seeding"} ${staging ? "STAGING" : using === supabaseSignIn ? "local" : "the local new stack"}: ${url}`,
  );
  if (dryRun) return dryRunReads();

  const tenantIds = new Map<string, string>();
  for (const tenant of tenants) {
    tenantIds.set(tenant.slug, await upsertTenant(tenant));
    console.log(`  shop  ${tenant.name} (/${tenant.slug})`);
  }

  const known = await signIn.existingUsers();
  for (const user of users) {
    const id = await signIn.putUser(
      { email: user.email, name: user.name, password: password! },
      known.get(user.email),
    );
    // The marketplace's sign-up trigger made a profile; give it the name.
    await pub.from("profiles").update({ name: user.name }).eq("id", id);

    for (const [slug, role] of Object.entries(user.roles)) {
      const { error } = await db
        .from("memberships")
        .upsert(
          { tenant_id: tenantIds.get(slug)!, user_id: id, role },
          { onConflict: "tenant_id,user_id" },
        );
      if (error) throw error;
    }
    const where = Object.entries(user.roles)
      .map(([slug, role]) => `${role} at /${slug}`)
      .join(", ");
    console.log(`  user  ${user.email.padEnd(28)} ${where}`);
  }

  // Mango Works staff: approves catalog requests at /admin/catalog.
  const hasAdmin = await seedPlatformAdmin(adminOwn, {
    existing: known.get(ADMIN_EMAIL),
    async putUser(own, existing) {
      const name = "Mango (admin)";
      const id = await signIn.putUser(
        { email: ADMIN_EMAIL, name, password: own },
        existing,
      );
      await pub.from("profiles").update({ name }).eq("id", id);
      return id;
    },
    async allow(id) {
      const { error } = await db
        .from("platform_admins")
        .upsert({ user_id: id, note: "Demo platform admin" });
      if (error) throw error;
    },
    async remove(id) {
      const { error } = await db
        .from("platform_admins")
        .delete()
        .eq("user_id", id);
      if (error) throw error;
    },
  });
  console.log(
    `  user  ${ADMIN_EMAIL.padEnd(28)} ${hasAdmin ? "platform admin (/admin/catalog)" : "no admin: DEMO_ADMIN_PASSWORD is not set"}`,
  );

  const bsr = tenantIds.get("bsr")!;
  const locationId = await seedBsrLocation(bsr);
  const approved = await seedCatalog();
  await seedBsrFleet(bsr, locationId, approved);
  await seedBsrRenewals(bsr);
  await seedBsrBookings(bsr, locationId);
  await seedBsrOrderStatuses(bsr, locationId);
  await seedBigFleet(tenantIds.get("big-fleet")!, approved);

  console.log(
    "Done. Every demo user's password is DEMO_PASSWORD, the platform admin's DEMO_ADMIN_PASSWORD.",
  );
}

/** The dry run's reads: the demo shops and users already there. Writes nothing. */
async function dryRunReads() {
  const { data, error } = await db
    .from("tenants")
    .select("slug")
    .in(
      "slug",
      tenants.map((t) => t.slug),
    );
  if (error) throw error;
  const known = await signIn.existingUsers();
  const demo = users.filter((u) => known.has(u.email)).length;
  console.log(
    `  shops there  ${data.length} of ${tenants.length}; demo users there  ${demo} of ${users.length}`,
  );
  console.log("Dry run done: nothing written.");
}

// Run as a script (npm run seed); the new stack's driver imports it and calls main().
if (import.meta.main)
  main().catch((error) => {
    console.error(error);
    process.exit(1);
  });
