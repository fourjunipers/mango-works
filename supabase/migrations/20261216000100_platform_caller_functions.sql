-- The Neon move, PR 2a: every remaining direct auth.uid() and auth.role()
-- use points at platform_private.app_uid() and app_role()
-- (docs/platform/neon-move-plan.md §8a.1, point 11 (d) and point 6; decided
-- by Mark, 7 Dec 2026). Supabase first: the schema converges here, so that
-- the Neon baseline (stage 2, PR 2f) is a dump of this schema and every
-- function body, md5-guarded or not, hashes the same on both stacks.
--
-- BEHAVIOUR DOES NOT CHANGE FOR ANYONE. app_uid() and app_role() read
-- request.jwt.claims (sub, role), as auth.uid() and auth.role() do for every
-- real caller (PostgREST sets only that setting; caller-functions.test.ts
-- holds the two pairs equal for anon, an owner, staff, the service role, no
-- request, empty claims, malformed JSON, {}, a sub that isn't a uuid and a
-- role that isn't a string). The one difference is the older
-- request.jwt.claim.sub and .role settings, which auth.* read first.
-- PostgREST sets only request.jwt.claims; Supabase Storage sets the older
-- two as well, from the same token, so they hold the same sub and role and
-- the answers are the same (stage 0, 20261123000100).
--
-- What changes (app_uid() and app_role() themselves, then 26 functions,
-- 9 policies, 4 column defaults):
--   * app_uid() and app_role() (section 0b): no set clause, so Postgres can
--     inline them, and every function, type and operator in their bodies
--     named with pg_catalog in its place. The one named exception to "every
--     function sets search_path = ''"; the answers do not change.
--   * 26 functions, re-created from their latest definitions (each named
--     below), with nothing in the body changed but the call: every
--     `auth.uid()` becomes `platform_private.app_uid()` and every
--     `auth.role()` becomes `platform_private.app_role()`. 23 are security
--     definer, 3 invoker (platform.availability(), platform.booking_inputs(),
--     public.flag_bike_model_edit()). Their signature, language, volatility,
--     definer or invoker mode, search_path, owner, grants and comments stay
--     as they are: `create or replace` keeps the owner, the grants and the
--     comment, and the attributes are written again as they were (none has
--     a lock_timeout, a cost, a rows estimate or a strictness of its own).
--     Two bodies carry the call's name in a comment as well, `-- auth.role()
--     is null for a job inside the database` in platform_private.audit() and
--     public.shop_numbers_readable(); the replacement is textual, so those
--     two comments now name platform_private.app_role(), which is what the
--     next line calls. Nothing else in any body differs: the last section
--     checks every new body against the old one with the two replacements.
--   * 9 policies (`profiles` 3, `bookings`, `booking_events`, `reviews` 2,
--     `shop_contacts`, `platform.platform_admins`): `alter policy`, keeping
--     each one's command, roles (all `to authenticated`) and permissive
--     mode, and the `(select ...)` wrapping that makes the call an InitPlan.
--   * 4 column defaults (`created_by` on unit_blocks, stock_movements,
--     reservations; `recorded_by` on unit_renewals).
--
-- Why 26 and not the plan's 27: the 27 functions whose final body names
-- `auth.*` include platform.tenant_members(), which reads auth.users and
-- calls neither auth.uid() nor auth.role(). That read, the one in
-- platform_private.unit_renewals_set_recorded_by() (whose two auth.uid()
-- calls change here), the foreign keys into auth.users and the triggers on
-- it are PR 2b's (platform.users) and stay as they are. And the plan's "6
-- auth.role() uses in 4 functions" counted the two comments above: there
-- were 4 calls.
--
-- Who may call: nobody loses access, and no grant changes. app_uid() and
-- app_role() are executable only by authenticated and service_role (and
-- their owner), and anon has no USAGE on platform_private, where auth.uid()
-- had no limit. Checked object by object (point 11 (d)'s table, and on the
-- local stack before this migration):
--   * the 23 definer functions run as their owner, postgres, who owns both
--     functions: anon reaching public.is_admin(), is_shop_member(),
--     is_shop_owner() (executable by anon, used in anon-visible and storage
--     policies) gets the owner's rights inside them;
--   * the 3 invoker functions are reached only by roles that may execute
--     app_uid() and app_role(): availability() and booking_inputs() are
--     executable by authenticated, service_role, postgres and supabase_admin
--     only; flag_bike_model_edit() fires on writes to public.bike_models,
--     which only those four may make (anon has no insert or update there);
--   * the 9 policies are all `to authenticated`;
--   * the 4 defaults are on platform tables, where only authenticated,
--     service_role, postgres and supabase_admin may insert (anon has no
--     USAGE on schema platform);
--   * pg_cron runs as postgres; GoTrue's three triggers on auth.users and
--     auth.identities run definer functions owned by postgres and reach
--     none of these through their own rights; Storage's role reaches only
--     the definer helpers through its policies.
-- caller-functions.test.ts sweeps everything anon may read or execute and
-- holds the calls that answer 42501 to the one that did before.
--
-- Speed: with set search_path = '' Postgres never inlined app_uid() and
-- app_role(), and the definer helpers that policies call row by row each
-- gained one function call per row: the members' read of 5,033 bookings
-- went from 47 ms to 132 ms. Section 0b therefore re-creates the two with
-- no set clause and every name qualified, so they inline as auth.uid()
-- does (the review's F8, Mark, 7 Dec 2026). Measured before and after on
-- the same stack: PROGRESS, "Neon PR 2a".
--
-- Locks: the CLI applies this file in one transaction, so every lock it
-- takes is held until the commit. `create or replace function` takes no
-- table lock; the 9 `alter policy` and 4 `alter table ... set default`
-- statements (sections 27 and 28) each take their table's ACCESS EXCLUSIVE
-- lock, on 10 tables, and those add up: while the migration waits for one
-- table behind a long read, the tables it already holds block every new
-- read of them too. So section 27 starts with lock_timeout = '3s' for the
-- rest of the transaction: a lock not granted in 3 seconds raises 55P03,
-- the whole transaction rolls back with nothing written, and the push is
-- simply run again. The lock order of the booking functions is unchanged.
--
-- Ordering: after 20261214000100 (charge rules CR2) and 20261215000100;
-- to staging only after 20261214000100 has gone with CR3, and after
-- 20261215000100. No other open migration re-creates one of these 26; one
-- that does goes first, and this file re-hashes its bodies then.

-- 0. The functions, policies and defaults are as the earlier migrations left them --------

do $guard$
declare
  v_functions constant jsonb := jsonb_build_object(
    'platform.availability(uuid,jsonb)', 'ce99cff277950191ab19866ed949e7a3',
    'platform.booking_inputs(uuid,uuid,uuid[])', 'b34e7f4bdbcf992b0575b2431a6c549e',
    'platform_private.assert_can_change(platform.memberships,platform.platform_role)',
      'acfdb57e87a3ed23795c6724a31f86dc',
    'platform_private.audit(uuid,text,text,text,jsonb,jsonb)', 'bb132046c05aecd4ce33fc50362b6415',
    'platform_private.audit_row()', 'e5215b603f657a09865763fd5fa6efd8',
    'platform_private.check_timezone()', '51b331247f5e091ec601fa269adf42e3',
    'platform_private.has_role(uuid,platform.platform_role[])', '982db23236bc49f6ad3330671c5ddf5b',
    'platform_private.is_member(uuid)', '910985cc2f47b0ed32e3db6d99a65ac3',
    'platform_private.is_platform_admin()', 'aa852b3b0c1d39c83fa2431afd9cf3a8',
    'platform_private.my_role(uuid)', '7d010d21237812ca340698be720da517',
    'platform_private.my_tenant_ids(platform.platform_role[])', 'd3a9bf62d148028f28bf4e9916e5b948',
    'platform_private.platform_admins_audit()', 'b944c4517ea4abedc9f13c451dc81b9f',
    'platform_private.product_listings_switch_event()', '4043ff0cdbfe57411caf308142d7f906',
    'platform_private.stock_movements_guard()', '1c3df5b6a6d0cb4c3b543ebaccdca2a6',
    'platform_private.unit_renewals_set_recorded_by()', '5f339c0dcbdb47aa774aadbac2b7a55c',
    'public.accept_shop_invite(text)', '90f6db1bf9be574ef8eda4152005da76',
    'public.create_shop(text)', '4242c998e1ad9a5e5f12b40d5f28c4e4',
    'public.create_shop_invite(uuid)', '59312964a6f0e9a7e04653cef312b569',
    'public.flag_bike_model_edit()', 'e722ec6e72393f3ed5dea1a1bd4ec62f',
    'public.flag_model_child_edit()', '6eebbd5fe73200d68512a6f15a2fb3f7',
    'public.flag_shop_edit()', '5834ed8fd86d079ecc7f8a2d7ff64975',
    'public.is_admin()', 'd7481421ae7eec96c8e44bfd64799391',
    'public.is_shop_member(uuid)', '1e9f1fc4233853fc567089de5eb8e3f8',
    'public.is_shop_owner(uuid)', 'b77cc86d7ba12b1b4c25ab72d655a720',
    'public.shop_numbers_readable(uuid)', 'cff038d77ccac5964dffba936c03232d',
    'public.shop_readiness(uuid)', '7ea889d31cd17e2f27650d814ee0017a'
  );
  -- Command, roles, permissive mode and both expressions, deparsed with an
  -- empty search path.
  v_policies constant jsonb := jsonb_build_object(
    'platform.platform_admins Admins read their own row', '54808152f5332ebd0ac728eedacb64a3',
    'public.booking_events Customers read events of their own bookings',
      '84ebec6da6c2eef602a5351797ae5ffb',
    'public.bookings Customers read their own bookings', '04232c9c56e0021248c6c97d308213ed',
    'public.profiles Members read their teammates'' profiles', 'c292142112206a3b1000be340331cfde',
    'public.profiles Users read their own profile', '8c1ffdfb1582ad6755c323ddf331936b',
    'public.profiles Users update their own profile', 'a56592f7d5302ad7b608bf9df54ac1bc',
    'public.reviews Customers read their own reviews', '85192f92fecc6e6611e15b6fd209cb91',
    'public.reviews Customers review their own returned bookings',
      '415880968b13ebf40c36d6b36080e322',
    'public.shop_contacts Customers read contacts once a booking is confirmed',
      '2bbdeaa26f213695b6c6035c8ea7e6f9'
  );
  v_name text;
  v_md5 text;
  v_count int;
  v_search_path constant text := current_setting('search_path');
begin
  perform set_config('search_path', '', true);

  for v_name in select jsonb_object_keys(v_functions) loop
    select md5(p.prosrc) into v_md5
    from pg_proc p
    where p.oid = v_name::regprocedure;
    if v_md5 is distinct from v_functions ->> v_name then
      raise exception '% is not the body the earlier migrations left (md5 %, expected %)',
        v_name, v_md5, v_functions ->> v_name;
    end if;
  end loop;

  for v_name in select jsonb_object_keys(v_policies) loop
    select md5(p.polcmd::text || '|' || p.polroles::regrole[]::text || '|' ||
        p.polpermissive::text || '|' ||
        coalesce(pg_get_expr(p.polqual, p.polrelid), '-') || '|' ||
        coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '-'))
      into v_md5
    from pg_policy p
    where p.polrelid::regclass::text || ' ' || p.polname = v_name;
    if v_md5 is distinct from v_policies ->> v_name then
      raise exception 'policy % is not as the earlier migrations left it (md5 %, expected %)',
        v_name, v_md5, v_policies ->> v_name;
    end if;
  end loop;

  select count(*) into v_count
  from pg_attrdef d
  join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
  where (d.adrelid, a.attname) in (
      ('platform.unit_blocks'::regclass, 'created_by'),
      ('platform.stock_movements'::regclass, 'created_by'),
      ('platform.reservations'::regclass, 'created_by'),
      ('platform.unit_renewals'::regclass, 'recorded_by'))
    and pg_get_expr(d.adbin, d.adrelid) = 'auth.uid()';
  if v_count <> 4 then
    raise exception 'the four created_by and recorded_by defaults are not auth.uid() (% are)', v_count;
  end if;

  -- Nothing else in the three schemas reads auth.uid() or auth.role(): this
  -- migration is the whole convergence.
  select count(*) into v_count
  from pg_proc p
  where p.pronamespace in ('public'::regnamespace, 'platform'::regnamespace,
                           'platform_private'::regnamespace)
    and p.prosrc ~ 'auth\.(uid|role)\s*\('
    and not (p.oid::regprocedure::text = any (
      select k::regprocedure::text from jsonb_object_keys(v_functions) k));
  if v_count <> 0 then
    raise exception '% other function(s) read auth.uid() or auth.role(): re-point them here too', v_count;
  end if;

  -- app_uid() and app_role() as stage 1 (20261123000100) made them: these
  -- bodies, with set search_path = '' (section 0b re-creates them).
  select count(*) into v_count
  from pg_proc p
  where (p.oid, md5(p.prosrc)) in (
      ('platform_private.app_uid()'::regprocedure, '185148c2a93687d4574a2c66df66d3f3'),
      ('platform_private.app_role()'::regprocedure, 'd42dea270fbdd6311edf8d25e31804e4'))
    and p.proconfig = array['search_path=""'];
  if v_count <> 2 then
    raise exception 'app_uid() and app_role() are not as 20261123000100 left them (% are)', v_count;
  end if;

  perform set_config('search_path', v_search_path, true);
end;
$guard$;

-- What every one of them is now, to check against at the end (section 29).
create temporary table caller_functions_before as
select p.oid,
  p.prosrc,
  row(p.proname, p.pronamespace, p.proowner, p.prolang, p.procost, p.prorows,
      p.provariadic, p.prosupport, p.prokind, p.prosecdef, p.proleakproof,
      p.proisstrict, p.proretset, p.provolatile, p.proparallel, p.pronargs,
      p.pronargdefaults, p.prorettype, p.proargtypes, p.proallargtypes,
      p.proargmodes, p.proargnames, p.protrftypes, p.proconfig,
      p.proacl, pg_get_function_arguments(p.oid))::text as attributes,
  obj_description(p.oid, 'pg_proc') as comment
from pg_proc p
where p.pronamespace in ('public'::regnamespace, 'platform'::regnamespace,
                         'platform_private'::regnamespace)
  and p.prosrc ~ 'auth\.(uid|role)\s*\(';

create temporary table caller_policies_before as
select p.oid, p.polrelid, p.polname, p.polcmd, p.polpermissive, p.polroles,
  pg_get_expr(p.polqual, p.polrelid, false) as qual,
  pg_get_expr(p.polwithcheck, p.polrelid, false) as with_check
from pg_policy p
where coalesce(pg_get_expr(p.polqual, p.polrelid), '') ||
      coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') ~ 'auth\.(uid|role)\s*\(';

create temporary table caller_pair_before as
select p.oid,
  p.proconfig,
  row(p.proname, p.pronamespace, p.proowner, p.prolang, p.procost, p.prorows,
      p.provariadic, p.prosupport, p.prokind, p.prosecdef, p.proleakproof,
      p.proisstrict, p.proretset, p.provolatile, p.proparallel, p.pronargs,
      p.pronargdefaults, p.prorettype, p.proargtypes, p.proallargtypes,
      p.proargmodes, p.proargnames, p.protrftypes,
      p.proacl, pg_get_function_arguments(p.oid))::text as attributes,
  obj_description(p.oid, 'pg_proc') as comment
from pg_proc p
where p.oid in ('platform_private.app_uid()'::regprocedure,
                'platform_private.app_role()'::regprocedure);

-- 0b. app_uid() and app_role(): no set clause, every name qualified -----------------------
-- THE NAMED EXCEPTION to "every function sets search_path = ''" (neon-move-
-- plan.md point 11, the review's F8; Mark, 7 Dec 2026). Postgres never
-- inlines a function that has a set clause. auth.uid() has none and is
-- inlined; with the clause, app_uid() is called as a function every time,
-- and the definer helpers that policies call row by row (is_shop_member()
-- and the rest) call it once per row: the marketplace's members' read of
-- 5,033 bookings went from 47 ms to 132 ms (median, local, PROGRESS "Neon PR
-- 2a"). So the two lose the clause, and in its place every function, type
-- and operator in their bodies names pg_catalog: a caller's search path,
-- even one that lists pg_catalog after a schema of its own (which then
-- comes first), resolves nothing in them. nullif() is gone because it
-- finds its "=" through the search path: a case with operator(pg_catalog.=)
-- does the same (null and '' both answer null; anything else is cast). The
-- casts look nothing up by path once their type is named.
--
-- Everything else stays: the signature, language sql, stable, security
-- invoker, the owner, the grants (create or replace keeps them) and no
-- comment. The answers do not change for any claims (caller-functions.test.ts
-- holds both against auth.uid() and auth.role(), and under a hostile search
-- path); section 29 checks that the set clause is the only attribute that
-- changed.

create or replace function platform_private.app_uid()
returns uuid
language sql
stable
as $$
  select (
    (case
      when pg_catalog.current_setting('request.jwt.claims', true)
           operator(pg_catalog.=) ''::pg_catalog.text
        then null
      else pg_catalog.current_setting('request.jwt.claims', true)
    end)::pg_catalog.jsonb operator(pg_catalog.->>) 'sub'::pg_catalog.text
  )::pg_catalog.uuid
$$;

create or replace function platform_private.app_role()
returns text
language sql
stable
as $$
  select (case
      when pg_catalog.current_setting('request.jwt.claims', true)
           operator(pg_catalog.=) ''::pg_catalog.text
        then null
      else pg_catalog.current_setting('request.jwt.claims', true)
    end)::pg_catalog.jsonb operator(pg_catalog.->>) 'role'::pg_catalog.text
$$;

-- 1 to 26. The functions, each from its latest definition, the call re-pointed ------------

-- 1. platform.availability(), from 20261116000300 (its latest definition)
create or replace function platform.availability(p_tenant_id uuid, p_items jsonb)
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $function$
declare
  v_item jsonb;
  v_key text;
  v_i integer;
  v_product record;
  v_product_id uuid;
  v_location_id uuid;
  v_start timestamptz;
  v_end timestamptz;
  v_period tstzrange;
  v_stock integer;
  v_free integer;
  v_demand integer;
  v_listing jsonb;
  v_out jsonb := '[]'::jsonb;
begin
  if (select platform_private.app_role()) is distinct from 'service_role' then
    if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('read')) then
      raise exception 'not_allowed' using errcode = '42501';
    end if;
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
    or jsonb_array_length(p_items) not between 1 and 200
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  for v_i in 0..jsonb_array_length(p_items) - 1 loop
    v_item := p_items -> v_i;
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(v_item) loop
      if v_key not in ('product_id', 'location_id', 'starts_at', 'ends_at') then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
    v_product_id := platform_private.json_uuid(v_item, 'product_id', 'invalid_request');
    v_location_id := platform_private.json_uuid(v_item, 'location_id', 'invalid_request');
    v_start := platform_private.json_time(v_item, 'starts_at', 'invalid_request');
    v_end := platform_private.json_time(v_item, 'ends_at', 'invalid_request');
    if v_product_id is null or v_location_id is null
      or v_start is null or v_end is null or v_end <= v_start
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;

    -- Not found, retired, or another shop's: the same answer.
    -- The buffers in force: the product's own, else for a vehicle the shop's.
    select p.id, p.type,
      coalesce(p.buffer_before_minutes,
        case when p.type = 'vehicle' then t.buffer_before_minutes end) as buffer_before_minutes,
      coalesce(p.buffer_after_minutes,
        case when p.type = 'vehicle' then t.buffer_after_minutes end) as buffer_after_minutes
    into v_product
    from platform.products p
    join platform.tenants t on t.id = p.tenant_id
    where p.id = v_product_id and p.tenant_id = p_tenant_id and p.retired_at is null;
    if not found then
      raise exception 'product_not_found' using errcode = 'P0001';
    end if;
    if not exists (
      select 1 from platform.locations l
      where l.id = v_location_id and l.tenant_id = p_tenant_id
    ) then
      raise exception 'location_not_found' using errcode = 'P0001';
    end if;

    -- The window as reserve() widens it.
    v_period := tstzrange(
      v_start - make_interval(mins => coalesce(v_product.buffer_before_minutes, 0)),
      v_end + make_interval(mins => coalesce(v_product.buffer_after_minutes, 0)),
      '[)');

    v_stock := null;
    v_free := null;
    v_demand := 0;
    if v_product.type = 'sale_item' then
      -- Sold, not reserved: what the ledger has on hand.
      select coalesce(sum(m.quantity), 0)::integer into v_stock
      from platform.stock_movements m
      where m.product_id = v_product_id and m.location_id = v_location_id;
      v_free := v_stock;
    elsif v_product.type <> 'service' then
      select count(*)::integer into v_stock
      from platform.units u
      where u.product_id = v_product_id and u.location_id = v_location_id
        and u.status = 'active';
      select count(*)::integer into v_free
      from platform_private.free_units(v_product_id, v_location_id, v_period);
      v_demand := platform_private.shortage_demand(v_product_id, v_location_id, v_period);
    end if;

    select jsonb_build_object(
      'enabled', l.enabled,
      'instant_units', l.instant_units,
      'request_units', l.request_units,
      'mm_held', k.held,
      'mm_instant', k.instant,
      'mm_request', k.request)
    into v_listing
    from platform.product_listings l
    cross join lateral platform_private.marketplace_peaks(l.product_id, v_period) k
    where l.product_id = v_product_id;
    if not found then
      v_listing := null;
    end if;

    v_out := v_out || jsonb_build_object(
      'product_id', v_product_id,
      'location_id', v_location_id,
      'type', v_product.type,
      'stock', v_stock,
      'free', v_free,
      'shortage_demand', v_demand,
      'available', case when v_free is not null then greatest(v_free - v_demand, 0) end,
      'unlimited', v_product.type = 'service',
      'marketplace', v_listing);
  end loop;
  return v_out;
end;
$function$;

-- 2. platform.booking_inputs(), from 20261116000300 (its latest definition)
create or replace function platform.booking_inputs(p_tenant_id uuid, p_location_id uuid, p_product_ids uuid[])
returns jsonb
language plpgsql
stable
security invoker
set search_path = ''
as $function$
begin
  if (select platform_private.app_role()) is distinct from 'service_role' then
    if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('read')) then
      raise exception 'not_allowed' using errcode = '42501';
    end if;
  end if;
  if p_location_id is null or p_product_ids is null
    or cardinality(p_product_ids) not between 1 and 200
    or array_position(p_product_ids, null) is not null
    or cardinality(p_product_ids) <> (select count(distinct i) from unnest(p_product_ids) i)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if not exists (
    select 1 from platform.locations l
    where l.id = p_location_id and l.tenant_id = p_tenant_id
  ) then
    raise exception 'location_not_found' using errcode = 'P0001';
  end if;
  -- Not found, retired, or another shop's: the same answer.
  if exists (
    select 1 from unnest(p_product_ids) i
    where not exists (
      select 1 from platform.products p
      where p.id = i and p.tenant_id = p_tenant_id and p.retired_at is null
    )
  ) then
    raise exception 'product_not_found' using errcode = 'P0001';
  end if;

  return jsonb_build_object(
    'shop', (
      select jsonb_build_object(
        'currency', t.currency,
        'allow_overbooking', t.allow_overbooking,
        'hold_minutes', t.hold_minutes,
        'buffer_before_minutes', t.buffer_before_minutes,
        'buffer_after_minutes', t.buffer_after_minutes)
      from platform.tenants t
      where t.id = p_tenant_id
    ),
    'location', (
      select jsonb_build_object(
        'id', l.id,
        'timezone', l.timezone,
        'min_notice_hours', l.min_notice_hours,
        'booking_cutoff_minutes', l.booking_cutoff_minutes,
        'min_days_advance', l.min_days_advance,
        'min_days_walkin', l.min_days_walkin,
        'hours', (
          select coalesce(jsonb_agg(
            jsonb_build_object(
              'weekday', h.weekday,
              'open', to_char(h.open, 'HH24:MI:SS'),
              'close', to_char(h.close, 'HH24:MI:SS'))
            order by h.weekday), '[]'::jsonb)
          from platform.location_hours h
          where h.location_id = l.id
        ),
        'closures', (
          select coalesce(jsonb_agg(
            jsonb_build_object(
              'start_date', c.start_date,
              'end_date', c.end_date,
              'repeats_yearly', c.repeats_yearly)
            order by c.start_date, c.id), '[]'::jsonb)
          from platform.location_closures c
          where c.location_id = l.id
        ))
      from platform.locations l
      where l.id = p_location_id and l.tenant_id = p_tenant_id
    ),
    'products', (
      select jsonb_agg(
        jsonb_build_object(
          'product_id', p.id,
          'type', p.type,
          'buffer_before_minutes', coalesce(
            p.buffer_before_minutes,
            case when p.type = 'vehicle' then t.buffer_before_minutes end),
          'buffer_after_minutes', coalesce(
            p.buffer_after_minutes,
            case when p.type = 'vehicle' then t.buffer_after_minutes end),
          'min_days_advance', p.min_days_advance,
          'min_days_walkin', p.min_days_walkin,
          'listing', case when g.product_id is not null then jsonb_build_object(
            'enabled', g.enabled,
            'instant_units', g.instant_units,
            'request_units', g.request_units,
            'lead_time_hours', g.lead_time_hours,
            'ready_now', g.ready_now) end)
        order by i.ord)
      from unnest(p_product_ids) with ordinality i(id, ord)
      join platform.products p on p.id = i.id and p.tenant_id = p_tenant_id
      join platform.tenants t on t.id = p.tenant_id
      left join platform.product_listings g on g.product_id = p.id
    ));
end;
$function$;

-- 3. platform_private.assert_can_change(), from 20261110000100 (its latest definition)
create or replace function platform_private.assert_can_change(p_membership platform.memberships, p_new_role platform.platform_role)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  caller_role platform.platform_role;
begin
  select role into caller_role
  from platform.memberships
  where tenant_id = p_membership.tenant_id and user_id = (select platform_private.app_uid());

  if caller_role is null or caller_role not in ('owner', 'manager') then
    raise exception 'Only owners and managers can change the team'
      using errcode = '42501';
  end if;

  if caller_role = 'manager' and (
    p_membership.role in ('owner', 'manager')
    or p_new_role in ('owner', 'manager')
  ) then
    raise exception 'Managers can only change staff, mechanics and drivers'
      using errcode = '42501';
  end if;

  if p_membership.role = 'owner'
    and (p_new_role is null or p_new_role <> 'owner')
    and not exists (
      select 1 from platform.memberships
      where tenant_id = p_membership.tenant_id
        and role = 'owner'
        and id <> p_membership.id
    )
  then
    raise exception 'A shop needs at least one owner'
      using errcode = 'P0001';
  end if;
end;
$function$;

-- 4. platform_private.audit(), from 20261111000800 (its latest definition)
create or replace function platform_private.audit(p_tenant_id uuid, p_entity text, p_entity_id text, p_action text, p_before jsonb DEFAULT NULL::jsonb, p_after jsonb DEFAULT NULL::jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $function$
begin
  -- platform_private.app_role() is null for a job inside the database (pg_cron, a migration).
  if coalesce((select platform_private.app_role()), 'service_role') <> 'service_role'
    and not platform_private.is_member(p_tenant_id)
    and not platform_private.is_platform_admin()
  then
    raise exception 'audit_not_allowed' using errcode = '42501';
  end if;

  insert into platform.audit_events (tenant_id, entity, entity_id, action, actor, before, after)
  values (p_tenant_id, p_entity, p_entity_id, p_action, (select platform_private.app_uid()), p_before, p_after);
end;
$function$;

-- 5. platform_private.audit_row(), from 20261110000200 (its latest definition)
create or replace function platform_private.audit_row()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  v_old jsonb := case when tg_op <> 'INSERT' then to_jsonb(old) end;
  v_new jsonb := case when tg_op <> 'DELETE' then to_jsonb(new) end;
  v_row jsonb := coalesce(v_new, v_old);
  v_id_column text := coalesce(tg_argv[0], 'id');
  v_tenant uuid;
  v_before jsonb;
  v_after jsonb;
begin
  v_tenant := case
    when tg_table_name = 'tenants' then (v_row ->> 'id')::uuid
    else (v_row ->> 'tenant_id')::uuid
  end;
  -- The whole tenant is being deleted: its audit rows go with it.
  if not exists (select 1 from platform.tenants where id = v_tenant) then
    return null;
  end if;

  if tg_op = 'UPDATE' then
    select jsonb_object_agg(n.key, n.value), jsonb_object_agg(n.key, v_old -> n.key)
    into v_after, v_before
    from jsonb_each(v_new) n
    where n.key <> 'updated_at' and n.value is distinct from v_old -> n.key;
    if v_after is null then
      return null;
    end if;
  else
    v_before := v_old;
    v_after := v_new;
  end if;

  insert into platform.audit_events (tenant_id, entity, entity_id, action, actor, before, after)
  values (v_tenant, tg_table_name, v_row ->> v_id_column, lower(tg_op), (select platform_private.app_uid()), v_before, v_after);
  return null;
end;
$function$;

-- 6. platform_private.check_timezone(), from 20261110000300 (its latest definition)
create or replace function platform_private.check_timezone()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
begin
  begin
    perform now() at time zone new.timezone;
  exception
    when invalid_parameter_value then
      raise exception 'Unknown time zone: %', new.timezone using errcode = '22023';
  end;

  if tg_op = 'UPDATE'
    and new.timezone is distinct from old.timezone
    and (select platform_private.app_uid()) is not null
    and platform_private.my_role(new.tenant_id) is distinct from 'owner'
  then
    raise exception 'Only an owner can change a location''s time zone'
      using errcode = '42501';
  end if;
  return new;
end;
$function$;

-- 7. platform_private.has_role(), from 20261110000100 (its latest definition)
create or replace function platform_private.has_role(p_tenant_id uuid, p_roles platform.platform_role[])
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1 from platform.memberships
    where tenant_id = p_tenant_id
      and user_id = (select platform_private.app_uid())
      and role = any (p_roles)
  );
$function$;

-- 8. platform_private.is_member(), from 20261110000100 (its latest definition)
create or replace function platform_private.is_member(p_tenant_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1 from platform.memberships
    where tenant_id = p_tenant_id and user_id = (select platform_private.app_uid())
  );
$function$;

-- 9. platform_private.is_platform_admin(), from 20261110000100 (its latest definition)
create or replace function platform_private.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1 from platform.platform_admins where user_id = (select platform_private.app_uid())
  );
$function$;

-- 10. platform_private.my_role(), from 20261110000100 (its latest definition)
create or replace function platform_private.my_role(p_tenant_id uuid)
returns platform.platform_role
language sql
stable
security definer
set search_path = ''
as $function$
  select role from platform.memberships
  where tenant_id = p_tenant_id and user_id = (select platform_private.app_uid());
$function$;

-- 11. platform_private.my_tenant_ids(), from 20261110000100 (its latest definition)
create or replace function platform_private.my_tenant_ids(p_roles platform.platform_role[] DEFAULT NULL::platform.platform_role[])
returns uuid[]
language sql
stable
security definer
set search_path = ''
as $function$
  select coalesce(array_agg(tenant_id), '{}')
  from platform.memberships
  where user_id = (select platform_private.app_uid())
    and (p_roles is null or role = any (p_roles));
$function$;

-- 12. platform_private.platform_admins_audit(), from 20261119000100 (its latest definition)
create or replace function platform_private.platform_admins_audit()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  v_role text := nullif(current_setting('role', true), 'none');
begin
  insert into platform.platform_admin_events (actor, db_role, operation, user_id, old_row, new_row)
  values (
    (select platform_private.app_uid()),
    coalesce(nullif(v_role, ''), session_user::text),
    lower(tg_op),
    case when tg_op = 'DELETE' then old.user_id else new.user_id end,
    case when tg_op <> 'INSERT' then to_jsonb(old) end,
    case when tg_op <> 'DELETE' then to_jsonb(new) end
  );
  return null;
end;
$function$;

-- 13. platform_private.product_listings_switch_event(), from 20261114000200 (its latest definition)
create or replace function platform_private.product_listings_switch_event()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  v_was boolean := case when tg_op = 'UPDATE' then old.enabled else false end;
begin
  if new.enabled is distinct from v_was then
    insert into platform.audit_events (tenant_id, entity, entity_id, action, actor, before, after)
    values (
      new.tenant_id, 'products', new.product_id::text,
      case when new.enabled then 'listing_on' else 'listing_off' end,
      (select platform_private.app_uid()),
      jsonb_build_object('enabled', v_was),
      jsonb_build_object('enabled', new.enabled)
    );
  end if;
  return null;
end;
$function$;

-- 14. platform_private.stock_movements_guard(), from 20261113000300 (its latest definition)
create or replace function platform_private.stock_movements_guard()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
begin
  new.created_by := (select platform_private.app_uid());
  perform platform_private.lock_product_stock(new.product_id, array[new.location_id]);
  if new.quantity + coalesce((
    select sum(m.quantity) from platform.stock_movements m
    where m.product_id = new.product_id and m.location_id = new.location_id
  ), 0) < 0 then
    raise exception 'stock_below_zero' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

-- 15. platform_private.unit_renewals_set_recorded_by(), from 20261119000100 (its latest definition)
create or replace function platform_private.unit_renewals_set_recorded_by()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
begin
  if tg_op = 'INSERT' then
    if (select platform_private.app_uid()) is null then
      raise exception 'recorded_by_required' using errcode = '42501';
    end if;
    new.recorded_by := (select platform_private.app_uid());
  elsif new.recorded_by is distinct from old.recorded_by then
    if new.recorded_by is null
      and not exists (select 1 from auth.users u where u.id = old.recorded_by)
    then
      return new;
    end if;
    new.recorded_by := old.recorded_by;
  end if;
  return new;
end;
$function$;

-- 16. public.accept_shop_invite(), from 20261104000500 (its latest definition)
create or replace function public.accept_shop_invite(p_token text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  uid uuid := (select platform_private.app_uid());
  invite public.shop_invites;
begin
  if uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  select * into invite from public.shop_invites
  where token_hash = extensions.digest(coalesce(p_token, ''), 'sha256')
    and used_at is null
    and expires_at > now()
  for update;
  if not found then
    raise exception 'invalid or expired invite' using errcode = 'P0002';
  end if;

  insert into public.shop_members (shop_id, user_id, role)
  values (invite.shop_id, uid, 'staff')
  on conflict (shop_id, user_id) do nothing;
  update public.shop_invites set used_at = now(), used_by = uid where id = invite.id;
  update public.profiles set role = 'vendor_staff' where id = uid and role = 'customer';
  return invite.shop_id;
end;
$function$;

-- 17. public.create_shop(), from 20261104000500 (its latest definition)
create or replace function public.create_shop(p_name text)
returns uuid
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  uid uuid := (select platform_private.app_uid());
  clean_name text := trim(coalesce(p_name, ''));
  base text;
  candidate text;
  n int := 1;
  new_id uuid;
begin
  if uid is null then
    raise exception 'not signed in' using errcode = '42501';
  end if;
  if length(clean_name) not between 2 and 80 then
    raise exception 'shop name must be 2–80 characters' using errcode = '22023';
  end if;

  base := public.slugify(clean_name);
  if base = '' then
    base := 'shop';
  end if;
  candidate := base;
  while exists (select 1 from public.shops where slug = candidate) loop
    n := n + 1;
    candidate := base || '-' || n;
  end loop;

  insert into public.shops (name, slug) values (clean_name, candidate)
  returning id into new_id;
  insert into public.shop_members (shop_id, user_id, role) values (new_id, uid, 'owner');
  insert into public.shop_policies (shop_id) values (new_id);
  insert into public.shop_contacts (shop_id) values (new_id);
  update public.profiles set role = 'vendor_staff' where id = uid and role = 'customer';
  return new_id;
end;
$function$;

-- 18. public.create_shop_invite(), from 20261104000500 (its latest definition)
create or replace function public.create_shop_invite(p_shop_id uuid)
returns text
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  token text;
begin
  if not public.is_shop_owner(p_shop_id) then
    raise exception 'only the shop owner can invite' using errcode = '42501';
  end if;
  token := rtrim(translate(encode(extensions.gen_random_bytes(24), 'base64'), '+/', '-_'), '=');
  insert into public.shop_invites (shop_id, token_hash, created_by)
  values (p_shop_id, extensions.digest(token, 'sha256'), (select platform_private.app_uid()));
  return token;
end;
$function$;

-- 19. public.flag_bike_model_edit(), from 20261108000100 (its latest definition)
create or replace function public.flag_bike_model_edit()
returns trigger
language plpgsql
volatile
security invoker
set search_path = ''
as $function$
begin
  if (select platform_private.app_uid()) is not null
    and public.is_shop_live(new.shop_id)
    and (
      tg_op = 'INSERT'
      or new.catalog_id is distinct from old.catalog_id
      or new.photos is distinct from old.photos
      or new.deposit_amount is distinct from old.deposit_amount
    )
  then
    new.flagged_for_review := true;
  end if;
  return new;
end;
$function$;

-- 20. public.flag_model_child_edit(), from 20261104000500 (its latest definition)
create or replace function public.flag_model_child_edit()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  model_id uuid := coalesce(new.bike_model_id, old.bike_model_id);
begin
  if (select platform_private.app_uid()) is not null then
    update public.bike_models m
    set flagged_for_review = true
    where m.id = model_id
      and not m.flagged_for_review
      and public.is_shop_live(m.shop_id);
  end if;
  return null;
end;
$function$;

-- 21. public.flag_shop_edit(), from 20261104000500 (its latest definition)
create or replace function public.flag_shop_edit()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  target uuid;
begin
  if (select platform_private.app_uid()) is null then
    return null;
  end if;
  if tg_table_name = 'shop_extra_models' then
    target := public.shop_extra_shop_id(coalesce(new.extra_id, old.extra_id));
  else
    target := coalesce(new.shop_id, old.shop_id);
  end if;
  update public.shops
  set flagged_for_review = true
  where id = target and status = 'live' and not flagged_for_review;
  return null;
end;
$function$;

-- 22. public.is_admin(), from 20261104000800 (its latest definition)
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1 from public.profiles where id = (select platform_private.app_uid()) and role = 'admin'
  );
$function$;

-- 23. public.is_shop_member(), from 20261024000300 (its latest definition)
create or replace function public.is_shop_member(p_shop_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1 from public.shop_members
    where shop_id = p_shop_id and user_id = (select platform_private.app_uid())
  );
$function$;

-- 24. public.is_shop_owner(), from 20261024000300 (its latest definition)
create or replace function public.is_shop_owner(p_shop_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1 from public.shop_members
    where shop_id = p_shop_id and user_id = (select platform_private.app_uid()) and role = 'owner'
  );
$function$;

-- 25. public.shop_numbers_readable(), from 20261120000100 (its latest definition)
create or replace function public.shop_numbers_readable(p_shop_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select
    -- platform_private.app_role() is null for a job inside the database.
    coalesce((select platform_private.app_role()), 'service_role') = 'service_role'
    or public.is_shop_live(p_shop_id)
    or public.is_shop_member(p_shop_id);
$function$;

-- 26. public.shop_readiness(), from 20261108000100 (its latest definition)
create or replace function public.shop_readiness(p_shop_id uuid)
returns text[]
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  missing text[] := '{}';
  s public.shops;
begin
  if (select platform_private.app_uid()) is not null and not public.is_shop_member(p_shop_id) then
    raise exception 'not a member of this shop' using errcode = '42501';
  end if;
  select * into s from public.shops where id = p_shop_id;
  if not found then
    raise exception 'shop not found' using errcode = 'P0002';
  end if;

  if s.about is null or length(trim(s.about)) < 20 then
    missing := missing || 'about'::text;
  end if;
  if cardinality(s.photos) = 0 then
    missing := missing || 'shop_photo'::text;
  end if;
  if s.location is null then
    missing := missing || 'location'::text;
  end if;
  if not exists (select 1 from public.shop_hours where shop_id = p_shop_id) then
    missing := missing || 'hours'::text;
  end if;
  if not exists (
    select 1 from public.shop_contacts
    where shop_id = p_shop_id
      and coalesce(whatsapp, line_id, phone) is not null
  ) then
    missing := missing || 'contact'::text;
  end if;
  if not exists (
    select 1 from public.bike_models where shop_id = p_shop_id and visible
  ) then
    missing := missing || 'model'::text;
  end if;
  if exists (
    select 1 from public.bike_models
    where shop_id = p_shop_id and visible and cardinality(photos) = 0
  ) then
    missing := missing || 'model_photo'::text;
  end if;
  if exists (
    select 1 from public.bike_models m
    where m.shop_id = p_shop_id and m.visible
      and (select count(*) from public.price_days p where p.bike_model_id = m.id) < 30
  ) then
    missing := missing || 'model_prices'::text;
  end if;
  return missing;
end;
$function$;

-- From here on each statement takes a table's ACCESS EXCLUSIVE lock, held to
-- the end of the file's one transaction: give up on any of them after 3
-- seconds (55P03, nothing written) rather than queue every read of the
-- tables already taken behind a long one (the header's "Lock order").
select set_config('lock_timeout', '3s', true);

-- 27. The 9 policies: the same expressions, the call re-pointed ----------------------------
-- Each as first written (the migration named), `(select auth.uid())` now
-- `(select platform_private.app_uid())`. Command, roles and permissive
-- mode are not restated, so `alter policy` keeps them.

-- 20261024000200_profiles
alter policy "Users read their own profile" on public.profiles
using (id = (select platform_private.app_uid()));

alter policy "Users update their own profile" on public.profiles
using (id = (select platform_private.app_uid()))
with check (id = (select platform_private.app_uid()));

-- 20261024000300_shops
alter policy "Members read their teammates' profiles" on public.profiles
using (
  exists (
    select 1
    from public.shop_members mine
    join public.shop_members theirs on theirs.shop_id = mine.shop_id
    where mine.user_id = (select platform_private.app_uid()) and theirs.user_id = profiles.id
  )
);

-- 20261024000600_bookings
alter policy "Customers read their own bookings" on public.bookings
using (customer_id = (select platform_private.app_uid()));

alter policy "Customers read events of their own bookings" on public.booking_events
using (
  exists (
    select 1 from public.bookings b
    where b.id = booking_id and b.customer_id = (select platform_private.app_uid())
  )
);

alter policy "Customers read their own reviews" on public.reviews
using (
  exists (
    select 1 from public.bookings b
    where b.id = booking_id and b.customer_id = (select platform_private.app_uid())
  )
);

alter policy "Customers review their own returned bookings" on public.reviews
with check (
  exists (
    select 1 from public.bookings b
    where b.id = booking_id
      and b.customer_id = (select platform_private.app_uid())
      and b.status = 'returned'
  )
);

alter policy "Customers read contacts once a booking is confirmed" on public.shop_contacts
using (
  exists (
    select 1 from public.bookings b
    where b.shop_id = shop_contacts.shop_id
      and b.customer_id = (select platform_private.app_uid())
      and b.status in ('confirmed_unpaid', 'paid', 'picked_up', 'returned')
  )
);

-- 20261110000100_platform_schema
alter policy "Admins read their own row" on platform.platform_admins
using (user_id = (select platform_private.app_uid()));

-- 28. The 4 column defaults ----------------------------------------------------------------
-- From 20261110000500 (unit_blocks), 20261111000200 (unit_renewals),
-- 20261113000300 (stock_movements), 20261116000100 (reservations).
alter table platform.unit_blocks alter column created_by set default platform_private.app_uid();
alter table platform.unit_renewals alter column recorded_by set default platform_private.app_uid();
alter table platform.stock_movements alter column created_by set default platform_private.app_uid();
alter table platform.reservations alter column created_by set default platform_private.app_uid();

-- 29. Only the calls changed, and none is left ---------------------------------------------

do $check$
declare
  r record;
  v_count int;
begin
  -- Every function: the same attributes, owner, grants and comment, and the
  -- body before with the two replacements, character for character.
  for r in
    select b.oid::regprocedure::text as name,
      b.attributes = row(p.proname, p.pronamespace, p.proowner, p.prolang, p.procost,
        p.prorows, p.provariadic, p.prosupport, p.prokind, p.prosecdef, p.proleakproof,
        p.proisstrict, p.proretset, p.provolatile, p.proparallel, p.pronargs,
        p.pronargdefaults, p.prorettype, p.proargtypes, p.proallargtypes,
        p.proargmodes, p.proargnames, p.protrftypes, p.proconfig,
        p.proacl, pg_get_function_arguments(p.oid))::text as same_attributes,
      b.comment is not distinct from obj_description(p.oid, 'pg_proc') as same_comment,
      p.prosrc = replace(replace(b.prosrc, 'auth.uid()', 'platform_private.app_uid()'),
                         'auth.role()', 'platform_private.app_role()') as same_body
    from caller_functions_before b
    left join pg_proc p on p.oid = b.oid
  loop
    if r.same_attributes is not true or r.same_comment is not true or r.same_body is not true then
      raise exception '% changed beyond its call (attributes %, comment %, body %)',
        r.name, r.same_attributes, r.same_comment, r.same_body;
    end if;
  end loop;

  select count(*) into v_count from caller_functions_before;
  if v_count <> 26 then
    raise exception 'expected 26 functions, re-pointed %', v_count;
  end if;

  -- Every policy: the same table, name, command, permissive mode and roles,
  -- and each expression the one before with the call re-pointed (deparsed
  -- in this session both times).
  for r in
    select b.polrelid::regclass::text || ' ' || b.polname as name,
      p.oid is not null
        and (p.polrelid, p.polname, p.polcmd, p.polpermissive, p.polroles)
          = (b.polrelid, b.polname, b.polcmd, b.polpermissive, b.polroles)
        and pg_get_expr(p.polqual, p.polrelid, false) is not distinct from
          replace(b.qual, '( SELECT auth.uid() AS uid)',
                  '( SELECT platform_private.app_uid() AS app_uid)')
        and pg_get_expr(p.polwithcheck, p.polrelid, false) is not distinct from
          replace(b.with_check, '( SELECT auth.uid() AS uid)',
                  '( SELECT platform_private.app_uid() AS app_uid)') as same
    from caller_policies_before b
    left join pg_policy p on p.oid = b.oid
  loop
    if not r.same then
      raise exception 'policy % changed beyond its call', r.name;
    end if;
  end loop;

  select count(*) into v_count from caller_policies_before;
  if v_count <> 9 then
    raise exception 'expected 9 policies, re-pointed %', v_count;
  end if;

  -- The 4 column defaults are app_uid() now.
  select count(*) into v_count
  from pg_attrdef d
  join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum
  where (d.adrelid, a.attname) in (
      ('platform.unit_blocks'::regclass, 'created_by'),
      ('platform.stock_movements'::regclass, 'created_by'),
      ('platform.reservations'::regclass, 'created_by'),
      ('platform.unit_renewals'::regclass, 'recorded_by'))
    and pg_get_expr(d.adbin, d.adrelid) = 'platform_private.app_uid()';
  if v_count <> 4 then
    raise exception 'the four created_by and recorded_by defaults are not app_uid() (% are)', v_count;
  end if;

  -- No function body, column default or policy in the three schemas reads
  -- auth.uid() or auth.role() any more.
  select count(*) into v_count
  from (
    select 1 from pg_proc p
    where p.pronamespace in ('public'::regnamespace, 'platform'::regnamespace,
                             'platform_private'::regnamespace)
      and p.prosrc ~ 'auth\.(uid|role)\s*\('
    union all
    select 1 from pg_attrdef d join pg_class c on c.oid = d.adrelid
    where c.relnamespace in ('public'::regnamespace, 'platform'::regnamespace,
                             'platform_private'::regnamespace)
      and pg_get_expr(d.adbin, d.adrelid) ~ 'auth\.(uid|role)\s*\('
    union all
    select 1 from pg_policy p join pg_class c on c.oid = p.polrelid
    where c.relnamespace in ('public'::regnamespace, 'platform'::regnamespace,
                             'platform_private'::regnamespace)
      and coalesce(pg_get_expr(p.polqual, p.polrelid), '') ||
          coalesce(pg_get_expr(p.polwithcheck, p.polrelid), '') ~ 'auth\.(uid|role)\s*\('
  ) s;
  if v_count <> 0 then
    raise exception '% direct auth.uid() or auth.role() use(s) left', v_count;
  end if;

  -- app_uid() and app_role() (section 0b): the same function, the same
  -- attributes, owner, grants and comment; the set clause, which was
  -- search_path = '', is gone; and the bodies are the two written above.
  for r in
    select b.oid::regprocedure::text as name,
      p.oid is not null
        and b.attributes = row(p.proname, p.pronamespace, p.proowner, p.prolang, p.procost,
          p.prorows, p.provariadic, p.prosupport, p.prokind, p.prosecdef, p.proleakproof,
          p.proisstrict, p.proretset, p.provolatile, p.proparallel, p.pronargs,
          p.pronargdefaults, p.prorettype, p.proargtypes, p.proallargtypes,
          p.proargmodes, p.proargnames, p.protrftypes,
          p.proacl, pg_get_function_arguments(p.oid))::text
        and b.comment is not distinct from obj_description(p.oid, 'pg_proc')
        and b.proconfig = array['search_path=""']
        and p.proconfig is null
        and md5(p.prosrc) = case p.proname
          when 'app_uid' then '1e2b0b9f00436619662bcf7ad4f9d4b0'
          when 'app_role' then '32e8eaf14b8918a0cc1c09bfc54a6137'
        end as same
    from caller_pair_before b
    left join pg_proc p on p.oid = b.oid
  loop
    if not r.same then
      raise exception '% is not as section 0b means it to be', r.name;
    end if;
  end loop;

  select count(*) into v_count from caller_pair_before;
  if v_count <> 2 then
    raise exception 'expected app_uid() and app_role(), found %', v_count;
  end if;
end;
$check$;

drop table caller_functions_before;
drop table caller_policies_before;
drop table caller_pair_before;
