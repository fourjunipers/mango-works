-- The pencil on a saved order (one-order-page.md, 14.4 to 14.6; Mark, 24 Dec
-- 2026): staff change the price of a bike or gear line of a reserved or a
-- running order, paid or not.
--
--   1. platform.order_lines.price_change_once: the price is one month's alone
--      ("This month"). It is never carried to another period.
--      A list price can be one month's alone too: it leaves "From now on" in
--      force. change_line_price() says it of the months it changes.
--   2. platform_private.order_lines_once(), before an insert into order_lines:
--      a line written again at the price it already had keeps this mark, and
--      who typed the price.
--   3. platform_private.price_change_rules_for(): leaves such a line out, and
--      reads the price in force from the rental's latest period. Twin of
--      changesToCarry() (apps/platform/lib/price-change-carry.ts).
--   4. platform.change_line_price(): the steps and the locks of save_order().
--      store_charges() is as it was.
--   5. platform.order_history(): the pencil's own line, once per change.
--
-- Locks of change_line_price(), in the order of root CLAUDE.md: the product-
-- and-location locks of the order's live reservations, then the order's row,
-- then its charges and lines. No unit, product, coupon or customer row. The
-- 6-second lock timeout; callers answer try_again for 55P03, 57014, 40P01.
--
-- Deploy order: this first, then the app. Written once for Supabase and Neon;
-- the new stack's grant is supabase/neon-only/20270101004025.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
end
$$;

do $guard$
declare
  v_bad text;
begin
  select string_agg(w.name, ', ') into v_bad
  from (values
    ('platform_private.price_change_rules_for(uuid,uuid,uuid[],uuid[],uuid[])', '735fa948763e555ac7be15676c129be9'),
    ('platform.order_history(uuid,uuid)', '7bfc723ec6177866448ed6ae547f994c')
  ) w(name, md5)
  left join pg_proc p on p.oid = to_regprocedure(w.name)
  where md5(p.prosrc) is distinct from w.md5;
  if v_bad is not null then
    raise exception 'saved-prices: not the newest body: %', v_bad;
  end if;
end;
$guard$;

create temporary table saved_prices_before on commit drop as
select p.oid, p.prosecdef, p.provolatile, p.proowner, p.proacl::text as acl, p.proconfig
from pg_proc p
where p.oid in (
  to_regprocedure('platform_private.price_change_rules_for(uuid,uuid,uuid[],uuid[],uuid[])'),
  to_regprocedure('platform.order_history(uuid,uuid)'));

-- 1. The column --------------------------------------------------------------------------------------
alter table platform.order_lines
  add column price_change_once boolean not null default false;
comment on column platform.order_lines.price_change_once is
  'The price is this period''s alone ("This month"), typed or back at the list: it says nothing of another period (price_change_rules_for()).';

-- 2. A line written again ----------------------------------------------------------------------------
create function platform_private.order_lines_once()
returns trigger
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_was record;
begin
  new.price_change_once := false;
  if new.rental_id is null or new.kind not in ('period', 'extra') then
    return new;
  end if;
  -- The line this one takes the place of: the same bike and period, in force
  -- until this call (its charge may have been voided by it).
  select l.price_change_num, l.price_change_den, l.price_change_once, l.override_by into v_was
  from platform.order_lines l
  join platform.order_charges c on c.id = l.charge_id
  where l.tenant_id = new.tenant_id and l.order_id = new.order_id and l.rental_id = new.rental_id
    and l.kind = new.kind and l.product_id = new.product_id
    and l.period_start = new.period_start and l.period_end = new.period_end
    and l.created_at < now()
    and (c.status <> 'void' or c.voided_at = now())
    and not platform_private.line_taken_back(l.id)
  order by l.created_at desc, l.id desc
  limit 1;
  if found and v_was.price_change_num is not distinct from new.price_change_num
    and v_was.price_change_den is not distinct from new.price_change_den
  then
    new.price_change_once := v_was.price_change_once;
    new.override_by := v_was.override_by;
  end if;
  return new;
end;
$function$;
revoke all on function platform_private.order_lines_once() from public, anon, authenticated, service_role;

create trigger order_lines_once
before insert on platform.order_lines
for each row execute function platform_private.order_lines_once();

