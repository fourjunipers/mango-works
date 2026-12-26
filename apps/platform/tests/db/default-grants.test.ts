/**
 * No default grants to the Data API roles (migration 20261112000100).
 *
 * Live has "Automatically expose new tables" turned off, so a table created
 * in `public` is closed until a migration grants it. These tests keep local
 * and CI the same, and fail when a table is reachable over the API without a
 * grant written in a migration.
 *
 * Adding a table? Grant on purpose in the same migration, e.g.
 *   grant select on public.thing to anon, authenticated;
 * Adding a function? `revoke all on function ... from public, anon;` then
 * grant execute to the roles that should call it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  NEW_STACK,
  PRICE_WRITER_MEMBER as priceWriterMember,
  sql,
} from "./helpers";

const migrationsDir = fileURLToPath(
  new URL("../../../../supabase/migrations", import.meta.url),
);

/**
 * Tables from before the switch (the first 27 migrations, 8 Nov 2026 and
 * earlier). They got their access from the old defaults, narrowed by explicit
 * revokes. This list is closed: never add to it.
 */
const legacyPublicTables = [
  "bike_catalog",
  "bike_model_downtime",
  "bike_model_policies",
  "bike_models",
  "booking_events",
  "bookings",
  "delivery_zones",
  "price_days",
  "profiles",
  "promotion_models",
  "promotions",
  "ranking_settings",
  "reviews",
  "shop_closures",
  "shop_contacts",
  "shop_extra_models",
  "shop_extras",
  "shop_hours",
  "shop_invites",
  "shop_members",
  "shop_policies",
  "shops",
  "stations",
].map((table) => `public.${table}`);

/**
 * Marketplace functions from before the switch that anyone may execute
 * (Postgres' own default; their bodies and RLS do the guarding). Closed list.
 */
const legacyPublicFunctions = [
  "bike_catalog_set_slug",
  "bike_model_shop_id",
  "booking_set_currency",
  "can_use_catalog",
  "fill_review_from_booking",
  "flag_bike_model_edit",
  "flag_model_child_edit",
  "flag_shop_edit",
  "handle_line_identity",
  "handle_new_user",
  "handle_user_email_change",
  "is_admin",
  "is_bike_model_public",
  "is_catalog_approved",
  "is_shop_closed_on",
  "is_shop_live",
  "is_shop_member",
  "is_shop_owner",
  "longest_walkin",
  "model_offer",
  "promotion_shop_id",
  "protect_last_owner",
  "reject_booking_event_change",
  "rental_days",
  "rental_price",
  "repair_conflicts",
  "search_offers",
  "set_updated_at",
  "shop_coordinates",
  "shop_extra_shop_id",
  "shop_open_at",
  "shop_stats",
  "slugify",
  "station_list",
  "try_uuid",
].map((name) => `public.${name}`);

/** psql's command tags (BEGIN, CREATE TABLE…), which aren't result rows. */
const commandTag =
  /^(BEGIN|COMMIT|ROLLBACK|GRANT|REVOKE|CREATE [A-Z ]+|DROP [A-Z ]+)$/;

function lines(statement: string): string[] {
  const { out, failed } = sql(statement);
  expect(failed).toBe("");
  return out.split("\n").filter((line) => line && !commandTag.test(line));
}

/**
 * Created in public by the first platform migrations, granted there, then
 * moved with "alter table ... set schema platform" (20261110000100). Their
 * grants are written under the old name.
 */
const movedFromPublic = ["platform.tenants", "platform.memberships"];

/** Every migration, comments removed, as one lower-case string. */
function migrationsText(): string {
  return readdirSync(migrationsDir)
    .filter((file) => file.endsWith(".sql"))
    .sort()
    .map((file) => readFileSync(`${migrationsDir}/${file}`, "utf8"))
    .join("\n")
    .replace(/--[^\n]*/g, "")
    .toLowerCase();
}

/** True when some migration grants on this table to anon or authenticated. */
export function hasExplicitGrant(migrations: string, table: string): boolean {
  const name = table.replace(".", "\\.");
  return new RegExp(
    `\\bgrant\\b[^;]*\\bon\\b[^;]*\\b${name}\\b[^;]*\\bto\\b[^;]*\\b(anon|authenticated)\\b`,
  ).test(migrations);
}

describe("default grants", () => {
  it("postgres' defaults in public and platform give the API roles nothing, except service_role in platform", () => {
    const rows = lines(`
      select n.nspname || ' ' || d.defaclobjtype::text || ' ' || pg_get_userbyid(a.grantee)
      from pg_default_acl d
      join pg_namespace n on n.oid = d.defaclnamespace
      cross join lateral aclexplode(d.defaclacl) a
      where pg_get_userbyid(d.defaclrole) = 'postgres'
        and n.nspname in ('public', 'platform')
        and a.grantee <> 0
        and pg_get_userbyid(a.grantee) in ('anon', 'authenticated', 'service_role')
      group by 1 order by 1;
    `);
    expect(rows).toEqual([
      "platform S service_role",
      "platform f service_role",
      "platform r service_role",
    ]);
  });

  it("a new table or sequence is closed to anon, authenticated and (in public) service_role until it is granted", () => {
    const rows = lines(`
      begin;
      create table public.zz_grant_probe (id serial primary key);
      create table platform.zz_grant_probe (id serial primary key);
      select format('%s %s tables:%s sequences:%s', s, r,
        has_table_privilege(r, s || '.zz_grant_probe',
          'select, insert, update, delete, truncate, references, trigger'),
        has_sequence_privilege(r, s || '.zz_grant_probe_id_seq', 'usage, select, update'))
      from unnest(array['public', 'platform']) s,
           unnest(array['anon', 'authenticated', 'service_role']) r
      order by s, r;
      rollback;
    `);
    expect(rows).toEqual([
      "platform anon tables:f sequences:f",
      "platform authenticated tables:f sequences:f",
      "platform service_role tables:t sequences:t",
      "public anon tables:f sequences:f",
      "public authenticated tables:f sequences:f",
      "public service_role tables:f sequences:f",
    ]);
  });

  it("an explicit grant is what opens a new table", () => {
    const rows = lines(`
      begin;
      create table public.zz_grant_probe (id int);
      grant select on public.zz_grant_probe to anon;
      select has_table_privilege('anon', 'public.zz_grant_probe', 'select')::text
        || ' ' || has_table_privilege('anon', 'public.zz_grant_probe', 'insert')::text
        || ' ' || has_table_privilege('authenticated', 'public.zz_grant_probe', 'select')::text;
      rollback;
    `);
    expect(rows).toEqual(["true false false"]);
  });
});

describe("every table the API roles can reach was granted on purpose", () => {
  it("tables in public and platform reachable by anon or authenticated have a grant in a migration", () => {
    const reachable = lines(`
      select n.nspname || '.' || c.relname
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in ('public', 'platform')
        and c.relkind in ('r', 'v', 'm', 'p', 'f')
        and not exists (select 1 from pg_depend d
                        where d.objid = c.oid and d.deptype = 'e')
        and (has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate, references, trigger')
          or has_table_privilege('authenticated', c.oid, 'select, insert, update, delete, truncate, references, trigger')
          or has_any_column_privilege('anon', c.oid, 'select, insert, update, references')
          or has_any_column_privilege('authenticated', c.oid, 'select, insert, update, references'))
      order by 1;
    `);
    // Sanity: the query sees the tables it should.
    expect(reachable).toContain("public.shops");
    expect(reachable).toContain("platform.units");

    const migrations = migrationsText();
    const withoutGrant = reachable.filter(
      (table) =>
        !legacyPublicTables.includes(table) &&
        !hasExplicitGrant(migrations, table) &&
        !(
          movedFromPublic.includes(table) &&
          hasExplicitGrant(migrations, table.replace("platform.", "public."))
        ),
    );
    expect(
      withoutGrant,
      "Reachable by anon or authenticated with no grant in a migration. Add `grant ... on <table> to ...` to the migration that creates it.",
    ).toEqual([]);
  });

  it("the grant finder reads real statements and ignores look-alikes", () => {
    const text = `
      grant select on public.vehicle_types to anon, authenticated;
      grant select (id, name) on platform.tenants to authenticated;
      revoke select on public.hidden from anon;
      grant all on public.internal to service_role;
      create table public.later (id int); grant usage on schema x to anon;
    `;
    expect(hasExplicitGrant(text, "public.vehicle_types")).toBe(true);
    expect(hasExplicitGrant(text, "platform.tenants")).toBe(true);
    expect(hasExplicitGrant(text, "public.hidden")).toBe(false);
    expect(hasExplicitGrant(text, "public.internal")).toBe(false);
    expect(hasExplicitGrant(text, "public.later")).toBe(false);
  });

  it("no function in public or platform is open to everyone, apart from the marketplace's from before the switch", () => {
    const open = lines(`
      select distinct n.nspname || '.' || p.proname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'platform')
        and not exists (select 1 from pg_depend d
                        where d.objid = p.oid and d.deptype = 'e')
        and (p.proacl is null or exists (
          select 1 from aclexplode(p.proacl) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE'))
      order by 1;
    `);
    expect(
      open.filter((name) => !legacyPublicFunctions.includes(name)),
      "Executable by PUBLIC (so by anon). Add `revoke all on function ... from public, anon;` and grant execute on purpose.",
    ).toEqual([]);
  });
});

/**
 * Products, stage B (20261113000300): one new table and its functions. What
 * each role may do is written here in full, so a later migration that widens
 * it fails this test.
 */
describe("products stage B: the stock ledger and the stock functions", () => {
  it("stock_movements: members read and add, nobody changes or removes, signed-out visitors get nothing", () => {
    const rows = lines(`
      select r || ' ' || coalesce(string_agg(p, ',' order by p)
        filter (where has_table_privilege(r, 'platform.stock_movements', p)), 'none')
      from unnest(array['anon', 'authenticated']) r,
           unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
      group by r order by r;
    `);
    expect(rows).toEqual(["anon none", "authenticated insert,select"]);
    expect(hasExplicitGrant(migrationsText(), "platform.stock_movements")).toBe(
      true,
    );
  });

  it("every stage B function is closed to signed-out visitors and to PUBLIC; members call the ones meant for them", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private')
        and p.proname in (
          'set_stock_quantity', 'mark_units_damaged', 'mark_units_repaired',
          'mark_units_lost', 'resolve_lost_units', 'create_general_product',
          'move_product', 'reset_product_order',
          'change_listing_entry', 'disconnect_listing',
          'lock_product_stock', 'lock_units', 'stock_product', 'upcoming_bookings',
          'units_gear_fields', 'units_label_guard', 'products_tracking_guard',
          'products_sort_bottom', 'products_stock_guard', 'stock_movements_guard')
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, PUBLIC
      "platform.change_listing_entry false true false",
      "platform.create_general_product false true false",
      "platform.disconnect_listing false true false",
      // mark_units_damaged, mark_units_repaired, mark_units_lost and
      // resolve_lost_units were dropped by the stock rework (below).
      "platform.move_product false true false",
      "platform.reset_product_order false true false",
      "platform.set_stock_quantity false true false",
      // Helpers the functions above call as the member.
      "platform_private.lock_product_stock false true false",
      "platform_private.lock_units false true false",
      // Trigger functions: nobody calls them.
      "platform_private.products_sort_bottom false false false",
      "platform_private.products_stock_guard false false false",
      "platform_private.products_tracking_guard false false false",
      "platform_private.stock_movements_guard false false false",
      "platform_private.stock_product false true false",
      "platform_private.units_gear_fields false false false",
      "platform_private.units_label_guard false false false",
      "platform_private.upcoming_bookings false true false",
    ]);
  });
});

/**
 * Rental gear, the stock rework (20261114000100): no new table; three
 * functions in place of stage B's four, the counts again, and three helpers.
 */
describe("gear stock rework: the functions", () => {
  it("every one is closed to signed-out visitors and to PUBLIC; members call them", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private')
        and p.proname in (
          'report_gear_problem', 'update_unit_problem', 'resolve_unit_problem',
          'product_stock', 'gear_roles', 'gear_unit_state', 'location_today',
          'mark_units_damaged', 'mark_units_repaired', 'mark_units_lost',
          'resolve_lost_units')
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, PUBLIC
      "platform.product_stock false true false",
      "platform.report_gear_problem false true false",
      "platform.resolve_unit_problem false true false",
      "platform.update_unit_problem false true false",
      // Helpers the functions above call as the member.
      "platform_private.gear_roles false true false",
      "platform_private.gear_unit_state false true false",
      "platform_private.location_today false true false",
    ]);
  });
});

/**
 * Products, stage C (20261114000200): Moto Mangos listings in their own
 * table. Members read it; nobody signed in writes it directly (a listing is
 * changed through save_listing(), which locks the product's row first).
 */
