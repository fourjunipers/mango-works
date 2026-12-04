-- Phase 3 stage 9, after the Fable review of PR 106 (Mark, 3 Dec 2026):
-- a return dated before now needs staff_can_edit_return_time and a reason.
--
-- The order page's Return dialog let any member pick the return time, so a
-- staff member who may neither waive a late charge nor edit a return time
-- could make a rental three hours late "on time" by dating its return at
-- the booked end (the review's proof). return_rental() now treats a time
-- more than two minutes before the database's now as what it is, a
-- correction of the recorded time, and asks what edit_return_time() asks:
--   * staff_can_edit_return_time (staff_may(): owners and managers always,
--     staff when the shop allows it; never the server, which records a
--     return as it happens): back_dated_not_allowed otherwise;
--   * a reason ("reason", 1 to 500 characters once trimmed):
--     reason_needed otherwise.
-- The reason is kept on the return's own audit event (after.reason), the
-- record of who returned it and when: order_history() already shows that
-- key to owners, managers and staff (stage 7), so no column and no read
-- changes. "Now" (no time, or one within two minutes) needs neither. Late
-- is judged on the time recorded, as before.
--
-- A late return with nothing to pay (Mark, 3 Dec 2026, after the re-check
-- of PR 106): a few hours booked are billed a whole day, so a return a few
-- hours late can price its late time at 0, which a late charge may not be.
-- The app then sends "no_late_charge": true with the time it priced; the
-- return is recorded late, no charge row is written (rentals.late_charged
-- stays empty), and the audit event says late with with_money false, which
-- order_history() already shows ("returned late, nothing to pay"). Without
-- it, a late return with no charge is still late_charge_needed. The
-- database can't check the 0 itself (the price comes from the app), the
-- same limit as the price trust and the one-unit late charge recorded in
-- plan §14, closed at the Neon move (neon-move-plan §8).
--
-- Only return_rental() is re-created (its body checked first, as earlier
-- migrations do); its locks, its lock order (root CLAUDE.md) and its
-- 6-second lock timeout are unchanged, and it writes order_charges under
-- the order's row as before (charge-writers.test.ts). It reads the caller
-- only through staff_may() and app_role() (the caller pin is unchanged).

do $guard$
declare
  v_md5 text;
begin
  select md5(p.prosrc) into v_md5
  from pg_proc p
  where p.oid = 'platform.return_rental(uuid,uuid,uuid,jsonb)'::regprocedure;
  if v_md5 is distinct from '05e0ebea6695fd838aa4dfac5d44b82b' then
    raise exception 'platform.return_rental is not the body stage 4 left (md5 %)', v_md5;
  end if;
end;
$guard$;

-- return_rental(): a rental out → returned, with its extras that are out
-- (plan §2.3, §2.6, §6.3; decisions 7, 8, 19, 21). Never refused for being
-- late.
--
-- p_request (optional): {
--   "returned_at":  the recorded return time; absent: now. Never in the
--                   future, never before the pickup.
--   "late_charge":  the late charge, worked out by @mango/core
--                   (extensionPrice) before the call, in store_charges()'s
--                   shape: { "kind": "late_return", "priced_at", "total",
--                   "tax_total", "rate_groups", "snapshot", "lines": [...] }.
--                   Each line is a period or extra line of one of the
--                   rentals returned ("rental": 0 for the one named, then
--                   its extras by position), from that rental's end to the
--                   return time. Needs "returned_at", so both sides price
--                   the same moment.
--   "waive_reason": the late charge waived (staff_can_waive_late_charge;
--                   never the server), stored as a late charge of 0 with
--                   the reason (§6.3).
--   "reason":       why a return is dated more than two minutes before now
--                   (needed then, with staff_can_edit_return_time).
--   "no_late_charge": true: late, and the late time priced at 0 by the app
--                   (20261207000100): recorded late with no charge. Needs
--                   "returned_at"; never with "late_charge" or
--                   "waive_reason"; a return in time with it is not_late.
-- }
-- Late = the recorded time is after the rental's end plus the shop's grace
-- (late_return_grace_minutes, 60 by default). Not late: no charge is taken.
--
-- The block's end becomes the recorded time plus the after-buffer the
-- rental was booked with, clipped at the start of the unit's next block
-- (the next booking is then at risk, "turnaround short", read in stage 7).
-- A return before the booked end frees the unit from then on and moves no
-- money (crediting the unused part is return_early(), stage 6). A unit
-- marked lost while out is returned the same way (unit_blocks_guard's one
-- exception, under the platform.returning_reservation marker).
--
-- Reasons: not_out, in_the_future, before_pickup, back_dated_not_allowed,
-- reason_needed, late_charge_needed (with
-- "late_from": the end plus the grace), not_late (a charge, a waiver or
-- no_late_charge for a return in time), not_found.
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
  v_rentals uuid[];
  v_locked uuid[];
  v_target uuid[];
  v_units uuid[];
  v_status text;
  v_currency text;
  v_grace integer;
  v_main record;
  v_now timestamptz;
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
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or jsonb_typeof(v_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_request) loop
    if v_key not in ('returned_at', 'late_charge', 'waive_reason', 'reason', 'no_late_charge') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_sent_at := platform_private.json_time(v_request, 'returned_at', 'invalid_request');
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

  select n.ends_at, n.picked_up_at into v_main from platform.rentals n where n.id = p_rental_id;
  v_now := clock_timestamp();
  v_at := coalesce(v_sent_at, v_now);
  if v_at > v_now then
    return jsonb_build_object('ok', false, 'reason', 'in_the_future');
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
  if v_at < v_now - interval '2 minutes' then
    if v_service or not platform_private.staff_may(p_tenant_id, 'edit_return_time') then
      return jsonb_build_object('ok', false, 'reason', 'back_dated_not_allowed');
    end if;
    if v_reason is null then
      return jsonb_build_object('ok', false, 'reason', 'reason_needed');
    end if;
  end if;
  select t.late_return_grace_minutes into v_grace from platform.tenants t where t.id = p_tenant_id;
  v_late := v_at > v_main.ends_at + make_interval(mins => v_grace);

  if not v_late and (v_charge is not null or v_waive is not null or v_free) then
    return jsonb_build_object('ok', false, 'reason', 'not_late');
  end if;
  if v_late and v_waive is not null
    and (v_service or not platform_private.staff_may(p_tenant_id, 'waive_late_charge'))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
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

  perform 1 from platform.units u where u.id = any (v_units) order by u.id for key share;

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
        -- Late and not waived: whether a charge was stored (false: the late
        -- time priced at 0, nothing to pay).
        'with_money', case when v_late and v_waive is null then v_charge is not null end,
        'clipped_unit_ids', to_jsonb(v_clipped)));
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

revoke all on function platform.return_rental(uuid, uuid, uuid, jsonb) from public, anon;
grant execute on function platform.return_rental(uuid, uuid, uuid, jsonb)
  to authenticated, service_role;
alter function platform.return_rental(uuid, uuid, uuid, jsonb) set lock_timeout = '6s';
