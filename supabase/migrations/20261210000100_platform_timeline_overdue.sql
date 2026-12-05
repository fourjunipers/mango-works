-- Phase 3 stage 11 follow-up: platform.timeline() returns a rental that is
-- still out and became overdue before the window starts (docs/PROGRESS.md,
-- stage 11 › Known, 5 Dec 2026).
--
-- Builds on 20261208000100_platform_order_follow_ups. No earlier migration is
-- touched. One function is re-created, read from the database first behind
-- the MD5 guard below, as earlier migrations do:
--
--   timeline()  returned only the blocks that overlap the window. A rental
--               picked up and not returned (its reservation 'out') whose
--               booked end is at or before the window's start has a block
--               that ended by then (with no after-buffer, exactly at it: the
--               window is half-open), so it was not returned at all, though
--               the calendar draws an overdue rental from its start to now
--               (apps/platform/lib/gantt.ts drawnEnd()). Each unit's blocks
--               now also include the block of every such rental on that
--               unit, whatever the window (one in a window that starts after
--               now is not drawn: the app draws it to now).
--               Its block is the same object as any other, "overdue": true;
--               nothing is added for a returned, cancelled or expired
--               reservation, nor for a booking never picked up.
--               Indexed (Fable review of PR 117): those blocks are read once,
--               before the units: the reservations by
--               reservations_out_end_idx (state 'out', by end), their blocks
--               by unit_blocks_reservation_idx, only those not in the window
--               (which the window's read already has, so each comes once).
--               Each unit's blocks are the window's, read as before, and
--               beside them its own of those few, so the cost grows neither
--               with the unit's history nor with units times overdue rentals.
--
-- Nothing else changes: the arguments and the answer's shape, the callers
-- (apps/platform/lib/calendar-data.ts), who may read it (every member;
-- reads_units()), what mechanics and drivers see (no customer), the tenant
-- filter on every table read, the unassigned lane (a reservation that is out
-- has all its units), the grants. No lock is taken (a stable read).

-- 1. The function is as 20261204000100 left it ------------------------------------------

do $guard$
declare
  v_expected constant jsonb := jsonb_build_object(
    'platform.timeline(uuid,timestamptz,timestamptz,uuid)', '4461eacab99c162e803b20307d02a309'
  );
  v_name text;
  v_md5 text;
begin
  for v_name in select jsonb_object_keys(v_expected) loop
    select md5(p.prosrc) into v_md5
    from pg_proc p
    where p.oid = v_name::regprocedure;
    if v_md5 is distinct from v_expected ->> v_name then
      raise exception '% is not the body 20261204000100 left (md5 %, expected %)',
        v_name, v_md5, v_expected ->> v_name;
    end if;
  end loop;
end;
$guard$;

-- 2. timeline -------------------------------------------------------------------------------
-- As 20261204000100 §10: every unit at the place (or the shop) with its
-- blocks over [p_from, p_to) (at most 93 days), and the unassigned lane.
-- A unit's blocks also include the block of a rental still out whose booked
-- end is at or before p_from (overdue; drawn from its start to now). Every
-- member.
create or replace function platform.timeline(
  p_tenant_id uuid,
  p_from timestamptz,
  p_to timestamptz,
  p_location_id uuid default null
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
  v_full boolean;
  v_now timestamptz := now();
  v_range tstzrange;
  v_risk jsonb;
  v_overdue platform.unit_blocks[];
begin
  if not platform_private.reads_units(v_role) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_from is null or p_to is null or p_to <= p_from or p_to - p_from > interval '93 days' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_full := platform_private.reads_orders(v_role);
  v_range := tstzrange(p_from, p_to, '[)');
  -- The blocks of the rentals still out and booked to end by the window's
  -- start, once, before the units (reservations_out_end_idx, then
  -- unit_blocks_reservation_idx): they ended at or before p_from, yet the
  -- calendar draws each from its start to now (overdue). Only those not in
  -- the window: the window's read below has the others.
  select coalesce(array_agg(x), '{}'::platform.unit_blocks[]) into v_overdue
  from platform.reservations r
  join platform.unit_blocks x
    on x.reservation_id = r.id and x.tenant_id = p_tenant_id
  where r.tenant_id = p_tenant_id and r.state = 'out' and r.ends_at <= p_from
    and not (x.period && v_range);
  -- The at-risk reasons, once: { reservation id: [{ reason, unit_id }] }.
  select coalesce(jsonb_object_agg(k.id, k.reasons), '{}'::jsonb) into v_risk
  from (
    select a.reservation_id::text as id,
      jsonb_agg(jsonb_build_object('reason', a.reason, 'unit_id', a.unit_id)) as reasons
    from platform_private.at_risk(p_tenant_id, v_now) a
    group by a.reservation_id
  ) k;
  return jsonb_build_object(
    'ok', true,
    'units', coalesce((
      select jsonb_agg(jsonb_build_object(
          'unit_id', u.id, 'product_id', u.product_id, 'product_name', p.name,
          'product_type', u.product_type, 'plate', u.plate, 'label', u.label,
          'status', u.status, 'location_id', u.location_id,
          'blocks', coalesce((
            select jsonb_agg(
              jsonb_build_object(
                'block_id', b.id, 'kind', b.kind, 'starts_at', lower(b.period),
                'ends_at', upper(b.period),
                'note', case when b.kind = 'downtime' then b.note end,
                'reservation_id', r.id, 'order_id', r.booking_id, 'number', o.number,
                'rental_id', r.rental_id, 'state', r.state,
                'overdue', r.state = 'out' and r.ends_at < v_now,
                'at_risk', coalesce((
                  select jsonb_agg(distinct e ->> 'reason')
                  from jsonb_array_elements(coalesce(v_risk -> (r.id::text), '[]'::jsonb)) e
                  where e ->> 'unit_id' is null or (e ->> 'unit_id')::uuid = u.id),
                  '[]'::jsonb))
              || case when v_full and r.id is not null
                then jsonb_build_object('customer_name', c.full_name) else '{}'::jsonb end
              order by lower(b.period), b.id)
            from (
              -- The unit's blocks over the window (the unit-and-period index) ...
              select x.* from platform.unit_blocks x
              where x.tenant_id = p_tenant_id and x.unit_id = u.id and x.period && v_range
              union all
              -- ... and its own of the overdue blocks read once above.
              select x.* from unnest(v_overdue) x
              where x.unit_id = u.id
            ) b
            left join platform.reservations r
              on r.id = b.reservation_id and r.tenant_id = p_tenant_id
            left join platform.orders o on o.id = r.booking_id and o.tenant_id = p_tenant_id
            left join platform.customers c on c.id = o.customer_id and c.tenant_id = p_tenant_id
            ),
            '[]'::jsonb))
        order by p.sort_position nulls last, p.name, u.plate, u.label, u.id)
      from platform.units u
      join platform.products p on p.id = u.product_id and p.tenant_id = p_tenant_id
      where u.tenant_id = p_tenant_id
        and (p_location_id is null or u.location_id = p_location_id)
        and u.status not in ('sold', 'retired')), '[]'::jsonb),
    'unassigned', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'reservation_id', r.id, 'order_id', r.booking_id, 'number', o.number,
          'rental_id', r.rental_id, 'product_id', r.product_id, 'product_name', p.name,
          'starts_at', r.starts_at, 'ends_at', r.ends_at, 'quantity', r.quantity,
          'shortage', r.shortage, 'state', r.state)
        || case when v_full then jsonb_build_object('customer_name', c.full_name)
          else '{}'::jsonb end
        order by r.starts_at, r.id)
      from platform.reservations r
      join platform.orders o on o.id = r.booking_id and o.tenant_id = p_tenant_id
      join platform.products p on p.id = r.product_id and p.tenant_id = p_tenant_id
      left join platform.customers c on c.id = o.customer_id and c.tenant_id = p_tenant_id
      where r.tenant_id = p_tenant_id and r.shortage > 0
        and r.state in ('held', 'reserved', 'out')
        and r.block_period && v_range
        and (p_location_id is null or r.location_id = p_location_id)), '[]'::jsonb));
end;
$function$;

revoke all on function platform.timeline(uuid, timestamptz, timestamptz, uuid) from public, anon;
grant execute on function platform.timeline(uuid, timestamptz, timestamptz, uuid)
  to authenticated, service_role;
