-- HAND-OVER AND CHANGES (Mark, 24 to 26 Dec 2026).
--
-- A return is late by the database's clock, with 10 minutes for the counter:
--   return_rental(), return_early(): priced before the end and its grace,
--   confirmed more than 10 minutes later and after them: stale_price, with
--   "why": "late_now".
-- The undo of a return: revert_return() answers bike_out_since, with
--   "order_id" and "order_number", when one of its bikes or extras has gone
--   out again since.
--
-- Bodies alone, each behind a guard, and the same order of locks. One lock is
-- new: restore_order() takes the customer's row for key share, in its place
-- after the order's.

set local lock_timeout = '10s';

-- 0. What this migration expects to find ---------------------------------------------------------
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in select * from (values
    ('platform.return_rental(uuid,uuid,uuid,jsonb)',
      '1d569b097d05e603cb9efbf48f9cdb49'),
    ('platform.return_early(uuid,uuid,uuid,jsonb)',
      '20d22159d5735077e35361d040e34830'),
    ('platform.revert_return(uuid,uuid,uuid)',
      '3d2c8a59c95740159d9eb8d68b8eddf1')) f(name, body)
  loop
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.body then
      raise exception 'handover: % is not the newest body (md5 %)', v.name, v_md5;
    end if;
  end loop;
end;
$guard$;

create temporary table handover_before on commit drop as
select p.oid, p.prosecdef, p.provolatile, p.proowner, p.proacl::text as acl, p.proconfig
from pg_proc p
where p.oid = any (array[
  to_regprocedure('platform.return_rental(uuid,uuid,uuid,jsonb)'),
  to_regprocedure('platform.return_early(uuid,uuid,uuid,jsonb)'),
  to_regprocedure('platform.revert_return(uuid,uuid,uuid)')]);

-- When each of these units was really with a customer -------------------------------------------
-- One row for each hand-over: from the rental's pickup or the start of that
-- reservation's block, whichever is later (a swap starts a block), until the
-- swap or the return; "ended" is null while it is out. Once a bike was swapped
-- away, a pickup made again gives its rental a later time than the swap: then
-- the swap's own time counts. A read, no lock: the caller holds the units'.
create function platform_private.unit_uses(p_tenant_id uuid, p_unit_ids uuid[])
returns table (
  unit_id uuid,
  order_id uuid,
  rental_id uuid,
  reservation_id uuid,
  is_out boolean,
  began timestamptz,
  ended timestamptz
)
language sql
stable
security definer
set search_path = ''
as $function$
  select b.unit_id, r.booking_id, r.rental_id, r.id, r.state = 'out',
    case
      when r.swapped_at is not null
        and (n.picked_up_at is null or n.picked_up_at > r.swapped_at) then r.swapped_at
      else greatest(lower(b.period), n.picked_up_at)
    end,
    case when r.state = 'returned' then coalesce(r.swapped_at, n.returned_at) end
  from platform.unit_blocks b
  join platform.reservations r on r.tenant_id = b.tenant_id and r.id = b.reservation_id
  join platform.rentals n on n.tenant_id = r.tenant_id and n.id = r.rental_id
  where b.tenant_id = p_tenant_id and b.unit_id = any (p_unit_ids)
    and r.state in ('out', 'returned');
$function$;
revoke all on function platform_private.unit_uses(uuid, uuid[]) from public, anon, authenticated, service_role;