describe("products stage C: product_listings and its functions", () => {
  it("product_listings: members read, nobody signed in writes, signed-out visitors get nothing; the service role is granted on purpose", () => {
    const rows = lines(`
      select r || ' ' || coalesce(string_agg(p, ',' order by p)
        filter (where has_table_privilege(r, 'platform.product_listings', p)), 'none')
      from unnest(array['anon', 'authenticated']) r,
           unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
      group by r order by r;
    `);
    expect(rows).toEqual(["anon none", "authenticated select"]);
    const migrations = migrationsText();
    expect(hasExplicitGrant(migrations, "platform.product_listings")).toBe(
      true,
    );
    expect(migrations).toMatch(
      /grant select, insert, update, delete on platform\.product_listings to service_role/,
    );
  });

  it("row level security is on, with one policy: members read their own shop's", () => {
    const rows = lines(`
      select c.relrowsecurity::text from pg_class c
      where c.oid = 'platform.product_listings'::regclass;
      select polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text
      from pg_policy where polrelid = 'platform.product_listings'::regclass order by 1;
    `);
    expect(rows).toEqual([
      "true",
      "Members read product listings r {authenticated}",
    ]);
  });

  it("every stage C function is closed to signed-out visitors and to PUBLIC; members call the ones meant for them", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private')
        and p.proname in (
          'save_listing', 'listing_roles', 'listing_clear',
          'product_listings_guard', 'product_listings_switch_event',
          'review_catalog_request', 'disconnect_listing', 'products_retire_guard')
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, PUBLIC
      "platform.disconnect_listing false true false",
      "platform.review_catalog_request false true false",
      "platform.save_listing false true false",
      // Helpers the functions above call as the member.
      "platform_private.listing_clear false true false",
      "platform_private.listing_roles false true false",
      // Trigger functions: nobody calls them.
      "platform_private.product_listings_guard false false false",
      "platform_private.product_listings_switch_event false false false",
      "platform_private.products_retire_guard false false false",
    ]);
  });

  it("the functions that run with their owner's rights pin their search path", () => {
    const rows = lines(`
      select p.proname || ' ' || p.prosecdef || ' ' || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private')
        and p.proname in ('save_listing', 'listing_clear', 'product_listings_guard',
          'product_listings_switch_event')
      order by 1;
    `);
    expect(rows).toEqual([
      'listing_clear true search_path=""',
      'product_listings_guard true search_path=""',
      'product_listings_switch_event true search_path=""',
      'save_listing true search_path=""',
    ]);
  });
});

/**
 * Phase 2, stage 1 (20261116000100): reservations, the booking functions and
 * unit_blocks.created_by. Members read a reservation; nobody signed in
 * writes one directly (reserve() and cancel_reservation() did; since Phase 3
 * stage 2b, 20261125000100, create_order() and cancel_order() do, and the
 * lists below name those: the four Phase 2 functions are dropped).
 */
describe("booking core: reservations and its functions", () => {
  it("reservations: members read, nobody signed in writes, signed-out visitors get nothing; the service role is granted on purpose", () => {
    const rows = lines(`
      select r || ' ' || coalesce(string_agg(p, ',' order by p)
        filter (where has_table_privilege(r, 'platform.reservations', p)), 'none')
      from unnest(array['anon', 'authenticated']) r,
           unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
      group by r order by r;
    `);
    expect(rows).toEqual(["anon none", "authenticated select"]);
    const migrations = migrationsText();
    expect(hasExplicitGrant(migrations, "platform.reservations")).toBe(true);
    expect(migrations).toMatch(
      /grant select, insert, update, delete on platform\.reservations to service_role/,
    );
  });

  it("row level security is on, with one policy: members read their own shop's", () => {
    const rows = lines(`
      select c.relrowsecurity::text from pg_class c
      where c.oid = 'platform.reservations'::regclass;
      select polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text
      from pg_policy where polrelid = 'platform.reservations'::regclass order by 1;
    `);
    expect(rows).toEqual([
      "true",
      "Members read reservations r {authenticated}",
    ]);
  });

  it("unit_blocks: a signed-in person may change a block's unit, period and note, and no other column", () => {
    const rows = lines(`
      select has_table_privilege('authenticated', 'platform.unit_blocks', 'update')::text;
      select string_agg(a.attname, ',' order by a.attname)
      from pg_attribute a
      where a.attrelid = 'platform.unit_blocks'::regclass and a.attnum > 0
        and not a.attisdropped
        and has_column_privilege('authenticated', a.attrelid, a.attnum, 'update');
      select has_table_privilege('authenticated', 'platform.unit_blocks', 'select, insert, delete')::text;
    `);
    expect(rows).toEqual(["false", "note,period,unit_id", "true"]);
  });

  it("every function is closed to signed-out visitors and to PUBLIC; members and the service role call the two booking functions", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private')
        and p.proname in (
          'create_order', 'cancel_order', 'booking_roles', 'free_units',
          'lock_products_stock', 'json_time', 'unit_blocks_guard')
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC
      // Phase 2's cancel_reservation() and reserve(), as orders.
      "platform.cancel_order false true true false",
      `platform.create_order false ${priceWriterMember} true false`,
      // Read by the reservations policy, and by the availability read,
      // which runs as its caller: a member, or the server (stage 2).
      "platform_private.booking_roles false true true false",
      "platform_private.free_units false true true false",
      "platform_private.json_time false true true false",
      // Called only inside the booking functions, as their owner.
      "platform_private.lock_products_stock false false false false",
      // A trigger function: nobody calls it.
      "platform_private.unit_blocks_guard false false false false",
    ]);
  });

  it("the functions that run with their owner's rights pin their search path", () => {
    const rows = lines(`
      select p.proname || ' ' || p.prosecdef || ' ' || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private')
        and p.proname in ('create_order', 'cancel_order', 'unit_blocks_guard',
          'booking_roles', 'free_units', 'lock_products_stock', 'json_time')
      order by 1;
    `);
    expect(rows).toEqual([
      'booking_roles false search_path=""',
      'cancel_order true search_path="",lock_timeout=6s',
      'create_order true search_path="",lock_timeout=6s',
      'free_units false search_path=""',
      'json_time false search_path=""',
      'lock_products_stock false search_path=""',
      'unit_blocks_guard true search_path=""',
    ]);
  });
});

/**
 * Phase 2, stage 2 (20261116000200): holds, the shortage rule, the
 * availability read and the sweep. No new table; two columns on tenants.
 */
describe("availability: the stage 2 functions and the shop's two settings", () => {
  it("each function is granted on purpose, closed to signed-out visitors and to PUBLIC, with its search path pinned", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private')
        and p.proname in (
          'confirm_order', 'assign_order_units', 'availability', 'release_expired_holds',
          'expire_holds', 'hold_expiry', 'shortage_demand', 'marketplace_peaks',
          'units_busy_on_delete', 'json_uuid', 'move_unit', 'units_guard')
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, config
      // Staff's alone: the server never names units. (The lock timeout on
      // this one, confirm_hold and move_unit is stage 5's.) Since Phase 3
      // stage 2b these two are assign_order_units() and confirm_order().
      'platform.assign_order_units false true false false | true search_path="",lock_timeout=6s',
      // The read runs as its caller, under RLS.
      'platform.availability false true true false | false search_path=""',
      'platform.confirm_order false true true false | true search_path="",lock_timeout=6s',
      // A booked unit's change of product or place: owners and managers
      // (checked inside), and the server.
      'platform.move_unit false true true false | true search_path="",lock_timeout=6s',
      // The sweep: the server's and the job's.
      'platform.release_expired_holds false false true false | true search_path=""',
      // Called only inside the booking functions, as their owner.
      'platform_private.expire_holds false false false false | true search_path=""',
      'platform_private.hold_expiry false false false false | false search_path=""',
      // What the read calls as its caller.
      'platform_private.json_uuid false true true false | false search_path=""',
      'platform_private.marketplace_peaks false true true false | false search_path=""',
      'platform_private.release_expired_holds false false false false | true search_path=""',
      'platform_private.shortage_demand false true true false | false search_path=""',
      // A trigger function: nobody calls it.
      'platform_private.units_busy_on_delete false false false false | false search_path=""',
      'platform_private.units_guard false false false false | true search_path=""',
    ]);
  });

  it("what the service role can execute in platform_private is exactly this list, each granted to it by name; PUBLIC can execute nothing there", () => {
    const rows = lines(`
      select p.oid::regprocedure::text
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'platform_private'
        and has_function_privilege('service_role', p.oid, 'execute')
      order by 1;
    `);
    expect(rows).toEqual([
      // Who is calling (Phase 3 stage 1): the server's own calls ask too.
      "platform_private.app_role()",
      "platform_private.app_uid()",
      // The availability read, which runs as its caller.
      "platform_private.booking_roles(text)",
      // Behind coupon_inputs(), which runs as its caller (stage 8).
      "platform_private.coupon_uses(uuid,uuid,uuid)",
      // In a check on customers (customer profiles, 20270101001600), so
      // every writer of a customer's row evaluates it.
      "platform_private.customer_tags_valid(text[])",
      "platform_private.free_units(uuid,uuid,tstzrange)",
      "platform_private.json_time(jsonb,text,text)",
      "platform_private.json_uuid(jsonb,text,text)",
      "platform_private.marketplace_peaks(uuid,tstzrange)",
      // In an index on units and products, so every writer evaluates it.
      "platform_private.norm(text)",
      // The coupon code as stored, for coupon_inputs() (stage 8).
      "platform_private.normalize_coupon_code(text)",
      // Behind the availability read (20270101003640): the time between
      // online bookings.
      "platform_private.online_window(uuid,timestamp with time zone,timestamp with time zone)",
      // Behind platform.queue_renewal_notifications(), since Phase 1a.
      "platform_private.queue_renewal_notifications(timestamp with time zone)",
      "platform_private.shortage_demand(uuid,uuid,tstzrange)",
      "platform_private.time_between(uuid)",
      // In two checks on tenants (Phase 3 stage 8), so every writer of a
      // shop's row evaluates it.
      "platform_private.valid_day_list(integer[])",
    ]);
    expect(
      lines(`
        select count(*)::text
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'platform_private'
          and coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null);
      `),
    ).toEqual(["0"]);
    // Every one of them was granted to the service role by name.
    expect(
      lines(`
        select count(*)::text
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'platform_private'
          and has_function_privilege('service_role', p.oid, 'execute')
          and not coalesce((select bool_or(a.grantee = 'service_role'::regrole)
            from aclexplode(p.proacl) a), false);
      `),
    ).toEqual(["0"]);
  });

  it("the server may look into platform_private for the read; signed-out visitors may not", () => {
    expect(
      lines(`
        select has_schema_privilege('service_role', 'platform_private', 'usage')::text
          || ' ' || has_schema_privilege('anon', 'platform_private', 'usage')::text;
      `),
    ).toEqual(["true false"]);
  });

  it("no signed-in person can write allow_overbooking, hold_minutes or the default buffers directly (save_booking_rules() is the way, since stage 3)", () => {
    const rows = lines(`
      select string_agg(a.attname, ',' order by a.attname)
      from pg_attribute a
      where a.attrelid = 'platform.tenants'::regclass and a.attnum > 0
        and not a.attisdropped
        and has_column_privilege('authenticated', a.attrelid, a.attnum, 'update');
    `);
    expect(rows).toEqual([
      "country,currency,distance_unit,locale,name,renewal_digest_day,renewal_reminder_days",
    ]);
  });

  it("the block audit is three triggers with a condition each, and a unit delete has its trigger", () => {
    const rows = lines(`
      select tgname || ' ' || (pg_get_triggerdef(oid) like '%WHEN%')::text
      from pg_trigger
      where tgrelid in ('platform.units'::regclass, 'platform.unit_blocks'::regclass)
        and not tgisinternal and (tgname like 'unit_blocks_audit%' or tgname like '%busy%')
      order by 1;
    `);
    expect(rows).toEqual([
      "unit_blocks_audit_delete true",
      "unit_blocks_audit_insert true",
      "unit_blocks_audit_update true",
      "units_busy_on_delete false",
    ]);
  });
});

/**
 * Phase 2, stage 3 (20261116000300): booking rules and the Moto Mangos cap.
 * No new table; rule columns on locations, products and tenants.
 */
describe("booking rules: the stage 3 functions and columns", () => {
  it("each function is granted on purpose, closed to signed-out visitors and to PUBLIC, with its search path pinned", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private')
        and p.proname in (
          'save_booking_rules', 'booking_inputs', 'json_int_between',
          'booking_roles', 'create_order', 'availability')
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, config
      // Re-created in stage 3, grants restated: the read runs as its caller.
      'platform.availability false true true false | false search_path=""',
      // The rules' read: every member, and the server; as its caller, under RLS.
      'platform.booking_inputs false true true false | false search_path=""',
      // reserve() was re-created in stage 3, grants restated; it is
      // create_order() since Phase 3 stage 2b, with the same grants.
      `platform.create_order false ${priceWriterMember} true false | true search_path="",lock_timeout=6s`,
      // Owners and managers (checked inside). Not the server's.
      'platform.save_booking_rules false true false false | true search_path=""',
      'platform_private.booking_roles false true true false | false search_path=""',
      // Called only inside save_booking_rules(), as its owner.
      'platform_private.json_int_between false false false false | false search_path=""',
    ]);
  });

  it("the new columns are readable as their tables are, and not by signed-out visitors", () => {
    const rows = lines(`
      select c.relname || '.' || a.attname || ' '
        || has_column_privilege('anon', a.attrelid, a.attnum, 'select') || ' '
        || has_column_privilege('authenticated', a.attrelid, a.attnum, 'select') || ' '
        || has_column_privilege('authenticated', a.attrelid, a.attnum, 'update')
      from pg_attribute a join pg_class c on c.oid = a.attrelid
      where a.attrelid in (
          'platform.tenants'::regclass, 'platform.locations'::regclass,
          'platform.products'::regclass)
        and a.attname in (
          'min_notice_hours', 'booking_cutoff_minutes', 'min_days_advance',
          'min_days_walkin', 'buffer_before_minutes', 'buffer_after_minutes',
          'allow_overbooking', 'hold_minutes')
      order by 1;
    `);
    expect(rows).toEqual([
      // column, anon reads, a signed-in person reads, a signed-in person writes
      // A location's and a product's rows are written under their own
      // policies (owners and managers), as every other column of theirs is.
      "locations.booking_cutoff_minutes false true true",
      "locations.min_days_advance false true true",
      "locations.min_days_walkin false true true",
      "locations.min_notice_hours false true true",
      "products.buffer_after_minutes false true true",
      "products.buffer_before_minutes false true true",
      "products.min_days_advance false true true",
      "products.min_days_walkin false true true",
      // The shop's own settings: through save_booking_rules() only.
      "tenants.allow_overbooking false true false",
      "tenants.buffer_after_minutes false true false",
      "tenants.buffer_before_minutes false true false",
      "tenants.hold_minutes false true false",
    ]);
  });
});