-- 3. The price in force ------------------------------------------------------------------------------
create or replace function platform_private.price_change_rules_for(
  p_tenant_id uuid,
  p_order_id uuid,
  p_rentals uuid[],
  p_from_charges uuid[],
  p_shorter uuid[]
)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_rules jsonb := '{}'::jsonb;
  v_rental uuid;
  v_source record;
begin
  foreach v_rental in array coalesce(p_rentals, '{}') loop
    select l.override_by, l.override_reason, l.price_change_num, l.price_change_den
    into v_source
    from platform.order_lines l
    join platform.order_charges c on c.id = l.charge_id
    where l.tenant_id = p_tenant_id and l.order_id = p_order_id and l.rental_id = v_rental
      and l.kind in ('period', 'extra')
      and c.status <> 'void'
      and (p_from_charges is null or c.id = any (p_from_charges))
      -- Not taken back by a later call's credit (line_taken_back(), shared
      -- with swap_rental_unit(); issue 139: one call's two differences
      -- never take back each other's lines).
      and not platform_private.line_taken_back(l.id)
      -- One month's own price, or its list price, is never the rental's.
      and not l.price_change_once
    -- The rental's latest period says the price in force, then the latest
    -- written (two changes on one period: the later; a change dropped later:
    -- none). An earlier month written again for another bike says nothing.
    -- As the app reads it (changesToCarry()).
    order by l.period_end desc nulls last, l.created_at desc, l.id desc
    limit 1;
    if found and v_source.override_by is not null then
      v_rules := v_rules || jsonb_build_object(v_rental::text, jsonb_build_object(
        'num', v_source.price_change_num, 'den', v_source.price_change_den,
        'by', v_source.override_by, 'reason', v_source.override_reason,
        'shorter', v_rental = any (coalesce(p_shorter, '{}'))));
    end if;
  end loop;
  return v_rules;
end;
$function$;

-- 4. change_line_price -------------------------------------------------------------------------------
-- p_request:
--   rental_id     whose line it is
--   scope         "line" (one price), "month" (this month) or "from" (from now on)
--   priced_as     "booked": what the app priced it as
--   seen          every live charge of the order with its money, as the app
--                 read it: [{ charge_id, allocated }]
--   replace       the charges that go, none with money (as save_order())
--   charges       what is stored in their place, or beside those that stay
--   each, per     the price typed and what for, for History
--   back_to_list  the price is the one before staff typed any
create function platform.change_line_price(p_tenant_id uuid, p_order_id uuid, p_request jsonb)
returns jsonb
language plpgsql
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_kinds constant text[] := array['booking', 'period', 'addition', 'extension', 'difference'];
  v_caller text;
  v_key text;
  v_rental uuid;
  v_scope text;
  v_each bigint;
  v_back boolean;
  v_found text;
  v_status text;
  v_currency text;
  v_locked uuid[];
  v_reason text;
  v_was jsonb;
  v_now jsonb;
  v_changed text[];
  v_line record;
