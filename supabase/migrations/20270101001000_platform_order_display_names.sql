-- Issue 333, points 3 and 6 (https://github.com/fourjunipers/mango-works/issues/333;
-- Mark, 20 Dec 2026): two things the order page showed wrongly. Display
-- only: no money, no stored row, no rule and no lock changes, and nothing is
-- backfilled.
--
-- Point 3. After a swap to another model the page named the booked model
-- beside the new bike's plate (line, deposit box, dialog titles, "Pick up
-- {name}"). A rental's product is "as booked" (docs/platform/SPEC.md,
-- rentals); a swap writes the new product on the new reservation only.
-- platform.order_view() is re-created from its latest definition
-- (20261214000100, md5-checked below) with two keys more on each element of
-- "rentals":
--   current_product_id, current_product_name
-- the product of the reservations the rental's units already come from:
--   1. the live reservations' (held, reserved, out);
--   2. with none live, that of the reservations the rental was returned
--      from (returned, swapped_at null: a swap's old reservation is left
--      out);
--   3. with neither (a draft, a cancelled or an expired rental), or when
--      those reservations name more than one product (a rental of several
--      units, one of them moved to another product), the booked product.
-- A to B: B. A to B to A: A. Returned after a swap, or that return undone:
-- still the new bike's. A swap with no charge writes no line that names the
-- new product, which is why the name comes from here and not from the
-- lines. A unit moved to another product (move_unit()) takes along every
-- live reservation with a block of its still ahead, a rental that is out
-- included, so the rental reads the unit's new product.
-- product_id and product_name stay as booked, and so does everything that
-- reads them; the deposit asked (order_deposits()) is not touched; charges,
-- lines and snapshots keep the names they were stored with.
--
-- Point 6. History said "Reserved" for a hold: a hold and a reserve both
-- record the audit action "reserve", with "hold" true or false on the row
-- (reserve_core(), since 20261116000200). platform.order_history() is
-- re-created from its latest definition (20261230000100, md5-checked below)
-- with one key more in a reserve event's detail, 'hold', as recorded. A row
-- without the key has none in its detail, and no other event gets one. The
-- audit action stays "reserve".
--
-- Both stay what they were: definers, stable (Postgres refuses a write from
-- inside one), search path '', the caller checked inside through
-- read_role() and reads_orders() in statements this migration leaves as
-- they are. The new lateral and the new join read platform.reservations
-- and platform.products by p_tenant_id, as every other read of the body
-- does; a product's name was already in the answer, so no role sees
-- anything it could not see before. order_view() gets lock_timeout 6s on
-- the function, as order_history() has had since 20261230000100 (every
-- function sets it; neither takes a lock).
--
-- EXECUTE as it was: the owner, authenticated and service_role (revoked
-- from PUBLIC and anon by name, granted again by name). No table is locked
-- or changed: the opening block only sets this migration's own 3-second
-- lock timeout. Written once for Supabase and Neon.
--
-- Deploy order: the answer only gains keys. The app before this change
-- ignores them (it reads named keys and no reader parses strictly); the app
-- after it, against the functions before this migration, reads the booked
-- name where current_product_name is absent and "Reserved" where hold is.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

-- 0. Each function is as its latest migration left it ------------------------------------------
-- order_view(): 20261214000100. order_history(): 20261230000100.
do $guard$
declare
  v record;
  v_md5 text;
begin
  for v in
    select * from (values
      ('platform.order_view(uuid,uuid)', '05738ed1959c977fff5fcd7e11045d9f'),
      ('platform.order_history(uuid,uuid)', 'ce1943827db0d44304301101646159d6')
    ) as t(name, md5)
  loop
    if to_regprocedure(v.name) is null then
      raise exception '% is missing', v.name;
    end if;
    select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = to_regprocedure(v.name);
    if v_md5 is distinct from v.md5 then
      raise exception '% is not the body its latest migration left (md5 %, expected %)',
        v.name, v_md5, v.md5;
    end if;
  end loop;
