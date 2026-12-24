-- The time between two rentals of a bike, for online bookings only
-- (online-booking.md, chapters 6 and 7; part 2 of online booking; Mark,
-- 24 Dec 2026).
--
-- Until now a shop's and a model's "time free before" and "time free after"
-- were stored with every booking, whoever made it, so they bound the shop's
-- own staff. From here on there is one field, buffer_after_minutes, and it
-- means "Time between online bookings":
--   * An online booking must find the bike free for its own time and the time
--     between on BOTH sides. What is stored is its own time alone.
--   * Staff are bound by neither. Two rentals never overlap, for staff too
--     (unit_blocks_no_overlap, untouched).
--
--  1. lock_timeout.
--  2. What this migration expects to find.
--  3. The settings stored today. "Before" goes from the screens, so it is
--     added to "after" once and emptied. Between two rentals there was always
--     after + before (the first one's after, the next one's before), so the
--     sum is the same distance: an online customer, and Moto Mangos, are
--     offered nothing sooner than the day before. A shop with 2 hours before
--     and 24 after: 26. A model keeps a time of its own, 0 included, and a
--     shop with none keeps none.
--     No booking is changed. A booking made before keeps the time it stored
--     on its bike until it ends: staff and online find the bike taken in it,
--     as on the day it was made. (Return on Monday 10:00 stored with 24 hours
--     after: taken until Tuesday 10:00, for that one booking.)
--  4. platform_private.time_between() and online_window(), new: the one rule.
--     availability() (what is shown) and reserve_core() (what is booked) both
--     ask it, so the two can't differ and the browser has no say.
--  5. platform_private.marketplace_peaks(), re-created from 20261116000200:
--     its counts for a listing's limit read the time between where the wider
--     stored time was. Two Moto Mangos rentals closer than that still count
--     as two bikes at once, as before.
--  6. platform.availability(), re-created from 20261216000100: the window is
--     online_window() for an online customer and the rental's own time for
--     staff. The server always asks for an online customer; a member can,
--     with "online": true (Check a price, tried for the booking page).
--  7. platform_private.reserve_core(), re-created from 20270101000500:
--       - v_periods is the rental's own time, and what is stored; v_search is
--         what a bike must be free for (online: online_window(); staff: the
--         rental's own time). Every read that looked for a free bike asks
--         v_search where it asked v_periods; nothing else reads it.
--         The count of bikes owed to orders saved short (shortage_demand())
--         is asked with v_search too, as availability() asks it: a bike the
--         team is waiting for on Friday evening is not given away online
--         until Friday morning. For staff that count is as it was.
--       - the team adds to an order from the booking page by the counter's
--         rules (as order_caller() below), once it is confirmed: save_order()
--         sends added lines here before it asks order_caller().
--     Which bike is picked is as it was: the best fit.
--     Under the product-and-location lock it takes already, a second online
--     booking looks after the first is written. No lock is added or moved.
--  8. platform_private.order_caller(), re-created from 20261125000100: the
--     team may change an order from the booking page like any other, once it
--     is confirmed. While it is held the customer is paying the price of the
--     page, so the team may cancel it and nothing else: "online_hold", the
--     new private rule of the same name, which platform.cancel_rental()
--     (re-created from the text of today: one rental off is a change of
--     price) and reserve_core() ask too. Moto Mangos' orders and the api's
--     are the server's, as before.
--  9. platform.next_pickups(), new: a read. "Next pickup of this bike:
--     Tuesday 09:00", when that is sooner after the return than the time
--     between. A time and nothing else: no customer, no order.
-- 10. The end check.
--
-- The exact lines that differ in the five re-created functions:
-- docs/platform/time-between-diff.md.
--
-- Locks: the two updates of step 3 take the rows of the shops, then of the
-- models, that have a "before" stored, for this migration's moment, under the
-- 5-second limit.

set local lock_timeout = '5s';

do $check$
declare
  v_sig text;
  v_md5 text;
begin
  for v_sig, v_md5 in
    select * from (values
      ('platform_private.order_caller(uuid,uuid,text,text)', '95de1f5687080be66016743a092a44ba'),
      ('platform_private.marketplace_peaks(uuid,tstzrange)', '5b77d6672bc3cc9e15e5fbb94ab1a8f1'),
      ('platform.availability(uuid,jsonb)', '0c8d3fca05a700591669d85e30ac4c97'),
      ('platform_private.reserve_core(uuid,jsonb,jsonb,jsonb)', '90111f1738352273e614fd82672a7cfb'),
      ('platform.cancel_rental(uuid,uuid,uuid,jsonb)', '29ef8ddaf2fddff1f26e552ce9bb2d09')
    ) t(sig, body)
  loop
    if (select md5(prosrc) from pg_proc where oid = to_regprocedure(v_sig)) is distinct from v_md5 then
      raise exception 'time-between: % is not the text this migration was written against', v_sig;
    end if;
  end loop;
end;
$check$;

-- 3. The settings. The models first: they read the shop's two values as they
-- are now. More than a week together does not fit the field, and is never
-- shortened in silence.
-- [fold]
update platform.products p
set buffer_after_minutes =
    coalesce(p.buffer_before_minutes, t.buffer_before_minutes, 0)
    + coalesce(p.buffer_after_minutes, t.buffer_after_minutes, 0),
  buffer_before_minutes = null
from platform.tenants t
where t.id = p.tenant_id and p.type = 'vehicle'
  and (p.buffer_before_minutes is not null
    or (p.buffer_after_minutes is not null and t.buffer_before_minutes > 0));
update platform.tenants t
set buffer_after_minutes = t.buffer_before_minutes + coalesce(t.buffer_after_minutes, 0),
  buffer_before_minutes = null
where t.buffer_before_minutes is not null;
-- [/fold]

comment on column platform.tenants.buffer_after_minutes is
  'Time between online bookings of one bike, on both sides, for a model with none of its own. Null: none. Staff are not bound by it.';
comment on column platform.tenants.buffer_before_minutes is
  'Not used since 20270101003410 (its value was added to buffer_after_minutes).';
comment on column platform.products.buffer_after_minutes is
  'Time between online bookings of one bike of this model, on both sides; 0 is none. Null: the shop''s. Staff are not bound by it.';
comment on column platform.products.buffer_before_minutes is
  'Not used since 20270101003410 (its value was added to buffer_after_minutes).';

-- 4. The one rule.
create function platform_private.time_between(p_product_id uuid)
returns interval
language sql
stable
set search_path = ''
as $function$
  -- The model's own, 0 included; else, for a vehicle, the shop's; else none.
  select make_interval(mins => coalesce((
    select coalesce(p.buffer_after_minutes,
      case when p.type = 'vehicle' then t.buffer_after_minutes end)
    from platform.products p
    join platform.tenants t on t.id = p.tenant_id
    where p.id = p_product_id), 0));
$function$;
revoke all on function platform_private.time_between(uuid) from public, anon;
grant execute on function platform_private.time_between(uuid) to authenticated, service_role;

create function platform_private.online_window(
  p_product_id uuid, p_starts_at timestamptz, p_ends_at timestamptz)
returns tstzrange
language sql
stable
set search_path = ''
as $function$
  -- What a bike must be free for, to be booked online from p_starts_at to
  -- p_ends_at: that time, and the time between on both sides.
  select tstzrange(p_starts_at - g.gap, p_ends_at + g.gap, '[)')
  from (select platform_private.time_between(p_product_id) as gap) g;
$function$;
revoke all on function platform_private.online_window(uuid, timestamptz, timestamptz) from public, anon;
grant execute on function platform_private.online_window(uuid, timestamptz, timestamptz)
  to authenticated, service_role;

-- 5.
create or replace function platform_private.marketplace_peaks(p_product_id uuid, p_period tstzrange)
 RETURNS TABLE(held integer, instant integer, request integer)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  with mm as (
    -- Each with the time between after it: two rentals closer than that need
    -- two bikes. (An older booking keeps the longer time it stored.)
    select range_merge(r.block_period, tstzrange(r.starts_at, r.ends_at + g.gap, '[)'))
      as block_period, r.mode, r.quantity
    from platform.reservations r
    cross join (select platform_private.time_between(p_product_id) as gap) g
    where r.product_id = p_product_id
      and r.channel = 'marketplace'
      and r.mode in ('instant', 'request')
      and (r.state in ('reserved', 'out')
        or (r.state = 'held' and r.hold_expires_at > now()))
      and r.block_period && tstzrange(lower(p_period) - g.gap, upper(p_period), '[)')
  ),
  points as (
    select lower(p_period) as t
    union
    select lower(m.block_period) from mm m where lower(m.block_period) > lower(p_period)
  ),
  at_point as (
    select p.t,
      coalesce(sum(m.quantity) filter (where m.mode = 'instant'), 0) as instant,
      coalesce(sum(m.quantity) filter (where m.mode = 'request'), 0) as request
    from points p
    left join mm m on m.block_period @> p.t
    group by p.t
  )
  select coalesce(max(a.instant + a.request), 0)::integer,
    coalesce(max(a.instant), 0)::integer,
    coalesce(max(a.request), 0)::integer
  from at_point a;
$function$;
revoke all on function platform_private.marketplace_peaks(uuid, tstzrange) from public, anon;
grant execute on function platform_private.marketplace_peaks(uuid, tstzrange)
  to authenticated, service_role;

-- 6.
create or replace function platform.availability(p_tenant_id uuid, p_items jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
declare
  v_item jsonb;
  -- Asked for an online customer: always by the server, by a member who says so.
  v_server boolean := (select platform_private.app_role()) is not distinct from 'service_role';
  v_online boolean;
  v_key text;
  v_i integer;
  v_product record;
  v_product_id uuid;
  v_location_id uuid;
  v_start timestamptz;
  v_end timestamptz;
  v_period tstzrange;
  v_stock integer;
  v_free integer;
  v_demand integer;
  v_listing jsonb;
  v_out jsonb := '[]'::jsonb;
begin
  if (select platform_private.app_role()) is distinct from 'service_role' then
    if not platform_private.has_role(p_tenant_id, platform_private.booking_roles('read')) then
      raise exception 'not_allowed' using errcode = '42501';
    end if;
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
    or jsonb_array_length(p_items) not between 1 and 200
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  for v_i in 0..jsonb_array_length(p_items) - 1 loop
    v_item := p_items -> v_i;
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(v_item) loop
      if v_key not in ('product_id', 'location_id', 'starts_at', 'ends_at', 'online') then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
    if v_item ? 'online' and jsonb_typeof(v_item -> 'online') <> 'boolean' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_online := v_server or coalesce((v_item ->> 'online')::boolean, false);
    v_product_id := platform_private.json_uuid(v_item, 'product_id', 'invalid_request');
    v_location_id := platform_private.json_uuid(v_item, 'location_id', 'invalid_request');
    v_start := platform_private.json_time(v_item, 'starts_at', 'invalid_request');
    v_end := platform_private.json_time(v_item, 'ends_at', 'invalid_request');
    if v_product_id is null or v_location_id is null
      or v_start is null or v_end is null or v_end <= v_start
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;

    -- Not found, retired, or another shop's: the same answer.
    select p.id, p.type into v_product
    from platform.products p
    where p.id = v_product_id and p.tenant_id = p_tenant_id and p.retired_at is null;
    if not found then
      raise exception 'product_not_found' using errcode = 'P0001';
    end if;
    if not exists (
      select 1 from platform.locations l
      where l.id = v_location_id and l.tenant_id = p_tenant_id
    ) then
      raise exception 'location_not_found' using errcode = 'P0001';
    end if;

    -- The time a bike must be free, as reserve_core() asks: for an online
    -- customer with the time between on both sides, for staff the rental's own.
    v_period := case when v_online
      then platform_private.online_window(v_product_id, v_start, v_end)
      else tstzrange(v_start, v_end, '[)') end;

    v_stock := null;
    v_free := null;
    v_demand := 0;
    if v_product.type = 'sale_item' then
      -- Sold, not reserved: what the ledger has on hand.
      select coalesce(sum(m.quantity), 0)::integer into v_stock
      from platform.stock_movements m
      where m.product_id = v_product_id and m.location_id = v_location_id;
      v_free := v_stock;
    elsif v_product.type <> 'service' then
      select count(*)::integer into v_stock
      from platform.units u
      where u.product_id = v_product_id and u.location_id = v_location_id
        and u.status = 'active';
      select count(*)::integer into v_free
      from platform_private.free_units(v_product_id, v_location_id, v_period);
      v_demand := platform_private.shortage_demand(v_product_id, v_location_id, v_period);
    end if;

    select jsonb_build_object(
      'enabled', l.enabled,
      'instant_units', l.instant_units,
      'request_units', l.request_units,
      'mm_held', k.held,
      'mm_instant', k.instant,
      'mm_request', k.request)
    into v_listing
    from platform.product_listings l
    cross join lateral platform_private.marketplace_peaks(
      l.product_id, tstzrange(v_start, upper(v_period), '[)')) k
    where l.product_id = v_product_id;
    if not found then
      v_listing := null;
    end if;

    v_out := v_out || jsonb_build_object(
      'product_id', v_product_id,
      'location_id', v_location_id,
      'type', v_product.type,
      'stock', v_stock,
      'free', v_free,
      'shortage_demand', v_demand,
      'available', case when v_free is not null then greatest(v_free - v_demand, 0) end,
      'unlimited', v_product.type = 'service',
      'marketplace', v_listing);
  end loop;
  return v_out;
end;
$function$;
revoke all on function platform.availability(uuid, jsonb) from public, anon;
grant execute on function platform.availability(uuid, jsonb) to authenticated, service_role;

-- 7.
create or replace function platform_private.reserve_core(p_tenant_id uuid, p_order jsonb, p_rentals jsonb, p_request jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '6s'
AS $function$
declare
  c_attempts constant integer := 3;
  v_service boolean := platform_private.app_role() is not distinct from 'service_role';
  v_staff boolean;
  v_channel text;
  v_mode text;
  v_online boolean;
  v_action text;
  v_key text;
  v_count integer;
  v_line jsonb;
  v_product record;
  v_i integer;
  v_parent bigint;
  v_id uuid;
  v_quantity bigint;
  v_units uuid[];
  -- The order.
  v_order_id uuid;
  v_existing boolean;
  v_found record;
  v_status text;
  v_customer_id uuid;
  v_notes text;
  v_idem uuid;
  v_repeat boolean := false;
  v_code text;
  v_tries integer;
  v_number bigint;
  -- One entry per line, in the order sent.
  v_rental_ids uuid[] := '{}';
  v_product_ids uuid[] := '{}';
  v_location_ids uuid[] := '{}';
  v_types text[] := '{}';
  v_starts timestamptz[] := '{}';
  v_ends timestamptz[] := '{}';
  -- The rental's own time (what is stored), and the time this call must find
  -- a bike free for: online, with the time between on both sides.
  v_periods tstzrange[] := '{}';
  v_search tstzrange[] := '{}';
  v_quantities integer[] := '{}';
  v_parents integer[] := '{}';
  -- The pairs to lock: the lines', and for an order there is, those its
  -- live reservations name.
  v_lock_products uuid[];
  v_lock_locations uuid[];
  v_live_ids uuid[] := '{}';
  v_live_products uuid[] := '{}';
  v_live_locations uuid[] := '{}';
  -- The units the order has on its live reservations, each with its rental
  -- time (both ends in): an addition never takes one for a time that
  -- overlaps or touches it (Mark, 25 Nov 2026; review of PR 100, fix 4).
  v_own_unit uuid[] := '{}';
  v_own_time tstzrange[] := '{}';
  -- The named units of every line, flat: v_named_unit[k] is named by line
  -- v_named_line[k].
  v_named_line integer[] := '{}';
  v_named_unit uuid[] := '{}';
  -- The units picked in one attempt, flat, the same way.
  v_pick_line integer[];
  v_pick_unit uuid[];
  v_pick_period tstzrange[];
  -- Picked, then found taken once their locks were held: left out next time.
  v_exclude uuid[] := '{}';
  v_stale uuid[];
  v_attempt integer;
  v_done boolean := false;
  v_refused_line integer;
  -- A refusal met inside an attempt: the attempt is undone, then answered.
  v_refusal jsonb;
  v_reservation_ids uuid[];
  v_constraint text;
  -- A hold, and when it runs out.
  v_hold boolean;
  v_draft boolean;
  v_hold_minutes integer;
  v_expires timestamptz;
  -- The shortage rule: may this call save a line short, and by how much.
  v_overbook boolean := false;
  v_short integer[];
  v_free integer;
  v_demand integer;
  v_take integer;
  -- The Moto Mangos cap.
  v_listing record;
  v_peaks record;
  v_own integer;
  -- The coupon: which one, and what the quote says it took.
  v_coupon_id uuid;
  v_coupon_amount bigint;
  v_coupon_sent boolean := false;
  v_recorded record;
  v_currency text;
  v_coupon record;
  v_uses record;
  -- Stage 5: lines added to an order there is (save_order, add_to_order).
  v_add boolean := false;
  v_base integer := 0;
  v_kinds text[] := array['booking', 'period'];
  v_reason text;
  -- Issue 119: a draft priced again at Reserve or Hold ("priced_as"), and
  -- its own coupon taken off ("coupon_off").
  v_reprice boolean := false;
  v_coupon_off boolean := false;
  -- The best-fit order of one product, place and window, kept for the
  -- lines that share them.
  v_rank_key text;
  v_rank_now text;
  v_ranked uuid[];
begin
  -- 1. The caller, then the request -------------------------------------
  v_staff := platform_private.has_role(p_tenant_id, platform_private.booking_roles('reserve'));
  if not v_service and not v_staff then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed', 'line', null);
  end if;

  if p_order is null or jsonb_typeof(p_order) <> 'object'
    or p_request is null or jsonb_typeof(p_request) <> 'object'
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  for v_key in select jsonb_object_keys(p_order) loop
    if v_key not in ('id', 'channel', 'mode', 'customer_id', 'notes', 'idempotency_key') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  for v_key in select jsonb_object_keys(p_request) loop
    if v_key not in ('action', 'coupon', 'charges', 'replace', 'priced_as', 'coupon_off') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end loop;
  v_action := p_request ->> 'action';
  if jsonb_typeof(p_request -> 'action') is distinct from 'string'
    or v_action not in ('hold', 'reserve', 'draft', 'add')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_add := v_action = 'add';
  v_hold := v_action = 'hold';
  v_draft := v_action = 'draft';
  -- Issue 119: "priced_as" is "draft" only, on a Reserve or Hold, and
  -- brings the charges and the charges they replace (both arrays, checked
  -- below as an addition's are); "coupon_off" is true only, beside it, with
  -- no coupon sent. Neither on a new order (checked below).
  if p_request ? 'priced_as' then
    if jsonb_typeof(p_request -> 'priced_as') is distinct from 'string'
      or (p_request ->> 'priced_as') <> 'draft'
      or v_action not in ('hold', 'reserve')
      or jsonb_typeof(p_request -> 'charges') is distinct from 'array'
      or jsonb_typeof(p_request -> 'replace') is distinct from 'array'
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_reprice := true;
  end if;
  if p_request ? 'coupon_off' then
    if p_request -> 'coupon_off' is distinct from 'true'::jsonb
      or not v_reprice
      or (p_request ? 'coupon' and jsonb_typeof(p_request -> 'coupon') <> 'null')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_coupon_off := true;
  end if;
  -- Only an addition, or a draft priced again, replaces charges; an
  -- addition never brings a coupon (stage 5).
  if (p_request ? 'replace' and jsonb_typeof(p_request -> 'replace') <> 'null'
      and not v_add and not v_reprice)
    or (v_add and p_request ? 'coupon' and jsonb_typeof(p_request -> 'coupon') <> 'null')
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  v_order_id := platform_private.json_uuid(p_order, 'id', 'invalid_request');
  v_existing := v_order_id is not null;
  if v_reprice and not v_existing then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  if v_existing then
    -- Only its id: what the order is, is read from its row.
    if (select count(*) from jsonb_object_keys(p_order)) <> 1 or v_draft
      or (not v_add and not v_reprice
        and p_request ? 'charges' and jsonb_typeof(p_request -> 'charges') <> 'null')
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    -- Not found, or another shop's: the same answer.
    select o.channel, o.mode, o.customer_id, o.status, o.hold_expires_at,
      o.coupon_id, o.coupon_amount
    into v_found
    from platform.orders o
    where o.id = v_order_id and o.tenant_id = p_tenant_id;
    if not found then
      return jsonb_build_object('ok', false, 'reason', 'not_found', 'line', null);
    end if;
    v_channel := v_found.channel;
    v_mode := v_found.mode;
    v_customer_id := v_found.customer_id;
    if v_add then
      -- What the order is decides what its new lines take: a draft nothing,
      -- a held order a hold to the order's own expiry, a booked order stock.
      -- Read again under the order's row.
      v_draft := v_found.status = 'draft';
      v_hold := v_found.status = 'new';
      v_kinds := array['booking', 'period', 'addition', 'difference'];
      select count(*)::integer into v_base
      from platform.rentals n
      where n.tenant_id = p_tenant_id and n.order_id = v_order_id;
    elsif v_reprice then
      -- Issue 119: the draft's charges, as change_rental_dates() stores
      -- them (their lines name any of the order's rentals by position).
      v_kinds := array['booking', 'period', 'addition', 'difference'];
    end if;
  else
    v_order_id := gen_random_uuid();
    v_channel := p_order ->> 'channel';
    v_mode := p_order ->> 'mode';
    if jsonb_typeof(p_order -> 'channel') is distinct from 'string'
      or v_channel not in ('walk_in', 'phone', 'booking_page', 'marketplace', 'api')
      or jsonb_typeof(p_order -> 'mode') is distinct from 'string'
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
  end if;
  v_online := v_channel in ('booking_page', 'marketplace', 'api');

  -- Online channels are the server's (the service role); the counter and
  -- the phone are a signed-in member's. Neither may use the other's, but
  -- that the team adds to an order from the booking page as to one of its
  -- own (order_caller() says the same): then by the counter's rules,
  -- and only once it is confirmed (save_order() asks no one else for lines).
  if v_add and v_channel = 'booking_page' and v_staff and not v_service then
    if platform_private.online_hold(p_tenant_id, v_order_id) then
      return jsonb_build_object('ok', false, 'reason', 'online_hold', 'line', null);
    end if;
    v_online := false;
  end if;
  if (v_online and not v_service) or (not v_online and not v_staff) then
    return jsonb_build_object('ok', false, 'reason', 'not_allowed', 'line', null);
  end if;

  -- Only a draft is held or reserved, or a hold that has run out (settled
  -- below, under the order's row). Anything else is told so now, before
  -- the pick could trip over the order's own units; the same is checked
  -- again under the row.
  if v_existing and v_add then
    if v_found.status not in ('draft', 'new', 'booked') then
      return jsonb_build_object('ok', false, 'reason', 'not_editable', 'line', null);
    end if;
  elsif v_existing then
    -- Issue 119: priced as a draft and no longer one (held, reserved or
    -- cancelled meanwhile, a run-out hold included: its charges are a held
    -- order's): status_changed now, before the pick could answer for the
    -- order's own units, and nothing written. Checked again under the row.
    if v_reprice and v_found.status <> 'draft' then
      return jsonb_build_object('ok', false, 'reason', 'status_changed', 'line', null);
    end if;
    if not (
      v_found.status = 'draft'
      or (v_found.status = 'new' and v_found.hold_expires_at <= clock_timestamp())
    ) then
      return jsonb_build_object('ok', false, 'reason', 'not_draft', 'line', null);
    end if;
  end if;

  if not v_existing then
    -- A request-mode booking holds no unit until the shop accepts it (3M).
    if (v_online and v_mode not in ('instant', 'now')) or (not v_online and v_mode <> 'staff') then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    -- "Ride today" is Moto Mangos' alone.
    if v_mode = 'now' and v_channel <> 'marketplace' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;

    -- A repeat of a call already answered: the order it made.
    v_idem := platform_private.json_uuid(p_order, 'idempotency_key', 'invalid_request');
    if v_idem is not null then
      select o.id into v_id
      from platform.orders o
      where o.tenant_id = p_tenant_id and o.idempotency_key = v_idem;
      if found then
        return platform_private.order_answer(p_tenant_id, v_id)
          || jsonb_build_object('repeat', true);
      end if;
    end if;

    -- Not found, archived, or another shop's: the same answer.
    v_customer_id := platform_private.json_uuid(p_order, 'customer_id', 'invalid_request');
    if v_customer_id is not null and not exists (
      select 1 from platform.customers c
      where c.id = v_customer_id and c.tenant_id = p_tenant_id and c.archived_at is null
    ) then
      raise exception 'customer_not_found' using errcode = 'P0001';
    end if;

    if p_order ? 'notes' and jsonb_typeof(p_order -> 'notes') <> 'null' then
      v_notes := p_order ->> 'notes';
      if jsonb_typeof(p_order -> 'notes') <> 'string' or length(v_notes) not between 1 and 4000 then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end if;
  end if;

  -- The shop's settings. Only a signed-in member's booking can be saved
  -- short; an online channel never creates a shortage.
  select t.allow_overbooking and not v_online, t.hold_minutes, t.currency
  into v_overbook, v_hold_minutes, v_currency
  from platform.tenants t
  where t.id = p_tenant_id;
  v_overbook := coalesce(v_overbook, false);
  if v_hold and v_add then
    -- Lines added to a held order run out with it.
    v_expires := v_found.hold_expires_at;
  elsif v_hold then
    v_expires := platform_private.hold_expiry(now(), v_hold_minutes);
  end if;

  if jsonb_typeof(p_rentals) is distinct from 'array'
    or jsonb_array_length(p_rentals) not between 1 and 200
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  v_count := jsonb_array_length(p_rentals);

  for v_i in 1..v_count loop
    v_line := p_rentals -> (v_i - 1);
    if jsonb_typeof(v_line) <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(v_line) loop
      if v_key not in (
        'product_id', 'location_id', 'starts_at', 'ends_at', 'quantity', 'parent', 'unit_ids',
        'rental_id'
      ) then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;

    v_rental_ids[v_i] := platform_private.json_uuid(v_line, 'rental_id', 'invalid_request');
    if (v_rental_ids[v_i] is not null) <> (v_existing and not v_add) then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_product_ids[v_i] := platform_private.json_uuid(v_line, 'product_id', 'invalid_request');
    v_location_ids[v_i] := platform_private.json_uuid(v_line, 'location_id', 'invalid_request');
    v_starts[v_i] := platform_private.json_time(v_line, 'starts_at', 'invalid_request');
    v_ends[v_i] := platform_private.json_time(v_line, 'ends_at', 'invalid_request');
    v_quantity := platform_private.json_whole(v_line, 'quantity', 'invalid_request');
    if v_product_ids[v_i] is null or v_location_ids[v_i] is null
      or v_starts[v_i] is null or v_ends[v_i] is null or v_ends[v_i] <= v_starts[v_i]
      or v_quantity is null or v_quantity not between 1 and 1000
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_quantities[v_i] := v_quantity;

    -- Not found, retired, or another shop's: the same answer.
    select p.id, p.type, p.tracking
    into v_product
    from platform.products p
    where p.id = v_product_ids[v_i] and p.tenant_id = p_tenant_id and p.retired_at is null;
    if not found then
      raise exception 'product_not_found' using errcode = 'P0001';
    end if;
    -- An item for sale is sold, not reserved.
    if v_product.type not in ('vehicle', 'gear', 'service') then
      raise exception 'not_reservable' using errcode = 'P0001';
    end if;
    -- A vehicle rental is one vehicle (decision 2): one line per bike.
    if v_product.type = 'vehicle' and v_quantity <> 1 then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_types[v_i] := v_product.type;
    if not exists (
      select 1 from platform.locations l
      where l.id = v_location_ids[v_i] and l.tenant_id = p_tenant_id
    ) then
      raise exception 'location_not_found' using errcode = 'P0001';
    end if;

    -- The rental's own time is what a booking stores. An online booking must
    -- find the bike free with the time between on both sides as well, by the
    -- one rule availability() asks too; staff are not bound by it.
    v_periods[v_i] := tstzrange(v_starts[v_i], v_ends[v_i], '[)');
    v_search[v_i] := case when v_online
      then platform_private.online_window(v_product_ids[v_i], v_starts[v_i], v_ends[v_i])
      else v_periods[v_i] end;

    -- An extra: gear or a service, with an earlier vehicle line.
    v_parents[v_i] := 0;
    if v_line ? 'parent' and jsonb_typeof(v_line -> 'parent') <> 'null' then
      v_parent := platform_private.json_whole(v_line, 'parent', 'invalid_request') + 1;
      if v_parent >= v_i or v_product.type = 'vehicle' then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      v_parents[v_i] := v_parent;
      if v_types[v_parents[v_i]] <> 'vehicle' then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end if;

    -- Named units: staff only, and only where a unit is a thing with a
    -- name (a vehicle, or gear tracked unit by unit). One per unit wanted.
    if v_line ? 'unit_ids' and jsonb_typeof(v_line -> 'unit_ids') <> 'null' then
      if v_online or v_draft or v_product.tracking <> 'unit'
        or jsonb_typeof(v_line -> 'unit_ids') <> 'array'
        or jsonb_array_length(v_line -> 'unit_ids') <> v_quantity
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      select array_agg(distinct platform_private.json_uuid(
        jsonb_build_object('id', e.value), 'id', 'invalid_request'))
      into v_units
      from jsonb_array_elements(v_line -> 'unit_ids') e;
      if cardinality(v_units) <> v_quantity or array_position(v_units, null) is not null then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      -- Not this product's at this place, or another shop's: the same answer.
      if exists (
        select 1 from unnest(v_units) n
        where not exists (
          select 1 from platform.units u
          where u.id = n and u.tenant_id = p_tenant_id
            and u.product_id = v_product_ids[v_i] and u.location_id = v_location_ids[v_i]
        )
      ) then
        raise exception 'unit_not_found' using errcode = 'P0001';
      end if;
      -- The same unit on an earlier line whose rental time overlaps or
      -- touches this one's: a bike is never on an order twice at the same
      -- time. Another period of the same unit is fine.
      if exists (
        select 1
        from unnest(v_named_unit, v_named_line) t(u, line)
        where t.u = any (v_units)
          and tstzrange(v_starts[t.line], v_ends[t.line], '[]')
            && tstzrange(v_starts[v_i], v_ends[v_i], '[]')
      ) then
        return jsonb_build_object('ok', false, 'reason', 'unit_twice', 'line', v_i - 1);
      end if;
      v_named_unit := v_named_unit || v_units;
      v_named_line := v_named_line || array_fill(v_i, array[cardinality(v_units)]);
    end if;
  end loop;

  -- The coupon, as decideDiscounts() and the quote left it: which one, and
  -- what it took. One per order. Whose use it is, is the order's customer.
  if p_request ? 'coupon' and jsonb_typeof(p_request -> 'coupon') <> 'null' then
    if jsonb_typeof(p_request -> 'coupon') <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(p_request -> 'coupon') loop
      if v_key not in ('coupon_id', 'amount') then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
    v_coupon_id := platform_private.json_uuid(p_request -> 'coupon', 'coupon_id', 'invalid_request');
    v_coupon_amount := platform_private.json_whole(p_request -> 'coupon', 'amount', 'invalid_request');
    -- A coupon that takes nothing is not applied and is not a use; and
    -- the api channel takes no coupon yet.
    if v_coupon_id is null or v_coupon_amount is null or v_coupon_amount < 1
      or v_channel = 'api'
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    -- No such coupon, or another shop's: the same answer, before any lock.
    if not exists (
      select 1 from platform.coupons c
      where c.id = v_coupon_id and c.tenant_id = p_tenant_id
    ) then
      return jsonb_build_object('ok', false, 'reason', 'coupon_not_valid', 'line', null);
    end if;
  end if;

  -- An order there is, with no coupon sent: the one recorded on it, when it
  -- was saved as a draft or held (read again under the order's row).
  v_coupon_sent := v_coupon_id is not null;
  if v_existing and not v_coupon_sent and not v_add and not v_coupon_off then
    -- Issue 119, the explicit-key rule: a draft priced again whose order
    -- has a coupon says what becomes of it ("coupon" or "coupon_off").
    -- Checked again under the order's row.
    if v_reprice and v_found.coupon_id is not null then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    -- (Nested: v_found is only set for an order there is.)
    if v_found.coupon_id is not null and v_found.coupon_amount is not null then
      v_coupon_id := v_found.coupon_id;
      v_coupon_amount := v_found.coupon_amount;
    end if;
  end if;

  -- The charges, checked before any lock; stored with the order. A draft
  -- priced again (issue 119) goes through edit_charges(), as the stage 5
  -- edits do: it sets each rental's staff price change rule from the
  -- charges it replaces (set_price_change_rules(), read by store_charges()
  -- when it stores them under the order's row), then checks the charges
  -- and the shape of the ones they replace, writing nothing.
  if v_reprice then
    perform platform_private.edit_charges(p_tenant_id, v_order_id, p_request, v_kinds);
  else
    perform platform_private.store_charges(
      p_tenant_id, v_order_id, v_currency, p_request -> 'charges', null, v_base + v_count,
      false, v_kinds);
  end if;
  -- The charges an addition replaces: their shape, before any lock.
  if v_add then
    perform platform_private.replace_charges(
      p_tenant_id, v_order_id, p_request -> 'replace', false);
  end if;

  -- 2. The product-and-location locks, sorted once ----------------------
  -- Every line's, and for an order there is, those its live reservations
  -- name (a hold that has run out is released under them). A draft takes
  -- no stock and no lock.
  if not v_draft then
    v_lock_products := v_product_ids;
    v_lock_locations := v_location_ids;
    if v_existing then
      select coalesce(array_agg(r.id), '{}'), coalesce(array_agg(r.product_id), '{}'),
        coalesce(array_agg(r.location_id), '{}')
      into v_live_ids, v_live_products, v_live_locations
      from platform.reservations r
      where r.tenant_id = p_tenant_id and r.booking_id = v_order_id
        and r.state in ('held', 'reserved', 'out');
      v_lock_products := v_lock_products || v_live_products;
      v_lock_locations := v_lock_locations || v_live_locations;
      if v_add then
        select coalesce(array_agg(b.unit_id), '{}'),
          coalesce(array_agg(tstzrange(r.starts_at, r.ends_at, '[]')), '{}')
        into v_own_unit, v_own_time
        from platform.reservations r
        join platform.unit_blocks b on b.reservation_id = r.id
        where r.tenant_id = p_tenant_id and r.booking_id = v_order_id
          and r.state in ('held', 'reserved', 'out')
          and not (r.state = 'held' and r.hold_expires_at <= now());
      end if;
    end if;
    perform platform_private.lock_products_stock(v_lock_products, v_lock_locations);

    -- The locks were chosen from what the rows named a moment ago. A unit
    -- moved meanwhile (move_unit), or a reservation added: not the right
    -- locks.
    if v_existing and exists (
      select 1 from platform.reservations r
      where r.tenant_id = p_tenant_id and r.booking_id = v_order_id
        and r.state in ('held', 'reserved', 'out')
        and not exists (
          select 1 from unnest(v_live_ids, v_live_products, v_live_locations)
            t(id, product_id, location_id)
          where t.id = r.id and t.product_id = r.product_id and t.location_id = r.location_id
        )
    ) then
      return jsonb_build_object('ok', false, 'reason', 'try_again', 'line', null);
    end if;

    -- The same call sent twice at once: the second waited for these locks
    -- behind the first, and answers what the first made.
    if v_idem is not null then
      select o.id into v_id
      from platform.orders o
      where o.tenant_id = p_tenant_id and o.idempotency_key = v_idem;
      if found then
        return platform_private.order_answer(p_tenant_id, v_id)
          || jsonb_build_object('repeat', true);
      end if;
    end if;
  end if;

  -- 4. Pick, lock the picked units, read again --------------------------
  -- No other booking of these products is picking now. A downtime write or
  -- a unit leaving the fleet holds only its unit's lock, so it can still
  -- land between the pick and the lock. Each attempt is a sub-transaction:
  -- when a picked unit turns out taken, undoing the attempt gives its unit
  -- locks back, and the next attempt takes its own in key order again.
  --
  -- A refusal met inside an attempt is noted and raised (RSV03), so the
  -- attempt is undone whole; it is answered after the loop.
  for v_attempt in 1..c_attempts loop
    v_pick_line := '{}';
    v_pick_unit := '{}';
    v_pick_period := '{}';
    v_stale := '{}';
    v_short := array_fill(0, array[v_count]);
    v_rank_key := null;
    begin
      -- Named units first, so no other line's pick takes one of them.
      for v_i in 1..v_count loop
        exit when v_draft;
        select coalesce(array_agg(u), '{}') into v_units
        from unnest(v_named_unit, v_named_line) n(u, line)
        where n.line = v_i;
        continue when cardinality(v_units) = 0;
        -- On the order already for a time that overlaps or touches this
        -- line's: as create_order answers two such lines.
        if exists (
          select 1 from unnest(v_own_unit, v_own_time) o(u, t)
          where o.u = any (v_units) and o.t && tstzrange(v_starts[v_i], v_ends[v_i], '[]')
        ) then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'unit_twice', 'line', v_i - 1);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        if exists (
          select 1 from unnest(v_units) n
          where n = any (v_exclude)
            or n not in (
              select platform_private.free_units(
                v_product_ids[v_i], v_location_ids[v_i], v_search[v_i])
            )
        ) then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'unit_taken', 'line', v_i - 1);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- Free, but owed to a reservation that is short: not this line's.
        v_demand := platform_private.shortage_demand(
          v_product_ids[v_i], v_location_ids[v_i], v_search[v_i]);
        if v_demand > 0 then
          select count(*) into v_free
          from platform_private.free_units(
            v_product_ids[v_i], v_location_ids[v_i], v_search[v_i]) f(id)
          where f.id <> all (v_exclude)
            and not exists (
              select 1 from unnest(v_pick_unit, v_pick_period) t(u, period)
              where t.u = f.id and t.period && v_search[v_i]
            );
          if cardinality(v_units) > v_free - v_demand then
            v_refusal := jsonb_build_object('ok', false, 'reason', 'unavailable', 'line', v_i - 1);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
        end if;
        v_pick_unit := v_pick_unit || v_units;
        v_pick_line := v_pick_line || array_fill(v_i, array[cardinality(v_units)]);
        v_pick_period := v_pick_period || array_fill(v_periods[v_i], array[cardinality(v_units)]);
      end loop;

      -- Then best fit: the unit whose previous block ends closest before
      -- this window; then the one whose next block starts soonest after;
      -- then the lower lock key. A unit with no earlier block sorts last,
      -- so long gaps stay whole. A unit this order already takes for a
      -- rental time that overlaps or touches this line's is not picked
      -- again.
      for v_i in 1..v_count loop
        exit when v_draft;
        continue when v_types[v_i] = 'service' or v_i = any (v_named_line);
        -- What is free, less what short reservations are waiting for: the
        -- ones saved already, and this call's own earlier lines.
        v_demand := platform_private.shortage_demand(
            v_product_ids[v_i], v_location_ids[v_i], v_search[v_i])
          + coalesce((
            select sum(v_short[j])
            from generate_series(1, v_count) j
            where j <> v_i
              and v_product_ids[j] = v_product_ids[v_i]
              and v_location_ids[j] = v_location_ids[v_i]
              and v_periods[j] && v_search[v_i]
          ), 0);
        -- How many this line may take. With nothing owed to a short
        -- reservation that is all it asks for (the pick below can't return
        -- more units than are free), so the free units are only counted
        -- when something is owed: one read fewer for every other line,
        -- which is most of them.
        if v_demand > 0 then
          select count(*) into v_free
          from platform_private.free_units(
            v_product_ids[v_i], v_location_ids[v_i], v_search[v_i]) f(id)
          where f.id <> all (v_exclude)
            -- Only a unit this call picked already is looked for among the
            -- picks (stage 5: a 200-line order looked through every pick for
            -- every free unit of every line).
            and case when f.id = any (v_pick_unit) then not exists (
              select 1 from unnest(v_pick_unit, v_pick_period, v_pick_line) t(u, period, line)
              where t.u = f.id and (
                t.period && v_search[v_i]
                or tstzrange(v_starts[t.line], v_ends[t.line], '[]')
                  && tstzrange(v_starts[v_i], v_ends[v_i], '[]'))
            ) else true end
            and case when f.id = any (v_own_unit) then not exists (
              select 1 from unnest(v_own_unit, v_own_time) o(u, t)
              where o.u = f.id and o.t && tstzrange(v_starts[v_i], v_ends[v_i], '[]')
            ) else true end;
          v_take := least(v_quantities[v_i], greatest(v_free - v_demand, 0));
        else
          v_take := v_quantities[v_i];
        end if;
        -- The free units in best-fit order, worked out once per product,
        -- place and window in an attempt (stage 5): a group booking's lines
        -- share them, and nothing this pick does changes them (the blocks
        -- are written after it). Each line then takes the first ones no
        -- earlier line of this call has taken for a time that overlaps or
        -- touches its own.
        v_rank_now := v_product_ids[v_i]::text || '|' || v_location_ids[v_i]::text || '|'
          || v_search[v_i]::text;
        if v_rank_key is distinct from v_rank_now then
          select coalesce(array_agg(f.id
            order by before.ends desc nulls last, after.starts asc nulls last,
              hashtext(f.id::text), f.id), '{}')
          into v_ranked
          from platform_private.free_units(
            v_product_ids[v_i], v_location_ids[v_i], v_search[v_i]) f(id)
          left join lateral (
            select max(upper(b.period)) as ends
            from platform.unit_blocks b
            where b.unit_id = f.id and upper(b.period) <= lower(v_search[v_i])
          ) before on true
          left join lateral (
            select min(lower(b.period)) as starts
            from platform.unit_blocks b
            where b.unit_id = f.id and lower(b.period) >= upper(v_search[v_i])
          ) after on true
          where f.id <> all (v_exclude);
          v_rank_key := v_rank_now;
        end if;
        select coalesce(array_agg(x.id order by x.ord), '{}') into v_units
        from (
          select r.id, r.ord
          from unnest(v_ranked) with ordinality r(id, ord)
          where case when r.id = any (v_pick_unit) then not exists (
              select 1 from unnest(v_pick_unit, v_pick_period, v_pick_line) t(u, period, line)
              where t.u = r.id and (
                t.period && v_search[v_i]
                or tstzrange(v_starts[t.line], v_ends[t.line], '[]')
                  && tstzrange(v_starts[v_i], v_ends[v_i], '[]'))
            ) else true end
            and case when r.id = any (v_own_unit) then not exists (
              select 1 from unnest(v_own_unit, v_own_time) o(u, t)
              where o.u = r.id and o.t && tstzrange(v_starts[v_i], v_ends[v_i], '[]')
            ) else true end
          order by r.ord
          limit v_take
        ) x;
        if cardinality(v_units) < v_quantities[v_i] then
          if not v_overbook then
            v_refusal := jsonb_build_object('ok', false, 'reason', 'unavailable', 'line', v_i - 1);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
          -- Overbooking: saved with the units it could get.
          v_short[v_i] := v_quantities[v_i] - cardinality(v_units);
        end if;
        v_pick_unit := v_pick_unit || v_units;
        v_pick_line := v_pick_line || array_fill(v_i, array[cardinality(v_units)]);
        v_pick_period := v_pick_period || array_fill(v_periods[v_i], array[cardinality(v_units)]);
      end loop;

      -- The unit locks of every line together, in key order.
      perform platform_private.lock_units(v_pick_unit);

      -- Rows. First the order's own row, for an order there is (plan §4.2,
      -- class 3.1): the order functions' turnstile. Taken here, after this
      -- attempt's unit locks, never before them.
      if v_existing and v_add then
        perform 1 from platform.orders o where o.id = v_order_id for no key update;
        -- A held order whose hold has run out is settled, and the addition
        -- (which needed the hold) is refused: the settlement is kept below.
        if platform_private.settle_order_hold(p_tenant_id, v_order_id, clock_timestamp()) then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'hold_expired', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- Read again: the order is what the call was priced and locked for.
        select o.status into v_status from platform.orders o where o.id = v_order_id;
        if v_status is distinct from v_found.status
          or v_base <> (
            select count(*) from platform.rentals n
            where n.tenant_id = p_tenant_id and n.order_id = v_order_id)
          or exists (
            select 1 from platform.reservations r
            where r.tenant_id = p_tenant_id and r.booking_id = v_order_id
              and r.state in ('held', 'reserved', 'out') and r.id <> all (v_live_ids)
          )
        then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'try_again', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- The order's own units, read again under its row: none of this
        -- call's picks is on it for a time that overlaps or touches (fix 4).
        if v_add and exists (
          select 1 from unnest(v_pick_unit, v_pick_line) t(u, line)
          where platform_private.unit_on_order(
            v_order_id, t.u, tstzrange(v_starts[t.line], v_ends[t.line], '[]'), '{}')
        ) then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'try_again', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- An order is 200 lines at most, however many calls made it.
        if v_base + v_count > 200 then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'too_many_lines', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- The charges it replaces, as the caller saw them (money included).
        v_reason := platform_private.replace_charges(
          p_tenant_id, v_order_id, p_request -> 'replace', true);
        if v_reason is not null then
          v_refusal := jsonb_build_object('ok', false, 'reason', v_reason, 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
      elsif v_existing then
        perform 1 from platform.orders o where o.id = v_order_id for no key update;
        -- Issue 119: priced as a draft, and still one (read under its row,
        -- before a hold that has run out is settled: a held order's charges
        -- are not a draft's); then the charges it replaces, as the caller
        -- saw them (money included).
        if v_reprice then
          select o.status into v_status from platform.orders o where o.id = v_order_id;
          if v_status <> 'draft' then
            v_refusal := jsonb_build_object('ok', false, 'reason', 'status_changed', 'line', null);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
          v_reason := platform_private.replace_charges(
            p_tenant_id, v_order_id, p_request -> 'replace', true);
          if v_reason is not null then
            v_refusal := jsonb_build_object('ok', false, 'reason', v_reason, 'line', null);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
        end if;
        -- A hold that has run out is settled first, by the clock, with
        -- every lock held; then this call carries on from the draft.
        perform platform_private.settle_order_hold(p_tenant_id, v_order_id, clock_timestamp());
        select o.status into v_status from platform.orders o where o.id = v_order_id;
        if v_status <> 'draft' then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'not_draft', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- The order's own coupon, read again under its row.
        if not v_coupon_sent then
          select o.coupon_id, o.coupon_amount into v_recorded
          from platform.orders o where o.id = v_order_id;
          -- Issue 119: the draft's own coupon comes off (it holds no use):
          -- not taken again, and cleared from the order below.
          if v_coupon_off then
            if v_recorded.coupon_id is null then
              raise exception 'invalid_request' using errcode = '22023';
            end if;
            v_coupon_id := null;
            v_coupon_amount := null;
          elsif v_reprice and v_recorded.coupon_id is not null then
            -- Issue 119, the explicit-key rule, under the row (the check
            -- that counts): priced again with neither "coupon" nor
            -- "coupon_off" on an order with a coupon. Raised, so nothing
            -- this call did stays.
            raise exception 'invalid_request' using errcode = '22023';
          elsif v_recorded.coupon_id is not null and v_recorded.coupon_amount is not null then
            v_coupon_id := v_recorded.coupon_id;
            v_coupon_amount := v_recorded.coupon_amount;
          else
            v_coupon_id := null;
            v_coupon_amount := null;
          end if;
        end if;
        -- Read again: the rentals are the ones the locks were chosen for.
        if exists (
          select 1 from platform.rentals n
          where n.tenant_id = p_tenant_id and n.order_id = v_order_id and n.status = 'draft'
            and not exists (
              select 1
              from unnest(v_rental_ids, v_product_ids, v_location_ids, v_starts, v_ends, v_quantities)
                t(id, product_id, location_id, starts_at, ends_at, quantity)
              where t.id = n.id and t.product_id = n.product_id
                and t.location_id = n.location_id and t.starts_at = n.starts_at
                and t.ends_at = n.ends_at and t.quantity = n.quantity
            )
        ) or exists (
          select 1 from unnest(v_rental_ids) t(id)
          where not exists (
            select 1 from platform.rentals n
            where n.id = t.id and n.tenant_id = p_tenant_id and n.order_id = v_order_id
              and n.status = 'draft'
          )
        ) or exists (
          select 1 from platform.reservations r
          where r.tenant_id = p_tenant_id and r.booking_id = v_order_id
            and r.state in ('held', 'reserved', 'out')
        ) then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'try_again', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
      end if;

      -- Then the picked units' rows, in id order, before any other row
      -- lock. Deleting a unit takes no advisory lock: it locks the unit's
      -- row and then the product's. A booking that held the product's row
      -- first and met the unit's row at its block insert could wait on such
      -- a delete while the delete waits on it. Here the booking holds no
      -- product row yet, so it only waits; a unit deleted meanwhile is gone
      -- from the read below, and the booking picks again without it.
      perform 1 from platform.units u
      where u.id = any (v_pick_unit)
      order by u.id
      for key share;

      -- Under the locks: is each one still free?
      for v_i in 1..v_count loop
        -- free_units()' rule asked of each picked unit alone (stage 5: it
        -- listed every free unit of the product for every line, which was
        -- most of a 200-line order's time). The unit is still this
        -- product's at this place: a move_unit() needs its lock.
        select coalesce(array_agg(t.u), '{}') into v_units
        from unnest(v_pick_unit, v_pick_line) t(u, line)
        where t.line = v_i
          and not (
            platform_private.unit_free_except(t.u, v_search[v_i], '{}')
            and exists (
              select 1 from platform.units u
              where u.id = t.u and u.product_id = v_product_ids[v_i]
                and u.location_id = v_location_ids[v_i]
            )
          );
        continue when cardinality(v_units) = 0;
        if v_i = any (v_named_line) then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'unit_taken', 'line', v_i - 1);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        v_refused_line := coalesce(v_refused_line, v_i);
        v_stale := v_stale || v_units;
      end loop;
      if cardinality(v_stale) > 0 then
        -- Plain variables keep their values when the attempt is undone.
        v_exclude := v_exclude || v_stale;
        raise exception 'pick_again' using errcode = 'RSV01';
      end if;

      -- The products' rows in id order. None was retired meanwhile.
      perform 1 from platform.products p
      where p.id = any (v_product_ids)
      order by p.id
      for share;
      if exists (
        select 1 from unnest(v_product_ids) i
        where not exists (
          select 1 from platform.products p
          where p.id = i and p.tenant_id = p_tenant_id and p.retired_at is null
        )
      ) then
        raise exception 'product_not_found' using errcode = 'P0001';
      end if;

      -- 5. Moto Mangos: the listings' rows, after the products' rows, in
      -- product-id order; then the cap. Two bookings of one product for two
      -- places hold different product-and-location locks, so this row is
      -- what makes them take turns: the second counts the first's rows.
      if v_channel = 'marketplace' and not v_draft then
        perform 1 from platform.product_listings l
        where l.product_id = any (v_product_ids)
        order by l.product_id
        for no key update;
        for v_i in 1..v_count loop
          continue when v_types[v_i] <> 'vehicle';
          select l.enabled, l.instant_units, l.request_units into v_listing
          from platform.product_listings l
          where l.product_id = v_product_ids[v_i] and l.tenant_id = p_tenant_id;
          if not found or not v_listing.enabled then
            v_refusal := jsonb_build_object('ok', false, 'reason', 'not_listed', 'line', v_i - 1);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
          -- "Ride today" is not counted against the cap.
          continue when v_mode = 'now';
          select k.held, k.instant into v_peaks
          from platform_private.marketplace_peaks(
            v_product_ids[v_i], tstzrange(v_starts[v_i], upper(v_search[v_i]), '[)')) k;
          -- This call's own earlier lines for the same product.
          select coalesce(sum(v_quantities[j]), 0)::integer into v_own
          from generate_series(1, v_i - 1) j
          where v_product_ids[j] = v_product_ids[v_i]
            and v_periods[j] && v_search[v_i];
          if v_peaks.held + v_own + v_quantities[v_i]
              > v_listing.instant_units + v_listing.request_units
            or v_peaks.instant + v_own + v_quantities[v_i] > v_listing.instant_units
          then
            v_refusal := jsonb_build_object('ok', false, 'reason', 'cap_reached', 'line', v_i - 1);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
        end loop;
      end if;

      -- 6. The coupon's row, after the products' and the listings' rows
      -- and before the order, its rentals, any reservation or block. The
      -- rules ran before this transaction (decideDiscounts); what a save or
      -- another booking can have changed since is read again here, under
      -- the lock: switched off, archived, another currency, the shop's
      -- "Accept coupons" switch, and the uses, in total and by this
      -- order's customer. Two bookings after a coupon's last use take
      -- turns at this row, and the second counts the first's redemption.
      if v_coupon_id is not null and not v_draft then
        select c.active, c.archived_at, c.currency, c.kind, c.amount,
          c.max_uses, c.max_uses_per_customer
        into v_coupon
        from platform.coupons c
        where c.id = v_coupon_id and c.tenant_id = p_tenant_id
        for update;
        if not found or not v_coupon.active or v_coupon.archived_at is not null
          or v_coupon.currency is distinct from v_currency
          or (v_coupon.kind = 'fixed' and v_coupon_amount > v_coupon.amount)
          -- "Accept coupons" off, or never saved: no code on any channel.
          -- A plain read: a booking never locks a pricing row.
          or not coalesce((
            select s.coupons_enabled from platform.pricing_settings s
            where s.tenant_id = p_tenant_id
          ), false)
        then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'coupon_not_valid', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- A limit per customer needs a customer to count (plan §5.1).
        if v_coupon.max_uses_per_customer is not null and v_customer_id is null then
          v_refusal := jsonb_build_object('ok', false, 'reason', 'customer_needed', 'line', null);
          raise exception 'refused' using errcode = 'RSV03';
        end if;
        -- The uses, when the coupon has a limit to hold them to. A hold
        -- that has run out holds no use, swept yet or not.
        if v_coupon.max_uses is not null or v_coupon.max_uses_per_customer is not null then
          select u.total, u.customer into v_uses
          from platform_private.coupon_uses(v_coupon_id, v_customer_id, null) u;
          if v_uses.total >= v_coupon.max_uses
            or v_uses.customer >= v_coupon.max_uses_per_customer
          then
            v_refusal := jsonb_build_object('ok', false, 'reason', 'coupon_used_up', 'line', null);
            raise exception 'refused' using errcode = 'RSV03';
          end if;
        end if;
      end if;

      -- 3. Holds that have run out on these products are released. The
      -- pick did not count them; their blocks must be gone before the
      -- constraint sees the new ones.
      if not v_draft then
        perform platform_private.expire_holds(p_tenant_id, v_product_ids, v_location_ids, now());
      end if;

      -- 7. The order and its rentals (plan §4.2, class 3.7): after the
      -- coupon's row, before the reservations. A new order has no number
      -- yet; it is written last of all.
      if v_existing and v_add then
        null;
      elsif v_existing then
        update platform.orders o
        set status = case when v_hold then 'new' else 'booked' end,
          hold_expires_at = v_expires,
          coupon_id = v_coupon_id,
          coupon_amount = v_coupon_amount
        where o.id = v_order_id;
        update platform.rentals n set status = 'booked'
        where n.id = any (v_rental_ids);
      else
        v_tries := 0;
        loop
          v_code := platform_private.order_code();
          insert into platform.orders (
            id, tenant_id, code, customer_id, status, hold_expires_at, channel, mode,
            currency, idempotency_key, notes, coupon_id, coupon_amount
          )
          values (
            v_order_id, p_tenant_id, v_code, v_customer_id,
            case when v_draft then 'draft' when v_hold then 'new' else 'booked' end,
            v_expires, v_channel, v_mode, v_currency, v_idem, v_notes,
            v_coupon_id, v_coupon_amount
          )
          on conflict do nothing;
          exit when found;
          -- The key is taken: the same call, answered already.
          if v_idem is not null and exists (
            select 1 from platform.orders o
            where o.tenant_id = p_tenant_id and o.idempotency_key = v_idem
          ) then
            raise exception 'repeat' using errcode = 'RSV02';
          end if;
          -- Else the code was: another one.
          v_tries := v_tries + 1;
          if v_tries >= 20 then
            raise exception 'order_code_clash' using errcode = 'P0001';
          end if;
        end loop;
      end if;

      if not v_existing or v_add then
        for v_i in 1..v_count loop
          insert into platform.rentals (
            tenant_id, order_id, parent_rental_id, product_id, product_type, location_id,
            quantity, starts_at, ends_at, status, position
          )
          values (
            p_tenant_id, v_order_id,
            case when v_parents[v_i] > 0 then v_rental_ids[v_parents[v_i]] end,
            v_product_ids[v_i], v_types[v_i], v_location_ids[v_i], v_quantities[v_i],
            v_starts[v_i], v_ends[v_i], case when v_draft then 'draft' else 'booked' end,
            v_base + v_i - 1
          )
          returning id into v_id;
          v_rental_ids[v_i] := v_id;
        end loop;
      end if;

      -- 8. The reservations, each with its rental, then the blocks in
      -- sorted unit order. The exclusion constraint has the last word.
      v_reservation_ids := '{}';
      if not v_draft then
        for v_i in 1..v_count loop
          insert into platform.reservations (
            tenant_id, booking_id, rental_id, parent_id, product_id, product_type, location_id,
            starts_at, ends_at, block_period, quantity, shortage, channel, mode, state,
            hold_expires_at
          )
          values (
            p_tenant_id, v_order_id, v_rental_ids[v_i],
            case when v_parents[v_i] > 0 then v_reservation_ids[v_parents[v_i]] end,
            v_product_ids[v_i], v_types[v_i], v_location_ids[v_i],
            v_starts[v_i], v_ends[v_i], v_periods[v_i], v_quantities[v_i], v_short[v_i],
            v_channel, v_mode, case when v_hold then 'held' else 'reserved' end,
            v_expires
          )
          returning id into v_id;
          v_reservation_ids[v_i] := v_id;
        end loop;

        insert into platform.unit_blocks (tenant_id, unit_id, kind, period, reservation_id)
        select p_tenant_id, t.u, case when v_hold then 'hold' else 'allocation' end,
          t.period, v_reservation_ids[t.line]
        from unnest(v_pick_unit, v_pick_period, v_pick_line) t(u, period, line)
        order by hashtext(t.u::text), t.u;
      end if;

      -- 9. The charges and their lines; then the coupon's use, with the
      -- order's customer. The amounts are the quote's; the database does
      -- not work them out.
      if not v_existing then
        perform platform_private.store_charges(
          p_tenant_id, v_order_id, v_currency, p_request -> 'charges', v_rental_ids, v_count,
          true);
      elsif v_reprice then
        -- Issue 119: the draft's charges priced again: the ones they replace
        -- (voided when they hold no money), then the new ones, their lines
        -- naming any of the order's rentals by position.
        perform platform_private.replace_charges(
          p_tenant_id, v_order_id, p_request -> 'replace', true, true);
        perform platform_private.store_charges(
          p_tenant_id, v_order_id, v_currency, p_request -> 'charges',
          platform_private.order_rental_ids(p_tenant_id, v_order_id),
          cardinality(platform_private.order_rental_ids(p_tenant_id, v_order_id)), true, v_kinds);
      elsif v_add then
        -- The charges it replaces (voided when they hold no money), then the
        -- new ones, their lines naming any of the order's rentals by position.
        perform platform_private.replace_charges(
          p_tenant_id, v_order_id, p_request -> 'replace', true, true);
        perform platform_private.store_charges(
          p_tenant_id, v_order_id, v_currency, p_request -> 'charges',
          array(
            select n.id from platform.rentals n
            where n.tenant_id = p_tenant_id and n.order_id = v_order_id
            order by n.position),
          v_base + v_count, true, v_kinds);
      end if;
      if v_coupon_id is not null and not v_draft then
        insert into platform.coupon_redemptions (
          tenant_id, coupon_id, booking_id, customer_id, amount
        )
        values (p_tenant_id, v_coupon_id, v_order_id, v_customer_id, v_coupon_amount);
      end if;

      v_done := true;
    exception
      when sqlstate 'RSV01' then
        null;
      when sqlstate 'RSV02' then
        v_repeat := true;
      when sqlstate 'RSV03' then
        null;
      when exclusion_violation or foreign_key_violation then
        -- Only a unit that was reached without its lock (deleted, or a
        -- block written past the guard) is "taken, pick again": the
        -- exclusion constraint, or the block's own key to its unit. Any
        -- other key that fails (the order, a rental, the customer, a
        -- product) is a fault, and is raised as it is.
        get stacked diagnostics v_constraint = constraint_name;
        if sqlstate = '23503'
          and v_constraint is distinct from 'unit_blocks_tenant_id_unit_id_fkey'
        then
          raise;
        end if;
        -- Nothing of this attempt is kept. The units that are taken now
        -- are left out of the next attempt, and a line that named one is
        -- answered unit_taken there.
        v_refused_line := coalesce(v_refused_line, 1);
        select coalesce(array_agg(distinct t.u), '{}') into v_stale
        from unnest(v_pick_unit, v_pick_period) t(u, period)
        where not exists (select 1 from platform.units u where u.id = t.u)
          or exists (
            select 1 from platform.unit_blocks b
            where b.unit_id = t.u and b.period && t.period
          );
        v_exclude := v_exclude || v_stale;
    end;
    exit when v_done or v_repeat or v_refusal is not null;
  end loop;

  if v_repeat then
    select o.id into v_id
    from platform.orders o
    where o.tenant_id = p_tenant_id and o.idempotency_key = v_idem;
    return platform_private.order_answer(p_tenant_id, v_id) || jsonb_build_object('repeat', true);
  end if;

  if not v_done then
    -- Refused, with the attempt undone. A hold that had run out stays
    -- settled all the same (plan §3.3): the order's row, with no unit lock
    -- held now, then the settlement.
    if v_existing then
      perform 1 from platform.orders o where o.id = v_order_id for no key update;
      perform platform_private.settle_order_hold(p_tenant_id, v_order_id, clock_timestamp());
    end if;
    return coalesce(v_refusal, jsonb_build_object(
      'ok', false, 'reason', 'unavailable', 'line', coalesce(v_refused_line, 1) - 1));
  end if;

  -- 10. One audit event for the booking.
  perform platform_private.audit(
    p_tenant_id, 'bookings', v_order_id::text,
    case when v_add then 'add' when v_draft then 'draft' else 'reserve' end,
    null,
    jsonb_build_object(
      'channel', v_channel,
      'mode', v_mode,
      'hold', v_hold,
      'hold_expires_at', v_expires,
      'lines', (
        select jsonb_agg(
          jsonb_build_object(
            'rental_id', v_rental_ids[l.i],
            'reservation_id', v_reservation_ids[l.i],
            'unit_ids', coalesce((
              select jsonb_agg(t.u order by hashtext(t.u::text), t.u)
              from unnest(v_pick_unit, v_pick_line) t(u, line)
              where t.line = l.i
            ), '[]'::jsonb),
            'shortage', v_short[l.i],
            'product_id', v_product_ids[l.i],
            'location_id', v_location_ids[l.i],
            'starts_at', v_starts[l.i],
            'ends_at', v_ends[l.i],
            'quantity', v_quantities[l.i])
          order by l.i)
        from generate_series(1, v_count) l(i)
      ))
      || case when v_coupon_id is null or v_draft then '{}'::jsonb else jsonb_build_object(
        'coupon', jsonb_build_object(
          'coupon_id', v_coupon_id, 'amount', v_coupon_amount::text)) end
      -- Issue 119: the draft's own coupon came off at Reserve or Hold.
      || case when v_coupon_off then jsonb_build_object('coupon_off', true) else '{}'::jsonb end);

  -- 11. Last of all (plan §4.2, class 3.10): the shop's counter, then the
  -- new order's own row, which this transaction inserted and nobody else
  -- can be waiting on.
  if not v_existing then
    update platform.order_counters c
    set next_number = c.next_number + 1
    where c.tenant_id = p_tenant_id
    returning c.next_number - 1 into v_number;
    update platform.orders o set number = v_number where o.id = v_order_id;
  end if;

  return platform_private.order_answer(p_tenant_id, v_order_id);
exception
  when deadlock_detected then
    return jsonb_build_object('ok', false, 'reason', 'try_again', 'line', null);
end;
$function$;
revoke all on function platform_private.reserve_core(uuid, jsonb, jsonb, jsonb)
  from public, anon, authenticated, service_role;

create function platform_private.online_hold(p_tenant_id uuid, p_order_id uuid)
returns boolean
language sql
stable
set search_path = ''
as $function$
  -- For the team, never for the server (whose payment confirms it): an order
  -- of the shop's own booking page that is not confirmed yet.
  select platform_private.app_role() is distinct from 'service_role'
    and exists (
      select 1 from platform.orders o
      where o.id = p_order_id and o.tenant_id = p_tenant_id
        and o.channel = 'booking_page' and o.status = 'new');
$function$;
revoke all on function platform_private.online_hold(uuid, uuid) from public, anon, authenticated, service_role;

-- 8.
create or replace function platform.cancel_rental(p_tenant_id uuid, p_order_id uuid, p_rental_id uuid, p_request jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET lock_timeout TO '6s'
AS $function$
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
  -- One rental off a held booking of the shop's own page changes the price
  -- the customer is about to pay: the whole order is canceled, or nothing.
  if platform_private.online_hold(p_tenant_id, p_order_id) then
    return jsonb_build_object('ok', false, 'reason', 'online_hold');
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
revoke all on function platform.cancel_rental(uuid, uuid, uuid, jsonb)
  from public, anon, authenticated;

create or replace function platform_private.order_caller(p_tenant_id uuid, p_order_id uuid, p_action text, p_rule text)
 RETURNS text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_service boolean := platform_private.app_role() is not distinct from 'service_role';
  v_staff boolean := platform_private.has_role(
    p_tenant_id, platform_private.booking_roles(p_action));
  v_channel text;
  v_online boolean;
begin
  if not v_staff and (p_rule = 'members' or not v_service) then
    return 'not_allowed';
  end if;
  if p_order_id is null then
    raise exception 'invalid_request' using errcode = '22023';
  end if;
  select o.channel into v_channel
  from platform.orders o
  where o.id = p_order_id and o.tenant_id = p_tenant_id;
  if not found then
    return 'not_found';
  end if;
  -- A booking of the shop's own page that is still held: the team may cancel
  -- it, and nothing else (online_hold()).
  if p_rule <> 'cancel' and platform_private.online_hold(p_tenant_id, p_order_id) then
    return 'online_hold';
  end if;
  if p_rule = 'cancel' then
    -- A Moto Mangos order is not the shop's to cancel yet (3M).
    if v_channel = 'marketplace' and not v_service then
      return 'not_allowed';
    end if;
    return 'ok';
  end if;
  if p_rule <> 'channel' then
    return 'ok';
  end if;
  -- An order from the shop's own booking page is the team's to change, like
  -- any other (Mark, 24 Dec 2026), once it is confirmed (above). Moto
  -- Mangos' orders, and the api's, stay the server's.
  if v_channel = 'booking_page' and v_staff and p_action <> 'confirm' then
    return 'ok';
  end if;
  v_online := v_channel in ('booking_page', 'marketplace', 'api');
  if (v_online and not v_service) or (not v_online and not v_staff) then
    return 'not_allowed';
  end if;
  return 'ok';
end;
$function$;
revoke all on function platform_private.order_caller(uuid, uuid, text, text)
  from public, anon, authenticated, service_role;

-- 9. The line for staff.
create function platform.next_pickups(p_tenant_id uuid, p_items jsonb)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $function$
declare
  v_item jsonb;
  v_key text;
  v_product_id uuid;
  v_location_id uuid;
  v_unit_id uuid;
  v_rental_id uuid;
  v_nth bigint;
  v_not uuid[];
  v_start timestamptz;
  v_end timestamptz;
  v_period tstzrange;
  v_own record;
  v_units uuid[];
  v_next timestamptz;
  v_out jsonb := '[]'::jsonb;
begin
  if platform_private.app_role() is distinct from 'service_role'
    and not platform_private.has_role(p_tenant_id, platform_private.booking_roles('read'))
  then
    raise exception 'not_allowed' using errcode = '42501';
  end if;
  if p_items is null or jsonb_typeof(p_items) <> 'array'
    or jsonb_array_length(p_items) not between 1 and 200
  then
    raise exception 'invalid_request' using errcode = '22023';
  end if;

  -- Each item: the dates, and either a rental on an order ("rental_id":
  -- Extend, Change dates), or a model at a place: with the bike when staff
  -- named one ("unit_id"), else the first, second ... bike an order would get
  -- ("nth", else 1), leaving out those its other lines name ("not_unit_ids").
  for v_item in select e.value from jsonb_array_elements(p_items) with ordinality e(value, ord) order by e.ord loop
    if jsonb_typeof(v_item) <> 'object' then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    for v_key in select jsonb_object_keys(v_item) loop
      if v_key not in ('product_id', 'location_id', 'starts_at', 'ends_at', 'unit_id', 'nth',
        'not_unit_ids', 'rental_id')
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end loop;
    v_rental_id := platform_private.json_uuid(v_item, 'rental_id', 'invalid_request');
    v_product_id := platform_private.json_uuid(v_item, 'product_id', 'invalid_request');
    v_location_id := platform_private.json_uuid(v_item, 'location_id', 'invalid_request');
    v_unit_id := platform_private.json_uuid(v_item, 'unit_id', 'invalid_request');
    v_nth := coalesce(platform_private.json_whole(v_item, 'nth', 'invalid_request'), 1);
    v_not := '{}';
    if v_item ? 'not_unit_ids' then
      if jsonb_typeof(v_item -> 'not_unit_ids') <> 'array'
        or jsonb_array_length(v_item -> 'not_unit_ids') > 200
      then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
      select coalesce(array_agg(platform_private.json_uuid(
        jsonb_build_object('id', e.value), 'id', 'invalid_request')), '{}')
      into v_not
      from jsonb_array_elements(v_item -> 'not_unit_ids') e;
      if array_position(v_not, null) is not null then
        raise exception 'invalid_request' using errcode = '22023';
      end if;
    end if;
    v_start := platform_private.json_time(v_item, 'starts_at', 'invalid_request');
    v_end := platform_private.json_time(v_item, 'ends_at', 'invalid_request');
    if v_start is null or v_end is null or v_end <= v_start
      or v_nth not between 1 and 1000
      or (v_rental_id is null) = (v_product_id is null)
      or (v_product_id is null) <> (v_location_id is null)
      or (v_rental_id is not null and v_unit_id is not null)
    then
      raise exception 'invalid_request' using errcode = '22023';
    end if;
    v_period := tstzrange(v_start, v_end, '[)');
    v_units := '{}';
    v_next := null;

    if v_rental_id is not null then
      select r.id, r.product_id, r.location_id, r.state, b.unit_id into v_own
      from platform.reservations r
      join platform.unit_blocks b on b.reservation_id = r.id
      where r.tenant_id = p_tenant_id and r.rental_id = v_rental_id
        and r.state in ('held', 'reserved', 'out')
      order by r.id, b.id
      limit 1;
      if found then
        v_product_id := v_own.product_id;
        -- Its own bike, unless new dates take it off it: then the one
        -- change_rental_dates() takes.
        if v_own.state = 'out'
          or platform_private.unit_free_except(v_own.unit_id, v_period, array[v_own.id])
        then
          v_units := array[v_own.unit_id];
        else
          select coalesce(array_agg(x.id), '{}') into v_units
          from (
            select f.id
            from platform_private.free_units(v_own.product_id, v_own.location_id, v_period) f(id)
            order by hashtext(f.id::text), f.id
            limit 1
          ) x;
        end if;
      end if;
    elsif v_unit_id is not null then
      select coalesce(array_agg(u.id), '{}') into v_units
      from platform.units u
      where u.id = v_unit_id and u.tenant_id = p_tenant_id and u.product_id = v_product_id;
    elsif exists (
      select 1 from platform.products p
      where p.id = v_product_id and p.tenant_id = p_tenant_id and p.type = 'vehicle'
    ) then
      -- The bike reserve_core() would give, by its own order.
      select coalesce(array_agg(x.id), '{}') into v_units
      from (
        select f.id
        from platform_private.free_units(v_product_id, v_location_id, v_period) f(id)
        left join lateral (
          select max(upper(b.period)) as ends
          from platform.unit_blocks b
          where b.unit_id = f.id and upper(b.period) <= lower(v_period)
        ) before on true
        left join lateral (
          select min(lower(b.period)) as starts
          from platform.unit_blocks b
          where b.unit_id = f.id and lower(b.period) >= upper(v_period)
        ) after on true
        where f.id <> all (v_not)
        order by before.ends desc nulls last, after.starts asc nulls last,
          hashtext(f.id::text), f.id
        offset v_nth - 1
        limit 1
      ) x;
    end if;

    -- The next booking of that bike, when it begins sooner after the
    -- return than the time between.
    if cardinality(v_units) > 0 then
      select min(r.starts_at) into v_next
      from platform.unit_blocks b
      join platform.reservations r on r.id = b.reservation_id
      where b.unit_id = any (v_units) and r.tenant_id = p_tenant_id
        and (r.state = 'reserved' or (r.state = 'held' and r.hold_expires_at > now()))
        and (v_rental_id is null or r.rental_id is distinct from v_rental_id)
        and r.starts_at >= v_end
        and r.starts_at < v_end + platform_private.time_between(v_product_id);
    end if;
    v_out := v_out || jsonb_build_object('next_pickup', v_next);
  end loop;
  return v_out;
end;
$function$;
revoke all on function platform.next_pickups(uuid, jsonb) from public, anon;
grant execute on function platform.next_pickups(uuid, jsonb) to authenticated, service_role;

-- 10. The end check.
do $check$
declare
  v_bad text;
begin
  if exists (select 1 from platform.tenants where buffer_before_minutes is not null)
    or exists (select 1 from platform.products where buffer_before_minutes is not null)
  then
    raise exception 'time-between: a "before" time is still stored';
  end if;
  select string_agg(p.oid::regprocedure::text, ', ') into v_bad
  from pg_proc p
  where p.oid in (
      'platform_private.time_between(uuid)'::regprocedure,
      'platform_private.online_window(uuid,timestamptz,timestamptz)'::regprocedure,
      'platform_private.marketplace_peaks(uuid,tstzrange)'::regprocedure,
      'platform.availability(uuid,jsonb)'::regprocedure,
      'platform.next_pickups(uuid,jsonb)'::regprocedure,
      'platform_private.reserve_core(uuid,jsonb,jsonb,jsonb)'::regprocedure,
      'platform_private.order_caller(uuid,uuid,text,text)'::regprocedure,
      'platform_private.online_hold(uuid,uuid)'::regprocedure,
      'platform.cancel_rental(uuid,uuid,uuid,jsonb)'::regprocedure)
    and (has_function_privilege('anon', p.oid, 'execute')
      or not ('search_path=""' = any (p.proconfig)));
  if v_bad is not null then
    raise exception 'time-between: not closed as wanted: %', v_bad;
  end if;
  if has_function_privilege('authenticated',
      'platform_private.reserve_core(uuid,jsonb,jsonb,jsonb)', 'execute')
    or has_function_privilege('authenticated',
      'platform_private.order_caller(uuid,uuid,text,text)', 'execute')
    or not exists (
      select 1 from pg_proc p
      where p.oid = 'platform_private.reserve_core(uuid,jsonb,jsonb,jsonb)'::regprocedure
        and p.prosecdef and 'lock_timeout=6s' = any (p.proconfig))
  then
    raise exception 'time-between: reserve_core() or order_caller() is not as it was';
  end if;
end;
$check$;
