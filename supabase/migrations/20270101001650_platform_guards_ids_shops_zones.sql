-- Database guards: ids, shops and time zones. What the code enforces:
--
--   * A product's and a unit's id and shop are fixed once it is created
--     (id_is_fixed, tenant_is_fixed), for every role.
--   * A product is added only by a member of its shop or by the server. The
--     guards on a product read and write by the row as it was stored.
--   * A stock movement names a product and a place of its own shop, and is
--     accepted only from that shop's members or the server. Both are checked
--     before the stock lock.
--   * A review is accepted only from the booking's own customer or the
--     server, checked before any lock.
--   * listing_roles() and pricing_roles() give nobody an action they don't
--     name. audit() and shop_numbers_readable() count a caller as the server
--     only for the service role, or for no role and no user id.
--   * A location's time zone is a named zone (UTC, or Area/Place).
--
-- Eleven functions are re-created. Each body is the one in the file that
-- defined it last (md5 of the prior body checked in the guard below) with
-- only the change named above it. Signature, definer or invoker, volatility,
-- settings and grants are unchanged: the end check compares each function's
-- grants with what they were when this file began.
--
-- Locks. No new lock taker and no new order (root CLAUDE.md › Lock order).
-- The new checks only refuse earlier, before the lock each function takes:
-- the product-and-location lock (stock_movements_guard), the unit's lock
-- (units_guard), the user's and the profile's rows (refuse_disabled_user).
-- This migration's own locks: CREATE OR REPLACE FUNCTION and REVOKE take no
-- table lock; the 3-second transaction-local lock timeout covers the
-- catalog rows, so a wait fails with nothing kept (55P03) and the push can
-- be sent again. No top-level LOCK TABLE.
--
-- The app before this change, on a database with this migration: no screen
-- sends an id or a shop for a row that exists, and the location form offers
-- named zones only.
--
-- No row is changed. A stored time zone that is not a named one stops the
-- migration, with the count alone: an owner chooses the right zone first.
--
-- Written once for Supabase and Neon: no auth.*, no extension, no role
-- setting. Who is calling is read through platform_private.app_uid() and
-- app_role().

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  -- Each function's grants as this file found them, for the end check.
  perform set_config('mw.guards_ids_shops_zones_acl', (
    select jsonb_object_agg(p.oid::regprocedure::text, coalesce(p.proacl::text, ''))::text
    from pg_proc p
    where p.oid = any (array[
      'platform_private.products_guard()',
      'platform_private.products_retire_guard()',
      'platform_private.products_tracking_guard()',
      'platform_private.units_guard()',
      'platform_private.stock_movements_guard()',
      'platform_private.refuse_disabled_user()',
      'platform_private.check_timezone()',
      'platform_private.listing_roles(text)',
      'platform_private.pricing_roles(text)',
      'platform_private.audit(uuid, text, text, text, jsonb, jsonb)',
      'public.shop_numbers_readable(uuid)'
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
      ('platform_private.products_guard()', 'a88e35aee3a1b6131de93d1e8cb1beaa'),
      ('platform_private.products_retire_guard()', '34a8db188b81e318ccbec5de5f1a7b56'),
      ('platform_private.products_tracking_guard()', 'f5ad4c7814ec2f5dbde8e0af9982c9bb'),
      ('platform_private.units_guard()', '8006a8b85822834ffacd04d2d6930800'),
      ('platform_private.stock_movements_guard()', 'e3adfe1baa92fc84ff87d78ca37812b2'),
      ('platform_private.refuse_disabled_user()', '5a12d072ae6218e8c259b43176691408'),
      ('platform_private.check_timezone()', '38ddbd39c241a286a7c9c843bb7faf81'),
      ('platform_private.listing_roles(text)', '89225fb8e59146d1379520068767efbc'),
      ('platform_private.pricing_roles(text)', 'db928058a5ade7f8da14d5f35306a010'),
      ('platform_private.audit(uuid, text, text, text, jsonb, jsonb)', 'e931b36475e4eaf344c2583a2792df60'),
      ('public.shop_numbers_readable(uuid)', 'e9e60ccd77ed6e7f9e18a95b87ca6d16')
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

-- The zones stored now all pass the rule check_timezone() has below.
do $zones$
declare
  v_count bigint;
begin
  select count(*) into v_count
  from platform.locations l
  where l.timezone collate "C" !~ '^(UTC|[A-Z][A-Za-z]+(/[A-Z][A-Za-z_-]+)+)$';
  if v_count > 0 then
    raise exception '% locations have a time zone that is not a named one: an owner chooses the right zone first',
      v_count;
  end if;
end
$zones$;

-- products_guard: as 20261114000200 left it, with the fixed things first. On an
-- insert the caller is the server or a member of the product's shop; on an
-- update the id and the shop stay what they are. Only then is a row read.
-- No caller check on an update: a platform admin's review
-- (review_catalog_request) updates products of shops they are no member of.
-- Its own trigger comes before the other guards that read a row (by name).
create or replace function platform_private.products_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_entry record;
begin
  if tg_op = 'INSERT' then
    -- The caller first, before any row is read: the server (the service
    -- role, or a job or the owner with no claims at all) or a member of the
    -- row's shop. Anyone else gets the row policy's own answer.
    if not (
      (select platform_private.app_role()) is not distinct from 'service_role'
      or (
        (select platform_private.app_role()) is null
        and (select platform_private.app_uid()) is null
      )
      or platform_private.is_member(new.tenant_id)
    ) then
      raise exception 'new row violates row-level security policy for table "products"'
        using errcode = '42501';
    end if;
  else
    -- A product is the same product, of the same shop, for good.
    if new.id is distinct from old.id then
      raise exception 'id_is_fixed' using errcode = 'P0001';
    end if;
    if new.tenant_id is distinct from old.tenant_id then
      raise exception 'tenant_is_fixed' using errcode = 'P0001';
    end if;
  end if;

  if new.catalog_id is not null then
    if tg_op = 'INSERT' or new.catalog_id is distinct from old.catalog_id then
      select c.make, c.model, c.vehicle_type, c.cc, c.transmission, c.status, c.requested_by_tenant_id
      into v_entry
      from public.bike_catalog c
      where c.id = new.catalog_id;
      -- An approved entry, or this shop's own submission while it waits.
      if not found or not (
        v_entry.status = 'approved'
        or (v_entry.status = 'requested' and v_entry.requested_by_tenant_id = new.tenant_id)
      ) then
        raise exception 'catalog_entry_not_usable' using errcode = 'P0001';
      end if;
      new.make := v_entry.make;
      new.model := v_entry.model;
      new.vehicle_type := v_entry.vehicle_type;
      new.cc := v_entry.cc;
      new.transmission := v_entry.transmission;
    else
      -- Still linked to the same entry: its description isn't edited here.
      new.make := old.make;
      new.model := old.model;
      new.vehicle_type := old.vehicle_type;
      new.cc := old.cc;
      new.transmission := old.transmission;
    end if;
  end if;

  -- This row is locked by the statement that fired the trigger, so the
  -- listing can't be switched on behind it (save_listing waits for it).
  if tg_op = 'UPDATE'
    and new.catalog_id is distinct from old.catalog_id
    and exists (
      select 1 from platform.product_listings l
      where l.product_id = old.id and l.tenant_id = old.tenant_id and l.enabled
    )
    and (
      new.catalog_id is null
      or not exists (
        select 1 from public.bike_catalog where id = new.catalog_id and status = 'approved'
      )
    )
  then
    raise exception 'not_listable' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

-- products_retire_guard: as 20261114000200 left it, for updates only: a new
-- product has no unit and no listing. It reads and writes by the row as it
-- was stored.
create or replace function platform_private.products_retire_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  -- A new product has no unit and no listing yet: nothing to read or write.
  if tg_op = 'INSERT' then
    return new;
  end if;
  if new.retired_at is null then
    return new;
  end if;
  if old.retired_at is null then
    -- Being retired now.
    if exists (
      select 1 from platform.units u
      where u.product_id = old.id and u.tenant_id = old.tenant_id
        and u.status not in ('sold', 'retired')
    ) then
      raise exception 'model_has_active_units' using errcode = 'P0001';
    end if;
    update platform.product_listings
    set enabled = false, instant_units = 0, request_units = 0, ready_now = 0
    where product_id = old.id and tenant_id = old.tenant_id
      and (enabled or instant_units > 0 or request_units > 0 or ready_now > 0);
  end if;
  -- Still retired and switched on again: refused by the listing's guard
  -- (model_retired).
  return new;
end;
$function$;

-- products_tracking_guard: as 20261113000300 left it, reading and writing by
-- the row as it was stored.
create or replace function platform_private.products_tracking_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
begin
  if old.tracking = 'unit' and new.tracking = 'bulk' then
    if exists (
      select 1 from platform.unit_financials f
      join platform.units u on u.id = f.unit_id
      where u.product_id = old.id and u.tenant_id = old.tenant_id
    ) then
      raise exception 'tracked_units_have_records' using errcode = 'P0001';
    end if;
    update platform.units set label = null
    where product_id = old.id and tenant_id = old.tenant_id and label is not null;
  end if;
  return new;
end;
$function$;

-- units_guard: as 20270101001100 left it, with the unit's id and shop fixed,
-- checked before anything is read and before any lock. For every role, the
-- service role and the database's owner.
create or replace function platform_private.units_guard()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_role platform.platform_role;
  v_free text[] := array['current_odometer_km', 'status', 'updated_at'];
  v_changed text;
begin
  -- A unit is the same unit, of the same shop, for good.
  if new.id is distinct from old.id then
    raise exception 'id_is_fixed' using errcode = 'P0001';
  end if;
  if new.tenant_id is distinct from old.tenant_id then
    raise exception 'tenant_is_fixed' using errcode = 'P0001';
  end if;

  if new.product_type = 'gear' then
    v_free := v_free || array['problem_on', 'expected_back', 'problem_notes'];
  end if;

  if (select platform_private.app_uid()) is not null then
    v_role := platform_private.my_role(new.tenant_id);
    if v_role is null or v_role not in ('owner', 'manager') then
      -- A lost unit's problem line (the day, the notes) is for whoever may
      -- mark a unit lost: the rule update_unit_problem() has. A mechanic
      -- edits the line of a unit in repair, not of a lost one.
      if new.product_type = 'gear' and old.status = 'lost'
        and (v_role is null or v_role <> all (platform_private.gear_roles('mark_lost')))
        and (new.problem_on, new.expected_back, new.problem_notes)
          is distinct from (old.problem_on, old.expected_back, old.problem_notes)
      then
        raise exception 'role_not_allowed' using errcode = '42501';
      end if;
      if (to_jsonb(new) - v_free) is distinct from (to_jsonb(old) - v_free) then
        raise exception 'only_owner_or_manager' using errcode = '42501';
      end if;
      if new.status is distinct from old.status then
        if old.status in ('active', 'maintenance') and new.status in ('active', 'maintenance') then
          null;
        elsif old.status in ('active', 'maintenance') and new.status = 'lost' then
          if v_role is distinct from 'staff' then
            raise exception 'role_not_allowed' using errcode = '42501';
          end if;
        else
          raise exception 'only_owner_or_manager' using errcode = '42501';
        end if;
      end if;
    end if;
  end if;

  -- The odometer: only inside platform_private.write_odometer(), and only
  -- for the unit it is writing right now. For every role, the service role
  -- and the database's owner. Before any lock is asked for.
  if new.current_odometer_km is distinct from old.current_odometer_km
    and nullif(current_setting('platform.writing_odometer', true), '')
      is distinct from new.id::text
  then
    raise exception 'use_record_odometer' using errcode = 'P0001';
  end if;

  -- Another product: only inside move_unit(), and only for the unit it is
  -- moving right now. Before any lock is asked for.
  if new.product_id <> old.product_id
    and nullif(current_setting('platform.moving_unit', true), '')
      is distinct from new.id::text
  then
    raise exception 'use_move_unit' using errcode = 'P0001';
  end if;

  -- Sold, retired or lost: one unit per transaction, unless the transaction
  -- holds every such unit's lock already. Before this unit's lock is asked
  -- for, so a refused statement has taken no second lock.
  if (new.status in ('sold', 'retired') and old.status not in ('sold', 'retired'))
    or (new.status = 'lost' and old.status <> 'lost')
  then
    v_changed := nullif(current_setting('platform.unit_status_change', true), '');
    if platform_private.holds_unit_lock(new.id) then
      -- Held already. Fine beside other held units, and for the one unit
      -- this trigger locked itself a moment ago; not beside another one.
      if v_changed is null then
        perform set_config('platform.unit_status_change', 'held', true);
      elsif v_changed not in ('held', new.id::text) then
        raise exception 'one_unit_status_change' using errcode = 'P0001';
      end if;
    else
      if v_changed is not null then
        raise exception 'one_unit_status_change' using errcode = 'P0001';
      end if;
      perform set_config('platform.unit_status_change', new.id::text, true);
    end if;
  end if;

  -- Selling or retiring: its future blocks must be moved or ended first.
  if new.status in ('sold', 'retired') and old.status not in ('sold', 'retired') then
    -- Wait for anyone writing this bike's blocks right now (same lock as
    -- unit_blocks_guard), so the check below sees what they saved.
    perform pg_advisory_xact_lock(
      platform_private.unit_lock_class(), platform_private.unit_lock_key(new.id));
    -- Not while it is out (picked up, not returned), even past its end: a
    -- late return must never fail (decision 7), and a sold or retired
    -- unit's block can't be lengthened. A bike that is missing is marked
    -- lost instead (Mark, 30 Nov 2026; review of PR 94).
    if exists (
      select 1 from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.unit_id = new.id and r.state = 'out'
    ) then
      raise exception 'unit_is_out' using errcode = 'P0001';
    end if;
    if exists (
      select 1 from platform.unit_blocks b
      where b.unit_id = new.id and (upper_inf(b.period) or upper(b.period) > now())
    ) then
      raise exception 'unit_has_future_blocks' using errcode = 'P0001';
    end if;
  end if;

  -- Lost, at any time: while it is out, and with bookings ahead. Its
  -- bookings keep their blocks (they are at risk; staff move them); its
  -- downtime from now on is cleared.
  if new.status = 'lost' and old.status <> 'lost' then
    perform pg_advisory_xact_lock(
      platform_private.unit_lock_class(), platform_private.unit_lock_key(new.id));
    delete from platform.unit_blocks b
    where b.unit_id = new.id and b.kind = 'downtime' and lower(b.period) >= now();
    update platform.unit_blocks b
    set period = tstzrange(lower(b.period), now(), '[)')
    where b.unit_id = new.id and b.kind = 'downtime'
      and (upper_inf(b.period) or upper(b.period) > now());
    new.expected_back := null;
  end if;

  -- Another product or another place: its bookings must be there already.
  -- move_unit() takes them there first; a place change made any other way
  -- is refused while a booking still names where the unit was. It reads the
  -- unit's blocks, so it waits for anyone writing them (the same lock).
  if new.product_id <> old.product_id or new.location_id <> old.location_id then
    perform pg_advisory_xact_lock(
      platform_private.unit_lock_class(), platform_private.unit_lock_key(new.id));
    if exists (
      select 1
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.unit_id = new.id
        and (upper_inf(b.period) or upper(b.period) > now())
        and r.state in ('held', 'reserved', 'out')
        and (r.product_id <> new.product_id or r.location_id <> new.location_id)
    ) then
      raise exception 'unit_has_bookings' using errcode = 'P0001';
    end if;
  end if;

  if old.status = 'lost' and new.status <> 'lost' then
    new.problem_on := null;
    new.expected_back := null;
    new.problem_notes := null;
  end if;
  return new;
end;
$function$;

-- stock_movements_guard: as 20261216000100 left it, with the caller first, then
-- the product (with its type) and the place looked up in the movement's own
-- shop, before the lock. One that is not there is refused as its key would
-- refuse it (23503, the key's name in the CONSTRAINT field, no detail), so
-- the answer is one and the same whatever that id is. Staff record stock by
-- handing a bike over (pick_up, revert_pickup): the check is membership, and
-- the row policy still says who may write a movement directly.
create or replace function platform_private.stock_movements_guard()
returns trigger
language plpgsql
volatile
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
    raise exception 'new row violates row-level security policy for table "stock_movements"'
      using errcode = '42501';
  end if;

  new.created_by := (select platform_private.app_uid());

  -- The product and the place, in the movement's own shop only, before any
  -- lock.
  if not exists (
    select 1 from platform.products p
    where p.id = new.product_id and p.tenant_id = new.tenant_id
      and p.type = new.product_type
  ) then
    raise exception 'insert or update on table "stock_movements" violates foreign key constraint "stock_movements_tenant_id_product_id_product_type_fkey"'
      using errcode = '23503', schema = 'platform', table = 'stock_movements',
        constraint = 'stock_movements_tenant_id_product_id_product_type_fkey';
  end if;
  if not exists (
    select 1 from platform.locations l
    where l.id = new.location_id and l.tenant_id = new.tenant_id
  ) then
    raise exception 'insert or update on table "stock_movements" violates foreign key constraint "stock_movements_tenant_id_location_id_fkey"'
      using errcode = '23503', schema = 'platform', table = 'stock_movements',
        constraint = 'stock_movements_tenant_id_location_id_fkey';
  end if;

  perform platform_private.lock_product_stock(new.product_id, array[new.location_id]);
  if new.quantity + coalesce((
    select sum(m.quantity) from platform.stock_movements m
    where m.tenant_id = new.tenant_id
      and m.product_id = new.product_id and m.location_id = new.location_id
  ), 0) < 0 then
    raise exception 'stock_below_zero' using errcode = 'P0001';
  end if;
  return new;
end;
$function$;

-- refuse_disabled_user: as 20261218000100 left it; for a review, the booking is
-- the caller's own, or the caller is the server. Checked before any lock, and
-- a booking that is not there gets the same answer. The other three inserts
-- and the profile update are untouched.
create or replace function platform_private.refuse_disabled_user()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
declare
  v_user uuid;
  v_disabled timestamptz;
begin
  if tg_op = 'UPDATE' then
    -- public.profiles: the update holds the profile's row already.
    v_user := new.id;
  else
    if tg_table_schema = 'public' and tg_table_name = 'bookings' then
      v_user := new.customer_id;
    elsif (tg_table_schema = 'public' and tg_table_name = 'shop_members')
       or (tg_table_schema = 'platform' and tg_table_name = 'memberships') then
      v_user := new.user_id;
    elsif tg_table_schema = 'public' and tg_table_name = 'reviews' then
      -- The booking's customer, read with no lock.
      select b.customer_id into v_user
      from public.bookings b
      where b.id = new.booking_id;
      -- The server (the service role, or a job or the owner with no claims
      -- at all), or the booking's own customer. Anyone else, and a booking
      -- that is not there: the row policy's own answer, before any lock.
      if not (
        (select platform_private.app_role()) is not distinct from 'service_role'
        or (
          (select platform_private.app_role()) is null
          and (select platform_private.app_uid()) is null
        )
        or (
          v_user is not null
          and v_user is not distinct from (select platform_private.app_uid())
        )
      ) then
        raise exception 'new row violates row-level security policy for table "reviews"'
          using errcode = '42501';
      end if;
    else
      raise exception 'refuse_disabled_user() on %.%', tg_table_schema, tg_table_name;
    end if;
    if v_user is null then
      return new;
    end if;
    -- The delete feeder's order: the user's row, then the profile's.
    perform 1 from platform.users where id = v_user for key share;
    perform 1 from public.profiles where id = v_user for key share;
  end if;
  -- A new statement: it sees a wipe that committed while this one waited.
  select u.disabled_at into v_disabled from platform.users u where u.id = v_user;
  if v_disabled is not null then
    raise exception 'user_disabled' using errcode = '42501';
  end if;
  return new;
end
$function$;

-- check_timezone: as 20261216000100 left it; a zone is a named one (UTC, or
-- Area/Place), never an offset or an abbreviation, and must be one Postgres
-- knows, as before. isTimeZone() in apps/platform/lib/tenant-settings.ts has
-- the same pattern, and a database test holds the two together.
create or replace function platform_private.check_timezone()
returns trigger
language plpgsql
volatile
security definer
set search_path = ''
as $function$
begin
  if new.timezone collate "C" !~ '^(UTC|[A-Z][A-Za-z]+(/[A-Z][A-Za-z_-]+)+)$' then
    raise exception 'Unknown time zone: %', new.timezone using errcode = '22023';
  end if;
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

-- listing_roles, pricing_roles: as 20261114000200 and 20261115000100 left them;
-- an action they don't name is nobody's.
create or replace function platform_private.listing_roles(p_action text)
returns platform.platform_role[]
language sql
immutable
set search_path = ''
as $function$
  select case p_action
    when 'settings' then '{owner,manager}'::platform.platform_role[]
    when 'walk_ins' then '{owner,manager}'::platform.platform_role[]
    else '{}'::platform.platform_role[]
  end;
$function$;

create or replace function platform_private.pricing_roles(p_action text)
returns platform.platform_role[]
language sql
immutable
set search_path = ''
as $function$
  select case p_action
    when 'read' then '{owner,manager,staff}'::platform.platform_role[]
    when 'write' then '{owner,manager}'::platform.platform_role[]
    else '{}'::platform.platform_role[]
  end;
$function$;

-- audit: as 20261216000100 left it; the server is the service role, or a job
-- inside the database, which has no role and no user id.
create or replace function platform_private.audit(p_tenant_id uuid, p_entity text, p_entity_id text, p_action text, p_before jsonb DEFAULT NULL::jsonb, p_after jsonb DEFAULT NULL::jsonb)
returns void
language plpgsql
volatile
security definer
set search_path = ''
as $function$
begin
  -- The server: the service role, or a job inside the database (pg_cron, a
  -- migration), which has no role and no user id. Claims with a user id and
  -- no role are a user's.
  if not (
    (select platform_private.app_role()) is not distinct from 'service_role'
    or (
      (select platform_private.app_role()) is null
      and (select platform_private.app_uid()) is null
    )
    or platform_private.is_member(p_tenant_id)
    or platform_private.is_platform_admin()
  ) then
    raise exception 'audit_not_allowed' using errcode = '42501';
  end if;

  insert into platform.audit_events (tenant_id, entity, entity_id, action, actor, before, after)
  values (p_tenant_id, p_entity, p_entity_id, p_action, (select platform_private.app_uid()), p_before, p_after);
end;
$function$;

-- shop_numbers_readable: as 20261216000100 left it, the server read the same way.
create or replace function public.shop_numbers_readable(p_shop_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select
    -- The server: the service role, or a job inside the database, which has
    -- no role and no user id. Claims with a user id and no role are a user's.
    (select platform_private.app_role()) is not distinct from 'service_role'
    or (
      (select platform_private.app_role()) is null
      and (select platform_private.app_uid()) is null
    )
    or public.is_shop_live(p_shop_id)
    or public.is_shop_member(p_shop_id);
$function$;

-- Nobody gains a right here: PUBLIC by name (none of the eleven had a grant to
-- it; the end check holds each to what it was).
revoke all on function platform_private.products_guard() from public;
revoke all on function platform_private.products_retire_guard() from public;
revoke all on function platform_private.products_tracking_guard() from public;
revoke all on function platform_private.units_guard() from public;
revoke all on function platform_private.stock_movements_guard() from public;
revoke all on function platform_private.refuse_disabled_user() from public;
revoke all on function platform_private.check_timezone() from public;
revoke all on function platform_private.listing_roles(text) from public;
revoke all on function platform_private.pricing_roles(text) from public;
revoke all on function platform_private.audit(uuid, text, text, text, jsonb, jsonb) from public;
revoke all on function public.shop_numbers_readable(uuid) from public;

do $check$
declare
  v record;
  v_oid oid;
  v_before jsonb := nullif(current_setting('mw.guards_ids_shops_zones_acl', true), '')::jsonb;
begin
  if v_before is null then
    raise exception 'the grants this file began with were not kept: it must run in one transaction';
  end if;

  -- The eleven: definer or invoker, volatility, settings, grants as they
  -- were, and by name who may execute each. The two roles helpers are
  -- invokers.
  for v in
    select * from (values
      ('platform_private.products_guard()', true, 'v', false),
      ('platform_private.products_retire_guard()', true, 'v', false),
      ('platform_private.products_tracking_guard()', true, 'v', false),
      ('platform_private.units_guard()', true, 'v', false),
      ('platform_private.stock_movements_guard()', true, 'v', false),
      ('platform_private.refuse_disabled_user()', true, 'v', false),
      ('platform_private.check_timezone()', true, 'v', false),
      ('platform_private.listing_roles(text)', false, 'i', true),
      ('platform_private.pricing_roles(text)', false, 'i', true),
      ('platform_private.audit(uuid, text, text, text, jsonb, jsonb)', true, 'v', true),
      ('public.shop_numbers_readable(uuid)', true, 's', false)
    ) as t(name, definer, volatility, authenticated)
  loop
    v_oid := to_regprocedure(v.name);
    if v_oid is null or not exists (
      select from pg_proc p
      where p.oid = v_oid
        and p.prosecdef = v.definer
        and p.provolatile = v.volatility
        and array_to_string(p.proconfig, ',') = 'search_path=""'
        and coalesce(p.proacl::text, '') = v_before ->> (p.oid::regprocedure::text)
        and not has_function_privilege('anon', p.oid, 'execute')
        and has_function_privilege('authenticated', p.oid, 'execute') = v.authenticated
        and not exists (
          select from aclexplode(p.proacl) a
          where a.grantee = 0 and a.privilege_type = 'EXECUTE')
    ) then
      raise exception '%: missing, or its kind, settings or grants changed, or executable by someone it should not be',
        v.name;
    end if;
  end loop;

  -- Every trigger that runs one of them: there, on, before the row, for its
  -- events, and for the columns it names (none: every update). tgtype: 1 a
  -- row, 2 before, 4 insert, 16 update.
  for v in
    select * from (values
      ('platform.products', 'products_guard', 'products_guard', 23, ''),
      ('platform.products', 'products_retire_guard', 'products_retire_guard', 23, ''),
      ('platform.products', 'products_tracking_guard', 'products_tracking_guard', 19, 'tracking'),
      ('platform.units', 'units_guard', 'units_guard', 19, ''),
      ('platform.stock_movements', 'stock_movements_guard', 'stock_movements_guard', 7, ''),
      ('platform.locations', 'locations_check_timezone', 'check_timezone', 23, 'timezone'),
      ('public.reviews', 'reviews_refuse_disabled_user', 'refuse_disabled_user', 7, ''),
      ('public.bookings', 'bookings_refuse_disabled_user', 'refuse_disabled_user', 7, ''),
      ('public.shop_members', 'shop_members_refuse_disabled_user', 'refuse_disabled_user', 7, ''),
      ('platform.memberships', 'memberships_refuse_disabled_user', 'refuse_disabled_user', 7, ''),
      ('public.profiles', 'profiles_refuse_disabled_user', 'refuse_disabled_user', 19, '')
    ) as t(tab, name, fn, kind, cols)
  loop
    if not exists (
      select from pg_trigger t
      where t.tgrelid = to_regclass(v.tab)
        and t.tgname = v.name
        and t.tgfoid = to_regprocedure('platform_private.' || v.fn || '()')
        and t.tgenabled = 'O'
        and t.tgtype = v.kind
        and coalesce((
          select string_agg(a.attname, ',' order by a.attnum)
          from pg_attribute a
          where a.attrelid = t.tgrelid and a.attnum = any (t.tgattr::int2[])), '') = v.cols
    ) then
      raise exception '% on %: missing, off, or not for the events it was for', v.name, v.tab;
    end if;
  end loop;

  -- An action nobody named is nobody's.
  if platform_private.listing_roles('') is distinct from '{}'::platform.platform_role[]
    or platform_private.listing_roles(null) is distinct from '{}'::platform.platform_role[]
    or platform_private.pricing_roles('') is distinct from '{}'::platform.platform_role[]
    or platform_private.pricing_roles(null) is distinct from '{}'::platform.platform_role[]
  then
    raise exception 'listing_roles or pricing_roles: roles for an action it does not name';
  end if;
end
$check$;