end;
$guard$;

-- 1. order_view: as 20261214000100 left it, with each rental's current product ----------------
create or replace function platform.order_view(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_role text := platform_private.read_role(p_tenant_id);
  v_service boolean;
  v_order platform.orders;
  v_now timestamptz := now();
  v_tz text;
  v_risk jsonb;
begin
  if not platform_private.reads_orders(v_role) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  v_service := v_role = 'service_role';
  select * into v_order from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id;
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_tz := platform_private.order_time_zone(p_tenant_id, p_order_id);
  -- The order's at-risk reasons, once: { rental id: [...] }.
  select coalesce(jsonb_object_agg(k.id, k.reasons), '{}'::jsonb) into v_risk
  from (
    select a.rental_id::text as id, jsonb_agg(jsonb_build_object(
        'reason', a.reason, 'unit_id', a.unit_id, 'since', a.since,
        'other_order_id', a.other_order_id, 'short_by_minutes', a.short_by_minutes)
      order by a.reason, a.unit_id) as reasons
    from platform_private.at_risk(p_tenant_id, v_now, p_order_id) a
    group by a.rental_id
  ) k;

  return jsonb_build_object(
    'ok', true,
    'order', jsonb_build_object(
      'id', v_order.id, 'number', v_order.number, 'code', v_order.code,
      'status', v_order.status,
      'state', platform_private.order_state(p_tenant_id, p_order_id),
      'channel', v_order.channel, 'mode', v_order.mode, 'currency', v_order.currency,
      'time_zone', v_tz,
      'location_name', (
        select l.name from platform.rentals n
        join platform.locations l on l.id = n.location_id and l.tenant_id = p_tenant_id
        where n.tenant_id = p_tenant_id and n.order_id = p_order_id
        order by n.position, n.id limit 1),
      'created_at', v_order.created_at, 'created_by', v_order.created_by,
      'created_by_name', platform_private.person_name(v_order.created_by),
      'hold_expires_at', v_order.hold_expires_at, 'notes', v_order.notes,
      'coupon_id', v_order.coupon_id, 'coupon_amount', v_order.coupon_amount,
      'archived_at', v_order.archived_at, 'canceled_at', v_order.canceled_at,
      'cancelled_by', v_order.cancelled_by, 'cancel_reason', v_order.cancel_reason,
      'no_show', v_order.no_show,
      'cancel_recorded_by_name', (
        select platform_private.person_name(a.actor) from platform.audit_events a
        where a.tenant_id = p_tenant_id and a.entity = 'bookings'
          and a.entity_id = p_order_id::text and a.action = 'cancel'
          and a.after ? 'cancelled_by'
        order by a.at desc, a.id desc limit 1),
      'payment_after_archive_at', v_order.payment_after_archive_at,
      -- The rules the order was made with (CR2, plan §7.1).
      'charge_rules', v_order.charge_rules),
    'customer', (
      select jsonb_build_object(
        'id', c.id, 'name', c.full_name, 'phone', c.phone, 'email', c.email,
        'line_id', c.line_id, 'nationality', c.nationality, 'language', c.language,
        'notes', c.notes,
        'completed_rentals', platform_private.completed_rentals(p_tenant_id, c.id))
      from platform.customers c
      where c.id = v_order.customer_id and c.tenant_id = p_tenant_id),
    'rentals', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', n.id, 'parent_rental_id', n.parent_rental_id, 'position', n.position,
          'product_id', n.product_id, 'product_name', p.name, 'product_type', n.product_type,
          -- The rental's product now (issue 333, point 3): what the screen
          -- names wherever it means the bike. product_id and product_name
          -- above stay as booked.
          'current_product_id', coalesce(cp.id, n.product_id),
          'current_product_name', coalesce(cp.name, p.name),
          'location_id', n.location_id, 'quantity', n.quantity, 'status', n.status,
          'stage', case
            when n.status <> 'booked' then case when n.status = 'draft' and v_order.status = 'new'
              then 'held' else n.status end
            else coalesce(s.stage, 'canceled') end,
          'starts_at', n.starts_at, 'ends_at', n.ends_at,
          'picked_up_at', n.picked_up_at, 'returned_at', n.returned_at,
          'canceled_at', n.canceled_at,
          'units', coalesce(uu.units, '[]'::jsonb),
          'shortage', coalesce(s.shortage, false),
          'overdue', coalesce(s.overdue, false),
          'at_risk', coalesce(v_risk -> (n.id::text), '[]'::jsonb))
        order by n.position, n.id)
      from platform.rentals n
      join platform.products p on p.id = n.product_id and p.tenant_id = p_tenant_id
      left join lateral (
        select
          case
            when bool_or(r.state = 'out') then 'out'
            when bool_or(r.state = 'held') then 'held'
            when bool_or(r.state = 'reserved') then 'reserved'
            when bool_or(r.state = 'returned') then 'returned'
          end as stage,
          bool_or(r.state in ('held', 'reserved', 'out')) as live,
          bool_or(r.state in ('held', 'reserved', 'out') and r.shortage > 0) as shortage,
          bool_or(r.state = 'out' and r.ends_at < v_now) as overdue
        from platform.reservations r
        where r.tenant_id = p_tenant_id and r.rental_id = n.id
      ) s on true
      -- The rental's units now: those of its live reservations; once none
      -- is live, those of the reservations it was returned from (a swap's
      -- old one left out).
      left join lateral (
        select jsonb_agg(e.value order by r.created_at, r.id, e.ord) as units
        from platform.reservations r
        cross join lateral jsonb_array_elements(
          platform_private.reservation_units(p_tenant_id, r.id)) with ordinality e(value, ord)
        where r.tenant_id = p_tenant_id and r.rental_id = n.id and r.swapped_at is null
          and case when coalesce(s.live, false) then r.state in ('held', 'reserved', 'out')
            else r.state = 'returned' end
      ) uu on true
      -- The rental's product now (issue 333, point 3), by the reservations
      -- its units above come from: the live ones'; once none is live, that
      -- of the reservations it was returned from (a swap's old one left
      -- out). Named only when they all agree: a rental of several units
      -- whose reservations name more than one product (one unit of two
      -- moved to another product) has no one current product, and neither
      -- has a rental with no such reservation (a draft, a cancelled or an
      -- expired one): product_id is null here and the rental keeps its
      -- booked product. A swap (swap_rental_unit()) and a unit moved to
      -- another product (move_unit(), which takes along every live
      -- reservation with a block of the unit's still ahead, a rental that
      -- is out included) change the reservation's product, never the
      -- rental's.
      left join lateral (
        select case when count(distinct r.product_id) = 1
          then (array_agg(r.product_id))[1] end as product_id
        from platform.reservations r
        where r.tenant_id = p_tenant_id and r.rental_id = n.id and r.swapped_at is null
          and case when coalesce(s.live, false) then r.state in ('held', 'reserved', 'out')
            else r.state = 'returned' end
      ) cr on true
      left join platform.products cp
        on cp.id = coalesce(cr.product_id, n.product_id) and cp.tenant_id = p_tenant_id
      where n.tenant_id = p_tenant_id and n.order_id = p_order_id), '[]'::jsonb),
    'lines', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', l.id, 'charge_id', l.charge_id, 'rental_id', l.rental_id, 'kind', l.kind,
          'product_id', l.product_id, 'product_name', p.name, 'product_type', l.product_type,
          'period_start', l.period_start, 'period_end', l.period_end, 'closed_at', l.closed_at,
          'quantity', l.quantity, 'list_price', l.list_price, 'amount', l.amount,
          'discount_total', l.discount_total, 'tax_rate_bp', l.tax_rate_bp,
          'tax_inclusive', l.tax_inclusive, 'tax_amount', l.tax_amount, 'deposit', l.deposit,
          'override_reason', l.override_reason, 'note', l.note, 'position', l.position,
          -- A staff price change, with or without its reason (Mark, 4 Dec
          -- 2026): marked by who changed it.
          'price_changed', l.override_by is not null,
          'periods', l.snapshot -> 'periods',
          'void', c.status = 'void')
        order by c.created_at, l.position, l.id)
      from platform.order_lines l
      join platform.order_charges c on c.id = l.charge_id and c.tenant_id = p_tenant_id
      left join platform.products p on p.id = l.product_id and p.tenant_id = p_tenant_id
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id), '[]'::jsonb),
    'charges', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', c.id, 'kind', c.kind, 'status', c.status, 'due_at', c.due_at,
          'priced_at', c.priced_at, 'created_at', c.created_at, 'voided_at', c.voided_at,
          'total', c.total, 'tax_total', c.tax_total, 'deposit', c.deposit,
          'rate_groups', c.rate_groups,
          'swap_at', case when c.kind = 'swap' then c.priced_at end)
        order by coalesce(c.due_at, c.created_at), c.created_at, c.id)
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id
        -- Never a ฿0 difference that only stores the returning-discount
        -- decision (issue 122): it is not a charge to show.
        and not platform_private.is_flag_only_charge(c.kind, c.total)), '[]'::jsonb),
    'money', platform_private.order_money_core(p_tenant_id, p_order_id),
    'payments', coalesce((
      select jsonb_agg(jsonb_build_object(
          'id', p.id, 'kind', p.kind, 'method', p.method, 'amount', p.amount,
          'received_at', p.received_at, 'source', p.source,
          'recorded_by_name', platform_private.person_name(p.recorded_by),
          'reversed', exists (
            select 1 from platform.payments v
            where v.tenant_id = p_tenant_id and v.kind = 'reversal'
              and v.reverses_payment_id = p.id),
          'vat', (
            select sum((g ->> 'vat')::bigint) from jsonb_array_elements(
              case when jsonb_typeof(p.rate_groups) = 'array' then p.rate_groups
              else '[]'::jsonb end) g))
        order by p.received_at, p.created_at, p.id)
      from platform.payments p
      where p.tenant_id = p_tenant_id and p.order_id = p_order_id
        and p.kind in (
          'payment', 'refund', 'withholding', 'reversal', 'chargeback', 'credit_write_off')),
      '[]'::jsonb),
    'deposits', platform_private.order_deposits(p_tenant_id, p_order_id),
    'blockers', platform_private.pickup_blockers(
      p_tenant_id, p_order_id,
      array(select n.id from platform.rentals n
        where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'booked')),
    'settings', (
      select jsonb_build_object(
        'late_return_grace_minutes', t.late_return_grace_minutes,
        'time_step_minutes', t.time_step_minutes,
        -- The Moto Mangos no-show wait (CR2, plan Q3).
        'no_show_wait_minutes', t.no_show_wait_minutes)
      from platform.tenants t where t.id = p_tenant_id),
    'may', jsonb_build_object(
      'work', true,
      -- As store_charges() takes a price change: never from the server
      -- (review of PR 110). A manual swap price is the one the server may
      -- still send (swap_rental_unit(), Mark, 3 Dec 2026); no screen of the
      -- server's reads this.
      'change_price', platform_private.staff_may(p_tenant_id, 'change_price'),
      'waive_late_charge', not v_service
        and platform_private.staff_may(p_tenant_id, 'waive_late_charge'),
      'edit_return_time', not v_service
        and platform_private.staff_may(p_tenant_id, 'edit_return_time'),
      'revert', not v_service and platform_private.staff_may(p_tenant_id, 'revert'),
      'refund', v_service or platform_private.staff_may(p_tenant_id, 'refund'),
      'write_off_credit', v_service or platform_private.staff_may(p_tenant_id, 'write_off_credit'),
      'archive', v_service or v_role = any (platform_private.booking_roles('order_settings')::text[]))
  );
