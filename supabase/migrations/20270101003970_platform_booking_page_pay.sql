-- Paying when booking on a shop's own page (card-hold-and-pay-when-booking.md,
-- part B; the page is 20270101003900's, the engine 20270101003950's).
--
--  1. platform.online_booking_settings: pay_now takes "share" and "all" too,
--     and pay_share_bp says how much a share is.
--     platform_private.booking_page_requests: what was asked with a booking,
--     and when its payment page was last looked at.
--  2. The small ones: has_payment_account(), booking_page_share(),
--     booking_page_to_pay(), booking_page_state(); and for Settings
--     platform.can_take_payments(), and for the orders list
--     platform.booking_page_full().
--  3. New bodies: booking_page_limits() and booking_page_dates() (both now ask
--     whether the page takes payment), booking_page_repeat(),
--     booking_page_read(), booking_page_order(), platform.save_online_booking().
--     Copied from 20270101003900 and held to it by the guard.
--  4. Three more doors in schema public, for our server alone, with the booking
--     secret, as 20270101003900's:
--       public.booking_page_standing(secret, shop, key)
--       public.stop_booking_page_payment(secret, shop, key)
--       public.booking_page_for_key(secret, shop, key)
--  5. The end check.
--
-- WHERE NOTHING IS PAID, nothing changes: a shop has "nothing" until it chooses.
--
-- WITH PAYMENT a booking is held for 45 minutes and not confirmed. Our server
-- opens a payment page for it; the books confirm it when the money is there
-- (platform_private.level_payment()), and it ends by itself when none comes.
-- What was asked for is kept with the request, so a setting changed meanwhile
-- changes no booking that is under way.
--
-- THE KEY the customer's browser made is what finds a booking here, for 24
-- hours. A booking's code finds nothing. An unknown key, another shop's and an
-- old one have the same answer. The shop is found also when its page was
-- switched off meanwhile: somebody may just be paying.
--
-- LOCKS (root CLAUDE.md, Lock order). booking_page_order() is as it was; the
-- order's row and its reservations', which it now also updates, are its own
-- new rows. confirm_hold(), for a share that rounds to nothing, asks for locks
-- this transaction has already. stop_booking_page_payment() takes the stock
-- locks of the order, then its units', then the order's row, reads the pages
-- under it, and only then calls cancel_reservation(), which asks for the same
-- again. No page's row is taken: whoever writes one of an order's pages, or a
-- payment, holds the order's row. booking_page_standing() takes one row of
-- booking_page_requests, with nothing in hand and nothing after it.
--
-- This migration's own locks: ACCESS EXCLUSIVE on the two tables, waited for at
-- most 3 seconds. Written once for Supabase and Neon.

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
      ('platform_private.booking_page_limits()', '90ebda46223f259c0bcf50dec307a2fb'),
      ('platform_private.booking_page_dates(timestamptz,timestamptz,text)', '1fbbe1f92c7c401d71d9a11c0db4701e'),
      ('platform_private.booking_page_repeat(uuid,uuid,bytea)', '1169e6dc21543cb24574f8b265e25be3'),
      ('platform_private.booking_page_read(uuid,uuid,text,jsonb)', '64cea16b64e4c5743bed20969ba3a775'),
      ('platform_private.booking_page_order(uuid,uuid,text,jsonb)', 'dc0137bd1af26aa7675003a7d7c35396'),
      ('platform.save_online_booking(uuid,jsonb)', 'c21a35c5c970b667c44d681fddb88459')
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

-- 1. The columns --------------------------------------------------------------------------------
alter table platform.online_booking_settings
  drop constraint online_booking_settings_pay_now_check;
alter table platform.online_booking_settings
  add constraint online_booking_settings_pay_now_check check (pay_now in ('nothing', 'share', 'all')),
  -- In hundredths of a percent, of everything on the order without the deposit.
  add column pay_share_bp integer,
  add constraint online_booking_settings_pay_share_check check (
    (pay_now = 'share') = (pay_share_bp is not null) and pay_share_bp between 100 and 9900);

alter table platform_private.booking_page_requests
  -- What was asked for when booking: 10000 is everything; null: nothing.
  add column share_bp integer constraint booking_page_requests_share_check check (
    share_bp between 100 and 10000),
  -- When the provider was last asked for the customer's screen.
  add column looked_at timestamptz;

-- 2. The small ones -----------------------------------------------------------------------------
create function platform_private.has_payment_account(p_tenant_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $function$
  select exists (
    select 1 from platform_private.payment_accounts a
    where a.tenant_id = p_tenant_id and a.ended_at is null);
$function$;

-- For Settings: whether "a percentage" and "everything" can be chosen.
create function platform.can_take_payments(p_tenant_id uuid)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $function$
begin
  if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('rules')) then
    raise exception 'only_owner_or_manager' using errcode = '42501';
  end if;
  return platform_private.has_payment_account(p_tenant_id);
end;
$function$;

-- What a customer of this shop's page pays when booking, in hundredths of a
-- percent of everything without the deposit; null: nothing.
create function platform_private.booking_page_share(p_tenant_id uuid)
returns integer
language sql
stable
set search_path = ''
as $function$
  select case s.pay_now when 'share' then s.pay_share_bp when 'all' then 10000 end
  from platform.online_booking_settings s where s.tenant_id = p_tenant_id;
$function$;

-- What our server needs to open the payment page. Never sent to a browser.
create function platform_private.booking_page_to_pay(
  p_tenant_id uuid, p_order_id uuid, p_share_bp integer)
returns jsonb
language sql
stable
set search_path = ''
as $function$
  select jsonb_build_object('tenant_id', o.tenant_id, 'order_id', o.id,
    'share_bp', p_share_bp, 'currency', o.currency)
  from platform.orders o where o.id = p_order_id and o.tenant_id = p_tenant_id;
$function$;

