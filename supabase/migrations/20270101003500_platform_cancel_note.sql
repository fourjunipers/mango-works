-- "Reason, if you want to give one" (one-order-page.md, Mark, 25 Dec 2026).
--
-- orders.cancel_reason takes only fixed words, and nobody is asked for them
-- any more. What the shop wants to write goes into a column of its own,
-- orders.cancel_note: plain text, at most 500 characters, never required.
--
--   platform.cancel_order()   a fifth parameter, p_cancel_note, with a
--       default: the app of before, which sends two or four, still finds it.
--       The old function goes first, so there is one of the name. The note is
--       written in the cancel's own transaction, and only on the cancel this
--       call made. Too long is invalid_request (22023), before any lock.
--   platform.restore_order()  empties it with the other cancel columns.
--
-- Who sees it: whoever reads the order (the row policy on platform.orders:
-- owners, managers and staff), and the audit log, as orders.notes. No
-- function hands it out.
--
-- Locks (root CLAUDE.md > Lock order): cancel_order() still takes none of its
-- own. The note is a second update of the order's row, which cancel_reservation()
-- holds by then; Postgres therefore checks that row's keys again and takes the
-- customer's, the coupon's and the user's rows for key share, late, as the
-- customer guards do. A deadlock there is answered try_again, all undone.
--
-- Written once for Supabase and Neon: no auth.*, no extension, no role
-- setting. A wait for the orders table fails after 3 seconds, 55P03.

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
      ('platform.cancel_order(uuid,uuid,text,text)', '5252f596f47d8c5c7355027b54027698'),
      ('platform.restore_order(uuid,uuid)', '6cdcf23785d725d7d4ebdeb9a7ebde4d')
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

-- 1. The column ----------------------------------------------------------------------------------
alter table platform.orders
  add column cancel_note text constraint orders_cancel_note_check
    check (char_length(cancel_note) between 1 and 500);

comment on column platform.orders.cancel_note is
  'Why the order was canceled, in the shop''s own words: optional, plain text. Written by cancel_order(), emptied by restore_order().';

-- 2. cancel_order: as 20261214000100 left it, with the note ---------------------------------------
drop function platform.cancel_order(uuid, uuid, text, text);

create function platform.cancel_order(
  p_tenant_id uuid,
  p_order_id uuid,
  p_cancelled_by text default null,
  p_cancel_reason text default null,
  p_cancel_note text default null
)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text := platform_private.order_caller(p_tenant_id, p_order_id, 'cancel', 'cancel');
  v_by text;
  v_reason text;
  v_order record;
  v_pickup timestamptz;
  v_judged boolean := false;
  v_answer jsonb;
  -- The reason in the shop's own words: plain text, blank is none.
  v_note text := nullif(regexp_replace(p_cancel_note, '^\s+|\s+$', '', 'g'), '');
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  v_by := coalesce(p_cancelled_by,
    case when platform_private.app_role() is not distinct from 'service_role'
      then 'customer' else 'shop' end);
  v_reason := coalesce(p_cancel_reason,
    case when v_by = 'customer' then 'customer_request' else 'shop_request' end);
  if v_by not in ('customer', 'shop')
    or v_reason not in ('customer_request', 'shop_request', 'no_show', 'other')
    or char_length(v_note) > 500
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_reason = 'no_show' then
    -- The shop's no-show wait (CR2, plan Q3), no longer the grace.
    select o.channel, t.no_show_wait_minutes as grace into v_order
    from platform.orders o
    join platform.tenants t on t.id = o.tenant_id
    where o.id = p_order_id;
    if v_order.channel = 'marketplace' then
      select min(n.starts_at) into v_pickup
      from platform.rentals n
      where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status <> 'canceled';
      if v_pickup is null
        or clock_timestamp() < v_pickup + make_interval(mins => v_order.grace)
      then
        return jsonb_build_object('ok', false, 'reason', 'too_early_for_no_show');
      end if;
      v_judged := true;
    end if;
  end if;
  begin
    v_answer := platform_private.cancel_reservation(p_tenant_id, p_order_id, null, v_by, v_reason);
    if v_judged and (v_answer ->> 'ok')::boolean and (
      select min(n.starts_at) from platform.rentals n
      where n.tenant_id = p_tenant_id and n.order_id = p_order_id
        and (n.status <> 'canceled' or n.canceled_at = now())
    ) is distinct from v_pickup then
      raise exception 'pickup_moved' using errcode = 'RSV04';
    end if;
    -- Only on the cancel this call made: an order canceled before (a press
    -- sent again) keeps what it has.
    if v_note is not null and (v_answer ->> 'ok')::boolean then
      update platform.orders o set cancel_note = v_note
      where o.id = p_order_id and o.status = 'canceled' and o.canceled_at = now()
        and o.cancel_reason = v_reason;
    end if;
  exception
    when sqlstate 'RSV04' or deadlock_detected then
      return jsonb_build_object('ok', false, 'reason', 'try_again');
  end;
  return v_answer;
