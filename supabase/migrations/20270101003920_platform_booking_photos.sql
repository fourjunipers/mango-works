-- One photo for each model, and "Ask where to bring it" (online-booking.md,
-- part 3: what was left out of 20270101003900).
--
--  1. lock_timeout.
--  2. What this migration expects to find.
--  3. platform.product_photos: one photo for each vehicle product, in two
--     sizes, in this table until there is a public store for pictures.
--  4. platform.save_product_photo(): its one writer.
--  5. platform.products.asks_where_to: a tick on a service that is not cover.
--  6. platform_private.booking_page_read(), re-created. TWO THINGS differ from
--     20270101003900: a bike says its photo's version ('photo', or null), and
--     an extra says 'asks_where_to'.
--  7. public.booking_page_photo(secret, shop, version, size): the page's third
--     door, for our server alone, as the two of 20270101003900.
--  8. The end check.
--
-- No price changes and nothing that works out a price is touched. No service
-- gets the tick by itself: until an owner ticks one, no page asks for a hotel.
--
-- THE PHOTO is made small in the browser and drawn anew there, so nothing a
-- camera wrote is left; our server checks it again, and the checks below hold
-- a direct call to the same: a JPEG by its first bytes, no EXIF and no XMP, at
-- most 20 KB for the list and 100 KB for the second screen.
--
-- WHO SEES IT. A member of the shop reads the row. Anyone else only through
-- the door, which gives it only while its model is on a page that is on: by
-- booking_page_shop() and booking_page_vehicles(), the rules the page itself
-- goes by, and with a way of pricing (without one the page leaves it out). A
-- photo is asked for by its content's checksum, never by a product's id, and
-- every other case is one and the same null.
--
-- LOCKS. save_product_photo() takes no advisory lock: the product's row
-- `for key share`, then the photo's row. A product's delete takes them in the
-- same order. The door takes none.

-- 1 and 2. --------------------------------------------------------------------------------------
set local lock_timeout = '5s';

do $check$
begin
  if (select md5(prosrc) from pg_proc
      where oid = to_regprocedure('platform_private.booking_page_read(uuid,uuid,text,jsonb)'))
    is distinct from '4f6c2fe54af966f9fb947101b8bead6a'
  then
    raise exception 'booking-photos: platform_private.booking_page_read(uuid,uuid,text,jsonb) is not the text this migration was written against';
  end if;
end;
$check$;

-- 3. The photos ---------------------------------------------------------------------------------
create table platform.product_photos (
  product_id uuid primary key,
  tenant_id uuid not null references platform.tenants (id) on delete cascade,
  -- Always 'vehicle': with the key below, only a vehicle can have a photo.
  product_type text not null default 'vehicle'
    constraint product_photos_product_type_check check (product_type = 'vehicle'),
  -- JPEG: for the list, and for the second screen.
  small bytea not null,
  large bytea not null,
  -- The content's checksum: the photo's name in its public address, so another
  -- photo has another address.
  version text not null generated always as (encode(sha256(small || large), 'hex')) stored,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint product_photos_product_fkey foreign key (tenant_id, product_id, product_type)
    references platform.products (tenant_id, id, type) on delete cascade,
  constraint product_photos_size_check check (
    octet_length(small) <= 20480 and octet_length(large) <= 102400),
  constraint product_photos_jpeg_check check (
    substr(small, 1, 3) = '\xffd8ff'::bytea and substr(large, 1, 3) = '\xffd8ff'::bytea),
  -- "Exif" with its two zeros, and the first words of XMP.
  constraint product_photos_camera_check check (
    position('\x457869660000'::bytea in small || large) = 0
    and position('\x687474703a2f2f6e732e61646f62652e636f6d2f786170'::bytea in small || large) = 0)
);
create index product_photos_tenant_id_version_idx on platform.product_photos (tenant_id, version);
comment on table platform.product_photos is
  'One photo for each vehicle product, shown on the shop''s own booking page. Written only by platform.save_product_photo(); read in the app only by packages/db/src/product-photos.ts, so that the pictures can move to a public store later.';

create trigger product_photos_updated_at
before update on platform.product_photos
for each row execute function public.set_updated_at();

alter table platform.product_photos enable row level security;
create policy "Members read product photos"
on platform.product_photos for select to authenticated
using (tenant_id = any ((select platform_private.my_tenant_ids())::uuid[]));
revoke all on table platform.product_photos from public, anon, authenticated, service_role;
grant select on table platform.product_photos to authenticated, service_role;

-- 4. Its one writer -----------------------------------------------------------------------------
-- Both pictures as base64, or both null to take the photo away. Answers the
-- photo's version, or null. The history says that it changed, never the photo.
create function platform.save_product_photo(p_product_id uuid, p_small text, p_large text)
returns text
language plpgsql
volatile
security definer
set search_path = ''
set lock_timeout = '6s'
as $function$
declare
  v_tenant uuid;
  v_before text;
  v_after text;