-- A page on which somebody can still pay, or may have paid, as far as we know.
create function platform_private.booking_page_open_payment(p_tenant_id uuid, p_order_id uuid)
returns setof platform_private.payment_pages
language sql
stable
set search_path = ''
as $function$
  select g.*
  from platform_private.payment_pages g
  where g.tenant_id = p_tenant_id and g.order_id = p_order_id
    and (g.state in ('awaiting_customer', 'processing')
      or g.state is null and g.never_opened_at is null)
  order by g.created_at desc, g.id
  limit 1;
$function$;

-- How a booking of the page stands for its customer:
--   booked     confirmed (paid, or nothing was to be paid);
--   changed    it stood, and the shop made something else of it since;
--   waiting    held, nothing was paid as far as we know, and it can be paid;
--   checking   the provider says that money is on its way: don't pay again;
--   asking     we don't know: the hold is over with the page open, or the
--              provider's answer couldn't be read;
--   not_paid   nothing was paid and nothing is booked;
--   too_late   the money came when the bike was no longer held;
--   canceled   it was paid and stood, and was canceled later.
create function platform_private.booking_page_state(p_tenant_id uuid, p_order_id uuid)
returns text
language sql
stable
set search_path = ''
as $function$
  select case
    when o.status = 'booked' then 'booked'
    when o.status not in ('new', 'canceled') then 'changed'
    when m.paid then case
      when m.late then 'too_late'
      when o.status = 'canceled' then 'canceled'
      else 'checking' end
    when g.id is not null then case
      when platform_private.payment_page_is_unread(g) then 'asking'
      when g.state = 'processing' then 'checking'
      when h.held then 'waiting'
      else 'asking' end
    when h.held and not m.over then 'waiting'
    else 'not_paid' end
  from platform.orders o
  cross join lateral (
    select o.status = 'new' and o.hold_expires_at > clock_timestamp() as held) h
  cross join lateral (
    select
      exists (select 1 from platform_private.payment_pages p
        where p.tenant_id = o.tenant_id and p.order_id = o.id and p.paid_ref is not null) as paid,
      exists (select 1 from platform_private.payment_pages p
        where p.tenant_id = o.tenant_id and p.order_id = o.id
          and p.state in ('expired', 'canceled', 'failed')) as over,
      exists (select 1 from platform.payment_red_lines l
        where l.tenant_id = o.tenant_id and l.order_id = o.id
          and l.what in ('paid_too_late', 'heard_too_late', 'order_canceled')) as late) m
  left join lateral platform_private.booking_page_open_payment(o.tenant_id, o.id) g on true
  where o.id = p_order_id and o.tenant_id = p_tenant_id;
$function$;

-- 3. The new bodies ------------------------------------------------------------------------------
-- THE NUMBERS. Where nothing is paid, bookings are counted; with payment, bikes
-- that are held and not paid.
drop function platform_private.booking_page_limits();
create function platform_private.booking_page_limits(p_paying boolean)
returns jsonb
language sql
immutable
set search_path = ''
as $function$
  select jsonb_build_object(
    'bikes', 2,
    'days', case when p_paying then 30 else 14 end,
    'months_ahead', 6,
    'open_per_phone', 2,
    'per_address_a_day', 5,
    'per_shop_a_day', 10,
    'held_per_phone', 1,
    'held_per_address', 3,
    'started_per_address_a_day', 10,
    'held_per_shop', 10,
    'hold_minutes', 45);
$function$;

-- The shop's bookings that are held and not paid. Held is held by the clock.
create function platform_private.booking_page_held(p_tenant_id uuid)
returns setof platform.orders
language sql
stable
set search_path = ''
as $function$
  select o.* from platform.orders o
  where o.tenant_id = p_tenant_id and o.channel = 'booking_page' and o.status = 'new'
    and o.hold_expires_at > clock_timestamp();
$function$;

-- For the orders list: how many unpaid bookings are held while the page takes
-- no more because of them; null as long as it does.
create function platform.booking_page_full(p_tenant_id uuid)
returns integer
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_held integer;
begin
  if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('orders')) then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if platform_private.booking_page_share(p_tenant_id) is null or not exists (
    select 1 from platform.online_booking_settings s where s.tenant_id = p_tenant_id and s.enabled)
  then
    return null;
  end if;
  select count(*) into v_held from platform_private.booking_page_held(p_tenant_id);
  return case when v_held
    >= (platform_private.booking_page_limits(true) ->> 'held_per_shop')::integer then v_held end;
end;
$function$;

-- As it was, with the longest rental for a page that takes payment or not.
drop function platform_private.booking_page_dates(timestamptz, timestamptz, text);
create function platform_private.booking_page_dates(
  p_starts_at timestamptz, p_ends_at timestamptz, p_time_zone text, p_paying boolean)
returns text
language sql
stable
set search_path = ''
as $function$
  select case
    when (p_ends_at at time zone p_time_zone)
      > (p_starts_at at time zone p_time_zone) + make_interval(days => (l.v ->> 'days')::integer)
      then 'too_long'
    when (p_starts_at at time zone p_time_zone)::date
      > ((now() at time zone p_time_zone) + make_interval(months => (l.v ->> 'months_ahead')::integer))::date
      then 'too_far'
  end
  from (select platform_private.booking_page_limits(p_paying) as v) l;
$function$;

-- The booking a key made here in the last day: {"code"}, with "pay" while it is
-- held and can be paid; {"look": true} when the customer's screen says how it
-- stands; {"ended": true} when nothing was paid and nothing is booked;
-- {"other": true} when the key was sent with other contents; or null.
create or replace function platform_private.booking_page_repeat(
  p_tenant_id uuid, p_key uuid, p_fingerprint bytea)
