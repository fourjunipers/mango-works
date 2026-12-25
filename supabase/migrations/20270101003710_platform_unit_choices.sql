-- The bike list (one-order-page.md §20.3, part H of the one order page; Mark,
-- 25 Dec 2026).
--
-- platform.unit_choices(p_tenant_id, p_request), new: a read. For one rental,
-- every bike of its model at its place that is active or in maintenance: which
-- are free, and what keeps each of the others. For owner, manager and staff.
--
-- The request is one of two:
--   { "rental_id" }                a rental on an order. Model, place and time
--                                  are its reservation's own; the bike it has
--                                  is "current" and free.
--   { "product_id", "location_id", "starts_at", "ends_at", "order_id"? }
--                                  a line that is not stored yet (New order).
--                                  "order_id": the order it is to be added to.
--
-- The answer: { "ok": true, "units": [{ "unit_id", "plate", "label",
-- "current", "free", "kept_by"? }] }, the free ones first, by plate; or
-- { "ok": false, "reason" }, in the words assign_order_units() (a rental) and
-- the order edits (a new line) refuse with.
--
-- "Free" is not decided here. It is platform_private.unit_free_except(),
-- which is free_units()' rule for one bike, and unit_on_order(): the two
-- things assign_units() asks of a bike named to it.
--   * The time asked of a saved rental is the reservation's stored
--     block_period, as assign_units() asks.
--   * The time asked of a new line is the rental's own, as reserve_core()
--     asks for staff (20270101003640: staff are not bound by the time between
--     online bookings).
--   * The bike a rental has already is free, whatever else is true of it:
--     assign_units() checks only the bikes a call adds.
-- apps/platform/tests/db/unit-choices.test.ts holds the two together: for
-- every bike of a made-up fleet, free is true exactly when assigning works.
--
-- "kept_by" is one reason, the first that is true of:
--   this_order   the bike is on this order at an overlapping or touching time
--   late         it is out and past its end: "order_id", "number", "due"
--   workshop     it is set to maintenance (kept for every date), or its first
--                block in the way is a downtime: "until", when that downtime
--                is in the way and has an end
--   order        its first block in the way is another rental's (or a hold's
--                that has not run out): "order_id", "number", "until", the end
--                of that block
--   transfer     its first block in the way is of that kind. Nothing writes
--                one today; it is here so that no bike is kept without a word.
--
-- Known limit: when an order was saved short, reserve_core() keeps that many
-- free bikes back from new orders ("unavailable"). That rule counts bikes and
-- names none, so a bike can be free here, and assignable, and a new order
-- still be refused.
--
-- No existing function is created again. No lock, no write, no customer in the
-- answer.

set local lock_timeout = '5s';

-- The rule this read is written on is the one it was written against.
do $check$
declare
  v_sig text;
  v_md5 text;
begin
  for v_sig, v_md5 in
    select * from (values
      ('platform_private.free_units(uuid,uuid,tstzrange)', 'eec0fc31cf32b469dfac497e4f17e752'),
      ('platform_private.unit_free_except(uuid,tstzrange,uuid[])', 'f189b3ee5147f543b524b265002ae21c'),
      ('platform_private.unit_on_order(uuid,uuid,tstzrange,uuid[])', '4c8d27cd99f44e6fb2a2632e6b76173d'),
      ('platform_private.assign_units(uuid,uuid,uuid,uuid[])', '0871cf9e74c066a344efc3a2d42c0d15'),
      ('platform.assign_order_units(uuid,uuid,uuid,uuid[])', '04d4c8d17db19f3c636f809ea967a2dd')
    ) t(sig, body)
  loop
    if (select md5(prosrc) from pg_proc where oid = to_regprocedure(v_sig)) is distinct from v_md5 then
      raise exception 'unit-choices: % is not the text this migration was written against', v_sig;
    end if;
  end loop;
end;
$check$;

