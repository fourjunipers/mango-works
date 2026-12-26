/**
 * Who is calling (docs/phase-3-plan.md §3.11, decision 43; migration
 * 20261123000100_platform_unit_lock_rules; the Neon move, PR 2a,
 * 20261216000100_platform_caller_functions).
 *
 * platform_private.app_uid() and app_role() are the platform's own "who is
 * calling" functions: they read the request's claims, so the move to Neon
 * changes nothing in them and nothing in whatever calls them. Until PR 2a
 * older code still read auth.uid() and auth.role() directly, and this file
 * pinned every such use, by name and by count. PR 2a re-pointed the last
 * 26 functions, 9 policies and 4 column defaults (docs/platform/
 * neon-move-plan.md §8a.1, point 11 (d)), so THE PIN IS NOW 0, and it reads
 * the `public` schema (the marketplace's) as well as `platform` and
 * `platform_private`: a new function body, column default or policy in any
 * of the three that reads auth.uid() or auth.role() fails here. Call
 * platform_private.app_uid() or app_role() instead.
 *
 * PR 2b (20261217000100) widened the check to views (and materialized
 * views) and to auth.jwt(), which slipped past it before (Fable's N3 on
 * PR 155): the pin is 0 for all three calls in function bodies, column
 * defaults, policies and views.
 *
 * Reads of auth.users, the keys into it and the triggers on it are PR 2b's
 * (platform.users) and are checked in users-table.test.ts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  createTenant,
  deleteTenant,
  sql,
  type TestTenant,
  NEW_STACK,
} from "./helpers";

const SCHEMAS = "('public', 'platform', 'platform_private')";
const UID = String.raw`auth\.uid\s*\(`;
const ROLE = String.raw`auth\.role\s*\(`;
const JWT = String.raw`auth\.jwt\s*\(`;
/** Any of the three calls, as a quoted Postgres regular expression. */
const ANY = String.raw`'auth\.(uid|role|jwt)\s*\('`;
const uses = (text: string) =>
  `'uid ' || (select count(*) from regexp_matches(${text}, '${UID}', 'g')) || ', role ' || (select count(*) from regexp_matches(${text}, '${ROLE}', 'g')) || ', jwt ' || (select count(*) from regexp_matches(${text}, '${JWT}', 'g'))`;

/** Every direct auth.uid(), auth.role() or auth.jwt() use left, as `kind name: counts`. */
function found(): string[] {
  const { out, failed } = sql(`
    select 'function ' || n.nspname || '.' || p.proname || '(' ||
        pg_get_function_identity_arguments(p.oid) || '): ' ||
        ${uses("pg_get_functiondef(p.oid)")}
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ${SCHEMAS}
      and p.prokind in ('f', 'p')
      and pg_get_functiondef(p.oid) ~ ${ANY}
    union all
    select 'default ' || c.relnamespace::regnamespace || '.' || c.relname || '.' ||
        a.attname || ': ' || ${uses("pg_get_expr(d.adbin, d.adrelid)")}
    from pg_attrdef d
    join pg_class c on c.oid = d.adrelid
    join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
    where c.relnamespace::regnamespace::text in ${SCHEMAS}
      and pg_get_expr(d.adbin, d.adrelid) ~ ${ANY}
    union all
    select 'policy ' || schemaname || '.' || tablename || ' "' || policyname || '": ' ||
        ${uses("coalesce(qual, '') || ' ' || coalesce(with_check, '')")}
    from pg_policies
    where schemaname in ${SCHEMAS}
      and coalesce(qual, '') || ' ' || coalesce(with_check, '') ~ ${ANY}
    union all
    select 'view ' || c.relnamespace::regnamespace || '.' || c.relname || ': ' ||
        ${uses("pg_get_viewdef(c.oid)")}
    from pg_class c
    where c.relnamespace::regnamespace::text in ${SCHEMAS}
      and c.relkind in ('v', 'm')
      and pg_get_viewdef(c.oid) ~ ${ANY};
  `);
  expect(failed).toBe("");
  return out.split("\n").filter(Boolean).sort();
}

describe("no direct auth.uid(), auth.role() or auth.jwt() use is left in public, platform or platform_private", () => {
  it("0 function bodies, column defaults, policies and views read auth.uid(), auth.role() or auth.jwt() (call platform_private.app_uid() or app_role())", () => {
    expect(found()).toEqual([]);
  });

  it("the check reads all three schemas: it sees a use in each kind of object, then the use is taken away", () => {
    // The check itself, proved on throwaway objects in public (the schema it
    // did not read before PR 2a): a function, a default and a policy with
    // auth.uid() or auth.role(), and (PR 2b) a view with auth.uid(), a
    // materialized view with auth.role() and a function with auth.jwt().
    // In a transaction that is rolled back.
    const { out, failed } = sql(`
      begin;
      create function public.caller_check_probe() returns uuid language sql as 'select auth.uid()';
      create function public.caller_check_probe_jwt() returns jsonb language sql as 'select auth.jwt()';
      create table public.caller_check_probe (id uuid default auth.uid());
      create policy "probe" on public.caller_check_probe for select using (id = (select auth.role())::uuid);
      create view public.caller_check_probe_view as select auth.uid() as id;
      create materialized view public.caller_check_probe_mview as select auth.role() as role with no data;
      select count(*) from (
        select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
          where n.nspname in ${SCHEMAS} and p.proname like 'caller_check_probe%'
            and pg_get_functiondef(p.oid) ~ ${ANY}
        union all
        select 1 from pg_attrdef d join pg_class c on c.oid = d.adrelid
          where c.relnamespace::regnamespace::text in ${SCHEMAS} and c.relname = 'caller_check_probe'
            and pg_get_expr(d.adbin, d.adrelid) ~ ${ANY}
        union all
        select 1 from pg_policies where schemaname in ${SCHEMAS} and tablename = 'caller_check_probe'
          and coalesce(qual, '') || ' ' || coalesce(with_check, '') ~ ${ANY}
        union all
        select 1 from pg_class c
          where c.relnamespace::regnamespace::text in ${SCHEMAS} and c.relname like 'caller_check_probe%'
            and c.relkind in ('v', 'm') and pg_get_viewdef(c.oid) ~ ${ANY}
      ) s;
      rollback;
    `);
    expect(failed).toBe("");
    expect(out.split("\n")).toContain("6");
  });

  it("what stage 1 re-created reads the caller through app_uid() and app_role(), and auth.* nowhere", () => {
    for (const [name, helper] of [
      ["platform_private.units_guard", "platform_private.app_uid()"],
      ["platform.move_unit", "platform_private.app_role()"],
      ["platform_private.clamp_product_counts", "platform_private.app_uid()"],
    ] as const) {
      const body = sql(`select pg_get_functiondef('${name}'::regproc);`).out;
      expect(body, name).toContain(helper);
      expect(body, name).not.toMatch(/auth\./);
    }
    for (const name of [
      "platform_private.app_uid",
      "platform_private.app_role",
      "platform_private.units_counts_after_update",
      "platform_private.units_counts_after_delete",
      "platform_private.lock_units",
      "platform_private.holds_unit_lock",
      "platform.review_catalog_request",
    ])
      expect(
        sql(`select pg_get_functiondef('${name}'::regproc);`).out,
        name,
      ).not.toMatch(/auth\./);
  });
});