/**
 * Phase 2, stage 5 (20261117000100): product_extras, save_product_extras(),
 * pricing_inputs() re-created, and the lock timeout on the four booking
 * functions that did not have one.
 */
describe("extras: product_extras and the stage 5 functions", () => {
  it("product_extras: members read, nobody signed in writes, signed-out visitors get nothing; the service role is granted on purpose", () => {
    const rows = lines(`
      select r || ' ' || coalesce(string_agg(p, ',' order by p)
        filter (where has_table_privilege(r, 'platform.product_extras', p)), 'none')
      from unnest(array['anon', 'authenticated']) r,
           unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
      group by r order by r;
    `);
    expect(rows).toEqual(["anon none", "authenticated select"]);
    const migrations = migrationsText();
    expect(hasExplicitGrant(migrations, "platform.product_extras")).toBe(true);
    expect(migrations).toMatch(
      /grant select, insert, update, delete on platform\.product_extras to service_role/,
    );
  });

  it("row level security is on, with one policy: members read their own shop's, through the helper and not auth.uid()", () => {
    const rows = lines(`
      select c.relrowsecurity::text from pg_class c
      where c.oid = 'platform.product_extras'::regclass;
      select polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text
        || ' ' || (pg_get_expr(polqual, polrelid) like '%my_tenant_ids%')::text
        || ' ' || (pg_get_expr(polqual, polrelid) like '%auth.uid%')::text
      from pg_policy where polrelid = 'platform.product_extras'::regclass order by 1;
    `);
    expect(rows).toEqual([
      "true",
      "Members read product extras r {authenticated} true false",
    ]);
  });

  it("each function is granted on purpose, closed to signed-out visitors and to PUBLIC, with its search path pinned; the five booking functions and save_product_extras() (stage 6) each have the 6-second lock timeout", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private')
        and p.proname in (
          'save_product_extras', 'extras_roles', 'pricing_inputs', 'create_order',
          'confirm_order', 'cancel_order', 'assign_order_units', 'move_unit')
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, config
      // The five booking functions, four of them under their order names
      // since Phase 3 stage 2b (assign_units, cancel_reservation,
      // confirm_hold and reserve are dropped).
      // Owner, manager and staff; not the server's (as stage 2 left it).
      'platform.assign_order_units false true false false | true search_path="",lock_timeout=6s',
      'platform.cancel_order false true true false | true search_path="",lock_timeout=6s',
      'platform.confirm_order false true true false | true search_path="",lock_timeout=6s',
      `platform.create_order false ${priceWriterMember} true false | true search_path="",lock_timeout=6s`,
      'platform.move_unit false true true false | true search_path="",lock_timeout=6s',
      // Re-created in stage 5, grants restated: the read runs as its caller.
      'platform.pricing_inputs false true true false | false search_path=""',
      // Owners and managers (checked inside). Not the server's. Its
      // 6-second lock timeout came with stage 6 (20261117000200).
      'platform.save_product_extras false true false false | true search_path="",lock_timeout=6s',
      // Read by the product_extras policy and by save_product_extras().
      'platform_private.extras_roles false true false false | false search_path=""',
    ]);
  });
});

/**
 * Phase 2, stage 8 (20261118000100): coupons, coupon_products and
 * coupon_redemptions; save_coupon(), coupon_inputs() and their helpers; and
 * the seven functions re-created with a coupon in them.
 */
describe("coupons: the three tables and the stage 8 functions", () => {
  const tables = ["coupons", "coupon_products", "coupon_redemptions"];

  it("owners, managers and staff read (the policy decides who); nobody signed in writes; signed-out visitors get nothing; the service role is granted on purpose", () => {
    const migrations = migrationsText();
    for (const table of tables) {
      const rows = lines(`
        select r || ' ' || coalesce(string_agg(p, ',' order by p)
          filter (where has_table_privilege(r, 'platform.${table}', p)), 'none')
        from unnest(array['anon', 'authenticated']) r,
             unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
        group by r order by r;
      `);
      expect(rows, table).toEqual(["anon none", "authenticated select"]);
      expect(hasExplicitGrant(migrations, `platform.${table}`), table).toBe(
        true,
      );
      expect(migrations, table).toMatch(
        new RegExp(
          `grant select, insert, update, delete on platform\\.${table} to service_role`,
        ),
      );
    }
  });

  it("row level security is on, with one policy each: owners, managers and staff of the shop read, through pricing_roles('read') and the helper, not auth.uid()", () => {
    const rows = lines(`
      select c.relname || ' ' || c.relrowsecurity::text
      from pg_class c
      where c.oid in ('platform.coupons'::regclass, 'platform.coupon_products'::regclass,
        'platform.coupon_redemptions'::regclass)
      order by 1;
      select polrelid::regclass || ' | ' || polname || ' ' || polcmd::text || ' '
        || polroles::regrole[]::text
        || ' ' || (pg_get_expr(polqual, polrelid) like '%my_tenant_ids(platform_private.pricing_roles(''read''%')::text
        || ' ' || (pg_get_expr(polqual, polrelid) like '%auth.uid%')::text
      from pg_policy
      where polrelid in ('platform.coupons'::regclass, 'platform.coupon_products'::regclass,
        'platform.coupon_redemptions'::regclass)
      order by 1;
    `);
    expect(rows).toEqual([
      "coupon_products true",
      "coupon_redemptions true",
      "coupons true",
      "platform.coupon_products | Owners, managers and staff read coupon products r {authenticated} true false",
      "platform.coupon_redemptions | Owners, managers and staff read coupon uses r {authenticated} true false",
      "platform.coupons | Owners, managers and staff read coupons r {authenticated} true false",
    ]);
  });

  it("each function is granted on purpose, closed to signed-out visitors and to PUBLIC, with its search path pinned; save_coupon() is not the server's and has the 6-second lock timeout, as create_order() and cancel_order() (Phase 2's reserve() and cancel_reservation()) have", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private')
        and p.proname in (
          'save_coupon', 'coupon_inputs', 'coupon_uses', 'release_coupon_use',
          'normalize_coupon_code', 'json_day', 'create_order', 'cancel_order',
          'confirm_order',
          'expire_holds', 'release_expired_holds', 'save_pricing_settings',
          'pricing_inputs', 'currency_locked', 'tenants_lock_currency')
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, config
      // The three that take the coupon's row: cancel_order(),
      // confirm_order() and create_order() since Phase 3 stage 2b; grants
      // and timeout as Phase 2's three had.
      'platform.cancel_order false true true false | true search_path="",lock_timeout=6s',
      'platform.confirm_order false true true false | true search_path="",lock_timeout=6s',
      // The read: as its caller, so RLS decides. Members and the server.
      'platform.coupon_inputs false true true false | false search_path=""',
      `platform.create_order false ${priceWriterMember} true false | true search_path="",lock_timeout=6s`,
      'platform.currency_locked false true true false | true search_path=""',
      'platform.pricing_inputs false true true false | false search_path=""',
      // The scheduled sweep: the server's and the database job's. No lock
      // timeout, on purpose (root CLAUDE.md).
      'platform.release_expired_holds false false true false | true search_path=""',
      // Owners and managers (checked inside). Not the server's.
      'platform.save_coupon false true false false | true search_path="",lock_timeout=6s',
      'platform.save_pricing_settings false true true false | true search_path=""',
      // Called by coupon_inputs() as its caller, and by the booking core.
      'platform_private.coupon_uses false true true false | false search_path=""',
      // Nobody's but the functions that run as their owner.
      'platform_private.expire_holds false false false false | true search_path=""',
      'platform_private.json_day false false false false | false search_path=""',
      'platform_private.normalize_coupon_code false true true false | false search_path=""',
      'platform_private.release_coupon_use false false false false | false search_path=""',
      'platform_private.release_expired_holds false false false false | true search_path=""',
      'platform_private.tenants_lock_currency false false false false | true search_path=""',
    ]);
  });
});

describe("review follow-ups: the stage 10 table and functions", () => {
  it("platform_admin_events: the service role reads and nothing else; nobody signed in has any grant; signed-out visitors get nothing", () => {
    const rows = lines(`
      select r || ' ' || coalesce(string_agg(p, ',' order by p)
        filter (where has_table_privilege(r, 'platform.platform_admin_events', p)), 'none')
      from unnest(array['anon', 'authenticated', 'service_role']) r,
           unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
      group by r order by r;
    `);
    expect(rows).toEqual([
      "anon none",
      "authenticated none",
      "service_role select",
    ]);
    const migrations = migrationsText();
    expect(migrations).toMatch(
      /grant select on platform\.platform_admin_events to service_role/,
    );
    expect(migrations).not.toMatch(
      /grant [a-z, ]*(insert|update|delete)[a-z, ]* on platform\.platform_admin_events/,
    );
  });

  it("row level security is on, with one policy that lets nobody signed in read; a change or removal is stopped by the table's own triggers", () => {
    const rows = lines(`
      select c.relname || ' ' || c.relrowsecurity::text
      from pg_class c where c.oid = 'platform.platform_admin_events'::regclass;
      select polname || ' ' || polcmd::text || ' ' || polroles::regrole[]::text
        || ' ' || pg_get_expr(polqual, polrelid)
      from pg_policy where polrelid = 'platform.platform_admin_events'::regclass;
      select t.tgname || ' ' || t.tgfoid::regproc::text
      from pg_trigger t
      where t.tgrelid in ('platform.platform_admin_events'::regclass,
        'platform.platform_admins'::regclass, 'platform.unit_renewals'::regclass)
        and not t.tgisinternal
      order by 1;
    `);
    expect(rows).toEqual([
      "platform_admin_events true",
      "No signed-in user reads admin events r {authenticated} false",
      "platform_admin_events_keep_all platform_private.platform_admin_events_keep",
      "platform_admin_events_keep_rows platform_private.platform_admin_events_keep",
      "platform_admins_audit platform_private.platform_admins_audit",
      "platform_admins_no_truncate platform_private.platform_admins_no_truncate",
      "unit_renewals_audit platform_private.audit_row",
      "unit_renewals_cancel_messages platform_private.unit_renewals_cancel_messages",
      "unit_renewals_set_recorded_by platform_private.unit_renewals_set_recorded_by",
      "unit_renewals_set_updated_at platform_private.set_updated_at",
    ]);
  });

  it("each function is granted on purpose, closed to signed-out visitors and to PUBLIC, with its search path pinned; the two saves are members' calls, not the server's", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private')
        and p.proname in (
          'record_renewal', 'save_location_hours', 'coupon_inputs_by_id',
          'unit_renewals_set_recorded_by', 'platform_admins_audit',
          'platform_admin_events_keep', 'platform_admins_no_truncate',
          'normalize_coupon_code',
          'tenants_lock_currency', 'currency_locked')
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, config
      // The list read: as its caller, so RLS decides. Members and the server.
      'platform.coupon_inputs_by_id false true true false | false search_path=""',
      // Re-created to count any coupon use; grants as before.
      'platform.currency_locked false true true false | true search_path=""',
      // As its caller: the tables' own policies decide. A member's call.
      'platform.record_renewal false true false false | false search_path=""',
      // As its caller; waits for the location's row, so it has the timeout.
      'platform.save_location_hours false true false false | false search_path="",lock_timeout=6s',
      // Re-created to fold full-width letters and digits; grants as before.
      'platform_private.normalize_coupon_code false true true false | false search_path=""',
      // Trigger functions: nobody calls them.
      'platform_private.platform_admin_events_keep false false false false | false search_path=""',
      'platform_private.platform_admins_audit false false false false | true search_path=""',
      'platform_private.platform_admins_no_truncate false false false false | false search_path=""',
      'platform_private.tenants_lock_currency false false false false | true search_path=""',
      'platform_private.unit_renewals_set_recorded_by false false false false | true search_path=""',
    ]);
  });

  it("the audit log's foreign key to its shop is on delete restrict", () => {
    expect(
      lines(`
        select pg_get_constraintdef(oid) from pg_constraint
        where conrelid = 'platform.audit_events'::regclass
          and conname = 'audit_events_tenant_id_fkey';
      `),
    ).toEqual([
      "FOREIGN KEY (tenant_id) REFERENCES platform.tenants(id) ON DELETE RESTRICT",
    ]);
  });
});

/**
 * Phase 3, stage 2a (20261124000100): customers, orders, rentals,
 * order_charges, order_lines and order_counters; save_customer(),
 * save_staff_permissions() and staff_may(); the shop's order settings.
 * Nobody signed in writes any of the six tables.
 */