returns jsonb
language sql
stable
set search_path = ''
as $function$
  select case
    when r.fingerprint <> p_fingerprint then jsonb_build_object('other', true)
    when r.share_bp is null then jsonb_build_object('code', r.code)
    else (
      select case platform_private.booking_page_state(p_tenant_id, o.id)
        when 'waiting' then jsonb_build_object('code', r.code,
          'pay', platform_private.booking_page_to_pay(p_tenant_id, o.id, r.share_bp))
        when 'not_paid' then jsonb_build_object('ended', true)
        else jsonb_build_object('look', true) end
      from platform.orders o
      where o.tenant_id = p_tenant_id and o.idempotency_key = r.key) end
  from platform_private.booking_page_requests r
  where r.tenant_id = p_tenant_id and r.key = p_key;
$function$;

-- As it was, and what is paid when booking.
create or replace function platform_private.booking_page_read(
  p_tenant_id uuid, p_location_id uuid, p_time_zone text, p_ask jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_starts timestamptz;
  v_ends timestamptz;
  v_dates text;
  v_repeat jsonb;
  v_vehicles uuid[];
  v_extras uuid[];
  v_pricing jsonb;
  v_stock jsonb;
  v_share integer := platform_private.booking_page_share(p_tenant_id);
begin
  perform platform_private.booking_page_keys(p_ask, array['starts_at', 'ends_at', 'repeat']);
  v_starts := platform_private.json_time(p_ask, 'starts_at', 'bad_input');
  v_ends := platform_private.json_time(p_ask, 'ends_at', 'bad_input');
  if (v_starts is null) <> (v_ends is null) or v_ends <= v_starts then
    raise exception 'bad_input' using errcode = '22023';
  end if;
  if p_ask ? 'repeat' then
    perform platform_private.booking_page_keys(p_ask -> 'repeat', array['key', 'fingerprint']);
    v_repeat := platform_private.booking_page_repeat(
      p_tenant_id,
      platform_private.json_uuid(p_ask -> 'repeat', 'key', 'bad_input'),
      platform_private.booking_page_hash(p_ask -> 'repeat', 'fingerprint'));
  end if;

  select coalesce(array_agg(v.id order by v.ord), '{}') into v_vehicles
  from platform_private.booking_page_vehicles(p_tenant_id) v;
  v_pricing := platform.pricing_inputs(p_tenant_id, v_vehicles);
  select coalesce(array_agg(x.id), '{}') into v_extras
  from (
    select distinct (e.value ->> 'extra_product_id')::uuid as id
    from jsonb_array_elements(v_pricing -> 'extras') e(value)
    order by 1
    limit 100
  ) x;

  if v_starts is not null then
    v_dates := platform_private.booking_page_dates(v_starts, v_ends, p_time_zone, v_share is not null);
    if v_dates is null then
      v_stock := case when cardinality(v_vehicles) = 0 then '[]'::jsonb
        else platform.availability(p_tenant_id, (
          select jsonb_agg(jsonb_build_object(
            'product_id', i.id, 'location_id', p_location_id,
            'starts_at', v_starts, 'ends_at', v_ends))
          from unnest(v_vehicles || v_extras) i(id))) end;
    end if;
  end if;

  return jsonb_build_object(
    'ok', true,
    'shop', (
      select jsonb_build_object('name', t.name, 'currency', t.currency, 'locale', t.locale,
        'cancel_text', s.cancel_text)
        -- Only where something is asked: else the answer is the one there was.
        || case when v_share is null then '{}'::jsonb else jsonb_build_object('pay_share_bp', v_share) end
      from platform.tenants t
      join platform.online_booking_settings s on s.tenant_id = t.id
      where t.id = p_tenant_id),
    'place', (
      select jsonb_build_object('address', l.address, 'maps_url', l.maps_url, 'phone', l.phone,
        'whatsapp', l.whatsapp)
      from platform.locations l where l.id = p_location_id),
    -- What the page may say. The others are only ever met, never shown.
    'limits', (
      select jsonb_build_object('bikes', m.v -> 'bikes', 'days', m.v -> 'days',
        'months_ahead', m.v -> 'months_ahead')
      from (select platform_private.booking_page_limits(v_share is not null) as v) m),
    'vehicles', (
      select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name,
        'photo', h.version) order by v.ord), '[]'::jsonb)
      from platform_private.booking_page_vehicles(p_tenant_id) v
      left join platform.product_photos h on h.product_id = v.id),
    'extras', (
      select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'type', p.type,
        'damage_cover', p.damage_cover, 'asks_where_to', p.asks_where_to)
        order by p.sort_position, lower(p.name), p.id), '[]'::jsonb)
      from platform.products p where p.id = any (v_extras)),
    'inputs', case when cardinality(v_vehicles) > 0
      then platform.booking_inputs(p_tenant_id, p_location_id, v_vehicles || v_extras) end,
    'pricing', v_pricing,
    'rules', platform_private.shop_charge_rules(p_tenant_id),
    'dates', v_dates,
    'stock', v_stock,
    'repeat', v_repeat);
end;
$function$;