begin
  -- Read without a lock first, as save_product_pricing() does.
  select p.tenant_id into v_tenant
  from platform.products p where p.id = p_product_id and p.type = 'vehicle';
  if v_tenant is null
    or not platform_private.has_role(v_tenant, '{owner,manager}'::platform.platform_role[])
  then
    raise exception 'only_owner_or_manager' using errcode = '42501';
  end if;
  if (p_small is null) <> (p_large is null)
    -- Longer than any that fits: not even decoded.
    or length(p_small) > 30000 or length(p_large) > 140000
  then
    raise exception 'invalid_photo' using errcode = '22023';
  end if;
  perform from platform.products p where p.id = p_product_id for key share;
  if not found then
    raise exception 'only_owner_or_manager' using errcode = '42501';
  end if;
  select h.version into v_before
  from platform.product_photos h where h.product_id = p_product_id for update;

  if p_small is null then
    delete from platform.product_photos h where h.product_id = p_product_id;
  else
    begin
      insert into platform.product_photos as h (product_id, tenant_id, small, large)
      values (p_product_id, v_tenant, decode(p_small, 'base64'), decode(p_large, 'base64'))
      on conflict (product_id) do update set small = excluded.small, large = excluded.large
        where h.version <> excluded.version;
    exception
      -- No base64, or one of the table's checks.
      when invalid_parameter_value or check_violation then
        raise exception 'invalid_photo' using errcode = '22023';
    end;
    select h.version into v_after
    from platform.product_photos h where h.product_id = p_product_id;
  end if;

  if v_before is distinct from v_after then
    perform platform_private.audit(v_tenant, 'products', p_product_id::text,
      case when v_before is null then 'photo_add'
        when v_after is null then 'photo_remove' else 'photo_change' end,
      case when v_before is not null then jsonb_build_object('photo', v_before) end,
      case when v_after is not null then jsonb_build_object('photo', v_after) end);
  end if;
  return v_after;
end;
$function$;
revoke all on function platform.save_product_photo(uuid, text, text)
  from public, anon, authenticated, service_role;
grant execute on function platform.save_product_photo(uuid, text, text) to authenticated;

-- 5. "Ask where to bring it" --------------------------------------------------------------------
alter table platform.products
  add column asks_where_to boolean not null default false,
  add constraint products_asks_where_to_check check (
    not asks_where_to or (type = 'service' and not damage_cover));
comment on column platform.products.asks_where_to is
  'A service that is brought somewhere, or fetched from there: the shop''s booking page asks for the hotel, and books it once for the whole booking. Set by the owner or a manager; false for every service there was.';

-- 6. What the page reads ------------------------------------------------------------------------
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
  perform platform_private.forget_booking_page_requests();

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

-- 7. The photo's door ---------------------------------------------------------------------------
create function public.booking_page_photo(
  p_secret text, p_shop text, p_version text, p_size text)
returns text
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
  return (
    select encode(case p_size when 'small' then h.small when 'large' then h.large end, 'base64')
    from platform_private.booking_page_shop(p_shop) s
    join platform.product_photos h on h.tenant_id = s.tenant_id and h.version = p_version
    where exists (
      select from platform_private.booking_page_vehicles(s.tenant_id) v
      join platform.product_pricing c on c.product_id = v.id and c.pricing_method is not null
      where v.id = h.product_id)
    limit 1);
end;
$function$;
revoke all on function public.booking_page_photo(text, text, text, text)
  from public, anon, authenticated, service_role;
grant execute on function public.booking_page_photo(text, text, text, text) to anon;

-- 8. End check ----------------------------------------------------------------------------------
do $check$
declare
  v record;
begin
  if not (select c.relrowsecurity from pg_class c where c.oid = 'platform.product_photos'::regclass)
    or (select count(*) from pg_policy p where p.polrelid = 'platform.product_photos'::regclass) <> 1
    or coalesce((
      select array_agg(a.grantee::regrole::text || ' ' || a.privilege_type
        order by a.grantee::regrole::text, a.privilege_type)
      from pg_class c, aclexplode(c.relacl) a
      where c.oid = 'platform.product_photos'::regclass and a.grantee <> c.relowner), array[]::text[])
      <> array['authenticated SELECT', 'service_role SELECT']
  then
    raise exception 'platform.product_photos: row security off, the wrong number of policies, or a grant it should not have';
  end if;
  if exists (select from platform.products p where p.asks_where_to) then
    raise exception 'booking-photos: a service got the tick by itself';
  end if;
  if (select md5(prosrc) from pg_proc
      where oid = to_regprocedure('platform_private.booking_page_read(uuid,uuid,text,jsonb)'))
    is distinct from '4e22d1f341c280b37af072b4f378092e'
  then
    raise exception 'booking-photos: platform_private.booking_page_read(uuid,uuid,text,jsonb) is not what this migration wrote';
  end if;

  for v in
    select * from (values
      ('platform_private.booking_page_read(uuid,uuid,text,jsonb)', array[]::text[]),
      ('public.booking_page_photo(text,text,text,text)', array['anon']),
      ('platform.save_product_photo(uuid,text,text)', array['authenticated'])
    ) as t(name, grantees)
  loop
    if to_regprocedure(v.name) is null or not exists (
      select from pg_proc p
      where p.oid = to_regprocedure(v.name)
        and p.prosecdef
        and p.provolatile = 'v'
        and p.proowner = (select r.oid from pg_roles r where r.rolname = current_user)
        and (select array_agg(c order by c) from unnest(p.proconfig) c)
          = array['lock_timeout=6s', 'search_path=""']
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