describe("orders, stage 2a: the six tables, their functions and the shop's order settings", () => {
  const readable = [
    "customers",
    "orders",
    "rentals",
    "order_charges",
    "order_lines",
  ];

  it("members read five of them (the policy decides who) and write none; the order counter is granted to nobody signed in; signed-out visitors get nothing; the service role is granted on purpose, without truncate, and without deleting a charge (20270101003660)", () => {
    const migrations = migrationsText();
    for (const table of [...readable, "order_counters"]) {
      const rows = lines(`
        select r || ' ' || coalesce(string_agg(p, ',' order by p)
          filter (where has_table_privilege(r, 'platform.${table}', p)), 'none')
        from unnest(array['anon', 'authenticated', 'service_role']) r,
             unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
        group by r order by r;
      `);
      expect(rows, table).toEqual([
        "anon none",
        table === "order_counters"
          ? "authenticated none"
          : "authenticated select",
        table === "order_charges"
          ? "service_role insert,references,select,trigger,update"
          : "service_role delete,insert,references,select,trigger,update",
      ]);
      expect(migrations, table).toMatch(
        new RegExp(
          `grant select, insert, update, delete on platform\\.${table} to service_role`,
        ),
      );
    }
    for (const table of readable)
      expect(hasExplicitGrant(migrations, `platform.${table}`), table).toBe(
        true,
      );
    expect(hasExplicitGrant(migrations, "platform.order_counters")).toBe(false);
  });

  it("row level security is on, with one policy each, through the helpers and not auth.uid(): orders, rentals and customers by booking_roles('orders'), charges and lines by pricing_roles('read'), the counter for nobody", () => {
    const rows = lines(`
      select c.relname || ' ' || c.relrowsecurity::text
      from pg_class c
      where c.relnamespace = 'platform'::regnamespace
        and c.relname in ('customers', 'orders', 'rentals', 'order_charges',
          'order_lines', 'order_counters')
      order by 1;
      select polrelid::regclass || ' | ' || polname || ' ' || polcmd::text || ' '
        || polroles::regrole[]::text
        || ' ' || case
          when pg_get_expr(polqual, polrelid) like '%my_tenant_ids(platform_private.booking_roles(''orders''%' then 'orders'
          when pg_get_expr(polqual, polrelid) like '%my_tenant_ids(platform_private.pricing_roles(''read''%' then 'prices'
          else pg_get_expr(polqual, polrelid) end
        || ' ' || (pg_get_expr(polqual, polrelid) like '%auth.%')::text
      from pg_policy
      where polrelid in ('platform.customers'::regclass, 'platform.orders'::regclass,
        'platform.rentals'::regclass, 'platform.order_charges'::regclass,
        'platform.order_lines'::regclass, 'platform.order_counters'::regclass)
      order by 1;
    `);
    expect(rows).toEqual([
      "customers true",
      "order_charges true",
      "order_counters true",
      "order_lines true",
      "orders true",
      "rentals true",
      "platform.customers | Owners, managers and staff read customers r {authenticated} orders false",
      "platform.order_charges | Owners, managers and staff read order charges r {authenticated} prices false",
      "platform.order_counters | No signed-in user reads order counters r {authenticated} false false",
      "platform.order_lines | Owners, managers and staff read order lines r {authenticated} prices false",
      "platform.orders | Owners, managers and staff read orders r {authenticated} orders false",
      "platform.rentals | Owners, managers and staff read rentals r {authenticated} orders false",
    ]);
  });

  it("each function is granted on purpose, closed to signed-out visitors and to PUBLIC, with its search path pinned; the two saves are members' calls, not the server's, and have the 6-second lock timeout; move_unit() is as stage 1 left it", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private')
        and p.proname in (
          'save_customer', 'save_staff_permissions', 'staff_may', 'customers_audit',
          'tenants_add_order_counter', 'booking_roles', 'move_unit')
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, config
      // Re-created to copy rental_id on a split; grants and timeout as before.
      'platform.move_unit false true true false | true search_path="",lock_timeout=6s',
      // Owners, managers and staff (checked inside). Not the server's.
      'platform.save_customer false true false false | true search_path="",lock_timeout=6s',
      // Owners and managers (checked inside). Not the server's.
      'platform.save_staff_permissions false true false false | true search_path="",lock_timeout=6s',
      // Re-created with the order actions; grants as before.
      'platform_private.booking_roles false true true false | false search_path=""',
      // Trigger functions: nobody calls them.
      'platform_private.customers_audit false false false false | true search_path=""',
      // Asked by the order functions as the member. Not the server's.
      'platform_private.staff_may false true false false | true search_path=""',
      'platform_private.tenants_add_order_counter false false false false | true search_path=""',
    ]);
  });

  it("each table keeps its updated_at and is audited; a customer by its own trigger, which keeps contacts out; the counter by neither", () => {
    const rows = lines(`
      select c.relname || ' ' || t.tgname || ' ' || t.tgfoid::regproc::text
      from pg_trigger t join pg_class c on c.oid = t.tgrelid
      where c.relnamespace = 'platform'::regnamespace
        and c.relname in ('customers', 'orders', 'rentals', 'order_charges',
          'order_lines', 'order_counters')
        and not t.tgisinternal
      order by 1;
      select t.tgname || ' ' || t.tgfoid::regproc::text
      from pg_trigger t
      where t.tgrelid = 'platform.tenants'::regclass and t.tgname like '%order%';
    `);
    expect(rows).toEqual([
      "customers customers_audit platform_private.customers_audit",
      // The booking mails (20270101003910): a deleted customer's waiting ones
      // end, and the shop's forgets who it was.
      "customers customers_erase_messages platform_private.customers_erase_messages",
      // Papers 1.3 (20270101003650): a deleted customer's details on deposit
      // slips and buyers go with the customer.
      "customers customers_erase_papers platform_private.customers_erase_papers",
      // Customer profiles (20270101001600): a merged or anonymised row is
      // never changed again.
      "customers customers_guard platform_private.customers_guard",
      "customers customers_set_updated_at platform_private.set_updated_at",
      // File storage part 4 (20270101003620): the passport number's shape, and updated_at during a key change.
      "customers customers_zz_passport_number platform_private.customers_passport_number",
      "order_charges order_charges_audit platform_private.audit_row",
      // Issue 139 (20261213000100): each charge's batch, the call that
      // wrote it, set on insert.
      "order_charges order_charges_batch platform_private.order_charges_batch",
      // Stage 3 (20261130000100): credit is applied when a charge is added,
      // voided or un-voided.
      "order_charges order_charges_credit_after_insert platform_private.order_charges_apply_credit",
      "order_charges order_charges_credit_after_update platform_private.order_charges_apply_credit",
      // Stage 5 (20261202000100): amounts never change after insert; a
      // refunded credit charge is never voided; when a charge was voided.
      "order_charges order_charges_guard platform_private.order_charges_guard",
      "order_charges order_charges_set_updated_at platform_private.set_updated_at",
      "order_lines order_lines_audit platform_private.audit_row",
      // The pencil on a saved order (20270101004020): "This month" on a line.
      "order_lines order_lines_once platform_private.order_lines_once",
      "order_lines order_lines_set_updated_at platform_private.set_updated_at",
      "orders orders_audit platform_private.audit_row",
      // The booking mails (20270101003910): "Booked" and the shop's, queued
      // when an order of the shop's page becomes booked.
      "orders orders_booking_mails platform_private.orders_booking_mails",
      // Charge rules CR2 (20261214000100): a new order takes the shop's
      // rules, and they never change after.
      "orders orders_charge_rules platform_private.orders_charge_rules",
      "orders orders_charge_rules_fixed platform_private.orders_charge_rules_fixed",
      // Papers 1.3 (20270101003650): the buyer's details are one customer's.
      "orders orders_clear_buyer platform_private.orders_clear_buyer",
      // Customer merge (20270101002700): a merged or deleted customer is
      // named by no new, moved, held or booked order, and gets no new rental.
      "orders orders_customer_guard platform_private.orders_customer_guard",
      // Stage 2b (20261125000100): no order is committed without its number.
      "orders orders_require_number platform_private.orders_require_number",
      "orders orders_set_updated_at platform_private.set_updated_at",
      // Stage 8 (20261205000100, Mark, 2 Dec 2026): when an order left
      // `archived`, so the archive job counts its days from then.
      "orders orders_unarchived_at platform_private.orders_unarchived_at",
      // The payment link (20270101004080): it ends with its order.
      "orders payment_links_order_closed platform_private.end_links_of_closed_order",
      "rentals rentals_audit platform_private.audit_row",
      // Stage 5: when a rental was canceled (restore_order()).
      "rentals rentals_canceled_at platform_private.rentals_canceled_at",
      "rentals rentals_customer_guard platform_private.rentals_customer_guard",
      "rentals rentals_set_updated_at platform_private.set_updated_at",
      "tenants_add_order_counter platform_private.tenants_add_order_counter",
    ]);
  });

  it("the seven staff permissions and the time step are read as the shop's row is, and written by no signed-in person directly", () => {
    const rows = lines(`
      select a.attname || ' '
        || has_column_privilege('anon', a.attrelid, a.attnum, 'select') || ' '
        || has_column_privilege('authenticated', a.attrelid, a.attnum, 'select') || ' '
        || has_column_privilege('authenticated', a.attrelid, a.attnum, 'update')
      from pg_attribute a
      where a.attrelid = 'platform.tenants'::regclass
        and (a.attname like 'staff_can_%' or a.attname = 'time_step_minutes')
      order by 1;
    `);
    expect(rows).toEqual([
      // column, anon reads, a signed-in person reads, a signed-in person writes
      "staff_can_change_price false true false",
      "staff_can_edit_return_time false true false",
      "staff_can_refund false true false",
      "staff_can_revert false true false",
      "staff_can_see_job_costs false true false",
      "staff_can_waive_late_charge false true false",
      "staff_can_write_off_credit false true false",
      "time_step_minutes false true false",
    ]);
  });
});

/**
 * Phase 3, stage 2b (20261125000100): the order core. No new table. Phase
 * 2's reserve(), confirm_hold(), cancel_reservation() and assign_units() are
 * dropped; the six order functions take their place, over cores and helpers
 * in platform_private that nobody signed in can call.
 */
describe("orders, stage 2b: the order functions, their cores and helpers", () => {
  it("the six order functions are members' and the server's (assign_order_units() members' alone), closed to signed-out visitors and to PUBLIC, run as their owner with the search path pinned and the 6-second lock timeout; currency_locked() is as stage 8 left it", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'platform'
        and p.proname in (
          'create_order', 'hold_order', 'reserve_order', 'confirm_order',
          'cancel_order', 'assign_order_units', 'currency_locked')
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, config
      // Staff's alone: the server never names units (as assign_units() was).
      'platform.assign_order_units false true false false | true search_path="",lock_timeout=6s',
      'platform.cancel_order false true true false | true search_path="",lock_timeout=6s',
      'platform.confirm_order false true true false | true search_path="",lock_timeout=6s',
      `platform.create_order false ${priceWriterMember} true false | true search_path="",lock_timeout=6s`,
      // Re-created to know about orders; grants as before, no lock timeout.
      'platform.currency_locked false true true false | true search_path=""',
      `platform.hold_order false ${priceWriterMember} true false | true search_path="",lock_timeout=6s`,
      `platform.reserve_order false ${priceWriterMember} true false | true search_path="",lock_timeout=6s`,
    ]);
  });

  it("the cores and helpers in platform_private are granted to nobody: not to a signed-in person, a signed-out visitor, the server or PUBLIC; the four cores have the 6-second lock timeout", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'platform_private'
        and p.proname in (
          'reserve_core', 'confirm_hold', 'cancel_reservation', 'assign_units',
          'settle_order_hold', 'reserve_existing', 'order_caller', 'order_answer',
          'order_code', 'store_charges', 'json_int', 'orders_require_number')
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, config
      // The cores behind the order functions: Phase 2's functions of the
      // same names, moved here and taking the order's row.
      'platform_private.assign_units false false false false | true search_path="",lock_timeout=6s',
      'platform_private.cancel_reservation false false false false | true search_path="",lock_timeout=6s',
      'platform_private.confirm_hold false false false false | true search_path="",lock_timeout=6s',
      // Helpers, called only inside the order functions, as their owner.
      'platform_private.json_int false false false false | false search_path=""',
      'platform_private.order_answer false false false false | true search_path=""',
      'platform_private.order_caller false false false false | true search_path=""',
      'platform_private.order_code false false false false | false search_path=""',
      // A trigger function: nobody calls it.
      'platform_private.orders_require_number false false false false | true search_path=""',
      'platform_private.reserve_core false false false false | true search_path="",lock_timeout=6s',
      // Run inside hold_order() and reserve_order(), under their timeout.
      'platform_private.reserve_existing false false false false | true search_path=""',
      'platform_private.settle_order_hold false false false false | true search_path=""',
      'platform_private.store_charges false false false false | true search_path=""',
    ]);
  });

  it("Phase 2's four booking functions are gone from the platform schema, under any signature", () => {
    expect(
      lines(`
        select count(*) from pg_proc p
        where p.pronamespace = 'platform'::regnamespace
          and p.proname in ('reserve', 'confirm_hold', 'cancel_reservation', 'assign_units');
      `),
    ).toEqual(["0"]);
  });

  it("no order is committed without its number: the trigger is a constraint trigger, checked at commit", () => {
    expect(
      lines(`
        select t.tgname || ' ' || t.tgrelid::regclass || ' ' || t.tgfoid::regproc
          || ' ' || t.tgdeferrable || ' ' || t.tginitdeferred
        from pg_trigger t where t.tgname = 'orders_require_number';
      `),
    ).toEqual([
      "orders_require_number platform.orders platform_private.orders_require_number true true",
    ]);
  });
});