-- return_rental(): late by now; not after the next hand-over --------------------------------------
create or replace function platform.return_rental(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid,
  p_request jsonb default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  v_service boolean := platform_private.app_role() is not distinct from 'service_role';
  v_request jsonb := coalesce(p_request, '{}'::jsonb);
  v_key text;
  v_sent_at timestamptz;
  v_charge jsonb;
  v_waive text;
  v_reason text;
  v_free boolean := false;
  -- Decision H (CR2): the late time is free because the booking was (a
  -- 100% staff price change in force on the rental named).
  v_free_booking boolean := false;
  v_rentals uuid[];
  v_locked uuid[];
  v_target uuid[];
  v_units uuid[];
  v_status text;
  v_currency text;
  v_grace integer;
  v_main record;
  v_now timestamptz;
  -- Issue 234 R-B: the time the app priced at (P).
  v_priced timestamptz;
  v_at timestamptz;
  v_late boolean;
  v_line jsonb;
  v_index bigint;
  v_before uuid[];
  v_charge_id uuid;
  v_return_id uuid := gen_random_uuid();
  v_block record;
  v_end timestamptz;
  v_next timestamptz;
  v_clipped uuid[] := '{}';
  -- "check_in" (check-out PR 1), as the one entry of an array that names
  -- the rental; null when the key is absent.
  v_checks jsonb;
  v_read_unit uuid;
  v_unit uuid;
  v_current numeric;
  v_written jsonb;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or jsonb_typeof(v_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_request) loop
    if v_key not in (
      'returned_at', 'late_charge', 'waive_reason', 'reason', 'no_late_charge', 'free_booking',
      'priced_at', 'check_in')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if v_request ? 'check_in' then
    v_checks := jsonb_build_array(
      platform_private.check_request(v_request -> 'check_in', 'check_in') -> 0
      || jsonb_build_object('rental_id', p_rental_id));
  end if;
  v_sent_at := platform_private.json_time(v_request, 'returned_at', 'invalid_request');
  -- Issue 234 R-B: "priced_at", the time the app priced the change at
  -- (P), only beside the time recorded and equal to it: a change the app
  -- priced at P is recorded at P.
  if v_request ? 'priced_at' then
    v_priced := platform_private.json_time(v_request, 'priced_at', 'invalid_request');
    if v_priced is null or v_sent_at is null or v_priced <> v_sent_at
      -- never beside a reason: a priced return is not a correction
      or v_request ? 'reason' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if v_request ? 'late_charge' and jsonb_typeof(v_request -> 'late_charge') <> 'null' then
    v_charge := v_request -> 'late_charge';
    if jsonb_typeof(v_charge) <> 'object' or v_sent_at is null then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if v_request ? 'waive_reason' and jsonb_typeof(v_request -> 'waive_reason') <> 'null' then
    v_waive := btrim(v_request ->> 'waive_reason');
    if jsonb_typeof(v_request -> 'waive_reason') <> 'string'
      or length(v_waive) not between 1 and 500 or v_charge is not null
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  -- Why a return is dated before now (20261207000100): text, 500 at most;
  -- blank is no reason.
  if v_request ? 'reason' and jsonb_typeof(v_request -> 'reason') <> 'null' then
    if jsonb_typeof(v_request -> 'reason') <> 'string'
      or length(v_request ->> 'reason') > 500
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_reason := nullif(btrim(v_request ->> 'reason'), '');
  end if;
  -- A late time priced at 0 (20261207000100): true only, with the time
  -- priced, never beside a charge or a waiver.
  if v_request ? 'no_late_charge' then
    if v_request -> 'no_late_charge' is distinct from 'true'::jsonb
      or v_sent_at is null or v_charge is not null or v_waive is not null
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_free := true;
  end if;
  -- "free_booking": true (CR2, decision H), only beside "no_late_charge":
  -- the late time costs nothing because the booking was free. Checked
  -- under the order's row below against the change in force.
  if v_request ? 'free_booking' then
    if v_request -> 'free_booking' is distinct from 'true'::jsonb or not v_free then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_free_booking := true;
  end if;
  if not exists (
    select 1 from platform.rentals n
    where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 1. Unlocked: the rental and its extras that are out, the named one
  -- first, then the extras by position (the late charge's line indexes).
  select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
  into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
    and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
    and exists (select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out');
  -- The staff price changes in force on those rentals, for the late
  -- charge's lines (CR2, decision B: a carried change is accepted on them,
  -- as extend_rental() does). Read again under the order's row below.
  perform platform_private.set_price_change_rules(p_tenant_id, p_order_id, v_rentals, null, '{}');

  -- 2. Locks: products and places, then the units of the blocks it moves.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_target
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state = 'out';
  select coalesce(array_agg(distinct b.unit_id), '{}') into v_units
  from platform.unit_blocks b where b.reservation_id = any (v_target);
  perform platform_private.lock_units(v_units);

  -- 3. The order's row; settle a run-out hold.
  perform 1 from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());

  -- 4. Read again.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select o.status, o.currency into v_status, v_currency
  from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  -- The rentals were chosen before any lock: read them again.
  if v_rentals is distinct from (
    select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
      and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
      and exists (
        select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out'
      )
  ) or v_target is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state = 'out'
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if p_rental_id <> all (v_rentals) then
    return jsonb_build_object('ok', false, 'reason', 'not_out');
  end if;
  if platform_private.price_change_rules_moved(p_tenant_id, p_order_id, v_rentals, null, '{}') then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;

  select n.ends_at, n.picked_up_at into v_main from platform.rentals n where n.id = p_rental_id;
  v_now := clock_timestamp();
  v_at := coalesce(v_sent_at, v_now);
  if v_at > v_now then
    return jsonb_build_object('ok', false, 'reason', 'in_the_future');
  end if;
  -- Issue 234 R-B: a price worked out more than 30 minutes before now
  -- (the database's clock, every lock held) is not taken: stale_price,
  -- nothing written. The app checks the same by its own clock first.
  if v_priced is not null and v_now - v_priced > interval '30 minutes' then
    return jsonb_build_object('ok', false, 'reason', 'stale_price');
  end if;
  -- Not late when it was priced, but late by now: priced again, so that the
  -- late time is on the screen. Up to 10 minutes between opening the return
  -- and confirming it make nobody late.
  if v_priced is not null and v_now - v_priced > interval '10 minutes' and exists (
    select 1 from platform.orders o
    where o.id = p_order_id
      and v_at <= v_main.ends_at
        + make_interval(mins => (o.charge_rules ->> 'grace_minutes')::integer)
      and v_now > v_main.ends_at
        + make_interval(mins => (o.charge_rules ->> 'grace_minutes')::integer))
  then
    return jsonb_build_object('ok', false, 'reason', 'stale_price', 'why', 'late_now');
  end if;
  if exists (
    select 1 from platform.rentals n
    where n.id = any (v_rentals) and n.picked_up_at is not null and n.picked_up_at > v_at
  ) then
    return jsonb_build_object('ok', false, 'reason', 'before_pickup');
  end if;
  -- A return dated more than two minutes before now (the database's clock)
  -- is a correction of the recorded time, as edit_return_time() is: it
  -- needs staff_can_edit_return_time (owners and managers always; never
  -- the server, which records a return as it happens) and a reason, kept
  -- on the return's audit event below (order_history() shows it). Two
  -- minutes allow for the app's clock and the database's.
  -- Issue 234 R-B: a return the app priced at P (priced_at, checked
  -- above to be at most 30 minutes back) is the return as it happened,
  -- recorded at P: no correction, so no permission and no reason.
  if v_at < v_now - interval '2 minutes' and v_priced is null then
    if v_service or not platform_private.staff_may(p_tenant_id, 'edit_return_time') then
      return jsonb_build_object('ok', false, 'reason', 'back_dated_not_allowed');
    end if;
    if v_reason is null then
      return jsonb_build_object('ok', false, 'reason', 'reason_needed');
    end if;
  end if;
  -- The order's grace (CR2, plan §7.1): fixed when the order was made,
  -- never the shop's setting of today.
  select (o.charge_rules ->> 'grace_minutes')::integer into v_grace
  from platform.orders o where o.id = p_order_id;
  v_late := v_at > v_main.ends_at + make_interval(mins => v_grace);

  if not v_late and (v_charge is not null or v_waive is not null or v_free) then
    return jsonb_build_object('ok', false, 'reason', 'not_late');
  end if;
  -- A waiver from the waive or the change-price permission (CR2, decision
  -- E), never from the server.
  if v_late and v_waive is not null
    and (v_service or not (platform_private.staff_may(p_tenant_id, 'waive_late_charge')
      or platform_private.staff_may(p_tenant_id, 'change_price')))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  -- Decision H: only with a 100% staff price change in force on the rental
  -- named (its vehicle line), the read set_price_change_rules() makes, of
  -- rows this call holds under the order's row. No permission: whoever may
  -- record the return may send it.
  if v_late and v_free_booking and not coalesce((
      select (x.r ->> 'num')::bigint = (x.r ->> 'den')::bigint
      from (select platform_private.price_change_rules_for(
        p_tenant_id, p_order_id, array[p_rental_id], null, '{}') -> p_rental_id::text as r) x),
      false)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_late and v_charge is null and v_waive is null and not v_free then
    return jsonb_build_object(
      'ok', false, 'reason', 'late_charge_needed',
      'late_from', v_main.ends_at + make_interval(mins => v_grace),
      'ends_at', v_main.ends_at);
  end if;
  if v_waive is not null then
    v_charge := jsonb_build_object(
      'kind', 'late_return',
      'priced_at', platform_private.json_time_text(v_at),
      'total', 0, 'tax_total', 0, 'rate_groups', '[]'::jsonb, 'lines', '[]'::jsonb,
      'snapshot', jsonb_build_object(
        'waived', true, 'reason', v_waive,
        'period_start', platform_private.json_time_text(v_main.ends_at),
        'period_end', platform_private.json_time_text(v_at)));
  elsif v_charge is not null then
    -- A late charge is from each rental's end to the return time, for the
    -- rentals returned here, and more than 0. store_charges() checks that
    -- it adds up.
    if v_charge ->> 'kind' is distinct from 'late_return'
      or coalesce(platform_private.json_whole(v_charge, 'total', 'invalid_charge'), 0) <= 0
      or coalesce(platform_private.json_whole(v_charge, 'deposit', 'invalid_charge'), 0) <> 0
      or jsonb_typeof(v_charge -> 'lines') is distinct from 'array'
      or jsonb_array_length(v_charge -> 'lines') = 0
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    for v_line in select e.value from jsonb_array_elements(v_charge -> 'lines') e loop
      if jsonb_typeof(v_line) <> 'object' then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      v_index := platform_private.json_whole(v_line, 'rental', 'invalid_charge');
      if v_line ->> 'kind' not in ('period', 'extra')
        or v_index is null or v_index >= cardinality(v_rentals)
        or platform_private.json_time(v_line, 'period_end', 'invalid_charge') is distinct from v_at
        or platform_private.json_time(v_line, 'period_start', 'invalid_charge') is distinct from (
          select n.ends_at from platform.rentals n where n.id = v_rentals[v_index + 1])
      then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
    end loop;
  end if;

  -- The check-in of the rental named (check-out PR 1).
  if v_checks is not null then
    if not exists (
      select 1 from platform.rentals n
      where n.id = p_rental_id and n.product_type = 'vehicle'
    ) then
      return jsonb_build_object('ok', false, 'reason', 'check_mismatch');
    end if;
    -- The shop's distance unit changed under an open page.
    if v_checks -> 0 ->> 'odometer_unit' <> (
      select t.distance_unit from platform.tenants t where t.id = p_tenant_id)
    then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
    end if;
    if v_checks -> 0 ? 'odometer_km' then
      select b.unit_id into v_read_unit
      from platform.reservations r
      join platform.unit_blocks b on b.reservation_id = r.id
      where r.id = any (v_target) and r.rental_id = p_rental_id;
    end if;
  end if;

  -- The unit rows, one pass in id order, each once: the unit that gets a
  -- reading at the strength the odometer's writer needs, never waited for;
  -- every other for key share, as before.
  for v_unit in select u from unnest(v_units) u order by u loop
    if v_unit = v_read_unit then
      begin
        perform 1 from platform.units u where u.id = v_unit for no key update nowait;
      exception
        when lock_not_available then
          return jsonb_build_object('ok', false, 'reason', 'try_again');
      end;
    else
      perform 1 from platform.units u where u.id = v_unit for key share;
    end if;
  end loop;

  -- A reading below the vehicle's: asked by the writer's own rule. Dated
  -- before the latest live reading it is only logged, and not asked about.
  if v_read_unit is not null then
    select u.current_odometer_km into v_current
    from platform.units u where u.id = v_read_unit;
    if (v_checks -> 0 ->> 'odometer_km')::numeric < v_current
      and not coalesce((v_checks -> 0 ->> 'confirm_lower')::boolean, false)
      and not coalesce(v_at < (
        select o.at from platform.odometer_readings o
        where o.unit_id = v_read_unit and o.superseded_by is null
        order by o.at desc, o.seq desc
        limit 1), false)
    then
      return jsonb_build_object(
        'ok', false, 'reason', 'lower_reading', 'rental_id', p_rental_id,
        'unit_id', v_read_unit, 'current', v_current);
    end if;
  end if;

  -- 5. Write: rentals, reservations, blocks, then the charge.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;

    for v_block in
      select b.id, b.unit_id, b.period, r.id as reservation_id,
        upper(r.block_period) - r.ends_at as buffer_after
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.reservation_id = any (v_target)
      order by hashtext(b.unit_id::text), b.unit_id
    loop
      select min(lower(x.period)) into v_next
      from platform.unit_blocks x
      where x.unit_id = v_block.unit_id and x.id <> v_block.id
        and lower(x.period) > lower(v_block.period);
      v_end := least(
        greatest(v_at + v_block.buffer_after, lower(v_block.period) + interval '1 second'),
        coalesce(v_next, 'infinity'::timestamptz));
      if v_end < v_at + v_block.buffer_after then
        v_clipped := v_clipped || v_block.unit_id;
      end if;
      if upper_inf(v_block.period) or v_end <> upper(v_block.period) then
        perform set_config('platform.returning_reservation', v_block.reservation_id::text, true);
        update platform.unit_blocks b
        set period = tstzrange(lower(b.period), v_end, '[)')
        where b.id = v_block.id;
        perform set_config('platform.returning_reservation', '', true);
      end if;
    end loop;

    update platform.reservations r set state = 'returned' where r.id = any (v_target);

    -- What each vehicle showed (check-out PR 1).
    v_written := platform_private.write_checks(
      p_tenant_id, p_order_id, v_target, v_checks, 'in', 'return', v_at);

    if v_charge is not null then
      select coalesce(array_agg(c.id), '{}') into v_before
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id;
      perform platform_private.store_charges(
        p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), v_rentals,
        cardinality(v_rentals), true, array['late_return']);
      select c.id into v_charge_id
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);
    end if;

    update platform.rentals n
    set returned_at = v_at, returned_by = platform_private.app_uid(),
      return_id = v_return_id, return_charge_id = v_charge_id
    where n.id = any (v_rentals);

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'return', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'returned_at', v_at, 'late', v_late, 'charge_id', v_charge_id,
        'waived', v_waive is not null, 'waive_reason', v_waive, 'reason', v_reason,
        'free_booking', v_free_booking,
        -- Late and not waived: whether a charge was stored (false: the late
        -- time priced at 0, nothing to pay).
        'with_money', case when v_late and v_waive is null then v_charge is not null end,
        'clipped_unit_ids', to_jsonb(v_clipped))
        || case when v_checks is null then '{}'::jsonb
          else jsonb_build_object('checks', v_written) end);
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'returned_at', v_at, 'late', v_late,
    'charge_id', v_charge_id, 'clipped_unit_ids', to_jsonb(v_clipped));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- return_early(): late by now; "No charge" drops months not begun ---------------------------------