begin
  if p_order_id is null or p_request is null or jsonb_typeof(p_request) <> 'object' then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('rental_id', 'scope', 'priced_as', 'seen', 'replace', 'charges', 'each', 'per', 'back_to_list') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_caller := platform_private.order_caller(p_tenant_id, p_order_id, 'reserve', 'channel');
  if v_caller <> 'ok' then
    return jsonb_build_object('ok', false, 'reason', v_caller);
  end if;
  if not platform_private.staff_may(p_tenant_id, 'change_price') then
    return jsonb_build_object('ok', false, 'reason', 'price_change_not_allowed');
  end if;
  v_rental := platform_private.json_uuid(p_request, 'rental_id', 'invalid_request');
  v_scope := p_request ->> 'scope';
  v_each := platform_private.json_whole(p_request, 'each', 'invalid_request');
  if v_rental is null or v_each is null
    or v_scope is null or v_scope not in ('line', 'month', 'from')
    or coalesce(p_request ->> 'per', '') not in ('hour', 'day', 'week', 'month', 'rental')
    or p_request ->> 'priced_as' is distinct from 'booked'
    or jsonb_typeof(p_request -> 'back_to_list') is distinct from 'boolean'
    or jsonb_typeof(p_request -> 'seen') is distinct from 'array'
    or jsonb_typeof(p_request -> 'replace') is distinct from 'array'
    or jsonb_typeof(p_request -> 'charges') is distinct from 'array'
    or jsonb_array_length(p_request -> 'replace') + jsonb_array_length(p_request -> 'charges') = 0
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_back := (p_request ->> 'back_to_list')::boolean;

  select o.status into v_found from platform.orders o where o.id = p_order_id;
  if v_found <> 'booked' then
    return jsonb_build_object('ok', false, 'reason',
      case when v_found in ('draft', 'new') then 'status_changed' else 'not_editable' end);
  end if;
  perform platform_private.edit_charges(p_tenant_id, p_order_id, p_request, v_kinds);

  -- Locks: the order's live reservations' products and places, then its row.
  v_locked := platform_private.lock_order_stock(p_tenant_id, p_order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform 1 from platform.orders o where o.id = p_order_id for no key update;
  if platform_private.settle_order_hold(p_tenant_id, p_order_id, clock_timestamp()) then
    return jsonb_build_object('ok', false, 'reason', 'hold_expired');
  end if;
  select o.status, o.currency into v_status, v_currency from platform.orders o where o.id = p_order_id;
  if v_status is distinct from v_found or exists (
    select 1 from platform.reservations r
    where r.tenant_id = p_tenant_id and r.booking_id = p_order_id
      and r.state in ('held', 'reserved', 'out') and r.id <> all (v_locked)
  ) then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  -- A bike or gear that is still the customer's: not canceled, not back.
  if not exists (
    select 1 from platform.rentals n
    left join platform.rentals v on v.id = n.parent_rental_id
    where n.id = v_rental and n.tenant_id = p_tenant_id and n.order_id = p_order_id
      and n.status = 'booked' and n.returned_at is null
      and n.product_type in ('vehicle', 'gear')
      and (v.id is null or (v.status = 'booked' and v.returned_at is null))
  ) then
    return jsonb_build_object('ok', false, 'reason', 'rental_not_open');
  end if;
  -- The order's charges and the money on them are what the price was worked
  -- out from: all of them, not only those that go.
  if exists (
    select 1
    from (
      select platform_private.json_uuid(e.value, 'charge_id', 'invalid_request') as id,
        platform_private.json_int(e.value, 'allocated', 'invalid_request') as allocated
      from jsonb_array_elements(p_request -> 'seen') e
    ) s
    full join (
      select c.id, coalesce((
        select sum(a.amount) from platform.payment_allocations a where a.charge_id = c.id), 0) as allocated
      from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void'
    ) c on c.id = s.id
    where s.id is null or c.id is null or s.allocated is distinct from c.allocated
  ) then
    return jsonb_build_object('ok', false, 'reason', 'charges_changed');
  end if;
  -- A charge with money is never replaced here: it stays, and is not named.
  if exists (
    select 1 from jsonb_array_elements(p_request -> 'replace') e
    where platform_private.json_int(e.value, 'allocated', 'invalid_request') <> 0
  ) then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_reason := platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true);
  if v_reason is not null then
    return jsonb_build_object('ok', false, 'reason', v_reason);
  end if;

  begin
    v_was := platform_private.line_price_rest(p_tenant_id, p_order_id, v_rental);
    perform platform_private.replace_charges(p_tenant_id, p_order_id, p_request -> 'replace', true, true);
    perform platform_private.store_charges(
      p_tenant_id, p_order_id, v_currency, p_request -> 'charges',
      platform_private.order_rental_ids(p_tenant_id, p_order_id),
      cardinality(platform_private.order_rental_ids(p_tenant_id, p_order_id)), true, v_kinds);
    -- This price and nothing else: every other bike, the deposit asked and the
    -- days this one is billed for come to what they were; for "This month" its
    -- other months too.
    v_now := platform_private.line_price_rest(p_tenant_id, p_order_id, v_rental);
    select coalesce(array_agg(m.key), '{}') into v_changed
    from jsonb_each(v_now -> 'months') m
    where m.value is distinct from v_was -> 'months' -> m.key;
    if v_now - 'months' is distinct from v_was - 'months'
      or (v_scope = 'month' and cardinality(v_changed) <> 1)
    then
      raise exception 'invalid_charge' using errcode = '22023';
    end if;
    -- "This month" is said of the month's line in force, at the list too: a
    -- price typed "From now on" stays in force after it.
    update platform.order_lines l set price_change_once = (v_scope = 'month')
    from platform.order_charges c
    where c.id = l.charge_id and c.status <> 'void'
      and l.tenant_id = p_tenant_id and l.order_id = p_order_id and l.rental_id = v_rental
      and l.kind in ('period', 'extra') and not platform_private.line_taken_back(l.id)
      and coalesce(l.period_start::text, '') || '/' || coalesce(l.period_end::text, '') = any (v_changed)
      and l.price_change_once is distinct from (v_scope = 'month');
    -- For History: the line's price beside its list price with the season.
    select l.amount, l.list_price + coalesce(l.season_total, 0) as list, pr.name into v_line
    from platform.order_lines l
    join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
    left join platform.products pr on pr.id = l.product_id and pr.tenant_id = p_tenant_id
    where l.tenant_id = p_tenant_id and l.order_id = p_order_id and l.rental_id = v_rental
      and l.kind in ('period', 'extra') and l.closed_at is null
      and not platform_private.line_taken_back(l.id)
    order by (l.created_at = now()) desc, l.period_start, l.id
    limit 1;
    perform platform_private.audit(
      p_tenant_id, 'bookings', p_order_id::text, 'change_line_price', null,
      jsonb_build_object(
        'rental_id', v_rental, 'scope', v_scope, 'each', v_each, 'per', p_request ->> 'per',
        'back_to_list', v_back, 'product_name', v_line.name,
        'percent_bp', case when v_line.list > 0
          then round((v_line.amount - v_line.list) * 10000.0 / v_line.list)::integer end,
        'replaced', p_request -> 'replace'));
  exception
    when sqlstate 'P0001' then
      return jsonb_build_object('ok', false, 'reason', sqlerrm);
  end;
  return platform_private.edit_answer(p_tenant_id, p_order_id);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;
