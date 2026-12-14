-- Issue 133: the order edits check the status they were priced under
-- (https://github.com/fourjunipers/mango-works/issues/133; Mark, 14 Dec 2026).
--
-- The app prices an edit of the booking one of two ways, by the order's
-- status as repriceBooking() (apps/platform/lib/order-changes.ts) reads it:
-- a draft is re-priced whole, its discount decided again (coupon or the
-- returning-customer discount); any other status re-prices the changed
-- charges only and carries the booking's decision. Reserve, Hold and
-- Unreserve write no charge, so a status change that lands between that read
-- and the call was not noticed: a booked order could get charges decided as a
-- draft's (a returning discount added after booking: 3 days shown and stored
-- at ฿810 where booked they are ฿900), or a draft a booked order's.
--
-- From here the request says which: "priced_as", "draft" or "booked"
-- (booked: every other status the edit accepts, held and booked alike, which
-- price the same). It is required: left out, or anything else, the call
-- raises invalid_request (22023) and writes nothing, so an old caller can't
-- silently price the old way. Each of the three edits below then answers
-- status_changed, returned and not raised, with nothing written, when the
-- order is no longer priced that way:
--   * before any lock, at its first read of the order (the same answer
--     without waiting for a lock), and
--   * under the order's row, after a hold that ran out is settled, before
--     any other check read again there (so a status that changed while the
--     call waited answers status_changed, not try_again).
-- An order in a status the edit refuses (canceled, archived, requested) is
-- answered as before (not_editable, not_cancellable, try_again).
--
-- cancel_rental() on a hold that runs out inside the call: the settlement is
-- kept and the call answers hold_expired (Mark, decision 4), in the shape
-- swap_order_coupon() already uses (20261209000100, its "if
-- platform_private.settle_order_hold(...) then return ... 'hold_expired'").
-- Until now it carried on from the draft, with charges priced for the held
-- order.
--
-- The three are re-created from their latest definitions, md5-checked below:
--   * change_rental_dates() and cancel_rental(): 20261202000100, their only
--     definition;
--   * swap_order_coupon(): 20261209000100 (stage 12, case 5).
-- Nothing else in them changes: every other check, lock and write is as it
-- was. No SQL function calls any of the three (checked in every migration,
-- supabase/neon-only and pg_proc).
--
-- Locks: unchanged. The new reads are of the order's row only, which each
-- edit already reads before its locks and holds after them (lock order class
-- 3.1, root CLAUDE.md); no lock is added or moved. This migration locks no
-- table: `create or replace function`, `revoke` and `alter function` take
-- catalog row locks only, so the opening block only sets the 3-second lock
-- timeout (a wait on a concurrent catalog change fails with nothing kept,
-- and the run can be sent again). Each function sets lock_timeout 6s again,
-- as before.
--
-- Who may call: unchanged. `create or replace` keeps the owner and the
-- ACL, and nothing is granted here: on Supabase postgres, authenticated and
-- service_role; on the new stack postgres, service_role and platform_server
-- (supabase/neon-only/20261220000100 moved authenticated's EXECUTE to
-- platform_server). EXECUTE is revoked from PUBLIC and anon by name again
-- (a no-op); the end check pins exactly those grantees on each stack. Who is
-- calling is read in platform_private.order_caller(), as before (no auth.*).
--
-- Deploy order (Mark, decision 5): the app that sends priced_as and this
-- migration go together. An app sending priced_as to the old functions gets
-- invalid_request (their key checks refuse an unknown key); an old app
-- calling the new ones gets invalid_request too (the key is required).

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 0. The functions are as 20261202000100 and 20261209000100 left them --------------------------
do $guard$
declare
  v_expected constant jsonb := jsonb_build_object(
    'platform.change_rental_dates(uuid,uuid,jsonb)', 'c11faf165000a4279c3177317b75d8fa',
    'platform.cancel_rental(uuid,uuid,uuid,jsonb)', '348bbab4ca00a5c97682660b05b4581e',
    'platform.swap_order_coupon(uuid,uuid,jsonb)', '4deb5c48466a9e4857e03a12a44f2920'
  );
  v_name text;
  v_oid oid;
  v_md5 text;
begin
  for v_name in select jsonb_object_keys(v_expected) loop
    v_oid := to_regprocedure(v_name);
    if v_oid is null then
      raise exception '% is missing', v_name;
    end if;
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = v_oid;
    if v_md5 is distinct from v_expected ->> v_name then
      raise exception '% is not the body 20261202000100 / 20261209000100 left (md5 %, expected %)',
        v_name, v_md5, v_expected ->> v_name;
    end if;
  end loop;
end;
$guard$;

-- 1. change_rental_dates() -----------------------------------------------------------------------
-- As 20261202000100 left it, with "priced_as" (required) and the two status
-- checks (issue 133).
-- p_request: { "rentals": [ { "rental_id", "starts_at", "ends_at" } ],
--              "charges", "replace", "coupon_amount", "priced_as" }
-- Reasons added: status_changed.
create or replace function platform.change_rental_dates(p_tenant_id uuid, p_order_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.order_caller(p_tenant_id, p_order_id, 'reserve', 'channel');
  v_key text;
  v_item jsonb;
  v_status text;
  v_currency text;
  -- The rentals that move, with their new dates and their dates as read.
  v_ids uuid[] := '{}';
  v_starts timestamptz[] := '{}';
  v_ends timestamptz[] := '{}';
  v_was_starts timestamptz[] := '{}';
  v_was_ends timestamptz[] := '{}';
  v_id uuid;
  v_start timestamptz;
  v_end timestamptz;
  v_row record;
  -- Their live reservations, and each one's new block period.
  v_res uuid[] := '{}';
  v_res_periods tstzrange[] := '{}';
  -- Their blocks: what each is now, and what it becomes.
  v_blocks uuid[] := '{}';
  v_block_res uuid[] := '{}';
  v_block_kind text[] := '{}';
  v_old_units uuid[] := '{}';
  v_old_periods tstzrange[] := '{}';
  v_new_units uuid[] := '{}';
  v_new_periods tstzrange[] := '{}';
  -- Each block's new rental time (both ends in), and the product and place
  -- its reservation named when the unit was chosen.
  v_new_times tstzrange[] := '{}';
  v_block_products uuid[] := '{}';
  v_block_locations uuid[] := '{}';
  v_time tstzrange;
  v_products uuid[] := '{}';
  v_locations uuid[] := '{}';
  v_period tstzrange;
  v_unit uuid;
  v_locked uuid[];
  v_reason text;
  v_i integer;
  -- The coupon, re-decided on the new dates.
  v_amount_sent boolean;
  v_coupon_amount bigint;
  v_coupon_id uuid;
  v_coupon_seen uuid;
  v_coupon record;
  v_priced_as text;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('rentals', 'charges', 'replace', 'coupon_amount', 'priced_as') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  -- Issue 133: the status the charges were priced under, "draft" or
  -- "booked" (any other status the edit accepts), required: left out it
  -- would silently price as before.
  if jsonb_typeof(p_request -> 'priced_as') is distinct from 'string'
    or (p_request ->> 'priced_as') not in ('draft', 'booked')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_priced_as := p_request ->> 'priced_as';
  v_amount_sent := p_request ? 'coupon_amount';
  v_coupon_amount := platform_private.json_whole(p_request, 'coupon_amount', 'invalid_request');
  if v_amount_sent and v_coupon_amount is not null and v_coupon_amount < 1 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if jsonb_typeof(p_request -> 'rentals') is distinct from 'array'
    or jsonb_array_length(p_request -> 'rentals') not between 1 and 200
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_item in select e.value from jsonb_array_elements(p_request -> 'rentals') e loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(v_item) loop
      if v_key not in ('rental_id', 'starts_at', 'ends_at') then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
    v_id := platform_private.json_uuid(v_item, 'rental_id', 'invalid_request');
    v_start := platform_private.json_time(v_item, 'starts_at', 'invalid_request');
    v_end := platform_private.json_time(v_item, 'ends_at', 'invalid_request');
    if v_id is null or v_start is null or v_end is null or v_end <= v_start or v_id = any (v_ids) then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_ids := v_ids || v_id;
    v_starts := v_starts || v_start;
    v_ends := v_ends || v_end;
  end loop;
  perform platform_private.edit_charges(
    p_tenant_id, p_order_id, p_request, array['booking', 'period', 'addition', 'difference']);

  -- 1. Unlocked: the order, the rentals named, and the extras that follow.
  select o.status, o.coupon_id into v_status, v_coupon_seen from platform.orders o where o.id = p_order_id;
  if v_status not in ('draft', 'new', 'booked') then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;
  -- Issue 133, before any lock: still priced the way the request was.
  if (v_status = 'draft') is distinct from (v_priced_as = 'draft') then
    return jsonb_build_object('ok', false, 'reason', 'status_changed');
  end if;
  -- The coupon's amount: sent exactly when the order has a coupon.
  if v_amount_sent is distinct from (v_coupon_seen is not null) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if exists (
    select 1 from unnest(v_ids) t(id)
    where not exists (
      select 1 from platform.rentals n
      where n.id = t.id and n.tenant_id = p_tenant_id and n.order_id = p_order_id
        and n.status <> 'canceled'
    )
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  for v_row in
    select x.id, t.starts_at, t.ends_at
    from unnest(v_ids, v_starts, v_ends) t(id, starts_at, ends_at)
    join platform.rentals p on p.id = t.id
    join platform.rentals x on x.parent_rental_id = p.id
    where x.status <> 'canceled' and x.id <> all (v_ids)
      and x.starts_at = p.starts_at and x.ends_at = p.ends_at
    order by x.position
  loop
    v_ids := v_ids || v_row.id;
    v_starts := v_starts || v_row.starts_at;
    v_ends := v_ends || v_row.ends_at;
  end loop;
  select array_agg(n.starts_at order by t.ord), array_agg(n.ends_at order by t.ord)
  into v_was_starts, v_was_ends
  from unnest(v_ids) with ordinality t(id, ord)
  join platform.rentals n on n.id = t.id;

  if exists (
    select 1 from platform.reservations r
    where r.rental_id = any (v_ids) and r.state in ('out', 'returned')
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;

  -- 2. The new blocks, chosen before any lock: the same unit when free.
  if v_status <> 'draft' then
    for v_row in
      select r.id, r.product_id, r.location_id,
        tstzrange(t.starts_at - (r.starts_at - lower(r.block_period)),
          t.ends_at + (upper(r.block_period) - r.ends_at), '[)') as period
      from platform.reservations r
      join unnest(v_ids, v_starts, v_ends) t(id, starts_at, ends_at) on t.id = r.rental_id
      where r.state in ('held', 'reserved')
      order by r.id
    loop
      v_res := v_res || v_row.id;
      v_res_periods := v_res_periods || v_row.period;
      v_products := v_products || v_row.product_id;
      v_locations := v_locations || v_row.location_id;
    end loop;
    for v_row in
      select b.id, b.unit_id, b.kind, b.period, b.reservation_id, r.product_id, r.location_id,
        t.period as new_period, tstzrange(w.starts_at, w.ends_at, '[]') as new_time
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      join unnest(v_res, v_res_periods) t(id, period) on t.id = r.id
      join unnest(v_ids, v_starts, v_ends) w(id, starts_at, ends_at) on w.id = r.rental_id
      order by hashtext(b.unit_id::text), b.unit_id, b.id
    loop
      v_unit := null;
      v_time := v_row.new_time;
      -- Its own unit, unless another moving block already took it then, or
      -- the order has it at a time that overlaps or touches the new one
      -- (review of PR 100: a unit is on an order only once at such times).
      if platform_private.unit_free_except(v_row.unit_id, v_row.new_period, v_res)
        and not platform_private.unit_on_order(p_order_id, v_row.unit_id, v_time, v_res)
        and not exists (
          select 1 from unnest(v_new_units, v_new_periods, v_new_times) c(u, p, t)
          where c.u = v_row.unit_id and (c.p && v_row.new_period or c.t && v_time)
        )
      then
        v_unit := v_row.unit_id;
      else
        select f.id into v_unit
        from platform_private.free_units(v_row.product_id, v_row.location_id, v_row.new_period) f(id)
        where not exists (
          select 1 from unnest(v_new_units, v_new_periods, v_new_times) c(u, p, t)
          where c.u = f.id and (c.p && v_row.new_period or c.t && v_time)
        )
          and not platform_private.unit_on_order(p_order_id, f.id, v_time, v_res)
        order by hashtext(f.id::text), f.id
        limit 1;
      end if;
      if v_unit is null then
        return jsonb_build_object(
          'ok', false, 'reason', 'unavailable',
          'rental_id', (select r.rental_id from platform.reservations r where r.id = v_row.reservation_id));
      end if;
      v_blocks := v_blocks || v_row.id;
      v_block_res := v_block_res || v_row.reservation_id;
      v_block_kind := v_block_kind || v_row.kind;
      v_old_units := v_old_units || v_row.unit_id;
      v_old_periods := v_old_periods || v_row.period;
      v_new_units := v_new_units || v_unit;
      v_new_periods := v_new_periods || v_row.new_period;
      v_new_times := v_new_times || v_time;
      v_block_products := v_block_products || v_row.product_id;
      v_block_locations := v_block_locations || v_row.location_id;
    end loop;
  end if;

  -- 3. Locks: products and places, then the old and new units.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform platform_private.lock_units(v_old_units || v_new_units);

  -- 4. The order's row; a held order whose hold ran out is settled and kept.
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  if platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp()) then
    return jsonb_build_object('ok', false, 'reason', 'hold_expired');
  end if;

  -- 5. Read again: everything chosen before the locks.
  select o.status, o.currency, o.coupon_id into v_reason, v_currency, v_coupon_id
  from platform.orders o where o.id = p_order_id;
  -- Issue 133, under the order's row (after a run-out hold is settled):
  -- the status the charges were priced under, read again; nothing written.
  if v_reason in ('draft', 'new', 'booked')
    and (v_reason = 'draft') is distinct from (v_priced_as = 'draft')
  then
    return jsonb_build_object('ok', false, 'reason', 'status_changed');
  end if;
  if v_reason is distinct from v_status or exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) or exists (
    select 1
    from unnest(v_ids, v_was_starts, v_was_ends) t(id, starts_at, ends_at)
    left join platform.rentals n on n.id = t.id
    where n.id is null or n.status = 'canceled'
      or n.starts_at <> t.starts_at or n.ends_at <> t.ends_at
  ) or exists (
    select 1 from platform.reservations r
    where r.rental_id = any (v_ids) and r.state in ('held', 'reserved', 'out', 'returned')
      and (r.id <> all (v_res) or r.state not in ('held', 'reserved'))
  ) or (
    select count(*) from platform.unit_blocks b where b.reservation_id = any (v_res)
  ) <> cardinality(v_blocks) or exists (
    select 1
    from unnest(v_blocks, v_old_units, v_old_periods) t(id, u, p)
    left join platform.unit_blocks b on b.id = t.id
    where b.id is null or b.unit_id <> t.u or b.period <> t.p
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  -- Under the unit locks: each new place is still free (a booking of
  -- another order may have taken it before the locks); each unit is still
  -- the product and place its reservation names, as when it was chosen (a
  -- move_unit() needs the unit's lock: review of PR 100, fix 1); and the
  -- order still has it at no overlapping or touching time (fix 4).
  if exists (
    select 1 from unnest(v_new_units, v_new_periods) t(u, p)
    where not platform_private.unit_free_except(t.u, t.p, v_res)
  ) or exists (
    select 1
    from unnest(v_new_units, v_block_res, v_block_products, v_block_locations)
      t(u, r, product_id, location_id)
    join platform.reservations x on x.id = t.r
    where x.product_id <> t.product_id or x.location_id <> t.location_id
      or not exists (
        select 1 from platform.units u
        where u.id = t.u and u.product_id = t.product_id and u.location_id = t.location_id
      )
  ) or exists (
    select 1 from unnest(v_new_units, v_new_times) t(u, tm)
    where platform_private.unit_on_order(p_order_id, t.u, tm, v_res)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  v_reason := platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;
  -- The coupon as read before the locks (its amount was decided for it).
  if v_coupon_id is distinct from v_coupon_seen then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;

  perform 1 from platform.units u
  where u.id = any (v_old_units || v_new_units)
  order by u.id
  for key share;

  -- The coupon's row (class 3.5, after the unit rows), and under it whether
  -- the coupon still applies at the amount sent.
  if v_coupon_id is not null then
    select c.active, c.archived_at, c.currency, c.kind, c.amount into v_coupon
    from platform.coupons c where c.id = v_coupon_id
    for update;
    if v_coupon_amount is null or not v_coupon.active or v_coupon.archived_at is not null
      or v_coupon.currency is distinct from v_currency
      or (v_coupon.kind = 'fixed' and v_coupon_amount > v_coupon.amount)
      or not coalesce((
        select s.coupons_enabled from platform.pricing_settings s where s.tenant_id = p_tenant_id
      ), false)
    then
      return jsonb_build_object('ok', false, 'reason', 'coupon_not_valid');
    end if;
  end if;

  -- 6. Write: rentals, reservations, blocks, then the charges.
  begin
    perform 1 from platform.rentals n where n.id = any (v_ids) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_res) order by r.id for update;
    update platform.rentals n
    set starts_at = t.starts_at, ends_at = t.ends_at
    from unnest(v_ids, v_starts, v_ends) t(id, starts_at, ends_at)
    where n.id = t.id;
    update platform.reservations r
    set starts_at = t.starts_at, ends_at = t.ends_at, block_period = p.period
    from unnest(v_ids, v_starts, v_ends) t(id, starts_at, ends_at),
      unnest(v_res, v_res_periods) p(id, period)
    where r.rental_id = t.id and r.id = p.id;
    if cardinality(v_blocks) > 0 then
      -- Holds that have run out on these products go first: their blocks
      -- would meet the new ones at the constraint.
      perform platform_private.expire_holds(p_tenant_id, v_products, v_locations, now());
      delete from platform.unit_blocks b where b.id = any (v_blocks);
      insert into platform.unit_blocks (tenant_id, unit_id, kind, period, reservation_id)
      select p_tenant_id, t.u, t.kind, t.p, t.r
      from unnest(v_new_units, v_new_periods, v_block_kind, v_block_res) t(u, p, kind, r)
      order by hashtext(t.u::text), t.u;
    end if;
    if v_coupon_id is not null then
      update platform.coupon_redemptions x set amount = v_coupon_amount
      where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null;
      update platform.orders o set coupon_amount = v_coupon_amount where o.id = p_order_id;
    end if;
    perform platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true, true);
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, p_request -> 'charges',
      platform_private.order_rental_ids(p_tenant_id, p_order_id),
      cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
      array['booking', 'period', 'addition', 'difference']);
    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'change_dates', null,
      jsonb_build_object(
        'coupon_amount', case when v_coupon_id is not null then to_jsonb(v_coupon_amount::text) end,
        'rentals', (
          select jsonb_agg(jsonb_build_object(
            'rental_id', t.id, 'starts_at', t.starts_at, 'ends_at', t.ends_at,
            'was_starts_at', w.starts_at, 'was_ends_at', w.ends_at) order by t.ord)
          from unnest(v_ids, v_starts, v_ends) with ordinality t(id, starts_at, ends_at, ord)
          join unnest(v_ids, v_was_starts, v_was_ends) w(id, starts_at, ends_at) on w.id = t.id),
        'units_changed', (
          select coalesce(jsonb_agg(jsonb_build_object('from', t.o, 'to', t.n)), '[]'::jsonb)
          from unnest(v_old_units, v_new_units) t(o, n) where t.o <> t.n)));
  exception
    when exclusion_violation then
      return jsonb_build_object('ok', false, 'reason', 'unit_taken');
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return platform_private.edit_answer(p_tenant_id, p_order_id)
    || jsonb_build_object(
      'units_changed', (select count(*) from unnest(v_old_units, v_new_units) t(o, n) where t.o <> t.n));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.change_rental_dates(uuid, uuid, jsonb) from public, anon;
alter function platform.change_rental_dates(uuid, uuid, jsonb) set lock_timeout = '6s';

-- 2. cancel_rental() -----------------------------------------------------------------------------
-- As 20261202000100 left it, with "priced_as" (required: a null request is
-- refused too), the two status checks, and hold_expired when a hold runs out
-- inside the call (the settlement kept; issue 133).
-- p_request: { "charges", "replace", "coupon_amount", "priced_as" }
-- Reasons added: status_changed, hold_expired.
create or replace function platform.cancel_rental(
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
  v_caller text := platform_private.order_caller(p_tenant_id, p_order_id, 'cancel', 'cancel');
  v_request jsonb := coalesce(p_request, '{}'::jsonb);
  v_key text;
  v_status text;
  v_currency text;
  v_rentals uuid[];
  v_target uuid[];
  v_units uuid[];
  v_locked uuid[];
  v_amount_sent boolean;
  v_amount bigint;
  v_redemption record;
  v_order record;
  v_reason text;
  v_priced_as text;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_rental_id is null or jsonb_typeof(v_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(v_request) loop
    if v_key not in ('charges', 'replace', 'coupon_amount', 'priced_as') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  -- Issue 133: the status the charges were priced under, "draft" or
  -- "booked" (any other status the edit accepts), required: left out it
  -- would silently price as before.
  if jsonb_typeof(v_request -> 'priced_as') is distinct from 'string'
    or (v_request ->> 'priced_as') not in ('draft', 'booked')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_priced_as := v_request ->> 'priced_as';
  v_amount_sent := v_request ? 'coupon_amount';
  v_amount := platform_private.json_whole(v_request, 'coupon_amount', 'invalid_request');
  if v_amount_sent and v_amount is not null and v_amount < 1 then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  perform platform_private.edit_charges(
    p_tenant_id, p_order_id, v_request, array['booking', 'period', 'addition', 'difference']);
  if not exists (
    select 1 from platform.rentals n
    where n.id = p_rental_id and n.tenant_id = p_tenant_id and n.order_id = p_order_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- 1. Unlocked: the order's status, the rental and its extras, and their
  -- reservations.
  select o.status into v_status from platform.orders o where o.id = p_order_id;
  -- Issue 133, before any lock: still priced the way the request was.
  if v_status in ('draft', 'new', 'booked')
    and (v_status = 'draft') is distinct from (v_priced_as = 'draft') then
    return jsonb_build_object('ok', false, 'reason', 'status_changed');
  end if;
  select coalesce(array_agg(n.id order by n.id), '{}') into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status <> 'canceled'
    and (n.id = p_rental_id or n.parent_rental_id = p_rental_id);
  if p_rental_id <> all (v_rentals) then
    return jsonb_build_object('ok', false, 'reason', 'not_cancellable');
  end if;
  select coalesce(array_agg(r.id order by r.id), '{}') into v_target
  from platform.reservations r
  where r.rental_id = any (v_rentals) and r.state in ('held', 'reserved', 'out', 'returned');

  -- 2. Locks.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  select coalesce(array_agg(distinct b.unit_id), '{}') into v_units
  from platform.unit_blocks b where b.reservation_id = any (v_target);
  perform platform_private.lock_units(v_units);

  -- 3. The order's row; the unit rows (class 3.2); then the coupon's row
  -- (3.5), before the reservations (review of PR 100, fix 5: §4.2).
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  perform 1 from platform.units u where u.id = any (v_units) order by u.id for key share;
  perform 1 from platform.coupons c
  where c.id in (
    select x.coupon_id from platform.coupon_redemptions x
    where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null
  )
  order by c.id
  for update;
  -- A hold that has run out is settled and kept, and the cancel answers
  -- hold_expired (issue 133, Mark: as swap_order_coupon() does): its
  -- charges were priced for a held order, which this one no longer is.
  if platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp()) then
    return jsonb_build_object('ok', false, 'reason', 'hold_expired');
  end if;

  -- 4. Read again under the order's row.
  select o.status, o.currency, o.coupon_id, o.coupon_amount into v_order
  from platform.orders o where o.id = p_order_id;
  v_status := v_order.status;
  v_currency := v_order.currency;
  if v_status not in ('draft', 'new', 'booked') then
    return jsonb_build_object('ok', false, 'reason', 'not_cancellable');
  end if;
  -- Issue 133, under the order's row (after a run-out hold is settled):
  -- the status the charges were priced under, read again; nothing written.
  if v_status in ('draft', 'new', 'booked')
    and (v_status = 'draft') is distinct from (v_priced_as = 'draft')
  then
    return jsonb_build_object('ok', false, 'reason', 'status_changed');
  end if;
  if exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) or v_rentals is distinct from (
    select coalesce(array_agg(n.id order by n.id), '{}')
    from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status <> 'canceled'
      and (n.id = p_rental_id or n.parent_rental_id = p_rental_id)
  ) or exists (
    select 1 from platform.reservations r
    where r.rental_id = any (v_rentals) and r.state in ('held', 'reserved', 'out', 'returned')
      and r.id <> all (v_target)
  ) or exists (
    -- A block on a unit not locked above. Fewer blocks than read (a hold
    -- that ran out, released by the sweep meanwhile) need no lock.
    select 1 from platform.unit_blocks b
    where b.reservation_id = any (v_target) and b.unit_id <> all (v_units)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  if exists (
    select 1 from platform.reservations r
    where r.id = any (v_target) and r.state in ('out', 'returned')
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_cancellable');
  end if;
  if not exists (
    select 1 from platform.rentals n
    where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status <> 'canceled'
      and n.id <> all (v_rentals)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'last_rental');
  end if;
  v_reason := platform_private.replace_charges(p_tenant_id, p_order_id, v_request -> 'replace', true);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;
  if v_amount_sent and v_amount is not null and v_order.coupon_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  -- Under the coupon's row: a fixed coupon never takes more than its amount,
  -- as reserve_core and the swap check (review of PR 100, fix 8).
  if v_amount_sent and v_amount is not null and exists (
    select 1 from platform.coupons c
    where c.id = v_order.coupon_id and c.kind = 'fixed' and v_amount > c.amount
  ) then
    return jsonb_build_object('ok', false, 'reason', 'coupon_not_valid');
  end if;

  -- 5. Write: rentals, reservations, blocks, the coupon's use, charges.
  begin
    perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
    perform 1 from platform.reservations r where r.id = any (v_target) order by r.id for update;
    delete from platform.unit_blocks b
    where b.reservation_id = any (v_target) and lower(b.period) >= now();
    update platform.unit_blocks b
    set period = tstzrange(lower(b.period), now(), '[)')
    where b.reservation_id = any (v_target)
      and (upper_inf(b.period) or upper(b.period) > now());
    update platform.reservations r
    set state = 'cancelled', hold_expires_at = null
    where r.id = any (v_target) and r.state in ('held', 'reserved');
    update platform.rentals n set status = 'canceled' where n.id = any (v_rentals);

    if v_amount_sent then
      select x.id into v_redemption
      from platform.coupon_redemptions x
      where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null
      order by x.id limit 1;
      if v_amount is null then
        update platform.coupon_redemptions x set released_at = now()
        where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null;
        update platform.orders o set coupon_id = null, coupon_amount = null where o.id = p_order_id;
      else
        update platform.coupon_redemptions x set amount = v_amount
        where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null;
        update platform.orders o set coupon_amount = v_amount where o.id = p_order_id;
      end if;
    end if;

    perform platform_private.replace_charges(p_tenant_id, p_order_id, v_request -> 'replace', true, true);
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, v_request -> 'charges',
      platform_private.order_rental_ids(p_tenant_id, p_order_id),
      cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
      array['booking', 'period', 'addition', 'difference']);
    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'cancel_rental', null,
      jsonb_build_object(
        'rental_ids', to_jsonb(v_rentals), 'reservation_ids', to_jsonb(v_target),
        'unit_ids', to_jsonb(v_units),
        'coupon_amount', case when v_amount_sent then to_jsonb(v_amount::text) end));
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;

  return platform_private.edit_answer(p_tenant_id, p_order_id)
    || jsonb_build_object('rental_ids', to_jsonb(v_rentals));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.cancel_rental(uuid, uuid, uuid, jsonb) from public, anon;
alter function platform.cancel_rental(uuid, uuid, uuid, jsonb) set lock_timeout = '6s';

-- 3. swap_order_coupon() -------------------------------------------------------------------------
-- As 20261209000100 left it, with "priced_as" (required) and the two status
-- checks (issue 133).
-- p_request: { "coupon", "charges", "replace", "priced_as" }
-- Reasons added: status_changed.
create or replace function platform.swap_order_coupon(p_tenant_id uuid, p_order_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_caller text := platform_private.order_caller(p_tenant_id, p_order_id, 'reserve', 'channel');
  v_key text;
  v_coupon_id uuid;
  v_amount bigint;
  v_found record;
  v_status text;
  v_order record;
  v_locked uuid[];
  v_old uuid;
  v_coupon record;
  v_uses record;
  v_reason text;
  v_priced_as text;
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object' or not p_request ? 'coupon' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('coupon', 'charges', 'replace', 'priced_as') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  -- Issue 133: the status the charges were priced under, "draft" or
  -- "booked" (any other status the edit accepts), required: left out it
  -- would silently price as before.
  if jsonb_typeof(p_request -> 'priced_as') is distinct from 'string'
    or (p_request ->> 'priced_as') not in ('draft', 'booked')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_priced_as := p_request ->> 'priced_as';
  if jsonb_typeof(p_request -> 'coupon') <> 'null' then
    if jsonb_typeof(p_request -> 'coupon') <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(p_request -> 'coupon') loop
      if v_key not in ('coupon_id', 'amount') then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
    v_coupon_id := platform_private.json_uuid(p_request -> 'coupon', 'coupon_id', 'invalid_request');
    v_amount := platform_private.json_whole(p_request -> 'coupon', 'amount', 'invalid_request');
    if v_coupon_id is null or v_amount is null or v_amount < 1 then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  perform platform_private.edit_charges(
    p_tenant_id, p_order_id, p_request, array['booking', 'period', 'addition', 'difference']);
  select o.status, o.channel into v_found from platform.orders o where o.id = p_order_id;
  if v_coupon_id is not null and (v_found.channel = 'api' or not exists (
    select 1 from platform.coupons c where c.id = v_coupon_id and c.tenant_id = p_tenant_id
  )) then
    return jsonb_build_object('ok', false, 'reason', 'coupon_not_valid');
  end if;
  if v_found.status not in ('new', 'draft') then
    return jsonb_build_object('ok', false, 'reason', 'not_editable');
  end if;
  -- Issue 133, before any lock: still priced the way the request was.
  if (v_found.status = 'draft') is distinct from (v_priced_as = 'draft') then
    return jsonb_build_object('ok', false, 'reason', 'status_changed');
  end if;

  -- Locks: the order's live reservations' products and places; no unit.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  if platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp()) then
    return jsonb_build_object('ok', false, 'reason', 'hold_expired');
  end if;
  select o.status, o.customer_id, o.currency into v_order
  from platform.orders o where o.id = p_order_id;
  v_status := v_order.status;
  -- Issue 133, under the order's row (after a run-out hold is settled):
  -- the status the charges were priced under, read again; nothing written.
  if v_status in ('draft', 'new', 'booked')
    and (v_status = 'draft') is distinct from (v_priced_as = 'draft')
  then
    return jsonb_build_object('ok', false, 'reason', 'status_changed');
  end if;
  if v_status is distinct from v_found.status or exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  v_reason := platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  -- Both coupons' rows, old and new, in id order (plan §4.2, class 3.5).
  select x.coupon_id into v_old
  from platform.coupon_redemptions x
  where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null
  order by x.id limit 1;
  perform 1 from platform.coupons c
  where c.id in (v_old, v_coupon_id)
  order by c.id
  for update;

  begin
    -- The old use first.
    update platform.coupon_redemptions x set released_at = now()
    where x.tenant_id = p_tenant_id and x.booking_id = p_order_id and x.released_at is null;
    if v_coupon_id is not null then
      select c.active, c.archived_at, c.currency, c.kind, c.amount,
        c.max_uses, c.max_uses_per_customer, c.with_returning_discount
      into v_coupon
      from platform.coupons c where c.id = v_coupon_id;
      if not v_coupon.active or v_coupon.archived_at is not null
        or v_coupon.currency is distinct from v_order.currency
        or (v_coupon.kind = 'fixed' and v_amount > v_coupon.amount)
        or not coalesce((
          select s.coupons_enabled from platform.pricing_settings s where s.tenant_id = p_tenant_id
        ), false)
      then
        raise exception 'coupon_not_valid' using errcode = 'P0001';
      end if;
      -- Stage 12 (Mark, 5 Dec 2026, option A): the booking took the
      -- returning-customer discount, so a coupon that can't be combined
      -- with it is refused; the order keeps the discount. Read under the
      -- order's row, after the coupon rows; the sub-transaction undoes the
      -- old use given back above, so nothing is written.
      -- Held orders only: a draft is not a booking yet.
      if v_status = 'new' and not v_coupon.with_returning_discount
        and platform_private.took_returning_discount(p_tenant_id, p_order_id)
      then
        raise exception 'coupon_not_combinable_with_returning' using errcode = 'RSV05';
      end if;
      if v_status = 'new' then
        if v_coupon.max_uses_per_customer is not null and v_order.customer_id is null then
          raise exception 'customer_needed' using errcode = 'P0001';
        end if;
        if v_coupon.max_uses is not null or v_coupon.max_uses_per_customer is not null then
          select u.total, u.customer into v_uses
          from platform_private.coupon_uses(v_coupon_id, v_order.customer_id, null) u;
          if v_uses.total >= v_coupon.max_uses
            or v_uses.customer >= v_coupon.max_uses_per_customer
          then
            raise exception 'coupon_used_up' using errcode = 'P0001';
          end if;
        end if;
        insert into platform.coupon_redemptions (
          tenant_id, coupon_id, booking_id, customer_id, amount
        )
        values (p_tenant_id, v_coupon_id, p_order_id, v_order.customer_id, v_amount);
      end if;
    end if;
    update platform.orders o set coupon_id = v_coupon_id, coupon_amount = v_amount
    where o.id = p_order_id;
    perform platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true, true);
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_order.currency, p_request -> 'charges',
      platform_private.order_rental_ids(p_tenant_id, p_order_id),
      cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true,
      array['booking', 'period', 'addition', 'difference']);
    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'swap_coupon', null,
      jsonb_build_object(
        'from', v_old, 'to', v_coupon_id,
        'amount', case when v_amount is null then null else v_amount::text end));
  exception
    -- Case 5's refusal by its own code (RSV05), not by the message text
    -- (CLAUDE.md, Neon move); stage 5's P0001 reasons are as they were.
    when sqlstate 'RSV05' then
      return jsonb_build_object('ok', false, 'reason', 'coupon_not_combinable_with_returning');
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;
  return platform_private.edit_answer(p_tenant_id, p_order_id);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