-- As it was, and with payment: held for 45 minutes instead of confirmed, the
-- limits of held bikes instead of bookings, and what our server needs to open
-- the payment page. "share_bp" is the share our server worked the customer's
-- price out with (left out: nothing). Another one by now, and nothing is booked.
create or replace function platform_private.booking_page_order(
  p_tenant_id uuid, p_location_id uuid, p_time_zone text, p_booking jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  -- The spaces of save_customer() (20261220000200).
  c_spaces constant text := E'\u0009-\u000d\u001c-\u001f\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000';
  -- What is paid when booking; null: nothing.
  v_share integer := platform_private.booking_page_share(p_tenant_id);
  v_shown bigint;
  v_limits jsonb := platform_private.booking_page_limits(v_share is not null);
  v_key uuid;
  v_fingerprint bytea;
  v_address bytea;
  v_repeat jsonb;
  -- The customer.
  v_customer jsonb := p_booking -> 'customer';
  v_field text;
  v_name text;
  v_phone text;
  v_email text;
  v_hotel text;
  v_language text;
  v_customer_id uuid;
  -- The lines.
  v_line jsonb;
  v_bike uuid;
  v_bikes integer := 0;
  v_starts timestamptz;
  v_ends timestamptz;
  v_product uuid;
  v_quantity bigint;
  v_extras jsonb;
  v_extra jsonb;
  v_seen uuid[] := '{}';
  v_dates text;
  v_answer jsonb;
  -- Whether today's limits for a booking that is paid at pickup are reached.
  v_full boolean;
  v_order_id uuid;
  v_currency text;
  v_unit numeric;
  v_until timestamptz;
begin
  -- 1. What was sent ------------------------------------------------------
  perform platform_private.booking_page_keys(
    p_booking, array['key', 'fingerprint', 'address', 'customer', 'lines', 'charges', 'share_bp']);
  if p_booking ? 'share_bp' then
    v_shown := platform_private.json_whole(p_booking, 'share_bp', 'bad_input');
  end if;
  v_key := platform_private.json_uuid(p_booking, 'key', 'bad_input');
  v_fingerprint := platform_private.booking_page_hash(p_booking, 'fingerprint');
  v_address := platform_private.booking_page_hash(p_booking, 'address');
  perform platform_private.booking_page_keys(
    v_customer, array['full_name', 'phone', 'email', 'local_address', 'language']);
  foreach v_field in array array['full_name', 'phone', 'email', 'local_address', 'language'] loop
    if jsonb_typeof(v_customer -> v_field) not in ('string', 'null') then
      raise exception 'bad_input' using errcode = '22023';
    end if;
  end loop;
  -- As save_customer() stores them; the phone with its country's code, always.
  v_name := btrim(v_customer ->> 'full_name');
  v_phone := btrim(v_customer ->> 'phone');
  v_phone := regexp_replace(
    v_phone, '^((\+|00)[' || c_spaces || ']*[1-9][0-9]{0,2})[' || c_spaces || ']*\(0\)', '\1');
  v_phone := regexp_replace(v_phone, '[' || c_spaces || '().-]', '', 'g');
  v_phone := regexp_replace(v_phone, '^00([1-9])', '+\1');
  v_email := btrim(v_customer ->> 'email');
  v_hotel := nullif(btrim(v_customer ->> 'local_address'), '');
  v_language := nullif(v_customer ->> 'language', '');
  if v_key is null
    or v_name is null or length(v_name) not between 1 and 200
    or v_phone is null or v_phone !~ '^\+[1-9][0-9]{6,14}$'
    or v_email is null or length(v_email) > 320
    or v_email !~ ('^[^@' || c_spaces || ']+@[^@' || c_spaces || ']+\.[^@' || c_spaces || ']+$')
    or length(v_hotel) > 500
    or v_language !~ '^[a-z]{2}$'
    or jsonb_typeof(p_booking -> 'lines') is distinct from 'array'
    or jsonb_array_length(p_booking -> 'lines') not between 1 and 50
    or jsonb_typeof(p_booking -> 'charges') is distinct from 'array'
  then
    raise exception 'bad_input' using errcode = '22023';
  end if;

  -- 2. One at a time in this shop, and the same request first --------------
  perform pg_advisory_xact_lock(x'1a04'::integer, hashtext(p_tenant_id::text));
  v_repeat := platform_private.booking_page_repeat(p_tenant_id, v_key, v_fingerprint);
  if v_repeat ? 'code' then
    return jsonb_build_object('ok', true, 'repeat', true) || v_repeat;
  elsif v_repeat ? 'look' or v_repeat ? 'ended' then
    -- It moved on between the two questions: sent again, the first one says how.
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  elsif v_repeat is not null then
    return jsonb_build_object('ok', false, 'reason', 'other_contents');
  end if;
  if v_shown is distinct from v_share then
    return jsonb_build_object('ok', false, 'reason', 'share_changed');
  end if;

  -- 3. Bikes of one model, and extras of that model, for one time ----------
  for v_line in select e.value from jsonb_array_elements(p_booking -> 'lines') e(value) loop
    perform platform_private.booking_page_keys(
      v_line, array['product_id', 'location_id', 'starts_at', 'ends_at', 'quantity', 'parent']);
    v_product := platform_private.json_uuid(v_line, 'product_id', 'bad_input');
    v_quantity := platform_private.json_whole(v_line, 'quantity', 'bad_input');
    if v_bike is null then
      v_bike := v_product;
      v_starts := platform_private.json_time(v_line, 'starts_at', 'bad_input');
      v_ends := platform_private.json_time(v_line, 'ends_at', 'bad_input');
      if v_bike is null or v_starts is null or v_ends is null or v_ends <= v_starts then
        raise exception 'bad_input' using errcode = '22023';
      end if;
      if not exists (
        select 1 from platform_private.booking_page_vehicles(p_tenant_id) v where v.id = v_bike)
      then
        return jsonb_build_object('ok', false, 'reason', 'not_online');
      end if;
      v_extras := platform.pricing_inputs(p_tenant_id, array[v_bike]) -> 'extras';
    end if;
    if platform_private.json_uuid(v_line, 'location_id', 'bad_input') is distinct from p_location_id
      or platform_private.json_time(v_line, 'starts_at', 'bad_input') is distinct from v_starts
      or platform_private.json_time(v_line, 'ends_at', 'bad_input') is distinct from v_ends
    then
      return jsonb_build_object('ok', false, 'reason', 'not_online');
    end if;
    if v_line ? 'parent' then
      -- An extra: once, offered with this bike, no more than the shop allows
      -- with each. (That it goes with an earlier bike is reserve_core()'s.)
      select e.value into v_extra
      from jsonb_array_elements(v_extras) e(value)
      where (e.value ->> 'extra_product_id')::uuid = v_product;
      if not found or v_product = any (v_seen) or v_quantity is null or v_quantity < 1
        or v_quantity > (v_extra ->> 'max_quantity')::bigint * v_bikes
      then
        return jsonb_build_object('ok', false, 'reason', 'not_online');
      end if;
      v_seen := v_seen || v_product;
    else
      if v_product is distinct from v_bike or v_quantity is distinct from 1 then
        return jsonb_build_object('ok', false, 'reason', 'not_online');
      end if;
      v_bikes := v_bikes + 1;
    end if;
  end loop;
  if v_bikes > (v_limits ->> 'bikes')::integer then
    return jsonb_build_object('ok', false, 'reason', 'too_many');
  end if;
  v_dates := platform_private.booking_page_dates(v_starts, v_ends, p_time_zone, v_share is not null);
  if v_dates is not null then
    return jsonb_build_object('ok', false, 'reason', v_dates);
  end if;

  -- 4. The limits, counted under the page's lock ---------------------------
  v_full := (select count(*) >= (v_limits ->> 'per_shop_a_day')::integer
        or count(*) filter (where r.address_hash = v_address)
          >= (v_limits ->> 'per_address_a_day')::integer
      from platform_private.booking_page_requests r
      where r.tenant_id = p_tenant_id and r.created_at >= now() - interval '24 hours')
    -- Open: something of it still waits to be picked up.
    or (select count(*) >= (v_limits ->> 'open_per_phone')::integer
      from platform.customers c
      join platform.orders o on o.tenant_id = c.tenant_id and o.customer_id = c.id
      where c.tenant_id = p_tenant_id and c.phone = v_phone and o.channel = 'booking_page'
        and exists (select 1 from platform.reservations r
          where r.tenant_id = o.tenant_id and r.booking_id = o.id and r.state in ('held', 'reserved')));
  -- With payment, bikes held and not paid are counted instead: a booking that
  -- is paid takes nobody's place.
  if v_share is null and v_full or v_share is not null and (
    (select count(*) >= (v_limits ->> 'held_per_shop')::integer
        or count(*) filter (where c.phone = v_phone) >= (v_limits ->> 'held_per_phone')::integer
        or count(*) filter (where r.address_hash = v_address)
          >= (v_limits ->> 'held_per_address')::integer
      from platform_private.booking_page_held(p_tenant_id) o
      left join platform.customers c on c.tenant_id = o.tenant_id and c.id = o.customer_id
      left join platform_private.booking_page_requests r
        on r.tenant_id = o.tenant_id and r.key = o.idempotency_key)
    or (select count(*) >= (v_limits ->> 'started_per_address_a_day')::integer
      from platform_private.booking_page_requests r
      where r.tenant_id = p_tenant_id and r.address_hash = v_address
        and r.created_at >= now() - interval '24 hours'))
  then
    return jsonb_build_object('ok', false, 'reason', 'limit');
  end if;
  -- Nobody could pay: then no bike is held for it.
  if v_share is not null and not platform_private.has_payment_account(p_tenant_id) then
    return jsonb_build_object('ok', false, 'reason', 'no_payments');
  end if;

  -- 5. The stock's locks, then the customer and the order, or neither ------
  perform platform_private.lock_products_stock(
    v_bike || v_seen, array_fill(p_location_id, array[1 + cardinality(v_seen)]));
  begin
    insert into platform.customers (tenant_id, full_name, phone, email, local_address, language)
    values (p_tenant_id, v_name, v_phone, v_email, v_hotel, v_language)
    returning id into v_customer_id;
    v_answer := platform.create_order(p_tenant_id, jsonb_build_object(
      'channel', 'booking_page',
      'mode', 'instant',
      'action', case when v_share is null then 'reserve' else 'hold' end,
      'customer_id', v_customer_id,
      'idempotency_key', v_key,
      'lines', p_booking -> 'lines',
      'charges', p_booking -> 'charges'));
    -- A key from before the day this table remembers: that order stands, and
    -- this customer must not.
    if v_answer ? 'repeat' then
      v_answer := '{"ok": false, "reason": "other_contents"}'::jsonb;
    end if;
    if not (v_answer ->> 'ok')::boolean then
      raise exception 'booking_page_undo' using errcode = 'MWBP1';
    end if;
    if v_share is not null then
      v_order_id := (v_answer ->> 'order_id')::uuid;
      select o.currency into v_currency from platform.orders o where o.id = v_order_id;
      v_unit := 10::numeric ^ platform_private.currency_exponent(v_currency);
      -- As open_payment_page() rounds it. A share of less than half a unit is
      -- nothing to pay: confirmed at once, as where nothing is ever paid, and
      -- within the same limits.
      if (select round(coalesce(sum(m.total), 0) * v_share / 10000 / v_unit) < 1
        from platform_private.order_charge_money(p_tenant_id, v_order_id) m
        where m.status <> 'void')
      then
        v_share := null;
        if v_full then
          v_answer := '{"ok": false, "reason": "limit"}'::jsonb;
          raise exception 'booking_page_undo' using errcode = 'MWBP1';
        end if;
        if not (platform_private.confirm_hold(p_tenant_id, v_order_id) ->> 'ok')::boolean then
          v_answer := '{"ok": false, "reason": "try_again"}'::jsonb;
          raise exception 'booking_page_undo' using errcode = 'MWBP1';
        end if;
      else
        -- 45 minutes, whatever the shop's own holds last: a payment page is
        -- open for 31 and the hold must outlast it by ten. The end stands in
        -- these two places and nowhere else (a block has no time of its own),
        -- and this transaction made both rows.
        v_until := clock_timestamp()
          + make_interval(mins => (v_limits ->> 'hold_minutes')::integer);
        update platform.orders o set hold_expires_at = v_until where o.id = v_order_id;
        update platform.reservations r set hold_expires_at = v_until
        where r.tenant_id = p_tenant_id and r.booking_id = v_order_id and r.state = 'held';
      end if;
    end if;
  exception
    when sqlstate 'MWBP1' then
      return jsonb_build_object('ok', false, 'reason', v_answer ->> 'reason');
  end;
  insert into platform_private.booking_page_requests
    (tenant_id, key, fingerprint, address_hash, code, share_bp)
  values (p_tenant_id, v_key, v_fingerprint, v_address, v_answer ->> 'code', v_share);
  perform platform_private.forget_booking_page_requests();
  return jsonb_build_object('ok', true, 'code', v_answer ->> 'code')
    || case when v_share is null then '{}'::jsonb else jsonb_build_object(
      'pay', platform_private.booking_page_to_pay(p_tenant_id, v_order_id, v_share)) end;
end;
$function$;

-- As it was, and "pay_now" takes "share" (with "pay_share_bp") and "all": only
-- in a shop that has a payment account.
create or replace function platform.save_online_booking(p_tenant_id uuid, p_settings jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_key text;
  v_notice jsonb;
  v_places jsonb := '[]'::jsonb;
  v_row platform.online_booking_settings%rowtype;
  v_pay text := p_settings ->> 'pay_now';
  v_share bigint;
begin
  if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('rules')) then
    raise exception 'only_owner_or_manager' using errcode = '42501';
  end if;
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    raise exception 'invalid_settings' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_settings) loop
    if v_key not in ('enabled', 'pay_now', 'pay_share_bp', 'cancel_text', 'time_between_minutes', 'notices') then
      raise exception 'invalid_settings' using errcode = '22023';
    end if;
  end loop;
  if (p_settings ? 'enabled' and jsonb_typeof(p_settings -> 'enabled') <> 'boolean')
    or (p_settings ? 'pay_now' and (jsonb_typeof(p_settings -> 'pay_now') <> 'string'
      or v_pay not in ('nothing', 'share', 'all')))
    -- A percentage goes with "a percentage", and with nothing else.
    or (p_settings ? 'pay_share_bp') <> (v_pay is not distinct from 'share')
    or (p_settings ? 'cancel_text' and jsonb_typeof(p_settings -> 'cancel_text') not in ('string', 'null'))
    or length(btrim(p_settings ->> 'cancel_text')) > 1000
    or (p_settings ? 'notices' and jsonb_typeof(p_settings -> 'notices') <> 'array')
  then
    raise exception 'invalid_settings' using errcode = '22023';
  end if;
  if p_settings ? 'pay_share_bp' then
    v_share := platform_private.json_whole(p_settings, 'pay_share_bp', 'invalid_settings');
    if v_share is null or v_share not between 100 and 9900 then
      raise exception 'invalid_settings' using errcode = '22023';
    end if;
  end if;
  if v_pay in ('share', 'all') and not platform_private.has_payment_account(p_tenant_id) then
    raise exception 'no_payment_account' using errcode = 'P0001';
  end if;
  if p_settings ? 'notices' then
    for v_notice in select e.value from jsonb_array_elements(p_settings -> 'notices') e(value) loop
      if jsonb_typeof(v_notice) <> 'object' or not (v_notice ? 'id' and v_notice ? 'hours')
        or (select count(*) from jsonb_object_keys(v_notice)) <> 2
      then
        raise exception 'invalid_settings' using errcode = '22023';
      end if;
      v_places := v_places || jsonb_build_object(
        'id', v_notice -> 'id', 'min_notice_hours', v_notice -> 'hours');
    end loop;
  end if;
  -- Where these two have always been, by their one writer and its checks.
  perform platform.save_booking_rules(p_tenant_id,
    case when p_settings ? 'time_between_minutes' then jsonb_build_object('shop',
      jsonb_build_object('buffer_after_minutes', p_settings -> 'time_between_minutes'))
      else '{}'::jsonb end
    || case when jsonb_array_length(v_places) > 0
      then jsonb_build_object('locations', v_places) else '{}'::jsonb end);

  insert into platform.online_booking_settings as s (tenant_id, enabled, cancel_text, pay_now, pay_share_bp)
  values (p_tenant_id, coalesce((p_settings ->> 'enabled')::boolean, false),
    nullif(btrim(p_settings ->> 'cancel_text'), ''), coalesce(v_pay, 'nothing'), v_share)
  on conflict (tenant_id) do update
  set enabled = case when p_settings ? 'enabled' then excluded.enabled else s.enabled end,
      cancel_text = case when p_settings ? 'cancel_text'
        then excluded.cancel_text else s.cancel_text end,
      pay_now = case when p_settings ? 'pay_now' then excluded.pay_now else s.pay_now end,
      pay_share_bp = case when p_settings ? 'pay_now'
        then excluded.pay_share_bp else s.pay_share_bp end
  returning * into v_row;

  -- Confirmed at once is only safe with both. A typed 0 is an answer.
  if v_row.enabled and (
    (select t.buffer_after_minutes is null from platform.tenants t where t.id = p_tenant_id)
    or exists (select 1 from platform.locations l
      where l.tenant_id = p_tenant_id and l.is_default and l.min_notice_hours is null))
  then
    raise exception 'time_between_and_notice_needed' using errcode = 'P0001';
  end if;
  return jsonb_build_object('enabled', v_row.enabled, 'pay_now', v_row.pay_now,
    'pay_share_bp', v_row.pay_share_bp,
    'cancel_text', v_row.cancel_text);
end;
$function$;

revoke all on function platform_private.has_payment_account(uuid)
  from public, anon, authenticated, service_role;
revoke all on function platform.can_take_payments(uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.can_take_payments(uuid) to authenticated;
revoke all on function platform_private.booking_page_share(uuid)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.booking_page_to_pay(uuid, uuid, integer)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.booking_page_open_payment(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.booking_page_state(uuid, uuid)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.booking_page_limits(boolean)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.booking_page_held(uuid)
  from public, anon, authenticated, service_role;
revoke all on function platform.booking_page_full(uuid)
  from public, anon, authenticated, service_role;
grant execute on function platform.booking_page_full(uuid) to authenticated;
revoke all on function platform_private.booking_page_dates(timestamptz, timestamptz, text, boolean)
  from public, anon, authenticated, service_role;

-- 4. The doors ----------------------------------------------------------------------------------
-- The order a key made in the last 24 hours, or nothing.
create function platform_private.booking_page_by_key(p_shop text, p_key uuid)
returns table (tenant_id uuid, order_id uuid, code text, share_bp integer)
language sql
stable
set search_path = ''
as $function$
  select o.tenant_id, o.id, r.code, r.share_bp
  from platform.tenants t
  join platform_private.booking_page_requests r on r.tenant_id = t.id and r.key = p_key
    and r.created_at >= now() - interval '24 hours'
  join platform.orders o on o.tenant_id = t.id and o.idempotency_key = r.key
    and o.channel = 'booking_page'
  where t.slug = p_shop;
$function$;
revoke all on function platform_private.booking_page_by_key(text, uuid)
  from public, anon, authenticated, service_role;

-- The customer's screen after paying: how the booking with this key stands.
-- { ok, state, code, paid } and for one that is booked its bike, how many, the
-- shop's own from and to, total and deposit. "look": the payment page to ask
-- the provider about. It is given once in ten seconds for one key, to one of
-- all who ask, so that nobody can have the provider asked faster than that.
-- "waiting" is said only when the provider has answered since it was last asked
-- here; until then it is "asking". With it comes "pay", what our server needs
-- to send the customer to the payment page again.
create function public.booking_page_standing(p_secret text, p_shop text, p_key uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_found record;
  v_state text;
  v_money jsonb;
  v_look uuid;
  v_heard timestamptz;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_booking_secret(p_secret);
  select * into v_found from platform_private.booking_page_by_key(p_shop, p_key);
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  v_state := platform_private.booking_page_state(v_found.tenant_id, v_found.order_id);
  -- Nothing was ever asked for, so "not paid" would say nothing.
  if v_state = 'not_paid' and v_found.share_bp is null then
    v_state := 'canceled';
  end if;
  if v_state in ('waiting', 'checking', 'asking') then
    select g.id, greatest(g.asked_at, g.looked_at) into v_look, v_heard
    from platform_private.booking_page_open_payment(v_found.tenant_id, v_found.order_id) g;
    if v_look is not null then
      update platform_private.booking_page_requests r set looked_at = clock_timestamp()
      where r.tenant_id = v_found.tenant_id and r.key = p_key
        and (r.looked_at is null or r.looked_at <= clock_timestamp() - interval '10 seconds');
      if not found then
        v_look := null;
      end if;
      if v_state = 'waiting' and exists (
        select 1 from platform_private.booking_page_requests r
        where r.tenant_id = v_found.tenant_id and r.key = p_key
          and r.looked_at > coalesce(v_heard, '-infinity'))
      then
        v_state := 'asking';
      end if;
    end if;
  end if;
  if v_state <> 'booked' then
    return jsonb_strip_nulls(jsonb_build_object('ok', true, 'state', v_state, 'code', v_found.code,
      -- What arrived, also when it was given back since.
      'paid', (select coalesce(sum(p.amount), 0)::text from platform.payments p
        where p.tenant_id = v_found.tenant_id and p.order_id = v_found.order_id
          and p.kind = 'payment'),
      'look', v_look,
      'pay', case when v_state = 'waiting' then platform_private.booking_page_to_pay(
        v_found.tenant_id, v_found.order_id, v_found.share_bp) end));
  end if;
  v_money := platform_private.order_money_core(v_found.tenant_id, v_found.order_id);
  return (
    select jsonb_build_object('ok', true, 'state', v_state, 'code', v_found.code,
      'bike', min(p.name), 'bikes', count(*),
      'from', to_char(min(n.starts_at at time zone l.timezone), 'YYYY-MM-DD"T"HH24:MI'),
      'to', to_char(max(n.ends_at at time zone l.timezone), 'YYYY-MM-DD"T"HH24:MI'),
      'total', (select coalesce(sum(m.total), 0)::text
        from platform_private.order_charge_money(v_found.tenant_id, v_found.order_id) m
        where m.status <> 'void'),
      'paid', v_money ->> 'paid',
      'deposit', v_money ->> 'deposit_due')
    from platform.rentals n
    join platform.products p on p.id = n.product_id and p.type = 'vehicle'
    join platform.locations l on l.id = n.location_id
    where n.tenant_id = v_found.tenant_id and n.order_id = v_found.order_id
      and n.status <> 'canceled');
end;
$function$;

-- "Back", and a second try: lets go of a booking that is held and not paid, and
-- its bike is free. Our server closes the payment page at the provider first;
-- while one is open here, nothing is let go.
-- { ok } (also when it had ended already), or { ok: false, reason }:
--   open       this page ("page_id") must be closed first;
--   checking   the bank is at it;
--   paid       it is paid, or it is a booking that stands;
--   not_found, try_again.
create function public.stop_booking_page_payment(p_secret text, p_shop text, p_key uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_found record;
  v_locked uuid[];
  v_status text;
  v_page platform_private.payment_pages%rowtype;
  v_claims text := current_setting('request.jwt.claims', true);
  v_answer jsonb;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_booking_secret(p_secret);
  select * into v_found from platform_private.booking_page_by_key(p_shop, p_key);
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;

  -- The locks cancel_reservation() takes before the order's row, so that what
  -- is read under that row still stands when it cancels.
  v_locked := platform_private.lock_order_stock(
    v_found.tenant_id, v_found.order_id, '{}', '{}', '{}');
  if v_locked is null then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  perform platform_private.lock_units(array(
    select b.unit_id from platform.unit_blocks b where b.reservation_id = any (v_locked)));
  select o.status into v_status from platform.orders o
  where o.id = v_found.order_id for no key update;

  if v_status not in ('new', 'canceled') or exists (
    select 1 from platform_private.payment_pages g
    where g.tenant_id = v_found.tenant_id and g.order_id = v_found.order_id
      and (g.paid_ref is not null or g.state = 'paid'))
  then
    return jsonb_build_object('ok', false, 'reason', 'paid');
  end if;
  select * into v_page
  from platform_private.booking_page_open_payment(v_found.tenant_id, v_found.order_id);
  if found then
    if v_page.state = 'processing' or platform_private.payment_page_is_unread(v_page) then
      return jsonb_build_object('ok', false, 'reason', 'checking');
    end if;
    return jsonb_build_object('ok', false, 'reason', 'open', 'page_id', v_page.id);
  end if;
  if v_status = 'canceled' then
    return jsonb_build_object('ok', true);
  end if;

  -- WHO IS CALLING, as 20270101003900's doors.
  perform set_config('request.jwt.claims', '{"role": "service_role"}', true);
  v_answer := platform_private.cancel_reservation(
    v_found.tenant_id, v_found.order_id, null, 'customer', 'customer_request');
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  if not (v_answer ->> 'ok')::boolean then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
  end if;
  return jsonb_build_object('ok', true);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again');
end;
$function$;

-- The shop's name, currency and place for who has a booking's key: the page
-- shows how that booking stands also when the shop has switched it off.
create function public.booking_page_for_key(p_secret text, p_shop text, p_key uuid)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_booking_secret(p_secret);
  return coalesce((
    select jsonb_build_object('ok', true,
      'shop', jsonb_build_object('name', t.name, 'currency', t.currency),
      -- As booking_page_read() says it.
      'place', jsonb_build_object('address', l.address, 'maps_url', l.maps_url, 'phone', l.phone,
        'whatsapp', l.whatsapp))
    from platform_private.booking_page_by_key(p_shop, p_key) k
    join platform.tenants t on t.id = k.tenant_id
    join platform.locations l on l.tenant_id = t.id and l.is_default),
    '{"ok": false, "reason": "not_found"}'::jsonb);
end;
$function$;

revoke all on function public.booking_page_for_key(text, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.booking_page_for_key(text, text, uuid) to anon;
revoke all on function public.booking_page_standing(text, text, uuid)
  from public, anon, authenticated, service_role;
revoke all on function public.stop_booking_page_payment(text, text, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.booking_page_standing(text, text, uuid) to anon;
grant execute on function public.stop_booking_page_payment(text, text, uuid) to anon;

-- 5. End check ----------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  for v in
    select * from (values
      ('platform_private.booking_page_requests', 0, array[]::text[]),
      ('platform.online_booking_settings', 1,
        array['authenticated SELECT', 'service_role SELECT'])
    ) as t(name, policies, grants)
  loop
    if not (select c.relrowsecurity from pg_class c where c.oid = v.name::regclass)
      or (select count(*) from pg_policy p where p.polrelid = v.name::regclass) <> v.policies
      or coalesce((
        select array_agg(a.grantee::regrole::text || ' ' || a.privilege_type
          order by a.grantee::regrole::text, a.privilege_type)
        from pg_class c, aclexplode(c.relacl) a
        where c.oid = v.name::regclass and a.grantee <> c.relowner), array[]::text[]) <> v.grants
    then
      raise exception '%: row security off, the wrong number of policies, or a grant it should not have',
        v.name;
    end if;
  end loop;

  if to_regprocedure('platform_private.booking_page_limits()') is not null
    or to_regprocedure('platform_private.booking_page_dates(timestamptz,timestamptz,text)') is not null
  then
    raise exception 'the limits or the dates of before are still there';
  end if;
  for v in
    select * from (values
      ('platform_private.has_payment_account(uuid)', false, 's', false, array[]::text[]),
      ('platform.can_take_payments(uuid)', true, 's', false, array['authenticated']),
      ('platform_private.booking_page_share(uuid)', false, 's', false, array[]::text[]),
      ('platform_private.booking_page_to_pay(uuid,uuid,integer)', false, 's', false, array[]::text[]),
      ('platform_private.booking_page_open_payment(uuid,uuid)', false, 's', false, array[]::text[]),
      ('platform_private.booking_page_state(uuid,uuid)', false, 's', false, array[]::text[]),
      ('platform_private.booking_page_held(uuid)', false, 's', false, array[]::text[]),
      ('platform.booking_page_full(uuid)', true, 's', false, array['authenticated']),
      ('platform_private.booking_page_limits(boolean)', false, 'i', false, array[]::text[]),
      ('platform_private.booking_page_dates(timestamptz,timestamptz,text,boolean)', false, 's', false,
        array[]::text[]),
      ('platform_private.booking_page_repeat(uuid,uuid,bytea)', false, 's', false, array[]::text[]),
      ('platform_private.booking_page_read(uuid,uuid,text,jsonb)', true, 'v', true, array[]::text[]),
      ('platform_private.booking_page_order(uuid,uuid,text,jsonb)', true, 'v', true, array[]::text[]),
      ('platform_private.booking_page_by_key(text,uuid)', false, 's', false, array[]::text[]),
      ('platform.save_online_booking(uuid,jsonb)', true, 'v', true, array['authenticated']),
      ('public.show_booking_page(text,text,jsonb)', true, 'v', true, array['anon']),
      ('public.book_from_page(text,text,jsonb)', true, 'v', true, array['anon']),
      ('public.booking_page_for_key(text,text,uuid)', true, 'v', true, array['anon']),
      ('public.booking_page_standing(text,text,uuid)', true, 'v', true, array['anon']),
      ('public.stop_booking_page_payment(text,text,uuid)', true, 'v', true, array['anon'])
    ) as t(name, definer, volatility, waits, grantees)
  loop
    if to_regprocedure(v.name) is null or not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.prosecdef = v.definer
        and p.provolatile::text = v.volatility
        and p.proowner = (select r.oid from pg_roles r where r.rolname = current_user)
        and (select array_agg(c order by c) from unnest(p.proconfig) c)
          = case when v.waits then array['lock_timeout=6s', 'search_path=""']
            else array['search_path=""'] end
        and p.proacl is not null
        and coalesce((
          select array_agg(distinct a.grantee::regrole::text order by a.grantee::regrole::text)
          from aclexplode(p.proacl) a
          where a.grantee <> p.proowner), array[]::text[]) = v.grantees
    ) then
      raise exception '%: missing, not pinned, or executable by someone it should not be', v.name;
    end if;
  end loop;
end
$check$;