revoke all on function platform.change_line_price(uuid, uuid, jsonb) from public, anon, service_role;
grant execute on function platform.change_line_price(uuid, uuid, jsonb) to authenticated;

-- What a price change must leave as it is: what every other rental (and what
-- names none) comes to and the prices typed on it, the deposit asked, and the
-- periods this rental is billed for. "months": what each of those comes to,
-- its VAT and its typed price.
create function platform_private.line_price_rest(p_tenant_id uuid, p_order_id uuid, p_rental_id uuid)
returns jsonb
language sql
stable
set search_path = ''
as $function$
  select jsonb_build_object(
    'others', (
      select jsonb_object_agg(x.rental, x.amount) from (
        select coalesce(l.rental_id::text, 'none') as rental, sum(l.amount) as amount
        from platform.order_lines l
        join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
        where l.tenant_id = p_tenant_id and l.order_id = p_order_id
          and l.rental_id is distinct from p_rental_id
        group by 1) x),
    'typed', (
      select jsonb_agg(jsonb_build_array(l.rental_id, l.kind, l.period_start, l.period_end,
          l.price_change_num, l.price_change_den)
        order by l.rental_id, l.kind, l.period_start, l.period_end, l.price_change_num, l.price_change_den)
      from platform.order_lines l
      join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id
        and l.rental_id is distinct from p_rental_id and l.price_change_num is not null
        and l.kind in ('period', 'extra') and not platform_private.line_taken_back(l.id)),
    'months', (
      select jsonb_object_agg(x.period, jsonb_build_array(x.amount, x.tax, x.typed)) from (
        select coalesce(l.period_start::text, '') || '/' || coalesce(l.period_end::text, '') as period,
          sum(l.amount) as amount, sum(l.tax_amount) as tax,
          string_agg(l.price_change_num || '/' || l.price_change_den, ',' order by l.id)
            filter (where l.kind in ('period', 'extra') and not platform_private.line_taken_back(l.id)) as typed
        from platform.order_lines l
        join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
        where l.tenant_id = p_tenant_id and l.order_id = p_order_id and l.rental_id = p_rental_id
        group by 1) x),
    'deposit', (
      select coalesce(sum(c.deposit), 0) from platform.order_charges c
      where c.tenant_id = p_tenant_id and c.order_id = p_order_id and c.status <> 'void'),
    'periods', (
      select jsonb_agg(jsonb_build_array(l.kind, l.product_id, l.period_start, l.period_end, l.quantity)
        order by l.period_start, l.period_end, l.kind, l.product_id)
      from platform.order_lines l
      join platform.order_charges c on c.id = l.charge_id and c.status <> 'void'
      where l.tenant_id = p_tenant_id and l.order_id = p_order_id and l.rental_id = p_rental_id
        and l.kind in ('period', 'extra') and not platform_private.line_taken_back(l.id)));