end;
$function$;

revoke all on function platform.cancel_order(uuid, uuid, text, text, text) from public, anon;
grant execute on function platform.cancel_order(uuid, uuid, text, text, text)
  to authenticated, service_role;

-- 3. restore_order: as 20261202000100 left it, and the note goes ----------------------------------
create or replace function platform.restore_order(p_tenant_id uuid, p_order_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_caller text := platform_private.order_caller(p_tenant_id, p_order_id, 'cancel', 'cancel');
  v_locked uuid[];
  v_order record;
  v_rentals uuid[];
  v_charges uuid[];
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  -- An online order restored by a member would be a draft nobody can use:
  -- reserve_order answers not_allowed for an online channel. As
  -- unreserve_order (Mark, 1 Dec 2026; review of PR 100, fix 6).
  if platform_private.app_role() is distinct from 'service_role' and exists (
    select 1 from platform.orders o
    where o.id = p_order_id and o.channel in ('booking_page', 'marketplace', 'api')
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  perform platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp());
  select o.status, o.cancel_reason, o.canceled_at into v_order
  from platform.orders o where o.id = p_order_id;
  if v_order.status <> 'canceled' then
    return jsonb_build_object('ok', false, 'reason', 'not_canceled');
  end if;
  if v_order.cancel_reason = 'expired' or v_order.canceled_at is null then
    return jsonb_build_object('ok', false, 'reason', 'not_restorable');
  end if;

  select coalesce(array_agg(n.id order by n.id), '{}') into v_rentals
  from platform.rentals n
  where n.tenant_id = p_tenant_id and n.order_id = p_order_id and n.status = 'canceled'
    and n.canceled_at = v_order.canceled_at;
  select coalesce(array_agg(c.id order by c.id), '{}') into v_charges
  from platform.order_charges c
  where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status = 'void'
    and c.voided_at = v_order.canceled_at;

  perform 1 from platform.rentals n where n.id = any (v_rentals) order by n.id for no key update;
  update platform.rentals n set status = 'draft' where n.id = any (v_rentals);
  update platform.orders o
  set status = 'draft', cancelled_by = null, cancel_reason = null, cancel_note = null, no_show = false,
    canceled_at = null
  where o.id = p_order_id;
  -- Un-voided in one statement: the credit trigger runs once.
  update platform.order_charges c set status = 'open' where c.id = any (v_charges);
  perform platform_private.audit(
    p_tenant_id, 'bookings', p_order_id::text, 'restore', null,
    jsonb_build_object('rental_ids', to_jsonb(v_rentals), 'charge_ids', to_jsonb(v_charges)));
  return platform_private.edit_answer(p_tenant_id, p_order_id)
    || jsonb_build_object('rental_ids', to_jsonb(v_rentals), 'charge_ids', to_jsonb(v_charges));
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- 4. End check -----------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  if (select count(*) from pg_proc p
      where p.pronamespace = 'platform'::regnamespace and p.proname = 'cancel_order') <> 1
  then
    raise exception 'cancel_order: there must be one function of the name';
  end if;
  for v in
    select p.oid, p.proname, p.prosecdef, p.proconfig
    from pg_proc p
    where p.oid in (
      to_regprocedure('platform.cancel_order(uuid,uuid,text,text,text)'),
      to_regprocedure('platform.restore_order(uuid,uuid)'))
  loop
    if not v.prosecdef
      or not v.proconfig @> array['search_path=""', 'lock_timeout=6s']
      or has_function_privilege('anon', v.oid, 'execute')
      or not has_function_privilege('authenticated', v.oid, 'execute')
      or not has_function_privilege('service_role', v.oid, 'execute')
    then
      raise exception '%: definer, settings or grants are not as wanted', v.proname;
    end if;
  end loop;
end
$check$;