describe("stage 12: customer_completed_rentals()", () => {
  it("members and the server may call it, never a signed-out visitor or PUBLIC; it runs as its owner with the search path pinned, and the private count stays closed", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
        || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'platform' and p.proname = 'customer_completed_rentals')
         or (n.nspname = 'platform_private' and p.proname = 'completed_rentals')
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      // The wrapper: checks the caller and the customer inside (read_role()).
      'platform.customer_completed_rentals false true true false | true s search_path=""',
      // The count it wraps: as stage 7 left it, granted to nobody.
      'platform_private.completed_rentals false false false false | true s search_path=""',
    ]);
  });

  it("case 5: took_returning_discount() is granted to nobody; swap_order_coupon() keeps stage 5's grants and lock timeout", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
        || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'platform' and p.proname = 'swap_order_coupon')
         or (n.nspname = 'platform_private' and p.proname = 'took_returning_discount')
      order by 1;
    `);
    expect(rows).toEqual([
      `platform.swap_order_coupon false ${priceWriterMember} true false | true v search_path="",lock_timeout=6s`,
      'platform_private.took_returning_discount false false false false | true s search_path=""',
    ]);
  });
});

describe("Neon step 4.2: Better Auth's tables and the three user functions (20261221000100)", () => {
  it("Better Auth's four tables, in schema better_auth: no right for a signed-in person, a signed-out visitor, the service role or PUBLIC, on the schema or a table", () => {
    const rows = lines(`
      select c.relname || ' '
        || has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate, references, trigger') || ' '
        || has_table_privilege('authenticated', c.oid, 'select, insert, update, delete, truncate, references, trigger') || ' '
        || has_table_privilege('service_role', c.oid, 'select, insert, update, delete, truncate, references, trigger') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(c.relacl) a), false)
      from pg_class c
      where c.relnamespace = 'better_auth'::regnamespace and c.relkind = 'r'
      order by c.relname collate "C";
    `);
    expect(rows).toEqual([
      // table, anon, authenticated, service_role, PUBLIC
      "account false false false false",
      "session false false false false",
      "user false false false false",
      "verification false false false false",
    ]);
    expect(
      lines(`
        select r || ' ' || has_schema_privilege(r, 'better_auth', 'usage') || ' ' || has_schema_privilege(r, 'better_auth', 'create')
        from unnest(array['anon', 'authenticated', 'service_role']) r order by r;
      `),
    ).toEqual([
      "anon false false",
      "authenticated false false",
      "service_role false false",
    ]);
  });

  it("link_user(), disable_user(), enable_user(), wipe_user(), user_disabled() and sync_admin_role() are granted to nobody here (on the new stack Better Auth's login role holds link_user(), user_disabled() and sync_admin_role(), from the Neon-only steps), and the trigger function link_session() to nobody at all; each runs as its owner with the search path pinned (the writers with the 6-second lock timeout)", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'platform_private'
        and p.proname in ('link_user', 'disable_user', 'enable_user', 'wipe_user', 'user_disabled', 'link_session', 'sync_admin_role')
      order by p.proname collate "C";
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, config
      'platform_private.disable_user false false false false | true search_path="",lock_timeout=6s',
      'platform_private.enable_user false false false false | true search_path="",lock_timeout=6s',
      'platform_private.link_session false false false false | true search_path="",lock_timeout=6s',
      'platform_private.link_user false false false false | true search_path="",lock_timeout=6s',
      'platform_private.sync_admin_role false false false false | true search_path="",lock_timeout=6s',
      'platform_private.user_disabled false false false false | true search_path=""',
      'platform_private.wipe_user false false false false | true search_path="",lock_timeout=6s',
    ]);
  });
});

describe("Neon step 5.1: public.request_settings() (20261224000100)", () => {
  it("anon, authenticated and service_role may execute it, by name; PUBLIC may not; it runs as its owner with the search path and lock timeout pinned, and is stable", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
        || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'public' and p.proname = 'request_settings'
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      'public.request_settings true true true false | true s search_path="",lock_timeout=6s',
    ]);
  });

  it.runIf(NEW_STACK)("platform_server and better_auth_login may not: neither holds USAGE on public (new stack)", () => {
    expect(
      lines(`
        select r || ' ' || has_schema_privilege(r, 'public', 'usage') || ' '
          || has_function_privilege(r, 'public.request_settings()', 'execute')
        from unnest(array['better_auth_login', 'platform_server']) r order by r;
      `),
    ).toEqual(["better_auth_login false false", "platform_server false false"]);
  });
});

describe("fleet care 1: the odometer readings log (20270101001100)", () => {
  it("odometer_readings: members and the server read (the policy decides who) and write nothing; signed-out visitors and PUBLIC get nothing; its sequence is nobody's", () => {
    expect(
      lines(`
        select r || ' ' || coalesce(string_agg(p, ',' order by p)
          filter (where has_table_privilege(r, 'platform.odometer_readings', p)), 'none')
        from unnest(array['anon', 'authenticated', 'service_role']) r,
             unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
        group by r order by r;
        select 'PUBLIC ' || coalesce((select bool_or(a.grantee = 0) from aclexplode(c.relacl) a), false)
        from pg_class c where c.oid = 'platform.odometer_readings'::regclass;
        select 'sequence ' || r || ' '
          || has_sequence_privilege(r, 'platform.odometer_readings_seq_seq', 'usage, select, update')
        from unnest(array['anon', 'authenticated', 'service_role']) r order by r;
      `),
    ).toEqual([
      "anon none",
      "authenticated select",
      "service_role select",
      "PUBLIC false",
      "sequence anon false",
      "sequence authenticated false",
      "sequence service_role false",
    ]);
  });

  it("row level security is on, with one policy: owners, managers, staff and mechanics of the shop read, through the helper and not auth.uid()", () => {
    expect(
      lines(`
        select c.relrowsecurity || ' ' || c.relforcerowsecurity
        from pg_class c where c.oid = 'platform.odometer_readings'::regclass;
        select p.polname || ' | ' || p.polcmd::text || ' | ' || p.polroles::regrole[]::text
          || ' | ' || pg_get_expr(p.polqual, p.polrelid)
        from pg_policy p where p.polrelid = 'platform.odometer_readings'::regclass order by 1;
      `),
    ).toEqual([
      "true false",
      "Shop staff read odometer readings | r | {authenticated} | (tenant_id = ANY (( SELECT platform_private.my_tenant_ids('{owner,manager,staff,mechanic}'::platform.platform_role[]) AS my_tenant_ids)::uuid[]))",
    ]);
  });

  it("record_odometer() is members' and the server's; the writer and the two trigger functions are granted to nobody; each has its search path pinned, and the two that wait for the unit's row the 6-second lock timeout; move_unit() and units_guard() are as they were", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
        || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'platform' and p.proname in ('record_odometer', 'move_unit'))
         or (n.nspname = 'platform_private' and p.proname in (
           'write_odometer', 'units_first_reading', 'odometer_readings_guard', 'units_guard'))
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      'platform.move_unit false true true false | true v search_path="",lock_timeout=6s',
      'platform.record_odometer false true true false | true v search_path="",lock_timeout=6s',
      // A trigger fires without EXECUTE on its function.
      'platform_private.odometer_readings_guard false false false false | false v search_path=""',
      'platform_private.units_first_reading false false false false | true v search_path=""',
      'platform_private.units_guard false false false false | true v search_path=""',
      // The one writer: reached only through record_odometer() and move_unit().
      'platform_private.write_odometer false false false false | true v search_path="",lock_timeout=6s',
    ]);
  });
});

describe("fleet care 4: tasks, schedules, jobs (20270101001200)", () => {
  const TABLES = [
    "maintenance_job_tasks",
    "maintenance_jobs",
    "service_schedules",
    "service_tasks",
  ];

  it("the four tables: members and the server read (the policy decides who) and write nothing; signed-out visitors and PUBLIC get nothing; the three new settings are no column a member may update", () => {
    expect(
      lines(`
        select t || ' ' || r || ' ' || coalesce(string_agg(p, ',' order by p)
          filter (where has_table_privilege(r, 'platform.' || t, p)), 'none')
        from unnest(array['${TABLES.join("', '")}']) t,
             unnest(array['anon', 'authenticated', 'service_role']) r,
             unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
        group by t, r order by t, r;
        select c.relname || ' PUBLIC ' || coalesce((select bool_or(a.grantee = 0) from aclexplode(c.relacl) a), false)
        from pg_class c
        where c.relnamespace = 'platform'::regnamespace and c.relname in ('${TABLES.join("', '")}')
        order by 1;
        select 'tenants.' || col || ' ' || r || ' ' || has_column_privilege(r, 'platform.tenants', col, 'update')
        from unnest(array['track_maintenance_costs', 'service_warn_km', 'service_warn_days']) col,
             unnest(array['anon', 'authenticated']) r
        order by 1;
      `),
    ).toEqual([
      ...TABLES.flatMap((t) => [
        `${t} anon none`,
        `${t} authenticated select`,
        `${t} service_role select`,
      ]),
      ...TABLES.map((t) => `${t} PUBLIC false`),
      "tenants.service_warn_days anon false",
      "tenants.service_warn_days authenticated false",
      "tenants.service_warn_km anon false",
      "tenants.service_warn_km authenticated false",
      "tenants.track_maintenance_costs anon false",
      "tenants.track_maintenance_costs authenticated false",
    ]);
  });

  it("row level security is on for each, with one policy: owners, managers, staff and mechanics of the shop read, through the helpers and not auth.uid()", () => {
    const rows = lines(`
      select c.relname || ' ' || c.relrowsecurity || ' ' || c.relforcerowsecurity
        || ' ' || (select count(*) from pg_policy p where p.polrelid = c.oid)
      from pg_class c
      where c.relnamespace = 'platform'::regnamespace and c.relname in ('${TABLES.join("', '")}')
      order by 1;
      select p.polname || ' | ' || p.polcmd::text || ' | ' || p.polroles::regrole[]::text
        || ' | ' || pg_get_expr(p.polqual, p.polrelid)
      from pg_policy p join pg_class c on c.oid = p.polrelid
      where c.relnamespace = 'platform'::regnamespace and c.relname in ('${TABLES.join("', '")}')
      order by c.relname;
      select 'care_roles read ' || array_to_string(platform_private.care_roles('read'), ',');
    `);
    const using =
      "(tenant_id = ANY (( SELECT platform_private.my_tenant_ids(platform_private.care_roles('read'::text)) AS my_tenant_ids)::uuid[]))";
    expect(rows).toEqual([
      ...TABLES.map((t) => `${t} true false 1`),
      `Shop staff read maintenance job tasks | r | {authenticated} | ${using}`,
      `Shop staff read maintenance jobs | r | {authenticated} | ${using}`,
      `Shop staff read service schedules | r | {authenticated} | ${using}`,
      `Shop staff read service tasks | r | {authenticated} | ${using}`,
      "care_roles read owner,manager,staff,mechanic",
    ]);
    for (const row of rows) expect(row).not.toMatch(/auth\.uid|auth\.role/);
  });

  it("the 14 new functions: the five callable ones are members' and the server's, care_roles() is members' only, the eight trigger functions are nobody's; each has its search path pinned and the 6-second lock timeout", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
        || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'platform' and p.proname in (
           'set_last_done', 'save_service_task', 'save_service_schedule',
           'save_fleet_care_settings', 'service_basis'))
         or (n.nspname = 'platform_private' and p.proname in (
           'care_roles', 'service_tasks_guard', 'service_schedules_guard',
           'maintenance_jobs_guard', 'maintenance_job_tasks_fill',
           'maintenance_jobs_copy_done', 'tenants_add_service_tasks',
           'odometer_readings_no_delete', 'odometer_readings_no_truncate'))
      order by 1;
    `);
    const config = 'search_path="",lock_timeout=6s';
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      `platform.save_fleet_care_settings false true true false | true v ${config}`,
      `platform.save_service_schedule false true true false | true v ${config}`,
      `platform.save_service_task false true true false | true v ${config}`,
      // And a plan made for every call (20270101001550).
      `platform.service_basis false true true false | true s ${config},plan_cache_mode=force_custom_plan`,
      `platform.set_last_done false true true false | true v ${config}`,
      // The policies call it as the member reading.
      `platform_private.care_roles false true false false | false i ${config}`,
      // A trigger fires without EXECUTE on its function.
      `platform_private.maintenance_job_tasks_fill false false false false | true v ${config}`,
      `platform_private.maintenance_jobs_copy_done false false false false | true v ${config}`,
      `platform_private.maintenance_jobs_guard false false false false | true v ${config}`,
      `platform_private.odometer_readings_no_delete false false false false | true v ${config}`,
      `platform_private.odometer_readings_no_truncate false false false false | true v ${config}`,
      `platform_private.service_schedules_guard false false false false | true v ${config}`,
      `platform_private.service_tasks_guard false false false false | true v ${config}`,
      `platform_private.tenants_add_service_tasks false false false false | true v ${config}`,
    ]);
  });
});