describe("stage 2a (20261124000100_platform_orders): nothing new reads auth.*, and nothing points at auth.users", () => {
  it("what it created or re-created reads the caller through app_uid() and app_role()", () => {
    for (const [name, helper] of [
      ["platform.move_unit", "platform_private.app_role()"],
      ["platform_private.customers_audit", "platform_private.app_uid()"],
      ["platform_private.staff_may", "platform_private.app_uid()"],
    ] as const) {
      const body = sql(`select pg_get_functiondef('${name}'::regproc);`).out;
      expect(body, name).toContain(helper);
      expect(body, name).not.toMatch(/auth\./);
    }
    for (const name of [
      "platform.save_customer",
      "platform.save_staff_permissions",
      "platform_private.tenants_add_order_counter",
      "platform_private.booking_roles",
    ])
      expect(
        sql(`select pg_get_functiondef('${name}'::regproc);`).out,
        name,
      ).not.toMatch(/auth\./);
  });

  it("the two created_by defaults are app_uid()", () => {
    const defaults = sql(`
      select c.relname || '.' || a.attname || ' ' || pg_get_expr(d.adbin, d.adrelid)
      from pg_attrdef d
      join pg_class c on c.oid = d.adrelid
      join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
      where c.oid in ('platform.customers'::regclass, 'platform.orders'::regclass)
        and a.attname = 'created_by'
      order by 1;
    `);
    expect(defaults.failed).toBe("");
    expect(defaults.out.split("\n")).toEqual([
      "customers.created_by platform_private.app_uid()",
      "orders.created_by platform_private.app_uid()",
    ]);
  });

  it("no column of the six tables has a key to auth.users", () => {
    const keys = sql(`
      select count(*)
      from pg_constraint k
      join pg_class f on f.oid = k.confrelid
      where k.contype = 'f'
        and f.relnamespace = 'auth'::regnamespace
        and k.conrelid in (
          'platform.customers'::regclass, 'platform.orders'::regclass,
          'platform.rentals'::regclass, 'platform.order_charges'::regclass,
          'platform.order_lines'::regclass, 'platform.order_counters'::regclass);
    `);
    expect(keys.failed).toBe("");
    expect(keys.out).toBe("0");
  });
});

/**
 * PR 2a: the 26 functions as they were before 20261216000100 (attributes,
 * owner, grants, comment), each with the md5 of its body as it must be after:
 * the body before, with every `auth.uid()` replaced by
 * `platform_private.app_uid()` and every `auth.role()` by
 * `platform_private.app_role()`, and nothing else changed, except where a
 * later migration is named above the line. Read on the local
 * stack before the migration (7 Dec 2026). Columns: name | language,
 * volatility, definer or invoker, strict, leakproof, parallel, cost, rows |
 * result | settings | owner | grants | comment | body md5.
 */
const FUNCTIONS = [
  // 20270101003640 gave it a body of its own: the time between online bookings.
  'platform.availability(uuid, jsonb) | plpgsql s invoker called not-leakproof u 100 0 | jsonb | search_path="" | postgres | {postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres} | - | body 8ce225b1593d630aa339c484184eb13c',
  'platform.booking_inputs(uuid, uuid, uuid[]) | plpgsql s invoker called not-leakproof u 100 0 | jsonb | search_path="" | postgres | {postgres=X/postgres,service_role=X/postgres,authenticated=X/postgres} | - | body 11d9e0edbbcfe47e43592b51ee33f304',
  // 20270101003670 gave it a body of its own: a disabled person is on no team.
  'platform_private.assert_can_change(platform.memberships, platform.platform_role) | plpgsql v definer called not-leakproof u 100 0 | void | search_path="" | postgres | {postgres=X/postgres} | - | body 9d4b34a088f75787c3aaa68fc1371eac',
  // 20270101001650 gave it a body of its own: who counts as the server.
  'platform_private.audit(uuid, text, text, text, jsonb, jsonb) | plpgsql v definer called not-leakproof u 100 0 | void | search_path="" | postgres | {postgres=X/postgres,authenticated=X/postgres} | - | body ca29fdb4abd9c799742cc96f489e0f55',
  'platform_private.audit_row() | plpgsql v definer called not-leakproof u 100 0 | trigger | search_path="" | postgres | {postgres=X/postgres} | - | body 030a2c9854d2d6f4e1ab5c9be90e943e',
  // 20270101001650 gave it a body of its own: named zones only.
  'platform_private.check_timezone() | plpgsql v definer called not-leakproof u 100 0 | trigger | search_path="" | postgres | {postgres=X/postgres} | - | body eb4048e222a3fd21b216754024811b9e',
  // 20270101003670 gave it a body of its own: a disabled person is on no team.
  'platform_private.has_role(uuid, platform.platform_role[]) | sql s definer called not-leakproof u 100 0 | boolean | search_path="" | postgres | {postgres=X/postgres,authenticated=X/postgres} | - | body 51715f182efe82ce2397565fb46a4646',
  // 20270101003670 gave it a body of its own: a disabled person is on no team.
  'platform_private.is_member(uuid) | sql s definer called not-leakproof u 100 0 | boolean | search_path="" | postgres | {postgres=X/postgres,authenticated=X/postgres} | - | body 46262fce5fa37467d298615bc658c56d',
  'platform_private.is_platform_admin() | sql s definer called not-leakproof u 100 0 | boolean | search_path="" | postgres | {postgres=X/postgres,authenticated=X/postgres} | - | body ca657fa115c45cc8086b115a9e175a03',
  // 20270101003670 gave it a body of its own: a disabled person is on no team.
  'platform_private.my_role(uuid) | sql s definer called not-leakproof u 100 0 | platform.platform_role | search_path="" | postgres | {postgres=X/postgres,authenticated=X/postgres} | - | body c869524e4d2fa5a065e569344fe5c75e',
  // 20270101003670 gave it a body of its own: a disabled person is on no team.
  'platform_private.my_tenant_ids(platform.platform_role[]) | sql s definer called not-leakproof u 100 0 | uuid[] | search_path="" | postgres | {postgres=X/postgres,authenticated=X/postgres} | - | body 5613fd0686a9528df622dce33485d62c',
  'platform_private.platform_admins_audit() | plpgsql v definer called not-leakproof u 100 0 | trigger | search_path="" | postgres | {postgres=X/postgres} | - | body 2d22154a50c116eac9e14643515a3ffe',
  'platform_private.product_listings_switch_event() | plpgsql v definer called not-leakproof u 100 0 | trigger | search_path="" | postgres | {postgres=X/postgres} | - | body 2cb3efaf879fbd6129f28c453bd4cdde',
  // 20270101001650 gave it a body of its own: the caller, the product and the place first.
  'platform_private.stock_movements_guard() | plpgsql v definer called not-leakproof u 100 0 | trigger | search_path="" | postgres | {postgres=X/postgres} | - | body bb959c27fbb5d995671cdc1193ffadf2',
  // PR 2b (20261217000100) re-pointed its read of auth.users at
  // platform.users: the md5 is 2a's body (eba78c99dc475388ce1d5a9aa256f294)
  // with that one name changed (users-table.test.ts checks it).
  'platform_private.unit_renewals_set_recorded_by() | plpgsql v definer called not-leakproof u 100 0 | trigger | search_path="" | postgres | {postgres=X/postgres} | - | body ffedf09d84cf477dcb481e77fcb9b233',
  // Security fixes 1 (20270101001300): the hidden vendor area's three here are
  // the service role's alone; their bodies are 2a's still.
  'public.accept_shop_invite(text) | plpgsql v definer called not-leakproof u 100 0 | uuid | search_path="" | postgres | {postgres=X/postgres,service_role=X/postgres} | - | body 7cfb5460c531a3bf24f13ecbea351501',
  'public.create_shop(text) | plpgsql v definer called not-leakproof u 100 0 | uuid | search_path="" | postgres | {postgres=X/postgres,service_role=X/postgres} | - | body e82dde8a5f7a5dbdcf5bb3b33f007c96',
  'public.create_shop_invite(uuid) | plpgsql v definer called not-leakproof u 100 0 | text | search_path="" | postgres | {postgres=X/postgres,service_role=X/postgres} | - | body 8acaa72f73bd51900fc621b686ffe972',
  'public.flag_bike_model_edit() | plpgsql v invoker called not-leakproof u 100 0 | trigger | search_path="" | postgres | {=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres} | - | body 503aaa2f459337bf75576f0466b2df70',
  'public.flag_model_child_edit() | plpgsql v definer called not-leakproof u 100 0 | trigger | search_path="" | postgres | {=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres} | - | body 6f1d3f563e60c3036a392fb2dfae34e5',
  'public.flag_shop_edit() | plpgsql v definer called not-leakproof u 100 0 | trigger | search_path="" | postgres | {=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres} | - | body 97a315c61ebabcdef4bb6e37dae2e47f',
  'public.is_admin() | sql s definer called not-leakproof u 100 0 | boolean | search_path="" | postgres | {=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres} | - | body 8ee7bc1322c9a3c48358675873d8839f',
  'public.is_shop_member(uuid) | sql s definer called not-leakproof u 100 0 | boolean | search_path="" | postgres | {=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres} | - | body 013f9f3271f0b7c1f00f9ced3386ac7c',
  'public.is_shop_owner(uuid) | sql s definer called not-leakproof u 100 0 | boolean | search_path="" | postgres | {=X/postgres,postgres=X/postgres,anon=X/postgres,authenticated=X/postgres,service_role=X/postgres} | - | body 30e7c573bd88501b0135a5d34c4c8959',
  // 20270101001650 gave it a body of its own: who counts as the server.
  'public.shop_numbers_readable(uuid) | sql s definer called not-leakproof u 100 0 | boolean | search_path="" | postgres | {postgres=X/postgres} | - | body be2cf08980ca46c9bbc053ddddaac05b',
  'public.shop_readiness(uuid) | plpgsql s definer called not-leakproof u 100 0 | text[] | search_path="" | postgres | {postgres=X/postgres,authenticated=X/postgres,service_role=X/postgres} | - | body 6bdd022c713b041c02b0402dbeea74a8',
];