create function platform.unit_choices(p_tenant_id uuid, p_request jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_key text;
  v_caller text;
  v_rental_id uuid;
  v_order_id uuid;
  v_status text;
  v_hold_expires_at timestamptz;
  v_ids uuid[];
  v_r platform.reservations%rowtype;
  v_product_id uuid;
  v_location_id uuid;
  v_start timestamptz;
  v_end timestamptz;
  -- What a bike must be free for; the rental's own time, both ends in; the
  -- rental's own reservation, left out of both questions; the bikes it has.
  v_period tstzrange;
  v_time tstzrange;
  v_except uuid[] := '{}';
  v_current uuid[] := '{}';
  v_units jsonb;
begin
  if platform_private.has_role(p_tenant_id, platform_private.booking_roles('assign')) is not true then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('rental_id', 'product_id', 'location_id', 'starts_at', 'ends_at', 'order_id') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_rental_id := platform_private.json_uuid(p_request, 'rental_id', 'invalid_request');

  if v_rental_id is not null then
    -- A rental on an order: refused where, and as, assign_order_units() is.
    if (select count(*) from jsonb_object_keys(p_request)) <> 1 then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    -- Not found, or another shop's: the same answer.
    select n.order_id into v_order_id
    from platform.rentals n
    where n.id = v_rental_id and n.tenant_id = p_tenant_id;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'not_found');
    end if;
    v_caller := platform_private.order_caller(p_tenant_id, v_order_id, 'assign', 'members');
    if v_caller <> 'ok' then
      return jsonb_build_object('ok', false, 'reason', v_caller);
    end if;
    select o.status, o.hold_expires_at into v_status, v_hold_expires_at
    from platform.orders o
    where o.id = v_order_id;

    -- The rental's one live reservation; for an order whose hold ran out and
    -- was swept already, its last expired one.
    select coalesce(array_agg(r.id), '{}') into v_ids
    from platform.reservations r
    where r.tenant_id = p_tenant_id and r.rental_id = v_rental_id
      and r.state in ('held', 'reserved', 'out');
    if cardinality(v_ids) = 0 and v_status = 'new' then
      select coalesce(array_agg(x.id), '{}') into v_ids
      from (
        select r.id
        from platform.reservations r
        where r.tenant_id = p_tenant_id and r.rental_id = v_rental_id and r.state = 'expired'
        order by r.created_at desc, r.id
        limit 1
      ) x;
    end if;
    if cardinality(v_ids) <> 1 then
      return jsonb_build_object('ok', false, 'reason', 'not_assignable');
    end if;
    select * into v_r from platform.reservations r where r.id = v_ids[1];
    if v_r.product_type = 'service' then
      return jsonb_build_object('ok', false, 'reason', 'not_assignable');
    end if;
    if v_status = 'new' and v_hold_expires_at <= now() then
      return jsonb_build_object('ok', false, 'reason', 'hold_expired');
    end if;
    if v_status not in ('new', 'booked') or v_r.state not in ('held', 'reserved') then
      return jsonb_build_object('ok', false, 'reason', 'not_assignable');
    end if;

    v_product_id := v_r.product_id;
    v_location_id := v_r.location_id;
    v_period := v_r.block_period;
    v_time := tstzrange(v_r.starts_at, v_r.ends_at, '[]');
    v_except := array[v_r.id];
    select coalesce(array_agg(b.unit_id), '{}') into v_current
    from platform.unit_blocks b
    where b.reservation_id = v_r.id;
  else
    -- A line that is not stored yet.
    v_product_id := platform_private.json_uuid(p_request, 'product_id', 'invalid_request');
    v_location_id := platform_private.json_uuid(p_request, 'location_id', 'invalid_request');
    v_start := platform_private.json_time(p_request, 'starts_at', 'invalid_request');
    v_end := platform_private.json_time(p_request, 'ends_at', 'invalid_request');
    v_order_id := platform_private.json_uuid(p_request, 'order_id', 'invalid_request');
    if v_product_id is null or v_location_id is null
      or v_start is null or v_end is null or v_end <= v_start
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    if v_order_id is not null then
      -- Whose order the team may add a line to: as the order edits ask.
      v_caller := platform_private.order_caller(p_tenant_id, v_order_id, 'reserve', 'channel');
      if v_caller <> 'ok' then
        return jsonb_build_object('ok', false, 'reason', v_caller);
      end if;
      select o.status into v_status from platform.orders o where o.id = v_order_id;
      if v_status not in ('draft', 'new', 'booked') then
        return jsonb_build_object('ok', false, 'reason', 'not_editable');
      end if;
    end if;
    -- Not found, retired, or another shop's: the same answer, as in
    -- reserve_core() and availability().
    if not exists (
      select 1 from platform.products p
      where p.id = v_product_id and p.tenant_id = p_tenant_id and p.retired_at is null
    ) then
      raise exception 'product_not_found' using errcode = 'P0001';
    end if;
    if not exists (
      select 1 from platform.locations l
      where l.id = v_location_id and l.tenant_id = p_tenant_id
    ) then
      raise exception 'location_not_found' using errcode = 'P0001';
    end if;
    v_period := tstzrange(v_start, v_end, '[)');
    v_time := tstzrange(v_start, v_end, '[]');
  end if;

  -- Only a thing with a name is chosen: a vehicle, or gear kept unit by unit.
  if not exists (
    select 1 from platform.products p where p.id = v_product_id and p.tracking = 'unit'
  ) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  select coalesce(jsonb_agg(
    jsonb_build_object(
      'unit_id', f.id,
      'plate', f.plate,
      'label', f.label,
      'current', f.is_current,
      'free', f.is_free)
    || case when f.is_free then '{}'::jsonb else jsonb_build_object('kept_by',
      jsonb_strip_nulls(case
        when f.on_order then jsonb_build_object('what', 'this_order')
        when late.order_id is not null then jsonb_build_object(
          'what', 'late', 'order_id', late.order_id, 'number', late.number, 'due', late.due)
        when f.status = 'maintenance' or block.kind = 'downtime' then jsonb_build_object(
          'what', 'workshop',
          'until', case when block.kind = 'downtime' then block.until end)
        when block.order_id is not null then jsonb_build_object(
          'what', 'order', 'order_id', block.order_id, 'number', block.number,
          'until', block.until)
        else jsonb_build_object('what', block.kind, 'until', block.until)
      end)) end
    order by f.is_free desc, f.plate nulls last, f.label, f.id), '[]'::jsonb)
  into v_units
  from (
    -- The rule, asked and not written again.
    select c.id, c.plate, c.label, c.status, c.is_current, c.on_order,
      c.is_current or (
        not c.on_order
        and platform_private.unit_free_except(c.id, v_period, v_except)) as is_free
    from (
      select u.id, u.plate, u.label, u.status,
        u.id = any (v_current) as is_current,
        v_order_id is not null
          and platform_private.unit_on_order(v_order_id, u.id, v_time, v_except) as on_order
      from platform.units u
      where u.tenant_id = p_tenant_id and u.product_id = v_product_id
        and u.location_id = v_location_id and u.status in ('active', 'maintenance')
    ) c
  ) f
  -- Why not, for a bike that is not free: what unit_free_except() met.
  left join lateral (
    select o.id as order_id, o.number, r.ends_at as due
    from platform.unit_blocks b
    join platform.reservations r on r.id = b.reservation_id
    join platform.orders o on o.id = r.booking_id
    where not f.is_free and b.unit_id = f.id
      and r.state = 'out' and r.ends_at < now() and r.id <> all (v_except)
    order by r.ends_at, r.id
    limit 1
  ) late on true
  left join lateral (
    select b.kind, o.id as order_id, o.number,
      case when isfinite(upper(b.period)) then upper(b.period) end as until
    from platform.unit_blocks b
    left join platform.reservations r on r.id = b.reservation_id
    left join platform.orders o on o.id = r.booking_id
    where not f.is_free and b.unit_id = f.id and b.period && v_period
      and (b.reservation_id is null or b.reservation_id <> all (v_except))
      and not (b.kind = 'hold' and r.state = 'held' and r.hold_expires_at <= now())
    -- The first in the way; for a bike set to maintenance, the downtime that
    -- goes with it.
    order by (f.status = 'maintenance' and b.kind = 'downtime') desc, lower(b.period)
    limit 1
  ) block on true;

  return jsonb_build_object('ok', true, 'units', v_units);
end;
$function$;

revoke all on function platform.unit_choices(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.unit_choices(uuid, jsonb) to authenticated;

-- The end check: a read that runs with its owner's rights, the owner of the
-- order functions, with an empty search path and nothing else set, and that
-- signed-in members alone may call.
do $check$
begin
  if not exists (
    select 1
    from pg_proc p
    where p.oid = 'platform.unit_choices(uuid,jsonb)'::regprocedure
      and p.prosecdef and p.provolatile = 's'
      and p.proconfig = array['search_path=""']
      and p.proowner = (
        select a.proowner from pg_proc a
        where a.oid = 'platform.assign_order_units(uuid,uuid,uuid,uuid[])'::regprocedure)
      and p.proacl is not null
      and (
        select array_agg(distinct a.grantee::regrole::text)
        from aclexplode(p.proacl) a
        where a.grantee <> p.proowner
      ) = array['authenticated']
      and not exists (select 1 from aclexplode(p.proacl) a where a.grantee = 0)
  ) then
    raise exception 'unit-choices: platform.unit_choices() is not closed as wanted';
  end if;
end;
$check$;