describe("fleet care 5a: job costs, renewals and the reminder queue (20270101002100)", () => {
  it("maintenance_job_costs: members and the server read (the policy decides who) and write nothing; signed-out visitors and PUBLIC get nothing; one policy, through job_cost_tenant_ids()", () => {
    expect(
      lines(`
        select r || ' ' || coalesce(string_agg(p, ',' order by p)
          filter (where has_table_privilege(r, 'platform.maintenance_job_costs', p)), 'none')
        from unnest(array['anon', 'authenticated', 'service_role']) r,
             unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
        group by r order by r;
        select 'PUBLIC ' || coalesce((select bool_or(a.grantee = 0) from aclexplode(c.relacl) a), false)
          || ' rls ' || c.relrowsecurity
        from pg_class c where c.oid = 'platform.maintenance_job_costs'::regclass;
        select p.polname || ' | ' || p.polcmd::text || ' | ' || p.polroles::regrole[]::text
          || ' | ' || pg_get_expr(p.polqual, p.polrelid)
        from pg_policy p where p.polrelid = 'platform.maintenance_job_costs'::regclass;
      `),
    ).toEqual([
      "anon none",
      "authenticated select",
      "service_role select",
      "PUBLIC false rls true",
      "Those who may see job costs read them | r | {authenticated} | (tenant_id = ANY (( SELECT platform_private.job_cost_tenant_ids() AS job_cost_tenant_ids)::uuid[]))",
    ]);
  });

  it("its functions: who may call each, whose rights it runs with, its search path and lock timeout", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
        || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'platform' and p.proname in (
           'update_renewal', 'save_staff_permissions'))
         or (n.nspname = 'platform_private' and p.proname in (
           'job_cost_tenant_ids', 'maintenance_job_costs_guard', 'renewal_message_key',
           'unit_renewals_cancel_messages', 'queue_renewal_notifications', 'staff_may'))
      order by 1;
    `);
    const config = 'search_path="",lock_timeout=6s';
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      `platform.save_staff_permissions false true false false | true v ${config}`,
      // As its caller: the renewals' own policies apply.
      `platform.update_renewal false true false false | false v ${config}`,
      // The policy calls it as the member reading.
      `platform_private.job_cost_tenant_ids false true false false | true s ${config}`,
      `platform_private.maintenance_job_costs_guard false false false false | true v ${config}`,
      // From cron: no lock timeout, as before.
      'platform_private.queue_renewal_notifications false false true false | true v search_path=""',
      `platform_private.renewal_message_key false false false false | false s ${config}`,
      'platform_private.staff_may false true false false | true s search_path=""',
      `platform_private.unit_renewals_cancel_messages false false false false | true v ${config}`,
    ]);
  });
});

describe("fleet care 5b PR 1: the job functions (20270101002500)", () => {
  it("who may call each, whose rights it runs with, its search path, lock timeout and plan setting", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
        || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'platform' and p.proname in (
           'open_job', 'close_job', 'log_job', 'void_job', 'open_jobs'))
         or (n.nspname = 'platform_private' and p.proname in (
           'check_job', 'job_cost_refusal', 'local_day_end', 'job_reading',
           'job_hold_start', 'end_job_hold', 'write_job_parts'))
      order by 1;
    `);
    const config = 'search_path="",lock_timeout=6s';
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      `platform.close_job false true false false | true v ${config}`,
      `platform.log_job false true false false | true v ${config}`,
      `platform.open_job false true false false | true v ${config}`,
      // The read: the server may ask too, and a plan is made for every call.
      `platform.open_jobs false true true false | true s ${config},plan_cache_mode=force_custom_plan`,
      `platform.void_job false true false false | true v ${config}`,
      // The seven helpers: nobody but the functions above.
      `platform_private.check_job false false false false | true i ${config}`,
      `platform_private.end_job_hold false false false false | true v ${config}`,
      `platform_private.job_cost_refusal false false false false | true s ${config}`,
      `platform_private.job_hold_start false false false false | true v ${config}`,
      `platform_private.job_reading false false false false | true v ${config}`,
      `platform_private.local_day_end false false false false | true s ${config}`,
      `platform_private.write_job_parts false false false false | true v ${config}`,
    ]);
  });
});

describe("fleet care 5b PR 2: save_job() (20270101002550)", () => {
  it("who may call it, whose rights it runs with, its search path and lock timeout", () => {
    expect(
      lines(`
        select n.nspname || '.' || p.proname || ' '
          || has_function_privilege('anon', p.oid, 'execute') || ' '
          || has_function_privilege('authenticated', p.oid, 'execute') || ' '
          || has_function_privilege('service_role', p.oid, 'execute') || ' '
          || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
          || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
          || coalesce(array_to_string(p.proconfig, ','), 'none')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.proname = 'save_job';
      `),
    ).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      'platform.save_job false true false false | true v search_path="",lock_timeout=6s',
    ]);
  });
});

describe("cash close 1: the tables and cash paid out (20270101001500)", () => {
  it("cash_expenses, cash_closes and cash_close_items: members and the server read (the policy decides who) and write nothing; signed-out visitors and PUBLIC get nothing", () => {
    expect(
      lines(`
        select t || ' ' || r || ' ' || coalesce(string_agg(p, ',' order by p)
          filter (where has_table_privilege(r, 'platform.' || t, p)), 'none')
        from unnest(array['cash_close_items', 'cash_closes', 'cash_expenses']) t,
             unnest(array['anon', 'authenticated', 'service_role']) r,
             unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
        group by t, r order by t, r;
        select c.relname || ' PUBLIC '
          || coalesce((select bool_or(a.grantee = 0) from aclexplode(c.relacl) a), false)
        from pg_class c
        where c.oid in ('platform.cash_close_items'::regclass, 'platform.cash_closes'::regclass,
          'platform.cash_expenses'::regclass)
        order by 1;
      `),
    ).toEqual([
      "cash_close_items anon none",
      "cash_close_items authenticated select",
      "cash_close_items service_role select",
      "cash_closes anon none",
      "cash_closes authenticated select",
      "cash_closes service_role select",
      "cash_expenses anon none",
      "cash_expenses authenticated select",
      "cash_expenses service_role select",
      "cash_close_items PUBLIC false",
      "cash_closes PUBLIC false",
      "cash_expenses PUBLIC false",
    ]);
  });

  it("row level security is on, with one policy each: owners, managers and staff of the shop read, through cash_roles('read') and the helper, not auth.uid()", () => {
    expect(
      lines(`
        select c.relname || ' ' || c.relrowsecurity || ' ' || c.relforcerowsecurity
        from pg_class c
        where c.oid in ('platform.cash_close_items'::regclass, 'platform.cash_closes'::regclass,
          'platform.cash_expenses'::regclass)
        order by 1;
        select p.polrelid::regclass::text || ' | ' || p.polname || ' | ' || p.polcmd::text
          || ' | ' || p.polroles::regrole[]::text || ' | ' || pg_get_expr(p.polqual, p.polrelid)
        from pg_policy p
        where p.polrelid in ('platform.cash_close_items'::regclass,
          'platform.cash_closes'::regclass, 'platform.cash_expenses'::regclass)
        order by 1;
      `),
    ).toEqual([
      "cash_close_items true false",
      "cash_closes true false",
      "cash_expenses true false",
      "platform.cash_close_items | Owners, managers and staff read cash close items | r | {authenticated} | (tenant_id = ANY (( SELECT platform_private.my_tenant_ids(platform_private.cash_roles('read'::text)) AS my_tenant_ids)::uuid[]))",
      "platform.cash_closes | Owners, managers and staff read cash closes | r | {authenticated} | (tenant_id = ANY (( SELECT platform_private.my_tenant_ids(platform_private.cash_roles('read'::text)) AS my_tenant_ids)::uuid[]))",
      "platform.cash_expenses | Owners, managers and staff read cash expenses | r | {authenticated} | (tenant_id = ANY (( SELECT platform_private.my_tenant_ids(platform_private.cash_roles('read'::text)) AS my_tenant_ids)::uuid[]))",
    ]);
  });

  it("record_cash_expense() and void_cash_expense() are members' only (the server has no user to record as); cash_roles() is members' for the read policies; the day, the place, the movements and the three guards are granted to nobody; each has its search path pinned, and the two that write the 6-second lock timeout", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
        || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'platform' and p.proname in ('record_cash_expense', 'void_cash_expense'))
         or (n.nspname = 'platform_private' and p.proname in (
           'cash_roles', 'cash_business_date', 'cash_location', 'cash_moves',
           'cash_expenses_guard', 'cash_closes_guard', 'cash_close_items_guard'))
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      'platform.record_cash_expense false true false false | true v search_path="",lock_timeout=6s',
      'platform.void_cash_expense false true false false | true v search_path="",lock_timeout=6s',
      // The one place a movement gets its day: stable, never immutable.
      'platform_private.cash_business_date false false false false | false s search_path=""',
      // A trigger fires without EXECUTE on its function.
      'platform_private.cash_close_items_guard false false false false | true v search_path=""',
      'platform_private.cash_closes_guard false false false false | true v search_path=""',
      'platform_private.cash_expenses_guard false false false false | true v search_path=""',
      'platform_private.cash_location false false false false | true s search_path=""',
      'platform_private.cash_moves false false false false | true s search_path=""',
      // The read policies call it as the reader.
      'platform_private.cash_roles false true false false | false i search_path=""',
    ]);
  });
});

/**
 * Customer profiles, PR 1 (20270101001600): the flag, the four reads, the
 * guard and the two helpers. No new table: platform.customers keeps its one
 * select policy and no right for a signed-in person to write it.
 */
describe("customer profiles: the flag, the four reads, the guard and the helpers", () => {
  it("the flag is owners' and managers' call (checked inside), not the server's, with the 6-second lock timeout; the four reads are members' and the server's and stable; the guard and phone_digits() are granted to nobody; the tags helper only to the server, which writes the table; every one is closed to signed-out visitors and to PUBLIC and runs as its owner with the search path pinned", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
        || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'platform' and p.proname in (
          'set_customer_flag', 'customer_list', 'customer_view', 'customer_orders',
          'customer_duplicates', 'save_customer'))
         or (n.nspname = 'platform_private' and p.proname in (
           'customers_guard', 'customers_audit', 'phone_digits', 'customer_tags_valid'))
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      'platform.customer_duplicates false true true false | true s search_path=""',
      // A plan for the filters sent, every time, as order_list() has it.
      'platform.customer_list false true true false | true s search_path="",plan_cache_mode=force_custom_plan',
      'platform.customer_orders false true true false | true s search_path=""',
      'platform.customer_view false true true false | true s search_path=""',
      // Re-created with the new fields; grants and timeout as before.
      'platform.save_customer false true false false | true v search_path="",lock_timeout=6s',
      // Owners and managers (checked inside). Not the server's.
      'platform.set_customer_flag false true false false | true v search_path="",lock_timeout=6s',
      // In a check on customers, so every writer of a row evaluates it.
      'platform_private.customer_tags_valid false false true false | true i search_path=""',
      // Trigger functions: nobody calls them.
      'platform_private.customers_audit false false false false | true v search_path=""',
      'platform_private.customers_guard false false false false | true v search_path=""',
      // Called only by the reads, which run as their owner.
      'platform_private.phone_digits false false false false | true i search_path=""',
    ]);
  });

  it("customers still has row level security with its one select policy; a signed-in person has no right to write it, a signed-out visitor none at all", () => {
    const rows = lines(`
      select c.relrowsecurity || ' ' || (select count(*) from pg_policy p where p.polrelid = c.oid)
        || ' ' || has_table_privilege('authenticated', c.oid, 'select')
        || ' ' || has_table_privilege('authenticated', c.oid, 'insert, update, delete, truncate')
        || ' ' || has_table_privilege('anon', c.oid, 'select, insert, update, delete, truncate')
        || ' ' || has_table_privilege('service_role', c.oid, 'truncate')
      from pg_class c where c.oid = 'platform.customers'::regclass;
    `);
    expect(rows).toEqual(["true 1 true false false false"]);
  });
});

/** Customer profiles, PR 3 (20270101002400): the money of a customer's orders, read at once. */
describe("customer profiles: the money behind the totals", () => {
  it("customer_order_money() is granted to nobody, the server included: only customer_view() calls it, after it has checked the caller; it is stable and runs as its owner with the search path pinned", () => {
    expect(
      lines(`
        select has_function_privilege('anon', p.oid, 'execute') || ' '
          || has_function_privilege('authenticated', p.oid, 'execute') || ' '
          || has_function_privilege('service_role', p.oid, 'execute') || ' '
          || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
          || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
          || coalesce(array_to_string(p.proconfig, ','), 'none')
        from pg_proc p
        where p.oid = 'platform_private.customer_order_money(uuid,uuid)'::regprocedure;
      `),
    ).toEqual(['false false false false | true s search_path=""']);
  });
});

describe("customer merge (20270101002700)", () => {
  it("the merge is owners' and managers' call (checked inside), not the server's, with the 6-second lock timeout; the three guards are granted to nobody; every one is closed to signed-out visitors and to PUBLIC, volatile, and runs as its owner with the search path pinned", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
        || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'platform' and p.proname = 'merge_customers')
         or (n.nspname = 'platform_private' and p.proname in (
           'orders_customer_guard', 'rentals_customer_guard', 'coupon_redemptions_customer_guard'))
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      'platform.merge_customers false true false false | true v search_path="",lock_timeout=6s',
      'platform_private.coupon_redemptions_customer_guard false false false false | true v search_path=""',
      'platform_private.orders_customer_guard false false false false | true v search_path=""',
      'platform_private.rentals_customer_guard false false false false | true v search_path=""',
    ]);
  });
});

