-- Check-out PR 3 (SPEC › Check-out and check-in, the Free tier): the
-- check-out records of a swap and of an early return, and "Correct reading".
--
-- Re-created, each behind an md5 guard on the body it had (signature,
-- definer, search path, the 6-second lock timeout and grants unchanged):
--   platform.return_early()      takes "check_in": one object, for the rental
--       the call names, as return_rental() takes it (20270101001800).
--   platform.swap_rental_unit()  takes "check_in" (the old vehicle, coming
--       back) and "check_out" (the new one, going out): one object each,
--       of the same shape. Either may be sent alone.
-- New:
--   platform.correct_check()     "Correct reading": an owner or a manager
--       replaces one live record. The old row is voided, a new one (via
--       "correction", corrects_id the old one) is written for the same
--       hand-over at the hand-over's own time, and its reading goes through
--       the odometer's one writer, dated so. The wrong reading stays in the
--       odometer log beside the right one.
--   platform_private.lower_reading()  the "lower than the last?" question,
--       by the writer's own two comparisons, for the three above.
--
-- The new keys are optional. Without them the two functions answer, refuse
-- and audit what they did before; the one difference is a record for each
-- vehicle taken back or handed over, with no reading and no reason ("No
-- reading"). NO PRICE, CREDIT, CHARGE OR COUPON FIGURE is touched: the
-- charge lines of both bodies are as they were, and the records are written
-- before them.
--
-- New refusals, returned with nothing written, after the functions' own:
--   return_early(): check_mismatch (not a vehicle), try_again (the shop's
--       distance unit changed, or the vehicle's row is held), lower_reading
--       with rental_id, unit_id and current.
--   swap_rental_unit(): try_again (as above, for either vehicle; the old
--       bike's row on its way into repair stays unit_busy), lower_reading
--       with the same three and "check": "check_in" or "check_out". There is
--       no check_mismatch: a rental that is not a vehicle, or not out, is
--       not_out first, as before.
--   correct_check(): not_allowed (anyone but an owner or a manager, the
--       server included), not_found, not_booked (an archived order: unarchive
--       it first), check_voided (undone or corrected already: sending it
--       again can never work), try_again, lower_reading. A wrong shape is
--       raised, invalid_request (22023), before any lock.
--
-- Undo, unchanged and not re-created here. revert_return() voids the
-- check-in of the reservations it opens again, an early return's too.
-- revert_pickup() after a swap voids the new vehicle's check-out alone: the
-- old vehicle did go out and come back, and its two records stay.
--
-- correct_check(): which records. Any that is live, whatever happened to
-- the rental since: returned, or swapped (the old vehicle's records too).
-- A correction with the same three odometer values as the record (only the
-- fuel changes) keeps the record's row of the log and writes no other.
--
-- Where each function takes its locks (root CLAUDE.md › Lock order; no new
-- class and no new order):
--   * return_early(): the product-and-location locks (lock_order_stock()),
--     the units' locks, the order's row `for no key update`, everything read
--     again; then the unit rows in one pass in id order, each once: the unit
--     that gets a reading `for no key update nowait` (held by someone:
--     try_again), every other `for key share`, as before. Then it writes:
--     rentals, reservations, blocks, write_checks(), the charges.
--   * swap_rental_unit(): the same, with both bikes' locks; the unit rows in
--     one pass in id order, each once: the old bike's `for no key update
--     nowait` on its way into repair (unit_busy) or for a reading
--     (try_again), the new bike's so for a reading, else `for key share`;
--     then both product rows, as before. Then it writes: the rental, the
--     reservations, the blocks, the old bike's status, write_checks() twice,
--     the charges.
--   * correct_check(): the unit's lock, the order's row `for no key update`,
--     the record read again, the unit's row (`for no key update nowait` for a
--     reading, else `for key share`); then the void, the writer, the new
--     record. It takes no product-and-location lock and settles no hold: it
--     moves no block and writes no charge.
--   * lower_reading() takes no lock: its caller holds the unit's row.
--
-- This migration takes no lock on a table's rows and writes none; a wait
-- (for the comment on platform.inspections) fails after 3 seconds, 55P03,
-- with nothing kept.
--
-- Written once for Supabase and Neon: no auth.*, no extension, no role
-- setting. `create or replace` keeps each function's grantees, which differ
-- between the two stacks (both are price writers: on the new stack
-- platform_server's, not authenticated's).

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 0. The bodies are the ones this migration was written against ----------------------------------
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform.return_early(uuid,uuid,uuid,jsonb)', '74cccb1a0c946d14cb8c3f097aa8304e'),
      ('platform.swap_rental_unit(uuid,uuid,uuid,jsonb)', '758bc5e0bc2f0b5547ddd72e28c228f0'),
      -- Called, not re-created.
      ('platform_private.check_request(jsonb,text)', 'fe55aa9d21382b05f0b67085914a19eb'),
      ('platform_private.write_checks(uuid,uuid,uuid[],jsonb,text,text,timestamp with time zone)',
        'eb15feb52226fac982b7eb32fd89260c'),
      ('platform_private.write_odometer(uuid,uuid,numeric,text,timestamp with time zone,uuid,uuid,boolean,text)',
        'c3593640775d4468e17a062776ac3494')
    ) as t(name, md5)
  loop
    if to_regprocedure(v.name) is null then
      raise exception '% is missing', v.name;
    end if;
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.md5 then
      raise exception '% is not the body this migration was written against (md5 %, expected %)',
        v.name, v_md5, v.md5;
    end if;
  end loop;
end
$guard$;

comment on table platform.inspections is
  'What a vehicle''s odometer and fuel gauge showed at a hand-over: one live row per reservation and kind (out, in). Written only by pick_up(), return_rental(), return_early(), swap_rental_unit() and correct_check(); voided by correct_check(), revert_pickup() and revert_return().';

-- 1. lower_reading(): is this reading asked about? -----------------------------------------------
-- The vehicle's current reading when p_check's is below it and not confirmed,
-- else null. A reading dated strictly before the latest live one is only
-- logged by the writer, and not asked about; no reading, nothing to ask.
create function platform_private.lower_reading(p_unit_id uuid, p_check jsonb, p_at timestamptz)
returns numeric
language sql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
  select u.current_odometer_km
  from platform.units u
  where u.id = p_unit_id
    and (p_check ->> 'odometer_km')::numeric < u.current_odometer_km
    and not coalesce((p_check ->> 'confirm_lower')::boolean, false)
    and not coalesce(p_at < (
      select o.at from platform.odometer_readings o
      where o.unit_id = p_unit_id and o.superseded_by is null
      order by o.at desc, o.seq desc
      limit 1), false);
$function$;

revoke all on function platform_private.lower_reading(uuid, jsonb, timestamptz)
  from public, anon, authenticated, service_role;

-- 2. return_early(): with "check_in" -------------------------------------------------------------
-- As 20261231000300 left it, but for the lines marked "check-out PR 3".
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

-- 3. swap_rental_unit(): with "check_in" and "check_out" -----------------------------------------
-- As 20270101000400 left it, but for the lines marked "check-out PR 3".
create or replace function platform.swap_rental_unit(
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
  v_caller text := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  v_key text;
  v_new_unit uuid;
  v_was_unit uuid;
  v_sent_at timestamptz;
  v_repair boolean;
  v_charge jsonb;
  v_line jsonb;
  v_option text;
  v_leftover text;
  v_rental record;
  v_old record;
  v_block record;
  v_unit record;
  v_period record;
  v_at timestamptz;
  v_now timestamptz;
  -- Issue 234 R-B: the time the app priced at (P).
  v_priced timestamptz;
  v_buffer interval;
  v_locked uuid[];
  v_status text;
  v_currency text;
  v_product uuid;
  v_new_res uuid;
  v_new_period tstzrange;
  v_end timestamptz;
  v_before uuid[];
  v_charge_id uuid;
  -- Issue 265: how many leading entries of "charges" are the pairs stored
  -- before the swap charge, and the two parts.
  v_pairs_first integer := 0;
  v_pairs jsonb;
  v_rest jsonb;
  v_closed uuid[];
  v_extras uuid[];
  v_periods integer := 0;
  v_total bigint;
  v_later uuid[];
  -- Issue 143: where the later months start, the rental and its extras, whether
  -- any later line of the rental is there, and the charges live before the
  -- writes.
  v_from timestamptz;
  v_own uuid[];
  v_has_later boolean := false;
  v_live uuid[];
  -- Issue 247: the rental's live later months (a period line of it from
  -- v_from on, still billed), and the rental's index on the order.
  v_months tstzrange[] := '{}';
  v_index integer;
  v_reason text;
  v_credit bigint;
  -- The credit line names the product the caller saw for the old bike, and
  -- a move_unit() has since taken the reservation to another (below).
  v_stale boolean := false;
  v_same boolean := false;
  -- "check_in" (the old bike) and "check_out" (the new one), check-out PR 3:
  -- null when the key is absent.
  v_in jsonb;
  v_out jsonb;
  v_row_unit uuid;
  v_busy text;
  v_current numeric;
  v_checks jsonb := '{}'::jsonb;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('unit_id', 'was_unit_id', 'at', 'repair', 'charge', 'charges', 'replace', 'same_price', 'priced_at',
        'pairs_first', 'check_in', 'check_out') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  -- The two readings, one object each, both of the one shape "check_in" has.
  if p_request ? 'check_in' then
    v_in := platform_private.check_request(p_request -> 'check_in', 'check_in') -> 0
      || jsonb_build_object('rental_id', p_rental_id);
  end if;
  if p_request ? 'check_out' then
    v_out := platform_private.check_request(p_request -> 'check_out', 'check_in') -> 0
      || jsonb_build_object('rental_id', p_rental_id);
  end if;
  -- Issue 265: "pairs_first", how many leading entries of "charges" are the
  -- same-priced months' pairs, stored before the swap charge. Absent or
  -- null: 0. Otherwise a JSON number that is a whole number from 0 to the
  -- length of "charges" (0 when "charges" is no array), read as text before
  -- it is cast; anything else is refused here, nothing written.
  if p_request ? 'pairs_first' and jsonb_typeof(p_request -> 'pairs_first') <> 'null' then
    if jsonb_typeof(p_request -> 'pairs_first') <> 'number'
      or (p_request ->> 'pairs_first') !~ '^[0-9]{1,6}$'
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_pairs_first := (p_request ->> 'pairs_first')::integer;
    if jsonb_typeof(p_request -> 'charges') is distinct from 'array' then
      if v_pairs_first > 0 then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    elsif v_pairs_first > jsonb_array_length(p_request -> 'charges') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  v_new_unit := platform_private.json_uuid(p_request, 'unit_id', 'invalid_request');
  v_was_unit := platform_private.json_uuid(p_request, 'was_unit_id', 'invalid_request');
  v_sent_at := platform_private.json_time(p_request, 'at', 'invalid_request');
  -- Issue 234 R-B: "priced_at", the time the app priced the change at
  -- (P), only beside the time recorded and equal to it: a change the app
  -- priced at P is recorded at P.
  if p_request ? 'priced_at' then
    v_priced := platform_private.json_time(p_request, 'priced_at', 'invalid_request');
    if v_priced is null or v_sent_at is null or v_priced <> v_sent_at then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  if p_request ? 'repair' and jsonb_typeof(p_request -> 'repair') not in ('boolean', 'null') then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_repair := coalesce((p_request ->> 'repair')::boolean, false);
  v_charge := p_request -> 'charge';
  -- A swap to a bike of the same price only changes the vehicle (Mark, 4
  -- Dec 2026, decision 3): "same_price": true, and no charge, no later
  -- periods, nothing replaced. Every charge stays exactly as it is. Whether
  -- the prices are the same is the caller's (the price-trust limit, §14).
  if p_request ? 'same_price' and p_request -> 'same_price' is distinct from 'true'::jsonb then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_same := p_request ? 'same_price';
  if v_new_unit is null or v_was_unit is null
    or (v_same and (p_request ? 'charge' or p_request ? 'charges' or p_request ? 'replace'))
    or (not v_same and jsonb_typeof(v_charge) is distinct from 'object')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_new_unit = v_was_unit then
    return jsonb_build_object('ok', false, 'reason', 'same_unit');
  end if;
  select t.currency into v_currency from platform.tenants t where t.id = p_tenant_id;
  if not v_same then
  -- The rental and its extras (issue 247): read before any lock, read again
  -- under the order's row. Their staff price changes in force, from every
  -- charge, are the rules the dry runs and the writes below all read
  -- (issue 247 item 2: a re-price beside a paid month has taken the change
  -- back on the paid charges and written it again on its difference).
  select coalesce(array_agg(n.id order by n.id), '{}') || p_rental_id into v_own
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.parent_rental_id = p_rental_id;
  perform platform_private.set_price_change_rules(
    p_tenant_id, p_order_id, v_own, null, '{}');
  perform platform_private.store_charges(
    p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), null, 200, false,
    array['swap']);
  v_option := v_charge -> 'snapshot' -> 'rental_change' ->> 'option';
  v_leftover := v_charge -> 'snapshot' -> 'rental_change' ->> 'leftover';
  v_total := platform_private.json_int(v_charge, 'total', 'invalid_charge');
  -- What a cheaper bike leaves over (review of PR 102): "no charge" keeps it,
  -- so the charge is 0; a credit below 0 is kept as credit or refunded.
  if v_option is null
    or (v_option = 'manual' and length(btrim(coalesce(
      v_charge -> 'snapshot' -> 'rental_change' ->> 'manual_reason', ''))) not between 1 and 500)
    or (v_leftover = 'no_charge' and v_total <> 0)
    or (v_total < 0 and v_leftover is distinct from 'credit' and v_leftover is distinct from 'refund')
    or (v_leftover is not null and v_leftover not in ('credit', 'refund', 'no_charge'))
  then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  -- The later periods re-issued for the new bike (Mark, 1 Dec 2026): the
  -- list they replace in the shape replace_charges() takes; each new period
  -- charge due at its period's start. The charges themselves are checked by
  -- store_charges() with every lock held (below, beside the clock).
  perform platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', false);
  -- The later months' charges read as charges before anything reads into
  -- them (Fable review of PR 275): absent, null or an array of objects, and
  -- each period charge's lines an array of objects. Anything else is
  -- refused invalid_charge, nothing written; store_charges() checks the
  -- rest with every lock held. Each step is guarded by CASE, so nothing is
  -- extracted from a value of the wrong type, whatever order the planner
  -- takes; a line's period_start is read by json_time() below, which
  -- refuses one that is not a time invalid_charge.
  if (p_request ? 'charges'
      and jsonb_typeof(p_request -> 'charges') not in ('array', 'null'))
    or exists (
      select 1
      from jsonb_array_elements(case when jsonb_typeof(p_request -> 'charges') = 'array'
        then p_request -> 'charges' else '[]'::jsonb end) c
      where case
        when jsonb_typeof(c.value) <> 'object' then true
        when c.value ->> 'kind' is distinct from 'period' then false
        when jsonb_typeof(c.value -> 'lines') is distinct from 'array' then true
        else exists (
          select 1
          from jsonb_array_elements(case when jsonb_typeof(c.value -> 'lines') = 'array'
            then c.value -> 'lines' else '[]'::jsonb end) e
          where jsonb_typeof(e.value) <> 'object')
      end)
  then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_array_elements(coalesce(p_request -> 'charges', '[]'::jsonb)) c
    where c.value ->> 'kind' = 'period' and (
      platform_private.json_time(c.value, 'due_at', 'invalid_charge') is null
      or platform_private.json_time(c.value, 'due_at', 'invalid_charge') is distinct from (
        select min(platform_private.json_time(e.value, 'period_start', 'invalid_charge'))
        from jsonb_array_elements(c.value -> 'lines') e))
  ) then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  if not platform_private.rental_change_allowed(p_tenant_id, 'swap', v_option)
    or (v_leftover is not null
      and not platform_private.rental_change_allowed(p_tenant_id, 'leftover', v_leftover))
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  -- A manual price is a price change (Mark, 3 Dec 2026, from the Fable
  -- review of PR 106; deposit follow-ups item 8): staff need
  -- staff_can_change_price, as staff_may() reads it (owners and managers
  -- always, as for every staff permission). The server has no role and may,
  -- as order_view()'s `may.change_price` says. Refused before any lock,
  -- nothing written. The shop's own options (remainder, prorated, no
  -- charge) are priced by @mango/core, not changed by hand: unaffected.
  if v_option = 'manual'
    and platform_private.app_role() is distinct from 'service_role'
    and not platform_private.staff_may(p_tenant_id, 'change_price')
  then
    return jsonb_build_object('ok', false, 'reason', 'price_change_not_allowed');
  end if;
  end if;

  -- 1. Unlocked: the rental, its one live reservation (out) and its block;
  -- the new bike.
  select n.id, n.status, n.product_type, n.ends_at, n.picked_up_at into v_rental
  from platform.rentals n
  where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  select r.id, r.state, r.product_id, r.location_id, r.ends_at, r.block_period, r.channel, r.mode
  into v_old
  from platform.reservations r
  where r.rental_id = p_rental_id and r.state in ('held', 'reserved', 'out')
  order by r.id
  limit 1;
  if v_rental.status <> 'booked' or v_rental.product_type <> 'vehicle' or v_old.id is null
    or v_old.state <> 'out'
    or (select count(*) from platform.reservations r
        where r.rental_id = p_rental_id and r.state in ('held', 'reserved', 'out')) <> 1
  then
    return jsonb_build_object('ok', false, 'reason', 'not_out');
  end if;
  select b.id, b.unit_id, b.period into v_block
  from platform.unit_blocks b where b.reservation_id = v_old.id;
  if v_block.unit_id is distinct from v_was_unit then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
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
  -- Overdue: return it first (§6.2). A swap time at or past the end is
  -- the same.
  if v_rental.ends_at <= v_now or v_at >= v_rental.ends_at then
    return jsonb_build_object('ok', false, 'reason', 'rental_overdue');
  end if;
  if v_at <= lower(v_block.period) or (v_rental.picked_up_at is not null and v_at <= v_rental.picked_up_at) then
    return jsonb_build_object('ok', false, 'reason', 'before_pickup');
  end if;
  select u.id, u.product_id, u.location_id into v_unit
  from platform.units u
  join platform.products p on p.id = u.product_id and p.type = 'vehicle'
  where u.id = v_new_unit and u.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'unit_not_found');
  end if;
  if v_unit.location_id <> v_old.location_id then
    return jsonb_build_object('ok', false, 'reason', 'wrong_location');
  end if;
  v_buffer := upper(v_old.block_period) - v_old.ends_at;
  v_new_period := tstzrange(v_at, v_old.ends_at + v_buffer, '[)');

  -- The billed period the swap falls in: the rental's period line whose
  -- period holds the swap time, on a charge that is not void, and not taken
  -- back by a later call's credit (issue 138: line_taken_back(), the rule
  -- the app's billedLines() applies; a re-price beside a paid charge leaves
  -- the paid charge's line open beside the line written in its place). The
  -- swap's new period line runs to its end; its credit line names the old
  -- bike.
  select l.id, l.period_end, l.product_id into v_period
  from platform.order_lines l
  join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
  where l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null
    and l.period_start <= v_at and l.period_end > v_at
    and not platform_private.line_taken_back(l.id)
  order by l.period_start desc, l.id
  limit 1;
  if not v_same then
  for v_line in select e.value from jsonb_array_elements(v_charge -> 'lines') e loop
    if coalesce(platform_private.json_whole(v_line, 'rental', 'invalid_charge'), -1) <> 0
      or v_line ->> 'kind' not in ('period', 'credit')
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    if v_line ->> 'kind' = 'period' then
      v_periods := v_periods + 1;
      if platform_private.json_time(v_line, 'period_start', 'invalid_charge') is distinct from v_at
        or platform_private.json_time(v_line, 'period_end', 'invalid_charge')
          is distinct from coalesce(v_period.period_end, v_rental.ends_at)
      then
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
      if platform_private.json_uuid(v_line, 'product_id', 'invalid_charge') is distinct from v_unit.product_id
      then
        -- The new bike's period is priced for the product the caller read
        -- its unit on. A move_unit() of that unit that committed before
        -- this call read it has put it on another product (the other side
        -- of stage 6's race; deposit follow-ups item 5). Stale when the
        -- unit was on the named product at some moment since the charge
        -- was priced: an update of the unit audited since then (units_audit
        -- audits every unit update) whose before-image names that product.
        -- The unit is on another product now, so that update, or one after
        -- it, moved it off the named product inside the window, however
        -- many moves followed (M3: A to B to C, priced as A). (No "product
        -- changed" filter is needed: an update that left the product as it
        -- was is followed, inside the window, by the move off it.) A
        -- product the unit left before the window is the caller's mistake
        -- (M4), as is one it never held. The window starts two minutes
        -- before priced_at: a move that committed between the caller's read
        -- and its pricing is audited at its own transaction's start (now()),
        -- which may come a moment before priced_at; the app's clock and the
        -- database's agree well inside that. priced_at is the caller's: one
        -- sent far back only turns an invalid_charge into a try_again, with
        -- nothing written either way.
        if exists (
          select 1
          from platform.audit_events a
          where a.tenant_id = p_tenant_id and a.entity = 'units'
            and a.entity_id = v_new_unit::text and a.action = 'update'
            and a.at >= platform_private.json_time(v_charge, 'priced_at', 'invalid_charge')
              - interval '2 minutes'
            and (a.before ->> 'product_id')::uuid
              = platform_private.json_uuid(v_line, 'product_id', 'invalid_charge'))
        then
          v_stale := true;
        else
          raise exception 'invalid_charge' using errcode = '22023';
        end if;
      end if;
    elsif platform_private.json_uuid(v_line, 'product_id', 'invalid_charge') is distinct from v_old.product_id
    then
      -- The credit takes back part of the period it falls in, priced for
      -- the old bike as the caller read it: its live reservation's product.
      -- A move_unit() of the old bike that committed before this call read
      -- anything has taken the reservation to another product (stage 6's
      -- race, about 1 run in 3; deposit follow-ups item 5). The caller then
      -- names the product the credited period line was priced for, which
      -- the reservation no longer names: a stale view, answered try_again
      -- (nothing is locked or written yet), and priced again from what the
      -- order is now. Any other product is the caller's mistake.
      if platform_private.json_uuid(v_line, 'product_id', 'invalid_charge') = v_period.product_id
        and v_period.product_id is distinct from v_old.product_id
      then
        v_stale := true;
      else
        raise exception 'invalid_charge' using errcode = '22023';
      end if;
    end if;
  end loop;
  if v_periods <> 1 then
    raise exception 'invalid_charge' using errcode = '22023';
  end if;
  -- Every line checked first, so a charge wrong in some other way is still
  -- refused as one.
  if v_stale then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  end if;

  -- 2. Locks: the order's products and places with the new bike's, then
  -- both bikes.
  v_locked := platform_private.lock_order_stock(
    p_tenant_id, p_order_id, '{}', array[v_unit.product_id], array[v_unit.location_id]);
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform platform_private.lock_units(array[v_was_unit, v_new_unit]);

  -- 3. The order's row; settle a run-out hold (a booked order has none).
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  if v_status <> 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  -- The change in force, read again under the order's row (review of PR
  -- 110, L1): a call that landed after the rules were read may have
  -- dropped or replaced it. Nothing is written yet.
  if not v_same and (
    platform_private.price_change_rules_moved(
      p_tenant_id, p_order_id, v_own, null, '{}')
    or v_own is distinct from (
      select coalesce(array_agg(n.id order by n.id), '{}') || p_rental_id
      from platform.rentals n
      where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.parent_rental_id = p_rental_id))
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;

  -- 4. Read again: everything chosen before the locks.
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) or (
    select count(*) from platform.reservations r
    where r.rental_id = p_rental_id and r.state in ('held', 'reserved', 'out')
  ) <> 1 or not exists (
    select 1 from platform.reservations r
    where r.id = v_old.id and r.state = 'out' and r.product_id = v_old.product_id
      and r.location_id = v_old.location_id and r.ends_at = v_old.ends_at
  ) or not exists (
    select 1 from platform.unit_blocks b
    where b.id = v_block.id and b.reservation_id = v_old.id and b.unit_id = v_block.unit_id
      and b.period = v_block.period
  ) or (select count(*) from platform.unit_blocks b where b.reservation_id = v_old.id) <> 1
    or (select n.ends_at from platform.rentals n where n.id = p_rental_id) <> v_rental.ends_at
    or (select n.status from platform.rentals n where n.id = p_rental_id) <> 'booked'
    -- Under the unit locks: both bikes are still the products and places
    -- read (a move_unit() needs the unit's lock).
    or not exists (
      select 1 from platform.units u
      where u.id = v_was_unit and u.product_id = v_old.product_id
        and u.location_id = v_old.location_id)
    or not exists (
      select 1 from platform.units u
      where u.id = v_new_unit and u.product_id = v_unit.product_id
        and u.location_id = v_unit.location_id)
    or (
      select l.id from platform.order_lines l
      join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
      where l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null
        and l.period_start <= v_at and l.period_end > v_at
        and not platform_private.line_taken_back(l.id)
      order by l.period_start desc, l.id
      limit 1
    ) is distinct from v_period.id
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  -- Overdue by now: the end has passed while the call waited.
  if v_rental.ends_at <= clock_timestamp() then
    return jsonb_build_object('ok', false, 'reason', 'rental_overdue');
  end if;
  if not v_same then
  -- A long rental's later months, not yet started, are re-issued for the
  -- new bike (Mark, 1 Dec 2026), by line, not by charge (issue 143; Mark,
  -- 15 Dec 2026, approach C). "replace" keeps its meaning for every edit:
  -- a charge there with no money is voided, one with money stays with a
  -- difference beside it. The call names, each as the caller saw it, every
  -- charge that is not void and holds a line of this rental (any kind,
  -- closed or not, taken back or not) starting at or after the end of the
  -- period the swap falls in: one with money; one with no money only when
  -- every line it has is a later line of the rental or its extras (it bills
  -- nothing else, so voiding it drops nothing else). A charge with no money
  -- that also bills the current month, another vehicle or another rental's
  -- extras (a re-price's merged difference) stays out of it and keeps its
  -- lines; the new charges ("charges") take back each later month's lines
  -- of the rental on every charge that stays and bill the new bike's
  -- (laterMonthsOf() in @mango/booking). Checked under the order's row:
  -- charges_changed when the order's charges are not what the caller priced
  -- from; and, once written, that each later month bills the new lines and
  -- nothing else (below).
  v_from := coalesce(v_period.period_end, v_rental.ends_at);
  -- The live later months (issue 247): the rental's period lines from v_from
  -- on that are still billed (open, on a charge that is not void, not taken
  -- back), the months the app reads from billedLines(). A later line of the
  -- rental or its extras in none of them is dead (dates shortened or moved
  -- earlier before pickup): left as it is, and it must come to 0 (below).
  select coalesce(array_agg(tstzrange(l.period_start, l.period_end, '[)') order by l.period_start, l.id), '{}')
  into v_months
  from platform.order_lines l
  join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
  where c.tenant_id = p_tenant_id and c.order_id = p_order_id
    and l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null
    and l.period_start >= v_from
    and not platform_private.line_taken_back(l.id);
  v_has_later := cardinality(v_months) > 0;
  -- The set, by the lines of the rental and its extras in a live month:
  -- a charge with money; or with no money when every line it has is one.
  select coalesce(array_agg(distinct c.id order by c.id), '{}') into v_later
  from platform.order_charges c
  join platform.order_lines l on l.charge_id = c.id
  where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void'
    and l.rental_id = any (v_own) and l.period_start <@ any (v_months)
    and (
      coalesce((
        select sum(a.amount) from platform.payment_allocations a where a.charge_id = c.id
      ), 0) <> 0
      or not exists (
        select 1 from platform.order_lines x
        where x.charge_id = c.id
          and not coalesce(x.rental_id = any (v_own) and x.period_start <@ any (v_months), false)
      )
    );
  if v_later is distinct from (
    select coalesce(array_agg(distinct (e.value ->> 'charge_id')::uuid order by (e.value ->> 'charge_id')::uuid), '{}')
    from jsonb_array_elements(coalesce(p_request -> 'replace', '[]'::jsonb)) e
  ) then
    return jsonb_build_object('ok', false, 'reason', 'charges_changed');
  end if;
  -- New charges come exactly when there are later lines to re-issue.
  if v_has_later
    and jsonb_array_length(coalesce(p_request -> 'charges', '[]'::jsonb)) = 0
  then
    return jsonb_build_object('ok', false, 'reason', 'later_periods_needed');
  end if;
  -- Nothing to re-issue, nothing to charge: "charges" come only with the
  -- later periods they replace (re-check of PR 102).
  if not v_has_later
    and jsonb_array_length(coalesce(p_request -> 'charges', '[]'::jsonb)) > 0
  then
    return jsonb_build_object('ok', false, 'reason', 'no_later_periods');
  end if;
  -- Every live month is billed for the new bike: a period line of the
  -- rental starting at its start (issue 247 item 3). Since issue 265 a month
  -- that prices the same sends one too, the new bike's period charge beside
  -- a difference taking back the old lines; a request that sends none for a
  -- month is answered later_periods_needed, nothing written. A line that
  -- does not read as a time or a whole number is refused invalid_charge
  -- here.
  v_index := array_position(platform_private.order_rental_ids(p_tenant_id, p_order_id), p_rental_id) - 1;
  if exists (
    select 1 from unnest(v_months) m(r)
    where not exists (
      select 1
      from jsonb_array_elements(coalesce(p_request -> 'charges', '[]'::jsonb)) c,
        jsonb_array_elements(c.value -> 'lines') e
      where e.value ->> 'kind' = 'period'
        and platform_private.json_whole(e.value, 'rental', 'invalid_charge') = v_index
        and platform_private.json_time(e.value, 'period_start', 'invalid_charge') = lower(m.r))
  ) then
    return jsonb_build_object('ok', false, 'reason', 'later_periods_needed');
  end if;
  v_reason := platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  end if;

  -- The unit rows, one pass in id order, each once: the old bike's for no
  -- key update without waiting when it goes into repair (§4.3; unit_busy),
  -- and so either bike's when it gets a reading (check-out PR 3;
  -- try_again); else key share.
  begin
    for v_row_unit in select u from unnest(array[v_was_unit, v_new_unit]) u order by u loop
      v_busy := 'unit_busy';
      if v_repair and v_row_unit = v_was_unit then
        perform 1 from platform.units u where u.id = v_row_unit for no key update nowait;
      elsif (case when v_row_unit = v_was_unit then v_in else v_out end) ? 'odometer_km' then
        v_busy := 'try_again';
        perform 1 from platform.units u where u.id = v_row_unit for no key update nowait;
      else
        perform 1 from platform.units u where u.id = v_row_unit for key share;
      end if;
    end loop;
  exception
    when lock_not_available then
      return jsonb_build_object('ok', false, 'reason', v_busy);
  end;
  -- The product rows, in id order, all at once at the strength each needs:
  -- the old one `for no key update` when its bike goes into repair (the
  -- counts trigger takes it so), else `for share`, as a booking does.
  for v_product in
    select distinct x.id from unnest(array[v_old.product_id, v_unit.product_id]) x(id) order by x.id
  loop
    if v_repair and v_product = v_old.product_id then
      perform 1 from platform.products p where p.id = v_product for no key update;
    else
      perform 1 from platform.products p where p.id = v_product for share;
    end if;
  end loop;

  -- Under those rows: the new bike in the fleet and active, free for its
  -- time (a hold that has run out aside), and not on the order at a time
  -- that overlaps or touches its new one.
  if not exists (select 1 from platform.units u where u.id = v_new_unit and u.status = 'active') then
    return jsonb_build_object('ok', false, 'reason', 'unit_not_active');
  end if;
  if platform_private.unit_on_order(
    p_order_id, v_new_unit, tstzrange(v_at, v_old.ends_at, '[]'), array[v_old.id])
  then
    return jsonb_build_object('ok', false, 'reason', 'unit_twice');
  end if;
  if not platform_private.unit_free_except(v_new_unit, v_new_period, '{}') then
    return jsonb_build_object('ok', false, 'reason', 'unit_taken');
  end if;

  -- The readings (check-out PR 3), after every refusal of the swap's own:
  -- the shop's distance unit changed under an open page; then a reading
  -- below its vehicle's, asked by the writer's own rule, the old bike's
  -- first. "check" says which of the two.
  if exists (
    select 1 from platform.tenants t
    where t.id = p_tenant_id
      and (v_in ->> 'odometer_unit' <> t.distance_unit
        or v_out ->> 'odometer_unit' <> t.distance_unit))
  then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  v_current := platform_private.lower_reading(v_was_unit, v_in, v_at);
  if v_current is not null then
    return jsonb_build_object(
      'ok', false, 'reason', 'lower_reading', 'check', 'check_in', 'rental_id', p_rental_id,
      'unit_id', v_was_unit, 'current', v_current);
  end if;
  v_current := platform_private.lower_reading(v_new_unit, v_out, v_at);
  if v_current is not null then
    return jsonb_build_object(
      'ok', false, 'reason', 'lower_reading', 'check', 'check_out', 'rental_id', p_rental_id,
      'unit_id', v_new_unit, 'current', v_current);
  end if;

  -- 5. Write: the rental, the reservations, the blocks, the old bike, then
  -- the charge and the closed period.
  begin
    perform 1 from platform.rentals n where n.id = p_rental_id for no key update;
    select coalesce(array_agg(r.id order by r.id), '{}') into v_extras
    from platform.reservations r
    where r.parent_id = v_old.id and r.state in ('held', 'reserved', 'out');
    perform 1 from platform.reservations r
    where r.id = v_old.id or r.id = any (v_extras)
    order by r.id
    for update;
    -- Issue 253 (f): the clock read again with every lock held, nothing
    -- written yet. A call that waited for its locks may have passed the 30
    -- minutes since P, or the rental's end, meanwhile (the checks before the
    -- locks keep the refusals' order; these are the ones that hold).
    v_now := clock_timestamp();
    if v_priced is not null and v_now - v_priced > interval '30 minutes' then
      return jsonb_build_object('ok', false, 'reason', 'stale_price');
    end if;
    if v_rental.ends_at <= v_now then
      return jsonb_build_object('ok', false, 'reason', 'rental_overdue');
    end if;
    -- The later months' charges checked, nothing written, with every lock
    -- held (issue 247; the writers of order_charges take the order's row
    -- first). Under the rules set before the locks and read again under the
    -- order's row, which the writes read too: the swap charge re-prices the
    -- rental's current period, and its change (on its charges that are not
    -- void) is carried onto the new bike's period line, the same percentage
    -- off (Mark, 4 Dec 2026, decision 4); an extra's own change onto its
    -- lines. invalid_charge is raised; a refusal it raises as P0001 (say
    -- price_change_not_allowed) is answered by the handler below. Either
    -- way nothing is written.
    if not v_same then
      perform platform_private.store_charges(
        p_tenant_id, p_order_id, v_currency, p_request -> 'charges',
        platform_private.order_rental_ids(p_tenant_id, p_order_id), 200, false,
        array['period', 'difference']);
    end if;
    perform platform_private.expire_holds(
      p_tenant_id, array[v_unit.product_id], array[v_unit.location_id], now());

    v_end := platform_private.block_end_at(v_block.id, v_at, v_buffer);
    if upper_inf(v_block.period) or v_end <> upper(v_block.period) then
      update platform.unit_blocks b set period = tstzrange(lower(b.period), v_end, '[)')
      where b.id = v_block.id;
    end if;
    update platform.reservations r set state = 'returned', swapped_at = v_at
    where r.id = v_old.id;

    insert into platform.reservations (
      tenant_id, booking_id, rental_id, product_id, product_type, location_id, starts_at, ends_at,
      block_period, quantity, shortage, channel, mode, state, created_by
    )
    values (
      p_tenant_id, p_order_id, p_rental_id, v_unit.product_id, 'vehicle', v_old.location_id, v_at,
      v_old.ends_at, v_new_period, 1, 0, v_old.channel, v_old.mode, 'out',
      platform_private.app_uid()
    )
    returning id into v_new_res;
    update platform.reservations r set parent_id = v_new_res where r.id = any (v_extras);
    insert into platform.unit_blocks (tenant_id, unit_id, kind, period, reservation_id)
    values (p_tenant_id, v_new_unit, 'allocation', v_new_period, v_new_res);

    if v_repair then
      update platform.units u set status = 'maintenance'
      where u.id = v_was_unit and u.status = 'active';
    end if;

    -- What each vehicle showed (check-out PR 3): the old one coming back,
    -- the new one going out.
    v_in := platform_private.write_checks(
      p_tenant_id, p_order_id, array[v_old.id],
      case when v_in is not null then jsonb_build_array(v_in) end, 'in', 'swap', v_at);
    v_out := platform_private.write_checks(
      p_tenant_id, p_order_id, array[v_new_res],
      case when v_out is not null then jsonb_build_array(v_out) end, 'out', 'swap', v_at);
    if p_request ? 'check_in' then
      v_checks := v_checks || jsonb_build_object('check_in', v_in);
    end if;
    if p_request ? 'check_out' then
      v_checks := v_checks || jsonb_build_object('check_out', v_out);
    end if;

    if not v_same then
    -- The later periods with no money go first (re-check of PR 102): a
    -- charge's credit is applied as soon as it is stored, oldest due first,
    -- and must never land on a charge about to be replaced. Checked
    -- again as it writes; any refusal is raised, so the whole swap is undone.
    -- The charges live before any write (issue 143): what each later month
    -- billed, against which the new lines are checked below.
    select coalesce(array_agg(c.id), '{}') into v_live
    from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void';
    v_reason := platform_private.replace_charges(
      p_tenant_id, p_order_id, p_request -> 'replace', true, true);
    if v_reason is not null then
      raise exception '%', v_reason using errcode = 'P0001';
    end if;
    -- The later months, in two parts (issue 265): the same-priced months'
    -- pairs ("pairs_first" of them, first in "charges") before the swap
    -- charge, every other charge after it. A pair's take-back is a credit,
    -- applied as it is stored to the oldest open charge: stored after the
    -- swap charge, it paid the swap charge (due at once) and left the
    -- month's period charge owed at the month's start; stored first, it
    -- pays its own month. Every other charge is stored after the swap
    -- charge, as before, so a cheaper month's credit pays the swap charge.
    -- With no pairs, "charges" is stored whole after the swap charge, as
    -- before.
    if v_pairs_first > 0 then
      select coalesce(jsonb_agg(c.value order by c.i), '[]'::jsonb) into v_pairs
      from jsonb_array_elements(p_request -> 'charges') with ordinality c(value, i)
      where c.i <= v_pairs_first;
      select coalesce(jsonb_agg(c.value order by c.i), '[]'::jsonb) into v_rest
      from jsonb_array_elements(p_request -> 'charges') with ordinality c(value, i)
      where c.i > v_pairs_first;
      perform platform_private.store_charges(
        p_tenant_id, p_order_id, v_currency, v_pairs,
        platform_private.order_rental_ids(p_tenant_id, p_order_id),
        cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
        array['period', 'difference']);
    else
      v_rest := p_request -> 'charges';
    end if;
    -- The swap charge: the one charge new since v_before, looked up before
    -- the rest are stored.
    select coalesce(array_agg(c.id), '{}') into v_before
    from platform.order_charges c where c.tenant_id = p_tenant_id and c.order_id = p_order_id;
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, jsonb_build_array(v_charge), array[p_rental_id], 1, true,
      array['swap']);
    select c.id into v_charge_id
    from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.id <> all (v_before);
    update platform.order_lines l set closed_at = v_at
    where l.id = v_period.id
    returning array[l.id] into v_closed;
    -- The rest of the later months: the new bike's charges (and the
    -- differences beside what stays) stored after the swap charge, as
    -- before; the old bike's later lines on the charges that stay are closed
    -- at the swap (issue 143: a later line only, on any charge live before
    -- the call, so a line of an earlier month is left as it was).
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, v_rest,
      platform_private.order_rental_ids(p_tenant_id, p_order_id),
      cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
      array['period', 'difference']);
    update platform.order_lines l set closed_at = v_at
    from platform.order_charges c
    where c.id = l.charge_id and c.status <> 'void' and c.id = any (v_live)
      and l.rental_id = p_rental_id and l.kind = 'period' and l.closed_at is null
      and l.period_start <@ any (v_months);
    -- Nothing billed twice, nothing dropped (issue 143; issue 247): every
    -- live later month has a new period line of the rental from this call;
    -- and for the rental and each of its extras, at each period start from
    -- v_from on, the lines on charges that are not void, less the lines this
    -- call bills (its new charges' period and extra lines), come to 0: each
    -- old line taken back exactly, and a dead month left at 0. Otherwise the
    -- caller priced from other charges (an app that leaves an extra's line
    -- out, say), and the whole swap is undone.
    if exists (
      select 1 from unnest(v_months) m(r)
      where not exists (
        select 1
        from platform.order_lines n
        join platform.order_charges d on d.id = n.charge_id and d.status <> 'void'
        where d.tenant_id = p_tenant_id and d.order_id = p_order_id and d.id <> all (v_live)
          and n.rental_id = p_rental_id and n.kind = 'period'
          and n.period_start = lower(m.r))
    ) or exists (
      select 1
      from platform.order_lines l
      join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id
        and l.rental_id = any (v_own) and l.period_start >= v_from
        and not (c.id <> all (v_live) and l.kind in ('period', 'extra'))
      group by l.rental_id, l.period_start
      having sum(l.amount) <> 0
    ) then
      raise exception 'charges_changed' using errcode = 'P0001';
    end if;

    end if;

    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'swap', null,
      jsonb_build_object(
        'rental_id', p_rental_id, 'at', v_at, 'from_unit_id', v_was_unit, 'to_unit_id', v_new_unit,
        'from_reservation_id', v_old.id, 'to_reservation_id', v_new_res, 'repair', v_repair,
        'option', v_option, 'leftover', v_leftover, 'charge_id', v_charge_id,
        'total', (v_charge ->> 'total'), 'closed_line_ids', to_jsonb(coalesce(v_closed, '{}')),
        'same_price', v_same) || v_checks);
  exception
    when exclusion_violation then
      return jsonb_build_object('ok', false, 'reason', 'unit_taken');
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id,
    'state', platform_private.order_state(p_tenant_id, p_order_id),
    'rental_id', p_rental_id, 'reservation_id', v_new_res, 'unit_id', v_new_unit,
    'charge_id', v_charge_id, 'at', v_at,
    'clipped', v_end < v_at + v_buffer,
    'later_charge_ids', to_jsonb(v_later),
    -- As return_early() answers it: what is left to refund when the shop's
    -- choice was refund (review of PR 102).
    'refund_due', case when v_leftover = 'refund'
      then least(
        ((platform_private.order_money_core(p_tenant_id, p_order_id)) ->> 'credit')::bigint,
        greatest(-v_total, 0))
      else 0 end);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- 4. correct_check(): "Correct reading" ----------------------------------------------------------
-- p_request is one entry of the shape "check_in" has. Answers the new
-- record's id and the one it replaces.
create function platform.correct_check(
  p_tenant_id uuid,
  p_order_id uuid,
  p_inspection_id uuid,
  p_request jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text;
  v_check jsonb;
  v_was platform.inspections%rowtype;
  v_status text;
  v_same boolean;
  v_current numeric;
  v_written jsonb;
  v_reading uuid;
  v_id uuid;
begin
  -- An owner or a manager, never the server. An unknown role is nobody.
  if platform_private.app_role() is not distinct from 'service_role'
    or platform_private.has_role(
      p_tenant_id, '{owner,manager}'::platform.platform_role[]) is not true
  then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  v_caller := platform_private.status_caller(p_tenant_id, p_order_id, 'work');
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_inspection_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_check := platform_private.check_request(p_request, 'check_in') -> 0;

  -- 1. Unlocked: the record. All of it but the void is fixed for ever.
  select * into v_was from platform.inspections i
  where i.id = p_inspection_id and i.tenant_id = p_tenant_id and i.order_id = p_order_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 2. Its vehicle's lock, then the order's row.
  perform platform_private.lock_units(array[v_was.unit_id]);
  select o.status into v_status from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id
  for no key update;
  if v_status is distinct from 'booked' then
    return jsonb_build_object('ok', false, 'reason', 'not_booked');
  end if;
  -- Read again: undone, or corrected by somebody else, meanwhile.
  if not exists (
    select 1 from platform.inspections i where i.id = v_was.id and i.voided_at is null
  ) then
    return jsonb_build_object('ok', false, 'reason', 'check_voided');
  end if;

  -- The record's own reading again: only the fuel is corrected, and the
  -- log's row stays the record's.
  v_same := coalesce((v_check ->> 'odometer_km')::numeric = v_was.odometer_km
    and (v_check ->> 'odometer_typed')::numeric = v_was.odometer_typed
    and v_check ->> 'odometer_unit' = v_was.odometer_unit, false);
  if v_check ? 'odometer_km' and not v_same then
    -- The shop's distance unit changed under an open page.
    if v_check ->> 'odometer_unit' <> (
      select t.distance_unit from platform.tenants t where t.id = p_tenant_id)
    then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
    end if;
    begin
      perform 1 from platform.units u where u.id = v_was.unit_id for no key update nowait;
    exception
      when lock_not_available then
        return jsonb_build_object('ok', false, 'reason', 'try_again');
    end;
    v_current := platform_private.lower_reading(v_was.unit_id, v_check, v_was.at);
    if v_current is not null then
      return jsonb_build_object(
        'ok', false, 'reason', 'lower_reading', 'rental_id', v_was.rental_id,
        'unit_id', v_was.unit_id, 'current', v_current);
    end if;
  else
    perform 1 from platform.units u where u.id = v_was.unit_id for key share;
  end if;

  -- 3. Write: the old record voided (one live row per hand-over), the
  -- reading, then the new record, which names it.
  begin
    update platform.inspections i
    set voided_at = clock_timestamp(), voided_by = platform_private.app_uid()
    where i.id = v_was.id;
    if v_same then
      v_reading := v_was.reading_id;
    elsif v_check ? 'odometer_km' then
      v_written := platform_private.write_odometer(
        p_tenant_id, v_was.unit_id, (v_check ->> 'odometer_km')::numeric,
        case v_was.kind when 'out' then 'check_out' when 'in' then 'check_in' end,
        v_was.at, null, v_was.rental_id,
        coalesce((v_check ->> 'confirm_lower')::boolean, false), null);
      if not (v_written ->> 'ok')::boolean then
        raise exception '%', v_written ->> 'reason' using errcode = 'P0001';
      end if;
      v_reading := (v_written ->> 'reading_id')::uuid;
    end if;
    insert into platform.inspections (
      tenant_id, order_id, rental_id, reservation_id, unit_id, kind, via, odometer_km,
      odometer_typed, odometer_unit, fuel_eighths, no_reading_reason, reading_id, corrects_id, at,
      recorded_by)
    values (
      p_tenant_id, p_order_id, v_was.rental_id, v_was.reservation_id, v_was.unit_id, v_was.kind,
      'correction', (v_check ->> 'odometer_km')::numeric, (v_check ->> 'odometer_typed')::numeric,
      v_check ->> 'odometer_unit', (v_check ->> 'fuel')::smallint,
      v_check ->> 'no_reading_reason', v_reading, v_was.id, v_was.at,
      platform_private.app_uid())
    returning id into v_id;
    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'correct_check',
      jsonb_build_object(
        'inspection_id', v_was.id, 'odometer_km', v_was.odometer_km,
        'odometer_typed', v_was.odometer_typed, 'odometer_unit', v_was.odometer_unit,
        'fuel', v_was.fuel_eighths, 'no_reading_reason', v_was.no_reading_reason,
        'reading_id', v_was.reading_id),
      jsonb_build_object(
        'inspection_id', v_id, 'rental_id', v_was.rental_id, 'unit_id', v_was.unit_id,
        'kind', v_was.kind, 'odometer_km', v_check -> 'odometer_km',
        'odometer_typed', v_check -> 'odometer_typed', 'odometer_unit', v_check -> 'odometer_unit',
        'fuel', v_check -> 'fuel', 'no_reading_reason', v_check -> 'no_reading_reason',
        'reading_id', v_reading));
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return jsonb_build_object(
    'ok', true, 'order_id', p_order_id, 'inspection_id', v_id, 'corrects_id', v_was.id);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.correct_check(uuid, uuid, uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.correct_check(uuid, uuid, uuid, jsonb) to authenticated;

-- 5. End check -----------------------------------------------------------------------------------
do $check$
declare
  v record;
  v_oid oid;
  -- A price writer's member grant is platform_server's on the new stack.
  v_member text := case when to_regrole('platform_server') is null
    then 'authenticated' else 'platform_server' end;
begin
  -- Definer, volatility, settings, and executable by exactly who they should
  -- be (grantees besides the owner; PUBLIC reads as "-").
  for v in
    select * from (values
      ('platform.return_early(uuid,uuid,uuid,jsonb)', 'v', array[v_member, 'service_role']),
      ('platform.swap_rental_unit(uuid,uuid,uuid,jsonb)', 'v', array[v_member, 'service_role']),
      ('platform.correct_check(uuid,uuid,uuid,jsonb)', 'v', array['authenticated']),
      ('platform_private.lower_reading(uuid,jsonb,timestamp with time zone)', 's', array[]::text[])
    ) as t(name, volatility, grantees)
  loop
    v_oid := to_regprocedure(v.name);
    if v_oid is null or not exists (
      select from pg_proc p
      where p.oid = v_oid
        and p.prosecdef
        and p.provolatile::text = v.volatility
        and (select array_agg(c order by c) from unnest(p.proconfig) c)
          = array['lock_timeout=6s', 'search_path=""']
        and p.proacl is not null
        and coalesce((
          select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text)
          from aclexplode(p.proacl) a
          where a.grantee <> p.proowner), array[]::text[]) = v.grantees
    ) then
      raise exception '%: missing, not pinned, or executable by someone it should not be',
        v.name;
    end if;
  end loop;
end
$check$;
