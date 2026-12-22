-- Security fixes 1: M2, M3, L1 to L5, L7, L16 and L17 (signed-in users lose
-- MAINTAIN on two tables), from a private review. What each change enforces:
--
--   M2   The insert guards look up rows in the caller's own shop only.
--        unit_blocks_guard() finds the block's unit in the block's shop
--        before any lock, and refuses a unit that is not there itself;
--        units_product_not_retired() and units_label_guard() read the
--        unit's product in the unit's shop. All three first check the
--        caller: the server or a member of the row's shop; anyone else gets
--        the row policy's own answer (42501) before any row is read or
--        locked.
--   M3   The four functions of the hidden vendor area (create_shop,
--        submit_shop, create_shop_invite, accept_shop_invite) are no longer
--        executable by signed-in users. Their bodies are untouched and the
--        service role keeps them. The two upload policies go in the next
--        migration, on their own.
--   L1   units_in_repair() answers the count to the shop's own members and
--        the server, and 0 to anyone else. model_offer() counts for itself,
--        so a search subtracts the units in repair as before.
--   L2   shop_open_at() answers for a shop whose numbers the caller may read.
--   L3   model_offer() and search_offers() answer nothing for a window
--        longer than 400 days, or one that is not finite. Never an error.
--   L4   save_listing() checks the caller's role before it reads the keys
--        and before any lock.
--   L5   create_order() refuses the action "add" (add_to_order()'s).
--   L7   disable_user() sets the profile's role back to customer.
--   L16  edit_charges(), save_price_rule() and move_unit() check each value's
--        shape before its cast, so a malformed value is refused by name
--        (22023) and never by a cast.
--   L17  authenticated loses MAINTAIN on platform.tenants and
--        platform.memberships.
--
-- When the vendor area returns, one migration brings back: EXECUTE on the
-- four functions for authenticated, and uploads for a shop's own people
-- (through the storage module by then: root CLAUDE.md).
--
-- Left as they are, on purpose: platform_private.display_status() and
-- payment_status() have no search_path (20261204000100: a function with
-- settings of its own is not inlined). Immutable SQL, no table, no grantee.
--
-- Thirteen functions are re-created. Each body is main's (md5 of the prior
-- body checked in the guard below) with only the change named above it.
-- Signature, definer, volatility, settings and grants are unchanged: the
-- end check compares each function's grants with what they were when this
-- file began, and states by name who may execute it.
--
-- Locks. No new lock taker and no new order (root CLAUDE.md › Lock order).
-- unit_blocks_guard() takes the same unit lock as before, only for a unit
-- it found; a unit that is not in the block's shop is refused with no lock,
-- and so is a caller who is neither the server nor a member of that shop.
-- disable_user() takes the same rows in the same order and writes the
-- profile under the row it already holds. units_label_guard() takes none.
-- This migration's own locks: CREATE OR REPLACE FUNCTION and REVOKE take no
-- table lock; the 3-second transaction-local lock timeout covers the
-- catalog rows, so a wait fails with nothing kept (55P03) and the push can
-- be sent again. No top-level LOCK TABLE.
--
-- The app before this change, on a database with this migration: every
-- screen sends what these functions still accept (a listing save by an
-- owner or manager, an order with hold, reserve or draft, seasons and
-- vehicle details as the forms build them, windows well inside 400 days).
-- The vendor area's pages are hidden; its four calls answer 42501.
--
-- Written once for Supabase and Neon: no auth.*, no extension, no role
-- setting. Who is calling is read through platform_private.app_uid() and
-- app_role().

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  -- Each function's grants as this file found them, for the end check.
  perform set_config('mw.security_fixes_1_acl', (
    select jsonb_object_agg(p.oid::regprocedure::text, coalesce(p.proacl::text, ''))::text
    from pg_proc p
    where p.oid = any (array[
      'platform_private.unit_blocks_guard()',
      'platform_private.units_product_not_retired()',
      'platform_private.units_label_guard()',
      'public.units_in_repair(uuid, date)',
      'public.shop_open_at(uuid, timestamptz)',
      'public.model_offer(uuid, timestamptz, timestamptz)',
      'public.search_offers(timestamptz, timestamptz, boolean, double precision, double precision, double precision, public.bike_type, public.transmission, integer, integer, integer, boolean, numeric, uuid, uuid)',
      'platform.save_listing(uuid, jsonb)',
      'platform.create_order(uuid, jsonb)',
      'platform_private.disable_user(uuid)',
      'platform_private.edit_charges(uuid, uuid, jsonb, text[])',
      'platform.save_price_rule(uuid, jsonb)',
      'platform.move_unit(uuid, uuid, uuid, uuid, integer, timestamptz, jsonb)'
    ]::regprocedure[])
  ), true);
end
$$;

-- The bodies this file re-creates are the ones it was written against.
do $guard$
declare
  v record;
begin
  for v in
    select * from (values
      ('platform_private.unit_blocks_guard()', '1f85bd587c3466110980bf6a2f42fa34'),
      ('platform_private.units_product_not_retired()', '4052f79e57d7c5101263aa62c7deedd1'),
      ('platform_private.units_label_guard()', 'a6c179e62666c7371baf6ba124f77bff'),
      ('public.units_in_repair(uuid, date)', 'e2fc64d2e4cb53549bbf80c06690148b'),
      ('public.shop_open_at(uuid, timestamptz)', 'c01c30383e2b7393ecedf7ececb95a99'),
      ('public.model_offer(uuid, timestamptz, timestamptz)', '18d8212a0ad2bd0114c447e3334b416b'),
      ('public.search_offers(timestamptz, timestamptz, boolean, double precision, double precision, double precision, public.bike_type, public.transmission, integer, integer, integer, boolean, numeric, uuid, uuid)',
        '2a00fb8dc8ba60a8f02982a05bce7410'),
      ('platform.save_listing(uuid, jsonb)', '9ecb770e0b5067baeb4fbbe78f33bfd4'),
      ('platform.create_order(uuid, jsonb)', 'e615aaf9afb88789fae718d08abf4922'),
      ('platform_private.disable_user(uuid)', 'f49be46926b193f6bff5528bdbe2474f'),
      ('platform_private.edit_charges(uuid, uuid, jsonb, text[])', '1600454f19a3b926a6921e5b24da2279'),
      ('platform.save_price_rule(uuid, jsonb)', '36f7c3dca42ae96d3e89460e730ec985'),
      ('platform.move_unit(uuid, uuid, uuid, uuid, integer, timestamptz, jsonb)',
        'f34d7bcf0dc25eab0e58657d4361e4ca')
    ) as t(name, body)
  loop
    if (select md5(p.prosrc) from pg_proc p where p.oid = to_regprocedure(v.name))
      is distinct from v.body
    then
      raise exception '%: not the body this migration was written against', v.name;
    end if;
  end loop;
end
$guard$;