create or replace function platform.return_early(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid,
  p_request jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_choice text;
  v_difference jsonb;
  v_has_change boolean := false;
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  v_key text;
  v_sent_at timestamptz;
  v_charge jsonb;
  v_line jsonb;
  v_leftover text;
  v_rentals uuid[];
  v_target uuid[];
  v_units uuid[];
  v_locked uuid[];
  v_status text;
  v_currency text;
  v_main record;
  v_now timestamptz;
  -- Issue 234 R-B: the time the app priced at (P).
  v_priced timestamptz;
  v_at timestamptz;
  v_index bigint;
  v_block record;
  v_end timestamptz;
  v_clipped uuid[] := '{}';
  v_before uuid[];
  v_charge_id uuid;
  v_return_id uuid := gen_random_uuid();
  v_closed uuid[];
  v_credit bigint;
  -- "check_in" (check-out PR 3): null when the key is absent.
  v_checks jsonb;
  v_read_unit uuid;
  v_unit uuid;
  v_current numeric;
  v_written jsonb;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('returned_at', 'charge', 'price_change', 'charges', 'priced_at', 'check_in') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  if p_request ? 'check_in' then
    v_checks := jsonb_build_array(
      platform_private.check_request(p_request -> 'check_in', 'check_in') -> 0
      || jsonb_build_object('rental_id', p_rental_id));
  end if;
  v_sent_at := platform_private.json_time(p_request, 'returned_at', 'invalid_request');
  -- Issue 234 R-B: "priced_at", the time the app priced the change at
  -- (P), only beside the time recorded and equal to it: a change the app
  -- priced at P is recorded at P.
  if p_request ? 'priced_at' then
    v_priced := platform_private.json_time(p_request, 'priced_at', 'invalid_request');
    if v_priced is null or v_sent_at is null or v_priced <> v_sent_at then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  v_charge := p_request -> 'charge';
  -- A rental with a staff price change, returned early (Mark, 4 Dec 2026,
  -- decision 2): "price_change" is the choice for the days used: "keep"
  -- (the same percentage off: the early_return charge alone, as before),
  -- "recalculate" (the standard price: a difference charge taking back
  -- what was charged for the time used and billing it at list, its period
  -- line marked price_change_dropped) or "new" (a new price, the same
  -- shape with the period line a new change, needing
  -- staff_can_change_price). "charges" is that one difference charge.
  v_choice := p_request ->> 'price_change';
  v_difference := p_request -> 'charges';
  if (p_request ? 'price_change' and (jsonb_typeof(p_request -> 'price_change') <> 'string'
      or v_choice not in ('keep', 'recalculate', 'new')))
    or (v_difference is not null and (jsonb_typeof(v_difference) <> 'array'
      or jsonb_array_length(v_difference) <> 1
      or v_choice is distinct from 'recalculate' and v_choice is distinct from 'new'))
    or (v_choice in ('recalculate', 'new') and v_difference is null)
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if jsonb_typeof(v_charge) is distinct from 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  perform platform_private.store_charges(
    p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), null, 200, false,
    array['early_return']);
  if v_difference is not null then
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, v_difference, null, 200, false, array['difference']);
    -- Its lines: credits (what was charged for the time used, taken back)
    -- and the main rental's period line for the time used, marked as the
    -- choice says.
    if exists (
      select 1 from jsonb_array_elements(v_difference -> 0 -> 'lines') e
      where e.value ->> 'kind' not in ('credit', 'period')
        or (e.value ->> 'kind' = 'period' and (
          e.value -> 'rental' is distinct from '0'::jsonb
          or (v_choice = 'recalculate' and e.value -> 'price_change_dropped' is distinct from 'true'::jsonb)
          or (v_choice = 'new' and e.value -> 'price_changed' is distinct from 'true'::jsonb)))
    ) or (
      select count(*) from jsonb_array_elements(v_difference -> 0 -> 'lines') e
      where e.value ->> 'kind' = 'period') <> 1
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
  end if;
  v_leftover := v_charge -> 'snapshot' -> 'rental_change' ->> 'leftover';
  if v_leftover is null
    or v_leftover not in ('credit', 'refund', 'no_charge')
    or platform_private.json_int(v_charge, 'total', 'invalid_charge') > 0
    -- "No charge": the shop keeps the unused part, so the charge is 0
    -- (review of PR 102).
    or (v_leftover = 'no_charge' and platform_private.json_int(v_charge, 'total', 'invalid_charge') <> 0)
    or exists (
      select 1 from jsonb_array_elements(coalesce(v_charge -> 'lines', '[]'::jsonb)) e
      where e.value ->> 'kind' <> 'credit')
  then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  if not platform_private.rental_change_allowed(p_tenant_id, 'leftover', v_leftover) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not exists (
    select 1 from platform.rentals n
    where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 1. Unlocked: the rental and its extras that are out, the named one
  -- first, then the extras by position (the charge's line indexes).
  select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
  into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
    and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
    and exists (select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out');

  -- 2. Locks: products and places, then the units of the blocks it ends.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_target
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state = 'out';
  select coalesce(array_agg(distinct b.unit_id), '{}') into v_units
  from platform.unit_blocks b where b.reservation_id = any (v_target);
  perform platform_private.lock_units(v_units);

  -- 3. The order's row; settle a run-out hold.
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());

  -- 4. Read again.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  if v_rentals is distinct from (
    select coalesce(array_agg(n.id order by (n.id <> p_rental_id), n.position, n.id), '{}')
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked'
      and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
      and exists (
        select 1 from platform.reservations r where r.rental_id = n.id and r.state = 'out')
  ) or v_target is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state = 'out'
  ) or v_units is distinct from (
    select coalesce(array_agg(distinct b.unit_id), '{}')
    from platform.unit_blocks b where b.reservation_id = any (v_target)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if p_rental_id <> all (v_rentals) then
    return jsonb_build_object('ok', false, 'reason', 'not_out');
  end if;
  -- The rentals it returns early with their changes: it makes them
  -- shorter, so a change may be dropped there without the permission
  -- (decision 2). The main rental's change needs the choice.
  perform platform_private.set_price_change_rules(
    p_tenant_id, p_order_id, v_rentals, null, v_rentals);
  v_has_change := (
    nullif(current_setting('platform.price_change_rules', true), '')::jsonb
  ) ? p_rental_id::text;
  if v_has_change and v_choice is null then
    return jsonb_build_object('ok', false, 'reason', 'price_change_choice_needed');
  end if;
  if not v_has_change and v_choice is not null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  select n.ends_at, n.picked_up_at into v_main from platform.rentals n where n.id = p_rental_id;
  v_now := clock_timestamp();
  v_at := coalesce(v_sent_at, v_now);
  if v_at > v_now then
    return jsonb_build_object('ok', false, 'reason', 'in_the_future');
  end if;
  -- Issue 234 R-B: a price worked out more than 30 minutes before now
  -- (the database's clock, every lock held) is not taken: stale_price,
  -- nothing written. The app checks the same by its own clock first.
  if v_priced is not null and v_now - v_priced > interval '30 minutes' then
    return jsonb_build_object('ok', false, 'reason', 'stale_price');
  end if;
  -- Not late when it was priced, but late by now: priced again, so that the
  -- late time is on the screen. Up to 10 minutes between opening the return
  -- and confirming it make nobody late.
  if v_priced is not null and v_now - v_priced > interval '10 minutes' and exists (
    select 1 from platform.orders o
    where o.id = p_order_id
      and v_at <= v_main.ends_at
        + make_interval(mins => (o.charge_rules ->> 'grace_minutes')::integer)
      and v_now > v_main.ends_at
        + make_interval(mins => (o.charge_rules ->> 'grace_minutes')::integer))
  then
    return jsonb_build_object('ok', false, 'reason', 'stale_price', 'why', 'late_now');
  end if;
  if exists (
    select 1 from platform.rentals n
    where n.id = any (v_rentals) and n.picked_up_at is not null and n.picked_up_at > v_at
  ) then
    return jsonb_build_object('ok', false, 'reason', 'before_pickup');
  end if;
  if v_at >= v_main.ends_at then
    return jsonb_build_object('ok', false, 'reason', 'not_early');
  end if;
  -- Each credit line takes back part of a period of one of the rentals
  -- returned, from the return time on.
  for v_line in select e.value from jsonb_array_elements(coalesce(v_charge -> 'lines', '[]'::jsonb)) e loop
    v_index := platform_private.json_whole(v_line, 'rental', 'invalid_charge');
    if v_index is null or v_index >= cardinality(v_rentals)
      or platform_private.json_time(v_line, 'period_start', 'invalid_charge') < v_at
      or platform_private.json_time(v_line, 'period_end', 'invalid_charge') > (
        select n.ends_at from platform.rentals n where n.id = v_rentals[v_index + 1])
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
  end loop;

  -- The check-in of the rental named (check-out PR 3), as return_rental()
  -- takes it.
  if v_checks is not null then
    if not exists (
      select 1 from platform.rentals n
      where n.id = p_rental_id and n.product_type = 'vehicle'
    ) then
      return jsonb_build_object('ok', false, 'reason', 'check_mismatch');
    end if;
    -- The shop's distance unit changed under an open page.
    if v_checks -> 0 ->> 'odometer_unit' <> (
      select t.distance_unit from platform.tenants t where t.id = p_tenant_id)
    then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
    end if;
    if v_checks -> 0 ? 'odometer_km' then
      select b.unit_id into v_read_unit
      from platform.reservations r
      join platform.unit_blocks b on b.reservation_id = r.id
      where r.id = any (v_target) and r.rental_id = p_rental_id;
    end if;
  end if;

  -- The unit rows, one pass in id order, each once: the unit that gets a
  -- reading at the strength the odometer's writer needs, never waited for;
  -- every other for key share, as before.
  for v_unit in select u from unnest(v_units) u order by u loop
    if v_unit = v_read_unit then
      begin
        perform 1 from platform.units u where u.id = v_unit for no key update nowait;
      exception
        when lock_not_available then
          return jsonb_build_object('ok', false, 'reason', 'try_again');
      end;
    else
      perform 1 from platform.units u where u.id = v_unit for key share;
    end if;
  end loop;

  -- A reading below the vehicle's: asked by the writer's own rule.
  v_current := platform_private.lower_reading(v_read_unit, v_checks -> 0, v_at);
  if v_current is not null then
    return jsonb_build_object(
      'ok', false, 'reason', 'lower_reading', 'rental_id', p_rental_id,
      'unit_id', v_read_unit, 'current', v_current);
  end if;

  -- 5. Write: rentals, reservations, blocks, then the charge.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;

    for v_block in
      select b.id, b.unit_id, b.period, upper(r.block_period) - r.ends_at as buffer_after
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.reservation_id = any (v_target)
      order by hashtext(b.unit_id::text), b.unit_id
    loop
      v_end := platform_private.block_end_at(v_block.id, v_at, v_block.buffer_after);
      if v_end < v_at + v_block.buffer_after then
        v_clipped := v_clipped || v_block.unit_id;
      end if;
      if upper_inf(v_block.period) or v_end <> upper(v_block.period) then
        update platform.unit_blocks b set period = tstzrange(lower(b.period), v_end, '[)')
        where b.id = v_block.id;
      end if;
    end loop;
    update platform.reservations r set state = 'returned' where r.id = any (v_target);

    -- What each vehicle showed (check-out PR 3).
    v_written := platform_private.write_checks(
      p_tenant_id, p_order_id, v_target, v_checks, 'in', 'return_early', v_at);

    select coalesce(array_agg(c.id), '{}') into v_before
    from platform.order_charges c where c.tenant_id = p_tenant_id and c.order_id = p_order_id;
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), v_rentals,
      cardinality(v_rentals), true, array['early_return']);
    select c.id into v_charge_id
    from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);
    -- The choice for the days used: the difference charge (recalculate or
    -- new), each line checked against the rental's rule by store_charges();
    -- "keep" is said in History here, as a kept change is elsewhere.
    if v_difference is not null then
      perform platform_private.store_charges(
        p_tenant_id, p_order_id, v_currency, v_difference, v_rentals,
        cardinality(v_rentals), true, array['difference']);
    elsif v_choice = 'keep' then
      perform platform_private.audit(
        p_tenant_id, 'bookings', p_order_id::text, 'price_change_kept', null,
        jsonb_build_object(
          'rental_id', p_rental_id,
          'percent_bp', round((current_setting('platform.price_change_rules', true)::jsonb
            -> p_rental_id::text ->> 'num')::numeric * 10000
            / (current_setting('platform.price_change_rules', true)::jsonb
            -> p_rental_id::text ->> 'den')::numeric)::integer));
    end if;

    -- The billed periods left unused: closed at the return time
    -- (revert_return() opens them again by that time).
    with closed as (
      update platform.order_lines l set closed_at = v_at
      from platform.order_charges c
      where c.id = l.charge_id and c.status <> 'void' and l.rental_id = any (v_rentals)
        and l.kind in ('period', 'extra') and l.closed_at is null and l.period_end > v_at
      returning l.id
    )
    select coalesce(array_agg(closed.id order by closed.id), '{}') into v_closed from closed;

    update platform.rentals n
    set returned_at = v_at, returned_by = platform_private.app_uid(),
      return_id = v_return_id, return_charge_id = v_charge_id
    where n.id = any (v_rentals);

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'return_early', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'returned_at', v_at, 'charge_id', v_charge_id, 'leftover', v_leftover,
        'total', (v_charge ->> 'total'), 'closed_line_ids', to_jsonb(v_closed),
        'clipped_unit_ids', to_jsonb(v_clipped), 'price_change', v_choice)
        || case when v_checks is null then '{}'::jsonb
          else jsonb_build_object('checks', v_written) end);
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  v_credit := ((platform_private.order_money_core(p_tenant_id, p_order_id)) ->> 'credit')::bigint;
  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'returned_at', v_at, 'charge_id', v_charge_id,
    'clipped_unit_ids', to_jsonb(v_clipped),
    'refund_due', case when v_leftover = 'refund'
      then least(v_credit, -platform_private.json_int(v_charge, 'total', 'invalid_charge'))
      else 0 end);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- revert_return(): not when the bike has gone out again -------------------------------------------