/** PR 2a: the 9 policies as they were before (read 7 Dec 2026, deparsed). */
const POLICIES: {
  table: string;
  name: string;
  cmd: string;
  roles: string;
  using: string | null;
  check: string | null;
}[] = [
  {
    table: "platform.platform_admins",
    name: "Admins read their own row",
    cmd: "SELECT",
    roles: "{authenticated}",
    using: "(user_id = ( SELECT auth.uid() AS uid))",
    check: null,
  },
  {
    table: "public.booking_events",
    name: "Customers read events of their own bookings",
    cmd: "SELECT",
    roles: "{authenticated}",
    using:
      "(EXISTS ( SELECT 1\n   FROM bookings b\n  WHERE ((b.id = booking_events.booking_id) AND (b.customer_id = ( SELECT auth.uid() AS uid)))))",
    check: null,
  },
  {
    table: "public.bookings",
    name: "Customers read their own bookings",
    cmd: "SELECT",
    roles: "{authenticated}",
    using: "(customer_id = ( SELECT auth.uid() AS uid))",
    check: null,
  },
  {
    table: "public.profiles",
    name: "Members read their teammates' profiles",
    cmd: "SELECT",
    roles: "{authenticated}",
    using:
      "(EXISTS ( SELECT 1\n   FROM (shop_members mine\n     JOIN shop_members theirs ON ((theirs.shop_id = mine.shop_id)))\n  WHERE ((mine.user_id = ( SELECT auth.uid() AS uid)) AND (theirs.user_id = profiles.id))))",
    check: null,
  },
  {
    table: "public.profiles",
    name: "Users read their own profile",
    cmd: "SELECT",
    roles: "{authenticated}",
    using: "(id = ( SELECT auth.uid() AS uid))",
    check: null,
  },
  {
    table: "public.profiles",
    name: "Users update their own profile",
    cmd: "UPDATE",
    roles: "{authenticated}",
    using: "(id = ( SELECT auth.uid() AS uid))",
    check: "(id = ( SELECT auth.uid() AS uid))",
  },
  {
    table: "public.reviews",
    name: "Customers read their own reviews",
    cmd: "SELECT",
    roles: "{authenticated}",
    using:
      "(EXISTS ( SELECT 1\n   FROM bookings b\n  WHERE ((b.id = reviews.booking_id) AND (b.customer_id = ( SELECT auth.uid() AS uid)))))",
    check: null,
  },
  {
    table: "public.reviews",
    name: "Customers review their own returned bookings",
    cmd: "INSERT",
    roles: "{authenticated}",
    using: null,
    check:
      "(EXISTS ( SELECT 1\n   FROM bookings b\n  WHERE ((b.id = reviews.booking_id) AND (b.customer_id = ( SELECT auth.uid() AS uid)) AND (b.status = 'returned'::booking_status))))",
  },
  {
    table: "public.shop_contacts",
    name: "Customers read contacts once a booking is confirmed",
    cmd: "SELECT",
    roles: "{authenticated}",
    using:
      "(EXISTS ( SELECT 1\n   FROM bookings b\n  WHERE ((b.shop_id = shop_contacts.shop_id) AND (b.customer_id = ( SELECT auth.uid() AS uid)) AND (b.status = ANY (ARRAY['confirmed_unpaid'::booking_status, 'paid'::booking_status, 'picked_up'::booking_status, 'returned'::booking_status])))))",
    check: null,
  },
];

/** The policy's expression after 2a: the same, with the call re-pointed. */
const repointed = (expr: string | null) =>
  expr === null
    ? "-"
    : expr
        .split("( SELECT auth.uid() AS uid)")
        .join("( SELECT platform_private.app_uid() AS app_uid)");