-- M2. unit_blocks_guard: as 20261201000100 left it, with the unit looked up in
-- the block's own shop only, before any lock. A unit that is not there is
-- refused by the guard itself, coded as the key to the unit codes it
-- (23503, the key's name in the CONSTRAINT field, no detail), so the answer
-- is one and the same whatever that id is. The lock is taken only for a
-- unit that was found; under it the unit is read again, in the same shop.
create or replace function platform_private.unit_blocks_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_moved boolean := tg_op = 'UPDATE' and new.unit_id <> old.unit_id;
  v_status text;
begin
  -- The caller first, before any row is read or locked: the server (the
  -- service role, or a job or the owner with no claims at all) or a member
  -- of the row's shop. Anyone else gets the row policy's own answer.
  if not (
    (select platform_private.app_role()) is not distinct from 'service_role'
    or (
      (select platform_private.app_role()) is null
      and (select platform_private.app_uid()) is null
    )
    or platform_private.is_member(new.tenant_id)
  ) then
    raise exception 'new row violates row-level security policy for table "unit_blocks"'
      using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    -- Whoever is signed in, never what was sent. Empty for the service role.
    new.created_by := platform_private.app_uid();
  end if;

  -- The unit, in the block's own shop only, read before any lock.
  if not exists (
    select 1 from platform.units u
    where u.id = new.unit_id and u.tenant_id = new.tenant_id
  ) then
    raise exception 'insert or update on table "unit_blocks" violates foreign key constraint "unit_blocks_tenant_id_unit_id_fkey"'
      using errcode = '23503', schema = 'platform', table = 'unit_blocks',
        constraint = 'unit_blocks_tenant_id_unit_id_fkey';
  end if;

  -- Namespace 1a01 keeps this apart from any other advisory lock.
  if v_moved then
    -- Two bikes: always in the order of the locks' own keys, as everywhere.
    perform platform_private.lock_units(array[old.unit_id, new.unit_id]);
  else
    perform pg_advisory_xact_lock(x'1a01'::int, hashtext(new.unit_id::text));
  end if;

  -- A new block, a block moved to another bike, or a period that now covers
  -- time it didn't before: the bike must be in the fleet. Shortening a block
  -- (ending it) stays possible on any bike.
  if tg_op = 'INSERT' or v_moved or not new.period <@ old.period then
    select u.status into v_status
    from platform.units u
    where u.id = new.unit_id and u.tenant_id = new.tenant_id;
    if not found then
      -- Deleted while this waited for its lock.
      raise exception 'insert or update on table "unit_blocks" violates foreign key constraint "unit_blocks_tenant_id_unit_id_fkey"'
        using errcode = '23503', schema = 'platform', table = 'unit_blocks',
          constraint = 'unit_blocks_tenant_id_unit_id_fkey';
    end if;
    if v_status in ('sold', 'retired', 'lost') then
      -- The one exception: return_rental() bringing a lost unit back late.
      if not (
        v_status = 'lost'
        and tg_op = 'UPDATE'
        and not v_moved
        and old.kind = 'allocation' and new.kind = 'allocation'
        and old.reservation_id is not null
        and new.reservation_id = old.reservation_id
        and lower(new.period) = lower(old.period)
        and old.reservation_id::text
          = coalesce(nullif(current_setting('platform.returning_reservation', true), ''), '-')
        and exists (
          select 1 from platform.reservations r
          where r.id = old.reservation_id and r.state = 'out'
        )
      ) then
        raise exception 'unit_not_in_fleet' using errcode = 'P0001';
      end if;
    end if;
  end if;
  return new;
end;
$function$;

-- M2. units_product_not_retired: as 20261113000200 left it, the product's row
-- taken in the unit's own shop only. A product that is not there is left to
-- the unit's key to its product.
create or replace function platform_private.units_product_not_retired()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_retired_at timestamptz;
begin
  -- The caller first, before any row is read or locked: the server (the
  -- service role, or a job or the owner with no claims at all) or a member
  -- of the row's shop. Anyone else gets the row policy's own answer.
  if not (
    (select platform_private.app_role()) is not distinct from 'service_role'
    or (
      (select platform_private.app_role()) is null
      and (select platform_private.app_uid()) is null
    )
    or platform_private.is_member(new.tenant_id)
  ) then
    raise exception 'new row violates row-level security policy for table "units"'
      using errcode = '42501';
  end if;

  if new.status in ('active', 'maintenance') and (
    tg_op = 'INSERT'
    or old.status in ('sold', 'retired')
    or new.product_id <> old.product_id
  ) then
    -- FOR SHARE: someone retiring the model at this instant waits for this
    -- vehicle, and this vehicle waits for them, so one sees the other.
    select m.retired_at into v_retired_at
    from platform.products m
    where m.id = new.product_id and m.tenant_id = new.tenant_id
    for share;
    if v_retired_at is not null then
      raise exception 'model_retired' using errcode = 'P0001';
    end if;
  end if;
  return new;
end;
$function$;

-- M2. units_label_guard: as 20261113000300 left it, the product read in the
-- unit's own shop only.
create or replace function platform_private.units_label_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  -- The caller first, before any row is read or locked: the server (the
  -- service role, or a job or the owner with no claims at all) or a member
  -- of the row's shop. Anyone else gets the row policy's own answer.
  if not (
    (select platform_private.app_role()) is not distinct from 'service_role'
    or (
      (select platform_private.app_role()) is null
      and (select platform_private.app_uid()) is null
    )
    or platform_private.is_member(new.tenant_id)
  ) then
    raise exception 'new row violates row-level security policy for table "units"'
      using errcode = '42501';
  end if;

  if new.label is not null and not exists (
    select 1 from platform.products p
    where p.id = new.product_id and p.tenant_id = new.tenant_id
      and p.tracking = 'unit'
  ) then
    raise exception 'label_needs_tracking' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

-- L1. units_in_repair: the count for the shop's own members and the server;
-- 0 for anyone else. model_offer (below) counts for itself.
create or replace function public.units_in_repair(p_bike_model_id uuid, p_date date)
returns int
language sql
stable
security definer
set search_path = ''
as $function$
  select case
    -- The server: the service role, or a job inside the database, which has
    -- no role and no user id. Claims with a user id and no role are a user's.
    when (select platform_private.app_role()) is not distinct from 'service_role'
      or (
        (select platform_private.app_role()) is null
        and (select platform_private.app_uid()) is null
      )
      or public.is_shop_member(public.bike_model_shop_id(p_bike_model_id))
    then (
      select coalesce(sum(d.units), 0)::int
      from public.bike_model_downtime d
      where d.bike_model_id = p_bike_model_id
        and (d.back_on is null or d.back_on > p_date)
    )
    else 0
  end;
$function$;

-- L2. shop_open_at: as 20261107000200 left it, for a shop whose numbers the
-- caller may read (a live shop, the shop's own members, the server).
create or replace function public.shop_open_at(p_shop_id uuid, p_at timestamptz)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1 from public.shop_hours h
    where h.shop_id = p_shop_id
      and h.weekday = extract(dow from (p_at at time zone 'Asia/Bangkok'))::int
      and (p_at at time zone 'Asia/Bangkok')::time >= h.open
      and (p_at at time zone 'Asia/Bangkok')::time <= h.close
  )
  and not public.is_shop_closed_on(p_shop_id, (p_at at time zone 'Asia/Bangkok')::date)
  and public.shop_numbers_readable(p_shop_id);
$function$;

-- L1, L3. model_offer: as 20261120000100 left it, with a window of 400 days at
-- most (longer, or not finite: no row, as for a model that can't be read) and
-- its own count of the units in repair.
create or replace function public.model_offer(
  p_bike_model_id uuid,
  p_start timestamptz,
  p_end timestamptz
)
returns table (free int, mode text)
language sql
stable
security definer
set search_path = ''
as $function$
  with m as (
    select bm.qty, bm.instant_qty, bm.request_qty,
      make_interval(hours => coalesce(bm.buffer_before_h, s.buffer_before_h)) as bb,
      make_interval(hours => coalesce(bm.buffer_after_h, s.buffer_after_h)) as ba
    from public.bike_models bm
    join public.shops s on s.id = bm.shop_id
    where bm.id = p_bike_model_id
      and public.shop_numbers_readable(s.id)
      -- The subtraction sits inside the case, so it never meets a value
      -- that is not finite.
      and (
        p_start is null or p_end is null
        or case
          when isfinite(p_start) and isfinite(p_end)
            then p_end - p_start <= interval '400 days'
          else false
        end
      )
  ),
  w as (select m.*, p_start - m.bb as ws, p_end + m.ba as we from m),
  held as (
    select b.start_at - w.bb as s, b.end_at + w.ba as e, b.mode
    from public.bookings b, w
    where b.bike_model_id = p_bike_model_id
      and b.status in ('confirmed_unpaid', 'paid', 'picked_up')
      and b.start_at - w.bb < w.we
      and b.end_at + w.ba > w.ws
  ),
  pts as (
    select w.ws as p from w
    union select h.s from held h, w where h.s > w.ws and h.s < w.we
    union select h.e from held h, w where h.e > w.ws and h.e < w.we
    union
    select (d at time zone 'Asia/Bangkok')
    from w,
      generate_series(
        date_trunc('day', w.ws at time zone 'Asia/Bangkok') + interval '1 day',
        w.we at time zone 'Asia/Bangkok',
        interval '1 day'
      ) as d
    where (d at time zone 'Asia/Bangkok') < w.we
  ),
  counts as (
    select
      (select count(*) from held h where h.s <= pts.p and pts.p < h.e) as used,
      (select count(*) from held h where h.s <= pts.p and pts.p < h.e and h.mode = 'instant') as inst,
      (select count(*) from held h where h.s <= pts.p and pts.p < h.e and h.mode = 'request') as req,
      (
        select coalesce(sum(d.units), 0)::int
        from public.bike_model_downtime d
        where d.bike_model_id = p_bike_model_id
          and (d.back_on is null
            or d.back_on > (pts.p at time zone 'Asia/Bangkok')::date)
      ) as rep
    from pts
  ),
  peak as (
    select coalesce(max(used + rep), 0) as used, coalesce(max(inst), 0) as inst,
      coalesce(max(req), 0) as req
    from counts
  )
  select greatest(w.qty - peak.used, 0)::int,
    case
      when w.qty - peak.used > 0 and peak.inst < w.instant_qty then 'instant'
      when w.qty - peak.used > 0 and peak.req < w.request_qty then 'request'
    end
  from w, peak;
$function$;

-- L3. search_offers: as 20261107000200 left it, with no offers for a window
-- longer than 400 days or not finite. The window is the one it hands to
-- model_offer.
create or replace function public.search_offers(
  p_start timestamptz default null,
  p_end timestamptz default null,
  p_now boolean default false,
  p_lat double precision default null,
  p_lng double precision default null,
  p_radius_km double precision default null,
  p_type public.bike_type default null,
  p_transmission public.transmission default null,
  p_cc_min int default null,
  p_cc_max int default null,
  p_price_max_day int default null,
  p_passport_not_held boolean default false,
  p_min_rating numeric default null,
  p_catalog_id uuid default null,
  p_shop_id uuid default null
)
returns table (
  bike_model_id uuid,
  shop_id uuid,
  shop_slug text,
  shop_name text,
  catalog_id uuid,
  catalog_slug text,
  make text,
  model text,
  year_from smallint,
  year_to smallint,
  cc smallint,
  type public.bike_type,
  transmission public.transmission,
  stock_photo text,
  photo text,
  boost public.boost_level,
  shop_lat double precision,
  shop_lng double precision,
  distance_km double precision,
  days int,
  total int,
  per_day int,
  deposit int,
  mode text,
  free_units int,
  ready_today boolean,
  ready_updated_at timestamptz,
  walkin_max_days int,
  rating numeric,
  review_count int,
  score double precision
)
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  w public.ranking_settings;
  here extensions.geography;
  now_ts timestamptz := now();
  v_from timestamptz;
  v_to timestamptz;
begin
  v_from := case when p_now then now_ts else coalesce(p_start, now_ts) end;
  v_to := coalesce(p_end, now_ts + interval '1 day');
  -- Nested, so the subtraction never meets a value that is not finite.
  if not isfinite(v_from) or not isfinite(v_to) then
    return;
  end if;
  if v_to - v_from > interval '400 days' then
    return;
  end if;

  select * into w from public.ranking_settings;
  if p_lat is not null and p_lng is not null then
    here := extensions.st_setsrid(extensions.st_makepoint(p_lng, p_lat), 4326)::extensions.geography;
  end if;

  return query
  with base as (
    select
      m.id as model_id, s.id as sid, s.slug as sslug, s.name as sname,
      c.id as cid, c.slug as cslug, c.make, c.model, c.year_from, c.year_to, c.cc,
      c.type, c.transmission, c.stock_photo, m.photos[1] as photo, s.boost_level,
      extensions.st_y(s.location::extensions.geometry) as slat,
      extensions.st_x(s.location::extensions.geometry) as slng,
      case when here is null or s.location is null then null
        else extensions.st_distance(s.location, here) / 1000.0 end as km,
      m.qty, m.instant_qty, m.request_qty,
      m.ready_today_on, m.ready_today_count, m.ready_today_updated_at,
      coalesce(m.min_days_walkin, s.min_days_walkin) as min_walkin,
      coalesce(m.min_days_booking, s.min_days_booking) as min_booking,
      coalesce(m.notice_h, s.notice_h) as notice,
      s.cutoff_minutes,
      coalesce(m.deposit_amount, p.deposit_amount) as dep,
      coalesce(mp.passport, p.passport) as passport
    from public.bike_models m
    join public.shops s on s.id = m.shop_id
    join public.bike_catalog c on c.id = m.catalog_id
    left join public.shop_policies p on p.shop_id = s.id
    left join public.bike_model_policies mp on mp.bike_model_id = m.id
    where s.status = 'live'
      and m.visible
      and cardinality(m.photos) > 0
      and c.status = 'approved'
      and (select count(*) from public.price_days d where d.bike_model_id = m.id) = 30
      and (p_type is null or c.type = p_type)
      and (p_transmission is null or c.transmission = p_transmission)
      and (p_cc_min is null or c.cc >= p_cc_min)
      and (p_cc_max is null or c.cc <= p_cc_max)
      and (p_catalog_id is null or c.id = p_catalog_id)
      and (p_shop_id is null or s.id = p_shop_id)
  ),
  near as (
    select b.* from base b
    where p_radius_km is null or b.km is null or b.km <= p_radius_km
  ),
  timed as (
    select n.*,
      case
        when p_now then coalesce(public.rental_days(now_ts, p_end), n.min_walkin)
        when p_start is not null and p_end is not null then public.rental_days(p_start, p_end)
        else 1
      end as d
    from near n
  ),
  avail as (
    select t.*,
      o.free as free_units, o.mode as offer_mode,
      case when p_now then public.longest_walkin(t.model_id, now_ts) end as walkin_max
    from timed t
    left join lateral (
      select * from public.model_offer(
        t.model_id,
        coalesce(case when p_now then now_ts end, p_start, now_ts),
        coalesce(case when p_now then now_ts + make_interval(days => t.d) end, p_end,
          now_ts + interval '1 day')
      )
    ) o on true
  ),
  usable as (
    select a.* from avail a
    where case
      when p_now then
        a.ready_today_on and a.ready_today_count >= 1
        and public.shop_open_at(a.sid, now_ts)
        and exists (
          select 1 from public.shop_hours h
          where h.shop_id = a.sid
            and h.weekday = extract(dow from (now_ts at time zone 'Asia/Bangkok'))::int
            and (now_ts at time zone 'Asia/Bangkok')::time
              <= h.close - make_interval(mins => a.cutoff_minutes)
        )
        and a.d >= a.min_walkin
        and a.walkin_max >= a.d
      when p_start is not null and p_end is not null then
        a.offer_mode is not null
        and a.d >= a.min_booking
        and p_start >= now_ts + make_interval(hours => a.notice)
        and public.shop_open_at(a.sid, p_start)
        and public.shop_open_at(a.sid, p_end)
      else a.instant_qty + a.request_qty > 0 or a.ready_today_on
    end
  ),
  priced as (
    select u.*, public.rental_price(u.model_id, u.d) as price
    from usable u
  ),
  stats as (
    select pr.*, st.rating as r, st.review_count as rc, st.response_rate as rr,
      st.cancellation_rate as cr
    from priced pr
    left join lateral public.shop_stats(pr.sid) st on true
    where pr.price is not null
      and (p_price_max_day is null or ceil(pr.price::numeric / pr.d) <= p_price_max_day)
      and (not p_passport_not_held or pr.passport = 'copy_only')
      and (p_min_rating is null or (st.review_count >= 3 and st.rating >= p_min_rating))
  ),
  ranged as (
    select x.*, min(x.km) over () as kmin, max(x.km) over () as kmax from stats x
  )
  select
    z.model_id, z.sid, z.sslug, z.sname, z.cid, z.cslug, z.make, z.model,
    z.year_from, z.year_to, z.cc, z.type, z.transmission, z.stock_photo, z.photo,
    z.boost_level, z.slat, z.slng, z.km, z.d, z.price, ceil(z.price::numeric / z.d)::int, z.dep,
    case when p_now then 'now' else z.offer_mode end,
    z.free_units, z.ready_today_on and z.ready_today_count >= 1, z.ready_today_updated_at,
    z.walkin_max, z.r, z.rc,
    (
      w.boost * case z.boost_level when 'featured' then 1 when 'preferred' then 0.6 else 0.3 end
      + w.rating * case when z.r is null or z.rc < 3 then 0.5 else least(greatest((z.r - 1) / 4, 0), 1) end
      + w.response * coalesce(z.rr, 0.5)
      + w.cancellation * case when z.cr is null then 0.5 else 1 - z.cr end
      + w.distance * case
          when z.km is null or z.kmin is null then 0.5
          when z.kmax - z.kmin < 0.001 then 1
          else 1 - (z.km - z.kmin) / (z.kmax - z.kmin) end
    )::double precision
      / nullif(w.boost + w.rating + w.response + w.cancellation + w.distance, 0)
  from ranged z;
end;
$function$;

-- L4. save_listing: as 20261120000200 left it, with the caller's role checked
-- once before the keys are read: a member who may change no key of a
-- listing is refused there, before any lock, whatever was sent.
create or replace function platform.save_listing(p_product_id uuid, p_settings jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_product record;
  v_row platform.product_listings;
  v_exists boolean;
  v_key text;
  v_count int;
begin
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    raise exception 'invalid_listing' using errcode = '22023';
  end if;

  select p.id, p.tenant_id, p.type into v_product
  from platform.products p
  where p.id = p_product_id;
  -- Read without a lock: someone who is about to be refused must not be
  -- able to hold up the shop's own saves by asking.
  -- Not found, or not this person's shop: the same answer.
  if v_product.id is null or not platform_private.is_member(v_product.tenant_id) then
    raise exception 'only_owner_or_manager' using errcode = '42501';
  end if;

  if not platform_private.has_role(
      v_product.tenant_id, platform_private.listing_roles('settings'))
    and not platform_private.has_role(
      v_product.tenant_id, platform_private.listing_roles('walk_ins'))
  then
    raise exception 'only_owner_or_manager' using errcode = '42501';
  end if;

  for v_key in select jsonb_object_keys(p_settings) loop
    if v_key not in ('enabled', 'instant_units', 'request_units', 'ready_now', 'lead_time_hours') then
      raise exception 'invalid_listing' using errcode = '22023';
    end if;
    if not platform_private.has_role(
      v_product.tenant_id,
      platform_private.listing_roles(case when v_key = 'ready_now' then 'walk_ins' else 'settings' end)
    ) then
      raise exception 'only_owner_or_manager' using errcode = '42501';
    end if;
  end loop;

  -- The caller may: now the product's row, then the listing's. A product
  -- never changes shop (products_tenant_is_fixed), so what was checked
  -- above still holds; it may have been deleted meanwhile.
  select p.id, p.tenant_id, p.type into v_product
  from platform.products p
  where p.id = p_product_id
  for no key update;
  if v_product.id is null then
    raise exception 'only_owner_or_manager' using errcode = '42501';
  end if;

  if v_product.type <> 'vehicle' then
    -- Moto Mangos lists vehicles only.
    raise exception 'not_listable' using errcode = 'P0001';
  end if;

  select * into v_row from platform.product_listings where product_id = p_product_id for update;
  v_exists := found;
  if not v_exists then
    v_row.product_id := p_product_id;
    v_row.tenant_id := v_product.tenant_id;
    v_row.enabled := false;
    v_row.instant_units := 0;
    v_row.request_units := 0;
    v_row.ready_now := 0;
    v_row.lead_time_hours := null;
    v_row.ready_updated_at := null;
  end if;

  if p_settings ? 'enabled' then
    if jsonb_typeof(p_settings -> 'enabled') <> 'boolean' then
      raise exception 'invalid_listing' using errcode = '22023';
    end if;
    v_row.enabled := (p_settings ->> 'enabled')::boolean;
  end if;
  foreach v_key in array array['instant_units', 'request_units', 'ready_now', 'lead_time_hours'] loop
    if p_settings ? v_key then
      if v_key = 'lead_time_hours' and jsonb_typeof(p_settings -> v_key) = 'null' then
        v_row.lead_time_hours := null;
        continue;
      end if;
      if jsonb_typeof(p_settings -> v_key) <> 'number'
        or (p_settings ->> v_key) !~ '^[0-9]{1,6}$'
      then
        raise exception 'invalid_listing' using errcode = '22023';
      end if;
      v_count := (p_settings ->> v_key)::int;
      case v_key
        when 'instant_units' then v_row.instant_units := v_count;
        when 'request_units' then v_row.request_units := v_count;
        when 'ready_now' then
          v_row.ready_now := v_count;
          if v_count > 0 then
            v_row.ready_updated_at := now();
          end if;
        else v_row.lead_time_hours := v_count;
      end case;
    end if;
  end loop;

  if v_exists then
    update platform.product_listings
    set enabled = v_row.enabled,
        instant_units = v_row.instant_units,
        request_units = v_row.request_units,
        ready_now = v_row.ready_now,
        lead_time_hours = v_row.lead_time_hours,
        ready_updated_at = v_row.ready_updated_at
    where product_id = p_product_id;
  elsif v_row.enabled
    or v_row.instant_units > 0 or v_row.request_units > 0 or v_row.ready_now > 0
    or v_row.lead_time_hours is not null
  then
    insert into platform.product_listings (
      product_id, tenant_id, enabled, instant_units, request_units, ready_now,
      lead_time_hours, ready_updated_at
    )
    values (
      v_row.product_id, v_row.tenant_id, v_row.enabled, v_row.instant_units, v_row.request_units,
      v_row.ready_now, v_row.lead_time_hours, v_row.ready_updated_at
    );
  end if;

  return jsonb_build_object(
    'enabled', v_row.enabled,
    'instant_units', v_row.instant_units,
    'request_units', v_row.request_units,
    'ready_now', v_row.ready_now,
    'lead_time_hours', v_row.lead_time_hours,
    'ready_updated_at', v_row.ready_updated_at
  );
end;
$function$;

-- L5. create_order: as 20261125000100 left it; "add" is add_to_order()'s
-- action and is refused here. The 6-second lock timeout is stated again:
-- CREATE OR REPLACE keeps only the settings it is given.
create or replace function platform.create_order(p_tenant_id uuid, p_order jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_key text;
begin
  if p_order is null or jsonb_typeof(p_order) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_order) loop
    if v_key not in (
      'channel', 'mode', 'action', 'customer_id', 'notes', 'idempotency_key', 'lines',
      'coupon', 'charges'
    ) then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if p_order -> 'action' = '"add"'::jsonb then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  return platform_private.reserve_core(
    p_tenant_id,
    p_order - 'action' - 'lines' - 'coupon' - 'charges',
    p_order -> 'lines',
    -- Only the keys that were sent, and each as it was sent: nothing here
    -- may reach inside a charge (jsonb_strip_nulls would take every null
    -- key out of the stored snapshots, which readSnapshot() then refuses).
    jsonb_build_object('action', p_order -> 'action')
      || case when p_order ? 'coupon'
        then jsonb_build_object('coupon', p_order -> 'coupon') else '{}'::jsonb end
      || case when p_order ? 'charges'
        then jsonb_build_object('charges', p_order -> 'charges') else '{}'::jsonb end);
end;
$function$;

-- L7. disable_user: as 20261221000100 left it, and the profile's role goes back
-- to customer, under the user's and the profile's rows it already holds. For
-- a user disabled before, disabled_at is cleared for that one update and
-- put back to what it was, as wipe_user() does (the profile's guard refuses
-- any update of a disabled user's profile).
create or replace function platform_private.disable_user(p_user_id uuid)
returns void
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_disabled timestamptz;
begin
  select u.disabled_at into v_disabled
  from platform.users u
  where u.id = p_user_id
  for no key update;
  if not found then
    raise exception 'user_not_found' using errcode = 'P0002';
  end if;
  perform 1 from public.profiles where id = p_user_id for update;

  delete from platform.memberships where user_id = p_user_id;
  delete from platform.platform_admins where user_id = p_user_id;
  delete from public.shop_members where user_id = p_user_id;

  if exists (
    select 1 from public.profiles p
    where p.id = p_user_id and p.role <> 'customer'
  ) then
    if v_disabled is not null then
      update platform.users set disabled_at = null where id = p_user_id;
    end if;
    update public.profiles set role = 'customer' where id = p_user_id;
    if v_disabled is not null then
      update platform.users set disabled_at = v_disabled where id = p_user_id;
    end if;
  end if;

  update platform.users
  set disabled_at = now()
  where id = p_user_id and disabled_at is null;

  delete from better_auth."session" where "userId" = p_user_id;
end;
$function$;

-- L16. edit_charges: as 20261214000100 left it, each value's shape checked
-- before its cast. A charge_id is read here only when it is a uuid as
-- json_uuid() reads one (replace_charges(), below, refuses any other with
-- invalid_request). The rentals' times go through json_time() in a pass of
-- their own, before the rentals are looked up: a time that is not one is
-- invalid_request whatever its rental_id.
create or replace function platform_private.edit_charges(
  p_tenant_id uuid,
  p_order_id uuid,
  p_request jsonb,
  p_kinds text[]
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_currency text;
  v_replaced uuid[] := '{}';
  v_changed uuid[] := '{}';
  v_shorter uuid[] := '{}';
  v_item jsonb;
  v_rental_ids text[] := '{}';
  v_starts timestamptz[] := '{}';
  v_ends timestamptz[] := '{}';
begin
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  -- The replaced charges' changes, and the rentals a date change makes
  -- shorter (fewer days than they have now: "rentals" is change_rental_dates'
  -- list; the call reads the rentals again under its locks and answers
  -- try_again if they moved).
  if jsonb_typeof(p_request -> 'replace') = 'array' then
    -- The cast sits inside the case: Postgres does not promise the order
    -- in which a WHERE's checks run.
    select coalesce(array_agg(distinct x.id) filter (where x.id is not null), '{}')
      into v_replaced
    from (
      select case
        when jsonb_typeof(e.value) = 'object'
          and jsonb_typeof(e.value -> 'charge_id') = 'string'
          and (e.value ->> 'charge_id')
            ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        then (e.value ->> 'charge_id')::uuid
      end as id
      from jsonb_array_elements(p_request -> 'replace') e
    ) x;
  end if;
  select coalesce(array_agg(distinct l.rental_id), '{}') into v_changed
  from platform.order_lines l
  where l.tenant_id = p_tenant_id and l.order_id = p_order_id
    and l.charge_id = any (v_replaced) and l.override_by is not null and l.rental_id is not null;
  if jsonb_typeof(p_request -> 'rentals') = 'array' then
    for v_item in select e.value from jsonb_array_elements(p_request -> 'rentals') e loop
      if jsonb_typeof(v_item) = 'object' then
        v_rental_ids := v_rental_ids || coalesce(v_item ->> 'rental_id', '');
        v_starts := v_starts
          || platform_private.json_time(v_item, 'starts_at', 'invalid_request');
        v_ends := v_ends
          || platform_private.json_time(v_item, 'ends_at', 'invalid_request');
      end if;
    end loop;
    select coalesce(array_agg(n.id), '{}') into v_shorter
    from unnest(v_rental_ids, v_starts, v_ends) as e(rental_id, starts_at, ends_at)
    join platform.rentals n on n.tenant_id = p_tenant_id and n.order_id = p_order_id
      and n.id::text = e.rental_id
    join platform.orders o on o.id = n.order_id
    join platform.locations l on l.id = n.location_id
    where e.starts_at is not null and e.ends_at is not null
      -- Fewer rental days (Mark, 4 Dec 2026), so a move within the same
      -- number of days carries the price without asking. Counted as the
      -- pricer counts them (CR2, plan §7.3): charged_days(), rentalDays()'s
      -- SQL twin, by the order's day counting on the clock of the rental's
      -- as-booked place.
      and platform_private.charged_days(e.starts_at,
          e.ends_at, l.timezone, o.charge_rules ->> 'day_counting')
        < platform_private.charged_days(n.starts_at, n.ends_at, l.timezone,
          o.charge_rules ->> 'day_counting');
  end if;
  perform platform_private.set_price_change_rules(
    p_tenant_id, p_order_id, v_changed, v_replaced, v_shorter);
  perform platform_private.store_charges(
    p_tenant_id, p_order_id, v_currency, p_request -> 'charges',
    platform_private.order_rental_ids(p_tenant_id, p_order_id), 200, false, p_kinds);
  perform platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', false);
  return p_request -> 'charges';
end;
$function$;

-- L16. save_price_rule: as 20261115000100 left it, each date a JSON string
-- that is a real date, or null. Null on a change keeps the date, as before;
-- a new season needs both dates.
create or replace function platform.save_price_rule(p_tenant_id uuid, p_rule jsonb)
returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_row platform.price_rules;
  v_id uuid;
  v_key text;
  v_before jsonb;
  v_after jsonb;
begin
  if p_rule is null or jsonb_typeof(p_rule) <> 'object' then
    raise exception 'invalid_season' using errcode = '22023';
  end if;
  if not platform_private.has_role(p_tenant_id, platform_private.pricing_roles('write')) then
    raise exception 'only_owner_or_manager' using errcode = '42501';
  end if;
  for v_key in select jsonb_object_keys(p_rule) loop
    if v_key not in (
      'id', 'name', 'starts_on', 'ends_on', 'repeats_yearly', 'adjust_bp', 'all_products',
      'active', 'product_ids', 'delete'
    ) then
      raise exception 'invalid_season' using errcode = '22023';
    end if;
  end loop;
  if p_rule ? 'name' and jsonb_typeof(p_rule -> 'name') <> 'string'
    or p_rule ? 'starts_on' and jsonb_typeof(p_rule -> 'starts_on') <> 'null' and (case
      when jsonb_typeof(p_rule -> 'starts_on') = 'string'
        and (p_rule ->> 'starts_on') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      then not pg_catalog.pg_input_is_valid(p_rule ->> 'starts_on', 'date')
      else true
    end)
    or p_rule ? 'ends_on' and jsonb_typeof(p_rule -> 'ends_on') <> 'null' and (case
      when jsonb_typeof(p_rule -> 'ends_on') = 'string'
        and (p_rule ->> 'ends_on') ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      then not pg_catalog.pg_input_is_valid(p_rule ->> 'ends_on', 'date')
      else true
    end)
    or p_rule ? 'repeats_yearly' and jsonb_typeof(p_rule -> 'repeats_yearly') <> 'boolean'
    or p_rule ? 'all_products' and jsonb_typeof(p_rule -> 'all_products') <> 'boolean'
    or p_rule ? 'active' and jsonb_typeof(p_rule -> 'active') <> 'boolean'
    or p_rule ? 'delete' and jsonb_typeof(p_rule -> 'delete') <> 'boolean'
    or p_rule ? 'adjust_bp' and (
      jsonb_typeof(p_rule -> 'adjust_bp') <> 'number'
      or (p_rule ->> 'adjust_bp') !~ '^-?[0-9]{1,6}$'
    )
    or p_rule ? 'product_ids' and (
      jsonb_typeof(p_rule -> 'product_ids') <> 'array'
      or exists (
        select 1 from jsonb_array_elements(p_rule -> 'product_ids') e
        where jsonb_typeof(e) <> 'string'
          or (e #>> '{}') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
      )
    )
  then
    raise exception 'invalid_season' using errcode = '22023';
  end if;
  v_id := platform_private.json_uuid(p_rule, 'id', 'invalid_season');

  if v_id is null then
    if not (p_rule ? 'name' and p_rule ? 'starts_on' and p_rule ? 'ends_on' and p_rule ? 'adjust_bp')
      or p_rule ->> 'starts_on' is null or p_rule ->> 'ends_on' is null
      or coalesce((p_rule ->> 'delete')::boolean, false)
    then
      raise exception 'invalid_season' using errcode = '22023';
    end if;
    insert into platform.price_rules (
      tenant_id, name, starts_on, ends_on, repeats_yearly, adjust_bp, all_products, active
    )
    values (
      p_tenant_id, btrim(p_rule ->> 'name'), (p_rule ->> 'starts_on')::date,
      (p_rule ->> 'ends_on')::date, coalesce((p_rule ->> 'repeats_yearly')::boolean, false),
      (p_rule ->> 'adjust_bp')::int, coalesce((p_rule ->> 'all_products')::boolean, false),
      coalesce((p_rule ->> 'active')::boolean, true)
    )
    returning * into v_row;
    v_id := v_row.id;
  else
    select * into v_row from platform.price_rules
    where id = v_id and tenant_id = p_tenant_id
    for update;
    if not found then
      raise exception 'invalid_season' using errcode = '22023';
    end if;
    if coalesce((p_rule ->> 'delete')::boolean, false) then
      delete from platform.price_rules where id = v_id;
      return v_id;
    end if;
    update platform.price_rules
    set name = case when p_rule ? 'name' then btrim(p_rule ->> 'name') else name end,
        starts_on = coalesce((p_rule ->> 'starts_on')::date, starts_on),
        ends_on = coalesce((p_rule ->> 'ends_on')::date, ends_on),
        repeats_yearly = coalesce((p_rule ->> 'repeats_yearly')::boolean, repeats_yearly),
        adjust_bp = coalesce((p_rule ->> 'adjust_bp')::int, adjust_bp),
        all_products = coalesce((p_rule ->> 'all_products')::boolean, all_products),
        active = coalesce((p_rule ->> 'active')::boolean, active)
    where id = v_id
    returning * into v_row;
  end if;

  -- The products it names: the whole list replaced, in product-id order. A
  -- season for every product names none.
  if p_rule ? 'product_ids' or v_row.all_products then
    select coalesce(jsonb_agg(l.product_id order by l.product_id), '[]'::jsonb) into v_before
    from platform.price_rule_products l
    where l.rule_id = v_id;
    delete from platform.price_rule_products where rule_id = v_id;
    if not v_row.all_products then
      insert into platform.price_rule_products (rule_id, product_id, tenant_id)
      select distinct v_id, (e #>> '{}')::uuid, p_tenant_id
      from jsonb_array_elements(coalesce(p_rule -> 'product_ids', '[]'::jsonb)) e
      order by 2;
    end if;
    select coalesce(jsonb_agg(l.product_id order by l.product_id), '[]'::jsonb) into v_after
    from platform.price_rule_products l
    where l.rule_id = v_id;
    if v_after is distinct from v_before then
      perform platform_private.audit(
        p_tenant_id, 'price_rules', v_id::text, 'price_rule_change',
        jsonb_build_object('products', v_before),
        jsonb_build_object('products', v_after)
      );
    end if;
  end if;
  return v_id;
end;
$function$;

-- L16. move_unit: as 20270101001100 left it, every detail checked by its JSON
-- type in the key loop, before any lock: the text details a string or
-- null, plate_pending true or false, model_year null or a whole number of
-- up to four digits.
create or replace function platform.move_unit(
  p_tenant_id uuid,
  p_unit_id uuid,
  p_product_id uuid,
  p_location_id uuid,
  p_expected_bookings integer default null,
  p_expected_updated_at timestamp with time zone default null,
  p_details jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_key text;
  v_unit platform.units%rowtype;
  v_from_product uuid;
  v_from_location uuid;
  v_product_ids uuid[];
  v_location_ids uuid[];
  v_r platform.reservations%rowtype;
  v_new_id uuid;
  v_moved uuid[] := '{}';
  v_booking record;
  v_bookings integer;
  v_updated_at timestamptz;
  v_km numeric;
  v_writes_odometer boolean := false;
  v_written jsonb;
begin
  if (select platform_private.app_role()) is distinct from 'service_role'
    and not platform_private.has_role(
      p_tenant_id, '{owner,manager}'::platform.platform_role[])
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  -- One call per transaction, whatever the first one answered: the marker
  -- is 'started', then the unit being moved, then 'done'.
  if nullif(current_setting('platform.moving_unit', true), '') is not null then
    raise exception 'one_move_per_transaction' using errcode = 'P0001';
  end if;
  perform set_config('platform.moving_unit', 'started', true);
  if p_unit_id is null or p_product_id is null or p_location_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if p_details is not null then
    if jsonb_typeof(p_details) <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(p_details) loop
      if v_key not in (
        'plate', 'plate_pending', 'frame_number', 'engine_number', 'colour',
        'model_year', 'notes', 'current_odometer_km', 'confirm_lower_odometer'
      ) then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      -- The two odometer keys by their JSON type, before any lock: the
      -- confirmation is true or false and nothing Postgres would read as
      -- one ('yes', 1), the reading a number.
      if v_key = 'confirm_lower_odometer'
        and jsonb_typeof(p_details -> v_key) is distinct from 'boolean'
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      if v_key = 'current_odometer_km'
        and jsonb_typeof(p_details -> v_key) is distinct from 'number'
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      if v_key in ('plate', 'frame_number', 'engine_number', 'colour', 'notes')
        and jsonb_typeof(p_details -> v_key) not in ('string', 'null')
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      if v_key = 'plate_pending'
        and jsonb_typeof(p_details -> v_key) is distinct from 'boolean'
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      if v_key = 'model_year'
        and jsonb_typeof(p_details -> v_key) <> 'null'
        and (
          jsonb_typeof(p_details -> v_key) <> 'number'
          or (p_details ->> v_key) !~ '^[0-9]{1,4}$'
        )
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
  end if;

  -- Not found, or another shop's: the same answer.
  select * into v_unit
  from platform.units u
  where u.id = p_unit_id and u.tenant_id = p_tenant_id;
  if not found then
    raise exception 'unit_not_found' using errcode = 'P0001';
  end if;
  -- A retired product takes no unit. The product the unit is already on is
  -- not asked: a vehicle that stays where it is (a sold one on a retired
  -- product, say) saves its details.
  if not exists (
    select 1 from platform.products p
    where p.id = p_product_id and p.tenant_id = p_tenant_id
      and (p.retired_at is null or p.id = v_unit.product_id)
  ) then
    raise exception 'product_not_found' using errcode = 'P0001';
  end if;
  -- A scooter can't become a helmet.
  if not exists (
    select 1 from platform.products p
    where p.id = p_product_id and p.type = v_unit.product_type
  ) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if not exists (
    select 1 from platform.locations l
    where l.id = p_location_id and l.tenant_id = p_tenant_id
  ) then
    raise exception 'location_not_found' using errcode = 'P0001';
  end if;

  -- 1. Product-and-location locks: where it is, where it goes, and whatever
  -- its bookings name, sorted once.
  select array_agg(x.product_id), array_agg(x.location_id)
  into v_product_ids, v_location_ids
  from (
    select v_unit.product_id as product_id, v_unit.location_id as location_id
    union
    select p_product_id, p_location_id
    union
    select r.product_id, r.location_id
    from platform.unit_blocks b
    join platform.reservations r on r.id = b.reservation_id
    where b.unit_id = p_unit_id
  ) x;
  perform platform_private.lock_products_stock(v_product_ids, v_location_ids);

  -- 2. The unit's lock.
  perform platform_private.lock_units(array[p_unit_id]);

  -- 3. Rows: the unit, without waiting, then the products in id order.
  begin
    select * into v_unit
    from platform.units u
    where u.id = p_unit_id
    for no key update nowait;
  exception
    when lock_not_available then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
  end;
  if v_unit.id is null or not exists (
    select 1 from platform.units u where u.id = p_unit_id
  ) then
    raise exception 'unit_not_found' using errcode = 'P0001';
  end if;
  if p_expected_updated_at is not null and v_unit.updated_at <> p_expected_updated_at then
    return jsonb_build_object('ok', false, 'reason', 'stale');
  end if;
  v_from_product := v_unit.product_id;
  v_from_location := v_unit.location_id;

  -- The odometer, read under the unit's row. Only a value that differs from
  -- the row's is a reading (a form that sends the same value again writes
  -- none). A lower one is asked about before anything is written.
  if p_details ? 'current_odometer_km' then
    v_km := (p_details ->> 'current_odometer_km')::numeric;
    v_writes_odometer := v_km is distinct from v_unit.current_odometer_km;
    if v_writes_odometer and v_km < v_unit.current_odometer_km
      and coalesce((p_details ->> 'confirm_lower_odometer')::boolean, false) is not true
    then
      return jsonb_build_object(
        'ok', false, 'reason', 'lower_reading',
        'current', v_unit.current_odometer_km);
    end if;
  end if;

  -- Both products at once, in id order, at the strongest strength this
  -- transaction needs: the unit's triggers below ask for nothing stronger.
  perform 1 from platform.products p
  where p.id in (v_from_product, p_product_id)
  order by p.id
  for no key update;
  if not exists (
    select 1 from platform.products p
    where p.id = p_product_id and p.tenant_id = p_tenant_id
      and (p.retired_at is null or p.id = v_from_product)
  ) then
    raise exception 'product_not_found' using errcode = 'P0001';
  end if;

  -- Under the locks. The unit was somewhere else when the locks were chosen,
  -- or one of its bookings names a product that was not locked: start again.
  if exists (
      select 1
      from (
        select v_from_product as product_id, v_from_location as location_id
        union
        select r.product_id, r.location_id
        from platform.unit_blocks b
        join platform.reservations r on r.id = b.reservation_id
        where b.unit_id = p_unit_id
      ) needed
      where not exists (
        select 1 from unnest(v_product_ids, v_location_ids) t(product_id, location_id)
        where t.product_id = needed.product_id and t.location_id = needed.location_id
      )
    )
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;

  -- The bookings the person was warned about: the ones that hold this unit
  -- from now on.
  select count(distinct r.booking_id) into v_bookings
  from platform.reservations r
  where r.state in ('held', 'reserved', 'out')
    and exists (
      select 1 from platform.unit_blocks b
      where b.reservation_id = r.id and b.unit_id = p_unit_id
        and (upper_inf(b.period) or upper(b.period) > now())
    );
  if p_expected_bookings is not null and v_bookings <> p_expected_bookings then
    return jsonb_build_object(
      'ok', false, 'reason', 'bookings_changed', 'bookings', v_bookings);
  end if;

  -- Where it already is: no booking moves, and with no details to save
  -- there is nothing to write.
  if v_from_product = p_product_id and v_from_location = p_location_id then
    v_bookings := 0;
    if p_details is null or (p_details - 'confirm_lower_odometer') = '{}'::jsonb then
      return jsonb_build_object(
        'ok', true, 'unit_id', p_unit_id, 'bookings', 0,
        'reservation_ids', '[]'::jsonb, 'updated_at', v_unit.updated_at);
    end if;
  end if;

  -- The reservations follow, in id order.
  for v_r in
    select r.*
    from platform.reservations r
    where r.state in ('held', 'reserved', 'out')
      and (r.product_id <> p_product_id or r.location_id <> p_location_id)
      and exists (
        select 1 from platform.unit_blocks b
        where b.reservation_id = r.id and b.unit_id = p_unit_id
          and (upper_inf(b.period) or upper(b.period) > now())
      )
    order by r.id
    for update of r
  loop
    if v_r.quantity = 1 then
      update platform.reservations r
      set product_id = p_product_id, location_id = p_location_id
      where r.id = v_r.id;
      v_new_id := v_r.id;
    else
      -- A row for several units: this unit's part becomes a row of its own,
      -- in the same booking and the same rental.
      insert into platform.reservations (
        tenant_id, booking_id, parent_id, product_id, product_type, location_id,
        starts_at, ends_at, block_period, quantity, shortage, channel, mode, state,
        hold_expires_at, created_by, rental_id
      )
      values (
        v_r.tenant_id, v_r.booking_id, v_r.parent_id, p_product_id, v_r.product_type,
        p_location_id, v_r.starts_at, v_r.ends_at, v_r.block_period, 1, 0,
        v_r.channel, v_r.mode, v_r.state, v_r.hold_expires_at, v_r.created_by,
        v_r.rental_id
      )
      returning id into v_new_id;
      update platform.unit_blocks b
      set reservation_id = v_new_id
      where b.reservation_id = v_r.id and b.unit_id = p_unit_id;
      update platform.reservations r
      set quantity = r.quantity - 1
      where r.id = v_r.id;
    end if;
    v_moved := v_moved || v_new_id;
  end loop;

  -- The unit itself, with the rest of the form in the same statement. Its
  -- guard finds every booking already where it is going, and lets the
  -- product change through for this unit only, between the two lines that
  -- set the marker. Anything this refuses (a plate another vehicle has,
  -- say) undoes the whole call.
  perform set_config('platform.moving_unit', p_unit_id::text, true);
  update platform.units u
  set product_id = p_product_id,
    location_id = p_location_id,
    plate = case when p_details ? 'plate' then p_details ->> 'plate' else u.plate end,
    plate_pending = case when p_details ? 'plate_pending'
      then (p_details ->> 'plate_pending')::boolean else u.plate_pending end,
    frame_number = case when p_details ? 'frame_number'
      then p_details ->> 'frame_number' else u.frame_number end,
    engine_number = case when p_details ? 'engine_number'
      then p_details ->> 'engine_number' else u.engine_number end,
    colour = case when p_details ? 'colour' then p_details ->> 'colour' else u.colour end,
    model_year = case when p_details ? 'model_year'
      then (p_details ->> 'model_year')::integer else u.model_year end,
    notes = case when p_details ? 'notes' then p_details ->> 'notes' else u.notes end
  where u.id = p_unit_id
  returning u.updated_at into v_updated_at;
  perform set_config('platform.moving_unit', 'done', true);

  -- The odometer goes through its one writer, after the move: a reading in
  -- the log, and the unit's value in a statement of its own. This call holds
  -- the unit's lock and its row, so the writer waits for nothing.
  if v_writes_odometer then
    v_written := platform_private.write_odometer(
      p_tenant_id, p_unit_id, v_km, 'manual', null, null, null,
      coalesce((p_details ->> 'confirm_lower_odometer')::boolean, false), null);
    if (v_written ->> 'ok')::boolean is not true then
      -- Not reachable under this call's locks; nothing half-saved if it is.
      raise exception 'odometer_not_written: %', v_written using errcode = 'P0001';
    end if;
    v_updated_at := (v_written ->> 'updated_at')::timestamptz;
  end if;

  -- One event per booking.
  for v_booking in
    select r.booking_id, array_agg(r.id order by r.id) as ids
    from platform.reservations r
    where r.id = any (v_moved)
    group by r.booking_id
    order by r.booking_id
  loop
    perform platform_private.audit(
      p_tenant_id, 'bookings', v_booking.booking_id::text, 'move', null,
      jsonb_build_object(
        'unit_id', p_unit_id,
        'reservation_ids', to_jsonb(v_booking.ids),
        'from', jsonb_build_object(
          'product_id', v_from_product, 'location_id', v_from_location),
        'to', jsonb_build_object(
          'product_id', p_product_id, 'location_id', p_location_id)));
  end loop;

  return jsonb_build_object(
    'ok', true,
    'unit_id', p_unit_id,
    'bookings', v_bookings,
    'reservation_ids', to_jsonb(v_moved),
    'updated_at', v_updated_at);
exception
  when deadlock_detected then
    -- Everything this call did is undone, the marker with it: set it again,
    -- so that this answer too closes the transaction to a second call.
    perform set_config('platform.moving_unit', 'done', true);
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- Nobody gains a right here: PUBLIC by name, for every function that had no
-- grant to PUBLIC (the three public reads, shop_open_at, model_offer and
-- search_offers, keep theirs: the end check holds each to what it was).
revoke all on function platform_private.unit_blocks_guard() from public;
revoke all on function platform_private.units_product_not_retired() from public;
revoke all on function platform_private.units_label_guard() from public;
revoke all on function public.units_in_repair(uuid, date) from public;
revoke all on function platform.save_listing(uuid, jsonb) from public;
revoke all on function platform.create_order(uuid, jsonb) from public;
revoke all on function platform_private.disable_user(uuid) from public;
revoke all on function platform_private.edit_charges(uuid, uuid, jsonb, text[]) from public;
revoke all on function platform.save_price_rule(uuid, jsonb) from public;
revoke all on function platform.move_unit(uuid, uuid, uuid, uuid, integer, timestamptz, jsonb)
  from public;

-- M3. The hidden vendor area's four functions: the service role only.
revoke execute on function public.create_shop(text) from public, anon, authenticated;
revoke execute on function public.submit_shop(uuid, boolean) from public, anon, authenticated;
revoke execute on function public.create_shop_invite(uuid) from public, anon, authenticated;
revoke execute on function public.accept_shop_invite(text) from public, anon, authenticated;

-- L17. MAINTAIN exists from Postgres 17; the statement would not parse before.
do $$
begin
  if current_setting('server_version_num')::int >= 170000 then
    execute 'revoke maintain on table platform.tenants, platform.memberships from authenticated';
  end if;
end
$$;

do $check$
declare
  v record;
  v_oid oid;
  v_before jsonb := nullif(current_setting('mw.security_fixes_1_acl', true), '')::jsonb;
  v_server boolean := exists (select from pg_roles r where r.rolname = 'platform_server');
begin
  if v_before is null then
    raise exception 'the grants this file began with were not kept: it must run in one transaction';
  end if;

  -- The 13: definers, their settings in order, their grants as they were,
  -- and by name who may execute each.
  for v in
    select * from (values
      ('platform_private.unit_blocks_guard()', 'v', 'search_path=""', false, false, false),
      ('platform_private.units_product_not_retired()', 'v', 'search_path=""', false, false, false),
      ('platform_private.units_label_guard()', 'v', 'search_path=""', false, false, false),
      ('public.units_in_repair(uuid, date)', 's', 'search_path=""', false, true, false),
      ('public.shop_open_at(uuid, timestamptz)', 's', 'search_path=""', true, true, true),
      ('public.model_offer(uuid, timestamptz, timestamptz)', 's', 'search_path=""', true, true, true),
      ('public.search_offers(timestamptz, timestamptz, boolean, double precision, double precision, double precision, public.bike_type, public.transmission, integer, integer, integer, boolean, numeric, uuid, uuid)',
        's', 'search_path=""', true, true, true),
      ('platform.save_listing(uuid, jsonb)', 'v', 'search_path=""', false, true, false),
      -- One of the 14 price writers: the server's on the new stack
      -- (neon-only/20261220000100), a signed-in member's on Supabase.
      ('platform.create_order(uuid, jsonb)', 'v', 'search_path="",lock_timeout=6s',
        false, not v_server, false),
      ('platform_private.disable_user(uuid)', 'v', 'search_path="",lock_timeout=6s',
        false, false, false),
      ('platform_private.edit_charges(uuid, uuid, jsonb, text[])', 'v', 'search_path=""',
        false, false, false),
      ('platform.save_price_rule(uuid, jsonb)', 'v', 'search_path=""', false, true, false),
      ('platform.move_unit(uuid, uuid, uuid, uuid, integer, timestamptz, jsonb)', 'v',
        'search_path="",lock_timeout=6s', false, true, false)
    ) as t(name, volatility, config, anon, authenticated, everyone)
  loop
    v_oid := to_regprocedure(v.name);
    if v_oid is null or not exists (
      select from pg_proc p
      where p.oid = v_oid
        and p.prosecdef
        and p.provolatile = v.volatility
        and array_to_string(p.proconfig, ',') = v.config
        and coalesce(p.proacl::text, '') = v_before ->> (p.oid::regprocedure::text)
        and has_function_privilege('anon', p.oid, 'execute') = v.anon
        and has_function_privilege('authenticated', p.oid, 'execute') = v.authenticated
        and exists (
          select from aclexplode(p.proacl) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE') = v.everyone
    ) then
      raise exception '%: missing, not a definer, its settings or grants changed, or executable by someone it should not be',
        v.name;
    end if;
  end loop;
  if v_server and not has_function_privilege(
    'platform_server', 'platform.create_order(uuid, jsonb)', 'execute')
  then
    raise exception 'create_order: the server may not execute it';
  end if;

  -- M3: the four, for neither anon, a signed-in user nor PUBLIC.
  for v in
    select * from (values
      ('public.create_shop(text)'), ('public.submit_shop(uuid, boolean)'),
      ('public.create_shop_invite(uuid)'), ('public.accept_shop_invite(text)')
    ) as t(name)
  loop
    v_oid := to_regprocedure(v.name);
    if v_oid is null
      or has_function_privilege('anon', v_oid, 'execute')
      or has_function_privilege('authenticated', v_oid, 'execute')
      or exists (
        select from pg_proc p, aclexplode(p.proacl) a
        where p.oid = v_oid and a.grantee = 0)
      or not has_function_privilege('service_role', v_oid, 'execute')
    then
      raise exception '%: missing, or not the service role''s alone', v.name;
    end if;
  end loop;

  -- L17, on any version.
  if exists (
    select from pg_class c, aclexplode(c.relacl) a
    where c.oid in ('platform.tenants'::regclass, 'platform.memberships'::regclass)
      and a.grantee = 'authenticated'::regrole
      and a.privilege_type = 'MAINTAIN'
  ) then
    raise exception 'authenticated still holds MAINTAIN on tenants or memberships';
  end if;

  -- L7: this file changes no row; a disabled user with another role than
  -- customer is for a person to look at first.
  if exists (
    select from platform.users u
    join public.profiles p on p.id = u.id
    where u.disabled_at is not null and p.role <> 'customer'
  ) then
    raise exception 'a disabled user''s profile has a role other than customer';
  end if;
end
$check$;