$function$;
revoke all on function platform_private.line_price_rest(uuid, uuid, uuid) from public, anon, authenticated, service_role;

-- 5. History -----------------------------------------------------------------------------------------
create or replace function platform.order_history(p_tenant_id uuid, p_order_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '6s'
AS $function$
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
          -- An extra charge typed by staff (20270101002950): its amount and
          -- which charge; "reason" above is its code, never the typed note.
          'amount', case when a.action in ('change_late_charge', 'add_staff_charge', 'void_staff_charge', 'set_deposit')
            then a.after -> 'amount' end,
          -- The deposit's pencil (the deposit rule): which choice, and above
          -- in "amount" what the order asks after it.
          'deposit_mode', case when a.action = 'set_deposit' then a.after ->> 'mode' end,
          'charge_id', case when a.action in ('add_staff_charge', 'void_staff_charge')
            then a.after -> 'charge_id' end,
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
          'percent_bp', case when a.action in ('price_change_kept', 'change_line_price')
            then a.after -> 'percent_bp' end,
          -- The pencil on a line: the price typed, for one day (hour, week,
          -- month), for which months, and whether it is the list's again.
          'product_name', case when a.action = 'change_line_price' then a.after ->> 'product_name' end,
          'each', case when a.action = 'change_line_price' then a.after -> 'each' end,
          'per', case when a.action = 'change_line_price' then a.after ->> 'per' end,
          'scope', case when a.action = 'change_line_price' then a.after ->> 'scope' end,
          'back_to_list', case when a.action = 'change_line_price' then a.after -> 'back_to_list' end,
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
          'add_staff_charge', 'void_staff_charge', 'set_deposit',
          'change_line_price',
          'expire', 'price_change_kept', 'price_change_dropped', 'price_change_restored')
        -- What store_charges() says of the same call is said by the pencil's own line.
        and not (a.action in ('price_change_kept', 'price_change_dropped') and exists (
          select 1 from platform.audit_events p
          where p.tenant_id = p_tenant_id and p.entity = 'bookings'
            and p.entity_id = p_order_id::text and p.action = 'change_line_price' and p.at = a.at))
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
        -- The pencil says its own; and a month written again at the price it
        -- had (another bike's change) is no new change.
        and not exists (
          select 1 from platform.audit_events p
          where p.tenant_id = p_tenant_id and p.entity = 'bookings'
            and p.entity_id = p_order_id::text and p.action = 'change_line_price' and p.at = l.created_at)
        and not exists (
          select 1 from platform.order_lines w
          where w.tenant_id = l.tenant_id and w.order_id = l.order_id and w.rental_id = l.rental_id
            and w.kind = l.kind and w.created_at < l.created_at
            and w.period_start is not distinct from l.period_start
            and w.period_end is not distinct from l.period_end
            and w.price_change_num = l.price_change_num and w.price_change_den = l.price_change_den)
      group by l.rental_id, l.created_at, l.override_by
    ) e), '[]'::jsonb));
end;
$function$;

-- End check ------------------------------------------------------------------------------------------
do $check$
declare
  v_bad text;
begin
  select string_agg(p.proname, ', ') into v_bad
  from saved_prices_before b
  join pg_proc p on p.oid = b.oid
  where (p.prosecdef, p.provolatile, p.proowner, p.proacl::text, p.proconfig)
    is distinct from (b.prosecdef, b.provolatile, b.proowner, b.acl, b.proconfig);
  if v_bad is not null or (select count(*) from saved_prices_before) <> 2 then
    raise exception 'saved-prices: owner, settings or rights moved: %', v_bad;
  end if;
  if has_function_privilege('anon', 'platform.change_line_price(uuid,uuid,jsonb)', 'execute')
    or has_function_privilege('service_role', 'platform.change_line_price(uuid,uuid,jsonb)', 'execute')
    or has_function_privilege('authenticated', 'platform_private.line_price_rest(uuid,uuid,uuid)', 'execute')
    or has_function_privilege('authenticated', 'platform_private.order_lines_once()', 'execute')
  then
    raise exception 'saved-prices: a new function has a right it should not have';
  end if;
  if (select count(*) from pg_trigger t
      where t.tgrelid = 'platform.order_lines'::regclass and t.tgname = 'order_lines_once' and t.tgenabled = 'O') <> 1 then
    raise exception 'saved-prices: the trigger is not on order_lines';
  end if;
end;
$check$;