describe("customer delete (20270101002900)", () => {
  it("the delete is the owner's call (checked inside), not the server's, with the 6-second lock timeout, volatile, as its owner; the history's guard is still nobody's to call and runs as whoever writes; both have the search path pinned", () => {
    expect(
      lines(`
        select n.nspname || '.' || p.proname || ' '
          || has_function_privilege('anon', p.oid, 'execute') || ' '
          || has_function_privilege('authenticated', p.oid, 'execute') || ' '
          || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
          || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
          || coalesce(array_to_string(p.proconfig, ','), 'none')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where (n.nspname, p.proname) in (('platform', 'anonymise_customer'), ('platform_private', 'audit_events_keep'))
        order by 1;`),
    ).toEqual([
      // name, anon, authenticated, PUBLIC | runs as owner, volatility, config
      'platform.anonymise_customer false true false | true v search_path="",lock_timeout=6s',
      'platform_private.audit_events_keep false false false | false v search_path=""',
    ]);
    expect(
      lines("select has_function_privilege('service_role', 'platform.anonymise_customer(uuid,jsonb)', 'execute');"),
    ).toEqual(["f"]);
  });
});

describe("cash collected (20270101001900)", () => {
  it("cash_collections: members and the server read (the policy decides who) and write nothing; signed-out visitors and PUBLIC get nothing; row level security is on, with the cash tables' one policy", () => {
    expect(
      lines(`
        select r || ' ' || coalesce(string_agg(p, ',' order by p)
          filter (where has_table_privilege(r, 'platform.cash_collections', p)), 'none')
        from unnest(array['anon', 'authenticated', 'service_role']) r,
             unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
        group by r order by r;
        select 'PUBLIC ' || coalesce((select bool_or(a.grantee = 0) from aclexplode(c.relacl) a), false)
          || ' | ' || c.relrowsecurity || ' ' || c.relforcerowsecurity
        from pg_class c where c.oid = 'platform.cash_collections'::regclass;
        select p.polname || ' | ' || p.polcmd::text || ' | ' || p.polroles::regrole[]::text
          || ' | ' || pg_get_expr(p.polqual, p.polrelid)
        from pg_policy p where p.polrelid = 'platform.cash_collections'::regclass;
      `),
    ).toEqual([
      "anon none",
      "authenticated select",
      "service_role select",
      "PUBLIC false | true false",
      "Owners, managers and staff read cash collections | r | {authenticated} | (tenant_id = ANY (( SELECT platform_private.my_tenant_ids(platform_private.cash_roles('read'::text)) AS my_tenant_ids)::uuid[]))",
    ]);
  });

  it("record_cash_collection() and void_cash_collection() are members' only, with the 6-second lock timeout; the guard is granted to nobody; each runs as its owner with its search path pinned", () => {
    expect(
      lines(`
        select n.nspname || '.' || p.proname || ' '
          || has_function_privilege('anon', p.oid, 'execute') || ' '
          || has_function_privilege('authenticated', p.oid, 'execute') || ' '
          || has_function_privilege('service_role', p.oid, 'execute') || ' '
          || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
          || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
          || coalesce(array_to_string(p.proconfig, ','), 'none')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.proname in ('record_cash_collection', 'void_cash_collection', 'cash_collections_guard')
        order by 1;
      `),
    ).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      'platform.record_cash_collection false true false false | true v search_path="",lock_timeout=6s',
      'platform.void_cash_collection false true false false | true v search_path="",lock_timeout=6s',
      'platform_private.cash_collections_guard false false false false | true v search_path=""',
    ]);
  });
});

describe("cash close 2: the close (20270101001700)", () => {
  it("cash_close_preview(), close_cash() and reopen_cash_close() are members' only; each runs as its owner with its search path pinned; the preview is stable (it can write nothing), the two that write have the 6-second lock timeout", () => {
    expect(
      lines(`
        select p.proname || ' '
          || has_function_privilege('anon', p.oid, 'execute') || ' '
          || has_function_privilege('authenticated', p.oid, 'execute') || ' '
          || has_function_privilege('service_role', p.oid, 'execute') || ' '
          || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
          || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
          || coalesce(array_to_string(p.proconfig, ','), 'none')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'platform'
          and p.proname in ('cash_close_preview', 'close_cash', 'reopen_cash_close')
        order by 1;
      `),
    ).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      'cash_close_preview false true false false | true s search_path=""',
      'close_cash false true false false | true v search_path="",lock_timeout=6s',
      'reopen_cash_close false true false false | true v search_path="",lock_timeout=6s',
    ]);
  });
});

describe("check-out 1: the hand-over records (20270101001800)", () => {
  it("inspections: members and the server read (the policy decides who) and write nothing; signed-out visitors and PUBLIC get nothing; its sequence is nobody's", () => {
    expect(
      lines(`
        select r || ' ' || coalesce(string_agg(p, ',' order by p)
          filter (where has_table_privilege(r, 'platform.inspections', p)), 'none')
        from unnest(array['anon', 'authenticated', 'service_role']) r,
             unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
        group by r order by r;
        select 'PUBLIC ' || coalesce((select bool_or(a.grantee = 0) from aclexplode(c.relacl) a), false)
        from pg_class c where c.oid = 'platform.inspections'::regclass;
        select 'sequence ' || r || ' '
          || has_sequence_privilege(r, 'platform.inspections_seq_seq', 'usage, select, update')
        from unnest(array['anon', 'authenticated', 'service_role']) r order by r;
      `),
    ).toEqual([
      "anon none",
      "authenticated select",
      "service_role select",
      "PUBLIC false",
      "sequence anon false",
      "sequence authenticated false",
      "sequence service_role false",
    ]);
  });

  it.runIf(NEW_STACK)("platform_server and better_auth_login get nothing on it (new stack)", () => {
    expect(
      lines(`
        select r || ' ' || has_table_privilege(r, 'platform.inspections',
          'select, insert, update, delete, truncate, references, trigger')
        from unnest(array['better_auth_login', 'platform_server']) r order by r;
      `),
    ).toEqual(["better_auth_login false", "platform_server false"]);
  });

  it("row level security is on, with one policy: owners, managers, staff and mechanics of the shop read, through the helper and not auth.uid()", () => {
    expect(
      lines(`
        select c.relrowsecurity || ' ' || c.relforcerowsecurity
        from pg_class c where c.oid = 'platform.inspections'::regclass;
        select p.polname || ' | ' || p.polcmd::text || ' | ' || p.polroles::regrole[]::text
          || ' | ' || pg_get_expr(p.polqual, p.polrelid)
        from pg_policy p where p.polrelid = 'platform.inspections'::regclass order by 1;
      `),
    ).toEqual([
      "true false",
      "Shop staff read inspections | r | {authenticated} | (tenant_id = ANY (( SELECT platform_private.my_tenant_ids('{owner,manager,staff,mechanic}'::platform.platform_role[]) AS my_tenant_ids)::uuid[]))",
    ]);
  });

  it("the three new functions are nobody's; the four re-created ones keep their callers; each has its search path pinned and the 6-second lock timeout", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
        || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'platform' and p.proname in (
           'pick_up', 'revert_pickup', 'return_rental', 'revert_return'))
         or (n.nspname = 'platform_private' and p.proname in (
           'inspections_guard', 'check_request', 'write_checks'))
      order by 1;
    `);
    const config = 'search_path="",lock_timeout=6s';
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      `platform.pick_up false true true false | true v ${config}`,
      // A price writer: on the new stack platform_server's, not the member's.
      `platform.return_rental false ${priceWriterMember} true false | true v ${config}`,
      `platform.revert_pickup false true false false | true v ${config}`,
      `platform.revert_return false true false false | true v ${config}`,
      `platform_private.check_request false false false false | false i ${config}`,
      // A trigger fires without EXECUTE on its function.
      `platform_private.inspections_guard false false false false | true v ${config}`,
      `platform_private.write_checks false false false false | true v ${config}`,
    ]);
  });

  it("check-out PR 3: Swap and Return early keep their callers, Correct reading is a member's, lower_reading() is nobody's", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
        || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where (n.nspname = 'platform' and p.proname in (
           'correct_check', 'return_early', 'swap_rental_unit'))
         or (n.nspname = 'platform_private' and p.proname = 'lower_reading')
      order by 1;
    `);
    const config = 'search_path="",lock_timeout=6s';
    expect(rows).toEqual([
      `platform.correct_check false true false false | true v ${config}`,
      `platform.return_early false ${priceWriterMember} true false | true v ${config}`,
      `platform.swap_rental_unit false ${priceWriterMember} true false | true v ${config}`,
      `platform_private.lower_reading false false false false | true s ${config}`,
    ]);
  });
});