end;
$function$;

revoke all on function platform.order_view(uuid, uuid) from public, anon;
grant execute on function platform.order_view(uuid, uuid) to authenticated, service_role;

-- 2. order_history: as 20261230000100 left it, with a reserve event's hold ---------------------
create or replace function platform.order_history(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if not platform_private.reads_orders(platform_private.read_role(p_tenant_id)) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if not exists (
    select 1 from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object('ok', true, 'events', coalesce((
    select jsonb_agg(jsonb_build_object(
        'at', e.at, 'event', e.event, 'by', platform_private.person_name(e.actor),
        'detail', e.detail)
      order by e.at, e.k, e.id)
    from (
      select a.at, 1 as k, a.id::text as id, a.actor, a.action as event,
        jsonb_strip_nulls(jsonb_build_object(
          'status', a.after ->> 'status',
          'cancelled_by', a.after ->> 'cancelled_by',
          'cancel_reason', a.after ->> 'cancel_reason',
          'was_returned_at', a.after -> 'was_returned_at',
          'returned_at', a.after -> 'returned_at',
          'reason', a.after ->> 'reason',
          'late', a.after -> 'late',
          'waived', a.after -> 'waived',
          'waive_reason', a.after ->> 'waive_reason',
          -- A late return with no late charge because the booking was free
          -- (charge rules decision H, issue 163): return_rental() and
          -- edit_return_time() record it; the History card says so.
          'free_booking', a.after -> 'free_booking',
          'with_money', a.after -> 'with_money',
          -- change_late_charge (CR3b): what the late charges came to, and come to.
          'was_amount', case when a.action = 'change_late_charge' then a.after -> 'was_amount' end,
          'amount', case when a.action = 'change_late_charge' then a.after -> 'amount' end,
          'customer_changed', a.after -> 'customer_changed',
          'notes_changed', a.after -> 'notes_changed',
          'coupon_amount', a.after -> 'coupon_amount',
          'channel', case when a.action in ('draft', 'reserve') then a.after ->> 'channel' end,
          -- A hold and a reserve both record the action "reserve" (issue
          -- 333, point 6): the row's "hold" as recorded, true for a hold
          -- and false for a reserve; absent on a row written before the key
          -- and on every other event (jsonb_strip_nulls leaves it out).
          'hold', case when a.action = 'reserve' then a.after -> 'hold' end,
          'rental_ids', a.after -> 'rental_ids',
          'rental_id', a.after -> 'rental_id',
          -- change_dates: each rental's old and new dates.
          'rentals', case when a.action = 'change_dates' then (
            select jsonb_agg(jsonb_build_object(
                'rental_id', x.value -> 'rental_id',
                'starts_at', x.value -> 'starts_at', 'ends_at', x.value -> 'ends_at',
                'was_starts_at', x.value -> 'was_starts_at',
                'was_ends_at', x.value -> 'was_ends_at'))
            from jsonb_array_elements(a.after -> 'rentals') x) end,
          -- extend: the old and the new end.
          'was_ends_at', case when a.action = 'extend' then a.after -> 'was_ends_at' end,
          'ends_at', case when a.action = 'extend' then a.after -> 'ends_at' end,
          -- swap: when, and the old and new bike by plate and product.
          'at', case when a.action = 'swap' then a.after -> 'at' end,
          'from_plate', case when a.action = 'swap' then (
            select u.plate from platform.units u
            where u.tenant_id = p_tenant_id and u.id::text = a.after ->> 'from_unit_id') end,
          'to_plate', case when a.action = 'swap' then (
            select u.plate from platform.units u
            where u.tenant_id = p_tenant_id and u.id::text = a.after ->> 'to_unit_id') end,
          'from_product', case when a.action = 'swap' then (
            select p.name from platform.units u
            join platform.products p on p.id = u.product_id and p.tenant_id = p_tenant_id
            where u.tenant_id = p_tenant_id and u.id::text = a.after ->> 'from_unit_id') end,
          'to_product', case when a.action = 'swap' then (
            select p.name from platform.units u
            join platform.products p on p.id = u.product_id and p.tenant_id = p_tenant_id
            where u.tenant_id = p_tenant_id and u.id::text = a.after ->> 'to_unit_id') end,
          'repair', case when a.action = 'swap' then a.after -> 'repair' end,
          -- What became of a staff price change, by whoever made the call
          -- (Mark, 4 Dec 2026): kept at its percentage, or dropped.
          'percent_bp', case when a.action = 'price_change_kept' then a.after -> 'percent_bp' end,
          'price_change', case when a.action = 'return_early' then a.after ->> 'price_change' end))
          as detail
      from platform.audit_events a
      where a.tenant_id = p_tenant_id and a.entity = 'bookings'
        and a.entity_id = p_order_id::text
        and a.action in (
          'draft', 'reserve', 'add', 'confirm', 'save', 'change_dates', 'cancel',
          'cancel_rental', 'unreserve', 'restore', 'swap_coupon', 'assign', 'move',
          'pick_up', 'revert_pickup', 'return', 'revert_return', 'extend', 'swap',
          'return_early', 'edit_return_time', 'change_late_charge', 'archive', 'unarchive',
          'hold_expired',
          'expire', 'price_change_kept', 'price_change_dropped', 'price_change_restored')
      union all
      select p.created_at, 2, p.id::text, p.recorded_by, p.kind,
        jsonb_strip_nulls(jsonb_build_object(
          'amount', p.amount, 'currency', p.currency, 'method', p.method,
          'source', p.source, 'received_at', p.received_at))
      from platform.payments p
      where p.tenant_id = p_tenant_id and p.order_id = p_order_id
      union all
      -- A new staff price change: one entry for each rental's change,
      -- however many month lines it is spread over (Mark, 4 Dec 2026,
      -- decision 1: one line for the whole rental), with its reason when
      -- there is one (jsonb_strip_nulls). A kept change is said by the
      -- audit ("price_change_kept", above), once per call.
      select min(l.created_at), 3, min(l.id::text), l.override_by, 'price_changed',
        jsonb_strip_nulls(jsonb_build_object(
          'product_name', min(pr.name), 'list_price', sum(l.list_price),
          'amount', sum(l.amount), 'currency', min(l.currency),
          'reason', min(l.override_reason),
          'percent_bp', round(min(l.price_change_num) * 10000.0 / min(l.price_change_den))::integer))
      from platform.order_lines l
      left join platform.products pr on pr.id = l.product_id and pr.tenant_id = p_tenant_id
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id
        and l.override_by is not null and not l.price_change_carried
      group by l.rental_id, l.created_at, l.override_by
    ) e), '[]'::jsonb));
end;
$function$;

revoke all on function platform.order_history(uuid, uuid) from public, anon;
grant execute on function platform.order_history(uuid, uuid) to authenticated, service_role;

-- End check: each a definer, stable, exactly search_path "" and lock_timeout
-- 6s, an ACL, and exactly its owner, authenticated and service_role as
-- grantees (no PUBLIC, no anon, no platform_server, nobody else).
do $check$
declare
  v_name text;
  v_oid oid;
begin
  foreach v_name in array array[
    'platform.order_view(uuid,uuid)', 'platform.order_history(uuid,uuid)']
  loop
    v_oid := to_regprocedure(v_name);
    if v_oid is null or not exists (
      select from pg_proc p
      where p.oid = v_oid
        and p.prosecdef
        and p.provolatile = 's'
        and p.proconfig is not null
        and (select array_agg(c order by c) from unnest(p.proconfig) c)
          = array['lock_timeout=6s', 'search_path=""']
        and p.proacl is not null
        and (select array_agg(distinct a.grantee order by a.grantee)
             from aclexplode(p.proacl) a)
          = (select array_agg(r order by r)
             from unnest(array[p.proowner, 'authenticated'::regrole::oid,
               'service_role'::regrole::oid]) r)
    ) then
      raise exception '%: not a definer, not stable, not pinned, or executable by someone other than its owner, authenticated and service_role',
        v_name;
    end if;
  end loop;
end
$check$;
