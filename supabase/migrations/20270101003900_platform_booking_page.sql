-- The shop's own booking page, /book/<shop> (online-booking.md, revision 2,
-- part 3): its settings, its two doors, and what stands behind them. In this
-- part nothing is paid: a booking is confirmed at once.
--
--  1. platform_private.server_secrets takes one more name, 'booking', and
--     platform_private.require_booking_secret() checks it.
--  2. No shop can have the address "book".
--  3. platform.online_booking_settings: on or off, what is paid now, the
--     shop's own words for canceling. Written by platform.save_online_booking()
--     alone, which also saves the time between and the notice where they have
--     always been (the shop's row, its places' rows), in the same save.
--  4. platform_private.booking_page_requests: what the page booked in the last
--     day, for a repeat and for the limits.
--  5. What may be booked on the page, each rule in one place, asked by what
--     the page shows and by what it books: booking_page_limits(),
--     booking_page_shop(), booking_page_vehicles(), booking_page_dates().
--     Whether a bike is free is asked of availability() and reserve_core(),
--     which have had one rule since 20270101003640.
--  6. The two behind the doors: booking_page_read() and booking_page_order().
--  7. The doors in schema public, for our server alone:
--       public.show_booking_page(secret, shop, ask)
--       public.book_from_page(secret, shop, booking)
--  8. The end check.
--
-- No function that was there before is created again.
--
-- THE DOORS stand as file storage's (20270101003600) and the payment books'
-- (20270101003760): granted to anon alone, refuse a read-only transaction
-- first (25006: a GET can't carry a secret), then check the secret, and answer
-- every failure of it alike (42501, booking_not_allowed). The shop is found by
-- the page's address, and nothing else the caller sends names one.
--
-- WHO IS CALLING. booking_inputs(), availability() and create_order() take a
-- member of the shop or the service role. The platform's site has no service
-- role key. So a door that has checked the secret and found the shop sets
-- request.jwt.claims to the service role around its one inner call and puts it
-- back; an error undoes it with everything else the call did.
--
-- WHAT GETS OUT. To our server: how many are free (which the page never
-- passes on), prices, the shop's own details. No customer, no order's number
-- or id: a booking is answered with its code. An unknown shop, a page that is
-- off and one with no time between or notice have the same answer. No error
-- repeats what was typed.
--
-- LOCKS (root CLAUDE.md, Lock order). booking_page_order() takes the page's
-- own advisory lock first (namespace 1a04, one per shop), with nothing in
-- hand: bookings of one shop's page take turns, so a repeat sees the first and
-- the limits are counted right. Nothing else takes that lock. Then the
-- product-and-location locks through lock_products_stock(), BEFORE the new
-- customer's row, so that no advisory lock of class 1 is asked for with a row
-- in hand; create_order() asks for them again and has them. Then the insert of
-- the customer, which nobody else can wait for, and create_order(). Last its
-- own row of booking_page_requests, and the old ones, skip locked.
-- save_online_booking() takes what save_booking_rules() takes, then its row.
--
-- This migration's own locks: SHARE ROW EXCLUSIVE and then ACCESS EXCLUSIVE on
-- platform.tenants (one more check), taken up front, waited for at most 3
-- seconds. Written once for Supabase and Neon.

do $$
begin
  perform set_config('lock_timeout', '3s', true);
  lock table platform.tenants in access exclusive mode;
end
$$;

-- 1. The secret ---------------------------------------------------------------------------------
alter table platform_private.server_secrets drop constraint server_secrets_name_check;
alter table platform_private.server_secrets add constraint server_secrets_name_check
  check (name in ('files', 'payments', 'booking'));

comment on table platform_private.server_secrets is
  'The SHA-256 of each secret the platform''s server proves itself with; the secret itself is only in the site''s environment. Two slots, for the days a secret is being changed. Written by hand (the runbook''s command), read only by platform_private.require_files_secret(), require_payments_secret() and require_booking_secret(), each its own name.';

-- Nothing, or 42501 booking_not_allowed: always that, whatever was wrong.
create function platform_private.require_booking_secret(p_secret text)
returns void
language plpgsql
stable
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
begin
  if p_secret is not null
    and p_secret ~ '^[0-9a-f]{64}$'
    and exists (
      select 1
      from platform_private.server_secrets s
      where s.name = 'booking'
        and s.secret_hash = extensions.digest(p_secret, 'sha256'))
  then
    return;
  end if;
  raise exception 'booking_not_allowed' using errcode = '42501';
end;
$function$;
revoke all on function platform_private.require_booking_secret(text)
  from public, anon, authenticated, service_role;

-- 2. "book" is no shop's address -----------------------------------------------------------------
alter table platform.tenants
  add constraint tenants_slug_reserved_check check (slug <> 'book');

-- 3. The settings -------------------------------------------------------------------------------
create table platform.online_booking_settings (
  tenant_id uuid primary key references platform.tenants (id) on delete cascade,
  -- Off at first.
  enabled boolean not null default false,
  -- What a customer pays when booking. Only "nothing" until the page can take
  -- a payment; whether a real shop may choose it is the site's setting.
  pay_now text not null default 'nothing'
    constraint online_booking_settings_pay_now_check check (pay_now in ('nothing')),
  -- The shop's own words, shown above the button. Nothing is worked out from it.
  cancel_text text constraint online_booking_settings_cancel_text_check check (
    cancel_text = btrim(cancel_text) and length(cancel_text) between 1 and 1000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
comment on table platform.online_booking_settings is
  'A shop''s booking page (/book/<shop>): on or off, what is paid when booking, the shop''s words for canceling. The time between is platform.tenants.buffer_after_minutes, the notice platform.locations.min_notice_hours. Written only by platform.save_online_booking().';

create trigger online_booking_settings_updated_at
before update on platform.online_booking_settings
for each row execute function public.set_updated_at();
create trigger online_booking_settings_audit
after insert or update or delete on platform.online_booking_settings
for each row execute function platform_private.audit_row('tenant_id');

alter table platform.online_booking_settings enable row level security;
create policy "Owners and managers read online booking settings"
on platform.online_booking_settings for select to authenticated
using (tenant_id = any ((
  select platform_private.my_tenant_ids('{owner,manager}'::platform.platform_role[]))::uuid[]));
revoke all on table platform.online_booking_settings from public, anon, authenticated, service_role;
grant select on table platform.online_booking_settings to authenticated, service_role;

-- 4. What the page booked in the last day --------------------------------------------------------
create table platform_private.booking_page_requests (
  tenant_id uuid not null constraint booking_page_requests_tenant_id_fkey
    references platform.tenants (id) on delete cascade,
  -- The key the customer's phone made for this booking.
  key uuid not null,
  -- What was asked with it, and from where: keyed hashes our server makes.
  fingerprint bytea not null constraint booking_page_requests_fingerprint_check check (
    octet_length(fingerprint) = 32),
  address_hash bytea not null constraint booking_page_requests_address_hash_check check (
    octet_length(address_hash) = 32),
  -- What the customer was told. No order's id and no key to one.
  code text not null,
  created_at timestamptz not null default now(),
  constraint booking_page_requests_pkey primary key (tenant_id, key)
);
create index booking_page_requests_created_at_idx
  on platform_private.booking_page_requests (created_at);
alter table platform_private.booking_page_requests enable row level security;
revoke all on table platform_private.booking_page_requests
  from public, anon, authenticated, service_role;
comment on table platform_private.booking_page_requests is
  'The bookings each shop''s page made in the last 24 hours: for the answer to a repeat, and for the day''s limits. No name, no phone, no address, only keyed hashes. Rows older than a day are deleted by the next booking, any shop''s.';

-- 5. The rules, each in one place ----------------------------------------------------------------
-- THE NUMBERS. For a page where nothing is paid. With payment the longest
-- rental is 30 days (Mark), and holds are limited instead of bookings.
create function platform_private.booking_page_limits()
returns jsonb
language sql
immutable
set search_path = ''
as $function$
  select jsonb_build_object(
    'bikes', 2,
    'days', 14,
    'months_ahead', 6,
    'open_per_phone', 2,
    'per_address_a_day', 5,
    'per_shop_a_day', 10);
$function$;

-- The shop whose page this is, and the place it books at: null for an address
-- nobody has, a page that is off, and one with no time between or notice.
create function platform_private.booking_page_shop(p_shop text)
returns table (tenant_id uuid, location_id uuid, time_zone text)
language sql
stable
set search_path = ''
as $function$
  select t.id, l.id, l.timezone
  from platform.tenants t
  join platform.online_booking_settings s on s.tenant_id = t.id and s.enabled
  join platform.locations l on l.tenant_id = t.id and l.is_default
  where t.slug = p_shop
    and t.buffer_after_minutes is not null
    and l.min_notice_hours is not null;
$function$;

-- The bikes the page offers: "Can be booked online", not retired. 100 at most,
-- so that with their extras one read of the calendar holds them all.
create function platform_private.booking_page_vehicles(p_tenant_id uuid)
returns table (id uuid, name text, ord bigint)
language sql
stable
set search_path = ''
as $function$
  select p.id, p.name, row_number() over (order by p.sort_position, lower(p.name), p.id)
  from platform.products p
  where p.tenant_id = p_tenant_id and p.type = 'vehicle'
    and p.bookable_online and p.retired_at is null
  order by 3
  limit 100;
$function$;

-- Too long, too far ahead, or null: by the clock of the shop's place. The last
-- day of a pickup is a whole day, as the page offers it.
create function platform_private.booking_page_dates(
  p_starts_at timestamptz, p_ends_at timestamptz, p_time_zone text)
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
  from (select platform_private.booking_page_limits() as v) l;
$function$;

-- The booking a key made here in the last day: {"code"}, {"other": true} when
-- it was sent with other contents, or null.
create function platform_private.booking_page_repeat(
  p_tenant_id uuid, p_key uuid, p_fingerprint bytea)
returns jsonb
language sql
stable
set search_path = ''
as $function$
  select case when r.fingerprint = p_fingerprint
    then jsonb_build_object('code', r.code)
    else jsonb_build_object('other', true) end
  from platform_private.booking_page_requests r
  where r.tenant_id = p_tenant_id and r.key = p_key;
$function$;

-- 64 hex characters, as our server sends a hash, or bad_input.
create function platform_private.booking_page_hash(p jsonb, p_key text)
returns bytea
language plpgsql
immutable
set search_path = ''
as $function$
begin
  if jsonb_typeof(p -> p_key) is distinct from 'string' or (p ->> p_key) !~ '^[0-9a-f]{64}$' then
    raise exception 'bad_input' using errcode = '22023';
  end if;
  return decode(p ->> p_key, 'hex');
end;
$function$;

-- Only these keys, in an object, or bad_input.
create function platform_private.booking_page_keys(p jsonb, p_keys text[])
returns void
language plpgsql
immutable
set search_path = ''
as $function$
begin
  if p is null or jsonb_typeof(p) <> 'object'
    or exists (select 1 from jsonb_object_keys(p) k where k <> all (p_keys))
  then
    raise exception 'bad_input' using errcode = '22023';
  end if;
end;
$function$;

-- Yesterday's rows, whichever shop's. A row another call is on is left to it.
create function platform_private.forget_booking_page_requests()
returns void
language sql
volatile
security definer
set search_path = ''
as $function$
  delete from platform_private.booking_page_requests r
  using (
    select o.tenant_id, o.key
    from platform_private.booking_page_requests o
    where o.created_at < now() - interval '24 hours'
    for update skip locked
  ) old
  where r.tenant_id = old.tenant_id and r.key = old.key;
$function$;

-- 6. Behind the doors ----------------------------------------------------------------------------
-- Everything the page needs to list and price, for a time when one is given.
create function platform_private.booking_page_read(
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
    v_dates := platform_private.booking_page_dates(v_starts, v_ends, p_time_zone);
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
      from (select platform_private.booking_page_limits() as v) m),
    'vehicles', (
      select coalesce(jsonb_agg(jsonb_build_object('id', v.id, 'name', v.name) order by v.ord),
        '[]'::jsonb)
      from platform_private.booking_page_vehicles(p_tenant_id) v),
    'extras', (
      select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'name', p.name, 'type', p.type,
        'damage_cover', p.damage_cover) order by p.sort_position, lower(p.name), p.id), '[]'::jsonb)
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

-- One booking: customer and order together, or neither.
create function platform_private.booking_page_order(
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
  v_limits jsonb := platform_private.booking_page_limits();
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
begin
  -- 1. What was sent ------------------------------------------------------
  perform platform_private.booking_page_keys(
    p_booking, array['key', 'fingerprint', 'address', 'customer', 'lines', 'charges']);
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
    return jsonb_build_object('ok', true, 'code', v_repeat ->> 'code', 'repeat', true);
  elsif v_repeat is not null then
    return jsonb_build_object('ok', false, 'reason', 'other_contents');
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
  v_dates := platform_private.booking_page_dates(v_starts, v_ends, p_time_zone);
  if v_dates is not null then
    return jsonb_build_object('ok', false, 'reason', v_dates);
  end if;

  -- 4. The limits, counted under the page's lock ---------------------------
  if (select count(*) >= (v_limits ->> 'per_shop_a_day')::integer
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
          where r.tenant_id = o.tenant_id and r.booking_id = o.id and r.state in ('held', 'reserved')))
  then
    return jsonb_build_object('ok', false, 'reason', 'limit');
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
      'action', 'reserve',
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
  exception
    when sqlstate 'MWBP1' then
      return jsonb_build_object('ok', false, 'reason', v_answer ->> 'reason');
  end;
  insert into platform_private.booking_page_requests
    (tenant_id, key, fingerprint, address_hash, code)
  values (p_tenant_id, v_key, v_fingerprint, v_address, v_answer ->> 'code');
  perform platform_private.forget_booking_page_requests();
  return jsonb_build_object('ok', true, 'code', v_answer ->> 'code');
end;
$function$;

revoke all on function platform_private.booking_page_limits()
  from public, anon, authenticated, service_role;
revoke all on function platform_private.booking_page_shop(text)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.booking_page_vehicles(uuid)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.booking_page_dates(timestamptz, timestamptz, text)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.booking_page_repeat(uuid, uuid, bytea)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.booking_page_hash(jsonb, text)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.booking_page_keys(jsonb, text[])
  from public, anon, authenticated, service_role;
revoke all on function platform_private.forget_booking_page_requests()
  from public, anon, authenticated, service_role;
revoke all on function platform_private.booking_page_read(uuid, uuid, text, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function platform_private.booking_page_order(uuid, uuid, text, jsonb)
  from public, anon, authenticated, service_role;

-- 7. The doors ----------------------------------------------------------------------------------
create function public.show_booking_page(p_secret text, p_shop text, p_ask jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_shop record;
  v_claims text := current_setting('request.jwt.claims', true);
  v_answer jsonb;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_booking_secret(p_secret);
  select * into v_shop from platform_private.booking_page_shop(p_shop);
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  -- The header, WHO IS CALLING.
  perform set_config('request.jwt.claims', '{"role": "service_role"}', true);
  v_answer := platform_private.booking_page_read(
    v_shop.tenant_id, v_shop.location_id, v_shop.time_zone, p_ask);
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  return v_answer;
end;
$function$;

create function public.book_from_page(p_secret text, p_shop text, p_booking jsonb)
returns jsonb
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_shop record;
  v_claims text := current_setting('request.jwt.claims', true);
  v_answer jsonb;
begin
  if current_setting('transaction_read_only') = 'on' then
    raise exception 'use_post' using errcode = '25006';
  end if;
  perform platform_private.require_booking_secret(p_secret);
  select * into v_shop from platform_private.booking_page_shop(p_shop);
  if not found then
    return jsonb_build_object('ok', false, 'reason', 'not_found');
  end if;
  -- The header, WHO IS CALLING.
  perform set_config('request.jwt.claims', '{"role": "service_role"}', true);
  v_answer := platform_private.booking_page_order(
    v_shop.tenant_id, v_shop.location_id, v_shop.time_zone, p_booking);
  perform set_config('request.jwt.claims', coalesce(v_claims, ''), true);
  return v_answer;
end;
$function$;

revoke all on function public.show_booking_page(text, text, jsonb)
  from public, anon, authenticated, service_role;
revoke all on function public.book_from_page(text, text, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function public.show_booking_page(text, text, jsonb) to anon;
grant execute on function public.book_from_page(text, text, jsonb) to anon;

-- Saves Settings › Online booking: everything on that screen, in one go.
-- {"enabled", "pay_now", "cancel_text", "time_between_minutes",
--  "notices": [{"id", "hours"}]}, each optional; what is not sent stays.
create function platform.save_online_booking(p_tenant_id uuid, p_settings jsonb)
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
begin
  if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('rules')) then
    raise exception 'only_owner_or_manager' using errcode = '42501';
  end if;
  if p_settings is null or jsonb_typeof(p_settings) <> 'object' then
    raise exception 'invalid_settings' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_settings) loop
    if v_key not in ('enabled', 'pay_now', 'cancel_text', 'time_between_minutes', 'notices') then
      raise exception 'invalid_settings' using errcode = '22023';
    end if;
  end loop;
  if (p_settings ? 'enabled' and jsonb_typeof(p_settings -> 'enabled') <> 'boolean')
    or (p_settings ? 'pay_now' and p_settings -> 'pay_now' <> '"nothing"'::jsonb)
    or (p_settings ? 'cancel_text' and jsonb_typeof(p_settings -> 'cancel_text') not in ('string', 'null'))
    or length(btrim(p_settings ->> 'cancel_text')) > 1000
    or (p_settings ? 'notices' and jsonb_typeof(p_settings -> 'notices') <> 'array')
  then
    raise exception 'invalid_settings' using errcode = '22023';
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

  insert into platform.online_booking_settings as s (tenant_id, enabled, cancel_text)
  values (p_tenant_id, coalesce((p_settings ->> 'enabled')::boolean, false),
    nullif(btrim(p_settings ->> 'cancel_text'), ''))
  on conflict (tenant_id) do update
  set enabled = case when p_settings ? 'enabled' then excluded.enabled else s.enabled end,
      cancel_text = case when p_settings ? 'cancel_text'
        then excluded.cancel_text else s.cancel_text end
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
    'cancel_text', v_row.cancel_text);
end;
$function$;
revoke all on function platform.save_online_booking(uuid, jsonb)
  from public, anon, authenticated, service_role;
grant execute on function platform.save_online_booking(uuid, jsonb) to authenticated;

-- 8. End check ----------------------------------------------------------------------------------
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

  for v in
    select * from (values
      ('platform_private.require_booking_secret(text)', true, 's', true, array[]::text[]),
      ('platform_private.booking_page_limits()', false, 'i', false, array[]::text[]),
      ('platform_private.booking_page_shop(text)', false, 's', false, array[]::text[]),
      ('platform_private.booking_page_vehicles(uuid)', false, 's', false, array[]::text[]),
      ('platform_private.booking_page_dates(timestamptz,timestamptz,text)', false, 's', false,
        array[]::text[]),
      ('platform_private.booking_page_repeat(uuid,uuid,bytea)', false, 's', false, array[]::text[]),
      ('platform_private.booking_page_hash(jsonb,text)', false, 'i', false, array[]::text[]),
      ('platform_private.booking_page_keys(jsonb,text[])', false, 'i', false, array[]::text[]),
      ('platform_private.forget_booking_page_requests()', true, 'v', false, array[]::text[]),
      ('platform_private.booking_page_read(uuid,uuid,text,jsonb)', true, 'v', true, array[]::text[]),
      ('platform_private.booking_page_order(uuid,uuid,text,jsonb)', true, 'v', true, array[]::text[]),
      ('public.show_booking_page(text,text,jsonb)', true, 'v', true, array['anon']),
      ('public.book_from_page(text,text,jsonb)', true, 'v', true, array['anon']),
      ('platform.save_online_booking(uuid,jsonb)', true, 'v', true, array['authenticated'])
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