revoke all on function platform.swap_order_coupon(uuid, uuid, jsonb) from public, anon;
alter function platform.swap_order_coupon(uuid, uuid, jsonb) set lock_timeout = '6s';

-- End check: each of the three is security definer and volatile, with
-- exactly search_path "" and lock_timeout 6s, an ACL, EXECUTE only, and
-- exactly today's grantees: its owner and service_role, with authenticated
-- on Supabase or platform_server where that role exists (the new stack). No
-- PUBLIC, no anon, nobody else.
do $check$
declare
  v_name text;
  v_oid oid;
begin
  foreach v_name in array array[
    'platform.change_rental_dates(uuid,uuid,jsonb)',
    'platform.cancel_rental(uuid,uuid,uuid,jsonb)',
    'platform.swap_order_coupon(uuid,uuid,jsonb)'
  ] loop
    v_oid := to_regprocedure(v_name);
    if v_oid is null or not exists (
      select from pg_proc p
      where p.oid = v_oid
        and p.prosecdef
        and p.provolatile = 'v'
        and p.proconfig is not null
        and (select array_agg(c order by c) from unnest(p.proconfig) c)
          = array['lock_timeout=6s', 'search_path=""']
        and p.proacl is not null
        and not exists (
          select from aclexplode(p.proacl) a where a.privilege_type <> 'EXECUTE'
        )
        and (select array_agg(distinct
               case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end
               order by case when a.grantee = 0 then 'PUBLIC' else pg_get_userbyid(a.grantee) end)
             from aclexplode(p.proacl) a)
          = (select array_agg(r order by r)
             from unnest(array[
               pg_get_userbyid(p.proowner),
               'service_role',
               case when to_regrole('platform_server') is null then 'authenticated'
                 else 'platform_server' end
             ]) r)
    ) then
      raise exception '%: not a volatile definer, not pinned, or its grantees changed', v_name;
    end if;
  end loop;
end
$check$;
