-- Issue 163 (a): the History line for a late return with no late charge
-- because the booking was free (charge rules decision H,
-- OrderActions.history.returnedLateFreeBooking) never showed.
-- return_rental() and edit_return_time() record "free_booking" on their
-- audit rows (20261214000100, 20261215000100), but order_history() names
-- each detail key it passes on and did not name this one. The screen side is
-- built and tested (apps/platform/components/order/history-card.tsx).
--
-- platform.order_history() is re-created from its latest definition
-- (20261215000100, md5-checked below) with one key more in the event's
-- detail, 'free_booking' (a.after -> 'free_booking': true or false, as
-- recorded; absent on older rows and other events, which jsonb_strip_nulls
-- leaves out), and lock_timeout 6s set on the function (every function sets
-- it, though this one locks nothing). Nothing else changes: still a definer,
-- stable (Postgres refuses a write from inside it), search path '', the
-- caller checked inside through read_role().
-- No stored row, amount or rule changes, and nothing is backfilled.
--
-- EXECUTE as it was: its owner, authenticated and service_role (revoked from
-- PUBLIC and anon by name, granted again by name, as before). No table is
-- locked or changed. Written once for Supabase and Neon.

do $$ begin perform set_config('lock_timeout', '3s', true); end $$;

-- 0. The function is as 20261215000100 left it -------------------------------------------------
do $guard$
declare
  v_oid oid := to_regprocedure('platform.order_history(uuid,uuid)');
  v_md5 text;
begin
  if v_oid is null then
    raise exception 'platform.order_history(uuid,uuid) is missing';
  end if;
  select md5(p.prosrc) into v_md5 from pg_proc p where p.oid = v_oid;
  if v_md5 is distinct from '5a02f9a331dbe6982e21becd509642e9' then
    raise exception 'order_history() is not the body 20261215000100 left (md5 %, expected 5a02f9a331dbe6982e21becd509642e9)',
      v_md5;
  end if;
end;
$guard$;

-- 1. order_history: as 20261215000100 left it, with free_booking -------------------------------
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

-- End check: a definer, stable, exactly search_path "" and lock_timeout 6s,
-- an ACL, and exactly its owner, authenticated and service_role as grantees
-- (no PUBLIC, no anon, no platform_server, nobody else).
do $check$
declare
  v_oid oid := to_regprocedure('platform.order_history(uuid,uuid)');
begin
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
    raise exception 'order_history: not a definer, not stable, not pinned, or executable by someone other than its owner, authenticated and service_role';
  end if;
end
$check$;