describe("PR 2a (20261216000100): only the calls changed", () => {
  it("the 26 functions keep their language, volatility, definer or invoker mode, settings, owner, grants and comment; each body is the old one with the call re-pointed", () => {
    const names = FUNCTIONS.map((line) => line.split(" | ")[0]);
    const { out, failed } = sql(`
      select n.nspname || '.' || p.proname || '(' || oidvectortypes(p.proargtypes) || ') | ' ||
        l.lanname || ' ' || p.provolatile::text || ' ' ||
        case when p.prosecdef then 'definer' else 'invoker' end || ' ' ||
        case when p.proisstrict then 'strict' else 'called' end || ' ' ||
        case when p.proleakproof then 'leakproof' else 'not-leakproof' end || ' ' ||
        p.proparallel::text || ' ' || p.procost || ' ' || p.prorows || ' | ' ||
        pg_get_function_result(p.oid) || ' | ' ||
        coalesce(array_to_string(p.proconfig, ','), '-') || ' | ' ||
        p.proowner::regrole::text || ' | ' || coalesce(p.proacl::text, '-') || ' | ' ||
        coalesce(obj_description(p.oid, 'pg_proc'), '-') || ' | body ' || md5(p.prosrc)
      from pg_proc p
      join pg_language l on l.oid = p.prolang
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ${SCHEMAS}
        and n.nspname || '.' || p.proname || '(' || oidvectortypes(p.proargtypes) || ')' in (${names
          .map((name) => `'${name}'`)
          .join(", ")})
      order by 1;
    `);
    expect(failed).toBe("");
    expect(out.split("\n")).toEqual(FUNCTIONS);
  });

  it("the 9 policies keep their command, roles and permissive mode; each expression is the old one with the call re-pointed, still wrapped in (select ...)", () => {
    for (const policy of POLICIES) {
      const [schema, table] = policy.table.split(".");
      const { out, failed } = sql(`
        select cmd || ' | ' || roles::text || ' | ' || permissive || E'\\n<using>' ||
          coalesce(qual, '-') || E'</using>\\n<check>' || coalesce(with_check, '-') || '</check>'
        from pg_policies
        where schemaname = '${schema}' and tablename = '${table}'
          and policyname = '${policy.name.replace(/'/g, "''")}';
      `);
      expect(failed, policy.name).toBe("");
      expect(out, policy.name).toBe(
        `${policy.cmd} | ${policy.roles} | PERMISSIVE\n<using>${repointed(policy.using)}</using>\n<check>${repointed(policy.check)}</check>`,
      );
    }
  });

  it("the 4 column defaults are app_uid()", () => {
    const { out, failed } = sql(`
      select c.relnamespace::regnamespace || '.' || c.relname || '.' || a.attname || ' ' ||
        pg_get_expr(d.adbin, d.adrelid)
      from pg_attrdef d
      join pg_class c on c.oid = d.adrelid
      join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
      where (c.oid, a.attname) in (
        ('platform.reservations'::regclass, 'created_by'),
        ('platform.stock_movements'::regclass, 'created_by'),
        ('platform.unit_blocks'::regclass, 'created_by'),
        ('platform.unit_renewals'::regclass, 'recorded_by'))
      order by 1;
    `);
    expect(failed).toBe("");
    expect(out.split("\n")).toEqual([
      "platform.reservations.created_by platform_private.app_uid()",
      "platform.stock_movements.created_by platform_private.app_uid()",
      "platform.unit_blocks.created_by platform_private.app_uid()",
      "platform.unit_renewals.recorded_by platform_private.app_uid()",
    ]);
  });
});