describe("team invites 1: the table and its functions", () => {
  it("team_invitations: nobody signed in or out has any right, the server reads; row level security is on with one policy that shows no row", () => {
    expect(
      lines(`
        select r || ' ' || coalesce(string_agg(p, ',' order by p)
          filter (where has_table_privilege(r, 'platform.team_invitations', p)), 'none')
        from unnest(array['anon', 'authenticated', 'service_role']) r,
             unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
        group by r order by r;
        select 'PUBLIC ' || coalesce(bool_or(a.grantee = 0), false)
        from pg_class c, aclexplode(c.relacl) a where c.oid = 'platform.team_invitations'::regclass;
        select c.relrowsecurity || ' | ' || p.polname || ' | ' || p.polcmd::text || ' | '
          || p.polroles::regrole[]::text || ' | ' || pg_get_expr(p.polqual, p.polrelid)
        from pg_class c join pg_policy p on p.polrelid = c.oid
        where c.oid = 'platform.team_invitations'::regclass;
      `),
    ).toEqual([
      "anon none",
      "authenticated none",
      "service_role select",
      "PUBLIC false",
      "true | No signed-in user reads team invitations | r | {authenticated} | false",
    ]);
  });

  it("the five functions are a signed-in person's alone (each checks the caller); the rules, the state and the job are granted to nobody; every search path is pinned, and all but the rules have the 6-second lock timeout", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
        || coalesce(array_to_string(p.proconfig, ','), 'none')
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('platform', 'platform_private')
        and (p.proname like '%team_invitation%' or p.proname in ('can_give_role', 'team_person_label'))
      order by 1;
    `);
    expect(rows).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      'platform.accept_team_invitation false true false false | true v search_path="",lock_timeout=6s',
      // Volatile though it writes nothing: only so can it refuse a GET, where
      // the token would stand in the address (a stable one runs read-only by POST too).
      'platform.check_team_invitation false true false false | true v search_path="",lock_timeout=6s',
      'platform.create_team_invitation false true false false | true v search_path="",lock_timeout=6s',
      'platform.list_team_invitations false true false false | true s search_path="",lock_timeout=6s',
      'platform.withdraw_team_invitation false true false false | true v search_path="",lock_timeout=6s',
      'platform_private.can_give_role false false false false | false i search_path=""',
      'platform_private.clear_team_invitation_notes false false false false | true v search_path="",lock_timeout=6s',
      'platform_private.team_invitation_expiry false false false false | false s search_path=""',
      'platform_private.team_invitation_state false false false false | true s search_path=""',
      'platform_private.team_person_label false false false false | true s search_path=""',
    ]);
  });
});

describe("extra charges typed by staff (20270101002950)", () => {
  it("staff_charges: members and the server read (the policy decides who) and write nothing; signed-out visitors and PUBLIC get nothing; row level security is on, with one policy", () => {
    expect(
      lines(`
        select r || ' ' || coalesce(string_agg(p, ',' order by p)
          filter (where has_table_privilege(r, 'platform.staff_charges', p)), 'none')
        from unnest(array['anon', 'authenticated', 'service_role']) r,
          unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
        group by r order by r;
        select 'PUBLIC ' || coalesce((select bool_or(a.grantee = 0) from aclexplode(c.relacl) a), false)
          || ' | ' || c.relrowsecurity || ' ' || c.relforcerowsecurity
        from pg_class c where c.oid = 'platform.staff_charges'::regclass;
        select p.polname || ' | ' || p.polcmd::text || ' | ' || p.polroles::regrole[]::text
          || ' | ' || pg_get_expr(p.polqual, p.polrelid)
        from pg_policy p where p.polrelid = 'platform.staff_charges'::regclass;
      `),
    ).toEqual([
      "anon none",
      "authenticated select",
      "service_role select",
      "PUBLIC false | true false",
      "Owners, managers and staff read staff charges | r | {authenticated} | (tenant_id = ANY (( SELECT platform_private.my_tenant_ids(platform_private.staff_charge_roles('read'::text)) AS my_tenant_ids)::uuid[]))",
    ]);
  });

  it("the four functions are members' only (the two that take an amount through platform_server on the new stack), never the service role's; the rest is granted to nobody but the policy's role list", () => {
    expect(
      lines(`
        select n.nspname || '.' || p.proname || ' '
          || has_function_privilege('anon', p.oid, 'execute') || ' '
          || has_function_privilege('authenticated', p.oid, 'execute') || ' '
          || has_function_privilege('service_role', p.oid, 'execute') || ' '
          || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
          || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
          || coalesce(array_to_string(p.proconfig, ','), 'none')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.proname in ('add_staff_charge', 'add_unit_charge', 'void_staff_charge', 'unit_charge_target',
          'add_staff_charge_core', 'staff_charge_roles', 'staff_charge_limit', 'staff_charge_vat',
          'unit_handover', 'staff_charges_guard', 'staff_charges_audit',
          'staff_charge_has_money', 'staff_charges_with_money')
        order by 1;
      `),
    ).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      `platform.add_staff_charge false ${priceWriterMember} false false | true v search_path="",lock_timeout=6s`,
      `platform.add_unit_charge false ${priceWriterMember} false false | true v search_path="",lock_timeout=6s`,
      'platform.staff_charges_with_money false true false false | true s search_path=""',
      'platform.unit_charge_target false true false false | true s search_path=""',
      'platform.void_staff_charge false true false false | true v search_path="",lock_timeout=6s',
      'platform_private.add_staff_charge_core false false false false | true v search_path="",lock_timeout=6s',
      'platform_private.staff_charge_has_money false false false false | false s search_path=""',
      'platform_private.staff_charge_limit false false false false | false i search_path=""',
      'platform_private.staff_charge_roles false true false false | false i search_path=""',
      'platform_private.staff_charge_vat false false false false | false s search_path=""',
      'platform_private.staff_charges_audit false false false false | true v search_path=""',
      'platform_private.staff_charges_guard false false false false | true v search_path=""',
      'platform_private.unit_handover false false false false | true s search_path=""',
    ]);
  });
});

describe("sales reports 1: the roles, the rows and the summary (20270101003000), the list and the cash check (…3010), money owed and cash paid out (…3020)", () => {
  it("sales_summary(), sales_rows(), sales_cash_check(), money_owed(), cash_out_by_kind() and canceled_orders_holding() (…3300) are members' only (each checks the role itself); report_roles(), sales_moves() and sales_unknown() are granted to nobody, the server included; each is stable, takes no setting but an empty search path and runs as its owner", () => {
    expect(
      lines(`
        select n.nspname || '.' || p.proname || ' '
          || has_function_privilege('anon', p.oid, 'execute') || ' '
          || has_function_privilege('authenticated', p.oid, 'execute') || ' '
          || has_function_privilege('service_role', p.oid, 'execute') || ' '
          || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
          || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
          || coalesce(array_to_string(p.proconfig, ','), 'none')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('platform', 'platform_private')
          and (p.proname like 'sales%'
            or p.proname in ('report_roles', 'money_owed', 'cash_out_by_kind', 'canceled_orders_holding'))
        order by 1;
      `),
    ).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      'platform.canceled_orders_holding false true false false | true s search_path=""',
      'platform.cash_out_by_kind false true false false | true s search_path=""',
      'platform.money_owed false true false false | true s search_path=""',
      'platform.sales_cash_check false true false false | true s search_path=""',
      'platform.sales_rows false true false false | true s search_path=""',
      'platform.sales_summary false true false false | true s search_path=""',
      'platform_private.report_roles false false false false | true s search_path=""',
      'platform_private.sales_moves false false false false | true s search_path=""',
      'platform_private.sales_unknown false false false false | true s search_path=""',
    ]);
  });
});

describe("the rental agreement's texts (20270101003400)", () => {
  it("agreement_versions: members and the server read (the policy decides who) and write nothing; signed-out visitors and PUBLIC get nothing; row level security is on, with one policy", () => {
    expect(
      lines(`
        select r || ' ' || coalesce(string_agg(p, ',' order by p)
          filter (where has_table_privilege(r, 'platform.agreement_versions', p)), 'none')
        from unnest(array['anon', 'authenticated', 'service_role']) r,
          unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
        group by r order by r;
        select 'PUBLIC ' || coalesce((select bool_or(a.grantee = 0) from aclexplode(c.relacl) a), false)
          || ' | ' || c.relrowsecurity
        from pg_class c where c.oid = 'platform.agreement_versions'::regclass;
        select p.polname || ' | ' || p.polcmd::text || ' | ' || p.polroles::regrole[]::text
        from pg_policy p where p.polrelid = 'platform.agreement_versions'::regclass;
      `),
    ).toEqual([
      "anon none",
      "authenticated select",
      "service_role select",
      "PUBLIC false | true",
      "Owners, managers and staff read agreement versions | r | {authenticated}",
    ]);
  });

  it("the doors are a signed-in person's alone (each checks the role itself), the signed ones' too (20270101003720, 20270101003730), the link's as well (20270101004050); the inner parts, rules and guards are granted to nobody", () => {
    expect(
      lines(`
        select n.nspname || '.' || p.proname || ' '
          || has_function_privilege('anon', p.oid, 'execute') || ' '
          || has_function_privilege('authenticated', p.oid, 'execute') || ' '
          || has_function_privilege('service_role', p.oid, 'execute') || ' '
          || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
          || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
          || coalesce(array_to_string(p.proconfig, ','), 'none')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname in ('platform', 'platform_private') and (p.proname like '%agreement%' or p.proname = 'order_has_cover')
        order by 1;
      `),
    ).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      // The sender's, which draws the PDF for an email (20270101004070): the server's alone.
      'platform.agreement_for_mail false false true false | true s search_path="",lock_timeout=6s',
      'platform.agreement_offer false true false false | true s search_path="",lock_timeout=6s',
      'platform.agreement_view false true false false | true s search_path="",lock_timeout=6s',
      'platform.make_agreement_link false true false false | true v search_path="",lock_timeout=6s',
      'platform.mark_agreement_checked false true false false | true v search_path="",lock_timeout=6s',
      'platform.order_agreements false true false false | true s search_path="",lock_timeout=6s',
      'platform.save_agreement_terms false true false false | true v search_path="",lock_timeout=6s',
      'platform.sign_agreement false true false false | true v search_path="",lock_timeout=6s',
      'platform.withdraw_agreement false true false false | true v search_path="",lock_timeout=6s',
      'platform.withdraw_agreement_link false true false false | true v search_path="",lock_timeout=6s',
      'platform_private.agreement_details false false false false | false i search_path="",lock_timeout=6s',
      'platform_private.agreement_details_differ false false false false | false i search_path="",lock_timeout=6s',
      'platform_private.agreement_hash false false false false | false i search_path="",lock_timeout=6s',
      'platform_private.agreement_link_of false false false false | true s search_path="",lock_timeout=6s',
      'platform_private.agreement_link_state false false false false | true s search_path="",lock_timeout=6s',
      'platform_private.agreement_link_unknown false false false false | true v search_path="",lock_timeout=6s',
      'platform_private.agreement_link_until false false false false | true s search_path="",lock_timeout=6s',
      'platform_private.agreement_offer_core false false false false | true s search_path="",lock_timeout=6s',
      'platform_private.agreement_strokes_problem false false false false | false i search_path="",lock_timeout=6s',
      'platform_private.agreement_texts_problem false false false false | false i search_path=""',
      'platform_private.agreement_versions_guard false false false false | true v search_path=""',
      'platform_private.agreement_view_core false false false false | true s search_path="",lock_timeout=6s',
      'platform_private.agreements_audit false false false false | true v search_path="",lock_timeout=6s',
      'platform_private.agreements_guard false false false false | true v search_path="",lock_timeout=6s',
      'platform_private.agreements_to_clean false false false false | true s search_path="",lock_timeout=6s',
      'platform_private.order_has_cover false false false false | true s search_path="",lock_timeout=6s',
      'platform_private.require_agreement_secret false false false false | true s search_path="",lock_timeout=6s',
      'platform_private.sign_agreement_core false false false false | true v search_path="",lock_timeout=6s',
    ]);
  });

  it("the link's two doors (20270101004050) are anon's alone, and refuse without our server's secret; nobody reads or writes the links", () => {
    expect(
      lines(`
        select p.proname || ' ' || has_function_privilege('anon', p.oid, 'execute') || ' '
          || has_function_privilege('authenticated', p.oid, 'execute') || ' '
          || has_function_privilege('service_role', p.oid, 'execute') || ' '
          || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
          || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' ' || array_to_string(p.proconfig, ',')
        from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname like '%agreement%' order by 1;
        select 'links ' || c.relrowsecurity || ' ' || (select count(*) from pg_policy p where p.polrelid = c.oid) || ' '
          || (select count(*) from aclexplode(c.relacl) a where a.grantee <> c.relowner)
        from pg_class c where c.oid = 'platform_private.agreement_links'::regclass;
      `),
    ).toEqual([
      'show_agreement_link true false false false | true v search_path="",lock_timeout=6s',
      'sign_agreement_link true false false false | true v search_path="",lock_timeout=6s',
      "links true 0 0",
    ]);
  });

  it("agreements (20270101003720): nobody is granted anything on it, the server neither; row level security is on, with one policy that shows nothing", () => {
    expect(
      lines(`
        select r || ' ' || coalesce(string_agg(p, ',' order by p)
          filter (where has_table_privilege(r, 'platform.agreements', p)), 'none')
        from unnest(array['anon', 'authenticated', 'service_role']) r,
          unnest(array['select', 'insert', 'update', 'delete', 'truncate', 'references', 'trigger']) p
        group by r order by r;
        select 'PUBLIC ' || coalesce((select bool_or(a.grantee = 0) from aclexplode(c.relacl) a), false)
          || ' | ' || c.relrowsecurity
        from pg_class c where c.oid = 'platform.agreements'::regclass;
        select p.polname || ' | ' || p.polcmd::text || ' | ' || pg_get_expr(p.polqual, p.polrelid)
        from pg_policy p where p.polrelid = 'platform.agreements'::regclass;
      `),
    ).toEqual([
      "anon none",
      "authenticated none",
      "service_role none",
      "PUBLIC false | true",
      "Nobody reads signed agreements directly | r | false",
    ]);
  });
});

describe("the rental and its deposit in one call (20270101003690)", () => {
  it("take_order_money() is granted to whom record_payment() and record_deposit() are, a member and the server, and has their settings; the two cores stay nobody's", () => {
    const rows = lines(`
      select n.nspname || '.' || p.proname || ' '
        || has_function_privilege('anon', p.oid, 'execute') || ' '
        || has_function_privilege('authenticated', p.oid, 'execute') || ' '
        || has_function_privilege('service_role', p.oid, 'execute') || ' '
        || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
        || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
        || (select string_agg(c, ',' order by c) from unnest(p.proconfig) c)
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where p.proname in ('take_order_money', 'record_payment', 'record_deposit')
      order by 1;
    `);
    // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
    const own = 'true v lock_timeout=6s,search_path=""';
    expect(rows).toEqual([
      `platform.record_deposit false true true false | ${own}`,
      `platform.record_payment false true true false | ${own}`,
      `platform.take_order_money false true true false | ${own}`,
      `platform_private.record_deposit false false false false | ${own}`,
      `platform_private.record_payment false false false false | ${own}`,
    ]);
  });
});

describe("undo a payment (20270101004090)", () => {
  it("undo_payment() and undoable_payments() are signed-in members' only (each checks for an owner or a manager itself), never the server's, a visitor's or PUBLIC's; the rule behind them is nobody's", () => {
    expect(
      lines(`
        select n.nspname || '.' || p.proname || ' '
          || has_function_privilege('anon', p.oid, 'execute') || ' '
          || has_function_privilege('authenticated', p.oid, 'execute') || ' '
          || has_function_privilege('service_role', p.oid, 'execute') || ' '
          || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
          || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
          || coalesce((select string_agg(c, ',' order by c) from unnest(p.proconfig) c), 'none')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.proname in ('undo_payment', 'undoable_payments', 'undo_refusal')
        order by 1;
      `),
    ).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      'platform.undo_payment false true false false | true v lock_timeout=6s,search_path=""',
      'platform.undoable_payments false true false false | true s search_path=""',
      'platform_private.undo_refusal false false false false | true s search_path=""',
    ]);
  });
});

describe("the bike list (20270101003710)", () => {
  it("unit_choices() is signed-in members' only (it checks the role itself), never the server's, a visitor's or PUBLIC's; it is stable, runs as its owner and takes no setting but an empty search path", () => {
    expect(
      lines(`
        select n.nspname || '.' || p.proname || ' '
          || has_function_privilege('anon', p.oid, 'execute') || ' '
          || has_function_privilege('authenticated', p.oid, 'execute') || ' '
          || has_function_privilege('service_role', p.oid, 'execute') || ' '
          || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
          || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
          || coalesce(array_to_string(p.proconfig, ','), 'none')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.proname like 'unit_choices%'
        order by 1;
      `),
    ).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      'platform.unit_choices false true false false | true s search_path=""',
    ]);
  });
});

describe("the pencil on a saved order (20270101004020)", () => {
  it("change_line_price() is members' only (through platform_server on the new stack), never the service role's; its two helpers are nobody's", () => {
    expect(
      lines(`
        select n.nspname || '.' || p.proname || ' '
          || has_function_privilege('anon', p.oid, 'execute') || ' '
          || has_function_privilege('authenticated', p.oid, 'execute') || ' '
          || has_function_privilege('service_role', p.oid, 'execute') || ' '
          || coalesce((select bool_or(a.grantee = 0) from aclexplode(p.proacl) a), p.proacl is null)
          || ' | ' || p.prosecdef || ' ' || p.provolatile::text || ' '
          || coalesce(array_to_string(p.proconfig, ','), 'none')
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where p.proname in ('change_line_price', 'line_price_rest', 'order_lines_once')
        order by 1;
      `),
    ).toEqual([
      // name, anon, authenticated, service_role, PUBLIC | runs as owner, volatility, config
      `platform.change_line_price false ${priceWriterMember} false false | true v search_path="",lock_timeout=6s`,
      'platform_private.line_price_rest false false false false | false s search_path=""',
      'platform_private.order_lines_once false false false false | true v search_path=""',
    ]);
  });
});