create or replace function platform.revert_return(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rental_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'revert');
  v_main record;
  v_rentals uuid[];
  v_target uuid[];
  v_locked uuid[];
  v_units uuid[];
  v_status text;
  v_block record;
  -- The early return's difference charge (decision 2's recalculate or new
  -- price), taken back with the return (Mark, 4 Dec 2026).
  v_diff record;
  v_diff_money bigint;
  v_taken uuid;
  v_restored jsonb := '[]'::jsonb;
  -- The jobs whose holds are in the way (fleet care 5b).
  v_jobs jsonb;
  v_others boolean;
  -- The hand-over since, of one of these units.
  v_since record;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  select n.return_id, n.return_charge_id, n.status, n.returned_at, n.late_charged into v_main
  from platform.rentals n
  where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  if v_main.return_id is null or v_main.status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_returned');
  end if;

  -- 1. Unlocked: what that return wrote.
  select coalesce(array_agg(n.id order by n.id), '{}') into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.return_id = v_main.return_id;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_target
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state = 'returned' and r.swapped_at is null;

  -- 2. Locks: the order's live rows and the ones it makes live again.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, v_target, '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select coalesce(array_agg(distinct b.unit_id), '{}') into v_units
  from platform.unit_blocks b where b.reservation_id = any (v_target);
  perform platform_private.lock_units(v_units);

  -- 3. The order's row; settle a run-out hold.
  perform 1 from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());

  -- 4. Read again.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  -- The return as it stands under the order's row: another revert and
  -- return in between would have given it another id.
  if (select n.return_id from platform.rentals n where n.id = p_rental_id)
      is distinct from v_main.return_id
    or (select n.return_charge_id from platform.rentals n where n.id = p_rental_id)
      is distinct from v_main.return_charge_id
    -- Its status too: read before the locks (cancel_rental, stage 5, will
    -- cancel a rental under this same row; review of PR 94).
    or (select n.status from platform.rentals n where n.id = p_rental_id)
      is distinct from 'booked'
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if v_rentals is distinct from (
    select coalesce(array_agg(n.id order by n.id), '{}') from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.return_id = v_main.return_id
  ) or v_target is distinct from (
    select coalesce(array_agg(r.id order by r.id), '{}') from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state = 'returned' and r.swapped_at is null
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if cardinality(v_target) = 0 then
    return jsonb_build_object('ok', false, 'reason', 'not_returned');
  end if;
  -- Money on the return's charge: refused, nothing written. So is a return
  -- whose time was edited with money moved (a difference beside the charge,
  -- stage 6).
  if v_main.late_charged is not null then
    return jsonb_build_object('ok', false, 'reason', 'charge_has_money');
  end if;
  if v_main.return_charge_id is not null and exists (
    select 1 from platform.order_charges c
    where c.id = v_main.return_charge_id and c.status <> 'void'
  ) and coalesce((
    select sum(a.amount)
    from platform.payment_allocations a
    -- A credit charge set against it (credit_applied: not money, §6.4) is
    -- not money on it: the void undoes that row and the credit is back
    -- (stage 6; an early return's own credit, applied to an unpaid charge).
    join platform.payments f on f.id = a.payment_id and f.kind <> 'credit_applied'
    where a.charge_id = v_main.return_charge_id
  ), 0) <> 0 then
    return jsonb_build_object('ok', false, 'reason', 'charge_has_money');
  end if;

  -- One of these bikes (or extras) is out on another reservation, or went out
  -- again at or after this return. A booking that is still ahead is no
  -- hand-over. The units' locks are held, and a pickup needs them, so the
  -- answer can't change before the write.
  select x.order_id, o.number into v_since
  from platform_private.unit_uses(p_tenant_id, v_units) x
  join platform.orders o on o.id = x.order_id
  where x.reservation_id <> all (v_target) and (x.is_out or x.began >= v_main.returned_at)
  order by x.is_out desc, x.began desc, x.reservation_id
  limit 1;
  if found then
    return jsonb_build_object(
      'ok', false, 'reason', 'bike_out_since', 'order_id', v_since.order_id,
      'order_number', v_since.number);
  end if;

  perform 1 from platform.units u where u.id = any (v_units) order by u.id for key share;

  -- 5. Write: rentals, reservations, blocks, then the charge.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;

    -- Each block back to the booked end (the reservation's block_period,
    -- kept in step by extend_rental()). A reservation a swap closed is not
    -- among them: it stays returned (§14, stage 4).
    -- Longer than now: the guard refuses it on a unit no longer in the
    -- fleet, and the exclusion constraint if the time was booked since.
    for v_block in
      select b.id, upper(r.block_period) as booked_end, b.period
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.reservation_id = any (v_target)
      order by hashtext(b.unit_id::text), b.unit_id
    loop
      if upper_inf(v_block.period) or upper(v_block.period) <> v_block.booked_end then
        update platform.unit_blocks b
        set period = tstzrange(lower(b.period), v_block.booked_end, '[)')
        where b.id = v_block.id;
      end if;
    end loop;

    update platform.reservations r set state = 'out' where r.id = any (v_target);
    -- Its check-in records are voided (check-out PR 1). The odometer log and
    -- the vehicle keep the reading: it was read.
    update platform.inspections i
    set voided_at = clock_timestamp(), voided_by = platform_private.app_uid()
    where i.reservation_id = any (v_target) and i.kind = 'in' and i.voided_at is null;
    -- An early return's closed periods open again (they were closed at its
    -- time, stage 6).
    if exists (
      select 1 from platform.order_charges c
      where c.id = v_main.return_charge_id and c.kind = 'early_return'
    ) then
      update platform.order_lines l set closed_at = null
      where l.rental_id = any (v_rentals) and l.closed_at = v_main.returned_at;
    end if;
    update platform.rentals n
    set returned_at = null, returned_by = null, return_id = null, return_charge_id = null,
      late_charged = null
    where n.id = any (v_rentals);
    -- The return's charge, voided (it holds no money: checked above). The
    -- credit trigger runs and finds nothing to release.
    update platform.order_charges c set status = 'void'
    where c.id = v_main.return_charge_id and c.status = 'open';
    -- An early return that recalculated a special price, or set a new one,
    -- wrote a difference charge beside its own (return_early(), "price_change"
    -- in its snapshot, written in the same transaction). Reverting the return
    -- restores the special price whole (Mark, 4 Dec 2026): that charge is
    -- voided when it holds no money, and when it does it stays and a credit
    -- beside it takes it back line by line (each line's period and amount,
    -- negated: a period line becomes a credit line, a credit line a manual
    -- line). The rental's change is then in force again
    -- (price_change_rules_for() leaves out a line taken back whole).
    for v_diff in
      select c.id, c.total, c.tax_total, c.rate_groups, c.snapshot, c.currency
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id
        and c.kind = 'difference' and c.status <> 'void' and c.snapshot ? 'price_change'
        and c.created_at = (
          select r.created_at from platform.order_charges r where r.id = v_main.return_charge_id)
        and exists (
          select 1 from platform.order_lines l
          where l.charge_id = c.id and l.rental_id = any (v_rentals))
      order by c.id
    loop
      select coalesce(sum(a.amount), 0) into v_diff_money
      from platform.payment_allocations a
      join platform.payments f on f.id = a.payment_id and f.kind <> 'credit_applied'
      where a.charge_id = v_diff.id;
      if v_diff_money = 0 then
        update platform.order_charges c set status = 'void' where c.id = v_diff.id;
        v_restored := v_restored || jsonb_build_object('charge_id', v_diff.id, 'voided', true);
      else
        insert into platform.order_charges (
          tenant_id, order_id, kind, currency, priced_at, due_at, total, tax_total, deposit,
          rate_groups, snapshot
        )
        values (
          p_tenant_id, p_order_id, 'difference', v_diff.currency, now(), null,
          -v_diff.total, -v_diff.tax_total, 0,
          coalesce((
            select jsonb_agg(
              (select jsonb_object_agg(k.key, case
                  when k.key = 'rate_bp' then k.value
                  when jsonb_typeof(k.value) = 'number' then to_jsonb(-(k.value #>> '{}')::numeric)
                  when jsonb_typeof(k.value) = 'string' and (k.value #>> '{}') ~ '^-?[0-9]+$'
                    then to_jsonb((-(k.value #>> '{}')::bigint)::text)
                  else k.value end)
               from jsonb_each(g.value) k))
            from jsonb_array_elements(v_diff.rate_groups) g), '[]'::jsonb),
          jsonb_build_object(
            'non_taxable', (-coalesce((v_diff.snapshot ->> 'non_taxable')::bigint, 0))::text,
            'totals', jsonb_build_object('total', (-v_diff.total)::text, 'vat', (-v_diff.tax_total)::text),
            'difference_of', jsonb_build_array(v_diff.id),
            'taken_back_by', 'revert_return')
        )
        returning id into v_taken;
        insert into platform.order_lines (
          tenant_id, order_id, charge_id, rental_id, kind, product_id, product_type,
          period_start, period_end, quantity, amount, tax_rate_bp, tax_profile_id,
          tax_profile_name, tax_inclusive, tax_amount, deposit, currency, note, position
        )
        select p_tenant_id, p_order_id, v_taken, l.rental_id,
          case when l.amount > 0 then 'credit' else 'manual' end,
          l.product_id, l.product_type, l.period_start, l.period_end, l.quantity,
          -l.amount, l.tax_rate_bp, l.tax_profile_id, l.tax_profile_name, l.tax_inclusive,
          -l.tax_amount, 0, l.currency, 'Taken back from charge ' || v_diff.id, l.position
        from platform.order_lines l where l.charge_id = v_diff.id;
        v_restored := v_restored || jsonb_build_object(
          'charge_id', v_diff.id, 'voided', false, 'credit_charge_id', v_taken);
      end if;
    end loop;
    if jsonb_array_length(v_restored) > 0 then
      perform platform_private.audit(
        p_tenant_id, 'bookings', p_order_id::text, 'price_change_restored', null,
        jsonb_build_object('rental_id', p_rental_id, 'charges', v_restored));
    end if;

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'revert_return', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'voided_charge_id', v_main.return_charge_id));
  exception
    when exclusion_violation then
      -- What stands in the time this undo wanted. One that is a job's (its
      -- own hold, still downtime on its own vehicle) is named: voiding the
      -- job clears it (fleet care 5b).
      select
        jsonb_agg(x.job order by x.opened_at, x.job_id) filter (where x.job_id is not null),
        bool_or(x.job_id is null)
      into v_jobs, v_others
      from (
        select j.id as job_id, j.opened_at,
          jsonb_build_object(
            'job_id', j.id, 'unit_id', j.unit_id, 'status', j.status,
            'opened_at', j.opened_at,
            'tasks', coalesce((
              select jsonb_agg(
                jsonb_build_object('task_id', t.id, 'code', t.code, 'name', t.name)
                order by t.position, t.id)
              from platform.maintenance_job_tasks mt
              join platform.service_tasks t on t.id = mt.task_id
              where mt.job_id = j.id), '[]'::jsonb),
            'from', min(lower(b.period)),
            'until', case when not bool_or(upper_inf(b.period)) then max(upper(b.period)) end
          ) as job
        from platform.unit_blocks w
        join platform.reservations r on r.id = w.reservation_id
        join platform.unit_blocks b
          on b.unit_id = w.unit_id
          and lower(b.period) < upper(r.block_period)
          and (upper_inf(b.period) or upper(b.period) > lower(w.period))
          and (b.reservation_id is null or b.reservation_id <> all (v_target))
        left join platform.maintenance_jobs j
          on j.unit_id = b.unit_id and b.kind = 'downtime'
          and (j.block_id = b.id or b.id = any (j.earlier_block_ids))
        where w.reservation_id = any (v_target)
        group by j.id
      ) x;
      if v_jobs is not null then
        return jsonb_build_object('ok', false, 'reason', 'unit_taken',
          'in_the_way', jsonb_build_object('jobs', v_jobs, 'others', v_others));
      end if;
      return jsonb_build_object('ok', false, 'reason', 'unit_taken');
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_ids', to_jsonb(v_rentals), 'voided_charge_id', v_main.return_charge_id);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- The end check -----------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  for v in select * from (values
    ('platform.return_rental(uuid,uuid,uuid,jsonb)',
      '7f3ceabf7f3d89645055c7648e063f32'),
    ('platform.return_early(uuid,uuid,uuid,jsonb)',
      '54f02992ebabe21731968a62c651e809'),
    ('platform.revert_return(uuid,uuid,uuid)',
      '6554b45cfeae589f292e0879b2ff7342'),
    ('platform_private.unit_uses(uuid,uuid[])',
      '38a15b2e8ddcb71945f1b3acdc5619e9')) f(name, body)
  loop
    if not exists (
      select 1 from pg_proc p
      where p.oid = to_regprocedure(v.name) and md5(p.prosrc) = v.body)
    then
      raise exception 'handover: % is not as wanted', v.name;
    end if;
  end loop;
  -- The same owner, rights and settings as before, for every role.
  if (select count(*) from handover_before) <> 3 or exists (
    select 1 from handover_before b
    left join pg_proc p on p.oid = b.oid
    where (p.prosecdef, p.provolatile, p.proowner, p.proacl::text, p.proconfig)
      is distinct from (b.prosecdef, b.provolatile, b.proowner, b.acl, b.proconfig))
  then
    raise exception 'handover: the rights or settings of a function changed';
  end if;
  if exists (
    select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a
    where p.oid = to_regprocedure('platform_private.unit_uses(uuid,uuid[])')
      and a.grantee <> p.proowner)
  then
    raise exception 'handover: unit_uses() is not closed';
  end if;
end;
$check$;