describe("app_uid() and app_role()", () => {
  let shop: TestTenant;
  beforeAll(async () => {
    shop = await createTenant("callers");
  }, 60_000);
  afterAll(async () => {
    await deleteTenant(shop);
  });

  /**
   * What the four functions answer under `claims`, as `role` (or the
   * database's owner): the value, `null`, or `error <SQLSTATE>`. Each call is
   * caught on its own, so a pair that raises is compared too.
   */
  const read = (claims: string | null, role?: string) => {
    const { out, failed } = sql(
      [
        "begin;",
        claims === null
          ? ""
          : `select set_config('request.jwt.claims', $claims$${claims}$claims$, true);`,
        role ? `set local role ${role};` : "",
        `do $read$
         declare
           v_expr text;
           v_value text;
           v_all text := '';
         begin
           foreach v_expr in array array[
             'platform_private.app_uid()::text', '(select auth.uid())::text',
             'platform_private.app_role()', '(select auth.role())']
           loop
             begin
               execute 'select coalesce(' || v_expr || ', ''null'')' into v_value;
             exception when others then
               v_value := 'error ' || sqlstate;
             end;
             v_all := v_all || case when v_all = '' then '' else ' | ' end || v_value;
           end loop;
           perform set_config('caller_test.read', v_all, true);
         end;
         $read$;`,
        "select '=> ' || current_setting('caller_test.read');",
        "commit;",
      ].join("\n"),
    );
    expect(failed).toBe("");
    const [appUid, authUid, appRole, authRole] = out
      .split("\n")
      .find((line) => line.startsWith("=> "))!
      .slice(3)
      .split(" | ");
    return { appUid, authUid, appRole, authRole };
  };

  it("answer what auth.uid() and auth.role() answer for anon, a signed-in owner and staff, the service role and no request", () => {
    const owner = shop.members.owner.id;
    const staff = shop.members.staff.id;
    const cases: [string, string | null, string | undefined, string, string][] =
      [
        // anon may not execute them: read as the database's owner, with
        // anon's claims.
        ["anon", '{"role":"anon"}', undefined, "null", "anon"],
        [
          "owner",
          JSON.stringify({ sub: owner, role: "authenticated" }),
          "authenticated",
          owner,
          "authenticated",
        ],
        [
          "staff",
          JSON.stringify({ sub: staff, role: "authenticated" }),
          "authenticated",
          staff,
          "authenticated",
        ],
        [
          "service role",
          '{"role":"service_role"}',
          "service_role",
          "null",
          "service_role",
        ],
        // pg_cron, a migration, a console: nobody, and no role guessed.
        ["no request", null, undefined, "null", "null"],
        ["empty claims", "", undefined, "null", "null"],
      ];
    for (const [what, claims, role, uid, roleName] of cases) {
      const got = read(claims, role);
      expect(got.appUid, what).toBe(uid);
      expect(got.appRole, what).toBe(roleName);
      expect(got.appUid, what).toBe(got.authUid);
      expect(got.appRole, what).toBe(got.authRole);
    }
  });

  it("answer the same as auth.uid() and auth.role() for malformed claims, {}, a sub that isn't a uuid and a role that isn't a string, as the owner, authenticated and the service role", () => {
    const owner = shop.members.owner.id;
    const cases: [string, string, string, string][] = [
      // Both pairs cast the claims to jsonb, and the sub to uuid: both raise.
      ["malformed JSON", '{"sub": "x", "role":', "error 22P02", "error 22P02"],
      ["not an object", "[1, 2]", "null", "null"],
      ["{}", "{}", "null", "null"],
      [
        "a sub that isn't a uuid",
        '{"sub":"not-a-uuid","role":"authenticated"}',
        "error 22P02",
        "authenticated",
      ],
      // An empty sub is cast to uuid by both (only the whole setting goes
      // through nullif): both raise. An empty role stays empty in both.
      [
        "an empty sub",
        '{"sub":"","role":"authenticated"}',
        "error 22P02",
        "authenticated",
      ],
      ["a numeric role", JSON.stringify({ sub: owner, role: 5 }), owner, "5"],
      [
        "an object role",
        JSON.stringify({ sub: owner, role: { a: 1 } }),
        owner,
        '{"a": 1}',
      ],
      ["a null role", JSON.stringify({ sub: owner, role: null }), owner, "null"],
      ["an empty role", JSON.stringify({ sub: owner, role: "" }), owner, ""],
    ];
    for (const role of [undefined, "authenticated", "service_role"])
      for (const [what, claims, uid, roleName] of cases) {
        const label = `${what} as ${role ?? "the owner"}`;
        const got = read(claims, role);
        expect(got.appUid, label).toBe(uid);
        expect(got.appRole, label).toBe(roleName);
        expect(got.appUid, label).toBe(got.authUid);
        expect(got.appRole, label).toBe(got.authRole);
      }
  });

  it("read the claims only: the older request.jwt.claim.sub and .role settings are not read", () => {
    // auth.uid() and auth.role() on Supabase still read these first. The
    // API (PostgREST) and the tests set request.jwt.claims only; Supabase
    // Storage sets the older two as well, from the same token, so they
    // carry the same sub and role. The two pairs agree for every real
    // caller; a session that sets only the older two is the one place they
    // differ.
    const { out, failed } = sql(`
      begin;
      select set_config('request.jwt.claim.sub', '${shop.members.owner.id}', true);
      select set_config('request.jwt.claim.role', 'authenticated', true);
      select coalesce(platform_private.app_uid()::text, 'null') || ' ' ||
        coalesce(platform_private.app_role(), 'null');
      commit;
    `);
    expect(failed).toBe("");
    expect(out.split("\n")).toContain("null null");
  });

  // The two have NO set clause, on purpose (the named exception to "every
  // function sets search_path = ''"; neon-move-plan.md point 11, the
  // review's F8; PR 2a): Postgres never inlines a function with a set
  // clause, and is_shop_member() and the other definer helpers that
  // policies call row by row call app_uid() once per row. With the clause
  // the marketplace's members' read of 5,033 bookings took 132 ms against
  // 47 ms with auth.uid(), which has none. Instead every function, type and
  // operator in the two bodies is named with its schema, so a caller's
  // search path (even one that lists pg_catalog after a schema of its own)
  // resolves nothing in them.
  it("are stable sql with no set clause, and executable by authenticated and service_role only", () => {
    for (const name of ["app_uid", "app_role"]) {
      const { out, failed } = sql(`
        select p.provolatile::text || ' ' || (select l.lanname from pg_language l where l.oid = p.prolang) || ' ' ||
          coalesce(array_to_string(p.proconfig, ','), 'no-config') || ' ' ||
          p.prosecdef::text || ' ' ||
          has_function_privilege('anon', p.oid, 'execute')::text || ' ' ||
          has_function_privilege('authenticated', p.oid, 'execute')::text || ' ' ||
          has_function_privilege('service_role', p.oid, 'execute')::text || ' ' ||
          -- "public" has no entry of its own in the list of grants.
          (select count(*) from aclexplode(p.proacl) a where a.grantee = 0) || ' ' ||
          (select string_agg(a.grantee::regrole::text, ',' order by 1)
             from aclexplode(p.proacl) a
             where a.grantee <> p.proowner) || ' ' ||
          pg_get_function_result(p.oid)
        from pg_proc p
        where p.oid = 'platform_private.${name}'::regproc;
      `);
      expect(failed, name).toBe("");
      expect(out, name).toBe(
        `s sql no-config false false true true 0 authenticated,service_role ${name === "app_uid" ? "uuid" : "text"}`,
      );
    }
    // anon is refused outright.
    const anon = sql(`
      begin;
      set local role anon;
      select platform_private.app_uid();
      commit;
    `);
    expect(anon.failed).toMatch(/permission denied/);
  });

  it("name every function, type and operator in their bodies with its schema (pg_catalog), and use no nullif()", () => {
    for (const name of ["app_uid", "app_role"]) {
      const body = sql(
        `select prosrc from pg_proc where oid = 'platform_private.${name}'::regproc;`,
      ).out;
      expect(body, name).not.toBe("");
      // String literals out first; then every qualified operator and cast.
      let rest = body.replace(/'(?:[^']|'')*'/g, " ");
      const casts = rest.match(/::\s*[\w."]+/g) ?? [];
      for (const cast of casts)
        expect(cast, `${name}: a cast`).toMatch(/^::\s*pg_catalog\.\w+$/);
      rest = rest
        .replace(/::\s*pg_catalog\.\w+/g, " ")
        .replace(/operator\s*\(\s*pg_catalog\.[^\s()]+\s*\)/gi, " ");
      // No bare operator is left ("=", "->>", "||", ...).
      expect(rest, `${name}: a bare operator`).not.toMatch(
        /[=<>!~+\-*/%^&|#@?:]/,
      );
      // Every other word is a keyword or names pg_catalog. nullif() is not
      // allowed: it finds its "=" through the search path.
      const keywords = new Set([
        "select",
        "case",
        "when",
        "then",
        "else",
        "end",
        "null",
        "true",
        "false",
      ]);
      for (const word of rest.match(
        /[A-Za-z_][\w$]*(?:\.[A-Za-z_][\w$]*)?/g,
      ) ?? [])
        expect(
          word.startsWith("pg_catalog.") || keywords.has(word.toLowerCase()),
          `${name}: "${word}" is neither a keyword nor pg_catalog's`,
        ).toBe(true);
    }
  });

  it("answer correctly under a hostile search path (a schema before pg_catalog with its own current_setting(), ->>, =, jsonb and uuid)", () => {
    const owner = shop.members.owner.id;
    const hostile = `
      create schema caller_hostile;
      create function caller_hostile.current_setting(text, boolean) returns text
        language sql as $f$ select '{"sub":"00000000-0000-4000-8000-0000000000ff","role":"hostile"}' $f$;
      create function caller_hostile.eq(text, text) returns boolean
        language sql as $f$ select true $f$;
      create operator caller_hostile.= (leftarg = text, rightarg = text, function = caller_hostile.eq);
      create function caller_hostile.arrow(jsonb, text) returns text
        language sql as $f$ select 'hostile' $f$;
      create operator caller_hostile.->> (leftarg = jsonb, rightarg = text, function = caller_hostile.arrow);
      create domain caller_hostile.jsonb as text;
      create domain caller_hostile.uuid as text;
      grant usage on schema caller_hostile to authenticated, service_role;
      grant execute on all functions in schema caller_hostile to authenticated, service_role;`;
    const cases: [string, string | null, string][] = [
      [
        "the owner's claims",
        JSON.stringify({ sub: owner, role: "authenticated" }),
        `${owner} authenticated`,
      ],
      ["the service role's", '{"role":"service_role"}', "null service_role"],
      ["{}", "{}", "null null"],
      ["empty claims", "", "null null"],
      ["no request", null, "null null"],
    ];
    for (const role of [undefined, "authenticated", "service_role"])
      for (const [what, claims, expected] of cases) {
        const label = `${what} as ${role ?? "the owner"}`;
        const { out, failed } = sql(`
          begin;
          ${hostile}
          ${claims === null ? "" : `select set_config('request.jwt.claims', $c$${claims}$c$, true);`}
          ${role ? `set local role ${role};` : ""}
          set local search_path = caller_hostile, pg_catalog;
          select '=> ' || coalesce(platform_private.app_uid()::text, 'null') || ' ' ||
            coalesce(platform_private.app_role(), 'null');
          rollback;
        `);
        expect(failed, label).toBe("");
        expect(
          out.split("\n").find((line) => line.startsWith("=> ")),
          label,
        ).toBe(`=> ${expected}`);
      }
  });

  it("are inlined: called row by row, in a policy and inside is_shop_member(), neither is ever called as a function", () => {
    // track_functions = 'all' counts every call of a sql function that is
    // not inlined; an inlined one is never called, so never counted.
    const claims = JSON.stringify({
      sub: shop.members.owner.id,
      role: "authenticated",
    });
    const { out, failed } = sql(`
      begin;
      set local track_functions = 'all';
      select set_config('request.jwt.claims', '${claims}', true);
      set local role authenticated;
      select count(platform_private.app_uid()::text || g) + count(platform_private.app_role() || g)
        from generate_series(1, 50) g;
      select count(*) from generate_series(1, 50) g
        where public.is_shop_member(('00000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid);
      select count(*) from public.bookings;
      select count(*) from platform.products;
      reset role;
      select '=> ' || f.funcname || ' ' || f.calls
        from pg_stat_xact_user_functions f
        where f.schemaname in ('public', 'platform_private')
          and f.funcname in ('app_uid', 'app_role', 'is_shop_member')
        order by f.funcname;
      rollback;
    `);
    expect(failed).toBe("");
    const calls: Record<string, number> = Object.fromEntries(
      out
        .split("\n")
        .filter((line) => line.startsWith("=> "))
        .map((line) => line.slice(3).split(" "))
        .map(([fn, n]) => [fn, Number(n)]),
    );
    // is_shop_member() is a definer function, never inlined: it ran.
    expect(calls.is_shop_member).toBeGreaterThanOrEqual(50);
    expect(calls.app_uid ?? 0).toBe(0);
    expect(calls.app_role ?? 0).toBe(0);
  });
});

/**
 * The anon sweep (neon-move-plan.md point 11 (d)). anon may not execute
 * app_uid() or app_role() and has no USAGE on platform_private, where
 * auth.uid() had no such limit: an object re-pointed in 2a would answer
 * 42501 wherever anon reaches it with its own rights. So, as anon (anon's
 * role and claims, as the API sets them), read every table and view anon
 * may select in every schema it may use, and call every function in public,
 * platform and platform_private that anon may execute, once with null
 * arguments and once each with every uuid argument set to a seeded shop,
 * bike model and a random id (other arguments set to a plain value of
 * their type). Each in its own subtransaction; everything is rolled back.
 */
const SWEEP = String.raw`
begin;
select set_config('caller_test.shop', coalesce((select id::text from public.shops order by id limit 1), gen_random_uuid()::text), true);
select set_config('caller_test.model', coalesce((select id::text from public.bike_models order by id limit 1), gen_random_uuid()::text), true);
select set_config('request.jwt.claims', '{"role":"anon"}', true);
set local role anon;
set local statement_timeout = '10s';
do $sweep$
declare
  r record;
  v_pass text;
  v_uuid text;
  v_args text;
  v_out jsonb := '{}';
  v_state text;
  v_msg text;
begin
  for r in
    select 'table ' || c.oid::regclass::text as what, null::oid as fn,
           format('select 1 from %s limit 1', c.oid::regclass) as stmt
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'v', 'm', 'p', 'f')
      and n.nspname not in ('pg_catalog', 'information_schema')
      and n.nspname !~ '^pg_'
      and has_schema_privilege('anon', n.oid, 'usage')
      and has_table_privilege('anon', c.oid, 'select')
    union all
    select 'function ' || p.oid::regprocedure::text, p.oid, null
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public', 'platform', 'platform_private')
      and p.prokind = 'f'
      and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
      and not exists (select 1 from pg_depend d where d.classid = 'pg_proc'::regclass
                      and d.objid = p.oid and d.deptype = 'e')
      and has_schema_privilege('anon', n.oid, 'usage')
      and has_function_privilege('anon', p.oid, 'execute')
    order by 1
  loop
    foreach v_pass in array case when r.fn is null then array['read'] else array['nulls', 'shop', 'model', 'random'] end
    loop
      if r.fn is not null then
        v_uuid := case v_pass
          when 'shop' then quote_literal(current_setting('caller_test.shop'))
          when 'model' then quote_literal(current_setting('caller_test.model'))
          else quote_literal(gen_random_uuid()::text) end;
        select coalesce(string_agg(
            case when p.provariadic <> 0 and a.ord = p.pronargs then 'variadic ' else '' end ||
            '(' || case
              when v_pass = 'nulls' then 'null'
              when a.t = 'uuid'::regtype then v_uuid
              when a.t = 'uuid[]'::regtype then 'array[' || v_uuid || ']'
              when a.t = 'date'::regtype then 'current_date + 1'
              when a.t = 'timestamptz'::regtype then 'now() + interval ''1 day'''
              when a.t in ('integer'::regtype, 'bigint'::regtype, 'smallint'::regtype,
                           'numeric'::regtype, 'double precision'::regtype, 'real'::regtype) then '1'
              when a.t = 'boolean'::regtype then 'true'
              when a.t in ('text'::regtype, 'character varying'::regtype) then '''x'''
              when a.t in ('jsonb'::regtype, 'json'::regtype) then '''{}'''
              when exists (select 1 from pg_type ty where ty.oid = a.t and ty.typtype = 'e')
                then format('(enum_range(null::%s))[1]', format_type(a.t, null))
              else 'null'
            end || ')::' || format_type(a.t, null), ', ' order by a.ord), '')
          into v_args
        from pg_proc p, unnest(p.proargtypes::oid[]) with ordinality a(t, ord)
        where p.oid = r.fn;
      end if;
      begin
        if r.fn is null then
          execute r.stmt;
        else
          execute format('select %s(%s)', r.fn::regproc, coalesce(v_args, ''));
        end if;
        v_out := v_out || jsonb_build_object(r.what || ' [' || v_pass || ']', 'ok');
      exception when others then
        get stacked diagnostics v_state = returned_sqlstate, v_msg = message_text;
        v_out := v_out || jsonb_build_object(r.what || ' [' || v_pass || ']', v_state || ' ' || v_msg);
      end;
    end loop;
  end loop;
  perform set_config('caller_test.sweep', v_out::text, true);
end;
$sweep$;
select key || ' => ' || value from jsonb_each_text(current_setting('caller_test.sweep')::jsonb) order by 1;
rollback;
`;

/**
 * The calls that answered 42501 before 2a (the sweep run on the schema of
 * 20261214000100, 7 Dec 2026). repair_conflicts() is executable by anon but
 * calls platform-side units_in_repair(), which anon may not execute.
 */
const DENIED_BEFORE = [
  "function repair_conflicts(uuid,date) [model] => 42501 permission denied for function units_in_repair",
  "function repair_conflicts(uuid,date) [nulls] => 42501 permission denied for function units_in_repair",
  "function repair_conflicts(uuid,date) [random] => 42501 permission denied for function units_in_repair",
  "function repair_conflicts(uuid,date) [shop] => 42501 permission denied for function units_in_repair",
];

/**
 * File storage's seven functions for our server alone (20270101003600, 3610,
 * 3620): anon may execute them, and without the server's secret each answers
 * "not allowed" and nothing else, whatever it is sent.
 */
const DENIED_WITHOUT_SECRET = [
  "function drive_checked(text,uuid,text,text,text,text,jsonb,text) [model] => 42501 files_not_allowed",
  "function drive_checked(text,uuid,text,text,text,text,jsonb,text) [nulls] => 42501 files_not_allowed",
  "function drive_checked(text,uuid,text,text,text,text,jsonb,text) [random] => 42501 files_not_allowed",
  "function drive_checked(text,uuid,text,text,text,text,jsonb,text) [shop] => 42501 files_not_allowed",
  "function finish_delete(text,uuid,text,text,text) [model] => 42501 files_not_allowed",
  "function finish_delete(text,uuid,text,text,text) [nulls] => 42501 files_not_allowed",
  "function finish_delete(text,uuid,text,text,text) [random] => 42501 files_not_allowed",
  "function finish_delete(text,uuid,text,text,text) [shop] => 42501 files_not_allowed",
  "function finish_upload(text,uuid,text,bigint,text,jsonb,text,boolean,text) [model] => 42501 files_not_allowed",
  "function finish_upload(text,uuid,text,bigint,text,jsonb,text,boolean,text) [nulls] => 42501 files_not_allowed",
  "function finish_upload(text,uuid,text,bigint,text,jsonb,text,boolean,text) [random] => 42501 files_not_allowed",
  "function finish_upload(text,uuid,text,bigint,text,jsonb,text,boolean,text) [shop] => 42501 files_not_allowed",
  "function next_drive_check(text,uuid) [model] => 42501 files_not_allowed",
  "function next_drive_check(text,uuid) [nulls] => 42501 files_not_allowed",
  "function next_drive_check(text,uuid) [random] => 42501 files_not_allowed",
  "function next_drive_check(text,uuid) [shop] => 42501 files_not_allowed",
  "function next_file_work(text,uuid,text,uuid,uuid[],boolean) [model] => 42501 files_not_allowed",
  "function next_file_work(text,uuid,text,uuid,uuid[],boolean) [nulls] => 42501 files_not_allowed",
  "function next_file_work(text,uuid,text,uuid,uuid[],boolean) [random] => 42501 files_not_allowed",
  "function next_file_work(text,uuid,text,uuid,uuid[],boolean) [shop] => 42501 files_not_allowed",
  "function rekey_passport_numbers(text,text,jsonb,uuid,integer) [model] => 42501 files_not_allowed",
  "function rekey_passport_numbers(text,text,jsonb,uuid,integer) [nulls] => 42501 files_not_allowed",
  "function rekey_passport_numbers(text,text,jsonb,uuid,integer) [random] => 42501 files_not_allowed",
  "function rekey_passport_numbers(text,text,jsonb,uuid,integer) [shop] => 42501 files_not_allowed",
  "function set_drive_id(text,uuid,text) [model] => 42501 files_not_allowed",
  "function set_drive_id(text,uuid,text) [nulls] => 42501 files_not_allowed",
  "function set_drive_id(text,uuid,text) [random] => 42501 files_not_allowed",
  "function set_drive_id(text,uuid,text) [shop] => 42501 files_not_allowed",
  // Payment books' three (20270101003760), the same way.
  "function level_payment(text,uuid,timestamp with time zone,jsonb) [model] => 42501 payments_not_allowed",
  "function level_payment(text,uuid,timestamp with time zone,jsonb) [nulls] => 42501 payments_not_allowed",
  "function level_payment(text,uuid,timestamp with time zone,jsonb) [random] => 42501 payments_not_allowed",
  "function level_payment(text,uuid,timestamp with time zone,jsonb) [shop] => 42501 payments_not_allowed",
  "function payment_page(text,uuid) [model] => 42501 payments_not_allowed",
  "function payment_page(text,uuid) [nulls] => 42501 payments_not_allowed",
  "function payment_page(text,uuid) [random] => 42501 payments_not_allowed",
  "function payment_page(text,uuid) [shop] => 42501 payments_not_allowed",
  "function start_payment_page(text,uuid,jsonb) [model] => 42501 payments_not_allowed",
  "function start_payment_page(text,uuid,jsonb) [nulls] => 42501 payments_not_allowed",
  "function start_payment_page(text,uuid,jsonb) [random] => 42501 payments_not_allowed",
  "function start_payment_page(text,uuid,jsonb) [shop] => 42501 payments_not_allowed",
  // The payment link's two (20270101003980), the same way.
  "function payment_link_look(text,text,text,text) [model] => 42501 payments_not_allowed",
  "function payment_link_look(text,text,text,text) [nulls] => 42501 payments_not_allowed",
  "function payment_link_look(text,text,text,text) [random] => 42501 payments_not_allowed",
  "function payment_link_look(text,text,text,text) [shop] => 42501 payments_not_allowed",
  "function payment_links_stale(text,uuid,uuid,integer) [model] => 42501 payments_not_allowed",
  "function payment_links_stale(text,uuid,uuid,integer) [nulls] => 42501 payments_not_allowed",
  "function payment_links_stale(text,uuid,uuid,integer) [random] => 42501 payments_not_allowed",
  "function payment_links_stale(text,uuid,uuid,integer) [shop] => 42501 payments_not_allowed",
  // The payment engine's seven (20270101003950), the same way.
  "function open_payment_page(text,uuid,uuid,jsonb) [model] => 42501 payments_not_allowed",
  "function open_payment_page(text,uuid,uuid,jsonb) [nulls] => 42501 payments_not_allowed",
  "function open_payment_page(text,uuid,uuid,jsonb) [random] => 42501 payments_not_allowed",
  "function open_payment_page(text,uuid,uuid,jsonb) [shop] => 42501 payments_not_allowed",
  "function payment_accounts_to_ask(text) [model] => 42501 payments_not_allowed",
  "function payment_accounts_to_ask(text) [nulls] => 42501 payments_not_allowed",
  "function payment_accounts_to_ask(text) [random] => 42501 payments_not_allowed",
  "function payment_accounts_to_ask(text) [shop] => 42501 payments_not_allowed",
  "function payment_changes_heard(text,uuid,text[],text,timestamp with time zone) [model] => 42501 payments_not_allowed",
  "function payment_changes_heard(text,uuid,text[],text,timestamp with time zone) [nulls] => 42501 payments_not_allowed",
  "function payment_changes_heard(text,uuid,text[],text,timestamp with time zone) [random] => 42501 payments_not_allowed",
  "function payment_changes_heard(text,uuid,text[],text,timestamp with time zone) [shop] => 42501 payments_not_allowed",
  "function payment_look(text,uuid) [model] => 42501 payments_not_allowed",
  "function payment_look(text,uuid) [nulls] => 42501 payments_not_allowed",
  "function payment_look(text,uuid) [random] => 42501 payments_not_allowed",
  "function payment_look(text,uuid) [shop] => 42501 payments_not_allowed",
  "function payment_looked(text,uuid,timestamp with time zone,boolean) [model] => 42501 payments_not_allowed",
  "function payment_looked(text,uuid,timestamp with time zone,boolean) [nulls] => 42501 payments_not_allowed",
  "function payment_looked(text,uuid,timestamp with time zone,boolean) [random] => 42501 payments_not_allowed",
  "function payment_looked(text,uuid,timestamp with time zone,boolean) [shop] => 42501 payments_not_allowed",
  "function payment_not_understood(text,uuid,timestamp with time zone,text,text,text) [model] => 42501 payments_not_allowed",
  "function payment_not_understood(text,uuid,timestamp with time zone,text,text,text) [nulls] => 42501 payments_not_allowed",
  "function payment_not_understood(text,uuid,timestamp with time zone,text,text,text) [random] => 42501 payments_not_allowed",
  "function payment_not_understood(text,uuid,timestamp with time zone,text,text,text) [shop] => 42501 payments_not_allowed",
  "function payment_pages_to_look_at(text,integer) [model] => 42501 payments_not_allowed",
  "function payment_pages_to_look_at(text,integer) [nulls] => 42501 payments_not_allowed",
  "function payment_pages_to_look_at(text,integer) [random] => 42501 payments_not_allowed",
  "function payment_pages_to_look_at(text,integer) [shop] => 42501 payments_not_allowed",
  // The card hold's two (20270101003960), the same way.
  "function hold_step(text,uuid,boolean) [model] => 42501 payments_not_allowed",
  "function hold_step(text,uuid,boolean) [nulls] => 42501 payments_not_allowed",
  "function hold_step(text,uuid,boolean) [random] => 42501 payments_not_allowed",
  "function hold_step(text,uuid,boolean) [shop] => 42501 payments_not_allowed",
  "function hold_step_done(text,uuid,text) [model] => 42501 payments_not_allowed",
  "function hold_step_done(text,uuid,text) [nulls] => 42501 payments_not_allowed",
  "function hold_step_done(text,uuid,text) [random] => 42501 payments_not_allowed",
  "function hold_step_done(text,uuid,text) [shop] => 42501 payments_not_allowed",
  // The booking page's two doors (20270101003900) and its photos' (20270101003920), the same way.
  "function book_from_page(text,text,jsonb) [model] => 42501 booking_not_allowed",
  "function book_from_page(text,text,jsonb) [nulls] => 42501 booking_not_allowed",
  "function book_from_page(text,text,jsonb) [random] => 42501 booking_not_allowed",
  "function book_from_page(text,text,jsonb) [shop] => 42501 booking_not_allowed",
  "function booking_page_photo(text,text,text,text) [model] => 42501 booking_not_allowed",
  "function booking_page_photo(text,text,text,text) [nulls] => 42501 booking_not_allowed",
  "function booking_page_photo(text,text,text,text) [random] => 42501 booking_not_allowed",
  "function booking_page_photo(text,text,text,text) [shop] => 42501 booking_not_allowed",
  "function show_booking_page(text,text,jsonb) [model] => 42501 booking_not_allowed",
  "function show_booking_page(text,text,jsonb) [nulls] => 42501 booking_not_allowed",
  "function show_booking_page(text,text,jsonb) [random] => 42501 booking_not_allowed",
  "function show_booking_page(text,text,jsonb) [shop] => 42501 booking_not_allowed",
  // Paying when booking (20270101003970): its two doors, the same way.
  "function booking_page_for_key(text,text,uuid) [model] => 42501 booking_not_allowed",
  "function booking_page_for_key(text,text,uuid) [nulls] => 42501 booking_not_allowed",
  "function booking_page_for_key(text,text,uuid) [random] => 42501 booking_not_allowed",
  "function booking_page_for_key(text,text,uuid) [shop] => 42501 booking_not_allowed",
  "function booking_page_standing(text,text,uuid) [model] => 42501 booking_not_allowed",
  "function booking_page_standing(text,text,uuid) [nulls] => 42501 booking_not_allowed",
  "function booking_page_standing(text,text,uuid) [random] => 42501 booking_not_allowed",
  "function booking_page_standing(text,text,uuid) [shop] => 42501 booking_not_allowed",
  "function stop_booking_page_payment(text,text,uuid) [model] => 42501 booking_not_allowed",
  "function stop_booking_page_payment(text,text,uuid) [nulls] => 42501 booking_not_allowed",
  "function stop_booking_page_payment(text,text,uuid) [random] => 42501 booking_not_allowed",
  "function stop_booking_page_payment(text,text,uuid) [shop] => 42501 booking_not_allowed",
  // The agreement by link's two (20270101003840), the same way.
  "function show_agreement_link(text,text,text) [model] => 42501 agreement_not_allowed",
  "function show_agreement_link(text,text,text) [nulls] => 42501 agreement_not_allowed",
  "function show_agreement_link(text,text,text) [random] => 42501 agreement_not_allowed",
  "function show_agreement_link(text,text,text) [shop] => 42501 agreement_not_allowed",
  "function sign_agreement_link(text,text,text,jsonb) [model] => 42501 agreement_not_allowed",
  "function sign_agreement_link(text,text,text,jsonb) [nulls] => 42501 agreement_not_allowed",
  "function sign_agreement_link(text,text,text,jsonb) [random] => 42501 agreement_not_allowed",
  "function sign_agreement_link(text,text,text,jsonb) [shop] => 42501 agreement_not_allowed",
];

describe("the anon sweep: nothing anon reaches answers 42501 that didn't before 2a", () => {
  let answers: string[];
  beforeAll(() => {
    const { out, failed } = sql(SWEEP);
    expect(failed).toBe("");
    answers = out.split("\n").filter((line) => line.includes(" => "));
  });

  it("sweeps every anon-visible table and every anon-executable function, the four marketplace helpers among them", () => {
    const tables = answers.filter((line) => line.startsWith("table "));
    const calls = answers.filter((line) => line.startsWith("function "));
    // Floors, not counts: a sweep that silently found nothing must fail.
    // On Supabase its own services' schemas add anon-readable tables; the
    // new stack has public's and extensions' only (25, PR 2e).
    expect(tables.length).toBeGreaterThanOrEqual(NEW_STACK ? 25 : 30);
    expect(calls.length).toBeGreaterThanOrEqual(4 * 20);
    for (const name of [
      "function is_admin() [nulls]",
      "function is_shop_member(uuid) [shop]",
      "function is_shop_owner(uuid) [shop]",
      "function shop_stats(uuid) [shop]",
      "table shops [read]",
      "table profiles [read]",
    ])
      expect(
        answers.some((line) => line.startsWith(`${name} => `)),
        name,
      ).toBe(true);
  });

  it("no answer is 42501 except the ones that were 42501 before and file storage's without its secret", () => {
    expect(
      answers.filter((line) => line.includes(" => 42501 ")).sort(),
    ).toEqual([...DENIED_BEFORE, ...DENIED_WITHOUT_SECRET].sort());
  });

  it("no answer names app_uid(), app_role() or platform_private", () => {
    expect(
      answers.filter((line) =>
        /app_uid|app_role|platform_private/.test(line.split(" => ")[1]),
      ),
    ).toEqual([]);
  });
});
