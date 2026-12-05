-- Phase 3 stage 12: 1. a customer's completed rentals, for the app
-- (docs/phase-3-plan.md §5.1, §3.1; Mark, 5 Dec 2026).
--
-- The returning-customer discount reads completed_rentals() (§5.1). That
-- count lives in platform_private, which nobody signed in and not the server
-- may call; until now it reached the app only inside order_view(), which
-- needs an order. New order, a re-price and bookOnline() need it for a
-- customer before (or apart from) any order, so this is the one way to ask.
--
-- platform.customer_completed_rentals(tenant, customer) -> jsonb
--   { ok: true,  completed_rentals: n }
--   { ok: false, reason: 'not_allowed' }  not an owner, manager or staff of
--                                         the shop, and not the server
--   { ok: false, reason: 'not_found' }    no such customer in this shop: one
--                                         that doesn't exist, one of another
--                                         shop and a null id answer alike, so
--                                         the call can't be used to probe
--
-- Read-only: stable, takes no lock (no `for ...` clause, no advisory lock),
-- writes nothing. Who is calling comes from read_role() (app_uid() and
-- app_role(), decision 43), as the stage 7 reads do.
--
-- It also adds platform_private.took_returning_discount() and the case 5
-- refusal in swap_order_coupon() (2. below: a coupon that can't be combined
-- with the returning-customer discount the booking took; Mark, 5 Dec 2026).

create function platform.customer_completed_rentals(p_tenant_id uuid, p_customer_id uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if not platform_private.reads_orders(platform_private.read_role(p_tenant_id)) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed');
  end if;
  if p_customer_id is null or not exists (
    select 1 from platform.customers c
    where c.tenant_id = p_tenant_id and c.id = p_customer_id
  ) then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  return jsonb_build_object(
    'ok', true,
    'completed_rentals', platform_private.completed_rentals(p_tenant_id, p_customer_id));
end;
$function$;

revoke all on function platform.customer_completed_rentals(uuid, uuid) from public, anon;
grant execute on function platform.customer_completed_rentals(uuid, uuid)
  to authenticated, service_role;

-- 2. A coupon that can't be combined with the returning-customer discount,
--    refused on an order whose booking took that discount (plan §5.1, case
--    5; Mark, 5 Dec 2026, option A). The bigger discount wins at booking and
--    that result is fixed for the life of the order, so swap_order_coupon(),
--    the one way a coupon is put on an order after its booking, answers
--    coupon_not_combinable_with_returning and writes nothing. A coupon that
--    combines with it, removing a coupon, and any coupon on an order whose
--    booking took no returning discount behave as before. A draft is not a
--    booking yet ("decided at booking" doesn't apply), so the refusal is for
--    a held order only; a draft's re-price decides the discounts again.
--
--    took_returning_discount(tenant, order): an open booking, month or
--    addition charge's quote snapshot says the booking took it (an
--    addition carries the same flag, so it outlives a booking charge voided
--    when every rental on it is cancelled; no version 1 addition ever held
--    a returning-customer entry): version 2 and later
--    by returning_discount_at_booking, version 1 by a returning_customer
--    discount entry (the v1 -> v2 upgrade's rule; tookReturningDiscountAtBooking()
--    in apps/platform/lib/order-changes.ts reads the same). Reads only.

create function platform_private.took_returning_discount(p_tenant_id uuid, p_order_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $function$
  select exists (
    select 1 from platform.order_charges c
    where c.tenant_id = p_tenant_id and c.order_id = p_order_id
      and c.status = 'open' and c.kind in ('booking', 'period', 'addition')
      and jsonb_typeof(c.snapshot) = 'object'
      and (
        (c.snapshot -> 'returning_discount_at_booking') = 'true'::jsonb
        or (
          c.snapshot -> 'version' = '1'::jsonb
          and jsonb_typeof(c.snapshot -> 'discounts') = 'array'
          and exists (
            select 1 from jsonb_array_elements(c.snapshot -> 'discounts') d
            where d.value ->> 'source' = 'returning_customer'
          )
        )
      )
  );
$function$;

revoke all on function platform_private.took_returning_discount(uuid, uuid)
  from public, anon, authenticated;

-- swap_order_coupon(): as 20261202000100 left it, with the refusal above.
-- Reasons added: coupon_not_combinable_with_returning, raised with its own
-- SQLSTATE RSV05 and caught by that code (the RSV0n family: RSV01 to RSV04
-- are earlier stages'), never by the message text.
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
begin
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if p_request is null or jsonb_typeof(p_request) <> 'object' or not p_request ? 'coupon' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('coupon', 'charges', 'replace') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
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
grant execute on function platform.swap_order_coupon(uuid, uuid, jsonb)
  to authenticated, service_role;
alter function platform.swap_order_coupon(uuid, uuid, jsonb) set lock_timeout = '6s';
